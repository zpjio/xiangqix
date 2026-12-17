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

fn parse_loopback_url(url: &str) -> Result<(String, u16, String), String> {
    let rest = url
        .trim()
        .strip_prefix("http://")
        .ok_or_else(|| "仅支持本地 http://127.0.0.1:<port>/mcp 地址".to_string())?;
    let (host_port, path) = match rest.find('/') {
        Some(idx) => (&rest[..idx], rest[idx..].to_string()),
        None => (rest, "/mcp".to_string()),
    };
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

fn post_loopback_json(host: &str, port: u16, path: &str, body: &str) -> Result<String, String> {
    let mut stream = TcpStream::connect((host, port))
        .map_err(|e| format!("无法连接桌面端 MCP 服务 ({host}:{port})：{e}"))?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(30)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(10)));

    let req = format!(
        "POST {path} HTTP/1.1\r\nHost: {host}:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("发送请求失败：{e}"))?;
    let mut raw = String::new();
    stream
        .read_to_string(&mut raw)
        .map_err(|e| format!("读取响应失败：{e}"))?;
    let Some((_, resp_body)) = raw.split_once("\r\n\r\n") else {
        return Err("桌面端 MCP 返回格式无效".to_string());
    };
    Ok(resp_body.trim().to_string())
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let mut bridge_url: Option<String> = None;
    let mut db_path: Option<PathBuf> = None;

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--url" if i + 1 < args.len() => {
                bridge_url = Some(args[i + 1].clone());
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
                       xq_mcp --url http://127.0.0.1:19235/mcp   # bridge to running desktop app\n  \
                       xq_mcp --db /path/to/games.sqlite         # offline read-only library mode"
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
                let _ = post_loopback_json(host, port, path, trimmed);
                continue;
            }
            match post_loopback_json(host, port, path, trimmed) {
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
