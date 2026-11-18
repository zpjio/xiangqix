import React, { useEffect, useState } from 'react';
import { Upload } from 'lucide-react';
import type { Camp, WorkspaceMode } from '../../types/xiangqi';
import {
  bytesToBase64,
  connectClassifyImage,
  connectListPlatforms,
  connectPickBoardImage,
  isTauriRuntime,
  type ConnectPlatformDto,
} from '../../engineBridge';
import { ThemeSelect } from '../ThemeSelect';

export interface ImageRecognizeModalProps {
  onApplyFen: (fen: string) => boolean;
  onSwitchWorkspace: (ws: WorkspaceMode) => void;
  onStatus?: (msg: string) => void;
  onClose: () => void;
}

export const ImageRecognizeModal: React.FC<ImageRecognizeModalProps> = ({
  onApplyFen,
  onSwitchWorkspace,
  onStatus,
  onClose,
}) => {
  const [imgTurn, setImgTurn] = useState<Camp>('red');
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [imgPath, setImgPath] = useState('');
  const [imgBase64, setImgBase64] = useState<string | null>(null);
  const [imgBusy, setImgBusy] = useState(false);
  const [imgError, setImgError] = useState('');
  const [classifyNote, setClassifyNote] = useState('');
  const [ocrPlatforms, setOcrPlatforms] = useState<ConnectPlatformDto[]>([]);
  const [ocrPlatformId, setOcrPlatformId] = useState('tiantian_pc');

  useEffect(() => {
    void connectListPlatforms().then((list) => {
      setOcrPlatforms(list);
      if (list[0]) setOcrPlatformId((prev) => prev || list[0].id);
    });
  }, []);

  return (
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
          {uploadedFileName ? `已选：${uploadedFileName}` : '点击选图，或 Ctrl+V 粘贴截图'}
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
                  const note =
                    typeof result.confidence === 'number' && Number.isFinite(result.confidence)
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
  );
};
