// The ingest step, without any file system. It takes the files of one drop (a sweep's outputs, or
// files a person hands in), groups each stamp with its balance-cli output, converts, runs every check,
// and returns what to store and what to send to needs_fixing/. A group is accepted or rejected whole:
// half of a sweep's arms in the store would read as a finished comparison.
//
// Node (scripts/ingest.ts) and, from phase 2, the browser worker give it a DataStore; nothing here
// imports a Node module.

import { convert, ConvertError, parseStamp, STAMP_SUFFIX, StampError, type OutputFiles } from '../converters/index.ts';
import { SUMMARIES_PATH, groupId, newer, summarize, type GroupSummary, type Summaries } from '../stats/summary.ts';
import { flagRegressions } from '../stats/regression.ts';
import { RATINGS_PATH, updateRatings, type RatingsFile } from '../stats/ratings.ts';
import { tableOf, type Table } from './columns.ts';
import type { Registry } from './registry.ts';
import type { IndexEntry, Ledger, RunIndex, RunV1 } from './types.ts';
import { SCHEMA_ID } from './types.ts';
import {
  checkCoverage, checkIntegrity, checkRegistry, checkShape, coverageOf, errorRate, normalizePolicies, type Problem,
} from './validate.ts';

export interface InputFile {
  /** Relative to the drop, with forward slashes. */
  path: string;
  text: string;
}

/** A stamp and the output files it describes, or a schema-v1 JSON file on its own. */
export interface Group {
  name: string;
  files: InputFile[];
  stamp?: InputFile;
  output?: OutputFiles;
  /** A file nothing claims, reported rather than silently dropped. */
  orphan?: boolean;
}

export interface Accepted {
  run: RunV1;
  entry: Omit<IndexEntry, 'ingested_at'>;
  table: Table;
}

export interface Rejected {
  group: string;
  files: InputFile[];
  problems: Problem[];
}

export interface Plan {
  accepted: Accepted[];
  rejected: Rejected[];
  /** Runs already stored that `--replace` will overwrite. */
  replaced: string[];
}

const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '');
const baseOf = (p: string) => p.slice(p.lastIndexOf('/') + 1);

function isRunJson(f: InputFile): boolean {
  if (!f.path.endsWith('.json') || f.path.endsWith(STAMP_SUFFIX) || f.path.endsWith('.errors.json')) return false;
  try {
    const v = JSON.parse(f.text) as { schema?: unknown };
    return v !== null && typeof v === 'object' && v.schema === SCHEMA_ID;
  } catch {
    return false;
  }
}

export function groupFiles(files: InputFile[]): Group[] {
  const groups: Group[] = [];
  const claimed = new Set<string>();
  for (const f of files.filter((x) => x.path.endsWith(STAMP_SUFFIX))) {
    claimed.add(f.path);
    const name = f.path.slice(0, -STAMP_SUFFIX.length);
    let output: string | undefined;
    try {
      output = (JSON.parse(f.text) as { output?: unknown }).output as string | undefined;
    } catch {
      /* parseStamp reports it */
    }
    const members: InputFile[] = [];
    const out: OutputFiles = new Map();
    if (typeof output === 'string' && output.length > 0) {
      const target = dirOf(f.path) + output.replace(/\/+$/, '');
      for (const g of files) {
        if (g.path === target) {
          members.push(g);
          out.set(baseOf(g.path), g.text);
        } else if (g.path.startsWith(`${target}/`)) {
          members.push(g);
          out.set(g.path.slice(target.length + 1), g.text);
        }
      }
    }
    for (const m of members) claimed.add(m.path);
    groups.push({ name, files: [f, ...members], stamp: f, output: out });
  }
  for (const f of files) {
    if (claimed.has(f.path)) continue;
    if (isRunJson(f)) groups.push({ name: f.path.replace(/\.json$/, ''), files: [f] });
    else groups.push({ name: f.path, files: [f], orphan: true });
  }
  return groups;
}

async function runsOf(group: Group, registry: Registry): Promise<{ runs: unknown[]; problems: Problem[] }> {
  if (group.orphan) {
    return { runs: [], problems: [{ check: 'convert', message: `${group.name} has no ${STAMP_SUFFIX} stamp beside it and is not a schema-v1 run; stamp it with npm run stamp` }] };
  }
  if (!group.stamp) {
    return { runs: [JSON.parse(group.files[0]!.text) as unknown], problems: [] };
  }
  try {
    const stamp = parseStamp(group.stamp.text, group.stamp.path);
    if (!group.output || group.output.size === 0) {
      return { runs: [], problems: [{ check: 'convert', message: `${group.stamp.path} names output ${stamp.output}, which is not in the drop` }] };
    }
    return { runs: await convert(stamp, group.output, registry), problems: [] };
  } catch (e) {
    if (e instanceof ConvertError || e instanceof StampError) return { runs: [], problems: [{ check: 'convert', message: e.message }] };
    throw e;
  }
}

export interface PlanOptions {
  registry: Registry;
  /** The index as stored now. */
  index: RunIndex;
  replace: boolean;
}

export async function planIngest(files: InputFile[], options: PlanOptions): Promise<Plan> {
  const { registry, index, replace } = options;
  const stored = new Set(index.runs.map((r) => r.run_id));
  const inDrop = new Set<string>();
  const plan: Plan = { accepted: [], rejected: [], replaced: [] };

  for (const group of groupFiles(files)) {
    const problems: Problem[] = [];
    const accepted: Accepted[] = [];
    const { runs, problems: convertProblems } = await runsOf(group, registry);
    problems.push(...convertProblems);
    for (const value of runs) {
      const shape = checkShape(value);
      const runId = (value as { run_id?: string }).run_id;
      const tag = (p: Problem): Problem => (runId ? { ...p, run_id: runId } : p);
      if (shape.length) {
        problems.push(...shape.map(tag));
        continue;
      }
      const run = value as RunV1;
      const named = normalizePolicies(run, registry);
      const reg = checkRegistry(run, registry);
      const set = registry.cellSets.get(run.cell_set.id);
      const integrity = await checkIntegrity(run, reg.length === 0 ? set : undefined);
      const found = [...named, ...reg, ...integrity];
      if (found.length === 0 && set) {
        if (inDrop.has(run.run_id)) {
          found.push({ check: 'duplicate', message: `${run.run_id} appears twice in this drop` });
        } else if (stored.has(run.run_id) && !replace) {
          found.push({ check: 'duplicate', message: `${run.run_id} is already stored; re-ingest it deliberately with --replace` });
        }
        const coverage = coverageOf(run, set);
        found.push(...checkCoverage(coverage));
        if (found.length === 0) {
          inDrop.add(run.run_id);
          const table = tableOf(run);
          accepted.push({
            run,
            table,
            entry: {
              run_id: run.run_id,
              source: run.source,
              rows: table.kind,
              file: `runs/${set.id}/${set.version}/${run.run_id}.parquet`,
              created_at: run.created_at,
              party_policy: run.party_policy,
              enemy_policy: run.enemy_policy,
              cell_set: { ...run.cell_set, split: set.split },
              seed_root: run.seed_root,
              game: run.game,
              command: run.command,
              origin: run.origin,
              coverage,
              error_rate: errorRate(run),
              speed: run.speed ?? null,
            },
          });
        }
      }
      problems.push(...found.map(tag));
    }
    if (problems.length) {
      for (const a of accepted) inDrop.delete(a.run.run_id);
      plan.rejected.push({ group: group.name, files: group.files, problems });
    } else {
      plan.accepted.push(...accepted);
      plan.replaced.push(...accepted.map((a) => a.run.run_id).filter((id) => stored.has(id)));
    }
  }
  return plan;
}

/** Where ingest keeps its state on the data branch. */
export const INDEX_PATH = 'runs/index.json';
export const LEDGER_PATH = 'runs/.ledger.json';
export const NEEDS_FIXING = 'needs_fixing';

export const NEEDS_FIXING_INDEX = `${NEEDS_FIXING}/index.json`;

export interface DataStore {
  readText(path: string): Promise<string | undefined>;
  writeText(path: string, text: string): Promise<void>;
  writeTable(path: string, table: Table): Promise<void>;
  remove(path: string): Promise<void>;
  /** Every file path under a directory, recursively, relative to the store's root. */
  list(dir: string): Promise<string[]>;
  /** A stored Parquet file's rows, for the regression check against an earlier run. */
  readRows(path: string): Promise<Record<string, unknown>[]>;
}

/** One rejected group as the needs-fixing page lists it. */
export interface NeedsFixingEntry {
  /** The folder holding the rejected files, relative to the data directory. */
  dir: string;
  group: string;
  rejected_at: string;
  files: string[];
  problems: Problem[];
}

export interface NeedsFixingIndex {
  schema: 'gacha-ai-bench/needs-fixing/v1';
  generated_at: string;
  entries: NeedsFixingEntry[];
}

/**
 * Rebuilds needs_fixing/index.json from the folders actually there, so a folder removed once its files
 * were fixed and ingested drops off the list. A static site cannot list a directory, hence the index.
 */
export async function rebuildNeedsFixingIndex(store: DataStore, now: string): Promise<NeedsFixingIndex> {
  const paths = (await store.list(NEEDS_FIXING)).filter((p) => p !== NEEDS_FIXING_INDEX);
  const entries: NeedsFixingEntry[] = [];
  for (const errorsPath of paths.filter((p) => p.endsWith('.errors.json'))) {
    const dir = errorsPath.slice(0, -'.errors.json'.length);
    const text = await store.readText(errorsPath);
    if (text === undefined) continue;
    const errors = JSON.parse(text) as { group: string; rejected_at: string; problems: Problem[] };
    entries.push({
      dir,
      group: errors.group,
      rejected_at: errors.rejected_at,
      files: paths.filter((p) => p.startsWith(`${dir}/`)).map((p) => p.slice(dir.length + 1)).sort(),
      problems: errors.problems,
    });
  }
  entries.sort((a, b) => b.rejected_at.localeCompare(a.rejected_at) || a.dir.localeCompare(b.dir));
  const index: NeedsFixingIndex = { schema: 'gacha-ai-bench/needs-fixing/v1', generated_at: now, entries };
  if (entries.length || (await store.readText(NEEDS_FIXING_INDEX)) !== undefined) {
    await store.writeText(NEEDS_FIXING_INDEX, `${JSON.stringify(index, null, 2)}\n`);
  }
  return index;
}

/** Table rows as objects keyed by column, as Parquet reads back. */
export function rowObjects(table: Table): Record<string, unknown>[] {
  return table.rows.map((row) => Object.fromEntries(table.columns.map((c, i) => [c.name, row[i]])));
}

/**
 * Brings runs/summaries.json up to date for the groups this ingest touched. A group's summary follows
 * its newest run; when the run just stored is older than one already there, only the run count moves.
 * The regression flags of every line a touched group belongs to are worked out again.
 */
async function updateSummaries(store: DataStore, runs: IndexEntry[], accepted: Accepted[], now: string): Promise<{ groups: GroupSummary[]; touched: Set<string> }> {
  const text = await store.readText(SUMMARIES_PATH);
  const stored = text ? (JSON.parse(text) as Summaries).groups : [];
  const byGroup = new Map<string, GroupSummary>(stored.map((g) => [g.group_id, g]));
  const members = new Map<string, IndexEntry[]>();
  for (const e of runs) {
    const id = await groupId(e);
    members.set(id, [...(members.get(id) ?? []), e]);
  }
  for (const a of accepted) {
    const id = await groupId(a.entry);
    const group = members.get(id) ?? [];
    const newest = group.reduce((best, e) => (newer(e, best) ? e : best), group[0]!);
    if (newest.run_id === a.run.run_id) {
      byGroup.set(id, await summarize(newest, rowObjects(a.table), group.length));
    } else {
      const old = byGroup.get(id);
      if (old) byGroup.set(id, { ...old, runs: group.length });
    }
  }
  // The runs just accepted are still in memory; any other group's rows are read back from its Parquet.
  const fresh = new Map(accepted.map((a) => [a.run.run_id, a.table]));
  const files = new Map(runs.map((e) => [e.run_id, e.file]));
  const rowsOf = async (g: GroupSummary) => {
    const table = fresh.get(g.run_id);
    return table ? rowObjects(table) : store.readRows(files.get(g.run_id)!);
  };
  const touched = new Set(await Promise.all(accepted.map((a) => groupId(a.entry))));
  const sorted = [...byGroup.values()].sort((x, y) => x.group_id.localeCompare(y.group_id));
  const groups = await flagRegressions(sorted, rowsOf, touched);
  await store.writeText(SUMMARIES_PATH, `${JSON.stringify({ schema: 'gacha-ai-bench/summaries/v1', generated_at: now, groups } satisfies Summaries, null, 2)}\n`);
  return { groups, touched };
}

/**
 * Rates again every scope (a cell set version on one game data hash) the new runs touched, and any whose
 * anchors the registry has changed since, from the per-cell scores in the summaries.
 */
async function writeRatings(store: DataStore, registry: Registry, groups: GroupSummary[], now: string, touched?: Set<string>): Promise<void> {
  const text = await store.readText(RATINGS_PATH);
  const stored = text ? (JSON.parse(text) as RatingsFile) : null;
  const ratings = updateRatings(groups, (id) => registry.cellSets.get(id)?.anchors ?? [], stored, now, touched);
  await store.writeText(RATINGS_PATH, `${JSON.stringify(ratings, null, 2)}\n`);
}

export function emptyIndex(now: string): RunIndex {
  return { schema: 'gacha-ai-bench/index/v1', generated_at: now, runs: [] };
}

export interface IngestOptions {
  store: DataStore;
  registry: Registry;
  replace?: boolean;
  /** "<workflow run id>/<attempt>" for a CI drop; a hand drop has none. */
  ledgerKey?: string;
  now?: string;
}

export interface IngestResult {
  /** True when the ledger shows this CI drop was already ingested; nothing was written. */
  skipped: boolean;
  accepted: string[];
  replaced: string[];
  rejected: Rejected[];
}

const safeName = (name: string) => name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+/, '');

export async function ingest(files: InputFile[], options: IngestOptions): Promise<IngestResult> {
  const { store, registry } = options;
  const now = options.now ?? new Date().toISOString();
  const ledger = JSON.parse((await store.readText(LEDGER_PATH)) ?? '{}') as Ledger;
  if (options.ledgerKey && ledger[options.ledgerKey]) {
    return { skipped: true, accepted: [], replaced: [], rejected: [] };
  }
  const indexText = await store.readText(INDEX_PATH);
  const index = indexText ? (JSON.parse(indexText) as RunIndex) : emptyIndex(now);
  const plan = await planIngest(files, { registry, index, replace: options.replace ?? false });

  for (const r of plan.rejected) {
    const dir = `${NEEDS_FIXING}/${now.replace(/[:.]/g, '-')}/${safeName(r.group)}`;
    for (const f of r.files) await store.writeText(`${dir}/${f.path}`, f.text);
    await store.writeText(`${dir}.errors.json`, `${JSON.stringify({ group: r.group, rejected_at: now, problems: r.problems }, null, 2)}\n`);
  }

  const byId = new Map(index.runs.map((e) => [e.run_id, e]));
  for (const a of plan.accepted) {
    const old = byId.get(a.run.run_id);
    if (old && old.file !== a.entry.file) await store.remove(old.file);
    await store.writeTable(a.entry.file, a.table);
    byId.set(a.run.run_id, { ...a.entry, ingested_at: now });
  }
  if (plan.accepted.length) {
    const runs = [...byId.values()].sort((x, y) => x.run_id.localeCompare(y.run_id));
    await store.writeText(INDEX_PATH, `${JSON.stringify({ schema: 'gacha-ai-bench/index/v1', generated_at: now, runs } satisfies RunIndex, null, 2)}\n`);
    const { groups, touched } = await updateSummaries(store, runs, plan.accepted.map((a) => ({ ...a, entry: byId.get(a.run.run_id)! })), now);
    await writeRatings(store, registry, groups, now, touched);
  }
  if (plan.rejected.length) await rebuildNeedsFixingIndex(store, now);
  if (options.ledgerKey) {
    ledger[options.ledgerKey] = { ingested_at: now, run_ids: plan.accepted.map((a) => a.run.run_id) };
    await store.writeText(LEDGER_PATH, `${JSON.stringify(ledger, null, 2)}\n`);
  }
  return {
    skipped: false,
    accepted: plan.accepted.map((a) => a.run.run_id),
    replaced: plan.replaced,
    rejected: plan.rejected,
  };
}
