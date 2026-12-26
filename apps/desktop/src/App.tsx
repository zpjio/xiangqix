/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { AppTopBanners } from './components/AppTopBanners';
import { linkSetMiniWindowMode, linkSetWindowAlwaysOnTop } from './linkBridge';
import { StatusBar } from './components/StatusBar';
import { ActivityRail } from './components/ActivityRail';
import { Titlebar } from './components/Titlebar';

const LinkMiniHud = lazy(() =>
  import('./components/link/LinkMiniHud').then((m) => ({ default: m.LinkMiniHud })),
);
const OpeningBookPanel = lazy(() =>
  import('./components/OpeningBookPanel').then((m) => ({ default: m.OpeningBookPanel })),
);
import { WorkspaceCenterStage } from './components/WorkspaceCenterStage';
import { WorkspaceRightSidebar } from './components/WorkspaceRightSidebar';
import { buildCenterStageProps, buildRightSidebarProps } from './components/buildWorkspaceProps';
import { ModalHost } from './components/modals/ModalHost';
import { buildModalHostProps } from './components/modals/buildModalHostProps';
import { DEFAULT_CLOUD_BOOK_ENDPOINT, SAMPLE_MASTER_METADATA } from './constants/xiangqiConstants';
import { stopLiveAnalysis } from './hostEngine';
import { consumeLinkReopenModalFlag } from './linkBridge';
import { useAppSideEffects } from './hooks/useAppSideEffects';
import { useBoardGameplayController } from './hooks/useBoardGameplayController';
import {
  loadMiniShowBoardPref,
  resolveEffectiveAutoMiniOnAutoPlay,
  resolveEffectiveStudyAnalysis,
  saveMiniShowBoardPref,
  shouldReturnAfterAccountLogin,
  useLinkController,
} from './hooks/useLinkController';
import { parseUciMove } from './fenAdapter';
import { formatChineseMoveNotation, getPieceAt } from './utils/xiangqiRules';
import { useEngineController } from './hooks/useEngineController';
import { useGameReviewController } from './hooks/useGameReviewController';
import { useLibraryController } from './hooks/useLibraryController';
import { useOpeningAndMistakesController } from './hooks/useOpeningAndMistakesController';
import { useCloudSyncController } from './hooks/useCloudSyncController';
import {
  canUseAiCoach,
  canUseCameraLink,
  canUseLiveBroadcast,
  cloudMessagesUnreadCount,
  isProAccount,
  type CloudAccountStatus,
} from './cloudBridge';
import {
  canUseCompareMode,
  getCloudBookAccess,
  getMaxMultiPv,
} from './utils/featureGate';
import { listenAppMenuAction, type AppMenuAction } from './appBridge';
import { useAppVersionAndUpdate } from './hooks/useAppVersionAndUpdate';
import { useStudySessionState } from './hooks/useStudySessionState';
import { useWorkspaceHotkeys } from './hooks/useWorkspaceHotkeys';
import { subscribeXqWasmStatus } from './wasm/xqCoreWasm';
import { loadPrefs } from './prefs';
import type { FullStrengthMoveTimeMs } from './playVsEngine';
import { skillTierLabel } from './utils/gameRecordMapper';
import { useEngineScheduler } from './state/engineScheduler';
import { computeDualQuotaPreview } from './state/workspaceSessions';
import { saveStudySnapshot, type StudySnapshot } from './studySession';
import type {
  ActiveModalId,
  AppTheme,
  BoardAnnotationSnapshot,
  BoardTheme,
  Camp,
  FontScale,
  FontScheme,
  GameMetadata,
  GameTerminalState,
  HelpManualTab,
  SettingsTabId,
  StudyRightTab,
  ImpactEffect,
  MistakeCardItem,
  MistakeDrillState,
  MultiPVArrow,
  Position,
  WorkspaceMode,
} from './types/xiangqi';
import { decodeRedCpToEval } from './utils/evalFormat';
import {
  buildSampleStudyMoveTree,
  getActiveNodeAnnotations,
  selectPlyInTree,
} from './utils/moveTree';
import { parseShareHashFromLocation } from './utils/shareExport';
import { bindAudioUnlockOnGesture, unlockAudioContext } from './utils/soundEffects';
import { calculateMaterialAndCaptures, isCampInCheck } from './utils/xiangqiRules';

export default function App() {
  const initialPrefs = useMemo(() => loadPrefs(), []);
  const initialShareParsed = useMemo(() => parseShareHashFromLocation(), []);

  // Unlock WebAudio on first gesture (WKWebView / Tauri often starts suspended).
  useEffect(() => bindAudioUnlockOnGesture(), []);

  // 1. 外观与系统设置
  const [appTheme, setAppTheme] = useState<AppTheme>(initialPrefs.uiTheme);
  const [fontScale, setFontScale] = useState<FontScale>(initialPrefs.uiScale);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(initialPrefs.soundEnabled);
  const [autoDownloadUpdate, setAutoDownloadUpdate] = useState<boolean>(initialPrefs.autoDownloadUpdate);
  const [boardTheme, setBoardTheme] = useState<BoardTheme>(initialPrefs.boardTheme);
  const [fontScheme, setFontScheme] = useState<FontScheme>(initialPrefs.fontScheme);
  const [useTraditionalChar, setUseTraditionalChar] = useState<boolean>(initialPrefs.useTraditionalChar);
  const [showBoardCoordinates, setShowBoardCoordinates] = useState<boolean>(initialPrefs.showBoardCoordinates);
  const [cloudBookEnabled, setCloudBookEnabled] = useState<boolean>(initialPrefs.cloudBookEnabled ?? false);
  const [cloudBookEndpoint, setCloudBookEndpoint] = useState<string>(
    initialPrefs.cloudBookEndpoint || DEFAULT_CLOUD_BOOK_ENDPOINT,
  );
  const [playUseOpeningBook, setPlayUseOpeningBook] = useState<boolean>(
    initialPrefs.playUseOpeningBook ?? true,
  );
  const [playFullStrengthMoveTimeMs, setPlayFullStrengthMoveTimeMs] =
    useState<FullStrengthMoveTimeMs>(initialPrefs.playFullStrengthMoveTimeMs);

  // 2. 工作区与棋盘主状态
  const [workspace, setWorkspace] = useState<WorkspaceMode>('study');
  const workspaceRef = useRef<WorkspaceMode>('study');
  useEffect(() => {
    workspaceRef.current = workspace;
  }, [workspace]);

  const [rightTab, setRightTab] = useState<StudyRightTab>('moves');
  const setCoreRightTab = useCallback<
    React.Dispatch<React.SetStateAction<'moves' | 'review' | 'opening'>>
  >((next) => {
    setRightTab((prev) =>
      typeof next === 'function' ? next(prev === 'coach' ? 'moves' : prev) : next,
    );
  }, []);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(!initialPrefs.sidebarOpen);
  const [sidebarWidth, setSidebarWidth] = useState<number>(initialPrefs.sidebarWidth);
  const [wideThreeCol, setWideThreeCol] = useState<boolean>(initialPrefs.wideThreeCol);
  const [statusMessage, setStatusMessage] = useState('');
  useEffect(() => {
    if (!statusMessage) return;
    const timer = window.setTimeout(() => setStatusMessage(''), 4500);
    return () => window.clearTimeout(timer);
  }, [statusMessage]);

  const sess = useStudySessionState({
    initialPrefs,
    initialShareParsed,
    workspace,
    workspaceRef,
    setStatusMessage,
  });

  type AccountReturnTarget = {
    modal: Exclude<ActiveModalId, null | 'account'> | 'close';
    requirePro?: boolean;
    importMode?: 'fen-pgn' | 'image';
  };
  const [activeModal, setActiveModal] = useState<ActiveModalId>(null);
  const [accountReturnTarget, setAccountReturnTarget] = useState<AccountReturnTarget | null>(null);
  const accountOpenedSnapshotRef = useRef<{
    signedIn: boolean;
    isPro: boolean;
    canLinkCamera: boolean;
    canLinkAutoPlay: boolean;
  }>({
    signedIn: false,
    isPro: false,
    canLinkCamera: false,
    canLinkAutoPlay: false,
  });
  const openAccountGateRef = useRef<(opts?: { requirePro?: boolean }) => void>(() => {});
  const [unreadInboxCount, setUnreadInboxCount] = useState(0);
  const [importTab, setImportTab] = useState<'fen-pgn' | 'image'>('fen-pgn');
  const [exportTab, setExportTab] = useState<'import' | 'export'>('import');
  const [helpTab, setHelpTab] = useState<HelpManualTab>('quickstart');
  const [linkModalTab, setLinkModalTab] = useState<'setup' | 'calibrate'>('setup');
  const [settingsTab, setSettingsTab] = useState<SettingsTabId>('engine');
  const [initialLibrarySearch, setInitialLibrarySearch] = useState<string | null>(null);
  const [libraryPositionSearchActive, setLibraryPositionSearchActive] = useState(false);
  const [wasmFallbackHint, setWasmFallbackHint] = useState<string | null>(null);
  const [welcomeGuideDismissed, setWelcomeGuideDismissed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('xiangqix.onboarding.welcome.v1') === '1';
    } catch {
      return true;
    }
  });

  const dismissWelcomeGuide = useCallback(() => {
    setWelcomeGuideDismissed(true);
    try {
      window.localStorage.setItem('xiangqix.onboarding.welcome.v1', '1');
    } catch {
      /* ignore storage failure */
    }
  }, []);

  useEffect(() => {
    return subscribeXqWasmStatus((st) => {
      setWasmFallbackHint(st.ready ? null : st.lastError);
    });
  }, []);

  const [selectedPieceId, setSelectedPieceId] = useState<string | null>(null);
  const [legalTargets, setLegalTargets] = useState<Position[]>([]);
  const [impactEffect, setImpactEffect] = useState<ImpactEffect | null>(null);
  const [hoveredArrow, setHoveredArrow] = useState<MultiPVArrow | null>(null);
  const [hintArrow, setHintArrow] = useState<MultiPVArrow | null>(null);
  const [isReplaying, setIsReplaying] = useState(false);
  const [hasBoardAnnotations, setHasBoardAnnotations] = useState(false);
  const [boardAnnotations, setBoardAnnotations] = useState<BoardAnnotationSnapshot>({ arrows: [], circles: [] });
  const [clearAnnotationsNonce, setClearAnnotationsNonce] = useState(0);
  const [terminalOutcome, setTerminalOutcome] = useState<GameTerminalState | null>(null);
  const [manualTerminalOutcome, setManualTerminalOutcome] = useState<GameTerminalState | null>(null);
  const [terminalDismissed, setTerminalDismissed] = useState(false);
  const [importBannerMessage, setImportBannerMessage] = useState<string | null>(null);
  const [shareBannerDismissed, setShareBannerDismissed] = useState(false);
  const [exportedPgn, setExportedPgn] = useState('');
  const [isBotThinking, setIsBotThinking] = useState(false);
  const botSearchGenRef = useRef(0);
  const pendingEngineReplyRef = useRef(false);
  const cloudStatusRef = useRef<CloudAccountStatus | null>(null);

  const deferredPieces = useDeferredValue(sess.pieces);
  const deferredTurn = useDeferredValue(sess.turn);
  const activeMovesList = sess.variationMoves || sess.mainMoves;

  // 3. 分域控制器 hooks
  const engineScheduler = useEngineScheduler();
  const [linkActiveForEngine, setLinkActiveForEngine] = useState(false);
  const [linkObserveForEngine, setLinkObserveForEngine] = useState(false);
  const [linkMiniForEngine, setLinkMiniForEngine] = useState(false);
  const [linkLatencyP95ForEngine, setLinkLatencyP95ForEngine] = useState<number | null>(null);
  const [reviewBusyForEngine, setReviewBusyForEngine] = useState(false);
  const reviewBusyRef = useRef(false);
  const eng = useEngineController({
    initialPrefs,
    workspace,
    workspaceRef,
    pieces: sess.pieces,
    turn: sess.turn,
    deferredPieces,
    deferredTurn,
    mainMoves: sess.mainMoves,
    currentPly: sess.currentPly,
    sessionStartTurn: sess.sessionStartTurn,
    linkActive: linkActiveForEngine,
    linkObserveActive: linkObserveForEngine,
    linkMiniActive: linkMiniForEngine,
    linkLatencyP95Ms: linkLatencyP95ForEngine,
    reviewBusy: reviewBusyForEngine,
    reviewBusyRef,
    setMainMoves: sess.setMainMoves,
    setVariationMoves: sess.setVariationMoves,
    setStudyMoveTree: sess.setStudyMoveTree,
    setStatusMessage,
  });

  const review = useGameReviewController({
    initialProfile: initialPrefs.gameReviewProfile,
    engineStatus: eng.engineStatus,
    mainMoves: sess.mainMoves,
    sessionStartPieces: sess.sessionStartPieces,
    sessionStartTurn: sess.sessionStartTurn,
    studyMoveTree: sess.studyMoveTree,
    soundEnabled,
    reviewBusyRef,
    setWorkspace,
    setRightTab: setCoreRightTab,
    setIsAnalyzing: eng.setIsAnalyzing,
    setVariationMoves: sess.setVariationMoves,
    setBranchOriginPly: sess.setBranchOriginPly,
    setMainMoves: sess.setMainMoves,
    setStudyMoveTree: sess.setStudyMoveTree,
    applyStudyMoveTree: sess.applyStudyMoveTree,
    setTerminalOutcome,
    setManualTerminalOutcome,
    setTerminalDismissed,
    setSelectedPieceId,
    setLegalTargets,
    setHintArrow,
    setImpactEffect,
    setStatusMessage,
    botSearchGenRef,
    setIsBotThinking,
    pendingEngineReplyRef,
    getCloudStatus: () => cloudStatusRef.current,
    onRequireAccountUpgrade: () => openAccountGateRef.current({ requirePro: true }),
  });

  useEffect(() => {
    setReviewBusyForEngine(review.reviewRuntime?.status === 'running');
  }, [review.reviewRuntime?.status]);

  useEffect(() => {
    if (review.reviewRuntime?.status === 'running') {
      engineScheduler.beginTask('game-review');
    } else if (isBotThinking) {
      engineScheduler.beginTask('bot-thinking');
    } else if (eng.isAnalyzing && workspace === 'study') {
      engineScheduler.beginTask('live-stream');
    } else {
      engineScheduler.cancelAll();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [review.reviewRuntime?.status, isBotThinking, eng.isAnalyzing, workspace]);

  const commitStudySession = useCallback(
    (snap: StudySnapshot, message: string) => {
      review.cancelActiveGameReview();
      const wasBotActive = pendingEngineReplyRef.current || isBotThinking;
      botSearchGenRef.current += 1;
      setIsBotThinking(false);
      pendingEngineReplyRef.current = false;
      if (wasBotActive) {
        void stopLiveAnalysis();
      }
      sess.setClockPaused(true);
      setSelectedPieceId(null);
      setLegalTargets([]);
      setHintArrow(null);
      setHoveredArrow(null);
      setIsReplaying(false);
      review.setRetryMistakePly(null);
      review.setRetryTargetMove(null);
      review.setRetryFeedback(null);
      sess.applyStudySnapshot(snap);
      sess.studySnapRef.current = snap;
      saveStudySnapshot(snap);
      setWorkspace('study');
      setRightTab('moves');
      setTerminalOutcome(null);
      setManualTerminalOutcome(null);
      setTerminalDismissed(false);
      eng.setIsAnalyzing(false);
      review.setReviewRuntime(null);
      review.setReviewAccuracy({ red: null, black: null });
      setStatusMessage(message);
    },
    [review, sess, eng, isBotThinking],
  );

  const matchedOpeningNameRef = useRef<string | undefined>(undefined);
  const [spoilerPlaceholder, setSpoilerPlaceholder] = useState(false);
  void spoilerPlaceholder;
  const setMistakeDrillRef = useRef<React.Dispatch<React.SetStateAction<MistakeDrillState | null>>>(() => {});
  const setLectureMaskRef = useRef<React.Dispatch<React.SetStateAction<boolean>>>(setSpoilerPlaceholder);
  const setDismissedDrawClaimKeyRef = useRef<
    React.Dispatch<React.SetStateAction<string | null>>
  >(() => {});
  const mistakeCardsBridgeRef = useRef<{
    cards: MistakeCardItem[];
    setCards: React.Dispatch<React.SetStateAction<MistakeCardItem[]>>;
    refresh: () => Promise<void>;
  }>({
    cards: [],
    setCards: () => {},
    refresh: async () => {},
  });
  const getMistakeCardsBridge = useCallback(() => mistakeCardsBridgeRef.current.cards, []);
  const applyMistakeCardsBridge = useCallback(
    (cards: MistakeCardItem[]) => mistakeCardsBridgeRef.current.setCards(cards),
    [],
  );
  const refreshMistakeCardsBridge = useCallback(
    () => mistakeCardsBridgeRef.current.refresh(),
    [],
  );

  const lib = useLibraryController({
    workspace,
    pieces: sess.pieces,
    turn: sess.turn,
    mainMoves: sess.mainMoves,
    activeMovesList,
    sessionStartPieces: sess.sessionStartPieces,
    sessionStartTurn: sess.sessionStartTurn,
    studyMoveTree: sess.studyMoveTree,
    metadata: sess.metadata,
    getMatchedOpeningName: () => matchedOpeningNameRef.current,
    reviewRuntime: review.reviewRuntime,
    reviewGenRef: review.reviewGenRef,
    activeLibraryGameId: sess.activeLibraryGameId,
    setActiveLibraryGameId: sess.setActiveLibraryGameId,
    setMetadata: sess.setMetadata,
    setWorkspace,
    setRightTab: setCoreRightTab,
    setIsAnalyzing: eng.setIsAnalyzing,
    setFlipped: sess.setFlipped,
    setStudyResetNonce: sess.setStudyResetNonce,
    setManualTerminalOutcome,
    setDismissedDrawClaimKey: (v) => setDismissedDrawClaimKeyRef.current(v),
    setMistakeDrillState: (v) => setMistakeDrillRef.current(v),
    setLectureSpoilerMask: (v) => setLectureMaskRef.current(v),
    setReviewRuntime: review.setReviewRuntime,
    setReviewAccuracy: review.setReviewAccuracy,
    setImportBannerMessage,
    setStatusMessage,
    cancelActiveGameReview: review.cancelActiveGameReview,
    rememberSessionStart: sess.rememberSessionStart,
    applyStudyMoveTree: sess.applyStudyMoveTree,
    getMistakeCards: getMistakeCardsBridge,
    applyMistakeCards: applyMistakeCardsBridge,
    refreshMistakeCards: refreshMistakeCardsBridge,
  });

  const cloud = useCloudSyncController({
    onDataSynced: lib.refreshLibrary,
    onStatusMessage: setStatusMessage,
  });
  cloudStatusRef.current = cloud.status;
  const cloudBookAccess = getCloudBookAccess(cloud.status);
  const effectiveCloudBookEnabled = cloudBookEnabled && cloudBookAccess.allowed;

  // Fetch unread inbox count once signed in, on foreground focus/visibility return (15s throttle),
  // and on a 5-minute foreground poll (paused when hidden) so mobile-to-desktop handoff messages
  // light up the Titlebar bell promptly without wasting background requests.
  useEffect(() => {
    if (!cloud.isTauri || !cloud.status?.signedIn) {
      setUnreadInboxCount(0);
      return;
    }
    let alive = true;
    let lastFetchedAt = 0;
    const isWindowVisible = () =>
      typeof document === 'undefined' || document.visibilityState === 'visible';
    const refreshUnread = () => {
      if (!isWindowVisible()) return;
      const now = Date.now();
      if (now - lastFetchedAt < 15_000) return;
      lastFetchedAt = now;
      cloudMessagesUnreadCount()
        .then((res) => {
          if (alive) setUnreadInboxCount(res.unreadCount);
        })
        .catch(() => {});
    };
    refreshUnread();
    const timer = window.setInterval(refreshUnread, 5 * 60 * 1000);
    window.addEventListener('focus', refreshUnread);
    document.addEventListener('visibilitychange', refreshUnread);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshUnread);
      document.removeEventListener('visibilitychange', refreshUnread);
    };
  }, [cloud.isTauri, cloud.status?.signedIn, cloud.status?.lastSyncAt]);

  const appUpdate = useAppVersionAndUpdate({
    autoDownloadUpdate,
    onStatusMessage: setStatusMessage,
  });

  const opening = useOpeningAndMistakesController({
    positionSearchRequested:
      activeModal === 'library' && libraryPositionSearchActive,
    rightTab,
    wideThreeCol,
    workspace,
    pieces: sess.pieces,
    turn: sess.turn,
    activeMovesList,
    mainMoves: sess.mainMoves,
    sessionStartPieces: sess.sessionStartPieces,
    sessionStartTurn: sess.sessionStartTurn,
    currentPly: sess.currentPly,
    metadata: sess.metadata,
    libraryGames: lib.libraryGames,
    activeLibraryGameId: sess.activeLibraryGameId,
    cloudBookEnabled: effectiveCloudBookEnabled,
    cloudBookEndpoint,
    reviewRuntime: review.reviewRuntime,
    soundEnabled,
    commitStudySession,
    setRightTab: setCoreRightTab,
    setHintArrow,
    setHoveredArrow,
    setIsReplaying,
    setFlipped: sess.setFlipped,
    setSelectedPieceId,
    setLegalTargets,
    setImportBannerMessage,
    setSidebarCollapsed,
    setStatusMessage,
    capturePreDrillBackup: () =>
      workspaceRef.current === 'study'
        ? { snap: sess.captureStudy(), rightTab }
        : null,
    restorePreDrillBackup: (backup) => {
      commitStudySession(backup.snap, '已退出错题抽考，恢复原对局');
      setRightTab(backup.rightTab);
    },
  });

  setMistakeDrillRef.current = opening.setMistakeDrillState;
  setLectureMaskRef.current = opening.setLectureSpoilerMask;
  mistakeCardsBridgeRef.current = {
    cards: opening.mistakeCards,
    setCards: opening.setMistakeCards,
    refresh: opening.refreshMistakeCards,
  };
  matchedOpeningNameRef.current = opening.identifiedOpeningName ?? undefined;

  const gameplay = useBoardGameplayController({
    workspace,
    workspaceRef,
    setWorkspace,
    setRightTab: setCoreRightTab,
    soundEnabled,
    activeModal,
    engineStatus: eng.engineStatus,
    engineLabel: eng.engineLabel,
    isAnalyzing: eng.isAnalyzing,
    setIsAnalyzing: eng.setIsAnalyzing,
    multiPvData: eng.multiPvData,
    analysisFresh: eng.analysisFresh,
    liveAnalysisRef: eng.liveAnalysisRef,
    pendingQualityRef: eng.pendingQualityRef,
    pieces: sess.pieces,
    setPieces: sess.setPieces,
    turn: sess.turn,
    setTurn: sess.setTurn,
    flipped: sess.flipped,
    setFlipped: sess.setFlipped,
    mainMoves: sess.mainMoves,
    setMainMoves: sess.setMainMoves,
    variationMoves: sess.variationMoves,
    setVariationMoves: sess.setVariationMoves,
    setBranchOriginPly: sess.setBranchOriginPly,
    currentPly: sess.currentPly,
    setCurrentPly: sess.setCurrentPly,
    sessionStartPieces: sess.sessionStartPieces,
    setSessionStartPieces: sess.setSessionStartPieces,
    sessionStartTurn: sess.sessionStartTurn,
    setSessionStartTurn: sess.setSessionStartTurn,
    studyMoveTree: sess.studyMoveTree,
    setStudyMoveTree: sess.setStudyMoveTree,
    setStudyResetNonce: sess.setStudyResetNonce,
    applyStudyMoveTree: sess.applyStudyMoveTree,
    rememberSessionStart: sess.rememberSessionStart,
    captureStudy: sess.captureStudy,
    applyStudySnapshot: sess.applyStudySnapshot,
    studySnapRef: sess.studySnapRef,
    metadata: sess.metadata,
    setMetadata: sess.setMetadata,
    activeLibraryGameId: sess.activeLibraryGameId,
    setActiveLibraryGameId: sess.setActiveLibraryGameId,
    clockPresetId: sess.clockPresetId,
    setClockPresetId: sess.setClockPresetId,
    clockStoreRef: sess.clockStoreRef,
    clockPaused: sess.clockPaused,
    setClockPaused: sess.setClockPaused,
    lastClockTickSecRef: sess.lastClockTickSecRef,
    resetClocksForPreset: sess.resetClocksForPreset,
    lectureSpoilerMask: opening.lectureSpoilerMask,
    setLectureSpoilerMask: opening.setLectureSpoilerMask,
    mistakeDrillState: opening.mistakeDrillState,
    setMistakeDrillState: opening.setMistakeDrillState,
    checkDrillMoveOnBoard: opening.checkDrillMoveOnBoard,
    selectedPieceId,
    setSelectedPieceId,
    legalTargets,
    setLegalTargets,
    hintArrow,
    setHintArrow,
    setHoveredArrow,
    setImpactEffect,
    isReplaying,
    setIsReplaying,
    terminalOutcome,
    setTerminalOutcome,
    manualTerminalOutcome,
    setManualTerminalOutcome,
    setTerminalDismissed,
    botSearchGenRef,
    isBotThinking,
    setIsBotThinking,
    pendingEngineReplyRef,
    setReviewRuntime: review.setReviewRuntime,
    setReviewAccuracy: review.setReviewAccuracy,
    cancelActiveGameReview: review.cancelActiveGameReview,
    reviewBusy: review.reviewRuntime?.status === 'running',
    setRetryMistakePly: review.setRetryMistakePly,
    setRetryTargetMove: review.setRetryTargetMove,
    setRetryFeedback: review.setRetryFeedback,
    setRetryHintRevealed: review.setRetryHintRevealed,
    retryMistakePly: review.retryMistakePly,
    retryTargetMove: review.retryTargetMove,
    flushPendingAutoSave: lib.flushPendingAutoSave,
    setImportBannerMessage,
    setStatusMessage,
    refreshLibrary: lib.refreshLibrary,
    hasBoardAnnotations,
    setBoardAnnotations,
    playUseOpeningBook,
    playFullStrengthMoveTimeMs,
  });

  const link = useLinkController({
    workspace,
    workspaceRef,
    pieces: sess.pieces,
    turn: sess.turn,
    sessionStartPieces: sess.sessionStartPieces,
    sessionStartTurn: sess.sessionStartTurn,
    rememberSessionStart: sess.rememberSessionStart,
    setStudyResetNonce: sess.setStudyResetNonce,
    applyStudyMoveTree: sess.applyStudyMoveTree,
    studyMoveTree: sess.studyMoveTree,
    setSelectedPieceId,
    setHintArrow,
    setFlipped: sess.setFlipped,
    setStatusMessage,
    setWorkspace,
    setIsAnalyzing: eng.setIsAnalyzing,
    liveAnalysisRef: eng.liveAnalysisRef,
    pendingQualityRef: eng.pendingQualityRef,
    onLinkGameOver: (outcome, resultLabel) => {
      if (workspaceRef.current !== 'study') return;
      if (outcome) {
        setTerminalDismissed(false);
        setManualTerminalOutcome(outcome);
      }
      if (resultLabel) {
        sess.setMetadata((prev) => ({ ...prev, result: resultLabel }));
      }
    },
    onClearLinkTerminal: () => {
      if (workspaceRef.current !== 'study') return;
      setManualTerminalOutcome(null);
      setTerminalDismissed(false);
      sess.setMetadata((prev) =>
        prev.result === '进行中' ? prev : { ...prev, result: '进行中' },
      );
    },
  });

  useEffect(() => {
    setDismissedDrawClaimKeyRef.current = gameplay.setDismissedDrawClaimKey;
  }, [gameplay.setDismissedDrawClaimKey]);

  // Observe uses study MultiPV; only AutoPlay occupies the Link UCI slot.
  useEffect(() => {
    const isAutoPlay = link.uiState.active && link.uiState.mode === 'auto_play';
    const isObserve = link.uiState.active && link.uiState.mode !== 'auto_play';
    setLinkActiveForEngine(isAutoPlay);
    setLinkObserveForEngine(isObserve);
    const rawP95 = isObserve ? (link.uiState.diagnostics?.latencyP95Ms ?? null) : null;
    setLinkLatencyP95ForEngine((prev) => {
      if (rawP95 === null || prev === null) return rawP95;
      const crossedThreshold =
        (prev <= 250 && rawP95 > 250) ||
        (prev > 250 && rawP95 <= 250) ||
        (prev <= 300 && rawP95 > 300) ||
        (prev > 300 && rawP95 <= 300);
      if (crossedThreshold || Math.abs(rawP95 - prev) >= 25) {
        return rawP95;
      }
      return prev;
    });
  }, [link.uiState.active, link.uiState.mode, link.uiState.diagnostics?.latencyP95Ms]);

  useEffect(() => {
    if (
      link.uiState.active &&
      resolveEffectiveStudyAnalysis(link.config, link.uiState.mode) &&
      eng.syncStudyStrength !== 'off' &&
      workspace === 'study' &&
      eng.engineStatus === 'ready'
    ) {
      eng.setIsAnalyzing(true);
    }
  }, [
    link.uiState.active,
    link.uiState.mode,
    link.config.syncBoard,
    link.config.syncStudyAnalysis,
    eng.syncStudyStrength,
    workspace,
    eng.engineStatus,
    eng.setIsAnalyzing,
  ]);

  // 4. 全局副作用与持久化
  useAppSideEffects({
    appTheme,
    fontScale,
    soundEnabled,
    autoDownloadUpdate,
    startupAnalysisMode: eng.startupAnalysisMode,
    lastAnalysisEnabled: eng.lastAnalysisEnabled,
    boardTheme,
    fontScheme,
    useTraditionalChar,
    showBoardCoordinates,
    multiPvCount: eng.multiPvCount,
    depthCeiling: eng.depthCeiling,
    syncStudyStrength: eng.syncStudyStrength,
    engineThreads: eng.engineThreads,
    engineHashMb: eng.engineHashMb,
    enginePath: eng.enginePath,
    engineWorkDir: eng.engineWorkDir,
    evalFile: eng.evalFile,
    secondaryEnginePath: eng.secondaryEnginePath,
    compareMode: eng.compareMode,
    engineProtocol: eng.engineProtocol,
    secondaryEngineProtocol: eng.secondaryEngineProtocol,
    splitDualResources: eng.splitDualResources,
    engineProfiles: eng.engineProfiles,
    threatRadarEnabled: eng.threatRadarEnabled,
    flipped: sess.flipped,
    sidebarCollapsed,
    sidebarWidth,
    wideThreeCol,
    gameReviewProfile: review.gameReviewProfile,
    clockPresetId: sess.clockPresetId,
    cloudBookEnabled,
    cloudBookEndpoint,
    playUseOpeningBook,
    playFullStrengthMoveTimeMs,
    impactEffect,
    setImpactEffect,
    importBannerMessage,
    setImportBannerMessage,
    pieces: sess.pieces,
    selectedPieceId,
    workspace,
    isBotThinking,
    turn: sess.turn,
    setLegalTargets,
    activeModal,
    studyMoveTree: sess.studyMoveTree,
    activeMovesList,
    metadata: sess.metadata,
    sessionStartPieces: sess.sessionStartPieces,
    sessionStartTurn: sess.sessionStartTurn,
    setExportedPgn,
  });

  const cloudSignedIn = Boolean(cloud.status?.signedIn);
  const cloudCanLinkCamera = canUseCameraLink(cloud.status);
  const cloudCanLinkAutoPlay = Boolean(
    cloud.status?.signedIn && cloud.status?.entitlements?.features?.linkAutoPlay === true,
  );
  const cloudIsPro = isProAccount(cloud.status);
  const cloudCanUseAiCoach = canUseAiCoach(cloud.status);
  const cloudCanUseLiveBroadcast = canUseLiveBroadcast(cloud.status);

  // 5. 组合动作与衍生视图值
  const [linkMiniMode, setLinkMiniMode] = useState(false);
  useEffect(() => {
    setLinkMiniForEngine(linkMiniMode && link.uiState.active);
  }, [linkMiniMode, link.uiState.active]);
  const [linkMiniShowBoard, setLinkMiniShowBoard] = useState(true);
  const linkMiniShowBoardRef = useRef(true);
  const [linkWindowPinned, setLinkWindowPinned] = useState(false);
  const linkWindowPinnedRef = useRef(false);
  const [pendingLinkAutoPlayRiskConfirm, setPendingLinkAutoPlayRiskConfirm] = useState(false);
  const autoActivateTimerRef = useRef<number | null>(null);

  const handleSetLinkMiniMode = useCallback((enabled: boolean, showBoardOverride?: boolean) => {
    const nextShowBoard =
      showBoardOverride !== undefined ? showBoardOverride : linkMiniShowBoardRef.current;
    if (enabled) {
      linkMiniShowBoardRef.current = nextShowBoard;
      setLinkMiniShowBoard(nextShowBoard);
    }
    setLinkMiniMode(enabled);
    void linkSetMiniWindowMode(enabled, enabled ? nextShowBoard : false)
      .then(() => {
        if (!enabled && linkWindowPinnedRef.current) {
          return linkSetWindowAlwaysOnTop(true);
        }
        return undefined;
      })
      .catch(() => {});
  }, []);

  const handleToggleLinkMiniBoard = useCallback(() => {
    const next = !linkMiniShowBoardRef.current;
    linkMiniShowBoardRef.current = next;
    setLinkMiniShowBoard(next);
    saveMiniShowBoardPref(link.uiState.mode, next);
    void linkSetMiniWindowMode(true, next).catch(() => {});
  }, [link.uiState.mode]);

  const handleSwitchLinkMode = useCallback(
    async (mode: 'observe' | 'auto_play' | 'assist') => {
      const normalized = mode === 'auto_play' ? 'auto_play' : 'observe';
      if (normalized === 'observe') {
        setPendingLinkAutoPlayRiskConfirm(false);
      }
      const res = await link.switchMode(normalized);
      if (res === 'needs_risk_ack') {
        setPendingLinkAutoPlayRiskConfirm(true);
      } else {
        setPendingLinkAutoPlayRiskConfirm(false);
      }
    },
    [link],
  );

  const handleConfirmLinkAutoPlayRisk = useCallback(async () => {
    const res = await link.switchMode('auto_play', { acceptRisk: true });
    if (res === 'ok' || res === 'failed') {
      setPendingLinkAutoPlayRiskConfirm(false);
    }
  }, [link]);

  const handleToggleLinkWindowPin = useCallback(() => {
    const next = !linkWindowPinnedRef.current;
    linkWindowPinnedRef.current = next;
    setLinkWindowPinned(next);
    void linkSetWindowAlwaysOnTop(next).catch(() => {});
  }, []);

  useEffect(() => {
    return () => {
      if (autoActivateTimerRef.current !== null) {
        window.clearTimeout(autoActivateTimerRef.current);
        autoActivateTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!link.uiState.active) {
      setPendingLinkAutoPlayRiskConfirm(false);
      if (autoActivateTimerRef.current !== null) {
        window.clearTimeout(autoActivateTimerRef.current);
        autoActivateTimerRef.current = null;
      }
      if (linkWindowPinnedRef.current) {
        linkWindowPinnedRef.current = false;
        setLinkWindowPinned(false);
        if (!linkMiniMode) {
          void linkSetWindowAlwaysOnTop(false).catch(() => {});
        }
      }
      if (linkMiniMode) {
        handleSetLinkMiniMode(false);
      }
    }
  }, [link.uiState.active, linkMiniMode, handleSetLinkMiniMode]);

  useEffect(() => {
    if (link.uiState.mode === 'auto_play') {
      setPendingLinkAutoPlayRiskConfirm(false);
    }
  }, [link.uiState.mode]);

  const prevLinkActiveRef = useRef(false);
  const prevLinkModeRef = useRef(link.uiState.mode);
  useEffect(() => {
    const wasActive = prevLinkActiveRef.current;
    const prevMode = prevLinkModeRef.current;
    prevLinkActiveRef.current = link.uiState.active;
    prevLinkModeRef.current = link.uiState.mode;
    const justStarted = !wasActive && link.uiState.active;
    const modeChangedWhileActive =
      wasActive && link.uiState.active && prevMode !== link.uiState.mode;
    const justSwitchedToAutoPlay =
      modeChangedWhileActive && link.uiState.mode === 'auto_play';

    // When already inside Mini HUD and switching between Observe <-> AutoPlay,
    // smoothly adapt mini-board visibility to the remembered preference for that mode.
    if (modeChangedWhileActive && linkMiniMode) {
      const targetShowBoard = loadMiniShowBoardPref(link.uiState.mode);
      if (targetShowBoard !== linkMiniShowBoardRef.current) {
        handleSetLinkMiniMode(true, targetShowBoard);
      }
      if (
        justSwitchedToAutoPlay &&
        link.uiState.sourceKind === 'window' &&
        link.uiState.targetWindowId != null
      ) {
        if (autoActivateTimerRef.current !== null) {
          window.clearTimeout(autoActivateTimerRef.current);
        }
        autoActivateTimerRef.current = window.setTimeout(() => {
          autoActivateTimerRef.current = null;
          void link.activateTargetWindow({ resumeAfter: false });
        }, 120);
      }
      return;
    }

    // Auto-enter Mini floating HUD for AutoPlay by default (unless explicitly turned off).
    // Observe remains in the full analysis window by default so users see full MultiPV & graph.
    const shouldAutoMini =
      link.uiState.mode === 'auto_play' &&
      resolveEffectiveAutoMiniOnAutoPlay(link.config.autoMiniOnAutoPlay);
    if (
      (justStarted || justSwitchedToAutoPlay) &&
      shouldAutoMini &&
      !link.uiState.resyncPrompt &&
      !linkMiniMode
    ) {
      if (activeModal === 'link') {
        setActiveModal(null);
      }
      handleSetLinkMiniMode(true, loadMiniShowBoardPref('auto_play'));
      if (
        link.uiState.sourceKind === 'window' &&
        link.uiState.targetWindowId != null
      ) {
        if (autoActivateTimerRef.current !== null) {
          window.clearTimeout(autoActivateTimerRef.current);
        }
        // 等待迷你窗口完成 resize 与 always_on_top 生效后再置前外部棋盘，避免 macOS 焦点竞态
        autoActivateTimerRef.current = window.setTimeout(() => {
          autoActivateTimerRef.current = null;
          void link.activateTargetWindow({ resumeAfter: false });
        }, 120);
      }
    }
  }, [
    link.uiState.active,
    link.uiState.mode,
    link.uiState.resyncPrompt,
    link.uiState.sourceKind,
    link.uiState.targetWindowId,
    link.config.autoMiniOnAutoPlay,
    link.activateTargetWindow,
    linkMiniMode,
    activeModal,
    handleSetLinkMiniMode,
  ]);

  const handleOpenModal = useCallback(
    (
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
    ) => {
      if (linkMiniMode) {
        handleSetLinkMiniMode(false);
      }
      if (id === 'library') {
        setInitialLibrarySearch(opts?.libraryCategory ? `category:${opts.libraryCategory}` : null);
        setLibraryPositionSearchActive(false);
      } else if (id === 'fen-pgn') {
        setImportTab(opts?.importMode ?? 'fen-pgn');
        setExportTab(opts?.ioTab ?? 'import');
      } else if (id === 'help') {
        setHelpTab(opts?.helpTab ?? 'quickstart');
      } else if (id === 'link') {
        setLinkModalTab(opts?.linkTab ?? 'setup');
      } else if (id === 'settings') {
        setSettingsTab(opts?.settingsTab ?? 'engine');
      }
      if (id === 'account') {
        const nextReturnTarget: AccountReturnTarget | null =
          opts?.returnTo && opts.returnTo !== 'account'
            ? {
                modal: opts.returnTo,
                requirePro: opts.requirePro,
                importMode: opts.returnImportMode,
              }
            : null;
        setAccountReturnTarget(nextReturnTarget);
        accountOpenedSnapshotRef.current = {
          signedIn: cloudSignedIn,
          isPro: cloudIsPro,
          canLinkCamera: cloudCanLinkCamera,
          canLinkAutoPlay: cloudCanLinkAutoPlay,
        };
      } else {
        setAccountReturnTarget(null);
      }
      setActiveModal(id);
    },
    [cloudSignedIn, cloudIsPro, cloudCanLinkCamera, cloudCanLinkAutoPlay, linkMiniMode, handleSetLinkMiniMode],
  );

  openAccountGateRef.current = (opts) => {
    handleOpenModal('account', { returnTo: 'close', requirePro: opts?.requirePro });
  };

  useEffect(() => {
    if (activeModal !== 'account' && accountReturnTarget) {
      setAccountReturnTarget(null);
    }
  }, [activeModal, accountReturnTarget]);

  useEffect(() => {
    const reason = consumeLinkReopenModalFlag();
    if (!reason) return;
    handleOpenModal('link', { linkTab: 'setup' });
    setStatusMessage(
      reason === 'elevate'
        ? '已以管理员身份重启，已自动回到连线设置'
        : '重启完成，已自动回到连线设置',
    );
    // Intentionally run once on mount to resume LinkModal after a permission/elevation restart.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const outcome = shouldReturnAfterAccountLogin({
      activeModal,
      returnModal: accountReturnTarget?.modal ?? null,
      pendingAccountChoice: Boolean(cloud.pendingAccountChoice),
      wasSignedIn: accountOpenedSnapshotRef.current.signedIn,
      isSignedIn: cloudSignedIn,
      wasPro: accountOpenedSnapshotRef.current.isPro,
      isPro: cloudIsPro,
      wasCanAutoPlay: accountOpenedSnapshotRef.current.canLinkAutoPlay,
      isCanAutoPlay: cloudCanLinkAutoPlay,
      wasCanCamera: accountOpenedSnapshotRef.current.canLinkCamera,
      isCanCamera: cloudCanLinkCamera,
      requirePro: accountReturnTarget?.requirePro,
    });
    if (!outcome || !accountReturnTarget) return;
    const target = accountReturnTarget;
    setAccountReturnTarget(null);
    if (target.modal === 'close') {
      setActiveModal(null);
      setStatusMessage(outcome === 'upgraded' ? '会员已生效，可继续使用' : '登录成功');
      return;
    }
    if (target.modal === 'fen-pgn' && target.importMode) {
      setImportTab(target.importMode);
      setExportTab('import');
    }
    setActiveModal(target.modal);
    const labelMap: Record<Exclude<ActiveModalId, null | 'account'>, string> = {
      link: '连线窗口',
      'fen-pgn': target.importMode === 'image' ? '图片识局' : '导入导出窗口',
      library: '棋谱库',
      inbox: '消息中心',
      settings: '设置中心',
      help: '帮助手册',
      'game-info': '对局信息',
      'command-palette': '命令面板',
    };
    const label = labelMap[target.modal] ?? '原窗口';
    setStatusMessage(
      outcome === 'upgraded' ? `会员已生效，已返回${label}` : `登录成功，已返回${label}`,
    );
  }, [
    activeModal,
    accountReturnTarget,
    cloud.pendingAccountChoice,
    cloudSignedIn,
    cloudIsPro,
    cloudCanLinkCamera,
    cloudCanLinkAutoPlay,
  ]);

  const handleToggleCompareMode = useCallback(() => {
    if (eng.compareMode) {
      eng.setCompareMode(false);
      setStatusMessage('已关闭双擎对比，恢复单引擎视图');
    } else if (!canUseCompareMode(cloud.status)) {
      setStatusMessage(
        cloudSignedIn
          ? '双擎对比为 Pro 会员专享，升级会员后即可开启'
          : '双擎对比为 Pro 会员专享，请先登录并升级会员',
      );
      handleOpenModal('account', { returnTo: 'close', requirePro: true });
    } else if (eng.engineStatus === 'ready') {
      eng.setCompareMode(true);
      if (eng.secondaryEnginePath && !eng.secondaryStarted && !eng.secondaryStarting) {
        eng.handleRetrySecondaryEngine();
      }
      if (workspace === 'study' && !eng.isAnalyzing && review.reviewRuntime?.status !== 'running') {
        eng.setIsAnalyzing(true);
      }
      setStatusMessage(
        eng.bothEnginesReady
          ? `已开启双擎并行对比：${eng.engineLabel} vs ${eng.secondaryEngineName || '第二引擎'}`
          : '已开启双擎对比视图 · 请在右侧分析舱或设置中心选择本地第二引擎',
      );
    } else {
      setStatusMessage(eng.compareReason || '主引擎未就绪，请先安装或配置主引擎');
    }
  }, [eng, workspace, review.reviewRuntime?.status, cloud.status, cloudSignedIn, handleOpenModal]);

  const handleChangeMultiPvCount = useCallback(
    (count: 1 | 2 | 3) => {
      if (count > getMaxMultiPv(cloud.status)) {
        setStatusMessage(
          cloudSignedIn
            ? '3 变多变例分析为 Pro 会员专享（免费支持 1–2 变）'
            : '3 变多变例分析为 Pro 会员专享，请先登录并升级会员',
        );
        handleOpenModal('account', { returnTo: 'close', requirePro: true });
        return;
      }
      eng.setMultiPvCount(count);
    },
    [cloud.status, cloudSignedIn, eng, handleOpenModal],
  );

  const handleChangeCloudBookEnabled = useCallback(
    (enabled: boolean) => {
      if (enabled && !cloudBookAccess.allowed) {
        setStatusMessage(cloudBookAccess.reason || '请先登录账号以启用云开局库');
        handleOpenModal('account', { returnTo: 'close' });
        return;
      }
      setCloudBookEnabled(enabled);
    },
    [cloudBookAccess, handleOpenModal],
  );

  const handleEnableCloudBook = useCallback(() => {
    handleChangeCloudBookEnabled(true);
  }, [handleChangeCloudBookEnabled]);

  useEffect(() => {
    if (!cloud.status) return;
    if (!canUseCompareMode(cloud.status) && eng.compareMode) {
      eng.setCompareMode(false);
    }
    const maxPv = getMaxMultiPv(cloud.status);
    if (eng.multiPvCount > maxPv) {
      eng.setMultiPvCount(maxPv);
    }
  }, [cloud.status, eng.compareMode, eng.multiPvCount, eng.setCompareMode, eng.setMultiPvCount]);

  const handleToggleLiveAnalysis = useCallback(() => {
    if (workspace !== 'study') return setStatusMessage('请在「拆棋复盘」中使用实时分析');
    if (eng.engineStatus !== 'ready') return setStatusMessage('引擎未就绪，无法开始分析');
    if (review.reviewRuntime?.status === 'running') return setStatusMessage('棋谱分析进行中，请先取消');
    if (linkActiveForEngine) {
      return setStatusMessage('自动走棋进行中，已暂停实时分析（切换观棋或断开连线后可用）');
    }
    if (eng.isAnalyzing) {
      eng.setIsAnalyzing(false);
      eng.setLastAnalysisEnabled(false);
      return;
    }
    if (eng.primaryError) {
      eng.handleRetryPrimaryEngine();
      return;
    }
    let firstHint = false;
    try {
      if (window.localStorage.getItem('xiangqix.hint.analysisHotkey.v1') !== '1') {
        window.localStorage.setItem('xiangqix.hint.analysisHotkey.v1', '1');
        firstHint = true;
      }
    } catch {
      /* ignore */
    }
    setStatusMessage(
      firstHint
        ? '已开启分析 · A 键启停，空格走最佳着'
        : '正在启动实时分析…',
    );
    eng.setLastAnalysisEnabled(true);
    eng.setIsAnalyzing(true);
  }, [workspace, eng, review.reviewRuntime?.status, linkActiveForEngine]);

  const handleAnalyzeThisGame = useCallback(() => {
    if (sess.mainMoves.length < 1) return setStatusMessage('至少需要一着棋才能分析本局');
    botSearchGenRef.current += 1;
    setIsBotThinking(false);
    pendingEngineReplyRef.current = false;
    eng.setIsAnalyzing(false);
    void stopLiveAnalysis();
    if (workspace === 'play') {
      const snap = gameplay.handleTransferPlayToStudy({ targetTab: 'review' });
      setStatusMessage('已转入拆棋复盘并开始棋谱分析');
      review.openGameReviewAndStart({
        mainMoves: snap.mainMoves,
        startPieces: snap.basePieces,
        startTurn: snap.baseTurn,
      });
      return;
    }
    setStatusMessage('开始棋谱分析');
    review.openGameReviewAndStart();
  }, [sess.mainMoves.length, workspace, gameplay, eng, review]);

  const handleLoadSample = useCallback(() => {
    review.cancelActiveGameReview();
    opening.setMistakeDrillState(null);
    opening.setLectureSpoilerMask(false);
    const sample = sess.getSampleSession();
    const sampleTree = selectPlyInTree(buildSampleStudyMoveTree(sample.moves), Math.min(12, sample.moves.length), true);
    sess.rememberSessionStart(sample.initialPieces, 'red');
    sess.setStudyResetNonce((n) => n + 1);
    sess.applyStudyMoveTree(sampleTree, sample.initialPieces, 'red');
    sess.setActiveLibraryGameId(null);
    sess.setMetadata(SAMPLE_MASTER_METADATA);
    review.setReviewRuntime(null);
    review.setReviewAccuracy({ red: null, black: null });
    eng.setIsAnalyzing(false);
    setWorkspace('study');
    setRightTab('moves');
    setManualTerminalOutcome(null);
    setStatusMessage('已载入示例对局，尚未开始分析');
  }, [review, opening, sess, eng]);

  useWorkspaceHotkeys({
    activeModal,
    workspace,
    currentPly: sess.currentPly,
    studyMoveTree: sess.studyMoveTree,
    variationMoves: sess.variationMoves,
    mainMoves: sess.mainMoves,
    lectureSpoilerMask: opening.lectureSpoilerMask,
    mistakeDrillActive: Boolean(opening.mistakeDrillState?.active),
    isBotThinking,
    effectiveTerminal: gameplay.effectiveTerminal,
    engineStatus: eng.engineStatus,
    analysisFresh: eng.analysisFresh,
    multiPvLines: eng.multiPvData.lines,
    compareMode: eng.compareMode,
    bothEnginesReady: eng.bothEnginesReady,
    pieces: sess.pieces,
    turn: sess.turn,
    setActiveModal,
    onOpenModal: handleOpenModal,
    onSwitchWorkspace: gameplay.handleSwitchWorkspace,
    onJumpPly: gameplay.handleJumpPly,
    applyStudyMoveTree: sess.applyStudyMoveTree,
    onToggleLectureSpoilerMask: opening.handleToggleLectureSpoilerMask,
    onMirrorStudyTree: gameplay.handleMirrorStudyTree,
    onTriggerHint: gameplay.handleTriggerHint,
    onToggleCompareMode: handleToggleCompareMode,
    onToggleLiveAnalysis: handleToggleLiveAnalysis,
    onSelectRightTab: (tab) => {
      setSidebarCollapsed(false);
      if (
        tab === 'opening' &&
        wideThreeCol &&
        typeof window !== 'undefined' &&
        window.matchMedia('(min-width: 1440px)').matches
      ) {
        setRightTab('moves');
        return;
      }
      setRightTab(tab);
    },
    onCopyCurrentFen: () => gameplay.handleCopyCurrentFen(),
    onExecuteMoveOnBoard: gameplay.executeMoveOnBoard,
    setAppTheme,
    setFlipped: sess.setFlipped,
    setShowBoardCoordinates,
  });

  const menuActionHandlerRef = useRef<(action: AppMenuAction) => void>(() => {});
  menuActionHandlerRef.current = (action: AppMenuAction) => {
    switch (action) {
      case 'menu:settings':
        handleOpenModal('settings');
        break;
      case 'menu:check-updates':
        handleOpenModal('help', { helpTab: 'about' });
        void appUpdate.checkForUpdates({ manual: true });
        break;
      case 'menu:new-game':
        setActiveModal(null);
        gameplay.handleNewGame();
        break;
      case 'menu:import-game':
        handleOpenModal('fen-pgn', { importMode: 'fen-pgn', ioTab: 'import' });
        break;
      case 'menu:export-game':
        handleOpenModal('fen-pgn', { importMode: 'fen-pgn', ioTab: 'export' });
        break;
      case 'menu:flip-board':
        sess.setFlipped((prev) => !prev);
        break;
      case 'menu:toggle-analysis':
        handleToggleLiveAnalysis();
        break;
      case 'menu:toggle-theme':
        setAppTheme((prev) => (prev === 'dark' ? 'light' : prev === 'light' ? 'eyecare' : 'dark'));
        break;
      case 'menu:open-help':
        handleOpenModal('help', { helpTab: 'quickstart' });
        break;
      case 'menu:open-website':
        void appUpdate.openWebsite();
        break;
    }
  };

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listenAppMenuAction((action) => {
      if (!disposed) {
        menuActionHandlerRef.current(action);
      }
    }).then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const lastMove = sess.currentPly > 0 ? activeMovesList[sess.currentPly - 1] || null : null;
  const currentEngineEval = useMemo(() => {
    const live = eng.analysisFresh ? eng.multiPvData.lines[0] : undefined;
    if (live) return { scoreCp: live.scoreCp, mateIn: live.mate, hasEngineScore: true as const };
    if (!sess.variationMoves && review.reviewRuntime?.status === 'done' && review.reviewRuntime.evals.length > 0) {
      const plyEval = review.reviewRuntime.evals[sess.currentPly];
      if (plyEval && Number.isFinite(plyEval.redCp)) {
        const decoded = decodeRedCpToEval(plyEval.redCp);
        return { scoreCp: decoded.scorePawns, mateIn: decoded.mateIn, hasEngineScore: true as const };
      }
    }
    if (!sess.variationMoves && lastMove && (typeof lastMove.evalScore === 'number' || typeof lastMove.mateIn === 'number')) {
      return { scoreCp: lastMove.evalScore ?? 0, mateIn: lastMove.mateIn, hasEngineScore: true as const };
    }
    return { scoreCp: null, mateIn: undefined, hasEngineScore: false as const };
  }, [eng.analysisFresh, eng.multiPvData, sess.variationMoves, review.reviewRuntime, sess.currentPly, lastMove]);

  const materialStats = useMemo(() => calculateMaterialAndCaptures(sess.pieces), [sess.pieces]);
  const inCheckCamp = useMemo((): Camp | null => {
    if (isCampInCheck(sess.pieces, 'red')) return 'red';
    if (isCampInCheck(sess.pieces, 'black')) return 'black';
    return null;
  }, [sess.pieces]);

  const isStudySpoilerMasked =
    workspace === 'study' && (opening.lectureSpoilerMask || Boolean(opening.mistakeDrillState?.active));
  const studyBoardAnnotations = useMemo(
    () => (workspace !== 'study' || isStudySpoilerMasked ? undefined : getActiveNodeAnnotations(sess.studyMoveTree)),
    [workspace, isStudySpoilerMasked, sess.studyMoveTree],
  );
  const exportMetadata = useMemo<GameMetadata>(() => {
    if (workspace === 'setup') {
      return { redPlayer: '红方', blackPlayer: '黑方', event: '局面编辑', date: new Date().toISOString().slice(0, 10), result: '进行中', site: '象棋X 局面编辑', opening: '自定义编辑局面', isFavorite: false };
    }
    if (workspace !== 'play') return sess.metadata;
    const res: GameMetadata['result'] = gameplay.effectiveTerminal
      ? gameplay.effectiveTerminal.winner === 'red' ? '红胜' : gameplay.effectiveTerminal.winner === 'black' ? '黑胜' : '和棋'
      : '进行中';
    const handicapLabel =
      gameplay.handicap === 'even'
        ? '分先'
        : gameplay.handicap === 'move-first'
          ? '让先'
          : gameplay.handicap === 'left-horse'
            ? '让左马'
            : '让双马';
    const tierLabel = skillTierLabel(gameplay.skillTier);
    const isLocalPvp = gameplay.playOpponentMode === 'local-pvp';
    const redPlayer = isLocalPvp
      ? '红方棋手'
      : gameplay.playHumanCamp === 'red'
        ? '玩家（红方）'
        : `电脑引擎（${tierLabel}）`;
    const blackPlayer = isLocalPvp
      ? '黑方棋手'
      : gameplay.playHumanCamp === 'black'
        ? '玩家（黑方）'
        : `电脑引擎（${tierLabel}）`;
    return {
      redPlayer,
      blackPlayer,
      event: gameplay.playCustomPosition
        ? isLocalPvp
          ? '实战对弈 · 本地双人 (自定义残局)'
          : '实战对弈 · 人机 (自定义残局)'
        : isLocalPvp
          ? `实战对弈 · 本地双人 (${handicapLabel})`
          : `实战对弈 · 人机 (${handicapLabel})`,
      date: new Date().toISOString().slice(0, 10),
      result: res,
      site: '象棋X 实战对弈',
      opening: gameplay.playCustomPosition
        ? '自定义残局实战'
        : isLocalPvp
          ? `本地双人实战 (${handicapLabel})`
          : `人机实战 (${handicapLabel})`,
      isFavorite: false,
    };
  }, [
    workspace,
    sess.metadata,
    gameplay.effectiveTerminal,
    gameplay.handicap,
    gameplay.skillTier,
    gameplay.playOpponentMode,
    gameplay.playHumanCamp,
    gameplay.playCustomPosition,
  ]);

  const activeQuota = useMemo(
    () =>
      computeDualQuotaPreview({
        threadsStr: eng.engineThreads,
        hashStr: eng.engineHashMb,
        splitOnDual: eng.splitDualResources,
        dualActive: eng.compareMode && eng.bothEnginesReady,
      }),
    [
      eng.engineThreads,
      eng.engineHashMb,
      eng.splitDualResources,
      eng.compareMode,
      eng.bothEnginesReady,
    ],
  );
  const modalHostProps = buildModalHostProps({
    activeModal,
    importTab,
    exportTab,
    helpTab,
    linkModalTab,
    settingsTab,
    onUnreadInboxCountChange: setUnreadInboxCount,
    appTheme,
    fontScale,
    soundEnabled,
    autoDownloadUpdate,
    boardTheme,
    fontScheme,
    useTraditionalChar,
    showBoardCoordinates,
    flipped: sess.flipped,
    workspace,
    pieces: sess.pieces,
    turn: sess.turn,
    currentPly: sess.currentPly,
    activeMovesList,
    mainMoves: sess.mainMoves,
    sessionStartPieces: sess.sessionStartPieces,
    sessionStartTurn: sess.sessionStartTurn,
    studyMoveTree: sess.studyMoveTree,
    exportedPgn,
    boardAnnotations,
    metadata: sess.metadata,
    exportMetadata,
    initialLibrarySearch,
    libraryPositionSearchActive,
    cloudBookEnabled: effectiveCloudBookEnabled,
    cloudBookEndpoint,
    eng,
    lib,
    opening,
    gameplay,
    link,
    review,
    cloud,
    appUpdate,
    onClose: () => {
      setAccountReturnTarget(null);
      setActiveModal(null);
    },
    onOpenModal: handleOpenModal,
    onSaveMetadata: sess.setMetadata,
    onTogglePositionSearchMode: setLibraryPositionSearchActive,
    onChangeAppTheme: setAppTheme,
    onChangeFontScale: setFontScale,
    onChangeSoundEnabled: (enabled: boolean) => {
      unlockAudioContext();
      setSoundEnabled(enabled);
    },
    onChangeAutoDownloadUpdate: setAutoDownloadUpdate,
    onChangeBoardTheme: setBoardTheme,
    onChangeFontScheme: setFontScheme,
    onChangeUseTraditionalChar: setUseTraditionalChar,
    onChangeShowBoardCoordinates: setShowBoardCoordinates,
    onToggleCompareMode: handleToggleCompareMode,
    onChangeMultiPvCount: handleChangeMultiPvCount,
    onChangeCloudBookEnabled: handleChangeCloudBookEnabled,
    onChangeCloudBookEndpoint: setCloudBookEndpoint,
    onStatus: setStatusMessage,
    onToggleLiveAnalysis: handleToggleLiveAnalysis,
    onAnalyzeThisGame: handleAnalyzeThisGame,
    onOpenAiCoach: () => {
      setWorkspace('study');
      setSidebarCollapsed(false);
      setRightTab('coach');
    },
    onEnterLinkMiniMode: () => {
      setActiveModal(null);
      handleSetLinkMiniMode(true, loadMiniShowBoardPref(link.uiState.mode));
    },
  });

  const workspacePropsArg = {
    workspace,
    rightTab,
    sidebarCollapsed,
    sidebarWidth,
    setSidebarWidth,
    wideThreeCol,
    appTheme,
    fontScale,
    soundEnabled,
    boardTheme,
    fontScheme,
    useTraditionalChar,
    showBoardCoordinates,
    cloudSignedIn,
    referralCode: cloud.status?.entitlements?.referralCode ?? null,
    canUseAiCoach: cloudCanUseAiCoach,
    canUseLiveBroadcast: cloudCanUseLiveBroadcast,
    canUseCompareMode: canUseCompareMode(cloud.status),
    cloudBookEnabled: effectiveCloudBookEnabled,
    cloudBookChannel: cloudBookAccess.channel,
    playUseOpeningBook,
    onChangePlayUseOpeningBook: setPlayUseOpeningBook,
    playFullStrengthMoveTimeMs,
    onChangePlayFullStrengthMoveTimeMs: setPlayFullStrengthMoveTimeMs,
    selectedPieceId,
    legalTargets,
    lastMove,
    activeMovesList,
    inCheckCamp,
    materialStats,
    isStudySpoilerMasked,
    studyBoardAnnotations,
    hoveredArrow,
    hintArrow,
    impactEffect,
    terminalDismissed,
    currentEngineEval,
    isBotThinking,
    isReplaying,
    hasBoardAnnotations,
    clearAnnotationsNonce,
    exportMetadata,
    sess,
    eng,
    review,
    lib,
    opening,
    gameplay,
    link,
    setSidebarCollapsed,
    setRightTab,
    setActiveModal,
    setTerminalDismissed,
    setHasBoardAnnotations,
    setBoardAnnotations,
    setClearAnnotationsNonce,
    setIsReplaying,
    setHoveredArrow,
    setHintArrow,
    onEnableCloudBook: handleEnableCloudBook,
    setInitialLibrarySearch,
    setLibraryPositionSearchActive,
    handleOpenModal,
    handleToggleLiveAnalysis,
    handleToggleCompareMode,
    handleChangeMultiPvCount,
    handleAnalyzeThisGame,
    handleLoadSample,
  };
  const plannedAutoMove = useMemo(() => {
    if (link.uiState.mode !== 'auto_play' || !link.uiState.decisionUci) return null;
    const parsed = parseUciMove(link.uiState.decisionUci);
    if (!parsed) return null;
    const moving = getPieceAt(sess.pieces, parsed.from.row, parsed.from.col);
    const notation = moving
      ? formatChineseMoveNotation(moving, parsed.from, parsed.to, sess.pieces)
      : undefined;
    return { from: parsed.from, to: parsed.to, notation };
  }, [link.uiState.mode, link.uiState.decisionUci, sess.pieces]);

  if (linkMiniMode && link.uiState.active) {
    return (
      <Suspense fallback={null}>
      <LinkMiniHud
        uiState={link.uiState}
        stylePreset={link.config.style}
        emergencyHotkey={link.config.advanced.emergencyHotkey}
        resyncing={link.resyncing}
        studyAnalysisEnabled={resolveEffectiveStudyAnalysis(link.config, link.uiState.mode)}
        pieces={sess.pieces}
        flipped={sess.flipped}
        boardTheme={boardTheme}
        useTraditionalChar={useTraditionalChar}
        showMiniBoard={linkMiniShowBoard}
        onToggleMiniBoard={handleToggleLinkMiniBoard}
        lastMove={lastMove ? { from: lastMove.from, to: lastMove.to } : null}
        recommendedMove={
          eng.analysisFresh && eng.multiPvData.lines[0]?.firstMove
            ? eng.multiPvData.lines[0].firstMove
            : null
        }
        plannedAutoMove={plannedAutoMove}
        lastMoveNotation={lastMove?.notation ?? null}
        recommendedMoveNotation={
          eng.analysisFresh ? (eng.multiPvData.lines[0]?.firstMove?.notation ?? null) : null
        }
        engineEval={currentEngineEval}
        engineDepth={eng.analysisFresh ? (eng.multiPvData.lines[0]?.depth ?? null) : null}
        canSwitchAutoPlay={cloudCanLinkAutoPlay && link.uiState.sourceKind === 'window'}
        modeSwitching={link.modeSwitching}
        pendingAutoPlayRiskConfirm={pendingLinkAutoPlayRiskConfirm}
        onConfirmAutoPlayRisk={() => {
          void handleConfirmLinkAutoPlayRisk();
        }}
        onCancelAutoPlayRisk={() => setPendingLinkAutoPlayRiskConfirm(false)}
        onUpgradeToFullPower={() => {
          void link
            .updateConfig({ ...link.config, style: 'calm' })
            .then(() => {
              link.dismissGameOverSuggestion();
              setStatusMessage('已切换自动走棋为「全力」档（单步上限 14s），下局自动生效');
            })
            .catch((e) => setStatusMessage(`切换思考节奏失败：${String(e)}`));
        }}
        onDismissFullPowerSuggestion={link.dismissGameOverSuggestion}
        onSwitchMode={(mode) => {
          void handleSwitchLinkMode(mode);
        }}
        onToggleSideToMove={() => {
          void link.toggleSideToMove();
        }}
        onToggleOurSide={() => {
          void link.toggleOurSide();
        }}
        onExpand={() => handleSetLinkMiniMode(false)}
        onPause={() => {
          void link.pauseSession();
        }}
        onResume={() => {
          void link.resumeSession();
        }}
        onActivateTargetWindow={() => {
          void link.activateTargetWindow({ resumeAfter: true });
        }}
        onQuickResync={() => {
          void link.resyncSession();
        }}
        onDisconnect={() => {
          linkWindowPinnedRef.current = false;
          setLinkWindowPinned(false);
          handleSetLinkMiniMode(false);
          void link.stopSession();
        }}
      />
      </Suspense>
    );
  }

  const centerStageProps = buildCenterStageProps(workspacePropsArg);
  const rightSidebarProps = buildRightSidebarProps(workspacePropsArg);

  return (
    <div
      onDragEnter={lib.handleRootFileDragEnter}
      onDragOver={lib.handleRootFileDragOver}
      onDragLeave={lib.handleRootFileDragLeave}
      onDrop={lib.handleRootFileDrop}
      className="h-screen w-screen overflow-hidden flex flex-col xq-canvas select-none relative"
    >
      <Titlebar
        workspace={workspace}
        isConnected={link.uiState.active}
        linkTone={
          !link.uiState.active
            ? 'idle'
            : link.uiState.sessionState === 'paused'
              ? 'paused'
              : link.uiState.autoplayActive
                ? 'autoplay'
                : 'observe'
        }
        unreadConnectCount={link.uiState.unreadCount}
        cloudSignedIn={Boolean(cloud.status?.signedIn)}
        cloudSyncing={cloud.syncing}
        cloudNickname={cloud.status?.user?.nickname}
        cloudEmailBound={Boolean(cloud.status?.user?.providers?.includes('email'))}
        cloudMaskedEmail={cloud.status?.maskedEmail}
        unreadInboxCount={unreadInboxCount}
        onChangeWorkspace={gameplay.handleSwitchWorkspace}
        onOpenModal={(id) => handleOpenModal(id)}
      />

      <AppTopBanners
        isRootFileDragging={lib.isRootFileDragging}
        linkUiState={link.uiState}
        linkStylePreset={link.config.style}
        emergencyHotkey={link.config.advanced.emergencyHotkey}
        workspace={workspace}
        linkResyncing={link.resyncing}
        linkModeSwitching={link.modeSwitching}
        canLinkAutoPlay={cloudCanLinkAutoPlay}
        linkDetachedFromLive={link.isDetachedFromLive}
        pendingLinkAutoPlayRiskConfirm={pendingLinkAutoPlayRiskConfirm}
        onConfirmLinkAutoPlayRisk={() => {
          void handleConfirmLinkAutoPlayRisk();
        }}
        onCancelLinkAutoPlayRisk={() => setPendingLinkAutoPlayRiskConfirm(false)}
        onUpgradeLinkToFullPower={() => {
          void link
            .updateConfig({ ...link.config, style: 'calm' })
            .then(() => {
              link.dismissGameOverSuggestion();
              setStatusMessage('已切换自动走棋为「全力」档（单步上限 14s），下局自动生效');
            })
            .catch((e) => setStatusMessage(`切换思考节奏失败：${String(e)}`));
        }}
        onDismissLinkFullPowerSuggestion={link.dismissGameOverSuggestion}
        onSwitchLinkMode={(mode) => {
          void handleSwitchLinkMode(mode);
        }}
        onRequireAutoPlayAccount={() => {
          setStatusMessage(
            cloud.status?.signedIn
              ? '自动走棋为付费会员功能，请升级会员后启用'
              : '自动走棋需登录并升级付费会员',
          );
          handleOpenModal('account', { returnTo: 'close', requirePro: true });
        }}
        onSnapLinkToLive={() => {
          link.snapToLiveTip();
          setStatusMessage('已同步到外部最新局面');
        }}
        onPauseLink={() => {
          void link.pauseSession();
        }}
        onResumeLink={() => {
          void link.resumeSession();
        }}
        onResyncLink={() => {
          void link.resyncSession();
        }}
        onToggleLinkSideToMove={() => {
          void link.toggleSideToMove();
        }}
        onToggleLinkOurSide={() => {
          void link.toggleOurSide();
        }}
        onActivateLinkTargetWindow={() => {
          void link.activateTargetWindow({ resumeAfter: true });
        }}
        onOpenLinkModal={(tab) => handleOpenModal('link', tab ? { linkTab: tab } : undefined)}
        linkWindowPinned={linkWindowPinned}
        onToggleLinkWindowPin={handleToggleLinkWindowPin}
        onEnterLinkMiniMode={() =>
          handleSetLinkMiniMode(true, loadMiniShowBoardPref(link.uiState.mode))
        }
        onDisconnectLink={() => {
          void link.stopSession();
        }}
        onReturnToStudy={() => gameplay.handleSwitchWorkspace('study')}
        showUpdateBanner={appUpdate.showUpdateBanner}
        currentVersion={appUpdate.appVersion}
        latestVersion={appUpdate.updateInfo?.latest ?? null}
        updateNotes={appUpdate.updateInfo?.notes ?? null}
        onOneClickUpdate={() => {
          void appUpdate.oneClickUpdate();
        }}
        updateDownloading={appUpdate.updateDownloading}
        updateDownloadProgress={appUpdate.updateDownloadProgress}
        updateReadyVersion={appUpdate.updateReadyVersion}
        updateInstalledOnDisk={appUpdate.updateInstalledOnDisk}
        onOpenUpdateDownload={() => {
          void appUpdate.openDownloadPage();
        }}
        onOpenUpdateDetails={() => handleOpenModal('help', { helpTab: 'about' })}
        onDismissUpdateBanner={appUpdate.dismissUpdateBanner}
        showWelcomeGuide={!welcomeGuideDismissed && !appUpdate.showUpdateBanner}
        welcomeAssetsReady={eng.engineStatus === 'ready' || Boolean(eng.engineIsBuiltin)}
        onOpenAssetsSettings={() => {
          dismissWelcomeGuide();
          handleOpenModal('settings');
        }}
        onWelcomeStartAnalysis={() => {
          dismissWelcomeGuide();
          if (workspace !== 'study') {
            gameplay.handleSwitchWorkspace('study');
          }
          if (eng.engineStatus !== 'ready' || review.reviewRuntime?.status === 'running') {
            return;
          }
          if (linkActiveForEngine) {
            setStatusMessage('自动走棋进行中，已暂停实时分析（切换观棋或断开连线后可用）');
            return;
          }
          if (eng.primaryError) {
            eng.handleRetryPrimaryEngine();
            return;
          }
          if (!eng.isAnalyzing) {
            try {
              window.localStorage.setItem('xiangqix.hint.analysisHotkey.v1', '1');
            } catch {
              /* ignore */
            }
            eng.setLastAnalysisEnabled(true);
            eng.setIsAnalyzing(true);
            setStatusMessage('已开启分析 · A 键启停，空格走最佳着');
          }
        }}
        onWelcomeStartPlay={() => {
          dismissWelcomeGuide();
          gameplay.handleSwitchWorkspace('play');
        }}
        onWelcomeOpenLink={() => {
          dismissWelcomeGuide();
          handleOpenModal('link');
        }}
        onDismissWelcomeGuide={dismissWelcomeGuide}
        hasShareSession={Boolean(initialShareParsed.session)}
        shareBannerDismissed={shareBannerDismissed}
        currentPly={sess.currentPly}
        totalMoves={activeMovesList.length}
        onDismissShareBanner={() => setShareBannerDismissed(true)}
        pendingDroppedBackup={lib.pendingDroppedBackup}
        onRestoreBackup={lib.handleRestoreLibraryBackup}
        onDismissDroppedBackup={() => lib.setPendingDroppedBackup(null)}
        importBannerMessage={importBannerMessage}
        onDismissImportBanner={() => setImportBannerMessage(null)}
      />

      <main className="flex-1 min-h-0 flex flex-row overflow-hidden relative">
        <ActivityRail
          workspace={workspace}
          activeModal={activeModal}
          appTheme={appTheme}
          soundEnabled={soundEnabled}
          libraryCount={lib.libraryGames.length}
          hasUpdate={appUpdate.hasUpdate}
          latestVersion={appUpdate.updateInfo?.latest ?? null}
          wideThreeCol={wideThreeCol}
          onToggleWideThreeCol={() => {
            setWideThreeCol((prev) => {
              const next = !prev;
              if (next && rightTab === 'opening') {
                setRightTab('moves');
              }
              return next;
            });
          }}
          onOpenModal={(id) => handleOpenModal(id)}
          onToggleSound={() => {
            unlockAudioContext();
            setSoundEnabled((prev) => !prev);
          }}
          onChangeTheme={setAppTheme}
        />

        {workspace === 'study' && wideThreeCol && (
          <aside
            aria-label="宽屏定式参考栏"
            className="hidden min-[1440px]:flex w-[300px] h-full min-h-0 border-r xq-surface flex-col shrink-0 overflow-hidden"
          >
            <div className="h-9 px-3 border-b xq-border flex items-center justify-between gap-2 shrink-0 select-none">
              <span className="text-xs font-semibold xq-text-primary">定式参考 · 三栏研棋</span>
              <button
                type="button"
                onClick={() => setWideThreeCol(false)}
                title="收起左侧定式栏"
                className="px-1.5 py-0.5 rounded text-xs xq-btn-ghost cursor-pointer"
              >
                收起
              </button>
            </div>
            <Suspense fallback={<div className="p-4 text-xs xq-text-muted">加载定式库中…</div>}>
              <OpeningBookPanel
                turn={rightSidebarProps.turn}
                currentPly={rightSidebarProps.currentPly}
                activeMoves={rightSidebarProps.activeMovesList}
                matchedNode={rightSidebarProps.matchedOpeningNode}
                lastMatchedInfo={rightSidebarProps.lastMatchedOpeningInfo}
                matchedLibraryCount={rightSidebarProps.matchedLibraryCount}
                activeMatchKeyword={rightSidebarProps.activeMatchKeyword}
                isMirroredMatch={rightSidebarProps.isMirroredOpeningMatch}
                positionHitsCount={rightSidebarProps.positionHitsCount}
                sourceMode={rightSidebarProps.openingSourceMode}
                onChangeSourceMode={rightSidebarProps.onChangeOpeningSourceMode}
                privateTreeFolderId={rightSidebarProps.privateTreeFolderId}
                onChangePrivateTreeFolderId={rightSidebarProps.onChangePrivateTreeFolderId}
                libraryFolders={rightSidebarProps.libraryFolders}
                personalTreeStats={rightSidebarProps.personalTreeStats}
                personalMatchedNode={rightSidebarProps.personalMatchedNode}
                isPersonalMirrored={rightSidebarProps.isPersonalMirrored}
                externalBooks={rightSidebarProps.externalBooks}
                externalMatchedMoves={rightSidebarProps.externalMatchedMoves}
                isExternalMirrored={rightSidebarProps.isExternalMirrored}
                externalMatchedBookNames={rightSidebarProps.externalMatchedBookNames}
                onMountExternalBookFiles={rightSidebarProps.onMountExternalBookFiles}
                onRemoveExternalBook={rightSidebarProps.onRemoveExternalBook}
                cloudBookEnabled={rightSidebarProps.cloudBookEnabled}
                cloudBookChannel={rightSidebarProps.cloudBookChannel}
                onEnableCloudBook={rightSidebarProps.onEnableCloudBook}
                onOpenAccount={() => handleOpenModal('account', { returnTo: 'close' })}
                cloudBookStatus={rightSidebarProps.cloudBookStatus}
                cloudBookMoves={rightSidebarProps.cloudBookMoves}
                cloudBookMessage={rightSidebarProps.cloudBookMessage}
                onRefreshCloudBook={rightSidebarProps.onRefreshCloudBook}
                onOpenSettingsModal={() => handleOpenModal('settings')}
                onSelectOpeningMove={rightSidebarProps.onExecuteMoveOnBoard}
                onHoverOpeningMove={rightSidebarProps.onHoverArrow}
                onJumpToPly={(ply) => rightSidebarProps.onJumpPly(ply, false)}
                onApplyOpeningPreset={rightSidebarProps.onApplyOpeningPreset}
                onOpenMatchingLibrary={rightSidebarProps.onOpenMatchingLibrary}
                onOpenPositionSearch={rightSidebarProps.onOpenPositionSearch}
                masked={rightSidebarProps.isStudySpoilerMasked}
                onRevealMasked={
                  rightSidebarProps.mistakeDrillState?.active
                    ? undefined
                    : rightSidebarProps.onToggleLectureSpoilerMask
                }
              />
            </Suspense>
          </aside>
        )}

        <WorkspaceCenterStage {...centerStageProps} />
        <WorkspaceRightSidebar {...rightSidebarProps} />
      </main>

      {statusMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-9 right-4 z-40 max-w-md px-3 py-1.5 rounded-lg border xq-border-strong bg-[var(--xq-bg-elevated)]/95 backdrop-blur-xs shadow-lg flex items-center gap-2 text-xs xq-text-primary animate-endgame-seal"
        >
          <span className="truncate">{statusMessage}</span>
          <button
            type="button"
            onClick={() => setStatusMessage('')}
            aria-label="关闭提示"
            className="xq-text-muted hover:text-[var(--xq-text-primary)] cursor-pointer shrink-0 leading-none px-0.5"
          >
            ×
          </button>
        </div>
      )}

      <StatusBar
        workspace={workspace}
        isAnalyzing={
          workspace === 'study' &&
          eng.engineStatus === 'ready' &&
          eng.isAnalyzing &&
          !linkActiveForEngine
        }
        compareMode={eng.compareMode}
        primaryEngineName={eng.engineLabel || '主引擎'}
        secondaryEngineName={
          eng.compareMode && eng.bothEnginesReady ? eng.secondaryEngineName || '第二引擎' : ''
        }
        engineThreads={activeQuota.threadsPerSlot ?? undefined}
        engineHashMb={activeQuota.hashMbPerSlot ?? undefined}
        turn={sess.turn}
        currentPly={sess.currentPly}
        totalPlies={activeMovesList.length}
        inCheckCamp={inCheckCamp}
        terminalOutcome={gameplay.effectiveTerminal}
        illegalMoveWarning={gameplay.illegalMoveWarning}
        isVariationActive={!!sess.variationMoves}
        linkActive={link.uiState.active}
        isLectureMasked={isStudySpoilerMasked}
        isMistakeDrillActive={workspace === 'study' && Boolean(opening.mistakeDrillState?.active)}
        advantageSummary={materialStats.advantageSummary}
        playOpponentMode={gameplay.playOpponentMode}
        playHumanCamp={gameplay.playHumanCamp}
        setupTurn={gameplay.setupTurn}
        setupPiecesCount={sess.pieces.length}
        setupValid={gameplay.setupValidation.isValid}
        wasmFallbackHint={wasmFallbackHint}
        appVersion={appUpdate.appVersion}
        hasUpdate={appUpdate.hasUpdate}
        latestVersion={appUpdate.updateInfo?.latest ?? null}
        updateDownloading={appUpdate.updateDownloading}
        updateDownloadProgress={appUpdate.updateDownloadProgress}
        updateReadyVersion={appUpdate.updateReadyVersion}
        updateInstalledOnDisk={appUpdate.updateInstalledOnDisk}
        onOpenWebsite={() => {
          void appUpdate.openWebsite();
        }}
        onOpenVersionAbout={() => handleOpenModal('help', { helpTab: 'about' })}
        onOpenEngineSettings={() => handleOpenModal('settings', { settingsTab: 'engine' })}
        onOneClickUpdateDownload={() => {
          void appUpdate.oneClickUpdate();
        }}
        onOpenUpdateDownload={() => {
          void appUpdate.openDownloadPage();
        }}
      />

      <ModalHost {...modalHostProps} />
    </div>
  );
}
