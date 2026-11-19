import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  Copy,
  Download,
  FileCode2,
  Image as ImageIcon,
  Link2,
  Share2,
  X,
} from 'lucide-react';
import type {
  ActiveModalId,
  AppTheme,
  BoardAnnotationSnapshot,
  BoardTheme,
  Camp,
  GameMetadata,
  LibraryBackupImportStrategy,
  LibraryFolder,
  LibraryGameItem,
  MistakeCardItem,
  MoveRecord,
  MoveTreeState,
  ParsedImportSession,
  Piece,
  PieceCraftStyle,
  WorkspaceMode,
} from '../../types/xiangqi';
import { parseImportedGameFile } from '../../utils/fileImportExport';
import {
  countTreeVariations,
  formatMoveTreeToPgn,
  parsePgnTextToMoveTreeSession,
  serializeMoveTreeToCompact,
} from '../../utils/moveTree';
import {
  buildShareUrl,
  copyBattleReportPngToClipboard,
  downloadBattleReportPng,
  exportBattleReportPngDataUrl,
} from '../../utils/shareExport';
import {
  downloadTextFile,
  formatGameToPgn,
  formatGameToWechatText,
  INITIAL_FEN,
  sanitizeExportFilename,
} from '../../utils/xiangqiRules';
import { RecognizeImageModal } from '../link/RecognizeImageModal';

export interface ImportExportModalProps {
  importTab?: 'fen-pgn' | 'image';
  ioTab?: 'import' | 'export';
  appTheme: AppTheme;
  boardTheme: BoardTheme;
  craftStyle: PieceCraftStyle;
  useTraditionalChar: boolean;
  showBoardCoordinates: boolean;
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
  baseFen?: string;
  moves?: MoveRecord[];
  onClose: () => void;
  onSwitchWorkspace: (ws: WorkspaceMode) => void;
  onOpenModal: (id: ActiveModalId, opts?: { importMode?: 'fen-pgn' | 'image'; ioTab?: 'import' | 'export' }) => void;
  onApplyFen: (fen: string) => boolean;
  onApplyPgn: (text: string, fenFallback?: string) => Promise<boolean>;
  onApplyParsedImportSession?: (session: ParsedImportSession) => void;
  onRestoreLibraryBackup?: (
    games: LibraryGameItem[],
    strategy: LibraryBackupImportStrategy,
    folders?: LibraryFolder[],
    mistakeCards?: MistakeCardItem[],
  ) => Promise<{ addedCount: number; updatedCount: number }>;
  onStatus?: (msg: string) => void;
}

export const ImportExportModal: React.FC<ImportExportModalProps> = ({
  importTab = 'fen-pgn',
  ioTab = 'import',
  appTheme,
  boardTheme,
  craftStyle,
  useTraditionalChar,
  showBoardCoordinates,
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
  baseFen,
  moves = [],
  onClose,
  onSwitchWorkspace,
  onOpenModal,
  onApplyFen,
  onApplyPgn,
  onApplyParsedImportSession,
  onRestoreLibraryBackup,
  onStatus,
}) => {
  const [importMode, setImportMode] = useState<'fen-pgn' | 'image'>(importTab);
  const [ioPage, setIoPage] = useState<'import' | 'export'>(ioTab);
  const [fenInput, setFenInput] = useState('');
  const [pgnInput, setPgnInput] = useState('');
  const [pgnDirty, setPgnDirty] = useState(false);
  const [fenError, setFenError] = useState<string | null>(null);
  const [copiedFen, setCopiedFen] = useState(false);
  const [copiedShareUrl, setCopiedShareUrl] = useState(false);
  const [pngCopyStatus, setPngCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [exportFormat, setExportFormat] = useState<'pgn' | 'wechat'>('pgn');
  const [copiedExportText, setCopiedExportText] = useState(false);
  const [annotateExport, setAnnotateExport] = useState(false);
  const [exportIncludeVariations, setExportIncludeVariations] = useState<boolean>(true);
  const [pendingXqfSession, setPendingXqfSession] = useState<ParsedImportSession | null>(null);
  const [pendingBackupFromImport, setPendingBackupFromImport] = useState<{
    games: LibraryGameItem[];
    folders?: LibraryFolder[];
    mistakeCards?: MistakeCardItem[];
    fileName: string;
  } | null>(null);
  const [isFileDragging, setIsFileDragging] = useState(false);

  const timersRef = useRef<number[]>([]);
  useEffect(() => {
    return () => {
      timersRef.current.forEach((id) => window.clearTimeout(id));
      timersRef.current = [];
    };
  }, []);

  const scheduleFeedbackReset = useCallback((fn: () => void, delayMs: number) => {
    const id = window.setTimeout(() => {
      timersRef.current = timersRef.current.filter((t) => t !== id);
      fn();
    }, delayMs);
    timersRef.current.push(id);
  }, []);

  useEffect(() => {
    setImportMode(importTab);
    setIoPage(ioTab);
  }, [importTab, ioTab]);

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
      setPendingBackupFromImport({
        games: outcome.games,
        ...(outcome.folders !== undefined ? { folders: outcome.folders } : {}),
        ...(outcome.mistakeCards !== undefined ? { mistakeCards: outcome.mistakeCards } : {}),
        fileName: outcome.fileName,
      });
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
    if (ioPage !== 'import' || importMode !== 'fen-pgn' || !pgnDirty) {
      return null;
    }
    return parsePgnTextToMoveTreeSession(pgnInput, fenInput.trim() || undefined);
  }, [ioPage, importMode, pgnDirty, pgnInput, fenInput]);

  const activeExportMoves = exportMoves ?? moves;
  const effectiveExportBaseFen = exportBaseFen || baseFen || currentFen || INITIAL_FEN;
  const effectiveExportPly = exportCurrentPly ?? activeExportMoves.length;
  const effectiveAnnotations = useMemo<BoardAnnotationSnapshot>(
    () => exportAnnotations || { arrows: [], circles: [] },
    [exportAnnotations],
  );

  const exportTreeVariationCount = useMemo(
    () => (exportMoveTree ? countTreeVariations(exportMoveTree) : 0),
    [exportMoveTree],
  );

  const exportPreviewText = useMemo(() => {
    if (exportFormat === 'wechat') {
      return formatGameToWechatText(
        metadata,
        activeExportMoves,
        effectiveExportBaseFen,
        annotateExport,
      );
    }
    if (exportMoveTree) {
      return formatMoveTreeToPgn(
        metadata,
        exportMoveTree,
        effectiveExportBaseFen,
        annotateExport,
        exportIncludeVariations,
      );
    }
    return formatGameToPgn(
      metadata,
      activeExportMoves,
      effectiveExportBaseFen,
      annotateExport,
    );
  }, [
    exportFormat,
    metadata,
    activeExportMoves,
    exportMoveTree,
    effectiveExportBaseFen,
    annotateExport,
    exportIncludeVariations,
  ]);

  const shareDirectUrl = useMemo(() => {
    if (ioPage !== 'export') return '';
    return buildShareUrl({
      baseFen: effectiveExportBaseFen,
      moves: activeExportMoves,
      moveTree: exportMoveTree ? serializeMoveTreeToCompact(exportMoveTree) : undefined,
      currentPly: effectiveExportPly,
      flipped: exportFlipped,
      metadata,
    });
  }, [
    ioPage,
    effectiveExportBaseFen,
    activeExportMoves,
    exportMoveTree,
    effectiveExportPly,
    exportFlipped,
    metadata,
  ]);

  const battlePosterOptions = useMemo(() => {
    if (ioPage !== 'export' || !exportCurrentPieces) return null;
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

  return (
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
              ? '支持粘贴 FEN、中文/ICCS PGN 棋谱或截图识盘，确认后自动载入「拆棋复盘」'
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
        <div className="space-y-3.5 text-[0.8125rem]">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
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

            <div className="md:col-span-7 space-y-3">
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
                    {copiedShareUrl ? <Check className="w-3.5 h-3.5" /> : <Link2 className="w-3.5 h-3.5" />}
                    <span>{copiedShareUrl ? '已复制直链' : '复制直链'}</span>
                  </button>
                </div>
                {shareDirectUrl.startsWith('#') && (
                  <p className="text-xs xq-text-muted leading-snug">
                    桌面版没有公网地址，这里给出的是可粘贴的分享片段（
                    <span className="font-mono-tabular">#share=…</span>
                    ）；配置 <span className="font-mono-tabular">VITE_SHARE_BASE_URL</span> 为网页版地址后，即可直接生成他人可打开的完整直链。
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between flex-wrap gap-1">
                  <span className="font-semibold xq-text-secondary">2. 当前盘面 FEN 编码</span>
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
                        `${metadata.opening || 'position'}_${metadata.date || ''}`,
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
                    }`,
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
                            'merge',
                            pendingBackupFromImport.folders,
                            pendingBackupFromImport.mistakeCards,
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
                            'replace',
                            pendingBackupFromImport.folders,
                            pendingBackupFromImport.mistakeCards,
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
                        setFenInput('5k3/4a4/4b4/7R1/3r4R/1p7/9/4p4/4pp3/4K3C w - - 0 1');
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

              <div className="space-y-1.5">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <span className="font-semibold xq-text-secondary">
                    2. 或粘贴完整 PGN 文本（支持中文纵线与 ICCS 着法、嵌套括号变着 ( ... ) 与 [FEN]）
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
                  placeholder="粘贴完整 PGN 文本（如 1. 炮二平五 马8进7 (1... 卒7进1) 2. 马二进三）"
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

              {fenError && <div className="p-2 rounded-md xq-btn-danger text-xs">{fenError}</div>}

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
                          setFenError('请先粘贴有效的 FEN / PGN 文本，或拖入本地棋谱文件');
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
            <RecognizeImageModal
              onApplyFen={onApplyFen}
              onSwitchWorkspace={onSwitchWorkspace}
              onStatus={onStatus}
              onClose={onClose}
            />
          )}
        </div>
      )}
    </div>
  );
};
