import type { CellSetOption, EnemyOption, Filters } from '../model/leaderboard.ts';
import { cellSetLabel, cellSetTitle, enemyLabel, enemyTitle } from '../model/labels.ts';

const SPLIT_LABELS: Record<string, string> = { holdout: 'Holdout', custom: 'Custom', calibration: 'Calibration (policies tuned here)' };

/** Up to this many enemies show as buttons; more fall back to a list. */
const ENEMY_BUTTONS = 4;

export function TopBar({ sets, enemies, filters, onPick }: { sets: CellSetOption[]; enemies: EnemyOption[]; filters: Filters; onPick: (f: Pick<Filters, 'cellSet' | 'enemy'>) => void }) {
  const splits = [...new Set(sets.map((s) => s.split))];
  const chosen = sets.find((s) => s.key === filters.cellSet);
  const pickEnemy = (enemy: string) => onPick({ cellSet: filters.cellSet, enemy });
  return (
    <div className="top-bar">
      <label>
        Cell set
        <select value={filters.cellSet} title={chosen ? cellSetTitle(chosen) : undefined} onChange={(e) => onPick({ cellSet: e.target.value, enemy: filters.enemy })}>
          {splits.map((split) => (
            <optgroup key={split} label={SPLIT_LABELS[split] ?? split}>
              {sets
                .filter((s) => s.split === split)
                .map((s) => (
                  <option key={s.key} value={s.key} title={cellSetTitle(s)}>
                    {cellSetLabel(s, sets)}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
      </label>
      {enemies.length <= ENEMY_BUTTONS ? (
        <div className="segmented" role="group" aria-label="Enemy">
          <span className="segmented-label" aria-hidden="true">Enemy</span>
          {enemies.map((e) => (
            <button
              key={e.id}
              type="button"
              aria-pressed={e.id === filters.enemy}
              title={enemyTitle(e)}
              className={e.id === filters.enemy ? 'on' : undefined}
              onClick={() => pickEnemy(e.id)}
            >
              {enemyLabel(e)}
            </button>
          ))}
        </div>
      ) : (
        <label>
          Enemy
          <select value={filters.enemy} onChange={(e) => pickEnemy(e.target.value)}>
            {enemies.map((e) => (
              <option key={e.id} value={e.id} title={enemyTitle(e)}>
                {enemyLabel(e)}
              </option>
            ))}
          </select>
        </label>
      )}
      {chosen?.note && <p className="note">{chosen.note}</p>}
      {chosen && !chosen.current && <p className="note">The registry has changed this cell set since these runs, so they are not compared with newer ones.</p>}
    </div>
  );
}
