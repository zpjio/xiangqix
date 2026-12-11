//! Pinned builtin `.xqnn` manifest + path resolution for the bundled evaluator.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use sha2::{Digest, Sha256};
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Manager};

#[derive(Clone, Debug, Deserialize)]
pub(crate) struct EngineNetManifest {
    pub file: String,
    pub bytes: u64,
    pub sha256: String,
}

pub(crate) fn manifest() -> Result<EngineNetManifest, String> {
    let raw = include_str!("../engine-net.json");
    let manifest: EngineNetManifest =
        serde_json::from_str(raw).map_err(|e| format!("engine-net.json 解析失败：{e}"))?;
    if !valid_net_filename(&manifest.file) {
        return Err(format!(
            "engine-net.json 的 file 必须是单个 *.xqnn 或 *.xqpack 文件名，收到 {}",
            manifest.file
        ));
    }
    Ok(manifest)
}

fn valid_net_filename(file: &str) -> bool {
    !file.is_empty()
        && (file.ends_with(".xqnn") || file.ends_with(".xqpack"))
        && !file.contains("..")
        && file
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-')
}

#[cfg(test)]
fn dev_resource_path(manifest: &EngineNetManifest) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources/nets")
        .join(&manifest.file)
}

fn verify_net_file(path: &Path, manifest: &EngineNetManifest) -> Result<PathBuf, String> {
    if !path.is_file() {
        return Err(format!("未找到文件：{}", path.display()));
    }
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    let mut size = 0u64;
    loop {
        let n = file.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        size += n as u64;
    }
    if size != manifest.bytes {
        return Err(format!("权重大小 {size} 字节，期望 {}", manifest.bytes));
    }
    let hash = format!("{:x}", hasher.finalize());
    if !hash.eq_ignore_ascii_case(&manifest.sha256) {
        return Err(format!("权重 SHA256 不匹配（got {hash}）"));
    }
    Ok(path.to_path_buf())
}

/// Resolves the single bundled builtin net. There is no second path and no HCE fallback.
pub(crate) fn resolve_builtin_eval_file(app: &AppHandle) -> Result<PathBuf, String> {
    let manifest = manifest()?;
    let packed = app
        .path()
        .resolve(format!("nets/{}", manifest.file), BaseDirectory::Resource)
        .map_err(|e| format!("无法定位内置权重资源：{e}"))?;
    verify_net_file(&packed, &manifest).map_err(|e| {
        format!(
            "内置引擎权重 {} 不可用（{}）。请运行 ./scripts/fetch-engine-net.sh 后重新启动",
            manifest.file, e
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manifest_matches_shipped_v7_0_net() {
        let m = manifest().unwrap();
        assert_eq!(m.file, "xiangqix_v7_0.xqnn");
        assert_eq!(m.bytes, 7_930_060);
        assert_eq!(
            m.sha256,
            "668065445f8c3ec21bc7c40cfc349a5717a114a4e8840d6e3fb168a6039b94c6"
        );
        let dev = dev_resource_path(&m);
        if dev.is_file() {
            verify_net_file(&dev, &m).expect("local nets dir should match manifest when present");
        }
    }
}
