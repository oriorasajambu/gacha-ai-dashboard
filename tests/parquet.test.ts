import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ingest, INDEX_PATH } from '../ingest/core.ts';
import type { RunIndex } from '../ingest/types.ts';
import { NodeStore, readParquet } from '../scripts/node-store.ts';
import { fixtureDrop, rolloutRuns, testRegistry } from './helpers.ts';

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

async function tempStore() {
  const dir = await mkdtemp(join(tmpdir(), 'bench-data-'));
  dirs.push(dir);
  return { dir, store: new NodeStore(dir) };
}

describe('the data directory', () => {
  it('writes Parquet that reads back exactly, 64-bit seeds included', async () => {
    const { dir, store } = await tempStore();
    const result = await ingest(await fixtureDrop('rollout', 'utility-ai', 'hero-ai'), { store, registry: await testRegistry(), now: '2026-12-14T19:00:00.000Z' });
    expect(result.accepted).toHaveLength(10);
    const index = JSON.parse(await readFile(join(dir, INDEX_PATH), 'utf8')) as RunIndex;

    const runs = await rolloutRuns();
    const fluxion = runs.find((r) => r.party_policy.id === 'fluxion')!;
    const rows = await readParquet(join(dir, index.runs.find((r) => r.run_id === fluxion.run_id)!.file));
    expect(rows).toHaveLength(12);
    expect(rows.map((r) => String(r.seed))).toEqual(fluxion.fights!.map((f) => f.seed));
    expect(rows[0]).toMatchObject({ run_id: fluxion.run_id, cell_id: fluxion.fights![0]!.cell_id, success: fluxion.fights![0]!.success });

    const utility = index.runs.find((r) => r.source === 'utility-ai')!;
    const uRows = await readParquet(join(dir, utility.file));
    expect(String(uRows[0]!.seed)).toBe('-2680453210105980593');

    const hero = index.runs.find((r) => r.source === 'hero-ai')!;
    const hRows = await readParquet(join(dir, hero.file));
    expect(hRows).toHaveLength(51);
    expect(Object.keys(hRows[0]!)).toEqual(['run_id', 'cell_id', 'family', 'fights', 'successes', 'wins', 'mean_rounds', 'mean_survivors']);
  });

  it('refuses a path outside the data directory', async () => {
    const { store } = await tempStore();
    await expect(store.writeText('../escape.txt', 'x')).rejects.toThrow(/outside/);
    await expect(store.writeText('/etc/escape.txt', 'x')).rejects.toThrow(/outside/);
  });
});
