//! BYOK AI Coach commands (OpenAI-compatible / Ollama with SSE streaming,
//! HTTP connection pooling, cancellation, and config/key caching) and opt-in
//! local read-only Streamable HTTP MCP server (`127.0.0.1:<port>/mcp`).

use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use xq_coach::mcp::SavedGameItem;
use xq_coach::{
    build_game_review_coach_messages_with_history, build_game_review_evidence,
    build_live_broadcast_messages, build_position_coach_messages_with_history,
    build_position_evidence, handle_mcp_request, infer_broadcast_emotion,
    is_valid_broadcast_segment, probe_question_hypothetical_move,
    render_template_broadcast_narration, sanitize_for_speech, BroadcastEmotion, BroadcastPayload,
    BroadcastSafetyMode, ChatMessage, CoachBackend, CoachStyle, EngineCandidateInput,
    GameReviewEvidence, LinkStatusView, LiveGameContext, MoveComparisonInput, PositionEvidence,
    SentenceChunker,
};
use xq_storage::GamesListFilter;

use crate::cloud_sync::{
    cloud_coach_explain_blocking, cloud_coach_quota_blocking, cloud_coach_summary_blocking,
    CloudSyncState,
};
use crate::coach_broadcast::{
    serve_sse_connection, BroadcastConfigFile, BroadcastDispatcher, BroadcastSseHub,
    BroadcastTestResponse, CoachBroadcastConfigPatch, CoachBroadcastStatusDto, OBS_OVERLAY_HTML,
};
use crate::games_cmd::{with_db, GamesState};
use crate::link::LinkState;

const KEYRING_SERVICE: &str = "com.xiangqix.desktop.coach";
const KEYRING_ACCOUNT: &str = "byok-api-key";
pub const DEFAULT_MCP_PORT: u16 = 19235;
const MAX_HTTP_BODY_BYTES: usize = 256 * 1024;
const MAX_CONCURRENT_MCP_CONNS: usize = 8;
const COACH_STREAM_EVENT: &str = "coach://stream-chunk";
const CANCELLED_ERR: &str = "COACH_REQUEST_CANCELLED";
const MAX_BROADCAST_SEGMENTS: usize = 3;
const MAX_BROADCAST_CHARS: usize = 100;

const MAX_COACH_ERROR_BODY_BYTES: u64 = 64 * 1024;
const MAX_COACH_JSON_BODY_BYTES: u64 = 512 * 1024;
const MAX_COACH_MODELS_BODY_BYTES: u64 = 1024 * 1024;
const MAX_COACH_SSE_LINE_BYTES: u64 = 64 * 1024;
const MAX_COACH_ACCUMULATED_BYTES: usize = 256 * 1024;

fn read_capped_string(resp: reqwest::blocking::Response, max_bytes: u64) -> String {
    let mut bytes = Vec::new();
    let _ = resp.take(max_bytes).read_to_end(&mut bytes);
    String::from_utf8_lossy(&bytes).into_owned()
}

/// Shared blocking HTTP client so TLS sessions & TCP connections are reused across
/// consecutive AI coach requests instead of paying 150–400ms handshake latency each time.
fn shared_http_client() -> Result<&'static reqwest::blocking::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::blocking::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::blocking::Client::builder()
                .connect_timeout(Duration::from_secs(10))
                .timeout(Duration::from_secs(75))
                .redirect(reqwest::redirect::Policy::none())
                .pool_idle_timeout(Duration::from_secs(90))
                .build()
                .map_err(|e| format!("初始化 HTTP 客户端失败：{e}"))
        })
        .as_ref()
        .map_err(Clone::clone)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CoachConfigFile {
    #[serde(default = "default_provider")]
    provider: String,
    #[serde(default = "default_base_url")]
    base_url: String,
    #[serde(default = "default_model")]
    model: String,
    #[serde(default)]
    style: CoachStyle,
    #[serde(default)]
    mcp_enabled: bool,
    #[serde(default = "default_mcp_port")]
    mcp_port: u16,
    #[serde(default)]
    broadcast: BroadcastConfigFile,
}

fn default_provider() -> String {
    "cloud".to_string()
}

fn default_base_url() -> String {
    String::new()
}

fn default_model() -> String {
    "cloud-auto".to_string()
}

fn should_use_cloud_coach(cfg: &CoachConfigFile, api_key: Option<&str>) -> bool {
    let provider = cfg.provider.trim().to_ascii_lowercase();
    if provider == "cloud" || provider.is_empty() {
        return true;
    }
    if provider == "ollama" {
        return false;
    }
    let has_key = api_key.map(|k| !k.trim().is_empty()).unwrap_or(false);
    let url = cfg.base_url.trim().to_ascii_lowercase();
    let is_local = url.starts_with("http://127.0.0.1") || url.starts_with("http://localhost");
    !has_key && !is_local
}

fn coach_style_str(style: CoachStyle) -> &'static str {
    match style {
        CoachStyle::Concise => "concise",
        CoachStyle::Teaching => "teaching",
        CoachStyle::Commentary => "commentary",
    }
}

fn default_mcp_port() -> u16 {
    DEFAULT_MCP_PORT
}

impl Default for CoachConfigFile {
    fn default() -> Self {
        Self {
            provider: default_provider(),
            base_url: default_base_url(),
            model: default_model(),
            style: CoachStyle::Teaching,
            mcp_enabled: false,
            mcp_port: DEFAULT_MCP_PORT,
            broadcast: BroadcastConfigFile::default(),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoachConfigDto {
    pub provider: String,
    pub base_url: String,
    pub model: String,
    pub style: CoachStyle,
    pub has_api_key: bool,
    pub mcp_enabled: bool,
    pub mcp_port: u16,
    pub mcp_running: bool,
    pub mcp_url: String,
    pub mcp_auth_token: String,
    pub broadcast: BroadcastConfigFile,
    pub broadcast_overlay_url: String,
    pub broadcast_events_url: String,
    pub local_server_running: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoachConfigPatch {
    pub provider: Option<String>,
    pub base_url: Option<String>,
    pub model: Option<String>,
    pub style: Option<CoachStyle>,
    /// When `Some(non_empty)`, updates the stored API key; `None` leaves it unchanged.
    pub api_key: Option<String>,
    pub mcp_port: Option<u16>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoachMcpStatusDto {
    pub enabled: bool,
    pub running: bool,
    pub port: u16,
    pub url: String,
    pub auth_token: String,
    pub read_only: bool,
    pub last_error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CoachStreamChunkEvent {
    request_id: String,
    delta: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplainPositionRequest {
    pub request_id: Option<String>,
    pub fen: String,
    pub start_fen: Option<String>,
    #[serde(default)]
    pub moves_uci: Vec<String>,
    pub opening_name_zh: Option<String>,
    #[serde(default)]
    pub candidates: Vec<EngineCandidateInput>,
    pub move_comparison: Option<MoveComparisonInput>,
    pub user_question: Option<String>,
    pub style: Option<CoachStyle>,
    #[serde(default)]
    pub history: Vec<ChatMessage>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplainPositionResponse {
    pub commentary: String,
    pub model: String,
    pub evidence: PositionEvidence,
    pub elapsed_ms: u64,
    #[serde(default)]
    pub server_cached: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplainGameReviewRequest {
    pub request_id: Option<String>,
    pub red_player: Option<String>,
    pub black_player: Option<String>,
    pub event: Option<String>,
    pub result: Option<String>,
    pub opening_name_zh: Option<String>,
    pub start_fen: Option<String>,
    #[serde(default)]
    pub moves_uci: Vec<String>,
    pub review_json: Option<String>,
    pub user_question: Option<String>,
    pub style: Option<CoachStyle>,
    pub max_turning_points: Option<usize>,
    #[serde(default)]
    pub history: Vec<ChatMessage>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExplainGameReviewResponse {
    pub commentary: String,
    pub model: String,
    pub evidence: GameReviewEvidence,
    pub elapsed_ms: u64,
    #[serde(default)]
    pub server_cached: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestConnectionRequest {
    pub base_url: Option<String>,
    pub model: Option<String>,
    pub api_key: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestConnectionResponse {
    pub ok: bool,
    pub latency_ms: u64,
    pub speed_tier: String,
    pub model: String,
    pub message: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListModelsRequest {
    pub base_url: Option<String>,
    pub api_key: Option<String>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CoachModelOption {
    pub id: String,
    pub recommended: bool,
    pub tag: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListModelsResponse {
    pub models: Vec<CoachModelOption>,
    pub recommended_model: Option<String>,
    pub source: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BroadcastNarrateMoveRequest {
    pub request_id: Option<String>,
    pub ply: u32,
    pub fen: String,
    pub start_fen: Option<String>,
    #[serde(default)]
    pub moves_uci: Vec<String>,
    pub opening_name_zh: Option<String>,
    #[serde(default)]
    pub candidates: Vec<EngineCandidateInput>,
    pub move_comparison: Option<MoveComparisonInput>,
    pub eval_delta_cp: Option<i32>,
    #[serde(default)]
    pub interrupt: bool,
    #[serde(default)]
    pub recent_utterances: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BroadcastNarrateMoveResponse {
    pub commentary: String,
    pub segments_pushed: usize,
    pub emotion: BroadcastEmotion,
    pub model: String,
    pub elapsed_ms: u64,
    pub used_template_fallback: bool,
}

struct McpServerHandle {
    port: u16,
    stop: Arc<AtomicBool>,
    join: Option<JoinHandle<()>>,
}

impl McpServerHandle {
    fn shutdown(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        // Wake the blocking `TcpListener::accept()` immediately with a loopback self-connect.
        let addr = SocketAddr::from(([127, 0, 0, 1], self.port));
        let _ = TcpStream::connect_timeout(&addr, Duration::from_millis(150));
        if let Some(j) = self.join.take() {
            let _ = j.join();
        }
    }
}

struct ActiveCoachRequest {
    request_id: String,
    cancel: Arc<AtomicBool>,
}

#[derive(Clone)]
pub struct CoachState {
    live_context: Arc<Mutex<Option<LiveGameContext>>>,
    mcp_server: Arc<Mutex<Option<McpServerHandle>>>,
    mcp_allowed: Arc<AtomicBool>,
    mcp_token: Arc<String>,
    broadcast_token: Arc<String>,
    mcp_last_error: Arc<Mutex<Option<String>>>,
    cached_config: Arc<Mutex<Option<CoachConfigFile>>>,
    cached_api_key: Arc<Mutex<Option<Option<String>>>>,
    active_request: Arc<Mutex<Option<ActiveCoachRequest>>>,
    active_broadcast_request: Arc<Mutex<Option<ActiveCoachRequest>>>,
    broadcast: Arc<BroadcastDispatcher>,
}

impl Default for CoachState {
    fn default() -> Self {
        let mcp_token = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let broadcast_token = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        Self {
            live_context: Arc::new(Mutex::new(None)),
            mcp_server: Arc::new(Mutex::new(None)),
            mcp_allowed: Arc::new(AtomicBool::new(false)),
            mcp_token: Arc::new(mcp_token),
            broadcast_token: Arc::new(broadcast_token),
            mcp_last_error: Arc::new(Mutex::new(None)),
            cached_config: Arc::new(Mutex::new(None)),
            cached_api_key: Arc::new(Mutex::new(None)),
            active_request: Arc::new(Mutex::new(None)),
            active_broadcast_request: Arc::new(Mutex::new(None)),
            broadcast: Arc::new(BroadcastDispatcher::default()),
        }
    }
}

impl CoachState {
    pub fn stop_mcp_server(&self) {
        if let Ok(mut guard) = self.mcp_server.lock() {
            if let Some(mut handle) = guard.take() {
                handle.shutdown();
            }
        }
    }

    pub fn shutdown(&self) {
        self.cancel_active_request(None);
        self.cancel_active_broadcast_request(None);
        self.broadcast.shutdown();
        self.stop_mcp_server();
    }

    fn get_config(&self, app: &AppHandle) -> Result<CoachConfigFile, String> {
        if let Ok(guard) = self.cached_config.lock() {
            if let Some(ref cfg) = *guard {
                return Ok(cfg.clone());
            }
        }
        let loaded = load_config_from_disk(app)?;
        if let Ok(mut guard) = self.cached_config.lock() {
            *guard = Some(loaded.clone());
        }
        Ok(loaded)
    }

    fn set_cached_config(&self, cfg: CoachConfigFile) {
        if let Ok(mut guard) = self.cached_config.lock() {
            *guard = Some(cfg);
        }
    }

    fn get_api_key(&self, app: &AppHandle) -> Option<String> {
        if let Ok(guard) = self.cached_api_key.lock() {
            if let Some(ref cached) = *guard {
                return cached.clone();
            }
        }
        let loaded = ApiKeyVault::load(app);
        if let Ok(mut guard) = self.cached_api_key.lock() {
            *guard = Some(loaded.clone());
        }
        loaded
    }

    fn set_cached_api_key(&self, key: Option<String>) {
        if let Ok(mut guard) = self.cached_api_key.lock() {
            *guard = Some(key);
        }
    }

    fn begin_request(&self, request_id: String) -> Arc<AtomicBool> {
        let cancel = Arc::new(AtomicBool::new(false));
        if let Ok(mut guard) = self.active_request.lock() {
            if let Some(prev) = guard.take() {
                prev.cancel.store(true, Ordering::SeqCst);
            }
            *guard = Some(ActiveCoachRequest {
                request_id,
                cancel: Arc::clone(&cancel),
            });
        }
        cancel
    }

    fn finish_request(&self, request_id: &str) {
        if let Ok(mut guard) = self.active_request.lock() {
            if guard
                .as_ref()
                .map(|r| r.request_id == request_id)
                .unwrap_or(false)
            {
                *guard = None;
            }
        }
    }

    fn cancel_active_request(&self, request_id: Option<&str>) -> bool {
        if let Ok(mut guard) = self.active_request.lock() {
            if let Some(ref active) = *guard {
                if request_id.is_none() || request_id == Some(active.request_id.as_str()) {
                    active.cancel.store(true, Ordering::SeqCst);
                    *guard = None;
                    return true;
                }
            }
        }
        false
    }

    fn begin_broadcast_request(&self, request_id: String) -> Arc<AtomicBool> {
        let cancel = Arc::new(AtomicBool::new(false));
        if let Ok(mut guard) = self.active_broadcast_request.lock() {
            if let Some(prev) = guard.take() {
                prev.cancel.store(true, Ordering::SeqCst);
            }
            *guard = Some(ActiveCoachRequest {
                request_id,
                cancel: Arc::clone(&cancel),
            });
        }
        cancel
    }

    fn finish_broadcast_request(&self, request_id: &str) {
        if let Ok(mut guard) = self.active_broadcast_request.lock() {
            if guard
                .as_ref()
                .map(|r| r.request_id == request_id)
                .unwrap_or(false)
            {
                *guard = None;
            }
        }
    }

    fn cancel_active_broadcast_request(&self, request_id: Option<&str>) -> bool {
        if let Ok(mut guard) = self.active_broadcast_request.lock() {
            if let Some(ref active) = *guard {
                if request_id.is_none() || request_id == Some(active.request_id.as_str()) {
                    active.cancel.store(true, Ordering::SeqCst);
                    *guard = None;
                    return true;
                }
            }
        }
        false
    }

    pub fn maybe_autostart_mcp(&self, app: &AppHandle) {
        if let Ok(cfg) = self.get_config(app) {
            self.mcp_allowed.store(cfg.mcp_enabled, Ordering::SeqCst);
            if cfg.mcp_enabled || cfg.broadcast.enabled {
                if let Err(err) = self.start_mcp_server(app.clone(), cfg.mcp_port) {
                    if let Ok(mut e) = self.mcp_last_error.lock() {
                        *e = Some(err);
                    }
                }
            }
        }
    }

    fn is_mcp_running(&self) -> (bool, Option<u16>) {
        if let Ok(guard) = self.mcp_server.lock() {
            if let Some(ref h) = *guard {
                if !h.stop.load(Ordering::SeqCst) {
                    return (true, Some(h.port));
                }
            }
        }
        (false, None)
    }

    fn start_mcp_server(&self, app: AppHandle, port: u16) -> Result<u16, String> {
        let mut guard = self.mcp_server.lock().map_err(|e| e.to_string())?;
        if let Some(ref h) = *guard {
            if h.port == port && !h.stop.load(Ordering::SeqCst) {
                return Ok(port);
            }
        }
        if let Some(mut old) = guard.take() {
            old.shutdown();
        }

        // Blocking accept() gives 0% idle CPU and sub-millisecond local MCP latency;
        // `McpServerHandle::shutdown()` wakes it immediately with a loopback self-connect.
        let listener = TcpListener::bind(("127.0.0.1", port))
            .map_err(|e| format!("无法在 127.0.0.1:{port} 启动本地只读 MCP 服务：{e}"))?;

        let stop = Arc::new(AtomicBool::new(false));
        let stop_flag = Arc::clone(&stop);
        let live_ctx = Arc::clone(&self.live_context);
        let mcp_allowed = Arc::clone(&self.mcp_allowed);
        let mcp_token = Arc::clone(&self.mcp_token);
        let broadcast_token = Arc::clone(&self.broadcast_token);
        let sse_hub = Arc::clone(&self.broadcast.sse_hub);
        let active_conns = Arc::new(AtomicUsize::new(0));

        let join = thread::Builder::new()
            .name("xq-coach-mcp".to_string())
            .spawn(move || loop {
                match listener.accept() {
                    Ok((mut stream, _addr)) => {
                        if stop_flag.load(Ordering::SeqCst) {
                            break;
                        }
                        let prev = active_conns.fetch_add(1, Ordering::SeqCst);
                        if prev >= MAX_CONCURRENT_MCP_CONNS {
                            active_conns.fetch_sub(1, Ordering::SeqCst);
                            write_http_response(
                                &mut stream,
                                "503 Service Unavailable",
                                r#"{"error":"too many concurrent requests"}"#,
                            );
                            continue;
                        }
                        let app_c = app.clone();
                        let ctx_c = Arc::clone(&live_ctx);
                        let mcp_c = Arc::clone(&mcp_allowed);
                        let tok_c = Arc::clone(&mcp_token);
                        let bcast_tok_c = Arc::clone(&broadcast_token);
                        let hub_c = Arc::clone(&sse_hub);
                        let stop_c = Arc::clone(&stop_flag);
                        let conns_c = Arc::clone(&active_conns);
                        let _ = thread::Builder::new()
                            .name("xq-coach-mcp-req".to_string())
                            .spawn(move || {
                                let released = handle_http_connection(
                                    stream,
                                    &app_c,
                                    &ctx_c,
                                    &mcp_c,
                                    &tok_c,
                                    &bcast_tok_c,
                                    &hub_c,
                                    &stop_c,
                                    &conns_c,
                                    port,
                                );
                                if !released {
                                    conns_c.fetch_sub(1, Ordering::SeqCst);
                                }
                            });
                    }
                    Err(_) => {
                        if stop_flag.load(Ordering::SeqCst) {
                            break;
                        }
                        thread::sleep(Duration::from_millis(50));
                    }
                }
            })
            .map_err(|e| format!("启动 MCP 服务线程失败：{e}"))?;

        *guard = Some(McpServerHandle {
            port,
            stop,
            join: Some(join),
        });
        if let Ok(mut err) = self.mcp_last_error.lock() {
            *err = None;
        }
        Ok(port)
    }
}

fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法解析应用数据目录：{e}"))?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("coach_config.json"))
}

fn fallback_key_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法解析应用数据目录：{e}"))?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("coach_api_key.secret"))
}

fn load_config_from_disk(app: &AppHandle) -> Result<CoachConfigFile, String> {
    let path = config_path(app)?;
    if !path.exists() {
        return Ok(CoachConfigFile::default());
    }
    let raw = fs::read_to_string(&path).map_err(|e| e.to_string())?;
    Ok(serde_json::from_str(&raw).unwrap_or_default())
}

fn save_config(app: &AppHandle, cfg: &CoachConfigFile) -> Result<(), String> {
    let path = config_path(app)?;
    let text = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    fs::write(&path, text).map_err(|e| e.to_string())
}

struct ApiKeyVault;

impl ApiKeyVault {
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

    fn save(app: &AppHandle, key: &str) -> Result<(), String> {
        let trimmed = key.trim();
        let fallback = fallback_key_path(app)?;
        if trimmed.is_empty() {
            return Self::clear(app);
        }
        if let Some(entry) = Self::keyring_entry() {
            if entry.set_password(trimmed).is_ok() {
                let _ = fs::remove_file(&fallback);
                return Ok(());
            }
        }
        crate::download::atomic_write_secret_bytes(&fallback, trimmed.as_bytes())
            .map_err(|e| format!("保存 API Key 失败：{e}"))?;
        Ok(())
    }

    fn load(app: &AppHandle) -> Option<String> {
        if let Some(entry) = Self::keyring_entry() {
            if let Ok(pw) = entry.get_password() {
                let trimmed = pw.trim().to_string();
                if !trimmed.is_empty() {
                    return Some(trimmed);
                }
            }
        }
        let fallback = fallback_key_path(app).ok()?;
        let raw = fs::read_to_string(&fallback).ok()?;
        let trimmed = raw.trim().to_string();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    }

    fn clear(app: &AppHandle) -> Result<(), String> {
        if let Some(entry) = Self::keyring_entry() {
            let _ = entry.delete_credential();
        }
        if let Ok(fallback) = fallback_key_path(app) {
            let _ = fs::remove_file(fallback);
        }
        Ok(())
    }
}

const BROADCAST_AUTH_KEYRING_ACCOUNT: &str = "ai_coach_broadcast_auth_header";

fn fallback_broadcast_auth_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法解析应用数据目录：{e}"))?;
    Ok(dir.join("coach_broadcast_auth.secret"))
}

struct BroadcastAuthVault;

impl BroadcastAuthVault {
    #[cfg(target_os = "macos")]
    fn keyring_entry() -> Option<keyring::Entry> {
        if cfg!(debug_assertions) {
            None
        } else {
            keyring::Entry::new(KEYRING_SERVICE, BROADCAST_AUTH_KEYRING_ACCOUNT).ok()
        }
    }

    #[cfg(not(target_os = "macos"))]
    fn keyring_entry() -> Option<keyring::Entry> {
        keyring::Entry::new(KEYRING_SERVICE, BROADCAST_AUTH_KEYRING_ACCOUNT).ok()
    }

    fn save(app: &AppHandle, auth_header: &str) -> Result<(), String> {
        let trimmed = auth_header.trim();
        let fallback = fallback_broadcast_auth_path(app)?;
        if trimmed.is_empty() {
            return Self::clear(app);
        }
        if let Some(entry) = Self::keyring_entry() {
            if entry.set_password(trimmed).is_ok() {
                let _ = fs::remove_file(&fallback);
                return Ok(());
            }
        }
        crate::download::atomic_write_secret_bytes(&fallback, trimmed.as_bytes())
            .map_err(|e| format!("保存直播鉴权头失败：{e}"))
    }

    fn load(app: &AppHandle) -> Option<String> {
        if let Some(entry) = Self::keyring_entry() {
            if let Ok(pw) = entry.get_password() {
                let trimmed = pw.trim().to_string();
                if !trimmed.is_empty() {
                    return Some(trimmed);
                }
            }
        }
        let fallback = fallback_broadcast_auth_path(app).ok()?;
        let raw = fs::read_to_string(&fallback).ok()?;
        let trimmed = raw.trim().to_string();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    }

    fn clear(app: &AppHandle) -> Result<(), String> {
        if let Some(entry) = Self::keyring_entry() {
            let _ = entry.delete_credential();
        }
        if let Ok(fallback) = fallback_broadcast_auth_path(app) {
            let _ = fs::remove_file(fallback);
        }
        Ok(())
    }
}

fn validate_llm_base_url(trimmed: &str) -> Result<(), String> {
    if trimmed.is_empty() {
        return Err("请先配置模型接口地址（Base URL）".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    let (is_https, rest) = if let Some(r) = lower.strip_prefix("https://") {
        (true, r)
    } else if let Some(r) = lower.strip_prefix("http://") {
        (false, r)
    } else {
        return Err("模型接口地址必须以 https:// 或本地 http:// 开头".to_string());
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host_port = authority.rsplit('@').next().unwrap_or(authority);
    let host = if host_port.starts_with('[') {
        host_port
            .find(']')
            .map(|end| &host_port[1..end])
            .unwrap_or("")
    } else {
        host_port.split(':').next().unwrap_or("")
    };
    if host.is_empty() {
        return Err("模型接口地址缺少有效主机名".to_string());
    }
    if let Ok(v4) = host.parse::<std::net::Ipv4Addr>() {
        if v4.is_link_local() || v4.is_unspecified() {
            return Err("模型接口地址不允许指向链路本地或元数据 IP".to_string());
        }
    }
    if let Ok(v6) = host.parse::<std::net::Ipv6Addr>() {
        let mapped_blocked = v6
            .to_ipv4_mapped()
            .map(|v4| v4.is_link_local() || v4.is_unspecified())
            .unwrap_or(false);
        if (v6.segments()[0] & 0xffc0) == 0xfe80 || v6.is_unspecified() || mapped_blocked {
            return Err("模型接口地址不允许指向链路本地或未指定 IPv6 地址".to_string());
        }
    }
    if !is_https && !is_local_llm_url(trimmed) {
        return Err("远程模型接口必须使用 https://（仅本机 Ollama/vLLM 允许 http://）".to_string());
    }
    Ok(())
}

fn build_chat_completions_url(base_url: &str) -> Result<String, String> {
    let trimmed = base_url.trim().trim_end_matches('/');
    validate_llm_base_url(trimmed)?;
    if trimmed.ends_with("/chat/completions") {
        Ok(trimmed.to_string())
    } else {
        Ok(format!("{trimmed}/chat/completions"))
    }
}

fn build_models_url(base_url: &str) -> Result<String, String> {
    let trimmed = base_url.trim().trim_end_matches('/');
    validate_llm_base_url(trimmed)?;
    let base = trimmed
        .strip_suffix("/chat/completions")
        .unwrap_or(trimmed)
        .trim_end_matches('/');
    if base.ends_with("/models") {
        Ok(base.to_string())
    } else {
        Ok(format!("{base}/models"))
    }
}

fn build_ollama_tags_url(base_url: &str) -> Option<String> {
    if !is_local_llm_url(base_url) {
        return None;
    }
    let trimmed = base_url.trim();
    let rest = trimmed.strip_prefix("http://")?;
    let authority = rest.split('/').next().filter(|s| !s.is_empty())?;
    Some(format!("http://{authority}/api/tags"))
}

fn is_non_chat_model(id: &str) -> bool {
    let lower = id.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return true;
    }
    const BLOCKED_SUBSTRINGS: &[&str] = &[
        "embedding",
        "embed-",
        "-embed",
        "rerank",
        "whisper",
        "tts-",
        "-tts",
        "dall-e",
        "moderation",
        "babbage",
        "davinci",
        "curie",
        "ada-",
        "realtime",
        "transcribe",
        "sora",
        "wanx",
        "flux",
        "stable-diffusion",
        "sdxl",
        "cogview",
        "cosyvoice",
        "paraformer",
        "sensevoice",
        "sambert",
        "speech",
        "audio-preview",
        "image-gen",
        "imagen",
    ];
    BLOCKED_SUBSTRINGS.iter().any(|k| lower.contains(k))
}

fn is_reasoning_model_id(lower: &str) -> bool {
    if lower.contains("reasoner")
        || lower.contains("thinking")
        || lower.contains("qwq")
        || lower.contains("deepseek-r1")
    {
        return true;
    }
    for prefix in ["r1", "o1", "o3", "o4"] {
        if lower == prefix
            || lower.starts_with(&format!("{prefix}-"))
            || lower.starts_with(&format!("{prefix}:"))
            || lower.contains(&format!("/{prefix}"))
            || lower.contains(&format!("-{prefix}-"))
            || lower.ends_with(&format!("-{prefix}"))
        {
            return true;
        }
    }
    false
}

fn is_tiny_local_model_id(lower: &str) -> bool {
    let bytes = lower.as_bytes();
    for i in 0..bytes.len() {
        if matches!(bytes[i], b':' | b'-' | b'_') && i + 1 < bytes.len() {
            let mut j = i + 1;
            let mut num = String::new();
            while j < bytes.len() && (bytes[j].is_ascii_digit() || bytes[j] == b'.') {
                num.push(bytes[j] as char);
                j += 1;
            }
            if !num.is_empty()
                && j < bytes.len()
                && bytes[j].eq_ignore_ascii_case(&b'b')
                && (j + 1 == bytes.len() || !bytes[j + 1].is_ascii_alphanumeric())
            {
                if let Ok(val) = num.parse::<f64>() {
                    if val > 0.0 && val < 6.0 {
                        return true;
                    }
                }
            }
        }
    }
    false
}

fn preferred_fast_chat_rank(lower: &str) -> Option<u8> {
    const PREFERRED: &[&str] = &[
        "deepseek-chat",
        "deepseek-v3",
        "qwen-plus",
        "qwen-turbo",
        "qwen-max",
        "gpt-4o-mini",
        "gpt-4.1-mini",
        "gpt-4.1-nano",
        "gpt-4o",
        "gpt-4.1",
        "glm-4-flash",
        "glm-4-air",
        "glm-4-plus",
        "qwen2.5:7b",
        "qwen2.5:14b",
        "qwen2.5:32b",
        "qwen2.5-7b",
        "qwen2.5-14b",
        "qwen3:8b",
        "qwen3:14b",
        "gemini-2.5-flash",
        "gemini-2.0-flash",
        "claude-3-5-haiku",
        "claude-3-5-sonnet",
        "claude-sonnet-4",
    ];
    for (idx, pat) in PREFERRED.iter().enumerate() {
        if lower == *pat
            || lower.starts_with(&format!("{pat}-"))
            || lower.starts_with(&format!("{pat}:"))
        {
            return Some(idx as u8);
        }
    }
    None
}

fn parse_models_payload(body: &str) -> Vec<String> {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(body) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    if let Some(arr) = val.get("data").and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(id) = item
                .get("id")
                .or_else(|| item.get("name"))
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                out.push(id.to_string());
            }
        }
    }
    if out.is_empty() {
        if let Some(arr) = val.get("models").and_then(|v| v.as_array()) {
            for item in arr {
                if let Some(id) = item
                    .get("name")
                    .or_else(|| item.get("id"))
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    out.push(id.to_string());
                }
            }
        }
    }
    out
}

fn rank_and_filter_models(raw_ids: Vec<String>) -> (Vec<CoachModelOption>, Option<String>) {
    let mut seen = std::collections::HashSet::new();
    let mut items: Vec<(u8, u8, String, Option<String>)> = Vec::new();

    for raw in raw_ids {
        let id = raw.trim().to_string();
        if id.is_empty() || !seen.insert(id.clone()) || is_non_chat_model(&id) {
            continue;
        }
        let lower = id.to_ascii_lowercase();
        if is_reasoning_model_id(&lower) {
            items.push((2, 0, id, Some("推理偏慢".to_string())));
        } else if is_tiny_local_model_id(&lower) {
            items.push((3, 0, id, Some("尺寸偏小".to_string())));
        } else if let Some(pref_idx) = preferred_fast_chat_rank(&lower) {
            items.push((0, pref_idx, id, None));
        } else {
            items.push((1, 0, id, None));
        }
    }

    items.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| a.1.cmp(&b.1))
            .then_with(|| a.2.cmp(&b.2))
    });

    let recommended_model = items
        .iter()
        .find(|(tier, _, _, _)| *tier <= 1)
        .or_else(|| items.first())
        .map(|(_, _, id, _)| id.clone());

    let models = items
        .into_iter()
        .map(|(tier, _, id, warn_tag)| {
            let is_top_rec = recommended_model.as_deref() == Some(id.as_str()) && tier <= 1;
            let tag = if is_top_rec {
                Some("推荐".to_string())
            } else if tier == 0 {
                Some("适用".to_string())
            } else {
                warn_tag
            };
            CoachModelOption {
                id,
                recommended: is_top_rec,
                tag,
            }
        })
        .collect();

    (models, recommended_model)
}

fn extract_authority_host(authority: &str) -> &str {
    let trimmed = authority.trim();
    if let Some(rest) = trimmed.strip_prefix('[') {
        if let Some(end) = rest.find(']') {
            return &trimmed[..=end + 1];
        }
    }
    trimmed.split(':').next().unwrap_or("")
}

fn is_loopback_host(host: &str) -> bool {
    let bare = extract_authority_host(host).to_ascii_lowercase();
    matches!(bare.as_str(), "127.0.0.1" | "localhost" | "[::1]")
}

fn is_local_llm_url(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    let Some(rest) = lower.strip_prefix("http://") else {
        return false;
    };
    let authority = rest.split('/').next().unwrap_or("");
    is_loopback_host(authority)
}

#[derive(Debug, PartialEq, Eq)]
enum SseLineOutcome {
    Delta(String),
    Done,
    Ignore,
}

/// Parse one OpenAI-compatible SSE `data:` line into an incremental text delta.
fn parse_sse_line(line: &str) -> SseLineOutcome {
    let trimmed = line.trim();
    let Some(payload) = trimmed.strip_prefix("data:") else {
        return SseLineOutcome::Ignore;
    };
    let data = payload.trim();
    if data.is_empty() {
        return SseLineOutcome::Ignore;
    }
    if data == "[DONE]" {
        return SseLineOutcome::Done;
    }
    let Ok(val) = serde_json::from_str::<Value>(data) else {
        return SseLineOutcome::Ignore;
    };
    if let Some(delta) = val
        .get("choices")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .and_then(|c| c.get("delta"))
        .and_then(|d| d.get("content"))
        .and_then(Value::as_str)
    {
        if !delta.is_empty() {
            return SseLineOutcome::Delta(delta.to_string());
        }
    }
    SseLineOutcome::Ignore
}

fn extract_non_stream_content(body_text: &str) -> Result<String, String> {
    let parsed: Value =
        serde_json::from_str(body_text).map_err(|e| format!("解析模型返回 JSON 失败：{e}"))?;
    let content = parsed
        .get("choices")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "模型未返回有效讲解文本".to_string())?;
    Ok(content.to_string())
}

fn format_http_error(status: reqwest::StatusCode, body_text: &str) -> String {
    let detail = serde_json::from_str::<Value>(body_text)
        .ok()
        .and_then(|v| {
            v.get("error")
                .and_then(|e| e.get("message"))
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .unwrap_or_else(|| body_text.chars().take(180).collect());
    match status.as_u16() {
        401 => format!("API Key 无效或已过期（HTTP 401）：{detail}"),
        404 => format!("接口地址或模型名称不存在（HTTP 404）：{detail}"),
        429 => format!("模型请求频率或额度受限（HTTP 429）：{detail}"),
        code => format!("模型接口返回错误（HTTP {code}）：{detail}"),
    }
}

#[allow(clippy::too_many_arguments)]
fn call_openai_compatible_chat_stream(
    app: &AppHandle,
    cfg: &CoachConfigFile,
    api_key: Option<&str>,
    messages: &[ChatMessage],
    request_id: Option<&str>,
    cancel: &AtomicBool,
    max_tokens: u32,
    on_delta: &mut dyn FnMut(&str),
) -> Result<String, String> {
    if cancel.load(Ordering::SeqCst) {
        return Err(CANCELLED_ERR.to_string());
    }
    let endpoint = build_chat_completions_url(&cfg.base_url)?;
    let model = cfg.model.trim();
    if model.is_empty() {
        return Err("请先配置模型名称（例如 deepseek-chat / qwen-plus / qwen2.5）".to_string());
    }
    let key = api_key.map(str::trim).filter(|s| !s.is_empty());
    if key.is_none() && !is_local_llm_url(&endpoint) {
        return Err(
            "尚未配置 API Key，请先在 AI 讲棋设置中填写密钥（本地 Ollama 无需密钥）".to_string(),
        );
    }

    let client = shared_http_client()?;
    let mut payload = json!({
        "model": model,
        "messages": messages,
        "max_tokens": max_tokens,
        "stream": true
    });
    if !is_reasoning_model_id(&model.to_ascii_lowercase()) {
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("temperature".to_string(), json!(0.4));
        }
    }
    let mut req = client.post(&endpoint).json(&payload);
    if let Some(k) = key {
        req = req.bearer_auth(k);
    }

    let resp = req.send().map_err(|e| {
        if cancel.load(Ordering::SeqCst) {
            CANCELLED_ERR.to_string()
        } else if e.is_timeout() {
            "请求模型超时，请检查网络或切换更快的模型".to_string()
        } else {
            format!("连接模型接口失败：{}", e.without_url())
        }
    })?;

    let status = resp.status();
    if !status.is_success() {
        let body_text = read_capped_string(resp, MAX_COACH_ERROR_BODY_BYTES);
        return Err(format_http_error(status, &body_text));
    }

    // Some proxies ignore `stream: true` and return `application/json` directly.
    let is_json_fallback = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|ct| ct.to_ascii_lowercase().contains("application/json"))
        .unwrap_or(false);
    if is_json_fallback {
        let body_text = read_capped_string(resp, MAX_COACH_JSON_BODY_BYTES);
        let content = extract_non_stream_content(&body_text)?;
        on_delta(&content);
        if let Some(rid) = request_id {
            let _ = app.emit(
                COACH_STREAM_EVENT,
                CoachStreamChunkEvent {
                    request_id: rid.to_string(),
                    delta: content.clone(),
                },
            );
        }
        return Ok(content);
    }

    let mut reader = BufReader::new(resp);
    let mut line_buf = Vec::new();
    let mut accumulated = String::new();
    let mut raw_fallback = String::new();

    loop {
        if cancel.load(Ordering::SeqCst) {
            return Err(CANCELLED_ERR.to_string());
        }
        line_buf.clear();
        let read_res = (&mut reader)
            .take(MAX_COACH_SSE_LINE_BYTES)
            .read_until(b'\n', &mut line_buf);
        match read_res {
            Ok(0) => break,
            Ok(_) => {
                let line = String::from_utf8_lossy(&line_buf);
                if raw_fallback.len() < 16384 && accumulated.is_empty() {
                    raw_fallback.push_str(&line);
                }
                match parse_sse_line(&line) {
                    SseLineOutcome::Delta(delta) => {
                        if accumulated.len().saturating_add(delta.len())
                            > MAX_COACH_ACCUMULATED_BYTES
                        {
                            break;
                        }
                        accumulated.push_str(&delta);
                        on_delta(&delta);
                        if let Some(rid) = request_id {
                            let _ = app.emit(
                                COACH_STREAM_EVENT,
                                CoachStreamChunkEvent {
                                    request_id: rid.to_string(),
                                    delta,
                                },
                            );
                        }
                    }
                    SseLineOutcome::Done => break,
                    SseLineOutcome::Ignore => {}
                }
            }
            Err(e) => {
                if cancel.load(Ordering::SeqCst) {
                    return Err(CANCELLED_ERR.to_string());
                }
                if !accumulated.trim().is_empty() {
                    break;
                }
                return Err(format!("读取模型流式响应中断：{e}"));
            }
        }
    }

    let trimmed = accumulated.trim();
    if !trimmed.is_empty() {
        return Ok(trimmed.to_string());
    }
    // Fallback if a proxy sent plain JSON without `application/json` content-type.
    if let Ok(content) = extract_non_stream_content(&raw_fallback) {
        on_delta(&content);
        if let Some(rid) = request_id {
            let _ = app.emit(
                COACH_STREAM_EVENT,
                CoachStreamChunkEvent {
                    request_id: rid.to_string(),
                    delta: content.clone(),
                },
            );
        }
        return Ok(content);
    }
    Err("模型未返回有效讲解文本".to_string())
}

struct DesktopCoachBackend<'a> {
    app: &'a AppHandle,
    live_ctx: &'a Arc<Mutex<Option<LiveGameContext>>>,
}

impl<'a> CoachBackend for DesktopCoachBackend<'a> {
    fn current_game(&self) -> Result<Option<LiveGameContext>, String> {
        let guard = self.live_ctx.lock().map_err(|e| e.to_string())?;
        Ok(guard.clone())
    }

    fn list_saved_games(
        &self,
        limit: usize,
        source: Option<String>,
        pinned_only: bool,
    ) -> Result<Vec<SavedGameItem>, String> {
        let games_state = self.app.state::<GamesState>();
        let filter = GamesListFilter {
            source,
            pinned_only: if pinned_only { Some(true) } else { None },
            limit: Some(limit.clamp(1, 50) as i64),
            ..Default::default()
        };
        let rows = with_db(self.app, games_state.inner(), |db| {
            db.list_games(Some(filter))
        })?;
        Ok(rows
            .into_iter()
            .map(|r| SavedGameItem {
                id: r.id,
                red: r.red,
                black: r.black,
                event: r.event,
                date: r.date,
                result: r.result,
                ply_count: r.ply_count,
                source: r.source,
                pinned: r.pinned,
                has_review: !r.review_json.trim().is_empty(),
            })
            .collect())
    }

    fn get_game_review(
        &self,
        game_id: i64,
        max_turning_points: usize,
    ) -> Result<GameReviewEvidence, String> {
        let games_state = self.app.state::<GamesState>();
        let rec = with_db(self.app, games_state.inner(), |db| db.get_game(game_id))?;
        let moves: Vec<String> = rec
            .moves_uci
            .split_whitespace()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect();
        let opening = rec.headers.get("Opening").map(String::as_str);
        build_game_review_evidence(
            &rec.red,
            &rec.black,
            &rec.event,
            &rec.result,
            opening,
            Some(&rec.start_fen),
            &moves,
            Some(&rec.review_json),
            max_turning_points,
        )
    }

    fn get_link_status(&self) -> Result<LinkStatusView, String> {
        let link_state = self.app.state::<LinkState>();
        let snap = link_state.status_snapshot();
        let vision = link_state.last_snapshot();
        Ok(LinkStatusView {
            active: snap.active,
            status: format!("{:?}", snap.state),
            mode: if snap.autoplay_active {
                "autoplay-active (readonly-view)".to_string()
            } else {
                "readonly-monitor".to_string()
            },
            recognized_fen: vision.and_then(|v| v.recognized_fen),
            note: Some("只读状态视图，外部 MCP 不可触发任何落子或窗口控制操作。".to_string()),
        })
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn extract_query_token(path: &str) -> Option<&str> {
    let (_, query) = path.split_once('?')?;
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == "token" && !v.is_empty() {
                return Some(v);
            }
        }
    }
    None
}

fn is_allowed_origin(origin: &str, mcp_port: u16) -> bool {
    let lower = origin.trim().to_ascii_lowercase();
    if let Some(rest) = lower.strip_prefix("http://") {
        let authority = rest.split('/').next().unwrap_or("");
        let expected_self_ip = format!("127.0.0.1:{mcp_port}");
        let expected_self_host = format!("localhost:{mcp_port}");
        if authority == expected_self_ip || authority == expected_self_host {
            return true;
        }
        #[cfg(debug_assertions)]
        if authority == "localhost:1420" || authority == "127.0.0.1:1420" {
            return true;
        }
        return false;
    }
    if let Some(rest) = lower.strip_prefix("tauri://") {
        let authority = rest.split('/').next().unwrap_or("");
        return extract_authority_host(authority) == "localhost";
    }
    if let Some(rest) = lower.strip_prefix("https://") {
        let authority = rest.split('/').next().unwrap_or("");
        return extract_authority_host(authority) == "tauri.localhost";
    }
    false
}

fn write_http_response(stream: &mut TcpStream, status: &str, body: &str) {
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes());
    let _ = stream.flush();
}

#[allow(clippy::too_many_arguments)]
fn handle_http_connection(
    mut stream: TcpStream,
    app: &AppHandle,
    live_ctx: &Arc<Mutex<Option<LiveGameContext>>>,
    mcp_allowed: &Arc<AtomicBool>,
    mcp_token: &str,
    broadcast_token: &str,
    sse_hub: &Arc<BroadcastSseHub>,
    stop_flag: &Arc<AtomicBool>,
    active_conns: &Arc<AtomicUsize>,
    port: u16,
) -> bool {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));

    let mut raw = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let mut header_end: Option<usize> = None;
    let mut content_length: usize = 0;

    while raw.len() < MAX_HTTP_BODY_BYTES + 8192 {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                raw.extend_from_slice(&chunk[..n]);
                if header_end.is_none() {
                    if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                        header_end = Some(pos + 4);
                        let hdr_text = String::from_utf8_lossy(&raw[..pos]);
                        for line in hdr_text.lines().skip(1) {
                            if let Some((k, v)) = line.split_once(':') {
                                if k.trim().eq_ignore_ascii_case("content-length") {
                                    content_length = v.trim().parse().unwrap_or(0);
                                }
                            }
                        }
                        if content_length > MAX_HTTP_BODY_BYTES {
                            write_http_response(
                                &mut stream,
                                "413 Payload Too Large",
                                r#"{"error":"payload too large"}"#,
                            );
                            return false;
                        }
                    }
                }
                if let Some(end) = header_end {
                    if raw.len() >= end + content_length {
                        break;
                    }
                }
            }
            Err(_) => break,
        }
    }

    let Some(end) = header_end else {
        write_http_response(&mut stream, "400 Bad Request", r#"{"error":"bad request"}"#);
        return false;
    };

    let hdr_text = String::from_utf8_lossy(&raw[..end - 4]);
    let mut lines = hdr_text.lines();
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("");

    let mut auth_bearer: Option<String> = None;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim();
            if key.eq_ignore_ascii_case("host") && !is_loopback_host(v) {
                write_http_response(
                    &mut stream,
                    "403 Forbidden",
                    r#"{"error":"forbidden host"}"#,
                );
                return false;
            }
            if key.eq_ignore_ascii_case("origin") && !is_allowed_origin(v, port) {
                write_http_response(
                    &mut stream,
                    "403 Forbidden",
                    r#"{"error":"forbidden origin"}"#,
                );
                return false;
            }
            if key.eq_ignore_ascii_case("authorization") {
                let val = v.trim();
                if let Some(tok) = val
                    .strip_prefix("Bearer ")
                    .or_else(|| val.strip_prefix("bearer "))
                {
                    auth_bearer = Some(tok.trim().to_string());
                }
            }
        }
    }
    let broadcast_token_valid = auth_bearer
        .as_deref()
        .map(|t| constant_time_eq(t.as_bytes(), broadcast_token.as_bytes()))
        .unwrap_or(false)
        || extract_query_token(path)
            .map(|t| constant_time_eq(t.as_bytes(), broadcast_token.as_bytes()))
            .unwrap_or(false);

    if method == "GET" && path == "/health" {
        let body = json!({
            "ok": true,
            "server": "xiangqix-coach-local",
            "readOnly": true,
            "mcpEnabled": mcp_allowed.load(Ordering::SeqCst),
            "url": format!("http://127.0.0.1:{port}/mcp"),
            "overlayUrl": format!("http://127.0.0.1:{port}/live/overlay"),
            "eventsUrl": format!("http://127.0.0.1:{port}/live/events")
        })
        .to_string();
        write_http_response(&mut stream, "200 OK", &body);
        return false;
    }

    if method == "GET" && (path == "/live/overlay" || path.starts_with("/live/overlay?")) {
        let body = OBS_OVERLAY_HTML;
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let _ = stream.write_all(resp.as_bytes());
        let _ = stream.flush();
        return false;
    }

    if method == "GET" && (path == "/live/events" || path.starts_with("/live/events?")) {
        if !broadcast_token_valid {
            write_http_response(
                &mut stream,
                "401 Unauthorized",
                r#"{"error":"missing or invalid local auth token"}"#,
            );
            return false;
        }
        if !crate::entitlement_guard::is_live_broadcast_entitled_now(app) {
            write_http_response(
                &mut stream,
                "403 Forbidden",
                r#"{"error":"live broadcast entitlement required"}"#,
            );
            return false;
        }
        // Release MCP request slot before entering long-lived SSE loop (hub enforces its own cap).
        active_conns.fetch_sub(1, Ordering::SeqCst);
        serve_sse_connection(stream, sse_hub, stop_flag);
        return true;
    }

    if method != "POST" || path != "/mcp" {
        write_http_response(&mut stream, "404 Not Found", r#"{"error":"not found"}"#);
        return false;
    }

    if !mcp_allowed.load(Ordering::SeqCst) {
        write_http_response(
            &mut stream,
            "403 Forbidden",
            r#"{"error":"local MCP server is disabled"}"#,
        );
        return false;
    }

    let mcp_bearer_ok = auth_bearer
        .as_deref()
        .map(|t| constant_time_eq(t.as_bytes(), mcp_token.as_bytes()))
        .unwrap_or(false);
    if !mcp_bearer_ok {
        write_http_response(
            &mut stream,
            "401 Unauthorized",
            r#"{"error":"missing or invalid Bearer token"}"#,
        );
        return false;
    }
    if !crate::entitlement_guard::is_ai_coach_entitled_now(app) {
        write_http_response(
            &mut stream,
            "403 Forbidden",
            r#"{"error":"ai coach entitlement required"}"#,
        );
        return false;
    }

    let body_slice = &raw[end..(end + content_length).min(raw.len())];
    let req_val: Value = match serde_json::from_slice(body_slice) {
        Ok(v) => v,
        Err(e) => {
            let err = json!({
                "jsonrpc": "2.0",
                "id": Value::Null,
                "error": { "code": -32700, "message": format!("parse error: {e}") }
            })
            .to_string();
            write_http_response(&mut stream, "400 Bad Request", &err);
            return false;
        }
    };

    let backend = DesktopCoachBackend { app, live_ctx };
    match handle_mcp_request(&req_val, &backend) {
        Some(reply) => write_http_response(&mut stream, "200 OK", &reply.to_string()),
        None => write_http_response(&mut stream, "202 Accepted", "{}"),
    }
    false
}

fn sanitized_broadcast_dto(app: &AppHandle, cfg: &BroadcastConfigFile) -> BroadcastConfigFile {
    let mut dto = cfg.clone();
    dto.has_auth_header =
        BroadcastAuthVault::load(app).is_some() || !cfg.auth_header.trim().is_empty();
    dto.auth_header.clear();
    dto
}

fn config_to_dto(app: &AppHandle, state: &CoachState, cfg: &CoachConfigFile) -> CoachConfigDto {
    let (server_running, active_port) = state.is_mcp_running();
    let port = active_port.unwrap_or(cfg.mcp_port);
    CoachConfigDto {
        provider: cfg.provider.clone(),
        base_url: cfg.base_url.clone(),
        model: cfg.model.clone(),
        style: cfg.style,
        has_api_key: state.get_api_key(app).is_some(),
        mcp_enabled: cfg.mcp_enabled,
        mcp_port: port,
        mcp_running: server_running && cfg.mcp_enabled,
        mcp_url: format!("http://127.0.0.1:{port}/mcp"),
        mcp_auth_token: state.mcp_token.as_ref().clone(),
        broadcast: sanitized_broadcast_dto(app, &cfg.broadcast),
        broadcast_overlay_url: format!(
            "http://127.0.0.1:{port}/live/overlay?token={}",
            state.broadcast_token
        ),
        broadcast_events_url: format!(
            "http://127.0.0.1:{port}/live/events?token={}",
            state.broadcast_token
        ),
        local_server_running: server_running,
    }
}

#[tauri::command]
pub async fn coach_get_config(
    app: AppHandle,
    state: State<'_, CoachState>,
) -> Result<CoachConfigDto, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = state.get_config(&app)?;
        Ok(config_to_dto(&app, &state, &cfg))
    })
    .await
    .map_err(|e| format!("读取 AI 教练配置失败：{e}"))?
}

fn same_url_origin(a: &str, b: &str) -> bool {
    let (Ok(ua), Ok(ub)) = (reqwest::Url::parse(a.trim()), reqwest::Url::parse(b.trim())) else {
        return false;
    };
    ua.scheme().eq_ignore_ascii_case(ub.scheme())
        && ua.host_str().map(|h| h.to_ascii_lowercase())
            == ub.host_str().map(|h| h.to_ascii_lowercase())
        && ua.port_or_known_default() == ub.port_or_known_default()
}

#[tauri::command]
pub async fn coach_set_config(
    app: AppHandle,
    state: State<'_, CoachState>,
    patch: CoachConfigPatch,
) -> Result<CoachConfigDto, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut cfg = state.get_config(&app)?;
        let prev_base_url = cfg.base_url.clone();
        if let Some(p) = patch.provider {
            cfg.provider = p.trim().to_string();
        }
        if let Some(u) = patch.base_url {
            cfg.base_url = u.trim().to_string();
        }
        if let Some(m) = patch.model {
            cfg.model = m.trim().to_string();
        }
        if let Some(s) = patch.style {
            cfg.style = s;
        }
        let prev_port = cfg.mcp_port;
        if let Some(port) = patch.mcp_port {
            if port < 1024 {
                return Err("端口号须在 1024–65535 之间".to_string());
            }
            cfg.mcp_port = port;
        }
        if (cfg.mcp_enabled || cfg.broadcast.enabled) && cfg.mcp_port != prev_port {
            state.start_mcp_server(app.clone(), cfg.mcp_port)?;
        }
        let explicit_new_key = patch
            .api_key
            .map(|k| k.trim().to_string())
            .filter(|k| !k.is_empty());
        if let Some(key) = explicit_new_key {
            ApiKeyVault::save(&app, &key)?;
            state.set_cached_api_key(Some(key));
        } else if !prev_base_url.trim().is_empty()
            && !cfg.base_url.trim().is_empty()
            && !same_url_origin(&prev_base_url, &cfg.base_url)
        {
            // Origin changed without re-submitting a key: clear stored key so it is never
            // forwarded to a different provider/host.
            let _ = ApiKeyVault::clear(&app);
            state.set_cached_api_key(None);
        }
        save_config(&app, &cfg)?;
        state.set_cached_config(cfg.clone());
        Ok(config_to_dto(&app, &state, &cfg))
    })
    .await
    .map_err(|e| format!("保存 AI 教练配置失败：{e}"))?
}

#[tauri::command]
pub async fn coach_clear_api_key(
    app: AppHandle,
    state: State<'_, CoachState>,
) -> Result<CoachConfigDto, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        ApiKeyVault::clear(&app)?;
        state.set_cached_api_key(None);
        let cfg = state.get_config(&app)?;
        Ok(config_to_dto(&app, &state, &cfg))
    })
    .await
    .map_err(|e| format!("清除 API Key 失败：{e}"))?
}

#[tauri::command]
pub async fn coach_cancel_request(
    state: State<'_, CoachState>,
    request_id: Option<String>,
) -> Result<bool, String> {
    Ok(state.cancel_active_request(request_id.as_deref()))
}

#[tauri::command]
pub async fn coach_test_connection(
    app: AppHandle,
    state: State<'_, CoachState>,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    req: TestConnectionRequest,
) -> Result<TestConnectionResponse, String> {
    let saved_cfg = state.get_config(&app)?;
    let saved_key = state.get_api_key(&app);
    let req_base_url = req
        .base_url
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let req_model = req
        .model
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let req_api_key = req
        .api_key
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let allow_saved_key = match req_base_url.as_deref() {
        None => true,
        Some(u) => same_url_origin(u, &saved_cfg.base_url),
    };
    let api_key = req_api_key
        .clone()
        .or(if allow_saved_key { saved_key } else { None });
    let is_cloud_test = req_model
        .as_deref()
        .map(|m| m.eq_ignore_ascii_case("cloud-auto"))
        .unwrap_or(false)
        || (req_base_url.is_none()
            && req_api_key.is_none()
            && should_use_cloud_coach(&saved_cfg, api_key.as_deref()));

    if is_cloud_test {
        let games_state = games.inner().clone();
        let cloud_state = cloud.inner().clone();
        let app_clone = app.clone();
        return tauri::async_runtime::spawn_blocking(move || {
            let t0 = Instant::now();
            let q = cloud_coach_quota_blocking(&app_clone, &games_state, &cloud_state)?;
            let latency_ms = t0.elapsed().as_millis() as u64;
            let speed_tier = if latency_ms < 800 {
                "fast"
            } else if latency_ms <= 2500 {
                "normal"
            } else {
                "slow"
            };
            let message = if q.enabled {
                format!(
                    "云端 AI 教练连接正常（{latency_ms} ms · 今日剩余 {}/{} 次）",
                    q.remaining_today, q.daily_limit
                )
            } else {
                "云端 AI 教练暂未在服务端开启或绑定模型，请稍后再试".to_string()
            };
            Ok(TestConnectionResponse {
                ok: q.enabled,
                latency_ms,
                speed_tier: speed_tier.to_string(),
                model: "cloud-auto".to_string(),
                message,
            })
        })
        .await
        .map_err(|e| format!("测试云端连接任务异常：{e}"))?;
    }

    let base_url = req_base_url.unwrap_or(saved_cfg.base_url);
    let model = req_model.unwrap_or(saved_cfg.model);

    tauri::async_runtime::spawn_blocking(move || {
        let endpoint = build_chat_completions_url(&base_url)?;
        if model.is_empty() {
            return Err("请先填写模型名称".to_string());
        }
        let key = api_key.as_deref().map(str::trim).filter(|s| !s.is_empty());
        if key.is_none() && !is_local_llm_url(&endpoint) {
            return Err("请先填写 API Key（本地 Ollama 无需密钥）".to_string());
        }
        let client = shared_http_client()?;
        let t0 = Instant::now();
        let mut test_payload = json!({
            "model": model,
            "messages": [{ "role": "user", "content": "hi" }],
            "max_tokens": 1,
            "stream": false
        });
        if !is_reasoning_model_id(&model.to_ascii_lowercase()) {
            if let Some(obj) = test_payload.as_object_mut() {
                obj.insert("temperature".to_string(), json!(0.0));
            }
        }
        let mut http = client.post(&endpoint).json(&test_payload);
        if let Some(k) = key {
            http = http.bearer_auth(k);
        }
        let resp = http
            .send()
            .map_err(|e| format!("连接模型接口失败：{}", e.without_url()))?;
        let latency_ms = t0.elapsed().as_millis() as u64;
        let status = resp.status();
        if !status.is_success() {
            let body_text = read_capped_string(resp, MAX_COACH_ERROR_BODY_BYTES);
            return Err(format_http_error(status, &body_text));
        }
        let (speed_tier, grade_zh) = if latency_ms < 1500 {
            ("fast", "极速 · 适合直播与教学")
        } else if latency_ms <= 4000 {
            ("normal", "流畅 · 适合教学，直播建议更快模型")
        } else {
            ("slow", "偏慢 · 直播自动讲棋易滞后")
        };
        Ok(TestConnectionResponse {
            ok: true,
            latency_ms,
            speed_tier: speed_tier.to_string(),
            model,
            message: format!("连接成功（{latency_ms} ms · {grade_zh}）"),
        })
    })
    .await
    .map_err(|e| format!("测试连接任务异常：{e}"))?
}

#[tauri::command]
pub async fn coach_list_models(
    app: AppHandle,
    state: State<'_, CoachState>,
    req: Option<ListModelsRequest>,
) -> Result<ListModelsResponse, String> {
    let req = req.unwrap_or_default();
    let saved_cfg = state.get_config(&app)?;
    let saved_key = state.get_api_key(&app);
    let req_base_url = req
        .base_url
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let allow_saved_key = match req_base_url.as_deref() {
        None => true,
        Some(u) => same_url_origin(u, &saved_cfg.base_url),
    };
    let base_url = req_base_url.unwrap_or(saved_cfg.base_url);
    let api_key = req
        .api_key
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or(if allow_saved_key { saved_key } else { None });

    tauri::async_runtime::spawn_blocking(move || {
        let models_url = build_models_url(&base_url)?;
        let key = api_key.as_deref().map(str::trim).filter(|s| !s.is_empty());
        let is_local = is_local_llm_url(&models_url);
        if key.is_none() && !is_local {
            return Err(
                "请先填写 API Key 才能拉取该服务商的可用模型（本地 Ollama 免密钥）".to_string(),
            );
        }

        let client = shared_http_client()?;
        let mut http = client.get(&models_url).timeout(Duration::from_secs(12));
        if let Some(k) = key {
            http = http.bearer_auth(k);
        }

        let primary_err: Option<String> = match http.send() {
            Ok(resp) => {
                let status = resp.status();
                let body = read_capped_string(resp, MAX_COACH_MODELS_BODY_BYTES);
                if status.is_success() {
                    let parsed = parse_models_payload(&body);
                    if !parsed.is_empty() {
                        let (models, recommended_model) = rank_and_filter_models(parsed);
                        return Ok(ListModelsResponse {
                            models,
                            recommended_model,
                            source: "openai-models".to_string(),
                        });
                    }
                    Some("服务商返回的可用对话模型列表为空，请手动输入模型名称".to_string())
                } else {
                    Some(format_http_error(status, &body))
                }
            }
            Err(e) => Some(format!("拉取模型列表失败：{}", e.without_url())),
        };

        // Local Ollama fallback: query native `/api/tags` when `/v1/models` is unavailable or empty.
        if let Some(tags_url) = build_ollama_tags_url(&base_url) {
            if let Ok(resp) = client.get(&tags_url).timeout(Duration::from_secs(8)).send() {
                if resp.status().is_success() {
                    let body = read_capped_string(resp, MAX_COACH_MODELS_BODY_BYTES);
                    let parsed = parse_models_payload(&body);
                    if !parsed.is_empty() {
                        let (models, recommended_model) = rank_and_filter_models(parsed);
                        return Ok(ListModelsResponse {
                            models,
                            recommended_model,
                            source: "ollama-tags".to_string(),
                        });
                    }
                    return Err(
                        "本机 Ollama 尚未拉取任何模型，请先执行如 `ollama pull qwen2.5:7b`"
                            .to_string(),
                    );
                }
            }
        }

        Err(primary_err
            .unwrap_or_else(|| "该接口不支持自动拉取模型列表，请直接手动输入模型名".to_string()))
    })
    .await
    .map_err(|e| format!("拉取模型列表任务异常：{e}"))?
}

#[tauri::command]
pub async fn coach_update_live_context(
    state: State<'_, CoachState>,
    mut context: LiveGameContext,
) -> Result<(), String> {
    if context.updated_at_ms == 0 {
        context.updated_at_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
    }
    let mut guard = state.live_context.lock().map_err(|e| e.to_string())?;
    *guard = Some(context);
    Ok(())
}

#[tauri::command]
pub async fn coach_build_position_evidence(
    req: ExplainPositionRequest,
) -> Result<PositionEvidence, String> {
    build_position_evidence(
        &req.fen,
        req.start_fen.as_deref(),
        &req.moves_uci,
        req.opening_name_zh.as_deref(),
        &req.candidates,
        req.move_comparison.as_ref(),
    )
}

#[tauri::command]
pub async fn coach_explain_position(
    app: AppHandle,
    state: State<'_, CoachState>,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    req: ExplainPositionRequest,
) -> Result<ExplainPositionResponse, String> {
    if req.moves_uci.len() > 1000 {
        return Err("棋谱步数超出 AI 讲解上限（1000 步）".to_string());
    }
    if req.user_question.as_deref().map(str::len).unwrap_or(0) > 4096 {
        return Err("提问内容过长（上限 4096 字节）".to_string());
    }
    if req.history.len() > 12 {
        return Err("追问上下文条数超出上限".to_string());
    }
    crate::entitlement_guard::require_ai_coach(&app).await?;
    let request_id = req
        .request_id
        .clone()
        .unwrap_or_else(|| format!("pos-{}", uuid::Uuid::new_v4()));
    let finish_id = request_id.clone();
    let cancel = state.begin_request(request_id.clone());
    let state_clone = state.inner().clone();
    let state_for_blocking = state_clone.clone();
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    let app_clone = app.clone();

    let result = tauri::async_runtime::spawn_blocking(move || {
        let cfg = state_for_blocking.get_config(&app_clone)?;
        let api_key = state_for_blocking.get_api_key(&app_clone);
        let t0 = Instant::now();
        let mut evidence = build_position_evidence(
            &req.fen,
            req.start_fen.as_deref(),
            &req.moves_uci,
            req.opening_name_zh.as_deref(),
            &req.candidates,
            req.move_comparison.as_ref(),
        )?;
        if let Some(q) = req.user_question.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let mut ignore_notations: Vec<&str> = Vec::new();
            if let Some(ref cmp) = evidence.move_comparison {
                if let Some(ref p) = cmp.played_wxf {
                    ignore_notations.push(p.as_str());
                }
                if let Some(ref b) = cmp.best_wxf {
                    ignore_notations.push(b.as_str());
                }
            }
            evidence.hypothetical_probe =
                probe_question_hypothetical_move(&evidence.fen, q, &ignore_notations);
        }
        let style = req.style.unwrap_or(cfg.style);
        if should_use_cloud_coach(&cfg, api_key.as_deref()) {
            let mut best_lines: Vec<Value> = evidence
                .candidates
                .iter()
                .take(3)
                .enumerate()
                .map(|(idx, c)| {
                    let moves = if !c.pv_wxf.is_empty() {
                        c.pv_wxf.iter().take(6).cloned().collect::<Vec<_>>().join(" ")
                    } else {
                        req.candidates
                            .get(idx)
                            .map(|raw| raw.pv_uci.iter().take(6).cloned().collect::<Vec<_>>().join(" "))
                            .unwrap_or_default()
                    };
                    let score_cp = req.candidates.get(idx).and_then(|raw| raw.red_cp);
                    json!({
                        "moves": moves,
                        "scoreCp": score_cp,
                    })
                })
                .collect();
            if best_lines.is_empty() {
                if let Some(best_wxf) = evidence
                    .move_comparison
                    .as_ref()
                    .and_then(|m| m.best_wxf.as_deref())
                    .filter(|s| !s.trim().is_empty())
                {
                    best_lines.push(json!({
                        "moves": best_wxf,
                        "scoreCp": req.move_comparison.as_ref().and_then(|m| m.pre_red_cp),
                    }));
                }
            }
            let move_uci = req
                .move_comparison
                .as_ref()
                .map(|m| m.played_uci.clone())
                .or_else(|| req.moves_uci.last().cloned());
            let move_label = evidence
                .move_comparison
                .as_ref()
                .and_then(|m| m.played_wxf.clone())
                .or_else(|| evidence.recent_moves_wxf.last().cloned());
            let score_cp = req
                .move_comparison
                .as_ref()
                .and_then(|m| m.post_red_cp)
                .or_else(|| req.candidates.first().and_then(|c| c.red_cp));
            let turn_number = Some(((req.moves_uci.len() / 2) + 1) as u32);
            let played_side_zh = if evidence.side_to_move == "red" {
                "黑方"
            } else {
                "红方"
            };
            let move_comparison_json = evidence.move_comparison.as_ref().map(|cmp| {
                json!({
                    "ply": cmp.ply,
                    "playedSideZh": played_side_zh,
                    "played": cmp.played_wxf,
                    "best": cmp.best_wxf,
                    "quality": cmp.quality,
                    "lossCp": cmp.loss_cp,
                })
            });
            let hypothetical_probe_zh = evidence
                .hypothetical_probe
                .as_ref()
                .map(|p| p.summary_zh.clone());
            let threats_zh: Vec<String> = evidence
                .threats
                .iter()
                .take(4)
                .map(|t| t.summary_zh.clone())
                .collect();
            let history_json: Vec<Value> = req
                .history
                .iter()
                .rev()
                .take(4)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .map(|m| json!({ "role": m.role, "content": m.content }))
                .collect();
            let payload = json!({
                "fen": req.fen,
                "moveUci": move_uci,
                "moveLabel": move_label,
                "scoreCp": score_cp,
                "bestLines": best_lines,
                "style": coach_style_str(style),
                "turnNumber": turn_number,
                "openingNameZh": evidence.opening_name_zh,
                "sideToMoveZh": evidence.side_to_move_zh,
                "phaseZh": evidence.phase_zh,
                "materialSummaryZh": evidence.material.summary_zh,
                "majorPiecesZh": evidence.major_pieces_zh,
                "recentMovesWxf": evidence.recent_moves_wxf,
                "threatsZh": threats_zh,
                "moveComparison": move_comparison_json,
                "hypotheticalProbeZh": hypothetical_probe_zh,
                "userQuestion": req.user_question.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                "history": history_json,
            });
            let reply =
                cloud_coach_explain_blocking(&app_clone, &games_state, &cloud_state, &payload)?;
            let server_cached = reply.cached.unwrap_or(false);
            let commentary = reply
                .content
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| {
                    reply.message.unwrap_or_else(|| {
                        "当前棋友使用高峰，AI 教练算力排队拥挤，请稍后再试".to_string()
                    })
                })?;
            let _ = app_clone.emit(
                COACH_STREAM_EVENT,
                CoachStreamChunkEvent {
                    request_id: request_id.clone(),
                    delta: commentary.clone(),
                },
            );
            return Ok(ExplainPositionResponse {
                commentary,
                model: reply.model.unwrap_or_else(|| "cloud-coach".to_string()),
                evidence,
                elapsed_ms: t0.elapsed().as_millis() as u64,
                server_cached,
            });
        }
        let max_tokens = match style {
            CoachStyle::Concise => 340,
            CoachStyle::Teaching => 620,
            CoachStyle::Commentary => 520,
        };
        let messages = build_position_coach_messages_with_history(
            &evidence,
            style,
            req.user_question.as_deref(),
            &req.history,
        );
        let commentary = call_openai_compatible_chat_stream(
            &app_clone,
            &cfg,
            api_key.as_deref(),
            &messages,
            Some(&request_id),
            &cancel,
            max_tokens,
            &mut |_| {},
        )?;
        Ok(ExplainPositionResponse {
            commentary,
            model: cfg.model,
            evidence,
            elapsed_ms: t0.elapsed().as_millis() as u64,
            server_cached: false,
        })
    })
    .await
    .map_err(|e| format!("AI 讲棋任务异常：{e}"))?;

    state_clone.finish_request(&finish_id);
    result
}

#[tauri::command]
pub async fn coach_explain_game_review(
    app: AppHandle,
    state: State<'_, CoachState>,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    req: ExplainGameReviewRequest,
) -> Result<ExplainGameReviewResponse, String> {
    if req.moves_uci.len() > 1000 {
        return Err("棋谱步数超出 AI 复盘上限（1000 步）".to_string());
    }
    if req.review_json.as_deref().map(str::len).unwrap_or(0) > 2 * 1024 * 1024 {
        return Err("复盘报告数据超出安全上限（2 MiB）".to_string());
    }
    crate::entitlement_guard::require_ai_coach(&app).await?;
    let request_id = req
        .request_id
        .clone()
        .unwrap_or_else(|| format!("rev-{}", uuid::Uuid::new_v4()));
    let finish_id = request_id.clone();
    let cancel = state.begin_request(request_id.clone());
    let state_clone = state.inner().clone();
    let state_for_blocking = state_clone.clone();
    let games_state = games.inner().clone();
    let cloud_state = cloud.inner().clone();
    let app_clone = app.clone();

    let result = tauri::async_runtime::spawn_blocking(move || {
        let cfg = state_for_blocking.get_config(&app_clone)?;
        let api_key = state_for_blocking.get_api_key(&app_clone);
        let t0 = Instant::now();
        let evidence = build_game_review_evidence(
            req.red_player.as_deref().unwrap_or("红方"),
            req.black_player.as_deref().unwrap_or("黑方"),
            req.event.as_deref().unwrap_or(""),
            req.result.as_deref().unwrap_or(""),
            req.opening_name_zh.as_deref(),
            req.start_fen.as_deref(),
            &req.moves_uci,
            req.review_json.as_deref(),
            req.max_turning_points.unwrap_or(5),
        )?;
        let style = req.style.unwrap_or(cfg.style);
        if should_use_cloud_coach(&cfg, api_key.as_deref()) {
            let total_moves = req.moves_uci.len().div_ceil(2).max(1) as u32;
            let key_moments: Vec<Value> = evidence
                .turning_points
                .iter()
                .take(8)
                .map(|tp| {
                    let played = if !tp.played_wxf.trim().is_empty() {
                        tp.played_wxf.as_str()
                    } else {
                        tp.played_uci.as_str()
                    };
                    let best = tp
                        .best_wxf
                        .as_deref()
                        .filter(|s| !s.trim().is_empty())
                        .or_else(|| tp.best_uci.as_deref().filter(|s| !s.trim().is_empty()));
                    json!({
                        "moveNumber": tp.ply.div_ceil(2),
                        "ply": tp.ply,
                        "side": tp.side_zh,
                        "played": played,
                        "best": best,
                        "evalSwingCp": -tp.loss_cp,
                        "tag": tp.quality,
                    })
                })
                .collect();
            let history_json: Vec<Value> = req
                .history
                .iter()
                .rev()
                .take(4)
                .collect::<Vec<_>>()
                .into_iter()
                .rev()
                .map(|m| json!({ "role": m.role, "content": m.content }))
                .collect();
            let payload = json!({
                "redPlayer": req.red_player.as_deref().unwrap_or("红方"),
                "blackPlayer": req.black_player.as_deref().unwrap_or("黑方"),
                "result": req.result.as_deref().unwrap_or(""),
                "openingNameZh": evidence.opening_name_zh,
                "totalMoves": total_moves,
                "keyMoments": key_moments,
                "style": coach_style_str(style),
                "userQuestion": req.user_question.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                "history": history_json,
            });
            let reply =
                cloud_coach_summary_blocking(&app_clone, &games_state, &cloud_state, &payload)?;
            let server_cached = reply.cached.unwrap_or(false);
            let commentary = reply
                .content
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| {
                    reply.message.unwrap_or_else(|| {
                        "当前棋友使用高峰，AI 教练算力排队拥挤，请稍后再试".to_string()
                    })
                })?;
            let _ = app_clone.emit(
                COACH_STREAM_EVENT,
                CoachStreamChunkEvent {
                    request_id: request_id.clone(),
                    delta: commentary.clone(),
                },
            );
            return Ok(ExplainGameReviewResponse {
                commentary,
                model: reply.model.unwrap_or_else(|| "cloud-coach".to_string()),
                evidence,
                elapsed_ms: t0.elapsed().as_millis() as u64,
                server_cached,
            });
        }
        let messages = build_game_review_coach_messages_with_history(
            &evidence,
            style,
            req.user_question.as_deref(),
            &req.history,
        );
        let commentary = call_openai_compatible_chat_stream(
            &app_clone,
            &cfg,
            api_key.as_deref(),
            &messages,
            Some(&request_id),
            &cancel,
            950,
            &mut |_| {},
        )?;
        Ok(ExplainGameReviewResponse {
            commentary,
            model: cfg.model,
            evidence,
            elapsed_ms: t0.elapsed().as_millis() as u64,
            server_cached: false,
        })
    })
    .await
    .map_err(|e| format!("AI 整盘复盘任务异常：{e}"))?;

    state_clone.finish_request(&finish_id);
    result
}

#[tauri::command]
pub async fn coach_mcp_status(
    app: AppHandle,
    state: State<'_, CoachState>,
) -> Result<CoachMcpStatusDto, String> {
    let cfg = state.get_config(&app)?;
    let (server_running, active_port) = state.is_mcp_running();
    let port = active_port.unwrap_or(cfg.mcp_port);
    let last_error = state.mcp_last_error.lock().ok().and_then(|g| g.clone());
    Ok(CoachMcpStatusDto {
        enabled: cfg.mcp_enabled,
        running: server_running && cfg.mcp_enabled,
        port,
        url: format!("http://127.0.0.1:{port}/mcp"),
        auth_token: state.mcp_token.as_ref().clone(),
        read_only: true,
        last_error,
    })
}

#[tauri::command]
pub async fn coach_mcp_set_enabled(
    app: AppHandle,
    state: State<'_, CoachState>,
    enabled: bool,
    port: Option<u16>,
) -> Result<CoachMcpStatusDto, String> {
    if enabled {
        crate::entitlement_guard::require_ai_coach(&app).await?;
    }
    let state_owned = state.inner().clone();
    let app2 = app.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let mut cfg = state_owned.get_config(&app2)?;
        if let Some(p) = port {
            if p < 1024 {
                return Err("端口号须在 1024–65535 之间".to_string());
            }
            cfg.mcp_port = p;
        }
        cfg.mcp_enabled = enabled;
        state_owned.mcp_allowed.store(enabled, Ordering::SeqCst);

        if enabled || cfg.broadcast.enabled {
            state_owned.start_mcp_server(app2.clone(), cfg.mcp_port)?;
        } else {
            state_owned.stop_mcp_server();
        }
        save_config(&app2, &cfg)?;
        state_owned.set_cached_config(cfg);
        Ok(())
    })
    .await
    .map_err(|e| format!("切换 MCP 服务失败：{e}"))??;
    coach_mcp_status(app, state).await
}

#[tauri::command]
pub async fn coach_broadcast_set_config(
    app: AppHandle,
    state: State<'_, CoachState>,
    patch: CoachBroadcastConfigPatch,
) -> Result<CoachConfigDto, String> {
    if patch.enabled == Some(true) {
        crate::entitlement_guard::require_live_broadcast(&app).await?;
    }
    let state_owned = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut cfg = state_owned.get_config(&app)?;
        let prev_safety = cfg.broadcast.safety_mode;
        let auth_header_patch = patch.auth_header.clone();
        cfg.broadcast.apply_patch(patch)?;
        if let Some(raw_auth) = auth_header_patch {
            BroadcastAuthVault::save(&app, &raw_auth)?;
            cfg.broadcast.has_auth_header = !raw_auth.trim().is_empty();
            cfg.broadcast.auth_header.clear();
        } else if !cfg.broadcast.auth_header.trim().is_empty() {
            // Migrate any legacy plaintext auth_header from coach.json into Keyring/vault.
            let legacy = std::mem::take(&mut cfg.broadcast.auth_header);
            let _ = BroadcastAuthVault::save(&app, &legacy);
            cfg.broadcast.has_auth_header = true;
        } else {
            cfg.broadcast.has_auth_header = BroadcastAuthVault::load(&app).is_some();
        }
        if !cfg.broadcast.enabled
            || (prev_safety != BroadcastSafetyMode::SelfPlaySafe
                && cfg.broadcast.safety_mode == BroadcastSafetyMode::SelfPlaySafe)
        {
            state_owned.cancel_active_broadcast_request(None);
            state_owned.broadcast.bump_epoch();
        }
        if cfg.broadcast.enabled || cfg.mcp_enabled {
            state_owned.start_mcp_server(app.clone(), cfg.mcp_port)?;
        } else {
            state_owned.stop_mcp_server();
        }
        save_config(&app, &cfg)?;
        state_owned.set_cached_config(cfg.clone());
        Ok(config_to_dto(&app, &state_owned, &cfg))
    })
    .await
    .map_err(|e| format!("更新直播配置失败：{e}"))?
}

#[tauri::command]
pub async fn coach_broadcast_stop(state: State<'_, CoachState>) -> Result<bool, String> {
    let cancelled = state.cancel_active_broadcast_request(None);
    state.broadcast.bump_epoch();
    state.broadcast.sse_hub.publish_event("clear", "{}");
    Ok(cancelled)
}

#[tauri::command]
pub async fn coach_broadcast_status(
    app: AppHandle,
    state: State<'_, CoachState>,
) -> Result<CoachBroadcastStatusDto, String> {
    let state_owned = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let cfg = state_owned.get_config(&app)?;
        let (local_server_running, active_port) = state_owned.is_mcp_running();
        let port = active_port.unwrap_or(cfg.mcp_port);
        Ok(CoachBroadcastStatusDto {
            config: sanitized_broadcast_dto(&app, &cfg.broadcast),
            local_server_running,
            overlay_url: format!(
                "http://127.0.0.1:{port}/live/overlay?token={}",
                state_owned.broadcast_token
            ),
            events_url: format!(
                "http://127.0.0.1:{port}/live/events?token={}",
                state_owned.broadcast_token
            ),
            auth_token: state_owned.broadcast_token.as_ref().clone(),
            sse_clients: state_owned.broadcast.sse_hub.client_count(),
            stats: state_owned.broadcast.stats_snapshot(),
        })
    })
    .await
    .map_err(|e| format!("读取直播状态失败：{e}"))?
}

#[tauri::command]
pub async fn coach_broadcast_test(
    app: AppHandle,
    state: State<'_, CoachState>,
    text: Option<String>,
    override_config: Option<CoachBroadcastConfigPatch>,
) -> Result<BroadcastTestResponse, String> {
    crate::entitlement_guard::require_live_broadcast(&app).await?;
    let state_owned = state.inner().clone();
    let dispatcher = Arc::clone(&state.broadcast);
    tauri::async_runtime::spawn_blocking(move || {
        let mut cfg = state_owned.get_config(&app)?.broadcast;
        let has_override_auth = override_config
            .as_ref()
            .and_then(|p| p.auth_header.as_deref())
            .is_some();
        if let Some(patch) = override_config {
            cfg.apply_patch(patch)?;
        }
        if !has_override_auth && cfg.auth_header.trim().is_empty() {
            if let Some(saved_auth) = BroadcastAuthVault::load(&app) {
                cfg.auth_header = saved_auth;
            }
        }
        dispatcher.send_test(&cfg, text.as_deref())
    })
    .await
    .map_err(|e| format!("测试直播数字人推送任务异常：{e}"))?
}

#[tauri::command]
pub async fn coach_broadcast_narrate_move(
    app: AppHandle,
    state: State<'_, CoachState>,
    req: BroadcastNarrateMoveRequest,
) -> Result<BroadcastNarrateMoveResponse, String> {
    crate::entitlement_guard::require_live_broadcast(&app).await?;
    let mut cfg = state.get_config(&app)?;
    if !cfg.broadcast.enabled {
        return Err("直播数字人推送尚未开启".to_string());
    }
    if cfg.broadcast.auth_header.trim().is_empty() {
        if let Some(saved_auth) = BroadcastAuthVault::load(&app) {
            cfg.broadcast.auth_header = saved_auth;
        }
    }
    let api_key = state.get_api_key(&app);
    let request_id = req
        .request_id
        .clone()
        .unwrap_or_else(|| format!("live-{}", uuid::Uuid::new_v4()));
    let finish_id = request_id.clone();
    let cancel = state.begin_broadcast_request(request_id.clone());
    let epoch = if req.interrupt {
        state.broadcast.bump_epoch()
    } else {
        state.broadcast.current_epoch()
    };
    let dispatcher = Arc::clone(&state.broadcast);
    let state_clone = state.inner().clone();
    let app_clone = app.clone();

    let result = tauri::async_runtime::spawn_blocking(move || {
        let t0 = Instant::now();
        let evidence = build_position_evidence(
            &req.fen,
            req.start_fen.as_deref(),
            &req.moves_uci,
            req.opening_name_zh.as_deref(),
            &req.candidates,
            req.move_comparison.as_ref(),
        )?;
        let emotion =
            infer_broadcast_emotion(&evidence, cfg.broadcast.safety_mode, req.eval_delta_cp);
        let messages = build_live_broadcast_messages(
            &evidence,
            cfg.broadcast.safety_mode,
            emotion,
            req.eval_delta_cp,
            &req.recent_utterances,
        );
        let opening = evidence.opening_name_zh.clone();
        // Never leak engine centipawn/mate evaluation to OBS overlay or webhooks in SelfPlaySafe mode.
        let eval_zh = if cfg.broadcast.safety_mode == BroadcastSafetyMode::SelfPlaySafe {
            None
        } else {
            evidence.candidates.first().map(|c| c.score_text_zh.clone())
        };
        let broadcast_cfg = cfg.broadcast.clone();
        let ply = req.ply;
        let want_interrupt = req.interrupt;

        let llm_ready = !cfg.base_url.trim().is_empty()
            && !cfg.model.trim().is_empty()
            && (api_key
                .as_deref()
                .map(str::trim)
                .is_some_and(|k| !k.is_empty())
                || is_local_llm_url(&cfg.base_url));

        let mut chunker = SentenceChunker::default();
        let mut segments_pushed = 0usize;
        let mut pushed_chars = 0usize;
        let mut pushed_texts: Vec<String> = Vec::new();
        let mut budget_reached = false;
        let mut quality_rejected = false;
        let mut used_template_fallback = false;
        let mut response_model = cfg.model.clone();
        let broadcast_max_tokens = if is_reasoning_model_id(&cfg.model.trim().to_ascii_lowercase())
        {
            480
        } else {
            140
        };

        let llm_text: Option<String> = if llm_ready {
            let stream_result = {
                let mut on_delta = |delta: &str| {
                    if budget_reached || quality_rejected {
                        return;
                    }
                    for seg in chunker.push(delta) {
                        if !is_valid_broadcast_segment(&seg) {
                            if segments_pushed == 0 {
                                quality_rejected = true;
                                cancel.store(true, Ordering::SeqCst);
                                break;
                            }
                            continue;
                        }
                        let seg_chars = seg.chars().count();
                        if segments_pushed >= MAX_BROADCAST_SEGMENTS
                            || (segments_pushed > 0
                                && pushed_chars + seg_chars > MAX_BROADCAST_CHARS)
                        {
                            budget_reached = true;
                            cancel.store(true, Ordering::SeqCst);
                            break;
                        }
                        let is_first = segments_pushed == 0;
                        pushed_texts.push(seg.clone());
                        pushed_chars += seg_chars;
                        dispatcher.push_segment(
                            &app_clone,
                            &broadcast_cfg,
                            epoch,
                            BroadcastPayload {
                                text: seg,
                                ply,
                                interrupt: is_first && want_interrupt,
                                emotion,
                                opening: opening.clone(),
                                eval_zh: eval_zh.clone(),
                                is_final: false,
                            },
                        );
                        segments_pushed += 1;
                        if segments_pushed >= MAX_BROADCAST_SEGMENTS
                            || pushed_chars >= MAX_BROADCAST_CHARS
                        {
                            budget_reached = true;
                            cancel.store(true, Ordering::SeqCst);
                            break;
                        }
                    }
                };
                call_openai_compatible_chat_stream(
                    &app_clone,
                    &cfg,
                    api_key.as_deref(),
                    &messages,
                    None,
                    &cancel,
                    broadcast_max_tokens,
                    &mut on_delta,
                )
            };
            match stream_result {
                Ok(raw) => {
                    if !budget_reached
                        && !quality_rejected
                        && segments_pushed < MAX_BROADCAST_SEGMENTS
                    {
                        if let Some(tail) = chunker.flush() {
                            if is_valid_broadcast_segment(&tail)
                                && (segments_pushed == 0
                                    || pushed_chars + tail.chars().count() <= MAX_BROADCAST_CHARS)
                            {
                                let is_first = segments_pushed == 0;
                                pushed_texts.push(tail.clone());
                                dispatcher.push_segment(
                                    &app_clone,
                                    &broadcast_cfg,
                                    epoch,
                                    BroadcastPayload {
                                        text: tail,
                                        ply,
                                        interrupt: is_first && want_interrupt,
                                        emotion,
                                        opening: opening.clone(),
                                        eval_zh: eval_zh.clone(),
                                        is_final: true,
                                    },
                                );
                                segments_pushed += 1;
                            }
                        }
                    }
                    if segments_pushed > 0 {
                        Some(pushed_texts.join(""))
                    } else {
                        let cleaned = sanitize_for_speech(&raw);
                        if cleaned.is_empty() || !is_valid_broadcast_segment(&cleaned) {
                            response_model = format!("{} (模板兜底)", cfg.model);
                            None
                        } else {
                            Some(cleaned)
                        }
                    }
                }
                Err(err)
                    if err.contains(CANCELLED_ERR) && budget_reached && segments_pushed > 0 =>
                {
                    Some(pushed_texts.join(""))
                }
                Err(err)
                    if err.contains(CANCELLED_ERR) && quality_rejected && segments_pushed == 0 =>
                {
                    response_model = format!("{} (模板兜底)", cfg.model);
                    None
                }
                Err(err) if err.contains(CANCELLED_ERR) => return Err(err),
                Err(_) if segments_pushed == 0 => {
                    response_model = format!("{} (模板兜底)", cfg.model);
                    None
                }
                Err(err) => return Err(err),
            }
        } else {
            response_model = "local-template".to_string();
            None
        };

        let commentary = if let Some(text) = llm_text {
            text
        } else {
            used_template_fallback = true;
            let tpl = render_template_broadcast_narration(
                &evidence,
                cfg.broadcast.safety_mode,
                req.eval_delta_cp,
            );
            let mut tpl_chunker = SentenceChunker::default();
            let mut segs = tpl_chunker.push(&tpl);
            if let Some(tail) = tpl_chunker.flush() {
                segs.push(tail);
            }
            let total = segs.len();
            for (idx, seg) in segs.into_iter().enumerate() {
                let is_first = segments_pushed == 0;
                dispatcher.push_segment(
                    &app_clone,
                    &broadcast_cfg,
                    epoch,
                    BroadcastPayload {
                        text: seg,
                        ply,
                        interrupt: is_first && want_interrupt,
                        emotion,
                        opening: opening.clone(),
                        eval_zh: eval_zh.clone(),
                        is_final: idx + 1 == total,
                    },
                );
                segments_pushed += 1;
            }
            tpl
        };

        Ok(BroadcastNarrateMoveResponse {
            commentary,
            segments_pushed,
            emotion,
            model: response_model,
            elapsed_ms: t0.elapsed().as_millis() as u64,
            used_template_fallback,
        })
    })
    .await
    .map_err(|e| format!("直播自动讲棋任务异常：{e}"))?;

    state_clone.finish_broadcast_request(&finish_id);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chat_completions_url_normalizes_cleanly() {
        assert_eq!(
            build_chat_completions_url("https://api.deepseek.com/v1/").unwrap(),
            "https://api.deepseek.com/v1/chat/completions"
        );
        assert_eq!(
            build_chat_completions_url("http://127.0.0.1:11434/v1/chat/completions").unwrap(),
            "http://127.0.0.1:11434/v1/chat/completions"
        );
        assert!(build_chat_completions_url("ftp://example.com").is_err());
    }

    #[test]
    fn loopback_host_and_origin_guards_block_external_and_spoofed_hosts() {
        assert!(is_loopback_host("127.0.0.1:19235"));
        assert!(is_loopback_host("localhost:19235"));
        assert!(is_loopback_host("[::1]:19235"));
        assert!(!is_loopback_host("evil.example.com:19235"));
        assert!(!is_loopback_host("localhost.evil.com:19235"));

        assert!(is_allowed_origin("http://127.0.0.1:1420", 1420));
        assert!(is_allowed_origin("http://localhost:1420", 1420));
        assert!(is_allowed_origin("tauri://localhost", 1420));
        assert!(is_allowed_origin("https://tauri.localhost", 1420));
        assert!(!is_allowed_origin("https://evil.example.com", 1420));
        assert!(!is_allowed_origin("http://localhost.evil.com", 1420));
        assert!(!is_allowed_origin("http://127.0.0.1.evil.com", 1420));
        assert!(!is_allowed_origin("https://tauri.localhost.evil.com", 1420));

        assert!(is_local_llm_url("http://127.0.0.1:11434/v1"));
        assert!(is_local_llm_url("http://localhost:11434/v1"));
        assert!(!is_local_llm_url("http://localhost.evil.com/v1"));
        assert!(!is_local_llm_url("https://api.deepseek.com/v1"));
    }

    #[test]
    fn sse_parser_handles_deltas_done_and_empty_reasoning_chunks() {
        assert_eq!(
            parse_sse_line(r#"data: {"choices":[{"delta":{"content":"炮二平五"}}]}"#),
            SseLineOutcome::Delta("炮二平五".to_string())
        );
        assert_eq!(
            parse_sse_line(
                r#"data: {"choices":[{"delta":{"reasoning_content":"思考中","content":null}}]}"#
            ),
            SseLineOutcome::Ignore
        );
        assert_eq!(parse_sse_line("data: [DONE]"), SseLineOutcome::Done);
        assert_eq!(parse_sse_line(": keepalive"), SseLineOutcome::Ignore);

        let fallback =
            extract_non_stream_content(r#"{"choices":[{"message":{"content":"红方中炮先手"}}]}"#)
                .unwrap();
        assert_eq!(fallback, "红方中炮先手");
    }

    #[test]
    fn models_url_and_smart_ranking_prefer_fast_chat_models() {
        assert_eq!(
            build_models_url("https://api.deepseek.com/v1/").unwrap(),
            "https://api.deepseek.com/v1/models"
        );
        assert_eq!(
            build_models_url("https://api.openai.com/v1/chat/completions").unwrap(),
            "https://api.openai.com/v1/models"
        );
        assert_eq!(
            build_ollama_tags_url("http://127.0.0.1:11434/v1").as_deref(),
            Some("http://127.0.0.1:11434/api/tags")
        );

        let parsed = parse_models_payload(
            r#"{"data":[{"id":"deepseek-reasoner"},{"id":"text-embedding-3-small"},{"id":"deepseek-chat"},{"id":"qwen2.5:1.5b"}]}"#,
        );
        let (ranked, rec) = rank_and_filter_models(parsed);
        assert_eq!(rec.as_deref(), Some("deepseek-chat"));
        assert_eq!(ranked.len(), 3); // embedding filtered out
        assert_eq!(ranked[0].id, "deepseek-chat");
        assert!(ranked[0].recommended);
        assert_eq!(ranked[1].id, "deepseek-reasoner");
        assert_eq!(ranked[1].tag.as_deref(), Some("推理偏慢"));
        assert_eq!(ranked[2].id, "qwen2.5:1.5b");
        assert_eq!(ranked[2].tag.as_deref(), Some("尺寸偏小"));
    }

    #[test]
    fn same_url_origin_distinguishes_hosts_schemes_and_ports() {
        assert!(same_url_origin(
            "https://api.deepseek.com/v1",
            "https://API.DEEPSEEK.COM:443/v1/chat/completions"
        ));
        assert!(!same_url_origin(
            "https://api.deepseek.com/v1",
            "https://evil.example.com/v1"
        ));
        assert!(!same_url_origin(
            "https://api.deepseek.com/v1",
            "http://api.deepseek.com/v1"
        ));
        assert!(!same_url_origin(
            "http://127.0.0.1:11434/v1",
            "http://127.0.0.1:11435/v1"
        ));
    }

    #[test]
    fn coach_state_uses_distinct_mcp_and_broadcast_tokens() {
        let state = CoachState::default();
        assert_ne!(state.mcp_token.as_str(), state.broadcast_token.as_str());
        assert_eq!(state.mcp_token.len(), 64);
        assert_eq!(state.broadcast_token.len(), 64);
    }
}
