import React, { useState } from 'react';
import { AlertTriangle, ArrowLeft, ShieldAlert, Trash2 } from 'lucide-react';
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
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={onBack}
          className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>返回账号页</span>
        </button>
        <div className="flex items-center gap-1.5 text-xs font-semibold text-red-400">
          <ShieldAlert className="w-4 h-4" />
          <span>永久注销云端账号</span>
        </div>
      </div>

      <section className="p-3.5 rounded-xl border xq-border xq-elevated flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-sm font-semibold xq-text-primary truncate">{user.nickname}</div>
          <div className="text-xs xq-text-muted font-mono-tabular truncate mt-0.5">
            {maskedEmail || user.userId}
          </div>
        </div>
        {hasPaidPlan && entitlements && (
          <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-red-500/15 text-red-400 shrink-0">
            {entitlements.planName}将被清除
          </span>
        )}
      </section>

      <section className="p-3.5 rounded-xl border border-red-500/35 bg-red-500/10 space-y-2 text-xs leading-relaxed">
        <div className="font-semibold text-red-400 flex items-center gap-1.5">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>注销前请确认以下不可逆影响：</span>
        </div>
        <ul className="space-y-1 xq-text-secondary list-disc pl-4">
          <li>云端保存的全部棋谱、专题夹、收藏、错题与关联微信/邮箱身份将被永久删除且无法恢复。</li>
          <li>当前账号在所有电脑、小程序及移动端的登录会话将立即失效并下线。</li>
          <li>账号下剩余的会员时长、同步权益配额与站内消息将一并清除且不可退还或找回。</li>
          <li>本机已保存的本地离线棋谱库与设置会继续安全保留在本地磁盘。</li>
        </ul>
      </section>

      <label className="flex items-start gap-2 text-xs xq-text-secondary cursor-pointer select-none leading-relaxed">
        <input
          type="checkbox"
          checked={acknowledged}
          disabled={busy}
          onChange={(e) => {
            setAcknowledged(e.target.checked);
            if (errorText) setErrorText(null);
          }}
          className="mt-0.5 accent-[var(--xq-accent-crimson-strong)]"
        />
        <span>我已知晓注销账号不可撤销，云端数据与权益将永久删除</span>
      </label>

      {errorText && (
        <div className="px-3 py-2 rounded-lg border border-red-500/30 bg-red-500/10 text-xs text-red-400">
          {errorText}
        </div>
      )}

      <div className="flex items-center gap-2 pt-1">
        <button
          type="button"
          disabled={!acknowledged || busy}
          onClick={() => void handleConfirm()}
          className="flex-1 py-2 px-3 rounded-md xq-btn-danger text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span>{busy ? '正在永久注销…' : '确认永久注销账号'}</span>
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onBack}
          className="px-4 py-2 rounded-md xq-btn-secondary text-xs cursor-pointer disabled:opacity-50"
        >
          取消
        </button>
      </div>
    </div>
  );
};
