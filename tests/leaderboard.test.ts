import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ingest, NEEDS_FIXING_INDEX, type NeedsFixingIndex } from '../ingest/core.ts';
import { SUMMARIES_PATH, type Summaries } from '../stats/summary.ts';
import { board, CALIBRATION_NOTE, cellSetOptions, DEFAULT_FILTERS, enemyOptions, familyPoints, NEWEST_DATA, type Filters } from '../app/src/model/leaderboard.ts';
import { enemyShift } from '../app/src/model/enemies.ts';
import { overview } from '../app/src/model/overview.ts';
import { fixingItems } from '../app/src/model/fixing.ts';
import { speedView, SPEED_LIMIT, withIndexTimes } from '../app/src/model/speed.ts';
import type { RunIndex } from '../ingest/types.ts';
import type { GroupSummary } from '../stats/summary.ts';
import { FIXTURES, fixtureDrop, MemoryStore, testRegistry } from './helpers.ts';

interface ExpectedRow {
  label: string;
  estimate: number;
  cells: number;
  fights: number;
  error_rate: number | null;
  mean_rounds: number;
  mean_survivors: number;
  speed_per_fight: number | null;
}
interface Expected {
  boards: { cell_set: string; enemy: string; rows: ExpectedRow[] }[];
}

// Ingesting the fixtures runs every bootstrap, so the tests share one ingest.
let shared: ReturnType<typeof ingestFixtures> | undefined;
const fixtureSummaries = () => (shared ??= ingestFixtures());

async function ingestFixtures() {
  const store = new MemoryStore();
  const registry = await testRegistry();
  await ingest(await fixtureDrop('rollout', 'hero-ai', 'utility-ai'), { store, registry, now: '2026-12-14T19:00:00.000Z' });
  const summaries = JSON.parse(store.texts.get(SUMMARIES_PATH)!) as Summaries;
  const fixing = JSON.parse(store.texts.get(NEEDS_FIXING_INDEX)!) as NeedsFixingIndex;
  return { registry, groups: summaries.groups, fixing };
}

const filtersFor = (groups: readonly GroupSummary[], cellSet: string, enemy: string, over: Partial<Filters> = {}): Filters => {
  const g = groups.find((x) => x.cell_set.id === cellSet)!;
  return { ...DEFAULT_FILTERS, cellSet: `${cellSet}@${g.cell_set.version}`, enemy, ...over };
};

describe('Gate 2: the leaderboard matches the hand-checked fixture', async () => {
  const expected = JSON.parse(await readFile(join(FIXTURES, 'leaderboard', 'expected.json'), 'utf8')) as Expected;
  for (const b of expected.boards) {
    it(`${b.cell_set} against ${b.enemy}`, async () => {
      const { registry, groups } = await fixtureSummaries();
      const view = board(groups, registry, filtersFor(groups, b.cell_set, b.enemy));
      expect(view.rows.map((r) => r.label)).toEqual(b.rows.map((r) => r.label));
      view.rows.forEach((r, i) => {
        const want = b.rows[i]!;
        expect(r.estimate).toBeCloseTo(want.estimate, 12);
        expect([r.cells, r.fights]).toEqual([want.cells, want.fights]);
        expect(r.group.error_rate).toBe(want.error_rate);
        expect(r.group.mean_rounds).toBeCloseTo(want.mean_rounds, 9);
        expect(r.group.mean_survivors).toBeCloseTo(want.mean_survivors, 9);
        if (want.speed_per_fight === null) expect(r.group.speed?.ratio_per_fight ?? null).toBeNull();
        else expect(r.group.speed!.ratio_per_fight).toBeCloseTo(want.speed_per_fight, 9);
        // Every interval is a real 95% interval around its estimate.
        expect(r.low!).toBeLessThanOrEqual(r.estimate!);
        expect(r.high!).toBeGreaterThanOrEqual(r.estimate!);
      });
      expect(view.warnings).toEqual([]);
    });
  }
});

describe('the leaderboard', () => {
  it('lists holdout sets first and notes a calibration set', async () => {
    const { registry, groups } = await fixtureSummaries();
    const calibrated: GroupSummary = { ...groups[0]!, group_id: 'cal', cell_set: { id: 'utility-calibration', version: 'v', split: 'calibration' } };
    const held: GroupSummary = { ...groups[0]!, group_id: 'hold', cell_set: { id: 'ladder', version: 'v', split: 'holdout' } };
    const options = cellSetOptions([calibrated, ...groups, held], registry);
    expect(options[0]!.split).toBe('holdout');
    expect(options.at(-1)!).toMatchObject({ split: 'calibration', note: CALIBRATION_NOTE });
    expect(options.filter((o) => o.split === 'custom').length).toBeGreaterThan(0);
    // The registry's ladder has another version, so this one is marked as older.
    expect(options[0]!.current).toBe(false);
  });

  it('offers the enemies fought on the chosen cell set', async () => {
    const { registry, groups } = await fixtureSummaries();
    const key = filtersFor(groups, 'rollout-mini', 'hybrid').cellSet;
    expect(enemyOptions(groups, key, registry)).toEqual([{ id: 'hybrid', name: 'Hybrid enemy', versions: ['4'], groups: 3 }]);
  });

  it('sorts by any column, missing values last', async () => {
    const { registry, groups } = await fixtureSummaries();
    const byRounds = board(groups, registry, filtersFor(groups, 'rollout-mini', 'hybrid', { sort: 'mean_rounds', descending: false }));
    expect(byRounds.rows.map((r) => r.label)).toEqual(['Axion 1', 'Fluxion 6', 'Dexis 4']);
    const byName = board(groups, registry, filtersFor(groups, 'rollout-mini', 'hybrid', { sort: 'policy', descending: false }));
    expect(byName.rows.map((r) => r.label)).toEqual(['Axion 1', 'Dexis 4', 'Fluxion 6']);
    const bySpeed = board(groups, registry, filtersFor(groups, 'hero-reference-300', 'hybrid', { sort: 'speed' }));
    expect(bySpeed.rows).toHaveLength(3);
  });

  it('filters by name and tuning, and says how many rows it hid', async () => {
    const { registry, groups } = await fixtureSummaries();
    const learned = board(groups, registry, filtersFor(groups, 'rollout-mini', 'hybrid', { tuning: 'learned' }));
    expect(learned.rows.map((r) => r.label)).toEqual(['Fluxion 6']);
    expect(learned.hidden).toBe(2);
    const searched = board(groups, registry, filtersFor(groups, 'hero-reference-800', 'hybrid', { search: 'healer' }));
    expect(searched.rows).toHaveLength(2);
  });

  it('shows one family on its own and splits every row by family', async () => {
    const { registry, groups } = await fixtureSummaries();
    const all = board(groups, registry, filtersFor(groups, 'rollout-mini', 'hybrid'));
    expect(all.families).toEqual(['VICTORY']);
    const one = board(groups, registry, filtersFor(groups, 'rollout-mini', 'hybrid', { family: 'VICTORY' }));
    expect(one.rows.map((r) => r.estimate)).toEqual(all.rows.map((r) => r.estimate));
    expect(board(groups, registry, filtersFor(groups, 'rollout-mini', 'hybrid', { family: 'BOSS_POOL' })).rows).toEqual([]);
    expect(familyPoints(all.rows).map((p) => [p.label, p.family])).toEqual(all.rows.map((r) => [r.label, 'VICTORY']));
  });

  it('warns when rows were fought on different game data, and tells twin rows apart', async () => {
    const { registry, groups } = await fixtureSummaries();
    const axion = groups.find((g) => g.cell_set.id === 'rollout-mini' && g.party_policy.id === 'axion')!;
    const twin: GroupSummary = { ...axion, group_id: 'twin', data_hash: 'e'.repeat(64), content_version: 183 };
    const view = board([...groups, twin], registry, filtersFor(groups, 'rollout-mini', 'hybrid', { dataHash: 'all' }));
    expect(view.rows.filter((r) => r.label.startsWith('Axion 1')).map((r) => r.label).sort()).toEqual(['Axion 1 · game 182', 'Axion 1 · game 183']);
    expect(view.warnings.join(' ')).toMatch(/2 versions of the game data/);
    expect(view.dataHashes.map((h) => h.content_version)).toEqual([183, 182]);
    const pinned = board([...groups, twin], registry, filtersFor(groups, 'rollout-mini', 'hybrid', { dataHash: 'e'.repeat(64) }));
    expect(pinned.rows).toHaveLength(1);
    expect(pinned.warnings).toEqual([]);
  });

  it('opens on the newest game data, with every older version one pick away', async () => {
    const { registry, groups } = await fixtureSummaries();
    const mini = groups.filter((g) => g.cell_set.id === 'rollout-mini' && g.enemy_policy.id === 'hybrid');
    // Content 183, on which every policy does worse than its best on 182, so 'all' would name an old row.
    const swept = mini.map((g): GroupSummary => ({
      ...g, group_id: `${g.group_id}/183`, data_hash: 'e'.repeat(64), content_version: 183, win_rate: { ...g.win_rate!, estimate: g.win_rate!.estimate / 2 },
    }));
    // 182 swept again after 183: the content version decides, not the run date.
    const again = mini.map((g): GroupSummary => ({ ...g, created_at: '2027-01-01T00:00:00.000Z' }));
    const both = [...again, ...swept];
    const filters = filtersFor(groups, 'rollout-mini', 'hybrid');
    expect(filters.dataHash).toBe(NEWEST_DATA);

    const opened = board(both, registry, filters);
    expect(opened.dataHash).toBe('e'.repeat(64));
    expect(new Set(opened.rows.map((r) => r.group.content_version))).toEqual(new Set([183]));
    expect(opened.rows).toHaveLength(mini.length);
    expect(opened.hidden).toBe(mini.length);
    expect(opened.warnings).toEqual([]);
    expect(overview(opened.rows).best!.label).toContain('game 183');
    expect(enemyShift(both, registry, filters).rows.every((r) => !r.label.includes('game'))).toBe(true);

    expect(opened.dataHashes.map((h) => h.content_version)).toEqual([183, 182]);
    const older = board(both, registry, { ...filters, dataHash: mini[0]!.data_hash });
    expect(new Set(older.rows.map((r) => r.group.content_version))).toEqual(new Set([182]));
    const all = board(both, registry, { ...filters, dataHash: 'all' });
    expect(all.rows).toHaveLength(2 * mini.length);
    expect(overview(all.rows).best!.label).toContain('game 182');
    expect(board([], registry, filters).dataHash).toBe('all');
  });

  it('warns when rows face different versions of the enemy', async () => {
    const { registry, groups } = await fixtureSummaries();
    const dexis = groups.find((g) => g.cell_set.id === 'rollout-mini' && g.party_policy.id === 'dexis')!;
    const older: GroupSummary = { ...dexis, group_id: 'older', enemy_policy: { id: 'hybrid', version: '3' } };
    const view = board([...groups, older], registry, filtersFor(groups, 'rollout-mini', 'hybrid'));
    expect(view.warnings.join(' ')).toMatch(/more than one version of Hybrid enemy \(3, 4\)/);
    expect(view.rows.map((r) => r.label)).toContain('Dexis 4 vs hybrid 3');
  });
});

describe('win rate against speed', () => {
  it('plots timed rows on one ratio and counts the rest', async () => {
    const { registry, groups } = await fixtureSummaries();
    const rows = board(groups, registry, filtersFor(groups, 'rollout-mini', 'hybrid')).rows;
    const perFight = speedView(rows, 'fight');
    expect(perFight.points.map((p) => [p.label, p.overLimit])).toEqual([['Fluxion 6', true], ['Dexis 4', false], ['Axion 1', false]]);
    expect(perFight.missing).toEqual([]);
    expect(SPEED_LIMIT).toBe(2);
    // rollout timing has no per-action ratio, so nothing is plotted on that axis.
    const perAction = speedView(rows, 'action');
    expect(perAction.points).toEqual([]);
    expect(perAction.missing).toHaveLength(3);
    const hero = board(groups, registry, filtersFor(groups, 'hero-reference-300', 'hybrid')).rows;
    expect(speedView(hero, 'fight').missing).toHaveLength(3);
  });
});

describe('time per fight', () => {
  it('sorts by time, untimed rows last', async () => {
    const { registry, groups } = await fixtureSummaries();
    const rows = board(groups, registry, filtersFor(groups, 'rollout-mini', 'hybrid', { sort: 'time', descending: false })).rows;
    const times = rows.map((r) => r.group.speed!.per_fight_ns!);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    // The fixture times each cell as one job, so there is a time and no range.
    expect(rows.every((r) => r.group.speed!.per_fight_low_ns === null)).toBe(true);
    const hero = board(groups, registry, filtersFor(groups, 'hero-reference-300', 'hybrid', { sort: 'time' })).rows;
    expect(hero.every((r) => r.group.speed === null)).toBe(true);
  });

  it('shows only the times from the newest sweep\'s machine, and says how many it hid', async () => {
    const { registry, groups } = await fixtureSummaries();
    const dexis = groups.find((g) => g.cell_set.id === 'rollout-mini' && g.party_policy.id === 'dexis')!;
    const all = board(groups, registry, filtersFor(groups, 'rollout-mini', 'hybrid'));
    expect(all.rows.every((r) => r.timeShown)).toBe(true);
    expect(all.warnings.join(' ')).not.toMatch(/another machine/);

    // An older sweep on another machine: its time is hidden, and sorts with the untimed rows.
    const older: GroupSummary = { ...dexis, created_at: '2026-01-01T00:00:00Z', speed: { ...dexis.speed!, machine: 'other' } };
    const mixed = board(groups.map((g) => (g === dexis ? older : g)), registry, filtersFor(groups, 'rollout-mini', 'hybrid', { sort: 'time', descending: false }));
    expect(mixed.rows.map((r) => [r.label, r.timeShown])).toEqual([['Axion 1', true], ['Fluxion 6', true], ['Dexis 4', false]]);
    expect(mixed.warnings.join(' ')).toMatch(/1 row was timed on another machine than the newest sweep/);

    // The newest sweep's machine wins, even when it timed fewer rows.
    const newer: GroupSummary = { ...dexis, created_at: '2099-01-01T00:00:00Z', speed: { ...dexis.speed!, machine: 'other' } };
    const flipped = board(groups.map((g) => (g === dexis ? newer : g)), registry, filtersFor(groups, 'rollout-mini', 'hybrid'));
    expect(flipped.rows.filter((r) => r.timeShown).map((r) => r.label)).toEqual(['Dexis 4']);
    expect(flipped.warnings.join(' ')).toMatch(/2 rows were timed on another machine/);
  });

  it('takes an older summary\'s time from the index, without a range', async () => {
    const { groups } = await fixtureSummaries();
    const axion = groups.find((g) => g.cell_set.id === 'rollout-mini' && g.party_policy.id === 'axion')!;
    const { machine, ratio_per_fight, ratio_per_action, baseline } = axion.speed!;
    const old: GroupSummary = { ...axion, speed: { machine, ratio_per_fight, ratio_per_action, baseline } };
    const index = { runs: [{ run_id: axion.run_id, speed: { rows: [{ family: 'pooled', fights: 12, per_fight_ns: 621_000 }] } }] } as unknown as RunIndex;
    const [filled] = withIndexTimes([old], index);
    expect(filled!.speed).toMatchObject({ per_fight_ns: 621_000, per_fight_low_ns: null, per_fight_high_ns: null, timed: null, ratio_per_fight: 1 });
    // A summary that has its own time keeps it, and no index leaves the summaries as they are.
    expect(withIndexTimes([axion], index)[0]).toBe(axion);
    expect(withIndexTimes([old], null)[0]).toBe(old);
  });
});

describe('the needs-fixing list', () => {
  it('gives every rejected group its problems and the command to ingest it again', async () => {
    const { fixing } = await fixtureSummaries();
    const items = fixingItems(fixing);
    expect(items).toHaveLength(1);
    expect(items[0]!.command).toBe(`npm run ingest -- --data .data .data/${items[0]!.dir}`);
    expect(items[0]!.problems[0]!.message).toMatch(/HYBRID_CANDIDATE/);
    const dup = fixingItems({ ...fixing, entries: [{ ...fixing.entries[0]!, problems: [{ check: 'duplicate', message: 'stored already' }] }] });
    expect(dup[0]!.command).toContain('--replace');
    expect(fixingItems(null)).toEqual([]);
  });
});
