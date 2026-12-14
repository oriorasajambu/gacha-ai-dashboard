// DuckDB-Wasm, which runs in its own Web Worker. The site's tables:
//   runs            one row per stored run, from runs/index.json
//   speed_reports   one row per run and family of its speed report
//   fight_results   every fight-row Parquet file, registered by URL and read on demand
//   cell_counts     every count-row Parquet file (the hero AI mode), the same way
// Parquet is fetched by HTTP range requests only when a query reads it, so the leaderboard, which
// reads runs/summaries.json, never waits for it.

import * as duckdb from '@duckdb/duckdb-wasm';
import type { DamageStats, FightShape } from '../model/fights.ts';
import ehWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url';
import mvpWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url';
import ehWasm from '@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url';
import mvpWasm from '@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url';
import { CELL_COLUMNS, FIGHT_COLUMNS, type Column, type Table } from '../../../ingest/columns.ts';
import { createTableSql, insertSql } from '../../../ingest/sql.ts';
import type { IndexEntry, RunIndex } from '../../../ingest/types.ts';
import type { Side } from '../../../stats/paired.ts';
import { sideOf } from '../../../stats/regression.ts';

let instance: Promise<duckdb.AsyncDuckDB> | undefined;

/** One database per page (or per worker), started on first use. */
export function getDb(): Promise<duckdb.AsyncDuckDB> {
  instance ??= (async () => {
    const bundle = await duckdb.selectBundle({
      mvp: { mainModule: mvpWasm, mainWorker: mvpWorker },
      eh: { mainModule: ehWasm, mainWorker: ehWorker },
    });
    const worker = new Worker(bundle.mainWorker!, { type: 'classic' });
    const db = new duckdb.AsyncDuckDB(new duckdb.ConsoleLogger(duckdb.LogLevel.WARNING), worker);
    await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
    return db;
  })();
  return instance;
}

const RUN_COLUMNS: Column[] = [
  { name: 'run_id', type: 'VARCHAR' },
  { name: 'source', type: 'VARCHAR' },
  { name: 'rows', type: 'VARCHAR' },
  { name: 'file', type: 'VARCHAR' },
  { name: 'created_at', type: 'VARCHAR' },
  { name: 'party_id', type: 'VARCHAR' },
  { name: 'party_version', type: 'VARCHAR' },
  { name: 'enemy_id', type: 'VARCHAR' },
  { name: 'enemy_version', type: 'VARCHAR' },
  { name: 'cell_set_id', type: 'VARCHAR' },
  { name: 'cell_set_version', type: 'VARCHAR' },
  { name: 'split', type: 'VARCHAR' },
  { name: 'data_hash', type: 'VARCHAR' },
  { name: 'content_version', type: 'INTEGER' },
  { name: 'game_commit', type: 'VARCHAR' },
  { name: 'coverage', type: 'DOUBLE' },
  { name: 'error_rate', type: 'DOUBLE' },
];

const SPEED_COLUMNS: Column[] = [
  { name: 'run_id', type: 'VARCHAR' },
  { name: 'method', type: 'VARCHAR' },
  { name: 'machine', type: 'VARCHAR' },
  { name: 'baseline_id', type: 'VARCHAR' },
  { name: 'family', type: 'VARCHAR' },
  { name: 'fights', type: 'INTEGER' },
  { name: 'per_fight_ns', type: 'DOUBLE' },
  { name: 'per_action_ns', type: 'DOUBLE' },
  { name: 'ratio_per_fight', type: 'DOUBLE' },
  { name: 'ratio_per_action', type: 'DOUBLE' },
];

function runsTable(runs: readonly IndexEntry[]): Table {
  return {
    kind: 'cells',
    columns: RUN_COLUMNS,
    rows: runs.map((r) => [
      r.run_id, r.source, r.rows, r.file, r.created_at, r.party_policy.id, r.party_policy.version,
      r.enemy_policy.id, r.enemy_policy.version, r.cell_set.id, r.cell_set.version, r.cell_set.split,
      r.game.data_hash, r.game.content_version ?? null, r.game.commit, r.coverage.share, r.error_rate,
    ]),
  };
}

function speedTable(runs: readonly IndexEntry[]): Table {
  return {
    kind: 'cells',
    columns: SPEED_COLUMNS,
    rows: runs.flatMap((r) =>
      (r.speed?.rows ?? []).map((s) => [
        r.run_id, r.speed!.method, r.speed!.machine, r.speed!.baseline_policy?.id ?? null, s.family, s.fights,
        s.per_fight_ns, s.per_action_ns ?? null, s.ratio_per_fight ?? null, s.ratio_per_action ?? null,
      ]),
    ),
  };
}

const quote = (s: string) => `'${s.replaceAll("'", "''")}'`;

async function fill(conn: duckdb.AsyncDuckDBConnection, name: string, table: Table): Promise<void> {
  await conn.query(`DROP TABLE IF EXISTS ${name}`);
  await conn.query(createTableSql(name, table.columns));
  for (const sql of insertSql(name, table)) await conn.query(sql);
}

/** A view over every Parquet file of one kind; an empty table of the same columns when there are none. */
async function parquetView(db: duckdb.AsyncDuckDB, conn: duckdb.AsyncDuckDBConnection, name: string, columns: readonly Column[], files: string[]): Promise<void> {
  await conn.query(`DROP VIEW IF EXISTS ${name}`);
  await conn.query(`DROP TABLE IF EXISTS ${name}`);
  if (files.length === 0) {
    await conn.query(createTableSql(name, columns));
    return;
  }
  for (const f of files) await db.registerFileURL(f, new URL(f, location.href).href, duckdb.DuckDBDataProtocol.HTTP, false);
  // Every file of one kind has the same columns (ingest/columns.ts), so binding the view reads only the
  // first file's footer; the rest are fetched when a query reaches them.
  await conn.query(`CREATE VIEW ${name} AS SELECT * FROM read_parquet([${files.map(quote).join(', ')}])`);
}

const built = new WeakMap<RunIndex, Promise<duckdb.AsyncDuckDB>>();

/** The four tables for this run index, built once; a new index (after a drop) builds them again. */
export function ensureTables(index: RunIndex): Promise<duckdb.AsyncDuckDB> {
  let p = built.get(index);
  if (!p) {
    p = loadTables(index);
    built.set(index, p);
    // A failed build is tried again next time rather than remembered.
    p.catch(() => built.delete(index));
  }
  return p;
}

/** Builds the four tables from the run index. Safe to call again after a drop. */
export async function loadTables(index: RunIndex | null): Promise<duckdb.AsyncDuckDB> {
  const db = await getDb();
  const conn = await db.connect();
  try {
    const runs = index?.runs ?? [];
    await fill(conn, 'runs', runsTable(runs));
    await fill(conn, 'speed_reports', speedTable(runs));
    await parquetView(db, conn, 'fight_results', FIGHT_COLUMNS, runs.filter((r) => r.rows === 'fights').map((r) => r.file));
    await parquetView(db, conn, 'cell_counts', CELL_COLUMNS, runs.filter((r) => r.rows === 'cells').map((r) => r.file));
  } finally {
    await conn.close();
  }
  return db;
}

export type Row = Record<string, unknown>;

/** Runs a query and returns plain rows, with 64-bit integers turned into numbers or strings. */
export async function query(db: duckdb.AsyncDuckDB, sql: string): Promise<Row[]> {
  const conn = await db.connect();
  try {
    const table = await conn.query(sql);
    return table.toArray().map((r) => {
      const o = r.toJSON() as Row;
      for (const [k, v] of Object.entries(o)) {
        if (typeof v === 'bigint') o[k] = Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
      }
      return o;
    });
  } finally {
    await conn.close();
  }
}

export interface CellDetail {
  cell_id: string;
  family: string;
  fights: number;
  successes: number;
  /** Outcome counts: only a fight run has them. */
  wins: number | null;
  dead: number | null;
  timeout: number | null;
  errors: number | null;
  mean_rounds: number | null;
  mean_survivors: number | null;
}

/** Per-cell numbers of one run, read from its own Parquet file only. */
export async function runCells(entry: IndexEntry): Promise<CellDetail[]> {
  const db = await getDb();
  await db.registerFileURL(entry.file, new URL(entry.file, location.href).href, duckdb.DuckDBDataProtocol.HTTP, false);
  const file = quote(entry.file);
  const rows =
    entry.rows === 'fights'
      ? await query(db, `
          SELECT cell_id, family, count(*) AS fights, sum(success::INTEGER) AS successes,
                 sum((outcome = 'win')::INTEGER) AS wins, sum((outcome = 'loss_dead')::INTEGER) AS dead,
                 sum((outcome = 'loss_timeout')::INTEGER) AS timeout, sum((outcome = 'error')::INTEGER) AS errors,
                 avg(rounds) AS mean_rounds, avg(survivors) AS mean_survivors
          FROM read_parquet(${file}) GROUP BY cell_id, family ORDER BY cell_id`)
      : await query(db, `
          SELECT cell_id, family, fights, successes, NULL AS wins, NULL AS dead, NULL AS timeout, NULL AS errors,
                 mean_rounds, mean_survivors
          FROM read_parquet(${file}) ORDER BY cell_id`);
  return rows as unknown as CellDetail[];
}

/** One fight run's fights grouped by how they ended, how long they lasted and who was left: a few hundred rows. */
export async function runFightShapes(entry: IndexEntry): Promise<FightShape[]> {
  if (entry.rows !== 'fights') return [];
  const db = await getDb();
  await db.registerFileURL(entry.file, new URL(entry.file, location.href).href, duckdb.DuckDBDataProtocol.HTTP, false);
  const rows = await query(db, `
    SELECT outcome, rounds, survivors, count(*) AS fights
    FROM read_parquet(${quote(entry.file)}) GROUP BY outcome, rounds, survivors ORDER BY outcome, rounds, survivors`);
  return rows as unknown as FightShape[];
}

/** Damage dealt by one fight run's fights, summed up per outcome as a box: a handful of rows. */
export async function runDamage(entry: IndexEntry): Promise<DamageStats[]> {
  if (entry.rows !== 'fights') return [];
  const db = await getDb();
  await db.registerFileURL(entry.file, new URL(entry.file, location.href).href, duckdb.DuckDBDataProtocol.HTTP, false);
  const rows = await query(db, `
    SELECT outcome, count(*) AS fights, min(damage)::DOUBLE AS min, quantile_cont(damage, 0.25) AS q1, median(damage)::DOUBLE AS median,
           quantile_cont(damage, 0.75) AS q3, max(damage)::DOUBLE AS max, avg(damage) AS mean
    FROM read_parquet(${quote(entry.file)}) WHERE damage IS NOT NULL AND outcome <> 'error' GROUP BY outcome`);
  return rows as unknown as DamageStats[];
}

/** One run's rows as head-to-head pairs them: each fight's cell, seed and outcome, or a count run's cells. */
export async function runSide(entry: IndexEntry): Promise<Side> {
  const db = await getDb();
  await db.registerFileURL(entry.file, new URL(entry.file, location.href).href, duckdb.DuckDBDataProtocol.HTTP, false);
  const file = quote(entry.file);
  const rows =
    entry.rows === 'fights'
      ? await query(db, `SELECT cell_id, family, seed, success, outcome, error_code FROM read_parquet(${file})`)
      : await query(db, `SELECT cell_id, family, fights, successes FROM read_parquet(${file})`);
  return sideOf(entry.rows, rows);
}
