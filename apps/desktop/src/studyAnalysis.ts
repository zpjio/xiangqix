import type { DepthCeiling, EngineSearchMode } from './types/xiangqi';

/** How long a position must sit still before a scrub glance upgrades to a deep search. */
export const SCRUB_SETTLE_MS = 1000;

/** Short movetime used only while the user is stepping through moves. */
export const SCRUB_MOVETIME_MS = 800;

export type StudyLiveSearch = {
  mode: EngineSearchMode;
  thinkdepth: number;
  moveTimeMs: number;
};

/**
 * Study analysis budget.
 * Sitting on a position searches without a depth cap.
 * A ceiling stops at that depth so two positions can be compared.
 * Fast move scrubbing uses a short movetime, then settles back.
 */
export function resolveStudyLiveSearch(opts: {
  depthCeiling: DepthCeiling;
  scrubGlance: boolean;
}): StudyLiveSearch {
  if (opts.scrubGlance) {
    return {
      mode: 'movetime',
      thinkdepth: opts.depthCeiling ?? 24,
      moveTimeMs: SCRUB_MOVETIME_MS,
    };
  }
  if (opts.depthCeiling != null) {
    return {
      mode: 'depth',
      thinkdepth: opts.depthCeiling,
      moveTimeMs: SCRUB_MOVETIME_MS,
    };
  }
  return {
    mode: 'infinite',
    thinkdepth: 24,
    moveTimeMs: SCRUB_MOVETIME_MS,
  };
}
