import React, { useState } from 'react';
import { AlertTriangle, ShieldAlert, X } from 'lucide-react';

export interface AutoPlayConfirmModalProps {
  riskText: string;
  alreadyAccepted: boolean;
  onConfirm: () => Promise<void>;
  onCancel: () => void;
}

export const AutoPlayConfirmModal: React.FC<AutoPlayConfirmModalProps> = ({
  riskText,
  alreadyAccepted,
  onConfirm,
  onCancel,
}) => {
  const [checked, setChecked] = useState(alreadyAccepted);
  const [busy, setBusy] = useState(false);

  return (
    <div
      onClick={onCancel}
      className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-[var(--xq-bg-backdrop)]"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md rounded-xl border border-[var(--xq-accent-crimson)]/50 xq-elevated shadow-2xl p-5 space-y-4"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 text-[var(--xq-accent-crimson)]">
            <ShieldAlert className="w-5 h-5 shrink-0" />
            <h3 className="font-serif-sc font-bold text-base">启用自动走棋风险确认</h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="关闭"
            className="p-1 rounded xq-text-muted hover:text-[var(--xq-text-primary)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="rounded-lg border border-[var(--xq-accent-crimson)]/35 bg-[var(--xq-accent-crimson)]/10 p-3 text-xs leading-relaxed xq-text-primary space-y-2">
          <p>{riskText}</p>
          <p className="flex items-center gap-1.5 text-[0.75rem] xq-text-secondary">
            <AlertTriangle className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
            <span>运行时移动鼠标或按全局急停热键将立即安全暂停；本软件不提供反作弊规避。</span>
          </p>
        </div>

        <label className="flex items-start gap-2 text-xs xq-text-primary cursor-pointer select-none">
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => setChecked(e.target.checked)}
            className="mt-0.5 accent-[var(--xq-accent-crimson)]"
          />
          <span>我已阅读并了解风险，确认仅用于个人授权研究与练习，后果由本人承担。</span>
        </label>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onCancel}
            className="px-3 py-1.5 rounded-md xq-btn-secondary text-xs cursor-pointer"
          >
            保持观棋
          </button>
          <button
            type="button"
            disabled={!checked || busy}
            onClick={() => {
              setBusy(true);
              void onConfirm().finally(() => setBusy(false));
            }}
            className="px-3.5 py-1.5 rounded-md xq-btn-danger text-xs cursor-pointer disabled:opacity-50"
          >
            {busy ? '正在确认…' : '本次会话启用自动走棋'}
          </button>
        </div>
      </div>
    </div>
  );
};
