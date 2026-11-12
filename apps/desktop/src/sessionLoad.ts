/**
 * Rebuild MoveRecord lists from host FEN + UCI plies (PGN / library / connect).
 */
import { applyMoveFen } from "./engineBridge";
import {
  boardFen,
  campFromFen,
  moveToUci,
  parseUciMove,
} from "./fenAdapter";
import type { Camp, MoveRecord, Piece } from "./types/xiangqi";
import {
  evaluateBoardScore,
  formatChineseMoveNotation,
  getPieceAt,
  parseFenToPieces,
} from "./utils/xiangqiRules";

export async function uciMovesToRecords(
  startFen: string,
  ucis: string[],
): Promise<{
  pieces: Piece[];
  turn: Camp;
  moves: MoveRecord[];
  startPieces: Piece[];
} | null> {
  const start = parseFenToPieces(startFen);
  if (!start) return null;
  let fen = startFen.trim();
  let pieces = start.pieces.map((p) => ({ ...p }));
  const moves: MoveRecord[] = [];

  for (let i = 0; i < ucis.length; i++) {
    const uci = ucis[i]!.trim();
    if (!uci) continue;
    const parsed = parseUciMove(uci);
    if (!parsed) return null;
    const moving = getPieceAt(pieces, parsed.from.row, parsed.from.col);
    if (!moving) return null;
    const captured = getPieceAt(pieces, parsed.to.row, parsed.to.col);
    const nextFen = await applyMoveFen(fen, uci);
    if (!nextFen) return null;
    const nextParsed = parseFenToPieces(nextFen);
    if (!nextParsed) return null;
    const notation = formatChineseMoveNotation(moving, parsed.from, parsed.to);
    const nextPieces = nextParsed.pieces.map((p) => ({ ...p }));
    const ply = i + 1;
    moves.push({
      ply,
      piece: { ...moving },
      from: parsed.from,
      to: parsed.to,
      captured: captured ? { ...captured } : undefined,
      notation,
      evalScore: evaluateBoardScore(nextPieces),
      piecesSnapshot: nextPieces,
    });
    fen = nextFen;
    pieces = nextPieces;
  }

  return {
    pieces,
    turn: campFromFen(fen),
    moves,
    startPieces: start.pieces.map((p) => ({ ...p })),
  };
}

export function movesToUciList(moves: MoveRecord[]): string[] {
  return moves.map((m) => moveToUci(m.from, m.to));
}

export function resultToPgnToken(
  result: string,
): string {
  if (result.includes("红") || result === "1-0") return "1-0";
  if (result.includes("黑") || result === "0-1") return "0-1";
  if (result.includes("和") || result === "1/2-1/2") return "1/2-1/2";
  return "*";
}

export function startFenFromSession(
  moves: MoveRecord[],
  fallbackPieces: Piece[],
  fallbackTurn: Camp,
): string {
  if (moves.length === 0) return boardFen(fallbackPieces, fallbackTurn);
  const first = moves[0]!;
  const after = first.piecesSnapshot;
  const rebuilt: Piece[] = after
    .filter((p) => !(p.row === first.to.row && p.col === first.to.col))
    .map((p) => ({ ...p }));
  rebuilt.push({
    ...first.piece,
    row: first.from.row,
    col: first.from.col,
  });
  if (first.captured) {
    rebuilt.push({ ...first.captured });
  }
  return boardFen(rebuilt, first.piece.camp);
}

export type PendingConnectMove = {
  uci?: string;
  fen?: string;
  message?: string;
};
