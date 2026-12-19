import { useCallback, useEffect, useRef, useState } from 'react';
import {
  checkAppUpdate,
  downloadAppUpdateBundle,
  getAppVersion,
  installStagedAppUpdate,
  getProductLinks,
  getValidCachedUpdate,
  listenUpdateProgress,
  openExternalUrl,
  resolveUpdateDownloadUrl,
  sanitizeHttpsUrl,
  shouldRunDailyUpdateCheck,
  type CachedAutoUpdateState,
  type ProductLinks,
  type UpdateCheckResult,
  type UpdateDownloadProgress,
  type UpdateDownloadResult,
} from '../appBridge';
import {
  DOWNLOAD_URL,
  UPDATE_MANIFEST_URL,
  WEBSITE_URL,
} from '../productLinks';

const DISMISSED_UPDATE_VERSION_KEY = 'xiangqix.desktop.dismissedUpdateVersion';
const AUTO_UPDATE_STATE_KEY = 'xiangqix.desktop.autoUpdateState.v1';
const AUTO_CHECK_TICK_MS = 60 * 60 * 1000;

function readDismissedVersion(): string | null {
  try {
    const val = localStorage.getItem(DISMISSED_UPDATE_VERSION_KEY);
    return val && val.trim() ? val.trim() : null;
  } catch {
    return null;
  }
}

function writeDismissedVersion(version: string): void {
  try {
    localStorage.setItem(DISMISSED_UPDATE_VERSION_KEY, version);
  } catch {
    /* ignore storage errors */
  }
}

function readAutoUpdateState(): CachedAutoUpdateState | null {
  try {
    const raw = localStorage.getItem(AUTO_UPDATE_STATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedAutoUpdateState> | null;
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.lastCheckedAt !== 'number' ||
      !Number.isFinite(parsed.lastCheckedAt)
    ) {
      return null;
    }
    const result =
      parsed.result && typeof parsed.result === 'object'
        ? (parsed.result as UpdateCheckResult)
        : null;
    return {
      lastCheckedAt: parsed.lastCheckedAt,
      result,
    };
  } catch {
    return null;
  }
}

function writeAutoUpdateState(state: CachedAutoUpdateState): void {
  try {
    localStorage.setItem(AUTO_UPDATE_STATE_KEY, JSON.stringify(state));
  } catch {
    /* ignore storage errors */
  }
}

export interface UseAppVersionAndUpdateOptions {
  autoDownloadUpdate?: boolean;
  onStatusMessage?: (msg: string) => void;
}

export function useAppVersionAndUpdate({
  autoDownloadUpdate = true,
  onStatusMessage,
}: UseAppVersionAndUpdateOptions = {}) {
  const initialCachedRef = useRef<CachedAutoUpdateState | null | undefined>(undefined);
  if (initialCachedRef.current === undefined) {
    initialCachedRef.current = readAutoUpdateState();
  }
  const initialCached = initialCachedRef.current;

  const [appVersion, setAppVersion] = useState('1.0.0');
  const [productLinks, setProductLinks] = useState<ProductLinks>({
    websiteUrl: WEBSITE_URL,
    supportUrl: '',
    downloadUrl: DOWNLOAD_URL,
    updateManifestUrl: UPDATE_MANIFEST_URL,
  });
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(
    initialCached?.lastCheckedAt ?? null,
  );
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(() =>
    getValidCachedUpdate(initialCached, '1.0.0'),
  );
  const [updateChecking, setUpdateChecking] = useState(false);
  const [updateDownloading, setUpdateDownloading] = useState(false);
  const [updateDownloadProgress, setUpdateDownloadProgress] =
    useState<UpdateDownloadProgress | null>(null);
  const [updateDownloaded, setUpdateDownloaded] = useState<UpdateDownloadResult | null>(null);
  const [updateReadyVersion, setUpdateReadyVersion] = useState<string | null>(null);
  const [updateInstalledOnDisk, setUpdateInstalledOnDisk] = useState(false);
  const [hasManualCheckResult, setHasManualCheckResult] = useState(false);
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(() => readDismissedVersion());

  const manualCheckedRef = useRef(false);
  const manualCheckInFlightRef = useRef(false);
  const autoCheckInFlightRef = useRef(false);
  const updateDownloadingRef = useRef(false);
  const autoDownloadedVersionRef = useRef<string | null>(null);
  const lastCheckedAtRef = useRef<number | null>(lastCheckedAt);

  useEffect(() => {
    lastCheckedAtRef.current = lastCheckedAt;
  }, [lastCheckedAt]);

  useEffect(() => {
    let cancelled = false;
    void getAppVersion().then((v) => {
      if (!cancelled && v) setAppVersion(v);
    });
    void getProductLinks().then((links) => {
      if (!cancelled && links) setProductLinks(links);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (manualCheckedRef.current) return;
    const cached = readAutoUpdateState();
    const valid = getValidCachedUpdate(cached, appVersion);
    if (valid) {
      setUpdateInfo(valid);
    } else {
      if (cached?.result?.hasUpdate) {
        writeAutoUpdateState({ lastCheckedAt: cached.lastCheckedAt, result: null });
      }
      setUpdateInfo((prev) => (prev?.hasUpdate ? null : prev));
    }
  }, [appVersion]);

  useEffect(() => {
    const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
    if (!isTauri) return;

    let cancelled = false;

    const maybeRunDailyAutoCheck = () => {
      if (
        cancelled ||
        autoCheckInFlightRef.current ||
        manualCheckInFlightRef.current ||
        !shouldRunDailyUpdateCheck(lastCheckedAtRef.current, Date.now())
      ) {
        return;
      }

      autoCheckInFlightRef.current = true;
      void checkAppUpdate()
        .then((res) => {
          if (cancelled) return;
          if (res.current) setAppVersion(res.current);

          if (res.status === 'ok' || res.status === 'up_to_date') {
            const now = Date.now();
            lastCheckedAtRef.current = now;
            setLastCheckedAt(now);
            writeAutoUpdateState({
              lastCheckedAt: now,
              result: res.hasUpdate && res.latest ? res : null,
            });
          }

          if (manualCheckedRef.current) return;

          if (res.hasUpdate && res.latest) {
            setUpdateInfo(res);
          } else if (res.status === 'up_to_date') {
            setUpdateInfo(null);
          }
        })
        .catch(() => {
          /* silent daily check ignores transient errors so it can retry later */
        })
        .finally(() => {
          autoCheckInFlightRef.current = false;
        });
    };

    const startupTimer = window.setTimeout(maybeRunDailyAutoCheck, 2500);
    const intervalId = window.setInterval(maybeRunDailyAutoCheck, AUTO_CHECK_TICK_MS);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        maybeRunDailyAutoCheck();
      }
    };
    const handleFocus = () => {
      maybeRunDailyAutoCheck();
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', handleFocus);

    return () => {
      cancelled = true;
      window.clearTimeout(startupTimer);
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', handleFocus);
    };
  }, []);

  const checkForUpdates = useCallback(
    async (opts?: { manual?: boolean }): Promise<UpdateCheckResult | null> => {
      const manual = opts?.manual ?? true;
      if (manual) {
        manualCheckedRef.current = true;
        manualCheckInFlightRef.current = true;
      }
      setUpdateChecking(true);
      try {
        const res = await checkAppUpdate();
        if (manual || res.hasUpdate) {
          setUpdateInfo(res);
        }
        if (manual) {
          setHasManualCheckResult(true);
          if (res.current) setAppVersion(res.current);
        }
        if (res.status === 'ok' || res.status === 'up_to_date') {
          const now = Date.now();
          lastCheckedAtRef.current = now;
          setLastCheckedAt(now);
          writeAutoUpdateState({
            lastCheckedAt: now,
            result: res.hasUpdate && res.latest ? res : null,
          });
        }
        return res;
      } catch (e) {
        const message = String(e).replace(/^Error:\s*/, '') || '检查更新失败';
        const fallback: UpdateCheckResult = {
          current: appVersion,
          latest: null,
          hasUpdate: false,
          downloadUrl: DOWNLOAD_URL,
          sha256: null,
          notes: null,
          status: 'error',
          message,
        };
        if (manual) {
          setUpdateInfo(fallback);
          setHasManualCheckResult(true);
        }
        return fallback;
      } finally {
        if (manual) {
          manualCheckInFlightRef.current = false;
        }
        setUpdateChecking(false);
      }
    },
    [appVersion],
  );

  const dismissUpdateBanner = useCallback(() => {
    const latest = updateInfo?.latest?.trim();
    if (!latest) return;
    setDismissedVersion(latest);
    writeDismissedVersion(latest);
  }, [updateInfo?.latest]);

  const openWebsite = useCallback(async () => {
    const target = sanitizeHttpsUrl(productLinks.websiteUrl) ?? WEBSITE_URL;
    try {
      await openExternalUrl(target);
    } catch (e) {
      onStatusMessage?.(String(e).replace(/^Error:\s*/, '') || '无法打开官网链接');
    }
  }, [productLinks.websiteUrl, onStatusMessage]);

  const openDownloadPage = useCallback(
    async (explicitUrl?: string | null) => {
      const target = sanitizeHttpsUrl(explicitUrl) ?? resolveUpdateDownloadUrl(updateInfo, productLinks);
      try {
        await openExternalUrl(target);
      } catch (e) {
        onStatusMessage?.(String(e).replace(/^Error:\s*/, '') || '无法打开下载页面');
      }
    },
    [updateInfo, productLinks, onStatusMessage],
  );

  const downloadUpdateBundle = useCallback(
    async ({ silent }: { silent: boolean }) => {
      if (updateDownloadingRef.current) return;
      updateDownloadingRef.current = true;
      setUpdateDownloading(true);
      setUpdateDownloaded(null);
      setUpdateDownloadProgress({ downloaded: 0, total: 0 });
      let unlisten: (() => void) | undefined;
      try {
        unlisten = await listenUpdateProgress(setUpdateDownloadProgress);
        const staged = await downloadAppUpdateBundle();
        const readyVer = staged.version?.trim() || updateInfo?.latest?.trim() || null;
        setUpdateReadyVersion(readyVer);
        setUpdateInstalledOnDisk(staged.installedOnDisk);
        if (!silent) {
          onStatusMessage?.(
            staged.installedOnDisk
              ? '新版本已下载就绪，可点击「重启更新」或下次启动时生效'
              : '新版本已下载就绪，点击「重启更新」即可完成升级',
          );
        }
      } catch (e) {
        if (!silent) {
          const message = String(e).replace(/^Error:\s*/, '') || '更新下载失败';
          onStatusMessage?.(`${message}，可使用「手动下载」前往官网获取安装包`);
        }
      } finally {
        unlisten?.();
        updateDownloadingRef.current = false;
        setUpdateDownloading(false);
        setUpdateDownloadProgress(null);
      }
    },
    [onStatusMessage, updateInfo?.latest],
  );

  // Silent background auto-download once per detected version when enabled in Tauri.
  useEffect(() => {
    const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
    if (!isTauri || !autoDownloadUpdate) return;
    const latest = updateInfo?.hasUpdate ? updateInfo.latest?.trim() : null;
    if (!latest) return;
    if (
      updateReadyVersion === latest ||
      autoDownloadedVersionRef.current === latest ||
      updateDownloadingRef.current
    ) {
      return;
    }
    autoDownloadedVersionRef.current = latest;
    void downloadUpdateBundle({ silent: true });
  }, [autoDownloadUpdate, downloadUpdateBundle, updateInfo?.hasUpdate, updateInfo?.latest, updateReadyVersion]);

  /**
   * Two-step update:
   * - If not yet downloaded: download & verify the signed bundle without auto-restarting.
   * - If already staged: apply & restart when the user clicks "重启更新".
   */
  const oneClickUpdate = useCallback(async () => {
    if (updateDownloadingRef.current) return;
    const latest = updateInfo?.latest?.trim();
    const isReady = Boolean(updateReadyVersion && (!latest || updateReadyVersion === latest));
    if (isReady) {
      try {
        onStatusMessage?.('正在重启应用以完成更新…');
        await installStagedAppUpdate();
      } catch (e) {
        const message = String(e).replace(/^Error:\s*/, '') || '重启更新失败';
        onStatusMessage?.(`${message}，可使用「手动下载」前往官网获取安装包`);
      }
      return;
    }
    await downloadUpdateBundle({ silent: false });
  }, [downloadUpdateBundle, onStatusMessage, updateInfo?.latest, updateReadyVersion]);

  const hasUpdate = Boolean(updateInfo?.hasUpdate && updateInfo.latest);
  const showUpdateBanner = hasUpdate && updateInfo?.latest !== dismissedVersion;

  return {
    appVersion,
    productLinks,
    updateInfo,
    updateChecking,
    updateDownloading,
    updateDownloadProgress,
    updateDownloaded,
    updateReadyVersion,
    updateInstalledOnDisk,
    hasManualCheckResult,
    lastCheckedAt,
    hasUpdate,
    showUpdateBanner,
    checkForUpdates,
    dismissUpdateBanner,
    openWebsite,
    openDownloadPage,
    oneClickUpdate,
  };
}
