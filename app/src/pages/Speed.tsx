import { useMemo, useState } from 'react';
import { PlotFigure } from '../components/PlotFigure.tsx';
import { speedChart } from '../components/charts.ts';
import { useWidth } from '../components/useWidth.ts';
import type { Site } from '../data/site.ts';
import type { Catalog } from '../model/catalog.ts';
import { board, type Filters } from '../model/leaderboard.ts';
import { speedView, SPEED_LIMIT, type SpeedMetric } from '../model/speed.ts';

export function SpeedPage({ site, catalog, filters }: { site: Site; catalog: Catalog; filters: Filters }) {
  const [metric, setMetric] = useState<SpeedMetric>('fight');
  const width = useWidth();
  const rows = useMemo(() => board(site.summaries?.groups ?? [], catalog, filters, site.ratings).rows, [site, catalog, filters]);
  const view = useMemo(() => speedView(rows, metric), [rows, metric]);
  const over = view.points.filter((p) => p.overLimit);

  return (
    <>
      <div className="filters">
        <span>Time per</span>
        {(['fight', 'action'] as const).map((m) => (
          <label key={m} className="check">
            <input type="radio" name="metric" checked={metric === m} onChange={() => setMetric(m)} /> {m}
          </label>
        ))}
        <span className="muted">
          Speed is a ratio to Axion's rules timed on the same machine, never a raw time. The two measures are never on one axis.
        </span>
      </div>
      {view.points.length > 0 ? (
        <PlotFigure label="Win rate against speed" deps={[view.points, metric, width]} make={() => speedChart(view.points, metric, width)} />
      ) : (
        <p className="muted">No row on this board has a per-{metric} speed ratio.</p>
      )}
      {over.length > 0 && (
        <p className="warning">
          Over GachaGameKMP's {SPEED_LIMIT}× limit: {over.map((p) => p.label).join(', ')}.
        </p>
      )}
      {view.missing.length > 0 && (
        <p className="muted">
          {view.missing.length} of {rows.length} row{rows.length === 1 ? '' : 's'} on this board {view.missing.length === 1 ? 'has' : 'have'} no per-{metric} speed report and {view.missing.length === 1 ? 'is' : 'are'} left out: {view.missing.map((r) => r.label).join(', ')}.
        </p>
      )}
      {view.machines.length > 1 && <p className="muted">Measured on {view.machines.length} machines; each ratio is against the rules on its own machine.</p>}
    </>
  );
}
