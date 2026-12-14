// What the pages need to know about policies and cell sets. The registry satisfies it; a page can also
// run with an empty catalog (the registry failed to load), and then shows ids instead of names.

import type { Tuning } from '../../../ingest/registry.ts';

export interface Catalog {
  policies: ReadonlyMap<string, { name: string; tuning: Tuning }>;
  cellSets: ReadonlyMap<string, { name: string; split: string; version: string; anchors?: readonly CatalogAnchor[] }>;
}

export interface CatalogAnchor {
  policy: string;
  version: string;
  rating: number | null;
  fixed: boolean;
}

export const EMPTY_CATALOG: Catalog = { policies: new Map(), cellSets: new Map() };

export const TUNING_LABELS: Record<Tuning, string> = {
  hand_tuned: 'Hand-tuned',
  learned: 'Learned',
  profile: 'Utility profile',
  arm: 'Hero AI arm',
};

export function policyName(catalog: Catalog, id: string): string {
  return catalog.policies.get(id)?.name ?? id;
}
