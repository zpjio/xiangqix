import type { ReviewMistakeOverlay } from './Board';
import type { WorkspaceCenterStageProps } from './WorkspaceCenterStage';
import type { WorkspaceRightSidebarProps } from './WorkspaceRightSidebar';
import type { useBoardGameplayController } from '../hooks/useBoardGameplayController';
import type { useLinkController } from '../hooks/useLinkController';
import type { useEngineController } from '../hooks/useEngineController';
import type { useGameReviewController } from '../hooks/useGameReviewController';
import type { useLibraryController } from '../hooks/useLibraryController';
import type { useOpeningAndMistakesController } from '../hooks/useOpeningAndMistakesController';
import type { useStudySessionState } from '../hooks/useStudySessionState';
import type {
  ActiveModalId,
  AppTheme,
  BoardAnnotationSnapshot,
  BoardTheme,
  Camp,
  FontScale,
  FontScheme,
  GameMetadata,
  HelpManualTab,
  ImpactEffect,
  MoveRecord,
  MultiPVArrow,
  Position,
  SettingsTabId,
  StudyRightTab,
  WorkspaceMode,
} from '../types/xiangqi';
import {
  getActiveBranchTimeline,
  getMainlineNodes,
  selectNodeInTree,
  selectPlyInTree,
  serializeMoveTreeToCompact,
} from '../utils/moveTree';
import {
  buildReviewShareCopy,
  buildShareToken,
  buildShareUrl,
  copyAsyncShareTextToClipboard,
  createWeappShareUrlLink,
} from '../utils/shareExport';
import { piecesToFen, type MaterialStats } from '../utils/xiangqiRules';

export interface BuildWorkspacePropsArgs {
  workspace: WorkspaceMode;
  rightTab: StudyRightTab;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  setSidebarWidth: React.Dispatch<React.SetStateAction<number>>;
  wideThreeCol: boolean;
  appTheme: AppTheme;
  fontScale: FontScale;
  soundEnabled: boolean;
  boardTheme: BoardTheme;
  fontScheme: FontScheme;
  useTraditionalChar: boolean;
  showBoardCoordinates: boolean;
  cloudSignedIn: boolean;
  referralCode?: string | null;
  canUseAiCoach: boolean;
  canUseLiveBroadcast: boolean;
  canUseCompareMode: boolean;
  cloudBookEnabled: boolean;
  cloudBookChannel: 'locked' | 'free' | 'pro';
  playUseOpeningBook: boolean;
  playFullStrengthMoveTimeMs: import('../playVsEngine').FullStrengthMoveTimeMs;
  selectedPieceId: string | null;
  legalTargets: Position[];
  lastMove: MoveRecord | null;
  activeMovesList: MoveRecord[];
  inCheckCamp: Camp | null;
  materialStats: MaterialStats;
  isStudySpoilerMasked: boolean;
  studyBoardAnnotations: BoardAnnotationSnapshot | undefined;
  hoveredArrow: MultiPVArrow | null;
  hintArrow: MultiPVArrow | null;
  impactEffect: ImpactEffect | null;
  terminalDismissed: boolean;
  currentEngineEval: WorkspaceCenterStageProps['currentEngineEval'];
  isBotThinking: boolean;
  isReplaying: boolean;
  hasBoardAnnotations: boolean;
  clearAnnotationsNonce: number;
  exportMetadata: GameMetadata;
  sess: ReturnType<typeof useStudySessionState>;
  eng: ReturnType<typeof useEngineController>;
  review: ReturnType<typeof useGameReviewController>;
  lib: ReturnType<typeof useLibraryController>;
  opening: ReturnType<typeof useOpeningAndMistakesController>;
  gameplay: ReturnType<typeof useBoardGameplayController>;
  link: ReturnType<typeof useLinkController>;
  setSidebarCollapsed: React.Dispatch<React.SetStateAction<boolean>>;
  setRightTab: React.Dispatch<React.SetStateAction<StudyRightTab>>;
  setActiveModal: React.Dispatch<React.SetStateAction<ActiveModalId>>;
  setTerminalDismissed: React.Dispatch<React.SetStateAction<boolean>>;
  setHasBoardAnnotations: React.Dispatch<React.SetStateAction<boolean>>;
  setBoardAnnotations: React.Dispatch<React.SetStateAction<BoardAnnotationSnapshot>>;
  setClearAnnotationsNonce: React.Dispatch<React.SetStateAction<number>>;
  setIsReplaying: React.Dispatch<React.SetStateAction<boolean>>;
  setHoveredArrow: React.Dispatch<React.SetStateAction<MultiPVArrow | null>>;
  setHintArrow: React.Dispatch<React.SetStateAction<MultiPVArrow | null>>;
  onEnableCloudBook: () => void;
  onChangePlayUseOpeningBook: (enabled: boolean) => void;
  onChangePlayFullStrengthMoveTimeMs: (ms: import('../playVsEngine').FullStrengthMoveTimeMs) => void;
  setInitialLibrarySearch: React.Dispatch<React.SetStateAction<string | null>>;
  setLibraryPositionSearchActive: React.Dispatch<React.SetStateAction<boolean>>;
  handleOpenModal: (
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
  handleToggleLiveAnalysis: () => void;
  handleToggleCompareMode: () => void;
  handleChangeMultiPvCount: (count: 1 | 2 | 3) => void;
  handleAnalyzeThisGame: () => void;
  handleLoadSample: () => void;
}

export function buildCenterStageProps(a: BuildWorkspacePropsArgs): WorkspaceCenterStageProps {
  const isBlindRetry =
    a.review.retryMistakePly !== null || Boolean(a.opening.mistakeDrillState?.active);
  const effectiveDisplayArrows = isBlindRetry ? [] : a.eng.displayArrows;
  const last = a.lastMove;
  const reviewOverlay: ReviewMistakeOverlay | null =
    a.workspace === 'study' &&
    !a.isStudySpoilerMasked &&
    !isBlindRetry &&
    effectiveDisplayArrows.length === 0 &&
    last !== null &&
    (last.quality === '缓' || last.quality === '败') &&
    Boolean(last.bestFrom && last.bestTo && last.bestAlternative) &&
    !(
      last.bestFrom!.row === last.from.row &&
      last.bestFrom!.col === last.from.col &&
      last.bestTo!.row === last.to.row &&
      last.bestTo!.col === last.to.col
    )
      ? {
          playedFrom: last.from,
          playedTo: last.to,
          playedQuality: last.quality,
          bestArrow: {
            rank: 1,
            from: last.bestFrom!,
            to: last.bestTo!,
            scoreText: `正着 ${last.bestAlternative}`,
            notation: last.bestAlternative!,
          },
        }
      : null;

  return {
    workspace: a.workspace,
    flipped: a.sess.flipped,
    turn: a.sess.turn,
    pieces: a.sess.pieces,
    mainMoves: a.sess.mainMoves,
    activeMovesList: a.activeMovesList,
    variationMoves: a.sess.variationMoves,
    currentPly: a.sess.currentPly,
    selectedPieceId: a.selectedPieceId,
    legalTargets: a.legalTargets,
    lastMove: a.lastMove,
    metadata: a.sess.metadata,
    playOpponentMode: a.gameplay.playOpponentMode,
    playHumanCamp: a.gameplay.playHumanCamp,
    handicap: a.gameplay.handicap,
    playCustomPosition: a.gameplay.playCustomPosition,
    clockStore: a.sess.clockStoreRef.current,
    clockPresetId: a.sess.clockPresetId,
    isClockWorkspaceActive: a.gameplay.isClockWorkspaceActive,
    clockPaused: a.gameplay.isClockPausedEffective,
    inCheckCamp: a.inCheckCamp,
    materialStats: a.materialStats,
    useTraditionalChar: a.useTraditionalChar,
    showBoardCoordinates: a.showBoardCoordinates,
    boardTheme: a.boardTheme,
    appTheme: a.appTheme,
    fontScheme: a.fontScheme,
    isStudySpoilerMasked: a.isStudySpoilerMasked,
    displayArrows: effectiveDisplayArrows,
    secondaryPvArrow: isBlindRetry ? null : a.eng.secondaryPvArrow,
    threatArrow: a.eng.threatArrow,
    reviewOverlay,
    hideMoveQualityBadge: isBlindRetry,
    threatRadarEnabled: a.eng.threatRadarEnabled,
    onToggleThreatRadar: () => a.eng.setThreatRadarEnabled((p) => !p),
    hoveredArrow: a.hoveredArrow,
    hintArrow: a.hintArrow,
    impactEffect: a.impactEffect,
    checkAttackLines: a.gameplay.checkAttackLines,
    checkSealEffect: a.gameplay.checkSealEffect,
    illegalCheckCamp: a.gameplay.illegalCheckCamp,
    illegalMoveWarning: a.gameplay.illegalMoveWarning,
    effectiveTerminal: a.gameplay.effectiveTerminal,
    terminalDismissed: a.terminalDismissed,
    drawClaimPrompt: a.gameplay.drawClaimPrompt,
    currentEngineEval: a.currentEngineEval,
    secondaryScoreCp: a.eng.secondaryFresh ? (a.eng.freshSecondaryLines[0]?.scoreCp ?? null) : null,
    compareActive: a.eng.compareMode && a.eng.isAnalyzing && a.eng.bothEnginesReady,
    setupSelectedTemplate: a.gameplay.setupSelectedTemplate,
    isBotThinking: a.isBotThinking,
    isReplaying: a.isReplaying,
    hasBoardAnnotations: a.hasBoardAnnotations,
    studyMoveTree: a.sess.studyMoveTree,
    studyResetNonce: a.sess.studyResetNonce,
    studyBoardAnnotations: a.studyBoardAnnotations,
    clearAnnotationsNonce: a.clearAnnotationsNonce,
    ...a.gameplay.navFlags,
    sidebarCollapsed: a.sidebarCollapsed,
    onExpandSidebar: () => a.setSidebarCollapsed(false),
    onOpenGameInfo: () => a.setActiveModal('game-info'),
    onDismissTerminal: () => a.setTerminalDismissed(true),
    onRestoreTerminal: () => a.setTerminalDismissed(false),
    onEnterReviewTab: () => { a.setRightTab('review'); a.setTerminalDismissed(true); },
    onTransferPlayToStudy: a.gameplay.handleTransferPlayToStudy,
    onAnalyzeThisGame: a.handleAnalyzeThisGame,
    onNewGame: a.gameplay.handleNewGame,
    onAcceptDrawClaim: a.gameplay.handleAcceptDrawClaim,
    onDismissDrawClaim: a.gameplay.handleDismissDrawClaim,
    onStepBackFromViolation: a.gameplay.handleStepBackFromViolation,
    onUserAnnotationsChange: a.setHasBoardAnnotations,
    onAnnotationsSnapshotChange: a.setBoardAnnotations,
    onUserEditedAnnotations: a.gameplay.handleUserEditedBoardAnnotations,
    onOpenExportModal: () => a.handleOpenModal('fen-pgn', { ioTab: 'export' }),
    onSelectIntersection: a.gameplay.handleSelectIntersection,
    onEnsureSelectedPiece: a.gameplay.handleEnsureSelectedPiece,
    onDropMove: a.gameplay.handleDropMove,
    onBoardNavJumpPly: (ply) => a.gameplay.handleJumpPly(ply, !!a.sess.variationMoves),
    onToggleReplay: () => a.setIsReplaying((p) => !p),
    onFlipBoard: () => a.sess.setFlipped((p) => !p),
    onUndoMove: a.gameplay.handleUndoMove,
    onTriggerHint: a.gameplay.handleTriggerHint,
    onClearBoardAnnotations: () => a.setClearAnnotationsNonce((n) => n + 1),
  };
}

export function buildRightSidebarProps(a: BuildWorkspacePropsArgs): WorkspaceRightSidebarProps {
  return {
    workspace: a.workspace,
    cloudSignedIn: a.cloudSignedIn,
    canUseAiCoach: a.canUseAiCoach,
    canUseLiveBroadcast: a.canUseLiveBroadcast,
    canUseCompareMode: a.canUseCompareMode,
    sidebarCollapsed: a.sidebarCollapsed,
    sidebarWidth: a.sidebarWidth,
    onChangeSidebarWidth: a.setSidebarWidth,
    wideThreeCol: a.wideThreeCol,
    fontScale: a.fontScale,
    rightTab: a.rightTab,
    turn: a.sess.turn,
    pieces: a.sess.pieces,
    flipped: a.sess.flipped,
    useTraditionalChar: a.useTraditionalChar,
    engineStatus: a.eng.engineStatus,
    installProgress: a.eng.installProgress,
    installProgressMessage: a.eng.installProgressMessage,
    isAnalyzing: a.eng.isAnalyzing,
    depthCeiling: a.eng.depthCeiling,
    multiPvCount: a.eng.multiPvCount,
    onChangeMultiPvCount: a.handleChangeMultiPvCount,
    onChangeDepthCeiling: a.eng.setDepthCeiling,
    scrubGlance: a.eng.scrubGlance,
    isSettled: a.eng.isSettled,
    secondarySettled: a.eng.secondarySettled,
    linkAutoPlayActive: a.link.uiState.active && a.link.uiState.mode === 'auto_play',
    linkObserveActive: a.link.uiState.active && a.link.uiState.mode !== 'auto_play',
    syncStudyStrength: a.eng.syncStudyStrength,
    observeDeepOverride: a.eng.observeDeepOverride,
    backpressureActive: a.eng.backpressureActive,
    onToggleObserveDeep: () => a.eng.setObserveDeepOverride((v) => !v),
    streamTelemetry: a.eng.streamTelemetry,
    analysisFresh: a.eng.analysisFresh,
    multiPvLines: a.eng.multiPvData.lines,
    engineLabel: a.eng.engineLabel,
    engineFullName: a.eng.engineFullName,
    compareMode: a.eng.compareMode,
    compareReason: a.eng.compareReason,
    freshSecondaryLines: a.eng.freshSecondaryLines,
    secondaryEngineName: a.eng.secondaryEngineName,
    secondaryEnginePath: a.eng.secondaryEnginePath,
    secondaryStarted: a.eng.secondaryStarted,
    secondaryStarting: a.eng.secondaryStarting,
    secondaryError: a.eng.secondaryError,
    primaryError: a.eng.primaryError,
    isStudySpoilerMasked: a.isStudySpoilerMasked,
    mistakeDrillState: a.opening.mistakeDrillState,
    activeDrillCard: a.opening.activeDrillCard,
    reviewRuntime: a.review.reviewRuntime,
    reviewAccuracy: a.review.reviewAccuracy,
    reviewOpeningNameZh: a.review.reviewOpeningNameZh,
    gameReviewProfile: a.review.gameReviewProfile,
    playOpponentMode: a.gameplay.playOpponentMode,
    playHumanCamp: a.gameplay.playHumanCamp,
    handicap: a.gameplay.handicap,
    skillTier: a.gameplay.skillTier,
    playUseOpeningBook: a.playUseOpeningBook,
    playFullStrengthMoveTimeMs: a.playFullStrengthMoveTimeMs,
    effectiveThreads: a.eng.effectiveThreads,
    effectiveHashMb: a.eng.effectiveHashMb,
    engineIsBuiltin: a.eng.engineIsBuiltin,
    builtinTbReady: a.eng.builtinTbReady,
    playCustomPosition: a.gameplay.playCustomPosition,
    clockPresetId: a.sess.clockPresetId,
    clockPaused: a.sess.clockPaused,
    isBotThinking: a.isBotThinking,
    isEvaluatingDraw: a.gameplay.isEvaluatingDraw,
    effectiveTerminal: a.gameplay.effectiveTerminal,
    playActionNotice: a.gameplay.playActionNotice,
    setupSelectedTemplate: a.gameplay.setupSelectedTemplate,
    setupTurn: a.gameplay.setupTurn,
    setupValidation: a.gameplay.setupValidation,
    setupPlacementError: a.gameplay.setupPlacementError,
    hasBoardAnnotations: a.hasBoardAnnotations,
    mainMoves: a.sess.mainMoves,
    variationMoves: a.sess.variationMoves,
    branchOriginPly: a.sess.branchOriginPly,
    studyMoveTree: a.sess.studyMoveTree,
    currentPly: a.sess.currentPly,
    activeMovesList: a.activeMovesList,
    metadata: a.sess.metadata,
    linkUiState: a.link.uiState,
    isDetachedFromLive:
      a.link.uiState.active &&
      a.link.config.syncBoard &&
      Boolean(a.sess.studyMoveTree.nodes[a.link.liveTipNodeId]) &&
      a.sess.studyMoveTree.activeNodeId !== a.link.liveTipNodeId,
    linkLiveTipPly: a.link.liveTipPly,
    canSaveCurrentGame: a.lib.canSaveCurrentGame,
    isExistingUserSave: a.lib.isExistingUserSave,
    autoSaveState: a.lib.autoSaveState,
    activeLibraryGameId: a.sess.activeLibraryGameId,
    retryMistakePly: a.review.retryMistakePly,
    retryFeedback: a.review.retryFeedback,
    retryHintRevealed: a.review.retryHintRevealed,
    retryTargetNotation: a.review.retryTargetMove?.notation ?? null,
    unmasteredMistakesCount: a.opening.unmasteredMistakesCount,
    matchedOpeningNode: a.opening.matchedOpeningNode,
    identifiedOpeningName: a.opening.identifiedOpeningName,
    lastMatchedOpeningInfo: a.opening.lastMatchedOpeningInfo,
    matchedLibraryCount: a.opening.matchedLibraryCount,
    activeMatchKeyword: a.opening.activeMatchKeyword,
    isMirroredOpeningMatch: a.opening.isMirroredOpeningMatch,
    positionHitsCount: a.opening.positionSearchHits.length,
    openingSourceMode: a.opening.openingSourceMode,
    privateTreeFolderId: a.opening.privateTreeFolderId,
    libraryFolders: a.lib.libraryFolders,
    personalTreeStats: { nodeCount: a.opening.personalOpeningTree.nodeCount, sourceGamesCount: a.opening.personalOpeningTree.sourceGamesCount },
    personalMatchedNode: a.opening.personalOpeningResult?.node ?? null,
    isPersonalMirrored: a.opening.personalOpeningResult?.isMirrored ?? false,
    externalBooks: a.opening.externalBooks,
    externalMatchedMoves: a.opening.externalOpeningResult.moves,
    isExternalMirrored: a.opening.externalOpeningResult.isMirrored,
    externalMatchedBookNames: a.opening.externalOpeningResult.matchedBookNames,
    cloudBookEnabled: a.cloudBookEnabled,
    cloudBookChannel: a.cloudBookChannel,
    cloudBookStatus: a.opening.cloudBookStatus,
    cloudBookMoves: a.opening.cloudBookMoves,
    cloudBookMessage: a.opening.cloudBookMessage,
    onCollapseSidebar: () => a.setSidebarCollapsed(true),
    onChangeRightTab: a.setRightTab,
    onOpenModal: a.handleOpenModal,
    onToggleLectureSpoilerMask: a.opening.handleToggleLectureSpoilerMask,
    onImportEngineArchive: a.eng.handleImportEngineArchive,
    onImportSecondaryEngineArchive: a.eng.handleImportSecondaryEngineArchive,
    onUseBuiltinSecondaryEngine: a.eng.handleUseBuiltinSecondaryEngine,
    onOpenEngineGuidePage: a.eng.handleOpenEngineGuidePage,
    onToggleLiveAnalysis: a.handleToggleLiveAnalysis,
    onToggleCompareMode: a.handleToggleCompareMode,
    onPickSecondaryEngine: a.eng.handlePickSecondaryEngine,
    onRetryPrimaryEngine: a.eng.handleRetryPrimaryEngine,
    onRetrySecondaryEngine: a.eng.handleRetrySecondaryEngine,
    onExecuteMoveOnBoard: a.gameplay.executeMoveOnBoard,
    onPlayMultiPVStep: a.gameplay.handlePlayMultiPVStep,
    onInsertMultiPVLine: a.gameplay.handleInsertMultiPVLine,
    onHoverArrow: a.setHoveredArrow,
    onStartPlayGame: a.gameplay.handleStartPlayGame,
    onChangeSkillTier: a.gameplay.setSkillTier,
    onChangePlayUseOpeningBook: a.onChangePlayUseOpeningBook,
    onChangePlayFullStrengthMoveTimeMs: a.onChangePlayFullStrengthMoveTimeMs,
    onPlayMoveNow: a.gameplay.handlePlayMoveNow,
    onChangeClockPreset: a.gameplay.handleChangeClockPreset,
    onToggleClockPaused: a.gameplay.handleToggleClockPaused,
    onOfferDraw: a.gameplay.handlePlayOfferDraw,
    onResign: a.gameplay.handlePlayResign,
    onAnalyzeThisGame: a.handleAnalyzeThisGame,
    onTransferPlayToStudy: a.gameplay.handleTransferPlayToStudy,
    onSelectSetupTemplate: a.gameplay.handleSelectSetupTemplate,
    onChangeSetupTurn: a.gameplay.handleChangeSetupTurn,
    onClearSetupToKings: a.gameplay.handleClearSetupToKings,
    onResetSetupInitial: a.gameplay.handleResetSetupInitial,
    onMirrorSetup: a.gameplay.handleMirrorSetup,
    onFlipBoard: () => a.sess.setFlipped((p) => !p),
    onClearBoardAnnotations: () => a.setClearAnnotationsNonce((n) => n + 1),
    onApplySetupFen: a.gameplay.handleApplySetupFen,
    onFinishSetup: a.gameplay.handleFinishSetup,
    onFinishSetupToPlay: a.gameplay.handleFinishSetupToPlay,
    onJumpPly: a.gameplay.handleJumpPly,
    onSelectTreeNode: a.gameplay.handleSelectTreeNode,
    onPromoteVariationNode: a.gameplay.handlePromoteVariationNode,
    onReorderVariationNode: a.gameplay.handleReorderVariationNode,
    onDeleteVariationNode: a.gameplay.handleDeleteVariationNode,
    onTruncateAfterNode: a.gameplay.handleTruncateAfterNode,
    onReturnToMainline: () => {
      if (a.link.uiState.active) {
        // Link sync: jump directly to the live mainline anchor and resume draining external moves.
        const targetNodeId = a.link.liveTipNodeId;
        if (a.sess.studyMoveTree.nodes[targetNodeId]) {
          a.sess.applyStudyMoveTree(selectNodeInTree(a.sess.studyMoveTree, targetNodeId));
        } else {
          const tipPly = getMainlineNodes(a.sess.studyMoveTree).length;
          a.sess.applyStudyMoveTree(selectPlyInTree(a.sess.studyMoveTree, tipPly, true));
        }
        a.link.resumeDrain();
      } else {
        a.sess.applyStudyMoveTree(
          selectPlyInTree(a.sess.studyMoveTree, a.sess.branchOriginPly ?? 0, true),
        );
      }
      a.review.setRetryFeedback(null);
      a.review.setRetryMistakePly(null);
      a.review.setRetryTargetMove(null);
    },
    onDiscardVariation: () => {
      const tl = getActiveBranchTimeline(a.sess.studyMoveTree);
      const targetId = tl.deepestVariationForkNodeId || tl.branchOriginNodeId;
      if (targetId) a.gameplay.handleDeleteVariationNode(targetId);
    },
    onUpdateMoveAnnotation: a.gameplay.handleUpdateMoveAnnotation,
    onMirrorStudyTree: a.gameplay.handleMirrorStudyTree,
    onPlayFromStudyPosition: a.gameplay.handlePlayFromStudyPosition,
    onEditStudyPosition: a.gameplay.handleEditStudyPosition,
    onCopyCurrentFen: a.gameplay.handleCopyCurrentFen,
    onToggleCurrentFavorite: a.lib.handleToggleCurrentFavorite,
    onSaveCurrentGame: a.lib.handleSaveCurrentGame,
    onSaveAsNewToLibrary: a.lib.handleSaveAsNewLibraryGame,
    onLoadSampleGame: a.handleLoadSample,
    onShareReview: async ({ accuracyRed, accuracyBlack, brilliantCount, openingName }) => {
      const compactTree = serializeMoveTreeToCompact(a.sess.studyMoveTree);
      const baseParams = {
        baseFen: piecesToFen(a.sess.sessionStartPieces, a.sess.sessionStartTurn),
        moves: a.sess.mainMoves,
        moveTree: compactTree,
        currentPly: a.sess.currentPly,
        flipped: a.sess.flipped,
        metadata: a.exportMetadata,
      };
      const shareToken = buildShareToken(baseParams);
      const fallbackUrl = buildShareUrl({ ...baseParams, referralCode: a.referralCode });
      let isWeappDirect = false;
      const ok = await copyAsyncShareTextToClipboard(async () => {
        const weapp = await createWeappShareUrlLink({
          shareToken,
          referralCode: a.referralCode,
        });
        isWeappDirect = Boolean(weapp?.urlLink);
        return buildReviewShareCopy({
          shareUrl: weapp?.urlLink || weapp?.shortUrl || fallbackUrl,
          totalPlies: a.sess.mainMoves.length,
          accuracyRed,
          accuracyBlack,
          brilliantCount,
          metadata: a.exportMetadata,
          openingName,
          isWeappDirect,
        });
      });
      if (!ok) return false;
      return isWeappDirect ? 'weapp' : 'web';
    },
    onChangeReviewProfile: a.review.setGameReviewProfile,
    onStartGameReview: a.review.handleStartGameReview,
    onCancelGameReview: a.review.handleCancelGameReview,
    onStartRetryMistake: (mistakeMove) => {
      a.eng.setIsAnalyzing(false);
      a.setHintArrow(null);
      a.setHoveredArrow(null);
      a.gameplay.handleJumpPly(Math.max(0, mistakeMove.ply - 1), false);
      a.review.setRetryMistakePly(mistakeMove.ply);
      a.review.setRetryHintRevealed(false);
      if (mistakeMove.bestFrom && mistakeMove.bestTo && mistakeMove.bestAlternative) {
        const sideLabel = mistakeMove.piece.camp === 'red' ? '红方' : '黑方';
        a.review.setRetryTargetMove({ from: mistakeMove.bestFrom, to: mistakeMove.bestTo, notation: mistakeMove.bestAlternative });
        a.review.setRetryFeedback(`已回到第 ${mistakeMove.ply} 手（${sideLabel}）失误前，请在左侧棋盘独立走出更佳正着`);
      }
    },
    onRevealRetryHint: () => {
      a.review.setRetryHintRevealed(true);
      const target = a.review.retryTargetMove;
      if (target) {
        a.setHintArrow({
          rank: 1,
          from: target.from,
          to: target.to,
          scoreText: `提示 ${target.notation}`,
          notation: target.notation,
        });
        a.review.setRetryFeedback(`提示：请留意「${target.notation}」的战术路线，在棋盘上走出此着`);
      }
    },
    onDemoBestAlternative: a.review.handleDemoBestAlternative,
    onClearRetryFeedback: () => {
      a.setHintArrow(null);
      a.review.setRetryFeedback(null);
      a.review.setRetryMistakePly(null);
      a.review.setRetryTargetMove(null);
      a.review.setRetryHintRevealed(false);
    },
    isMistakeMoveSaved: a.opening.isMistakeMoveSaved,
    getSavedMistakeCardId: a.opening.getSavedMistakeCardId,
    onAddMistakeCard: a.opening.handleAddMistakeCardFromReview,
    onAddAllMistakesToVault: a.opening.handleAddAllMistakesFromReview,
    onStartMistakeDrill: a.opening.handleStartMistakeDrill,
    onRevealMistakeDrillHint: a.opening.handleRevealMistakeDrillHint,
    onAdvanceMistakeDrill: a.opening.handleAdvanceMistakeDrill,
    onExitMistakeDrill: a.opening.handleExitMistakeDrill,
    onChangeOpeningSourceMode: a.opening.setOpeningSourceMode,
    onChangePrivateTreeFolderId: a.opening.setPrivateTreeFolderId,
    onMountExternalBookFiles: a.opening.handleMountExternalBookFiles,
    onRemoveExternalBook: a.opening.handleRemoveExternalBook,
    onEnableCloudBook: a.onEnableCloudBook,
    onRefreshCloudBook: a.opening.triggerCloudRefresh,
    onApplyOpeningPreset: a.opening.handleApplyOpeningPreset,
    onOpenMatchingLibrary: (keyword) => {
      a.setInitialLibrarySearch(keyword.trim() || null);
      a.setLibraryPositionSearchActive(false);
      a.setActiveModal('library');
    },
    onOpenPositionSearch: () => {
      a.setInitialLibrarySearch(null);
      a.setLibraryPositionSearchActive(true);
      a.setActiveModal('library');
    },
  };
}
