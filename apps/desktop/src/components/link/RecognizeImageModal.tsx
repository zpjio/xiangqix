import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronUp,
  Clipboard,
  Copy,
  Crop,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  SlidersHorizontal,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { CloudAccountStatus } from '../../cloudBridge';
import { isTauriRuntime } from '../../engineBridge';
import { getVisionQuota, recordDailyUsage } from '../../utils/featureGate';
import { parseFenToPieces } from '../../utils/xiangqiRules';
import {
  bytesToBase64,
  linkListProfiles,
  linkRecognizeImage,
} from '../../linkBridge';
import type {
  BoardGeometryDto,
  ProfileSummaryDto,
  StaticRecognitionResultDto,
} from '../../types/link';
import type { WorkspaceMode } from '../../types/xiangqi';
import { MiniBoardPreview } from '../MiniBoardPreview';
import { ThemeSelect } from '../ThemeSelect';
import { projectBoardPoint } from './LinkCalibrateView';

const MAX_RECOGNIZE_IMAGE_BYTES = 12 * 1024 * 1024;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|bmp)$/i;
const SUPPORTED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/bmp']);
const LOW_CONFIDENCE_THRESHOLD = 90;
const AUTH_RETURN_IMAGE_TTL_MS = 10 * 60 * 1000;
let stashedAuthReturnImage: { file: File; savedAt: number } | null = null;

export interface BoardCropRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

/**
 * 根据后端返回的棋盘单应性矩阵，计算原图中聚焦棋盘的裁剪区域（四周外扩 padCells 格以保留棋子边缘）。
 * 若棋盘本就占满原图（宽高均 >= 94%）或几何无效，则返回 null 表示无需裁剪。
 */
export function computeBoardCropRect(
  geometry: BoardGeometryDto | null | undefined,
  imgWidth: number,
  imgHeight: number,
  padCells = 0.65,
): BoardCropRect | null {
  if (!geometry?.h_img_from_board || imgWidth <= 0 || imgHeight <= 0) return null;
  const corners: [number, number][] = [
    [-padCells, -padCells],
    [8 + padCells, -padCells],
    [8 + padCells, 9 + padCells],
    [-padCells, 9 + padCells],
  ];
  const projected = corners.map(([bf, br]) => projectBoardPoint(geometry.h_img_from_board, bf, br));
  if (projected.some((pt) => !pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y))) {
    return null;
  }
  const xs = projected.map((pt) => pt!.x);
  const ys = projected.map((pt) => pt!.y);
  const minX = Math.max(0, Math.floor(Math.min(...xs)));
  const minY = Math.max(0, Math.floor(Math.min(...ys)));
  const maxX = Math.min(imgWidth, Math.ceil(Math.max(...xs)));
  const maxY = Math.min(imgHeight, Math.ceil(Math.max(...ys)));
  const sw = maxX - minX;
  const sh = maxY - minY;
  if (sw < 32 || sh < 32) return null;
  if (sw >= imgWidth * 0.94 && sh >= imgHeight * 0.94) return null;
  return { sx: minX, sy: minY, sw, sh };
}

function replaceFenTurn(fen: string, turn: 'red' | 'black'): string {
  const trimmed = fen.trim();
  if (!trimmed) return trimmed;
  const parts = trimmed.split(/\s+/);
  const turnChar = turn === 'red' ? 'w' : 'b';
  if (parts.length === 1) {
    return `${parts[0]} ${turnChar} - - 0 1`;
  }
  parts[1] = turnChar;
  return parts.join(' ');
}

export interface RecognizeImageModalProps {
  initialImageFile?: File | null;
  onInitialImageConsumed?: () => void;
  useTraditionalChar?: boolean;
  cloudStatus?: CloudAccountStatus | null;
  onOpenAccount?: () => void;
  onApplyFen: (fen: string, options?: { flipped?: boolean; targetWorkspace?: 'study' | 'setup' }) => boolean;
  onSwitchWorkspace?: (ws: WorkspaceMode) => void;
  onStatus?: (msg: string) => void;
  onClose: () => void;
}

export const RecognizeImageModal: React.FC<RecognizeImageModalProps> = ({
  initialImageFile,
  onInitialImageConsumed,
  useTraditionalChar = false,
  cloudStatus = null,
  onOpenAccount,
  onApplyFen,
  onStatus,
  onClose,
}) => {
  const [profiles, setProfiles] = useState<ProfileSummaryDto[]>([]);
  const [profileId, setProfileId] = useState('');
  const [sideToMove, setSideToMove] = useState<'red' | 'black'>('red');
  const [imgLabel, setImgLabel] = useState<string | null>(null);
  const [imgBase64, setImgBase64] = useState<string | null>(null);
  const [imgPreviewUrl, setImgPreviewUrl] = useState<string | null>(null);
  const [croppedPreviewUrl, setCroppedPreviewUrl] = useState<string | null>(null);
  const [cropMode, setCropMode] = useState<'board' | 'full'>('board');
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxZoom, setLightboxZoom] = useState(1);
  const [lightboxSource, setLightboxSource] = useState<'board' | 'full'>('board');
  const [isDragging, setIsDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<StaticRecognitionResultDto | null>(null);
  const [editableFen, setEditableFen] = useState('');
  const [previewFlipped, setPreviewFlipped] = useState(false);
  const [showFenEditor, setShowFenEditor] = useState(false);
  const [fenCopied, setFenCopied] = useState(false);
  const [usageTick, setUsageTick] = useState(0);
  const visionQuota = getVisionQuota(cloudStatus);
  void usageTick;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const currentFileRef = useRef<File | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const croppedUrlRef = useRef<string | null>(null);
  const recognizeSeqRef = useRef(0);
  const sideToMoveRef = useRef(sideToMove);
  const profileIdRef = useRef(profileId);
  const cloudStatusRef = useRef(cloudStatus);
  sideToMoveRef.current = sideToMove;
  profileIdRef.current = profileId;
  cloudStatusRef.current = cloudStatus;
  const tauriAvailable = isTauriRuntime();

  const replacePreviewUrl = useCallback((nextUrl: string | null) => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
    }
    previewUrlRef.current = nextUrl;
    setImgPreviewUrl(nextUrl);
  }, []);

  const replaceCroppedUrl = useCallback((nextUrl: string | null) => {
    if (croppedUrlRef.current && croppedUrlRef.current.startsWith('blob:')) {
      URL.revokeObjectURL(croppedUrlRef.current);
    }
    croppedUrlRef.current = nextUrl;
    setCroppedPreviewUrl(nextUrl);
  }, []);

  useEffect(() => {
    return () => {
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
      if (croppedUrlRef.current && croppedUrlRef.current.startsWith('blob:')) {
        URL.revokeObjectURL(croppedUrlRef.current);
        croppedUrlRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    void linkListProfiles()
      .then((list) => {
        setProfiles(list);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!imgPreviewUrl || !res?.geometry) {
      replaceCroppedUrl(null);
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      const rect = computeBoardCropRect(res.geometry, img.naturalWidth, img.naturalHeight);
      if (!rect) {
        replaceCroppedUrl(null);
        return;
      }
      const canvas = document.createElement('canvas');
      canvas.width = rect.sw;
      canvas.height = rect.sh;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        replaceCroppedUrl(null);
        return;
      }
      ctx.drawImage(img, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, rect.sw, rect.sh);
      canvas.toBlob((blob) => {
        if (cancelled) return;
        if (blob) {
          const blobUrl = URL.createObjectURL(blob);
          replaceCroppedUrl(blobUrl);
          setCropMode('board');
        } else {
          try {
            replaceCroppedUrl(canvas.toDataURL('image/png'));
            setCropMode('board');
          } catch {
            replaceCroppedUrl(null);
          }
        }
      }, 'image/png');
    };
    img.onerror = () => {
      if (!cancelled) replaceCroppedUrl(null);
    };
    img.src = imgPreviewUrl;
    return () => {
      cancelled = true;
    };
  }, [imgPreviewUrl, res, replaceCroppedUrl]);

  useEffect(() => {
    if (!lightboxOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setLightboxOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [lightboxOpen]);

  const runRecognizeWithBase64 = useCallback(
    async (base64Override?: string) => {
      const targetBase64 = base64Override ?? imgBase64;
      if (!targetBase64) return;
      if (!tauriAvailable) {
        setErr('图片识局仅支持桌面客户端运行，请在桌面版中使用');
        return;
      }
      const currentQuota = getVisionQuota(cloudStatusRef.current);
      if (!currentQuota.allowed) {
        setErr(currentQuota.reason || '今日 AI 识谱次数已用完，请登录或升级 Pro 会员');
        return;
      }
      const seq = ++recognizeSeqRef.current;
      setBusy(true);
      setErr(null);
      setShowFenEditor(false);
      setFenCopied(false);
      try {
        const out = await linkRecognizeImage({
          base64Bytes: targetBase64,
          profileId: profileIdRef.current || undefined,
          sideToMove: sideToMoveRef.current,
        });
        if (seq !== recognizeSeqRef.current) return;
        recordDailyUsage('visionRecognize');
        setUsageTick((t) => t + 1);
        setRes(out);
        setEditableFen(replaceFenTurn(out.fen, sideToMoveRef.current));
        setPreviewFlipped(out.orientation === 'black_bottom');
      } catch (e) {
        if (seq !== recognizeSeqRef.current) return;
        setErr(String(e));
      } finally {
        if (seq === recognizeSeqRef.current) {
          setBusy(false);
        }
      }
    },
    [imgBase64, tauriAvailable],
  );

  const loadImageFile = useCallback(
    async (file: File, fallbackLabel = '已载入图片') => {
      const mime = file.type.toLowerCase();
      const isImage = mime ? SUPPORTED_IMAGE_MIMES.has(mime) : IMAGE_EXT_RE.test(file.name);
      if (!isImage) {
        setErr('请上传 PNG、JPG、WebP 或 BMP 格式的棋盘截图');
        return;
      }
      if (file.size > MAX_RECOGNIZE_IMAGE_BYTES) {
        setErr('图片体积超过 12MB 上限，请先裁剪或压缩后再识别');
        return;
      }
      recognizeSeqRef.current += 1;
      setErr(null);
      try {
        const ab = await file.arrayBuffer();
        const b64 = bytesToBase64(new Uint8Array(ab));
        currentFileRef.current = file;
        stashedAuthReturnImage = null;
        setImgBase64(b64);
        setImgLabel(file.name || fallbackLabel);
        replacePreviewUrl(URL.createObjectURL(file));
        replaceCroppedUrl(null);
        setCropMode('board');
        setLightboxOpen(false);
        setRes(null);
        setEditableFen('');
        setPreviewFlipped(false);
        setShowFenEditor(false);
        setFenCopied(false);
        if (tauriAvailable && getVisionQuota(cloudStatusRef.current).allowed) {
          void runRecognizeWithBase64(b64);
        }
      } catch {
        setErr('读取图片文件失败，请重试');
      }
    },
    [replacePreviewUrl, replaceCroppedUrl, tauriAvailable, runRecognizeWithBase64],
  );

  useEffect(() => {
    if (initialImageFile) {
      void loadImageFile(initialImageFile);
      onInitialImageConsumed?.();
      return;
    }
    if (
      stashedAuthReturnImage &&
      Date.now() - stashedAuthReturnImage.savedAt <= AUTH_RETURN_IMAGE_TTL_MS
    ) {
      const restored = stashedAuthReturnImage.file;
      stashedAuthReturnImage = null;
      void loadImageFile(restored);
    } else {
      stashedAuthReturnImage = null;
    }
  }, [initialImageFile, loadImageFile, onInitialImageConsumed]);

  const handleOpenAccount = useCallback(() => {
    if (currentFileRef.current) {
      stashedAuthReturnImage = { file: currentFileRef.current, savedAt: Date.now() };
    }
    onOpenAccount?.();
  }, [onOpenAccount]);

  useEffect(() => {
    const onPaste = (ev: ClipboardEvent) => {
      const items = ev.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (!blob) continue;
          ev.preventDefault();
          void loadImageFile(blob, '已从剪贴板读入图片');
          break;
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [loadImageFile]);

  const handleSideToMoveChange = useCallback((nextSide: 'red' | 'black') => {
    setSideToMove(nextSide);
    setEditableFen((prev) => (prev.trim() ? replaceFenTurn(prev, nextSide) : prev));
  }, []);

  const handleCopyFen = useCallback(async () => {
    const fenText = editableFen.trim() || res?.fen || '';
    if (!fenText) return;
    try {
      await navigator.clipboard.writeText(fenText);
      setFenCopied(true);
      onStatus?.('已复制识别出的 FEN 编码');
      window.setTimeout(() => setFenCopied(false), 1800);
    } catch {
      setErr('复制 FEN 失败，请展开手动复制');
    }
  }, [editableFen, res, onStatus]);

  const openLightbox = useCallback(
    (sourceOverride?: 'board' | 'full') => {
      if (!imgPreviewUrl) return;
      setLightboxSource(sourceOverride ?? (croppedPreviewUrl ? cropMode : 'full'));
      setLightboxZoom(1);
      setLightboxOpen(true);
    },
    [imgPreviewUrl, croppedPreviewUrl, cropMode],
  );

  const parsedPreview = useMemo(() => {
    const trimmed = editableFen.trim();
    if (!trimmed) return null;
    return parseFenToPieces(trimmed);
  }, [editableFen]);

  const lowConfidence =
    res !== null && res.confidencePct !== null && res.confidencePct < LOW_CONFIDENCE_THRESHOLD;
  const hasWarnings = res !== null && (res.warnings.length > 0 || !res.validSetup);
  const needsReview = lowConfidence || hasWarnings || (res !== null && !parsedPreview);

  const applyRecognizedFen = (targetWorkspace: 'study' | 'setup') => {
    const fenToApply = editableFen.trim() || res?.fen || '';
    if (!fenToApply) return;
    const ok = onApplyFen(fenToApply, { flipped: previewFlipped, targetWorkspace });
    if (!ok) {
      setErr('FEN 格式不合法，未能载入棋盘（请检查盘面编码或先修正后再试）');
      return;
    }
    const pieceTotal = parsedPreview ? parsedPreview.pieces.length : (res?.pieceCount ?? 0);
    onStatus?.(
      targetWorkspace === 'setup'
        ? `图片识局已载入「局面编辑」（${pieceTotal} 子）`
        : `图片识局已导入（${pieceTotal} 子）`,
    );
    onClose();
  };

  const quotaLabel =
    visionQuota.limit === null
      ? 'Pro 会员 · 今日识谱不限次'
      : visionQuota.tier === 'pro'
        ? `Pro 会员 · 今日剩余识谱 ${visionQuota.remaining}/${visionQuota.limit} 次`
        : visionQuota.tier === 'free'
          ? `免费账号 · 今日剩余识谱 ${visionQuota.remaining}/${visionQuota.limit} 次`
          : `游客体验 · 今日剩余识谱 ${visionQuota.remaining}/${visionQuota.limit} 次`;

  const dragHandlers = {
    onDragEnter: (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      setIsDragging(true);
    },
    onDragOver: (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      setIsDragging(true);
    },
    onDragLeave: (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
        setIsDragging(false);
      }
    },
    onDrop: (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      setIsDragging(false);
      const file = e.dataTransfer.files?.[0];
      if (file) {
        void loadImageFile(file);
      }
    },
  };

  const showingCropped = cropMode === 'board' && Boolean(croppedPreviewUrl);
  const activeOriginalUrl = showingCropped ? croppedPreviewUrl : imgPreviewUrl;
  const lightboxUrl =
    lightboxSource === 'board' && croppedPreviewUrl ? croppedPreviewUrl : imgPreviewUrl;

  return (
    <div className="space-y-3">
      {!res && (
        <p className="text-xs xq-text-secondary">
          支持拖入、选择本地棋盘截图，或直接{' '}
          <kbd className="px-1 py-0.5 rounded border xq-border">Ctrl/Cmd+V</kbd>{' '}
          粘贴剪贴板图片，载入后将自动开始识别。
        </p>
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept=".png,.jpg,.jpeg,.webp,.bmp,image/png,image/jpeg,image/webp,image/bmp"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) {
            void loadImageFile(file);
          }
        }}
      />

      {!res ? (
        <div
          {...dragHandlers}
          className={`rounded-lg border-2 border-dashed p-4 flex flex-col items-center justify-center gap-2.5 transition-colors ${
            isDragging
              ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-accent-gold)]/10'
              : 'xq-border bg-[var(--xq-bg-canvas)]'
          }`}
        >
          {imgPreviewUrl ? (
            <div className="relative inline-flex items-center justify-center">
              <img
                src={imgPreviewUrl}
                alt="待识别棋盘"
                onClick={() => !busy && openLightbox('full')}
                className={`max-h-56 rounded border xq-border object-contain ${
                  busy ? 'opacity-65' : 'cursor-zoom-in'
                }`}
              />
              {busy && (
                <div className="absolute inset-0 rounded bg-black/35 flex flex-col items-center justify-center gap-1.5 text-white text-xs font-medium">
                  <Loader2 className="w-5 h-5 animate-spin" />
                  <span>正在识别棋盘…</span>
                </div>
              )}
            </div>
          ) : (
            <ImageIcon className="w-7 h-7 xq-text-muted opacity-70" />
          )}
          <div className="text-xs xq-text-secondary text-center truncate max-w-full">
            {imgLabel ? `已载入：${imgLabel}` : '拖入棋盘截图、点击选图，或直接按 Ctrl/Cmd+V 粘贴'}
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
              className="px-3 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer disabled:opacity-45"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{imgPreviewUrl ? '更换图片' : '选择图片文件'}</span>
            </button>
            {imgBase64 && (
              <button
                type="button"
                disabled={busy || !tauriAvailable}
                onClick={() => void runRecognizeWithBase64()}
                className="px-3.5 py-1.5 rounded-md xq-btn-primary text-xs flex items-center gap-1 cursor-pointer disabled:opacity-45"
              >
                {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Clipboard className="w-3.5 h-3.5" />}
                <span>{busy ? '识别中…' : '开始识别'}</span>
              </button>
            )}
            {profiles.length > 0 && (
              <ThemeSelect
                value={profileId}
                options={[
                  { value: '', label: '方案：自动识别' },
                  ...profiles.map((p) => ({ value: p.id, label: `方案：${p.name}` })),
                ]}
                onChange={setProfileId}
                ariaLabel="参考模板方案"
                containerClassName="w-auto min-w-[136px]"
                triggerClassName="px-2.5 py-1.5 text-xs"
              />
            )}
          </div>
          <div className="text-[11px] xq-text-muted flex items-center gap-2 flex-wrap justify-center">
            <span>{quotaLabel}</span>
            {visionQuota.tier !== 'pro' && onOpenAccount && (
              <button
                type="button"
                onClick={handleOpenAccount}
                className="text-[var(--xq-accent-gold)] hover:underline cursor-pointer"
              >
                {visionQuota.tier === 'guest' ? '登录享更多额度' : '升级 Pro 享高配额'}
              </button>
            )}
          </div>
          {!tauriAvailable && (
            <div className="text-xs xq-text-muted">当前为浏览器预览模式，图片识局需在桌面端运行</div>
          )}
        </div>
      ) : (
        <div
          {...dragHandlers}
          className={`rounded-lg border px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs transition-colors ${
            isDragging
              ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-accent-gold)]/10'
              : 'xq-border bg-[var(--xq-bg-canvas)]'
          }`}
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="xq-text-primary truncate font-medium">
              {imgLabel ? `已载入：${imgLabel}` : '已载入图片'}
            </div>
            <div className="text-[11px] xq-text-muted flex items-center gap-2 flex-wrap">
              <span>{quotaLabel}</span>
              {visionQuota.tier !== 'pro' && onOpenAccount && (
                <button
                  type="button"
                  onClick={handleOpenAccount}
                  className="text-[var(--xq-accent-gold)] hover:underline cursor-pointer"
                >
                  {visionQuota.tier === 'guest' ? '登录享更多额度' : '升级 Pro 享高配额'}
                </button>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            {profiles.length > 0 && (
              <ThemeSelect
                value={profileId}
                options={[
                  { value: '', label: '自动方案' },
                  ...profiles.map((p) => ({ value: p.id, label: p.name })),
                ]}
                onChange={setProfileId}
                ariaLabel="参考模板方案"
                containerClassName="w-auto min-w-[110px]"
                triggerClassName="px-2 py-1 text-xs"
              />
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => fileInputRef.current?.click()}
              className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer disabled:opacity-45"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>更换图片</span>
            </button>
            <button
              type="button"
              disabled={!imgBase64 || busy || !tauriAvailable}
              onClick={() => void runRecognizeWithBase64()}
              className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer disabled:opacity-45"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Clipboard className="w-3.5 h-3.5" />}
              <span>{busy ? '识别中…' : '重新识别'}</span>
            </button>
          </div>
        </div>
      )}

      {err && (
        <div className="p-2.5 rounded-md border border-[var(--xq-accent-crimson)]/45 bg-[var(--xq-accent-crimson)]/10 text-xs text-[var(--xq-accent-crimson)] flex items-center justify-between gap-2">
          <span>{err}</span>
          {!visionQuota.allowed && onOpenAccount && (
            <button
              type="button"
              onClick={handleOpenAccount}
              className="px-2.5 py-1 rounded xq-btn-primary text-[11px] shrink-0 cursor-pointer"
            >
              {visionQuota.tier === 'guest' ? '立即登录' : '升级 Pro'}
            </button>
          )}
        </div>
      )}

      {res && (
        <div className="rounded-lg border xq-border p-3 bg-[var(--xq-bg-surface)] space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium xq-text-primary">
              识别完成 · {parsedPreview ? parsedPreview.pieces.length : res.pieceCount} 子 ·{' '}
              {res.orientation === 'red_bottom' ? '红在下' : '黑在下'} ·{' '}
              <span
                className={
                  sideToMove === 'red' ? 'text-[var(--xq-accent-crimson)]' : 'xq-text-primary'
                }
              >
                {sideToMove === 'red' ? '红先' : '黑先'}
              </span>
            </span>
            {res.confidencePct !== null && (
              <span
                className={`font-mono-tabular font-medium ${
                  lowConfidence
                    ? 'text-[var(--xq-accent-gold)]'
                    : 'text-[var(--xq-accent-jade)]'
                }`}
              >
                置信度 {res.confidencePct}%
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-stretch">
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-[11px] xq-text-muted gap-2">
                <span>{showingCropped ? '原图（棋盘特写）' : '原图'}</span>
                <div className="flex items-center gap-2">
                  {croppedPreviewUrl && (
                    <button
                      type="button"
                      onClick={() => setCropMode((m) => (m === 'board' ? 'full' : 'board'))}
                      className="inline-flex items-center gap-1 xq-text-secondary hover:text-[var(--xq-text-primary)] cursor-pointer"
                      title={showingCropped ? '切换为完整截图' : '聚焦裁剪到棋盘区域'}
                    >
                      {showingCropped ? (
                        <Maximize2 className="w-3 h-3" />
                      ) : (
                        <Crop className="w-3 h-3" />
                      )}
                      <span>{showingCropped ? '完整原图' : '聚焦棋盘'}</span>
                    </button>
                  )}
                  {imgPreviewUrl && (
                    <button
                      type="button"
                      onClick={() => openLightbox()}
                      className="inline-flex items-center gap-1 xq-text-secondary hover:text-[var(--xq-text-primary)] cursor-pointer"
                      title="放大查看原图"
                    >
                      <ZoomIn className="w-3 h-3" />
                      <span>放大</span>
                    </button>
                  )}
                </div>
              </div>
              <div className="relative group flex-1 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] p-2 flex items-center justify-center min-h-[240px]">
                {activeOriginalUrl ? (
                  <>
                    <img
                      src={activeOriginalUrl}
                      alt={showingCropped ? '棋盘区域特写' : '待识别棋盘原图'}
                      onClick={() => openLightbox()}
                      className="max-h-[270px] w-auto max-w-full rounded object-contain cursor-zoom-in transition-transform duration-150"
                    />
                    <span className="pointer-events-none absolute bottom-2 right-2 px-1.5 py-0.5 rounded bg-black/55 text-white text-[10px] opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1">
                      <ZoomIn className="w-3 h-3" />
                      <span>点击放大</span>
                    </span>
                  </>
                ) : (
                  <span className="xq-text-muted">无原图预览</span>
                )}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between text-[11px] xq-text-muted">
                <span>识别局面预览（{previewFlipped ? '黑在下' : '红在下'}）</span>
                <button
                  type="button"
                  onClick={() => setPreviewFlipped((f) => !f)}
                  className="inline-flex items-center gap-1 xq-text-secondary hover:text-[var(--xq-text-primary)] cursor-pointer"
                  title="切换视角（导入后同步生效）"
                >
                  <ArrowUpDown className="w-3 h-3" />
                  <span>翻转视角</span>
                </button>
              </div>
              <div className="flex-1 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] p-2 flex items-center justify-center min-h-[240px]">
                {parsedPreview ? (
                  <MiniBoardPreview
                    pieces={parsedPreview.pieces}
                    flipped={previewFlipped}
                    useTraditionalChar={useTraditionalChar}
                    className="max-w-[235px] border-0"
                  />
                ) : (
                  <div className="text-center xq-text-muted px-3 leading-relaxed">
                    当前 FEN 编码无效，请展开检查或重新识别
                  </div>
                )}
              </div>
            </div>
          </div>

          {(hasWarnings || lowConfidence) && (
            <div className="px-2.5 py-1.5 rounded-md border border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/10 text-[var(--xq-accent-gold)] space-y-1">
              <div className="flex items-center gap-1.5 font-medium">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {lowConfidence && res.warnings.length === 0
                    ? '置信度偏低，建议对照左侧棋盘核对，或点「摆棋微调」修正'
                    : '检测到盘面异常，建议先进入「摆棋微调」核对修正'}
                </span>
              </div>
              {res.warnings.length > 0 && (
                <div className="space-y-0.5 pl-5">
                  {res.warnings.map((w, i) => (
                    <div key={i}>• {w}</div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-3 text-[11px]">
            <button
              type="button"
              onClick={() => void handleCopyFen()}
              className="inline-flex items-center gap-1 xq-text-secondary hover:text-[var(--xq-text-primary)] cursor-pointer"
            >
              {fenCopied ? (
                <Check className="w-3.5 h-3.5 text-[var(--xq-accent-jade)]" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{fenCopied ? '已复制 FEN' : '复制 FEN'}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowFenEditor((v) => !v)}
              aria-expanded={showFenEditor}
              className="inline-flex items-center gap-1 xq-text-secondary hover:text-[var(--xq-text-primary)] cursor-pointer"
            >
              <span>{showFenEditor ? '收起 FEN' : '编辑 FEN'}</span>
              {showFenEditor ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          {showFenEditor && (
            <input
              type="text"
              value={editableFen}
              onChange={(e) => {
                const nextVal = e.target.value;
                setEditableFen(nextVal);
                setErr(null);
                const parsed = parseFenToPieces(nextVal);
                if (parsed) {
                  setSideToMove(parsed.turn);
                }
              }}
              aria-label="识别出的 FEN 编码"
              className="w-full font-mono-tabular text-[0.75rem] p-2 rounded border xq-border bg-[var(--xq-bg-canvas)] xq-text-primary"
            />
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t xq-border">
            <div className="flex items-center gap-2">
              <span className="xq-text-muted font-medium">轮走方</span>
              <div className="inline-flex items-center gap-0.5 p-0.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)]">
                <button
                  type="button"
                  onClick={() => handleSideToMoveChange('red')}
                  className={`px-2.5 py-1 rounded text-xs cursor-pointer transition-colors ${
                    sideToMove === 'red'
                      ? 'bg-[var(--xq-bg-active)] text-[var(--xq-accent-crimson)] font-semibold'
                      : 'xq-text-secondary hover:text-[var(--xq-text-primary)]'
                  }`}
                >
                  红先
                </button>
                <button
                  type="button"
                  onClick={() => handleSideToMoveChange('black')}
                  className={`px-2.5 py-1 rounded text-xs cursor-pointer transition-colors ${
                    sideToMove === 'black'
                      ? 'bg-[var(--xq-bg-active)] xq-text-primary font-semibold'
                      : 'xq-text-secondary hover:text-[var(--xq-text-primary)]'
                  }`}
                >
                  黑先
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {needsReview ? (
                <>
                  <button
                    type="button"
                    onClick={() => applyRecognizedFen('study')}
                    className="px-3 py-1.5 rounded-md xq-btn-secondary text-xs cursor-pointer"
                  >
                    仍导入「拆棋复盘」
                  </button>
                  <button
                    type="button"
                    onClick={() => applyRecognizedFen('setup')}
                    className="px-3.5 py-1.5 rounded-md xq-btn-primary text-xs flex items-center gap-1 cursor-pointer"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    <span>摆棋微调</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => applyRecognizedFen('setup')}
                    className="px-3 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    <span>摆棋微调</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => applyRecognizedFen('study')}
                    className="px-3.5 py-1.5 rounded-md xq-btn-primary text-xs cursor-pointer"
                  >
                    导入至「拆棋复盘」
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {lightboxOpen &&
        lightboxUrl &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label="原图放大预览"
            onClick={() => setLightboxOpen(false)}
            className="fixed inset-0 z-[70] bg-black/80 backdrop-blur-xs flex flex-col p-4 select-none"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-black/60 border border-white/15 text-white text-xs shrink-0"
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className="truncate font-medium max-w-[260px]">
                  {imgLabel || '棋盘原图'}
                </span>
                <span className="text-white/60">
                  {lightboxSource === 'board' && croppedPreviewUrl ? '棋盘特写' : '完整原图'} ·{' '}
                  {Math.round(lightboxZoom * 100)}%
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {croppedPreviewUrl && (
                  <button
                    type="button"
                    onClick={() => {
                      setLightboxSource((s) => (s === 'board' ? 'full' : 'board'));
                      setLightboxZoom(1);
                    }}
                    className="px-2 py-1 rounded bg-white/10 hover:bg-white/20 cursor-pointer flex items-center gap-1"
                  >
                    {lightboxSource === 'board' ? (
                      <Maximize2 className="w-3.5 h-3.5" />
                    ) : (
                      <Crop className="w-3.5 h-3.5" />
                    )}
                    <span>{lightboxSource === 'board' ? '完整原图' : '聚焦棋盘'}</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={lightboxZoom <= 1}
                  onClick={() => setLightboxZoom((z) => Math.max(1, Number((z - 0.5).toFixed(2))))}
                  className="p-1 rounded bg-white/10 hover:bg-white/20 cursor-pointer disabled:opacity-40"
                  title="缩小"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setLightboxZoom(1)}
                  className="px-2 py-1 rounded bg-white/10 hover:bg-white/20 cursor-pointer font-mono-tabular"
                  title="重置缩放"
                >
                  1×
                </button>
                <button
                  type="button"
                  disabled={lightboxZoom >= 3}
                  onClick={() => setLightboxZoom((z) => Math.min(3, Number((z + 0.5).toFixed(2))))}
                  className="p-1 rounded bg-white/10 hover:bg-white/20 cursor-pointer disabled:opacity-40"
                  title="放大"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setLightboxOpen(false)}
                  className="p-1 rounded bg-white/10 hover:bg-white/20 cursor-pointer ml-1"
                  title="关闭 (Esc)"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div
              onClick={() => setLightboxOpen(false)}
              onWheel={(e) => {
                e.preventDefault();
                const delta = e.deltaY < 0 ? 0.25 : -0.25;
                setLightboxZoom((z) => Math.min(3, Math.max(1, Number((z + delta).toFixed(2)))));
              }}
              className="flex-1 overflow-auto flex items-center justify-center mt-3"
            >
              <img
                src={lightboxUrl}
                alt="放大预览棋盘"
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setLightboxZoom((z) => (z > 1 ? 1 : 2));
                }}
                style={{
                  transform: `scale(${lightboxZoom})`,
                  transformOrigin: 'center center',
                }}
                className="max-h-[82vh] max-w-[90vw] rounded-lg shadow-2xl object-contain transition-transform duration-150 cursor-zoom-in"
              />
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
};
