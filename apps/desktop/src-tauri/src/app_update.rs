//! App version + lightweight update check + open external URLs.
//!
//! Product link placeholders — keep in sync with `apps/desktop/src/productLinks.ts`.
//! Fill these in when the official site / support / download / manifest are ready.

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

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
/// Remote version.json for update checks.
const UPDATE_MANIFEST_URL: &str = "https://xiangqix.com/version.json";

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

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateManifest {
    version: String,
    #[serde(default)]
    download_url: Option<String>,
    #[serde(default)]
    platforms: Option<PlatformDownloads>,
    #[serde(default)]
    notes: Option<String>,
}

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
            notes: None,
            status: "error".into(),
            message: "版本清单缺少有效版本号".into(),
        };
    }

    let notes = manifest
        .notes
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let platform_url = manifest.platforms.as_ref().and_then(|p| match platform {
        "macos" => p.macos.as_deref(),
        "windows" => p.windows.as_deref(),
        "linux" => p.linux.as_deref(),
        _ => None,
    });

    let download = platform_url
        .and_then(trim_https_url)
        .or_else(|| manifest.download_url.as_deref().and_then(trim_https_url))
        .or_else(|| trim_https_url(DOWNLOAD_URL))
        .map(str::to_string);

    let has_update = is_newer(&latest, current);
    if !has_update {
        return UpdateCheckDto {
            current: current.to_string(),
            latest: Some(latest),
            has_update: false,
            download_url: download,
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

#[tauri::command]
pub async fn app_check_update(app: AppHandle) -> UpdateCheckDto {
    let current = current_version(&app);
    tauri::async_runtime::spawn_blocking(move || check_update_sync(app))
        .await
        .unwrap_or_else(|e| UpdateCheckDto {
            current,
            latest: None,
            has_update: false,
            download_url: None,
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
                notes: None,
                status: "error".into(),
                message: format!("获取版本清单失败：{e}"),
            };
        }
    };

    evaluate_manifest(&current, &body, current_platform())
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
            Some("https://xiangqix.com/dl/XiangqiX-1.1.0.dmg")
        );
        assert_eq!(mac.notes.as_deref(), Some("优化引擎调度与棋谱库检索"));
        assert_eq!(mac.message, "发现新版本 v1.1.0");

        let win = evaluate_manifest("1.0.0", body, "windows");
        assert_eq!(
            win.download_url.as_deref(),
            Some("https://xiangqix.com/dl/XiangqiX-1.1.0-setup.exe")
        );

        let linux = evaluate_manifest("1.0.0", body, "linux");
        assert_eq!(
            linux.download_url.as_deref(),
            Some("https://xiangqix.com/dl/XiangqiX-1.1.0.AppImage")
        );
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
}
