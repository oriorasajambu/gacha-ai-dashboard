import { describe, expect, it } from 'vitest';
import { runIdFor } from '../ingest/run-id.ts';
import type { RunV1 } from '../ingest/types.ts';
import { checkCoverage, checkIntegrity, checkRegistry, checkShape, coverageOf, normalizePolicies } from '../ingest/validate.ts';
import { rolloutRuns, testRegistry } from './helpers.ts';

async function fluxionRun(): Promise<RunV1> {
  const run = (await rolloutRuns()).find((r) => r.party_policy.id === 'fluxion')!;
  return structuredClone(run);
}

describe('shape', () => {
  it('accepts a converted run as it would be written to a hand file', async () => {
    expect(checkShape(JSON.parse(JSON.stringify(await fluxionRun())))).toEqual([]);
  });

  it('names the missing field and the bad value', async () => {
    const run = JSON.parse(JSON.stringify(await fluxionRun()));
    delete run.seed_root;
    run.fights[0].outcome = 'draw';
    const problems = checkShape(run);
    expect(problems.every((p) => p.check === 'shape')).toBe(true);
    expect(problems.map((p) => p.message).join('\n')).toMatch(/seed_root/);
    expect(problems.some((p) => p.path === '/fights/0/outcome')).toBe(true);
  });

  it('refuses a run with both fight rows and cell counts', async () => {
    const run = JSON.parse(JSON.stringify(await fluxionRun()));
    run.cells = [];
    expect(checkShape(run)).not.toEqual([]);
  });

  it('refuses a seed written as a number, which would lose its low bits', async () => {
    const run = JSON.parse(JSON.stringify(await fluxionRun()));
    run.fights[0].seed = 7000000000;
    expect(checkShape(run).some((p) => p.path === '/fights/0/seed')).toBe(true);
  });
});

describe('registry', () => {
  it('rewrites an alias to the policy id', async () => {
    const run = await fluxionRun();
    run.party_policy.id = 'LEARNED_V2';
    expect(normalizePolicies(run, await testRegistry())).toEqual([]);
    expect(run.party_policy.id).toBe('fluxion');
  });

  it('refuses an unknown policy', async () => {
    const run = await fluxionRun();
    run.party_policy.id = 'zephyr';
    expect(normalizePolicies(run, await testRegistry())[0]!.message).toMatch(/zephyr/);
  });

  it('refuses a learned policy that played another network', async () => {
    const run = await fluxionRun();
    run.party_policy.artifact_hash = '0'.repeat(64);
    expect(checkRegistry(run, await testRegistry()).map((p) => p.path)).toEqual(['/party_policy/artifact_hash']);
  });

  it('accepts the hash a version had before the game re-encoded its networks', async () => {
    const registry = await testRegistry();
    const run = await fluxionRun();
    const stored = run.party_policy.artifact_hash!;
    const fluxion = registry.policies.get('fluxion')!;
    fluxion.formerArtifacts = { '6': [stored] };
    fluxion.artifacts['6'] = 'e'.repeat(64);
    expect(checkRegistry(run, registry)).toEqual([]);
    fluxion.formerArtifacts = {};
    expect(checkRegistry(run, registry).map((p) => p.path)).toEqual(['/party_policy/artifact_hash']);
  });

  it('refuses a learned policy with no network hash', async () => {
    const run = await fluxionRun();
    delete run.party_policy.artifact_hash;
    expect(checkRegistry(run, await testRegistry())[0]!.message).toMatch(/learned/);
  });

  it('refuses a policy on a side it never plays', async () => {
    const run = await fluxionRun();
    run.enemy_policy = { id: 'dexis', version: '4' };
    expect(checkRegistry(run, await testRegistry()).some((p) => p.path === '/enemy_policy/id')).toBe(true);
  });

  it('refuses a run fought on an older version of the cell set', async () => {
    const run = await fluxionRun();
    run.cell_set.version = '0000000000000000';
    expect(checkRegistry(run, await testRegistry()).map((p) => p.path)).toEqual(['/cell_set/version']);
  });

  it('refuses cells the set does not have, and families that differ', async () => {
    const run = await fluxionRun();
    run.fights![0]!.cell_id = 'stage_99_1';
    run.fights![4]!.family = 'BOSS_POOL';
    const messages = checkRegistry(run, await testRegistry()).map((p) => p.message).join('\n');
    expect(messages).toMatch(/stage_99_1/);
    expect(messages).toMatch(/wrong family/);
  });

  it('refuses an unregistered seed root', async () => {
    const run = await fluxionRun();
    run.seed_root = '8';
    expect(checkRegistry(run, await testRegistry()).map((p) => p.path)).toEqual(['/seed_root']);
  });
});

describe('integrity', () => {
  const set = async () => (await testRegistry()).cellSets.get('rollout-mini');

  it('passes a converted run', async () => {
    expect(await checkIntegrity(await fluxionRun(), await set())).toEqual([]);
  });

  it('refuses a run_id that does not follow from the setup', async () => {
    const run = await fluxionRun();
    run.game.data_hash = 'a'.repeat(64);
    const problems = await checkIntegrity(run, await set());
    expect(problems.map((p) => p.path)).toEqual(['/run_id']);
    expect(problems[0]!.message).toContain(await runIdFor(run));
  });

  it('counts fights that repeat a cell and trial', async () => {
    const run = await fluxionRun();
    run.fights!.push({ ...run.fights![0]! });
    expect((await checkIntegrity(run, await set())).map((p) => p.message)).toEqual(['1 fights repeat a cell and trial already in the run']);
  });

  it('refuses a VICTORY success that is not the win', async () => {
    const run = await fluxionRun();
    const i = run.fights!.findIndex((f) => f.family === 'VICTORY');
    run.fights![i]!.success = !run.fights![i]!.success;
    expect((await checkIntegrity(run, await set())).map((p) => p.path)).toEqual([`/fights/${i}/success`]);
  });

  it('refuses an errored fight counted as a success, and trials past the set', async () => {
    const run = await fluxionRun();
    run.fights![1]! = { ...run.fights![1]!, family: 'DAMAGE_SCORE', outcome: 'error', success: true, error_code: 'Boom' };
    run.fights![2]!.trial = 4;
    const paths = (await checkIntegrity(run, await set())).map((p) => p.path);
    expect(paths).toContain('/fights/1/success');
    expect(paths).toContain('/fights/2/trial');
  });
});

describe('coverage', () => {
  it('reports what share of the set a run covers', async () => {
    const registry = await testRegistry();
    const run = await fluxionRun();
    run.fights = run.fights!.slice(0, 6);
    expect(coverageOf(run, registry.cellSets.get('rollout-mini')!)).toEqual({
      cells_expected: 3, cells_present: 2, fights_expected: 12, fights_present: 6, share: 0.5,
    });
  });

  it('refuses more fights than the set holds', () => {
    expect(checkCoverage({ cells_expected: 3, cells_present: 3, fights_expected: 12, fights_present: 13, share: 1.0833 })).toHaveLength(1);
  });
});
