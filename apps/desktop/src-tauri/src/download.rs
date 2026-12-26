//! Shared streaming HTTP download & SHA-256 verification helpers.

use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::Path;

use sha2::{Digest, Sha256};

/// 桌面端下载 UA。`XiangqiX-Desktop/` 前缀供 xiangqix-server 下载统计
/// 区分来源（website / desktop / other），版本号便于后续按客户端版本分析。
fn desktop_user_agent() -> String {
    format!(
        "XiangqiX-Desktop/{} (+{})",
        env!("CARGO_PKG_VERSION"),
        xq_rules::origin_host()
    )
}

const MAX_FETCH_TEXT_BYTES: u64 = 2 * 1024 * 1024;
const MAX_DOWNLOAD_FILE_BYTES: u64 = 2 * 1024 * 1024 * 1024;

fn shared_download_client() -> Result<&'static reqwest::blocking::Client, String> {
    static CLIENT: std::sync::OnceLock<Result<reqwest::blocking::Client, String>> =
        std::sync::OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::blocking::Client::builder()
                .user_agent(desktop_user_agent())
                .connect_timeout(std::time::Duration::from_secs(15))
                .pool_idle_timeout(std::time::Duration::from_secs(90))
                .build()
                .map_err(|e| format!("HTTP 客户端失败：{e}"))
        })
        .as_ref()
        .map_err(Clone::clone)
}

pub fn fetch_text(url: &str, timeout_secs: u64) -> Result<String, String> {
    let client = shared_download_client()?;
    let timeout = std::time::Duration::from_secs(timeout_secs.max(5));
    let mut last_err = String::new();
    for attempt in 0..2 {
        let send_res = client.get(url).timeout(timeout).send();
        match send_res {
            Ok(resp) => {
                let status = resp.status();
                if status.is_server_error() && attempt == 0 {
                    last_err = format!("请求失败：HTTP {}", status.as_u16());
                    std::thread::sleep(std::time::Duration::from_millis(350));
                    continue;
                }
                if !status.is_success() {
                    return Err(format!("请求失败：HTTP {}", status.as_u16()));
                }
                let mut bytes = Vec::new();
                resp.take(MAX_FETCH_TEXT_BYTES + 1)
                    .read_to_end(&mut bytes)
                    .map_err(|e| format!("读取响应失败：{e}"))?;
                if bytes.len() as u64 > MAX_FETCH_TEXT_BYTES {
                    return Err("响应体积超出安全上限（2 MiB）".to_string());
                }
                return String::from_utf8(bytes).map_err(|e| format!("响应不是有效 UTF-8：{e}"));
            }
            Err(e) => {
                last_err = format!("请求失败：{}", e.without_url());
                if attempt == 0 {
                    std::thread::sleep(std::time::Duration::from_millis(350));
                    continue;
                }
            }
        }
    }
    Err(last_err)
}

pub fn download_file_with_progress<F>(
    url: &str,
    dest: &Path,
    timeout_secs: u64,
    mut on_progress: F,
) -> Result<u64, String>
where
    F: FnMut(u64, u64),
{
    let client = shared_download_client()?;
    let timeout = std::time::Duration::from_secs(timeout_secs.max(15));
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }

    let existing_len = fs::metadata(dest).map(|m| m.len()).unwrap_or(0);
    let expected_range_prefix = format!("bytes {existing_len}-");
    let mut resp = if existing_len > 0 {
        let r = client
            .get(url)
            .timeout(timeout)
            .header(reqwest::header::RANGE, format!("bytes={existing_len}-"))
            .send()
            .map_err(|e| format!("下载失败：{}", e.without_url()))?;
        let bad_partial = r.status() == reqwest::StatusCode::PARTIAL_CONTENT
            && !r
                .headers()
                .get(reqwest::header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok())
                .is_some_and(|v| v.starts_with(&expected_range_prefix));
        if r.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE || bad_partial {
            let _ = fs::remove_file(dest);
            client
                .get(url)
                .timeout(timeout)
                .send()
                .map_err(|e| format!("下载失败：{}", e.without_url()))?
                .error_for_status()
                .map_err(|e| format!("下载失败：{}", e.without_url()))?
        } else {
            r.error_for_status()
                .map_err(|e| format!("下载失败：{}", e.without_url()))?
        }
    } else {
        client
            .get(url)
            .timeout(timeout)
            .send()
            .map_err(|e| format!("下载失败：{}", e.without_url()))?
            .error_for_status()
            .map_err(|e| format!("下载失败：{}", e.without_url()))?
    };

    let resuming = existing_len > 0 && resp.status() == reqwest::StatusCode::PARTIAL_CONTENT;
    let remaining = resp.content_length().unwrap_or(0);
    let total = if resuming && remaining > 0 {
        existing_len.saturating_add(remaining)
    } else {
        remaining
    };
    let mut file = if resuming {
        fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(dest)
            .map_err(|e| format!("无法续写临时文件：{e}"))?
    } else {
        File::create(dest).map_err(|e| format!("无法写入临时文件：{e}"))?
    };

    let mut buf = [0u8; 64 * 1024];
    let mut loaded = if resuming { existing_len } else { 0 };
    let mut last_emit = loaded;
    if loaded > 0 {
        on_progress(loaded, total.max(loaded));
    }
    // Throttle progress callbacks to roughly one per 256 KiB so the UI event
    // stream stays cheap; always emit the first and final updates.
    loop {
        let n = resp.read(&mut buf).map_err(|e| format!("下载中断：{e}"))?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n])
            .map_err(|e| format!("写入失败：{e}"))?;
        loaded += n as u64;
        if loaded > MAX_DOWNLOAD_FILE_BYTES {
            return Err("下载文件体积超出安全上限".to_string());
        }
        if loaded == 0 || loaded.saturating_sub(last_emit) >= 256 * 1024 {
            last_emit = loaded;
            on_progress(loaded, total);
        }
    }
    file.flush().map_err(|e| e.to_string())?;
    on_progress(loaded, total.max(loaded));
    Ok(loaded)
}

pub fn verify_sha256(path: &Path, expect_hex: &str) -> Result<(), String> {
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
    if got != expect_hex.trim().to_ascii_lowercase() {
        return Err(format!("SHA-256 校验失败：期望 {expect_hex}，实际 {got}。"));
    }
    Ok(())
}

static ATOMIC_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Cross-platform atomic file replacement: renames `src` over `dst`, handling
/// Windows `ERROR_ALREADY_EXISTS` by removing `dst` before retrying.
pub(crate) fn replace_file_atomic(src: &Path, dst: &Path) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    if let Err(err) = fs::rename(src, dst) {
        if dst.exists() {
            let _ = fs::remove_file(dst);
            if let Err(err2) = fs::rename(src, dst) {
                return Err(format!("原子替换文件失败：{err2}"));
            }
            return Ok(());
        }
        return Err(format!("原子替换文件失败：{err}"));
    }
    #[cfg(not(target_os = "windows"))]
    if let Err(err) = fs::rename(src, dst) {
        return Err(format!("原子替换文件失败：{err}"));
    }
    Ok(())
}

/// Atomically writes secret bytes to `path`, creating the temporary file with
/// owner-only `0o600` permissions on Unix so secrets are never world-readable.
pub fn atomic_write_secret_bytes(path: &Path, data: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
    }
    let seq = ATOMIC_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let fname = path.file_name().and_then(|s| s.to_str()).unwrap_or("file");
    let tmp = path.with_file_name(format!(".{fname}.tmp.{}.{seq}", std::process::id()));
    let write_res = (|| -> std::io::Result<()> {
        let mut opts = fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt as _;
            opts.mode(0o600);
        }
        let mut f = opts.open(&tmp)?;
        f.write_all(data)?;
        f.sync_all()?;
        Ok(())
    })();
    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(format!("写入临时凭据文件失败：{e}"));
    }
    if let Err(err) = replace_file_atomic(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    Ok(())
}

/// Atomically writes `data` to `path` via a same-directory temporary file,
/// `sync_all`, and cross-platform `rename`.
pub fn atomic_write_bytes(path: &Path, data: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目录失败：{e}"))?;
    }
    let seq = ATOMIC_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let fname = path.file_name().and_then(|s| s.to_str()).unwrap_or("file");
    let tmp = path.with_file_name(format!(".{fname}.tmp.{}.{seq}", std::process::id()));
    let write_res = (|| -> std::io::Result<()> {
        let mut f = File::create(&tmp)?;
        f.write_all(data)?;
        f.sync_all()?;
        Ok(())
    })();
    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(format!("写入临时文件失败：{e}"));
    }
    if let Err(err) = replace_file_atomic(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(err);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::atomic_write_bytes;

    #[test]
    fn atomic_write_creates_and_replaces_without_leftover_temps() {
        let base = std::env::temp_dir().join(format!(
            "xiangqix_atomic_test_{}_{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let target = base.join("nested").join("config.json");
        let _ = std::fs::remove_dir_all(&base);

        atomic_write_bytes(&target, b"{\"v\":1}").expect("first write");
        assert_eq!(std::fs::read(&target).unwrap(), b"{\"v\":1}");

        atomic_write_bytes(&target, b"{\"v\":2}").expect("overwrite");
        assert_eq!(std::fs::read(&target).unwrap(), b"{\"v\":2}");

        let entries: Vec<_> = std::fs::read_dir(target.parent().unwrap())
            .unwrap()
            .flatten()
            .collect();
        assert_eq!(entries.len(), 1);
        let _ = std::fs::remove_dir_all(&base);
    }
}
