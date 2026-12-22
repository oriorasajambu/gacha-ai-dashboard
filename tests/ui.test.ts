// The page logic added for the layout pass: the summary strip, picker labels and chart label placement.

import { describe, expect, it } from 'vitest';
import { fitLabel, labelMargin, placeLabels } from '../app/src/model/layout.ts';
import { cellSetLabel, enemyLabel, isCoreColumn, pageTitle } from '../app/src/model/labels.ts';
import { overview } from '../app/src/model/overview.ts';
import type { CellSetOption, LeaderRow } from '../app/src/model/leaderboard.ts';

function row(policy: string, version: string, estimate: number, opts: { rating?: number; status?: string; speed?: number; created?: string; flagged?: boolean } = {}): LeaderRow {
  return {
    label: `${policy} ${version}`,
    policy,
    tuning: null,
    estimate,
    low: estimate - 0.05,
    high: estimate + 0.05,
    cells: 19,
    fights: 3800,
    timeShown: false,
    rating: opts.rating === undefined ? null : ({ status: opts.status ?? 'rated', rating: opts.rating, low: opts.rating - 30, high: opts.rating + 30 } as LeaderRow['rating']),
    group: {
      group_id: `${policy}-${version}`,
      party_policy: { id: policy, version },
      created_at: opts.created ?? '2026-12-14T10:00:00Z',
      speed: opts.speed === undefined ? null : { ratio_per_fight: opts.speed },
      regression: opts.flagged ? { flagged: true } : null,
    } as unknown as LeaderRow['group'],
  };
}

describe('the summary strip', () => {
  it('names the best rated policy, skipping anchors, and the newest Fluxion against the rules', () => {
    const rows = [
      row('axion', '1', 0.3, { rating: 1600, status: 'anchor', speed: 1 }),
      row('fluxion', '5', 0.6, { rating: 1650, speed: 2.5 }),
      row('fluxion', '6', 0.73, { rating: 1700, speed: 4.1, created: '2026-12-14T12:00:00Z' }),
      row('dexis', '4', 0.38, { speed: 0.6, flagged: true }),
    ];
    const o = overview(rows);
    expect(o.best?.label).toBe('fluxion 6');
    expect(o.best?.by).toBe('rating');
    expect(o.focus?.a.label).toBe('fluxion 6');
    expect(o.focus?.b.label).toBe('axion 1');
    expect(o.speed).toEqual({ over: 2, timed: 4, limit: 2 });
    expect(o.regressions).toBe(1);
    expect(o.lastRun).toBe('2026-12-14T12:00:00Z');
  });

  it('falls back to win rate with no rating, and leaves out the pair when either side is missing', () => {
    const o = overview([row('dexis', '4', 0.4), row('echelon', '5', 0.6)]);
    expect(o.best?.label).toBe('echelon 5');
    expect(o.best?.by).toBe('win_rate');
    expect(o.focus).toBeNull();
    expect(o.speed.timed).toBe(0);
    expect(overview([]).best).toBeNull();
  });
});

describe('picker labels', () => {
  const opt = (name: string, version: string, current: boolean): CellSetOption => ({ key: `x@${version}`, id: 'x', version, name, split: 'holdout', current, note: null, groups: 1 });

  it('show a cell set by name, and add a version only to tell an older one apart', () => {
    const a = opt('Ladder', 'a2ac19befe5b1dda', true);
    expect(cellSetLabel(a, [a])).toBe('Ladder');
    const old = opt('Ladder', '0011223344556677', false);
    expect(cellSetLabel(a, [a, old])).toBe('Ladder');
    expect(cellSetLabel(old, [a, old])).toBe('Ladder, older version (00112233)');
  });

  it('name an enemy plainly unless the board mixes its versions', () => {
    expect(enemyLabel({ id: 'hybrid', name: 'Hybrid enemy', versions: ['4'], groups: 7 })).toBe('Hybrid enemy');
    expect(enemyLabel({ id: 'hybrid', name: 'Hybrid enemy', versions: ['3', '4'], groups: 7 })).toBe('Hybrid enemy (versions 3, 4)');
  });

  it('title each page and keep the core columns', () => {
    expect(pageTitle('speed')).toBe('Win rate vs speed · Battle AI benchmark');
    expect(isCoreColumn('Win rate')).toBe(true);
    expect(isCoreColumn('Coverage')).toBe(false);
  });
});

describe('chart layout', () => {
  it('sizes the label margin to the labels, but never past 40% of a narrow chart', () => {
    expect(labelMargin(['Axion 1'], 1000)).toBe(72);
    expect(labelMargin(['Hero AI arm ROLE_HEALER on utility bundled-4'], 1000)).toBe(200);
    expect(labelMargin(['Hero AI arm ROLE_HEALER on utility bundled-4'], 360)).toBe(144);
    expect(fitLabel('Hero AI arm ROLE_HEALER on utility bundled-4', 144)).toMatch(/…$/);
    expect(fitLabel('Axion 1', 144)).toBe('Axion 1');
  });

  it('places crowded labels so none overlap, with leader lines for the ones moved away', () => {
    // Six policies near 4× and 55-75%, as on the ladder board, plus two apart.
    const pts = [
      { x: 4.19, y: 0.68, label: 'Echelon 5' },
      { x: 4.16, y: 0.73, label: 'Fluxion 6' },
      { x: 4.12, y: 0.73, label: 'Run 14 900' },
      { x: 4.23, y: 0.753, label: 'Run 17 1000' },
      { x: 4.34, y: 0.56, label: 'Utility bundled-4' },
      { x: 4.3, y: 0.7, label: 'Echelon 5 retune' },
      { x: 1, y: 0.3, label: 'Axion 1' },
      { x: 0.57, y: 0.38, label: 'Dexis 4' },
    ];
    const frame = { width: 900, height: 420, marginLeft: 50, marginRight: 24, marginTop: 24, marginBottom: 40, xLog: true, xDomain: [0.4, 5.5] as const, yDomain: [0, 1] as const };
    const placed = placeLabels(pts, frame);
    expect(placed).toHaveLength(pts.length);
    // Back to pixels, then check every pair of label boxes.
    const px = (x: number) => frame.marginLeft + ((Math.log(x) - Math.log(0.4)) / (Math.log(5.5) - Math.log(0.4))) * (frame.width - frame.marginLeft - frame.marginRight);
    const py = (y: number) => frame.height - frame.marginBottom - y * (frame.height - frame.marginTop - frame.marginBottom);
    const boxes = placed.map((p, i) => {
      const w = pts[i]!.label.length * 6.4;
      const x = px(p.x);
      const x1 = p.anchor === 'start' ? x : p.anchor === 'end' ? x - w : x - w / 2;
      return { x1, x2: x1 + w, y1: py(p.y) - 6.5, y2: py(p.y) + 6.5 };
    });
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        const overlap = a.x1 < b.x2 - 0.5 && b.x1 < a.x2 - 0.5 && a.y1 < b.y2 - 0.5 && b.y1 < a.y2 - 0.5;
        expect(overlap, `${pts[i]!.label} and ${pts[j]!.label}`).toBe(false);
      }
    }
    expect(placed.some((p) => p.leader)).toBe(true);
    // The lone points keep their label right by the dot.
    expect(placed[6]!.leader).toBe(false);
    expect(placed[7]!.leader).toBe(false);
  });
});
