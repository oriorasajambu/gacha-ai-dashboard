// Names people read in the pickers. Hashes and version strings stay available in tooltips, but the
// label itself is the plain name, with a version only where two options would otherwise read the same.

import type { CellSetOption, EnemyOption } from './leaderboard.ts';

const SPLIT_SHORT: Record<string, string> = { holdout: 'holdout', custom: 'custom', calibration: 'calibration' };

/** "Ladder", or "Ladder, older version" / "Ladder (a2ac19be)" when several versions share the name. */
export function cellSetLabel(option: CellSetOption, all: readonly CellSetOption[]): string {
  const twins = all.filter((o) => o.name === option.name);
  if (twins.length === 1) return option.name;
  if (!option.current) return `${option.name}, older version (${option.version.slice(0, 8)})`;
  return option.name;
}

/** The tooltip that keeps what the label leaves out. */
export function cellSetTitle(option: CellSetOption): string {
  return `${option.name}: ${SPLIT_SHORT[option.split] ?? option.split} cell set, version ${option.version}, ${option.groups} run group${option.groups === 1 ? '' : 's'}`;
}

/** "Hybrid enemy", or "Hybrid enemy (versions 3, 4)" when the board mixes versions. */
export function enemyLabel(e: EnemyOption): string {
  return e.versions.length > 1 ? `${e.name} (versions ${e.versions.join(', ')})` : e.name;
}

export const enemyTitle = (e: EnemyOption): string => `${e.name}, version ${e.versions.join(', ')}, ${e.groups} run group${e.groups === 1 ? '' : 's'}`;

export type Page = 'leaderboard' | 'ratings' | 'speed' | 'compare' | 'history' | 'fixing' | 'drop';

export const PAGE_NAMES: Record<Page, string> = {
  leaderboard: 'Leaderboard',
  ratings: 'Ratings',
  speed: 'Win rate vs speed',
  compare: 'Head-to-head',
  history: 'Run history',
  fixing: 'Needs fixing',
  drop: 'Drop files',
};

export const SITE_NAME = 'Battle AI benchmark';

/** The browser tab's title, so a tab or a bookmark says which page it is. */
export const pageTitle = (page: Page): string => (page === 'leaderboard' ? `${SITE_NAME} · GachaGameKMP` : `${PAGE_NAMES[page]} · ${SITE_NAME}`);

/** Leaderboard columns: the core ones show by default, the rest behind "More columns". */
export const CORE_COLUMNS = ['Policy', 'Rating', 'Win rate', 'Fights', 'Errors', 'Time vs Axion', 'Time per fight'] as const;
export const isCoreColumn = (label: string): boolean => (CORE_COLUMNS as readonly string[]).includes(label);
