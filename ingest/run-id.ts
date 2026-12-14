import { shortHash } from './hash.ts';
import type { RunV1 } from './types.ts';

/**
 * A run's id follows from its setup, so the same setup fought twice gets the same id and the second
 * is caught as a duplicate instead of counting twice. The game commit is part of the setup: a monthly
 * re-run of an unchanged setup on a newer build is a new run, a repeat on the same build is not.
 */
export async function runIdFor(run: Pick<RunV1, 'source' | 'party_policy' | 'enemy_policy' | 'cell_set' | 'seed_root' | 'game'>): Promise<string> {
  const key = {
    source: run.source,
    party: run.party_policy,
    enemy: run.enemy_policy,
    cell_set: run.cell_set,
    seed_root: run.seed_root,
    data_hash: run.game.data_hash,
    commit: run.game.commit,
  };
  const hash = (await shortHash(key)).slice(0, 12);
  return `${run.party_policy.id}-${run.cell_set.id}-${hash}`.toLowerCase().replace(/[^a-z0-9._-]/g, '-');
}
