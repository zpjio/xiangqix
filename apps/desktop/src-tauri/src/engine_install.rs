//! One-click install of the recommended Pikafish build into app data.
//! Downloads the official GitHub release into the user's machine (not bundled).

use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::engine_cmd::{configured_program, EngineConfigDto, EngineState};
use std::sync::Arc;
use xq_uci_host_desktop::{engine_dir, resolve_engine};

/// Pinned official release (update deliberately; verify SHA-256).
const PIKAFISH_TAG: &str = "Pikafish-2026-09-06";
const PIKAFISH_ASSET: &str = "Pikafish.2026-09-06.7z";
const PIKAFISH_URL: &str = "https://github.com/official-pikafish/Pikafish/releases/download/Pikafish-2026-09-06/Pikafish.2026-09-06.7z";
const PIKAFISH_SHA256: &str = "41952bbfe2520faceb5902c69e6ab4845cc999841d2b49a95cc1be7867a25e5b";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineInstallStatus {
    pub tag: String,
    pub installed: bool,
    pub path: Option<String>,
    pub eval_file: Option<String>,
    pub install_dir: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineInstallProgress {
    pub phase: String,
    pub message: String,
    pub loaded: u64,
    pub total: u64,
}

fn emit_progress(app: &AppHandle, phase: &str, message: &str, loaded: u64, total: u64) {
    let _ = app.emit(
        "engine://install-progress",
        EngineInstallProgress {
            phase: phase.to_string(),
            message: message.to_string(),
            loaded,
            total,
        },
    );
}

fn engines_root(app: &AppHandle) -> Result<PathBuf, String> {
    let data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法解析应用数据目录：{e}"))?;
    Ok(data.join("engines"))
}

fn install_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(engines_root(app)?.join(PIKAFISH_TAG))
}

fn is_executable_candidate(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    let lower = name.to_ascii_lowercase();
    if !lower.contains("pikafish") {
        return false;
    }
    if lower.ends_with(".nnue")
        || lower.ends_with(".txt")
        || lower.ends_with(".md")
        || lower.ends_with(".7z")
        || lower.ends_with(".pdf")
    {
        return false;
    }
    #[cfg(windows)]
    {
        lower.ends_with(".exe")
    }
    #[cfg(not(windows))]
    {
        !lower.contains('.') || lower.ends_with(".exe")
    }
}

fn score_binary(path: &Path) -> i32 {
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let mut score = 0;
    if name.contains("universal") {
        score += 100;
    }
    if name == "pikafish" || name == "pikafish.exe" {
        score += 50;
    }
    #[cfg(windows)]
    if name.ends_with(".exe") {
        score += 10;
    }
    #[cfg(not(windows))]
    if !name.ends_with(".exe") {
        score += 10;
    }
    score
}

/// 官方 7z 内含 Android / Linux / macOS / Windows 四个二进制，
/// 这里按当前系统与架构筛选，避免选中其他平台的包。
/// 返回 None 表示该文件名明确属于其他平台。
fn binary_platform_rank(name: &str) -> Option<i32> {
    let n = name.to_ascii_lowercase();

    let os = if n.contains("android") {
        "android"
    } else if n.contains("windows") || n.contains("win64") || n.ends_with(".exe") {
        "windows"
    } else if n.contains("macos")
        || n.contains("mac-os")
        || n.contains("darwin")
        || n.contains("apple")
    {
        "macos"
    } else if n.contains("linux") {
        "linux"
    } else {
        ""
    };

    let host_os = if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else if cfg!(target_os = "android") {
        "android"
    } else {
        "unknown"
    };
    if !os.is_empty() && os != host_os {
        return None;
    }

    let arch =
        if n.contains("x86-64") || n.contains("x86_64") || n.contains("x64") || n.contains("amd64")
        {
            "x86_64"
        } else if n.contains("arm64") || n.contains("aarch64") {
            "aarch64"
        } else {
            ""
        };
    let host_arch = if cfg!(target_arch = "x86_64") {
        "x86_64"
    } else if cfg!(target_arch = "aarch64") {
        "aarch64"
    } else {
        "unknown"
    };
    if !arch.is_empty() && arch != host_arch {
        // macOS 的 universal 包同时包含 arm64 与 x86_64
        if !(host_os == "macos" && n.contains("universal")) {
            return None;
        }
    }

    let mut rank = 0;
    if os == host_os {
        rank += 100;
    }
    if arch == host_arch {
        rank += 20;
    }
    if n.contains("universal") {
        rank += 10;
    }
    Some(rank)
}

fn find_binary(root: &Path) -> Option<PathBuf> {
    let mut best: Option<((i32, i32), PathBuf)> = None;
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let entries = fs::read_dir(&dir).ok()?;
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
                continue;
            }
            if !is_executable_candidate(&path) {
                continue;
            }
            let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            let Some(platform) = binary_platform_rank(name) else {
                continue;
            };
            let key = (platform, score_binary(&path));
            if best.as_ref().map(|(k, _)| key > *k).unwrap_or(true) {
                best = Some((key, path));
            }
        }
    }
    best.map(|(_, p)| p)
}

fn find_nnue(root: &Path) -> Option<PathBuf> {
    let mut stack = vec![root.to_path_buf()];
    let mut found: Option<PathBuf> = None;
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
                continue;
            }
            let name = path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if name.ends_with(".nnue") {
                if name == "pikafish.nnue" {
                    return Some(path);
                }
                if found.is_none() {
                    found = Some(path);
                }
            }
        }
    }
    found
}

fn probe_install(dir: &Path) -> Option<(PathBuf, Option<PathBuf>)> {
    if !dir.is_dir() {
        return None;
    }
    let bin = find_binary(dir)?;
    let nnue = find_nnue(dir);
    Some((bin, nnue))
}

#[tauri::command]
pub fn engine_install_status(app: AppHandle) -> Result<EngineInstallStatus, String> {
    let dir = install_dir(&app)?;
    let probed = probe_install(&dir);
    Ok(EngineInstallStatus {
        tag: PIKAFISH_TAG.to_string(),
        installed: probed.is_some(),
        path: probed.as_ref().map(|(p, _)| p.display().to_string()),
        eval_file: probed
            .as_ref()
            .and_then(|(_, n)| n.as_ref().map(|p| p.display().to_string())),
        install_dir: dir.display().to_string(),
    })
}

fn download_file(app: &AppHandle, url: &str, dest: &Path) -> Result<(), String> {
    emit_progress(app, "download", "正在连接 GitHub…", 0, 0);
    let client = reqwest::blocking::Client::builder()
        .user_agent(format!("XiangqiX/1.0 (+{})", env!("CARGO_PKG_NAME")))
        .timeout(std::time::Duration::from_secs(600))
        .build()
        .map_err(|e| format!("HTTP 客户端失败：{e}"))?;
    let mut resp = client
        .get(url)
        .send()
        .map_err(|e| format!("下载失败：{e}"))?
        .error_for_status()
        .map_err(|e| format!("下载失败：{e}"))?;
    let total = resp.content_length().unwrap_or(0);
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut file = File::create(dest).map_err(|e| format!("无法写入临时文件：{e}"))?;
    let mut buf = [0u8; 64 * 1024];
    let mut loaded = 0u64;
    loop {
        let n = resp.read(&mut buf).map_err(|e| format!("下载中断：{e}"))?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n])
            .map_err(|e| format!("写入失败：{e}"))?;
        loaded += n as u64;
        if loaded == n as u64 || loaded % (512 * 1024) < n as u64 {
            emit_progress(app, "download", "正在下载 Pikafish…", loaded, total);
        }
    }
    file.flush().map_err(|e| e.to_string())?;
    emit_progress(app, "download", "下载完成", loaded, total.max(loaded));
    Ok(())
}

fn verify_sha256(path: &Path, expect_hex: &str) -> Result<(), String> {
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let got = format!("{:x}", hasher.finalize());
    if got != expect_hex {
        return Err(format!(
            "校验失败：期望 {expect_hex}，实际 {got}。请重试或手动配置。"
        ));
    }
    Ok(())
}

fn extract_7z(archive: &Path, out_dir: &Path) -> Result<(), String> {
    if out_dir.exists() {
        fs::remove_dir_all(out_dir).map_err(|e| format!("清理旧目录失败：{e}"))?;
    }
    fs::create_dir_all(out_dir).map_err(|e| e.to_string())?;
    sevenz_rust::decompress_file(archive, out_dir).map_err(|e| format!("解压 7z 失败：{e}"))?;
    Ok(())
}

#[cfg(unix)]
fn ensure_executable(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    let mut perms = fs::metadata(path).map_err(|e| e.to_string())?.permissions();
    perms.set_mode(perms.mode() | 0o755);
    fs::set_permissions(path, perms).map_err(|e| e.to_string())
}

#[cfg(not(unix))]
fn ensure_executable(_path: &Path) -> Result<(), String> {
    Ok(())
}

fn apply_config(
    state: &EngineState,
    path: &Path,
    eval_file: Option<&Path>,
) -> Result<EngineConfigDto, String> {
    *state.program.lock().map_err(|e| e.to_string())? = Some(path.to_path_buf());
    *state.working_dir.lock().map_err(|e| e.to_string())? = Some(engine_dir(path));
    *state.eval_file.lock().map_err(|e| e.to_string())? =
        eval_file.map(|p| p.display().to_string());
    state
        .stream_gen
        .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    {
        let mut guard = state.host.lock().map_err(|e| e.to_string())?;
        if let Some(old) = guard.take() {
            let _ = old.quit();
        }
    }
    let explicit = configured_program(state);
    let resolved = resolve_engine(explicit.as_deref()).map(|p| p.display().to_string());
    let engine_name = state.engine_name.lock().map_err(|e| e.to_string())?.clone();
    Ok(EngineConfigDto {
        path: Some(path.display().to_string()),
        working_dir: state
            .working_dir
            .lock()
            .map_err(|e| e.to_string())?
            .as_ref()
            .map(|p| p.display().to_string()),
        eval_file: state.eval_file.lock().map_err(|e| e.to_string())?.clone(),
        available: resolved.is_some(),
        resolved,
        engine_name,
    })
}

fn install_recommended_sync(
    app: &AppHandle,
    state: &EngineState,
) -> Result<EngineConfigDto, String> {
    let dir = install_dir(app)?;
    if let Some((bin, nnue)) = probe_install(&dir) {
        emit_progress(app, "ready", "已安装，正在启用…", 1, 1);
        ensure_executable(&bin)?;
        return apply_config(state, &bin, nnue.as_deref());
    }

    let root = engines_root(app)?;
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let archive = root.join(PIKAFISH_ASSET);

    if !archive.exists() {
        download_file(app, PIKAFISH_URL, &archive)?;
    } else {
        emit_progress(app, "verify", "使用已缓存的安装包…", 0, 1);
    }

    emit_progress(app, "verify", "正在校验文件…", 0, 1);
    verify_sha256(&archive, PIKAFISH_SHA256).map_err(|e| {
        let _ = fs::remove_file(&archive);
        e
    })?;
    emit_progress(app, "verify", "校验通过", 1, 1);

    emit_progress(app, "extract", "正在解压…", 0, 1);
    extract_7z(&archive, &dir)?;
    emit_progress(app, "extract", "解压完成", 1, 1);

    let (bin, nnue) = probe_install(&dir).ok_or_else(|| {
        format!(
            "解压后未找到适用于当前平台的 Pikafish 可执行文件（目录 {}）。官方包含 Windows x86-64 / Linux x86-64 / macOS universal / Android arm64，请手动浏览选择。",
            dir.display()
        )
    })?;
    ensure_executable(&bin)?;
    emit_progress(app, "ready", "正在启用引擎…", 1, 1);
    apply_config(state, &bin, nnue.as_deref())
}

#[tauri::command]
pub async fn engine_install_recommended(
    app: AppHandle,
    state: State<'_, Arc<EngineState>>,
) -> Result<EngineConfigDto, String> {
    let app2 = app.clone();
    let state2 = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || install_recommended_sync(&app2, &state2))
        .await
        .map_err(|e| format!("安装任务失败：{e}"))?
}

#[tauri::command]
pub fn engine_open_pikafish_page(app: AppHandle) -> Result<(), String> {
    tauri_plugin_opener::OpenerExt::opener(&app)
        .open_url(
            "https://github.com/official-pikafish/Pikafish/releases/latest",
            None::<&str>,
        )
        .map_err(|e| format!("无法打开浏览器：{e}"))
}

#[cfg(test)]
mod tests {
    use super::binary_platform_rank;

    const OFFICIAL: [&str; 4] = [
        "Pikafish-Android-arm64-universal",
        "Pikafish-Linux-x86-64-universal",
        "Pikafish-MacOS-universal",
        "Pikafish-Windows-x86-64-universal.exe",
    ];

    fn accepted() -> Vec<&'static str> {
        OFFICIAL
            .iter()
            .copied()
            .filter(|n| binary_platform_rank(n).is_some())
            .collect()
    }

    #[test]
    fn picks_at_most_one_official_binary() {
        let picked = accepted();
        assert!(picked.len() <= 1, "accepted: {picked:?}");
    }

    #[test]
    fn matches_host_platform() {
        let expected = if cfg!(target_os = "macos") {
            Some("Pikafish-MacOS-universal")
        } else if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
            Some("Pikafish-Windows-x86-64-universal.exe")
        } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
            Some("Pikafish-Linux-x86-64-universal")
        } else {
            None
        };
        assert_eq!(accepted().first().copied(), expected);
    }
}
