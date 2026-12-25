import { describe, expect, it } from 'vitest';
import {
  analyzeOptsForProfile,
  buildReport,
  computeReviewCacheKey,
  cpToWinProbability,
  isBrilliantBestMove,
  loadCachedReviewSnapshot,
  lossForMove,
  qualityFromLoss,
  runGameReviewViaChannel,
  saveCachedReviewSnapshot,
} from './gameReview';
import { gameRecordToLibraryItem } from './utils/gameRecordMapper';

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

  it('uses win-rate curve calibrated 1:1 with centipawns near equal positions', () => {
    const tinyWiggle = lossForMove({
      mover: 'red',
      beforeRed: 10,
      afterRed: -10,
      played: 'h2e2',
      bestmove: 'c3c4',
    });
    expect(qualityFromLoss(tinyWiggle, false)).toBe('优');

    const slightDrop = lossForMove({
      mover: 'red',
      beforeRed: 30,
      afterRed: -40,
      played: 'h2e2',
      bestmove: 'c3c4',
    });
    expect(slightDrop).toBeGreaterThanOrEqual(60);
    expect(slightDrop).toBeLessThan(80);
    expect(qualityFromLoss(slightDrop, false)).toBe('良');

    const inaccuracy = lossForMove({
      mover: 'red',
      beforeRed: 20,
      afterRed: -110,
      played: 'h2e2',
      bestmove: 'c3c4',
    });
    expect(qualityFromLoss(inaccuracy, false)).toBe('缓');

    const blunder = lossForMove({
      mover: 'red',
      beforeRed: 20,
      afterRed: -360,
      played: 'h2e2',
      bestmove: 'c3c4',
    });
    expect(qualityFromLoss(blunder, false)).toBe('败');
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

describe('gameReview deep profile, brilliant calibration, and black-first accuracy', () => {
  it('supports shallow, standard, and deep profiles', () => {
    expect(analyzeOptsForProfile('shallow').movetimeMs).toBe(400);
    expect(analyzeOptsForProfile('standard').thinkdepth).toBe(12);
    expect(analyzeOptsForProfile('deep').thinkdepth).toBe(16);
  });

  it('excludes routine opening moves and forced single replies from 妙', () => {
    const startFen = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1';
    expect(
      isBrilliantBestMove({
        ply: 1,
        mover: 'red',
        beforeRed: 20,
        afterRed: 150,
        fenBefore: startFen,
      }),
    ).toBe(false);

    // Forced single move: Red king in check with only one escape square (e0->f0)
    const forcedFen = '4k4/9/9/9/9/9/9/4r4/3r5/4K4 w - - 0 1';
    expect(
      isBrilliantBestMove({
        ply: 20,
        mover: 'red',
        beforeRed: -200,
        afterRed: -100,
        fenBefore: forcedFen,
      }),
    ).toBe(false);

    // Sharp tactical gain in middlegame on a non-forced position earns 妙
    expect(
      isBrilliantBestMove({
        ply: 16,
        mover: 'red',
        beforeRed: 40,
        afterRed: 280,
        fenBefore: startFen,
      }),
    ).toBe(true);
  });

  it('attributes black-first accuracy correctly when hydrating SQLite reviewJson', () => {
    const blackFirstFen = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR b - - 0 1';
    const reviewJson = JSON.stringify({
      profile: 'standard',
      evals: [
        { redCp: 0, scoreCp: 0, bestmove: 'h9g7' },
        { redCp: 0, scoreCp: 0, bestmove: 'h2e2' },
        { redCp: -400, scoreCp: 400, bestmove: 'b9c7' },
      ],
      annotations: [
        // ply 1 is Black (优 -> 95), ply 2 is Red (败 -> 48)
        { ply: 1, played: 'h9g7', bestmove: 'h9g7', quality: '优', lossCp: 0 },
        { ply: 2, played: 'a0a1', bestmove: 'h2e2', quality: '败', lossCp: 400 },
      ],
      report: { phases: [], mistakes: [] },
    });
    const item = gameRecordToLibraryItem({
      id: 42,
      source: 'library',
      origin: 'user',
      pinned: false,
      red: '红方',
      black: '黑方',
      event: '黑先测试',
      date: '2026-12-25',
      result: '*',
      startFen: blackFirstFen,
      movesUci: 'h9g7 a0a1',
      plyCount: 2,
      headers: {},
      reviewJson,
      treeJson: '',
      createdAt: 1700000000,
      updatedAt: 1700000000,
    });
    expect(item.accuracyBlack).toBe(95);
    expect(item.accuracyRed).toBe(48);
  });

  it('aligns phase scores with accuracy scale and caches completed snapshots by mainline key', () => {
    const startFen = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1';
    const afterPly1Fen = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR b - - 1 1';
    const report = buildReport(
      [
        { ply: 1, played: 'h2e2', bestmove: 'h2e2', quality: '优', lossCp: 0 },
        { ply: 2, played: 'h9g7', bestmove: 'b9c7', quality: '败', lossCp: 320 },
      ],
      ['h2e2', 'h9g7'],
      [startFen, afterPly1Fen, startFen],
    );
    const opening = report.phases.find((p) => p.phase === 'opening')!;
    expect(opening.red).toBe(95);
    expect(opening.black).toBe(48);
    expect(report.phases.find((p) => p.phase === 'endgame')?.red).toBeNull();

    // Key ignores halfmove/fullmove clocks
    const k1 = computeReviewCacheKey(startFen, ['h2e2', 'h9g7']);
    const k2 = computeReviewCacheKey(
      'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 4 12',
      ['h2e2', 'h9g7'],
    );
    expect(k1).toBe(k2);

    const store = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
      configurable: true,
    });
    saveCachedReviewSnapshot(startFen, ['h2e2', 'h9g7'], {
      profile: 'deep',
      evals: [
        { redCp: 20, scoreCp: 20, bestmove: 'h2e2' },
        { redCp: 20, scoreCp: -20, bestmove: 'h9g7' },
        { redCp: 340, scoreCp: 340, bestmove: 'b0c2' },
      ],
      annotations: [
        { ply: 1, played: 'h2e2', bestmove: 'h2e2', quality: '优', lossCp: 0 },
        { ply: 2, played: 'h9g7', bestmove: 'b9c7', quality: '败', lossCp: 320 },
      ],
      report,
    });
    const restored = loadCachedReviewSnapshot(startFen, ['h2e2', 'h9g7']);
    expect(restored?.profile).toBe('deep');
    expect(restored?.annotations).toHaveLength(2);
  });
});
