import { accuracyFromQualities, INITIAL_FEN } from '../constants/xiangqiConstants';
import { INITIAL_LIBRARY_GAMES } from '../data/catalogRegistry';
import type {
  GameRecord,
  GameSummaryRecord,
  GameUpsertPayload,
  PositionSearchHitDto,
} from '../engineBridge';
import { campFromFen, moveToUci, parseUciMove } from '../fenAdapter';
import { parseReviewJson } from '../gameReview';
import type { PlayDifficultyId } from '../playVsEngine';
import { resultToPgnToken } from '../sessionLoad';
import type {
  Camp,
  CompactLibraryMove,
  CompactMoveTree,
  GameTerminalState,
  LibraryGameItem,
  MoveQuality,
  Piece,
} from '../types/xiangqi';
import { computeMaterialSignature } from '../utils/libraryRepository';
import { rustMoveTreeToCompact } from './moveTree';
import {
  createInitialPieces,
  hasAnyLegalMoves,
  isCampInCheck,
  parseFenToPieces,
  piecesToFen,
  replayCompactMoves,
} from '../utils/xiangqiRules';

export function skillTierToPlayDifficulty(tier: string): PlayDifficultyId {
  switch (tier) {
    case 'scholar':
    case 'beginner':
      return 'beginner';
    case 'novice':
      return 'novice';
    case 'strategist':
    case 'amateur':
      return 'amateur';
    case 'advanced':
      return 'advanced';
    case 'grandmaster':
    case 'expert':
      return 'expert';
    case 'deity':
    case 'master':
      return 'master';
    default:
      return 'amateur';
  }
}

export function skillTierLabel(tier: string): string {
  switch (tier) {
    case 'scholar':
    case 'beginner':
      return '入门';
    case 'novice':
      return '新手';
    case 'strategist':
    case 'amateur':
      return '业余';
    case 'advanced':
      return '进阶';
    case 'grandmaster':
    case 'expert':
      return '大师';
    case 'deity':
    case 'master':
      return '满力';
    default:
      return '业余';
  }
}

export function detectTerminal(board: Piece[], side: Camp): GameTerminalState | null {
  if (hasAnyLegalMoves(board, side)) return null;
  const winner: Camp = side === 'red' ? 'black' : 'red';
  return {
    kind: isCampInCheck(board, side) ? 'checkmate' : 'stalemate',
    winner,
    loser: side,
  };
}

const BUILTIN_GAME_ID_SET = new Set(INITIAL_LIBRARY_GAMES.map((g) => g.id));

export function isBuiltinGameId(id: string): boolean {
  return BUILTIN_GAME_ID_SET.has(id);
}

function safeParseJson<T>(raw: string | undefined): T | undefined {
  if (!raw || !raw.trim()) return undefined;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

function safeParseCompactMoveTree(raw: string | undefined): CompactMoveTree | undefined {
  const parsed = safeParseJson<Record<string, unknown>>(raw);
  if (!parsed || typeof parsed !== 'object') return undefined;
  if ('root_id' in parsed && Array.isArray(parsed.nodes)) {
    return rustMoveTreeToCompact(parsed);
  }
  if (
    'nodes' in parsed &&
    parsed.nodes &&
    typeof parsed.nodes === 'object' &&
    !Array.isArray(parsed.nodes)
  ) {
    return parsed as unknown as CompactMoveTree;
  }
  return undefined;
}

function normalizeTimestampIso(raw: number | undefined): string | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return undefined;
  }
  const ms = raw < 1e11 ? raw * 1000 : raw;
  return new Date(ms).toISOString();
}

export function gameSummaryToLibraryItem(rec: GameSummaryRecord): LibraryGameItem {
  return gameRecordToLibraryItem({ ...rec, reviewJson: '', treeJson: '' });
}

export function gameRecordToLibraryItem(rec: GameRecord): LibraryGameItem {
  const resultRaw = (rec.result || '*').trim();
  let result: LibraryGameItem['result'] = '进行中';
  if (resultRaw === '1-0' || resultRaw.includes('红')) result = '红胜';
  else if (resultRaw === '0-1' || resultRaw.includes('黑')) result = '黑胜';
  else if (resultRaw === '1/2-1/2' || resultRaw.includes('和')) result = '和棋';

  const headers = rec.headers || {};
  const opening = headers.Opening || headers.opening || '';
  const storedMovesData = safeParseJson<CompactLibraryMove[]>(headers['X-XiangqiX-MovesData']);
  const uciMovesData: CompactLibraryMove[] = (rec.movesUci || '')
    .split(/\s+/)
    .map((uci) => uci.trim())
    .filter(Boolean)
    .map((uci) => {
      const parsed = parseUciMove(uci);
      return parsed ? { from: parsed.from, to: parsed.to } : null;
    })
    .filter((m): m is CompactLibraryMove => m !== null);
  const movesData =
    Array.isArray(storedMovesData) && storedMovesData.length > 0
      ? storedMovesData
      : uciMovesData;

  const moveTree =
    safeParseCompactMoveTree(rec.treeJson) ||
    safeParseCompactMoveTree(headers['X-XiangqiX-MoveTree']);
  const folderIds = safeParseJson<string[]>(headers['X-XiangqiX-Folders']);
  const tags = safeParseJson<string[]>(headers['X-XiangqiX-Tags']);
  const description = headers['X-XiangqiX-Description'];
  const rawCategory = headers['X-XiangqiX-Category'] as LibraryGameItem['category'] | undefined;
  const category: LibraryGameItem['category'] =
    rawCategory || (rec.source === 'history' ? 'recent' : 'user');

  const baseFenStr = rec.startFen || INITIAL_FEN;
  const storedFinalFen = headers['X-XiangqiX-FinalFen'];
  const storedMaterial = safeParseJson<LibraryGameItem['materialSignature']>(
    headers['X-XiangqiX-Material'],
  );
  let finalFen = storedFinalFen || baseFenStr;
  let materialSignature = storedMaterial;
  if (!storedFinalFen || !materialSignature) {
    const parsedBase = parseFenToPieces(baseFenStr);
    let finalPieces = parsedBase ? parsedBase.pieces : createInitialPieces('even');
    if (movesData.length > 0 && parsedBase) {
      const replayed = replayCompactMoves(parsedBase.pieces, movesData, parsedBase.turn);
      finalPieces = replayed.finalPieces;
      if (!storedFinalFen) {
        finalFen = piecesToFen(replayed.finalPieces, replayed.finalTurn);
      }
    }
    materialSignature = materialSignature || computeMaterialSignature(finalPieces);
  }

  let accuracyRed = 0;
  let accuracyBlack = 0;
  const reviewSnap = parseReviewJson(rec.reviewJson);
  if (reviewSnap && reviewSnap.annotations.length > 0) {
    const startCamp = campFromFen(baseFenStr);
    const redQs: MoveQuality[] = [];
    const blackQs: MoveQuality[] = [];
    for (const ann of reviewSnap.annotations) {
      const isOddPly = (ann.ply - 1) % 2 === 0;
      const moverIsRed = startCamp === 'red' ? isOddPly : !isOddPly;
      if (moverIsRed) redQs.push(ann.quality);
      else blackQs.push(ann.quality);
    }
    accuracyRed = accuracyFromQualities(redQs) ?? 0;
    accuracyBlack = accuracyFromQualities(blackQs) ?? 0;
  } else {
    const hdrRed = Number(headers['X-XiangqiX-AccRed']);
    const hdrBlack = Number(headers['X-XiangqiX-AccBlack']);
    if (Number.isFinite(hdrRed) && hdrRed > 0) accuracyRed = hdrRed;
    if (Number.isFinite(hdrBlack) && hdrBlack > 0) accuracyBlack = hdrBlack;
  }

  return {
    id: String(rec.id),
    redPlayer: rec.red || '红方',
    blackPlayer: rec.black || '黑方',
    event: rec.event || '未命名对局',
    date: rec.date || '',
    result,
    opening,
    description,
    pliesCount: movesData.length > 0 ? movesData.length : rec.plyCount ?? 0,
    accuracyRed,
    accuracyBlack,
    isFavorite: Boolean(rec.pinned),
    category,
    fen: finalFen,
    baseFen: baseFenStr,
    movesData: movesData.length ? movesData : undefined,
    moveTree,
    folderIds: Array.isArray(folderIds) ? folderIds : undefined,
    tags: Array.isArray(tags) ? tags : undefined,
    materialSignature,
    fingerprint: headers['X-XiangqiX-Fingerprint'],
    updatedAt: normalizeTimestampIso(rec.updatedAt),
    syncStatus: 'local-only',
    ...(rec.uuid ? { uuid: rec.uuid } : {}),
    ...(typeof rec.revision === 'number' ? { revision: rec.revision } : {}),
    ...(rec.reviewJson ? { reviewJson: rec.reviewJson } : {}),
  };
}

export function positionHitDtoToLibraryItem(hit: PositionSearchHitDto): LibraryGameItem {
  const resultRaw = (hit.result || '*').trim();
  let result: LibraryGameItem['result'] = '进行中';
  if (resultRaw === '1-0' || resultRaw.includes('红')) result = '红胜';
  else if (resultRaw === '0-1' || resultRaw.includes('黑')) result = '黑胜';
  else if (resultRaw === '1/2-1/2' || resultRaw.includes('和')) result = '和棋';

  const headers = hit.headers || {};
  const opening = headers.Opening || headers.opening || '';
  const folderIds = safeParseJson<string[]>(headers['X-XiangqiX-Folders']);
  const tags = safeParseJson<string[]>(headers['X-XiangqiX-Tags']);
  const description = headers['X-XiangqiX-Description'];
  const rawCategory = headers['X-XiangqiX-Category'] as LibraryGameItem['category'] | undefined;
  const category: LibraryGameItem['category'] =
    rawCategory || (hit.source === 'history' ? 'recent' : 'user');
  const materialSignature = safeParseJson<LibraryGameItem['materialSignature']>(
    headers['X-XiangqiX-Material'],
  );
  const hdrRed = Number(headers['X-XiangqiX-AccRed']);
  const hdrBlack = Number(headers['X-XiangqiX-AccBlack']);

  return {
    id: String(hit.gameId),
    redPlayer: hit.red || '红方',
    blackPlayer: hit.black || '黑方',
    event: hit.event || '未命名对局',
    date: hit.date || '',
    result,
    opening,
    description,
    pliesCount: hit.plyCount ?? 0,
    accuracyRed: Number.isFinite(hdrRed) && hdrRed > 0 ? hdrRed : 0,
    accuracyBlack: Number.isFinite(hdrBlack) && hdrBlack > 0 ? hdrBlack : 0,
    isFavorite: Boolean(hit.pinned),
    category,
    fen: headers['X-XiangqiX-FinalFen'] || hit.startFen || INITIAL_FEN,
    baseFen: hit.startFen || INITIAL_FEN,
    folderIds: Array.isArray(folderIds) ? folderIds : undefined,
    tags: Array.isArray(tags) ? tags : undefined,
    materialSignature,
    fingerprint: headers['X-XiangqiX-Fingerprint'],
    updatedAt: normalizeTimestampIso(hit.updatedAt),
    syncStatus: 'local-only',
  };
}

export function libraryItemToUpsertPayload(
  item: LibraryGameItem,
  sqliteId?: number | null,
): GameUpsertPayload {
  const moves = item.movesData || [];
  const movesUci = moves.map((m) => moveToUci(m.from, m.to));
  const headers: Record<string, string> = {
    Site: '象棋X 本地',
    Opening: item.opening || '',
  };
  if (item.category) headers['X-XiangqiX-Category'] = item.category;
  if (item.description) headers['X-XiangqiX-Description'] = item.description;
  if (item.folderIds && item.folderIds.length > 0) {
    headers['X-XiangqiX-Folders'] = JSON.stringify(item.folderIds);
  }
  if (item.tags && item.tags.length > 0) {
    headers['X-XiangqiX-Tags'] = JSON.stringify(item.tags);
  }
  if (moves.length > 0) {
    headers['X-XiangqiX-MovesData'] = JSON.stringify(moves);
  }
  if (item.fen) {
    headers['X-XiangqiX-FinalFen'] = item.fen;
  }
  if (item.materialSignature) {
    headers['X-XiangqiX-Material'] = JSON.stringify(item.materialSignature);
  }
  if (item.fingerprint) {
    headers['X-XiangqiX-Fingerprint'] = item.fingerprint;
  }
  if (item.accuracyRed > 0) {
    headers['X-XiangqiX-AccRed'] = String(item.accuracyRed);
  }
  if (item.accuracyBlack > 0) {
    headers['X-XiangqiX-AccBlack'] = String(item.accuracyBlack);
  }
  return {
    id: sqliteId ?? undefined,
    uuid: item.uuid ?? undefined,
    source: item.category === 'recent' ? 'history' : 'library',
    origin: item.category === 'recent' ? 'play' : 'user',
    pinned: item.isFavorite,
    red: item.redPlayer,
    black: item.blackPlayer,
    event: item.event,
    date: item.date,
    result: resultToPgnToken(item.result),
    startFen: item.baseFen || item.fen || INITIAL_FEN,
    movesUci,
    headers,
    ...(item.reviewJson !== undefined ? { reviewJson: item.reviewJson } : {}),
    ...(item.moveTree ? { treeJson: JSON.stringify(item.moveTree) } : {}),
  };
}
