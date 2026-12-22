import { describe, expect, it } from 'vitest';
import type { TimedCell } from '../ingest/types.ts';
import { engineView, verdictOf } from '../app/src/model/engines.ts';
import { collectPairs, olderNetworkPaths, turnOrder, warmupJobs, type EngineAnswer } from '../scripts/engines-plan.ts';
import { addComparison, engineRatio, summarizePairs, type EngineComparison } from '../stats/engines.ts';
import { testRegistry } from './helpers.ts';

const cell = (cell_id: string, nanos: number[], size = 25): TimedCell => ({ cell_id, fights: nanos.map(() => size), nanos });

describe('the engine timing plan', () => {
  it('points the Kotlin checkout at the .json networks it still ships, and leaves the rest', () => {
    const files = new Set(['/k/policies/learned_v5.json', '/k/networks/run14.json', '/k/networks/kept.safetensors']);
    const arm = {
      partyLearned: '/k/networks/run14.safetensors',
      partyLearnedStances: { FOCUSED: '/k/networks/kept.safetensors' },
      enemyLearned: '/k/policies/learned_v5.safetensors',
      other: ['/k/missing.safetensors', 4],
    };
    expect(olderNetworkPaths(arm, (p) => files.has(p))).toEqual({
      partyLearned: '/k/networks/run14.json',
      partyLearnedStances: { FOCUSED: '/k/networks/kept.safetensors' },
      enemyLearned: '/k/policies/learned_v5.json',
      other: ['/k/missing.safetensors', 4],
    });
  });

  it('warms up on each cell\'s first part and takes turns job by job', () => {
    const jobs = ['a/c1#0', 'a/c1#25', 'a/c2#0', 'b/c1#0'].map((id) => ({ type: 'job', id }));
    expect(warmupJobs(jobs).map((j) => j.id)).toEqual(['a/c1#0', 'a/c2#0', 'b/c1#0']);
    expect([0, 1, 2].map(turnOrder)).toEqual([['kotlin', 'rust'], ['rust', 'kotlin'], ['kotlin', 'rust']]);
  });

  it('pairs each job\'s parts across the engines, in cell order, and counts fights that differ', () => {
    const plan = { arms: { 'axion.1~axion.1': { party: { id: 'axion', version: '1' }, enemy: { id: 'axion', version: '1' } } } };
    const answer = (id: string, outcomes: string, nanos: number): EngineAnswer => ({
      id, arm: 'axion.1~axion.1', outcomes, rounds: [...outcomes].map(() => 9), survivors: [...outcomes].map(() => 1), nanos,
    });
    const kotlin = new Map([
      ['axion.1~axion.1/c2#0', answer('axion.1~axion.1/c2#0', 'VV', 400)],
      ['axion.1~axion.1/c1#2', answer('axion.1~axion.1/c1#2', 'VD', 200)],
      ['axion.1~axion.1/c1#0', answer('axion.1~axion.1/c1#0', 'DD', 100)],
    ]);
    const rust = new Map([
      ['axion.1~axion.1/c1#0', answer('axion.1~axion.1/c1#0', 'DD', 50)],
      ['axion.1~axion.1/c1#2', answer('axion.1~axion.1/c1#2', 'VV', 80)],
      ['axion.1~axion.1/c2#0', answer('axion.1~axion.1/c2#0', 'VV', 300)],
    ]);
    const [pair] = collectPairs(plan, ['c1', 'c2'], { kotlin, rust });
    expect(pair!.fights).toBe(6);
    expect(pair!.mismatched).toBe(1);
    expect(pair!.parts.kotlin).toEqual([{ cell_id: 'c1', fights: [2, 2], nanos: [100, 200] }, { cell_id: 'c2', fights: [2], nanos: [400] }]);
    expect(pair!.parts.rust.map((c) => c.nanos)).toEqual([[50, 80], [300]]);
    rust.delete('axion.1~axion.1/c2#0');
    expect(() => collectPairs(plan, ['c1', 'c2'], { kotlin, rust })).toThrow(/no Rust one/);
  });
});

describe('Rust against Kotlin', () => {
  it('is Rust\'s time over Kotlin\'s, with a range from redrawing each cell\'s job pairs together', () => {
    const kotlin = [cell('a', [1000, 1100, 900, 1000]), cell('b', [5000, 5200, 4800, 5000])];
    // Rust takes 60% of Kotlin's time on every job: the pairs move together, so the range is that ratio.
    const rust = kotlin.map((c) => ({ ...c, nanos: c.nanos.map((n) => n * 0.6) }));
    const r = engineRatio(kotlin, rust, 's')!;
    expect(r.estimate).toBeCloseTo(0.6, 12);
    expect(r.low).toBeCloseTo(0.6, 12);
    expect(r.high).toBeCloseTo(0.6, 12);
    const noisy = engineRatio(kotlin, kotlin.map((c, i) => ({ ...c, nanos: c.nanos.map((n, j) => n * (0.5 + 0.05 * ((i + j) % 3))) })), 's')!;
    expect(noisy.low).toBeLessThan(noisy.estimate);
    expect(noisy.high).toBeGreaterThan(noisy.estimate);
    expect(engineRatio(kotlin, rust, 's')).toEqual(r);
  });

  it('refuses parts that do not pair up', () => {
    const kotlin = [cell('a', [1, 2])];
    expect(engineRatio(kotlin, [cell('b', [1, 2])], 's')).toBeNull();
    expect(engineRatio(kotlin, [cell('a', [1])], 's')).toBeNull();
    expect(engineRatio(kotlin, [cell('a', [1, 2], 30)], 's')).toBeNull();
    expect(engineRatio([], [], 's')).toBeNull();
  });

  it('says faster, slower or about the same, with the range in the same terms', () => {
    expect(verdictOf({ estimate: 0.5, low: 0.4, high: 0.625 })).toEqual({ verdict: '2.00× faster', range: '1.60×-2.50×', faster: true });
    expect(verdictOf({ estimate: 3.4, low: 3.3, high: 3.5 })).toEqual({ verdict: '3.40× slower', range: '3.30×-3.50×', faster: false });
    expect(verdictOf({ estimate: 0.98, low: 0.95, high: 1.02 }).verdict).toBe('about the same');
  });
});

describe('the comparisons file and the Speed page\'s table', () => {
  const comparison = (id: string, created_at: string): EngineComparison => ({
    id, created_at, machine: 'm', threads: 1, cell_set: { id: 'ladder', version: 'a'.repeat(16) },
    data_hash: 'd'.repeat(64), content_version: 186,
    engines: { kotlin: { commit: 'k'.repeat(40), version: '4.37.1' }, rust: { commit: 'r'.repeat(40), version: '4.38.0' } },
    origin: { kind: 'hand' },
    pairs: summarizePairs(id, [
      { party: { id: 'utility', version: 'bundled-4' }, enemy: { id: 'axion', version: '1' }, fights: 8, mismatched: 0,
        parts: { kotlin: [cell('a', [7e6, 7.1e6]), cell('b', [6.9e6, 7e6])], rust: [cell('a', [23e6, 24e6]), cell('b', [23.5e6, 24e6])] } },
      { party: { id: 'axion', version: '1' }, enemy: { id: 'axion', version: '1' }, fights: 8, mismatched: 2,
        parts: { kotlin: [cell('a', [924e3, 930e3]), cell('b', [920e3, 922e3])], rust: [cell('a', [621e3, 625e3]), cell('b', [618e3, 620e3])] } },
    ]),
  });

  it('keeps comparisons newest first, one per id', () => {
    const a = comparison('a', '2026-12-22T01:00:00Z');
    const b = comparison('b', '2026-12-23T01:00:00Z');
    const file = addComparison(addComparison(null, a), b);
    expect(file.comparisons.map((c) => c.id)).toEqual(['b', 'a']);
    expect(addComparison(file, { ...a, threads: 2 }).comparisons.map((c) => [c.id, c.threads])).toEqual([['b', 1], ['a', 2]]);
  });

  it('shows the newest comparison, fastest on Kotlin first, with each verdict', async () => {
    const catalog = await testRegistry();
    const file = addComparison(addComparison(null, comparison('old', '2026-12-01T00:00:00Z')), comparison('new', '2026-12-22T00:00:00Z'));
    const view = engineView(file, catalog)!;
    expect(view.comparison.id).toBe('new');
    expect(view.older).toBe(1);
    expect(view.mismatched).toBe(2);
    expect(view.rows.map((r) => [r.label, r.verdict, r.faster])).toEqual([
      ['Axion 1', '1.49× faster', true],
      ['Utility AI bundled-4', '3.38× slower', false],
    ]);
    expect(engineView(null, catalog)).toBeNull();
  });
});
