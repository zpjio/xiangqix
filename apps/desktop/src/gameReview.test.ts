import { describe, expect, it } from 'vitest';
import {
  cpToWinProbability,
  lossForMove,
  runGameReviewViaChannel,
} from './gameReview';

describe('lossForMove', () => {
  it('returns zero when played matches engine best', () => {
    expect(
      lossForMove({
        mover: 'red',
        beforeRed: 50,
        afterRed: 80,
        played: 'h2e2',
        bestmove: 'h2e2',
      }),
    ).toBe(0);
  });

  it('caps loss in already-winning positions when still winning', () => {
    const loss = lossForMove({
      mover: 'red',
      beforeRed: 800,
      afterRed: 650,
      played: 'h2e2',
      bestmove: 'a0a1',
    });
    expect(loss).toBeLessThanOrEqual(60);
  });

  it('does not cap loss when throwing away a won position', () => {
    const loss = lossForMove({
      mover: 'red',
      beforeRed: 800,
      afterRed: 0,
      played: 'h2e2',
      bestmove: 'a0a1',
    });
    expect(loss).toBeGreaterThanOrEqual(250);
  });

  it('uses win-rate curve for moderate mistakes', () => {
    const loss = lossForMove({
      mover: 'red',
      beforeRed: 30,
      afterRed: -40,
      played: 'h2e2',
      bestmove: 'c3c4',
    });
    expect(loss).toBeGreaterThan(0);
  });
});

describe('cpToWinProbability', () => {
  it('is symmetric around equal positions', () => {
    expect(cpToWinProbability(0)).toBeCloseTo(0.5, 2);
  });
});

describe('runGameReviewViaChannel progress', () => {
  it('counts completed evals even when host streams end→start', async () => {
    const progress: number[] = [];
    const result = await runGameReviewViaChannel({
      startFen: 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1',
      moves: ['h2e2', 'h9g7'],
      fens: ['a', 'b', 'c'],
      profile: 'shallow',
      gen: 1,
      isCancelled: () => false,
      onProgress: (p) => progress.push(p.donePlies),
      onChannelEvent: () => {},
      startReviewChannel: async (_sf, _mv, onProgress) => {
        // Simulate Rust end→start order: ply 2, then 1, then 0.
        onProgress({
          ply: 2,
          totalPlies: 3,
          redCp: 10,
          scoreCp: 10,
          bestmove: 'a0a1',
          etaMs: 2000,
        });
        onProgress({
          ply: 1,
          totalPlies: 3,
          redCp: 5,
          scoreCp: 5,
          bestmove: 'a0a1',
          etaMs: 1000,
        });
        onProgress({
          ply: 0,
          totalPlies: 3,
          redCp: 0,
          scoreCp: 0,
          bestmove: 'h2e2',
          etaMs: 0,
        });
        return true;
      },
    });
    expect(progress).toEqual([1, 2, 3]);
    expect(result.status).toBe('done');
    expect(result.donePlies).toBe(3);
  });
});
