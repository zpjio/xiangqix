import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  BookmarkPlus,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileCode2,
  FolderOpen,
  Image as ImageIcon,
  Info,
  Link2,
  RefreshCw,
  Search,
  Share2,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  ActiveModalId,
  AppTheme,
  BoardAnnotationSnapshot,
  BoardTheme,
  Camp,
  EngineInstallStatus,
  ExternalConnectState,
  FontScale,
  GameMetadata,
  LibraryGameItem,
  LibraryBackupImportStrategy,
  MoveRecord,
  ParsedImportSession,
  Piece,
  PieceCraftStyle,
  WorkspaceMode,
} from '../types/xiangqi';
import {
  buildShareUrl,
  copyBattleReportPngToClipboard,
  downloadBattleReportPng,
  exportBattleReportPngDataUrl,
} from '../utils/shareExport';
import { INITIAL_FEN, downloadTextFile, formatGameToPgn, formatGameToWechatText, parsePgnTextToSession, sanitizeExportFilename } from '../utils/xiangqiRules';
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
  exportCurrentPieces?: Piece[];
  exportCurrentTurn?: Camp;
  exportCurrentPly?: number;
  exportFlipped?: boolean;
  exportAnnotations?: BoardAnnotationSnapshot;
  metadata: GameMetadata;
  libraryGames: LibraryGameItem[];
  onClose: () => void;
  onSwitchWorkspace: (ws: WorkspaceMode) => void;
  onOpenModal: (
    id: ActiveModalId,
    opts?: { importMode?: 'fen-pgn' | 'image'; ioTab?: 'import' | 'export' }
  ) => void;
  onApplyFen: (fen: string) => boolean;
  onApplyPgn: (text: string) => Promise<boolean>;
  /** Apply a parsed .pgn/.xqf/.fen session (from the local file drop zone). */
  onApplyParsedImportSession?: (session: ParsedImportSession) => void;
  /** Restore a JSON library backup into the Rust/SQLite library. */
  onRestoreLibraryBackup?: (
    games: LibraryGameItem[],
    strategy: LibraryBackupImportStrategy
  ) => Promise<{ addedCount: number; updatedCount: number }>;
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
  onPullConnectMove?: () => Promise<string>;
}

export const DialogsModalSuite: React.FC<DialogsModalSuiteProps> = React.memo(({
  activeModal,
  importTab = 'fen-pgn',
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
  exportCurrentPieces,
  exportCurrentTurn = 'red',
  exportCurrentPly,
  exportFlipped = false,
  exportAnnotations,
  metadata,
  libraryGames,
  onClose,
  onSwitchWorkspace,
  onOpenModal,
  onApplyFen,
  onApplyPgn,
  onApplyParsedImportSession,
  onRestoreLibraryBackup,
  ioTab = 'import',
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
  onPullConnectMove,
}) => {
  const [cmdQuery, setCmdQuery] = useState('');
  const [importMode, setImportMode] = useState<'fen-pgn' | 'image'>('fen-pgn');
  const [fenInput, setFenInput] = useState(currentFen);
  const [pgnInput, setPgnInput] = useState(currentPgn);
  const [fenError, setFenError] = useState<string | null>(null);
  const [copiedFen, setCopiedFen] = useState(false);
  const [copiedShareUrl, setCopiedShareUrl] = useState(false);
  const [pngCopyStatus, setPngCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');

  // 图片识别状态
  const [imgTurn, setImgTurn] = useState<Camp>('red');
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [imgPath, setImgPath] = useState<string>('');
  const [imgBase64, setImgBase64] = useState<string | null>(null);
  const [imgBusy, setImgBusy] = useState(false);
  const [imgError, setImgError] = useState('');
  const [ocrPlatforms, setOcrPlatforms] = useState<ConnectPlatformDto[]>([]);
  const [ocrPlatformId, setOcrPlatformId] = useState('tiantian_pc');
  const [appVersion, setAppVersion] = useState('1.0.0');

  // 棋谱库与元数据编辑状态
  const [metaDraft, setMetaDraft] = useState<GameMetadata>(metadata);
  const [libCategory, setLibCategory] = useState<'all' | 'favorite' | 'master' | 'ancient' | 'user'>('all');
  const [libSearch, setLibSearch] = useState('');
  const [libResult, setLibResult] = useState<'all' | string>('all');
  const [libSort, setLibSort] = useState<'default' | 'date-desc' | 'plies-desc' | 'accuracy-desc'>('default');
  const [libSaveToast, setLibSaveToast] = useState(false);
  const [ioPage, setIoPage] = useState<'import' | 'export'>('import');
  const [exportFormat, setExportFormat] = useState<'pgn' | 'wechat'>('pgn');
  const [copiedExportText, setCopiedExportText] = useState(false);
  const [annotateExport, setAnnotateExport] = useState(false);
  const [classifyNote, setClassifyNote] = useState('');
  /** Local file import: 明文 XQF session waiting for user confirmation. */
  const [pendingXqfSession, setPendingXqfSession] = useState<ParsedImportSession | null>(null);
  /** Local file import: JSON library backup detected inside the import modal. */
  const [pendingBackupFromImport, setPendingBackupFromImport] = useState<{
    games: LibraryGameItem[];
    fileName: string;
  } | null>(null);
  /** Library modal: JSON backup waiting for merge/replace choice. */
  const [pendingLibBackup, setPendingLibBackup] = useState<{
    games: LibraryGameItem[];
    fileName: string;
  } | null>(null);
  const [libBackupNotice, setLibBackupNotice] = useState<string | null>(null);
  const [isFileDragging, setIsFileDragging] = useState(false);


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
    setFenInput(currentFen);
    setPgnInput(currentPgn);
    setMetaDraft(metadata);
  }, [currentFen, currentPgn, metadata, activeModal]);

  useEffect(() => {
    if (activeModal === 'fen-pgn') {
      setImportMode(importTab);
      setIoPage(ioTab);
      setCopiedFen(false);
      setCopiedExportText(false);
      setCopiedShareUrl(false);
      setPngCopyStatus('idle');
    }
  }, [activeModal, importTab, ioTab]);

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
      return;
    }
    if (outcome.rawText) {
      setPgnInput(outcome.rawText);
      const fenMatch = outcome.rawText.match(/\[FEN\s+"([^"]+)"\]/i);
      setFenInput(fenMatch?.[1] || '');
    }
  }, []);

  useEffect(() => {
    if (activeModal === 'library') {
      setPendingLibBackup(null);
      setLibBackupNotice(null);
    }
  }, [activeModal]);

  useEffect(() => {
    if (activeModal === 'fen-pgn' || activeModal === 'settings') {
      void connectListPlatforms().then((list) => {
        setOcrPlatforms(list);
        if (list[0]) setOcrPlatformId((prev) => prev || list[0].id);
      });
    }
    if (activeModal === 'settings') {
      void getAppVersion().then(setAppVersion);
    }
  }, [activeModal]);

  // 分享与导出派生数据（须位于 if (!activeModal) return null 之前的 Hook 区）
  const effectiveExportBaseFen = baseFen || currentFen || INITIAL_FEN;
  const effectiveExportPly = exportCurrentPly ?? moves.length;
  const effectiveAnnotations: BoardAnnotationSnapshot = exportAnnotations || {
    arrows: [],
    circles: [],
  };

  const shareDirectUrl = useMemo(() => {
    if (activeModal !== 'fen-pgn' || ioPage !== 'export') return '';
    return buildShareUrl({
      baseFen: effectiveExportBaseFen,
      moves,
      currentPly: effectiveExportPly,
      flipped: exportFlipped,
      metadata,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeModal, ioPage, effectiveExportBaseFen, moves, effectiveExportPly, exportFlipped, metadata]);

  const battlePosterOptions = useMemo(() => {
    if (activeModal !== 'fen-pgn' || ioPage !== 'export' || !exportCurrentPieces) {
      return null;
    }
    const lastMoveAtPly = effectiveExportPly > 0 ? moves[effectiveExportPly - 1] || null : null;
    return {
      pieces: exportCurrentPieces,
      turn: exportCurrentTurn,
      lastMove: lastMoveAtPly,
      currentPly: effectiveExportPly,
      totalPlies: moves.length,
      metadata,
      boardTheme,
      appTheme,
      craftStyle,
      useTraditionalChar,
      showCoordinates: showBoardCoordinates,
      flipped: exportFlipped,
      annotations: effectiveAnnotations,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeModal,
    ioPage,
    exportCurrentPieces,
    exportCurrentTurn,
    effectiveExportPly,
    moves,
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

  if (!activeModal) return null;

  const commands: { id: string; label: string; shortcut?: string; action: () => void }[] = [
    {
      id: 'cmd-study',
      label: '切换至「复盘分析」',
      action: () => {
        onSwitchWorkspace('study');
        onClose();
      },
    },
    {
      id: 'cmd-challenge',
      label: '进入「残局题库」（七星聚会 / 野马操田）',
      action: () => {
        onSwitchWorkspace('challenge');
        onClose();
      },
    },
    {
      id: 'cmd-play',
      label: '开启「人机 / 双人对弈」（自选执红/执黑 · 本地面对面）',
      action: () => {
        onSwitchWorkspace('play');
        onClose();
      },
    },
    {
      id: 'cmd-setup',
      label: '打开「自由摆子」摆设自定义局面',
      action: () => {
        onSwitchWorkspace('setup');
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
      label: '分析本局（退出人机后棋谱分析）',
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
      id: 'cmd-image-board',
      label: '从图片识别导入局面（截图识谱）',
      action: () => {
        onOpenModal('fen-pgn', { importMode: 'image' });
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
      id: 'cmd-game-info',
      label: '编辑对局信息（红黑棋手 / 赛事 / 开局）',
      action: () => {
        onOpenModal('game-info');
      },
    },
    {
      id: 'cmd-connect',
      label: '连线外部平台同步观棋分析（天天/JJ象棋）',
      action: () => {
        onOpenModal('connect');
      },
    },
    {
      id: 'cmd-hint',
      label: '请求引擎「支招」',
      action: () => {
        onTriggerHint();
        onClose();
      },
    },
    {
      id: 'cmd-theme',
      label: '切换深浅外观主题',
      action: () => {
        onChangeAppTheme(appTheme === 'dark' ? 'light' : appTheme === 'light' ? 'eyecare' : 'dark');
        onClose();
      },
    },
    {
      id: 'cmd-board-coords',
      label: showBoardCoordinates ? '隐藏棋盘路数坐标 (九~一 / 1~9)' : '显示棋盘路数坐标 (九~一 / 1~9)',
      shortcut: 'N',
      action: () => {
        onChangeShowBoardCoordinates(!showBoardCoordinates);
        onClose();
      },
    },
  ];

  const filteredCommands = commands.filter((c) =>
    c.label.toLowerCase().includes(cmdQuery.trim().toLowerCase())
  );

  const filteredLibrary = libraryGames.filter((g) => {
    if (libCategory === 'favorite' && !g.isFavorite) return false;
    if (libCategory === 'master' && g.category !== 'master') return false;
    if (libCategory === 'ancient' && g.category !== 'ancient') return false;
    if (libCategory === 'user' && g.category !== 'user' && g.category !== 'recent') return false;
    if (libResult !== 'all' && g.result !== libResult) return false;
    if (libSearch.trim()) {
      const q = libSearch.trim().toLowerCase();
      return (
        g.redPlayer.toLowerCase().includes(q) ||
        g.blackPlayer.toLowerCase().includes(q) ||
        g.event.toLowerCase().includes(q) ||
        g.opening.toLowerCase().includes(q)
      );
    }
    return true;
  }).slice().sort((a, b) => {
    if (libSort === 'date-desc') return b.date.localeCompare(a.date);
    if (libSort === 'plies-desc') return b.pliesCount - a.pliesCount;
    if (libSort === 'accuracy-desc') {
      return (b.accuracyRed + b.accuracyBlack) - (a.accuracyRed + a.accuracyBlack);
    }
    return 0;
  });
  // 当前筛选下的胜负分布（汇总条用）
  const filteredOutcomeCounts = filteredLibrary.reduce(
    (acc, g) => {
      if (g.result === '红胜') acc.red += 1;
      else if (g.result === '黑胜') acc.black += 1;
      else if (g.result === '和棋') acc.draw += 1;
      return acc;
    },
    { red: 0, black: 0, draw: 0 }
  );
  // 导出预览文本（随格式与批注开关联动）
  const exportPreviewText =
    exportFormat === 'wechat'
      ? formatGameToWechatText(metadata, moves, baseFen)
      : formatGameToPgn(metadata, moves, baseFen, annotateExport);
  // 导入区 PGN 同步预检（识别到手数时给出绿色提示）。
  // 注意：位于 if (!activeModal) return null 之后，不能使用任何 Hook。
  let parsedPgnCount = 0;
  if (/\b1\.\s/.test(pgnInput) || /\[FEN\s+"/i.test(pgnInput)) {
    try {
      parsedPgnCount =
        parsePgnTextToSession(pgnInput, fenInput || undefined)?.moves.length ?? 0;
    } catch {
      parsedPgnCount = 0;
    }
  }

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 transition-colors duration-150"
      style={{
        backgroundColor:
          activeModal === 'settings' ? 'rgba(0, 0, 0, 0.14)' : 'var(--xq-bg-backdrop)',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl rounded-xl border xq-elevated shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150"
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
                  placeholder="输入指令搜索（如：图片识别、连线、残局题库、人机对弈、支招…）"
                  autoFocus
                  className="w-full bg-transparent text-xs focus:outline-none"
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

            <div className="space-y-1 max-h-72 overflow-y-auto">
              {filteredCommands.map((cmd, idx) => (
                <button
                  key={cmd.id}
                  type="button"
                  onClick={cmd.action}
                  className={`w-full px-3 py-2 rounded-lg text-left text-xs transition-colors cursor-pointer flex items-center gap-2 ${
                    idx === 0
                      ? 'bg-[var(--xq-bg-active)] font-medium'
                      : 'hover:bg-[var(--xq-bg-hover)]'
                  }`}
                >
                  <span>{cmd.label}</span>
                  {cmd.shortcut && (
                    <kbd className="ml-auto px-1.5 py-0.5 rounded border xq-border text-[0.625rem] font-mono-tabular xq-text-muted">
                      {cmd.shortcut}
                    </kbd>
                  )}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* ==================== 2. 棋谱库（含我的收藏闭环） ==================== */}
        {activeModal === 'library' && (
          <div className="p-5 space-y-3.5">
            <div className="flex items-center justify-between border-b xq-border pb-3 gap-3">
              <h3 className="text-base font-semibold whitespace-nowrap">
                棋谱库
                <span className="ml-1.5 text-xs font-mono-tabular font-normal xq-text-muted">
                  共 {libraryGames.length} 局
                </span>
              </h3>

              <div className="flex items-center flex-wrap gap-2 shrink-0">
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
                        ? '已保存到棋谱库'
                        : isExistingUserSave
                          ? '更新当前存局'
                          : '保存当前对局入库'}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onClose}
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
                    className="px-2.5 py-1 rounded xq-btn-primary cursor-pointer"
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
                    className="px-2.5 py-1 rounded xq-btn-danger cursor-pointer"
                  >
                    覆盖当前库
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingLibBackup(null)}
                    className="px-2 py-1 rounded xq-btn-secondary cursor-pointer"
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

            {/* 双库分工提示条 + 跳转开局研习 */}
            <div className="px-3 py-1.5 rounded-md bg-[var(--xq-bg-canvas)] border xq-border flex items-center justify-between flex-wrap gap-2 text-xs xq-text-muted">
              <span className="min-w-0 truncate">
                棋谱库收录整局名局与自存复盘 · 按盘面查定式胜率或练布局请前往「开局研习」
              </span>
              <button
                type="button"
                onClick={() => {
                  onSwitchWorkspace('opening');
                  onClose();
                }}
                className="text-[var(--xq-accent-gold)] font-medium hover:underline cursor-pointer whitespace-nowrap shrink-0"
              >
                打开开局研习 →
              </button>
            </div>

            {/* 分类计数 Tabs */}
            <div className="flex items-center gap-1.5 text-[0.8125rem] overflow-x-auto no-scrollbar">
              {(
                [
                  { id: 'all', label: `全部 (${libraryGames.length})` },
                  {
                    id: 'favorite',
                    label: `★ 我的收藏 (${libraryGames.filter((g) => g.isFavorite).length})`,
                  },
                  { id: 'master', label: `现代名局 (${libraryGames.filter((g) => g.category === 'master').length})` },
                  { id: 'ancient', label: `古谱名局 (${libraryGames.filter((g) => g.category === 'ancient').length})` },
                  { id: 'user', label: `自存对局 (${libraryGames.filter((g) => g.category === 'user' || g.category === 'recent').length})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setLibCategory(tab.id)}
                  className={`px-2.5 py-1 rounded-md cursor-pointer whitespace-nowrap font-mono-tabular ${
                    libCategory === tab.id ? 'xq-btn-option-active' : 'xq-btn-option'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* 搜索 + 赛果筛选 + 排序 */}
            <div className="flex items-center flex-wrap gap-2 text-[0.8125rem]">
              <div className="relative flex-1 min-w-[12rem]">
                <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 xq-text-muted" />
                <input
                  type="text"
                  value={libSearch}
                  onChange={(e) => setLibSearch(e.target.value)}
                  placeholder="搜索棋手、赛事、开局体系…"
                  className="w-full pl-8 pr-3 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)]"
                />
              </div>

              <div className="w-[7.5rem] shrink-0">
                <ThemeSelect
                  ariaLabel="按赛果筛选"
                  value={libResult}
                  onChange={setLibResult}
                  triggerClassName="px-2.5 py-1.5"
                  menuMinWidthClass="min-w-[8rem]"
                  options={[
                    { value: 'all', label: '全部赛果' },
                    { value: '红胜', label: '红胜' },
                    { value: '黑胜', label: '黑胜' },
                    { value: '和棋', label: '和棋' },
                    { value: '进行中', label: '进行中' },
                  ]}
                />
              </div>

              <div className="w-[8rem] shrink-0">
                <ThemeSelect
                  ariaLabel="排序方式"
                  value={libSort}
                  onChange={setLibSort}
                  menuAlign="right"
                  triggerClassName="px-2.5 py-1.5"
                  menuMinWidthClass="min-w-[8.5rem]"
                  options={[
                    { value: 'default', label: '默认排序' },
                    { value: 'date-desc', label: '最新日期' },
                    { value: 'plies-desc', label: '手数最多' },
                    { value: 'accuracy-desc', label: '精准度最高' },
                  ]}
                />
              </div>
            </div>

            {/* 当前筛选数量与胜负分布汇总条 */}
            <div className="flex items-center justify-between text-xs xq-text-muted px-0.5 font-mono-tabular">
              <span>
                命中 {filteredLibrary.length} 局 · 红胜 {filteredOutcomeCounts.red} · 黑胜{' '}
                {filteredOutcomeCounts.black} · 和棋 {filteredOutcomeCounts.draw}
              </span>
              {(libSearch || libCategory !== 'all' || libResult !== 'all' || libSort !== 'default') && (
                <button
                  type="button"
                  onClick={() => {
                    setLibSearch('');
                    setLibCategory('all');
                    setLibResult('all');
                    setLibSort('default');
                  }}
                  className="text-[var(--xq-accent-gold)] hover:underline cursor-pointer"
                >
                  重置筛选
                </button>
              )}
            </div>

            <div className="space-y-2 max-h-64 overflow-y-auto no-scrollbar">
              {filteredLibrary.length === 0 ? (
                <div className="py-8 text-center text-[0.8125rem] xq-text-muted">
                  暂无匹配棋谱（可点击右上角「保存当前对局入库」或在棋谱栏点击「存局」）
                </div>
              ) : (
                filteredLibrary.map((game) => (
                  <div
                    key={game.id}
                    className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] hover:bg-[var(--xq-bg-hover)] flex items-center justify-between gap-3 transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center flex-wrap gap-x-2 gap-y-0.5 text-[0.8125rem]">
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
                        <span className="font-mono-tabular text-xs xq-text-secondary whitespace-nowrap">
                          {game.pliesCount}手
                        </span>
                        <span className="xq-text-muted">·</span>
                        <span className="font-mono-tabular text-xs text-[var(--xq-accent-jade)] whitespace-nowrap">
                          {game.accuracyRed > 0 ? `${game.accuracyRed}%` : '—'} /{' '}
                          {game.accuracyBlack > 0 ? `${game.accuracyBlack}%` : '—'}
                        </span>
                      </div>
                      <div className="text-xs xq-text-muted mt-0.5 truncate">
                        {game.opening} · {game.event} ({game.date})
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => onToggleLibraryFavorite(game.id)}
                        title={game.isFavorite ? '取消收藏' : '加入收藏'}
                        className="p-1.5 rounded-md xq-btn-secondary cursor-pointer"
                      >
                        <Star
                          className={`w-3.5 h-3.5 ${
                            game.isFavorite
                              ? 'fill-[var(--xq-accent-gold)] text-[var(--xq-accent-gold)]'
                              : 'xq-text-muted'
                          }`}
                        />
                      </button>
                      {onDownloadLibraryPgn && (
                        <button
                          type="button"
                          onClick={() => onDownloadLibraryPgn(game.id)}
                          title="下载标准 .pgn 棋谱文件"
                          className="p-1.5 rounded-md xq-btn-secondary cursor-pointer"
                        >
                          <ArrowUpFromLine className="w-3.5 h-3.5 opacity-85" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          onLoadLibraryGame(game);
                          onClose();
                        }}
                        className="px-3 py-1 rounded-md xq-btn-primary text-[0.8125rem] cursor-pointer whitespace-nowrap"
                      >
                        载入棋谱
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteLibraryGame(game.id)}
                        className="p-1.5 rounded-md xq-btn-danger cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {/* ==================== 3. 导入 / 棋谱（FEN + PGN + 图片识别二合一弹窗） ==================== */}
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
                    ? '支持粘贴 FEN、中文纵线 PGN 棋谱或截图识盘，确认后自动载入「复盘分析」'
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
                      <span className="text-xs xq-text-muted font-mono-tabular">
                        1080×1400
                      </span>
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
                        ? `已收录 ${effectiveAnnotations.arrows.length + effectiveAnnotations.circles.length} 处手绘标注、路数坐标与红黑对局信息`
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

                    {/* 3. 完整棋谱导出（标准 PGN / 微信纯中文文本 + 可选评分批注） */}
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

                        <label className="flex items-center gap-1.5 cursor-pointer xq-text-secondary select-none text-xs">
                          <input
                            type="checkbox"
                            checked={annotateExport}
                            onChange={(e) => setAnnotateExport(e.target.checked)}
                            className="w-3.5 h-3.5 accent-[var(--xq-accent-primary)] cursor-pointer"
                          />
                          <span>附带引擎评分（手写批注默认保留）</span>
                        </label>
                      </div>

                      <textarea
                        rows={5}
                        readOnly
                        value={exportPreviewText}
                        onFocus={(e) => e.currentTarget.select()}
                        className="w-full p-2.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)] font-mono-tabular text-xs leading-relaxed"
                      />

                      <div className="text-xs xq-text-muted font-mono-tabular">
                        {moves.length > 0
                          ? `已包含起始基准 [FEN] 与全盘 ${moves.length} 手着法 · 可无损重导`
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
                          `${metadata.redPlayer}_vs_${metadata.blackPlayer}_${metadata.opening || 'xiangqi'}`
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
                        自动识别 UTF-8 与 GB18030 中文编码，支持明文象棋演播室 XQF 主变直读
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
                        共 {pendingXqfSession.moves.length} 手合法着法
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
                        setPendingXqfSession(null);
                        setFenError(null);
                      }}
                      placeholder="粘贴 FEN 编码串（例如 rnbakabnr/9/... w - - 0 1）"
                      className="flex-1 min-w-[14rem] px-3 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)] font-mono-tabular text-xs"
                    />
                    {(fenInput || pgnInput) && (
                      <button
                        type="button"
                        onClick={() => {
                          setFenInput('');
                          setPgnInput('');
                          setPendingXqfSession(null);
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
                      2. 或粘贴完整 PGN 文本（支持中文纵线着法与 [FEN] 残局头）
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setPgnInput(currentPgn);
                        setFenError(null);
                      }}
                      className="text-xs xq-text-muted hover:text-[var(--xq-accent-gold)] cursor-pointer"
                    >
                      载入当前文本模板
                    </button>
                  </div>
                  <textarea
                    rows={5}
                    value={pgnInput}
                    onChange={(e) => {
                      setPgnInput(e.target.value);
                      setPendingXqfSession(null);
                      setFenError(null);
                      const fenMatch = e.target.value.match(/\[FEN\s+"([^"]+)"\]/i);
                      if (fenMatch?.[1]) {
                        setFenInput(fenMatch[1]);
                      }
                    }}
                    placeholder="粘贴完整 PGN 文本（含中文纵线着法如 1. 炮二平五 马8进7 2. 马二进三 车9平8）"
                    className="w-full p-2.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)] font-mono-tabular text-xs leading-relaxed"
                  />
                  {parsedPgnCount > 0 && (
                    <div className="text-xs text-[var(--xq-accent-jade)] font-mono-tabular">
                      已识别 PGN 棋谱：共 {parsedPgnCount} 手合法着法，将完整还原并导入至「复盘分析」
                    </div>
                  )}
                </div>

                {fenError && (
                  <div className="p-2 rounded-md xq-btn-danger text-xs">
                    {fenError}
                  </div>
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
                            /\[Game\b/i.test(pgnInput) ||
                            /\b1\.\s/.test(pgnInput) ||
                            /\[FEN\s+"/i.test(pgnInput);
                          if (pgnLooksLikeGame && pgnInput.trim().length > 20) {
                            const ok = await onApplyPgn(pgnInput);
                            if (!ok) {
                              setFenError('PGN 解析失败：请检查着法或改用 FEN 载入');
                              return;
                            }
                            onClose();
                            return;
                          }
                          if (!fenInput.trim()) {
                            setFenError('请先粘贴有效的 FEN 局面或 PGN 棋谱文本');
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
                      {pendingXqfSession ? '导入 XQF 至复盘分析' : '导入至复盘分析'}
                    </button>
                  </div>
                </div>
                </div>
                ) : (
              /* 图片识别局面（极简一键识图：拖入/粘贴/选图 + 红黑先行 + 载入） */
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
                <p className="xq-text-muted">
                  仅支持客户端截图（本地模板匹配）。
                </p>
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
                {classifyNote ? <p className="text-xs xq-text-secondary break-all">{classifyNote}</p> : null}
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
                            // Percent shown only when the host could derive it
                            // from template SAD; never invented.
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
              <h3 className="text-[15px] font-semibold">编辑对局信息</h3>
              <button
                type="button"
                onClick={onClose}
                className="p-1 rounded hover:bg-[var(--xq-bg-hover)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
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

            <div className="flex justify-end gap-2 pt-3 border-t xq-border text-xs">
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

        {/* ==================== 6. 单页一屏设置（引擎安装管理 + 外观 + 引擎算力 + 底栏关于） ==================== */}
        {activeModal === 'settings' && (
          <div className="p-5 space-y-3 text-[13px]">
            <div className="flex items-center justify-between border-b xq-border pb-2.5">
              <div className="flex items-center gap-2">
                <h3 className="text-[15px] font-semibold">设置中心</h3>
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

            {/* 顶部专享：多引擎库管理（主/副双槽 · 对齐 xiangqix-ui 库列表样式） */}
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
                    <span className="font-semibold truncate" title={engineFullName || engineLabel}>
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

            {/* 第一部分：外观与棋具 */}
            <div className="grid grid-cols-2 gap-3">
              <div className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
                <div className="font-semibold text-xs xq-text-secondary">界面主题（与顶栏按钮同步）</div>
                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    onClick={() => onChangeAppTheme('dark')}
                    className={`py-1.5 rounded-md text-xs cursor-pointer ${
                      appTheme === 'dark' ? 'xq-btn-option-active' : 'xq-btn-option'
                    }`}
                  >
                    深色
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeAppTheme('light')}
                    className={`py-1.5 rounded-md text-xs cursor-pointer ${
                      appTheme === 'light' ? 'xq-btn-option-active' : 'xq-btn-option'
                    }`}
                  >
                    浅色
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeAppTheme('eyecare')}
                    className={`py-1.5 rounded-md text-xs cursor-pointer ${
                      appTheme === 'eyecare' ? 'xq-btn-option-active' : 'xq-btn-option'
                    }`}
                  >
                    护眼
                  </button>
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
                <div className="font-semibold text-xs xq-text-secondary">引擎候选变例条数 (MultiPV)</div>
                <div className="grid grid-cols-3 gap-1.5">
                  {([1, 2, 3] as const).map((cnt) => (
                    <button
                      key={`mpv-${cnt}`}
                      type="button"
                      onClick={() => onChangeMultiPvCount(cnt)}
                      className={`py-1.5 rounded-md text-xs font-mono-tabular cursor-pointer ${
                        multiPvCount === cnt ? 'xq-btn-option-active' : 'xq-btn-option'
                      }`}
                    >
                      {cnt} 条主变
                    </button>
                  ))}
                </div>
              </div>

              <div className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
                <div className="font-semibold text-xs xq-text-secondary">引擎计算深度档位</div>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { depth: 18, label: '快速 18层' },
                      { depth: 24, label: '标准 24层' },
                      { depth: 30, label: '深度 30层' },
                    ] as const
                  ).map((d) => (
                    <button
                      key={`depth-${d.depth}`}
                      type="button"
                      onClick={() => onChangeEngineDepth(d.depth)}
                      className={`py-1.5 rounded-md text-xs cursor-pointer ${
                        engineDepth === d.depth ? 'xq-btn-option-active' : 'xq-btn-option'
                      }`}
                    >
                      {d.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* 第三部分：字号、路数坐标与音效 */}
            <div className="space-y-2.5">
              <div className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-between">
                <span className="font-semibold text-xs xq-text-secondary">界面字号</span>
                <div className="flex items-center gap-1.5">
                  {(
                    [
                      { id: 'standard', label: '标准' },
                      { id: 'large', label: '大' },
                      { id: 'xlarge', label: '特大' },
                    ] as const
                  ).map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => onChangeFontScale(s.id)}
                      className={`px-2.5 py-1 rounded-md text-xs cursor-pointer ${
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
            <div className="grid grid-cols-2 gap-3">
              <div className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
                <div className="font-semibold text-xs xq-text-secondary">引擎线程 Threads</div>
                <div className="grid grid-cols-4 gap-1.5">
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
                        className={`py-1.5 rounded-md text-xs font-mono-tabular cursor-pointer ${
                          threads === opt.value ? 'xq-btn-option-active' : 'xq-btn-option'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                </div>
              </div>

              <div className="p-2.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
                <div className="font-semibold text-xs xq-text-secondary">引擎哈希 Hash (MB)</div>
                <div className="grid grid-cols-4 gap-1.5">
                  {(
                    [
                      { value: '', label: '自动' },
                      { value: '256', label: '256' },
                      { value: '512', label: '512' },
                      { value: '1024', label: '1024' },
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
                        className={`py-1.5 rounded-md text-xs font-mono-tabular cursor-pointer ${
                          hashMb === opt.value ? 'xq-btn-option-active' : 'xq-btn-option'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                </div>
              </div>
            </div>

            {/* 底部内嵌关于栏 + 完成按钮 */}
            <div className="pt-2.5 border-t xq-border flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs xq-text-muted">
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
                className="px-4 py-1.5 rounded-md xq-btn-primary text-xs cursor-pointer shrink-0"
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
