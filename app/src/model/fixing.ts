// The needs-fixing list: every rejected group with every problem, and the command that ingests it again
// once it is fixed.

import type { NeedsFixingEntry, NeedsFixingIndex } from '../../../ingest/core.ts';

/** Where the README checks out the data branch. */
export const DATA_DIR = '.data';

export interface FixingItem extends NeedsFixingEntry {
  /** A duplicate is only taken again on purpose, so its command carries --replace. */
  replace: boolean;
  command: string;
}

const shellQuote = (s: string) => (/^[\w./@:+-]+$/.test(s) ? s : `'${s.replaceAll("'", "'\\''")}'`);

export function fixingItems(index: NeedsFixingIndex | null): FixingItem[] {
  return (index?.entries ?? []).map((e) => {
    const replace = e.problems.some((p) => p.check === 'duplicate');
    const command = ['npm run ingest --', '--data', DATA_DIR, ...(replace ? ['--replace'] : []), shellQuote(`${DATA_DIR}/${e.dir}`)].join(' ');
    return { ...e, replace, command };
  });
}
