import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseStamp, StampError } from '../converters/stamp.ts';
import { gameRef, MANIFEST } from '../scripts/game.ts';
import { makeStamp, publicArgs, stampPath } from '../scripts/stamp.ts';

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});

/** A stand-in game checkout: a git repository holding only a content manifest. */
async function fakeGame(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'fake-game-'));
  dirs.push(dir);
  await mkdir(join(dir, MANIFEST, '..'), { recursive: true });
  await writeFile(join(dir, MANIFEST), '{"contentVersion": 7}\n');
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { stdio: 'ignore' });
  git('init', '-q');
  git('add', '.');
  git('commit', '-q', '-m', 'manifest');
  return dir;
}

describe('the published command line', () => {
  it('keeps no home directory or user name', () => {
    const args = publicArgs(
      ['utility-ai', '--manifest', '/home/rio/GachaGameKMP/tools/m.json', '--out', '/home/rio/bench/out/u', '--cache', '/tmp/x/cache.bin', '--threads', '4'],
      '/home/rio/GachaGameKMP',
      '/home/rio/bench',
    );
    expect(args).toEqual(['utility-ai', '--manifest', '{game}/tools/m.json', '--out', 'out/u', '--cache', 'cache.bin', '--threads', '4']);
  });

  it('puts the stamp beside the output', () => {
    expect(stampPath('out/u/')).toBe('out/u.bench.json');
    expect(stampPath('out/a.csv')).toBe('out/a.csv.bench.json');
  });
});

describe('the game reference', () => {
  it('records the commit, the data hash and whether the checkout had changes', async () => {
    const dir = await fakeGame();
    const ref = gameRef(dir);
    expect(ref.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(ref.content_version).toBe(7);
    expect(ref.dirty).toBe(false);
    expect(ref.data_hash).toMatch(/^[0-9a-f]{64}$/);
    await writeFile(join(dir, MANIFEST), '{"contentVersion": 8}\n');
    const changed = gameRef(dir);
    expect(changed.dirty).toBe(true);
    expect(changed.data_hash).not.toBe(ref.data_hash);
  });

  it('makes a stamp that parses back', async () => {
    const dir = await fakeGame();
    const stamp = makeStamp({ mode: 'hero-ai', output: 'a.csv', args: ['hero-ai', '--out', 'a.csv'], gameDir: dir, origin: { kind: 'hand', machine: 'm' }, now: '2026-12-14T00:00:00.000Z' });
    expect(parseStamp(JSON.stringify(stamp), 's')).toEqual(stamp);
  });
});

describe('reading a stamp', () => {
  const good = { stamp: 'gacha-ai-bench/stamp/v1', mode: 'hero-ai', output: 'a.csv', args: ['hero-ai'], game: { commit: null, data_hash: 'x' }, created_at: 'now', origin: { kind: 'hand' } };
  it.each([
    ['not JSON', '{'],
    ['another file', JSON.stringify({ ...good, stamp: 'other' })],
    ['an unknown mode', JSON.stringify({ ...good, mode: 'sim' })],
    ['an output outside its directory', JSON.stringify({ ...good, output: '../x.csv' })],
    ['args for another mode', JSON.stringify({ ...good, args: ['rollout'] })],
    ['no data hash', JSON.stringify({ ...good, game: { commit: null } })],
    ['an unknown origin', JSON.stringify({ ...good, origin: { kind: 'bot' } })],
  ])('refuses %s', (_, text) => {
    expect(() => parseStamp(text, 's')).toThrow(StampError);
  });
});
