// Number formats shared by every page, so a rate reads the same in a table, a chart and a tooltip.

export const pct = (x: number | null | undefined, digits = 1): string =>
  x === null || x === undefined || Number.isNaN(x) ? '–' : `${(x * 100).toFixed(digits)}%`;

export const count = (n: number | null | undefined): string =>
  n === null || n === undefined ? '–' : Math.round(n).toLocaleString('en-US');

export const fixed = (x: number | null | undefined, digits = 1): string =>
  x === null || x === undefined || Number.isNaN(x) ? '–' : x.toFixed(digits);

export const ratio = (x: number | null | undefined): string =>
  x === null || x === undefined || Number.isNaN(x) ? '–' : `${x.toFixed(x < 10 ? 2 : 1)}×`;

export const shortHash = (hash: string): string => hash.slice(0, 8);

/** "1,000 fights on 5 cells": the base every interval rests on. */
export const base = (fights: number, cells: number): string =>
  `${count(fights)} fight${fights === 1 ? '' : 's'} on ${count(cells)} cell${cells === 1 ? '' : 's'}`;

/** A difference of rates in percentage points, signed: "+12.5 points". */
export const points = (x: number | null | undefined, digits = 1): string =>
  x === null || x === undefined || Number.isNaN(x) ? '–' : `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x * 100).toFixed(digits)} points`;

/** A permutation p-value: 10,000 permutations resolve it to about four places. */
export const pValue = (p: number): string => (p < 0.001 ? `p = ${p.toFixed(4)}` : `p = ${p.toFixed(3)}`);
