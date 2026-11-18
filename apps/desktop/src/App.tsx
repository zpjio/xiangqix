/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Award,
  ArrowRightCircle,
  BookMarked,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Clock,
  Flag,
  Pause,
  Play,
  Scale,
  Swords,
  Upload,
  X,
} from 'lucide-react';
import { Board } from './components/Board';
import { BoardNav } from './components/BoardNav';
import { DialogsModalSuite } from './components/DialogsModalSuite';
import { EnginePanel } from './components/EnginePanel';
import { EvalBar } from './components/EvalBar';
import { GameReviewPanel } from './components/GameReviewPanel';
import { MoveList } from './components/MoveList';
import { OpeningBookPanel } from './components/OpeningBookPanel';
import { PlayerSeatBar } from './components/PlayerSeatBar';
import { SetupWorkbench } from './components/SetupWorkbench';
import { StatusBar } from './components/StatusBar';
import { Titlebar } from './components/Titlebar';
import {
  CHESS_CLOCK_PRESETS,
  DEFAULT_STUDY_METADATA,
  INITIAL_FEN,
  PIECE_QUOTA_BY_TYPE,
  SAMPLE_MASTER_METADATA,
  accuracyFromQualities,
} from './constants/xiangqiConstants';
import { countMatchingLibraryGames, lookupOpeningBookMatch } from './data/openingBook';
import { INITIAL_LIBRARY_GAMES } from './data/catalogRegistry';
import {
  appendOrSelectMoveInTree,
  applyBatchReviewToTreeMainline,
  buildMoveTreeFromLegacySession,
  buildMoveTreeFromLinearMoves,
  buildSampleStudyMoveTree,
  countTreeVariations,
  cycleSiblingVariation,
  deleteVariationSubtree,
  formatMoveTreeToPgn,
  getActiveBranchTimeline,
  getActiveNodeAnnotations,
  getMainlineMoves,
  hydrateMoveTreeFromCompact,
  insertPvLineIntoTree,
  mirrorMoveTreeState,
  parsePgnTextToMoveTreeSession,
  promoteVariationNode,
  reorderSiblingVariation,
  selectNodeInTree,
  selectPlyInTree,
  serializeMoveTreeToCompact,
  updateNodeMetadataInTree,
} from './utils/moveTree';
import {
  computeLibraryGameFingerprint,
  computeMaterialSignature,
  computeMistakeDedupKey,
  createMistakeCardFromMove,
  extractBatchLibraryGamesFromFiles,
} from './utils/libraryRepository';
import {
  buildPrivateOpeningTree,
  DEFAULT_CLOUD_BOOK_ENDPOINT,
  lookupExternalOpeningBook,
  lookupPersonalOpeningBook,
  parseExternalOpeningBookFile,
  queryCloudOpeningBook,
} from './utils/openingSources';
import { searchLibraryByPosition } from './utils/positionSearch';
import {
  getBuiltinLibraryGamesWithOverrides,
  readBuiltinLibraryOverrides,
  readStoredFolders,
  readStoredMistakeCards,
  writeBuiltinLibraryOverrides,
  writeStoredFolders,
  writeStoredMistakeCards,
} from './utils/storage';
import {
  ActiveModalId,
  AppTheme,
  BatchImportOutcome,
  BoardAnnotationSnapshot,
  BoardTheme,
  Camp,
  CheckAttackLine,
  CheckSealEffect,
  ChessClockPresetId,
  CloudBookStatus,
  CompactLibraryMove,
  CompactMoveTree,
  DrawRuleStatus,
  EngineInstallStatus,
  EngineSearchMode,
  EngineSkillTier,
  ExternalConnectState,
  ExternalOpeningBookDataset,
  FontScale,
  FontScheme,
  GameMetadata,
  GameTerminalState,
  HandicapType,
  ImpactEffect,
  LibraryBackupImportStrategy,
  LibraryFolder,
  LibraryGameItem,
  MistakeCardItem,
  MistakeDrillState,
  MoveNag,
  MoveQuality,
  MoveRecord,
  MoveTreeState,
  MultiPVArrow,
  MultiPVLine,
  OpeningBookCategory,
  OpeningMoveStat,
  OpeningPresetLine,
  OpeningSourceMode,
  ParsedImportSession,
  Piece,
  PieceCraftStyle,
  PieceType,
  PlayOpponentMode,
  Position,
  PositionSearchHit,
  WorkspaceMode,
} from './types/xiangqi';
import { parseShareHashFromLocation } from './utils/shareExport';
import { playClockWarningTickSound } from './utils/soundEffects';
import {
  calculateMaterialAndCaptures,
  computeDrawRuleStatus,
  createInitialPieces,
  createKingsOnlyPieces,
  createSampleSessionMoves,
  downloadTextFile,
  formatChineseMoveNotation,
  formatGameToPgn,
  getCheckingAttackers,
  getLegalMovesForPiece,
  getPieceAt,
  getSafeLegalMovesForPiece,
  hasAnyLegalMoves,
  isCampInCheck,
  isSetupPiecePlacementAllowed,
  parseFenToPieces,
  piecesToFen,
  playCheckChimeSound,
  playCheckmateGongSound,
  playInvalidWarningSound,
  playWoodClackSound,
  replayCompactMoves,
  sanitizeExportFilename,
  validateSetupPosition,
} from './utils/xiangqiRules';
import {
  parseUciMove,
  boardFen,
  campFromFen,
  moveToUci,
} from './fenAdapter';
import {
  engineBestMove,
  resolveInitialEngineStatus,
  runRecommendedInstall,
  startLiveAnalysis,
  startSecondaryLiveAnalysis,
  stopLiveAnalysis,
  stopSecondaryLiveAnalysis,
  isTauriRuntime,
} from './hostEngine';
import {
  applyUiScale,
  applyUiTheme,
  loadPrefs,
  savePrefs,
  type DesktopPrefs,
} from './prefs';
import {
  applyMoveFen,
  connectPoll,
  connectStop,
  exportPgn,
  gamesDelete,
  gamesGet,
  gamesList,
  gamesSetPinned,
  gamesUpsert,
  getEngineConfig,
  friendlyEngineName,
  parsePgn,
  gamesExportPgn,
  pickEngineBinary,
  setEngineConfig,
  setEngineOption,
  setSecondaryEngineOption,
  setSecondaryEngineProgram,
  stopSecondaryEngine,
  type GameRecord,
  type GameUpsertPayload,
} from './engineBridge';
import {
  cancelEngineQuietly,
  lossForMove,
  parseReviewJson,
  qualityFromLoss,
  runGameReview,
  scoreWithEngine,
  type GameReviewProfile,
  type GameReviewRuntime,
} from './gameReview';
import {
  PLAY_DIFFICULTIES,
  type PlayDifficultyId,
} from './playVsEngine';
import {
  movesToUciList,
  resultToPgnToken,
  startFenFromSession,
  uciMovesToRecords,
  type PendingConnectMove,
} from './sessionLoad';
import {
  loadStudySnapshot,
  saveStudySnapshot,
  type StudySnapshot,
} from './studySession';

function skillTierToPlayDifficulty(tier: string): PlayDifficultyId {
  switch (tier) {
    case 'scholar':
      return 'beginner';
    case 'strategist':
      return 'amateur';
    case 'grandmaster':
      return 'expert';
    case 'deity':
      return 'master';
    default:
      return 'amateur';
  }
}

function detectTerminal(board: Piece[], side: Camp): GameTerminalState | null {
  if (hasAnyLegalMoves(board, side)) return null;
  const winner: Camp = side === 'red' ? 'black' : 'red';
  return {
    kind: isCampInCheck(board, side) ? 'checkmate' : 'stalemate',
    winner,
    loser: side,
  };
}

const BUILTIN_GAME_ID_SET = new Set(INITIAL_LIBRARY_GAMES.map((g) => g.id));
function isBuiltinGameId(id: string): boolean {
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

function gameRecordToLibraryItem(rec: GameRecord): LibraryGameItem {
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

  const moveTree = safeParseJson<CompactMoveTree>(headers['X-XiangqiX-MoveTree']);
  const folderIds = safeParseJson<string[]>(headers['X-XiangqiX-Folders']);
  const tags = safeParseJson<string[]>(headers['X-XiangqiX-Tags']);
  const description = headers['X-XiangqiX-Description'];
  const rawCategory = headers['X-XiangqiX-Category'] as LibraryGameItem['category'] | undefined;
  const category: LibraryGameItem['category'] =
    rawCategory || (rec.source === 'history' ? 'recent' : 'user');

  const baseFenStr = rec.startFen || INITIAL_FEN;
  const parsedBase = parseFenToPieces(baseFenStr);
  let finalFen = rec.startFen || INITIAL_FEN;
  let finalPieces = parsedBase ? parsedBase.pieces : createInitialPieces('even');
  if (movesData.length > 0 && parsedBase) {
    const replayed = replayCompactMoves(parsedBase.pieces, movesData, parsedBase.turn);
    finalPieces = replayed.finalPieces;
    finalFen = piecesToFen(replayed.finalPieces, replayed.finalTurn);
  }

  const storedMaterial = safeParseJson<LibraryGameItem['materialSignature']>(
    headers['X-XiangqiX-Material']
  );
  const materialSignature = storedMaterial || computeMaterialSignature(finalPieces);

  let accuracyRed = 0;
  let accuracyBlack = 0;
  const reviewSnap = parseReviewJson(rec.reviewJson);
  if (reviewSnap && reviewSnap.annotations.length > 0) {
    const redQs: MoveQuality[] = [];
    const blackQs: MoveQuality[] = [];
    for (const ann of reviewSnap.annotations) {
      if ((ann.ply - 1) % 2 === 0) redQs.push(ann.quality);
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
    updatedAt: rec.updatedAt ? new Date(rec.updatedAt).toISOString() : undefined,
    syncStatus: 'local-only',
  };
}

function libraryItemToUpsertPayload(
  item: LibraryGameItem,
  sqliteId?: number | null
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
  if (item.moveTree) {
    headers['X-XiangqiX-MoveTree'] = JSON.stringify(item.moveTree);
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
  };
}


export default function App() {
  const initialPrefs = useMemo(() => loadPrefs(), []);
  const initialShareParsed = useMemo(() => parseShareHashFromLocation(), []);

  // ==================== 1. 全局外观与主题状态 ====================
  const [appTheme, setAppTheme] = useState<AppTheme>(initialPrefs.uiTheme);
  const [fontScale, setFontScale] = useState<FontScale>(initialPrefs.uiScale);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(initialPrefs.soundEnabled);
  const [boardTheme, setBoardTheme] = useState<BoardTheme>(initialPrefs.boardTheme);
  const [craftStyle, setCraftStyle] = useState<PieceCraftStyle>(initialPrefs.craftStyle);
  const [fontScheme] = useState<FontScheme>('kaiti-serif');
  const [useTraditionalChar, setUseTraditionalChar] = useState<boolean>(initialPrefs.useTraditionalChar);
  const [showBoardCoordinates, setShowBoardCoordinates] = useState<boolean>(
    initialPrefs.showBoardCoordinates
  );
  const [secondaryEnginePath, setSecondaryEnginePath] = useState(initialPrefs.secondaryEnginePath);
  const [engineThreads, setEngineThreads] = useState(initialPrefs.threads);
  const [engineHashMb, setEngineHashMb] = useState(initialPrefs.hashMb);
  const [cloudBookEnabled, setCloudBookEnabled] = useState<boolean>(
    initialPrefs.cloudBookEnabled ?? false
  );
  const [cloudBookEndpoint, setCloudBookEndpoint] = useState<string>(
    initialPrefs.cloudBookEndpoint || DEFAULT_CLOUD_BOOK_ENDPOINT
  );
  const [openingSourceMode, setOpeningSourceMode] = useState<OpeningSourceMode>('builtin');
  const [privateTreeFolderId, setPrivateTreeFolderId] = useState<string>('all');
  const [externalBooks, setExternalBooks] = useState<ExternalOpeningBookDataset[]>([]);
  const [cloudBookStatus, setCloudBookStatus] = useState<CloudBookStatus>('disabled');
  const [cloudBookMoves, setCloudBookMoves] = useState<OpeningMoveStat[]>([]);
  const [cloudBookMessage, setCloudBookMessage] = useState<string | null>(null);
  const [cloudRefreshTick, setCloudRefreshTick] = useState<number>(0);

  useEffect(() => {
    const html = document.documentElement;
    html.setAttribute('data-theme', appTheme);
    html.setAttribute('data-font-scale', fontScale);
    if (appTheme === 'dark') {
      html.classList.add('dark');
    } else {
      html.classList.remove('dark');
    }
  }, [appTheme, fontScale]);

  // ==================== 2. 核心工作空间、棋谱主线与无感内联分支 ====================
  const [workspace, setWorkspace] = useState<WorkspaceMode>('study');
  const [rightTab, setRightTab] = useState<'moves' | 'review' | 'opening'>('moves');
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(!initialPrefs.sidebarOpen);

  const [bootStudy] = useState(() =>
    initialShareParsed.session ? null : loadStudySnapshot()
  );
  const initialStudyMoveTree = useMemo<MoveTreeState>(() => {
    if (initialShareParsed.session) {
      const sess = initialShareParsed.session;
      if (sess.moveTree) {
        return hydrateMoveTreeFromCompact(
          sess.moveTree,
          sess.basePieces,
          sess.baseTurn,
          sess.moves,
          sess.ply
        );
      }
      return buildMoveTreeFromLinearMoves(sess.moves, undefined, sess.ply);
    }
    if (bootStudy) {
      const baseP = bootStudy.basePieces || createInitialPieces('even');
      const baseT = bootStudy.baseTurn || 'red';
      if (bootStudy.moveTree) {
        return hydrateMoveTreeFromCompact(
          bootStudy.moveTree,
          baseP,
          baseT,
          bootStudy.mainMoves,
          bootStudy.ply
        );
      }
      return buildMoveTreeFromLegacySession({
        mainMoves: bootStudy.mainMoves,
        variationMoves: bootStudy.variationMoves,
        branchOriginPly: bootStudy.branchOriginPly,
        currentPly: bootStudy.ply,
      });
    }
    return buildMoveTreeFromLinearMoves([], undefined, 0);
  }, [initialShareParsed.session, bootStudy]);

  const [studyMoveTree, setStudyMoveTree] = useState<MoveTreeState>(
    () => initialStudyMoveTree
  );
  const [studyResetNonce, setStudyResetNonce] = useState<number>(0);

  const [mainMoves, setMainMoves] = useState<MoveRecord[]>(() =>
    getMainlineMoves(initialStudyMoveTree)
  );
  const [variationMoves, setVariationMoves] = useState<MoveRecord[] | null>(() => {
    const tl = getActiveBranchTimeline(initialStudyMoveTree);
    return tl.isVariationActive ? tl.timelineMoves : null;
  });
  const [branchOriginPly, setBranchOriginPly] = useState<number | null>(() => {
    const tl = getActiveBranchTimeline(initialStudyMoveTree);
    return tl.branchOriginPly;
  });
  const [currentPly, setCurrentPly] = useState<number>(() => {
    const activeNode =
      initialStudyMoveTree.nodes[initialStudyMoveTree.activeNodeId] ||
      initialStudyMoveTree.nodes[initialStudyMoveTree.rootId];
    return activeNode?.ply ?? 0;
  });
  const [pieces, setPieces] = useState<Piece[]>(() => {
    const activeNode =
      initialStudyMoveTree.nodes[initialStudyMoveTree.activeNodeId] ||
      initialStudyMoveTree.nodes[initialStudyMoveTree.rootId];
    if (activeNode?.move) {
      return activeNode.move.piecesSnapshot.map((p) => ({ ...p }));
    }
    return (
      initialShareParsed.session?.currentPieces ?? bootStudy?.pieces ?? createInitialPieces()
    );
  });
  const [sessionStartPieces, setSessionStartPieces] = useState<Piece[]>(
    () =>
      initialShareParsed.session?.basePieces ?? bootStudy?.basePieces ?? createInitialPieces()
  );
  const [sessionStartTurn, setSessionStartTurn] = useState<Camp>(
    () => initialShareParsed.session?.baseTurn ?? bootStudy?.baseTurn ?? 'red'
  );
  const [turn, setTurn] = useState<Camp>(() => {
    const activeNode =
      initialStudyMoveTree.nodes[initialStudyMoveTree.activeNodeId] ||
      initialStudyMoveTree.nodes[initialStudyMoveTree.rootId];
    if (activeNode?.move) {
      return activeNode.move.piece.camp === 'red' ? 'black' : 'red';
    }
    return initialShareParsed.session?.currentTurn ?? bootStudy?.turn ?? 'red';
  });

  const applyStudyMoveTree = useCallback(
    (
      nextTree: MoveTreeState,
      overrideBasePieces?: Piece[],
      overrideBaseTurn?: Camp
    ) => {
      const effBasePieces = overrideBasePieces || sessionStartPieces;
      const effBaseTurn = overrideBaseTurn || sessionStartTurn;
      const mainLine = getMainlineMoves(nextTree);
      const timeline = getActiveBranchTimeline(nextTree);
      const activeNode =
        nextTree.nodes[nextTree.activeNodeId] || nextTree.nodes[nextTree.rootId];
      const nextPly = activeNode?.ply ?? 0;

      setStudyMoveTree(nextTree);
      setMainMoves(mainLine);
      setVariationMoves(timeline.isVariationActive ? timeline.timelineMoves : null);
      setBranchOriginPly(timeline.branchOriginPly);
      setCurrentPly(nextPly);

      if (!activeNode || activeNode.id === nextTree.rootId || !activeNode.move) {
        setPieces(effBasePieces.map((p) => ({ ...p })));
        setTurn(effBaseTurn);
      } else {
        setPieces(activeNode.move.piecesSnapshot.map((p) => ({ ...p })));
        setTurn(activeNode.move.piece.camp === 'red' ? 'black' : 'red');
      }
    },
    [sessionStartPieces, sessionStartTurn]
  );
  const [selectedPieceId, setSelectedPieceId] = useState<string | null>(null);
  const [legalTargets, setLegalTargets] = useState<Position[]>([]);
  const [impactEffect, setImpactEffect] = useState<ImpactEffect | null>(null);

  useEffect(() => {
    if (!impactEffect) return;
    const timer = window.setTimeout(() => {
      setImpactEffect((prev) => (prev?.id === impactEffect.id ? null : prev));
    }, 750);
    return () => window.clearTimeout(timer);
  }, [impactEffect]);
  const [flipped, setFlipped] = useState<boolean>(
    () => initialShareParsed.session?.flipped ?? bootStudy?.flipped ?? initialPrefs.flipped
  );
  // 棋钟赛制需在持久化 effect 之前声明（该 effect 依赖此值）
  const [clockPresetId, setClockPresetId] = useState<ChessClockPresetId>(
    () => initialPrefs.clockPresetId || 'none'
  );
  const [reviewRuntime, setReviewRuntime] = useState<GameReviewRuntime | null>(null);
  const [reviewAccuracy, setReviewAccuracy] = useState<{
    red: number | null;
    black: number | null;
  }>({ red: null, black: null });
  const reviewGenRef = useRef(0);
  const reviewCancelRef = useRef(false);

  /** Cancel a running whole-game review without touching UI copy (workspace/new-game switches). */
  const cancelActiveGameReview = useCallback(() => {
    reviewCancelRef.current = true;
    reviewGenRef.current += 1;
    void cancelEngineQuietly();
  }, []);

  /** 实时分析待定性：记录最新一手走前引擎评分与首选，走后评估到达时定性。 */
  const pendingQualityRef = useRef<{
    fen: string;
    ply: number;
    mover: Camp;
    beforeRedCp: number;
    playedUci: string;
    bestUci: string;
  } | null>(null);
  /**
   * 最新实时分析快照的 ref 镜像：executeMoveOnBoard 读它而不是把
   * analysisFen/multiPvData 写进依赖——否则引擎每条 info tick 都会重建
   * 该回调，连带 memo 化的子组件与级联 effect 高频重渲染/重订阅。
   */
  const liveAnalysisRef = useRef<{ fen: string; lines: MultiPVLine[] }>({
    fen: '',
    lines: [],
  });

  // 引擎安装状态与战术图层状态（首次进入默认展示未安装引导，支持一键下载安装）
  const [engineStatus, setEngineStatus] = useState<EngineInstallStatus>('missing');
  const [installProgress, setInstallProgress] = useState<number>(0);
  const [installProgressMessage, setInstallProgressMessage] = useState<string>('');
  const [engineLabel, setEngineLabel] = useState<string>('本地 UCI 引擎');
  /** 引擎完整名（id name / 文件名），用于 tooltip。 */
  const [engineFullName, setEngineFullName] = useState<string>('');
  const [importTab, setImportTab] = useState<'fen-pgn' | 'image'>('fen-pgn');
  const [exportTab, setExportTab] = useState<'import' | 'export'>('import');
  /** 当前已关联的档案库记录 ID（内置 id 如 `'lib-1'` 或 SQLite 行 id 字符串 `'42'`）。 */
  const [activeLibraryGameId, setActiveLibraryGameId] = useState<string | null>(
    () => (initialShareParsed.session ? null : bootStudy?.activeLibraryGameId ?? null)
  );
  const sessionStoreId = useMemo(
    () =>
      activeLibraryGameId && /^\d+$/.test(activeLibraryGameId)
        ? Number(activeLibraryGameId)
        : null,
    [activeLibraryGameId]
  );
  const [exportedPgn, setExportedPgn] = useState<string>('');
  const pendingConnectRef = useRef<PendingConnectMove[]>([]);
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [multiPvCount, setMultiPvCount] = useState<1 | 2 | 3>(Math.min(3, Math.max(1, initialPrefs.multipv)) as 1 | 2 | 3);
  const [engineDepth, setEngineDepth] = useState<18 | 24 | 30>(initialPrefs.engineDepthPreset);
  const [engineSearchMode, setEngineSearchMode] = useState<EngineSearchMode>(
    initialPrefs.engineSearchMode
  );
  const [engineMoveTimeMs, setEngineMoveTimeMs] = useState<3000 | 5000>(
    initialPrefs.engineMoveTimeMs
  );
  const [streamTelemetry, setStreamTelemetry] = useState({
    depth: 0,
    selDepth: 0,
    nodes: 0,
    nps: 0,
    elapsedMs: 0,
  });
  const analysisStartedAtRef = useRef(0);
  const [threatRadarEnabled, setThreatRadarEnabled] = useState<boolean>(initialPrefs.threatRadar);
  const [gameReviewProfile, setGameReviewProfile] = useState<GameReviewProfile>(
    initialPrefs.gameReviewProfile
  );
  const [multiPvData, setMultiPvData] = useState<{ lines: MultiPVLine[]; arrows: MultiPVArrow[] }>({ lines: [], arrows: [] });
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [hoveredArrow, setHoveredArrow] = useState<MultiPVArrow | null>(null);
  const [hintArrow, setHintArrow] = useState<MultiPVArrow | null>(null);
  const [isReplaying, setIsReplaying] = useState<boolean>(false);

  const refreshEngineLabel = useCallback(async () => {
    try {
      const cfg = await getEngineConfig();
      // 优先展示引擎握手自报的 id name（如 Pikafish 2024-09-06），
      // 未启动过时退化为二进制文件名；显示统一压缩为短别名。
      const reported = cfg?.engineName?.trim();
      if (reported) {
        setEngineFullName(reported);
        setEngineLabel(friendlyEngineName(reported));
        return;
      }
      if (cfg?.path) {
        const base = cfg.path.split(/[/\\]/).pop() || cfg.path;
        setEngineFullName(base);
        setEngineLabel(friendlyEngineName(base));
        return;
      }
    } catch {
      /* keep */
    }
    setEngineFullName('');
    setEngineLabel('本地 UCI 引擎');
  }, []);

  const handleInstallEngine = useCallback(() => {
    if (engineStatus === 'installing') return;
    setEngineStatus('installing');
    setInstallProgress(4);
    setInstallProgressMessage('开始安装…');
    void (async () => {
      try {
        await runRecommendedInstall((pct, msg) => {
          setInstallProgress(pct);
          if (msg) setInstallProgressMessage(msg);
        });
        setEngineStatus('ready');
        setIsAnalyzing(true);
        setInstallProgressMessage('');
        await refreshEngineLabel();
        setStatusMessage('引擎已启用');
      } catch (e) {
        setEngineStatus('missing');
        setInstallProgress(0);
        setInstallProgressMessage('');
        setStatusMessage(String(e).replace(/^Error:\s*/, '') || '引擎安装失败');
      }
    })();
  }, [engineStatus, refreshEngineLabel]);

  const handlePickLocalEngine = useCallback(() => {
    void (async () => {
      if (!isTauriRuntime()) {
        setStatusMessage('浏览器预览无法选择本地引擎 · 请使用桌面客户端');
        return;
      }
      try {
        const path = await pickEngineBinary();
        if (!path) {
          setStatusMessage('未选择引擎文件');
          return;
        }
        await setEngineConfig({ path });
        setEngineStatus('ready');
        await refreshEngineLabel();
        setIsAnalyzing(true);
        setStatusMessage(`已使用本地引擎：${path}`);
      } catch (e) {
        setStatusMessage(String(e).replace(/^Error:\s*/, '') || '配置引擎失败');
      }
    })();
  }, [refreshEngineLabel]);

  const handleResetEngineMissing = useCallback(() => {
    setEngineStatus('missing');
    setInstallProgress(0);
    setInstallProgressMessage('');
    setIsAnalyzing(false);
    setThreatRadarEnabled(false);
    setMultiPvData({ lines: [], arrows: [] });
    void stopLiveAnalysis();
    setStatusMessage('已标记为未安装（未删除本机文件）');
  }, []);

  // Probe host engine + hydrate library once
  useEffect(() => {
    applyUiTheme(appTheme);
    applyUiScale(fontScale);
    let cancelled = false;
    void (async () => {
      const st = await resolveInitialEngineStatus();
      if (cancelled) return;
      setEngineStatus(st);
      if (st === 'ready') {
        setIsAnalyzing(workspaceRef.current === 'study');
        setStatusMessage('引擎可用');
        void refreshEngineLabel();
      } else {
        setStatusMessage(
          isTauriRuntime() ? '未检测到引擎 · 请安装 Pikafish' : '浏览器预览无法进行引擎分析，请使用桌面客户端'
        );
      }
      try {
        const rows = await gamesList({ limit: 500 });
        if (!cancelled) setSqliteGames(rows.map(gameRecordToLibraryItem));
      } catch {
        if (!cancelled) setSqliteGames([]);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist prefs
  useEffect(() => {
    applyUiTheme(appTheme);
    applyUiScale(fontScale);
    const prefs: DesktopPrefs = {
      ...loadPrefs(),
      uiTheme: appTheme,
      uiScale: fontScale,
      soundEnabled,
      boardTheme,
      craftStyle,
      useTraditionalChar,
      showBoardCoordinates,
      multipv: multiPvCount,
      engineDepthPreset: engineDepth,
      engineSearchMode,
      engineMoveTimeMs,
      threads: engineThreads,
      hashMb: engineHashMb,
      secondaryEnginePath,
      threatRadar: threatRadarEnabled,
      flipped,
      sidebarOpen: !sidebarCollapsed,
      gameReviewProfile,
      clockPresetId,
      cloudBookEnabled,
      cloudBookEndpoint,
    };
    savePrefs(prefs);
  }, [
    appTheme,
    fontScale,
    soundEnabled,
    boardTheme,
    craftStyle,
    useTraditionalChar,
    showBoardCoordinates,
    multiPvCount,
    engineDepth,
    engineSearchMode,
    engineMoveTimeMs,
    engineThreads,
    engineHashMb,
    secondaryEnginePath,
    threatRadarEnabled,
    flipped,
    sidebarCollapsed,
    gameReviewProfile,
    clockPresetId,
    cloudBookEnabled,
    cloudBookEndpoint,
  ]);

  const deferredPieces = useDeferredValue(pieces);
  const deferredTurn = useDeferredValue(turn);

  // Live UCI analysis only in 复盘分析. Debounce while the board is stepping.
  useEffect(() => {
    let stop: (() => void) | undefined;
    let cancelled = false;
    if (engineStatus !== 'ready' || !isAnalyzing || workspace !== 'study') {
      setMultiPvData({ lines: [], arrows: [] });
      setAnalysisFen('');
      setStreamTelemetry({ depth: 0, selDepth: 0, nodes: 0, nps: 0, elapsedMs: 0 });
      void stopLiveAnalysis();
      return;
    }
    const fen = boardFen(deferredPieces, deferredTurn);
    analysisStartedAtRef.current = Date.now();
    setStreamTelemetry({ depth: 0, selDepth: 0, nodes: 0, nps: 0, elapsedMs: 0 });
    // 引擎 info 事件频率高（每深度 × 每 MultiPV 行），直接逐条 setState
    // 会让 App 每秒重渲染数十次。对齐参考 UI 的节拍：最新快照先落缓冲，
    // 按 ~80ms 合并刷新一次 state（显示无感，渲染次数降一个数量级）。
    let pendingData: { lines: MultiPVLine[]; arrows: MultiPVArrow[] } | null = null;
    const flushTimer = window.setInterval(() => {
      if (cancelled || !pendingData) return;
      const data = pendingData;
      pendingData = null;
      setAnalysisFen(fen);
      setMultiPvData(data);
      const top = data.lines.reduce<MultiPVLine | null>(
        (best, l) => (!best || l.depth >= best.depth ? l : best),
        null
      );
      if (top) {
        setStreamTelemetry({
          depth: Math.max(...data.lines.map((l) => l.depth)),
          selDepth: Math.max(...data.lines.map((l) => l.selDepth ?? l.depth)),
          nodes: Math.max(...data.lines.map((l) => l.nodes ?? 0)),
          nps: Math.max(...data.lines.map((l) => l.nps)),
          elapsedMs: Date.now() - analysisStartedAtRef.current,
        });
      }
    }, 80);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          stop = await startLiveAnalysis({
            pieces: deferredPieces,
            turn: deferredTurn,
            multipv: multiPvCount,
            mode: engineSearchMode,
            thinkdepth: engineDepth,
            moveTimeMs: engineMoveTimeMs,
            onUpdate: (data) => {
              if (cancelled) return;
              pendingData = data;
            },
          });
          // 握手完成后引擎 id name 才可用，刷新一次显示名
          void refreshEngineLabel();
        } catch (e) {
          if (!cancelled) {
            setIsAnalyzing(false);
            setMultiPvData({ lines: [], arrows: [] });
            setAnalysisFen('');
            setStatusMessage(String(e).replace(/^Error:\s*/, '') || '分析失败');
          }
        }
      })();
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.clearInterval(flushTimer);
      stop?.();
      void stopLiveAnalysis();
    };
  }, [engineStatus, isAnalyzing, workspace, deferredPieces, deferredTurn, multiPvCount, engineDepth, engineSearchMode, engineMoveTimeMs, refreshEngineLabel]);

  // 实时分析的耗时按 500ms 走表：info 事件只在加深时到达，
  // 限时/无限搜索停下后仍要让遥测显示「完成」而不是继续脉冲。
  useEffect(() => {
    if (!isAnalyzing || engineStatus !== 'ready' || workspace !== 'study') return;
    const timer = window.setInterval(() => {
      const elapsed = Date.now() - analysisStartedAtRef.current;
      setStreamTelemetry((prev) =>
        prev.elapsedMs === elapsed ? prev : { ...prev, elapsedMs: elapsed }
      );
    }, 500);
    return () => window.clearInterval(timer);
  }, [isAnalyzing, engineStatus, workspace]);

  // 外部平台连线状态（复用复盘分析）
  const [connectState, setConnectState] = useState<ExternalConnectState>({
    connected: false,
    platform: 'tiantian',
    platformLabel: '天天象棋桌面版',
    autoAnalyze: true,
  });

  // 败着重练状态 (Retry Mistake)
  const [retryMistakePly, setRetryMistakePly] = useState<number | null>(null);
  const [retryTargetMove, setRetryTargetMove] = useState<{
    from: Position;
    to: Position;
    notation: string;
  } | null>(null);
  const [retryFeedback, setRetryFeedback] = useState<string | null>(null);

  // 对弈实战（人机自选执红/执黑、本地双人、传统让子、局面编辑转实战）、手工终局与包干加秒棋钟状态
  const [playOpponentMode, setPlayOpponentMode] = useState<PlayOpponentMode>('ai');
  const [playHumanCamp, setPlayHumanCamp] = useState<Camp>('red');
  const [handicap, setHandicap] = useState<HandicapType>('even');
  const [skillTier, setSkillTier] = useState<EngineSkillTier>('grandmaster');
  const [playCustomPosition, setPlayCustomPosition] = useState<{
    pieces: Piece[];
    turn: Camp;
  } | null>(null);
  const playCustomPositionRef = useRef<{ pieces: Piece[]; turn: Camp } | null>(null);
  const updatePlayCustomPosition = useCallback(
    (next: { pieces: Piece[]; turn: Camp } | null) => {
      playCustomPositionRef.current = next;
      setPlayCustomPosition(next);
    },
    []
  );
  const [isBotThinking, setIsBotThinking] = useState<boolean>(false);
  const botSearchGenRef = useRef(0);
  const pendingEngineReplyRef = useRef(false);
  const [threatArrow, setThreatArrow] = useState<MultiPVArrow | null>(null);
  const [manualTerminalOutcome, setManualTerminalOutcome] =
    useState<GameTerminalState | null>(null);
  const [dismissedDrawClaimKey, setDismissedDrawClaimKey] = useState<string | null>(null);
  const [playActionNotice, setPlayActionNotice] = useState<string | null>(null);
  const [hasBoardAnnotations, setHasBoardAnnotations] = useState<boolean>(false);
  const [boardAnnotations, setBoardAnnotations] = useState<BoardAnnotationSnapshot>({
    arrows: [],
    circles: [],
  });
  const [clearAnnotationsNonce, setClearAnnotationsNonce] = useState<number>(0);

  const getPlaySetupConfig = useCallback(
    (
      mode: PlayOpponentMode,
      humanCamp: Camp,
      targetHandicap: HandicapType,
      customPosOverride?: { pieces: Piece[]; turn: Camp } | null
    ) => {
      const aiCamp: Camp | null =
        mode === 'ai' ? (humanCamp === 'red' ? 'black' : 'red') : null;
      const concededBy: Camp = mode === 'ai' && humanCamp === 'black' ? 'red' : 'black';
      const customPos =
        customPosOverride !== undefined ? customPosOverride : playCustomPositionRef.current;
      if (customPos) {
        return {
          aiCamp,
          concededBy,
          baseTurn: customPos.turn,
          createBasePieces: () => customPos.pieces.map((p) => ({ ...p })),
          isCustom: true,
        };
      }
      const baseTurn: Camp = targetHandicap === 'move-first' ? 'black' : 'red';
      return {
        aiCamp,
        concededBy,
        baseTurn,
        createBasePieces: () => createInitialPieces(targetHandicap, concededBy),
        isCustom: false,
      };
    },
    []
  );

  const activeClockPreset = useMemo(
    () => CHESS_CLOCK_PRESETS.find((p) => p.id === clockPresetId) || CHESS_CLOCK_PRESETS[0],
    [clockPresetId]
  );
  const [clockRedMs, setClockRedMs] = useState<number>(() => {
    const preset =
      CHESS_CLOCK_PRESETS.find((p) => p.id === (initialPrefs.clockPresetId || 'none')) ||
      CHESS_CLOCK_PRESETS[0];
    return preset.initialMs;
  });
  const [clockBlackMs, setClockBlackMs] = useState<number>(() => {
    const preset =
      CHESS_CLOCK_PRESETS.find((p) => p.id === (initialPrefs.clockPresetId || 'none')) ||
      CHESS_CLOCK_PRESETS[0];
    return preset.initialMs;
  });
  const [clockPaused, setClockPaused] = useState<boolean>(false);
  const lastClockTickSecRef = useRef<{ camp: Camp; sec: number } | null>(null);
  const clockRedMsRef = useRef<number>(clockRedMs);
  const clockBlackMsRef = useRef<number>(clockBlackMs);

  useEffect(() => {
    clockRedMsRef.current = clockRedMs;
  }, [clockRedMs]);

  useEffect(() => {
    clockBlackMsRef.current = clockBlackMs;
  }, [clockBlackMs]);

  const resetClocksForPreset = useCallback(
    (targetId: ChessClockPresetId = clockPresetId) => {
      const preset = CHESS_CLOCK_PRESETS.find((p) => p.id === targetId) || CHESS_CLOCK_PRESETS[0];
      clockRedMsRef.current = preset.initialMs;
      clockBlackMsRef.current = preset.initialMs;
      setClockRedMs(preset.initialMs);
      setClockBlackMs(preset.initialMs);
      setClockPaused(false);
      lastClockTickSecRef.current = null;
    },
    [clockPresetId]
  );

  // 摆子工坊状态
  const [setupSelectedTemplate, setSetupSelectedTemplate] = useState<{
    camp: Camp;
    type: PieceType;
  } | null>({ camp: 'red', type: 'chariot' });
  const [setupTurn, setSetupTurn] = useState<Camp>('red');
  const [setupPlacementError, setSetupPlacementError] = useState<string | null>(null);

  // 对局名录与弹窗状态
  const [metadata, setMetadata] = useState<GameMetadata>(() => {
    const fallback: GameMetadata = {
      redPlayer: '红方',
      blackPlayer: '黑方',
      event: '未命名对局',
      date: new Date().toISOString().slice(0, 10),
      result: '进行中',
      site: '',
      opening: '',
      isFavorite: false,
    };
    if (initialShareParsed.session) {
      return { ...fallback, ...initialShareParsed.session.metadata };
    }
    return bootStudy?.metadata ?? fallback;
  });
  const [sqliteGames, setSqliteGames] = useState<LibraryGameItem[]>([]);
  const [localFallbackUserGames, setLocalFallbackUserGames] = useState<LibraryGameItem[]>([]);
  const [builtinRev, setBuiltinRev] = useState<number>(0);
  const builtinLibraryGames = useMemo(
    () => getBuiltinLibraryGamesWithOverrides(),
    [builtinRev]
  );
  const libraryGames = useMemo(
    () => [...sqliteGames, ...localFallbackUserGames, ...builtinLibraryGames],
    [sqliteGames, localFallbackUserGames, builtinLibraryGames]
  );
  const [libraryFolders, setLibraryFolders] = useState<LibraryFolder[]>(() =>
    readStoredFolders()
  );
  const [mistakeCards, setMistakeCards] = useState<MistakeCardItem[]>(() =>
    readStoredMistakeCards()
  );
  const [mistakeDrillState, setMistakeDrillState] = useState<MistakeDrillState | null>(null);
  const [lectureSpoilerMask, setLectureSpoilerMask] = useState<boolean>(false);
  const [initialLibrarySearch, setInitialLibrarySearch] = useState<string | null>(null);
  const [libraryPositionSearchActive, setLibraryPositionSearchActive] =
    useState<boolean>(false);
  const [isRootFileDragging, setIsRootFileDragging] = useState<boolean>(false);
  const dragDepthRef = useRef<number>(0);
  const [pendingDroppedBackup, setPendingDroppedBackup] = useState<{
    fileName: string;
    games: LibraryGameItem[];
  } | null>(null);
  const [shareBannerDismissed, setShareBannerDismissed] = useState<boolean>(false);
  const [importBannerMessage, setImportBannerMessage] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      writeStoredFolders(libraryFolders);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [libraryFolders]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      writeStoredMistakeCards(mistakeCards);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [mistakeCards]);

  useEffect(() => {
    if (!importBannerMessage) return;
    const timer = window.setTimeout(() => setImportBannerMessage(null), 4800);
    return () => window.clearTimeout(timer);
  }, [importBannerMessage]);

  const [secondaryLines, setSecondaryLines] = useState<MultiPVLine[]>([]);
  const [secondaryStarted, setSecondaryStarted] = useState(false);
  const [compareMode, setCompareMode] = useState(false);
  // Opening compare only needs both engines running and a chosen path;
  // consensus / divergence still require real info from both sides.
  const bothEnginesReady =
    engineStatus === 'ready' && secondaryStarted && secondaryEnginePath.length > 0;
  const [analysisFen, setAnalysisFen] = useState('');
  const [checkAttackLines, setCheckAttackLines] = useState<CheckAttackLine[]>([]);
  const [checkSealEffect, setCheckSealEffect] = useState<CheckSealEffect | null>(null);
  const [illegalCheckCamp, setIllegalCheckCamp] = useState<Camp | null>(null);
  const [illegalMoveWarning, setIllegalMoveWarning] = useState<string | null>(null);
  const [terminalOutcome, setTerminalOutcome] = useState<GameTerminalState | null>(null);
  const [terminalDismissed, setTerminalDismissed] = useState(false);
  const workspaceRef = useRef<WorkspaceMode>('study');
  const studySnapRef = useRef<StudySnapshot | null>(null);

  const rememberSessionStart = useCallback((startPieces: Piece[], startTurn: Camp) => {
    setSessionStartPieces(startPieces.map((p) => ({ ...p })));
    setSessionStartTurn(startTurn);
  }, []);

  // 镜像最新实时分析快照到 ref（供 executeMoveOnBoard 稳定回调读取）
  useEffect(() => {
    liveAnalysisRef.current = { fen: analysisFen, lines: multiPvData.lines };
  }, [analysisFen, multiPvData]);

  // 实时定性：走后局面的 top1 评估到达时，对挂起着法按真实引擎分数定性。
  useEffect(() => {
    const pending = pendingQualityRef.current;
    if (!pending || analysisFen !== pending.fen) return;
    const top =
      multiPvData.lines.find((l) => l.multipv === 1) ?? multiPvData.lines[0];
    if (!top) return;
    pendingQualityRef.current = null;
    const isBest = pending.playedUci === pending.bestUci;
    const lossCp = lossForMove({
      mover: pending.mover,
      beforeRed: pending.beforeRedCp,
      afterRed: Math.round(top.scoreCp * 100),
      played: pending.playedUci,
      bestmove: pending.bestUci,
    });
    const quality = qualityFromLoss(lossCp, isBest);
    const evalScore = top.scoreCp;
    // 精确命中实际走出的那条记录：推演支线与主线可能同 ply，
    // 仅凭 ply 会把支线着法的定性误写到主线记录上。
    const patch = (list: MoveRecord[]) =>
      list.map((m) =>
        m.ply === pending.ply && moveToUci(m.from, m.to) === pending.playedUci
          ? { ...m, quality, evalScore }
          : m
      );
    setMainMoves((prev) => patch(prev));
    setVariationMoves((prev) => (prev ? patch(prev) : prev));
    if (workspaceRef.current === 'study') {
      setStudyMoveTree((prevTree) => {
        let changed = false;
        const nextNodes: MoveTreeState['nodes'] = {};
        for (const [nid, node] of Object.entries(prevTree.nodes)) {
          if (
            node.move &&
            node.move.ply === pending.ply &&
            moveToUci(node.move.from, node.move.to) === pending.playedUci
          ) {
            changed = true;
            nextNodes[nid] = {
              ...node,
              move: { ...node.move, quality, evalScore },
            };
          } else {
            nextNodes[nid] = node;
          }
        }
        return changed ? { ...prevTree, nodes: nextNodes } : prevTree;
      });
    }
  }, [analysisFen, multiPvData]);
  const [activeModal, setActiveModal] = useState<ActiveModalId>(null);

  // 分享链接冷启动：清理地址栏 hash；载荷损坏时温和提示并回落本地复盘工作台
  useEffect(() => {
    if (!initialShareParsed.hadShareParam) return;
    if (!initialShareParsed.session) {
      setIllegalMoveWarning('分享链接无效或已损坏，已恢复本地复盘工作台');
    }
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
    } catch {
      // Ignore history restriction
    }
  }, [initialShareParsed]);

  const sampleSessionRef = useRef<ReturnType<typeof createSampleSessionMoves> | null>(null);
  const getSampleSession = useCallback(() => {
    if (!sampleSessionRef.current) {
      sampleSessionRef.current = createSampleSessionMoves();
    }
    return sampleSessionRef.current;
  }, []);

  const handleOpenModal = useCallback(
    (id: ActiveModalId, opts?: { importMode?: 'fen-pgn' | 'image'; ioTab?: 'import' | 'export' }) => {
      if (id === 'library') {
        setInitialLibrarySearch(null);
        setLibraryPositionSearchActive(false);
      } else if (id === 'fen-pgn') {
        setImportTab(opts?.importMode ?? 'fen-pgn');
        setExportTab(opts?.ioTab ?? 'import');
      }
      setActiveModal(id);
    },
    []
  );

  // 终局「分享战报」：打开导入/导出弹窗的导出页签（含战报 PNG 与分享链接）
  const handleOpenExportModal = useCallback(() => {
    handleOpenModal('fen-pgn', { ioTab: 'export' });
  }, [handleOpenModal]);

  const refreshLibrary = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const rows = await gamesList({ limit: 500 });
      setSqliteGames(rows.map(gameRecordToLibraryItem));
    } catch {
      setSqliteGames([]);
    }
  }, []);

  const handleApplyFen = useCallback(
    (fenStr: string): boolean => {
      const parsed = parseFenToPieces(fenStr);
      if (!parsed) return false;
      cancelActiveGameReview();
      setReviewRuntime(null);
      setReviewAccuracy({ red: null, black: null });
      setMistakeDrillState(null);
      setLectureSpoilerMask(false);
      const freshTree = buildMoveTreeFromLinearMoves([], undefined, 0);
      rememberSessionStart(parsed.pieces, parsed.turn);
      setStudyResetNonce((n) => n + 1);
      applyStudyMoveTree(freshTree, parsed.pieces, parsed.turn);
      setActiveLibraryGameId(null);
      setWorkspace('study');
      setRightTab('moves');
      setIsAnalyzing(false);
      setManualTerminalOutcome(null);
      setDismissedDrawClaimKey(null);
      setMetadata((prev) => ({
        ...prev,
        opening: '导入 FEN 局面',
        isFavorite: false,
      }));
      setStatusMessage('已导入 FEN 局面至拆棋复盘');
      return true;
    },
    [cancelActiveGameReview, rememberSessionStart, applyStudyMoveTree]
  );

  const handleApplyPgn = useCallback(
    async (text: string, fenFallback?: string): Promise<boolean> => {
      cancelActiveGameReview();
      setReviewRuntime(null);
      setReviewAccuracy({ red: null, black: null });
      setMistakeDrillState(null);
      setLectureSpoilerMask(false);

      const treeSession = parsePgnTextToMoveTreeSession(
        text,
        fenFallback?.trim() || undefined
      );
      if (
        treeSession &&
        (treeSession.moves.length > 0 || treeSession.basePieces.length > 0)
      ) {
        const clonedBase = treeSession.basePieces.map((p) => ({ ...p }));
        const clonedMoves = treeSession.moves.map((m) => ({
          ...m,
          piecesSnapshot: m.piecesSnapshot.map((p) => ({ ...p })),
        }));
        const nextTree = hydrateMoveTreeFromCompact(
          treeSession.moveTree,
          clonedBase,
          treeSession.baseTurn,
          clonedMoves,
          clonedMoves.length
        );
        rememberSessionStart(clonedBase, treeSession.baseTurn);
        setStudyResetNonce((n) => n + 1);
        applyStudyMoveTree(nextTree, clonedBase, treeSession.baseTurn);
        setActiveLibraryGameId(null);
        setWorkspace('study');
        setRightTab('moves');
        setIsAnalyzing(false);
        setManualTerminalOutcome(null);
        setDismissedDrawClaimKey(null);
        setMetadata((prev) => ({
          ...prev,
          redPlayer: treeSession.metadata.redPlayer || prev.redPlayer,
          blackPlayer: treeSession.metadata.blackPlayer || prev.blackPlayer,
          event: treeSession.metadata.event || prev.event,
          date: treeSession.metadata.date || prev.date,
          opening:
            treeSession.metadata.opening ||
            (clonedMoves.length > 0 ? '导入 PGN 棋谱' : prev.opening),
          result: treeSession.metadata.result || prev.result,
          isFavorite: false,
        }));
        const varCount = countTreeVariations(nextTree);
        setStatusMessage(
          clonedMoves.length
            ? `已载入 PGN · 主线 ${clonedMoves.length} 手${
                varCount > 0 ? `（含 ${varCount} 处变着分支）` : ''
              }`
            : '已载入 PGN 局面'
        );
        return true;
      }

      if (!isTauriRuntime()) {
        setStatusMessage('PGN 无法按中文记谱解析，浏览器预览也不能走宿主解析');
        return false;
      }
      const parsed = await parsePgn(text);
      if (!parsed || !parsed.moves?.length) {
        if (parsed?.startFen) {
          const fenParsed = parseFenToPieces(parsed.startFen);
          if (fenParsed) {
            const freshTree = buildMoveTreeFromLinearMoves([], undefined, 0);
            rememberSessionStart(fenParsed.pieces, fenParsed.turn);
            setStudyResetNonce((n) => n + 1);
            applyStudyMoveTree(freshTree, fenParsed.pieces, fenParsed.turn);
            setActiveLibraryGameId(null);
            setWorkspace('study');
            return true;
          }
        }
        return false;
      }
      const startFen = parsed.startFen || INITIAL_FEN;
      const rebuilt = await uciMovesToRecords(startFen, parsed.moves);
      if (!rebuilt) {
        setStatusMessage('PGN 着法无法按宿主棋规重放');
        return false;
      }
      const baseT = campFromFen(startFen);
      const nextTree = buildMoveTreeFromLinearMoves(
        rebuilt.moves,
        undefined,
        rebuilt.moves.length
      );
      rememberSessionStart(rebuilt.startPieces, baseT);
      setStudyResetNonce((n) => n + 1);
      applyStudyMoveTree(nextTree, rebuilt.startPieces, baseT);
      setActiveLibraryGameId(null);
      setWorkspace('study');
      setRightTab('moves');
      const h = parsed.headers || {};
      setMetadata((prev) => ({
        ...prev,
        redPlayer: h.Red || h.RedPlayer || prev.redPlayer,
        blackPlayer: h.Black || h.BlackPlayer || prev.blackPlayer,
        event: h.Event || prev.event,
        date: h.Date || prev.date,
        opening: h.Opening || prev.opening,
        result:
          parsed.result === '1-0'
            ? '红胜'
            : parsed.result === '0-1'
              ? '黑胜'
              : parsed.result === '1/2-1/2'
                ? '和棋'
                : prev.result,
        isFavorite: false,
      }));
      setStatusMessage(`已载入 PGN · ${rebuilt.moves.length} 手`);
      return true;
    },
    [rememberSessionStart, cancelActiveGameReview, applyStudyMoveTree]
  );

  /** Local file import (.pgn/.xqf/.fen) → 拆棋复盘, reusing the parsed session & tree. */
  const handleApplyParsedImportSession = useCallback(
    (session: ParsedImportSession) => {
      cancelActiveGameReview();
      setReviewRuntime(null);
      setReviewAccuracy({ red: null, black: null });
      setMistakeDrillState(null);
      setLectureSpoilerMask(false);
      const clonedBase = session.basePieces.map((p) => ({ ...p }));
      const clonedMoves = session.moves.map((m) => ({
        ...m,
        piecesSnapshot: m.piecesSnapshot.map((p) => ({ ...p })),
      }));
      const nextTree = session.moveTree
        ? hydrateMoveTreeFromCompact(
            session.moveTree,
            clonedBase,
            session.baseTurn,
            clonedMoves,
            clonedMoves.length
          )
        : buildMoveTreeFromLinearMoves(clonedMoves, undefined, clonedMoves.length);
      rememberSessionStart(clonedBase, session.baseTurn);
      setStudyResetNonce((n) => n + 1);
      applyStudyMoveTree(nextTree, clonedBase, session.baseTurn);
      setActiveLibraryGameId(null);
      setWorkspace('study');
      setRightTab('moves');
      setIsAnalyzing(false);
      setManualTerminalOutcome(null);
      setDismissedDrawClaimKey(null);
      setMetadata((prev) => ({
        ...prev,
        redPlayer: session.metadata.redPlayer || prev.redPlayer,
        blackPlayer: session.metadata.blackPlayer || prev.blackPlayer,
        event: session.metadata.event || prev.event,
        date: session.metadata.date || prev.date,
        opening: session.metadata.opening || prev.opening,
        result: session.metadata.result || prev.result,
        isFavorite: false,
      }));
      const varCount = countTreeVariations(nextTree);
      if (session.warning) {
        setImportBannerMessage(session.warning);
        setStatusMessage(session.warning);
      } else {
        const msg = `已导入「${session.fileName}」（主线 ${clonedMoves.length} 手${
          varCount > 0 ? ` · 含 ${varCount} 处变着分支` : ''
        }）`;
        setImportBannerMessage(msg);
        setStatusMessage(msg);
      }
    },
    [rememberSessionStart, cancelActiveGameReview, applyStudyMoveTree]
  );

  /** Restore a JSON library backup into Rust/SQLite + built-in overrides. */
  const handleRestoreLibraryBackup = useCallback(
    async (
      incoming: LibraryGameItem[],
      strategy: LibraryBackupImportStrategy
    ): Promise<{ addedCount: number; updatedCount: number }> => {
      let addedCount = 0;
      let updatedCount = 0;

      if (!isTauriRuntime()) {
        setLocalFallbackUserGames((prev) => {
          if (strategy === 'replace') {
            addedCount = incoming.length;
            return incoming.filter((g) => !isBuiltinGameId(g.id));
          }
          const byId = new Set(prev.map((g) => g.id));
          const merged = [...prev];
          for (const g of incoming) {
            if (isBuiltinGameId(g.id)) continue;
            if (byId.has(g.id)) {
              const idx = merged.findIndex((x) => x.id === g.id);
              if (idx >= 0) merged[idx] = g;
              updatedCount++;
            } else {
              merged.unshift(g);
              addedCount++;
            }
          }
          return merged;
        });
        setImportBannerMessage(
          strategy === 'replace'
            ? `已恢复备份（共 ${incoming.length} 局）`
            : `已合并备份：新增 ${addedCount} 局，更新 ${updatedCount} 局`
        );
        return { addedCount, updatedCount };
      }

      const current = await gamesList({ limit: 1000 });
      const builtinOverrides =
        strategy === 'replace' ? {} : readBuiltinLibraryOverrides();

      if (strategy === 'replace') {
        for (const rec of current) {
          await gamesDelete(rec.id);
        }
        for (const item of incoming) {
          if (isBuiltinGameId(item.id)) {
            builtinOverrides[item.id] = {
              isFavorite: item.isFavorite,
              folderIds: item.folderIds,
              tags: item.tags,
              deleted: false,
            };
            updatedCount++;
            continue;
          }
          const saved = await gamesUpsert(libraryItemToUpsertPayload(item, null));
          if (saved) addedCount++;
        }
      } else {
        const keyOf = (g: {
          red: string;
          black: string;
          date: string;
          event: string;
          result: string;
          plyCount: number;
        }) => `${g.red}|${g.black}|${g.date}|${g.event}|${g.result}|${g.plyCount}`;
        const byKey = new Map(current.map((rec) => [keyOf(rec), rec]));
        for (const item of incoming) {
          if (isBuiltinGameId(item.id)) {
            builtinOverrides[item.id] = {
              isFavorite: item.isFavorite,
              folderIds: item.folderIds,
              tags: item.tags,
              deleted: false,
            };
            updatedCount++;
            continue;
          }
          const key = keyOf({
            red: item.redPlayer,
            black: item.blackPlayer,
            date: item.date,
            event: item.event,
            result: resultToPgnToken(item.result),
            plyCount: item.movesData?.length ?? item.pliesCount,
          });
          const match = byKey.get(key);
          const saved = await gamesUpsert(
            libraryItemToUpsertPayload(item, match ? match.id : null)
          );
          if (!saved) continue;
          if (match) updatedCount++;
          else addedCount++;
        }
      }
      writeBuiltinLibraryOverrides(builtinOverrides);
      setBuiltinRev((r) => r + 1);
      await refreshLibrary();
      setImportBannerMessage(
        strategy === 'replace'
          ? `已使用备份替换棋谱库（载入 ${addedCount} 局自存谱）`
          : `已合并棋谱库备份：新增 ${addedCount} 局，更新 ${updatedCount} 局`
      );
      return { addedCount, updatedCount };
    },
    [refreshLibrary]
  );

  const handleBatchImportLibraryFiles = useCallback(
    async (files: File[], targetFolderId?: string | null): Promise<BatchImportOutcome> => {
      const outcome = await extractBatchLibraryGamesFromFiles(
        files,
        libraryGames,
        targetFolderId
      );
      if (outcome.addedGames.length > 0) {
        if (isTauriRuntime()) {
          for (const item of outcome.addedGames) {
            await gamesUpsert(libraryItemToUpsertPayload(item, null));
          }
          await refreshLibrary();
        } else {
          setLocalFallbackUserGames((prev) => {
            const existingFps = new Set(
              prev.map((g) => computeLibraryGameFingerprint(g))
            );
            const fresh = outcome.addedGames.filter(
              (g) => !existingFps.has(computeLibraryGameFingerprint(g))
            );
            return fresh.length > 0 ? [...fresh, ...prev] : prev;
          });
        }
      }
      return outcome;
    },
    [libraryGames, refreshLibrary]
  );

  const handleCreateLibraryFolder = useCallback((name: string): LibraryFolder | null => {
    const clean = name.trim().slice(0, 20);
    if (!clean) return null;
    const nowIso = new Date().toISOString();
    const created: LibraryFolder = {
      id: `folder-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      name: clean,
      kind: 'custom',
      parentId: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      syncStatus: 'local-only',
    };
    setLibraryFolders((prev) => [...prev, created]);
    return created;
  }, []);

  const handleRenameLibraryFolder = useCallback((folderId: string, name: string) => {
    const clean = name.trim().slice(0, 20);
    if (!clean) return;
    const nowIso = new Date().toISOString();
    setLibraryFolders((prev) =>
      prev.map((f) => (f.id === folderId ? { ...f, name: clean, updatedAt: nowIso } : f))
    );
  }, []);

  const handleDeleteLibraryFolder = useCallback(
    (folderId: string) => {
      setLibraryFolders((prev) => prev.filter((f) => f.id !== folderId));
      // Built-in overrides cleanup
      const overrides = readBuiltinLibraryOverrides();
      let overridesChanged = false;
      for (const id of Object.keys(overrides)) {
        const entry = overrides[id];
        if (entry?.folderIds?.includes(folderId)) {
          overrides[id] = {
            ...entry,
            folderIds: entry.folderIds.filter((x) => x !== folderId),
          };
          overridesChanged = true;
        }
      }
      if (overridesChanged) {
        writeBuiltinLibraryOverrides(overrides);
        setBuiltinRev((r) => r + 1);
      }
      setLocalFallbackUserGames((prev) =>
        prev.map((g) =>
          Array.isArray(g.folderIds) && g.folderIds.includes(folderId)
            ? { ...g, folderIds: g.folderIds.filter((id) => id !== folderId) }
            : g
        )
      );
      if (isTauriRuntime()) {
        const affected = sqliteGames.filter((g) => g.folderIds?.includes(folderId));
        if (affected.length > 0) {
          void (async () => {
            for (const g of affected) {
              const updated: LibraryGameItem = {
                ...g,
                folderIds: (g.folderIds || []).filter((id) => id !== folderId),
              };
              const numId = Number(g.id);
              if (Number.isFinite(numId) && numId > 0) {
                await gamesUpsert(libraryItemToUpsertPayload(updated, numId));
              }
            }
            await refreshLibrary();
          })();
        }
      }
    },
    [sqliteGames, refreshLibrary]
  );

  const handleToggleGameFolder = useCallback(
    (gameId: string, folderId: string) => {
      const target = libraryGames.find((g) => g.id === gameId);
      if (!target) return;
      const curr = target.folderIds || [];
      const nextFolders = curr.includes(folderId)
        ? curr.filter((id) => id !== folderId)
        : [...curr, folderId];
      if (isBuiltinGameId(gameId)) {
        const overrides = readBuiltinLibraryOverrides();
        overrides[gameId] = {
          ...(overrides[gameId] || {}),
          folderIds: nextFolders,
        };
        writeBuiltinLibraryOverrides(overrides);
        setBuiltinRev((r) => r + 1);
        return;
      }
      const updatedItem: LibraryGameItem = {
        ...target,
        folderIds: nextFolders,
        updatedAt: new Date().toISOString(),
      };
      if (isTauriRuntime() && /^\d+$/.test(gameId)) {
        const numId = Number(gameId);
        setSqliteGames((prev) => prev.map((g) => (g.id === gameId ? updatedItem : g)));
        void gamesUpsert(libraryItemToUpsertPayload(updatedItem, numId)).then(() =>
          refreshLibrary()
        );
      } else {
        setLocalFallbackUserGames((prev) =>
          prev.map((g) => (g.id === gameId ? updatedItem : g))
        );
      }
    },
    [libraryGames, refreshLibrary]
  );

  const handleUpdateGameTags = useCallback(
    (gameId: string, tags: string[]) => {
      const target = libraryGames.find((g) => g.id === gameId);
      if (!target) return;
      if (isBuiltinGameId(gameId)) {
        const overrides = readBuiltinLibraryOverrides();
        overrides[gameId] = {
          ...(overrides[gameId] || {}),
          tags,
        };
        writeBuiltinLibraryOverrides(overrides);
        setBuiltinRev((r) => r + 1);
        return;
      }
      const updatedItem: LibraryGameItem = {
        ...target,
        tags,
        updatedAt: new Date().toISOString(),
      };
      if (isTauriRuntime() && /^\d+$/.test(gameId)) {
        const numId = Number(gameId);
        setSqliteGames((prev) => prev.map((g) => (g.id === gameId ? updatedItem : g)));
        void gamesUpsert(libraryItemToUpsertPayload(updatedItem, numId)).then(() =>
          refreshLibrary()
        );
      } else {
        setLocalFallbackUserGames((prev) =>
          prev.map((g) => (g.id === gameId ? updatedItem : g))
        );
      }
    },
    [libraryGames, refreshLibrary]
  );

  const handleExportLibraryGame = useCallback(
    (game: LibraryGameItem) => {
      let baseFenStr = game.baseFen || game.fen || INITIAL_FEN;
      let exportMovesList: MoveRecord[] = [];
      let basePieces = createInitialPieces('even');
      let baseTurn: Camp = 'red';
      if (game.movesData && game.movesData.length > 0) {
        const parsedBase = parseFenToPieces(game.baseFen || INITIAL_FEN);
        basePieces = parsedBase ? parsedBase.pieces : createInitialPieces('even');
        baseTurn = parsedBase ? parsedBase.turn : 'red';
        baseFenStr = piecesToFen(basePieces, baseTurn);
        exportMovesList = replayCompactMoves(basePieces, game.movesData, baseTurn).moves;
      } else if (!game.fen) {
        const sampleSession = getSampleSession();
        basePieces = sampleSession.initialPieces;
        baseFenStr = piecesToFen(sampleSession.initialPieces, 'red');
        exportMovesList = sampleSession.moves;
      }
      const pgnContent = game.moveTree
        ? formatMoveTreeToPgn(
            game,
            hydrateMoveTreeFromCompact(
              game.moveTree,
              basePieces,
              baseTurn,
              exportMovesList,
              exportMovesList.length
            ),
            baseFenStr,
            true,
            true
          )
        : formatGameToPgn(game, exportMovesList, baseFenStr, true);
      const fileName = sanitizeExportFilename(
        `${game.redPlayer}_vs_${game.blackPlayer}_${game.opening || 'xiangqi'}`
      );
      downloadTextFile(`${fileName}.pgn`, pgnContent);
    },
    [getSampleSession]
  );

  const handleLoadLibraryGame = useCallback(
    (game: LibraryGameItem) => {
      cancelActiveGameReview();
      setReviewRuntime(null);
      setReviewAccuracy({ red: null, black: null });
      setMistakeDrillState(null);
      setLectureSpoilerMask(false);
      setFlipped(false);

      const loadStructuredItem = (item: LibraryGameItem) => {
        setWorkspace('study');
        setRightTab('moves');
        setIsAnalyzing(false);
        setManualTerminalOutcome(null);
        setDismissedDrawClaimKey(null);
        setMetadata((prev) => ({
          ...prev,
          redPlayer: item.redPlayer,
          blackPlayer: item.blackPlayer,
          event: item.event,
          date: item.date,
          result: item.result,
          opening: item.opening,
          isFavorite: item.isFavorite,
        }));
        const isEndgameEntry = item.category === 'endgame';

        if (item.movesData && item.movesData.length > 0) {
          const parsedBase = parseFenToPieces(item.baseFen || item.fen || INITIAL_FEN);
          const basePieces = parsedBase ? parsedBase.pieces : createInitialPieces('even');
          const baseTurn = parsedBase ? parsedBase.turn : 'red';
          const replayed = replayCompactMoves(basePieces, item.movesData, baseTurn);
          const targetPly = isEndgameEntry ? 0 : replayed.moves.length;
          const nextTree = item.moveTree
            ? hydrateMoveTreeFromCompact(
                item.moveTree,
                basePieces,
                baseTurn,
                replayed.moves,
                targetPly,
                undefined,
                isEndgameEntry ? 'root' : undefined
              )
            : buildMoveTreeFromLinearMoves(replayed.moves, undefined, targetPly);
          rememberSessionStart(basePieces, baseTurn);
          setStudyResetNonce((n) => n + 1);
          applyStudyMoveTree(nextTree, basePieces, baseTurn);
          setActiveLibraryGameId(item.id);
          setStatusMessage(`已打开「${item.opening || item.event}」`);
          return true;
        }

        if (item.fen) {
          const parsed = parseFenToPieces(item.fen);
          if (parsed) {
            const nextTree = item.moveTree
              ? hydrateMoveTreeFromCompact(
                  item.moveTree,
                  parsed.pieces,
                  parsed.turn,
                  [],
                  0,
                  undefined,
                  isEndgameEntry ? 'root' : undefined
                )
              : buildMoveTreeFromLinearMoves([], undefined, 0);
            rememberSessionStart(parsed.pieces, parsed.turn);
            setStudyResetNonce((n) => n + 1);
            applyStudyMoveTree(nextTree, parsed.pieces, parsed.turn);
            setActiveLibraryGameId(item.id);
            setStatusMessage('已载入局面 FEN');
            return true;
          }
        }
        return false;
      };

      const n = Number(game.id);
      if (isTauriRuntime() && Number.isFinite(n) && n > 0 && /^\d+$/.test(game.id)) {
        void (async () => {
          const rec = await gamesGet(n);
          if (rec) {
            const hydratedItem = gameRecordToLibraryItem(rec);
            if (hydratedItem.moveTree) {
              loadStructuredItem(hydratedItem);
              return;
            }
            const ucis = (rec.movesUci || '')
              .split(/\s+/)
              .map((s) => s.trim())
              .filter(Boolean);
            const startFen = rec.startFen || INITIAL_FEN;
            if (ucis.length > 0) {
              const rebuilt = await uciMovesToRecords(startFen, ucis);
              if (rebuilt) {
                const baseT = campFromFen(startFen);
                const nextTree = buildMoveTreeFromLinearMoves(
                  rebuilt.moves,
                  undefined,
                  rebuilt.moves.length
                );
                setWorkspace('study');
                setRightTab('moves');
                setIsAnalyzing(false);
                setManualTerminalOutcome(null);
                setDismissedDrawClaimKey(null);
                setMetadata((prev) => ({
                  ...prev,
                  redPlayer: hydratedItem.redPlayer,
                  blackPlayer: hydratedItem.blackPlayer,
                  event: hydratedItem.event,
                  date: hydratedItem.date,
                  result: hydratedItem.result,
                  opening: hydratedItem.opening,
                  isFavorite: hydratedItem.isFavorite,
                }));
                rememberSessionStart(rebuilt.startPieces, baseT);
                setStudyResetNonce((n2) => n2 + 1);
                applyStudyMoveTree(nextTree, rebuilt.startPieces, baseT);
                setActiveLibraryGameId(String(rec.id));
                setStatusMessage(`已打开库中对局 #${rec.id}`);
                return;
              }
            }
            if (loadStructuredItem(hydratedItem)) return;
          }
          if (!loadStructuredItem(game)) {
            setStatusMessage('该条目无可用着法或 FEN，无法载入');
          }
        })();
        return;
      }

      if (!loadStructuredItem(game)) {
        const sampleSession = getSampleSession();
        const sampleTree = selectPlyInTree(
          buildSampleStudyMoveTree(sampleSession.moves),
          12,
          true
        );
        setWorkspace('study');
        setRightTab('moves');
        setMetadata((prev) => ({
          ...prev,
          redPlayer: game.redPlayer,
          blackPlayer: game.blackPlayer,
          event: game.event,
          date: game.date,
          result: game.result,
          opening: game.opening,
          isFavorite: game.isFavorite,
        }));
        rememberSessionStart(sampleSession.initialPieces, 'red');
        setStudyResetNonce((n2) => n2 + 1);
        applyStudyMoveTree(sampleTree, sampleSession.initialPieces, 'red');
        setActiveLibraryGameId(game.id);
      }
    },
    [rememberSessionStart, cancelActiveGameReview, applyStudyMoveTree, getSampleSession]
  );

  const handleLoadLibraryGameAtHit = useCallback(
    (hit: PositionSearchHit, applyMirror: boolean) => {
      cancelActiveGameReview();
      setReviewRuntime(null);
      setReviewAccuracy({ red: null, black: null });
      setMistakeDrillState(null);
      setLectureSpoilerMask(false);
      setFlipped(false);

      const game = hit.game;
      const baseSourceFen = game.baseFen || game.fen || INITIAL_FEN;
      const parsedBase = parseFenToPieces(baseSourceFen);
      const rawBasePieces = parsedBase ? parsedBase.pieces : createInitialPieces('even');
      const rawBaseTurn = parsedBase ? parsedBase.turn : 'red';
      const replayedMoves =
        game.movesData && game.movesData.length > 0
          ? replayCompactMoves(rawBasePieces, game.movesData, rawBaseTurn).moves
          : [];

      const rawTree = game.moveTree
        ? hydrateMoveTreeFromCompact(
            game.moveTree,
            rawBasePieces,
            rawBaseTurn,
            replayedMoves,
            hit.matchedPly,
            undefined,
            hit.matchedNodeId
          )
        : buildMoveTreeFromLinearMoves(replayedMoves, undefined, hit.matchedPly);

      const shouldMirror = applyMirror && hit.isMirrored;
      const finalBundle = shouldMirror
        ? mirrorMoveTreeState(rawTree, rawBasePieces)
        : { tree: rawTree, basePieces: rawBasePieces };

      setWorkspace('study');
      setRightTab('moves');
      setIsAnalyzing(false);
      setManualTerminalOutcome(null);
      setDismissedDrawClaimKey(null);
      setMetadata((prev) => ({
        ...prev,
        redPlayer: game.redPlayer,
        blackPlayer: game.blackPlayer,
        event: game.event,
        date: game.date,
        result: game.result,
        opening: game.opening,
        isFavorite: game.isFavorite,
      }));
      rememberSessionStart(finalBundle.basePieces, rawBaseTurn);
      setStudyResetNonce((n) => n + 1);
      applyStudyMoveTree(finalBundle.tree, finalBundle.basePieces, rawBaseTurn);
      setActiveLibraryGameId(game.id);
      const msg = `已定位至「${game.opening || game.event}」第 ${hit.matchedPly} 手${
        shouldMirror ? ' · 已自动左右镜像对齐当前盘面' : ''
      }`;
      setImportBannerMessage(msg);
      setStatusMessage(msg);
    },
    [cancelActiveGameReview, rememberSessionStart, applyStudyMoveTree]
  );

  // ==================== 3. 派生计算：当前谱系、子力战利品、合法落点与威胁雷达 ====================
  const activeMovesList = variationMoves || mainMoves;
  const lastMove = useMemo(() => {
    if (currentPly <= 0) return null;
    return activeMovesList[currentPly - 1] || null;
  }, [activeMovesList, currentPly]);

  const selectedPiece = useMemo(
    () => pieces.find((p) => p.id === selectedPieceId) || null,
    [pieces, selectedPieceId]
  );

  useEffect(() => {
    if (!selectedPiece || workspace === 'setup' || isBotThinking || selectedPiece.camp !== turn) {
      setLegalTargets([]);
      return;
    }
    setLegalTargets(getSafeLegalMovesForPiece(selectedPiece, pieces));
  }, [selectedPiece, pieces, turn, workspace, isBotThinking]);

  const liveFen = boardFen(pieces, turn);
  const analysisFresh = analysisFen !== '' && analysisFen === liveFen;

  const currentEngineEval = useMemo(() => {
    const live = analysisFresh ? multiPvData.lines[0] : undefined;
    if (live) {
      return {
        scoreCp: live.scoreCp,
        mateIn: live.mate,
        hasEngineScore: true as const,
      };
    }
    // After game review: use scored ply eval (red-advantage pawns) on mainline only.
    // Variation plies do not share mainline eval indices.
    if (
      !variationMoves &&
      reviewRuntime?.status === 'done' &&
      reviewRuntime.evals.length > 0
    ) {
      const plyEval = reviewRuntime.evals[currentPly];
      if (plyEval && Number.isFinite(plyEval.redCp)) {
        return {
          scoreCp: Number((plyEval.redCp / 100).toFixed(2)),
          mateIn: undefined as number | undefined,
          hasEngineScore: true as const,
        };
      }
    }
    if (
      !variationMoves &&
      lastMove &&
      typeof lastMove.evalScore === 'number'
    ) {
      return {
        scoreCp: lastMove.evalScore,
        mateIn: lastMove.mateIn,
        hasEngineScore: true as const,
      };
    }
    return {
      scoreCp: null as number | null,
      mateIn: undefined as number | undefined,
      hasEngineScore: false as const,
    };
  }, [analysisFresh, multiPvData, lastMove, reviewRuntime, currentPly, variationMoves]);

  // 自然终局（绝杀/困毙）随局面变化推导，载入残局/回退历史手时同样生效
  useEffect(() => {
    if (workspace === 'setup') {
      setTerminalOutcome(null);
      return;
    }
    setTerminalOutcome(detectTerminal(pieces, turn));
  }, [workspace, pieces, turn]);

  // 手工终局（认输/议和/判和/超时）优先于引擎判定的自然终局
  const effectiveTerminal = manualTerminalOutcome || terminalOutcome;

  const materialStats = useMemo(() => calculateMaterialAndCaptures(pieces), [pieces]);

  // Threat radar: engine PV as if it were the opponent to move on this position.
  useEffect(() => {
    if (engineStatus !== 'ready' || !threatRadarEnabled || workspace !== 'study') {
      setThreatArrow(null);
      return;
    }
    let cancelled = false;
    const opponent: Camp = deferredTurn === 'red' ? 'black' : 'red';
    const timer = window.setTimeout(() => {
    void (async () => {
      try {
        const best = await engineBestMove({
          fen: boardFen(deferredPieces, opponent),
          multipv: 1,
          thinktype: 1,
          thinkdepth: Math.min(12, engineDepth),
          movetimeMs: 400,
        });
        if (cancelled) return;
        const parsed = best ? parseUciMove(best) : null;
        if (!parsed) {
          setThreatArrow(null);
          return;
        }
        const piece = getPieceAt(deferredPieces, parsed.from.row, parsed.from.col);
        const notation = piece
          ? formatChineseMoveNotation(piece, parsed.from, parsed.to)
          : best || '';
        setThreatArrow({
          rank: 99,
          from: parsed.from,
          to: parsed.to,
          scoreText: `威胁 ${notation}`,
          notation,
          isThreat: true,
        });
      } catch {
        if (!cancelled) setThreatArrow(null);
      }
    })();
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [engineStatus, threatRadarEnabled, workspace, deferredPieces, deferredTurn, engineDepth]);


  const inCheckCamp = useMemo((): Camp | null => {
    if (isCampInCheck(pieces, 'red')) return 'red';
    if (isCampInCheck(pieces, 'black')) return 'black';
    return null;
  }, [pieces]);

  // 无吃子计数与重复局面检测（供可判和提示与状态栏展示）
  const drawRuleStatus = useMemo<DrawRuleStatus | null>(() => {
    if (workspace === 'setup') return null;
    const playCfg =
      workspace === 'play'
        ? getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap)
        : null;
    const basePiecesForDraw = playCfg ? playCfg.createBasePieces() : sessionStartPieces;
    const baseTurnForDraw: Camp = playCfg ? playCfg.baseTurn : sessionStartTurn;
    return computeDrawRuleStatus(basePiecesForDraw, baseTurnForDraw, activeMovesList, currentPly);
  }, [
    workspace,
    getPlaySetupConfig,
    playOpponentMode,
    playHumanCamp,
    handicap,
    sessionStartPieces,
    sessionStartTurn,
    activeMovesList,
    currentPly,
  ]);

  // 达到自然限着/三次重复/死和，或出现单方长将违例时给出顶部提示
  const drawClaimPrompt = useMemo(() => {
    if (!drawRuleStatus || effectiveTerminal || workspace === 'setup') {
      return null;
    }

    if (drawRuleStatus.perpetualCheckCamp && workspace !== 'play') {
      const claimKey = `${workspace}-${currentPly}-perpetual-check`;
      if (dismissedDrawClaimKey === claimKey) {
        return null;
      }
      const offenderLabel = drawRuleStatus.perpetualCheckCamp === 'red' ? '红方' : '黑方';
      return {
        claimKey,
        kind: 'perpetual-check' as const,
        isViolationAlert: true,
        label: `单方长将禁止 · ${offenderLabel}须变着`,
        detail: `三次重复循环内${offenderLabel}每步连续将军，按棋规不变判负（请勿按和棋结算）`,
      };
    }

    if (drawRuleStatus.canClaimRepetitionDraw) {
      const claimKey = `${workspace}-${currentPly}-repetition`;
      if (dismissedDrawClaimKey === claimKey) return null;
      return {
        claimKey,
        kind: 'repetition' as const,
        isViolationAlert: false,
        label: '三次重复局面 · 可判和',
        detail: `当前相同局面已累计出现 ${drawRuleStatus.repetitionCount} 次（非单方长将）`,
      };
    }

    if (drawRuleStatus.canClaim60MoveDraw) {
      const claimKey = `${workspace}-${currentPly}-60moves`;
      if (dismissedDrawClaimKey === claimKey) return null;
      return {
        claimKey,
        kind: '60moves' as const,
        isViolationAlert: false,
        label: '60 回合无吃子 · 可判和',
        detail: `已连续 ${drawRuleStatus.noCaptureRounds} 回合无吃子（已扣除将军手数），达到自然限着`,
      };
    }

    if (drawRuleStatus.canClaimInsufficientDraw) {
      const claimKey = `${workspace}-${currentPly}-insufficient`;
      if (dismissedDrawClaimKey === claimKey) return null;
      return {
        claimKey,
        kind: 'insufficient' as const,
        isViolationAlert: false,
        label: '双方无进攻子力 · 死和',
        detail: '场上均无车马炮兵卒，按象棋规例可一键判和',
      };
    }

    return null;
  }, [
    drawRuleStatus,
    effectiveTerminal,
    workspace,
    currentPly,
    dismissedDrawClaimKey,
  ]);

  // ==================== 3.5 开局定式匹配、四源开局库、以局搜谱与错题抽考 ====================
  const isOpeningContext = workspace === 'study';
  const matchedOpeningResult = useMemo(
    () => (isOpeningContext ? lookupOpeningBookMatch(pieces, turn) : null),
    [isOpeningContext, pieces, turn]
  );
  const matchedOpeningNode = matchedOpeningResult?.node ?? null;
  const isMirroredOpeningMatch = matchedOpeningResult?.isMirrored ?? false;

  const openingMatchTimeline = useMemo(() => {
    if (!isOpeningContext) return [];
    const baseSnap = sessionStartPieces;
    const baseTurnVal: Camp = sessionStartTurn;
    const maxPly = activeMovesList.length;
    const timeline: ({
      ply: number;
      openingName: string;
      category: OpeningBookCategory;
      matchKeyword: string;
    } | null)[] = new Array(maxPly + 1).fill(null);

    let latestMatch: {
      ply: number;
      openingName: string;
      category: OpeningBookCategory;
      matchKeyword: string;
    } | null = null;

    const rootNode = lookupOpeningBookMatch(baseSnap, baseTurnVal)?.node ?? null;
    if (rootNode) {
      latestMatch = {
        ply: 0,
        openingName: rootNode.openingName,
        category: rootNode.category,
        matchKeyword: rootNode.matchKeyword,
      };
    }
    timeline[0] = latestMatch;

    for (let ply = 1; ply <= maxPly; ply++) {
      timeline[ply] = latestMatch;
      const move = activeMovesList[ply - 1];
      if (!move?.piecesSnapshot) continue;
      const snapTurn: Camp = move.piece.camp === 'red' ? 'black' : 'red';
      const node = lookupOpeningBookMatch(move.piecesSnapshot, snapTurn)?.node ?? null;
      if (node) {
        latestMatch = {
          ply,
          openingName: node.openingName,
          category: node.category,
          matchKeyword: node.matchKeyword,
        };
      }
    }
    return timeline;
  }, [isOpeningContext, sessionStartPieces, sessionStartTurn, activeMovesList]);

  const lastMatchedOpeningInfo = useMemo(() => {
    if (!isOpeningContext || matchedOpeningNode || currentPly <= 0) return null;
    const clampedPly = Math.min(currentPly, openingMatchTimeline.length - 1);
    return clampedPly >= 0 ? openingMatchTimeline[clampedPly] : null;
  }, [isOpeningContext, matchedOpeningNode, currentPly, openingMatchTimeline]);

  const activeMatchKeyword =
    matchedOpeningNode?.matchKeyword ?? lastMatchedOpeningInfo?.matchKeyword ?? '';
  const matchedLibraryCount = useMemo(
    () => countMatchingLibraryGames(libraryGames, activeMatchKeyword),
    [libraryGames, activeMatchKeyword]
  );
  const positionSearchHits = useMemo(
    () => (isOpeningContext ? searchLibraryByPosition(pieces, turn, libraryGames) : []),
    [isOpeningContext, pieces, turn, libraryGames]
  );

  const personalOpeningTree = useMemo(
    () => buildPrivateOpeningTree(libraryGames, privateTreeFolderId),
    [libraryGames, privateTreeFolderId]
  );
  const personalOpeningResult = useMemo(
    () =>
      isOpeningContext && openingSourceMode === 'personal'
        ? lookupPersonalOpeningBook(personalOpeningTree, pieces, turn)
        : null,
    [isOpeningContext, openingSourceMode, personalOpeningTree, pieces, turn]
  );
  const externalOpeningResult = useMemo(
    () =>
      isOpeningContext && openingSourceMode === 'external'
        ? lookupExternalOpeningBook(externalBooks, pieces, turn)
        : { moves: [], isMirrored: false, matchedBookNames: [] },
    [isOpeningContext, openingSourceMode, externalBooks, pieces, turn]
  );

  const handleMountExternalBookFiles = useCallback(async (files: File[]) => {
    const addedDatasets: ExternalOpeningBookDataset[] = [];
    const errors: string[] = [];
    for (const file of files) {
      const res = await parseExternalOpeningBookFile(file);
      if (res.dataset) {
        addedDatasets.push(res.dataset);
      } else if (res.error) {
        errors.push(res.error);
      }
    }
    if (addedDatasets.length > 0) {
      setExternalBooks((prev) => [...prev, ...addedDatasets]);
    }
    return { added: addedDatasets.length, errors };
  }, []);

  const handleRemoveExternalBook = useCallback((bookId: string) => {
    setExternalBooks((prev) => prev.filter((b) => b.id !== bookId));
  }, []);

  useEffect(() => {
    if (!cloudBookEnabled) {
      setCloudBookStatus('disabled');
      setCloudBookMoves([]);
      setCloudBookMessage(null);
      return;
    }
    if (!isOpeningContext || openingSourceMode !== 'cloud') {
      return;
    }
    if (lectureSpoilerMask || mistakeDrillState?.active) {
      return;
    }

    const controller = new AbortController();
    const fen = piecesToFen(pieces, turn);
    setCloudBookStatus('loading');
    setCloudBookMessage('正在向云库请求当前局面的推荐着法…');

    void queryCloudOpeningBook({
      enabled: true,
      fen,
      pieces,
      turn,
      endpoint: cloudBookEndpoint,
      signal: controller.signal,
    }).then((res) => {
      if (controller.signal.aborted) return;
      setCloudBookStatus(res.status);
      setCloudBookMoves(res.moves);
      setCloudBookMessage(res.message);
    });

    return () => controller.abort();
  }, [
    cloudBookEnabled,
    cloudBookEndpoint,
    isOpeningContext,
    openingSourceMode,
    pieces,
    turn,
    cloudRefreshTick,
    lectureSpoilerMask,
    mistakeDrillState?.active,
  ]);

  // 摆子工坊实时静态校验（双将在位 · 将帅不照面 · 非先行方未被将军）
  const setupValidation = useMemo(
    () =>
      workspace === 'setup'
        ? validateSetupPosition(pieces, setupTurn)
        : {
            isValid: true,
            reason: null,
            hasBothGenerals: true,
            generalsFacing: false,
            inactiveCampInCheck: null,
          },
    [workspace, pieces, setupTurn]
  );

  const captureStudy = useCallback(
    (): StudySnapshot => ({
      pieces,
      basePieces: sessionStartPieces,
      baseTurn: sessionStartTurn,
      turn,
      mainMoves,
      variationMoves,
      branchOriginPly,
      ply: currentPly,
      metadata,
      activeLibraryGameId,
      flipped,
      moveTree: serializeMoveTreeToCompact(studyMoveTree),
    }),
    [
      pieces,
      sessionStartPieces,
      sessionStartTurn,
      turn,
      mainMoves,
      variationMoves,
      branchOriginPly,
      currentPly,
      metadata,
      activeLibraryGameId,
      flipped,
      studyMoveTree,
    ]
  );

  const applyStudySnapshot = useCallback(
    (snap: StudySnapshot | null) => {
      if (!snap) {
        const init = createInitialPieces();
        const freshTree = buildMoveTreeFromLinearMoves([], undefined, 0);
        setSessionStartPieces(init.map((p) => ({ ...p })));
        setSessionStartTurn('red');
        setStudyResetNonce((n) => n + 1);
        applyStudyMoveTree(freshTree, init, 'red');
        setActiveLibraryGameId(null);
        setFlipped(false);
        return;
      }
      const baseP = snap.basePieces.map((p) => ({ ...p }));
      const baseT = snap.baseTurn || 'red';
      const hydratedTree = snap.moveTree
        ? hydrateMoveTreeFromCompact(
            snap.moveTree,
            baseP,
            baseT,
            snap.mainMoves,
            snap.ply
          )
        : buildMoveTreeFromLegacySession({
            mainMoves: snap.mainMoves,
            variationMoves: snap.variationMoves,
            branchOriginPly: snap.branchOriginPly,
            currentPly: snap.ply,
          });
      setSessionStartPieces(baseP);
      setSessionStartTurn(baseT);
      setStudyResetNonce((n) => n + 1);
      applyStudyMoveTree(hydratedTree, baseP, baseT);
      setMetadata(snap.metadata);
      setActiveLibraryGameId(snap.activeLibraryGameId ?? null);
      setFlipped(snap.flipped);
    },
    [applyStudyMoveTree]
  );

  useEffect(() => {
    workspaceRef.current = workspace;
  }, [workspace]);

  useEffect(() => {
    if (workspace !== 'study') return;
    const snap = captureStudy();
    studySnapRef.current = snap;
    const timer = window.setTimeout(() => saveStudySnapshot(snap), 350);
    return () => window.clearTimeout(timer);
  }, [workspace, captureStudy]);

  useEffect(() => {
    const flush = () => {
      if (workspaceRef.current === 'study' && studySnapRef.current) {
        saveStudySnapshot(studySnapRef.current);
      }
    };
    window.addEventListener('pagehide', flush);
    return () => window.removeEventListener('pagehide', flush);
  }, []);

  useEffect(() => {
    if (!checkSealEffect) return;
    const timer = window.setTimeout(() => setCheckSealEffect(null), 1300);
    return () => window.clearTimeout(timer);
  }, [checkSealEffect]);

  useEffect(() => {
    if (!illegalMoveWarning) return;
    const timer = window.setTimeout(() => setIllegalMoveWarning(null), 2200);
    return () => window.clearTimeout(timer);
  }, [illegalMoveWarning]);

  useEffect(() => {
    if (!illegalCheckCamp) return;
    const timer = window.setTimeout(() => setIllegalCheckCamp(null), 450);
    return () => window.clearTimeout(timer);
  }, [illegalCheckCamp]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    if (engineThreads.trim()) {
      void setEngineOption('Threads', engineThreads.trim()).catch(() => undefined);
      void setSecondaryEngineOption('Threads', engineThreads.trim()).catch(() => undefined);
    }
    if (engineHashMb.trim()) {
      void setEngineOption('Hash', engineHashMb.trim()).catch(() => undefined);
      void setSecondaryEngineOption('Hash', engineHashMb.trim()).catch(() => undefined);
    }
  }, [engineThreads, engineHashMb]);

  useEffect(() => {
    if (!secondaryEnginePath || !isTauriRuntime()) {
      setSecondaryStarted(false);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        await setSecondaryEngineProgram(secondaryEnginePath);
        // Re-apply Threads / Hash to the freshly started secondary process.
        if (engineThreads.trim()) {
          await setSecondaryEngineOption('Threads', engineThreads.trim());
        }
        if (engineHashMb.trim()) {
          await setSecondaryEngineOption('Hash', engineHashMb.trim());
        }
        const { startSecondaryEngine } = await import('./engineBridge');
        await startSecondaryEngine();
        if (!cancelled) setSecondaryStarted(true);
      } catch (e) {
        if (!cancelled) {
          setSecondaryStarted(false);
          setStatusMessage(String(e).replace(/^Error:\s*/, '') || '第二引擎未能启动');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // 依赖仅含 secondaryEnginePath：Threads/Hash 变化由上一 effect
    // 经 setSecondaryEngineOption 在线应用（ensure host 按需启动），
    // 无需为此整进程重启。
  }, [secondaryEnginePath]);

  useEffect(() => {
    if (!compareMode || workspace !== 'study' || !secondaryStarted) {
      setSecondaryLines([]);
      void stopSecondaryLiveAnalysis();
      return;
    }
    let stop: (() => void) | undefined;
    let cancelled = false;
    // 与主流一致：副引擎 info 高频事件按 ~80ms 合并刷新，避免双倍渲染压力。
    let pendingLines: MultiPVLine[] | null = null;
    const flushTimer = window.setInterval(() => {
      if (cancelled || !pendingLines) return;
      const lines = pendingLines;
      pendingLines = null;
      setSecondaryLines(lines);
    }, 80);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          stop = await startSecondaryLiveAnalysis({
            pieces: deferredPieces,
            turn: deferredTurn,
            multipv: multiPvCount,
            mode: engineSearchMode,
            thinkdepth: engineDepth,
            moveTimeMs: engineMoveTimeMs,
            onUpdate: (data) => {
              if (!cancelled) pendingLines = data.lines;
            },
          });
        } catch (e) {
          if (!cancelled) {
            setSecondaryLines([]);
            setCompareMode(false);
            setStatusMessage(String(e).replace(/^Error:\s*/, '') || '第二引擎分析失败');
          }
        }
      })();
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      window.clearInterval(flushTimer);
      stop?.();
    };
  }, [compareMode, workspace, secondaryStarted, deferredPieces, deferredTurn, multiPvCount, engineDepth, engineSearchMode, engineMoveTimeMs]);

  // ==================== 4. 切换工作空间、变着树控制与让子/自定义实战 ====================
  const handleSwitchWorkspace = useCallback(
    (nextWs: WorkspaceMode) => {
      if (workspace === 'study' && nextWs !== 'study') {
        cancelActiveGameReview();
        const snap = captureStudy();
        studySnapRef.current = snap;
        saveStudySnapshot(snap);
      }
      setWorkspace(nextWs);
      setIsReplaying(false);
      setSelectedPieceId(null);
      setHintArrow(null);
      setHoveredArrow(null);
      setRetryMistakePly(null);
      setRetryFeedback(null);
      setMistakeDrillState(null);
      setTerminalOutcome(null);
      setTerminalDismissed(false);
      setCheckSealEffect(null);
      setCheckAttackLines([]);
      setManualTerminalOutcome(null);
      setDismissedDrawClaimKey(null);
      setPlayActionNotice(null);
      setIllegalMoveWarning(null);
      resetClocksForPreset();

      if (nextWs === 'study') {
        applyStudySnapshot(loadStudySnapshot());
        setIsAnalyzing(false);
        setReviewRuntime(null);
      } else if (nextWs === 'play') {
        updatePlayCustomPosition(null);
        const cfg = getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap, null);
        const initP = cfg.createBasePieces();
        setPieces(initP);
        setMainMoves([]);
        setVariationMoves(null);
        setCurrentPly(0);
        setTurn(cfg.baseTurn);
        setFlipped(playOpponentMode === 'ai' && playHumanCamp === 'black');
        setIsAnalyzing(false);
        botSearchGenRef.current += 1;
        setIsBotThinking(false);
        pendingEngineReplyRef.current = !!cfg.aiCamp && cfg.baseTurn === cfg.aiCamp;
      } else if (nextWs === 'setup') {
        setSetupTurn(turn);
        setSetupPlacementError(null);
        setIsAnalyzing(false);
      }
    },
    [
      cancelActiveGameReview,
      handicap,
      workspace,
      captureStudy,
      applyStudySnapshot,
      resetClocksForPreset,
      updatePlayCustomPosition,
      getPlaySetupConfig,
      playOpponentMode,
      playHumanCamp,
      turn,
    ]
  );

  const handleStartPlayGame = useCallback(
    (
      newMode: PlayOpponentMode,
      newHumanCamp: Camp,
      newHandicap: HandicapType,
      newTier: EngineSkillTier,
      clearCustom = false
    ) => {
      cancelActiveGameReview();
      setReviewRuntime(null);
      setReviewAccuracy({ red: null, black: null });
      setPlayOpponentMode(newMode);
      setPlayHumanCamp(newHumanCamp);
      setHandicap(newHandicap);
      setSkillTier(newTier);
      const customOverride = clearCustom ? null : undefined;
      if (clearCustom) {
        updatePlayCustomPosition(null);
      }
      const cfg = getPlaySetupConfig(newMode, newHumanCamp, newHandicap, customOverride);
      const initP = cfg.createBasePieces();
      setPieces(initP);
      setMainMoves([]);
      setVariationMoves(null);
      setCurrentPly(0);
      setTurn(cfg.baseTurn);
      setFlipped(newMode === 'ai' && newHumanCamp === 'black');
      setHintArrow(null);
      setCheckSealEffect(null);
      setCheckAttackLines([]);
      setIllegalMoveWarning(null);
      botSearchGenRef.current += 1;
      setIsBotThinking(false);
      pendingEngineReplyRef.current = !!cfg.aiCamp && cfg.baseTurn === cfg.aiCamp;
      setTerminalOutcome(null);
      setTerminalDismissed(false);
      setManualTerminalOutcome(null);
      setDismissedDrawClaimKey(null);
      setPlayActionNotice(null);
      resetClocksForPreset();
    },
    [cancelActiveGameReview, updatePlayCustomPosition, getPlaySetupConfig, resetClocksForPreset]
  );

  // ==================== 5. 跳手、多分支变着树操控与人机自动应手 ====================
  const handleJumpPly = useCallback(
    (targetPly: number, useVariation?: boolean) => {
      if (workspace === 'play' && !effectiveTerminal) return;
      const onVariation =
        useVariation === true
          ? true
          : useVariation === false
            ? false
            : !!variationMoves;
      botSearchGenRef.current += 1;
      setIsBotThinking(false);
      setSelectedPieceId(null);
      setHintArrow(null);
      setManualTerminalOutcome(null);
      setDismissedDrawClaimKey(null);

      if (workspace === 'study') {
        setTerminalDismissed(false);
        const nextTree = selectPlyInTree(studyMoveTree, targetPly, !onVariation);
        applyStudyMoveTree(nextTree);
        return;
      }

      if (!onVariation && variationMoves) {
        setVariationMoves(null);
        setBranchOriginPly(null);
      }
      setTerminalDismissed(true);
      const list = onVariation && variationMoves ? variationMoves : mainMoves;
      const clamped = Math.max(0, Math.min(list.length, targetPly));
      setCurrentPly(clamped);

      if (clamped === 0) {
        if (workspace === 'play') {
          const playCfg = getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap);
          setPieces(playCfg.createBasePieces());
          setTurn(playCfg.baseTurn);
        } else {
          setPieces(sessionStartPieces.map((p) => ({ ...p })));
          setTurn(sessionStartTurn);
        }
      } else {
        const rec = list[clamped - 1];
        if (rec) {
          setPieces(rec.piecesSnapshot.map((p) => ({ ...p })));
          setTurn(rec.piece.camp === 'red' ? 'black' : 'red');
        }
      }
    },
    [
      workspace,
      effectiveTerminal,
      variationMoves,
      mainMoves,
      studyMoveTree,
      applyStudyMoveTree,
      handicap,
      getPlaySetupConfig,
      playOpponentMode,
      playHumanCamp,
      sessionStartPieces,
      sessionStartTurn,
    ]
  );

  const handleSelectTreeNode = useCallback(
    (nodeId: string) => {
      botSearchGenRef.current += 1;
      setIsBotThinking(false);
      setIsReplaying(false);
      setSelectedPieceId(null);
      setHintArrow(null);
      setCheckSealEffect(null);
      setIllegalMoveWarning(null);
      setTerminalDismissed(false);
      setManualTerminalOutcome(null);
      setDismissedDrawClaimKey(null);
      const nextTree = selectNodeInTree(studyMoveTree, nodeId);
      applyStudyMoveTree(nextTree);
    },
    [studyMoveTree, applyStudyMoveTree]
  );

  const handlePromoteVariationNode = useCallback(
    (nodeId: string, toGlobalMainline = false) => {
      cancelActiveGameReview();
      setReviewRuntime(null);
      setReviewAccuracy({ red: null, black: null });
      const nextTree = promoteVariationNode(studyMoveTree, nodeId, toGlobalMainline);
      applyStudyMoveTree(nextTree);
    },
    [cancelActiveGameReview, studyMoveTree, applyStudyMoveTree]
  );

  const handleReorderVariationNode = useCallback(
    (nodeId: string, delta: -1 | 1) => {
      const nextTree = reorderSiblingVariation(studyMoveTree, nodeId, delta);
      applyStudyMoveTree(nextTree);
    },
    [studyMoveTree, applyStudyMoveTree]
  );

  const handleDeleteVariationNode = useCallback(
    (nodeId: string) => {
      const nextTree = deleteVariationSubtree(studyMoveTree, nodeId);
      applyStudyMoveTree(nextTree);
    },
    [studyMoveTree, applyStudyMoveTree]
  );

  const handleToggleLectureSpoilerMask = useCallback(() => {
    setIsReplaying(false);
    setHintArrow(null);
    setHoveredArrow(null);
    setLectureSpoilerMask((prev) => !prev);
  }, []);

  const handleMirrorStudyTree = useCallback(() => {
    if (isBotThinking || workspace !== 'study') return;
    cancelActiveGameReview();
    setReviewRuntime(null);
    setReviewAccuracy({ red: null, black: null });
    setIsReplaying(false);
    setRetryMistakePly(null);
    setRetryFeedback(null);
    setSelectedPieceId(null);
    setHintArrow(null);
    setHoveredArrow(null);
    setImpactEffect(null);
    setCheckSealEffect(null);
    setIllegalMoveWarning(null);
    setTerminalDismissed(false);
    setManualTerminalOutcome(null);
    setDismissedDrawClaimKey(null);

    const mirrored = mirrorMoveTreeState(studyMoveTree, sessionStartPieces);
    setSessionStartPieces(mirrored.basePieces);
    setStudyResetNonce((n) => n + 1);
    applyStudyMoveTree(mirrored.tree, mirrored.basePieces, sessionStartTurn);
    playWoodClackSound(false, 4, 4, soundEnabled);
    setImportBannerMessage(
      '已左右镜像整谱：起始局面、全部分支中文记谱与画线标注已对称翻转'
    );
  }, [
    isBotThinking,
    workspace,
    cancelActiveGameReview,
    studyMoveTree,
    sessionStartPieces,
    sessionStartTurn,
    applyStudyMoveTree,
    soundEnabled,
  ]);

  /** Engine plays black in play/challenge. Generation guard drops stale replies. */
  const publishTone = useCallback(
    (board: Piece[], sideToMove: Camp) => {
      const terminal = detectTerminal(board, sideToMove);
      setTerminalOutcome(terminal);
      setTerminalDismissed(false);
      const checked = isCampInCheck(board, sideToMove);
      if (checked) {
        setCheckAttackLines(getCheckingAttackers(board, sideToMove));
        setCheckSealEffect({ id: Date.now(), camp: sideToMove });
      } else {
        setCheckAttackLines([]);
        setCheckSealEffect(null);
      }
      if (terminal) playCheckmateGongSound(soundEnabled);
      else if (checked) playCheckChimeSound(soundEnabled);
      return terminal;
    },
    [soundEnabled]
  );

  const requestEngineReply = useCallback(
    (boardPieces: Piece[], afterPly: number, recordsBeforeBot?: MoveRecord[], botCamp: Camp = 'black') => {
      if (detectTerminal(boardPieces, botCamp)) {
        publishTone(boardPieces, botCamp);
        return;
      }
      const gen = ++botSearchGenRef.current;
      setIsBotThinking(true);
      void (async () => {
        try {
          const diffId = skillTierToPlayDifficulty(skillTier);
          const diff =
            PLAY_DIFFICULTIES.find((d) => d.id === diffId) || PLAY_DIFFICULTIES[2];
          const fen = boardFen(boardPieces, botCamp);
          const best = await engineBestMove({
            fen,
            multipv: 1,
            thinktype: diff.thinktype,
            thinktimeSec: diff.thinktimeSec,
            thinkdepth: diff.thinkdepth,
            movetimeMs: diff.movetimeMs,
          });
          if (gen !== botSearchGenRef.current) return;
          const parsed = best ? parseUciMove(best) : null;
          if (parsed) {
            const botPiece = getPieceAt(boardPieces, parsed.from.row, parsed.from.col);
            if (botPiece && botPiece.camp === botCamp) {
              const botCap = getPieceAt(boardPieces, parsed.to.row, parsed.to.col);
              const afterBot = boardPieces
                .filter((p) => !(p.row === parsed.to.row && p.col === parsed.to.col))
                .map((p) =>
                  p.id === botPiece.id ? { ...p, row: parsed.to.row, col: parsed.to.col } : p
                );
              const botNotation = formatChineseMoveNotation(
                botPiece,
                parsed.from,
                parsed.to
              );
              const nextTurnAfterBot: Camp = botCamp === 'red' ? 'black' : 'red';
              const botRec: MoveRecord = {
                ply: afterPly + 1,
                piece: { ...botPiece },
                from: parsed.from,
                to: parsed.to,
                captured: botCap ? { ...botCap } : undefined,
                notation: botNotation,
                // 应手来自引擎 bestmove，与复盘分类器语义一致记为「妙」；
                // 此处没有引擎分数，不伪造评估值。
                quality: '妙',
                piecesSnapshot: afterBot,
              };
              playWoodClackSound(!!botCap, parsed.to.row, parsed.to.col, soundEnabled);
              setPieces(afterBot);
              const recordsAfterBot = [
                ...(recordsBeforeBot || []).slice(0, afterPly),
                botRec,
              ];
              const botTerminal = publishTone(afterBot, nextTurnAfterBot);
              let botPerpetualCamp: Camp | null = null;
              if (workspace === 'play' && !botTerminal) {
                const playCfg = getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap);
                botPerpetualCamp = computeDrawRuleStatus(
                  playCfg.createBasePieces(),
                  playCfg.baseTurn,
                  recordsAfterBot,
                  recordsAfterBot.length
                ).perpetualCheckCamp;
              }
              setMainMoves(recordsAfterBot);
              setCurrentPly(afterPly + 1);
              setTurn(nextTurnAfterBot);
              if (botPerpetualCamp) {
                const winner: Camp = botPerpetualCamp === 'red' ? 'black' : 'red';
                playCheckmateGongSound(soundEnabled);
                setTerminalDismissed(false);
                setManualTerminalOutcome({
                  kind: 'perpetual-check',
                  winner,
                  loser: botPerpetualCamp,
                  reasonText: `${botPerpetualCamp === 'red' ? '红方' : '黑方'}三次重复单方连续长将，按棋规违例判负`,
                });
              } else if (
                activeClockPreset.incrementMs > 0 &&
                workspace === 'play' &&
                !botTerminal
              ) {
                if (botCamp === 'red') {
                  setClockRedMs((ms) => ms + activeClockPreset.incrementMs);
                } else {
                  setClockBlackMs((ms) => ms + activeClockPreset.incrementMs);
                }
              }
            }
          } else if (!isTauriRuntime()) {
            setStatusMessage('浏览器预览无法人机对弈 · 请使用桌面客户端');
          }
        } catch (e) {
          if (gen === botSearchGenRef.current) {
            setStatusMessage(String(e).replace(/^Error:\s*/, '') || '引擎应手失败');
          }
        } finally {
          if (gen === botSearchGenRef.current) setIsBotThinking(false);
        }
      })();
    },
    [skillTier, soundEnabled, publishTone, workspace, handicap, getPlaySetupConfig, playOpponentMode, playHumanCamp, activeClockPreset.incrementMs]
  );

  useEffect(() => {
    if (!pendingEngineReplyRef.current) return;
    if (workspace !== 'play') return;
    const botCampForWs: Camp | null =
      getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap).aiCamp;
    if (botCampForWs === null) {
      // 本地双人对弈无引擎应手，直接消费挂起标记避免残留
      pendingEngineReplyRef.current = false;
      return;
    }
    if (turn !== botCampForWs || isBotThinking) return;
    if (detectTerminal(pieces, turn)) return;
    if (currentPly !== 0) {
      pendingEngineReplyRef.current = false;
      return;
    }
    pendingEngineReplyRef.current = false;
    requestEngineReply(pieces, 0, undefined, botCampForWs);
  }, [
    turn,
    isBotThinking,
    currentPly,
    pieces,
    requestEngineReply,
    workspace,
    getPlaySetupConfig,
    playOpponentMode,
    playHumanCamp,
    handicap,
  ]);

  const executeMoveOnBoard = useCallback(
    (from: Position, to: Position) => {
      const moving = getPieceAt(pieces, from.row, from.col);
      if (!moving) return;
      if (moving.camp !== turn) return;

      const legal = getSafeLegalMovesForPiece(moving, pieces);
      const allowed = legal.some((sq) => sq.row === to.row && sq.col === to.col);
      if (!allowed) {
        setIllegalCheckCamp(moving.camp);
        setIllegalMoveWarning('这步棋不合法');
        playInvalidWarningSound(soundEnabled);
        setSelectedPieceId(null);
        setLegalTargets([]);
        return;
      }

      const captured = getPieceAt(pieces, to.row, to.col);
      const notation = formatChineseMoveNotation(moving, from, to);

      const nextPieces = pieces
        .filter((p) => !(p.row === to.row && p.col === to.col))
        .map((p) => (p.id === moving.id ? { ...p, row: to.row, col: to.col } : p));

      const nextPly = currentPly + 1;
      const newRecord: MoveRecord = {
        ply: nextPly,
        piece: { ...moving },
        from,
        to,
        captured: captured ? { ...captured } : undefined,
        notation,
        piecesSnapshot: nextPieces.map((p) => ({ ...p })),
      };

      // 检查是否处于「错题盲测抽考 (Mistake Drill)」模式
      if (
        workspace === 'study' &&
        mistakeDrillState?.active &&
        currentPly === 0 &&
        mistakeDrillState.lastAttemptStatus !== 'correct'
      ) {
        const activeCardId = mistakeDrillState.queueIds[mistakeDrillState.currentIndex];
        const activeCard = mistakeCards.find((c) => c.id === activeCardId);
        if (activeCard) {
          const isDrillMatch =
            from.row === activeCard.bestMove.from.row &&
            from.col === activeCard.bestMove.from.col &&
            to.row === activeCard.bestMove.to.row &&
            to.col === activeCard.bestMove.to.col;
          const nowIso = new Date().toISOString();
          if (!isDrillMatch) {
            playInvalidWarningSound(soundEnabled);
            setSelectedPieceId(null);
            setLegalTargets([]);
            setMistakeCards((prev) =>
              prev.map((c) =>
                c.id === activeCard.id
                  ? {
                      ...c,
                      reviewCount: c.reviewCount + 1,
                      lastReviewedAt: nowIso,
                      updatedAt: nowIso,
                    }
                  : c
              )
            );
            setMistakeDrillState((prev) =>
              prev
                ? {
                    ...prev,
                    lastAttemptStatus: 'wrong',
                    lastAttemptFeedback: `试走「${notation}」并非最佳正着，请再思考或查看提示`,
                  }
                : null
            );
            return;
          }

          setMistakeCards((prev) =>
            prev.map((c) =>
              c.id === activeCard.id
                ? {
                    ...c,
                    reviewCount: c.reviewCount + 1,
                    mastered: true,
                    lastReviewedAt: nowIso,
                    updatedAt: nowIso,
                  }
                : c
            )
          );
          setMistakeDrillState((prev) =>
            prev
              ? {
                  ...prev,
                  lastAttemptStatus: 'correct',
                  lastAttemptFeedback: `正解！走出「${notation}」已掌握此题`,
                  solvedInSession:
                    prev.lastAttemptStatus === 'correct'
                      ? prev.solvedInSession
                      : prev.solvedInSession + 1,
                }
              : null
          );
        }
      }

      // 真实引擎定性：仅当走前的实时分析对该局面仍新鲜时挂起待定性，
      // 等走后局面的 top1 评估到达后用 lossForMove/qualityFromLoss 判定；
      // 引擎未在分析则不留徽标，不做静态子力分假定性。
      {
        const { fen: liveFen, lines: liveLines } = liveAnalysisRef.current;
        const preFen = boardFen(pieces, turn);
        const top =
          liveFen === preFen
            ? liveLines.find((l) => l.multipv === 1) ?? liveLines[0]
            : undefined;
        pendingQualityRef.current = top
          ? {
              fen: boardFen(nextPieces, moving.camp === 'red' ? 'black' : 'red'),
              ply: nextPly,
              mover: moving.camp,
              beforeRedCp: Math.round(top.scoreCp * 100),
              playedUci: moveToUci(from, to),
              bestUci: moveToUci(top.firstMove.from, top.firstMove.to),
            }
          : null;
      }

      playWoodClackSound(!!captured, to.row, to.col, soundEnabled);
      setImpactEffect({
        id: Date.now(),
        row: to.row,
        col: to.col,
        camp: moving.camp,
        isCapture: !!captured,
      });

      setSelectedPieceId(null);
      setLegalTargets([]);
      setHintArrow(null);
      const nextTurn: Camp = moving.camp === 'red' ? 'black' : 'red';
      setPlayActionNotice(null);
      const terminal = publishTone(nextPieces, nextTurn);

      // 检查是否处于「败着重练 (Retry Mistake)」考核中
      if (retryMistakePly !== null && retryTargetMove) {
        if (
          from.row === retryTargetMove.from.row &&
          from.col === retryTargetMove.from.col &&
          to.row === retryTargetMove.to.row &&
          to.col === retryTargetMove.to.col
        ) {
          setRetryFeedback(
            `正解！走出「${notation}」成功化解危机，局势重回均势稳固！`
          );
          setRetryMistakePly(null);
          setRetryTargetMove(null);
        } else {
          setRetryFeedback(
            `您尝试了「${notation}」，但引擎最佳正着为「${retryTargetMove.notation}」，可点击「在此手重练」再试一次。`
          );
        }
      }

      // 在「拆棋复盘」模式下：直接写入多分支嵌套变着树（即使开启讲棋遮罩也允许自由试走）
      let recordsAfterPlayerMove: MoveRecord[];
      if (workspace === 'study') {
        if (terminal && metadata.result === '进行中') {
          setMetadata((prev) => ({
            ...prev,
            result:
              terminal.winner === 'red'
                ? '红胜'
                : terminal.winner === 'black'
                ? '黑胜'
                : '和棋',
          }));
        }
        const appended = appendOrSelectMoveInTree(studyMoveTree, newRecord);
        const tlAfter = getActiveBranchTimeline(appended.tree);
        if (!appended.isExistingChild && !tlAfter.isVariationActive) {
          cancelActiveGameReview();
          setReviewRuntime(null);
          setReviewAccuracy({ red: null, black: null });
        }
        applyStudyMoveTree(appended.tree);
        recordsAfterPlayerMove = tlAfter.timelineMoves;
      } else {
        setPieces(nextPieces);
        setTurn(nextTurn);
        setCurrentPly(nextPly);
        const nextMain = [...mainMoves.slice(0, currentPly), newRecord];
        setMainMoves(nextMain);
        recordsAfterPlayerMove = nextMain;
      }

      // 对弈实战模式下：若玩家走后构成三次重复「单方长将」，直接按违例判负；未违例且未终局再加秒并触发电脑应手
      if (workspace === 'play') {
        const playCfg = getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap);
        if (!terminal) {
          const playStatusAfterPlayer = computeDrawRuleStatus(
            playCfg.createBasePieces(),
            playCfg.baseTurn,
            recordsAfterPlayerMove,
            recordsAfterPlayerMove.length
          );
          if (playStatusAfterPlayer.perpetualCheckCamp) {
            const violator = playStatusAfterPlayer.perpetualCheckCamp;
            const winner: Camp = violator === 'red' ? 'black' : 'red';
            playCheckmateGongSound(soundEnabled);
            setTerminalDismissed(false);
            setManualTerminalOutcome({
              kind: 'perpetual-check',
              winner,
              loser: violator,
              reasonText: `${violator === 'red' ? '红方' : '黑方'}三次重复单方连续长将，按棋规违例判负`,
            });
            return;
          }
          if (activeClockPreset.incrementMs > 0) {
            if (moving.camp === 'red') {
              setClockRedMs((ms) => ms + activeClockPreset.incrementMs);
            } else {
              setClockBlackMs((ms) => ms + activeClockPreset.incrementMs);
            }
          }
          if (playCfg.aiCamp && nextTurn === playCfg.aiCamp) {
            requestEngineReply(nextPieces, nextPly, recordsAfterPlayerMove, playCfg.aiCamp);
          }
        }
        return;
      }
    },
    [
      pieces,
      turn,
      currentPly,
      soundEnabled,
      mistakeDrillState,
      mistakeCards,
      retryMistakePly,
      retryTargetMove,
      workspace,
      metadata.result,
      studyMoveTree,
      applyStudyMoveTree,
      mainMoves,
      handicap,
      getPlaySetupConfig,
      playOpponentMode,
      playHumanCamp,
      requestEngineReply,
      publishTone,
      activeClockPreset.incrementMs,
      cancelActiveGameReview,
    ]
  );

  const handleInsertMultiPVLine = useCallback(
    (line: MultiPVLine) => {
      if (workspace !== 'study') return;
      const { tree: nextTree, insertedCount } = insertPvLineIntoTree(
        studyMoveTree,
        sessionStartPieces,
        sessionStartTurn,
        line.pvMoves,
        line.firstMove,
        line.scoreCp,
        0,
        line.pvSteps
      );
      if (insertedCount > 0) {
        applyStudyMoveTree(nextTree);
        setImportBannerMessage(
          `已将引擎推荐变例「${line.pvMoves.slice(0, insertedCount).join(' ')}」写入当前节点变着树`
        );
      }
    },
    [workspace, studyMoveTree, sessionStartPieces, sessionStartTurn, applyStudyMoveTree]
  );

  const handlePlayMultiPVStep = useCallback(
    (line: MultiPVLine, stepIndex: number) => {
      if (workspace !== 'study') return;
      if (stepIndex <= 0) {
        executeMoveOnBoard(line.firstMove.from, line.firstMove.to);
        return;
      }
      setSelectedPieceId(null);
      setLegalTargets([]);
      setHintArrow(null);
      setHoveredArrow(null);
      setIllegalMoveWarning(null);
      setTerminalDismissed(false);
      setManualTerminalOutcome(null);
      setDismissedDrawClaimKey(null);
      const { tree: nextTree, insertedCount } = insertPvLineIntoTree(
        studyMoveTree,
        sessionStartPieces,
        sessionStartTurn,
        line.pvMoves,
        line.firstMove,
        line.scoreCp,
        stepIndex,
        line.pvSteps
      );
      if (insertedCount > 0) {
        applyStudyMoveTree(nextTree);
        const landedStep = Math.min(stepIndex + 1, insertedCount);
        const landedNotation = line.pvMoves[landedStep - 1] || line.firstMove.notation;
        setImportBannerMessage(
          `已连续推演至推荐变例第 ${landedStep} 手「${landedNotation}」`
        );
      }
    },
    [
      workspace,
      executeMoveOnBoard,
      studyMoveTree,
      sessionStartPieces,
      sessionStartTurn,
      applyStudyMoveTree,
    ]
  );

  // 拖拽落子时保持选中态同步（Board 在拖起时回调）
  const handleEnsureSelectedPiece = useCallback((pieceId: string) => {
    setSelectedPieceId(pieceId);
  }, []);

  // 拖拽走子：合法则落子；伪合法（送将/照面）给出警示；否则仅选中棋子
  const handleDropMove = useCallback(
    (from: Position, to: Position) => {
      if (isBotThinking || workspace === 'setup' || effectiveTerminal) return;
      if (workspace === 'play' && playOpponentMode === 'ai' && turn !== playHumanCamp) {
        return;
      }
      const moving = getPieceAt(pieces, from.row, from.col);
      if (!moving || moving.camp !== turn) return;

      const legal = getSafeLegalMovesForPiece(moving, pieces);
      if (legal.some((m) => m.row === to.row && m.col === to.col)) {
        executeMoveOnBoard(from, to);
        return;
      }

      const pseudoLegal = getLegalMovesForPiece(moving, pieces);
      if (pseudoLegal.some((m) => m.row === to.row && m.col === to.col)) {
        const currentlyInCheck = isCampInCheck(pieces, turn);
        playInvalidWarningSound(soundEnabled);
        setIllegalCheckCamp(turn);
        setIllegalMoveWarning(
          currentlyInCheck
            ? '当前受将 · 此着未能解除将军危机'
            : '此着会造成送将或将帅照面，不可落子'
        );
        return;
      }

      setSelectedPieceId(moving.id);
    },
    [
      isBotThinking,
      workspace,
      effectiveTerminal,
      playOpponentMode,
      turn,
      playHumanCamp,
      pieces,
      executeMoveOnBoard,
      soundEnabled,
    ]
  );

  // 接受判和：三次重复、60 回合无吃子或双方无进攻子力死和（违例警示不可判和）
  const handleAcceptDrawClaim = useCallback(() => {
    if (!drawClaimPrompt || drawClaimPrompt.isViolationAlert) return;
    botSearchGenRef.current += 1;
    setIsBotThinking(false);
    playCheckmateGongSound(soundEnabled);
    setTerminalDismissed(false);
    setSelectedPieceId(null);
    setManualTerminalOutcome({
      kind:
        drawClaimPrompt.kind === 'repetition'
          ? 'draw-repetition'
          : drawClaimPrompt.kind === 'insufficient'
          ? 'draw-insufficient'
          : 'draw-60moves',
      reasonText: drawClaimPrompt.detail,
    });
    if (workspace === 'study' && metadata.result === '进行中') {
      setMetadata((prev) => ({ ...prev, result: '和棋' }));
    }
  }, [drawClaimPrompt, soundEnabled, workspace, metadata.result]);

  const handleStepBackFromViolation = useCallback(() => {
    if (currentPly <= 0) return;
    handleJumpPly(currentPly - 1, !!variationMoves);
  }, [currentPly, handleJumpPly, variationMoves]);

  const handleDismissDrawClaim = useCallback(() => {
    if (!drawClaimPrompt) return;
    setDismissedDrawClaimKey(drawClaimPrompt.claimKey);
  }, [drawClaimPrompt]);

  // 对弈实战：认输（本地双人时当前行棋方认输）
  const handlePlayResign = useCallback(() => {
    if (workspace !== 'play' || effectiveTerminal || isBotThinking) return;
    botSearchGenRef.current += 1;
    setIsBotThinking(false);
    playCheckmateGongSound(soundEnabled);
    setSelectedPieceId(null);
    setTerminalDismissed(false);
    setPlayActionNotice(null);
    const loser: Camp = playOpponentMode === 'local-pvp' ? turn : playHumanCamp;
    const winner: Camp = loser === 'red' ? 'black' : 'red';
    setManualTerminalOutcome({
      kind: 'resign',
      winner,
      loser,
      reasonText:
        playOpponentMode === 'local-pvp'
          ? `${loser === 'red' ? '红方' : '黑方'}主动认输，${winner === 'red' ? '红方' : '黑方'}获胜`
          : `玩家（${loser === 'red' ? '红方' : '黑方'}）主动认输，电脑获胜`,
    });
  }, [
    workspace,
    effectiveTerminal,
    isBotThinking,
    soundEnabled,
    playOpponentMode,
    turn,
    playHumanCamp,
  ]);

  // 人机对弈：向电脑提和（长将违例拒绝；接近限着/重复/死和或局势平稳时受理）
  const handlePlayOfferDraw = useCallback(() => {
    if (workspace !== 'play' || effectiveTerminal || isBotThinking) return;
    if (drawRuleStatus?.perpetualCheckCamp) {
      playInvalidWarningSound(soundEnabled);
      setPlayActionNotice('当前存在单方长将违例循环，不可按和棋提和');
      return;
    }
    const isInsufficient = !!drawRuleStatus?.canClaimInsufficientDraw;
    if (playOpponentMode === 'local-pvp') {
      botSearchGenRef.current += 1;
      setIsBotThinking(false);
      playCheckmateGongSound(soundEnabled);
      setSelectedPieceId(null);
      setTerminalDismissed(false);
      setPlayActionNotice(null);
      setManualTerminalOutcome({
        kind: isInsufficient ? 'draw-insufficient' : 'draw-agreement',
        reasonText: isInsufficient
          ? '双方均无进攻子力，确认按死和结算'
          : '双方面对面协商一致，握手言和',
      });
      return;
    }
    const isNearDrawRule =
      !!drawRuleStatus &&
      (drawRuleStatus.canClaim60MoveDraw ||
        drawRuleStatus.canClaimRepetitionDraw ||
        isInsufficient ||
        drawRuleStatus.noCaptureRounds >= 35 ||
        drawRuleStatus.repetitionCount >= 2);
    if (!isNearDrawRule && mainMoves.length < 6) {
      setPlayActionNotice('开局尚不足 3 回合，电脑暂不受理提和');
      return;
    }
    const aiCamp: Camp = playHumanCamp === 'red' ? 'black' : 'red';
    const liveRedScore =
      currentEngineEval.hasEngineScore && typeof currentEngineEval.scoreCp === 'number'
        ? currentEngineEval.scoreCp
        : 0;
    const aiEvalAdvantage = aiCamp === 'red' ? liveRedScore : -liveRedScore;
    if (!isNearDrawRule && aiEvalAdvantage > 1.2) {
      playInvalidWarningSound(soundEnabled);
      setPlayActionNotice(
        `电脑评估${aiCamp === 'red' ? '红方' : '黑方'}优势较大，婉拒本次提和`
      );
      return;
    }
    botSearchGenRef.current += 1;
    setIsBotThinking(false);
    playCheckmateGongSound(soundEnabled);
    setSelectedPieceId(null);
    setTerminalDismissed(false);
    setPlayActionNotice(null);
    setManualTerminalOutcome({
      kind: isInsufficient ? 'draw-insufficient' : 'draw-agreement',
      reasonText: isInsufficient
        ? '双方均无进攻子力，电脑同意按死和结算'
        : isNearDrawRule
        ? '双方局面胶着，电脑同意协议和棋'
        : '电脑评估局势平稳，双方握手言和',
    });
  }, [
    workspace,
    effectiveTerminal,
    isBotThinking,
    drawRuleStatus,
    playOpponentMode,
    playHumanCamp,
    mainMoves.length,
    currentEngineEval,
    soundEnabled,
  ]);

  const handleChangeClockPreset = useCallback(
    (nextPresetId: ChessClockPresetId) => {
      setClockPresetId(nextPresetId);
      resetClocksForPreset(nextPresetId);
      setPlayActionNotice(null);
      setManualTerminalOutcome((prev) => (prev?.kind === 'timeout' ? null : prev));
    },
    [resetClocksForPreset]
  );

  const handleToggleClockPaused = useCallback(() => {
    setClockPaused((prev) => !prev);
  }, []);

  // 单步批注与画线编辑：更新节点元数据与棋盘手绘箭头/圈注
  const handleUpdateMoveAnnotation = useCallback(
    (
      ply: number,
      isVariation: boolean,
      nag: MoveNag | undefined,
      comment: string,
      nodeId?: string
    ) => {
      const cleanComment = comment.trim();
      if (workspace === 'study') {
        const targetId = nodeId || studyMoveTree.activeNodeId;
        const nextTree = updateNodeMetadataInTree(studyMoveTree, targetId, {
          nag: nag || null,
          comment: cleanComment ? cleanComment : null,
        });
        applyStudyMoveTree(nextTree);
        return;
      }
      const applyUpdate = (list: MoveRecord[]) =>
        list.map((m) =>
          m.ply === ply
            ? {
                ...m,
                nag: nag || undefined,
                comment: cleanComment ? cleanComment : undefined,
              }
            : m
        );
      if (isVariation) {
        setVariationMoves((prev) => (prev ? applyUpdate(prev) : prev));
      } else {
        setMainMoves((prev) => applyUpdate(prev));
      }
    },
    [workspace, studyMoveTree, applyStudyMoveTree]
  );

  const handleUserEditedBoardAnnotations = useCallback(
    (snapshot: BoardAnnotationSnapshot) => {
      setBoardAnnotations(snapshot);
      if (workspace !== 'study' || lectureSpoilerMask) return;
      setStudyMoveTree((prevTree) => {
        const nextTree = updateNodeMetadataInTree(prevTree, prevTree.activeNodeId, {
          annotations:
            snapshot.arrows.length > 0 || snapshot.circles.length > 0 ? snapshot : null,
        });
        if (nextTree !== prevTree) {
          setMainMoves(getMainlineMoves(nextTree));
          const tl = getActiveBranchTimeline(nextTree);
          setVariationMoves(tl.isVariationActive ? tl.timelineMoves : null);
        }
        return nextTree;
      });
    },
    [workspace, lectureSpoilerMask]
  );

  const isClockWorkspaceActive =
    clockPresetId !== 'none' &&
    workspace === 'play' &&
    mainMoves.length > 0;

  // 包干加秒棋钟：100ms 节流递减行棋方时钟（副作用走 ref，不放进 setState updater），超时判负；末 10 秒逐秒提示音
  useEffect(() => {
    if (!isClockWorkspaceActive || clockPaused || effectiveTerminal || activeModal) {
      lastClockTickSecRef.current = null;
      return;
    }
    let lastTick = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const delta = Math.max(0, now - lastTick);
      lastTick = now;

      const handleLowClockSound = (remainingMs: number) => {
        if (remainingMs > 0 && remainingMs <= 10_000) {
          const secNow = Math.ceil(remainingMs / 1000);
          if (
            !lastClockTickSecRef.current ||
            lastClockTickSecRef.current.camp !== turn ||
            lastClockTickSecRef.current.sec !== secNow
          ) {
            lastClockTickSecRef.current = { camp: turn, sec: secNow };
            playClockWarningTickSound(secNow, soundEnabled);
          }
        }
      };

      if (turn === 'red') {
        const prev = clockRedMsRef.current;
        const next = Math.max(0, prev - delta);
        clockRedMsRef.current = next;
        setClockRedMs(next);
        handleLowClockSound(next);
        if (next === 0 && prev > 0) {
          botSearchGenRef.current += 1;
          setIsBotThinking(false);
          playCheckmateGongSound(soundEnabled);
          setTerminalDismissed(false);
          setManualTerminalOutcome({
            kind: 'timeout',
            winner: 'black',
            loser: 'red',
            reasonText: '红方包干加秒用尽，按超时判负',
          });
        }
      } else {
        const prev = clockBlackMsRef.current;
        const next = Math.max(0, prev - delta);
        clockBlackMsRef.current = next;
        setClockBlackMs(next);
        handleLowClockSound(next);
        if (next === 0 && prev > 0) {
          botSearchGenRef.current += 1;
          setIsBotThinking(false);
          playCheckmateGongSound(soundEnabled);
          setTerminalDismissed(false);
          setManualTerminalOutcome({
            kind: 'timeout',
            winner: 'red',
            loser: 'black',
            reasonText: '黑方包干加秒用尽，按超时判负',
          });
        }
      }
    }, 100);
    return () => window.clearInterval(timer);
  }, [
    isClockWorkspaceActive,
    clockPaused,
    effectiveTerminal,
    activeModal,
    turn,
    soundEnabled,
  ]);

  const handleSelectIntersection = (row: number, col: number) => {
    if (isBotThinking) return;

    if (workspace === 'setup') {
      const existing = getPieceAt(pieces, row, col);
      if (existing) {
        if (existing.type === 'general') {
          const alreadySelected =
            setupSelectedTemplate?.type === 'general' &&
            setupSelectedTemplate?.camp === existing.camp;
          setSetupPlacementError(null);
          setIllegalMoveWarning(null);
          setSetupSelectedTemplate(
            alreadySelected ? null : { camp: existing.camp, type: 'general' }
          );
          return;
        }
        setSetupPlacementError(null);
        setIllegalMoveWarning(null);
        setPieces((prev) => prev.filter((p) => p.id !== existing.id));
      } else if (setupSelectedTemplate) {
        const checkPlacement = isSetupPiecePlacementAllowed(
          setupSelectedTemplate.camp,
          setupSelectedTemplate.type,
          row,
          col
        );
        if (!checkPlacement.allowed) {
          playInvalidWarningSound(soundEnabled);
          const msg = checkPlacement.reason || '该交叉点不符合该棋种摆子规范';
          setSetupPlacementError(msg);
          setIllegalMoveWarning(msg);
          return;
        }

        if (setupSelectedTemplate.type === 'general') {
          const existingGeneral = pieces.find(
            (p) => p.camp === setupSelectedTemplate.camp && p.type === 'general'
          );
          playWoodClackSound(false, row, col, soundEnabled);
          setSetupPlacementError(null);
          setIllegalMoveWarning(null);
          if (existingGeneral) {
            setPieces((prev) =>
              prev.map((p) => (p.id === existingGeneral.id ? { ...p, row, col } : p))
            );
          } else {
            const newGeneral: Piece = {
              id: `${setupSelectedTemplate.camp[0]}-general`,
              camp: setupSelectedTemplate.camp,
              type: 'general',
              row,
              col,
            };
            setPieces((prev) => [...prev, newGeneral]);
          }
          return;
        }

        const currentCount = pieces.filter(
          (p) =>
            p.camp === setupSelectedTemplate.camp &&
            p.type === setupSelectedTemplate.type
        ).length;
        const quotaMax = PIECE_QUOTA_BY_TYPE[setupSelectedTemplate.type];
        if (currentCount >= quotaMax) {
          playInvalidWarningSound(soundEnabled);
          setSetupPlacementError('该棋种数量已达上限，请先移除盘面多余棋子');
          return;
        }

        const newPiece: Piece = {
          id: `setup-${setupSelectedTemplate.camp}-${setupSelectedTemplate.type}-${Date.now()}`,
          camp: setupSelectedTemplate.camp,
          type: setupSelectedTemplate.type,
          row,
          col,
        };
        playWoodClackSound(false, row, col, soundEnabled);
        setSetupPlacementError(null);
        setIllegalMoveWarning(null);
        setPieces((prev) => [...prev, newPiece]);
        if (currentCount + 1 >= quotaMax) {
          setSetupSelectedTemplate(null);
        }
      }
      return;
    }

    if (effectiveTerminal) {
      setSelectedPieceId(null);
      return;
    }

    if (workspace === 'play' && playOpponentMode === 'ai' && turn !== playHumanCamp) {
      setSelectedPieceId(null);
      return;
    }

    if (selectedPiece && legalTargets.some((m) => m.row === row && m.col === col)) {
      const from = { row: selectedPiece.row, col: selectedPiece.col };
      const to = { row, col };
      executeMoveOnBoard(from, to);
      return;
    }

    const clickedPiece = getPieceAt(pieces, row, col);
    if (clickedPiece && clickedPiece.camp === turn) {
      setSelectedPieceId(clickedPiece.id === selectedPieceId ? null : clickedPiece.id);
    } else {
      setSelectedPieceId(null);
    }
  };

  // ==================== 6. 锦囊支招 (Hint) 与 自动回放 ====================
  const handleTriggerHint = useCallback(() => {
    if (hintArrow) {
      setHintArrow(null);
      return;
    }
    if (
      workspace === 'setup' ||
      isBotThinking ||
      effectiveTerminal ||
      (workspace === 'study' && (lectureSpoilerMask || Boolean(mistakeDrillState?.active))) ||
      (workspace === 'play' && playOpponentMode === 'ai' && turn !== playHumanCamp)
    ) {
      return;
    }
    if (!hasAnyLegalMoves(pieces, turn)) return;

    void (async () => {
      const live = multiPvData.lines[0]?.firstMove;
      if (live && engineStatus === 'ready' && isAnalyzing) {
        setHintArrow({
          rank: 1,
          from: live.from,
          to: live.to,
          scoreText: `支招 ${live.notation}`,
          notation: live.notation,
        });
        return;
      }
      if (engineStatus !== 'ready') {
        setStatusMessage('引擎未就绪，无法支招');
        return;
      }
      try {
        const best = await engineBestMove({
          fen: boardFen(pieces, turn),
          multipv: 1,
          thinktype: 1,
          thinkdepth: 12,
          movetimeMs: 600,
        });
        const parsed = best ? parseUciMove(best) : null;
        if (!parsed) return;
        const piece = getPieceAt(pieces, parsed.from.row, parsed.from.col);
        const notation = piece
          ? formatChineseMoveNotation(piece, parsed.from, parsed.to)
          : best || '';
        setHintArrow({
          rank: 1,
          from: parsed.from,
          to: parsed.to,
          scoreText: `支招 ${notation}`,
          notation,
        });
      } catch (e) {
        setStatusMessage(String(e).replace(/^Error:\s*/, '') || '支招失败');
      }
    })();
  }, [
    hintArrow,
    workspace,
    pieces,
    turn,
    multiPvData.lines,
    engineStatus,
    isAnalyzing,
    isBotThinking,
    effectiveTerminal,
    lectureSpoilerMask,
    mistakeDrillState?.active,
    playOpponentMode,
    playHumanCamp,
  ]);

  useEffect(() => {
    if (!isReplaying) return;
    const list = variationMoves || mainMoves;
    if (currentPly >= list.length) {
      setIsReplaying(false);
      return;
    }
    const timer = window.setTimeout(() => {
      const next = currentPly + 1;
      const rec = list[next - 1];
      handleJumpPly(next, !!variationMoves);
      if (rec) {
        playWoodClackSound(!!rec.captured, rec.to.row, rec.to.col, soundEnabled);
      }
    }, 850);
    return () => window.clearTimeout(timer);
  }, [isReplaying, currentPly, variationMoves, mainMoves, handleJumpPly, soundEnabled]);

  // 全局快捷键支持 (⌘K 呼出命令面板，←/→/↑/↓ 节点与分支漫游，G 防剧透，X 镜像，Space 走出引擎最佳推荐着)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setActiveModal((prev) => (prev === 'command-palette' ? null : 'command-palette'));
        return;
      }
      if (activeModal === 'command-palette') {
        const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
        const input = e.target as HTMLInputElement | null;
        const query = tag === 'input' ? (input?.value ?? '') : '';
        if (query.trim()) return;
        const key = e.key.toLowerCase();
        const workspaces: WorkspaceMode[] = ['study', 'play', 'setup'];
        if (key >= '1' && key <= '3') {
          e.preventDefault();
          handleSwitchWorkspace(workspaces[Number(key) - 1]);
          setActiveModal(null);
        } else if (key === 'k') {
          e.preventDefault();
          setInitialLibrarySearch('category:endgame');
          setLibraryPositionSearchActive(false);
          setActiveModal('library');
        } else if (key === 'w') {
          e.preventDefault();
          setInitialLibrarySearch('category:mistakes');
          setLibraryPositionSearchActive(false);
          setActiveModal('library');
        } else if (key === 'g') {
          e.preventDefault();
          handleToggleLectureSpoilerMask();
          setActiveModal(null);
        } else if (key === 'x') {
          e.preventDefault();
          handleSwitchWorkspace('study');
          handleMirrorStudyTree();
          setActiveModal(null);
        } else if (key === 'm') {
          e.preventDefault();
          setActiveModal('game-info');
        } else if (key === 'e') {
          e.preventDefault();
          setImportTab('fen-pgn');
          setExportTab('export');
          setActiveModal('fen-pgn');
        } else if (key === 'f') {
          e.preventDefault();
          setImportTab('fen-pgn');
          setExportTab('import');
          setActiveModal('fen-pgn');
        } else if (key === 'i') {
          e.preventDefault();
          setImportTab('image');
          setExportTab('import');
          setActiveModal('fen-pgn');
        } else if (key === 'l') {
          e.preventDefault();
          setActiveModal('connect');
        } else if (key === 'h') {
          e.preventDefault();
          handleTriggerHint();
          setActiveModal(null);
        } else if (key === 't') {
          e.preventDefault();
          setAppTheme((prev) => (prev === 'dark' ? 'light' : prev === 'light' ? 'eyecare' : 'dark'));
        } else if (key === 'y') {
          e.preventDefault();
          setAppTheme('eyecare');
        } else if (key === 'n') {
          e.preventDefault();
          setShowBoardCoordinates((prev) => !prev);
          setActiveModal(null);
        } else if (key === 'c') {
          e.preventDefault();
          if (compareMode) {
            setCompareMode(false);
          } else if (bothEnginesReady) {
            setCompareMode(true);
          } else {
            setStatusMessage('双引擎对照需要主引擎与已启动的第二引擎');
          }
          setActiveModal(null);
        }
        return;
      }
      if (activeModal) return;
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

      if (e.key === 'ArrowLeft') {
        if (
          workspace === 'setup' ||
          isBotThinking ||
          (workspace === 'play' && !effectiveTerminal)
        ) {
          return;
        }
        e.preventDefault();
        handleJumpPly(currentPly - 1, !!variationMoves);
      } else if (e.key === 'ArrowRight') {
        if (
          workspace === 'setup' ||
          isBotThinking ||
          (workspace === 'play' && !effectiveTerminal)
        ) {
          return;
        }
        e.preventDefault();
        handleJumpPly(currentPly + 1, !!variationMoves);
      } else if (e.key === 'Home') {
        if (
          workspace === 'setup' ||
          isBotThinking ||
          (workspace === 'play' && !effectiveTerminal)
        ) {
          return;
        }
        e.preventDefault();
        handleJumpPly(0, !!variationMoves);
      } else if (e.key === 'ArrowUp' && workspace === 'study') {
        if (isBotThinking) return;
        e.preventDefault();
        const nextTree = cycleSiblingVariation(studyMoveTree, 'prev');
        if (nextTree !== studyMoveTree) {
          applyStudyMoveTree(nextTree);
        }
      } else if (e.key === 'ArrowDown' && workspace === 'study') {
        if (isBotThinking) return;
        e.preventDefault();
        const nextTree = cycleSiblingVariation(studyMoveTree, 'next');
        if (nextTree !== studyMoveTree) {
          applyStudyMoveTree(nextTree);
        }
      } else if (e.key === 'End') {
        if (
          workspace === 'setup' ||
          isBotThinking ||
          (workspace === 'play' && !effectiveTerminal) ||
          (workspace === 'study' && (lectureSpoilerMask || Boolean(mistakeDrillState?.active)))
        ) {
          return;
        }
        e.preventDefault();
        handleJumpPly((variationMoves || mainMoves).length, !!variationMoves);
      } else if (!e.metaKey && !e.ctrlKey && e.key.toLowerCase() === 'g' && workspace === 'study') {
        e.preventDefault();
        handleToggleLectureSpoilerMask();
      } else if (!e.metaKey && !e.ctrlKey && e.key.toLowerCase() === 'x' && workspace === 'study') {
        e.preventDefault();
        handleMirrorStudyTree();
      } else if (!e.metaKey && !e.ctrlKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setFlipped((prev) => !prev);
      } else if (!e.metaKey && !e.ctrlKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        setShowBoardCoordinates((prev) => !prev);
      } else if (
        e.key === ' ' &&
        workspace === 'study' &&
        !lectureSpoilerMask &&
        !mistakeDrillState?.active &&
        !isBotThinking &&
        !effectiveTerminal &&
        engineStatus === 'ready' &&
        hasAnyLegalMoves(pieces, turn)
      ) {
        e.preventDefault();
        const best = analysisFresh ? multiPvData.lines[0]?.firstMove : undefined;
        if (best) executeMoveOnBoard(best.from, best.to);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeModal,
    handleJumpPly,
    currentPly,
    workspace,
    studyMoveTree,
    applyStudyMoveTree,
    multiPvData,
    executeMoveOnBoard,
    variationMoves,
    mainMoves,
    lectureSpoilerMask,
    mistakeDrillState?.active,
    handleToggleLectureSpoilerMask,
    handleMirrorStudyTree,
    analysisFresh,
    handleSwitchWorkspace,
    handleTriggerHint,
    compareMode,
    bothEnginesReady,
    isBotThinking,
    effectiveTerminal,
    engineStatus,
    pieces,
    turn,
  ]);

  const canSaveCurrentGame = useMemo(
    () =>
      activeMovesList.length > 0 ||
      (workspace === 'study' &&
        (Object.keys(studyMoveTree.nodes).length > 1 ||
          getActiveNodeAnnotations(studyMoveTree).arrows.length > 0 ||
          getActiveNodeAnnotations(studyMoveTree).circles.length > 0 ||
          piecesToFen(sessionStartPieces, sessionStartTurn) !== INITIAL_FEN)),
    [activeMovesList.length, workspace, studyMoveTree, sessionStartPieces, sessionStartTurn]
  );

  const activeLibraryGame = useMemo(
    () =>
      activeLibraryGameId
        ? libraryGames.find((g) => g.id === activeLibraryGameId) || null
        : null,
    [activeLibraryGameId, libraryGames]
  );

  const isExistingUserSave =
    activeLibraryGame != null && !isBuiltinGameId(activeLibraryGame.id);

  // 保存当前对局至棋谱库（写入 SQLite 及完整变着树/批注/标注，内置库条目则另存新用户局）
  const handleSaveCurrentGame = useCallback(() => {
    if (!canSaveCurrentGame) {
      setStatusMessage('标准开局空谱不能保存');
      return;
    }
    const sourceMoves = workspace === 'study' ? mainMoves : activeMovesList;
    const compactMoves: CompactLibraryMove[] = sourceMoves.map((m) => ({
      from: { ...m.from },
      to: { ...m.to },
      evalScore: m.evalScore,
      quality: m.quality,
      ...(m.nag ? { nag: m.nag } : {}),
      ...(m.comment ? { comment: m.comment } : {}),
      ...(m.annotations ? { annotations: m.annotations } : {}),
    }));
    const redQs = sourceMoves
      .filter((m) => m.piece.camp === 'red' && m.quality)
      .map((m) => m.quality as MoveQuality);
    const blackQs = sourceMoves
      .filter((m) => m.piece.camp === 'black' && m.quality)
      .map((m) => m.quality as MoveQuality);
    const accuracyRed = accuracyFromQualities(redQs) ?? 0;
    const accuracyBlack = accuracyFromQualities(blackQs) ?? 0;
    const todayStr = new Date().toISOString().slice(0, 10);
    const baseFenStr =
      workspace === 'study'
        ? piecesToFen(sessionStartPieces, sessionStartTurn)
        : piecesToFen(pieces, turn);
    const currentFenStr = piecesToFen(pieces, turn);
    const inferredOpening =
      matchedOpeningNode?.openingName ||
      lastMatchedOpeningInfo?.openingName ||
      metadata.opening ||
      '自定义对局';

    const existingUserTarget =
      activeLibraryGame && !isBuiltinGameId(activeLibraryGame.id)
        ? activeLibraryGame
        : null;
    const newEntry: LibraryGameItem = {
      id: existingUserTarget ? existingUserTarget.id : `user-${Date.now()}`,
      redPlayer: metadata.redPlayer,
      blackPlayer: metadata.blackPlayer,
      event: metadata.event || '本地存局 · 拆棋复盘',
      date: todayStr,
      result: metadata.result,
      opening: inferredOpening,
      pliesCount: compactMoves.length,
      accuracyRed,
      accuracyBlack,
      isFavorite: metadata.isFavorite,
      category: 'user',
      baseFen: baseFenStr,
      fen: currentFenStr,
      movesData: compactMoves,
      materialSignature: computeMaterialSignature(pieces),
      updatedAt: new Date().toISOString(),
      syncStatus: 'local-only',
      ...(existingUserTarget?.folderIds ? { folderIds: existingUserTarget.folderIds } : {}),
      ...(existingUserTarget?.tags ? { tags: existingUserTarget.tags } : {}),
      ...(workspace === 'study'
        ? { moveTree: serializeMoveTreeToCompact(studyMoveTree) }
        : {}),
    };

    if (!isTauriRuntime()) {
      if (existingUserTarget) {
        setLocalFallbackUserGames((prev) =>
          prev.map((g) => (g.id === existingUserTarget.id ? newEntry : g))
        );
      } else {
        setActiveLibraryGameId(newEntry.id);
        setLocalFallbackUserGames((prev) => [newEntry, ...prev]);
      }
      setStatusMessage(existingUserTarget ? '已更新棋谱库中的本局' : '已保存到棋谱库');
      return;
    }

    void (async () => {
      try {
        const upserted = await gamesUpsert(
          libraryItemToUpsertPayload(newEntry, sessionStoreId)
        );
        if (upserted) {
          setActiveLibraryGameId(String(upserted.id));
        }
        await refreshLibrary();
        setStatusMessage(sessionStoreId ? '已更新棋谱库中的本局' : '已保存到棋谱库');
      } catch (e) {
        setStatusMessage(String(e).replace(/^Error:\s*/, '') || '保存失败');
      }
    })();
  }, [
    canSaveCurrentGame,
    workspace,
    mainMoves,
    activeMovesList,
    sessionStartPieces,
    sessionStartTurn,
    pieces,
    turn,
    matchedOpeningNode,
    lastMatchedOpeningInfo,
    metadata,
    activeLibraryGame,
    studyMoveTree,
    sessionStoreId,
    refreshLibrary,
  ]);

  const handleToggleCurrentFavorite = useCallback(() => {
    if (!activeLibraryGameId) {
      setStatusMessage('请先保存到棋谱库或打开库中名局再收藏');
      return;
    }
    const nextFav = !metadata.isFavorite;
    if (isBuiltinGameId(activeLibraryGameId)) {
      const overrides = readBuiltinLibraryOverrides();
      overrides[activeLibraryGameId] = {
        ...(overrides[activeLibraryGameId] || {}),
        isFavorite: nextFav,
      };
      writeBuiltinLibraryOverrides(overrides);
      setBuiltinRev((r) => r + 1);
      setMetadata((prev) => ({ ...prev, isFavorite: nextFav }));
      setStatusMessage(nextFav ? '已收藏' : '已取消收藏');
      return;
    }
    if (!isTauriRuntime()) {
      setLocalFallbackUserGames((prev) =>
        prev.map((g) => (g.id === activeLibraryGameId ? { ...g, isFavorite: nextFav } : g))
      );
      setMetadata((prev) => ({ ...prev, isFavorite: nextFav }));
      return;
    }
    if (sessionStoreId == null) {
      setStatusMessage('请先保存到棋谱库再收藏');
      return;
    }
    void (async () => {
      try {
        await gamesSetPinned(sessionStoreId, nextFav);
        setMetadata((prev) => ({ ...prev, isFavorite: nextFav }));
        await refreshLibrary();
        setStatusMessage(nextFav ? '已收藏' : '已取消收藏');
      } catch (e) {
        setStatusMessage(String(e).replace(/^Error:\s*/, '') || '收藏失败');
      }
    })();
  }, [activeLibraryGameId, metadata.isFavorite, sessionStoreId, refreshLibrary]);

  const applyConnectEvent = useCallback(
    async (ev: PendingConnectMove): Promise<boolean> => {
      if (ev.fen) {
        const parsed = parseFenToPieces(ev.fen);
        if (parsed) {
          const freshTree = buildMoveTreeFromLinearMoves([], undefined, 0);
          rememberSessionStart(parsed.pieces, parsed.turn);
          setStudyResetNonce((n) => n + 1);
          applyStudyMoveTree(freshTree, parsed.pieces, parsed.turn);
          setSelectedPieceId(null);
          return true;
        }
      }
      if (ev.uci) {
        const parsed = parseUciMove(ev.uci);
        if (!parsed) return false;
        const fen = boardFen(pieces, turn);
        const next = await applyMoveFen(fen, moveToUci(parsed.from, parsed.to));
        if (!next) return false;
        executeMoveOnBoard(parsed.from, parsed.to);
        return true;
      }
      return false;
    },
    [executeMoveOnBoard, pieces, turn, rememberSessionStart, applyStudyMoveTree]
  );

  // 连线：轮询外部平台事件
  useEffect(() => {
    if (!connectState.connected || !isTauriRuntime()) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const events = await connectPoll();
        if (cancelled || !events?.length) return;
        for (const ev of events) {
          const pending: PendingConnectMove = {
            uci: ev.uci ?? undefined,
            fen: ev.fen ?? undefined,
            message: ev.message ?? undefined,
          };
          if (ev.kind === 'move' || ev.uci || ev.fen) {
            if (connectState.autoAnalyze) {
              const applied = await applyConnectEvent(pending);
              if (!applied) pendingConnectRef.current.push(pending);
            } else {
              pendingConnectRef.current.push(pending);
            }
          }
          if (ev.message) setStatusMessage(ev.message);
        }
      } catch {
        /* ignore transient poll errors */
      }
    };
    const id = window.setInterval(() => {
      void tick();
    }, 500);
    void tick();
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [connectState.connected, connectState.autoAnalyze, applyConnectEvent]);

  const handleSyncNextExternalMove = useCallback(() => {
    const queued = pendingConnectRef.current.shift();
    if (!queued) {
      setStatusMessage('暂无新着可同步');
      return;
    }
    void (async () => {
      const ok = await applyConnectEvent(queued);
      setStatusMessage(ok ? '已同步外部下一手' : '同步事件无法应用到当前局面');
      if (!ok) pendingConnectRef.current.unshift(queued);
    })();
  }, [applyConnectEvent]);

  const handleDisconnectExternal = useCallback(() => {
    void (async () => {
      try {
        await connectStop();
      } catch {
        /* ignore */
      }
      pendingConnectRef.current = [];
      setConnectState((prev) => ({ ...prev, connected: false }));
      setStatusMessage('已断开连线');
    })();
  }, []);

  const handleUndoMove = useCallback(() => {
    if (isBotThinking) return;
    setIsReplaying(false);
    if (workspace === 'play') {
      if (manualTerminalOutcome?.kind === 'timeout') return;
      const playCfg = getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap);
      const minPlayPly =
        playCfg.aiCamp && playCfg.baseTurn === playCfg.aiCamp ? 1 : 0;
      if (currentPly <= minPlayPly) return;
      let drop = 1;
      if (playOpponentMode === 'local-pvp') {
        drop = 1;
      } else if (turn === playHumanCamp) {
        drop = currentPly - minPlayPly >= 2 ? 2 : 1;
      }
      const target = Math.max(minPlayPly, currentPly - drop);
      botSearchGenRef.current += 1;
      setIsBotThinking(false);
      setSelectedPieceId(null);
      setHintArrow(null);
      setTerminalDismissed(false);
      setManualTerminalOutcome(null);
      setDismissedDrawClaimKey(null);
      setPlayActionNotice(null);

      const nextMain = mainMoves.slice(0, target);
      setMainMoves(nextMain);
      setCurrentPly(target);
      if (target <= 0) {
        setPieces(playCfg.createBasePieces());
        setTurn(playCfg.baseTurn);
      } else {
        const rec = nextMain[target - 1];
        if (rec) {
          setPieces(rec.piecesSnapshot.map((p) => ({ ...p })));
          setTurn(rec.piece.camp === 'red' ? 'black' : 'red');
        }
      }
      return;
    }
    handleJumpPly(Math.max(0, currentPly - 1), !!variationMoves);
  }, [
    currentPly,
    isBotThinking,
    workspace,
    turn,
    manualTerminalOutcome,
    playOpponentMode,
    playHumanCamp,
    handicap,
    getPlaySetupConfig,
    variationMoves,
    mainMoves,
    handleJumpPly,
  ]);

  // Prefer host ICCS PGN for linear sessions, or full tree PGN when variations exist
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const startFen = startFenFromSession(
        activeMovesList,
        sessionStartPieces,
        sessionStartTurn
      );
      if (workspace === 'study' && countTreeVariations(studyMoveTree) > 0) {
        if (!cancelled) {
          setExportedPgn(
            formatMoveTreeToPgn(metadata, studyMoveTree, startFen, true, true)
          );
        }
        return;
      }
      const ucis = movesToUciList(activeMovesList);
      if (isTauriRuntime() && (ucis.length > 0 || activeMovesList.length === 0)) {
        const text = await exportPgn(
          ucis,
          resultToPgnToken(metadata.result),
          {
            Event: metadata.event,
            Date: metadata.date,
            Red: metadata.redPlayer,
            Black: metadata.blackPlayer,
            Opening: metadata.opening,
            FEN: startFen,
          },
          activeMovesList.map((m) =>
            typeof m.evalScore === 'number' && Number.isFinite(m.evalScore)
              ? Math.round(m.evalScore * 100)
              : null
          )
        );
        if (!cancelled && text) {
          setExportedPgn(text);
          return;
        }
      }
      if (!cancelled) {
        setExportedPgn(
          formatGameToPgn(metadata, activeMovesList, startFen)
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    workspace,
    studyMoveTree,
    activeMovesList,
    metadata,
    pieces,
    turn,
    sessionStartPieces,
    sessionStartTurn,
  ]);

  const handleCancelGameReview = useCallback(() => {
    cancelActiveGameReview();
    setReviewRuntime((prev) =>
      prev
        ? { ...prev, status: 'cancelled' }
        : {
            status: 'cancelled',
            gen: reviewGenRef.current,
            profile: gameReviewProfile,
            donePlies: 0,
            totalPlies: 0,
            evals: [],
            annotations: [],
            report: null,
          }
    );
    setStatusMessage('已取消棋谱分析');
  }, [cancelActiveGameReview, gameReviewProfile]);

  const handleStartGameReview = useCallback(() => {
    if (mainMoves.length < 1) {
      setStatusMessage('至少需要一着棋才能复盘');
      setReviewRuntime(null);
      setReviewAccuracy({ red: null, black: null });
      return;
    }
    if (engineStatus !== 'ready') {
      setStatusMessage('引擎未就绪，无法复盘（不会使用假数据）');
      setReviewRuntime({
        status: 'idle',
        gen: reviewGenRef.current,
        profile: gameReviewProfile,
        donePlies: 0,
        totalPlies: mainMoves.length + 1,
        evals: [],
        annotations: [],
        report: null,
      });
      setReviewAccuracy({ red: null, black: null });
      return;
    }

    const gen = ++reviewGenRef.current;
    reviewCancelRef.current = false;
    setIsAnalyzing(false);
    void stopLiveAnalysis();
    setVariationMoves(null);
    setBranchOriginPly(null);

    const profile = gameReviewProfile;
    const startFen = startFenFromSession(
      mainMoves,
      sessionStartPieces,
      sessionStartTurn
    );
    const uciMoves = mainMoves.map((m) => moveToUci(m.from, m.to));

    setReviewRuntime({
      status: 'running',
      gen,
      profile,
      donePlies: 0,
      totalPlies: uciMoves.length + 1,
      evals: [],
      annotations: [],
      report: null,
    });
    setReviewAccuracy({ red: null, black: null });
    setStatusMessage('正在进行整局棋谱分析…');

    void (async () => {
      // A previous cancel may still be draining the UCI host; let it finish so
      // the first scoring call is not stopped by that pending cancellation.
      await cancelEngineQuietly();
      if (gen !== reviewGenRef.current) return;
      const fens: string[] = [startFen];
      let fen = startFen;
      for (const uci of uciMoves) {
        const next = await applyMoveFen(fen, uci);
        if (!next) {
          if (gen === reviewGenRef.current) {
            setStatusMessage(`复盘中断：第 ${fens.length} 手无法按宿主棋规重放`);
            setReviewRuntime((prev) =>
              prev && prev.gen === gen ? { ...prev, status: 'cancelled' } : prev
            );
          }
          return;
        }
        fens.push(next);
        fen = next;
      }

      const reviewStartedAt = Date.now();
      const result = await runGameReview({
        startFen,
        moves: uciMoves,
        fens,
        profile,
        gen,
        isCancelled: () => reviewCancelRef.current || gen !== reviewGenRef.current,
        scorePosition: (posFen) => scoreWithEngine(posFen, profile),
        onProgress: (partial) => {
          if (gen !== reviewGenRef.current) return;
          const elapsed = Date.now() - reviewStartedAt;
          const etaMs =
            partial.donePlies > 0
              ? Math.max(
                  0,
                  Math.round(
                    (elapsed / partial.donePlies) *
                      Math.max(0, partial.totalPlies - partial.donePlies),
                  ),
                )
              : null;
          setReviewRuntime((prev) =>
            prev && prev.gen === gen
              ? {
                  ...prev,
                  status: 'running',
                  donePlies: partial.donePlies,
                  totalPlies: partial.totalPlies,
                  etaMs,
                  evals: partial.evals,
                }
              : prev
          );
        },
      });

      if (gen !== reviewGenRef.current) return;
      setReviewRuntime(result);

      if (result.status !== 'done' || !result.report) {
        if (result.status === 'cancelled') {
          setStatusMessage('已取消棋谱分析');
        }
        return;
      }

      const redQ: MoveQuality[] = [];
      const blackQ: MoveQuality[] = [];
      for (const ann of result.annotations) {
        const mv = mainMoves[ann.ply - 1];
        if (!mv || !ann.quality) continue;
        if (mv.piece.camp === 'red') redQ.push(ann.quality);
        else blackQ.push(ann.quality);
      }
      setReviewAccuracy({
        red: accuracyFromQualities(redQ),
        black: accuracyFromQualities(blackQ),
      });

      const reviewed = mainMoves.map((mv) => {
        const ann = result.annotations.find((a) => a.ply === mv.ply);
        if (!ann) return mv;
        const bestParsed = parseUciMove(ann.bestmove);
        let bestAlternative = mv.bestAlternative;
        let bestFrom = mv.bestFrom;
        let bestTo = mv.bestTo;
        if (bestParsed) {
          bestFrom = bestParsed.from;
          bestTo = bestParsed.to;
          const beforePieces =
            ann.ply <= 1
              ? parseFenToPieces(startFen)?.pieces ?? sessionStartPieces
              : mainMoves[ann.ply - 2]?.piecesSnapshot ?? mv.piecesSnapshot;
          const bestPiece = getPieceAt(
            beforePieces,
            bestParsed.from.row,
            bestParsed.from.col
          );
          bestAlternative = bestPiece
            ? formatChineseMoveNotation(bestPiece, bestParsed.from, bestParsed.to)
            : ann.bestmove;
        }
        const evalAfter = result.evals[ann.ply]?.redCp;
        return {
          ...mv,
          quality: ann.quality,
          evalScore:
            typeof evalAfter === 'number'
              ? Number((evalAfter / 100).toFixed(2))
              : mv.evalScore,
          bestAlternative,
          bestFrom,
          bestTo,
          comment:
            ann.quality === '缓' || ann.quality === '败'
              ? `损失约 ${ann.lossCp}cp；引擎正着 ${bestAlternative || ann.bestmove}`
              : mv.comment,
        };
      });
      setMainMoves(reviewed);
      setStudyMoveTree((prevTree) =>
        applyBatchReviewToTreeMainline(prevTree, reviewed)
      );
      setStatusMessage('整局棋谱分析完成');
    })();
  }, [
    mainMoves,
    engineStatus,
    gameReviewProfile,
    sessionStartPieces,
    sessionStartTurn,
  ]);

  /** Navigate to study + 复盘报告 and start whole-game review (batch). */
  const openGameReviewAndStart = useCallback(() => {
    setIsAnalyzing(false);
    void stopLiveAnalysis();
    // Drop stale done/cancelled runtime so「分析本局」/「棋谱分析」always
    // re-score the current mainline (tab-entry effect skips when annotations exist).
    setReviewRuntime(null);
    setReviewAccuracy({ red: null, black: null });
    setWorkspace('study');
    setRightTab('review');
    setTerminalOutcome(null);
    setManualTerminalOutcome(null);
    setTerminalDismissed(false);
    // Explicit start — do not rely on the tab-entry effect alone.
    handleStartGameReview();
  }, [handleStartGameReview]);

  /** Exit play (keep mainline) → 棋谱分析. */
  const handleAnalyzeThisGame = useCallback(() => {
    if (mainMoves.length < 1) {
      setStatusMessage('至少需要一着棋才能分析本局');
      return;
    }
    botSearchGenRef.current += 1;
    setIsBotThinking(false);
    pendingEngineReplyRef.current = false;
    setIsAnalyzing(false);
    void stopLiveAnalysis();
    setStatusMessage('已退出人机，开始棋谱分析');
    openGameReviewAndStart();
  }, [mainMoves.length, openGameReviewAndStart]);

  // Entering the review tab kicks off analysis when engine is ready (no fake %).
  // Explicit「棋谱分析」/「分析本局」call handleStartGameReview themselves after clearing stale state.
  useEffect(() => {
    if (rightTab !== 'review') return;
    if (workspace !== 'study') return;
    if (reviewRuntime?.status === 'running') return;
    if (reviewRuntime?.status === 'done' && reviewRuntime.annotations.length > 0) return;
    handleStartGameReview();
  }, [rightTab, workspace]); // eslint-disable-line react-hooks/exhaustive-deps -- intentional tab-entry trigger

  const handleDemoBestAlternative = useCallback(
    (mistakeMove: MoveRecord) => {
      if (!mistakeMove.bestFrom || !mistakeMove.bestTo) return;
      const bestFrom = mistakeMove.bestFrom;
      const bestTo = mistakeMove.bestTo;
      const originPly = Math.max(0, mistakeMove.ply - 1);
      const prevRec = originPly > 0 ? mainMoves[originPly - 1] : null;
      const baseSnap = prevRec ? prevRec.piecesSnapshot : sessionStartPieces;
      const moving = getPieceAt(baseSnap, bestFrom.row, bestFrom.col);
      if (!moving) return;
      const legal = getSafeLegalMovesForPiece(moving, baseSnap);
      if (!legal.some((m) => m.row === bestTo.row && m.col === bestTo.col)) return;

      const captured = getPieceAt(baseSnap, bestTo.row, bestTo.col);
      const notation = formatChineseMoveNotation(moving, bestFrom, bestTo);
      const nextPieces = baseSnap
        .filter((p) => !(p.row === bestTo.row && p.col === bestTo.col))
        .map((p) => (p.id === moving.id ? { ...p, row: bestTo.row, col: bestTo.col } : p));
      const demoRecord: MoveRecord = {
        ply: originPly + 1,
        piece: { ...moving },
        from: { ...bestFrom },
        to: { ...bestTo },
        captured: captured ? { ...captured } : undefined,
        notation,
        quality: '优',
        piecesSnapshot: nextPieces.map((p) => ({ ...p })),
      };

      botSearchGenRef.current += 1;
      setIsBotThinking(false);
      pendingEngineReplyRef.current = false;
      playWoodClackSound(!!captured, bestTo.row, bestTo.col, soundEnabled);
      setImpactEffect({
        id: Date.now(),
        row: bestTo.row,
        col: bestTo.col,
        camp: moving.camp,
        isCapture: !!captured,
      });
      setSelectedPieceId(null);
      setLegalTargets([]);
      setHintArrow(null);
      setRetryMistakePly(null);
      setRetryTargetMove(null);
      setRetryFeedback(
        `已在棋盘演示第 ${mistakeMove.ply} 手推荐正着「${notation}」（已建立推演支线，可点击「升为主线」或「回主谱」）`
      );
      const treeAtOrigin = selectPlyInTree(studyMoveTree, originPly, true);
      const appended = appendOrSelectMoveInTree(treeAtOrigin, demoRecord);
      applyStudyMoveTree(appended.tree);
    },
    [mainMoves, sessionStartPieces, studyMoveTree, applyStudyMoveTree, soundEnabled]
  );

  const handleLoadSample = useCallback(() => {
    cancelActiveGameReview();
    setMistakeDrillState(null);
    setLectureSpoilerMask(false);
    const sample = getSampleSession();
    const sampleTree = selectPlyInTree(
      buildSampleStudyMoveTree(sample.moves),
      Math.min(12, sample.moves.length),
      true
    );
    rememberSessionStart(sample.initialPieces, 'red');
    setStudyResetNonce((n) => n + 1);
    applyStudyMoveTree(sampleTree, sample.initialPieces, 'red');
    setActiveLibraryGameId(null);
    setMetadata(SAMPLE_MASTER_METADATA);
    setReviewRuntime(null);
    setReviewAccuracy({ red: null, black: null });
    setIsAnalyzing(false);
    setWorkspace('study');
    setRightTab('moves');
    setManualTerminalOutcome(null);
    setDismissedDrawClaimKey(null);
    setStatusMessage('已载入示例对局，尚未开始分析');
  }, [rememberSessionStart, cancelActiveGameReview, getSampleSession, applyStudyMoveTree]);

  const commitStudySession = useCallback(
    (snap: StudySnapshot, message: string) => {
      cancelActiveGameReview();
      applyStudySnapshot(snap);
      studySnapRef.current = snap;
      saveStudySnapshot(snap);
      setWorkspace('study');
      setRightTab('moves');
      setTerminalOutcome(null);
      setManualTerminalOutcome(null);
      setTerminalDismissed(false);
      setIsAnalyzing(false);
      setReviewRuntime(null);
      setReviewAccuracy({ red: null, black: null });
      setStatusMessage(message);
    },
    [applyStudySnapshot, cancelActiveGameReview]
  );

  const handleApplyOpeningPreset = useCallback(
    (preset: OpeningPresetLine) => {
      const base = createInitialPieces('even');
      const replayed = replayCompactMoves(
        base,
        preset.moves.map((m) => ({ from: m.from, to: m.to })),
        'red'
      );
      const nextTree = buildMoveTreeFromLinearMoves(
        replayed.moves,
        undefined,
        replayed.moves.length
      );
      setMistakeDrillState(null);
      setLectureSpoilerMask(false);
      commitStudySession(
        {
          pieces: replayed.finalPieces,
          basePieces: base,
          baseTurn: 'red',
          turn: replayed.finalTurn,
          mainMoves: replayed.moves,
          variationMoves: null,
          branchOriginPly: null,
          ply: replayed.moves.length,
          metadata: {
            ...DEFAULT_STUDY_METADATA,
            redPlayer: '红方（定式研习）',
            blackPlayer: '黑方（定式应对）',
            event: `开局定式 · ${preset.category}`,
            opening: preset.title,
            result: '进行中',
            isFavorite: false,
          },
          activeLibraryGameId: null,
          flipped: false,
          moveTree: serializeMoveTreeToCompact(nextTree),
        },
        `已载入定式「${preset.title}」`
      );
      setRightTab('opening');
    },
    [commitStudySession]
  );

  // ==================== 错题归档与盲测抽考 ====================
  const getMoveBeforeState = useCallback(
    (mistakeMove: MoveRecord) => {
      const originPly = Math.max(0, mistakeMove.ply - 1);
      const prevRec = originPly > 0 ? mainMoves[originPly - 1] : null;
      const baseSnap = prevRec ? prevRec.piecesSnapshot : sessionStartPieces;
      const turnBefore: Camp =
        mistakeMove.piece.camp || (originPly % 2 === 0 ? sessionStartTurn : 'black');
      const fenBeforeMove = piecesToFen(baseSnap, turnBefore);
      const plyEvalBeforeRed = reviewRuntime?.evals?.[originPly]?.redCp;
      const prevEvalScore =
        typeof prevRec?.evalScore === 'number'
          ? prevRec.evalScore
          : typeof plyEvalBeforeRed === 'number'
          ? Number((plyEvalBeforeRed / 100).toFixed(2))
          : 0;
      return { fenBeforeMove, prevEvalScore };
    },
    [mainMoves, sessionStartPieces, sessionStartTurn, reviewRuntime]
  );

  const savedMistakeKeySet = useMemo(() => {
    const keys = new Set<string>();
    for (const c of mistakeCards) {
      keys.add(
        computeMistakeDedupKey(
          c.fen,
          c.wrongMove.from,
          c.wrongMove.to,
          c.bestMove.from,
          c.bestMove.to
        )
      );
    }
    return keys;
  }, [mistakeCards]);

  const isMistakeMoveSaved = useCallback(
    (mistakeMove: MoveRecord): boolean => {
      if (!mistakeMove.bestFrom || !mistakeMove.bestTo) return false;
      const { fenBeforeMove } = getMoveBeforeState(mistakeMove);
      return savedMistakeKeySet.has(
        computeMistakeDedupKey(
          fenBeforeMove,
          mistakeMove.from,
          mistakeMove.to,
          mistakeMove.bestFrom,
          mistakeMove.bestTo
        )
      );
    },
    [getMoveBeforeState, savedMistakeKeySet]
  );

  const handleAddMistakeCardFromReview = useCallback(
    (mistakeMove: MoveRecord) => {
      if (!mistakeMove.bestFrom || !mistakeMove.bestTo || !mistakeMove.bestAlternative) return;
      const { fenBeforeMove, prevEvalScore } = getMoveBeforeState(mistakeMove);
      const dedupKey = computeMistakeDedupKey(
        fenBeforeMove,
        mistakeMove.from,
        mistakeMove.to,
        mistakeMove.bestFrom,
        mistakeMove.bestTo
      );
      if (savedMistakeKeySet.has(dedupKey)) return;

      const card = createMistakeCardFromMove({
        move: mistakeMove,
        prevEvalScore,
        fenBeforeMove,
        sourceGameId: activeLibraryGameId,
        sourceLabel: `${metadata.redPlayer} vs ${metadata.blackPlayer} · 第${mistakeMove.ply}手`,
        openingTag:
          matchedOpeningNode?.openingName ||
          lastMatchedOpeningInfo?.openingName ||
          metadata.opening ||
          '中局战术',
      });
      if (!card) return;
      setMistakeCards((prev) => [card, ...prev]);
      setImportBannerMessage(
        `已将第 ${mistakeMove.ply} 手「${mistakeMove.notation}」收入错题局面库`
      );
    },
    [
      getMoveBeforeState,
      savedMistakeKeySet,
      activeLibraryGameId,
      metadata.redPlayer,
      metadata.blackPlayer,
      metadata.opening,
      matchedOpeningNode,
      lastMatchedOpeningInfo,
    ]
  );

  const handleAddAllMistakesFromReview = useCallback(
    (mistakes: MoveRecord[]) => {
      const localKeys = new Set(savedMistakeKeySet);
      const newCards: MistakeCardItem[] = [];
      const openingTag =
        matchedOpeningNode?.openingName ||
        lastMatchedOpeningInfo?.openingName ||
        metadata.opening ||
        '中局战术';

      for (const m of mistakes) {
        if (!m.bestFrom || !m.bestTo || !m.bestAlternative) continue;
        const { fenBeforeMove, prevEvalScore } = getMoveBeforeState(m);
        const key = computeMistakeDedupKey(
          fenBeforeMove,
          m.from,
          m.to,
          m.bestFrom,
          m.bestTo
        );
        if (localKeys.has(key)) continue;
        const card = createMistakeCardFromMove({
          move: m,
          prevEvalScore,
          fenBeforeMove,
          sourceGameId: activeLibraryGameId,
          sourceLabel: `${metadata.redPlayer} vs ${metadata.blackPlayer} · 第${m.ply}手`,
          openingTag,
        });
        if (card) {
          localKeys.add(key);
          newCards.push(card);
        }
      }

      if (newCards.length > 0) {
        setMistakeCards((prev) => [...newCards, ...prev]);
        setImportBannerMessage(`已批量收入 ${newCards.length} 道错题至错题局面库`);
      }
    },
    [
      savedMistakeKeySet,
      matchedOpeningNode,
      lastMatchedOpeningInfo,
      metadata.opening,
      metadata.redPlayer,
      metadata.blackPlayer,
      getMoveBeforeState,
      activeLibraryGameId,
    ]
  );

  const handleDeleteMistakeCard = useCallback((cardId: string) => {
    setMistakeCards((prev) => prev.filter((c) => c.id !== cardId));
    setMistakeDrillState((prev) => {
      if (!prev) return prev;
      const nextQueue = prev.queueIds.filter((id) => id !== cardId);
      if (nextQueue.length === 0) return null;
      return {
        ...prev,
        queueIds: nextQueue,
        currentIndex: Math.min(prev.currentIndex, nextQueue.length - 1),
      };
    });
  }, []);

  const loadMistakeCardToStudy = useCallback(
    (card: MistakeCardItem) => {
      const parsed = parseFenToPieces(card.fen);
      if (!parsed) return;
      const freshTree = buildMoveTreeFromLinearMoves([], undefined, 0);
      commitStudySession(
        {
          pieces: parsed.pieces,
          basePieces: parsed.pieces,
          baseTurn: parsed.turn,
          turn: parsed.turn,
          mainMoves: [],
          variationMoves: null,
          branchOriginPly: null,
          ply: 0,
          metadata: {
            ...DEFAULT_STUDY_METADATA,
            redPlayer: parsed.turn === 'red' ? '红方执子答题' : '红方',
            blackPlayer: parsed.turn === 'black' ? '黑方执子答题' : '黑方',
            event: '错题盲测抽考',
            opening: card.openingTag,
            result: '进行中',
            isFavorite: false,
          },
          activeLibraryGameId: null,
          flipped: parsed.turn === 'black',
          moveTree: serializeMoveTreeToCompact(freshTree),
        },
        `错题抽考：${card.openingTag}`
      );
    },
    [commitStudySession]
  );

  const handleStartMistakeDrill = useCallback(
    (cardIds?: string[]) => {
      const queue =
        cardIds && cardIds.length > 0
          ? cardIds.filter((id) => mistakeCards.some((c) => c.id === id))
          : mistakeCards.filter((c) => !c.mastered).map((c) => c.id);
      const effectiveQueue = queue.length > 0 ? queue : mistakeCards.map((c) => c.id);
      if (effectiveQueue.length === 0) return;
      const firstCard = mistakeCards.find((c) => c.id === effectiveQueue[0]);
      if (!firstCard) return;

      loadMistakeCardToStudy(firstCard);
      setMistakeDrillState({
        active: true,
        queueIds: effectiveQueue,
        currentIndex: 0,
        hintRevealed: false,
        lastAttemptStatus: 'idle',
        lastAttemptFeedback: null,
        solvedInSession: 0,
      });
    },
    [mistakeCards, loadMistakeCardToStudy]
  );

  const handleAdvanceMistakeDrill = useCallback(() => {
    if (!mistakeDrillState) return;
    const nextIdx = mistakeDrillState.currentIndex + 1;
    if (nextIdx >= mistakeDrillState.queueIds.length) {
      const solved = mistakeDrillState.solvedInSession;
      const total = mistakeDrillState.queueIds.length;
      setMistakeDrillState(null);
      setHintArrow(null);
      setFlipped(false);
      setImportBannerMessage(`本轮错题盲测抽考完成！共攻克 ${solved}/${total} 题`);
      return;
    }
    const nextCard = mistakeCards.find(
      (c) => c.id === mistakeDrillState.queueIds[nextIdx]
    );
    if (!nextCard) {
      setMistakeDrillState(null);
      return;
    }
    loadMistakeCardToStudy(nextCard);
    setMistakeDrillState((prev) =>
      prev
        ? {
            ...prev,
            currentIndex: nextIdx,
            hintRevealed: false,
            lastAttemptStatus: 'idle',
            lastAttemptFeedback: null,
          }
        : null
    );
  }, [mistakeDrillState, mistakeCards, loadMistakeCardToStudy]);

  const handleRevealMistakeDrillHint = useCallback(() => {
    if (!mistakeDrillState) return;
    const activeCard = mistakeCards.find(
      (c) => c.id === mistakeDrillState.queueIds[mistakeDrillState.currentIndex]
    );
    if (!activeCard) return;
    setHintArrow({
      rank: 1,
      from: activeCard.bestMove.from,
      to: activeCard.bestMove.to,
      scoreText: '正着提示',
      notation: activeCard.bestMove.notation,
    });
    setMistakeDrillState((prev) =>
      prev
        ? {
            ...prev,
            hintRevealed: true,
            lastAttemptFeedback: `正着提示：尝试「${activeCard.bestMove.notation}」`,
          }
        : null
    );
  }, [mistakeDrillState, mistakeCards]);

  const handleExitMistakeDrill = useCallback(() => {
    setMistakeDrillState(null);
    setHintArrow(null);
    setFlipped(false);
  }, []);

  // 全局文件拖拽导入事件
  const handleRootFileDragEnter = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsRootFileDragging(true);
  }, []);

  const handleRootFileDragOver = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  }, []);

  const handleRootFileDragLeave = useCallback((e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsRootFileDragging(false);
    }
  }, []);

  const handleRootFileDrop = useCallback(
    async (e: React.DragEvent<HTMLDivElement>) => {
      if (!e.dataTransfer?.files?.length) return;
      e.preventDefault();
      dragDepthRef.current = 0;
      setIsRootFileDragging(false);
      const { parseImportedGameFile } = await import('./utils/fileImportExport');
      const file = e.dataTransfer.files[0];
      const outcome = await parseImportedGameFile(file);
      if (outcome.kind === 'session') {
        handleApplyParsedImportSession(outcome.session);
      } else if (outcome.kind === 'library-backup') {
        setPendingDroppedBackup({
          fileName: outcome.fileName,
          games: outcome.games,
        });
      } else {
        setImportBannerMessage(outcome.error);
      }
    },
    [handleApplyParsedImportSession]
  );

  const handleSelectSetupTemplate = useCallback(
    (template: { camp: Camp; type: PieceType } | null) => {
      setSetupSelectedTemplate(template);
      setSetupPlacementError(null);
    },
    []
  );
  const handleChangeSetupTurn = useCallback((nextCamp: Camp) => {
    setSetupTurn(nextCamp);
    setSetupPlacementError(null);
    setIllegalMoveWarning(null);
  }, []);
  const handleClearSetupToKings = useCallback(() => {
    setSetupPlacementError(null);
    setIllegalMoveWarning(null);
    setPieces(createKingsOnlyPieces());
  }, []);
  const handleResetSetupInitial = useCallback(() => {
    setSetupPlacementError(null);
    setIllegalMoveWarning(null);
    setPieces(createInitialPieces());
    setSetupTurn('red');
  }, []);
  const handleMirrorSetup = useCallback(() => {
    setSetupPlacementError(null);
    setIllegalMoveWarning(null);
    setPieces((prev) => prev.map((p) => ({ ...p, col: 8 - p.col })));
    playWoodClackSound(false, 4, 4, soundEnabled);
  }, [soundEnabled]);
  const handleApplySetupFen = useCallback((fenText: string): boolean => {
    const parsed = parseFenToPieces(fenText);
    if (!parsed) return false;
    setSetupPlacementError(null);
    setIllegalMoveWarning(null);
    setSetupSelectedTemplate(null);
    setPieces(parsed.pieces);
    setSetupTurn(parsed.turn);
    return true;
  }, []);
  const handleFinishSetup = useCallback(() => {
    if (!setupValidation.isValid) {
      playInvalidWarningSound(soundEnabled);
      setSetupPlacementError(setupValidation.reason || '当前局面存在不合法站位，请先修正');
      return;
    }
    setSetupPlacementError(null);
    const base = pieces.map((p) => ({ ...p }));
    const freshTree = buildMoveTreeFromLinearMoves([], undefined, 0);
    commitStudySession(
      {
        pieces: base,
        basePieces: base,
        baseTurn: setupTurn,
        turn: setupTurn,
        mainMoves: [],
        variationMoves: null,
        branchOriginPly: null,
        ply: 0,
        metadata: {
          ...metadata,
          redPlayer: '红方',
          blackPlayer: '黑方',
          event: '局面编辑',
          opening: '自定义编辑局面',
          result: '进行中',
          isFavorite: false,
        },
        activeLibraryGameId: null,
        flipped,
        moveTree: serializeMoveTreeToCompact(freshTree),
      },
      '摆子已转入拆棋复盘，分析尚未开始'
    );
  }, [setupValidation, soundEnabled, pieces, setupTurn, metadata, flipped, commitStudySession]);

  const handleFinishSetupToPlay = useCallback(() => {
    if (!setupValidation.isValid) {
      playInvalidWarningSound(soundEnabled);
      setSetupPlacementError(setupValidation.reason || '当前局面存在不合法站位，请先修正');
      return;
    }
    cancelActiveGameReview();
    const customPieces = pieces.map((p) => ({ ...p }));
    const customTurn = setupTurn;
    updatePlayCustomPosition({ pieces: customPieces, turn: customTurn });
    setSetupPlacementError(null);
    setWorkspace('play');
    setIsReplaying(false);
    setSelectedPieceId(null);
    setLegalTargets([]);
    setHintArrow(null);
    setHoveredArrow(null);
    setRetryMistakePly(null);
    setRetryFeedback(null);
    setCheckSealEffect(null);
    setIllegalMoveWarning(null);
    setTerminalOutcome(null);
    setTerminalDismissed(false);
    setManualTerminalOutcome(null);
    setDismissedDrawClaimKey(null);
    setPlayActionNotice(null);
    setPieces(customPieces);
    setMainMoves([]);
    setVariationMoves(null);
    setBranchOriginPly(null);
    setCurrentPly(0);
    setTurn(customTurn);
    setFlipped(playOpponentMode === 'ai' && playHumanCamp === 'black');
    setIsAnalyzing(false);
    resetClocksForPreset();
    botSearchGenRef.current += 1;
    setIsBotThinking(false);
    const aiCamp: Camp | null =
      playOpponentMode === 'ai' ? (playHumanCamp === 'red' ? 'black' : 'red') : null;
    pendingEngineReplyRef.current = !!aiCamp && customTurn === aiCamp;
  }, [
    setupValidation,
    soundEnabled,
    cancelActiveGameReview,
    pieces,
    setupTurn,
    updatePlayCustomPosition,
    playOpponentMode,
    playHumanCamp,
    resetClocksForPreset,
  ]);

  const handleNewGame = useCallback(() => {
    cancelActiveGameReview();
    if (workspace === 'play') {
      handleStartPlayGame(playOpponentMode, playHumanCamp, handicap, skillTier);
      return;
    }
    if (workspace === 'setup') {
      setPieces(createInitialPieces());
      setSetupTurn('red');
      setSetupSelectedTemplate(null);
      setSetupPlacementError(null);
      setIllegalMoveWarning(null);
      return;
    }
    setMistakeDrillState(null);
    setLectureSpoilerMask(false);
    const init = createInitialPieces();
    const freshTree = buildMoveTreeFromLinearMoves([], undefined, 0);
    rememberSessionStart(init, 'red');
    setStudyResetNonce((n) => n + 1);
    applyStudyMoveTree(freshTree, init, 'red');
    setActiveLibraryGameId(null);
    setMetadata(DEFAULT_STUDY_METADATA);
    setReviewRuntime(null);
    setReviewAccuracy({ red: null, black: null });
    setIsAnalyzing(false);
    setTerminalOutcome(null);
    setManualTerminalOutcome(null);
    setDismissedDrawClaimKey(null);
    setPlayActionNotice(null);
    resetClocksForPreset();
  }, [
    cancelActiveGameReview,
    workspace,
    handleStartPlayGame,
    playOpponentMode,
    playHumanCamp,
    handicap,
    skillTier,
    rememberSessionStart,
    applyStudyMoveTree,
    resetClocksForPreset,
  ]);

  // 对弈实战 → 拆棋复盘：按对局形态与执方命名双方，携带实战主线与终局结果
  const handleTransferPlayToStudy = useCallback(() => {
    const cfg = getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap);
    const handicapLabel =
      handicap === 'even'
        ? '分先'
        : handicap === 'move-first'
        ? '让先'
        : handicap === 'left-horse'
        ? '让左马'
        : '让双马';
    const tierLabel =
      skillTier === 'scholar'
        ? '初级'
        : skillTier === 'strategist'
        ? '中级'
        : skillTier === 'grandmaster'
        ? '高级'
        : '大师';
    const isLocalPvp = playOpponentMode === 'local-pvp';
    const redPlayerName = isLocalPvp
      ? '红方棋手'
      : playHumanCamp === 'red'
      ? '玩家（红方）'
      : `电脑引擎（${tierLabel}）`;
    const blackPlayerName = isLocalPvp
      ? '黑方棋手'
      : playHumanCamp === 'black'
      ? '玩家（黑方）'
      : `电脑引擎（${tierLabel}）`;
    const basePiecesForStudy = cfg.createBasePieces();
    const nextTree = buildMoveTreeFromLinearMoves(mainMoves, undefined, currentPly);
    commitStudySession(
      {
        pieces: pieces.map((p) => ({ ...p })),
        basePieces: basePiecesForStudy,
        baseTurn: cfg.baseTurn,
        turn,
        mainMoves,
        variationMoves: null,
        branchOriginPly: null,
        ply: currentPly,
        metadata: {
          ...metadata,
          redPlayer: redPlayerName,
          blackPlayer: blackPlayerName,
          event: isLocalPvp
            ? `实战对弈 · 本地双人 (${handicapLabel})`
            : `实战对弈 · 人机 (${handicapLabel})`,
          opening: cfg.isCustom
            ? '自定义残局实战'
            : isLocalPvp
            ? `本地双人实战 (${handicapLabel})`
            : `人机实战 (${handicapLabel})`,
          result: effectiveTerminal
            ? effectiveTerminal.winner === 'red'
              ? '红胜'
              : effectiveTerminal.winner === 'black'
              ? '黑胜'
              : '和棋'
            : '进行中',
          isFavorite: false,
        },
        activeLibraryGameId: null,
        flipped,
        moveTree: serializeMoveTreeToCompact(nextTree),
      },
      mainMoves.length > 0
        ? `已携带 ${mainMoves.length} 手实战对局转入拆棋复盘`
        : '已转入拆棋复盘'
    );
  }, [
    getPlaySetupConfig,
    playOpponentMode,
    playHumanCamp,
    handicap,
    skillTier,
    commitStudySession,
    pieces,
    turn,
    mainMoves,
    currentPly,
    metadata,
    effectiveTerminal,
    flipped,
  ]);

  // 导出元数据：按工作区命名
  const exportMetadata = useMemo<GameMetadata>(() => {
    const todayStr = new Date().toISOString().slice(0, 10);
    const terminalResult: GameMetadata['result'] = effectiveTerminal
      ? effectiveTerminal.winner === 'red'
        ? '红胜'
        : effectiveTerminal.winner === 'black'
        ? '黑胜'
        : '和棋'
      : '进行中';

    if (workspace === 'play') {
      const handicapLabel =
        handicap === 'even'
          ? '分先'
          : handicap === 'move-first'
          ? '让先'
          : handicap === 'left-horse'
          ? '让左马'
          : '让双马';
      const tierLabel =
        skillTier === 'scholar'
          ? '初级'
          : skillTier === 'strategist'
          ? '中级'
          : skillTier === 'grandmaster'
          ? '高级'
          : '大师';
      const isLocalPvp = playOpponentMode === 'local-pvp';
      const redPlayer = isLocalPvp
        ? '红方棋手'
        : playHumanCamp === 'red'
        ? '玩家（红方）'
        : `电脑引擎（${tierLabel}）`;
      const blackPlayer = isLocalPvp
        ? '黑方棋手'
        : playHumanCamp === 'black'
        ? '玩家（黑方）'
        : `电脑引擎（${tierLabel}）`;
      return {
        redPlayer,
        blackPlayer,
        event: isLocalPvp ? `本地双人对弈 · ${handicapLabel}` : `人机对弈 · ${handicapLabel}`,
        date: todayStr,
        result: terminalResult,
        site: '象棋X 实战对弈',
        opening:
          matchedOpeningNode?.openingName ||
          lastMatchedOpeningInfo?.openingName ||
          (playCustomPosition
            ? '自定义残局实战'
            : isLocalPvp
            ? `本地双人实战 (${handicapLabel})`
            : `人机实战 (${handicapLabel})`),
        isFavorite: false,
      };
    }

    if (workspace === 'setup') {
      return {
        redPlayer: '红方',
        blackPlayer: '黑方',
        event: '局面编辑',
        date: todayStr,
        result: '进行中',
        site: '象棋X 局面编辑',
        opening: '自定义编辑局面',
        isFavorite: false,
      };
    }

    return metadata;
  }, [
    workspace,
    metadata,
    effectiveTerminal,
    handicap,
    skillTier,
    playOpponentMode,
    playHumanCamp,
    matchedOpeningNode,
    lastMatchedOpeningInfo,
    playCustomPosition,
  ]);

  const handleBoardNavJumpPly = useCallback(
    (targetPly: number) => {
      handleJumpPly(targetPly, !!variationMoves);
    },
    [handleJumpPly, variationMoves]
  );

  const secondaryEngineName = secondaryEnginePath
    ? friendlyEngineName(secondaryEnginePath.split(/[/\\]/).pop() || '')
    : '';
  const compareReason = !secondaryEnginePath
    ? '未指定第二引擎可执行文件'
    : engineStatus !== 'ready'
      ? '主引擎未就绪'
      : !secondaryStarted
        ? '第二引擎尚未启动'
        : null;
  const primaryArrow = analysisFresh ? multiPvData.arrows[0] : undefined;
  const secondaryFirst = secondaryLines[0]?.firstMove;
  const movesAgree =
    !!primaryArrow &&
    !!secondaryFirst &&
    primaryArrow.from.row === secondaryFirst.from.row &&
    primaryArrow.from.col === secondaryFirst.from.col &&
    primaryArrow.to.row === secondaryFirst.to.row &&
    primaryArrow.to.col === secondaryFirst.to.col;
  const displayArrows =
    analysisFresh && primaryArrow
      ? [{ ...primaryArrow, isConsensus: movesAgree && secondaryLines.length > 0 }]
      : [];
  const secondaryPvArrow =
    analysisFresh && secondaryFirst && !movesAgree
      ? {
          rank: 2,
          from: secondaryFirst.from,
          to: secondaryFirst.to,
          scoreText: secondaryLines[0]?.summaryText || '',
          notation: secondaryFirst.notation,
          isSecondaryEngine: true,
        }
      : null;
  const threadCount = Number(engineThreads);
  const hashCount = Number(engineHashMb);

  const isStudySpoilerMasked =
    workspace === 'study' && (lectureSpoilerMask || Boolean(mistakeDrillState?.active));

  const activeDrillCard = useMemo(() => {
    if (!mistakeDrillState?.active) return null;
    const targetId = mistakeDrillState.queueIds[mistakeDrillState.currentIndex];
    return mistakeCards.find((c) => c.id === targetId) || null;
  }, [mistakeDrillState, mistakeCards]);

  const unmasteredMistakesCount = useMemo(
    () => mistakeCards.filter((c) => !c.mastered).length,
    [mistakeCards]
  );

  const studyBoardAnnotations = useMemo(() => {
    if (workspace !== 'study' || isStudySpoilerMasked) return undefined;
    return getActiveNodeAnnotations(studyMoveTree);
  }, [workspace, isStudySpoilerMasked, studyMoveTree]);

  const {
    canBoardStepNavigate,
    stepNavigateDisabledReason,
    canBoardNewGame,
    newGameDisabledReason,
    canBoardUndo,
    undoDisabledReason,
    undoLabelTitle,
    canBoardHint,
    hintDisabledReason,
  } = useMemo(() => {
    if (workspace === 'setup') {
      return {
        canBoardStepNavigate: false,
        stepNavigateDisabledReason: '局面编辑为静态布子模式',
        canBoardNewGame: false,
        newGameDisabledReason: '局面编辑请在右侧面板重置棋盘',
        canBoardUndo: false,
        undoDisabledReason: '局面编辑不支持悔棋',
        undoLabelTitle: '悔棋',
        canBoardHint: false,
        hintDisabledReason: '局面编辑不支持支招',
      };
    }

    let nextCanStep = true;
    let nextStepReason = '';
    if (isBotThinking) {
      nextCanStep = false;
      nextStepReason = '电脑正在思考应手，请稍候';
    } else if (workspace === 'play' && !effectiveTerminal) {
      nextCanStep = false;
      nextStepReason = '实战进行中请使用右侧「悔棋」撤回着法 · 终局后可前后步进回顾';
    }

    let nextCanNew = true;
    let nextNewReason = '';
    if (workspace === 'study') {
      const hasTreeMoves = Object.keys(studyMoveTree.nodes).length > 1;
      const rootAnn = studyMoveTree.nodes[studyMoveTree.rootId]?.annotations;
      const hasRootAnnotations =
        (rootAnn?.arrows?.length || 0) > 0 || (rootAnn?.circles?.length || 0) > 0;
      const isFreshStd =
        !hasTreeMoves &&
        !hasRootAnnotations &&
        !hasBoardAnnotations &&
        !activeLibraryGameId &&
        !mistakeDrillState?.active &&
        !lectureSpoilerMask &&
        piecesToFen(sessionStartPieces, sessionStartTurn) === INITIAL_FEN;
      if (isFreshStd) {
        nextCanNew = false;
        nextNewReason = '当前已是32子标准开局，无需重置';
      }
    } else if (workspace === 'play') {
      if (mainMoves.length === 0 && !effectiveTerminal && !isBotThinking) {
        nextCanNew = false;
        nextNewReason = '尚未走子，无需重开对局';
      }
    }

    const playCfgForUndo =
      workspace === 'play'
        ? getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap)
        : null;
    const minUndoPly =
      playCfgForUndo &&
      playCfgForUndo.aiCamp &&
      playCfgForUndo.baseTurn === playCfgForUndo.aiCamp
        ? 1
        : 0;
    const clockTimeoutNow = workspace === 'play' && manualTerminalOutcome?.kind === 'timeout';
    let nextCanUndo = true;
    let nextUndoReason = '';
    const nextUndoLabelTitle =
      playOpponentMode === 'ai'
        ? '悔棋（撤回至我方上一回合）'
        : '悔棋（撤回上一手）';
    if (isBotThinking) {
      nextCanUndo = false;
      nextUndoReason = '电脑正在思考应手，请稍候';
    } else if (clockTimeoutNow) {
      nextCanUndo = false;
      nextUndoReason = '棋钟已超时判负，请点击「重开」开始新局';
    } else if (
      workspace === 'play' ? mainMoves.length <= minUndoPly : currentPly <= 0
    ) {
      nextCanUndo = false;
      nextUndoReason = '当前处于起始步，暂无可悔着法';
    }

    let nextCanHint = true;
    let nextHintReason = '';
    if (isBotThinking) {
      nextCanHint = false;
      nextHintReason = '电脑正在思考应手，请稍候';
    } else if (effectiveTerminal || !hasAnyLegalMoves(pieces, turn)) {
      nextCanHint = false;
      nextHintReason = '当前局面已终局，无可支着法';
    } else if (
      workspace === 'play' &&
      playOpponentMode === 'ai' &&
      turn !== playHumanCamp
    ) {
      nextCanHint = false;
      nextHintReason = '当前为电脑行棋回合';
    } else if (
      workspace === 'study' &&
      (lectureSpoilerMask || Boolean(mistakeDrillState?.active))
    ) {
      nextCanHint = false;
      nextHintReason = mistakeDrillState?.active
        ? '错题盲测中 · 请使用右侧抽考面板的「查看提示」'
        : '讲棋防剧透遮罩已开启，请先按 G 展开后再支招';
    } else if (engineStatus !== 'ready') {
      nextCanHint = false;
      nextHintReason =
        engineStatus === 'installing'
          ? '主引擎正在安装，就绪后即可支招'
          : '主引擎未安装，请先安装引擎后再支招';
    }

    return {
      canBoardStepNavigate: nextCanStep,
      stepNavigateDisabledReason: nextStepReason,
      canBoardNewGame: nextCanNew,
      newGameDisabledReason: nextNewReason,
      canBoardUndo: nextCanUndo,
      undoDisabledReason: nextUndoReason,
      undoLabelTitle: nextUndoLabelTitle,
      canBoardHint: nextCanHint,
      hintDisabledReason: nextHintReason,
    };
  }, [
    workspace,
    isBotThinking,
    effectiveTerminal,
    studyMoveTree,
    hasBoardAnnotations,
    activeLibraryGameId,
    mistakeDrillState?.active,
    lectureSpoilerMask,
    sessionStartPieces,
    sessionStartTurn,
    mainMoves.length,
    getPlaySetupConfig,
    playOpponentMode,
    playHumanCamp,
    handicap,
    manualTerminalOutcome?.kind,
    currentPly,
    pieces,
    turn,
    engineStatus,
  ]);

  const handlePickSecondaryEngine = useCallback(() => {
    void (async () => {
      if (!isTauriRuntime()) {
        setStatusMessage('浏览器预览无法选择第二引擎');
        return;
      }
      const path = await pickEngineBinary();
      if (!path) return;
      setSecondaryEnginePath(path);
      setSecondaryStarted(false);
    })();
  }, []);

  const topCamp: Camp = flipped ? 'red' : 'black';
  const bottomCamp: Camp = flipped ? 'black' : 'red';

  return (
    <div
      onDragEnter={handleRootFileDragEnter}
      onDragOver={handleRootFileDragOver}
      onDragLeave={handleRootFileDragLeave}
      onDrop={handleRootFileDrop}
      className="h-screen w-screen overflow-hidden flex flex-col xq-canvas select-none relative"
    >
      {/* 全局本地文件拖拽导入覆盖层 (.pgn / .xqf / .fen / .json) */}
      {isRootFileDragging && (
        <div className="fixed inset-0 z-50 bg-[var(--xq-bg-backdrop)] backdrop-blur-[2px] flex items-center justify-center p-4 pointer-events-none">
          <div className="max-w-md w-full rounded-xl border-2 border-dashed border-[var(--xq-accent-gold)] bg-[var(--xq-bg-surface)] p-6 text-center shadow-2xl space-y-2">
            <Upload className="w-8 h-8 text-[var(--xq-accent-gold)] mx-auto" />
            <div className="font-serif-sc font-bold text-base xq-text-primary">
              松开即可导入棋谱或恢复备份
            </div>
            <p className="text-xs xq-text-secondary">
              支持 .pgn（UTF-8 / GB18030）、明文 .xqf、.fen 及 象棋X .json 棋谱库备份
            </p>
          </div>
        </div>
      )}

      {/* ==================== 1. 顶栏 Topbar (3-Zone Contract) ==================== */}
      <Titlebar
        workspace={workspace}
        appTheme={appTheme}
        soundEnabled={soundEnabled}
        isConnected={connectState.connected}
        libraryCount={libraryGames.length}
        onChangeWorkspace={handleSwitchWorkspace}
        onOpenModal={(id) => handleOpenModal(id)}
        onToggleSound={() => setSoundEnabled((prev) => !prev)}
        onToggleTheme={() =>
          setAppTheme((prev) =>
            prev === 'dark' ? 'light' : prev === 'light' ? 'eyecare' : 'dark'
          )
        }
      />

      {/* #share= 分享冷启动提示条 / 全局导入通知条 / 备份合并内联确认条 */}
      {initialShareParsed.session && !shareBannerDismissed && (
        <div className="px-6 py-1.5 border-b xq-border bg-[var(--xq-bg-elevated)] flex items-center justify-between gap-2 text-xs shrink-0">
          <span className="xq-text-primary truncate">
            已通过分享链接载入对局（第 {currentPly}/{activeMovesList.length} 手）· 可直接步进看谱或自由拆棋
          </span>
          <button
            type="button"
            onClick={() => setShareBannerDismissed(true)}
            aria-label="关闭分享提示"
            className="p-1 rounded xq-text-muted hover:text-[var(--xq-text-primary)] cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {pendingDroppedBackup && (
        <div className="px-6 py-2 border-b border-[var(--xq-accent-gold)]/55 bg-[var(--xq-accent-gold)]/10 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
          <span className="font-medium xq-text-primary">
            已拖入棋谱库备份「{pendingDroppedBackup.fileName}」（共{' '}
            {pendingDroppedBackup.games.length} 局）：
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                void handleRestoreLibraryBackup(
                  pendingDroppedBackup.games,
                  'merge'
                ).then(() => setPendingDroppedBackup(null));
              }}
              className="px-2.5 py-1 rounded xq-btn-primary cursor-pointer"
            >
              合并去重导入
            </button>
            <button
              type="button"
              onClick={() => {
                void handleRestoreLibraryBackup(
                  pendingDroppedBackup.games,
                  'replace'
                ).then(() => setPendingDroppedBackup(null));
              }}
              className="px-2.5 py-1 rounded xq-btn-danger cursor-pointer"
            >
              覆盖当前库
            </button>
            <button
              type="button"
              onClick={() => setPendingDroppedBackup(null)}
              className="px-2 py-1 rounded xq-btn-secondary cursor-pointer"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {importBannerMessage && (
        <div className="px-6 py-1.5 border-b xq-border bg-[var(--xq-bg-elevated)] flex items-center justify-between gap-2 text-xs shrink-0">
          <span className="text-[var(--xq-accent-gold)] font-medium truncate">
            {importBannerMessage}
          </span>
          <button
            type="button"
            onClick={() => setImportBannerMessage(null)}
            aria-label="关闭导入提示"
            className="p-1 rounded xq-text-muted hover:text-[var(--xq-text-primary)] cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* ==================== 2. 主工作台：中央棋盘画布 + 右侧专业工作台 ==================== */}
      <main className="flex-1 min-h-0 flex flex-row overflow-hidden relative">
        {/* 左侧主画布区 */}
        <div className="flex-1 min-w-0 h-full overflow-hidden px-3 py-1 flex flex-col items-center justify-center relative [container-type:size]">
          <div className="w-fit max-w-full max-h-full flex flex-col items-stretch justify-center gap-1">
            {/* 上方棋手信息栏 */}
            {workspace !== 'setup' && (
              <PlayerSeatBar
                camp={topCamp}
                playerName={
                  workspace === 'play'
                    ? playOpponentMode === 'local-pvp'
                      ? topCamp === 'red'
                        ? '红方棋手'
                        : '黑方棋手'
                      : topCamp === playHumanCamp
                      ? `玩家（${topCamp === 'red' ? '红方' : '黑方'}）`
                      : `电脑引擎（${topCamp === 'red' ? '红方' : '黑方'}）`
                    : topCamp === 'black'
                    ? metadata.blackPlayer
                    : metadata.redPlayer
                }
                subtitle={
                  workspace === 'play'
                    ? `${
                        handicap === 'even'
                          ? '分先'
                          : handicap === 'left-horse'
                          ? '让左马'
                          : handicap === 'two-horses'
                          ? '让双马'
                          : '让先'
                      }${playOpponentMode === 'local-pvp' ? ' · 本地双人' : ''}`
                    : metadata.event
                }
                isTurn={turn === topCamp}
                isInCheck={inCheckCamp === topCamp}
                materialDiff={
                  topCamp === 'black'
                    ? -materialStats.netAdvantageRed
                    : materialStats.netAdvantageRed
                }
                advantagePieces={
                  topCamp === 'red'
                    ? materialStats.redAdvantagePieces
                    : materialStats.blackAdvantagePieces
                }
                useTraditionalChar={useTraditionalChar}
                clockMs={
                  clockPresetId !== 'none' && workspace === 'play'
                    ? topCamp === 'red'
                      ? clockRedMs
                      : clockBlackMs
                    : null
                }
                clockActive={
                  isClockWorkspaceActive && !clockPaused && !effectiveTerminal && turn === topCamp
                }
                clockPaused={clockPaused}
                onEditGameInfo={
                  workspace === 'study' ? () => setActiveModal('game-info') : undefined
                }
              />
            )}

            {/* 棋盘与左侧评估条组合 */}
            <div className="flex items-stretch justify-center gap-2.5">
              {workspace === 'study' && (
                <div className="py-0.5 flex items-stretch">
                  <EvalBar
                    scoreCp={currentEngineEval.scoreCp}
                    mateIn={currentEngineEval.mateIn}
                    hasEngineScore={currentEngineEval.hasEngineScore}
                    secondaryScoreCp={
                      analysisFresh ? secondaryLines[0]?.scoreCp ?? null : null
                    }
                    compareMode={compareMode && isAnalyzing && bothEnginesReady}
                    flipped={flipped}
                    heightClass="h-full"
                    masked={isStudySpoilerMasked}
                  />
                </div>
              )}

              <Board
                pieces={pieces}
                turn={turn}
                selectedPieceId={selectedPieceId}
                legalMoves={workspace === 'setup' ? [] : legalTargets}
                lastMove={lastMove}
                multiPvArrows={
                  workspace === 'study' && !isStudySpoilerMasked ? displayArrows : []
                }
                secondaryPvArrow={
                  workspace === 'study' && compareMode && !isStudySpoilerMasked
                    ? secondaryPvArrow
                    : null
                }
                threatArrow={
                  workspace === 'study' && !isStudySpoilerMasked ? threatArrow : null
                }
                hoveredArrow={isStudySpoilerMasked ? null : hoveredArrow}
                hintArrow={hintArrow}
                impactEffect={impactEffect}
                checkAttackLines={checkAttackLines}
                checkSealEffect={checkSealEffect}
                illegalCheckCamp={illegalCheckCamp}
                terminalOutcome={effectiveTerminal}
                terminalDismissed={terminalDismissed}
                onDismissTerminal={() => setTerminalDismissed(true)}
                onRestoreTerminal={() => setTerminalDismissed(false)}
                onTerminalPrimaryAction={
                  workspace === 'study'
                    ? () => {
                        setRightTab('review');
                        setTerminalDismissed(true);
                      }
                    : workspace === 'play'
                    ? handleTransferPlayToStudy
                    : undefined
                }
                terminalPrimaryLabel={workspace === 'study' ? '复盘报告' : '转入拆棋复盘'}
                onTerminalExtraAction={
                  workspace === 'play' && mainMoves.length > 0
                    ? handleAnalyzeThisGame
                    : undefined
                }
                terminalExtraLabel={
                  workspace === 'play' && mainMoves.length > 0 ? '转入复盘并扫描' : undefined
                }
                onTerminalRestartAction={handleNewGame}
                terminalRestartLabel={workspace === 'play' ? '再来一局' : '新开一局'}
                drawClaimPrompt={drawClaimPrompt}
                onAcceptDrawClaim={handleAcceptDrawClaim}
                onDismissDrawClaim={handleDismissDrawClaim}
                onStepBackFromViolation={handleStepBackFromViolation}
                boardTheme={boardTheme}
                appTheme={appTheme}
                craftStyle={craftStyle}
                fontScheme={fontScheme}
                useTraditionalChar={useTraditionalChar}
                showCoordinates={showBoardCoordinates}
                flipped={flipped}
                workspace={workspace}
                setupTemplate={workspace === 'setup' ? setupSelectedTemplate : null}
                isVariationActive={!!variationMoves}
                isBotThinking={isBotThinking}
                annotationResetKey={
                  workspace === 'study'
                    ? `study-${studyMoveTree.activeNodeId}-${studyResetNonce}-${
                        isStudySpoilerMasked ? 'masked' : 'open'
                      }`
                    : `${workspace}-${currentPly}-${activeMovesList.length}-${
                        variationMoves ? 'v' : 'm'
                      }`
                }
                initialAnnotations={studyBoardAnnotations}
                clearAnnotationsNonce={clearAnnotationsNonce}
                onUserAnnotationsChange={setHasBoardAnnotations}
                onAnnotationsSnapshotChange={setBoardAnnotations}
                onUserEditedAnnotations={handleUserEditedBoardAnnotations}
                onTerminalShareAction={handleOpenExportModal}
                onSelectIntersection={handleSelectIntersection}
                onEnsureSelectedPiece={handleEnsureSelectedPiece}
                onDropMove={handleDropMove}
              />
            </div>

            {/* 下方棋手信息栏 */}
            {workspace !== 'setup' && (
              <PlayerSeatBar
                camp={bottomCamp}
                playerName={
                  workspace === 'play'
                    ? playOpponentMode === 'local-pvp'
                      ? bottomCamp === 'red'
                        ? '红方棋手'
                        : '黑方棋手'
                      : bottomCamp === playHumanCamp
                      ? `玩家（${bottomCamp === 'red' ? '红方' : '黑方'}）`
                      : `电脑引擎（${bottomCamp === 'red' ? '红方' : '黑方'}）`
                    : bottomCamp === 'red'
                    ? metadata.redPlayer
                    : metadata.blackPlayer
                }
                subtitle={
                  workspace === 'play' &&
                  playOpponentMode === 'ai' &&
                  bottomCamp !== playHumanCamp
                    ? handicap === 'even'
                      ? '分先'
                      : handicap === 'left-horse'
                      ? '让左马'
                      : handicap === 'two-horses'
                      ? '让双马'
                      : '让先'
                    : undefined
                }
                isTurn={turn === bottomCamp}
                isInCheck={inCheckCamp === bottomCamp}
                materialDiff={
                  bottomCamp === 'red'
                    ? materialStats.netAdvantageRed
                    : -materialStats.netAdvantageRed
                }
                advantagePieces={
                  bottomCamp === 'red'
                    ? materialStats.redAdvantagePieces
                    : materialStats.blackAdvantagePieces
                }
                useTraditionalChar={useTraditionalChar}
                clockMs={
                  clockPresetId !== 'none' && workspace === 'play'
                    ? bottomCamp === 'red'
                      ? clockRedMs
                      : clockBlackMs
                    : null
                }
                clockActive={
                  isClockWorkspaceActive && !clockPaused && !effectiveTerminal && turn === bottomCamp
                }
                clockPaused={clockPaused}
                onEditGameInfo={
                  workspace === 'study' ? () => setActiveModal('game-info') : undefined
                }
              />
            )}

            {/* 棋盘下方极简步进与操控栏（仅在拆棋复盘与实战对弈显示；局面编辑收敛至右侧） */}
            {workspace !== 'setup' && (
              <BoardNav
                workspace={workspace}
                currentPly={currentPly}
                totalPlies={activeMovesList.length}
                isReplaying={isReplaying}
                isVariationActive={!!variationMoves}
                isSpoilerMasked={isStudySpoilerMasked}
                isBotThinking={isBotThinking}
                isGameTerminal={Boolean(effectiveTerminal)}
                flipped={flipped}
                hasBoardAnnotations={hasBoardAnnotations}
                onClearBoardAnnotations={() => setClearAnnotationsNonce((n) => n + 1)}
                canStepNavigate={canBoardStepNavigate}
                stepNavigateDisabledReason={stepNavigateDisabledReason}
                canNewGame={canBoardNewGame}
                newGameDisabledReason={newGameDisabledReason}
                canUndo={canBoardUndo}
                undoDisabledReason={undoDisabledReason}
                undoLabelTitle={undoLabelTitle}
                canHint={canBoardHint}
                isHintActive={Boolean(hintArrow)}
                hintDisabledReason={hintDisabledReason}
                onJumpPly={handleBoardNavJumpPly}
                onToggleReplay={() => setIsReplaying((prev) => !prev)}
                onNewGame={handleNewGame}
                onFlipBoard={() => setFlipped((prev) => !prev)}
                onUndoMove={handleUndoMove}
                onTriggerHint={handleTriggerHint}
              />
            )}
          </div>

          {/* 侧栏收起时的画布右缘展开把手 */}
          {sidebarCollapsed && (
            <button
              type="button"
              onClick={() => setSidebarCollapsed(false)}
              title="展开右侧面板"
              className="flex absolute right-0 top-1/2 -translate-y-1/2 px-1.5 py-5 rounded-l-lg border border-r-0 xq-elevated hover:bg-[var(--xq-bg-hover)] shadow-lg flex-col items-center gap-1 cursor-pointer z-30"
            >
              <ChevronLeft className="w-4 h-4 text-[var(--xq-accent-gold)]" />
              <span className="text-xs [writing-mode:vertical-rl] tracking-widest xq-text-secondary">
                展开面板
              </span>
            </button>
          )}
        </div>

        {/* ==================== 3. 右侧专业工作台 ==================== */}
        <aside
          className={`${
            sidebarCollapsed ? 'hidden' : 'flex'
          } ${
            fontScale === 'xlarge'
              ? 'w-[clamp(400px,37vw,560px)]'
              : fontScale === 'large'
              ? 'w-[clamp(395px,36.5vw,545px)]'
              : 'w-[clamp(385px,36vw,530px)]'
          } h-full min-h-0 border-l xq-surface flex-col shrink-0 relative`}
        >
          {/* 侧栏折叠按钮 */}
          <button
            type="button"
            onClick={() => setSidebarCollapsed(true)}
            title="收起右侧栏（全屏专注盘面）"
            className="flex absolute -left-3 top-3 w-6 h-6 rounded-full border xq-elevated hover:bg-[var(--xq-bg-hover)] items-center justify-center shadow cursor-pointer z-20"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>

          {workspace === 'study' && (
            <EnginePanel
              engineStatus={engineStatus}
              installProgress={installProgress}
              isAnalyzing={isAnalyzing}
              threatRadarEnabled={threatRadarEnabled}
              searchMode={engineSearchMode}
              targetDepth={engineDepth}
              moveTimeMs={engineMoveTimeMs}
              streamTelemetry={streamTelemetry}
              currentTurn={turn}
              lines={analysisFresh ? multiPvData.lines : []}
              installProgressMessage={installProgressMessage}
              engineLabel={engineLabel}
              engineFullName={engineFullName}
              workspace={workspace}
              compareMode={compareMode}
              compareDisabledReason={compareReason}
              secondaryLines={secondaryLines}
              secondaryEngineName={secondaryEngineName}
              hasSecondaryEngine={secondaryEnginePath.length > 0}
              onPickSecondaryEngine={handlePickSecondaryEngine}
              masked={isStudySpoilerMasked}
              maskedReasonText={
                mistakeDrillState?.active
                  ? '错题盲测抽考中 · 主引擎估值已锁定，请独立找出最佳着法'
                  : '讲棋防剧透遮罩已开启 · 点「恢复显示」或按 G 展开'
              }
              onRevealMasked={
                mistakeDrillState?.active ? undefined : handleToggleLectureSpoilerMask
              }
              analysisBlockedReason={
                reviewRuntime?.status === 'running'
                  ? '棋谱分析进行中，请先取消后再开始实时分析'
                  : null
              }
              onInstallEngine={handleInstallEngine}
              onOpenEngineSettings={() => setActiveModal('settings')}
              onToggleAnalysis={() => {
                if (reviewRuntime?.status === 'running') return;
                setIsAnalyzing((prev) => !prev);
              }}
              onToggleCompare={() => {
                if (compareMode) {
                  setCompareMode(false);
                  return;
                }
                if (!bothEnginesReady) {
                  setStatusMessage(compareReason || '双引擎尚未同时就绪');
                  return;
                }
                setCompareMode(true);
              }}
              onToggleThreatRadar={() => setThreatRadarEnabled((prev) => !prev)}
              onChangeSearchMode={(mode) => setEngineSearchMode(mode)}
              onChangeMoveTimeMs={(ms) => setEngineMoveTimeMs(ms)}
              onSelectMultiPVMove={executeMoveOnBoard}
              onPlayMultiPVStep={handlePlayMultiPVStep}
              onInsertMultiPVLine={handleInsertMultiPVLine}
              onHoverMultiPVMove={setHoveredArrow}
            />
          )}

          {/* 下半区：根据当前工作空间自适应呈现 */}
          {workspace === 'play' ? (
            /* 实战对弈工作台（人机自选执红/执黑 + 本地双人对弈 + 局面编辑续弈） */
            <div className="flex-1 overflow-y-auto xq-scrollbar p-4 space-y-4 text-[13px]">
              <div className="flex items-center justify-between border-b xq-border pb-2.5">
                <div className="flex items-center gap-2">
                  <Swords className="w-4 h-4 text-[var(--xq-accent-gold)]" />
                  <span className="font-semibold text-sm">对弈实战设置</span>
                </div>
                <span className="text-xs xq-text-muted">
                  {playCustomPosition
                    ? '当前按编辑摆子残局开弈'
                    : playOpponentMode === 'local-pvp'
                    ? '本地双人面对面'
                    : '支持开局随机与悔棋'}
                </span>
              </div>

              {playCustomPosition && (
                <div className="p-2.5 rounded-lg border border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/10 flex items-center justify-between gap-2 text-xs">
                  <span className="xq-text-primary">
                    当前使用「局面编辑」设定的自定义盘面开弈
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      handleStartPlayGame(
                        playOpponentMode,
                        playHumanCamp,
                        handicap,
                        skillTier,
                        true
                      )
                    }
                    className="text-[var(--xq-accent-gold)] hover:underline cursor-pointer shrink-0"
                  >
                    恢复标准起手
                  </button>
                </div>
              )}

              {/* 对战形态与执方 */}
              <div className="space-y-1.5">
                <label className="block xq-text-secondary font-medium">
                  1. 对战模式与执方（点击立即重开）
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      handleStartPlayGame('ai', playHumanCamp, handicap, skillTier)
                    }
                    className={`p-2.5 rounded-lg text-left cursor-pointer ${
                      playOpponentMode === 'ai' ? 'xq-btn-option-active' : 'xq-btn-option'
                    }`}
                  >
                    <div className="font-semibold">人机对弈</div>
                    <div className="text-xs xq-text-muted mt-0.5 font-normal">
                      可选执红或执黑对战电脑
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleStartPlayGame('local-pvp', playHumanCamp, handicap, skillTier)
                    }
                    className={`p-2.5 rounded-lg text-left cursor-pointer ${
                      playOpponentMode === 'local-pvp' ? 'xq-btn-option-active' : 'xq-btn-option'
                    }`}
                  >
                    <div className="font-semibold">本地双人对弈</div>
                    <div className="text-xs xq-text-muted mt-0.5 font-normal">
                      同屏轮流走子 · 棋钟仲裁
                    </div>
                  </button>
                </div>
                {playOpponentMode === 'ai' && (
                  <div className="grid grid-cols-2 gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() => handleStartPlayGame('ai', 'red', handicap, skillTier)}
                      className={`py-2 px-2.5 rounded-md text-center text-xs font-medium cursor-pointer ${
                        playHumanCamp === 'red' ? 'xq-btn-option-active' : 'xq-btn-option'
                      }`}
                    >
                      我方执红（先手）
                    </button>
                    <button
                      type="button"
                      onClick={() => handleStartPlayGame('ai', 'black', handicap, skillTier)}
                      className={`py-2 px-2.5 rounded-md text-center text-xs font-medium cursor-pointer ${
                        playHumanCamp === 'black' ? 'xq-btn-option-active' : 'xq-btn-option'
                      }`}
                    >
                      我方执黑（后手）
                    </button>
                  </div>
                )}
              </div>

              {/* 让子设置 */}
              <div className="space-y-1.5">
                <label className="block xq-text-secondary font-medium">
                  2. 开局让子（点击立即重开）
                </label>
                <div className="grid grid-cols-2 gap-2">
                  {(
                    [
                      { id: 'even', title: '分先', desc: '双方满子，红方先行' },
                      { id: 'move-first', title: '让先', desc: '双方满子，黑方先行' },
                      {
                        id: 'left-horse',
                        title: '让左马',
                        desc:
                          playOpponentMode === 'ai' && playHumanCamp === 'black'
                            ? '红方撤去左马'
                            : '黑方撤去左马',
                      },
                      {
                        id: 'two-horses',
                        title: '让双马',
                        desc:
                          playOpponentMode === 'ai' && playHumanCamp === 'black'
                            ? '红方撤去双马'
                            : '黑方撤去双马',
                      },
                    ] as const
                  ).map((h) => (
                    <button
                      key={h.id}
                      type="button"
                      onClick={() =>
                        handleStartPlayGame(playOpponentMode, playHumanCamp, h.id, skillTier, true)
                      }
                      className={`p-2.5 rounded-lg text-left cursor-pointer ${
                        handicap === h.id && !playCustomPosition
                          ? 'xq-btn-option-active'
                          : 'xq-btn-option'
                      }`}
                    >
                      <div className="font-semibold">{h.title}</div>
                      <div className="text-xs xq-text-muted mt-0.5 font-normal">{h.desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              {/* 棋力档位选择（仅人机模式） */}
              {playOpponentMode === 'ai' && (
                <div className="space-y-1.5">
                  <label className="block xq-text-secondary font-medium">
                    3. 电脑棋力难度（含开局随机变化）
                  </label>
                  <div className="grid grid-cols-4 gap-1.5">
                    {(
                      [
                        { id: 'scholar', label: '初级' },
                        { id: 'strategist', label: '中级' },
                        { id: 'grandmaster', label: '高级' },
                        { id: 'deity', label: '大师' },
                      ] as const
                    ).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setSkillTier(t.id)}
                        className={`py-2 rounded-md text-center cursor-pointer ${
                          skillTier === t.id ? 'xq-btn-option-active' : 'xq-btn-option'
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* 棋钟赛制与暂停/认输/提和操控 */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="xq-text-secondary font-medium flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                    <span>
                      {playOpponentMode === 'ai' ? '4.' : '3.'} 棋钟赛制（末10秒提示音）
                    </span>
                  </label>
                  {clockPresetId !== 'none' && (
                    <button
                      type="button"
                      onClick={handleToggleClockPaused}
                      className="px-2 py-0.5 rounded border xq-border xq-elevated hover:bg-[var(--xq-bg-hover)] text-xs flex items-center gap-1 cursor-pointer"
                    >
                      {clockPaused ? (
                        <>
                          <Play className="w-3 h-3 text-[var(--xq-accent-jade)]" />
                          <span>继续计时</span>
                        </>
                      ) : (
                        <>
                          <Pause className="w-3 h-3 text-[var(--xq-accent-gold)]" />
                          <span>暂停</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {CHESS_CLOCK_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handleChangeClockPreset(preset.id)}
                      title={preset.label}
                      className={`py-1.5 rounded-md text-center font-mono-tabular cursor-pointer ${
                        clockPresetId === preset.id ? 'xq-btn-option-active' : 'xq-btn-option'
                      }`}
                    >
                      {preset.shortLabel}
                    </button>
                  ))}
                </div>
              </div>

              {/* 对局裁决：认输与提和 */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={!!effectiveTerminal || isBotThinking}
                  onClick={handlePlayOfferDraw}
                  className="py-1.5 px-2.5 rounded-lg border xq-border xq-elevated hover:bg-[var(--xq-bg-hover)] disabled:opacity-45 disabled:cursor-not-allowed flex items-center justify-center gap-1.5 text-xs font-medium cursor-pointer"
                >
                  <Scale className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                  <span>{playOpponentMode === 'local-pvp' ? '双方议和' : '向电脑提和'}</span>
                </button>
                <button
                  type="button"
                  disabled={!!effectiveTerminal || isBotThinking}
                  onClick={handlePlayResign}
                  className="py-1.5 px-2.5 rounded-lg border border-[var(--xq-accent-crimson)]/40 text-[var(--xq-accent-crimson)] hover:bg-[var(--xq-accent-crimson)]/10 disabled:opacity-45 disabled:cursor-not-allowed flex items-center justify-center gap-1.5 text-xs font-medium cursor-pointer"
                >
                  <Flag className="w-3.5 h-3.5" />
                  <span>
                    {playOpponentMode === 'local-pvp'
                      ? `${turn === 'red' ? '红方' : '黑方'}认输`
                      : '认输'}
                  </span>
                </button>
              </div>

              {playActionNotice && (
                <div className="px-2.5 py-1.5 rounded border border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/10 text-xs text-[var(--xq-accent-gold)]">
                  {playActionNotice}
                </div>
              )}

              {/* 当前实战着法记录 */}
              <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-2">
                <div className="flex items-center justify-between text-xs xq-text-secondary">
                  <span>已走手数：{mainMoves.length} 手</span>
                  {isBotThinking && (
                    <span className="text-[var(--xq-accent-gold)] font-medium">
                      电脑思考中…
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto xq-scrollbar">
                  {mainMoves.length === 0 ? (
                    <span className="text-xs xq-text-muted">
                      请在左侧棋盘点击或拖拽{turn === 'red' ? '红' : '黑'}方棋子走棋
                    </span>
                  ) : (
                    mainMoves.map((m) => (
                      <span
                        key={m.ply}
                        className="px-2 py-0.5 rounded border xq-border font-serif-sc text-xs"
                      >
                        {m.ply}.{m.notation}
                      </span>
                    ))
                  )}
                </div>
              </div>

              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  disabled={mainMoves.length < 1}
                  onClick={handleAnalyzeThisGame}
                  title={
                    mainMoves.length < 1
                      ? '至少需要一着棋'
                      : '退出对弈并对当前主线做棋谱分析'
                  }
                  className="w-full py-2 rounded-md xq-btn-primary text-xs cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  分析本局
                </button>
                <button
                  type="button"
                  onClick={handleTransferPlayToStudy}
                  className="w-full py-2 rounded-md xq-btn-secondary text-xs cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <ArrowRightCircle className="w-3.5 h-3.5" />
                  <span>
                    {mainMoves.length > 0
                      ? `携带 ${mainMoves.length} 手实战转入拆棋复盘`
                      : '转入拆棋复盘'}
                  </span>
                </button>
              </div>
            </div>
          ) : workspace === 'setup' ? (
            <SetupWorkbench
              pieces={pieces}
              useTraditionalChar={useTraditionalChar}
              flipped={flipped}
              setupSelectedTemplate={setupSelectedTemplate}
              setupTurn={setupTurn}
              validation={setupValidation}
              setupPlacementError={setupPlacementError}
              hasBoardAnnotations={hasBoardAnnotations}
              onSelectSetupTemplate={handleSelectSetupTemplate}
              onChangeSetupTurn={handleChangeSetupTurn}
              onClearSetupToKings={handleClearSetupToKings}
              onResetSetupInitial={handleResetSetupInitial}
              onMirrorSetup={handleMirrorSetup}
              onFlipBoard={() => setFlipped((prev) => !prev)}
              onClearBoardAnnotations={() => setClearAnnotationsNonce((n) => n + 1)}
              onApplySetupFen={handleApplySetupFen}
              onFinishSetup={handleFinishSetup}
              onFinishSetupToPlay={handleFinishSetupToPlay}
            />
          ) : workspace === 'study' ? (
            /* 「拆棋复盘」三页签：回合棋谱 ↔ 复盘报告 ↔ 定式参考 */
            <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
              {/* 错题盲测抽考专属状态条 */}
              {mistakeDrillState?.active && activeDrillCard && (
                <div className="px-3.5 py-2 border-b xq-border bg-[var(--xq-accent-gold)]/12 space-y-1.5 text-xs shrink-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[var(--xq-accent-gold)]">
                      错题盲测第 {mistakeDrillState.currentIndex + 1}/
                      {mistakeDrillState.queueIds.length} 题 · {activeDrillCard.openingTag}
                    </span>
                    <button
                      type="button"
                      onClick={handleExitMistakeDrill}
                      className="xq-text-muted hover:text-[var(--xq-text-primary)] cursor-pointer whitespace-nowrap"
                    >
                      退出抽考
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <span className="xq-text-secondary truncate">
                      {mistakeDrillState.lastAttemptFeedback ||
                        `原局${activeDrillCard.quality}着：${activeDrillCard.wrongMove.notation}，请在左侧盘面找出更佳正着`}
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      {mistakeDrillState.lastAttemptStatus !== 'correct' && (
                        <button
                          type="button"
                          onClick={handleRevealMistakeDrillHint}
                          className="text-[var(--xq-accent-gold)] hover:underline cursor-pointer"
                        >
                          查看提示
                        </button>
                      )}
                      {mistakeDrillState.lastAttemptStatus === 'correct' && (
                        <button
                          type="button"
                          onClick={handleAdvanceMistakeDrill}
                          className="px-2 py-0.5 rounded xq-btn-primary cursor-pointer"
                        >
                          {mistakeDrillState.currentIndex + 1 >=
                          mistakeDrillState.queueIds.length
                            ? '完成抽考'
                            : '下一题 →'}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* 三页签切换栏 */}
              <div className="px-4 pt-2.5 border-b xq-border flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-5 text-[13px] font-medium">
                  <button
                    type="button"
                    onClick={() => setRightTab('moves')}
                    className={`pb-2.5 border-b-2 transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                      rightTab === 'moves'
                        ? 'border-[var(--xq-accent-gold)] text-[var(--xq-accent-gold)] font-semibold'
                        : 'border-transparent xq-text-secondary hover:text-[var(--xq-text-primary)]'
                    }`}
                  >
                    <BookOpen className="w-4 h-4" />
                    <span>回合棋谱</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setRightTab('review')}
                    className={`pb-2.5 border-b-2 transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                      rightTab === 'review'
                        ? 'border-[var(--xq-accent-gold)] text-[var(--xq-accent-gold)] font-semibold'
                        : 'border-transparent xq-text-secondary hover:text-[var(--xq-text-primary)]'
                    }`}
                  >
                    <Award className="w-4 h-4" />
                    <span>复盘报告</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setRightTab('opening')}
                    className={`pb-2.5 border-b-2 transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                      rightTab === 'opening'
                        ? 'border-[var(--xq-accent-gold)] text-[var(--xq-accent-gold)] font-semibold'
                        : 'border-transparent xq-text-secondary hover:text-[var(--xq-text-primary)]'
                    }`}
                  >
                    <BookMarked className="w-4 h-4" />
                    <span>定式参考</span>
                  </button>
                </div>
              </div>

              {rightTab === 'opening' ? (
                <OpeningBookPanel
                  turn={turn}
                  currentPly={currentPly}
                  activeMoves={activeMovesList}
                  matchedNode={matchedOpeningNode}
                  lastMatchedInfo={lastMatchedOpeningInfo}
                  matchedLibraryCount={matchedLibraryCount}
                  activeMatchKeyword={activeMatchKeyword}
                  isMirroredMatch={isMirroredOpeningMatch}
                  positionHitsCount={positionSearchHits.length}
                  sourceMode={openingSourceMode}
                  onChangeSourceMode={setOpeningSourceMode}
                  privateTreeFolderId={privateTreeFolderId}
                  onChangePrivateTreeFolderId={setPrivateTreeFolderId}
                  libraryFolders={libraryFolders}
                  personalTreeStats={{
                    nodeCount: personalOpeningTree.nodeCount,
                    sourceGamesCount: personalOpeningTree.sourceGamesCount,
                  }}
                  personalMatchedNode={personalOpeningResult?.node ?? null}
                  isPersonalMirrored={personalOpeningResult?.isMirrored ?? false}
                  externalBooks={externalBooks}
                  externalMatchedMoves={externalOpeningResult.moves}
                  isExternalMirrored={externalOpeningResult.isMirrored}
                  externalMatchedBookNames={externalOpeningResult.matchedBookNames}
                  onMountExternalBookFiles={handleMountExternalBookFiles}
                  onRemoveExternalBook={handleRemoveExternalBook}
                  cloudBookEnabled={cloudBookEnabled}
                  onEnableCloudBook={() => setCloudBookEnabled(true)}
                  cloudBookStatus={cloudBookStatus}
                  cloudBookMoves={cloudBookMoves}
                  cloudBookMessage={cloudBookMessage}
                  onRefreshCloudBook={() => setCloudRefreshTick((t) => t + 1)}
                  onOpenSettingsModal={() => handleOpenModal('settings')}
                  onSelectOpeningMove={executeMoveOnBoard}
                  onHoverOpeningMove={setHoveredArrow}
                  onJumpToPly={(ply) => handleJumpPly(ply, false)}
                  onApplyOpeningPreset={handleApplyOpeningPreset}
                  onOpenMatchingLibrary={(keyword) => {
                    setInitialLibrarySearch(keyword.trim() || null);
                    setLibraryPositionSearchActive(false);
                    setActiveModal('library');
                  }}
                  onOpenPositionSearch={() => {
                    setInitialLibrarySearch(null);
                    setLibraryPositionSearchActive(true);
                    setActiveModal('library');
                  }}
                  masked={isStudySpoilerMasked}
                  onRevealMasked={
                    mistakeDrillState?.active ? undefined : handleToggleLectureSpoilerMask
                  }
                />
              ) : rightTab === 'moves' ? (
                <MoveList
                  mainMoves={mainMoves}
                  variationMoves={variationMoves}
                  branchOriginPly={branchOriginPly}
                  moveTree={studyMoveTree}
                  currentPly={currentPly}
                  metadata={metadata}
                  connectState={connectState}
                  onSelectPly={(ply, useVar) => handleJumpPly(ply, useVar)}
                  onSelectNode={handleSelectTreeNode}
                  onPromoteVariationToMain={() =>
                    handlePromoteVariationNode(studyMoveTree.activeNodeId, true)
                  }
                  onPromoteVariationNode={handlePromoteVariationNode}
                  onReorderVariationNode={handleReorderVariationNode}
                  onDeleteVariationNode={handleDeleteVariationNode}
                  onReturnToMainline={() => {
                    const nextTree = selectPlyInTree(
                      studyMoveTree,
                      branchOriginPly ?? 0,
                      true
                    );
                    applyStudyMoveTree(nextTree);
                  }}
                  onDiscardVariation={() => {
                    const tl = getActiveBranchTimeline(studyMoveTree);
                    const targetId =
                      tl.deepestVariationForkNodeId || tl.branchOriginNodeId;
                    if (targetId) {
                      handleDeleteVariationNode(targetId);
                    }
                  }}
                  onOpenGameInfo={() => setActiveModal('game-info')}
                  onUpdateMoveAnnotation={handleUpdateMoveAnnotation}
                  lectureSpoilerMask={lectureSpoilerMask}
                  onToggleLectureSpoilerMask={handleToggleLectureSpoilerMask}
                  onMirrorMoveTree={handleMirrorStudyTree}
                  onToggleFavorite={handleToggleCurrentFavorite}
                  onSaveToLibrary={handleSaveCurrentGame}
                  canSaveToLibrary={canSaveCurrentGame}
                  isExistingUserSave={isExistingUserSave}
                  isLibraryLinked={activeLibraryGameId != null}
                  onOpenOpeningTab={() => setRightTab('opening')}
                  onLoadSampleGame={handleLoadSample}
                  onOpenImportModal={() =>
                    handleOpenModal('fen-pgn', { importMode: 'fen-pgn' })
                  }
                  onOpenExportModal={() =>
                    handleOpenModal('fen-pgn', { ioTab: 'export' })
                  }
                  onOpenLibraryModal={() => handleOpenModal('library')}
                  onSyncNextExternalMove={handleSyncNextExternalMove}
                  onDisconnectExternal={handleDisconnectExternal}
                />
              ) : (
                <GameReviewPanel
                  moves={mainMoves}
                  currentPly={currentPly}
                  retryMistakePly={retryMistakePly}
                  retryFeedback={retryFeedback}
                  accuracyRed={reviewAccuracy.red}
                  accuracyBlack={reviewAccuracy.black}
                  reviewStatus={
                    engineStatus !== 'ready' && reviewRuntime?.status !== 'done'
                      ? 'unavailable'
                      : reviewRuntime?.status ?? 'idle'
                  }
                  reviewProgress={
                    reviewRuntime
                      ? {
                          done: reviewRuntime.donePlies,
                          total: reviewRuntime.totalPlies,
                          etaMs: reviewRuntime.etaMs ?? null,
                        }
                      : null
                  }
                  reviewProfile={gameReviewProfile}
                  phases={reviewRuntime?.report?.phases ?? null}
                  startEvalScore={
                    reviewRuntime?.status === 'done' &&
                    reviewRuntime.evals[0] &&
                    Number.isFinite(reviewRuntime.evals[0].redCp)
                      ? Number((reviewRuntime.evals[0].redCp / 100).toFixed(2))
                      : null
                  }
                  onChangeProfile={setGameReviewProfile}
                  onStartReview={handleStartGameReview}
                  onCancelReview={handleCancelGameReview}
                  onJumpPly={(ply) => handleJumpPly(ply, false)}
                  onStartRetryMistake={(mistakeMove) => {
                    const prevPly = Math.max(0, mistakeMove.ply - 1);
                    handleJumpPly(prevPly, false);
                    setRetryMistakePly(mistakeMove.ply);
                    if (
                      mistakeMove.bestFrom &&
                      mistakeMove.bestTo &&
                      mistakeMove.bestAlternative
                    ) {
                      setRetryTargetMove({
                        from: mistakeMove.bestFrom,
                        to: mistakeMove.bestTo,
                        notation: mistakeMove.bestAlternative,
                      });
                      setRetryFeedback(
                        `已回到第 ${mistakeMove.ply} 手失误前！请在左侧棋盘尝试走出正着（提示：${mistakeMove.bestAlternative}）`
                      );
                    }
                  }}
                  onDemoBestAlternative={handleDemoBestAlternative}
                  isMistakeSaved={isMistakeMoveSaved}
                  mistakeVaultUnmasteredCount={unmasteredMistakesCount}
                  onAddMistakeCard={handleAddMistakeCardFromReview}
                  onAddAllMistakesToVault={handleAddAllMistakesFromReview}
                  onStartMistakeVaultDrill={() => handleStartMistakeDrill()}
                  onLoadSampleGame={handleLoadSample}
                  onOpenImportModal={() =>
                    handleOpenModal('fen-pgn', { importMode: 'fen-pgn' })
                  }
                  masked={isStudySpoilerMasked}
                  onRevealMasked={
                    mistakeDrillState?.active ? undefined : handleToggleLectureSpoilerMask
                  }
                />
              )}
            </div>
          ) : null}
        </aside>
      </main>

      {statusMessage ? (
        <div className="px-4 py-1 text-xs xq-text-secondary border-t xq-border bg-[var(--xq-bg-elevated)] truncate">
          {statusMessage}
        </div>
      ) : null}

      {/* ==================== 4. 底栏 Status ==================== */}
      <StatusBar
        workspace={workspace}
        isAnalyzing={workspace === 'study' && engineStatus === 'ready' && isAnalyzing}
        compareMode={compareMode && bothEnginesReady}
        primaryEngineName={engineLabel || '主引擎'}
        secondaryEngineName={compareMode ? secondaryEngineName : ''}
        engineThreads={threadCount > 0 ? threadCount : undefined}
        engineHashMb={hashCount > 0 ? hashCount : undefined}
        turn={turn}
        currentPly={currentPly}
        totalPlies={activeMovesList.length}
        inCheckCamp={inCheckCamp}
        terminalOutcome={effectiveTerminal}
        illegalMoveWarning={illegalMoveWarning}
        isVariationActive={!!variationMoves}
        isLectureMasked={isStudySpoilerMasked}
        advantageSummary={materialStats.advantageSummary}
        playOpponentMode={playOpponentMode}
        playHumanCamp={playHumanCamp}
        setupTurn={setupTurn}
        setupPiecesCount={pieces.length}
        setupValid={setupValidation.isValid}
      />

      {/* ==================== 5. 全局对话框套件 ==================== */}
      <DialogsModalSuite
        activeModal={activeModal}
        importTab={importTab}
        ioTab={exportTab}
        appTheme={appTheme}
        fontScale={fontScale}
        soundEnabled={soundEnabled}
        boardTheme={boardTheme}
        craftStyle={craftStyle}
        useTraditionalChar={useTraditionalChar}
        showBoardCoordinates={showBoardCoordinates}
        multiPvCount={multiPvCount}
        engineDepth={engineDepth}
        engineStatus={engineStatus}
        installProgress={installProgress}
        installProgressMessage={installProgressMessage}
        engineLabel={engineLabel}
        connectState={connectState}
        currentFen={piecesToFen(pieces, workspace === 'setup' ? setupTurn : turn)}
        currentPgn={
          exportedPgn ||
          (workspace === 'study'
            ? formatMoveTreeToPgn(
                exportMetadata,
                studyMoveTree,
                startFenFromSession(activeMovesList, sessionStartPieces, sessionStartTurn),
                true,
                true
              )
            : formatGameToPgn(
                exportMetadata,
                activeMovesList,
                startFenFromSession(activeMovesList, sessionStartPieces, sessionStartTurn),
                false
              ))
        }
        exportBaseFen={startFenFromSession(
          activeMovesList,
          sessionStartPieces,
          sessionStartTurn
        )}
        exportMoves={activeMovesList}
        exportMoveTree={workspace === 'study' ? studyMoveTree : undefined}
        moves={activeMovesList}
        baseFen={startFenFromSession(activeMovesList, sessionStartPieces, sessionStartTurn)}
        exportCurrentPieces={pieces}
        exportCurrentTurn={turn}
        exportCurrentPly={currentPly}
        exportFlipped={flipped}
        exportAnnotations={boardAnnotations}
        onSaveCurrentGame={handleSaveCurrentGame}
        canSaveCurrentGame={canSaveCurrentGame}
        isExistingUserSave={isExistingUserSave}
        threads={engineThreads}
        hashMb={engineHashMb}
        secondaryEnginePath={secondaryEnginePath}
        secondaryEngineName={secondaryEngineName}
        engineFullName={engineFullName}
        compareMode={compareMode}
        onToggleCompareMode={() => {
          if (compareMode) {
            setCompareMode(false);
          } else if (bothEnginesReady) {
            setCompareMode(true);
          } else {
            setStatusMessage('双引擎对照需要主引擎与已启动的第二引擎');
          }
        }}
        onChangeThreads={setEngineThreads}
        onChangeHashMb={setEngineHashMb}
        onPickSecondaryEngine={handlePickSecondaryEngine}
        onClearSecondaryEngine={() => {
          setCompareMode(false);
          setSecondaryStarted(false);
          setSecondaryEnginePath('');
          void stopSecondaryEngine().catch(() => {});
        }}
        externalBooks={externalBooks}
        onMountExternalBookFiles={handleMountExternalBookFiles}
        onRemoveExternalBook={handleRemoveExternalBook}
        cloudBookEnabled={cloudBookEnabled}
        onChangeCloudBookEnabled={setCloudBookEnabled}
        cloudBookEndpoint={cloudBookEndpoint}
        onChangeCloudBookEndpoint={setCloudBookEndpoint}
        onDownloadLibraryPgn={(id) => {
          const item = libraryGames.find((g) => g.id === id);
          if (item) {
            handleExportLibraryGame(item);
            return;
          }
          const n = Number(id);
          if (!Number.isFinite(n) || n <= 0) return;
          void gamesExportPgn([n]).then((text) => {
            if (text) downloadTextFile(`game-${n}.pgn`, text);
            else setStatusMessage('无法导出该棋谱');
          });
        }}
        onExportLibraryGame={handleExportLibraryGame}
        onPullConnectMove={async () => {
          const events = await connectPoll();
          const hit = events.find((ev) => ev.uci || ev.fen);
          if (!hit) return '等待新着';
          const ok = await applyConnectEvent({
            uci: hit.uci || undefined,
            fen: hit.fen || undefined,
            message: hit.message || undefined,
          });
          return ok ? '已拉入一手' : '等待新着';
        }}
        metadata={activeModal === 'game-info' ? metadata : exportMetadata}
        libraryGames={libraryGames}
        libraryFolders={libraryFolders}
        mistakeCards={mistakeCards}
        initialLibrarySearch={initialLibrarySearch}
        positionSearchHits={positionSearchHits}
        positionSearchActive={libraryPositionSearchActive}
        onTogglePositionSearchMode={setLibraryPositionSearchActive}
        onLoadLibraryGameAtHit={handleLoadLibraryGameAtHit}
        onClose={() => setActiveModal(null)}
        onSwitchWorkspace={handleSwitchWorkspace}
        onOpenModal={handleOpenModal}
        onToggleLectureSpoilerMask={handleToggleLectureSpoilerMask}
        onMirrorStudyTree={handleMirrorStudyTree}
        onApplyFen={handleApplyFen}
        onApplyPgn={handleApplyPgn}
        onApplyParsedImportSession={handleApplyParsedImportSession}
        onRestoreLibraryBackup={handleRestoreLibraryBackup}
        onBatchImportLibraryFiles={handleBatchImportLibraryFiles}
        onCreateLibraryFolder={handleCreateLibraryFolder}
        onRenameLibraryFolder={handleRenameLibraryFolder}
        onDeleteLibraryFolder={handleDeleteLibraryFolder}
        onToggleGameFolder={handleToggleGameFolder}
        onUpdateGameTags={handleUpdateGameTags}
        onStartMistakeDrill={handleStartMistakeDrill}
        onDeleteMistakeCard={handleDeleteMistakeCard}
        onSaveMetadata={setMetadata}
        onLoadLibraryGame={handleLoadLibraryGame}
        onToggleLibraryFavorite={(id) => {
          const cur = libraryGames.find((g) => g.id === id);
          const nextFav = !(cur?.isFavorite ?? false);
          if (isBuiltinGameId(id)) {
            const overrides = readBuiltinLibraryOverrides();
            overrides[id] = { ...(overrides[id] || {}), isFavorite: nextFav };
            writeBuiltinLibraryOverrides(overrides);
            setBuiltinRev((r) => r + 1);
          } else if (isTauriRuntime() && /^\d+$/.test(id)) {
            const n = Number(id);
            setSqliteGames((prev) =>
              prev.map((g) => (g.id === id ? { ...g, isFavorite: nextFav } : g))
            );
            void gamesSetPinned(n, nextFav)
              .then(() => refreshLibrary())
              .catch(() => undefined);
          } else {
            setLocalFallbackUserGames((prev) =>
              prev.map((g) => (g.id === id ? { ...g, isFavorite: nextFav } : g))
            );
          }
          if (id === activeLibraryGameId) {
            setMetadata((prev) => ({ ...prev, isFavorite: nextFav }));
          }
        }}
        onDeleteLibraryGame={(id) => {
          if (isBuiltinGameId(id)) {
            const overrides = readBuiltinLibraryOverrides();
            overrides[id] = { ...(overrides[id] || {}), deleted: true };
            writeBuiltinLibraryOverrides(overrides);
            setBuiltinRev((r) => r + 1);
          } else if (isTauriRuntime() && /^\d+$/.test(id)) {
            const n = Number(id);
            setSqliteGames((prev) => prev.filter((g) => g.id !== id));
            void gamesDelete(n).catch(() => undefined);
          } else {
            setLocalFallbackUserGames((prev) => prev.filter((g) => g.id !== id));
          }
          if (id === activeLibraryGameId) {
            setActiveLibraryGameId(null);
            setMetadata((prev) => ({ ...prev, isFavorite: false }));
          }
        }}
        onChangeAppTheme={setAppTheme}
        onChangeFontScale={setFontScale}
        onChangeSoundEnabled={setSoundEnabled}
        onChangeBoardTheme={setBoardTheme}
        onChangeCraftStyle={setCraftStyle}
        onChangeUseTraditionalChar={setUseTraditionalChar}
        onChangeShowBoardCoordinates={setShowBoardCoordinates}
        onChangeMultiPvCount={setMultiPvCount}
        onChangeEngineDepth={setEngineDepth}
        onInstallEngine={handleInstallEngine}
        onPickLocalEngine={handlePickLocalEngine}
        onResetEngineMissing={handleResetEngineMissing}
        onUpdateConnectState={(next) => {
          setConnectState(next);
          if (next.connected) {
            setWorkspace('study');
            if (next.autoAnalyze) {
              setIsAnalyzing(true);
            }
          }
          if (!next.connected) {
            pendingConnectRef.current = [];
          }
        }}
        onTriggerHint={handleTriggerHint}
        onStatus={setStatusMessage}
        isAnalyzing={isAnalyzing}
        workspace={workspace}
        onToggleLiveAnalysis={() => {
          if (workspace !== 'study') {
            setStatusMessage('请在「拆棋复盘」中使用实时分析');
            return;
          }
          if (engineStatus !== 'ready') {
            setStatusMessage('引擎未就绪，无法开始分析');
            return;
          }
          if (reviewRuntime?.status === 'running') {
            setStatusMessage('棋谱分析进行中，请先取消');
            return;
          }
          setIsAnalyzing((prev) => !prev);
        }}
        onStartGameReview={openGameReviewAndStart}
        onAnalyzeThisGame={handleAnalyzeThisGame}
      />
    </div>
  );
}
