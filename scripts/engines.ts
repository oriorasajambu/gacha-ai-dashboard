// npm run engines -- --kotlin DIR --rust DIR [--cell-set ladder] [--party a,b] [--enemies x@4,y]
//                     [--threads 1] [--data DIR] [--out FILE] [--machine ID]
//
// Times the last Kotlin battle engine against the Rust one. Both are GachaGameKMP checkouts with
// balance-cli built (`./gradlew :tools:balance-cli:installDist`) on the same game data. Each build runs
// as one long-lived `balance-cli rollout` process fed a job at a time, so the JVM stays warm, and the two
// take turns job by job on this one machine. Every (arm, cell) job starting at trial 0 is fought once on
// each first, untimed. The comparison is added to DIR/engines/index.json and, with --out, written alone.

import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { addComparison, ENGINES_PATH, summarizePairs, type EngineComparison, type EngineName, type EnginesFile } from '../stats/engines.ts';
import { fail, isMain, loadRepoRegistry, parseArgs, str } from './cli.ts';
import { collectPairs, olderNetworkPaths, turnOrder, warmupJobs, type EngineAnswer } from './engines-plan.ts';
import { gameRef, machineId } from './game.ts';
import { planSweep, stringifyJobLine, SweepError } from './sweep-plan.ts';
import { DEFAULT_CLI } from './stamp.ts';

/** One `balance-cli rollout --jobs - --out -` process: a line in, and for a job, its answer line out. */
class Engine {
  private readonly child: ChildProcessByStdio<Writable, Readable, null>;
  private readonly waiting: { id: string; ok: (a: EngineAnswer) => void; no: (e: Error) => void }[] = [];
  private failed: Error | null = null;
  readonly name: EngineName;

  constructor(name: EngineName, cli: string, threads: string) {
    this.name = name;
    this.child = spawn(cli, ['rollout', '--jobs', '-', '--out', '-', '--timing', '--threads', threads], { stdio: ['pipe', 'pipe', 'inherit'] });
    this.child.on('error', (e) => this.stop(new Error(`${name}: could not run ${cli}: ${e.message}`)));
    this.child.on('exit', (code) => {
      if (this.waiting.length) this.stop(new Error(`${name}: balance-cli exited with ${String(code)} before answering`));
    });
    createInterface({ input: this.child.stdout }).on('line', (line) => {
      // A line that is not an answer (a log line on standard output) is passed on, not taken as one.
      let answer: EngineAnswer | null = null;
      try {
        const parsed = JSON.parse(line) as Partial<EngineAnswer>;
        if (typeof parsed.id === 'string' && typeof parsed.outcomes === 'string') answer = parsed as EngineAnswer;
      } catch {
        /* not JSON */
      }
      if (!answer) {
        process.stderr.write(`[${name}] ${line}\n`);
        return;
      }
      const w = this.waiting.shift();
      if (!w) return;
      if (answer.id !== w.id) w.no(new Error(`${name}: asked for job ${w.id}, got an answer for ${answer.id}`));
      else w.ok(answer);
    });
  }

  private stop(e: Error): void {
    this.failed = e;
    for (const w of this.waiting.splice(0)) w.no(e);
  }

  /** An arm line, which gets no answer. */
  send(line: string): void {
    this.child.stdin.write(`${line}\n`);
  }

  ask(line: string, id: string): Promise<EngineAnswer> {
    if (this.failed) return Promise.reject(this.failed);
    return new Promise((ok, no) => {
      this.waiting.push({ id, ok, no });
      this.child.stdin.write(`${line}\n`);
    });
  }

  close(): Promise<number | null> {
    this.child.stdin.end();
    return new Promise((ok) => this.child.on('close', ok));
  }
}

const versionOf = (gameDir: string): string | null => {
  try {
    const text = readFileSync(join(gameDir, 'version.properties'), 'utf8');
    const part = (k: string) => new RegExp(`^${k}=(\\d+)`, 'm').exec(text)?.[1];
    const [a, b, c] = ['major', 'minor', 'patch'].map(part);
    return a && b && c ? `${a}.${b}.${c}` : null;
  } catch {
    return null;
  }
};

async function main(): Promise<void> {
  const { options } = parseArgs(process.argv.slice(2).filter((a) => a !== '--'), []);
  const dirs: Record<EngineName, string> = {
    kotlin: resolve(str(options, 'kotlin') ?? fail('--kotlin DIR is required: a GachaGameKMP checkout on the last Kotlin engine')),
    rust: resolve(str(options, 'rust') ?? fail('--rust DIR is required: a GachaGameKMP checkout on the Rust engine')),
  };
  const threads = str(options, 'threads') ?? '1';
  const cellSet = str(options, 'cell-set') ?? 'ladder';
  const list = (name: string) => str(options, name)?.split(',').map((s) => s.trim()).filter(Boolean);

  const registry = await loadRepoRegistry();
  const games = { kotlin: gameRef(dirs.kotlin), rust: gameRef(dirs.rust) };
  if (games.kotlin.data_hash !== games.rust.data_hash) {
    fail(`the two checkouts hold different game data (${games.kotlin.content_version} and ${games.rust.content_version}); the engines must fight the same fights`);
  }
  if (!games.kotlin.commit || !games.rust.commit) fail('both checkouts must be git checkouts, so the comparison names its commits');

  const plans = await Promise.all((['kotlin', 'rust'] as const).map(async (engine) => {
    const gameDir = dirs[engine];
    const exists = (p: string) => existsSync(p);
    // The Kotlin checkout ships the same networks as .json: its paths and its Fluxion routing hash are the older ones.
    const local = (p: string) => (engine === 'kotlin' ? olderNetworkPaths(join(gameDir, p), exists) : join(gameDir, p));
    try {
      const plan = await planSweep({
        registry, cellSet, party: list('party'), enemies: list('enemies'), game: games[engine], gameDir,
        readGame: async (p) => readFileSync(local(p)), stored: new Set(), formerArtifacts: engine === 'kotlin',
      });
      return engine === 'kotlin' ? { ...plan, lines: olderNetworkPaths(plan.lines, exists) } : plan;
    } catch (e) {
      if (e instanceof SweepError) fail(`${engine}: ${e.message}`);
      throw e;
    }
  }));
  const [kotlinPlan, rustPlan] = plans as [typeof plans[0], typeof plans[0]];
  type Line = { type: string; id: string };
  const jobsOf = (lines: object[]) => (lines as Line[]).filter((l) => l.type === 'job');
  const armsOf = (lines: object[]) => (lines as Line[]).filter((l) => l.type === 'arm');
  const jobs = { kotlin: jobsOf(kotlinPlan.lines), rust: jobsOf(rustPlan.lines) };
  if (jobs.kotlin.map((j) => j.id).join() !== jobs.rust.map((j) => j.id).join()) fail('the two plans hold different jobs');

  const cli = (engine: EngineName) => str(options, `${engine}-cli`) ?? join(dirs[engine], DEFAULT_CLI);
  const engines = { kotlin: new Engine('kotlin', cli('kotlin'), threads), rust: new Engine('rust', cli('rust'), threads) };
  for (const engine of ['kotlin', 'rust'] as const) {
    for (const arm of armsOf((engine === 'kotlin' ? kotlinPlan : rustPlan).lines)) engines[engine].send(stringifyJobLine(arm));
  }
  const line = (engine: EngineName, i: number) => stringifyJobLine(jobs[engine][i]!);

  const warm = warmupJobs(jobs.kotlin);
  process.stdout.write(`${cellSet}: ${kotlinPlan.pairs.length} pair(s), ${kotlinPlan.fights} fights on each engine, ${warm.length} warm-up jobs first\n`);
  for (const job of warm) {
    const i = jobs.kotlin.indexOf(job);
    for (const engine of ['kotlin', 'rust'] as const) await engines[engine].ask(line(engine, i), job.id);
  }

  const answers = { kotlin: new Map<string, EngineAnswer>(), rust: new Map<string, EngineAnswer>() };
  const started = Date.now();
  for (let i = 0; i < jobs.kotlin.length; i++) {
    for (const engine of turnOrder(i)) answers[engine].set(jobs[engine][i]!.id, await engines[engine].ask(line(engine, i), jobs[engine][i]!.id));
    if ((i + 1) % 50 === 0) process.stdout.write(`${i + 1} of ${jobs.kotlin.length} jobs, ${((Date.now() - started) / 1000).toFixed(0)} s\n`);
  }
  await Promise.all([engines.kotlin.close(), engines.rust.close()]);

  const created_at = new Date().toISOString();
  const machine = str(options, 'machine') ?? machineId();
  const id = `${created_at.slice(0, 10)}-${games.kotlin.commit.slice(0, 7)}-${games.rust.commit.slice(0, 7)}-${machine}`;
  const comparison: EngineComparison = {
    id,
    created_at,
    machine,
    threads: Number(threads),
    cell_set: { id: kotlinPlan.set.id, version: kotlinPlan.set.version },
    data_hash: games.rust.data_hash,
    content_version: games.rust.content_version ?? null,
    engines: {
      kotlin: { commit: games.kotlin.commit, version: versionOf(dirs.kotlin) },
      rust: { commit: games.rust.commit, version: versionOf(dirs.rust) },
    },
    origin: process.env.GITHUB_RUN_ID
      ? { kind: 'ci', workflow_run_id: process.env.GITHUB_RUN_ID, workflow_attempt: Number(process.env.GITHUB_RUN_ATTEMPT ?? '1') }
      : { kind: 'hand' },
    pairs: summarizePairs(id, collectPairs(rustPlan.plan, rustPlan.set.cells.map((c) => c.id), answers)),
  };

  for (const p of comparison.pairs) {
    const t = p.time;
    process.stdout.write(`${p.party.id}@${p.party.version} vs ${p.enemy.id}@${p.enemy.version}: ` +
      `${t ? `Kotlin ${(t.kotlin.estimate_ns / 1e3).toFixed(0)} µs, Rust ${(t.rust.estimate_ns / 1e3).toFixed(0)} µs` : 'untimed'}` +
      `${p.ratio ? `, Rust/Kotlin ${p.ratio.estimate.toFixed(2)}` : ''}${p.mismatched ? `, ${p.mismatched} fights differ` : ''}\n`);
  }
  const out = str(options, 'out');
  if (out) {
    mkdirSync(dirname(resolve(out)), { recursive: true });
    writeFileSync(out, `${JSON.stringify(comparison, null, 2)}\n`);
  }
  const data = str(options, 'data');
  if (data) {
    const path = join(data, ENGINES_PATH);
    let file: EnginesFile | null = null;
    try {
      file = JSON.parse(readFileSync(path, 'utf8')) as EnginesFile;
    } catch {
      file = null;
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(addComparison(file, comparison), null, 2)}\n`);
    process.stdout.write(`added ${id} to ${path}\n`);
  }
  const differ = comparison.pairs.reduce((s, p) => s + p.mismatched, 0);
  if (differ) {
    process.stderr.write(`${differ} fights ended differently on the two engines; the times are kept, and the page says so.\n`);
  }
}

if (isMain(import.meta.url)) await main();
