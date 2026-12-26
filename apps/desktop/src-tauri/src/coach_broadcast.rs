//! Live digital-human broadcast dispatcher, local SSE event hub (`/live/events`),
//! and zero-config OBS Browser Source transparent subtitle overlay (`/live/overlay`).

use std::io::Write;
use std::net::TcpStream;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Emitter};
use xq_coach::{
    build_livetalking_body, render_webhook_body, BroadcastEmotion, BroadcastPayload,
    BroadcastSafetyMode, BroadcastTargetKind, BroadcastTriggerMode, DEFAULT_LIVETALKING_URL,
    DEFAULT_WEBHOOK_TEMPLATE,
};

pub const COACH_BROADCAST_STATUS_EVENT: &str = "coach://broadcast-status";
const MAX_SSE_CLIENTS: usize = 6;
const MAX_QUEUED_SEGMENTS: usize = 24;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn broadcast_http_client() -> Result<&'static reqwest::blocking::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::blocking::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::blocking::Client::builder()
                .connect_timeout(Duration::from_secs(3))
                .timeout(Duration::from_secs(8))
                .redirect(reqwest::redirect::Policy::none())
                .pool_idle_timeout(Duration::from_secs(60))
                .build()
                .map_err(|e| format!("初始化直播推送客户端失败：{e}"))
        })
        .as_ref()
        .map_err(Clone::clone)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BroadcastConfigFile {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_true")]
    pub auto_narrate: bool,
    #[serde(default)]
    pub trigger_mode: BroadcastTriggerMode,
    #[serde(default)]
    pub safety_mode: BroadcastSafetyMode,
    #[serde(default)]
    pub target_kind: BroadcastTargetKind,
    #[serde(default = "default_endpoint_url")]
    pub endpoint_url: String,
    #[serde(default)]
    pub session_id: i64,
    #[serde(default, skip_serializing)]
    pub auth_header: String,
    #[serde(default)]
    pub has_auth_header: bool,
    #[serde(default = "default_webhook_template")]
    pub webhook_template: String,
    #[serde(default = "default_debounce_ms")]
    pub debounce_ms: u64,
    #[serde(default = "default_cooldown_ms")]
    pub cooldown_ms: u64,
    #[serde(default = "default_true")]
    pub interrupt_on_new_move: bool,
    #[serde(default = "default_min_eval_delta_cp")]
    pub min_eval_delta_cp: i32,
}

fn default_true() -> bool {
    true
}

fn default_endpoint_url() -> String {
    DEFAULT_LIVETALKING_URL.to_string()
}

fn default_webhook_template() -> String {
    DEFAULT_WEBHOOK_TEMPLATE.to_string()
}

fn default_debounce_ms() -> u64 {
    900
}

fn default_cooldown_ms() -> u64 {
    3500
}

fn default_min_eval_delta_cp() -> i32 {
    100
}

impl Default for BroadcastConfigFile {
    fn default() -> Self {
        Self {
            enabled: false,
            auto_narrate: true,
            trigger_mode: BroadcastTriggerMode::EveryMove,
            safety_mode: BroadcastSafetyMode::Spectator,
            target_kind: BroadcastTargetKind::LiveTalking,
            endpoint_url: default_endpoint_url(),
            session_id: 0,
            auth_header: String::new(),
            has_auth_header: false,
            webhook_template: default_webhook_template(),
            debounce_ms: default_debounce_ms(),
            cooldown_ms: default_cooldown_ms(),
            interrupt_on_new_move: true,
            min_eval_delta_cp: default_min_eval_delta_cp(),
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoachBroadcastConfigPatch {
    pub enabled: Option<bool>,
    pub auto_narrate: Option<bool>,
    pub trigger_mode: Option<BroadcastTriggerMode>,
    pub safety_mode: Option<BroadcastSafetyMode>,
    pub target_kind: Option<BroadcastTargetKind>,
    pub endpoint_url: Option<String>,
    pub session_id: Option<i64>,
    pub auth_header: Option<String>,
    pub webhook_template: Option<String>,
    pub debounce_ms: Option<u64>,
    pub cooldown_ms: Option<u64>,
    pub interrupt_on_new_move: Option<bool>,
    pub min_eval_delta_cp: Option<i32>,
}

impl BroadcastConfigFile {
    pub fn apply_patch(&mut self, patch: CoachBroadcastConfigPatch) -> Result<(), String> {
        if let Some(v) = patch.enabled {
            self.enabled = v;
        }
        if let Some(v) = patch.auto_narrate {
            self.auto_narrate = v;
        }
        if let Some(v) = patch.trigger_mode {
            self.trigger_mode = v;
        }
        if let Some(v) = patch.safety_mode {
            self.safety_mode = v;
        }
        if let Some(v) = patch.target_kind {
            self.target_kind = v;
        }
        if let Some(v) = patch.endpoint_url {
            let trimmed = v.trim();
            validate_broadcast_endpoint_url(trimmed)?;
            self.endpoint_url = trimmed.to_string();
        }
        if let Some(v) = patch.session_id {
            self.session_id = v;
        }
        if let Some(v) = patch.auth_header {
            self.auth_header = v.trim().to_string();
            self.has_auth_header = !self.auth_header.is_empty();
        }
        if let Some(v) = patch.webhook_template {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                // Validate template with a dummy payload immediately on save.
                let sample = BroadcastPayload {
                    text: "测试".to_string(),
                    ply: 1,
                    interrupt: false,
                    emotion: BroadcastEmotion::Calm,
                    opening: Some("中炮局".to_string()),
                    eval_zh: Some("均势".to_string()),
                    is_final: true,
                };
                render_webhook_body(trimmed, &sample)?;
                self.webhook_template = trimmed.to_string();
            } else {
                self.webhook_template = default_webhook_template();
            }
        }
        if let Some(v) = patch.debounce_ms {
            self.debounce_ms = v.clamp(300, 5000);
        }
        if let Some(v) = patch.cooldown_ms {
            self.cooldown_ms = v.clamp(500, 30000);
        }
        if let Some(v) = patch.interrupt_on_new_move {
            self.interrupt_on_new_move = v;
        }
        if let Some(v) = patch.min_eval_delta_cp {
            self.min_eval_delta_cp = v.clamp(30, 500);
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BroadcastRuntimeStats {
    pub sent_segments: u64,
    pub failed_segments: u64,
    pub last_sent_at_ms: Option<u64>,
    pub last_text: Option<String>,
    pub last_error: Option<String>,
    pub last_latency_ms: Option<u64>,
}

/// Validates an outbound broadcast webhook URL:
/// - Must use `https://` for non-loopback hosts (`http://` is permitted only on loopback).
/// - Blocks cloud metadata / link-local ranges (`169.254.0.0/16`, `fe80::/10`).
pub fn validate_broadcast_endpoint_url(raw: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    let lower = trimmed.to_ascii_lowercase();
    let (is_https, rest) = if let Some(r) = lower.strip_prefix("https://") {
        (true, r)
    } else if let Some(r) = lower.strip_prefix("http://") {
        (false, r)
    } else {
        return Err("数字人推送接口地址必须以 https:// 或本地 http:// 开头".to_string());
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
        return Err("数字人推送接口地址缺少有效主机名".to_string());
    }
    let is_loopback = host == "localhost"
        || host == "127.0.0.1"
        || host == "::1"
        || host
            .parse::<std::net::Ipv4Addr>()
            .map(|ip| ip.is_loopback())
            .unwrap_or(false)
        || host
            .parse::<std::net::Ipv6Addr>()
            .map(|ip| ip.is_loopback())
            .unwrap_or(false);
    if let Ok(v4) = host.parse::<std::net::Ipv4Addr>() {
        if v4.is_link_local() || v4.is_unspecified() {
            return Err("数字人推送接口地址不允许指向链路本地或元数据 IP".to_string());
        }
    }
    if let Ok(v6) = host.parse::<std::net::Ipv6Addr>() {
        let mapped_blocked = v6
            .to_ipv4_mapped()
            .map(|v4| v4.is_link_local() || v4.is_unspecified())
            .unwrap_or(false);
        if (v6.segments()[0] & 0xffc0) == 0xfe80 || v6.is_unspecified() || mapped_blocked {
            return Err("数字人推送接口地址不允许指向链路本地或未指定 IPv6 地址".to_string());
        }
    }
    if !is_https && !is_loopback {
        return Err(
            "远程数字人推送接口必须使用 https://（仅本机回环地址允许 http://）".to_string(),
        );
    }
    Ok(())
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoachBroadcastStatusDto {
    pub config: BroadcastConfigFile,
    pub local_server_running: bool,
    pub overlay_url: String,
    pub events_url: String,
    pub auth_token: String,
    pub sse_clients: usize,
    pub stats: BroadcastRuntimeStats,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BroadcastTestResponse {
    pub ok: bool,
    pub latency_ms: u64,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct BroadcastStatusEvent {
    sent_segments: u64,
    failed_segments: u64,
    last_text: Option<String>,
    last_error: Option<String>,
    last_latency_ms: Option<u64>,
    ply: u32,
    emotion: BroadcastEmotion,
}

/// Fan-out hub for local `/live/events` SSE subscribers (OBS overlay, VTuber bridges, custom scripts).
#[derive(Default)]
pub struct BroadcastSseHub {
    clients: Mutex<Vec<mpsc::SyncSender<String>>>,
}

impl BroadcastSseHub {
    pub fn subscribe(&self) -> Result<mpsc::Receiver<String>, String> {
        let mut guard = self.clients.lock().map_err(|e| e.to_string())?;
        // Prune disconnected clients first.
        guard.retain(|tx| {
            !matches!(
                tx.try_send(String::new()),
                Err(mpsc::TrySendError::Disconnected(_))
            )
        });
        if guard.len() >= MAX_SSE_CLIENTS {
            return Err("本地直播事件流连接数已达上限".to_string());
        }
        let (tx, rx) = mpsc::sync_channel(32);
        guard.push(tx);
        Ok(rx)
    }

    pub fn prune_disconnected(&self) {
        if let Ok(mut guard) = self.clients.lock() {
            guard.retain(|tx| {
                !matches!(
                    tx.try_send(String::new()),
                    Err(mpsc::TrySendError::Disconnected(_))
                )
            });
        }
    }

    pub fn client_count(&self) -> usize {
        self.prune_disconnected();
        self.clients.lock().map(|g| g.len()).unwrap_or(0)
    }

    pub fn publish_event(&self, event_name: &str, data_json: &str) {
        let frame = format!("event: {event_name}\ndata: {data_json}\n\n");
        if let Ok(mut guard) = self.clients.lock() {
            guard.retain(|tx| match tx.try_send(frame.clone()) {
                Ok(()) => true,
                Err(mpsc::TrySendError::Full(_)) => true, // Drop oldest/slow frame without disconnecting
                Err(mpsc::TrySendError::Disconnected(_)) => false,
            });
        }
    }

    pub fn clear(&self) {
        if let Ok(mut guard) = self.clients.lock() {
            guard.clear();
        }
    }
}

struct DispatchJob {
    app: AppHandle,
    cfg: BroadcastConfigFile,
    epoch: u64,
    payload: BroadcastPayload,
}

struct WorkerHandle {
    tx: mpsc::SyncSender<DispatchJob>,
    join: Option<JoinHandle<()>>,
}

/// Non-blocking, epoch-aware dispatcher that delivers spoken segments to external
/// digital-human endpoints without ever stalling LLM streaming or the UI thread.
pub struct BroadcastDispatcher {
    epoch: Arc<AtomicU64>,
    stats: Arc<Mutex<BroadcastRuntimeStats>>,
    worker: Mutex<Option<WorkerHandle>>,
    pub sse_hub: Arc<BroadcastSseHub>,
}

impl Default for BroadcastDispatcher {
    fn default() -> Self {
        Self {
            epoch: Arc::new(AtomicU64::new(1)),
            stats: Arc::new(Mutex::new(BroadcastRuntimeStats::default())),
            worker: Mutex::new(None),
            sse_hub: Arc::new(BroadcastSseHub::default()),
        }
    }
}

impl BroadcastDispatcher {
    /// Advance the broadcast epoch; any queued segments from previous epochs are skipped immediately.
    pub fn bump_epoch(&self) -> u64 {
        self.epoch.fetch_add(1, Ordering::SeqCst) + 1
    }

    pub fn current_epoch(&self) -> u64 {
        self.epoch.load(Ordering::SeqCst)
    }

    pub fn stats_snapshot(&self) -> BroadcastRuntimeStats {
        self.stats.lock().map(|g| g.clone()).unwrap_or_default()
    }

    pub fn shutdown(&self) {
        self.bump_epoch();
        self.sse_hub.clear();
        if let Ok(mut guard) = self.worker.lock() {
            if let Some(mut handle) = guard.take() {
                drop(handle.tx);
                if let Some(j) = handle.join.take() {
                    let _ = j.join();
                }
            }
        }
    }

    fn ensure_worker(&self) -> Result<mpsc::SyncSender<DispatchJob>, String> {
        let mut guard = self.worker.lock().map_err(|e| e.to_string())?;
        if let Some(ref handle) = *guard {
            return Ok(handle.tx.clone());
        }
        let (tx, rx) = mpsc::sync_channel::<DispatchJob>(MAX_QUEUED_SEGMENTS);
        let epoch_ref = Arc::clone(&self.epoch);
        let stats_ref = Arc::clone(&self.stats);
        let join = thread::Builder::new()
            .name("xq-coach-broadcast".to_string())
            .spawn(move || {
                while let Ok(job) = rx.recv() {
                    // Drop stale queued segments from superseded narrations immediately.
                    if job.epoch < epoch_ref.load(Ordering::SeqCst) {
                        continue;
                    }
                    let outcome = send_external_http(&job.cfg, &job.payload);
                    let (sent_segments, failed_segments, last_error, last_latency_ms) =
                        if let Ok(mut st) = stats_ref.lock() {
                            match outcome {
                                Ok(latency_ms) => {
                                    st.sent_segments += 1;
                                    st.last_sent_at_ms = Some(now_ms());
                                    st.last_text = Some(job.payload.text.clone());
                                    st.last_error = None;
                                    st.last_latency_ms = Some(latency_ms);
                                }
                                Err(err) => {
                                    st.failed_segments += 1;
                                    st.last_error = Some(err);
                                }
                            }
                            (
                                st.sent_segments,
                                st.failed_segments,
                                st.last_error.clone(),
                                st.last_latency_ms,
                            )
                        } else {
                            (0, 0, None, None)
                        };
                    let _ = job.app.emit(
                        COACH_BROADCAST_STATUS_EVENT,
                        BroadcastStatusEvent {
                            sent_segments,
                            failed_segments,
                            last_text: Some(job.payload.text),
                            last_error,
                            last_latency_ms,
                            ply: job.payload.ply,
                            emotion: job.payload.emotion,
                        },
                    );
                }
            })
            .map_err(|e| format!("启动直播推送线程失败：{e}"))?;

        let tx_clone = tx.clone();
        *guard = Some(WorkerHandle {
            tx,
            join: Some(join),
        });
        Ok(tx_clone)
    }

    /// Publish one spoken segment to local SSE/OBS immediately and enqueue external HTTP push if configured.
    pub fn push_segment(
        &self,
        app: &AppHandle,
        cfg: &BroadcastConfigFile,
        epoch: u64,
        payload: BroadcastPayload,
    ) {
        if let Ok(data_json) = serde_json::to_string(&json!({
            "text": payload.text,
            "ply": payload.ply,
            "interrupt": payload.interrupt,
            "emotion": payload.emotion.as_str(),
            "emotionZh": payload.emotion.label_zh(),
            "opening": payload.opening,
            "evalZh": payload.eval_zh,
            "isFinal": payload.is_final,
            "tsMs": now_ms(),
        })) {
            self.sse_hub.publish_event("commentary", &data_json);
        }

        if cfg.target_kind == BroadcastTargetKind::LocalStreamOnly {
            if let Ok(mut st) = self.stats.lock() {
                st.sent_segments += 1;
                st.last_sent_at_ms = Some(now_ms());
                st.last_text = Some(payload.text.clone());
                st.last_error = None;
                st.last_latency_ms = Some(0);
                let _ = app.emit(
                    COACH_BROADCAST_STATUS_EVENT,
                    BroadcastStatusEvent {
                        sent_segments: st.sent_segments,
                        failed_segments: st.failed_segments,
                        last_text: st.last_text.clone(),
                        last_error: None,
                        last_latency_ms: Some(0),
                        ply: payload.ply,
                        emotion: payload.emotion,
                    },
                );
            }
            return;
        }

        if let Ok(tx) = self.ensure_worker() {
            let _ = tx.try_send(DispatchJob {
                app: app.clone(),
                cfg: cfg.clone(),
                epoch,
                payload,
            });
        }
    }

    /// Synchronously test the configured broadcast target and also broadcast to local OBS overlay.
    pub fn send_test(
        &self,
        cfg: &BroadcastConfigFile,
        custom_text: Option<&str>,
    ) -> Result<BroadcastTestResponse, String> {
        let text = custom_text
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("象棋X 直播数字人连接测试成功，欢迎来到象棋直播间！")
            .to_string();
        let payload = BroadcastPayload {
            text: text.clone(),
            ply: 0,
            interrupt: true,
            emotion: BroadcastEmotion::Excited,
            opening: Some("直播联调测试".to_string()),
            eval_zh: Some("均势".to_string()),
            is_final: true,
        };

        if let Ok(data_json) = serde_json::to_string(&json!({
            "text": payload.text,
            "ply": payload.ply,
            "interrupt": payload.interrupt,
            "emotion": payload.emotion.as_str(),
            "emotionZh": payload.emotion.label_zh(),
            "opening": payload.opening,
            "evalZh": payload.eval_zh,
            "isFinal": true,
            "tsMs": now_ms(),
        })) {
            self.sse_hub.publish_event("commentary", &data_json);
        }

        if cfg.target_kind == BroadcastTargetKind::LocalStreamOnly {
            return Ok(BroadcastTestResponse {
                ok: true,
                latency_ms: 0,
                message: format!(
                    "已推送测试字幕至本地 OBS / SSE 事件流（当前在线客户端：{}）",
                    self.sse_hub.client_count()
                ),
            });
        }

        let latency_ms = send_external_http(cfg, &payload)?;
        Ok(BroadcastTestResponse {
            ok: true,
            latency_ms,
            message: format!("数字人接口推送成功（{latency_ms} ms）"),
        })
    }
}

pub fn build_external_payload_body(
    cfg: &BroadcastConfigFile,
    payload: &BroadcastPayload,
) -> Result<String, String> {
    match cfg.target_kind {
        BroadcastTargetKind::LiveTalking => Ok(build_livetalking_body(payload, cfg.session_id)),
        BroadcastTargetKind::GenericWebhook => render_webhook_body(&cfg.webhook_template, payload),
        BroadcastTargetKind::LocalStreamOnly => Ok(String::new()),
    }
}

fn send_external_http(
    cfg: &BroadcastConfigFile,
    payload: &BroadcastPayload,
) -> Result<u64, String> {
    let url = cfg.endpoint_url.trim();
    if url.is_empty() {
        return Err("请先配置数字人推送接口地址".to_string());
    }
    validate_broadcast_endpoint_url(url)?;
    let body = build_external_payload_body(cfg, payload)?;
    let client = broadcast_http_client()?;
    let t0 = Instant::now();
    let mut req = client
        .post(url)
        .header(
            reqwest::header::CONTENT_TYPE,
            "application/json; charset=utf-8",
        )
        .body(body);
    let auth = cfg.auth_header.trim();
    if !auth.is_empty() {
        req = req.header(reqwest::header::AUTHORIZATION, auth);
    }
    let resp = req.send().map_err(|e| {
        if e.is_timeout() {
            "推送数字人接口超时，请检查数字人服务是否运行".to_string()
        } else {
            format!("无法连接数字人接口：{}", e.without_url())
        }
    })?;
    let latency_ms = t0.elapsed().as_millis() as u64;
    let status = resp.status();
    if !status.is_success() {
        use std::io::Read as _;
        let mut bytes = Vec::new();
        let _ = resp.take(16 * 1024).read_to_end(&mut bytes);
        let detail = String::from_utf8_lossy(&bytes);
        let brief: String = detail.chars().take(140).collect();
        return Err(format!(
            "数字人接口返回 HTTP {}：{}",
            status.as_u16(),
            brief
        ));
    }
    Ok(latency_ms)
}

/// Serve a long-lived SSE stream on `GET /live/events` until the client disconnects or server stops.
pub fn serve_sse_connection(mut stream: TcpStream, hub: &BroadcastSseHub, stop_flag: &AtomicBool) {
    let rx = match hub.subscribe() {
        Ok(rx) => rx,
        Err(msg) => {
            let body = json!({ "error": msg }).to_string();
            let resp = format!(
                "HTTP/1.1 503 Service Unavailable\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(resp.as_bytes());
            return;
        }
    };

    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));
    let headers = "HTTP/1.1 200 OK\r\n\
Content-Type: text/event-stream; charset=utf-8\r\n\
Cache-Control: no-cache, no-store\r\n\
Connection: keep-alive\r\n\
Access-Control-Allow-Origin: *\r\n\r\n\
event: ready\ndata: {\"ok\":true,\"service\":\"xiangqix-live-coach\"}\n\n";
    if stream.write_all(headers.as_bytes()).is_err() || stream.flush().is_err() {
        return;
    }

    loop {
        if stop_flag.load(Ordering::SeqCst) {
            break;
        }
        match rx.recv_timeout(Duration::from_secs(12)) {
            Ok(frame) => {
                if frame.is_empty() {
                    continue;
                }
                if stream.write_all(frame.as_bytes()).is_err() || stream.flush().is_err() {
                    break;
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if stream.write_all(b": keepalive\n\n").is_err() || stream.flush().is_err() {
                    break;
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    drop(rx);
    hub.prune_disconnected();
}

/// Zero-config transparent OBS Browser Source HTML subtitle overlay (`GET /live/overlay`).
pub const OBS_OVERLAY_HTML: &str = r#"<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>象棋X AI 直播解说字幕</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 100%; height: 100%;
    background: transparent;
    overflow: hidden;
    font-family: "PingFang SC", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif;
  }
  .wrap {
    position: fixed;
    left: 28px; right: 28px; bottom: 24px;
    display: flex; justify-content: center;
    pointer-events: none;
  }
  .card {
    max-width: 1120px; width: 100%;
    padding: 14px 22px;
    border-radius: 14px;
    background: rgba(16, 18, 24, 0.84);
    border: 1px solid rgba(212, 175, 55, 0.42);
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
    backdrop-filter: blur(8px);
    opacity: 0;
    transform: translateY(10px);
    transition: opacity 0.28s ease, transform 0.28s ease, border-color 0.25s ease;
  }
  .card.visible { opacity: 1; transform: translateY(0); }
  .card[data-emotion="excited"] { border-color: rgba(52, 211, 153, 0.72); }
  .card[data-emotion="surprised"] { border-color: rgba(251, 191, 36, 0.82); }
  .card[data-emotion="tense"] { border-color: rgba(248, 113, 113, 0.82); }
  .meta {
    display: flex; align-items: center; gap: 10px;
    margin-bottom: 6px; font-size: 13px; color: rgba(255, 255, 255, 0.78);
  }
  .badge {
    padding: 2px 8px; border-radius: 999px;
    background: rgba(212, 175, 55, 0.2); color: #f6d575;
    font-weight: 600; letter-spacing: 0.3px;
  }
  .text {
    font-size: 26px; line-height: 1.48; font-weight: 600;
    color: #ffffff;
    text-shadow: 0 2px 6px rgba(0, 0, 0, 0.65);
    word-break: break-word;
  }
</style>
</head>
<body>
  <div class="wrap">
    <div id="card" class="card" data-emotion="calm">
      <div class="meta">
        <span id="ply" class="badge">象棋X AI 解说</span>
        <span id="opening"></span>
        <span id="eval"></span>
      </div>
      <div id="text" class="text"></div>
    </div>
  </div>
<script>
  const wrap = document.querySelector('.wrap');
  const card = document.getElementById('card');
  const plyEl = document.getElementById('ply');
  const openingEl = document.getElementById('opening');
  const evalEl = document.getElementById('eval');
  const textEl = document.getElementById('text');

  // Optional OBS query params: ?pos=top|bottom&size=sm|md|lg&hide=14 (0 disables auto-hide)
  const qs = new URLSearchParams(window.location.search);
  if (qs.get('pos') === 'top') {
    wrap.style.bottom = 'auto';
    wrap.style.top = '24px';
  }
  const sizeParam = qs.get('size');
  if (sizeParam === 'sm') textEl.style.fontSize = '20px';
  else if (sizeParam === 'lg') textEl.style.fontSize = '32px';
  const hideSec = Number(qs.get('hide'));
  const autoHideMs = Number.isFinite(hideSec) && hideSec >= 0 ? hideSec * 1000 : 14000;

  let hideTimer = null;
  let activePly = -1;
  let buffer = '';

  function showSubtitle(ev) {
    const seg = (ev.text || '').trim();
    if (!seg) return;
    if (ev.interrupt || ev.ply !== activePly) {
      activePly = ev.ply;
      buffer = seg;
    } else {
      const joiner = !buffer || /[。！？；，、：]$/.test(buffer) ? '' : ' ';
      buffer = buffer + joiner + seg;
      if (buffer.length > 110) buffer = seg;
    }
    card.dataset.emotion = ev.emotion || 'calm';
    plyEl.textContent = ev.ply > 0 ? ('第 ' + ev.ply + ' 手 · ' + (ev.emotionZh || '解说')) : '象棋X AI 直播解说';
    openingEl.textContent = ev.opening || '';
    evalEl.textContent = ev.evalZh ? ('· ' + ev.evalZh) : '';
    textEl.textContent = buffer;
    card.classList.add('visible');
    if (hideTimer) clearTimeout(hideTimer);
    if (autoHideMs > 0) {
      hideTimer = setTimeout(() => card.classList.remove('visible'), autoHideMs);
    }
  }

  function connect() {
    const _tok = new URLSearchParams(window.location.search).get('token');
    const es = new EventSource(_tok ? '/live/events?token=' + encodeURIComponent(_tok) : '/live/events');
    es.addEventListener('commentary', (e) => {
      try { showSubtitle(JSON.parse(e.data)); } catch (_) {}
    });
    es.addEventListener('clear', () => {
      if (hideTimer) clearTimeout(hideTimer);
      card.classList.remove('visible');
    });
    es.onerror = () => {
      es.close();
      setTimeout(connect, 2000);
    };
  }
  connect();
</script>
</body>
</html>
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn broadcast_config_deserializes_empty_json_with_safe_defaults() {
        let cfg: BroadcastConfigFile = serde_json::from_str("{}").unwrap();
        assert!(!cfg.enabled);
        assert!(cfg.auto_narrate);
        assert_eq!(cfg.target_kind, BroadcastTargetKind::LiveTalking);
        assert_eq!(cfg.safety_mode, BroadcastSafetyMode::Spectator);
        assert_eq!(cfg.endpoint_url, DEFAULT_LIVETALKING_URL);
        assert_eq!(cfg.debounce_ms, 900);
    }

    #[test]
    fn broadcast_config_patch_rejects_invalid_url_and_invalid_webhook_json() {
        let mut cfg = BroadcastConfigFile::default();
        assert!(cfg
            .apply_patch(CoachBroadcastConfigPatch {
                enabled: None,
                auto_narrate: None,
                trigger_mode: None,
                safety_mode: None,
                target_kind: None,
                endpoint_url: Some("ftp://invalid".to_string()),
                session_id: None,
                auth_header: None,
                webhook_template: None,
                debounce_ms: None,
                cooldown_ms: None,
                interrupt_on_new_move: None,
                min_eval_delta_cp: None,
            })
            .is_err());

        assert!(cfg
            .apply_patch(CoachBroadcastConfigPatch {
                enabled: None,
                auto_narrate: None,
                trigger_mode: None,
                safety_mode: None,
                target_kind: None,
                endpoint_url: None,
                session_id: None,
                auth_header: None,
                webhook_template: Some("{not-valid-json".to_string()),
                debounce_ms: None,
                cooldown_ms: None,
                interrupt_on_new_move: None,
                min_eval_delta_cp: None,
            })
            .is_err());
    }

    #[test]
    fn sse_hub_publishes_to_subscribed_clients() {
        let hub = BroadcastSseHub::default();
        let rx = hub.subscribe().unwrap();
        hub.publish_event("commentary", r#"{"text":"炮二平五"}"#);
        let msg = rx.recv_timeout(Duration::from_millis(200)).unwrap();
        assert!(msg.contains("event: commentary"));
        assert!(msg.contains("炮二平五"));
        // `client_count` prunes disconnected clients by probing the channel, which
        // pushes an empty keepalive frame; check it after reading the real event.
        assert_eq!(hub.client_count(), 1);
    }
}
