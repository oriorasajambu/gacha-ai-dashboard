// npm run stamp -- --game DIR [--cli PATH] [--cell-set ID] [--rollout-plan FILE] [--no-run] -- <balance-cli args>
//
// Runs balance-cli with the arguments after `--` (the mode first, as `utility-ai --manifest M --out DIR
// --benchmark`), then writes a .bench.json stamp beside its --out: the game commit, whether the checkout
// had local changes, the game data hash, the command line and this machine's fingerprint. balance-cli's
// output records none of those, and ingest refuses an output without them. --no-run stamps an output
// already made by exactly these arguments.
//
// A rollout output needs --cell-set and --rollout-plan (a JSON {"arms": {name: {party, enemy}}}), since
// its answers name neither; the sweep writes both itself.

import { spawnSync } from 'node:child_process';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { parseStamp, STAMP_ID, STAMP_SUFFIX, type RolloutPlan, type Stamp } from '../converters/stamp.ts';
import type { Origin, Source } from '../ingest/types.ts';
import { fail, isMain, parseArgs, str } from './cli.ts';
import { gameRef, machineId } from './game.ts';

export const DEFAULT_CLI = 'tools/balance-cli/build/install/balance-cli/bin/balance-cli';

/**
 * The command line as it is published: a path into the game checkout as {game}/..., one under the
 * working directory relative to it, and any other absolute path by its file name alone, so no home
 * directory or user name leaves the machine.
 */
export function publicArgs(args: string[], gameDir: string, cwd: string): string[] {
  const game = resolve(gameDir);
  return args.map((a) => {
    if (!isAbsolute(a)) return a;
    const inGame = relative(game, a);
    if (!inGame.startsWith('..') && !isAbsolute(inGame)) return `{game}/${inGame}`;
    const inCwd = relative(cwd, a);
    if (!inCwd.startsWith('..') && !isAbsolute(inCwd)) return inCwd;
    return basename(a);
  });
}

export function makeStamp(parts: {
  mode: Source;
  output: string;
  args: string[];
  gameDir: string;
  origin: Origin;
  cellSet?: string;
  rollout?: RolloutPlan;
  now?: string;
}): Stamp {
  return {
    stamp: STAMP_ID,
    mode: parts.mode,
    output: parts.output,
    args: parts.args,
    game: gameRef(parts.gameDir),
    created_at: parts.now ?? new Date().toISOString(),
    origin: parts.origin,
    ...(parts.cellSet ? { cell_set: parts.cellSet } : {}),
    ...(parts.rollout ? { rollout: parts.rollout } : {}),
  };
}

/** Where the stamp goes for an --out: beside a file as FILE.bench.json, beside a directory as DIR.bench.json. */
export function stampPath(out: string): string {
  return `${out.replace(/\/+$/, '')}${STAMP_SUFFIX}`;
}

function main(): void {
  const { options, rest } = parseArgs(process.argv.slice(2), ['no-run']);
  const gameDir = str(options, 'game') ?? process.env.GAME_DIR ?? fail('--game DIR is required: the GachaGameKMP checkout balance-cli was built from');
  if (rest.length === 0) fail('give balance-cli\'s arguments after --, the mode first');
  const mode = rest[0] as Source;
  if (!['rollout', 'utility-ai', 'hero-ai'].includes(mode)) fail(`the dashboard converts rollout, utility-ai and hero-ai; ${String(rest[0])} is not one`);
  const outIndex = rest.indexOf('--out');
  const out = outIndex >= 0 ? rest[outIndex + 1] : undefined;
  if (!out || out === '-') fail('give balance-cli an --out FILE (or DIR for utility-ai), so the stamp has something to sit beside');
  const cellSet = str(options, 'cell-set');
  const planFile = str(options, 'rollout-plan');
  if (mode === 'rollout' && (!cellSet || !planFile)) fail('a rollout output needs --cell-set and --rollout-plan');

  if (!options.has('no-run')) {
    const cli = str(options, 'cli') ?? process.env.BALANCE_CLI ?? join(gameDir, DEFAULT_CLI);
    const run = spawnSync(cli, rest, { stdio: 'inherit' });
    if (run.error) fail(`could not run ${cli}: ${run.error.message}. Build it with ./gradlew :tools:balance-cli:installDist in the game checkout, or give --cli`);
    if (run.status !== 0) fail(`balance-cli exited with ${String(run.status)}; nothing stamped`);
  }
  try {
    statSync(out);
  } catch {
    fail(`${out} does not exist`);
  }
  const stamp = makeStamp({
    mode,
    output: basename(out.replace(/\/+$/, '')),
    args: publicArgs(rest, gameDir, process.cwd()),
    gameDir,
    origin: { kind: 'hand', machine: str(options, 'machine') ?? machineId() },
    ...(cellSet ? { cellSet } : {}),
    ...(planFile ? { rollout: JSON.parse(readFileSync(planFile, 'utf8')) as RolloutPlan } : {}),
  });
  const path = stampPath(out);
  const text = `${JSON.stringify(stamp, null, 2)}\n`;
  parseStamp(text, path);
  writeFileSync(path, text);
  process.stdout.write(`Wrote ${path}${stamp.game.dirty ? ' (the game checkout has local changes, so the stamp says so)' : ''}.\n`);
}

if (isMain(import.meta.url)) main();
