import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { convert, parseStamp, type OutputFiles } from '../converters/index.ts';
import type { Table } from '../ingest/columns.ts';
import type { RunV1 } from '../ingest/types.ts';
import { rowObjects, type DataStore, type InputFile } from '../ingest/core.ts';
import { loadRegistry, type Registry } from '../ingest/registry.ts';
import { readDrop } from '../scripts/ingest.ts';
import { ROOT } from '../scripts/cli.ts';

export const FIXTURES = join(ROOT, 'tests', 'fixtures');

/** The real policies with the tests' cell sets. */
export function testRegistry(): Promise<Registry> {
  return loadRegistry((p) => readFile(p === 'policies.yaml' ? join(ROOT, 'registry', p) : join(FIXTURES, 'registry', p), 'utf8'));
}

export function fixtureDrop(...dirs: string[]): Promise<InputFile[]> {
  return readDrop(dirs.map((d) => join(FIXTURES, d)));
}

/** An in-memory DataStore, so the ingest tests need no disk and no DuckDB. */
export class MemoryStore implements DataStore {
  texts = new Map<string, string>();
  tables = new Map<string, Table>();

  async readText(p: string) {
    return this.texts.get(p);
  }

  async writeText(p: string, text: string) {
    this.texts.set(p, text);
  }

  async writeTable(p: string, table: Table) {
    this.tables.set(p, table);
  }

  async readRows(p: string) {
    const table = this.tables.get(p);
    if (!table) throw new Error(`${p} is not stored`);
    return rowObjects(table);
  }

  async remove(p: string) {
    this.texts.delete(p);
    this.tables.delete(p);
  }

  async list(dir: string) {
    const prefix = `${dir.replace(/\/+$/, '')}/`;
    return [...this.texts.keys(), ...this.tables.keys()].filter((k) => k.startsWith(prefix)).sort();
  }
}

/** The runs the rollout fixture converts to: valid runs that the validate tests then break one way at a time. */
export async function rolloutRuns(): Promise<RunV1[]> {
  const stampName = 'rollout-mini.rollout.jsonl.bench.json';
  const stamp = parseStamp(await readFile(join(FIXTURES, 'rollout', stampName), 'utf8'), stampName);
  const files: OutputFiles = new Map([['rollout-mini.rollout.jsonl', await readFile(join(FIXTURES, 'rollout', 'rollout-mini.rollout.jsonl'), 'utf8')]]);
  return convert(stamp, files, await testRegistry());
}
