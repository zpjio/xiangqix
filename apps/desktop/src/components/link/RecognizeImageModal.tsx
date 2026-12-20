import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Clipboard, Image as ImageIcon, Loader2, SlidersHorizontal, Upload } from 'lucide-react';
import type { CloudAccountStatus } from '../../cloudBridge';
import { isTauriRuntime } from '../../engineBridge';
import { getVisionQuota, recordDailyUsage } from '../../utils/featureGate';
import {
  bytesToBase64,
  linkListProfiles,
  linkRecognizeImage,
} from '../../linkBridge';
import type { ProfileSummaryDto, StaticRecognitionResultDto } from '../../types/link';
import type { WorkspaceMode } from '../../types/xiangqi';
import { ThemeSelect } from '../ThemeSelect';

const MAX_RECOGNIZE_IMAGE_BYTES = 12 * 1024 * 1024;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|bmp)$/i;
const SUPPORTED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/bmp']);

export interface RecognizeImageModalProps {
  initialImageFile?: File | null;
  onInitialImageConsumed?: () => void;
  cloudStatus?: CloudAccountStatus | null;
  onOpenAccount?: () => void;
  onApplyFen: (fen: string) => boolean;
  onSwitchWorkspace: (ws: WorkspaceMode) => void;
  onStatus?: (msg: string) => void;
  onClose: () => void;
}

export const RecognizeImageModal: React.FC<RecognizeImageModalProps> = ({
  initialImageFile,
  onInitialImageConsumed,
  cloudStatus = null,
  onOpenAccount,
  onApplyFen,
  onSwitchWorkspace,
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
  const [usageTick, setUsageTick] = useState(0);
  const visionQuota = getVisionQuota(cloudStatus);
  void usageTick;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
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
        setImgBase64(bytesToBase64(new Uint8Array(ab)));
        setImgLabel(file.name || fallbackLabel);
        replacePreviewUrl(URL.createObjectURL(file));
        setRes(null);
        setEditableFen('');
      } catch {
        setErr('读取图片文件失败，请重试');
      }
    },
    [replacePreviewUrl],
  );

  useEffect(() => {
    if (!initialImageFile) return;
    void loadImageFile(initialImageFile);
    onInitialImageConsumed?.();
  }, [initialImageFile, loadImageFile, onInitialImageConsumed]);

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
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  const applyRecognizedFen = (targetWorkspace: 'study' | 'setup') => {
    const fenToApply = editableFen.trim() || res?.fen || '';
    if (!fenToApply) return;
    const ok = onApplyFen(fenToApply);
    if (!ok) {
      setErr('FEN 格式不合法，未能载入棋盘（请检查盘面编码或先修正后再试）');
      return;
    }
    onSwitchWorkspace(targetWorkspace);
    onStatus?.(
      targetWorkspace === 'setup'
        ? `图片识局已载入「局面编辑」（${res?.pieceCount ?? 0} 子）`
        : `图片识局已导入（${res?.pieceCount ?? 0} 子）`,
    );
    onClose();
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
            onChange={setSideToMove}
            ariaLabel="轮走方"
            containerClassName="w-full"
            triggerClassName="px-2.5 py-1.5 text-xs"
          />
        </div>
      </div>

      <div
        onDragEnter={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsDragging(true);
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsDragging(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setIsDragging(false);
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsDragging(false);
          const file = e.dataTransfer.files?.[0];
          if (file) {
            void loadImageFile(file);
          }
        }}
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
          <span>
            {visionQuota.limit === null
              ? 'Pro 会员 · 今日识谱不限次'
              : visionQuota.tier === 'pro'
                ? `Pro 会员 · 今日剩余识谱 ${visionQuota.remaining}/${visionQuota.limit} 次`
                : visionQuota.tier === 'free'
                  ? `免费账号 · 今日剩余识谱 ${visionQuota.remaining}/${visionQuota.limit} 次`
                  : `游客体验 · 今日剩余识谱 ${visionQuota.remaining}/${visionQuota.limit} 次`}
          </span>
          {visionQuota.tier !== 'pro' && onOpenAccount && (
            <button
              type="button"
              onClick={onOpenAccount}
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

      {err && (
        <div className="p-2.5 rounded-md border border-[var(--xq-accent-crimson)]/45 bg-[var(--xq-accent-crimson)]/10 text-xs text-[var(--xq-accent-crimson)] flex items-center justify-between gap-2">
          <span>{err}</span>
          {!visionQuota.allowed && onOpenAccount && (
            <button
              type="button"
              onClick={onOpenAccount}
              className="px-2.5 py-1 rounded xq-btn-primary text-[11px] shrink-0 cursor-pointer"
            >
              {visionQuota.tier === 'guest' ? '立即登录' : '升级 Pro'}
            </button>
          )}
        </div>
      )}

      {res && (
        <div className="rounded-lg border xq-border p-3 bg-[var(--xq-bg-surface)] space-y-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium xq-text-primary">
              识别完成 · {res.pieceCount} 子 · {res.emptyCount} 空位 ·{' '}
              {res.orientation === 'red_bottom' ? '红在下' : '黑在下'}
            </span>
            {res.confidencePct !== null && (
              <span className="font-mono-tabular text-[var(--xq-accent-jade)]">
                置信度 {res.confidencePct}%
              </span>
            )}
          </div>
          <input
            type="text"
            value={editableFen}
            onChange={(e) => {
              setEditableFen(e.target.value);
              setErr(null);
            }}
            aria-label="识别出的 FEN 编码"
            className="w-full font-mono-tabular text-[0.75rem] p-2 rounded border xq-border bg-[var(--xq-bg-canvas)] xq-text-primary"
          />
          {res.warnings.length > 0 && (
            <div className="text-[var(--xq-accent-gold)] space-y-0.5">
              {res.warnings.map((w, i) => (
                <div key={i}>• {w}</div>
              ))}
            </div>
          )}
          <div className="flex justify-end gap-2 pt-1">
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
          </div>
        </div>
      )}
    </div>
  );
};
