//! Lightweight stdio MCP server for XiangqiX (`xq_mcp`).
//!
//! Modes:
//! 1. Desktop bridge mode: `xq_mcp --url http://127.0.0.1:19235/mcp`
//!    Forwards JSON-RPC 2.0 lines over loopback HTTP to a running XiangqiX desktop instance.
//! 2. Offline SQLite mode: `xq_mcp --db /path/to/games.sqlite` (or in-memory if omitted)
//!    Serves read-only rule verification, FEN analysis, and library review directly from disk.

use std::io::{self, BufRead, Read, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::time::Duration;

use serde_json::{json, Value};
use xq_coach::{handle_mcp_request, OfflineStorageBackend};
use xq_storage::StorageDb;

const MAX_MCP_RESPONSE_BYTES: u64 = 4 * 1024 * 1024;

fn parse_loopback_url(url: &str) -> Result<(String, u16, String), String> {
    let trimmed = url.trim();
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("URL 包含非法空白或控制字符".to_string());
    }
    let rest = trimmed
        .strip_prefix("http://")
        .ok_or_else(|| "仅支持本地 http://127.0.0.1:<port>/mcp 地址".to_string())?;
    let (host_port, path) = match rest.find('/') {
        Some(idx) => (&rest[..idx], rest[idx..].to_string()),
        None => (rest, "/mcp".to_string()),
    };
    if !path.starts_with('/') || path.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("URL 路径无效".to_string());
    }
    let (host, port_str) = host_port
        .rsplit_once(':')
        .ok_or_else(|| "URL 缺少端口号".to_string())?;
    if host != "127.0.0.1" && host != "localhost" {
        return Err("安全限制：仅允许桥接本机 127.0.0.1 / localhost MCP 端点".to_string());
    }
    let port: u16 = port_str
        .parse()
        .map_err(|_| format!("无效端口号：{port_str}"))?;
    Ok((host.to_string(), port, path))
}

fn post_loopback_json(
    host: &str,
    port: u16,
    path: &str,
    token: Option<&str>,
    body: &str,
) -> Result<String, String> {
    let mut stream = TcpStream::connect((host, port))
        .map_err(|e| format!("无法连接桌面端 MCP 服务 ({host}:{port})：{e}"))?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(30)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));

    let auth_line = match token.map(str::trim).filter(|t| !t.is_empty()) {
        Some(t) if !t.chars().any(|c| c.is_control()) => {
            format!("Authorization: Bearer {t}\r\n")
        }
        Some(_) => return Err("MCP Token 包含非法控制字符".to_string()),
        None => String::new(),
    };
    let req = format!(
        "POST {path} HTTP/1.1\r\nHost: {host}:{port}\r\n{auth_line}Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("发送请求失败：{e}"))?;
    let mut raw_bytes = Vec::new();
    stream
        .take(MAX_MCP_RESPONSE_BYTES + 1)
        .read_to_end(&mut raw_bytes)
        .map_err(|e| format!("读取响应失败：{e}"))?;
    if raw_bytes.len() as u64 > MAX_MCP_RESPONSE_BYTES {
        return Err("桌面端 MCP 响应体积超出上限（4 MiB）".to_string());
    }
    let raw = String::from_utf8_lossy(&raw_bytes);
    parse_http_json_response(&raw)
}

fn parse_http_json_response(raw: &str) -> Result<String, String> {
    let Some((headers, resp_body)) = raw.split_once("\r\n\r\n") else {
        return Err("桌面端 MCP 返回格式无效".to_string());
    };
    let status_line = headers.lines().next().unwrap_or("");
    let status_code: u16 = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    let body = resp_body.trim();
    if !(200..300).contains(&status_code) {
        return Err(format!("桌面端 MCP 返回 HTTP {status_code}：{body}"));
    }
    Ok(body.to_string())
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let mut bridge_url: Option<String> = None;
    let mut bridge_token: Option<String> = std::env::var("XIANGQIX_MCP_TOKEN")
        .ok()
        .filter(|s| !s.trim().is_empty());
    let mut db_path: Option<PathBuf> = None;

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--url" if i + 1 < args.len() => {
                bridge_url = Some(args[i + 1].clone());
                i += 2;
            }
            "--token" if i + 1 < args.len() => {
                bridge_token = Some(args[i + 1].clone());
                i += 2;
            }
            "--db" if i + 1 < args.len() => {
                db_path = Some(PathBuf::from(&args[i + 1]));
                i += 2;
            }
            "--help" | "-h" => {
                eprintln!(
                    "xq_mcp — XiangqiX read-only stdio MCP server\n\
                     Usage:\n  \
                       xq_mcp --url http://127.0.0.1:19235/mcp [--token <token>]   # bridge to running desktop app (or set XIANGQIX_MCP_TOKEN)\n  \
                       xq_mcp --db /path/to/games.sqlite                           # offline read-only library mode"
                );
                return;
            }
            _ => i += 1,
        }
    }

    let bridge_target = bridge_url.map(|u| match parse_loopback_url(&u) {
        Ok(t) => t,
        Err(e) => {
            eprintln!("xq_mcp error: {e}");
            std::process::exit(2);
        }
    });

    let offline_db = if bridge_target.is_none() {
        let db = match db_path {
            Some(ref p) => StorageDb::open(p),
            None => StorageDb::open_in_memory(),
        };
        match db {
            Ok(d) => Some(d),
            Err(e) => {
                eprintln!("xq_mcp failed to open sqlite db: {e}");
                std::process::exit(2);
            }
        }
    } else {
        None
    };

    let stdin = io::stdin();
    let mut stdout = io::stdout();

    for line in stdin.lock().lines() {
        let Ok(line) = line else {
            break;
        };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(e) => {
                let err = json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": { "code": -32700, "message": format!("parse error: {e}") }
                });
                let _ = writeln!(stdout, "{err}");
                let _ = stdout.flush();
                continue;
            }
        };

        if let Some((ref host, port, ref path)) = bridge_target {
            if req
                .get("method")
                .and_then(Value::as_str)
                .map(|m| m.starts_with("notifications/"))
                .unwrap_or(false)
            {
                let _ = post_loopback_json(host, port, path, bridge_token.as_deref(), trimmed);
                continue;
            }
            match post_loopback_json(host, port, path, bridge_token.as_deref(), trimmed) {
                Ok(resp) if !resp.is_empty() => {
                    let _ = writeln!(stdout, "{resp}");
                    let _ = stdout.flush();
                }
                Ok(_) => {}
                Err(e) => {
                    let id = req.get("id").cloned().unwrap_or(Value::Null);
                    let err = json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "error": { "code": -32000, "message": e }
                    });
                    let _ = writeln!(stdout, "{err}");
                    let _ = stdout.flush();
                }
            }
        } else if let Some(ref db) = offline_db {
            let backend = OfflineStorageBackend { db };
            if let Some(reply) = handle_mcp_request(&req, &backend) {
                let _ = writeln!(stdout, "{reply}");
                let _ = stdout.flush();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loopback_url_rejects_external_hosts() {
        assert_eq!(
            parse_loopback_url("http://127.0.0.1:19235/mcp").unwrap(),
            ("127.0.0.1".to_string(), 19235, "/mcp".to_string())
        );
        assert!(parse_loopback_url("http://localhost.evil.com:19235/mcp").is_err());
        assert!(parse_loopback_url("https://127.0.0.1:19235/mcp").is_err());
    }

    #[test]
    fn http_response_parser_rejects_non_2xx() {
        assert_eq!(
            parse_http_json_response("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}").unwrap(),
            "{}"
        );
        assert!(parse_http_json_response(
            "HTTP/1.1 403 Forbidden\r\nContent-Length: 26\r\n\r\n{\"error\":\"forbidden host\"}"
        )
        .is_err());
    }
}
