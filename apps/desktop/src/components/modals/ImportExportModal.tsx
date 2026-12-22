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
  Loader2,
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
  buildPositionShareCopy,
  buildShareToken,
  buildShareUrl,
  copyBattleReportPngToClipboard,
  copyAsyncShareTextToClipboard,
  copyShareTextToClipboard,
  createWeappShareUrlLink,
  downloadBattleReportPng,
  parseShareUrlFromText,
} from '../../utils/shareExport';
import {
  downloadTextFile,
  formatGameToPgn,
  formatGameToWechatText,
  INITIAL_FEN,
  parseFenToPieces,
  piecesToFen,
  sanitizeExportFilename,
} from '../../utils/xiangqiRules';
import type { CloudAccountStatus } from '../../cloudBridge';
import { RecognizeImageModal } from '../link/RecognizeImageModal';

type CopyFeedbackState = 'idle' | 'copied' | 'failed';

const IMAGE_FILE_EXT_RE = /\.(png|jpe?g|webp|bmp)$/i;
const SUPPORTED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/bmp']);
const SEVEN_STARS_FEN = '5k3/4a4/4b4/7R1/3r4R/1p7/9/4p4/4pp3/4K3C w - - 0 1';

function isStandaloneFenText(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('\n') || trimmed.includes('[')) return false;
  return Boolean(parseFenToPieces(trimmed));
}

export interface ImportExportModalProps {
  importTab?: 'fen-pgn' | 'image';
  ioTab?: 'import' | 'export';
  appTheme: AppTheme;
  boardTheme: BoardTheme;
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
  cloudStatus?: CloudAccountStatus | null;
  onOpenAccount?: (opts?: { importMode?: 'fen-pgn' | 'image'; requirePro?: boolean }) => void;
  metadata: GameMetadata;
  baseFen?: string;
  moves?: MoveRecord[];
  onClose: () => void;
  onSwitchWorkspace: (ws: WorkspaceMode) => void;
  onOpenModal: (id: ActiveModalId, opts?: { importMode?: 'fen-pgn' | 'image'; ioTab?: 'import' | 'export' }) => void;
  onApplyFen: (fen: string, options?: { flipped?: boolean; targetWorkspace?: 'study' | 'setup' }) => boolean;
  onApplyPgn: (
    text: string,
    fenFallback?: string,
    initialPly?: number,
    options?: { flipped?: boolean },
  ) => Promise<boolean>;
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
  cloudStatus = null,
  onOpenAccount,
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
  const [importText, setImportText] = useState('');
  const [fenError, setFenError] = useState<string | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  const [isRestoringBackup, setIsRestoringBackup] = useState(false);
  const [copiedFen, setCopiedFen] = useState<CopyFeedbackState>('idle');
  const [copiedShareUrl, setCopiedShareUrl] = useState<CopyFeedbackState>('idle');
  const [copiedShareCopy, setCopiedShareCopy] = useState<'idle' | 'loading' | 'copied' | 'failed'>('idle');
  const [prefetchedShare, setPrefetchedShare] = useState<{ urlLink: string | null; shortUrl: string } | null>(null);
  const [pngCopyStatus, setPngCopyStatus] = useState<'idle' | 'copying' | 'copied' | 'failed'>('idle');
  const [pngSaveStatus, setPngSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [pgnSaveStatus, setPgnSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [exportFormat, setExportFormat] = useState<'pgn' | 'wechat'>('pgn');
  const [copiedExportText, setCopiedExportText] = useState<CopyFeedbackState>('idle');
  const [annotateExport, setAnnotateExport] = useState(false);
  const [exportIncludeVariations, setExportIncludeVariations] = useState<boolean>(true);
  const [pendingXqfSession, setPendingXqfSession] = useState<ParsedImportSession | null>(null);
  const [pendingBackupFromImport, setPendingBackupFromImport] = useState<{
    games: LibraryGameItem[];
    folders?: LibraryFolder[];
    mistakeCards?: MistakeCardItem[];
    fileName: string;
  } | null>(null);
  const [pendingDroppedImage, setPendingDroppedImage] = useState<File | null>(null);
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

  const handleFileInImportModal = useCallback(
    async (file: File) => {
      setFenError(null);
      setPendingXqfSession(null);
      setPendingBackupFromImport(null);

      // 若用户拖入图片文件，自动切换到「图片识别局面」并载入该图
      const mime = file.type.toLowerCase();
      const isSupportedImage = mime
        ? SUPPORTED_IMAGE_MIMES.has(mime)
        : IMAGE_FILE_EXT_RE.test(file.name);
      if (isSupportedImage) {
        setPendingDroppedImage(file);
        setImportMode('image');
        return;
      }
      if (mime.startsWith('image/')) {
        setFenError('暂不支持该图片格式，请上传 PNG、JPG、WebP 或 BMP 格式的棋盘截图');
        return;
      }

      const outcome = await parseImportedGameFile(file);
      if (outcome.kind === 'error') {
        setFenError(outcome.error);
        return;
      }
      if (outcome.kind === 'library-backup') {
        if (!onRestoreLibraryBackup) {
          setFenError('当前入口不支持恢复棋谱库备份，请在「棋谱库」中执行备份恢复');
          return;
        }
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
        setImportText('');
        return;
      }
      if (outcome.rawText) {
        setImportText(outcome.rawText);
      }
    },
    [onRestoreLibraryBackup],
  );

  const importPreview = useMemo(() => {
    if (ioPage !== 'import' || importMode !== 'fen-pgn') return null;
    const trimmed = importText.trim();
    if (!trimmed) return null;

    if (isStandaloneFenText(trimmed)) {
      const fenParsed = parseFenToPieces(trimmed);
      if (fenParsed) {
        return {
          kind: 'fen' as const,
          pieceCount: fenParsed.pieces.length,
          turn: fenParsed.turn,
        };
      }
    }

    const shareSession = parseShareUrlFromText(trimmed);
    if (shareSession) {
      return {
        kind: 'share' as const,
        mainlineMoves: shareSession.moves.length,
        ply: shareSession.ply,
      };
    }

    const pgnParsed = parsePgnTextToMoveTreeSession(trimmed);
    if (pgnParsed && (pgnParsed.moves.length > 0 || pgnParsed.hasExplicitFen)) {
      return {
        kind: 'pgn' as const,
        mainlineMoves: pgnParsed.moves.length,
        totalNodes: Object.keys(pgnParsed.moveTree.nodes).length,
      };
    }

    return null;
  }, [ioPage, importMode, importText]);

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

  const referralCode = cloudStatus?.entitlements?.referralCode?.trim() || null;

  const shareCompactTree = useMemo(
    () => (ioPage === 'export' && exportMoveTree ? serializeMoveTreeToCompact(exportMoveTree) : undefined),
    [ioPage, exportMoveTree],
  );

  const shareToken = useMemo(() => {
    if (ioPage !== 'export') return '';
    return buildShareToken({
      baseFen: effectiveExportBaseFen,
      moves: activeExportMoves,
      moveTree: shareCompactTree,
      currentPly: effectiveExportPly,
      flipped: exportFlipped,
      metadata,
    });
  }, [
    ioPage,
    effectiveExportBaseFen,
    activeExportMoves,
    shareCompactTree,
    effectiveExportPly,
    exportFlipped,
    metadata,
  ]);

  const shareDirectUrl = useMemo(() => {
    if (ioPage !== 'export') return '';
    return buildShareUrl({
      baseFen: effectiveExportBaseFen,
      moves: activeExportMoves,
      moveTree: shareCompactTree,
      currentPly: effectiveExportPly,
      flipped: exportFlipped,
      metadata,
      referralCode,
    });
  }, [
    ioPage,
    effectiveExportBaseFen,
    activeExportMoves,
    shareCompactTree,
    effectiveExportPly,
    exportFlipped,
    metadata,
    referralCode,
  ]);

  // 仅当存在公网 http(s) 直链时展示直链分享区块，避免桌面端向终端用户暴露开发环境变量说明
  const hasPublicShareUrl = Boolean(shareDirectUrl) && !shareDirectUrl.startsWith('#');

  // 切到导出页签时后台静默预热短链与微信小程序直达链接，点击复制时可 0ms 同步完成
  useEffect(() => {
    if (ioPage !== 'export' || !shareToken) {
      setPrefetchedShare(null);
      return;
    }
    let cancelled = false;
    setPrefetchedShare(null);
    void createWeappShareUrlLink({ shareToken, referralCode }).then((res) => {
      if (!cancelled && res) {
        setPrefetchedShare({ urlLink: res.urlLink, shortUrl: res.shortUrl });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [ioPage, shareToken, referralCode]);

  const preferredShareUrl = prefetchedShare?.urlLink || prefetchedShare?.shortUrl || shareDirectUrl;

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
    useTraditionalChar,
    showBoardCoordinates,
    exportFlipped,
    effectiveAnnotations,
  ]);

  const handleSubmitImport = async () => {
    if (isImporting) return;
    setFenError(null);

    if (pendingXqfSession && onApplyParsedImportSession) {
      onApplyParsedImportSession(pendingXqfSession);
      onClose();
      return;
    }

    const trimmed = importText.trim();
    if (!trimmed) {
      setFenError('请先粘贴有效的 FEN / PGN 文本，或拖入本地棋谱文件');
      return;
    }

    if (isStandaloneFenText(trimmed)) {
      const ok = onApplyFen(trimmed);
      if (!ok) {
        setFenError('FEN 格式不合法：必须包含 10 行有效九路盘面编码');
      } else {
        onClose();
      }
      return;
    }

    const shareSession = parseShareUrlFromText(trimmed);
    if (shareSession) {
      const shareBaseFen = piecesToFen(shareSession.basePieces, shareSession.baseTurn);
      const shareMeta: GameMetadata = {
        redPlayer: shareSession.metadata.redPlayer || '红方',
        blackPlayer: shareSession.metadata.blackPlayer || '黑方',
        event: shareSession.metadata.event || '分享续拆棋局',
        date: shareSession.metadata.date || new Date().toISOString().slice(0, 10),
        result: shareSession.metadata.result || '进行中',
        site: '',
        opening: shareSession.metadata.opening || '',
        isFavorite: false,
      };
      const sharePgn = formatGameToPgn(shareMeta, shareSession.moves, shareBaseFen, true);
      setIsImporting(true);
      try {
        const ok = await onApplyPgn(sharePgn, shareBaseFen, shareSession.ply, {
          flipped: shareSession.flipped,
        });
        if (!ok) {
          setFenError('未能识别该续拆链接内容，请重试');
          return;
        }
        onClose();
      } finally {
        setIsImporting(false);
      }
      return;
    }

    const pgnParsed = parsePgnTextToMoveTreeSession(trimmed);
    if (!pgnParsed || (pgnParsed.moves.length === 0 && !pgnParsed.hasExplicitFen)) {
      setFenError('未能识别该棋谱或局面：请检查 FEN 编码、PGN 记谱或续拆链接');
      return;
    }

    setIsImporting(true);
    try {
      const ok = await onApplyPgn(trimmed);
      if (!ok) {
        setFenError('未能识别该棋谱或局面：请检查 FEN 编码或 PGN 着法记谱');
        return;
      }
      onClose();
    } finally {
      setIsImporting(false);
    }
  };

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
                <ArrowUpFromLine className="w-3.5 h-3.5" />
                <span>分享与导出</span>
              </button>
            </div>
          </div>
          <p className="text-xs xq-text-muted">
            {ioPage === 'import'
              ? '支持粘贴局面码 / 棋谱文本、拖入本地文件或截图识盘，导入后自动进入「拆棋复盘」'
              : `分享第 ${effectiveExportPly} 手局面，或导出局面图、FEN 与棋谱`}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭导入与导出窗口"
          className="p-1 rounded hover:bg-[var(--xq-bg-hover)] cursor-pointer self-start shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {ioPage === 'export' ? (
        <div className="space-y-3.5 text-[0.8125rem]">
          {hasPublicShareUrl && (
            <div className="p-3.5 rounded-xl border border-[var(--xq-accent-gold)]/35 bg-[var(--xq-bg-canvas)] space-y-2.5">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <span className="font-semibold xq-text-primary flex items-center gap-1.5">
                  <Share2 className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                  <span>分享给好友（第 {effectiveExportPly} 手）</span>
                </span>
                {referralCode && (
                  <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--xq-accent-gold)]/12 text-[var(--xq-accent-gold)]">
                    已带邀请码 · 双方各得 7 天 Pro
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    if (copiedShareCopy === 'loading') return;
                    if (prefetchedShare) {
                      const targetUrl = prefetchedShare.urlLink || prefetchedShare.shortUrl;
                      const copyText = buildPositionShareCopy({
                        shareUrl: targetUrl,
                        currentPly: effectiveExportPly,
                        totalPlies: activeExportMoves.length,
                        metadata,
                        isWeappDirect: Boolean(prefetchedShare.urlLink),
                      });
                      const ok = await copyShareTextToClipboard(copyText);
                      setCopiedShareCopy(ok ? 'copied' : 'failed');
                      scheduleFeedbackReset(() => setCopiedShareCopy('idle'), 2000);
                      return;
                    }
                    setCopiedShareCopy('loading');
                    try {
                      const ok = await copyAsyncShareTextToClipboard(async () => {
                        const weapp = await createWeappShareUrlLink({
                          shareToken,
                          referralCode,
                        });
                        if (weapp) {
                          setPrefetchedShare({ urlLink: weapp.urlLink, shortUrl: weapp.shortUrl });
                        }
                        const targetUrl = weapp?.urlLink || weapp?.shortUrl || shareDirectUrl;
                        return buildPositionShareCopy({
                          shareUrl: targetUrl,
                          currentPly: effectiveExportPly,
                          totalPlies: activeExportMoves.length,
                          metadata,
                          isWeappDirect: Boolean(weapp?.urlLink),
                        });
                      });
                      setCopiedShareCopy(ok ? 'copied' : 'failed');
                    } catch {
                      setCopiedShareCopy('failed');
                    }
                    scheduleFeedbackReset(() => setCopiedShareCopy('idle'), 2000);
                  }}
                  className="min-w-[6.75rem] justify-center px-3.5 py-1.5 rounded-md xq-btn-primary flex items-center gap-1.5 text-xs font-medium cursor-pointer whitespace-nowrap"
                >
                  {copiedShareCopy === 'loading' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : copiedShareCopy === 'copied' ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : (
                    <Share2 className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {copiedShareCopy === 'loading'
                      ? '生成中…'
                      : copiedShareCopy === 'copied'
                        ? '已复制'
                        : copiedShareCopy === 'failed'
                          ? '复制失败'
                          : '复制分享文案'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={async () => {
                    if (prefetchedShare) {
                      const ok = await copyShareTextToClipboard(
                        prefetchedShare.urlLink || prefetchedShare.shortUrl,
                      );
                      setCopiedShareUrl(ok ? 'copied' : 'failed');
                      scheduleFeedbackReset(() => setCopiedShareUrl('idle'), 1600);
                      return;
                    }
                    const ok = await copyAsyncShareTextToClipboard(async () => {
                      const weapp = await createWeappShareUrlLink({
                        shareToken,
                        referralCode,
                      });
                      if (weapp) {
                        setPrefetchedShare({ urlLink: weapp.urlLink, shortUrl: weapp.shortUrl });
                      }
                      return weapp?.urlLink || weapp?.shortUrl || shareDirectUrl;
                    });
                    setCopiedShareUrl(ok ? 'copied' : 'failed');
                    scheduleFeedbackReset(() => setCopiedShareUrl('idle'), 1600);
                  }}
                  className="px-3 py-1.5 rounded-md xq-btn-secondary flex items-center gap-1 text-xs cursor-pointer whitespace-nowrap"
                >
                  {copiedShareUrl === 'copied' ? (
                    <Check className="w-3.5 h-3.5 text-[var(--xq-accent-jade)]" />
                  ) : (
                    <Link2 className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {copiedShareUrl === 'copied'
                      ? '已复制链接'
                      : copiedShareUrl === 'failed'
                        ? '复制失败'
                        : '仅复制链接'}
                  </span>
                </button>
              </div>

              <input
                type="text"
                readOnly
                value={preferredShareUrl}
                onFocus={(e) => e.currentTarget.select()}
                className="w-full px-3 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-surface)] font-mono-tabular text-xs xq-text-muted"
              />
            </div>
          )}

          <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] flex flex-wrap items-center justify-between gap-2.5">
            <div className="min-w-0">
              <div className="font-semibold xq-text-primary flex items-center gap-1.5 text-xs">
                <ImageIcon className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                <span>当前局面图 (.png)</span>
              </div>
              <div className="text-[11px] xq-text-muted mt-0.5">
                {effectiveAnnotations.arrows.length + effectiveAnnotations.circles.length > 0
                  ? `含 ${effectiveAnnotations.arrows.length + effectiveAnnotations.circles.length} 处手绘标注、坐标与对局信息`
                  : '含当前盘面、坐标与对局信息，可直接粘贴到聊天窗口'}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={!battlePosterOptions || pngCopyStatus === 'copying'}
                onClick={async () => {
                  if (!battlePosterOptions) return;
                  setPngCopyStatus('copying');
                  try {
                    const ok = await copyBattleReportPngToClipboard(battlePosterOptions);
                    setPngCopyStatus(ok ? 'copied' : 'failed');
                    if (ok) onStatus?.('局面图已复制到剪贴板');
                  } catch {
                    setPngCopyStatus('failed');
                  }
                  scheduleFeedbackReset(() => setPngCopyStatus('idle'), 1800);
                }}
                className="px-3 py-1.5 rounded-md xq-btn-secondary flex items-center gap-1 text-xs cursor-pointer whitespace-nowrap disabled:opacity-45"
              >
                {pngCopyStatus === 'copying' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : pngCopyStatus === 'copied' ? (
                  <Check className="w-3.5 h-3.5 text-[var(--xq-accent-jade)]" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>
                  {pngCopyStatus === 'copying'
                    ? '复制中…'
                    : pngCopyStatus === 'copied'
                      ? '已复制图片'
                      : pngCopyStatus === 'failed'
                        ? '当前环境不支持'
                        : '复制局面图'}
                </span>
              </button>
              <button
                type="button"
                disabled={!battlePosterOptions || pngSaveStatus === 'saving'}
                onClick={async () => {
                  if (!battlePosterOptions) return;
                  setPngSaveStatus('saving');
                  try {
                    const saved = await downloadBattleReportPng(battlePosterOptions);
                    if (saved) {
                      setPngSaveStatus('saved');
                      onStatus?.('局面图已保存');
                      scheduleFeedbackReset(() => setPngSaveStatus('idle'), 1800);
                    } else {
                      setPngSaveStatus('idle');
                    }
                  } catch {
                    setPngSaveStatus('idle');
                  }
                }}
                className="px-3 py-1.5 rounded-md xq-btn-secondary flex items-center gap-1 text-xs cursor-pointer whitespace-nowrap disabled:opacity-45"
              >
                {pngSaveStatus === 'saving' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : pngSaveStatus === 'saved' ? (
                  <Check className="w-3.5 h-3.5 text-[var(--xq-accent-jade)]" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                <span>
                  {pngSaveStatus === 'saving'
                    ? '正在保存…'
                    : pngSaveStatus === 'saved'
                      ? '已保存'
                      : '保存图片'}
                </span>
              </button>
            </div>
          </div>

          <div className="space-y-3.5">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between flex-wrap gap-1">
                  <span className="font-semibold xq-text-secondary">当前局面 FEN</span>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    readOnly
                    value={currentFen}
                    onFocus={(e) => e.currentTarget.select()}
                    className="flex-1 min-w-0 px-3 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)] font-mono-tabular text-xs xq-text-primary"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      const ok = await copyShareTextToClipboard(currentFen);
                      setCopiedFen(ok ? 'copied' : 'failed');
                      scheduleFeedbackReset(() => setCopiedFen('idle'), 1600);
                    }}
                    className="px-3 py-1.5 rounded-md xq-btn-secondary flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    {copiedFen === 'copied' ? (
                      <Check className="w-3.5 h-3.5 text-[var(--xq-accent-jade)]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {copiedFen === 'copied'
                        ? '已复制'
                        : copiedFen === 'failed'
                          ? '复制失败'
                          : '复制 FEN'}
                    </span>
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
                      <span>
                        {exportFormat === 'pgn'
                          ? '附带引擎评分（手写批注/画线默认保留）'
                          : '附带引擎评分与着法评语'}
                      </span>
                    </label>
                  </div>
                </div>

                <textarea
                  rows={hasPublicShareUrl ? 5 : 8}
                  readOnly
                  value={exportPreviewText}
                  onFocus={(e) => e.currentTarget.select()}
                  className="w-full p-2.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)] font-mono-tabular text-xs leading-relaxed"
                />

                <div className="text-xs xq-text-muted font-mono-tabular">
                  {exportFormat === 'wechat'
                    ? activeExportMoves.length > 0
                      ? `已生成微信纯中文棋谱 · 共 ${activeExportMoves.length} 手，可直接粘贴至微信`
                      : '当前尚无实走着法，导出仅含对局信息与当前局面码'
                    : activeExportMoves.length > 0
                      ? `已包含起始局面、主线 ${activeExportMoves.length} 手${
                          exportTreeVariationCount > 0 && exportIncludeVariations
                            ? ` 及 ${exportTreeVariationCount} 条变着分支`
                            : ''
                        } · 可无损重导`
                      : '当前尚无实走着法，导出仅含对局信息与起始局面'}
                </div>
              </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t xq-border">
            {exportFormat === 'pgn' && (
              <button
                type="button"
                disabled={pgnSaveStatus === 'saving'}
                onClick={async () => {
                  const fileName = sanitizeExportFilename(
                    `${metadata.redPlayer}_vs_${metadata.blackPlayer}_${
                      metadata.opening || 'xiangqi'
                    }`,
                  );
                  setPgnSaveStatus('saving');
                  try {
                    const saved = await downloadTextFile(`${fileName}.pgn`, exportPreviewText);
                    if (saved) {
                      setPgnSaveStatus('saved');
                      onStatus?.('PGN 棋谱已保存');
                      scheduleFeedbackReset(() => setPgnSaveStatus('idle'), 1800);
                    } else {
                      setPgnSaveStatus('idle');
                    }
                  } catch {
                    setPgnSaveStatus('idle');
                  }
                }}
                className="px-3.5 py-1.5 rounded-md xq-btn-secondary flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-45"
              >
                {pgnSaveStatus === 'saving' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : pgnSaveStatus === 'saved' ? (
                  <Check className="w-3.5 h-3.5 text-[var(--xq-accent-jade)]" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                <span>
                  {pgnSaveStatus === 'saving'
                    ? '正在保存…'
                    : pgnSaveStatus === 'saved'
                      ? '已保存 .pgn'
                      : '保存 .pgn'}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={async () => {
                const ok = await copyShareTextToClipboard(exportPreviewText);
                setCopiedExportText(ok ? 'copied' : 'failed');
                scheduleFeedbackReset(() => setCopiedExportText('idle'), 1600);
              }}
              className="px-4 py-1.5 rounded-md xq-btn-primary flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              {copiedExportText === 'copied' ? (
                <Check className="w-3.5 h-3.5" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>
                {copiedExportText === 'copied'
                  ? '已复制'
                  : copiedExportText === 'failed'
                    ? '复制失败'
                    : exportFormat === 'pgn'
                      ? '复制 PGN'
                      : '复制微信棋谱'}
              </span>
            </button>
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
              <span>FEN / PGN / 文件</span>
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
                onDragEnter={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setIsFileDragging(true);
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setIsFileDragging(true);
                }}
                onDragLeave={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setIsFileDragging(false);
                  }
                }}
                onDrop={async (e) => {
                  e.preventDefault();
                  e.stopPropagation();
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
                      拖入或点击上传 .pgn / .xqf / .fen / .json 或棋盘截图
                    </div>
                    <div className="text-xs xq-text-muted truncate">
                      自动识别文件编码，支持 XQF 变着树直读；拖入图片将自动切换至识局
                    </div>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs whitespace-nowrap shrink-0">
                  选择本地文件
                </span>
                <input
                  type="file"
                  accept=".pgn,.xqf,.fen,.txt,.json,text/plain,application/json,image/png,image/jpeg,image/webp,image/bmp"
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
                      disabled={isRestoringBackup}
                      onClick={() => {
                        void (async () => {
                          setIsRestoringBackup(true);
                          try {
                            await onRestoreLibraryBackup(
                              pendingBackupFromImport.games,
                              'merge',
                              pendingBackupFromImport.folders,
                              pendingBackupFromImport.mistakeCards,
                            );
                            setPendingBackupFromImport(null);
                            onOpenModal('library');
                          } finally {
                            setIsRestoringBackup(false);
                          }
                        })();
                      }}
                      className="px-2.5 py-1 rounded xq-btn-primary cursor-pointer disabled:opacity-45"
                    >
                      合并至棋谱库
                    </button>
                    <button
                      type="button"
                      disabled={isRestoringBackup}
                      onClick={() => {
                        void (async () => {
                          setIsRestoringBackup(true);
                          try {
                            await onRestoreLibraryBackup(
                              pendingBackupFromImport.games,
                              'replace',
                              pendingBackupFromImport.folders,
                              pendingBackupFromImport.mistakeCards,
                            );
                            setPendingBackupFromImport(null);
                            onOpenModal('library');
                          } finally {
                            setIsRestoringBackup(false);
                          }
                        })();
                      }}
                      className="px-2.5 py-1 rounded xq-btn-danger cursor-pointer disabled:opacity-45"
                    >
                      覆盖棋谱库
                    </button>
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="font-semibold xq-text-secondary">
                    粘贴局面码或完整棋谱文本（自动识别）
                  </span>
                  <div className="flex items-center gap-2 text-xs xq-text-secondary flex-wrap">
                    <button
                      type="button"
                      onClick={() => {
                        setImportText(INITIAL_FEN);
                        setPendingXqfSession(null);
                        setPendingBackupFromImport(null);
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
                        setImportText(SEVEN_STARS_FEN);
                        setPendingXqfSession(null);
                        setPendingBackupFromImport(null);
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
                        setImportText(currentFen);
                        setPendingXqfSession(null);
                        setPendingBackupFromImport(null);
                        setFenError(null);
                      }}
                      className="hover:underline cursor-pointer"
                    >
                      当前 FEN
                    </button>
                    <span>·</span>
                    <button
                      type="button"
                      onClick={() => {
                        setImportText(currentPgn);
                        setPendingXqfSession(null);
                        setPendingBackupFromImport(null);
                        setFenError(null);
                      }}
                      className="hover:underline cursor-pointer"
                    >
                      当前 PGN
                    </button>
                  </div>
                </div>
                <textarea
                  rows={6}
                  value={importText}
                  onChange={(e) => {
                    setImportText(e.target.value);
                    setPendingXqfSession(null);
                    setPendingBackupFromImport(null);
                    setFenError(null);
                  }}
                  placeholder={
                    '直接粘贴局面码（FEN）、中文或英文棋谱文本（支持变着分支），或象棋X 分享链接'
                  }
                  className="w-full p-2.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)] font-mono-tabular text-xs leading-relaxed"
                />
                {importPreview?.kind === 'fen' && (
                  <div className="text-xs text-[var(--xq-accent-jade)] font-mono-tabular">
                    已识别单局面 FEN（{importPreview.turn === 'red' ? '红方' : '黑方'}先行 · 共{' '}
                    {importPreview.pieceCount} 子），将载入至「拆棋复盘」
                  </div>
                )}
                {importPreview?.kind === 'share' && (
                  <div className="text-xs text-[var(--xq-accent-jade)] font-mono-tabular">
                    已识别续拆分享链接：共 {importPreview.mainlineMoves} 手，将载入至第{' '}
                    {importPreview.ply} 手
                  </div>
                )}
                {importPreview?.kind === 'pgn' && (
                  <div className="text-xs text-[var(--xq-accent-jade)] font-mono-tabular">
                    已识别 PGN 棋谱：主线 {importPreview.mainlineMoves} 手
                    {importPreview.totalNodes > importPreview.mainlineMoves
                      ? `（含变着树共 ${importPreview.totalNodes} 个节点）`
                      : ''}
                    ，将完整还原并导入至「拆棋复盘」
                  </div>
                )}
              </div>

              {fenError && <div className="p-2 rounded-md xq-btn-danger text-xs">{fenError}</div>}

              <div className="flex items-center justify-between flex-wrap gap-2 pt-2 border-t xq-border">
                <div>
                  {(importText || pendingXqfSession || pendingBackupFromImport) && (
                    <button
                      type="button"
                      onClick={() => {
                        setImportText('');
                        setPendingXqfSession(null);
                        setPendingBackupFromImport(null);
                        setFenError(null);
                      }}
                      className="px-3 py-1.5 rounded-md xq-btn-secondary text-xs cursor-pointer"
                    >
                      清空内容
                    </button>
                  )}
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
                    disabled={isImporting}
                    onClick={() => void handleSubmitImport()}
                    className="px-4 py-1.5 rounded-md xq-btn-primary flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                  >
                    {isImporting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>
                      {isImporting
                        ? '导入中…'
                        : pendingXqfSession
                          ? '导入 XQF 至拆棋复盘'
                          : '导入至拆棋复盘'}
                    </span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <RecognizeImageModal
              initialImageFile={pendingDroppedImage}
              onInitialImageConsumed={() => setPendingDroppedImage(null)}
              cloudStatus={cloudStatus}
              onOpenAccount={
                onOpenAccount
                  ? () =>
                      onOpenAccount({
                        importMode: 'image',
                        requirePro: Boolean(cloudStatus?.signedIn),
                      })
                  : undefined
              }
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
