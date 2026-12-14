// Ratings on one Elo scale, as the plan fixes them: a Bradley-Terry fit on per-cell win counts, with a
// difficulty term for each cell, anchored to the scripted enemy policies the registry fixes.
//
// Why a fit and not running Elo updates: the result must not depend on the order fights were played.
// Why a term per cell: policies fight uneven content, so pooling cells would rate a version partly on
// which cells it happened to play.
//
// A scope is one cell set version on one game data hash, the same comparability key as everything else:
// ratings from different cells or different game data are never mixed into one fit.

import type { PolicyRef } from '../ingest/types.ts';
import { seededRng, type Rng } from './rng.ts';
import type { GroupSummary } from './summary.ts';
import { quantile } from './winrate.ts';

export const RATINGS_PATH = 'runs/ratings.json';
export const REFITS = 1000;
/** A rating is shown only once its policy has fought this many fights against the anchors. */
export const MIN_ANCHOR_FIGHTS = 1000;
/** 400 points is 10 to 1 odds. */
const K = Math.LN10 / 400;
/**
 * A weak prior, so a perfect record (a cell nobody ever loses, a policy that never loses) stays finite
 * instead of running off to infinity. At 1,000 points it moves a fitted rating by well under a point
 * once a few hundred fights are in.
 */
const PRIOR_SD = 1000;
const PRIOR_CENTER = 1500;

/** One party policy against one enemy policy on one cell: wins, draws (round-limit losses) and losses. */
export interface Matchup {
  cell: string;
  party: string;
  enemy: string;
  w: number;
  d: number;
  l: number;
}

export interface Fit {
  ratings: Map<string, number>;
  cells: Map<string, number>;
  iterations: number;
}

/** "id@version": a policy plays the same player on either side, so self-play links learned versions. */
export const playerKey = (p: PolicyRef): string => `${p.id}@${p.version}`;

/**
 * The players whose rating the fights pin down, anchors included. Every other version has no defined
 * rating: the fit could move it up or down and fit the fights exactly as well. That happens without a
 * chain of fights to an anchor, and also more quietly: a fight only fixes the party's rating minus the
 * enemy's plus the cell's term, so a party that only ever faces fixed enemies could swap its level for
 * the cells' and stay unpinned. A policy that plays both sides (Axion's rules, a network in self-play)
 * is what ties the cell terms down.
 *
 * Worked out exactly: the cell terms are eliminated from the fights' information matrix (weighted by
 * fight counts), and a player is pinned when no direction the remaining matrix cannot see moves it.
 */
export function identifiedPlayers(matchups: readonly Matchup[], anchors: Iterable<string>): Set<string> {
  const fixed = new Set(anchors);
  const used = matchups.filter((m) => m.w + m.d + m.l > 0);
  const free = [...new Set(used.flatMap((m) => [m.party, m.enemy]))].filter((p) => !fixed.has(p)).sort();
  const out = new Set(fixed);
  if (free.length === 0) return out;
  const fi = new Map(free.map((p, i) => [p, i]));
  const cellIds = [...new Set(used.map((m) => m.cell))];
  const ci = new Map(cellIds.map((c, i) => [c, i]));
  const nf = free.length;
  const a = Array.from({ length: nf }, () => new Float64Array(nf));
  const b = Array.from({ length: nf }, () => new Float64Array(cellIds.length));
  const dc = new Float64Array(cellIds.length);
  for (const m of used) {
    const n = m.w + m.d + m.l;
    const p = m.party === m.enemy ? -1 : (fi.get(m.party) ?? -1);
    const e = m.party === m.enemy ? -1 : (fi.get(m.enemy) ?? -1);
    const c = ci.get(m.cell)!;
    dc[c]! += n;
    if (p >= 0) { a[p]![p]! += n; b[p]![c]! += n; }
    if (e >= 0) { a[e]![e]! += n; b[e]![c]! -= n; }
    if (p >= 0 && e >= 0) { a[p]![e]! -= n; a[e]![p]! -= n; }
  }
  for (let i = 0; i < nf; i++) {
    for (let j = 0; j < nf; j++) {
      let v = a[i]![j]!;
      for (let c = 0; c < cellIds.length; c++) if (dc[c]! > 0) v -= (b[i]![c]! * b[j]![c]!) / dc[c]!;
      a[i]![j] = v;
    }
  }
  // Reduced row echelon form; the columns without a pivot span what the fights cannot see.
  let scale = 0;
  for (let i = 0; i < nf; i++) scale = Math.max(scale, Math.abs(a[i]![i]!));
  const tol = Math.max(scale, 1) * 1e-9;
  const pivotRow = new Array<number>(nf).fill(-1);
  let row = 0;
  for (let col = 0; col < nf && row < nf; col++) {
    let best = row;
    for (let r = row + 1; r < nf; r++) if (Math.abs(a[r]![col]!) > Math.abs(a[best]![col]!)) best = r;
    if (Math.abs(a[best]![col]!) <= tol) continue;
    [a[row], a[best]] = [a[best]!, a[row]!];
    const p = a[row]![col]!;
    for (let c = 0; c < nf; c++) a[row]![c]! /= p;
    for (let r = 0; r < nf; r++) {
      if (r === row) continue;
      const f = a[r]![col]!;
      if (f !== 0) for (let c = 0; c < nf; c++) a[r]![c]! -= f * a[row]![c]!;
    }
    pivotRow[col] = row++;
  }
  const loose = [...pivotRow.keys()].filter((c) => pivotRow[c] === -1);
  for (let col = 0; col < nf; col++) {
    const r = pivotRow[col]!;
    if (r < 0) continue;
    if (loose.every((f) => Math.abs(a[r]![f]!) <= 1e-7)) out.add(free[col]!);
  }
  return out;
}

/** Solves the small dense system A x = b in place (Gaussian elimination with partial pivoting). */
function solve(a: Float64Array[], b: Float64Array): Float64Array {
  const n = b.length;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(a[r]![col]!) > Math.abs(a[pivot]![col]!)) pivot = r;
    [a[col], a[pivot]] = [a[pivot]!, a[col]!];
    [b[col], b[pivot]] = [b[pivot]!, b[col]!];
    const p = a[col]![col]!;
    for (let r = col + 1; r < n; r++) {
      const f = a[r]![col]! / p;
      if (f === 0) continue;
      for (let c = col; c < n; c++) a[r]![c]! -= f * a[col]![c]!;
      b[r]! -= f * b[col]!;
    }
  }
  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r]!;
    for (let c = r + 1; c < n; c++) s -= a[r]![c]! * x[c]!;
    x[r] = s / a[r]![r]!;
  }
  return x;
}

/**
 * Maximum likelihood (with the weak prior above) by Newton's method. A draw counts as half a win for
 * each side. The cell terms only ever meet one cell each, so they are eliminated first (a Schur
 * complement) and only the players' small system is solved: a set with hundreds of cells stays cheap.
 *
 * Only fights among `players` are used, and players in `fixed` keep their rating.
 */
export function fitRatings(
  matchups: readonly Matchup[],
  fixed: ReadonlyMap<string, number>,
  players: ReadonlySet<string>,
  start?: Fit,
): Fit {
  const used = matchups.filter((m) => players.has(m.party) && players.has(m.enemy) && m.w + m.d + m.l > 0);
  const free = [...new Set(used.flatMap((m) => [m.party, m.enemy]))].filter((p) => !fixed.has(p)).sort();
  const cellIds = [...new Set(used.map((m) => m.cell))].sort();
  const fi = new Map(free.map((p, i) => [p, i]));
  const ci = new Map(cellIds.map((c, i) => [c, i]));
  const nf = free.length;
  const nc = cellIds.length;
  const r = new Float64Array(nf).map((_, i) => start?.ratings.get(free[i]!) ?? PRIOR_CENTER);
  const d = new Float64Array(nc).map((_, i) => start?.cells.get(cellIds[i]!) ?? 0);
  const rows = used.map((m) => ({
    p: fi.get(m.party) ?? -1,
    e: fi.get(m.enemy) ?? -1,
    fixedDiff: (fixed.get(m.party) ?? 0) - (fixed.get(m.enemy) ?? 0),
    c: ci.get(m.cell)!,
    n: m.w + m.d + m.l,
    s: m.w + m.d / 2,
  }));
  const prior = 1 / (PRIOR_SD * PRIOR_SD);
  let iterations = 0;
  for (; iterations < 100; iterations++) {
    const gr = new Float64Array(nf);
    const gc = new Float64Array(nc);
    const a = Array.from({ length: nf }, () => new Float64Array(nf));
    const dc = new Float64Array(nc);
    const b = Array.from({ length: nf }, () => new Float64Array(nc));
    for (let i = 0; i < nf; i++) {
      gr[i] = -(r[i]! - PRIOR_CENTER) * prior;
      a[i]![i] = prior;
    }
    for (let c = 0; c < nc; c++) {
      gc[c] = -d[c]! * prior;
      dc[c] = prior;
    }
    for (const m of rows) {
      const x = K * ((m.p >= 0 ? r[m.p]! : 0) - (m.e >= 0 ? r[m.e]! : 0) + m.fixedDiff + d[m.c]!);
      const pr = 1 / (1 + Math.exp(-x));
      const g = K * (m.s - m.n * pr);
      const w = K * K * m.n * pr * (1 - pr);
      gc[m.c]! += g;
      dc[m.c]! += w;
      if (m.p >= 0) {
        gr[m.p]! += g;
        a[m.p]![m.p]! += w;
        b[m.p]![m.c]! += w;
      }
      if (m.e >= 0) {
        gr[m.e]! -= g;
        a[m.e]![m.e]! += w;
        b[m.e]![m.c]! -= w;
      }
      if (m.p >= 0 && m.e >= 0 && m.p !== m.e) {
        a[m.p]![m.e]! -= w;
        a[m.e]![m.p]! -= w;
      }
    }
    // Eliminate the cells: S = A - B D^-1 B', rhs = g_r - B D^-1 g_c.
    const rhs = new Float64Array(nf);
    for (let i = 0; i < nf; i++) {
      let s = gr[i]!;
      for (let c = 0; c < nc; c++) s -= (b[i]![c]! * gc[c]!) / dc[c]!;
      rhs[i] = s;
      for (let j = i; j < nf; j++) {
        let v = a[i]![j]!;
        for (let c = 0; c < nc; c++) v -= (b[i]![c]! * b[j]![c]!) / dc[c]!;
        a[i]![j] = v;
        a[j]![i] = v;
      }
    }
    const dr = nf ? solve(a, rhs) : new Float64Array(0);
    const dd = new Float64Array(nc);
    for (let c = 0; c < nc; c++) {
      let s = gc[c]!;
      for (let i = 0; i < nf; i++) s -= b[i]![c]! * dr[i]!;
      dd[c] = s / dc[c]!;
    }
    let step = 0;
    for (const v of dr) step = Math.max(step, Math.abs(v));
    for (const v of dd) step = Math.max(step, Math.abs(v));
    // A long first step from a flat start can overshoot a near-perfect record; a cap keeps it steady.
    const scale = step > 400 ? 400 / step : 1;
    for (let i = 0; i < nf; i++) r[i]! += scale * dr[i]!;
    for (let c = 0; c < nc; c++) d[c]! += scale * dd[c]!;
    if (step < 1e-7) break;
  }
  const ratings = new Map<string, number>(fixed);
  free.forEach((p, i) => ratings.set(p, r[i]!));
  return { ratings, cells: new Map(cellIds.map((c, i) => [c, d[i]!])), iterations };
}

/** w, d and l among n fights drawn with replacement from a matchup's own fights. */
function resampleMatchup(m: Matchup, rng: Rng): Pick<Matchup, 'w' | 'd' | 'l'> {
  const n = m.w + m.d + m.l;
  if (m.w === n || m.d === n || m.l === n) return { w: m.w, d: m.d, l: m.l };
  const pw = m.w / n;
  const pd = (m.w + m.d) / n;
  let w = 0;
  let d = 0;
  for (let i = 0; i < n; i++) {
    const u = rng.next();
    if (u < pw) w++;
    else if (u < pd) d++;
  }
  return { w, d, l: n - w - d };
}

export type PlayerStatus = 'anchor' | 'rated' | 'few_fights' | 'unanchored';

export interface PlayerRating {
  player: string;
  policy: PolicyRef;
  status: PlayerStatus;
  /** Null unless the status is anchor or rated: a rating is not shown before it means something. */
  rating: number | null;
  /** The 95% range from the refits; null for an anchor, whose rating is fixed. */
  low: number | null;
  high: number | null;
  fights: number;
  anchor_fights: number;
}

export interface AnchorRef {
  player: string;
  policy: PolicyRef;
  rating: number;
}

export interface RatingScope {
  /** "<cell set>@<version>/<game data hash>". */
  key: string;
  cell_set: { id: string; version: string };
  data_hash: string;
  content_version: number | null;
  /** The newest run group the fit holds. */
  as_of: string;
  anchors: AnchorRef[];
  groups: number;
  cells: number;
  fights: number;
  players: PlayerRating[];
  /** "a|b" (a before b) to [difference, low, high]: a's rating minus b's, for every pair shown. */
  differences: Record<string, [number, number, number]>;
  refits: number;
  min_anchor_fights: number;
}

export interface RatingsFile {
  schema: 'gacha-ai-bench/ratings/v1';
  generated_at: string;
  scopes: RatingScope[];
}

export interface ScopeInput {
  matchups: Matchup[];
  /** The fixed anchors of the cell set, as the registry has them. */
  anchors: AnchorRef[];
  /** Every player that fought, by key. */
  policies: Map<string, PolicyRef>;
  seed: string;
  refits?: number;
  minAnchorFights?: number;
}

/** The whole fit for one scope: point ratings, 95% ranges from the refits, and pair differences. */
export function rateScope(input: ScopeInput): Pick<RatingScope, 'players' | 'differences' | 'cells' | 'fights' | 'refits' | 'min_anchor_fights'> {
  const refits = input.refits ?? REFITS;
  const minFights = input.minAnchorFights ?? MIN_ANCHOR_FIGHTS;
  const matchups = [...input.matchups].sort((x, y) => x.cell.localeCompare(y.cell) || x.party.localeCompare(y.party) || x.enemy.localeCompare(y.enemy));
  const fixed = new Map(input.anchors.map((a) => [a.player, a.rating]));
  const everyone = new Set(matchups.flatMap((m) => [m.party, m.enemy]));
  const anchored = identifiedPlayers(matchups, fixed.keys());
  // Every player enters the fit: the prior keeps an unpinned one finite, and an unpinned direction
  // cannot move a pinned player, so only the pinned ones are reported.
  const point = fitRatings(matchups, fixed, everyone);

  // Refits: draw cells with replacement (a drawn twice cell is two cells), then each matchup's fights.
  const cells = [...new Set(matchups.map((m) => m.cell))];
  const byCell = new Map<string, Matchup[]>();
  for (const m of matchups) byCell.set(m.cell, [...(byCell.get(m.cell) ?? []), m]);
  const rng = seededRng(input.seed);
  const perRefit: Map<string, number>[] = [];
  for (let b = 0; b < refits && cells.length; b++) {
    const drawn: Matchup[] = [];
    const startCells = new Map<string, number>();
    for (let j = 0; j < cells.length; j++) {
      const source = cells[rng.int(cells.length)]!;
      startCells.set(String(j), point.cells.get(source) ?? 0);
      for (const m of byCell.get(source)!) drawn.push({ ...m, ...resampleMatchup(m, rng), cell: String(j) });
    }
    // A drawn set can miss every fight that tied a player to an anchor; that refit says nothing of it.
    const linked = identifiedPlayers(drawn, fixed.keys());
    const fit = fitRatings(drawn, fixed, everyone, { ...point, cells: startCells });
    perRefit.push(new Map([...fit.ratings].filter(([p]) => linked.has(p) && anchored.has(p))));
  }
  const samplesOf = (p: string) => Float64Array.from(perRefit.flatMap((m) => (m.has(p) ? [m.get(p)!] : []))).sort();

  const fightsOf = new Map<string, number>();
  const anchorFightsOf = new Map<string, number>();
  const bump = (m: Map<string, number>, k: string, n: number) => m.set(k, (m.get(k) ?? 0) + n);
  for (const m of matchups) {
    const n = m.w + m.d + m.l;
    bump(fightsOf, m.party, n);
    if (m.enemy !== m.party) bump(fightsOf, m.enemy, n);
    if (fixed.has(m.enemy) && !fixed.has(m.party)) bump(anchorFightsOf, m.party, n);
    if (fixed.has(m.party) && !fixed.has(m.enemy)) bump(anchorFightsOf, m.enemy, n);
  }

  const players: PlayerRating[] = [...input.policies.keys()].sort().map((key) => {
    const policy = input.policies.get(key)!;
    const fights = fightsOf.get(key) ?? 0;
    const anchor_fights = anchorFightsOf.get(key) ?? 0;
    if (fixed.has(key)) return { player: key, policy, status: 'anchor', rating: fixed.get(key)!, low: null, high: null, fights, anchor_fights };
    if (!anchored.has(key)) return { player: key, policy, status: 'unanchored', rating: null, low: null, high: null, fights, anchor_fights };
    if (anchor_fights < minFights) return { player: key, policy, status: 'few_fights', rating: null, low: null, high: null, fights, anchor_fights };
    const s = samplesOf(key);
    return { player: key, policy, status: 'rated', rating: point.ratings.get(key)!, low: s.length ? quantile(s, 0.025) : null, high: s.length ? quantile(s, 0.975) : null, fights, anchor_fights };
  });

  // Pair differences come from the same refits, so a shared swing (the cells drawn) cancels out.
  const shown = players.filter((p) => p.rating !== null);
  const differences: Record<string, [number, number, number]> = {};
  for (let i = 0; i < shown.length; i++) {
    for (let j = i + 1; j < shown.length; j++) {
      const a = shown[i]!;
      const b = shown[j]!;
      const diffs: number[] = [];
      for (const m of perRefit) {
        const x = m.get(a.player);
        const y = m.get(b.player);
        if (x !== undefined && y !== undefined) diffs.push(x - y);
      }
      const s = Float64Array.from(diffs).sort();
      const est = a.rating! - b.rating!;
      differences[`${a.player}|${b.player}`] = [est, s.length ? quantile(s, 0.025) : est, s.length ? quantile(s, 0.975) : est];
    }
  }
  return {
    players,
    differences,
    cells: cells.length,
    fights: matchups.reduce((s, m) => s + m.w + m.d + m.l, 0),
    refits,
    min_anchor_fights: minFights,
  };
}

export interface AnchorDef {
  policy: string;
  version: string;
  rating: number | null;
  fixed: boolean;
}

export const scopeKey = (cellSet: { id: string; version: string }, dataHash: string): string => `${cellSet.id}@${cellSet.version}/${dataHash}`;

/** Each group's matchups, from the per-cell scores in its summary (absent before phase 4). */
export function groupMatchups(g: GroupSummary): Matchup[] | null {
  if (!g.scores) return null;
  const party = playerKey(g.party_policy);
  const enemy = playerKey(g.enemy_policy);
  return Object.entries(g.scores).map(([cell, [w, d, l]]) => ({ cell, party, enemy, w, d, l }));
}

/** The fixed anchors the registry gives a cell set; an uncalibrated one fits like any other policy. */
export function fixedAnchors(defs: readonly AnchorDef[]): AnchorRef[] {
  return defs
    .filter((a) => a.fixed && a.rating !== null)
    .map((a) => ({ player: `${a.policy}@${a.version}`, policy: { id: a.policy, version: a.version }, rating: a.rating! }));
}

/**
 * Rates one scope from its run groups' summaries. `seed` defaults to the scope key, so the same summaries
 * and anchors always give the same ranges.
 */
export function rateGroups(groups: readonly GroupSummary[], anchorDefs: readonly AnchorDef[], options: { refits?: number; minAnchorFights?: number } = {}): RatingScope {
  const first = groups[0]!;
  const key = scopeKey(first.cell_set, first.data_hash);
  const anchors = fixedAnchors(anchorDefs);
  const matchups: Matchup[] = [];
  const policies = new Map<string, PolicyRef>();
  let used = 0;
  for (const g of groups) {
    const m = groupMatchups(g);
    if (!m) continue;
    used++;
    matchups.push(...m);
    policies.set(playerKey(g.party_policy), { id: g.party_policy.id, version: g.party_policy.version });
    policies.set(playerKey(g.enemy_policy), { id: g.enemy_policy.id, version: g.enemy_policy.version });
  }
  for (const a of anchors) policies.set(a.player, a.policy);
  const fit = rateScope({ matchups, anchors, policies, seed: `ratings/${key}`, ...options });
  return {
    key,
    cell_set: { id: first.cell_set.id, version: first.cell_set.version },
    data_hash: first.data_hash,
    content_version: groups.find((g) => g.content_version !== null)?.content_version ?? null,
    as_of: groups.reduce((t, g) => (g.created_at > t ? g.created_at : t), first.created_at),
    anchors,
    groups: used,
    ...fit,
  };
}

/** Groups by scope, in a stable order. */
export function scopesOf(groups: readonly GroupSummary[]): Map<string, GroupSummary[]> {
  const out = new Map<string, GroupSummary[]>();
  for (const g of [...groups].sort((x, y) => x.group_id.localeCompare(y.group_id))) {
    const key = scopeKey(g.cell_set, g.data_hash);
    out.set(key, [...(out.get(key) ?? []), g]);
  }
  return out;
}

/**
 * Rates every scope that needs it: those holding a `touched` group, those whose anchors changed in the
 * registry, and those not rated yet. The rest are kept as stored. Without `touched`, every scope is
 * rated again (npm run summarize).
 */
export function updateRatings(
  groups: readonly GroupSummary[],
  anchorsOf: (cellSetId: string) => readonly AnchorDef[],
  stored: RatingsFile | null,
  now: string,
  touched?: ReadonlySet<string>,
): RatingsFile {
  const old = new Map((stored?.scopes ?? []).map((s) => [s.key, s]));
  const scopes: RatingScope[] = [];
  for (const [key, members] of scopesOf(groups)) {
    const anchors = anchorsOf(members[0]!.cell_set.id);
    const kept = old.get(key);
    const sameAnchors = kept && JSON.stringify(kept.anchors) === JSON.stringify(fixedAnchors(anchors));
    const fresh = touched === undefined || !kept || !sameAnchors || members.some((g) => touched.has(g.group_id));
    scopes.push(fresh ? rateGroups(members, anchors) : kept!);
  }
  return { schema: 'gacha-ai-bench/ratings/v1', generated_at: now, scopes };
}
