/** Xiangqi FEN helpers (pure TS). Matches crates/xq_rules START_FEN conceptually. */

export const FILES = 9;
export const RANKS = 10;

export const START_FEN =
  "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1";

/** Only kings on e-file (palace center); red to move. For board setup mode. */
export const KINGS_ONLY_FEN =
  "4k4/9/9/9/9/9/9/9/9/4K4 w - - 0 1";

/**
 * Setup inventory order (no kings — they stay on the board).
 * Rendered black|red side-by-side; each letter appears once per remaining quota.
 */
export const SETUP_INVENTORY_BLACK: PieceChar[] = [
  "r",
  "r",
  "n",
  "n",
  "c",
  "c",
  "b",
  "b",
  "a",
  "a",
  "p",
  "p",
  "p",
  "p",
  "p",
];
export const SETUP_INVENTORY_RED: PieceChar[] = [
  "R",
  "R",
  "N",
  "N",
  "C",
  "C",
  "B",
  "B",
  "A",
  "A",
  "P",
  "P",
  "P",
  "P",
  "P",
];

/** Max count per piece type in a legal starting set (kings always 1). */
export const SETUP_QUOTA: Readonly<Record<PieceChar, number>> = {
  K: 1,
  A: 2,
  B: 2,
  N: 2,
  R: 2,
  C: 2,
  P: 5,
  k: 1,
  a: 2,
  b: 2,
  n: 2,
  r: 2,
  c: 2,
  p: 5,
};

/** Remaining inventory slots, preserving `full` tray order. */
export function setupInventoryRemaining(
  board: BoardGrid,
  full: readonly PieceChar[],
): PieceChar[] {
  const used: Partial<Record<PieceChar, number>> = {};
  for (let rank = 0; rank < RANKS; rank++) {
    for (let file = 0; file < FILES; file++) {
      const p = board[rank][file];
      if (!p) continue;
      used[p] = (used[p] ?? 0) + 1;
    }
  }
  const remain: Partial<Record<PieceChar, number>> = {};
  for (const p of full) {
    if (remain[p] == null) {
      remain[p] = Math.max(0, (SETUP_QUOTA[p] ?? 0) - (used[p] ?? 0));
    }
  }
  const out: PieceChar[] = [];
  for (const p of full) {
    const n = remain[p] ?? 0;
    if (n > 0) {
      out.push(p);
      remain[p] = n - 1;
    }
  }
  return out;
}

export type Side = "red" | "black";

export type PieceChar =
  | "K"
  | "A"
  | "B"
  | "N"
  | "R"
  | "C"
  | "P"
  | "k"
  | "a"
  | "b"
  | "n"
  | "r"
  | "c"
  | "p";

/** Board[rank][file]; rank 0 = red bottom (FEN last rank). */
export type BoardGrid = (PieceChar | null)[][];

const RED_LABEL: Record<string, string> = {
  K: "帅",
  A: "仕",
  B: "相",
  N: "马",
  R: "车",
  C: "炮",
  P: "兵",
};

const BLACK_LABEL: Record<string, string> = {
  k: "将",
  a: "士",
  b: "象",
  n: "马",
  r: "车",
  c: "炮",
  p: "卒",
};

export function pieceLabel(c: PieceChar): string {
  return (c === c.toUpperCase() ? RED_LABEL[c] : BLACK_LABEL[c]) ?? c;
}

export function pieceSide(c: PieceChar): Side {
  return c === c.toUpperCase() ? "red" : "black";
}

export function emptyBoard(): BoardGrid {
  return Array.from({ length: RANKS }, () =>
    Array.from({ length: FILES }, () => null),
  );
}

/** Parse placement + side-to-move from a full or partial FEN string. */
export function parseFen(fen: string): { board: BoardGrid; side: Side } {
  const parts = fen.trim().split(/\s+/);
  const placement = parts[0] ?? "";
  const stm = parts[1] === "b" ? "black" : "red";
  const ranks = placement.split("/");
  if (ranks.length !== RANKS) {
    throw new Error(`FEN must have ${RANKS} ranks`);
  }

  const board = emptyBoard();
  for (let ri = 0; ri < RANKS; ri++) {
    const fenRank = ranks[ri];
    // FEN first rank is black's back rank → board rank 9
    const boardRank = RANKS - 1 - ri;
    let file = 0;
    for (const ch of fenRank) {
      if (ch >= "1" && ch <= "9") {
        file += Number(ch);
        continue;
      }
      if (file >= FILES) throw new Error("FEN file overflow");
      board[boardRank][file] = ch as PieceChar;
      file += 1;
    }
    if (file !== FILES) throw new Error(`FEN rank width ${file}`);
  }
  return { board, side: stm };
}

export function boardToFen(
  board: BoardGrid,
  side: Side,
  clock?: { halfmove?: number; fullmove?: number },
): string {
  const rows: string[] = [];
  for (let ri = 0; ri < RANKS; ri++) {
    const boardRank = RANKS - 1 - ri;
    let empty = 0;
    let row = "";
    for (let file = 0; file < FILES; file++) {
      const p = board[boardRank][file];
      if (!p) {
        empty += 1;
        continue;
      }
      if (empty > 0) {
        row += String(empty);
        empty = 0;
      }
      row += p;
    }
    if (empty > 0) row += String(empty);
    rows.push(row);
  }
  const halfmove = Math.max(0, Math.floor(clock?.halfmove ?? 0));
  const fullmove = Math.max(1, Math.floor(clock?.fullmove ?? 1));
  return `${rows.join("/")} ${side === "red" ? "w" : "b"} - - ${halfmove} ${fullmove}`;
}

export function squareToUci(file: number, rank: number): string {
  return `${String.fromCharCode("a".charCodeAt(0) + file)}${rank}`;
}

export function cloneBoard(board: BoardGrid): BoardGrid {
  return board.map((row) => row.slice());
}
