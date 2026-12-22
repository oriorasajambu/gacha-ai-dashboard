// Every check a run must pass before it is stored. The same functions run in Node for CI files and in
// the browser worker for dropped files, so a file cannot pass in one place and fail in the other.

import { Ajv2020, type ErrorObject } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import schema from '../schema/run.v1.schema.json' with { type: 'json' };
import { type CellSetDef, type Registry, type Side, resolvePolicy, seedRootName } from './registry.ts';
import { runIdFor } from './run-id.ts';
import type { Coverage, PolicyRef, RunV1 } from './types.ts';

export type Check = 'convert' | 'shape' | 'registry' | 'integrity' | 'duplicate' | 'coverage';

export interface Problem {
  check: Check;
  /** The run the problem is in, when a file holds several. */
  run_id?: string;
  /** A JSON pointer into the run, when the problem is at one place. */
  path?: string;
  message: string;
}

// ajv-formats ships CommonJS; its default export is the plugin function itself under either loader.
const addFormats = ((addFormatsModule as unknown as { default?: unknown }).default ?? addFormatsModule) as (ajv: Ajv2020) => void;
const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, allowUnionTypes: true });
addFormats(ajv);
const validateSchema = ajv.compile(schema);

/** Ajv lists every branch of a oneOf; a reader wants the one that explains the failure. */
function describe(errors: ErrorObject[]): Problem[] {
  const seen = new Set<string>();
  const out: Problem[] = [];
  for (const e of errors) {
    if (e.keyword === 'oneOf' || e.keyword === 'not' || e.keyword === 'if') continue;
    const detail = e.keyword === 'additionalProperties'
      ? `has a field it does not know: ${(e.params as { additionalProperty: string }).additionalProperty}`
      : e.keyword === 'enum'
        ? `must be one of ${(e.params as { allowedValues: unknown[] }).allowedValues.join(', ')}`
        : (e.message ?? 'is not valid');
    const line = `${e.instancePath || '/'} ${detail}`;
    if (seen.has(line)) continue;
    seen.add(line);
    out.push({ check: 'shape', path: e.instancePath || '/', message: line });
  }
  if (out.length === 0 && errors.length > 0) {
    out.push({ check: 'shape', path: '/', message: 'must hold fights for rollout and utility-ai, cells for hero-ai, and never both' });
  }
  return out;
}

export function checkShape(value: unknown): Problem[] {
  return validateSchema(value) ? [] : describe(validateSchema.errors ?? []);
}

/**
 * Rewrites an alias to the policy's own id (Fluxion and 6 are one policy), so everything stored names
 * a policy one way. Returns the problems of names the registry does not know.
 */
export function normalizePolicies(run: RunV1, registry: Registry): Problem[] {
  const problems: Problem[] = [];
  for (const side of ['party_policy', 'enemy_policy'] as const) {
    const ref = run[side];
    const policy = resolvePolicy(registry, ref.id);
    if (!policy) {
      problems.push({ check: 'registry', path: `/${side}/id`, message: `${side} ${ref.id} is not in registry/policies.yaml` });
    } else {
      ref.id = policy.id;
    }
  }
  return problems;
}

function checkPolicy(ref: PolicyRef, side: Side, registry: Registry, field: string): Problem[] {
  const policy = registry.policies.get(ref.id);
  if (!policy) return [];
  const problems: Problem[] = [];
  const at = (path: string, message: string) => problems.push({ check: 'registry', path: `/${field}${path}`, message });
  if (!policy.sides.includes(side)) at('/id', `${policy.id} never plays the ${side} side`);
  if (policy.versions !== 'any' && !policy.versions.includes(ref.version)) {
    at('/version', `${policy.id} has no version ${ref.version}; registered: ${policy.versions.join(', ')}`);
  }
  const expected = policy.artifacts[ref.version];
  const former = policy.formerArtifacts?.[ref.version] ?? [];
  const known = (hash: string) => hash === expected || former.includes(hash);
  if (policy.tuning === 'learned') {
    if (ref.artifact_hash === undefined) {
      at('/artifact_hash', `${policy.id} is learned, so the run must carry the hash of the network it played`);
    } else if (expected !== undefined && !known(ref.artifact_hash)) {
      at('/artifact_hash', `${policy.id} ${ref.version} was registered with artifact ${expected}, not ${ref.artifact_hash}; register a retrained network as a new version`);
    }
  } else if (ref.artifact_hash !== undefined && expected !== undefined && !known(ref.artifact_hash)) {
    at('/artifact_hash', `${policy.id} ${ref.version} carries artifact ${expected}, not ${ref.artifact_hash}`);
  }
  return problems;
}

export function checkRegistry(run: RunV1, registry: Registry): Problem[] {
  const problems = [
    ...checkPolicy(run.party_policy, 'party', registry, 'party_policy'),
    ...checkPolicy(run.enemy_policy, 'enemy', registry, 'enemy_policy'),
  ];
  const set = registry.cellSets.get(run.cell_set.id);
  if (!set) {
    problems.push({ check: 'registry', path: '/cell_set/id', message: `cell set ${run.cell_set.id} is not in registry/cellsets.yaml` });
    return problems;
  }
  const at = (path: string, message: string) => problems.push({ check: 'registry', path, message });
  if (set.source !== run.source) at('/source', `cell set ${set.id} is fought by ${set.source}, not ${run.source}`);
  if (set.version !== run.cell_set.version) {
    at('/cell_set/version', `cell set ${set.id} is at version ${set.version}; this run was fought on ${run.cell_set.version}, so its cells, trials or seeds differ`);
  }
  if (seedRootName(set, run.seed_root) === undefined) {
    at('/seed_root', `cell set ${set.id} has no seed root ${run.seed_root}; it has ${Object.values(set.seed_roots).join(', ')}`);
  }
  const families = new Map(set.cells.map((c) => [c.id, c.family]));
  const rows = run.fights ?? run.cells ?? [];
  const unknown = new Set<string>();
  const wrongFamily = new Set<string>();
  for (const row of rows) {
    const family = families.get(row.cell_id);
    if (family === undefined) unknown.add(row.cell_id);
    else if (family !== row.family) wrongFamily.add(`${row.cell_id} (${row.family}, registered ${family})`);
  }
  if (unknown.size) at('/', `cells not in ${set.id}: ${[...unknown].slice(0, 10).join(', ')}${unknown.size > 10 ? ', …' : ''}`);
  if (wrongFamily.size) at('/', `cells with the wrong family: ${[...wrongFamily].slice(0, 10).join(', ')}`);
  return problems;
}

export async function checkIntegrity(run: RunV1, set: CellSetDef | undefined): Promise<Problem[]> {
  const problems: Problem[] = [];
  const at = (path: string, message: string) => problems.push({ check: 'integrity', path, message });
  const expectedId = await runIdFor(run);
  if (run.run_id !== expectedId) {
    at('/run_id', `run_id must be ${expectedId}, which follows from the run's setup`);
  }
  const rootName = set ? seedRootName(set, run.seed_root) : undefined;
  const trials = set && rootName ? set.trials[rootName] : undefined;
  if (run.fights) {
    const seen = new Set<string>();
    let duplicates = 0;
    run.fights.forEach((f, i) => {
      const key = `${f.cell_id}\u0000${f.trial}`;
      if (seen.has(key)) duplicates++;
      seen.add(key);
      if (trials !== undefined && f.trial >= trials) at(`/fights/${i}/trial`, `trial ${f.trial} is past the cell set's ${trials} trials`);
      if (f.outcome === 'error' && f.success) at(`/fights/${i}/success`, 'a fight that errored cannot be a success');
      if (f.outcome !== 'error' && f.error_code) at(`/fights/${i}/error_code`, 'only an errored fight carries an error code');
      if (f.family === 'VICTORY' && f.success !== (f.outcome === 'win')) {
        at(`/fights/${i}/success`, 'in a VICTORY cell, success is the win');
      }
    });
    if (duplicates) at('/fights', `${duplicates} fights repeat a cell and trial already in the run`);
  }
  if (run.cells) {
    const seen = new Set<string>();
    run.cells.forEach((c, i) => {
      if (seen.has(c.cell_id)) at(`/cells/${i}/cell_id`, `${c.cell_id} is listed twice`);
      seen.add(c.cell_id);
      if (c.successes > c.fights) at(`/cells/${i}/successes`, 'more successes than fights');
      if (c.wins != null && c.wins > c.fights) at(`/cells/${i}/wins`, 'more wins than fights');
      if (trials !== undefined && c.fights > trials) at(`/cells/${i}/fights`, `more fights than the cell set's ${trials} trials`);
    });
  }
  run.speed?.cells?.forEach((c, i) => {
    if (c.fights.length !== c.nanos.length) at(`/speed/cells/${i}`, `${c.cell_id} has ${c.fights.length} timed parts but ${c.nanos.length} timings`);
  });
  return problems;
}

export function coverageOf(run: RunV1, set: CellSetDef): Coverage {
  const rootName = seedRootName(set, run.seed_root);
  const trials = rootName ? (set.trials[rootName] ?? 0) : 0;
  const cells = new Set<string>();
  let fights = 0;
  for (const f of run.fights ?? []) {
    cells.add(f.cell_id);
    fights++;
  }
  for (const c of run.cells ?? []) {
    cells.add(c.cell_id);
    fights += c.fights;
  }
  const expected = set.cells.length * trials;
  return {
    cells_expected: set.cells.length,
    cells_present: cells.size,
    fights_expected: expected,
    fights_present: fights,
    share: expected === 0 ? 0 : Math.round((fights / expected) * 10_000) / 10_000,
  };
}

export function checkCoverage(coverage: Coverage): Problem[] {
  if (coverage.fights_present > coverage.fights_expected) {
    return [{ check: 'coverage', message: `${coverage.fights_present} fights, more than the ${coverage.fights_expected} the cell set holds` }];
  }
  return [];
}

export function errorRate(run: RunV1): number | null {
  if (!run.fights) return null;
  return run.fights.filter((f) => f.outcome === 'error').length / run.fights.length;
}
