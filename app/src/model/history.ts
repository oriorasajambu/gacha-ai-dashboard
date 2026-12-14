// Run history as data: one party policy's run groups on one cell set against one enemy policy, oldest
// first, with a marker wherever the game data, the cell set's version or the enemy's version changed, so
// a jump at a marker is not read as the policy getting better or worse.

import type { GroupSummary } from '../../../stats/summary.ts';
import { chronological } from '../../../stats/regression.ts';
import { policyName, type Catalog } from './catalog.ts';
import { shortHash } from './format.ts';

export interface HistoryPoint {
  group: GroupSummary;
  label: string;
  date: Date;
  estimate: number | null;
  low: number | null;
  high: number | null;
  flagged: boolean;
  /** The group this one was checked against, when it has one. */
  previous: string | null;
}

export interface KeyChange {
  /** The point the change shows up at: between it and the one before. */
  index: number;
  date: Date;
  changes: string[];
}

export interface HistoryView {
  points: HistoryPoint[];
  markers: KeyChange[];
  regressions: number;
}

export interface PolicyOption {
  id: string;
  name: string;
  groups: number;
}

/** The party policies with run groups on a cell set (any version) against an enemy policy. */
export function historyPolicies(groups: readonly GroupSummary[], cellSetId: string, enemy: string, catalog: Catalog): PolicyOption[] {
  const byId = new Map<string, PolicyOption>();
  for (const g of groups) {
    if (g.cell_set.id !== cellSetId || g.enemy_policy.id !== enemy) continue;
    const p = byId.get(g.party_policy.id) ?? { id: g.party_policy.id, name: policyName(catalog, g.party_policy.id), groups: 0 };
    p.groups++;
    byId.set(p.id, p);
  }
  return [...byId.values()].sort((x, y) => y.groups - x.groups || x.name.localeCompare(y.name));
}

export function historyView(groups: readonly GroupSummary[], policy: string, cellSetId: string, enemy: string): HistoryView {
  const line = groups
    .filter((g) => g.party_policy.id === policy && g.cell_set.id === cellSetId && g.enemy_policy.id === enemy)
    .sort(chronological);
  const points: HistoryPoint[] = line.map((g) => ({
    group: g,
    label: `${g.party_policy.version} · ${new Date(g.created_at).toISOString().slice(0, 10)}`,
    date: new Date(g.created_at),
    estimate: g.win_rate?.estimate ?? null,
    low: g.win_rate?.low ?? null,
    high: g.win_rate?.high ?? null,
    flagged: g.regression?.flagged === true,
    previous: g.regression?.against ?? null,
  }));
  const markers: KeyChange[] = [];
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1]!, line[i]!];
    const changes: string[] = [];
    if (a.data_hash !== b.data_hash) {
      changes.push(`game data ${a.content_version ?? shortHash(a.data_hash)} → ${b.content_version ?? shortHash(b.data_hash)}`);
    }
    if (a.cell_set.version !== b.cell_set.version) changes.push(`cell set version ${shortHash(a.cell_set.version)} → ${shortHash(b.cell_set.version)}`);
    if (a.enemy_policy.version !== b.enemy_policy.version) changes.push(`enemy version ${a.enemy_policy.version} → ${b.enemy_policy.version}`);
    if (changes.length) markers.push({ index: i, date: new Date(b.created_at), changes });
  }
  return { points, markers, regressions: points.filter((p) => p.flagged).length };
}
