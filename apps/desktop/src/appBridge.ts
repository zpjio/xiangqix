import { invoke } from "@tauri-apps/api/core";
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
  notes: string | null;
  status: "ok" | "up_to_date" | "unconfigured" | "error" | string;
  message: string;
};

const FALLBACK_VERSION = "1.0.0";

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
    if (!UPDATE_MANIFEST_URL.trim()) {
      return {
        current: FALLBACK_VERSION,
        latest: null,
        hasUpdate: false,
        downloadUrl: null,
        notes: null,
        status: "unconfigured",
        message: "更新检查暂未配置（版本清单地址后期补充）",
      };
    }
    return {
      current: FALLBACK_VERSION,
      latest: null,
      hasUpdate: false,
      downloadUrl: null,
      notes: null,
      status: "error",
      message: "浏览器预览无法检查更新，请在桌面壳中使用",
    };
  }
  return invoke<UpdateCheckResult>("app_check_update");
}
