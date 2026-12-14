import { describe, expect, it } from 'vitest';
import { groupFiles, ingest, INDEX_PATH, LEDGER_PATH, NEEDS_FIXING_INDEX, type InputFile, type NeedsFixingIndex } from '../ingest/core.ts';
import { SUMMARIES_PATH, type Summaries } from '../stats/summary.ts';
import { runIdFor } from '../ingest/run-id.ts';
import type { RunIndex } from '../ingest/types.ts';
import { fixtureDrop, MemoryStore, rolloutRuns, testRegistry } from './helpers.ts';

const NOW = '2026-12-14T19:00:00.000Z';
const LATER = '2026-12-14T20:00:00.000Z';

const allFixtures = () => fixtureDrop('utility-ai', 'hero-ai', 'rollout');

describe('grouping a drop', () => {
  it('gives a stamp its output, a run file stands alone, and the rest is an orphan', () => {
    const files: InputFile[] = [
      { path: 'a/out.csv', text: 'x' },
      { path: 'a/out.csv.bench.json', text: JSON.stringify({ stamp: 'gacha-ai-bench/stamp/v1', output: 'out.csv' }) },
      { path: 'b/run.json', text: JSON.stringify({ schema: 'gacha-ai-bench/run/v1' }) },
      { path: 'c/notes.txt', text: 'hello' },
    ];
    const groups = groupFiles(files);
    expect(groups.map((g) => [g.name, g.files.map((f) => f.path)])).toEqual([
      ['a/out.csv', ['a/out.csv.bench.json', 'a/out.csv']],
      ['b/run', ['b/run.json']],
      ['c/notes.txt', ['c/notes.txt']],
    ]);
  });
});

describe('ingest', () => {
  it('stores every valid run and moves the bad group to needs_fixing with its errors', async () => {
    const store = new MemoryStore();
    const result = await ingest(await allFixtures(), { store, registry: await testRegistry(), now: NOW });
    expect(result.accepted).toHaveLength(10);
    expect(result.rejected.map((r) => r.group)).toEqual(['hero-ai/v4-accept-A-easy.csv']);

    const index = JSON.parse(store.texts.get(INDEX_PATH)!) as RunIndex;
    expect(index.runs).toHaveLength(10);
    expect(index.runs.every((r) => store.tables.has(r.file))).toBe(true);
    const fluxion = index.runs.find((r) => r.party_policy.id === 'fluxion')!;
    expect(fluxion.file).toMatch(/^runs\/rollout-mini\/[0-9a-f]{16}\/fluxion-rollout-mini-[0-9a-f]{12}\.parquet$/);
    expect(fluxion.coverage.share).toBe(1);
    expect(fluxion.cell_set.split).toBe('custom');
    expect(fluxion.ingested_at).toBe(NOW);
    expect(store.tables.get(fluxion.file)!.rows).toHaveLength(12);

    const dir = 'needs_fixing/2026-12-14T19-00-00-000Z/hero-ai_v4-accept-A-easy.csv';
    expect(store.texts.has(`${dir}/hero-ai/v4-accept-A-easy.csv`)).toBe(true);
    expect(store.texts.has(`${dir}/hero-ai/v4-accept-A-easy.csv.bench.json`)).toBe(true);
    const errors = JSON.parse(store.texts.get(`${dir}.errors.json`)!);
    expect(errors.problems[0].check).toBe('convert');
    expect(errors.problems[0].message).toMatch(/HYBRID_CANDIDATE/);
    expect(store.texts.has(LEDGER_PATH)).toBe(false);

    const fixing = JSON.parse(store.texts.get(NEEDS_FIXING_INDEX)!) as NeedsFixingIndex;
    expect(fixing.entries).toEqual([
      {
        dir,
        group: 'hero-ai/v4-accept-A-easy.csv',
        rejected_at: NOW,
        files: ['hero-ai/v4-accept-A-easy.csv', 'hero-ai/v4-accept-A-easy.csv.bench.json'],
        problems: errors.problems,
      },
    ]);

    // One summary per run group; here every run is its own group.
    const summaries = JSON.parse(store.texts.get(SUMMARIES_PATH)!) as Summaries;
    expect(summaries.groups).toHaveLength(10);
    expect(new Set(summaries.groups.map((g) => g.run_id))).toEqual(new Set(index.runs.map((r) => r.run_id)));
    expect(summaries.groups.map((g) => g.group_id)).toEqual(summaries.groups.map((g) => g.group_id).sort());
  });

  it('writes no needs-fixing index when nothing was rejected', async () => {
    const store = new MemoryStore();
    await ingest(await fixtureDrop('rollout'), { store, registry: await testRegistry(), now: NOW });
    expect(store.texts.has(NEEDS_FIXING_INDEX)).toBe(false);
  });

  it('summarizes the newest run of a group and counts the older one', async () => {
    const store = new MemoryStore();
    const registry = await testRegistry();
    const runs = await rolloutRuns();
    const older = runs.find((r) => r.party_policy.id === 'axion')!;
    await ingest([{ path: 'a.json', text: JSON.stringify(older) }], { store, registry, now: NOW });
    // The same setup fought again later on another game commit: a new run in the same group.
    const newer = { ...older, created_at: '2026-12-15T08:00:00.000Z', game: { ...older.game, commit: 'f'.repeat(40) } };
    newer.run_id = await runIdFor(newer);
    const result = await ingest([{ path: 'b.json', text: JSON.stringify(newer) }], { store, registry, now: LATER });
    expect(result.rejected).toEqual([]);
    const summaries = JSON.parse(store.texts.get(SUMMARIES_PATH)!) as Summaries;
    expect(summaries.groups).toHaveLength(1);
    expect(summaries.groups[0]).toMatchObject({ run_id: newer.run_id, runs: 2, created_at: newer.created_at });
  });

  it('refuses the same runs a second time, and takes them with --replace', async () => {
    const store = new MemoryStore();
    const registry = await testRegistry();
    await ingest(await fixtureDrop('rollout'), { store, registry, now: NOW });
    const again = await ingest(await fixtureDrop('rollout'), { store, registry, now: LATER });
    expect(again.accepted).toEqual([]);
    expect(again.rejected[0]!.problems.every((p) => p.check === 'duplicate')).toBe(true);
    expect(again.rejected[0]!.problems[0]!.message).toMatch(/--replace/);

    const replaced = await ingest(await fixtureDrop('rollout'), { store, registry, replace: true, now: LATER });
    expect(replaced.accepted).toHaveLength(3);
    expect(replaced.replaced).toHaveLength(3);
    const index = JSON.parse(store.texts.get(INDEX_PATH)!) as RunIndex;
    expect(index.runs).toHaveLength(3);
    expect(index.runs.every((r) => r.ingested_at === LATER)).toBe(true);
  });

  it('rejects a whole group when one of its runs is bad, so a sweep is never half stored', async () => {
    const files = await fixtureDrop('rollout');
    const answers = files.find((f) => f.path.endsWith('.rollout.jsonl'))!;
    const lines = answers.text.trimEnd().split('\n');
    const last = JSON.parse(lines.at(-1)!);
    last.outcomes = `${last.outcomes.slice(0, -1)}Q`;
    lines[lines.length - 1] = JSON.stringify(last);
    answers.text = `${lines.join('\n')}\n`;
    const store = new MemoryStore();
    const result = await ingest(files, { store, registry: await testRegistry(), now: NOW });
    expect(result.accepted).toEqual([]);
    expect(result.rejected).toHaveLength(1);
    expect(store.texts.has(INDEX_PATH)).toBe(false);
  });

  it('skips a CI drop the ledger has already seen', async () => {
    const store = new MemoryStore();
    const registry = await testRegistry();
    const first = await ingest(await fixtureDrop('rollout'), { store, registry, ledgerKey: '123/1', now: NOW });
    expect(first.accepted).toHaveLength(3);
    const ledger = JSON.parse(store.texts.get(LEDGER_PATH)!);
    expect(ledger['123/1'].run_ids).toEqual(first.accepted);
    const second = await ingest(await fixtureDrop('rollout'), { store, registry, ledgerKey: '123/1', now: LATER });
    expect(second).toEqual({ skipped: true, accepted: [], replaced: [], rejected: [] });
  });

  it('refuses a file nothing claims', async () => {
    const store = new MemoryStore();
    const result = await ingest([{ path: 'notes.txt', text: 'hello' }], { store, registry: await testRegistry(), now: NOW });
    expect(result.rejected[0]!.problems[0]!.message).toMatch(/stamp/);
  });
});

describe('gate 1: hand files and CI files go through the same checks', () => {
  it('accepts a schema v1 run written by hand', async () => {
    const run = (await rolloutRuns()).find((r) => r.party_policy.id === 'dexis')!;
    run.origin = { kind: 'hand', machine: 'laptop' };
    const store = new MemoryStore();
    const result = await ingest([{ path: 'dexis.json', text: JSON.stringify(run, null, 2) }], { store, registry: await testRegistry(), now: NOW });
    expect(result.rejected).toEqual([]);
    expect(result.accepted).toEqual([run.run_id]);
  });

  it('rejects a hand file with a broken run into needs_fixing', async () => {
    const run = (await rolloutRuns()).find((r) => r.party_policy.id === 'dexis')!;
    const text = JSON.stringify({ ...run, fights: run.fights!.map((f) => ({ ...f, success: !f.success })) });
    const store = new MemoryStore();
    const result = await ingest([{ path: 'dexis.json', text }], { store, registry: await testRegistry(), now: NOW });
    expect(result.accepted).toEqual([]);
    expect(result.rejected[0]!.problems.every((p) => p.check === 'integrity')).toBe(true);
    expect([...store.texts.keys()].some((k) => k.startsWith('needs_fixing/') && k.endsWith('.errors.json'))).toBe(true);
  });

  it('accepts a stamp from a CI sweep and keeps its workflow run', async () => {
    const files = await fixtureDrop('rollout');
    const stamp = files.find((f) => f.path.endsWith('.bench.json'))!;
    const parsed = JSON.parse(stamp.text);
    parsed.origin = { kind: 'ci', workflow_run_id: '987654321', workflow_attempt: 1, machine: 'fixture' };
    parsed.game.commit = '2563b64df05f550bbfc42ab5167d73e38c66680a';
    stamp.text = JSON.stringify(parsed);
    const store = new MemoryStore();
    const result = await ingest(files, { store, registry: await testRegistry(), ledgerKey: '987654321/1', now: NOW });
    expect(result.rejected).toEqual([]);
    const index = JSON.parse(store.texts.get(INDEX_PATH)!) as RunIndex;
    expect(index.runs.every((r) => r.origin.kind === 'ci' && r.origin.workflow_run_id === '987654321')).toBe(true);
    expect(index.runs.every((r) => r.game.commit === '2563b64df05f550bbfc42ab5167d73e38c66680a')).toBe(true);
  });
});
