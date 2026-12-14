// What a balance-cli output was made from: the GachaGameKMP checkout's commit, whether it had local
// changes, and its game data hash. Read from the checkout with git and a file read; never written to.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { arch, cpus, platform } from 'node:os';
import { join } from 'node:path';
import type { GameRef } from '../ingest/types.ts';

export const MANIFEST = 'core/content/src/commonMain/resources/content/manifest.json';

function git(gameDir: string, args: string[]): string | null {
  try {
    return execFileSync('git', ['-C', gameDir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

/** The game's identity. The data hash is SHA-256 of the content manifest, as utility-ai's contentManifestHash. */
export function gameRef(gameDir: string): GameRef {
  const manifest = readFileSync(join(gameDir, MANIFEST));
  const commit = git(gameDir, ['rev-parse', 'HEAD']);
  const status = git(gameDir, ['status', '--porcelain', '--untracked-files=no']);
  let contentVersion: number | null = null;
  try {
    const v = (JSON.parse(manifest.toString('utf8')) as { contentVersion?: unknown }).contentVersion;
    contentVersion = typeof v === 'number' ? v : null;
  } catch {
    /* the hash still identifies it */
  }
  return {
    commit: commit && /^[0-9a-f]{40}$/.test(commit) ? commit : null,
    data_hash: createHash('sha256').update(manifest).digest('hex'),
    content_version: contentVersion,
    ...(status === null ? {} : { dirty: status.length > 0 }),
  };
}

/**
 * A short fingerprint of this machine, so speed ratios are taken only between runs on the same one.
 * It names the CPU model and count and the OS, never the host name or a user.
 */
export function machineId(): string {
  const cpu = cpus();
  const text = `${platform()}-${arch()}-${cpu[0]?.model ?? 'cpu'}-${cpu.length}`;
  return createHash('sha256').update(text).digest('hex').slice(0, 12);
}

