import { describe, expect, it } from 'vitest';
import { INITIAL_FEN } from '../constants/xiangqiConstants';
import type { MistakeCardItem } from '../types/xiangqi';
import { resolveMistakeCardBoardState } from './libraryRepository';

function makeCard(overrides: Partial<MistakeCardItem> = {}): MistakeCardItem {
  const now = '2026-11-22T00:00:00Z';
  return {
    id: 'mistake-test-1',
    sourceGameId: null,
    sourceLabel: '测试对局 · 第1手',
    fen: INITIAL_FEN,
    wrongMove: {
      from: { row: 9, col: 1 },
      to: { row: 7, col: 2 },
      notation: '马八进七',
    },
    bestMove: {
      from: { row: 7, col: 7 },
      to: { row: 7, col: 4 },
      notation: '炮二平五',
    },
    quality: '缓',
    scoreDrop: 1.2,
    openingTag: '中炮体系',
    reviewCount: 0,
    mastered: false,
    lastReviewedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('resolveMistakeCardBoardState', () => {
  it('resolves normal red and black mistake cards with bestMoveLegal=true', () => {
    const redRes = resolveMistakeCardBoardState(makeCard());
    expect(redRes).not.toBeNull();
    expect(redRes!.turn).toBe('red');
    expect(redRes!.bestMoveLegal).toBe(true);

    const afterRedFirstFen =
      'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR b - - 1 1';
    const blackRes = resolveMistakeCardBoardState(
      makeCard({
        fen: afterRedFirstFen,
        wrongMove: {
          from: { row: 0, col: 1 },
          to: { row: 2, col: 2 },
          notation: '马2进3',
        },
        bestMove: {
          from: { row: 0, col: 7 },
          to: { row: 2, col: 6 },
          notation: '马8进7',
        },
      }),
    );
    expect(blackRes).not.toBeNull();
    expect(blackRes!.turn).toBe('black');
    expect(blackRes!.bestMoveLegal).toBe(true);
  });

  it('corrects side-to-move when FEN turn disagrees with bestMove piece camp', () => {
    // FEN erroneously marks side as "w" even though the mistake/best piece belongs to black.
    const mislabeledFen =
      'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR w - - 1 1';
    const res = resolveMistakeCardBoardState(
      makeCard({
        fen: mislabeledFen,
        wrongMove: {
          from: { row: 0, col: 1 },
          to: { row: 2, col: 2 },
          notation: '马2进3',
        },
        bestMove: {
          from: { row: 0, col: 7 },
          to: { row: 2, col: 6 },
          notation: '马8进7',
        },
      }),
    );
    expect(res).not.toBeNull();
    expect(res!.turn).toBe('black');
    expect(res!.bestMoveLegal).toBe(true);
  });

  it('returns bestMoveLegal=false when bestMove is illegal or mismatched on the board', () => {
    const res = resolveMistakeCardBoardState(
      makeCard({
        bestMove: {
          from: { row: 7, col: 7 },
          to: { row: 5, col: 5 },
          notation: '炮二进二',
        },
      }),
    );
    expect(res).not.toBeNull();
    expect(res!.turn).toBe('red');
    expect(res!.bestMoveLegal).toBe(false);
  });

  it('returns null for an invalid FEN', () => {
    const res = resolveMistakeCardBoardState(makeCard({ fen: 'invalid-fen-string' }));
    expect(res).toBeNull();
  });
});
