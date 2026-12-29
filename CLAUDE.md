# CLAUDE.md

Working notes for this repository: the benchmark dashboard for the battle AI of
`oriorasajambu/GachaGameKMP`. `README.md` is the overview and the epic,
[#1](https://github.com/oriorasajambu/gacha-ai-dashboard/issues/1), is the plan. This file is the
short list of things that are easy to get wrong.

Phase 1 (the data foundation) is merged; phase 2 (the stats library, the site and local mode) is
in review, phase 3 (head-to-head, run history and regression flags) is stacked on it, and phase 4
(ratings) on phase 3. See the epic and README's Status.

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
  or `R` in seed order), `utility-ai --manifest M --out DIR` (`trials.csv`, or `screening.csv`
  with `--screen-only`, plus `metadata.json`) and `hero-ai --out FILE.csv` (win counts per arm and
  floor).
- `balance-cli` output does not say what made it. Every output is ingested with a `.bench.json`
  stamp beside it (`npm run stamp`, or the sweep writes it): the game commit, whether the checkout
  was dirty, the game data hash (SHA-256 of `content/manifest.json`), the command line with paths
  made relative, and a machine fingerprint. A rollout stamp also maps each arm to its policy pair. The `ai` sweep mode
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
- `run_id` is `<party>-<cell set>-<12 hex>`, a hash of source, both policies (with artifact
  hashes), cell set id and version, seed root, game data hash and commit. Ingest recomputes it.
- A repeated `run_id` is rejected, never merged or overwritten; `--replace` is the one deliberate
  way to ingest again. The ledger (`runs/.ledger.json`, keyed by workflow run id and attempt, or by
  commit for a pushed hand drop) stops a drop being ingested twice.
- A group (a stamp and its output) is accepted or rejected whole, so a sweep is never half stored.
- Every file goes through the one ingest module, in Node for CI and in the browser worker for
  dropped files. Never write to `runs/` any other way. A file that fails any check goes to
  `needs_fixing/` with its `.errors.json`; nothing is dropped silently.
- A minor schema bump only adds optional fields. A major bump gets its own schema file and ships
  with a script that rewrites stored Parquet.
- Fight logs, replays and raw outputs are not stored.
- The `data` branch is written as one fresh commit per ingest by `scripts/publish-data.sh`; the
  previous commit is kept under the `data-backup` tag until the next publish succeeds. Fight rows older than 12 months are reduced to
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
- Speed is compared only as a ratio to the rules policy on the same machine, and per-action and
  per-fight ratios are never put on one axis. The 2x line is GachaGameKMP's limit.
- Time per fight (Rio asked for it on 22 December 2026, because the ratio alone read as a speedup)
  is the raw time beside the ratio: all the nanoseconds over all the fights, on the machine that ran
  the sweep. It is never compared across machines: the board shows the times of the rows timed on the
  newest timed row's machine and hides the rest with a note (`keepOneMachine`). The ratio column is
  labelled "Time vs Axion", not "Speed", so it is not read as a speedup. balance-cli times a job, so the sweep cuts each cell into `TIMING_PARTS` jobs
  (`scripts/sweep-plan.ts`); the seeds, answers and run ids do not change with the cut. Its range
  (`stats/speed.ts`) is a 95% bootstrap that keeps every cell and redraws each cell's timed parts,
  seeded `<group id>/time`; cells are not redrawn, since the cell set is fixed and a redrawn mix of
  slow and fast cells says nothing about the policy. A run timed as one job per cell has a time and no
  range, and a summary written before the time existed takes it from the index (`withIndexTimes`).
- Kotlin against Rust (`npm run engines`, the `engines` workflow, by hand) builds balance-cli from
  two GachaGameKMP commits on the same game data, by default 4.37.1's last commit (`ccf4f5a`, the
  last Kotlin engine) and `main`. Each runs as one long-lived `rollout --jobs - --out -` process on one
  thread, so the JVM stays warm; every (arm, cell) job starting at trial 0 is fought once on each
  first, untimed, then the two take turns job by job. The Kotlin checkout ships its networks as
  `.json`, so missing `.safetensors` paths fall back to them and Fluxion's former routing hash is
  accepted (`formerArtifacts`). Each engine's time has time per fight's range; Rust over Kotlin's
  range redraws each cell's pairs of parts (the same job on both) together (`stats/engines.ts`).
  Fights that end differently are counted and shown, never dropped. The comparisons live in
  `engines/index.json` on the data branch, newest first; the Speed page shows the newest.
- A summary's `outcomes` holds the round-limit and every-hero-dead shares of a fight run, each
  bootstrapped like the win rate (seeded `<group id>/outcome/<kind>`); null for a count run. A summary
  written before it has none, and the site then shows those shares from `scores` with no interval.
- Head-to-head's per-cell differences (`cellDifferences` in `stats/paired.ts`) redraw each cell's fight
  pairs, seeded `<pair seed>/cell/<cell id>`. No cell gets a verdict of its own.
- Summaries, intervals and ratings are computed at ingest. Only head-to-head computes in the
  browser, on two run groups.
- A run group is party policy (id, version) x enemy policy (id, version) x cell set (id, version) x
  game data hash. Its summary in `runs/summaries.json` comes from its newest run; the bootstrap is
  seeded with the group id (or `<group id>/<family>`), so the same rows always give the same
  interval. `npm run summarize` rebuilds the file from Parquet when `stats/` changes.
- A count run (hero AI) bootstraps like a fight run: drawing a cell's n fights with replacement
  only depends on how many succeeded. Seed pairing only matters in head-to-head.
- Head-to-head (`stats/paired.ts`) pairs fights by cell and seed; a seed played twice pairs its
  occurrences in order. If either side is a count run it pairs by cell and says so. The difference
  is the mean over shared cells of each cell's A minus B. Its bootstrap resamples cells, then the
  fight pairs within each cell (binomially per side for count cells), seeded with `pairSeed(a, b)`
  so the page and ingest give the same numbers.
- The 99% lower bound is one-sided (the 0.01 quantile), as GachaGameKMP's
  `python_port/game_sim/research/gates.py` uses it (z = 2.326). Its older judge scripts use 2.576;
  don't copy those.
- Regression flags: a line is one party policy id against one enemy (id and version) on one cell
  set version and game data hash (`chainKey`). Each group is compared with the one before it in
  that line by `created_at`, and flagged when the 95% interval of new minus old is below zero.
  Ingest recomputes the lines its new runs touch (reading older rows through `DataStore.readRows`);
  `npm run summarize` recomputes every line. A summary written before phase 3 has no `regression`
  field, which the site shows as "not checked yet".
- Ratings (`stats/ratings.ts`, written to `runs/ratings.json`): one fit per scope, a cell set
  version and game data hash, over every run group in it whatever the enemy. A player is
  `policy@version` on either side, so Axion's rules as a party and as an enemy are one player, and
  self-play links learned versions. P(party scores) = logistic(ln10/400 x (party - enemy + cell)).
  A success is a win, a round-limit loss without success half a win, anything else a loss; a count
  run has no draws. The summary keeps per-cell `scores` ([wins, draws, losses]) for this; a summary
  without them is left out of the fit.
- The fit is Newton's method with a weak prior (sd 1000, at 1500 for policies and 0 for cells) so a
  perfect record stays finite. Whether a policy is pinned to the anchors is decided exactly, from
  the null space of the information matrix, not from the prior: a party that only ever meets fixed
  enemies is unanchored, because easier cells and a stronger party look the same. A pairing where
  one policy plays both sides (the ladder's `axion` party against `axion@1`) ties the cells down.
- Ranges: 1,000 refits (cells with replacement, then each matchup's fights redrawn), seeded with
  `ratings/<scope key>`. Pair differences come from the same refits. Status is `anchor`, `rated`,
  `few_fights` (under 1,000 fights against fixed anchors, number hidden) or `unanchored`.
- Ingest fits again the scopes its new runs touch and any scope whose fixed anchors changed in the
  registry; `npm run summarize` fits every scope.
- Calibration (`stats/calibration.ts`, `npm run calibrate`, the `calibrate` workflow) uses only
  parties that fought both the anchor being calibrated and a fixed anchor, on one game data hash,
  each on the cells it played against all of them. `--write` changes only that anchor's line in
  `registry/cellsets.yaml`; anchors are not part of a cell set's version, so freezing one leaves
  every run comparable. A frozen anchor is refused if calibrated again.

### Site

- Show win rates as a point with a whisker, never a bar.
- A view that needs single fights says so for a count run instead of showing zeros.
- Holdout cell sets are listed first; a calibration set carries a note that policies were tuned
  on it.
- The Pages site is public, which Rio agreed to on 14 December 2026. Publish nothing beyond the
  benchmark data: no tokens, no game source, no fight logs.
- Local mode (`npm run dash`) binds to 127.0.0.1 only.
- The summary strip above the leaderboard (`app/src/model/overview.ts`) reads the board's own rows and
  shows estimates only; it never claims one policy beats another. That stays on head-to-head.
- Chart tooltips use Plot's pointer `tip` (it answers a tap too), never a bare SVG `title`. Tables sit
  in a `.table-scroll` box so a phone scrolls the table, not the page. Run details open in a side
  panel (`Drawer`, a modal `<dialog>`).
- The leaderboard opens on its newest game data (`NEWEST_DATA`, the highest content version on that
  board), so an older run never tops it once new content is swept. Win rate vs speed follows the same
  filter.
- The leaderboard shows one chart at a time (`BOARD_CHARTS`): win rate, the cell map (`model/cells.ts`,
  from each summary's `scores`), cell spread (`cellSpread`: each policy's per-cell rates as a box from
  its first to third quartile, a range rather than a bar from zero, with every cell as a dot and the mean
  as a ring), difficulty (`difficultyCurve`: small panels of per-cell rates, cells ranked easiest first),
  how fights end, fight totals (stacked count bars, `fightTotals`), fight
  length (each run's share of fights still going after each round, `stillGoing`, read from Parquet when
  the view is picked; one small panel per policy, the others faint behind it, so lines never need more
  colours than the theme has) and each enemy (`model/enemies.ts`), which ignores the enemy picker and
  never claims one enemy's result beats another's. Damage (`runDamage`, `damageBoxes`) shows each
  policy's damage per fight as a box per outcome, read from Parquet when picked. Run details add a map
  of wins and round-limit losses by rounds lasted and heroes left (`roundsBySurvivors`). Head-to-head draws the two fight-length lines on one
  panel. An outcome always takes the same colour (`OUTCOME_COLOURS`). Counts (fight totals, fight
  length, heroes alive) may be bars; a rate never is.
- Colours come from the GachaGameKMP redesign mockups and live only as tokens at the top of
  `app/src/styles.css`: gold `--accent` for actions and the current page, cyan `--data` for chart
  points, focus and selection, `--warn` and `--error` for limits and regressions. Charts use the
  tokens (`var(--data)`, `SERIES`), never a hex value. `tests/theme.test.tsx` holds every text
  colour to 4.5:1 and every chart colour to 3:1 in both themes.
- The theme follows the system until the reader picks Dark or Light (`ThemeToggle`, stored in
  localStorage). Fonts are Inter and Chakra Petch, both OFL, bundled from npm so the public site
  loads nothing from a third party.
- The Pages site publishes `runs/` without `.ledger.json`, and `needs_fixing/index.json` without
  the rejected files.
- Page logic lives in `app/src/model/` as plain functions with Node tests; React components only
  render. The browser writes Parquet through `ingest/sql.ts`, whose output a test compares with the
  Node writer's.

### Registry

- A policy is registered once with every version it has. Learned versions pin their artifact hash
  (`artifacts`), and the sweep checks the game's network file against it before fighting; a new
  network is a new version, never an edit.
- The game ships its networks as `.safetensors` (GachaGameKMP #682); a network's own `sha256` sits in
  the header's `policy` metadata and is unchanged. When the game re-encodes the same networks, the old
  hash moves to `former_artifacts`, so stored runs stay valid; this happened once, for Fluxion's
  routing file.
- Fluxion routes by game mode, so one policy pair can need several `balance-cli` arms. A run is the
  policy pair, not the arm.
- A rollout seed is `seed_root * 1e9 + cell index * 1e6 + trial`, computed as a 64-bit integer and
  kept as a decimal string everywhere JSON would round it.
- Changing a cell set's cells, trials, seed roots or setup changes its version, and runs on the old
  version stop being comparable. Add a new cell set instead of editing one that holds data.
- The `ladder` cells were picked because they separate the policies (the game's frozen stance cells
  and three towers); later stages are lost by every policy in a few rounds.

## Stack

React and TypeScript on Vite, DuckDB-Wasm in a Web Worker, Observable Plot for charts, Ajv for
JSON Schema checks. Node for the scripts. The drop zone uses the File System Access API (Chrome or
Edge).

## Tests

- Each converter is tested on real `balance-cli` output: `utility-ai` on the golden files in
  GachaGameKMP's `tools/balance-cli/src/test/resources/golden/` and `utility-ai/`, `hero-ai` on the
  CSVs in its `docs/reports/data/`, `rollout` on a small sweep saved as a fixture in phase 1. Copy
  the fixtures in; never read them from the game checkout at test time.
- The rollout fixture was made with GachaGameKMP's Python replica because `balance-cli` could not
  be built where phase 1 was written. Replace it with the first CI sweep's output of the
  `rollout-mini` cells (`tests/fixtures/README.md`).
- Never copy a learned network or other game source into this repository: it is public. Tests use
  stand-in files with the registered hash.
- The stats library is tested against hand-checked fixtures before any page uses it.
- Gate 2: `tests/fixtures/leaderboard/expected.json` holds leaderboard rows worked out by hand from
  the fixtures (its README shows the working); `tests/leaderboard.test.ts` must match it.
- Gate 3: `tests/fixtures/regression/` holds four drops of one policy on `rollout-mini`, one of
  them a planted regression and one on new game data (its README gives the outcomes);
  `tests/regression.test.ts` must flag the planted one and only it.
- Gate 4: `tests/ratings.test.ts` draws a league from known ratings and must recover them within
  their ranges, keep the anchors fixed, narrow every range as fights are added, and calibrate
  Axion's rules back to the rating it was drawn with.
- No browser runs in CI or in this sandbox; `tests/pages.test.tsx` renders the pages to HTML in
  Node.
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
