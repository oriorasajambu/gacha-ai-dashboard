import { describe, expect, it } from 'vitest';
import { ingest } from '../ingest/core.ts';
import { SUMMARIES_PATH, type GroupSummary, type Summaries } from '../stats/summary.ts';
import { compare, pair, pairSeed } from '../stats/paired.ts';
import { chainKey, sideOf } from '../stats/regression.ts';
import { comparability, countRunNote, defaultPair, pickOptions, verdictText } from '../app/src/model/compare.ts';
import { historyPolicies, historyView } from '../app/src/model/history.ts';
import { cellSetKey } from '../app/src/model/leaderboard.ts';
import { fixtureDrop, MemoryStore, testRegistry } from './helpers.ts';

// tests/fixtures/regression holds four drops of the utility AI on the rollout fixture's cells, each its own
// version, ingested one at a time as CI would land them:
//   v1-baseline  wins most fights in every cell;
//   v2-planted   loses nearly all of them: the planted regression;
//   v3-steady    one win better than v2, so no regression against it;
//   v3-new-game  v3 again on other game data: a new line, and a mismatch for head-to-head.
const DROPS: [string, string][] = [
  ['v1-baseline', '2026-12-01T12:00:00.000Z'],
  ['v2-planted', '2026-12-08T12:00:00.000Z'],
  ['v3-steady', '2026-12-10T12:00:00.000Z'],
  ['v3-new-game', '2026-12-11T12:00:00.000Z'],
];

async function landAll() {
  const store = new MemoryStore();
  const registry = await testRegistry();
  const after: GroupSummary[][] = [];
  for (const [dir, now] of DROPS) {
    const result = await ingest(await fixtureDrop(`regression/${dir}`), { store, registry, now });
    expect(result.rejected).toEqual([]);
    after.push((JSON.parse(store.texts.get(SUMMARIES_PATH)!) as Summaries).groups);
  }
  return { store, registry, after, groups: after.at(-1)! };
}

let shared: ReturnType<typeof landAll> | undefined;
const landed = () => (shared ??= landAll());
const byVersion = (groups: GroupSummary[], version: string, hashStart = '53b24f') =>
  groups.find((g) => g.party_policy.version === version && g.data_hash.startsWith(hashStart))!;

describe('Gate 3: a planted regression is flagged', () => {
  it('flags the planted version as soon as it lands, against the version before it', async () => {
    const { after } = await landed();
    const first = byVersion(after[0]!, 'aaaa000000000001');
    expect(first.regression).toBeNull();
    const planted = byVersion(after[1]!, 'aaaa000000000002');
    expect(planted.regression).toMatchObject({ against: first.group_id, by: 'fight', cells: 3, fights: { a: 12, b: 12 }, flagged: true });
    // Per cell: 0/4 vs 3/4, 1/4 vs 4/4, 0/4 vs 3/4, so the difference is -0.75.
    expect(planted.regression!.difference.estimate).toBeCloseTo(-0.75, 12);
    expect(planted.regression!.difference.high).toBeLessThan(0);
  });

  it('does not flag the next version, which is no worse than the one before it', async () => {
    const { groups } = await landed();
    const steady = byVersion(groups, 'aaaa000000000003');
    expect(steady.regression).toMatchObject({ against: byVersion(groups, 'aaaa000000000002').group_id, flagged: false });
    expect(steady.regression!.difference.estimate).toBeCloseTo(0.25 / 3, 12);
    // The planted flag is still there after later drops.
    expect(byVersion(groups, 'aaaa000000000002').regression!.flagged).toBe(true);
  });

  it('starts a new line on other game data instead of comparing across it', async () => {
    const { groups } = await landed();
    const other = groups.find((g) => g.data_hash.startsWith('000000'))!;
    expect(chainKey(other)).not.toBe(chainKey(byVersion(groups, 'aaaa000000000003')));
    expect(other.regression).toBeNull();
  });

  it('gives head-to-head the same numbers as the flag, from the stored rows', async () => {
    const { store, groups } = await landed();
    const planted = byVersion(groups, 'aaaa000000000002');
    const first = byVersion(groups, 'aaaa000000000001');
    const index = JSON.parse(store.texts.get('runs/index.json')!) as { runs: { run_id: string; file: string }[] };
    const rows = async (g: GroupSummary) => sideOf(g.rows, await store.readRows(index.runs.find((r) => r.run_id === g.run_id)!.file));
    const c = compare(pair(await rows(planted), await rows(first)), pairSeed(planted.group_id, first.group_id))!;
    expect(c.difference).toEqual(planted.regression!.difference);
    expect(c.lower_99).toBe(planted.regression!.lower_99);
    expect(c.verdict).toBe('b');
    expect(c.disagreeing).toHaveLength(3);
  });
});

describe('Gate 3: mismatched runs get a warning', () => {
  it('warns on a different game data hash, with both values', async () => {
    const { registry, groups } = await landed();
    const a = byVersion(groups, 'aaaa000000000003');
    const b = groups.find((g) => g.data_hash.startsWith('000000'))!;
    const c = comparability(a, b, registry);
    expect(c.blocks).toEqual([]);
    expect(c.warnings).toHaveLength(1);
    expect(c.warnings[0]).toContain('53b24f56 (content 182)');
    expect(c.warnings[0]).toContain('00000000 (content 183)');
    expect(c.matches.some((m) => m.startsWith('cell set'))).toBe(true);
  });

  it('warns on a different enemy version and blocks a different enemy policy or cell set', async () => {
    const { registry, groups } = await landed();
    const a = byVersion(groups, 'aaaa000000000001');
    const otherVersion: GroupSummary = { ...a, group_id: 'x', enemy_policy: { id: 'hybrid', version: '3' } };
    expect(comparability(a, otherVersion, registry).warnings.join(' ')).toMatch(/enemy versions differ.*Hybrid enemy 4.*version 3/);
    const otherEnemy: GroupSummary = { ...a, group_id: 'y', enemy_policy: { id: 'axion', version: '1' } };
    expect(comparability(a, otherEnemy, registry).blocks.join(' ')).toMatch(/different enemy policies/);
    const otherSet: GroupSummary = { ...a, group_id: 'z', cell_set: { ...a.cell_set, version: 'other' } };
    expect(comparability(a, otherSet, registry).blocks.join(' ')).toMatch(/different cell sets/);
    expect(comparability(a, a, registry).blocks.join(' ')).toMatch(/same run group/);
  });

  it('marks the game data change in run history', async () => {
    const { groups } = await landed();
    const view = historyView(groups, 'utility', 'rollout-mini', 'hybrid');
    expect(view.points.map((p) => p.group.party_policy.version)).toEqual(['aaaa000000000001', 'aaaa000000000002', 'aaaa000000000003', 'aaaa000000000003']);
    expect(view.points.map((p) => p.flagged)).toEqual([false, true, false, false]);
    expect(view.regressions).toBe(1);
    expect(view.points[1]!.previous).toBe(view.points[0]!.group.group_id);
    expect(view.markers).toEqual([{ index: 3, date: new Date('2026-12-11T10:00:00.000Z'), changes: ['game data 182 → 183'] }]);
  });
});

describe('head-to-head and history models', () => {
  it('lists the groups on the board and picks the top two by default', async () => {
    const { registry, groups } = await landed();
    const set = cellSetKey(groups[0]!);
    const options = pickOptions(groups, set, 'hybrid', registry);
    expect(options).toHaveLength(4);
    // Two v3 groups on different game data are told apart by their label.
    expect(new Set(options.map((o) => o.label)).size).toBe(4);
    const pairIds = defaultPair(groups, options)!;
    expect(pairIds[0]).toBe(byVersion(groups, 'aaaa000000000001').group_id);
    expect(historyPolicies(groups, 'rollout-mini', 'hybrid', registry)).toEqual([{ id: 'utility', name: 'Utility AI', groups: 4 }]);
  });

  it('words the verdict and the count-run note', () => {
    const base = { by: 'fight' as const, verdict: 'none' as const };
    expect(verdictText({ ...base, verdict: 'a' } as never, 'X', 'Y')).toBe('X wins more than Y.');
    expect(verdictText(base as never, 'X', 'Y')).toBe('No clear difference between X and Y.');
    expect(countRunNote(base as never, false, false)).toBeNull();
    expect(countRunNote({ ...base, by: 'cell' } as never, true, false)).toMatch(/^A keeps only per-cell counts/);
  });
});
