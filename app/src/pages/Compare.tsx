import { useEffect, useMemo, useState } from 'react';
import type { GroupSummary } from '../../../stats/summary.ts';
import { DISAGREE_GAP, pairSeed, type CellDifference, type Comparison, type PairedCell, type Pairing } from '../../../stats/paired.ts';
import { PlotFigure } from '../components/PlotFigure.tsx';
import { cellDifferenceChart, differenceChart, stillGoingPairChart } from '../components/charts.ts';
import { roundLimit, stillGoing, type FightShape } from '../model/fights.ts';
import { useWidth } from '../components/useWidth.ts';
import { Skeleton } from '../components/Skeleton.tsx';
import type { Site } from '../data/site.ts';
import type { CompareReply, CompareRequest } from '../compare/compare.worker.ts';
import { policyName, type Catalog } from '../model/catalog.ts';
import { eloDiff, ratingGap, type RatingGap } from '../model/ratings.ts';
import { comparability, countRunNote, defaultPair, pickOptions, verdictText } from '../model/compare.ts';
import { base, count, pct, points, pValue } from '../model/format.ts';
import type { Filters } from '../model/leaderboard.ts';

type Result = { comparison: Comparison | null; unpaired: Pairing['unpaired']; cells: CellDifference[]; shapes: [FightShape[], FightShape[]] };

/** Loads both groups' rows and pairs them in a worker; DuckDB-Wasm loads only when this page does. */
async function runComparison(site: Site, a: GroupSummary, b: GroupSummary): Promise<Result> {
  const entryOf = (g: GroupSummary) => {
    const e = site.index?.runs.find((r) => r.run_id === g.run_id);
    if (!e) throw new Error(`run ${g.run_id} is not in the run index`);
    return e;
  };
  const duck = await import('../data/duck.ts');
  const [sa, sb, fa, fb] = await Promise.all([
    duck.runSide(entryOf(a)), duck.runSide(entryOf(b)), duck.runFightShapes(entryOf(a)), duck.runFightShapes(entryOf(b)),
  ]);
  const worker = new Worker(new URL('../compare/compare.worker.ts', import.meta.url), { type: 'module' });
  try {
    return await new Promise<Result>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<CompareReply>) => (e.data.ok ? resolve({ ...e.data, shapes: [fa, fb] }) : reject(new Error(e.data.error)));
      worker.onerror = (e) => reject(new Error(e.message || 'the comparison worker failed'));
      worker.postMessage({ a: sa, b: sb, seed: pairSeed(a.group_id, b.group_id) } satisfies CompareRequest);
    });
  } finally {
    worker.terminate();
  }
}

export function ComparePage({ site, catalog, filters, a: wantA, b: wantB, onPick }: {
  site: Site;
  catalog: Catalog;
  filters: Filters;
  a: string | null;
  b: string | null;
  onPick: (a: string, b: string) => void;
}) {
  const groups = useMemo(() => site.summaries?.groups ?? [], [site]);
  const options = useMemo(() => pickOptions(groups, filters.cellSet, filters.enemy, catalog), [groups, filters.cellSet, filters.enemy, catalog]);
  const fallback = defaultPair(groups, options);
  const aId = wantA ?? fallback?.[0] ?? null;
  const bId = wantB ?? fallback?.[1] ?? null;
  const ga = groups.find((g) => g.group_id === aId) ?? null;
  const gb = groups.find((g) => g.group_id === bId) ?? null;
  // A pair opened from run history may sit outside the board the top bar shows; it stays pickable.
  const listed = [...options];
  for (const g of [ga, gb]) {
    if (g && !listed.some((o) => o.group_id === g.group_id)) listed.push({ group_id: g.group_id, label: `${policyName(catalog, g.party_policy.id)} ${g.party_policy.version} (other board)` });
  }
  const labelOf = (g: GroupSummary) => listed.find((o) => o.group_id === g.group_id)?.label ?? g.group_id;

  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const check = ga && gb ? comparability(ga, gb, catalog) : null;
  const blocked = !check || check.blocks.length > 0;

  useEffect(() => {
    setResult(null);
    setError(null);
    if (!ga || !gb || blocked) return;
    let live = true;
    runComparison(site, ga, gb).then(
      (r) => live && setResult(r),
      (e: unknown) => live && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [site, ga, gb, blocked]);

  if (groups.length === 0) return <p className="muted">No runs are stored yet.</p>;
  if (listed.length < 2) return <p className="muted">Head-to-head needs two run groups on this cell set and enemy policy, and there is only {listed.length}.</p>;

  return (
    <>
      <div className="pickers">
        <label>
          A
          <select value={aId ?? ''} onChange={(e) => onPick(e.target.value, bId ?? '')}>
            {listed.map((o) => <option key={o.group_id} value={o.group_id}>{o.label}</option>)}
          </select>
        </label>
        <button type="button" className="link" onClick={() => aId && bId && onPick(bId, aId)} aria-label="Swap A and B">Swap</button>
        <label>
          B
          <select value={bId ?? ''} onChange={(e) => onPick(aId ?? '', e.target.value)}>
            {listed.map((o) => <option key={o.group_id} value={o.group_id}>{o.label}</option>)}
          </select>
        </label>
      </div>

      {check?.blocks.map((m) => <p key={m} className="error">{m}</p>)}
      {check?.warnings.map((m) => <p key={m} className="warning">{m}</p>)}
      {check && check.matches.length > 0 && <p className="matches">Both share the {check.matches.join(', ')}.</p>}

      {!blocked && ga && gb && (
        <>
          {error && <p className="error">The comparison failed: {error}</p>}
          {!result && !error && <Skeleton label="Pairing the fights… The first comparison also loads the query engine, so it takes a little longer." rows={3} />}
          {result && !result.comparison && <p className="warning">The two groups share no cell, so there is nothing to pair.</p>}
          {result?.comparison && <ComparisonView c={result.comparison} unpaired={result.unpaired} cells={result.cells} shapes={result.shapes} a={ga} b={gb} la={labelOf(ga)} lb={labelOf(gb)} gap={ratingGap(site.ratings, ga, gb, catalog)} />}
        </>
      )}
    </>
  );
}

export function ComparisonView({ c, unpaired, cells = [], shapes = [[], []], a, b, la, lb, gap = null }: { c: Comparison; unpaired: Pairing['unpaired']; cells?: readonly CellDifference[]; shapes?: readonly [readonly FightShape[], readonly FightShape[]]; a: GroupSummary; b: GroupSummary; la: string; lb: string; gap?: RatingGap | null }) {
  const width = useWidth();
  const note = countRunNote(c, a.rows === 'cells', b.rows === 'cells');
  const lasting = useMemo(() => {
    const points = [...stillGoing(la, shapes[0]), ...stillGoing(lb, shapes[1])];
    const limits = [roundLimit(shapes[0]), roundLimit(shapes[1])].filter((l): l is number => l !== null);
    return { points, limit: limits.length ? Math.max(...limits) : null, both: shapes[0].length > 0 && shapes[1].length > 0 };
  }, [shapes, la, lb]);
  const basis = c.by === 'fight'
    ? `paired on ${base(c.fights.a, c.cells)} that both played on the same seed`
    : `paired by cell on ${count(c.cells)} cells (A ${count(c.fights.a)} fights, B ${count(c.fights.b)})`;
  return (
    <>
      <section className="headline">
        <p className="verdict">{verdictText(c, la, lb)}</p>
        <p>
          {la} minus {lb}: <strong>{points(c.difference.estimate)}</strong> (95% interval {points(c.difference.low)} to {points(c.difference.high)}),
          99% lower bound {points(c.lower_99)}, {pValue(c.p_value)} from {count(c.permutations)} sign-flip permutations; {basis}.
        </p>
        {gap && (
          <p className="rating-gap">
            {gap.ok ? (
              <>
                Rating gap, {la} minus {lb}: <strong>{eloDiff(gap.difference)}</strong> (95% range {eloDiff(gap.low)} to {eloDiff(gap.high)}), from
                every fight in their rating fit, not only the shared ones above.
              </>
            ) : (
              <span className="muted">No rating gap: {gap.reason}</span>
            )}
          </p>
        )}
        {(unpaired.a > 0 || unpaired.b > 0) && (
          <p className="note">
            Left out because the other group has no partner for them: {count(unpaired.a)} of A's fights and {count(unpaired.b)} of B's.
          </p>
        )}
      </section>
      <PlotFigure label="Difference in win rate with its 95% interval and 99% lower bound" deps={[c, la, lb, width]} make={() => differenceChart(c, la, lb, width)} />

      {c.agreement ? (
        <>
          <h3>Fight by fight</h3>
          <table className="agreement">
            <thead>
              <tr><th></th><th>{lb} succeeded</th><th>{lb} failed</th></tr>
            </thead>
            <tbody>
              <tr><th>{la} succeeded</th><td>{count(c.agreement.both)}</td><td>{count(c.agreement.only_a)}</td></tr>
              <tr><th>{la} failed</th><td>{count(c.agreement.only_b)}</td><td>{count(c.agreement.neither)}</td></tr>
            </tbody>
          </table>
        </>
      ) : (
        note && <p className="note">{note}</p>
      )}

      {cells.length > 0 && (
        <>
          <h3>Every shared cell</h3>
          <p className="muted small">
            {la} minus {lb} on each cell alone, with its 95% interval; the dashed lines mark the {Math.round(DISAGREE_GAP * 100)}-point gap that lists a
            cell below. No cell is judged on its own: the verdict above is the one that counts.
          </p>
          <PlotFigure label="Difference in success rate on each shared cell, with its 95% interval" deps={[cells, la, lb, width]} make={() => cellDifferenceChart(cells, la, lb, DISAGREE_GAP, width)} />
        </>
      )}

      {lasting.both && (
        <>
          <h3>How long fights last</h3>
          <p className="muted small">
            The share of each one's fights still going after each round, from every fight its run holds. A line that stays high and drops at the dashed
            round limit is running out the clock.
          </p>
          <PlotFigure label="Share of fights still going after each round, for both" deps={[lasting, la, lb, width]} make={() => stillGoingPairChart(lasting.points, [la, lb], lasting.limit, width)} />
        </>
      )}

      <h3>Cells where they disagree by 20 points or more</h3>
      {c.disagreeing.length === 0 ? (
        <p className="muted">None: on every shared cell the two are within 20 points.</p>
      ) : (
        <div className="table-scroll"><table className="board compact">
          <thead>
            <tr>
              <th>Cell</th><th>Family</th><th className="num">{la}</th><th className="num">{lb}</th><th className="num">Gap</th>
              <th title="Fights lost with every hero dead, and at the round limit">{la} losses</th>
              <th title="Fights lost with every hero dead, and at the round limit">{lb} losses</th>
              <th>Errors</th>
            </tr>
          </thead>
          <tbody>
            {c.disagreeing.map((d) => <DisagreeRow key={d.cell_id} d={d} />)}
          </tbody>
        </table></div>
      )}
    </>
  );
}

const losses = (t: PairedCell['a']) =>
  t.dead === null ? <span className="muted" title="A count run keeps no outcomes">n/a</span> : `${count(t.dead)} wiped out, ${count(t.timeout)} timed out`;

function DisagreeRow({ d }: { d: PairedCell }) {
  const codes = [...d.a.error_codes.map((c) => `A ${c}`), ...d.b.error_codes.map((c) => `B ${c}`)];
  const errors = (d.a.errors ?? 0) + (d.b.errors ?? 0);
  return (
    <tr>
      <td><code>{d.cell_id}</code></td>
      <td>{d.family.toLowerCase().replace('_', ' ')}</td>
      <td className="num" title={`${d.a.successes} of ${d.a.fights}`}>{pct(d.rate_a, 0)}</td>
      <td className="num" title={`${d.b.successes} of ${d.b.fights}`}>{pct(d.rate_b, 0)}</td>
      <td className="num">{points(d.difference, 0)}</td>
      <td>{losses(d.a)}</td>
      <td>{losses(d.b)}</td>
      <td>{errors === 0 ? <span className="muted">none</span> : `${count(errors)}${codes.length ? ` (${codes.join(', ')})` : ''}`}</td>
    </tr>
  );
}
