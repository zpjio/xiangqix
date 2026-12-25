import type { DepthCeiling, EngineSearchMode, SyncStudyStrength } from './types/xiangqi';

/** How long a position must sit still before a scrub glance upgrades to a deep search. */
export const SCRUB_SETTLE_MS = 1000;

/** Short movetime used only while the user is explicitly in movetime scrub mode. */
export const SCRUB_MOVETIME_MS = 800;

/** Adaptive study position debounce: single step stays snappy, rapid scrubbing coalesces without double-restarts. */
export const STUDY_SINGLE_STEP_DEBOUNCE_MS = 55;
export const STUDY_RAPID_SCRUB_DEBOUNCE_MS = 160;
export const STUDY_RAPID_SCRUB_WINDOW_MS = 400;

/** Minimum depths required before real-time study play stamps a move with 妙/优/良/缓/败. */
export const LIVE_QUALITY_MIN_BEFORE_DEPTH = 10;
export const LIVE_QUALITY_MIN_AFTER_DEPTH = 12;

export function resolveStudyDebounceMs(
  msSinceLastFenChange: number,
  linkObserveActive: boolean,
): number {
  if (linkObserveActive) {
    // Vision debounce already filtered animation frames; launch single external moves
    // promptly while still coalescing rapid multi-ply catch-up bursts.
    return msSinceLastFenChange <= STUDY_RAPID_SCRUB_WINDOW_MS
      ? SYNC_STUDY_DEBOUNCE_MS
      : SYNC_STUDY_SINGLE_MOVE_DEBOUNCE_MS;
  }
  return msSinceLastFenChange <= STUDY_RAPID_SCRUB_WINDOW_MS
    ? STUDY_RAPID_SCRUB_DEBOUNCE_MS
    : STUDY_SINGLE_STEP_DEBOUNCE_MS;
}

/** Prompt debounce (ms) for a single settled external move during Link Observe. */
export const SYNC_STUDY_SINGLE_MOVE_DEBOUNCE_MS = 75;

/** Coalescing debounce window (ms) for rapid multi-move bursts during Link Observe. */
export const SYNC_STUDY_DEBOUNCE_MS = 220;

/** Standard budgeted search cap for Link Observe sync analysis (gives MultiPV=2 enough depth). */
export const SYNC_STUDY_STANDARD_MOVETIME_MS = 2200;
export const SYNC_STUDY_STANDARD_DEPTH = 20;

/** Fast budgeted search cap for low-end machines or backpressure step-down. */
export const SYNC_STUDY_FAST_MOVETIME_MS = 600;
export const SYNC_STUDY_FAST_DEPTH = 14;

/** Vision latency p95 hysteresis thresholds (ms) for automatic backpressure protection. */
export const OBSERVE_BACKPRESSURE_HIGH_MS = 120;
export const OBSERVE_BACKPRESSURE_LOW_MS = 60;
export const OBSERVE_BACKPRESSURE_TRIGGER_MS = 4000;
export const OBSERVE_BACKPRESSURE_RECOVER_MS = 10000;

export type StudyLiveSearch = {
  mode: EngineSearchMode;
  thinkdepth: number;
  moveTimeMs: number;
  /** Optional MultiPV ceiling applied in budgeted Observe modes to curb CPU load. */
  multipvCap?: 1 | 2 | 3;
};

/**
 * Study analysis budget.
 * - Normal Study: sitting on a position searches without a depth cap unless `depthCeiling` is set;
 *   fast move scrubbing uses a short movetime, then settles back.
 * - Link Observe: defaults to budgeted search (`budget` = movetime + depth cap + soft early stop)
 *   so the engine finishes cleanly per position without saturating CPU or starving vision.
 */
export function resolveStudyLiveSearch(opts: {
  depthCeiling: DepthCeiling;
  scrubGlance: boolean;
  linkObserveActive?: boolean;
  syncStudyStrength?: SyncStudyStrength;
  observeDeepOverride?: boolean;
  backpressureActive?: boolean;
}): StudyLiveSearch | null {
  if (opts.linkObserveActive) {
    const strength = opts.syncStudyStrength ?? 'standard';
    if (strength === 'off' && !opts.observeDeepOverride) {
      return null;
    }
    if (opts.backpressureActive) {
      return {
        mode: 'budget',
        thinkdepth: strength === 'fast' ? 12 : SYNC_STUDY_FAST_DEPTH,
        moveTimeMs: strength === 'fast' ? 350 : SYNC_STUDY_FAST_MOVETIME_MS,
        multipvCap: 1,
      };
    }
    if (opts.observeDeepOverride || strength === 'deep') {
      return {
        mode: 'infinite',
        thinkdepth: 24,
        moveTimeMs: SCRUB_MOVETIME_MS,
        multipvCap: 3,
      };
    }
    if (strength === 'fast') {
      return {
        mode: 'budget',
        thinkdepth: SYNC_STUDY_FAST_DEPTH,
        moveTimeMs: SYNC_STUDY_FAST_MOVETIME_MS,
        multipvCap: 1,
      };
    }
    return {
      mode: 'budget',
      thinkdepth: SYNC_STUDY_STANDARD_DEPTH,
      moveTimeMs: SYNC_STUDY_STANDARD_MOVETIME_MS,
      multipvCap: 2,
    };
  }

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
