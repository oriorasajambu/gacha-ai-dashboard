# gacha-ai-dashboard

A benchmark dashboard for the battle AI of
[GachaGameKMP](https://github.com/oriorasajambu/GachaGameKMP). It ranks every `AiPolicy` version,
from the hand-tuned Axion (1) to Fluxion (6) and each numbered training run, plus the experimental
utility AI and the arms of the hero AI mode, on the same frozen cell sets and seeds.

Nothing else is benchmarked: no language models and no public evals.

## Status

Phase 1, the data foundation ([#2](https://github.com/oriorasajambu/gacha-ai-dashboard/issues/2)),
is built: the schema, the registry, the converters, the one ingest step, the sweep and the scripts
around them. Phase 2 ([#3](https://github.com/oriorasajambu/gacha-ai-dashboard/issues/3)) adds the
stats library, the site with its leaderboard, local mode with the drop zone, and the Pages deploy.
Phase 3 ([#4](https://github.com/oriorasajambu/gacha-ai-dashboard/issues/4)) adds the paired
statistics, head-to-head, run history and the regression flags written at ingest. Phase 4
([#5](https://github.com/oriorasajambu/gacha-ai-dashboard/issues/5)) adds the ratings: the fit at
ingest, the Ratings page, the rating column, rating history and the calibration of Axion's rules. The
plan is the epic,
[#1](https://github.com/oriorasajambu/gacha-ai-dashboard/issues/1); its four phases are its
sub-issues.

## How it works

- **Source of fights:** GachaGameKMP's `balance-cli`, unchanged. Its `rollout`, `utility-ai` and
  `hero-ai` modes already write what the dashboard needs. GachaGameKMP is only ever read.
- **Converters** in this repository turn each mode's output into schema v1, one file per run (one
  party policy, one cell set, one enemy policy, one seed root).
- **One ingest step** validates every file, from CI or dropped by hand, against the JSON Schema
  and the registry. A file that fails goes to the needs-fixing list, never into the data.
- **Storage:** Parquet files on the `data` branch, one fresh commit per ingest, with
  `runs/index.json` listing them.
- **Summaries at ingest:** ingest also writes `runs/summaries.json`, one row per run group (a party
  policy version against one enemy version on one cell set version and game data hash), with the win
  rate and its bootstrap interval, the split by cell family, the other measures and the speed ratio.
  The leaderboard reads only this file.
- **Ratings at ingest:** ingest also writes `runs/ratings.json`, one Bradley-Terry fit per cell set
  version and game data hash, over every enemy policy and every self-play fight, with each policy's
  95% range from 1,000 refits.
- **Site:** a static React app. DuckDB-Wasm, in its own Web Worker, registers every Parquet file by
  URL and reads one only when a page needs its fights, such as a row's per-cell detail. (DuckDB-Wasm
  loads its Parquet reader from DuckDB's extension site on first use.) GitHub Pages publishes the
  site; `npm run dash` serves the same app on 127.0.0.1 with the drop zone.

Every win rate and rating shows a 95% interval, two policies are only compared on the fights both
played (same cell, same seed), and ratings sit on one Elo scale anchored to the scripted enemy
policies.

## Views

| Page | What it shows | Phase |
|---|---|---|
| Leaderboard | One row per run group on the chosen cell set and enemy: rating, win rate as a point with its 95% whisker, cells and fights, coverage, error rate, rounds, survivors, time vs Axion, time per fight with its 95% range (only for rows timed on the newest sweep's machine), game data. Sorted by rating (by win rate when nothing is rated), with the anchors and their lock mark above. Filters, a split by cell family, and each row's per-cell detail | 2, 4 |
| Win rate vs speed | Each timed run group's win rate against its time per fight or per action, as a multiple of the rules policy on the same machine, with GachaGameKMP's 2x limit. Below it, Kotlin against Rust: each policy's time per fight on both battle engines, timed on one machine, and how many times faster or slower Rust is | 2 |
| Needs fixing | Every rejected group with its errors and the command to ingest it again | 2 |
| Drop files | Local mode only: drop stamped output or run files, checked and stored into your data checkout | 2 |
| Head-to-head | Two run groups, paired fight by fight: the difference, its interval, the 99% lower bound, the cells where they disagree, and the rating gap with its range | 3, 4 |
| Run history | One policy over time, with markers where the game data, cell set or enemy changed, and regression flags; below, its rating per version with each anchor as a dashed line | 3, 4 |
| Ratings | Bradley-Terry ratings on the Elo scale with a difficulty term per cell, anchored to the scripted enemies: each policy's rating, 95% range, fights against the anchors and why an unrated one has no number, per game data | 4 |

The cell-set picker lists holdout sets first; a calibration set carries a note that policies were
tuned on it. The leaderboard opens on the newest game data; its Game data filter picks an older version
or all of them. Rows fought on different game data or against different enemy versions are shown with
a warning; different cell sets or enemy policies are never on one board.

## Repository layout

| Path | What it holds |
|---|---|
| `schema/` | JSON Schema, one file per major version (`run.v1.schema.json`) |
| `registry/` | `cellsets.yaml` (cell sets, seed roots, anchors, the sweep's pairs) and `policies.yaml` (every policy, its versions, artifact hashes and how `balance-cli` plays it) |
| `converters/` | `rollout`, `utility-ai` and `hero-ai` output to schema v1, driven by a `.bench.json` stamp |
| `ingest/` | The one ingest step: grouping, the checks, Parquet columns, the index, ledger, summaries and needs-fixing list. No Node imports, so the browser's drop zone runs the same code |
| `stats/` | Seeded randomness, the per-cell win rate and its two-level bootstrap, the run group summary, the paired head-to-head statistics, the regression flags, the rating fit (`ratings.ts`) and Axion's calibration (`calibration.ts`) |
| `app/` | The site: React and TypeScript on Vite. `app/src/model/` holds the pages' logic as plain functions, tested in Node |
| `scripts/` | `sweep`, `engines`, `ingest`, `stamp`, `summarize`, `calibrate`, `dash` and `publish-data.sh` |
| `tests/` | Vitest, with fixtures copied from GachaGameKMP (`tests/fixtures/README.md` says where from). `tests/fixtures/leaderboard/` is Gate 2's hand-checked leaderboard, `tests/fixtures/regression/` Gate 3's planted regression; `tests/ratings.test.ts` is Gate 4 |
| `.github/workflows/` | `test`, `sweep` (by hand for now), `ingest` (hand drops under `drop/`), `calibrate` (Axion's rating, by hand), `engines` (Kotlin against Rust, by hand) and `pages` (the site) |
| `runs/`, `needs_fixing/`, `engines/` | On the `data` branch only |

## Build and run

Node 22 (`.nvmrc`).

```bash
npm ci
npm test                      # typecheck, then every test
npm run build                 # the site, into dist/

# Fight a rollout cell set with a local balance-cli build (GachaGameKMP is only read):
npm run sweep -- --game ../GachaGameKMP --cell-set ladder --data .data --dry-run

# Run a utility-ai or hero-ai benchmark by hand and stamp it, so ingest knows what made it:
npm run stamp -- --game ../GachaGameKMP -- hero-ai --party reference --tower-floors 300-350 --trials 100 --out out/a.csv

# Check and store a drop in a local copy of the data branch:
npm run ingest -- --data .data out/
```

`ingest` exits 3 when it rejected anything; the rejected files and their `.errors.json` are under
`needs_fixing/` in the data directory, listed in `needs_fixing/index.json`. `--replace` stores a run
again on purpose. Ingesting a fixed folder from `needs_fixing/` removes it from the list once every
file in it is accepted.

### Local mode

```bash
git fetch origin data && git worktree add --detach .data FETCH_HEAD   # or any copy of the data branch
npm run dash -- --data .data     # builds, then serves http://127.0.0.1:4173/
```

The server answers on 127.0.0.1 only. Its Drop files page (Chrome or Edge, which have the File
System Access API) asks for the data folder, checks dropped files with the same ingest step as CI and
writes the Parquet, index and summaries straight into it. To publish what you added,
`scripts/publish-data.sh .data "what changed"` (it needs push rights; it writes the data branch as
one fresh commit, as CI does).

`npm run summarize -- --data .data` recomputes `runs/summaries.json` and `runs/ratings.json` from
the stored Parquet, for when the stats library changes.

### Ratings and the anchors

A rating is fitted per cell set version and game data hash, from every run group there: the hybrid
tuning is fixed at 1500, and a run of Axion's rules as a party (or any self-play) ties the cells'
difficulty down, so a sweep needs a pairing like the ladder's (`axion` as a party, `hybrid@4` and
`axion@1` as enemies) before anything is rated. A win scores 1, a loss at the round limit half, any
other loss 0. A policy shows a number once it has 1,000 fights against the fixed anchors; one with no
chain of fights to an anchor shows as unanchored.

Axion's rules are fitted like any other policy until they are calibrated once and frozen:

```sh
npm run calibrate -- --data .data --cell-set ladder           # prints the rating and its range
npm run calibrate -- --data .data --cell-set ladder --write   # freezes it in registry/cellsets.yaml
```

The `calibrate` workflow does both in CI: it can run the calibration sweep first, then pushes a
`calibrate/<cell set>-<run>` branch with the one changed registry line for review. Once that merges,
the next ingest (or `npm run summarize`) fits every scope again with Axion fixed. A frozen anchor is
never calibrated again; a changed policy is a new version with its own anchor.

### The data branch

`data` holds `runs/<cell set>/<version>/<run_id>.parquet`, `runs/index.json`,
`runs/summaries.json`, the ledger `runs/.ledger.json` and `needs_fixing/` with its `index.json`. `scripts/publish-data.sh` writes it as one commit with no
parent each time and moves the `data-backup` tag to the commit it replaced.

To ingest by hand through CI, push stamped output or schema v1 run files under `drop/` on `main`;
the `ingest` workflow takes only the files that push added or changed.

### Setup the workflows need

- `GAME_READ_TOKEN`: a repository secret holding a fine-grained token with read-only Contents
  access to GachaGameKMP and nothing else. The sweep needs it to check the game out. The workflows
  push the `data` branch with their own token.
- GitHub Pages: Settings > Pages > Source set to "GitHub Actions". The `pages` workflow then
  publishes the site on every push to `main` and after every sweep or ingest that stored data. It
  publishes `runs/` without the ledger, and `needs_fixing/index.json` without the rejected files.

`CLAUDE.md` holds the working rules.

## License

All rights reserved.
