import type { CellSetOption, EnemyOption, Filters } from '../model/leaderboard.ts';

const SPLIT_LABELS: Record<string, string> = { holdout: 'Holdout', custom: 'Custom', calibration: 'Calibration (policies tuned here)' };

export function TopBar({ sets, enemies, filters, onPick }: { sets: CellSetOption[]; enemies: EnemyOption[]; filters: Filters; onPick: (f: Pick<Filters, 'cellSet' | 'enemy'>) => void }) {
  const splits = [...new Set(sets.map((s) => s.split))];
  const chosen = sets.find((s) => s.key === filters.cellSet);
  return (
    <div className="top-bar">
      <label>
        Cell set
        <select value={filters.cellSet} onChange={(e) => onPick({ cellSet: e.target.value, enemy: filters.enemy })}>
          {splits.map((split) => (
            <optgroup key={split} label={SPLIT_LABELS[split] ?? split}>
              {sets
                .filter((s) => s.split === split)
                .map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.name} ({s.version.slice(0, 8)}{s.current ? '' : ', older version'})
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
      </label>
      <label>
        Enemy
        <select value={filters.enemy} onChange={(e) => onPick({ cellSet: filters.cellSet, enemy: e.target.value })}>
          {enemies.map((e) => (
            <option key={e.id} value={e.id}>
              {e.name} (version {e.versions.join(', ')})
            </option>
          ))}
        </select>
      </label>
      {chosen?.note && <p className="note">{chosen.note}</p>}
      {chosen && !chosen.current && <p className="note">The registry has changed this cell set since these runs, so they are not compared with newer ones.</p>}
    </div>
  );
}
