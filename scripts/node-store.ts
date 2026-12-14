// The DataStore on a directory: the data branch's checkout in CI, or a local one. Parquet is written
// with DuckDB, zstd-compressed, from the column lists in ingest/columns.ts.

import { DuckDBInstance } from '@duckdb/node-api';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';
import type { Cell, Table } from '../ingest/columns.ts';
import type { DataStore } from '../ingest/core.ts';

export class NodeStore implements DataStore {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = resolve(dir);
  }

  private path(p: string): string {
    const full = resolve(this.dir, p);
    const rel = relative(this.dir, full);
    if (rel.startsWith('..') || rel === '') throw new Error(`${p} is outside the data directory`);
    return full;
  }

  async readText(p: string): Promise<string | undefined> {
    try {
      return await readFile(this.path(p), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw e;
    }
  }

  async writeText(p: string, text: string): Promise<void> {
    const full = this.path(p);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, text);
  }

  async remove(p: string): Promise<void> {
    await rm(this.path(p), { force: true });
  }

  async list(dir: string): Promise<string[]> {
    const root = this.path(dir);
    try {
      const entries = await readdir(root, { recursive: true, withFileTypes: true });
      return entries
        .filter((e) => e.isFile())
        .map((e) => relative(this.dir, resolve(e.parentPath, e.name)).split(sep).join('/'))
        .sort();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
  }

  readRows(p: string): Promise<Record<string, unknown>[]> {
    return readParquet(this.path(p));
  }

  async writeTable(p: string, table: Table): Promise<void> {
    const full = this.path(p);
    await mkdir(dirname(full), { recursive: true });
    await writeParquet(full, table);
  }
}

export async function writeParquet(file: string, table: Table): Promise<void> {
  const instance = await DuckDBInstance.create(':memory:');
  const conn = await instance.connect();
  try {
    await conn.run(`CREATE TABLE t (${table.columns.map((c) => `"${c.name}" ${c.type}`).join(', ')})`);
    const appender = await conn.createAppender('t');
    for (const row of table.rows) {
      row.forEach((value: Cell, i) => {
        if (value === null) return appender.appendNull();
        switch (table.columns[i]!.type) {
          case 'VARCHAR': return appender.appendVarchar(String(value));
          case 'INTEGER': return appender.appendInteger(Number(value));
          case 'BIGINT': return appender.appendBigInt(BigInt(value as number | bigint));
          case 'BOOLEAN': return appender.appendBoolean(Boolean(value));
          case 'DOUBLE': return appender.appendDouble(Number(value));
        }
      });
      appender.endRow();
    }
    appender.closeSync();
    const target = file.replaceAll("'", "''");
    await conn.run(`COPY (SELECT * FROM t) TO '${target}' (FORMAT parquet, COMPRESSION zstd)`);
  } finally {
    conn.closeSync();
    instance.closeSync();
  }
}

export async function readParquet(file: string): Promise<Record<string, unknown>[]> {
  const instance = await DuckDBInstance.create(':memory:');
  const conn = await instance.connect();
  try {
    const reader = await conn.runAndReadAll(`SELECT * FROM read_parquet('${file.replaceAll("'", "''")}')`);
    return reader.getRowObjects() as Record<string, unknown>[];
  } finally {
    conn.closeSync();
    instance.closeSync();
  }
}

