// One entry point for the three balance-cli modes. The stamp's mode picks the converter.

import type { Registry } from '../ingest/registry.ts';
import type { RunV1 } from '../ingest/types.ts';
import type { OutputFiles } from './common.ts';
import { convertHeroAi } from './hero-ai.ts';
import { convertRollout } from './rollout.ts';
import type { Stamp } from './stamp.ts';
import { convertUtilityAi } from './utility-ai.ts';

export { ConvertError, type OutputFiles } from './common.ts';
export { parseStamp, STAMP_ID, STAMP_SUFFIX, StampError, type Stamp } from './stamp.ts';

const CONVERTERS: Record<Stamp['mode'], (s: Stamp, f: OutputFiles, r: Registry) => Promise<RunV1[]>> = {
  rollout: convertRollout,
  'utility-ai': convertUtilityAi,
  'hero-ai': convertHeroAi,
};

export function convert(stamp: Stamp, files: OutputFiles, registry: Registry): Promise<RunV1[]> {
  return CONVERTERS[stamp.mode](stamp, files, registry);
}
