import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILTIN_ENGINE_PATH, DEFAULT_PREFS, loadPrefs, savePrefs, shouldAutoStartAnalysis } from './prefs';
import { analyzeOptsForDifficulty, validatePlayDifficultyTable } from './playVsEngine';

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

  it('always enables playUseOpeningBook even if legacy prefs stored false', () => {
    expect(loadPrefs().playUseOpeningBook).toBe(true);

    localStorage.setItem(KEY, JSON.stringify({ playUseOpeningBook: false }));
    expect(loadPrefs().playUseOpeningBook).toBe(true);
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

describe('playVsEngine opening book contract', () => {
  it('enables opening book by default on master tier and allows disabling cleanly', () => {
    expect(validatePlayDifficultyTable()).toEqual([]);

    const defaultMaster = analyzeOptsForDifficulty('master');
    expect(defaultMaster.ownBook).toBe(true);
    expect(defaultMaster.bookVariety).toBe(35);

    const noBookMaster = analyzeOptsForDifficulty('master', { useOpeningBook: false });
    expect(noBookMaster.ownBook).toBe(false);
    expect(noBookMaster.bookVariety).toBe(0);

    const defaultBeginner = analyzeOptsForDifficulty('beginner');
    expect(defaultBeginner.ownBook).toBe(true);
    expect(defaultBeginner.bookVariety).toBe(80);

    const noBookAmateur = analyzeOptsForDifficulty('amateur', { useOpeningBook: false });
    expect(noBookAmateur.ownBook).toBe(false);
    expect(noBookAmateur.bookVariety).toBe(0);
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
