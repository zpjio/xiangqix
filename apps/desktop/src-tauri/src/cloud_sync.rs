//! Desktop cloud account, device management, and SQLite <-> `xiangqix-server` delta sync.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use reqwest::blocking::Client;
use reqwest::Method;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use xq_storage::CloudPackGameInput;
use xq_sync_proto::{
    AuthResponse, BillingChannel, BillingOrderDto, BillingOrderStatus, BillingSkusResponse,
    CreateOrderRequest, DeviceInfo, DevicesResponse, EmailBindRequest, EmailOtpPurpose,
    EmailSendRequest, EmailVerifyRequest, EntitlementsResponse, InboxListResponse, LogoutRequest,
    MarkMessagesReadRequest, MarkPaidResponse, MessageSource, MetaResponse, MutationOp, Platform,
    ProblemDetails, PullResponse, PushRequest, PushResponse, QrTicketCreateRequest,
    QrTicketCreateResponse, QrTicketPollResponse, QrTicketStatus, RedeemRequest, RedeemResponse,
    RefreshRequest, TokenPair, UnreadCountResponse, UserProfile, DEFAULT_PULL_LIMIT,
    MAX_MUTATIONS_PER_PUSH,
};

use crate::games_cmd::{with_db, GamesState};

pub const DEFAULT_CLOUD_API_BASE: &str = "https://api.xiangqix.com";
const KEYRING_SERVICE: &str = "com.xiangqix.desktop";
const KEYRING_ACCOUNT: &str = "cloud_tokens_v1";
const TOKEN_FALLBACK_FILE: &str = "cloud_tokens.json";

const META_CURSOR: &str = "cloud.cursor";
const META_USER_ID: &str = "cloud.user_id";
const META_USER_JSON: &str = "cloud.user_json";
const META_SESSION_ID: &str = "cloud.session_id";
const META_LAST_SYNC_AT: &str = "cloud.last_sync_at";
const META_AUTH_METHOD: &str = "cloud.auth_method";
const META_EMAIL_MASK: &str = "cloud.email_mask";
const META_ENTITLEMENT_LEASE: &str = "cloud.entitlement_lease";
/// Survives logout so same-account re-login can skip the merge/keep-offline dialog.
const META_LAST_LINKED_USER_ID: &str = "cloud.last_linked_user_id";
pub const EVENT_CLOUD_SESSION_INVALIDATED: &str = "cloud-session-invalidated";

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct StoredTokens {
    access_token: String,
    refresh_token: String,
    session_id: String,
    user_id: String,
    expires_at_ms: i64,
}

#[derive(Clone, Debug)]
struct PendingAuth {
    auth: AuthResponse,
    auth_method: String,
    masked_email: Option<String>,
}

#[derive(Default)]
struct CloudRuntimeInfo {
    last_error: Option<String>,
    entitlements: Option<EntitlementsResponse>,
    /// Ed25519-verified entitlement lease returned via `X-XiangqiX-Entitlement-Token`.
    verified_lease: Option<crate::entitlement_guard::EntitlementLeaseClaims>,
    /// Short-lived cached snapshot to avoid hammering OS Keyring + SQLite on every IPC poll.
    cached_snapshot: Option<(EntitlementSnapshot, std::time::Instant)>,
    server_meta: Option<MetaResponse>,
    /// Auth approved by QR (or email verify) but waiting for account-link strategy.
    pending_auth: Option<PendingAuth>,
}

/// How to attach local library data when signing into a (possibly new) cloud account.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AccountLinkStrategy {
    /// Push local library / folders / bookmarks / mistakes into the signed-in account.
    Merge,
    /// Keep local entities offline-only; pull the new account's cloud data without pushing.
    KeepOffline,
}

#[derive(Clone)]
pub struct CloudSyncState {
    http: Client,
    syncing: Arc<AtomicBool>,
    /// Serializes refresh-token rotation so concurrent requests never replay the
    /// same rotated token and trigger server-side `reuse_detected` family revocation.
    refresh_lock: Arc<Mutex<()>>,
    runtime: Arc<Mutex<CloudRuntimeInfo>>,
}

impl Default for CloudSyncState {
    fn default() -> Self {
        let http = Client::builder()
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(20))
            .user_agent(concat!("XiangqiX-Desktop/", env!("CARGO_PKG_VERSION")))
            .build()
            .unwrap_or_else(|_| Client::new());
        Self {
            http,
            syncing: Arc::new(AtomicBool::new(false)),
            refresh_lock: Arc::new(Mutex::new(())),
            runtime: Arc::new(Mutex::new(CloudRuntimeInfo::default())),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudAccountStatusDto {
    pub signed_in: bool,
    pub api_base: String,
    pub device_id: String,
    pub platform: String,
    pub device_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth_method: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub masked_email: Option<String>,
    pub user: Option<UserProfile>,
    pub entitlements: Option<EntitlementsResponse>,
    pub server_meta: Option<MetaResponse>,
    pub sync_cursor: i64,
    pub last_sync_at: Option<i64>,
    pub dirty_count: usize,
    pub local_library_count: usize,
    pub syncing: bool,
    pub last_error: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudDeviceLimitDto {
    pub limit: u32,
    pub current_active: u32,
    pub devices: Vec<DeviceInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub eviction_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudAuthStepResultDto {
    /// "signed_in" | "needs_account_choice" | "device_limit"
    pub outcome: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<CloudAccountStatusDto>,
    pub needs_account_choice: bool,
    pub local_library_count: usize,
    pub dirty_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_user_id: Option<String>,
    pub is_first_link: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub device_limit: Option<CloudDeviceLimitDto>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudQrPollResultDto {
    pub ticket_id: String,
    pub status: QrTicketStatus,
    pub expires_at: i64,
    /// Present only after the session is fully persisted (no pending choice).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth: Option<AuthResponse>,
    pub needs_account_choice: bool,
    pub local_library_count: usize,
    pub dirty_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_user_id: Option<String>,
    /// True when local library exists but no previous cloud.user_id (first link).
    pub is_first_link: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncRunReportDto {
    pub pushed: usize,
    pub pulled: usize,
    pub conflicts: usize,
    pub quota_rejected: usize,
    pub dirty_remaining: usize,
    pub sync_cursor: i64,
    pub synced_at: i64,
    pub entitlements: Option<EntitlementsResponse>,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn current_platform() -> Platform {
    if cfg!(target_os = "macos") {
        Platform::DesktopMac
    } else if cfg!(target_os = "windows") {
        Platform::DesktopWin
    } else {
        Platform::DesktopLinux
    }
}

fn os_host_display_name() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        if let Ok(out) = std::process::Command::new("scutil")
            .args(["--get", "ComputerName"])
            .output()
        {
            if out.status.success() {
                let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !s.is_empty() {
                    return Some(s);
                }
            }
        }
    }
    #[cfg(unix)]
    {
        if let Ok(out) = std::process::Command::new("hostname").arg("-s").output() {
            if out.status.success() {
                let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !s.is_empty() {
                    return Some(s);
                }
            }
        }
    }
    None
}

fn default_device_name() -> String {
    let os_label = if cfg!(target_os = "macos") {
        "macOS"
    } else if cfg!(target_os = "windows") {
        "Windows"
    } else {
        "Linux"
    };
    for var in ["COMPUTERNAME", "HOSTNAME", "HOST"] {
        if let Ok(val) = std::env::var(var) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return format!("{os_label} ({trimmed})");
            }
        }
    }
    if let Some(host) = os_host_display_name() {
        return format!("{os_label} ({host})");
    }
    for var in ["USER", "USERNAME"] {
        if let Ok(val) = std::env::var(var) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return format!("{os_label} ({trimmed})");
            }
        }
    }
    format!("XiangqiX {os_label} 桌面端")
}

fn percent_encode_url_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(*b as char);
            }
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn normalize_and_validate_email(raw: &str) -> Result<String, String> {
    let email = raw.trim();
    if email.is_empty() || email.len() > 254 {
        return Err("请输入正确的邮箱地址".to_string());
    }
    if email.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("邮箱地址含有非法字符".to_string());
    }
    if email.matches('@').count() != 1 {
        return Err("请输入正确的邮箱地址".to_string());
    }
    let (local, domain) = email.split_once('@').unwrap();
    if local.is_empty() || local.len() > 64 || domain.is_empty() || domain.len() > 253 {
        return Err("请输入正确的邮箱地址".to_string());
    }
    if !domain.contains('.') {
        return Err("请输入正确的邮箱地址".to_string());
    }
    Ok(email.to_string())
}

fn mask_email(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some((local, domain)) = trimmed.split_once('@') {
        if !local.is_empty() && !domain.is_empty() {
            // 与服务端 xqs_api::services::auth::mask_email 保持一致：保留前 2 位。
            let prefix: String = local.chars().take(2).collect();
            return format!("{prefix}***@{domain}");
        }
    }
    trimmed.to_string()
}

fn normalize_otp_code(raw: &str) -> Result<String, String> {
    let code = raw.trim();
    if !(4..=8).contains(&code.len()) {
        return Err("验证码格式无效".to_string());
    }
    if !code.chars().all(|c| c.is_ascii_digit()) {
        return Err("验证码应为数字".to_string());
    }
    Ok(code.to_string())
}

fn validate_url_path_token(raw: &str, field: &str) -> Result<String, String> {
    let s = raw.trim();
    if s.is_empty() || s.len() > 256 {
        return Err(format!("{field}无效"));
    }
    if s.chars().any(|c| {
        c.is_control() || c.is_whitespace() || matches!(c, '/' | '\\' | '?' | '#' | '%' | '&' | '=')
    }) {
        return Err(format!("{field}含有非法字符"));
    }
    Ok(s.to_string())
}

fn fallback_tokens_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法获取应用数据目录：{e}"))?;
    Ok(dir.join(TOKEN_FALLBACK_FILE))
}

fn write_fallback_tokens_file(path: &Path, json_str: &str) -> Result<(), String> {
    crate::download::atomic_write_secret_bytes(path, json_str.as_bytes())
        .map_err(|e| format!("保存登录凭据失败：{e}"))
}

fn read_fallback_tokens_file(path: &Path) -> Option<StoredTokens> {
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str::<StoredTokens>(&raw).ok()
}

struct TokenVault;

impl TokenVault {
    /// macOS: dev builds are ad-hoc signed, so keychain ACLs can't pin them —
    /// every rebuild invalidates the "始终允许" grant and re-prompts for the
    /// login keychain password in an endless loop. Skip the keychain entirely
    /// in debug builds and use the local fallback file instead. Release builds
    /// (Developer ID signed) keep using the keychain.
    #[cfg(target_os = "macos")]
    fn keyring_entry() -> Option<keyring::Entry> {
        if cfg!(debug_assertions) {
            None
        } else {
            keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT).ok()
        }
    }

    #[cfg(not(target_os = "macos"))]
    fn keyring_entry() -> Option<keyring::Entry> {
        keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT).ok()
    }

    fn save(app: &AppHandle, tokens: &StoredTokens) -> Result<(), String> {
        let json_str = serde_json::to_string(tokens).map_err(|e| e.to_string())?;
        let fallback_path = fallback_tokens_path(app)?;
        if let Some(entry) = Self::keyring_entry() {
            if entry.set_password(&json_str).is_ok() {
                let _ = fs::remove_file(&fallback_path);
                return Ok(());
            }
        }
        write_fallback_tokens_file(&fallback_path, &json_str)
    }

    fn load(app: &AppHandle) -> Option<StoredTokens> {
        if let Some(entry) = Self::keyring_entry() {
            if let Ok(raw) = entry.get_password() {
                if let Ok(parsed) = serde_json::from_str::<StoredTokens>(&raw) {
                    return Some(parsed);
                }
            }
        }
        fallback_tokens_path(app)
            .ok()
            .and_then(|p| read_fallback_tokens_file(&p))
    }

    fn clear(app: &AppHandle) {
        if let Some(entry) = Self::keyring_entry() {
            let _ = entry.delete_credential();
        }
        if let Ok(path) = fallback_tokens_path(app) {
            let _ = fs::remove_file(path);
        }
    }
}

/// Cloud API base is fixed at build time — no per-user override, no env override.
fn load_api_base(_app: &AppHandle, _games_state: &GamesState) -> Result<String, String> {
    Ok(DEFAULT_CLOUD_API_BASE.to_string())
}

fn format_problem_error(status: reqwest::StatusCode, body: &str) -> String {
    if let Ok(problem) = serde_json::from_str::<ProblemDetails>(body) {
        let detail = problem
            .detail
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&problem.title);
        if problem.code.trim().is_empty() {
            return format!("{} (HTTP {})", detail, status.as_u16());
        }
        return format!("[{}] {}", problem.code, detail);
    }
    let snippet = body.trim();
    if snippet.is_empty() {
        format!("云服务请求失败（HTTP {}）", status.as_u16())
    } else {
        format!(
            "云服务请求失败（HTTP {}）：{}",
            status.as_u16(),
            snippet.chars().take(240).collect::<String>()
        )
    }
}

#[derive(Debug)]
struct HttpFailure {
    status: reqwest::StatusCode,
    message: String,
    body: String,
}

fn send_json_request_with_timeout<B: Serialize, R: DeserializeOwned>(
    client: &Client,
    method: Method,
    url: &str,
    bearer: Option<&str>,
    body: Option<&B>,
    timeout_override: Option<Duration>,
) -> Result<R, HttpFailure> {
    let mut req = client.request(method, url);
    if let Some(dur) = timeout_override {
        req = req.timeout(dur);
    }
    if let Some(tok) = bearer {
        req = req.bearer_auth(tok);
    }
    if let Some(payload) = body {
        req = req.json(payload);
    }
    let resp = req.send().map_err(|e| HttpFailure {
        status: reqwest::StatusCode::SERVICE_UNAVAILABLE,
        message: format!("无法连接云服务：{}", e.without_url()),
        body: String::new(),
    })?;
    let status = resp.status();
    let text = resp.text().unwrap_or_default();
    if !status.is_success() {
        return Err(HttpFailure {
            status,
            message: format_problem_error(status, &text),
            body: text,
        });
    }
    serde_json::from_str::<R>(&text).map_err(|e| HttpFailure {
        status,
        message: format!("解析云服务响应失败：{e}"),
        body: text,
    })
}

fn send_json_request<B: Serialize, R: DeserializeOwned>(
    client: &Client,
    method: Method,
    url: &str,
    bearer: Option<&str>,
    body: Option<&B>,
) -> Result<R, HttpFailure> {
    send_json_request_with_timeout(client, method, url, bearer, body, None)
}

fn send_empty_request<B: Serialize>(
    client: &Client,
    method: Method,
    url: &str,
    bearer: Option<&str>,
    body: Option<&B>,
) -> Result<(), HttpFailure> {
    let mut req = client.request(method, url);
    if let Some(tok) = bearer {
        req = req.bearer_auth(tok);
    }
    if let Some(payload) = body {
        req = req.json(payload);
    }
    let resp = req.send().map_err(|e| HttpFailure {
        status: reqwest::StatusCode::SERVICE_UNAVAILABLE,
        message: format!("无法连接云服务：{e}"),
        body: String::new(),
    })?;
    let status = resp.status();
    if !status.is_success() {
        let text = resp.text().unwrap_or_default();
        return Err(HttpFailure {
            status,
            message: format_problem_error(status, &text),
            body: text,
        });
    }
    Ok(())
}

fn clear_local_session_only(
    app: &AppHandle,
    games_state: &GamesState,
    cloud_state: &CloudSyncState,
) {
    TokenVault::clear(app);
    let _ = with_db(app, games_state, |db| {
        // Preserve last_linked_user_id across logout for same-account re-login detection.
        if let Some(uid) = db
            .get_sync_meta(META_USER_ID)?
            .filter(|v| !v.trim().is_empty())
        {
            db.set_sync_meta(META_LAST_LINKED_USER_ID, &uid)?;
        }
        db.delete_sync_meta(META_USER_ID)?;
        db.delete_sync_meta(META_USER_JSON)?;
        db.delete_sync_meta(META_SESSION_ID)?;
        db.delete_sync_meta(META_CURSOR)?;
        db.delete_sync_meta(META_LAST_SYNC_AT)?;
        db.delete_sync_meta(META_AUTH_METHOD)?;
        db.delete_sync_meta(META_EMAIL_MASK)?;
        db.delete_sync_meta(META_ENTITLEMENT_LEASE)?;
        Ok(())
    });
    if let Ok(mut rt) = cloud_state.runtime.lock() {
        rt.entitlements = None;
        rt.verified_lease = None;
        rt.cached_snapshot = None;
        rt.pending_auth = None;
    }
    let _ = app.emit(EVENT_CLOUD_SESSION_INVALIDATED, "session_expired");
    // Host-side: unsigned users must not keep a live Link session.
    if let Some(link) = app.try_state::<crate::link::LinkState>() {
        crate::link::access::enforce_after_auth_change(
            app,
            link.inner(),
            crate::link::access::LinkAccess::DENIED,
        );
    }
}

struct AccountLinkPreview {
    needs_choice: bool,
    is_first_link: bool,
    local_library_count: usize,
    dirty_count: usize,
    previous_user_id: Option<String>,
}

fn preview_account_link(
    app: &AppHandle,
    games_state: &GamesState,
    new_uid: &str,
) -> Result<AccountLinkPreview, String> {
    with_db(app, games_state, |db| {
        let active_uid = db
            .get_sync_meta(META_USER_ID)?
            .filter(|v| !v.trim().is_empty());
        let last_linked = db
            .get_sync_meta(META_LAST_LINKED_USER_ID)?
            .filter(|v| !v.trim().is_empty());
        let known_uid = active_uid.clone().or(last_linked);
        let local_library_count = db.cloud_count_local_library_games()?;
        let dirty_count = db.cloud_count_dirty()?;
        let same_user = known_uid.as_deref() == Some(new_uid);
        // True first link: never linked any cloud account on this device.
        let is_first_link = known_uid.is_none();
        // Ask only when there is local library data AND this is not the same account.
        let needs_choice = local_library_count > 0 && !same_user;
        Ok(AccountLinkPreview {
            needs_choice,
            is_first_link,
            local_library_count,
            dirty_count,
            previous_user_id: known_uid.filter(|uid| uid != new_uid),
        })
    })
}

#[derive(Clone, Copy)]
struct CloudCtx<'a> {
    app: &'a AppHandle,
    games_state: &'a GamesState,
    cloud_state: &'a CloudSyncState,
    api_base: &'a str,
    device_id: &'a str,
}

fn extract_jwt_sid(access_token: &str) -> Option<String> {
    let payload_b64 = access_token.split('.').nth(1)?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload_b64)
        .ok()?;
    let val: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    val.get("sid")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn refresh_tokens(ctx: CloudCtx<'_>, current: &StoredTokens) -> Result<StoredTokens, String> {
    let _refresh_guard = ctx
        .cloud_state
        .refresh_lock
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if let Some(latest) = TokenVault::load(ctx.app) {
        if latest.user_id == current.user_id
            && latest.refresh_token != current.refresh_token
            && (latest.expires_at_ms == 0 || now_ms() + 30_000 < latest.expires_at_ms)
        {
            return Ok(latest);
        }
    }
    let url = format!("{}/v1/auth/refresh", ctx.api_base);
    let req = RefreshRequest {
        refresh_token: current.refresh_token.clone(),
        device_id: ctx.device_id.to_string(),
    };
    let pair: TokenPair =
        send_json_request(&ctx.cloud_state.http, Method::POST, &url, None, Some(&req)).map_err(
            |err| {
                if err.status == reqwest::StatusCode::UNAUTHORIZED
                    || err.status == reqwest::StatusCode::FORBIDDEN
                {
                    clear_local_session_only(ctx.app, ctx.games_state, ctx.cloud_state);
                    "登录已过期，请重新登录".to_string()
                } else {
                    err.message
                }
            },
        )?;
    let next_session_id =
        extract_jwt_sid(&pair.access_token).unwrap_or_else(|| current.session_id.clone());
    let next = StoredTokens {
        access_token: pair.access_token,
        refresh_token: pair.refresh_token,
        session_id: next_session_id.clone(),
        user_id: current.user_id.clone(),
        expires_at_ms: now_ms() + (pair.expires_in_sec as i64) * 1000,
    };
    TokenVault::save(ctx.app, &next)?;
    if let Ok(mut rt) = ctx.cloud_state.runtime.lock() {
        rt.cached_snapshot = None;
    }
    let _ = with_db(ctx.app, ctx.games_state, |db| {
        db.set_sync_meta(META_SESSION_ID, &next_session_id)
    });
    Ok(next)
}

const ENTITLEMENT_TOKEN_HEADER: &str = "x-xiangqix-entitlement-token";

fn send_entitlements_request(
    client: &Client,
    url: &str,
    bearer: &str,
) -> Result<(EntitlementsResponse, Option<String>), HttpFailure> {
    let resp = client
        .request(Method::GET, url)
        .bearer_auth(bearer)
        .send()
        .map_err(|e| HttpFailure {
            status: reqwest::StatusCode::SERVICE_UNAVAILABLE,
            message: format!("无法连接云服务：{e}"),
            body: String::new(),
        })?;
    let status = resp.status();
    let lease_header = resp
        .headers()
        .get(ENTITLEMENT_TOKEN_HEADER)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let text = resp.text().unwrap_or_default();
    if !status.is_success() {
        return Err(HttpFailure {
            status,
            message: format_problem_error(status, &text),
            body: text,
        });
    }
    let ent = serde_json::from_str::<EntitlementsResponse>(&text).map_err(|e| HttpFailure {
        status,
        message: format!("解析云服务响应失败：{e}"),
        body: text,
    })?;
    Ok((ent, lease_header))
}

fn fetch_and_verify_entitlements(
    ctx: CloudCtx<'_>,
) -> Result<
    (
        EntitlementsResponse,
        Option<crate::entitlement_guard::EntitlementLeaseClaims>,
    ),
    String,
> {
    let mut tokens = TokenVault::load(ctx.app).ok_or_else(|| "尚未登录云端账号".to_string())?;
    let url = format!("{}/v1/me/entitlements", ctx.api_base);

    if tokens.expires_at_ms > 0 && now_ms() + 30_000 >= tokens.expires_at_ms {
        tokens = refresh_tokens(ctx, &tokens)?;
    }

    let (ent, lease_raw) =
        match send_entitlements_request(&ctx.cloud_state.http, &url, &tokens.access_token) {
            Ok(v) => v,
            Err(err) if err.status == reqwest::StatusCode::UNAUTHORIZED => {
                tokens = refresh_tokens(ctx, &tokens)?;
                send_entitlements_request(&ctx.cloud_state.http, &url, &tokens.access_token)
                    .map_err(|e| e.message)?
            }
            Err(err) => return Err(err.message),
        };

    let expected_uid = if tokens.user_id.trim().is_empty() {
        None
    } else {
        Some(tokens.user_id.as_str())
    };

    let verified_lease = if crate::entitlement_guard::has_embedded_pubkey() {
        let raw = lease_raw
            .as_deref()
            .ok_or_else(|| "服务端未返回权益签名凭证，已拒绝未签名权益".to_string())?;
        let claims = crate::entitlement_guard::verify_embedded_lease(raw, expected_uid)?;
        let _ = with_db(ctx.app, ctx.games_state, |db| {
            db.set_sync_meta(META_ENTITLEMENT_LEASE, raw)
        });
        Some(claims)
    } else if let Some(ref raw) = lease_raw {
        match crate::entitlement_guard::verify_embedded_lease(raw, expected_uid) {
            Ok(claims) => {
                let _ = with_db(ctx.app, ctx.games_state, |db| {
                    db.set_sync_meta(META_ENTITLEMENT_LEASE, raw)
                });
                Some(claims)
            }
            Err(_) => None,
        }
    } else {
        let _ = with_db(ctx.app, ctx.games_state, |db| {
            db.delete_sync_meta(META_ENTITLEMENT_LEASE)
        });
        None
    };

    Ok((ent, verified_lease))
}

fn authorized_json<B: Serialize, R: DeserializeOwned>(
    ctx: CloudCtx<'_>,
    method: Method,
    path: &str,
    body: Option<&B>,
) -> Result<R, String> {
    authorized_json_with_timeout(ctx, method, path, body, None)
}

fn authorized_json_with_timeout<B: Serialize, R: DeserializeOwned>(
    ctx: CloudCtx<'_>,
    method: Method,
    path: &str,
    body: Option<&B>,
    timeout_override: Option<Duration>,
) -> Result<R, String> {
    let mut tokens = TokenVault::load(ctx.app).ok_or_else(|| "尚未登录云端账号".to_string())?;
    let url = format!("{}{path}", ctx.api_base);

    if tokens.expires_at_ms > 0 && now_ms() + 30_000 >= tokens.expires_at_ms {
        tokens = refresh_tokens(ctx, &tokens)?;
    }

    match send_json_request_with_timeout(
        &ctx.cloud_state.http,
        method.clone(),
        &url,
        Some(&tokens.access_token),
        body,
        timeout_override,
    ) {
        Ok(val) => Ok(val),
        Err(err) if err.status == reqwest::StatusCode::UNAUTHORIZED => {
            let refreshed = refresh_tokens(ctx, &tokens)?;
            send_json_request_with_timeout(
                &ctx.cloud_state.http,
                method,
                &url,
                Some(&refreshed.access_token),
                body,
                timeout_override,
            )
            .map_err(|e| e.message)
        }
        Err(err) => Err(err.message),
    }
}

fn optional_auth_get_json<R: DeserializeOwned>(ctx: CloudCtx<'_>, path: &str) -> Result<R, String> {
    if TokenVault::load(ctx.app).is_some() {
        match authorized_json::<(), R>(ctx, Method::GET, path, None) {
            Ok(v) => return Ok(v),
            Err(err) => {
                // Only fall back to anonymous GET if tokens vanished/expired cleanly;
                // propagate explicit server permission or network errors.
                if TokenVault::load(ctx.app).is_some() {
                    return Err(err);
                }
            }
        }
    }
    let url = format!("{}{path}", ctx.api_base);
    send_json_request::<(), R>(&ctx.cloud_state.http, Method::GET, &url, None, None)
        .map_err(|e| e.message)
}

fn authorized_empty_raw<B: Serialize>(
    ctx: CloudCtx<'_>,
    method: Method,
    path: &str,
    body: Option<&B>,
) -> Result<(), HttpFailure> {
    let mut tokens = TokenVault::load(ctx.app).ok_or_else(|| HttpFailure {
        status: reqwest::StatusCode::UNAUTHORIZED,
        message: "尚未登录云端账号".to_string(),
        body: String::new(),
    })?;
    let url = format!("{}{path}", ctx.api_base);

    if tokens.expires_at_ms > 0 && now_ms() + 30_000 >= tokens.expires_at_ms {
        tokens = refresh_tokens(ctx, &tokens).map_err(|message| HttpFailure {
            status: reqwest::StatusCode::UNAUTHORIZED,
            message,
            body: String::new(),
        })?;
    }

    match send_empty_request(
        &ctx.cloud_state.http,
        method.clone(),
        &url,
        Some(&tokens.access_token),
        body,
    ) {
        Ok(()) => Ok(()),
        Err(err) if err.status == reqwest::StatusCode::UNAUTHORIZED => {
            let refreshed = refresh_tokens(ctx, &tokens).map_err(|message| HttpFailure {
                status: reqwest::StatusCode::UNAUTHORIZED,
                message,
                body: String::new(),
            })?;
            send_empty_request(
                &ctx.cloud_state.http,
                method,
                &url,
                Some(&refreshed.access_token),
                body,
            )
        }
        Err(err) => Err(err),
    }
}

fn authorized_empty<B: Serialize>(
    ctx: CloudCtx<'_>,
    method: Method,
    path: &str,
    body: Option<&B>,
) -> Result<(), String> {
    authorized_empty_raw(ctx, method, path, body).map_err(|e| e.message)
}

fn persist_auth_session(
    app: &AppHandle,
    games_state: &GamesState,
    cloud_state: &CloudSyncState,
    auth: &AuthResponse,
    auth_method: &str,
    masked_email: Option<&str>,
    strategy: Option<AccountLinkStrategy>,
) -> Result<(), String> {
    let new_uid = auth.user.user_id.to_string();
    let user_json = serde_json::to_string(&auth.user).map_err(|e| e.to_string())?;
    let session_id_str = auth.session_id.to_string();

    with_db(app, games_state, |db| {
        let active_uid = db
            .get_sync_meta(META_USER_ID)?
            .filter(|v| !v.trim().is_empty());
        let last_linked = db
            .get_sync_meta(META_LAST_LINKED_USER_ID)?
            .filter(|v| !v.trim().is_empty());
        let known_uid = active_uid.clone().or(last_linked);
        let switching = known_uid.as_deref().is_some_and(|old| old != new_uid);
        let first_link = known_uid.is_none();
        if switching || first_link {
            // Merge only when explicitly chosen (or defaulted on a true account switch).
            let mark_dirty = match strategy {
                Some(AccountLinkStrategy::Merge) => true,
                Some(AccountLinkStrategy::KeepOffline) => false,
                None if switching => true,
                None => false,
            };
            db.cloud_prepare_account_switch(mark_dirty)?;
        }
        db.set_sync_meta(META_USER_ID, &new_uid)?;
        db.set_sync_meta(META_LAST_LINKED_USER_ID, &new_uid)?;
        db.set_sync_meta(META_USER_JSON, &user_json)?;
        db.set_sync_meta(META_SESSION_ID, &session_id_str)?;
        db.set_sync_meta(META_AUTH_METHOD, auth_method)?;
        // Authoritative mask precedence: caller-supplied (email login/bind) >
        // server-disclosed profile field (QR login) > keep/clear local cache.
        let effective_mask = masked_email
            .filter(|s| !s.trim().is_empty())
            .map(str::to_owned)
            .or_else(|| {
                auth.user
                    .masked_email
                    .clone()
                    .filter(|s| !s.trim().is_empty())
            });
        if let Some(mask) = effective_mask {
            db.set_sync_meta(META_EMAIL_MASK, &mask)?;
        } else {
            db.delete_sync_meta(META_EMAIL_MASK)?;
        }
        Ok(())
    })?;

    let tokens = StoredTokens {
        access_token: auth.tokens.access_token.clone(),
        refresh_token: auth.tokens.refresh_token.clone(),
        session_id: session_id_str,
        user_id: new_uid,
        expires_at_ms: now_ms() + (auth.tokens.expires_in_sec as i64) * 1000,
    };
    TokenVault::save(app, &tokens)?;

    if let Ok(mut rt) = cloud_state.runtime.lock() {
        rt.last_error = None;
        rt.cached_snapshot = None;
        rt.pending_auth = None;
    }
    Ok(())
}

fn stash_or_persist_auth(
    app: &AppHandle,
    games_state: &GamesState,
    cloud_state: &CloudSyncState,
    auth: &AuthResponse,
    auth_method: &str,
    masked_email: Option<String>,
    replace_pending: bool,
) -> Result<AccountLinkPreview, String> {
    let new_uid = auth.user.user_id.to_string();
    let preview = preview_account_link(app, games_state, &new_uid)?;
    if preview.needs_choice {
        if let Ok(mut rt) = cloud_state.runtime.lock() {
            // Idempotent for repeated QR polls while waiting, unless a newer direct login replaces it.
            if replace_pending || rt.pending_auth.is_none() {
                rt.pending_auth = Some(PendingAuth {
                    auth: auth.clone(),
                    auth_method: auth_method.to_string(),
                    masked_email,
                });
            }
        }
    } else {
        // Same account re-login, or no local library to decide about.
        persist_auth_session(
            app,
            games_state,
            cloud_state,
            auth,
            auth_method,
            masked_email.as_deref(),
            None,
        )?;
    }
    Ok(preview)
}

fn parse_device_limit_from_body(
    _status: reqwest::StatusCode,
    body: &str,
) -> Option<CloudDeviceLimitDto> {
    let val: serde_json::Value = serde_json::from_str(body).ok()?;
    if val.get("code").and_then(|v| v.as_str()) != Some("device_limit") {
        return None;
    }
    let limit = val
        .get("limit")
        .and_then(|v| v.as_u64())
        .and_then(|n| u32::try_from(n).ok())
        .unwrap_or(3);
    let current_active = val
        .get("currentActive")
        .and_then(|v| v.as_u64())
        .and_then(|n| u32::try_from(n).ok())
        .unwrap_or(limit);
    let devices: Vec<DeviceInfo> = val
        .get("devices")
        .cloned()
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();
    let eviction_token = val
        .get("evictionToken")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let detail = val
        .get("detail")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    Some(CloudDeviceLimitDto {
        limit,
        current_active,
        devices,
        eviction_token,
        detail,
    })
}

fn finalize_direct_auth_response(
    app: &AppHandle,
    games_state: &GamesState,
    cloud_state: &CloudSyncState,
    resp: Result<AuthResponse, HttpFailure>,
    auth_method: &str,
    masked_email: Option<String>,
) -> Result<CloudAuthStepResultDto, String> {
    match resp {
        Ok(auth) => {
            let preview = stash_or_persist_auth(
                app,
                games_state,
                cloud_state,
                &auth,
                auth_method,
                masked_email,
                true,
            )?;
            if preview.needs_choice {
                Ok(CloudAuthStepResultDto {
                    outcome: "needs_account_choice".to_string(),
                    status: None,
                    needs_account_choice: true,
                    local_library_count: preview.local_library_count,
                    dirty_count: preview.dirty_count,
                    previous_user_id: preview.previous_user_id,
                    is_first_link: preview.is_first_link,
                    device_limit: None,
                })
            } else {
                let status = build_status_snapshot(app, games_state, cloud_state)?;
                Ok(CloudAuthStepResultDto {
                    outcome: "signed_in".to_string(),
                    status: Some(status),
                    needs_account_choice: false,
                    local_library_count: preview.local_library_count,
                    dirty_count: preview.dirty_count,
                    previous_user_id: preview.previous_user_id,
                    is_first_link: preview.is_first_link,
                    device_limit: None,
                })
            }
        }
        Err(err) => {
            if let Some(dl) = parse_device_limit_from_body(err.status, &err.body) {
                Ok(CloudAuthStepResultDto {
                    outcome: "device_limit".to_string(),
                    status: None,
                    needs_account_choice: false,
                    local_library_count: 0,
                    dirty_count: 0,
                    previous_user_id: None,
                    is_first_link: false,
                    device_limit: Some(dl),
                })
            } else {
                Err(err.message)
            }
        }
    }
}

fn resolve_qr_url(api_base: &str, raw_url: &str) -> String {
    let trimmed = raw_url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("javascript:")
        || lower.starts_with("file:")
        || lower.starts_with("vbscript:")
    {
        return String::new();
    }
    if trimmed.starts_with("http://")
        || trimmed.starts_with("https://")
        || trimmed.starts_with("data:")
    {
        return trimmed.to_string();
    }
    if trimmed.starts_with('/') {
        return format!("{}{}", api_base.trim_end_matches('/'), trimmed);
    }
    trimmed.to_string()
}

fn set_last_error(cloud_state: &CloudSyncState, msg: Option<String>) {
    if let Ok(mut rt) = cloud_state.runtime.lock() {
        rt.last_error = msg;
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct EntitlementSnapshot {
    pub signed_in: bool,
    pub is_pro: bool,
    pub link_auto_play: bool,
    pub ai_coach: bool,
    #[allow(dead_code)] // 从 lease 透传，前端暂未消费
    pub ai_coach_daily: u32,
    pub live_broadcast: bool,
}

const ENTITLEMENT_SNAPSHOT_CACHE_TTL: Duration = Duration::from_secs(30);

/// Authoritative backend capability snapshot (uses verified Ed25519 lease when embedded).
pub fn peek_entitlement_snapshot(
    app: &AppHandle,
    games_state: &GamesState,
    cloud_state: &CloudSyncState,
) -> EntitlementSnapshot {
    let now_sec = crate::entitlement_guard::now_unix_sec();
    if let Ok(rt) = cloud_state.runtime.lock() {
        if let Some((snap, cached_at)) = rt.cached_snapshot {
            let lease_still_valid = rt
                .verified_lease
                .as_ref()
                .map(|l| l.exp > now_sec)
                .unwrap_or(true);
            if cached_at.elapsed() < ENTITLEMENT_SNAPSHOT_CACHE_TTL && lease_still_valid {
                return snap;
            }
        }
    }
    let tokens = TokenVault::load(app);
    let user = with_db(app, games_state, |db| {
        let user_raw = db.get_sync_meta(META_USER_JSON)?;
        Ok(user_raw.and_then(|s| serde_json::from_str::<UserProfile>(&s).ok()))
    })
    .ok()
    .flatten();
    let signed_in = tokens.is_some() && user.is_some();
    if !signed_in {
        let snap = EntitlementSnapshot::default();
        if let Ok(mut rt) = cloud_state.runtime.lock() {
            rt.cached_snapshot = Some((snap, std::time::Instant::now()));
        }
        return snap;
    }
    // Cold-start offline lease hydration: verify any persisted Ed25519 XQ-ENT lease
    // before locking `runtime` (avoids holding the runtime mutex across SQLite I/O).
    let needs_lease_load = cloud_state
        .runtime
        .lock()
        .ok()
        .map(|rt| {
            rt.verified_lease
                .as_ref()
                .map(|l| l.exp <= now_sec)
                .unwrap_or(true)
        })
        .unwrap_or(false);
    if needs_lease_load {
        let persisted_raw = with_db(app, games_state, |db| {
            db.get_sync_meta(META_ENTITLEMENT_LEASE)
        })
        .ok()
        .flatten();
        if let Some(raw) = persisted_raw {
            let expected_uid = user.as_ref().map(|u| u.user_id.to_string());
            if let Ok(claims) =
                crate::entitlement_guard::verify_embedded_lease(&raw, expected_uid.as_deref())
            {
                if claims.exp > now_sec {
                    if let Ok(mut rt) = cloud_state.runtime.lock() {
                        rt.verified_lease = Some(claims);
                    }
                }
            }
        }
    }
    let (is_pro, link_auto_play, ai_coach, ai_coach_daily, live_broadcast) = cloud_state
        .runtime
        .lock()
        .ok()
        .map(|rt| {
            if crate::entitlement_guard::has_embedded_pubkey() {
                match rt.verified_lease.as_ref() {
                    Some(lease) if lease.exp > now_sec => (
                        !lease.plan_code.is_empty() && lease.plan_code != "free",
                        lease.link_auto_play,
                        lease.ai_coach,
                        lease.ai_coach_daily,
                        lease.live_broadcast,
                    ),
                    _ => (false, false, false, 0, false),
                }
            } else if let Some(lease) = rt.verified_lease.as_ref().filter(|l| l.exp > now_sec) {
                (
                    !lease.plan_code.is_empty() && lease.plan_code != "free",
                    lease.link_auto_play,
                    lease.ai_coach,
                    lease.ai_coach_daily,
                    lease.live_broadcast,
                )
            } else if let Some(ent) = rt.entitlements.as_ref() {
                let paid = !ent.plan_code.is_empty() && ent.plan_code != "free";
                let lap = ent.features.link_auto_play;
                let ai = ent.features.ai_coach || paid;
                let ai_daily = ent.features.ai_coach_daily;
                let live = ent.features.live_broadcast || lap;
                (paid, lap, ai, ai_daily, live)
            } else {
                (false, false, false, 0, false)
            }
        })
        .unwrap_or((false, false, false, 0, false));

    let snap = EntitlementSnapshot {
        signed_in,
        is_pro,
        link_auto_play,
        ai_coach,
        ai_coach_daily,
        live_broadcast,
    };
    if let Ok(mut rt) = cloud_state.runtime.lock() {
        rt.cached_snapshot = Some((snap, std::time::Instant::now()));
    }
    snap
}

/// Best-effort entitlements refresh; verifies Ed25519 lease when embedded.
pub fn try_refresh_entitlements_blocking(
    app: &AppHandle,
    games_state: &GamesState,
    cloud_state: &CloudSyncState,
) -> Result<EntitlementsResponse, String> {
    let api_base = load_api_base(app, games_state)?;
    let device_id = with_db(app, games_state, |db| db.device_id())?;
    let ctx = CloudCtx {
        app,
        games_state,
        cloud_state,
        api_base: &api_base,
        device_id: &device_id,
    };
    let (ent, verified_lease) = fetch_and_verify_entitlements(ctx)?;
    if let Ok(profile) = authorized_json::<(), UserProfile>(ctx, Method::GET, "/v1/me", None) {
        if let Ok(profile_json) = serde_json::to_string(&profile) {
            let _ = with_db(app, games_state, |db| {
                db.set_sync_meta(META_USER_JSON, &profile_json)?;
                // Sync the server-disclosed masked email so the UI can always show
                // the bound mailbox, even after a QR login or a bind done elsewhere.
                if let Some(mask) = profile.masked_email.filter(|s| !s.trim().is_empty()) {
                    db.set_sync_meta(META_EMAIL_MASK, &mask)?;
                } else {
                    db.delete_sync_meta(META_EMAIL_MASK)?;
                }
                Ok(())
            });
        }
    }
    if let Ok(mut rt) = cloud_state.runtime.lock() {
        rt.entitlements = Some(ent.clone());
        rt.verified_lease = verified_lease;
        rt.cached_snapshot = None;
        rt.last_error = None;
    }
    Ok(ent)
}

fn build_status_snapshot(
    app: &AppHandle,
    games_state: &GamesState,
    cloud_state: &CloudSyncState,
) -> Result<CloudAccountStatusDto, String> {
    let api_base = load_api_base(app, games_state)?;
    let has_tokens = TokenVault::load(app).is_some();

    let (
        device_id,
        user,
        sync_cursor,
        last_sync_at,
        dirty_count,
        local_library_count,
        auth_method,
        masked_email,
    ) = with_db(app, games_state, |db| {
        let device_id = db.device_id()?;
        let user_raw = db.get_sync_meta(META_USER_JSON)?;
        let user = user_raw.and_then(|s| serde_json::from_str::<UserProfile>(&s).ok());
        let cursor = db
            .get_sync_meta(META_CURSOR)?
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0);
        let last_sync = db
            .get_sync_meta(META_LAST_SYNC_AT)?
            .and_then(|s| s.parse::<i64>().ok());
        let dirty = db.cloud_count_dirty()?;
        let lib_cnt = db.cloud_count_local_library_games()?;
        let auth_method = db
            .get_sync_meta(META_AUTH_METHOD)?
            .filter(|v| !v.trim().is_empty());
        let masked_email = db
            .get_sync_meta(META_EMAIL_MASK)?
            .filter(|v| !v.trim().is_empty());
        Ok((
            device_id,
            user,
            cursor,
            last_sync,
            dirty,
            lib_cnt,
            auth_method,
            masked_email,
        ))
    })?;

    let signed_in = has_tokens && user.is_some();
    let (entitlements, server_meta, last_error) = cloud_state
        .runtime
        .lock()
        .map(|rt| {
            (
                rt.entitlements.clone(),
                rt.server_meta.clone(),
                rt.last_error.clone(),
            )
        })
        .unwrap_or((None, None, None));

    Ok(CloudAccountStatusDto {
        signed_in,
        api_base,
        device_id,
        platform: current_platform().as_str().to_string(),
        device_name: default_device_name(),
        auth_method: if signed_in { auth_method } else { None },
        masked_email: if signed_in { masked_email } else { None },
        user,
        entitlements,
        server_meta,
        sync_cursor,
        last_sync_at,
        dirty_count,
        local_library_count,
        syncing: cloud_state.syncing.load(Ordering::SeqCst),
        last_error,
    })
}

#[tauri::command]
pub async fn cloud_get_status(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
) -> Result<CloudAccountStatusDto, String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        build_status_snapshot(&app, &games_state, &cloud_state)
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudCreateShareSnapshotInput {
    pub token: String,
    #[serde(default)]
    pub with_url_link: bool,
    #[serde(default)]
    pub referral_code: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudShareSnapshotResponse {
    pub code: String,
    pub scene: String,
    #[serde(default)]
    pub url_link: Option<String>,
    #[serde(default)]
    pub short_url: Option<String>,
}

#[tauri::command]
pub async fn cloud_create_share_snapshot(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    input: CloudCreateShareSnapshotInput,
) -> Result<CloudShareSnapshotResponse, String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let api_base = load_api_base(&app, &games_state)?;
        let url = format!("{api_base}/v1/share/snapshots");
        let clean_ref = input
            .referral_code
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let body = serde_json::json!({
            "token": input.token.trim(),
            "withUrlLink": input.with_url_link,
            "referralCode": clean_ref,
        });
        let mut resp: CloudShareSnapshotResponse =
            send_json_request(&cloud_state.http, Method::POST, &url, None, Some(&body))
                .map_err(|e| e.message)?;
        let short_url = match clean_ref.as_deref() {
            Some(r) => format!("{api_base}/s/{}?ref={r}", resp.code),
            None => format!("{api_base}/s/{}", resp.code),
        };
        resp.short_url = Some(short_url);
        Ok(resp)
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

#[tauri::command]
pub async fn cloud_fetch_meta(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
) -> Result<MetaResponse, String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let api_base = load_api_base(&app, &games_state)?;
        let url = format!("{api_base}/v1/meta");
        let meta: MetaResponse =
            send_json_request::<(), MetaResponse>(&cloud_state.http, Method::GET, &url, None, None)
                .map_err(|e| e.message)?;
        if let Ok(mut rt) = cloud_state.runtime.lock() {
            rt.server_meta = Some(meta.clone());
        }
        Ok(meta)
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

#[tauri::command]
pub async fn cloud_qr_create(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
) -> Result<QrTicketCreateResponse, String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let api_base = load_api_base(&app, &games_state)?;
        let device_id = with_db(&app, &games_state, |db| db.device_id())?;
        let req = QrTicketCreateRequest {
            device_id,
            device_name: default_device_name(),
            platform: current_platform(),
            app_version: env!("CARGO_PKG_VERSION").to_string(),
        };
        let url = format!("{api_base}/v1/auth/qr/tickets");
        let mut resp: QrTicketCreateResponse =
            send_json_request(&cloud_state.http, Method::POST, &url, None, Some(&req))
                .map_err(|e| e.message)?;
        resp.qr_image_url = resolve_qr_url(&api_base, &resp.qr_image_url);
        Ok(resp)
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

#[tauri::command]
pub async fn cloud_qr_poll(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    ticket_id: String,
    poll_secret: String,
) -> Result<CloudQrPollResultDto, String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let api_base = load_api_base(&app, &games_state)?;
        let clean_ticket = validate_url_path_token(&ticket_id, "登录票据")?;
        let clean_secret = validate_url_path_token(&poll_secret, "轮询密钥")?;
        let url = format!(
            "{api_base}/v1/auth/qr/tickets/{}?pollSecret={}",
            percent_encode_url_component(&clean_ticket),
            percent_encode_url_component(&clean_secret)
        );
        let resp: QrTicketPollResponse = send_json_request::<(), QrTicketPollResponse>(
            &cloud_state.http,
            Method::GET,
            &url,
            None,
            None,
        )
        .map_err(|e| e.message)?;

        let mut out = CloudQrPollResultDto {
            ticket_id: resp.ticket_id.to_string(),
            status: resp.status,
            expires_at: resp.expires_at,
            auth: None,
            needs_account_choice: false,
            local_library_count: 0,
            dirty_count: 0,
            previous_user_id: None,
            is_first_link: false,
        };

        if resp.status == QrTicketStatus::Approved {
            if let Some(ref auth) = resp.auth {
                let preview = stash_or_persist_auth(
                    &app,
                    &games_state,
                    &cloud_state,
                    auth,
                    "qr",
                    None,
                    false,
                )?;
                out.needs_account_choice = preview.needs_choice;
                out.local_library_count = preview.local_library_count;
                out.dirty_count = preview.dirty_count;
                out.previous_user_id = preview.previous_user_id;
                out.is_first_link = preview.is_first_link;
                if !preview.needs_choice {
                    out.auth = Some(auth.clone());
                }
            }
        }
        Ok(out)
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

/// Finish a pending QR/email auth after the user picks Merge or KeepOffline.
#[tauri::command]
pub async fn cloud_complete_pending_auth(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    strategy: AccountLinkStrategy,
) -> Result<CloudAccountStatusDto, String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let pending = {
            let mut rt = cloud_state
                .runtime
                .lock()
                .map_err(|_| "内部状态锁定失败".to_string())?;
            rt.pending_auth
                .take()
                .ok_or_else(|| "没有待确认的登录会话，请重新登录".to_string())?
        };
        persist_auth_session(
            &app,
            &games_state,
            &cloud_state,
            &pending.auth,
            &pending.auth_method,
            pending.masked_email.as_deref(),
            Some(strategy),
        )?;
        build_status_snapshot(&app, &games_state, &cloud_state)
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

/// Drop a pending QR/email auth without signing in (user cancelled the merge/keep dialog).
#[tauri::command]
pub async fn cloud_cancel_pending_auth(cloud: State<'_, CloudSyncState>) -> Result<(), String> {
    if let Ok(mut rt) = cloud.runtime.lock() {
        rt.pending_auth = None;
    }
    Ok(())
}

#[tauri::command]
pub async fn cloud_email_send(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    email: String,
    purpose: Option<EmailOtpPurpose>,
) -> Result<xq_sync_proto::OtpSendResponse, String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let effective_purpose = purpose.unwrap_or(EmailOtpPurpose::Bind);
        if effective_purpose == EmailOtpPurpose::Bind && TokenVault::load(&app).is_none() {
            return Err("请先登录后再绑定邮箱".to_string());
        }
        let clean_email = normalize_and_validate_email(&email)?;
        let api_base = load_api_base(&app, &games_state)?;
        let url = format!("{api_base}/v1/auth/email/send");
        let req = EmailSendRequest {
            email: clean_email,
            purpose: Some(effective_purpose),
            captcha_ticket: None,
        };
        send_json_request(&cloud_state.http, Method::POST, &url, None, Some(&req))
            .map_err(|e| e.message)
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

#[tauri::command]
pub async fn cloud_email_verify(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    email: String,
    code: String,
    agreed_legal_version: Option<String>,
) -> Result<CloudAuthStepResultDto, String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let clean_email = normalize_and_validate_email(&email)?;
        let clean_code = normalize_otp_code(&code)?;
        let api_base = load_api_base(&app, &games_state)?;
        let device_id = with_db(&app, &games_state, |db| db.device_id())?;
        let req = EmailVerifyRequest {
            email: clean_email.clone(),
            code: clean_code,
            device_id,
            device_name: default_device_name(),
            platform: current_platform(),
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            agreed_legal_version,
        };
        let url = format!("{api_base}/v1/auth/email/verify");
        let resp: Result<AuthResponse, HttpFailure> =
            send_json_request(&cloud_state.http, Method::POST, &url, None, Some(&req));
        finalize_direct_auth_response(
            &app,
            &games_state,
            &cloud_state,
            resp,
            "email",
            Some(mask_email(&clean_email)),
        )
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DeviceEvictLoginRequest {
    eviction_token: String,
    evict_session_ids: Vec<String>,
    evict_all: bool,
    device_id: String,
    device_name: String,
    app_version: String,
}

#[tauri::command]
pub async fn cloud_device_evict_login(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    eviction_token: String,
    evict_session_ids: Vec<String>,
    evict_all: bool,
    email: Option<String>,
) -> Result<CloudAuthStepResultDto, String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let clean_token = validate_url_path_token(&eviction_token, "设备替换凭证")?;
        if !evict_all && evict_session_ids.is_empty() {
            return Err("请至少选择一台需要下线的旧设备".to_string());
        }
        let mut clean_session_ids = Vec::with_capacity(evict_session_ids.len());
        for sid in evict_session_ids {
            clean_session_ids.push(validate_url_path_token(&sid, "设备会话")?);
        }
        let api_base = load_api_base(&app, &games_state)?;
        let device_id = with_db(&app, &games_state, |db| db.device_id())?;
        let req = DeviceEvictLoginRequest {
            eviction_token: clean_token,
            evict_session_ids: clean_session_ids,
            evict_all,
            device_id,
            device_name: default_device_name(),
            app_version: env!("CARGO_PKG_VERSION").to_string(),
        };
        let url = format!("{api_base}/v1/auth/device-evict-login");
        let resp: Result<AuthResponse, HttpFailure> =
            send_json_request(&cloud_state.http, Method::POST, &url, None, Some(&req));
        let masked_email = email
            .as_deref()
            .and_then(|raw| normalize_and_validate_email(raw).ok())
            .map(|e| mask_email(&e));
        let auth_method = if masked_email.is_some() {
            "email"
        } else {
            "qr"
        };
        finalize_direct_auth_response(
            &app,
            &games_state,
            &cloud_state,
            resp,
            auth_method,
            masked_email,
        )
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

/// Bind an email address to the signed-in account. Does not issue a new session.
#[tauri::command]
pub async fn cloud_email_bind(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    email: String,
    code: String,
) -> Result<xq_sync_proto::UserProfile, String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let api_base = load_api_base(&app, &games_state)?;
        let device_id = with_db(&app, &games_state, |db| db.device_id())?;
        let ctx = CloudCtx {
            app: &app,
            games_state: &games_state,
            cloud_state: &cloud_state,
            api_base: &api_base,
            device_id: &device_id,
        };
        let clean_email = normalize_and_validate_email(&email)?;
        let req = EmailBindRequest {
            email: clean_email.clone(),
            code: normalize_otp_code(&code)?,
        };
        let profile: UserProfile =
            authorized_json(ctx, Method::POST, "/v1/me/email/bind", Some(&req))?;
        // Prefer the server-disclosed mask when present; otherwise mask locally so
        // the bound mailbox is still shown even if the server omits the field.
        let masked = profile
            .masked_email
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| mask_email(&clean_email));
        if let Ok(profile_json) = serde_json::to_string(&profile) {
            let _ = with_db(&app, &games_state, |db| {
                db.set_sync_meta(META_USER_JSON, &profile_json)?;
                db.set_sync_meta(META_EMAIL_MASK, &masked)?;
                Ok(())
            });
        } else {
            let _ = with_db(&app, &games_state, |db| {
                db.set_sync_meta(META_EMAIL_MASK, &masked)
            });
        }
        Ok(profile)
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

#[tauri::command]
pub async fn cloud_refresh_entitlements(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    link: State<'_, crate::link::LinkState>,
) -> Result<EntitlementsResponse, String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    let link_state = link.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let ent = try_refresh_entitlements_blocking(&app, &games_state, &cloud_state)?;
        let access = crate::link::access::from_cloud(&app, &games_state, &cloud_state);
        crate::link::access::enforce_after_auth_change(&app, &link_state, access);
        Ok(ent)
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

#[tauri::command]
pub async fn cloud_list_devices(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
) -> Result<Vec<xq_sync_proto::DeviceInfo>, String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let api_base = load_api_base(&app, &games_state)?;
        let device_id = with_db(&app, &games_state, |db| db.device_id())?;
        let ctx = CloudCtx {
            app: &app,
            games_state: &games_state,
            cloud_state: &cloud_state,
            api_base: &api_base,
            device_id: &device_id,
        };
        let res: DevicesResponse =
            authorized_json::<(), DevicesResponse>(ctx, Method::GET, "/v1/me/devices", None)?;
        Ok(res.devices)
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

#[tauri::command]
pub async fn cloud_revoke_device(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    session_id: String,
) -> Result<(), String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let api_base = load_api_base(&app, &games_state)?;
        let device_id = with_db(&app, &games_state, |db| db.device_id())?;
        let ctx = CloudCtx {
            app: &app,
            games_state: &games_state,
            cloud_state: &cloud_state,
            api_base: &api_base,
            device_id: &device_id,
        };
        let clean = validate_url_path_token(&session_id, "设备会话")?;
        let path = format!("/v1/me/devices/{}", percent_encode_url_component(&clean));
        authorized_empty::<()>(ctx, Method::DELETE, &path, None)
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

#[tauri::command]
pub async fn cloud_redeem_code(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    link: State<'_, crate::link::LinkState>,
    code: String,
) -> Result<RedeemResponse, String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    let link_state = link.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let clean = code.trim().to_string();
        if clean.is_empty() {
            return Err("请输入兑换码".to_string());
        }
        let api_base = load_api_base(&app, &games_state)?;
        let device_id = with_db(&app, &games_state, |db| db.device_id())?;
        let ctx = CloudCtx {
            app: &app,
            games_state: &games_state,
            cloud_state: &cloud_state,
            api_base: &api_base,
            device_id: &device_id,
        };
        let req = RedeemRequest { code: clean };
        let res: RedeemResponse = authorized_json(ctx, Method::POST, "/v1/redeem", Some(&req))?;
        if let Ok((ent, lease)) = fetch_and_verify_entitlements(ctx) {
            if let Ok(mut rt) = cloud_state.runtime.lock() {
                rt.entitlements = Some(ent);
                rt.verified_lease = lease;
                rt.cached_snapshot = None;
            }
        }
        let access = crate::link::access::from_cloud(&app, &games_state, &cloud_state);
        crate::link::access::enforce_after_auth_change(&app, &link_state, access);
        Ok(res)
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

#[tauri::command]
pub async fn cloud_billing_list_skus(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
) -> Result<BillingSkusResponse, String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let api_base = load_api_base(&app, &games_state)?;
        let url = format!("{}/v1/billing/skus", api_base.trim_end_matches('/'));
        let resp = cloud_state
            .http
            .get(&url)
            .send()
            .map_err(|e| format!("获取会员套餐失败：{e}"))?;
        if !resp.status().is_success() {
            return Err(format!("获取会员套餐失败（HTTP {}）", resp.status()));
        }
        resp.json::<BillingSkusResponse>()
            .map_err(|e| format!("解析会员套餐失败：{e}"))
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

#[tauri::command]
pub async fn cloud_billing_create_order(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    sku_code: String,
    channel: BillingChannel,
    coupon_code: Option<String>,
) -> Result<BillingOrderDto, String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let api_base = load_api_base(&app, &games_state)?;
        let device_id = with_db(&app, &games_state, |db| db.device_id())?;
        let ctx = CloudCtx {
            app: &app,
            games_state: &games_state,
            cloud_state: &cloud_state,
            api_base: &api_base,
            device_id: &device_id,
        };
        let normalized_coupon = coupon_code
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let req = CreateOrderRequest {
            sku_code: sku_code.trim().to_string(),
            channel,
            return_url: None,
            coupon_code: normalized_coupon,
        };
        authorized_json(ctx, Method::POST, "/v1/billing/orders", Some(&req))
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

#[tauri::command]
pub async fn cloud_billing_mark_paid(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    order_id: String,
) -> Result<MarkPaidResponse, String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let clean = order_id.trim().to_string();
        if clean.is_empty() {
            return Err("订单号不能为空".to_string());
        }
        let api_base = load_api_base(&app, &games_state)?;
        let device_id = with_db(&app, &games_state, |db| db.device_id())?;
        let ctx = CloudCtx {
            app: &app,
            games_state: &games_state,
            cloud_state: &cloud_state,
            api_base: &api_base,
            device_id: &device_id,
        };
        let path = format!(
            "/v1/billing/orders/{}/mark-paid",
            percent_encode_url_component(&clean)
        );
        authorized_json::<(), MarkPaidResponse>(ctx, Method::POST, &path, None)
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

#[tauri::command]
pub async fn cloud_billing_get_order(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    link: State<'_, crate::link::LinkState>,
    order_id: String,
) -> Result<BillingOrderDto, String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    let link_state = link.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let clean = order_id.trim().to_string();
        if clean.is_empty() {
            return Err("订单号不能为空".to_string());
        }
        let api_base = load_api_base(&app, &games_state)?;
        let device_id = with_db(&app, &games_state, |db| db.device_id())?;
        let ctx = CloudCtx {
            app: &app,
            games_state: &games_state,
            cloud_state: &cloud_state,
            api_base: &api_base,
            device_id: &device_id,
        };
        let path = format!(
            "/v1/billing/orders/{}",
            percent_encode_url_component(&clean)
        );
        let order: BillingOrderDto =
            authorized_json::<(), BillingOrderDto>(ctx, Method::GET, &path, None)?;
        if order.status == BillingOrderStatus::Paid {
            if let Ok((ent, lease)) = fetch_and_verify_entitlements(ctx) {
                if let Ok(mut rt) = cloud_state.runtime.lock() {
                    rt.entitlements = Some(ent);
                    rt.verified_lease = lease;
                }
            }
            let access = crate::link::access::from_cloud(&app, &games_state, &cloud_state);
            crate::link::access::enforce_after_auth_change(&app, &link_state, access);
        }
        Ok(order)
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

/// Fetches the proxied personal QR code image as a `data:<mime>;base64,...` URL
/// so the Tauri WebView can render it inline without external CORS/CSP friction.
#[tauri::command]
pub async fn cloud_billing_fetch_qrcode(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    channel: BillingChannel,
) -> Result<String, String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let api_base = load_api_base(&app, &games_state)?;
        let url = format!(
            "{}/v1/billing/qrcode/{}",
            api_base.trim_end_matches('/'),
            channel.as_str()
        );
        let resp = cloud_state
            .http
            .get(&url)
            .send()
            .map_err(|e| format!("获取收款码图片失败：{e}"))?;
        if !resp.status().is_success() {
            return Err(format!(
                "收款码尚未配置或加载失败（HTTP {}）",
                resp.status()
            ));
        }
        let mime = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("image/png")
            .split(';')
            .next()
            .unwrap_or("image/png")
            .trim()
            .to_string();
        let bytes = resp
            .bytes()
            .map_err(|e| format!("读取收款码图片失败：{e}"))?;
        let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
        Ok(format!("data:{mime};base64,{b64}"))
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

#[tauri::command]
pub async fn cloud_messages_list(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    limit: Option<u32>,
) -> Result<InboxListResponse, String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let api_base = load_api_base(&app, &games_state)?;
        let device_id = with_db(&app, &games_state, |db| db.device_id())?;
        let ctx = CloudCtx {
            app: &app,
            games_state: &games_state,
            cloud_state: &cloud_state,
            api_base: &api_base,
            device_id: &device_id,
        };
        let path = format!(
            "/v1/messages?platform=desktop&limit={}",
            limit.unwrap_or(40)
        );
        authorized_json::<(), InboxListResponse>(ctx, Method::GET, &path, None)
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

#[tauri::command]
pub async fn cloud_messages_unread_count(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
) -> Result<UnreadCountResponse, String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let api_base = load_api_base(&app, &games_state)?;
        let device_id = with_db(&app, &games_state, |db| db.device_id())?;
        let ctx = CloudCtx {
            app: &app,
            games_state: &games_state,
            cloud_state: &cloud_state,
            api_base: &api_base,
            device_id: &device_id,
        };
        authorized_json::<(), UnreadCountResponse>(
            ctx,
            Method::GET,
            "/v1/messages/unread-count?platform=desktop",
            None,
        )
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

#[tauri::command]
pub async fn cloud_messages_mark_read(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    req: MarkMessagesReadRequest,
) -> Result<UnreadCountResponse, String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let api_base = load_api_base(&app, &games_state)?;
        let device_id = with_db(&app, &games_state, |db| db.device_id())?;
        let ctx = CloudCtx {
            app: &app,
            games_state: &games_state,
            cloud_state: &cloud_state,
            api_base: &api_base,
            device_id: &device_id,
        };
        authorized_json(
            ctx,
            Method::POST,
            "/v1/messages/read?platform=desktop",
            Some(&req),
        )
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

#[tauri::command]
pub async fn cloud_messages_delete(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    source: MessageSource,
    id: String,
) -> Result<(), String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let api_base = load_api_base(&app, &games_state)?;
        let device_id = with_db(&app, &games_state, |db| db.device_id())?;
        let ctx = CloudCtx {
            app: &app,
            games_state: &games_state,
            cloud_state: &cloud_state,
            api_base: &api_base,
            device_id: &device_id,
        };
        let path = format!(
            "/v1/messages/{}/{}",
            source.as_str(),
            percent_encode_url_component(id.trim())
        );
        authorized_empty::<()>(ctx, Method::DELETE, &path, None)
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

fn format_delete_account_error(err: &HttpFailure) -> String {
    if err.status == reqwest::StatusCode::NOT_FOUND
        || err.status == reqwest::StatusCode::METHOD_NOT_ALLOWED
    {
        return "当前同步网关暂未启用自助注销接口（DELETE /v1/me），请待服务端升级后再试"
            .to_string();
    }
    if err.status == reqwest::StatusCode::UNAUTHORIZED {
        return "当前登录状态已失效，请重新登录后再执行注销".to_string();
    }
    if err.status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return "操作过于频繁，请稍后再试".to_string();
    }
    err.message.clone()
}

#[tauri::command]
pub async fn cloud_delete_account(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    link: State<'_, crate::link::LinkState>,
) -> Result<(), String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    let link_state = link.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let api_base = load_api_base(&app, &games_state)?;
        let device_id = with_db(&app, &games_state, |db| db.device_id())?;
        let ctx = CloudCtx {
            app: &app,
            games_state: &games_state,
            cloud_state: &cloud_state,
            api_base: &api_base,
            device_id: &device_id,
        };
        authorized_empty_raw::<()>(ctx, Method::DELETE, "/v1/me", None)
            .map_err(|e| format_delete_account_error(&e))?;

        clear_local_session_only(&app, &games_state, &cloud_state);
        let _ = with_db(&app, &games_state, |db| {
            db.delete_sync_meta(META_LAST_LINKED_USER_ID)
        });
        set_last_error(&cloud_state, None);
        crate::link::access::enforce_after_auth_change(
            &app,
            &link_state,
            crate::link::access::LinkAccess::DENIED,
        );
        Ok(())
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

#[tauri::command]
pub async fn cloud_logout(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    link: State<'_, crate::link::LinkState>,
    all_devices: Option<bool>,
) -> Result<(), String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    let link_state = link.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let api_base = load_api_base(&app, &games_state)
            .unwrap_or_else(|_| DEFAULT_CLOUD_API_BASE.to_string());
        if let Some(tokens) = TokenVault::load(&app) {
            let logout_all = all_devices.unwrap_or(false);
            let body = LogoutRequest {
                refresh_token: Some(tokens.refresh_token.clone()),
                all_devices: logout_all,
            };
            let url = format!("{api_base}/v1/auth/logout");
            let first = send_empty_request(
                &cloud_state.http,
                Method::POST,
                &url,
                Some(&tokens.access_token),
                Some(&body),
            );
            // access_token 有效期仅 15 分钟；登出时若已过期(401)，先用 refresh_token 换新再补发一次登出，
            // 避免服务端残留活跃会话占用设备名额。
            if let Err(err) = first {
                if err.status == reqwest::StatusCode::UNAUTHORIZED {
                    if let Ok(device_id) = with_db(&app, &games_state, |db| db.device_id()) {
                        let ctx = CloudCtx {
                            app: &app,
                            games_state: &games_state,
                            cloud_state: &cloud_state,
                            api_base: &api_base,
                            device_id: &device_id,
                        };
                        if let Ok(refreshed) = refresh_tokens(ctx, &tokens) {
                            let retry_body = LogoutRequest {
                                refresh_token: Some(refreshed.refresh_token.clone()),
                                all_devices: logout_all,
                            };
                            let _ = send_empty_request(
                                &cloud_state.http,
                                Method::POST,
                                &url,
                                Some(&refreshed.access_token),
                                Some(&retry_body),
                            );
                        }
                    }
                }
            }
        }
        clear_local_session_only(&app, &games_state, &cloud_state);
        set_last_error(&cloud_state, None);
        crate::link::access::enforce_after_auth_change(
            &app,
            &link_state,
            crate::link::access::LinkAccess::DENIED,
        );
        Ok(())
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

struct SyncResetGuard(Arc<AtomicBool>);
impl Drop for SyncResetGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

#[tauri::command]
pub async fn cloud_sync_now(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    link: State<'_, crate::link::LinkState>,
) -> Result<CloudSyncRunReportDto, String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    let link_state = link.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let report = run_sync_blocking(&app, &games_state, &cloud_state)?;
        let access = crate::link::access::from_cloud(&app, &games_state, &cloud_state);
        crate::link::access::enforce_after_auth_change(&app, &link_state, access);
        Ok(report)
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

fn run_sync_blocking(
    app: &AppHandle,
    games_state: &GamesState,
    cloud_state: &CloudSyncState,
) -> Result<CloudSyncRunReportDto, String> {
    if cloud_state
        .syncing
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("正在同步中，请稍候".to_string());
    }
    let _guard = SyncResetGuard(Arc::clone(&cloud_state.syncing));

    let result = (|| -> Result<CloudSyncRunReportDto, String> {
        let api_base = load_api_base(app, games_state)?;
        let device_id = with_db(app, games_state, |db| db.device_id())?;
        let ctx = CloudCtx {
            app,
            games_state,
            cloud_state,
            api_base: &api_base,
            device_id: &device_id,
        };

        let mut pushed_total: usize = 0;
        let mut pulled_total: usize = 0;
        let mut conflicts_total: usize = 0;
        let mut quota_rejected_total: usize = 0;

        // Phase 1: push all dirty local entities in batches (upserts & deletes).
        for _round in 0..64 {
            let dirty_before = with_db(app, games_state, |db| db.cloud_count_dirty())?;
            let mutations = with_db(app, games_state, |db| {
                db.cloud_collect_dirty_mutations(MAX_MUTATIONS_PER_PUSH)
            })?;
            if mutations.is_empty() {
                break;
            }
            let req = PushRequest {
                device_id: device_id.clone(),
                mutations,
            };
            let push_resp: PushResponse =
                authorized_json(ctx, Method::POST, "/v1/sync/push", Some(&req))?;
            let stats = with_db(app, games_state, |db| {
                db.cloud_apply_push_results(&push_resp.results)
            })?;
            pushed_total += stats.applied + stats.merged + stats.duplicates;
            conflicts_total += stats.conflicts;
            quota_rejected_total += stats.quota_rejected;

            let dirty_after = with_db(app, games_state, |db| db.cloud_count_dirty())?;
            if dirty_after == 0 || dirty_after >= dirty_before {
                break;
            }
        }

        // Phase 2: incremental cursor pull until `hasMore == false`.
        let mut cursor: i64 = with_db(app, games_state, |db| db.get_sync_meta(META_CURSOR))?
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0);

        for _page in 0..256 {
            let path = format!(
                "/v1/sync/pull?cursor={}&limit={}&mode=full",
                cursor, DEFAULT_PULL_LIMIT
            );
            let pull_resp: PullResponse =
                authorized_json::<(), PullResponse>(ctx, Method::GET, &path, None)?;
            let apply_stats = with_db(app, games_state, |db| {
                db.cloud_apply_pulled_records(&pull_resp.records)
            })?;
            pulled_total += apply_stats.applied;

            if pull_resp.next_cursor > cursor {
                cursor = pull_resp.next_cursor;
                let cursor_str = cursor.to_string();
                with_db(app, games_state, |db| {
                    db.set_sync_meta(META_CURSOR, &cursor_str)
                })?;
            }
            if !pull_resp.has_more {
                break;
            }
        }

        // Ignore Delete op counting quirks; ensure we inspect dirty remainder accurately.
        let _ = MutationOp::Delete;
        let synced_at = now_ms();
        let synced_str = synced_at.to_string();
        let dirty_remaining = with_db(app, games_state, |db| {
            db.set_sync_meta(META_LAST_SYNC_AT, &synced_str)?;
            db.cloud_count_dirty()
        })?;

        let ent_res = fetch_and_verify_entitlements(ctx).ok();
        let entitlements = ent_res.as_ref().map(|(e, _)| e.clone());

        if let Ok(mut rt) = cloud_state.runtime.lock() {
            if let Some((ent, lease)) = ent_res {
                rt.entitlements = Some(ent);
                rt.verified_lease = lease;
                rt.cached_snapshot = None;
            }
            rt.last_error = None;
        }

        Ok(CloudSyncRunReportDto {
            pushed: pushed_total,
            pulled: pulled_total,
            conflicts: conflicts_total,
            quota_rejected: quota_rejected_total,
            dirty_remaining,
            sync_cursor: cursor,
            synced_at,
            entitlements,
        })
    })();

    match &result {
        Ok(_) => set_last_error(cloud_state, None),
        Err(msg) => set_last_error(cloud_state, Some(msg.clone())),
    }
    result
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ServerPackSummary {
    id: String,
    slug: String,
    title: String,
    subtitle: String,
    description: String,
    category: String,
    tier: String,
    version: i64,
    #[serde(default)]
    tags: Vec<String>,
    game_count: i32,
    published_at: Option<i64>,
    updated_at: i64,
    entitled: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ServerPackListResponse {
    packs: Vec<ServerPackSummary>,
    latest_version: i64,
    server_time_ms: i64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ServerPackGame {
    title: String,
    red_player: String,
    black_player: String,
    event: String,
    game_date: String,
    result: String,
    opening_tag: String,
    pgn: String,
    #[serde(default)]
    tags: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ServerPackGamesResponse {
    pack: ServerPackSummary,
    games: Vec<ServerPackGame>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudContentPackSummaryDto {
    pub id: String,
    pub slug: String,
    pub title: String,
    pub subtitle: String,
    pub description: String,
    pub category: String,
    pub tier: String,
    pub version: i64,
    pub tags: Vec<String>,
    pub game_count: i32,
    pub published_at: Option<i64>,
    pub updated_at: i64,
    pub entitled: bool,
    pub installed_version: Option<i64>,
    pub has_update: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudContentPackListDto {
    pub packs: Vec<CloudContentPackSummaryDto>,
    pub latest_version: i64,
    pub server_time_ms: i64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudContentPackDownloadReportDto {
    pub pack_slug: String,
    pub pack_title: String,
    pub pack_version: i64,
    pub folder_id: String,
    pub imported: usize,
    pub skipped_duplicates: usize,
}

pub(crate) fn cloud_optional_get<R: DeserializeOwned>(
    app: &AppHandle,
    path: &str,
) -> Result<R, String> {
    let games_state = app.state::<GamesState>();
    let cloud_state = app.state::<CloudSyncState>();
    let api_base = load_api_base(app, games_state.inner())?;
    let device_id = with_db(app, games_state.inner(), |db| db.device_id())?;
    let ctx = CloudCtx {
        app,
        games_state: games_state.inner(),
        cloud_state: cloud_state.inner(),
        api_base: &api_base,
        device_id: &device_id,
    };
    optional_auth_get_json(ctx, path)
}

pub(crate) fn cloud_authorized_post<B: Serialize, R: DeserializeOwned>(
    app: &AppHandle,
    path: &str,
    body: Option<&B>,
) -> Result<R, String> {
    let games_state = app.state::<GamesState>();
    let cloud_state = app.state::<CloudSyncState>();
    let api_base = load_api_base(app, games_state.inner())?;
    let device_id = with_db(app, games_state.inner(), |db| db.device_id())?;
    let ctx = CloudCtx {
        app,
        games_state: games_state.inner(),
        cloud_state: cloud_state.inner(),
        api_base: &api_base,
        device_id: &device_id,
    };
    authorized_json(ctx, Method::POST, path, body)
}

#[tauri::command]
pub async fn cloud_list_content_packs(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
) -> Result<CloudContentPackListDto, String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let api_base = load_api_base(&app, &games_state)?;
        let device_id = with_db(&app, &games_state, |db| db.device_id())?;
        let ctx = CloudCtx {
            app: &app,
            games_state: &games_state,
            cloud_state: &cloud_state,
            api_base: &api_base,
            device_id: &device_id,
        };
        let resp: ServerPackListResponse = optional_auth_get_json(ctx, "/v1/content/packs")?;

        let packs = with_db(&app, &games_state, |db| {
            let mut out = Vec::with_capacity(resp.packs.len());
            for p in resp.packs {
                let installed_version = db
                    .get_sync_meta(&format!("content.pack_ver.{}", p.slug))?
                    .and_then(|s| s.parse::<i64>().ok());
                let has_update = installed_version.is_some_and(|v| v < p.version);
                out.push(CloudContentPackSummaryDto {
                    id: p.id,
                    slug: p.slug,
                    title: p.title,
                    subtitle: p.subtitle,
                    description: p.description,
                    category: p.category,
                    tier: p.tier,
                    version: p.version,
                    tags: p.tags,
                    game_count: p.game_count,
                    published_at: p.published_at,
                    updated_at: p.updated_at,
                    entitled: p.entitled,
                    installed_version,
                    has_update,
                });
            }
            Ok(out)
        })?;

        Ok(CloudContentPackListDto {
            packs,
            latest_version: resp.latest_version,
            server_time_ms: resp.server_time_ms,
        })
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

#[tauri::command]
pub async fn cloud_download_content_pack(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    pack_key: String,
) -> Result<CloudContentPackDownloadReportDto, String> {
    let clean_key = validate_url_path_token(&pack_key, "专题谱包标识")?;
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let api_base = load_api_base(&app, &games_state)?;
        let device_id = with_db(&app, &games_state, |db| db.device_id())?;
        let ctx = CloudCtx {
            app: &app,
            games_state: &games_state,
            cloud_state: &cloud_state,
            api_base: &api_base,
            device_id: &device_id,
        };
        let path = format!(
            "/v1/content/packs/{}/games",
            percent_encode_url_component(&clean_key)
        );
        let resp: ServerPackGamesResponse = optional_auth_get_json(ctx, &path)?;

        let inputs: Vec<CloudPackGameInput> = resp
            .games
            .into_iter()
            .map(|g| CloudPackGameInput {
                pgn: g.pgn,
                title: g.title,
                red_player: g.red_player,
                black_player: g.black_player,
                event: g.event,
                game_date: g.game_date,
                result: g.result,
                opening_tag: g.opening_tag,
                tags: g.tags,
            })
            .collect();

        let summary = with_db(&app, &games_state, |db| {
            db.import_cloud_pack_games(
                &resp.pack.slug,
                &resp.pack.title,
                resp.pack.version,
                &resp.pack.tags,
                &inputs,
            )
        })?;

        Ok(CloudContentPackDownloadReportDto {
            pack_slug: resp.pack.slug,
            pack_title: resp.pack.title,
            pack_version: resp.pack.version,
            folder_id: summary.folder_id,
            imported: summary.imported,
            skipped_duplicates: summary.skipped_duplicates,
        })
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VisionFeedbackInput {
    pub image_data_url: String,
    pub source: String,
    #[serde(default)]
    pub app_name: Option<String>,
    #[serde(default)]
    pub predicted_fen: Option<String>,
    #[serde(default)]
    pub corrected_fen: Option<String>,
    #[serde(default)]
    pub orientation: Option<String>,
    #[serde(default)]
    pub model_id: Option<String>,
    #[serde(default)]
    pub confidence_pct: Option<u8>,
    #[serde(default)]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct VisionFeedbackUploadRequest {
    image_data_url: String,
    source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    app_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    predicted_fen: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    corrected_fen: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    orientation: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    model_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    confidence_pct: Option<u8>,
    platform: String,
    app_version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VisionFeedbackResponse {
    pub ok: bool,
    pub id: String,
    pub oss_key: String,
    pub deduplicated: bool,
    pub message: String,
}

#[tauri::command]
pub async fn cloud_submit_vision_feedback(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    input: VisionFeedbackInput,
) -> Result<VisionFeedbackResponse, String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if input.image_data_url.trim().is_empty() {
            return Err("缺少棋盘截图，无法提交反馈".to_string());
        }
        let api_base = load_api_base(&app, &games_state)?;
        let device_id = with_db(&app, &games_state, |db| db.device_id())?;
        let ctx = CloudCtx {
            app: &app,
            games_state: &games_state,
            cloud_state: &cloud_state,
            api_base: &api_base,
            device_id: &device_id,
        };
        let clean_opt = |v: Option<String>| {
            v.and_then(|s| {
                let t = s.trim();
                if t.is_empty() {
                    None
                } else {
                    Some(t.to_string())
                }
            })
        };
        let req = VisionFeedbackUploadRequest {
            image_data_url: input.image_data_url,
            source: input.source,
            app_name: clean_opt(input.app_name),
            predicted_fen: clean_opt(input.predicted_fen),
            corrected_fen: clean_opt(input.corrected_fen),
            orientation: clean_opt(input.orientation),
            model_id: clean_opt(input.model_id),
            confidence_pct: input.confidence_pct,
            platform: current_platform().as_str().to_string(),
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            note: clean_opt(input.note),
        };
        authorized_json(ctx, Method::POST, "/v1/vision/feedback", Some(&req))
    })
    .await
    .map_err(|e| format!("任务执行失败：{e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn api_base_is_fixed_to_default() {
        assert_eq!(DEFAULT_CLOUD_API_BASE, "https://api.xiangqix.com");
    }

    #[test]
    fn format_problem_error_parses_rfc9457_and_fallback() {
        let json_body = r#"{
            "type": "https://api.xiangqix.com/errors/quota_exceeded",
            "title": "Quota exceeded",
            "status": 403,
            "code": "quota_exceeded",
            "detail": "免费版最多同步 200 局"
        }"#;
        let msg = format_problem_error(reqwest::StatusCode::FORBIDDEN, json_body);
        assert!(msg.contains("quota_exceeded"));
        assert!(msg.contains("200"));

        let fallback = format_problem_error(reqwest::StatusCode::BAD_GATEWAY, "");
        assert!(fallback.contains("502"));
    }

    #[test]
    fn fallback_token_file_roundtrips_cleanly() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!("xq_cloud_tokens_{nanos}.json"));
        let tokens = StoredTokens {
            access_token: "acc-123".into(),
            refresh_token: "ref-456".into(),
            session_id: "sess-1".into(),
            user_id: "usr-1".into(),
            expires_at_ms: 1_900_000_000_000,
        };
        let encoded = serde_json::to_string(&tokens).unwrap();
        write_fallback_tokens_file(&path, &encoded).unwrap();
        let decoded = read_fallback_tokens_file(&path).unwrap();
        assert_eq!(decoded, tokens);
        let _ = fs::remove_file(&path);
    }

    #[test]
    fn resolve_qr_url_handles_relative_and_absolute() {
        assert_eq!(
            resolve_qr_url("http://39.96.162.151/", "/v1/qr/123.png"),
            "http://39.96.162.151/v1/qr/123.png"
        );
        assert_eq!(
            resolve_qr_url("https://api.xiangqix.com", "data:image/png;base64,AAA"),
            "data:image/png;base64,AAA"
        );
        assert!(resolve_qr_url("https://api.xiangqix.com", "javascript:alert(1)").is_empty());
    }

    #[test]
    fn email_and_otp_validation_rejects_injection_shapes() {
        assert!(normalize_and_validate_email("a@b.com").is_ok());
        assert!(normalize_and_validate_email("evil\n@b.com").is_err());
        assert!(normalize_and_validate_email("no-at").is_err());
        assert!(normalize_otp_code("123456").is_ok());
        assert!(normalize_otp_code("12ab56").is_err());
    }

    #[test]
    fn percent_encode_url_component_escapes_specials() {
        assert_eq!(percent_encode_url_component("ab/c?x=1"), "ab%2Fc%3Fx%3D1");
    }

    #[test]
    fn mask_email_masks_local_part_safely() {
        assert_eq!(mask_email("alice@example.com"), "al***@example.com");
        assert_eq!(mask_email("  ab@example.com "), "ab***@example.com");
        assert_eq!(mask_email("张三丰棋友@qq.com"), "张三***@qq.com");
    }

    #[test]
    fn parse_device_limit_from_body_extracts_eviction_token_and_devices() {
        let body = r#"{
            "type": "https://api.xiangqix.com/errors/device_limit",
            "title": "Device limit exceeded",
            "status": 409,
            "code": "device_limit",
            "detail": "最多同时登录 3 台设备",
            "limit": 3,
            "currentActive": 3,
            "evictionToken": "xqe_tok_123",
            "devices": [
                {
                    "sessionId": "11111111-1111-4111-8111-111111111111",
                    "deviceId": "dev-1",
                    "deviceName": "MacBook",
                    "platform": "desktop-mac",
                    "appVersion": "1.0.0",
                    "lastSeenAt": 1700000000000,
                    "isCurrent": false
                }
            ]
        }"#;
        let parsed =
            parse_device_limit_from_body(reqwest::StatusCode::CONFLICT, body).expect("parsed");
        assert_eq!(parsed.limit, 3);
        assert_eq!(parsed.current_active, 3);
        assert_eq!(parsed.eviction_token.as_deref(), Some("xqe_tok_123"));
        assert_eq!(parsed.detail.as_deref(), Some("最多同时登录 3 台设备"));
        assert_eq!(parsed.devices.len(), 1);
        assert_eq!(parsed.devices[0].device_id, "dev-1");
        assert_eq!(parsed.devices[0].platform, Platform::DesktopMac);
    }

    #[test]
    fn format_delete_account_error_maps_404_and_405_friendly() {
        let e404 = HttpFailure {
            status: reqwest::StatusCode::NOT_FOUND,
            message: "not found".into(),
            body: String::new(),
        };
        assert!(format_delete_account_error(&e404).contains("DELETE /v1/me"));

        let e405 = HttpFailure {
            status: reqwest::StatusCode::METHOD_NOT_ALLOWED,
            message: "method not allowed".into(),
            body: String::new(),
        };
        assert!(format_delete_account_error(&e405).contains("DELETE /v1/me"));

        let e401 = HttpFailure {
            status: reqwest::StatusCode::UNAUTHORIZED,
            message: "unauthorized".into(),
            body: String::new(),
        };
        assert!(format_delete_account_error(&e401).contains("重新登录"));
    }

    #[test]
    fn extract_jwt_sid_parses_valid_payload_and_rejects_invalid() {
        let payload = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(r#"{"sub":"u1","sid":"sess_new_123"}"#);
        let token = format!("hdr.{payload}.sig");
        assert_eq!(extract_jwt_sid(&token).as_deref(), Some("sess_new_123"));
        assert_eq!(extract_jwt_sid("not-a-jwt"), None);
        let no_sid = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(r#"{"sub":"u1"}"#);
        assert_eq!(extract_jwt_sid(&format!("hdr.{no_sid}.sig")), None);
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudCoachQuotaDto {
    pub ok: bool,
    pub plan_code: String,
    pub enabled: bool,
    pub daily_limit: u32,
    pub used_today: u32,
    pub remaining_today: u32,
    #[serde(default)]
    pub credits_balance: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudCoachReplyDto {
    pub ok: bool,
    pub code: Option<String>,
    pub content: Option<String>,
    pub cached: Option<bool>,
    pub model: Option<String>,
    pub message: Option<String>,
    pub used_today: Option<u32>,
    pub daily_limit: Option<u32>,
    #[serde(default)]
    pub used_credit: Option<bool>,
    #[serde(default)]
    pub credits_balance: Option<i64>,
}

pub fn cloud_coach_quota_blocking(
    app: &AppHandle,
    games_state: &GamesState,
    cloud_state: &CloudSyncState,
) -> Result<CloudCoachQuotaDto, String> {
    let api_base = load_api_base(app, games_state)?;
    let device_id = with_db(app, games_state, |db| db.device_id())?;
    let ctx = CloudCtx {
        app,
        games_state,
        cloud_state,
        api_base: &api_base,
        device_id: &device_id,
    };
    authorized_json::<(), CloudCoachQuotaDto>(ctx, Method::GET, "/v1/ai/coach/quota", None)
}

#[tauri::command]
pub async fn cloud_coach_quota(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
) -> Result<CloudCoachQuotaDto, String> {
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        cloud_coach_quota_blocking(&app, &games_state, &cloud_state)
    })
    .await
    .map_err(|e| format!("读取云端 AI 教练额度失败：{e}"))?
}

pub fn cloud_coach_explain_blocking(
    app: &AppHandle,
    games_state: &GamesState,
    cloud_state: &CloudSyncState,
    body: &serde_json::Value,
) -> Result<CloudCoachReplyDto, String> {
    let api_base = load_api_base(app, games_state)?;
    let device_id = with_db(app, games_state, |db| db.device_id())?;
    let ctx = CloudCtx {
        app,
        games_state,
        cloud_state,
        api_base: &api_base,
        device_id: &device_id,
    };
    authorized_json_with_timeout::<serde_json::Value, CloudCoachReplyDto>(
        ctx,
        Method::POST,
        "/v1/ai/coach/explain",
        Some(body),
        Some(Duration::from_secs(75)),
    )
}

pub fn cloud_coach_summary_blocking(
    app: &AppHandle,
    games_state: &GamesState,
    cloud_state: &CloudSyncState,
    body: &serde_json::Value,
) -> Result<CloudCoachReplyDto, String> {
    let api_base = load_api_base(app, games_state)?;
    let device_id = with_db(app, games_state, |db| db.device_id())?;
    let ctx = CloudCtx {
        app,
        games_state,
        cloud_state,
        api_base: &api_base,
        device_id: &device_id,
    };
    authorized_json_with_timeout::<serde_json::Value, CloudCoachReplyDto>(
        ctx,
        Method::POST,
        "/v1/ai/coach/summary",
        Some(body),
        Some(Duration::from_secs(75)),
    )
}
