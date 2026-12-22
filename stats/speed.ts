// Time per fight and its range. balance-cli times a job, not a fight (each fight is timed on its own
// and the job's fights summed), and the sweep cuts every cell into TIMING_PARTS jobs, so a run holds a
// few timed parts per cell. Time per fight is all the time over all the fights. Its range is a 95%
// bootstrap that keeps every cell and redraws each cell's parts: the cells are the cell set's, fixed,
// so only how long the same cells take from one timing to the next is left to vary. Cells are not
// redrawn as the win rate's are, because a cell set with one slow tower would then range over how
// many towers it happened to hold, which says nothing about the policy's speed.

import type { TimedCell } from '../ingest/types.ts';
import { seededRng } from './rng.ts';
import { quantile, RESAMPLES } from './winrate.ts';

export interface TimeRange {
  /** Nanoseconds per fight over every timed part. */
  estimate_ns: number;
  /** The 95% range; null when no cell was timed in more than one part. */
  low_ns: number | null;
  high_ns: number | null;
  fights: number;
  cells: number;
  parts: number;
}

/** Seeded with `<group id>/time`, so the same parts always give the same range. */
export function timePerFight(cells: readonly TimedCell[], seed: string, resamples = RESAMPLES): TimeRange | null {
  const used = cells.filter((c) => c.fights.length > 0 && c.fights.length === c.nanos.length);
  const fights = used.reduce((s, c) => s + c.fights.reduce((a, b) => a + b, 0), 0);
  if (fights === 0) return null;
  const nanos = used.reduce((s, c) => s + c.nanos.reduce((a, b) => a + b, 0), 0);
  const parts = used.reduce((s, c) => s + c.fights.length, 0);
  const out: TimeRange = { estimate_ns: nanos / fights, low_ns: null, high_ns: null, fights, cells: used.length, parts };
  if (!used.some((c) => c.fights.length > 1)) return out;

  const rng = seededRng(seed);
  const draws = new Float64Array(resamples);
  for (let b = 0; b < resamples; b++) {
    let f = 0;
    let n = 0;
    for (const c of used) {
      const k = c.fights.length;
      for (let j = 0; j < k; j++) {
        const pick = k === 1 ? 0 : rng.int(k);
        f += c.fights[pick]!;
        n += c.nanos[pick]!;
      }
    }
    draws[b] = n / f;
  }
  draws.sort();
  out.low_ns = quantile(draws, 0.025);
  out.high_ns = quantile(draws, 0.975);
  return out;
}
