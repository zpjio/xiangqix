//! chessdb.cn query client (read-only). Default base: api.chessdb.cn.

use serde::Serialize;

pub const DEFAULT_CLOUD_ADDR: &str = "http://api.chessdb.cn:81/chessdb.php";

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct CloudMove {
    pub uci: String,
    pub raw: String,
    /// Present only when the raw chessdb record contains a `score:` field.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub score: Option<i32>,
    /// Present only when the raw record contains a `winrate:` field. Not invented.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub winrate: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct CloudQueryResult {
    pub fen: String,
    pub status: String,
    pub moves: Vec<CloudMove>,
    pub raw: String,
}

pub fn query_board(fen: &str) -> Result<CloudQueryResult, String> {
    query_board_at(DEFAULT_CLOUD_ADDR, fen)
}

/// Validate an outbound http(s) endpoint used for cloud book / mirrors.
/// Rejects control chars, non-http(s) schemes, and loopback / private hosts.
pub fn validate_http_endpoint(base: &str) -> Result<(), String> {
    if base.chars().any(|c| c.is_control()) {
        return Err("无效的云库地址".into());
    }
    let trimmed = base.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_whitespace()) {
        return Err("无效的云库地址".into());
    }
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return Err("云库地址仅支持 http:// 或 https:// 协议".into());
    }
    let host = extract_url_host(trimmed).ok_or_else(|| "无效的云库地址".to_string())?;
    if is_blocked_outbound_host(&host) {
        return Err("云库地址不允许指向本机或私网".into());
    }
    Ok(())
}

fn extract_url_host(url: &str) -> Option<String> {
    let lower = url.to_ascii_lowercase();
    let rest = if lower.starts_with("https://") {
        &url["https://".len()..]
    } else if lower.starts_with("http://") {
        &url["http://".len()..]
    } else {
        return None;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() {
        return None;
    }
    // userinfo@host:port → host:port
    let host_port = authority.rsplit('@').next().unwrap_or(authority);
    if host_port.starts_with('[') {
        // IPv6 literal [::1]:port
        let end = host_port.find(']')?;
        return Some(host_port[1..end].to_ascii_lowercase());
    }
    let host = host_port.split(':').next().unwrap_or(host_port);
    if host.is_empty() {
        return None;
    }
    Some(host.to_ascii_lowercase())
}

fn is_cgnat_v4(ip: std::net::Ipv4Addr) -> bool {
    let octets = ip.octets();
    octets[0] == 100 && (octets[1] & 0xc0) == 64
}

fn is_blocked_outbound_host(host: &str) -> bool {
    if host == "localhost" || host.ends_with(".localhost") || host == "0.0.0.0" {
        return true;
    }
    if host == "::1" || host == "0:0:0:0:0:0:0:1" {
        return true;
    }
    if let Ok(ip) = host.parse::<std::net::Ipv4Addr>() {
        return is_blocked_ip(std::net::IpAddr::V4(ip));
    }
    if let Ok(ip) = host.parse::<std::net::Ipv6Addr>() {
        return is_blocked_ip(std::net::IpAddr::V6(ip));
    }
    false
}

fn is_blocked_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || is_cgnat_v4(v4)
        }
        std::net::IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_blocked_ip(std::net::IpAddr::V4(v4));
            }
            let segs = v6.segments();
            v6.is_loopback()
                || v6.is_unspecified()
                || (segs[0] & 0xfe00) == 0xfc00
                || (segs[0] & 0xffc0) == 0xfe80
        }
    }
}

fn verify_resolved_addrs_public(base: &str) -> Result<(), String> {
    use std::net::ToSocketAddrs;
    let host = extract_url_host(base).ok_or_else(|| "无效的云库地址".to_string())?;
    let default_port = if base.to_ascii_lowercase().starts_with("https://") {
        443
    } else {
        80
    };
    if let Ok(addrs) = (host.as_str(), default_port).to_socket_addrs() {
        for addr in addrs {
            if is_blocked_ip(addr.ip()) {
                return Err("云库域名解析指向本机或内网地址，已拒绝访问".into());
            }
        }
    }
    Ok(())
}

const MAX_CLOUDBOOK_RESPONSE_BYTES: u64 = 64 * 1024;

fn shared_agent() -> &'static ureq::Agent {
    static AGENT: std::sync::OnceLock<ureq::Agent> = std::sync::OnceLock::new();
    AGENT.get_or_init(|| {
        ureq::AgentBuilder::new()
            .timeout_connect(std::time::Duration::from_secs(2))
            .timeout_read(std::time::Duration::from_secs(3))
            .timeout(std::time::Duration::from_secs(4))
            .redirects(0)
            .build()
    })
}

pub fn query_board_at(base: &str, fen: &str) -> Result<CloudQueryResult, String> {
    validate_http_endpoint(base)?;
    let trimmed = base.trim();
    if fen.chars().any(|c| c.is_control()) {
        return Err("无效的 FEN 参数".into());
    }
    let sep = if trimmed.contains('?') { '&' } else { '?' };
    let url = format!(
        "{trimmed}{sep}action=queryall&board={}",
        urlencoding_fen(fen)
    );
    verify_resolved_addrs_public(trimmed)?;
    let resp = shared_agent().get(&url).call().map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    use std::io::Read as _;
    resp.into_reader()
        .take(MAX_CLOUDBOOK_RESPONSE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_CLOUDBOOK_RESPONSE_BYTES {
        return Err("云库响应超出大小上限".into());
    }
    let raw = String::from_utf8_lossy(&bytes).into_owned();

    let status = if raw.starts_with("move:") {
        "ok".into()
    } else if raw.contains("unknown") {
        "unknown".into()
    } else {
        "other".into()
    };

    let moves = parse_cloud_moves(&raw);

    Ok(CloudQueryResult {
        fen: fen.to_string(),
        status,
        moves,
        raw,
    })
}

fn urlencoding_fen(fen: &str) -> String {
    let mut out = String::with_capacity(fen.len());
    for byte in fen.as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(*byte as char);
        } else {
            use std::fmt::Write as _;
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}

fn looks_like_uci(token: &str) -> bool {
    token.len() >= 4
        && token.as_bytes()[0].is_ascii_lowercase()
        && token.chars().all(|c| c.is_ascii_alphanumeric())
        && !token.starts_with("move")
}

/// Split chessdb records on `|`. Score and winrate are copied only when those
/// fields are actually present in the raw string.
fn parse_cloud_moves(raw: &str) -> Vec<CloudMove> {
    let mut moves = Vec::new();
    for segment in raw.split('|') {
        let segment = segment.trim();
        if segment.is_empty() {
            continue;
        }
        let mut uci: Option<String> = None;
        let mut score: Option<i32> = None;
        let mut winrate: Option<String> = None;
        for part in segment.split([',', ' ', '\t']) {
            let part = part.trim();
            if part.is_empty() {
                continue;
            }
            if let Some(rest) = part.strip_prefix("move:") {
                if looks_like_uci(rest) {
                    uci = Some(rest.to_string());
                }
            } else if let Some(rest) = part.strip_prefix("score:") {
                if let Ok(n) = rest.trim().parse::<i32>() {
                    score = Some(n);
                }
            } else if let Some(rest) = part.strip_prefix("winrate:") {
                let w = rest.trim().trim_end_matches('%').to_string();
                if !w.is_empty() {
                    winrate = Some(w);
                }
            } else if uci.is_none() && looks_like_uci(part) {
                uci = Some(part.to_string());
            }
        }
        if let Some(u) = uci {
            moves.push(CloudMove {
                uci: u,
                raw: segment.to_string(),
                score,
                winrate,
            });
        }
    }
    moves
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encode_rfc3986_and_spaces() {
        assert_eq!(urlencoding_fen("a b"), "a%20b");
        assert_eq!(
            urlencoding_fen("rnbakabnr/9/1c5c1/p1p1p1p1p w - - 0 1"),
            "rnbakabnr%2F9%2F1c5c1%2Fp1p1p1p1p%20w%20-%20-%200%201"
        );
        assert_eq!(urlencoding_fen("a&b=c?d"), "a%26b%3Dc%3Fd");
    }

    #[test]
    fn query_rejects_invalid_scheme_or_control_chars() {
        assert!(query_board_at("file:///etc/passwd", "a b").is_err());
        assert!(query_board_at("ftp://example.com", "a b").is_err());
        assert!(query_board_at("http://example.com\r\n", "a b").is_err());
        assert!(query_board_at("http://example.com/\nfoo", "a b").is_err());
        assert!(query_board_at("http://example.com", "a b\n").is_err());
    }

    #[test]
    fn validate_http_endpoint_rejects_loopback_and_private() {
        assert!(validate_http_endpoint("http://127.0.0.1/chessdb.php").is_err());
        assert!(validate_http_endpoint("http://localhost:81/x").is_err());
        assert!(validate_http_endpoint("http://192.168.1.2/x").is_err());
        assert!(validate_http_endpoint("http://10.0.0.5/x").is_err());
        assert!(validate_http_endpoint("http://172.16.0.1/x").is_err());
        assert!(validate_http_endpoint("http://[::1]/x").is_err());
        assert!(validate_http_endpoint("http://[::ffff:127.0.0.1]/x").is_err());
        assert!(validate_http_endpoint("http://[::ffff:169.254.169.254]/x").is_err());
        assert!(validate_http_endpoint("http://100.100.100.200/latest/meta-data").is_err());
        assert!(validate_http_endpoint("http://100.64.0.1/x").is_err());
        assert!(validate_http_endpoint(DEFAULT_CLOUD_ADDR).is_ok());
        assert!(validate_http_endpoint("https://www.chessdb.cn/chessdb.php").is_ok());
    }

    #[test]
    fn parse_score_and_winrate_only_when_present() {
        let with = parse_cloud_moves("move:h2e2,score:18,winrate:52.3|move:b2e2");
        assert_eq!(with.len(), 2);
        assert_eq!(with[0].uci, "h2e2");
        assert_eq!(with[0].score, Some(18));
        assert_eq!(with[0].winrate.as_deref(), Some("52.3"));
        assert_eq!(with[1].score, None);
        assert_eq!(with[1].winrate, None);

        let bare = parse_cloud_moves("move:h2e2|move:b0c2");
        assert!(bare
            .iter()
            .all(|m| m.score.is_none() && m.winrate.is_none()));
        assert_eq!(bare[0].uci, "h2e2");
    }
}
