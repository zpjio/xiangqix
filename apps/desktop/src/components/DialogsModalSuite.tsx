import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  BookmarkPlus,
  Check,
  CheckCircle2,
  Cloud,
  Copy,
  Download,
  Edit3,
  FileCode2,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Image as ImageIcon,
  Info,
  Link2,
  Play,
  RefreshCw,
  Search,
  Share2,
  Star,
  Tag,
  Target,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  ActiveModalId,
  AppTheme,
  BatchImportOutcome,
  BoardAnnotationSnapshot,
  BoardTheme,
  Camp,
  EngineInstallStatus,
  ExternalConnectState,
  ExternalOpeningBookDataset,
  FontScale,
  GameMetadata,
  LibraryBackupImportStrategy,
  LibraryFolder,
  LibraryGameItem,
  MaterialFilterId,
  MistakeCardItem,
  MoveRecord,
  MoveTreeState,
  ParsedImportSession,
  Piece,
  PieceCraftStyle,
  PositionSearchHit,
  WorkspaceMode,
} from '../types/xiangqi';
import {
  buildShareUrl,
  copyBattleReportPngToClipboard,
  downloadBattleReportPng,
  exportBattleReportPngDataUrl,
} from '../utils/shareExport';
import {
  INITIAL_FEN,
  downloadTextFile,
  formatGameToPgn,
  formatGameToWechatText,
  parseFenToPieces,
  sanitizeExportFilename,
} from '../utils/xiangqiRules';
import {
  countTreeVariations,
  formatMoveTreeToPgn,
  parsePgnTextToMoveTreeSession,
  serializeMoveTreeToCompact,
} from '../utils/moveTree';
import {
  computeGamePreviewStages,
  DEFAULT_SYSTEM_FOLDERS,
  formatMaterialSummaryLabel,
  MATERIAL_FILTERS,
  matchesMaterialFilter,
} from '../utils/libraryRepository';
import { DEFAULT_CLOUD_BOOK_ENDPOINT } from '../utils/openingSources';
import {
  downloadLibraryBackupJson,
  parseImportedGameFile,
} from '../utils/fileImportExport';
import {
  bytesToBase64,
  connectClassifyImage,
  connectListPlatforms,
  connectPickBoardImage,
  isTauriRuntime,
  type ConnectPlatformDto,
} from '../engineBridge';
import { checkAppUpdate, getAppVersion } from '../appBridge';
import { ConnectWizard } from './ConnectWizard';
import { MiniBoardPreview } from './MiniBoardPreview';
import { ThemeSelect } from './ThemeSelect';

interface DialogsModalSuiteProps {
  activeModal: ActiveModalId;
  /** When opening fen-pgn modal, which tab to show. */
  importTab?: 'fen-pgn' | 'image';
  /** When opening fen-pgn modal, import vs export page. */
  ioTab?: 'import' | 'export';
  appTheme: AppTheme;
  fontScale: FontScale;
  soundEnabled: boolean;
  boardTheme: BoardTheme;
  craftStyle: PieceCraftStyle;
  useTraditionalChar: boolean;
  showBoardCoordinates: boolean;
  multiPvCount: 1 | 2 | 3;
  engineDepth: 18 | 24 | 30;
  engineStatus: EngineInstallStatus;
  installProgress: number;
  connectState: ExternalConnectState;
  currentFen: string;
  currentPgn: string;
  exportBaseFen?: string;
  exportMoves?: MoveRecord[];
  exportMoveTree?: MoveTreeState;
  exportCurrentPieces?: Piece[];
  exportCurrentTurn?: Camp;
  exportCurrentPly?: number;
  exportFlipped?: boolean;
  exportAnnotations?: BoardAnnotationSnapshot;
  metadata: GameMetadata;
  libraryGames: LibraryGameItem[];
  libraryFolders?: LibraryFolder[];
  mistakeCards?: MistakeCardItem[];
  initialLibrarySearch?: string | null;
  positionSearchHits?: PositionSearchHit[];
  positionSearchActive?: boolean;
  onTogglePositionSearchMode?: (active: boolean) => void;
  onLoadLibraryGameAtHit?: (hit: PositionSearchHit, applyMirror: boolean) => void;
  onClose: () => void;
  onSwitchWorkspace: (ws: WorkspaceMode) => void;
  onOpenModal: (
    id: ActiveModalId,
    opts?: { importMode?: 'fen-pgn' | 'image'; ioTab?: 'import' | 'export' }
  ) => void;
  onToggleLectureSpoilerMask?: () => void;
  onMirrorStudyTree?: () => void;
  onApplyFen: (fen: string) => boolean;
  onApplyPgn: (text: string, fenFallback?: string) => Promise<boolean>;
  /** Apply a parsed .pgn/.xqf/.fen session (from the local file drop zone). */
  onApplyParsedImportSession?: (session: ParsedImportSession) => void;
  /** Restore a JSON library backup into SQLite + overrides. */
  onRestoreLibraryBackup?: (
    games: LibraryGameItem[],
    strategy: LibraryBackupImportStrategy
  ) => Promise<{ addedCount: number; updatedCount: number }>;
  onBatchImportLibraryFiles?: (
    files: File[],
    targetFolderId?: string | null
  ) => Promise<BatchImportOutcome>;
  onCreateLibraryFolder?: (name: string) => LibraryFolder | null;
  onRenameLibraryFolder?: (folderId: string, name: string) => void;
  onDeleteLibraryFolder?: (folderId: string) => void;
  onToggleGameFolder?: (gameId: string, folderId: string) => void;
  onUpdateGameTags?: (gameId: string, tags: string[]) => void;
  onStartMistakeDrill?: (cardIds?: string[]) => void;
  onDeleteMistakeCard?: (cardId: string) => void;
  onSaveMetadata: (meta: GameMetadata) => void;
  onLoadLibraryGame: (game: LibraryGameItem) => void;
  onToggleLibraryFavorite: (id: string) => void;
  onDeleteLibraryGame: (id: string) => void;
  onChangeAppTheme: (theme: AppTheme) => void;
  onChangeFontScale: (scale: FontScale) => void;
  onChangeSoundEnabled: (enabled: boolean) => void;
  onChangeBoardTheme: (theme: BoardTheme) => void;
  onChangeCraftStyle: (style: PieceCraftStyle) => void;
  onChangeUseTraditionalChar: (useTrad: boolean) => void;
  onChangeShowBoardCoordinates: (show: boolean) => void;
  onChangeMultiPvCount: (count: 1 | 2 | 3) => void;
  onChangeEngineDepth: (depth: 18 | 24 | 30) => void;
  onInstallEngine: () => void;
  onPickLocalEngine: () => void;
  onResetEngineMissing: () => void;
  engineLabel?: string;
  installProgressMessage?: string;
  onUpdateConnectState: (next: ExternalConnectState) => void;
  onTriggerHint: () => void;
  onStatus?: (msg: string) => void;
  /** Live MultiPV only — does not switch to 复盘报告. */
  onToggleLiveAnalysis?: () => void;
  isAnalyzing?: boolean;
  /** Whole-game 棋谱分析: study + review tab + run. */
  onStartGameReview?: () => void;
  /** Exit play → 棋谱分析. */
  onAnalyzeThisGame?: () => void;
  workspace?: WorkspaceMode;
  moves?: MoveRecord[];
  baseFen?: string;
  onSaveCurrentGame?: () => void;
  onDownloadLibraryPgn?: (id: string) => void;
  onExportLibraryGame?: (game: LibraryGameItem) => void;
  /** 当前局面是否可入库（有走子/已导入）。 */
  canSaveCurrentGame?: boolean;
  /** 当前对局是否已存在棋谱库记录（原地更新）。 */
  isExistingUserSave?: boolean;
  threads?: string;
  hashMb?: string;
  secondaryEnginePath?: string;
  /** 副引擎别名（friendlyEngineName 已压缩）。 */
  secondaryEngineName?: string;
  /** 主引擎完整名（id name / 文件名），tooltip 用。 */
  engineFullName?: string;
  compareMode?: boolean;
  onToggleCompareMode?: () => void;
  onChangeThreads?: (value: string) => void;
  onChangeHashMb?: (value: string) => void;
  onPickSecondaryEngine?: () => void;
  onClearSecondaryEngine?: () => void;
  externalBooks?: ExternalOpeningBookDataset[];
  onMountExternalBookFiles?: (files: File[]) => Promise<{ added: number; errors: string[] }>;
  onRemoveExternalBook?: (bookId: string) => void;
  cloudBookEnabled?: boolean;
  onChangeCloudBookEnabled?: (enabled: boolean) => void;
  cloudBookEndpoint?: string;
  onChangeCloudBookEndpoint?: (endpoint: string) => void;
  onPullConnectMove?: () => Promise<string>;
}

export const DialogsModalSuite: React.FC<DialogsModalSuiteProps> = React.memo(({
  activeModal,
  importTab = 'fen-pgn',
  ioTab = 'import',
  appTheme,
  fontScale,
  soundEnabled,
  boardTheme,
  craftStyle,
  useTraditionalChar,
  showBoardCoordinates,
  multiPvCount,
  engineDepth,
  engineStatus,
  installProgress,
  connectState,
  currentFen,
  currentPgn,
  exportBaseFen,
  exportMoves,
  exportMoveTree,
  exportCurrentPieces,
  exportCurrentTurn = 'red',
  exportCurrentPly,
  exportFlipped = false,
  exportAnnotations,
  metadata,
  libraryGames,
  libraryFolders = [],
  mistakeCards = [],
  initialLibrarySearch = null,
  positionSearchHits = [],
  positionSearchActive = false,
  onTogglePositionSearchMode,
  onLoadLibraryGameAtHit,
  onClose,
  onSwitchWorkspace,
  onOpenModal,
  onToggleLectureSpoilerMask,
  onMirrorStudyTree,
  onApplyFen,
  onApplyPgn,
  onApplyParsedImportSession,
  onRestoreLibraryBackup,
  onBatchImportLibraryFiles,
  onCreateLibraryFolder,
  onRenameLibraryFolder,
  onDeleteLibraryFolder,
  onToggleGameFolder,
  onUpdateGameTags,
  onStartMistakeDrill,
  onDeleteMistakeCard,
  onSaveMetadata,
  onLoadLibraryGame,
  onToggleLibraryFavorite,
  onDeleteLibraryGame,
  onChangeAppTheme,
  onChangeFontScale,
  onChangeSoundEnabled,
  onChangeBoardTheme,
  onChangeCraftStyle,
  onChangeUseTraditionalChar,
  onChangeShowBoardCoordinates,
  onChangeMultiPvCount,
  onChangeEngineDepth,
  onInstallEngine,
  onPickLocalEngine,
  onResetEngineMissing,
  engineLabel = '本地 UCI 引擎',
  installProgressMessage,
  onUpdateConnectState,
  onTriggerHint,
  onStatus,
  onToggleLiveAnalysis,
  isAnalyzing = false,
  onStartGameReview,
  onAnalyzeThisGame,
  workspace = 'study',
  moves = [],
  baseFen = currentFen,
  onSaveCurrentGame,
  onDownloadLibraryPgn,
  onExportLibraryGame,
  canSaveCurrentGame = false,
  isExistingUserSave = false,
  threads = '',
  hashMb = '',
  secondaryEnginePath = '',
  secondaryEngineName = '',
  engineFullName = '',
  compareMode = false,
  onToggleCompareMode,
  onChangeThreads,
  onChangeHashMb,
  onPickSecondaryEngine,
  onClearSecondaryEngine,
  externalBooks = [],
  onMountExternalBookFiles,
  onRemoveExternalBook,
  cloudBookEnabled = false,
  onChangeCloudBookEnabled,
  cloudBookEndpoint = DEFAULT_CLOUD_BOOK_ENDPOINT,
  onChangeCloudBookEndpoint,
  onPullConnectMove,
}) => {
  const [cmdQuery, setCmdQuery] = useState('');
  const [importMode, setImportMode] = useState<'fen-pgn' | 'image'>(importTab);
  const [ioPage, setIoPage] = useState<'import' | 'export'>(ioTab);
  const [fenInput, setFenInput] = useState('');
  const [pgnInput, setPgnInput] = useState('');
  const [pgnDirty, setPgnDirty] = useState(false);
  const [fenError, setFenError] = useState<string | null>(null);
  const [copiedFen, setCopiedFen] = useState(false);
  const [copiedShareUrl, setCopiedShareUrl] = useState(false);
  const [pngCopyStatus, setPngCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');

  // 图片识别状态（桌面真实模板匹配）
  const [imgTurn, setImgTurn] = useState<Camp>('red');
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [imgPath, setImgPath] = useState<string>('');
  const [imgBase64, setImgBase64] = useState<string | null>(null);
  const [imgBusy, setImgBusy] = useState(false);
  const [imgError, setImgError] = useState('');
  const [classifyNote, setClassifyNote] = useState('');
  const [ocrPlatforms, setOcrPlatforms] = useState<ConnectPlatformDto[]>([]);
  const [ocrPlatformId, setOcrPlatformId] = useState('tiantian_pc');
  const [appVersion, setAppVersion] = useState('1.0.0');

  // 棋谱库与元数据编辑状态
  const [metaDraft, setMetaDraft] = useState<GameMetadata>(metadata);
  const [libCategory, setLibCategory] = useState<string>('all');
  const [libResultFilter, setLibResultFilter] = useState<string>('all');
  const [libMaterialFilter, setLibMaterialFilter] = useState<MaterialFilterId>('all');
  const [libSortBy, setLibSortBy] = useState<string>('default');
  const [libSearch, setLibSearch] = useState('');
  const [libSaveToast, setLibSaveToast] = useState(false);
  const [exportFormat, setExportFormat] = useState<'pgn' | 'wechat'>('pgn');
  const [copiedExportText, setCopiedExportText] = useState(false);
  const [annotateExport, setAnnotateExport] = useState(false);
  const [exportIncludeVariations, setExportIncludeVariations] = useState<boolean>(true);
  const [pendingXqfSession, setPendingXqfSession] = useState<ParsedImportSession | null>(null);
  const [pendingBackupFromImport, setPendingBackupFromImport] = useState<{
    games: LibraryGameItem[];
    fileName: string;
  } | null>(null);
  const [pendingLibBackup, setPendingLibBackup] = useState<{
    games: LibraryGameItem[];
    fileName: string;
  } | null>(null);
  const [libBackupNotice, setLibBackupNotice] = useState<string | null>(null);
  const [isFileDragging, setIsFileDragging] = useState(false);
  const [selectedPreviewGameId, setSelectedPreviewGameId] = useState<string | null>(null);
  const [previewStage, setPreviewStage] = useState<'opening' | 'keyMoment' | 'final'>('keyMoment');
  const [mistakeFilter, setMistakeFilter] = useState<'all' | 'unmastered' | 'mastered'>('all');
  const [selectedMistakeId, setSelectedMistakeId] = useState<string | null>(null);
  const [showMistakeAnswerInPreview, setShowMistakeAnswerInPreview] = useState<boolean>(false);
  const [newFolderInputOpen, setNewFolderInputOpen] = useState<boolean>(false);
  const [newFolderName, setNewFolderName] = useState<string>('');
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renamingFolderName, setRenamingFolderName] = useState<string>('');
  const [newTagInput, setNewTagInput] = useState<string>('');
  const [isLibDragging, setIsLibDragging] = useState<boolean>(false);
  const [isBatchImporting, setIsBatchImporting] = useState<boolean>(false);
  const [extBookUploadNotice, setExtBookUploadNotice] = useState<string | null>(null);

  // 关于检查更新状态
  const [updateCheckStatus, setUpdateCheckStatus] = useState<
    'idle' | 'checking' | 'latest' | 'message'
  >('idle');
  const [updateCheckMessage, setUpdateCheckMessage] = useState('');

  const feedbackTimersRef = useRef<number[]>([]);
  useEffect(() => {
    return () => {
      feedbackTimersRef.current.forEach((id) => window.clearTimeout(id));
      feedbackTimersRef.current = [];
    };
  }, []);

  const scheduleFeedbackReset = useCallback((fn: () => void, delayMs: number) => {
    const id = window.setTimeout(() => {
      feedbackTimersRef.current = feedbackTimersRef.current.filter((t) => t !== id);
      fn();
    }, delayMs);
    feedbackTimersRef.current.push(id);
  }, []);

  useEffect(() => {
    setMetaDraft(metadata);
    if (activeModal === 'fen-pgn') {
      setImportMode(importTab);
      setIoPage(ioTab);
      setFenInput('');
      setPgnInput('');
      setPgnDirty(false);
      setFenError(null);
      setPendingXqfSession(null);
      setPendingBackupFromImport(null);
      setIsFileDragging(false);
      setCopiedFen(false);
      setCopiedExportText(false);
      setCopiedShareUrl(false);
      setPngCopyStatus('idle');
    }
    if (activeModal === 'library') {
      setPendingLibBackup(null);
      setLibBackupNotice(null);
      setIsLibDragging(false);
      setNewFolderInputOpen(false);
      setNewFolderName('');
      setRenamingFolderId(null);
      setNewTagInput('');
      setShowMistakeAnswerInPreview(false);
      if (initialLibrarySearch === 'category:endgame') {
        setLibSearch('');
        setLibCategory('endgame');
        setLibResultFilter('all');
        setLibMaterialFilter('all');
        setPreviewStage('opening');
      } else if (initialLibrarySearch === 'category:opening') {
        setLibSearch('');
        setLibCategory('opening');
        setLibResultFilter('all');
        setLibMaterialFilter('all');
        setPreviewStage('keyMoment');
      } else if (initialLibrarySearch === 'category:mistakes') {
        setLibSearch('');
        setLibCategory('mistakes');
        setLibResultFilter('all');
        setLibMaterialFilter('all');
      } else {
        setLibSearch(initialLibrarySearch || '');
        if (initialLibrarySearch) {
          setLibCategory('all');
          setLibResultFilter('all');
          setLibMaterialFilter('all');
        }
        setPreviewStage(positionSearchActive ? 'keyMoment' : 'final');
      }
    }
  }, [
    metadata,
    activeModal,
    importTab,
    ioTab,
    initialLibrarySearch,
    positionSearchActive,
  ]);

  useEffect(() => {
    if (activeModal === 'fen-pgn' || activeModal === 'settings') {
      void connectListPlatforms().then((list) => {
        setOcrPlatforms(list);
        if (list[0]) setOcrPlatformId((prev) => prev || list[0].id);
      });
    }
    if (activeModal === 'settings') {
      void getAppVersion().then(setAppVersion);
      setExtBookUploadNotice(null);
    }
  }, [activeModal]);

  const handleFileInImportModal = useCallback(async (file: File) => {
    setFenError(null);
    setPendingXqfSession(null);
    setPendingBackupFromImport(null);
    const outcome = await parseImportedGameFile(file);
    if (outcome.kind === 'error') {
      setFenError(outcome.error);
      return;
    }
    if (outcome.kind === 'library-backup') {
      setPendingBackupFromImport({ games: outcome.games, fileName: outcome.fileName });
      return;
    }
    if (outcome.session.format === 'xqf') {
      setPendingXqfSession(outcome.session);
      return;
    }
    if (outcome.session.format === 'fen' && outcome.rawText) {
      setFenInput(outcome.rawText);
      setPgnInput('');
      setPgnDirty(false);
      return;
    }
    if (outcome.rawText) {
      setPgnInput(outcome.rawText);
      setPgnDirty(true);
      const fenMatch = outcome.rawText.match(/\[FEN\s+"([^"]+)"\]/i);
      setFenInput(fenMatch?.[1] || '');
    }
  }, []);

  const parsedPgnPreview = useMemo(() => {
    if (
      activeModal !== 'fen-pgn' ||
      ioPage !== 'import' ||
      importMode !== 'fen-pgn' ||
      !pgnDirty
    ) {
      return null;
    }
    return parsePgnTextToMoveTreeSession(pgnInput, fenInput.trim() || undefined);
  }, [activeModal, ioPage, importMode, pgnDirty, pgnInput, fenInput]);

  // 分享与导出派生数据（须位于 if (!activeModal) return null 之前的 Hook 区）
  const activeExportMoves = exportMoves ?? moves;
  const effectiveExportBaseFen = exportBaseFen || baseFen || currentFen || INITIAL_FEN;
  const effectiveExportPly = exportCurrentPly ?? activeExportMoves.length;
  const effectiveAnnotations = useMemo<BoardAnnotationSnapshot>(
    () => exportAnnotations || { arrows: [], circles: [] },
    [exportAnnotations]
  );

  const exportTreeVariationCount = useMemo(
    () => (exportMoveTree ? countTreeVariations(exportMoveTree) : 0),
    [exportMoveTree]
  );

  const exportPreviewText = useMemo(() => {
    if (activeModal !== 'fen-pgn') return '';
    if (exportFormat === 'wechat') {
      return formatGameToWechatText(
        metadata,
        activeExportMoves,
        effectiveExportBaseFen,
        annotateExport
      );
    }
    if (exportMoveTree) {
      return formatMoveTreeToPgn(
        metadata,
        exportMoveTree,
        effectiveExportBaseFen,
        annotateExport,
        exportIncludeVariations
      );
    }
    return formatGameToPgn(
      metadata,
      activeExportMoves,
      effectiveExportBaseFen,
      annotateExport
    );
  }, [
    activeModal,
    exportFormat,
    metadata,
    activeExportMoves,
    exportMoveTree,
    effectiveExportBaseFen,
    annotateExport,
    exportIncludeVariations,
  ]);

  const shareDirectUrl = useMemo(() => {
    if (activeModal !== 'fen-pgn' || ioPage !== 'export') return '';
    return buildShareUrl({
      baseFen: effectiveExportBaseFen,
      moves: activeExportMoves,
      moveTree: exportMoveTree ? serializeMoveTreeToCompact(exportMoveTree) : undefined,
      currentPly: effectiveExportPly,
      flipped: exportFlipped,
      metadata,
    });
  }, [
    activeModal,
    ioPage,
    effectiveExportBaseFen,
    activeExportMoves,
    exportMoveTree,
    effectiveExportPly,
    exportFlipped,
    metadata,
  ]);

  const battlePosterOptions = useMemo(() => {
    if (activeModal !== 'fen-pgn' || ioPage !== 'export' || !exportCurrentPieces) {
      return null;
    }
    const lastMoveAtPly =
      effectiveExportPly > 0 ? activeExportMoves[effectiveExportPly - 1] || null : null;
    return {
      pieces: exportCurrentPieces,
      turn: exportCurrentTurn,
      lastMove: lastMoveAtPly,
      currentPly: effectiveExportPly,
      totalPlies: activeExportMoves.length,
      metadata,
      boardTheme,
      appTheme,
      craftStyle,
      useTraditionalChar,
      showCoordinates: showBoardCoordinates,
      flipped: exportFlipped,
      annotations: effectiveAnnotations,
    };
  }, [
    activeModal,
    ioPage,
    exportCurrentPieces,
    exportCurrentTurn,
    effectiveExportPly,
    activeExportMoves,
    metadata,
    boardTheme,
    appTheme,
    craftStyle,
    useTraditionalChar,
    showBoardCoordinates,
    exportFlipped,
    effectiveAnnotations,
  ]);

  const battlePosterPreviewUrl = useMemo(() => {
    if (!battlePosterOptions) return '';
    return exportBattleReportPngDataUrl(battlePosterOptions);
  }, [battlePosterOptions]);

  const filteredCommands = useMemo(() => {
    if (activeModal !== 'command-palette') return [];
    const commands: { id: string; label: string; shortcut?: string; action: () => void }[] = [
      {
        id: 'cmd-study',
        label: '切换至「拆棋复盘」',
        shortcut: '1',
        action: () => {
          onSwitchWorkspace('study');
          onClose();
        },
      },
      {
        id: 'cmd-play',
        label: '开启「实战对弈」（人机 / 双人 · 让子与棋钟）',
        shortcut: '2',
        action: () => {
          onSwitchWorkspace('play');
          onClose();
        },
      },
      {
        id: 'cmd-setup',
        label: '打开「局面编辑」摆设自定义局面',
        shortcut: '3',
        action: () => {
          onSwitchWorkspace('setup');
          onClose();
        },
      },
      {
        id: 'cmd-endgame-library',
        label: '打开「棋谱库 · 残局排局专区」（七星聚会 / 野马操田等 12 局）',
        shortcut: 'K',
        action: () => {
          setLibCategory('endgame');
          setLibSearch('');
          setLibResultFilter('all');
          setLibMaterialFilter('all');
          onOpenModal('library');
        },
      },
      {
        id: 'cmd-mistakes-library',
        label: '打开「错题局面库」（盲测抽考与复习）',
        shortcut: 'W',
        action: () => {
          setLibCategory('mistakes');
          setLibSearch('');
          setLibResultFilter('all');
          setLibMaterialFilter('all');
          onOpenModal('library');
        },
      },
      {
        id: 'cmd-lecture-mask',
        label: '切换「讲棋防剧透遮罩」（隐去后续着法、引擎分值与棋盘画线）',
        shortcut: 'G',
        action: () => {
          onToggleLectureSpoilerMask?.();
          onClose();
        },
      },
      {
        id: 'cmd-live-analysis',
        label: isAnalyzing ? '停止分析（当前局面实时 MultiPV）' : '开始分析（当前局面实时 MultiPV）',
        action: () => {
          onToggleLiveAnalysis?.();
          onClose();
        },
      },
      {
        id: 'cmd-game-review',
        label: '棋谱分析（整局批处理 → 复盘报告）',
        action: () => {
          onStartGameReview?.();
          onClose();
        },
      },
      {
        id: 'cmd-analyze-this-game',
        label: '分析本局（退出对弈后棋谱分析）',
        action: () => {
          if (workspace === 'play') {
            onAnalyzeThisGame?.();
          } else {
            onStartGameReview?.();
          }
          onClose();
        },
      },
      {
        id: 'cmd-game-info',
        label: '编辑对局信息（红黑棋手 / 赛事 / 开局）',
        shortcut: 'M',
        action: () => {
          onOpenModal('game-info');
        },
      },
      {
        id: 'cmd-export',
        label: '分享战报与导出（高清战报图 .png / 分享直链 / .pgn / .fen）',
        shortcut: 'E',
        action: () => {
          onOpenModal('fen-pgn', { ioTab: 'export' });
        },
      },
      {
        id: 'cmd-import-fen',
        label: '导入 FEN / PGN 棋谱至「拆棋复盘」',
        shortcut: 'F',
        action: () => {
          onOpenModal('fen-pgn', { importMode: 'fen-pgn', ioTab: 'import' });
        },
      },
      {
        id: 'cmd-image-board',
        label: '从图片识别导入至「拆棋复盘」（截图识谱）',
        shortcut: 'I',
        action: () => {
          onOpenModal('fen-pgn', { importMode: 'image', ioTab: 'import' });
        },
      },
      {
        id: 'cmd-connect',
        label: '连线外部平台同步观棋分析（天天/JJ象棋）',
        shortcut: 'L',
        action: () => {
          onOpenModal('connect');
        },
      },
      ...(onToggleCompareMode
        ? [
            {
              id: 'cmd-compare',
              label: compareMode
                ? '关闭「双擎并行对比」恢复单引擎视图'
                : '开启「双擎并行对比」（主引擎 vs 自备外部引擎交叉印证）',
              shortcut: 'C',
              action: () => {
                onToggleCompareMode();
                onSwitchWorkspace('study');
                onClose();
              },
            },
          ]
        : []),
      {
        id: 'cmd-hint',
        label: '请求引擎「支招」',
        shortcut: 'H',
        action: () => {
          onTriggerHint();
          onClose();
        },
      },
      {
        id: 'cmd-mirror-tree',
        label: '左右镜像整谱（拆棋复盘：起始局面、分支记谱与画线对称翻转）',
        shortcut: 'X',
        action: () => {
          onSwitchWorkspace('study');
          onMirrorStudyTree?.();
          onClose();
        },
      },
      {
        id: 'cmd-theme',
        label: '循环切换护眼主题（深色夜案 → 清朗浅色 → 温润护眼）',
        shortcut: 'T',
        action: () => {
          onChangeAppTheme(
            appTheme === 'dark' ? 'light' : appTheme === 'light' ? 'eyecare' : 'dark'
          );
          onClose();
        },
      },
      {
        id: 'cmd-theme-eyecare',
        label: '直达「温润护眼」低蓝光纸质模式',
        shortcut: 'Y',
        action: () => {
          onChangeAppTheme('eyecare');
          onClose();
        },
      },
      {
        id: 'cmd-board-coords',
        label: showBoardCoordinates
          ? '隐藏棋盘路数坐标 (九~一 / 1~9)'
          : '显示棋盘路数坐标 (九~一 / 1~9)',
        shortcut: 'N',
        action: () => {
          onChangeShowBoardCoordinates(!showBoardCoordinates);
          onClose();
        },
      },
    ];
    const q = cmdQuery.trim().toLowerCase();
    return q ? commands.filter((c) => c.label.toLowerCase().includes(q)) : commands;
  }, [
    activeModal,
    cmdQuery,
    appTheme,
    showBoardCoordinates,
    compareMode,
    isAnalyzing,
    workspace,
    onSwitchWorkspace,
    onClose,
    onOpenModal,
    onToggleLectureSpoilerMask,
    onToggleLiveAnalysis,
    onStartGameReview,
    onAnalyzeThisGame,
    onToggleCompareMode,
    onTriggerHint,
    onMirrorStudyTree,
    onChangeAppTheme,
    onChangeShowBoardCoordinates,
  ]);

  const libraryStats = useMemo(() => {
    const customCounts: Record<string, number> = {};
    for (const f of libraryFolders) {
      customCounts[f.id] = 0;
    }
    if (activeModal !== 'library') {
      return {
        total: libraryGames.length,
        fav: 0,
        master: 0,
        ancient: 0,
        endgame: 0,
        opening: 0,
        user: 0,
        mistakesTotal: mistakeCards.length,
        mistakesUnmastered: mistakeCards.filter((c) => !c.mastered).length,
        customCounts,
      };
    }
    let fav = 0;
    let master = 0;
    let ancient = 0;
    let endgame = 0;
    let opening = 0;
    let user = 0;
    for (const g of libraryGames) {
      if (g.isFavorite) fav++;
      if (g.category === 'master') master++;
      else if (g.category === 'ancient') ancient++;
      else if (g.category === 'endgame') endgame++;
      else if (g.category === 'opening') opening++;
      else if (g.category === 'user' || g.category === 'recent') user++;
      if (Array.isArray(g.folderIds)) {
        for (const fid of g.folderIds) {
          if (fid in customCounts) {
            customCounts[fid]++;
          }
        }
      }
    }
    return {
      total: libraryGames.length,
      fav,
      master,
      ancient,
      endgame,
      opening,
      user,
      mistakesTotal: mistakeCards.length,
      mistakesUnmastered: mistakeCards.filter((c) => !c.mastered).length,
      customCounts,
    };
  }, [activeModal, libraryGames, libraryFolders, mistakeCards]);

  const matchesLibraryFolderFilter = useCallback(
    (g: LibraryGameItem, folderId: string): boolean => {
      if (folderId === 'all' || folderId === 'mistakes') return true;
      if (folderId === 'favorite') return Boolean(g.isFavorite);
      if (folderId === 'user') return g.category === 'user' || g.category === 'recent';
      if (
        folderId === 'master' ||
        folderId === 'ancient' ||
        folderId === 'endgame' ||
        folderId === 'opening'
      ) {
        return g.category === folderId;
      }
      return Array.isArray(g.folderIds) && g.folderIds.includes(folderId);
    },
    []
  );

  const filteredLibrary = useMemo(() => {
    if (activeModal !== 'library' || libCategory === 'mistakes') return [];
    const q = libSearch.trim().toLowerCase();
    const list = libraryGames.filter((g) => {
      if (!matchesLibraryFolderFilter(g, libCategory)) return false;
      if (libResultFilter !== 'all' && g.result !== libResultFilter) return false;
      if (!matchesMaterialFilter(g, libMaterialFilter)) return false;
      if (q) {
        return (
          g.redPlayer.toLowerCase().includes(q) ||
          g.blackPlayer.toLowerCase().includes(q) ||
          g.event.toLowerCase().includes(q) ||
          g.opening.toLowerCase().includes(q) ||
          (g.description ? g.description.toLowerCase().includes(q) : false) ||
          (Array.isArray(g.tags) ? g.tags.some((t) => t.toLowerCase().includes(q)) : false)
        );
      }
      return true;
    });

    if (libSortBy === 'date-desc') {
      return [...list].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    }
    if (libSortBy === 'plies-desc') {
      return [...list].sort((a, b) => b.pliesCount - a.pliesCount);
    }
    if (libSortBy === 'accuracy-desc') {
      return [...list].sort(
        (a, b) =>
          (b.accuracyRed + b.accuracyBlack) / 2 - (a.accuracyRed + a.accuracyBlack) / 2
      );
    }
    return list;
  }, [
    activeModal,
    libraryGames,
    libCategory,
    libResultFilter,
    libMaterialFilter,
    libSearch,
    libSortBy,
    matchesLibraryFolderFilter,
  ]);

  const filteredPositionHits = useMemo(() => {
    if (activeModal !== 'library' || !positionSearchActive || libCategory === 'mistakes') {
      return [];
    }
    const q = libSearch.trim().toLowerCase();
    return positionSearchHits.filter((hit) => {
      const g = hit.game;
      if (!matchesLibraryFolderFilter(g, libCategory)) return false;
      if (libResultFilter !== 'all' && g.result !== libResultFilter) return false;
      if (!matchesMaterialFilter(g, libMaterialFilter)) return false;
      if (q) {
        return (
          g.redPlayer.toLowerCase().includes(q) ||
          g.blackPlayer.toLowerCase().includes(q) ||
          g.event.toLowerCase().includes(q) ||
          g.opening.toLowerCase().includes(q) ||
          hit.contextSnippet.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [
    activeModal,
    positionSearchActive,
    positionSearchHits,
    libCategory,
    libResultFilter,
    libMaterialFilter,
    libSearch,
    matchesLibraryFolderFilter,
  ]);

  const filteredMistakeCards = useMemo(() => {
    if (activeModal !== 'library' || libCategory !== 'mistakes') return [];
    const q = libSearch.trim().toLowerCase();
    return mistakeCards.filter((card) => {
      if (mistakeFilter === 'unmastered' && card.mastered) return false;
      if (mistakeFilter === 'mastered' && !card.mastered) return false;
      if (q) {
        return (
          card.openingTag.toLowerCase().includes(q) ||
          card.sourceLabel.toLowerCase().includes(q) ||
          card.wrongMove.notation.toLowerCase().includes(q) ||
          card.bestMove.notation.toLowerCase().includes(q) ||
          (card.comment ? card.comment.toLowerCase().includes(q) : false)
        );
      }
      return true;
    });
  }, [activeModal, libCategory, mistakeCards, mistakeFilter, libSearch]);

  const activePreviewHit = useMemo(() => {
    if (!positionSearchActive || libCategory === 'mistakes') return null;
    return (
      filteredPositionHits.find((h) => h.game.id === selectedPreviewGameId) ||
      filteredPositionHits[0] ||
      null
    );
  }, [positionSearchActive, libCategory, filteredPositionHits, selectedPreviewGameId]);

  const activePreviewGame = useMemo(() => {
    if (libCategory === 'mistakes') return null;
    if (positionSearchActive) return activePreviewHit?.game || null;
    return (
      filteredLibrary.find((g) => g.id === selectedPreviewGameId) ||
      filteredLibrary[0] ||
      null
    );
  }, [
    libCategory,
    positionSearchActive,
    activePreviewHit,
    filteredLibrary,
    selectedPreviewGameId,
  ]);

  const activePreviewStages = useMemo(() => {
    if (activeModal !== 'library' || !activePreviewGame) return null;
    return computeGamePreviewStages(
      activePreviewGame,
      activePreviewHit ? activePreviewHit.matchedPly : undefined
    );
  }, [activeModal, activePreviewGame, activePreviewHit]);

  useEffect(() => {
    if (
      activeModal === 'library' &&
      !positionSearchActive &&
      activePreviewGame?.category === 'endgame'
    ) {
      setPreviewStage('opening');
    }
  }, [activeModal, positionSearchActive, activePreviewGame?.id, activePreviewGame?.category]);

  const activePreviewMistake = useMemo(() => {
    if (activeModal !== 'library' || libCategory !== 'mistakes') return null;
    return (
      filteredMistakeCards.find((c) => c.id === selectedMistakeId) ||
      filteredMistakeCards[0] ||
      null
    );
  }, [activeModal, libCategory, filteredMistakeCards, selectedMistakeId]);

  const activePreviewMistakePieces = useMemo(() => {
    if (!activePreviewMistake) return null;
    return parseFenToPieces(activePreviewMistake.fen);
  }, [activePreviewMistake]);

  const filteredOutcomeCounts = useMemo(() => {
    let red = 0;
    let black = 0;
    let draw = 0;
    const sourceGames = positionSearchActive
      ? filteredPositionHits.map((h) => h.game)
      : filteredLibrary;
    for (const g of sourceGames) {
      if (g.result === '红胜') red++;
      else if (g.result === '黑胜') black++;
      else if (g.result === '和棋') draw++;
    }
    return { red, black, draw };
  }, [positionSearchActive, filteredPositionHits, filteredLibrary]);

  const runBatchImportInLibrary = useCallback(
    async (fileList: FileList | File[]) => {
      if (!onBatchImportLibraryFiles) return;
      const files = Array.from(fileList);
      if (files.length === 0) return;
      setIsBatchImporting(true);
      try {
        const res = await onBatchImportLibraryFiles(
          files,
          libCategory.startsWith('folder-') ? libCategory : null
        );
        const parts: string[] = [`已新增 ${res.addedCount} 局`];
        if (res.skippedDuplicateCount > 0) {
          parts.push(`跳过重复 ${res.skippedDuplicateCount} 局`);
        }
        if (res.failedFiles.length > 0) {
          parts.push(`解析失败 ${res.failedFiles.length} 个`);
        }
        setLibBackupNotice(parts.join(' · '));
        if (res.addedGames.length > 0) {
          setSelectedPreviewGameId(res.addedGames[0].id);
          if (libCategory === 'mistakes') {
            setLibCategory('user');
          }
        }
      } finally {
        setIsBatchImporting(false);
      }
    },
    [onBatchImportLibraryFiles, libCategory]
  );

  if (!activeModal) return null;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 transition-colors duration-150"
      style={{
        backgroundColor:
          activeModal === 'settings'
            ? 'var(--xq-bg-settings-backdrop)'
            : 'var(--xq-bg-backdrop)',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`w-full ${
          activeModal === 'library'
            ? 'max-w-5xl'
            : activeModal === 'settings' || activeModal === 'fen-pgn'
            ? 'max-w-3xl'
            : 'max-w-2xl'
        } max-h-[90vh] overflow-y-auto rounded-xl border xq-elevated shadow-2xl animate-in fade-in zoom-in-95 duration-150`}
      >
        {/* ==================== 1. 命令面板 (⌘K) ==================== */}
        {activeModal === 'command-palette' && (
          <div className="p-4 space-y-3">
            <div className="flex items-center justify-between border-b xq-border pb-2.5">
              <div className="flex items-center gap-2 flex-1">
                <Search className="w-4 h-4 xq-text-muted" />
                <input
                  type="text"
                  value={cmdQuery}
                  onChange={(e) => setCmdQuery(e.target.value)}
                  placeholder="输入指令搜索（如：双擎对比、讲棋遮罩、左右镜像、图片识别、支招…）"
                  autoFocus
                  className="w-full bg-transparent text-sm focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-1 rounded hover:bg-[var(--xq-bg-hover)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1 max-h-72 overflow-y-auto xq-scrollbar">
              {filteredCommands.map((cmd, idx) => (
                <button
                  key={cmd.id}
                  type="button"
                  onClick={cmd.action}
                  className={`w-full px-3 py-2 rounded-lg text-left text-[0.8125rem] flex items-center justify-between transition-colors cursor-pointer ${
                    idx === 0
                      ? 'bg-[var(--xq-bg-active)] font-medium'
                      : 'hover:bg-[var(--xq-bg-hover)]'
                  }`}
                >
                  <span>{cmd.label}</span>
                  {cmd.shortcut && (
                    <kbd className="px-1.5 py-0.5 rounded bg-[var(--xq-bg-canvas)] border xq-border font-mono-tabular text-xs xq-text-muted">
                      {cmd.shortcut}
                    </kbd>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* ==================== 2. 棋谱档案库（三栏桌面档案台：专题树 × 对局/错题清单 × 静态棋盘预览） ==================== */}
        {activeModal === 'library' && (
          <div className="p-5 space-y-3">
            {/* 顶部工具栏 */}
            <div className="flex items-center justify-between border-b xq-border pb-3 gap-3 flex-wrap">
              <div className="flex items-baseline gap-2.5 min-w-0">
                <h3 className="text-base font-semibold whitespace-nowrap">棋谱档案库</h3>
                <span className="text-xs font-mono-tabular xq-text-muted whitespace-nowrap">
                  {libraryStats.total} 局 · 错题 {libraryStats.mistakesTotal}
                </span>
              </div>

              <div className="flex items-center flex-wrap gap-2 shrink-0">
                {onBatchImportLibraryFiles && (
                  <label
                    title="多选或拖入 .pgn / .xqf / .fen 文件批量入库并自动指纹去重"
                    className="px-2.5 py-1 rounded-md xq-btn-secondary text-[0.8125rem] flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <Upload className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                    <span>{isBatchImporting ? '解析中…' : '批量导入'}</span>
                    <input
                      type="file"
                      multiple
                      accept=".pgn,.xqf,.fen,.txt,.json"
                      className="hidden"
                      onChange={async (e) => {
                        const files = e.target.files ? Array.from(e.target.files) : [];
                        e.target.value = '';
                        if (files.length > 0) {
                          await runBatchImportInLibrary(files);
                        }
                      }}
                    />
                  </label>
                )}

                <button
                  type="button"
                  onClick={() => {
                    downloadLibraryBackupJson(libraryGames);
                    setLibBackupNotice(`已导出全库备份 (${libraryGames.length} 局)`);
                    scheduleFeedbackReset(() => setLibBackupNotice(null), 2400);
                  }}
                  title="导出全量棋谱库 JSON 备份文件，防止换机或重装后丢失自存棋谱"
                  className="px-2.5 py-1 rounded-md xq-btn-secondary text-[0.8125rem] flex items-center gap-1 cursor-pointer whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5 opacity-85" />
                  <span>导出备份</span>
                </button>

                {onRestoreLibraryBackup && (
                  <label
                    title="从象棋X JSON 备份文件恢复棋谱库"
                    className="px-2.5 py-1 rounded-md xq-btn-secondary text-[0.8125rem] flex items-center gap-1 cursor-pointer whitespace-nowrap"
                  >
                    <FolderOpen className="w-3.5 h-3.5 opacity-85" />
                    <span>恢复备份</span>
                    <input
                      type="file"
                      accept=".json,application/json"
                      className="hidden"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (!file) return;
                        const outcome = await parseImportedGameFile(file);
                        if (outcome.kind === 'library-backup') {
                          setPendingLibBackup({
                            games: outcome.games,
                            fileName: outcome.fileName,
                          });
                          setLibBackupNotice(null);
                        } else if (outcome.kind === 'error') {
                          setLibBackupNotice(outcome.error);
                        } else {
                          setLibBackupNotice('请选择象棋X导出的 .json 棋谱库备份文件');
                        }
                      }}
                    />
                  </label>
                )}

                {onSaveCurrentGame && (
                  <button
                    type="button"
                    disabled={!canSaveCurrentGame}
                    onClick={() => {
                      onSaveCurrentGame();
                      setLibSaveToast(true);
                      scheduleFeedbackReset(() => setLibSaveToast(false), 1800);
                    }}
                    title={
                      !canSaveCurrentGame
                        ? '走子或导入局面后即可存入棋谱库'
                        : isExistingUserSave
                        ? '原地更新棋谱库中的当前对局'
                        : '将当前对局保存至「自存对局」'
                    }
                    className={`px-3 py-1 rounded-md text-[0.8125rem] flex items-center gap-1.5 whitespace-nowrap ${
                      canSaveCurrentGame
                        ? 'xq-btn-primary cursor-pointer'
                        : 'xq-btn-secondary opacity-45 cursor-not-allowed'
                    }`}
                  >
                    {libSaveToast ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <BookmarkPlus className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {libSaveToast
                        ? '已保存'
                        : isExistingUserSave
                        ? '更新存局'
                        : '保存当前对局'}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="关闭棋谱库"
                  className="p-1 rounded hover:bg-[var(--xq-bg-hover)] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {pendingLibBackup && onRestoreLibraryBackup && (
              <div className="p-2.5 rounded-lg border border-[var(--xq-accent-gold)]/50 bg-[var(--xq-accent-gold)]/10 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-medium xq-text-primary">
                  已读取备份「{pendingLibBackup.fileName}」，包含 {pendingLibBackup.games.length} 局棋谱：
                </span>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      void (async () => {
                        const res = await onRestoreLibraryBackup(
                          pendingLibBackup.games,
                          'merge'
                        );
                        setPendingLibBackup(null);
                        setLibBackupNotice(
                          `已合并备份：新增 ${res.addedCount} 局，更新 ${res.updatedCount} 局`
                        );
                      })();
                    }}
                    className="px-2.5 py-1 rounded xq-btn-primary cursor-pointer whitespace-nowrap"
                  >
                    合并去重导入
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      void (async () => {
                        const res = await onRestoreLibraryBackup(
                          pendingLibBackup.games,
                          'replace'
                        );
                        setPendingLibBackup(null);
                        setLibBackupNotice(`已替换本地棋谱库，共载入 ${res.addedCount} 局`);
                      })();
                    }}
                    className="px-2.5 py-1 rounded xq-btn-danger cursor-pointer whitespace-nowrap"
                  >
                    覆盖当前库
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingLibBackup(null)}
                    className="px-2 py-1 rounded xq-btn-secondary cursor-pointer whitespace-nowrap"
                  >
                    取消
                  </button>
                </div>
              </div>
            )}

            {libBackupNotice && (
              <div className="px-3 py-1.5 rounded-md border border-[var(--xq-accent-jade)]/45 bg-[var(--xq-accent-jade)]/10 text-xs text-[var(--xq-accent-jade)] flex items-center justify-between gap-2">
                <span>{libBackupNotice}</span>
                <button
                  type="button"
                  onClick={() => setLibBackupNotice(null)}
                  className="hover:opacity-75 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* 三栏工作台主体 */}
            <div className="grid grid-cols-12 gap-3.5 items-stretch">
              {/* 左栏：系统专题与个人自定义目录树 */}
              <aside className="col-span-12 md:col-span-3 border xq-border rounded-lg bg-[var(--xq-bg-canvas)] p-2.5 flex flex-col justify-between gap-3 md:max-h-[62vh] overflow-y-auto no-scrollbar">
                <div className="space-y-2.5">
                  <div className="space-y-0.5">
                    <div className="px-2 py-1 text-xs font-semibold xq-text-muted">系统分类</div>
                    {DEFAULT_SYSTEM_FOLDERS.map((sysFolder) => {
                      const count =
                        sysFolder.id === 'all'
                          ? libraryStats.total
                          : sysFolder.id === 'favorite'
                          ? libraryStats.fav
                          : sysFolder.id === 'mistakes'
                          ? libraryStats.mistakesTotal
                          : sysFolder.id === 'master'
                          ? libraryStats.master
                          : sysFolder.id === 'ancient'
                          ? libraryStats.ancient
                          : sysFolder.id === 'endgame'
                          ? libraryStats.endgame
                          : sysFolder.id === 'opening'
                          ? libraryStats.opening
                          : libraryStats.user;
                      const active = libCategory === sysFolder.id;
                      return (
                        <button
                          key={sysFolder.id}
                          type="button"
                          onClick={() => {
                            setLibCategory(sysFolder.id);
                            if (sysFolder.id === 'endgame') {
                              setPreviewStage('opening');
                            }
                          }}
                          className={`w-full px-2.5 py-1.5 rounded-md text-left text-[0.8125rem] flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                            active
                              ? 'bg-[var(--xq-bg-active)] text-[var(--xq-accent-gold)] font-semibold'
                              : 'xq-text-secondary hover:bg-[var(--xq-bg-hover)] hover:text-[var(--xq-text-primary)]'
                          }`}
                        >
                          <span className="truncate flex items-center gap-1.5">
                            {sysFolder.id === 'favorite' ? (
                              <Star className="w-3.5 h-3.5 shrink-0 text-[var(--xq-accent-gold)]" />
                            ) : sysFolder.id === 'mistakes' ? (
                              <Target className="w-3.5 h-3.5 shrink-0 text-[var(--xq-accent-crimson)]" />
                            ) : (
                              <Folder className="w-3.5 h-3.5 shrink-0 opacity-75" />
                            )}
                            <span className="truncate">{sysFolder.name}</span>
                          </span>
                          <span className="font-mono-tabular text-xs xq-text-muted shrink-0">
                            {sysFolder.id === 'mistakes' && libraryStats.mistakesUnmastered > 0
                              ? `${libraryStats.mistakesUnmastered}/${count}`
                              : count}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* 自定义专题文件夹 */}
                  <div className="pt-2 border-t xq-border space-y-1">
                    <div className="px-2 py-0.5 flex items-center justify-between gap-1">
                      <span className="text-xs font-semibold xq-text-muted">自定义专题</span>
                      {onCreateLibraryFolder && (
                        <button
                          type="button"
                          onClick={() => {
                            setNewFolderInputOpen((v) => !v);
                            setNewFolderName('');
                          }}
                          className="text-xs text-[var(--xq-accent-gold)] hover:underline flex items-center gap-0.5 cursor-pointer whitespace-nowrap"
                        >
                          <FolderPlus className="w-3 h-3" />
                          <span>新建</span>
                        </button>
                      )}
                    </div>

                    {newFolderInputOpen && onCreateLibraryFolder && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          const trimmed = newFolderName.trim();
                          if (!trimmed) return;
                          const created = onCreateLibraryFolder(trimmed);
                          setNewFolderInputOpen(false);
                          setNewFolderName('');
                          if (created) {
                            setLibCategory(created.id);
                          }
                        }}
                        className="px-1 py-1 flex items-center gap-1"
                      >
                        <input
                          type="text"
                          value={newFolderName}
                          onChange={(e) => setNewFolderName(e.target.value)}
                          placeholder="专题名称…"
                          autoFocus
                          maxLength={20}
                          className="flex-1 min-w-0 px-2 py-1 rounded border xq-border bg-[var(--xq-bg-surface)] text-xs focus:outline-none"
                        />
                        <button
                          type="submit"
                          className="px-2 py-1 rounded xq-btn-primary text-xs cursor-pointer shrink-0 whitespace-nowrap"
                        >
                          建
                        </button>
                      </form>
                    )}

                    {libraryFolders.length === 0 && !newFolderInputOpen ? (
                      <p className="px-2 py-1.5 text-xs xq-text-muted leading-relaxed">
                        暂无自定义专题，点击右上「新建」整理飞刀与研习谱。
                      </p>
                    ) : (
                      libraryFolders.map((folder) => {
                        const active = libCategory === folder.id;
                        const isRenaming = renamingFolderId === folder.id;
                        const count = libraryStats.customCounts[folder.id] || 0;
                        if (isRenaming && onRenameLibraryFolder) {
                          return (
                            <form
                              key={folder.id}
                              onSubmit={(e) => {
                                e.preventDefault();
                                if (renamingFolderName.trim()) {
                                  onRenameLibraryFolder(folder.id, renamingFolderName.trim());
                                }
                                setRenamingFolderId(null);
                              }}
                              className="px-1 py-1 flex items-center gap-1"
                            >
                              <input
                                type="text"
                                value={renamingFolderName}
                                onChange={(e) => setRenamingFolderName(e.target.value)}
                                autoFocus
                                maxLength={20}
                                className="flex-1 min-w-0 px-2 py-1 rounded border xq-border bg-[var(--xq-bg-surface)] text-xs focus:outline-none"
                              />
                              <button
                                type="submit"
                                className="px-1.5 py-1 rounded xq-btn-primary text-xs cursor-pointer shrink-0"
                              >
                                <Check className="w-3 h-3" />
                              </button>
                            </form>
                          );
                        }
                        return (
                          <div
                            key={folder.id}
                            className={`group px-2.5 py-1.5 rounded-md flex items-center justify-between gap-1.5 transition-colors ${
                              active
                                ? 'bg-[var(--xq-bg-active)] text-[var(--xq-accent-gold)] font-semibold'
                                : 'xq-text-secondary hover:bg-[var(--xq-bg-hover)] hover:text-[var(--xq-text-primary)]'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => setLibCategory(folder.id)}
                              className="flex-1 min-w-0 text-left text-[0.8125rem] flex items-center gap-1.5 cursor-pointer"
                            >
                              <FolderOpen className="w-3.5 h-3.5 shrink-0 opacity-80" />
                              <span className="truncate">{folder.name}</span>
                            </button>
                            <div className="flex items-center gap-1 shrink-0">
                              <span className="font-mono-tabular text-xs xq-text-muted">
                                {count}
                              </span>
                              {onRenameLibraryFolder && (
                                <button
                                  type="button"
                                  title="重命名专题"
                                  onClick={() => {
                                    setRenamingFolderId(folder.id);
                                    setRenamingFolderName(folder.name);
                                  }}
                                  className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-[var(--xq-bg-surface)] cursor-pointer"
                                >
                                  <Edit3 className="w-3 h-3" />
                                </button>
                              )}
                              {onDeleteLibraryFolder && (
                                <button
                                  type="button"
                                  title="删除专题（不删内部棋谱）"
                                  onClick={() => {
                                    onDeleteLibraryFolder(folder.id);
                                    if (libCategory === folder.id) {
                                      setLibCategory('all');
                                    }
                                  }}
                                  className="opacity-0 group-hover:opacity-100 p-0.5 rounded text-[var(--xq-accent-crimson)] hover:bg-[var(--xq-bg-surface)] cursor-pointer"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              </aside>

              {/* 中栏：检索过滤 + 高密度对局/错题清单 + 多文件拖放 */}
              <section
                onDragEnter={(e) => {
                  if (!onBatchImportLibraryFiles || !e.dataTransfer?.types?.includes('Files')) return;
                  e.preventDefault();
                  e.stopPropagation();
                  setIsLibDragging(true);
                }}
                onDragOver={(e) => {
                  if (!onBatchImportLibraryFiles || !e.dataTransfer?.types?.includes('Files')) return;
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = 'copy';
                }}
                onDragLeave={(e) => {
                  if (!onBatchImportLibraryFiles) return;
                  e.preventDefault();
                  e.stopPropagation();
                  setIsLibDragging(false);
                }}
                onDrop={async (e) => {
                  if (!onBatchImportLibraryFiles || !e.dataTransfer?.files?.length) return;
                  e.preventDefault();
                  e.stopPropagation();
                  setIsLibDragging(false);
                  await runBatchImportInLibrary(e.dataTransfer.files);
                }}
                className={`col-span-12 md:col-span-5 flex flex-col gap-2.5 min-h-[24rem] md:max-h-[62vh] rounded-lg border p-2.5 transition-colors ${
                  isLibDragging
                    ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-accent-gold)]/10'
                    : 'xq-border bg-[var(--xq-bg-canvas)]'
                }`}
              >
                {libCategory === 'mistakes' ? (
                  <>
                    {/* 错题局面库专属工具条 */}
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-1 p-0.5 rounded-md bg-[var(--xq-bg-surface)] border xq-border text-xs">
                        {(
                          [
                            { id: 'all', label: `全部 (${mistakeCards.length})` },
                            { id: 'unmastered', label: `待掌握 (${libraryStats.mistakesUnmastered})` },
                            {
                              id: 'mastered',
                              label: `已掌握 (${mistakeCards.length - libraryStats.mistakesUnmastered})`,
                            },
                          ] as const
                        ).map((tab) => (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => setMistakeFilter(tab.id)}
                            className={`px-2 py-1 rounded cursor-pointer whitespace-nowrap font-mono-tabular ${
                              mistakeFilter === tab.id
                                ? 'bg-[var(--xq-bg-active)] text-[var(--xq-accent-gold)] font-semibold'
                                : 'xq-text-secondary hover:text-[var(--xq-text-primary)]'
                            }`}
                          >
                            {tab.label}
                          </button>
                        ))}
                      </div>

                      {onStartMistakeDrill && filteredMistakeCards.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            const unmasteredIds = filteredMistakeCards
                              .filter((c) => !c.mastered)
                              .map((c) => c.id);
                            onStartMistakeDrill(
                              unmasteredIds.length > 0
                                ? unmasteredIds
                                : filteredMistakeCards.map((c) => c.id)
                            );
                            onClose();
                          }}
                          className="px-3 py-1 rounded-md xq-btn-primary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <Play className="w-3 h-3 fill-current" />
                          <span>
                            开始盲测抽考 (
                            {filteredMistakeCards.filter((c) => !c.mastered).length ||
                              filteredMistakeCards.length}
                            )
                          </span>
                        </button>
                      )}
                    </div>

                    <div className="relative">
                      <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 xq-text-muted" />
                      <input
                        type="text"
                        value={libSearch}
                        onChange={(e) => setLibSearch(e.target.value)}
                        placeholder="搜索开局体系、失误着法或来源对局…"
                        className="w-full pl-8 pr-3 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-surface)] text-xs focus:outline-none"
                      />
                    </div>

                    <div className="flex-1 overflow-y-auto no-scrollbar space-y-1.5">
                      {filteredMistakeCards.length === 0 ? (
                        <div className="py-10 px-3 text-center space-y-1.5 text-xs xq-text-muted">
                          <div className="font-medium xq-text-secondary">
                            {mistakeCards.length === 0
                              ? '错题局面库为空'
                              : '当前筛选条件下暂无错题'}
                          </div>
                          <p className="leading-relaxed">
                            在「复盘报告」执行一键整局复盘后，可将「缓着 / 败着」点击「收入错题」沉淀于此，随时发起防剧透盲测抽考。
                          </p>
                        </div>
                      ) : (
                        filteredMistakeCards.map((card) => {
                          const isSelected = activePreviewMistake?.id === card.id;
                          return (
                            <div
                              key={card.id}
                              onClick={() => {
                                setSelectedMistakeId(card.id);
                                setShowMistakeAnswerInPreview(false);
                              }}
                              className={`p-2.5 rounded-md border cursor-pointer flex items-center justify-between gap-2 transition-colors ${
                                isSelected
                                  ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-bg-active)]'
                                  : 'xq-border bg-[var(--xq-bg-surface)] hover:bg-[var(--xq-bg-hover)]'
                              }`}
                            >
                              <div className="min-w-0 space-y-0.5">
                                <div className="flex items-center gap-1.5 text-[0.8125rem]">
                                  <span
                                    className={`font-semibold text-xs whitespace-nowrap ${
                                      card.quality === '败'
                                        ? 'text-[var(--xq-accent-crimson)]'
                                        : 'text-[var(--xq-accent-amber)]'
                                    }`}
                                  >
                                    {card.quality}着
                                  </span>
                                  <span className="font-serif-sc font-bold truncate">
                                    原走 {card.wrongMove.notation}
                                  </span>
                                  <span className="xq-text-muted">·</span>
                                  <span
                                    className={`text-xs whitespace-nowrap ${
                                      card.mastered
                                        ? 'text-[var(--xq-accent-jade)]'
                                        : 'text-[var(--xq-accent-gold)]'
                                    }`}
                                  >
                                    {card.mastered ? '已掌握' : '待掌握'}
                                  </span>
                                </div>
                                <div className="text-xs xq-text-muted truncate font-mono-tabular">
                                  {card.openingTag} · {card.sourceLabel} · 练 {card.reviewCount} 次
                                </div>
                              </div>

                              <div className="flex items-center gap-1 shrink-0">
                                {onStartMistakeDrill && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      onStartMistakeDrill([card.id]);
                                      onClose();
                                    }}
                                    className="px-2 py-1 rounded xq-btn-primary text-xs cursor-pointer whitespace-nowrap"
                                  >
                                    盲测
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    {/* 搜索 + 赛果 + 子力残型 + 排序 */}
                    <div className="flex items-center gap-1.5 text-xs flex-wrap">
                      <div className="relative flex-1 min-w-[9rem]">
                        <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 xq-text-muted" />
                        <input
                          type="text"
                          value={libSearch}
                          onChange={(e) => setLibSearch(e.target.value)}
                          placeholder="搜棋手、赛事、开局或标签…"
                          className="w-full pl-8 pr-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-surface)] text-xs focus:outline-none"
                        />
                      </div>

                      <div className="w-[6.75rem] shrink-0">
                        <ThemeSelect
                          ariaLabel="按子力残型筛选"
                          value={libMaterialFilter}
                          onChange={(val) => setLibMaterialFilter(val as MaterialFilterId)}
                          triggerClassName="px-2 py-1.5 text-xs"
                          menuMinWidthClass="min-w-[9.5rem]"
                          options={MATERIAL_FILTERS.map((m) => ({
                            value: m.id,
                            label: m.label,
                          }))}
                        />
                      </div>

                      <div className="w-[5.25rem] shrink-0">
                        <ThemeSelect
                          ariaLabel="按赛果筛选"
                          value={libResultFilter}
                          onChange={setLibResultFilter}
                          triggerClassName="px-2 py-1.5 text-xs"
                          menuMinWidthClass="min-w-[6.5rem]"
                          options={[
                            { value: 'all', label: '全赛果' },
                            { value: '红胜', label: '红胜' },
                            { value: '黑胜', label: '黑胜' },
                            { value: '和棋', label: '和棋' },
                            { value: '进行中', label: '进行中' },
                          ]}
                        />
                      </div>

                      <div className="w-[5.25rem] shrink-0">
                        <ThemeSelect
                          ariaLabel="排序方式"
                          value={libSortBy}
                          onChange={setLibSortBy}
                          menuAlign="right"
                          triggerClassName="px-2 py-1.5 text-xs"
                          menuMinWidthClass="min-w-[7rem]"
                          options={[
                            { value: 'default', label: '默认' },
                            { value: 'date-desc', label: '最新' },
                            { value: 'plies-desc', label: '手数' },
                            { value: 'accuracy-desc', label: '精准度' },
                          ]}
                        />
                      </div>
                    </div>

                    {/* 统计条 + 同形搜谱切换 */}
                    <div className="flex items-center justify-between gap-2 text-xs xq-text-muted px-0.5 font-mono-tabular flex-wrap">
                      <span>
                        {positionSearchActive
                          ? `同形 ${filteredPositionHits.length} 局`
                          : `${filteredLibrary.length} 局`}
                        {' · '}红 {filteredOutcomeCounts.red} / 黑 {filteredOutcomeCounts.black} / 和{' '}
                        {filteredOutcomeCounts.draw}
                      </span>
                      <div className="flex items-center gap-2.5 shrink-0">
                        {onTogglePositionSearchMode && (
                          <button
                            type="button"
                            onClick={() => {
                              const next = !positionSearchActive;
                              onTogglePositionSearchMode(next);
                              setPreviewStage(next ? 'keyMoment' : 'final');
                            }}
                            className={`hover:underline cursor-pointer flex items-center gap-1 whitespace-nowrap ${
                              positionSearchActive
                                ? 'text-[var(--xq-accent-crimson)] font-medium'
                                : 'text-[var(--xq-accent-jade)] font-medium'
                            }`}
                          >
                            <Search className="w-3 h-3" />
                            <span>
                              {positionSearchActive
                                ? '退出搜同形'
                                : `搜同形 (${positionSearchHits.length})`}
                            </span>
                          </button>
                        )}
                        {(libSearch ||
                          libCategory !== 'all' ||
                          libResultFilter !== 'all' ||
                          libMaterialFilter !== 'all') && (
                          <button
                            type="button"
                            onClick={() => {
                              setLibSearch('');
                              setLibCategory('all');
                              setLibResultFilter('all');
                              setLibMaterialFilter('all');
                              setLibSortBy('default');
                            }}
                            className="text-[var(--xq-accent-gold)] hover:underline cursor-pointer whitespace-nowrap"
                          >
                            重置
                          </button>
                        )}
                      </div>
                    </div>

                    {positionSearchActive && (
                      <div className="px-2.5 py-1.5 rounded-md border border-[var(--xq-accent-jade)]/45 bg-[var(--xq-accent-jade)]/10 text-xs xq-text-primary">
                        以局搜谱（含左右镜像同形）· 点选条目右侧预览匹配手数
                      </div>
                    )}

                    {/* 对局高密度清单 */}
                    <div className="flex-1 overflow-y-auto no-scrollbar space-y-1.5">
                      {positionSearchActive ? (
                        filteredPositionHits.length === 0 ? (
                          <div className="py-10 text-center text-xs xq-text-muted">
                            暂未收录与当前盘面（含左右镜像）完全同形的对局节点
                          </div>
                        ) : (
                          filteredPositionHits.map((hit) => {
                            const game = hit.game;
                            const isSelected = activePreviewGame?.id === game.id;
                            return (
                              <div
                                key={`${hit.gameId}-${hit.matchedNodeId}`}
                                onClick={() => {
                                  setSelectedPreviewGameId(game.id);
                                  setPreviewStage('keyMoment');
                                }}
                                onDoubleClick={() => {
                                  if (onLoadLibraryGameAtHit) {
                                    onLoadLibraryGameAtHit(hit, hit.isMirrored);
                                  } else {
                                    onLoadLibraryGame(game);
                                  }
                                  onClose();
                                }}
                                className={`px-2.5 py-2 rounded-md border cursor-pointer flex items-center justify-between gap-2 transition-colors ${
                                  isSelected
                                    ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-bg-active)]'
                                    : 'xq-border bg-[var(--xq-bg-surface)] hover:bg-[var(--xq-bg-hover)]'
                                }`}
                              >
                                <div className="min-w-0 space-y-0.5">
                                  <div className="flex items-center gap-1.5 text-[0.8125rem] truncate">
                                    <span className="font-semibold text-[var(--xq-accent-crimson)] truncate">
                                      {game.redPlayer}
                                    </span>
                                    <span className="xq-text-muted">vs</span>
                                    <span className="font-semibold truncate">{game.blackPlayer}</span>
                                    <span className="xq-text-muted">·</span>
                                    <span className="font-mono-tabular text-xs text-[var(--xq-accent-jade)] whitespace-nowrap">
                                      第{hit.matchedPly}手
                                    </span>
                                    {hit.isMirrored && (
                                      <>
                                        <span className="xq-text-muted">·</span>
                                        <span className="text-xs text-[var(--xq-accent-gold)] whitespace-nowrap">
                                          镜像
                                        </span>
                                      </>
                                    )}
                                  </div>
                                  <div className="text-xs xq-text-muted truncate">
                                    {hit.contextSnippet} · {game.opening}
                                  </div>
                                </div>

                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (onLoadLibraryGameAtHit) {
                                      onLoadLibraryGameAtHit(hit, hit.isMirrored);
                                    } else {
                                      onLoadLibraryGame(game);
                                    }
                                    onClose();
                                  }}
                                  className="px-2.5 py-1 rounded xq-btn-primary text-xs cursor-pointer whitespace-nowrap shrink-0"
                                >
                                  定位
                                </button>
                              </div>
                            );
                          })
                        )
                      ) : filteredLibrary.length === 0 ? (
                        <div className="py-10 px-3 text-center text-xs xq-text-muted space-y-1.5">
                          <div>暂无匹配棋谱</div>
                          <p>支持直接将多份 .pgn / .xqf / .fen 文件拖入此栏批量导入并去重。</p>
                        </div>
                      ) : (
                        filteredLibrary.map((game) => {
                          const isSelected = activePreviewGame?.id === game.id;
                          return (
                            <div
                              key={game.id}
                              onClick={() => setSelectedPreviewGameId(game.id)}
                              onDoubleClick={() => {
                                onLoadLibraryGame(game);
                                onClose();
                              }}
                              className={`px-2.5 py-2 rounded-md border cursor-pointer flex items-center justify-between gap-2 transition-colors ${
                                isSelected
                                  ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-bg-active)]'
                                  : 'xq-border bg-[var(--xq-bg-surface)] hover:bg-[var(--xq-bg-hover)]'
                              }`}
                            >
                              <div className="min-w-0 space-y-0.5">
                                <div className="flex items-center gap-1.5 text-[0.8125rem] truncate">
                                  <span className="font-semibold text-[var(--xq-accent-crimson)] truncate">
                                    {game.redPlayer}
                                  </span>
                                  <span className="xq-text-muted">vs</span>
                                  <span className="font-semibold truncate">{game.blackPlayer}</span>
                                  <span className="xq-text-muted">·</span>
                                  <span className="text-xs xq-text-secondary whitespace-nowrap">
                                    {game.result}
                                  </span>
                                  <span className="xq-text-muted">·</span>
                                  <span className="font-mono-tabular text-xs xq-text-muted whitespace-nowrap">
                                    {game.pliesCount}手
                                  </span>
                                </div>
                                <div className="text-xs xq-text-muted truncate">
                                  {game.opening} · {game.event}
                                  {Array.isArray(game.tags) && game.tags.length > 0
                                    ? ` · ${game.tags.join(' / ')}`
                                    : ''}
                                </div>
                              </div>

                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onToggleLibraryFavorite(game.id);
                                  }}
                                  title={game.isFavorite ? '取消收藏' : '加入收藏'}
                                  className="p-1 rounded hover:bg-[var(--xq-bg-canvas)] cursor-pointer"
                                >
                                  <Star
                                    className={`w-3.5 h-3.5 ${
                                      game.isFavorite
                                        ? 'fill-[var(--xq-accent-gold)] text-[var(--xq-accent-gold)]'
                                        : 'xq-text-muted'
                                    }`}
                                  />
                                </button>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onLoadLibraryGame(game);
                                    onClose();
                                  }}
                                  className="px-2.5 py-1 rounded xq-btn-primary text-xs cursor-pointer whitespace-nowrap"
                                >
                                  载入
                                </button>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>

                    {isLibDragging && (
                      <div className="text-center py-1.5 text-xs font-medium text-[var(--xq-accent-gold)]">
                        松开鼠标立即批量解析并指纹去重入库（支持 .pgn / .xqf / .fen）
                      </div>
                    )}
                  </>
                )}
              </section>

              {/* 右栏：静态 SVG 迷你棋盘预览、专题标签归档与快速行动 */}
              <aside className="col-span-12 md:col-span-4 border xq-border rounded-lg bg-[var(--xq-bg-canvas)] p-3 flex flex-col justify-between gap-3 md:max-h-[62vh] overflow-y-auto no-scrollbar">
                {libCategory === 'mistakes' ? (
                  activePreviewMistake && activePreviewMistakePieces ? (
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-sm font-semibold xq-text-primary truncate">
                            {activePreviewMistake.openingTag}
                          </div>
                          <div className="text-xs xq-text-muted truncate">
                            {activePreviewMistake.sourceLabel}
                          </div>
                        </div>
                        <span
                          className={`text-xs font-semibold whitespace-nowrap ${
                            activePreviewMistake.quality === '败'
                              ? 'text-[var(--xq-accent-crimson)]'
                              : 'text-[var(--xq-accent-amber)]'
                          }`}
                        >
                          {activePreviewMistake.quality}着 -{activePreviewMistake.scoreDrop.toFixed(1)}
                        </span>
                      </div>

                      <div className="max-w-[15rem] mx-auto">
                        <MiniBoardPreview
                          pieces={activePreviewMistakePieces.pieces}
                          highlightFrom={
                            showMistakeAnswerInPreview
                              ? activePreviewMistake.bestMove.from
                              : activePreviewMistake.wrongMove.from
                          }
                          highlightTo={
                            showMistakeAnswerInPreview
                              ? activePreviewMistake.bestMove.to
                              : activePreviewMistake.wrongMove.to
                          }
                          useTraditionalChar={useTraditionalChar}
                        />
                      </div>

                      <div className="space-y-1 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="xq-text-muted">
                            原局误着：<strong className="xq-text-primary">{activePreviewMistake.wrongMove.notation}</strong>
                          </span>
                          <button
                            type="button"
                            onClick={() => setShowMistakeAnswerInPreview((v) => !v)}
                            className="text-[var(--xq-accent-gold)] hover:underline cursor-pointer whitespace-nowrap"
                          >
                            {showMistakeAnswerInPreview ? '隐藏正着' : '查看正着'}
                          </button>
                        </div>
                        {showMistakeAnswerInPreview && (
                          <div className="text-[var(--xq-accent-jade)] font-medium">
                            引擎正着：{activePreviewMistake.bestMove.notation}
                          </div>
                        )}
                        {activePreviewMistake.comment && (
                          <p className="xq-text-secondary leading-relaxed">
                            {activePreviewMistake.comment}
                          </p>
                        )}
                      </div>

                      <div className="pt-2 border-t xq-border flex items-center justify-between gap-2">
                        {onStartMistakeDrill && (
                          <button
                            type="button"
                            onClick={() => {
                              onStartMistakeDrill([activePreviewMistake.id]);
                              onClose();
                            }}
                            className="flex-1 px-3 py-1.5 rounded-md xq-btn-primary text-xs flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                          >
                            <Play className="w-3 h-3 fill-current" />
                            <span>开始此题盲测</span>
                          </button>
                        )}
                        {onDeleteMistakeCard && (
                          <button
                            type="button"
                            onClick={() => onDeleteMistakeCard(activePreviewMistake.id)}
                            title="从错题库删除"
                            className="p-1.5 rounded-md xq-btn-danger cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="flex-1 flex items-center justify-center text-xs xq-text-muted text-center">
                      选择左侧错题条目可实时预览失误前盘面
                    </div>
                  )
                ) : activePreviewGame && activePreviewStages ? (
                  <div className="space-y-2.5">
                    <div className="space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-sm font-semibold truncate">
                          <span className="text-[var(--xq-accent-crimson)]">
                            {activePreviewGame.redPlayer}
                          </span>
                          <span className="xq-text-muted mx-1.5">vs</span>
                          <span>{activePreviewGame.blackPlayer}</span>
                        </div>
                        <span className="text-xs font-mono-tabular xq-text-secondary shrink-0">
                          {activePreviewGame.result}
                        </span>
                      </div>
                      <div className="text-xs xq-text-muted truncate">
                        {activePreviewGame.opening} · {activePreviewGame.event} ({activePreviewGame.date})
                      </div>
                    </div>

                    {/* 预览阶段切换：开局 / 关键手 / 终局 */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1 p-0.5 rounded-md bg-[var(--xq-bg-surface)] border xq-border text-xs">
                        {(
                          [
                            { id: 'opening', label: '开局' },
                            {
                              id: 'keyMoment',
                              label: activePreviewHit ? `命中手(${activePreviewHit.matchedPly})` : '关键手',
                            },
                            { id: 'final', label: '终局' },
                          ] as const
                        ).map((st) => (
                          <button
                            key={st.id}
                            type="button"
                            onClick={() => setPreviewStage(st.id)}
                            className={`px-2 py-0.5 rounded cursor-pointer whitespace-nowrap ${
                              previewStage === st.id
                                ? 'bg-[var(--xq-bg-active)] text-[var(--xq-accent-gold)] font-semibold'
                                : 'xq-text-secondary hover:text-[var(--xq-text-primary)]'
                            }`}
                          >
                            {st.label}
                          </button>
                        ))}
                      </div>
                      <span className="font-mono-tabular text-xs xq-text-muted whitespace-nowrap">
                        第 {activePreviewStages[previewStage].ply} 手
                      </span>
                    </div>

                    <div className="max-w-[15rem] mx-auto">
                      <MiniBoardPreview
                        pieces={activePreviewStages[previewStage].pieces}
                        highlightFrom={activePreviewStages[previewStage].highlightFrom}
                        highlightTo={activePreviewStages[previewStage].highlightTo}
                        useTraditionalChar={useTraditionalChar}
                      />
                    </div>

                    <div className="text-xs xq-text-secondary space-y-1">
                      <div className="font-mono-tabular xq-text-muted">
                        共 {activePreviewGame.pliesCount} 手 · 精准{' '}
                        {activePreviewGame.accuracyRed > 0
                          ? `${activePreviewGame.accuracyRed}%`
                          : '—'}{' '}
                        /{' '}
                        {activePreviewGame.accuracyBlack > 0
                          ? `${activePreviewGame.accuracyBlack}%`
                          : '—'}
                      </div>
                      <div className="text-xs xq-text-muted">
                        残型：{formatMaterialSummaryLabel(activePreviewGame)}
                      </div>
                      {activePreviewGame.description && (
                        <p className="leading-relaxed xq-text-secondary">
                          {activePreviewGame.description}
                        </p>
                      )}
                    </div>

                    {/* 自定义专题归属勾选 */}
                    {libraryFolders.length > 0 && onToggleGameFolder && (
                      <div className="pt-1.5 border-t xq-border space-y-1">
                        <div className="text-xs xq-text-muted">收录至专题</div>
                        <div className="flex flex-wrap gap-1.5">
                          {libraryFolders.map((folder) => {
                            const inFolder = Boolean(
                              activePreviewGame.folderIds?.includes(folder.id)
                            );
                            return (
                              <button
                                key={folder.id}
                                type="button"
                                onClick={() =>
                                  onToggleGameFolder(activePreviewGame.id, folder.id)
                                }
                                className={`px-2 py-0.5 rounded text-xs cursor-pointer whitespace-nowrap transition-colors ${
                                  inFolder ? 'xq-btn-option-active' : 'xq-btn-option'
                                }`}
                              >
                                {inFolder ? `✓ ${folder.name}` : `+ ${folder.name}`}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* 标签编辑（去胶囊纯文本标签 + 行内追加） */}
                    {onUpdateGameTags && (
                      <div className="pt-1.5 border-t xq-border space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="xq-text-muted flex items-center gap-1">
                            <Tag className="w-3 h-3" />
                            <span>标签</span>
                          </span>
                          <div className="flex items-center flex-wrap gap-2">
                            {(activePreviewGame.tags || []).length === 0 ? (
                              <span className="xq-text-muted">无标签</span>
                            ) : (
                              (activePreviewGame.tags || []).map((tag) => (
                                <span
                                  key={tag}
                                  className="inline-flex items-center gap-0.5 xq-text-primary"
                                >
                                  <span>#{tag}</span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onUpdateGameTags(
                                        activePreviewGame.id,
                                        (activePreviewGame.tags || []).filter((t) => t !== tag)
                                      )
                                    }
                                    className="xq-text-muted hover:text-[var(--xq-accent-crimson)] cursor-pointer"
                                  >
                                    ×
                                  </button>
                                </span>
                              ))
                            )}
                          </div>
                        </div>
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            const t = newTagInput.trim().slice(0, 18);
                            if (!t) return;
                            const existingTags = activePreviewGame.tags || [];
                            if (!existingTags.includes(t)) {
                              onUpdateGameTags(activePreviewGame.id, [...existingTags, t]);
                            }
                            setNewTagInput('');
                          }}
                          className="flex items-center gap-1"
                        >
                          <input
                            type="text"
                            value={newTagInput}
                            onChange={(e) => setNewTagInput(e.target.value)}
                            placeholder="添加标签（如 飞刀、残局必背）"
                            maxLength={18}
                            className="flex-1 min-w-0 px-2 py-1 rounded border xq-border bg-[var(--xq-bg-surface)] text-xs focus:outline-none"
                          />
                          <button
                            type="submit"
                            className="px-2 py-1 rounded xq-btn-secondary text-xs cursor-pointer whitespace-nowrap shrink-0"
                          >
                            添加
                          </button>
                        </form>
                      </div>
                    )}

                    {/* 底部主要行动操作区 */}
                    <div className="pt-2 border-t xq-border flex items-center gap-1.5 flex-wrap">
                      {activePreviewHit && onLoadLibraryGameAtHit ? (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              onLoadLibraryGameAtHit(activePreviewHit, activePreviewHit.isMirrored);
                              onClose();
                            }}
                            className="flex-1 px-3 py-1.5 rounded-md xq-btn-primary text-xs cursor-pointer whitespace-nowrap"
                          >
                            {activePreviewHit.isMirrored
                              ? `镜像对齐跳至第 ${activePreviewHit.matchedPly} 手`
                              : `跳至第 ${activePreviewHit.matchedPly} 手`}
                          </button>
                          {activePreviewHit.isMirrored && (
                            <button
                              type="button"
                              onClick={() => {
                                onLoadLibraryGameAtHit(activePreviewHit, false);
                                onClose();
                              }}
                              className="px-2.5 py-1.5 rounded-md xq-btn-secondary text-xs cursor-pointer whitespace-nowrap"
                            >
                              原谱方向
                            </button>
                          )}
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            onLoadLibraryGame(activePreviewGame);
                            onClose();
                          }}
                          className="flex-1 px-3 py-1.5 rounded-md xq-btn-primary text-xs cursor-pointer whitespace-nowrap"
                        >
                          载入复盘工作台
                        </button>
                      )}

                      {(onExportLibraryGame || onDownloadLibraryPgn) && (
                        <button
                          type="button"
                          onClick={() => {
                            if (onExportLibraryGame) {
                              onExportLibraryGame(activePreviewGame);
                            } else if (onDownloadLibraryPgn) {
                              onDownloadLibraryPgn(activePreviewGame.id);
                            }
                          }}
                          title="下载标准 .pgn 棋谱文件"
                          className="p-1.5 rounded-md xq-btn-secondary cursor-pointer"
                        >
                          <ArrowUpFromLine className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          const deletedId = activePreviewGame.id;
                          onDeleteLibraryGame(deletedId);
                          if (selectedPreviewGameId === deletedId) {
                            setSelectedPreviewGameId(null);
                          }
                        }}
                        title="从棋谱库删除"
                        className="p-1.5 rounded-md xq-btn-danger cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex-1 flex items-center justify-center text-xs xq-text-muted text-center">
                    点击左侧列表任一棋谱即可实时预览静态盘面与专题标签
                  </div>
                )}
              </aside>
            </div>
          </div>
        )}

        {/* ==================== 3. 导入与导出（双页签分流：导入至复盘 / 分享与导出） ==================== */}
        {activeModal === 'fen-pgn' && (
          <div className="p-5 space-y-4">
            <div className="flex items-center justify-between border-b xq-border pb-3 gap-3">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-3 flex-wrap">
                  <h3 className="text-base font-semibold whitespace-nowrap">导入与导出</h3>
                  <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[var(--xq-bg-canvas)] border xq-border text-[0.8125rem]">
                    <button
                      type="button"
                      onClick={() => {
                        setIoPage('import');
                        setFenError(null);
                      }}
                      className={`px-3 py-1 rounded-md flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap ${
                        ioPage === 'import'
                          ? 'bg-[var(--xq-bg-active)] text-[var(--xq-accent-gold)] font-semibold'
                          : 'xq-text-secondary hover:text-[var(--xq-text-primary)]'
                      }`}
                    >
                      <ArrowDownToLine className="w-3.5 h-3.5" />
                      <span>导入至复盘</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setIoPage('export');
                        setFenError(null);
                      }}
                      className={`px-3 py-1 rounded-md flex items-center gap-1.5 cursor-pointer transition-colors whitespace-nowrap ${
                        ioPage === 'export'
                          ? 'bg-[var(--xq-bg-active)] text-[var(--xq-accent-gold)] font-semibold'
                          : 'xq-text-secondary hover:text-[var(--xq-text-primary)]'
                      }`}
                    >
                      <Share2 className="w-3.5 h-3.5" />
                      <span>分享与导出</span>
                    </button>
                  </div>
                </div>
                <p className="text-xs xq-text-muted">
                  {ioPage === 'import'
                    ? '支持粘贴 FEN、中文纵线 PGN 棋谱或截图识盘，确认后自动载入「拆棋复盘」'
                    : `支持导出高清战报图 (.png)、生成直链还原第 ${effectiveExportPly} 手盘面，及标准 .pgn / .fen 文本`}
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-1 rounded hover:bg-[var(--xq-bg-hover)] cursor-pointer self-start shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {ioPage === 'export' ? (
              /* -------------------- 分享与导出当前对局页签 -------------------- */
              <div className="space-y-3.5 text-[0.8125rem]">
                <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
                  {/* 左列：高清棋盘战报图 PNG 预览与一键下载/复制 */}
                  <div className="md:col-span-5 p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold xq-text-primary flex items-center gap-1.5">
                        <ImageIcon className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                        <span>高清战报图 (.png)</span>
                      </span>
                      <span className="text-xs xq-text-muted font-mono-tabular">1080×1400</span>
                    </div>

                    {battlePosterPreviewUrl ? (
                      <div className="rounded-md overflow-hidden border xq-border bg-black/20 flex items-center justify-center">
                        <img
                          src={battlePosterPreviewUrl}
                          alt="棋盘高清战报预览"
                          className="w-full max-h-[19rem] object-contain"
                        />
                      </div>
                    ) : (
                      <div className="h-56 rounded-md border xq-border flex items-center justify-center text-xs xq-text-muted">
                        正在生成战报预览…
                      </div>
                    )}

                    <div className="text-xs xq-text-muted leading-snug">
                      {effectiveAnnotations.arrows.length + effectiveAnnotations.circles.length > 0
                        ? `已收录 ${
                            effectiveAnnotations.arrows.length + effectiveAnnotations.circles.length
                          } 处手绘标注、路数坐标与红黑对局信息`
                        : '含当前棋具材质、路数坐标、净多子力与红黑对局信息'}
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={!battlePosterOptions}
                        onClick={() => {
                          if (battlePosterOptions) {
                            downloadBattleReportPng(battlePosterOptions);
                          }
                        }}
                        className="py-1.5 px-2.5 rounded-md xq-btn-primary flex items-center justify-center gap-1 text-xs cursor-pointer whitespace-nowrap disabled:opacity-45"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>下载战报图</span>
                      </button>
                      <button
                        type="button"
                        disabled={!battlePosterOptions}
                        onClick={async () => {
                          if (!battlePosterOptions) return;
                          const ok = await copyBattleReportPngToClipboard(battlePosterOptions);
                          setPngCopyStatus(ok ? 'copied' : 'failed');
                          scheduleFeedbackReset(() => setPngCopyStatus('idle'), 2000);
                        }}
                        className="py-1.5 px-2.5 rounded-md xq-btn-secondary flex items-center justify-center gap-1 text-xs cursor-pointer whitespace-nowrap disabled:opacity-45"
                      >
                        {pngCopyStatus === 'copied' ? (
                          <Check className="w-3.5 h-3.5 text-[var(--xq-accent-jade)]" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {pngCopyStatus === 'copied'
                            ? '已复制图片'
                            : pngCopyStatus === 'failed'
                            ? '请改用下载'
                            : '复制图片'}
                        </span>
                      </button>
                    </div>
                  </div>

                  {/* 右列：直链分享 + FEN 快照 + PGN/微信棋谱 */}
                  <div className="md:col-span-7 space-y-3">
                    {/* 1. URL 直链分享 */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between flex-wrap gap-1">
                        <span className="font-semibold xq-text-secondary flex items-center gap-1.5">
                          <Link2 className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                          <span>1. 直链无损分享（打开即还原第 {effectiveExportPly} 手）</span>
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          readOnly
                          value={shareDirectUrl}
                          onFocus={(e) => e.currentTarget.select()}
                          className="flex-1 min-w-0 px-3 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)] font-mono-tabular text-xs xq-text-primary"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard?.writeText(shareDirectUrl).catch(() => {});
                            setCopiedShareUrl(true);
                            scheduleFeedbackReset(() => setCopiedShareUrl(false), 1600);
                          }}
                          className="px-3 py-1.5 rounded-md xq-btn-primary flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                        >
                          {copiedShareUrl ? (
                            <Check className="w-3.5 h-3.5" />
                          ) : (
                            <Link2 className="w-3.5 h-3.5" />
                          )}
                          <span>{copiedShareUrl ? '已复制直链' : '复制直链'}</span>
                        </button>
                      </div>
                      {shareDirectUrl.startsWith('#') && (
                        <p className="text-xs xq-text-muted leading-snug">
                          桌面版没有公网地址，这里给出的是可粘贴的分享片段（
                          <span className="font-mono-tabular">#share=…</span>
                          ）；配置{' '}
                          <span className="font-mono-tabular">VITE_SHARE_BASE_URL</span>{' '}
                          为网页版地址后，即可直接生成他人可打开的完整直链。
                        </p>
                      )}
                    </div>

                    {/* 2. 当前局面 FEN 快照 */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between flex-wrap gap-1">
                        <span className="font-semibold xq-text-secondary">
                          2. 当前盘面 FEN 编码
                        </span>
                      </div>
                      <div className="flex items-center flex-wrap gap-2">
                        <input
                          type="text"
                          readOnly
                          value={currentFen}
                          onFocus={(e) => e.currentTarget.select()}
                          className="flex-1 min-w-[10rem] px-3 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)] font-mono-tabular text-xs xq-text-primary"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard?.writeText(currentFen).catch(() => {});
                            setCopiedFen(true);
                            scheduleFeedbackReset(() => setCopiedFen(false), 1600);
                          }}
                          className="px-2.5 py-1.5 rounded-md xq-btn-secondary flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          {copiedFen ? (
                            <Check className="w-3.5 h-3.5 text-[var(--xq-accent-jade)]" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                          <span>{copiedFen ? '已复制' : '复制'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const baseName = sanitizeExportFilename(
                              `${metadata.opening || 'position'}_${metadata.date || ''}`
                            );
                            downloadTextFile(`${baseName}.fen`, `${currentFen}\n`);
                          }}
                          className="px-2.5 py-1.5 rounded-md xq-btn-secondary flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <ArrowUpFromLine className="w-3.5 h-3.5 opacity-85" />
                          <span>.fen</span>
                        </button>
                      </div>
                    </div>

                    {/* 3. 完整棋谱导出（标准 PGN / 微信纯中文文本 + 可选评分批注 / 变着树） */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setExportFormat('pgn')}
                            className={`px-2.5 py-1 rounded-md cursor-pointer whitespace-nowrap ${
                              exportFormat === 'pgn' ? 'xq-btn-option-active' : 'xq-btn-option'
                            }`}
                          >
                            标准 PGN
                          </button>
                          <button
                            type="button"
                            onClick={() => setExportFormat('wechat')}
                            className={`px-2.5 py-1 rounded-md cursor-pointer whitespace-nowrap ${
                              exportFormat === 'wechat' ? 'xq-btn-option-active' : 'xq-btn-option'
                            }`}
                          >
                            微信纯中文
                          </button>
                        </div>

                        <div className="flex items-center gap-3 flex-wrap">
                          {exportFormat === 'pgn' && exportTreeVariationCount > 0 && (
                            <label className="flex items-center gap-1.5 cursor-pointer xq-text-secondary select-none text-xs">
                              <input
                                type="checkbox"
                                checked={exportIncludeVariations}
                                onChange={(e) => setExportIncludeVariations(e.target.checked)}
                                className="w-3.5 h-3.5 accent-[var(--xq-accent-primary)] cursor-pointer"
                              />
                              <span>保留变着树 ({exportTreeVariationCount}变)</span>
                            </label>
                          )}
                          <label className="flex items-center gap-1.5 cursor-pointer xq-text-secondary select-none text-xs">
                            <input
                              type="checkbox"
                              checked={annotateExport}
                              onChange={(e) => setAnnotateExport(e.target.checked)}
                              className="w-3.5 h-3.5 accent-[var(--xq-accent-primary)] cursor-pointer"
                            />
                            <span>附带引擎评分（手写批注/画线默认保留）</span>
                          </label>
                        </div>
                      </div>

                      <textarea
                        rows={5}
                        readOnly
                        value={exportPreviewText}
                        onFocus={(e) => e.currentTarget.select()}
                        className="w-full p-2.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)] font-mono-tabular text-xs leading-relaxed"
                      />

                      <div className="text-xs xq-text-muted font-mono-tabular">
                        {activeExportMoves.length > 0
                          ? `已包含起始基准 [FEN]、主线 ${activeExportMoves.length} 手${
                              exportTreeVariationCount > 0 && exportIncludeVariations
                                ? ` 及 ${exportTreeVariationCount} 条嵌套括号变着`
                                : ''
                            } · 可无损重导`
                          : '当前尚无实走着法，导出仅含对局信息与起始 [FEN]'}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between flex-wrap gap-2 pt-2 border-t xq-border">
                  <button
                    type="button"
                    onClick={() => setIoPage('import')}
                    className="text-[0.8125rem] xq-text-secondary hover:text-[var(--xq-accent-gold)] cursor-pointer"
                  >
                    ← 切换到「导入至复盘」
                  </button>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(exportPreviewText).catch(() => {});
                        setCopiedExportText(true);
                        scheduleFeedbackReset(() => setCopiedExportText(false), 1600);
                      }}
                      className="px-3.5 py-1.5 rounded-md xq-btn-secondary flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      {copiedExportText ? (
                        <Check className="w-3.5 h-3.5 text-[var(--xq-accent-jade)]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {copiedExportText
                          ? '已复制内容'
                          : exportFormat === 'pgn'
                          ? '复制 PGN'
                          : '复制微信文本'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const fileName = sanitizeExportFilename(
                          `${metadata.redPlayer}_vs_${metadata.blackPlayer}_${
                            metadata.opening || 'xiangqi'
                          }`
                        );
                        if (exportFormat === 'wechat') {
                          downloadTextFile(`${fileName}.txt`, exportPreviewText);
                        } else {
                          downloadTextFile(`${fileName}.pgn`, exportPreviewText);
                        }
                      }}
                      className="px-4 py-1.5 rounded-md xq-btn-secondary flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                    >
                      <ArrowUpFromLine className="w-3.5 h-3.5" />
                      <span>{exportFormat === 'wechat' ? '下载 .txt 文本' : '下载 .pgn'}</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              /* -------------------- 导入至复盘页签 -------------------- */
              <div className="space-y-3.5 text-[0.8125rem]">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setImportMode('fen-pgn');
                      setFenError(null);
                    }}
                    className={`px-3 py-1 rounded-md flex items-center gap-1.5 cursor-pointer ${
                      importMode === 'fen-pgn' ? 'xq-btn-option-active' : 'xq-btn-option'
                    }`}
                  >
                    <FileCode2 className="w-3.5 h-3.5" />
                    <span>FEN / PGN 文本</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setImportMode('image');
                      setFenError(null);
                    }}
                    className={`px-3 py-1 rounded-md flex items-center gap-1.5 cursor-pointer ${
                      importMode === 'image' ? 'xq-btn-option-active' : 'xq-btn-option'
                    }`}
                  >
                    <ImageIcon className="w-3.5 h-3.5" />
                    <span>图片识别局面</span>
                  </button>
                </div>

                {importMode === 'fen-pgn' ? (
                  <div className="space-y-3.5">
                    {/* 本地棋谱文件拖拽与上传区 (.pgn / .xqf / .fen / .json) */}
                    <label
                      onDragOver={(e) => {
                        e.preventDefault();
                        setIsFileDragging(true);
                      }}
                      onDragLeave={() => setIsFileDragging(false)}
                      onDrop={async (e) => {
                        e.preventDefault();
                        setIsFileDragging(false);
                        const file = e.dataTransfer.files?.[0];
                        if (file) {
                          await handleFileInImportModal(file);
                        }
                      }}
                      className={`p-3.5 rounded-lg border-2 border-dashed transition-colors flex flex-col sm:flex-row items-center justify-between gap-2.5 cursor-pointer ${
                        isFileDragging
                          ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-accent-gold)]/10'
                          : 'xq-border bg-[var(--xq-bg-canvas)] hover:border-[var(--xq-accent-gold)]/60'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <ArrowDownToLine className="w-4 h-4 text-[var(--xq-accent-gold)] shrink-0" />
                        <div className="text-left min-w-0">
                          <div className="font-semibold text-[0.8125rem] xq-text-primary">
                            拖入或点击上传 .pgn / .xqf / .fen / .json 文件
                          </div>
                          <div className="text-xs xq-text-muted truncate">
                            自动识别 UTF-8 与 GB18030 中文编码，支持象棋演播室 XQF 全树变着直读
                          </div>
                        </div>
                      </div>
                      <span className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs whitespace-nowrap shrink-0">
                        选择本地文件
                      </span>
                      <input
                        type="file"
                        accept=".pgn,.xqf,.fen,.txt,.json,text/plain,application/json"
                        className="hidden"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          e.target.value = '';
                          if (file) {
                            await handleFileInImportModal(file);
                          }
                        }}
                      />
                    </label>

                    {pendingXqfSession && (
                      <div className="p-3 rounded-lg border border-[var(--xq-accent-jade)]/50 bg-[var(--xq-accent-jade)]/10 space-y-1.5 text-xs">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="font-semibold text-[var(--xq-accent-jade)]">
                            已成功解析 XQF：「{pendingXqfSession.fileName}」
                          </span>
                          <span className="font-mono-tabular xq-text-secondary">
                            主线 {pendingXqfSession.moves.length} 手 · 树节点{' '}
                            {Object.keys(pendingXqfSession.moveTree?.nodes || {}).length} 个
                          </span>
                        </div>
                        <div className="xq-text-secondary">
                          {pendingXqfSession.metadata.redPlayer || '红方'} vs{' '}
                          {pendingXqfSession.metadata.blackPlayer || '黑方'}
                          {pendingXqfSession.metadata.opening
                            ? ` · ${pendingXqfSession.metadata.opening}`
                            : ''}
                        </div>
                        {pendingXqfSession.warning && (
                          <div className="text-[var(--xq-accent-amber)]">
                            {pendingXqfSession.warning}
                          </div>
                        )}
                      </div>
                    )}

                    {pendingBackupFromImport && onRestoreLibraryBackup && (
                      <div className="p-3 rounded-lg border border-[var(--xq-accent-gold)]/55 bg-[var(--xq-accent-gold)]/10 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-medium xq-text-primary">
                          检测到棋谱库备份「{pendingBackupFromImport.fileName}」（共{' '}
                          {pendingBackupFromImport.games.length} 局）：
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              void (async () => {
                                await onRestoreLibraryBackup(
                                  pendingBackupFromImport.games,
                                  'merge'
                                );
                                setPendingBackupFromImport(null);
                                onOpenModal('library');
                              })();
                            }}
                            className="px-2.5 py-1 rounded xq-btn-primary cursor-pointer"
                          >
                            合并至棋谱库
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              void (async () => {
                                await onRestoreLibraryBackup(
                                  pendingBackupFromImport.games,
                                  'replace'
                                );
                                setPendingBackupFromImport(null);
                                onOpenModal('library');
                              })();
                            }}
                            className="px-2.5 py-1 rounded xq-btn-danger cursor-pointer"
                          >
                            覆盖棋谱库
                          </button>
                        </div>
                      </div>
                    )}

                    {/* FEN 粘贴区 */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span className="font-semibold xq-text-secondary">
                          1. 粘贴 FEN 局面编码（单局面导入）
                        </span>
                        <div className="flex items-center gap-2 text-xs xq-text-secondary">
                          <button
                            type="button"
                            onClick={() => {
                              setFenInput(INITIAL_FEN);
                              setPgnDirty(false);
                              setPendingXqfSession(null);
                              setFenError(null);
                            }}
                            className="hover:underline cursor-pointer"
                          >
                            标准开局
                          </button>
                          <span>·</span>
                          <button
                            type="button"
                            onClick={() => {
                              setFenInput(
                                '5k3/4a4/4b4/7R1/3r4R/1p7/9/4p4/4pp3/4K3C w - - 0 1'
                              );
                              setPgnDirty(false);
                              setPendingXqfSession(null);
                              setFenError(null);
                            }}
                            className="hover:underline cursor-pointer text-[var(--xq-accent-gold)] font-medium"
                          >
                            《七星聚会》
                          </button>
                          <span>·</span>
                          <button
                            type="button"
                            onClick={() => {
                              setFenInput(currentFen);
                              setPgnDirty(false);
                              setPendingXqfSession(null);
                              setFenError(null);
                            }}
                            className="hover:underline cursor-pointer"
                          >
                            填入当前盘面
                          </button>
                        </div>
                      </div>
                      <div className="flex items-center flex-wrap gap-2">
                        <input
                          type="text"
                          value={fenInput}
                          onChange={(e) => {
                            setFenInput(e.target.value);
                            setPgnDirty(false);
                            setPendingXqfSession(null);
                            setFenError(null);
                          }}
                          placeholder="粘贴 FEN 编码串（例如 rnbakabnr/9/... w - - 0 1）"
                          className="flex-1 min-w-[14rem] px-3 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)] font-mono-tabular text-xs"
                        />
                        {(fenInput || pgnInput || pendingXqfSession) && (
                          <button
                            type="button"
                            onClick={() => {
                              setFenInput('');
                              setPgnInput('');
                              setPgnDirty(false);
                              setPendingXqfSession(null);
                              setPendingBackupFromImport(null);
                              setFenError(null);
                            }}
                            className="px-2.5 py-1.5 rounded-md xq-btn-secondary cursor-pointer whitespace-nowrap"
                          >
                            清空
                          </button>
                        )}
                      </div>
                    </div>

                    {/* PGN 完整棋谱区 */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between flex-wrap gap-2">
                        <span className="font-semibold xq-text-secondary">
                          2. 或粘贴完整 PGN 文本（支持中文纵线着法、嵌套括号变着 ( ... ) 与 [FEN]）
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setPgnInput(currentPgn);
                            setPgnDirty(true);
                            setPendingXqfSession(null);
                            setFenError(null);
                          }}
                          className="text-xs xq-text-muted hover:text-[var(--xq-accent-gold)] cursor-pointer"
                        >
                          载入当前文本模板
                        </button>
                      </div>
                      <textarea
                        rows={4}
                        value={pgnInput}
                        onChange={(e) => {
                          const val = e.target.value;
                          setPgnInput(val);
                          setPgnDirty(true);
                          setPendingXqfSession(null);
                          setFenError(null);
                          const fenMatch = val.match(/\[FEN\s+"([^"]+)"\]/i);
                          if (fenMatch?.[1]) {
                            setFenInput(fenMatch[1]);
                          }
                        }}
                        placeholder="粘贴完整 PGN 文本（含中文纵线着法及括号变着，如 1. 炮二平五 马8进7 (1... 卒7进1) 2. 马二进三）"
                        className="w-full p-2.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)] font-mono-tabular text-xs leading-relaxed"
                      />
                      {parsedPgnPreview && parsedPgnPreview.moves.length > 0 && (
                        <div className="text-xs text-[var(--xq-accent-jade)] font-mono-tabular">
                          已识别 PGN 棋谱：主线 {parsedPgnPreview.moves.length} 手
                          {Object.keys(parsedPgnPreview.moveTree.nodes).length >
                          parsedPgnPreview.moves.length
                            ? `（含变着树共 ${
                                Object.keys(parsedPgnPreview.moveTree.nodes).length
                              } 个节点）`
                            : ''}
                          ，将完整还原并导入至「拆棋复盘」
                        </div>
                      )}
                    </div>

                    {fenError && (
                      <div className="p-2 rounded-md xq-btn-danger text-xs">{fenError}</div>
                    )}

                    <div className="flex items-center justify-between flex-wrap gap-2 pt-2 border-t xq-border">
                      <button
                        type="button"
                        onClick={() => setIoPage('export')}
                        className="text-[0.8125rem] xq-text-secondary hover:text-[var(--xq-accent-gold)] cursor-pointer"
                      >
                        需要保存或分享？前往「导出当前对局」→
                      </button>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={onClose}
                          className="px-3.5 py-1.5 rounded-md xq-btn-secondary cursor-pointer"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            void (async () => {
                              if (pendingXqfSession && onApplyParsedImportSession) {
                                onApplyParsedImportSession(pendingXqfSession);
                                onClose();
                                return;
                              }
                              const pgnLooksLikeGame =
                                pgnDirty ||
                                /\[Game\b/i.test(pgnInput) ||
                                /\b1\.\s/.test(pgnInput) ||
                                /\[FEN\s+"/i.test(pgnInput);
                              if (pgnLooksLikeGame && pgnInput.trim().length > 0) {
                                const ok = await onApplyPgn(pgnInput, fenInput);
                                if (!ok) {
                                  setFenError('PGN 或 FEN 格式不合法：请检查盘面编码与着法记谱');
                                  return;
                                }
                                onClose();
                                return;
                              }
                              if (!fenInput.trim()) {
                                setFenError(
                                  '请先粘贴有效的 FEN / PGN 文本，或拖入本地棋谱文件'
                                );
                                return;
                              }
                              const ok = onApplyFen(fenInput);
                              if (!ok) {
                                setFenError('FEN 格式不合法：必须包含 10 行有效九路盘面编码');
                              } else {
                                onClose();
                              }
                            })();
                          }}
                          className="px-4 py-1.5 rounded-md xq-btn-primary cursor-pointer"
                        >
                          {pendingXqfSession ? '导入 XQF 至拆棋复盘' : '导入至拆棋复盘'}
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  /* 图片识别局面（桌面端真实本地模板匹配，无虚构示例） */
                  <div
                    className="space-y-3.5 text-xs"
                    onPaste={(e) => {
                      void (async () => {
                        const items = e.clipboardData?.items;
                        if (!items) return;
                        for (const item of Array.from(items)) {
                          if (!item.type.startsWith('image/')) continue;
                          e.preventDefault();
                          const blob = item.getAsFile();
                          if (!blob) continue;
                          const buf = new Uint8Array(await blob.arrayBuffer());
                          setImgBase64(bytesToBase64(buf));
                          setImgPath('');
                          setUploadedFileName(`剪贴板 · ${item.type}`);
                          setImgError('');
                          return;
                        }
                      })();
                    }}
                  >
                    <p className="xq-text-muted">仅支持客户端截图（本地模板匹配）。</p>
                    <div className="flex items-center gap-2">
                      <label className="font-medium xq-text-secondary shrink-0">平台方案</label>
                      <div className="flex-1 min-w-0">
                        <ThemeSelect
                          value={ocrPlatformId}
                          onChange={setOcrPlatformId}
                          ariaLabel="选择识盘平台方案"
                          options={(ocrPlatforms.length
                            ? ocrPlatforms
                            : [{ id: 'tiantian_pc', displayName: '天天象棋 (PC)' }]
                          ).map((p) => ({ value: p.id, label: p.displayName }))}
                          triggerClassName="px-2 py-1.5"
                        />
                      </div>
                    </div>
                    <label className="p-6 rounded-xl border-2 border-dashed xq-border bg-[var(--xq-bg-canvas)] hover:border-[var(--xq-accent-gold)]/60 transition-colors flex flex-col items-center justify-center gap-2 text-center cursor-pointer">
                      <Upload className="w-6 h-6 text-[var(--xq-accent-gold)]" />
                      <div className="font-semibold text-sm">
                        {uploadedFileName
                          ? `已选：${uploadedFileName}`
                          : '点击选图，或 Ctrl+V 粘贴截图'}
                      </div>
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          void (async () => {
                            const buf = new Uint8Array(await file.arrayBuffer());
                            setImgBase64(bytesToBase64(buf));
                            setImgPath('');
                            setUploadedFileName(file.name);
                            setImgError('');
                          })();
                        }}
                      />
                    </label>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        className="px-3 py-1.5 rounded-md xq-btn-secondary cursor-pointer"
                        onClick={() => {
                          void (async () => {
                            const picked = await connectPickBoardImage();
                            if (picked) {
                              setImgPath(picked);
                              setImgBase64(null);
                              setUploadedFileName(picked.split(/[/\\]/).pop() ?? picked);
                              setImgError('');
                            } else if (!isTauriRuntime()) {
                              setImgError('浏览器预览无法选文件');
                            }
                          })();
                        }}
                      >
                        桌面选图…
                      </button>
                    </div>
                    {imgError ? <p className="text-red-400">{imgError}</p> : null}
                    {classifyNote ? (
                      <p className="text-xs xq-text-secondary break-all">{classifyNote}</p>
                    ) : null}
                    <div className="flex items-center justify-between pt-2 border-t xq-border gap-3">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setImgTurn('red')}
                          className={`px-3 py-1 rounded-md cursor-pointer ${
                            imgTurn === 'red' ? 'xq-btn-option-active' : 'xq-btn-option'
                          }`}
                        >
                          红先
                        </button>
                        <button
                          type="button"
                          onClick={() => setImgTurn('black')}
                          className={`px-3 py-1 rounded-md cursor-pointer ${
                            imgTurn === 'black' ? 'xq-btn-option-active' : 'xq-btn-option'
                          }`}
                        >
                          黑先
                        </button>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={onClose}
                          className="px-3.5 py-1.5 rounded-md xq-btn-secondary cursor-pointer"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={imgBusy}
                          onClick={() => {
                            void (async () => {
                              setImgBusy(true);
                              setImgError('');
                              try {
                                if (!imgPath && !imgBase64) {
                                  setImgError('请先选图或粘贴截图');
                                  return;
                                }
                                const result = await connectClassifyImage({
                                  path: imgPath || undefined,
                                  imageBase64: imgBase64 || undefined,
                                  platform: ocrPlatformId,
                                  side: imgTurn === 'red' ? 'w' : 'b',
                                });
                                onApplyFen(result.fen);
                                const stats = `fen ${result.fen} · 棋子 ${result.pieceCount} · 空位 ${result.emptyCount}`;
                                const note =
                                  typeof result.confidence === 'number' &&
                                  Number.isFinite(result.confidence)
                                    ? `${stats} · 置信度 ${result.confidence}%`
                                    : stats;
                                setClassifyNote(note);
                                onStatus?.(note);
                                onSwitchWorkspace('study');
                                onClose();
                              } catch (err) {
                                const msg = String(err).replace(/^Error:\s*/, '');
                                setImgError(msg);
                                onStatus?.(`识图失败：${msg}`);
                              } finally {
                                setImgBusy(false);
                              }
                            })();
                          }}
                          className="px-4 py-1.5 rounded-md xq-btn-primary cursor-pointer"
                        >
                          {imgBusy ? '识别中…' : '识别并载入棋盘'}
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* ==================== 4. 外部平台连线 ==================== */}
        {activeModal === 'connect' && (
          <ConnectWizard
            connectState={connectState}
            onClose={onClose}
            onUpdateConnectState={onUpdateConnectState}
            onConnectedEnterStudy={() => onSwitchWorkspace('study')}
            onStatus={onStatus}
            onPullOnce={onPullConnectMove}
          />
        )}

        {/* ==================== 5. 编辑对局信息 ==================== */}
        {activeModal === 'game-info' && (
          <div className="p-5 space-y-4">
            <div className="flex items-center justify-between border-b xq-border pb-3">
              <h3 className="text-base font-semibold">编辑对局信息</h3>
              <button
                type="button"
                onClick={onClose}
                className="p-1 rounded hover:bg-[var(--xq-bg-hover)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-[0.8125rem]">
              <div>
                <label className="block xq-text-secondary mb-1 font-medium">红方棋手</label>
                <input
                  type="text"
                  value={metaDraft.redPlayer}
                  onChange={(e) => setMetaDraft({ ...metaDraft, redPlayer: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)]"
                />
              </div>
              <div>
                <label className="block xq-text-secondary mb-1 font-medium">黑方棋手</label>
                <input
                  type="text"
                  value={metaDraft.blackPlayer}
                  onChange={(e) => setMetaDraft({ ...metaDraft, blackPlayer: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)]"
                />
              </div>
              <div>
                <label className="block xq-text-secondary mb-1 font-medium">赛事名称</label>
                <input
                  type="text"
                  value={metaDraft.event}
                  onChange={(e) => setMetaDraft({ ...metaDraft, event: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)]"
                />
              </div>
              <div>
                <label className="block xq-text-secondary mb-1 font-medium">开局体系</label>
                <input
                  type="text"
                  value={metaDraft.opening}
                  onChange={(e) => setMetaDraft({ ...metaDraft, opening: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)]"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t xq-border text-[0.8125rem]">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-1.5 rounded-md xq-btn-secondary cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  onSaveMetadata(metaDraft);
                  onClose();
                }}
                className="px-4 py-1.5 rounded-md xq-btn-primary cursor-pointer"
              >
                保存修改
              </button>
            </div>
          </div>
        )}

        {/* ==================== 6. 设置中心（本地 UCI 双擎 + 外挂开局库/云库 + 外观 + 算力 + 关于） ==================== */}
        {activeModal === 'settings' && (
          <div className="p-5 space-y-3 text-[0.8125rem]">
            <div className="flex items-center justify-between flex-wrap gap-2 border-b xq-border pb-2.5">
              <div className="flex items-center flex-wrap gap-2">
                <h3 className="text-base font-semibold">设置中心</h3>
                <span className="text-xs xq-text-muted">修改后实时生效，点击空白处即可关闭</span>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-1 rounded hover:bg-[var(--xq-bg-hover)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* 多引擎库管理（标准 UCI 协议 · 支持双擎并行对比） */}
            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-2">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <span className="font-semibold text-[0.8125rem] xq-text-primary">
                  多引擎库管理（标准 UCI 协议 · 支持双擎并行对比）
                </span>
                {onToggleCompareMode && (
                  <button
                    type="button"
                    onClick={onToggleCompareMode}
                    className={`px-2 py-0.5 rounded text-xs cursor-pointer ${
                      compareMode ? 'xq-btn-option-active' : 'xq-btn-option'
                    }`}
                  >
                    {compareMode ? '✓ 双擎对比已开启' : '开启双擎对比'}
                  </button>
                )}
              </div>

              <div className="space-y-1.5">
                {/* 主引擎 */}
                <div className="px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-surface)] flex items-center justify-between flex-wrap gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    {engineStatus === 'ready' ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-[var(--xq-accent-jade)] shrink-0" />
                    ) : (
                      <AlertTriangle className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                    )}
                    <span
                      className="font-semibold truncate"
                      title={engineFullName || engineLabel}
                    >
                      {engineStatus === 'ready'
                        ? engineLabel
                        : engineStatus === 'installing'
                        ? installProgressMessage || `正在安装引擎组件 (${installProgress}%)…`
                        : '未检测到本地引擎'}
                    </span>
                    <span className="px-1.5 py-0.2 rounded text-xs font-mono-tabular border xq-border xq-text-secondary shrink-0">
                      UCI
                    </span>
                    <span className="px-1.5 py-0.2 rounded text-xs font-bold bg-[var(--xq-accent-jade)] text-[#F4EFE2] shrink-0">
                      主擎
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {engineStatus === 'ready' ? (
                      <>
                        <button
                          type="button"
                          onClick={onPickLocalEngine}
                          className="px-2 py-0.5 rounded text-xs xq-btn-secondary flex items-center gap-1 cursor-pointer"
                        >
                          <FolderOpen className="w-3 h-3" />
                          <span>更换…</span>
                        </button>
                        <button
                          type="button"
                          onClick={onResetEngineMissing}
                          title="不删除本机文件，仅将状态标记为未安装（调试用）"
                          className="px-2 py-0.5 rounded text-xs xq-text-muted hover:xq-text-primary hover:bg-[var(--xq-bg-hover)] cursor-pointer"
                        >
                          标记未安装
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          disabled={engineStatus === 'installing'}
                          onClick={onInstallEngine}
                          className="px-2.5 py-0.5 rounded text-xs xq-btn-primary flex items-center gap-1 cursor-pointer disabled:opacity-40"
                        >
                          <Download className="w-3 h-3" />
                          <span>
                            {engineStatus === 'installing'
                              ? `安装中 ${installProgress}%`
                              : '一键下载 Pikafish'}
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={engineStatus === 'installing'}
                          onClick={onPickLocalEngine}
                          className="px-2 py-0.5 rounded text-xs xq-btn-secondary flex items-center gap-1 cursor-pointer disabled:opacity-40"
                        >
                          <FolderOpen className="w-3 h-3" />
                          <span>选择本地引擎</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* 副引擎（双擎对比用） */}
                <div className="px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-surface)] flex items-center justify-between flex-wrap gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    {secondaryEnginePath ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-[var(--xq-accent-azure)] shrink-0" />
                    ) : (
                      <AlertTriangle className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                    )}
                    <span
                      className="font-semibold truncate"
                      title={secondaryEnginePath || '未指定可执行文件'}
                    >
                      {secondaryEnginePath ? secondaryEngineName || '第二引擎' : '未指定（可选）'}
                    </span>
                    <span className="px-1.5 py-0.2 rounded text-xs font-mono-tabular border xq-border xq-text-secondary shrink-0">
                      UCI
                    </span>
                    <span className="px-1.5 py-0.2 rounded text-xs font-bold bg-[var(--xq-accent-azure)] text-[#F4EFE2] shrink-0">
                      副擎
                    </span>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onPickSecondaryEngine?.()}
                      className="px-2 py-0.5 rounded text-xs xq-btn-secondary flex items-center gap-1 cursor-pointer"
                    >
                      <FolderOpen className="w-3 h-3" />
                      <span>{secondaryEnginePath ? '更换…' : '选择…'}</span>
                    </button>
                    {secondaryEnginePath && (
                      <button
                        type="button"
                        onClick={() => onClearSecondaryEngine?.()}
                        className="px-2 py-0.5 rounded text-xs xq-text-muted hover:xq-text-primary hover:bg-[var(--xq-bg-hover)] cursor-pointer"
                      >
                        清除
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="text-xs xq-text-muted leading-relaxed">
                说明：本软件支持标准 UCI 协议象棋引擎。自动安装将配置{' '}
                <code className="px-1 py-0.2 rounded bg-[var(--xq-bg-elevated)] border xq-border font-mono-tabular text-[11px]">
                  engines/pikafish
                </code>{' '}
                与{' '}
                <code className="px-1 py-0.2 rounded bg-[var(--xq-bg-elevated)] border xq-border font-mono-tabular text-[11px]">
                  engines/pikafish.nnue
                </code>
                ；手动指定时请确保权重文件与引擎在同一文件夹下。副引擎仅用于「双擎对比」，可指定任意 UCI 引擎。
              </div>
            </div>

            {/* 外挂本地开局库 (.bin / .obk) 与可选云库开关（默认关闭） */}
            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-2.5">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center gap-2">
                  <HardDrive className="w-4 h-4 text-[var(--xq-accent-gold)] shrink-0" />
                  <span className="font-semibold text-[0.8125rem] xq-text-primary">
                    外挂开局库 (.bin / .obk) 与可选云库
                  </span>
                  <span className="px-1.5 py-0.5 rounded text-[11px] border xq-border xq-text-muted">
                    离线优先
                  </span>
                </div>

                {onMountExternalBookFiles && (
                  <label className="px-2.5 py-1 rounded-md border xq-border xq-elevated hover:bg-[var(--xq-bg-hover)] text-xs font-medium cursor-pointer inline-flex items-center gap-1 whitespace-nowrap">
                    <Upload className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                    <span>+ 挂载本地 .bin / .obk</span>
                    <input
                      type="file"
                      multiple
                      accept=".bin,.obk"
                      className="hidden"
                      onChange={async (e) => {
                        const files = e.target.files ? Array.from(e.target.files) : [];
                        e.target.value = '';
                        if (files.length === 0) return;
                        const res = await onMountExternalBookFiles(files);
                        if (res.errors.length > 0) {
                          setExtBookUploadNotice(res.errors[0]);
                        } else {
                          setExtBookUploadNotice(`已成功挂载 ${res.added} 份本地开局库`);
                        }
                      }}
                    />
                  </label>
                )}
              </div>

              {extBookUploadNotice && (
                <div className="text-xs text-[var(--xq-accent-gold)]">{extBookUploadNotice}</div>
              )}

              {externalBooks.length > 0 ? (
                <div className="space-y-1.5">
                  {externalBooks.map((bk) => (
                    <div
                      key={bk.id}
                      className="px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-surface)] flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold xq-text-primary truncate">{bk.fileName}</div>
                        <div className="text-[11px] xq-text-muted truncate font-mono-tabular">
                          {bk.summaryNote}
                        </div>
                      </div>
                      {onRemoveExternalBook && (
                        <button
                          type="button"
                          onClick={() => onRemoveExternalBook(bk.id)}
                          className="p-1 rounded border xq-border hover:bg-[var(--xq-accent-crimson)]/15 hover:text-[var(--xq-accent-crimson)] xq-text-muted cursor-pointer shrink-0"
                          title="卸载该外挂开局库"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs xq-text-muted leading-relaxed">
                  支持导入您本地收集的 Polyglot `.bin` 或未加密 `.obk` 开局库，在「定式参考 → 外挂库」页签进行 Zobrist 离线检索（不捆绑三方库）。
                </p>
              )}

              {onChangeCloudBookEnabled && (
                <div className="pt-2 border-t xq-border space-y-2">
                  <label className="flex items-center justify-between gap-3 cursor-pointer">
                    <div className="flex items-center gap-2 min-w-0">
                      <Cloud className="w-3.5 h-3.5 text-[var(--xq-accent-jade)] shrink-0" />
                      <div className="min-w-0">
                        <div className="font-semibold text-xs xq-text-primary">
                          启用公开云库只读参考（默认关闭）
                        </div>
                        <div className="text-[11px] xq-text-muted">
                          仅在打开「定式参考 → 云库」时按需请求当前 FEN 推荐着法；断网时本地库 100% 独立运行
                        </div>
                      </div>
                    </div>
                    <input
                      type="checkbox"
                      checked={cloudBookEnabled}
                      onChange={(e) => onChangeCloudBookEnabled(e.target.checked)}
                      className="w-4 h-4 accent-[var(--xq-accent-primary)] shrink-0"
                    />
                  </label>

                  {cloudBookEnabled && onChangeCloudBookEndpoint && (
                    <div className="flex items-center gap-2 text-xs">
                      <span className="xq-text-muted shrink-0">云库端点：</span>
                      <input
                        type="url"
                        value={cloudBookEndpoint}
                        onChange={(e) => onChangeCloudBookEndpoint(e.target.value)}
                        placeholder={DEFAULT_CLOUD_BOOK_ENDPOINT}
                        className="flex-1 min-w-0 px-2.5 py-1 rounded border xq-border bg-[var(--xq-bg-surface)] text-xs font-mono-tabular focus:outline-none"
                      />
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* 第一部分：外观与棋具 */}
            <div className="grid grid-cols-2 gap-3">
              <div className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-xs xq-text-secondary">
                    界面主题（与顶栏按钮同步）
                  </span>
                  <span className="text-xs xq-text-muted">低蓝光防眩校准</span>
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: 'dark', label: '深色夜案' },
                      { id: 'light', label: '清朗浅色' },
                      { id: 'eyecare', label: '温润护眼' },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onChangeAppTheme(item.id)}
                      className={`py-1.5 rounded-md text-xs cursor-pointer whitespace-nowrap ${
                        appTheme === item.id ? 'xq-btn-option-active' : 'xq-btn-option'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
                <div className="font-semibold text-xs xq-text-secondary">棋子字形</div>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => onChangeUseTraditionalChar(false)}
                    className={`py-1.5 rounded-md text-xs cursor-pointer ${
                      !useTraditionalChar ? 'xq-btn-option-active' : 'xq-btn-option'
                    }`}
                  >
                    标准简体 (车马炮)
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeUseTraditionalChar(true)}
                    className={`py-1.5 rounded-md text-xs cursor-pointer ${
                      useTraditionalChar ? 'xq-btn-option-active' : 'xq-btn-option'
                    }`}
                  >
                    传统繁体 (俥傌炮)
                  </button>
                </div>
              </div>

              <div className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
                <div className="font-semibold text-xs xq-text-secondary">棋盘材质样式</div>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: 'xuan-rosewood', label: '宣纸紫檀' },
                      { id: 'imperial-lacquer', label: '深色黑金' },
                      { id: 'song-celadon', label: '宋韵青瓷' },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onChangeBoardTheme(item.id)}
                      className={`py-1.5 rounded-md text-xs cursor-pointer ${
                        boardTheme === item.id ? 'xq-btn-option-active' : 'xq-btn-option'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
                <div className="font-semibold text-xs xq-text-secondary">棋子工艺样式</div>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: 'boxwood-ebony', label: '黄杨乌木' },
                      { id: 'ebony-gilt', label: '乌木描金' },
                      { id: 'mutton-jade', label: '温润白玉' },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => onChangeCraftStyle(item.id)}
                      className={`py-1.5 rounded-md text-xs cursor-pointer ${
                        craftStyle === item.id ? 'xq-btn-option-active' : 'xq-btn-option'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* 第二部分：引擎核心算力配置 */}
            <div className="grid grid-cols-2 gap-3">
              <div className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
                <div className="font-semibold text-xs xq-text-secondary">
                  候选变例 (MultiPV) 与计算深度
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <div className="grid grid-cols-3 gap-1">
                    {([1, 2, 3] as const).map((cnt) => (
                      <button
                        key={`mpv-${cnt}`}
                        type="button"
                        onClick={() => onChangeMultiPvCount(cnt)}
                        className={`py-1 rounded-md text-xs font-mono-tabular cursor-pointer ${
                          multiPvCount === cnt ? 'xq-btn-option-active' : 'xq-btn-option'
                        }`}
                      >
                        {cnt}变
                      </button>
                    ))}
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {([18, 24, 30] as const).map((d) => (
                      <button
                        key={`depth-${d}`}
                        type="button"
                        onClick={() => onChangeEngineDepth(d)}
                        className={`py-1 rounded-md text-xs font-mono-tabular cursor-pointer ${
                          engineDepth === d ? 'xq-btn-option-active' : 'xq-btn-option'
                        }`}
                      >
                        {d}层
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
                <div className="font-semibold text-xs xq-text-secondary">
                  引擎算力分配（CPU 线程 / Hash 内存）
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <div className="grid grid-cols-4 gap-1">
                    {(
                      [
                        { value: '', label: '自动' },
                        { value: '4', label: '4' },
                        { value: '8', label: '8' },
                        { value: '16', label: '16' },
                      ] as Array<{ value: string; label: string }>
                    )
                      .concat(
                        threads && !['', '4', '8', '16'].includes(threads)
                          ? [{ value: threads, label: threads }]
                          : []
                      )
                      .map((opt) => (
                        <button
                          key={`threads-${opt.value || 'auto'}`}
                          type="button"
                          onClick={() => onChangeThreads?.(opt.value)}
                          className={`py-1 rounded-md text-xs font-mono-tabular cursor-pointer ${
                            threads === opt.value ? 'xq-btn-option-active' : 'xq-btn-option'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                  </div>
                  <div className="grid grid-cols-4 gap-1">
                    {(
                      [
                        { value: '', label: '自动' },
                        { value: '256', label: '256M' },
                        { value: '512', label: '512M' },
                        { value: '1024', label: '1G' },
                      ] as Array<{ value: string; label: string }>
                    )
                      .concat(
                        hashMb && !['', '256', '512', '1024'].includes(hashMb)
                          ? [{ value: hashMb, label: hashMb }]
                          : []
                      )
                      .map((opt) => (
                        <button
                          key={`hash-${opt.value || 'auto'}`}
                          type="button"
                          onClick={() => onChangeHashMb?.(opt.value)}
                          className={`py-1 rounded-md text-xs font-mono-tabular cursor-pointer ${
                            hashMb === opt.value ? 'xq-btn-option-active' : 'xq-btn-option'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                  </div>
                </div>
              </div>
            </div>

            {/* 第三部分：字号、路数坐标与音效 */}
            <div className="space-y-2.5">
              <div className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-semibold text-xs xq-text-secondary">界面字号</span>
                  <span className="text-[11px] xq-text-muted">
                    仅放大文字与控件，棋盘自动铺满可用空间
                  </span>
                </div>
                <div className="flex items-center flex-wrap gap-1.5">
                  {(
                    [
                      { id: 'standard', label: '标准 100%' },
                      { id: 'large', label: '大 112%' },
                      { id: 'xlarge', label: '特大 125%' },
                    ] as const
                  ).map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => onChangeFontScale(s.id)}
                      className={`px-2.5 py-1 rounded-md text-xs cursor-pointer whitespace-nowrap ${
                        fontScale === s.id ? 'xq-btn-option-active' : 'xq-btn-option'
                      }`}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-between cursor-pointer">
                  <span className="font-semibold text-xs xq-text-secondary">
                    棋盘路数坐标 (九~一 / 1~9)
                  </span>
                  <input
                    type="checkbox"
                    checked={showBoardCoordinates}
                    onChange={(e) => onChangeShowBoardCoordinates(e.target.checked)}
                    className="w-4 h-4 accent-[var(--xq-accent-primary)]"
                  />
                </label>

                <label className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-between cursor-pointer">
                  <span className="font-semibold text-xs xq-text-secondary">落子木纹音效</span>
                  <input
                    type="checkbox"
                    checked={soundEnabled}
                    onChange={(e) => onChangeSoundEnabled(e.target.checked)}
                    className="w-4 h-4 accent-[var(--xq-accent-primary)]"
                  />
                </label>
              </div>
            </div>

            {/* 底部内嵌关于栏 + 完成按钮 */}
            <div className="pt-2.5 border-t xq-border flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center flex-wrap gap-2 text-xs xq-text-muted">
                <Info className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                <span>
                  关于：象棋X Desktop v{appVersion}
                  {updateCheckMessage ? ` · ${updateCheckMessage}` : ''}
                </span>
                <span>·</span>
                <button
                  type="button"
                  onClick={() => {
                    setUpdateCheckStatus('checking');
                    setUpdateCheckMessage('');
                    void (async () => {
                      try {
                        const r = await checkAppUpdate();
                        if (r.hasUpdate) {
                          setUpdateCheckStatus('message');
                          setUpdateCheckMessage(`有新版本 ${r.latest ?? ''}`);
                        } else if (r.status === 'unconfigured') {
                          setUpdateCheckStatus('message');
                          setUpdateCheckMessage(r.message || '更新检查暂未配置');
                        } else {
                          setUpdateCheckStatus('latest');
                          setUpdateCheckMessage('');
                        }
                      } catch (e) {
                        setUpdateCheckStatus('message');
                        setUpdateCheckMessage(String(e).replace(/^Error:\s*/, ''));
                      }
                    })();
                  }}
                  className="text-[var(--xq-accent-gold)] font-medium hover:underline flex items-center gap-1 cursor-pointer"
                >
                  {updateCheckStatus === 'checking' && (
                    <RefreshCw className="w-3 h-3 animate-spin" />
                  )}
                  <span>
                    {updateCheckStatus === 'latest'
                      ? '✓ 已是最新版本'
                      : updateCheckStatus === 'checking'
                      ? '正在检查…'
                      : '检查更新'}
                  </span>
                </button>
              </div>

              <button
                type="button"
                onClick={onClose}
                className="px-4 py-1.5 rounded-md xq-btn-primary text-[0.8125rem] cursor-pointer shrink-0"
              >
                完成
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
