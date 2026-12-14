// utility-ai --manifest M --out DIR [--benchmark]: trials.csv (every comparison trial, four arms),
// screening.csv (the rules on the screening seeds), metadata.json and, with --benchmark,
// performance.json. Source: GachaGameKMP tools/balance-cli/.../UtilityAiMode.kt and AiBenchmark.kt.
//
// An arm's first letter is the party's policy and the second the enemies' (AiModel.kt): R the ordered
// rules (Axion), U the utility AI on the profile the metadata names. One output is therefore up to four
// runs on the comparison seeds, plus the rules-versus-rules run on the screening seeds.

import { shortHash } from '../ingest/hash.ts';
import type { CellSetDef, Registry } from '../ingest/registry.ts';
import type { FightRow, Outcome, PolicyRef, RunV1, SpeedReport, SpeedRow } from '../ingest/types.ts';
import { bool, buildRun, cellSetOf, ConvertError, int, num, type OutputFiles, parseCsv, requireColumns } from './common.ts';
import type { Stamp } from './stamp.ts';

const COLUMNS = [
  'cell', 'family', 'arm', 'trial', 'seed', 'partySuccess', 'enemyCombatVictory', 'outcome', 'rounds',
  'retainedHp', 'damage', 'poolProgress', 'eligible', 'pacingEligible', 'fights', 'survivors', 'executedActions',
];

const OUTCOMES: Record<string, Outcome> = { VICTORY: 'win', DEFEAT: 'loss_dead', ROUND_LIMIT: 'loss_timeout' };
const ARMS = ['RR', 'UR', 'RU', 'UU'] as const;
type Arm = (typeof ARMS)[number];

interface Metadata {
  schemaVersion: number;
  policyId: string;
  profileHash?: string;
  contentVersion: number;
  contentManifestHash: string;
  manifest: { seedRoot: number | string; screeningSeedRoot: number | string; trials: number; screeningTrials: number; split: string; cells: { id: string; family: string }[] };
}

interface Estimate {
  family: string;
  arm: string;
  trialsPerBlock: number;
  medianNanosPerWholeTrial: number;
  medianNanosPerExecutedAction: number | null;
  ratio: number | null;
}

/**
 * metadata.json writes the seed roots as JSON numbers, and a seed root can pass 2^53. Read them from the
 * text, not from JSON.parse, so the stored root is the root balance-cli used.
 */
function rawNumber(text: string, key: string): string {
  const match = new RegExp(`"${key}"\\s*:\\s*(-?\\d+)`).exec(text);
  if (!match) throw new ConvertError(`metadata.json has no ${key}`);
  return match[1]!;
}

function fightRows(rows: Record<string, string>[], name: string): FightRow[] {
  return rows.map((r, i) => {
    const at = `${name} line ${i + 2}`;
    const outcome = OUTCOMES[r.outcome!];
    if (!outcome) throw new ConvertError(`${at}: unknown outcome ${String(r.outcome)}`);
    if (!/^-?\d{1,19}$/.test(r.seed ?? '')) throw new ConvertError(`${at}: seed ${String(r.seed)} is not a 64-bit integer`);
    return {
      cell_id: r.cell!,
      family: r.family as FightRow['family'],
      trial: int(r.trial, `${at} trial`),
      seed: r.seed!,
      success: bool(r.partySuccess, `${at} partySuccess`),
      outcome,
      rounds: int(r.rounds, `${at} rounds`),
      hp: num(r.retainedHp, `${at} retainedHp`),
      survivors: int(r.survivors, `${at} survivors`),
      damage: int(r.damage, `${at} damage`),
      pool_progress: num(r.poolProgress, `${at} poolProgress`),
      actions: int(r.executedActions, `${at} executedActions`),
    };
  });
}

function sameManifest(set: CellSetDef, meta: Metadata, roots: { comparison: string; screening: string }): boolean {
  const m = set.setup.manifest as Metadata['manifest'] | undefined;
  if (!m) return false;
  return (
    set.seed_roots.comparison === roots.comparison &&
    set.seed_roots.screening === roots.screening &&
    m.trials === meta.manifest.trials &&
    (m.screeningTrials ?? 200) === meta.manifest.screeningTrials &&
    m.split === meta.manifest.split &&
    m.cells.length === meta.manifest.cells.length &&
    m.cells.every((c, i) => c.id === meta.manifest.cells[i]!.id)
  );
}

export async function convertUtilityAi(stamp: Stamp, files: OutputFiles, registry: Registry): Promise<RunV1[]> {
  const metaText = files.get('metadata.json');
  if (metaText === undefined) throw new ConvertError('a utility-ai output needs its metadata.json');
  const meta = JSON.parse(metaText) as Metadata;
  if (meta.schemaVersion !== 1) throw new ConvertError(`metadata.json schemaVersion ${meta.schemaVersion} is not one this converter reads`);
  if (meta.contentManifestHash !== stamp.game.data_hash) {
    throw new ConvertError(`the stamp's data hash ${stamp.game.data_hash} is not the ${meta.contentManifestHash} balance-cli wrote; the stamp belongs to another build`);
  }
  const roots = { comparison: rawNumber(metaText, 'seedRoot'), screening: rawNumber(metaText, 'screeningSeedRoot') };
  const set = cellSetOf(registry, stamp, () =>
    [...registry.cellSets.values()].find((s) => s.source === 'utility-ai' && sameManifest(s, meta, roots)),
  );
  if (set.source !== 'utility-ai') throw new ConvertError(`cell set ${set.id} is not a utility-ai cell set`);

  const rules: PolicyRef = { id: 'axion', version: '1' };
  const utility: PolicyRef | null = meta.profileHash ? { id: 'utility', version: meta.profileHash.slice(0, 16) } : null;
  const policy = (letter: string): PolicyRef => {
    if (letter === 'R') return rules;
    if (!utility) throw new ConvertError('an arm plays the utility AI but metadata.json names no profile hash');
    return utility;
  };

  const speedByArm = await speedReports(files, stamp, rules);
  const runs: RunV1[] = [];

  const trials = files.get('trials.csv');
  if (trials !== undefined) {
    const rows = parseCsv(trials, 'trials.csv');
    requireColumns(rows, COLUMNS, 'trials.csv');
    const byArm = new Map<string, Record<string, string>[]>();
    for (const r of rows) {
      if (!ARMS.includes(r.arm as Arm)) throw new ConvertError(`trials.csv names an arm ${String(r.arm)}; the arms are ${ARMS.join(', ')}`);
      byArm.set(r.arm!, [...(byArm.get(r.arm!) ?? []), r]);
    }
    for (const arm of ARMS) {
      const armRows = byArm.get(arm);
      if (!armRows) continue;
      runs.push(await buildRun({
        source: 'utility-ai', stamp, set, seedRoot: roots.comparison,
        party: policy(arm[0]!), enemy: policy(arm[1]!),
        fights: fightRows(armRows, `trials.csv (${arm})`),
        speed: speedByArm.get(arm) ?? null,
      }));
    }
  }

  const screening = files.get('screening.csv');
  if (screening !== undefined) {
    const rows = parseCsv(screening, 'screening.csv');
    requireColumns(rows, COLUMNS, 'screening.csv');
    if (rows.some((r) => r.arm !== 'RR')) throw new ConvertError('screening.csv holds only the rules-versus-rules arm');
    runs.push(await buildRun({
      source: 'utility-ai', stamp, set, seedRoot: roots.screening,
      party: rules, enemy: rules, fights: fightRows(rows, 'screening.csv'),
    }));
  }

  if (runs.length === 0) throw new ConvertError('the output has neither trials.csv nor screening.csv');
  return runs;
}

async function speedReports(files: OutputFiles, stamp: Stamp, baseline: PolicyRef): Promise<Map<string, SpeedReport>> {
  const text = files.get('performance.json');
  const out = new Map<string, SpeedReport>();
  if (text === undefined) return out;
  const perf = JSON.parse(text) as { schemaVersion: number; environment: Record<string, string>; estimates: Estimate[] };
  if (perf.schemaVersion !== 1) throw new ConvertError(`performance.json schemaVersion ${perf.schemaVersion} is not one this converter reads`);
  const machine = stamp.origin.machine ?? (await shortHash(perf.environment));
  const rr = new Map(perf.estimates.filter((e) => e.arm === 'RR').map((e) => [e.family, e]));
  for (const arm of ARMS) {
    const rows: SpeedRow[] = perf.estimates.filter((e) => e.arm === arm).map((e) => {
      const base = rr.get(e.family);
      const perAction = e.medianNanosPerExecutedAction;
      const basePerAction = base?.medianNanosPerExecutedAction ?? null;
      return {
        family: e.family === 'pooled' ? 'pooled' : e.family,
        fights: e.trialsPerBlock,
        per_fight_ns: e.medianNanosPerWholeTrial,
        per_action_ns: perAction,
        ratio_per_fight: e.ratio,
        ratio_per_action: perAction !== null && basePerAction ? perAction / basePerAction : null,
      };
    });
    if (rows.length) out.set(arm, { method: 'utility-ai-benchmark', machine, baseline_policy: baseline, rows });
  }
  return out;
}
