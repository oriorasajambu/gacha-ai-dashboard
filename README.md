# gacha-ai-dashboard

A benchmark dashboard for the battle AI of
[GachaGameKMP](https://github.com/oriorasajambu/GachaGameKMP). It ranks every `AiPolicy` version,
from the hand-tuned Axion (1) to Fluxion (6) and each numbered training run, plus the experimental
utility AI and the arms of the hero AI mode, on the same frozen cell sets and seeds.

Nothing else is benchmarked: no language models and no public evals.

## Status

Planning is finished and nothing is built yet. The plan is the epic,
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

## Repository layout (planned)

| Path | What it holds |
|---|---|
| `schema/` | JSON Schema, one file per major version |
| `registry/` | `cellsets.yaml` and `policies.yaml` |
| `converters/` | `rollout`, `utility-ai` and `hero-ai` output to schema v1 |
| `scripts/` | `sweep`, `ingest`, `stamp` |
| `app/` | The React site |
| `.github/workflows/` | The sweep, ingest and Pages deploy workflows |
| `runs/`, `needs_fixing/` | On the `data` branch only |

## Build

Nothing to build yet. Once phase 2 lands:

```bash
npm ci
npm test
npm run dash      # the site on 127.0.0.1, with the drop zone
```

`CLAUDE.md` holds the working rules.

## License

All rights reserved.
