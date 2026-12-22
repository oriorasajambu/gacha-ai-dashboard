import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildRegistry, parseCellSets, parsePolicies, RegistryError, resolvePolicy } from '../ingest/registry.ts';
import { loadRepoRegistry, ROOT } from '../scripts/cli.ts';

describe('the real registry', () => {
  it('loads, with every policy from Axion to Fluxion and the cell sets', async () => {
    const r = await loadRepoRegistry();
    for (const id of ['axion', 'cypher', 'dexis', 'echelon', 'fluxion', 'run14', 'run17', 'utility', 'hybrid']) {
      expect(r.policies.has(id), id).toBe(true);
    }
    expect([...r.cellSets.keys()]).toEqual(expect.arrayContaining(['ladder', 'utility-holdout', 'utility-calibration', 'hero-reference-300']));
    expect(r.cellSets.get('utility-holdout')!.split).toBe('holdout');
    expect(r.cellSets.get('ladder')!.cells).toHaveLength(19);
  });

  it('knows a policy by its number, codename and code name', async () => {
    const r = await loadRepoRegistry();
    for (const name of ['6', 'Fluxion', 'fluxion', 'LEARNED_V2', 'current']) expect(resolvePolicy(r, name)?.id).toBe('fluxion');
    expect(resolvePolicy(r, '1')?.id).toBe('axion');
    expect(resolvePolicy(r, 'nobody')).toBeUndefined();
  });

  it('pins every learned version to an artifact hash', async () => {
    const r = await loadRepoRegistry();
    for (const p of r.policies.values()) {
      if (p.tuning !== 'learned' || p.versions === 'any') continue;
      for (const v of p.versions) expect(p.artifacts[v], `${p.id} ${v}`).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});

describe('registry checks', () => {
  const policy = (extra: string) => `policies:\n  - { id: p, name: P, tuning: hand_tuned, sides: [party], versions: ["1"]${extra} }\n`;

  it('keeps Fluxion\'s JSON-era routing hash as a former artifact of version 6', async () => {
    const fluxion = (await loadRepoRegistry()).policies.get('fluxion')!;
    expect(fluxion.formerArtifacts?.['6']).toEqual(['d46f14bfe56c86e90feebed78d6687eb38c7862c27ff21c9e6403152686acbb2']);
    expect(fluxion.artifacts['6']).not.toBe(fluxion.formerArtifacts?.['6']?.[0]);
  });

  it('refuses former artifacts for a version with no artifact', () => {
    const text = `policies:\n  - { id: n, name: N, tuning: learned, sides: [party], versions: ["1"], artifacts: { "1": ${'a'.repeat(64)} }, former_artifacts: { "2": [${'b'.repeat(64)}] } }\n`;
    expect(() => parsePolicies(text)).toThrow(/former artifacts/);
  });

  it('refuses a learned policy without an artifact hash', () => {
    expect(() => parsePolicies('policies:\n  - { id: n, name: N, tuning: learned, sides: [party], versions: ["1"] }\n')).toThrow(/artifact hash/);
  });

  it('refuses one alias for two policies', () => {
    const text = 'policies:\n  - { id: a, name: A, tuning: hand_tuned, sides: [party], versions: ["1"], aliases: [x] }\n  - { id: b, name: B, tuning: hand_tuned, sides: [party], versions: ["1"], aliases: [X] }\n';
    expect(() => buildRegistry(parsePolicies(text), new Map())).toThrow(RegistryError);
  });

  it('refuses an unknown side or tuning', () => {
    expect(() => parsePolicies(policy('').replace('[party]', '[middle]'))).toThrow(/sides/);
    expect(() => parsePolicies(policy('').replace('hand_tuned', 'guessed'))).toThrow(/tuning/);
  });

  it('versions a cell set by its contents, so an edit is a new version', async () => {
    const yaml = (trials: number) => `cell_sets:\n  - { id: s, name: S, source: rollout, split: custom, seed_root: "7", trials: ${trials}, cells: [{ id: c, args: [--source, "stage:stage_1_1"] }] }\n`;
    const read = async () => '';
    const a = (await parseCellSets(yaml(4), read)).get('s')!;
    const b = (await parseCellSets(yaml(5), read)).get('s')!;
    expect(a.version).toMatch(/^[0-9a-f]{16}$/);
    expect(a.version).not.toBe(b.version);
  });

  it('refuses a rollout cell that brings its own seed', async () => {
    const yaml = 'cell_sets:\n  - { id: s, name: S, source: rollout, split: custom, seed_root: "7", trials: 4, cells: [{ id: c, args: [--seed, "1"] }] }\n';
    await expect(parseCellSets(yaml, async () => '')).rejects.toThrow(/seed root/);
  });

  it('checks a utility-ai manifest split against the cell set', async () => {
    const manifest = await readFile(join(ROOT, 'registry/cellsets/utility-holdout.json'), 'utf8');
    const yaml = 'cell_sets:\n  - { id: s, name: S, source: utility-ai, split: calibration, manifest: m.json }\n';
    await expect(parseCellSets(yaml, async () => manifest)).rejects.toThrow(/split/);
  });
});
