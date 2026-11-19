//! One-click install of the recommended Pikafish build into app data.
//! Downloads the official GitHub release into the user's machine (not bundled).

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::download::{download_file_with_progress, verify_sha256};

use crate::engine_cmd::{EngineConfigArgs, EngineConfigDto, EngineState, SlotId};
use std::sync::Arc;
use xq_uci_host_desktop::engine_dir;

/// Pinned official release (update deliberately; verify SHA-256).
const PIKAFISH_TAG: &str = "Pikafish-2026-09-06";
const PIKAFISH_ASSET: &str = "Pikafish.2026-09-06.7z";
const PIKAFISH_URL: &str = "https://github.com/official-pikafish/Pikafish/releases/download/Pikafish-2026-09-06/Pikafish.2026-09-06.7z";
const PIKAFISH_SHA256: &str = "41952bbfe2520faceb5902c69e6ab4845cc999841d2b49a95cc1be7867a25e5b";
/// Cap uncompressed payload while extracting the official 7z (zip-bomb guard).
const MAX_EXTRACT_BYTES: u64 = 512 * 1024 * 1024;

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
    let loaded = download_file_with_progress(url, dest, 600, |loaded, total| {
        emit_progress(app, "download", "正在下载 Pikafish…", loaded, total);
    })?;
    emit_progress(app, "download", "下载完成", loaded, loaded);
    Ok(())
}

fn extract_7z(archive: &Path, out_dir: &Path) -> Result<(), String> {
    use std::io::{BufWriter, Read, Write};

    if out_dir.exists() {
        fs::remove_dir_all(out_dir).map_err(|e| format!("清理旧目录失败：{e}"))?;
    }
    fs::create_dir_all(out_dir).map_err(|e| e.to_string())?;

    let mut extracted: u64 = 0;
    sevenz_rust::decompress_file_with_extract_fn(archive, out_dir, |entry, reader, dest| {
        if entry.is_directory() {
            if !dest.exists() {
                fs::create_dir_all(dest).map_err(sevenz_rust::Error::io)?;
            }
            return Ok(true);
        }
        if let Some(parent) = dest.parent() {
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
        let file = fs::File::create(dest).map_err(|e| {
            sevenz_rust::Error::io_msg(e, format!("创建解压文件失败：{}", dest.display()))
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

#[cfg_attr(
    not(all(target_os = "macos", target_arch = "x86_64")),
    allow(dead_code)
)]
fn read_u32_le(buf: &[u8], off: usize) -> Option<u32> {
    let bytes: [u8; 4] = buf.get(off..off + 4)?.try_into().ok()?;
    Some(u32::from_le_bytes(bytes))
}

/// Pikafish-2026-09-06 official macOS universal binary places `_i_*` ISA
/// initializer pointer arrays in `__DATA_CONST` with section type
/// `S_MOD_INIT_FUNC_POINTERS` (`0x9`). On Intel Macs without AVX-512, macOS `dyld4`
/// executes `_i_avx512` before `main()` and crashes with `SIGILL`, which in turn
/// makes `EngineHost` abort on failed startup. Meanwhile `main()` calls
/// `getsectiondata(..., "__DATA", "_i_<isa>", ...)`, expecting them in `__DATA`
/// as `S_REGULAR` (`0x0`). Patch the `x86_64` slice's `_i_*` sections only when
/// needed; leave `arm64` untouched.
#[cfg_attr(
    not(all(target_os = "macos", target_arch = "x86_64")),
    allow(dead_code)
)]
fn patch_macho_x86_64_slice_bytes(buf: &mut [u8], offset: usize, size: usize) -> bool {
    const MH_MAGIC_64: u32 = 0xfeed_facf;
    const CPU_TYPE_X86_64: u32 = 0x0100_0007;
    const LC_SEGMENT_64: u32 = 0x19;

    let Some(end) = offset.checked_add(size) else {
        return false;
    };
    if end > buf.len() || size < 32 {
        return false;
    }
    if read_u32_le(buf, offset) != Some(MH_MAGIC_64)
        || read_u32_le(buf, offset + 4) != Some(CPU_TYPE_X86_64)
    {
        return false;
    }
    let Some(ncmds) = read_u32_le(buf, offset + 16) else {
        return false;
    };
    let Some(sizeofcmds) = read_u32_le(buf, offset + 20) else {
        return false;
    };
    let cmds_start = offset + 32;
    let Some(cmds_end) = cmds_start.checked_add(sizeofcmds as usize) else {
        return false;
    };
    if cmds_end > end {
        return false;
    }

    let mut changed = false;
    let mut cmd_off = cmds_start;
    for _ in 0..ncmds {
        if cmd_off + 8 > cmds_end {
            break;
        }
        let Some(cmd) = read_u32_le(buf, cmd_off) else {
            break;
        };
        let Some(cmdsize) = read_u32_le(buf, cmd_off + 4).map(|v| v as usize) else {
            break;
        };
        if cmdsize < 8 || cmd_off + cmdsize > cmds_end {
            break;
        }
        if cmd == LC_SEGMENT_64 && cmdsize >= 72 {
            let nsects = read_u32_le(buf, cmd_off + 64).unwrap_or(0) as usize;
            let sects_bytes = nsects.saturating_mul(80);
            if 72 + sects_bytes <= cmdsize {
                let has_isa_init = (0..nsects).any(|s| {
                    let sect_off = cmd_off + 72 + s * 80;
                    buf.get(sect_off..sect_off + 3) == Some(b"_i_")
                });
                if has_isa_init {
                    let seg_slice = &mut buf[cmd_off + 8..cmd_off + 24];
                    if seg_slice.starts_with(b"__DATA_CONST\0") {
                        seg_slice.fill(0);
                        seg_slice[..6].copy_from_slice(b"__DATA");
                        changed = true;
                    }
                    for s in 0..nsects {
                        let sect_off = cmd_off + 72 + s * 80;
                        if buf.get(sect_off..sect_off + 3) != Some(b"_i_") {
                            continue;
                        }
                        let s_seg = &mut buf[sect_off + 16..sect_off + 32];
                        if !s_seg.starts_with(b"__DATA\0") {
                            s_seg.fill(0);
                            s_seg[..6].copy_from_slice(b"__DATA");
                            changed = true;
                        }
                        if let Some(flags) = read_u32_le(buf, sect_off + 64) {
                            let new_flags = flags & !0xff;
                            if new_flags != flags {
                                buf[sect_off + 64..sect_off + 68]
                                    .copy_from_slice(&new_flags.to_le_bytes());
                                changed = true;
                            }
                        }
                    }
                }
            }
        }
        cmd_off += cmdsize;
    }
    changed
}

#[cfg_attr(
    not(all(target_os = "macos", target_arch = "x86_64")),
    allow(dead_code)
)]
fn patch_macho_in_memory(buf: &mut [u8]) -> bool {
    const FAT_MAGIC_BE: u32 = 0xcafe_babe;
    const MH_MAGIC_64_LE: u32 = 0xfeed_facf;

    if buf.len() < 8 {
        return false;
    }
    let be_magic = u32::from_be_bytes([buf[0], buf[1], buf[2], buf[3]]);
    if be_magic == FAT_MAGIC_BE {
        let nfat = u32::from_be_bytes([buf[4], buf[5], buf[6], buf[7]]) as usize;
        if nfat > 16 || 8 + nfat.saturating_mul(20) > buf.len() {
            return false;
        }
        let mut changed = false;
        for i in 0..nfat {
            let entry = 8 + i * 20;
            let offset = u32::from_be_bytes([
                buf[entry + 8],
                buf[entry + 9],
                buf[entry + 10],
                buf[entry + 11],
            ]) as usize;
            let size = u32::from_be_bytes([
                buf[entry + 12],
                buf[entry + 13],
                buf[entry + 14],
                buf[entry + 15],
            ]) as usize;
            if patch_macho_x86_64_slice_bytes(buf, offset, size) {
                changed = true;
            }
        }
        return changed;
    }

    let le_magic = u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]);
    if le_magic == MH_MAGIC_64_LE {
        return patch_macho_x86_64_slice_bytes(buf, 0, buf.len());
    }
    false
}

#[cfg(all(target_os = "macos", target_arch = "x86_64"))]
fn patch_macos_x86_64_universal_macho(path: &Path) -> Result<(), String> {
    let mut data = fs::read(path).map_err(|e| format!("读取引擎文件失败：{e}"))?;
    let changed = patch_macho_in_memory(&mut data);
    if changed {
        let tmp = path.with_extension("patched.tmp");
        fs::write(&tmp, &data).map_err(|e| format!("写入修补后引擎失败：{e}"))?;
        fs::rename(&tmp, path).map_err(|e| {
            let _ = fs::remove_file(&tmp);
            format!("替换修补后引擎失败：{e}")
        })?;
    }
    let _ = std::process::Command::new("/usr/bin/xattr")
        .arg("-cr")
        .arg(path)
        .status();
    // Always re-sign on x86_64 macOS (even if already patched earlier) so an unsigned
    // patched binary cannot be killed with SIGKILL (Code Signature Invalid).
    let out = std::process::Command::new("/usr/bin/codesign")
        .args(["--force", "--sign", "-"])
        .arg(path)
        .output()
        .map_err(|e| format!("重签修补后引擎失败：{e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("codesign 重签引擎失败：{}", stderr.trim()));
    }
    Ok(())
}

#[cfg(unix)]
fn ensure_executable(path: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    patch_macos_x86_64_universal_macho(path)?;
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
    state.configure_slot_sync(
        SlotId::Primary,
        EngineConfigArgs {
            path: path.display().to_string(),
            working_dir: Some(engine_dir(path).display().to_string()),
            eval_file: eval_file.map(|p| p.display().to_string()),
            protocol: None,
        },
    )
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
    use super::{binary_platform_rank, patch_macho_in_memory};

    #[test]
    fn patches_synthetic_universal_x86_64_isa_sections() {
        // Construct a minimal FAT binary with one x86_64 Mach-O slice holding one
        // LC_SEGMENT_64("__DATA_CONST") and two sections (`__got` type 0x6 and
        // `_i_avx512` type 0x9). Verify only `_i_avx512` & segment rename occur.
        let slice_off = 32usize;
        let cmdsize = 72 + 2 * 80;
        let slice_size = 32 + cmdsize;
        let mut buf = vec![0u8; slice_off + slice_size];

        // Fat header: magic=0xcafebabe, nfat=1, arch[0]=(x86_64, 3, offset=32, size=slice_size, 12)
        buf[0..4].copy_from_slice(&0xcafe_babeu32.to_be_bytes());
        buf[4..8].copy_from_slice(&1u32.to_be_bytes());
        buf[8..12].copy_from_slice(&0x0100_0007u32.to_be_bytes());
        buf[16..20].copy_from_slice(&(slice_off as u32).to_be_bytes());
        buf[20..24].copy_from_slice(&(slice_size as u32).to_be_bytes());

        // Mach-O 64 header
        buf[slice_off..slice_off + 4].copy_from_slice(&0xfeed_facfu32.to_le_bytes());
        buf[slice_off + 4..slice_off + 8].copy_from_slice(&0x0100_0007u32.to_le_bytes());
        buf[slice_off + 16..slice_off + 20].copy_from_slice(&1u32.to_le_bytes());
        buf[slice_off + 20..slice_off + 24].copy_from_slice(&(cmdsize as u32).to_le_bytes());

        // LC_SEGMENT_64
        let cmd = slice_off + 32;
        buf[cmd..cmd + 4].copy_from_slice(&0x19u32.to_le_bytes());
        buf[cmd + 4..cmd + 8].copy_from_slice(&(cmdsize as u32).to_le_bytes());
        buf[cmd + 8..cmd + 20].copy_from_slice(b"__DATA_CONST");
        buf[cmd + 64..cmd + 68].copy_from_slice(&2u32.to_le_bytes());

        // Section 0: __got, __DATA_CONST, flags=0x6
        let s0 = cmd + 72;
        buf[s0..s0 + 5].copy_from_slice(b"__got");
        buf[s0 + 16..s0 + 28].copy_from_slice(b"__DATA_CONST");
        buf[s0 + 64..s0 + 68].copy_from_slice(&0x6u32.to_le_bytes());

        // Section 1: _i_avx512, __DATA_CONST, flags=0x9
        let s1 = s0 + 80;
        buf[s1..s1 + 9].copy_from_slice(b"_i_avx512");
        buf[s1 + 16..s1 + 28].copy_from_slice(b"__DATA_CONST");
        buf[s1 + 64..s1 + 68].copy_from_slice(&0x9u32.to_le_bytes());

        assert!(patch_macho_in_memory(&mut buf));
        assert_eq!(&buf[cmd + 8..cmd + 15], b"__DATA\0");
        assert_eq!(&buf[s0 + 64..s0 + 68], &0x6u32.to_le_bytes());
        assert_eq!(&buf[s1 + 16..s1 + 23], b"__DATA\0");
        assert_eq!(&buf[s1 + 64..s1 + 68], &0x0u32.to_le_bytes());
        // Idempotent second call
        assert!(!patch_macho_in_memory(&mut buf));
    }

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
