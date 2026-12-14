// Win rate and its interval, as CLAUDE.md fixes them: the mean over cells of each cell's success rate,
// with a two-level bootstrap (cells, then fights within each cell) for the 95% interval.

import { seededRng, type Rng } from './rng.ts';

export const RESAMPLES = 2000;

/** One cell's fights: how many were fought and how many succeeded. */
export interface CellTally {
  cell_id: string;
  family: string;
  fights: number;
  successes: number;
}

export interface Interval {
  estimate: number;
  low: number;
  high: number;
}

/** Linear-interpolation quantile of sorted values (type 7, as R and NumPy default to). */
export function quantile(sorted: ArrayLike<number>, q: number): number {
  const n = sorted.length;
  if (n === 0) return Number.NaN;
  const h = (n - 1) * q;
  const lo = Math.floor(h);
  const hi = Math.min(lo + 1, n - 1);
  return sorted[lo]! + (h - lo) * (sorted[hi]! - sorted[lo]!);
}

/** Mean over cells of each cell's success rate; cells with no fights do not count. */
export function cellMeanRate(cells: readonly CellTally[]): number | null {
  const used = cells.filter((c) => c.fights > 0);
  if (used.length === 0) return null;
  return used.reduce((s, c) => s + c.successes / c.fights, 0) / used.length;
}

/** Successes among n fights drawn with replacement from a cell whose success rate is p. */
export function resampleCell(n: number, p: number, rng: Rng): number {
  if (p === 0 || p === 1) return p * n;
  let k = 0;
  for (let i = 0; i < n; i++) if (rng.next() < p) k++;
  return k;
}

/**
 * The 95% two-level bootstrap. Drawing n fights with replacement from a cell's own n fights only
 * depends on how many of them succeeded, so a count run (hero AI) and a fight run resample alike; the
 * fights' own seeds only matter when two groups are paired, in head-to-head.
 */
export function bootstrapWinRate(cells: readonly CellTally[], seed: string, resamples = RESAMPLES): Interval | null {
  const used = cells.filter((c) => c.fights > 0);
  const estimate = cellMeanRate(used);
  if (estimate === null) return null;
  const rng = seededRng(seed);
  const means = new Float64Array(resamples);
  const m = used.length;
  for (let b = 0; b < resamples; b++) {
    let total = 0;
    for (let j = 0; j < m; j++) {
      const c = used[rng.int(m)]!;
      total += resampleCell(c.fights, c.successes / c.fights, rng) / c.fights;
    }
    means[b] = total / m;
  }
  means.sort();
  return { estimate, low: quantile(means, 0.025), high: quantile(means, 0.975) };
}

/** The mean over cells of a per-cell mean; null when no cell has the measure. */
export function cellMean(values: ReadonlyMap<string, { sum: number; n: number }>): number | null {
  let total = 0;
  let cells = 0;
  for (const v of values.values()) {
    if (v.n === 0) continue;
    total += v.sum / v.n;
    cells++;
  }
  return cells === 0 ? null : total / cells;
}
