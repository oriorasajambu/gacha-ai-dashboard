// Kotlin against Rust: the same jobs fought by two builds of balance-cli, one job at a time and taking
// turns, in one sweep on one machine (scripts/engines.ts). Because each job ran on both engines, their
// timed parts pair up one to one, and the ratio's range redraws those pairs within each cell, as
// time per fight's range does (stats/speed.ts). Computed when the comparison is written; the site
// only reads it.

import type { PolicyRef, TimedCell } from '../ingest/types.ts';
import { seededRng } from './rng.ts';
import { timePerFight, type TimeRange } from './speed.ts';
import { quantile, RESAMPLES } from './winrate.ts';

export const ENGINES_PATH = 'engines/index.json';
export const ENGINE_NAMES = ['kotlin', 'rust'] as const;
export type EngineName = (typeof ENGINE_NAMES)[number];

export interface EngineBuild {
  /** The GachaGameKMP commit balance-cli was built from. */
  commit: string;
  /** The game's own version name at that commit, such as 4.37.1; null when it has none. */
  version: string | null;
}

export interface EnginePair {
  party: PolicyRef;
  enemy: PolicyRef;
  fights: number;
  /** Fights whose outcome, rounds or survivors differ between the engines; 0 when they agree. */
  mismatched: number;
  /** Each engine's timed parts, cell by cell, in the same order: part k of a cell is the same job. */
  parts: Record<EngineName, TimedCell[]>;
  time: Record<EngineName, TimeRange> | null;
  /** Rust's time over Kotlin's: under 1 is faster on Rust. */
  ratio: { estimate: number; low: number; high: number } | null;
}

export interface EngineComparison {
  id: string;
  created_at: string;
  /** The machine fingerprint (scripts/game.ts) and the threads each engine fought on. */
  machine: string;
  threads: number;
  cell_set: { id: string; version: string };
  data_hash: string;
  content_version: number | null;
  engines: Record<EngineName, EngineBuild>;
  origin: { kind: 'ci'; workflow_run_id: string; workflow_attempt: number } | { kind: 'hand' };
  pairs: EnginePair[];
}

export interface EnginesFile {
  schema: 'gacha-ai-bench/engines/v1';
  /** Newest first. */
  comparisons: EngineComparison[];
}

/**
 * Rust's time per fight over Kotlin's, with a 95% range that keeps every cell and redraws each cell's
 * pairs of parts (the same job on both engines) together. Null when the parts do not pair up.
 */
export function engineRatio(kotlin: readonly TimedCell[], rust: readonly TimedCell[], seed: string, resamples = RESAMPLES): EnginePair['ratio'] {
  if (kotlin.length === 0 || kotlin.length !== rust.length) return null;
  const cells = kotlin.map((k, i) => ({ k, r: rust[i]! }));
  for (const { k, r } of cells) {
    if (k.cell_id !== r.cell_id || k.nanos.length !== r.nanos.length || k.fights.some((f, j) => f !== r.fights[j])) return null;
  }
  const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
  const kTotal = sum(cells.map((c) => sum(c.k.nanos)));
  const rTotal = sum(cells.map((c) => sum(c.r.nanos)));
  if (kTotal <= 0) return null;
  const estimate = rTotal / kTotal;
  if (!cells.some((c) => c.k.nanos.length > 1)) return { estimate, low: estimate, high: estimate };
  const rng = seededRng(seed);
  const draws = new Float64Array(resamples);
  for (let b = 0; b < resamples; b++) {
    let kn = 0;
    let rn = 0;
    for (const { k, r } of cells) {
      const n = k.nanos.length;
      for (let j = 0; j < n; j++) {
        const pick = n === 1 ? 0 : rng.int(n);
        kn += k.nanos[pick]!;
        rn += r.nanos[pick]!;
      }
    }
    draws[b] = rn / kn;
  }
  draws.sort();
  return { estimate, low: quantile(draws, 0.025), high: quantile(draws, 0.975) };
}

/** Fills each pair's times and ratio from its parts, seeded with the comparison id and the pair. */
export function summarizePairs(id: string, pairs: Omit<EnginePair, 'time' | 'ratio'>[]): EnginePair[] {
  return pairs.map((p) => {
    const key = `${id}/${p.party.id}@${p.party.version}/${p.enemy.id}@${p.enemy.version}`;
    const kotlin = timePerFight(p.parts.kotlin, `${key}/kotlin`);
    const rust = timePerFight(p.parts.rust, `${key}/rust`);
    return { ...p, time: kotlin && rust ? { kotlin, rust } : null, ratio: engineRatio(p.parts.kotlin, p.parts.rust, `${key}/ratio`) };
  });
}

/** Adds a comparison to the file, newest first; one with the same id replaces the old one. */
export function addComparison(file: EnginesFile | null, comparison: EngineComparison): EnginesFile {
  const rest = (file?.comparisons ?? []).filter((c) => c.id !== comparison.id);
  return { schema: 'gacha-ai-bench/engines/v1', comparisons: [comparison, ...rest].sort((a, b) => b.created_at.localeCompare(a.created_at)) };
}
