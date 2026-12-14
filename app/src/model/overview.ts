// The strip above the leaderboard: the few answers a visitor came for, read off the board's own rows so
// they never disagree with the table. No significance is claimed here; a pair is judged only on the
// head-to-head page, where the user picks it.

import type { LeaderRow } from './leaderboard.ts';
import { SPEED_LIMIT } from './speed.ts';

/** The learned policy the dashboard exists for, and the scripted rules it has to beat. */
export const FOCUS_POLICY = 'fluxion';
export const RULES_POLICY = 'axion';

export interface OverviewSide {
  label: string;
  group_id: string;
  estimate: number;
  low: number;
  high: number;
}

export interface Overview {
  /** The strongest row: by rating when any row is rated (anchors aside), else by win rate. */
  best: (OverviewSide & { by: 'rating' | 'win_rate'; rating: number | null }) | null;
  /** The newest focus version against the rules, when both are on the board. */
  focus: { a: OverviewSide; b: OverviewSide } | null;
  speed: { over: number; timed: number; limit: number };
  regressions: number;
  /** ISO time of the newest run on the board. */
  lastRun: string | null;
}

const side = (r: LeaderRow): OverviewSide | null =>
  r.estimate === null || r.low === null || r.high === null
    ? null
    : { label: r.label, group_id: r.group.group_id, estimate: r.estimate, low: r.low, high: r.high };

/** Newest version first: versions are numbers for hand-tuned and training runs, and compare as text otherwise. */
function newest(rows: readonly LeaderRow[]): LeaderRow | null {
  return (
    [...rows].sort((a, b) => {
      const va = Number(a.group.party_policy.version);
      const vb = Number(b.group.party_policy.version);
      if (Number.isFinite(va) && Number.isFinite(vb) && va !== vb) return vb - va;
      return b.group.created_at.localeCompare(a.group.created_at);
    })[0] ?? null
  );
}

export function overview(rows: readonly LeaderRow[]): Overview {
  const rated = rows.filter((r) => r.rating?.status === 'rated' && r.rating.rating !== null);
  let best: Overview['best'] = null;
  if (rated.length > 0) {
    const top = rated.reduce((a, b) => (b.rating!.rating! > a.rating!.rating! ? b : a));
    const s = side(top);
    if (s) best = { ...s, by: 'rating', rating: top.rating!.rating };
  }
  if (!best) {
    const withRate = rows.filter((r) => r.estimate !== null);
    if (withRate.length > 0) {
      const top = withRate.reduce((a, b) => (b.estimate! > a.estimate! ? b : a));
      best = { ...side(top)!, by: 'win_rate', rating: null };
    }
  }

  const focusRow = newest(rows.filter((r) => r.policy === FOCUS_POLICY));
  const rulesRow = newest(rows.filter((r) => r.policy === RULES_POLICY));
  const fa = focusRow && side(focusRow);
  const fb = rulesRow && side(rulesRow);

  const timed = rows.map((r) => r.group.speed?.ratio_per_fight ?? null).filter((x): x is number => x !== null);
  const created = rows.map((r) => r.group.created_at).sort();

  return {
    best,
    focus: fa && fb ? { a: fa, b: fb } : null,
    speed: { over: timed.filter((x) => x > SPEED_LIMIT).length, timed: timed.length, limit: SPEED_LIMIT },
    regressions: rows.filter((r) => r.group.regression?.flagged).length,
    lastRun: created.at(-1) ?? null,
  };
}
