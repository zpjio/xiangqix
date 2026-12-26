import { describe, expect, it } from 'vitest';
import {
  appendOrPromoteMainlineMove,
  appendOrSelectMoveInTree,
  applyBatchReviewToTreeMainline,
  buildMoveTreeFromLinearMoves,
  extractCommentAndAnnotationsFromPgn,
  formatMoveTreeToPgn,
  getActiveBranchTimeline,
  getMainlineNodes,
  hydrateMoveTreeFromCompact,
  insertPvLineIntoTree,
  mirrorMoveTreeState,
  parsePgnTextToMoveTreeSession,
  rustMoveTreeToCompact,
  serializeMoveTreeToCompact,
  truncateAfterNode,
  updateNodeMetadataInTree,
} from './moveTree';
import { createInitialPieces, formatChineseMoveNotation, parseFenToPieces } from './xiangqiRules';
import { INITIAL_FEN } from '../constants/xiangqiConstants';
import { searchLibraryByPosition } from './positionSearch';
import type { LibraryGameItem, MoveRecord, Piece } from '../types/xiangqi';

function makeRecord(
  pieces: Piece[],
  from: { row: number; col: number },
  to: { row: number; col: number },
): MoveRecord {
  const moving = pieces.find((p) => p.row === from.row && p.col === from.col)!;
  const captured = pieces.find((p) => p.row === to.row && p.col === to.col);
  const nextPieces = pieces
    .filter((p) => !(p.row === to.row && p.col === to.col))
    .map((p) => (p.id === moving.id ? { ...p, row: to.row, col: to.col } : p));
  return {
    ply: 0,
    piece: { ...moving },
    from,
    to,
    captured: captured ? { ...captured } : undefined,
    notation: formatChineseMoveNotation(moving, from, to, pieces),
    inCheck: false,
    piecesSnapshot: nextPieces,
  };
}

describe('buildMoveTreeFromLinearMoves', () => {
  it('creates root with empty mainline', () => {
    const tree = buildMoveTreeFromLinearMoves([], undefined, 0);
    expect(tree.rootId).toBeTruthy();
    expect(Object.keys(tree.nodes).length).toBeGreaterThan(0);
  });
});

describe('appendOrPromoteMainlineMove', () => {
  it('preserves active variation while growing mainline', () => {
    const start = createInitialPieces();
    let tree = buildMoveTreeFromLinearMoves([], undefined, 0);
    const m1 = makeRecord(start, { row: 9, col: 7 }, { row: 7, col: 6 }); // 马二进三
    tree = appendOrPromoteMainlineMove(tree, m1);
    const afterM1 = m1.piecesSnapshot;
    // Explore a side variation from root instead of mainline tip.
    tree = { ...tree, activeNodeId: tree.rootId };
    const alt = makeRecord(start, { row: 9, col: 1 }, { row: 7, col: 2 }); // 马八进七
    tree = appendOrSelectMoveInTree(tree, alt).tree;
    expect(getActiveBranchTimeline(tree).isVariationActive).toBe(true);
    const variationId = tree.activeNodeId;

    const m2 = makeRecord(afterM1, { row: 0, col: 1 }, { row: 2, col: 2 }); // 黑马
    tree = appendOrPromoteMainlineMove(tree, m2, { preserveActive: true });
    expect(tree.activeNodeId).toBe(variationId);
    expect(getMainlineNodes(tree)).toHaveLength(2);
    expect(getActiveBranchTimeline(tree).isVariationActive).toBe(true);
  });
});

describe('moveTree root comment, PGN eval tags, PV insertion, truncation, and mirror disambiguation', () => {
  it('persists root comment and mateIn/motifs across compact serialization and PGN round-trip', () => {
    const start = createInitialPieces();
    let tree = buildMoveTreeFromLinearMoves([], undefined, 0);
    tree = updateNodeMetadataInTree(tree, tree.rootId, { comment: '古谱排局总评：红先必胜' });
    const m1 = makeRecord(start, { row: 7, col: 7 }, { row: 7, col: 4 }); // 炮二平五
    tree = appendOrSelectMoveInTree(tree, m1).tree;
    tree = updateNodeMetadataInTree(tree, tree.activeNodeId, {
      evalScore: 99,
      mateIn: 3,
      motifs: [{ code: 'fork', labelZh: '双打', detailZh: '抽吃车马', severity: 3 }],
      comment: '当头炮先声夺人',
    });

    const compact = serializeMoveTreeToCompact(tree);
    expect(compact.rootComment).toBe('古谱排局总评：红先必胜');
    const firstNodeId = compact.rootChildrenIds[0]!;
    expect(compact.nodes[firstNodeId]?.mateIn).toBe(3);
    expect(compact.nodes[firstNodeId]?.motifs).toHaveLength(1);

    const hydrated = hydrateMoveTreeFromCompact(compact, start, 'red');
    expect(hydrated.nodes[hydrated.rootId]?.comment).toBe('古谱排局总评：红先必胜');
    expect(hydrated.nodes[firstNodeId]?.move?.mateIn).toBe(3);
    expect(hydrated.nodes[firstNodeId]?.move?.motifs?.[0]?.labelZh).toBe('双打');

    const pgn = formatMoveTreeToPgn(
      { redPlayer: '红方', blackPlayer: '黑方', event: '测试', date: '2026-12-25', result: '进行中', opening: '' },
      hydrated,
      INITIAL_FEN,
      true,
      true,
    );
    expect(pgn).toContain('{古谱排局总评：红先必胜}');
    const reparsed = parsePgnTextToMoveTreeSession(pgn);
    expect(reparsed).not.toBeNull();
    expect(reparsed!.moveTree.rootComment).toBe('古谱排局总评：红先必胜');
  });

  it('extracts standard [%eval] and {%eval #mate} annotations cleanly', () => {
    const parsedEval = extractCommentAndAnnotationsFromPgn('[%eval +1.45] 好棋');
    expect(parsedEval.evalScore).toBe(1.45);
    expect(parsedEval.comment).toBe('好棋');

    const parsedMate = extractCommentAndAnnotationsFromPgn('%eval #-3');
    expect(parsedMate.mateIn).toBe(-3);
    expect(parsedMate.comment).toBeUndefined();
  });

  it('insertPvLineIntoTree stays on anchor when stayAtAnchor=true and inserts exact step count when playing a step', () => {
    const start = createInitialPieces();
    const tree = buildMoveTreeFromLinearMoves([], undefined, 0);
    const pvSteps = [
      { from: { row: 7, col: 7 }, to: { row: 7, col: 4 }, notation: '炮二平五' },
      { from: { row: 0, col: 7 }, to: { row: 2, col: 6 }, notation: '马8进7' },
      { from: { row: 9, col: 7 }, to: { row: 7, col: 6 }, notation: '马二进三' },
    ];
    const pvNotations = pvSteps.map((s) => s.notation);

    // Saving a variation stays at root so user can save MultiPV #2 and #3 at the same position
    const saved = insertPvLineIntoTree(tree, start, 'red', pvNotations, pvSteps[0], 0.35, 0, pvSteps, {
      stayAtAnchor: true,
      autoComment: false,
    });
    expect(saved.insertedCount).toBe(3);
    expect(saved.tree.activeNodeId).toBe(tree.rootId);
    expect(getMainlineNodes(saved.tree)).toHaveLength(3);
    expect(getMainlineNodes(saved.tree)[0]?.move?.comment).toBeUndefined();

    // Playing step index 1 inserts exactly 2 steps and lands on step 2
    const played = insertPvLineIntoTree(tree, start, 'red', pvNotations, pvSteps[0], 0.35, 1, pvSteps, {
      maxSteps: 2,
      stayAtAnchor: false,
      autoComment: false,
    });
    expect(played.insertedCount).toBe(2);
    expect(getMainlineNodes(played.tree)).toHaveLength(2);
    expect(played.tree.nodes[played.tree.activeNodeId]?.ply).toBe(2);

    // Truncating after ply 1 removes ply 2
    const ply1Id = getMainlineNodes(played.tree)[0]!.id;
    const truncated = truncateAfterNode(played.tree, ply1Id);
    expect(getMainlineNodes(truncated)).toHaveLength(1);
    expect(truncated.activeNodeId).toBe(ply1Id);
  });

  it('preserves front/back disambiguation when mirroring stacked same-file pieces', () => {
    // Two Red chariots stacked on col 7 (file 二): front at row 4, back at row 7
    const fen = '4k4/9/9/9/7R1/9/9/7R1/9/4K4 w - - 0 1';
    const parsed = parseFenToPieces(fen)!;
    const m1 = makeRecord(parsed.pieces, { row: 4, col: 7 }, { row: 4, col: 4 });
    expect(m1.notation).toBe('前车平五');
    const tree = buildMoveTreeFromLinearMoves([m1], undefined, 1);

    const mirrored = mirrorMoveTreeState(tree, parsed.pieces);
    const mirroredMain = getMainlineNodes(mirrored.tree);
    expect(mirroredMain[0]?.move?.notation).toBe('前车平五');
  });

  it('rustMoveTreeToCompact preserves rootComment and decodes forced mate into mateIn', () => {
    const compact = rustMoveTreeToCompact({
      root_id: 0,
      nodes: [
        { id: 0, parent: null, ply: 0, comment: '残局精解总评', children: [1] },
        { id: 1, parent: 0, ply: 1, uci: 'h2e2', eval_cp: 99997, children: [] },
      ],
    });
    expect(compact).toBeDefined();
    expect(compact?.rootComment).toBe('残局精解总评');
    expect(compact?.nodes['rn_1']?.mateIn).toBe(3);
    expect(compact?.nodes['rn_1']?.evalScore).toBe(99);
  });

  it('applyBatchReviewToTreeMainline clears stale mateIn, motifs, and auto-comment when a move improves on re-review', () => {
    const start = createInitialPieces();
    const m1 = makeRecord(start, { row: 9, col: 7 }, { row: 7, col: 6 }); // 马二进三
    let tree = buildMoveTreeFromLinearMoves(
      [
        {
          ...m1,
          quality: '缓',
          evalScore: -1.04,
          mateIn: -4,
          comment: '失分 1.04，推荐 兵三进一',
          motifs: [{ code: 'hang', labelZh: '送吃', detailZh: '失子', severity: 2 }],
        },
      ],
      undefined,
      1,
    );

    tree = applyBatchReviewToTreeMainline(tree, [
      {
        ...m1,
        quality: '优',
        evalScore: 0.4,
        mateIn: undefined,
        comment: undefined,
        motifs: undefined,
      },
    ]);
    const main = getMainlineNodes(tree);
    expect(main[0]?.move?.quality).toBe('优');
    expect(main[0]?.move?.mateIn).toBeUndefined();
    expect(main[0]?.move?.comment).toBeUndefined();
    expect(main[0]?.move?.motifs).toBeUndefined();
  });

  it('parsePgnTextToMoveTreeSession caps deep variation nesting and rejects >2MB PGN', () => {
    const deepNested = `${'('.repeat(100)}1. 炮二平五${')'.repeat(100)}`;
    const res = parsePgnTextToMoveTreeSession(deepNested);
    expect(res).not.toBeNull();
    expect(Object.keys(res!.moveTree.nodes).length).toBeLessThanOrEqual(5001);

    const oversized = '1. 炮二平五 '.repeat(300_000);
    expect(parsePgnTextToMoveTreeSession(oversized)).toBeNull();
  });

  it('searchLibraryByPosition matches board positions with consistent position keys', () => {
    const start = createInitialPieces();
    const parsed = parsePgnTextToMoveTreeSession('1. 炮二平五 马８进７')!;
    const game: LibraryGameItem = {
      id: 'g-pos-1',
      redPlayer: '红方',
      blackPlayer: '黑方',
      event: '测试',
      date: '2026-12-26',
      result: '红胜',
      opening: '中炮局',
      pliesCount: 2,
      accuracyRed: 90,
      accuracyBlack: 85,
      isFavorite: false,
      category: 'opening',
      description: '',
      baseFen: INITIAL_FEN,
      moveTree: parsed.moveTree,
    };
    const hits = searchLibraryByPosition(start, 'red', [game]);
    expect(hits.length).toBe(1);
    expect(hits[0]?.gameId).toBe('g-pos-1');
    expect(hits[0]?.matchedPly).toBe(0);
  });
});