# gacha-ai-dashboard

A benchmark dashboard for the battle AI of
[GachaGameKMP](https://github.com/oriorasajambu/GachaGameKMP). It ranks every `AiPolicy` version,
from the hand-tuned Axion (1) to Fluxion (6) and each numbered training run, plus the experimental
utility AI and the arms of the hero AI mode, on the same frozen cell sets and seeds.

Nothing else is benchmarked: no language models and no public evals.

## Status

Phase 1, the data foundation ([#2](https://github.com/oriorasajambu/gacha-ai-dashboard/issues/2)),
is built: the schema, the registry, the converters, the one ingest step, the sweep and the scripts
around them. The site comes in phase 2. The plan is the epic,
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
- **Site:** a static React app that queries the Parquet files with DuckDB-Wasm in a Web Worker.
  GitHub Pages publishes it; `npm run dash` serves the same app on 127.0.0.1 with the drop zone.

Every win rate and rating shows a 95% interval, two policies are only compared on the fights both
played (same cell, same seed), and ratings sit on one Elo scale anchored to the scripted enemy
policies.

## Views

| Page | What it shows |
|---|---|
| Leaderboard | One row per run group: win rate with its interval, rating, rounds, HP, error rate, coverage, speed |
| Head-to-head | Two run groups, paired fight by fight: the difference, its interval, the 99% lower bound, the cells where they disagree |
| Run history | One policy over time, with markers where the game data, cell set or enemy changed, and regression flags |
| Needs fixing | Every rejected file with its errors and the command to ingest it again |

## Repository layout

| Path | What it holds |
|---|---|
| `schema/` | JSON Schema, one file per major version (`run.v1.schema.json`) |
| `registry/` | `cellsets.yaml` (cell sets, seed roots, anchors, the sweep's pairs) and `policies.yaml` (every policy, its versions, artifact hashes and how `balance-cli` plays it) |
| `converters/` | `rollout`, `utility-ai` and `hero-ai` output to schema v1, driven by a `.bench.json` stamp |
| `ingest/` | The one ingest step: grouping, the checks, Parquet columns, the index and ledger. No Node imports, so the browser runs the same code in phase 2 |
| `scripts/` | `sweep`, `ingest`, `stamp` and `publish-data.sh` |
| `tests/` | Vitest, with fixtures copied from GachaGameKMP (`tests/fixtures/README.md` says where from) |
| `.github/workflows/` | `test`, `sweep` (by hand for now) and `ingest` (hand drops under `drop/`) |
| `app/` | The React site, from phase 2 |
| `runs/`, `needs_fixing/` | On the `data` branch only |

## Build and run

Node 22 (`.nvmrc`).

```bash
npm ci
npm test                      # typecheck, then every test

# Fight a rollout cell set with a local balance-cli build (GachaGameKMP is only read):
npm run sweep -- --game ../GachaGameKMP --cell-set ladder --data .data --dry-run

# Run a utility-ai or hero-ai benchmark by hand and stamp it, so ingest knows what made it:
npm run stamp -- --game ../GachaGameKMP -- hero-ai --party reference --tower-floors 300-350 --trials 100 --out out/a.csv

# Check and store a drop in a local copy of the data branch:
npm run ingest -- --data .data out/
```

`ingest` exits 3 when it rejected anything; the rejected files and their `.errors.json` are under
`needs_fixing/` in the data directory. `--replace` stores a run again on purpose.

### The data branch

`data` holds `runs/<cell set>/<version>/<run_id>.parquet`, `runs/index.json`, the ledger
`runs/.ledger.json` and `needs_fixing/`. `scripts/publish-data.sh` writes it as one commit with no
parent each time and moves the `data-backup` tag to the commit it replaced.

To ingest by hand through CI, push stamped output or schema v1 run files under `drop/` on `main`;
the `ingest` workflow takes only the files that push added or changed.

### Setup the workflows need

- `GAME_READ_TOKEN`: a repository secret holding a fine-grained token with read-only Contents
  access to GachaGameKMP and nothing else. The sweep needs it to check the game out. The workflows
  push the `data` branch with their own token; nothing else is needed.

`CLAUDE.md` holds the working rules.

## License

All rights reserved.
