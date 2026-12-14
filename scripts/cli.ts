// Small helpers shared by the npm scripts.

import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadRegistry, type Registry } from '../ingest/registry.ts';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function loadRepoRegistry(dir = join(ROOT, 'registry')): Promise<Registry> {
  return loadRegistry((p) => readFile(join(dir, p), 'utf8'));
}

/**
 * `--name value` options, `--flag` flags and positional arguments, up to a `--`; what follows `--` is
 * passed on untouched (balance-cli's own arguments, for npm run stamp).
 */
export function parseArgs(argv: string[], flags: string[]): { options: Map<string, string | true>; positional: string[]; rest: string[] } {
  const options = new Map<string, string | true>();
  const positional: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--') {
      rest.push(...argv.slice(i + 1));
      break;
    }
    if (!a.startsWith('--')) {
      positional.push(a);
      continue;
    }
    const name = a.slice(2);
    if (flags.includes(name)) options.set(name, true);
    else {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new Error(`--${name} needs a value`);
      options.set(name, v);
      i++;
    }
  }
  return { options, positional, rest };
}

export function str(options: Map<string, string | true>, name: string): string | undefined {
  const v = options.get(name);
  return typeof v === 'string' ? v : undefined;
}

export function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

/** True when the module is the script node was started with, not imported by a test. */
export function isMain(url: string): boolean {
  return process.argv[1] !== undefined && url === pathToFileURL(resolve(process.argv[1])).href;
}
