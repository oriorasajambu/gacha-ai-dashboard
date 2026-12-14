// Gate 4: the ratings. A synthetic league with known ratings checks the fit, the anchors and the ranges;
// the fixtures check the path from ingest to runs/ratings.json and the pages.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ingest } from '../ingest/core.ts';
import { parseCellSets } from '../ingest/registry.ts';
import { calibrate, CalibrationError, freezeAnchorInYaml } from '../stats/calibration.ts';
import {
  fitRatings,
  identifiedPlayers,
  MIN_ANCHOR_FIGHTS,
  RATINGS_PATH,
  rateScope,
  updateRatings,
  type AnchorDef,
  type AnchorRef,
  type Matchup,
  type RatingsFile,
} from '../stats/ratings.ts';
import { seededRng } from '../stats/rng.ts';
import { SUMMARIES_PATH, type GroupSummary, type Summaries } from '../stats/summary.ts';
import { board, DEFAULT_FILTERS } from '../app/src/model/leaderboard.ts';
import { boardAnchors, eloDiff, ratingGap, ratingHistory, ratingsView } from '../app/src/model/ratings.ts';
import { FIXTURES, fixtureDrop, MemoryStore, testRegistry } from './helpers.ts';

// The league: two scripted enemies, Axion's rules also as a party (which is what ties the cells' difficulty
// down), three learned parties, and one that only ever played self-play.
const TRUTH: Record<string, number> = {
  'hybrid@4': 1500,
  'axion@1': 1420,
  'fluxion@6': 1650,
  'dexis@4': 1560,
  'run@14': 1620,
  'echelon@5': 1580,
};
const HYBRID: AnchorRef = { player: 'hybrid@4', policy: { id: 'hybrid', version: '4' }, rating: 1500 };
const AXION: AnchorRef = { player: 'axion@1', policy: { id: 'axion', version: '1' }, rating: 1420 };
const PARTIES = ['axion@1', 'fluxion@6', 'dexis@4', 'run@14'];
const ENEMIES = ['hybrid@4', 'axion@1'];
const policies = new Map(Object.keys(TRUTH).map((k) => [k, { id: k.split('@')[0]!, version: k.split('@')[1]! }]));

/** Fights drawn from the model itself: P(party scores) = logistic over the Elo scale, a tenth of them drawn. */
function league(perMatchup: number, seed: string, extra: [string, string][] = [], cellCount = 19): Matchup[] {
  const rng = seededRng(seed);
  const out: Matchup[] = [];
  const pairs: [string, string][] = [...PARTIES.flatMap((p) => ENEMIES.map((e): [string, string] => [p, e])), ...extra];
  for (let c = 0; c < cellCount; c++) {
    const difficulty = -300 + (c * 600) / Math.max(1, cellCount - 1);
    for (const [p, e] of pairs) {
      const expected = 1 / (1 + 10 ** (-(TRUTH[p]! - TRUTH[e]! + difficulty) / 400));
      // Draws sit symmetrically around the expected score, so a draw as half a win keeps it unbiased.
      const half = 0.1 * Math.min(expected, 1 - expected);
      let w = 0;
      let d = 0;
      let l = 0;
      for (let i = 0; i < perMatchup; i++) {
        const u = rng.next();
        if (u < expected - half) w++;
        else if (u < expected + half) d++;
        else l++;
      }
      out.push({ cell: `c${c}`, party: p, enemy: e, w, d, l });
    }
  }
  return out;
}

const rate = (matchups: Matchup[], anchors: AnchorRef[], opts: { refits?: number; minAnchorFights?: number } = {}) =>
  rateScope({ matchups, anchors, policies: new Map([...policies].filter(([k]) => matchups.some((m) => m.party === k || m.enemy === k))), seed: 'gate4', refits: 200, minAnchorFights: 100, ...opts });

const byPlayer = (r: ReturnType<typeof rate>) => new Map(r.players.map((p) => [p.player, p]));

describe('the rating fit', () => {
  it('recovers known ratings within their 95% ranges, with the anchors where the registry puts them', () => {
    const r = byPlayer(rate(league(80, 'recover'), [HYBRID, AXION]));
    expect(r.get('hybrid@4')).toMatchObject({ status: 'anchor', rating: 1500 });
    expect(r.get('axion@1')).toMatchObject({ status: 'anchor', rating: 1420 });
    for (const p of ['fluxion@6', 'dexis@4', 'run@14']) {
      const x = r.get(p)!;
      expect(x.status).toBe('rated');
      expect(Math.abs(x.rating! - TRUTH[p]!)).toBeLessThan(25);
      expect(x.low!).toBeLessThan(TRUTH[p]!);
      expect(x.high!).toBeGreaterThan(TRUTH[p]!);
    }
  });

  it('keeps the anchors fixed and narrows the ranges as fights are added (gate 4)', () => {
    const widths = [10, 40, 160].map((n) => {
      const r = byPlayer(rate(league(n, `narrow-${n}`), [HYBRID, AXION]));
      expect(r.get('hybrid@4')!.rating).toBe(1500);
      expect(r.get('axion@1')!.rating).toBe(1420);
      return ['fluxion@6', 'dexis@4', 'run@14'].map((p) => r.get(p)!.high! - r.get(p)!.low!);
    });
    for (let i = 1; i < widths.length; i++) {
      for (let j = 0; j < 3; j++) expect(widths[i]![j]!).toBeLessThan(widths[i - 1]![j]!);
    }
  });

  it('gives the same ratings and ranges from the same fights', () => {
    const m = league(20, 'same');
    expect(rate(m, [HYBRID, AXION])).toEqual(rate(m, [HYBRID, AXION]));
  });

  it('rates a self-play-only policy through the policy it played', () => {
    const r = byPlayer(rate(league(80, 'self', [['echelon@5', 'run@14']]), [HYBRID, AXION], { minAnchorFights: 0 }));
    const e = r.get('echelon@5')!;
    expect(e.status).toBe('rated');
    expect(e.anchor_fights).toBe(0);
    expect(Math.abs(e.rating! - TRUTH['echelon@5']!)).toBeLessThan(60);
  });

  it(`hides a rating until it rests on ${MIN_ANCHOR_FIGHTS.toLocaleString('en-US')} fights against the anchors`, () => {
    const m = league(80, 'few', [['echelon@5', 'run@14']]);
    const r = byPlayer(rateScope({ matchups: m, anchors: [HYBRID, AXION], policies, seed: 'few', refits: 50 }));
    // 19 cells, 80 fights a cell, two anchors: 3,040 fights each for the parties, none for echelon.
    expect(r.get('fluxion@6')).toMatchObject({ status: 'rated', anchor_fights: 3040 });
    expect(r.get('echelon@5')).toMatchObject({ status: 'few_fights', rating: null, low: null, high: null });
  });

  it('calls a policy unanchored when no chain of fights ties it to an anchor', () => {
    // A party that only meets fixed enemies cannot be told apart from easier cells.
    const onlyFixed = league(40, 'unpinned').filter((m) => m.party !== 'axion@1');
    expect(identifiedPlayers(onlyFixed, ['hybrid@4', 'axion@1']).has('fluxion@6')).toBe(false);
    expect(byPlayer(rate(onlyFixed, [HYBRID, AXION])).get('fluxion@6')).toMatchObject({ status: 'unanchored', rating: null });
    // A pair that only ever played each other has nothing to anchor to either.
    const island: Matchup[] = [{ cell: 'c0', party: 'echelon@5', enemy: 'run@14', w: 600, d: 0, l: 600 }];
    const r = byPlayer(rate([...league(40, 'island'), ...island.map((x) => ({ ...x, cell: 'island' }))], [HYBRID, AXION]));
    expect(r.get('run@14')!.status).toBe('rated');
    const pinned = identifiedPlayers(island, ['hybrid@4']);
    expect(pinned.has('echelon@5')).toBe(false);
    expect(pinned.has('run@14')).toBe(false);
  });

  it('counts a draw as half a win', () => {
    // Two policies against one fixed anchor on one cell whose difficulty Axion pins at zero.
    const pin: Matchup = { cell: 'c', party: 'axion@1', enemy: 'axion@1', w: 500, d: 0, l: 500 };
    const halves: Matchup = { cell: 'c', party: 'dexis@4', enemy: 'axion@1', w: 0, d: 1000, l: 0 };
    const evens: Matchup = { cell: 'c', party: 'fluxion@6', enemy: 'axion@1', w: 500, d: 0, l: 500 };
    const fit = fitRatings([pin, halves, evens], new Map([['axion@1', 1420]]), new Set(['axion@1', 'dexis@4', 'fluxion@6']));
    expect(fit.ratings.get('dexis@4')!).toBeCloseTo(1420, 0);
    expect(fit.ratings.get('dexis@4')!).toBeCloseTo(fit.ratings.get('fluxion@6')!, 3);
  });

  it('gives a pair difference whose range comes from the same refits', () => {
    const r = rate(league(80, 'pairs'), [HYBRID, AXION]);
    const [est, low, high] = r.differences['dexis@4|fluxion@6']!;
    expect(est).toBeLessThan(0);
    expect(low).toBeLessThan(est);
    expect(high).toBeGreaterThan(est);
    expect(Math.abs(est - (TRUTH['dexis@4']! - TRUTH['fluxion@6']!))).toBeLessThan(40);
  });
});

// Run-group summaries built on the rollout fixture's group, so they carry every field a real one does.
let template: Promise<{ groups: GroupSummary[]; store: MemoryStore }> | undefined;
const fixture = () =>
  (template ??= (async () => {
    const store = new MemoryStore();
    await ingest(await fixtureDrop('rollout'), { store, registry: await testRegistry(), now: '2026-12-14T19:00:00.000Z' });
    return { groups: (JSON.parse(store.texts.get(SUMMARIES_PATH)!) as Summaries).groups, store };
  })());

function asGroups(base: GroupSummary, matchups: Matchup[], dataHash = base.data_hash): GroupSummary[] {
  const by = new Map<string, Matchup[]>();
  for (const m of matchups) by.set(`${m.party}~${m.enemy}`, [...(by.get(`${m.party}~${m.enemy}`) ?? []), m]);
  return [...by].map(([key, ms]) => {
    const [party, enemy] = key.split('~') as [string, string];
    return {
      ...base,
      group_id: `${key}/${dataHash}`,
      data_hash: dataHash,
      party_policy: { ...base.party_policy, ...policies.get(party)! },
      enemy_policy: { ...base.enemy_policy, ...policies.get(enemy)! },
      scores: Object.fromEntries(ms.map((m) => [m.cell, [m.w, m.d, m.l] as [number, number, number]])),
    };
  });
}

const AXION_OPEN: AnchorDef[] = [
  { policy: 'hybrid', version: '4', rating: 1500, fixed: true },
  { policy: 'axion', version: '1', rating: null, fixed: false },
];

describe('ratings at ingest', () => {
  it('writes runs/ratings.json, with round-limit losses scored as draws', async () => {
    const { groups, store } = await fixture();
    const axion = groups.find((g) => g.party_policy.id === 'axion')!;
    // The fixture's first Axion cell went RDDD: one round-limit loss, three deaths.
    expect(axion.scores!['stage_2_10_minus5']).toEqual([0, 1, 3]);
    const ratings = JSON.parse(store.texts.get(RATINGS_PATH)!) as RatingsFile;
    expect(ratings.scopes).toHaveLength(1);
    const scope = ratings.scopes[0]!;
    expect(scope.anchors.map((a) => a.player)).toEqual(['hybrid@4']);
    // Every party here met only the hybrid tuning, so the cells' difficulty is not pinned down.
    expect(scope.players.filter((p) => p.status !== 'anchor').every((p) => p.status === 'unanchored')).toBe(true);
  });

  it('rates again only the scopes a new group or a new anchor touches', async () => {
    const { groups } = await fixture();
    const base = groups[0]!;
    const one = asGroups(base, league(20, 'scope-a'), 'a'.repeat(64));
    const two = asGroups(base, league(20, 'scope-b'), 'b'.repeat(64));
    const all = [...one, ...two];
    const anchors = (open: boolean) => () => (open ? AXION_OPEN : [AXION_OPEN[0]!, { ...AXION_OPEN[1]!, rating: 1420, fixed: true }]);
    const first = updateRatings(all, anchors(true), null, '2026-12-14T00:00:00.000Z');
    expect(first.scopes).toHaveLength(2);
    const marker = (f: RatingsFile) => f.scopes.map((s) => s.anchors.length);
    // A new group in scope a: only a is fitted again (b is kept, object for object).
    const touched = updateRatings(all, anchors(true), first, '2026-12-15T00:00:00.000Z', new Set([one[0]!.group_id]));
    expect(touched.scopes[1]).toBe(first.scopes[1]);
    // Axion frozen in the registry: both scopes are fitted again with it fixed.
    const frozen = updateRatings(all, anchors(false), touched, '2026-12-16T00:00:00.000Z', new Set());
    expect(marker(first)).toEqual([1, 1]);
    expect(marker(frozen)).toEqual([2, 2]);
  });
});

describe('calibrating Axion', () => {
  const setFor = async () => {
    const registry = await testRegistry();
    return { ...registry.cellSets.get('rollout-mini')!, anchors: AXION_OPEN };
  };

  it("works out Axion's rating from parties that fought it and the hybrid tuning, then freezes it", async () => {
    const { groups } = await fixture();
    const set = await setFor();
    const fights = asGroups({ ...groups[0]!, cell_set: { ...groups[0]!.cell_set, version: set.version } }, league(120, 'calibrate'));
    const c = calibrate(fights, set, { refits: 200 });
    expect(Math.abs(c.rating - 1420)).toBeLessThan(25);
    expect(c.low).toBeLessThan(1420);
    expect(c.high).toBeGreaterThan(1420);
    expect(c.parties).toEqual(['axion@1', 'dexis@4', 'fluxion@6', 'run@14']);

    const read = (p: string) => readFile(join(FIXTURES, 'registry', p), 'utf8');
    const yaml = (await read('cellsets.yaml')).replace(
      '      - { policy: hybrid, version: "4", rating: 1500, fixed: true }',
      '      - { policy: hybrid, version: "4", rating: 1500, fixed: true }\n      - { policy: axion, version: "1", rating: null, fixed: false }',
    );
    const before = (await parseCellSets(yaml, read)).get('rollout-mini')!;
    const after = freezeAnchorInYaml(yaml, c, '2026-12-14');
    expect(after.split('\n').length).toBe(yaml.split('\n').length);
    const parsed = (await parseCellSets(after, read)).get('rollout-mini')!;
    // Anchors are not part of the cell set's version, so freezing one leaves every run comparable.
    expect(parsed.version).toBe(before.version);
    expect(parsed.anchors[1]).toMatchObject({ policy: 'axion', fixed: true, rating: Math.round(c.rating * 10) / 10 });
    expect(parsed.anchors[1]!.calibrated).toMatchObject({ data_hash: c.data_hash, fights: c.fights, at: '2026-12-14' });

    // Once frozen it is never calibrated again: a changed policy is a new version with its own anchor.
    expect(() => calibrate(fights, parsed)).toThrow(CalibrationError);
  });

  it('refuses when no party fought both enemies', async () => {
    const { groups } = await fixture();
    const set = await setFor();
    const onlyHybrid = asGroups({ ...groups[0]!, cell_set: { ...groups[0]!.cell_set, version: set.version } }, league(20, 'none').filter((m) => m.enemy === 'hybrid@4'));
    expect(() => calibrate(onlyHybrid, set)).toThrow(/run the calibration sweep first/);
  });
});

describe('the rating views', () => {
  const leagueRatings = async () => {
    const { groups } = await fixture();
    const g = asGroups(groups[0]!, league(80, 'views'));
    const anchors = () => [AXION_OPEN[0]!, { ...AXION_OPEN[1]!, rating: 1420, fixed: true }];
    // A low threshold, so the small league's parties show.
    const file = updateRatings(g, anchors, null, '2026-12-14T00:00:00.000Z');
    return { g, file };
  };

  it('sorts the leaderboard by rating, and by win rate when nothing on the board is rated', async () => {
    const { g, file } = await leagueRatings();
    const registry = await testRegistry();
    const cellSet = `${g[0]!.cell_set.id}@${g[0]!.cell_set.version}`;
    const rated = board(g, registry, { ...DEFAULT_FILTERS, cellSet, enemy: 'hybrid' }, file);
    expect(rated.sort).toBe('rating');
    expect(rated.rows.map((r) => r.group.party_policy.id)).toEqual(['fluxion', 'run', 'dexis', 'axion']);
    const unrated = board(g, registry, { ...DEFAULT_FILTERS, cellSet, enemy: 'hybrid' }, null);
    expect(unrated.sort).toBe('win_rate');
  });

  it('give the ratings table, the history points and the gap beside a head-to-head', async () => {
    const { g, file } = await leagueRatings();
    const registry = await testRegistry();
    const cellSet = `${g[0]!.cell_set.id}@${g[0]!.cell_set.version}`;
    const view = ratingsView(file, cellSet, null, registry);
    expect(view.rows[0]!.player).toBe('fluxion@6');
    expect(view.rows.find((r) => r.player === 'hybrid@4')!.status).toBe('anchor');
    const history = ratingHistory(file, 'fluxion', g[0]!.cell_set.id, registry);
    expect(history.points).toHaveLength(1);
    expect(history.anchors.map((a) => a.rating)).toEqual([1500, 1420]);
    const flux = g.find((x) => x.party_policy.id === 'fluxion' && x.enemy_policy.id === 'hybrid')!;
    const dexis = g.find((x) => x.party_policy.id === 'dexis' && x.enemy_policy.id === 'hybrid')!;
    const gap = ratingGap(file, flux, dexis, registry);
    expect(gap.ok).toBe(true);
    if (gap.ok) {
      expect(gap.difference).toBeGreaterThan(0);
      expect(gap.low).toBeLessThan(gap.difference);
      const back = ratingGap(file, dexis, flux, registry);
      expect(back.ok && back.difference).toBeCloseTo(-gap.difference, 6);
    }
    const elsewhere = ratingGap(file, flux, { ...dexis, data_hash: 'c'.repeat(64) }, registry);
    expect(elsewhere).toMatchObject({ ok: false });
    expect(eloDiff(-17.4)).toBe('−17');
    expect(boardAnchors(registry, 'rollout-mini')).toEqual([{ label: 'Hybrid enemy 4', rating: 1500, fixed: true }]);
  });
});
