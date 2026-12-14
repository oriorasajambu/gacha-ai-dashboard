// The ratings as the pages need them: one scope's table, a policy's ratings over time, the anchors a
// board is pinned to, and the rating gap beside a head-to-head. All of it is read from runs/ratings.json,
// which ingest writes; nothing is fitted in the browser.

import type { PlayerRating, RatingScope, RatingsFile } from '../../../stats/ratings.ts';
import { scopeKey } from '../../../stats/ratings.ts';
import type { GroupSummary } from '../../../stats/summary.ts';
import { policyName, type Catalog } from './catalog.ts';
import { count, shortHash } from './format.ts';

export function findScope(ratings: RatingsFile | null, g: Pick<GroupSummary, 'cell_set' | 'data_hash'>): RatingScope | null {
  return ratings?.scopes.find((s) => s.key === scopeKey(g.cell_set, g.data_hash)) ?? null;
}

/** A group's party policy as its scope rates it. */
export function partyRating(ratings: RatingsFile | null, g: GroupSummary): PlayerRating | null {
  const scope = findScope(ratings, g);
  return scope?.players.find((p) => p.policy.id === g.party_policy.id && p.policy.version === g.party_policy.version) ?? null;
}

export const playerLabel = (catalog: Catalog, p: Pick<PlayerRating, 'policy'>): string => `${policyName(catalog, p.policy.id)} ${p.policy.version}`;

/** Why a policy shows no number, in words. */
export function statusText(p: PlayerRating, minAnchorFights: number): string {
  switch (p.status) {
    case 'anchor': return 'Anchor, fixed';
    case 'rated': return '';
    case 'unanchored': return 'Unanchored: no chain of fights ties it to an anchor';
    case 'few_fights': return `Needs ${count(minAnchorFights)} fights against the anchors (has ${count(p.anchor_fights)})`;
  }
}

export const elo = (x: number | null | undefined): string => (x === null || x === undefined || Number.isNaN(x) ? '–' : Math.round(x).toLocaleString('en-US'));

/** A signed rating gap: "+42" or "−17". */
export const eloDiff = (x: number): string => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.round(Math.abs(x))}`;

export interface BoardAnchor {
  label: string;
  rating: number | null;
  fixed: boolean;
}

/** The anchors a cell set is pinned to, as the registry has them: fixed ones with their rating. */
export function boardAnchors(catalog: Catalog, cellSetId: string): BoardAnchor[] {
  return (catalog.cellSets.get(cellSetId)?.anchors ?? []).map((a) => ({
    label: `${policyName(catalog, a.policy)} ${a.version}`,
    rating: a.fixed ? a.rating : null,
    fixed: a.fixed,
  }));
}

export interface ScopeOption {
  key: string;
  label: string;
  as_of: string;
}

export interface RatingsView {
  scopes: ScopeOption[];
  scope: RatingScope | null;
  /** Rated and anchor rows first, by rating; then the rest, by name. */
  rows: (PlayerRating & { label: string; note: string })[];
}

/** One cell set version's ratings, on the chosen game data or the newest. */
export function ratingsView(ratings: RatingsFile | null, cellSet: string, scopeKeyWanted: string | null, catalog: Catalog): RatingsView {
  const scopes = (ratings?.scopes ?? [])
    .filter((s) => `${s.cell_set.id}@${s.cell_set.version}` === cellSet)
    .sort((a, b) => b.as_of.localeCompare(a.as_of) || a.key.localeCompare(b.key));
  const scope = scopes.find((s) => s.key === scopeKeyWanted) ?? scopes[0] ?? null;
  const rows = (scope?.players ?? [])
    .map((p) => ({ ...p, label: playerLabel(catalog, p), note: statusText(p, scope!.min_anchor_fights) }))
    .sort((a, b) => {
      if (a.rating !== null && b.rating !== null) return b.rating - a.rating || a.label.localeCompare(b.label);
      if (a.rating !== null) return -1;
      if (b.rating !== null) return 1;
      return a.label.localeCompare(b.label);
    });
  return {
    scopes: scopes.map((s) => ({
      key: s.key,
      label: `${s.content_version !== null ? `Content ${s.content_version}` : 'Unknown content'} · ${shortHash(s.data_hash)}`,
      as_of: s.as_of,
    })),
    scope,
    rows,
  };
}

export interface RatingPoint {
  at: string;
  version: string;
  label: string;
  rating: number;
  low: number;
  high: number;
  game: string;
}

/**
 * One policy's ratings over time on one cell set: a point per version per scope (each game data hash is
 * its own fit), dated by the newest run group in that scope. Anchors come back as the lines to draw.
 */
export function ratingHistory(ratings: RatingsFile | null, policyId: string, cellSetId: string, catalog: Catalog): { points: RatingPoint[]; anchors: { label: string; rating: number }[]; unrated: number } {
  const points: RatingPoint[] = [];
  const anchors = new Map<string, { label: string; rating: number }>();
  let unrated = 0;
  for (const s of ratings?.scopes ?? []) {
    if (s.cell_set.id !== cellSetId) continue;
    for (const a of s.anchors) anchors.set(`${a.player}=${a.rating}`, { label: `${policyName(catalog, a.policy.id)} ${a.policy.version}`, rating: a.rating });
    for (const p of s.players) {
      if (p.policy.id !== policyId || p.status === 'anchor') continue;
      if (p.rating === null || p.low === null || p.high === null) {
        unrated++;
        continue;
      }
      points.push({
        at: s.as_of,
        version: p.policy.version,
        label: playerLabel(catalog, p),
        rating: p.rating,
        low: p.low,
        high: p.high,
        game: s.content_version !== null ? `content ${s.content_version}` : shortHash(s.data_hash),
      });
    }
  }
  points.sort((a, b) => a.at.localeCompare(b.at) || a.version.localeCompare(b.version));
  return { points, anchors: [...anchors.values()].sort((a, b) => b.rating - a.rating), unrated };
}

export type RatingGap =
  | { ok: true; difference: number; low: number; high: number }
  | { ok: false; reason: string };

/** Group a's party rating minus group b's, with the range from the same refits. */
export function ratingGap(ratings: RatingsFile | null, a: GroupSummary, b: GroupSummary, catalog: Catalog): RatingGap {
  const sa = findScope(ratings, a);
  if (!sa || sa.key !== scopeKey(b.cell_set, b.data_hash)) {
    return { ok: false, reason: sa ? 'The two were rated on different game data, so their ratings are not one fit.' : 'Not rated yet.' };
  }
  const pa = partyRating(ratings, a);
  const pb = partyRating(ratings, b);
  for (const p of [pa, pb]) {
    if (!p) return { ok: false, reason: 'Not rated yet.' };
    if (p.rating === null) return { ok: false, reason: `${playerLabel(catalog, p)}: ${statusText(p, sa.min_anchor_fights).toLowerCase()}.` };
  }
  if (pa!.player === pb!.player) return { ok: true, difference: 0, low: 0, high: 0 };
  const forward = sa.differences[`${pa!.player}|${pb!.player}`];
  if (forward) return { ok: true, difference: forward[0], low: forward[1], high: forward[2] };
  const back = sa.differences[`${pb!.player}|${pa!.player}`];
  if (back) return { ok: true, difference: -back[0], low: -back[2], high: -back[1] };
  return { ok: false, reason: 'Not rated yet.' };
}
