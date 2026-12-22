import { describe, expect, it } from 'vitest';
import type { TimedCell } from '../ingest/types.ts';
import { duration } from '../app/src/model/format.ts';
import { timePerFight } from '../stats/speed.ts';
import { seededRng } from '../stats/rng.ts';

const cell = (cell_id: string, parts: [number, number][]): TimedCell => ({ cell_id, fights: parts.map((p) => p[0]), nanos: parts.map((p) => p[1]) });

describe('time per fight', () => {
  it('is all the time over all the fights, so a slow cell weighs by its fights', () => {
    const t = timePerFight([cell('fast', [[25, 25_000], [25, 25_000]]), cell('slow', [[25, 250_000], [25, 250_000]])], 's')!;
    expect(t.estimate_ns).toBe(5500);
    expect(t).toMatchObject({ fights: 100, cells: 2, parts: 4 });
  });

  it('has a range of no width when every part of a cell took the same time', () => {
    // The cells differ tenfold, but the range keeps every cell, so only the parts could move it.
    const t = timePerFight([cell('fast', [[25, 25_000], [25, 25_000]]), cell('slow', [[25, 250_000], [25, 250_000]])], 's')!;
    expect(t.low_ns).toBeCloseTo(5500, 9);
    expect(t.high_ns).toBeCloseTo(5500, 9);
  });

  it('narrows as more parts are timed, holds its estimate, and repeats for the same seed', () => {
    const rng = seededRng('timings');
    // Parts of 25 fights around 621 µs a fight, give or take 2%.
    const parts = (n: number): [number, number][] => Array.from({ length: n }, () => [25, 25 * 621_000 * (0.98 + 0.04 * rng.next())]);
    const few = Array.from({ length: 19 }, (_, i) => cell(`c${i}`, parts(2)));
    const many = Array.from({ length: 19 }, (_, i) => cell(`c${i}`, parts(16)));
    const a = timePerFight(few, 'g/time')!;
    const b = timePerFight(many, 'g/time')!;
    for (const t of [a, b]) {
      expect(t.low_ns!).toBeLessThan(t.estimate_ns);
      expect(t.high_ns!).toBeGreaterThan(t.estimate_ns);
      expect(t.estimate_ns).toBeGreaterThan(608_000);
      expect(t.estimate_ns).toBeLessThan(634_000);
    }
    expect(b.high_ns! - b.low_ns!).toBeLessThan(a.high_ns! - a.low_ns!);
    expect(timePerFight(few, 'g/time')).toEqual(a);
  });

  it('has no range when each cell was timed as one job, and nothing when nothing was timed', () => {
    const t = timePerFight([cell('a', [[200, 2e8]]), cell('b', [[200, 4e8]])], 's')!;
    expect(t.estimate_ns).toBe(1.5e6);
    expect(t.low_ns).toBeNull();
    expect(t.high_ns).toBeNull();
    expect(timePerFight([], 's')).toBeNull();
  });
});

describe('a time on the page', () => {
  it('picks µs, ms or s and keeps a range in its estimate\'s unit', () => {
    expect(duration(621_000)).toBe('621µs');
    expect(duration(618_400, 621_000)).toBe('618µs');
    expect(duration(3_000_000)).toBe('3.0ms');
    expect(duration(2_900_000, 3_000_000)).toBe('2.9ms');
    expect(duration(23_600_000)).toBe('23.6ms');
    expect(duration(231_000_000)).toBe('231ms');
    expect(duration(1_250_000_000)).toBe('1.25s');
    expect(duration(9_800)).toBe('9.8µs');
    expect(duration(1_020_000, 990_000)).toBe('1020µs');
    expect(duration(null)).toBe('–');
  });
});
