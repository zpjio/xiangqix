//! Pinned builtin engine assets (`.xqnn`, `.xqbook`, `.xqtb`) manifest + verification.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use sha2::{Digest, Sha256};
use tauri::path::BaseDirectory;
use tauri::{AppHandle, Manager};

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EngineNetManifest {
    pub file: String,
    pub bytes: u64,
    pub sha256: String,
    pub book_file: Option<String>,
    pub book_bytes: Option<u64>,
    pub book_sha256: Option<String>,
    pub tablebase_bytes: Option<u64>,
    pub tablebase_sha256: Option<String>,
    pub tablebase_url: Option<String>,
    pub tablebase_unique_shards: Option<usize>,
    pub tablebase_pack_file: Option<String>,
    pub tablebase_pack_bytes: Option<u64>,
    pub tablebase_pack_sha256: Option<String>,
    pub tablebase_pack_url: Option<String>,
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
    if let Some(ref book) = manifest.book_file {
        if !valid_book_filename(book) {
            return Err(format!(
                "engine-net.json 的 bookFile 必须是单个 *.xqbook 或 *.xqpack 文件名，收到 {book}"
            ));
        }
    }
    if let Some(ref tb_pack) = manifest.tablebase_pack_file {
        if !valid_tablebase_pack_filename(tb_pack) {
            return Err(format!(
                "engine-net.json 的 tablebasePackFile 必须是单个 *.xqpack 文件名，收到 {tb_pack}"
            ));
        }
    }
    Ok(manifest)
}

fn safe_single_filename(file: &str) -> bool {
    !file.is_empty()
        && !file.contains("..")
        && file
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-')
}

fn valid_net_filename(file: &str) -> bool {
    safe_single_filename(file) && (file.ends_with(".xqnn") || file.ends_with(".xqpack"))
}

fn valid_book_filename(file: &str) -> bool {
    safe_single_filename(file) && (file.ends_with(".xqbook") || file.ends_with(".xqpack"))
}

fn valid_tablebase_pack_filename(file: &str) -> bool {
    safe_single_filename(file) && file.ends_with(".xqpack")
}

#[cfg(any(test, debug_assertions))]
fn dev_resource_path(manifest: &EngineNetManifest) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources/nets")
        .join(&manifest.file)
}

#[cfg(any(test, debug_assertions))]
fn dev_book_path(file: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources/books")
        .join(file)
}

#[cfg(any(test, debug_assertions))]
fn dev_tablebase_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/tablebase")
}

/// Checks if a file path uses the encrypted `.xqpack` container extension.
pub(crate) fn is_xqpack_path(path: &Path) -> bool {
    path.extension()
        .and_then(|s| s.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("xqpack"))
}

/// Resolves a bundled `.xqpack` tablebase bundle (`tablebasePackFile`) if configured and valid.
pub(crate) fn resolve_builtin_tablebase_pack(app: &AppHandle) -> Option<PathBuf> {
    let manifest = manifest().ok()?;
    let file = manifest.tablebase_pack_file.as_deref()?;
    let expected_bytes = manifest.tablebase_pack_bytes?;
    let expected_sha = manifest.tablebase_pack_sha256.as_deref()?;

    let packed = app
        .path()
        .resolve(format!("tablebase/{file}"), BaseDirectory::Resource)
        .ok()?;
    #[cfg(debug_assertions)]
    let candidate = if packed.is_file() {
        packed
    } else {
        dev_tablebase_dir().join(file)
    };
    #[cfg(not(debug_assertions))]
    let candidate = packed;

    verify_file_digest(&candidate, expected_bytes, expected_sha, "残局库").ok()
}

fn verify_file_digest(
    path: &Path,
    expected_bytes: u64,
    expected_sha256: &str,
    label: &str,
) -> Result<PathBuf, String> {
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
    if size != expected_bytes {
        return Err(format!("{label}大小 {size} 字节，期望 {expected_bytes}"));
    }
    let hash = format!("{:x}", hasher.finalize());
    if !hash.eq_ignore_ascii_case(expected_sha256) {
        return Err(format!("{label} SHA256 不匹配（got {hash}）"));
    }
    Ok(path.to_path_buf())
}

fn count_xqtb_shards(dir: &Path) -> Result<usize, String> {
    if !dir.is_dir() {
        return Err(format!("未找到残局库目录：{}", dir.display()));
    }
    let count = fs::read_dir(dir)
        .map_err(|e| e.to_string())?
        .flatten()
        .filter(|entry| {
            let p = entry.path();
            p.is_file()
                && p.extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case("xqtb"))
        })
        .count();
    if count == 0 {
        return Err(format!(
            "残局库目录为空（无 *.xqtb 分片）：{}",
            dir.display()
        ));
    }
    Ok(count)
}

/// Resolves the single bundled builtin net. There is no second path and no HCE fallback.
pub(crate) fn resolve_builtin_eval_file(app: &AppHandle) -> Result<PathBuf, String> {
    let manifest = manifest()?;
    let packed = app
        .path()
        .resolve(format!("nets/{}", manifest.file), BaseDirectory::Resource)
        .map_err(|e| format!("无法定位内置权重资源：{e}"))?;
    #[cfg(debug_assertions)]
    let candidate = if packed.is_file() {
        packed
    } else {
        dev_resource_path(&manifest)
    };
    #[cfg(not(debug_assertions))]
    let candidate = packed;

    verify_file_digest(&candidate, manifest.bytes, &manifest.sha256, "权重").map_err(|e| {
        format!(
            "内置引擎权重 {} 不可用（{}）。请运行 ./scripts/fetch-engine-net.sh 后重新启动",
            manifest.file, e
        )
    })
}

/// Resolves the bundled official `.xqbook` opening book when present and verified.
pub(crate) fn resolve_builtin_book_file(app: &AppHandle) -> Result<PathBuf, String> {
    let manifest = manifest()?;
    let file = manifest
        .book_file
        .as_deref()
        .ok_or_else(|| "engine-net.json 未配置 bookFile".to_string())?;
    let expected_bytes = manifest
        .book_bytes
        .ok_or_else(|| "engine-net.json 未配置 bookBytes".to_string())?;
    let expected_sha = manifest
        .book_sha256
        .as_deref()
        .ok_or_else(|| "engine-net.json 未配置 bookSha256".to_string())?;

    let packed = app
        .path()
        .resolve(format!("books/{file}"), BaseDirectory::Resource)
        .map_err(|e| format!("无法定位内置开局库资源：{e}"))?;
    #[cfg(debug_assertions)]
    let candidate = if packed.is_file() {
        packed
    } else {
        dev_book_path(file)
    };
    #[cfg(not(debug_assertions))]
    let candidate = packed;

    verify_file_digest(&candidate, expected_bytes, expected_sha, "开局库").map_err(|e| {
        format!("内置开局库 {file} 不可用（{e}）。请运行 ./scripts/fetch-engine-net.sh 后重试")
    })
}

/// Resolves the bundled `.xqtb` tablebase directory when at least one shard is present.
pub(crate) fn resolve_builtin_tablebase_dir(app: &AppHandle) -> Result<(PathBuf, usize), String> {
    let manifest = manifest()?;
    let packed = app
        .path()
        .resolve("tablebase", BaseDirectory::Resource)
        .map_err(|e| format!("无法定位内置残局库目录：{e}"))?;
    #[cfg(debug_assertions)]
    let candidate = if count_xqtb_shards(&packed).is_ok() {
        packed
    } else {
        dev_tablebase_dir()
    };
    #[cfg(not(debug_assertions))]
    let candidate = packed;

    let count = count_xqtb_shards(&candidate).map_err(|e| {
        format!("内置残局库不可用（{e}）。请运行 ./scripts/fetch-engine-net.sh 后重试")
    })?;
    if let Some(expected) = manifest.tablebase_unique_shards {
        if count < expected {
            eprintln!(
                "xiangqix builtin tablebase warning: found {count} shards, expected {expected}"
            );
        }
    }
    Ok((candidate, count))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manifest_matches_shipped_v7_0_assets() {
        let m = manifest().unwrap();
        // 内置资产已切换为 key_id=1 的 .xqpack 加密容器（Tier 1 seed 派生）。
        assert_eq!(m.file, "xiangqix_v7_0.xqpack");
        assert_eq!(m.bytes, 7_930_124);
        assert_eq!(
            m.sha256,
            "3cd74174d4ec84f3593579bd59ef8400ae0801020747ad6ed6fbd32d2c1aa134"
        );
        let dev = dev_resource_path(&m);
        if dev.is_file() {
            verify_file_digest(&dev, m.bytes, &m.sha256, "权重加密包")
                .expect("local nets dir should match manifest when present");
        }

        assert_eq!(m.book_file.as_deref(), Some("xiangqix_book_v7.xqpack"));
        assert_eq!(m.book_bytes, Some(196_608));
        assert_eq!(
            m.book_sha256.as_deref(),
            Some("1ea9bf036658a7f87c48441d0c6812d17fcdb41be66748bb0085f22650917ebd")
        );
        let dev_book = dev_book_path(m.book_file.as_deref().unwrap());
        if dev_book.is_file() {
            verify_file_digest(
                &dev_book,
                m.book_bytes.unwrap(),
                m.book_sha256.as_deref().unwrap(),
                "开局库加密包",
            )
            .expect("local books dir should match manifest when present");
        }

        assert_eq!(
            m.tablebase_pack_file.as_deref(),
            Some("xiangqix_tb_v7.xqpack")
        );
        assert_eq!(m.tablebase_pack_bytes, Some(45_493_268));
        assert_eq!(
            m.tablebase_pack_sha256.as_deref(),
            Some("746accf7883c2a0bd10e02cb5cef8d14057ff7e95b7c6ebf2f582a379cf2789e")
        );
        let dev_tb_pack = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources/tablebase")
            .join(m.tablebase_pack_file.as_deref().unwrap());
        if dev_tb_pack.is_file() {
            verify_file_digest(
                &dev_tb_pack,
                m.tablebase_pack_bytes.unwrap(),
                m.tablebase_pack_sha256.as_deref().unwrap(),
                "残局库加密包",
            )
            .expect("local tablebase pack should match manifest when present");
        }
        assert!(m
            .tablebase_pack_url
            .as_deref()
            .is_some_and(|u| u.starts_with("https://api.xiangqix.com/v1/download/")));
        assert_eq!(m.tablebase_unique_shards, Some(25));
    }
}
