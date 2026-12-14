// The pages rendered to HTML in Node, with the fixtures' data: no browser runs here, so this checks
// that every page renders its rows, notes and warnings without throwing. Charts mount in an effect and
// are not drawn.

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ingest, INDEX_PATH, NEEDS_FIXING_INDEX } from '../ingest/core.ts';
import type { Site } from '../app/src/data/site.ts';
import { DEFAULT_FILTERS, type Filters } from '../app/src/model/leaderboard.ts';
import { FixingPage } from '../app/src/pages/Fixing.tsx';
import { LeaderboardPage } from '../app/src/pages/Leaderboard.tsx';
import { SpeedPage } from '../app/src/pages/Speed.tsx';
import { TopBar } from '../app/src/components/TopBar.tsx';
import { cellSetOptions, enemyOptions } from '../app/src/model/leaderboard.ts';
import { SUMMARIES_PATH } from '../stats/summary.ts';
import { fixtureDrop, MemoryStore, testRegistry } from './helpers.ts';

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
    expect(html).toContain('Hybrid enemy (version 4)');
  });
});
