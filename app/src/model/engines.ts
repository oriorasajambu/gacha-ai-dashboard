// Kotlin against Rust as the Speed page shows it: the newest comparison the engines workflow wrote,
// one row per policy pair. Plain functions, tested in Node.

import type { EngineComparison, EnginesFile } from '../../../stats/engines.ts';
import type { TimeRange } from '../../../stats/speed.ts';
import { policyName, type Catalog } from './catalog.ts';

export interface EngineRow {
  label: string;
  enemy: string;
  kotlin: TimeRange;
  rust: TimeRange;
  /** "1.49× faster", "3.40× slower" or "about the same", from Rust's time over Kotlin's. */
  verdict: string;
  /** The ratio's range in the verdict's own terms: "1.46×-1.52×". */
  range: string;
  faster: boolean | null;
  fights: number;
  mismatched: number;
}

export interface EngineView {
  comparison: EngineComparison;
  rows: EngineRow[];
  /** How many older comparisons the file holds besides this one. */
  older: number;
  mismatched: number;
}

const times = (x: number) => `${x.toFixed(2)}×`;

/** Rust's time over Kotlin's, said as how many times faster or slower Rust is, with its range. */
export function verdictOf(ratio: { estimate: number; low: number; high: number }): Pick<EngineRow, 'verdict' | 'range' | 'faster'> {
  const { estimate, low, high } = ratio;
  // A range that holds 1 cannot tell the engines apart, whichever side its estimate fell on.
  if (low <= 1 && high >= 1) return { verdict: 'about the same', range: `${times(low)}-${times(high)} Rust's time over Kotlin's`, faster: null };
  if (estimate < 1) return { verdict: `${times(1 / estimate)} faster`, range: `${times(1 / high)}-${times(1 / low)}`, faster: true };
  return { verdict: `${times(estimate)} slower`, range: `${times(low)}-${times(high)}`, faster: false };
}

export function engineView(file: EnginesFile | null | undefined, catalog: Catalog): EngineView | null {
  const comparison = file?.comparisons[0];
  if (!comparison) return null;
  const rows: EngineRow[] = [];
  for (const p of comparison.pairs) {
    if (!p.time || !p.ratio) continue;
    rows.push({
      label: `${policyName(catalog, p.party.id)} ${p.party.version}`,
      enemy: `${policyName(catalog, p.enemy.id)} ${p.enemy.version}`,
      kotlin: p.time.kotlin,
      rust: p.time.rust,
      ...verdictOf(p.ratio),
      fights: p.fights,
      mismatched: p.mismatched,
    });
  }
  rows.sort((a, b) => a.enemy.localeCompare(b.enemy) || a.kotlin.estimate_ns - b.kotlin.estimate_ns);
  return { comparison, rows, older: file!.comparisons.length - 1, mismatched: rows.reduce((s, r) => s + r.mismatched, 0) };
}
