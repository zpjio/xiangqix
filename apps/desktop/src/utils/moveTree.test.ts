import { describe, expect, it } from 'vitest';
import {
  appendOrPromoteMainlineMove,
  appendOrSelectMoveInTree,
  buildMoveTreeFromLinearMoves,
  getActiveBranchTimeline,
  getMainlineNodes,
} from './moveTree';
import { createInitialPieces, formatChineseMoveNotation } from './xiangqiRules';
import type { MoveRecord, Piece } from '../types/xiangqi';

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