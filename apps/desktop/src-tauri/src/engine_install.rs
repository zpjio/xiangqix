//! Local engine archive (.7z / .zip) import and official page navigation.
//! Does NOT bundle or auto-download third-party engine binaries or NNUE weights.

use std::fs::{self, File};
use std::io::{BufWriter, Read, Write};
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use zip::ZipArchive;

use crate::engine_cmd::{EngineConfigArgs, EngineConfigDto, EngineState, SlotId};
use std::sync::Arc;
use xq_uci_host_desktop::engine_dir;

const IMPORTED_DIR_NAME: &str = "imported";
/// Cap uncompressed payload while extracting an archive (zip-bomb guard).
const MAX_EXTRACT_BYTES: u64 = 512 * 1024 * 1024;
const EXTERNAL_ENGINES_GUIDE_URL: &str = "https://xiangqix.com/engines";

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
    install_dir_for_slot(app, SlotId::Primary)
}

fn install_dir_for_slot(app: &AppHandle, slot: SlotId) -> Result<PathBuf, String> {
    let name = match slot {
        SlotId::Primary => IMPORTED_DIR_NAME,
        // Keep secondary extracts isolated so re-import does not wipe the primary binary.
        SlotId::Secondary => "imported-secondary",
    };
    Ok(engines_root(app)?.join(name))
}

fn parse_import_slot(raw: Option<&str>) -> Result<SlotId, String> {
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        None | Some("primary") => Ok(SlotId::Primary),
        Some("secondary") => Ok(SlotId::Secondary),
        Some(other) => Err(format!(
            "未知引擎槽位：{other}（仅支持 primary / secondary）"
        )),
    }
}

/// 历史版本允许用户导入的第三方引擎；升级后不再把它们当作可自动发现的引擎。
/// 这里只跳过探测，不删除用户磁盘上的文件。
fn is_legacy_external_name(lower: &str) -> bool {
    lower.contains("pikafish")
}

fn is_non_executable_name(lower: &str) -> bool {
    if lower.starts_with('.') {
        return true;
    }
    if matches!(
        lower,
        "license"
            | "license-apache"
            | "copying"
            | "notice"
            | "readme"
            | "authors"
            | "changelog"
            | "makefile"
            | "cmakelists.txt"
    ) {
        return true;
    }
    const NON_EXEC_EXTS: &[&str] = &[
        ".nnue", ".txt", ".md", ".7z", ".zip", ".tar", ".gz", ".bz2", ".xz", ".rar", ".pdf",
        ".ini", ".cfg", ".conf", ".json", ".xml", ".yaml", ".yml", ".toml", ".bin", ".obk",
        ".sqlite", ".db", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".ico", ".dll", ".so",
        ".dylib", ".lib", ".a", ".o", ".obj", ".pdb", ".c", ".cc", ".cpp", ".h", ".hpp", ".rs",
        ".py", ".js", ".ts", ".html", ".css", ".bat", ".cmd", ".ps1", ".sh", ".pgn", ".xqf",
        ".fen",
    ];
    NON_EXEC_EXTS.iter().any(|ext| lower.ends_with(ext))
}

fn is_executable_candidate(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    let lower = name.to_ascii_lowercase();
    if is_non_executable_name(&lower) {
        return false;
    }
    #[cfg(windows)]
    {
        lower.ends_with(".exe")
    }
    #[cfg(not(windows))]
    {
        !lower.ends_with(".exe")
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
    if name.contains("engine") {
        score += 20;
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

/// 多平台引擎压缩包（.7z / .zip）可能同时内含 Android / Linux / macOS / Windows 多个二进制，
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
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            let lower_name = name.to_ascii_lowercase();
            if is_legacy_external_name(&lower_name) {
                continue;
            }
            if path.is_dir() {
                stack.push(path);
                continue;
            }
            if !is_executable_candidate(&path) {
                continue;
            }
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
    let mut best: Option<(u64, PathBuf)> = None;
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
                let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
                if best
                    .as_ref()
                    .map(|(best_size, _)| size > *best_size)
                    .unwrap_or(true)
                {
                    best = Some((size, path));
                }
            }
        }
    }
    best.map(|(_, path)| path)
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
pub async fn engine_install_status(app: AppHandle) -> Result<EngineInstallStatus, String> {
    tauri::async_runtime::spawn_blocking(move || engine_install_status_blocking(&app))
        .await
        .map_err(|e| format!("读取引擎安装状态失败：{e}"))?
}

fn engine_install_status_blocking(app: &AppHandle) -> Result<EngineInstallStatus, String> {
    let imported = install_dir(app)?;
    if let Some((bin, nnue)) = probe_install(&imported) {
        return Ok(EngineInstallStatus {
            tag: IMPORTED_DIR_NAME.to_string(),
            installed: true,
            path: Some(bin.display().to_string()),
            eval_file: nnue.map(|p| p.display().to_string()),
            install_dir: imported.display().to_string(),
        });
    }

    // Backward compatibility: probe pre-existing subdirectories under `engines/`.
    let root = engines_root(app)?;
    if root.is_dir() {
        let mut subdirs: Vec<PathBuf> = fs::read_dir(&root)
            .map_err(|e| e.to_string())?
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.is_dir() && p.file_name().and_then(|s| s.to_str()) != Some(IMPORTED_DIR_NAME)
            })
            .collect();
        subdirs.sort();
        for dir in subdirs {
            if let Some((bin, nnue)) = probe_install(&dir) {
                let tag = dir
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or(IMPORTED_DIR_NAME)
                    .to_string();
                return Ok(EngineInstallStatus {
                    tag,
                    installed: true,
                    path: Some(bin.display().to_string()),
                    eval_file: nnue.map(|p| p.display().to_string()),
                    install_dir: dir.display().to_string(),
                });
            }
        }
    }

    Ok(EngineInstallStatus {
        tag: IMPORTED_DIR_NAME.to_string(),
        installed: false,
        path: None,
        eval_file: None,
        install_dir: imported.display().to_string(),
    })
}

/// Validates a 7z archive entry name against Zip-Slip path traversal, absolute paths,
/// Windows drive prefixes, and NUL bytes.
fn sanitize_7z_relative_path(entry_name: &str) -> Result<PathBuf, String> {
    if entry_name.is_empty() || entry_name.contains('\0') {
        return Err("压缩包包含非法空路径或 NUL 字节".to_string());
    }
    let normalized = entry_name.replace('\\', "/");
    if normalized.starts_with('/') {
        return Err(format!("压缩包包含绝对路径，已拒绝：{entry_name}"));
    }
    let mut rel = PathBuf::new();
    for seg in normalized.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." || seg.contains(':') {
            return Err(format!("压缩包包含非法越界路径，已拒绝：{entry_name}"));
        }
        rel.push(seg);
    }
    if rel.as_os_str().is_empty() {
        return Err(format!("压缩包条目路径无效：{entry_name}"));
    }
    Ok(rel)
}

fn ensure_no_symlink_under(root: &Path, target: &Path) -> Result<(), String> {
    let mut cur = root.to_path_buf();
    if let Ok(rel) = target.strip_prefix(root) {
        for comp in rel.components() {
            cur.push(comp);
            if let Ok(meta) = fs::symlink_metadata(&cur) {
                if meta.file_type().is_symlink() {
                    return Err(format!(
                        "压缩包目标路径包含符号链接，已拒绝：{}",
                        cur.display()
                    ));
                }
            }
        }
    }
    Ok(())
}

const MAX_ARCHIVE_FILES: usize = 2048;

fn extract_7z(archive: &Path, out_dir: &Path) -> Result<(), String> {
    if out_dir.exists() {
        fs::remove_dir_all(out_dir).map_err(|e| format!("清理旧目录失败：{e}"))?;
    }
    fs::create_dir_all(out_dir).map_err(|e| e.to_string())?;
    let out_root = out_dir.canonicalize().map_err(|e| e.to_string())?;

    let mut extracted: u64 = 0;
    let mut entry_count: usize = 0;
    sevenz_rust::decompress_file_with_extract_fn(archive, &out_root, |entry, reader, _dest| {
        entry_count += 1;
        if entry_count > MAX_ARCHIVE_FILES {
            return Err(sevenz_rust::Error::other(format!(
                "压缩包文件数超过上限（{MAX_ARCHIVE_FILES}）"
            )));
        }
        let rel = sanitize_7z_relative_path(entry.name()).map_err(sevenz_rust::Error::other)?;
        let safe_dest = out_root.join(&rel);
        ensure_no_symlink_under(&out_root, &safe_dest).map_err(sevenz_rust::Error::other)?;

        if entry.is_directory() {
            if !safe_dest.exists() {
                fs::create_dir_all(&safe_dest).map_err(sevenz_rust::Error::io)?;
            }
            return Ok(true);
        }
        if let Some(parent) = safe_dest.parent() {
            if !parent.exists() {
                fs::create_dir_all(parent).map_err(sevenz_rust::Error::io)?;
            }
        }
        let declared = entry.size();
        if extracted.saturating_add(declared) > MAX_EXTRACT_BYTES {
            return Err(sevenz_rust::Error::other(format!(
                "解压体积超过上限（{} MiB）",
                MAX_EXTRACT_BYTES / (1024 * 1024)
            )));
        }
        let file = fs::File::create(&safe_dest).map_err(|e| {
            sevenz_rust::Error::io_msg(e, format!("创建解压文件失败：{}", safe_dest.display()))
        })?;
        let mut writer = BufWriter::new(file);
        let mut buf = [0u8; 64 * 1024];
        loop {
            let n = reader.read(&mut buf).map_err(sevenz_rust::Error::io)?;
            if n == 0 {
                break;
            }
            extracted = extracted.saturating_add(n as u64);
            if extracted > MAX_EXTRACT_BYTES {
                return Err(sevenz_rust::Error::other(format!(
                    "解压体积超过上限（{} MiB）",
                    MAX_EXTRACT_BYTES / (1024 * 1024)
                )));
            }
            writer
                .write_all(&buf[..n])
                .map_err(sevenz_rust::Error::io)?;
        }
        writer.flush().map_err(sevenz_rust::Error::io)?;
        Ok(true)
    })
    .map_err(|e| format!("解压 7z 失败：{e}"))?;
    Ok(())
}

fn extract_zip(archive: &Path, out_dir: &Path) -> Result<(), String> {
    let file = File::open(archive).map_err(|e| format!("打开 zip 文件失败：{e}"))?;
    let mut zip = ZipArchive::new(file).map_err(|e| format!("解析 zip 失败：{e}"))?;
    if zip.len() > MAX_ARCHIVE_FILES {
        return Err(format!("压缩包文件数超过上限（{MAX_ARCHIVE_FILES}）"));
    }

    if out_dir.exists() {
        fs::remove_dir_all(out_dir).map_err(|e| format!("清理旧目录失败：{e}"))?;
    }
    fs::create_dir_all(out_dir).map_err(|e| e.to_string())?;

    let mut extracted: u64 = 0;
    let mut buf = [0u8; 64 * 1024];
    for i in 0..zip.len() {
        let mut entry = zip
            .by_index(i)
            .map_err(|e| format!("读取 zip 条目失败：{e}"))?;
        let Some(rel_path) = entry.enclosed_name() else {
            return Err("压缩包包含不安全路径，已拒绝解压".to_string());
        };
        let dest = out_dir.join(rel_path);
        if entry.is_dir() {
            fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
            continue;
        }
        if let Some(parent) = dest.parent() {
            if !parent.exists() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
        }
        if extracted.saturating_add(entry.size()) > MAX_EXTRACT_BYTES {
            return Err(format!(
                "解压体积超过上限（{} MiB）",
                MAX_EXTRACT_BYTES / (1024 * 1024)
            ));
        }
        let out_file = File::create(&dest)
            .map_err(|e| format!("创建解压文件失败（{}）：{e}", dest.display()))?;
        let mut writer = BufWriter::new(out_file);
        loop {
            let n = entry
                .read(&mut buf)
                .map_err(|e| format!("读取 zip 数据失败：{e}"))?;
            if n == 0 {
                break;
            }
            extracted = extracted.saturating_add(n as u64);
            if extracted > MAX_EXTRACT_BYTES {
                return Err(format!(
                    "解压体积超过上限（{} MiB）",
                    MAX_EXTRACT_BYTES / (1024 * 1024)
                ));
            }
            writer
                .write_all(&buf[..n])
                .map_err(|e| format!("写入解压文件失败：{e}"))?;
        }
        writer.flush().map_err(|e| e.to_string())?;
    }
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
    slot: SlotId,
    path: &Path,
    eval_file: Option<&Path>,
) -> Result<EngineConfigDto, String> {
    state.configure_slot_sync(
        slot,
        EngineConfigArgs {
            path: path.display().to_string(),
            working_dir: Some(engine_dir(path).display().to_string()),
            eval_file: eval_file.map(|p| p.display().to_string()),
            protocol: None,
        },
    )
}

const NON_EXECUTABLE_EXTENSIONS: &[&str] = &[
    "7z", "zip", "rar", "tar", "gz", "tgz", "xz", "bz2", "dmg", "pkg", "msi", "dll", "dylib", "so",
    "nnue", "bin", "obk", "pgn", "xqf", "fen", "json", "txt", "md", "log", "csv", "png", "jpg",
    "jpeg", "webp", "bmp", "gif", "svg", "pdf", "doc", "docx",
];

const UNSUPPORTED_ARCHIVE_EXTENSIONS: &[&str] =
    &["rar", "tar", "gz", "tgz", "xz", "bz2", "dmg", "pkg", "msi"];

fn read_file_magic(path: &Path) -> Result<Vec<u8>, String> {
    let mut f = File::open(path).map_err(|e| format!("无法读取所选文件：{e}"))?;
    let mut buf = [0u8; 8];
    let n = f
        .read(&mut buf)
        .map_err(|e| format!("读取所选文件头失败：{e}"))?;
    Ok(buf[..n].to_vec())
}

fn has_executable_magic(header: &[u8]) -> bool {
    if header.len() < 2 {
        return false;
    }
    // Windows PE (.exe)
    if header.starts_with(b"MZ") {
        return true;
    }
    // Unix script
    if header.starts_with(b"#!") {
        return true;
    }
    if header.len() < 4 {
        return false;
    }
    // Linux ELF
    if header.starts_with(b"\x7fELF") {
        return true;
    }
    // macOS Mach-O (32/64 LE/BE) & Universal Fat binary
    matches!(
        &header[..4],
        [0xCF, 0xFA, 0xED, 0xFE]
            | [0xFE, 0xED, 0xFA, 0xCF]
            | [0xCE, 0xFA, 0xED, 0xFE]
            | [0xFE, 0xED, 0xFA, 0xCE]
            | [0xCA, 0xFE, 0xBA, 0xBE]
            | [0xBE, 0xBA, 0xFE, 0xCA]
    )
}

pub(crate) fn validate_engine_binary_file(path: &Path) -> Result<(), String> {
    if !path.is_file() {
        return Err("所选路径不是有效文件，请选择引擎可执行文件。".to_string());
    }
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !ext.is_empty() && NON_EXECUTABLE_EXTENSIONS.contains(&ext.as_str()) {
        return Err(format!(
            "不支持的文件类型「.{ext}」，请选择适用于当前系统的引擎可执行文件。"
        ));
    }
    let header = read_file_magic(path)?;
    if !has_executable_magic(&header) {
        return Err(
            "所选文件不是有效的引擎可执行文件，请选择适用于当前系统的引擎程序。".to_string(),
        );
    }
    Ok(())
}

fn validate_engine_archive_file(path: &Path, ext: &str) -> Result<(), String> {
    if !path.is_file() {
        return Err("所选路径不是有效文件，请选择引擎压缩包。".to_string());
    }
    let header = read_file_magic(path)?;
    match ext {
        "7z" => {
            if !header.starts_with(&[0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C]) {
                return Err("所选 .7z 文件格式无效，请确认选择了完整的 7z 引擎压缩包。".to_string());
            }
        }
        "zip"
            if !(header.starts_with(b"PK\x03\x04")
                || header.starts_with(b"PK\x05\x06")
                || header.starts_with(b"PK\x07\x08")) =>
        {
            return Err("所选 .zip 文件格式无效，请确认选择了完整的 ZIP 引擎压缩包。".to_string());
        }
        _ => {}
    }
    Ok(())
}

fn import_archive_sync(
    app: &AppHandle,
    state: &EngineState,
    picked_path: &Path,
    slot: SlotId,
) -> Result<EngineConfigDto, String> {
    let slot_label = match slot {
        SlotId::Primary => "主引擎",
        SlotId::Secondary => "副引擎",
    };
    let ext = picked_path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    if ext != "7z" && ext != "zip" {
        if UNSUPPORTED_ARCHIVE_EXTENSIONS.contains(&ext.as_str()) {
            return Err(format!(
                "暂不支持 .{ext} 格式压缩包，请先解压后再选择引擎可执行文件，或导入 .7z / .zip 压缩包。"
            ));
        }
        validate_engine_binary_file(picked_path)?;
        emit_progress(app, "ready", &format!("正在启用{slot_label}…"), 1, 1);
        return apply_config(state, slot, picked_path, None);
    }

    validate_engine_archive_file(picked_path, &ext)?;
    let dir = install_dir_for_slot(app, slot)?;
    emit_progress(
        app,
        "extract",
        &format!("正在解压{slot_label}压缩包…"),
        0,
        1,
    );
    if ext == "7z" {
        extract_7z(picked_path, &dir)?;
    } else {
        extract_zip(picked_path, &dir)?;
    }
    emit_progress(app, "extract", "解压完成", 1, 1);

    let (bin, nnue) = probe_install(&dir).ok_or_else(|| {
        format!(
            "压缩包中未找到适用于当前系统的引擎可执行文件（已解压至 {}），请重新点击「导入本地引擎」直接选择解压后的可执行文件。",
            dir.display()
        )
    })?;
    ensure_executable(&bin)?;
    emit_progress(app, "ready", &format!("正在启用{slot_label}…"), 1, 1);
    apply_config(state, slot, &bin, nnue.as_deref())
}

#[tauri::command]
pub async fn engine_import_archive(
    app: AppHandle,
    state: State<'_, Arc<EngineState>>,
    slot: Option<String>,
) -> Result<Option<EngineConfigDto>, String> {
    let target_slot = parse_import_slot(slot.as_deref())?;
    let title = match target_slot {
        SlotId::Primary => "选择主引擎压缩包（.7z / .zip）或可执行文件",
        SlotId::Secondary => "选择副引擎压缩包（.7z / .zip）或可执行文件",
    };
    let dialog = rfd::AsyncFileDialog::new().set_title(title);
    #[cfg(target_os = "windows")]
    let dialog = dialog.add_filter(
        "引擎压缩包或程序 (*.7z, *.zip, *.exe)",
        &["7z", "zip", "exe"],
    );
    let picked = dialog.pick_file().await;
    let Some(handle) = picked else {
        return Ok(None);
    };
    let archive_path = handle.path().to_path_buf();
    let app2 = app.clone();
    let state2 = Arc::clone(state.inner());
    let dto = tauri::async_runtime::spawn_blocking(move || {
        import_archive_sync(&app2, &state2, &archive_path, target_slot)
    })
    .await
    .map_err(|e| format!("导入引擎任务失败：{e}"))??;
    Ok(Some(dto))
}

#[tauri::command]
pub fn engine_open_guide_page(app: AppHandle) -> Result<(), String> {
    tauri_plugin_opener::OpenerExt::opener(&app)
        .open_url(EXTERNAL_ENGINES_GUIDE_URL, None::<&str>)
        .map_err(|e| format!("无法打开浏览器：{e}"))
}

#[cfg(test)]
mod tests {
    use super::{binary_platform_rank, extract_zip, find_binary};
    use std::fs::{self, File};
    use std::io::Write;
    use std::path::PathBuf;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    fn temp_test_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "xiangqix_{tag}_{}_{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn extract_zip_extracts_valid_entries_and_rejects_zip_slip() {
        let root = temp_test_dir("zip_ok");
        let zip_path = root.join("engine.zip");
        let out_dir = root.join("out");

        {
            let f = File::create(&zip_path).unwrap();
            let mut zw = ZipWriter::new(f);
            zw.start_file("sub/eval.nnue", SimpleFileOptions::default())
                .unwrap();
            zw.write_all(b"nnue-bytes").unwrap();
            zw.finish().unwrap();
        }

        extract_zip(&zip_path, &out_dir).expect("valid zip extracts");
        assert_eq!(
            fs::read(out_dir.join("sub/eval.nnue")).unwrap(),
            b"nnue-bytes"
        );

        let evil_zip = root.join("evil.zip");
        {
            let f = File::create(&evil_zip).unwrap();
            let mut zw = ZipWriter::new(f);
            zw.start_file("../escape.txt", SimpleFileOptions::default())
                .unwrap();
            zw.write_all(b"nope").unwrap();
            zw.finish().unwrap();
        }

        let err = extract_zip(&evil_zip, &out_dir).expect_err("zip-slip must fail");
        assert!(err.contains("不安全路径"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn find_binary_prefers_platform_universal_and_skips_docs() {
        let root = temp_test_dir("find_bin");
        fs::write(root.join("LICENSE"), "license-text").unwrap();
        fs::write(root.join("README.md"), "docs").unwrap();
        fs::write(root.join("eval.nnue"), "weights").unwrap();

        let generic_name = if cfg!(windows) {
            "my-uci-tool.exe"
        } else {
            "my-uci-tool"
        };
        fs::write(root.join(generic_name), "bin").unwrap();
        assert_eq!(find_binary(&root), Some(root.join(generic_name)));

        let universal_name = if cfg!(target_os = "macos") {
            "uci-engine-MacOS-universal"
        } else if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
            "uci-engine-Windows-x86-64-universal.exe"
        } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
            "uci-engine-Linux-x86-64-universal"
        } else if cfg!(windows) {
            "uci-engine.exe"
        } else {
            "uci-engine"
        };
        fs::write(root.join(universal_name), "eng").unwrap();
        assert_eq!(find_binary(&root), Some(root.join(universal_name)));

        // 历史导入的第三方二进制即使名称里带 universal 也不再参与自动发现。
        let legacy_name = universal_name.replace("uci-engine", "Pikafish");
        fs::write(root.join(&legacy_name), "legacy").unwrap();
        assert_eq!(find_binary(&root), Some(root.join(universal_name)));

        let _ = fs::remove_dir_all(&root);
    }

    const MULTI_PLATFORM_ARCHIVE: [&str; 4] = [
        "uci-engine-Android-arm64-universal",
        "uci-engine-Linux-x86-64-universal",
        "uci-engine-MacOS-universal",
        "uci-engine-Windows-x86-64-universal.exe",
    ];

    fn accepted() -> Vec<&'static str> {
        MULTI_PLATFORM_ARCHIVE
            .iter()
            .copied()
            .filter(|n| binary_platform_rank(n).is_some())
            .collect()
    }

    #[test]
    fn picks_at_most_one_platform_binary() {
        let picked = accepted();
        assert!(picked.len() <= 1, "accepted: {picked:?}");
    }

    #[test]
    fn matches_host_platform() {
        let expected = if cfg!(target_os = "macos") {
            Some("uci-engine-MacOS-universal")
        } else if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
            Some("uci-engine-Windows-x86-64-universal.exe")
        } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
            Some("uci-engine-Linux-x86-64-universal")
        } else {
            None
        };
        assert_eq!(accepted().first().copied(), expected);
    }
}

#[cfg(test)]
mod zip_slip_tests {
    use super::sanitize_7z_relative_path;

    #[test]
    fn sanitize_7z_relative_path_rejects_traversal() {
        assert!(sanitize_7z_relative_path("../evil.sh").is_err());
        assert!(sanitize_7z_relative_path("a/../../evil").is_err());
        assert!(sanitize_7z_relative_path("/etc/passwd").is_err());
        assert!(sanitize_7z_relative_path("C:\\Windows\\System32\\evil.dll").is_err());
        assert!(sanitize_7z_relative_path(r"..\..\evil.exe").is_err());
        assert!(sanitize_7z_relative_path("pikafish/pikafish").is_ok());
    }
}

#[cfg(test)]
mod file_type_validation_tests {
    use super::{validate_engine_archive_file, validate_engine_binary_file};
    use std::fs::{self, File};
    use std::io::Write;
    use std::path::PathBuf;

    fn write_temp_file(name: &str, bytes: &[u8]) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "xiangqix_ft_{}_{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = fs::create_dir_all(&dir);
        let p = dir.join(name);
        let mut f = File::create(&p).unwrap();
        f.write_all(bytes).unwrap();
        p
    }

    #[test]
    fn archive_magic_validation() {
        let ok_zip = write_temp_file("ok.zip", b"PK\x03\x04rest");
        let bad_zip = write_temp_file("bad.zip", b"not a zip file");
        let ok_7z = write_temp_file("ok.7z", &[0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C, 0x00, 0x04]);
        let bad_7z = write_temp_file("bad.7z", b"\x89PNG\r\n\x1a\n");

        assert!(validate_engine_archive_file(&ok_zip, "zip").is_ok());
        assert!(validate_engine_archive_file(&bad_zip, "zip").is_err());
        assert!(validate_engine_archive_file(&ok_7z, "7z").is_ok());
        assert!(validate_engine_archive_file(&bad_7z, "7z").is_err());

        for p in [ok_zip, bad_zip, ok_7z, bad_7z] {
            let _ = fs::remove_file(p);
        }
    }

    #[test]
    fn binary_magic_and_extension_validation() {
        let pe = write_temp_file("engine.exe", b"MZ\x90\x00\x03\x00");
        let elf = write_temp_file("engine_linux", b"\x7fELF\x02\x01\x01\x00");
        let macho = write_temp_file("engine_mac", &[0xCF, 0xFA, 0xED, 0xFE, 0x07, 0x00]);
        let bad_ext = write_temp_file("fake.png", b"MZ\x90\x00");
        let bad_dll = write_temp_file("lib.dll", b"MZ\x90\x00");
        let bad_txt = write_temp_file("readme.txt", b"hello world");
        let bad_magic = write_temp_file("engine_plain", b"just plain text");

        assert!(validate_engine_binary_file(&pe).is_ok());
        assert!(validate_engine_binary_file(&elf).is_ok());
        assert!(validate_engine_binary_file(&macho).is_ok());
        assert!(validate_engine_binary_file(&bad_ext).is_err());
        assert!(validate_engine_binary_file(&bad_dll).is_err());
        assert!(validate_engine_binary_file(&bad_txt).is_err());
        assert!(validate_engine_binary_file(&bad_magic).is_err());

        for p in [pe, elf, macho, bad_ext, bad_dll, bad_txt, bad_magic] {
            let _ = fs::remove_file(p);
        }
    }
}
