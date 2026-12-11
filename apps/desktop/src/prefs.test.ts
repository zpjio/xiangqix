import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILTIN_ENGINE_PATH, loadPrefs } from './prefs';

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
});
