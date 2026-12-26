//! App version + lightweight update check + open external URLs.
//!
//! Product link placeholders — keep in sync with `apps/desktop/src/productLinks.ts`.
//! Fill these in when the official site / support / download / manifest are ready.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::UpdaterExt;

use crate::download::{download_file_with_progress, verify_sha256};

/// Official website (官网).
const WEBSITE_URL: &str = "https://xiangqix.com";
/// Legal terms & privacy policy URLs — mirrored in `apps/desktop/src/productLinks.ts`.
#[allow(dead_code)]
const TERMS_URL: &str = "https://xiangqix.com/terms";
#[allow(dead_code)]
const PRIVACY_URL: &str = "https://xiangqix.com/privacy";
/// Customer support / 联系客服.
const SUPPORT_URL: &str = "";
/// Fallback download page when the manifest has no `downloadUrl`.
const DOWNLOAD_URL: &str = "https://xiangqix.com";
/// Remote version.json for update checks（经 server 内网代理，禁止直连 OSS 公网）.
const UPDATE_MANIFEST_URL: &str = "https://api.xiangqix.com/v1/download/version.json";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductLinksDto {
    pub website_url: String,
    pub support_url: String,
    pub download_url: String,
    pub update_manifest_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckDto {
    pub current: String,
    pub latest: Option<String>,
    pub has_update: bool,
    pub download_url: Option<String>,
    /// SHA-256 of the platform installer from version.json (hex, lower case).
    pub sha256: Option<String>,
    pub notes: Option<String>,
    /// `ok` | `up_to_date` | `unconfigured` | `error`
    pub status: String,
    pub message: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PlatformDownloads {
    #[serde(default)]
    macos: Option<String>,
    #[serde(default)]
    windows: Option<String>,
    #[serde(default)]
    linux: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Sha256Downloads {
    #[serde(default)]
    macos: Option<String>,
    #[serde(default)]
    windows: Option<String>,
    #[serde(default)]
    linux: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ObjectKeys {
    #[serde(default)]
    macos: Option<String>,
    #[serde(default)]
    windows: Option<String>,
    #[serde(default)]
    linux: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateManifest {
    version: String,
    #[serde(default)]
    download_url: Option<String>,
    #[serde(default)]
    platforms: Option<PlatformDownloads>,
    #[serde(default)]
    sha256: Option<Sha256Downloads>,
    #[serde(default)]
    notes: Option<String>,
    /// 内网下载代理 base URL，如 `https://api.xiangqix.com/v1/download`
    #[serde(default)]
    internal_download_base: Option<String>,
    /// 各平台在 OSS 中的 object key（不含 bucket）
    #[serde(default)]
    object_keys: Option<ObjectKeys>,
}

/// Only accept a 64-char hex digest; anything else would silently skip verification.
fn normalize_sha256_hex(value: Option<&str>) -> Option<String> {
    let trimmed = value?.trim().to_ascii_lowercase();
    if trimmed.len() == 64 && trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        Some(trimmed)
    } else {
        None
    }
}

fn manifest_sha256(manifest: &UpdateManifest, platform: &str) -> Option<String> {
    let sums = manifest.sha256.as_ref()?;
    normalize_sha256_hex(match platform {
        "macos" => sums.macos.as_deref(),
        "windows" => sums.windows.as_deref(),
        "linux" => sums.linux.as_deref(),
        _ => None,
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDownloadDto {
    pub version: String,
    pub file_name: String,
    /// Absolute path of the verified installer in the app cache.
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDownloadProgress {
    pub downloaded: u64,
    pub total: u64,
}

pub const UPDATE_PROGRESS_EVENT: &str = "xq-update-download-progress";

fn trim_url(s: &str) -> Option<&str> {
    let t = s.trim();
    if t.is_empty() {
        None
    } else {
        Some(t)
    }
}

fn trim_https_url(s: &str) -> Option<&str> {
    let t = trim_url(s)?;
    if t.starts_with("https://") {
        Some(t)
    } else {
        None
    }
}

fn current_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "linux"
    }
}

fn resolve_manifest_url() -> Option<String> {
    if let Ok(env_url) = std::env::var("XIANGQIX_UPDATE_MANIFEST_URL") {
        if let Some(valid) = trim_https_url(&env_url) {
            return Some(valid.to_string());
        }
    }
    trim_https_url(UPDATE_MANIFEST_URL).map(|s| s.to_string())
}

fn parse_semver(v: &str) -> Option<(u64, u64, u64)> {
    let core = v.trim().trim_start_matches(['v', 'V']);
    let core = core.split(['-', '+']).next().unwrap_or(core);
    let mut parts = core.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next().unwrap_or("0").parse().ok()?;
    let patch = parts.next().unwrap_or("0").parse().ok()?;
    Some((major, minor, patch))
}

fn is_newer(latest: &str, current: &str) -> bool {
    match (parse_semver(latest), parse_semver(current)) {
        (Some(l), Some(c)) => l > c,
        _ => latest.trim() != current.trim() && !latest.trim().is_empty(),
    }
}

fn evaluate_manifest(current: &str, body: &str, platform: &str) -> UpdateCheckDto {
    let manifest: UpdateManifest = match serde_json::from_str(body) {
        Ok(m) => m,
        Err(e) => {
            return UpdateCheckDto {
                current: current.to_string(),
                latest: None,
                has_update: false,
                download_url: None,
                sha256: None,
                notes: None,
                status: "error".into(),
                message: format!("版本清单格式无效：{e}"),
            };
        }
    };

    let latest = manifest.version.trim().to_string();
    if latest.is_empty() {
        return UpdateCheckDto {
            current: current.to_string(),
            latest: None,
            has_update: false,
            download_url: None,
            sha256: None,
            notes: None,
            status: "error".into(),
            message: "版本清单缺少有效版本号".into(),
        };
    }

    // Release notes are shown inline in the update banner; keep them short and
    // strip surrounding whitespace so a long auto-generated changelog cannot
    // blow up the UI. The publisher should send a concise Chinese summary.
    const MAX_NOTES_CHARS: usize = 300;
    let notes = manifest
        .notes
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            if s.chars().count() > MAX_NOTES_CHARS {
                let cut: String = s.chars().take(MAX_NOTES_CHARS).collect();
                format!("{cut}…")
            } else {
                s.to_string()
            }
        });

    let platform_url = manifest
        .platforms
        .as_ref()
        .and_then(|p| match platform {
            "macos" => p.macos.as_deref(),
            "windows" => p.windows.as_deref(),
            "linux" => p.linux.as_deref(),
            _ => None,
        })
        .and_then(crate::oss_proxy::rewrite_dl_url);

    // 优先使用内网代理下载（internal_download_base + object_key），
    // 禁止回退到 OSS 公网直链（避免预算外的外网流出流量）。
    let download = {
        let proxy_url = manifest
            .internal_download_base
            .as_deref()
            .filter(|base| !crate::oss_proxy::is_official_oss_direct_host(base))
            .and_then(|base| {
                let key = manifest
                    .object_keys
                    .as_ref()
                    .and_then(|ok| match platform {
                        "macos" => ok.macos.as_deref(),
                        "windows" => ok.windows.as_deref(),
                        "linux" => ok.linux.as_deref(),
                        _ => None,
                    })?;
                let base = base.trim_end_matches('/');
                let key = key.trim_start_matches('/');
                Some(format!("{base}/{key}"))
            });

        let direct_download = manifest
            .download_url
            .as_deref()
            .and_then(trim_https_url)
            .map(|raw| {
                if crate::oss_proxy::is_official_oss_direct_host(raw) {
                    crate::oss_proxy::rewrite_downloadable_url(raw)
                        .unwrap_or_else(|| raw.to_string())
                } else {
                    raw.to_string()
                }
            });

        proxy_url
            .as_deref()
            .and_then(trim_https_url)
            .or_else(|| platform_url.as_deref().and_then(trim_https_url))
            .or_else(|| direct_download.as_deref().and_then(trim_https_url))
            .or_else(|| trim_https_url(DOWNLOAD_URL))
            .map(str::to_string)
    };
    let hash = manifest_sha256(&manifest, platform);

    let has_update = is_newer(&latest, current);
    if !has_update {
        return UpdateCheckDto {
            current: current.to_string(),
            latest: Some(latest),
            has_update: false,
            download_url: download,
            sha256: hash,
            notes,
            status: "up_to_date".into(),
            message: "已是最新版本".into(),
        };
    }

    let display_ver = if latest.starts_with(['v', 'V']) {
        latest.clone()
    } else {
        format!("v{latest}")
    };

    let message = if download.is_some() {
        format!("发现新版本 {display_ver}")
    } else {
        format!("发现新版本 {display_ver}（下载地址暂未开放）")
    };

    UpdateCheckDto {
        current: current.to_string(),
        latest: Some(latest),
        has_update: true,
        download_url: download,
        sha256: hash,
        notes,
        status: "ok".into(),
        message,
    }
}

fn current_version(app: &AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
pub fn app_get_version(app: AppHandle) -> String {
    current_version(&app)
}

#[tauri::command]
pub fn app_product_links() -> ProductLinksDto {
    ProductLinksDto {
        website_url: WEBSITE_URL.to_string(),
        support_url: SUPPORT_URL.to_string(),
        download_url: DOWNLOAD_URL.to_string(),
        update_manifest_url: resolve_manifest_url()
            .unwrap_or_else(|| UPDATE_MANIFEST_URL.to_string()),
    }
}

#[tauri::command]
pub fn app_open_url(app: AppHandle, url: String) -> Result<(), String> {
    let url = trim_url(&url).ok_or_else(|| "地址暂未开放".to_string())?;
    // Product / update links must be https (or mailto). Plain http is rejected.
    if !(url.starts_with("https://") || url.starts_with("mailto:")) {
        return Err("不支持的链接协议".into());
    }
    tauri_plugin_opener::OpenerExt::opener(&app)
        .open_url(url, None::<&str>)
        .map_err(|e| format!("无法打开链接：{e}"))
}

fn format_release_notes(raw: Option<&str>) -> Option<String> {
    const MAX_NOTES_CHARS: usize = 300;
    raw.map(str::trim).filter(|s| !s.is_empty()).map(|s| {
        if s.chars().count() > MAX_NOTES_CHARS {
            let cut: String = s.chars().take(MAX_NOTES_CHARS).collect();
            format!("{cut}…")
        } else {
            s.to_string()
        }
    })
}

#[tauri::command]
pub async fn app_check_update(app: AppHandle) -> UpdateCheckDto {
    let current = current_version(&app);
    if let Ok(updater) = app.updater() {
        match updater.check().await {
            Ok(Some(update)) => {
                return UpdateCheckDto {
                    current,
                    latest: Some(update.version.clone()),
                    has_update: true,
                    download_url: Some(DOWNLOAD_URL.to_string()),
                    sha256: None,
                    notes: format_release_notes(update.body.as_deref()),
                    status: "ok".into(),
                    message: format!("发现新版本 v{}", update.version),
                };
            }
            Ok(None) => {
                return UpdateCheckDto {
                    latest: Some(current.clone()),
                    current,
                    has_update: false,
                    download_url: Some(DOWNLOAD_URL.to_string()),
                    sha256: None,
                    notes: None,
                    status: "up_to_date".into(),
                    message: "当前已是最新版本".into(),
                };
            }
            Err(_) => {}
        }
    }

    tauri::async_runtime::spawn_blocking(move || check_update_sync(app))
        .await
        .unwrap_or_else(|e| UpdateCheckDto {
            current,
            latest: None,
            has_update: false,
            download_url: None,
            sha256: None,
            notes: None,
            status: "error".into(),
            message: format!("更新检查任务失败：{e}"),
        })
}

fn check_update_sync(app: AppHandle) -> UpdateCheckDto {
    let current = current_version(&app);
    let Some(manifest_url) = resolve_manifest_url() else {
        return UpdateCheckDto {
            current,
            latest: None,
            has_update: false,
            download_url: None,
            sha256: None,
            notes: None,
            status: "unconfigured".into(),
            message: "更新检查暂未配置（版本清单地址后期补充）".into(),
        };
    };

    let client = match reqwest::blocking::Client::builder()
        .user_agent(format!(
            "XiangqiX/{} (+{})",
            env!("CARGO_PKG_VERSION"),
            xq_rules::origin_host()
        ))
        .timeout(std::time::Duration::from_secs(10))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            return UpdateCheckDto {
                current,
                latest: None,
                has_update: false,
                download_url: None,
                sha256: None,
                notes: None,
                status: "error".into(),
                message: format!("无法创建网络：{e}"),
            };
        }
    };

    let body = match client
        .get(&manifest_url)
        .send()
        .and_then(|r| r.error_for_status())
    {
        Ok(resp) => match resp.text() {
            Ok(t) => t,
            Err(e) => {
                return UpdateCheckDto {
                    current,
                    latest: None,
                    has_update: false,
                    download_url: None,
                    sha256: None,
                    notes: None,
                    status: "error".into(),
                    message: format!("读取版本清单失败：{e}"),
                };
            }
        },
        Err(e) => {
            return UpdateCheckDto {
                current,
                latest: None,
                has_update: false,
                download_url: None,
                sha256: None,
                notes: None,
                status: "error".into(),
                message: format!("获取版本清单失败：{e}"),
            };
        }
    };

    evaluate_manifest(&current, &body, current_platform())
}

/// Re-read the official manifest before downloading so the client cannot be
/// tricked into fetching an arbitrary URL by a stale or tampered cache entry.
#[allow(dead_code)]
fn resolve_download_target(app: &AppHandle) -> Result<(String, String, String), String> {
    let manifest_url = resolve_manifest_url().ok_or_else(|| "更新清单地址未配置".to_string())?;
    let body = crate::download::fetch_text(&manifest_url, 15)?;
    let checked = evaluate_manifest(&current_version(app), &body, current_platform());
    if !checked.has_update {
        return Err("已是最新版本，无需下载".into());
    }
    let url = checked
        .download_url
        .filter(|u| u.starts_with("https://"))
        .ok_or_else(|| "版本清单缺少安全的下载地址".to_string())?;
    let sha256 = checked
        .sha256
        .ok_or_else(|| "版本清单缺少安装包校验值，已取消自动下载".to_string())?;
    let version = checked
        .latest
        .unwrap_or_default()
        .trim()
        .trim_start_matches(['v', 'V'])
        .to_string();
    if version.is_empty() {
        return Err("版本清单缺少有效版本号".into());
    }
    Ok((version, url, sha256))
}

fn safe_file_stem(value: &str) -> String {
    value
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect::<String>()
        .trim_matches('.')
        .chars()
        .take(120)
        .collect()
}

fn installer_file_name(url: &str, version: &str) -> String {
    let ext = match current_platform() {
        "macos" => "dmg",
        "windows" => "exe",
        _ => "AppImage",
    };
    let last = url
        .split('?')
        .next()
        .unwrap_or(url)
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .unwrap_or("");
    let clean = safe_file_stem(last);
    if clean.to_ascii_lowercase().ends_with(&format!(".{ext}")) {
        clean
    } else {
        format!("XiangqiX-{}.{}", safe_file_stem(version), ext)
    }
}

#[allow(dead_code)]
fn download_update_sync(
    app: AppHandle,
    version: String,
    url: String,
    sha256: String,
) -> Result<UpdateDownloadDto, String> {
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("无法定位缓存目录：{e}"))?
        .join("updates")
        .join(safe_file_stem(&version));
    std::fs::create_dir_all(&dir).map_err(|e| format!("无法创建下载目录：{e}"))?;
    let file_name = installer_file_name(&url, &version);
    let path = dir.join(&file_name);

    if path.is_file() && verify_sha256(&path, &sha256).is_ok() {
        return Ok(UpdateDownloadDto {
            version,
            file_name,
            path: path.to_string_lossy().into_owned(),
        });
    }

    let emit_app = app.clone();
    download_file_with_progress(&url, &path, 300, move |downloaded, total| {
        let _ = emit_app.emit(
            UPDATE_PROGRESS_EVENT,
            UpdateDownloadProgress { downloaded, total },
        );
    })
    .map_err(|e| {
        let _ = std::fs::remove_file(&path);
        e
    })?;
    if let Err(e) = verify_sha256(&path, &sha256) {
        let _ = std::fs::remove_file(&path);
        return Err(e);
    }

    Ok(UpdateDownloadDto {
        version,
        file_name,
        path: path.to_string_lossy().into_owned(),
    })
}

/// Download the newest installer from the official manifest, verify SHA-256,
/// and return its cache path. One-click UI should call the install command next.
/// Legacy unsigned `version.json` installer downloads are disabled to prevent
/// supply-chain tampering; use the minisign-verified `tauri-plugin-updater` flow
/// (`app_download_and_install_update` / `app_download_update_bundle`) instead.
#[tauri::command]
pub async fn app_download_update(_app: AppHandle) -> Result<UpdateDownloadDto, String> {
    Err(
        "为保障安装安全，已停用未签名的旧版清单自动下载，请使用内建签名更新通道或前往官网下载"
            .into(),
    )
}

pub struct StagedAppUpdate {
    pub version: String,
    pub update: tauri_plugin_updater::Update,
    pub bytes: Vec<u8>,
    pub installed_on_disk: bool,
}

#[derive(Default)]
pub struct PendingAppUpdateState(pub Mutex<Option<StagedAppUpdate>>);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StagedUpdateDto {
    pub version: String,
    pub installed_on_disk: bool,
}

fn build_updater(
    app: &AppHandle,
    ecs_fallback: bool,
) -> Result<tauri_plugin_updater::Updater, String> {
    let mut builder = app.updater_builder().configure_client(|client| {
        client
            .connect_timeout(std::time::Duration::from_secs(15))
            .read_timeout(std::time::Duration::from_secs(45))
    });
    if ecs_fallback {
        builder = builder
            .header("x-download-fallback", "ecs")
            .map_err(|e| format!("配置备用下载通道失败：{e}"))?;
    }
    builder
        .build()
        .map_err(|e| format!("初始化更新器失败：{e}"))
}

/// Download a verified update bundle with automatic retry and ECS direct-stream fallback:
/// - Attempt 1 & 2: default channel (CDN 302 if enabled)
/// - Attempt 3: `X-Download-Fallback: ecs` to bypass flaky CDN nodes
async fn download_update_with_retry(
    app: &AppHandle,
    first_update: tauri_plugin_updater::Update,
) -> Result<(tauri_plugin_updater::Update, Vec<u8>), String> {
    const ATTEMPTS: [(u8, bool); 3] = [(1, false), (2, false), (3, true)];
    let mut first_opt = Some(first_update);
    let mut last_err = String::new();

    for (idx, (attempt, ecs_fallback)) in ATTEMPTS.iter().copied().enumerate() {
        let update = if let Some(u) = first_opt.take() {
            u
        } else {
            let _ = app.emit(
                UPDATE_PROGRESS_EVENT,
                UpdateDownloadProgress {
                    downloaded: 0,
                    total: 0,
                },
            );
            let updater = build_updater(app, ecs_fallback)?;
            match updater.check().await {
                Ok(Some(u)) => u,
                Ok(None) => return Err("当前已是最新版本".to_string()),
                Err(e) => {
                    let msg = format!("检查更新失败：{e}");
                    eprintln!(
                        "[updater] attempt {attempt}/3 (ecs_fallback={ecs_fallback}) failed: {msg}"
                    );
                    last_err = msg;
                    if idx + 1 < ATTEMPTS.len() {
                        let _ = tauri::async_runtime::spawn_blocking(|| {
                            std::thread::sleep(std::time::Duration::from_millis(1500));
                        })
                        .await;
                    }
                    continue;
                }
            }
        };

        let emit_app = app.clone();
        let mut downloaded: u64 = 0;
        match update
            .download(
                move |chunk_length, content_length| {
                    downloaded = downloaded.saturating_add(chunk_length as u64);
                    let _ = emit_app.emit(
                        UPDATE_PROGRESS_EVENT,
                        UpdateDownloadProgress {
                            downloaded,
                            total: content_length.unwrap_or(0),
                        },
                    );
                },
                || {},
            )
            .await
        {
            Ok(bytes) => return Ok((update, bytes)),
            Err(e) => {
                let msg = e.to_string();
                eprintln!(
                    "[updater] attempt {attempt}/3 (ecs_fallback={ecs_fallback}) failed: {msg}"
                );
                last_err = msg;
                if idx + 1 < ATTEMPTS.len() {
                    let _ = tauri::async_runtime::spawn_blocking(|| {
                        std::thread::sleep(std::time::Duration::from_millis(1500));
                    })
                    .await;
                }
            }
        }
    }

    Err(format!(
        "下载更新包失败（已自动重试并尝试备用通道）：{last_err}"
    ))
}

/// Download and verify the signed update bundle without forcing an immediate restart.
/// On macOS/Linux, installs in-place so the new version also takes effect on next launch;
/// on Windows, defers `install()` until the user clicks "重启更新" because Windows
/// installers terminate the running process immediately.
#[tauri::command]
pub async fn app_download_update_bundle(
    app: AppHandle,
    state: tauri::State<'_, PendingAppUpdateState>,
) -> Result<StagedUpdateDto, String> {
    let updater = build_updater(&app, false)?;
    let update = updater
        .check()
        .await
        .map_err(|e| format!("检查更新失败：{e}"))?
        .ok_or_else(|| "当前已是最新版本".to_string())?;
    let target_version = update.version.clone();

    if let Ok(guard) = state.0.lock() {
        if let Some(existing) = guard.as_ref() {
            if existing.version == target_version {
                return Ok(StagedUpdateDto {
                    version: existing.version.clone(),
                    installed_on_disk: existing.installed_on_disk,
                });
            }
        }
    }

    let (update, bytes) = download_update_with_retry(&app, update).await?;

    #[cfg(not(target_os = "windows"))]
    let (update, bytes, installed_on_disk) = {
        let update = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
            update
                .install(&bytes)
                .map_err(|e| format!("准备更新安装失败：{e}"))?;
            Ok(update)
        })
        .await
        .map_err(|e| format!("准备更新安装任务失败：{e}"))??;
        // Release the 100-250 MB downloaded archive immediately once staged on disk.
        (update, Vec::new(), true)
    };
    #[cfg(target_os = "windows")]
    let (update, bytes, installed_on_disk) = (update, bytes, false);

    if let Ok(mut guard) = state.0.lock() {
        *guard = Some(StagedAppUpdate {
            version: target_version.clone(),
            update,
            bytes,
            installed_on_disk,
        });
    }

    Ok(StagedUpdateDto {
        version: target_version,
        installed_on_disk,
    })
}

/// Apply the previously downloaded update (if not yet installed on disk) and restart.
#[tauri::command]
pub async fn app_install_staged_update(
    app: AppHandle,
    state: tauri::State<'_, PendingAppUpdateState>,
) -> Result<(), String> {
    let staged = {
        let mut guard = state
            .0
            .lock()
            .map_err(|_| "更新状态锁异常，请重试".to_string())?;
        guard.take()
    }
    .ok_or_else(|| "尚未下载更新包，请先下载更新".to_string())?;

    if !staged.installed_on_disk {
        let install_res = tauri::async_runtime::spawn_blocking(move || {
            let res = staged.update.install(&staged.bytes);
            (staged, res)
        })
        .await
        .map_err(|e| format!("安装更新任务失败：{e}"))?;
        if let Err(e) = install_res.1 {
            if let Ok(mut guard) = state.0.lock() {
                *guard = Some(install_res.0);
            }
            return Err(format!("安装更新失败：{e}"));
        }
    }

    app.restart();
}

/// Download the signed update bundle via `tauri-plugin-updater`, verify its
/// signature, install in-place, and restart the application.
#[tauri::command]
pub async fn app_download_and_install_update(app: AppHandle) -> Result<(), String> {
    let updater = build_updater(&app, false)?;
    let update = updater
        .check()
        .await
        .map_err(|e| format!("检查更新失败：{e}"))?
        .ok_or_else(|| "当前已是最新版本".to_string())?;

    let (update, bytes) = download_update_with_retry(&app, update).await?;
    tauri::async_runtime::spawn_blocking(move || {
        update
            .install(&bytes)
            .map_err(|e| format!("安装更新失败：{e}"))
    })
    .await
    .map_err(|e| format!("安装更新任务失败：{e}"))??;

    app.restart();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_newer() {
        assert!(is_newer("1.0.1", "1.0.0"));
        assert!(!is_newer("1.0.0", "1.0.0"));
        assert!(!is_newer("1.0.0", "1.0.1"));
        assert!(is_newer("v1.2.0", "1.1.9"));
        assert!(is_newer("V1.2.0", "1.1.9"));
        assert!(is_newer("1.2", "1.1.9"));
        assert!(!is_newer("1.0.0-beta.1", "1.0.0"));
    }

    #[test]
    fn evaluate_manifest_selects_platform_url() {
        let body = r#"{
            "version": "1.1.0",
            "downloadUrl": "https://xiangqix.com/download",
            "platforms": {
                "macos": "https://xiangqix.com/dl/XiangqiX-1.1.0.dmg",
                "windows": "https://xiangqix.com/dl/XiangqiX-1.1.0-setup.exe",
                "linux": "https://xiangqix.com/dl/XiangqiX-1.1.0.AppImage"
            },
            "notes": "  优化引擎调度与棋谱库检索  "
        }"#;

        let mac = evaluate_manifest("1.0.0", body, "macos");
        assert!(mac.has_update);
        assert_eq!(mac.status, "ok");
        assert_eq!(mac.latest.as_deref(), Some("1.1.0"));
        assert_eq!(
            mac.download_url.as_deref(),
            Some("https://api.xiangqix.com/v1/download/dl/XiangqiX-1.1.0.dmg")
        );
        assert_eq!(mac.notes.as_deref(), Some("优化引擎调度与棋谱库检索"));
        assert_eq!(mac.message, "发现新版本 v1.1.0");

        let win = evaluate_manifest("1.0.0", body, "windows");
        assert_eq!(
            win.download_url.as_deref(),
            Some("https://api.xiangqix.com/v1/download/dl/XiangqiX-1.1.0-setup.exe")
        );

        let linux = evaluate_manifest("1.0.0", body, "linux");
        assert_eq!(
            linux.download_url.as_deref(),
            Some("https://api.xiangqix.com/v1/download/dl/XiangqiX-1.1.0.AppImage")
        );
    }

    #[test]
    fn evaluate_manifest_never_returns_public_oss_download_links() {
        let body = r#"{
            "version": "1.2.0",
            "internalDownloadBase": "https://www.xiangqix.com",
            "objectKeys": { "macos": "dl/1.2.0/X.dmg" },
            "platforms": {
                "macos": "https://www.xiangqix.com/dl/1.2.0/X.dmg",
                "windows": "https://dl.xiangqix.com/dl/1.2.0/X.exe"
            },
            "sha256": { "macos": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
        }"#;

        let mac = evaluate_manifest("1.0.0", body, "macos");
        assert_eq!(
            mac.download_url.as_deref(),
            Some("https://api.xiangqix.com/v1/download/dl/1.2.0/X.dmg")
        );
        assert!(!mac.download_url.unwrap().contains("www.xiangqix.com"));

        let win = evaluate_manifest("1.0.0", body, "windows");
        assert_eq!(
            win.download_url.as_deref(),
            Some("https://api.xiangqix.com/v1/download/dl/1.2.0/X.exe")
        );
        // 非 dl/ 路径的 OSS 公网链接不会作为更新下载地址
        let unsupported = r#"{
            "version": "1.2.0",
            "platforms": { "linux": "https://www.xiangqix.com/assets/v7/x.xqpack" }
        }"#;
        let linux = evaluate_manifest("1.0.0", unsupported, "linux");
        assert_eq!(linux.download_url.as_deref(), Some("https://xiangqix.com"));
    }

    #[test]
    fn evaluate_manifest_falls_back_to_download_url_and_default() {
        let with_dl = r#"{"version":"v1.0.2","downloadUrl":"https://xiangqix.com/releases"}"#;
        let res1 = evaluate_manifest("1.0.0", with_dl, "macos");
        assert!(res1.has_update);
        assert_eq!(
            res1.download_url.as_deref(),
            Some("https://xiangqix.com/releases")
        );
        assert_eq!(res1.message, "发现新版本 v1.0.2");

        let minimal = r#"{"version":"1.0.3","downloadUrl":"","notes":""}"#;
        let res2 = evaluate_manifest("1.0.0", minimal, "windows");
        assert!(res2.has_update);
        assert_eq!(res2.download_url.as_deref(), Some("https://xiangqix.com"));
        assert_eq!(res2.notes, None);
    }

    #[test]
    fn evaluate_manifest_rejects_non_https_download_url() {
        let js_payload = r#"{
            "version": "1.0.5",
            "downloadUrl": "javascript:alert(1)",
            "platforms": {
                "macos": "http://xiangqix.com/insecure.dmg"
            }
        }"#;
        let mac = evaluate_manifest("1.0.0", js_payload, "macos");
        assert!(mac.has_update);
        assert_eq!(mac.download_url.as_deref(), Some("https://xiangqix.com"));

        let mixed = r#"{
            "version": "1.0.5",
            "downloadUrl": "https://xiangqix.com/safe",
            "platforms": {
                "windows": "http://evil.example/a.exe"
            }
        }"#;
        let win = evaluate_manifest("1.0.0", mixed, "windows");
        assert_eq!(
            win.download_url.as_deref(),
            Some("https://xiangqix.com/safe")
        );
    }

    #[test]
    fn evaluate_manifest_up_to_date_and_invalid_json() {
        let same = r#"{"version":"1.0.0"}"#;
        let res_same = evaluate_manifest("1.0.0", same, "macos");
        assert!(!res_same.has_update);
        assert_eq!(res_same.status, "up_to_date");
        assert_eq!(res_same.message, "已是最新版本");

        let invalid = "not json";
        let res_bad = evaluate_manifest("1.0.0", invalid, "macos");
        assert!(!res_bad.has_update);
        assert_eq!(res_bad.status, "error");

        let empty_ver = r#"{"version":"   "}"#;
        let res_empty = evaluate_manifest("1.0.0", empty_ver, "macos");
        assert!(!res_empty.has_update);
        assert_eq!(res_empty.status, "error");
    }

    #[test]
    fn manifest_hash_is_validated_and_selected_per_platform() {
        let hash = "a".repeat(64);
        let body = format!(
            r#"{{"version":"1.2.0","platforms":{{"macos":"https://x/dmg","windows":"https://x/exe"}},"sha256":{{"macos":"{hash}","windows":"BAD"}}}}"#
        );
        let res = evaluate_manifest("1.0.0", &body, "macos");
        assert_eq!(res.sha256.as_deref(), Some(hash.as_str()));
        assert_eq!(evaluate_manifest("1.0.0", &body, "windows").sha256, None);
        assert_eq!(normalize_sha256_hex(Some("abc")), None);
        assert_eq!(normalize_sha256_hex(None), None);
    }

    #[test]
    fn release_notes_are_trimmed_and_truncated() {
        let short = r#"{"version":"1.1.0","notes":"  修复引擎调度  "}"#;
        let res = evaluate_manifest("1.0.0", short, "macos");
        assert_eq!(res.notes.as_deref(), Some("修复引擎调度"));

        let long: String = "长".repeat(400);
        let body = format!(r#"{{"version":"1.1.0","notes":"{long}"}}"#);
        let res = evaluate_manifest("1.0.0", &body, "macos");
        let n = res.notes.unwrap();
        assert!(n.ends_with('…'));
        assert_eq!(n.chars().count(), 301); // 300 chars + ellipsis
    }

    #[test]
    fn installer_file_name_is_sanitized_and_platform_specific() {
        let ext = match current_platform() {
            "macos" => "dmg",
            "windows" => "exe",
            _ => "AppImage",
        };
        let name = installer_file_name(
            "https://api.xiangqix.com/v1/download/dl/1.0.1/XiangqiX-1.0.1-universal.dmg?x=1",
            "1.0.1",
        );
        assert!(name.ends_with(&format!(".{ext}")));
        assert!(!name.contains('?'));
        assert!(!name.contains('/'));

        let fallback = installer_file_name("https://x.y/page", "1.0.2");
        assert!(fallback.contains("1.0.2"));
        assert!(fallback.ends_with(&format!(".{ext}")));
    }
}
