// The Parquet columns of a stored run. A run holds either fight rows or cell count rows, never both, so
// there are two tables. Every row repeats run_id, so any number of run files can be read as one table.
// The Node writer (scripts/node-store.ts) and the browser writer (phase 2) both build their tables from
// these lists, so a file written by either reads the same.

import type { CellCountRow, FightRow, RunV1 } from './types.ts';

export type ColumnType = 'VARCHAR' | 'INTEGER' | 'BIGINT' | 'BOOLEAN' | 'DOUBLE';
export type Cell = string | number | bigint | boolean | null;

export interface Column {
  name: string;
  type: ColumnType;
}

export const FIGHT_COLUMNS: readonly Column[] = [
  { name: 'run_id', type: 'VARCHAR' },
  { name: 'cell_id', type: 'VARCHAR' },
  { name: 'family', type: 'VARCHAR' },
  { name: 'trial', type: 'INTEGER' },
  { name: 'seed', type: 'BIGINT' },
  { name: 'success', type: 'BOOLEAN' },
  { name: 'outcome', type: 'VARCHAR' },
  { name: 'rounds', type: 'INTEGER' },
  { name: 'hp', type: 'DOUBLE' },
  { name: 'survivors', type: 'INTEGER' },
  { name: 'damage', type: 'BIGINT' },
  { name: 'pool_progress', type: 'DOUBLE' },
  { name: 'actions', type: 'INTEGER' },
  { name: 'error_code', type: 'VARCHAR' },
];

export const CELL_COLUMNS: readonly Column[] = [
  { name: 'run_id', type: 'VARCHAR' },
  { name: 'cell_id', type: 'VARCHAR' },
  { name: 'family', type: 'VARCHAR' },
  { name: 'fights', type: 'INTEGER' },
  { name: 'successes', type: 'INTEGER' },
  { name: 'wins', type: 'INTEGER' },
  { name: 'mean_rounds', type: 'DOUBLE' },
  { name: 'mean_survivors', type: 'DOUBLE' },
];

export interface Table {
  kind: 'fights' | 'cells';
  columns: readonly Column[];
  rows: Cell[][];
}

const big = (v: number | null | undefined): bigint | null => (v === null || v === undefined ? null : BigInt(Math.round(v)));
const opt = <T>(v: T | null | undefined): T | null => (v === undefined ? null : v);

function fightRow(runId: string, f: FightRow): Cell[] {
  return [
    runId, f.cell_id, f.family, f.trial, BigInt(f.seed), f.success, f.outcome, f.rounds,
    opt(f.hp), opt(f.survivors), big(f.damage), opt(f.pool_progress), opt(f.actions), opt(f.error_code),
  ];
}

function cellRow(runId: string, c: CellCountRow): Cell[] {
  return [runId, c.cell_id, c.family, c.fights, c.successes, opt(c.wins), opt(c.mean_rounds), opt(c.mean_survivors)];
}

export function tableOf(run: RunV1): Table {
  if (run.fights) return { kind: 'fights', columns: FIGHT_COLUMNS, rows: run.fights.map((f) => fightRow(run.run_id, f)) };
  return { kind: 'cells', columns: CELL_COLUMNS, rows: (run.cells ?? []).map((c) => cellRow(run.run_id, c)) };
}
