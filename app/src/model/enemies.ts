// One party policy against each enemy on the same cell set: does a policy that beats Axion's rules hold
// up against the hybrid tuning? Each point is that run group's own stored win rate and interval. The
// enemies are different opponents, so no difference between them is tested here; head-to-head only
// pairs groups that faced the same enemy.

import type { GroupSummary } from '../../../stats/summary.ts';
import type { Tuning } from '../../../ingest/registry.ts';
import { policyName, type Catalog } from './catalog.ts';
import { cellSetKey, shownDataHash, type Filters } from './leaderboard.ts';
import { shortHash } from './format.ts';

export interface EnemyColumn {
  /** "<id>@<version>". */
  key: string;
  label: string;
}

export interface ShiftPoint {
  label: string;
  enemy: string;
  estimate: number;
  low: number;
  high: number;
  cells: number;
  fights: number;
  group_id: string;
}

export interface ShiftRow {
  label: string;
  points: ShiftPoint[];
  /** The lowest estimate minus the highest: how far the policy falls against its hardest enemy. */
  drop: number | null;
}

export interface EnemyShift {
  enemies: EnemyColumn[];
  rows: ShiftRow[];
  /** Rows that faced only one of the enemies, so they have nothing to set beside it. */
  single: string[];
}

const enemyKey = (g: GroupSummary) => `${g.enemy_policy.id}@${g.enemy_policy.version}`;

/**
 * Every run group on the board's cell set, whatever its enemy, grouped by party policy and version (and
 * game data, when the board mixes versions of it). The search, tuning and game data filters apply; the
 * enemy picker does not, since every enemy is the point. The board's enemy comes first.
 */
export function enemyShift(groups: readonly GroupSummary[], catalog: Catalog, f: Filters): EnemyShift {
  const search = f.search.trim().toLowerCase();
  const dataHash = shownDataHash(groups, f);
  const on = groups.filter((g) => {
    if (cellSetKey(g) !== f.cellSet || !g.win_rate) return false;
    if (dataHash !== 'all' && g.data_hash !== dataHash) return false;
    const tuning: Tuning | null = catalog.policies.get(g.party_policy.id)?.tuning ?? null;
    if (f.tuning !== 'all' && tuning !== f.tuning) return false;
    const name = `${policyName(catalog, g.party_policy.id)} ${g.party_policy.version} ${g.party_policy.id}`.toLowerCase();
    return !search || name.includes(search);
  });

  const counts = new Map<string, number>();
  for (const g of on) counts.set(enemyKey(g), (counts.get(enemyKey(g)) ?? 0) + 1);
  const enemies = [...counts.keys()]
    .map((key) => {
      const [id, version] = key.split('@') as [string, string];
      return { key, id, label: `${policyName(catalog, id)} ${version}` };
    })
    .sort((a, b) => Number(b.id === f.enemy) - Number(a.id === f.enemy) || counts.get(b.key)! - counts.get(a.key)! || a.label.localeCompare(b.label))
    .map(({ key, label }) => ({ key, label }));

  const mixedData = new Set(on.map((g) => g.data_hash)).size > 1;
  const byRow = new Map<string, Map<string, GroupSummary>>();
  for (const g of on) {
    const game = mixedData ? ` · game ${g.content_version ?? shortHash(g.data_hash)}` : '';
    const label = `${policyName(catalog, g.party_policy.id)} ${g.party_policy.version}${game}`;
    const row = byRow.get(label) ?? new Map<string, GroupSummary>();
    const known = row.get(enemyKey(g));
    if (!known || g.created_at > known.created_at) row.set(enemyKey(g), g);
    byRow.set(label, row);
  }

  const order = new Map(enemies.map((e, i) => [e.key, i]));
  const rows: ShiftRow[] = [...byRow].map(([label, row]) => {
    const points = [...row]
      .sort(([x], [y]) => order.get(x)! - order.get(y)!)
      .map(([key, g]) => ({
        label,
        enemy: enemies[order.get(key)!]!.label,
        estimate: g.win_rate!.estimate,
        low: g.win_rate!.low,
        high: g.win_rate!.high,
        cells: g.cells,
        fights: g.fights,
        group_id: g.group_id,
      }));
    const est = points.map((p) => p.estimate);
    return { label, points, drop: points.length > 1 ? Math.min(...est) - Math.max(...est) : null };
  });
  // Strongest against the board's enemy first; rows missing it go last.
  const first = enemies[0]?.label;
  const lead = (r: ShiftRow) => r.points.find((p) => p.enemy === first)?.estimate ?? -1;
  rows.sort((a, b) => lead(b) - lead(a) || a.label.localeCompare(b.label));
  return { enemies, rows, single: rows.filter((r) => r.points.length === 1).map((r) => r.label) };
}
