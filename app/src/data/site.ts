// Everything the pages read at start: the run index, the precomputed summaries and ratings, the needs-fixing list
// and the registry, all as plain files beside the app. Paths are relative, so the same build serves
// GitHub Pages and `npm run dash`.

import type { NeedsFixingIndex } from '../../../ingest/core.ts';
import { loadRegistry, type Registry } from '../../../ingest/registry.ts';
import type { RunIndex } from '../../../ingest/types.ts';
import type { EnginesFile } from '../../../stats/engines.ts';
import type { RatingsFile } from '../../../stats/ratings.ts';
import type { Summaries } from '../../../stats/summary.ts';

/** Written by `npm run dash` only: its presence turns on the drop zone. */
export interface LocalInfo {
  mode: 'local';
  data_dir: string;
}

export interface Site {
  index: RunIndex | null;
  summaries: Summaries | null;
  /** Written at ingest from phase 4 on; null before the first rated ingest. */
  ratings: RatingsFile | null;
  /** Kotlin against Rust, written by the engines workflow; missing before its first run. */
  engines?: EnginesFile | null;
  fixing: NeedsFixingIndex | null;
  registry: Registry | null;
  registryError: string | null;
  local: LocalInfo | null;
}

async function getText(path: string, base?: string): Promise<string | null> {
  const res = await fetch(base ? new URL(path, base) : path, { cache: 'no-cache' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.text();
}

async function getJson<T>(path: string): Promise<T | null> {
  const text = await getText(path);
  if (text === null) return null;
  // A static host may answer a missing file with the app's own page.
  if (text.trimStart().startsWith('<')) return null;
  return JSON.parse(text) as T;
}

/** `base` is the page's address: a worker's own address is under assets/, where the registry is not. */
export function readRegistry(base?: string): Promise<Registry> {
  return loadRegistry(async (p) => {
    const text = await getText(`registry/${p}`, base);
    if (text === null) throw new Error(`registry/${p} is missing from the site`);
    return text;
  });
}

export async function loadSite(): Promise<Site> {
  const [index, summaries, ratings, engines, fixing, local, registry] = await Promise.all([
    getJson<RunIndex>('runs/index.json'),
    getJson<Summaries>('runs/summaries.json'),
    getJson<RatingsFile>('runs/ratings.json'),
    getJson<EnginesFile>('engines/index.json'),
    getJson<NeedsFixingIndex>('needs_fixing/index.json'),
    getJson<LocalInfo>('local.json').catch(() => null),
    readRegistry().then(
      (r) => ({ r, e: null }),
      (e: unknown) => ({ r: null, e: e instanceof Error ? e.message : String(e) }),
    ),
  ]);
  return { index, summaries, ratings, engines, fixing, local: local?.mode === 'local' ? local : null, registry: registry.r, registryError: registry.e };
}
