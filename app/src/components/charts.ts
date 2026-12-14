// The two charts. Win rates are always a point with a whisker on one shared axis, never a bar: a bar's
// length reads as an amount, and a rate's interval matters more than its distance from zero.

import * as Plot from '@observablehq/plot';
import type { LeaderRow } from '../model/leaderboard.ts';
import { familyPoints } from '../model/leaderboard.ts';
import { SPEED_LIMIT, type SpeedPoint } from '../model/speed.ts';
import { base, pct } from '../model/format.ts';

const ROW = 26;

export function winRateChart(rows: readonly LeaderRow[], split: boolean, width: number): Element {
  const order = rows.map((r) => r.label);
  const xAxis = { domain: [0, 1], grid: true, label: 'Win rate (95% interval)', tickFormat: (d: number) => `${Math.round(d * 100)}%` };
  if (split) {
    const points = familyPoints(rows);
    const families = [...new Set(points.map((p) => p.family))].sort();
    return Plot.plot({
      width,
      height: Math.max(120, families.length * (order.length * ROW + 40)),
      marginLeft: 200,
      x: xAxis,
      y: { domain: order, label: null },
      fy: { domain: families, label: null },
      marks: [
        Plot.ruleY(points, { fy: 'family', y: 'label', x1: 'low', x2: 'high', stroke: 'currentColor', strokeOpacity: 0.6 }),
        Plot.dot(points, {
          fy: 'family', y: 'label', x: 'estimate', fill: 'var(--accent)', r: 4,
          title: (p) => `${p.label}, ${p.family}\n${pct(p.estimate)} (${pct(p.low)} to ${pct(p.high)})\n${base(p.fights, p.cells)}`,
        }),
      ],
    });
  }
  const shown = rows.filter((r) => r.estimate !== null);
  return Plot.plot({
    width,
    height: Math.max(80, order.length * ROW + 50),
    marginLeft: 200,
    x: xAxis,
    y: { domain: order, label: null },
    marks: [
      Plot.ruleY(shown, { y: 'label', x1: 'low', x2: 'high', stroke: 'currentColor', strokeOpacity: 0.6, strokeWidth: 2 }),
      Plot.dot(shown, {
        y: 'label', x: 'estimate', fill: 'var(--accent)', r: 4.5,
        title: (r: LeaderRow) => `${r.label}\n${pct(r.estimate)} (${pct(r.low)} to ${pct(r.high)})\n${base(r.fights, r.cells)}`,
      }),
    ],
  });
}

export function speedChart(points: readonly SpeedPoint[], metric: 'fight' | 'action', width: number): Element {
  const ratios = points.map((p) => p.ratio);
  const lo = Math.min(0.5, ...ratios) * 0.8;
  const hi = Math.max(SPEED_LIMIT * 2, ...ratios) * 1.25;
  return Plot.plot({
    width,
    height: 420,
    marginLeft: 60,
    x: { type: 'log', domain: [lo, hi], label: `Time per ${metric}, as a multiple of Axion's rules on the same machine`, tickFormat: (d: number) => `${d}×`, grid: true },
    y: { domain: [0, 1], label: 'Win rate (95% interval)', tickFormat: (d: number) => `${Math.round(d * 100)}%`, grid: true },
    marks: [
      Plot.ruleX([SPEED_LIMIT], { stroke: 'var(--warn)', strokeDasharray: '4,3' }),
      Plot.text([SPEED_LIMIT], { x: (d: number) => d, y: 1, text: () => '2× limit', dx: 6, textAnchor: 'start', fill: 'var(--warn)' }),
      Plot.ruleX(points, { x: 'ratio', y1: 'low', y2: 'high', stroke: 'currentColor', strokeOpacity: 0.5 }),
      Plot.dot(points, {
        x: 'ratio', y: 'estimate', r: 5,
        fill: (p: SpeedPoint) => (p.overLimit ? 'var(--warn)' : 'var(--accent)'),
        title: (p: SpeedPoint) => `${p.label}\n${pct(p.estimate)} (${pct(p.low)} to ${pct(p.high)})\n${p.ratio.toFixed(2)}× per ${metric} on ${p.machine}`,
      }),
      Plot.text(points, { x: 'ratio', y: 'estimate', text: 'label', dy: -10, fontSize: 11 }),
    ],
  });
}
