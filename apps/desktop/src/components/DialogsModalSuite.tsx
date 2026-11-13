import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileCode2,
  FolderOpen,
  Image as ImageIcon,
  Info,
  RefreshCw,
  Search,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  ActiveModalId,
  AppTheme,
  BoardTheme,
  Camp,
  EngineInstallStatus,
  ExternalConnectState,
  FontScale,
  GameMetadata,
  LibraryGameItem,
  MoveRecord,
  PieceCraftStyle,
  WorkspaceMode,
} from '../types/xiangqi';
import { INITIAL_FEN, downloadTextFile, formatGameToPgn, formatGameToWechatText } from '../utils/xiangqiRules';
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

interface DialogsModalSuiteProps {
  activeModal: ActiveModalId;
  /** When opening fen-pgn modal, which tab to show. */
  importTab?: 'fen-pgn' | 'image';
  appTheme: AppTheme;
  fontScale: FontScale;
  soundEnabled: boolean;
  boardTheme: BoardTheme;
  craftStyle: PieceCraftStyle;
  useTraditionalChar: boolean;
  multiPvCount: 1 | 2 | 3;
  engineDepth: 18 | 24 | 30;
  engineStatus: EngineInstallStatus;
  installProgress: number;
  connectState: ExternalConnectState;
  currentFen: string;
  currentPgn: string;
  metadata: GameMetadata;
  libraryGames: LibraryGameItem[];
  onClose: () => void;
  onSwitchWorkspace: (ws: WorkspaceMode) => void;
  onOpenModal: (id: ActiveModalId, opts?: { importMode?: 'fen-pgn' | 'image' }) => void;
  onApplyFen: (fen: string) => boolean;
  onApplyPgn: (text: string) => Promise<boolean>;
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
  threads?: string;
  hashMb?: string;
  secondaryEnginePath?: string;
  onChangeThreads?: (value: string) => void;
  onChangeHashMb?: (value: string) => void;
  onPickSecondaryEngine?: () => void;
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
  multiPvCount,
  engineDepth,
  engineStatus,
  installProgress,
  connectState,
  currentFen,
  currentPgn,
  metadata,
  libraryGames,
  onClose,
  onSwitchWorkspace,
  onOpenModal,
  onApplyFen,
  onApplyPgn,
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
  threads = '',
  hashMb = '',
  secondaryEnginePath = '',
  onChangeThreads,
  onChangeHashMb,
  onPickSecondaryEngine,
  onPullConnectMove,
}) => {
  const [cmdQuery, setCmdQuery] = useState('');
  const [importMode, setImportMode] = useState<'fen-pgn' | 'image'>('fen-pgn');
  const [fenInput, setFenInput] = useState(currentFen);
  const [pgnInput, setPgnInput] = useState(currentPgn);
  const [fenError, setFenError] = useState<string | null>(null);
  const [copiedFen, setCopiedFen] = useState(false);
  const [copiedPgn, setCopiedPgn] = useState(false);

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
  const [libSort, setLibSort] = useState<'date' | 'event'>('date');
  const [ioPage, setIoPage] = useState<'import' | 'export'>('import');
  const [annotateExport, setAnnotateExport] = useState(false);
  const [classifyNote, setClassifyNote] = useState('');


  // 关于检查更新状态
  const [updateCheckStatus, setUpdateCheckStatus] = useState<
    'idle' | 'checking' | 'latest' | 'message'
  >('idle');
  const [updateCheckMessage, setUpdateCheckMessage] = useState('');

  useEffect(() => {
    setFenInput(currentFen);
    setPgnInput(currentPgn);
    setMetaDraft(metadata);
  }, [currentFen, currentPgn, metadata, activeModal]);

  useEffect(() => {
    if (activeModal === 'fen-pgn') {
      setImportMode(importTab);
    }
  }, [activeModal, importTab]);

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

  if (!activeModal) return null;

  const commands = [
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
      label: '开启「人机对弈」（支持分先/让左马/让双马）',
      action: () => {
        onSwitchWorkspace('play');
        onClose();
      },
    },
    {
      id: 'cmd-setup',
      label: '打开「摆子编辑」自由摆设局面',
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
  }).slice().sort((a, b) =>
    libSort === 'event' ? a.event.localeCompare(b.event) : b.date.localeCompare(a.date)
  );
  const hasAnnotations = moves.some((m) => typeof m.evalScore === 'number' || !!m.quality);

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
                  className={`w-full px-3 py-2 rounded-lg text-left text-xs transition-colors cursor-pointer ${
                    idx === 0
                      ? 'bg-[var(--xq-bg-active)] font-medium'
                      : 'hover:bg-[var(--xq-bg-hover)]'
                  }`}
                >
                  <span>{cmd.label}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* ==================== 2. 棋谱库（含我的收藏闭环） ==================== */}
        {activeModal === 'library' && (
          <div className="p-5 space-y-4">
            <div className="flex items-center justify-between border-b xq-border pb-3">
              <div className="flex items-center gap-3">
                <h3 className="text-[15px] font-semibold">棋谱库</h3>
                <div className="flex items-center gap-1.5 text-xs">
                  {(
                    [
                      { id: 'all', label: `全部 (${libraryGames.length})` },
                      {
                        id: 'favorite',
                        label: `收藏 (${libraryGames.filter((g) => g.isFavorite).length})`,
                      },
                      { id: 'master', label: `现代 (${libraryGames.filter((g) => g.category === 'master').length})` },
                      { id: 'ancient', label: `古谱 (${libraryGames.filter((g) => g.category === 'ancient').length})` },
                      { id: 'user', label: `自存 (${libraryGames.filter((g) => g.category === 'user' || g.category === 'recent').length})` },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setLibCategory(tab.id)}
                      className={`px-2.5 py-1 rounded-md cursor-pointer whitespace-nowrap ${
                        libCategory === tab.id ? 'xq-btn-option-active' : 'xq-btn-option'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-1 rounded hover:bg-[var(--xq-bg-hover)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <button
              type="button"
              className="w-full text-left text-xs px-3 py-2 rounded-md border xq-border bg-[var(--xq-bg-canvas)]"
              onClick={() => {
                onSwitchWorkspace('opening');
                onClose();
              }}
            >
              开局定式在「开局研习」。这里只列出已保存的真实棋谱，当前 {libraryGames.length} 局。
            </button>
            <div className="flex flex-wrap gap-2 text-xs">
              <select
                value={libResult}
                onChange={(e) => setLibResult(e.target.value)}
                className="px-2 py-1 rounded-md border xq-border bg-[var(--xq-bg-canvas)]"
              >
                <option value="all">全部结果</option>
                <option value="红胜">红胜</option>
                <option value="黑胜">黑胜</option>
                <option value="和棋">和棋</option>
                <option value="进行中">进行中</option>
              </select>
              <select
                value={libSort}
                onChange={(e) => setLibSort(e.target.value as 'date' | 'event')}
                className="px-2 py-1 rounded-md border xq-border bg-[var(--xq-bg-canvas)]"
              >
                <option value="date">按日期</option>
                <option value="event">按赛事</option>
              </select>
              <button
                type="button"
                className="px-2.5 py-1 rounded-md xq-btn-primary cursor-pointer"
                onClick={() => onSaveCurrentGame?.()}
              >
                保存当前对局
              </button>
            </div>
            <div className="relative text-xs">
              <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 xq-text-muted" />
              <input
                type="text"
                value={libSearch}
                onChange={(e) => setLibSearch(e.target.value)}
                placeholder="搜索棋手、赛事、开局体系…"
                className="w-full pl-8 pr-3 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)]"
              />
            </div>

            <div className="space-y-2 max-h-68 overflow-y-auto">
              {filteredLibrary.length === 0 ? (
                <div className="py-8 text-center text-xs xq-text-muted">
                  暂无匹配棋谱（可在右侧棋谱栏点击「★ 收藏」将当前对局加入收藏夹）
                </div>
              ) : (
                filteredLibrary.map((game) => (
                  <div
                    key={game.id}
                    className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] hover:bg-[var(--xq-bg-hover)] flex items-center justify-between gap-3 transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="font-semibold text-[#C8372D]">{game.redPlayer}</span>
                        <span className="xq-text-muted">vs</span>
                        <span className="font-semibold">{game.blackPlayer}</span>
                        <span className="xq-text-muted">·</span>
                        <span className="text-xs xq-text-secondary">{game.result}</span>
                        <span className="xq-text-muted">·</span>
                        <span className="font-mono-tabular text-xs text-[#10B981]">
                          精准度{' '}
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
                      <button
                        type="button"
                        onClick={() => {
                          onLoadLibraryGame(game);
                          onClose();
                        }}
                        className="px-3 py-1 rounded-md xq-btn-primary text-xs cursor-pointer"
                      >
                        载入棋谱
                      </button>
                      <button
                        type="button"
                        onClick={() => onDownloadLibraryPgn?.(game.id)}
                        className="px-2 py-1 rounded-md xq-btn-secondary text-xs cursor-pointer"
                      >
                        .pgn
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
            <div className="flex items-center justify-between border-b xq-border pb-3">
              <div className="flex items-center gap-3">
                <h3 className="text-[15px] font-semibold">导入与导出</h3>
                <div className="flex items-center gap-1.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setImportMode('fen-pgn')}
                    className={`px-3 py-1 rounded-md flex items-center gap-1.5 cursor-pointer ${
                      importMode === 'fen-pgn' ? 'xq-btn-option-active' : 'xq-btn-option'
                    }`}
                  >
                    <FileCode2 className="w-3.5 h-3.5" />
                    <span>FEN / PGN 棋谱</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setImportMode('image')}
                    className={`px-3 py-1 rounded-md flex items-center gap-1.5 cursor-pointer ${
                      importMode === 'image' ? 'xq-btn-option-active' : 'xq-btn-option'
                    }`}
                  >
                    <ImageIcon className="w-3.5 h-3.5" />
                    <span>图片识别局面</span>
                  </button>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-1 rounded hover:bg-[var(--xq-bg-hover)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {importMode === 'fen-pgn' ? (
              <div className="space-y-3.5 text-xs">
                <div className="flex gap-2">
                  <button type="button" className={`px-3 py-1 rounded-md cursor-pointer ${ioPage === 'import' ? 'xq-btn-option-active' : 'xq-btn-option'}`} onClick={() => setIoPage('import')}>导入</button>
                  <button type="button" className={`px-3 py-1 rounded-md cursor-pointer ${ioPage === 'export' ? 'xq-btn-option-active' : 'xq-btn-option'}`} onClick={() => setIoPage('export')}>导出</button>
                </div>
                {ioPage === 'export' ? (
                  <div className="space-y-2">
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={hasAnnotations && annotateExport}
                        disabled={!hasAnnotations}
                        onChange={(e) => setAnnotateExport(e.target.checked)}
                      />
                      <span>{hasAnnotations ? '导出时写入已有评分与着法质量' : '当前没有评分或质量，不能写入批注'}</span>
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className="px-3 py-1.5 rounded-md xq-btn-secondary cursor-pointer" onClick={() => {
                        const text = formatGameToPgn(metadata, moves, baseFen, hasAnnotations && annotateExport);
                        navigator.clipboard?.writeText(text);
                        downloadTextFile('xiangqi.pgn', text);
                      }}>下载 .pgn</button>
                      <button type="button" className="px-3 py-1.5 rounded-md xq-btn-secondary cursor-pointer" onClick={() => {
                        navigator.clipboard?.writeText(currentFen);
                        downloadTextFile('xiangqi.fen', currentFen);
                      }}>下载 .fen</button>
                      <button type="button" className="px-3 py-1.5 rounded-md xq-btn-secondary cursor-pointer" onClick={() => navigator.clipboard?.writeText(formatGameToPgn(metadata, moves, baseFen, hasAnnotations && annotateExport))}>复制 PGN</button>
                      <button type="button" className="px-3 py-1.5 rounded-md xq-btn-secondary cursor-pointer" onClick={() => navigator.clipboard?.writeText(currentFen)}>复制 FEN</button>
                      <button type="button" className="px-3 py-1.5 rounded-md xq-btn-secondary cursor-pointer" onClick={() => navigator.clipboard?.writeText(formatGameToWechatText(metadata, moves, baseFen))}>微信文本</button>
                    </div>
                    <p className="xq-text-muted break-all">[FEN] 使用局面起始编码，见导出文本。</p>
                  </div>
                ) : null}
                {ioPage === 'import' ? (
                <>
                {/* FEN 区 */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold xq-text-secondary">1. FEN 局面编码</span>
                    <div className="flex items-center gap-2 text-xs xq-text-secondary">
                      <button
                        type="button"
                        onClick={() => {
                          setFenInput(INITIAL_FEN);
                          setFenError(null);
                        }}
                        className="hover:underline cursor-pointer"
                      >
                        标准开局 FEN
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
                        《七星聚会》FEN
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={fenInput}
                      onChange={(e) => {
                        setFenInput(e.target.value);
                        setFenError(null);
                      }}
                      className="flex-1 px-3 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)] font-mono-tabular text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(fenInput).catch(() => {});
                        setCopiedFen(true);
                        setTimeout(() => setCopiedFen(false), 1600);
                      }}
                      className="px-3 py-1.5 rounded-md xq-btn-secondary flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      {copiedFen ? (
                        <Check className="w-3.5 h-3.5 text-[#10B981]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{copiedFen ? '已复制' : '复制 FEN'}</span>
                    </button>
                  </div>
                </div>

                {/* PGN 完整棋谱区 */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold xq-text-secondary">
                      2. PGN 完整棋谱文本（支持复制导出或粘贴含 [FEN] 棋谱）
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(pgnInput).catch(() => {});
                        setCopiedPgn(true);
                        setTimeout(() => setCopiedPgn(false), 1600);
                      }}
                      className="text-xs text-[var(--xq-accent-gold)] font-medium hover:underline flex items-center gap-1 cursor-pointer"
                    >
                      {copiedPgn ? (
                        <Check className="w-3.5 h-3.5 text-[#10B981]" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{copiedPgn ? '已复制完整 PGN' : '复制 PGN 棋谱'}</span>
                    </button>
                  </div>
                  <textarea
                    rows={5}
                    value={pgnInput}
                    onChange={(e) => {
                      setPgnInput(e.target.value);
                      const fenMatch = e.target.value.match(/\[FEN\s+"([^"]+)"\]/i);
                      if (fenMatch?.[1]) {
                        setFenInput(fenMatch[1]);
                      }
                    }}
                    className="w-full p-2.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)] font-mono-tabular text-xs leading-relaxed"
                  />
                </div>

                {fenError && (
                  <div className="p-2 rounded-md xq-btn-danger text-xs">
                    {fenError}
                  </div>
                )}

                <div className="flex justify-end gap-2 pt-2 border-t xq-border">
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
                    载入到棋盘
                  </button>
                </div>
                </>
                ) : null}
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
                  {!isTauriRuntime() ? ' 浏览器预览可用示例局面，真实识图请用桌面壳。' : ''}
                </p>
                <div className="flex items-center gap-2">
                  <label className="font-medium xq-text-secondary">平台方案</label>
                  <select
                    className="flex-1 px-2 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)]"
                    value={ocrPlatformId}
                    onChange={(e) => setOcrPlatformId(e.target.value)}
                  >
                    {(ocrPlatforms.length
                      ? ocrPlatforms
                      : [{ id: 'tiantian_pc', displayName: '天天象棋 (PC)' }]
                    ).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.displayName}
                      </option>
                    ))}
                  </select>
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
                            setClassifyNote(
                              `fen ${result.fen} · 棋子 ${result.pieceCount} · 空位 ${result.emptyCount}`
                            );
                            onStatus?.(
                              `fen ${result.fen} · 棋子 ${result.pieceCount} · 空位 ${result.emptyCount}`
                            );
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

            {/* 顶部专享：本地 UCI 引擎状态、一键下载安装与手动配置说明 */}
            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {engineStatus === 'ready' ? (
                    <CheckCircle2 className="w-4 h-4 text-[#10B981] shrink-0" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-[var(--xq-accent-gold)] shrink-0" />
                  )}
                  <span className="font-semibold text-xs">
                    本地引擎状态：
                    {engineStatus === 'ready'
                      ? `${engineLabel} 已就绪`
                      : engineStatus === 'installing'
                      ? installProgressMessage ||
                        `正在安装官方引擎组件 (${installProgress}%)…`
                      : '未检测到本地象棋引擎（首次使用请安装）'}
                  </span>
                </div>

                {engineStatus === 'ready' ? (
                  <button
                    type="button"
                    onClick={onResetEngineMissing}
                    className="px-2.5 py-1 rounded text-xs xq-btn-secondary cursor-pointer whitespace-nowrap"
                  >
                    标记为未安装（调试）
                  </button>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={engineStatus === 'installing'}
                      onClick={onInstallEngine}
                      className="px-3 py-1 rounded text-xs xq-btn-primary flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>
                        {engineStatus === 'installing'
                          ? `安装中 ${installProgress}%`
                          : '一键下载安装'}
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={engineStatus === 'installing'}
                      onClick={onPickLocalEngine}
                      className="px-2.5 py-1 rounded text-xs xq-btn-secondary flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      <span>选择本地引擎</span>
                    </button>
                  </div>
                )}
              </div>

              <div className="text-xs xq-text-muted leading-relaxed">
                说明：本软件支持标准 UCI 协议象棋引擎。自动安装将自动配置{' '}
                <code className="px-1 py-0.2 rounded bg-[var(--xq-bg-elevated)] border xq-border font-mono-tabular text-[11px]">
                  engines/pikafish
                </code>{' '}
                与{' '}
                <code className="px-1 py-0.2 rounded bg-[var(--xq-bg-elevated)] border xq-border font-mono-tabular text-[11px]">
                  engines/pikafish.nnue
                </code>
                ；若手动指定，请确保权重文件与引擎处于同一文件夹下。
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

            {/* 第三部分：字号与音效同行紧凑排列 */}
            <div className="grid grid-cols-2 gap-3">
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
            <div className="grid grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="xq-text-secondary">线程 Threads</span>
                <input
                  value={threads}
                  onChange={(e) => onChangeThreads?.(e.target.value)}
                  className="w-full px-2 py-1 rounded-md border xq-border bg-[var(--xq-bg-canvas)]"
                  placeholder="留空则不改引擎选项"
                />
              </label>
              <label className="space-y-1">
                <span className="xq-text-secondary">哈希 Hash MB</span>
                <input
                  value={hashMb}
                  onChange={(e) => onChangeHashMb?.(e.target.value)}
                  className="w-full px-2 py-1 rounded-md border xq-border bg-[var(--xq-bg-canvas)]"
                  placeholder="留空则不改引擎选项"
                />
              </label>
              <div className="col-span-2 flex items-center gap-2">
                <span className="xq-text-secondary shrink-0">第二引擎</span>
                <span className="truncate flex-1">{secondaryEnginePath || '未指定可执行文件'}</span>
                <button
                  type="button"
                  className="px-2 py-1 rounded-md xq-btn-secondary cursor-pointer"
                  onClick={() => onPickSecondaryEngine?.()}
                >
                  选择
                </button>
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
