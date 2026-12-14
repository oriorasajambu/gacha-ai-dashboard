// A stamp is the .bench.json written beside a balance-cli output, by `npm run stamp` for a local run
// and by the sweep in CI. balance-cli's own output does not say which game build, data or command made
// it, so the stamp carries that; the converters read both.

import type { GameRef, Origin, Source } from '../ingest/types.ts';

export const STAMP_ID = 'gacha-ai-bench/stamp/v1';
export const STAMP_SUFFIX = '.bench.json';

export interface Stamp {
  stamp: typeof STAMP_ID;
  mode: Source;
  /** The output the stamp describes, relative to the stamp: a file, or a directory for utility-ai. */
  output: string;
  /** balance-cli's arguments, the mode first, without the launcher. */
  args: string[];
  game: GameRef;
  created_at: string;
  origin: Origin;
  /** The registry cell set the output was fought on; the converter infers it when this is missing. */
  cell_set?: string;
  /** For rollout: the jobs file's run plan, written by the sweep (see scripts/sweep.ts). */
  rollout?: RolloutPlan;
}

export interface RolloutPlan {
  /** Rollout arm name to the policies it plays. */
  arms: Record<string, { party: { id: string; version: string; artifact_hash?: string }; enemy: { id: string; version: string; artifact_hash?: string } }>;
}

export class StampError extends Error {}

const SOURCES: readonly Source[] = ['rollout', 'utility-ai', 'hero-ai'];

export function parseStamp(text: string, name: string): Stamp {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new StampError(`${name} is not JSON: ${(e as Error).message}`);
  }
  const s = raw as Partial<Stamp>;
  if (s === null || typeof s !== 'object' || s.stamp !== STAMP_ID) throw new StampError(`${name} is not a ${STAMP_ID} stamp`);
  if (!SOURCES.includes(s.mode as Source)) throw new StampError(`${name}: mode must be one of ${SOURCES.join(', ')}`);
  if (typeof s.output !== 'string' || s.output.length === 0 || s.output.includes('..') || s.output.startsWith('/')) {
    throw new StampError(`${name}: output must name a file or directory beside the stamp`);
  }
  if (!Array.isArray(s.args) || s.args[0] !== s.mode) throw new StampError(`${name}: args must start with the mode, ${String(s.mode)}`);
  if (!s.game || typeof s.game.data_hash !== 'string') throw new StampError(`${name}: game.data_hash is missing`);
  if (!s.origin || (s.origin.kind !== 'ci' && s.origin.kind !== 'hand')) throw new StampError(`${name}: origin.kind is ci or hand`);
  if (typeof s.created_at !== 'string') throw new StampError(`${name}: created_at is missing`);
  return s as Stamp;
}

/** The value of `--name` in balance-cli arguments, or undefined. */
export function option(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const value = args[i + 1];
  return value === undefined || value.startsWith('--') ? undefined : value;
}

export function flag(args: string[], name: string): boolean {
  return args.includes(`--${name}`);
}
