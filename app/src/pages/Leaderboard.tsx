import { useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { Drawer } from '../components/Drawer.tsx';
import { isCoreColumn } from '../model/labels.ts';
import { overview, type Overview } from '../model/overview.ts';
import type { Tuning } from '../../../ingest/registry.ts';
import { PlotFigure } from '../components/PlotFigure.tsx';
import { winRateChart } from '../components/charts.ts';
import { useWidth } from '../components/useWidth.ts';
import { RunDetail } from './RunDetail.tsx';
import type { Site } from '../data/site.ts';
import { TUNING_LABELS, type Catalog } from '../model/catalog.ts';
import { board, type Filters, type LeaderRow, type SortKey } from '../model/leaderboard.ts';
import { base, count, fixed, pct, ratio, shortHash } from '../model/format.ts';
import { boardAnchors, elo, statusText } from '../model/ratings.ts';
import { MIN_ANCHOR_FIGHTS } from '../../../stats/ratings.ts';

const COLUMNS: { key: SortKey | null; label: string; title?: string }[] = [
  { key: 'policy', label: 'Policy' },
  { key: 'rating', label: 'Rating', title: 'Bradley-Terry rating on the Elo scale, anchored to the scripted enemies, with its 95% range. Fitted per cell set version and game data' },
  { key: 'win_rate', label: 'Win rate', title: 'Mean over cells of each cell’s success rate, with its 95% interval' },
  { key: 'cells', label: 'Cells' },
  { key: 'fights', label: 'Fights' },
  { key: null, label: 'Coverage', title: 'Share of the cell set’s fights the run holds' },
  { key: 'error_rate', label: 'Errors', title: 'Fights that could not be fought; each also counts as a failure' },
  { key: 'mean_rounds', label: 'Rounds', title: 'Mean rounds per fight, averaged over cells' },
  { key: 'mean_survivors', label: 'Survivors', title: 'Mean heroes alive at the end, averaged over cells' },
  { key: 'speed', label: 'Speed', title: 'Time per fight as a multiple of Axion’s rules on the same machine' },
  { key: null, label: 'Game data' },
];

const COLUMNS_KEY = 'gacha-ai-dashboard.columns';
const readAllColumns = () => {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(COLUMNS_KEY) === 'all';
  } catch {
    return false;
  }
};

/** Builds a link to another page; App passes one that keeps the board's cell set and enemy. */
export type HrefTo = (page: 'compare' | 'speed' | 'history', extra?: Record<string, string>) => string;
const plainHref: HrefTo = (page, extra = {}) => `#/${page}${Object.keys(extra).length ? `?${new URLSearchParams(extra)}` : ''}`;

export function LeaderboardPage({ site, catalog, filters, setFilters, hrefTo = plainHref }: { site: Site; catalog: Catalog; filters: Filters; setFilters: Dispatch<SetStateAction<Filters>>; hrefTo?: HrefTo }) {
  const [split, setSplit] = useState(false);
  const [allColumns, setAllColumns] = useState(readAllColumns);
  const [selected, setSelected] = useState<string | null>(null);
  const width = useWidth();
  const groups = site.summaries?.groups ?? [];
  const view = useMemo(() => board(groups, catalog, filters, site.ratings), [groups, catalog, filters, site.ratings]);
  const anchors = boardAnchors(catalog, filters.cellSet.split('@')[0]!);
  const set = (patch: Partial<Filters>) => setFilters((f) => ({ ...f, ...patch }));
  const toggleColumns = () => {
    setAllColumns((on) => {
      try {
        localStorage.setItem(COLUMNS_KEY, on ? 'core' : 'all');
      } catch {
        // Private browsing can refuse storage; the choice then lasts for this visit only.
      }
      return !on;
    });
  };
  const columns = COLUMNS.filter((c) => allColumns || isCoreColumn(c.label));

  if (groups.length === 0) {
    return <p className="muted">No runs are stored yet. Run a sweep, or drop balance-cli output in local mode.</p>;
  }
  const sortBy = (key: SortKey) => set(view.sort === key ? { sort: key, descending: !filters.descending } : { sort: key, descending: key !== 'policy' });
  const detail = view.rows.find((r) => r.group.group_id === selected) ?? null;
  // A board that fell back from rating to win rate sorts it best first.
  const sortDescending = view.sort === filters.sort ? filters.descending : true;

  return (
    <>
      <OverviewStrip o={overview(view.rows)} hrefTo={hrefTo} />
      <div className="filters">
        <input type="search" placeholder="Search policies" aria-label="Search policies" value={filters.search} onChange={(e) => set({ search: e.target.value })} />
        <label>
          Tuning
          <select value={filters.tuning} onChange={(e) => set({ tuning: e.target.value as Tuning | 'all' })}>
            <option value="all">All</option>
            {Object.entries(TUNING_LABELS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
        </label>
        <label>
          Game data
          <select value={filters.dataHash} onChange={(e) => set({ dataHash: e.target.value })}>
            <option value="all">All ({view.dataHashes.length})</option>
            {view.dataHashes.map((h) => (
              <option key={h.hash} value={h.hash}>
                {h.content_version !== null ? `Content ${h.content_version}` : 'Unknown content'} · {shortHash(h.hash)} ({h.groups})
              </option>
            ))}
          </select>
        </label>
        <label>
          Cells
          <select value={filters.family} onChange={(e) => set({ family: e.target.value })}>
            <option value="all">Every family</option>
            {view.families.map((f) => (
              <option key={f} value={f}>{f.toLowerCase().replace('_', ' ')} only</option>
            ))}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={split} onChange={(e) => setSplit(e.target.checked)} disabled={view.families.length < 2 || filters.family !== 'all'} />
          Split by family
        </label>
      </div>

      {anchors.length > 0 && (
        <p className="anchors">
          Ratings are pinned to{' '}
          {anchors.map((a, i) => (
            <span key={a.label}>
              {i > 0 && ' and '}
              {a.fixed ? (
                <span title="An anchor: its rating is fixed and never fitted">
                  <LockMark /> {a.label} at {elo(a.rating)}
                </span>
              ) : (
                <span className="muted" title="Fitted like any other policy until npm run calibrate freezes it">{a.label} (not calibrated yet)</span>
              )}
            </span>
          ))}
          .
        </p>
      )}

      {view.warnings.map((w) => (
        <p key={w} className="warning">{w}</p>
      ))}

      {view.rows.length === 0 ? (
        <p className="muted">No row matches these filters{view.hidden ? ` (${view.hidden} hidden)` : ''}.</p>
      ) : (
        <>
          <PlotFigure label="Win rate of each policy with its 95% interval" deps={[view.rows, split && filters.family === 'all', width]} make={() => winRateChart(view.rows, split && filters.family === 'all', width)} />
          <div className="table-tools">
            <span className="muted small">Select a policy for its run details.</span>
            <button type="button" className="link" aria-pressed={allColumns} onClick={toggleColumns}>
              {allColumns ? 'Fewer columns' : `More columns (${COLUMNS.length - columns.length})`}
            </button>
          </div>
          <div className="table-scroll" role="region" tabIndex={0} aria-label="Leaderboard table, scrolls sideways">
            <table className="board">
              <thead>
                <tr>
                  {columns.map((c) => (
                    <th key={c.label} title={c.title} className={c.key ? 'sortable' : undefined} aria-sort={c.key === view.sort ? (sortDescending ? 'descending' : 'ascending') : undefined}>
                      {c.key ? (
                        <button type="button" className="sort" onClick={() => sortBy(c.key!)}>
                          {c.label}
                          <span aria-hidden="true">{c.key === view.sort ? (sortDescending ? ' ▼' : ' ▲') : ''}</span>
                        </button>
                      ) : (
                        c.label
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {view.rows.map((r) => (
                  <BoardRow key={r.group.group_id} row={r} show={(label) => columns.some((c) => c.label === label)} selected={r.group.group_id === selected} onSelect={() => setSelected(r.group.group_id === selected ? null : r.group.group_id)} />
                ))}
              </tbody>
            </table>
          </div>
          {view.hidden > 0 && <p className="muted">{view.hidden} row{view.hidden === 1 ? '' : 's'} hidden by the filters.</p>}
        </>
      )}

      {detail && site.index && (
        <Drawer title={`Run details: ${detail.label}`} onClose={() => setSelected(null)}>
          <RunDetail row={detail} index={site.index} catalog={catalog} onClose={() => setSelected(null)} />
        </Drawer>
      )}
    </>
  );
}

function BoardRow({ row: r, show, selected, onSelect }: { row: LeaderRow; show: (label: string) => boolean; selected: boolean; onSelect: () => void }) {
  const g = r.group;
  const speed = g.speed?.ratio_per_fight ?? null;
  return (
    // The row answers a mouse click anywhere on it; the policy's button is the way in for a keyboard.
    <tr className={selected ? 'selected' : undefined} onClick={onSelect}>
      <th scope="row" className="policy-cell">
        <button type="button" className="row-open" aria-haspopup="dialog" aria-expanded={selected} onClick={(e) => { e.stopPropagation(); onSelect(); }}>
          {r.label}
          <span className="chevron" aria-hidden="true">›</span>
        </button>
        {g.runs > 1 && <span className="muted" title="The newest run of the group is shown"> · {g.runs} runs</span>}
        {' '}
        {g.regression?.flagged && (
          <span className="tag bad" title="Worse than this policy's version before it on the same cells, seeds, enemy and game data: the whole 95% interval of the difference is below zero">
            Regression
          </span>
        )}
      </th>
      {show('Rating') && <RatingCell row={r} />}
      {show('Win rate') && (
        <td className="num" title={base(r.fights, r.cells)}>
          {pct(r.estimate)} <span className="muted">({pct(r.low)} to {pct(r.high)})</span>
        </td>
      )}
      {show('Cells') && <td className="num">{count(r.cells)}</td>}
      {show('Fights') && <td className="num">{count(r.fights)}</td>}
      {show('Coverage') && <td className="num">{pct(g.coverage, 0)}</td>}
      {show('Errors') && <td className="num">{g.error_rate === null ? <span className="muted" title="A count run keeps no single fights">n/a</span> : pct(g.error_rate)}</td>}
      {show('Rounds') && <td className="num">{fixed(g.mean_rounds)}</td>}
      {show('Survivors') && <td className="num">{fixed(g.mean_survivors, 2)}</td>}
      {show('Speed') && (
        <td className={`num${speed !== null && speed > 2 ? ' over' : ''}`} title={speed !== null && speed > 2 ? 'Over the 2× limit' : undefined}>
          {speed === null ? <span className="muted">–</span> : ratio(speed)}
        </td>
      )}
      {show('Game data') && <td className="muted" title={g.data_hash}>{g.content_version ?? shortHash(g.data_hash)}</td>}
    </tr>
  );
}

function OverviewStrip({ o, hrefTo }: { o: Overview; hrefTo: HrefTo }) {
  if (!o.best && !o.focus) return null;
  const range = (s: { low: number; high: number }) => `${pct(s.low, 0)} to ${pct(s.high, 0)}`;
  return (
    <section className="overview" aria-label="Summary of this board">
      {o.best && (
        <div className="stat">
          <span className="stat-label">Top of this board</span>
          <span className="stat-value">{o.best.label}</span>
          <span className="stat-sub">
            {o.best.by === 'rating' ? `Rating ${elo(o.best.rating)}, ` : ''}
            win rate {pct(o.best.estimate)} ({range(o.best)})
          </span>
        </div>
      )}
      {o.focus && (
        <div className="stat">
          <span className="stat-label">{o.focus.a.label} vs {o.focus.b.label}</span>
          <span className="stat-value">
            {pct(o.focus.a.estimate, 0)} <span className="muted">vs</span> {pct(o.focus.b.estimate, 0)}
          </span>
          <span className="stat-sub">
            <a href={hrefTo('compare', { a: o.focus.a.group_id, b: o.focus.b.group_id })}>Compare them fight by fight</a>
          </span>
        </div>
      )}
      {o.speed.timed > 0 && (
        <div className={`stat${o.speed.over > 0 ? ' stat-warn' : ''}`}>
          <span className="stat-label">Over the {o.speed.limit}× speed limit</span>
          <span className="stat-value">
            {o.speed.over} <span className="muted">of {o.speed.timed}</span>
          </span>
          <span className="stat-sub"><a href={hrefTo('speed')}>See win rate against speed</a></span>
        </div>
      )}
      {o.lastRun && (
        <div className={`stat${o.regressions > 0 ? ' stat-bad' : ''}`}>
          <span className="stat-label">Newest run</span>
          <span className="stat-value">{new Date(o.lastRun).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</span>
          <span className="stat-sub">{o.regressions > 0 ? `${o.regressions} regression${o.regressions === 1 ? '' : 's'} flagged` : 'No regressions flagged'}</span>
        </div>
      )}
    </section>
  );
}

export function LockMark() {
  return (
    <svg className="lock" viewBox="0 0 12 14" width="10" height="12" role="img" aria-label="fixed anchor">
      <path d="M3 6V4a3 3 0 0 1 6 0v2" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <rect x="1" y="6" width="10" height="8" rx="1.5" fill="currentColor" />
    </svg>
  );
}

function RatingCell({ row: r }: { row: LeaderRow }) {
  const p = r.rating;
  if (!p) return <td className="num muted" title="Not rated yet">–</td>;
  if (p.status === 'anchor') {
    return (
      <td className="num" title="An anchor: its rating is fixed and never fitted">
        <LockMark /> {elo(p.rating)}
      </td>
    );
  }
  if (p.rating === null) {
    return (
      <td className="num muted" title={statusText(p, MIN_ANCHOR_FIGHTS)}>
        {p.status === 'unanchored' ? 'unanchored' : 'too few fights'}
      </td>
    );
  }
  return (
    <td className="num" title={`${count(p.anchor_fights)} fights against the anchors`}>
      {elo(p.rating)} <span className="muted">({elo(p.low)} to {elo(p.high)})</span>
    </td>
  );
}
