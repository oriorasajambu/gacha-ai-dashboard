// The leaderboard as data: which rows a choice of cell set, enemy and filters shows, in what order,
// with what warnings. Kept apart from React so Gate 2 can check its numbers in Node.

import type { Tuning } from '../../../ingest/registry.ts';
import type { PlayerRating, RatingsFile } from '../../../stats/ratings.ts';
import type { GroupSummary } from '../../../stats/summary.ts';
import { policyName, type Catalog } from './catalog.ts';
import { partyRating } from './ratings.ts';
import { shortHash } from './format.ts';

const SPLIT_ORDER: Record<string, number> = { holdout: 0, custom: 1, calibration: 2 };

export const CALIBRATION_NOTE = 'Policies were tuned on these cells, so their scores here run high. Judge them on a holdout set.';

export interface CellSetOption {
  /** "<id>@<version>": two versions of a cell set are never compared, so each is its own option. */
  key: string;
  id: string;
  version: string;
  name: string;
  split: string;
  /** False for a version the registry no longer describes: its cells were edited since. */
  current: boolean;
  note: string | null;
  groups: number;
}

export const cellSetKey = (g: Pick<GroupSummary, 'cell_set'>): string => `${g.cell_set.id}@${g.cell_set.version}`;

/** Holdout sets first, then custom ones, then calibration sets; within a split, newest version first. */
export function cellSetOptions(groups: readonly GroupSummary[], catalog: Catalog): CellSetOption[] {
  const byKey = new Map<string, CellSetOption>();
  for (const g of groups) {
    const key = cellSetKey(g);
    const known = byKey.get(key);
    if (known) {
      known.groups++;
      continue;
    }
    const def = catalog.cellSets.get(g.cell_set.id);
    const split = g.cell_set.split;
    byKey.set(key, {
      key,
      id: g.cell_set.id,
      version: g.cell_set.version,
      name: def?.name ?? g.cell_set.id,
      split,
      current: def?.version === g.cell_set.version,
      note: split === 'calibration' ? CALIBRATION_NOTE : null,
      groups: 1,
    });
  }
  return [...byKey.values()].sort(
    (a, b) =>
      (SPLIT_ORDER[a.split] ?? 1) - (SPLIT_ORDER[b.split] ?? 1) ||
      a.name.localeCompare(b.name) ||
      Number(b.current) - Number(a.current) ||
      a.version.localeCompare(b.version),
  );
}

export interface EnemyOption {
  id: string;
  name: string;
  versions: string[];
  groups: number;
}

/** The enemy policies fought on one cell set. A different enemy policy is a different board. */
export function enemyOptions(groups: readonly GroupSummary[], cellSet: string, catalog: Catalog): EnemyOption[] {
  const byId = new Map<string, EnemyOption>();
  for (const g of groups) {
    if (cellSetKey(g) !== cellSet) continue;
    const e = byId.get(g.enemy_policy.id) ?? { id: g.enemy_policy.id, name: policyName(catalog, g.enemy_policy.id), versions: [], groups: 0 };
    if (!e.versions.includes(g.enemy_policy.version)) e.versions.push(g.enemy_policy.version);
    e.groups++;
    byId.set(e.id, e);
  }
  for (const e of byId.values()) e.versions.sort();
  return [...byId.values()].sort((a, b) => b.groups - a.groups || a.name.localeCompare(b.name));
}

export type SortKey = 'rating' | 'win_rate' | 'policy' | 'cells' | 'fights' | 'error_rate' | 'mean_rounds' | 'mean_survivors' | 'speed' | 'time';

export interface Filters {
  cellSet: string;
  enemy: string;
  search: string;
  tuning: Tuning | 'all';
  /** A game data hash, 'all', or NEWEST_DATA for whichever is the board's newest. */
  dataHash: string;
  /** A cell family, or 'all' for every cell. */
  family: string;
  sort: SortKey;
  descending: boolean;
}

/**
 * The game data filter that follows the board's newest. A rating or win rate on older game data is not
 * comparable with one on the newest, so a board that opened on all of them could name an old run as its
 * top row after new content had been swept.
 */
export const NEWEST_DATA = 'newest';

export const DEFAULT_FILTERS: Omit<Filters, 'cellSet' | 'enemy'> = {
  search: '',
  tuning: 'all',
  dataHash: NEWEST_DATA,
  family: 'all',
  // Rating first, as the plan has it; a board with no rated row falls back to win rate (Board.sort).
  sort: 'rating',
  descending: true,
};

export interface LeaderRow {
  group: GroupSummary;
  /** Unique on the board: the policy and version, plus whatever tells it apart from a twin row. */
  label: string;
  policy: string;
  tuning: Tuning | null;
  /** The win rate this row shows: overall, or the chosen family's. */
  estimate: number | null;
  low: number | null;
  high: number | null;
  cells: number;
  fights: number;
  /** The party policy's rating in this row's scope (cell set version and game data); null before any. */
  rating: PlayerRating | null;
  /**
   * False when the row was timed on another machine than the board's newest timed row: a time is that
   * machine's, so the board shows only the times it can set side by side.
   */
  timeShown: boolean;
}

export interface DataHashOption {
  hash: string;
  content_version: number | null;
  groups: number;
}

export interface Board {
  rows: LeaderRow[];
  /** Rows the filters hid, so the page can say so rather than look empty. */
  hidden: number;
  families: string[];
  /** Newest first. */
  dataHashes: DataHashOption[];
  /** The game data shown: a hash, or 'all'. NEWEST_DATA is resolved to the hash it stands for. */
  dataHash: string;
  warnings: string[];
  /** The order actually used: rating falls back to win rate while no row has a rating. */
  sort: SortKey;
}

function rowValue(r: LeaderRow, key: SortKey): number | string | null {
  switch (key) {
    case 'rating': return r.rating?.rating ?? null;
    case 'win_rate': return r.estimate;
    case 'policy': return r.label.toLowerCase();
    case 'cells': return r.cells;
    case 'fights': return r.fights;
    case 'error_rate': return r.group.error_rate;
    case 'mean_rounds': return r.group.mean_rounds;
    case 'mean_survivors': return r.group.mean_survivors;
    case 'speed': return r.group.speed?.ratio_per_fight ?? r.group.speed?.ratio_per_action ?? null;
    case 'time': return r.timeShown ? (r.group.speed?.per_fight_ns ?? null) : null;
  }
}

/**
 * Keeps the times of the rows timed on the same machine as the newest timed row and hides the rest, so
 * every time on the board compares with every other. Returns how many it hid.
 */
export function keepOneMachine(rows: LeaderRow[]): number {
  const timed = rows.filter((r) => r.timeShown);
  if (timed.length === 0) return 0;
  const newest = timed.reduce((a, b) => (b.group.created_at > a.group.created_at ? b : a));
  let hidden = 0;
  for (const r of timed) {
    if (r.group.speed!.machine !== newest.group.speed!.machine) {
      r.timeShown = false;
      hidden++;
    }
  }
  return hidden;
}

/** Sorts in place: missing values always last, ties by label so the order never jitters. */
export function sortRows(rows: LeaderRow[], key: SortKey, descending: boolean): LeaderRow[] {
  return rows.sort((a, b) => {
    const x = rowValue(a, key);
    const y = rowValue(b, key);
    if (x === null && y !== null) return 1;
    if (y === null && x !== null) return -1;
    if (x !== null && y !== null && x !== y) {
      const c = typeof x === 'string' ? x.localeCompare(String(y)) : x - (y as number);
      return descending ? -c : c;
    }
    return a.label.localeCompare(b.label);
  });
}

/** Each group's name on a board: the policy and version, plus what tells it apart from a twin. */
export function groupLabels(groups: readonly GroupSummary[], catalog: Catalog): Map<string, string> {
  const base = (g: GroupSummary) => `${policyName(catalog, g.party_policy.id)} ${g.party_policy.version}`;
  const counts = new Map<string, Set<string>>();
  for (const g of groups) counts.set(base(g), (counts.get(base(g)) ?? new Set()).add(g.group_id));
  const out = new Map<string, string>();
  for (const g of groups) {
    let label = base(g);
    if (counts.get(label)!.size > 1) {
      const twins = groups.filter((o) => base(o) === label);
      if (new Set(twins.map((o) => o.enemy_policy.version)).size > 1) label += ` vs ${g.enemy_policy.id} ${g.enemy_policy.version}`;
      if (new Set(twins.map((o) => o.data_hash)).size > 1) label += ` · game ${g.content_version ?? shortHash(g.data_hash)}`;
    }
    out.set(g.group_id, label);
  }
  return out;
}

const onBoardOf = (groups: readonly GroupSummary[], f: Pick<Filters, 'cellSet' | 'enemy'>): GroupSummary[] =>
  groups.filter((g) => cellSetKey(g) === f.cellSet && g.enemy_policy.id === f.enemy);

/**
 * The game data the board's groups were fought on, newest first: by content version, not by run date, so
 * sweeping old content again does not make it the newest. The last run decides only between data of one
 * content version; data with no version comes last.
 */
function dataHashOptions(onBoard: readonly GroupSummary[]): DataHashOption[] {
  const byHash = new Map<string, DataHashOption & { last: string }>();
  for (const g of onBoard) {
    const h = byHash.get(g.data_hash) ?? { hash: g.data_hash, content_version: g.content_version, groups: 0, last: '' };
    h.groups++;
    if (g.created_at > h.last) h.last = g.created_at;
    byHash.set(g.data_hash, h);
  }
  return [...byHash.values()]
    .sort((a, b) => (b.content_version ?? -1) - (a.content_version ?? -1) || b.last.localeCompare(a.last) || a.hash.localeCompare(b.hash))
    .map(({ hash, content_version, groups }) => ({ hash, content_version, groups }));
}

/** The hash, or 'all', that the game data filter stands for on this board. */
export function shownDataHash(groups: readonly GroupSummary[], f: Pick<Filters, 'cellSet' | 'enemy' | 'dataHash'>): string {
  return f.dataHash === NEWEST_DATA ? (dataHashOptions(onBoardOf(groups, f))[0]?.hash ?? 'all') : f.dataHash;
}

export function board(groups: readonly GroupSummary[], catalog: Catalog, f: Filters, ratings: RatingsFile | null = null): Board {
  const onBoard = onBoardOf(groups, f);
  const names = groupLabels(onBoard, catalog);
  const families = [...new Set(onBoard.flatMap((g) => Object.keys(g.by_family)))].sort();
  const dataHash = shownDataHash(groups, f);
  const search = f.search.trim().toLowerCase();
  const rows: LeaderRow[] = [];
  for (const g of onBoard) {
    const tuning = catalog.policies.get(g.party_policy.id)?.tuning ?? null;
    const label = names.get(g.group_id)!;
    if (search && !`${label} ${g.party_policy.id} ${g.run_id}`.toLowerCase().includes(search)) continue;
    if (f.tuning !== 'all' && tuning !== f.tuning) continue;
    if (dataHash !== 'all' && g.data_hash !== dataHash) continue;
    const part = f.family === 'all' ? g.win_rate && { ...g.win_rate, cells: g.cells, fights: g.fights } : g.by_family[f.family];
    if (f.family !== 'all' && !part) continue;
    rows.push({
      group: g,
      label,
      policy: g.party_policy.id,
      tuning,
      estimate: part?.estimate ?? null,
      low: part?.low ?? null,
      high: part?.high ?? null,
      cells: part ? part.cells : g.cells,
      fights: part ? part.fights : g.fights,
      rating: partyRating(ratings, g),
      timeShown: g.speed?.per_fight_ns != null,
    });
  }
  const hiddenTimes = keepOneMachine(rows);
  const sort: SortKey = f.sort === 'rating' && !rows.some((r) => r.rating?.rating != null) ? 'win_rate' : f.sort;
  sortRows(rows, sort, sort === f.sort ? f.descending : true);

  const warnings: string[] = [];
  const shown = rows.map((r) => r.group);
  const enemyVersions = [...new Set(shown.map((g) => g.enemy_policy.version))].sort();
  if (enemyVersions.length > 1) {
    warnings.push(
      `These rows face more than one version of ${policyName(catalog, f.enemy)} (${enemyVersions.join(', ')}). A gap between rows on different versions may come from the enemy, not the policy.`,
    );
  }
  const shownHashes = new Set(shown.map((g) => g.data_hash));
  if (shownHashes.size > 1) {
    warnings.push(
      `These rows were fought on ${shownHashes.size} versions of the game data. Pick one under Game data to compare like with like.`,
    );
  }
  if (hiddenTimes) {
    warnings.push(
      `${hiddenTimes} row${hiddenTimes === 1 ? ' was' : 's were'} timed on another machine than the newest sweep, so ${hiddenTimes === 1 ? 'its time per fight is' : 'their times per fight are'} hidden: a time only compares with times from the same machine. Pick ${hiddenTimes === 1 ? 'its' : 'their'} game data to see ${hiddenTimes === 1 ? 'it' : 'them'}. Time vs Axion compares every row, each with Axion on its own machine.`,
    );
  }
  const partial = shown.filter((g) => g.coverage < 1).length;
  if (partial) warnings.push(`${partial} row${partial === 1 ? ' is' : 's are'} missing some fights of the cell set (see Coverage).`);

  return {
    rows,
    hidden: onBoard.length - rows.length,
    families,
    dataHashes: dataHashOptions(onBoard),
    dataHash,
    warnings,
    sort,
  };
}

/** One point per row and family, for the chart split by family. */
export function familyPoints(rows: readonly LeaderRow[]): { label: string; family: string; estimate: number; low: number; high: number; cells: number; fights: number }[] {
  return rows.flatMap((r) =>
    Object.entries(r.group.by_family).map(([family, s]) => ({ label: r.label, family, estimate: s.estimate, low: s.low, high: s.high, cells: s.cells, fights: s.fights })),
  );
}
