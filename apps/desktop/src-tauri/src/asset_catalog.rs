//! Unified Ed25519-signed commercial asset catalog for on-demand `.xqpack`
//! engine packages (Tablebase DLC, Cloud Opening Books `base`/`pro`, Pro NNUE).

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::asset_keys::{has_prod_seed, is_tier1_key_id, resolve_pack_key, AssetKeyVault};
use crate::cloud_sync::{cloud_authorized_post, cloud_optional_get};
use crate::download::{atomic_write_bytes, download_file_with_progress, fetch_text, verify_sha256};
use crate::engine_cmd::{
    apply_book_asset_to_host, apply_eval_asset_to_host, apply_tablebase_asset_to_host, EngineState,
};
use crate::engine_net::{
    is_xqpack_path, manifest as builtin_manifest, resolve_builtin_book_file,
    resolve_builtin_eval_file, resolve_builtin_tablebase_dir, resolve_builtin_tablebase_pack,
};
use crate::model_install::XIANGQIX_MODEL_PUBKEY_HEX;

pub const DEFAULT_ASSET_MANIFEST_PRIMARY: &str =
    "https://api.xiangqix.com/v1/download/assets/manifest.json";
pub const CLOUD_BOOK_MANIFEST_PATH: &str = "/v1/catalog/books/manifest";
pub const BUILTIN_ASSET_SENTINEL: &str = "__builtin__";
pub const OFFICIAL_TABLEBASE_ASSET_ID: &str = "xiangqix-tb-v7";
const LEGACY_OFFICIAL_TABLEBASE_ASSET_ID: &str = "xiangqix-tb-v7-dlc";

fn is_official_tablebase_id(id: &str) -> bool {
    id == OFFICIAL_TABLEBASE_ASSET_ID || id == LEGACY_OFFICIAL_TABLEBASE_ASSET_ID
}

fn is_same_sha256(a: &str, b: &str) -> bool {
    let a = a.trim();
    let b = b.trim();
    a.len() == 64 && a.eq_ignore_ascii_case(b)
}

fn has_env_tablebase_override() -> bool {
    std::env::var("XIANGQIX_TB_PATH")
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .is_some_and(|v| {
            let p = Path::new(&v);
            p.is_file() || p.is_dir()
        })
}

fn normalize_legacy_official_tb_lock(lock: &mut AssetLockFile) {
    let has_canonical = lock
        .installed
        .iter()
        .any(|r| r.id == OFFICIAL_TABLEBASE_ASSET_ID);
    if has_canonical {
        lock.installed
            .retain(|r| r.id != LEGACY_OFFICIAL_TABLEBASE_ASSET_ID);
    } else if let Some(rec) = lock
        .installed
        .iter_mut()
        .find(|r| r.id == LEGACY_OFFICIAL_TABLEBASE_ASSET_ID)
    {
        rec.id = OFFICIAL_TABLEBASE_ASSET_ID.to_string();
    }
    if lock.active_tablebase_id.as_deref() == Some(LEGACY_OFFICIAL_TABLEBASE_ASSET_ID) {
        lock.active_tablebase_id = Some(OFFICIAL_TABLEBASE_ASSET_ID.to_string());
    }
}

const MAX_ZIP_FILES: usize = 256;
const MAX_ZIP_UNCOMPRESSED_BYTES: u64 = 512 * 1024 * 1024;
const REMOTE_CATALOG_CACHE_TTL: Duration = Duration::from_secs(30 * 60);
const AUTO_CHECK_INTERVAL_SECS: u64 = 24 * 60 * 60;

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn is_within_auto_check_cooldown(last_check: Option<u64>) -> bool {
    last_check.is_some_and(|ts| now_unix_secs().saturating_sub(ts) < AUTO_CHECK_INTERVAL_SECS)
}

struct CachedRemoteCatalog {
    entries: Vec<AssetCatalogEntry>,
    notice: Option<String>,
    fetched_at: Instant,
    has_bundled_tb: bool,
}

static REMOTE_CATALOG_CACHE: OnceLock<Mutex<Option<CachedRemoteCatalog>>> = OnceLock::new();

fn remote_catalog_cache() -> &'static Mutex<Option<CachedRemoteCatalog>> {
    REMOTE_CATALOG_CACHE.get_or_init(|| Mutex::new(None))
}

fn fetch_signed_catalog_cached(
    app: &AppHandle,
    has_bundled_tb: bool,
    force_refresh: bool,
) -> (Vec<AssetCatalogEntry>, Option<String>) {
    if !force_refresh {
        let guard = remote_catalog_cache()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(cached) = guard.as_ref() {
            if cached.has_bundled_tb == has_bundled_tb
                && cached.fetched_at.elapsed() < REMOTE_CATALOG_CACHE_TTL
            {
                return (cached.entries.clone(), cached.notice.clone());
            }
        }
    }

    let (entries, notice) = fetch_signed_catalog(app, has_bundled_tb);
    let mut guard = remote_catalog_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    *guard = Some(CachedRemoteCatalog {
        entries: entries.clone(),
        notice: notice.clone(),
        fetched_at: Instant::now(),
        has_bundled_tb,
    });
    (entries, notice)
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AssetCatalogEntry {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// `"tablebase"` | `"book"` | `"nnue"`
    pub kind: String,
    /// `"builtin"` | `"base"` | `"pro"` | `"dlc"`
    pub channel: String,
    pub version: String,
    /// `"xqpack"` | `"zip"` | `"xqtb_tar_zst"` | `"xqbook"` | `"xqnn"`
    pub format: String,
    pub license: String,
    pub size: u64,
    pub sha256: String,
    #[serde(default)]
    pub key_id: Option<u32>,
    #[serde(default)]
    pub urls: Vec<String>,
    /// Optional authenticated server endpoint (e.g. `"/v1/catalog/books/<id>/download"`).
    #[serde(default)]
    pub download_endpoint: Option<String>,
    #[serde(default)]
    pub min_app: String,
    #[serde(default)]
    pub shard_count: Option<usize>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignedAssetManifest {
    pub schema: u32,
    pub brand: String,
    pub asset_license: String,
    pub assets: Vec<AssetCatalogEntry>,
    pub signature_hex: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetLockFile {
    pub brand: String,
    #[serde(default)]
    pub active_nnue_id: Option<String>,
    pub active_book_id: Option<String>,
    pub active_tablebase_id: Option<String>,
    #[serde(default)]
    pub tablebase_auto_disabled: bool,
    #[serde(default)]
    pub last_auto_check_at: Option<u64>,
    pub installed: Vec<InstalledAssetRecord>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledAssetRecord {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub channel: String,
    pub version: String,
    pub format: String,
    pub sha256: String,
    pub size: u64,
    pub path: String,
    pub key_id: Option<u32>,
    pub shard_count: Option<usize>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetCatalogItemDto {
    pub id: String,
    pub name: String,
    pub description: String,
    pub kind: String,
    pub channel: String,
    pub version: String,
    pub format: String,
    pub license: String,
    pub size: u64,
    pub key_id: Option<u32>,
    pub installed: bool,
    pub active: bool,
    pub bundled: bool,
    pub encrypted: bool,
    pub requires_auth: bool,
    pub local_path: Option<String>,
    pub shard_count: Option<usize>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetCatalogListDto {
    pub items: Vec<AssetCatalogItemDto>,
    pub active_nnue_id: Option<String>,
    pub active_book_id: Option<String>,
    pub active_tablebase_id: Option<String>,
    pub prod_seed_built_in: bool,
    pub remote_notice: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetInstallProgress {
    pub asset_id: String,
    pub phase: String,
    pub message: String,
    pub loaded: u64,
    pub total: u64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CloudAssetDownloadResponse {
    url: String,
    #[serde(default)]
    key_id: Option<u32>,
    #[serde(default)]
    key_hex: Option<String>,
}

fn emit_progress(app: &AppHandle, asset_id: &str, phase: &str, msg: &str, loaded: u64, total: u64) {
    let _ = app.emit(
        "asset://install-progress",
        AssetInstallProgress {
            asset_id: asset_id.to_string(),
            phase: phase.to_string(),
            message: msg.to_string(),
            loaded,
            total,
        },
    );
}

fn decode_hex(raw: &str) -> Result<Vec<u8>, String> {
    let s = raw.trim();
    if s.len() % 2 != 0 {
        return Err("十六进制字符串长度必须为偶数".into());
    }
    let mut out = Vec::with_capacity(s.len() / 2);
    for i in (0..s.len()).step_by(2) {
        let byte = u8::from_str_radix(&s[i..i + 2], 16)
            .map_err(|_| format!("十六进制字符非法（offset {i}）"))?;
        out.push(byte);
    }
    Ok(out)
}

fn default_pubkey_bytes() -> Result<[u8; 32], String> {
    let bytes = decode_hex(XIANGQIX_MODEL_PUBKEY_HEX)?;
    bytes
        .try_into()
        .map_err(|_| "embedded Ed25519 public key length invalid".to_string())
}

pub fn assets_root(app: &AppHandle) -> Result<PathBuf, String> {
    let data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法解析应用数据目录：{e}"))?;
    Ok(data.join("assets"))
}

fn lock_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(assets_root(app)?.join("manifest.lock.json"))
}

fn validate_asset_id(id: &str) -> Result<&str, String> {
    let trimmed = id.trim();
    if trimmed.is_empty()
        || trimmed.contains("..")
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(format!("非法的资产标识：{id}"));
    }
    Ok(trimmed)
}

fn safe_single_filename(name: &str) -> bool {
    !name.is_empty()
        && !name.contains("..")
        && !name.contains('/')
        && !name.contains('\\')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-')
}

pub(crate) fn validate_download_endpoint(ep: &str) -> Result<&str, String> {
    let trimmed = ep.trim();
    if !trimmed.starts_with("/v1/catalog/")
        || trimmed.contains("..")
        || trimmed.contains("://")
        || trimmed.contains('@')
        || trimmed.contains('\\')
        || trimmed.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(format!("非法的云端下载端点：{ep}"));
    }
    Ok(trimmed)
}

fn parse_semver3(raw: &str) -> Option<(u64, u64, u64)> {
    let s = raw.trim().trim_start_matches(['v', 'V']);
    if s.is_empty() {
        return None;
    }
    let core = s.split(['-', '+']).next().unwrap_or(s);
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

pub(crate) fn is_app_version_compatible(current: &str, min_app: &str) -> bool {
    let trimmed = min_app.trim();
    if trimmed.is_empty() {
        return true;
    }
    match (parse_semver3(current), parse_semver3(trimmed)) {
        (Some(cur), Some(req)) => cur >= req,
        _ => false,
    }
}

fn is_path_within_root(target: &Path, root: &Path) -> bool {
    let Ok(canon_root) = fs::canonicalize(root) else {
        return false;
    };
    let Ok(canon_target) = fs::canonicalize(target) else {
        return false;
    };
    canon_target.starts_with(&canon_root) && canon_target != canon_root
}

fn replace_file_from_part(part: &Path, dest: &Path) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    if dest.exists() {
        fs::remove_file(dest).map_err(|e| format!("移除旧资产文件失败：{e}"))?;
    }
    if fs::rename(part, dest).is_ok() {
        return Ok(());
    }
    fs::copy(part, dest).map_err(|e| format!("写入资产文件失败：{e}"))?;
    let _ = fs::remove_file(part);
    Ok(())
}

pub fn load_lock(app: &AppHandle) -> Result<AssetLockFile, String> {
    let path = lock_path(app)?;
    if !path.exists() {
        return Ok(AssetLockFile {
            brand: "xiangqix.com".to_string(),
            active_nnue_id: None,
            active_book_id: None,
            active_tablebase_id: None,
            tablebase_auto_disabled: false,
            last_auto_check_at: None,
            installed: Vec::new(),
        });
    }
    let text = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let mut lock: AssetLockFile = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    lock.installed.retain(|rec| {
        let p = Path::new(&rec.path);
        p.is_file() || p.is_dir()
    });
    normalize_legacy_official_tb_lock(&mut lock);
    if let Some(active) = &lock.active_nnue_id {
        if !lock.installed.iter().any(|r| &r.id == active) {
            lock.active_nnue_id = None;
        }
    }
    if let Some(active) = &lock.active_book_id {
        if !lock.installed.iter().any(|r| &r.id == active) {
            lock.active_book_id = None;
        }
    }
    if let Some(active) = &lock.active_tablebase_id {
        if !lock.installed.iter().any(|r| &r.id == active) {
            lock.active_tablebase_id = None;
        }
    }
    Ok(lock)
}

fn save_lock(app: &AppHandle, lock: &AssetLockFile) -> Result<(), String> {
    let path = lock_path(app)?;
    let json = serde_json::to_string_pretty(lock).map_err(|e| e.to_string())?;
    atomic_write_bytes(&path, json.as_bytes())
}

pub fn canonical_manifest_payload(manifest: &SignedAssetManifest) -> Result<Vec<u8>, String> {
    let assets_json = serde_json::to_string(&manifest.assets).map_err(|e| e.to_string())?;
    Ok(format!(
        "xq-asset-manifest-v1:{}:{}:{}:{}",
        manifest.schema, manifest.brand, manifest.asset_license, assets_json
    )
    .into_bytes())
}

pub fn verify_manifest_signature(
    manifest: &SignedAssetManifest,
    pubkey_bytes: &[u8; 32],
) -> Result<(), String> {
    if manifest.brand != "xiangqix.com" {
        return Err("资产清单品牌标记无效（非 xiangqix.com 官方来源）".into());
    }
    if manifest.asset_license != "XiangqiX-Asset-1.0" {
        return Err("资产清单许可字段无效".into());
    }
    let sig_bytes = decode_hex(&manifest.signature_hex)?;
    if sig_bytes.len() != 64 {
        return Err("资产清单 Ed25519 签名长度错误".into());
    }
    let mut sig_arr = [0u8; 64];
    sig_arr.copy_from_slice(&sig_bytes);
    let sig = Signature::from_bytes(&sig_arr);
    let vk =
        VerifyingKey::from_bytes(pubkey_bytes).map_err(|e| format!("无效 Ed25519 公钥：{e}"))?;
    let payload = canonical_manifest_payload(manifest)?;
    vk.verify(&payload, &sig)
        .map_err(|_| "资产清单 Ed25519 签名校验未通过，已拒绝加载以防篡改".to_string())
}

fn official_tablebase_entry_from_manifest() -> Option<AssetCatalogEntry> {
    let m = builtin_manifest().ok()?;
    if let (Some(url), Some(bytes), Some(sha)) = (
        m.tablebase_pack_url
            .as_deref()
            .and_then(crate::oss_proxy::rewrite_to_proxy),
        m.tablebase_pack_bytes,
        m.tablebase_pack_sha256.filter(|s| !s.trim().is_empty()),
    ) {
        return Some(AssetCatalogEntry {
            id: OFFICIAL_TABLEBASE_ASSET_ID.to_string(),
            name: "官方残局库 v7（25 分片完整包）".to_string(),
            description: "3–4 子精确胜负与杀法，首次启动自动校验下载并跨版本复用。".to_string(),
            kind: "tablebase".to_string(),
            channel: "base".to_string(),
            version: "7.0.0".to_string(),
            format: "xqpack".to_string(),
            license: "XiangqiX-Asset-1.0".to_string(),
            size: bytes,
            sha256: sha,
            key_id: Some(1),
            urls: vec![url],
            download_endpoint: None,
            min_app: "1.0.0".to_string(),
            shard_count: m.tablebase_unique_shards,
        });
    }
    if let (Some(url), Some(bytes), Some(sha)) = (
        m.tablebase_url
            .as_deref()
            .and_then(crate::oss_proxy::rewrite_to_proxy),
        m.tablebase_bytes,
        m.tablebase_sha256.filter(|s| !s.trim().is_empty()),
    ) {
        return Some(AssetCatalogEntry {
            id: OFFICIAL_TABLEBASE_ASSET_ID.to_string(),
            name: "官方残局库 v7（25 分片完整包）".to_string(),
            description: "3–4 子精确胜负与杀法，首次启动自动校验下载并跨版本复用。".to_string(),
            kind: "tablebase".to_string(),
            channel: "dlc".to_string(),
            version: "7.0.0".to_string(),
            format: "xqtb_tar_zst".to_string(),
            license: "XiangqiX-Asset-1.0".to_string(),
            size: bytes,
            sha256: sha,
            key_id: None,
            urls: vec![url],
            download_endpoint: None,
            min_app: "1.0.0".to_string(),
            shard_count: m.tablebase_unique_shards,
        });
    }
    None
}

fn fallback_catalog_entries(has_bundled_tb: bool) -> Vec<AssetCatalogEntry> {
    let mut out = Vec::new();
    if has_bundled_tb {
        return out;
    }
    if let Some(entry) = official_tablebase_entry_from_manifest() {
        out.push(entry);
    }
    out
}

fn fetch_signed_catalog(
    app: &AppHandle,
    has_bundled_tb: bool,
) -> (Vec<AssetCatalogEntry>, Option<String>) {
    let Ok(pubkey) = default_pubkey_bytes() else {
        return (
            fallback_catalog_entries(has_bundled_tb),
            Some("内置公钥配置异常，已使用本地目录。".to_string()),
        );
    };

    let mut collected: Vec<AssetCatalogEntry> = Vec::new();
    let mut seen_ids = std::collections::HashSet::new();
    let mut notices: Vec<String> = Vec::new();

    let mut fetched_primary = false;
    for url in [DEFAULT_ASSET_MANIFEST_PRIMARY] {
        if let Ok(raw) = fetch_text(url, 8) {
            let trimmed = raw.trim_start();
            if trimmed.starts_with('<') {
                continue;
            }
            if let Ok(manifest) = serde_json::from_str::<SignedAssetManifest>(&raw) {
                match verify_manifest_signature(&manifest, &pubkey) {
                    Ok(()) => {
                        for entry in manifest.assets {
                            if seen_ids.insert(entry.id.clone()) {
                                collected.push(entry);
                            }
                        }
                        fetched_primary = true;
                        break;
                    }
                    Err(e) => notices.push(e),
                }
            }
        }
    }

    if let Ok(cloud_manifest) =
        cloud_optional_get::<SignedAssetManifest>(app, CLOUD_BOOK_MANIFEST_PATH)
    {
        if verify_manifest_signature(&cloud_manifest, &pubkey).is_ok() {
            for entry in cloud_manifest.assets {
                if seen_ids.insert(entry.id.clone()) {
                    collected.push(entry);
                }
            }
            fetched_primary = true;
        }
    }

    for entry in fallback_catalog_entries(has_bundled_tb) {
        let dup_sha = collected
            .iter()
            .any(|c| c.kind == entry.kind && is_same_sha256(&c.sha256, &entry.sha256));
        if !dup_sha && seen_ids.insert(entry.id.clone()) {
            collected.push(entry);
        }
    }

    let notice = if !fetched_primary && !notices.is_empty() {
        Some(notices.join("；"))
    } else {
        None
    };

    (collected, notice)
}

fn bundled_tablebase_info(app: &AppHandle) -> Option<(PathBuf, usize)> {
    if let Some(pack_path) = resolve_builtin_tablebase_pack(app) {
        let shards = builtin_manifest()
            .ok()
            .and_then(|m| m.tablebase_unique_shards)
            .unwrap_or(1);
        return Some((pack_path, shards));
    }
    resolve_builtin_tablebase_dir(app).ok()
}

fn dir_xqtb_size(dir: &Path) -> u64 {
    let Ok(rd) = fs::read_dir(dir) else {
        return 0;
    };
    rd.flatten()
        .filter_map(|ent| {
            let p = ent.path();
            if p.is_file()
                && p.extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case("xqtb"))
            {
                fs::metadata(p).ok().map(|m| m.len())
            } else {
                None
            }
        })
        .sum()
}

fn bundled_summary_items(
    app: &AppHandle,
    engine_state: &EngineState,
    lock: &AssetLockFile,
) -> (Vec<AssetCatalogItemDto>, bool) {
    let mut items = Vec::new();

    let eval_path = resolve_builtin_eval_file(app).ok().or_else(|| {
        if lock.active_nnue_id.is_none() {
            engine_state
                .builtin_eval_file
                .lock()
                .ok()
                .and_then(|g| g.clone())
        } else {
            None
        }
    });
    if let Some(p) = eval_path {
        let encrypted = is_xqpack_path(&p);
        items.push(AssetCatalogItemDto {
            id: "__builtin_eval__".to_string(),
            name: "内置棋力引擎".to_string(),
            description: "本地算力与局面评估，断网即用".to_string(),
            kind: "nnue".to_string(),
            channel: "builtin".to_string(),
            version: "builtin".to_string(),
            format: if encrypted { "xqpack" } else { "xqnn" }.to_string(),
            license: "XiangqiX-Asset-1.0".to_string(),
            size: fs::metadata(&p).map(|m| m.len()).unwrap_or(0),
            key_id: None,
            installed: true,
            active: lock.active_nnue_id.is_none(),
            bundled: true,
            encrypted,
            requires_auth: false,
            local_path: Some(p.display().to_string()),
            shard_count: None,
        });
    }

    let book_path = resolve_builtin_book_file(app).ok().or_else(|| {
        if lock.active_book_id.is_none() {
            engine_state
                .builtin_book_file
                .lock()
                .ok()
                .and_then(|g| g.clone())
        } else {
            None
        }
    });
    if let Some(p) = book_path {
        let encrypted = is_xqpack_path(&p);
        items.push(AssetCatalogItemDto {
            id: "__builtin_book__".to_string(),
            name: "官方开局库".to_string(),
            description: "常见布局定式参考，开局更稳健".to_string(),
            kind: "book".to_string(),
            channel: "builtin".to_string(),
            version: "builtin".to_string(),
            format: if encrypted { "xqpack" } else { "xqbook" }.to_string(),
            license: "XiangqiX-Asset-1.0".to_string(),
            size: fs::metadata(&p).map(|m| m.len()).unwrap_or(0),
            key_id: None,
            installed: true,
            active: lock.active_book_id.is_none(),
            bundled: true,
            encrypted,
            requires_auth: false,
            local_path: Some(p.display().to_string()),
            shard_count: None,
        });
    }

    let bundled_tb = bundled_tablebase_info(app);
    let has_bundled_tb = bundled_tb.is_some();
    if let Some((tb_path, shards)) = bundled_tb {
        let encrypted = is_xqpack_path(&tb_path);
        let size = if tb_path.is_file() {
            fs::metadata(&tb_path).map(|m| m.len()).unwrap_or(0)
        } else {
            dir_xqtb_size(&tb_path)
        };
        items.push(AssetCatalogItemDto {
            id: "__builtin_tablebase__".to_string(),
            name: "官方残局库".to_string(),
            description: "3–4 子精确胜负与杀法".to_string(),
            kind: "tablebase".to_string(),
            channel: "builtin".to_string(),
            version: "builtin".to_string(),
            format: if encrypted { "xqpack" } else { "xqtb" }.to_string(),
            license: "XiangqiX-Asset-1.0".to_string(),
            size,
            key_id: None,
            installed: true,
            active: lock.active_tablebase_id.is_none(),
            bundled: true,
            encrypted,
            requires_auth: false,
            local_path: Some(tb_path.display().to_string()),
            shard_count: Some(shards),
        });
    }

    (items, has_bundled_tb)
}

fn verify_xqpack_bytes(
    bytes: &[u8],
    expected_kind: &str,
    resolve_key: impl FnOnce(u32) -> Result<[u8; 32], String>,
) -> Result<(u32, Option<usize>), String> {
    let hdr = xiangqix_engine::inspect_pack_header(bytes)?;
    let kind_ok = match expected_kind {
        "nnue" => hdr.asset_kind == xiangqix_engine::PackAssetKind::Nnue,
        "book" => hdr.asset_kind == xiangqix_engine::PackAssetKind::Book,
        "tablebase" => hdr.asset_kind == xiangqix_engine::PackAssetKind::Tablebase,
        _ => false,
    };
    if !kind_ok {
        return Err(format!(
            "加密包资产类型不匹配：期望 {expected_kind}，实际 {}",
            hdr.asset_kind.name()
        ));
    }
    let key = resolve_key(hdr.key_id)?;
    let (_, plain) = xiangqix_engine::unpack_asset(bytes, &key)?;
    let shard_count = match hdr.asset_kind {
        xiangqix_engine::PackAssetKind::Nnue => {
            xiangqix_engine::NnueWeights::from_bytes(plain.as_slice())?;
            None
        }
        xiangqix_engine::PackAssetKind::Book => {
            xiangqix_engine::OpeningBook::from_binary_bytes(Arc::from(plain.as_slice()))?;
            None
        }
        xiangqix_engine::PackAssetKind::Tablebase => {
            let tb = xiangqix_engine::Tablebase::from_bytes(Arc::from(plain.as_slice()))?;
            Some(tb.shard_count())
        }
    };
    Ok((hdr.key_id, shard_count))
}

fn verify_downloaded_xqpack(
    app: &AppHandle,
    path: &Path,
    expected_kind: &str,
) -> Result<(u32, Option<usize>), String> {
    let bytes = fs::read(path).map_err(|e| format!("读取 .xqpack 失败：{e}"))?;
    verify_xqpack_bytes(&bytes, expected_kind, |kid| {
        resolve_pack_key(Some(app), kid)
    })
}

fn extract_zip_tablebase(archive_path: &Path, dest_dir: &Path) -> Result<usize, String> {
    let file = fs::File::open(archive_path).map_err(|e| format!("打开残局包失败：{e}"))?;
    let mut zip = zip::ZipArchive::new(file).map_err(|e| format!("解析 zip 残局包失败：{e}"))?;
    if zip.len() > MAX_ZIP_FILES {
        return Err(format!(
            "zip 残局包条目数（{}）超出上限 {MAX_ZIP_FILES}",
            zip.len()
        ));
    }
    if dest_dir.exists() {
        let _ = fs::remove_dir_all(dest_dir);
    }
    fs::create_dir_all(dest_dir).map_err(|e| e.to_string())?;
    let mut count = 0usize;
    let mut total_bytes = 0u64;
    let mut seen_hashes = std::collections::HashSet::new();

    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(|e| e.to_string())?;
        if !entry.is_file() {
            continue;
        }
        let Some(name) = Path::new(entry.name())
            .file_name()
            .and_then(|s| s.to_str())
            .map(str::to_string)
        else {
            continue;
        };
        if !safe_single_filename(&name) || !name.to_ascii_lowercase().ends_with(".xqtb") {
            continue;
        }
        let remaining = MAX_ZIP_UNCOMPRESSED_BYTES.saturating_sub(total_bytes);
        if remaining == 0 {
            let _ = fs::remove_dir_all(dest_dir);
            return Err("zip 残局包解压总大小超出 512 MB 限制".into());
        }
        let mut buf = Vec::with_capacity(entry.size().min(16 * 1024 * 1024) as usize);
        let mut limited = (&mut entry).take(remaining + 1);
        limited.read_to_end(&mut buf).map_err(|e| e.to_string())?;
        total_bytes = total_bytes.saturating_add(buf.len() as u64);
        if total_bytes > MAX_ZIP_UNCOMPRESSED_BYTES {
            let _ = fs::remove_dir_all(dest_dir);
            return Err("zip 残局包解压总大小超出 512 MB 限制".into());
        }
        let digest = {
            use sha2::{Digest, Sha256};
            format!("{:x}", Sha256::digest(&buf))
        };
        if !seen_hashes.insert(digest) {
            continue;
        }
        if let Err(e) = xiangqix_engine::Tablebase::from_bytes(Arc::from(buf.as_slice())) {
            let _ = fs::remove_dir_all(dest_dir);
            return Err(e);
        }
        atomic_write_bytes(&dest_dir.join(name), &buf)?;
        count += 1;
    }
    if count == 0 {
        let _ = fs::remove_dir_all(dest_dir);
        return Err("zip 残局包内未包含有效 *.xqtb 分片".into());
    }
    Ok(count)
}

fn extract_tar_zst_tablebase(archive_path: &Path, dest_dir: &Path) -> Result<usize, String> {
    let stage = dest_dir.with_extension("extracting");
    if stage.exists() {
        let _ = fs::remove_dir_all(&stage);
    }
    fs::create_dir_all(&stage).map_err(|e| e.to_string())?;

    // Pre-validate archive member types (`-tvf`) and raw paths (`-tf`, immune to spaces)
    // before extraction to block Zip-Slip path traversal and symlinks/hardlinks/device nodes.
    let verbose_listing = Command::new("tar")
        .arg("--zstd")
        .arg("-tvf")
        .arg(archive_path)
        .output();
    match verbose_listing {
        Ok(out) if out.status.success() => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            for line in stdout.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let first = trimmed.chars().next().unwrap_or('-');
                if !matches!(first, '-' | 'd') {
                    let _ = fs::remove_dir_all(&stage);
                    return Err(
                        "残局压缩包包含非普通文件/目录条目（如符号链接），已拒绝解压".into(),
                    );
                }
            }
        }
        _ => {
            let _ = fs::remove_dir_all(&stage);
            return Err(
                "当前系统 tar 不支持 zstd 预校验，请改用 .xqpack 或 .zip 格式残局包".into(),
            );
        }
    }
    let raw_listing = Command::new("tar")
        .arg("--zstd")
        .arg("-tf")
        .arg(archive_path)
        .output();
    match raw_listing {
        Ok(out) if out.status.success() => {
            let stdout = String::from_utf8_lossy(&out.stdout);
            for member in stdout.lines() {
                if member.is_empty() {
                    continue;
                }
                if member.chars().any(|c| c.is_control()) {
                    let _ = fs::remove_dir_all(&stage);
                    return Err("残局压缩包包含非法控制字符路径，已拒绝解压".into());
                }
                let norm = member.replace('\\', "/");
                if norm.starts_with('/')
                    || norm.split('/').any(|seg| seg == ".." || seg.contains(':'))
                {
                    let _ = fs::remove_dir_all(&stage);
                    return Err(format!("残局压缩包包含非法越界路径，已拒绝解压：{member}"));
                }
            }
        }
        _ => {
            let _ = fs::remove_dir_all(&stage);
            return Err(
                "当前系统 tar 不支持 zstd 路径预校验，请改用 .xqpack 或 .zip 格式残局包".into(),
            );
        }
    }

    let status = Command::new("tar")
        .arg("--zstd")
        .arg("--no-same-owner")
        .arg("-xf")
        .arg(archive_path)
        .arg("-C")
        .arg(&stage)
        .status();

    let extracted_ok = matches!(status, Ok(st) if st.success());
    if !extracted_ok {
        let _ = fs::remove_dir_all(&stage);
        return Err("当前系统 tar 不支持 zstd 解压，请改用 .xqpack 或 .zip 格式残局包".into());
    }

    if dest_dir.exists() {
        let _ = fs::remove_dir_all(dest_dir);
    }
    fs::create_dir_all(dest_dir).map_err(|e| e.to_string())?;

    let mut count = 0usize;
    fn collect_xqtb(dir: &Path, out: &mut Vec<PathBuf>) {
        if let Ok(rd) = fs::read_dir(dir) {
            for ent in rd.flatten() {
                if ent.file_type().map(|t| t.is_symlink()).unwrap_or(true) {
                    continue;
                }
                let p = ent.path();
                if p.is_dir() {
                    collect_xqtb(&p, out);
                } else if p
                    .extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case("xqtb"))
                {
                    out.push(p);
                }
            }
        }
    }
    let mut shards = Vec::new();
    collect_xqtb(&stage, &mut shards);
    shards.sort();

    let mut seen_hashes = std::collections::HashSet::new();
    for shard in shards {
        let Some(fname) = shard.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if !safe_single_filename(fname) {
            continue;
        }
        let bytes = fs::read(&shard).map_err(|e| e.to_string())?;
        let digest = {
            use sha2::{Digest, Sha256};
            format!("{:x}", Sha256::digest(&bytes))
        };
        if !seen_hashes.insert(digest) {
            continue;
        }
        if let Err(e) = xiangqix_engine::Tablebase::from_bytes(Arc::from(bytes.as_slice())) {
            let _ = fs::remove_dir_all(&stage);
            let _ = fs::remove_dir_all(dest_dir);
            return Err(e);
        }
        atomic_write_bytes(&dest_dir.join(fname), &bytes)?;
        count += 1;
    }
    let _ = fs::remove_dir_all(&stage);
    if count == 0 {
        let _ = fs::remove_dir_all(dest_dir);
        return Err("归档内未发现有效 *.xqtb 分片".into());
    }
    Ok(count)
}

fn load_installed_nnue_into_state(
    app: &AppHandle,
    engine_state: &EngineState,
    path: &Path,
) -> Result<(), String> {
    if is_xqpack_path(path) {
        let _ = verify_downloaded_xqpack(app, path, "nnue")?;
    } else {
        xiangqix_engine::NnueWeights::load_from_file(path)?;
    }
    if let Ok(mut g) = engine_state.builtin_eval_file.lock() {
        *g = Some(path.to_path_buf());
    }
    if let Ok(mut g) = engine_state.builtin_eval_error.lock() {
        *g = None;
    }
    if let Ok(guard) = engine_state.builtin_inprocess.lock() {
        if let Some(host) = guard.as_ref() {
            apply_eval_asset_to_host(host, path, Some(app))?;
        }
    }
    Ok(())
}

fn load_installed_book_into_state(
    app: &AppHandle,
    engine_state: &EngineState,
    path: &Path,
) -> Result<(), String> {
    let book = if is_xqpack_path(path) {
        let bytes = fs::read(path).map_err(|e| format!("读取加密开局库失败：{e}"))?;
        let hdr = xiangqix_engine::inspect_pack_header(&bytes)?;
        let key = resolve_pack_key(Some(app), hdr.key_id)?;
        xiangqix_engine::OpeningBook::from_xqpack_bytes(&bytes, &key)?
    } else {
        xiangqix_engine::OpeningBook::load_from_file(path)?
    };
    if let Ok(mut g) = engine_state.builtin_book_file.lock() {
        *g = Some(path.to_path_buf());
    }
    if let Ok(mut g) = engine_state.builtin_book.lock() {
        *g = Some(Arc::new(book));
    }
    if let Ok(guard) = engine_state.builtin_inprocess.lock() {
        if let Some(host) = guard.as_ref() {
            apply_book_asset_to_host(host, path, Some(app))?;
        }
    }
    Ok(())
}

fn load_installed_tablebase_into_state(
    app: &AppHandle,
    engine_state: &EngineState,
    path: &Path,
    shard_count: Option<usize>,
) -> Result<(), String> {
    if let Ok(mut g) = engine_state.builtin_tb_dir.lock() {
        *g = Some(path.to_path_buf());
    }
    if let Some(count) = shard_count {
        if let Ok(mut g) = engine_state.builtin_tb_shards.lock() {
            *g = count;
        }
    }
    if let Ok(guard) = engine_state.builtin_inprocess.lock() {
        if let Some(host) = guard.as_ref() {
            apply_tablebase_asset_to_host(host, path, Some(app))?;
        }
    }
    Ok(())
}

fn restore_builtin_eval(app: &AppHandle, engine_state: &EngineState) {
    match resolve_builtin_eval_file(app) {
        Ok(path) => {
            if let Err(e) = load_installed_nnue_into_state(app, engine_state, &path) {
                eprintln!("xiangqix restore builtin eval failed: {e}");
            }
        }
        Err(err) => {
            if let Ok(mut g) = engine_state.builtin_eval_file.lock() {
                *g = None;
            }
            if let Ok(mut g) = engine_state.builtin_eval_error.lock() {
                *g = Some(err);
            }
        }
    }
}

fn restore_builtin_book(app: &AppHandle, engine_state: &EngineState) {
    if let Ok(path) = resolve_builtin_book_file(app) {
        if let Err(e) = load_installed_book_into_state(app, engine_state, &path) {
            eprintln!("xiangqix restore builtin book failed: {e}");
        }
    } else {
        if let Ok(mut g) = engine_state.builtin_book_file.lock() {
            *g = None;
        }
        if let Ok(mut g) = engine_state.builtin_book.lock() {
            *g = None;
        }
    }
}

fn restore_builtin_tablebase(app: &AppHandle, engine_state: &EngineState) {
    if let Some((path, shards)) = bundled_tablebase_info(app) {
        if let Err(e) = load_installed_tablebase_into_state(app, engine_state, &path, Some(shards))
        {
            eprintln!("xiangqix restore builtin tablebase failed: {e}");
        }
    } else {
        if let Ok(mut g) = engine_state.builtin_tb_dir.lock() {
            *g = None;
        }
        if let Ok(mut g) = engine_state.builtin_tb_shards.lock() {
            *g = 0;
        }
        if let Ok(guard) = engine_state.builtin_inprocess.lock() {
            if let Some(host) = guard.as_ref() {
                let _ = host.apply_option(xiangqix_engine::EngineOptionUpdate::TablebasePath(
                    "<empty>".to_string(),
                ));
            }
        }
    }
}

fn apply_record_to_engine(
    app: &AppHandle,
    engine_state: &EngineState,
    rec: &InstalledAssetRecord,
) -> Result<(), String> {
    let p = Path::new(&rec.path);
    match rec.kind.as_str() {
        "nnue" => load_installed_nnue_into_state(app, engine_state, p),
        "book" => load_installed_book_into_state(app, engine_state, p),
        "tablebase" => load_installed_tablebase_into_state(app, engine_state, p, rec.shard_count),
        _ => Ok(()),
    }
}

/// Applies user-installed active NNUE / opening book / tablebase DLC overrides on cold startup.
pub fn apply_active_overrides_on_startup(app: &AppHandle, engine_state: &EngineState) {
    let Ok(lock) = load_lock(app) else {
        return;
    };
    if let Some(ref nnue_id) = lock.active_nnue_id {
        if let Some(rec) = lock.installed.iter().find(|r| &r.id == nnue_id) {
            if let Err(e) = apply_record_to_engine(app, engine_state, rec) {
                eprintln!("xiangqix asset override (nnue {nnue_id}) failed: {e}");
            }
        }
    }
    if let Some(ref book_id) = lock.active_book_id {
        if let Some(rec) = lock.installed.iter().find(|r| &r.id == book_id) {
            if let Err(e) = apply_record_to_engine(app, engine_state, rec) {
                eprintln!("xiangqix asset override (book {book_id}) failed: {e}");
            }
        }
    }
    if let Some(ref tb_id) = lock.active_tablebase_id {
        if let Some(rec) = lock.installed.iter().find(|r| &r.id == tb_id) {
            if let Err(e) = apply_record_to_engine(app, engine_state, rec) {
                eprintln!("xiangqix asset override (tablebase {tb_id}) failed: {e}");
            }
        }
    }
}

fn bundled_asset_sha256s(app: &AppHandle, has_bundled_tb: bool) -> Vec<(&'static str, String)> {
    let Ok(m) = builtin_manifest() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    if resolve_builtin_eval_file(app).is_ok() && !m.sha256.trim().is_empty() {
        out.push(("nnue", m.sha256));
    }
    if resolve_builtin_book_file(app).is_ok() {
        if let Some(sha) = m.book_sha256.filter(|s| !s.trim().is_empty()) {
            out.push(("book", sha));
        }
    }
    if has_bundled_tb {
        if let Some(sha) = m
            .tablebase_pack_sha256
            .or(m.tablebase_sha256)
            .filter(|s| !s.trim().is_empty())
        {
            out.push(("tablebase", sha));
        }
    }
    out
}

fn matches_bundled_sha256(
    bundled_shas: &[(&'static str, String)],
    kind: &str,
    sha256: &str,
) -> bool {
    bundled_shas
        .iter()
        .any(|(k, sha)| *k == kind && is_same_sha256(sha, sha256))
}

#[tauri::command]
pub async fn asset_catalog_list(
    app: AppHandle,
    engine_state: State<'_, Arc<EngineState>>,
    refresh_remote: Option<bool>,
) -> Result<AssetCatalogListDto, String> {
    let engine_arc = Arc::clone(engine_state.inner());
    let force_refresh = refresh_remote.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        let lock = load_lock(&app)?;
        let (mut items, has_bundled_tb) = bundled_summary_items(&app, &engine_arc, &lock);
        let bundled_shas = bundled_asset_sha256s(&app, has_bundled_tb);
        let has_local_tb = has_bundled_tb
            || lock
                .installed
                .iter()
                .any(|r| r.kind == "tablebase" && Path::new(&r.path).is_file());
        let (catalog, remote_notice) = if !force_refresh
            && has_local_tb
            && is_within_auto_check_cooldown(lock.last_auto_check_at)
        {
            (Vec::new(), None)
        } else {
            let res = fetch_signed_catalog_cached(&app, has_bundled_tb, force_refresh);
            if force_refresh && res.1.is_none() {
                let mut updated = lock.clone();
                updated.last_auto_check_at = Some(now_unix_secs());
                let _ = save_lock(&app, &updated);
            }
            res
        };

        for entry in catalog {
            let installed_rec = lock.installed.iter().find(|r| {
                r.id == entry.id
                    || (r.kind == entry.kind && is_same_sha256(&r.sha256, &entry.sha256))
            });
            // Skip remote catalog duplicates that have the exact same SHA-256 as a bundled asset.
            if installed_rec.is_none()
                && matches_bundled_sha256(&bundled_shas, &entry.kind, &entry.sha256)
            {
                continue;
            }
            let effective_id = installed_rec
                .map(|r| r.id.as_str())
                .unwrap_or(entry.id.as_str());
            let is_active = match entry.kind.as_str() {
                "nnue" => lock.active_nnue_id.as_deref() == Some(effective_id),
                "book" => lock.active_book_id.as_deref() == Some(effective_id),
                "tablebase" => lock.active_tablebase_id.as_deref() == Some(effective_id),
                _ => false,
            };
            items.push(AssetCatalogItemDto {
                id: effective_id.to_string(),
                name: entry.name,
                description: entry.description,
                kind: entry.kind,
                channel: entry.channel,
                version: entry.version,
                encrypted: entry.format == "xqpack",
                format: entry.format,
                license: entry.license,
                size: entry.size,
                key_id: entry.key_id,
                installed: installed_rec.is_some(),
                active: is_active,
                bundled: false,
                requires_auth: entry.download_endpoint.is_some(),
                local_path: installed_rec.map(|r| r.path.clone()),
                shard_count: installed_rec
                    .and_then(|r| r.shard_count)
                    .or(entry.shard_count),
            });
        }

        // Preserve installed custom records even if remote catalog omits them offline.
        for rec in &lock.installed {
            if !items.iter().any(|i| {
                i.id == rec.id
                    || (i.kind == rec.kind && i.local_path.as_deref() == Some(rec.path.as_str()))
            }) {
                let is_active = match rec.kind.as_str() {
                    "nnue" => lock.active_nnue_id.as_deref() == Some(rec.id.as_str()),
                    "book" => lock.active_book_id.as_deref() == Some(rec.id.as_str()),
                    "tablebase" => lock.active_tablebase_id.as_deref() == Some(rec.id.as_str()),
                    _ => false,
                };
                items.push(AssetCatalogItemDto {
                    id: rec.id.clone(),
                    name: rec.name.clone(),
                    description: "已安装在本地的官方离线资产包。".to_string(),
                    kind: rec.kind.clone(),
                    channel: rec.channel.clone(),
                    version: rec.version.clone(),
                    encrypted: rec.format == "xqpack",
                    format: rec.format.clone(),
                    license: "XiangqiX-Asset-1.0".to_string(),
                    size: rec.size,
                    key_id: rec.key_id,
                    installed: true,
                    active: is_active,
                    bundled: false,
                    requires_auth: false,
                    local_path: Some(rec.path.clone()),
                    shard_count: rec.shard_count,
                });
            }
        }

        Ok(AssetCatalogListDto {
            items,
            active_nnue_id: lock.active_nnue_id,
            active_book_id: lock.active_book_id,
            active_tablebase_id: lock.active_tablebase_id,
            prod_seed_built_in: has_prod_seed(),
            remote_notice,
        })
    })
    .await
    .map_err(|e| format!("读取资产目录失败：{e}"))?
}

static TB_AUTO_ENSURE_RUNNING: AtomicBool = AtomicBool::new(false);
static IN_FLIGHT_INSTALLS: OnceLock<Mutex<std::collections::HashSet<String>>> = OnceLock::new();

struct ResetAtomicGuard(&'static AtomicBool);
impl Drop for ResetAtomicGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

struct InFlightInstallGuard(String);
impl InFlightInstallGuard {
    fn acquire(asset_id: &str) -> Result<Self, String> {
        let set = IN_FLIGHT_INSTALLS.get_or_init(|| Mutex::new(std::collections::HashSet::new()));
        let mut guard = set.lock().unwrap_or_else(|e| e.into_inner());
        if !guard.insert(asset_id.to_string()) {
            return Err("该资产包正在下载中，请稍候片刻".to_string());
        }
        Ok(Self(asset_id.to_string()))
    }
}
impl Drop for InFlightInstallGuard {
    fn drop(&mut self) {
        if let Some(set) = IN_FLIGHT_INSTALLS.get() {
            if let Ok(mut guard) = set.lock() {
                guard.remove(&self.0);
            }
        }
    }
}

fn ensure_xqpack_key_available(app: &AppHandle, entry: &AssetCatalogEntry) -> Result<(), String> {
    if entry.format != "xqpack" || entry.download_endpoint.is_some() {
        return Ok(());
    }
    if let Some(kid) = entry.key_id {
        if is_tier1_key_id(kid) {
            resolve_pack_key(Some(app), kid)?;
        }
    }
    Ok(())
}

fn install_catalog_entry_blocking(
    app: &AppHandle,
    engine_arc: &Arc<EngineState>,
    entry: &AssetCatalogEntry,
    timeout_secs: u64,
) -> Result<AssetCatalogItemDto, String> {
    let clean_id = validate_asset_id(&entry.id)?.to_string();
    let _in_flight = InFlightInstallGuard::acquire(&clean_id)?;
    let current_ver = env!("CARGO_PKG_VERSION");
    if !is_app_version_compatible(current_ver, &entry.min_app) {
        return Err(format!(
            "资产包 {} 需要象棋X v{} 及以上版本（当前为 v{current_ver}），请先升级应用",
            entry.name, entry.min_app
        ));
    }
    ensure_xqpack_key_available(app, entry)?;

    // 所有官方 OSS 公网直链统一改写为 server 内网代理 / CDN 地址。
    let mut download_urls = crate::oss_proxy::resolve_download_urls(&entry.urls);
    if let Some(ref ep) = entry.download_endpoint {
        let safe_ep = validate_download_endpoint(ep)?;
        emit_progress(app, &clean_id, "auth", "正在校验会员权限与签名地址…", 0, 0);
        let resp: CloudAssetDownloadResponse = cloud_authorized_post(app, safe_ep, None::<&()>)
            .map_err(|e| format!("获取官方资产下载地址失败：{e}"))?;
        if let (Some(kid), Some(khex)) = (resp.key_id, resp.key_hex.as_deref()) {
            AssetKeyVault::save_key(app, kid, khex)?;
        }
        download_urls.insert(0, resp.url);
    }
    if download_urls.is_empty() {
        return Err("资产包未提供可用下载地址".into());
    }

    let root = assets_root(app)?;
    let kind_dir = match entry.kind.as_str() {
        "tablebase" => root.join("tablebase"),
        "book" => root.join("books"),
        "nnue" => root.join("nets"),
        other => return Err(format!("不支持的资产类型：{other}")),
    };
    fs::create_dir_all(&kind_dir).map_err(|e| e.to_string())?;
    let part_path = root.join(format!(".tmp-{clean_id}.part"));

    // Preserve partial file for HTTP Range resume; if already full size and valid, skip network.
    let existing_part_len = fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);
    let mut downloaded_ok = false;
    if entry.size > 0 && existing_part_len == entry.size {
        let expected_sha = entry.sha256.trim();
        if expected_sha.len() == 64 && verify_sha256(&part_path, expected_sha).is_ok() {
            downloaded_ok = true;
        } else {
            let _ = fs::remove_file(&part_path);
        }
    } else if entry.size > 0 && existing_part_len > entry.size {
        let _ = fs::remove_file(&part_path);
    }

    let mut last_err = String::from("下载失败");
    for (idx, url) in download_urls.iter().enumerate() {
        if downloaded_ok {
            break;
        }
        if let Err(e) = xq_cloudbook::validate_http_endpoint(url) {
            last_err = e;
            continue;
        }
        if idx > 0 {
            let _ = fs::remove_file(&part_path);
        }
        match download_file_with_progress(url, &part_path, timeout_secs, |loaded, total| {
            emit_progress(
                app,
                &clean_id,
                "download",
                "正在下载官方资产包…",
                loaded,
                total,
            );
        }) {
            Ok(_) => {
                downloaded_ok = true;
                break;
            }
            Err(e) => {
                last_err = e;
            }
        }
    }
    if !downloaded_ok {
        return Err(last_err);
    }

    emit_progress(
        app,
        &clean_id,
        "verify",
        "正在校验 SHA-256 与加密认证头…",
        0,
        0,
    );
    if entry.size > 0 {
        let actual_size = fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);
        if actual_size != entry.size {
            let _ = fs::remove_file(&part_path);
            return Err(format!(
                "资产包体积不匹配：期望 {} 字节，实际 {actual_size} 字节",
                entry.size
            ));
        }
    }
    let expected_sha = entry.sha256.trim();
    if expected_sha.len() != 64 || !expected_sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        let _ = fs::remove_file(&part_path);
        return Err("资产目录缺少有效的 SHA-256 校验值，已拒绝安装".into());
    }
    if let Err(e) = verify_sha256(&part_path, expected_sha) {
        let _ = fs::remove_file(&part_path);
        return Err(e);
    }

    let (final_path, resolved_key_id, shard_count) = match entry.format.as_str() {
        "xqpack" => {
            let (kid, shards) =
                verify_downloaded_xqpack(app, &part_path, &entry.kind).map_err(|e| {
                    let _ = fs::remove_file(&part_path);
                    e
                })?;
            let dest = kind_dir.join(format!("{clean_id}.xqpack"));
            replace_file_from_part(&part_path, &dest).map_err(|e| {
                let _ = fs::remove_file(&part_path);
                e
            })?;
            (dest, Some(kid), shards.or(entry.shard_count))
        }
        "zip" if entry.kind == "tablebase" => {
            let dest_dir = kind_dir.join(&clean_id);
            let count = extract_zip_tablebase(&part_path, &dest_dir).map_err(|e| {
                let _ = fs::remove_file(&part_path);
                e
            })?;
            let _ = fs::remove_file(&part_path);
            (dest_dir, None, Some(count))
        }
        "xqtb_tar_zst" if entry.kind == "tablebase" => {
            let dest_dir = kind_dir.join(&clean_id);
            let count = extract_tar_zst_tablebase(&part_path, &dest_dir).map_err(|e| {
                let _ = fs::remove_file(&part_path);
                e
            })?;
            let _ = fs::remove_file(&part_path);
            (dest_dir, None, Some(count))
        }
        "xqbook" if entry.kind == "book" => {
            xiangqix_engine::OpeningBook::load_from_file(&part_path).map_err(|e| {
                let _ = fs::remove_file(&part_path);
                e
            })?;
            let dest = kind_dir.join(format!("{clean_id}.xqbook"));
            replace_file_from_part(&part_path, &dest).map_err(|e| {
                let _ = fs::remove_file(&part_path);
                e
            })?;
            (dest, None, None)
        }
        "xqnn" if entry.kind == "nnue" => {
            xiangqix_engine::NnueWeights::load_from_file(&part_path).map_err(|e| {
                let _ = fs::remove_file(&part_path);
                e
            })?;
            let dest = kind_dir.join(format!("{clean_id}.xqnn"));
            replace_file_from_part(&part_path, &dest).map_err(|e| {
                let _ = fs::remove_file(&part_path);
                e
            })?;
            (dest, None, None)
        }
        other => {
            let _ = fs::remove_file(&part_path);
            return Err(format!("不支持的资产包格式：{other}"));
        }
    };

    let rec = InstalledAssetRecord {
        id: entry.id.clone(),
        name: entry.name.clone(),
        kind: entry.kind.clone(),
        channel: entry.channel.clone(),
        version: entry.version.clone(),
        format: entry.format.clone(),
        sha256: entry.sha256.clone(),
        size: entry.size,
        path: final_path.display().to_string(),
        key_id: resolved_key_id.or(entry.key_id),
        shard_count,
    };

    let mut lock = load_lock(app)?;
    lock.brand = "xiangqix.com".to_string();
    lock.installed.retain(|r| {
        r.id != rec.id && !(is_official_tablebase_id(&rec.id) && is_official_tablebase_id(&r.id))
    });
    lock.installed.push(rec.clone());
    match rec.kind.as_str() {
        "nnue" => lock.active_nnue_id = Some(rec.id.clone()),
        "book" => lock.active_book_id = Some(rec.id.clone()),
        "tablebase" => {
            lock.active_tablebase_id = Some(rec.id.clone());
            lock.tablebase_auto_disabled = false;
        }
        _ => {}
    }
    save_lock(app, &lock)?;
    apply_record_to_engine(app, engine_arc, &rec)?;

    emit_progress(app, &clean_id, "done", "资产包已就绪并生效", 1, 1);

    Ok(AssetCatalogItemDto {
        id: entry.id.clone(),
        name: entry.name.clone(),
        description: entry.description.clone(),
        kind: entry.kind.clone(),
        channel: entry.channel.clone(),
        version: entry.version.clone(),
        encrypted: entry.format == "xqpack",
        format: entry.format.clone(),
        license: entry.license.clone(),
        size: entry.size,
        key_id: rec.key_id,
        installed: true,
        active: true,
        bundled: false,
        requires_auth: entry.download_endpoint.is_some(),
        local_path: Some(rec.path),
        shard_count: rec.shard_count,
    })
}

/// Ensures the official endgame tablebase is verified and available locally in the background
/// when not bundled inside the app installer. Verifies SHA-256 against the pinned manifest so
/// version upgrades and corrupted local copies self-heal without redundant downloads.
pub fn spawn_background_tablebase_ensure(app: AppHandle, engine_state: Arc<EngineState>) {
    if has_env_tablebase_override() || bundled_tablebase_info(&app).is_some() {
        return;
    }
    if TB_AUTO_ENSURE_RUNNING.swap(true, Ordering::AcqRel) {
        return;
    }
    let spawn_res = std::thread::Builder::new()
        .name("xq-tb-ensure".to_string())
        .spawn(move || {
            let _guard = ResetAtomicGuard(&TB_AUTO_ENSURE_RUNNING);
            std::thread::sleep(Duration::from_secs(2));
            if has_env_tablebase_override() || bundled_tablebase_info(&app).is_some() {
                return;
            }
            // Respect user opt-out, non-official overrides, and 24h auto-check cooldown when local tablebase exists.
            if let Ok(mut lock) = load_lock(&app) {
                if lock.tablebase_auto_disabled {
                    return;
                }
                if lock
                    .active_tablebase_id
                    .as_deref()
                    .is_some_and(|id| !is_official_tablebase_id(id))
                {
                    return;
                }
                if is_within_auto_check_cooldown(lock.last_auto_check_at) {
                    if let Some(rec) = lock
                        .installed
                        .iter()
                        .find(|r| r.kind == "tablebase" && Path::new(&r.path).is_file())
                        .cloned()
                    {
                        let already_active =
                            lock.active_tablebase_id.as_deref() == Some(rec.id.as_str());
                        let already_mounted = engine_state.resolved_tablebase_path().is_some();
                        if !(already_active && already_mounted) {
                            lock.active_tablebase_id = Some(rec.id.clone());
                            let _ = save_lock(&app, &lock);
                            if let Err(e) = apply_record_to_engine(&app, &engine_state, &rec) {
                                eprintln!("xiangqix background tablebase activate failed: {e}");
                            }
                        }
                        return;
                    }
                }
            }

            let Some(entry) = official_tablebase_entry_from_manifest() else {
                return;
            };
            if let Err(reason) = ensure_xqpack_key_available(&app, &entry) {
                eprintln!("xiangqix background tablebase skipped: {reason}");
                return;
            }

            if let Ok(mut lock) = load_lock(&app) {
                if lock.tablebase_auto_disabled {
                    return;
                }
                if lock
                    .active_tablebase_id
                    .as_deref()
                    .is_some_and(|id| !is_official_tablebase_id(id))
                {
                    return;
                }
                if let Some(rec) = lock
                    .installed
                    .iter()
                    .find(|r| {
                        r.kind == "tablebase"
                            && is_same_sha256(&r.sha256, &entry.sha256)
                            && Path::new(&r.path).is_file()
                            && verify_sha256(Path::new(&r.path), &entry.sha256).is_ok()
                    })
                    .cloned()
                {
                    let already_active =
                        lock.active_tablebase_id.as_deref() == Some(rec.id.as_str());
                    let already_mounted = engine_state.resolved_tablebase_path().is_some();
                    lock.last_auto_check_at = Some(now_unix_secs());
                    if already_active && already_mounted {
                        let _ = save_lock(&app, &lock);
                        return;
                    }
                    lock.active_tablebase_id = Some(rec.id.clone());
                    let _ = save_lock(&app, &lock);
                    if let Err(e) = apply_record_to_engine(&app, &engine_state, &rec) {
                        eprintln!("xiangqix background tablebase activate failed: {e}");
                    } else {
                        emit_progress(&app, &rec.id, "done", "官方残局库已就绪并生效", 1, 1);
                        return;
                    }
                }
            }

            match install_catalog_entry_blocking(&app, &engine_state, &entry, 300) {
                Ok(_) => {
                    if let Ok(mut lock) = load_lock(&app) {
                        lock.last_auto_check_at = Some(now_unix_secs());
                        let _ = save_lock(&app, &lock);
                    }
                    eprintln!("xiangqix background tablebase ready: {}", entry.id);
                }
                Err(e) => {
                    eprintln!("xiangqix background tablebase deferred: {e}");
                    emit_progress(&app, &entry.id, "error", &e, 0, 0);
                }
            }
        });
    if spawn_res.is_err() {
        TB_AUTO_ENSURE_RUNNING.store(false, Ordering::Release);
    }
}

#[tauri::command]
pub async fn asset_catalog_install(
    app: AppHandle,
    engine_state: State<'_, Arc<EngineState>>,
    asset_id: String,
) -> Result<AssetCatalogItemDto, String> {
    let clean_id = validate_asset_id(&asset_id)?.to_string();
    let engine_arc = Arc::clone(engine_state.inner());

    tauri::async_runtime::spawn_blocking(move || {
        emit_progress(&app, &clean_id, "manifest", "正在校验签名清单…", 0, 0);
        let has_bundled_tb = bundled_tablebase_info(&app).is_some();
        let (catalog, _) = fetch_signed_catalog(&app, has_bundled_tb);
        let entry = catalog
            .into_iter()
            .find(|e| e.id == clean_id)
            .ok_or_else(|| format!("未在官方签名清单中找到资产包：{clean_id}"))?;

        install_catalog_entry_blocking(&app, &engine_arc, &entry, 300)
    })
    .await
    .map_err(|e| format!("安装资产包失败：{e}"))?
}

#[tauri::command]
pub async fn asset_catalog_activate(
    app: AppHandle,
    engine_state: State<'_, Arc<EngineState>>,
    asset_id: String,
    kind: String,
) -> Result<(), String> {
    let engine_arc = Arc::clone(engine_state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let mut lock = load_lock(&app)?;
        if asset_id == BUILTIN_ASSET_SENTINEL {
            match kind.as_str() {
                "nnue" => {
                    lock.active_nnue_id = None;
                    save_lock(&app, &lock)?;
                    restore_builtin_eval(&app, &engine_arc);
                }
                "book" => {
                    lock.active_book_id = None;
                    save_lock(&app, &lock)?;
                    restore_builtin_book(&app, &engine_arc);
                }
                "tablebase" => {
                    lock.active_tablebase_id = None;
                    save_lock(&app, &lock)?;
                    restore_builtin_tablebase(&app, &engine_arc);
                }
                _ => return Err(format!("不支持的资产类型：{kind}")),
            }
            return Ok(());
        }

        let clean_id = validate_asset_id(&asset_id)?;
        let rec = lock
            .installed
            .iter()
            .find(|r| r.id == clean_id)
            .cloned()
            .ok_or_else(|| format!("尚未安装资产包：{clean_id}"))?;
        apply_record_to_engine(&app, &engine_arc, &rec)?;
        match rec.kind.as_str() {
            "nnue" => lock.active_nnue_id = Some(rec.id),
            "book" => lock.active_book_id = Some(rec.id),
            "tablebase" => {
                lock.active_tablebase_id = Some(rec.id);
                lock.tablebase_auto_disabled = false;
            }
            _ => {}
        }
        save_lock(&app, &lock)
    })
    .await
    .map_err(|e| format!("切换资产包失败：{e}"))?
}

#[tauri::command]
pub async fn asset_catalog_uninstall(
    app: AppHandle,
    engine_state: State<'_, Arc<EngineState>>,
    asset_id: String,
) -> Result<(), String> {
    let clean_id = validate_asset_id(&asset_id)?.to_string();
    let engine_arc = Arc::clone(engine_state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let mut lock = load_lock(&app)?;
        let idx = lock
            .installed
            .iter()
            .position(|r| r.id == clean_id)
            .ok_or_else(|| format!("未安装资产包：{clean_id}"))?;
        let rec = lock.installed.remove(idx);

        // Delete downloaded files only within `<app_data>/assets`; Tier 2 keys in AssetKeyVault
        // are intentionally preserved.
        let root = assets_root(&app)?;
        let p = PathBuf::from(&rec.path);
        if is_path_within_root(&p, &root) {
            if p.is_file() {
                let _ = fs::remove_file(&p);
            } else if p.is_dir() {
                let _ = fs::remove_dir_all(&p);
            }
        }

        if lock.active_nnue_id.as_deref() == Some(clean_id.as_str()) {
            lock.active_nnue_id = None;
            restore_builtin_eval(&app, &engine_arc);
        }
        if lock.active_book_id.as_deref() == Some(clean_id.as_str()) {
            lock.active_book_id = None;
            restore_builtin_book(&app, &engine_arc);
        }
        if rec.kind == "tablebase" {
            lock.tablebase_auto_disabled = true;
        }
        if lock.active_tablebase_id.as_deref() == Some(clean_id.as_str()) {
            lock.active_tablebase_id = None;
            restore_builtin_tablebase(&app, &engine_arc);
        }
        save_lock(&app, &lock)
    })
    .await
    .map_err(|e| format!("卸载资产包失败：{e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    fn sample_manifest() -> SignedAssetManifest {
        SignedAssetManifest {
            schema: 1,
            brand: "xiangqix.com".to_string(),
            asset_license: "XiangqiX-Asset-1.0".to_string(),
            assets: vec![AssetCatalogEntry {
                id: "xq-book-pro-202612".to_string(),
                name: "象棋X 专业月度开局库 2026.12".to_string(),
                description: "大师对局精选云端开局库".to_string(),
                kind: "book".to_string(),
                channel: "pro".to_string(),
                version: "2026.12.1".to_string(),
                format: "xqpack".to_string(),
                license: "XiangqiX-Asset-1.0".to_string(),
                size: 12345,
                sha256: "00".repeat(32),
                key_id: Some(4096),
                urls: vec![],
                download_endpoint: Some(
                    "/v1/catalog/books/xq-book-pro-202612/download".to_string(),
                ),
                min_app: "1.3.0".to_string(),
                shard_count: None,
            }],
            signature_hex: String::new(),
        }
    }

    #[test]
    fn signed_asset_manifest_verifies_and_rejects_tamper() {
        let sk = SigningKey::from_bytes(&[0x33u8; 32]);
        let pk_bytes = sk.verifying_key().to_bytes();

        let mut manifest = sample_manifest();
        let payload = canonical_manifest_payload(&manifest).unwrap();
        let sig = sk.sign(&payload);
        manifest.signature_hex = sig.to_bytes().iter().map(|b| format!("{b:02x}")).collect();

        verify_manifest_signature(&manifest, &pk_bytes).expect("valid signature");

        let mut tampered = manifest.clone();
        tampered.assets[0].size += 1;
        assert!(verify_manifest_signature(&tampered, &pk_bytes).is_err());

        let mut wrong_brand = manifest;
        wrong_brand.brand = "evil.example".to_string();
        assert!(verify_manifest_signature(&wrong_brand, &pk_bytes).is_err());
    }

    #[test]
    fn validate_download_endpoint_blocks_traversal_and_non_catalog_paths() {
        assert!(validate_download_endpoint("/v1/catalog/books/pro-2026/download").is_ok());
        assert!(validate_download_endpoint("https://evil.example/v1/catalog/x").is_err());
        assert!(validate_download_endpoint("/v1/catalog/../admin/keys").is_err());
        assert!(validate_download_endpoint("/v1/auth/logout").is_err());
        assert!(validate_download_endpoint("/v1/catalog/books/foo bar").is_err());
        assert!(validate_download_endpoint("user@evil.com/v1/catalog/x").is_err());
    }

    #[test]
    fn min_app_semver_compatibility_checks() {
        assert!(is_app_version_compatible("1.3.1", ""));
        assert!(is_app_version_compatible("1.3.1", "1.3.0"));
        assert!(is_app_version_compatible("1.3.1", "1.3.1"));
        assert!(is_app_version_compatible("2.0.0", "1.99.99"));
        assert!(!is_app_version_compatible("1.3.1", "1.4.0"));
        assert!(!is_app_version_compatible("1.3.1", "2.0.0"));
        assert!(!is_app_version_compatible("1.3.1", "bad-version"));
    }

    #[test]
    fn extract_zip_tablebase_validates_dedups_and_rejects_corrupt() {
        use std::io::Write;
        let dir = std::env::temp_dir().join(format!(
            "xq_zip_tb_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();

        let pos =
            xiangqix_engine::Position::from_fen("3ak4/9/9/9/9/9/9/9/9/3K4R w - - 0 1").unwrap();
        let mut map = std::collections::BTreeMap::new();
        map.insert(pos.hash, (xiangqix_engine::TbWdl::Win, Some(1), None));
        let shard = xiangqix_engine::Tablebase::encode_entries(&map);

        let zip_path = dir.join("tb.zip");
        {
            let f = fs::File::create(&zip_path).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("sub/KRvK.xqtb", opts).unwrap();
            zw.write_all(&shard).unwrap();
            // Duplicate shard bytes should be deduplicated
            zw.start_file("sub/dup.xqtb", opts).unwrap();
            zw.write_all(&shard).unwrap();
            // Traversal name outside file_name or non-xqtb ignored safely
            zw.start_file("README.txt", opts).unwrap();
            zw.write_all(b"ignore").unwrap();
            zw.finish().unwrap();
        }

        let out_dir = dir.join("out");
        let count = extract_zip_tablebase(&zip_path, &out_dir).expect("valid zip tb");
        assert_eq!(count, 1);
        assert!(out_dir.join("KRvK.xqtb").is_file());

        // Corrupt shard inside zip must fail and clean up
        let bad_zip = dir.join("bad.zip");
        {
            let f = fs::File::create(&bad_zip).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default();
            zw.start_file("broken.xqtb", opts).unwrap();
            zw.write_all(b"not-a-valid-xqtb").unwrap();
            zw.finish().unwrap();
        }
        let bad_out = dir.join("bad_out");
        assert!(extract_zip_tablebase(&bad_zip, &bad_out).is_err());
        assert!(!bad_out.exists());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn verify_xqpack_bytes_validates_dev_book_and_tb_bundle() {
        let dev_key = xiangqix_engine::derive_dev_key();
        let raw_book = xiangqix_engine::OpeningBook::init_builtin().to_binary_bytes();
        let pack_book = xiangqix_engine::pack_asset(
            xiangqix_engine::PackAssetKind::Book,
            xiangqix_engine::KEY_ID_DEV,
            &dev_key,
            &[5u8; 12],
            &raw_book,
        );
        let (kid, shards) =
            verify_xqpack_bytes(&pack_book, "book", |id| resolve_pack_key(None, id))
                .expect("dev book pack");
        assert_eq!(kid, xiangqix_engine::KEY_ID_DEV);
        assert_eq!(shards, None);

        // Kind mismatch rejected before unpack
        assert!(verify_xqpack_bytes(&pack_book, "nnue", |id| resolve_pack_key(None, id)).is_err());

        // Multi-shard XQTBB001 bundle reports exact shard count
        let dir = std::env::temp_dir().join(format!(
            "xq_bundle_verify_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        let pos1 =
            xiangqix_engine::Position::from_fen("3ak4/9/9/9/9/9/9/9/9/3K4R w - - 0 1").unwrap();
        let mut m1 = std::collections::BTreeMap::new();
        m1.insert(pos1.hash, (xiangqix_engine::TbWdl::Win, Some(1), None));
        let pos2 =
            xiangqix_engine::Position::from_fen("4k4/9/9/9/9/9/9/9/9/3K4R w - - 0 1").unwrap();
        let mut m2 = std::collections::BTreeMap::new();
        m2.insert(pos2.hash, (xiangqix_engine::TbWdl::Win, Some(2), None));
        fs::write(
            dir.join("s1.xqtb"),
            xiangqix_engine::Tablebase::encode_entries(&m1),
        )
        .unwrap();
        fs::write(
            dir.join("s2.xqtb"),
            xiangqix_engine::Tablebase::encode_entries(&m2),
        )
        .unwrap();
        let (bundle, cnt) = xiangqix_engine::Tablebase::pack_bundle_from_dir(&dir).unwrap();
        assert_eq!(cnt, 2);
        let pack_tb = xiangqix_engine::pack_asset(
            xiangqix_engine::PackAssetKind::Tablebase,
            xiangqix_engine::KEY_ID_DEV,
            &dev_key,
            &[6u8; 12],
            &bundle,
        );
        let (_, tb_shards) =
            verify_xqpack_bytes(&pack_tb, "tablebase", |id| resolve_pack_key(None, id))
                .expect("dev tb bundle");
        assert_eq!(tb_shards, Some(2));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn path_within_root_rejects_escape() {
        let dir = std::env::temp_dir().join(format!(
            "xq_root_guard_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let root = dir.join("assets");
        let inside = root.join("books").join("a.xqpack");
        let outside = dir.join("outside.txt");
        fs::create_dir_all(inside.parent().unwrap()).unwrap();
        fs::write(&inside, b"ok").unwrap();
        fs::write(&outside, b"no").unwrap();

        assert!(is_path_within_root(&inside, &root));
        assert!(!is_path_within_root(&root, &root));
        assert!(!is_path_within_root(&outside, &root));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn fallback_catalog_exposes_pinned_tablebase_pack_when_unbundled() {
        assert!(fallback_catalog_entries(true).is_empty());
        let entries = fallback_catalog_entries(false);
        assert_eq!(entries.len(), 1);
        let tb = &entries[0];
        assert_eq!(tb.id, OFFICIAL_TABLEBASE_ASSET_ID);
        assert_eq!(tb.kind, "tablebase");
        assert_eq!(tb.format, "xqpack");
        assert_eq!(tb.size, 45_493_268);
        assert_eq!(tb.shard_count, Some(25));
        assert!(tb
            .urls
            .first()
            .is_some_and(|u| u.starts_with("https://api.xiangqix.com/v1/download/")));
    }

    #[test]
    fn legacy_official_tb_lock_migrates_without_redownload() {
        let mut lock = AssetLockFile {
            brand: "xiangqix.com".to_string(),
            active_nnue_id: None,
            active_book_id: None,
            active_tablebase_id: Some(LEGACY_OFFICIAL_TABLEBASE_ASSET_ID.to_string()),
            tablebase_auto_disabled: false,
            last_auto_check_at: None,
            installed: vec![InstalledAssetRecord {
                id: LEGACY_OFFICIAL_TABLEBASE_ASSET_ID.to_string(),
                name: "官方残局库 v7".to_string(),
                kind: "tablebase".to_string(),
                channel: "base".to_string(),
                version: "7.0.0".to_string(),
                format: "xqpack".to_string(),
                sha256: "746accf7883c2a0bd10e02cb5cef8d14057ff7e95b7c6ebf2f582a379cf2789e"
                    .to_string(),
                size: 45_493_268,
                path: "/tmp/xiangqix-tb-v7-dlc.xqpack".to_string(),
                key_id: Some(1),
                shard_count: Some(25),
            }],
        };

        normalize_legacy_official_tb_lock(&mut lock);
        assert_eq!(
            lock.active_tablebase_id.as_deref(),
            Some(OFFICIAL_TABLEBASE_ASSET_ID)
        );
        assert_eq!(lock.installed.len(), 1);
        assert_eq!(lock.installed[0].id, OFFICIAL_TABLEBASE_ASSET_ID);
        assert_eq!(lock.installed[0].path, "/tmp/xiangqix-tb-v7-dlc.xqpack");
        assert!(is_official_tablebase_id(OFFICIAL_TABLEBASE_ASSET_ID));
        assert!(is_official_tablebase_id(LEGACY_OFFICIAL_TABLEBASE_ASSET_ID));
    }

    #[test]
    fn bundled_sha256_dedup_matches_case_insensitively() {
        let sha = "3cd74174d4ec84f3593579bd59ef8400ae0801020747ad6ed6fbd32d2c1aa134";
        let bundled = vec![("nnue", sha.to_string())];
        assert!(matches_bundled_sha256(
            &bundled,
            "nnue",
            &sha.to_ascii_uppercase()
        ));
        assert!(!matches_bundled_sha256(&bundled, "book", sha));
        assert!(!matches_bundled_sha256(&bundled, "nnue", "short"));
    }
}
