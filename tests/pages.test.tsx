// The pages rendered to HTML in Node, with the fixtures' data: no browser runs here, so this checks
// that every page renders its rows, notes and warnings without throwing. Charts mount in an effect and
// are not drawn.

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ingest, INDEX_PATH, NEEDS_FIXING_INDEX } from '../ingest/core.ts';
import type { Site } from '../app/src/data/site.ts';
import { DEFAULT_FILTERS, type Filters } from '../app/src/model/leaderboard.ts';
import { FixingPage } from '../app/src/pages/Fixing.tsx';
import { LeaderboardPage, type BoardChart } from '../app/src/pages/Leaderboard.tsx';
import { SpeedPage } from '../app/src/pages/Speed.tsx';
import { TopBar } from '../app/src/components/TopBar.tsx';
import { cellSetOptions, enemyOptions } from '../app/src/model/leaderboard.ts';
import { SUMMARIES_PATH, type GroupSummary } from '../stats/summary.ts';
import { ComparePage, ComparisonView } from '../app/src/pages/Compare.tsx';
import { HistoryPage } from '../app/src/pages/History.tsx';
import { RatingsPage } from '../app/src/pages/Ratings.tsx';
import { cellDifferences, compare, pair, type Side } from '../stats/paired.ts';
import { fixtureDrop, MemoryStore, testRegistry } from './helpers.ts';
import { RATINGS_PATH } from '../stats/ratings.ts';
import { addComparison, summarizePairs } from '../stats/engines.ts';

let shared: Promise<Site> | undefined;
const fixtureSite = () => (shared ??= loadFixtureSite());

async function loadFixtureSite(): Promise<Site> {
  const store = new MemoryStore();
  const registry = await testRegistry();
  await ingest(await fixtureDrop('rollout', 'hero-ai'), { store, registry, now: '2026-12-14T19:00:00.000Z' });
  return {
    index: JSON.parse(store.texts.get(INDEX_PATH)!),
    summaries: JSON.parse(store.texts.get(SUMMARIES_PATH)!),
    fixing: JSON.parse(store.texts.get(NEEDS_FIXING_INDEX)!),
    registry,
    registryError: null,
    local: null,
    ratings: JSON.parse(store.texts.get(RATINGS_PATH)!),
  };
}

const filtersFor = (site: Site, cellSet: string): Filters => {
  const g = site.summaries!.groups.find((x) => x.cell_set.id === cellSet)!;
  return { ...DEFAULT_FILTERS, cellSet: `${cellSet}@${g.cell_set.version}`, enemy: 'hybrid' };
};

const noop = () => undefined;

describe('the pages', () => {
  it('render the leaderboard with every row, its interval and its base', async () => {
    const site = await fixtureSite();
    const html = renderToStaticMarkup(<LeaderboardPage site={site} catalog={site.registry!} filters={filtersFor(site, 'rollout-mini')} setFilters={noop} />);
    expect(html).toContain('Fluxion 6');
    expect(html).toContain('41.7%');
    expect(html).toContain('Dexis 4');
    expect(html).toContain('Axion 1');
    expect(html).toContain('12 fights on 3 cells');
    expect(html).toContain('14.5×');
  });

  it('say a count run has no error rate instead of showing zero', async () => {
    const site = await fixtureSite();
    const html = renderToStaticMarkup(<LeaderboardPage site={site} catalog={site.registry!} filters={filtersFor(site, 'hero-reference-800')} setFilters={noop} />);
    expect(html).toContain('Healers on utility bundled-4');
    expect(html).toContain('n/a');
    expect(html).not.toMatch(/>0\.0%</);
  });

  it('render the speed page, counting rows with no speed report', async () => {
    const site = await fixtureSite();
    const timed = renderToStaticMarkup(<SpeedPage site={site} catalog={site.registry!} filters={filtersFor(site, 'rollout-mini')} />);
    expect(timed).toContain('Fluxion 6');
    const untimed = renderToStaticMarkup(<SpeedPage site={site} catalog={site.registry!} filters={filtersFor(site, 'hero-reference-300')} />);
    expect(untimed).toContain('3 of 3 rows on this board have no per-fight speed report');
  });

  it('put Kotlin against Rust under the speed chart, once a comparison is stored', async () => {
    const site = await fixtureSite();
    expect(renderToStaticMarkup(<SpeedPage site={site} catalog={site.registry!} filters={filtersFor(site, 'rollout-mini')} />)).not.toContain('Kotlin against Rust');
    const parts = (nanos: number[]) => [{ cell_id: 'c', fights: nanos.map(() => 25), nanos }];
    const engines = addComparison(null, {
      id: 'x', created_at: '2026-12-22T08:00:00Z', machine: 'm1', threads: 1, cell_set: { id: 'ladder', version: 'a'.repeat(16) },
      data_hash: 'd'.repeat(64), content_version: 186, origin: { kind: 'hand' },
      engines: { kotlin: { commit: 'ccf4f5afafe0', version: '4.37.1' }, rust: { commit: 'e0b9e6f1aaaa', version: '4.38.0' } },
      pairs: summarizePairs('x', [{ party: { id: 'axion', version: '1' }, enemy: { id: 'axion', version: '1' }, fights: 50, mismatched: 0,
        parts: { kotlin: parts([23.1e6, 23.2e6]), rust: parts([15.5e6, 15.6e6]) } }]),
    });
    const html = renderToStaticMarkup(<SpeedPage site={{ ...site, engines }} catalog={site.registry!} filters={filtersFor(site, 'rollout-mini')} />);
    expect(html).toContain('Kotlin against Rust');
    expect(html).toContain('Kotlin 4.37.1 (ccf4f5af) against Rust 4.38.0 (e0b9e6f1)');
    expect(html).toMatch(/924µs.*?622µs.*?1\.49× faster/);
  });

  it('render the needs-fixing list with its command', async () => {
    const site = await fixtureSite();
    const html = renderToStaticMarkup(<FixingPage fixing={site.fixing} />);
    expect(html).toContain('hero-ai/v4-accept-A-easy.csv');
    expect(html).toContain('npm run ingest -- --data .data .data/needs_fixing/');
    expect(renderToStaticMarkup(<FixingPage fixing={null} />)).toContain('Nothing needs fixing');
  });

  it('render the top bar with holdout sets first', async () => {
    const site = await fixtureSite();
    const groups = site.summaries!.groups;
    const f = filtersFor(site, 'rollout-mini');
    const html = renderToStaticMarkup(<TopBar sets={cellSetOptions(groups, site.registry!)} enemies={enemyOptions(groups, f.cellSet, site.registry!)} filters={f} onPick={noop} />);
    expect(html).toContain('Rollout fixture');
    // Plain names in the pickers; the version stays in the tooltip.
    expect(html).toContain('>Hybrid enemy</button>');
    expect(html).toContain('title="Hybrid enemy, version 4');
    expect(html).toContain('aria-pressed="true"');
    expect(html).not.toContain('61f59f46)');
  });

  it('put a summary strip above the leaderboard, with core columns first and sorting by keyboard', async () => {
    const site = await fixtureSite();
    const html = renderToStaticMarkup(<LeaderboardPage site={site} catalog={site.registry!} filters={filtersFor(site, 'rollout-mini')} setFilters={noop} />);
    expect(html).toContain('Top of this board');
    expect(html).toContain('Fluxion 6 vs Axion 1');
    expect(html).toContain('Compare them fight by fight');
    expect(html).toContain('Over the 2× speed limit');
    expect(html).toContain('More columns (5)');
    expect(html).not.toContain('>Coverage<');
    expect(html).toContain('<button type="button" class="sort">Time vs Axion');
    // Time per fight sits right after Speed, as a core column, with the time in its own unit.
    expect(html).toMatch(/>Time vs Axion<.*?<\/th><th[^>]*>.*?Time per fight/);
    expect(html).toMatch(/<td class="num" title="Timed on machine fixture as one total per cell[^"]*">\d+(\.\d)?(µs|ms|s)<\/td>/);
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('class="table-scroll"');
  });

  it('offer the new board charts, each with its notes, and start on the win rate', async () => {
    const site = await fixtureSite();
    const page = (chart?: BoardChart, cellSet = 'rollout-mini') =>
      renderToStaticMarkup(<LeaderboardPage site={site} catalog={site.registry!} filters={filtersFor(site, cellSet)} setFilters={noop} chart={chart} />);
    const start = page();
    expect(start).toContain('aria-label="Chart"');
    expect(start).toMatch(/aria-pressed="true" class="on">Win rate</);
    expect(page('cells')).toContain('The cells that tell these policies apart most');
    expect(page('outcomes')).toContain('a loss when the round limit ran out');
    // The hero AI board keeps counts only, so it lists its rows instead of drawing zeros.
    const counts = page('outcomes', 'hero-reference-800');
    expect(counts).toContain('No row on this board keeps single fights');
    expect(counts).toContain('Left out, since they keep only per-cell counts');
    // The fixtures have one enemy per cell set, so the enemy view says why it has nothing to show.
    expect(page('enemies')).toContain('Only one enemy has fought on this cell set');
    expect(page('totals')).toContain('Every fight each policy ran, counted by how it ended');
    expect(page('totals', 'hero-reference-800')).toContain('their losses are not split by how they ended');
    // Fight length reads the fights after the page has drawn, so the first paint is its loading line.
    expect(page('length')).toContain('Reading every run&#x27;s fights');
    expect(page('damage')).toContain('Reading every run&#x27;s damage');
    expect(page('spread')).toContain('the ring is the mean over cells');
    expect(page('curve')).toContain('cells ranked from easiest to hardest');
  });

  it('render run history with the regression flagged and the key change noted', async () => {
    const site = await regressionSite();
    const html = renderToStaticMarkup(
      <HistoryPage site={site} catalog={site.registry!} filters={filtersFor(site, 'rollout-mini')} policy="utility" onPolicy={noop} compareHref={(g, b) => `#/compare?a=${g.group_id}&b=${b}`} />,
    );
    expect(html).toContain('1 run group is flagged');
    expect(html).toContain('Regression');
    expect(html).toContain('Dashed lines mark a change');
    expect(html).toContain('−75.0 points');
    expect(html).toContain('first of its line');
    expect(html).toContain('Rating over time');
    expect(html).toMatch(/rating on this cell set yet/);
  });

  it('render head-to-head with a warning for mismatched game data, and block another cell set', async () => {
    const site = await regressionSite();
    const groups = site.summaries!.groups;
    const v3 = groups.filter((g) => g.party_policy.version === 'aaaa000000000003');
    const filters = filtersFor(site, 'rollout-mini');
    const warned = renderToStaticMarkup(<ComparePage site={site} catalog={site.registry!} filters={filters} a={v3[0]!.group_id} b={v3[1]!.group_id} onPick={noop} />);
    expect(warned).toContain('The game data differs');
    expect(warned).toContain('Pairing the fights');
    const other: GroupSummary = { ...v3[0]!, group_id: 'other-set', cell_set: { ...v3[0]!.cell_set, id: 'ladder' } };
    const blockedSite: Site = { ...site, summaries: { ...site.summaries!, groups: [...groups, other] } };
    const blocked = renderToStaticMarkup(<ComparePage site={blockedSite} catalog={site.registry!} filters={filters} a={v3[0]!.group_id} b="other-set" onPick={noop} />);
    expect(blocked).toContain('different cell sets');
    expect(blocked).not.toContain('Pairing the fights');
  });

  it('render a comparison with its verdict, agreement table and disagreeing cells', () => {
    const fights = (wins: number[]): Side => ({
      rows: 'fights',
      fights: wins.flatMap((w, c) => Array.from({ length: 4 }, (_, i) => ({ cell_id: `c${c}`, family: 'VICTORY', seed: String(i), success: i < w, outcome: i < w ? 'win' : 'loss_timeout' }))),
    });
    const c = compare(pair(fights([4, 4, 3]), fights([0, 1, 0])), 'view')!;
    const groups = { a: { rows: 'fights' }, b: { rows: 'fights' } } as unknown as { a: GroupSummary; b: GroupSummary };
    const html = renderToStaticMarkup(<ComparisonView c={c} unpaired={{ a: 0, b: 0 }} a={groups.a} b={groups.b} la="New" lb="Old" />);
    expect(html).toContain('New wins more than Old.');
    expect(html).toContain('Fight by fight');
    expect(html).toContain('0 wiped out, 4 timed out');
    expect(html).toContain('99% lower bound');
    expect(html).not.toContain('Every shared cell');
    const pairing = pair(fights([4, 4, 3]), fights([0, 1, 0]));
    const withCells = renderToStaticMarkup(<ComparisonView c={c} unpaired={{ a: 0, b: 0 }} cells={cellDifferences(pairing, 'view', 100)} a={groups.a} b={groups.b} la="New" lb="Old" />);
    expect(withCells).toContain('Every shared cell');
    expect(withCells).toContain('20-point gap');
  });

  it('render the ratings page with its anchor locked and the rest unanchored', async () => {
    const site = await fixtureSite();
    const html = renderToStaticMarkup(<RatingsPage site={site} catalog={site.registry!} filters={filtersFor(site, 'rollout-mini')} scope={null} onScope={noop} />);
    expect(html).toContain('aria-label="fixed anchor"');
    expect(html).toContain('Hybrid enemy 4');
    expect(html).toContain('Unanchored: no chain of fights ties it to an anchor');
    expect(html).toContain('1,000 refits');
    const board = renderToStaticMarkup(<LeaderboardPage site={site} catalog={site.registry!} filters={filtersFor(site, 'rollout-mini')} setFilters={noop} />);
    expect(board).toContain('Ratings are pinned to');
    expect(board).toContain('unanchored');
    // Nothing on the fixture board is rated, so it falls back to sorting by win rate.
    expect(board).toMatch(/aria-sort="descending"><button type="button" class="sort">Win rate/);
  });

  it('put the rating gap beside the head-to-head headline, or say why there is none', () => {
    const counts = (s: number): Side => ({ rows: 'cells', cells: [{ cell_id: 'f', family: 'VICTORY', fights: 10, successes: s }] });
    const c = compare(pair(counts(8), counts(2)), 'counts')!;
    const g = { rows: 'cells' } as unknown as GroupSummary;
    const html = renderToStaticMarkup(<ComparisonView c={c} unpaired={{ a: 0, b: 0 }} a={g} b={g} la="A" lb="B" gap={{ ok: true, difference: 42.4, low: 10.2, high: 77.9 }} />);
    expect(html).toContain('Rating gap, A minus B: <strong>+42</strong> (95% range +10 to +78)');
    const none = renderToStaticMarkup(<ComparisonView c={c} unpaired={{ a: 0, b: 0 }} a={g} b={g} la="A" lb="B" gap={{ ok: false, reason: 'Not rated yet.' }} />);
    expect(none).toContain('No rating gap: Not rated yet.');
  });

  it('say a count-run comparison has no agreement table instead of showing zeros', () => {
    const counts = (s: number): Side => ({ rows: 'cells', cells: [{ cell_id: 'f', family: 'VICTORY', fights: 10, successes: s }] });
    const c = compare(pair(counts(8), counts(2)), 'counts')!;
    const g = { rows: 'cells' } as unknown as GroupSummary;
    const html = renderToStaticMarkup(<ComparisonView c={c} unpaired={{ a: 0, b: 0 }} a={g} b={g} la="A" lb="B" />);
    expect(html).toContain('Both run groups keep only per-cell counts');
    expect(html).not.toContain('Fight by fight');
    expect(html).toContain('n/a');
  });
});

let regression: Promise<Site> | undefined;
const regressionSite = () => (regression ??= loadRegressionSite());

async function loadRegressionSite(): Promise<Site> {
  const store = new MemoryStore();
  const registry = await testRegistry();
  for (const [dir, now] of [['v1-baseline', '2026-12-01'], ['v2-planted', '2026-12-08'], ['v3-steady', '2026-12-10'], ['v3-new-game', '2026-12-11']]) {
    await ingest(await fixtureDrop(`regression/${dir}`), { store, registry, now: `${now}T12:00:00.000Z` });
  }
  return { index: JSON.parse(store.texts.get(INDEX_PATH)!), summaries: JSON.parse(store.texts.get(SUMMARIES_PATH)!), fixing: null, registry, registryError: null, local: null, ratings: JSON.parse(store.texts.get(RATINGS_PATH)!) };
}
