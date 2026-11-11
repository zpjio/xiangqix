/**
 * Traditional Chinese xiangqi notation (纵线记谱), e.g. 炮二平五 / 马8进7.
 * Board coords match fen.ts: file 0=a … 8=i, rank 0=red bottom … 9=black bottom.
 */

import {
  FILES,
  RANKS,
  type BoardGrid,
  type PieceChar,
  type Side,
  boardToFen,
  parseFen,
  pieceLabel,
  pieceSide,
} from "./fen";

const RED_DIGITS = ["一", "二", "三", "四", "五", "六", "七", "八", "九"] as const;
const BLACK_DIGITS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;

type Sq = { file: number; rank: number };

function parseUci(uci: string): { from: Sq; to: Sq } | null {
  if (uci.length < 4) return null;
  const fromFile = uci.charCodeAt(0) - 97;
  const fromRank = Number(uci[1]);
  const toFile = uci.charCodeAt(2) - 97;
  const toRank = Number(uci[3]);
  if (
    fromFile < 0 ||
    fromFile > 8 ||
    toFile < 0 ||
    toFile > 8 ||
    Number.isNaN(fromRank) ||
    Number.isNaN(toRank) ||
    fromRank < 0 ||
    fromRank > 9 ||
    toRank < 0 ||
    toRank > 9
  ) {
    return null;
  }
  return {
    from: { file: fromFile, rank: fromRank },
    to: { file: toFile, rank: toRank },
  };
}

/** File number 1–9 from the moving side's right. */
function fileNum(side: Side, file: number): number {
  return side === "red" ? 9 - file : file + 1;
}

function digit(side: Side, n: number): string {
  const i = Math.max(1, Math.min(9, n)) - 1;
  return side === "red" ? RED_DIGITS[i]! : BLACK_DIGITS[i]!;
}

function kindOf(p: PieceChar): string {
  return p.toLowerCase();
}

/** True if this piece kind uses destination-file for 进/退 (斜走). */
function isDiagonalKind(kind: string): boolean {
  return kind === "n" || kind === "b" || kind === "a";
}

function sameKindOnFile(
  board: BoardGrid,
  side: Side,
  kind: string,
  file: number,
): Sq[] {
  const out: Sq[] = [];
  for (let rank = 0; rank < RANKS; rank++) {
    const p = board[rank][file];
    if (p && pieceSide(p) === side && kindOf(p) === kind) {
      out.push({ file, rank });
    }
  }
  return out;
}

/** Forward = toward opponent: red +rank, black −rank. */
function isMoreForward(side: Side, a: Sq, b: Sq): boolean {
  return side === "red" ? a.rank > b.rank : a.rank < b.rank;
}

/**
 * Disambiguator before piece name: 前/中/后 or 一…五 for multi-pawn,
 * empty when file number is enough. Advisor/elephant never use 前/后.
 */
function disambiguator(
  board: BoardGrid,
  side: Side,
  piece: PieceChar,
  from: Sq,
): string {
  const kind = kindOf(piece);
  if (kind === "a" || kind === "b" || kind === "k") return "";

  if (kind === "p") {
    return pawnDisambiguator(board, side, from);
  }

  const peers = sameKindOnFile(board, side, kind, from.file);
  if (peers.length < 2) return "";
  const sorted = [...peers].sort((a, b) =>
    isMoreForward(side, a, b) ? -1 : isMoreForward(side, b, a) ? 1 : 0,
  );
  const idx = sorted.findIndex((s) => s.rank === from.rank && s.file === from.file);
  if (idx === 0) return "前";
  if (idx === sorted.length - 1) return "后";
  return "中";
}

function pawnDisambiguator(board: BoardGrid, side: Side, from: Sq): string {
  const onFile = sameKindOnFile(board, side, "p", from.file);
  if (onFile.length >= 2) {
    // Also check multi-file stacking rule when ≥2 files have ≥2 pawns each
    const crowdedFiles: number[] = [];
    for (let f = 0; f < FILES; f++) {
      if (sameKindOnFile(board, side, "p", f).length >= 2) crowdedFiles.push(f);
    }
    if (crowdedFiles.length >= 2) {
      // Right-to-left from mover, then front-to-back
      const orderRightToLeft =
        side === "red"
          ? [...crowdedFiles].sort((a, b) => b - a)
          : [...crowdedFiles].sort((a, b) => a - b);
      const ordered: Sq[] = [];
      for (const f of orderRightToLeft) {
        const stack = sameKindOnFile(board, side, "p", f).sort((a, b) =>
          isMoreForward(side, a, b) ? -1 : 1,
        );
        ordered.push(...stack);
      }
      const idx = ordered.findIndex(
        (s) => s.file === from.file && s.rank === from.rank,
      );
      if (idx >= 0) return RED_DIGITS[idx] ?? "前";
      return "";
    }

    const sorted = [...onFile].sort((a, b) =>
      isMoreForward(side, a, b) ? -1 : 1,
    );
    const idx = sorted.findIndex((s) => s.rank === from.rank);
    if (sorted.length === 2) return idx === 0 ? "前" : "后";
    if (sorted.length === 3) return idx === 0 ? "前" : idx === 1 ? "中" : "后";
    return RED_DIGITS[idx] ?? "前";
  }
  return "";
}

/**
 * Format one ply as Chinese notation from the position *before* the move.
 * Falls back to the raw UCI string if the move cannot be decoded.
 */
export function formatChineseMove(board: BoardGrid, uci: string): string {
  const parsed = parseUci(uci);
  if (!parsed) return uci;
  const { from, to } = parsed;
  const piece = board[from.rank][from.file];
  if (!piece) return uci;

  const side = pieceSide(piece);
  const kind = kindOf(piece);
  const name = pieceLabel(piece);
  const tag = disambiguator(board, side, piece, from);

  let dir: "进" | "退" | "平";
  if (from.file !== to.file && from.rank === to.rank) {
    dir = "平";
  } else if (from.file === to.file) {
    const forward = side === "red" ? to.rank > from.rank : to.rank < from.rank;
    dir = forward ? "进" : "退";
  } else {
    // Diagonal (马/相/仕) or rare illegal — treat as 进/退 by forwardness
    const forward = side === "red" ? to.rank > from.rank : to.rank < from.rank;
    dir = forward ? "进" : "退";
  }

  let last: string;
  if (dir === "平" || isDiagonalKind(kind)) {
    last = digit(side, fileNum(side, to.file));
  } else {
    const steps = Math.abs(to.rank - from.rank);
    last = digit(side, steps);
  }

  if (tag) {
    // 前炮退二 — no file number
    return `${tag}${name}${dir}${last}`;
  }
  const file = digit(side, fileNum(side, from.file));
  return `${name}${file}${dir}${last}`;
}

function applyUciUnchecked(fen: string, uci: string): string | null {
  const parsed = parseUci(uci);
  if (!parsed) return null;
  try {
    const { board, side } = parseFen(fen);
    const piece = board[parsed.from.rank][parsed.from.file];
    if (!piece) return null;
    const next = board.map((row) => row.slice()) as BoardGrid;
    next[parsed.from.rank][parsed.from.file] = null;
    next[parsed.to.rank][parsed.to.file] = piece;
    return boardToFen(next, side === "red" ? "black" : "red");
  } catch {
    return null;
  }
}

/**
 * Convert a UCI PV string to Chinese notation parts from `startFen`.
 * Truncates with … after `maxPly` plies (default 10).
 */
export function chinesePvParts(
  startFen: string,
  pv: string,
  maxPly = 10,
): string[] {
  const moves = pv.trim().split(/\s+/).filter(Boolean);
  if (moves.length === 0) return [];
  let fen = startFen;
  const parts: string[] = [];
  const limit = Math.min(moves.length, Math.max(1, maxPly));
  for (let i = 0; i < limit; i++) {
    const uci = moves[i]!;
    try {
      const { board } = parseFen(fen);
      parts.push(formatChineseMove(board, uci));
    } catch {
      parts.push(uci);
      break;
    }
    const next = applyUciUnchecked(fen, uci);
    if (!next) break;
    fen = next;
  }
  if (moves.length > limit) parts.push("…");
  return parts;
}

/**
 * Convert a UCI PV string to Chinese notation from `startFen`.
 * Truncates with … after `maxPly` plies (default 10).
 */
export function formatChinesePv(
  startFen: string,
  pv: string,
  maxPly = 10,
): string {
  return chinesePvParts(startFen, pv, maxPly).join(" ");
}
