import { describe, expect, it } from 'vitest';
import { canonicalJson, sha256Hex, shortHash } from '../ingest/hash.ts';
import { runIdFor } from '../ingest/run-id.ts';
import { rolloutSeed } from '../ingest/seeds.ts';

describe('hashing', () => {
  it('writes canonical JSON with sorted keys and no undefined', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { y: 1, x: 2 }], c: undefined } })).toBe('{"a":{"d":[2,{"x":2,"y":1}]},"b":1}');
  });

  it('hashes with SHA-256', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(await shortHash({ a: 1 })).toHaveLength(16);
  });
});

describe('rollout seeds', () => {
  it('follows seed root x 1e9 + cell x 1e6 + trial, exactly past 2^53', () => {
    expect(rolloutSeed('7', 2, 3)).toBe('7002000003');
    expect(rolloutSeed('2026121401', 18, 199)).toBe('2026121401018000199');
  });

  it('refuses seeds past 64 bits and cells or trials past their room', () => {
    expect(() => rolloutSeed('9300000000', 0, 0)).toThrow(/too large/);
    expect(() => rolloutSeed('7', 1000, 0)).toThrow(/1,000 cells/);
    expect(() => rolloutSeed('7', 0, 1_000_000)).toThrow(/1,000,000 trials/);
  });
});

describe('run ids', () => {
  const base = {
    source: 'rollout' as const,
    party_policy: { id: 'fluxion', version: '6', artifact_hash: 'a'.repeat(64) },
    enemy_policy: { id: 'hybrid', version: '4' },
    cell_set: { id: 'ladder', version: '0123456789abcdef' },
    seed_root: '7',
    game: { commit: 'c'.repeat(40), data_hash: 'd'.repeat(64) },
  };

  it('follows from the setup, so the same setup is the same id', async () => {
    const id = await runIdFor(base);
    expect(id).toMatch(/^fluxion-ladder-[0-9a-f]{12}$/);
    expect(await runIdFor({ ...base })).toBe(id);
  });

  it('changes with the game commit, the data, the enemy and the network', async () => {
    const id = await runIdFor(base);
    expect(await runIdFor({ ...base, game: { ...base.game, commit: 'e'.repeat(40) } })).not.toBe(id);
    expect(await runIdFor({ ...base, game: { ...base.game, data_hash: 'e'.repeat(64) } })).not.toBe(id);
    expect(await runIdFor({ ...base, enemy_policy: { id: 'hybrid', version: '3' } })).not.toBe(id);
    expect(await runIdFor({ ...base, party_policy: { ...base.party_policy, artifact_hash: 'b'.repeat(64) } })).not.toBe(id);
  });
});
