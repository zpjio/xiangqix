/**
 * Client-side Xiangqi rules (mirrors crates/xq_rules).
 * Used for legal-move hints / validation in UI (and Vite preview without Tauri).
 */

import {
  FILES,
  RANKS,
  type BoardGrid,
  type PieceChar,
  type Side,
  boardToFen,
  cloneBoard,
  parseFen,
  pieceSide,
  squareToUci,
} from "./fen";

export type Sq = { file: number; rank: number };

function inBounds(file: number, rank: number): boolean {
  return file >= 0 && file < FILES && rank >= 0 && rank < RANKS;
}

function offset(from: Sq, df: number, dr: number): Sq | null {
  const file = from.file + df;
  const rank = from.rank + dr;
  return inBounds(file, rank) ? { file, rank } : null;
}

function get(board: BoardGrid, sq: Sq): PieceChar | null {
  return board[sq.rank][sq.file];
}

function kindOf(p: PieceChar): string {
  return p.toLowerCase();
}

/** True when `sq` lies inside the palace for `side`. */
export function inPalace(side: Side, sq: Sq): boolean {
  if (sq.file < 3 || sq.file > 5) return false;
  return side === "red" ? sq.rank <= 2 : sq.rank >= 7;
}

/** Advisor legal points: palace diagonal 「X」 (5 squares), own side only. */
function inAdvisorHome(side: Side, sq: Sq): boolean {
  if (!inPalace(side, sq)) return false;
  const homeRank = side === "red" ? 0 : 9;
  const midRank = side === "red" ? 1 : 8;
  const tipRank = side === "red" ? 2 : 7;
  if (sq.rank === midRank) return sq.file === 4;
  if (sq.rank === homeRank || sq.rank === tipRank) {
    return sq.file === 3 || sq.file === 5;
  }
  return false;
}

/** Elephant legal points: 田-path intersections on own half (7 squares). */
function inElephantHome(side: Side, sq: Sq): boolean {
  const filesOk =
    (sq.file === 2 || sq.file === 6) &&
    (side === "red"
      ? sq.rank === 0 || sq.rank === 4
      : sq.rank === 9 || sq.rank === 5);
  const midOk =
    (sq.file === 0 || sq.file === 4 || sq.file === 8) &&
    (side === "red" ? sq.rank === 2 : sq.rank === 7);
  return filesOk || midOk;
}

/**
 * Setup-mode placement rules (static square legality, not move generation):
 * kings in palace; advisors on palace X; elephants on 田 points; pawns not behind start.
 */
export function setupPlacementCheck(
  piece: PieceChar,
  sq: Sq,
): { ok: true } | { ok: false; reason: string } {
  if (!inBounds(sq.file, sq.rank)) {
    return { ok: false, reason: "落点越界" };
  }
  switch (piece) {
    case "K":
      if (!inPalace("red", sq)) return { ok: false, reason: "红帅须在九宫内" };
      break;
    case "k":
      if (!inPalace("black", sq)) return { ok: false, reason: "黑将须在九宫内" };
      break;
    case "A":
      if (!inAdvisorHome("red", sq)) {
        return { ok: false, reason: "仕只能放在己方九宫斜线" };
      }
      break;
    case "a":
      if (!inAdvisorHome("black", sq)) {
        return { ok: false, reason: "士只能放在己方九宫斜线" };
      }
      break;
    case "B":
      if (!inElephantHome("red", sq)) {
        return { ok: false, reason: "相只能放在己方象位" };
      }
      break;
    case "b":
      if (!inElephantHome("black", sq)) {
        return { ok: false, reason: "象只能放在己方象位" };
      }
      break;
    case "P":
      // Red pawns start at rank 3 and only advance; never on ranks 0–2.
      if (sq.rank < 3) return { ok: false, reason: "兵不能放在己方底线" };
      break;
    case "p":
      if (sq.rank > 6) return { ok: false, reason: "卒不能放在己方底线" };
      break;
    default:
      break;
  }
  return { ok: true };
}

function pushIfOk(
  board: BoardGrid,
  from: Sq,
  to: Sq,
  us: Side,
  out: string[],
): void {
  const cap = get(board, to);
  if (cap && pieceSide(cap) === us) return;
  out.push(`${squareToUci(from.file, from.rank)}${squareToUci(to.file, to.rank)}`);
}

function genKing(board: BoardGrid, from: Sq, us: Side, out: string[]): void {
  for (const [df, dr] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const) {
    const to = offset(from, df, dr);
    if (to && inPalace(us, to)) pushIfOk(board, from, to, us, out);
  }
}

function genAdvisor(board: BoardGrid, from: Sq, us: Side, out: string[]): void {
  for (const [df, dr] of [
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
  ] as const) {
    const to = offset(from, df, dr);
    if (to && inPalace(us, to)) pushIfOk(board, from, to, us, out);
  }
}

function genElephant(board: BoardGrid, from: Sq, us: Side, out: string[]): void {
  for (const [df, dr] of [
    [2, 2],
    [2, -2],
    [-2, 2],
    [-2, -2],
  ] as const) {
    const eye = offset(from, df / 2, dr / 2);
    if (!eye || get(board, eye)) continue;
    const to = offset(from, df, dr);
    if (!to) continue;
    const riverOk = us === "red" ? to.rank <= 4 : to.rank >= 5;
    if (riverOk) pushIfOk(board, from, to, us, out);
  }
}

function genKnight(board: BoardGrid, from: Sq, us: Side, out: string[]): void {
  const hops: Array<{ block: [number, number]; dests: Array<[number, number]> }> =
    [
      { block: [0, 1], dests: [[-1, 2], [1, 2]] },
      { block: [0, -1], dests: [[-1, -2], [1, -2]] },
      { block: [1, 0], dests: [[2, -1], [2, 1]] },
      { block: [-1, 0], dests: [[-2, -1], [-2, 1]] },
    ];
  for (const { block, dests } of hops) {
    const b = offset(from, block[0], block[1]);
    if (!b || get(board, b)) continue;
    for (const [df, dr] of dests) {
      const to = offset(from, df, dr);
      if (to) pushIfOk(board, from, to, us, out);
    }
  }
}

function genRookLike(
  board: BoardGrid,
  from: Sq,
  us: Side,
  cannon: boolean,
  out: string[],
): void {
  for (const [df, dr] of [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const) {
    let jumped = false;
    for (let steps = 1; ; steps++) {
      const to = offset(from, df * steps, dr * steps);
      if (!to) break;
      const occ = get(board, to);
      if (!occ) {
        if (!cannon || !jumped) {
          out.push(
            `${squareToUci(from.file, from.rank)}${squareToUci(to.file, to.rank)}`,
          );
        }
      } else if (!cannon) {
        if (pieceSide(occ) !== us) {
          out.push(
            `${squareToUci(from.file, from.rank)}${squareToUci(to.file, to.rank)}`,
          );
        }
        break;
      } else if (!jumped) {
        jumped = true;
      } else {
        if (pieceSide(occ) !== us) {
          out.push(
            `${squareToUci(from.file, from.rank)}${squareToUci(to.file, to.rank)}`,
          );
        }
        break;
      }
    }
  }
}

function genPawn(board: BoardGrid, from: Sq, us: Side, out: string[]): void {
  const forward = us === "red" ? 1 : -1;
  const ahead = offset(from, 0, forward);
  if (ahead) pushIfOk(board, from, ahead, us, out);
  const crossed = us === "red" ? from.rank >= 5 : from.rank <= 4;
  if (crossed) {
    for (const df of [-1, 1] as const) {
      const to = offset(from, df, 0);
      if (to) pushIfOk(board, from, to, us, out);
    }
  }
}

function genPieceMoves(
  board: BoardGrid,
  from: Sq,
  piece: PieceChar,
  out: string[],
): void {
  const us = pieceSide(piece);
  switch (kindOf(piece)) {
    case "k":
      genKing(board, from, us, out);
      break;
    case "a":
      genAdvisor(board, from, us, out);
      break;
    case "b":
      genElephant(board, from, us, out);
      break;
    case "n":
      genKnight(board, from, us, out);
      break;
    case "r":
      genRookLike(board, from, us, false, out);
      break;
    case "c":
      genRookLike(board, from, us, true, out);
      break;
    case "p":
      genPawn(board, from, us, out);
      break;
    default:
      break;
  }
}

function findKing(board: BoardGrid, side: Side): Sq | null {
  const want = side === "red" ? "K" : "k";
  for (let rank = 0; rank < RANKS; rank++) {
    for (let file = 0; file < FILES; file++) {
      if (board[rank][file] === want) return { file, rank };
    }
  }
  return null;
}

function kingsFacing(board: BoardGrid): boolean {
  const rk = findKing(board, "red");
  const bk = findKing(board, "black");
  if (!rk || !bk || rk.file !== bk.file) return false;
  const lo = Math.min(rk.rank, bk.rank);
  const hi = Math.max(rk.rank, bk.rank);
  for (let r = lo + 1; r < hi; r++) {
    if (board[r][rk.file]) return false;
  }
  return true;
}

function applyUnchecked(
  board: BoardGrid,
  uci: string,
): BoardGrid | null {
  if (uci.length < 4) return null;
  const fromFile = uci.charCodeAt(0) - 97;
  const fromRank = Number(uci[1]);
  const toFile = uci.charCodeAt(2) - 97;
  const toRank = Number(uci[3]);
  if (
    !inBounds(fromFile, fromRank) ||
    !inBounds(toFile, toRank)
  ) {
    return null;
  }
  const next = cloneBoard(board);
  const piece = next[fromRank][fromFile];
  if (!piece) return null;
  next[fromRank][fromFile] = null;
  next[toRank][toFile] = piece;
  return next;
}

export function boardInCheck(board: BoardGrid, side: Side): boolean {
  const king = findKing(board, side);
  if (!king) return false;
  const enemy: Side = side === "red" ? "black" : "red";
  for (let rank = 0; rank < RANKS; rank++) {
    for (let file = 0; file < FILES; file++) {
      const p = board[rank][file];
      if (!p || pieceSide(p) !== enemy) continue;
      const attacks: string[] = [];
      genPieceMoves(board, { file, rank }, p, attacks);
      const kingUci = squareToUci(king.file, king.rank);
      if (attacks.some((m) => m.slice(2, 4) === kingUci)) return true;
    }
  }
  return false;
}

export type GameOutcome =
  | { kind: "ongoing"; check: boolean }
  | { kind: "checkmate"; winner: Side }
  | { kind: "stalemate" };

/** Terminal / check state for the side to move in `fen`. */
export function localOutcome(fen: string): GameOutcome {
  const { board, side } = parseFen(fen);
  const legal = localLegalMoves(fen);
  const check = boardInCheck(board, side);
  if (legal.length === 0) {
    if (check) {
      return {
        kind: "checkmate",
        winner: side === "red" ? "black" : "red",
      };
    }
    return { kind: "stalemate" };
  }
  return { kind: "ongoing", check };
}

function isLegalAfter(
  board: BoardGrid,
  side: Side,
  uci: string,
): boolean {
  const next = applyUnchecked(board, uci);
  if (!next) return false;
  return !kingsFacing(next) && !boardInCheck(next, side);
}

/** All legal UCI moves for the side to move. */
export function localLegalMoves(fen: string): string[] {
  const { board, side } = parseFen(fen);
  const moves: string[] = [];
  for (let rank = 0; rank < RANKS; rank++) {
    for (let file = 0; file < FILES; file++) {
      const p = board[rank][file];
      if (!p || pieceSide(p) !== side) continue;
      const pseudo: string[] = [];
      genPieceMoves(board, { file, rank }, p, pseudo);
      for (const m of pseudo) {
        if (isLegalAfter(board, side, m)) moves.push(m);
      }
    }
  }
  return moves;
}

/** Apply a legal move; returns new FEN or null if illegal. */
export function localApplyMove(fen: string, uci: string): string | null {
  const { board, side } = parseFen(fen);
  const legal = localLegalMoves(fen);
  if (!legal.includes(uci)) return null;
  const next = applyUnchecked(board, uci);
  if (!next) return null;
  const nextSide: Side = side === "red" ? "black" : "red";
  return boardToFen(next, nextSide);
}

/** Validate a free-placement setup position before leaving 摆子 mode. */
export function validateSetupPosition(
  fen: string,
): { ok: true } | { ok: false; reason: string } {
  let board: BoardGrid;
  try {
    board = parseFen(fen).board;
  } catch {
    return { ok: false, reason: "局面无效" };
  }
  let redKings = 0;
  let blackKings = 0;
  for (let rank = 0; rank < RANKS; rank++) {
    for (let file = 0; file < FILES; file++) {
      const p = board[rank][file];
      if (!p) continue;
      if (p === "K") redKings += 1;
      if (p === "k") blackKings += 1;
      const place = setupPlacementCheck(p, { file, rank });
      if (!place.ok) return place;
    }
  }
  if (redKings !== 1) return { ok: false, reason: "须恰好一枚红帅" };
  if (blackKings !== 1) return { ok: false, reason: "须恰好一枚黑将" };
  if (kingsFacing(board)) return { ok: false, reason: "将帅照面，请隔子或错开" };
  return { ok: true };
}

/** Replay the first `ply` moves from startFen. */
export function localReplay(
  startFen: string,
  moves: string[],
  ply: number,
): string | null {
  let fen = startFen;
  const n = Math.max(0, Math.min(ply, moves.length));
  for (let i = 0; i < n; i++) {
    const next = localApplyMove(fen, moves[i]!);
    if (!next) return null;
    fen = next;
  }
  return fen;
}
