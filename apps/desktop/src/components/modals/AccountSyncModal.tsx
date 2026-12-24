import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Cloud,
  Copy,
  Crown,
  Laptop,
  Link2,
  LogOut,
  Mail,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Sparkles,
  Ticket,
  Trash2,
  X,
} from 'lucide-react';
import type { CloudSyncController } from '../../hooks/useCloudSyncController';
import { buildReferralInviteCopy, copyShareTextToClipboard } from '../../utils/shareExport';
import { AccountLoginView, type DeviceLimitContextState } from './AccountLoginView';
import { AccountSwitchConfirmPanel } from './AccountSwitchConfirmPanel';
import { DeleteAccountPanel } from './DeleteAccountPanel';
import { MembershipUpgradePanel } from './MembershipUpgradePanel';
import {
  formatEmailAuthError,
  formatExpiryDate,
  formatPlanLabel,
  formatRedeemError,
  formatTimeMs,
  platformLabel,
} from './accountHelpers';

export interface AccountSyncModalProps {
  cloud: CloudSyncController;
  onClose: () => void;
}

export const AccountSyncModal: React.FC<AccountSyncModalProps> = ({ cloud, onClose }) => {
  const { status, meta, devices, loading, syncing, error, lastReport, pendingAccountChoice } = cloud;
  const signedIn = Boolean(status?.signedIn && status.user);
  const awaitingAccountChoice = Boolean(pendingAccountChoice);

  const [deviceLimitContext, setDeviceLimitContext] = useState<DeviceLimitContextState | null>(
    null,
  );

  // Email binding / rebinding state
  const [showBindEmail, setShowBindEmail] = useState(false);
  const [email, setEmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [cooldown, setCooldown] = useState(0);
  const [sendingOtp, setSendingOtp] = useState(false);
  const [binding, setBinding] = useState(false);
  const [bindSuccess, setBindSuccess] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  // Redeem / referral code input
  const [showRedeem, setShowRedeem] = useState(false);
  const [redeemInput, setRedeemInput] = useState('');
  const [redeeming, setRedeeming] = useState(false);
  const [redeemSuccess, setRedeemSuccess] = useState<string | null>(null);
  const [copiedReferral, setCopiedReferral] = useState<'idle' | 'code' | 'link'>('idle');

  // Sub-views
  const [showUpgrade, setShowUpgrade] = useState(false);
  const [showDeleteAccount, setShowDeleteAccount] = useState(false);
  const [deleteCompletedNotice, setDeleteCompletedNotice] = useState<string | null>(null);

  useEffect(() => {
    void cloud.refreshAccountDetails();
    void cloud.refreshMeta();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (signedIn) {
      setDeviceLimitContext(null);
      setDeleteCompletedNotice(null);
    }
  }, [signedIn]);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = window.setTimeout(() => setCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [cooldown]);

  const handleSendOtp = async () => {
    setLocalError(null);
    if (!email.trim().includes('@')) {
      setLocalError('请输入有效的邮箱地址');
      return;
    }
    setSendingOtp(true);
    try {
      const res = await cloud.sendEmailOtp(email.trim(), 'bind');
      setCooldown(res.cooldownSec || 60);
    } catch (e) {
      setLocalError(formatEmailAuthError(e, '发送验证码失败，请稍后重试'));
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
    const isEmailLogin = status?.authMethod === 'email';
    const boundEmail = email.trim();
    setBinding(true);
    try {
      const profile = await cloud.bindEmail(boundEmail, otpCode.trim());
      const maskedBound = profile.maskedEmail || boundEmail;
      setOtpCode('');
      setShowBindEmail(false);
      setBindSuccess(
        isEmailLogin
          ? `登录邮箱已更换为 ${maskedBound}，下次请使用新邮箱登录。`
          : wasBound
            ? `找回邮箱已更换为 ${maskedBound}，旧邮箱不再关联当前账号。`
            : `已绑定 ${maskedBound}，换设备或微信变动时可用邮箱找回账号。`,
      );
    } catch (err) {
      setLocalError(formatEmailAuthError(err, '邮箱绑定失败，请稍后重试'));
    } finally {
      setBinding(false);
    }
  };

  const handleRedeem = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    setRedeemSuccess(null);
    if (!redeemInput.trim()) return;
    setRedeeming(true);
    try {
      const normalized = redeemInput.trim();
      const res = await cloud.redeemCode(normalized);
      setRedeemInput('');
      setShowRedeem(false);
      const expiryText = formatExpiryDate(res.expiresAt);
      setRedeemSuccess(
        normalized.toUpperCase().startsWith('REF')
          ? '邀请码绑定成功，双方已各获赠 7 天 Pro 体验与 20 AI 算力积分'
          : `兑换成功：已开通${formatPlanLabel(res.planCode)}${expiryText ? `，有效期至 ${expiryText}` : ''}`,
      );
    } catch (err) {
      setLocalError(formatRedeemError(err));
    } finally {
      setRedeeming(false);
    }
  };

  const displayError = localError || error;
  const hasEmail = Boolean(status?.user?.providers?.includes('email'));
  const isEmailAuth = status?.authMethod === 'email';
  const maskedEmail = status?.maskedEmail || null;
  const emailBindEnabled = meta?.features.emailBindEnabled ?? true;

  const maxGames = status?.entitlements?.features.maxSyncedGames ?? 200;
  const usedGames = status?.entitlements?.usage.syncedGames ?? 0;
  const maxDevices = status?.entitlements?.features.maxDevices ?? 3;
  const usedDevices = status?.entitlements?.usage.activeDevices ?? devices.length;
  const gamesPct = maxGames > 0 ? Math.min(100, Math.round((usedGames / maxGames) * 100)) : 0;

  const isLifetimeMember =
    status?.entitlements?.planCode === 'member_yearly' && !status?.entitlements?.expiresAt;
  const isPaidMember = Boolean(
    status?.entitlements?.planCode && status.entitlements.planCode !== 'free',
  );
  const expiryLabel = isLifetimeMember
    ? '终身有效'
    : isPaidMember && status?.entitlements?.expiresAt
      ? `有效期至 ${formatExpiryDate(status.entitlements.expiresAt)}`
      : null;

  const inUpgradeView = signedIn && showUpgrade;
  const inDeleteView = signedIn && showDeleteAccount;
  const inDeviceLimitView = !signedIn && !awaitingAccountChoice && Boolean(deviceLimitContext);
  const canGoBack = inUpgradeView || inDeleteView || inDeviceLimitView;

  const handleHeaderBack = () => {
    setLocalError(null);
    if (inUpgradeView) setShowUpgrade(false);
    else if (inDeleteView) setShowDeleteAccount(false);
    else if (inDeviceLimitView) setDeviceLimitContext(null);
  };

  const avatarInitial = (status?.user?.nickname?.trim()?.[0] ?? '棋').toUpperCase();
  const hasDirtyChanges = (status?.dirtyCount ?? 0) > 0;

  return (
    <div className="xq-surface flex flex-col flex-1 min-h-0">
      <header className="shrink-0 flex items-center justify-between px-5 py-3.5 border-b xq-border">
        <div className="flex items-center gap-2.5 min-w-0">
          {canGoBack ? (
            <button
              type="button"
              onClick={handleHeaderBack}
              className="p-1 -ml-1 rounded-md xq-btn-secondary cursor-pointer shrink-0"
              aria-label="返回"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          ) : (
            <Cloud className="w-4 h-4 text-[var(--xq-accent-jade)] shrink-0" />
          )}

          {inDeleteView && <ShieldAlert className="w-4 h-4 text-red-400 shrink-0" />}
          {inUpgradeView && <Crown className="w-4 h-4 text-[var(--xq-accent-gold)] shrink-0" />}

          <h2 className="text-base font-semibold xq-text-primary truncate">
            {inUpgradeView
              ? '象棋X Pro 会员'
              : inDeleteView
                ? '永久注销云端账号'
                : inDeviceLimitView
                  ? '设备数量已达上限'
                  : awaitingAccountChoice
                    ? '关联本机棋谱'
                    : signedIn
                      ? '云同步与账号设备'
                      : '登录同步棋谱'}
          </h2>

          {inUpgradeView ? (
            <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)] shrink-0">
              双端通用
            </span>
          ) : (
            signedIn &&
            !inDeleteView &&
            status?.entitlements && (
              <span className="px-2 py-0.5 rounded text-[11px] font-medium bg-[var(--xq-accent-jade)]/15 text-[var(--xq-accent-jade)] shrink-0">
                {status.entitlements.planName}
              </span>
            )
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1.5 rounded-md xq-btn-secondary cursor-pointer shrink-0"
          aria-label="关闭"
        >
          <X className="w-4 h-4" />
        </button>
      </header>

      {inUpgradeView && status?.user ? (
        <MembershipUpgradePanel
          currentPlanCode={status.entitlements?.planCode}
          currentPlanName={status.entitlements?.planName}
          currentExpiresAt={status.entitlements?.expiresAt ?? null}
          onBack={() => setShowUpgrade(false)}
          onPaidSuccess={async () => {
            await cloud.refreshAccountDetails();
          }}
        />
      ) : inDeleteView && status?.user ? (
        <DeleteAccountPanel
          user={status.user}
          maskedEmail={maskedEmail}
          entitlements={status.entitlements}
          loading={loading}
          onBack={() => setShowDeleteAccount(false)}
          onConfirmDelete={async () => {
            await cloud.deleteAccount();
            setShowDeleteAccount(false);
            setDeleteCompletedNotice('云端账号已永久注销，本机离线棋谱与设置已安全保留。');
          }}
        />
      ) : signedIn && status?.user ? (
        <>
          <div className="flex-1 min-h-0 overflow-y-auto xq-scrollbar p-5 space-y-3.5">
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

            {/* Card 1: 身份、云同步与邮箱安全 */}
            <section className="p-4 rounded-xl border xq-border xq-elevated space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-full bg-[var(--xq-accent-jade)]/15 border border-[var(--xq-accent-jade)]/30 text-[var(--xq-accent-jade)] flex items-center justify-center text-sm font-semibold shrink-0">
                    {avatarInitial}
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-semibold xq-text-primary truncate">
                        {status.user.nickname}
                      </span>
                      {expiryLabel && (
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)] font-mono-tabular">
                          {expiryLabel}
                        </span>
                      )}
                    </div>
                    <div className="text-xs xq-text-muted mt-0.5 truncate">
                      上次同步：{formatTimeMs(status.lastSyncAt)} · 待上传 {status.dirtyCount} 条
                      {lastReport && (
                        <>
                          {' · '}上传 {lastReport.pushed} / 拉取 {lastReport.pulled}
                          {lastReport.conflicts > 0 ? ` · 冲突 ${lastReport.conflicts}` : ''}
                          {lastReport.quotaRejected > 0
                            ? ` · 超额 ${lastReport.quotaRejected}`
                            : ''}
                        </>
                      )}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={syncing || loading}
                  onClick={() => void cloud.syncNow(false)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 cursor-pointer shrink-0 disabled:opacity-50 ${
                    hasDirtyChanges ? 'xq-btn-primary' : 'xq-btn-secondary'
                  }`}
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                  <span>{syncing ? '同步中…' : '立即同步'}</span>
                </button>
              </div>

              {emailBindEnabled && (
                <div className="pt-2.5 border-t xq-border space-y-2">
                  {hasEmail || isEmailAuth ? (
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <Mail className="w-3.5 h-3.5 text-[var(--xq-accent-jade)] shrink-0" />
                        <span className="xq-text-secondary shrink-0">
                          {isEmailAuth ? '登录邮箱' : '找回邮箱'}
                        </span>
                        {maskedEmail && (
                          <span className="font-mono-tabular xq-text-primary truncate">
                            {maskedEmail}
                          </span>
                        )}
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
                          className="text-xs xq-text-muted hover:xq-text-primary cursor-pointer shrink-0"
                        >
                          换绑邮箱
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="px-3 py-2 rounded-lg border border-[var(--xq-accent-amber)]/40 bg-[var(--xq-accent-amber)]/10 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs xq-text-secondary min-w-0">
                        <Mail className="w-3.5 h-3.5 text-[var(--xq-accent-amber)] shrink-0" />
                        <span className="truncate">
                          建议绑定常用邮箱，换设备或微信变动时可找回云端棋谱
                        </span>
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
                          className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs font-medium whitespace-nowrap cursor-pointer shrink-0"
                        >
                          去绑定
                        </button>
                      )}
                    </div>
                  )}

                  {bindSuccess && (
                    <div className="text-xs text-[var(--xq-accent-jade)] leading-relaxed">
                      {bindSuccess}
                    </div>
                  )}

                  {showBindEmail && (
                    <form onSubmit={handleBindEmail} className="space-y-2 pt-1">
                      {(hasEmail || isEmailAuth) && (
                        <div className="text-xs xq-text-muted">
                          换绑后旧邮箱将不再关联当前账号，请填写新的常用邮箱。
                        </div>
                      )}
                      <div className="flex gap-2">
                        <input
                          type="email"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="name@example.com"
                          className="flex-1 min-w-0 px-2.5 py-1.5 rounded-md border xq-border bg-transparent text-xs xq-text-primary outline-none"
                          required
                        />
                        <button
                          type="button"
                          disabled={sendingOtp || cooldown > 0 || !email.trim()}
                          onClick={() => void handleSendOtp()}
                          className="px-2.5 py-1.5 rounded-md xq-btn-secondary text-xs whitespace-nowrap cursor-pointer disabled:opacity-50"
                        >
                          {cooldown > 0 ? `${cooldown}s` : sendingOtp ? '发送中…' : '获取验证码'}
                        </button>
                      </div>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          inputMode="numeric"
                          maxLength={8}
                          value={otpCode}
                          onChange={(e) => setOtpCode(e.target.value)}
                          placeholder="请输入邮箱收到的验证码"
                          className="flex-1 min-w-0 px-2.5 py-1.5 rounded-md border xq-border bg-transparent text-xs font-mono-tabular xq-text-primary outline-none"
                          required
                        />
                        <button
                          type="submit"
                          disabled={binding}
                          className="px-3 py-1.5 rounded-md xq-btn-primary text-xs whitespace-nowrap cursor-pointer disabled:opacity-50"
                        >
                          {binding ? '提交中…' : hasEmail || isEmailAuth ? '确认换绑' : '确认绑定'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowBindEmail(false)}
                          className="px-2.5 py-1.5 rounded-md xq-btn-secondary text-xs whitespace-nowrap cursor-pointer"
                        >
                          取消
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )}
            </section>

            {/* Card 2: 权益、配额与兑换/邀请 */}
            <section className="p-4 rounded-xl border xq-border xq-elevated space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold xq-text-secondary flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                  <span>权益与云端配额</span>
                </h3>
                <div className="flex items-center gap-2">
                  {(meta?.features.redeemUiEnabled ?? true) && (
                    <button
                      type="button"
                      onClick={() => setShowRedeem((v) => !v)}
                      className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer"
                    >
                      <Ticket className="w-3.5 h-3.5 opacity-80" />
                      <span>兑换码</span>
                    </button>
                  )}
                  {meta?.features.billingEnabled && (
                    <button
                      type="button"
                      onClick={() => setShowUpgrade(true)}
                      className="px-3 py-1 rounded-md xq-btn-primary text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                    >
                      <Crown className="w-3.5 h-3.5" />
                      <span>
                        {isLifetimeMember
                          ? '查看终身权益'
                          : isPaidMember
                            ? '管理 / 续费 Pro'
                            : '升级 Pro'}
                      </span>
                    </button>
                  )}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="xq-text-secondary">云端同步棋谱</span>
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
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs xq-text-muted">
                  <span>本地棋谱不占用云端配额</span>
                  {(status.entitlements?.aiCreditsBalance ?? 0) > 0 && (
                    <span>
                      AI 算力积分：
                      <strong className="xq-text-primary font-mono-tabular">
                        {status.entitlements?.aiCreditsBalance}
                      </strong>
                    </span>
                  )}
                </div>
              </div>

              {showRedeem && (
                <form onSubmit={handleRedeem} className="pt-2 border-t xq-border flex gap-2">
                  <input
                    type="text"
                    value={redeemInput}
                    onChange={(e) => setRedeemInput(e.target.value)}
                    placeholder="输入激活码 / 早鸟码 / 棋友邀请码 (REF-...)"
                    className="flex-1 min-w-0 px-2.5 py-1.5 rounded-md border xq-border bg-transparent text-xs xq-text-primary outline-none"
                  />
                  <button
                    type="submit"
                    disabled={redeeming || !redeemInput.trim()}
                    className="px-3 py-1.5 rounded-md xq-btn-primary text-xs whitespace-nowrap cursor-pointer disabled:opacity-50"
                  >
                    {redeeming ? '验证中…' : '兑换'}
                  </button>
                </form>
              )}

              {redeemSuccess && (
                <div className="text-xs text-[var(--xq-accent-jade)]">{redeemSuccess}</div>
              )}

              {status.entitlements?.referralCode && (
                <div className="pt-2.5 border-t xq-border space-y-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="xq-text-muted shrink-0">邀请好友</span>
                      <code className="px-1.5 py-0.5 rounded bg-black/10 dark:bg-white/10 font-mono text-xs xq-text-primary">
                        {status.entitlements.referralCode}
                      </code>
                    </div>
                    <span className="text-xs xq-text-muted">
                      好友绑定各得 7 天 Pro
                      {(status.entitlements.referralCount ?? 0) > 0
                        ? `（已邀 ${status.entitlements.referralCount} 位，+${status.entitlements.referralRewardDays ?? 0} 天）`
                        : ''}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={async () => {
                        const code = status.entitlements?.referralCode;
                        if (!code) return;
                        const ok = await copyShareTextToClipboard(buildReferralInviteCopy(code));
                        if (ok) {
                          setCopiedReferral('link');
                          window.setTimeout(() => setCopiedReferral('idle'), 2000);
                        }
                      }}
                      className="px-2.5 py-1 rounded xq-btn-primary text-xs flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      {copiedReferral === 'link' ? (
                        <>
                          <Check className="w-3 h-3" />
                          <span>已复制邀请链接</span>
                        </>
                      ) : (
                        <>
                          <Link2 className="w-3 h-3" />
                          <span>复制邀请链接</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        const code = status.entitlements?.referralCode;
                        if (!code) return;
                        const ok = await copyShareTextToClipboard(code);
                        if (ok) {
                          setCopiedReferral('code');
                          window.setTimeout(() => setCopiedReferral('idle'), 2000);
                        }
                      }}
                      className="px-2.5 py-1 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer shrink-0"
                    >
                      {copiedReferral === 'code' ? (
                        <>
                          <Check className="w-3 h-3 text-[var(--xq-accent-jade)]" />
                          <span>已复制邀请码</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          <span>仅复制邀请码</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </section>

            {/* Card 3: 已登录设备 */}
            <section className="p-4 rounded-xl border xq-border xq-elevated space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <h3 className="text-xs font-semibold xq-text-secondary">已登录设备</h3>
                  <span className="text-[11px] font-mono-tabular px-1.5 py-0.5 rounded bg-white/5 xq-text-muted">
                    {usedDevices} / {maxDevices} 台
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void cloud.loadDevices()}
                  className="text-xs xq-text-muted hover:xq-text-primary flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>刷新</span>
                </button>
              </div>
              {devices.length === 0 ? (
                <div className="text-xs xq-text-muted py-1.5">暂无其他在线会话信息</div>
              ) : (
                <ul className="divide-y divide-white/5">
                  {devices.map((dev) => {
                    const isMobile =
                      dev.platform === 'weapp' ||
                      dev.platform === 'h5' ||
                      dev.platform === 'ios' ||
                      dev.platform === 'android';
                    return (
                      <li
                        key={dev.sessionId ?? dev.deviceId}
                        className="py-2 first:pt-1 last:pb-0 flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {isMobile ? (
                            <Smartphone className="w-4 h-4 xq-text-muted shrink-0" />
                          ) : (
                            <Laptop className="w-4 h-4 xq-text-muted shrink-0" />
                          )}
                          <div className="min-w-0">
                            <div className="xq-text-primary truncate flex items-center gap-1.5">
                              <span className="truncate">{dev.deviceName}</span>
                              {dev.isCurrent && (
                                <span className="text-[11px] px-1.5 py-0.5 rounded bg-[var(--xq-accent-gold)]/15 text-[var(--xq-accent-gold)] shrink-0">
                                  当前设备
                                </span>
                              )}
                            </div>
                            <div className="text-xs xq-text-muted">
                              {platformLabel(dev.platform)} · v{dev.appVersion}
                            </div>
                          </div>
                        </div>
                        {!dev.isCurrent && dev.sessionId && (
                          <button
                            type="button"
                            onClick={() => void cloud.revokeDevice(dev.sessionId!)}
                            className="px-2 py-1 rounded xq-btn-secondary text-xs text-red-400 hover:bg-red-500/15 flex items-center gap-1 cursor-pointer shrink-0"
                            title="移除该设备登录态"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>下线</span>
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>

          <footer className="shrink-0 px-5 py-3 border-t xq-border xq-elevated flex items-center justify-between gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => setShowDeleteAccount(true)}
              className="text-xs xq-text-muted hover:text-red-400 cursor-pointer disabled:opacity-50"
            >
              注销账号
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => void cloud.logout(false)}
              className="px-3 py-1.5 rounded-md xq-btn-secondary text-xs font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>退出登录</span>
            </button>
          </footer>
        </>
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto xq-scrollbar p-5 space-y-3.5">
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

          {awaitingAccountChoice && pendingAccountChoice ? (
            <AccountSwitchConfirmPanel
              choice={pendingAccountChoice}
              loading={loading}
              onConfirm={(strategy) => {
                void cloud.completeAccountLink(strategy);
              }}
              onCancel={() => cloud.cancelAccountLink()}
            />
          ) : (
            <AccountLoginView
              cloud={cloud}
              deleteCompletedNotice={deleteCompletedNotice}
              deviceLimitContext={deviceLimitContext}
              onDeviceLimitChange={setDeviceLimitContext}
              onError={setLocalError}
            />
          )}
        </div>
      )}
    </div>
  );
};
