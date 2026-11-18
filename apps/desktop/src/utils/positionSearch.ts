import { INITIAL_FEN } from '../constants/xiangqiConstants';
import { wasmPositionKeys } from '../wasm/xqCoreWasm';
import {
  Camp,
  CompactMoveTreeNode,
  LibraryGameItem,
  Piece,
  Position,
  PositionSearchHit,
} from '../types/xiangqi';
import { mirrorPiecesHorizontally } from './moveTree';
import {
  createInitialPieces,
  formatChineseMoveNotation,
  getPieceAt,
  getPositionKeyFromPieces,
  parseFenToPieces,
  piecesToFen,
  replayCompactMoves,
} from './xiangqiRules';

interface IndexedNextMove {
  piece: Piece;
  from: Position;
  to: Position;
  notation: string;
}

interface IndexedGamePosition {
  positionKey: string;
  ply: number;
  nodeId: string;
  comment?: string;
  nextMove?: IndexedNextMove;
}

const indexedGameCache = new WeakMap<LibraryGameItem, IndexedGamePosition[]>();

function positionKeyFromBoard(pieces: Piece[], turn: Camp): string {
  const fen = piecesToFen(pieces, turn);
  const wasm = wasmPositionKeys(fen);
  if (wasm?.exactHex) return wasm.exactHex;
  return getPositionKeyFromPieces(pieces, turn);
}

function stepPieces(
  pieces: Piece[],
  from: Position,
  to: Position
): { nextPieces: Piece[]; moving: Piece; notation: string } | null {
  const moving = getPieceAt(pieces, from.row, from.col);
  if (!moving) return null;
  const notation = formatChineseMoveNotation(moving, from, to);
  const nextPieces = pieces
    .filter((p) => !(p.row === to.row && p.col === to.col))
    .map((p) => (p.id === moving.id ? { ...p, row: to.row, col: to.col } : p));
  return { nextPieces, moving, notation };
}

function buildIndexedPositionsForGame(game: LibraryGameItem): IndexedGamePosition[] {
  const cached = indexedGameCache.get(game);
  if (cached) return cached;

  const entries: IndexedGamePosition[] = [];

  if (game.moveTree && game.moveTree.nodes) {
    const parsedBase = parseFenToPieces(game.baseFen || game.fen || INITIAL_FEN);
    const basePieces = parsedBase ? parsedBase.pieces : createInitialPieces('even');
    const baseTurn: Camp = parsedBase ? parsedBase.turn : 'red';
    const rootId = game.moveTree.rootId || 'root';
    const nodes = game.moveTree.nodes;

    const getChildIds = (nodeId: string): string[] => {
      if (nodeId === rootId) {
        return Array.isArray(game.moveTree?.rootChildrenIds)
          ? game.moveTree!.rootChildrenIds
          : [];
      }
      return Array.isArray(nodes[nodeId]?.childrenIds) ? nodes[nodeId].childrenIds : [];
    };

    const resolvePrimaryNext = (
      nodeId: string,
      currPieces: Piece[]
    ): IndexedNextMove | undefined => {
      const childIds = getChildIds(nodeId);
      const firstId = childIds[0];
      if (!firstId) return undefined;
      const cNode: CompactMoveTreeNode | undefined = nodes[firstId];
      if (!cNode) return undefined;
      const moving = getPieceAt(currPieces, cNode.from.row, cNode.from.col);
      if (!moving) return undefined;
      return {
        piece: { ...moving },
        from: { ...cNode.from },
        to: { ...cNode.to },
        notation: cNode.notation || formatChineseMoveNotation(moving, cNode.from, cNode.to),
      };
    };

    // Depth-first traversal preserving mainline priority (children[0] visited first)
    const visited = new Set<string>();
    const dfs = (
      nodeId: string,
      ply: number,
      currPieces: Piece[],
      currTurn: Camp,
      comment?: string
    ) => {
      if (visited.has(nodeId)) return;
      visited.add(nodeId);

      entries.push({
        positionKey: getPositionKeyFromPieces(currPieces, currTurn),
        ply,
        nodeId,
        comment,
        nextMove: resolvePrimaryNext(nodeId, currPieces),
      });

      for (const childId of getChildIds(nodeId)) {
        const cNode = nodes[childId];
        if (!cNode) continue;
        const stepped = stepPieces(currPieces, cNode.from, cNode.to);
        if (!stepped) continue;
        const nextTurn: Camp = stepped.moving.camp === 'red' ? 'black' : 'red';
        dfs(childId, ply + 1, stepped.nextPieces, nextTurn, cNode.comment);
      }
    };

    dfs(rootId, 0, basePieces, baseTurn, undefined);
  } else if (game.movesData && game.movesData.length > 0) {
    const parsedBase = parseFenToPieces(game.baseFen || INITIAL_FEN);
    const basePieces = parsedBase ? parsedBase.pieces : createInitialPieces('even');
    const baseTurn: Camp = parsedBase ? parsedBase.turn : 'red';
    const replayed = replayCompactMoves(basePieces, game.movesData, baseTurn);

    const firstMove = replayed.moves[0];
    entries.push({
      positionKey: getPositionKeyFromPieces(basePieces, baseTurn),
      ply: 0,
      nodeId: 'root',
      nextMove: firstMove
        ? {
            piece: { ...firstMove.piece },
            from: { ...firstMove.from },
            to: { ...firstMove.to },
            notation: firstMove.notation,
          }
        : undefined,
    });

    for (let i = 0; i < replayed.moves.length; i++) {
      const mv = replayed.moves[i];
      const nextMv = replayed.moves[i + 1];
      const turnAfter: Camp = mv.piece.camp === 'red' ? 'black' : 'red';
      entries.push({
        positionKey: getPositionKeyFromPieces(mv.piecesSnapshot, turnAfter),
        ply: i + 1,
        nodeId: `m_${i + 1}`,
        comment: mv.comment,
        nextMove: nextMv
          ? {
              piece: { ...nextMv.piece },
              from: { ...nextMv.from },
              to: { ...nextMv.to },
              notation: nextMv.notation,
            }
          : undefined,
      });
    }
  } else if (game.fen) {
    const parsed = parseFenToPieces(game.fen);
    if (parsed) {
      entries.push({
        positionKey: getPositionKeyFromPieces(parsed.pieces, parsed.turn),
        ply: 0,
        nodeId: 'root',
      });
    }
  }

  indexedGameCache.set(game, entries);
  return entries;
}

function formatPerspectiveNextNotation(
  nextMove: IndexedNextMove | undefined,
  isMirrored: boolean
): string | undefined {
  if (!nextMove) return undefined;
  if (!isMirrored) return nextMove.notation;
  const mirroredPiece: Piece = {
    ...nextMove.piece,
    col: 8 - nextMove.piece.col,
  };
  const mFrom: Position = { row: nextMove.from.row, col: 8 - nextMove.from.col };
  const mTo: Position = { row: nextMove.to.row, col: 8 - nextMove.to.col };
  return formatChineseMoveNotation(mirroredPiece, mFrom, mTo);
}

function buildHitContextSnippet(
  game: LibraryGameItem,
  entry: IndexedGamePosition,
  nextMoveNotation?: string
): string {
  if (entry.comment && entry.comment.trim()) {
    return entry.comment.trim();
  }
  if (nextMoveNotation) {
    return entry.ply === 0
      ? `起手变着：${nextMoveNotation}`
      : `第 ${entry.ply} 手后接走：${nextMoveNotation}`;
  }
  if (entry.ply > 0) {
    return `匹配至第 ${entry.ply} 手末盘`;
  }
  return game.description || game.opening;
}

export function searchLibraryByPosition(
  pieces: Piece[],
  turn: Camp,
  games: LibraryGameItem[]
): PositionSearchHit[] {
  const exactKey = positionKeyFromBoard(pieces, turn);
  const mirroredPieces = mirrorPiecesHorizontally(pieces);
  const mirroredKey = positionKeyFromBoard(mirroredPieces, turn);
  const isSymmetricTarget = exactKey === mirroredKey;

  const hits: PositionSearchHit[] = [];

  for (const game of games) {
    const indexed = buildIndexedPositionsForGame(game);
    if (indexed.length === 0) continue;

    const exactMatch = indexed.find((e) => e.positionKey === exactKey);
    if (exactMatch) {
      const nextMoveNotation = formatPerspectiveNextNotation(exactMatch.nextMove, false);
      hits.push({
        gameId: game.id,
        game,
        matchedPly: exactMatch.ply,
        matchedNodeId: exactMatch.nodeId,
        isMirrored: false,
        nextMoveNotation,
        contextSnippet: buildHitContextSnippet(game, exactMatch, nextMoveNotation),
      });
      continue;
    }

    if (!isSymmetricTarget) {
      const mirroredMatch = indexed.find((e) => e.positionKey === mirroredKey);
      if (mirroredMatch) {
        const nextMoveNotation = formatPerspectiveNextNotation(mirroredMatch.nextMove, true);
        hits.push({
          gameId: game.id,
          game,
          matchedPly: mirroredMatch.ply,
          matchedNodeId: mirroredMatch.nodeId,
          isMirrored: true,
          nextMoveNotation,
          contextSnippet: buildHitContextSnippet(game, mirroredMatch, nextMoveNotation),
        });
      }
    }
  }

  hits.sort((a, b) => {
    if (a.isMirrored !== b.isMirrored) return a.isMirrored ? 1 : -1;
    const aHasNext = a.nextMoveNotation ? 0 : 1;
    const bHasNext = b.nextMoveNotation ? 0 : 1;
    if (aHasNext !== bHasNext) return aHasNext - bHasNext;
    return a.matchedPly - b.matchedPly;
  });

  return hits;
}

export function countPositionSearchHits(
  pieces: Piece[],
  turn: Camp,
  games: LibraryGameItem[]
): number {
  return searchLibraryByPosition(pieces, turn, games).length;
}
