import { useMemo, useState } from 'react';
import { PlotFigure } from '../components/PlotFigure.tsx';
import { speedChart } from '../components/charts.ts';
import { useWidth } from '../components/useWidth.ts';
import type { Site } from '../data/site.ts';
import type { Catalog } from '../model/catalog.ts';
import { board, type Filters } from '../model/leaderboard.ts';
import { engineView, type EngineView } from '../model/engines.ts';
import { count, duration, shortHash } from '../model/format.ts';
import { speedView, SPEED_LIMIT, type SpeedMetric } from '../model/speed.ts';

export function SpeedPage({ site, catalog, filters }: { site: Site; catalog: Catalog; filters: Filters }) {
  const [metric, setMetric] = useState<SpeedMetric>('fight');
  const width = useWidth();
  const rows = useMemo(() => board(site.summaries?.groups ?? [], catalog, filters, site.ratings).rows, [site, catalog, filters]);
  const view = useMemo(() => speedView(rows, metric), [rows, metric]);
  const over = view.points.filter((p) => p.overLimit);
  const engines = useMemo(() => engineView(site.engines, catalog), [site.engines, catalog]);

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
          Time vs Axion is each policy's time divided by Axion's rules timed in the same sweep on the same machine, never a raw time. The two measures are never on one axis.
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
      <EnginesSection view={engines} />
    </>
  );
}

function EnginesSection({ view }: { view: EngineView | null }) {
  if (!view) return null;
  const c = view.comparison;
  const build = (b: { version: string | null; commit: string }) => `${b.version ?? 'unversioned'} (${shortHash(b.commit)})`;
  const range = (t: { estimate_ns: number; low_ns: number | null; high_ns: number | null }) =>
    t.low_ns !== null && t.high_ns !== null ? ` (${duration(t.low_ns, t.estimate_ns)}-${duration(t.high_ns, t.estimate_ns)})` : '';
  return (
    <section aria-labelledby="engines-title">
      <h2 id="engines-title">Kotlin against Rust</h2>
      <p className="muted small">
        The same {c.cell_set.id} fights on both battle engines, one job at a time and taking turns, on one machine ({c.machine}) with {c.threads} thread{c.threads === 1 ? '' : 's'} each,
        on {c.created_at.slice(0, 10)}: Kotlin {build(c.engines.kotlin)} against Rust {build(c.engines.rust)}, game data {c.content_version ?? shortHash(c.data_hash)}. Times are per fight with
        their 95% range, from redrawing each cell's timed parts.{view.older > 0 ? ` ${view.older} older comparison${view.older === 1 ? ' is' : 's are'} kept in the data.` : ''}
      </p>
      {view.mismatched > 0 && (
        <p className="warning">{count(view.mismatched)} fights ended differently on the two engines, so they did not fight exactly the same fights.</p>
      )}
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Policy</th>
              <th scope="col">Enemy</th>
              <th scope="col" className="num">Kotlin</th>
              <th scope="col" className="num">Rust</th>
              <th scope="col" title="Kotlin's time over Rust's, or the other way round, with its 95% range from redrawing each cell's pairs of timed parts">Rust against Kotlin</th>
            </tr>
          </thead>
          <tbody>
            {view.rows.map((r) => (
              <tr key={`${r.label}/${r.enemy}`}>
                <th scope="row">{r.label}</th>
                <td>{r.enemy}</td>
                <td className="num" title={`${count(r.fights)} fights`}>{duration(r.kotlin.estimate_ns)}<span className="muted">{range(r.kotlin)}</span></td>
                <td className="num" title={`${count(r.fights)} fights`}>{duration(r.rust.estimate_ns)}<span className="muted">{range(r.rust)}</span></td>
                <td className={r.faster === false ? 'over' : undefined}>
                  {r.verdict} <span className="muted">({r.range})</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
