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

/**
 * A time in the unit that keeps it readable, as "621µs", "3.0ms" or "1.25s". Pass `unitOf` to write a
 * range's ends in its estimate's unit, so "990µs (950µs-1030µs)" never mixes units.
 */
export function duration(ns: number | null | undefined, unitOf?: number): string {
  if (ns === null || ns === undefined || Number.isNaN(ns)) return '–';
  const scale = unitOf ?? ns;
  if (scale < 1e6) {
    const us = ns / 1e3;
    return `${scale < 1e4 ? us.toFixed(1) : us.toFixed(0)}µs`;
  }
  if (scale < 1e9) {
    const ms = ns / 1e6;
    return `${scale < 1e8 ? ms.toFixed(1) : ms.toFixed(0)}ms`;
  }
  return `${(ns / 1e9).toFixed(2)}s`;
}

