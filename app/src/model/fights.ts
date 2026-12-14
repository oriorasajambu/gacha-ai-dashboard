// The shape of one run's fights for its side panel: how long they lasted and how many heroes were left,
// split by how each ended. Counts only, read from the run's own Parquet file; a count run (the hero AI
// mode) keeps no single fights, so it has none of this.

export type Outcome = 'win' | 'loss_timeout' | 'loss_dead' | 'error';

export const OUTCOME_ORDER: readonly Outcome[] = ['win', 'loss_timeout', 'loss_dead', 'error'];

export const OUTCOME_NAMES: Record<Outcome, string> = {
  win: 'Won',
  loss_timeout: 'Round limit',
  loss_dead: 'Every hero dead',
  error: 'Error',
};

/** One group of identical fights: the query's GROUP BY outcome, rounds, survivors. */
export interface FightShape {
  outcome: string;
  rounds: number;
  survivors: number | null;
  fights: number;
}

const name = (o: string) => OUTCOME_NAMES[o as Outcome] ?? o;
const rank = (o: string) => {
  const i = OUTCOME_ORDER.indexOf(o as Outcome);
  return i < 0 ? OUTCOME_ORDER.length : i;
};

export interface RoundBin {
  from: number;
  to: number;
  outcome: string;
  fights: number;
}

/** Fights per bin of rounds (`step` rounds wide) and outcome, outcomes in a fixed order so the stacks never swap. */
export function roundBins(shapes: readonly FightShape[], step = 5): RoundBin[] {
  const bins = new Map<string, RoundBin & { raw: string }>();
  for (const s of shapes) {
    const from = Math.floor(s.rounds / step) * step;
    const key = `${from}\u0000${s.outcome}`;
    const b = bins.get(key) ?? { from, to: from + step, outcome: name(s.outcome), raw: s.outcome, fights: 0 };
    b.fights += s.fights;
    bins.set(key, b);
  }
  return [...bins.values()]
    .sort((a, b) => a.from - b.from || rank(a.raw) - rank(b.raw))
    .map(({ raw: _raw, ...b }) => b);
}

export interface SurvivorCount {
  survivors: number;
  outcome: string;
  fights: number;
}

/** Fights by heroes alive at the end and outcome; fights that did not record survivors are left out. */
export function survivorCounts(shapes: readonly FightShape[]): SurvivorCount[] {
  const out = new Map<string, SurvivorCount & { raw: string }>();
  for (const s of shapes) {
    if (s.survivors === null) continue;
    const key = `${s.survivors}\u0000${s.outcome}`;
    const c = out.get(key) ?? { survivors: s.survivors, outcome: name(s.outcome), raw: s.outcome, fights: 0 };
    c.fights += s.fights;
    out.set(key, c);
  }
  return [...out.values()]
    .sort((a, b) => a.survivors - b.survivors || rank(a.raw) - rank(b.raw))
    .map(({ raw: _raw, ...c }) => c);
}

/** The outcomes present, in the fixed order, as their display names: the colour scale's domain. */
export function outcomesPresent(shapes: readonly FightShape[]): string[] {
  return [...new Set(shapes.map((s) => s.outcome))].sort((a, b) => rank(a) - rank(b)).map(name);
}

/** The round limit as the run shows it: the most rounds any round-limit loss lasted. */
export function roundLimit(shapes: readonly FightShape[]): number | null {
  const t = shapes.filter((s) => s.outcome === 'loss_timeout').map((s) => s.rounds);
  return t.length ? Math.max(...t) : null;
}

/** Median rounds of the fights with one outcome, or null when there are none. */
export function medianRounds(shapes: readonly FightShape[], outcome: Outcome): number | null {
  const rows = shapes.filter((s) => s.outcome === outcome).sort((a, b) => a.rounds - b.rounds);
  const total = rows.reduce((s, r) => s + r.fights, 0);
  if (total === 0) return null;
  let seen = 0;
  for (const r of rows) {
    seen += r.fights;
    if (seen * 2 >= total) return r.rounds;
  }
  return rows[rows.length - 1]!.rounds;
}

/** One point of a "fights still going" line: the share of a run's fought fights not yet over after `round`. */
export interface StillGoing {
  label: string;
  round: number;
  share: number;
  fights: number;
}

/**
 * How many of a run's fights were still going after each round, from 0 to the last round any fight
 * reached, where it falls to zero. Errors were never fought, so they are left out of the count.
 */
export function stillGoing(label: string, shapes: readonly FightShape[]): StillGoing[] {
  const fought = shapes.filter((s) => s.outcome !== 'error');
  const total = fought.reduce((n, s) => n + s.fights, 0);
  if (total === 0) return [];
  const last = Math.max(...fought.map((s) => s.rounds));
  const ended = new Array<number>(last + 1).fill(0);
  for (const s of fought) ended[s.rounds]! += s.fights;
  const out: StillGoing[] = [];
  let going = total;
  for (let round = 0; round <= last; round++) {
    going -= ended[round]!;
    out.push({ label, round, share: going / total, fights: going });
  }
  return out;
}

/** The first round after which no more than half of the fights were still going: the median length. */
export function halfOver(points: readonly StillGoing[]): number | null {
  return points.find((p) => p.share <= 0.5)?.round ?? null;
}

/** One square of the rounds-by-heroes-left map: fights with one outcome, in one bin of rounds, with `survivors` left. */
export interface HeatCell {
  outcome: string;
  from: number;
  to: number;
  /** The most rounds any fight in this square lasted. */
  last: number;
  survivors: number;
  fights: number;
}

/**
 * A run's wins and round-limit losses by how long they lasted (bins `step` rounds wide) and how many
 * heroes were left. A loss with every hero dead always leaves none and an error was never fought, so
 * both are left out. A win near the left and the top came fast and cheap.
 */
export function roundsBySurvivors(shapes: readonly FightShape[], step = 5): HeatCell[] {
  const keep: readonly string[] = ['win', 'loss_timeout'];
  const out = new Map<string, HeatCell & { raw: string }>();
  for (const s of shapes) {
    if (!keep.includes(s.outcome) || s.survivors === null) continue;
    const from = Math.floor(s.rounds / step) * step;
    const key = `${s.outcome}\u0000${from}\u0000${s.survivors}`;
    const c = out.get(key) ?? { outcome: name(s.outcome), raw: s.outcome, from, to: from + step, last: s.rounds, survivors: s.survivors, fights: 0 };
    c.fights += s.fights;
    c.last = Math.max(c.last, s.rounds);
    out.set(key, c);
  }
  return [...out.values()]
    .sort((a, b) => rank(a.raw) - rank(b.raw) || a.from - b.from || a.survivors - b.survivors)
    .map(({ raw: _raw, ...c }) => c);
}

/** Damage one run's fights dealt, per outcome, as the query in data/duck.ts returns it. */
export interface DamageStats {
  outcome: string;
  fights: number;
  min: number;
  q1: number;
  median: number;
  q3: number;
  max: number;
  mean: number;
}

/** A box of damage dealt for one row and outcome, ready to draw. */
export interface DamageBox extends Omit<DamageStats, 'outcome'> {
  label: string;
  outcome: string;
}

/** One row's damage boxes in the fixed outcome order, named for display; errors were never fought. */
export function damageBoxes(label: string, stats: readonly DamageStats[]): DamageBox[] {
  return stats
    .filter((s) => s.outcome !== 'error' && s.fights > 0)
    .sort((a, b) => rank(a.outcome) - rank(b.outcome))
    .map((s) => ({ ...s, label, outcome: name(s.outcome) }));
}
