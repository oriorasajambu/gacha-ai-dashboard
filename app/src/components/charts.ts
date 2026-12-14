// The charts. Win rates are always a point with a whisker on one shared axis, never a bar: a bar's
// length reads as an amount, and a rate's interval matters more than its distance from zero.

import * as Plot from '@observablehq/plot';
import type { LeaderRow } from '../model/leaderboard.ts';
import { familyPoints } from '../model/leaderboard.ts';
import { SPEED_LIMIT, type SpeedPoint } from '../model/speed.ts';
import type { HistoryPoint, KeyChange } from '../model/history.ts';
import type { Comparison } from '../../../stats/paired.ts';
import { base, pct } from '../model/format.ts';
import type { RatingPoint, RatingsView } from '../model/ratings.ts';
import { fitLabel, labelMargin, placeLabels } from '../model/layout.ts';

type RatingRow = RatingsView['rows'][number];

const ROW = 26;

// Tooltips come from each mark's title, shown by Plot's pointer tip: it follows the mouse and also
// answers a tap, where an SVG <title> only ever showed on hover.
const TIP = { tip: { fontSize: 12 } } as const;

/** Series colours from the theme, so a legend's swatches switch with light and dark. */
export const SERIES = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)', 'var(--s5)'];

export function winRateChart(rows: readonly LeaderRow[], split: boolean, width: number): Element {
  const order = rows.map((r) => r.label);
  const marginLeft = labelMargin(order, width);
  const yAxis = { domain: order, label: null, tickFormat: (d: string) => fitLabel(d, marginLeft) };
  const xAxis = { domain: [0, 1], grid: true, label: 'Win rate (95% interval)', tickFormat: (d: number) => `${Math.round(d * 100)}%` };
  if (split) {
    const points = familyPoints(rows);
    const families = [...new Set(points.map((p) => p.family))].sort();
    return Plot.plot({
      width,
      height: Math.max(120, families.length * (order.length * ROW + 40)),
      marginLeft,
      x: xAxis,
      y: yAxis,
      fy: { domain: families, label: null },
      marks: [
        Plot.ruleY(points, { fy: 'family', y: 'label', x1: 'low', x2: 'high', stroke: 'currentColor', strokeOpacity: 0.6 }),
        Plot.dot(points, {
          fy: 'family', y: 'label', x: 'estimate', fill: 'var(--data)', r: 4, ...TIP,
          title: (p) => `${p.label}, ${p.family}\n${pct(p.estimate)} (${pct(p.low)} to ${pct(p.high)})\n${base(p.fights, p.cells)}`,
        }),
      ],
    });
  }
  const shown = rows.filter((r) => r.estimate !== null);
  return Plot.plot({
    width,
    height: Math.max(80, order.length * ROW + 50),
    marginLeft,
    x: xAxis,
    y: yAxis,
    marks: [
      Plot.ruleY(shown, { y: 'label', x1: 'low', x2: 'high', stroke: 'currentColor', strokeOpacity: 0.6, strokeWidth: 2 }),
      Plot.dot(shown, {
        y: 'label', x: 'estimate', fill: 'var(--data)', r: 4.5, ...TIP,
        title: (r: LeaderRow) => `${r.label}\n${pct(r.estimate)} (${pct(r.low)} to ${pct(r.high)})\n${base(r.fights, r.cells)}`,
      }),
    ],
  });
}

export function speedChart(points: readonly SpeedPoint[], metric: 'fight' | 'action', width: number): Element {
  const ratios = points.map((p) => p.ratio);
  const lo = Math.min(0.5, ...ratios) * 0.8;
  const hi = Math.max(SPEED_LIMIT * 2, ...ratios) * 1.25;
  const frame = { width, height: 420, marginLeft: 50, marginRight: 24, marginTop: 24, marginBottom: 40 };
  // Several policies often sit at almost the same speed and win rate, so labels are placed to avoid
  // each other, and one moved away from its dot gets a thin line back to it.
  const placed = placeLabels(
    points.map((p) => ({ x: p.ratio, y: p.estimate, label: p.label })),
    { ...frame, xLog: true, xDomain: [lo, hi], yDomain: [0, 1] },
  );
  const labels = points.map((p, i) => ({ ...placed[i]!, from_x: p.ratio, from_y: p.estimate, label: p.label }));
  const byAnchor = (a: 'start' | 'middle' | 'end') => labels.filter((l) => l.anchor === a);
  return Plot.plot({
    ...frame,
    x: { type: 'log', domain: [lo, hi], label: `Time per ${metric}, as a multiple of Axion's rules on the same machine`, tickFormat: (d: number) => `${d}×`, grid: true },
    y: { domain: [0, 1], label: 'Win rate (95% interval)', tickFormat: (d: number) => `${Math.round(d * 100)}%`, grid: true },
    marks: [
      Plot.ruleX([SPEED_LIMIT], { stroke: 'var(--warn)', strokeDasharray: '4,3' }),
      Plot.text([SPEED_LIMIT], { x: (d: number) => d, y: 1, text: () => '2× limit', dx: 6, textAnchor: 'start', fill: 'var(--warn)' }),
      Plot.ruleX(points, { x: 'ratio', y1: 'low', y2: 'high', stroke: 'currentColor', strokeOpacity: 0.5 }),
      Plot.link(labels.filter((l) => l.leader), { x1: 'from_x', y1: 'from_y', x2: 'x', y2: 'y', stroke: 'currentColor', strokeOpacity: 0.35 }),
      ...(['start', 'middle', 'end'] as const).map((a) =>
        Plot.text(byAnchor(a), { x: 'x', y: 'y', text: 'label', textAnchor: a, fontSize: 11, stroke: 'var(--bg)', strokeWidth: 3, fill: 'currentColor', paintOrder: 'stroke' }),
      ),
      Plot.dot(points, {
        x: 'ratio', y: 'estimate', r: 5, ...TIP,
        fill: (p: SpeedPoint) => (p.overLimit ? 'var(--warn)' : 'var(--data)'),
        title: (p: SpeedPoint) => `${p.label}\n${pct(p.estimate)} (${pct(p.low)} to ${pct(p.high)})\n${p.ratio.toFixed(2)}× per ${metric} on ${p.machine}`,
      }),
    ],
  });
}

const pp = (d: number) => `${d > 0 ? '+' : ''}${Math.round(d * 100)}`;

/** The paired difference as a point with its 95% whisker, the 99% lower bound as a tick, and zero marked. */
export function differenceChart(c: Comparison, a: string, b: string, width: number): Element {
  const reach = Math.min(1, Math.max(0.1, Math.abs(c.difference.low), Math.abs(c.difference.high), Math.abs(c.lower_99)) * 1.25);
  const row = [{ ...c.difference, lower: c.lower_99, label: `${a} minus ${b}` }];
  return Plot.plot({
    width,
    height: 110,
    marginLeft: 20,
    marginRight: 20,
    x: { domain: [-reach, reach], grid: true, label: 'Difference in win rate, points (95% interval; tick: 99% lower bound)', tickFormat: pp },
    y: { axis: null, domain: [row[0]!.label] },
    marks: [
      Plot.ruleX([0], { stroke: 'currentColor', strokeOpacity: 0.8 }),
      Plot.ruleY(row, { y: 'label', x1: 'low', x2: 'high', stroke: 'currentColor', strokeOpacity: 0.6, strokeWidth: 2 }),
      Plot.tickX(row, { y: 'label', x: 'lower', stroke: 'var(--warn)', strokeWidth: 2 }),
      Plot.dot(row, {
        y: 'label', x: 'estimate', fill: 'var(--data)', r: 5, ...TIP,
        title: () => `${pct(c.difference.estimate)} (${pct(c.difference.low)} to ${pct(c.difference.high)}); 99% lower bound ${pct(c.lower_99)}`,
      }),
    ],
  });
}

/** One policy's run groups over time, a marker wherever the comparability key changed, regressions in red. */
export function historyChart(points: readonly HistoryPoint[], markers: readonly KeyChange[], width: number): Element {
  const shown = points.filter((p) => p.estimate !== null);
  // A marker sits between the two groups it separates, so it is not read as belonging to either.
  const lines = markers.map((m) => ({
    date: new Date((points[m.index - 1]!.date.getTime() + points[m.index]!.date.getTime()) / 2),
    text: m.changes.join('; '),
  }));
  return Plot.plot({
    width,
    height: 360,
    marginLeft: 50,
    marginTop: 30,
    x: { type: 'time', label: 'Run date', grid: false },
    y: { domain: [0, 1], grid: true, label: 'Win rate (95% interval)', tickFormat: (d: number) => `${Math.round(d * 100)}%` },
    marks: [
      Plot.ruleX(lines, { x: 'date', stroke: 'var(--warn)', strokeDasharray: '4,3' }),
      Plot.text(lines, { x: 'date', y: 1, text: 'text', dy: -14, fill: 'var(--warn)', fontSize: 11, lineWidth: 18 }),
      Plot.ruleX(shown, { x: 'date', y1: 'low', y2: 'high', stroke: 'currentColor', strokeOpacity: 0.5, strokeWidth: 2 }),
      Plot.dot(shown, {
        x: 'date', y: 'estimate', r: 5, ...TIP,
        fill: (p: HistoryPoint) => (p.flagged ? 'var(--error)' : 'var(--data)'),
        title: (p: HistoryPoint) => `${p.label}${p.flagged ? ' (regression)' : ''}\n${pct(p.estimate)} (${pct(p.low)} to ${pct(p.high)})\n${base(p.group.fights, p.group.cells)}`,
      }),
    ],
  });
}

/** One scope's ratings: a point with its 95% range per policy, anchors as a lone point at their fixed value. */
export function ratingChart(rows: readonly RatingRow[], width: number): Element {
  const shown = rows.filter((r) => r.rating !== null);
  const order = shown.map((r) => r.label);
  const values = shown.flatMap((r) => [r.rating!, r.low ?? r.rating!, r.high ?? r.rating!]);
  const lo = Math.floor((Math.min(...values) - 50) / 100) * 100;
  const hi = Math.ceil((Math.max(...values) + 50) / 100) * 100;
  const ranged = shown.filter((r) => r.low !== null);
  const marginLeft = labelMargin(order, width);
  return Plot.plot({
    width,
    height: Math.max(80, order.length * ROW + 50),
    marginLeft,
    x: { domain: [lo, hi], grid: true, label: 'Rating, Elo scale (95% range)' },
    y: { domain: order, label: null, tickFormat: (d: string) => fitLabel(d, marginLeft) },
    marks: [
      Plot.ruleY(ranged, { y: 'label', x1: 'low', x2: 'high', stroke: 'currentColor', strokeOpacity: 0.6, strokeWidth: 2 }),
      Plot.dot(shown, {
        y: 'label', x: 'rating', r: 4.5, ...TIP,
        symbol: (r: RatingRow) => (r.status === 'anchor' ? 'square' : 'circle'),
        fill: (r: RatingRow) => (r.status === 'anchor' ? 'currentColor' : 'var(--data)'),
        title: (r: RatingRow) =>
          r.status === 'anchor'
            ? `${r.label}\nAnchor, fixed at ${Math.round(r.rating!)}`
            : `${r.label}\n${Math.round(r.rating!)} (${Math.round(r.low!)} to ${Math.round(r.high!)})\n${r.anchor_fights.toLocaleString('en-US')} fights against the anchors`,
      }),
    ],
  });
}

/** A policy's ratings over time, each anchor's fixed rating as a dashed line. */
export function ratingHistoryChart(points: readonly RatingPoint[], anchors: readonly { label: string; rating: number }[], width: number): Element {
  const values = [...points.flatMap((p) => [p.low, p.high]), ...anchors.map((a) => a.rating)];
  const lo = Math.floor((Math.min(...values) - 50) / 100) * 100;
  const hi = Math.ceil((Math.max(...values) + 50) / 100) * 100;
  const data = points.map((p) => ({ ...p, date: new Date(p.at) }));
  return Plot.plot({
    width,
    height: 340,
    marginLeft: 50,
    marginRight: 120,
    x: { type: 'time', label: 'Rated on runs up to', grid: false },
    y: { domain: [lo, hi], grid: true, label: 'Rating (95% range)' },
    color: { legend: true, label: 'Version', range: SERIES },
    marks: [
      Plot.ruleY(anchors, { y: 'rating', stroke: 'currentColor', strokeOpacity: 0.5, strokeDasharray: '5,4' }),
      Plot.text(anchors, { y: 'rating', frameAnchor: 'right', text: (a) => `${a.label} ${Math.round(a.rating)}`, textAnchor: 'start', dx: 6, fontSize: 11 }),
      Plot.ruleX(data, { x: 'date', y1: 'low', y2: 'high', stroke: 'version', strokeOpacity: 0.6, strokeWidth: 2 }),
      Plot.dot(data, {
        x: 'date', y: 'rating', r: 5, fill: 'version', ...TIP,
        title: (p: RatingPoint) => `${p.label}, game ${p.game}\n${Math.round(p.rating)} (${Math.round(p.low)} to ${Math.round(p.high)})`,
      }),
    ],
  });
}
