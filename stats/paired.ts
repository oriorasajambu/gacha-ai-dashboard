// Head-to-head between two run groups, as CLAUDE.md fixes it: only the fights both groups played on the
// same cell and seed, which is how GachaGameKMP's own gates compare versions. A count run keeps no seeds,
// so a pair with one pairs by cell. The same function flags regressions at ingest and draws the
// head-to-head page, with the same seed, so the two always agree.

import { seededRng } from './rng.ts';
import { quantile, resampleCell, RESAMPLES, type Interval } from './winrate.ts';

export const PERMUTATIONS = 10_000;
/** A cell is listed as disagreeing when the two success rates are this far apart. */
export const DISAGREE_GAP = 0.2;

/** One fight as head-to-head needs it. */
export interface FightSide {
  cell_id: string;
  family: string;
  seed: string;
  success: boolean;
  outcome: string;
  error_code?: string | null;
}

/** One cell of a count run. */
export interface CountSide {
  cell_id: string;
  family: string;
  fights: number;
  successes: number;
}

export type Side = { rows: 'fights'; fights: readonly FightSide[] } | { rows: 'cells'; cells: readonly CountSide[] };

/** One group's share of a paired cell: only the fights that found a partner, when pairing by fight. */
export interface SideTally {
  fights: number;
  successes: number;
  /** Kinds of loss and errors: null for a count run, which keeps no outcomes. */
  dead: number | null;
  timeout: number | null;
  errors: number | null;
  error_codes: string[];
}

export interface Agreement {
  both: number;
  only_a: number;
  only_b: number;
  neither: number;
}

export interface PairedCell {
  cell_id: string;
  family: string;
  a: SideTally;
  b: SideTally;
  /** The 2×2 of paired fights; null when the cell is paired by cell only. */
  agreement: Agreement | null;
  rate_a: number;
  rate_b: number;
  /** rate_a minus rate_b. */
  difference: number;
}

export interface Pairing {
  by: 'fight' | 'cell';
  cells: PairedCell[];
  /** Fights each side had that found no partner: a crashed run's missing seeds, or a cell only one played. */
  unpaired: { a: number; b: number };
}

export interface Comparison {
  by: Pairing['by'];
  cells: number;
  fights: { a: number; b: number };
  /** A minus B: the mean over cells of each cell's success-rate difference. */
  difference: Interval;
  /** One-sided 99% lower bound, as GachaGameKMP's research gates take it (python_port/.../gates.py). */
  lower_99: number;
  /** Two-sided sign-flip permutation p-value on the per-cell differences. */
  p_value: number;
  /** "a" only when the whole 95% interval is above zero, "b" only when it is below. */
  verdict: 'a' | 'b' | 'none';
  agreement: Agreement | null;
  disagreeing: PairedCell[];
  resamples: number;
  permutations: number;
}

const emptyTally = (outcomes: boolean): SideTally => ({
  fights: 0,
  successes: 0,
  dead: outcomes ? 0 : null,
  timeout: outcomes ? 0 : null,
  errors: outcomes ? 0 : null,
  error_codes: [],
});

function count(t: SideTally, f: FightSide): void {
  t.fights++;
  if (f.success) t.successes++;
  if (f.outcome === 'loss_dead') t.dead!++;
  if (f.outcome === 'loss_timeout') t.timeout!++;
  if (f.outcome === 'error') {
    t.errors!++;
    if (f.error_code && !t.error_codes.includes(f.error_code)) t.error_codes.push(f.error_code);
  }
}

function finish(cell_id: string, family: string, a: SideTally, b: SideTally, agreement: Agreement | null): PairedCell {
  const rate_a = a.successes / a.fights;
  const rate_b = b.successes / b.fights;
  a.error_codes.sort();
  b.error_codes.sort();
  return { cell_id, family, a, b, agreement, rate_a, rate_b, difference: rate_a - rate_b };
}

const byCell = (x: { cell_id: string }, y: { cell_id: string }) => x.cell_id.localeCompare(y.cell_id);

/**
 * Pairs A's fights with B's on the same cell and seed. A seed that repeats within a cell pairs its
 * occurrences in order, so a duplicated seed is never matched twice.
 */
function pairFights(a: readonly FightSide[], b: readonly FightSide[]): Pairing {
  const waiting = new Map<string, FightSide[]>();
  for (const f of b) {
    const key = `${f.cell_id}\u0000${f.seed}`;
    const list = waiting.get(key);
    if (list) list.push(f);
    else waiting.set(key, [f]);
  }
  const cells = new Map<string, { family: string; a: SideTally; b: SideTally; agreement: Agreement }>();
  let unpairedA = 0;
  for (const fa of a) {
    const fb = waiting.get(`${fa.cell_id}\u0000${fa.seed}`)?.shift();
    if (!fb) {
      unpairedA++;
      continue;
    }
    let c = cells.get(fa.cell_id);
    if (!c) {
      c = { family: fa.family, a: emptyTally(true), b: emptyTally(true), agreement: { both: 0, only_a: 0, only_b: 0, neither: 0 } };
      cells.set(fa.cell_id, c);
    }
    count(c.a, fa);
    count(c.b, fb);
    if (fa.success && fb.success) c.agreement.both++;
    else if (fa.success) c.agreement.only_a++;
    else if (fb.success) c.agreement.only_b++;
    else c.agreement.neither++;
  }
  const unpairedB = [...waiting.values()].reduce((s, l) => s + l.length, 0);
  return {
    by: 'fight',
    cells: [...cells].map(([id, c]) => finish(id, c.family, c.a, c.b, c.agreement)).sort(byCell),
    unpaired: { a: unpairedA, b: unpairedB },
  };
}

function tallies(side: Side): Map<string, { family: string; tally: SideTally }> {
  const out = new Map<string, { family: string; tally: SideTally }>();
  if (side.rows === 'fights') {
    for (const f of side.fights) {
      let c = out.get(f.cell_id);
      if (!c) out.set(f.cell_id, (c = { family: f.family, tally: emptyTally(true) }));
      count(c.tally, f);
    }
  } else {
    for (const r of side.cells) {
      let c = out.get(r.cell_id);
      if (!c) out.set(r.cell_id, (c = { family: r.family, tally: emptyTally(false) }));
      c.tally.fights += r.fights;
      c.tally.successes += r.successes;
    }
  }
  return out;
}

/** Pairs by cell, for a count run on either side. A fight run's outcomes still show; its seeds are not used. */
function pairCells(a: Side, b: Side): Pairing {
  const ta = tallies(a);
  const tb = tallies(b);
  const cells: PairedCell[] = [];
  const unpaired = { a: 0, b: 0 };
  for (const [id, ca] of ta) {
    const cb = tb.get(id);
    if (!cb || ca.tally.fights === 0 || cb.tally.fights === 0) unpaired.a += ca.tally.fights;
    else cells.push(finish(id, ca.family, ca.tally, cb.tally, null));
  }
  for (const [id, cb] of tb) if (!cells.some((c) => c.cell_id === id)) unpaired.b += cb.tally.fights;
  return { by: 'cell', cells: cells.sort(byCell), unpaired };
}

export function pair(a: Side, b: Side): Pairing {
  return a.rows === 'fights' && b.rows === 'fights' ? pairFights(a.fights, b.fights) : pairCells(a, b);
}

/** One bootstrap draw of a cell's difference: its paired fights again, or each side's fights again. */
function drawDifference(c: PairedCell, rng: ReturnType<typeof seededRng>): number {
  const g = c.agreement;
  if (g) {
    const n = g.both + g.only_a + g.only_b + g.neither;
    // Only the fights one side won and the other lost move the difference.
    const split = g.only_a + g.only_b;
    if (split === 0) return 0;
    let d = 0;
    for (let i = 0; i < n; i++) {
      const u = rng.next() * n;
      if (u < g.only_a) d++;
      else if (u < split) d--;
    }
    return d / n;
  }
  return resampleCell(c.a.fights, c.rate_a, rng) / c.a.fights - resampleCell(c.b.fights, c.rate_b, rng) / c.b.fights;
}

/** Sign-flip permutation test on the per-cell differences: under no difference, each sign is a coin toss. */
export function signFlipP(diffs: readonly number[], seed: string, permutations = PERMUTATIONS): number {
  const observed = Math.abs(diffs.reduce((s, d) => s + d, 0));
  // Float sums of the same values in another order can differ in the last bits.
  const tolerance = 1e-12 * Math.max(1, diffs.reduce((s, d) => s + Math.abs(d), 0));
  if (observed <= tolerance) return 1;
  const rng = seededRng(`${seed}/perm`);
  let extreme = 0;
  for (let p = 0; p < permutations; p++) {
    let s = 0;
    for (const d of diffs) s += rng.next() < 0.5 ? d : -d;
    if (Math.abs(s) >= observed - tolerance) extreme++;
  }
  return (extreme + 1) / (permutations + 1);
}

/**
 * The paired difference with its two-level bootstrap (cells, then fights within each drawn cell, keeping
 * each seed's pairing), the one-sided 99% lower bound and the permutation p-value. Null when no cell was
 * played by both.
 */
export function compare(pairing: Pairing, seed: string, options: { resamples?: number; permutations?: number } = {}): Comparison | null {
  const resamples = options.resamples ?? RESAMPLES;
  const permutations = options.permutations ?? PERMUTATIONS;
  const cells = pairing.cells.filter((c) => c.a.fights > 0 && c.b.fights > 0);
  const m = cells.length;
  if (m === 0) return null;
  const estimate = cells.reduce((s, c) => s + c.difference, 0) / m;
  const rng = seededRng(seed);
  const means = new Float64Array(resamples);
  for (let r = 0; r < resamples; r++) {
    let total = 0;
    for (let j = 0; j < m; j++) total += drawDifference(cells[rng.int(m)]!, rng);
    means[r] = total / m;
  }
  means.sort();
  const difference = { estimate, low: quantile(means, 0.025), high: quantile(means, 0.975) };
  const agreement =
    pairing.by === 'fight'
      ? cells.reduce<Agreement>(
          (t, c) => ({ both: t.both + c.agreement!.both, only_a: t.only_a + c.agreement!.only_a, only_b: t.only_b + c.agreement!.only_b, neither: t.neither + c.agreement!.neither }),
          { both: 0, only_a: 0, only_b: 0, neither: 0 },
        )
      : null;
  return {
    by: pairing.by,
    cells: m,
    fights: { a: cells.reduce((s, c) => s + c.a.fights, 0), b: cells.reduce((s, c) => s + c.b.fights, 0) },
    difference,
    lower_99: quantile(means, 0.01),
    p_value: signFlipP(cells.map((c) => c.difference), seed, permutations),
    verdict: difference.low > 0 ? 'a' : difference.high < 0 ? 'b' : 'none',
    agreement,
    // Rounded so a gap of exactly 20 points is not lost to float error.
    disagreeing: cells
      .filter((c) => Math.round(Math.abs(c.difference) * 1e9) >= Math.round(DISAGREE_GAP * 1e9))
      .sort((x, y) => Math.abs(y.difference) - Math.abs(x.difference) || byCell(x, y)),
    resamples,
    permutations,
  };
}

/** The seed for a pair, so ingest's regression check and the head-to-head page draw the same numbers. */
export const pairSeed = (a: string, b: string) => `${a}/${b}`;

export interface CellDifference {
  cell_id: string;
  family: string;
  rate_a: number;
  rate_b: number;
  /** rate_a minus rate_b on this cell alone, with its 95% interval. */
  difference: Interval;
}

/**
 * Each shared cell's own difference with its 95% interval: the cell's fight pairs drawn again (or each
 * side's fights, for a cell paired by cell), seeded `<seed>/cell/<cell id>` so the page draws the same
 * numbers every time. No verdict is given per cell; the headline verdict stays the pooled one.
 */
export function cellDifferences(pairing: Pairing, seed: string, resamples = RESAMPLES): CellDifference[] {
  return pairing.cells
    .filter((c) => c.a.fights > 0 && c.b.fights > 0)
    .map((c) => {
      const rng = seededRng(`${seed}/cell/${c.cell_id}`);
      const draws = new Float64Array(resamples);
      for (let r = 0; r < resamples; r++) draws[r] = drawDifference(c, rng);
      draws.sort();
      return {
        cell_id: c.cell_id,
        family: c.family,
        rate_a: c.rate_a,
        rate_b: c.rate_b,
        difference: { estimate: c.difference, low: quantile(draws, 0.025), high: quantile(draws, 0.975) },
      };
    });
}
