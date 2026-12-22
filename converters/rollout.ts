// rollout --jobs FILE --out FILE [--timing]: one JSON answer line per job (RolloutMode.kt), each
// fight's outcome a letter, V, D or R, in the order of the job's seeds. The sweep writes the jobs from
// a registry cell set (scripts/sweep.ts): TIMING_PARTS jobs per cell and arm, each id
// `<arm>/<cell id>#<first trial>`, its seeds from ingest/seeds.ts. The answer repeats neither the seeds
// nor the policies, so the stamp carries the arms' policies and the cell set, and the seeds are derived
// again here. Each job's `nanos` is kept as one timed part of its cell (speed.cells), which time per
// fight's range redraws (stats/speed.ts).

import type { CellDef, CellSetDef, Registry } from '../ingest/registry.ts';
import { rolloutSeed } from '../ingest/seeds.ts';
import type { FightRow, Outcome, PolicyRef, RunV1, SpeedReport, SpeedRow, TimedCell } from '../ingest/types.ts';
import { buildRun, cellSetOf, ConvertError, type OutputFiles } from './common.ts';
import type { Stamp } from './stamp.ts';

const LETTERS: Record<string, Outcome> = { V: 'win', D: 'loss_dead', R: 'loss_timeout' };
const PER_FIGHT = ['rounds', 'survivors', 'deaths', 'dealt', 'taken', 'healed'] as const;

interface Answer {
  id: string;
  arm: string;
  outcomes: string;
  rounds: number[];
  survivors: number[];
  deaths: number[];
  dealt: number[];
  taken: number[];
  healed: number[];
  firstKill?: number[];
  scored: number[] | null;
  nanos?: number;
}

function parseAnswers(text: string, name: string): Answer[] {
  return text.split('\n').filter((l) => l.trim().length > 0).map((line, i) => {
    let a: Answer;
    try {
      a = JSON.parse(line) as Answer;
    } catch {
      throw new ConvertError(`${name} line ${i + 1} is not JSON`);
    }
    if (typeof a.id !== 'string' || typeof a.arm !== 'string' || typeof a.outcomes !== 'string') {
      throw new ConvertError(`${name} line ${i + 1} is not a rollout answer (id, arm, outcomes)`);
    }
    const n = a.outcomes.length;
    for (const field of PER_FIGHT) {
      if (!Array.isArray(a[field]) || a[field].length !== n) {
        throw new ConvertError(`${name} line ${i + 1}: ${field} must have one value per fight (${n})`);
      }
    }
    if (a.scored !== null && (!Array.isArray(a.scored) || a.scored.length !== n)) {
      throw new ConvertError(`${name} line ${i + 1}: scored must be null or one value per fight`);
    }
    return a;
  });
}

function jobCell(id: string, set: CellSetDef): { cell: CellDef; index: number; start: number } {
  const m = /^(?:.*\/)?([^/]+)#(\d+)$/.exec(id);
  if (!m) throw new ConvertError(`job id ${id} is not [<arm>/]<cell id>#<first trial>`);
  const index = set.cells.findIndex((c) => c.id === m[1]);
  if (index < 0) throw new ConvertError(`job ${id} names a cell ${m[1]} that cell set ${set.id} does not hold`);
  return { cell: set.cells[index]!, index, start: Number(m[2]) };
}

interface Timed {
  fights: number;
  nanos: number;
  family: Map<string, { fights: number; nanos: number }>;
  /** Each job's fights and time, by cell in the cell set's order: the parts time per fight's range redraws. */
  parts: Map<string, { start: number; fights: number; nanos: number }[]>;
}

function timedCells(t: Timed): TimedCell[] {
  return [...t.parts].filter(([, parts]) => parts.length > 0).map(([cell_id, parts]) => {
    const sorted = [...parts].sort((a, b) => a.start - b.start);
    return { cell_id, fights: sorted.map((p) => p.fights), nanos: sorted.map((p) => p.nanos) };
  });
}

function speedOf(timed: Map<string, Timed>, arm: string, baselineArm: string | undefined, machine: string, baseline: PolicyRef | null): SpeedReport | null {
  const mine = timed.get(arm);
  if (!mine || mine.fights === 0) return null;
  const base = baselineArm ? timed.get(baselineArm) : undefined;
  const row = (family: string, fights: number, nanos: number, baseFights?: number, baseNanos?: number): SpeedRow => {
    const perFight = nanos / fights;
    const basePerFight = baseFights && baseNanos ? baseNanos / baseFights : null;
    return { family, fights, per_fight_ns: perFight, per_action_ns: null, ratio_per_fight: basePerFight ? perFight / basePerFight : null, ratio_per_action: null };
  };
  const rows = [...mine.family].map(([f, v]) => row(f, v.fights, v.nanos, base?.family.get(f)?.fights, base?.family.get(f)?.nanos));
  rows.push(row('pooled', mine.fights, mine.nanos, base?.fights, base?.nanos));
  return { method: 'rollout-timing', machine, baseline_policy: base ? baseline : null, rows, cells: timedCells(mine) };
}

export async function convertRollout(stamp: Stamp, files: OutputFiles, registry: Registry): Promise<RunV1[]> {
  const plan = stamp.rollout;
  if (!plan) throw new ConvertError('a rollout stamp must carry the arms\' policies (stamp.rollout), as the sweep writes it');
  const set = cellSetOf(registry, stamp, () => undefined);
  if (set.source !== 'rollout') throw new ConvertError(`cell set ${set.id} is not a rollout cell set`);
  const text = files.get(stamp.output.split('/').pop()!) ?? [...files.values()][0];
  if (text === undefined) throw new ConvertError('the rollout answers file is missing');
  const answers = parseAnswers(text, stamp.output);
  const seedRoot = set.seed_roots.main!;

  // A routed policy (Fluxion) plays a different arm per game mode, so a run is a pair of policies,
  // not an arm: every arm that names the same pair adds to the same run.
  const pairOf = new Map<string, string>();
  const pairs = new Map<string, { party: PolicyRef; enemy: PolicyRef }>();
  for (const [arm, p] of Object.entries(plan.arms)) {
    const key = JSON.stringify([p.party.id, p.party.version, p.enemy.id, p.enemy.version]);
    pairOf.set(arm, key);
    pairs.set(key, p);
  }

  const fightsByPair = new Map<string, FightRow[]>();
  const timed = new Map<string, Timed>();
  for (const a of answers) {
    const pair = pairOf.get(a.arm);
    if (!pair) throw new ConvertError(`answer ${a.id} plays arm ${a.arm}, which the stamp does not describe`);
    const { cell, index, start } = jobCell(a.id, set);
    const rows = fightsByPair.get(pair) ?? [];
    [...a.outcomes].forEach((letter, k) => {
      const outcome = LETTERS[letter];
      if (!outcome) throw new ConvertError(`answer ${a.id}: outcome ${letter} is not V, D or R`);
      const damage = a.scored ? a.scored[k]! : a.dealt[k]!;
      const success = cell.damage_target !== undefined ? damage >= cell.damage_target : outcome === 'win';
      const trial = start + k;
      rows.push({
        cell_id: cell.id,
        family: cell.family,
        trial,
        seed: rolloutSeed(seedRoot, index, trial),
        success,
        outcome,
        rounds: a.rounds[k]!,
        survivors: a.survivors[k]!,
        damage,
      });
    });
    fightsByPair.set(pair, rows);
    if (typeof a.nanos === 'number') {
      const t = timed.get(pair) ?? { fights: 0, nanos: 0, family: new Map(), parts: new Map(set.cells.map((c) => [c.id, []])) };
      t.fights += a.outcomes.length;
      t.nanos += a.nanos;
      const f = t.family.get(cell.family) ?? { fights: 0, nanos: 0 };
      f.fights += a.outcomes.length;
      f.nanos += a.nanos;
      t.family.set(cell.family, f);
      if (a.outcomes.length > 0) t.parts.get(cell.id)!.push({ start, fights: a.outcomes.length, nanos: a.nanos });
      timed.set(pair, t);
    }
  }

  const machine = stamp.origin.machine ?? 'unknown';
  const runs: RunV1[] = [];
  for (const [pair, fights] of fightsByPair) {
    const p = pairs.get(pair)!;
    // Speed is a ratio to the rules on the same machine, fighting the same enemy where this output has that.
    const rules = [...pairs].filter(([, q]) => q.party.id === 'axion');
    const base = rules.find(([, q]) => q.enemy.id === p.enemy.id && q.enemy.version === p.enemy.version) ?? rules[0];
    runs.push(await buildRun({
      source: 'rollout', stamp, set, seedRoot, party: p.party, enemy: p.enemy, fights,
      speed: speedOf(timed, pair, base?.[0], machine, base ? base[1].party : null),
    }));
  }
  return runs;
}
