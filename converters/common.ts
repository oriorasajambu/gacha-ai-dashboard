import type { CellSetDef, Registry } from '../ingest/registry.ts';
import { runIdFor } from '../ingest/run-id.ts';
import { SCHEMA_ID, type CellCountRow, type FightRow, type PolicyRef, type RunV1, type SpeedReport } from '../ingest/types.ts';
import type { Stamp } from './stamp.ts';

/** The files of one output, by their path relative to the output (`trials.csv`, or the file's own name). */
export type OutputFiles = Map<string, string>;

export class ConvertError extends Error {}

/**
 * balance-cli writes plain CSV: no quoting, no commas inside a field (Table.kt and UtilityAiMode.kt).
 * A field with a quote means the format changed, which is a converter failure, not something to guess at.
 */
export function parseCsv(text: string, name: string): Record<string, string>[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n').filter((l) => l.length > 0);
  const header = lines.shift();
  if (header === undefined) throw new ConvertError(`${name} is empty`);
  const columns = header.split(',');
  return lines.map((line, i) => {
    if (line.includes('"')) throw new ConvertError(`${name} line ${i + 2} has a quoted field, which balance-cli never writes`);
    const cells = line.split(',');
    if (cells.length !== columns.length) {
      throw new ConvertError(`${name} line ${i + 2} has ${cells.length} fields; the header has ${columns.length}`);
    }
    return Object.fromEntries(columns.map((c, j) => [c, cells[j]!]));
  });
}

export function requireColumns(rows: Record<string, string>[], columns: string[], name: string): void {
  const first = rows[0];
  if (!first) throw new ConvertError(`${name} has no rows`);
  const missing = columns.filter((c) => !(c in first));
  if (missing.length) throw new ConvertError(`${name} lacks the columns ${missing.join(', ')}; balance-cli's output format may have changed`);
}

export function int(value: string | undefined, what: string): number {
  if (value === undefined || !/^-?\d+$/.test(value)) throw new ConvertError(`${what} is not an integer: ${String(value)}`);
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new ConvertError(`${what} is too large: ${value}`);
  return n;
}

export function num(value: string | undefined, what: string): number {
  const n = Number(value);
  if (value === undefined || value === '' || !Number.isFinite(n)) throw new ConvertError(`${what} is not a number: ${String(value)}`);
  return n;
}

export function bool(value: string | undefined, what: string): boolean {
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new ConvertError(`${what} is not true or false: ${String(value)}`);
}

export function cellSetOf(registry: Registry, stamp: Stamp, infer: () => CellSetDef | undefined): CellSetDef {
  if (stamp.cell_set !== undefined) {
    const set = registry.cellSets.get(stamp.cell_set);
    if (!set) throw new ConvertError(`the stamp names cell set ${stamp.cell_set}, which is not in registry/cellsets.yaml`);
    return set;
  }
  const set = infer();
  if (!set) throw new ConvertError('no cell set in registry/cellsets.yaml matches this output; register it, or name it in the stamp');
  return set;
}

export async function buildRun(parts: {
  source: RunV1['source'];
  stamp: Stamp;
  set: CellSetDef;
  seedRoot: string;
  party: PolicyRef;
  enemy: PolicyRef;
  fights?: FightRow[];
  cells?: CellCountRow[];
  speed?: SpeedReport | null;
}): Promise<RunV1> {
  const run: RunV1 = {
    schema: SCHEMA_ID,
    // Minor 1 added speed.cells, the timed parts behind time per fight's range.
    schema_minor: 1,
    run_id: '',
    source: parts.source,
    created_at: parts.stamp.created_at,
    party_policy: parts.party,
    enemy_policy: parts.enemy,
    cell_set: { id: parts.set.id, version: parts.set.version },
    seed_root: parts.seedRoot,
    game: parts.stamp.game,
    command: parts.stamp.args,
    origin: parts.stamp.origin,
    ...(parts.fights ? { fights: parts.fights } : {}),
    ...(parts.cells ? { cells: parts.cells } : {}),
    ...(parts.speed ? { speed: parts.speed } : {}),
  };
  run.run_id = await runIdFor(run);
  return run;
}
