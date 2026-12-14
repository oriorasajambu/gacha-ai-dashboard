// Calibrating an anchor: the plan's one calibration run. The same party policies fight the fixed anchor
// (the hybrid tuning at 1500) and the anchor still to be calibrated (Axion's rules, through balance-cli's
// --enemy-selector) on the same cells and seeds; how much better each party does against one than the
// other is the rating gap between the two enemies. The value is then frozen in the registry and never
// fitted again, so the scale cannot drift as new versions arrive.

import type { Anchor, CellSetDef } from '../ingest/registry.ts';
import type { PolicyRef } from '../ingest/types.ts';
import { fixedAnchors, groupMatchups, playerKey, rateScope, REFITS, type Matchup } from './ratings.ts';
import type { GroupSummary } from './summary.ts';

export interface Calibration {
  anchor: Anchor;
  cell_set: { id: string; version: string };
  data_hash: string;
  rating: number;
  low: number;
  high: number;
  parties: string[];
  cells: number;
  fights: number;
}

export class CalibrationError extends Error {}

/**
 * Works out the rating of `target` (an anchor that is not fixed yet) from the stored summaries. Only
 * party policies that fought both the target and a fixed anchor count, each only on the cells it played
 * against both. `dataHash` picks the game data; by default the newest that has such a party.
 */
export function calibrate(groups: readonly GroupSummary[], set: CellSetDef, options: { target?: string; dataHash?: string; refits?: number } = {}): Calibration {
  const fixed = fixedAnchors(set.anchors);
  if (fixed.length === 0) throw new CalibrationError(`cell set ${set.id} has no fixed anchor to calibrate against`);
  const open = set.anchors.filter((a) => !a.fixed && (!options.target || a.policy === options.target || `${a.policy}@${a.version}` === options.target));
  if (open.length === 0) {
    throw new CalibrationError(
      options.target
        ? `${options.target} is not an anchor of ${set.id} waiting for calibration; a calibrated anchor is frozen, and a changed policy needs a new version with its own anchor`
        : `every anchor of ${set.id} is fixed already; a changed policy needs a new version with its own anchor`,
    );
  }
  if (open.length > 1) throw new CalibrationError(`${set.id} has ${open.length} anchors to calibrate; name one with --anchor`);
  const target = open[0]!;
  const targetKey = `${target.policy}@${target.version}`;
  const fixedKeys = new Set(fixed.map((a) => a.player));

  const onSet = groups.filter((g) => g.cell_set.id === set.id && g.cell_set.version === set.version && g.scores);
  // For each game data hash, each party's group against the target and against each fixed anchor.
  const byHash = new Map<string, { asOf: string; parties: Map<string, { vsTarget?: GroupSummary; vsFixed: GroupSummary[] }> }>();
  for (const g of onSet) {
    const enemy = playerKey(g.enemy_policy);
    if (enemy !== targetKey && !fixedKeys.has(enemy)) continue;
    const h = byHash.get(g.data_hash) ?? { asOf: '', parties: new Map() };
    if (g.created_at > h.asOf) h.asOf = g.created_at;
    const party = playerKey(g.party_policy);
    const p = h.parties.get(party) ?? { vsFixed: [] };
    if (enemy === targetKey) p.vsTarget = g;
    else p.vsFixed.push(g);
    h.parties.set(party, p);
    byHash.set(g.data_hash, h);
  }
  const usable = (h: string) => [...(byHash.get(h)?.parties ?? [])].filter(([, p]) => p.vsTarget && p.vsFixed.length > 0);
  let dataHash = options.dataHash;
  if (dataHash === undefined) {
    dataHash = [...byHash].filter(([h]) => usable(h).length > 0).sort(([, a], [, b]) => b.asOf.localeCompare(a.asOf))[0]?.[0];
    if (dataHash === undefined) {
      throw new CalibrationError(`no party policy has fought both ${targetKey} and ${[...fixedKeys].join(', ')} on ${set.id}; run the calibration sweep first`);
    }
  }
  const parties = usable(dataHash);
  if (parties.length === 0) throw new CalibrationError(`on game data ${dataHash}, no party policy fought both ${targetKey} and a fixed anchor`);

  const matchups: Matchup[] = [];
  const policies = new Map<string, PolicyRef>([[targetKey, { id: target.policy, version: target.version }]]);
  for (const a of fixed) policies.set(a.player, a.policy);
  for (const [party, p] of parties) {
    const mine = [p.vsTarget!, ...p.vsFixed];
    // The same cells and seeds: only cells this party played against every one of these enemies.
    const cells = mine.map((g) => new Set(Object.keys(g.scores!))).reduce((x, y) => new Set([...x].filter((c) => y.has(c))));
    for (const g of mine) matchups.push(...groupMatchups(g)!.filter((m) => cells.has(m.cell)));
    policies.set(party, mine[0]!.party_policy);
  }
  const fit = rateScope({
    matchups,
    anchors: fixed,
    policies,
    seed: `calibrate/${set.id}@${set.version}/${dataHash}/${targetKey}`,
    refits: options.refits ?? REFITS,
    minAnchorFights: 0,
  });
  const result = fit.players.find((p) => p.player === targetKey)!;
  if (result.rating === null || result.low === null || result.high === null) {
    throw new CalibrationError(`the calibration fights do not pin ${targetKey} down (${result.status})`);
  }
  return {
    anchor: target,
    cell_set: { id: set.id, version: set.version },
    data_hash: dataHash,
    rating: result.rating,
    low: result.low,
    high: result.high,
    parties: parties.map(([p]) => p).sort(),
    cells: new Set(matchups.map((m) => m.cell)).size,
    fights: matchups.reduce((s, m) => s + m.w + m.d + m.l, 0),
  };
}

const round1 = (x: number) => Math.round(x * 10) / 10;

/**
 * The registry text with the calibrated anchor frozen: its one line in cellsets.yaml is replaced and
 * nothing else changes, so the file's comments and layout stay as they were. Throws when the line is
 * not where the registry's layout puts it.
 */
export function freezeAnchorInYaml(yaml: string, c: Calibration, at: string): string {
  const lines = yaml.split('\n');
  const start = lines.findIndex((l) => /^\s*- id:\s*/.test(l) && l.replace(/^\s*- id:\s*/, '').trim().replace(/^["']|["']$/g, '') === c.cell_set.id);
  if (start < 0) throw new CalibrationError(`cellsets.yaml has no cell set ${c.cell_set.id}`);
  const indent = lines[start]!.indexOf('-');
  let end = lines.findIndex((l, i) => i > start && /^\s*- id:/.test(l) && l.indexOf('-') === indent);
  if (end < 0) end = lines.length;
  const quoted = (v: string) => `["']?${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']?`;
  const pattern = new RegExp(`^(\\s*)- \\{\\s*policy:\\s*${quoted(c.anchor.policy)},\\s*version:\\s*${quoted(c.anchor.version)},.*\\}\\s*$`);
  const hits = [];
  for (let i = start; i < end; i++) if (pattern.test(lines[i]!)) hits.push(i);
  if (hits.length !== 1) throw new CalibrationError(`expected one anchor line for ${c.anchor.policy} ${c.anchor.version} under ${c.cell_set.id}, found ${hits.length}`);
  const pad = pattern.exec(lines[hits[0]!]!)![1]!;
  const parties = c.parties.map((p) => JSON.stringify(p)).join(', ');
  lines[hits[0]!] =
    `${pad}- { policy: ${c.anchor.policy}, version: "${c.anchor.version}", rating: ${round1(c.rating)}, fixed: true, ` +
    `calibrated: { data_hash: "${c.data_hash}", parties: [${parties}], fights: ${c.fights}, low: ${round1(c.low)}, high: ${round1(c.high)}, at: "${at}" } }`;
  return lines.join('\n');
}
