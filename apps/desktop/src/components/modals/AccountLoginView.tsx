import React, { useEffect, useRef, useState } from 'react';
import { Check, CheckCircle2, KeyRound, Mail, QrCode, RefreshCw } from 'lucide-react';
import { openExternalUrl } from '../../appBridge';
import type { CloudDeviceLimitPayload, CloudQrTicket } from '../../cloudBridge';
import type { CloudSyncController } from '../../hooks/useCloudSyncController';
import { PRIVACY_URL, TERMS_URL } from '../../productLinks';
import { DeviceLimitPanel } from './DeviceLimitPanel';
import { formatEmailAuthError, LEGAL_VERSION } from './accountHelpers';

export interface DeviceLimitContextState {
  payload: CloudDeviceLimitPayload;
  email: string;
}

export interface AccountLoginViewProps {
  cloud: CloudSyncController;
  deleteCompletedNotice: string | null;
  deviceLimitContext: DeviceLimitContextState | null;
  onDeviceLimitChange: (next: DeviceLimitContextState | null) => void;
  onError: (msg: string | null) => void;
}

export const AccountLoginView: React.FC<AccountLoginViewProps> = ({
  cloud,
  deleteCompletedNotice,
  deviceLimitContext,
  onDeviceLimitChange,
  onError,
}) => {
  const { status, meta, loading, pendingAccountChoice } = cloud;
  const signedIn = Boolean(status?.signedIn && status.user);
  const awaitingAccountChoice = Boolean(pendingAccountChoice);

  const [agreedLegal, setAgreedLegal] = useState(false);
  const [loginTab, setLoginTab] = useState<'qr' | 'email'>('qr');

  // QR login state
  const [qrTicket, setQrTicket] = useState<CloudQrTicket | null>(null);
  const [qrStateText, setQrStateText] = useState<
    'idle' | 'loading' | 'pending' | 'scanned' | 'expired' | 'rejected' | 'error'
  >('idle');
  const [qrNotice, setQrNotice] = useState<string | null>(null);
  const [qrSecondsLeft, setQrSecondsLeft] = useState(0);
  const autoRefreshFiredRef = useRef<string | null>(null);

  // Email login state
  const [emailLoginInput, setEmailLoginInput] = useState('');
  const [emailLoginOtp, setEmailLoginOtp] = useState('');
  const [emailLoginCooldown, setEmailLoginCooldown] = useState(0);
  const [sendingLoginOtp, setSendingLoginOtp] = useState(false);
  const [verifyingLoginOtp, setVerifyingLoginOtp] = useState(false);
  const [loginOtpNotice, setLoginOtpNotice] = useState<string | null>(null);

  const emailLoginEnabled = Boolean(meta?.features.emailLoginEnabled);
  const qrLoginEnabled = meta?.features.qrWeappLoginEnabled ?? true;

  useEffect(() => {
    if (!emailLoginEnabled && loginTab === 'email') {
      setLoginTab('qr');
    } else if (!qrLoginEnabled && emailLoginEnabled && loginTab === 'qr') {
      setLoginTab('email');
    }
  }, [emailLoginEnabled, loginTab, qrLoginEnabled]);

  useEffect(() => {
    if (emailLoginCooldown <= 0) return;
    const t = window.setTimeout(() => setEmailLoginCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [emailLoginCooldown]);

  const startQrFlow = async (forceAgreed = false) => {
    if (!cloud.isTauri) return;
    if (!agreedLegal && !forceAgreed) {
      onError('请先勾选同意《用户协议》与《隐私政策》');
      setQrTicket(null);
      setQrStateText('idle');
      return;
    }
    setQrStateText('loading');
    setQrNotice(null);
    onError(null);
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
    if (
      signedIn ||
      awaitingAccountChoice ||
      Boolean(deviceLimitContext) ||
      loginTab !== 'qr' ||
      !cloud.isTauri ||
      !agreedLegal
    ) {
      return;
    }
    if (meta && !meta.features.qrWeappLoginEnabled) return;
    if (qrStateText === 'idle') {
      void startQrFlow();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    signedIn,
    awaitingAccountChoice,
    deviceLimitContext,
    loginTab,
    cloud.isTauri,
    agreedLegal,
    meta?.features.qrWeappLoginEnabled,
  ]);

  useEffect(() => {
    if (
      signedIn ||
      awaitingAccountChoice ||
      Boolean(deviceLimitContext) ||
      loginTab !== 'qr' ||
      !qrTicket
    ) {
      return;
    }
    if (qrStateText !== 'pending' && qrStateText !== 'scanned') return;

    const timer = window.setInterval(async () => {
      try {
        const res = await cloud.pollQr(qrTicket.ticketId, qrTicket.pollSecret);
        if (res.status === 'scanned') {
          setQrStateText('scanned');
        } else if (res.status === 'expired') {
          setQrStateText('expired');
          if (autoRefreshFiredRef.current !== qrTicket.ticketId) {
            autoRefreshFiredRef.current = qrTicket.ticketId;
            void startQrFlow();
          }
        } else if (res.status === 'rejected') {
          setQrStateText('rejected');
        } else if (res.status === 'approved') {
          setQrTicket(null);
          setQrStateText('idle');
        }
      } catch {
        // Keep polling on transient hiccups until expiry.
      }
    }, 2000);

    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [awaitingAccountChoice, cloud, deviceLimitContext, loginTab, qrStateText, qrTicket, signedIn]);

  useEffect(() => {
    if (
      signedIn ||
      awaitingAccountChoice ||
      Boolean(deviceLimitContext) ||
      loginTab !== 'qr' ||
      !qrTicket ||
      qrStateText !== 'pending'
    ) {
      return;
    }
    const tick = () => {
      const left = Math.max(0, Math.floor((qrTicket.expiresAt - Date.now()) / 1000));
      setQrSecondsLeft(left);
      if (left <= 15 && autoRefreshFiredRef.current !== qrTicket.ticketId) {
        autoRefreshFiredRef.current = qrTicket.ticketId;
        void startQrFlow();
      }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qrTicket?.ticketId, qrStateText, signedIn, awaitingAccountChoice, deviceLimitContext, loginTab]);

  const handleSendLoginOtp = async () => {
    if (sendingLoginOtp || verifyingLoginOtp || emailLoginCooldown > 0) return;
    const cleanEmail = emailLoginInput.trim();
    if (!cleanEmail.includes('@')) {
      onError('请输入有效的邮箱地址');
      return;
    }
    onError(null);
    setLoginOtpNotice(null);
    setSendingLoginOtp(true);
    try {
      const res = await cloud.sendEmailOtp(cleanEmail, 'login');
      const ttlMin = Math.max(1, Math.round((res.expiresInSec || 300) / 60));
      setEmailLoginCooldown(res.cooldownSec || 60);
      setLoginOtpNotice(`验证码已发送至 ${cleanEmail}（约 ${ttlMin} 分钟有效，未收到请查垃圾箱）`);
    } catch (e) {
      onError(formatEmailAuthError(e, '发送验证码失败，请稍后重试'));
    } finally {
      setSendingLoginOtp(false);
    }
  };

  const handleEmailLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (verifyingLoginOtp) return;
    onError(null);
    if (!agreedLegal) {
      onError('请先阅读并勾选下方《用户协议》与《隐私政策》');
      return;
    }
    const cleanEmail = emailLoginInput.trim();
    const cleanOtp = emailLoginOtp.trim();
    if (!cleanEmail.includes('@')) {
      onError('请输入有效的邮箱地址');
      return;
    }
    if (!/^\d{4,8}$/.test(cleanOtp)) {
      onError('请输入邮箱收到的 4～8 位数字验证码');
      return;
    }
    setVerifyingLoginOtp(true);
    try {
      const res = await cloud.verifyEmailOtp(cleanEmail, cleanOtp, LEGAL_VERSION);
      if (res.outcome === 'device_limit' && res.deviceLimit) {
        onDeviceLimitChange({ payload: res.deviceLimit, email: cleanEmail });
      } else {
        onDeviceLimitChange(null);
        setEmailLoginOtp('');
        setLoginOtpNotice(null);
      }
    } catch (err) {
      onError(formatEmailAuthError(err, '邮箱验证码登录失败，请稍后重试'));
    } finally {
      setVerifyingLoginOtp(false);
    }
  };

  if (deviceLimitContext) {
    return (
      <DeviceLimitPanel
        key={
          deviceLimitContext.payload.evictionToken ??
          String(deviceLimitContext.payload.currentActive)
        }
        payload={deviceLimitContext.payload}
        loading={loading}
        onEvict={async ({ evictionToken, evictSessionIds, evictAll }) => {
          const res = await cloud.evictDevicesAndLogin({
            evictionToken,
            evictSessionIds,
            evictAll,
            email: deviceLimitContext.email,
          });
          if (res.outcome === 'device_limit' && res.deviceLimit) {
            onDeviceLimitChange({
              payload: res.deviceLimit,
              email: deviceLimitContext.email,
            });
          } else {
            onDeviceLimitChange(null);
            setEmailLoginOtp('');
            setLoginOtpNotice(null);
          }
        }}
        onCancel={() => {
          onDeviceLimitChange(null);
          onError(null);
        }}
      />
    );
  }

  return (
    <div className="space-y-3.5">
      {deleteCompletedNotice && (
        <div className="px-3 py-2 rounded-lg border xq-border bg-[var(--xq-accent-jade)]/10 text-xs text-[var(--xq-accent-jade)] flex items-center gap-2">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>{deleteCompletedNotice}</span>
        </div>
      )}

      <p className="text-xs xq-text-secondary leading-relaxed">
        本地棋盘、引擎与棋谱库<strong className="xq-text-primary font-medium">永久免费</strong>；登录可跨端增量同步自存棋谱、专题夹与错题（免费含 200 局 / 3 台设备）。
      </p>

      {qrLoginEnabled && emailLoginEnabled && (
        <div className="grid grid-cols-2 gap-1 p-1 rounded-lg border xq-border xq-elevated">
          <button
            type="button"
            onClick={() => {
              setLoginTab('qr');
              onError(null);
            }}
            className={`py-1.5 px-3 rounded-md text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
              loginTab === 'qr' ? 'xq-btn-primary' : 'xq-text-secondary hover:xq-text-primary'
            }`}
          >
            <QrCode className="w-3.5 h-3.5" />
            <span>微信扫码登录</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setLoginTab('email');
              onError(null);
            }}
            className={`py-1.5 px-3 rounded-md text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
              loginTab === 'email' ? 'xq-btn-primary' : 'xq-text-secondary hover:xq-text-primary'
            }`}
          >
            <Mail className="w-3.5 h-3.5" />
            <span>邮箱验证码</span>
          </button>
        </div>
      )}

      {loginTab === 'email' && emailLoginEnabled ? (
        <form
          onSubmit={handleEmailLogin}
          className="p-4 rounded-xl border xq-border xq-elevated space-y-3"
        >
          <div className="text-xs xq-text-muted leading-relaxed">
            已在小程序用过？请先在小程序绑定邮箱后用同一邮箱登录，新邮箱可直接注册。
          </div>

          <div className="space-y-1">
            <label className="block text-xs xq-text-secondary">邮箱地址</label>
            <div className="flex gap-2">
              <input
                type="email"
                value={emailLoginInput}
                onChange={(e) => {
                  setEmailLoginInput(e.target.value);
                  if (loginOtpNotice) setLoginOtpNotice(null);
                  onError(null);
                }}
                placeholder="name@example.com"
                className="flex-1 min-w-0 px-3 py-1.5 rounded-md border xq-border bg-transparent text-xs xq-text-primary outline-none"
                required
              />
              <button
                type="button"
                disabled={
                  sendingLoginOtp ||
                  verifyingLoginOtp ||
                  emailLoginCooldown > 0 ||
                  !emailLoginInput.trim()
                }
                onClick={() => void handleSendLoginOtp()}
                className="px-3 py-1.5 rounded-md xq-btn-secondary text-xs whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                {emailLoginCooldown > 0
                  ? `${emailLoginCooldown}s`
                  : sendingLoginOtp
                    ? '发送中…'
                    : '获取验证码'}
              </button>
            </div>
          </div>

          <div className="space-y-1">
            <label className="block text-xs xq-text-secondary">验证码</label>
            <input
              type="text"
              inputMode="numeric"
              maxLength={8}
              value={emailLoginOtp}
              onChange={(e) => {
                setEmailLoginOtp(e.target.value);
                onError(null);
              }}
              placeholder="请输入邮箱收到的 4～8 位数字"
              className="w-full px-3 py-1.5 rounded-md border xq-border bg-transparent text-xs font-mono-tabular xq-text-primary outline-none"
              required
            />
            {loginOtpNotice && (
              <div className="text-xs text-[var(--xq-accent-jade)] leading-relaxed pt-0.5">
                {loginOtpNotice}
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={verifyingLoginOtp || loading}
            className="w-full py-2 rounded-md xq-btn-primary text-xs font-medium flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>{verifyingLoginOtp || loading ? '正在验证…' : '登录并启用云同步'}</span>
          </button>
        </form>
      ) : qrLoginEnabled ? (
        <div className="p-4 rounded-xl border xq-border xq-elevated flex flex-col items-center text-center space-y-3">
          {!agreedLegal ? (
            <div className="py-5 px-2 space-y-3 flex flex-col items-center">
              <div className="w-12 h-12 rounded-xl border xq-border bg-white/5 flex items-center justify-center">
                <QrCode className="w-6 h-6 xq-text-muted" />
              </div>
              <div className="text-xs xq-text-secondary leading-relaxed max-w-xs">
                同意下方《用户协议》与《隐私政策》后即可生成微信扫码登录小程序码
              </div>
              <button
                type="button"
                onClick={() => {
                  setAgreedLegal(true);
                  onError(null);
                  void startQrFlow(true);
                }}
                className="px-4 py-1.5 rounded-md xq-btn-primary text-xs font-medium cursor-pointer"
              >
                同意协议并生成扫码
              </button>
            </div>
          ) : qrStateText === 'loading' ? (
            <div className="h-44 w-44 flex items-center justify-center text-xs xq-text-muted">
              正在生成小程序码…
            </div>
          ) : qrTicket && qrStateText !== 'error' ? (
            <>
              <div className="p-2 rounded-xl bg-white shadow-sm">
                <img
                  src={qrTicket.qrImageUrl}
                  alt="微信扫码登录小程序码"
                  className="w-40 h-40 object-contain"
                />
              </div>
              <div className="text-xs xq-text-secondary leading-relaxed">
                {qrStateText === 'scanned'
                  ? '已扫码，请在手机微信小程序上确认登录…'
                  : qrStateText === 'expired'
                    ? '小程序码已过期，正在自动刷新…'
                    : qrStateText === 'rejected'
                      ? '手机端已取消本次登录'
                      : `微信扫描上方小程序码登录（${qrSecondsLeft}s 后自动刷新）`}
              </div>
              <button
                type="button"
                onClick={() => void startQrFlow()}
                className="px-3 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                <span>刷新二维码</span>
              </button>
            </>
          ) : (
            <div className="py-5 px-2 space-y-2.5">
              <div className="text-xs xq-text-secondary leading-relaxed">
                {qrNotice || '微信小程序扫码暂未就绪，请稍后重试。'}
              </div>
              <div className="flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => void startQrFlow()}
                  className="px-3 py-1.5 rounded-md xq-btn-secondary text-xs cursor-pointer"
                >
                  重试扫码
                </button>
                {emailLoginEnabled && (
                  <button
                    type="button"
                    onClick={() => {
                      setLoginTab('email');
                      onError(null);
                    }}
                    className="px-3 py-1.5 rounded-md xq-btn-primary text-xs cursor-pointer"
                  >
                    使用邮箱验证码
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="p-4 rounded-xl border xq-border xq-elevated text-xs xq-text-secondary text-center">
          当前同步服务暂未开放登录入口，请稍后再试。
        </div>
      )}

      <div className="flex items-start gap-2 text-xs xq-text-muted leading-relaxed">
        <button
          type="button"
          role="checkbox"
          aria-checked={agreedLegal}
          aria-label="同意用户协议与隐私政策"
          onClick={() => {
            const next = !agreedLegal;
            setAgreedLegal(next);
            if (next) onError(null);
          }}
          className={`mt-0.5 w-4 h-4 rounded border flex items-center justify-center shrink-0 cursor-pointer transition-colors ${
            agreedLegal
              ? 'border-[var(--xq-accent-jade)] bg-[var(--xq-accent-jade)] text-[#161514]'
              : 'xq-border bg-transparent'
          }`}
        >
          {agreedLegal && <Check className="w-3 h-3 stroke-[2.5]" />}
        </button>
        <span
          className="cursor-pointer select-none"
          onClick={() => {
            const next = !agreedLegal;
            setAgreedLegal(next);
            if (next) onError(null);
          }}
        >
          我已阅读并同意
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              void openExternalUrl(TERMS_URL).catch((err) =>
                onError(err instanceof Error ? err.message : String(err)),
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
                onError(err instanceof Error ? err.message : String(err)),
              );
            }}
            className="mx-0.5 text-[var(--xq-accent-gold)] hover:underline cursor-pointer"
          >
            《隐私政策》
          </button>
          （v{LEGAL_VERSION}），仅同步我主动保存的棋谱与学习记录。
        </span>
      </div>
    </div>
  );
};
