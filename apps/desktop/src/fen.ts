/** Xiangqi FEN helpers (pure TS). Matches crates/xq_rules START_FEN conceptually. */

export const FILES = 9;
export const RANKS = 10;

export const START_FEN =
  "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1";

/** Only kings on e-file (palace center); red to move. For board setup mode. */
export const KINGS_ONLY_FEN =
  "4k4/9/9/9/9/9/9/9/9/4K4 w - - 0 1";

/** Red then black tray order for setup mode. */
export const SETUP_TRAY_RED: PieceChar[] = [
  "K",
  "A",
  "B",
  "N",
  "R",
  "C",
  "P",
];
export const SETUP_TRAY_BLACK: PieceChar[] = [
  "k",
  "a",
  "b",
  "n",
  "r",
  "c",
  "p",
];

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

export function boardToFen(board: BoardGrid, side: Side): string {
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
  return `${rows.join("/")} ${side === "red" ? "w" : "b"} - - 0 1`;
}

export function squareToUci(file: number, rank: number): string {
  return `${String.fromCharCode("a".charCodeAt(0) + file)}${rank}`;
}

export function cloneBoard(board: BoardGrid): BoardGrid {
  return board.map((row) => row.slice());
}
