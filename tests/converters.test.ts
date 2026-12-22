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

  it('keeps each job\'s timing, and gives the same run however a cell is cut into jobs', async () => {
    const registry = await testRegistry();
    const stampText = await readFile(join(FIXTURES, 'rollout/rollout-mini.rollout.jsonl.bench.json'), 'utf8');
    const text = await readFile(join(FIXTURES, 'rollout/rollout-mini.rollout.jsonl'), 'utf8');
    // The sweep now cuts a cell into parts: cut each fixture job in two, at its third fight.
    const cut = text.split('\n').filter((l) => l.trim()).flatMap((line) => {
      const a = JSON.parse(line) as Record<string, unknown> & { id: string; outcomes: string; nanos: number };
      const halves = [0, 2].map((from, k) => {
        const to = k === 0 ? 2 : a.outcomes.length;
        const part: Record<string, unknown> = { ...a, id: a.id.replace(/#0$/, `#${from}`), outcomes: a.outcomes.slice(from, to), nanos: k === 0 ? 300 : a.nanos - 300 };
        for (const field of ['rounds', 'survivors', 'deaths', 'dealt', 'taken', 'healed', 'firstKill']) part[field] = (a[field] as number[]).slice(from, to);
        if (a.scored) part.scored = (a.scored as number[]).slice(from, to);
        return JSON.stringify(part);
      });
      // Answers come back in any order across threads; the parts are put back in trial order.
      return halves.reverse();
    }).join('\n');
    const run = async (answers: string) => convert(parseStamp(stampText, 's'), new Map([['rollout-mini.rollout.jsonl', answers]]), registry);
    const whole = await run(text);
    const parts = await run(cut);
    const byPolicy = (runs: RunV1[]) => new Map(runs.map((r) => [r.party_policy.id, r]));
    const [w, p] = [byPolicy(whole), byPolicy(parts)];
    for (const [id, r] of p) {
      const before = w.get(id)!;
      expect(r.run_id).toBe(before.run_id);
      const order = (x: RunV1) => [...x.fights!].sort((m, n) => m.cell_id.localeCompare(n.cell_id) || m.trial - n.trial);
      expect(order(r)).toEqual(order(before));
      const pooled = (x: RunV1) => x.speed!.rows.find((row) => row.family === 'pooled')!;
      expect(pooled(r).per_fight_ns).toBeCloseTo(pooled(before).per_fight_ns, 6);
      expect(pooled(r).ratio_per_fight).toBeCloseTo(pooled(before).ratio_per_fight!, 9);
      expect(checkShape(JSON.parse(JSON.stringify(r)))).toEqual([]);
      expect(await checkIntegrity(r, registry.cellSets.get(r.cell_set.id))).toEqual([]);
    }
    const axion = p.get('axion')!.speed!.cells!;
    expect(axion).toHaveLength(3);
    expect(axion[0]!.fights).toEqual([2, 2]);
    expect(axion[0]!.nanos[0]).toBe(300);
    expect(w.get('axion')!.speed!.cells!.every((c) => c.fights.length === 1)).toBe(true);
  });

  it('refuses timed parts whose fights and timings do not line up', async () => {
    const runs = await convertFixture('rollout/rollout-mini.rollout.jsonl.bench.json', {
      'rollout-mini.rollout.jsonl': 'rollout/rollout-mini.rollout.jsonl',
    });
    const run = structuredClone(runs[0]!);
    run.speed!.cells![0]!.nanos.push(5);
    const registry = await testRegistry();
    expect((await checkIntegrity(run, registry.cellSets.get(run.cell_set.id))).map((x) => x.path)).toEqual(['/speed/cells/0']);
  });

  it('refuses an answer for an arm the stamp does not describe', async () => {
    const registry = await testRegistry();
    const stamp = parseStamp(await readFile(join(FIXTURES, 'rollout/rollout-mini.rollout.jsonl.bench.json'), 'utf8'), 's');
    const text = (await readFile(join(FIXTURES, 'rollout/rollout-mini.rollout.jsonl'), 'utf8')).replaceAll('"arm":"dexis.4~hybrid.4"', '"arm":"mystery"');
    await expect(convert(stamp, new Map([['rollout-mini.rollout.jsonl', text]]), registry)).rejects.toThrow(/mystery/);
  });
});
