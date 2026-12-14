// A table as plain SQL statements, for the browser writer. DuckDB-Wasm loads its JSON reader as an
// extension over the network, and an Arrow table would need its own BIGINT handling for the seeds, so
// the drop zone inserts literal rows instead: the same statements run in the Node tests, which compare
// the file they make with the one scripts/node-store.ts writes.

import type { Cell, Column, ColumnType, Table } from './columns.ts';

const quote = (text: string) => `'${text.replaceAll("'", "''")}'`;
const ident = (name: string) => `"${name.replaceAll('"', '""')}"`;

export function sqlLiteral(value: Cell, type: ColumnType): string {
  if (value === null) return 'NULL';
  switch (type) {
    case 'VARCHAR':
      return quote(String(value));
    case 'BOOLEAN':
      return value ? 'TRUE' : 'FALSE';
    case 'BIGINT':
      return `${BigInt(value as number | bigint)}::BIGINT`;
    case 'INTEGER': {
      const n = Number(value);
      if (!Number.isInteger(n)) throw new Error(`${String(value)} is not an integer`);
      return `${n}::INTEGER`;
    }
    case 'DOUBLE': {
      const n = Number(value);
      // A non-finite double has no plain literal; the schema never allows one, so this is a bug guard.
      if (!Number.isFinite(n)) throw new Error(`${String(value)} is not a finite number`);
      return `${n}::DOUBLE`;
    }
  }
}

export function createTableSql(name: string, columns: readonly Column[]): string {
  return `CREATE TABLE ${ident(name)} (${columns.map((c) => `${ident(c.name)} ${c.type}`).join(', ')})`;
}

/** INSERT statements of at most `batch` rows each. */
export function insertSql(name: string, table: Table, batch = 500): string[] {
  const out: string[] = [];
  for (let i = 0; i < table.rows.length; i += batch) {
    const values = table.rows
      .slice(i, i + batch)
      .map((row) => `(${row.map((v, j) => sqlLiteral(v, table.columns[j]!.type)).join(', ')})`);
    out.push(`INSERT INTO ${ident(name)} VALUES ${values.join(', ')}`);
  }
  return out;
}

/** COPY to Parquet with the settings the Node writer uses. */
export function copyParquetSql(name: string, file: string): string {
  return `COPY (SELECT * FROM ${ident(name)}) TO ${quote(file)} (FORMAT parquet, COMPRESSION zstd)`;
}
