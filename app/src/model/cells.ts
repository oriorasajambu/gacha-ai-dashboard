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
