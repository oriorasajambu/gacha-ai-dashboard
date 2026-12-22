// The sweep's plan for a rollout cell set: which policy pairs to fight, the balance-cli arms that play
// them, and the jobs. Pure, so it is tested without a game checkout; scripts/sweep.ts runs it.

import { canonicalJson, sha256Hex } from '../ingest/hash.ts';
import type { ArmFields, CellSetDef, PolicyDef, Registry } from '../ingest/registry.ts';
import { resolvePolicy } from '../ingest/registry.ts';
import { runIdFor } from '../ingest/run-id.ts';
import { rolloutSeed } from '../ingest/seeds.ts';
import type { GameRef, PolicyRef } from '../ingest/types.ts';
import type { RolloutPlan } from '../converters/stamp.ts';

export class SweepError extends Error {}

/**
 * Each cell's trials are fought as this many jobs. balance-cli times a job, not a fight, so one job per
 * cell gives a single total per cell; several give the spread that time per fight's range comes from
 * (stats/speed.ts). The seeds, the answers and the run ids are the same however a cell is cut.
 */
export const TIMING_PARTS = 8;

/** The first trial of each part: [0, 25, 50, ...] for 200 trials. */
export function partStarts(trials: number, parts = TIMING_PARTS): number[] {
  const size = Math.ceil(trials / Math.max(1, Math.min(parts, trials)));
  const starts: number[] = [];
  for (let t = 0; t < trials; t += size) starts.push(t);
  return starts;
}

export interface SweepPair {
  party: PolicyRef;
  enemy: PolicyRef;
  run_id: string;
}

export interface SweepPlan {
  set: CellSetDef;
  pairs: SweepPair[];
  skipped: SweepPair[];
  plan: RolloutPlan;
  /** The jobs file's lines: arms first, then TIMING_PARTS jobs per cell and arm. */
  lines: object[];
  fights: number;
}

export interface SweepOptions {
  registry: Registry;
  cellSet: string;
  /** Overrides of the cell set's own sweep lists. */
  party?: string[];
  enemies?: string[];
  game: GameRef;
  gameDir: string;
  /** Reads a file of the game checkout, for the learned policies' artifact check. */
  readGame: (path: string) => Promise<Uint8Array>;
  /** Run ids already stored: a stored setup is not fought again. */
  stored: Set<string>;
  /**
   * Also accept a version's `former_artifacts`: for an older game checkout that still ships the same
   * networks in their earlier encoding, as the engine timing's Kotlin side does (scripts/engines.ts).
   */
  formerArtifacts?: boolean;
}

function versionOf(policy: PolicyDef, asked: string | undefined, name: string): string {
  if (asked !== undefined) {
    if (policy.versions !== 'any' && !policy.versions.includes(asked)) throw new SweepError(`${policy.id} has no version ${asked}`);
    return asked;
  }
  if (policy.versions === 'any') throw new SweepError(`${name}: ${policy.id} is versioned by hash; name the version, as ${policy.id}@VERSION`);
  return policy.latest ?? policy.versions[policy.versions.length - 1]!;
}

async function artifactHash(policy: PolicyDef, version: string, opts: SweepOptions): Promise<string | undefined> {
  if (policy.tuning !== 'learned') return undefined;
  const expected = policy.artifacts[version];
  if (!policy.artifact) throw new SweepError(`${policy.id} is learned but names no artifact file to check`);
  const bytes = await opts.readGame(policy.artifact.file.replace('{game}/', ''));
  const found = policy.artifact.digest === 'embedded' ? embeddedSha256(bytes) : await sha256Hex(canonicalJson(JSON.parse(utf8(bytes))));
  if (found !== expected && !(opts.formerArtifacts && policy.formerArtifacts?.[version]?.includes(found))) {
    throw new SweepError(`the game ships ${policy.id} with artifact ${found}, but version ${version} is registered as ${String(expected)}; register the new network as a new version`);
  }
  return expected;
}

const utf8 = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/**
 * A network's own `sha256`, the hash of its tensors: a JSON network's field, or a `.safetensors`
 * network's, in the JSON its header's `__metadata__.policy` holds (GachaGameKMP's
 * `LearnedSafetensors.kt`). The same network gives the same hash in either format.
 */
export function embeddedSha256(bytes: Uint8Array): string {
  if (bytes[0] === 0x7b) return String((JSON.parse(utf8(bytes)) as { sha256?: unknown }).sha256);
  if (bytes.length < 8) throw new SweepError('a network file shorter than a safetensors header');
  const size = Number(new DataView(bytes.buffer, bytes.byteOffset, 8).getBigUint64(0, true));
  if (8 + size > bytes.length) throw new SweepError('a safetensors header that runs past the file');
  const header = JSON.parse(utf8(bytes.subarray(8, 8 + size))) as { __metadata__?: { policy?: string } };
  const policy = header.__metadata__?.policy;
  if (typeof policy !== 'string') throw new SweepError('a safetensors network with no policy metadata');
  return String((JSON.parse(policy) as { sha256?: unknown }).sha256);
}

function substitute(value: unknown, gameDir: string, version: string): unknown {
  if (typeof value === 'string') {
    if (value === '{version}') return /^\d+$/.test(version) ? Number(version) : version;
    return value.replaceAll('{game}', gameDir);
  }
  if (Array.isArray(value)) return value.map((v) => substitute(v, gameDir, version));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substitute(v, gameDir, version)]));
  }
  return value;
}

function sideFields(policy: PolicyDef, side: 'party' | 'enemy', mode: string | undefined, gameDir: string, version: string): ArmFields {
  const r = policy.rollout?.[side];
  if (!r) throw new SweepError(`${policy.id} has no rollout arm for the ${side} side`);
  const fields = (mode !== undefined ? r.modes?.[mode] : undefined) ?? r.default;
  return substitute(fields, gameDir, version) as ArmFields;
}

function merge(party: ArmFields, enemy: ArmFields, what: string): ArmFields {
  for (const key of Object.keys(party)) {
    if (key in enemy && canonicalJson(party[key]) !== canonicalJson(enemy[key])) {
      throw new SweepError(`${what} cannot share a fight: both sides set ${key}, to ${canonicalJson(party[key])} and ${canonicalJson(enemy[key])}`);
    }
  }
  return { ...party, ...enemy };
}

export async function planSweep(opts: SweepOptions): Promise<SweepPlan> {
  const { registry } = opts;
  const set = registry.cellSets.get(opts.cellSet);
  if (!set) throw new SweepError(`no cell set ${opts.cellSet} in registry/cellsets.yaml`);
  if (set.source !== 'rollout') throw new SweepError(`cell set ${set.id} is fought by ${set.source}; the sweep fights rollout cell sets, and the others run by hand with npm run stamp`);
  const partyNames = opts.party ?? set.sweep?.party ?? [];
  const enemyNames = opts.enemies ?? set.sweep?.enemies ?? [];
  if (!partyNames.length || !enemyNames.length) throw new SweepError(`cell set ${set.id} names no sweep; give --party and --enemies`);

  const resolve = async (name: string, side: 'party' | 'enemy') => {
    const [base, asked] = name.split('@') as [string, string | undefined];
    const policy = resolvePolicy(registry, base);
    if (!policy) throw new SweepError(`${name} is not in registry/policies.yaml`);
    if (!policy.sides.includes(side)) throw new SweepError(`${policy.id} never plays the ${side} side`);
    const version = versionOf(policy, asked, name);
    const hash = await artifactHash(policy, version, opts);
    const ref: PolicyRef = { id: policy.id, version, ...(hash ? { artifact_hash: hash } : {}) };
    return { policy, ref };
  };
  const parties = await Promise.all(partyNames.map((n) => resolve(n, 'party')));
  const enemies = await Promise.all(enemyNames.map((n) => resolve(n, 'enemy')));

  const seedRoot = set.seed_roots.main!;
  const trials = set.trials.main!;
  const plan: RolloutPlan = { arms: {} };
  const armLines: object[] = [];
  const jobLines: object[] = [];
  const pairs: SweepPair[] = [];
  const skipped: SweepPair[] = [];
  for (const p of parties) {
    for (const e of enemies) {
      const run_id = await runIdFor({
        source: 'rollout', party_policy: p.ref, enemy_policy: e.ref,
        cell_set: { id: set.id, version: set.version }, seed_root: seedRoot, game: opts.game,
      });
      const pair = { party: p.ref, enemy: e.ref, run_id };
      if (opts.stored.has(run_id)) {
        skipped.push(pair);
        continue;
      }
      pairs.push(pair);
      const what = `${p.policy.id}@${p.ref.version} against ${e.policy.id}@${e.ref.version}`;
      // One arm per distinct set of fields: a routed policy plays one per game mode.
      const armByFields = new Map<string, string>();
      set.cells.forEach((cell, index) => {
        const fields = merge(
          sideFields(p.policy, 'party', cell.mode, opts.gameDir, p.ref.version),
          sideFields(e.policy, 'enemy', cell.mode, opts.gameDir, e.ref.version),
          what,
        );
        const key = canonicalJson(fields);
        let arm = armByFields.get(key);
        if (arm === undefined) {
          arm = `${p.policy.id}.${p.ref.version}~${e.policy.id}.${e.ref.version}${armByFields.size ? `~${armByFields.size}` : ''}`;
          armByFields.set(key, arm);
          plan.arms[arm] = { party: p.ref, enemy: e.ref };
          armLines.push({ type: 'arm', name: arm, ...fields });
        }
        const starts = partStarts(trials);
        starts.forEach((start, k) => {
          const end = starts[k + 1] ?? trials;
          const seeds = Array.from({ length: end - start }, (_, i) => rolloutSeed(seedRoot, index, start + i));
          // Seeds stay decimal strings here: they pass 2^53, so stringifyJobLine writes them out exactly.
          jobLines.push({ type: 'job', id: `${arm}/${cell.id}#${start}`, arm, seeds, args: cell.args });
        });
      });
    }
  }
  return { set, pairs, skipped, plan, lines: [...armLines, ...jobLines], fights: pairs.length * set.cells.length * trials };
}

/** One jobs-file line. Seeds are decimal strings here and go out as bare JSON numbers, exactly. */
export function stringifyJobLine(line: object): string {
  const l = line as { seeds?: string[] };
  if (!Array.isArray(l.seeds)) return JSON.stringify(line);
  const marker = '"__SEEDS__"';
  return JSON.stringify({ ...line, seeds: '__SEEDS__' }).replace(marker, `[${l.seeds.join(',')}]`);
}
