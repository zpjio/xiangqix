import { describe, expect, it } from 'vitest';
import { resolveStudyLiveSearch, SCRUB_MOVETIME_MS } from './studyAnalysis';

describe('resolveStudyLiveSearch', () => {
  it('keeps searching when no ceiling is set', () => {
    expect(resolveStudyLiveSearch({ depthCeiling: null, scrubGlance: false })).toEqual({
      mode: 'infinite',
      thinkdepth: 24,
      moveTimeMs: SCRUB_MOVETIME_MS,
    });
  });

  it('stops at the chosen ceiling', () => {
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
});
