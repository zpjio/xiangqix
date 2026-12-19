import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  clearLinkReopenAfterRestart,
  consumeLinkReopenModalFlag,
  consumeLinkRestartHint,
  markLinkReopenAfterRestart,
} from './linkBridge';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

describe('link reopen-after-restart state', () => {
  const originalStorage = globalThis.localStorage;

  beforeEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: originalStorage,
      configurable: true,
      writable: true,
    });
  });

  it('reopens LinkModal once and preserves the restart hint until LinkModal consumes it', () => {
    const t0 = 1_700_000_000_000;
    markLinkReopenAfterRestart('screen_permission', t0);

    expect(consumeLinkReopenModalFlag(t0 + 1000)).toBe('screen_permission');
    expect(consumeLinkReopenModalFlag(t0 + 2000)).toBeNull();

    expect(consumeLinkRestartHint(t0 + 3000)).toBe('screen_permission');
    expect(consumeLinkRestartHint(t0 + 4000)).toBeNull();
  });

  it('supports Windows elevation restart reason and manual clearing on UAC cancel', () => {
    const t0 = 1_700_000_000_000;
    markLinkReopenAfterRestart('elevate', t0);
    clearLinkReopenAfterRestart();

    expect(consumeLinkReopenModalFlag(t0 + 500)).toBeNull();
    expect(consumeLinkRestartHint(t0 + 500)).toBeNull();
  });

  it('expires stale restart markers after 5 minutes', () => {
    const t0 = 1_700_000_000_000;
    markLinkReopenAfterRestart('elevate', t0);

    expect(consumeLinkReopenModalFlag(t0 + 5 * 60 * 1000 + 1)).toBeNull();
    expect(consumeLinkRestartHint(t0 + 5 * 60 * 1000 + 1)).toBeNull();
  });
});
