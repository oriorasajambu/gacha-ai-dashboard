import { describe, expect, it } from 'vitest';
import { compare, DISAGREE_GAP, pair, signFlipP, type FightSide, type Side } from '../stats/paired.ts';

const fight = (cell_id: string, seed: string | number, success: boolean, outcome?: string, error_code?: string): FightSide => ({
  cell_id,
  family: 'VICTORY',
  seed: String(seed),
  success,
  outcome: outcome ?? (success ? 'win' : 'loss_dead'),
  error_code: error_code ?? null,
});
const fights = (list: FightSide[]): Side => ({ rows: 'fights', fights: list });
/** A cell of n fights where the first `wins` succeed, seeds 0 to n-1. */
const cell = (id: string, n: number, wins: number, loss = 'loss_dead'): FightSide[] =>
  Array.from({ length: n }, (_, i) => fight(id, i, i < wins, i < wins ? 'win' : loss));

describe('pairing', () => {
  it('pairs only fights on the same cell and seed, and counts the rest', () => {
    const a = fights([fight('c1', 1, true), fight('c1', 2, false), fight('c1', 3, true), fight('c2', 1, true)]);
    const b = fights([fight('c1', 1, false), fight('c1', 2, false), fight('c1', 9, true), fight('c3', 1, true)]);
    const p = pair(a, b);
    expect(p.by).toBe('fight');
    expect(p.cells.map((c) => c.cell_id)).toEqual(['c1']);
    expect(p.cells[0]!.agreement).toEqual({ both: 0, only_a: 1, only_b: 0, neither: 1 });
    expect([p.cells[0]!.rate_a, p.cells[0]!.rate_b]).toEqual([0.5, 0]);
    // A's c1 seed 3 and c2 seed 1; B's c1 seed 9 and c3 seed 1.
    expect(p.unpaired).toEqual({ a: 2, b: 2 });
  });

  it('pairs a repeated seed in order, never twice', () => {
    const a = fights([fight('c', 5, true), fight('c', 5, false)]);
    const b = fights([fight('c', 5, true)]);
    const p = pair(a, b);
    expect(p.cells[0]!.agreement).toEqual({ both: 1, only_a: 0, only_b: 0, neither: 0 });
    expect(p.unpaired).toEqual({ a: 1, b: 0 });
  });

  it('pairs by cell when either side is a count run, with no outcomes for the count side', () => {
    const a: Side = { rows: 'cells', cells: [{ cell_id: 'c1', family: 'VICTORY', fights: 10, successes: 7 }, { cell_id: 'c2', family: 'VICTORY', fights: 10, successes: 2 }] };
    const b = fights([...cell('c1', 4, 1), ...cell('c3', 2, 2)]);
    const p = pair(a, b);
    expect(p.by).toBe('cell');
    expect(p.cells).toHaveLength(1);
    expect(p.cells[0]).toMatchObject({ cell_id: 'c1', rate_a: 0.7, rate_b: 0.25, agreement: null });
    expect(p.cells[0]!.a.dead).toBeNull();
    expect(p.cells[0]!.b.dead).toBe(3);
    expect(p.unpaired).toEqual({ a: 10, b: 2 });
  });
});

describe('the paired comparison', () => {
  it('matches a hand-checked difference and agreement table', () => {
    // c1: A 3/4, B 1/4 on the same seeds; c2: A 1/4, B 1/4; c3: A 0/2, B 2/2, B timing out never.
    const a = fights([...cell('c1', 4, 3), ...cell('c2', 4, 1), ...cell('c3', 2, 0, 'loss_timeout')]);
    const b = fights([...cell('c1', 4, 1), ...cell('c2', 4, 1), ...cell('c3', 2, 2)]);
    const c = compare(pair(a, b), 'hand')!;
    // Per-cell differences 0.5, 0 and -1: their mean.
    expect(c.difference.estimate).toBeCloseTo((0.5 + 0 - 1) / 3, 12);
    expect(c.agreement).toEqual({ both: 2, only_a: 2, only_b: 2, neither: 4 });
    expect([c.cells, c.fights.a, c.fights.b]).toEqual([3, 10, 10]);
    expect(c.disagreeing.map((d) => d.cell_id)).toEqual(['c3', 'c1']);
    expect(c.disagreeing[0]!.a.timeout).toBe(2);
    expect(c.difference.low).toBeLessThanOrEqual(c.difference.estimate);
    expect(c.difference.high).toBeGreaterThanOrEqual(c.difference.estimate);
    expect(c.lower_99).toBeLessThanOrEqual(c.difference.low);
    expect(c.verdict).toBe('none');
  });

  it('is the same for the same seed', () => {
    const a = fights([...cell('c1', 20, 12), ...cell('c2', 20, 5)]);
    const b = fights([...cell('c1', 20, 8), ...cell('c2', 20, 9)]);
    expect(compare(pair(a, b), 's')).toEqual(compare(pair(a, b), 's'));
  });

  it('finds no difference between a group and itself', () => {
    const a = fights([...cell('c1', 10, 4), ...cell('c2', 10, 7)]);
    const c = compare(pair(a, a), 'self')!;
    expect(c.difference).toEqual({ estimate: 0, low: 0, high: 0 });
    expect(c.p_value).toBe(1);
    expect(c.verdict).toBe('none');
    expect(c.disagreeing).toEqual([]);
  });

  it('says "A wins more" only when the whole interval is above zero', () => {
    const cells = Array.from({ length: 12 }, (_, i) => `c${i}`);
    const a = fights(cells.flatMap((id) => cell(id, 20, 16)));
    const b = fights(cells.flatMap((id) => cell(id, 20, 4)));
    const c = compare(pair(a, b), 'clear')!;
    expect(c.verdict).toBe('a');
    expect(c.difference.low).toBeGreaterThan(0);
    // Twelve cells all the same sign: only the two all-same-sign flips are as extreme, 2 in 4,096.
    expect(c.p_value).toBeLessThan(0.002);
    expect(compare(pair(b, a), 'clear')!.verdict).toBe('b');
  });

  it('lists a cell exactly 20 points apart as disagreeing', () => {
    const a = fights(cell('c1', 10, 5));
    const b = fights(cell('c1', 10, 3));
    expect(DISAGREE_GAP).toBe(0.2);
    expect(compare(pair(a, b), 'gap')!.disagreeing).toHaveLength(1);
    expect(compare(pair(fights(cell('c1', 10, 5)), fights(cell('c1', 10, 4))), 'gap')!.disagreeing).toHaveLength(0);
  });

  it('keeps the error codes of a cell', () => {
    const a = fights([fight('c', 1, false, 'error', 'E_TIMEOUT'), fight('c', 2, false, 'error', 'E_NPE'), fight('c', 3, false, 'error', 'E_NPE')]);
    const b = fights([fight('c', 1, true), fight('c', 2, true), fight('c', 3, true)]);
    const d = compare(pair(a, b), 'err')!.disagreeing[0]!;
    expect(d.a.errors).toBe(3);
    expect(d.a.error_codes).toEqual(['E_NPE', 'E_TIMEOUT']);
  });

  it('pairs count runs by cell and bootstraps each side', () => {
    const a: Side = { rows: 'cells', cells: [{ cell_id: 'f1', family: 'VICTORY', fights: 100, successes: 80 }, { cell_id: 'f2', family: 'VICTORY', fights: 100, successes: 60 }] };
    const b: Side = { rows: 'cells', cells: [{ cell_id: 'f1', family: 'VICTORY', fights: 100, successes: 50 }, { cell_id: 'f2', family: 'VICTORY', fights: 100, successes: 50 }] };
    const c = compare(pair(a, b), 'counts')!;
    expect(c.by).toBe('cell');
    expect(c.agreement).toBeNull();
    expect(c.difference.estimate).toBeCloseTo(0.2, 12);
    expect(c.difference.low).toBeLessThan(0.2);
    expect(c.difference.high).toBeGreaterThan(0.2);
  });

  it('returns null when no cell was played by both', () => {
    expect(compare(pair(fights(cell('x', 2, 1)), fights(cell('y', 2, 1))), 'none')).toBeNull();
  });
});

describe('the sign-flip permutation test', () => {
  it('matches the exact p-value for three equal differences', () => {
    // Of the 8 sign patterns, 2 reach |sum| = 1.5, so the exact p is 0.25.
    expect(signFlipP([0.5, 0.5, 0.5], 'three')).toBeCloseTo(0.25, 1);
  });

  it('is 1 when every difference is zero', () => {
    expect(signFlipP([0, 0, 0], 'zero')).toBe(1);
  });
});
