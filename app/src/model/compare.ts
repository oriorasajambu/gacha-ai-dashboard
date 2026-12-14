// Head-to-head as data: which run groups may be picked, whether a pair may be compared at all, and how
// the result is worded. The numbers come from stats/paired.ts; this file decides what the page says.

import type { GroupSummary } from '../../../stats/summary.ts';
import type { Comparison } from '../../../stats/paired.ts';
import { policyName, type Catalog } from './catalog.ts';
import { cellSetKey, groupLabels } from './leaderboard.ts';
import { shortHash } from './format.ts';

export interface Comparability {
  /** Why the pair cannot be compared: a different cell set or enemy policy. Empty when it can. */
  blocks: string[];
  /** Differences the comparison survives but a reader must know: game data, enemy version. */
  warnings: string[];
  /** The key fields both share, listed quietly. */
  matches: string[];
}

const gameLabel = (g: GroupSummary) => `${shortHash(g.data_hash)}${g.content_version === null ? '' : ` (content ${g.content_version})`}`;

export function comparability(a: GroupSummary, b: GroupSummary, catalog: Catalog): Comparability {
  const out: Comparability = { blocks: [], warnings: [], matches: [] };
  if (a.group_id === b.group_id) out.blocks.push('A and B are the same run group. Pick two different ones.');
  const setName = (g: GroupSummary) => `${catalog.cellSets.get(g.cell_set.id)?.name ?? g.cell_set.id} (${shortHash(g.cell_set.version)})`;
  if (cellSetKey(a) !== cellSetKey(b)) {
    out.blocks.push(`They were fought on different cell sets: A on ${setName(a)}, B on ${setName(b)}. Only fights on the same cells and seeds can be paired.`);
  } else {
    out.matches.push(`cell set ${setName(a)}`);
  }
  if (a.enemy_policy.id !== b.enemy_policy.id) {
    out.blocks.push(
      `They faced different enemy policies: A ${policyName(catalog, a.enemy_policy.id)}, B ${policyName(catalog, b.enemy_policy.id)}. A gap would measure the enemies as much as the party.`,
    );
  } else if (a.enemy_policy.version !== b.enemy_policy.version) {
    out.warnings.push(
      `The enemy versions differ: A faced ${policyName(catalog, a.enemy_policy.id)} ${a.enemy_policy.version}, B faced version ${b.enemy_policy.version}. Part of any gap may come from the enemy.`,
    );
  } else {
    out.matches.push(`enemy ${policyName(catalog, a.enemy_policy.id)} ${a.enemy_policy.version}`);
  }
  if (a.data_hash !== b.data_hash) {
    out.warnings.push(`The game data differs: A was fought on ${gameLabel(a)}, B on ${gameLabel(b)}. Part of any gap may come from the game's balance.`);
  } else {
    out.matches.push(`game data ${gameLabel(a)}`);
  }
  return out;
}

export interface PickOption {
  group_id: string;
  label: string;
}

/** The groups on one cell set (id and version) against one enemy policy, any version: the pick lists. */
export function pickOptions(groups: readonly GroupSummary[], cellSet: string, enemy: string, catalog: Catalog): PickOption[] {
  const on = groups.filter((g) => cellSetKey(g) === cellSet && g.enemy_policy.id === enemy);
  const names = groupLabels(on, catalog);
  return on.map((g) => ({ group_id: g.group_id, label: names.get(g.group_id)! })).sort((x, y) => x.label.localeCompare(y.label));
}

/** The default pair: the two groups with the highest win rates on the board. */
export function defaultPair(groups: readonly GroupSummary[], options: readonly PickOption[]): [string, string] | null {
  const ranked = options
    .map((o) => groups.find((g) => g.group_id === o.group_id)!)
    .sort((x, y) => (y.win_rate?.estimate ?? -1) - (x.win_rate?.estimate ?? -1));
  return ranked.length >= 2 ? [ranked[0]!.group_id, ranked[1]!.group_id] : null;
}

/** The headline sentence. "A wins more" only when the whole 95% interval is above zero. */
export function verdictText(c: Comparison, a: string, b: string): string {
  if (c.verdict === 'a') return `${a} wins more than ${b}.`;
  if (c.verdict === 'b') return `${b} wins more than ${a}.`;
  return `No clear difference between ${a} and ${b}.`;
}

/** What a count run cannot show, said instead of showing zeros. */
export function countRunNote(c: Comparison, aCells: boolean, bCells: boolean): string | null {
  if (c.by === 'fight') return null;
  const which = aCells && bCells ? 'Both run groups keep' : aCells ? 'A keeps' : 'B keeps';
  return `${which} only per-cell counts (the hero AI mode), so the two are paired by cell, not by fight. The fight-by-fight agreement table and the kinds of loss need single fights, so they are not shown.`;
}
