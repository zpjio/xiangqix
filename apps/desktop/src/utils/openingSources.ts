import { DEFAULT_CLOUD_BOOK_ENDPOINT, INITIAL_FEN } from '../constants/xiangqiConstants';
export { DEFAULT_CLOUD_BOOK_ENDPOINT };
import type { OpeningMoveStatDto } from '../engineBridge';
import { cloudQuery } from '../engineBridge';
import { parseUciMove } from '../fenAdapter';
import { isTauriRuntime } from '../hostEngine';
import {
  Camp,
  CloudBookStatus,
  ExternalBookFormat,
  ExternalBookMoveEntry,
  ExternalOpeningBookDataset,
  LibraryGameItem,
  OpeningBookLookupResult,
  OpeningBookNode,
  OpeningMoveStat,
  Piece,
  PieceType,
  Position,
} from '../types/xiangqi';
import { mirrorPiecesHorizontally } from './moveTree';
import {
  createInitialPieces,
  formatChineseMoveNotation,
  getPieceAt,
  getPositionKeyFromPieces,
  getSafeLegalMovesForPiece,
  parseFenToPieces,
  replayCompactMoves,
} from './xiangqiRules';

const mirrorPosHorizontally = (pos: Position): Position => ({
  row: pos.row,
  col: 8 - pos.col,
});

export function iccsToMoveCoords(
  iccs: string
): { from: Position; to: Position } | null {
  const clean = iccs.trim().toLowerCase();
  if (!/^[a-i][0-9][a-i][0-9]$/.test(clean)) return null;
  const fromCol = clean.charCodeAt(0) - 97;
  const fromRow = 9 - Number(clean[1]);
  const toCol = clean.charCodeAt(2) - 97;
  const toRow = 9 - Number(clean[3]);
  if (
    fromCol < 0 ||
    fromCol > 8 ||
    toCol < 0 ||
    toCol > 8 ||
    fromRow < 0 ||
    fromRow > 9 ||
    toRow < 0 ||
    toRow > 9 ||
    (fromCol === toCol && fromRow === toRow)
  ) {
    return null;
  }
  return {
    from: { row: fromRow, col: fromCol },
    to: { row: toRow, col: toCol },
  };
}

export function moveCoordsToIccs(from: Position, to: Position): string {
  const fc = String.fromCharCode(97 + from.col);
  const fr = String(9 - from.row);
  const tc = String.fromCharCode(97 + to.col);
  const tr = String(9 - to.row);
  return `${fc}${fr}${tc}${tr}`;
}

// ==================== 1. 私人专题开局聚合树 ====================

interface AggregatedMoveBucket {
  from: Position;
  to: Position;
  count: number;
  redWins: number;
  draws: number;
  blackWins: number;
  targetCounts: Map<string, number>;
}

interface AggregatedNodeBucket {
  positionKey: string;
  plyDepth: number;
  totalGames: number;
  openingCounts: Map<string, number>;
  moves: Map<string, AggregatedMoveBucket>;
}

export interface PersonalOpeningTreeIndex {
  nodeCount: number;
  sourceGamesCount: number;
  nodesByKey: Map<string, OpeningBookNode>;
}

function matchesFolderScope(game: LibraryGameItem, folderId: string): boolean {
  if (folderId === 'all') return true;
  if (folderId === 'favorite') return Boolean(game.isFavorite);
  if (
    folderId === 'master' ||
    folderId === 'ancient' ||
    folderId === 'endgame' ||
    folderId === 'opening' ||
    folderId === 'user'
  ) {
    return game.category === folderId;
  }
  return Array.isArray(game.folderIds) && game.folderIds.includes(folderId);
}

function applyMoveOnPieces(pieces: Piece[], from: Position, to: Position): Piece[] {
  const moving = getPieceAt(pieces, from.row, from.col);
  if (!moving) return pieces;
  return pieces
    .filter((p) => !(p.row === to.row && p.col === to.col))
    .map((p) => (p.id === moving.id ? { ...p, row: to.row, col: to.col } : p));
}

function topLabelFromMap(map: Map<string, number>, fallback: string): string {
  let bestLabel = fallback;
  let bestCount = -1;
  for (const [label, count] of map.entries()) {
    if (count > bestCount) {
      bestCount = count;
      bestLabel = label;
    }
  }
  return bestLabel;
}

export function buildPrivateOpeningTree(
  games: LibraryGameItem[],
  folderId: string = 'all',
  maxPly: number = 24
): PersonalOpeningTreeIndex {
  const scopedGames = games.filter(
    (g) => g.category !== 'endgame' && matchesFolderScope(g, folderId)
  );
  const buckets = new Map<string, AggregatedNodeBucket>();

  const recordEdge = (
    posKey: string,
    ply: number,
    openingLabel: string,
    result: LibraryGameItem['result'],
    from: Position,
    to: Position,
    seenInGame: Set<string>
  ) => {
    const edgeDedup = `${posKey}|${from.row}${from.col}-${to.row}${to.col}`;
    if (seenInGame.has(edgeDedup)) return;
    seenInGame.add(edgeDedup);

    let bucket = buckets.get(posKey);
    if (!bucket) {
      bucket = {
        positionKey: posKey,
        plyDepth: ply,
        totalGames: 0,
        openingCounts: new Map(),
        moves: new Map(),
      };
      buckets.set(posKey, bucket);
    }
    bucket.totalGames += 1;
    bucket.openingCounts.set(openingLabel, (bucket.openingCounts.get(openingLabel) || 0) + 1);

    const moveKey = `${from.row}${from.col}-${to.row}${to.col}`;
    let mv = bucket.moves.get(moveKey);
    if (!mv) {
      mv = {
        from: { ...from },
        to: { ...to },
        count: 0,
        redWins: 0,
        draws: 0,
        blackWins: 0,
        targetCounts: new Map(),
      };
      bucket.moves.set(moveKey, mv);
    }
    mv.count += 1;
    if (result === '红胜') mv.redWins += 1;
    else if (result === '黑胜') mv.blackWins += 1;
    else mv.draws += 1;
    mv.targetCounts.set(openingLabel, (mv.targetCounts.get(openingLabel) || 0) + 1);
  };

  for (const game of scopedGames) {
    const baseSource = game.baseFen || INITIAL_FEN;
    const parsed = parseFenToPieces(baseSource);
    const basePieces = parsed ? parsed.pieces : createInitialPieces('even');
    const baseTurn: Camp = parsed ? parsed.turn : 'red';
    const openingLabel = game.opening || `${game.redPlayer} vs ${game.blackPlayer}`;
    const seenInGame = new Set<string>();

    if (game.moveTree && game.moveTree.nodes && game.moveTree.rootChildrenIds.length > 0) {
      const stack: {
        nodeId: string;
        piecesBefore: Piece[];
        turnBefore: Camp;
        plyBefore: number;
      }[] = game.moveTree.rootChildrenIds.map((cid) => ({
        nodeId: cid,
        piecesBefore: basePieces,
        turnBefore: baseTurn,
        plyBefore: 0,
      }));
      const visited = new Set<string>();

      while (stack.length > 0) {
        const frame = stack.pop()!;
        if (visited.has(frame.nodeId) || frame.plyBefore >= maxPly) continue;
        visited.add(frame.nodeId);

        const node = game.moveTree.nodes[frame.nodeId];
        if (!node) continue;
        const moving = getPieceAt(frame.piecesBefore, node.from.row, node.from.col);
        if (!moving || moving.camp !== frame.turnBefore) continue;

        const posKey = getPositionKeyFromPieces(frame.piecesBefore, frame.turnBefore);
        recordEdge(
          posKey,
          frame.plyBefore,
          openingLabel,
          game.result,
          node.from,
          node.to,
          seenInGame
        );

        const nextPieces = applyMoveOnPieces(frame.piecesBefore, node.from, node.to);
        const nextTurn: Camp = frame.turnBefore === 'red' ? 'black' : 'red';
        for (const childId of node.childrenIds || []) {
          stack.push({
            nodeId: childId,
            piecesBefore: nextPieces,
            turnBefore: nextTurn,
            plyBefore: frame.plyBefore + 1,
          });
        }
      }
      continue;
    }

    if (game.movesData && game.movesData.length > 0) {
      const sliceMoves = game.movesData.slice(0, maxPly);
      const replayed = replayCompactMoves(basePieces, sliceMoves, baseTurn).moves;
      let curPieces = basePieces;
      let curTurn = baseTurn;
      for (let i = 0; i < replayed.length; i++) {
        const mv = replayed[i];
        const posKey = getPositionKeyFromPieces(curPieces, curTurn);
        recordEdge(posKey, i, openingLabel, game.result, mv.from, mv.to, seenInGame);
        curPieces = mv.piecesSnapshot;
        curTurn = mv.piece.camp === 'red' ? 'black' : 'red';
      }
    }
  }

  const nodesByKey = new Map<string, OpeningBookNode>();
  for (const [posKey, bucket] of buckets.entries()) {
    const moveEntries = Array.from(bucket.moves.values()).sort((a, b) => b.count - a.count);
    const totalMoveSamples = Math.max(
      1,
      moveEntries.reduce((sum, item) => sum + item.count, 0)
    );

    const nextMoves: OpeningMoveStat[] = moveEntries.slice(0, 12).map((item, idx) => {
      const freq = Math.max(1, Math.round((item.count / totalMoveSamples) * 100));
      const rPct = Math.round((item.redWins / item.count) * 100);
      const dPct = Math.round((item.draws / item.count) * 100);
      const bPct = Math.max(0, 100 - rPct - dPct);
      return {
        from: item.from,
        to: item.to,
        notation: `${item.from.col}${item.from.row}→${item.to.col}${item.to.row}`,
        frequencyPct: freq,
        redWinPct: rPct,
        drawPct: dPct,
        blackWinPct: bPct,
        hasRealWinrate: true,
        targetOpeningName: `${topLabelFromMap(item.targetCounts, '个人棋谱')} (${item.count}局)`,
        badge: idx === 0 && freq >= 35 ? '主流' : item.redWins > item.blackWins ? '激烈' : '稳健',
      };
    });

    const primaryOpening = topLabelFromMap(bucket.openingCounts, '私人棋谱聚合');
    nodesByKey.set(posKey, {
      positionKey: posKey,
      openingName: primaryOpening,
      category: '初始布局',
      matchKeyword: primaryOpening.slice(0, 4),
      plyDepth: bucket.plyDepth,
      totalGames: bucket.totalGames,
      comment: `由所选棋谱目录自动聚合（含变着分支统计，共命中 ${bucket.totalGames} 局样本）。`,
      nextMoves,
    });
  }

  return {
    nodeCount: nodesByKey.size,
    sourceGamesCount: scopedGames.length,
    nodesByKey,
  };
}

function hydratePersonalNodeMoves(
  rawNode: OpeningBookNode,
  actualPieces: Piece[],
  isMirrored: boolean
): OpeningBookNode {
  const hydratedMoves: OpeningMoveStat[] = [];
  for (const mv of rawNode.nextMoves) {
    const from = isMirrored ? mirrorPosHorizontally(mv.from) : mv.from;
    const to = isMirrored ? mirrorPosHorizontally(mv.to) : mv.to;
    const movingPiece = getPieceAt(actualPieces, from.row, from.col);
    if (!movingPiece) continue;
    hydratedMoves.push({
      ...mv,
      from,
      to,
      notation: formatChineseMoveNotation(movingPiece, from, to),
    });
  }
  return {
    ...rawNode,
    nextMoves: hydratedMoves,
  };
}

export function lookupPersonalOpeningFromStats(
  stats: OpeningMoveStatDto[],
  pieces: Piece[],
  turn: Camp
): OpeningBookLookupResult | null {
  if (!stats.length) return null;
  const totalCount = stats.reduce((a, s) => a + s.count, 0);
  const hydratedMoves: OpeningMoveStat[] = [];
  for (const row of stats) {
    const parsed = parseUciMove(row.uci);
    if (!parsed) continue;
    const movingPiece = getPieceAt(pieces, parsed.from.row, parsed.from.col);
    if (!movingPiece) continue;
    const denom = row.count > 0 ? row.count : 1;
    hydratedMoves.push({
      from: parsed.from,
      to: parsed.to,
      notation: formatChineseMoveNotation(movingPiece, parsed.from, parsed.to),
      frequencyPct: Math.round((row.count / Math.max(1, totalCount)) * 100),
      redWinPct: Math.round((row.redWins / denom) * 100),
      drawPct: Math.round((row.draws / denom) * 100),
      blackWinPct: Math.round((row.blackWins / denom) * 100),
      targetOpeningName: '私人棋谱',
      hasRealWinrate: true,
    });
  }
  if (!hydratedMoves.length) return null;
  const posKey = getPositionKeyFromPieces(pieces, turn);
  return {
    node: {
      positionKey: posKey,
      openingName: '私人棋谱',
      category: '初始布局',
      matchKeyword: posKey,
      plyDepth: 0,
      totalGames: totalCount,
      comment: '',
      nextMoves: hydratedMoves,
    },
    isMirrored: false,
  };
}

export function lookupPersonalOpeningBook(
  index: PersonalOpeningTreeIndex,
  pieces: Piece[],
  turn: Camp
): OpeningBookLookupResult | null {
  const exactKey = getPositionKeyFromPieces(pieces, turn);
  const exactNode = index.nodesByKey.get(exactKey);
  if (exactNode) {
    return {
      node: hydratePersonalNodeMoves(exactNode, pieces, false),
      isMirrored: false,
    };
  }

  const mirroredPieces = mirrorPiecesHorizontally(pieces);
  const mirroredKey = getPositionKeyFromPieces(mirroredPieces, turn);
  const mirroredNode = index.nodesByKey.get(mirroredKey);
  if (mirroredNode) {
    return {
      node: hydratePersonalNodeMoves(mirroredNode, pieces, true),
      isMirrored: true,
    };
  }
  return null;
}

// ==================== 2. 本地外挂开局库 (.bin / .obk) 解析与 Zobrist 查库 ====================

const PIECE_INDEX_ORDER: Record<Camp, Record<PieceType, number>> = {
  red: {
    general: 0,
    advisor: 1,
    elephant: 2,
    horse: 3,
    chariot: 4,
    cannon: 5,
    soldier: 6,
  },
  black: {
    general: 7,
    advisor: 8,
    elephant: 9,
    horse: 10,
    chariot: 11,
    cannon: 12,
    soldier: 13,
  },
};

function buildDeterministicZobristTables(): {
  pieceKeys: BigUint64Array;
  blackTurnKey: bigint;
} {
  let state = 0x9e3779b97f4a7c15n;
  const nextRand64 = (): bigint => {
    state = (state + 0x9e3779b97f4a7c15n) & 0xffffffffffffffffn;
    let z = state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & 0xffffffffffffffffn;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & 0xffffffffffffffffn;
    return (z ^ (z >> 31n)) & 0xffffffffffffffffn;
  };
  const pieceKeys = new BigUint64Array(14 * 90);
  for (let i = 0; i < pieceKeys.length; i++) {
    pieceKeys[i] = nextRand64();
  }
  const blackTurnKey = nextRand64();
  return { pieceKeys, blackTurnKey };
}

const ZOBRIST_TABLES = buildDeterministicZobristTables();

export function computeXiangqiZobristKey(pieces: Piece[], turn: Camp): string {
  let hash = 0n;
  for (const p of pieces) {
    if (p.row < 0 || p.row > 9 || p.col < 0 || p.col > 8) continue;
    const pIdx = PIECE_INDEX_ORDER[p.camp][p.type];
    const sq = p.row * 9 + p.col;
    hash ^= ZOBRIST_TABLES.pieceKeys[pIdx * 90 + sq];
  }
  if (turn === 'black') {
    hash ^= ZOBRIST_TABLES.blackTurnKey;
  }
  return hash.toString(16).padStart(16, '0');
}

export function encodeXiangqiPolyglotBin(
  entries: {
    keyHex: string;
    from: Position;
    to: Position;
    weight: number;
    learn?: number;
  }[]
): Uint8Array {
  const sorted = [...entries].sort((a, b) => a.keyHex.localeCompare(b.keyHex));
  const buf = new ArrayBuffer(sorted.length * 16);
  const view = new DataView(buf);
  for (let i = 0; i < sorted.length; i++) {
    const e = sorted[i];
    const offset = i * 16;
    const keyBig = BigInt(`0x${e.keyHex}`);
    view.setBigUint64(offset, keyBig, false);
    const packedMove =
      ((e.from.row & 0x0f) << 12) |
      ((e.from.col & 0x0f) << 8) |
      ((e.to.row & 0x0f) << 4) |
      (e.to.col & 0x0f);
    view.setUint16(offset + 8, packedMove, false);
    view.setUint16(offset + 10, Math.max(1, Math.min(65535, Math.round(e.weight))), false);
    view.setUint32(offset + 12, e.learn ?? 0, false);
  }
  return new Uint8Array(buf);
}

function decode16BitBookMoveCandidates(
  rawMove: number
): { primary: { from: Position; to: Position }; alt?: { from: Position; to: Position } } | null {
  if (rawMove === 0) return null;
  let modeA: { from: Position; to: Position } | null = null;
  let modeB: { from: Position; to: Position } | null = null;

  // 模式 A：4-bit nibble 编码 (fromRow<<12 | fromCol<<8 | toRow<<4 | toCol)
  const nFromRow = (rawMove >> 12) & 0x0f;
  const nFromCol = (rawMove >> 8) & 0x0f;
  const nToRow = (rawMove >> 4) & 0x0f;
  const nToCol = rawMove & 0x0f;
  if (
    nFromRow <= 9 &&
    nToRow <= 9 &&
    nFromCol <= 8 &&
    nToCol <= 8 &&
    (nFromRow !== nToRow || nFromCol !== nToCol)
  ) {
    modeA = {
      from: { row: nFromRow, col: nFromCol },
      to: { row: nToRow, col: nToCol },
    };
  }

  // 模式 B：90 格索引编码 ((fromSq << 7) | toSq)，row 0..9 bottom-to-top
  if ((rawMove >> 14) === 0) {
    const fromSq = (rawMove >> 7) & 0x7f;
    const toSq = rawMove & 0x7f;
    if (fromSq < 90 && toSq < 90 && fromSq !== toSq) {
      const fRow = 9 - Math.floor(fromSq / 9);
      const fCol = fromSq % 9;
      const tRow = 9 - Math.floor(toSq / 9);
      const tCol = toSq % 9;
      if (fRow >= 0 && fRow <= 9 && tRow >= 0 && tRow <= 9) {
        modeB = {
          from: { row: fRow, col: fCol },
          to: { row: tRow, col: tCol },
        };
      }
    }
  }

  if (modeA && modeB) {
    const same =
      modeA.from.row === modeB.from.row &&
      modeA.from.col === modeB.from.col &&
      modeA.to.row === modeB.to.row &&
      modeA.to.col === modeB.to.col;
    return same ? { primary: modeA } : { primary: modeA, alt: modeB };
  }
  if (modeA) return { primary: modeA };
  if (modeB) return { primary: modeB };
  return null;
}

function looksLikeTextBook(bytes: Uint8Array): boolean {
  const sampleLen = Math.min(512, bytes.length);
  if (sampleLen === 0) return false;
  let printable = 0;
  for (let i = 0; i < sampleLen; i++) {
    const b = bytes[i];
    if (b === 0) return false;
    if (b === 9 || b === 10 || b === 13 || (b >= 32 && b <= 126) || b >= 128) {
      printable++;
    }
  }
  return printable / sampleLen > 0.92;
}

export function parseExternalOpeningBookBuffer(
  buffer: ArrayBuffer,
  fileName: string
): { dataset: ExternalOpeningBookDataset; error?: undefined } | { dataset?: undefined; error: string } {
  const byteLength = buffer.byteLength;
  if (byteLength < 16) {
    return { error: `文件「${fileName}」体积过小 (${byteLength} B)，不是有效的开局库文件。` };
  }
  if (byteLength > 32 * 1024 * 1024) {
    return { error: `文件「${fileName}」超过 32MB 浏览器解析上限，请精简后再挂载。` };
  }

  const extMatch = fileName.toLowerCase().match(/\.(bin|obk)$/);
  const format: ExternalBookFormat = extMatch?.[1] === 'obk' ? 'obk' : 'bin';
  const bytes = new Uint8Array(buffer);
  const entriesByHash: Record<string, ExternalBookMoveEntry[]> = {};
  let entryCount = 0;

  const appendEntry = (keyHex: string, entry: ExternalBookMoveEntry) => {
    if (!entriesByHash[keyHex]) {
      entriesByHash[keyHex] = [];
    }
    entriesByHash[keyHex].push(entry);
    entryCount += 1;
  };

  // 路径 A：文本导出型 .obk/.bin（如每行 "FEN|<fen> <iccs> <weight>" 或 "pos <fen> move <iccs> <weight>"）
  if (looksLikeTextBook(bytes)) {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    const lines = text.split(/\r?\n/);
    let currentFen = INITIAL_FEN;
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || line.startsWith(';')) continue;
      if (/^fen\s*[:=]/i.test(line) || /^position\s+fen\s+/i.test(line)) {
        const candidate = line
          .replace(/^fen\s*[:=]\s*/i, '')
          .replace(/^position\s+fen\s+/i, '')
          .trim();
        if (parseFenToPieces(candidate)) {
          currentFen = candidate;
        }
        continue;
      }
      // 支持单行 "<fen> | <iccs> | <weight>" 或 "<fen> <iccs> [weight]" 格式
      const inlineFenMatch = line.match(
        /([rnbakcpRNBAKCP1-9]+(?:\/[rnbakcpRNBAKCP1-9]+){9}\s+[wb](?:\s+-\s+-\s+\d+\s+\d+)?)/
      );
      if (inlineFenMatch && parseFenToPieces(inlineFenMatch[1])) {
        currentFen = inlineFenMatch[1];
      }
      const searchSlice = inlineFenMatch
        ? line.slice((inlineFenMatch.index || 0) + inlineFenMatch[1].length)
        : line;
      const iccsMatch = searchSlice.match(/\b([a-i][0-9][a-i][0-9])\b/i);
      if (iccsMatch) {
        const coords = iccsToMoveCoords(iccsMatch[1]);
        const parsedFen = parseFenToPieces(currentFen);
        if (coords && parsedFen) {
          const weightMatch = searchSlice
            .slice((iccsMatch.index || 0) + 4)
            .match(/\b(\d{1,5})\b/);
          const weight = weightMatch ? Math.max(1, Number(weightMatch[1])) : 100;
          const keyHex = computeXiangqiZobristKey(parsedFen.pieces, parsedFen.turn);
          appendEntry(keyHex, {
            from: coords.from,
            to: coords.to,
            weight,
          });
        }
      }
    }

    if (entryCount > 0) {
      return {
        dataset: {
          id: `ext-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          fileName,
          format,
          fileSizeBytes: byteLength,
          entryCount,
          positionCount: Object.keys(entriesByHash).length,
          loadedAt: new Date().toISOString(),
          entriesByHash,
          summaryNote: `明文开局表解析成功（${entryCount} 条着法 · ${Object.keys(entriesByHash).length} 个局面）`,
        },
      };
    }
  }

  // 路径 B：标准 16 字节定长二进制开局库记录 (Big-Endian 优先，自动兼容 Little-Endian)
  const view = new DataView(buffer);
  const tryRead16ByteRecords = (startOffset: number, littleEndian: boolean): number => {
    let valid = 0;
    const usableBytes = byteLength - startOffset;
    if (usableBytes < 16 || usableBytes % 16 !== 0) return 0;
    const count = Math.min(Math.floor(usableBytes / 16), 250000);
    for (let i = 0; i < count; i++) {
      const off = startOffset + i * 16;
      const key = view.getBigUint64(off, littleEndian);
      const rawMove = view.getUint16(off + 8, littleEndian);
      const weight = view.getUint16(off + 10, littleEndian);
      const coords = decode16BitBookMoveCandidates(rawMove);
      if (!coords) continue;
      const keyHex = key.toString(16).padStart(16, '0');
      appendEntry(keyHex, {
        from: coords.primary.from,
        to: coords.primary.to,
        ...(coords.alt ? { altFrom: coords.alt.from, altTo: coords.alt.to } : {}),
        weight: Math.max(1, weight),
      });
      valid += 1;
    }
    return valid;
  };

  let parsedModeNote = 'Polyglot 16B 二进制格式';
  let parsedValid = tryRead16ByteRecords(0, false);

  if (parsedValid === 0) {
    // 重试小端序或带 512B/64B 文件头的 .obk / .bin 记录
    Object.keys(entriesByHash).forEach((k) => delete entriesByHash[k]);
    entryCount = 0;
    parsedValid = tryRead16ByteRecords(0, true);
    if (parsedValid > 0) {
      parsedModeNote = '16B 小端序二进制开局库';
    }
  }

  // 路径 C：兵河 / 奇兵常见头部偏移兼容 (512 字节头 + 12/16 字节记录)
  if (parsedValid === 0 && format === 'obk' && byteLength > 528) {
    const headerOffset = 512;
    const rem = byteLength - headerOffset;
    if (rem % 16 === 0) {
      parsedValid = tryRead16ByteRecords(headerOffset, true);
      if (parsedValid > 0) {
        parsedModeNote = 'OBK 512B 头部 + 16B 记录';
      }
    }
    if (parsedValid === 0 && rem % 12 === 0) {
      const count = Math.min(Math.floor(rem / 12), 250000);
      for (let i = 0; i < count; i++) {
        const off = headerOffset + i * 12;
        const hash32 = view.getUint32(off, true);
        const rawMove = view.getUint16(off + 4, true);
        const score = view.getInt16(off + 6, true);
        const weight = view.getUint16(off + 8, true);
        const coords = decode16BitBookMoveCandidates(rawMove);
        if (!coords) continue;
        const keyHex = `obk32:${hash32.toString(16).padStart(8, '0')}`;
        appendEntry(keyHex, {
          from: coords.primary.from,
          to: coords.primary.to,
          ...(coords.alt ? { altFrom: coords.alt.from, altTo: coords.alt.to } : {}),
          weight: Math.max(1, weight || 10),
          note: score !== 0 ? `库分 ${score > 0 ? '+' : ''}${score}` : undefined,
        });
        parsedValid += 1;
      }
      if (parsedValid > 0) {
        parsedModeNote = 'OBK 512B 头部 + 12B 记录';
      }
    }
  }

  if (parsedValid === 0) {
    return {
      error: `未能从「${fileName}」解析出有效的象棋着法记录（文件可能已加密或使用私有厂商格式）。支持标准 Polyglot .bin 与未加密明文/定长 .obk。`,
    };
  }

  return {
    dataset: {
      id: `ext-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      fileName,
      format,
      fileSizeBytes: byteLength,
      entryCount: parsedValid,
      positionCount: Object.keys(entriesByHash).length,
      loadedAt: new Date().toISOString(),
      entriesByHash,
      summaryNote: `${parsedModeNote} · 共 ${parsedValid} 条着法 · ${Object.keys(entriesByHash).length} 个盘面`,
    },
  };
}

const SUPPORTED_OPENING_BOOK_EXT_RE = /\.(bin|obk)$/i;
const MAX_EXTERNAL_BOOK_BYTES = 20 * 1024 * 1024;

export async function parseExternalOpeningBookFile(
  file: File
): Promise<{ dataset: ExternalOpeningBookDataset; error?: undefined } | { dataset?: undefined; error: string }> {
  if (!SUPPORTED_OPENING_BOOK_EXT_RE.test(file.name)) {
    return {
      error: `不支持的开局库格式「${file.name}」，请选择 .bin 或 .obk 文件。`,
    };
  }
  if (file.size > MAX_EXTERNAL_BOOK_BYTES) {
    return {
      error: `开局库文件过大（${(file.size / (1024 * 1024)).toFixed(1)} MB），为避免界面卡顿，当前上限为 20 MB。`,
    };
  }
  const buf = await file.arrayBuffer();
  return parseExternalOpeningBookBuffer(buf, file.name);
}

export function lookupExternalOpeningBook(
  books: ExternalOpeningBookDataset[],
  pieces: Piece[],
  turn: Camp
): {
  moves: OpeningMoveStat[];
  isMirrored: boolean;
  matchedBookNames: string[];
} {
  if (books.length === 0) {
    return { moves: [], isMirrored: false, matchedBookNames: [] };
  }

  const exactHash = computeXiangqiZobristKey(pieces, turn);
  const mirroredPieces = mirrorPiecesHorizontally(pieces);
  const mirroredHash = computeXiangqiZobristKey(mirroredPieces, turn);

  const collectForHash = (targetHash: string, isMirrored: boolean) => {
    const merged = new Map<
      string,
      {
        from: Position;
        to: Position;
        weight: number;
        winPct?: number;
        drawPct?: number;
        lossPct?: number;
        note?: string;
      }
    >();
    const bookNames = new Set<string>();

    for (const book of books) {
      const list = book.entriesByHash[targetHash];
      if (!list || list.length === 0) continue;
      bookNames.add(book.fileName);
      for (const item of list) {
        const candidates: { from: Position; to: Position }[] = [
          {
            from: isMirrored ? mirrorPosHorizontally(item.from) : item.from,
            to: isMirrored ? mirrorPosHorizontally(item.to) : item.to,
          },
        ];
        if (item.altFrom && item.altTo) {
          candidates.push({
            from: isMirrored ? mirrorPosHorizontally(item.altFrom) : item.altFrom,
            to: isMirrored ? mirrorPosHorizontally(item.altTo) : item.altTo,
          });
        }

        let resolved: { from: Position; to: Position } | null = null;
        for (const cand of candidates) {
          const piece = getPieceAt(pieces, cand.from.row, cand.from.col);
          if (!piece || piece.camp !== turn) continue;
          const legal = getSafeLegalMovesForPiece(piece, pieces);
          if (legal.some((m) => m.row === cand.to.row && m.col === cand.to.col)) {
            resolved = cand;
            break;
          }
        }
        if (!resolved) continue;

        const key = `${resolved.from.row}${resolved.from.col}-${resolved.to.row}${resolved.to.col}`;
        const prev = merged.get(key);
        if (prev) {
          prev.weight += item.weight;
        } else {
          merged.set(key, {
            from: resolved.from,
            to: resolved.to,
            weight: item.weight,
            winPct: item.winPct,
            drawPct: item.drawPct,
            lossPct: item.lossPct,
            note: item.note,
          });
        }
      }
    }
    return { merged, bookNames: Array.from(bookNames) };
  };

  let isMirrored = false;
  let { merged, bookNames } = collectForHash(exactHash, false);
  if (merged.size === 0 && mirroredHash !== exactHash) {
    const mirrorHit = collectForHash(mirroredHash, true);
    if (mirrorHit.merged.size > 0) {
      merged = mirrorHit.merged;
      bookNames = mirrorHit.bookNames;
      isMirrored = true;
    }
  }

  if (merged.size === 0) {
    return { moves: [], isMirrored: false, matchedBookNames: [] };
  }

  const sorted = Array.from(merged.values()).sort((a, b) => b.weight - a.weight);
  const totalWeight = Math.max(
    1,
    sorted.reduce((sum, s) => sum + s.weight, 0)
  );

  const moves: OpeningMoveStat[] = sorted.map((item, idx) => {
    const piece = getPieceAt(pieces, item.from.row, item.from.col)!;
    const notation = formatChineseMoveNotation(piece, item.from, item.to);
    const pct = Math.max(1, Math.round((item.weight / totalWeight) * 100));
    const hasWin = typeof item.winPct === 'number' && Number.isFinite(item.winPct);
    const rWin = hasWin ? Math.max(0, Math.min(100, Math.round(item.winPct!))) : 0;
    const dWin = hasWin && typeof item.drawPct === 'number' ? Math.max(0, Math.min(100 - rWin, Math.round(item.drawPct))) : 0;
    const bWin = hasWin ? Math.max(0, 100 - rWin - dWin) : 0;
    return {
      from: item.from,
      to: item.to,
      notation,
      frequencyPct: pct,
      redWinPct: rWin,
      drawPct: dWin,
      blackWinPct: bWin,
      hasRealWinrate: hasWin,
      targetOpeningName: item.note
        ? `${bookNames[0] || '外挂库'} · ${item.note}`
        : `权重 ${item.weight} · ${bookNames.join(' / ')}`,
      badge: idx === 0 ? '主流' : '稳健',
    };
  });

  return { moves, isMirrored, matchedBookNames: bookNames };
}

// ==================== 3. 可选云库只读适配器（默认关闭，断网无影响） ====================

export interface CloudOpeningQueryResult {
  status: CloudBookStatus;
  moves: OpeningMoveStat[];
  message: string;
}

function buildCloudWinrateFields(
  winrateRaw: unknown,
  score: number | null,
  turn: Camp
): {
  redWinPct: number;
  drawPct: number;
  blackWinPct: number;
  hasRealWinrate: boolean;
  cloudScore?: number;
} {
  const parsedWr =
    typeof winrateRaw === 'number'
      ? winrateRaw
      : typeof winrateRaw === 'string' && winrateRaw.trim() !== ''
        ? Number.parseFloat(winrateRaw)
        : Number.NaN;
  const hasReal = Number.isFinite(parsedWr) && parsedWr >= 0 && parsedWr <= 100;
  if (hasReal) {
    const sidePct = Math.max(0, Math.min(100, Math.round(parsedWr)));
    const redWinPct = turn === 'red' ? sidePct : 100 - sidePct;
    const blackWinPct = 100 - redWinPct;
    return {
      redWinPct,
      drawPct: 0,
      blackWinPct,
      hasRealWinrate: true,
      ...(typeof score === 'number' && Number.isFinite(score) ? { cloudScore: score } : {}),
    };
  }
  return {
    redWinPct: 0,
    drawPct: 0,
    blackWinPct: 0,
    hasRealWinrate: false,
    ...(typeof score === 'number' && Number.isFinite(score) ? { cloudScore: score } : {}),
  };
}

export async function queryCloudOpeningBook(params: {
  enabled: boolean;
  fen: string;
  pieces: Piece[];
  turn: Camp;
  endpoint?: string;
  signal?: AbortSignal;
}): Promise<CloudOpeningQueryResult> {
  const { enabled, fen, pieces, turn, endpoint, signal } = params;
  if (!enabled) {
    return {
      status: 'disabled',
      moves: [],
      message: '公开云库查询默认关闭，您可在设置中心开启以获取云端参考着法。',
    };
  }

  const baseEndpoint = (endpoint || DEFAULT_CLOUD_BOOK_ENDPOINT).trim();
  if (!baseEndpoint) {
    return {
      status: 'error',
      moves: [],
      message: '未配置有效的云库查询地址。',
    };
  }
  try {
    const parsedEndpoint = new URL(baseEndpoint);
    const isDefaultEndpoint = baseEndpoint === DEFAULT_CLOUD_BOOK_ENDPOINT;
    if (parsedEndpoint.protocol !== 'https:' && !(isDefaultEndpoint && parsedEndpoint.protocol === 'http:')) {
      return {
        status: 'error',
        moves: [],
        message: '自定义云库地址仅支持 HTTPS 协议。',
      };
    }
  } catch {
    return {
      status: 'error',
      moves: [],
      message: '云库查询地址格式无效。',
    };
  }

  // 在桌面 Tauri 壳内且使用默认地址时优先走原生宿主 cloud_query，避免 CORS 受限
  if (isTauriRuntime() && baseEndpoint === DEFAULT_CLOUD_BOOK_ENDPOINT) {
    try {
      const dto = await cloudQuery(fen);
      if (signal?.aborted) {
        return { status: 'idle', moves: [], message: '' };
      }
      if (!dto) {
        return {
          status: 'error',
          moves: [],
          message: '云库请求失败或网络不可达（本地开局库与外挂库照常可用）。',
        };
      }
      if (dto.status !== 'ok' || !dto.moves?.length) {
        return {
          status: 'empty',
          moves: [],
          message: '云库暂未收录当前局面，可切换「内置库」或使用主引擎推演。',
        };
      }
      const parsedMoves: OpeningMoveStat[] = [];
      for (let idx = 0; idx < dto.moves.length; idx++) {
        const item = dto.moves[idx];
        const coords = iccsToMoveCoords(item.uci || '');
        if (!coords) continue;
        const piece = getPieceAt(pieces, coords.from.row, coords.from.col);
        if (!piece || piece.camp !== turn) continue;
        const legal = getSafeLegalMovesForPiece(piece, pieces);
        if (!legal.some((m) => m.row === coords.to.row && m.col === coords.to.col)) continue;
        const score =
          typeof item.score === 'number' && Number.isFinite(item.score) ? item.score : null;
        const winFields = buildCloudWinrateFields(item.winrate, score, turn);
        parsedMoves.push({
          from: coords.from,
          to: coords.to,
          notation: formatChineseMoveNotation(piece, coords.from, coords.to),
          frequencyPct: 0,
          ...winFields,
          targetOpeningName:
            score !== null
              ? `云库分值 ${score > 0 ? `+${score}` : score}`
              : '云库推荐招法',
          badge: idx === 0 ? '主流' : score !== null && score >= 25 ? '激烈' : '稳健',
        });
      }
      if (parsedMoves.length === 0) {
        return {
          status: 'empty',
          moves: [],
          message: '云库未返回当前盘面有效合法招法。',
        };
      }
      return {
        status: 'ready',
        moves: parsedMoves,
        message: `已获取云库 ${parsedMoves.length} 步实时推荐招法`,
      };
    } catch {
      return {
        status: 'error',
        moves: [],
        message: '当前处于离线或云库连接受限状态（本地开局库与外挂库照常可用）。',
      };
    }
  }

  const sep = baseEndpoint.includes('?') ? '&' : '?';
  const requestUrl = `${baseEndpoint}${sep}action=queryall&board=${encodeURIComponent(fen)}`;

  const timeoutController = new AbortController();
  const timeoutId = globalThis.setTimeout(() => timeoutController.abort(), 4500);
  const onParentAbort = () => timeoutController.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const resp = await fetch(requestUrl, {
      method: 'GET',
      signal: timeoutController.signal,
    });
    if (!resp.ok) {
      return {
        status: 'error',
        moves: [],
        message: `云库响应异常 (${resp.status})，离线本地开局库与外挂库照常可用。`,
      };
    }

    const rawText = (await resp.text()).trim();
    if (!rawText || rawText === 'unknown' || rawText === 'nobestmove' || rawText === 'invalid board') {
      return {
        status: 'empty',
        moves: [],
        message: '云库暂未收录当前局面，可切换「内置库」或使用主引擎推演。',
      };
    }

    const parsedMoves: OpeningMoveStat[] = [];
    // 兼容 JSON 格式与 ChessDB 标准文本格式 ("move:h2e2,score:32,rank:2,winrate:54.2|...")
    if (rawText.startsWith('{') || rawText.startsWith('[')) {
      const json = JSON.parse(rawText) as {
        moves?: { move?: string; iccs?: string; score?: number; winrate?: number | string; note?: string }[];
      };
      const items = Array.isArray(json) ? json : json.moves || [];
      items.forEach((item, idx) => {
        const iccs = item.move || item.iccs || '';
        const coords = iccsToMoveCoords(iccs);
        if (!coords) return;
        const piece = getPieceAt(pieces, coords.from.row, coords.from.col);
        if (!piece || piece.camp !== turn) return;
        const legal = getSafeLegalMovesForPiece(piece, pieces);
        if (!legal.some((m) => m.row === coords.to.row && m.col === coords.to.col)) return;
        const score = typeof item.score === 'number' && Number.isFinite(item.score) ? item.score : null;
        const winFields = buildCloudWinrateFields(item.winrate, score, turn);
        parsedMoves.push({
          from: coords.from,
          to: coords.to,
          notation: formatChineseMoveNotation(piece, coords.from, coords.to),
          frequencyPct: 0,
          ...winFields,
          targetOpeningName: `${score !== null ? `云库分值 ${score > 0 ? `+${score}` : score}` : '云库招法'}${item.note ? ` · ${item.note}` : ''}`,
          badge: idx === 0 ? '主流' : score !== null && score >= 25 ? '激烈' : '稳健',
        });
      });
    } else {
      const segments = rawText.split('|').slice(0, 10);
      segments.forEach((seg, idx) => {
        const fields: Record<string, string> = {};
        seg.split(',').forEach((pair) => {
          const colonIdx = pair.indexOf(':');
          if (colonIdx > 0) {
            fields[pair.slice(0, colonIdx).trim()] = pair.slice(colonIdx + 1).trim();
          }
        });
        const coords = iccsToMoveCoords(fields.move || '');
        if (!coords) return;
        const piece = getPieceAt(pieces, coords.from.row, coords.from.col);
        if (!piece || piece.camp !== turn) return;
        const legal = getSafeLegalMovesForPiece(piece, pieces);
        if (!legal.some((m) => m.row === coords.to.row && m.col === coords.to.col)) return;

        const scoreParsed = fields.score !== undefined ? Number(fields.score) : Number.NaN;
        const score = Number.isFinite(scoreParsed) ? scoreParsed : null;
        const rank = Number(fields.rank) || 0;
        const winFields = buildCloudWinrateFields(fields.winrate, score, turn);
        parsedMoves.push({
          from: coords.from,
          to: coords.to,
          notation: formatChineseMoveNotation(piece, coords.from, coords.to),
          frequencyPct: 0,
          ...winFields,
          targetOpeningName: `${score !== null ? `云库评估 ${score > 0 ? `+${score}` : score}` : '云库招法'}${fields.note ? ` · ${fields.note}` : ''}`,
          badge: rank >= 2 || idx === 0 ? '主流' : score !== null && score > 20 ? '激烈' : '稳健',
        });
      });
    }

    if (parsedMoves.length === 0) {
      return {
        status: 'empty',
        moves: [],
        message: '云库未返回当前盘面有效合法招法。',
      };
    }

    return {
      status: 'ready',
      moves: parsedMoves,
      message: `已获取云库 ${parsedMoves.length} 步实时推荐招法`,
    };
  } catch {
    return {
      status: 'error',
      moves: [],
      message: '当前处于离线或云库连接受限状态（本地开局库与外挂库照常可用）。',
    };
  } finally {
    globalThis.clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onParentAbort);
  }
}
