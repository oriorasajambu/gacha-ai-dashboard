// One summary row per run group, computed at ingest and stored in runs/summaries.json, so the
// leaderboard reads a few kilobytes instead of every fight. A run group is one party policy version on
// one cell set version against one enemy policy version with one game data hash: the runs a
// leaderboard row may stand for. When a group holds several runs (the same setup on another game
// commit), its newest run is the one summarized.

import { shortHash } from '../ingest/hash.ts';
import type { IndexEntry, PolicyRef, SpeedReport, SpeedRow } from '../ingest/types.ts';
import type { Regression } from './regression.ts';
import { timePerFight } from './speed.ts';
import { bootstrapWinRate, cellMean, RESAMPLES, type CellTally, type Interval } from './winrate.ts';

export const SUMMARIES_PATH = 'runs/summaries.json';

export interface FamilySummary extends Interval {
  cells: number;
  fights: number;
}

export interface GroupSpeed {
  machine: string;
  ratio_per_fight: number | null;
  ratio_per_action: number | null;
  baseline: PolicyRef | null;
  /**
   * Time per fight in nanoseconds on `machine`, and its 95% range from the run's timed parts
   * (stats/speed.ts, seeded `<group id>/time`); the range is null for a run timed as one job per cell.
   * Missing from summaries written before it was added.
   */
  per_fight_ns?: number | null;
  per_fight_low_ns?: number | null;
  per_fight_high_ns?: number | null;
  /** How many fights, cells and timed parts the time rests on; null when the run kept no parts. */
  timed?: { fights: number; cells: number; parts: number } | null;
}

export interface GroupSummary {
  group_id: string;
  /** The run the numbers come from, and how many runs the group holds. */
  run_id: string;
  runs: number;
  source: IndexEntry['source'];
  rows: IndexEntry['rows'];
  created_at: string;
  party_policy: PolicyRef;
  enemy_policy: PolicyRef;
  cell_set: IndexEntry['cell_set'];
  data_hash: string;
  content_version: number | null;
  cells: number;
  fights: number;
  coverage: number;
  win_rate: Interval | null;
  by_family: Record<string, FamilySummary>;
  mean_rounds: number | null;
  mean_hp: number | null;
  mean_survivors: number | null;
  /** Errors as a share of fights; null for a count run, which keeps no outcomes. */
  error_rate: number | null;
  /** Pooled speed against the rules policy on the same machine; null when the run was not timed. */
  speed: GroupSpeed | null;
  resamples: number;
  /**
   * Against the previous group of the same party policy under the same comparability key; null for the
   * first of its line or when the two share no cell. Missing from summaries written before phase 3.
   */
  regression?: Regression | null;
  /**
   * Per cell, [wins, draws, losses] for the ratings fit: a success is a win, a round-limit loss a draw,
   * anything else (every hero dead, an error) a loss. A count run keeps no outcomes, so its failures are
   * all losses. Missing from summaries written before phase 4.
   */
  scores?: Record<string, [number, number, number]>;
  /**
   * How the fights that did not succeed ended, each as a share with its 95% interval, bootstrapped like
   * the win rate (seeded `<group id>/outcome/<kind>`). Null for a count run, which keeps no outcomes.
   * Missing from summaries written before it was added; the site then shows the shares from `scores`
   * without an interval.
   */
  outcomes?: { timeout: Interval; dead: Interval } | null;
}

export interface Summaries {
  schema: 'gacha-ai-bench/summaries/v1';
  generated_at: string;
  groups: GroupSummary[];
}

/** What makes two runs one group. Artifact hashes ride on the version, so they are not part of it. */
export function groupKey(e: Pick<IndexEntry, 'party_policy' | 'enemy_policy' | 'cell_set' | 'game'>): unknown {
  return [e.party_policy.id, e.party_policy.version, e.enemy_policy.id, e.enemy_policy.version, e.cell_set.id, e.cell_set.version, e.game.data_hash];
}

export function groupId(e: Pick<IndexEntry, 'party_policy' | 'enemy_policy' | 'cell_set' | 'game'>): Promise<string> {
  return shortHash(groupKey(e));
}

type Row = Record<string, unknown>;
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

interface Acc {
  family: string;
  fights: number;
  successes: number;
  errors: number;
  draws: number;
  dead: number;
  rounds: { sum: number; n: number };
  hp: { sum: number; n: number };
  survivors: { sum: number; n: number };
}

function tally(entry: IndexEntry, rows: readonly Row[]): Map<string, Acc> {
  const cells = new Map<string, Acc>();
  const acc = (r: Row): Acc => {
    const id = String(r.cell_id);
    let a = cells.get(id);
    if (!a) {
      a = { family: String(r.family), fights: 0, successes: 0, errors: 0, draws: 0, dead: 0, rounds: { sum: 0, n: 0 }, hp: { sum: 0, n: 0 }, survivors: { sum: 0, n: 0 } };
      cells.set(id, a);
    }
    return a;
  };
  const add = (m: { sum: number; n: number }, v: number | null, weight = 1) => {
    if (v === null || Number.isNaN(v)) return;
    m.sum += v * weight;
    m.n += weight;
  };
  for (const r of rows) {
    const a = acc(r);
    if (entry.rows === 'fights') {
      a.fights++;
      if (r.success === true) a.successes++;
      if (r.outcome === 'error') a.errors++;
      if (r.success !== true && r.outcome === 'loss_timeout') a.draws++;
      if (r.success !== true && r.outcome === 'loss_dead') a.dead++;
      add(a.rounds, num(r.rounds));
      add(a.hp, num(r.hp));
      add(a.survivors, num(r.survivors));
    } else {
      const fights = Number(r.fights);
      a.fights += fights;
      a.successes += Number(r.successes);
      // A count row's means are over its own fights, so they are weighted back into fight totals.
      add(a.rounds, num(r.mean_rounds), fights);
      add(a.survivors, num(r.mean_survivors), fights);
    }
  }
  return cells;
}

/**
 * Summarizes a run from its stored rows: Parquet rows read back, or the rows ingest is about to write.
 * The bootstrap seed is the group id, so the same rows always give the same interval.
 */
export async function summarize(entry: IndexEntry, rows: readonly Row[], runsInGroup: number): Promise<GroupSummary> {
  const group_id = await groupId(entry);
  const cells = tally(entry, rows);
  const tallies: CellTally[] = [...cells].map(([cell_id, a]) => ({ cell_id, family: a.family, fights: a.fights, successes: a.successes }));
  const fights = tallies.reduce((s, c) => s + c.fights, 0);
  const by_family: Record<string, FamilySummary> = {};
  for (const family of [...new Set(tallies.map((t) => t.family))].sort()) {
    const subset = tallies.filter((t) => t.family === family);
    const interval = bootstrapWinRate(subset, `${group_id}/${family}`);
    if (interval) by_family[family] = { ...interval, cells: subset.length, fights: subset.reduce((s, c) => s + c.fights, 0) };
  }
  const measure = (pick: (a: Acc) => { sum: number; n: number }) => cellMean(new Map([...cells].map(([id, a]) => [id, pick(a)])));
  const errors = [...cells.values()].reduce((s, a) => s + a.errors, 0);
  const pooled = entry.speed?.rows.find((r) => r.family === 'pooled') ?? null;
  return {
    group_id,
    run_id: entry.run_id,
    runs: runsInGroup,
    source: entry.source,
    rows: entry.rows,
    created_at: entry.created_at,
    party_policy: entry.party_policy,
    enemy_policy: entry.enemy_policy,
    cell_set: entry.cell_set,
    data_hash: entry.game.data_hash,
    content_version: entry.game.content_version ?? null,
    cells: tallies.length,
    fights,
    coverage: entry.coverage.share,
    win_rate: bootstrapWinRate(tallies, group_id),
    by_family,
    mean_rounds: measure((a) => a.rounds),
    mean_hp: measure((a) => a.hp),
    mean_survivors: measure((a) => a.survivors),
    error_rate: entry.rows === 'fights' && fights > 0 ? errors / fights : null,
    speed: entry.speed && pooled ? groupSpeed(entry.speed, pooled, group_id) : null,
    resamples: RESAMPLES,
    outcomes: entry.rows === 'fights' ? outcomeShares(group_id, cells) : null,
    scores: Object.fromEntries([...cells].sort(([x], [y]) => x.localeCompare(y)).map(([id, a]) => [id, [a.successes, a.draws, a.fights - a.successes - a.draws]])),
  };
}

function groupSpeed(speed: SpeedReport, pooled: SpeedRow, group_id: string): GroupSpeed {
  const time = speed.cells?.length ? timePerFight(speed.cells, `${group_id}/time`) : null;
  return {
    machine: speed.machine,
    ratio_per_fight: pooled.ratio_per_fight ?? null,
    ratio_per_action: pooled.ratio_per_action ?? null,
    baseline: speed.baseline_policy ?? null,
    // The pooled row is the time over every fight; the parts give the same total, and only add its range.
    per_fight_ns: pooled.per_fight_ns,
    per_fight_low_ns: time?.low_ns ?? null,
    per_fight_high_ns: time?.high_ns ?? null,
    timed: time ? { fights: time.fights, cells: time.cells, parts: time.parts } : null,
  };
}

/** The round-limit and all-dead shares of failed fights, each bootstrapped as a rate over cells. */
function outcomeShares(group_id: string, cells: ReadonlyMap<string, Acc>): { timeout: Interval; dead: Interval } | null {
  const of = (pick: (a: Acc) => number): CellTally[] =>
    [...cells].map(([cell_id, a]) => ({ cell_id, family: a.family, fights: a.fights, successes: pick(a) }));
  const timeout = bootstrapWinRate(of((a) => a.draws), `${group_id}/outcome/timeout`);
  const dead = bootstrapWinRate(of((a) => a.dead), `${group_id}/outcome/dead`);
  return timeout && dead ? { timeout, dead } : null;
}

/** Which run of a group is summarized: the newest, and on a tie the one ingested last. */
export function newer(a: Pick<IndexEntry, 'created_at' | 'run_id'>, b: Pick<IndexEntry, 'created_at' | 'run_id'>): boolean {
  return a.created_at > b.created_at;
}
