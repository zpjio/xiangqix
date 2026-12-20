import React, { useState } from 'react';
import { AlertTriangle, Check, Trash2 } from 'lucide-react';
import type { CloudEntitlements, CloudUserProfile } from '../../cloudBridge';

export interface DeleteAccountPanelProps {
  user: CloudUserProfile;
  maskedEmail?: string | null;
  entitlements?: CloudEntitlements | null;
  loading?: boolean;
  onBack: () => void;
  onConfirmDelete: () => Promise<void>;
}

export const DeleteAccountPanel: React.FC<DeleteAccountPanelProps> = ({
  user,
  maskedEmail,
  entitlements,
  loading = false,
  onBack,
  onConfirmDelete,
}) => {
  const [acknowledged, setAcknowledged] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const hasPaidPlan = Boolean(entitlements?.planCode && entitlements.planCode !== 'free');
  const busy = submitting || loading;

  const handleConfirm = async () => {
    if (!acknowledged || busy) return;
    setErrorText(null);
    setSubmitting(true);
    try {
      await onConfirmDelete();
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <div className="flex-1 min-h-0 overflow-y-auto xq-scrollbar p-5 space-y-4">
        <section className="p-3.5 rounded-xl border xq-border xq-elevated flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-sm font-semibold xq-text-primary truncate">{user.nickname}</div>
            <div className="text-xs xq-text-muted font-mono-tabular truncate mt-0.5">
              {maskedEmail || user.userId}
            </div>
          </div>
          {hasPaidPlan && entitlements && (
            <span className="px-2 py-0.5 rounded text-xs font-medium bg-red-500/15 text-red-400 shrink-0">
              {entitlements.planName}将被清除
            </span>
          )}
        </section>

        <section className="p-4 rounded-xl border border-red-500/35 bg-red-500/10 space-y-2.5 text-xs leading-relaxed">
          <div className="font-semibold text-red-400 flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>注销前请确认以下不可逆影响：</span>
          </div>
          <ul className="space-y-1.5 xq-text-secondary list-disc pl-4">
            <li>云端保存的全部棋谱、专题夹、收藏、错题与关联微信/邮箱身份将被永久删除且无法恢复。</li>
            <li>当前账号在所有电脑、小程序及移动端的登录会话将立即失效并下线。</li>
            <li>账号下剩余的会员时长、同步权益配额与站内消息将一并清除且不可退还或找回。</li>
            <li>本机已保存的本地离线棋谱库与设置会继续安全保留在本地磁盘。</li>
          </ul>
        </section>

        <button
          type="button"
          role="checkbox"
          aria-checked={acknowledged}
          disabled={busy}
          onClick={() => {
            setAcknowledged((v) => !v);
            if (errorText) setErrorText(null);
          }}
          className="w-full flex items-start gap-2.5 text-left text-xs xq-text-secondary cursor-pointer select-none leading-relaxed disabled:opacity-60"
        >
          <span
            className={`mt-0.5 w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-colors ${
              acknowledged
                ? 'border-red-500 bg-red-500 text-white'
                : 'xq-border bg-transparent'
            }`}
          >
            {acknowledged && <Check className="w-3 h-3 stroke-[2.5]" />}
          </span>
          <span>我已知晓注销账号不可撤销，云端数据与权益将永久删除</span>
        </button>

        {errorText && (
          <div className="px-3 py-2 rounded-lg border border-red-500/30 bg-red-500/10 text-xs text-red-400">
            {errorText}
          </div>
        )}
      </div>

      <footer className="shrink-0 px-5 py-3 border-t xq-border xq-elevated flex items-center justify-end gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={onBack}
          className="px-4 py-1.5 rounded-md xq-btn-secondary text-xs cursor-pointer disabled:opacity-50"
        >
          取消
        </button>
        <button
          type="button"
          disabled={!acknowledged || busy}
          onClick={() => void handleConfirm()}
          className="px-4 py-1.5 rounded-md xq-btn-danger text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span>{busy ? '正在永久注销…' : '确认永久注销账号'}</span>
        </button>
      </footer>
    </div>
  );
};
