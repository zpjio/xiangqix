import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import {
  STUDY_SESSION_KEY,
  STUDY_SNAPSHOT_MAX_CHARS,
  saveStudySnapshot,
  slimStudySnapshot,
  type StudySnapshot,
} from './studySession';
import type { MoveRecord, Piece } from './types/xiangqi';

function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  const api = {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => {
      store.set(key, String(value));
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: api,
  });
  return api;
}

function samplePiece(id = 'r-c-0'): Piece {
  return { id, type: 'chariot', camp: 'red', row: 9, col: 0 };
}

function sampleMove(withFatSnapshot: boolean): MoveRecord {
  const piece = samplePiece();
  const piecesSnapshot = withFatSnapshot
    ? Array.from({ length: 200 }, (_, i) => samplePiece(`p-${i}`))
    : [piece];
  return {
    ply: 1,
    piece,
    from: { row: 9, col: 0 },
    to: { row: 8, col: 0 },
    notation: '车九进一',
    piecesSnapshot,
  };
}

function baseSnap(overrides: Partial<StudySnapshot> = {}): StudySnapshot {
  const piece = samplePiece();
  return {
    pieces: [piece],
    turn: 'red',
    ply: 1,
    mainMoves: [sampleMove(true)],
    variationMoves: null,
    branchOriginPly: null,
    moveTree: undefined,
    basePieces: [piece],
    baseTurn: 'red',
    metadata: {
      redPlayer: '',
      blackPlayer: '',
      event: '',
      date: '',
      result: '进行中',
      site: '',
      opening: '',
      isFavorite: false,
    },
    activeLibraryGameId: null,
    flipped: false,
    ...overrides,
  };
}

describe('studySession snapshot persistence', () => {
  beforeEach(() => {
    installMemoryLocalStorage();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    // @ts-expect-error test cleanup
    delete globalThis.localStorage;
  });

  it('slimStudySnapshot drops piecesSnapshot fields', () => {
    const slim = slimStudySnapshot(baseSnap());
    expect((slim.mainMoves[0] as { piecesSnapshot?: Piece[] }).piecesSnapshot).toBeUndefined();
  });

  it('saveStudySnapshot returns ok for normal payloads', () => {
    expect(saveStudySnapshot(baseSnap())).toBe('ok');
    expect(localStorage.getItem(STUDY_SESSION_KEY)).toBeTruthy();
  });

  it('saveStudySnapshot returns too_large when slimmed JSON still exceeds ceiling', () => {
    const hugeNotation = 'x'.repeat(STUDY_SNAPSHOT_MAX_CHARS);
    const snap = baseSnap({
      mainMoves: [
        {
          ...sampleMove(false),
          notation: hugeNotation,
        },
      ],
    });
    expect(saveStudySnapshot(snap)).toBe('too_large');
    expect(localStorage.getItem(STUDY_SESSION_KEY)).toBeNull();
  });

  it('saveStudySnapshot returns quota when localStorage throws', () => {
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(saveStudySnapshot(baseSnap())).toBe('quota');
  });
});
