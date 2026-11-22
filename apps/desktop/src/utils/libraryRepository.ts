import { accuracyFromQualities, INITIAL_FEN } from '../constants/xiangqiConstants';
import {
  BatchImportOutcome,
  Camp,
  CompactLibraryMove,
  LibraryFolder,
  LibraryGameItem,
  MaterialFilterId,
  MaterialFilterSpec,
  MistakeCardItem,
  MoveRecord,
  Piece,
  PieceType,
  Position,
} from '../types/xiangqi';
import { parseImportedGameFile } from './fileImportExport';
import {
  readStoredFolders,
  readStoredLibraryGames,
  readStoredMistakeCards,
  writeStoredFolders,
  writeStoredLibraryGames,
  writeStoredMistakeCards,
} from './storage';
import {
  createInitialPieces,
  getPieceAt,
  getPositionKeyFromPieces,
  getSafeLegalMovesForPiece,
  parseFenToPieces,
  piecesToFen,
  replayCompactMoves,
} from './xiangqiRules';

/**
 * 正式版 Tauri Desktop SQLite 建表契约（Local-First + 登录后云端 DB 增量同步）
 * 当前浏览器 UI 原型阶段由 WebPrototypeLibraryRepository 透明承接，
 * 迁移 Tauri 时仅需新增 TauriSqliteLibraryRepository 实现相同 LibraryRepository 接口即可。
 */
export const TAURI_SQLITE_DDL = `
CREATE TABLE IF NOT EXISTS library_folders (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('system', 'custom')),
  parent_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  sync_status TEXT NOT NULL DEFAULT 'local-only'
);

CREATE TABLE IF NOT EXISTS library_games (
  id TEXT PRIMARY KEY,
  red_player TEXT NOT NULL,
  black_player TEXT NOT NULL,
  event TEXT NOT NULL,
  date TEXT NOT NULL,
  result TEXT NOT NULL,
  opening TEXT NOT NULL,
  plies_count INTEGER NOT NULL,
  accuracy_red REAL NOT NULL,
  accuracy_black REAL NOT NULL,
  is_favorite INTEGER NOT NULL DEFAULT 0,
  category TEXT NOT NULL,
  description TEXT,
  fen TEXT,
  base_fen TEXT,
  moves_json TEXT,
  move_tree_json TEXT,
  tags_json TEXT,
  fingerprint TEXT,
  material_signature TEXT,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  sync_status TEXT NOT NULL DEFAULT 'local-only'
);

CREATE INDEX IF NOT EXISTS idx_library_games_fingerprint ON library_games(fingerprint);
CREATE INDEX IF NOT EXISTS idx_library_games_material ON library_games(material_signature);

CREATE TABLE IF NOT EXISTS game_folder_links (
  game_id TEXT NOT NULL,
  folder_id TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (game_id, folder_id)
);

CREATE TABLE IF NOT EXISTS mistake_cards (
  id TEXT PRIMARY KEY,
  source_game_id TEXT,
  source_label TEXT NOT NULL,
  fen TEXT NOT NULL,
  wrong_move_json TEXT NOT NULL,
  best_move_json TEXT NOT NULL,
  quality TEXT NOT NULL CHECK(quality IN ('缓', '败')),
  score_drop REAL NOT NULL,
  opening_tag TEXT NOT NULL,
  comment TEXT,
  review_count INTEGER NOT NULL DEFAULT 0,
  mastered INTEGER NOT NULL DEFAULT 0,
  last_reviewed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  sync_status TEXT NOT NULL DEFAULT 'local-only'
);

CREATE TABLE IF NOT EXISTS position_index (
  position_key TEXT NOT NULL,
  is_mirrored INTEGER NOT NULL DEFAULT 0,
  game_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  ply INTEGER NOT NULL,
  PRIMARY KEY (position_key, is_mirrored, game_id, node_id)
);
`.trim();

export const DEFAULT_SYSTEM_FOLDERS: LibraryFolder[] = [
  { id: 'all', name: '全部对局', kind: 'system', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
  { id: 'favorite', name: '我的收藏', kind: 'system', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
  { id: 'mistakes', name: '错题局面库', kind: 'system', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
  { id: 'master', name: '现代名局', kind: 'system', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
  { id: 'ancient', name: '古谱名局', kind: 'system', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
  { id: 'endgame', name: '残局排局', kind: 'system', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
  { id: 'opening', name: '开局定式', kind: 'system', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
  { id: 'user', name: '自存对局', kind: 'system', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' },
];

export interface LibraryRepository {
  loadGames(): LibraryGameItem[];
  saveGames(games: LibraryGameItem[]): void;
  loadCustomFolders(): LibraryFolder[];
  saveCustomFolders(folders: LibraryFolder[]): void;
  loadMistakeCards(): MistakeCardItem[];
  saveMistakeCards(cards: MistakeCardItem[]): void;
}

class WebPrototypeLibraryRepository implements LibraryRepository {
  loadGames(): LibraryGameItem[] {
    return readStoredLibraryGames();
  }

  saveGames(games: LibraryGameItem[]): void {
    writeStoredLibraryGames(games);
  }

  loadCustomFolders(): LibraryFolder[] {
    return readStoredFolders();
  }

  saveCustomFolders(folders: LibraryFolder[]): void {
    writeStoredFolders(folders);
  }

  loadMistakeCards(): MistakeCardItem[] {
    return readStoredMistakeCards();
  }

  saveMistakeCards(cards: MistakeCardItem[]): void {
    writeStoredMistakeCards(cards);
  }
}

export const activeLibraryRepository: LibraryRepository = new WebPrototypeLibraryRepository();

const PIECE_ORDER: PieceType[] = ['chariot', 'horse', 'cannon', 'advisor', 'elephant', 'soldier'];
const PIECE_CODES: Record<PieceType, string> = {
  general: 'K',
  chariot: 'R',
  horse: 'H',
  cannon: 'C',
  advisor: 'A',
  elephant: 'E',
  soldier: 'P',
};

export function computeMaterialSignature(pieces: Piece[]): string {
  const red: Record<PieceType, number> = {
    general: 0,
    chariot: 0,
    horse: 0,
    cannon: 0,
    advisor: 0,
    elephant: 0,
    soldier: 0,
  };
  const black: Record<PieceType, number> = {
    general: 0,
    chariot: 0,
    horse: 0,
    cannon: 0,
    advisor: 0,
    elephant: 0,
    soldier: 0,
  };
  for (const p of pieces) {
    if (p.camp === 'red') red[p.type]++;
    else black[p.type]++;
  }
  const formatCamp = (counts: Record<PieceType, number>) =>
    PIECE_ORDER.filter((t) => counts[t] > 0)
      .map((t) => `${PIECE_CODES[t]}${counts[t]}`)
      .join('');
  return `r:${formatCamp(red) || 'K'}|b:${formatCamp(black) || 'K'}`;
}

export const MATERIAL_FILTERS: MaterialFilterSpec[] = [
  { id: 'all', label: '全子力', description: '不限制盘面剩余子力类型' },
  { id: 'symmetric-full', label: '开中局全子', description: '双方车马炮大子齐全的开局或全子对攻' },
  { id: 'chariot-horse-cannon', label: '车马炮混战', description: '一方含车马炮且进入减子中残局' },
  { id: 'chariot-horse', label: '车马残型', description: '含车马无炮的典型协调攻杀残局' },
  { id: 'chariot-cannon', label: '车炮残型', description: '含车炮无马的借将炮杀残型' },
  { id: 'single-chariot', label: '单车类残局', description: '双方最多各一车的小子配合残局' },
  { id: 'horse-cannon', label: '马炮无车残局', description: '无车纯马炮兵残局纠缠' },
  { id: 'pawn-endgame', label: '纯兵卒残局', description: '无车马炮的纯兵卒及仕相巧胜残局' },
];

interface ParsedMaterialSide {
  R: number;
  H: number;
  C: number;
  A: number;
  E: number;
  P: number;
}

function parseMaterialSide(token: string): ParsedMaterialSide {
  const res: ParsedMaterialSide = { R: 0, H: 0, C: 0, A: 0, E: 0, P: 0 };
  const regex = /([RHCAEP])(\d+)/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(token)) !== null) {
    const code = m[1] as keyof ParsedMaterialSide;
    res[code] = Number(m[2]) || 0;
  }
  return res;
}

function parseMaterialSignatureSides(sig: string): {
  red: ParsedMaterialSide;
  black: ParsedMaterialSide;
} {
  const [rPart = '', bPart = ''] = sig.split('|');
  return {
    red: parseMaterialSide(rPart.replace(/^r:/, '')),
    black: parseMaterialSide(bPart.replace(/^b:/, '')),
  };
}

const gameMaterialSigCache = new WeakMap<LibraryGameItem, string>();

export function getGameMaterialSignature(game: LibraryGameItem): string {
  if (game.materialSignature && game.materialSignature.includes('|')) {
    return game.materialSignature;
  }
  const cached = gameMaterialSigCache.get(game);
  if (cached) return cached;

  let sig = '';
  if (game.category === 'endgame') {
    const parsedBase = parseFenToPieces(game.baseFen || game.fen || INITIAL_FEN);
    if (parsedBase) {
      sig = computeMaterialSignature(parsedBase.pieces);
    }
  }
  if (!sig) {
    const stages = computeGamePreviewStages(game);
    sig = computeMaterialSignature(stages.final.pieces);
  }
  gameMaterialSigCache.set(game, sig);
  return sig;
}

export function matchesMaterialFilter(
  game: LibraryGameItem,
  filterId: MaterialFilterId
): boolean {
  if (filterId === 'all') return true;
  const sig = getGameMaterialSignature(game);
  const { red, black } = parseMaterialSignatureSides(sig);
  const redMajors = red.R + red.H + red.C;
  const blackMajors = black.R + black.H + black.C;
  const totalPieces =
    2 +
    red.R + red.H + red.C + red.A + red.E + red.P +
    black.R + black.H + black.C + black.A + black.E + black.P;

  switch (filterId) {
    case 'symmetric-full':
      return redMajors >= 5 && blackMajors >= 5;
    case 'chariot-horse-cannon':
      return (
        totalPieces <= 26 &&
        ((red.R >= 1 && red.H >= 1 && red.C >= 1) ||
          (black.R >= 1 && black.H >= 1 && black.C >= 1))
      );
    case 'chariot-horse':
      return (
        (red.R >= 1 && red.H >= 1 && red.C === 0) ||
        (black.R >= 1 && black.H >= 1 && black.C === 0)
      );
    case 'chariot-cannon':
      return (
        (red.R >= 1 && red.C >= 1 && red.H === 0) ||
        (black.R >= 1 && black.C >= 1 && black.H === 0)
      );
    case 'single-chariot':
      return (
        (red.R === 1 || black.R === 1) &&
        red.R <= 1 &&
        black.R <= 1 &&
        red.H + red.C + black.H + black.C <= 2
      );
    case 'horse-cannon':
      return red.R === 0 && black.R === 0 && red.H + red.C + black.H + black.C >= 1;
    case 'pawn-endgame':
      return redMajors === 0 && blackMajors === 0;
    default:
      return true;
  }
}

export function formatMaterialSummaryLabel(game: LibraryGameItem): string {
  const sig = getGameMaterialSignature(game);
  const { red, black } = parseMaterialSignatureSides(sig);
  const describeSide = (s: ParsedMaterialSide): string => {
    const parts: string[] = [];
    if (s.R > 0) parts.push(`${s.R === 2 ? '双' : s.R === 1 ? '' : s.R}车`);
    if (s.H > 0) parts.push(`${s.H === 2 ? '双' : s.H === 1 ? '' : s.H}马`);
    if (s.C > 0) parts.push(`${s.C === 2 ? '双' : s.C === 1 ? '' : s.C}炮`);
    if (s.P > 0) parts.push(`${s.P}兵`);
    return parts.join('') || '纯仕相';
  };
  return `红${describeSide(red)} · 黑${describeSide(black)}`;
}

function getMainlineCoordSequence(game: LibraryGameItem): string[] {
  if (game.movesData && game.movesData.length > 0) {
    return game.movesData.map(
      (m) => `${m.from.row}${m.from.col}-${m.to.row}${m.to.col}`
    );
  }
  if (game.moveTree && game.moveTree.nodes) {
    const seq: string[] = [];
    let nextId = game.moveTree.rootChildrenIds?.[0];
    const visited = new Set<string>();
    while (nextId && !visited.has(nextId)) {
      visited.add(nextId);
      const node = game.moveTree.nodes[nextId];
      if (!node) break;
      seq.push(`${node.from.row}${node.from.col}-${node.to.row}${node.to.col}`);
      nextId = node.childrenIds?.[0];
    }
    return seq;
  }
  return [];
}

export function computeLibraryGameFingerprint(game: LibraryGameItem): string {
  if (game.fingerprint && game.fingerprint.length > 0) {
    return game.fingerprint;
  }
  const sourceFen = game.baseFen || game.fen || INITIAL_FEN;
  const parsed = parseFenToPieces(sourceFen);
  const posKey = parsed
    ? getPositionKeyFromPieces(parsed.pieces, parsed.turn)
    : sourceFen.trim();
  const seq = getMainlineCoordSequence(game);
  if (seq.length === 0) {
    return `fen:${posKey}`;
  }
  return `seq:${posKey}|${seq.join(',')}`;
}

export interface GamePreviewSnapshot {
  pieces: Piece[];
  turn: Camp;
  ply: number;
  highlightFrom?: Position;
  highlightTo?: Position;
}

export interface GamePreviewStages {
  opening: GamePreviewSnapshot;
  keyMoment: GamePreviewSnapshot;
  final: GamePreviewSnapshot;
}

export function computeGamePreviewStages(
  game: LibraryGameItem,
  targetPly?: number
): GamePreviewStages {
  const sourceFen = game.baseFen || game.fen || INITIAL_FEN;
  const parsed = parseFenToPieces(sourceFen);
  const basePieces = parsed ? parsed.pieces : createInitialPieces('even');
  const baseTurn: Camp = parsed ? parsed.turn : 'red';

  const opening: GamePreviewSnapshot = {
    pieces: basePieces,
    turn: baseTurn,
    ply: 0,
  };

  let moves: MoveRecord[] = [];
  if (game.movesData && game.movesData.length > 0) {
    moves = replayCompactMoves(basePieces, game.movesData, baseTurn).moves;
  } else if (game.moveTree && game.moveTree.nodes) {
    const compactMoves: CompactLibraryMove[] = [];
    let nextId = game.moveTree.rootChildrenIds?.[0];
    const visited = new Set<string>();
    while (nextId && !visited.has(nextId)) {
      visited.add(nextId);
      const node = game.moveTree.nodes[nextId];
      if (!node) break;
      compactMoves.push({
        from: node.from,
        to: node.to,
        evalScore: node.evalScore,
        quality: node.quality,
        nag: node.nag,
        comment: node.comment,
      });
      nextId = node.childrenIds?.[0];
    }
    if (compactMoves.length > 0) {
      moves = replayCompactMoves(basePieces, compactMoves, baseTurn).moves;
    }
  }

  if (moves.length === 0) {
    return {
      opening,
      keyMoment: opening,
      final: opening,
    };
  }

  const lastMove = moves[moves.length - 1];
  const final: GamePreviewSnapshot = {
    pieces: lastMove.piecesSnapshot,
    turn: lastMove.piece.camp === 'red' ? 'black' : 'red',
    ply: moves.length,
    highlightFrom: lastMove.from,
    highlightTo: lastMove.to,
  };

  let resolvedKeyPly =
    typeof targetPly === 'number' && targetPly >= 0
      ? Math.min(moves.length, targetPly)
      : -1;

  if (resolvedKeyPly < 0) {
    const firstMistakeIdx = moves.findIndex(
      (m) => m.quality === '败' || m.quality === '缓' || m.quality === '妙' || Boolean(m.comment)
    );
    if (firstMistakeIdx >= 0) {
      resolvedKeyPly = firstMistakeIdx + 1;
    } else {
      resolvedKeyPly = Math.max(1, Math.min(moves.length, Math.ceil(moves.length * 0.5)));
    }
  }

  if (resolvedKeyPly === 0) {
    return {
      opening,
      keyMoment: opening,
      final,
    };
  }

  const keyRec = moves[resolvedKeyPly - 1] || lastMove;
  return {
    opening,
    keyMoment: {
      pieces: keyRec.piecesSnapshot,
      turn: keyRec.piece.camp === 'red' ? 'black' : 'red',
      ply: keyRec.ply,
      highlightFrom: keyRec.from,
      highlightTo: keyRec.to,
    },
    final,
  };
}

export async function extractBatchLibraryGamesFromFiles(
  files: File[],
  existingGames: LibraryGameItem[],
  targetFolderId?: string | null
): Promise<BatchImportOutcome> {
  const knownFingerprints = new Set<string>(
    existingGames.map((g) => computeLibraryGameFingerprint(g))
  );
  const addedGames: LibraryGameItem[] = [];
  let skippedDuplicateCount = 0;
  const failedFiles: { fileName: string; reason: string }[] = [];
  const nowIso = new Date().toISOString();
  const assignFolder =
    targetFolderId && targetFolderId.startsWith('folder-') ? [targetFolderId] : undefined;

  for (let idx = 0; idx < files.length; idx++) {
    const file = files[idx];
    const outcome = await parseImportedGameFile(file);
    if (outcome.kind === 'error') {
      failedFiles.push({ fileName: file.name, reason: outcome.error });
      continue;
    }

    if (outcome.kind === 'library-backup') {
      for (const rawItem of outcome.games) {
        const fp = computeLibraryGameFingerprint(rawItem);
        if (knownFingerprints.has(fp)) {
          skippedDuplicateCount++;
          continue;
        }
        knownFingerprints.add(fp);
        const parsedBase = parseFenToPieces(rawItem.baseFen || rawItem.fen || INITIAL_FEN);
        const item: LibraryGameItem = {
          ...rawItem,
          id: `${rawItem.id}-imp-${Date.now()}-${idx}`,
          fingerprint: fp,
          materialSignature:
            rawItem.materialSignature ||
            (parsedBase ? computeMaterialSignature(parsedBase.pieces) : undefined),
          ...(assignFolder
            ? {
                folderIds: Array.from(new Set([...(rawItem.folderIds || []), ...assignFolder])),
              }
            : {}),
          updatedAt: nowIso,
          syncStatus: 'local-only',
        };
        addedGames.push(item);
      }
      continue;
    }

    const s = outcome.session;
    const baseFenStr = piecesToFen(s.basePieces, s.baseTurn);
    const finalFenStr = piecesToFen(s.finalPieces, s.finalTurn);
    const compactMoves: CompactLibraryMove[] = s.moves.map((m) => ({
      from: { ...m.from },
      to: { ...m.to },
      evalScore: m.evalScore,
      quality: m.quality,
      ...(m.nag ? { nag: m.nag } : {}),
      ...(m.comment ? { comment: m.comment } : {}),
      ...(m.annotations ? { annotations: m.annotations } : {}),
    }));

    const redMoves = s.moves.filter((m) => m.piece.camp === 'red');
    const blackMoves = s.moves.filter((m) => m.piece.camp === 'black');
    const accuracyRed = accuracyFromQualities(redMoves.map((m) => m.quality)) ?? 0;
    const accuracyBlack = accuracyFromQualities(blackMoves.map((m) => m.quality)) ?? 0;

    const cleanName = file.name.replace(/\.(pgn|xqf|fen|txt)$/i, '').trim();
    const candidate: LibraryGameItem = {
      id: `imp-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      redPlayer: s.metadata.redPlayer || '红方',
      blackPlayer: s.metadata.blackPlayer || '黑方',
      event: s.metadata.event || `批量导入 (${s.format.toUpperCase()})`,
      date: s.metadata.date || nowIso.slice(0, 10),
      result: s.metadata.result || '进行中',
      opening: s.metadata.opening || cleanName || '导入对局',
      pliesCount: compactMoves.length,
      accuracyRed,
      accuracyBlack,
      isFavorite: false,
      category: 'user',
      description: `导入自 ${file.name}`,
      baseFen: baseFenStr,
      fen: finalFenStr,
      movesData: compactMoves,
      ...(s.moveTree ? { moveTree: s.moveTree } : {}),
      ...(assignFolder ? { folderIds: assignFolder } : {}),
      materialSignature: computeMaterialSignature(s.finalPieces),
      updatedAt: nowIso,
      syncStatus: 'local-only',
    };
    const fp = computeLibraryGameFingerprint(candidate);
    if (knownFingerprints.has(fp)) {
      skippedDuplicateCount++;
      continue;
    }
    knownFingerprints.add(fp);
    candidate.fingerprint = fp;
    addedGames.push(candidate);
  }

  return {
    addedGames,
    addedCount: addedGames.length,
    skippedDuplicateCount,
    failedFiles,
  };
}

export function computeMistakeDedupKey(
  fen: string,
  wrongFrom: Position,
  wrongTo: Position,
  bestFrom: Position,
  bestTo: Position
): string {
  return `${fen}|w:${wrongFrom.row}${wrongFrom.col}-${wrongTo.row}${wrongTo.col}|b:${bestFrom.row}${bestFrom.col}-${bestTo.row}${bestTo.col}`;
}

export function createMistakeCardFromMove(params: {
  move: MoveRecord;
  prevEvalScore: number;
  fenBeforeMove: string;
  sourceGameId?: string | null;
  sourceLabel: string;
  openingTag: string;
}): MistakeCardItem | null {
  const { move, prevEvalScore, fenBeforeMove, sourceGameId, sourceLabel, openingTag } = params;
  if (!move.bestFrom || !move.bestTo || !move.bestAlternative) return null;
  const quality: '缓' | '败' = move.quality === '败' ? '败' : '缓';
  const evalVal = typeof move.evalScore === 'number' ? move.evalScore : prevEvalScore;
  const rawDrop =
    move.piece.camp === 'red'
      ? Math.max(0, prevEvalScore - evalVal)
      : Math.max(0, evalVal - prevEvalScore);
  const nowIso = new Date().toISOString();

  return {
    id: `mistake-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    sourceGameId: sourceGameId ?? null,
    sourceLabel,
    fen: fenBeforeMove,
    wrongMove: {
      from: { ...move.from },
      to: { ...move.to },
      notation: move.notation,
    },
    bestMove: {
      from: { ...move.bestFrom },
      to: { ...move.bestTo },
      notation: move.bestAlternative,
    },
    quality,
    scoreDrop: Number(Math.max(0.4, rawDrop).toFixed(2)),
    openingTag: openingTag || '中局战术',
    ...(move.comment ? { comment: move.comment } : {}),
    reviewCount: 0,
    mastered: false,
    lastReviewedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    syncStatus: 'local-only',
  };
}

/**
 * 解析错题卡片盘面与执子方：以参考正着/误着起始棋子的真实阵营为准，
 * 避免历史数据 FEN 缺省或写错行棋方导致盲测时无法选中己方棋子。
 */
export function resolveMistakeCardBoardState(card: MistakeCardItem): {
  pieces: Piece[];
  turn: Camp;
  bestMoveLegal: boolean;
} | null {
  const parsed = parseFenToPieces(card.fen);
  if (!parsed) return null;
  const bestPiece = getPieceAt(parsed.pieces, card.bestMove.from.row, card.bestMove.from.col);
  const wrongPiece = getPieceAt(parsed.pieces, card.wrongMove.from.row, card.wrongMove.from.col);
  const turn: Camp = bestPiece?.camp ?? wrongPiece?.camp ?? parsed.turn;
  const bestMoveLegal = Boolean(
    bestPiece &&
      bestPiece.camp === turn &&
      getSafeLegalMovesForPiece(bestPiece, parsed.pieces).some(
        (m) => m.row === card.bestMove.to.row && m.col === card.bestMove.to.col,
      ),
  );
  return { pieces: parsed.pieces, turn, bestMoveLegal };
}
