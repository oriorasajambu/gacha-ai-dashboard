// The seeds of a rollout cell set. balance-cli's rollout answer does not repeat the seeds it was given,
// so the sweep and the converter both derive them from the cell set with this one rule.

const INT64_MAX = 2n ** 63n - 1n;

/** Room for 1,000 cells of up to a million trials each under one seed root. */
export function rolloutSeed(seedRoot: string, cellIndex: number, trial: number): string {
  if (cellIndex < 0 || cellIndex >= 1000) throw new Error('a rollout cell set holds at most 1,000 cells');
  if (trial < 0 || trial >= 1_000_000) throw new Error('a rollout cell holds at most 1,000,000 trials');
  const seed = BigInt(seedRoot) * 1_000_000_000n + BigInt(cellIndex) * 1_000_000n + BigInt(trial);
  if (seed > INT64_MAX || seed < -INT64_MAX) throw new Error(`seed root ${seedRoot} is too large for 64-bit seeds`);
  return seed.toString();
}
