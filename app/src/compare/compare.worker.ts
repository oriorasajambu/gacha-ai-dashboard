// Head-to-head's arithmetic, off the page's thread: pairing up to 80,000 fights a side and drawing 2,000
// bootstrap resamples and 10,000 permutations takes long enough to freeze the page if done in place.

import { cellDifferences, compare, pair, type CellDifference, type Comparison, type Pairing, type Side } from '../../../stats/paired.ts';

export interface CompareRequest {
  a: Side;
  b: Side;
  seed: string;
}

export type CompareReply = { ok: true; comparison: Comparison | null; unpaired: Pairing['unpaired']; cells: CellDifference[] } | { ok: false; error: string };

const reply = (message: CompareReply) => (self as unknown as { postMessage(m: CompareReply): void }).postMessage(message);

self.onmessage = (event: MessageEvent<CompareRequest>) => {
  try {
    const { a, b, seed } = event.data;
    const pairing = pair(a, b);
    reply({ ok: true, comparison: compare(pairing, seed), unpaired: pairing.unpaired, cells: cellDifferences(pairing, seed) });
  } catch (e) {
    reply({ ok: false, error: e instanceof Error ? e.message : String(e) });
  }
};
