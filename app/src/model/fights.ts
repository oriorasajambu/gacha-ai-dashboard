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
