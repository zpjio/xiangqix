import { describe, expect, it } from 'vitest';
import {
  INITIAL_LIBRARY_GAMES,
  MIGRATED_ENDGAME_GAMES,
  MIGRATED_OPENING_GAMES,
} from './catalogRegistry';
import { OPENING_PRESETS } from './openingBook';
import { Camp, LibraryGameItem, Piece } from '../types/xiangqi';
import {
  INITIAL_FEN,
  getPieceAt,
  getSafeLegalMovesForPiece,
  parseFenToPieces,
  validateSetupPosition,
} from '../utils/xiangqiRules';

function applyPieceMove(
  pieces: Piece[],
  from: { row: number; col: number },
  to: { row: number; col: number },
): Piece[] {
  const moving = getPieceAt(pieces, from.row, from.col);
  if (!moving) {
    throw new Error(`No piece at (${from.row}, ${from.col})`);
  }
  return pieces
    .filter((p) => !(p.row === to.row && p.col === to.col))
    .map((p) => (p.id === moving.id ? { ...p, row: to.row, col: to.col } : p));
}

function assertLegalStep(
  gameId: string,
  contextLabel: string,
  pieces: Piece[],
  turn: Camp,
  from: { row: number; col: number },
  to: { row: number; col: number },
): { nextPieces: Piece[]; nextTurn: Camp } {
  const moving = getPieceAt(pieces, from.row, from.col);
  if (!moving) {
    throw new Error(`[${gameId}] ${contextLabel}: empty from (${from.row},${from.col})`);
  }
  if (moving.camp !== turn) {
    throw new Error(
      `[${gameId}] ${contextLabel}: expected ${turn} to move, found ${moving.camp} ${moving.type} at (${from.row},${from.col})`,
    );
  }
  const legalDests = getSafeLegalMovesForPiece(moving, pieces);
  const ok = legalDests.some((d) => d.row === to.row && d.col === to.col);
  if (!ok) {
    throw new Error(
      `[${gameId}] ${contextLabel}: illegal ${moving.camp} ${moving.type} (${from.row},${from.col}) -> (${to.row},${to.col})`,
    );
  }
  return {
    nextPieces: applyPieceMove(pieces, from, to),
    nextTurn: turn === 'red' ? 'black' : 'red',
  };
}

function verifyGameMoveTree(game: LibraryGameItem): { nodeCount: number } {
  const fenStr = game.baseFen || game.fen || INITIAL_FEN;
  const parsed = parseFenToPieces(fenStr);
  if (!parsed) {
    throw new Error(`[${game.id}] invalid baseFen/fen: ${fenStr}`);
  }
  const setupCheck = validateSetupPosition(parsed.pieces, parsed.turn);
  if (!setupCheck.isValid) {
    throw new Error(`[${game.id}] invalid initial setup: ${setupCheck.reason || 'unknown'}`);
  }

  let nodeCount = 0;
  if (game.moveTree) {
    const dfs = (nodeId: string, pieces: Piece[], turn: Camp) => {
      const node = game.moveTree!.nodes[nodeId];
      if (!node) {
        throw new Error(`[${game.id}] missing node ${nodeId} in moveTree`);
      }
      nodeCount += 1;
      const { nextPieces, nextTurn } = assertLegalStep(
        game.id,
        `node=${nodeId} ply=${node.ply}`,
        pieces,
        turn,
        node.from,
        node.to,
      );
      for (const childId of node.childrenIds) {
        dfs(childId, nextPieces, nextTurn);
      }
    };

    for (const rootChildId of game.moveTree.rootChildrenIds) {
      dfs(rootChildId, parsed.pieces, parsed.turn);
    }
  }

  if (game.movesData && game.movesData.length > 0) {
    let curPieces = parsed.pieces;
    let curTurn = parsed.turn;
    for (let i = 0; i < game.movesData.length; i++) {
      const step = game.movesData[i];
      const res = assertLegalStep(
        game.id,
        `movesData[${i}]`,
        curPieces,
        curTurn,
        step.from,
        step.to,
      );
      curPieces = res.nextPieces;
      curTurn = res.nextTurn;
    }
  }

  return { nodeCount };
}

describe('catalogRegistry built-in library integrity', () => {
  it('replays every game and variation node with 100% legal moves', () => {
    expect(INITIAL_LIBRARY_GAMES.length).toBeGreaterThanOrEqual(36);
    expect(INITIAL_LIBRARY_GAMES.length).toBeLessThanOrEqual(50);
    expect(MIGRATED_ENDGAME_GAMES.length).toBeGreaterThanOrEqual(14);
    expect(MIGRATED_OPENING_GAMES.length).toBeGreaterThanOrEqual(12);

    const seenIds = new Set<string>();
    const seenMainlines = new Set<string>();
    for (const game of INITIAL_LIBRARY_GAMES) {
      expect(seenIds.has(game.id), `duplicate game id: ${game.id}`).toBe(false);
      seenIds.add(game.id);
      expect(game.redPlayer.trim().length).toBeGreaterThan(0);
      expect(game.blackPlayer.trim().length).toBeGreaterThan(0);
      expect(game.event.trim().length).toBeGreaterThan(0);
      expect(game.opening.trim().length).toBeGreaterThan(0);
      expect(game.date).not.toMatch(/^(202[6-9]|20[3-9]\d)-/);
      expect(Array.isArray(game.tags) && game.tags.length > 0, `missing tags on ${game.id}`).toBe(
        true,
      );

      const mainlineSig = `${game.baseFen || game.fen || INITIAL_FEN}|${(game.movesData || [])
        .map((m) => `${m.from.row},${m.from.col}-${m.to.row},${m.to.col}`)
        .join(' ')}`;
      expect(
        seenMainlines.has(mainlineSig),
        `duplicate mainline detected on ${game.id}`,
      ).toBe(false);
      seenMainlines.add(mainlineSig);

      const { nodeCount } = verifyGameMoveTree(game);
      expect(nodeCount, `game ${game.id} has empty moveTree`).toBeGreaterThan(0);
    }
  });

  it('keeps every OPENING_PRESETS line 100% legal', () => {
    const start = parseFenToPieces(INITIAL_FEN);
    expect(start).not.toBeNull();
    for (const preset of OPENING_PRESETS) {
      let pieces = start!.pieces;
      let turn: Camp = start!.turn;
      for (let i = 0; i < preset.moves.length; i++) {
        const mv = preset.moves[i];
        const res = assertLegalStep(
          `opening:${preset.id}`,
          `ply=${i + 1}`,
          pieces,
          turn,
          mv.from,
          mv.to,
        );
        pieces = res.nextPieces;
        turn = res.nextTurn;
      }
    }
  });
});
