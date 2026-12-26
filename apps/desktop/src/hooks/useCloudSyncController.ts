import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  cloudCancelPendingAuth,
  cloudCompletePendingAuth,
  cloudDeleteAccount,
  cloudDeviceEvictLogin,
  cloudEmailBind,
  cloudEmailSend,
  cloudEmailVerify,
  cloudFetchMeta,
  cloudGetStatus,
  cloudListDevices,
  cloudLogout,
  cloudQrCreate,
  cloudQrPoll,
  cloudRedeemCode,
  cloudRefreshEntitlements,
  cloudRevokeDevice,
  cloudSyncNow,
  isCloudDesktopRuntime,
  onCloudSessionInvalidated,
  type AccountLinkStrategy,
  type CloudAccountStatus,
  type CloudAuthStepResult,
  type CloudDeviceInfo,
  type CloudEmailOtpPurpose,
  type CloudOtpSendResult,
  type CloudQrPollResult,
  type CloudQrTicket,
  type CloudRedeemResult,
  type CloudServerMeta,
  type CloudSyncRunReport,
} from '../cloudBridge';

export type PendingAccountChoice = {
  localLibraryCount: number;
  dirtyCount: number;
  isFirstLink: boolean;
  previousUserId?: string | null;
};

const NUDGE_DISMISS_KEY = 'xiangqix.cloudNudgeDismissedUntil';
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const AUTO_SYNC_INTERVAL_MS = 5 * 60 * 1000;
const BACKGROUND_SYNC_INTERVAL_MS = 30 * 60 * 1000;
const AUTO_SYNC_MIN_GAP_MS = 30 * 1000;
const ENTITLEMENT_REFRESH_INTERVAL_MS = 30 * 60 * 1000;
const ENTITLEMENT_RETRY_DELAY_MS = 60 * 1000;

function readNudgeDismissed(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(NUDGE_DISMISS_KEY);
    if (!raw) return false;
    if (raw === 'forever') return true;
    const until = Number(raw);
    return Number.isFinite(until) && until > Date.now();
  } catch {
    return false;
  }
}

export interface UseCloudSyncControllerArgs {
  onDataSynced: () => Promise<void> | void;
  onStatusMessage?: (msg: string) => void;
}

export function useCloudSyncController({
  onDataSynced,
  onStatusMessage,
}: UseCloudSyncControllerArgs) {
  const isTauri = useMemo(() => isCloudDesktopRuntime(), []);
  const [status, setStatus] = useState<CloudAccountStatus | null>(null);
  const [meta, setMeta] = useState<CloudServerMeta | null>(null);
  const [devices, setDevices] = useState<CloudDeviceInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastReport, setLastReport] = useState<CloudSyncRunReport | null>(null);
  const [nudgeDismissed, setNudgeDismissed] = useState<boolean>(() => readNudgeDismissed());
  const [pendingAccountChoice, setPendingAccountChoice] = useState<PendingAccountChoice | null>(
    null,
  );

  const lastAutoSyncAttemptRef = useRef<number>(0);
  const lastEntitlementRefreshRef = useRef<number>(0);
  const syncingRef = useRef<boolean>(false);

  const refreshStatus = useCallback(async (): Promise<CloudAccountStatus | null> => {
    if (!isTauri) return null;
    try {
      const next = await cloudGetStatus();
      setStatus(next);
      if (next?.serverMeta) {
        setMeta(next.serverMeta);
      }
      setError(next?.lastError ?? null);
      return next;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      return null;
    }
  }, [isTauri]);

  const refreshMeta = useCallback(async (): Promise<CloudServerMeta | null> => {
    if (!isTauri) return null;
    try {
      const nextMeta = await cloudFetchMeta();
      setMeta(nextMeta);
      return nextMeta;
    } catch {
      // Quietly ignore offline meta failure so offline use stays frictionless.
      return null;
    }
  }, [isTauri]);

  const syncNow = useCallback(
    async (silent = false): Promise<CloudSyncRunReport | null> => {
      if (!isTauri || syncingRef.current) return null;
      syncingRef.current = true;
      setSyncing(true);
      if (!silent) setError(null);
      try {
        const report = await cloudSyncNow();
        setLastReport(report);
        if (report.pulled > 0 || report.conflicts > 0) {
          await onDataSynced();
        }
        await refreshStatus();
        if (!silent) {
          const summary =
            report.quotaRejected > 0
              ? `同步完成（上传 ${report.pushed} / 拉取 ${report.pulled}），有 ${report.quotaRejected} 条超出当前额度未上传`
              : `云同步完成：上传 ${report.pushed} 条，拉取 ${report.pulled} 条${
                  report.conflicts > 0 ? `，保留 ${report.conflicts} 份冲突副本` : ''
                }`;
          onStatusMessage?.(summary);
        }
        return report;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        setError(msg);
        if (!silent) {
          onStatusMessage?.(`同步失败：${msg}`);
        }
        await refreshStatus();
        return null;
      } finally {
        syncingRef.current = false;
        setSyncing(false);
      }
    },
    [isTauri, onDataSynced, onStatusMessage, refreshStatus],
  );

  const loadDevices = useCallback(async () => {
    if (!isTauri) return;
    try {
      const list = await cloudListDevices();
      setDevices(list);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [isTauri]);

  const refreshAccountDetails = useCallback(async () => {
    if (!isTauri) return;
    setLoading(true);
    try {
      const cur = await refreshStatus();
      if (cur?.signedIn) {
        lastEntitlementRefreshRef.current = Date.now();
        await Promise.allSettled([cloudRefreshEntitlements(), loadDevices()]);
        await refreshStatus();
      }
    } finally {
      setLoading(false);
    }
  }, [isTauri, loadDevices, refreshStatus]);

  useEffect(() => {
    if (!isTauri) return;
    let active = true;
    let unlisten: (() => void) | null = null;
    void onCloudSessionInvalidated(() => {
      if (!active) return;
      setDevices([]);
      void refreshStatus();
      onStatusMessage?.('登录状态已失效，请重新登录（本机棋谱已安全保留）');
    }).then((fn) => {
      if (active) {
        unlisten = fn;
      } else {
        fn();
      }
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [isTauri, onStatusMessage, refreshStatus]);

  useEffect(() => {
    if (!isTauri) return;
    void refreshStatus().then((s) => {
      void refreshMeta();
      if (s?.signedIn) {
        const startedAt = Date.now();
        lastEntitlementRefreshRef.current = startedAt;
        void cloudRefreshEntitlements()
          .then(() => refreshStatus())
          .catch(() => {
            lastEntitlementRefreshRef.current =
              startedAt - ENTITLEMENT_REFRESH_INTERVAL_MS + ENTITLEMENT_RETRY_DELAY_MS;
          });
      }
    });
  }, [isTauri, refreshMeta, refreshStatus]);

  const statusRef = useRef(status);
  statusRef.current = status;

  useEffect(() => {
    if (!isTauri || !status?.signedIn) return;
    const isWindowVisible = () =>
      typeof document === 'undefined' || document.visibilityState === 'visible';
    const maybeRefreshEntitlements = (now: number) => {
      if (now - lastEntitlementRefreshRef.current < ENTITLEMENT_REFRESH_INTERVAL_MS) return;
      lastEntitlementRefreshRef.current = now;
      void cloudRefreshEntitlements()
        .then(() => refreshStatus())
        .catch(() => {
          lastEntitlementRefreshRef.current =
            now - ENTITLEMENT_REFRESH_INTERVAL_MS + ENTITLEMENT_RETRY_DELAY_MS;
        });
    };
    const maybeAutoSync = () => {
      const current = statusRef.current;
      if (!current?.signedIn) return;
      const now = Date.now();
      const visible = isWindowVisible();
      const targetInterval = visible ? AUTO_SYNC_INTERVAL_MS : BACKGROUND_SYNC_INTERVAL_MS;
      if (now - lastAutoSyncAttemptRef.current < AUTO_SYNC_MIN_GAP_MS) return;
      const stale = !current.lastSyncAt || now - current.lastSyncAt > targetInterval;
      if ((visible && current.dirtyCount > 0) || stale) {
        lastAutoSyncAttemptRef.current = now;
        void syncNow(true);
      }
      if (visible) {
        maybeRefreshEntitlements(now);
      }
    };
    const timer = window.setInterval(maybeAutoSync, AUTO_SYNC_INTERVAL_MS);
    const onWake = () => {
      if (!isWindowVisible()) return;
      const now = Date.now();
      maybeRefreshEntitlements(now);
      void refreshStatus().then((fresh) => {
        if (!fresh?.signedIn) return;
        const stale = !fresh.lastSyncAt || Date.now() - fresh.lastSyncAt > AUTO_SYNC_INTERVAL_MS;
        if (fresh.dirtyCount > 0 || stale) {
          const ts = Date.now();
          if (ts - lastAutoSyncAttemptRef.current >= AUTO_SYNC_MIN_GAP_MS) {
            lastAutoSyncAttemptRef.current = ts;
            void syncNow(true);
          }
        }
      });
    };
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onWake);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onWake);
    };
  }, [isTauri, refreshStatus, status?.signedIn, syncNow]);

  const createQr = useCallback(async (): Promise<CloudQrTicket> => {
    setError(null);
    return await cloudQrCreate();
  }, []);

  const pollQr = useCallback(
    async (ticketId: string, pollSecret: string): Promise<CloudQrPollResult> => {
      const res = await cloudQrPoll(ticketId, pollSecret);
      if (res.status === 'approved') {
        if (res.needsAccountChoice) {
          setPendingAccountChoice({
            localLibraryCount: res.localLibraryCount ?? 0,
            dirtyCount: res.dirtyCount ?? 0,
            isFirstLink: Boolean(res.isFirstLink),
            previousUserId: res.previousUserId,
          });
          return res;
        }
        setPendingAccountChoice(null);
        await refreshAccountDetails();
        await syncNow(true);
      }
      return res;
    },
    [refreshAccountDetails, syncNow],
  );

  const completeAccountLink = useCallback(
    async (strategy: AccountLinkStrategy) => {
      setLoading(true);
      setError(null);
      try {
        const next = await cloudCompletePendingAuth(strategy);
        setStatus(next);
        setPendingAccountChoice(null);
        await refreshAccountDetails();
        await syncNow(true);
        onStatusMessage?.(
          strategy === 'merge'
            ? '已登录：本机棋谱将合并同步到云端账号'
            : '已登录：本机棋谱保留为离线副本，正在拉取云端数据',
        );
        return next;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        setError(msg);
        throw e;
      } finally {
        setLoading(false);
      }
    },
    [onStatusMessage, refreshAccountDetails, syncNow],
  );

  const cancelAccountLink = useCallback(async () => {
    setError(null);
    try {
      await cloudCancelPendingAuth();
    } catch {
      // Best-effort clear of in-memory pending auth.
    }
    setPendingAccountChoice(null);
    onStatusMessage?.('已取消登录，本机棋谱未改动');
  }, [onStatusMessage]);

  const handleDirectAuthStepResult = useCallback(
    async (res: CloudAuthStepResult): Promise<CloudAuthStepResult> => {
      if (res.outcome === 'needs_account_choice') {
        setPendingAccountChoice({
          localLibraryCount: res.localLibraryCount ?? 0,
          dirtyCount: res.dirtyCount ?? 0,
          isFirstLink: Boolean(res.isFirstLink),
          previousUserId: res.previousUserId,
        });
        return res;
      }
      if (res.outcome === 'device_limit') {
        return res;
      }
      setPendingAccountChoice(null);
      if (res.status) {
        setStatus(res.status);
      }
      await refreshAccountDetails();
      await syncNow(true);
      return res;
    },
    [refreshAccountDetails, syncNow],
  );

  const sendEmailOtp = useCallback(
    async (
      email: string,
      purpose: CloudEmailOtpPurpose = 'bind',
    ): Promise<CloudOtpSendResult> => {
      setError(null);
      return await cloudEmailSend(email, purpose);
    },
    [],
  );

  const verifyEmailOtp = useCallback(
    async (
      email: string,
      code: string,
      agreedLegalVersion: string,
    ): Promise<CloudAuthStepResult> => {
      setLoading(true);
      setError(null);
      try {
        const res = await cloudEmailVerify(email, code, agreedLegalVersion);
        return await handleDirectAuthStepResult(res);
      } finally {
        setLoading(false);
      }
    },
    [handleDirectAuthStepResult],
  );

  const evictDevicesAndLogin = useCallback(
    async (params: {
      evictionToken: string;
      evictSessionIds: string[];
      evictAll?: boolean;
      email?: string;
    }): Promise<CloudAuthStepResult> => {
      setLoading(true);
      setError(null);
      try {
        const res = await cloudDeviceEvictLogin(params);
        return await handleDirectAuthStepResult(res);
      } finally {
        setLoading(false);
      }
    },
    [handleDirectAuthStepResult],
  );

  const bindEmail = useCallback(
    async (email: string, code: string) => {
      setError(null);
      const profile = await cloudEmailBind(email, code);
      await refreshAccountDetails();
      return profile;
    },
    [refreshAccountDetails],
  );

  const revokeDevice = useCallback(
    async (sessionId: string) => {
      setError(null);
      await cloudRevokeDevice(sessionId);
      await loadDevices();
      await cloudRefreshEntitlements().catch(() => {});
      await refreshStatus();
    },
    [loadDevices, refreshStatus],
  );

  const redeemCode = useCallback(
    async (code: string): Promise<CloudRedeemResult> => {
      setError(null);
      const res = await cloudRedeemCode(code);
      await refreshAccountDetails();
      onStatusMessage?.(`兑换成功：当前方案 ${res.planCode}`);
      return res;
    },
    [onStatusMessage, refreshAccountDetails],
  );

  const logout = useCallback(
    async (allDevices = false) => {
      setLoading(true);
      setError(null);
      try {
        await cloudLogout(allDevices);
        setDevices([]);
        setLastReport(null);
        setPendingAccountChoice(null);
        await refreshStatus();
        onStatusMessage?.('已退出云端账号（本地棋谱保留在本机）');
      } finally {
        setLoading(false);
      }
    },
    [onStatusMessage, refreshStatus],
  );

  const deleteAccount = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      await cloudDeleteAccount();
      setDevices([]);
      setLastReport(null);
      setPendingAccountChoice(null);
      await refreshStatus();
      onStatusMessage?.('云端账号已永久注销，本机离线棋谱已安全保留');
    } finally {
      setLoading(false);
    }
  }, [onStatusMessage, refreshStatus]);

  const dismissNudge = useCallback((permanent: boolean) => {
    setNudgeDismissed(true);
    try {
      const value = permanent ? 'forever' : String(Date.now() + THIRTY_DAYS_MS);
      window.localStorage.setItem(NUDGE_DISMISS_KEY, value);
    } catch {
      // ignore storage errors
    }
  }, []);

  const shouldShowLibraryNudge = Boolean(
    isTauri &&
      status &&
      !status.signedIn &&
      status.localLibraryCount >= 10 &&
      !nudgeDismissed &&
      (meta?.features.loginNudgesEnabled ?? true),
  );

  return {
    isTauri,
    status,
    meta,
    devices,
    loading,
    syncing,
    error,
    lastReport,
    shouldShowLibraryNudge,
    dismissNudge,
    pendingAccountChoice,
    refreshStatus,
    refreshMeta,
    refreshAccountDetails,
    syncNow,
    createQr,
    pollQr,
    completeAccountLink,
    cancelAccountLink,
    sendEmailOtp,
    verifyEmailOtp,
    evictDevicesAndLogin,
    bindEmail,
    loadDevices,
    revokeDevice,
    redeemCode,
    logout,
    deleteAccount,
    clearError: () => setError(null),
  };
}

export type CloudSyncController = ReturnType<typeof useCloudSyncController>;
