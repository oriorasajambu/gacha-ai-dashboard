import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { convert, ConvertError, parseStamp, type OutputFiles } from '../converters/index.ts';
import { rolloutSeed } from '../ingest/seeds.ts';
import { checkIntegrity, checkRegistry, checkShape } from '../ingest/validate.ts';
import type { RunV1 } from '../ingest/types.ts';
import { FIXTURES, testRegistry } from './helpers.ts';

async function convertFixture(stampPath: string, files: Record<string, string>): Promise<RunV1[]> {
  const registry = await testRegistry();
  const stamp = parseStamp(await readFile(join(FIXTURES, stampPath), 'utf8'), stampPath);
  const out: OutputFiles = new Map();
  for (const [name, path] of Object.entries(files)) out.set(name, await readFile(join(FIXTURES, path), 'utf8'));
  const runs = await convert(stamp, out, registry);
  // Every converted run must pass the same checks ingest runs.
  for (const run of runs) {
    expect(checkShape(JSON.parse(JSON.stringify(run))), run.run_id).toEqual([]);
    expect(checkRegistry(run, registry), run.run_id).toEqual([]);
    expect(await checkIntegrity(run, registry.cellSets.get(run.cell_set.id)), run.run_id).toEqual([]);
  }
  return runs;
}

describe('utility-ai converter, on balance-cli\'s golden output', () => {
  it('turns a screen-only run into one rules-vs-rules run on the screening seed root', async () => {
    const runs = await convertFixture('utility-ai/utility.bench.json', {
      'screening.csv': 'utility-ai/utility/screening.csv',
      'metadata.json': 'utility-ai/utility/metadata.json',
    });
    expect(runs).toHaveLength(1);
    const run = runs[0]!;
    expect(run.source).toBe('utility-ai');
    expect(run.cell_set.id).toBe('utility-golden');
    expect(run.seed_root).toBe('8');
    expect(run.party_policy).toEqual({ id: 'axion', version: '1' });
    expect(run.enemy_policy).toEqual({ id: 'axion', version: '1' });
    expect(run.fights).toHaveLength(3);
    expect(run.fights![0]).toEqual({
      cell_id: 'ordinary', family: 'VICTORY', trial: 0, seed: '-2680453210105980593', success: true, outcome: 'win',
      rounds: 6, hp: 0.9249838906934235, survivors: 5, damage: 1826, pool_progress: 0, actions: 36,
    });
  });

  it('refuses output whose game data differs from the stamp', async () => {
    const registry = await testRegistry();
    const stamp = parseStamp(await readFile(join(FIXTURES, 'utility-ai/utility.bench.json'), 'utf8'), 's');
    stamp.game.data_hash = 'f'.repeat(64);
    const files: OutputFiles = new Map([
      ['screening.csv', await readFile(join(FIXTURES, 'utility-ai/utility/screening.csv'), 'utf8')],
      ['metadata.json', await readFile(join(FIXTURES, 'utility-ai/utility/metadata.json'), 'utf8')],
    ]);
    await expect(convert(stamp, files, registry)).rejects.toThrow(ConvertError);
  });

  it('refuses a CSV whose columns changed', async () => {
    const registry = await testRegistry();
    const stamp = parseStamp(await readFile(join(FIXTURES, 'utility-ai/utility.bench.json'), 'utf8'), 's');
    const csv = (await readFile(join(FIXTURES, 'utility-ai/utility/screening.csv'), 'utf8')).replace('retainedHp', 'hpLeft');
    const files: OutputFiles = new Map([
      ['screening.csv', csv],
      ['metadata.json', await readFile(join(FIXTURES, 'utility-ai/utility/metadata.json'), 'utf8')],
    ]);
    await expect(convert(stamp, files, registry)).rejects.toThrow(/retainedHp/);
  });
});

describe('hero-ai converter, on the game\'s report CSVs', () => {
  it('makes a count run per arm, and finds the cell set from the command', async () => {
    const runs = await convertFixture('hero-ai/ai-acheron-party-floors-300-350.csv.bench.json', {
      'ai-acheron-party-floors-300-350.csv': 'hero-ai/ai-acheron-party-floors-300-350.csv',
    });
    const byParty = Object.fromEntries(runs.map((r) => [r.party_policy.id, r]));
    expect(Object.keys(byParty).sort()).toEqual(['axion', 'dexis', 'utility']);
    expect(byParty.dexis!.party_policy.version).toBe('4');
    expect(byParty.utility!.party_policy.version).toBe('bundled-4');
    for (const r of runs) {
      expect(r.cell_set.id).toBe('hero-reference-300');
      expect(r.enemy_policy).toEqual({ id: 'hybrid', version: '4' });
      expect(r.cells).toHaveLength(51);
      expect(r.fights).toBeUndefined();
    }
    expect(byParty.dexis!.cells![0]).toEqual({
      cell_id: 'floor_300', family: 'VICTORY', fights: 100, successes: 100, wins: 100, mean_rounds: 16.24, mean_survivors: 5,
    });
  });

  it('maps experiment arms to their registered policies', async () => {
    const runs = await convertFixture('hero-ai/ablation-A-stance.csv.bench.json', {
      'ablation-A-stance.csv': 'hero-ai/ablation-A-stance.csv',
    });
    expect(runs.map((r) => `${r.party_policy.id}@${r.party_policy.version}`).sort())
      .toEqual(['dexis@4', 'healer-defensive@4', 'role-healer@bundled-4']);
    expect(runs.every((r) => r.cell_set.id === 'hero-reference-800')).toBe(true);
  });

  it('refuses an arm that plays a tuning from a file no policy names', async () => {
    await expect(convertFixture('hero-ai/v4-accept-A-easy.csv.bench.json', { 'v4-accept-A-easy.csv': 'hero-ai/v4-accept-A-easy.csv' }))
      .rejects.toThrow(/HYBRID_CANDIDATE/);
  });
});

describe('rollout converter', () => {
  it('makes one fight run per policy pair, with seeds derived from the cell set', async () => {
    const runs = await convertFixture('rollout/rollout-mini.rollout.jsonl.bench.json', {
      'rollout-mini.rollout.jsonl': 'rollout/rollout-mini.rollout.jsonl',
    });
    expect(runs.map((r) => r.party_policy.id).sort()).toEqual(['axion', 'dexis', 'fluxion']);
    const fluxion = runs.find((r) => r.party_policy.id === 'fluxion')!;
    expect(fluxion.party_policy.artifact_hash).toBe('d46f14bfe56c86e90feebed78d6687eb38c7862c27ff21c9e6403152686acbb2');
    expect(fluxion.fights).toHaveLength(12);
    expect(fluxion.fights![5]!.cell_id).toBe('stage_5_4_rec');
    expect(fluxion.fights![5]!.seed).toBe(rolloutSeed('7', 1, 1));
    const axion = runs.find((r) => r.party_policy.id === 'axion')!;
    expect(axion.fights!.map((f) => f.outcome).slice(0, 4)).toEqual(['loss_timeout', 'loss_dead', 'loss_dead', 'loss_dead']);
  });

  it('takes speed as a ratio to the rules on the same machine', async () => {
    const runs = await convertFixture('rollout/rollout-mini.rollout.jsonl.bench.json', {
      'rollout-mini.rollout.jsonl': 'rollout/rollout-mini.rollout.jsonl',
    });
    const axion = runs.find((r) => r.party_policy.id === 'axion')!;
    const pooled = axion.speed!.rows.find((r) => r.family === 'pooled')!;
    expect(axion.speed!.method).toBe('rollout-timing');
    expect(axion.speed!.machine).toBe('fixture');
    expect(pooled.ratio_per_fight).toBe(1);
    const dexis = runs.find((r) => r.party_policy.id === 'dexis')!;
    expect(dexis.speed!.baseline_policy).toEqual({ id: 'axion', version: '1' });
    expect(dexis.speed!.rows.find((r) => r.family === 'pooled')!.ratio_per_fight).toBeGreaterThan(0);
  });

  it('refuses an answer for an arm the stamp does not describe', async () => {
    const registry = await testRegistry();
    const stamp = parseStamp(await readFile(join(FIXTURES, 'rollout/rollout-mini.rollout.jsonl.bench.json'), 'utf8'), 's');
    const text = (await readFile(join(FIXTURES, 'rollout/rollout-mini.rollout.jsonl'), 'utf8')).replaceAll('"arm":"dexis.4~hybrid.4"', '"arm":"mystery"');
    await expect(convert(stamp, new Map([['rollout-mini.rollout.jsonl', text]]), registry)).rejects.toThrow(/mystery/);
  });
});
