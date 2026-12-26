import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILTIN_ENGINE_PATH, DEFAULT_PREFS, loadPrefs, savePrefs, shouldAutoStartAnalysis } from './prefs';
import {
  analyzeOptsForDifficulty,
  computePlayMoveBudgetMs,
  PLAY_DIFFICULTIES,
  validatePlayDifficultyTable,
} from './playVsEngine';
import { createMatchClockStore } from './components/MatchClockStrip';

const KEY = 'xiangqix.desktop.prefs.v1';

describe('loadPrefs legacy engine migration', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => store.clear(),
    });
  });

  it('forces the built-in engine when old prefs point at a legacy third-party binary', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        enginePath: '/app/engines/imported/Pikafish-MacOS-universal',
        engineWorkDir: '/app/engines/imported',
        evalFile: '/app/engines/imported/pikafish.nnue',
        secondaryEnginePath: '/app/engines/imported/Pikafish-MacOS-universal',
        compareMode: true,
        engineProfiles: [
          {
            id: 'legacy',
            name: 'Pikafish',
            path: '/app/engines/imported/Pikafish-MacOS-universal',
            protocol: 'uci',
          },
        ],
      }),
    );

    const prefs = loadPrefs();

    expect(prefs.enginePath).toBe(BUILTIN_ENGINE_PATH);
    expect(prefs.engineWorkDir).toBe('');
    expect(prefs.evalFile).toBe('');
    expect(prefs.secondaryEnginePath).toBe('');
    expect(prefs.compareMode).toBe(false);
    expect(prefs.engineProfiles).toEqual([]);
  });

  it('keeps a user-selected non-legacy external engine unchanged', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        enginePath: '/opt/engines/my-uci-engine',
        engineWorkDir: '/opt/engines',
        evalFile: '/opt/engines/engine.nnue',
      }),
    );

    const prefs = loadPrefs();

    expect(prefs.enginePath).toBe('/opt/engines/my-uci-engine');
    expect(prefs.engineWorkDir).toBe('/opt/engines');
    expect(prefs.evalFile).toBe('/opt/engines/engine.nnue');
  });

  it('defaults playUseOpeningBook to true and persists explicit false', () => {
    expect(loadPrefs().playUseOpeningBook).toBe(true);

    localStorage.setItem(KEY, JSON.stringify({ playUseOpeningBook: false }));
    expect(loadPrefs().playUseOpeningBook).toBe(false);

    localStorage.setItem(KEY, JSON.stringify({ playUseOpeningBook: true }));
    expect(loadPrefs().playUseOpeningBook).toBe(true);
  });

  it('defaults playFullStrengthMoveTimeMs to 5000 and validates persisted values', () => {
    expect(loadPrefs().playFullStrengthMoveTimeMs).toBe(5000);

    for (const ms of [3000, 5000, 10000, 20000]) {
      localStorage.setItem(KEY, JSON.stringify({ playFullStrengthMoveTimeMs: ms }));
      expect(loadPrefs().playFullStrengthMoveTimeMs).toBe(ms);
    }

    localStorage.setItem(KEY, JSON.stringify({ playFullStrengthMoveTimeMs: 99999 }));
    expect(loadPrefs().playFullStrengthMoveTimeMs).toBe(5000);
  });

  it('defaults syncStudyStrength to standard and validates persisted values', () => {
    expect(loadPrefs().syncStudyStrength).toBe('standard');

    localStorage.setItem(KEY, JSON.stringify({ syncStudyStrength: 'fast' }));
    expect(loadPrefs().syncStudyStrength).toBe('fast');

    localStorage.setItem(KEY, JSON.stringify({ syncStudyStrength: 'invalid_tier' }));
    expect(loadPrefs().syncStudyStrength).toBe('standard');
  });

  it('defaults multipv to 2 and depthCeiling to 24 while preserving explicit null (unlimited)', () => {
    const defaults = loadPrefs();
    expect(defaults.multipv).toBe(2);
    expect(defaults.depthCeiling).toBe(24);

    localStorage.setItem(KEY, JSON.stringify({ depthCeiling: null }));
    expect(loadPrefs().depthCeiling).toBeNull();

    localStorage.setItem(KEY, JSON.stringify({ depthCeiling: 30, multipv: 3 }));
    expect(loadPrefs().depthCeiling).toBe(30);
    expect(loadPrefs().multipv).toBe(3);
  });
});

describe('playVsEngine 6-tier strength & opening book contract', () => {
  it('validates the 6-tier ladder and enforces pure mainline book on full-strength master tier', () => {
    expect(validatePlayDifficultyTable()).toEqual([]);
    expect(PLAY_DIFFICULTIES.map((d) => d.id)).toEqual([
      'beginner',
      'novice',
      'amateur',
      'advanced',
      'expert',
      'master',
    ]);

    const defaultMaster = analyzeOptsForDifficulty('master');
    expect(defaultMaster.ownBook).toBe(true);
    expect(defaultMaster.bookVariety).toBe(0);
    expect(defaultMaster.limitStrength).toBe(false);
    expect(defaultMaster.skillLevel).toBe(20);
    expect(defaultMaster.thinktype).toBe(0);
    expect(defaultMaster.movetimeMs).toBe(5000);

    const customTimeMaster = analyzeOptsForDifficulty('master', {
      useOpeningBook: false,
      movetimeOverrideMs: 10_000,
    });
    expect(customTimeMaster.ownBook).toBe(false);
    expect(customTimeMaster.bookVariety).toBe(0);
    expect(customTimeMaster.movetimeMs).toBe(10_000);

    const defaultBeginner = analyzeOptsForDifficulty('beginner');
    expect(defaultBeginner.ownBook).toBe(true);
    expect(defaultBeginner.bookVariety).toBe(80);
    expect(defaultBeginner.uciElo).toBe(1000);

    const noBookAmateur = analyzeOptsForDifficulty('amateur', { useOpeningBook: false });
    expect(noBookAmateur.ownBook).toBe(false);
    expect(noBookAmateur.bookVariety).toBe(0);
    expect(noBookAmateur.uciElo).toBe(1650);
  });

  it('computes move time budgets dynamically for full strength and caps weaker tiers on low clock', () => {
    // Untimed full-strength follows user-selected movetime directly
    expect(
      computePlayMoveBudgetMs({
        difficultyId: 'master',
        fullStrengthMoveTimeMs: 10_000,
        clockEnabled: false,
        botRemainMs: null,
        incrementMs: 0,
      }),
    ).toBe(10_000);

    // Timed 10+5 full-strength allocates healthy dynamic think time (~23-25s)
    const timedFull = computePlayMoveBudgetMs({
      difficultyId: 'master',
      fullStrengthMoveTimeMs: 5000,
      clockEnabled: true,
      botRemainMs: 600_000,
      incrementMs: 5_000,
    });
    expect(timedFull).toBeGreaterThanOrEqual(15_000);
    expect(timedFull).toBeLessThanOrEqual(30_000);

    // Low-clock scramble never risks flagging (< 30% of remaining time)
    const lowClockFull = computePlayMoveBudgetMs({
      difficultyId: 'master',
      fullStrengthMoveTimeMs: 20_000,
      clockEnabled: true,
      botRemainMs: 4_000,
      incrementMs: 0,
    });
    expect(lowClockFull).toBeLessThanOrEqual(1_200);
    expect(lowClockFull).toBeGreaterThanOrEqual(200);

    // Weaker tiers stay near default movetime when clock is abundant, and shrink when low
    expect(
      computePlayMoveBudgetMs({
        difficultyId: 'amateur',
        fullStrengthMoveTimeMs: 20_000,
        clockEnabled: false,
        botRemainMs: null,
        incrementMs: 0,
      }),
    ).toBe(1_000);

    const lowClockAmateur = computePlayMoveBudgetMs({
      difficultyId: 'amateur',
      fullStrengthMoveTimeMs: 5000,
      clockEnabled: true,
      botRemainMs: 2_000,
      incrementMs: 0,
    });
    expect(lowClockAmateur).toBeLessThanOrEqual(600);
  });

  it("persists and clamps sidebarWidth (340-640) and wideThreeCol", () => {
    savePrefs({ ...DEFAULT_PREFS, sidebarWidth: 520, wideThreeCol: true });
    const loaded = loadPrefs();
    expect(loaded.sidebarWidth).toBe(520);
    expect(loaded.wideThreeCol).toBe(true);

    localStorage.setItem(
      "xiangqix.desktop.prefs.v1",
      JSON.stringify({ ...DEFAULT_PREFS, sidebarWidth: 9999 }),
    );
    expect(loadPrefs().sidebarWidth).toBe(DEFAULT_PREFS.sidebarWidth);
  });
});

describe('startupAnalysisMode preference', () => {
  it('defaults to manual quiet startup and false lastAnalysisEnabled', () => {
    expect(DEFAULT_PREFS.startupAnalysisMode).toBe('manual');
    expect(DEFAULT_PREFS.lastAnalysisEnabled).toBe(false);
    expect(shouldAutoStartAnalysis('manual', true, 'study')).toBe(false);
    expect(shouldAutoStartAnalysis('remember', false, 'study')).toBe(false);
    expect(shouldAutoStartAnalysis('remember', true, 'study')).toBe(true);
    expect(shouldAutoStartAnalysis('auto', false, 'study')).toBe(true);
    expect(shouldAutoStartAnalysis('auto', true, 'play')).toBe(false);
  });

  it('persists and parses startupAnalysisMode and lastAnalysisEnabled safely', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({ startupAnalysisMode: 'remember', lastAnalysisEnabled: true }),
    );
    const loaded = loadPrefs();
    expect(loaded.startupAnalysisMode).toBe('remember');
    expect(loaded.lastAnalysisEnabled).toBe(true);

    localStorage.setItem(KEY, JSON.stringify({ startupAnalysisMode: 'invalid' }));
    expect(loadPrefs().startupAnalysisMode).toBe('manual');
  });
});

describe('MatchClockStore increment events', () => {
  it('tracks Fischer increment sequence per camp and clears on reset', () => {
    const store = createMatchClockStore(300_000, 300_000);
    expect(store.getLastIncrement('red')).toBeNull();
    expect(store.getLastIncrement('black')).toBeNull();

    store.addCampMs('red', 3_000);
    expect(store.getMs('red')).toBe(303_000);
    expect(store.getLastIncrement('red')).toEqual({ deltaMs: 3_000, seq: 1 });
    expect(store.getLastIncrement('black')).toBeNull();

    store.addCampMs('black', 5_000);
    expect(store.getMs('black')).toBe(305_000);
    expect(store.getLastIncrement('black')).toEqual({ deltaMs: 5_000, seq: 2 });

    // Negative deltas do not emit positive increment badges
    store.addCampMs('red', -1_000);
    expect(store.getMs('red')).toBe(302_000);
    expect(store.getLastIncrement('red')).toEqual({ deltaMs: 3_000, seq: 1 });

    // Resetting both clocks clears increment events
    store.setBoth(600_000, 600_000);
    expect(store.getLastIncrement('red')).toBeNull();
    expect(store.getLastIncrement('black')).toBeNull();
  });
});
