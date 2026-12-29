import { useCallback, useEffect, useMemo, useState } from 'react';
import { loadSite, type Site } from './data/site.ts';
import { EMPTY_CATALOG, type Catalog } from './model/catalog.ts';
import { cellSetKey, cellSetOptions, DEFAULT_FILTERS, enemyOptions, NEWEST_DATA, type Filters } from './model/leaderboard.ts';
import { TopBar } from './components/TopBar.tsx';
import { LeaderboardPage } from './pages/Leaderboard.tsx';
import { SpeedPage } from './pages/Speed.tsx';
import { FixingPage } from './pages/Fixing.tsx';
import { DropPage } from './pages/Drop.tsx';
import { ComparePage } from './pages/Compare.tsx';
import { HistoryPage } from './pages/History.tsx';
import { RatingsPage } from './pages/Ratings.tsx';
import { Skeleton } from './components/Skeleton.tsx';
import { ThemeToggle } from './components/ThemeToggle.tsx';
import { PAGE_NAMES, pageTitle, SITE_NAME, type Page } from './model/labels.ts';

const PAGES: readonly Page[] = ['ratings', 'speed', 'compare', 'history', 'fixing', 'drop'];
/** The pages the cell-set and enemy pickers apply to. */
const BOARD_PAGES: readonly Page[] = ['leaderboard', 'ratings', 'speed', 'compare', 'history'];

interface Route {
  page: Page;
  params: URLSearchParams;
}

function readRoute(): Route {
  const [path = '', query = ''] = location.hash.replace(/^#\/?/, '').split('?');
  const page: Page = (PAGES as readonly string[]).includes(path) ? (path as Page) : 'leaderboard';
  return { page, params: new URLSearchParams(query) };
}

function href(page: Page, filters: Pick<Filters, 'cellSet' | 'enemy'> | null, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams(filters?.cellSet && BOARD_PAGES.includes(page) ? { set: filters.cellSet, enemy: filters.enemy } : {});
  for (const [k, v] of Object.entries(extra)) params.set(k, v);
  const q = params.size ? `?${params}` : '';
  return `#/${page === 'leaderboard' ? '' : page}${q}`;
}

export function App() {
  const [site, setSite] = useState<Site | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [route, setRoute] = useState(readRoute);
  const [filters, setFilters] = useState<Filters>({ ...DEFAULT_FILTERS, cellSet: '', enemy: '' });
  const [menuOpen, setMenuOpen] = useState(false);

  const reload = useCallback(() => {
    loadSite().then(setSite, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  useEffect(reload, [reload]);
  useEffect(() => {
    const onHash = () => {
      setRoute(readRoute());
      setMenuOpen(false);
    };
    addEventListener('hashchange', onHash);
    return () => removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    document.title = pageTitle(route.page);
  }, [route.page]);

  const catalog: Catalog = site?.registry ?? EMPTY_CATALOG;
  const groups = useMemo(() => site?.summaries?.groups ?? [], [site]);
  const sets = useMemo(() => cellSetOptions(groups, catalog), [groups, catalog]);

  // Settle the cell set and enemy: from the address when it names valid ones, else the first holdout set
  // and its most-fought enemy.
  useEffect(() => {
    if (sets.length === 0) return;
    const wantSet = route.params.get('set') ?? filters.cellSet;
    const cellSet = sets.some((s) => s.key === wantSet) ? wantSet : sets[0]!.key;
    const enemies = enemyOptions(groups, cellSet, catalog);
    const wantEnemy = route.params.get('enemy') ?? filters.enemy;
    const enemy = enemies.some((e) => e.id === wantEnemy) ? wantEnemy : (enemies[0]?.id ?? '');
    if (cellSet !== filters.cellSet || enemy !== filters.enemy) {
      setFilters((f) => ({ ...f, cellSet, enemy, family: 'all', dataHash: NEWEST_DATA }));
    }
  }, [sets, groups, catalog, route, filters.cellSet, filters.enemy]);

  const pick = (next: Pick<Filters, 'cellSet' | 'enemy'>) => {
    setFilters((f) => ({ ...f, ...next, family: 'all', dataHash: NEWEST_DATA }));
    // A new board drops the head-to-head pair; run history keeps its policy where the new board has it.
    const keep: Record<string, string> = route.page === 'history' && route.params.get('policy') ? { policy: route.params.get('policy')! } : {};
    history.replaceState(null, '', href(route.page, next, keep));
    // replaceState fires no hashchange, and the effect above reads the address.
    setRoute(readRoute());
  };
  const go = (page: Page, extra: Record<string, string>) => {
    location.hash = href(page, filters, extra).slice(1);
  };

  const fixingCount = site?.fixing?.entries.length ?? 0;
  const fixingLabel = fixingCount ? `${PAGE_NAMES.fixing} (${fixingCount})` : PAGE_NAMES.fixing;
  // Visitors to the public site don't fix files, so the maintenance pages sit in the menu only in local
  // mode; on the public site Needs fixing is linked from the footer.
  const nav: [Page, string][] = [
    ['leaderboard', PAGE_NAMES.leaderboard],
    ['ratings', PAGE_NAMES.ratings],
    ['speed', PAGE_NAMES.speed],
    ['compare', PAGE_NAMES.compare],
    ['history', PAGE_NAMES.history],
    ...(site?.local ? ([['fixing', fixingLabel], ['drop', PAGE_NAMES.drop]] as [Page, string][]) : []),
  ];

  return (
    <>
      <a className="skip-link" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>Skip to content</a>
      <header className="site-header">
        <div className="title">
          <h1><a href="#/" className="home">{SITE_NAME}</a></h1>
          <span className="subtitle">GachaGameKMP's party and enemy policies{site?.local ? ' · local mode' : ''}</span>
        </div>
        <button type="button" className="menu-button" aria-expanded={menuOpen} aria-controls="site-nav" onClick={() => setMenuOpen((o) => !o)}>
          <span aria-hidden="true">☰</span> {PAGE_NAMES[route.page]}
        </button>
        <nav id="site-nav" aria-label="Pages" className={menuOpen ? 'open' : undefined}>
          {nav.map(([page, label]) => (
            <a key={page} href={href(page, filters)} className={route.page === page ? 'active' : undefined} aria-current={route.page === page ? 'page' : undefined}>
              {label}
            </a>
          ))}
        </nav>
        <ThemeToggle />
      </header>
      {BOARD_PAGES.includes(route.page) && sets.length > 0 && (
        <TopBar sets={sets} enemies={enemyOptions(groups, filters.cellSet, catalog)} filters={filters} onPick={pick} />
      )}
      <main id="main" tabIndex={-1}>
        {error && (
          <p className="error">
            The site could not load its data: {error}{' '}
            <button type="button" className="link" onClick={() => { setError(null); reload(); }}>Try again</button>
          </p>
        )}
        {site?.registryError && <p className="warning">The registry did not load ({site.registryError}), so policies show by id.</p>}
        {!site && !error && <Skeleton label="Loading the benchmark results…" />}
        {site && route.page === 'leaderboard' && (
          <LeaderboardPage site={site} catalog={catalog} filters={filters} setFilters={setFilters} hrefTo={(page, extra = {}) => href(page, filters, extra)} />
        )}
        {site && route.page === 'ratings' && (
          <RatingsPage site={site} catalog={catalog} filters={filters} scope={route.params.get('game')} onScope={(game) => go('ratings', { game })} />
        )}
        {site && route.page === 'speed' && <SpeedPage site={site} catalog={catalog} filters={filters} />}
        {site && route.page === 'compare' && (
          <ComparePage site={site} catalog={catalog} filters={filters} a={route.params.get('a')} b={route.params.get('b')} onPick={(a, b) => go('compare', { a, b })} />
        )}
        {site && route.page === 'history' && (
          <HistoryPage
            site={site}
            catalog={catalog}
            filters={filters}
            policy={route.params.get('policy')}
            onPolicy={(policy) => go('history', { policy })}
            compareHref={(g, against) => href('compare', { cellSet: cellSetKey(g), enemy: g.enemy_policy.id }, { a: g.group_id, b: against })}
          />
        )}
        {site && route.page === 'fixing' && <FixingPage fixing={site.fixing} />}
        {site && route.page === 'drop' && (site.local ? <DropPage local={site.local} onIngested={reload} /> : <p>The drop zone only runs in local mode (<code>npm run dash</code>).</p>)}
      </main>
      <footer>
        <p>
          Every interval is 95%. Win rate is the mean over cells of each cell's success rate. Data:{' '}
          {site?.summaries ? `${site.summaries.groups.length} run groups, summarized ${new Date(site.summaries.generated_at).toLocaleString()}` : 'none yet'}.
        </p>
        {site && !site.local && (
          <p>
            <a href={href('fixing', null)} aria-current={route.page === 'fixing' ? 'page' : undefined}>{fixingLabel}</a>
            {fixingCount > 0 && <span className="tag"> {fixingCount} to fix</span>}
          </p>
        )}
      </footer>
    </>
  );
}
