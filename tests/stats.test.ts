import { describe, expect, it } from 'vitest';
import type { IndexEntry } from '../ingest/types.ts';
import { seededRng } from '../stats/rng.ts';
import { groupId, summarize } from '../stats/summary.ts';
import { bootstrapWinRate, cellMean, cellMeanRate, quantile, type CellTally } from '../stats/winrate.ts';

const tallies = (...cells: [string, string, number, number][]): CellTally[] =>
  cells.map(([cell_id, family, fights, successes]) => ({ cell_id, family, fights, successes }));

describe('the seeded generator', () => {
  it('gives the same stream for the same seed and another for another seed', () => {
    const a = seededRng('group-a');
    const b = seededRng('group-a');
    const c = seededRng('group-b');
    const draw = (r: ReturnType<typeof seededRng>) => Array.from({ length: 8 }, () => r.next());
    const first = draw(a);
    expect(draw(b)).toEqual(first);
    expect(draw(c)).not.toEqual(first);
    expect(first.every((x) => x >= 0 && x < 1)).toBe(true);
  });

  it('draws integers below n', () => {
    const r = seededRng('ints');
    const seen = new Set(Array.from({ length: 2000 }, () => r.int(5)));
    expect([...seen].sort()).toEqual([0, 1, 2, 3, 4]);
  });
});

describe('quantile', () => {
  it('interpolates as R and NumPy do by default', () => {
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([0, 10], 0.025)).toBeCloseTo(0.25);
    expect(quantile([7], 0.975)).toBe(7);
    expect(quantile([], 0.5)).toBeNaN();
  });
});

describe('win rate', () => {
  it('is the mean over cells of each cell rate, not the pooled rate', () => {
    // 10/10 and 1/100 pool to 11/110 = 0.1, but the mean of the two cell rates is 0.505.
    expect(cellMeanRate(tallies(['a', 'VICTORY', 10, 10], ['b', 'VICTORY', 100, 1]))).toBeCloseTo(0.505);
    expect(cellMeanRate(tallies(['a', 'VICTORY', 0, 0], ['b', 'VICTORY', 4, 1]))).toBe(0.25);
    expect(cellMeanRate([])).toBeNull();
  });

  it('gives no interval without cells, and a point interval when every cell is certain', () => {
    expect(bootstrapWinRate([], 'x')).toBeNull();
    expect(bootstrapWinRate(tallies(['a', 'VICTORY', 40, 40], ['b', 'VICTORY', 3, 3]), 'x')).toEqual({ estimate: 1, low: 1, high: 1 });
  });

  it('resamples cells: one sure win and one sure loss span the whole range', () => {
    // Two cells drawn with replacement give a mean of 0, 0.5 or 1 with chance 1/4, 1/2, 1/4, so the
    // 2.5% and 97.5% points of 2,000 draws are 0 and 1.
    const iv = bootstrapWinRate(tallies(['a', 'VICTORY', 10, 10], ['b', 'VICTORY', 10, 0]), 'span')!;
    expect(iv).toEqual({ estimate: 0.5, low: 0, high: 1 });
  });

  it('resamples fights within a cell: one cell still has a spread', () => {
    const iv = bootstrapWinRate(tallies(['a', 'VICTORY', 100, 50]), 'one-cell')!;
    expect(iv.estimate).toBe(0.5);
    // Binomial(100, 0.5)/100 has a standard deviation of 0.05, so the 95% interval is near 0.4 to 0.6.
    expect(iv.low).toBeGreaterThan(0.37);
    expect(iv.low).toBeLessThan(0.43);
    expect(iv.high).toBeGreaterThan(0.57);
    expect(iv.high).toBeLessThan(0.63);
  });

  it('is reproducible from its seed and moves with another seed', () => {
    const cells = tallies(['a', 'VICTORY', 40, 13], ['b', 'VICTORY', 40, 31], ['c', 'BOSS_POOL', 40, 2]);
    const one = bootstrapWinRate(cells, 'seed-1')!;
    expect(bootstrapWinRate(cells, 'seed-1')).toEqual(one);
    expect(bootstrapWinRate(cells, 'seed-2')).not.toEqual(one);
    expect(one.low).toBeLessThan(one.estimate);
    expect(one.high).toBeGreaterThan(one.estimate);
  });

  it('skips cells with no fights in the estimate and the resampling', () => {
    const with0 = bootstrapWinRate(tallies(['a', 'VICTORY', 20, 5], ['z', 'VICTORY', 0, 0]), 's')!;
    expect(with0).toEqual(bootstrapWinRate(tallies(['a', 'VICTORY', 20, 5]), 's'));
  });

  it('averages a measure over the cells that have it', () => {
    expect(cellMean(new Map([['a', { sum: 30, n: 3 }], ['b', { sum: 0, n: 0 }], ['c', { sum: 50, n: 2 }]]))).toBe(17.5);
    expect(cellMean(new Map([['a', { sum: 0, n: 0 }]]))).toBeNull();
  });
});

const entry = (over: Partial<IndexEntry> = {}): IndexEntry => ({
  run_id: 'echelon-hand-0000',
  source: 'rollout',
  rows: 'fights',
  file: 'runs/x.parquet',
  created_at: '2026-12-14T18:00:00.000Z',
  ingested_at: '2026-12-14T19:00:00.000Z',
  party_policy: { id: 'echelon', version: '5' },
  enemy_policy: { id: 'hybrid', version: '4' },
  cell_set: { id: 'hand', version: '0123456789abcdef', split: 'holdout' },
  seed_root: '1',
  game: { commit: null, data_hash: 'd'.repeat(64), content_version: 182 },
  command: [],
  origin: { kind: 'hand' },
  coverage: { cells_expected: 3, cells_present: 3, fights_expected: 10, fights_present: 10, share: 1 },
  error_rate: 0.1,
  speed: null,
  ...over,
});

const fight = (cell_id: string, family: string, success: boolean, outcome: string, rounds: number, survivors: number | null) =>
  ({ cell_id, family, success, outcome, rounds, hp: null, survivors });

describe('a run group summary', () => {
  // Cell a: 4 fights, 3 successes and 1 error (rounds 10, 20, 30, 40; survivors 5, 4, 3, 0).
  // Cell b: 2 fights, no success (rounds 50, 50; survivors 0, 0).
  // Cell c: 4 fights of another family, all successes (rounds 5 each; no survivor counts).
  const rows = [
    fight('a', 'VICTORY', true, 'win', 10, 5),
    fight('a', 'VICTORY', true, 'win', 20, 4),
    fight('a', 'VICTORY', true, 'win', 30, 3),
    fight('a', 'VICTORY', false, 'error', 40, 0),
    fight('b', 'VICTORY', false, 'loss_timeout', 50, 0),
    fight('b', 'VICTORY', false, 'loss_dead', 50, 0),
    ...Array.from({ length: 4 }, () => fight('c', 'DAMAGE_SCORE', true, 'win', 5, null)),
  ];

  it('matches the hand-computed numbers', async () => {
    const s = await summarize(entry(), rows, 2);
    expect(s.group_id).toBe(await groupId(entry()));
    expect([s.cells, s.fights, s.runs]).toEqual([3, 10, 2]);
    expect(s.win_rate!.estimate).toBeCloseTo((0.75 + 0 + 1) / 3, 12);
    expect(s.by_family.VICTORY).toMatchObject({ estimate: 0.375, cells: 2, fights: 6 });
    expect(s.by_family.DAMAGE_SCORE).toMatchObject({ estimate: 1, low: 1, high: 1, cells: 1, fights: 4 });
    expect(Object.keys(s.by_family)).toEqual(['DAMAGE_SCORE', 'VICTORY']);
    expect(s.error_rate).toBe(0.1);
    expect(s.mean_rounds).toBeCloseTo((25 + 50 + 5) / 3, 12);
    expect(s.mean_survivors).toBe((3 + 0) / 2);
    expect(s.mean_hp).toBeNull();
    expect(s.speed).toBeNull();
  });

  it('gives a count run the same win rate and interval as fight rows with the same tallies', async () => {
    const counts = [
      { cell_id: 'a', family: 'VICTORY', fights: 4, successes: 3, mean_rounds: 25, mean_survivors: 3 },
      { cell_id: 'b', family: 'VICTORY', fights: 2, successes: 0, mean_rounds: 50, mean_survivors: 0 },
      { cell_id: 'c', family: 'DAMAGE_SCORE', fights: 4, successes: 4, mean_rounds: 5, mean_survivors: null },
    ];
    const fromFights = await summarize(entry(), rows, 1);
    const fromCounts = await summarize(entry({ source: 'hero-ai', rows: 'cells' }), counts, 1);
    expect(fromCounts.win_rate).toEqual(fromFights.win_rate);
    expect(fromCounts.by_family).toEqual(fromFights.by_family);
    expect(fromCounts.mean_rounds).toBeCloseTo(fromFights.mean_rounds!, 12);
    // A count run keeps no outcomes, so it has no error rate rather than a rate of zero.
    expect(fromCounts.error_rate).toBeNull();
  });

  it('carries the pooled speed row', async () => {
    const speed = {
      method: 'rollout-timing' as const,
      machine: 'm1',
      baseline_policy: { id: 'axion', version: '1' },
      rows: [
        { family: 'VICTORY', fights: 6, per_fight_ns: 10, ratio_per_fight: 2 },
        { family: 'pooled', fights: 10, per_fight_ns: 9, ratio_per_fight: 1.5, ratio_per_action: null },
      ],
    };
    const s = await summarize(entry({ speed }), rows, 1);
    expect(s.speed).toEqual({
      machine: 'm1', ratio_per_fight: 1.5, ratio_per_action: null, baseline: { id: 'axion', version: '1' },
      // Timed as one total per cell, the run keeps no parts, so its time has no range.
      per_fight_ns: 9, per_fight_low_ns: null, per_fight_high_ns: null, timed: null,
    });
  });

  it('gives the time per fight a range from the timed parts, the same every time', async () => {
    const speed = {
      method: 'rollout-timing' as const,
      machine: 'm1',
      baseline_policy: { id: 'axion', version: '1' },
      rows: [{ family: 'pooled', fights: 8, per_fight_ns: 1000, ratio_per_fight: 1.5 }],
      cells: [
        { cell_id: 'v1', fights: [2, 2], nanos: [1800, 2200] },
        { cell_id: 'v2', fights: [2, 2], nanos: [1600, 2400] },
      ],
    };
    const a = await summarize(entry({ speed }), rows, 1);
    const b = await summarize(entry({ speed }), rows, 1);
    expect(a.speed!.per_fight_ns).toBe(1000);
    expect(a.speed!.per_fight_low_ns).toBeLessThan(1000);
    expect(a.speed!.per_fight_high_ns).toBeGreaterThan(1000);
    expect(a.speed!.timed).toEqual({ fights: 8, cells: 2, parts: 4 });
    expect(b.speed).toEqual(a.speed);
  });
});
