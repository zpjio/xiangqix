import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  Laptop,
  LogOut,
  Mail,
  RefreshCw,
  Server,
  Smartphone,
  Ticket,
  Trash2,
  X,
} from 'lucide-react';
import { openExternalUrl } from '../../appBridge';
import type { CloudSyncController } from '../../hooks/useCloudSyncController';
import type { CloudQrTicket } from '../../cloudBridge';
import { PRIVACY_URL, TERMS_URL } from '../../productLinks';
import { AccountSwitchConfirmPanel } from './AccountSwitchConfirmPanel';

export interface AccountSyncModalProps {
  cloud: CloudSyncController;
  onClose: () => void;
}

const LEGAL_VERSION = '2026-11';

function formatTimeMs(ms?: number | null): string {
  if (!ms) return '尚未同步';
  try {
    return new Date(ms).toLocaleString('zh-CN', {
      hour12: false,
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '刚刚';
  }
}

function platformLabel(platform: string): string {
  switch (platform) {
    case 'desktop-mac':
      return 'macOS 桌面端';
    case 'desktop-win':
      return 'Windows 桌面端';
    case 'desktop-linux':
      return 'Linux 桌面端';
    case 'weapp':
      return '微信小程序';
    case 'h5':
      return '移动网页端';
    case 'ios':
      return 'iOS';
    case 'android':
      return 'Android';
    default:
      return platform;
  }
}

export const AccountSyncModal: React.FC<AccountSyncModalProps> = ({ cloud, onClose }) => {
  const { status, meta, devices, loading, syncing, error, lastReport, pendingAccountChoice } = cloud;
  const signedIn = Boolean(status?.signedIn && status.user);
  const awaitingAccountChoice = Boolean(pendingAccountChoice);

  const [agreedLegal, setAgreedLegal] = useState(false);

  // QR login state
  const [qrTicket, setQrTicket] = useState<CloudQrTicket | null>(null);
  const [qrStateText, setQrStateText] = useState<'idle' | 'loading' | 'pending' | 'scanned' | 'expired' | 'rejected' | 'error'>('idle');
  const [qrNotice, setQrNotice] = useState<string | null>(null);
  // Seconds remaining before the current QR ticket expires; drives the countdown + auto refresh.
  const [qrSecondsLeft, setQrSecondsLeft] = useState(0);
  // Guard so the auto-refresh timer fires at most once per ticket.
  const autoRefreshFiredRef = React.useRef<string | null>(null);

  // Email binding state (binding only — email login is no longer offered)
  const [showBindEmail, setShowBindEmail] = useState(false);
  const [email, setEmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [sendingOtp, setSendingOtp] = useState(false);
  const [binding, setBinding] = useState(false);
  const [bindSuccess, setBindSuccess] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  // Server URL advanced config
  const [showAdvancedServer, setShowAdvancedServer] = useState(false);
  const [serverUrlInput, setServerUrlInput] = useState(status?.apiBase ?? 'https://api.xiangqix.com');
  const [savingServer, setSavingServer] = useState(false);

  // Redeem code input
  const [showRedeem, setShowRedeem] = useState(false);
  const [redeemInput, setRedeemInput] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [redeemSuccess, setRedeemSuccess] = useState<string | null>(null);

  useEffect(() => {
    void cloud.refreshAccountDetails();
    void cloud.refreshMeta();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (status?.apiBase) {
      setServerUrlInput(status.apiBase);
    }
  }, [status?.apiBase]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = window.setTimeout(() => setCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [cooldown]);

  const startQrFlow = async () => {
    if (!cloud.isTauri) return;
    if (!agreedLegal) {
      setLocalError('请先勾选同意《用户协议》与《隐私政策》');
      setQrTicket(null);
      setQrStateText('idle');
      return;
    }
    setQrStateText('loading');
    setQrNotice(null);
    setLocalError(null);
    setQrSecondsLeft(0);
    try {
      const ticket = await cloud.createQr();
      autoRefreshFiredRef.current = null;
      const remaining = Math.max(0, Math.floor((ticket.expiresAt - Date.now()) / 1000));
      setQrSecondsLeft(remaining);
      setQrTicket(ticket);
      setQrStateText('pending');
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setQrTicket(null);
      setQrStateText('error');
      setQrNotice(msg);
    }
  };

  useEffect(() => {
    if (signedIn || awaitingAccountChoice || !cloud.isTauri || !agreedLegal) return;
    if (meta && !meta.features.qrWeappLoginEnabled) return;
    if (qrStateText === 'idle') {
      void startQrFlow();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    signedIn,
    awaitingAccountChoice,
    cloud.isTauri,
    agreedLegal,
    meta?.features.qrWeappLoginEnabled,
  ]);

  useEffect(() => {
    if (signedIn || awaitingAccountChoice || !qrTicket) return;
    if (qrStateText !== 'pending' && qrStateText !== 'scanned') return;

    const timer = window.setInterval(async () => {
      try {
        const res = await cloud.pollQr(qrTicket.ticketId, qrTicket.pollSecret);
        if (res.status === 'scanned') {
          setQrStateText('scanned');
        } else if (res.status === 'expired') {
          setQrStateText('expired');
          // Server says expired — renew immediately (guard prevents double refresh
          // if the countdown effect already fired for this ticket).
          if (autoRefreshFiredRef.current !== qrTicket.ticketId) {
            autoRefreshFiredRef.current = qrTicket.ticketId;
            void startQrFlow();
          }
        } else if (res.status === 'rejected') {
          setQrStateText('rejected');
        } else if (res.status === 'approved') {
          setQrTicket(null);
          if (res.needsAccountChoice) {
            setQrStateText('idle');
          } else {
            setQrStateText('idle');
          }
        }
      } catch {
        // Keep polling on transient hiccups until expiry.
      }
    }, 2000);

    return () => window.clearInterval(timer);
  }, [awaitingAccountChoice, cloud, qrStateText, qrTicket, signedIn]);

  // Countdown + auto-refresh: renew the QR shortly before it expires so the user
  // never sees a stale code. Only auto-renew while `pending` (nobody scanned yet);
  // once `scanned`, keep the ticket so the phone-side confirmation is not interrupted.
  useEffect(() => {
    if (signedIn || !qrTicket || qrStateText !== 'pending') return;
    const tick = () => {
      const left = Math.max(0, Math.floor((qrTicket.expiresAt - Date.now()) / 1000));
      setQrSecondsLeft(left);
      // Renew 15s before expiry, once per ticket.
      if (left <= 15 && autoRefreshFiredRef.current !== qrTicket.ticketId) {
        autoRefreshFiredRef.current = qrTicket.ticketId;
        void startQrFlow();
      }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qrTicket?.ticketId, qrStateText, signedIn]);

  const handleSendOtp = async () => {
    setLocalError(null);
    if (!email.trim().includes('@')) {
      setLocalError('请输入有效的邮箱地址');
      return;
    }
    setSendingOtp(true);
    try {
      const res = await cloud.sendEmailOtp(email.trim());
      setCooldown(res.cooldownSec || 60);
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : String(e));
    } finally {
      setSendingOtp(false);
    }
  };

  const handleBindEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setBindSuccess(null);
    if (!email.trim().includes('@')) {
      setLocalError('请输入有效的邮箱地址');
      return;
    }
    if (!otpCode.trim()) {
      setLocalError('请输入邮箱收到的验证码');
      return;
    }
    const wasBound = Boolean(status?.user?.providers?.includes('email'));
    const boundEmail = email.trim();
    setBinding(true);
    try {
      await cloud.bindEmail(boundEmail, otpCode.trim());
      setOtpCode('');
      setShowBindEmail(false);
      setBindSuccess(
        wasBound
          ? `已将找回邮箱更换为 ${boundEmail}，旧邮箱不再关联当前账号。`
          : `已绑定 ${boundEmail}，今后换设备或微信变动都能用邮箱验证码找回账号。`,
      );
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setBinding(false);
    }
  };

  const handleSaveServerUrl = async () => {
    setSavingServer(true);
    setLocalError(null);
    try {
      await cloud.setApiBase(serverUrlInput);
      setShowAdvancedServer(false);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingServer(false);
    }
  };

  const handleRedeem = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setRedeemSuccess(null);
    if (!redeemInput.trim()) return;
    setRedeeming(true);
    try {
      const res = await cloud.redeemCode(redeemInput.trim());
      setRedeemInput('');
      setRedeemSuccess(`兑换成功，当前等级：${res.planCode}`);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err));
    } finally {
      setRedeeming(false);
    }
  };

  const displayError = localError || error;
  const hasEmail = Boolean(status?.user?.providers?.includes('email'));
  // Old servers omit the flag; default on so bind stays available until meta is refreshed.
  const emailBindEnabled = meta?.features.emailBindEnabled ?? true;
  const maxGames = status?.entitlements?.features.maxSyncedGames ?? 200;
  const usedGames = status?.entitlements?.usage.syncedGames ?? 0;
  const maxDevices = status?.entitlements?.features.maxDevices ?? 3;
  const usedDevices = status?.entitlements?.usage.activeDevices ?? devices.length;
  const gamesPct = maxGames > 0 ? Math.min(100, Math.round((usedGames / maxGames) * 100)) : 0;

  return (
    <div className="xq-surface flex flex-col max-h-[88vh]">
      <header className="flex items-center justify-between px-5 py-3.5 border-b xq-border">
        <div className="flex items-center gap-2.5">
          <Cloud className="w-4 h-4 text-[var(--xq-accent-jade)]" />
          <h2 className="text-base font-semibold xq-text-primary">
            {signedIn ? '云同步与账号设备' : '登录同步棋谱'}
          </h2>
          {signedIn && status?.entitlements && (
            <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)]">
              {status.entitlements.planName}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1.5 rounded-md xq-btn-secondary cursor-pointer"
          aria-label="关闭"
        >
          <X className="w-4 h-4" />
        </button>
      </header>

      <div className="p-5 space-y-4 overflow-y-auto xq-scrollbar">
        {!cloud.isTauri && (
          <div className="p-3 rounded-lg border xq-border xq-elevated text-xs xq-text-secondary">
            当前为浏览器预览环境；桌面云同步密钥托管与本地 SQLite 增量引擎请在桌面客户端中使用。
          </div>
        )}

        {displayError && (
          <div className="px-3 py-2 rounded-lg border border-red-500/30 bg-red-500/10 text-xs text-red-400">
            {displayError}
          </div>
        )}

        {signedIn && status?.user ? (
          <>
            <section className="p-4 rounded-xl border xq-border xq-elevated flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-sm font-semibold xq-text-primary">{status.user.nickname}</div>
                <div className="text-[0.8125rem] xq-text-muted mt-0.5">
                  上次同步：{formatTimeMs(status.lastSyncAt)} · 待上传变更 {status.dirtyCount} 条
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={syncing || loading}
                  onClick={() => void cloud.syncNow(false)}
                  className="px-3 py-1.5 rounded-md xq-btn-primary text-xs font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                  <span>{syncing ? '同步中…' : '立即同步'}</span>
                </button>
              </div>
            </section>

            {emailBindEnabled && (
              <section
                className={`p-3.5 rounded-xl border space-y-2 ${
                  hasEmail ? 'xq-border xq-elevated' : 'border-[var(--xq-accent-amber)]/40 bg-[var(--xq-accent-amber)]/10'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 text-sm font-semibold xq-text-primary">
                      <Mail
                        className={`w-4 h-4 shrink-0 ${
                          hasEmail ? 'text-[var(--xq-accent-jade)]' : 'text-[var(--xq-accent-amber)]'
                        }`}
                      />
                      {hasEmail ? '邮箱已绑定' : '建议绑定常用邮箱'}
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                          hasEmail
                            ? 'bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)]'
                            : 'bg-[var(--xq-accent-amber)]/15 text-[var(--xq-accent-amber)]'
                        }`}
                      >
                        {hasEmail ? '已保护' : '待完成'}
                      </span>
                    </div>
                    <div className="text-[0.8125rem] xq-text-secondary mt-1 leading-relaxed">
                      {hasEmail
                        ? '已绑定邮箱，换设备或微信变动时可用邮箱验证码找回账号；邮箱不再使用可随时换绑。'
                        : '为了更完整地享受云服务、方便日后更换设备或找回云端棋谱，建议绑定您的常用邮箱。'}
                    </div>
                  </div>
                  {!showBindEmail && (
                    <button
                      type="button"
                      onClick={() => {
                        setEmail('');
                        setOtpCode('');
                        setShowBindEmail(true);
                        setBindSuccess(null);
                        setLocalError(null);
                      }}
                      className={`px-3 py-1.5 rounded-md text-[0.8125rem] font-medium whitespace-nowrap cursor-pointer ${
                        hasEmail ? 'xq-btn-secondary' : 'xq-btn-primary'
                      }`}
                    >
                      {hasEmail ? '换绑邮箱' : '去绑定'}
                    </button>
                  )}
                </div>

                {showBindEmail && hasEmail && (
                  <div className="text-[11px] xq-text-muted">
                    换绑后旧邮箱将不再关联当前账号，请填写新的常用邮箱。
                  </div>
                )}

                {bindSuccess && (
                  <div className="text-[0.8125rem] text-[var(--xq-accent-jade)] leading-relaxed">{bindSuccess}</div>
                )}

                {showBindEmail && (
                  <form onSubmit={handleBindEmail} className="space-y-2 pt-1">
                    <div className="flex gap-2">
                      <input
                        type="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        placeholder="name@example.com"
                        className="flex-1 px-2.5 py-1.5 rounded-md border xq-border bg-transparent text-xs xq-text-primary outline-none"
                        required
                      />
                      <button
                        type="button"
                        disabled={sendingOtp || cooldown > 0 || !email.trim()}
                        onClick={() => void handleSendOtp()}
                        className="px-2.5 py-1.5 rounded-md xq-btn-secondary text-xs whitespace-nowrap cursor-pointer disabled:opacity-50"
                      >
                        {cooldown > 0 ? `${cooldown}s 后重发` : sendingOtp ? '发送中…' : '获取验证码'}
                      </button>
                    </div>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={8}
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value)}
                      placeholder="请输入邮箱收到的验证码"
                      className="w-full px-2.5 py-1.5 rounded-md border xq-border bg-transparent text-xs font-mono-tabular xq-text-primary outline-none"
                      required
                    />
                    <div className="flex gap-2">
                      <button
                        type="submit"
                        disabled={binding}
                        className="px-3 py-1.5 rounded-md xq-btn-primary text-xs cursor-pointer disabled:opacity-50"
                      >
                        {binding ? '提交中…' : hasEmail ? '确认换绑' : '确认绑定'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowBindEmail(false)}
                        className="px-3 py-1.5 rounded-md xq-btn-secondary text-xs cursor-pointer"
                      >
                        取消
                      </button>
                    </div>
                  </form>
                )}
              </section>
            )}

            {lastReport && (
              <div className="px-3 py-2 rounded-lg border xq-border bg-[var(--xq-accent-jade)]/10 text-xs xq-text-secondary flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-[var(--xq-accent-jade)] shrink-0" />
                <span>
                  本次同步：上传 {lastReport.pushed} 条 · 拉取 {lastReport.pulled} 条
                  {lastReport.conflicts > 0 ? ` · 冲突副本 ${lastReport.conflicts}` : ''}
                  {lastReport.quotaRejected > 0 ? ` · 超额跳过 ${lastReport.quotaRejected}` : ''}
                </span>
              </div>
            )}

            <section className="p-4 rounded-xl border xq-border xq-elevated space-y-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="xq-text-secondary">云端同步棋谱额度</span>
                <span className="font-mono-tabular xq-text-primary">
                  {usedGames} / {maxGames} 局
                </span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-black/20 overflow-hidden">
                <div
                  className="h-full rounded-full bg-[var(--xq-accent-jade)] transition-all"
                  style={{ width: `${gamesPct}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[11px] xq-text-muted">
                <span>在线设备：{usedDevices} / {maxDevices} 台</span>
                <span>本地历史对局仅保存在本机，不占用云同步配额</span>
              </div>
            </section>

            <section className="p-4 rounded-xl border xq-border xq-elevated space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold xq-text-secondary uppercase tracking-wide">
                  已登录设备
                </h3>
                <button
                  type="button"
                  onClick={() => void cloud.loadDevices()}
                  className="text-xs xq-text-muted hover:underline cursor-pointer"
                >
                  刷新列表
                </button>
              </div>
              {devices.length === 0 ? (
                <div className="text-xs xq-text-muted py-2">暂无其他在线会话信息</div>
              ) : (
                <ul className="divide-y divide-white/5">
                  {devices.map((dev) => {
                    const isMobile = dev.platform === 'weapp' || dev.platform === 'h5' || dev.platform === 'ios' || dev.platform === 'android';
                    return (
                      <li
                        key={dev.sessionId ?? dev.deviceId}
                        className="py-2 flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {isMobile ? (
                            <Smartphone className="w-3.5 h-3.5 xq-text-muted shrink-0" />
                          ) : (
                            <Laptop className="w-3.5 h-3.5 xq-text-muted shrink-0" />
                          )}
                          <div className="min-w-0">
                            <div className="xq-text-primary truncate">
                              {dev.deviceName}
                              {dev.isCurrent && (
                                <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)]">
                                  当前设备
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] xq-text-muted">
                              {platformLabel(dev.platform)} · v{dev.appVersion}
                            </div>
                          </div>
                        </div>
                        {!dev.isCurrent && dev.sessionId && (
                          <button
                            type="button"
                            onClick={() => void cloud.revokeDevice(dev.sessionId!)}
                            className="p-1.5 rounded xq-btn-secondary text-red-400 hover:bg-red-500/15 cursor-pointer"
                            title="移除该设备登录态"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              {(meta?.features.redeemUiEnabled ?? true) && (
                <button
                  type="button"
                  onClick={() => setShowRedeem((v) => !v)}
                  className="px-2.5 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1.5 cursor-pointer"
                >
                  <Ticket className="w-3.5 h-3.5 opacity-80" />
                  <span>兑换会员码</span>
                </button>
              )}
              <div className="flex items-center gap-2 ml-auto">
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void cloud.logout(false)}
                  className="px-3 py-1.5 rounded-md xq-btn-danger text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>退出登录（保留本地棋谱）</span>
                </button>
              </div>
            </div>

            {showRedeem && (
              <form
                onSubmit={handleRedeem}
                className="p-3 rounded-lg border xq-border xq-elevated flex items-center gap-2"
              >
                <input
                  type="text"
                  value={redeemInput}
                  onChange={(e) => setRedeemInput(e.target.value)}
                  placeholder="输入激活 / 早鸟兑换码"
                  className="flex-1 px-2.5 py-1.5 rounded border xq-border bg-transparent text-xs xq-text-primary outline-none"
                />
                <button
                  type="submit"
                  disabled={redeeming || !redeemInput.trim()}
                  className="px-3 py-1.5 rounded xq-btn-primary text-xs cursor-pointer disabled:opacity-50"
                >
                  {redeeming ? '验证中…' : '兑换'}
                </button>
              </form>
            )}
            {redeemSuccess && (
              <div className="text-xs text-[var(--xq-accent-jade)]">{redeemSuccess}</div>
            )}
          </>
        ) : awaitingAccountChoice && pendingAccountChoice ? (
          <AccountSwitchConfirmPanel
            choice={pendingAccountChoice}
            loading={loading}
            onConfirm={(strategy) => {
              void cloud.completeAccountLink(strategy);
            }}
            onCancel={() => cloud.cancelAccountLink()}
          />
        ) : (
          <>
            <div className="p-3.5 rounded-xl border xq-border xq-elevated text-sm xq-text-secondary leading-relaxed">
              象棋X 的所有本地棋盘、引擎分析、整局复盘与本地棋谱库均可<strong className="xq-text-primary">永久离线免费使用</strong>。
              登录账号后可在电脑端与手机端间增量同步自存棋谱、专题夹、收藏与错题卡（免费版含 200 局云同步 / 3 台设备）。
            </div>

            <div className="p-4 rounded-xl border xq-border xq-elevated flex flex-col items-center text-center space-y-3">
              {!agreedLegal ? (
                <div className="py-6 px-3 space-y-2 max-w-md">
                  <div className="text-[0.8125rem] xq-text-secondary leading-relaxed">
                    请先阅读并勾选下方《用户协议》与《隐私政策》，即可生成微信扫码登录小程序码。
                  </div>
                </div>
              ) : qrStateText === 'loading' ? (
                <div className="h-44 w-44 flex items-center justify-center text-[0.8125rem] xq-text-muted">
                  正在生成小程序码…
                </div>
              ) : qrTicket && qrStateText !== 'error' ? (
                <>
                  <div className="p-2 rounded-lg bg-white">
                    <img
                      src={qrTicket.qrImageUrl}
                      alt="微信扫码登录小程序码"
                      className="w-40 h-40 object-contain"
                    />
                  </div>
                  <div className="text-[0.8125rem] xq-text-secondary leading-relaxed">
                    {qrStateText === 'scanned'
                      ? '已扫码，请在手机微信小程序上确认登录…'
                      : qrStateText === 'expired'
                        ? '小程序码已过期，正在自动刷新…'
                        : qrStateText === 'rejected'
                          ? '手机端已取消本次登录'
                          : `请使用微信扫描上方「象棋X」小程序码完成登录（${qrSecondsLeft}s 后自动刷新）`}
                  </div>
                  <button
                    type="button"
                    onClick={() => void startQrFlow()}
                    className="px-3 py-1 rounded-md xq-btn-secondary text-[0.8125rem] flex items-center gap-1 cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>立即刷新二维码</span>
                  </button>
                </>
              ) : (
                <div className="py-6 px-3 space-y-2.5 max-w-md">
                  <div className="text-[0.8125rem] xq-text-secondary leading-relaxed">
                    {qrNotice || '微信小程序扫码暂未就绪，请稍后重试。'}
                  </div>
                  <button
                    type="button"
                    onClick={() => void startQrFlow()}
                    className="px-3 py-1 rounded-md xq-btn-secondary text-[0.8125rem] cursor-pointer"
                  >
                    重试扫码
                  </button>
                </div>
              )}
            </div>

            <label className="flex items-start gap-2 text-[0.8125rem] xq-text-muted cursor-pointer select-none leading-relaxed">
              <input
                type="checkbox"
                checked={agreedLegal}
                onChange={(e) => {
                  const next = e.target.checked;
                  setAgreedLegal(next);
                  if (next) setLocalError(null);
                }}
                className="mt-0.5 accent-[var(--xq-accent-jade)]"
              />
              <span>
                我已阅读并同意
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    void openExternalUrl(TERMS_URL).catch((err) =>
                      setLocalError(err instanceof Error ? err.message : String(err)),
                    );
                  }}
                  className="mx-0.5 text-[var(--xq-accent-gold)] hover:underline cursor-pointer"
                >
                  《用户协议》
                </button>
                与
                <button
                  type="button"
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    void openExternalUrl(PRIVACY_URL).catch((err) =>
                      setLocalError(err instanceof Error ? err.message : String(err)),
                    );
                  }}
                  className="mx-0.5 text-[var(--xq-accent-gold)] hover:underline cursor-pointer"
                >
                  《隐私政策》
                </button>
                （版本号 {LEGAL_VERSION}），仅同步我主动保存的棋谱与学习记录。
              </span>
            </label>
          </>
        )}

        <div className="pt-1 border-t xq-border">
          <button
            type="button"
            onClick={() => setShowAdvancedServer((v) => !v)}
            className="text-[11px] xq-text-muted hover:underline flex items-center gap-1 cursor-pointer"
          >
            <Server className="w-3 h-3" />
            <span>高级：服务器地址（{status?.apiBase ?? 'https://api.xiangqix.com'}）</span>
          </button>
          {showAdvancedServer && (
            <div className="mt-2 flex items-center gap-2">
              <input
                type="url"
                value={serverUrlInput}
                onChange={(e) => setServerUrlInput(e.target.value)}
                placeholder="https://api.xiangqix.com"
                className="flex-1 px-2.5 py-1 rounded border xq-border bg-transparent text-xs font-mono-tabular xq-text-primary outline-none"
              />
              <button
                type="button"
                disabled={savingServer}
                onClick={() => void handleSaveServerUrl()}
                className="px-2.5 py-1 rounded xq-btn-secondary text-xs cursor-pointer disabled:opacity-50"
              >
                {savingServer ? '保存中…' : '保存'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
