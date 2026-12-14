// npm run sweep -- --game DIR [--cell-set ID ...] [--party a,b] [--enemies x@4,y] [--data DIR]
//                   [--out sweep-out] [--work sweep-work] [--cli PATH] [--threads N] [--dry-run]
//
// Fights the registry's rollout cell sets with balance-cli and stamps each output for ingest. With no
// --cell-set it fights every cell set that names a sweep. A setup already in DIR/runs/index.json (the
// data branch) is skipped, so a scheduled sweep on an unchanged game and registry fights nothing.
// --dry-run writes the jobs and prints what it would fight.

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { RunIndex } from '../ingest/types.ts';
import { fail, isMain, loadRepoRegistry, parseArgs, str } from './cli.ts';
import { gameRef, machineId } from './game.ts';
import { planSweep, stringifyJobLine, SweepError } from './sweep-plan.ts';
import { DEFAULT_CLI, makeStamp, publicArgs, stampPath } from './stamp.ts';

function storedRuns(dataDir: string | undefined): Set<string> {
  if (!dataDir) return new Set();
  try {
    const index = JSON.parse(readFileSync(join(dataDir, 'runs/index.json'), 'utf8')) as RunIndex;
    return new Set(index.runs.map((r) => r.run_id));
  } catch {
    return new Set();
  }
}

async function main(): Promise<void> {
  const { options } = parseArgs(process.argv.slice(2).filter((a) => a !== '--'), ['dry-run']);
  const gameDir = resolve(str(options, 'game') ?? process.env.GAME_DIR ?? fail('--game DIR is required: a GachaGameKMP checkout'));
  const out = resolve(str(options, 'out') ?? 'sweep-out');
  const work = resolve(str(options, 'work') ?? 'sweep-work');
  const cli = str(options, 'cli') ?? process.env.BALANCE_CLI ?? join(gameDir, DEFAULT_CLI);
  const threads = str(options, 'threads');
  const list = (name: string) => str(options, name)?.split(',').map((s) => s.trim()).filter(Boolean);

  const registry = await loadRepoRegistry();
  const game = gameRef(gameDir);
  const stored = storedRuns(str(options, 'data'));
  const sets = list('cell-set') ?? [...registry.cellSets.values()].filter((s) => s.sweep && s.source === 'rollout').map((s) => s.id);
  const origin = process.env.GITHUB_RUN_ID
    ? { kind: 'ci' as const, workflow_run_id: process.env.GITHUB_RUN_ID, workflow_attempt: Number(process.env.GITHUB_RUN_ATTEMPT ?? '1'), machine: str(options, 'machine') ?? machineId() }
    : { kind: 'hand' as const, machine: str(options, 'machine') ?? machineId() };

  let total = 0;
  for (const id of sets) {
    let plan;
    try {
      plan = await planSweep({
        registry, cellSet: id, party: list('party'), enemies: list('enemies'), game, gameDir,
        readGame: async (p) => readFileSync(join(gameDir, p), 'utf8'), stored,
      });
    } catch (e) {
      if (e instanceof SweepError) fail(`${id}: ${e.message}`);
      throw e;
    }
    for (const s of plan.skipped) process.stdout.write(`${id}: already stored, skipped: ${s.party.id}@${s.party.version} vs ${s.enemy.id}@${s.enemy.version}\n`);
    if (plan.pairs.length === 0) continue;
    process.stdout.write(`${id}: ${plan.pairs.length} pair(s), ${plan.fights} fights\n`);
    total += plan.fights;

    mkdirSync(work, { recursive: true });
    mkdirSync(out, { recursive: true });
    const jobs = join(work, `${id}.jobs.jsonl`);
    writeFileSync(jobs, `${plan.lines.map(stringifyJobLine).join('\n')}\n`);
    const answers = join(out, `${id}.rollout.jsonl`);
    const args = ['rollout', '--jobs', jobs, '--out', answers, '--timing', ...(threads ? ['--threads', threads] : [])];
    if (options.has('dry-run')) continue;

    const started = Date.now();
    const run = spawnSync(cli, args, { stdio: ['ignore', 'inherit', 'inherit'] });
    if (run.error) fail(`could not run ${cli}: ${run.error.message}`);
    if (run.status !== 0) fail(`balance-cli rollout exited with ${String(run.status)} on ${id}; nothing from this sweep is stamped`);
    process.stdout.write(`${id}: fought in ${((Date.now() - started) / 1000).toFixed(1)} s\n`);

    const stamp = makeStamp({
      mode: 'rollout', output: `${id}.rollout.jsonl`, args: publicArgs(args, gameDir, process.cwd()),
      gameDir, origin, cellSet: id, rollout: plan.plan,
    });
    writeFileSync(stampPath(answers), `${JSON.stringify(stamp, null, 2)}\n`);
  }
  process.stdout.write(`${total} fights${options.has('dry-run') ? ' planned (dry run)' : ''}.\n`);
}

if (isMain(import.meta.url)) await main();
