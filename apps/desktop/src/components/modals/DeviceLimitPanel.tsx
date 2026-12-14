import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, Laptop, LogOut, Smartphone } from 'lucide-react';
import type { CloudDeviceInfo, CloudDeviceLimitPayload } from '../../cloudBridge';

export interface DeviceLimitPanelProps {
  payload: CloudDeviceLimitPayload;
  loading?: boolean;
  onEvict: (params: {
    evictionToken: string;
    evictSessionIds: string[];
    evictAll: boolean;
  }) => Promise<void>;
  onCancel: () => void;
}

function toTimestampMs(val?: number | null): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  return 0;
}

function formatLastSeen(val?: number | null): string {
  const ts = toTimestampMs(val);
  if (!ts) return '近期活跃';
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (diffMin < 2) return '刚刚活跃';
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay} 天前`;
}

function formatEvictError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const codeMatch = msg.match(/^\[([a-z0-9_]+)\]/i);
  const code = codeMatch?.[1]?.toLowerCase() ?? '';
  switch (code) {
    case 'invalid_eviction_token':
      return '设备替换凭证已过期或已使用，请返回重新验证登录';
    case 'evict_selection_required':
      return '请至少选择一台需要下线的旧设备';
    case 'rate_limited':
    case 'too_many_requests':
      return '操作过于频繁，请稍后再试';
    default:
      return msg || '下线旧设备失败，请返回重试';
  }
}

function platformLabel(platform: CloudDeviceInfo['platform']): string {
  switch (platform) {
    case 'weapp':
      return '微信小程序';
    case 'desktop-mac':
      return 'macOS 桌面端';
    case 'desktop-win':
      return 'Windows 桌面端';
    case 'desktop-linux':
      return 'Linux 桌面端';
    case 'ios':
      return 'iOS 端';
    case 'android':
      return 'Android 端';
    case 'h5':
      return '移动网页端';
    default:
      return platform;
  }
}

export const DeviceLimitPanel: React.FC<DeviceLimitPanelProps> = ({
  payload,
  loading = false,
  onEvict,
  onCancel,
}) => {
  const sortedDevices = useMemo(() => {
    return [...payload.devices]
      .filter((d) => Boolean(d.sessionId))
      .sort((a, b) => toTimestampMs(a.lastSeenAt) - toTimestampMs(b.lastSeenAt));
  }, [payload.devices]);

  const minRequired = Math.max(1, payload.currentActive - payload.limit + 1);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => {
    const initial = sortedDevices
      .slice(0, minRequired)
      .map((d) => d.sessionId)
      .filter((id): id is string => Boolean(id));
    return new Set(initial);
  });
  const [submitting, setSubmitting] = useState(false);
  const [errText, setErrText] = useState<string | null>(null);

  useEffect(() => {
    const nextInitial = sortedDevices
      .slice(0, minRequired)
      .map((d) => d.sessionId)
      .filter((id): id is string => Boolean(id));
    setSelectedIds(new Set(nextInitial));
    setErrText(null);
  }, [payload.evictionToken, sortedDevices, minRequired]);

  const evictionToken = payload.evictionToken ?? '';
  const canEvict = Boolean(evictionToken) && sortedDevices.length > 0;
  const busy = submitting || loading;

  const toggleSelect = (sessionId: string) => {
    if (busy) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(sessionId)) next.delete(sessionId);
      else next.add(sessionId);
      return next;
    });
  };

  const handleConfirmEvict = async (evictAll = false) => {
    if (!evictionToken || busy) return;
    const ids = evictAll
      ? sortedDevices.map((d) => d.sessionId).filter((id): id is string => Boolean(id))
      : Array.from(selectedIds);
    if (!evictAll && ids.length < minRequired) {
      setErrText(`当前超出设备上限，请至少选择 ${minRequired} 台旧设备下线`);
      return;
    }
    setSubmitting(true);
    setErrText(null);
    try {
      await onEvict({
        evictionToken,
        evictSessionIds: ids,
        evictAll,
      });
    } catch (err) {
      setErrText(formatEvictError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="p-4 rounded-xl border xq-border xq-elevated space-y-3">
      <div className="p-3 rounded-lg border border-[var(--xq-accent-amber)]/40 bg-[var(--xq-accent-amber)]/10 flex items-start gap-2.5">
        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[var(--xq-accent-amber)]" />
        <div className="min-w-0 text-xs leading-relaxed space-y-0.5">
          <div className="font-semibold xq-text-primary">
            当前账号已登录 {payload.currentActive} 台设备（上限 {payload.limit} 台）
          </div>
          <div className="xq-text-secondary">
            {canEvict
              ? `请至少选择 ${minRequired} 台需要下线的旧设备（已默认预选最久未使用的设备），下线后即可在当前设备登录。`
              : payload.detail ||
                '请先在任意已登录设备的「云同步与账号设备」中移除一台旧设备后，再重新登录。'}
          </div>
        </div>
      </div>

      {canEvict && (
        <div className="space-y-1.5 max-h-56 overflow-y-auto xq-scrollbar">
          {sortedDevices.map((dev, idx) => {
            const sid = dev.sessionId || dev.deviceId;
            const checked = selectedIds.has(sid);
            const isDesktop = dev.platform.startsWith('desktop');
            return (
              <button
                key={sid}
                type="button"
                disabled={busy}
                onClick={() => toggleSelect(sid)}
                className={`w-full p-2.5 rounded-lg border text-left flex items-center justify-between gap-2.5 cursor-pointer transition-colors disabled:opacity-60 ${
                  checked
                    ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-accent-gold)]/10'
                    : 'xq-border hover:bg-white/5'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {isDesktop ? (
                    <Laptop className="w-4 h-4 shrink-0 xq-text-muted" />
                  ) : (
                    <Smartphone className="w-4 h-4 shrink-0 xq-text-muted" />
                  )}
                  <div className="min-w-0">
                    <div className="text-xs font-medium xq-text-primary truncate flex items-center gap-1.5">
                      <span className="truncate">{dev.deviceName || platformLabel(dev.platform)}</span>
                      {idx === 0 && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)] shrink-0">
                          最久未用
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] xq-text-muted truncate">
                      {platformLabel(dev.platform)} · v{dev.appVersion} · {formatLastSeen(dev.lastSeenAt)}
                    </div>
                  </div>
                </div>
                <span
                  className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                    checked
                      ? 'border-[var(--xq-accent-gold)] bg-[var(--xq-accent-gold)] text-[#161514]'
                      : 'xq-border bg-transparent'
                  }`}
                >
                  {checked && <Check className="w-3 h-3 stroke-[2.5]" />}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {errText && (
        <div className="px-2.5 py-1.5 rounded-md border border-red-500/30 bg-red-500/10 text-xs text-red-400">
          {errText}
        </div>
      )}

      {canEvict ? (
        <div className="space-y-2 pt-0.5">
          <button
            type="button"
            disabled={busy || selectedIds.size < minRequired}
            onClick={() => void handleConfirmEvict(false)}
            className="w-full py-2 px-3 rounded-md xq-btn-primary text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{busy ? '正在下线并登录…' : `下线所选 ${selectedIds.size} 台设备并登录`}</span>
          </button>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleConfirmEvict(true)}
              className="py-1.5 px-3 rounded-md xq-btn-secondary text-xs cursor-pointer disabled:opacity-50"
            >
              下线全部旧设备
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={onCancel}
              className="py-1.5 px-3 rounded-md xq-btn-secondary text-xs cursor-pointer disabled:opacity-50"
            >
              返回登录
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          className="w-full py-2 px-3 rounded-md xq-btn-secondary text-xs font-medium cursor-pointer"
        >
          返回登录
        </button>
      )}
    </div>
  );
};
