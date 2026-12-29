// The new charts' data: the cell map and the outcome shares read off stored summaries, each policy set
// against every enemy, one run's fight shapes, and head-to-head's per-cell differences. Hand-built
// summaries keep each number checkable by eye; the fixtures check the ingest side.

import { describe, expect, it } from 'vitest';
import { ingest } from '../ingest/core.ts';
import { cellMap, cellSpread, difficultyCurve, fightTotals, NOT_SPLIT, outcomeView, quantile, separatingCells } from '../app/src/model/cells.ts';
import { enemyShift } from '../app/src/model/enemies.ts';
import { damageBoxes, halfOver, medianRounds, roundsBySurvivors, outcomesPresent, roundBins, roundLimit, stillGoing, survivorCounts, type FightShape } from '../app/src/model/fights.ts';
import { DEFAULT_FILTERS, type Filters, type LeaderRow } from '../app/src/model/leaderboard.ts';
import type { Catalog } from '../app/src/model/catalog.ts';
import { cellDifferences, compare, pair, type FightSide } from '../stats/paired.ts';
import { SUMMARIES_PATH, type GroupSummary, type Summaries } from '../stats/summary.ts';
import { fixtureDrop, MemoryStore, testRegistry } from './helpers.ts';

const catalog: Catalog = {
  policies: new Map([
    ['fluxion', { name: 'Fluxion', tuning: 'learned' }],
    ['axion', { name: 'Axion', tuning: 'hand_tuned' }],
    ['hybrid', { name: 'Hybrid enemy', tuning: 'hand_tuned' }],
  ]),
  cellSets: new Map(),
};

function group(over: Partial<GroupSummary> & { party: string; enemy: string; est: number }): GroupSummary {
  const { party, enemy, est, ...rest } = over;
  return {
    group_id: `${party}-${enemy}`,
    run_id: `${party}-${enemy}-run`,
    runs: 1,
    source: 'rollout',
    rows: 'fights',
    created_at: '2026-12-14T00:00:00.000Z',
    party_policy: { id: party, version: '1' },
    enemy_policy: { id: enemy, version: '1' },
    cell_set: { id: 'ladder', version: 'v1', split: 'holdout' },
    data_hash: 'd'.repeat(64),
    content_version: 182,
    cells: 2,
    fights: 20,
    coverage: 1,
    win_rate: { estimate: est, low: est - 0.1, high: est + 0.1 },
    by_family: {},
    mean_rounds: 20,
    mean_hp: null,
    mean_survivors: 3,
    error_rate: 0,
    speed: null,
    resamples: 2000,
    ...rest,
  } as GroupSummary;
}

const row = (g: GroupSummary, label: string): LeaderRow => ({
  group: g, label, policy: g.party_policy.id, tuning: null,
  estimate: g.win_rate?.estimate ?? null, low: g.win_rate?.low ?? null, high: g.win_rate?.high ?? null,
  cells: g.cells, fights: g.fights, rating: null, timeShown: false,
});

describe('the cell map', () => {
  const a = group({ party: 'fluxion', enemy: 'axion', est: 0.7, scores: { easy: [10, 0, 0], hard: [4, 3, 3] } });
  const b = group({ party: 'axion', enemy: 'axion', est: 0.55, scores: { easy: [10, 0, 0], hard: [1, 0, 9] } });
  const old = group({ party: 'old', enemy: 'axion', est: 0.5 });

  it('puts each row on each cell at its success rate, easiest cell first', () => {
    const map = cellMap([row(a, 'Fluxion 1'), row(b, 'Axion 1'), row(old, 'Old 1')]);
    expect(map.rows).toEqual(['Fluxion 1', 'Axion 1']);
    expect(map.columns.map((c) => c.cell_id)).toEqual(['easy', 'hard']);
    expect(map.tiles.find((t) => t.label === 'Fluxion 1' && t.cell_id === 'hard')).toMatchObject({ rate: 0.4, successes: 4, fights: 10 });
    expect(map.columns[1]!.spread).toBeCloseTo(0.3);
    expect(map.missing).toEqual(['Old 1']);
  });

  it('names the cells that separate the rows, leaving out ones every row scores alike', () => {
    const map = cellMap([row(a, 'Fluxion 1'), row(b, 'Axion 1')]);
    expect(separatingCells(map).map((c) => c.cell_id)).toEqual(['hard']);
  });
});

describe('how fights end', () => {
  it('uses the stored outcome intervals beside the win rate', () => {
    const g = group({ party: 'fluxion', enemy: 'axion', est: 0.7, outcomes: { timeout: { estimate: 0.2, low: 0.1, high: 0.3 }, dead: { estimate: 0.1, low: 0.05, high: 0.15 } } });
    const v = outcomeView([row(g, 'Fluxion 1')]);
    expect(v.points.map((p) => [p.kind, p.estimate, p.low])).toEqual([['success', 0.7, 0.6], ['timeout', 0.2, 0.1], ['dead', 0.1, 0.05]]);
    expect(v.noInterval).toEqual([]);
  });

  it('falls back to the per-cell scores with no interval for an older summary', () => {
    const g = group({ party: 'fluxion', enemy: 'axion', est: 0.7, scores: { a: [5, 5, 0], b: [9, 0, 1] } });
    const v = outcomeView([row(g, 'Fluxion 1')]);
    const of = (k: string) => v.points.find((p) => p.kind === k)!;
    expect(of('timeout').estimate).toBeCloseTo(0.25);
    expect(of('dead').estimate).toBeCloseTo(0.05);
    expect(of('dead').low).toBeNull();
    expect(v.noInterval).toEqual(['Fluxion 1']);
  });

  it('lists a count run instead of drawing zeros', () => {
    const g = group({ party: 'axion', enemy: 'hybrid', est: 0.4, rows: 'cells', outcomes: null, error_rate: null });
    const v = outcomeView([row(g, 'Healers')]);
    expect(v.points).toEqual([]);
    expect(v.countRuns).toEqual(['Healers']);
  });
});

describe('each enemy', () => {
  const groups = [
    group({ party: 'fluxion', enemy: 'axion', est: 0.73 }),
    group({ party: 'fluxion', enemy: 'hybrid', est: 0.67 }),
    group({ party: 'axion', enemy: 'axion', est: 0.3 }),
    group({ party: 'axion', enemy: 'hybrid', est: 0.29 }),
    group({ party: 'solo', enemy: 'hybrid', est: 0.5 }),
  ];
  const f: Filters = { ...DEFAULT_FILTERS, cellSet: 'ladder@v1', enemy: 'hybrid' };

  it("sets each policy's win rate against every enemy, the board's enemy first", () => {
    const v = enemyShift(groups, catalog, f);
    expect(v.enemies.map((e) => e.label)).toEqual(['Hybrid enemy 1', 'Axion 1']);
    expect(v.rows.map((r) => r.label)).toEqual(['Fluxion 1', 'solo 1', 'Axion 1']);
    expect(v.rows[0]!.points.map((p) => [p.enemy, p.estimate])).toEqual([['Hybrid enemy 1', 0.67], ['Axion 1', 0.73]]);
    expect(v.rows[0]!.drop).toBeCloseTo(-0.06);
    expect(v.single).toEqual(['solo 1']);
  });

  it('applies the search and tuning filters but not the enemy picker', () => {
    expect(enemyShift(groups, catalog, { ...f, search: 'flux' }).rows.map((r) => r.label)).toEqual(['Fluxion 1']);
    expect(enemyShift(groups, catalog, { ...f, tuning: 'learned' }).rows.map((r) => r.label)).toEqual(['Fluxion 1']);
    expect(enemyShift(groups, catalog, { ...f, enemy: 'axion' }).enemies[0]!.label).toBe('Axion 1');
  });

  it('labels rows by game data when the cell set mixes versions of it', () => {
    const newer = group({ party: 'fluxion', enemy: 'axion', est: 0.75, data_hash: 'e'.repeat(64), content_version: 183 });
    const v = enemyShift([...groups, newer], catalog, { ...f, dataHash: 'all' });
    expect(v.rows.map((r) => r.label)).toContain('Fluxion 1 · game 183');
  });
});

describe("one run's fights", () => {
  const shapes: FightShape[] = [
    { outcome: 'win', rounds: 11, survivors: 5, fights: 30 },
    { outcome: 'win', rounds: 26, survivors: 4, fights: 10 },
    { outcome: 'loss_dead', rounds: 22, survivors: 0, fights: 5 },
    { outcome: 'loss_timeout', rounds: 50, survivors: 3, fights: 8 },
  ];

  it('bins rounds by five with outcomes in a fixed order', () => {
    expect(roundBins(shapes).map((b) => [b.from, b.outcome, b.fights])).toEqual([
      [10, 'Won', 30], [20, 'Every hero dead', 5], [25, 'Won', 10], [50, 'Round limit', 8],
    ]);
    expect(outcomesPresent(shapes)).toEqual(['Won', 'Round limit', 'Every hero dead']);
  });

  it('counts survivors, finds the round limit and the median win', () => {
    expect(survivorCounts(shapes).map((c) => [c.survivors, c.fights])).toEqual([[0, 5], [3, 8], [4, 10], [5, 30]]);
    expect(roundLimit(shapes)).toBe(50);
    expect(medianRounds(shapes, 'win')).toBe(11);
    expect(medianRounds(shapes, 'error')).toBeNull();
  });
});

describe('per-cell differences in head-to-head', () => {
  const fight = (cell_id: string, i: number, success: boolean): FightSide => ({ cell_id, family: 'VICTORY', seed: String(i), success, outcome: success ? 'win' : 'loss_dead', error_code: null });
  const side = (cells: [string, number][]) => ({ rows: 'fights' as const, fights: cells.flatMap(([id, wins]) => Array.from({ length: 100 }, (_, i) => fight(id, i, i < wins))) });
  const pairing = pair(side([['c1', 80], ['c2', 50]]), side([['c1', 40], ['c2', 50]]));

  it("gives each cell its own difference and interval, the same every time", () => {
    const cells = cellDifferences(pairing, 'a/b', 500);
    expect(cells.map((c) => c.cell_id)).toEqual(['c1', 'c2']);
    const c1 = cells[0]!.difference;
    expect(c1.estimate).toBeCloseTo(0.4);
    expect(c1.low).toBeLessThan(0.4);
    expect(c1.high).toBeGreaterThan(0.4);
    expect(c1.low).toBeGreaterThan(0.2);
    // Identical fights on c2: no fight pair splits, so the interval is a point at zero.
    expect(cells[1]!.difference).toEqual({ estimate: 0, low: 0, high: 0 });
    expect(cellDifferences(pairing, 'a/b', 500)).toEqual(cells);
  });

  it('leaves the pooled comparison untouched', () => {
    expect(compare(pairing, 'a/b', { resamples: 200, permutations: 200 })!.difference.estimate).toBeCloseTo(0.2);
  });
});

describe('outcome intervals at ingest', () => {
  it('stores them for a fight run, bracketing the round-limit and all-dead shares, and null for a count run', async () => {
    const store = new MemoryStore();
    await ingest(await fixtureDrop('rollout', 'hero-ai'), { store, registry: await testRegistry(), now: '2026-12-14T19:00:00.000Z' });
    const groups = (JSON.parse(store.texts.get(SUMMARIES_PATH)!) as Summaries).groups;
    const fights = groups.filter((g) => g.rows === 'fights');
    expect(fights.length).toBeGreaterThan(0);
    for (const g of fights) {
      const o = g.outcomes!;
      for (const i of [o.timeout, o.dead]) {
        expect(i.low).toBeLessThanOrEqual(i.estimate);
        expect(i.high).toBeGreaterThanOrEqual(i.estimate);
      }
      // Success, round-limit and all-dead shares never add to more than every fight.
      expect(g.win_rate!.estimate + o.timeout.estimate + o.dead.estimate).toBeLessThanOrEqual(1 + 1e-9);
    }
    expect(groups.filter((g) => g.rows === 'cells').every((g) => g.outcomes === null)).toBe(true);
  });
});

describe('fight totals', () => {
  it("counts each row's fights by how they ended, taking errors out of the losses", () => {
    const g = group({ party: 'fluxion', enemy: 'axion', est: 0.7, fights: 20, error_rate: 0.1, scores: { easy: [10, 0, 0], hard: [4, 3, 3] } });
    const t = fightTotals([row(g, 'Fluxion 1')]);
    expect(t.bars).toEqual([
      { label: 'Fluxion 1', outcome: 'Won', fights: 14 },
      { label: 'Fluxion 1', outcome: 'Round limit', fights: 3 },
      { label: 'Fluxion 1', outcome: 'Every hero dead', fights: 1 },
      { label: 'Fluxion 1', outcome: 'Error', fights: 2 },
    ]);
    expect(t.outcomes).toEqual(['Won', 'Round limit', 'Every hero dead', 'Error']);
  });

  it("keeps a count run's failures as one bar and lists rows with no scores", () => {
    const count = group({ party: 'axion', enemy: 'axion', est: 0.5, rows: 'cells', error_rate: null, scores: { easy: [6, 0, 4] } });
    const old = group({ party: 'old', enemy: 'axion', est: 0.5 });
    const t = fightTotals([row(count, 'Axion 1'), row(old, 'Old 1')]);
    expect(t.bars).toEqual([
      { label: 'Axion 1', outcome: 'Won', fights: 6 },
      { label: 'Axion 1', outcome: NOT_SPLIT, fights: 4 },
    ]);
    expect(t.countRuns).toEqual(['Axion 1']);
    expect(t.missing).toEqual(['Old 1']);
  });
});

describe('fights still going', () => {
  const shapes: FightShape[] = [
    { outcome: 'win', rounds: 2, survivors: 3, fights: 2 },
    { outcome: 'loss_dead', rounds: 3, survivors: 0, fights: 1 },
    { outcome: 'loss_timeout', rounds: 5, survivors: 2, fights: 1 },
    { outcome: 'error', rounds: 0, survivors: null, fights: 7 },
  ];

  it('falls as fights end and reaches zero at the last round, leaving errors out', () => {
    const line = stillGoing('A', shapes);
    expect(line.map((p) => p.round)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(line.map((p) => p.share)).toEqual([1, 1, 0.5, 0.25, 0.25, 0]);
    expect(line[2]).toMatchObject({ label: 'A', fights: 2 });
    expect(halfOver(line)).toBe(2);
  });

  it('has no line for a run with no fought fights', () => {
    expect(stillGoing('A', [{ outcome: 'error', rounds: 0, survivors: null, fights: 3 }])).toEqual([]);
    expect(halfOver([])).toBeNull();
  });
});

describe('cell spread and the difficulty curve', () => {
  const a = group({ party: 'fluxion', enemy: 'axion', est: 0.7, scores: { easy: [10, 0, 0], mid: [6, 2, 2], hard: [2, 3, 5] } });
  const b = group({ party: 'axion', enemy: 'axion', est: 0.4, scores: { easy: [9, 0, 1], mid: [2, 0, 8], hard: [1, 0, 9] } });
  const map = cellMap([row(a, 'Fluxion 1'), row(b, 'Axion 1')]);

  it('interpolates quantiles the way DuckDB does', () => {
    expect(quantile([0, 10], 0.25)).toBe(2.5);
    expect(quantile([1, 2, 3, 4, 5], 0.5)).toBe(3);
    expect(quantile([], 0.5)).toBeNaN();
  });

  it("gives each row's worst, middle half, median, best and mean over cells", () => {
    const [f] = cellSpread(map);
    expect(f).toMatchObject({ label: 'Fluxion 1', cells: 3, min: 0.2, median: 0.6, max: 1 });
    expect(f!.q1).toBeCloseTo(0.4);
    expect(f!.q3).toBeCloseTo(0.8);
    expect(f!.mean).toBeCloseTo(0.6);
  });

  it('ranks cells easiest to hardest by their mean over the rows', () => {
    const curve = difficultyCurve(map).filter((p) => p.label === 'Axion 1');
    expect(curve.map((p) => [p.rank, p.cell_id, p.rate])).toEqual([[1, 'easy', 0.9], [2, 'mid', 0.2], [3, 'hard', 0.1]]);
  });
});

describe("one run's rounds and heroes left, and its damage", () => {
  const shapes: FightShape[] = [
    { outcome: 'win', rounds: 7, survivors: 5, fights: 3 },
    { outcome: 'win', rounds: 9, survivors: 5, fights: 1 },
    { outcome: 'loss_timeout', rounds: 50, survivors: 2, fights: 4 },
    { outcome: 'loss_dead', rounds: 12, survivors: 0, fights: 6 },
    { outcome: 'error', rounds: 0, survivors: null, fights: 1 },
  ];

  it('bins wins and round-limit losses by rounds and heroes left, leaving the rest out', () => {
    expect(roundsBySurvivors(shapes)).toEqual([
      { outcome: 'Won', from: 5, to: 10, last: 9, survivors: 5, fights: 4 },
      { outcome: 'Round limit', from: 50, to: 55, last: 50, survivors: 2, fights: 4 },
    ]);
  });

  it('orders the damage boxes by outcome and drops errors', () => {
    const stat = (outcome: string, fights: number) => ({ outcome, fights, min: 1, q1: 2, median: 3, q3: 4, max: 5, mean: 3 });
    const boxes = damageBoxes('Fluxion 1', [stat('loss_dead', 2), stat('error', 1), stat('win', 5), stat('loss_timeout', 0)]);
    expect(boxes.map((b) => [b.label, b.outcome, b.fights])).toEqual([['Fluxion 1', 'Won', 5], ['Fluxion 1', 'Every hero dead', 2]]);
  });
});
