import { describe, expect, it } from 'vitest';
import {
  resolveStudyDebounceMs,
  resolveStudyLiveSearch,
  SCRUB_MOVETIME_MS,
  STUDY_RAPID_SCRUB_DEBOUNCE_MS,
  STUDY_SINGLE_STEP_DEBOUNCE_MS,
  SYNC_STUDY_DEBOUNCE_MS,
  SYNC_STUDY_SINGLE_MOVE_DEBOUNCE_MS,
  SYNC_STUDY_FAST_DEPTH,
  SYNC_STUDY_FAST_MOVETIME_MS,
  SYNC_STUDY_STANDARD_DEPTH,
  SYNC_STUDY_STANDARD_MOVETIME_MS,
} from './studyAnalysis';

describe('resolveStudyLiveSearch', () => {
  it('keeps searching when no ceiling is set in normal Study mode', () => {
    expect(resolveStudyLiveSearch({ depthCeiling: null, scrubGlance: false })).toEqual({
      mode: 'infinite',
      thinkdepth: 24,
      moveTimeMs: SCRUB_MOVETIME_MS,
    });
  });

  it('stops at the chosen ceiling in normal Study mode', () => {
    expect(resolveStudyLiveSearch({ depthCeiling: 18, scrubGlance: false })).toMatchObject({
      mode: 'depth',
      thinkdepth: 18,
    });
  });

  it('uses a short movetime while scrubbing, then the ceiling still applies after settle', () => {
    expect(resolveStudyLiveSearch({ depthCeiling: 30, scrubGlance: true })).toMatchObject({
      mode: 'movetime',
      moveTimeMs: SCRUB_MOVETIME_MS,
    });
    expect(resolveStudyLiveSearch({ depthCeiling: 30, scrubGlance: false })).toMatchObject({
      mode: 'depth',
      thinkdepth: 30,
    });
  });

  it('uses budgeted search by default during Link Observe (standard strength)', () => {
    expect(SYNC_STUDY_STANDARD_MOVETIME_MS).toBe(2200);
    expect(SYNC_STUDY_STANDARD_DEPTH).toBe(20);
    expect(
      resolveStudyLiveSearch({
        depthCeiling: null,
        scrubGlance: false,
        linkObserveActive: true,
        syncStudyStrength: 'standard',
      }),
    ).toEqual({
      mode: 'budget',
      thinkdepth: SYNC_STUDY_STANDARD_DEPTH,
      moveTimeMs: SYNC_STUDY_STANDARD_MOVETIME_MS,
      multipvCap: 2,
    });
  });

  it('supports fast, deep, and off strength tiers during Link Observe', () => {
    expect(
      resolveStudyLiveSearch({
        depthCeiling: null,
        scrubGlance: false,
        linkObserveActive: true,
        syncStudyStrength: 'fast',
      }),
    ).toEqual({
      mode: 'budget',
      thinkdepth: SYNC_STUDY_FAST_DEPTH,
      moveTimeMs: SYNC_STUDY_FAST_MOVETIME_MS,
      multipvCap: 1,
    });

    expect(
      resolveStudyLiveSearch({
        depthCeiling: null,
        scrubGlance: false,
        linkObserveActive: true,
        syncStudyStrength: 'deep',
      }),
    ).toMatchObject({
      mode: 'infinite',
      multipvCap: 3,
    });

    expect(
      resolveStudyLiveSearch({
        depthCeiling: null,
        scrubGlance: false,
        linkObserveActive: true,
        syncStudyStrength: 'off',
      }),
    ).toBeNull();
  });

  it('allows one-click observeDeepOverride to switch to infinite search even when strength is standard or off', () => {
    expect(
      resolveStudyLiveSearch({
        depthCeiling: null,
        scrubGlance: false,
        linkObserveActive: true,
        syncStudyStrength: 'standard',
        observeDeepOverride: true,
      }),
    ).toMatchObject({
      mode: 'infinite',
      multipvCap: 3,
    });

    expect(
      resolveStudyLiveSearch({
        depthCeiling: null,
        scrubGlance: false,
        linkObserveActive: true,
        syncStudyStrength: 'off',
        observeDeepOverride: true,
      }),
    ).toMatchObject({
      mode: 'infinite',
      multipvCap: 3,
    });
  });

  it('steps down budget under vision latency backpressure', () => {
    expect(
      resolveStudyLiveSearch({
        depthCeiling: null,
        scrubGlance: false,
        linkObserveActive: true,
        syncStudyStrength: 'standard',
        backpressureActive: true,
      }),
    ).toEqual({
      mode: 'budget',
      thinkdepth: SYNC_STUDY_FAST_DEPTH,
      moveTimeMs: SYNC_STUDY_FAST_MOVETIME_MS,
      multipvCap: 1,
    });

    expect(
      resolveStudyLiveSearch({
        depthCeiling: null,
        scrubGlance: false,
        linkObserveActive: true,
        syncStudyStrength: 'fast',
        backpressureActive: true,
      }),
    ).toEqual({
      mode: 'budget',
      thinkdepth: 12,
      moveTimeMs: 350,
      multipvCap: 1,
    });
  });

  it('uses adaptive debounce to avoid stop-and-restart cycles on single moves and rapid scrubbing', () => {
    expect(resolveStudyDebounceMs(1000, false)).toBe(STUDY_SINGLE_STEP_DEBOUNCE_MS);
    expect(resolveStudyDebounceMs(120, false)).toBe(STUDY_RAPID_SCRUB_DEBOUNCE_MS);
    expect(resolveStudyDebounceMs(1000, true)).toBe(SYNC_STUDY_SINGLE_MOVE_DEBOUNCE_MS);
    expect(resolveStudyDebounceMs(120, true)).toBe(SYNC_STUDY_DEBOUNCE_MS);
  });
});
