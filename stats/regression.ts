// Regression flags, computed at ingest so they show as soon as a CI run lands. Each run group is compared,
// paired on shared cells and seeds, with the previous run group of the same party policy under the same
// comparability key (cell set id and version, enemy policy id and version, game data hash). Under one key
// the groups differ only in the party policy's version, so the previous group is the version before.
// It is flagged when the whole 95% interval of the difference is below zero.

import type { Interval } from './winrate.ts';
import { compare, pair, pairSeed, type Side } from './paired.ts';
import type { GroupSummary } from './summary.ts';

export interface Regression {
  /** The previous group this one was compared with. */
  against: string;
  by: 'fight' | 'cell';
  cells: number;
  fights: { a: number; b: number };
  /** This group minus the previous one. */
  difference: Interval;
  lower_99: number;
  p_value: number;
  flagged: boolean;
}

type Row = Record<string, unknown>;

/** The comparability key and the party policy: the line of groups a regression is looked for along. */
export function chainKey(g: Pick<GroupSummary, 'party_policy' | 'cell_set' | 'enemy_policy' | 'data_hash'>): string {
  return JSON.stringify([g.party_policy.id, g.cell_set.id, g.cell_set.version, g.enemy_policy.id, g.enemy_policy.version, g.data_hash]);
}

/** Oldest first; a tie keeps a fixed order so the previous group never depends on file order. */
export const chronological = (x: Pick<GroupSummary, 'created_at' | 'group_id'>, y: Pick<GroupSummary, 'created_at' | 'group_id'>) =>
  x.created_at.localeCompare(y.created_at) || x.group_id.localeCompare(y.group_id);

/** Stored rows, fight or count, as head-to-head takes them. */
export function sideOf(kind: 'fights' | 'cells', rows: readonly Row[]): Side {
  if (kind === 'fights') {
    return {
      rows: 'fights',
      fights: rows.map((r) => ({
        cell_id: String(r.cell_id),
        family: String(r.family),
        seed: String(r.seed),
        success: r.success === true,
        outcome: String(r.outcome),
        error_code: r.error_code == null ? null : String(r.error_code),
      })),
    };
  }
  return {
    rows: 'cells',
    cells: rows.map((r) => ({ cell_id: String(r.cell_id), family: String(r.family), fights: Number(r.fights), successes: Number(r.successes) })),
  };
}

/** The group each group is compared with, or none for the first of its line. */
export function previousGroups(groups: readonly GroupSummary[]): Map<string, GroupSummary> {
  const lines = new Map<string, GroupSummary[]>();
  for (const g of groups) lines.set(chainKey(g), [...(lines.get(chainKey(g)) ?? []), g]);
  const previous = new Map<string, GroupSummary>();
  for (const line of lines.values()) {
    line.sort(chronological);
    line.forEach((g, i) => {
      if (i > 0) previous.set(g.group_id, line[i - 1]!);
    });
  }
  return previous;
}

/**
 * Sets each group's regression. Only lines holding a group in `touched` are compared again (all lines
 * when it is left out), since a new group can also become another's previous one.
 */
export async function flagRegressions(
  groups: readonly GroupSummary[],
  rowsOf: (g: GroupSummary) => Promise<readonly Row[]>,
  touched?: ReadonlySet<string>,
): Promise<GroupSummary[]> {
  const previous = previousGroups(groups);
  const touchedLines = touched ? new Set(groups.filter((g) => touched.has(g.group_id)).map(chainKey)) : null;
  const sides = new Map<string, Promise<Side>>();
  const side = (g: GroupSummary) => {
    let s = sides.get(g.group_id);
    if (!s) sides.set(g.group_id, (s = rowsOf(g).then((rows) => sideOf(g.rows, rows))));
    return s;
  };
  const out: GroupSummary[] = [];
  for (const g of groups) {
    if (touchedLines && !touchedLines.has(chainKey(g))) {
      out.push(g);
      continue;
    }
    const prev = previous.get(g.group_id);
    if (!prev) {
      out.push({ ...g, regression: null });
      continue;
    }
    const result = compare(pair(await side(g), await side(prev)), pairSeed(g.group_id, prev.group_id));
    out.push({
      ...g,
      regression: result && {
        against: prev.group_id,
        by: result.by,
        cells: result.cells,
        fights: result.fights,
        difference: result.difference,
        lower_99: result.lower_99,
        p_value: result.p_value,
        flagged: result.difference.high < 0,
      },
    });
  }
  return out;
}
