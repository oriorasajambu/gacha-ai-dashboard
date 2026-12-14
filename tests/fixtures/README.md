# Test fixtures

Copied in, never read from the game checkout at test time (CLAUDE.md).

| Fixture | What it is | Where it came from |
|---|---|---|
| `utility-ai/utility/` | `screening.csv` and `metadata.json` of a screen-only `utility-ai` run | GachaGameKMP `tools/balance-cli/src/test/resources/golden/utility-ai/files/utility/`, balance-cli's own golden output |
| `hero-ai/*.csv` | `hero-ai --out` reports | GachaGameKMP `docs/reports/data/`; the commands are in `docs/reports/AI_ABLATION_ROLES.md` and `AI_COMPARISON_ACHERON.md` |
| `rollout/rollout-mini.rollout.jsonl` | `rollout --timing` answers for `rollout-mini`, 3 cells x 4 fights x 3 policy pairs | Fought by GachaGameKMP's parity-checked Python replica (`python_port/game_sim/research/rollouts.py`, `PythonRollouts`), which answers in balance-cli's own line format, because balance-cli could not be built where this fixture was made. Replace it with the first CI sweep's output of the same cell set. |
| `registry/` | The tests' cell sets; the policies are the real `registry/policies.yaml` | `utility-golden.json` is the manifest the golden run's `metadata.json` records |

The `.bench.json` stamps were written by hand for these files: `game.commit` is null (the reports name no
commit), and the data hash is GachaGameKMP's content manifest at 2563b64 (content version 182).
`v4-accept-A-easy.csv` holds the `HYBRID_CANDIDATE` arm, which no registered policy plays, and its stamp
names a cell set whose floors it does not match: it is the file ingest must reject.
