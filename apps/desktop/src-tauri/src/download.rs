//! Shared streaming HTTP download & SHA-256 verification helpers.

use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::Path;

use sha2::{Digest, Sha256};

pub fn fetch_text(url: &str, timeout_secs: u64) -> Result<String, String> {
    let client = reqwest::blocking::Client::builder()
        .user_agent(format!("XiangqiX/1.0 (+{})", xq_rules::origin_host()))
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
        .user_agent(format!("XiangqiX/1.0 (+{})", xq_rules::origin_host()))
        .timeout(std::time::Duration::from_secs(timeout_secs.max(15)))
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
        if loaded == n as u64 || loaded % (256 * 1024) < n as u64 {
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
