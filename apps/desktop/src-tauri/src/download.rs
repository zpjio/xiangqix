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

pub fn fetch_text(url: &str, timeout_secs: u64) -> Result<String, String> {
    let client = reqwest::blocking::Client::builder()
        .user_agent(desktop_user_agent())
        .timeout(std::time::Duration::from_secs(timeout_secs.max(5)))
        .build()
        .map_err(|e| format!("HTTP 客户端失败：{e}"))?;
    let resp = client
        .get(url)
        .send()
        .map_err(|e| format!("请求失败：{e}"))?
        .error_for_status()
        .map_err(|e| format!("请求失败：{e}"))?;
    resp.text().map_err(|e| format!("读取响应失败：{e}"))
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
    let client = reqwest::blocking::Client::builder()
        .user_agent(desktop_user_agent())
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(timeout_secs.max(15)))
        .build()
        .map_err(|e| format!("HTTP 客户端失败：{e}"))?;
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }

    let existing_len = fs::metadata(dest).map(|m| m.len()).unwrap_or(0);
    let expected_range_prefix = format!("bytes {existing_len}-");
    let mut resp = if existing_len > 0 {
        let r = client
            .get(url)
            .header(reqwest::header::RANGE, format!("bytes={existing_len}-"))
            .send()
            .map_err(|e| format!("下载失败：{e}"))?;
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
                .send()
                .map_err(|e| format!("下载失败：{e}"))?
                .error_for_status()
                .map_err(|e| format!("下载失败：{e}"))?
        } else {
            r.error_for_status().map_err(|e| format!("下载失败：{e}"))?
        }
    } else {
        client
            .get(url)
            .send()
            .map_err(|e| format!("下载失败：{e}"))?
            .error_for_status()
            .map_err(|e| format!("下载失败：{e}"))?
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
    #[cfg(target_os = "windows")]
    if let Err(err) = fs::rename(&tmp, path) {
        if path.exists() {
            let _ = fs::remove_file(path);
            if let Err(err2) = fs::rename(&tmp, path) {
                let _ = fs::remove_file(&tmp);
                return Err(format!("原子替换文件失败：{err2}"));
            }
            return Ok(());
        }
        let _ = fs::remove_file(&tmp);
        return Err(format!("原子替换文件失败：{err}"));
    }
    #[cfg(not(target_os = "windows"))]
    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("原子替换文件失败：{err}"));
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
