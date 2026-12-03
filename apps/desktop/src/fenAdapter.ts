/**
 * Bridge between xiangqix-ui Piece board model and FEN / UCI used by Tauri host.
 */
import type { Camp, MultiPVArrow, MultiPVLine, Piece, Position } from "./types/xiangqi";
import {
  fenClocksFromLinearMoves,
  formatChineseMoveNotation,
  getPieceAt,
  parseFenToPieces,
  piecesToFen,
  type FenClock,
} from "./utils/xiangqiRules";

export { parseFenToPieces, piecesToFen, fenClocksFromLinearMoves };
export type { FenClock };

/** ICCS/UCI square: a0 = red bottom-left (row 9, col 0). */
export function positionToUci(pos: Position): string {
  const file = String.fromCharCode("a".charCodeAt(0) + pos.col);
  const rank = String(9 - pos.row);
  return `${file}${rank}`;
}

export function uciToPosition(sq: string): Position | null {
  if (sq.length < 2) return null;
  const lower = sq.toLowerCase();
  const file = lower.charCodeAt(0) - "a".charCodeAt(0);
  const rank = Number.parseInt(lower.slice(1), 10);
  if (file < 0 || file > 8 || Number.isNaN(rank) || rank < 0 || rank > 9) {
    return null;
  }
  return { row: 9 - rank, col: file };
}

export function moveToUci(from: Position, to: Position): string {
  return `${positionToUci(from)}${positionToUci(to)}`;
}

export function parseUciMove(uci: string): { from: Position; to: Position } | null {
  const cleaned =
    uci.length === 5 && uci[2] === "-" ? `${uci.slice(0, 2)}${uci.slice(3, 5)}` : uci;
  if (cleaned.length < 4) return null;
  const from = uciToPosition(cleaned.slice(0, 2));
  const to = uciToPosition(cleaned.slice(2, 4));
  if (!from || !to) return null;
  return { from, to };
}

export function boardFen(pieces: Piece[], turn: Camp, clock?: FenClock): string {
  return piecesToFen(pieces, turn, clock);
}

/** Engine-facing FEN from current pieces plus linear history clocks. */
export function boardFenWithHistory(
  pieces: Piece[],
  turn: Camp,
  moves: Array<{ captured?: unknown }>,
  ply: number,
  baseTurn: Camp = "red",
): string {
  return piecesToFen(pieces, turn, fenClocksFromLinearMoves(moves, ply, baseTurn));
}

export function campFromFen(fen: string): Camp {
  const parts = fen.trim().split(/\s+/);
  return (parts[1] || "w").toLowerCase() === "b" ? "black" : "red";
}

/** Filter host legal UCI list down to destination squares for a selected piece. */
export function legalTargetsFromUciList(
  legalUci: string[],
  from: Position,
): Position[] {
  const fromSq = positionToUci(from);
  const out: Position[] = [];
  const seen = new Set<string>();
  for (const uci of legalUci) {
    if (uci.length < 4 || uci.slice(0, 2) !== fromSq) continue;
    const to = uciToPosition(uci.slice(2, 4));
    if (!to) continue;
    const key = `${to.row},${to.col}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(to);
  }
  return out;
}

/**
 * Reconstruct the start FEN of a move list by undoing the first ply's
 * piecesSnapshot (host rules / review replay entry).
 */
export function startFenFromMoveList(
  moves: { piece: Piece; from: Position; to: Position; captured?: Piece; piecesSnapshot: Piece[] }[],
  fallbackPieces: Piece[],
  fallbackTurn: Camp = "red",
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

/** Map engine PV UCI first move into MultiPV UI structures. */
export function analysisLinesToMultiPv(
  pieces: Piece[],
  turn: Camp,
  lines: Array<{
    multipv: number;
    depth: number;
    selDepth?: number;
    scoreCp: number;
    nodes?: number;
    nps?: number | null;
    timeMs?: number | null;
    hashfull?: number;
    pv: string;
    bestmove?: string;
  }>,
): { lines: MultiPVLine[]; arrows: MultiPVArrow[] } {
  const mapped: MultiPVLine[] = [];
  const arrows: MultiPVArrow[] = [];

  for (const line of lines) {
    const uci = (line.bestmove || line.pv.split(/\s+/)[0] || "").trim();
    const parsed = parseUciMove(uci);
    if (!parsed) continue;
    const piece = getPieceAt(pieces, parsed.from.row, parsed.from.col);
    const notation = piece
      ? formatChineseMoveNotation(piece, parsed.from, parsed.to, pieces)
      : uci;
    const isMateScore = Math.abs(line.scoreCp) >= 90_000;
    const stmWinningMate = line.scoreCp > 0;
    const redWinningMate = turn === "red" ? stmWinningMate : !stmWinningMate;
    const matePlies = isMateScore
      ? Math.max(0, 100_000 - Math.abs(line.scoreCp))
      : undefined;
    const redMate =
      matePlies !== undefined
        ? redWinningMate
          ? matePlies
          : -matePlies
        : undefined;
    const scorePawns = line.scoreCp / 100;
    // Engine scores are side-to-move relative; convert to red-centric for UI.
    const redScore = turn === "red" ? scorePawns : -scorePawns;
    const scoreText =
      redMate !== undefined
        ? `${redWinningMate ? "红杀" : "黑杀"}${Math.max(1, Math.abs(redMate))}`
        : `${redScore >= 0 ? "+" : ""}${redScore.toFixed(2)}`;
    // Walk the PV on a working board copy so every following move also
    // renders in Chinese notation instead of raw UCI coordinates (e2e5…).
    const pvTokens = line.pv.split(/\s+/).filter(Boolean).slice(0, 8);
    const workBoard = pieces.map((p) => ({ ...p }));
    const pvMoves: string[] = [];
    const pvSteps: { from: Position; to: Position; notation: string }[] = [];
    let expectedCamp: Camp = turn;
    for (let i = 0; i < pvTokens.length; i += 1) {
      const step = parseUciMove(pvTokens[i]);
      if (!step) break;
      const movingPiece = getPieceAt(workBoard, step.from.row, step.from.col);
      if (!movingPiece || movingPiece.camp !== expectedCamp) break;
      const stepNotation = formatChineseMoveNotation(
        movingPiece,
        step.from,
        step.to,
        workBoard,
      );
      pvMoves.push(stepNotation);
      pvSteps.push({
        from: { row: step.from.row, col: step.from.col },
        to: { row: step.to.row, col: step.to.col },
        notation: stepNotation,
      });
      const capIdx = workBoard.findIndex(
        (p) => p.row === step.to.row && p.col === step.to.col
      );
      if (capIdx >= 0) {
        if (workBoard[capIdx].camp === movingPiece.camp) break;
        workBoard.splice(capIdx, 1);
      }
      const mover = workBoard.find((p) => p.id === movingPiece.id);
      if (!mover) break;
      mover.row = step.to.row;
      mover.col = step.to.col;
      expectedCamp = expectedCamp === "red" ? "black" : "red";
    }

    const summaryText =
      redMate !== undefined
        ? redWinningMate
          ? `红方 ${Math.max(1, Math.abs(redMate))} 步成杀`
          : `黑方 ${Math.max(1, Math.abs(redMate))} 步成杀`
        : redScore > 1.2
          ? "红方占优"
          : redScore < -1.2
            ? "黑方占优"
            : "双方均势";

    mapped.push({
      multipv: line.multipv,
      depth: line.depth,
      selDepth: line.selDepth ?? line.depth,
      // Legacy UI compatibility: MultiPVLine.scoreCp holds Red-centric pawns (`rawCp / 100`).
      scoreCp: Number(redScore.toFixed(2)),
      ...(redMate !== undefined ? { mate: redMate } : {}),
      // Host-reported UCI nps converted to kN/s; 0 when the engine sent none.
      nps: line.nps && line.nps > 0 ? Math.round(line.nps / 1000) : 0,
      nodes: line.nodes ?? 0,
      timeMs: line.timeMs ?? undefined,
      hashfull: line.hashfull ?? 0,
      pvMoves: pvMoves.length ? pvMoves : [notation],
      pvSteps: pvSteps.length
        ? pvSteps
        : [{ from: parsed.from, to: parsed.to, notation }],
      firstMove: {
        from: parsed.from,
        to: parsed.to,
        notation,
      },
      summaryText,
    });
    arrows.push({
      rank: line.multipv,
      from: parsed.from,
      to: parsed.to,
      scoreText,
      notation,
    });
  }

  return { lines: mapped, arrows };
}
