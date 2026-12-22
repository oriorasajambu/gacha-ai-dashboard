// Win rate against speed. Speed is only ever a ratio to the rules policy timed on the same machine, and
// the per-fight and per-action ratios are different measures, so the page shows one at a time.

import type { RunIndex } from '../../../ingest/types.ts';
import type { GroupSummary } from '../../../stats/summary.ts';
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

/**
 * A summary written before time per fight was kept has only the ratios. Its run's pooled time is in the
 * index all the same, so the board shows that time, without a range, until `npm run summarize` or the
 * next ingest rewrites the summary.
 */
export function withIndexTimes(groups: readonly GroupSummary[], index: RunIndex | null): GroupSummary[] {
  if (!index) return [...groups];
  const runs = new Map(index.runs.map((r) => [r.run_id, r]));
  return groups.map((g) => {
    if (!g.speed || g.speed.per_fight_ns !== undefined) return g;
    const pooled = runs.get(g.run_id)?.speed?.rows.find((r) => r.family === 'pooled');
    if (!pooled) return g;
    return { ...g, speed: { ...g.speed, per_fight_ns: pooled.per_fight_ns, per_fight_low_ns: null, per_fight_high_ns: null, timed: null } };
  });
}
