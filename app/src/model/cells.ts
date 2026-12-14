// The board broken down by cell and by how fights ended, read off each row's stored summary: the
// per-cell scores ingest keeps for the ratings fit, and the outcome shares it bootstraps. Nothing is
// resampled here; an interval the summary does not hold is shown as missing, never made up.

import type { Interval } from '../../../stats/winrate.ts';
import type { LeaderRow } from './leaderboard.ts';
import { OUTCOME_NAMES } from './fights.ts';

export interface CellTile {
  label: string;
  group_id: string;
  cell_id: string;
  /** Successes over fights on this cell. */
  rate: number;
  successes: number;
  fights: number;
}

export interface CellColumn {
  cell_id: string;
  /** Mean success rate over the rows that played the cell. */
  mean: number;
  /** Best row minus worst row on this cell: how much the cell tells the rows apart. */
  spread: number;
}

export interface CellMap {
  /** Easiest cell first, by mean success over the rows. */
  columns: CellColumn[];
  /** Row labels in the board's own order. */
  rows: string[];
  tiles: CellTile[];
  /** Rows whose summary predates per-cell scores, so they cannot be placed on the map. */
  missing: string[];
}

export function cellMap(rows: readonly LeaderRow[]): CellMap {
  const tiles: CellTile[] = [];
  const missing: string[] = [];
  const shown: string[] = [];
  for (const r of rows) {
    const scores = r.group.scores;
    if (!scores) {
      missing.push(r.label);
      continue;
    }
    shown.push(r.label);
    for (const [cell_id, [wins, draws, losses]] of Object.entries(scores)) {
      const fights = wins + draws + losses;
      if (fights === 0) continue;
      tiles.push({ label: r.label, group_id: r.group.group_id, cell_id, rate: wins / fights, successes: wins, fights });
    }
  }
  const byCell = new Map<string, number[]>();
  for (const t of tiles) byCell.set(t.cell_id, [...(byCell.get(t.cell_id) ?? []), t.rate]);
  const columns = [...byCell].map(([cell_id, rates]) => ({
    cell_id,
    mean: rates.reduce((s, x) => s + x, 0) / rates.length,
    spread: Math.max(...rates) - Math.min(...rates),
  }));
  columns.sort((a, b) => b.mean - a.mean || a.cell_id.localeCompare(b.cell_id));
  return { columns, rows: shown, tiles, missing };
}

/** The cells that tell the rows apart most, widest gap first; a cell every row wins or loses alike is left out. */
export function separatingCells(map: CellMap, top = 3): CellColumn[] {
  return [...map.columns]
    .filter((c) => c.spread > 0)
    .sort((a, b) => b.spread - a.spread || a.cell_id.localeCompare(b.cell_id))
    .slice(0, top);
}

export type OutcomeKind = 'success' | 'timeout' | 'dead';

export const OUTCOME_KINDS: readonly OutcomeKind[] = ['success', 'timeout', 'dead'];

export const OUTCOME_LABELS: Record<OutcomeKind, string> = {
  success: 'Succeeded',
  timeout: 'Lost at the round limit',
  dead: 'Lost with every hero dead',
};

export interface OutcomePoint {
  label: string;
  kind: OutcomeKind;
  estimate: number;
  /** Null when the summary was written before outcome intervals were stored. */
  low: number | null;
  high: number | null;
  cells: number;
  fights: number;
}

export interface OutcomeView {
  points: OutcomePoint[];
  /** Rows whose losses are shown without an interval, until the summaries are rebuilt. */
  noInterval: string[];
  /** Count runs (the hero AI mode) keep no outcomes, so they are listed instead of drawn. */
  countRuns: string[];
  /** Rows with errors: each is a failure that is neither kind of loss. */
  withErrors: string[];
}

const meanOverCells = (scores: Record<string, [number, number, number]>, pick: (s: [number, number, number]) => number): number => {
  const cells = Object.values(scores).filter(([w, d, l]) => w + d + l > 0);
  return cells.reduce((s, c) => s + pick(c) / (c[0] + c[1] + c[2]), 0) / cells.length;
};

/**
 * For each row: the success rate, and the shares of fights lost at the round limit and with every hero
 * dead, all as the mean over cells, so the three sit on the win rate's own scale.
 */
export function outcomeView(rows: readonly LeaderRow[]): OutcomeView {
  const out: OutcomeView = { points: [], noInterval: [], countRuns: [], withErrors: [] };
  for (const r of rows) {
    const g = r.group;
    if (g.rows === 'cells' || g.outcomes === null) {
      out.countRuns.push(r.label);
      continue;
    }
    if (!g.win_rate) continue;
    const at = (kind: OutcomeKind, i: Interval | { estimate: number; low: null; high: null }): OutcomePoint => ({
      label: r.label, kind, estimate: i.estimate, low: i.low, high: i.high, cells: g.cells, fights: g.fights,
    });
    out.points.push(at('success', g.win_rate));
    if (g.outcomes) {
      out.points.push(at('timeout', g.outcomes.timeout), at('dead', g.outcomes.dead));
    } else if (g.scores) {
      out.noInterval.push(r.label);
      out.points.push(
        at('timeout', { estimate: meanOverCells(g.scores, ([, d]) => d), low: null, high: null }),
        // Without the stored split, the losses column holds every-hero-dead and errors together.
        at('dead', { estimate: meanOverCells(g.scores, ([, , l]) => l), low: null, high: null }),
      );
    }
    if ((g.error_rate ?? 0) > 0) out.withErrors.push(r.label);
  }
  return out;
}

/** What a count run's failures show as in the fight totals: it keeps no outcomes to split them by. */
export const NOT_SPLIT = 'Lost (not split)';

/** The fight totals' categories, in stacking order. */
export const TOTAL_ORDER: readonly string[] = [OUTCOME_NAMES.win, OUTCOME_NAMES.loss_timeout, OUTCOME_NAMES.loss_dead, OUTCOME_NAMES.error, NOT_SPLIT];

export interface TotalBar {
  label: string;
  outcome: string;
  fights: number;
}

export interface FightTotals {
  bars: TotalBar[];
  /** The categories present, in stacking order: the colour scale's domain. */
  outcomes: string[];
  /** Rows whose summaries have no per-cell scores yet. */
  missing: string[];
  /** Rows from count runs, whose failures are one bar. */
  countRuns: string[];
}

/**
 * Every row's fights counted by how they ended, from its per-cell scores. Counts, not rates, so a bar
 * is the right mark: a row's bar is as long as the fights it ran. Errors come from the stored error rate
 * and are taken out of the losses, which hold them together with every-hero-dead losses.
 */
export function fightTotals(rows: readonly LeaderRow[]): FightTotals {
  const out: FightTotals = { bars: [], outcomes: [], missing: [], countRuns: [] };
  for (const r of rows) {
    const g = r.group;
    if (!g.scores) {
      out.missing.push(r.label);
      continue;
    }
    let won = 0;
    let timeout = 0;
    let lost = 0;
    for (const [s, d, l] of Object.values(g.scores)) {
      won += s;
      timeout += d;
      lost += l;
    }
    const add = (outcome: string, fights: number) => fights > 0 && out.bars.push({ label: r.label, outcome, fights });
    add(OUTCOME_NAMES.win, won);
    if (g.rows === 'cells') {
      out.countRuns.push(r.label);
      add(NOT_SPLIT, timeout + lost);
      continue;
    }
    const errors = Math.min(lost, Math.round((g.error_rate ?? 0) * g.fights));
    add(OUTCOME_NAMES.loss_timeout, timeout);
    add(OUTCOME_NAMES.loss_dead, lost - errors);
    add(OUTCOME_NAMES.error, errors);
  }
  const present = new Set(out.bars.map((b) => b.outcome));
  out.outcomes = TOTAL_ORDER.filter((o) => present.has(o));
  return out;
}

/** The value at share `p` of sorted numbers, interpolating between neighbours (DuckDB's quantile_cont). */
export function quantile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const at = (sorted.length - 1) * p;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (at - lo);
}

/** One policy's success rates across its cells, as a box: lowest, quartiles, median, highest, and mean. */
export interface Spread {
  label: string;
  cells: number;
  min: number;
  q1: number;
  median: number;
  q3: number;
  max: number;
  /** The mean over cells: the win rate, when the row has every cell. */
  mean: number;
}

/**
 * Each row's spread of per-cell success rates, in the map's row order. Two policies with the same win
 * rate can get there differently: steady on every cell, or perfect on some and hopeless on others.
 */
export function cellSpread(map: CellMap): Spread[] {
  return map.rows.flatMap((label) => {
    const rates = map.tiles.filter((t) => t.label === label).map((t) => t.rate).sort((a, b) => a - b);
    if (rates.length === 0) return [];
    return [{
      label, cells: rates.length, min: rates[0]!, q1: quantile(rates, 0.25), median: quantile(rates, 0.5), q3: quantile(rates, 0.75),
      max: rates[rates.length - 1]!, mean: rates.reduce((s, r) => s + r, 0) / rates.length,
    }];
  });
}

/** One point of a difficulty curve: a row's success rate on the cell at `rank`, 1 being the easiest. */
export interface CurvePoint {
  label: string;
  cell_id: string;
  rank: number;
  rate: number;
  successes: number;
  fights: number;
}

/**
 * Every row's success rate on each cell, with cells ranked easiest to hardest by their mean over the
 * rows shown (the cell map's column order), so a line's fall shows where a policy breaks down.
 */
export function difficultyCurve(map: CellMap): CurvePoint[] {
  const rank = new Map(map.columns.map((c, i) => [c.cell_id, i + 1]));
  return map.tiles
    .map((t) => ({ label: t.label, cell_id: t.cell_id, rank: rank.get(t.cell_id)!, rate: t.rate, successes: t.successes, fights: t.fights }))
    .sort((a, b) => a.label.localeCompare(b.label) || a.rank - b.rank);
}
