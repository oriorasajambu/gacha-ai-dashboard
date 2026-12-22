// The registry: which policies and cell sets exist. registry/policies.yaml and registry/cellsets.yaml
// are the source; this module turns them into the shapes ingest checks runs against, and computes each
// cell set's version from its contents so an edited cell set can never pass as the old one.

import { parse as parseYaml } from 'yaml';
import { shortHash } from './hash.ts';
import { FAMILIES, type Family, type Source } from './types.ts';

export type Side = 'party' | 'enemy';
export type Tuning = 'hand_tuned' | 'learned' | 'profile' | 'arm';

/** Fields of a balance-cli rollout arm, as RolloutMode.kt reads them. Paths may hold {game}. */
export type ArmFields = Record<string, unknown>;

export interface RolloutSide {
  /** What the side plays in any mode not listed in `modes`. */
  default: ArmFields;
  /** Mode-routed policies (Fluxion): a cell's `mode` picks one of these instead. */
  modes?: Record<string, ArmFields>;
}

export interface PolicyDef {
  id: string;
  name: string;
  ai_policy: number | null;
  tuning: Tuning;
  sides: Side[];
  /** The versions a run may name, or 'any' for a policy versioned by a hash (the utility AI's profile). */
  versions: string[] | 'any';
  /** For the newest version where a mode defaults to one (the hybrid's tuning). */
  latest?: string;
  /** For a learned policy: the artifact hash each version must carry. */
  artifacts: Record<string, string>;
  /**
   * Hashes a version also answers to: what the game shipped the same networks as before it changed
   * their file format (GachaGameKMP #682, safetensors). Stored runs that carry one stay valid; the
   * sweep checks the checkout against `artifacts` alone.
   */
  formerArtifacts?: Record<string, string[]>;
  /**
   * For a learned policy: the game file its newest version is read from, so the sweep can check the
   * checkout still ships that version. `embedded` reads a network's own `sha256`: the field of a
   * JSON network, or the `policy` metadata of a `.safetensors` one; `canonical` hashes the file's
   * canonical JSON (a routing file).
   */
  artifact?: { file: string; digest: 'embedded' | 'canonical' };
  aliases: string[];
  description: string;
  rollout?: { party?: RolloutSide; enemy?: RolloutSide };
  /** For a hero-ai arm: the balance-cli arm name. */
  hero_ai_arm?: string;
}

export interface CellDef {
  id: string;
  family: Family;
  /** The game mode a routed policy reads (stage, trial, gauntlet, ...). */
  mode?: string;
  /** export-setup's arguments for a rollout cell, without a seed. */
  args?: string[];
  /** For a rollout cell scored by damage rather than victory. */
  damage_target?: number;
}

export interface Anchor {
  policy: string;
  version: string;
  /** Fixed rating, or null until it is calibrated (npm run calibrate). */
  rating: number | null;
  fixed: boolean;
  /** Where a calibrated rating came from, written by npm run calibrate. */
  calibrated?: AnchorCalibration;
}

export interface AnchorCalibration {
  /** The game data the calibration fights were fought on. */
  data_hash: string;
  /** The party policies fought against both enemies, and their fights against them. */
  parties: string[];
  fights: number;
  /** The 95% range of the calibrated rating from the refits. */
  low: number;
  high: number;
  at: string;
}

export interface CellSetDef {
  id: string;
  name: string;
  source: Source;
  split: 'holdout' | 'calibration' | 'custom';
  cells: CellDef[];
  /** Named seed roots (decimal strings). A run uses exactly one of them. */
  seed_roots: Record<string, string>;
  /** Fights per cell, by the same names as seed_roots. */
  trials: Record<string, number>;
  /** Mode-specific setup: the utility-ai manifest, the hero-ai party and floors. */
  setup: Record<string, unknown>;
  anchors: Anchor[];
  /** What the sweep workflow runs on this cell set. */
  sweep: { party: string[]; enemies: string[] } | null;
  version: string;
}

export interface Registry {
  policies: Map<string, PolicyDef>;
  /** Every id and alias, lower-cased, to its policy id. */
  aliases: Map<string, string>;
  cellSets: Map<string, CellSetDef>;
}

export class RegistryError extends Error {}

const SIDES: readonly Side[] = ['party', 'enemy'];
const TUNINGS: readonly Tuning[] = ['hand_tuned', 'learned', 'profile', 'arm'];
const SPLITS = ['holdout', 'calibration', 'custom'] as const;
const SOURCES: readonly Source[] = ['rollout', 'utility-ai', 'hero-ai'];
const SHA256 = /^[0-9a-f]{64}$/;
const INT64 = /^-?[0-9]{1,19}$/;

function fail(where: string, message: string): never {
  throw new RegistryError(`${where}: ${message}`);
}

function record(value: unknown, where: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) fail(where, 'must be a map');
  return value as Record<string, unknown>;
}

function str(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.length === 0) fail(where, 'must be a non-empty string');
  return value;
}

function strList(value: unknown, where: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail(where, 'must be a list');
  return value.map((v, i) => (typeof v === 'number' ? String(v) : str(v, `${where}[${i}]`)));
}

function int64(value: unknown, where: string): string {
  const text = typeof value === 'number' ? String(value) : value;
  if (typeof text !== 'string' || !INT64.test(text)) fail(where, 'must be a 64-bit integer');
  if (typeof value === 'number' && !Number.isSafeInteger(value)) {
    fail(where, 'is too large for a YAML number; quote it');
  }
  return text;
}

function positiveInt(value: unknown, where: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    fail(where, 'must be a positive integer');
  }
  return value;
}

function family(value: unknown, where: string): Family {
  if (!FAMILIES.includes(value as Family)) fail(where, `must be one of ${FAMILIES.join(', ')}`);
  return value as Family;
}

function rolloutSide(value: unknown, where: string): RolloutSide | undefined {
  if (value === undefined) return undefined;
  const raw = record(value, where);
  const modes = raw.modes === undefined ? undefined : record(raw.modes, `${where}.modes`);
  return {
    default: record(raw.default, `${where}.default`),
    ...(modes ? { modes: Object.fromEntries(Object.entries(modes).map(([m, f]) => [m, record(f, `${where}.modes.${m}`)])) } : {}),
  };
}

export function parsePolicies(text: string): Map<string, PolicyDef> {
  const root = record(parseYaml(text), 'policies.yaml');
  const list = root.policies;
  if (!Array.isArray(list)) fail('policies.yaml', 'needs a `policies` list');
  const out = new Map<string, PolicyDef>();
  for (const [i, item] of list.entries()) {
    const raw = record(item, `policies[${i}]`);
    const id = str(raw.id, `policies[${i}].id`);
    const where = `policy ${id}`;
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) fail(where, 'id must be lower-case letters, digits, - or _');
    if (out.has(id)) fail(where, 'is listed twice');
    const tuning = raw.tuning as Tuning;
    if (!TUNINGS.includes(tuning)) fail(where, `tuning must be one of ${TUNINGS.join(', ')}`);
    const sides = strList(raw.sides, `${where}.sides`) as Side[];
    if (sides.length === 0 || sides.some((s) => !SIDES.includes(s))) fail(where, 'sides must list party and/or enemy');
    const versions = raw.versions === 'any' ? 'any' : strList(raw.versions, `${where}.versions`);
    if (versions !== 'any' && versions.length === 0) fail(where, 'needs at least one version, or `any`');
    const artifacts = raw.artifacts === undefined ? {} : record(raw.artifacts, `${where}.artifacts`);
    for (const [v, hash] of Object.entries(artifacts)) {
      if (typeof hash !== 'string' || !SHA256.test(hash)) fail(where, `artifact for version ${v} must be a SHA-256`);
      if (versions !== 'any' && !versions.includes(v)) fail(where, `artifact names version ${v}, which it does not list`);
    }
    const formerRaw = raw.former_artifacts === undefined ? {} : record(raw.former_artifacts, `${where}.former_artifacts`);
    const formerArtifacts: Record<string, string[]> = {};
    for (const [v, hashes] of Object.entries(formerRaw)) {
      const list = strList(hashes, `${where}.former_artifacts.${v}`);
      if (list.some((h) => !SHA256.test(h))) fail(where, `former artifacts for version ${v} must be SHA-256s`);
      if (!(v in artifacts)) fail(where, `former artifacts name version ${v}, which has no artifact`);
      formerArtifacts[v] = list;
    }
    if (tuning === 'learned' && versions !== 'any') {
      const missing = versions.filter((v) => !(v in artifacts));
      if (missing.length) fail(where, `a learned policy needs an artifact hash for version ${missing.join(', ')}`);
    }
    const latest = raw.latest === undefined ? undefined : String(raw.latest);
    if (latest !== undefined && versions !== 'any' && !versions.includes(latest)) fail(where, 'latest is not one of its versions');
    const aiPolicy = raw.ai_policy === undefined || raw.ai_policy === null ? null : raw.ai_policy;
    if (aiPolicy !== null && (typeof aiPolicy !== 'number' || !Number.isInteger(aiPolicy))) fail(where, 'ai_policy must be an integer');
    let artifact: PolicyDef['artifact'];
    if (raw.artifact !== undefined) {
      const a = record(raw.artifact, `${where}.artifact`);
      if (a.digest !== 'embedded' && a.digest !== 'canonical') fail(where, 'artifact.digest is embedded or canonical');
      artifact = { file: str(a.file, `${where}.artifact.file`), digest: a.digest };
    }
    const rolloutRaw = raw.rollout === undefined ? undefined : record(raw.rollout, `${where}.rollout`);
    const rollout = rolloutRaw
      ? { party: rolloutSide(rolloutRaw.party, `${where}.rollout.party`), enemy: rolloutSide(rolloutRaw.enemy, `${where}.rollout.enemy`) }
      : undefined;
    out.set(id, {
      id,
      name: str(raw.name, `${where}.name`),
      ai_policy: aiPolicy as number | null,
      tuning,
      sides,
      versions,
      ...(latest !== undefined ? { latest } : {}),
      artifacts: artifacts as Record<string, string>,
      ...(Object.keys(formerArtifacts).length ? { formerArtifacts } : {}),
      aliases: strList(raw.aliases, `${where}.aliases`),
      description: typeof raw.description === 'string' ? raw.description.trim() : '',
      ...(rollout ? { rollout } : {}),
      ...(artifact ? { artifact } : {}),
      ...(raw.hero_ai_arm !== undefined ? { hero_ai_arm: str(raw.hero_ai_arm, `${where}.hero_ai_arm`) } : {}),
    });
  }
  return out;
}

function anchors(value: unknown, where: string): Anchor[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) fail(where, 'anchors must be a list');
  return value.map((a, i) => {
    const raw = record(a, `${where}.anchors[${i}]`);
    const rating = raw.rating === null || raw.rating === undefined ? null : raw.rating;
    if (rating !== null && typeof rating !== 'number') fail(where, 'an anchor rating is a number or null');
    if (raw.fixed === true && rating === null) fail(where, 'a fixed anchor needs its rating');
    let calibrated: AnchorCalibration | undefined;
    if (raw.calibrated !== undefined) {
      const c = record(raw.calibrated, `${where}.anchors[${i}].calibrated`);
      const n = (k: string) => {
        if (typeof c[k] !== 'number') fail(where, `anchors[${i}].calibrated.${k} must be a number`);
        return c[k] as number;
      };
      calibrated = {
        data_hash: str(c.data_hash, `${where}.anchors[${i}].calibrated.data_hash`),
        parties: strList(c.parties, `${where}.anchors[${i}].calibrated.parties`),
        fights: n('fights'),
        low: n('low'),
        high: n('high'),
        at: str(c.at, `${where}.anchors[${i}].calibrated.at`),
      };
    }
    return {
      policy: str(raw.policy, `${where}.anchors[${i}].policy`),
      version: String(raw.version),
      rating: rating as number | null,
      fixed: raw.fixed === true,
      ...(calibrated ? { calibrated } : {}),
    };
  });
}

function sweep(value: unknown, where: string): CellSetDef['sweep'] {
  if (value === undefined || value === null) return null;
  const raw = record(value, `${where}.sweep`);
  return { party: strList(raw.party, `${where}.sweep.party`), enemies: strList(raw.enemies, `${where}.sweep.enemies`) };
}

/** The hero-ai setup, with balance-cli's own defaults (HeroAiMode.kt) filled in. */
export interface HeroAiSetup {
  hero: string;
  party: string;
  party_heroes: string[];
  floors: [number, number];
  seed: string;
  run_seed: string;
  level: number;
  talents_all: boolean;
}

export const HERO_AI_DEFAULTS: HeroAiSetup = {
  hero: 'hero_acheron',
  party: 'solo',
  party_heroes: [],
  floors: [300, 350],
  seed: '20261128',
  run_seed: '7',
  level: 100,
  talents_all: false,
};

/**
 * @param read reads a file named relative to registry/, for a utility-ai manifest
 */
export async function parseCellSets(text: string, read: (path: string) => Promise<string>): Promise<Map<string, CellSetDef>> {
  const root = record(parseYaml(text), 'cellsets.yaml');
  const list = root.cell_sets;
  if (!Array.isArray(list)) fail('cellsets.yaml', 'needs a `cell_sets` list');
  const out = new Map<string, CellSetDef>();
  for (const [i, item] of list.entries()) {
    const raw = record(item, `cell_sets[${i}]`);
    const id = str(raw.id, `cell_sets[${i}].id`);
    const where = `cell set ${id}`;
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) fail(where, 'id must be lower-case letters, digits, - or _');
    if (out.has(id)) fail(where, 'is listed twice');
    const source = raw.source as Source;
    if (!SOURCES.includes(source)) fail(where, `source must be one of ${SOURCES.join(', ')}`);
    const split = raw.split as CellSetDef['split'];
    if (!SPLITS.includes(split)) fail(where, `split must be one of ${SPLITS.join(', ')}`);

    let cells: CellDef[];
    let seedRoots: Record<string, string>;
    let trials: Record<string, number>;
    let setup: Record<string, unknown>;
    if (source === 'utility-ai') {
      const manifest = record(JSON.parse(await read(str(raw.manifest, `${where}.manifest`))), `${where} manifest`);
      if (manifest.split !== split) fail(where, `split is ${split} but its manifest says ${String(manifest.split)}`);
      const mCells = manifest.cells;
      if (!Array.isArray(mCells) || mCells.length === 0) fail(where, 'manifest has no cells');
      cells = mCells.map((c, j) => {
        const cell = record(c, `${where} manifest cells[${j}]`);
        return { id: str(cell.id, `${where} manifest cells[${j}].id`), family: family(cell.family, `${where} cell ${String(cell.id)}`), mode: typeof cell.source === 'string' ? cell.source : undefined };
      });
      seedRoots = {
        comparison: int64(manifest.seedRoot, `${where} seedRoot`),
        screening: int64(manifest.screeningSeedRoot, `${where} screeningSeedRoot`),
      };
      trials = {
        comparison: positiveInt(manifest.trials, `${where} trials`),
        screening: positiveInt(manifest.screeningTrials ?? 200, `${where} screeningTrials`),
      };
      setup = { manifest };
    } else if (source === 'hero-ai') {
      const h = record(raw.hero_ai, `${where}.hero_ai`);
      const floors = h.floors;
      if (!Array.isArray(floors) || floors.length !== 2 || floors.some((f) => !Number.isInteger(f) || (f as number) < 1)) {
        fail(where, 'hero_ai.floors is [first, last]');
      }
      const [first, last] = floors as [number, number];
      if (last < first) fail(where, 'hero_ai.floors runs backwards');
      const hs: HeroAiSetup = {
        hero: h.hero === undefined ? HERO_AI_DEFAULTS.hero : str(h.hero, `${where}.hero`),
        party: h.party === undefined ? HERO_AI_DEFAULTS.party : str(h.party, `${where}.party`),
        party_heroes: strList(h.party_heroes, `${where}.party_heroes`),
        floors: [first, last],
        seed: int64(h.seed ?? HERO_AI_DEFAULTS.seed, `${where}.seed`),
        run_seed: int64(h.run_seed ?? HERO_AI_DEFAULTS.run_seed, `${where}.run_seed`),
        level: h.level === undefined ? HERO_AI_DEFAULTS.level : positiveInt(h.level, `${where}.level`),
        talents_all: h.talents_all === true,
      };
      cells = [];
      for (let f = first; f <= last; f++) cells.push({ id: `floor_${f}`, family: 'VICTORY', mode: 'tower' });
      seedRoots = { main: hs.seed };
      trials = { main: positiveInt(h.trials, `${where}.hero_ai.trials`) };
      setup = { ...hs };
    } else {
      const rCells = raw.cells;
      if (!Array.isArray(rCells) || rCells.length === 0) fail(where, 'a rollout cell set lists its cells');
      cells = rCells.map((c, j) => {
        const cell = record(c, `${where}.cells[${j}]`);
        const args = strList(cell.args, `${where}.cells[${j}].args`);
        if (args.length === 0) fail(where, `cell ${String(cell.id)} has no export-setup args`);
        if (args.includes('--seed')) fail(where, `cell ${String(cell.id)}: seeds come from the seed root, not args`);
        const target = cell.damage_target;
        if (target !== undefined && (typeof target !== 'number' || target <= 0)) fail(where, 'damage_target must be positive');
        return {
          id: str(cell.id, `${where}.cells[${j}].id`),
          family: family(cell.family ?? 'VICTORY', `${where}.cells[${j}].family`),
          mode: typeof cell.mode === 'string' ? cell.mode : undefined,
          args,
          ...(target !== undefined ? { damage_target: target as number } : {}),
        };
      });
      seedRoots = { main: int64(raw.seed_root, `${where}.seed_root`) };
      trials = { main: positiveInt(raw.trials, `${where}.trials`) };
      if (trials.main! > 999_999) fail(where, 'trials must be under a million');
      setup = {};
    }
    const ids = cells.map((c) => c.id);
    if (new Set(ids).size !== ids.length) fail(where, 'cell ids must be unique');
    // The version covers what the fights are: the cells, how many fights each, and the seeds.
    const version = await shortHash({ source, cells, trials, seed_roots: seedRoots, setup });
    out.set(id, {
      id,
      name: str(raw.name, `${where}.name`),
      source,
      split,
      cells,
      seed_roots: seedRoots,
      trials,
      setup,
      anchors: anchors(raw.anchors, where),
      sweep: sweep(raw.sweep, where),
      version,
    });
  }
  return out;
}

export function buildRegistry(policies: Map<string, PolicyDef>, cellSets: Map<string, CellSetDef>): Registry {
  const aliases = new Map<string, string>();
  for (const p of policies.values()) {
    for (const name of [p.id, ...p.aliases]) {
      const key = name.toLowerCase();
      const taken = aliases.get(key);
      if (taken !== undefined && taken !== p.id) {
        throw new RegistryError(`alias ${name} names both ${taken} and ${p.id}`);
      }
      aliases.set(key, p.id);
    }
  }
  for (const set of cellSets.values()) {
    for (const a of set.anchors) {
      const p = policies.get(a.policy);
      if (!p) throw new RegistryError(`cell set ${set.id}: anchor ${a.policy} is not a policy`);
      if (!p.sides.includes('enemy')) throw new RegistryError(`cell set ${set.id}: anchor ${a.policy} never plays the enemy side`);
      if (p.versions !== 'any' && !p.versions.includes(a.version)) {
        throw new RegistryError(`cell set ${set.id}: anchor ${a.policy} has no version ${a.version}`);
      }
    }
    for (const name of [...(set.sweep?.party ?? []), ...(set.sweep?.enemies ?? [])]) {
      const id = aliases.get(name.split('@')[0]!.toLowerCase());
      if (!id) throw new RegistryError(`cell set ${set.id}: sweep names ${name}, which is not a policy`);
    }
  }
  return { policies, aliases, cellSets };
}

/** Loads the registry from its two files; `read` takes a path relative to registry/. */
export async function loadRegistry(read: (path: string) => Promise<string>): Promise<Registry> {
  const policies = parsePolicies(await read('policies.yaml'));
  const cellSets = await parseCellSets(await read('cellsets.yaml'), read);
  return buildRegistry(policies, cellSets);
}

export function resolvePolicy(registry: Registry, name: string): PolicyDef | undefined {
  const id = registry.aliases.get(name.toLowerCase());
  return id === undefined ? undefined : registry.policies.get(id);
}

/** The seed-root name a run's seed root is under, or undefined if the cell set has no such root. */
export function seedRootName(set: CellSetDef, seedRoot: string): string | undefined {
  return Object.entries(set.seed_roots).find(([, v]) => v === seedRoot)?.[0];
}
