// Win rate against speed. Speed is only ever a ratio to the rules policy timed on the same machine, and
// the per-fight and per-action ratios are different measures, so the page shows one at a time.

import type { LeaderRow } from './leaderboard.ts';

export type SpeedMetric = 'fight' | 'action';

/** GachaGameKMP's limit: a policy may take at most twice the rules policy's time. */
export const SPEED_LIMIT = 2;

export interface SpeedPoint {
  label: string;
  group_id: string;
  ratio: number;
  estimate: number;
  low: number;
  high: number;
  machine: string;
  overLimit: boolean;
}

export interface SpeedView {
  points: SpeedPoint[];
  /** Rows with no speed report, or none for this metric: counted, never plotted at zero. */
  missing: LeaderRow[];
  machines: string[];
}

export function speedView(rows: readonly LeaderRow[], metric: SpeedMetric): SpeedView {
  const points: SpeedPoint[] = [];
  const missing: LeaderRow[] = [];
  for (const r of rows) {
    const s = r.group.speed;
    const ratio = metric === 'fight' ? s?.ratio_per_fight : s?.ratio_per_action;
    if (!s || ratio === null || ratio === undefined || r.estimate === null || r.low === null || r.high === null) {
      missing.push(r);
      continue;
    }
    points.push({ label: r.label, group_id: r.group.group_id, ratio, estimate: r.estimate, low: r.low, high: r.high, machine: s.machine, overLimit: ratio > SPEED_LIMIT });
  }
  return { points, missing, machines: [...new Set(points.map((p) => p.machine))].sort() };
}
