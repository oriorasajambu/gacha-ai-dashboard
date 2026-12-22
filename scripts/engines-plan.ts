// The engine timing's plan and its bookkeeping, kept apart from the processes so tests run them without
// a game checkout. scripts/engines.ts fights the jobs.

import type { RolloutPlan } from '../converters/stamp.ts';
import type { TimedCell } from '../ingest/types.ts';
import type { EngineName, EnginePair } from '../stats/engines.ts';

/** One rollout answer line, as both engines write it (RolloutMode.kt, `battle::rollout`). */
export interface EngineAnswer {
  id: string;
  arm: string;
  outcomes: string;
  rounds: number[];
  survivors: number[];
  nanos?: number;
}

/**
 * The game moved its networks from `.json` to `.safetensors` (GachaGameKMP #682) after the last Kotlin
 * version. The registry names the new files, so for that checkout each network path that is missing is
 * pointed at the same network's `.json`, which `exists` finds. Nothing else in an arm changes.
 */
export function olderNetworkPaths<T>(value: T, exists: (path: string) => boolean): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      if (v.endsWith('.safetensors') && !exists(v)) {
        const json = `${v.slice(0, -'.safetensors'.length)}.json`;
        if (exists(json)) return json;
      }
      return v;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as T;
}

interface JobLine {
  type: string;
  id: string;
}

/** The jobs whose first trial is 0: one per cell and arm, fought once on each engine before timing. */
export function warmupJobs<T extends JobLine>(jobs: readonly T[]): T[] {
  return jobs.filter((j) => j.id.endsWith('#0'));
}

/** Which engine fights a job first: they take turns, so a machine that slows over the run slows both. */
export function turnOrder(index: number): [EngineName, EngineName] {
  return index % 2 === 0 ? ['kotlin', 'rust'] : ['rust', 'kotlin'];
}

const jobParts = (id: string): { cell: string; start: number } => {
  const m = /^(?:.*\/)?([^/]+)#(\d+)$/.exec(id);
  if (!m) throw new Error(`job id ${id} is not <arm>/<cell id>#<first trial>`);
  return { cell: m[1]!, start: Number(m[2]) };
};

/**
 * Each policy pair's timed parts on both engines, with the fights whose outcome, rounds or survivors
 * differ. `answers` holds every timed job's answer from each engine, keyed by job id.
 */
export function collectPairs(
  plan: RolloutPlan,
  cellOrder: readonly string[],
  answers: Record<EngineName, ReadonlyMap<string, EngineAnswer>>,
): Omit<EnginePair, 'time' | 'ratio'>[] {
  const pairs = new Map<string, Omit<EnginePair, 'time' | 'ratio'> & { cells: Record<EngineName, Map<string, { start: number; fights: number; nanos: number }[]>> }>();
  for (const [id, k] of answers.kotlin) {
    const r = answers.rust.get(id);
    if (!r) throw new Error(`job ${id} has a Kotlin answer and no Rust one`);
    const arm = plan.arms[k.arm];
    if (!arm) throw new Error(`job ${id} plays arm ${k.arm}, which the plan does not hold`);
    if (typeof k.nanos !== 'number' || typeof r.nanos !== 'number') throw new Error(`job ${id} came back without its time; run balance-cli with --timing`);
    if (k.outcomes.length !== r.outcomes.length) throw new Error(`job ${id}: the engines fought ${k.outcomes.length} and ${r.outcomes.length} fights`);
    const key = JSON.stringify([arm.party.id, arm.party.version, arm.enemy.id, arm.enemy.version]);
    const p = pairs.get(key) ?? {
      party: arm.party, enemy: arm.enemy, fights: 0, mismatched: 0, parts: { kotlin: [], rust: [] },
      cells: { kotlin: new Map(), rust: new Map() },
    };
    const n = k.outcomes.length;
    p.fights += n;
    for (let i = 0; i < n; i++) {
      if (k.outcomes[i] !== r.outcomes[i] || k.rounds[i] !== r.rounds[i] || k.survivors[i] !== r.survivors[i]) p.mismatched++;
    }
    const { cell, start } = jobParts(id);
    for (const [engine, a] of [['kotlin', k], ['rust', r]] as const) {
      const list = p.cells[engine].get(cell) ?? [];
      list.push({ start, fights: n, nanos: a.nanos! });
      p.cells[engine].set(cell, list);
    }
    pairs.set(key, p);
  }
  if (answers.rust.size !== answers.kotlin.size) throw new Error('the engines answered different jobs');
  return [...pairs.values()].map(({ cells, ...p }) => {
    const timed = (engine: EngineName): TimedCell[] =>
      cellOrder.filter((c) => cells[engine].has(c)).map((cell_id) => {
        const parts = [...cells[engine].get(cell_id)!].sort((a, b) => a.start - b.start);
        return { cell_id, fights: parts.map((x) => x.fights), nanos: parts.map((x) => x.nanos) };
      });
    return { ...p, parts: { kotlin: timed('kotlin'), rust: timed('rust') } };
  });
}

