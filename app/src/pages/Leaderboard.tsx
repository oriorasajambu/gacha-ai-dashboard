import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { Drawer } from '../components/Drawer.tsx';
import { isCoreColumn } from '../model/labels.ts';
import { overview, type Overview } from '../model/overview.ts';
import type { Tuning } from '../../../ingest/registry.ts';
import { PlotFigure } from '../components/PlotFigure.tsx';
import { cellMapChart, cellMapWidth, cellSpreadChart, damageChart, difficultyChart, enemyShiftChart, fightTotalsChart, outcomeChart, stillGoingChart, winRateChart } from '../components/charts.ts';
import { cellMap, cellSpread, difficultyCurve, fightTotals, outcomeView, separatingCells } from '../model/cells.ts';
import { damageBoxes, halfOver, OUTCOME_NAMES, roundLimit, stillGoing, type DamageStats, type FightShape } from '../model/fights.ts';
import { Skeleton } from '../components/Skeleton.tsx';
import type { IndexEntry, RunIndex } from '../../../ingest/types.ts';
import { enemyShift } from '../model/enemies.ts';
import { useWidth } from '../components/useWidth.ts';
import { withIndexTimes } from '../model/speed.ts';
import { RunDetail } from './RunDetail.tsx';
import type { Site } from '../data/site.ts';
import { TUNING_LABELS, type Catalog } from '../model/catalog.ts';
import { board, type Filters, type LeaderRow, type SortKey } from '../model/leaderboard.ts';
import { base, count, duration, fixed, pct, ratio, shortHash } from '../model/format.ts';
import { boardAnchors, elo, statusText } from '../model/ratings.ts';
import { MIN_ANCHOR_FIGHTS } from '../../../stats/ratings.ts';
import type { GroupSummary } from '../../../stats/summary.ts';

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
  { key: 'speed', label: 'Time vs Axion', title: 'Time per fight divided by Axion’s, timed in the same sweep on the same machine. 2× takes twice as long as Axion; higher is slower' },
  { key: 'time', label: 'Time per fight', title: 'Time to fight one fight, with its 95% range. Shown only for rows timed on the same machine as the newest sweep, so every time compares with every other' },
  { key: null, label: 'Game data' },
];

/** The board's charts: one shows at a time, so the page stays short on a phone. */
export type BoardChart = 'win' | 'cells' | 'spread' | 'curve' | 'outcomes' | 'totals' | 'length' | 'damage' | 'enemies';
export const BOARD_CHARTS: { key: BoardChart; label: string }[] = [
  { key: 'win', label: 'Win rate' },
  { key: 'cells', label: 'By cell' },
  { key: 'spread', label: 'Cell spread' },
  { key: 'curve', label: 'Difficulty' },
  { key: 'outcomes', label: 'How fights end' },
  { key: 'totals', label: 'Fight totals' },
  { key: 'length', label: 'Fight length' },
  { key: 'damage', label: 'Damage' },
  { key: 'enemies', label: 'Each enemy' },
];

/** Reads what a chart needs from single fights of one run; the page passes DuckDB's, a test its own. */
export interface FightLoader {
  shapes: (entry: IndexEntry) => Promise<FightShape[]>;
  damage: (entry: IndexEntry) => Promise<DamageStats[]>;
}
// DuckDB-Wasm loads only when one of these charts is picked, so the board itself never waits for it.
const duckLoader: FightLoader = {
  shapes: async (entry) => (await import('../data/duck.ts')).runFightShapes(entry),
  damage: async (entry) => (await import('../data/duck.ts')).runDamage(entry),
};

type PerRun<T> = { got: { label: string; value: T }[]; countRuns: string[] };

/** Reads one thing from every fight run on the board, in the board's order; count runs are listed apart. */
function usePerRun<T>(rows: readonly LeaderRow[], index: RunIndex | null | undefined, read: ((entry: IndexEntry) => Promise<T>) | null): { data: PerRun<T> | null; error: string | null } {
  const [data, setData] = useState<PerRun<T> | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setData(null);
    setError(null);
    if (!index || !read) return;
    let live = true;
    const fought = rows.filter((r) => r.group.rows === 'fights');
    const countRuns = rows.filter((r) => r.group.rows !== 'fights').map((r) => r.label);
    Promise.all(
      fought.flatMap((r) => {
        const entry = index.runs.find((e) => e.run_id === r.group.run_id);
        return entry ? [read(entry).then((value) => ({ label: r.label, value }))] : [];
      }),
    ).then(
      (got) => live && setData({ got, countRuns }),
      (e: unknown) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [rows, index, read]);
  return { data, error };
}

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

export function LeaderboardPage({ site, catalog, filters, setFilters, hrefTo = plainHref, chart: startChart = 'win', loader = duckLoader }: { site: Site; catalog: Catalog; filters: Filters; setFilters: Dispatch<SetStateAction<Filters>>; hrefTo?: HrefTo; chart?: BoardChart; loader?: FightLoader }) {
  const [split, setSplit] = useState(false);
  const [chart, setChart] = useState<BoardChart>(startChart);
  const [allColumns, setAllColumns] = useState(readAllColumns);
  const [selected, setSelected] = useState<string | null>(null);
  const width = useWidth();
  const groups = useMemo(() => withIndexTimes(site.summaries?.groups ?? [], site.index), [site.summaries, site.index]);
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
          <div className="segmented chart-pick" role="group" aria-label="Chart">
            <span className="segmented-label" aria-hidden="true">Chart</span>
            {BOARD_CHARTS.map((c) => (
              <button key={c.key} type="button" aria-pressed={chart === c.key} className={chart === c.key ? 'on' : undefined} onClick={() => setChart(c.key)}>
                {c.label}
              </button>
            ))}
          </div>
          {chart === 'win' && (
            <PlotFigure label="Win rate of each policy with its 95% interval" deps={[view.rows, split && filters.family === 'all', width]} make={() => winRateChart(view.rows, split && filters.family === 'all', width)} />
          )}
          {chart === 'cells' && <CellMapView rows={view.rows} family={filters.family} width={width} />}
          {chart === 'spread' && <SpreadView rows={view.rows} width={width} />}
          {chart === 'curve' && <CurveView rows={view.rows} width={width} />}
          {chart === 'outcomes' && <OutcomesView rows={view.rows} width={width} />}
          {chart === 'totals' && <TotalsView rows={view.rows} width={width} />}
          {chart === 'length' && <LengthView rows={view.rows} index={site.index} load={loader.shapes} width={width} />}
          {chart === 'damage' && <DamageView rows={view.rows} index={site.index} load={loader.damage} width={width} />}
          {chart === 'enemies' && <EnemyShiftView groups={groups} catalog={catalog} filters={filters} width={width} />}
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

function CellMapView({ rows, family, width }: { rows: LeaderRow[]; family: string; width: number }) {
  const map = useMemo(() => cellMap(rows), [rows]);
  if (map.tiles.length === 0) {
    return <p className="muted">These rows were summarized before per-cell scores were kept, so there is no cell map yet. Run npm run summarize on the data to add them.</p>;
  }
  const top = separatingCells(map);
  return (
    <>
      <p className="muted small">
        Each square is one policy's success rate on one cell; the stronger the colour, the higher the rate.
        {top.length > 0 && <> The cells that tell these policies apart most: {top.map((c) => `${c.cell_id} (${Math.round(c.spread * 100)} points from best to worst)`).join(', ')}.</>}
      </p>
      <div className="table-scroll" role="region" tabIndex={0} aria-label="Cell map, scrolls sideways">
        <PlotFigure label="Success rate of each policy on each cell" deps={[map, width]} make={() => cellMapChart(map, width)} />
      </div>
      {cellMapWidth(map, width) > width && <p className="muted small">Scroll the map sideways to see every cell.</p>}
      {family !== 'all' && <p className="note">The map shows every cell; the Cells filter above does not apply to it.</p>}
      {map.missing.length > 0 && <p className="muted">Not on the map, since their summaries have no per-cell scores yet: {map.missing.join(', ')}.</p>}
    </>
  );
}

function OutcomesView({ rows, width }: { rows: LeaderRow[]; width: number }) {
  const view = useMemo(() => outcomeView(rows), [rows]);
  const order = [...new Set(view.points.map((p) => p.label))];
  return (
    <>
      {order.length > 0 ? (
        <>
          <p className="muted small">
            For each policy, how its fights ended: a success, a loss when the round limit ran out, or a loss with every hero dead. Each is the mean over
            cells, like the win rate.
          </p>
          <PlotFigure label="Share of fights by how they ended, each with its 95% interval" deps={[view.points, width]} make={() => outcomeChart(view.points, order, width)} />
        </>
      ) : (
        <p className="muted">No row on this board keeps single fights, so how they ended is not known.</p>
      )}
      {view.noInterval.length > 0 && (
        <p className="note">
          The two kinds of loss show without an interval for {view.noInterval.join(', ')}: their summaries were written before these intervals were
          stored. Run npm run summarize on the data to add them.
        </p>
      )}
      {view.withErrors.length > 0 && <p className="note">Fights that ended in an error count as neither kind of loss: {view.withErrors.join(', ')} had some.</p>}
      {view.countRuns.length > 0 && (
        <p className="muted">Left out, since they keep only per-cell counts (the hero AI mode) and no outcomes: {view.countRuns.join(', ')}.</p>
      )}
    </>
  );
}

function TotalsView({ rows, width }: { rows: LeaderRow[]; width: number }) {
  const view = useMemo(() => fightTotals(rows), [rows]);
  const order = [...new Set(view.bars.map((b) => b.label))];
  return (
    <>
      {order.length > 0 ? (
        <>
          <p className="muted small">
            Every fight each policy ran, counted by how it ended. A count, not a rate: a longer bar means more fights were run, and the win rate above
            stays the fair comparison.
          </p>
          <PlotFigure label="Fights of each policy by how they ended" deps={[view, width]} make={() => fightTotalsChart(view, order, width)} />
        </>
      ) : (
        <p className="muted">No row on this board has per-cell scores yet, so there is nothing to count. Run npm run summarize on the data to add them.</p>
      )}
      {view.countRuns.length > 0 && <p className="note">These keep only per-cell counts (the hero AI mode), so their losses are not split by how they ended: {view.countRuns.join(', ')}.</p>}
      {order.length > 0 && view.missing.length > 0 && <p className="muted">Left out, since their summaries have no per-cell scores yet: {view.missing.join(', ')}.</p>}
    </>
  );
}

const loading = (what: string) => <Skeleton label={`Reading every run's ${what}… The first time also loads the query engine, so it takes a little longer.`} rows={3} />;
const noIndex = <p className="muted">The run index did not load, so the single fights cannot be read.</p>;

function LengthView({ rows, index, load, width }: { rows: LeaderRow[]; index: RunIndex | null | undefined; load: FightLoader['shapes']; width: number }) {
  const { data, error } = usePerRun(rows, index, load);
  const lines = useMemo(() => {
    if (!data) return null;
    const runs = data.got.filter((g) => g.value.length > 0);
    const limits = runs.map((g) => roundLimit(g.value)).filter((l): l is number => l !== null);
    return {
      points: runs.flatMap((g) => stillGoing(g.label, g.value)),
      order: runs.map((g) => g.label),
      limit: limits.length ? Math.max(...limits) : null,
    };
  }, [data]);
  if (!index) return noIndex;
  if (error) return <p className="error">The fights could not be read: {error}</p>;
  if (!data || !lines) return loading('fights');
  const halves = lines.order.map((label) => [label, halfOver(lines.points.filter((p) => p.label === label))] as const);
  return (
    <>
      {lines.order.length > 0 ? (
        <>
          <p className="muted small">
            The share of each policy's fights still going after each round: its own line strong, the others faint behind it. A line that falls early
            ends fights fast, won or lost; one that stays high and drops at the dashed round limit is running out the clock.
          </p>
          <PlotFigure label="Share of each policy's fights still going after each round" deps={[lines, width]} make={() => stillGoingChart(lines.points, lines.order, lines.limit, width)} />
          <p className="muted small">Half the fights were over by round: {halves.map(([l, h]) => `${l} ${h ?? 'never'}`).join(', ')}.</p>
        </>
      ) : (
        <p className="muted">No row on this board keeps single fights, so how long they lasted is not known.</p>
      )}
      {data.countRuns.length > 0 && <p className="muted">Left out, since they keep only per-cell counts (the hero AI mode): {data.countRuns.join(', ')}.</p>}
    </>
  );
}

const DAMAGE_OUTCOMES = [OUTCOME_NAMES.win, OUTCOME_NAMES.loss_timeout, OUTCOME_NAMES.loss_dead];

function DamageView({ rows, index, load, width }: { rows: LeaderRow[]; index: RunIndex | null | undefined; load: FightLoader['damage']; width: number }) {
  const { data, error } = usePerRun(rows, index, load);
  const view = useMemo(() => {
    if (!data) return null;
    const boxes = data.got.flatMap((g) => damageBoxes(g.label, g.value));
    const present = new Set(boxes.map((b) => b.outcome));
    return { boxes, order: [...new Set(boxes.map((b) => b.label))], outcomes: DAMAGE_OUTCOMES.filter((o) => present.has(o)) };
  }, [data]);
  if (!index) return noIndex;
  if (error) return <p className="error">The fights could not be read: {error}</p>;
  if (!data || !view) return loading('damage');
  return (
    <>
      {view.order.length > 0 ? (
        <>
          <p className="muted small">
            Damage each policy dealt in one fight, split by how the fight ended: the thin line runs from the lowest to the highest, the thick bar holds the
            middle half and the hollow dot is the median. Cells differ in how much damage they allow, so this pools every cell.
          </p>
          <PlotFigure label="Damage dealt per fight for each policy, by how the fight ended" deps={[view, width]} make={() => damageChart(view.boxes, view.order, view.outcomes, width)} />
        </>
      ) : (
        <p className="muted">No row on this board recorded damage for single fights, so there is nothing to show.</p>
      )}
      {data.countRuns.length > 0 && <p className="muted">Left out, since they keep only per-cell counts (the hero AI mode): {data.countRuns.join(', ')}.</p>}
    </>
  );
}

function SpreadView({ rows, width }: { rows: LeaderRow[]; width: number }) {
  const map = useMemo(() => cellMap(rows), [rows]);
  const spreads = useMemo(() => cellSpread(map), [map]);
  if (spreads.length === 0) {
    return <p className="muted">These rows were summarized before per-cell scores were kept, so there is no spread yet. Run npm run summarize on the data to add them.</p>;
  }
  const widest = [...spreads].sort((a, b) => b.q3 - b.q1 - (a.q3 - a.q1))[0]!;
  return (
    <>
      <p className="muted small">
        Each policy's success rate on every cell. The line runs from its worst cell to its best, the box holds the middle half of its cells, the tick
        is the median cell and the ring is the mean over cells, which is the win rate. The widest middle half is {widest.label}'s, from {pct(widest.q1, 0)} to {pct(widest.q3, 0)}.
      </p>
      <PlotFigure label="Spread of each policy's success rate across cells" deps={[spreads, map, width]} make={() => cellSpreadChart(spreads, map, width)} />
      {map.missing.length > 0 && <p className="muted">Left out, since their summaries have no per-cell scores yet: {map.missing.join(', ')}.</p>}
    </>
  );
}

function CurveView({ rows, width }: { rows: LeaderRow[]; width: number }) {
  const map = useMemo(() => cellMap(rows), [rows]);
  const points = useMemo(() => difficultyCurve(map), [map]);
  if (points.length === 0) {
    return <p className="muted">These rows were summarized before per-cell scores were kept, so there is no difficulty curve yet. Run npm run summarize on the data to add them.</p>;
  }
  return (
    <>
      <p className="muted small">
        Each policy's success rate on every cell, with cells ranked from easiest to hardest by their mean over the policies shown. Its own line is
        strong and the others faint behind it, so a line that falls away from the pack shows where that policy breaks down. Point at a dot for its cell.
      </p>
      <PlotFigure label="Success rate of each policy on cells ranked easiest to hardest" deps={[points, map, width]} make={() => difficultyChart(points, map.rows, map.columns.length, width)} />
      {map.missing.length > 0 && <p className="muted">Left out, since their summaries have no per-cell scores yet: {map.missing.join(', ')}.</p>}
    </>
  );
}

function EnemyShiftView({ groups, catalog, filters, width }: { groups: readonly GroupSummary[]; catalog: Catalog; filters: Filters; width: number }) {
  const view = useMemo(() => enemyShift(groups, catalog, filters), [groups, catalog, filters]);
  if (view.enemies.length < 2) {
    return <p className="muted">Only one enemy has fought on this cell set, so there is nothing to set beside it.</p>;
  }
  return (
    <>
      <p className="muted small">
        Each policy against every enemy on this cell set, whichever enemy the bar above shows. The enemies are different opponents, so this shows how
        much a policy's win rate moves, not which policy is better; head-to-head pairs fights against one enemy.
      </p>
      <PlotFigure label="Win rate of each policy against each enemy, with its 95% interval" deps={[view, width]} make={() => enemyShiftChart(view, width)} />
      {view.single.length > 0 && <p className="muted">Faced only one of the enemies: {view.single.join(', ')}.</p>}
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
      {show('Time vs Axion') && (
        <td className={`num${speed !== null && speed > 2 ? ' over' : ''}`} title={speed !== null && speed > 2 ? 'Over the 2× limit' : undefined}>
          {speed === null ? <span className="muted">–</span> : ratio(speed)}
        </td>
      )}
      {show('Time per fight') && <TimeCell speed={g.speed} shown={r.timeShown} />}
      {show('Game data') && <td className="muted" title={g.data_hash}>{g.content_version ?? shortHash(g.data_hash)}</td>}
    </tr>
  );
}

function TimeCell({ speed, shown }: { speed: GroupSummary['speed']; shown: boolean }) {
  const ns = speed?.per_fight_ns ?? null;
  if (ns === null) return <td className="num"><span className="muted" title="Not timed">–</span></td>;
  if (!shown) return <td className="num"><span className="muted" title="Timed on another machine than the newest sweep; pick this row's game data to see its time">–</span></td>;
  const low = speed!.per_fight_low_ns ?? null;
  const high = speed!.per_fight_high_ns ?? null;
  const t = speed!.timed;
  const note = low === null || high === null
    ? `Timed on machine ${speed!.machine} as one total per cell, so it has no range. A sweep from now on times each cell in parts.`
    : `95% range from redrawing each cell's timed parts: ${count(t?.fights)} fights on ${count(t?.cells)} cells in ${count(t?.parts)} parts, timed on machine ${speed!.machine}`;
  return (
    <td className="num" title={note}>
      {duration(ns)}{low !== null && high !== null && <> <span className="muted">({duration(low, ns)}-{duration(high, ns)})</span></>}
    </td>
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
