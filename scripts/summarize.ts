// npm run summarize -- --data DIR
//
// Rebuilds runs/summaries.json from the stored Parquet: one summary per run group, from its newest run,
// with every regression flag worked out again, then runs/ratings.json from those summaries and the
// registry's anchors (so run it after an anchor is calibrated, too).
// Ingest keeps the file current by itself; this is for when the stats library changes, so every
// published number is recomputed the same way.

import { join } from 'node:path';
import { INDEX_PATH } from '../ingest/core.ts';
import type { IndexEntry, RunIndex } from '../ingest/types.ts';
import { groupId, newer, SUMMARIES_PATH, summarize, type GroupSummary, type Summaries } from '../stats/summary.ts';
import { flagRegressions } from '../stats/regression.ts';
import { RATINGS_PATH, updateRatings } from '../stats/ratings.ts';
import type { Registry } from '../ingest/registry.ts';
import { fail, isMain, loadRepoRegistry, parseArgs, str } from './cli.ts';
import { NodeStore, readParquet } from './node-store.ts';

export async function rebuildSummaries(dataDir: string, now = new Date().toISOString(), registry?: Registry): Promise<Summaries> {
  const store = new NodeStore(dataDir);
  const text = await store.readText(INDEX_PATH);
  const runs = text ? (JSON.parse(text) as RunIndex).runs : [];
  const groups = new Map<string, IndexEntry[]>();
  for (const e of runs) {
    const id = await groupId(e);
    groups.set(id, [...(groups.get(id) ?? []), e]);
  }
  const summaries: GroupSummary[] = [];
  for (const members of groups.values()) {
    const newest = members.reduce((best, e) => (newer(e, best) ? e : best), members[0]!);
    summaries.push(await summarize(newest, await readParquet(join(store.dir, newest.file)), members.length));
  }
  summaries.sort((x, y) => x.group_id.localeCompare(y.group_id));
  const files = new Map(runs.map((e) => [e.run_id, e.file]));
  const groupsOut = await flagRegressions(summaries, (g) => store.readRows(files.get(g.run_id)!));
  const out: Summaries = { schema: 'gacha-ai-bench/summaries/v1', generated_at: now, groups: groupsOut };
  await store.writeText(SUMMARIES_PATH, `${JSON.stringify(out, null, 2)}\n`);
  const reg = registry ?? (await loadRepoRegistry());
  const ratings = updateRatings(groupsOut, (id) => reg.cellSets.get(id)?.anchors ?? [], null, now);
  await store.writeText(RATINGS_PATH, `${JSON.stringify(ratings, null, 2)}\n`);
  return out;
}

async function main(): Promise<void> {
  const { options } = parseArgs(process.argv.slice(2).filter((a) => a !== '--'), []);
  const data = str(options, 'data') ?? fail('--data DIR is required: the data branch checkout');
  const out = await rebuildSummaries(data);
  process.stdout.write(`Summarized ${out.groups.length} run group(s) into ${SUMMARIES_PATH} and rated them into ${RATINGS_PATH}.\n`);
}

if (isMain(import.meta.url)) await main();
