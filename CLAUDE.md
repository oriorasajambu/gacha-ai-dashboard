# CLAUDE.md

Working notes for this repository: the benchmark dashboard for the battle AI of
`oriorasajambu/GachaGameKMP`. `README.md` is the overview and the epic,
[#1](https://github.com/oriorasajambu/gacha-ai-dashboard/issues/1), is the plan. This file is the
short list of things that are easy to get wrong.

Nothing is built yet. Phase 1 (the data foundation) is the first work; see the epic.

## What is benchmarked

Only GachaGameKMP's battle AI. Nothing else, ever: no language models, no public models, no public
evals, no reported numbers from elsewhere.

- **Party policies:** every `AiPolicy` version, Axion (1), Baryon (2), Cypher (3), Dexis (4),
  Echelon (5), Fluxion (6), later Genos and Helion, and each numbered training run (run 14, run 17).
  Hand-tuned versions are frozen once shipped; a retune is a new number. The versions live in
  GachaGameKMP's `core/battle/src/commonMain/kotlin/com/minion/gacha/core/battle/ai/AiPolicy.kt`.
- **The utility AI**, by profile, and **the hero AI mode's arms** (such as `ROLE_HEALER`).
- **Enemy policies:** Axion's rules, the hybrid tuning, the utility AI, or a learned network in
  self-play.

## The game repository is read-only

- GachaGameKMP is private and is never changed from here: not `balance-cli`, not its workflows.
  If a converter needs something `balance-cli` does not write, the answer is a converter change or
  a stamp file, never a `balance-cli` change.
- The sweep workflow checks the game out at the newest commit of its default branch with a
  fine-grained token limited to that one repository and to read-only contents, saved here as a
  secret. Rio creates and rotates the token.
- `balance-cli` modes used: `rollout` (one answer line per job, each fight's outcome as `V`, `D`
  or `R` in seed order), `utility-ai --manifest M --out DIR --benchmark` (`trials.csv` plus the
  benchmark JSON) and `hero-ai --out FILE.csv` (win counts per arm and floor). The `ai` sweep mode
  is not converted. Its source is in GachaGameKMP's
  `tools/balance-cli/src/main/kotlin/com/minion/gacha/tools/balance/` (`RolloutMode.kt`,
  `UtilityAiMode.kt`, `HeroAiMode.kt`, `AiModel.kt`, `AiManifest.kt`, `AiBenchmark.kt`).

## Hard rules

### Data

- Schema v1: one file per run. A run is one party policy fighting one cell set against one enemy
  policy from one seed root (one root per cell set). Result rows are per fight, or per cell when
  the source keeps only counts (the hero AI mode); a run holds one kind, named in `source`.
- `outcome` is `win`, `loss_timeout`, `loss_dead` or `error`. `V` is a win, `D` a loss with every
  hero dead, `R` a loss at the round limit, as the game's `Outcome` type defines them.
- `success` is the main measure, not `outcome`: a damage cell counts its damage target, a boss-pool
  cell its progress.
- The comparability key is cell-set id and version, enemy policy id and version, and the game data
  hash. A different game data hash or enemy version warns; a different cell set or enemy policy
  blocks the comparison.
- A cell set's version is a hash of its cells, trials and seed roots. A learned policy carries its
  artifact hash, and validation rejects one that does not match the registry.
- A repeated `run_id` is rejected, never merged or overwritten; `--replace` is the one deliberate
  way to ingest again. The ledger (`runs/.ledger.json`, keyed by workflow run id and attempt) stops
  a sweep being ingested twice.
- Every file goes through the one ingest module, in Node for CI and in the browser worker for
  dropped files. Never write to `runs/` any other way. A file that fails any check goes to
  `needs_fixing/` with its `.errors.json`; nothing is dropped silently.
- A minor schema bump only adds optional fields. A major bump gets its own schema file and ships
  with a script that rewrites stored Parquet.
- Fight logs, replays and raw outputs are not stored.
- The `data` branch is written as one fresh commit per ingest; the previous commit is kept under a
  backup tag until the next ingest succeeds. Fight rows older than 12 months are reduced to
  per-cell counts.

### Statistics

- Every interval is 95%; every number shows how many cells and fights it rests on.
- Win rate is the mean over cells of each cell's success rate. Its interval is a two-level
  bootstrap (2,000 resamples: cells, then fights within each cell, keeping seed pairing).
- Head-to-head uses only fights both run groups played on the same cell and seed. Show the 99%
  lower bound beside the 95% interval, since GachaGameKMP's own gates use it. p-value: sign-flip
  permutation on per-cell differences, 10,000 permutations. Say "A wins more" only when the 95%
  interval excludes zero.
- No significance marks on the leaderboard, only for a pair the user picked.
- An error is scored as a failure and also counted in a separate error rate.
- Ratings: Bradley-Terry by maximum likelihood on the Elo scale, with a difficulty term per cell.
  The hybrid tuning is fixed at 1500; Axion's rules are calibrated once with
  `--enemy-selector` and then frozen in the registry. A version with no chain of fights to an
  anchor shows as "unanchored", never as a number. A rating shows after 1,000 fights against
  anchors.
- Speed is compared only as a ratio to the rules policy on the same machine, never as raw time,
  and per-action and per-fight ratios are never put on one axis. The 2x line is GachaGameKMP's
  limit.
- Summaries, intervals and ratings are computed at ingest. Only head-to-head computes in the
  browser, on two run groups.

### Site

- Show win rates as a point with a whisker, never a bar.
- A view that needs single fights says so for a count run instead of showing zeros.
- Holdout cell sets are listed first; a calibration set carries a note that policies were tuned
  on it.
- The Pages site is public, which Rio agreed to on 14 December 2026. Publish nothing beyond the
  benchmark data: no tokens, no game source, no fight logs.
- Local mode (`npm run dash`) binds to 127.0.0.1 only.

## Stack

React and TypeScript on Vite, DuckDB-Wasm in a Web Worker, Observable Plot for charts, Ajv for
JSON Schema checks. Node for the scripts. The drop zone uses the File System Access API (Chrome or
Edge).

## Tests

- Each converter is tested on real `balance-cli` output: `utility-ai` on the golden files in
  GachaGameKMP's `tools/balance-cli/src/test/resources/golden/` and `utility-ai/`, `hero-ai` on the
  CSVs in its `docs/reports/data/`, `rollout` on a small sweep saved as a fixture in phase 1. Copy
  the fixtures in; never read them from the game checkout at test time.
- The stats library is tested against hand-checked fixtures before any page uses it.
- Seeded randomness only in tests, so a bootstrap result is reproducible.

## Plans, issues and pull requests

- An epic, a project or any plan that spans several issues follows `.github/epic_template.md`
  (`gh issue create --body-file`; GitHub does not offer it in the new-issue form). Each of its
  issues follows `.github/ISSUE_TEMPLATE/sub_issue.md`, names its parent on the first line and is
  linked as a GitHub sub-issue; the epic's Sub-issues checklist is kept current. #1 is the model.
- Labels: `type:epic`, `type:workstream` or `type:task`, plus the `area:*` it touches.
- Every phase ends at its gate (see #1). A phase is not closed until its gate passes.

## Style

TypeScript in strict mode. Comments explain why a thing is shaped the way it is, not what the code
does. Trailing commas, 100-column soft wrap.
