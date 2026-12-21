import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  ChevronDown,
  ChevronUp,
  Clipboard,
  Image as ImageIcon,
  Loader2,
  SlidersHorizontal,
  Upload,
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
import type { ProfileSummaryDto, StaticRecognitionResultDto } from '../../types/link';
import type { WorkspaceMode } from '../../types/xiangqi';
import { MiniBoardPreview } from '../MiniBoardPreview';
import { ThemeSelect } from '../ThemeSelect';

const MAX_RECOGNIZE_IMAGE_BYTES = 12 * 1024 * 1024;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|bmp)$/i;
const SUPPORTED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/bmp']);
const LOW_CONFIDENCE_THRESHOLD = 90;
const AUTH_RETURN_IMAGE_TTL_MS = 10 * 60 * 1000;
let stashedAuthReturnImage: { file: File; savedAt: number } | null = null;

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
  const [isDragging, setIsDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<StaticRecognitionResultDto | null>(null);
  const [editableFen, setEditableFen] = useState('');
  const [previewFlipped, setPreviewFlipped] = useState(false);
  const [showFenEditor, setShowFenEditor] = useState(false);
  const [usageTick, setUsageTick] = useState(0);
  const visionQuota = getVisionQuota(cloudStatus);
  void usageTick;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const currentFileRef = useRef<File | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const tauriAvailable = isTauriRuntime();

  const replacePreviewUrl = useCallback((nextUrl: string | null) => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
    }
    previewUrlRef.current = nextUrl;
    setImgPreviewUrl(nextUrl);
  }, []);

  useEffect(() => {
    return () => {
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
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
      setErr(null);
      try {
        const ab = await file.arrayBuffer();
        currentFileRef.current = file;
        stashedAuthReturnImage = null;
        setImgBase64(bytesToBase64(new Uint8Array(ab)));
        setImgLabel(file.name || fallbackLabel);
        replacePreviewUrl(URL.createObjectURL(file));
        setRes(null);
        setEditableFen('');
        setPreviewFlipped(false);
        setShowFenEditor(false);
      } catch {
        setErr('读取图片文件失败，请重试');
      }
    },
    [replacePreviewUrl],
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

  const runRecognize = async () => {
    if (!imgBase64 || busy) return;
    if (!tauriAvailable) {
      setErr('图片识局仅支持桌面客户端运行，请在桌面版中使用');
      return;
    }
    const currentQuota = getVisionQuota(cloudStatus);
    if (!currentQuota.allowed) {
      setErr(currentQuota.reason || '今日 AI 识谱次数已用完，请登录或升级 Pro 会员');
      return;
    }
    setBusy(true);
    setErr(null);
    setRes(null);
    setEditableFen('');
    setShowFenEditor(false);
    try {
      const out = await linkRecognizeImage({
        base64Bytes: imgBase64,
        profileId: profileId || undefined,
        sideToMove,
      });
      recordDailyUsage('visionRecognize');
      setUsageTick((t) => t + 1);
      setRes(out);
      setEditableFen(out.fen);
      setPreviewFlipped(out.orientation === 'black_bottom');
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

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

  return (
    <div className="space-y-3.5">
      <p className="text-xs xq-text-secondary">
        支持拖入、选择本地棋盘截图，或直接{' '}
        <kbd className="px-1 py-0.5 rounded border xq-border">Ctrl/Cmd+V</kbd>{' '}
        粘贴剪贴板图片。默认自动匹配 AI 模型或开局自举。
      </p>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
        <div className="space-y-1">
          <span className="xq-text-muted block">参考模板方案</span>
          <ThemeSelect
            value={profileId}
            options={[
              { value: '', label: '自动（AI 模型 / 开局自举）' },
              ...profiles.map((p) => ({ value: p.id, label: p.name })),
            ]}
            onChange={setProfileId}
            ariaLabel="参考模板方案"
            containerClassName="w-full"
            triggerClassName="px-2.5 py-1.5 text-xs"
          />
        </div>
        <div className="space-y-1">
          <span className="xq-text-muted block">轮走方</span>
          <ThemeSelect<'red' | 'black'>
            value={sideToMove}
            options={[
              { value: 'red', label: '红方先行' },
              { value: 'black', label: '黑方先行' },
            ]}
            onChange={handleSideToMoveChange}
            ariaLabel="轮走方"
            containerClassName="w-full"
            triggerClassName="px-2.5 py-1.5 text-xs"
          />
        </div>
      </div>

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
            <img
              src={imgPreviewUrl}
              alt="待识别棋盘"
              className="max-h-52 rounded border xq-border object-contain"
            />
          ) : (
            <ImageIcon className="w-7 h-7 xq-text-muted opacity-70" />
          )}
          <div className="text-xs xq-text-secondary text-center truncate max-w-full">
            {imgLabel ? `已载入：${imgLabel}` : '拖入棋盘截图、点击选图，或直接按 Ctrl/Cmd+V 粘贴'}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-3 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{imgPreviewUrl ? '更换图片' : '选择图片文件'}</span>
            </button>
            <button
              type="button"
              disabled={!imgBase64 || busy || !tauriAvailable}
              onClick={() => void runRecognize()}
              className="px-3.5 py-1.5 rounded-md xq-btn-primary text-xs flex items-center gap-1 cursor-pointer disabled:opacity-45"
            >
              {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Clipboard className="w-3.5 h-3.5" />}
              <span>{busy ? '识别中…' : '开始识别'}</span>
            </button>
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
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>更换图片</span>
            </button>
            <button
              type="button"
              disabled={!imgBase64 || busy || !tauriAvailable}
              onClick={() => void runRecognize()}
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
        <div className="rounded-lg border xq-border p-3 bg-[var(--xq-bg-surface)] space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium xq-text-primary">
              识别完成 · {parsedPreview ? parsedPreview.pieces.length : res.pieceCount} 子 ·{' '}
              {res.orientation === 'red_bottom' ? '红在下' : '黑在下'}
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
              <div className="flex items-center justify-between text-[11px] xq-text-muted">
                <span>原图</span>
                <span>核对参考</span>
              </div>
              <div className="flex-1 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] p-2 flex items-center justify-center min-h-[220px]">
                {imgPreviewUrl ? (
                  <img
                    src={imgPreviewUrl}
                    alt="待识别棋盘原图"
                    className="max-h-[250px] w-auto max-w-full rounded object-contain"
                  />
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
              <div className="flex-1 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] p-2 flex items-center justify-center min-h-[220px]">
                {parsedPreview ? (
                  <MiniBoardPreview
                    pieces={parsedPreview.pieces}
                    flipped={previewFlipped}
                    useTraditionalChar={useTraditionalChar}
                    className="max-w-[225px] border-0"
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
            <div className="p-2.5 rounded-md border border-[var(--xq-accent-gold)]/45 bg-[var(--xq-accent-gold)]/10 text-[var(--xq-accent-gold)] space-y-1">
              <div className="flex items-center gap-1.5 font-medium">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {lowConfidence && res.warnings.length === 0
                    ? '识别置信度偏低，建议对照原图核对后再分析，或先进入「摆棋微调」修正'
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

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="xq-text-muted">轮走方</span>
              <div className="inline-flex items-center gap-0.5 p-0.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)]">
                <button
                  type="button"
                  onClick={() => handleSideToMoveChange('red')}
                  className={`px-2.5 py-0.5 rounded text-xs cursor-pointer transition-colors ${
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
                  className={`px-2.5 py-0.5 rounded text-xs cursor-pointer transition-colors ${
                    sideToMove === 'black'
                      ? 'bg-[var(--xq-bg-active)] xq-text-primary font-semibold'
                      : 'xq-text-secondary hover:text-[var(--xq-text-primary)]'
                  }`}
                >
                  黑先
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowFenEditor((v) => !v)}
              aria-expanded={showFenEditor}
              className="inline-flex items-center gap-1 text-xs xq-text-secondary hover:text-[var(--xq-text-primary)] cursor-pointer"
            >
              <span>{showFenEditor ? '收起 FEN 编码' : '查看 / 编辑 FEN'}</span>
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

          <div className="flex justify-end gap-2 pt-2 border-t xq-border">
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
      )}
    </div>
  );
};
