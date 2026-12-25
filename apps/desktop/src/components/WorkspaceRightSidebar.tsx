import React from 'react';
import { Award, BookMarked, BookOpen, ChevronRight, Pause, Play, Radio, Sparkles, Square } from 'lucide-react';
import { serializeReview, snapshotFromRuntime, type GameReviewProfile, type GameReviewRuntime } from '../gameReview';
import { boardFen, moveToUci, startFenFromMoveList } from '../fenAdapter';
import {
  coachGetConfig,
  coachUpdateLiveContext,
  formatCoachCommentaryForNote,
  moveRecordToComparison,
  multiPvToCoachCandidates,
  subscribeCoachConfigChanged,
} from '../coachBridge';
import { useLiveCoachBroadcast } from '../hooks/useLiveCoachBroadcast';
import type { LinkUiState } from '../types/link';
import type {
  ActiveModalId,
  Camp,
  ChessClockPresetId,
  CloudBookStatus,
  DepthCeiling,
  EngineInstallStatus,
  EngineSkillTier,
  ExternalOpeningBookDataset,
  FontScale,
  GameMetadata,
  GameTerminalState,
  HandicapType,
  HelpManualTab,
  LibraryFolder,
  MistakeCardItem,
  MistakeDrillState,
  MoveNag,
  MoveRecord,
  MoveTreeState,
  MultiPVArrow,
  MultiPVLine,
  OpeningBookNode,
  OpeningMoveStat,
  OpeningPresetLine,
  OpeningSourceMode,
  Piece,
  PieceType,
  PlayOpponentMode,
  Position,
  SettingsTabId,
  StudyRightTab,
  WorkspaceMode,
} from '../types/xiangqi';
import {
  formatChineseMoveNotation,
  getLegalMovesForPiece,
  type SetupValidationResult,
} from '../utils/xiangqiRules';
import { decodeRedCpToEval } from '../utils/evalFormat';
import { getActiveBranchTimeline } from '../utils/moveTree';
import { EngineCompactStrip } from './EngineCompactStrip';
import { EnginePanel } from './EnginePanel';
import { MoveList } from './MoveList';
import type { CoachLegalMoveTarget, CoachPendingAction } from './AiCoachPanel';

const GameReviewPanel = React.lazy(() =>
  import('./GameReviewPanel').then((m) => ({ default: m.GameReviewPanel })),
);
const AiCoachPanel = React.lazy(() =>
  import('./AiCoachPanel').then((m) => ({ default: m.AiCoachPanel })),
);
const OpeningBookPanel = React.lazy(() =>
  import('./OpeningBookPanel').then((m) => ({ default: m.OpeningBookPanel })),
);
const PlayWorkbench = React.lazy(() =>
  import('./PlayWorkbench').then((m) => ({ default: m.PlayWorkbench })),
);
const SetupWorkbench = React.lazy(() =>
  import('./SetupWorkbench').then((m) => ({ default: m.SetupWorkbench })),
);

const PANEL_LOADING_FALLBACK = (
  <div className="p-4 text-xs xq-text-muted">加载面板中…</div>
);

export interface WorkspaceRightSidebarProps {
  workspace: WorkspaceMode;
  cloudSignedIn?: boolean;
  canUseAiCoach?: boolean;
  canUseLiveBroadcast?: boolean;
  canUseCompareMode?: boolean;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  onChangeSidebarWidth: (width: number) => void;
  wideThreeCol?: boolean;
  fontScale: FontScale;
  rightTab: StudyRightTab;
  turn: Camp;
  pieces: Piece[];
  flipped: boolean;
  useTraditionalChar: boolean;
  // Engine panel
  engineStatus: EngineInstallStatus;
  installProgress: number;
  installProgressMessage: string;
  isAnalyzing: boolean;
  depthCeiling: DepthCeiling;
  multiPvCount?: 1 | 2 | 3;
  onChangeMultiPvCount?: (count: 1 | 2 | 3) => void;
  onChangeDepthCeiling?: (ceiling: DepthCeiling) => void;
  scrubGlance: boolean;
  isSettled?: boolean;
  secondarySettled?: boolean;
  linkAutoPlayActive?: boolean;
  linkObserveActive?: boolean;
  syncStudyStrength?: 'off' | 'fast' | 'standard' | 'deep';
  observeDeepOverride?: boolean;
  backpressureActive?: boolean;
  onToggleObserveDeep?: () => void;
  streamTelemetry: { depth: number; selDepth: number; nodes: number; nps: number; elapsedMs: number };
  analysisFresh: boolean;
  multiPvLines: MultiPVLine[];
  engineLabel: string;
  engineFullName: string;
  compareMode: boolean;
  compareReason: string | null;
  freshSecondaryLines: MultiPVLine[];
  secondaryEngineName: string;
  secondaryEnginePath: string;
  secondaryStarted: boolean;
  secondaryStarting: boolean;
  secondaryError: string | null;
  primaryError: string | null;
  isStudySpoilerMasked: boolean;
  mistakeDrillState: MistakeDrillState | null;
  activeDrillCard: MistakeCardItem | null;
  reviewRuntime: GameReviewRuntime | null;
  reviewAccuracy: { red: number | null; black: number | null };
  reviewOpeningNameZh?: string | null;
  gameReviewProfile: GameReviewProfile;
  // Play panel
  playOpponentMode: PlayOpponentMode;
  playHumanCamp: Camp;
  handicap: HandicapType;
  skillTier: EngineSkillTier;
  playUseOpeningBook: boolean;
  playFullStrengthMoveTimeMs: import('../playVsEngine').FullStrengthMoveTimeMs;
  effectiveThreads?: number | null;
  effectiveHashMb?: number | null;
  engineIsBuiltin?: boolean;
  builtinTbReady?: boolean;
  playCustomPosition: { pieces: Piece[]; turn: Camp } | null;
  clockPresetId: ChessClockPresetId;
  clockPaused: boolean;
  isBotThinking: boolean;
  isEvaluatingDraw: boolean;
  effectiveTerminal: GameTerminalState | null;
  playActionNotice: string | null;
  // Setup panel
  setupSelectedTemplate: { camp: Camp; type: PieceType } | null;
  setupTurn: Camp;
  setupValidation: SetupValidationResult;
  setupPlacementError: string | null;
  hasBoardAnnotations: boolean;
  // Study move tree & review & opening
  mainMoves: MoveRecord[];
  variationMoves: MoveRecord[] | null;
  branchOriginPly: number | null;
  studyMoveTree: MoveTreeState;
  currentPly: number;
  activeMovesList: MoveRecord[];
  metadata: GameMetadata;
  linkUiState: LinkUiState;
  isDetachedFromLive?: boolean;
  linkLiveTipPly?: number;
  canSaveCurrentGame: boolean;
  isExistingUserSave: boolean;
  autoSaveState?: 'idle' | 'saving' | 'saved';
  activeLibraryGameId: string | null;
  retryMistakePly: number | null;
  retryFeedback: string | null;
  retryHintRevealed?: boolean;
  retryTargetNotation?: string | null;
  onRevealRetryHint?: () => void;
  onClearRetryFeedback?: () => void;
  unmasteredMistakesCount: number;
  matchedOpeningNode: OpeningBookNode | null;
  identifiedOpeningName?: string | null;
  lastMatchedOpeningInfo: {
    ply: number;
    openingName: string;
    category: string;
    matchKeyword: string;
  } | null;
  matchedLibraryCount: number;
  activeMatchKeyword: string;
  isMirroredOpeningMatch: boolean;
  positionHitsCount: number;
  openingSourceMode: OpeningSourceMode;
  privateTreeFolderId: string;
  libraryFolders: LibraryFolder[];
  personalTreeStats: { nodeCount: number; sourceGamesCount: number };
  personalMatchedNode: OpeningBookNode | null;
  isPersonalMirrored: boolean;
  externalBooks: ExternalOpeningBookDataset[];
  externalMatchedMoves: OpeningMoveStat[];
  isExternalMirrored: boolean;
  externalMatchedBookNames: string[];
  cloudBookEnabled: boolean;
  cloudBookChannel?: 'locked' | 'free' | 'pro';
  cloudBookStatus: CloudBookStatus;
  cloudBookMoves: OpeningMoveStat[];
  cloudBookMessage: string | null;
  // Callbacks
  onCollapseSidebar: () => void;
  onChangeRightTab: (tab: StudyRightTab) => void;
  onOpenModal: (
    id: ActiveModalId,
    opts?: {
      importMode?: 'fen-pgn' | 'image';
      ioTab?: 'import' | 'export';
      libraryCategory?: string;
      helpTab?: HelpManualTab;
      linkTab?: 'setup' | 'calibrate';
      settingsTab?: SettingsTabId;
      returnTo?: ActiveModalId | 'close';
      returnImportMode?: 'fen-pgn' | 'image';
      requirePro?: boolean;
    },
  ) => void;
  onToggleLectureSpoilerMask: () => void;
  onImportEngineArchive: () => void;
  onImportSecondaryEngineArchive: () => void;
  onUseBuiltinSecondaryEngine: () => void;
  onOpenEngineGuidePage: () => void;
  onToggleLiveAnalysis: () => void;
  onToggleCompareMode: () => void;
  onPickSecondaryEngine: () => void;
  onRetryPrimaryEngine: () => void;
  onRetrySecondaryEngine: () => void;
  onExecuteMoveOnBoard: (from: Position, to: Position) => void;
  onPlayMultiPVStep: (line: MultiPVLine, stepIndex: number) => void;
  onInsertMultiPVLine: (line: MultiPVLine) => void;
  onHoverArrow: (arrow: MultiPVArrow | null) => void;
  // Play callbacks
  onStartPlayGame: (
    mode: PlayOpponentMode,
    humanCamp: Camp,
    handicap: HandicapType,
    tier: EngineSkillTier,
    clearCustom?: boolean,
  ) => void;
  onChangeSkillTier: (tier: EngineSkillTier) => void;
  onChangePlayUseOpeningBook: (enabled: boolean) => void;
  onChangePlayFullStrengthMoveTimeMs: (ms: import('../playVsEngine').FullStrengthMoveTimeMs) => void;
  onPlayMoveNow: () => void;
  onChangeClockPreset: (preset: ChessClockPresetId) => void;
  onToggleClockPaused: () => void;
  onOfferDraw: () => void;
  onResign: () => void;
  onAnalyzeThisGame: () => void;
  onTransferPlayToStudy: () => void;
  // Setup callbacks
  onSelectSetupTemplate: (tpl: { camp: Camp; type: PieceType } | null) => void;
  onChangeSetupTurn: (c: Camp) => void;
  onClearSetupToKings: () => void;
  onResetSetupInitial: () => void;
  onMirrorSetup: () => void;
  onFlipBoard: () => void;
  onClearBoardAnnotations: () => void;
  onApplySetupFen: (fen: string) => boolean;
  onFinishSetup: () => void;
  onFinishSetupToPlay: () => void;
  // Study move list / review / opening callbacks
  onJumpPly: (ply: number, useVar?: boolean) => void;
  onSelectTreeNode: (nodeId: string) => void;
  onPromoteVariationNode: (nodeId: string, toGlobal?: boolean) => void;
  onReorderVariationNode: (nodeId: string, delta: -1 | 1) => void;
  onDeleteVariationNode: (nodeId: string) => void;
  onTruncateAfterNode?: (nodeId: string) => void;
  onReturnToMainline: () => void;
  onDiscardVariation: () => void;
  onUpdateMoveAnnotation: (
    ply: number,
    isVariation: boolean,
    nag: MoveNag | undefined,
    comment: string,
    nodeId?: string,
  ) => void;
  onMirrorStudyTree: () => void;
  onPlayFromStudyPosition?: (override?: { pieces: Piece[]; turn: Camp }) => void;
  onEditStudyPosition?: (override?: { pieces: Piece[]; turn: Camp }) => void;
  onCopyCurrentFen?: (override?: { pieces: Piece[]; turn: Camp }) => void;
  onToggleCurrentFavorite: () => void;
  onSaveCurrentGame: () => void;
  onSaveAsNewToLibrary?: () => void;
  onLoadSampleGame: () => void;
  onShareReview?: (params: {
    accuracyRed: number | null;
    accuracyBlack: number | null;
    brilliantCount: number;
    openingName?: string | null;
  }) => Promise<'weapp' | 'web' | false>;
  onChangeReviewProfile: (p: GameReviewProfile) => void;
  onStartGameReview: () => void;
  onCancelGameReview: () => void;
  onStartRetryMistake: (mv: MoveRecord) => void;
  onDemoBestAlternative: (mv: MoveRecord) => void;
  isMistakeMoveSaved: (mv: MoveRecord) => boolean;
  getSavedMistakeCardId?: (mv: MoveRecord) => string | null;
  onAddMistakeCard: (mv: MoveRecord) => void;
  onAddAllMistakesToVault: (mvs: MoveRecord[]) => void;
  onStartMistakeDrill: (cardIds?: string[]) => void;
  onRevealMistakeDrillHint: () => void;
  onAdvanceMistakeDrill: () => void;
  onExitMistakeDrill: () => void;
  onChangeOpeningSourceMode: (mode: OpeningSourceMode) => void;
  onChangePrivateTreeFolderId: (id: string) => void;
  onMountExternalBookFiles: (files: File[]) => Promise<{ added: number; errors: string[] }>;
  onRemoveExternalBook: (id: string) => void;
  onEnableCloudBook: () => void;
  onRefreshCloudBook: () => void;
  onApplyOpeningPreset: (preset: OpeningPresetLine) => void;
  onOpenMatchingLibrary: (keyword: string) => void;
  onOpenPositionSearch: () => void;
}

export const WorkspaceRightSidebar: React.FC<WorkspaceRightSidebarProps> = React.memo((props) => {
  const { workspace, sidebarCollapsed, sidebarWidth, onChangeSidebarWidth, wideThreeCol = false, rightTab } = props;

  // 智能折叠引擎舱：在「回合棋谱」默认展开，在「复盘报告/定式参考/AI 教练」等长阅读面板默认收起为 32px 单行摘要条
  const [engineCompactOverrides, setEngineCompactOverrides] = React.useState<
    Partial<Record<StudyRightTab, boolean>>
  >({});
  const isEngineCompact =
    engineCompactOverrides[rightTab] ?? (rightTab !== 'moves');
  const handleToggleEngineCompact = React.useCallback(() => {
    setEngineCompactOverrides((prev) => {
      const current = prev[rightTab] ?? (rightTab !== 'moves');
      return { ...prev, [rightTab]: !current };
    });
  }, [rightTab]);

  // 监听 ≥1440px 宽屏三栏断点，避免窗口从窄屏拉宽时左右重复展示两个定式参考面板
  const [isWideViewport, setIsWideViewport] = React.useState<boolean>(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(min-width: 1440px)').matches
      : false,
  );
  React.useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 1440px)');
    const onChange = (ev: MediaQueryListEvent) => setIsWideViewport(ev.matches);
    setIsWideViewport(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  React.useEffect(() => {
    if (workspace === 'study' && wideThreeCol && isWideViewport && rightTab === 'opening') {
      props.onChangeRightTab('moves');
    }
  }, [workspace, wideThreeCol, isWideViewport, rightTab, props.onChangeRightTab]);

  // 可拖拽左边缘分隔条（340px–640px 且不超出 52vw，双击或按 Home 恢复 420px）
  const [draggingWidth, setDraggingWidth] = React.useState<number | null>(null);
  const effectiveWidth = draggingWidth ?? sidebarWidth;
  const clampSidebarWidth = React.useCallback((raw: number) => {
    const viewportCap =
      typeof window !== 'undefined' ? Math.floor(window.innerWidth * 0.52) : 640;
    const maxW = Math.min(640, Math.max(340, viewportCap));
    return Math.min(maxW, Math.max(340, Math.round(raw)));
  }, []);
  const handleStartResize = React.useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = sidebarWidth;
      let latestW = startW;
      const prevCursor = document.body.style.cursor;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
      const onMove = (ev: PointerEvent) => {
        const delta = startX - ev.clientX;
        latestW = clampSidebarWidth(startW + delta);
        setDraggingWidth(latestW);
      };
      const finish = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevUserSelect;
        setDraggingWidth(null);
        onChangeSidebarWidth(latestW);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
    },
    [sidebarWidth, clampSidebarWidth, onChangeSidebarWidth],
  );
  const handleResizeKeyDown = React.useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        onChangeSidebarWidth(clampSidebarWidth(sidebarWidth + 16));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        onChangeSidebarWidth(clampSidebarWidth(sidebarWidth - 16));
      } else if (e.key === 'Home') {
        e.preventDefault();
        onChangeSidebarWidth(420);
      }
    },
    [sidebarWidth, clampSidebarWidth, onChangeSidebarWidth],
  );

  // 引擎仓与下方棋谱区可拖拽水平分割比例（22%–68%，默认 34%，双击或按 Home 恢复）
  const asideRef = React.useRef<HTMLElement | null>(null);
  const [engineHeightPct, setEngineHeightPct] = React.useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('xiangqix.enginePanelHeightPct'));
      if (Number.isFinite(saved) && saved >= 22 && saved <= 68) return saved;
    } catch {
      // ignore storage errors
    }
    return 34;
  });
  const [draggingEnginePct, setDraggingEnginePct] = React.useState<number | null>(null);
  const effectiveEnginePct = draggingEnginePct ?? engineHeightPct;
  const clampEnginePct = React.useCallback((raw: number) => {
    return Math.min(68, Math.max(22, Math.round(raw)));
  }, []);
  const persistEnginePct = React.useCallback((pct: number) => {
    setEngineHeightPct(pct);
    try {
      localStorage.setItem('xiangqix.enginePanelHeightPct', String(pct));
    } catch {
      // ignore storage errors
    }
  }, []);
  const handleStartEngineResize = React.useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const containerHeight = asideRef.current?.clientHeight ?? 0;
      if (containerHeight <= 0) return;
      const startY = e.clientY;
      const startPct = engineHeightPct;
      let latestPct = startPct;
      const prevCursor = document.body.style.cursor;
      const prevUserSelect = document.body.style.userSelect;
      document.body.style.cursor = 'row-resize';
      document.body.style.userSelect = 'none';
      const onMove = (ev: PointerEvent) => {
        const deltaPct = ((ev.clientY - startY) / containerHeight) * 100;
        latestPct = clampEnginePct(startPct + deltaPct);
        setDraggingEnginePct(latestPct);
      };
      const finish = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', finish);
        window.removeEventListener('pointercancel', finish);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevUserSelect;
        setDraggingEnginePct(null);
        persistEnginePct(latestPct);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', finish);
      window.addEventListener('pointercancel', finish);
    },
    [engineHeightPct, clampEnginePct, persistEnginePct],
  );
  const handleEngineResizeKeyDown = React.useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        persistEnginePct(clampEnginePct(engineHeightPct + 4));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        persistEnginePct(clampEnginePct(engineHeightPct - 4));
      } else if (e.key === 'Home') {
        e.preventDefault();
        persistEnginePct(34);
      }
    },
    [engineHeightPct, clampEnginePct, persistEnginePct],
  );

  const coachCurrentFen = React.useMemo(
    () => boardFen(props.pieces, props.turn),
    [props.pieces, props.turn],
  );
  const coachIsVariation = getActiveBranchTimeline(props.studyMoveTree).isVariationActive;
  const coachStartFen = React.useMemo(
    () => startFenFromMoveList(props.activeMovesList, props.pieces, props.turn),
    [props.activeMovesList, props.pieces, props.turn],
  );
  const coachMovesUci = React.useMemo(
    () => props.activeMovesList.map((m) => moveToUci(m.from, m.to)),
    [props.activeMovesList],
  );
  const coachMainStartFen = React.useMemo(
    () => startFenFromMoveList(props.mainMoves, props.pieces, props.turn),
    [props.mainMoves, props.pieces, props.turn],
  );
  const coachMainMovesUci = React.useMemo(
    () => props.mainMoves.map((m) => moveToUci(m.from, m.to)),
    [props.mainMoves],
  );
  const coachCandidates = React.useMemo(
    () => multiPvToCoachCandidates(props.multiPvLines, 3),
    [props.multiPvLines],
  );
  const coachMoveComparison = React.useMemo(
    () =>
      moveRecordToComparison(
        props.activeMovesList,
        props.currentPly,
        coachIsVariation ? undefined : props.reviewRuntime?.annotations,
      ),
    [props.activeMovesList, props.currentPly, coachIsVariation, props.reviewRuntime?.annotations],
  );
  const coachOpeningName =
    props.reviewOpeningNameZh ??
    props.identifiedOpeningName ??
    props.lastMatchedOpeningInfo?.openingName ??
    null;
  const [coachMcpRunning, setCoachMcpRunning] = React.useState(false);
  const [coachMounted, setCoachMounted] = React.useState(rightTab === 'coach');
  React.useEffect(() => {
    if (rightTab === 'coach' && !coachMounted) {
      setCoachMounted(true);
    }
  }, [rightTab, coachMounted]);
  const [pendingCoachAction, setPendingCoachAction] = React.useState<CoachPendingAction | null>(
    null,
  );
  const coachCurrentMoveRecord = React.useMemo(() => {
    if (props.currentPly < 1 || props.currentPly > props.activeMovesList.length) return null;
    return props.activeMovesList[props.currentPly - 1] ?? null;
  }, [props.activeMovesList, props.currentPly]);

  const coachLegalMoveLookup = React.useMemo(() => {
    if (!coachMounted || rightTab !== 'coach') return undefined;
    const map = new Map<string, CoachLegalMoveTarget>();
    const zhToDigit: Record<string, string> = {
      一: '1', 二: '2', 三: '3', 四: '4', 五: '5', 六: '6', 七: '7', 八: '8', 九: '9',
    };
    const digitToZh: Record<string, string> = {
      '1': '一', '2': '二', '3': '三', '4': '四', '5': '五', '6': '六', '7': '七', '8': '八', '9': '九',
    };
    const addWithAlias = (target: CoachLegalMoveTarget) => {
      if (!target.notation) return;
      if (!map.has(target.notation)) {
        map.set(target.notation, target);
      }
      const alt = Array.from(target.notation)
        .map((ch) => zhToDigit[ch] ?? digitToZh[ch] ?? ch)
        .join('');
      if (alt && alt !== target.notation && !map.has(alt)) {
        map.set(alt, target);
      }
    };

    for (const line of props.multiPvLines) {
      if (line.firstMove?.notation) {
        addWithAlias({
          from: line.firstMove.from,
          to: line.firstMove.to,
          notation: line.firstMove.notation,
          kind: 'current',
        });
      }
    }
    for (const pc of props.pieces) {
      if (pc.camp !== props.turn) continue;
      const targets = getLegalMovesForPiece(pc, props.pieces);
      const from = { row: pc.row, col: pc.col };
      for (const to of targets) {
        const notation = formatChineseMoveNotation(pc, from, to, props.pieces);
        if (notation) {
          addWithAlias({ from, to, notation, kind: 'current' });
        }
      }
    }
    if (
      coachCurrentMoveRecord?.bestAlternative &&
      coachCurrentMoveRecord.bestFrom &&
      coachCurrentMoveRecord.bestTo &&
      !coachIsVariation
    ) {
      addWithAlias({
        from: coachCurrentMoveRecord.bestFrom,
        to: coachCurrentMoveRecord.bestTo,
        notation: coachCurrentMoveRecord.bestAlternative,
        kind: 'alternative',
        moveRecord: coachCurrentMoveRecord,
      });
    }
    return map;
  }, [
    coachMounted,
    rightTab,
    props.pieces,
    props.turn,
    props.multiPvLines,
    coachCurrentMoveRecord,
    coachIsVariation,
  ]);

  const handlePlayCoachMove = React.useCallback(
    (target: CoachLegalMoveTarget) => {
      props.onHoverArrow(null);
      if (target.kind === 'alternative' && target.moveRecord) {
        props.onDemoBestAlternative(target.moveRecord);
        return;
      }
      props.onExecuteMoveOnBoard(target.from, target.to);
    },
    [props.onHoverArrow, props.onDemoBestAlternative, props.onExecuteMoveOnBoard],
  );

  const handleSaveCoachCommentaryToNote = React.useCallback(
    (ply: number, rawCommentary: string, nodeId?: string, isVar?: boolean) => {
      const formatted = formatCoachCommentaryForNote(rawCommentary);
      if (!formatted) return;
      const tagged = `[AI教练] ${formatted}`;
      const targetNode = nodeId ? props.studyMoveTree.nodes[nodeId] : undefined;
      const existingComment = (
        targetNode
          ? targetNode.id === props.studyMoveTree.rootId
            ? targetNode.comment
            : targetNode.move?.comment
          : ply > 0
            ? props.activeMovesList[ply - 1]?.comment
            : props.studyMoveTree.nodes[props.studyMoveTree.rootId]?.comment
      )?.trim();
      const existingNag = targetNode?.move?.nag ?? (ply > 0 ? props.activeMovesList[ply - 1]?.nag : undefined);
      if (existingComment && existingComment.includes(formatted)) {
        return;
      }
      const merged = existingComment ? `${existingComment}\n${tagged}` : tagged;
      props.onUpdateMoveAnnotation(
        ply,
        Boolean(isVar),
        existingNag,
        merged,
        nodeId ?? props.studyMoveTree.activeNodeId,
      );
    },
    [props.studyMoveTree, props.activeMovesList, props.onUpdateMoveAnnotation],
  );
  const liveBroadcast = useLiveCoachBroadcast({
    currentFen: coachCurrentFen,
    startFen: coachStartFen,
    movesUci: coachMovesUci,
    currentPly: props.currentPly,
    openingNameZh: coachOpeningName,
    candidates: coachCandidates,
    moveComparison: coachMoveComparison,
    pausedByWorkspace: workspace === 'setup',
    entitled: Boolean(props.canUseLiveBroadcast),
  });
  const lastLiveSyncSigRef = React.useRef<string>('');

  React.useEffect(() => {
    let active = true;
    coachGetConfig()
      .then((cfg) => {
        if (active) setCoachMcpRunning(cfg.mcpRunning);
      })
      .catch(() => {});
    const unsubscribe = subscribeCoachConfigChanged((cfg) => {
      if (active) setCoachMcpRunning(cfg.mcpRunning);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const triggerCoachAction = React.useCallback(
    (type: 'position' | 'review', question?: string) => {
      setPendingCoachAction({ type, nonce: Date.now(), question });
      props.onChangeRightTab('coach');
    },
    [props.onChangeRightTab],
  );

  const coachReviewJson = React.useMemo(() => {
    if (props.reviewRuntime?.status !== 'done') return null;
    if (!coachMcpRunning && rightTab !== 'coach') return null;
    const snap = snapshotFromRuntime(props.reviewRuntime);
    return snap ? serializeReview(snap) : null;
  }, [props.reviewRuntime, coachMcpRunning, rightTab]);

  // Only push live board/engine snapshots over IPC when the opt-in local MCP server is running,
  // avoiding unnecessary IPC + reviewJson serialization overhead during normal gameplay/analysis.
  React.useEffect(() => {
    if (!coachMcpRunning) {
      lastLiveSyncSigRef.current = '';
      return;
    }
    const topSig = coachCandidates
      .map((c) => `${c.pvUci[0] ?? ''}:${c.mate ?? c.redCp ?? ''}:${c.depth}`)
      .join(',');
    const sig = `${coachCurrentFen}|${props.currentPly}|${coachMovesUci.length}|${topSig}|${coachMoveComparison?.ply ?? ''}|${coachReviewJson ? coachReviewJson.length : 0}`;
    if (sig === lastLiveSyncSigRef.current) return;

    const timer = window.setTimeout(() => {
      lastLiveSyncSigRef.current = sig;
      void coachUpdateLiveContext({
        fen: coachCurrentFen,
        startFen: coachStartFen,
        movesUci: coachMovesUci,
        currentPly: props.currentPly,
        openingNameZh: coachOpeningName,
        redPlayer: props.metadata.redPlayer,
        blackPlayer: props.metadata.blackPlayer,
        result: props.metadata.result,
        candidates: coachCandidates,
        moveComparison: coachMoveComparison,
        reviewJson: coachReviewJson,
      });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [
    coachMcpRunning,
    coachCurrentFen,
    coachStartFen,
    coachMovesUci,
    props.currentPly,
    coachOpeningName,
    props.metadata.redPlayer,
    props.metadata.blackPlayer,
    props.metadata.result,
    coachCandidates,
    coachMoveComparison,
    coachReviewJson,
  ]);

  const effectiveIsAnalyzing = props.isAnalyzing && !props.linkAutoPlayActive;
  const isRetryBlindActive = props.retryMistakePly !== null;
  const engineMasked = props.isStudySpoilerMasked || isRetryBlindActive;
  const engineExpandedNeedsFlexHeight =
    effectiveIsAnalyzing || props.compareMode || props.engineStatus !== 'ready';

  return (
    <aside
      ref={asideRef}
      style={{ width: `${effectiveWidth}px`, maxWidth: '52vw' }}
      className={`${sidebarCollapsed ? 'hidden' : 'flex'} h-full min-h-0 border-l xq-surface flex-col shrink-0 relative`}
    >
      {/* 可拖拽左边缘分割热区（支持自由调宽，双击或按 Home 复原 420px） + 居中悬浮收起手柄 */}
      <div className="absolute -left-1.5 top-0 bottom-0 w-3 z-20 group/edge">
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-valuenow={effectiveWidth}
          aria-valuemin={340}
          aria-valuemax={640}
          aria-label="拖拽或按左右方向键调节右侧面板宽度（双击恢复默认宽度）"
          title="拖拽调节右侧面板宽度（双击恢复默认 420px）"
          onPointerDown={handleStartResize}
          onDoubleClick={() => onChangeSidebarWidth(420)}
          onKeyDown={handleResizeKeyDown}
          className={`absolute left-0.5 top-0 bottom-0 w-2 cursor-col-resize flex items-center justify-center focus:outline-none focus-visible:bg-[var(--xq-accent-gold)]/25 ${
            draggingWidth !== null ? 'bg-[var(--xq-accent-gold)]/25' : 'hover:bg-[var(--xq-accent-gold)]/18'
          } transition-colors`}
        >
          <span className="w-0.5 h-10 rounded-full bg-[var(--xq-border-strong)] opacity-0 group-hover/edge:opacity-100 transition-opacity" />
          {draggingWidth !== null && (
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 px-1.5 py-0.5 rounded bg-[var(--xq-bg-elevated)] border xq-border-strong font-mono-tabular text-xs font-semibold text-[var(--xq-accent-gold)] shadow-md whitespace-nowrap">
              {draggingWidth}px
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={props.onCollapseSidebar}
          title="收起右侧栏（全屏专注盘面）"
          aria-label="收起右侧栏"
          className="flex absolute -left-1.5 top-1/2 -translate-y-1/2 w-5 h-9 rounded-full border xq-elevated hover:bg-[var(--xq-bg-hover)] items-center justify-center shadow cursor-pointer opacity-0 group-hover/edge:opacity-100 focus-visible:opacity-100 transition-opacity"
        >
          <ChevronRight className="w-3.5 h-3.5 xq-text-secondary" />
        </button>
      </div>

      {workspace === 'study' && isEngineCompact && props.engineStatus === 'ready' ? (
        <EngineCompactStrip
          isAnalyzing={effectiveIsAnalyzing}
          analysisDisabled={
            props.reviewRuntime?.status === 'running' || Boolean(props.linkAutoPlayActive)
          }
          analysisBlockedReason={
            props.reviewRuntime?.status === 'running'
              ? '棋谱分析进行中，请先取消后再开始实时分析'
              : props.linkAutoPlayActive
                ? '自动走棋进行中，已暂停实时分析以保障走子算力（切换观棋或断开连线后可用）'
                : null
          }
          masked={engineMasked}
          topLine={props.analysisFresh ? (props.multiPvLines[0] ?? null) : null}
          streamDepth={props.streamTelemetry.depth}
          onToggleAnalysis={props.onToggleLiveAnalysis}
          onExpand={handleToggleEngineCompact}
        />
      ) : workspace === 'study' ? (
        <>
        <div
          style={
            engineExpandedNeedsFlexHeight
              ? { height: `${effectiveEnginePct}%` }
              : { maxHeight: `${effectiveEnginePct}%` }
          }
          className="relative z-10 flex flex-col shrink-0 min-h-0"
        >
        <EnginePanel
          engineStatus={props.engineStatus}
          installProgress={props.installProgress}
          isAnalyzing={effectiveIsAnalyzing}
          depthCeiling={props.depthCeiling}
          multiPvCount={props.multiPvCount}
          onChangeMultiPvCount={props.onChangeMultiPvCount}
          onChangeDepthCeiling={props.onChangeDepthCeiling}
          scrubGlance={props.scrubGlance}
          isSettled={props.isSettled}
          secondarySettled={props.secondarySettled}
          linkObserveActive={props.linkObserveActive}
          syncStudyStrength={props.syncStudyStrength}
          observeDeepOverride={props.observeDeepOverride}
          backpressureActive={props.backpressureActive}
          onToggleObserveDeep={props.onToggleObserveDeep}
          streamTelemetry={props.streamTelemetry}
          currentTurn={props.turn}
          lines={props.analysisFresh ? props.multiPvLines : []}
          installProgressMessage={props.installProgressMessage}
          engineLabel={props.engineLabel}
          engineFullName={props.engineFullName}
          workspace={workspace}
          compareMode={props.compareMode}
          compareDisabledReason={props.compareReason}
          compareRequiresPro={props.canUseCompareMode === false}
          secondaryLines={props.freshSecondaryLines}
          secondaryEngineName={props.secondaryEngineName}
          hasSecondaryEngine={props.secondaryEnginePath.length > 0}
          secondaryStarted={props.secondaryStarted}
          secondaryStarting={props.secondaryStarting}
          secondaryError={props.secondaryError}
          primaryError={props.primaryError}
          onPickSecondaryEngine={props.onPickSecondaryEngine}
          onImportSecondaryEngineArchive={props.onImportSecondaryEngineArchive}
          onUseBuiltinSecondaryEngine={props.onUseBuiltinSecondaryEngine}
          onRetryPrimaryEngine={props.onRetryPrimaryEngine}
          onRetrySecondaryEngine={props.onRetrySecondaryEngine}
          onOpenEngineHelp={() => props.onOpenModal('help', { helpTab: 'faq' })}
          masked={engineMasked}
          maskedReasonText={
            isRetryBlindActive
              ? '失误重练中 · 引擎推荐已暂隐，请独立找出最佳正着'
              : props.mistakeDrillState?.active
                ? '错题盲测抽考中 · 主引擎估值已锁定，请独立找出最佳着法'
                : '讲棋防剧透遮罩已开启 · 点「恢复显示」或按 G 展开'
          }
          onRevealMasked={
            isRetryBlindActive || props.mistakeDrillState?.active
              ? undefined
              : props.onToggleLectureSpoilerMask
          }
          analysisBlockedReason={
            props.reviewRuntime?.status === 'running'
              ? '棋谱分析进行中，请先取消后再开始实时分析'
              : props.linkAutoPlayActive
                ? '自动走棋进行中，已暂停实时分析以保障走子算力（切换观棋或断开连线后可用）'
                : null
          }
          onImportEngineArchive={props.onImportEngineArchive}
          onOpenEngineGuidePage={props.onOpenEngineGuidePage}
          onOpenEngineSettings={() => props.onOpenModal('settings')}
          onToggleAnalysis={props.onToggleLiveAnalysis}
          onToggleCompare={props.onToggleCompareMode}
          onCollapseEngine={props.engineStatus === 'ready' ? handleToggleEngineCompact : undefined}
          onSelectMultiPVMove={props.onExecuteMoveOnBoard}
          onPlayMultiPVStep={props.onPlayMultiPVStep}
          onInsertMultiPVLine={props.onInsertMultiPVLine}
          onHoverMultiPVMove={props.onHoverArrow}
        />
        </div>
        {/* 引擎仓与下方棋谱区之间的可拖拽水平分隔条（待命单行态仅保留 1px 底边线） */}
        {engineExpandedNeedsFlexHeight ? (
          <div
            role="separator"
            tabIndex={0}
            aria-orientation="horizontal"
            aria-valuenow={effectiveEnginePct}
            aria-valuemin={22}
            aria-valuemax={68}
            aria-label="拖拽或按上下方向键调节引擎仓高度（双击恢复默认比例）"
            title="拖拽调节引擎仓高度（双击恢复默认比例）"
            onPointerDown={handleStartEngineResize}
            onDoubleClick={() => persistEnginePct(34)}
            onKeyDown={handleEngineResizeKeyDown}
            className={`h-1.5 shrink-0 border-y xq-border cursor-row-resize flex items-center justify-center group focus:outline-none focus-visible:bg-[var(--xq-accent-gold)]/25 transition-colors ${
              draggingEnginePct !== null
                ? 'bg-[var(--xq-accent-gold)]/25'
                : 'bg-[var(--xq-bg-canvas)]/40 hover:bg-[var(--xq-accent-gold)]/18'
            }`}
          >
            <span className="w-8 h-0.5 rounded-full bg-[var(--xq-border-strong)] opacity-60 group-hover:opacity-100 transition-opacity" />
          </div>
        ) : (
          <div className="border-b xq-border shrink-0" />
        )}
        </>
      ) : null}

      {workspace === 'play' ? (
        <React.Suspense fallback={PANEL_LOADING_FALLBACK}>
          <PlayWorkbench
            playOpponentMode={props.playOpponentMode}
            playHumanCamp={props.playHumanCamp}
            handicap={props.handicap}
            skillTier={props.skillTier}
            playUseOpeningBook={props.playUseOpeningBook}
            playFullStrengthMoveTimeMs={props.playFullStrengthMoveTimeMs}
            effectiveThreads={props.effectiveThreads}
            effectiveHashMb={props.effectiveHashMb}
            engineIsBuiltin={props.engineIsBuiltin}
            engineLabel={props.engineLabel}
            builtinTbReady={props.builtinTbReady}
            playCustomPosition={props.playCustomPosition}
            clockPresetId={props.clockPresetId}
            clockPaused={props.clockPaused}
            turn={props.turn}
            mainMoves={props.mainMoves}
            currentPly={props.currentPly}
            isBotThinking={props.isBotThinking}
            isEvaluatingDraw={props.isEvaluatingDraw}
            effectiveTerminal={props.effectiveTerminal}
            playActionNotice={props.playActionNotice}
            onStartPlayGame={props.onStartPlayGame}
            onChangeSkillTier={props.onChangeSkillTier}
            onChangePlayUseOpeningBook={props.onChangePlayUseOpeningBook}
            onChangePlayFullStrengthMoveTimeMs={props.onChangePlayFullStrengthMoveTimeMs}
            onPlayMoveNow={props.onPlayMoveNow}
            onOpenEngineSettings={() => props.onOpenModal('settings', { settingsTab: 'engine' })}
            onChangeClockPreset={props.onChangeClockPreset}
            onToggleClockPaused={props.onToggleClockPaused}
            onOfferDraw={props.onOfferDraw}
            onResign={props.onResign}
            onJumpPly={(ply) => props.onJumpPly(ply, false)}
            onAnalyzeThisGame={props.onAnalyzeThisGame}
            onTransferPlayToStudy={props.onTransferPlayToStudy}
          />
        </React.Suspense>
      ) : workspace === 'setup' ? (
        <React.Suspense fallback={PANEL_LOADING_FALLBACK}>
          <SetupWorkbench
            pieces={props.pieces}
            useTraditionalChar={props.useTraditionalChar}
            flipped={props.flipped}
            setupSelectedTemplate={props.setupSelectedTemplate}
            setupTurn={props.setupTurn}
            validation={props.setupValidation}
            setupPlacementError={props.setupPlacementError}
            hasBoardAnnotations={props.hasBoardAnnotations}
            onSelectSetupTemplate={props.onSelectSetupTemplate}
            onChangeSetupTurn={props.onChangeSetupTurn}
            onClearSetupToKings={props.onClearSetupToKings}
            onResetSetupInitial={props.onResetSetupInitial}
            onMirrorSetup={props.onMirrorSetup}
            onFlipBoard={props.onFlipBoard}
            onClearBoardAnnotations={props.onClearBoardAnnotations}
            onApplySetupFen={props.onApplySetupFen}
            onFinishSetup={props.onFinishSetup}
            onFinishSetupToPlay={props.onFinishSetupToPlay}
          />
        </React.Suspense>
      ) : workspace === 'study' ? (
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
          {props.mistakeDrillState?.active && props.activeDrillCard && (
            <div className="px-3.5 py-2 border-b xq-border bg-[var(--xq-accent-gold)]/12 space-y-1.5 text-xs shrink-0">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0 flex-wrap">
                  <span className="font-semibold text-[var(--xq-accent-gold)]">
                    错题盲测第 {props.mistakeDrillState.currentIndex + 1}/
                    {props.mistakeDrillState.queueIds.length} 题 · {props.activeDrillCard.openingTag}
                  </span>
                  <span
                    className={`px-1.5 py-0.5 rounded text-xs font-semibold border leading-none whitespace-nowrap ${
                      props.turn === 'red'
                        ? 'bg-[var(--xq-accent-crimson)]/12 text-[var(--xq-accent-crimson)] border-[var(--xq-accent-crimson)]/40'
                        : 'bg-[var(--xq-eval-black)] text-[#EFE6D8] border-[var(--xq-border-strong)]'
                    }`}
                  >
                    轮到{props.turn === 'red' ? '红方' : '黑方'}执子
                  </span>
                </div>
                <button
                  type="button"
                  onClick={props.onExitMistakeDrill}
                  className="xq-text-muted hover:text-[var(--xq-text-primary)] cursor-pointer whitespace-nowrap shrink-0"
                >
                  退出抽考
                </button>
              </div>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span
                  className={`leading-relaxed ${
                    props.mistakeDrillState.lastAttemptStatus === 'wrong'
                      ? 'text-[var(--xq-accent-crimson)] font-medium'
                      : props.mistakeDrillState.lastAttemptStatus === 'correct'
                        ? 'text-[var(--xq-accent-jade)] font-medium'
                        : 'xq-text-secondary'
                  }`}
                >
                  {props.mistakeDrillState.lastAttemptFeedback ||
                    `原局${props.activeDrillCard.quality}着：${props.activeDrillCard.wrongMove.notation}，请在左侧盘面找出更佳正着`}
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  {props.mistakeDrillState.lastAttemptStatus !== 'correct' && (
                    <button
                      type="button"
                      onClick={props.onRevealMistakeDrillHint}
                      className="text-[var(--xq-accent-gold)] hover:underline cursor-pointer"
                    >
                      查看提示
                    </button>
                  )}
                  {props.mistakeDrillState.lastAttemptStatus === 'correct' && (
                    <button
                      type="button"
                      onClick={props.onAdvanceMistakeDrill}
                      className="px-2 py-0.5 rounded xq-btn-primary cursor-pointer"
                    >
                      {props.mistakeDrillState.currentIndex + 1 >=
                      props.mistakeDrillState.queueIds.length
                        ? '完成抽考'
                        : '下一题 →'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          <div className="px-3.5 pt-2.5 border-b xq-border flex items-center justify-between gap-1 shrink-0">
            <div className="flex items-center gap-3.5 text-[12.5px] font-medium">
              <button
                type="button"
                onClick={() => props.onChangeRightTab('moves')}
                className={`pb-2.5 border-b-2 transition-colors flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                  rightTab === 'moves'
                    ? 'border-[var(--xq-accent-gold)] text-[var(--xq-accent-gold)] font-semibold'
                    : 'border-transparent xq-text-secondary hover:text-[var(--xq-text-primary)]'
                }`}
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>回合棋谱</span>
              </button>

              <button
                type="button"
                onClick={() => props.onChangeRightTab('opening')}
                className={`${wideThreeCol ? 'flex min-[1440px]:hidden' : 'flex'} pb-2.5 border-b-2 transition-colors items-center gap-1 cursor-pointer whitespace-nowrap ${
                  rightTab === 'opening'
                    ? 'border-[var(--xq-accent-gold)] text-[var(--xq-accent-gold)] font-semibold'
                    : 'border-transparent xq-text-secondary hover:text-[var(--xq-text-primary)]'
                }`}
              >
                <BookMarked className="w-3.5 h-3.5" />
                <span>定式参考</span>
              </button>

              <button
                type="button"
                onClick={() => props.onChangeRightTab('review')}
                className={`pb-2.5 border-b-2 transition-colors flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                  rightTab === 'review'
                    ? 'border-[var(--xq-accent-gold)] text-[var(--xq-accent-gold)] font-semibold'
                    : 'border-transparent xq-text-secondary hover:text-[var(--xq-text-primary)]'
                }`}
              >
                <Award className="w-3.5 h-3.5" />
                <span>复盘报告</span>
              </button>

              <button
                type="button"
                onClick={() => props.onChangeRightTab('coach')}
                className={`pb-2.5 border-b-2 transition-colors flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                  rightTab === 'coach'
                    ? 'border-[var(--xq-accent-gold)] text-[var(--xq-accent-gold)] font-semibold'
                    : 'border-transparent xq-text-secondary hover:text-[var(--xq-text-primary)]'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>AI 教练</span>
                {liveBroadcast.enabled && (
                  <span
                    title={liveBroadcast.autoNarrate ? '直播 AI 讲棋推流运行中' : '直播 AI 讲棋推流已开启'}
                    className={`w-1.5 h-1.5 rounded-full ${
                      liveBroadcast.narrating
                        ? 'bg-[var(--xq-accent-crimson)] animate-ping'
                        : liveBroadcast.autoNarrate
                          ? 'bg-[var(--xq-accent-jade)] animate-pulse'
                          : 'bg-[var(--xq-accent-gold)]'
                    }`}
                  />
                )}
              </button>
            </div>
          </div>

          {liveBroadcast.enabled && rightTab !== 'coach' && (
            <div className="px-3 py-1.5 border-b xq-border bg-[var(--xq-accent-crimson)]/8 flex items-center justify-between gap-2 text-xs shrink-0">
              <button
                type="button"
                onClick={() => props.onChangeRightTab('coach')}
                title="切换到 AI 教练查看播报日志"
                className="flex items-center gap-1.5 min-w-0 text-left cursor-pointer hover:opacity-85"
              >
                <Radio
                  className={`w-3.5 h-3.5 shrink-0 ${
                    liveBroadcast.narrating
                      ? 'text-[var(--xq-accent-crimson)] animate-pulse'
                      : liveBroadcast.autoNarrate
                        ? 'text-[var(--xq-accent-jade)]'
                        : 'text-[var(--xq-accent-gold)]'
                  }`}
                />
                <span className="font-semibold xq-text-primary truncate">
                  {liveBroadcast.narrating
                    ? 'AI 讲棋播报中…'
                    : liveBroadcast.autoNarrate
                      ? 'AI 讲棋推流中'
                      : '推流已暂停'}
                </span>
              </button>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => void liveBroadcast.toggleAutoNarrate()}
                  title={liveBroadcast.autoNarrate ? '暂停落子自动讲棋' : '恢复落子自动讲棋'}
                  className="px-1.5 py-0.5 rounded xq-btn-secondary text-[11px] inline-flex items-center gap-1 cursor-pointer"
                >
                  {liveBroadcast.autoNarrate ? (
                    <>
                      <Pause className="w-2.5 h-2.5" />
                      <span>暂停</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-2.5 h-2.5 text-[var(--xq-accent-jade)]" />
                      <span>恢复</span>
                    </>
                  )}
                </button>
                {liveBroadcast.narrating && (
                  <button
                    type="button"
                    onClick={() => void liveBroadcast.stopNarration()}
                    title="立即停止当前播报"
                    className="px-1.5 py-0.5 rounded bg-[var(--xq-accent-crimson)]/15 text-[var(--xq-accent-crimson)] hover:bg-[var(--xq-accent-crimson)]/25 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Square className="w-2.5 h-2.5 fill-current" />
                    <span>停止</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={liveBroadcast.togglingEnabled}
                  onClick={() => void liveBroadcast.setBroadcastEnabled(false)}
                  title="停止直播 AI 讲棋推流"
                  className="px-1.5 py-0.5 rounded xq-btn-secondary text-[11px] text-[var(--xq-accent-crimson)] cursor-pointer disabled:opacity-60"
                >
                  下播
                </button>
              </div>
            </div>
          )}

          {coachMounted && (
            <div className={rightTab === 'coach' ? 'flex-1 min-h-0 flex flex-col' : 'hidden'}>
              <React.Suspense fallback={PANEL_LOADING_FALLBACK}>
                <AiCoachPanel
                  isVisible={rightTab === 'coach'}
                  currentFen={coachCurrentFen}
                  startFen={coachStartFen}
                  movesUci={coachMovesUci}
                  reviewStartFen={coachMainStartFen}
                  reviewMovesUci={coachMainMovesUci}
                  currentPly={props.currentPly}
                  totalPlies={props.activeMovesList.length}
                  currentNodeId={props.studyMoveTree.activeNodeId}
                  isVariationActive={coachIsVariation}
                  currentMoveRecord={coachCurrentMoveRecord}
                  openingNameZh={coachOpeningName}
                  redPlayer={props.metadata.redPlayer}
                  blackPlayer={props.metadata.blackPlayer}
                  resultText={props.metadata.result}
                  candidates={coachCandidates}
                  moveComparison={coachMoveComparison}
                  reviewJson={coachReviewJson}
                  hasCompletedReview={props.reviewRuntime?.status === 'done'}
                  isEngineReady={props.engineStatus === 'ready'}
                  isEngineAnalyzing={props.isAnalyzing}
                  onStartEngineAnalysis={
                    props.engineStatus === 'ready' &&
                    !props.isAnalyzing &&
                    props.reviewRuntime?.status !== 'running' &&
                    !props.linkAutoPlayActive
                      ? props.onToggleLiveAnalysis
                      : undefined
                  }
                  onJumpToPly={(ply) => props.onJumpPly(ply, false)}
                  onSaveCommentaryToNote={handleSaveCoachCommentaryToNote}
                  legalMoveLookup={coachLegalMoveLookup}
                  onHoverCoachMove={props.onHoverArrow}
                  onPlayCoachMove={handlePlayCoachMove}
                  pendingAction={pendingCoachAction}
                  onConsumePendingAction={() => setPendingCoachAction(null)}
                  cloudSignedIn={Boolean(props.cloudSignedIn)}
                  canUseAiCoach={Boolean(props.canUseAiCoach)}
                  onOpenMembership={() => props.onOpenModal('account', { returnTo: 'close', requirePro: true })}
                  onOpenSettings={() => props.onOpenModal('settings', { settingsTab: 'ai-coach' })}
                  onMcpRunningChange={setCoachMcpRunning}
                  liveBroadcast={liveBroadcast}
                />
              </React.Suspense>
            </div>
          )}

          {rightTab === 'coach' ? null : rightTab === 'opening' ? (
            <React.Suspense fallback={PANEL_LOADING_FALLBACK}>
              <OpeningBookPanel
                turn={props.turn}
                currentPly={props.currentPly}
                activeMoves={props.activeMovesList}
                matchedNode={props.matchedOpeningNode}
                lastMatchedInfo={props.lastMatchedOpeningInfo}
                matchedLibraryCount={props.matchedLibraryCount}
                activeMatchKeyword={props.activeMatchKeyword}
                isMirroredMatch={props.isMirroredOpeningMatch}
                positionHitsCount={props.positionHitsCount}
                sourceMode={props.openingSourceMode}
                onChangeSourceMode={props.onChangeOpeningSourceMode}
                privateTreeFolderId={props.privateTreeFolderId}
                onChangePrivateTreeFolderId={props.onChangePrivateTreeFolderId}
                libraryFolders={props.libraryFolders}
                personalTreeStats={props.personalTreeStats}
                personalMatchedNode={props.personalMatchedNode}
                isPersonalMirrored={props.isPersonalMirrored}
                externalBooks={props.externalBooks}
                externalMatchedMoves={props.externalMatchedMoves}
                isExternalMirrored={props.isExternalMirrored}
                externalMatchedBookNames={props.externalMatchedBookNames}
                onMountExternalBookFiles={props.onMountExternalBookFiles}
                onRemoveExternalBook={props.onRemoveExternalBook}
                cloudBookEnabled={props.cloudBookEnabled}
                cloudBookChannel={props.cloudBookChannel}
                onEnableCloudBook={props.onEnableCloudBook}
                onOpenAccount={() => props.onOpenModal('account', { returnTo: 'close' })}
                cloudBookStatus={props.cloudBookStatus}
                cloudBookMoves={props.cloudBookMoves}
                cloudBookMessage={props.cloudBookMessage}
                onRefreshCloudBook={props.onRefreshCloudBook}
                onOpenSettingsModal={() => props.onOpenModal('settings')}
                onSelectOpeningMove={props.onExecuteMoveOnBoard}
                onHoverOpeningMove={props.onHoverArrow}
                onJumpToPly={(ply) => props.onJumpPly(ply, false)}
                onApplyOpeningPreset={props.onApplyOpeningPreset}
                onOpenMatchingLibrary={props.onOpenMatchingLibrary}
                onOpenPositionSearch={props.onOpenPositionSearch}
                masked={props.isStudySpoilerMasked}
                onRevealMasked={
                  props.mistakeDrillState?.active ? undefined : props.onToggleLectureSpoilerMask
                }
              />
            </React.Suspense>
          ) : rightTab === 'moves' ? (
            <MoveList
              mainMoves={props.mainMoves}
              variationMoves={props.variationMoves}
              branchOriginPly={props.branchOriginPly}
              moveTree={props.studyMoveTree}
              currentPly={props.currentPly}
              metadata={props.metadata}
              linkUiState={props.linkUiState}
              isDetachedFromLive={props.isDetachedFromLive}
              linkLiveTipPly={props.linkLiveTipPly}
              onSelectPly={(ply, useVar) => props.onJumpPly(ply, useVar)}
              onSelectNode={props.onSelectTreeNode}
              onPromoteVariationToMain={() =>
                props.onPromoteVariationNode(props.studyMoveTree.activeNodeId, true)
              }
              onPromoteVariationNode={props.onPromoteVariationNode}
              onReorderVariationNode={props.onReorderVariationNode}
              onDeleteVariationNode={props.onDeleteVariationNode}
              onTruncateAfterNode={props.onTruncateAfterNode}
              onReturnToMainline={props.onReturnToMainline}
              onDiscardVariation={props.onDiscardVariation}
              onOpenGameInfo={() => props.onOpenModal('game-info')}
              onUpdateMoveAnnotation={props.onUpdateMoveAnnotation}
              lectureSpoilerMask={props.isStudySpoilerMasked && !props.mistakeDrillState?.active}
              onToggleLectureSpoilerMask={props.onToggleLectureSpoilerMask}
              onMirrorMoveTree={props.onMirrorStudyTree}
              onPlayFromPosition={props.onPlayFromStudyPosition}
              onEditPosition={props.onEditStudyPosition}
              onCopyFen={props.onCopyCurrentFen}
              onToggleFavorite={props.onToggleCurrentFavorite}
              onSaveToLibrary={props.onSaveCurrentGame}
              onSaveAsNewToLibrary={props.onSaveAsNewToLibrary}
              canSaveToLibrary={props.canSaveCurrentGame}
              isExistingUserSave={props.isExistingUserSave}
              autoSaveState={props.autoSaveState}
              isLibraryLinked={props.activeLibraryGameId != null}
              onOpenOpeningTab={() => props.onChangeRightTab('opening')}
              onLoadSampleGame={props.onLoadSampleGame}
              onOpenImportModal={() => props.onOpenModal('fen-pgn', { importMode: 'fen-pgn' })}
              onOpenExportModal={() => props.onOpenModal('fen-pgn', { ioTab: 'export' })}
              onOpenLibraryModal={() => props.onOpenModal('library')}
              onAnalyzeThisGame={props.onAnalyzeThisGame}
              hasCompletedReview={props.reviewRuntime?.status === 'done'}
            />
          ) : (
            <React.Suspense fallback={PANEL_LOADING_FALLBACK}>
              <GameReviewPanel
                moves={props.mainMoves}
                currentPly={props.currentPly}
                retryMistakePly={props.retryMistakePly}
                retryFeedback={props.retryFeedback}
                retryHintRevealed={props.retryHintRevealed}
                retryTargetNotation={props.retryTargetNotation}
                onRevealRetryHint={props.onRevealRetryHint}
                onClearRetryFeedback={props.onClearRetryFeedback}
                accuracyRed={props.reviewAccuracy.red}
                accuracyBlack={props.reviewAccuracy.black}
                openingNameZh={
                  props.reviewOpeningNameZh ??
                  props.identifiedOpeningName ??
                  props.lastMatchedOpeningInfo?.openingName ??
                  null
                }
                reviewStatus={
                  props.engineStatus !== 'ready' && props.reviewRuntime?.status !== 'done'
                    ? 'unavailable'
                    : (props.reviewRuntime?.status ?? 'idle')
                }
                reviewProgress={
                  props.reviewRuntime
                    ? {
                        done: props.reviewRuntime.donePlies,
                        total: props.reviewRuntime.totalPlies,
                        etaMs: props.reviewRuntime.etaMs ?? null,
                      }
                    : null
                }
                reviewProfile={props.gameReviewProfile}
                reviewedProfile={
                  props.reviewRuntime?.status === 'done' ? props.reviewRuntime.profile : null
                }
                phases={props.reviewRuntime?.report?.phases ?? null}
                startEvalScore={
                  props.reviewRuntime?.status === 'done' &&
                  props.reviewRuntime.evals[0] &&
                  Number.isFinite(props.reviewRuntime.evals[0].redCp)
                    ? decodeRedCpToEval(props.reviewRuntime.evals[0].redCp).scorePawns
                    : null
                }
                startMateIn={
                  props.reviewRuntime?.status === 'done' &&
                  props.reviewRuntime.evals[0] &&
                  Number.isFinite(props.reviewRuntime.evals[0].redCp)
                    ? decodeRedCpToEval(props.reviewRuntime.evals[0].redCp).mateIn
                    : undefined
                }
                liveEvals={props.reviewRuntime?.evals ?? null}
                onChangeProfile={props.onChangeReviewProfile}
                onStartReview={props.onStartGameReview}
                onCancelReview={props.onCancelGameReview}
                onJumpPly={(ply) => {
                  props.onJumpPly(ply, false);
                  props.onClearRetryFeedback?.();
                }}
                onStartRetryMistake={props.onStartRetryMistake}
                onDemoBestAlternative={props.onDemoBestAlternative}
                onHoverBestMove={props.onHoverArrow}
                isOnVariation={
                  getActiveBranchTimeline(props.studyMoveTree).isVariationActive
                }
                onReturnToMainline={props.onReturnToMainline}
                isMistakeSaved={props.isMistakeMoveSaved}
                getSavedMistakeCardId={props.getSavedMistakeCardId}
                onAddMistakeCard={props.onAddMistakeCard}
                onAddAllMistakesToVault={props.onAddAllMistakesToVault}
                onStartCurrentGameMistakeDrill={(cardIds) => props.onStartMistakeDrill(cardIds)}
                onLoadSampleGame={props.onLoadSampleGame}
                onShareReview={props.onShareReview}
                onOpenImportModal={() => props.onOpenModal('fen-pgn', { importMode: 'fen-pgn' })}
                masked={props.isStudySpoilerMasked}
                onRevealMasked={
                  props.mistakeDrillState?.active ? undefined : props.onToggleLectureSpoilerMask
                }
                coachSection={
                  props.reviewRuntime?.status === 'done' ? (
                    <button
                      type="button"
                      onClick={() => triggerCoachAction('review')}
                      className="mt-2 w-full px-3 py-2 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] hover:border-[var(--xq-accent-gold)]/60 flex items-center justify-between gap-2 text-xs transition-colors cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-1.5 font-medium xq-text-primary">
                        <Sparkles className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                        <span>用 AI 教练总结本局转折点</span>
                      </span>
                      <span className="text-[var(--xq-accent-gold)] shrink-0">前往讲解 →</span>
                    </button>
                  ) : null
                }
              />
            </React.Suspense>
          )}
        </div>
      ) : null}
    </aside>
  );
});
