# Gate 3 fixtures: a planted regression

Four hand drops of the utility AI on the `rollout-mini` cells (`stage_2_10_minus5`,
`stage_5_4_rec`, `tower_120`), four trials each, against the hybrid tuning at version 4. Each
folder holds a `rollout` answer file and its `.bench.json` stamp. The outcomes were written by
hand; nothing here came from a real sweep.

| Drop | Utility version | Created | Game data | Outcomes per cell | Win rate |
|---|---|---|---|---|---|
| `v1-baseline` | `aaaa000000000001` | 1 Dec 2026 | content 182 | VVVD, VVVV, VVDV | 0.8333 |
| `v2-planted` | `aaaa000000000002` | 8 Dec 2026 | content 182 | DDDD, DVDD, DDDD | 0.0833 |
| `v3-steady` | `aaaa000000000003` | 10 Dec 2026 | content 182 | DDDD, DVDD, DVDD | 0.1667 |
| `v3-new-game` | `aaaa000000000003` | 11 Dec 2026 | content 183 | as `v3-steady` | 0.1667 |

What `tests/regression.test.ts` checks:

- `v2-planted` against `v1-baseline`: every cell drops by 0.75 (0.75 to 0, 1 to 0.25, 0.75 to 0), mean −0.75, the whole
  95% interval below zero, so it is flagged.
- `v3-steady` against `v2-planted`: +0.25 on `tower_120` only (+0.0833 overall), not flagged.
- `v3-new-game` is on other game data, so it starts a line of its own and is not compared; the
  head-to-head page warns about the game data and run history marks the change.
