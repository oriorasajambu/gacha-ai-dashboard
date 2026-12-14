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
import { NOT_SPLIT, OUTCOME_KINDS, OUTCOME_LABELS, type CellMap, type FightTotals, type OutcomePoint } from '../model/cells.ts';
import type { EnemyShift, ShiftPoint } from '../model/enemies.ts';
import { OUTCOME_NAMES, type RoundBin, type StillGoing, type SurvivorCount } from '../model/fights.ts';
import type { CellDifference } from '../../../stats/paired.ts';
import type { CellDetail } from '../data/duck.ts';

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


/**
 * Outcomes always take the same colour on every chart: success in the data colour, a round-limit loss
 * in gold, an every-hero-dead loss in violet, an error in the error colour.
 */
const OUTCOME_COLOURS: Record<string, string> = {
  [OUTCOME_LABELS.success]: SERIES[0]!,
  [OUTCOME_LABELS.timeout]: SERIES[1]!,
  [OUTCOME_LABELS.dead]: SERIES[2]!,
  [OUTCOME_NAMES.win]: SERIES[0]!,
  [OUTCOME_NAMES.loss_timeout]: SERIES[1]!,
  [OUTCOME_NAMES.loss_dead]: SERIES[2]!,
  [OUTCOME_NAMES.error]: 'var(--error)',
  [NOT_SPLIT]: SERIES[3]!,
};
const outcomeColour = (domain: readonly string[]) => ({ domain: [...domain], range: domain.map((d) => OUTCOME_COLOURS[d] ?? SERIES[4]!), legend: true, label: null });

/** Rows step apart for several points per row: each series gets its own lane inside the row. */
const lane = (i: number, n: number, gap = 7) => (i - (n - 1) / 2) * gap;

const CELL = 34;

/** Width of the cell map: the page's width, or wider so every cell keeps a readable square (the box scrolls). */
export const cellMapWidth = (map: CellMap, width: number): number =>
  Math.max(width, labelMargin(map.rows, width) + map.columns.length * CELL + 20);

/**
 * Policies down, cells across, each square's strength its success rate. Cells run easiest to hardest, so
 * the columns where rows differ stand out. A rate, so the number is printed on the square too.
 */
export function cellMapChart(map: CellMap, width: number): Element {
  const marginLeft = labelMargin(map.rows, width);
  const total = cellMapWidth(map, width);
  const spread = new Map(map.columns.map((c) => [c.cell_id, c.spread]));
  return Plot.plot({
    width: total,
    height: map.rows.length * 28 + 130,
    marginLeft,
    marginBottom: 110,
    marginTop: 10,
    x: { domain: map.columns.map((c) => c.cell_id), label: 'Cell, easiest first (mean success over these policies)', tickRotate: -45 },
    y: { domain: map.rows, label: null, tickFormat: (d: string) => fitLabel(d, marginLeft) },
    marks: [
      Plot.cell(map.tiles, {
        x: 'cell_id', y: 'label', inset: 1, fill: 'var(--data)', fillOpacity: (t) => 0.06 + 0.94 * t.rate, ...TIP,
        title: (t) => `${t.label} on ${t.cell_id}\n${pct(t.rate, 0)} (${t.successes} of ${t.fights})\nThis cell's gap, best to worst policy: ${Math.round(spread.get(t.cell_id)! * 100)} points`,
      }),
      // A halo in the panel colour keeps the number readable on any strength of square, in both themes.
      Plot.text(map.tiles, {
        x: 'cell_id', y: 'label', text: (t) => `${Math.round(t.rate * 100)}`, fontSize: 10,
        fill: 'currentColor', stroke: 'var(--panel)', strokeWidth: 2.5, paintOrder: 'stroke',
      }),
    ],
  });
}

/** Success, round-limit loss and every-hero-dead loss for each row, each a point with its whisker. */
export function outcomeChart(points: readonly OutcomePoint[], order: readonly string[], width: number): Element {
  const marginLeft = labelMargin(order, width);
  const kinds = OUTCOME_KINDS.map((k) => OUTCOME_LABELS[k]);
  const data = points.map((p) => ({ ...p, name: OUTCOME_LABELS[p.kind] }));
  return Plot.plot({
    width,
    height: Math.max(100, order.length * 34 + 70),
    marginLeft,
    x: { domain: [0, 1], grid: true, label: 'Share of fights, mean over cells (95% interval)', tickFormat: (d: number) => `${Math.round(d * 100)}%` },
    y: { domain: [...order], label: null, tickFormat: (d: string) => fitLabel(d, marginLeft) },
    color: outcomeColour(kinds),
    marks: kinds.flatMap((name, i) => {
      const mine = data.filter((p) => p.name === name);
      const dy = lane(i, kinds.length, 8);
      return [
        Plot.ruleY(mine.filter((p) => p.low !== null), { y: 'label', x1: 'low', x2: 'high', dy, stroke: 'name', strokeOpacity: 0.7, strokeWidth: 2 }),
        Plot.dot(mine, {
          y: 'label', x: 'estimate', dy, r: 4, fill: 'name', ...TIP,
          title: (p) => `${p.label}: ${p.name.toLowerCase()}\n${pct(p.estimate)}${p.low === null ? ' (no interval stored yet)' : ` (${pct(p.low)} to ${pct(p.high)})`}\n${base(p.fights, p.cells)}`,
        }),
      ];
    }),
  });
}

/** Each policy's win rate against every enemy on the cell set, one lane per enemy, joined by a faint band. */
export function enemyShiftChart(view: EnemyShift, width: number): Element {
  const order = view.rows.map((r) => r.label);
  const marginLeft = labelMargin(order, width);
  const enemies = view.enemies.map((e) => e.label);
  const bands = view.rows
    .filter((r) => r.points.length > 1)
    .map((r) => ({ label: r.label, x1: Math.min(...r.points.map((p) => p.estimate)), x2: Math.max(...r.points.map((p) => p.estimate)) }));
  const all = view.rows.flatMap((r) => r.points);
  return Plot.plot({
    width,
    height: Math.max(100, order.length * (16 + 9 * enemies.length) + 70),
    marginLeft,
    x: { domain: [0, 1], grid: true, label: 'Win rate (95% interval)', tickFormat: (d: number) => `${Math.round(d * 100)}%` },
    y: { domain: order, label: null, tickFormat: (d: string) => fitLabel(d, marginLeft) },
    color: { domain: enemies, range: SERIES, legend: true, label: 'Against' },
    marks: [
      Plot.ruleY(bands, { y: 'label', x1: 'x1', x2: 'x2', stroke: 'currentColor', strokeOpacity: 0.12, strokeWidth: 8 + 9 * (enemies.length - 1) }),
      ...enemies.flatMap((enemy, i) => {
        const mine = all.filter((p) => p.enemy === enemy);
        const dy = lane(i, enemies.length, 9);
        return [
          Plot.ruleY(mine, { y: 'label', x1: 'low', x2: 'high', dy, stroke: 'enemy', strokeOpacity: 0.7, strokeWidth: 2 }),
          Plot.dot(mine, {
            y: 'label', x: 'estimate', dy, r: 4.5, fill: 'enemy', ...TIP,
            title: (p: ShiftPoint) => `${p.label} against ${p.enemy}\n${pct(p.estimate)} (${pct(p.low)} to ${pct(p.high)})\n${base(p.fights, p.cells)}`,
          }),
        ];
      }),
    ],
  });
}

/** Every shared cell's A minus B with its 95% whisker, the 20-point gap that lists a cell marked either side. */
export function cellDifferenceChart(cells: readonly CellDifference[], a: string, b: string, gap: number, width: number): Element {
  const sorted = [...cells].sort((x, y) => y.difference.estimate - x.difference.estimate || x.cell_id.localeCompare(y.cell_id));
  const order = sorted.map((c) => c.cell_id);
  const marginLeft = labelMargin(order, width, 160);
  const data = sorted.map((c) => ({ ...c, ...c.difference }));
  const reach = Math.min(1, Math.max(gap + 0.05, ...data.flatMap((d) => [Math.abs(d.low), Math.abs(d.high)])) * 1.1);
  return Plot.plot({
    width,
    height: Math.max(100, order.length * 22 + 60),
    marginLeft,
    x: { domain: [-reach, reach], grid: true, label: `${a} minus ${b} on each cell, points (95% interval)`, tickFormat: pp },
    y: { domain: order, label: null, tickFormat: (d: string) => fitLabel(d, marginLeft) },
    marks: [
      Plot.ruleX([-gap, gap], { stroke: 'var(--warn)', strokeDasharray: '4,3', strokeOpacity: 0.8 }),
      Plot.ruleX([0], { stroke: 'currentColor', strokeOpacity: 0.8 }),
      Plot.ruleY(data, { y: 'cell_id', x1: 'low', x2: 'high', stroke: 'currentColor', strokeOpacity: 0.6, strokeWidth: 2 }),
      Plot.dot(data, {
        y: 'cell_id', x: 'estimate', r: 4, fill: 'var(--data)', ...TIP,
        title: (d) => `${d.cell_id}\n${a} ${pct(d.rate_a, 0)}, ${b} ${pct(d.rate_b, 0)}\n${pct(d.estimate)} (${pct(d.low)} to ${pct(d.high)})`,
      }),
    ],
  });
}

/** One run's success rate on each cell, named; the cell's own outcome counts are in the tooltip. */
export function cellRateChart(cells: readonly CellDetail[], width: number): Element {
  const order = cells.map((c) => c.cell_id);
  const marginLeft = labelMargin(order, width, 160);
  return Plot.plot({
    width,
    height: Math.max(80, order.length * 20 + 50),
    marginLeft,
    x: { domain: [0, 1], grid: true, label: 'Success rate on the cell', tickFormat: (d: number) => `${Math.round(d * 100)}%` },
    y: { domain: order, label: null, tickFormat: (d: string) => fitLabel(d, marginLeft) },
    marks: [
      Plot.dot(cells, {
        y: 'cell_id', x: (c: CellDetail) => c.successes / c.fights, r: 4, fill: 'var(--data)', ...TIP,
        title: (c: CellDetail) =>
          `${c.cell_id} (${c.family})\n${c.successes} of ${c.fights} succeeded` +
          (c.wins === null ? '' : `\n${c.timeout} at the round limit, ${c.dead} with every hero dead${c.errors ? `, ${c.errors} errors` : ''}`),
      }),
    ],
  });
}

/** How many rounds a run's fights lasted, stacked by how each ended, with the round limit marked. */
export function roundsChart(bins: readonly RoundBin[], outcomes: readonly string[], limit: number | null, width: number): Element {
  return Plot.plot({
    width,
    height: 220,
    marginLeft: 50,
    x: { label: 'Rounds the fight lasted', grid: false },
    y: { label: 'Fights', grid: true },
    color: outcomeColour(outcomes),
    marks: [
      Plot.rectY(bins, { x1: 'from', x2: 'to', y: 'fights', fill: 'outcome', inset: 0.5, ...TIP, title: (b: RoundBin) => `${b.from} to ${b.to - 1} rounds, ${b.outcome.toLowerCase()}\n${b.fights.toLocaleString('en-US')} fights` }),
      ...(limit === null ? [] : [Plot.ruleX([limit], { stroke: 'var(--warn)', strokeDasharray: '4,3' }), Plot.text([limit], { x: (d: number) => d, frameAnchor: 'top', text: () => 'round limit', dx: -4, textAnchor: 'end', fill: 'var(--warn)', fontSize: 11 })]),
      Plot.ruleY([0]),
    ],
  });
}

/** Heroes alive at the end of each fight, stacked by how it ended. */
export function survivorsChart(counts: readonly SurvivorCount[], outcomes: readonly string[], width: number): Element {
  const most = Math.max(0, ...counts.map((c) => c.survivors));
  return Plot.plot({
    width,
    height: 200,
    marginLeft: 50,
    x: { domain: Array.from({ length: most + 1 }, (_, i) => i), label: 'Heroes alive at the end', padding: 0.2 },
    y: { label: 'Fights', grid: true },
    color: outcomeColour(outcomes),
    marks: [
      Plot.barY(counts, { x: 'survivors', y: 'fights', fill: 'outcome', ...TIP, title: (c: SurvivorCount) => `${c.survivors} alive, ${c.outcome.toLowerCase()}\n${c.fights.toLocaleString('en-US')} fights` }),
      Plot.ruleY([0]),
    ],
  });
}

/** Every row's fights, counted by how they ended: a count, so a stacked bar whose length is the fights run. */
export function fightTotalsChart(view: FightTotals, order: readonly string[], width: number): Element {
  const marginLeft = labelMargin(order, width);
  return Plot.plot({
    width,
    height: Math.max(100, order.length * 30 + 70),
    marginLeft,
    marginRight: 16,
    x: { label: 'Fights', grid: true },
    y: { domain: [...order], label: null, padding: 0.25, tickFormat: (d: string) => fitLabel(d, marginLeft) },
    color: outcomeColour(view.outcomes),
    marks: [
      Plot.barX(
        view.bars,
        Plot.stackX({
          x: 'fights', y: 'label', fill: 'outcome', order: [...view.outcomes], ...TIP,
          title: (b: FightTotals['bars'][number]) => `${b.label}: ${b.outcome.toLowerCase()}\n${b.fights.toLocaleString('en-US')} fights`,
        }),
      ),
      Plot.ruleX([0]),
    ],
  });
}

const stillTitle = (p: StillGoing) => `${p.label}\n${pct(p.share)} still going after round ${p.round} (${p.fights.toLocaleString('en-US')} fights)`;
const shareTicks = (d: number) => `${Math.round(d * 100)}%`;
const limitRule = (limit: number | null) => (limit === null ? [] : [Plot.ruleX([limit], { stroke: 'var(--warn)', strokeDasharray: '4,3' })]);

/**
 * How long each row's fights lasted, as the share still going after each round: one small panel per
 * policy, its own line strong and every other row's faint behind it, so lines never need more colours
 * than the theme has. A line that stays high and drops at the end is a policy that runs out the clock.
 */
export function stillGoingChart(points: readonly StillGoing[], order: readonly string[], limit: number | null, width: number): Element {
  const cols = width >= 900 ? 3 : width >= 560 ? 2 : 1;
  const at = new Map(order.map((label, i) => [label, { col: i % cols, row: Math.floor(i / cols) }]));
  const data = points.map((p) => ({ ...p, ...at.get(p.label)! }));
  const panels = order.map((label) => ({ label, ...at.get(label)! }));
  const rows = Math.ceil(order.length / cols);
  const last = Math.max(limit ?? 0, ...points.map((p) => p.round));
  return Plot.plot({
    width,
    height: rows * 120 + 60,
    marginLeft: 44,
    marginRight: 12,
    marginTop: 18,
    fx: { axis: null, padding: 0.1 },
    fy: { axis: null, padding: 0.3 },
    x: { domain: [0, last], label: 'Round', ticks: 5 },
    // No axis label: it would sit on the first panel's title, and the note above the chart says what y is.
    y: { domain: [0, 1], label: null, ticks: 3, grid: true, tickFormat: shareTicks },
    marks: [
      Plot.frame({ stroke: 'currentColor', strokeOpacity: 0.12 }),
      Plot.lineY(data, { x: 'round', y: 'share', z: 'label', fx: 'col', fy: 'row', facet: 'exclude', curve: 'step-after', stroke: 'currentColor', strokeOpacity: 0.14 }),
      // Over the faint lines, whose drop at the round limit would otherwise hide it.
      ...limitRule(limit),
      Plot.lineY(data, { x: 'round', y: 'share', fx: 'col', fy: 'row', curve: 'step-after', stroke: 'var(--data)', strokeWidth: 2 }),
      Plot.text(panels, { fx: 'col', fy: 'row', text: (p) => fitLabel(p.label, width / cols), frameAnchor: 'top-left', dy: -12, textAnchor: 'start', fontSize: 11, fontWeight: 600 }),
      Plot.tip(data, Plot.pointerX({ x: 'round', y: 'share', fx: 'col', fy: 'row', title: stillTitle, fontSize: 12 })),
    ],
  });
}

/** Two runs' "still going" lines on one panel, for head-to-head. */
export function stillGoingPairChart(points: readonly StillGoing[], labels: readonly [string, string], limit: number | null, width: number): Element {
  const last = Math.max(limit ?? 0, ...points.map((p) => p.round));
  return Plot.plot({
    width,
    height: 240,
    marginLeft: 50,
    x: { domain: [0, last], label: 'Round' },
    y: { domain: [0, 1], label: 'Fights still going', grid: true, tickFormat: shareTicks },
    color: { domain: [...labels], range: [SERIES[0]!, SERIES[1]!], legend: true, label: null },
    marks: [
      ...limitRule(limit),
      Plot.lineY(points, { x: 'round', y: 'share', z: 'label', stroke: 'label', curve: 'step-after', strokeWidth: 2 }),
      Plot.tip(points, Plot.pointerX({ x: 'round', y: 'share', title: stillTitle, fontSize: 12 })),
    ],
  });
}
