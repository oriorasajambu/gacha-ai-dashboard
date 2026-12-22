import { describe, expect, it } from 'vitest';
import type { Registry } from '../ingest/registry.ts';
import { rolloutSeed } from '../ingest/seeds.ts';
import type { GameRef } from '../ingest/types.ts';
import { embeddedSha256, partStarts, planSweep, stringifyJobLine, SweepError, type SweepOptions } from '../scripts/sweep-plan.ts';
import { rolloutRuns, testRegistry } from './helpers.ts';

const GAME: GameRef = { commit: null, data_hash: '53b24f56bc0289e0d8e6d4b8815a566ddb51a2d7e03b82bb26fa25e79ba94a34', content_version: 182 };

const text = (s: string) => new TextEncoder().encode(s);

/** A `.safetensors` file with no tensors whose `policy` metadata holds `policy`. */
function safetensors(policy: object): Uint8Array {
  const header = text(JSON.stringify({ __metadata__: { policy: JSON.stringify(policy) } }));
  const out = new Uint8Array(8 + header.length);
  new DataView(out.buffer).setBigUint64(0, BigInt(header.length), true);
  out.set(header, 8);
  return out;
}

/** The Fluxion hash the rollout fixture's stamp carries: it was written before the game's safetensors. */
const FIXTURE_FLUXION = 'd46f14bfe56c86e90feebed78d6687eb38c7862c27ff21c9e6403152686acbb2';

/**
 * The tests never read the game checkout, so the learned policies' network files are stand-ins: each
 * policy is pointed at a stand-in whose embedded hash is the one registered. Fluxion is registered with
 * the fixture's hash, so the plan's run ids are the converter's.
 */
async function registryWithStandIns(): Promise<{ registry: Registry; readGame: (p: string) => Promise<Uint8Array> }> {
  const registry = await testRegistry();
  registry.policies.get('fluxion')!.artifacts['6'] = FIXTURE_FLUXION;
  const files = new Map<string, string>();
  for (const policy of registry.policies.values()) {
    if (policy.tuning !== 'learned' || !policy.artifact) continue;
    const version = Object.keys(policy.artifacts)[0]!;
    const file = `stand-ins/${policy.id}.json`;
    policy.artifact = { file: `{game}/${file}`, digest: 'embedded' };
    files.set(file, JSON.stringify({ sha256: policy.artifacts[version] }));
  }
  const readGame = async (p: string) => {
    const found = files.get(p);
    if (found === undefined) throw new Error(`no stand-in for ${p}`);
    return text(found);
  };
  return { registry, readGame };
}

async function options(overrides: Partial<SweepOptions> = {}): Promise<SweepOptions> {
  const { registry, readGame } = await registryWithStandIns();
  return { registry, readGame, cellSet: 'rollout-mini', game: GAME, gameDir: '/work/game', stored: new Set(), ...overrides };
}

describe('planning a sweep', () => {
  it('plans the cell set\'s own sweep, with the run ids the converter will give', async () => {
    const plan = await planSweep(await options());
    expect(plan.pairs.map((p) => `${p.party.id}@${p.party.version}~${p.enemy.id}@${p.enemy.version}`))
      .toEqual(['axion@1~hybrid@4', 'dexis@4~hybrid@4', 'fluxion@6~hybrid@4']);
    expect(plan.fights).toBe(3 * 3 * 4);
    const converted = (await rolloutRuns()).map((r) => r.run_id).sort();
    expect(plan.pairs.map((p) => p.run_id).sort()).toEqual(converted);
    expect(plan.pairs[2]!.party.artifact_hash).toBe(FIXTURE_FLUXION);
  });

  it('writes arms with the game path and version filled in, and jobs with the derived seeds', async () => {
    const plan = await planSweep(await options());
    const arms = plan.lines.filter((l) => (l as { type: string }).type === 'arm') as Record<string, unknown>[];
    expect(arms.map((a) => a.name)).toEqual(['axion.1~hybrid.4', 'dexis.4~hybrid.4', 'fluxion.6~hybrid.4']);
    const fluxion = arms[2]!;
    expect(fluxion.partyLearned).toBe('/work/game/core/content/src/commonMain/resources/policies/networks/run14_iter900.safetensors');
    expect(fluxion.aiPolicy).toBe(4);
    expect(fluxion.enemySelector).toBe('HYBRID');
    const jobs = plan.lines.filter((l) => (l as { type: string }).type === 'job') as { id: string; seeds: string[]; args: string[] }[];
    // Four trials a cell, so each trial is its own timed part.
    expect(jobs).toHaveLength(9 * 4);
    expect(jobs.slice(4, 8).map((j) => j.id)).toEqual([0, 1, 2, 3].map((t) => `axion.1~hybrid.4/stage_5_4_rec#${t}`));
    expect(jobs.slice(4, 8).flatMap((j) => j.seeds)).toEqual([0, 1, 2, 3].map((t) => rolloutSeed('7', 1, t)));
    expect(plan.plan.arms['fluxion.6~hybrid.4']!.party.id).toBe('fluxion');
  });

  it('gives a routed policy one arm per game mode it plays differently', async () => {
    const opts = await options();
    const set = opts.registry.cellSets.get('rollout-mini')!;
    set.cells = set.cells.map((c) => (c.id === 'tower_120' ? { ...c, mode: 'gauntlet' } : c));
    const plan = await planSweep({ ...opts, party: ['fluxion'] });
    const arms = plan.lines.filter((l) => (l as { type: string }).type === 'arm') as Record<string, unknown>[];
    expect(arms.map((a) => a.name)).toEqual(['fluxion.6~hybrid.4', 'fluxion.6~hybrid.4~1']);
    expect(arms[1]!.partyLearnedStances).toBeNull();
    expect(Object.values(plan.plan.arms).every((a) => a.party.id === 'fluxion')).toBe(true);
    expect(plan.pairs).toHaveLength(1);
  });

  it('skips a pair already stored', async () => {
    const first = await planSweep(await options());
    const plan = await planSweep(await options({ stored: new Set([first.pairs[0]!.run_id]) }));
    expect(plan.skipped.map((p) => p.party.id)).toEqual(['axion']);
    expect(plan.pairs).toHaveLength(2);
    expect(plan.fights).toBe(2 * 3 * 4);
  });

  it('refuses a pair whose sides set the same field two ways', async () => {
    await expect(planSweep(await options({ party: ['cypher'], enemies: ['hybrid@4'] }))).rejects.toThrow(/aiPolicy/);
  });

  it('refuses a learned policy when the game ships another network', async () => {
    const opts = await options();
    const readGame = async (p: string) => (p.includes('fluxion') ? text(JSON.stringify({ sha256: 'f'.repeat(64) })) : opts.readGame(p));
    await expect(planSweep({ ...opts, readGame })).rejects.toThrow(/register the new network as a new version/);
  });

  it('accepts a former artifact hash only when asked, for an older game checkout', async () => {
    const opts = await options();
    const former = 'e'.repeat(64);
    opts.registry.policies.get('fluxion')!.formerArtifacts = { '6': [former] };
    const readGame = async (p: string) => (p.includes('fluxion') ? text(JSON.stringify({ sha256: former })) : opts.readGame(p));
    await expect(planSweep({ ...opts, readGame })).rejects.toThrow(/register the new network/);
    const plan = await planSweep({ ...opts, readGame, formerArtifacts: true });
    // The run is still named by the registered hash, so both engines plan the same pairs.
    expect(plan.pairs[2]!.party.artifact_hash).toBe(FIXTURE_FLUXION);
  });

  it('reads a network\'s own hash from a safetensors header as from a JSON network', async () => {
    const sha = 'c'.repeat(64);
    expect(embeddedSha256(safetensors({ version: 5, sha256: sha }))).toBe(sha);
    expect(embeddedSha256(text(JSON.stringify({ version: 5, sha256: sha })))).toBe(sha);
    expect(() => embeddedSha256(safetensors({ version: 5 }).subarray(0, 12))).toThrow(SweepError);
    const opts = await options();
    const readGame = async (p: string) => (p.includes('echelon') ? safetensors({ sha256: 'f'.repeat(64) }) : opts.readGame(p));
    await expect(planSweep({ ...opts, party: ['echelon'], readGame })).rejects.toThrow(/register the new network/);
  });

  it('refuses unknown names, wrong sides, missing versions and non-rollout sets', async () => {
    await expect(planSweep(await options({ party: ['zephyr'] }))).rejects.toThrow(SweepError);
    await expect(planSweep(await options({ party: ['hybrid@4'] }))).rejects.toThrow(/never plays the party side/);
    await expect(planSweep(await options({ party: ['utility'] }))).rejects.toThrow(/name the version/);
    await expect(planSweep(await options({ cellSet: 'hero-reference-300' }))).rejects.toThrow(/npm run stamp/);
  });
});

describe('timed parts', () => {
  it('cuts a cell into eight parts that cover every trial once', () => {
    expect(partStarts(200)).toEqual([0, 25, 50, 75, 100, 125, 150, 175]);
    // An uneven count leaves a shorter last part, never a missing trial.
    expect(partStarts(30)).toEqual([0, 4, 8, 12, 16, 20, 24, 28]);
    expect(partStarts(4)).toEqual([0, 1, 2, 3]);
    expect(partStarts(1)).toEqual([0]);
  });
});

describe('the jobs file', () => {
  it('writes 64-bit seeds as exact JSON numbers', () => {
    const line = stringifyJobLine({ type: 'job', id: 'a/c#0', arm: 'a', seeds: ['-9223372036854775808', '7000000003000001'], args: [] });
    expect(line).toBe('{"type":"job","id":"a/c#0","arm":"a","seeds":[-9223372036854775808,7000000003000001],"args":[]}');
    expect(stringifyJobLine({ type: 'arm', name: 'a' })).toBe('{"type":"arm","name":"a"}');
  });
});
