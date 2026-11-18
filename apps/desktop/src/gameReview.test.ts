import { describe, expect, it } from 'vitest';
import { cpToWinProbability, lossForMove } from './gameReview';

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

  it('caps loss in already-winning positions', () => {
    const loss = lossForMove({
      mover: 'red',
      beforeRed: 800,
      afterRed: 650,
      played: 'h2e2',
      bestmove: 'a0a1',
    });
    expect(loss).toBeLessThanOrEqual(60);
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