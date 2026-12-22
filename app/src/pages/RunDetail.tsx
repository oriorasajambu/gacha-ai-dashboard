import { useEffect, useState } from 'react';
import type { RunIndex } from '../../../ingest/types.ts';
import { PlotFigure } from '../components/PlotFigure.tsx';
import { useElementWidth } from '../components/useWidth.ts';
import { Skeleton } from '../components/Skeleton.tsx';
import type { CellDetail } from '../data/duck.ts';
import { cellRateChart, heatChart, roundsChart, survivorsChart } from '../components/charts.ts';
import { medianRounds, outcomesPresent, roundBins, roundLimit, roundsBySurvivors, survivorCounts, type FightShape } from '../model/fights.ts';
import { policyName, type Catalog } from '../model/catalog.ts';
import { cellSetKey, type LeaderRow } from '../model/leaderboard.ts';
import { base, count, duration, fixed, pct, points, ratio, shortHash } from '../model/format.ts';

export function RunDetail({ row, index, catalog, onClose }: { row: LeaderRow; index: RunIndex; catalog: Catalog; onClose: () => void }) {
  const g = row.group;
  const entry = index.runs.find((r) => r.run_id === g.run_id);
  const [cells, setCells] = useState<CellDetail[] | null>(null);
  const [shapes, setShapes] = useState<FightShape[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ref, width] = useElementWidth<HTMLElement>();

  useEffect(() => {
    setCells(null);
    setShapes(null);
    setError(null);
    if (!entry) return;
    let live = true;
    // DuckDB-Wasm loads only when a row is opened, so the leaderboard itself never waits for it.
    import('../data/duck.ts')
      .then(async (duck) => {
        await duck.ensureTables(index);
        return Promise.all([duck.runCells(entry), duck.runFightShapes(entry)]);
      })
      .then(
      ([c, f]) => {
        if (!live) return;
        setCells(c);
        setShapes(f);
      },
      (e: unknown) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [entry, index]);

  const counts = g.rows === 'cells';
  return (
    <section className="detail" ref={ref}>
      <header>
        <h2>{row.label}</h2>
        <button type="button" onClick={onClose} aria-label={`Close ${row.label}`}>Close</button>
      </header>
      <dl className="facts">
        <dt>Win rate</dt>
        <dd>{pct(g.win_rate?.estimate)} ({pct(g.win_rate?.low)} to {pct(g.win_rate?.high)}), {base(g.fights, g.cells)}</dd>
        <dt>Against</dt>
        <dd>{policyName(catalog, g.enemy_policy.id)} {g.enemy_policy.version}</dd>
        <dt>Run</dt>
        <dd><code>{g.run_id}</code>{g.runs > 1 ? `, the newest of ${g.runs} runs in this group` : ''}, made {new Date(g.created_at).toLocaleString()}</dd>
        <dt>Game</dt>
        <dd>
          {entry?.game.commit ? <code>{entry.game.commit.slice(0, 12)}</code> : 'commit not recorded'}, content {g.content_version ?? 'unknown'}, data <code title={g.data_hash}>{shortHash(g.data_hash)}</code>
        </dd>
        {g.party_policy.artifact_hash && (
          <>
            <dt>Network</dt>
            <dd><code title={g.party_policy.artifact_hash}>{shortHash(g.party_policy.artifact_hash)}</code></dd>
          </>
        )}
        <dt>Time vs Axion</dt>
        <dd>
          {g.speed
            ? `${ratio(g.speed.ratio_per_fight)} per fight${g.speed.ratio_per_action != null ? `, ${ratio(g.speed.ratio_per_action)} per action` : ''} against ${g.speed.baseline ? `${policyName(catalog, g.speed.baseline.id)} ${g.speed.baseline.version}` : 'the rules'} on ${g.speed.machine}`
            : 'not timed'}
        </dd>
        {g.speed?.per_fight_ns != null && (
          <>
            <dt>Time per fight</dt>
            <dd>
              {duration(g.speed.per_fight_ns)}
              {g.speed.per_fight_low_ns != null && g.speed.per_fight_high_ns != null
                ? ` (95% range ${duration(g.speed.per_fight_low_ns, g.speed.per_fight_ns)}-${duration(g.speed.per_fight_high_ns, g.speed.per_fight_ns)}${g.speed.timed ? `, ${count(g.speed.timed.fights)} fights in ${count(g.speed.timed.parts)} timed parts` : ''})`
                : ', no range: timed as one total per cell'}
              {' '}on {g.speed.machine}
            </dd>
          </>
        )}
        <dt>Previous version</dt>
        <dd>
          {g.regression ? (
            <>
              {g.regression.flagged && <span className="tag bad">Regression</span>}
              {points(g.regression.difference.estimate)} ({points(g.regression.difference.low)} to {points(g.regression.difference.high)}),{' '}
              <a href={`#/compare?${new URLSearchParams({ set: cellSetKey(g), enemy: g.enemy_policy.id, a: g.group_id, b: g.regression.against })}`}>head-to-head</a>
            </>
          ) : (
            <span className="muted">{g.regression === undefined ? 'not checked yet' : 'none on this cell set, enemy and game data'}</span>
          )}
          {' · '}
          <a href={`#/history?${new URLSearchParams({ set: cellSetKey(g), enemy: g.enemy_policy.id, policy: g.party_policy.id })}`}>run history</a>
        </dd>
        {entry && (
          <>
            <dt>Command</dt>
            <dd><code>balance-cli {entry.command.join(' ')}</code></dd>
          </>
        )}
      </dl>

      {Object.keys(g.by_family).length > 1 && (
        <div className="table-scroll"><table className="board compact">
          <thead>
            <tr><th>Family</th><th>Win rate</th><th>Cells</th><th>Fights</th></tr>
          </thead>
          <tbody>
            {Object.entries(g.by_family).map(([family, s]) => (
              <tr key={family}>
                <td>{family}</td>
                <td className="num">{pct(s.estimate)} <span className="muted">({pct(s.low)} to {pct(s.high)})</span></td>
                <td className="num">{count(s.cells)}</td>
                <td className="num">{count(s.fights)}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}

      <h3>By cell</h3>
      {!entry && <p className="warning">This run is not in the run index, so its cells cannot be read.</p>}
      {error && <p className="error">The run's file could not be read: {error}</p>}
      {entry && !cells && !error && <Skeleton label="Reading the run's file…" rows={5} />}
      {cells && (
        <>
          <PlotFigure label="Success rate on each cell" deps={[cells, width]} make={() => cellRateChart(cells, width)} />
          {counts && (
            <p className="note">
              This run keeps counts per cell only (the hero AI mode writes no single fights), so how each fight ended, how
              long it lasted and the error rate are not known for it.
            </p>
          )}
          <div className="table-scroll"><table className="board compact">
            <thead>
              <tr>
                <th>Cell</th><th>Family</th><th>Fights</th><th>Successes</th>
                {!counts && (<><th>Won</th><th>All dead</th><th>Round limit</th><th>Errors</th></>)}
                <th>Rounds</th><th>Survivors</th>
              </tr>
            </thead>
            <tbody>
              {cells.map((c) => (
                <tr key={c.cell_id}>
                  <td>{c.cell_id}</td>
                  <td>{c.family}</td>
                  <td className="num">{count(c.fights)}</td>
                  <td className="num">{count(c.successes)} <span className="muted">({pct(c.successes / c.fights, 0)})</span></td>
                  {!counts && (
                    <>
                      <td className="num">{count(c.wins)}</td>
                      <td className="num">{count(c.dead)}</td>
                      <td className="num">{count(c.timeout)}</td>
                      <td className="num">{count(c.errors)}</td>
                    </>
                  )}
                  <td className="num">{fixed(c.mean_rounds)}</td>
                  <td className="num">{fixed(c.mean_survivors, 2)}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
        </>
      )}

      {cells && !counts && shapes && shapes.length > 0 && <FightShapes shapes={shapes} width={width} />}
    </section>
  );
}

/** How long the run's fights lasted and how many heroes were left, each split by how the fight ended. */
function FightShapes({ shapes, width }: { shapes: FightShape[]; width: number }) {
  const outcomes = outcomesPresent(shapes);
  const limit = roundLimit(shapes);
  const won = medianRounds(shapes, 'win');
  const lost = medianRounds(shapes, 'loss_dead');
  const bins = roundBins(shapes);
  const alive = survivorCounts(shapes);
  const heat = roundsBySurvivors(shapes);
  return (
    <>
      <h3>How long the fights lasted</h3>
      <p className="muted small">
        {won !== null ? `Half the wins took ${won} rounds or fewer` : 'No wins'}
        {lost !== null ? `; half the fights lost with every hero dead ended by round ${lost}` : ''}.
        {limit !== null ? ` Fights stopped at the round limit sit at ${limit}.` : ''}
      </p>
      <PlotFigure label="Fights by rounds lasted, stacked by how they ended" deps={[bins, width]} make={() => roundsChart(bins, outcomes, limit, width)} />
      {alive.length > 0 && (
        <>
          <h3>Heroes alive at the end</h3>
          <PlotFigure label="Fights by heroes alive at the end, stacked by how they ended" deps={[alive, width]} make={() => survivorsChart(alive, outcomes, width)} />
        </>
      )}
      {heat.length > 0 && (
        <>
          <h3>Rounds and heroes left</h3>
          <p className="muted small">
            Wins and round-limit losses by how long they lasted and how many heroes were left; the stronger the square, the more fights. Wins near the
            top left came fast with heroes to spare. Losses with every hero dead always leave none, so they are not shown.
          </p>
          <PlotFigure label="Fights by rounds lasted and heroes left, for wins and round-limit losses" deps={[heat, width]} make={() => heatChart(heat, width)} />
        </>
      )}
    </>
  );
}
