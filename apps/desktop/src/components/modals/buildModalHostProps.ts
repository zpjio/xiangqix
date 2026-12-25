import { gamesExportPgn } from '../../engineBridge';
import type { useBoardGameplayController } from '../../hooks/useBoardGameplayController';
import type { useLinkController } from '../../hooks/useLinkController';
import type { useEngineController } from '../../hooks/useEngineController';
import type { useGameReviewController } from '../../hooks/useGameReviewController';
import type { useLibraryController } from '../../hooks/useLibraryController';
import type { useOpeningAndMistakesController } from '../../hooks/useOpeningAndMistakesController';
import type { useAppVersionAndUpdate } from '../../hooks/useAppVersionAndUpdate';
import type { CloudSyncController } from '../../hooks/useCloudSyncController';
import { startFenFromSession } from '../../sessionLoad';
import type {
  ActiveModalId,
  AppTheme,
  BoardAnnotationSnapshot,
  BoardTheme,
  Camp,
  FontScale,
  GameMetadata,
  HelpManualTab,
  FontScheme,
  MoveRecord,
  MoveTreeState,
  Piece,
  SettingsTabId,
  WorkspaceMode,
} from '../../types/xiangqi';
import { formatMoveTreeToPgn } from '../../utils/moveTree';
import { downloadTextFile, formatGameToPgn } from '../../utils/xiangqiRules';
import { canUseAiCoach, canUseCameraLink, canUseLiveBroadcast } from '../../cloudBridge';
import { isProAccount } from '../../utils/featureGate';
import type { ModalHostProps } from './ModalHost';

export interface BuildModalHostArgs {
  activeModal: ActiveModalId;
  importTab: 'fen-pgn' | 'image';
  exportTab: 'import' | 'export';
  helpTab: HelpManualTab;
  linkModalTab: 'setup' | 'calibrate';
  settingsTab: SettingsTabId;
  appTheme: AppTheme;
  fontScale: FontScale;
  soundEnabled: boolean;
  autoDownloadUpdate: boolean;
  boardTheme: BoardTheme;
  fontScheme: FontScheme;
  useTraditionalChar: boolean;
  showBoardCoordinates: boolean;
  flipped: boolean;
  workspace: WorkspaceMode;
  pieces: Piece[];
  turn: Camp;
  currentPly: number;
  activeMovesList: MoveRecord[];
  mainMoves: MoveRecord[];
  sessionStartPieces: Piece[];
  sessionStartTurn: Camp;
  studyMoveTree: MoveTreeState;
  exportedPgn: string;
  boardAnnotations: BoardAnnotationSnapshot;
  metadata: GameMetadata;
  exportMetadata: GameMetadata;
  initialLibrarySearch: string | null;
  libraryPositionSearchActive: boolean;
  cloudBookEnabled: boolean;
  cloudBookEndpoint: string;
  eng: ReturnType<typeof useEngineController>;
  lib: ReturnType<typeof useLibraryController>;
  opening: ReturnType<typeof useOpeningAndMistakesController>;
  gameplay: ReturnType<typeof useBoardGameplayController>;
  link: ReturnType<typeof useLinkController>;
  review: ReturnType<typeof useGameReviewController>;
  cloud: CloudSyncController;
  onUnreadInboxCountChange?: (count: number) => void;
  appUpdate: ReturnType<typeof useAppVersionAndUpdate>;
  onClose: () => void;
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
  onSaveMetadata: React.Dispatch<React.SetStateAction<GameMetadata>>;
  onTogglePositionSearchMode: React.Dispatch<React.SetStateAction<boolean>>;
  onChangeAppTheme: React.Dispatch<React.SetStateAction<AppTheme>>;
  onChangeFontScale: React.Dispatch<React.SetStateAction<FontScale>>;
  onChangeSoundEnabled: (enabled: boolean) => void;
  onChangeAutoDownloadUpdate: (enabled: boolean) => void;
  onChangeBoardTheme: React.Dispatch<React.SetStateAction<BoardTheme>>;
  onChangeFontScheme: React.Dispatch<React.SetStateAction<FontScheme>>;
  onChangeUseTraditionalChar: React.Dispatch<React.SetStateAction<boolean>>;
  onChangeShowBoardCoordinates: React.Dispatch<React.SetStateAction<boolean>>;
  onToggleCompareMode: () => void;
  onChangeMultiPvCount: (count: 1 | 2 | 3) => void;
  onChangeCloudBookEnabled: (enabled: boolean) => void;
  onChangeCloudBookEndpoint: React.Dispatch<React.SetStateAction<string>>;
  onStatus: (msg: string) => void;
  onToggleLiveAnalysis: () => void;
  onAnalyzeThisGame: () => void;
  onOpenAiCoach?: () => void;
  onEnterLinkMiniMode?: () => void;
}

export function buildModalHostProps(a: BuildModalHostArgs): ModalHostProps {
  const baseFen = startFenFromSession(a.activeMovesList, a.sessionStartPieces, a.sessionStartTurn);
  const currentFen = startFenFromSession([], a.pieces, a.workspace === 'setup' ? a.gameplay.setupTurn : a.turn);
  const currentPgn =
    a.activeModal !== 'fen-pgn'
      ? ''
      : a.exportedPgn ||
        (a.workspace === 'study'
          ? formatMoveTreeToPgn(a.exportMetadata, a.studyMoveTree, baseFen, true, true)
          : formatGameToPgn(a.exportMetadata, a.activeMovesList, baseFen, false));

  return {
    activeModal: a.activeModal,
    importTab: a.importTab,
    ioTab: a.exportTab,
    settingsTab: a.settingsTab,
    onOpenAiCoach: a.onOpenAiCoach,
    appTheme: a.appTheme,
    fontScale: a.fontScale,
    soundEnabled: a.soundEnabled,
    autoDownloadUpdate: a.autoDownloadUpdate,
    boardTheme: a.boardTheme,
    fontScheme: a.fontScheme,
    useTraditionalChar: a.useTraditionalChar,
    showBoardCoordinates: a.showBoardCoordinates,
    multiPvCount: a.eng.multiPvCount,
    depthCeiling: a.eng.depthCeiling,
    startupAnalysisMode: a.eng.startupAnalysisMode,
    engineStatus: a.eng.engineStatus,
    installProgress: a.eng.installProgress,
    installProgressMessage: a.eng.installProgressMessage,
    engineLabel: a.eng.engineLabel,
    engineFullName: a.eng.engineFullName,
    engineIsBuiltin: a.eng.engineIsBuiltin,
    builtinBookName: a.eng.builtinBookName,
    builtinTbReady: a.eng.builtinTbReady,
    engineProtocol: a.eng.engineProtocol,
    secondaryEngineProtocol: a.eng.secondaryEngineProtocol,
    engineDetectedProtocol: a.eng.engineDetectedProtocol,
    secondaryDetectedProtocol: a.eng.secondaryDetectedProtocol,
    splitDualResources: a.eng.splitDualResources,
    engineProfiles: a.eng.engineProfiles,
    threads: a.eng.engineThreads,
    effectiveThreads: a.eng.effectiveThreads ?? undefined,
    effectiveHashMb: a.eng.effectiveHashMb ?? undefined,
    hashMb: a.eng.engineHashMb,
    syncStudyStrength: a.eng.syncStudyStrength,
    onChangeSyncStudyStrength: a.eng.setSyncStudyStrength,
    secondaryEnginePath: a.eng.secondaryEnginePath,
    secondaryEngineName: a.eng.secondaryEngineName,
    secondaryStarted: a.eng.secondaryStarted,
    secondaryStarting: a.eng.secondaryStarting,
    primaryError: a.eng.primaryError,
    secondaryIsBuiltin: a.eng.secondaryIsBuiltin,
    secondaryError: a.eng.secondaryError,
    compareMode: a.eng.compareMode,
    uiState: a.link.uiState,
    linkConfig: a.link.config,
    initialTab: a.linkModalTab,
    currentBoardFen: currentFen,
    currentFen,
    currentPgn,
    exportBaseFen: baseFen,
    exportMoves: a.activeMovesList,
    exportMoveTree: a.workspace === 'study' ? a.studyMoveTree : undefined,
    moves: a.activeMovesList,
    baseFen,
    exportCurrentPieces: a.pieces,
    exportCurrentTurn: a.turn,
    exportCurrentPly: a.currentPly,
    exportFlipped: a.flipped,
    exportAnnotations: a.boardAnnotations,
    metadata: a.activeModal === 'game-info' ? a.metadata : a.exportMetadata,
    libraryGames: a.lib.libraryGames,
    libraryFolders: a.lib.libraryFolders,
    mistakeCards: a.opening.mistakeCards,
    initialLibrarySearch: a.initialLibrarySearch,
    positionSearchHits: a.opening.positionSearchHits,
    positionSearchActive: a.libraryPositionSearchActive,
    canSaveCurrentGame: a.lib.canSaveCurrentGame,
    isExistingUserSave: a.lib.isExistingUserSave,
    isAnalyzing: a.eng.isAnalyzing && !(a.link.uiState.active && a.link.uiState.mode === 'auto_play'),
    workspace: a.workspace,
    externalBooks: a.opening.externalBooks,
    cloudBookEnabled: a.cloudBookEnabled,
    cloudBookEndpoint: a.cloudBookEndpoint,
    onClose: a.onClose,
    onSwitchWorkspace: a.gameplay.handleSwitchWorkspace,
    onJumpPly: a.gameplay.handleJumpPly,
    onOpenModal: a.onOpenModal,
    onToggleLectureSpoilerMask: a.opening.handleToggleLectureSpoilerMask,
    onMirrorStudyTree: a.gameplay.handleMirrorStudyTree,
    onPlayFromStudyPosition: () => a.gameplay.handlePlayFromStudyPosition(),
    onEditStudyPosition: () => a.gameplay.handleEditStudyPosition(),
    onCopyCurrentFen: () => a.gameplay.handleCopyCurrentFen(),
    onApplyFen: (fen, options) => {
      const ok = a.lib.handleApplyFen(fen, options);
      if (ok && options?.targetWorkspace === 'setup') {
        a.gameplay.handleApplySetupFen(fen);
      }
      return ok;
    },
    onApplyPgn: a.lib.handleApplyPgn,
    onApplyParsedImportSession: a.lib.handleApplyParsedImportSession,
    onExportLibraryBackup: a.lib.handleExportLibraryBackup,
    onRestoreLibraryBackup: a.lib.handleRestoreLibraryBackup,
    onBatchImportLibraryFiles: a.lib.handleBatchImportLibraryFiles,
    onCreateLibraryFolder: a.lib.handleCreateLibraryFolder,
    onRenameLibraryFolder: a.lib.handleRenameLibraryFolder,
    onDeleteLibraryFolder: a.lib.handleDeleteLibraryFolder,
    onToggleGameFolder: a.lib.handleToggleGameFolder,
    onUpdateGameTags: a.lib.handleUpdateGameTags,
    onStartMistakeDrill: a.opening.handleStartMistakeDrill,
    onDeleteMistakeCard: a.opening.handleDeleteMistakeCard,
    onSaveMetadata: a.onSaveMetadata,
    onLoadLibraryGame: a.lib.handleLoadLibraryGame,
    onPromoteRecentGame: a.lib.handlePromoteRecentGame,
    onToggleLibraryFavorite: a.lib.handleToggleLibraryFavorite,
    onDeleteLibraryGame: a.lib.handleDeleteLibraryGame,
    onTogglePositionSearchMode: a.onTogglePositionSearchMode,
    onLoadLibraryGameAtHit: a.lib.handleLoadLibraryGameAtHit,
    onSaveCurrentGame: a.lib.handleSaveCurrentGame,
    onRefreshLibrary: a.lib.refreshLibrary,
    onDownloadLibraryPgn: (id) => {
      const item = a.lib.libraryGames.find((g) => g.id === id);
      if (item) return a.lib.handleExportLibraryGame(item);
      const n = Number(id);
      if (Number.isFinite(n) && n > 0) {
        void gamesExportPgn([n]).then((text) => {
          if (text) downloadTextFile(`game-${n}.pgn`, text);
          else a.onStatus('无法导出该棋谱');
        });
      }
    },
    onExportLibraryGame: a.lib.handleExportLibraryGame,
    onChangeAppTheme: a.onChangeAppTheme,
    onChangeFontScale: a.onChangeFontScale,
    onChangeSoundEnabled: a.onChangeSoundEnabled,
    onChangeAutoDownloadUpdate: a.onChangeAutoDownloadUpdate,
    onChangeBoardTheme: a.onChangeBoardTheme,
    onChangeFontScheme: a.onChangeFontScheme,
    onChangeUseTraditionalChar: a.onChangeUseTraditionalChar,
    onChangeShowBoardCoordinates: a.onChangeShowBoardCoordinates,
    onChangeMultiPvCount: a.onChangeMultiPvCount,
    onChangeDepthCeiling: a.eng.setDepthCeiling,
    onChangeStartupAnalysisMode: a.eng.setStartupAnalysisMode,
    onImportEngineArchive: a.eng.handleImportEngineArchive,
    onImportSecondaryEngineArchive: a.eng.handleImportSecondaryEngineArchive,
    onUseBuiltinSecondaryEngine: a.eng.handleUseBuiltinSecondaryEngine,
    onRetryPrimaryEngine: a.eng.handleRetryPrimaryEngine,
    onOpenEngineGuidePage: a.eng.handleOpenEngineGuidePage,
    onPickLocalEngine: a.eng.handlePickLocalEngine,
    onUseBuiltinEngine: a.eng.handleUseBuiltinEngine,
    onResetEngineMissing: a.eng.handleResetEngineMissing,
    onToggleCompareMode: a.onToggleCompareMode,
    onChangeThreads: a.eng.setEngineThreads,
    onChangeHashMb: a.eng.setEngineHashMb,
    onPickSecondaryEngine: a.eng.handlePickSecondaryEngine,
    onRetrySecondaryEngine: a.eng.handleRetrySecondaryEngine,
    onOpenEngineHelp: () => a.onOpenModal('help', { helpTab: 'faq' }),
    onClearSecondaryEngine: a.eng.handleClearSecondaryEngine,
    onChangeEngineProtocol: a.eng.handleChangeEngineProtocol,
    onChangeSecondaryProtocol: a.eng.handleChangeSecondaryProtocol,
    onSavePrimaryProfile: a.eng.handleSavePrimaryProfile,
    onSaveSecondaryProfile: a.eng.handleSaveSecondaryProfile,
    onActivateProfile: a.eng.handleActivateProfile,
    onActivateSecondaryProfile: a.eng.handleActivateSecondaryProfile,
    onRemoveProfile: a.eng.handleRemoveProfile,
    onMountExternalBookFiles: a.opening.handleMountExternalBookFiles,
    onRemoveExternalBook: a.opening.handleRemoveExternalBook,
    onChangeCloudBookEnabled: a.onChangeCloudBookEnabled,
    onChangeCloudBookEndpoint: a.onChangeCloudBookEndpoint,
    canLinkObserve: Boolean(a.cloud.status?.signedIn),
    canLinkCamera: canUseCameraLink(a.cloud.status),
    canLinkAutoPlay: Boolean(
      a.cloud.status?.signedIn && a.cloud.status?.entitlements?.features?.linkAutoPlay === true,
    ),
    canUseAiCoach: canUseAiCoach(a.cloud.status),
    canUseLiveBroadcast: canUseLiveBroadcast(a.cloud.status),
    canUseProResearch: isProAccount(a.cloud.status),
    cloudStatus: a.cloud.status,
    onStartLink: a.link.startSession,
    onStopLink: a.link.stopSession,
    onResumeLink: a.link.resumeSession,
    onEnterMiniMode: a.onEnterLinkMiniMode,
    onChangeOrientationPref: a.link.setOrientationPref,
    onUpdateLinkConfig: a.link.updateConfig,
    onChangeLinkMode: a.link.changeMode,
    onSwitchLinkMode: a.link.switchMode,
    onAcceptAutoplayRisk: a.link.acceptAutoplayRisk,
    onConfirmAutoplaySession: a.link.confirmAutoplaySession,
    onTriggerHint: a.gameplay.handleTriggerHint,
    onStatus: a.onStatus,
    onToggleLiveAnalysis: a.onToggleLiveAnalysis,
    onStartGameReview: a.review.openGameReviewAndStart,
    onAnalyzeThisGame: a.onAnalyzeThisGame,
    cloud: a.cloud,
    cloudSignedIn: Boolean(a.cloud.status?.signedIn),
    onOpenAccount: (opts?: { importMode?: 'fen-pgn' | 'image'; requirePro?: boolean }) =>
      a.onOpenModal(
        'account',
        a.activeModal && a.activeModal !== 'account'
          ? {
              returnTo: a.activeModal,
              returnImportMode: opts?.importMode,
              requirePro: opts?.requirePro ?? Boolean(a.cloud.status?.signedIn),
            }
          : {
              returnTo: 'close',
              requirePro: opts?.requirePro ?? Boolean(a.cloud.status?.signedIn),
            },
      ),
    onUnreadCountChange: a.onUnreadInboxCountChange,
    showCloudNudge: a.cloud.shouldShowLibraryNudge,
    localLibraryGameCount: a.cloud.status?.localLibraryCount ?? a.lib.libraryGames.length,
    onOpenCloudAccountModal: () =>
      a.onOpenModal(
        'account',
        a.activeModal && a.activeModal !== 'account'
          ? {
              returnTo: a.activeModal,
              requirePro: Boolean(a.cloud.status?.signedIn),
            }
          : undefined,
      ),
    onDismissCloudNudge: a.cloud.dismissNudge,
    initialHelpTab: a.helpTab,
    appVersion: a.appUpdate.appVersion,
    websiteUrl: a.appUpdate.productLinks.websiteUrl,
    updateInfo: a.appUpdate.updateInfo,
    updateChecking: a.appUpdate.updateChecking,
    hasManualCheckResult: a.appUpdate.hasManualCheckResult,
    lastCheckedAt: a.appUpdate.lastCheckedAt,
    onCheckForUpdates: () => {
      void a.appUpdate.checkForUpdates({ manual: true });
    },
    onOpenWebsite: () => {
      void a.appUpdate.openWebsite();
    },
    onOneClickUpdate: () => {
      void a.appUpdate.oneClickUpdate();
    },
    updateDownloading: a.appUpdate.updateDownloading,
    updateDownloadProgress: a.appUpdate.updateDownloadProgress,
    updateReadyVersion: a.appUpdate.updateReadyVersion,
    updateInstalledOnDisk: a.appUpdate.updateInstalledOnDisk,
    onOpenDownloadPage: () => {
      void a.appUpdate.openDownloadPage();
    },
    onOpenSettingsFromHelp: () => a.onOpenModal('settings'),
  };
}
