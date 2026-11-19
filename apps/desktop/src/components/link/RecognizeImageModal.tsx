import React, { useEffect, useState } from 'react';
import { Clipboard, Image as ImageIcon, Loader2, Upload } from 'lucide-react';
import { isTauriRuntime } from '../../engineBridge';
import {
  bytesToBase64,
  linkListProfiles,
  linkPickBoardImage,
  linkRecognizeImage,
} from '../../linkBridge';
import type { ProfileSummaryDto, StaticRecognitionResultDto } from '../../types/link';
import type { WorkspaceMode } from '../../types/xiangqi';

export interface RecognizeImageModalProps {
  onApplyFen: (fen: string) => boolean;
  onSwitchWorkspace: (ws: WorkspaceMode) => void;
  onStatus?: (msg: string) => void;
  onClose: () => void;
}

export const RecognizeImageModal: React.FC<RecognizeImageModalProps> = ({
  onApplyFen,
  onSwitchWorkspace,
  onStatus,
  onClose,
}) => {
  const [profiles, setProfiles] = useState<ProfileSummaryDto[]>([]);
  const [profileId, setProfileId] = useState('');
  const [sideToMove, setSideToMove] = useState<'red' | 'black'>('red');
  const [imgPath, setImgPath] = useState<string | null>(null);
  const [imgBase64, setImgBase64] = useState<string | null>(null);
  const [imgPreviewUrl, setImgPreviewUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<StaticRecognitionResultDto | null>(null);

  useEffect(() => {
    void linkListProfiles()
      .then((list) => {
        setProfiles(list);
        if (list.length > 0 && list[0]) setProfileId(list[0].id);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const onPaste = (ev: ClipboardEvent) => {
      const items = ev.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (!blob) continue;
          ev.preventDefault();
          void blob.arrayBuffer().then((ab) => {
            const buf = new Uint8Array(ab);
            setImgBase64(bytesToBase64(buf));
            setImgPath(null);
            setImgPreviewUrl(URL.createObjectURL(blob));
            setRes(null);
            setErr(null);
          });
          break;
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, []);

  const pickFile = async () => {
    setErr(null);
    try {
      if (isTauriRuntime()) {
        const p = await linkPickBoardImage();
        if (!p) return;
        setImgPath(p);
        setImgBase64(null);
        setImgPreviewUrl(null);
        setRes(null);
      } else {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/*';
        input.onchange = () => {
          const file = input.files?.[0];
          if (!file) return;
          void file.arrayBuffer().then((ab) => {
            setImgBase64(bytesToBase64(new Uint8Array(ab)));
            setImgPath(file.name);
            setImgPreviewUrl(URL.createObjectURL(file));
            setRes(null);
          });
        };
        input.click();
      }
    } catch (e) {
      setErr(String(e));
    }
  };

  const runRecognize = async () => {
    setBusy(true);
    setErr(null);
    setRes(null);
    try {
      const out = await linkRecognizeImage({
        path: imgBase64 ? undefined : (imgPath ?? undefined),
        base64Bytes: imgBase64 ?? undefined,
        profileId: profileId || undefined,
        sideToMove,
      });
      setRes(out);
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  const applyToStudy = () => {
    if (!res) return;
    const ok = onApplyFen(res.fen);
    if (!ok) {
      setErr('识别出的 FEN 未能载入棋盘');
      return;
    }
    onSwitchWorkspace('study');
    onStatus?.(`图片识局已导入（${res.pieceCount} 子）`);
    onClose();
  };

  return (
    <div className="space-y-4">
      <p className="text-xs xq-text-secondary">
        支持选择本地棋盘截图或直接 <kbd className="px-1 py-0.5 rounded border xq-border">Ctrl/Cmd+V</kbd>{' '}
        粘贴剪贴板图片。优先使用已采样模板，安装 AI 模型后自动启用混合增强。
      </p>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
        <label className="space-y-1">
          <span className="xq-text-muted block">参考模板方案</span>
          <select
            value={profileId}
            onChange={(e) => setProfileId(e.target.value)}
            className="w-full px-2.5 py-1.5 rounded border xq-border bg-[var(--xq-bg-canvas)] xq-text-primary"
          >
            <option value="">自动（AI 模型 / 开局自举）</option>
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1">
          <span className="xq-text-muted block">轮走方</span>
          <select
            value={sideToMove}
            onChange={(e) => setSideToMove(e.target.value as 'red' | 'black')}
            className="w-full px-2.5 py-1.5 rounded border xq-border bg-[var(--xq-bg-canvas)] xq-text-primary"
          >
            <option value="red">红方先行</option>
            <option value="black">黑方先行</option>
          </select>
        </label>
      </div>

      <div className="rounded-lg border border-dashed xq-border p-4 flex flex-col items-center justify-center gap-2 bg-[var(--xq-bg-canvas)]">
        {imgPreviewUrl ? (
          <img src={imgPreviewUrl} alt="待识别棋盘" className="max-h-48 rounded" />
        ) : (
          <ImageIcon className="w-7 h-7 xq-text-muted opacity-70" />
        )}
        <div className="text-xs xq-text-secondary text-center">
          {imgPath
            ? `已选择：${imgPath}`
            : imgBase64
              ? '已从剪贴板读入图片'
              : '尚未选择或粘贴图片'}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void pickFile()}
            className="px-3 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>选择图片文件</span>
          </button>
          <button
            type="button"
            disabled={(!imgPath && !imgBase64) || busy}
            onClick={() => void runRecognize()}
            className="px-3.5 py-1.5 rounded-md xq-btn-primary text-xs flex items-center gap-1 cursor-pointer disabled:opacity-45"
          >
            {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Clipboard className="w-3.5 h-3.5" />}
            <span>{busy ? '识别中…' : '开始识别'}</span>
          </button>
        </div>
      </div>

      {err && (
        <div className="p-2.5 rounded-md border border-[var(--xq-accent-crimson)]/45 bg-[var(--xq-accent-crimson)]/10 text-xs text-[var(--xq-accent-crimson)]">
          {err}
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
          <div className="font-mono-tabular text-[0.75rem] p-2 rounded bg-[var(--xq-bg-canvas)] xq-text-secondary break-all">
            {res.fen}
          </div>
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
              onClick={applyToStudy}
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
