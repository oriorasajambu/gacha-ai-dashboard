// hero-ai --out FILE.csv: one row per arm and tower floor with its wins (Table.kt's CSV), from
// GachaGameKMP tools/balance-cli/.../HeroAiMode.kt. Only counts survive, so every run from it is a
// count run. Each arm changes only the party; the enemies always play the hybrid, at the version
// `--ai-policy` names or the game's newest tuning.

import { HERO_AI_DEFAULTS, type HeroAiSetup, type PolicyDef, type Registry } from '../ingest/registry.ts';
import type { CellCountRow, PolicyRef, RunV1 } from '../ingest/types.ts';
import { buildRun, cellSetOf, ConvertError, int, num, type OutputFiles, parseCsv, requireColumns } from './common.ts';
import { flag, option, type Stamp } from './stamp.ts';

const COLUMNS = ['arm', 'floor', 'wins', 'fights', 'win_rate', 'mean_rounds', 'mean_survivors'];

export function heroAiSetup(args: string[]): { setup: HeroAiSetup; trials: number } {
  const floors = option(args, 'tower-floors');
  let range: [number, number] = HERO_AI_DEFAULTS.floors;
  if (floors !== undefined) {
    const m = /^(\d+)-(\d+)$/.exec(floors);
    if (!m) throw new ConvertError(`--tower-floors ${floors} is not FIRST-LAST`);
    range = [Number(m[1]), Number(m[2])];
  }
  const heroes = option(args, 'party-heroes');
  return {
    setup: {
      hero: option(args, 'hero') ?? HERO_AI_DEFAULTS.hero,
      party: option(args, 'party') ?? HERO_AI_DEFAULTS.party,
      party_heroes: heroes ? heroes.split(',').map((h) => h.trim()) : [],
      floors: range,
      seed: option(args, 'seed') ?? HERO_AI_DEFAULTS.seed,
      run_seed: option(args, 'run-seed') ?? HERO_AI_DEFAULTS.run_seed,
      level: Number(option(args, 'level') ?? HERO_AI_DEFAULTS.level),
      talents_all: flag(args, 'talents-all'),
    },
    trials: Number(option(args, 'trials') ?? 100),
  };
}

function sameSetup(a: HeroAiSetup, b: Record<string, unknown>): boolean {
  const s = b as unknown as HeroAiSetup;
  // --party-heroes replaces --party, so the party option does not matter when heroes are named.
  const party = a.party_heroes.length > 0 || s.party === a.party;
  return (
    party &&
    s.hero === a.hero &&
    s.party_heroes.join(',') === a.party_heroes.join(',') &&
    s.floors[0] === a.floors[0] && s.floors[1] === a.floors[1] &&
    s.seed === a.seed && s.run_seed === a.run_seed &&
    s.level === a.level && s.talents_all === a.talents_all
  );
}

function hybridFor(registry: Registry, version: string): PolicyDef {
  const found = [...registry.policies.values()].find((p) => p.tuning === 'hand_tuned' && p.sides.includes('party') && String(p.ai_policy) === version);
  if (!found) throw new ConvertError(`no registered party policy plays AI policy ${version}`);
  return found;
}

function partyPolicy(registry: Registry, arm: string, hybridVersion: string): PolicyRef {
  if (arm === 'HYBRID') return { id: hybridFor(registry, hybridVersion).id, version: hybridVersion };
  if (arm === 'RULES') return { id: 'axion', version: '1' };
  const byArm = [...registry.policies.values()].find((p) => p.hero_ai_arm === arm);
  if (!byArm) {
    throw new ConvertError(arm === 'HYBRID_CANDIDATE'
      ? 'the HYBRID_CANDIDATE arm plays a tuning from a file; register it as a policy with hero_ai_arm HYBRID_CANDIDATE first'
      : `arm ${arm} has no policy in registry/policies.yaml (hero_ai_arm: ${arm})`);
  }
  // The utility AI's profile is the bundled one, which the game data hash already pins.
  const version = byArm.versions === 'any' ? `bundled-${hybridVersion}` : hybridVersion;
  return { id: byArm.id, version };
}

export async function convertHeroAi(stamp: Stamp, files: OutputFiles, registry: Registry): Promise<RunV1[]> {
  const text = files.get(stamp.output.split('/').pop()!) ?? [...files.values()][0];
  if (text === undefined) throw new ConvertError('the hero-ai output file is missing');
  const rows = parseCsv(text, stamp.output);
  requireColumns(rows, COLUMNS, stamp.output);
  const { setup, trials } = heroAiSetup(stamp.args);
  const set = cellSetOf(registry, stamp, () =>
    [...registry.cellSets.values()].find((s) => s.source === 'hero-ai' && s.trials.main === trials && sameSetup(setup, s.setup)),
  );
  if (set.source !== 'hero-ai') throw new ConvertError(`cell set ${set.id} is not a hero-ai cell set`);

  const hybrid = registry.policies.get('hybrid');
  const hybridVersion = option(stamp.args, 'ai-policy') ?? hybrid?.latest;
  if (hybridVersion === undefined) throw new ConvertError('registry/policies.yaml gives the hybrid no latest version');
  const enemy: PolicyRef = { id: 'hybrid', version: hybridVersion };

  const byArm = new Map<string, CellCountRow[]>();
  rows.forEach((r, i) => {
    const at = `${stamp.output} line ${i + 2}`;
    const fights = int(r.fights, `${at} fights`);
    const wins = int(r.wins, `${at} wins`);
    const row: CellCountRow = {
      cell_id: `floor_${int(r.floor, `${at} floor`)}`,
      family: 'VICTORY',
      fights,
      successes: wins,
      wins,
      mean_rounds: num(r.mean_rounds, `${at} mean_rounds`),
      mean_survivors: num(r.mean_survivors, `${at} mean_survivors`),
    };
    byArm.set(r.arm!, [...(byArm.get(r.arm!) ?? []), row]);
  });

  const runs: RunV1[] = [];
  for (const [arm, cells] of byArm) {
    runs.push(await buildRun({
      source: 'hero-ai', stamp, set, seedRoot: set.seed_roots.main!,
      party: partyPolicy(registry, arm, hybridVersion), enemy, cells,
    }));
  }
  return runs;
}
