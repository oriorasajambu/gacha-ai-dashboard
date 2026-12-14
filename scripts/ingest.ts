// npm run ingest -- --data DIR [--replace] [--ci-run ID --ci-attempt N] [--report FILE] PATH...
//
// Ingests a drop: every file under each PATH. A stamp (.bench.json) and the balance-cli output it names
// are converted; a schema-v1 JSON file is taken as it is. Accepted runs go to DIR/runs/ as Parquet and
// into DIR/runs/index.json; a rejected group is copied to DIR/needs_fixing/ with its .errors.json.
// Exit status: 0 when everything was accepted (or the ledger shows the CI drop was done already),
// 3 when anything was rejected, 1 on a usage or system error.

import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join, relative, resolve, sep } from 'node:path';
import { ingest, NEEDS_FIXING, rebuildNeedsFixingIndex, type InputFile } from '../ingest/core.ts';
import { fail, isMain, loadRepoRegistry, parseArgs, str } from './cli.ts';
import { NodeStore } from './node-store.ts';

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else if (entry.isFile()) out.push(full);
  }
  return out.sort();
}

export async function readDrop(paths: string[]): Promise<InputFile[]> {
  const files: InputFile[] = [];
  for (const p of paths) {
    const s = await stat(p);
    const root = s.isDirectory() ? p : join(p, '..');
    const prefix = paths.length > 1 && s.isDirectory() ? `${basename(p)}/` : '';
    for (const f of s.isDirectory() ? await walk(p) : [p]) {
      files.push({ path: prefix + relative(root, f).split(sep).join('/'), text: await readFile(f, 'utf8') });
    }
  }
  return files;
}

async function main(): Promise<void> {
  const { options, positional: paths } = parseArgs(process.argv.slice(2).filter((a) => a !== '--'), ['replace']);
  const data = str(options, 'data') ?? fail('--data DIR is required: the data branch checkout');
  const run = str(options, 'ci-run');
  const attempt = str(options, 'ci-attempt');
  if ((run === undefined) !== (attempt === undefined)) fail('--ci-run and --ci-attempt go together');
  if (paths.length === 0) fail('name the files or directories to ingest');

  const registry = await loadRepoRegistry();
  const files = await readDrop(paths);
  const store = new NodeStore(data);
  const result = await ingest(files, {
    store,
    registry,
    replace: options.has('replace'),
    ...(run && attempt ? { ledgerKey: `${run}/${attempt}` } : {}),
  });
  const report = str(options, 'report');
  if (report) await writeFile(report, `${JSON.stringify(result, (k, v) => (k === 'files' ? undefined : v), 2)}\n`);
  if (result.skipped) {
    process.stdout.write(`Workflow run ${run} attempt ${attempt} was already ingested; nothing written.\n`);
    return;
  }
  process.stdout.write(`Accepted ${result.accepted.length} run(s)${result.replaced.length ? `, replacing ${result.replaced.length}` : ''}.\n`);
  for (const id of result.accepted) process.stdout.write(`  + ${id}\n`);
  for (const r of result.rejected) {
    process.stdout.write(`Rejected ${r.group} into needs_fixing/:\n`);
    for (const p of r.problems) process.stdout.write(`  - [${p.check}]${p.run_id ? ` ${p.run_id}` : ''} ${p.message}\n`);
  }
  if (result.rejected.length) process.exitCode = 3;
  await clearFixed(store, paths, result.rejected.length === 0);
}

/**
 * A folder from needs_fixing/ that was fixed and ingested again leaves the list: the folder and its
 * .errors.json are removed and the list rebuilt. A folder whose files were rejected again stays.
 */
async function clearFixed(store: NodeStore, paths: string[], allAccepted: boolean): Promise<void> {
  if (!allAccepted) return;
  let cleared = false;
  for (const p of paths) {
    const rel = relative(store.dir, resolve(p)).split(sep).join('/');
    if (!rel.startsWith(`${NEEDS_FIXING}/`) || rel.split('/').length !== 3) continue;
    await rm(resolve(p), { recursive: true, force: true });
    await store.remove(`${rel}.errors.json`);
    process.stdout.write(`Cleared ${rel} from needs_fixing/.\n`);
    cleared = true;
  }
  if (cleared) await rebuildNeedsFixingIndex(store, new Date().toISOString());
}

if (isMain(import.meta.url)) await main();
