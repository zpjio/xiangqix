/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Award,
  ArrowRightCircle,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Clock,
  Flag,
  Pause,
  Play,
  Scale,
  Swords,
} from 'lucide-react';
import { Board } from './components/Board';
import { BoardNav } from './components/BoardNav';
import { ChallengeWorkbench } from './components/ChallengeWorkbench';
import { DialogsModalSuite } from './components/DialogsModalSuite';
import { EnginePanel } from './components/EnginePanel';
import { EvalBar } from './components/EvalBar';
import { GameReviewPanel } from './components/GameReviewPanel';
import { MoveList } from './components/MoveList';
import { OpeningBookPanel, type DrillGuard } from './components/OpeningBookPanel';
import { PlayerSeatBar } from './components/PlayerSeatBar';
import { SetupWorkbench } from './components/SetupWorkbench';
import { StatusBar } from './components/StatusBar';
import { Titlebar } from './components/Titlebar';
import {
  CHESS_CLOCK_PRESETS,
  INITIAL_FEN,
  PIECE_QUOTA_BY_TYPE,
  accuracyFromQualities,
} from './constants/xiangqiConstants';
import { CLASSICAL_CHALLENGES } from './data/catalogRegistry';
import {
  ActiveModalId,
  AppTheme,
  BoardAnnotationSnapshot,
  BoardTheme,
  Camp,
  EngineInstallStatus,
  EngineSearchMode,
  EngineSkillTier,
  ExternalConnectState,
  FontScale,
  FontScheme,
  CheckAttackLine,
  CheckSealEffect,
  ChessClockPresetId,
  DrawRuleStatus,
  GameMetadata,
  GameTerminalState,
  HandicapType,
  ImpactEffect,
  LibraryGameItem,
  MoveNag,
  MoveQuality,
  MoveRecord,
  MultiPVArrow,
  MultiPVLine,
  Piece,
  PieceCraftStyle,
  PieceType,
  PlayOpponentMode,
  Position,
  ParsedImportSession,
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
  evaluateBoardScore,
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
  parsePgnTextToSession,
  piecesToFen,
  playCheckChimeSound,
  playCheckmateGongSound,
  playInvalidWarningSound,
  playWoodClackSound,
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
  analyzeFen,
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
} from './engineBridge';
import {
  cancelEngineQuietly,
  lossForMove,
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
  loadSolvedChallengeIds,
  loadStudySnapshot,
  saveSolvedChallengeIds,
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

function isPristineStandardStart(board: Piece[], moveCount: number, side: Camp): boolean {
  if (moveCount > 0 || side !== 'red' || board.length !== 32) return false;
  return piecesToFen(board, 'red').split(' ')[0] === INITIAL_FEN.split(' ')[0];
}

function gameRecordToLibraryItem(rec: GameRecord): LibraryGameItem {
  const resultRaw = (rec.result || '*').trim();
  let result: LibraryGameItem['result'] = '和棋';
  if (resultRaw === '1-0' || resultRaw.includes('红')) result = '红胜';
  else if (resultRaw === '0-1' || resultRaw.includes('黑')) result = '黑胜';
  else if (resultRaw === '1/2-1/2' || resultRaw.includes('和')) result = '和棋';
  const opening = rec.headers?.Opening || rec.headers?.opening || '';
  const movesData = (rec.movesUci || '')
    .split(/\s+/)
    .map((uci) => uci.trim())
    .filter(Boolean)
    .map((uci) => {
      const parsed = parseUciMove(uci);
      return parsed ? { from: parsed.from, to: parsed.to } : null;
    })
    .filter((m): m is { from: Position; to: Position } => m !== null);
  return {
    id: String(rec.id),
    redPlayer: rec.red || '红方',
    blackPlayer: rec.black || '黑方',
    event: rec.event || '未命名对局',
    date: rec.date || '',
    result,
    opening,
    pliesCount: rec.plyCount ?? 0,
    accuracyRed: 0,
    accuracyBlack: 0,
    isFavorite: Boolean(rec.pinned),
    category: rec.source === 'history' ? 'recent' : 'master',
    fen: rec.startFen || undefined,
    baseFen: rec.startFen || undefined,
    movesData: movesData.length ? movesData : undefined,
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
  const [mainMoves, setMainMoves] = useState<MoveRecord[]>(
    () => initialShareParsed.session?.moves ?? bootStudy?.mainMoves ?? []
  );
  const [variationMoves, setVariationMoves] = useState<MoveRecord[] | null>(
    () => (initialShareParsed.session ? null : bootStudy?.variationMoves ?? null)
  );
  const [branchOriginPly, setBranchOriginPly] = useState<number | null>(
    () => (initialShareParsed.session ? null : bootStudy?.branchOriginPly ?? null)
  );
  const [currentPly, setCurrentPly] = useState<number>(
    () => initialShareParsed.session?.ply ?? bootStudy?.ply ?? 0
  );
  const [pieces, setPieces] = useState<Piece[]>(
    () =>
      initialShareParsed.session?.currentPieces ?? bootStudy?.pieces ?? createInitialPieces()
  );
  const [sessionStartPieces, setSessionStartPieces] = useState<Piece[]>(
    () =>
      initialShareParsed.session?.basePieces ?? bootStudy?.basePieces ?? createInitialPieces()
  );
  const [sessionStartTurn, setSessionStartTurn] = useState<Camp>(
    () => initialShareParsed.session?.baseTurn ?? bootStudy?.baseTurn ?? 'red'
  );
  const [turn, setTurn] = useState<Camp>(
    () => initialShareParsed.session?.currentTurn ?? bootStudy?.turn ?? 'red'
  );
  const [selectedPieceId, setSelectedPieceId] = useState<string | null>(null);
  const [legalTargets, setLegalTargets] = useState<Position[]>([]);
  const [impactEffect, setImpactEffect] = useState<ImpactEffect | null>(null);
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
  const [sessionStoreId, setSessionStoreId] = useState<number | null>(
    () => (initialShareParsed.session ? null : bootStudy?.activeLibraryGameId ?? null)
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
        const rows = await gamesList({ limit: 200 });
        if (!cancelled) setLibraryGames(rows.map(gameRecordToLibraryItem));
      } catch {
        if (!cancelled) setLibraryGames([]);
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

  // 古谱残局闯关状态
  const [selectedChallengeId, setSelectedChallengeId] = useState<string>(
    CLASSICAL_CHALLENGES[0].id
  );
  const [challengeStatusBanner, setChallengeStatusBanner] = useState<string | null>(null);

  // 对弈实战（人机自选执红/执黑、本地双人、传统让子）、手工终局（认输/议和/判和/超时）与包干加秒棋钟状态
  const [playOpponentMode, setPlayOpponentMode] = useState<PlayOpponentMode>('ai');
  const [playHumanCamp, setPlayHumanCamp] = useState<Camp>('red');
  const [handicap, setHandicap] = useState<HandicapType>('even');
  const [skillTier, setSkillTier] = useState<EngineSkillTier>('grandmaster');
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
    (mode: PlayOpponentMode, humanCamp: Camp, targetHandicap: HandicapType) => {
      const aiCamp: Camp | null =
        mode === 'ai' ? (humanCamp === 'red' ? 'black' : 'red') : null;
      const concededBy: Camp = mode === 'ai' && humanCamp === 'black' ? 'red' : 'black';
      const baseTurn: Camp = targetHandicap === 'move-first' ? 'black' : 'red';
      return {
        aiCamp,
        concededBy,
        baseTurn,
        createBasePieces: () => createInitialPieces(targetHandicap, concededBy),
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
  const [libraryGames, setLibraryGames] = useState<LibraryGameItem[]>([]);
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
  const [openingDrillActive, setOpeningDrillActive] = useState(false);
  const [solvedChallengeIds, setSolvedChallengeIds] = useState<string[]>(() => loadSolvedChallengeIds());
  const drillGuardRef = useRef<DrillGuard | null>(null);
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

  const handleOpenModal = useCallback(
    (id: ActiveModalId, opts?: { importMode?: 'fen-pgn' | 'image'; ioTab?: 'import' | 'export' }) => {
      if (id === 'fen-pgn') {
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
    try {
      const rows = await gamesList({ limit: 200 });
      setLibraryGames(rows.map(gameRecordToLibraryItem));
    } catch {
      setLibraryGames([]);
    }
  }, []);

  const handleApplyPgn = useCallback(async (text: string): Promise<boolean> => {
    cancelActiveGameReview();
    setReviewRuntime(null);
    setReviewAccuracy({ red: null, black: null });
    const local = parsePgnTextToSession(text);
    if (local && (local.moves.length > 0 || local.basePieces.length > 0)) {
      const endPieces = local.moves.length ? local.finalPieces : local.basePieces;
      const endTurn = local.moves.length ? local.finalTurn : local.baseTurn;
      setPieces(endPieces);
      setTurn(endTurn);
      setMainMoves(local.moves);
      setVariationMoves(null);
      setBranchOriginPly(null);
      setCurrentPly(local.moves.length);
      setSessionStoreId(null);
      rememberSessionStart(local.basePieces, local.baseTurn);
      setWorkspace('study');
      setIsAnalyzing(false);
      setReviewRuntime(null);
      setManualTerminalOutcome(null);
      setDismissedDrawClaimKey(null);
      setMetadata((prev) => ({
        ...prev,
        redPlayer: local.metadata.redPlayer || prev.redPlayer,
        blackPlayer: local.metadata.blackPlayer || prev.blackPlayer,
        event: local.metadata.event || prev.event,
        date: local.metadata.date || prev.date,
        opening: local.metadata.opening || prev.opening,
        result: local.metadata.result || prev.result,
        isFavorite: false,
      }));
      setStatusMessage(
        local.moves.length ? `已载入 PGN · ${local.moves.length} 手` : '已载入 PGN 局面'
      );
      return true;
    }
    if (!isTauriRuntime()) {
      setStatusMessage('PGN 无法按中文记谱解析，浏览器预览也不能走宿主解析');
      return false;
    }
    const parsed = await parsePgn(text);
    if (!parsed || !parsed.moves?.length) {
      // Allow FEN-only PGN
      if (parsed?.startFen) {
        const fenParsed = parseFenToPieces(parsed.startFen);
        if (fenParsed) {
          setPieces(fenParsed.pieces);
          setTurn(fenParsed.turn);
          setMainMoves([]);
          setVariationMoves(null);
          setBranchOriginPly(null);
          setCurrentPly(0);
          setSessionStoreId(null);
          rememberSessionStart(fenParsed.pieces, fenParsed.turn);
          return true;
        }
      }
      return false;
    }
    const startFen =
      parsed.startFen ||
      'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1';
    const rebuilt = await uciMovesToRecords(startFen, parsed.moves);
    if (!rebuilt) {
      setStatusMessage('PGN 着法无法按宿主棋规重放');
      return false;
    }
    setPieces(rebuilt.pieces);
    setTurn(rebuilt.turn);
    setMainMoves(rebuilt.moves);
    setVariationMoves(null);
    setBranchOriginPly(null);
    setCurrentPly(rebuilt.moves.length);
    setSessionStoreId(null);
    rememberSessionStart(rebuilt.startPieces, campFromFen(startFen));
    setWorkspace('study');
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
  }, [rememberSessionStart, cancelActiveGameReview]);

  /** Local file import (.pgn/.xqf/.fen) → 复盘分析, reusing the parsed session. */
  const handleApplyParsedImportSession = useCallback(
    (session: ParsedImportSession) => {
      cancelActiveGameReview();
      setReviewRuntime(null);
      setReviewAccuracy({ red: null, black: null });
      const hasMoves = session.moves.length > 0;
      setPieces(hasMoves ? session.finalPieces : session.basePieces);
      setTurn(hasMoves ? session.finalTurn : session.baseTurn);
      setMainMoves(session.moves);
      setVariationMoves(null);
      setBranchOriginPly(null);
      setCurrentPly(session.moves.length);
      setSessionStoreId(null);
      rememberSessionStart(session.basePieces, session.baseTurn);
      setWorkspace('study');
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
      const label =
        session.format === 'xqf' ? 'XQF' : session.format === 'fen' ? 'FEN' : 'PGN';
      setStatusMessage(
        hasMoves
          ? `已从 ${label} 导入 · ${session.moves.length} 手`
          : `已从 ${label} 导入局面`
      );
      if (session.warning) setStatusMessage(session.warning);
    },
    [rememberSessionStart, cancelActiveGameReview]
  );

  /** Restore a JSON library backup into Rust/SQLite (merge by id, or replace). */
  const handleRestoreLibraryBackup = useCallback(
    async (
      incoming: LibraryGameItem[],
      strategy: 'merge' | 'replace'
    ): Promise<{ addedCount: number; updatedCount: number }> => {
      const pgnResult = (r: LibraryGameItem['result']) =>
        r === '红胜' ? '1-0' : r === '黑胜' ? '0-1' : r === '和棋' ? '1/2-1/2' : '*';
      const toPayload = (item: LibraryGameItem, id: number | null) => ({
        id,
        source:
          item.category === 'recent'
            ? ('history' as const)
            : ('library' as const),
        origin: item.category,
        pinned: item.isFavorite,
        red: item.redPlayer,
        black: item.blackPlayer,
        event: item.event,
        date: item.date,
        result: pgnResult(item.result),
        startFen: item.baseFen || item.fen || undefined,
        movesUci: (item.movesData ?? []).map((m) => moveToUci(m.from, m.to)),
        headers: item.opening ? { Opening: item.opening } : undefined,
      });

      let addedCount = 0;
      let updatedCount = 0;
      const current = await gamesList({});

      if (strategy === 'replace') {
        for (const rec of current) {
          await gamesDelete(rec.id);
        }
        for (const item of incoming) {
          const saved = await gamesUpsert(toPayload(item, null));
          if (saved) addedCount++;
        }
      } else {
        // Merge dedupe key: 棋手/赛事/日期/结果/手数。数值 id 只在同一安装内
        // 稳定，跨机器直接按 id 合并会覆盖到无关对局，因此不用 id。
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
          const key = keyOf({
            red: item.redPlayer,
            black: item.blackPlayer,
            date: item.date,
            event: item.event,
            result: pgnResult(item.result),
            plyCount: item.movesData?.length ?? item.pliesCount,
          });
          const match = byKey.get(key);
          const saved = await gamesUpsert(toPayload(item, match ? match.id : null));
          if (!saved) continue;
          if (match) updatedCount++;
          else addedCount++;
        }
      }
      await refreshLibrary();
      return { addedCount, updatedCount };
    },
    [refreshLibrary]
  );

  const handleLoadLibraryGame = useCallback(
    (game: LibraryGameItem) => {
      cancelActiveGameReview();
      setReviewRuntime(null);
      setReviewAccuracy({ red: null, black: null });
      void (async () => {
        setWorkspace('study');
        setVariationMoves(null);
        setBranchOriginPly(null);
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

        const n = Number(game.id);
        if (Number.isFinite(n) && n > 0) {
          const rec = await gamesGet(n);
          if (rec) {
            const ucis = (rec.movesUci || '')
              .split(/\s+/)
              .map((s) => s.trim())
              .filter(Boolean);
            const startFen =
              rec.startFen ||
              'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1';
            if (ucis.length) {
              const rebuilt = await uciMovesToRecords(startFen, ucis);
              if (rebuilt) {
                setPieces(rebuilt.pieces);
                setTurn(rebuilt.turn);
                setMainMoves(rebuilt.moves);
                setCurrentPly(rebuilt.moves.length);
                setSessionStoreId(rec.id);
                rememberSessionStart(rebuilt.startPieces, campFromFen(startFen));
                setStatusMessage(`已打开库中对局 #${rec.id}`);
                return;
              }
            }
            const fenParsed = parseFenToPieces(startFen);
            if (fenParsed) {
              setPieces(fenParsed.pieces);
              setTurn(fenParsed.turn);
              setMainMoves([]);
              setCurrentPly(0);
              setSessionStoreId(rec.id);
              rememberSessionStart(fenParsed.pieces, fenParsed.turn);
              setStatusMessage(`已打开库中局面 #${rec.id}`);
              return;
            }
          }
        }

        if (game.fen) {
          const fenParsed = parseFenToPieces(game.fen);
          if (fenParsed) {
            setPieces(fenParsed.pieces);
            setTurn(fenParsed.turn);
            setMainMoves([]);
            setCurrentPly(0);
            setSessionStoreId(null);
            rememberSessionStart(fenParsed.pieces, fenParsed.turn);
            setStatusMessage('已载入局面 FEN');
            return;
          }
        }

        setStatusMessage('该条目无可用着法或 FEN，无法载入');
      })();
    },
    [rememberSessionStart, cancelActiveGameReview]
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

  const currentChallenge = useMemo(
    () =>
      CLASSICAL_CHALLENGES.find((c) => c.id === selectedChallengeId) ||
      CLASSICAL_CHALLENGES[0],
    [selectedChallengeId]
  );

  // 无吃子计数与重复局面检测（供可判和提示与状态栏展示）
  const drawRuleStatus = useMemo<DrawRuleStatus | null>(() => {
    if (workspace === 'setup') return null;
    const playCfg =
      workspace === 'play'
        ? getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap)
        : null;
    const basePiecesForDraw =
      workspace === 'challenge'
        ? currentChallenge.pieces()
        : playCfg
        ? playCfg.createBasePieces()
        : workspace === 'opening'
        ? createInitialPieces('even')
        : sessionStartPieces;
    const baseTurnForDraw: Camp =
      workspace === 'challenge'
        ? currentChallenge.initialTurn
        : playCfg
        ? playCfg.baseTurn
        : workspace === 'opening'
        ? 'red'
        : sessionStartTurn;
    return computeDrawRuleStatus(basePiecesForDraw, baseTurnForDraw, activeMovesList, currentPly);
  }, [
    workspace,
    getPlaySetupConfig,
    playOpponentMode,
    playHumanCamp,
    handicap,
    currentChallenge,
    sessionStartPieces,
    sessionStartTurn,
    activeMovesList,
    currentPly,
  ]);

  // 达到自然限着/三次重复/死和，或出现单方长将违例时给出顶部提示
  const drawClaimPrompt = useMemo(() => {
    if (!drawRuleStatus || effectiveTerminal || openingDrillActive || workspace === 'setup') {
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
    openingDrillActive,
    workspace,
    currentPly,
    dismissedDrawClaimKey,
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
      activeLibraryGameId: sessionStoreId,
      flipped,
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
      sessionStoreId,
      flipped,
    ]
  );

  const applyStudySnapshot = useCallback((snap: StudySnapshot | null) => {
    if (!snap) {
      const init = createInitialPieces();
      setPieces(init);
      setSessionStartPieces(init.map((p) => ({ ...p })));
      setSessionStartTurn('red');
      setTurn('red');
      setMainMoves([]);
      setVariationMoves(null);
      setBranchOriginPly(null);
      setCurrentPly(0);
      setSessionStoreId(null);
      setFlipped(false);
      return;
    }
    setPieces(snap.pieces.map((p) => ({ ...p })));
    setSessionStartPieces(snap.basePieces.map((p) => ({ ...p })));
    setSessionStartTurn(snap.baseTurn);
    setTurn(snap.turn);
    setMainMoves(snap.mainMoves);
    setVariationMoves(snap.variationMoves);
    setBranchOriginPly(snap.branchOriginPly);
    setCurrentPly(snap.ply);
    setMetadata(snap.metadata);
    setSessionStoreId(snap.activeLibraryGameId);
    setFlipped(snap.flipped);
  }, []);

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

  // ==================== 4. 切换工作空间与载入古谱/让子对局 ====================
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
      setTerminalOutcome(null);
      setTerminalDismissed(false);
      setCheckSealEffect(null);
      setCheckAttackLines([]);
      setOpeningDrillActive(false);
      setManualTerminalOutcome(null);
      setDismissedDrawClaimKey(null);
      setPlayActionNotice(null);
      setIllegalMoveWarning(null);
      resetClocksForPreset();

      if (nextWs === 'study') {
        applyStudySnapshot(loadStudySnapshot());
        setIsAnalyzing(false);
        setReviewRuntime(null);
      } else if (nextWs === 'opening') {
        const init = createInitialPieces();
        setPieces(init);
        setMainMoves([]);
        setVariationMoves(null);
        setBranchOriginPly(null);
        setCurrentPly(0);
        setTurn('red');
        setIsAnalyzing(false);
        setReviewRuntime(null);
        rememberSessionStart(init, 'red');
      } else if (nextWs === 'challenge') {
        const ch = CLASSICAL_CHALLENGES[0];
        setSelectedChallengeId(ch.id);
        setPieces(ch.pieces());
        setMainMoves([]);
        setVariationMoves(null);
        setCurrentPly(0);
        setTurn(ch.initialTurn);
        setChallengeStatusBanner(`破局目标：${ch.objective}`);
        setIsAnalyzing(false);
        botSearchGenRef.current += 1;
        setIsBotThinking(false);
        pendingEngineReplyRef.current = ch.initialTurn === 'black';
        rememberSessionStart(ch.pieces(), ch.initialTurn);
      } else if (nextWs === 'play') {
        const cfg = getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap);
        const initP = cfg.createBasePieces();
        setPieces(initP);
        setMainMoves([]);
        setVariationMoves(null);
        setCurrentPly(0);
        setTurn(cfg.baseTurn);
        setFlipped(playOpponentMode === 'ai' && playHumanCamp === 'black');
        rememberSessionStart(initP, cfg.baseTurn);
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
      rememberSessionStart,
      workspace,
      captureStudy,
      applyStudySnapshot,
      resetClocksForPreset,
      getPlaySetupConfig,
      playOpponentMode,
      playHumanCamp,
    ]
  );

  const handleSelectChallenge = (chId: string) => {
    const ch = CLASSICAL_CHALLENGES.find((c) => c.id === chId);
    if (!ch) return;
    cancelActiveGameReview();
    setReviewRuntime(null);
    setReviewAccuracy({ red: null, black: null });
    setSelectedChallengeId(ch.id);
    const start = ch.pieces();
    setPieces(start);
    setMainMoves([]);
    setVariationMoves(null);
    setCurrentPly(0);
    setTurn(ch.initialTurn);
    rememberSessionStart(start, ch.initialTurn);
    setHintArrow(null);
    setChallengeStatusBanner(`破局目标：${ch.objective}`);
    botSearchGenRef.current += 1;
    setIsBotThinking(false);
    setTerminalOutcome(null);
    setTerminalDismissed(false);
    setManualTerminalOutcome(null);
    setDismissedDrawClaimKey(null);
    setPlayActionNotice(null);
    pendingEngineReplyRef.current = ch.initialTurn === 'black';
  };

  const handleStartPlayGame = useCallback(
    (
      newMode: PlayOpponentMode,
      newHumanCamp: Camp,
      newHandicap: HandicapType,
      newTier: EngineSkillTier
    ) => {
      cancelActiveGameReview();
      setReviewRuntime(null);
      setReviewAccuracy({ red: null, black: null });
      setPlayOpponentMode(newMode);
      setPlayHumanCamp(newHumanCamp);
      setHandicap(newHandicap);
      setSkillTier(newTier);
      const cfg = getPlaySetupConfig(newMode, newHumanCamp, newHandicap);
      const initP = cfg.createBasePieces();
      setPieces(initP);
      setMainMoves([]);
      setVariationMoves(null);
      setCurrentPly(0);
      setTurn(cfg.baseTurn);
      setFlipped(newMode === 'ai' && newHumanCamp === 'black');
      rememberSessionStart(initP, cfg.baseTurn);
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
    [cancelActiveGameReview, getPlaySetupConfig, rememberSessionStart, resetClocksForPreset]
  );

  // ==================== 5. 跳手、无感内联分支走子与人机/古谱自动应手 ====================
  const handleJumpPly = useCallback(
    (targetPly: number, useVariation?: boolean) => {
      const onVariation =
        useVariation === true
          ? true
          : useVariation === false
            ? false
            : !!variationMoves;
      if (!onVariation && variationMoves) {
        setVariationMoves(null);
        setBranchOriginPly(null);
      }
      const list = onVariation && variationMoves ? variationMoves : mainMoves;
      const clamped = Math.max(0, Math.min(list.length, targetPly));
      botSearchGenRef.current += 1;
      setIsBotThinking(false);
      setCurrentPly(clamped);
      setSelectedPieceId(null);
      setHintArrow(null);
      setTerminalDismissed(false);
      setManualTerminalOutcome(null);
      setDismissedDrawClaimKey(null);

      if (clamped === 0) {
        if (workspace === 'challenge') {
          setPieces(currentChallenge.pieces());
          setTurn(currentChallenge.initialTurn);
        } else if (workspace === 'play') {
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
      variationMoves,
      mainMoves,
      workspace,
      currentChallenge,
      handicap,
      getPlaySetupConfig,
      playOpponentMode,
      playHumanCamp,
      sessionStartPieces,
      sessionStartTurn,
    ]
  );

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
    if (workspace !== 'play' && workspace !== 'challenge') return;
    const botCampForWs: Camp | null =
      workspace === 'play'
        ? getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap).aiCamp
        : 'black';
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

      // 真实引擎定性：仅当走前的实时分析对该局面仍新鲜时挂起待定性，
      // 等走后局面的 top1 评估到达后用 lossForMove/qualityFromLoss 判定；
      // 引擎未在分析则不留徽标，不做静态子力分假定性。
      // 读 ref 镜像而非 state，保持本回调身份稳定（见 liveAnalysisRef 注释）。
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

      setPieces(nextPieces);
      setSelectedPieceId(null);
      setLegalTargets([]);
      setHintArrow(null);
      const nextTurn: Camp = moving.camp === 'red' ? 'black' : 'red';
      setTurn(nextTurn);
      setCurrentPly(nextPly);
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

      // 在「研习复盘」模式下：若在中途历史手走了不同于主谱的棋，自动生成无感内联推演支线！
      let recordsAfterPlayerMove: MoveRecord[];
      if (workspace === 'study') {
        const existingMainMove = mainMoves[currentPly];
        const isSameAsMain =
          existingMainMove &&
          existingMainMove.from.row === from.row &&
          existingMainMove.from.col === from.col &&
          existingMainMove.to.row === to.row &&
          existingMainMove.to.col === to.col;

        if (isSameAsMain && !variationMoves) {
          // 沿主线继续前进
          recordsAfterPlayerMove = mainMoves.slice(0, nextPly);
        } else if (currentPly < mainMoves.length || variationMoves) {
          const baseList = variationMoves || mainMoves;
          const origin = branchOriginPly ?? currentPly;
          const nextVar = [...baseList.slice(0, currentPly), newRecord];
          setBranchOriginPly(origin);
          setVariationMoves(nextVar);
          recordsAfterPlayerMove = nextVar;
        } else {
          cancelActiveGameReview();
          setReviewRuntime(null);
          setReviewAccuracy({ red: null, black: null });
          const nextMain = [...mainMoves, newRecord];
          setMainMoves(nextMain);
          recordsAfterPlayerMove = nextMain;
        }
      } else {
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

      if (workspace === 'challenge' && nextPly === 1 && moving.camp === 'red') {
        const hm = currentChallenge.hintMove;
        const matchesHint =
          from.row === hm.from.row &&
          from.col === hm.from.col &&
          to.row === hm.to.row &&
          to.col === hm.to.col;
        if (matchesHint) {
          setSolvedChallengeIds((prev) => {
            if (prev.includes(currentChallenge.id)) return prev;
            const next = [...prev, currentChallenge.id];
            saveSolvedChallengeIds(next);
            return next;
          });
          setChallengeStatusBanner(
            `好棋！走出《${currentChallenge.sourceBook}》正着「${notation}」`
          );
        } else if (engineStatus === 'ready' && isTauriRuntime()) {
          const fenAfter = boardFen(nextPieces, nextTurn);
          void analyzeFen({ fen: fenAfter, multipv: 1, thinktype: 1, thinkdepth: 12, movetimeMs: 400 })
            .then((res) => {
              const cp = res.lines[0]?.scoreCp;
              if (typeof cp !== 'number') return;
              const redPawns = nextTurn === 'red' ? cp / 100 : -cp / 100;
              if (redPawns < 5) return;
              setSolvedChallengeIds((prev) => {
                if (prev.includes(currentChallenge.id)) return prev;
                const next = [...prev, currentChallenge.id];
                saveSolvedChallengeIds(next);
                return next;
              });
              setChallengeStatusBanner(`局面红方优势已达 ${redPawns.toFixed(1)}，记为解出`);
            })
            .catch(() => undefined);
          setChallengeStatusBanner(`已走出「${notation}」`);
        } else {
          setChallengeStatusBanner(`已走出「${notation}」。引擎未就绪，不按评估自动判解`);
        }
      }

      if (!terminal && workspace === 'challenge' && nextTurn === 'black') {
        requestEngineReply(nextPieces, nextPly, recordsAfterPlayerMove, 'black');
      }
    },
    [
      pieces,
      turn,
      currentPly,
      soundEnabled,
      retryMistakePly,
      retryTargetMove,
      workspace,
      mainMoves,
      variationMoves,
      branchOriginPly,
      currentChallenge,
      handicap,
      getPlaySetupConfig,
      playOpponentMode,
      playHumanCamp,
      requestEngineReply,
      publishTone,
      engineStatus,
      activeClockPreset.incrementMs,
      cancelActiveGameReview,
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
      const moving = getPieceAt(pieces, from.row, from.col);
      if (!moving || moving.camp !== turn) return;

      const legal = getSafeLegalMovesForPiece(moving, pieces);
      if (legal.some((m) => m.row === to.row && m.col === to.col)) {
        if (workspace === 'opening' && drillGuardRef.current && !drillGuardRef.current(from, to)) {
          playInvalidWarningSound(soundEnabled);
          setSelectedPieceId(null);
          setLegalTargets([]);
          return;
        }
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
      turn,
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

  // 单步批注编辑：更新主线或支线的棋评符号与文字批注
  const handleUpdateMoveAnnotation = useCallback(
    (ply: number, isVariation: boolean, nag: MoveNag | undefined, comment: string) => {
      const cleanComment = comment.trim();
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
    []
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

    if (selectedPiece && legalTargets.some((m) => m.row === row && m.col === col)) {
      const from = { row: selectedPiece.row, col: selectedPiece.col };
      const to = { row, col };
      if (workspace === 'opening' && drillGuardRef.current && !drillGuardRef.current(from, to)) {
        playInvalidWarningSound(soundEnabled);
        setSelectedPieceId(null);
        setLegalTargets([]);
        return;
      }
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
    if (workspace === 'setup' || isBotThinking || effectiveTerminal) return;
    if (!hasAnyLegalMoves(pieces, turn)) return;
    if (workspace === 'challenge' && currentPly === 0) {
      const hm = currentChallenge.hintMove;
      setHintArrow({
        rank: 1,
        from: hm.from,
        to: hm.to,
        scoreText: `正着 ${hm.notation}`,
        notation: hm.notation,
      });
      setChallengeStatusBanner(`正着提示：${hm.notation} —— ${hm.explanation}`);
      return;
    }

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
    workspace,
    currentPly,
    currentChallenge,
    pieces,
    turn,
    multiPvData.lines,
    engineStatus,
    isAnalyzing,
    isBotThinking,
    effectiveTerminal,
  ]);

  useEffect(() => {
    if (!isReplaying) return;
    const timer = setInterval(() => {
      setCurrentPly((prev) => {
        const list = variationMoves || mainMoves;
        if (prev >= list.length) {
          setIsReplaying(false);
          return prev;
        }
        const next = prev + 1;
        const rec = list[next - 1];
        if (rec) {
          setPieces(rec.piecesSnapshot.map((p) => ({ ...p })));
          setTurn(rec.piece.camp === 'red' ? 'black' : 'red');
          playWoodClackSound(!!rec.captured, rec.to.row, rec.to.col, soundEnabled);
        }
        return next;
      });
    }, 850);
    return () => clearInterval(timer);
  }, [isReplaying, variationMoves, mainMoves, soundEnabled]);

  // 全局快捷键支持 (⌘K 呼出命令面板，←/→ 前后跳手，Space 走出引擎最佳推荐着进入推演)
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
        const workspaces: WorkspaceMode[] = ['study', 'opening', 'challenge', 'play', 'setup'];
        if (key >= '1' && key <= '5') {
          e.preventDefault();
          handleSwitchWorkspace(workspaces[Number(key) - 1]);
          setActiveModal(null);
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
        } else if (key === 'c') {
          e.preventDefault();
          if (compareMode) {
            setCompareMode(false);
          } else if (bothEnginesReady) {
            setCompareMode(true);
          } else {
            setStatusMessage('双引擎对照需要主引擎与已启动的第二引擎');
          }
        }
        return;
      }
      if (activeModal) return;
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

      if (e.key === 'ArrowLeft') {
        if (workspace === 'setup' || isBotThinking || openingDrillActive) return;
        e.preventDefault();
        handleJumpPly(currentPly - 1, !!variationMoves);
      } else if (e.key === 'ArrowRight') {
        if (workspace === 'setup' || isBotThinking || openingDrillActive) return;
        e.preventDefault();
        handleJumpPly(currentPly + 1, !!variationMoves);
      } else if (e.key === 'Home') {
        if (workspace === 'setup' || isBotThinking || openingDrillActive) return;
        e.preventDefault();
        handleJumpPly(0, !!variationMoves);
      } else if (e.key === 'End') {
        if (workspace === 'setup' || isBotThinking || openingDrillActive) return;
        e.preventDefault();
        handleJumpPly((variationMoves || mainMoves).length, !!variationMoves);
      } else if (!e.metaKey && !e.ctrlKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        setShowBoardCoordinates((prev) => !prev);
      } else if (
        e.key === ' ' &&
        workspace === 'study' &&
        !openingDrillActive &&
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
    multiPvData,
    executeMoveOnBoard,
    variationMoves,
    mainMoves,
    openingDrillActive,
    analysisFresh,
    handleSwitchWorkspace,
    handleTriggerHint,
    compareMode,
    bothEnginesReady,
    secondaryEnginePath,
    isBotThinking,
    effectiveTerminal,
    engineStatus,
    pieces,
    turn,
  ]);

  // 收藏当前棋局：写入库并 pin
  const handleSaveCurrentGame = useCallback(() => {
    if (isPristineStandardStart(pieces, mainMoves.length, turn) && !variationMoves) {
      setStatusMessage('标准开局空谱不能保存');
      return;
    }
    if (!isTauriRuntime()) {
      setStatusMessage('浏览器预览无法写入棋谱库');
      return;
    }
    void (async () => {
      try {
        const startFen = startFenFromSession(mainMoves, sessionStartPieces, sessionStartTurn);
        const ucis = movesToUciList(variationMoves || mainMoves);
        const upserted = await gamesUpsert({
          id: sessionStoreId ?? undefined,
          source: 'library',
          origin: 'ui-save',
          pinned: metadata.isFavorite,
          red: metadata.redPlayer,
          black: metadata.blackPlayer,
          event: metadata.event,
          date: metadata.date,
          result: resultToPgnToken(metadata.result === '进行中' ? '*' : metadata.result),
          startFen,
          movesUci: ucis,
          headers: { Opening: metadata.opening },
        });
        if (upserted) setSessionStoreId(upserted.id);
        await refreshLibrary();
        setStatusMessage(sessionStoreId ? '已更新棋谱库中的本局' : '已保存到棋谱库');
      } catch (e) {
        setStatusMessage(String(e).replace(/^Error:\s*/, '') || '保存失败');
      }
    })();
  }, [
    pieces,
    turn,
    mainMoves,
    variationMoves,
    sessionStartPieces,
    sessionStartTurn,
    sessionStoreId,
    metadata,
    refreshLibrary,
  ]);

  const handleToggleCurrentFavorite = useCallback(() => {
    if (sessionStoreId == null) {
      setStatusMessage('请先保存到棋谱库再收藏');
      return;
    }
    const nextFav = !metadata.isFavorite;
    if (!isTauriRuntime()) {
      setStatusMessage('浏览器预览无法写入收藏');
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
  }, [metadata.isFavorite, sessionStoreId, refreshLibrary]);

  const applyConnectEvent = useCallback(
    async (ev: PendingConnectMove): Promise<boolean> => {
      if (ev.fen) {
        const parsed = parseFenToPieces(ev.fen);
        if (parsed) {
          setPieces(parsed.pieces);
          setTurn(parsed.turn);
          setMainMoves([]);
          setVariationMoves(null);
          setBranchOriginPly(null);
          setCurrentPly(0);
          setSelectedPieceId(null);
          rememberSessionStart(parsed.pieces, parsed.turn);
          return true;
        }
      }
      if (ev.uci) {
        const parsed = parseUciMove(ev.uci);
        if (!parsed) return false;
        const fen = boardFen(pieces, turn);
        const next = await applyMoveFen(fen, moveToUci(parsed.from, parsed.to));
        if (!next) return false;
        await executeMoveOnBoard(parsed.from, parsed.to);
        return true;
      }
      return false;
    },
    [executeMoveOnBoard, pieces, turn, rememberSessionStart]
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
    if (workspace === 'play' && manualTerminalOutcome?.kind === 'timeout') return;
    const playCfg =
      workspace === 'play'
        ? getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap)
        : null;
    const minPlayPly =
      playCfg && playCfg.aiCamp && playCfg.baseTurn === playCfg.aiCamp ? 1 : 0;
    if (currentPly <= minPlayPly) return;
    let drop = 1;
    if (playCfg) {
      if (playOpponentMode === 'local-pvp') {
        drop = 1;
      } else if (turn === playHumanCamp) {
        drop = currentPly - minPlayPly >= 2 ? 2 : 1;
      }
    }
    const target = Math.max(minPlayPly, currentPly - drop);
    botSearchGenRef.current += 1;
    setIsBotThinking(false);
    setSelectedPieceId(null);
    setHintArrow(null);
    setTerminalDismissed(false);
    setManualTerminalOutcome(null);
    setDismissedDrawClaimKey(null);

    const applyBoardAt = (list: MoveRecord[], ply: number) => {
      setCurrentPly(ply);
      if (ply <= 0) {
        if (workspace === 'challenge') {
          setPieces(currentChallenge.pieces());
          setTurn(currentChallenge.initialTurn);
        } else if (workspace === 'play') {
          const playCfg = getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap);
          setPieces(playCfg.createBasePieces());
          setTurn(playCfg.baseTurn);
        } else {
          setPieces(sessionStartPieces.map((p) => ({ ...p })));
          setTurn(sessionStartTurn);
        }
        return;
      }
      const rec = list[ply - 1];
      if (rec) {
        setPieces(rec.piecesSnapshot.map((p) => ({ ...p })));
        setTurn(rec.piece.camp === 'red' ? 'black' : 'red');
      }
    };

    if (variationMoves) {
      const origin = branchOriginPly ?? 0;
      if (target <= origin) {
        setVariationMoves(null);
        setBranchOriginPly(null);
        applyBoardAt(mainMoves, origin);
      } else {
        const nextVar = variationMoves.slice(0, target);
        setVariationMoves(nextVar);
        applyBoardAt(nextVar, target);
      }
      return;
    }

    const nextMain = mainMoves.slice(0, target);
    setMainMoves(nextMain);
    applyBoardAt(nextMain, target);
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
    branchOriginPly,
    mainMoves,
    currentChallenge,
    sessionStartPieces,
    sessionStartTurn,
  ]);

  // Prefer host ICCS PGN for the import modal clipboard text
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const ucis = movesToUciList(activeMovesList);
      const startFen = startFenFromSession(
        activeMovesList,
        sessionStartPieces,
        sessionStartTurn
      );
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
          formatGameToPgn(
            metadata,
            activeMovesList,
            startFenFromSession(activeMovesList, sessionStartPieces, sessionStartTurn)
          )
        );
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeMovesList, metadata, pieces, turn, sessionStartPieces, sessionStartTurn]);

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

      setMainMoves((prev) =>
        prev.map((mv) => {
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
                : prev[ann.ply - 2]?.piecesSnapshot ?? mv.piecesSnapshot;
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
        })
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
      const nextTurn: Camp = moving.camp === 'red' ? 'black' : 'red';
      const demoRecord: MoveRecord = {
        ply: originPly + 1,
        piece: { ...moving },
        from: { ...bestFrom },
        to: { ...bestTo },
        captured: captured ? { ...captured } : undefined,
        notation,
        evalScore: evaluateBoardScore(nextPieces),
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
      setBranchOriginPly(originPly);
      setVariationMoves([...mainMoves.slice(0, originPly), demoRecord]);
      setPieces(nextPieces);
      setTurn(nextTurn);
      setCurrentPly(originPly + 1);
    },
    [mainMoves, sessionStartPieces, soundEnabled]
  );

  const handleLoadSample = useCallback(() => {
    cancelActiveGameReview();
    const sample = createSampleSessionMoves();
    const last = sample.moves[sample.moves.length - 1];
    setMainMoves(sample.moves);
    setVariationMoves(null);
    setBranchOriginPly(null);
    setCurrentPly(sample.moves.length);
    setPieces(last ? last.piecesSnapshot.map((p) => ({ ...p })) : sample.initialPieces);
    setTurn(last ? (last.piece.camp === 'red' ? 'black' : 'red') : 'red');
    rememberSessionStart(sample.initialPieces, 'red');
    setSessionStoreId(null);
    setReviewRuntime(null);
    setReviewAccuracy({ red: null, black: null });
    setIsAnalyzing(false);
    setWorkspace('study');
    setManualTerminalOutcome(null);
    setDismissedDrawClaimKey(null);
    setStatusMessage('已载入示例对局，尚未开始分析');
  }, [rememberSessionStart, cancelActiveGameReview]);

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
      setVariationMoves(null);
      setBranchOriginPly(null);
      setStatusMessage(message);
    },
    [applyStudySnapshot, cancelActiveGameReview]
  );

  const handleTransferLineToStudy = useCallback(() => {
    const line = mainMoves;
    commitStudySession(
      {
        pieces: pieces.map((p) => ({ ...p })),
        basePieces: sessionStartPieces.map((p) => ({ ...p })),
        baseTurn: sessionStartTurn,
        turn,
        mainMoves: line,
        variationMoves: null,
        branchOriginPly: null,
        ply: currentPly,
        metadata,
        activeLibraryGameId: null,
        flipped,
      },
      `已携带 ${line.length} 手进入复盘分析，分析尚未开始`
    );
  }, [
    commitStudySession,
    pieces,
    sessionStartPieces,
    sessionStartTurn,
    turn,
    mainMoves,
    currentPly,
    metadata,
    flipped,
  ]);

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
  const handleFinishSetup = useCallback(() => {
    if (!setupValidation.isValid) {
      playInvalidWarningSound(soundEnabled);
      setSetupPlacementError(setupValidation.reason || '当前局面存在不合法站位，请先修正');
      return;
    }
    setSetupPlacementError(null);
    const base = pieces.map((p) => ({ ...p }));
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
        metadata: { ...metadata, isFavorite: false },
        activeLibraryGameId: null,
        flipped,
      },
      '摆子已转入复盘分析，分析尚未开始'
    );
  }, [setupValidation, soundEnabled, pieces, setupTurn, metadata, flipped, commitStudySession]);

  const handleNewGame = useCallback(() => {
    cancelActiveGameReview();
    if (workspace === 'play') {
      handleStartPlayGame(playOpponentMode, playHumanCamp, handicap, skillTier);
      return;
    }
    if (workspace === 'challenge') {
      handleSelectChallenge(currentChallenge.id);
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
    const init = createInitialPieces();
    setPieces(init);
    setMainMoves([]);
    setVariationMoves(null);
    setBranchOriginPly(null);
    setCurrentPly(0);
    setTurn('red');
    setSessionStoreId(null);
    rememberSessionStart(init, 'red');
    setReviewRuntime(null);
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
    currentChallenge.id,
    rememberSessionStart,
    resetClocksForPreset,
  ]);

  // 对弈实战 → 复盘分析：按对局形态与执方命名双方，携带实战主线与终局结果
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
    commitStudySession(
      {
        pieces: pieces.map((p) => ({ ...p })),
        basePieces: cfg.createBasePieces(),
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
          event: isLocalPvp ? `本地双人对弈 · ${handicapLabel}` : `人机对弈 · ${handicapLabel}`,
          opening: isLocalPvp ? `本地双人实战 (${handicapLabel})` : `人机实战 (${handicapLabel})`,
          result: effectiveTerminal
            ? effectiveTerminal.winner === 'red'
              ? '红胜'
              : effectiveTerminal.winner === 'black'
              ? '黑胜'
              : '和棋'
            : metadata.result,
          isFavorite: false,
        },
        activeLibraryGameId: null,
        flipped,
      },
      mainMoves.length > 0
        ? `已携带 ${mainMoves.length} 手实战对局转入复盘分析`
        : '已转入复盘分析'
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

  // 导出元数据：按工作区命名（研习沿用会话 metadata，其余工作区动态生成带 [Fen] 的对局信息）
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
        opening: isLocalPvp ? `本地双人实战 (${handicapLabel})` : `人机实战 (${handicapLabel})`,
        isFavorite: false,
      };
    }

    if (workspace === 'challenge') {
      return {
        redPlayer: '挑战者（红方）',
        blackPlayer: currentChallenge.sourceBook,
        event: `古谱残局 · ${currentChallenge.difficulty}`,
        date: todayStr,
        result: terminalResult,
        site: '象棋X 残局闯关',
        opening: currentChallenge.title,
        isFavorite: false,
      };
    }

    if (workspace === 'opening') {
      return {
        redPlayer: '红方（定式研习）',
        blackPlayer: '黑方（定式应对）',
        event: '开局研习 · 开局研习',
        date: todayStr,
        result: terminalResult,
        site: '象棋X 开局库',
        opening: '标准开局（定式研习）',
        isFavorite: false,
      };
    }

    if (workspace === 'setup') {
      return {
        redPlayer: '红方',
        blackPlayer: '黑方',
        event: '摆子推演',
        date: todayStr,
        result: '进行中',
        site: '象棋X 摆子工坊',
        opening: '自定义摆子局面',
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
    currentChallenge,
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
  const playCfgForUndo =
    workspace === 'play'
      ? getPlaySetupConfig(playOpponentMode, playHumanCamp, handicap)
      : null;
  const minPlayPly =
    playCfgForUndo && playCfgForUndo.aiCamp && playCfgForUndo.baseTurn === playCfgForUndo.aiCamp
      ? 1
      : 0;
  const clockTimeoutNow = workspace === 'play' && manualTerminalOutcome?.kind === 'timeout';
  const hintEnabled =
    !isBotThinking &&
    !effectiveTerminal &&
    ((workspace === 'challenge' && currentPly === 0) ||
      (engineStatus === 'ready' &&
        (workspace === 'study' || workspace === 'play' || workspace === 'challenge')));
  const hintReason =
    isBotThinking
      ? '电脑正在思考应手，请稍候'
      : workspace === 'opening'
        ? '开局研习的应手来自定式，不用引擎支招'
        : workspace === 'setup'
          ? '自由摆子没有支招'
          : effectiveTerminal
            ? '当前局面已终局，无可支着法'
            : engineStatus !== 'ready'
              ? '引擎未就绪'
              : undefined;
  const canUndo = currentPly > minPlayPly && !isBotThinking && !clockTimeoutNow;
  const undoReason = isBotThinking
    ? '电脑正在思考应手，请稍候'
    : clockTimeoutNow
    ? '棋钟已超时判负，请点击「重开」开始新局'
    : currentPly <= minPlayPly
    ? '当前处于起始步，暂无可悔着法'
    : undefined;

  const topCamp: Camp = flipped ? 'red' : 'black';
  const bottomCamp: Camp = flipped ? 'black' : 'red';

  return (
    <div className="h-screen w-screen overflow-hidden flex flex-col xq-canvas select-none">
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
          setAppTheme((prev) => (prev === 'dark' ? 'light' : prev === 'light' ? 'eyecare' : 'dark'))
        }
      />

      {/* ==================== 2. 主工作台：中央棋盘画布 + 右侧专业工作台 ==================== */}
      <main className="flex-1 min-h-0 flex overflow-hidden relative">
        {/* 左侧主画布区：统一舞台容器确保上席位条、评估条+棋盘、下步进控制条左右边缘严格对齐 */}
        <div className="flex-1 min-w-0 h-full overflow-y-auto px-6 py-2 flex flex-col items-center justify-center relative [container-type:size]">
          <div className="w-full max-w-[820px] flex flex-col items-stretch gap-1.5">
            {/* 上方棋手信息栏 */}
            {workspace !== 'setup' && (
              <PlayerSeatBar
                camp={topCamp}
                playerName={
                  workspace === 'challenge'
                    ? currentChallenge.sourceBook
                    : workspace === 'play'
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
                  workspace === 'challenge'
                    ? currentChallenge.difficulty
                    : workspace === 'play'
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
              {workspace !== 'setup' && (
                <div className="py-0.5 flex items-stretch">
                  <EvalBar
                    scoreCp={currentEngineEval.scoreCp}
                    mateIn={currentEngineEval.mateIn}
                    hasEngineScore={currentEngineEval.hasEngineScore}
                    flipped={flipped}
                    heightClass="h-full"
                  />
                </div>
              )}

              <Board
                pieces={pieces}
                selectedPieceId={selectedPieceId}
                legalMoves={workspace === 'setup' ? [] : legalTargets}
                lastMove={lastMove}
                multiPvArrows={workspace === 'study' ? displayArrows : []}
                secondaryPvArrow={workspace === 'study' && compareMode ? secondaryPvArrow : null}
                threatArrow={workspace === 'study' ? threatArrow : null}
                hoveredArrow={hoveredArrow}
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
                    : workspace === 'opening' || workspace === 'challenge'
                    ? handleTransferLineToStudy
                    : workspace === 'play'
                    ? handleTransferPlayToStudy
                    : undefined
                }
                terminalPrimaryLabel={workspace === 'study' ? '复盘报告' : '转入复盘分析'}
                onTerminalExtraAction={
                  workspace === 'play' && mainMoves.length > 0
                    ? handleAnalyzeThisGame
                    : undefined
                }
                terminalExtraLabel={
                  workspace === 'play' && mainMoves.length > 0 ? '转入复盘并扫描' : undefined
                }
                onTerminalRestartAction={handleNewGame}
                terminalRestartLabel={
                  workspace === 'challenge' ? '重摆此关' : workspace === 'play' ? '再来一局' : '新开一局'
                }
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
                annotationResetKey={`${workspace}-${currentPly}-${activeMovesList.length}-${variationMoves ? 'v' : 'm'}`}
                clearAnnotationsNonce={clearAnnotationsNonce}
                onUserAnnotationsChange={setHasBoardAnnotations}
                onAnnotationsSnapshotChange={setBoardAnnotations}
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
                  workspace === 'challenge'
                    ? '挑战者（红方）'
                    : workspace === 'play'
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
                  workspace === 'challenge'
                    ? currentChallenge.title
                    : workspace === 'play' && playOpponentMode === 'ai' && bottomCamp !== playHumanCamp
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

            {/* 棋盘下方极简步进与操控栏 */}
            <BoardNav
              workspace={workspace}
              currentPly={currentPly}
              totalPlies={activeMovesList.length}
              isReplaying={isReplaying}
              disabled={isBotThinking}
              hideReplay={openingDrillActive || workspace === 'play' || workspace === 'challenge' || workspace === 'setup'}
              hasBoardAnnotations={hasBoardAnnotations}
              onClearBoardAnnotations={() => setClearAnnotationsNonce((n) => n + 1)}
              canNewGame
              canUndo={canUndo}
              undoDisabledReason={undoReason}
              canHint={hintEnabled}
              hintDisabledReason={hintReason}
              onJumpPly={handleBoardNavJumpPly}
              onToggleReplay={() => setIsReplaying((prev) => !prev)}
              onNewGame={handleNewGame}
              onFlipBoard={() => setFlipped((prev) => !prev)}
              onUndoMove={handleUndoMove}
              onTriggerHint={handleTriggerHint}
            />
          </div>

          {/* 侧栏收起时的画布右缘展开把手 */}
          {sidebarCollapsed && (
            <button
              type="button"
              onClick={() => setSidebarCollapsed(false)}
              title="展开右侧面板"
              className="absolute right-0 top-1/2 -translate-y-1/2 px-1.5 py-5 rounded-l-lg border border-r-0 xq-elevated hover:bg-[var(--xq-bg-hover)] shadow-lg flex flex-col items-center gap-1 cursor-pointer z-30"
            >
              <ChevronLeft className="w-4 h-4 text-[var(--xq-accent-gold)]" />
              <span className="text-xs [writing-mode:vertical-rl] tracking-widest xq-text-secondary">
                展开面板
              </span>
            </button>
          )}
        </div>

        {/* ==================== 3. 右侧专业工作台 (加宽至 410px~450px 保证详细棋谱宽敞易读) ==================== */}
        {!sidebarCollapsed && (
          <aside
            className="h-full border-l xq-surface flex flex-col shrink-0 relative"
            style={{ width: 'clamp(390px, 38vw, 600px)' }}
          >
            {/* 侧栏折叠按钮 */}
            <button
              type="button"
              onClick={() => setSidebarCollapsed(true)}
              title="收起右侧栏（全屏专注盘面）"
              className="absolute -left-3 top-3 w-6 h-6 rounded-full border xq-elevated hover:bg-[var(--xq-bg-hover)] flex items-center justify-center shadow cursor-pointer z-20"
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
              lines={analysisFresh ? multiPvData.lines : []}
              installProgressMessage={installProgressMessage}
              engineLabel={engineLabel}
              engineFullName={engineFullName}
              workspace={workspace}
              compareMode={compareMode}
              compareDisabledReason={compareReason}
              secondaryLines={secondaryLines}
              secondaryEngineName={secondaryEngineName}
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
              onSelectMultiPVMove={(from, to) => {
                executeMoveOnBoard(from, to);
              }}
              onHoverMultiPVMove={setHoveredArrow}
            />
            )}

            {/* 下半区：根据当前工作空间自适应呈现 */}
            {workspace === 'opening' ? (
              <OpeningBookPanel
                mode="full"
                pieces={pieces}
                turn={turn}
                moves={mainMoves}
                onPlayMove={executeMoveOnBoard}
                onPreviewMove={(from, to) => {
                  if (!from || !to) {
                    setHoveredArrow(null);
                    return;
                  }
                  setHoveredArrow({
                    rank: 1,
                    from,
                    to,
                    scoreText: '',
                    notation: '',
                    isGhostPreview: true,
                  });
                }}
                onTransferToStudy={handleTransferLineToStudy}
                onResetLine={() => {
                  const init = createInitialPieces();
                  setPieces(init);
                  setMainMoves([]);
                  setVariationMoves(null);
                  setBranchOriginPly(null);
                  setCurrentPly(0);
                  setTurn('red');
                  rememberSessionStart(init, 'red');
                }}
                onDrillActiveChange={setOpeningDrillActive}
                onDrillGuardChange={(guard) => {
                  drillGuardRef.current = guard;
                }}
              />
            ) : workspace === 'challenge' ? (
              <ChallengeWorkbench
                challenges={CLASSICAL_CHALLENGES}
                selectedChallengeId={selectedChallengeId}
                solvedChallengeIds={solvedChallengeIds}
                challengeStatusBanner={challengeStatusBanner}
                movesCount={mainMoves.length}
                onSelectChallenge={handleSelectChallenge}
                onToggleChallengeSolved={(id) => {
                  setSolvedChallengeIds((prev) => {
                    const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
                    saveSolvedChallengeIds(next);
                    return next;
                  });
                  setChallengeStatusBanner('已按用户标记更新解题记录');
                }}
                onTransferChallengeToStudy={handleTransferLineToStudy}
              />
            ) : workspace === 'play' ? (
              /* 对弈实战工作台（人机自选执红/执黑 + 本地双人对弈） */
              <div className="flex-1 overflow-y-auto p-4 space-y-4 text-[13px]">
                <div className="flex items-center justify-between border-b xq-border pb-2.5">
                  <div className="flex items-center gap-2">
                    <Swords className="w-4 h-4 text-[var(--xq-accent-gold)]" />
                    <span className="font-semibold text-sm">对弈实战设置</span>
                  </div>
                  <span className="text-xs xq-text-muted">
                    {playOpponentMode === 'local-pvp' ? '本地双人面对面' : '支持开局随机与悔棋'}
                  </span>
                </div>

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
                          handleStartPlayGame(playOpponentMode, playHumanCamp, h.id, skillTier)
                        }
                        className={`p-2.5 rounded-lg text-left cursor-pointer ${
                          handicap === h.id ? 'xq-btn-option-active' : 'xq-btn-option'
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
                  <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto">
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
                        ? `携带 ${mainMoves.length} 手实战转入复盘分析`
                        : '转入复盘分析'}
                    </span>
                  </button>
                </div>
              </div>
            ) : workspace === 'setup' ? (
              <SetupWorkbench
                pieces={pieces}
                useTraditionalChar={useTraditionalChar}
                setupSelectedTemplate={setupSelectedTemplate}
                setupTurn={setupTurn}
                validation={setupValidation}
                setupPlacementError={setupPlacementError}
                onSelectSetupTemplate={handleSelectSetupTemplate}
                onChangeSetupTurn={handleChangeSetupTurn}
                onClearSetupToKings={handleClearSetupToKings}
                onResetSetupInitial={handleResetSetupInitial}
                onFinishSetup={handleFinishSetup}
              />
            ) : workspace === 'study' ? (
              /* 默认「复盘分析」双页签：回合棋谱 ↔ 复盘报告 */
              <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
                {/* 双页签切换栏 */}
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
                      <span>开局</span>
                    </button>
                  </div>
                </div>

                {rightTab === 'opening' ? (
                  <OpeningBookPanel
                    mode="compact"
                    pieces={pieces}
                    turn={turn}
                    moves={mainMoves}
                    onPlayMove={executeMoveOnBoard}
                    onPreviewMove={() => undefined}
                    onTransferToStudy={() => setRightTab('moves')}
                    onEnterOpening={() => handleSwitchWorkspace('opening')}
                  />
                ) : rightTab === 'moves' ? (
                  <MoveList
                    mainMoves={mainMoves}
                    variationMoves={variationMoves}
                    branchOriginPly={branchOriginPly}
                    currentPly={currentPly}
                    metadata={metadata}
                    connectState={connectState}
                    onSelectPly={(ply, useVar) => handleJumpPly(ply, useVar)}
                    onPromoteVariationToMain={() => {
                      if (variationMoves) {
                        cancelActiveGameReview();
                        setReviewRuntime(null);
                        setReviewAccuracy({ red: null, black: null });
                        setMainMoves(variationMoves);
                        setVariationMoves(null);
                        setBranchOriginPly(null);
                      }
                    }}
                    onDiscardVariation={() => {
                      const backPly = branchOriginPly ?? 0;
                      setVariationMoves(null);
                      setBranchOriginPly(null);
                      handleJumpPly(backPly, false);
                    }}
                    onOpenGameInfo={() => setActiveModal('game-info')}
                    onUpdateMoveAnnotation={handleUpdateMoveAnnotation}
                    onToggleFavorite={handleToggleCurrentFavorite}
                    onSaveToLibrary={handleSaveCurrentGame}
                    canSaveToLibrary={mainMoves.length > 0}
                    isExistingUserSave={sessionStoreId != null}
                    isLibraryLinked={sessionStoreId != null}
                    onOpenOpeningTab={() => setRightTab('opening')}
                    onLoadSampleGame={handleLoadSample}
                    onOpenImportModal={() =>
                      handleOpenModal('fen-pgn', { importMode: 'fen-pgn' })
                    }
                    onOpenExportModal={() =>
                      handleOpenModal('fen-pgn', { ioTab: 'export' })
                    }
                    onOpenLibraryModal={() => setActiveModal('library')}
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
                      setVariationMoves(null);
                      setBranchOriginPly(null);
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
                  />
                )}
              </div>
            ) : null}
          </aside>
        )}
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
        terminalOutcome={terminalOutcome}
        illegalMoveWarning={illegalMoveWarning}
        isVariationActive={!!variationMoves}
        isOpeningDrillActive={openingDrillActive}
        advantageSummary={materialStats.advantageSummary}
        playOpponentMode={playOpponentMode}
        playHumanCamp={playHumanCamp}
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
        currentFen={piecesToFen(pieces, turn)}
        currentPgn={
          exportedPgn ||
          formatGameToPgn(
            exportMetadata,
            activeMovesList,
            startFenFromSession(activeMovesList, sessionStartPieces, sessionStartTurn),
            false
          )
        }
        moves={activeMovesList}
        baseFen={startFenFromSession(activeMovesList, sessionStartPieces, sessionStartTurn)}
        exportCurrentPieces={pieces}
        exportCurrentTurn={turn}
        exportCurrentPly={currentPly}
        exportFlipped={flipped}
        exportAnnotations={boardAnnotations}
        onSaveCurrentGame={handleSaveCurrentGame}
        canSaveCurrentGame={mainMoves.length > 0}
        isExistingUserSave={sessionStoreId != null}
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
        onPickSecondaryEngine={() => {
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
        }}
        onClearSecondaryEngine={() => {
          setCompareMode(false);
          setSecondaryStarted(false);
          setSecondaryEnginePath('');
          void stopSecondaryEngine().catch(() => {});
        }}
        onDownloadLibraryPgn={(id) => {
          const n = Number(id);
          if (!Number.isFinite(n) || n <= 0) return;
          void gamesExportPgn([n]).then((text) => {
            if (text) downloadTextFile(`game-${n}.pgn`, text);
            else setStatusMessage('无法导出该棋谱');
          });
        }}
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
        onClose={() => setActiveModal(null)}
        onSwitchWorkspace={handleSwitchWorkspace}
        onOpenModal={handleOpenModal}
        onApplyFen={(fenStr) => {
          const parsed = parseFenToPieces(fenStr);
          if (!parsed) return false;
          setPieces(parsed.pieces);
          setTurn(parsed.turn);
          setCurrentPly(0);
          setMainMoves([]);
          setVariationMoves(null);
          setBranchOriginPly(null);
          setSessionStoreId(null);
          rememberSessionStart(parsed.pieces, parsed.turn);
          return true;
        }}
        onApplyPgn={handleApplyPgn}
        onApplyParsedImportSession={handleApplyParsedImportSession}
        onRestoreLibraryBackup={handleRestoreLibraryBackup}
        onSaveMetadata={setMetadata}
        onLoadLibraryGame={handleLoadLibraryGame}
        onToggleLibraryFavorite={(id) => {
          setLibraryGames((prev) =>
            prev.map((g) => (g.id === id ? { ...g, isFavorite: !g.isFavorite } : g))
          );
          const n = Number(id);
          if (Number.isFinite(n) && n > 0) {
            const cur = libraryGames.find((g) => g.id === id);
            void gamesSetPinned(n, !(cur?.isFavorite ?? false))
              .then(() => refreshLibrary())
              .catch(() => undefined);
          }
        }}
        onDeleteLibraryGame={(id) => {
          setLibraryGames((prev) => prev.filter((g) => g.id !== id));
          const n = Number(id);
          if (Number.isFinite(n) && n > 0) {
            void gamesDelete(n).catch(() => undefined);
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
          if (next.connected && next.autoAnalyze) {
            setIsAnalyzing(true);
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
          if (workspace === 'play' || workspace === 'challenge') {
            setStatusMessage('人机/残局中请用「分析本局」或退出后再开始实时分析');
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
