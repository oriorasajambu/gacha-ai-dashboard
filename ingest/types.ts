// Schema v1 as TypeScript. schema/run.v1.schema.json is the contract; these types mirror it so the
// converters and the ingest step are checked by the compiler as well as by Ajv.

export const SCHEMA_ID = 'gacha-ai-bench/run/v1';

/** Which balance-cli mode a run came from. It also fixes which kind of result rows the run holds. */
export type Source = 'rollout' | 'utility-ai' | 'hero-ai';

/** The game's own scenario families (balance-cli's AiFamily). */
export type Family = 'VICTORY' | 'CONSTRAINED' | 'DAMAGE_SCORE' | 'BOSS_POOL' | 'CARRYOVER';
export const FAMILIES: readonly Family[] = [
  'VICTORY',
  'CONSTRAINED',
  'DAMAGE_SCORE',
  'BOSS_POOL',
  'CARRYOVER',
];

/** V, D and R as the game's Outcome type defines them, plus a fight that could not be fought. */
export type Outcome = 'win' | 'loss_dead' | 'loss_timeout' | 'error';

export interface PolicyRef {
  id: string;
  version: string;
  /** Only for a learned policy: the digest of the network or routing file it played. */
  artifact_hash?: string;
}

export interface CellSetRef {
  id: string;
  version: string;
}

export interface GameRef {
  /** The GachaGameKMP commit balance-cli was built from; null when a hand run could not tell. */
  commit: string | null;
  /** SHA-256 of the game's content manifest: the game data hash in the comparability key. */
  data_hash: string;
  content_version?: number | null;
  /** True when the game checkout had uncommitted changes. */
  dirty?: boolean;
}

export interface Origin {
  kind: 'ci' | 'hand';
  workflow_run_id?: string;
  workflow_attempt?: number;
  /** A short fingerprint of the machine; speed ratios are only taken between runs that share it. */
  machine?: string;
}

export interface FightRow {
  cell_id: string;
  family: Family;
  trial: number;
  /** A signed 64-bit seed, kept as a decimal string because JSON numbers lose its low bits. */
  seed: string;
  success: boolean;
  outcome: Outcome;
  rounds: number;
  hp?: number | null;
  survivors?: number | null;
  damage?: number | null;
  pool_progress?: number | null;
  actions?: number | null;
  error_code?: string | null;
}

export interface CellCountRow {
  cell_id: string;
  family: Family;
  fights: number;
  successes: number;
  wins?: number | null;
  mean_rounds?: number | null;
  mean_survivors?: number | null;
}

export interface SpeedRow {
  /** A family name, or "pooled" for all families together. */
  family: string;
  fights: number;
  per_fight_ns: number;
  per_action_ns?: number | null;
  /** Against baseline_policy on the same machine in the same measurement; null when not measured. */
  ratio_per_fight?: number | null;
  ratio_per_action?: number | null;
}

/**
 * One cell's timed parts: the fights in each job the cell was cut into and the nanoseconds balance-cli
 * timed for it, in the same order. Added in schema minor 1, so an older run has none; a cell the
 * sweep fought as one job has one part.
 */
export interface TimedCell {
  cell_id: string;
  fights: number[];
  nanos: number[];
}

export interface SpeedReport {
  method: 'rollout-timing' | 'utility-ai-benchmark';
  machine: string;
  baseline_policy?: PolicyRef | null;
  rows: SpeedRow[];
  /** The timed parts behind the pooled row, for its range (stats/speed.ts). */
  cells?: TimedCell[] | null;
}

export interface RunV1 {
  schema: typeof SCHEMA_ID;
  /** Minor version: a minor bump only adds optional fields. */
  schema_minor: number;
  run_id: string;
  source: Source;
  created_at: string;
  party_policy: PolicyRef;
  enemy_policy: PolicyRef;
  cell_set: CellSetRef;
  seed_root: string;
  game: GameRef;
  /** balance-cli's arguments, without the launcher. */
  command: string[];
  origin: Origin;
  fights?: FightRow[];
  cells?: CellCountRow[];
  speed?: SpeedReport | null;
}

/** What ingest adds about a run once it is accepted: written to runs/index.json, not to Parquet. */
export interface Coverage {
  cells_expected: number;
  cells_present: number;
  fights_expected: number;
  fights_present: number;
  /** fights_present / fights_expected, rounded to 4 places. */
  share: number;
}

export interface IndexEntry {
  run_id: string;
  source: Source;
  rows: 'fights' | 'cells';
  file: string;
  created_at: string;
  ingested_at: string;
  party_policy: PolicyRef;
  enemy_policy: PolicyRef;
  cell_set: CellSetRef & { split: string };
  seed_root: string;
  game: GameRef;
  command: string[];
  origin: Origin;
  coverage: Coverage;
  error_rate: number | null;
  speed: SpeedReport | null;
}

export interface RunIndex {
  schema: 'gacha-ai-bench/index/v1';
  generated_at: string;
  runs: IndexEntry[];
}

export interface LedgerEntry {
  ingested_at: string;
  run_ids: string[];
}

/** Keyed "<workflow run id>/<attempt>", so one sweep cannot be ingested twice. */
export type Ledger = Record<string, LedgerEntry>;
