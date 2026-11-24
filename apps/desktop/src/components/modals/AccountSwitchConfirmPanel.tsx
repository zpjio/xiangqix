import React, { useState } from 'react';
import { Cloud, HardDrive } from 'lucide-react';
import type { AccountLinkStrategy } from '../../cloudBridge';
import type { PendingAccountChoice } from '../../hooks/useCloudSyncController';

export interface AccountSwitchConfirmPanelProps {
  choice: PendingAccountChoice;
  loading?: boolean;
  onConfirm: (strategy: AccountLinkStrategy) => Promise<void> | void;
  onCancel: () => Promise<void> | void;
}

/**
 * Inline panel shown after QR approval when local library data needs an
 * explicit Merge vs KeepOffline decision before the session is persisted.
 */
export const AccountSwitchConfirmPanel: React.FC<AccountSwitchConfirmPanelProps> = ({
  choice,
  loading = false,
  onConfirm,
  onCancel,
}) => {
  const [busy, setBusy] = useState<AccountLinkStrategy | 'cancel' | null>(null);
  const n = choice.localLibraryCount;
  const title = choice.isFirstLink ? '将本机棋谱关联到云端账号？' : '切换云端账号';
  const lead = choice.isFirstLink
    ? `本机有 ${n} 局棋谱库对局。首次登录可选择合并上传，或先仅登录拉取云端数据。`
    : `本机有 ${n} 局棋谱库对局，与即将登录的账号不同。请选择如何处理本地数据。`;

  const run = async (strategy: AccountLinkStrategy) => {
    if (busy || loading) return;
    setBusy(strategy);
    try {
      await onConfirm(strategy);
    } catch {
      // Controller already surfaces the error; keep the dialog open for retry.
    } finally {
      setBusy(null);
    }
  };

  const cancel = async () => {
    if (busy || loading) return;
    setBusy('cancel');
    try {
      await onCancel();
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="p-4 rounded-xl border xq-border xq-elevated space-y-3">
      <div className="space-y-1">
        <div className="text-sm font-semibold xq-text-primary">{title}</div>
        <p className="text-[0.8125rem] xq-text-secondary leading-relaxed">{lead}</p>
        {choice.dirtyCount > 0 && (
          <p className="text-[0.75rem] xq-text-muted">
            其中约 {choice.dirtyCount} 条本地变更尚未同步到上一账号。
          </p>
        )}
      </div>

      <div className="grid gap-2 sm:grid-cols-2">
        <button
          type="button"
          disabled={Boolean(busy) || loading}
          onClick={() => void run('merge')}
          className="flex flex-col items-start gap-1.5 p-3 rounded-lg border xq-border xq-btn-primary text-left cursor-pointer disabled:opacity-50"
        >
          <span className="flex items-center gap-1.5 text-[0.8125rem] font-medium">
            <Cloud className="w-3.5 h-3.5" />
            {busy === 'merge' ? '正在合并…' : '合并入云端账号'}
          </span>
          <span className="text-[0.75rem] opacity-90 leading-relaxed">
            将本机棋谱库推送到当前登录账号（服务端按指纹去重）。
          </span>
        </button>

        <button
          type="button"
          disabled={Boolean(busy) || loading}
          onClick={() => void run('keepOffline')}
          className="flex flex-col items-start gap-1.5 p-3 rounded-lg border xq-border xq-btn-secondary text-left cursor-pointer disabled:opacity-50"
        >
          <span className="flex items-center gap-1.5 text-[0.8125rem] font-medium">
            <HardDrive className="w-3.5 h-3.5" />
            {busy === 'keepOffline' ? '正在登录…' : '保留仅本地离线副本'}
          </span>
          <span className="text-[0.75rem] xq-text-secondary leading-relaxed">
            不上传本机棋谱；登录后只拉取该账号的云端数据。
          </span>
        </button>
      </div>

      <div className="flex justify-end">
        <button
          type="button"
          disabled={Boolean(busy) || loading}
          onClick={() => void cancel()}
          className="px-3 py-1.5 rounded-md xq-btn-secondary text-[0.8125rem] cursor-pointer disabled:opacity-50"
        >
          {busy === 'cancel' ? '取消中…' : '取消登录'}
        </button>
      </div>
    </div>
  );
};
