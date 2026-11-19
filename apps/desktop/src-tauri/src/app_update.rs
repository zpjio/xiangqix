//! App version + lightweight update check + open external URLs.
//!
//! Product link placeholders — keep in sync with `apps/desktop/src/productLinks.ts`.
//! Fill these in when the official site / support / download / manifest are ready.

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

/// Official website (官网). Empty until published.
const WEBSITE_URL: &str = "";
/// Customer support / 联系客服.
const SUPPORT_URL: &str = "";
/// Fallback download page when the manifest has no `downloadUrl`.
const DOWNLOAD_URL: &str = "";
/// Remote version.json for update checks.
const UPDATE_MANIFEST_URL: &str = "";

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

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateManifest {
    version: String,
    #[serde(default)]
    download_url: Option<String>,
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

fn parse_semver(v: &str) -> Option<(u64, u64, u64)> {
    let core = v.trim().trim_start_matches('v');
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
        update_manifest_url: UPDATE_MANIFEST_URL.to_string(),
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
    let Some(manifest_url) = trim_url(UPDATE_MANIFEST_URL) else {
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
        .timeout(std::time::Duration::from_secs(20))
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
        .get(manifest_url)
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

    let manifest: UpdateManifest = match serde_json::from_str(&body) {
        Ok(m) => m,
        Err(e) => {
            return UpdateCheckDto {
                current,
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
    let has_update = is_newer(&latest, &current);
    let download = manifest
        .download_url
        .as_deref()
        .and_then(trim_url)
        .map(|s| s.to_string())
        .or_else(|| trim_url(DOWNLOAD_URL).map(|s| s.to_string()));

    if !has_update {
        return UpdateCheckDto {
            current,
            latest: Some(latest),
            has_update: false,
            download_url: download,
            notes: manifest.notes,
            status: "up_to_date".into(),
            message: "已是最新版本".into(),
        };
    }

    let message = if download.is_some() {
        format!("发现新版本 {latest}")
    } else {
        format!("发现新版本 {latest}（下载地址暂未开放）")
    };

    UpdateCheckDto {
        current,
        latest: Some(latest),
        has_update: true,
        download_url: download,
        notes: manifest.notes,
        status: "ok".into(),
        message,
    }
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
    }
}
