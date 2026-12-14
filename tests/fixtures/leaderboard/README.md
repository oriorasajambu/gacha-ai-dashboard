# Gate 2: the leaderboard, checked by hand

`expected.json` holds the rows the leaderboard must show for the fixtures in `../rollout/` and
`../hero-ai/`. Every number was worked out from the fixture files themselves, not from the dashboard's
code. `tests/leaderboard.test.ts` ingests the fixtures, builds each board and compares.

Win rate is the mean over cells of each cell's success rate. The means of rounds and survivors are taken
the same way: the mean within each cell, then the mean over cells.

## rollout-mini against the hybrid enemy

Each line of `rollout-mini.rollout.jsonl` is one cell for one policy, with four fights. `V` is a win.

| Policy | stage_2_10_minus5 | stage_5_4_rec | tower_120 | Win rate |
|---|---|---|---|---|
| Fluxion 6 | RRRR: 0 | VVVV: 1 | RRVR: 1/4 | (0 + 1 + 1/4) / 3 = 5/12 |
| Dexis 4 | RDRR: 0 | VDVD: 1/2 | RRRR: 0 | (1/2) / 3 = 1/6 |
| Axion 1 | RDDD: 0 | VDDD: 1/4 | DRRR: 0 | (1/4) / 3 = 1/12 |

Rounds, by cell mean:

- Fluxion: 50, (15 + 17 + 18 + 27) / 4 = 19.25 and (50 + 50 + 41 + 50) / 4 = 47.75, so 117 / 3 = 39.
- Dexis: 48.25, 31 and 50, so 129.25 / 3 = 43.0833.
- Axion: 26.5, 18.5 and 45.25, so 90.25 / 3 = 30.0833.

Survivors, by cell mean:

- Fluxion: 4.5, 4.25 and 3.5, so 12.25 / 3 = 4.0833.
- Dexis: 2.25, 2 and 2.75, so 7 / 3 = 2.3333.
- Axion: 0.75, 1 and 2.25, so 4 / 3 = 1.3333.

No fight is an error, so every error rate is 0.

Speed per fight is the sum of each policy's `nanos` over the sum of Axion's. Axion's sum is
179290777 + 99062061 + 199606494 = 477959332.

- Fluxion: 6928875905 / 477959332 = 14.4968.
- Dexis: 729204737 / 477959332 = 1.5257.
- Axion: 1.

## hero-ai reports

`ablation-A-stance.csv` (floors 800 to 900) and `ai-acheron-party-floors-300-350.csv` (floors 300
to 350) give wins and fights per arm and floor. A row's win rate is the mean over floors of
wins / fights, and its rounds and survivors are the means of the report's own per-floor means:

```sh
awk -F, 'NR>1{n[$1]++; r[$1]+=$3/$4; f[$1]+=$4; mr[$1]+=$6; ms[$1]+=$7}
  END{for(a in n) print a, n[a], f[a], r[a]/n[a], mr[a]/n[a], ms[a]/n[a]}' ablation-A-stance.csv
```

The arms are the registry's policies: `HYBRID` is Dexis 4, `RULES` Axion 1, `UTILITY` the utility AI's
bundled profile, `ROLE_HEALER` "Healers on utility" and `HEALER_DEFENSIVE` "Healers on Defensive".
A count run keeps no single fights, so it has no error rate (null, not 0).
