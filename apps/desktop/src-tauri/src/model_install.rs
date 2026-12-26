//! On-demand AI vision model catalog, Ed25519 manifest signature verification,
//! SHA-256 download verification, and local installation management.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::download::{download_file_with_progress, fetch_text, verify_sha256};
use crate::link::LinkState;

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

pub const DEFAULT_MANIFEST_PRIMARY: &str =
    "https://api.xiangqix.com/v1/download/models/manifest.json";

/// Official XiangqiX release signing public key (Ed25519, hex-encoded 32 bytes).
/// Private key is kept offline on release signing infrastructure; never in repo.
pub const XIANGQIX_MODEL_PUBKEY_HEX: &str =
    "3d49e9fb43ca32b9351af544bae5b0931f5d1bbd67eec0724344ccba76219899";

/// Tracks model IDs currently being downloaded/verified so concurrent clicks on the
/// same model cannot race on the `.download` temporary file or `manifest.lock.json`.
static IN_FLIGHT_MODELS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
static VISION_AUTO_ENSURE_RUNNING: AtomicBool = AtomicBool::new(false);

struct ResetAtomicGuard(&'static AtomicBool);

impl Drop for ResetAtomicGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

fn in_flight_models() -> &'static Mutex<HashSet<String>> {
    IN_FLIGHT_MODELS.get_or_init(|| Mutex::new(HashSet::new()))
}

struct ModelInstallGuard {
    model_id: String,
}

impl Drop for ModelInstallGuard {
    fn drop(&mut self) {
        if let Ok(mut set) = in_flight_models().lock() {
            set.remove(&self.model_id);
        }
    }
}

fn acquire_model_install_guard(model_id: &str) -> Result<ModelInstallGuard, String> {
    let mut set = in_flight_models()
        .lock()
        .map_err(|_| "模型下载状态锁异常".to_string())?;
    if !set.insert(model_id.to_string()) {
        return Err("该模型正在下载或校验中，请稍候".to_string());
    }
    Ok(ModelInstallGuard {
        model_id: model_id.to_string(),
    })
}

fn verify_model_loadable(path: &Path, id: &str, task: &str, input: usize) -> Result<(), String> {
    #[cfg(feature = "ai")]
    {
        match task {
            "board_corner_loc" => xq_link_vision::board_loc_ai::TractBoardCornerLocator::load_onnx(
                path,
                id.to_string(),
                input,
            )
            .map(|_| ())
            .map_err(|e| format!("定位模型加载预检失败：{e}")),
            "board_grid_cls" => xq_link_vision::board_grid_ai::TractBoardGridRecognizer::load_onnx(
                path,
                id.to_string(),
                input,
            )
            .map(|_| ())
            .map_err(|e| format!("全盘识别模型加载预检失败：{e}")),
            "piece_cell_cls" => xq_link_vision::cell_classifier::TractCellClassifier::load_onnx(
                path,
                id.to_string(),
                input,
            )
            .map(|_| ())
            .map_err(|e| format!("模型加载预检失败：{e}")),
            _ => xq_link_vision::detector::TractYoloDetector::load_onnx(
                path,
                id.to_string(),
                input,
                0.35,
            )
            .map(|_| ())
            .map_err(|e| format!("模型加载预检失败：{e}")),
        }
    }
    #[cfg(not(feature = "ai"))]
    {
        let _ = (path, id, task, input);
        Ok(())
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ModelCatalogEntry {
    pub id: String,
    pub name: String,
    pub task: String,
    pub classes: u32,
    pub input: usize,
    pub format: String,
    pub license: String,
    pub size: u64,
    pub sha256: String,
    pub urls: Vec<String>,
    pub min_app: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignedModelManifest {
    pub schema: u32,
    pub brand: String,
    pub asset_license: String,
    pub models: Vec<ModelCatalogEntry>,
    pub signature_hex: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelLockFile {
    pub brand: String,
    pub active_model_id: Option<String>,
    #[serde(default)]
    pub active_loc_model_id: Option<String>,
    #[serde(default)]
    pub active_grid_model_id: Option<String>,
    #[serde(default)]
    pub auto_download_disabled: bool,
    #[serde(default)]
    pub last_auto_check_at: Option<u64>,
    pub installed: Vec<InstalledModelRecord>,
}

impl ModelLockFile {
    pub fn is_model_active(&self, id: &str) -> bool {
        self.active_model_id.as_deref() == Some(id)
            || self.active_loc_model_id.as_deref() == Some(id)
            || self.active_grid_model_id.as_deref() == Some(id)
    }

    pub fn activate_record(&mut self, id: String, task: &str) {
        match task {
            "board_corner_loc" => self.active_loc_model_id = Some(id),
            "board_grid_cls" => self.active_grid_model_id = Some(id),
            _ => self.active_model_id = Some(id),
        }
    }

    pub fn deactivate_record(&mut self, id: &str) {
        if self.active_model_id.as_deref() == Some(id) {
            self.active_model_id = None;
        }
        if self.active_loc_model_id.as_deref() == Some(id) {
            self.active_loc_model_id = None;
        }
        if self.active_grid_model_id.as_deref() == Some(id) {
            self.active_grid_model_id = None;
        }
    }

    pub fn prune_missing_active(&mut self) {
        let exists = |id: &str| self.installed.iter().any(|r| r.id == id);
        if let Some(ref id) = self.active_model_id {
            if !exists(id) {
                self.active_model_id = self
                    .installed
                    .iter()
                    .find(|r| r.task != "board_corner_loc" && r.task != "board_grid_cls")
                    .map(|r| r.id.clone());
            }
        }
        if let Some(ref id) = self.active_loc_model_id {
            if !exists(id) {
                self.active_loc_model_id = self
                    .installed
                    .iter()
                    .find(|r| r.task == "board_corner_loc")
                    .map(|r| r.id.clone());
            }
        }
        if let Some(ref id) = self.active_grid_model_id {
            if !exists(id) {
                self.active_grid_model_id = self
                    .installed
                    .iter()
                    .find(|r| r.task == "board_grid_cls")
                    .map(|r| r.id.clone());
            }
        }
    }

    pub fn resolve_active_specs(&self) -> Vec<ActiveModelSpec> {
        let mut specs = Vec::new();
        for active_id in [
            self.active_loc_model_id.as_deref(),
            self.active_grid_model_id.as_deref(),
            self.active_model_id.as_deref(),
        ]
        .into_iter()
        .flatten()
        {
            if let Some(rec) = self.installed.iter().find(|r| r.id == active_id) {
                let p = PathBuf::from(&rec.path);
                if p.is_file() && !specs.iter().any(|s: &ActiveModelSpec| s.id == rec.id) {
                    specs.push(ActiveModelSpec {
                        id: rec.id.clone(),
                        task: rec.task.clone(),
                        path: p,
                        input: rec.input,
                    });
                }
            }
        }
        specs
    }
}

fn default_model_task() -> String {
    "piece_board_det".to_string()
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledModelRecord {
    pub id: String,
    pub name: String,
    #[serde(default = "default_model_task")]
    pub task: String,
    pub input: usize,
    pub sha256: String,
    pub path: String,
    pub watermark_verified: bool,
}

#[derive(Clone, Debug)]
pub struct ActiveModelSpec {
    pub id: String,
    pub task: String,
    pub path: PathBuf,
    pub input: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelCatalogItemDto {
    pub id: String,
    pub name: String,
    pub task: String,
    pub input: usize,
    pub license: String,
    pub size: u64,
    pub installed: bool,
    pub active: bool,
    pub local_path: Option<String>,
    pub source_note: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInstallProgress {
    pub model_id: String,
    pub phase: String,
    pub message: String,
    pub loaded: u64,
    pub total: u64,
}

fn emit_progress(app: &AppHandle, model_id: &str, phase: &str, msg: &str, loaded: u64, total: u64) {
    let _ = app.emit(
        "link://model-progress",
        ModelInstallProgress {
            model_id: model_id.to_string(),
            phase: phase.to_string(),
            message: msg.to_string(),
            loaded,
            total,
        },
    );
}

pub fn models_root(app: &AppHandle) -> Result<PathBuf, String> {
    let data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法解析应用数据目录：{e}"))?;
    Ok(data.join("link").join("models"))
}

fn lock_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(models_root(app)?.join("manifest.lock.json"))
}

pub fn load_lock(app: &AppHandle) -> Result<ModelLockFile, String> {
    let path = lock_path(app)?;
    if !path.exists() {
        return Ok(ModelLockFile {
            brand: "xiangqix.com".to_string(),
            active_model_id: None,
            active_loc_model_id: None,
            active_grid_model_id: None,
            auto_download_disabled: false,
            last_auto_check_at: None,
            installed: Vec::new(),
        });
    }
    let text = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let mut lock: ModelLockFile = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    lock.installed.retain(|rec| Path::new(&rec.path).is_file());
    lock.prune_missing_active();
    Ok(lock)
}

fn save_lock(app: &AppHandle, lock: &ModelLockFile) -> Result<(), String> {
    let path = lock_path(app)?;
    let json = serde_json::to_string_pretty(lock).map_err(|e| e.to_string())?;
    crate::download::atomic_write_bytes(&path, json.as_bytes())
}

pub fn resolve_active_model_specs(app: &AppHandle) -> Vec<ActiveModelSpec> {
    load_lock(app)
        .map(|lock| lock.resolve_active_specs())
        .unwrap_or_default()
}

pub fn resolve_active_model_spec(app: &AppHandle) -> Option<ActiveModelSpec> {
    resolve_active_model_specs(app).into_iter().next()
}

#[allow(dead_code)]
pub fn resolve_active_model(app: &AppHandle) -> Option<(String, PathBuf, usize)> {
    resolve_active_model_spec(app).map(|s| (s.id, s.path, s.input))
}

pub fn canonical_manifest_payload(manifest: &SignedModelManifest) -> Result<Vec<u8>, String> {
    let models_json = serde_json::to_string(&manifest.models).map_err(|e| e.to_string())?;
    Ok(format!(
        "xq-manifest-v1:{}:{}:{}:{}",
        manifest.schema, manifest.brand, manifest.asset_license, models_json
    )
    .into_bytes())
}

pub fn verify_manifest_signature(
    manifest: &SignedModelManifest,
    pubkey_bytes: &[u8; 32],
) -> Result<(), String> {
    if manifest.brand != "xiangqix.com" {
        return Err("模型清单品牌标记无效（非 xiangqix.com 官方来源）".into());
    }
    if manifest.asset_license != "XiangqiX-Asset-1.0" {
        return Err("模型清单资产许可字段无效".into());
    }
    let sig_bytes = decode_hex(&manifest.signature_hex)?;
    if sig_bytes.len() != 64 {
        return Err("模型清单 Ed25519 签名长度错误".into());
    }
    let mut sig_arr = [0u8; 64];
    sig_arr.copy_from_slice(&sig_bytes);
    let sig = Signature::from_bytes(&sig_arr);
    let vk =
        VerifyingKey::from_bytes(pubkey_bytes).map_err(|e| format!("无效 Ed25519 公钥：{e}"))?;
    let payload = canonical_manifest_payload(manifest)?;
    vk.verify(&payload, &sig)
        .map_err(|_| "模型清单 Ed25519 签名校验未通过，已拒绝加载以防篡改".to_string())
}

fn default_pubkey_bytes() -> Result<[u8; 32], String> {
    let v = decode_hex(XIANGQIX_MODEL_PUBKEY_HEX)?;
    let arr: [u8; 32] = v
        .try_into()
        .map_err(|_| "embedded public key length invalid".to_string())?;
    Ok(arr)
}

fn builtin_placeholder_entries() -> Vec<ModelCatalogEntry> {
    vec![
        ModelCatalogEntry {
            id: "xq-board-loc-320-v2".to_string(),
            name: "象棋X 双半盘定位模型 v2".to_string(),
            task: "board_corner_loc".to_string(),
            classes: 15,
            input: 320,
            format: "onnx".to_string(),
            license: "XiangqiX-Asset-1.0".to_string(),
            size: 565_433,
            sha256: String::new(),
            urls: vec![
                "https://api.xiangqix.com/v1/download/models/xq-board-loc-320-v2.onnx".to_string(),
            ],
            min_app: "1.0.0".to_string(),
        },
        ModelCatalogEntry {
            id: "xq-board-grid-64-v2".to_string(),
            name: "象棋X 全盘上下文识别模型 v2".to_string(),
            task: "board_grid_cls".to_string(),
            classes: 15,
            input: 64,
            format: "onnx".to_string(),
            license: "XiangqiX-Asset-1.0".to_string(),
            size: 1_809_834,
            sha256: String::new(),
            urls: vec![
                "https://api.xiangqix.com/v1/download/models/xq-board-grid-64-v2.onnx".to_string(),
            ],
            min_app: "1.0.0".to_string(),
        },
    ]
}

fn fetch_signed_manifest(mirror_url: Option<&str>) -> Result<SignedModelManifest, String> {
    let mut candidates: Vec<String> = Vec::new();
    if let Some(m) = mirror_url {
        let trimmed = m.trim();
        if !trimmed.is_empty() {
            // 官方 OSS 镜像地址统一改写为内网代理，禁止客户端直连 OSS 公网。
            let normalized =
                crate::oss_proxy::rewrite_to_proxy(trimmed).unwrap_or_else(|| trimmed.to_string());
            xq_cloudbook::validate_http_endpoint(&normalized)
                .map_err(|e| format!("模型镜像地址无效：{e}"))?;
            candidates.push(normalized);
        }
    }
    candidates.push(DEFAULT_MANIFEST_PRIMARY.to_string());

    let pubkey = default_pubkey_bytes()?;
    let mut last_err = String::from("未能获取模型清单");
    for url in candidates {
        match fetch_text(&url, 12) {
            Ok(raw) => match serde_json::from_str::<SignedModelManifest>(&raw) {
                Ok(manifest) => match verify_manifest_signature(&manifest, &pubkey) {
                    Ok(()) => return Ok(manifest),
                    Err(e) => last_err = e,
                },
                Err(e) => last_err = format!("解析清单失败：{e}"),
            },
            Err(e) => last_err = e,
        }
    }
    Err(last_err)
}

fn check_onnx_watermark(path: &Path) -> bool {
    let Ok(bytes) = fs::read(path) else {
        return false;
    };
    bytes
        .windows(b"xiangqix.com".len())
        .any(|w| w == b"xiangqix.com")
}

#[tauri::command]
pub async fn model_list_catalog(
    app: AppHandle,
    link_state: State<'_, LinkState>,
    refresh_remote: Option<bool>,
) -> Result<Vec<ModelCatalogItemDto>, String> {
    let mirror = link_state.get_config(&app)?.advanced.model_mirror_url;
    let do_remote = refresh_remote.unwrap_or(false);

    let (entries, source_note) = if do_remote {
        let mirror_clone = mirror.clone();
        match tauri::async_runtime::spawn_blocking(move || {
            fetch_signed_manifest(mirror_clone.as_deref())
        })
        .await
        .map_err(|e| e.to_string())?
        {
            Ok(m) => (m.models, "官方清单".to_string()),
            Err(_err) => (
                builtin_placeholder_entries(),
                "未联网 · 默认模板识别已可用".to_string(),
            ),
        }
    } else {
        (
            builtin_placeholder_entries(),
            "按需下载 · 一般棋盘可不装".to_string(),
        )
    };
    let lock = load_lock(&app)?;

    let mut seen_ids = HashSet::with_capacity(entries.len());
    let mut out = Vec::with_capacity(entries.len() + lock.installed.len());
    for entry in entries {
        seen_ids.insert(entry.id.clone());
        let inst = lock.installed.iter().find(|r| r.id == entry.id);
        out.push(ModelCatalogItemDto {
            id: entry.id.clone(),
            name: entry.name,
            task: entry.task,
            input: entry.input,
            license: entry.license,
            size: entry.size,
            installed: inst.is_some(),
            active: lock.is_model_active(&entry.id),
            local_path: inst.map(|r| r.path.clone()),
            source_note: source_note.clone(),
        });
    }
    for rec in &lock.installed {
        if seen_ids.contains(&rec.id) {
            continue;
        }
        let size = fs::metadata(&rec.path).map(|m| m.len()).unwrap_or(0);
        out.push(ModelCatalogItemDto {
            id: rec.id.clone(),
            name: rec.name.clone(),
            task: rec.task.clone(),
            input: rec.input,
            license: "XiangqiX-Asset-1.0".to_string(),
            size,
            installed: true,
            active: lock.is_model_active(&rec.id),
            local_path: Some(rec.path.clone()),
            source_note: "本地已安装".to_string(),
        });
    }
    Ok(out)
}

fn validate_model_id(model_id: &str) -> Result<(), String> {
    if model_id.is_empty()
        || model_id.len() > 64
        || !model_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(format!("非法模型标识：{model_id}"));
    }
    Ok(())
}

fn install_model_entry_blocking(
    app: &AppHandle,
    entry: &ModelCatalogEntry,
) -> Result<ModelCatalogItemDto, String> {
    let root_dir = models_root(app)?;
    validate_model_id(&entry.id)?;
    let root = root_dir.join(&entry.id);
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let tmp_path = root.join("model.onnx.download");
    let final_path = root.join("model.onnx");

    let download_urls = crate::oss_proxy::resolve_download_urls(&entry.urls);
    if download_urls.is_empty() {
        return Err("模型清单未提供安全的下载地址".into());
    }

    let mut downloaded = false;
    let mut last_err = String::from("无可用下载地址");
    for url in &download_urls {
        match download_file_with_progress(url, &tmp_path, 300, |loaded, total| {
            emit_progress(
                app,
                &entry.id,
                "download",
                "正在下载识别模型…",
                loaded,
                total,
            );
        }) {
            Ok(_) => {
                downloaded = true;
                break;
            }
            Err(e) => last_err = e,
        }
    }
    if !downloaded {
        let _ = fs::remove_file(&tmp_path);
        return Err(last_err);
    }

    emit_progress(
        app,
        &entry.id,
        "verify",
        "正在校验 SHA-256 与版权水印…",
        0,
        1,
    );
    if entry.sha256.trim().is_empty() {
        let _ = fs::remove_file(&tmp_path);
        return Err("模型清单缺少 SHA-256，已拒绝安装".to_string());
    }
    if let Err(e) = verify_sha256(&tmp_path, &entry.sha256) {
        let _ = fs::remove_file(&tmp_path);
        return Err(e);
    }
    let watermark_verified = check_onnx_watermark(&tmp_path);
    if !watermark_verified {
        let _ = fs::remove_file(&tmp_path);
        return Err("模型文件缺少 xiangqix.com 官方版权水印，已拒绝安装".to_string());
    }

    emit_progress(app, &entry.id, "load_verify", "正在验证模型可加载性…", 0, 1);
    if let Err(e) = verify_model_loadable(&tmp_path, &entry.id, &entry.task, entry.input) {
        let _ = fs::remove_file(&tmp_path);
        return Err(e);
    }

    crate::download::replace_file_atomic(&tmp_path, &final_path)?;

    let mut lock = load_lock(app)?;
    lock.brand = "xiangqix.com".to_string();
    lock.auto_download_disabled = false;
    lock.installed.retain(|r| r.id != entry.id);
    lock.installed.push(InstalledModelRecord {
        id: entry.id.clone(),
        name: entry.name.clone(),
        task: entry.task.clone(),
        input: entry.input,
        sha256: entry.sha256.clone(),
        path: final_path.display().to_string(),
        watermark_verified,
    });
    lock.activate_record(entry.id.clone(), &entry.task);
    save_lock(app, &lock)?;
    emit_progress(app, &entry.id, "ready", "模型安装完成", 1, 1);

    Ok(ModelCatalogItemDto {
        id: entry.id.clone(),
        name: entry.name.clone(),
        task: entry.task.clone(),
        input: entry.input,
        license: entry.license.clone(),
        size: entry.size,
        installed: true,
        active: true,
        local_path: Some(final_path.display().to_string()),
        source_note: "已安装".to_string(),
    })
}

/// Silently ensures official AI vision models (~2.2 MB total) are downloaded and verified
/// in the background after startup, mirroring `asset_catalog::spawn_background_tablebase_ensure`.
/// Respects explicit user uninstall (`auto_download_disabled`) and skips intact local copies
/// matching the signed manifest SHA-256.
pub fn spawn_background_vision_models_ensure(app: AppHandle, link_state: LinkState) {
    if VISION_AUTO_ENSURE_RUNNING.swap(true, Ordering::AcqRel) {
        return;
    }
    let spawn_res = std::thread::Builder::new()
        .name("xq-vision-ensure".to_string())
        .spawn(move || {
            let _guard = ResetAtomicGuard(&VISION_AUTO_ENSURE_RUNNING);
            // Stagger slightly after startup & tablebase ensure (2s) to avoid startup contention.
            std::thread::sleep(Duration::from_secs(3));

            if let Ok(lock) = load_lock(&app) {
                if lock.auto_download_disabled {
                    return;
                }
                if lock.resolve_active_specs().len() >= 2
                    && is_within_auto_check_cooldown(lock.last_auto_check_at)
                {
                    return;
                }
            }

            let mirror = link_state
                .get_config(&app)
                .ok()
                .and_then(|c| c.advanced.model_mirror_url);
            let manifest = match fetch_signed_manifest(mirror.as_deref()) {
                Ok(m) => m,
                Err(e) => {
                    eprintln!("xiangqix background vision manifest deferred: {e}");
                    return;
                }
            };

            let mut any_installed = false;
            let mut all_ok = true;
            for entry in &manifest.models {
                if let Ok(lock) = load_lock(&app) {
                    if lock.auto_download_disabled {
                        return;
                    }
                    let already_valid = lock.installed.iter().any(|r| {
                        r.id == entry.id
                            && r.sha256.eq_ignore_ascii_case(entry.sha256.trim())
                            && Path::new(&r.path).is_file()
                            && verify_sha256(Path::new(&r.path), &entry.sha256).is_ok()
                    });
                    if already_valid {
                        continue;
                    }
                }

                let Ok(_model_guard) = acquire_model_install_guard(&entry.id) else {
                    all_ok = false;
                    continue;
                };
                match install_model_entry_blocking(&app, entry) {
                    Ok(_) => {
                        eprintln!("xiangqix background vision model ready: {}", entry.id);
                        any_installed = true;
                    }
                    Err(e) => {
                        all_ok = false;
                        eprintln!(
                            "xiangqix background vision model {} deferred: {e}",
                            entry.id
                        );
                        emit_progress(&app, &entry.id, "error", &e, 0, 1);
                    }
                }
            }

            if all_ok {
                if let Ok(mut lock) = load_lock(&app) {
                    lock.last_auto_check_at = Some(now_unix_secs());
                    let _ = save_lock(&app, &lock);
                }
            }

            if any_installed {
                let _ = link_state.reload_active_detector(&app);
            }
        });
    if spawn_res.is_err() {
        VISION_AUTO_ENSURE_RUNNING.store(false, Ordering::Release);
    }
}

#[tauri::command]
pub async fn model_install(
    app: AppHandle,
    link_state: State<'_, LinkState>,
    model_id: String,
) -> Result<ModelCatalogItemDto, String> {
    validate_model_id(&model_id)?;
    let guard = acquire_model_install_guard(&model_id)?;
    let link_state_owned = link_state.inner().clone();
    let app2 = app.clone();
    let id2 = model_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        let mirror = link_state_owned
            .get_config(&app2)?
            .advanced
            .model_mirror_url;
        let run = || -> Result<ModelCatalogItemDto, String> {
            emit_progress(&app2, &id2, "manifest", "正在获取并验签模型清单…", 0, 1);
            let manifest = fetch_signed_manifest(mirror.as_deref())?;
            let entry = manifest
                .models
                .into_iter()
                .find(|m| m.id == id2)
                .ok_or_else(|| format!("清单中未找到模型 {id2}"))?;

            install_model_entry_blocking(&app2, &entry)
        };

        let res = run();
        if let Err(ref e) = res {
            emit_progress(&app2, &id2, "error", e, 0, 1);
        } else {
            let _ = link_state_owned.reload_active_detector(&app2);
        }
        res
    })
    .await
    .map_err(|e| format!("模型安装任务失败：{e}"))?
}

#[tauri::command]
pub async fn model_uninstall(
    app: AppHandle,
    link_state: State<'_, LinkState>,
    model_id: String,
) -> Result<(), String> {
    let link_state = link_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        validate_model_id(&model_id)?;
        let _guard = acquire_model_install_guard(&model_id)?;
        let root = models_root(&app)?;
        let dir = root.join(&model_id);
        if dir.parent() != Some(root.as_path()) {
            return Err(format!("非法模型路径：{model_id}"));
        }
        if dir.exists() {
            fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
        }
        let mut lock = load_lock(&app)?;
        lock.installed.retain(|r| r.id != model_id);
        if lock.active_model_id.as_deref() == Some(model_id.as_str()) {
            lock.active_model_id = None;
        }
        if lock.active_loc_model_id.as_deref() == Some(model_id.as_str()) {
            lock.active_loc_model_id = None;
        }
        if lock.active_grid_model_id.as_deref() == Some(model_id.as_str()) {
            lock.active_grid_model_id = None;
        }
        lock.auto_download_disabled = true;
        lock.prune_missing_active();
        save_lock(&app, &lock)?;
        link_state.reload_active_detector(&app);
        Ok(())
    })
    .await
    .map_err(|e| format!("卸载模型任务失败：{e}"))?
}

#[tauri::command]
pub async fn model_set_active(
    app: AppHandle,
    link_state: State<'_, LinkState>,
    model_id: Option<String>,
    active: Option<bool>,
) -> Result<(), String> {
    let link_state = link_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(id) = &model_id {
            validate_model_id(id)?;
        }
        let mut lock = load_lock(&app)?;
        let prev_active = (
            lock.active_model_id.clone(),
            lock.active_loc_model_id.clone(),
            lock.active_grid_model_id.clone(),
        );
        match (model_id.as_deref(), active) {
            (Some(id), Some(false)) => {
                lock.deactivate_record(id);
            }
            (Some(id), _) => {
                let rec = lock
                    .installed
                    .iter()
                    .find(|r| r.id == id)
                    .ok_or_else(|| format!("模型 {id} 尚未安装"))?;
                let task = rec.task.clone();
                lock.activate_record(id.to_string(), &task);
            }
            (None, _) => {
                lock.active_model_id = None;
                lock.active_loc_model_id = None;
                lock.active_grid_model_id = None;
            }
        }
        save_lock(&app, &lock)?;
        if let Some(warn) = link_state.reload_active_detector(&app) {
            lock.active_model_id = prev_active.0;
            lock.active_loc_model_id = prev_active.1;
            lock.active_grid_model_id = prev_active.2;
            let _ = save_lock(&app, &lock);
            let _ = link_state.reload_active_detector(&app);
            return Err(warn);
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("切换模型任务失败：{e}"))?
}

fn decode_hex(s: &str) -> Result<Vec<u8>, String> {
    let s = s.trim();
    if s.len() % 2 != 0 {
        return Err("hex string length must be even".into());
    }
    let mut out = Vec::with_capacity(s.len() / 2);
    for i in (0..s.len()).step_by(2) {
        let byte =
            u8::from_str_radix(&s[i..i + 2], 16).map_err(|_| "invalid hex byte".to_string())?;
        out.push(byte);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    fn to_hex(bytes: &[u8]) -> String {
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }

    #[test]
    fn ed25519_manifest_verification_accepts_valid_and_rejects_tamper() {
        let sk_bytes = [7u8; 32];
        let sk = SigningKey::from_bytes(&sk_bytes);
        let pk_bytes = sk.verifying_key().to_bytes();

        let mut manifest = SignedModelManifest {
            schema: 1,
            brand: "xiangqix.com".to_string(),
            asset_license: "XiangqiX-Asset-1.0".to_string(),
            models: builtin_placeholder_entries(),
            signature_hex: String::new(),
        };
        let payload = canonical_manifest_payload(&manifest).unwrap();
        let sig = sk.sign(&payload);
        manifest.signature_hex = to_hex(&sig.to_bytes());

        assert!(verify_manifest_signature(&manifest, &pk_bytes).is_ok());

        let mut tampered = manifest.clone();
        tampered.models[0].urls[0] = "https://evil.example.com/bad.onnx".to_string();
        assert!(verify_manifest_signature(&tampered, &pk_bytes).is_err());

        let mut wrong_brand = manifest.clone();
        wrong_brand.brand = "other.example.com".to_string();
        assert!(verify_manifest_signature(&wrong_brand, &pk_bytes).is_err());
    }

    #[test]
    fn builtin_placeholder_matches_vision_v2_dual_models() {
        let entries = builtin_placeholder_entries();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].id, "xq-board-loc-320-v2");
        assert_eq!(entries[0].task, "board_corner_loc");
        assert_eq!(entries[0].classes, 15);
        assert_eq!(entries[0].input, 320);
        assert_eq!(entries[1].id, "xq-board-grid-64-v2");
        assert_eq!(entries[1].task, "board_grid_cls");
        assert_eq!(entries[1].classes, 15);
        assert_eq!(entries[1].input, 64);
    }

    #[test]
    fn in_flight_model_guard_blocks_concurrent_install_and_releases_on_drop() {
        let id = "test-model-guard-v1";
        let g1 = acquire_model_install_guard(id).expect("first acquire should succeed");
        assert!(
            acquire_model_install_guard(id).is_err(),
            "second concurrent acquire should be rejected"
        );
        drop(g1);
        let g2 = acquire_model_install_guard(id).expect("acquire after drop should succeed");
        drop(g2);
    }

    #[test]
    fn dual_model_lock_activates_loc_and_grid_simultaneously() {
        let tmp = std::env::temp_dir().join("xq_model_lock_dual_test");
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        let p_loc = tmp.join("loc.onnx");
        let p_grid = tmp.join("grid.onnx");
        fs::write(&p_loc, b"loc").unwrap();
        fs::write(&p_grid, b"grid").unwrap();

        let mut lock = ModelLockFile::default();
        lock.installed.push(InstalledModelRecord {
            id: "xq-board-loc-320-v2".into(),
            name: "loc".into(),
            task: "board_corner_loc".into(),
            input: 320,
            sha256: "a".into(),
            path: p_loc.display().to_string(),
            watermark_verified: true,
        });
        lock.installed.push(InstalledModelRecord {
            id: "xq-board-grid-64-v2".into(),
            name: "grid".into(),
            task: "board_grid_cls".into(),
            input: 64,
            sha256: "b".into(),
            path: p_grid.display().to_string(),
            watermark_verified: true,
        });
        lock.activate_record("xq-board-loc-320-v2".into(), "board_corner_loc");
        lock.activate_record("xq-board-grid-64-v2".into(), "board_grid_cls");
        assert!(lock.is_model_active("xq-board-loc-320-v2"));
        assert!(lock.is_model_active("xq-board-grid-64-v2"));
        let specs = lock.resolve_active_specs();
        assert_eq!(specs.len(), 2);
        assert_eq!(specs[0].task, "board_corner_loc");
        assert_eq!(specs[1].task, "board_grid_cls");
        lock.deactivate_record("xq-board-loc-320-v2");
        assert!(!lock.is_model_active("xq-board-loc-320-v2"));
        assert!(lock.is_model_active("xq-board-grid-64-v2"));
        let _ = fs::remove_dir_all(&tmp);
    }
}
