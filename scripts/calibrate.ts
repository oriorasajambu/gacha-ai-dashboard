// npm run calibrate -- --data DIR --cell-set ID [--anchor axion] [--data-hash HASH] [--write] [--registry DIR]
//
// Works out the rating of a cell set's anchor that is not fixed yet (Axion's rules) from the calibration
// fights stored on the data branch: party policies that fought both it and the hybrid tuning, on the same
// cells and seeds. Prints the rating and its range; with --write, freezes it in registry/cellsets.yaml,
// after which it is never fitted again. Then npm run summarize rates every scope against it.

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadRegistry, parseCellSets } from '../ingest/registry.ts';
import { calibrate, CalibrationError, freezeAnchorInYaml } from '../stats/calibration.ts';
import { SUMMARIES_PATH, type Summaries } from '../stats/summary.ts';
import { fail, isMain, parseArgs, ROOT, str } from './cli.ts';

async function main(): Promise<void> {
  const { options } = parseArgs(process.argv.slice(2).filter((a) => a !== '--'), ['write']);
  const data = str(options, 'data') ?? fail('--data DIR is required: the data branch checkout');
  const setId = str(options, 'cell-set') ?? fail('--cell-set ID is required');
  const registryDir = str(options, 'registry') ?? join(ROOT, 'registry');
  const registry = await loadRegistry((p) => readFile(join(registryDir, p), 'utf8'));
  const set = registry.cellSets.get(setId) ?? fail(`registry/cellsets.yaml has no cell set ${setId}`);
  let summaries: Summaries;
  try {
    summaries = JSON.parse(await readFile(join(data, SUMMARIES_PATH), 'utf8')) as Summaries;
  } catch {
    fail(`${join(data, SUMMARIES_PATH)} is missing: ingest the calibration sweep first`);
  }
  try {
    const c = calibrate(summaries.groups, set, { target: str(options, 'anchor'), dataHash: str(options, 'data-hash') });
    const name = `${c.anchor.policy} ${c.anchor.version}`;
    process.stdout.write(
      `${name} on ${set.id}: ${c.rating.toFixed(1)} (95% range ${c.low.toFixed(1)} to ${c.high.toFixed(1)}), ` +
        `from ${c.fights} fights on ${c.cells} cells by ${c.parties.join(', ')}, game data ${c.data_hash.slice(0, 8)}.\n`,
    );
    if (options.get('write') !== true) {
      process.stdout.write('Nothing written; add --write to freeze it in registry/cellsets.yaml.\n');
      return;
    }
    const path = join(registryDir, 'cellsets.yaml');
    const text = freezeAnchorInYaml(await readFile(path, 'utf8'), c, new Date().toISOString().slice(0, 10));
    // The edited file must still read, with the anchor fixed and the cell set's version unchanged.
    const reread = (await parseCellSets(text, (p) => readFile(join(registryDir, p), 'utf8'))).get(set.id)!;
    const frozen = reread.anchors.find((a) => a.policy === c.anchor.policy && a.version === c.anchor.version);
    if (!frozen?.fixed || reread.version !== set.version) throw new CalibrationError('the edited cellsets.yaml does not read back as expected; nothing written');
    await writeFile(path, text);
    process.stdout.write(`Froze ${name} at ${frozen.rating} in ${path}. Run npm run summarize on the data to rate against it.\n`);
  } catch (e) {
    if (e instanceof CalibrationError) fail(e.message);
    throw e;
  }
}

if (isMain(import.meta.url)) await main();
