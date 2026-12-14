import { useMemo } from 'react';
import { MIN_ANCHOR_FIGHTS } from '../../../stats/ratings.ts';
import { PlotFigure } from '../components/PlotFigure.tsx';
import { ratingChart } from '../components/charts.ts';
import { useWidth } from '../components/useWidth.ts';
import type { Site } from '../data/site.ts';
import type { Catalog } from '../model/catalog.ts';
import { count, shortHash } from '../model/format.ts';
import type { Filters } from '../model/leaderboard.ts';
import { boardAnchors, elo, ratingsView } from '../model/ratings.ts';
import { LockMark } from './Leaderboard.tsx';

// One fit per cell set version and game data: the enemy picker does not narrow it, because every
// enemy a party fought, and every self-play fight, goes into the same fit.
export function RatingsPage({ site, catalog, filters, scope: wantScope, onScope }: {
  site: Site;
  catalog: Catalog;
  filters: Filters;
  scope: string | null;
  onScope: (scope: string) => void;
}) {
  const width = useWidth();
  const view = useMemo(() => ratingsView(site.ratings, filters.cellSet, wantScope, catalog), [site.ratings, filters.cellSet, wantScope, catalog]);
  const anchors = boardAnchors(catalog, filters.cellSet.split('@')[0] ?? '');
  const s = view.scope;

  if (!site.ratings) return <p className="muted">No ratings are stored yet. They are fitted when a sweep is ingested.</p>;
  if (!s) return <p className="muted">This cell set has no ratings yet.</p>;
  const rated = view.rows.filter((r) => r.rating !== null);

  return (
    <>
      <div className="pickers">
        <label>
          Game data
          <select value={s.key} onChange={(e) => onScope(e.target.value)}>
            {view.scopes.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
          </select>
        </label>
      </div>
      <p className="note">
        Bradley-Terry ratings on the Elo scale with a difficulty term per cell, fitted on {count(s.fights)} fights over {count(s.cells)} cells
        from {count(s.groups)} run groups, against every enemy policy. A win counts 1, a loss at the round limit half, any other loss 0.
        Ranges are 95%, from {count(s.refits)} refits. A policy needs {count(s.min_anchor_fights)} fights against the anchors before its rating
        shows.
      </p>
      {anchors.some((a) => !a.fixed) && (
        <p className="warning">
          {anchors.filter((a) => !a.fixed).map((a) => a.label).join(' and ')} {anchors.filter((a) => !a.fixed).length === 1 ? 'is' : 'are'} not
          calibrated yet, so {anchors.filter((a) => !a.fixed).length === 1 ? 'it is' : 'they are'} fitted like any other policy until{' '}
          <code>npm run calibrate</code> freezes {anchors.filter((a) => !a.fixed).length === 1 ? 'it' : 'them'}.
        </p>
      )}
      {s.anchors.length === 0 && <p className="warning">No fixed anchor applies to this cell set, so every policy is unanchored.</p>}
      {rated.length > 0 && (
        <PlotFigure label="Rating of each policy with its 95% range; anchors are squares" deps={[view, width]} make={() => ratingChart(rated, width)} />
      )}
      <div className="table-scroll"><table className="board">
        <thead>
          <tr>
            <th>Policy</th>
            <th className="num">Rating</th>
            <th className="num">95% range</th>
            <th className="num" title="Fights against fixed anchors">Anchor fights</th>
            <th className="num">All fights</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {view.rows.map((r) => (
            <tr key={r.player}>
              <td>{r.status === 'anchor' && <><LockMark />{' '}</>}{r.label}</td>
              <td className="num">{elo(r.rating)}</td>
              <td className="num muted">{r.status === 'anchor' ? 'fixed' : r.low === null ? '–' : `${elo(r.low)} to ${elo(r.high)}`}</td>
              <td className="num">{r.status === 'anchor' ? '–' : count(r.anchor_fights)}</td>
              <td className="num">{count(r.fights)}</td>
              <td className={r.rating === null ? 'muted' : undefined}>{r.status === 'rated' ? 'Rated' : r.note}</td>
            </tr>
          ))}
        </tbody>
      </table></div>
      <p className="muted small">Fitted {new Date(s.as_of).toLocaleString()} on game data {shortHash(s.data_hash)}. Unanchored means no chain of fights ties the policy to an anchor; it stays unrated however many fights it has. The threshold is {count(MIN_ANCHOR_FIGHTS)}.</p>
    </>
  );
}
