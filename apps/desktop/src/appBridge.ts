import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  DOWNLOAD_URL,
  SUPPORT_URL,
  UPDATE_MANIFEST_URL,
  WEBSITE_URL,
} from "./productLinks";

function inTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export type ProductLinks = {
  websiteUrl: string;
  supportUrl: string;
  downloadUrl: string;
  updateManifestUrl: string;
};

export type UpdateCheckResult = {
  current: string;
  latest: string | null;
  hasUpdate: boolean;
  downloadUrl: string | null;
  /** SHA-256 of the platform installer from version.json (hex). */
  sha256: string | null;
  notes: string | null;
  status: "ok" | "up_to_date" | "unconfigured" | "error" | string;
  message: string;
};

const FALLBACK_VERSION = "1.0.0";

export function sanitizeHttpsUrl(url?: string | null): string | null {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  if (!trimmed.startsWith("https://")) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" ? trimmed : null;
  } catch {
    return null;
  }
}

export function parseSemver(v: string): [number, number, number] | null {
  const core = v.trim().replace(/^[vV]/, "").split(/[-+]/)[0] ?? "";
  if (!core) return null;
  const parts = core.split(".");
  const parsePart = (s: string | undefined): number | null => {
    if (s === undefined) return 0;
    if (!/^\d+$/.test(s)) return null;
    const n = Number(s);
    return Number.isSafeInteger(n) ? n : null;
  };
  const major = parts[0] !== undefined && /^\d+$/.test(parts[0]) ? Number(parts[0]) : null;
  const minor = parsePart(parts[1]);
  const patch = parsePart(parts[2]);
  if (major === null || !Number.isSafeInteger(major) || minor === null || patch === null) {
    return null;
  }
  return [major, minor, patch];
}

export function isNewerVersion(latest: string, current: string): boolean {
  const l = parseSemver(latest);
  const c = parseSemver(current);
  if (l && c) {
    if (l[0] !== c[0]) return l[0] > c[0];
    if (l[1] !== c[1]) return l[1] > c[1];
    return l[2] > c[2];
  }
  const lt = latest.trim();
  const ct = current.trim();
  return lt.length > 0 && lt !== ct;
}

export function resolveUpdateDownloadUrl(
  updateInfo: UpdateCheckResult | null,
  links?: ProductLinks,
): string {
  return (
    sanitizeHttpsUrl(updateInfo?.downloadUrl) ??
    sanitizeHttpsUrl(links?.downloadUrl) ??
    sanitizeHttpsUrl(links?.websiteUrl) ??
    sanitizeHttpsUrl(DOWNLOAD_URL) ??
    WEBSITE_URL
  );
}

function detectBrowserPlatform(): "macos" | "windows" | "linux" | null {
  if (typeof navigator === "undefined") return null;
  const ua = `${navigator.platform ?? ""} ${navigator.userAgent ?? ""}`.toLowerCase();
  if (ua.includes("mac")) return "macos";
  if (ua.includes("win")) return "windows";
  if (ua.includes("linux") || ua.includes("x11")) return "linux";
  return null;
}

export function parseUpdateManifest(
  current: string,
  raw: unknown,
  platform: "macos" | "windows" | "linux" | null = detectBrowserPlatform(),
): UpdateCheckResult {
  const fallbackDownload = sanitizeHttpsUrl(DOWNLOAD_URL);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      current,
      latest: null,
      hasUpdate: false,
      downloadUrl: fallbackDownload,
      sha256: null,
      notes: null,
      status: "error",
      message: "版本清单格式无效",
    };
  }

  const obj = raw as Record<string, unknown>;
  const latest = typeof obj.version === "string" ? obj.version.trim() : "";
  if (!latest) {
    return {
      current,
      latest: null,
      hasUpdate: false,
      downloadUrl: fallbackDownload,
      sha256: null,
      notes: null,
      status: "error",
      message: "版本清单缺少有效版本号",
    };
  }

  const notes =
    typeof obj.notes === "string" && obj.notes.trim()
      ? obj.notes.trim().slice(0, 300) +
        (obj.notes.trim().length > 300 ? "…" : "")
      : null;

  let platformDownload: string | null = null;
  if (platform && obj.platforms && typeof obj.platforms === "object" && !Array.isArray(obj.platforms)) {
    const platObj = obj.platforms as Record<string, unknown>;
    const rawPlat = platObj[platform];
    if (typeof rawPlat === "string") {
      platformDownload = sanitizeHttpsUrl(rawPlat);
    }
  }

  // 内网代理下载优先（与 Rust evaluate_manifest 保持一致）：
  // internalDownloadBase + objectKeys 拼出代理 URL，避免 OSS 公网流出费用。
  let proxyDownload: string | null = null;
  const internalBase =
    typeof obj.internalDownloadBase === "string"
      ? obj.internalDownloadBase.trim().replace(/\/+$/, "")
      : "";
  if (internalBase.startsWith("https://") && platform && obj.objectKeys && typeof obj.objectKeys === "object" && !Array.isArray(obj.objectKeys)) {
    const keyObj = obj.objectKeys as Record<string, unknown>;
    const rawKey = keyObj[platform];
    if (typeof rawKey === "string" && rawKey.trim()) {
      proxyDownload = sanitizeHttpsUrl(`${internalBase}/${rawKey.trim().replace(/^\/+/, "")}`);
    }
  }

  const directDownload =
    typeof obj.downloadUrl === "string" ? sanitizeHttpsUrl(obj.downloadUrl) : null;
  const downloadUrl = proxyDownload ?? platformDownload ?? directDownload ?? fallbackDownload;

  let sha256: string | null = null;
  if (platform && obj.sha256 && typeof obj.sha256 === "object" && !Array.isArray(obj.sha256)) {
    const rawHash = (obj.sha256 as Record<string, unknown>)[platform];
    if (typeof rawHash === "string" && /^[0-9a-fA-F]{64}$/.test(rawHash.trim())) {
      sha256 = rawHash.trim().toLowerCase();
    }
  }

  const hasUpdate = isNewerVersion(latest, current);
  if (!hasUpdate) {
    return {
      current,
      latest,
      hasUpdate: false,
      downloadUrl,
      sha256,
      notes,
      status: "up_to_date",
      message: "已是最新版本",
    };
  }

  const displayVer = /^[vV]/.test(latest) ? latest : `v${latest}`;
  return {
    current,
    latest,
    hasUpdate: true,
    downloadUrl,
    sha256,
    notes,
    status: "ok",
    message: downloadUrl
      ? `发现新版本 ${displayVer}`
      : `发现新版本 ${displayVer}（下载地址暂未开放）`,
  };
}

export const DAILY_UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export type CachedAutoUpdateState = {
  lastCheckedAt: number;
  result: UpdateCheckResult | null;
};

export function shouldRunDailyUpdateCheck(
  lastCheckedAtMs: number | null,
  nowMs = Date.now(),
  intervalMs = DAILY_UPDATE_CHECK_INTERVAL_MS,
): boolean {
  if (lastCheckedAtMs === null || !Number.isFinite(lastCheckedAtMs) || lastCheckedAtMs <= 0) {
    return true;
  }
  if (nowMs < lastCheckedAtMs) {
    return true;
  }
  return nowMs - lastCheckedAtMs >= intervalMs;
}

export function getValidCachedUpdate(
  cached: CachedAutoUpdateState | null,
  currentVersion: string,
): UpdateCheckResult | null {
  const res = cached?.result;
  if (!res || !res.hasUpdate || !res.latest) return null;
  if (!isNewerVersion(res.latest, currentVersion)) return null;
  return {
    ...res,
    current: currentVersion,
    downloadUrl: sanitizeHttpsUrl(res.downloadUrl) ?? sanitizeHttpsUrl(DOWNLOAD_URL),
    sha256: typeof res.sha256 === "string" && res.sha256.length === 64 ? res.sha256 : null,
  };
}

export async function getAppVersion(): Promise<string> {
  if (!inTauri()) return FALLBACK_VERSION;
  try {
    return await invoke<string>("app_get_version");
  } catch {
    try {
      const { getVersion } = await import("@tauri-apps/api/app");
      return await getVersion();
    } catch {
      return FALLBACK_VERSION;
    }
  }
}

export async function getProductLinks(): Promise<ProductLinks> {
  if (!inTauri()) {
    return {
      websiteUrl: WEBSITE_URL,
      supportUrl: SUPPORT_URL,
      downloadUrl: DOWNLOAD_URL,
      updateManifestUrl: UPDATE_MANIFEST_URL,
    };
  }
  try {
    return await invoke<ProductLinks>("app_product_links");
  } catch {
    return {
      websiteUrl: WEBSITE_URL,
      supportUrl: SUPPORT_URL,
      downloadUrl: DOWNLOAD_URL,
      updateManifestUrl: UPDATE_MANIFEST_URL,
    };
  }
}

export async function openExternalUrl(url: string): Promise<void> {
  const trimmed = url.trim();
  if (!trimmed) {
    throw new Error("地址暂未开放");
  }
  if (!(trimmed.startsWith("https://") || trimmed.startsWith("mailto:"))) {
    throw new Error("不支持的链接协议");
  }
  if (!inTauri()) {
    window.open(trimmed, "_blank", "noopener,noreferrer");
    return;
  }
  await invoke("app_open_url", { url: trimmed });
}

export async function checkAppUpdate(): Promise<UpdateCheckResult> {
  if (!inTauri()) {
    const manifestUrl = sanitizeHttpsUrl(UPDATE_MANIFEST_URL);
    if (!manifestUrl) {
      return {
        current: FALLBACK_VERSION,
        latest: null,
        hasUpdate: false,
        downloadUrl: null,
        sha256: null,
        notes: null,
        status: "unconfigured",
        message: "更新检查暂未配置（版本清单地址后期补充）",
      };
    }
    const controller = new AbortController();
    const timer = globalThis.setTimeout(() => controller.abort(), 8000);
    try {
      const resp = await fetch(manifestUrl, { signal: controller.signal });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const json: unknown = await resp.json();
      return parseUpdateManifest(FALLBACK_VERSION, json);
    } catch {
      return {
        current: FALLBACK_VERSION,
        latest: null,
        hasUpdate: false,
        downloadUrl: DOWNLOAD_URL,
        sha256: null,
        notes: null,
        status: "error",
        message: "无法连接更新服务，可前往官网查看最新版本",
      };
    } finally {
      globalThis.clearTimeout(timer);
    }
  }
  return invoke<UpdateCheckResult>("app_check_update");
}

export type UpdateDownloadResult = {
  version: string;
  fileName: string;
  path: string;
};

export type UpdateDownloadProgress = {
  downloaded: number;
  total: number;
};

const UPDATE_PROGRESS_EVENT = "xq-update-download-progress";

/** Subscribe to download progress emitted by the Rust downloader. */
export async function listenUpdateProgress(
  onProgress: (progress: UpdateDownloadProgress) => void,
): Promise<UnlistenFn> {
  if (!inTauri()) return () => {};
  return listen<UpdateDownloadProgress>(UPDATE_PROGRESS_EVENT, (event) => {
    onProgress(event.payload);
  });
}

/**
 * Download the installer declared by the official version.json and verify its
 * SHA-256 on the Rust side. Never accepts a URL supplied by the renderer.
 */
export type StagedUpdateResult = {
  version: string;
  installedOnDisk: boolean;
};

export async function downloadAppUpdate(): Promise<UpdateDownloadResult> {
  if (!inTauri()) throw new Error("应用内更新仅支持桌面客户端");
  return invoke<UpdateDownloadResult>("app_download_update");
}

/** Open the verified installer from the app cache. */
export async function installAppUpdate(result: UpdateDownloadResult): Promise<void> {
  if (!inTauri()) throw new Error("应用内更新仅支持桌面客户端");
  await invoke("app_install_update", { path: result.path });
}

/**
 * Download and verify the signed update bundle without restarting the app.
 */
export async function downloadAppUpdateBundle(): Promise<StagedUpdateResult> {
  if (!inTauri()) throw new Error("应用内更新仅支持桌面客户端");
  return invoke<StagedUpdateResult>("app_download_update_bundle");
}

/**
 * Apply the staged update bundle and restart the desktop application.
 */
export async function installStagedAppUpdate(): Promise<void> {
  if (!inTauri()) throw new Error("应用内更新仅支持桌面客户端");
  await invoke("app_install_staged_update");
}

/**
 * Download the signed update bundle, verify its signature, install in-place,
 * and restart the desktop application.
 */
export async function downloadAndInstallAppUpdate(): Promise<void> {
  if (!inTauri()) throw new Error("应用内更新仅支持桌面客户端");
  await invoke("app_download_and_install_update");
}

export type AppMenuAction =
  | "menu:check-updates"
  | "menu:settings"
  | "menu:new-game"
  | "menu:import-game"
  | "menu:export-game"
  | "menu:flip-board"
  | "menu:toggle-analysis"
  | "menu:toggle-theme"
  | "menu:open-website"
  | "menu:open-engine-guide";

const APP_MENU_ACTION_EVENT = "app://menu-action";

/** Subscribe to native application menu actions (macOS top menu bar). */
export async function listenAppMenuAction(
  onAction: (action: AppMenuAction) => void,
): Promise<UnlistenFn> {
  if (!inTauri()) return () => {};
  return listen<AppMenuAction>(APP_MENU_ACTION_EVENT, (event) => {
    onAction(event.payload);
  });
}
