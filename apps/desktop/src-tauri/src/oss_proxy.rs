//! 统一 OSS 下载代理地址工具。
//!
//! 所有官方 OSS 公网直链（`www.xiangqix.com` / `xiangqix.com` /
//! `dl.xiangqix.com` / `*.oss-*.aliyuncs.com`）必须改写为 `xiangqix-server`
//! 的 `/v1/download/<key>` 内网代理地址（或已签名的 CDN 地址），
//! 客户端不再直连 OSS 公网，避免产生外网流出流量。

/// 官方内网代理下载入口（server 按 `download_channel.mode` 走 OSS 内网转发或 CDN 302）。
pub const DOWNLOAD_PROXY_BASE: &str = "https://api.xiangqix.com/v1/download";

/// 官方 OSS 文件在 bucket 中的下载路径前缀（可安全改写为代理对象地址）。
const PROXYABLE_OBJECT_PREFIXES: &[&str] = &[
    "dl/",
    "assets/",
    "models/",
    "xqnn/",
    "version.json",
    "latest.json",
    "manifest.json",
];

fn split_https_url(raw: &str) -> Option<(&str, &str)> {
    let trimmed = raw.trim();
    let rest = trimmed.strip_prefix("https://")?;
    let (host, path) = match rest.split_once('/') {
        Some((h, p)) => (h, p),
        None => (rest, ""),
    };
    let host = host.split('@').next_back().unwrap_or(host);
    let host = host.split(':').next().unwrap_or(host);
    Some((host, path))
}

/// 是否为阿里云 OSS 域名（保留 `dashscope.aliyuncs.com` 等非 OSS 服务）。
fn is_aliyun_oss_host(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    host == "aliyuncs.com"
        || (host.ends_with(".aliyuncs.com") && (host.starts_with("oss-") || host.contains(".oss-")))
}

fn is_official_oss_host(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    matches!(
        host.as_str(),
        "xiangqix.com" | "www.xiangqix.com" | "dl.xiangqix.com"
    ) || is_aliyun_oss_host(&host)
}

fn strip_query(path: &str) -> &str {
    let path = path.split('#').next().unwrap_or(path);
    path.split('?').next().unwrap_or(path)
}

fn normalize_key(path: &str) -> Option<String> {
    let path = strip_query(path).trim().trim_start_matches('/');
    if path.is_empty() || path.contains('\0') {
        return None;
    }
    let segments: Vec<&str> = path.split('/').collect();
    if segments
        .iter()
        .any(|s| s.is_empty() || *s == "." || *s == "..")
    {
        return None;
    }
    Some(segments.join("/"))
}

fn is_proxyable_object_key(key: &str) -> bool {
    PROXYABLE_OBJECT_PREFIXES
        .iter()
        .any(|prefix| key.starts_with(prefix))
}

/// 是否已是允许的下载入口：server 内网代理或 CDN 域名。
pub fn is_proxy_or_cdn_url(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    lower.starts_with("https://api.xiangqix.com/v1/download/")
        || lower.starts_with("https://cdn.xiangqix.com/")
}

/// 是否指向官方 OSS 公网直连域名。
pub fn is_official_oss_direct_host(raw: &str) -> bool {
    let Some((host, _)) = split_https_url(raw) else {
        return false;
    };
    is_official_oss_host(host)
}

/// 校验代理/CDN 地址路径不含 `..` / 空段 / NUL，同时保留 CDN 签名 query（如 `?auth_key=...`）。
fn sanitize_proxy_or_cdn_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("https://api.xiangqix.com/v1/download/") {
        let rest = &trimmed["https://api.xiangqix.com/v1/download/".len()..];
        let key = normalize_key(rest)?;
        return Some(format!("{DOWNLOAD_PROXY_BASE}/{key}"));
    }
    if lower.starts_with("https://cdn.xiangqix.com/") {
        let rest = &trimmed["https://cdn.xiangqix.com/".len()..];
        let key = normalize_key(rest)?;
        let query = rest
            .split('#')
            .next()
            .unwrap_or(rest)
            .split_once('?')
            .map(|(_, q)| q)
            .filter(|q| !q.is_empty());
        return match query {
            Some(q) => Some(format!("https://cdn.xiangqix.com/{key}?{q}")),
            None => Some(format!("https://cdn.xiangqix.com/{key}")),
        };
    }
    None
}

/// 将官方 OSS 公网 URL 改写为内网代理 URL；已是代理/CDN 地址则做路径规范化校验后返回。
/// 非官方域名（如 GitHub）或无法解析的地址返回 `None`。
pub fn rewrite_to_proxy(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if is_proxy_or_cdn_url(trimmed) {
        return sanitize_proxy_or_cdn_url(trimmed);
    }
    let (host, path) = split_https_url(trimmed)?;
    if !is_official_oss_host(host) {
        return None;
    }
    let key = normalize_key(path)?;
    Some(format!("{DOWNLOAD_PROXY_BASE}/{key}"))
}

/// 仅改写安装包路径（`dl/<version>/<file>`）的官方 OSS URL。
pub fn rewrite_dl_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if is_proxy_or_cdn_url(trimmed) {
        let safe = sanitize_proxy_or_cdn_url(trimmed)?;
        let (_, path) = split_https_url(&safe)?;
        let path_no_q = strip_query(path);
        let key = path_no_q
            .strip_prefix("v1/download/")
            .unwrap_or(path_no_q.trim_start_matches('/'));
        return if key.starts_with("dl/") {
            Some(safe)
        } else {
            None
        };
    }
    let rewritten = rewrite_to_proxy(trimmed)?;
    let key = rewritten
        .strip_prefix(DOWNLOAD_PROXY_BASE)?
        .trim_start_matches('/');
    if key.starts_with("dl/") {
        Some(rewritten)
    } else {
        None
    }
}

/// 改写 manifest 的通用下载地址：仅当官方 OSS URL 指向可下载对象时改写为代理；
/// 官网页面链接（`/`、`/releases` 等）保持原样，非 OSS 地址也保持原样。
/// 返回 `None` 表示非法/非 https。
pub fn rewrite_downloadable_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if !trimmed.starts_with("https://") {
        return None;
    }
    if !is_official_oss_direct_host(trimmed) {
        return Some(trimmed.to_string());
    }
    let (_, path) = split_https_url(trimmed)?;
    let key = normalize_key(path)?;
    if is_proxyable_object_key(&key) {
        Some(format!("{DOWNLOAD_PROXY_BASE}/{key}"))
    } else {
        Some(trimmed.to_string())
    }
}

/// 过滤并改写一组下载地址：
/// - 官方 OSS 公网 URL 统一改写为内网代理 / CDN；
/// - 非 OSS 的 https 地址（如 GitHub Release 回退源）原样保留；
/// - 非 https、非法路径（`..`）丢弃。
pub fn resolve_download_urls(urls: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for raw in urls {
        let trimmed = raw.trim();
        let resolved = if is_proxy_or_cdn_url(trimmed) || is_official_oss_direct_host(trimmed) {
            rewrite_to_proxy(trimmed)
        } else {
            match split_https_url(trimmed) {
                Some((host, path)) if !host.is_empty() && !path.is_empty() => {
                    Some(trimmed.to_string())
                }
                _ => None,
            }
        };
        if let Some(url) = resolved {
            if !out.contains(&url) {
                out.push(url);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewrites_official_oss_hosts_to_proxy() {
        assert_eq!(
            rewrite_to_proxy("https://www.xiangqix.com/assets/v7/a.xqpack").as_deref(),
            Some("https://api.xiangqix.com/v1/download/assets/v7/a.xqpack")
        );
        assert_eq!(
            rewrite_to_proxy("https://xiangqix.com/models/x.onnx?x=1").as_deref(),
            Some("https://api.xiangqix.com/v1/download/models/x.onnx")
        );
        assert_eq!(
            rewrite_to_proxy("https://dl.xiangqix.com/xqnn/v6/a.xqnn").as_deref(),
            Some("https://api.xiangqix.com/v1/download/xqnn/v6/a.xqnn")
        );
        assert_eq!(
            rewrite_to_proxy("https://bucket.oss-cn-beijing.aliyuncs.com/dl/1.0/a.dmg").as_deref(),
            Some("https://api.xiangqix.com/v1/download/dl/1.0/a.dmg")
        );
    }

    #[test]
    fn keeps_proxy_and_cdn_drops_third_party_and_traversal() {
        assert!(is_proxy_or_cdn_url(
            "https://api.xiangqix.com/v1/download/dl/1.0/a.dmg"
        ));
        assert_eq!(
            rewrite_to_proxy("https://cdn.xiangqix.com/dl/1.0/a.dmg?auth_key=x").as_deref(),
            Some("https://cdn.xiangqix.com/dl/1.0/a.dmg?auth_key=x")
        );
        assert_eq!(
            rewrite_to_proxy("https://cdn.xiangqix.com/dl/../secret?auth_key=x"),
            None
        );
        assert_eq!(
            rewrite_to_proxy("https://api.xiangqix.com/v1/download/dl/../secret"),
            None
        );
        assert_eq!(
            rewrite_to_proxy("https://github.com/zpjio/x/releases/a.onnx"),
            None
        );
        assert_eq!(
            rewrite_to_proxy("https://www.xiangqix.com/assets/../secret"),
            None
        );
        assert!(is_official_oss_direct_host(
            "https://www.xiangqix.com/dl/a.dmg"
        ));
        assert!(!is_official_oss_direct_host(
            "https://api.xiangqix.com/v1/download/dl/a.dmg"
        ));
        // 非 OSS 的阿里云服务（如 AI 教练 DashScope）不应被当成 OSS 域名
        assert!(!is_official_oss_direct_host(
            "https://dashscope.aliyuncs.com/compatible-mode/v1"
        ));
    }

    #[test]
    fn rewrite_dl_url_only_accepts_installer_keys() {
        assert_eq!(
            rewrite_dl_url("https://www.xiangqix.com/dl/1.1.0/X.dmg").as_deref(),
            Some("https://api.xiangqix.com/v1/download/dl/1.1.0/X.dmg")
        );
        assert_eq!(
            rewrite_dl_url("https://api.xiangqix.com/v1/download/dl/1.1.0/X.dmg").as_deref(),
            Some("https://api.xiangqix.com/v1/download/dl/1.1.0/X.dmg")
        );
        assert_eq!(
            rewrite_dl_url("https://cdn.xiangqix.com/dl/1.1.0/X.dmg?auth_key=abc").as_deref(),
            Some("https://cdn.xiangqix.com/dl/1.1.0/X.dmg?auth_key=abc")
        );
        assert_eq!(
            rewrite_dl_url("https://www.xiangqix.com/assets/v7/a.xqpack"),
            None
        );
        assert_eq!(
            rewrite_dl_url("https://github.com/zpjio/x/releases/X.dmg"),
            None
        );
    }

    #[test]
    fn rewrite_downloadable_url_keeps_website_pages() {
        assert_eq!(
            rewrite_downloadable_url("https://www.xiangqix.com/dl/1.1.0/X.dmg").as_deref(),
            Some("https://api.xiangqix.com/v1/download/dl/1.1.0/X.dmg")
        );
        assert_eq!(
            rewrite_downloadable_url("https://xiangqix.com/releases").as_deref(),
            Some("https://xiangqix.com/releases")
        );
        assert_eq!(rewrite_downloadable_url("http://xiangqix.com/dl/x"), None);
    }

    #[test]
    fn resolve_download_urls_rewrites_oss_and_keeps_non_oss_fallback() {
        let urls = vec![
            "https://www.xiangqix.com/models/x.onnx".to_string(),
            "https://github.com/zpjio/xiangqix/releases/download/models-v1/x.onnx".to_string(),
            "http://insecure.example/x.onnx".to_string(),
        ];
        let resolved = resolve_download_urls(&urls);
        assert_eq!(
            resolved,
            vec![
                "https://api.xiangqix.com/v1/download/models/x.onnx".to_string(),
                "https://github.com/zpjio/xiangqix/releases/download/models-v1/x.onnx".to_string(),
            ]
        );
    }
}
