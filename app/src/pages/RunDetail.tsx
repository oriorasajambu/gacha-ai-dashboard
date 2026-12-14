import * as Plot from '@observablehq/plot';
import { useEffect, useState } from 'react';
import type { RunIndex } from '../../../ingest/types.ts';
import { PlotFigure } from '../components/PlotFigure.tsx';
import { useElementWidth } from '../components/useWidth.ts';
import { Skeleton } from '../components/Skeleton.tsx';
import type { CellDetail } from '../data/duck.ts';
import { policyName, type Catalog } from '../model/catalog.ts';
import { cellSetKey, type LeaderRow } from '../model/leaderboard.ts';
import { base, count, fixed, pct, points, ratio, shortHash } from '../model/format.ts';

export function RunDetail({ row, index, catalog, onClose }: { row: LeaderRow; index: RunIndex; catalog: Catalog; onClose: () => void }) {
  const g = row.group;
  const entry = index.runs.find((r) => r.run_id === g.run_id);
  const [cells, setCells] = useState<CellDetail[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ref, width] = useElementWidth<HTMLElement>();

  useEffect(() => {
    setCells(null);
    setError(null);
    if (!entry) return;
    let live = true;
    // DuckDB-Wasm loads only when a row is opened, so the leaderboard itself never waits for it.
    import('../data/duck.ts')
      .then(async (duck) => {
        await duck.ensureTables(index);
        return duck.runCells(entry);
      })
      .then(
      (c) => live && setCells(c),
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
        <dt>Speed</dt>
        <dd>
          {g.speed
            ? `${ratio(g.speed.ratio_per_fight)} per fight${g.speed.ratio_per_action != null ? `, ${ratio(g.speed.ratio_per_action)} per action` : ''} against ${g.speed.baseline ? `${policyName(catalog, g.speed.baseline.id)} ${g.speed.baseline.version}` : 'the rules'} on ${g.speed.machine}`
            : 'not timed'}
        </dd>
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
          <PlotFigure
            label="Success rate of each cell"
            deps={[cells, width]}
            make={() =>
              Plot.plot({
                width,
                height: 220,
                x: { label: null, tickRotate: -40, tickFormat: () => '' },
                y: { domain: [0, 1], label: 'Success rate', tickFormat: (d: number) => `${Math.round(d * 100)}%`, grid: true },
                marks: [
                  Plot.dot(cells, {
                    x: 'cell_id', y: (c: CellDetail) => c.successes / c.fights, fill: 'family', r: 3, tip: true,
                    title: (c: CellDetail) => `${c.cell_id} (${c.family})\n${c.successes} of ${c.fights}`,
                  }),
                ],
              })
            }
          />
          {counts && (
            <p className="note">
              This run keeps counts per cell only (the hero AI mode writes no single fights), so how each fight ended,
              and the error rate, are not known for it.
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
    </section>
  );
}
