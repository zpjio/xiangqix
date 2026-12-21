import { gamesSaveTextFile, isTauriRuntime } from '../engineBridge';
import {
  BLACK_ROAD_NUMERALS,
  INITIAL_FEN,
  MATERIAL_QUOTA_WEIGHTS,
  PIECE_LABELS,
  RED_ROAD_NUMERALS,
} from '../constants/xiangqiConstants';
import {
  Camp,
  CompactLibraryMove,
  DrawRuleStatus,
  GameTerminalState,
  HandicapType,
  MaterialAdvantagePiece,
  MoveNag,
  MoveQuality,
  MoveRecord,
  Piece,
  PieceType,
  Position,
  SetupValidationResult,
} from '../types/xiangqi';
import {
  isXqWasmReady,
  wasmAdjudicateHistory,
  wasmFormatWxf,
  wasmHasInsufficientMaterial,
  wasmParseWxf,
  wasmValidateSetup,
} from '../wasm/xqCoreWasm';
import {
  playCheckChimeSound,
  playCheckmateGongSound,
  playInvalidWarningSound,
  playWoodClackSound,
} from './soundEffects';

export {
  BLACK_ROAD_NUMERALS,
  INITIAL_FEN,
  PIECE_LABELS,
  playCheckChimeSound,
  playCheckmateGongSound,
  playInvalidWarningSound,
  playWoodClackSound,
  RED_ROAD_NUMERALS,
};
export type { SetupValidationResult };

export function createInitialPieces(
  handicap: HandicapType = 'even',
  concededBy: Camp = 'black'
): Piece[] {
  const full: Piece[] = [
    // Black camp (top, rows 0-4)
    { id: 'b-chariot-1', type: 'chariot', camp: 'black', row: 0, col: 0 },
    { id: 'b-horse-1', type: 'horse', camp: 'black', row: 0, col: 1 },
    { id: 'b-elephant-1', type: 'elephant', camp: 'black', row: 0, col: 2 },
    { id: 'b-advisor-1', type: 'advisor', camp: 'black', row: 0, col: 3 },
    { id: 'b-general', type: 'general', camp: 'black', row: 0, col: 4 },
    { id: 'b-advisor-2', type: 'advisor', camp: 'black', row: 0, col: 5 },
    { id: 'b-elephant-2', type: 'elephant', camp: 'black', row: 0, col: 6 },
    { id: 'b-horse-2', type: 'horse', camp: 'black', row: 0, col: 7 },
    { id: 'b-chariot-2', type: 'chariot', camp: 'black', row: 0, col: 8 },
    { id: 'b-cannon-1', type: 'cannon', camp: 'black', row: 2, col: 1 },
    { id: 'b-cannon-2', type: 'cannon', camp: 'black', row: 2, col: 7 },
    { id: 'b-soldier-1', type: 'soldier', camp: 'black', row: 3, col: 0 },
    { id: 'b-soldier-2', type: 'soldier', camp: 'black', row: 3, col: 2 },
    { id: 'b-soldier-3', type: 'soldier', camp: 'black', row: 3, col: 4 },
    { id: 'b-soldier-4', type: 'soldier', camp: 'black', row: 3, col: 6 },
    { id: 'b-soldier-5', type: 'soldier', camp: 'black', row: 3, col: 8 },
    // Red camp (bottom, rows 5-9)
    { id: 'r-soldier-1', type: 'soldier', camp: 'red', row: 6, col: 0 },
    { id: 'r-soldier-2', type: 'soldier', camp: 'red', row: 6, col: 2 },
    { id: 'r-soldier-3', type: 'soldier', camp: 'red', row: 6, col: 4 },
    { id: 'r-soldier-4', type: 'soldier', camp: 'red', row: 6, col: 6 },
    { id: 'r-soldier-5', type: 'soldier', camp: 'red', row: 6, col: 8 },
    { id: 'r-cannon-1', type: 'cannon', camp: 'red', row: 7, col: 1 },
    { id: 'r-cannon-2', type: 'cannon', camp: 'red', row: 7, col: 7 },
    { id: 'r-chariot-1', type: 'chariot', camp: 'red', row: 9, col: 0 },
    { id: 'r-horse-1', type: 'horse', camp: 'red', row: 9, col: 1 },
    { id: 'r-elephant-1', type: 'elephant', camp: 'red', row: 9, col: 2 },
    { id: 'r-advisor-1', type: 'advisor', camp: 'red', row: 9, col: 3 },
    { id: 'r-general', type: 'general', camp: 'red', row: 9, col: 4 },
    { id: 'r-advisor-2', type: 'advisor', camp: 'red', row: 9, col: 5 },
    { id: 'r-elephant-2', type: 'elephant', camp: 'red', row: 9, col: 6 },
    { id: 'r-horse-2', type: 'horse', camp: 'red', row: 9, col: 7 },
    { id: 'r-chariot-2', type: 'chariot', camp: 'red', row: 9, col: 8 },
  ];

  const prefix = concededBy === 'red' ? 'r' : 'b';
  if (handicap === 'left-horse') {
    return full.filter((p) => p.id !== `${prefix}-horse-1`);
  }
  if (handicap === 'two-horses') {
    return full.filter((p) => p.id !== `${prefix}-horse-1` && p.id !== `${prefix}-horse-2`);
  }
  return full;
}

export function createKingsOnlyPieces(): Piece[] {
  return [
    { id: 'b-general', type: 'general', camp: 'black', row: 0, col: 4 },
    { id: 'r-general', type: 'general', camp: 'red', row: 9, col: 4 },
  ];
}

export function buildBoardGrid(pieces: Piece[]): (Piece | null)[] {
  const grid: (Piece | null)[] = new Array(90).fill(null);
  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    if (p.row >= 0 && p.row <= 9 && p.col >= 0 && p.col <= 8) {
      grid[p.row * 9 + p.col] = p;
    }
  }
  return grid;
}

export function getPieceAtGrid(
  grid: (Piece | null)[],
  row: number,
  col: number
): Piece | null {
  if (row < 0 || row > 9 || col < 0 || col > 8) return null;
  return grid[row * 9 + col];
}

export function getPieceAt(pieces: Piece[], row: number, col: number): Piece | undefined {
  return pieces.find((p) => p.row === row && p.col === col);
}

// 计算红黑双方子力净分差与净多子力构成（单次遍历 O(32) 统计）
export function calculateMaterialAndCaptures(pieces: Piece[]): {
  redCapturedBlack: PieceType[];
  blackCapturedRed: PieceType[];
  redAdvantagePieces: MaterialAdvantagePiece[];
  blackAdvantagePieces: MaterialAdvantagePiece[];
  netAdvantageRed: number;
  advantageSummary: string;
} {
  const redCounts: Record<PieceType, number> = {
    general: 0,
    advisor: 0,
    elephant: 0,
    horse: 0,
    chariot: 0,
    cannon: 0,
    soldier: 0,
  };
  const blackCounts: Record<PieceType, number> = {
    general: 0,
    advisor: 0,
    elephant: 0,
    horse: 0,
    chariot: 0,
    cannon: 0,
    soldier: 0,
  };

  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    if (p.camp === 'red') redCounts[p.type]++;
    else blackCounts[p.type]++;
  }

  const redCapturedBlack: PieceType[] = [];
  const blackCapturedRed: PieceType[] = [];
  const redAdvantagePieces: MaterialAdvantagePiece[] = [];
  const blackAdvantagePieces: MaterialAdvantagePiece[] = [];
  let redTotal = 0;
  let blackTotal = 0;

  for (const item of MATERIAL_QUOTA_WEIGHTS) {
    const redAlive = redCounts[item.type];
    const blackAlive = blackCounts[item.type];

    redTotal += redAlive * item.weight;
    blackTotal += blackAlive * item.weight;

    if (redAlive > blackAlive) {
      redAdvantagePieces.push({ type: item.type, count: redAlive - blackAlive });
    } else if (blackAlive > redAlive) {
      blackAdvantagePieces.push({ type: item.type, count: blackAlive - redAlive });
    }

    const missingBlack = Math.max(0, item.count - blackAlive);
    for (let i = 0; i < missingBlack; i++) {
      redCapturedBlack.push(item.type);
    }

    const missingRed = Math.max(0, item.count - redAlive);
    for (let i = 0; i < missingRed; i++) {
      blackCapturedRed.push(item.type);
    }
  }

  const netAdvantageRed = Number((redTotal - blackTotal).toFixed(1));
  let advantageSummary = '子力均势';
  if (netAdvantageRed > 0.5) {
    advantageSummary = `红方子力 +${netAdvantageRed}`;
  } else if (netAdvantageRed < -0.5) {
    advantageSummary = `黑方子力 +${Math.abs(netAdvantageRed)}`;
  }

  return {
    redCapturedBlack,
    blackCapturedRed,
    redAdvantagePieces,
    blackAdvantagePieces,
    netAdvantageRed,
    advantageSummary,
  };
}

export type MaterialStats = ReturnType<typeof calculateMaterialAndCaptures>;

function isInsidePalace(camp: Camp, row: number, col: number): boolean {
  if (col < 3 || col > 5) return false;
  if (camp === 'black') return row >= 0 && row <= 2;
  return row >= 7 && row <= 9;
}

export function getLegalMovesForPiece(
  piece: Piece,
  pieces: Piece[],
  prebuiltGrid?: (Piece | null)[]
): Position[] {
  const grid = prebuiltGrid || buildBoardGrid(pieces);
  const moves: Position[] = [];
  const { row, col, camp, type } = piece;

  const tryAdd = (r: number, c: number) => {
    if (r < 0 || r > 9 || c < 0 || c > 8) return;
    const target = grid[r * 9 + c];
    if (!target || target.camp !== camp) {
      moves.push({ row: r, col: c });
    }
  };

  switch (type) {
    case 'general': {
      const dirs = [
        [-1, 0],
        [1, 0],
        [0, -1],
        [0, 1],
      ];
      for (const [dr, dc] of dirs) {
        const nr = row + dr;
        const nc = col + dc;
        if (isInsidePalace(camp, nr, nc)) {
          tryAdd(nr, nc);
        }
      }
      // 飞将照面判定：沿同列向敌方宫城方向扫描首个棋子，无需遍历 pieces
      const flyDir = camp === 'red' ? -1 : 1;
      for (let nr = row + flyDir; nr >= 0 && nr <= 9; nr += flyDir) {
        const hit = grid[nr * 9 + col];
        if (hit) {
          if (hit.camp !== camp && hit.type === 'general') {
            moves.push({ row: nr, col });
          }
          break;
        }
      }
      break;
    }
    case 'advisor': {
      const dirs = [
        [-1, -1],
        [-1, 1],
        [1, -1],
        [1, 1],
      ];
      for (const [dr, dc] of dirs) {
        const nr = row + dr;
        const nc = col + dc;
        if (isInsidePalace(camp, nr, nc)) {
          tryAdd(nr, nc);
        }
      }
      break;
    }
    case 'elephant': {
      const dirs = [
        [-2, -2],
        [-2, 2],
        [2, -2],
        [2, 2],
      ];
      for (const [dr, dc] of dirs) {
        const nr = row + dr;
        const nc = col + dc;
        if (camp === 'black' && nr > 4) continue;
        if (camp === 'red' && nr < 5) continue;
        const eyeR = row + dr / 2;
        const eyeC = col + dc / 2;
        if (!grid[eyeR * 9 + eyeC]) {
          tryAdd(nr, nc);
        }
      }
      break;
    }
    case 'horse': {
      const jumps = [
        { dr: -2, dc: -1, legR: -1, legC: 0 },
        { dr: -2, dc: 1, legR: -1, legC: 0 },
        { dr: 2, dc: -1, legR: 1, legC: 0 },
        { dr: 2, dc: 1, legR: 1, legC: 0 },
        { dr: -1, dc: -2, legR: 0, legC: -1 },
        { dr: 1, dc: -2, legR: 0, legC: -1 },
        { dr: -1, dc: 2, legR: 0, legC: 1 },
        { dr: 1, dc: 2, legR: 0, legC: 1 },
      ];
      for (const j of jumps) {
        const lr = row + j.legR;
        const lc = col + j.legC;
        if (lr >= 0 && lr <= 9 && lc >= 0 && lc <= 8 && !grid[lr * 9 + lc]) {
          tryAdd(row + j.dr, col + j.dc);
        }
      }
      break;
    }
    case 'chariot': {
      const dirs = [
        [-1, 0],
        [1, 0],
        [0, -1],
        [0, 1],
      ];
      for (const [dr, dc] of dirs) {
        let nr = row + dr;
        let nc = col + dc;
        while (nr >= 0 && nr <= 9 && nc >= 0 && nc <= 8) {
          const target = grid[nr * 9 + nc];
          if (!target) {
            moves.push({ row: nr, col: nc });
          } else {
            if (target.camp !== camp) {
              moves.push({ row: nr, col: nc });
            }
            break;
          }
          nr += dr;
          nc += dc;
        }
      }
      break;
    }
    case 'cannon': {
      const dirs = [
        [-1, 0],
        [1, 0],
        [0, -1],
        [0, 1],
      ];
      for (const [dr, dc] of dirs) {
        let nr = row + dr;
        let nc = col + dc;
        let jumped = false;
        while (nr >= 0 && nr <= 9 && nc >= 0 && nc <= 8) {
          const target = grid[nr * 9 + nc];
          if (!jumped) {
            if (!target) {
              moves.push({ row: nr, col: nc });
            } else {
              jumped = true;
            }
          } else {
            if (target) {
              if (target.camp !== camp) {
                moves.push({ row: nr, col: nc });
              }
              break;
            }
          }
          nr += dr;
          nc += dc;
        }
      }
      break;
    }
    case 'soldier': {
      const forward = camp === 'red' ? -1 : 1;
      tryAdd(row + forward, col);
      const crossedRiver = camp === 'red' ? row <= 4 : row >= 5;
      if (crossedRiver) {
        tryAdd(row, col - 1);
        tryAdd(row, col + 1);
      }
      break;
    }
  }

  return moves;
}

const ORTHO_DIRS: readonly [number, number][] = [
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
];

const HORSE_CHECK_OFFSETS: readonly { hr: number; hc: number; legR: number; legC: number }[] = [
  { hr: -2, hc: -1, legR: -1, legC: -1 },
  { hr: -2, hc: 1, legR: -1, legC: 1 },
  { hr: 2, hc: -1, legR: 1, legC: -1 },
  { hr: 2, hc: 1, legR: 1, legC: 1 },
  { hr: -1, hc: -2, legR: -1, legC: -1 },
  { hr: 1, hc: -2, legR: 1, legC: -1 },
  { hr: -1, hc: 2, legR: -1, legC: 1 },
  { hr: 1, hc: 2, legR: 1, legC: 1 },
];

// 核心原位网格将军检测：给定 90 格网格与将/帅坐标 (gr, gc)，零内存分配完成常数级 O(1) 向心反查
function isGeneralInCheckOnGrid(
  grid: (Piece | null)[],
  camp: Camp,
  gr: number,
  gc: number
): boolean {
  const enemyCamp: Camp = camp === 'red' ? 'black' : 'red';

  // 1. 车、炮与将帅照面（四向正交射线）
  for (let d = 0; d < 4; d++) {
    const [dr, dc] = ORTHO_DIRS[d];
    let nr = gr + dr;
    let nc = gc + dc;
    let screenFound = false;
    while (nr >= 0 && nr <= 9 && nc >= 0 && nc <= 8) {
      const p = grid[nr * 9 + nc];
      if (p) {
        if (!screenFound) {
          if (p.camp === enemyCamp && (p.type === 'chariot' || p.type === 'general')) {
            return true;
          }
          screenFound = true;
        } else {
          if (p.camp === enemyCamp && p.type === 'cannon') {
            return true;
          }
          break;
        }
      }
      nr += dr;
      nc += dc;
    }
  }

  // 2. 敌方马位反查（含蹩马腿检验）
  for (let i = 0; i < 8; i++) {
    const hc = HORSE_CHECK_OFFSETS[i];
    const r = gr + hc.hr;
    const c = gc + hc.hc;
    if (r < 0 || r > 9 || c < 0 || c > 8) continue;
    const p = grid[r * 9 + c];
    if (p && p.camp === enemyCamp && p.type === 'horse') {
      const lr = gr + hc.legR;
      const lc = gc + hc.legC;
      if (lr >= 0 && lr <= 9 && lc >= 0 && lc <= 8 && !grid[lr * 9 + lc]) {
        return true;
      }
    }
  }

  // 3. 敌方兵/卒反查（前方与左右临位）
  const soldierFromRow = camp === 'red' ? gr - 1 : gr + 1;
  if (soldierFromRow >= 0 && soldierFromRow <= 9) {
    const frontP = grid[soldierFromRow * 9 + gc];
    if (frontP && frontP.camp === enemyCamp && frontP.type === 'soldier') return true;
  }
  if (gc - 1 >= 0) {
    const leftP = grid[gr * 9 + (gc - 1)];
    if (leftP && leftP.camp === enemyCamp && leftP.type === 'soldier') return true;
  }
  if (gc + 1 <= 8) {
    const rightP = grid[gr * 9 + (gc + 1)];
    if (rightP && rightP.camp === enemyCamp && rightP.type === 'soldier') return true;
  }

  return false;
}

// 向心射线将军检测：从将/帅位置向四向、马位与兵卒位反查，复杂度降为常数级 O(1)
export function isCampInCheck(
  pieces: Piece[],
  camp: Camp,
  prebuiltGrid?: (Piece | null)[]
): Position | null {
  const general = pieces.find((p) => p.type === 'general' && p.camp === camp);
  if (!general) return null;
  const grid = prebuiltGrid || buildBoardGrid(pieces);
  return isGeneralInCheckOnGrid(grid, camp, general.row, general.col)
    ? { row: general.row, col: general.col }
    : null;
}

// 过滤送将、将帅照面及未应将着法：采用原位 90 格网格试走与回溯，消除候选走法枚举中的数组克隆与重复建网
export function getSafeLegalMovesForPiece(
  piece: Piece,
  pieces: Piece[],
  prebuiltGrid?: (Piece | null)[]
): Position[] {
  const grid = prebuiltGrid || buildBoardGrid(pieces);
  const candidates = getLegalMovesForPiece(piece, pieces, grid);
  if (candidates.length === 0) return [];

  const myGeneral =
    piece.type === 'general'
      ? piece
      : pieces.find((p) => p.type === 'general' && p.camp === piece.camp);
  if (!myGeneral) return candidates;

  const safeMoves: Position[] = [];
  const fromIdx = piece.row * 9 + piece.col;
  const isMovingGeneral = piece.type === 'general';

  for (let i = 0; i < candidates.length; i++) {
    const to = candidates[i];
    const toIdx = to.row * 9 + to.col;
    const displaced = grid[toIdx];

    // 原位试走
    grid[fromIdx] = null;
    grid[toIdx] = piece;

    const gr = isMovingGeneral ? to.row : myGeneral.row;
    const gc = isMovingGeneral ? to.col : myGeneral.col;
    const stillInCheck = isGeneralInCheckOnGrid(grid, piece.camp, gr, gc);

    // 立即原位回溯恢复
    grid[fromIdx] = piece;
    grid[toIdx] = displaced;

    if (!stillInCheck) {
      safeMoves.push(to);
    }
  }
  return safeMoves;
}

// 精准提取所有正在照将（将军）的敌方棋子坐标，支持双将多线攻击雷达
export function getCheckingAttackers(
  pieces: Piece[],
  targetCamp: Camp,
  prebuiltGrid?: (Piece | null)[]
): { from: Position; to: Position }[] {
  const general = pieces.find((p) => p.type === 'general' && p.camp === targetCamp);
  if (!general) return [];
  const grid = prebuiltGrid || buildBoardGrid(pieces);
  const enemyCamp: Camp = targetCamp === 'red' ? 'black' : 'red';
  const attackers: { from: Position; to: Position }[] = [];
  const gr = general.row;
  const gc = general.col;

  // 1. 车、炮与将帅照面
  for (let d = 0; d < 4; d++) {
    const [dr, dc] = ORTHO_DIRS[d];
    let nr = gr + dr;
    let nc = gc + dc;
    let screenFound = false;
    while (nr >= 0 && nr <= 9 && nc >= 0 && nc <= 8) {
      const p = grid[nr * 9 + nc];
      if (p) {
        if (!screenFound) {
          if (p.camp === enemyCamp && (p.type === 'chariot' || p.type === 'general')) {
            attackers.push({ from: { row: p.row, col: p.col }, to: { row: gr, col: gc } });
          }
          screenFound = true;
        } else {
          if (p.camp === enemyCamp && p.type === 'cannon') {
            attackers.push({ from: { row: p.row, col: p.col }, to: { row: gr, col: gc } });
          }
          break;
        }
      }
      nr += dr;
      nc += dc;
    }
  }

  // 2. 敌方马照将
  for (let i = 0; i < 8; i++) {
    const hc = HORSE_CHECK_OFFSETS[i];
    const r = gr + hc.hr;
    const c = gc + hc.hc;
    if (r < 0 || r > 9 || c < 0 || c > 8) continue;
    const p = grid[r * 9 + c];
    if (p && p.camp === enemyCamp && p.type === 'horse') {
      const lr = gr + hc.legR;
      const lc = gc + hc.legC;
      if (lr >= 0 && lr <= 9 && lc >= 0 && lc <= 8 && !grid[lr * 9 + lc]) {
        attackers.push({ from: { row: p.row, col: p.col }, to: { row: gr, col: gc } });
      }
    }
  }

  // 3. 敌方兵/卒照将
  const soldierFromRow = targetCamp === 'red' ? gr - 1 : gr + 1;
  const soldierSpots: [number, number][] = [
    [soldierFromRow, gc],
    [gr, gc - 1],
    [gr, gc + 1],
  ];
  for (const [sr, sc] of soldierSpots) {
    if (sr < 0 || sr > 9 || sc < 0 || sc > 8) continue;
    const p = grid[sr * 9 + sc];
    if (p && p.camp === enemyCamp && p.type === 'soldier') {
      attackers.push({ from: { row: p.row, col: p.col }, to: { row: gr, col: gc } });
    }
  }

  return attackers;
}

// 校验指定行棋方是否仍存在至少一步不致己方被将的合法着法（找到第一步安全着法即刻短路返回）
export function hasAnyLegalMoves(
  pieces: Piece[],
  camp: Camp,
  prebuiltGrid?: (Piece | null)[]
): boolean {
  const grid = prebuiltGrid || buildBoardGrid(pieces);
  const myGeneral = pieces.find((p) => p.type === 'general' && p.camp === camp);
  if (!myGeneral) return false;

  for (let i = 0; i < pieces.length; i++) {
    const p = pieces[i];
    if (p.camp !== camp) continue;
    const candidates = getLegalMovesForPiece(p, pieces, grid);
    if (candidates.length === 0) continue;

    const fromIdx = p.row * 9 + p.col;
    const isMovingGeneral = p.type === 'general';
    for (let j = 0; j < candidates.length; j++) {
      const to = candidates[j];
      const toIdx = to.row * 9 + to.col;
      const displaced = grid[toIdx];

      grid[fromIdx] = null;
      grid[toIdx] = p;
      const gr = isMovingGeneral ? to.row : myGeneral.row;
      const gc = isMovingGeneral ? to.col : myGeneral.col;
      const stillInCheck = isGeneralInCheckOnGrid(grid, camp, gr, gc);
      grid[fromIdx] = p;
      grid[toIdx] = displaced;

      if (!stillInCheck) {
        return true;
      }
    }
  }
  return false;
}

function posToUciLocal(pos: Position): string {
  return `${String.fromCharCode(97 + pos.col)}${9 - pos.row}`;
}

function uciToPosLocal(sq: string): Position | null {
  if (sq.length < 2) return null;
  const col = sq.charCodeAt(0) - 97;
  const rank = Number.parseInt(sq.slice(1), 10);
  if (col < 0 || col > 8 || Number.isNaN(rank) || rank < 0 || rank > 9) return null;
  return { row: 9 - rank, col };
}

// 标准现代简体象棋记谱法（如：炮二平五、马8进7、前车进一）
export function formatChineseMoveNotation(
  piece: Piece,
  from: Position,
  to: Position,
  boardPieces?: Piece[],
): string {
  if (boardPieces && isXqWasmReady()) {
    const wxf = wasmFormatWxf(
      piecesToFen(boardPieces, piece.camp),
      `${posToUciLocal(from)}${posToUciLocal(to)}`,
    );
    if (wxf) return wxf;
  }
  const isRed = piece.camp === 'red';
  const char = PIECE_LABELS[piece.camp][piece.type].simplified;
  const fromRoad = isRed ? RED_ROAD_NUMERALS[from.col] : String(from.col + 1);
  const toRoad = isRed ? RED_ROAD_NUMERALS[to.col] : String(to.col + 1);

  let head = `${char}${fromRoad}`;
  if (
    boardPieces &&
    piece.type !== 'general' &&
    piece.type !== 'advisor' &&
    piece.type !== 'elephant'
  ) {
    const sameCol = boardPieces.filter(
      (p) => p.camp === piece.camp && p.type === piece.type && p.col === from.col,
    );
    if (sameCol.length >= 2) {
      sameCol.sort((a, b) => (isRed ? a.row - b.row : b.row - a.row));
      const idx = sameCol.findIndex((p) => p.row === from.row && p.col === from.col);
      if (idx >= 0) {
        let prefix = '';
        if (sameCol.length === 2) {
          prefix = idx === 0 ? '前' : '后';
        } else if (sameCol.length === 3) {
          prefix = idx === 0 ? '前' : idx === 1 ? '中' : '后';
        } else {
          prefix =
            idx === 0
              ? '前'
              : idx === sameCol.length - 1
              ? '后'
              : ['一', '二', '三', '四', '五'][idx] || String(idx + 1);
        }
        head = `${prefix}${char}`;
      }
    }
  }

  if (from.row === to.row) {
    return `${head}平${toRoad}`;
  }

  const isForward = isRed ? to.row < from.row : to.row > from.row;
  const action = isForward ? '进' : '退';

  if (piece.type === 'horse' || piece.type === 'elephant' || piece.type === 'advisor') {
    return `${head}${action}${toRoad}`;
  }

  const stepDiff = Math.abs(to.row - from.row);
  const stepStr = isRed
    ? ['一', '二', '三', '四', '五', '六', '七', '八', '九'][stepDiff - 1] || String(stepDiff)
    : String(stepDiff);
  return `${head}${action}${stepStr}`;
}

export function evaluateBoardScore(pieces: Piece[]): number {
  const weights: Record<PieceType, number> = {
    general: 100,
    chariot: 9.2,
    cannon: 4.6,
    horse: 4.2,
    elephant: 2.0,
    advisor: 2.0,
    soldier: 1.2,
  };
  let score = 0.25;
  for (const p of pieces) {
    let val = weights[p.type];
    if (p.type === 'soldier') {
      const crossed = p.camp === 'red' ? p.row <= 4 : p.row >= 5;
      if (crossed) val += 1.1;
    }
    score += p.camp === 'red' ? val : -val;
  }
  return Number(score.toFixed(2));
}

export type FenClock = {
  halfmove?: number;
  fullmove?: number;
};

/** Capture-based FEN clocks from a linear move list (matches xq_rules apply_unchecked). */
export function fenClocksFromLinearMoves(
  moves: Array<{ captured?: unknown }>,
  ply: number,
  baseTurn: Camp = 'red',
): { halfmove: number; fullmove: number } {
  const clamped = Math.max(0, Math.min(moves.length, ply));
  let halfmove = 0;
  for (let i = clamped - 1; i >= 0; i--) {
    if (moves[i]?.captured) break;
    halfmove += 1;
  }
  const blackMovesCompleted =
    baseTurn === 'black' ? Math.ceil(clamped / 2) : Math.floor(clamped / 2);
  return { halfmove, fullmove: 1 + blackMovesCompleted };
}

export function piecesToFen(pieces: Piece[], turn: Camp = 'red', clock?: FenClock): string {
  const charMap: Record<Camp, Record<PieceType, string>> = {
    red: {
      general: 'K',
      advisor: 'A',
      elephant: 'B',
      horse: 'N',
      chariot: 'R',
      cannon: 'C',
      soldier: 'P',
    },
    black: {
      general: 'k',
      advisor: 'a',
      elephant: 'b',
      horse: 'n',
      chariot: 'r',
      cannon: 'c',
      soldier: 'p',
    },
  };

  const grid = buildBoardGrid(pieces);
  const rows: string[] = [];
  for (let r = 0; r < 10; r++) {
    let empty = 0;
    let rowStr = '';
    for (let c = 0; c < 9; c++) {
      const p = grid[r * 9 + c];
      if (!p) {
        empty++;
      } else {
        if (empty > 0) {
          rowStr += String(empty);
          empty = 0;
        }
        rowStr += charMap[p.camp][p.type];
      }
    }
    if (empty > 0) rowStr += String(empty);
    rows.push(rowStr);
  }
  const halfmove = Math.max(0, Math.floor(clock?.halfmove ?? 0));
  const fullmove = Math.max(1, Math.floor(clock?.fullmove ?? 1));
  return `${rows.join('/')} ${turn === 'red' ? 'w' : 'b'} - - ${halfmove} ${fullmove}`;
}

const positionSigWeakCache = new WeakMap<Piece[], { red?: string; black?: string }>();

export function getPositionKeyFromPieces(pieces: Piece[], turn: Camp = 'red'): string {
  const cached = positionSigWeakCache.get(pieces);
  if (cached && cached[turn] !== undefined) {
    return cached[turn]!;
  }
  const fullFen = piecesToFen(pieces, turn);
  const parts = fullFen.split(' ');
  const key = `${parts[0]} ${parts[1] || 'w'}`;
  const entry = cached || {};
  entry[turn] = key;
  positionSigWeakCache.set(pieces, entry);
  return key;
}

export function hasInsufficientAttackingMaterial(pieces: Piece[]): boolean {
  if (isXqWasmReady()) {
    const res = wasmHasInsufficientMaterial(piecesToFen(pieces, 'red'));
    if (res !== null) return res;
  }
  for (let i = 0; i < pieces.length; i++) {
    const t = pieces[i].type;
    if (t === 'chariot' || t === 'horse' || t === 'cannon' || t === 'soldier') {
      return false;
    }
  }
  return pieces.length >= 2;
}

export function isSetupPiecePlacementAllowed(
  camp: Camp,
  type: PieceType,
  row: number,
  col: number
): { allowed: boolean; reason?: string } {
  if (row < 0 || row > 9 || col < 0 || col > 8) {
    return { allowed: false, reason: '落点超出棋盘范围' };
  }

  if (type === 'general') {
    if (!isInsidePalace(camp, row, col)) {
      return {
        allowed: false,
        reason: `${camp === 'red' ? '红帅' : '黑将'}只能置于本方九宫格内`,
      };
    }
    return { allowed: true };
  }

  if (type === 'advisor') {
    const centerRow = camp === 'black' ? 1 : 8;
    if (
      !isInsidePalace(camp, row, col) ||
      Math.abs(row - centerRow) !== Math.abs(col - 4)
    ) {
      return {
        allowed: false,
        reason: `${camp === 'red' ? '红仕' : '黑士'}只能置于本方九宫五个斜线眼位`,
      };
    }
    return { allowed: true };
  }

  if (type === 'elephant') {
    const validElephant =
      camp === 'black'
        ? (row === 0 && (col === 2 || col === 6)) ||
          (row === 2 && (col === 0 || col === 4 || col === 8)) ||
          (row === 4 && (col === 2 || col === 6))
        : (row === 9 && (col === 2 || col === 6)) ||
          (row === 7 && (col === 0 || col === 4 || col === 8)) ||
          (row === 5 && (col === 2 || col === 6));
    if (!validElephant) {
      return {
        allowed: false,
        reason: `${camp === 'red' ? '红相' : '黑象'}不可过河，且须置于本方七处传统象位`,
      };
    }
    return { allowed: true };
  }

  if (type === 'soldier') {
    if (camp === 'black') {
      if (row <= 2) {
        return { allowed: false, reason: '黑卒不可倒退置于黑方底线三行（0~2行）' };
      }
      if ((row === 3 || row === 4) && col % 2 !== 0) {
        return { allowed: false, reason: '未过河黑卒只能置于 1/3/5/7/9 路纵线' };
      }
    } else {
      if (row >= 7) {
        return { allowed: false, reason: '红兵不可倒退置于红方底线三行（7~9行）' };
      }
      if ((row === 5 || row === 6) && col % 2 !== 0) {
        return { allowed: false, reason: '未过河红兵只能置于 九/七/五/三/一 路纵线' };
      }
    }
    return { allowed: true };
  }

  return { allowed: true };
}

export function validateSetupPosition(
  pieces: Piece[],
  setupTurn: Camp
): SetupValidationResult {
  if (isXqWasmReady()) {
    const res = wasmValidateSetup(piecesToFen(pieces, setupTurn));
    if (res) {
      return {
        isValid: res.valid,
        reason: res.reason ?? null,
        hasBothGenerals: res.hasBothGenerals,
        generalsFacing: res.generalsFacing,
        inactiveCampInCheck: res.inactiveCampInCheck ?? null,
      };
    }
  }
  const redGen = pieces.find((p) => p.camp === 'red' && p.type === 'general');
  const blackGen = pieces.find((p) => p.camp === 'black' && p.type === 'general');
  const hasBothGenerals = Boolean(redGen && blackGen);

  if (!hasBothGenerals || !redGen || !blackGen) {
    return {
      isValid: false,
      reason: '请确保红帅与黑将均已在盘面上',
      hasBothGenerals: false,
      generalsFacing: false,
      inactiveCampInCheck: null,
    };
  }

  const grid = buildBoardGrid(pieces);

  let generalsFacing = false;
  if (redGen.col === blackGen.col) {
    let blocked = false;
    const minRow = Math.min(blackGen.row, redGen.row);
    const maxRow = Math.max(blackGen.row, redGen.row);
    for (let r = minRow + 1; r < maxRow; r++) {
      if (grid[r * 9 + redGen.col]) {
        blocked = true;
        break;
      }
    }
    if (!blocked) {
      generalsFacing = true;
    }
  }

  if (generalsFacing) {
    return {
      isValid: false,
      reason: '红帅与黑将不可无阻隔直接照面',
      hasBothGenerals: true,
      generalsFacing: true,
      inactiveCampInCheck: null,
    };
  }

  const inactiveCamp: Camp = setupTurn === 'red' ? 'black' : 'red';
  const inactiveInCheck = isCampInCheck(pieces, inactiveCamp, grid);
  if (inactiveInCheck) {
    return {
      isValid: false,
      reason: `${inactiveCamp === 'black' ? '黑方' : '红方'}未行棋却已处于被将军状态，请调整棋位或切换先行方`,
      hasBothGenerals: true,
      generalsFacing: false,
      inactiveCampInCheck: inactiveCamp,
    };
  }

  return {
    isValid: true,
    reason: null,
    hasBothGenerals: true,
    generalsFacing: false,
    inactiveCampInCheck: null,
  };
}

export function computeDrawRuleStatus(
  basePieces: Piece[],
  baseTurn: Camp,
  moves: MoveRecord[],
  currentPly: number
): DrawRuleStatus {
  const clampedPly = Math.max(0, Math.min(moves.length, currentPly));
  if (isXqWasmReady()) {
    const uciMoves = moves
      .slice(0, clampedPly)
      .map((m) => `${posToUciLocal(m.from)}${posToUciLocal(m.to)}`);
    const res = wasmAdjudicateHistory(piecesToFen(basePieces, baseTurn), uciMoves);
    if (res) {
      return {
        halfmoveNoCapture: res.naturalHalfmoves,
        noCaptureRounds: Math.floor(res.naturalHalfmoves / 2),
        repetitionCount: res.repetitionCount,
        canClaim60MoveDraw: res.isDrawBy60Moves,
        canClaimRepetitionDraw: res.isThreefoldRepetition,
        perpetualCheckCamp: res.perpetualCheckViolator ?? null,
        canClaimInsufficientDraw: res.insufficientMaterial,
      };
    }
  }
  const currentPieces =
    clampedPly === 0 ? basePieces : moves[clampedPly - 1]?.piecesSnapshot || basePieces;
  const canClaimInsufficientDraw = hasInsufficientAttackingMaterial(currentPieces);

  // 计算连续无吃子半步数（按中规/亚规自然限着扣除将军着数）
  const checkDeliveries: boolean[] = new Array(clampedPly).fill(false);
  for (let i = 0; i < clampedPly; i++) {
    const m = moves[i];
    const nextTurn: Camp = m.piece.camp === 'red' ? 'black' : 'red';
    checkDeliveries[i] =
      typeof m.inCheck === 'boolean'
        ? m.inCheck
        : isCampInCheck(m.piecesSnapshot, nextTurn) !== null;
  }

  let halfmoveNoCapture = 0;
  for (let i = clampedPly - 1; i >= 0; i--) {
    if (moves[i].captured) break;
    if (!checkDeliveries[i]) {
      halfmoveNoCapture++;
    }
  }

  const rootSig = getPositionKeyFromPieces(basePieces, baseTurn);
  const sigByPly: string[] = [rootSig];
  const counts = new Map<string, number>();
  counts.set(rootSig, 1);

  let currentSig = rootSig;
  for (let i = 0; i < clampedPly; i++) {
    const m = moves[i];
    const nextTurn: Camp = m.piece.camp === 'red' ? 'black' : 'red';
    currentSig = getPositionKeyFromPieces(m.piecesSnapshot, nextTurn);
    sigByPly.push(currentSig);
    counts.set(currentSig, (counts.get(currentSig) || 0) + 1);
  }

  const repetitionCount = counts.get(currentSig) || 1;
  let perpetualCheckCamp: Camp | null = null;

  if (repetitionCount >= 3) {
    // 定位最近 3 次相同局面区间，识别循环过程中是否由单方每步连续将军造成
    const indices: number[] = [];
    for (let i = 0; i <= clampedPly; i++) {
      if (sigByPly[i] === currentSig) indices.push(i);
    }
    const spanStart = indices[Math.max(0, indices.length - 3)];
    const spanEnd = indices[indices.length - 1];

    if (spanEnd > spanStart) {
      let redCount = 0;
      let blackCount = 0;
      let redAllCheck = true;
      let blackAllCheck = true;

      for (let i = spanStart; i < spanEnd; i++) {
        const mover = moves[i].piece.camp;
        const deliveredCheck = checkDeliveries[i];
        if (mover === 'red') {
          redCount++;
          if (!deliveredCheck) redAllCheck = false;
        } else {
          blackCount++;
          if (!deliveredCheck) blackAllCheck = false;
        }
      }

      if (redCount > 0 && redAllCheck && !(blackCount > 0 && blackAllCheck)) {
        perpetualCheckCamp = 'red';
      } else if (blackCount > 0 && blackAllCheck && !(redCount > 0 && redAllCheck)) {
        perpetualCheckCamp = 'black';
      }
    }
  }

  return {
    halfmoveNoCapture,
    noCaptureRounds: Math.floor(halfmoveNoCapture / 2),
    repetitionCount,
    canClaim60MoveDraw: halfmoveNoCapture >= 120,
    canClaimRepetitionDraw: repetitionCount >= 3 && perpetualCheckCamp === null,
    perpetualCheckCamp,
    canClaimInsufficientDraw,
  };
}

export function replayCompactMoves(
  basePieces: Piece[],
  compactMoves: CompactLibraryMove[],
  baseTurn: Camp = 'red'
): { moves: MoveRecord[]; finalPieces: Piece[]; finalTurn: Camp } {
  let current = basePieces.map((p) => ({ ...p }));
  let currentTurn: Camp = baseTurn;
  const records: MoveRecord[] = [];

  for (let i = 0; i < compactMoves.length; i++) {
    const step = compactMoves[i];
    const moving = getPieceAt(current, step.from.row, step.from.col);
    if (!moving) break;
    const captured = getPieceAt(current, step.to.row, step.to.col);
    const notation = formatChineseMoveNotation(moving, step.from, step.to, current);

    current = current
      .filter((p) => !(p.row === step.to.row && p.col === step.to.col))
      .map((p) =>
        p.id === moving.id ? { ...p, row: step.to.row, col: step.to.col } : p
      );

    records.push({
      ply: i + 1,
      piece: { ...moving },
      from: { ...step.from },
      to: { ...step.to },
      captured: captured ? { ...captured } : undefined,
      notation,
      ...(typeof step.evalScore === 'number' ? { evalScore: step.evalScore } : {}),
      ...(step.quality ? { quality: step.quality } : {}),
      ...(step.nag ? { nag: step.nag } : {}),
      ...(step.comment ? { comment: step.comment } : {}),
      ...(step.annotations ? { annotations: step.annotations } : {}),
      piecesSnapshot: current.map((p) => ({ ...p })),
    });
    currentTurn = moving.camp === 'red' ? 'black' : 'red';
  }

  return { moves: records, finalPieces: current, finalTurn: currentTurn };
}

/**
 * Resolves automatic terminal outcomes enforced in Play mode (perpetual check
 * loss, threefold repetition draw, 60-move natural limit draw, and insufficient
 * attacking material dead draw).
 */
export function resolveAutoPlayRuleOutcome(status: DrawRuleStatus): GameTerminalState | null {
  if (status.perpetualCheckCamp) {
    const loser = status.perpetualCheckCamp;
    const winner: Camp = loser === 'red' ? 'black' : 'red';
    return {
      kind: 'perpetual-check',
      winner,
      loser,
      reasonText: `${loser === 'red' ? '红方' : '黑方'}三次重复单方连续长将，按棋规违例判负`,
    };
  }
  if (status.canClaimRepetitionDraw) {
    return {
      kind: 'draw-repetition',
      reasonText: `当前相同局面已累计出现 ${status.repetitionCount} 次（非单方长将），按棋规自动判和`,
    };
  }
  if (status.canClaim60MoveDraw) {
    return {
      kind: 'draw-60moves',
      reasonText: `已连续 ${status.noCaptureRounds} 回合无吃子（已扣除将军手数），达到自然限着自动判和`,
    };
  }
  if (status.canClaimInsufficientDraw) {
    return {
      kind: 'draw-insufficient',
      reasonText: '双方均无有效进攻子力（无车马炮兵卒），按棋规自动判和',
    };
  }
  return null;
}

export function parseFenToPieces(fen: string): { pieces: Piece[]; turn: Camp } | null {
  try {
    const trimmed = fen.trim();
    const parts = trimmed.split(/\s+/);
    const boardPart = parts[0];
    const turnPart = parts[1] || 'w';
    const rowStrings = boardPart.split('/');
    if (rowStrings.length !== 10) return null;

    const typeMap: Record<string, { camp: Camp; type: PieceType }> = {
      K: { camp: 'red', type: 'general' },
      A: { camp: 'red', type: 'advisor' },
      B: { camp: 'red', type: 'elephant' },
      E: { camp: 'red', type: 'elephant' },
      N: { camp: 'red', type: 'horse' },
      H: { camp: 'red', type: 'horse' },
      R: { camp: 'red', type: 'chariot' },
      C: { camp: 'red', type: 'cannon' },
      P: { camp: 'red', type: 'soldier' },
      k: { camp: 'black', type: 'general' },
      a: { camp: 'black', type: 'advisor' },
      b: { camp: 'black', type: 'elephant' },
      e: { camp: 'black', type: 'elephant' },
      n: { camp: 'black', type: 'horse' },
      h: { camp: 'black', type: 'horse' },
      r: { camp: 'black', type: 'chariot' },
      c: { camp: 'black', type: 'cannon' },
      p: { camp: 'black', type: 'soldier' },
    };

    const pieces: Piece[] = [];
    let idCounter = 1;
    for (let r = 0; r < 10; r++) {
      let c = 0;
      for (const ch of rowStrings[r]) {
        if (/[1-9]/.test(ch)) {
          c += parseInt(ch, 10);
        } else if (typeMap[ch]) {
          const info = typeMap[ch];
          pieces.push({
            id: `${info.camp[0]}-${info.type}-${idCounter++}`,
            camp: info.camp,
            type: info.type,
            row: r,
            col: c,
          });
          c++;
        } else {
          return null;
        }
      }
      if (c !== 9) return null;
    }

    return {
      pieces,
      turn: turnPart.toLowerCase() === 'b' ? 'black' : 'red',
    };
  } catch {
    return null;
  }
}

export function formatGameToPgn(
  meta: {
    redPlayer: string;
    blackPlayer: string;
    event: string;
    date: string;
    result: string;
    opening: string;
  },
  moves: MoveRecord[],
  baseFen: string,
  includeAnnotations = false
): string {
  const headers = [
    `[Game "Chinese Chess"]`,
    `[Event "${meta.event}"]`,
    `[Date "${meta.date}"]`,
    `[Red "${meta.redPlayer}"]`,
    `[Black "${meta.blackPlayer}"]`,
    `[Result "${meta.result}"]`,
    `[Opening "${meta.opening}"]`,
    `[FEN "${baseFen}"]`,
  ];

  const formatSingleMove = (m?: MoveRecord) => {
    if (!m) return '';
    const nagStr = m.nag || '';
    const safeComment = m.comment ? m.comment.replace(/[{}]/g, (ch) => (ch === '{' ? '(' : ')')).trim() : '';
    if (!includeAnnotations) {
      return `${m.notation}${nagStr}${safeComment ? ` {${safeComment}}` : ''}`;
    }
    if (m.evalScore === undefined && !m.quality && !m.comment) return `${m.notation}${nagStr}`;
    const scoreStr = typeof m.evalScore === 'number'
      ? `${m.evalScore >= 0 ? '+' : ''}${m.evalScore.toFixed(2)}`
      : '';
    const tagParts = [m.quality ? `评:${m.quality}` : '', scoreStr].filter(Boolean).join(' ');
    const noteBody = safeComment ? `${tagParts} | ${safeComment}` : tagParts;
    return `${m.notation}${nagStr} {${noteBody}}`;
  };

  const moveLines: string[] = [];
  for (let i = 0; i < moves.length; i += 2) {
    const roundNo = Math.floor(i / 2) + 1;
    const rMove = formatSingleMove(moves[i]);
    const bMove = formatSingleMove(moves[i + 1]);
    moveLines.push(`${roundNo}. ${rMove}${bMove ? ` ${bMove}` : ''}`);
  }

  return moveLines.length > 0
    ? `${headers.join('\n')}\n\n${moveLines.join(' ')}`
    : headers.join('\n');
}

export function formatGameToWechatText(
  meta: {
    redPlayer: string;
    blackPlayer: string;
    event: string;
    date: string;
    result: string;
    opening: string;
  },
  moves: MoveRecord[],
  baseFen: string,
  includeAnnotations = false
): string {
  const titleLine = `【${meta.redPlayer} vs ${meta.blackPlayer}】`;
  const subParts = [meta.opening, meta.event, meta.result, meta.date].filter(Boolean);
  const subLine = subParts.join(' · ');

  const lines: string[] = [titleLine];
  if (subLine) lines.push(subLine);

  if (moves.length === 0) {
    lines.push(`当前局面 FEN：${baseFen}`);
    return lines.join('\n');
  }

  lines.push('');
  for (let i = 0; i < moves.length; i += 2) {
    const roundNo = Math.floor(i / 2) + 1;
    const r = moves[i];
    const b = moves[i + 1];
    const rText = r ? `${r.notation}${r.nag || ''}` : '';
    const bText = b ? `${b.notation}${b.nag || ''}` : '';
    let row = `${roundNo}. ${rText}${bText ? `  ${bText}` : ''}`;
    const notes: string[] = [];
    if (includeAnnotations) {
      const noteFor = (side: string, m: MoveRecord) => {
        if (m.quality === undefined && m.evalScore === undefined && !m.nag && !m.comment) return;
        const bits = [
          m.quality || '',
          typeof m.evalScore === 'number' ? `${m.evalScore >= 0 ? '+' : ''}${m.evalScore.toFixed(1)}` : '',
          m.comment ? `: ${m.comment}` : '',
        ].filter(Boolean).join(' ');
        if (bits) notes.push(`${side}(${bits})`);
      };
      if (r) noteFor('红', r);
      if (b) noteFor('黑', b);
    } else {
      if (r?.comment) notes.push(`红: ${r.comment}`);
      if (b?.comment) notes.push(`黑: ${b.comment}`);
    }
    if (notes.length > 0) {
      row += `  [${notes.join('；')}]`;
    }
    lines.push(row);
  }
  return lines.join('\n');
}

export function sanitizeExportFilename(rawName: string): string {
  return rawName.replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^_+|_+$/g, '') || 'xiangqi_game';
}

export async function downloadTextFile(filename: string, content: string): Promise<boolean> {
  if (isTauriRuntime()) {
    const ext = filename.split('.').pop()?.toLowerCase() || 'txt';
    const filterName =
      ext === 'pgn' ? 'PGN 棋谱' : ext === 'json' ? 'JSON 文件' : '文本文件';
    const saved = await gamesSaveTextFile(filename, content, filterName, [ext]);
    return Boolean(saved);
  }
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

export interface ParsedPgnSession {
  basePieces: Piece[];
  baseTurn: Camp;
  moves: MoveRecord[];
  finalPieces: Piece[];
  finalTurn: Camp;
  metadata: Partial<{
    redPlayer: string;
    blackPlayer: string;
    event: string;
    date: string;
    result: '红胜' | '黑胜' | '和棋' | '进行中';
    opening: string;
  }>;
  hasExplicitFen: boolean;
}

const TRAD_TO_SIMP_CHAR_MAP: Record<string, string> = {
  帥: '帅',
  將: '将',
  傌: '马',
  馬: '马',
  俥: '车',
  車: '车',
  砲: '炮',
  包: '炮',
  進: '进',
  平: '平',
  退: '退',
  前: '前',
  中: '中',
  後: '后',
  后: '后',
  '１': '1',
  '２': '2',
  '３': '3',
  '４': '4',
  '５': '5',
  '６': '6',
  '７': '7',
  '８': '8',
  '９': '9',
};

export function normalizePgnMoveToken(token: string): string {
  let out = '';
  for (const ch of token.trim()) {
    out += TRAD_TO_SIMP_CHAR_MAP[ch] || ch;
  }
  return out;
}

export function matchPieceCandidatesForChineseToken(
  token: string,
  camp: Camp,
  pieces: Piece[],
  grid: (Piece | null)[]
): { piece: Piece; to: Position } | null {
  const norm = normalizePgnMoveToken(token);
  if (norm.length < 4) return null;

  const isRed = camp === 'red';
  const pieceTypeMap: Record<string, PieceType> = {
    帅: 'general',
    将: 'general',
    仕: 'advisor',
    士: 'advisor',
    相: 'elephant',
    象: 'elephant',
    马: 'horse',
    车: 'chariot',
    炮: 'cannon',
    兵: 'soldier',
    卒: 'soldier',
  };

  // Handle "前车进一" / "后马进三" / "一兵平五" or standard "炮二平五"
  let disambigPos: 'front' | 'back' | 'middle' | number | null = null;
  let typeChar = norm[0];
  let roadChar = norm[1];
  const actionChar = norm[2];
  const targetChar = norm[3];

  const multiPawnIdx: Record<string, number> = {
    一: 0,
    二: 1,
    三: 2,
    四: 3,
    五: 4,
  };
  if (
    (norm[0] === '前' || norm[0] === '后' || norm[0] === '中' || norm[0] in multiPawnIdx) &&
    pieceTypeMap[norm[1]]
  ) {
    disambigPos =
      norm[0] === '前'
        ? 'front'
        : norm[0] === '后'
        ? 'back'
        : norm[0] === '中'
        ? 'middle'
        : multiPawnIdx[norm[0]];
    typeChar = norm[1];
    roadChar = '';
  }

  const targetPieceType = pieceTypeMap[typeChar];
  if (!targetPieceType) return null;

  const roadIndex = roadChar
    ? isRed
      ? RED_ROAD_NUMERALS.indexOf(roadChar)
      : BLACK_ROAD_NUMERALS.indexOf(roadChar)
    : -1;
  if (disambigPos === null && roadIndex < 0) return null;

  const sameCampType = pieces.filter((p) => p.camp === camp && p.type === targetPieceType);
  let candidatePieces = sameCampType;

  if (disambigPos !== null) {
    // Group by column with >= 2 pieces
    const colCounts = new Map<number, Piece[]>();
    for (const p of sameCampType) {
      const arr = colCounts.get(p.col) || [];
      arr.push(p);
      colCounts.set(p.col, arr);
    }
    const multiColPieces: Piece[] = [];
    for (const arr of colCounts.values()) {
      if (arr.length >= 2) {
        arr.sort((a, b) => (isRed ? a.row - b.row : b.row - a.row));
        if (disambigPos === 'front') multiColPieces.push(arr[0]);
        else if (disambigPos === 'back') multiColPieces.push(arr[arr.length - 1]);
        else if (disambigPos === 'middle') {
          if (arr.length >= 3) multiColPieces.push(arr[1]);
        } else if (typeof disambigPos === 'number' && arr[disambigPos]) {
          multiColPieces.push(arr[disambigPos]);
        }
      }
    }
    candidatePieces = multiColPieces;
  } else {
    candidatePieces = sameCampType.filter((p) => p.col === roadIndex);
  }

  for (const p of candidatePieces) {
    const legalTos = getLegalMovesForPiece(p, pieces, grid);
    for (const to of legalTos) {
      const stdNotation = formatChineseMoveNotation(p, { row: p.row, col: p.col }, to);
      if (disambigPos !== null) {
        if (stdNotation.slice(2) === `${actionChar}${targetChar}`) {
          return { piece: p, to };
        }
      } else if (stdNotation === norm) {
        return { piece: p, to };
      }
    }
  }
  return null;
}

const ICCS_TOKEN_RE = /^[a-iA-I]\d-?[a-iA-I]\d$/;

function parseIccsMoveCoords(token: string): { from: Position; to: Position } | null {
  const compact = token.trim().replace(/-/g, '').toLowerCase();
  if (compact.length !== 4) return null;
  const fc = compact.charCodeAt(0) - 97;
  const fr = Number.parseInt(compact[1], 10);
  const tc = compact.charCodeAt(2) - 97;
  const tr = Number.parseInt(compact[3], 10);
  if (fc < 0 || fc > 8 || tc < 0 || tc > 8 || fr < 0 || fr > 9 || tr < 0 || tr > 9) {
    return null;
  }
  return {
    from: { row: 9 - fr, col: fc },
    to: { row: 9 - tr, col: tc },
  };
}

/** Resolve either ICCS (`h2e2` / `H2-E2`) or Chinese WXF (`炮二平五` / `前车进二`) move token. */
export function resolvePgnMoveToken(
  moveWord: string,
  camp: Camp,
  pieces: Piece[],
  grid: (Piece | null)[],
): { piece: Piece; to: Position } | null {
  const cleanWord = moveWord.trim();
  if (ICCS_TOKEN_RE.test(cleanWord)) {
    const coords = parseIccsMoveCoords(cleanWord);
    if (!coords) return null;
    const moving = getPieceAt(pieces, coords.from.row, coords.from.col);
    if (!moving || moving.camp !== camp) return null;
    const legal = getSafeLegalMovesForPiece(moving, pieces, grid);
    if (!legal.some((m) => m.row === coords.to.row && m.col === coords.to.col)) {
      return null;
    }
    return { piece: moving, to: coords.to };
  }
  const norm = normalizePgnMoveToken(cleanWord);
  if (!/^[前中后一二三四五帅将仕士相象马车炮兵卒][^\s]{2,3}$/.test(norm)) {
    return null;
  }
  if (isXqWasmReady()) {
    const uci = wasmParseWxf(piecesToFen(pieces, camp), cleanWord);
    if (uci && uci.length >= 4) {
      const from = uciToPosLocal(uci.slice(0, 2));
      const to = uciToPosLocal(uci.slice(2, 4));
      if (from && to) {
        const moving = getPieceAt(pieces, from.row, from.col);
        if (moving && moving.camp === camp) {
          return { piece: moving, to };
        }
      }
    }
  }
  return matchPieceCandidatesForChineseToken(norm, camp, pieces, grid);
}

export function parsePgnTextToSession(
  pgnText: string,
  fallbackFen?: string
): ParsedPgnSession | null {
  const trimmed = pgnText.trim();
  if (!trimmed) return null;

  const headerMap: Record<string, string> = {};
  const headerRegex = /\[([A-Za-z0-9_]+)\s+"([^"]*)"\]/g;
  let match: RegExpExecArray | null;
  while ((match = headerRegex.exec(trimmed)) !== null) {
    headerMap[match[1].toLowerCase()] = match[2].trim();
  }

  const rawFen = headerMap.fen || fallbackFen || INITIAL_FEN;
  const parsedBase = parseFenToPieces(rawFen);
  if (!parsedBase) return null;

  // Strip header tags and parenthetical variations, while preserving {...} comments and NAGs
  const body = trimmed
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\([^)]*\)/g, ' ');

  const PGN_DOLLAR_NAG: Record<string, MoveNag> = {
    $1: '!',
    $2: '?',
    $3: '!!',
    $4: '??',
    $5: '!?',
    $6: '?!',
  };

  let current = parsedBase.pieces.map((p) => ({ ...p }));
  let currentTurn: Camp = parsedBase.turn;
  const moves: MoveRecord[] = [];

  const tokenRegex = /\{([^}]*)\}|([^\s,，;；{}]+)/g;
  let tokMatch: RegExpExecArray | null;
  let stopParsingMoves = false;

  while ((tokMatch = tokenRegex.exec(body)) !== null) {
    if (tokMatch[1] !== undefined) {
      if (moves.length > 0) {
        const lastRec = moves[moves.length - 1];
        const rawNote = tokMatch[1].trim();
        const exportedMatch = rawNote.match(
          /^评:(妙|优|良|缓|败)\s+([+-]?\d+(?:\.\d+)?)(?:\s*\|\s*([\s\S]*))?$/
        );
        if (exportedMatch) {
          lastRec.quality = exportedMatch[1] as MoveQuality;
          const parsedScore = parseFloat(exportedMatch[2]);
          if (Number.isFinite(parsedScore)) {
            lastRec.evalScore = parsedScore;
          }
          if (exportedMatch[3]?.trim()) {
            lastRec.comment = exportedMatch[3].trim();
          }
        } else if (rawNote) {
          lastRec.comment = lastRec.comment ? `${lastRec.comment}；${rawNote}` : rawNote;
        }
      }
      continue;
    }

    if (stopParsingMoves) continue;
    const rawPart = tokMatch[2];
    if (/^\d+\.$/.test(rawPart)) continue;
    if (/^(?:1-0|0-1|1\/2-1\/2|\*|红胜|黑胜|和棋)$/.test(rawPart)) continue;

    if (PGN_DOLLAR_NAG[rawPart]) {
      if (moves.length > 0) {
        moves[moves.length - 1].nag = PGN_DOLLAR_NAG[rawPart];
      }
      continue;
    }

    const strippedNumPrefix = rawPart.replace(/^\d+\./, '');
    const nagSuffixMatch = strippedNumPrefix.match(/(!!|\?\?|!\?|\?!|!|\?)$/);
    const inlineNag = nagSuffixMatch ? (nagSuffixMatch[1] as MoveNag) : undefined;
    const moveWord = inlineNag
      ? strippedNumPrefix.slice(0, -inlineNag.length)
      : strippedNumPrefix;
    if (!/^[a-iA-I]\d-?[a-iA-I]\d$/.test(moveWord.trim())) {
      const norm = normalizePgnMoveToken(moveWord);
      if (!/^[前中后一二三四五帅将仕士相象马车炮兵卒][^\s]{2,3}$/.test(norm)) continue;
    }

    const grid = buildBoardGrid(current);
    const matched = resolvePgnMoveToken(moveWord, currentTurn, current, grid);
    if (!matched) {
      stopParsingMoves = true;
      continue;
    }

    const { piece: moving, to } = matched;
    const from = { row: moving.row, col: moving.col };
    const captured = getPieceAt(current, to.row, to.col);
    const notation = formatChineseMoveNotation(moving, from, to, current);

    current = current
      .filter((p) => !(p.row === to.row && p.col === to.col))
      .map((p) => (p.id === moving.id ? { ...p, row: to.row, col: to.col } : p));
    const nextCamp: Camp = currentTurn === 'red' ? 'black' : 'red';
    const inCheck = isCampInCheck(current, nextCamp) !== null;

    moves.push({
      ply: moves.length + 1,
      piece: { ...moving },
      from,
      to,
      captured: captured ? { ...captured } : undefined,
      notation,
      inCheck,
      ...(inlineNag ? { nag: inlineNag } : {}),
      piecesSnapshot: current.map((p) => ({ ...p })),
    });
    currentTurn = nextCamp;
  }

  const rawResult = headerMap.result || '';
  const mappedResult: '红胜' | '黑胜' | '和棋' | '进行中' | undefined =
    rawResult === '1-0' || rawResult === '红胜'
      ? '红胜'
      : rawResult === '0-1' || rawResult === '黑胜'
      ? '黑胜'
      : rawResult === '1/2-1/2' || rawResult === '和棋'
      ? '和棋'
      : rawResult === '进行中'
      ? '进行中'
      : undefined;

  return {
    basePieces: parsedBase.pieces,
    baseTurn: parsedBase.turn,
    moves,
    finalPieces: current,
    finalTurn: currentTurn,
    metadata: {
      ...(headerMap.red ? { redPlayer: headerMap.red } : {}),
      ...(headerMap.black ? { blackPlayer: headerMap.black } : {}),
      ...(headerMap.event ? { event: headerMap.event } : {}),
      ...(headerMap.date ? { date: headerMap.date } : {}),
      ...(headerMap.opening ? { opening: headerMap.opening } : {}),
      ...(mappedResult ? { result: mappedResult } : {}),
    },
    hasExplicitFen: Boolean(headerMap.fen),
  };
}

export function createSampleSessionMoves(): {
  initialPieces: Piece[];
  moves: MoveRecord[];
} {
  const initialPieces = createInitialPieces();
  const script: { from: [number, number]; to: [number, number] }[] = [
    { from: [7, 7], to: [7, 4] },
    { from: [0, 7], to: [2, 6] },
    { from: [9, 7], to: [7, 6] },
    { from: [0, 8], to: [0, 7] },
    { from: [9, 8], to: [9, 7] },
    { from: [0, 1], to: [2, 2] },
    { from: [6, 6], to: [5, 6] },
    { from: [3, 6], to: [4, 6] },
    { from: [9, 1], to: [7, 2] },
    { from: [2, 7], to: [2, 5] },
    { from: [9, 7], to: [3, 7] },
    { from: [2, 5], to: [6, 5] },
  ];

  let current = initialPieces.map((p) => ({ ...p }));
  const records: MoveRecord[] = [];

  script.forEach((step, idx) => {
    const moving = getPieceAt(current, step.from[0], step.from[1]);
    if (!moving) return;
    const captured = getPieceAt(current, step.to[0], step.to[1]);
    const notation = formatChineseMoveNotation(
      moving,
      { row: step.from[0], col: step.from[1] },
      { row: step.to[0], col: step.to[1] }
    );

    current = current
      .filter((p) => !(p.row === step.to[0] && p.col === step.to[1]))
      .map((p) =>
        p.id === moving.id ? { ...p, row: step.to[0], col: step.to[1] } : p
      );

    records.push({
      ply: idx + 1,
      piece: { ...moving },
      from: { row: step.from[0], col: step.from[1] },
      to: { row: step.to[0], col: step.to[1] },
      captured: captured ? { ...captured } : undefined,
      notation,
      piecesSnapshot: current.map((p) => ({ ...p })),
    });
  });

  return { initialPieces, moves: records };
}
