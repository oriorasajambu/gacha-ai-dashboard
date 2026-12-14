import { useMemo } from 'react';
import type { GroupSummary } from '../../../stats/summary.ts';
import { PlotFigure } from '../components/PlotFigure.tsx';
import { historyChart } from '../components/charts.ts';
import { useWidth } from '../components/useWidth.ts';
import type { Site } from '../data/site.ts';
import type { Catalog } from '../model/catalog.ts';
import { base, pct, points, pValue, shortHash } from '../model/format.ts';
import { historyPolicies, historyView } from '../model/history.ts';
import type { Filters } from '../model/leaderboard.ts';

export function HistoryPage({ site, catalog, filters, policy: wantPolicy, onPolicy, compareHref }: {
  site: Site;
  catalog: Catalog;
  filters: Filters;
  policy: string | null;
  onPolicy: (policy: string) => void;
  /** The head-to-head of a group against the one it was checked against, on that group's own cell set. */
  compareHref: (g: GroupSummary, against: string) => string;
}) {
  const width = useWidth();
  const groups = useMemo(() => site.summaries?.groups ?? [], [site]);
  // History spans every version of the cell set, so a change of version shows as a marker, not a gap.
  const cellSetId = filters.cellSet.split('@')[0] ?? '';
  const policies = useMemo(() => historyPolicies(groups, cellSetId, filters.enemy, catalog), [groups, cellSetId, filters.enemy, catalog]);
  const policy = policies.some((p) => p.id === wantPolicy) ? wantPolicy! : (policies[0]?.id ?? '');
  const view = useMemo(() => historyView(groups, policy, cellSetId, filters.enemy), [groups, policy, cellSetId, filters.enemy]);

  if (policies.length === 0) return <p className="muted">No party policy has runs on this cell set against this enemy.</p>;
  return (
    <>
      <div className="pickers">
        <label>
          Policy
          <select value={policy} onChange={(e) => onPolicy(e.target.value)}>
            {policies.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.groups})</option>)}
          </select>
        </label>
      </div>
      {view.regressions > 0 && (
        <p className="warning">
          {view.regressions} run group{view.regressions === 1 ? ' is' : 's are'} flagged: the whole 95% interval of the difference from the version before is below zero.
        </p>
      )}
      {view.markers.length > 0 && (
        <p className="note">Dashed lines mark a change in the game data, the cell set's version or the enemy's version. A jump across one may come from that change, so no regression is looked for across it.</p>
      )}
      <PlotFigure label="Win rate of each run group over time, with its 95% interval" deps={[view, width]} make={() => historyChart(view.points, view.markers, width)} />
      <table className="board compact">
        <thead>
          <tr>
            <th>Run date</th><th>Version</th><th className="num">Win rate</th><th>Game data</th><th>Enemy</th><th>Against the version before</th>
          </tr>
        </thead>
        <tbody>
          {[...view.points].reverse().map((p) => {
            const g = p.group;
            const r = g.regression;
            return (
              <tr key={g.group_id}>
                <td>{p.date.toLocaleString()}</td>
                <td><code>{g.party_policy.version}</code></td>
                <td className="num" title={base(g.fights, g.cells)}>{pct(p.estimate)} <span className="muted">({pct(p.low)} to {pct(p.high)})</span></td>
                <td title={g.data_hash}>{g.content_version ?? shortHash(g.data_hash)}</td>
                <td>{g.enemy_policy.version}</td>
                <td>
                  {r ? (
                    <a href={compareHref(g, r.against)}>
                      {r.flagged && <span className="tag bad">Regression</span>}
                      {points(r.difference.estimate)} ({points(r.difference.low)} to {points(r.difference.high)}), {pValue(r.p_value)}
                    </a>
                  ) : (
                    <span className="muted">{g.regression === undefined ? 'not checked yet' : 'first of its line'}</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}
