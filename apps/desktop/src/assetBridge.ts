import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type AssetCatalogItemDto = {
  id: string;
  name: string;
  description: string;
  kind: "tablebase" | "book" | "nnue" | string;
  channel: "builtin" | "base" | "pro" | "dlc" | string;
  version: string;
  format: string;
  license: string;
  size: number;
  keyId: number | null;
  installed: boolean;
  active: boolean;
  bundled: boolean;
  encrypted: boolean;
  requiresAuth: boolean;
  localPath: string | null;
  shardCount: number | null;
};

export type AssetCatalogListDto = {
  items: AssetCatalogItemDto[];
  activeNnueId: string | null;
  activeBookId: string | null;
  activeTablebaseId: string | null;
  prodSeedBuiltIn: boolean;
  remoteNotice: string | null;
};

export type AssetInstallProgress = {
  assetId: string;
  phase: string;
  message: string;
  loaded: number;
  total: number;
};

function inTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

let cachedAssetCatalog: AssetCatalogListDto | null = null;

export function getCachedAssetCatalog(): AssetCatalogListDto | null {
  return cachedAssetCatalog;
}

export async function listAssetCatalog(refreshRemote = false): Promise<AssetCatalogListDto> {
  if (!inTauri()) {
    return {
      items: [],
      activeNnueId: null,
      activeBookId: null,
      activeTablebaseId: null,
      prodSeedBuiltIn: false,
      remoteNotice: "仅桌面应用支持本地引擎资产包管理。",
    };
  }
  const list = await invoke<AssetCatalogListDto>("asset_catalog_list", { refreshRemote });
  cachedAssetCatalog = list;
  return list;
}

export async function installAssetPack(assetId: string): Promise<AssetCatalogItemDto> {
  if (!inTauri()) {
    throw new Error("仅桌面应用支持下载与安装官方资产包。");
  }
  return invoke<AssetCatalogItemDto>("asset_catalog_install", { assetId });
}

export async function activateAssetPack(assetId: string, kind: string): Promise<void> {
  if (!inTauri()) return;
  await invoke<void>("asset_catalog_activate", { assetId, kind });
}

export async function uninstallAssetPack(assetId: string): Promise<void> {
  if (!inTauri()) return;
  await invoke<void>("asset_catalog_uninstall", { assetId });
}

export async function onAssetInstallProgress(
  cb: (progress: AssetInstallProgress) => void,
): Promise<UnlistenFn> {
  if (!inTauri()) return () => {};
  return listen<AssetInstallProgress>("asset://install-progress", (event) => {
    cb(event.payload);
  });
}
