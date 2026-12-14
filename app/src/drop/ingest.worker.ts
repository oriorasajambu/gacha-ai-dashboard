// The browser's ingest: the one ingest module, run in a worker on the files dropped in local mode,
// writing Parquet through DuckDB-Wasm into the data folder the user picked.

import type { Table } from '../../../ingest/columns.ts';
import { ingest, type IngestResult, type InputFile } from '../../../ingest/core.ts';
import { copyParquetSql, createTableSql, insertSql } from '../../../ingest/sql.ts';
import { getDb, query } from '../data/duck.ts';
import { readRegistry } from '../data/site.ts';
import { FsStore } from './fs-store.ts';

export interface IngestRequest {
  files: InputFile[];
  dir: FileSystemDirectoryHandle;
  replace: boolean;
  /** The page's address, which the registry's files are relative to. */
  base: string;
}

export type IngestReply = { ok: true; result: IngestResult } | { ok: false; error: string };

let serial = 0;

async function toParquet(table: Table): Promise<Uint8Array> {
  const db = await getDb();
  const conn = await db.connect();
  const name = `drop_${++serial}`;
  const file = `${name}.parquet`;
  try {
    await conn.query(createTableSql(name, table.columns));
    for (const sql of insertSql(name, table)) await conn.query(sql);
    await conn.query(copyParquetSql(name, file));
    return await db.copyFileToBuffer(file);
  } finally {
    await conn.query(`DROP TABLE IF EXISTS ${name}`).catch(() => undefined);
    await db.dropFile(file).catch(() => undefined);
    await conn.close();
  }
}

/** Reads a stored run back, for the regression check against the previous version. */
async function fromParquet(bytes: Uint8Array): Promise<Record<string, unknown>[]> {
  const db = await getDb();
  const file = `read_${++serial}.parquet`;
  await db.registerFileBuffer(file, bytes);
  try {
    return await query(db, `SELECT * FROM read_parquet('${file}')`);
  } finally {
    await db.dropFile(file).catch(() => undefined);
  }
}

const reply = (message: IngestReply) => (self as unknown as { postMessage(m: IngestReply): void }).postMessage(message);

self.onmessage = async (event: MessageEvent<IngestRequest>) => {
  try {
    const { files, dir, replace, base } = event.data;
    const registry = await readRegistry(base);
    const result = await ingest(files, { store: new FsStore(dir, toParquet, fromParquet), registry, replace });
    reply({ ok: true, result });
  } catch (e) {
    reply({ ok: false, error: e instanceof Error ? e.message : String(e) });
  }
};
