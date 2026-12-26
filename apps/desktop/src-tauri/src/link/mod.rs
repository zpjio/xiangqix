pub mod access;
pub mod commands;
pub mod engine_worker;

use std::collections::VecDeque;
use std::fs::{self, File, OpenOptions};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use crossbeam_channel::Sender;
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use xq_book::{select_move_for_position, BookCandidate, BookCandidates, BookChain, MoveSourceId};
use xq_link_capture::{
    check_camera_permission, check_screen_permission, open_source, CapturePermissions, FrameSource,
    PermissionState, SourceSpec,
};
use xq_link_core::config::{LinkConfig, LinkMode, TargetProfile};
use xq_link_core::event::{
    ActuatorEvent, BookResult, Command, DecisionSource, Effect, GameRecordDraft, Input, LinkEvent,
    PauseReason, RecognitionDiagnosisDto, SessionState,
};
use xq_link_core::session::Session;
use xq_link_input::{check_input_permission, default_driver, InputError, InputPlan, ScreenPx};
use xq_link_vision::autolabel::{export_sample, AutoLabelMeta};
use xq_link_vision::{
    BoardCornerBackend, BoardGeometry, BoardGridBackend, CellClassifierBackend, DetectorBackend,
    HybridRecognizer, Orientation, RecognitionStage, RecognitionStrategy, RecognizerUsed,
    RgbaFrame, ScreenMap, SkinProfile, TemplateBank, TemplateOrigin,
};
#[cfg(feature = "ai")]
use xq_link_vision::{
    TractBoardCornerLocator, TractBoardGridRecognizer, TractCellClassifier, TractYoloDetector,
};
use xq_rules::{Move, Piece, Position, Square};
use xq_storage::GameUpsert;

use crate::engine_cmd::EngineState;
use crate::games_cmd::{save_linked_game, GamesState};
use crate::model_install::resolve_active_model_specs;

use engine_worker::{spawn_engine_worker, EngineWorkerMsg};

const MAX_DIAG_FRAMES: usize = 50;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkStatusSnapshot {
    pub active: bool,
    pub state: SessionState,
    pub autoplay_active: bool,
    pub session_dir: Option<String>,
    pub registered_hotkey: Option<String>,
}

#[derive(Clone)]
pub struct LastVisionSnapshot {
    pub seq: u64,
    pub frame: Arc<RgbaFrame>,
    pub geometry: Option<BoardGeometry>,
    pub backend: String,
    pub has_templates: bool,
    pub mean_confidence: f32,
    pub pieces_ready: bool,
    pub is_animating: bool,
    /// Latest legal argmax FEN when pieces look classified; used by one-click vision sync.
    pub recognized_fen: Option<String>,
    pub recognized_piece_count: Option<u8>,
    pub orientation: Option<Orientation>,
    pub recognizer: String,
    pub screen_map: ScreenMap,
    pub diagnosis: Option<RecognitionDiagnosisDto>,
    pub capture_health: xq_link_capture::CaptureHealth,
}

pub(crate) fn apply_capture_health_diagnosis(
    diagnosis: &mut RecognitionDiagnosisDto,
    health: xq_link_capture::CaptureHealth,
) {
    if health == xq_link_capture::CaptureHealth::OffSpaceOrSuspended
        && diagnosis.stage != RecognitionStage::Ready
    {
        diagnosis.stage = RecognitionStage::CaptureError;
        diagnosis.capture_suspended = true;
        diagnosis.stage_message = "目标窗口位于其它桌面、已最小化或被完全遮挡，系统已暂停其画面渲染（白屏）；请将外部棋盘与象棋X放在同一桌面，或点击「切到外部窗口」唤醒画面".to_string();
    }
}

#[derive(Default)]
struct LatestFrameSlot {
    inner: Mutex<Option<(xq_link_capture::CapturedFrame, ScreenMap)>>,
    cv: Condvar,
}

impl LatestFrameSlot {
    fn push(&self, frame: xq_link_capture::CapturedFrame, map: ScreenMap) {
        if let Ok(mut g) = self.inner.lock() {
            *g = Some((frame, map));
            self.cv.notify_one();
        }
    }

    fn try_take(&self) -> Option<(xq_link_capture::CapturedFrame, ScreenMap)> {
        self.inner.lock().ok()?.take()
    }

    fn take_wait(
        &self,
        stop: &AtomicBool,
        timeout: Duration,
    ) -> Option<(xq_link_capture::CapturedFrame, ScreenMap)> {
        let mut g = self.inner.lock().ok()?;
        if g.is_none() && !stop.load(Ordering::Relaxed) {
            let (guard, _) = self.cv.wait_timeout(g, timeout).ok()?;
            g = guard;
        }
        g.take()
    }

    fn wake(&self) {
        // Lock `inner` before notifying so `take_wait` cannot miss the wakeup
        // between checking `stop` and entering `cv.wait_timeout`.
        let _guard = self.inner.lock();
        self.cv.notify_all();
    }
}

enum BookWorkerMsg {
    Query { epoch: u64, fen: String, ply: u32 },
    UpdateConfig { config: Box<LinkConfig> },
    Shutdown,
}

enum ActuatorMsg {
    Execute {
        epoch: u64,
        act_gen: u64,
        think_delay_ms: u64,
        plan: InputPlan,
        window_id: Option<u64>,
    },
    Shutdown,
}

#[derive(Clone, Debug)]
pub struct CorrectSquaresOutput {
    pub recognized_fen: Option<String>,
    pub orientation: Orientation,
    pub diagnosis: RecognitionDiagnosisDto,
    pub geometry: Option<BoardGeometry>,
    pub has_templates: bool,
    pub has_detector: bool,
    pub pieces_ready: bool,
    pub confidence_pct: Option<u8>,
}

pub struct ActiveAiModels {
    pub detector: Option<Box<dyn DetectorBackend>>,
    pub cell_classifier: Option<Box<dyn CellClassifierBackend>>,
    pub board_locator: Option<Box<dyn BoardCornerBackend>>,
    pub board_grid: Option<Box<dyn BoardGridBackend>>,
}

impl ActiveAiModels {
    pub fn none() -> Self {
        Self {
            detector: None,
            cell_classifier: None,
            board_locator: None,
            board_grid: None,
        }
    }

    pub fn is_any(&self) -> bool {
        self.detector.is_some()
            || self.cell_classifier.is_some()
            || self.board_locator.is_some()
            || self.board_grid.is_some()
    }

    pub fn apply_to(self, recognizer: &mut HybridRecognizer) {
        recognizer.set_detector(self.detector);
        recognizer.set_cell_classifier(self.cell_classifier);
        recognizer.set_board_locator(self.board_locator);
        recognizer.set_board_grid(self.board_grid);
    }
}

pub enum VisionControlMsg {
    Templates(TemplateBank),
    Orientation(Option<Orientation>),
    Strategy(RecognitionStrategy),
    AiModels(ActiveAiModels),
    /// Last confirmed board FEN (placement prior for residual follow).
    ExpectedBoard(Option<String>),
    /// Clear cached ROI / residual baseline (and optionally piece templates) and
    /// immediately re-classify the latest frame, returning `(fen, orientation, diagnosis)`.
    Reidentify {
        orientation_override: Option<Orientation>,
        reset_templates: bool,
        preferred_stm: Option<xq_rules::Color>,
        reply: Sender<Result<(String, Orientation, RecognitionDiagnosisDto), String>>,
    },
    /// Apply user square corrections incrementally to the live template bank and re-classify.
    CorrectSquares {
        orientation: Orientation,
        geometry_override: Option<BoardGeometry>,
        corrections: Vec<(Square, Option<Piece>)>,
        preferred_stm: Option<xq_rules::Color>,
        reply: Sender<Result<CorrectSquaresOutput, String>>,
    },
    /// Silent self-healing re-identification triggered automatically before nudging user.
    AutoReidentify {
        reset_templates: bool,
    },
}

struct RunningSession {
    stop_flag: Arc<AtomicBool>,
    abort_act_flag: Arc<AtomicBool>,
    emergency_hotkey: Arc<Mutex<Option<xq_link_input::ParsedHotkey>>>,
    input_tx: Sender<Input>,
    vision_tx: Sender<VisionControlMsg>,
    book_tx: Sender<BookWorkerMsg>,
    act_tx: Sender<ActuatorMsg>,
    engine_tx: Sender<EngineWorkerMsg>,
    slot: Arc<LatestFrameSlot>,
    handles: Vec<JoinHandle<()>>,
    registered_hotkey: Option<String>,
    _activity_guard: xq_link_input::ActivityGuard,
}

struct PreviewCameraEntry {
    device_index: u32,
    width: u32,
    height: u32,
    last_used: Instant,
    source: Box<dyn FrameSource>,
}

const PREVIEW_CAMERA_IDLE_TTL: Duration = Duration::from_secs(20);
const MAX_DATASET_SAMPLES_PER_SESSION: u32 = 500;
const MAX_JSONL_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Clone)]
pub struct LinkState {
    runtime: Arc<Mutex<Option<RunningSession>>>,
    last_snapshot: Arc<Mutex<Option<LastVisionSnapshot>>>,
    status: Arc<Mutex<Option<LinkStatusSnapshot>>>,
    active_cache_key: Arc<Mutex<Option<String>>>,
    preview_enabled: Arc<AtomicBool>,
    preview_camera: Arc<Mutex<Option<PreviewCameraEntry>>>,
    preview_reaper_notify: Arc<std::sync::Condvar>,
    preview_reaper_started: Arc<AtomicBool>,
}

impl Default for LinkState {
    fn default() -> Self {
        Self {
            runtime: Arc::new(Mutex::new(None)),
            last_snapshot: Arc::new(Mutex::new(None)),
            status: Arc::new(Mutex::new(None)),
            active_cache_key: Arc::new(Mutex::new(None)),
            preview_enabled: Arc::new(AtomicBool::new(false)),
            preview_camera: Arc::new(Mutex::new(None)),
            preview_reaper_notify: Arc::new(std::sync::Condvar::new()),
            preview_reaper_started: Arc::new(AtomicBool::new(false)),
        }
    }
}

impl LinkState {
    pub fn link_root(app: &AppHandle) -> Result<PathBuf, String> {
        let data = app
            .path()
            .app_data_dir()
            .map_err(|e| format!("无法解析应用数据目录：{e}"))?;
        Ok(data.join("link"))
    }

    pub fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
        Ok(Self::link_root(app)?.join("config.json"))
    }

    pub fn profiles_dir(app: &AppHandle) -> Result<PathBuf, String> {
        Ok(Self::link_root(app)?.join("profiles"))
    }

    pub fn books_dir(app: &AppHandle) -> Result<PathBuf, String> {
        Ok(Self::link_root(app)?.join("books"))
    }

    pub fn sessions_dir(app: &AppHandle) -> Result<PathBuf, String> {
        Ok(Self::link_root(app)?.join("sessions"))
    }

    pub fn datasets_dir(app: &AppHandle) -> Result<PathBuf, String> {
        Ok(Self::link_root(app)?.join("datasets"))
    }

    pub fn template_cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
        Ok(Self::link_root(app)?.join("template_cache"))
    }

    /// Keep the selected camera session warm across preview refreshes so macOS
    /// Continuity Camera (iPhone) does not chime and disconnect after a single frame.
    pub fn grab_preview_camera(
        &self,
        spec: &SourceSpec,
    ) -> Result<(xq_link_capture::SourceInfo, xq_link_capture::CapturedFrame), String> {
        let SourceSpec::Camera(cam) = spec else {
            return Err("非摄像头目标".to_string());
        };
        let norm = xq_link_capture::camera::normalize_camera_spec(cam.clone());
        let mut entry = {
            let mut g = self
                .preview_camera
                .lock()
                .map_err(|_| "摄像头预览状态锁定失败".to_string())?;
            g.take()
        };

        let reusable = entry.as_ref().is_some_and(|e| {
            e.device_index == norm.device_index && e.width == norm.width && e.height == norm.height
        });
        if !reusable {
            drop(entry.take());
        }

        let mut source = match entry {
            Some(e) => e.source,
            None => open_source(spec).map_err(|e| e.to_string())?,
        };
        let source_info = source.describe();
        let cf = source.grab().map_err(|e| e.to_string())?;

        if let Ok(mut g) = self.preview_camera.lock() {
            *g = Some(PreviewCameraEntry {
                device_index: norm.device_index,
                width: norm.width,
                height: norm.height,
                last_used: Instant::now(),
                source,
            });
            self.preview_reaper_notify.notify_one();
        }
        if !self.preview_reaper_started.swap(true, Ordering::AcqRel) {
            let slot = Arc::clone(&self.preview_camera);
            let cv = Arc::clone(&self.preview_reaper_notify);
            let _ = thread::Builder::new()
                .name("xq-preview-cam-reaper".to_string())
                .spawn(move || {
                    let Ok(mut guard) = slot.lock() else {
                        return;
                    };
                    loop {
                        let wait_for = match guard.as_ref() {
                            None => None,
                            Some(e) => {
                                let elapsed = e.last_used.elapsed();
                                if elapsed >= PREVIEW_CAMERA_IDLE_TTL {
                                    let _ = guard.take();
                                    None
                                } else {
                                    Some(PREVIEW_CAMERA_IDLE_TTL - elapsed)
                                }
                            }
                        };
                        guard = match wait_for {
                            None => match cv.wait(guard) {
                                Ok(g) => g,
                                Err(_) => return,
                            },
                            Some(dur) => match cv.wait_timeout(guard, dur) {
                                Ok((g, _)) => g,
                                Err(_) => return,
                            },
                        };
                    }
                });
        }
        Ok((source_info, cf))
    }

    /// Hand off the live preview camera directly to a starting session, or drop any stale one.
    pub fn take_preview_camera(&self, spec: &SourceSpec) -> Option<Box<dyn FrameSource>> {
        let mut g = self.preview_camera.lock().ok()?;
        let entry = g.take()?;
        let SourceSpec::Camera(cam) = spec else {
            return None;
        };
        let norm = xq_link_capture::camera::normalize_camera_spec(cam.clone());
        if entry.device_index == norm.device_index
            && entry.width == norm.width
            && entry.height == norm.height
        {
            Some(entry.source)
        } else {
            None
        }
    }

    pub fn release_preview_camera(&self) {
        if let Ok(mut g) = self.preview_camera.lock() {
            let _ = g.take();
        }
    }

    pub fn save_active_cache_templates(&self, app: &AppHandle, bank: &TemplateBank) {
        if let Ok(g) = self.active_cache_key.lock() {
            if let Some(key) = g.as_deref() {
                save_cached_templates(app, key, bank);
            }
        }
    }

    pub fn get_config(&self, app: &AppHandle) -> Result<LinkConfig, String> {
        let path = Self::config_path(app)?;
        if !path.exists() {
            return Ok(LinkConfig::default());
        }
        let text = fs::read_to_string(&path).map_err(|e| e.to_string())?;
        let mut cfg: LinkConfig = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        let before = cfg.clone();
        cfg.validate();
        // Persist one-shot follow-speed migration so subsequent sessions keep the fast triad.
        if cfg.advanced.debounce_frames != before.advanced.debounce_frames
            || cfg.advanced.mintime_ms != before.advanced.mintime_ms
            || cfg.advanced.animation_wait_ms != before.advanced.animation_wait_ms
        {
            let _ = self.save_config(app, &cfg);
        }
        Ok(cfg)
    }

    pub fn save_config(&self, app: &AppHandle, cfg: &LinkConfig) -> Result<(), String> {
        let mut validated = cfg.clone();
        validated.validate();
        let path = Self::config_path(app)?;
        let json = serde_json::to_string_pretty(&validated).map_err(|e| e.to_string())?;
        crate::download::atomic_write_bytes(&path, json.as_bytes())?;

        if let Ok(g) = self.runtime.lock() {
            if let Some(rt) = g.as_ref() {
                if let Ok(mut hk) = rt.emergency_hotkey.lock() {
                    *hk = xq_link_input::parse_hotkey(&validated.advanced.emergency_hotkey);
                }
                let _ = rt.vision_tx.send(VisionControlMsg::Strategy(
                    validated.derived_recognition_strategy(),
                ));
                rt.slot.wake();
                let shared_with_study =
                    validated.sync_board && validated.sync_study_analysis == Some(true);
                let _ = rt
                    .engine_tx
                    .send(EngineWorkerMsg::SetSharedWithStudy(shared_with_study));
                let _ = rt.book_tx.send(BookWorkerMsg::UpdateConfig {
                    config: Box::new(validated.clone()),
                });
                let _ = rt.input_tx.send(Input::Command(Command::UpdateConfig {
                    config: Box::new(validated),
                }));
            }
        }
        Ok(())
    }

    pub fn notify_vision(&self, msg: VisionControlMsg) {
        if let Ok(g) = self.runtime.lock() {
            if let Some(rt) = g.as_ref() {
                let _ = rt.vision_tx.send(msg);
                rt.slot.wake();
            }
        }
    }

    pub fn request_reidentify(
        &self,
        orientation_override: Option<Orientation>,
        reset_templates: bool,
        preferred_stm: Option<xq_rules::Color>,
    ) -> Result<(String, Orientation, RecognitionDiagnosisDto), String> {
        let (vision_tx, slot) = {
            let g = self.runtime.lock().map_err(|e| e.to_string())?;
            let rt = g.as_ref().ok_or_else(|| "当前未建立连线会话".to_string())?;
            (rt.vision_tx.clone(), Arc::clone(&rt.slot))
        };
        let (reply_tx, reply_rx) = crossbeam_channel::bounded(1);
        vision_tx
            .send(VisionControlMsg::Reidentify {
                orientation_override,
                reset_templates,
                preferred_stm,
                reply: reply_tx,
            })
            .map_err(|_| "视觉识别线程未响应".to_string())?;
        slot.wake();
        reply_rx
            .recv_timeout(Duration::from_secs(5))
            .map_err(|_| "重新识别超时，请确认画面正常后重试".to_string())?
    }

    pub fn request_correct_squares(
        &self,
        orientation: Orientation,
        geometry_override: Option<BoardGeometry>,
        corrections: Vec<(Square, Option<Piece>)>,
        preferred_stm: Option<xq_rules::Color>,
    ) -> Result<CorrectSquaresOutput, String> {
        let (vision_tx, slot) = {
            let g = self.runtime.lock().map_err(|e| e.to_string())?;
            let rt = g.as_ref().ok_or_else(|| "当前未建立连线会话".to_string())?;
            (rt.vision_tx.clone(), Arc::clone(&rt.slot))
        };
        let (reply_tx, reply_rx) = crossbeam_channel::bounded(1);
        vision_tx
            .send(VisionControlMsg::CorrectSquares {
                orientation,
                geometry_override,
                corrections,
                preferred_stm,
                reply: reply_tx,
            })
            .map_err(|_| "视觉识别线程未响应".to_string())?;
        slot.wake();
        reply_rx
            .recv_timeout(Duration::from_secs(5))
            .map_err(|_| "应用棋子纠错超时，请稍后重试".to_string())?
    }

    pub fn reload_active_detector(&self, app: &AppHandle) -> Option<String> {
        let (models, warn) = load_active_ai_models_report(app);
        self.notify_vision(VisionControlMsg::AiModels(models));
        warn
    }

    pub fn permissions_status() -> CapturePermissions {
        let screen = check_screen_permission();
        let access_ok = check_input_permission();
        let input_caps = xq_link_input::default_driver().capabilities();
        let accessibility = if cfg!(target_os = "macos") {
            if access_ok {
                PermissionState::Granted
            } else {
                PermissionState::Denied
            }
        } else {
            PermissionState::NotRequired
        };
        let note = match (screen, accessibility) {
            (PermissionState::Denied, _) => {
                if cfg!(all(target_os = "macos", debug_assertions)) {
                    "需要授予「屏幕录制」。开发启动时系统列表里是「xiangqix-desktop」（不是「象棋X」）；点下方按钮触发申请后勾选，再完全退出象棋X 后重开"
                        .to_string()
                } else {
                    "需要授予「屏幕录制」权限后才可截取外部棋盘窗口".to_string()
                }
            }
            (_, PermissionState::Denied) => {
                "观棋可直接使用；若需开启「自动走棋」，需先授予「辅助功能」权限".to_string()
            }
            _ if !input_caps.foreground => {
                if input_caps.note.trim().is_empty() {
                    "观棋可用；当前环境暂不支持前台自动走棋输入".to_string()
                } else {
                    input_caps.note
                }
            }
            _ => "权限检查正常".to_string(),
        };
        CapturePermissions {
            screen_recording: screen,
            accessibility,
            camera: check_camera_permission(),
            note,
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn start(
        &self,
        app: AppHandle,
        engine_state: Arc<EngineState>,
        games_state: GamesState,
        spec: SourceSpec,
        profile_id: Option<String>,
        initial_orientation: Option<Orientation>,
        initial_our_side: Option<String>,
        channel: Channel<LinkEvent>,
    ) -> Result<LinkStatusSnapshot, String> {
        self.stop_internal(Some(&app));

        let activity_guard = xq_link_input::acquire_background_activity(
            "XiangqiX Link live board sync and autoplay",
        );

        let config = self.get_config(&app)?;
        let source = match self.take_preview_camera(&spec) {
            Some(live_cam) => live_cam,
            None => open_source(&spec).map_err(|e| e.to_string())?,
        };
        let source_info = source.describe();
        let cache_key = resolve_source_cache_key(&spec, &source_info.title);
        if let Ok(mut ck) = self.active_cache_key.lock() {
            *ck = Some(cache_key.clone());
        }
        let source_kind = match spec.source_kind() {
            xq_link_capture::SourceKind::Window => xq_link_core::SourceKind::Window,
            xq_link_capture::SourceKind::Monitor => xq_link_core::SourceKind::Monitor,
            xq_link_capture::SourceKind::Portal => xq_link_core::SourceKind::Portal,
            xq_link_capture::SourceKind::Replay => xq_link_core::SourceKind::Replay,
            xq_link_capture::SourceKind::Camera => xq_link_core::SourceKind::Camera,
        };
        let window_id = match &spec {
            SourceSpec::Window(id) => Some(*id),
            _ => None,
        };

        let profile_templates = profile_id
            .as_deref()
            .and_then(|id| load_profile_templates(&app, id).ok())
            .flatten();

        let (active_models, mut detector_warn) = load_active_ai_models_report(&app);
        let strategy = config.derived_recognition_strategy();
        let wants_ai = !matches!(strategy, RecognitionStrategy::TemplateOnly);
        if strategy == RecognitionStrategy::DetectorOnly
            && !active_models.is_any()
            && detector_warn.is_none()
        {
            detector_warn = Some(
                "当前识别方式为「AI」，但未启用视觉模型，已自动回退为「自动」混合识别".to_string(),
            );
        }
        let mut recognizer =
            HybridRecognizer::new(profile_templates, active_models.detector, strategy);
        recognizer.set_cell_classifier(active_models.cell_classifier);
        recognizer.set_board_locator(active_models.board_locator);
        recognizer.set_board_grid(active_models.board_grid);
        if let Some(pid) = profile_id.as_deref() {
            if let Ok(prof) = load_profile(&app, pid) {
                if let Some(o) = prof.orientation {
                    recognizer.set_initial_orientation(o);
                }
            }
        }
        if let Some(o) = initial_orientation {
            recognizer.set_orientation_override(Some(o));
        }
        let is_camera = matches!(spec, SourceSpec::Camera(_));
        if is_camera {
            recognizer.set_camera_mode(true);
            if let Some(pinned) = load_pinned_geometry(&app, &cache_key) {
                recognizer.set_pinned_geometry(Some(pinned), None);
            }
        }

        let sessions_dir = Self::sessions_dir(&app)?;
        prune_old_sessions(&sessions_dir, 9);
        let ts_slug = now_ms();
        let session_dir = sessions_dir.join(format!("s_{ts_slug}"));
        let frames_dir = session_dir.join("frames");
        fs::create_dir_all(&frames_dir).map_err(|e| e.to_string())?;
        let events_log_path = session_dir.join("events.jsonl");
        let diag_log_path = session_dir.join("diag.jsonl");

        let stop_flag = Arc::new(AtomicBool::new(false));
        let abort_act_flag = Arc::new(AtomicBool::new(false));
        let act_gen = Arc::new(AtomicU64::new(0));
        let target_fps = Arc::new(AtomicU8::new(if is_camera { 3 } else { 4 }));
        let slot = Arc::new(LatestFrameSlot::default());

        let (input_tx, input_rx) = crossbeam_channel::bounded::<Input>(256);
        let (vision_tx, vision_rx) = crossbeam_channel::unbounded::<VisionControlMsg>();
        let builtin_book = engine_state
            .builtin_book
            .lock()
            .ok()
            .and_then(|g| g.clone());
        let prewarm_engine = config.mode == LinkMode::AutoPlay;
        let shared_with_study = config.sync_board && config.sync_study_analysis == Some(true);
        let (engine_tx, engine_handle) = spawn_engine_worker(
            engine_state,
            input_tx.clone(),
            prewarm_engine,
            shared_with_study,
        )?;
        let (book_tx, book_handle) = match spawn_book_worker(
            Self::books_dir(&app)?,
            builtin_book,
            config.clone(),
            input_tx.clone(),
        ) {
            Ok(v) => v,
            Err(e) => {
                let _ = engine_tx.send(EngineWorkerMsg::Shutdown);
                let _ = engine_handle.join();
                return Err(e);
            }
        };
        let shared_emergency_hotkey = Arc::new(Mutex::new(xq_link_input::parse_hotkey(
            &config.advanced.emergency_hotkey,
        )));
        let (act_tx, act_handle) = match spawn_actuator_worker(
            abort_act_flag.clone(),
            act_gen.clone(),
            shared_emergency_hotkey.clone(),
            input_tx.clone(),
        ) {
            Ok(v) => v,
            Err(e) => {
                stop_flag.store(true, Ordering::Relaxed);
                let _ = engine_tx.send(EngineWorkerMsg::Shutdown);
                let _ = book_tx.send(BookWorkerMsg::Shutdown);
                let _ = engine_handle.join();
                let _ = book_handle.join();
                return Err(e);
            }
        };

        let capture_handle = match spawn_capture_thread(
            source,
            stop_flag.clone(),
            target_fps.clone(),
            slot.clone(),
            input_tx.clone(),
        ) {
            Ok(h) => h,
            Err(e) => {
                stop_flag.store(true, Ordering::Relaxed);
                let _ = engine_tx.send(EngineWorkerMsg::Shutdown);
                let _ = book_tx.send(BookWorkerMsg::Shutdown);
                let _ = act_tx.send(ActuatorMsg::Shutdown);
                let _ = engine_handle.join();
                let _ = book_handle.join();
                let _ = act_handle.join();
                return Err(e);
            }
        };
        let vision_handle = match spawn_vision_thread(
            app.clone(),
            cache_key,
            recognizer,
            vision_rx,
            stop_flag.clone(),
            self.preview_enabled.clone(),
            slot.clone(),
            self.last_snapshot.clone(),
            input_tx.clone(),
        ) {
            Ok(h) => h,
            Err(e) => {
                stop_flag.store(true, Ordering::Relaxed);
                let _ = engine_tx.send(EngineWorkerMsg::Shutdown);
                let _ = book_tx.send(BookWorkerMsg::Shutdown);
                let _ = act_tx.send(ActuatorMsg::Shutdown);
                let _ = capture_handle.join();
                let _ = engine_handle.join();
                let _ = book_handle.join();
                let _ = act_handle.join();
                return Err(e);
            }
        };

        let preview_handle = match spawn_preview_thread(
            stop_flag.clone(),
            self.preview_enabled.clone(),
            self.last_snapshot.clone(),
            channel.clone(),
        ) {
            Ok(h) => h,
            Err(e) => {
                stop_flag.store(true, Ordering::Relaxed);
                let _ = engine_tx.send(EngineWorkerMsg::Shutdown);
                let _ = book_tx.send(BookWorkerMsg::Shutdown);
                let _ = act_tx.send(ActuatorMsg::Shutdown);
                let _ = capture_handle.join();
                let _ = vision_handle.join();
                let _ = engine_handle.join();
                let _ = book_handle.join();
                let _ = act_handle.join();
                return Err(e);
            }
        };

        if wants_ai {
            if let Some(msg) = detector_warn {
                let _ = channel.send(LinkEvent::Warning { message: msg });
            }
        }

        let dataset_dir = match Self::datasets_dir(&app) {
            Ok(dir) => {
                prune_old_prefixed_dirs(&dir, "ds_", 5);
                dir.join(format!("ds_{ts_slug}"))
            }
            Err(e) => {
                stop_flag.store(true, Ordering::Relaxed);
                let _ = engine_tx.send(EngineWorkerMsg::Shutdown);
                let _ = book_tx.send(BookWorkerMsg::Shutdown);
                let _ = act_tx.send(ActuatorMsg::Shutdown);
                let _ = capture_handle.join();
                let _ = vision_handle.join();
                let _ = preview_handle.join();
                let _ = engine_handle.join();
                let _ = book_handle.join();
                let _ = act_handle.join();
                return Err(e);
            }
        };
        let actor_handle = match spawn_actor_thread(ActorArgs {
            app: app.clone(),
            games_state,
            config: config.clone(),
            stop_flag: stop_flag.clone(),
            abort_act_flag: abort_act_flag.clone(),
            emergency_hotkey: shared_emergency_hotkey.clone(),
            act_gen: act_gen.clone(),
            target_fps,
            max_fps: if is_camera { 4 } else { 15 },
            input_rx,
            engine_tx: engine_tx.clone(),
            book_tx: book_tx.clone(),
            act_tx: act_tx.clone(),
            vision_tx: vision_tx.clone(),
            channel,
            last_snapshot: self.last_snapshot.clone(),
            status: self.status.clone(),
            events_log_path,
            diag_log_path,
            frames_dir,
            dataset_dir,
        }) {
            Ok(h) => h,
            Err(e) => {
                stop_flag.store(true, Ordering::Relaxed);
                let _ = engine_tx.send(EngineWorkerMsg::Shutdown);
                let _ = book_tx.send(BookWorkerMsg::Shutdown);
                let _ = act_tx.send(ActuatorMsg::Shutdown);
                let _ = capture_handle.join();
                let _ = vision_handle.join();
                let _ = preview_handle.join();
                let _ = engine_handle.join();
                let _ = book_handle.join();
                let _ = act_handle.join();
                return Err(e);
            }
        };

        // Register global emergency stop shortcut cleanly
        let reg_hotkey = register_emergency_hotkey(
            &app,
            &config.advanced.emergency_hotkey,
            input_tx.clone(),
            abort_act_flag.clone(),
        );

        let _ = input_tx.send(Input::Command(Command::Start {
            source_kind,
            window_id,
            screen_map: ScreenMap::default(),
        }));
        if initial_orientation.is_some() || initial_our_side.is_some() {
            let _ = input_tx.send(Input::Command(Command::SetOurSide {
                our_side: initial_our_side,
                orientation: initial_orientation,
            }));
        }
        let _ = source_info;

        let status = LinkStatusSnapshot {
            active: true,
            state: SessionState::Acquiring,
            autoplay_active: false,
            session_dir: Some(session_dir.display().to_string()),
            registered_hotkey: reg_hotkey.clone(),
        };
        if let Ok(mut sg) = self.status.lock() {
            *sg = Some(status.clone());
        }

        let mut rt_guard = self.runtime.lock().map_err(|e| e.to_string())?;
        *rt_guard = Some(RunningSession {
            stop_flag,
            abort_act_flag,
            emergency_hotkey: shared_emergency_hotkey,
            input_tx,
            vision_tx,
            book_tx,
            act_tx,
            engine_tx,
            slot,
            handles: vec![
                capture_handle,
                vision_handle,
                preview_handle,
                actor_handle,
                engine_handle,
                book_handle,
                act_handle,
            ],
            registered_hotkey: reg_hotkey,
            _activity_guard: activity_guard,
        });

        Ok(status)
    }

    pub fn send_command(&self, cmd: Command) -> Result<(), String> {
        let g = self.runtime.lock().map_err(|e| e.to_string())?;
        let rt = g.as_ref().ok_or_else(|| "当前未建立连线会话".to_string())?;
        match &cmd {
            Command::Pause { .. } | Command::Stop => {
                rt.abort_act_flag.store(true, Ordering::Relaxed);
            }
            Command::SetMode { mode } => {
                if *mode != LinkMode::AutoPlay {
                    rt.abort_act_flag.store(true, Ordering::Relaxed);
                }
                let _ = rt.engine_tx.send(if *mode == LinkMode::AutoPlay {
                    EngineWorkerMsg::Prewarm
                } else {
                    EngineWorkerMsg::ReleaseHost
                });
            }
            Command::ConfirmAutoPlaySession { confirmed } => {
                if !*confirmed {
                    rt.abort_act_flag.store(true, Ordering::Relaxed);
                }
                let _ = rt.engine_tx.send(if *confirmed {
                    EngineWorkerMsg::Prewarm
                } else {
                    EngineWorkerMsg::ReleaseHost
                });
            }
            _ => {}
        }
        rt.input_tx
            .send(Input::Command(cmd))
            .map_err(|e| e.to_string())
    }

    pub fn set_preview_enabled(&self, enabled: bool) {
        self.preview_enabled.store(enabled, Ordering::Relaxed);
    }

    pub fn stop(&self, app: &AppHandle) {
        self.stop_internal(Some(app));
    }

    pub fn shutdown(&self) {
        self.stop_internal(None);
    }

    pub fn last_snapshot(&self) -> Option<LastVisionSnapshot> {
        self.last_snapshot.lock().ok().and_then(|g| g.clone())
    }

    pub fn status_snapshot(&self) -> LinkStatusSnapshot {
        let active = self.runtime.lock().ok().is_some_and(|g| g.is_some());
        if let Ok(g) = self.status.lock() {
            if let Some(s) = g.as_ref() {
                let mut cloned = s.clone();
                cloned.active = active;
                return cloned;
            }
        }
        LinkStatusSnapshot {
            active,
            state: SessionState::Idle,
            autoplay_active: false,
            session_dir: None,
            registered_hotkey: None,
        }
    }

    fn stop_internal(&self, app: Option<&AppHandle>) {
        let taken = self.runtime.lock().ok().and_then(|mut g| g.take());
        if let Some(rt) = taken {
            rt.stop_flag.store(true, Ordering::SeqCst);
            rt.abort_act_flag.store(true, Ordering::SeqCst);
            rt.slot.wake();
            let _ = rt.input_tx.send(Input::Command(Command::Stop));
            let _ = rt.book_tx.send(BookWorkerMsg::Shutdown);
            let _ = rt.act_tx.send(ActuatorMsg::Shutdown);
            let _ = rt.engine_tx.send(EngineWorkerMsg::Shutdown);
            if let (Some(app_h), Some(hk)) = (app, rt.registered_hotkey.as_deref()) {
                let _ = app_h.global_shortcut().unregister(hk);
            }
            for h in rt.handles {
                let _ = h.join();
            }
        }
        if let Ok(mut sg) = self.status.lock() {
            *sg = None;
        }
        if let Ok(mut snap) = self.last_snapshot.lock() {
            *snap = None;
        }
        if let Ok(mut ck) = self.active_cache_key.lock() {
            *ck = None;
        }
    }
}

fn register_emergency_hotkey(
    app: &AppHandle,
    raw: &str,
    input_tx: Sender<Input>,
    abort_act: Arc<AtomicBool>,
) -> Option<String> {
    let normalized = raw.replace("CmdOrCtrl", "CommandOrControl");
    let res =
        app.global_shortcut()
            .on_shortcut(normalized.as_str(), move |_app, _shortcut, event| {
                if event.state() == ShortcutState::Pressed {
                    abort_act.store(true, Ordering::SeqCst);
                    let _ = input_tx.send(Input::Command(Command::Pause {
                        reason: PauseReason::EmergencyHotkey,
                    }));
                }
            });
    match res {
        Ok(()) => Some(normalized),
        Err(err) => {
            eprintln!("global shortcut registration failed ({normalized}): {err}");
            None
        }
    }
}

fn spawn_capture_thread(
    mut source: Box<dyn FrameSource>,
    stop_flag: Arc<AtomicBool>,
    target_fps: Arc<AtomicU8>,
    slot: Arc<LatestFrameSlot>,
    input_tx: Sender<Input>,
) -> Result<JoinHandle<()>, String> {
    thread::Builder::new()
        .name("xq-link-capture".to_string())
        .spawn(move || {
            let mut errs = 0u32;
            let mut lost_sent = false;
            while !stop_flag.load(Ordering::Relaxed) {
                let t0 = Instant::now();
                match source.grab() {
                    Ok(cf) => {
                        errs = 0;
                        if lost_sent {
                            lost_sent = false;
                            let _ = input_tx.send(Input::BoardAcquired);
                        }
                        let map = cf.input_map;
                        slot.push(cf, map);
                    }
                    Err(_) => {
                        errs += 1;
                        if errs >= 4 && !lost_sent {
                            lost_sent = true;
                            let _ = input_tx.send(Input::BoardLost);
                        }
                    }
                }
                // Respect low FPS targets (<5 fps in Paused/GameOver) by sleeping in
                // <=200ms chunks while still reacting promptly to stop_flag or FPS bumps.
                while !stop_flag.load(Ordering::Relaxed) {
                    let fps = target_fps.load(Ordering::Relaxed).max(1) as u64;
                    let interval = Duration::from_millis(1000 / fps);
                    let elapsed = t0.elapsed();
                    if elapsed >= interval {
                        break;
                    }
                    let remaining = interval - elapsed;
                    thread::sleep(remaining.min(Duration::from_millis(200)));
                }
            }
        })
        .map_err(|e| format!("无法启动截屏线程：{e}"))
}

#[allow(clippy::too_many_arguments)]
fn record_vision_snapshot(
    last_snapshot: &Arc<Mutex<Option<LastVisionSnapshot>>>,
    snapshot_seq: &mut u64,
    frame: Arc<RgbaFrame>,
    screen_map: ScreenMap,
    geom: Option<BoardGeometry>,
    has_templates: bool,
    has_detector: bool,
    recognizer: &HybridRecognizer,
    obs_res: &Result<xq_link_vision::Observation, xq_link_vision::VisionError>,
    preferred_stm: Option<xq_rules::Color>,
    capture_health: xq_link_capture::CaptureHealth,
) -> (Option<String>, Option<Orientation>, RecognitionDiagnosisDto) {
    let report = recognizer.diagnose_observation(obs_res, preferred_stm);
    let mut diagnosis = RecognitionDiagnosisDto::from(&report);
    apply_capture_health_diagnosis(&mut diagnosis, capture_health);
    let (
        mean_confidence,
        pieces_ready,
        is_animating,
        recognized_fen,
        recognized_piece_count,
        obs_orientation,
        rec_name,
    ) = match obs_res {
        Ok(obs) if !diagnosis.capture_suspended => {
            let fen = report
                .valid_fen
                .clone()
                .or_else(|| recognized_fen_from_obs_with_hint(obs, preferred_stm));
            let ready = (report.stage == RecognitionStage::Ready
                || (obs.mean_confidence >= 0.40 && obs.min_confidence > 0.05))
                && fen.is_some();
            let pcount = fen.as_deref().map(count_pieces_in_fen);
            let name = recognizer_label(obs.source, has_detector);
            (
                obs.mean_confidence,
                ready,
                obs.quality.is_animating,
                fen,
                pcount,
                Some(obs.orientation),
                name,
            )
        }
        Err(_) | Ok(_) => (0.0, false, false, None, None, None, "none".to_string()),
    };

    if let Ok(mut sg) = last_snapshot.lock() {
        *snapshot_seq = snapshot_seq.wrapping_add(1);
        *sg = Some(LastVisionSnapshot {
            seq: *snapshot_seq,
            frame,
            geometry: geom,
            backend: "native".to_string(),
            has_templates,
            mean_confidence,
            pieces_ready,
            is_animating,
            recognized_fen: recognized_fen.clone(),
            recognized_piece_count,
            orientation: obs_orientation,
            recognizer: rec_name,
            screen_map,
            diagnosis: Some(diagnosis.clone()),
            capture_health,
        });
    }

    (recognized_fen, obs_orientation, diagnosis)
}

#[allow(clippy::too_many_arguments)]
fn record_vision_snapshot_fast(
    last_snapshot: &Arc<Mutex<Option<LastVisionSnapshot>>>,
    snapshot_seq: &mut u64,
    frame: Arc<RgbaFrame>,
    screen_map: ScreenMap,
    geom: Option<BoardGeometry>,
    has_templates: bool,
    has_detector: bool,
    obs: &xq_link_vision::Observation,
    capture_health: xq_link_capture::CaptureHealth,
) {
    let rec_name = recognizer_label(obs.source, has_detector);
    let ready = obs.mean_confidence >= 0.40 && obs.min_confidence > 0.05;
    if let Ok(mut sg) = last_snapshot.lock() {
        let (prev_fen, prev_pcount, prev_diag) = sg
            .as_ref()
            .map(|s| {
                (
                    s.recognized_fen.clone(),
                    s.recognized_piece_count,
                    s.diagnosis.clone(),
                )
            })
            .unwrap_or((None, None, None));
        *snapshot_seq = snapshot_seq.wrapping_add(1);
        *sg = Some(LastVisionSnapshot {
            seq: *snapshot_seq,
            frame,
            geometry: geom,
            backend: "native".to_string(),
            has_templates,
            mean_confidence: obs.mean_confidence,
            pieces_ready: ready && prev_fen.is_some(),
            is_animating: obs.quality.is_animating,
            recognized_fen: prev_fen,
            recognized_piece_count: prev_pcount,
            orientation: Some(obs.orientation),
            recognizer: rec_name,
            screen_map,
            diagnosis: prev_diag,
            capture_health,
        });
    }
}

#[allow(clippy::too_many_arguments)]
fn spawn_vision_thread(
    app: AppHandle,
    cache_key: String,
    mut recognizer: HybridRecognizer,
    vision_rx: crossbeam_channel::Receiver<VisionControlMsg>,
    stop_flag: Arc<AtomicBool>,
    preview_enabled: Arc<AtomicBool>,
    slot: Arc<LatestFrameSlot>,
    last_snapshot: Arc<Mutex<Option<LastVisionSnapshot>>>,
    input_tx: Sender<Input>,
) -> Result<JoinHandle<()>, String> {
    thread::Builder::new()
        .name("xq-link-vision".to_string())
        .spawn(move || {
            let mut board_misses = 0u32;
            let mut snapshot_seq = 0u64;
            let mut last_full_diag_at: Option<Instant> = None;
            // Negative cache for skin-template disk probes: avoid scanning `template_cache`
            // on every frame when mid-game / AI-only mode has no matching disk cache.
            let mut last_missed_skin_probe: Option<Option<u64>> = None;
            let driver = default_driver();

            while !stop_flag.load(Ordering::Relaxed) {
                while let Ok(msg) = vision_rx.try_recv() {
                    match msg {
                        VisionControlMsg::Templates(bank) => {
                            last_missed_skin_probe = None;
                            recognizer.set_templates(bank);
                        }
                        VisionControlMsg::Orientation(o) => {
                            recognizer.set_orientation_override(o);
                            let latest = last_snapshot.lock().ok().and_then(|sg| {
                                sg.as_ref().map(|s| (s.frame.clone(), s.screen_map))
                            });
                            if let Some((frame, screen_map)) = latest {
                                let obs_res = recognizer.process_frame(&frame, now_ms());
                                if let Some(bank) = recognizer.take_templates_if_dirty() {
                                    save_cached_templates(&app, &cache_key, &bank);
                                }
                                let has_tpl = recognizer.templates().is_some_and(|b| b.is_usable());
                                let has_det = recognizer.has_ai_model();
                                let geom = obs_res
                                    .as_ref()
                                    .map(|o| o.geometry.clone())
                                    .ok()
                                    .or_else(|| recognizer.last_geometry().cloned());
                                record_vision_snapshot(
                                    &last_snapshot,
                                    &mut snapshot_seq,
                                    frame,
                                    screen_map,
                                    geom,
                                    has_tpl,
                                    has_det,
                                    &recognizer,
                                    &obs_res,
                                    None,
                                    xq_link_capture::CaptureHealth::Healthy,
                                );
                                if let Ok(obs) = obs_res {
                                    let cursor = driver.cursor();
                                    let _ = input_tx.send(Input::Observation {
                                        obs: Box::new(obs),
                                        screen_map,
                                        cursor,
                                    });
                                }
                            }
                        }
                        VisionControlMsg::Strategy(s) => recognizer.set_strategy(s),
                        VisionControlMsg::AiModels(models) => {
                            last_missed_skin_probe = None;
                            models.apply_to(&mut recognizer);
                        }
                        VisionControlMsg::ExpectedBoard(fen) => {
                            recognizer.set_expected_board(fen.as_deref());
                        }
                        VisionControlMsg::Reidentify {
                            orientation_override,
                            reset_templates,
                            preferred_stm,
                            reply,
                        } => {
                            // Prefer the freshest captured frame from `slot` over a potentially
                            // stale `last_snapshot` so "继续走棋 / 重新识别" never re-syncs to
                            // a pre-move frame from 0.5s ago.
                            let latest = slot
                                .try_take()
                                .filter(|(cf, _)| {
                                    cf.health
                                        != xq_link_capture::CaptureHealth::OffSpaceOrSuspended
                                })
                                .map(|(cf, map)| (cf.frame, map))
                                .or_else(|| {
                                    last_snapshot.lock().ok().and_then(|sg| {
                                        sg.as_ref()
                                            .filter(|s| {
                                                s.capture_health
                                                    != xq_link_capture::CaptureHealth::OffSpaceOrSuspended
                                            })
                                            .map(|s| (s.frame.clone(), s.screen_map))
                                    })
                                })
                                .or_else(|| {
                                    slot.take_wait(&stop_flag, Duration::from_millis(400))
                                        .map(|(cf, map)| (cf.frame, map))
                                });
                            let res = match latest {
                                Some((frame, screen_map)) => {
                                    if reset_templates {
                                        last_missed_skin_probe = None;
                                        clear_cached_templates(&app, &cache_key);
                                    }
                                    let mut obs_res = recognizer.smart_reidentify_frame(
                                        &frame,
                                        now_ms(),
                                        orientation_override,
                                        reset_templates,
                                    );
                                    if !reset_templates {
                                        if let Ok(ref obs) = obs_res {
                                            if try_load_compatible_skin_cache(
                                                &app,
                                                &cache_key,
                                                &mut recognizer,
                                                obs,
                                            ) {
                                                obs_res = recognizer.smart_reidentify_frame(
                                                    &frame,
                                                    now_ms(),
                                                    orientation_override,
                                                    false,
                                                );
                                            }
                                        }
                                    }
                                    if let Some(bank) = recognizer.take_templates_if_dirty() {
                                        save_cached_templates(&app, &cache_key, &bank);
                                    }
                                    let has_tpl =
                                        recognizer.templates().is_some_and(|b| b.is_usable());
                                    let has_det = recognizer.has_ai_model();
                                    let geom = obs_res
                                        .as_ref()
                                        .map(|o| o.geometry.clone())
                                        .ok()
                                        .or_else(|| recognizer.last_geometry().cloned());
                                    let (fen_opt, _, diagnosis) = record_vision_snapshot(
                                        &last_snapshot,
                                        &mut snapshot_seq,
                                        frame,
                                        screen_map,
                                        geom,
                                        has_tpl,
                                        has_det,
                                        &recognizer,
                                        &obs_res,
                                        preferred_stm,
                                        xq_link_capture::CaptureHealth::Healthy,
                                    );
                                    match obs_res {
                                        Ok(obs) => {
                                            let clear_ready = diagnosis.stage
                                                == RecognitionStage::Ready
                                                && obs.visibility
                                                    == xq_link_vision::BoardVisibility::Clear
                                                && obs.low_conf_cells(0.60) < 4;
                                            if let Some(fen) = fen_opt.filter(|_| clear_ready) {
                                                let orient = obs.orientation;
                                                let cursor = driver.cursor();
                                                let _ = input_tx.send(Input::Observation {
                                                    obs: Box::new(obs),
                                                    screen_map,
                                                    cursor,
                                                });
                                                Ok((fen, orient, diagnosis))
                                            } else {
                                                let msg = if diagnosis.stage_message.is_empty() {
                                                    "当前棋盘存在遮挡或识别置信度偏低，请移开遮挡后重试"
                                                        .to_string()
                                                } else {
                                                    diagnosis.stage_message
                                                };
                                                Err(msg)
                                            }
                                        }
                                        Err(e) => Err(if diagnosis.stage_message.is_empty() {
                                            format!("未检测到棋盘网格：{e}")
                                        } else {
                                            diagnosis.stage_message
                                        }),
                                    }
                                }
                                None => Err("尚未获取到连线画面帧，请稍候再试".to_string()),
                            };
                            let _ = reply.send(res);
                        }
                        VisionControlMsg::CorrectSquares {
                            orientation,
                            geometry_override,
                            corrections,
                            preferred_stm,
                            reply,
                        } => {
                            let latest = last_snapshot
                                .lock()
                                .ok()
                                .and_then(|sg| sg.as_ref().map(|s| (s.frame.clone(), s.screen_map)))
                                .or_else(|| {
                                    slot.take_wait(&stop_flag, Duration::from_millis(400))
                                        .map(|(cf, map)| (cf.frame, map))
                                });
                            let res = match latest {
                                Some((frame, screen_map)) => {
                                    let geom_for_persist = geometry_override.clone();
                                    let obs_res = recognizer.apply_square_corrections(
                                        &frame,
                                        geometry_override,
                                        orientation,
                                        &corrections,
                                        now_ms(),
                                    );
                                    if let Some(ref g) = geom_for_persist {
                                        if recognizer.pinned_geometry().is_some() {
                                            save_pinned_geometry(&app, &cache_key, g);
                                        }
                                    }
                                    if let Some(bank) = recognizer.take_templates_if_dirty() {
                                        save_cached_templates(&app, &cache_key, &bank);
                                    }
                                    let has_tpl =
                                        recognizer.templates().is_some_and(|b| b.is_usable());
                                    let has_det = recognizer.has_ai_model();
                                    let geom = obs_res
                                        .as_ref()
                                        .map(|o| o.geometry.clone())
                                        .ok()
                                        .or_else(|| recognizer.last_geometry().cloned());
                                    let (fen_opt, _, diagnosis) = record_vision_snapshot(
                                        &last_snapshot,
                                        &mut snapshot_seq,
                                        frame,
                                        screen_map,
                                        geom.clone(),
                                        has_tpl,
                                        has_det,
                                        &recognizer,
                                        &obs_res,
                                        preferred_stm,
                                        xq_link_capture::CaptureHealth::Healthy,
                                    );
                                    let conf_pct = obs_res.as_ref().ok().map(|o| {
                                        (o.mean_confidence * 100.0).round().clamp(0.0, 100.0) as u8
                                    });
                                    let pieces_ready = fen_opt.is_some();
                                    let out_orient = obs_res
                                        .as_ref()
                                        .map(|o| o.orientation)
                                        .unwrap_or(orientation);
                                    if let Ok(obs) = obs_res {
                                        let cursor = driver.cursor();
                                        let _ = input_tx.send(Input::Observation {
                                            obs: Box::new(obs),
                                            screen_map,
                                            cursor,
                                        });
                                    }
                                    Ok(CorrectSquaresOutput {
                                        recognized_fen: fen_opt,
                                        orientation: out_orient,
                                        diagnosis,
                                        geometry: geom,
                                        has_templates: has_tpl,
                                        has_detector: has_det,
                                        pieces_ready,
                                        confidence_pct: conf_pct,
                                    })
                                }
                                None => Err("尚未获取到连线画面帧，请稍候再试".to_string()),
                            };
                            let _ = reply.send(res);
                        }
                        VisionControlMsg::AutoReidentify { reset_templates } => {
                            let latest = last_snapshot.lock().ok().and_then(|sg| {
                                sg.as_ref()
                                    .map(|s| (s.frame.clone(), s.screen_map, s.capture_health))
                            });
                            if let Some((frame, screen_map, capture_health)) = latest {
                                if capture_health
                                    == xq_link_capture::CaptureHealth::OffSpaceOrSuspended
                                {
                                    continue;
                                }
                                let orient_ov = recognizer.orientation_override();
                                let mut obs_res = recognizer.smart_reidentify_frame(
                                    &frame,
                                    now_ms(),
                                    orient_ov,
                                    reset_templates,
                                );
                                if !reset_templates {
                                    if let Ok(ref obs) = obs_res {
                                        if try_load_compatible_skin_cache(
                                            &app,
                                            &cache_key,
                                            &mut recognizer,
                                            obs,
                                        ) {
                                            obs_res = recognizer.smart_reidentify_frame(
                                                &frame,
                                                now_ms(),
                                                orient_ov,
                                                false,
                                            );
                                        }
                                    }
                                }
                                if let Some(bank) = recognizer.take_templates_if_dirty() {
                                    save_cached_templates(&app, &cache_key, &bank);
                                }
                                let has_tpl = recognizer.templates().is_some_and(|b| b.is_usable());
                                let has_det = recognizer.has_ai_model();
                                let geom = obs_res
                                    .as_ref()
                                    .map(|o| o.geometry.clone())
                                    .ok()
                                    .or_else(|| recognizer.last_geometry().cloned());
                                record_vision_snapshot(
                                    &last_snapshot,
                                    &mut snapshot_seq,
                                    frame,
                                    screen_map,
                                    geom,
                                    has_tpl,
                                    has_det,
                                    &recognizer,
                                    &obs_res,
                                    None,
                                    capture_health,
                                );
                                if let Ok(obs) = obs_res {
                                    board_misses = 0;
                                    let cursor = driver.cursor();
                                    let _ = input_tx.send(Input::Observation {
                                        obs: Box::new(obs),
                                        screen_map,
                                        cursor,
                                    });
                                }
                            }
                        }
                    }
                }

                let Some((cf, map)) = slot.take_wait(&stop_flag, Duration::from_millis(150)) else {
                    continue;
                };
                if stop_flag.load(Ordering::Relaxed) {
                    break;
                }

                if cf.health == xq_link_capture::CaptureHealth::OffSpaceOrSuspended {
                    recognizer.on_capture_suspended();
                    board_misses = board_misses.saturating_add(1);
                    if board_misses == 8 {
                        let _ = input_tx.send(Input::BoardLost);
                    }
                    let has_templates = recognizer.templates().is_some_and(|b| b.is_usable());
                    let has_detector = recognizer.has_ai_model();
                    let suspended_res: Result<
                        xq_link_vision::Observation,
                        xq_link_vision::VisionError,
                    > = Err(xq_link_vision::VisionError::BoardNotFound);
                    record_vision_snapshot(
                        &last_snapshot,
                        &mut snapshot_seq,
                        cf.frame,
                        map,
                        None,
                        has_templates,
                        has_detector,
                        &recognizer,
                        &suspended_res,
                        None,
                        cf.health,
                    );
                    continue;
                }

                let frame = cf.frame;
                let mut obs_res = recognizer.process_frame(&frame, cf.ts_ms);
                if let Ok(ref obs) = obs_res {
                    if last_missed_skin_probe != Some(obs.skin_fingerprint) {
                        if try_load_compatible_skin_cache(&app, &cache_key, &mut recognizer, obs) {
                            last_missed_skin_probe = None;
                            obs_res = recognizer.process_frame(&frame, cf.ts_ms);
                        } else {
                            last_missed_skin_probe = Some(obs.skin_fingerprint);
                        }
                    }
                }
                if let Some(bank) = recognizer.take_templates_if_dirty() {
                    last_missed_skin_probe = None;
                    save_cached_templates(&app, &cache_key, &bank);
                }
                let has_templates = recognizer.templates().is_some_and(|b| b.is_usable());
                let has_detector = recognizer.has_ai_model();
                let geom = obs_res
                    .as_ref()
                    .map(|o| o.geometry.clone())
                    .ok()
                    .or_else(|| recognizer.last_geometry().cloned());

                let need_full_diag = preview_enabled.load(Ordering::Relaxed)
                    || last_full_diag_at
                        .map_or(true, |t| t.elapsed() >= Duration::from_millis(900))
                    || match &obs_res {
                        Err(_) => true,
                        Ok(obs) => obs.mean_confidence < 0.70 || obs.min_confidence <= 0.05,
                    };

                if need_full_diag {
                    last_full_diag_at = Some(Instant::now());
                    record_vision_snapshot(
                        &last_snapshot,
                        &mut snapshot_seq,
                        frame,
                        map,
                        geom,
                        has_templates,
                        has_detector,
                        &recognizer,
                        &obs_res,
                        None,
                        cf.health,
                    );
                } else if let Ok(ref obs) = obs_res {
                    record_vision_snapshot_fast(
                        &last_snapshot,
                        &mut snapshot_seq,
                        frame,
                        map,
                        geom,
                        has_templates,
                        has_detector,
                        obs,
                        cf.health,
                    );
                }

                match obs_res {
                    Ok(obs) => {
                        board_misses = 0;
                        let cursor = driver.cursor();
                        let _ = input_tx.send(Input::Observation {
                            obs: Box::new(obs),
                            screen_map: map,
                            cursor,
                        });
                    }
                    Err(_) => {
                        board_misses += 1;
                        if board_misses == 6 {
                            let _ = input_tx.send(Input::BoardLost);
                        }
                    }
                }
            }
        })
        .map_err(|e| format!("无法启动识别线程：{e}"))
}

fn spawn_preview_thread(
    stop_flag: Arc<AtomicBool>,
    preview_enabled: Arc<AtomicBool>,
    last_snapshot: Arc<Mutex<Option<LastVisionSnapshot>>>,
    channel: Channel<LinkEvent>,
) -> Result<JoinHandle<()>, String> {
    thread::Builder::new()
        .name("xq-link-preview".to_string())
        .spawn(move || {
            let mut last_seq = 0u64;
            let mut last_frame_sig: Option<(u32, u32, u64)> = None;
            let mut last_geom: Option<BoardGeometry> = None;
            while !stop_flag.load(Ordering::Relaxed) {
                if !preview_enabled.load(Ordering::Relaxed) {
                    last_seq = 0;
                    last_frame_sig = None;
                    last_geom = None;
                    thread::sleep(Duration::from_millis(150));
                    continue;
                }
                let pending = last_snapshot.lock().ok().and_then(|sg| {
                    sg.as_ref().and_then(|snap| {
                        if snap.seq != last_seq {
                            Some((snap.seq, snap.frame.clone(), snap.geometry.clone()))
                        } else {
                            None
                        }
                    })
                });
                if let Some((seq, frame, geometry)) = pending {
                    last_seq = seq;
                    let sig = preview_frame_signature(&frame);
                    let frame_unchanged = last_frame_sig == Some(sig);
                    let geom_unchanged = last_geom == geometry;
                    last_frame_sig = Some(sig);
                    if !frame_unchanged || !geom_unchanged {
                        last_geom = geometry.clone();
                        if let Ok(jpeg) = frame.encode_jpeg_bytes(420) {
                            let b64 = base64::engine::general_purpose::STANDARD.encode(jpeg);
                            let _ = channel.send(LinkEvent::Preview {
                                jpeg_base64: b64,
                                width: frame.width,
                                height: frame.height,
                                geometry,
                            });
                        }
                    }
                }
                for _ in 0..10 {
                    if stop_flag.load(Ordering::Relaxed) || !preview_enabled.load(Ordering::Relaxed)
                    {
                        break;
                    }
                    thread::sleep(Duration::from_millis(200));
                }
            }
        })
        .map_err(|e| format!("无法启动预览线程：{e}"))
}

struct ActorArgs {
    app: AppHandle,
    games_state: GamesState,
    config: LinkConfig,
    stop_flag: Arc<AtomicBool>,
    abort_act_flag: Arc<AtomicBool>,
    emergency_hotkey: Arc<Mutex<Option<xq_link_input::ParsedHotkey>>>,
    act_gen: Arc<AtomicU64>,
    target_fps: Arc<AtomicU8>,
    max_fps: u8,
    input_rx: crossbeam_channel::Receiver<Input>,
    engine_tx: Sender<EngineWorkerMsg>,
    book_tx: Sender<BookWorkerMsg>,
    act_tx: Sender<ActuatorMsg>,
    vision_tx: Sender<VisionControlMsg>,
    channel: Channel<LinkEvent>,
    last_snapshot: Arc<Mutex<Option<LastVisionSnapshot>>>,
    status: Arc<Mutex<Option<LinkStatusSnapshot>>>,
    events_log_path: PathBuf,
    diag_log_path: PathBuf,
    frames_dir: PathBuf,
    dataset_dir: PathBuf,
}

fn spawn_actor_thread(args: ActorArgs) -> Result<JoinHandle<()>, String> {
    thread::Builder::new()
        .name("xq-link-actor".to_string())
        .spawn(move || {
            let cursor_driver = default_driver();
            let mut last_cursor_px: Option<xq_link_input::ScreenPx> = None;
            let mut corner_failsafe_armed = false;
            let mut sess = Session::new(args.config, now_ms());
            let mut events_log = JsonlAppender::new(args.events_log_path);
            let mut diag_log = JsonlAppender::new(args.diag_log_path);
            let mut diag_counter = 0u32;
            let diag_save_in_flight = Arc::new(AtomicUsize::new(0));
            let export_in_flight = Arc::new(AtomicUsize::new(0));
            let mut dataset_counter = 0u32;
            let mut last_diag = Instant::now();
            let mut obs_count = 0u8;
            let mut last_conf_pct: Option<u8> = None;
            let mut last_rec_name = "template".to_string();
            let mut last_has_templates = false;
            let mut last_pieces_ready = false;
            let mut last_is_animating = false;
            let mut pending_control: VecDeque<Input> = VecDeque::new();
            let mut latest_obs: Option<Input> = None;
            let mut prev_emitted_state = SessionState::Idle;

            loop {
                // Drain queued messages, coalescing stale Observations so Book/Engine/Actuator
                // replies never starve behind an observation backlog.
                let mut disconnected = false;
                loop {
                    match args.input_rx.try_recv() {
                        Ok(inp @ Input::Observation { .. }) => {
                            latest_obs = Some(inp);
                        }
                        Ok(ctrl) => {
                            pending_control.push_back(ctrl);
                        }
                        Err(crossbeam_channel::TryRecvError::Empty) => break,
                        Err(crossbeam_channel::TryRecvError::Disconnected) => {
                            disconnected = true;
                            break;
                        }
                    }
                }
                if disconnected && pending_control.is_empty() && latest_obs.is_none() {
                    break;
                }

                let input = if let Some(ctrl) = pending_control.pop_front() {
                    ctrl
                } else if let Some(obs) = latest_obs.take() {
                    obs
                } else {
                    match args.input_rx.recv_timeout(Duration::from_millis(250)) {
                        Ok(inp @ Input::Observation { .. }) => {
                            latest_obs = Some(inp);
                            loop {
                                match args.input_rx.try_recv() {
                                    Ok(newer @ Input::Observation { .. }) => {
                                        latest_obs = Some(newer);
                                    }
                                    Ok(ctrl) => {
                                        pending_control.push_back(ctrl);
                                    }
                                    Err(_) => break,
                                }
                            }
                            if let Some(ctrl) = pending_control.pop_front() {
                                ctrl
                            } else {
                                latest_obs.take().expect("just set")
                            }
                        }
                        Ok(ctrl) => ctrl,
                        Err(crossbeam_channel::RecvTimeoutError::Timeout) => {
                            if args.stop_flag.load(Ordering::Relaxed) {
                                break;
                            }
                            Input::Tick
                        }
                        Err(crossbeam_channel::RecvTimeoutError::Disconnected) => break,
                    }
                };

                let now = now_ms();
                if let Input::Observation {
                    ref obs, cursor, ..
                } = input
                {
                    if let Some(c) = cursor {
                        last_cursor_px = Some(c);
                    }
                    obs_count = obs_count.saturating_add(1);
                    let latency_ms = now.saturating_sub(obs.frame_ts_ms).clamp(1, 2000);
                    sess.time_mgr.record_pipeline_latency(latency_ms);
                    // Diagnostics for *this* observation — do not overwrite with a
                    // newer snapshot that vision may already have written.
                    last_conf_pct =
                        Some((obs.mean_confidence * 100.0).round().clamp(0.0, 100.0) as u8);
                    last_pieces_ready = obs.mean_confidence >= 0.40 && obs.min_confidence > 0.05;
                    last_is_animating = obs.quality.is_animating;
                    last_rec_name = match obs.source {
                        RecognizerUsed::Template => "template".to_string(),
                        RecognizerUsed::Detector => "detector".to_string(),
                        RecognizerUsed::Fused => "fused".to_string(),
                    };
                    if let Ok(sg) = args.last_snapshot.lock() {
                        if let Some(snap) = sg.as_ref() {
                            last_has_templates = snap.has_templates;
                            // Only adopt snapshot recognizer label when it describes
                            // the no-AI case (templates without detector).
                            if snap.recognizer == "template_no_ai" {
                                last_rec_name = snap.recognizer.clone();
                            }
                        }
                    }
                }

                let autoplay_running = sess.can_act() && sess.state != SessionState::Paused;
                let mut emergency_triggered = false;
                if autoplay_running {
                    if !matches!(input, Input::Observation { .. }) {
                        if let Some(c) = cursor_driver.cursor() {
                            last_cursor_px = Some(c);
                        }
                    }
                    if let Some(c) = last_cursor_px {
                        let in_corner = xq_link_input::is_cursor_in_failsafe_corner(
                            c,
                            xq_link_input::DEFAULT_FAILSAFE_CORNER_PX,
                        );
                        if !in_corner {
                            corner_failsafe_armed = true;
                        } else if corner_failsafe_armed {
                            emergency_triggered = true;
                        }
                    }
                    if !emergency_triggered
                        && args
                            .emergency_hotkey
                            .lock()
                            .ok()
                            .and_then(|g| g.as_ref().map(xq_link_input::is_hotkey_pressed))
                            .unwrap_or(false)
                    {
                        emergency_triggered = true;
                    }
                } else {
                    corner_failsafe_armed = false;
                }

                let mut effects = sess.handle(input, now);
                if emergency_triggered && sess.state != SessionState::Paused {
                    corner_failsafe_armed = false;
                    args.abort_act_flag.store(true, Ordering::Relaxed);
                    effects.extend(sess.handle(
                        Input::Command(Command::Pause {
                            reason: PauseReason::EmergencyHotkey,
                        }),
                        now,
                    ));
                }
                for eff in effects {
                    match eff {
                        Effect::SetFrameRate(r) => {
                            let capped = r.fps.min(args.max_fps).max(1);
                            args.target_fps.store(capped, Ordering::Relaxed);
                        }
                        Effect::Search(req) => {
                            let _ = args.engine_tx.send(EngineWorkerMsg::Search(req));
                        }
                        Effect::StopSearch => {
                            let _ = args.engine_tx.send(EngineWorkerMsg::Stop);
                        }
                        Effect::RestartEngine => {
                            let _ = args.engine_tx.send(EngineWorkerMsg::Restart);
                        }
                        Effect::QueryBook { epoch, fen, ply } => {
                            let _ = args.book_tx.send(BookWorkerMsg::Query { epoch, fen, ply });
                        }
                        Effect::Act {
                            epoch,
                            uci: _,
                            think_delay_ms,
                            plan,
                            window_id,
                        } => {
                            // Bump generation so any in-flight Execute from a prior Act is discarded,
                            // then clear the abort flag for this new attempt.
                            let my_gen = args.act_gen.fetch_add(1, Ordering::SeqCst) + 1;
                            args.abort_act_flag.store(false, Ordering::Relaxed);
                            let _ = args.act_tx.send(ActuatorMsg::Execute {
                                epoch,
                                act_gen: my_gen,
                                think_delay_ms,
                                plan,
                                window_id,
                            });
                        }
                        Effect::AbortActuator => {
                            args.abort_act_flag.store(true, Ordering::Relaxed);
                            args.act_gen.fetch_add(1, Ordering::SeqCst);
                        }
                        Effect::Emit(ev) => {
                            if let LinkEvent::StateChanged {
                                state,
                                autoplay_active,
                                ..
                            } = ev
                            {
                                if matches!(
                                    state,
                                    SessionState::Idle
                                        | SessionState::Acquiring
                                        | SessionState::Reacquiring
                                        | SessionState::Paused
                                ) {
                                    let _ =
                                        args.vision_tx.send(VisionControlMsg::ExpectedBoard(None));
                                } else if prev_emitted_state == SessionState::Paused
                                    && state == SessionState::Tracking
                                    && sess.tracker.synced
                                {
                                    let _ = args.vision_tx.send(VisionControlMsg::ExpectedBoard(
                                        Some(sess.tracker.confirmed.to_fen()),
                                    ));
                                }
                                prev_emitted_state = state;
                                if let Ok(mut sg) = args.status.lock() {
                                    if let Some(st) = sg.as_mut() {
                                        st.state = state;
                                        st.autoplay_active = autoplay_active;
                                    }
                                }
                            }
                            if !matches!(
                                ev,
                                LinkEvent::Preview { .. }
                                    | LinkEvent::Diagnostics { .. }
                                    | LinkEvent::Analysis { .. }
                            ) {
                                events_log.append(&ev);
                            }
                            if let LinkEvent::PositionConfirmed {
                                ref fen,
                                orientation,
                                ref geometry,
                                ..
                            } = ev
                            {
                                let _ = args
                                    .vision_tx
                                    .send(VisionControlMsg::ExpectedBoard(Some(fen.clone())));
                                if sess.config.advanced.export_dataset_opt_in
                                    && dataset_counter < MAX_DATASET_SAMPLES_PER_SESSION
                                    && (|| {
                                        let mut cur = export_in_flight.load(Ordering::Acquire);
                                        loop {
                                            if cur >= 2 {
                                                return false;
                                            }
                                            match export_in_flight.compare_exchange_weak(
                                                cur,
                                                cur + 1,
                                                Ordering::AcqRel,
                                                Ordering::Acquire,
                                            ) {
                                                Ok(_) => return true,
                                                Err(actual) => cur = actual,
                                            }
                                        }
                                    })()
                                {
                                    let frame_opt = args
                                        .last_snapshot
                                        .lock()
                                        .ok()
                                        .and_then(|g| g.as_ref().map(|s| s.frame.clone()));
                                    if let (Some(frame), Ok(pos)) =
                                        (frame_opt, Position::from_fen(fen))
                                    {
                                        dataset_counter += 1;
                                        let stem = format!("auto_{dataset_counter:05}");
                                        let dataset_dir = args.dataset_dir.clone();
                                        let geom_cloned = geometry.clone();
                                        let in_flight = export_in_flight.clone();
                                        if thread::Builder::new()
                                            .name("xq-link-export-sample".to_string())
                                            .spawn(move || {
                                                struct DecOnDrop(Arc<AtomicUsize>);
                                                impl Drop for DecOnDrop {
                                                    fn drop(&mut self) {
                                                        self.0.fetch_sub(1, Ordering::AcqRel);
                                                    }
                                                }
                                                let _guard = DecOnDrop(in_flight);
                                                let _ = export_sample(
                                                    &dataset_dir,
                                                    &stem,
                                                    &frame,
                                                    &pos,
                                                    &geom_cloned,
                                                    orientation,
                                                    &AutoLabelMeta::default(),
                                                );
                                            })
                                            .is_err()
                                        {
                                            export_in_flight.fetch_sub(1, Ordering::AcqRel);
                                        }
                                    } else {
                                        export_in_flight.fetch_sub(1, Ordering::AcqRel);
                                    }
                                }
                            }
                            let _ = args.channel.send(ev);
                        }
                        Effect::PersistGame(draft) => {
                            let app = args.app.clone();
                            let games_state = args.games_state.clone();
                            let channel = args.channel.clone();
                            tauri::async_runtime::spawn_blocking(move || {
                                if let Err(e) = persist_linked_game(&app, &games_state, draft) {
                                    let _ = channel.send(LinkEvent::Warning {
                                        message: format!("保存连线棋谱失败：{e}"),
                                    });
                                }
                            });
                        }
                        Effect::SaveDiagFrame { reason } => {
                            diag_counter += 1;
                            let seq = diag_counter;
                            if let Some(snap) =
                                args.last_snapshot.lock().ok().and_then(|g| g.clone())
                            {
                                // PNG encoding a Retina frame can take several seconds under CPU load
                                // and must never stall `xq-link-actor` or starve `verify_catchup`.
                                if diag_save_in_flight.fetch_add(1, Ordering::AcqRel) < 2 {
                                    let frames_dir = args.frames_dir.clone();
                                    let frame = snap.frame;
                                    let in_flight = Arc::clone(&diag_save_in_flight);
                                    if thread::Builder::new()
                                        .name("xq-link-diag-save".to_string())
                                        .spawn(move || {
                                            struct DecrementOnDrop(Arc<AtomicUsize>);
                                            impl Drop for DecrementOnDrop {
                                                fn drop(&mut self) {
                                                    self.0.fetch_sub(1, Ordering::AcqRel);
                                                }
                                            }
                                            let _guard = DecrementOnDrop(in_flight);
                                            let _ =
                                                save_ring_frame(&frames_dir, seq, &reason, &frame);
                                        })
                                        .is_err()
                                    {
                                        diag_save_in_flight.fetch_sub(1, Ordering::AcqRel);
                                    }
                                } else {
                                    diag_save_in_flight.fetch_sub(1, Ordering::AcqRel);
                                }
                            }
                        }
                        Effect::AutoReidentify { reset_templates } => {
                            let _ = args
                                .vision_tx
                                .send(VisionControlMsg::AutoReidentify { reset_templates });
                        }
                    }
                }

                if last_diag.elapsed() >= Duration::from_secs(1) {
                    last_diag = Instant::now();
                    sess.tracker
                        .update_verify_timings_from_p95(sess.time_mgr.latency.p95_ms());
                    let mut diag_suspended = false;
                    let mut diag_orient: Option<Orientation> = None;
                    let mut diag_fen: Option<String> = None;
                    let mut diag_pcount: Option<u8> = None;
                    let mut diag_report: Option<RecognitionDiagnosisDto> = None;
                    if let Ok(sg) = args.last_snapshot.lock() {
                        if let Some(snap) = sg.as_ref() {
                            diag_suspended = snap.capture_health
                                == xq_link_capture::CaptureHealth::OffSpaceOrSuspended;
                            if obs_count > 0 || diag_suspended {
                                last_has_templates = snap.has_templates;
                                last_pieces_ready = if diag_suspended {
                                    false
                                } else {
                                    snap.pieces_ready
                                };
                                last_is_animating = snap.is_animating;
                                last_conf_pct =
                                    Some((snap.mean_confidence * 100.0).round().clamp(0.0, 100.0)
                                        as u8);
                                diag_orient = snap.orientation;
                                diag_fen = snap.recognized_fen.clone();
                                diag_pcount = snap.recognized_piece_count;
                                diag_report = snap.diagnosis.clone();
                            }
                        }
                    }
                    if obs_count > 0 || diag_suspended {
                        let diag = LinkEvent::Diagnostics {
                            fps: obs_count,
                            latency_p95_ms: sess.time_mgr.latency.p95_ms(),
                            confidence_pct: last_conf_pct,
                            recognizer: last_rec_name.clone(),
                            has_templates: last_has_templates,
                            pieces_ready: last_pieces_ready,
                            is_animating: last_is_animating,
                            follow_status: if diag_suspended {
                                "off_space".to_string()
                            } else {
                                sess.tracker.last_follow_status.to_string()
                            },
                            orientation: diag_orient.or(Some(sess.tracker.orientation)),
                            recognized_fen: diag_fen,
                            recognized_piece_count: diag_pcount,
                            diagnosis: diag_report,
                        };
                        diag_log.append(&diag);
                        let _ = args.channel.send(diag);
                        obs_count = 0;
                    }
                }

                if args.stop_flag.load(Ordering::Relaxed) && sess.state == SessionState::Idle {
                    break;
                }
            }
        })
        .map_err(|e| format!("无法启动连线会话线程：{e}"))
}

pub(crate) fn query_builtin_xqbook(
    book: &xiangqix_engine::OpeningBook,
    pos: &Position,
    fen: &str,
) -> Option<BookCandidates> {
    let eng_pos = xiangqix_engine::Position::from_fen(fen.trim()).ok()?;
    let raw = book.probe_all(&eng_pos);
    if raw.is_empty() {
        return None;
    }
    let legal = pos.legal_moves();
    let mut entries = Vec::new();
    for entry in raw {
        let uci = entry.mv.to_uci();
        let Some(mv) = Move::from_uci(&uci) else {
            continue;
        };
        if !legal.contains(&mv) {
            continue;
        }
        let score = if entry.win_permille != xiangqix_engine::book::WIN_PERMILLE_UNKNOWN
            && entry.win_permille <= 1000
        {
            // Shrink low-weight win_permille toward 500 with prior weight 5 so
            // single-sample sidelines cannot outrank heavy mainlines.
            let w = (entry.weight as i32).max(1);
            let prior = 5;
            let eff_wp = (w * entry.win_permille as i32 + prior * 500) / (w + prior);
            ((eff_wp - 500) / 5).clamp(-100, 100)
        } else {
            0
        };
        entries.push(BookCandidate {
            uci,
            score,
            wins: 0,
            draws: 0,
            losses: 0,
            count: entry.weight as u32,
            weight: (entry.weight as f64).max(1.0),
        });
    }
    if entries.is_empty() {
        return None;
    }
    Some(BookCandidates {
        source: MoveSourceId::LocalBook,
        entries,
    })
}

fn spawn_book_worker(
    books_dir: PathBuf,
    builtin_book: Option<Arc<xiangqix_engine::OpeningBook>>,
    initial_cfg: LinkConfig,
    input_tx: Sender<Input>,
) -> Result<(Sender<BookWorkerMsg>, JoinHandle<()>), String> {
    let (tx, rx) = crossbeam_channel::unbounded::<BookWorkerMsg>();
    let handle = thread::Builder::new()
        .name("xq-link-book".to_string())
        .spawn(move || {
            let mut cfg = initial_cfg;
            let mut rng_state = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos() as u64)
                .unwrap_or_else(|_| now_ms())
                ^ 0x424F_4F4B;
            let mut chain = build_chain(&books_dir, &cfg);

            while let Ok(msg) = rx.recv() {
                match msg {
                    BookWorkerMsg::Shutdown => break,
                    BookWorkerMsg::UpdateConfig { config } => {
                        cfg = *config;
                        chain = build_chain(&books_dir, &cfg);
                    }
                    BookWorkerMsg::Query { epoch, fen, ply } => {
                        rng_state = rng_state.wrapping_add(1);
                        let res = match Position::from_fen(&fen) {
                            Ok(pos) => {
                                // Priority: user local `.xqbook.sqlite` -> bundled official `.xqbook` -> cloud book -> minimal builtin lines.
                                let cands = chain
                                    .query_local(&pos, ply)
                                    .or_else(|| {
                                        builtin_book.as_deref().and_then(|b| {
                                            (ply <= cfg.advanced.book_max_ply)
                                                .then(|| query_builtin_xqbook(b, &pos, &fen))
                                                .flatten()
                                        })
                                    })
                                    .or_else(|| chain.query_cloud(&pos, ply))
                                    .or_else(|| {
                                        (ply <= cfg.advanced.book_max_ply)
                                            .then(|| xq_book::builtin::query_position(&pos))
                                            .filter(|e| !e.is_empty())
                                            .map(|entries| BookCandidates {
                                                source: MoveSourceId::LocalBook,
                                                entries,
                                            })
                                    });
                                match cands {
                                    Some(cands) => {
                                        let chosen = select_move_for_position(
                                            &pos,
                                            &cands.entries,
                                            cfg.advanced.book_policy,
                                            cfg.advanced.book_score_drop_limit_cp,
                                            rng_state,
                                        );
                                        let src = match cands.source {
                                            MoveSourceId::LocalBook => DecisionSource::LocalBook,
                                            MoveSourceId::CloudBook => DecisionSource::CloudBook,
                                        };
                                        BookResult {
                                            hit_uci: chosen.as_ref().map(|c| c.uci.clone()),
                                            source: Some(src),
                                            score_cp: chosen.as_ref().map(|c| c.score),
                                            note: None,
                                        }
                                    }
                                    None => BookResult {
                                        hit_uci: None,
                                        source: None,
                                        score_cp: None,
                                        note: None,
                                    },
                                }
                            }
                            Err(e) => BookResult {
                                hit_uci: None,
                                source: None,
                                score_cp: None,
                                note: Some(e),
                            },
                        };
                        let _ = input_tx.send(Input::Book { epoch, res });
                    }
                }
            }
        })
        .map_err(|e| format!("无法启动开局库线程：{e}"))?;
    Ok((tx, handle))
}

fn build_chain(books_dir: &Path, cfg: &LinkConfig) -> BookChain {
    let mut paths = Vec::new();
    if let Ok(rd) = fs::read_dir(books_dir) {
        for entry in rd.flatten() {
            let p = entry.path();
            if p.is_file()
                && p.file_name()
                    .and_then(|s| s.to_str())
                    .is_some_and(|n| n.ends_with(".xqbook.sqlite"))
            {
                paths.push(p);
            }
        }
    }
    paths.sort();
    BookChain::from_paths(
        &paths,
        cfg.advanced.use_cloud_book,
        cfg.advanced.cloud_book_endpoint.clone(),
        cfg.advanced.cloud_timeout_ms,
        cfg.advanced.book_max_ply,
    )
}

fn spawn_actuator_worker(
    abort_flag: Arc<AtomicBool>,
    act_gen: Arc<AtomicU64>,
    emergency_hotkey: Arc<Mutex<Option<xq_link_input::ParsedHotkey>>>,
    input_tx: Sender<Input>,
) -> Result<(Sender<ActuatorMsg>, JoinHandle<()>), String> {
    let (tx, rx) = crossbeam_channel::unbounded::<ActuatorMsg>();
    let handle = thread::Builder::new()
        .name("xq-link-actuator".to_string())
        .spawn(move || {
            let mut driver = default_driver();
            while let Ok(msg) = rx.recv() {
                match msg {
                    ActuatorMsg::Shutdown => break,
                    ActuatorMsg::Execute {
                        epoch,
                        act_gen: my_gen,
                        think_delay_ms,
                        plan,
                        window_id,
                    } => {
                        let stale = || {
                            abort_flag.load(Ordering::Relaxed)
                                || act_gen.load(Ordering::SeqCst) != my_gen
                        };
                        let origin_in_corner = driver.cursor().is_some_and(|c| {
                            xq_link_input::is_cursor_in_failsafe_corner(
                                c,
                                xq_link_input::DEFAULT_FAILSAFE_CORNER_PX,
                            )
                        });
                        let think_deadline = Instant::now() + Duration::from_millis(think_delay_ms);
                        while let Some(rem) = think_deadline.checked_duration_since(Instant::now()) {
                            if stale() {
                                break;
                            }
                            let hotkey_hit = emergency_hotkey
                                .lock()
                                .ok()
                                .and_then(|g| g.as_ref().map(xq_link_input::is_hotkey_pressed))
                                .unwrap_or(false);
                            let corner_hit = !origin_in_corner
                                && driver.cursor().is_some_and(|c| {
                                    xq_link_input::is_cursor_in_failsafe_corner(
                                        c,
                                        xq_link_input::DEFAULT_FAILSAFE_CORNER_PX,
                                    )
                                });
                            if hotkey_hit || corner_hit {
                                abort_flag.store(true, Ordering::Relaxed);
                                let _ = input_tx.send(Input::Command(Command::Pause {
                                    reason: PauseReason::EmergencyHotkey,
                                }));
                                break;
                            }
                            thread::sleep(rem.min(Duration::from_millis(25)));
                        }
                        if stale() {
                            let _ = input_tx.send(Input::Actuator {
                                epoch,
                                ev: ActuatorEvent::Aborted,
                            });
                            continue;
                        }
                        let exec_started = Instant::now();
                        let exec_res = driver.execute(&plan, window_id, &abort_flag);
                        let exec_elapsed_ms = exec_started.elapsed().as_millis();
                        let ev = match exec_res {
                            Ok(()) => {
                                if stale() {
                                    ActuatorEvent::Aborted
                                } else {
                                    ActuatorEvent::Completed
                                }
                            }
                            Err(InputError::UserIntervened) => ActuatorEvent::UserIntervened,
                            Err(InputError::PermissionDenied(m)) => {
                                ActuatorEvent::PermissionDenied { message: m }
                            }
                            Err(InputError::TargetNotForeground) => {
                                ActuatorEvent::TargetNotForeground {
                                    detail: driver.last_diagnostic(),
                                }
                            }
                            Err(InputError::Aborted) => ActuatorEvent::Aborted,
                            Err(e) => ActuatorEvent::Failed {
                                message: e.to_string(),
                            },
                        };
                        if exec_elapsed_ms >= 2_500
                            || !matches!(ev, ActuatorEvent::Completed | ActuatorEvent::Aborted)
                        {
                            eprintln!(
                                "[xq-link-actuator] epoch={epoch} elapsed_ms={exec_elapsed_ms} ev={ev:?}"
                            );
                        }
                        let _ = input_tx.send(Input::Actuator { epoch, ev });
                    }
                }
            }
        })
        .map_err(|e| format!("无法启动走棋执行线程：{e}"))?;
    Ok((tx, handle))
}

/// Load all active AI vision models (supports concurrent Vision v2 dual-model bundle):
/// - `board_corner_loc` -> `TractBoardCornerLocator` (`[1, 3, 320, 320]`)
/// - `board_grid_cls`   -> `TractBoardGridRecognizer` (`[90, 3, 64, 64]`)
/// - `piece_cell_cls`   -> `TractCellClassifier` (`[90, 3, 48, 48]`)
/// - `piece_board_det`  -> `TractYoloDetector` (`[1, 3, 416, 416]`)
pub(crate) fn load_active_ai_models_report(app: &AppHandle) -> (ActiveAiModels, Option<String>) {
    #[cfg(feature = "ai")]
    {
        let specs = resolve_active_model_specs(app);
        if specs.is_empty() {
            return (ActiveAiModels::none(), None);
        }
        let mut models = ActiveAiModels::none();
        let mut warnings: Vec<String> = Vec::new();
        for spec in specs {
            match spec.task.as_str() {
                "board_corner_loc" => {
                    match TractBoardCornerLocator::load_onnx(
                        &spec.path,
                        spec.id.clone(),
                        spec.input,
                    ) {
                        Ok(l) => {
                            models.board_locator = Some(Box::new(l) as Box<dyn BoardCornerBackend>)
                        }
                        Err(e) => warnings.push(format!(
                            "AI 定位模型「{}」加载失败，已降级为几何定位：{e}",
                            spec.id
                        )),
                    }
                }
                "board_grid_cls" => {
                    match TractBoardGridRecognizer::load_onnx(
                        &spec.path,
                        spec.id.clone(),
                        spec.input,
                    ) {
                        Ok(g) => models.board_grid = Some(Box::new(g) as Box<dyn BoardGridBackend>),
                        Err(e) => warnings.push(format!(
                            "AI 全盘识别模型「{}」加载失败，已降级为模板识别：{e}",
                            spec.id
                        )),
                    }
                }
                "piece_cell_cls" => {
                    match TractCellClassifier::load_onnx(&spec.path, spec.id.clone(), spec.input) {
                        Ok(cls) => {
                            models.cell_classifier =
                                Some(Box::new(cls) as Box<dyn CellClassifierBackend>)
                        }
                        Err(e) => warnings.push(format!(
                            "AI 分类模型「{}」加载失败，已降级为模板识别：{e}",
                            spec.id
                        )),
                    }
                }
                _ => {
                    match TractYoloDetector::load_onnx(
                        &spec.path,
                        spec.id.clone(),
                        spec.input,
                        0.35,
                    ) {
                        Ok(d) => models.detector = Some(Box::new(d) as Box<dyn DetectorBackend>),
                        Err(e) => warnings.push(format!(
                            "AI 检测模型「{}」加载失败，已降级为模板识别：{e}",
                            spec.id
                        )),
                    }
                }
            }
        }
        let warn = if warnings.is_empty() {
            None
        } else {
            Some(warnings.join("；"))
        };
        (models, warn)
    }
    #[cfg(not(feature = "ai"))]
    {
        let _ = app;
        (ActiveAiModels::none(), None)
    }
}

fn normalize_window_title_for_cache_key(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    for suffix in [
        " - Google Chrome",
        " — Mozilla Firefox",
        " - Mozilla Firefox",
        " - Microsoft Edge",
        " - Safari",
        " - Arc",
        " - Brave",
        " - Chromium",
        " - Opera",
        " - Vivaldi",
        " - QQ浏览器",
        " - 360安全浏览器",
        " - 360极速浏览器",
    ] {
        if let Some(idx) = s.len().checked_sub(suffix.len()) {
            if idx > 0 && s.is_char_boundary(idx) && s[idx..].eq_ignore_ascii_case(suffix) {
                s.truncate(idx);
                s = s.trim().to_string();
            }
        }
    }
    // Strip volatile room/table digits & whitespace so different rooms share the platform bucket.
    let stripped: String = s
        .chars()
        .filter(|c| !c.is_ascii_digit() && !c.is_whitespace() && *c != '#')
        .collect();
    if stripped.is_empty() {
        return String::new();
    }
    let mut fnv: u64 = 0xcbf2_9ce4_8422_2325;
    for b in stripped.as_bytes() {
        fnv ^= u64::from(*b);
        fnv = fnv.wrapping_mul(0x100_0000_01b3);
    }
    let ascii_hint: String = stripped
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .take(20)
        .collect();
    if ascii_hint.is_empty() {
        format!("t_{:010x}", fnv & 0x00ff_ffff_ffff)
    } else {
        format!("{ascii_hint}_{:08x}", (fnv & 0xffff_ffff) as u32)
    }
}

fn is_shared_host_app(host: &str) -> bool {
    let lower = host
        .trim()
        .trim_end_matches(".exe")
        .trim_end_matches(".app")
        .to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "chrome"
            | "google chrome"
            | "google_chrome"
            | "msedge"
            | "edge"
            | "microsoft edge"
            | "safari"
            | "firefox"
            | "arc"
            | "brave"
            | "brave browser"
            | "chromium"
            | "opera"
            | "vivaldi"
            | "electron"
            | "wechat"
            | "weixin"
            | "qq"
            | "nw"
            | "nwjs"
            | "webview2"
            | "msedgewebview2"
    )
}

pub(crate) fn build_source_cache_key(
    exe_name: &str,
    app_name: &str,
    title: &str,
    fallback_title: &str,
) -> String {
    let host = if !exe_name.trim().is_empty() {
        exe_name.trim()
    } else if !app_name.trim().is_empty() {
        app_name.trim()
    } else {
        ""
    };
    let effective_title = if !title.trim().is_empty() {
        title.trim()
    } else {
        fallback_title.trim()
    };
    if host.is_empty() {
        if effective_title.is_empty() {
            return "default".to_string();
        }
        return normalize_window_title_for_cache_key(effective_title);
    }
    let host_slug = sanitize_id(host.trim_end_matches(".exe").trim_end_matches(".app"));
    if is_shared_host_app(host) {
        let title_key = normalize_window_title_for_cache_key(effective_title);
        if !title_key.is_empty() {
            return format!("{host_slug}__{title_key}");
        }
    }
    host_slug
}

pub(crate) fn resolve_source_cache_key(spec: &SourceSpec, fallback_title: &str) -> String {
    match spec {
        SourceSpec::Window(id) => xq_link_capture::default_enumerator()
            .list_windows()
            .ok()
            .and_then(|wins| wins.into_iter().find(|w| w.id == *id))
            .map(|w| build_source_cache_key(&w.exe_name, &w.app_name, &w.title, fallback_title))
            .unwrap_or_else(|| build_source_cache_key("", "", "", fallback_title)),
        SourceSpec::Camera(cam) => format!(
            "camera_{}_{}",
            cam.device_index,
            build_source_cache_key("", "", "", fallback_title)
        ),
        _ => build_source_cache_key("", "", "", fallback_title),
    }
}

pub(crate) fn load_pinned_geometry(app: &AppHandle, cache_key: &str) -> Option<BoardGeometry> {
    let root = LinkState::template_cache_dir(app).ok()?;
    let path = root
        .join(sanitize_id(cache_key))
        .join("pinned_geometry.json");
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

pub(crate) fn save_pinned_geometry(app: &AppHandle, cache_key: &str, geom: &BoardGeometry) {
    if let Ok(root) = LinkState::template_cache_dir(app) {
        let dir = root.join(sanitize_id(cache_key));
        if fs::create_dir_all(&dir).is_ok() {
            if let Ok(raw) = serde_json::to_string(geom) {
                let _ = fs::write(dir.join("pinned_geometry.json"), raw);
            }
        }
    }
}

pub(crate) fn clear_cached_templates(app: &AppHandle, cache_key: &str) {
    if let Ok(root) = LinkState::template_cache_dir(app) {
        let app_dir = root.join(sanitize_id(cache_key));
        if app_dir.exists() {
            let _ = fs::remove_dir_all(app_dir);
        }
    }
}

fn bank_matches_live_skin(
    bank: &TemplateBank,
    live_skin: Option<&SkinProfile>,
    skin_fp: Option<u64>,
) -> bool {
    match (bank.skin_profile.as_ref(), live_skin) {
        (Some(bank_skin), Some(live)) => bank_skin.is_compatible_with(live),
        (Some(bank_skin), None) => skin_fp.is_some_and(|fp| bank_skin.fingerprint == fp),
        (None, _) => false,
    }
}

pub(crate) fn try_load_compatible_skin_cache(
    app: &AppHandle,
    cache_key: &str,
    recognizer: &mut HybridRecognizer,
    obs: &xq_link_vision::Observation,
) -> bool {
    let live_skin = recognizer.last_skin_profile().cloned();
    let cur_ok = recognizer.templates().is_some_and(|b| {
        b.is_complete() && bank_matches_live_skin(b, live_skin.as_ref(), obs.skin_fingerprint)
    });
    if cur_ok {
        return false;
    }
    if let Some(cached) =
        load_cached_templates_for_skin(app, cache_key, obs.skin_fingerprint, live_skin.as_ref())
    {
        if recognizer.templates().is_none() || cached.is_complete() {
            recognizer.set_cached_templates(cached);
            return true;
        }
    }
    // If a loaded bank (e.g. a mismatched manual profile) has an incompatible skin AND
    // fails recognition badly, clear it so zero-shot / startpos auto-learning can take over.
    let skin_incompatible = recognizer.templates().is_some_and(|b| {
        b.skin_profile.is_some()
            && live_skin.is_some()
            && !bank_matches_live_skin(b, live_skin.as_ref(), obs.skin_fingerprint)
    });
    if skin_incompatible
        && !obs.quality.is_animating
        && !obs.quality.is_exposed_bad
        && obs.mean_confidence < 0.55
        && obs.argmax_position(xq_rules::Color::Red).is_none()
        && obs.argmax_position(xq_rules::Color::Black).is_none()
    {
        recognizer.clear_mismatched_templates();
        return true;
    }
    false
}

fn prune_old_skin_caches(app_dir: &Path, keep: usize) {
    let Ok(entries) = fs::read_dir(app_dir) else {
        return;
    };
    let mut dirs: Vec<(SystemTime, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path();
        if !p.is_dir() {
            continue;
        }
        let tpl = p.join("templates.json");
        let mtime = fs::metadata(&tpl)
            .and_then(|m| m.modified())
            .unwrap_or(UNIX_EPOCH);
        dirs.push((mtime, p));
    }
    if dirs.len() <= keep {
        return;
    }
    dirs.sort_by_key(|a| std::cmp::Reverse(a.0));
    for (_, old_dir) in dirs.into_iter().skip(keep) {
        let _ = fs::remove_dir_all(old_dir);
    }
}

/// Short cooldown after a disk cache miss for `(cache_key, skin_fp)` so an unknown
/// midgame skin does not re-scan and deserialize up to 24 sibling banks on every frame.
static SKIN_CACHE_MISS_COOLDOWN: Mutex<Option<(String, Option<u64>, Instant)>> = Mutex::new(None);
const SKIN_CACHE_MISS_TTL: Duration = Duration::from_secs(5);

pub(crate) fn load_cached_templates_for_skin(
    app: &AppHandle,
    cache_key: &str,
    skin_fp: Option<u64>,
    live_skin: Option<&SkinProfile>,
) -> Option<TemplateBank> {
    if skin_fp.is_none() && live_skin.is_none() {
        return None;
    }
    if let Ok(guard) = SKIN_CACHE_MISS_COOLDOWN.lock() {
        if let Some((ref last_key, last_fp, at)) = *guard {
            if last_key == cache_key && last_fp == skin_fp && at.elapsed() < SKIN_CACHE_MISS_TTL {
                return None;
            }
        }
    }
    let app_dir = LinkState::template_cache_dir(app)
        .ok()?
        .join(sanitize_id(cache_key));

    // 1) Exact skin fingerprint subdirectory match first (with compatibility check)
    if let Some(fp) = skin_fp {
        let fp_dir = app_dir.join(format!("{fp:016x}"));
        let tpl_path = fp_dir.join("templates.json");
        if tpl_path.is_file() {
            match TemplateBank::load_dir(&fp_dir) {
                Ok(bank) if bank.is_fresh_cache() => {
                    if bank_matches_live_skin(&bank, live_skin, Some(fp)) {
                        return Some(bank);
                    }
                }
                _ => {
                    let _ = fs::remove_file(&tpl_path);
                }
            }
        }
    }

    // 2) Fallback: scan `<app_key>/*/` ONLY if we have a live SkinProfile and verify Lab compatibility
    if let Some(live) = live_skin {
        if let Ok(entries) = fs::read_dir(&app_dir) {
            let mut candidates: Vec<(SystemTime, PathBuf)> = Vec::new();
            for entry in entries.flatten() {
                let p = entry.path();
                let tpl = p.join("templates.json");
                if p.is_dir() && tpl.is_file() {
                    let mtime = fs::metadata(&tpl)
                        .and_then(|m| m.modified())
                        .unwrap_or(UNIX_EPOCH);
                    candidates.push((mtime, p));
                }
            }
            candidates.sort_by_key(|a| std::cmp::Reverse(a.0));
            for (_, dir) in candidates {
                match TemplateBank::load_dir(&dir) {
                    Ok(bank) if bank.is_fresh_cache() => {
                        if bank_matches_live_skin(&bank, Some(live), skin_fp) {
                            return Some(bank);
                        }
                    }
                    _ => {
                        let _ = fs::remove_file(dir.join("templates.json"));
                    }
                }
            }
        }
    }

    // 3) Legacy flat `<app_key>/templates.json` backwards-compat (only if skin compatible)
    let legacy_tpl = app_dir.join("templates.json");
    if legacy_tpl.is_file() {
        match TemplateBank::load_dir(&app_dir) {
            Ok(bank) if bank.is_fresh_cache() => {
                if bank_matches_live_skin(&bank, live_skin, skin_fp) {
                    return Some(bank);
                }
            }
            _ => {
                let _ = fs::remove_file(&legacy_tpl);
            }
        }
    }

    // 4) Global Skin Pool fallback: reuse a verified complete 15-class StartposVerified bank
    //    from sibling app/window buckets when the live Lab skin matches (e.g. Web vs WeChat
    //    Mini-Program of the same platform, or Monitor/Fullscreen capture).
    if let Some(live) = live_skin {
        if let Ok(cache_root) = LinkState::template_cache_dir(app) {
            let own_bucket = sanitize_id(cache_key);
            let mut global_candidates: Vec<(SystemTime, PathBuf)> = Vec::new();
            if let Ok(app_entries) = fs::read_dir(&cache_root) {
                for app_entry in app_entries.flatten() {
                    let sibling_app = app_entry.path();
                    if !sibling_app.is_dir() {
                        continue;
                    }
                    if sibling_app
                        .file_name()
                        .and_then(|n| n.to_str())
                        .is_some_and(|n| n == own_bucket)
                    {
                        continue;
                    }
                    if let Ok(skin_entries) = fs::read_dir(&sibling_app) {
                        for skin_entry in skin_entries.flatten() {
                            let skin_dir = skin_entry.path();
                            let tpl = skin_dir.join("templates.json");
                            if skin_dir.is_dir() && tpl.is_file() {
                                let mtime = fs::metadata(&tpl)
                                    .and_then(|m| m.modified())
                                    .unwrap_or(UNIX_EPOCH);
                                global_candidates.push((mtime, skin_dir));
                            }
                        }
                    }
                }
            }
            global_candidates.sort_by_key(|a| std::cmp::Reverse(a.0));
            for (_, dir) in global_candidates.into_iter().take(24) {
                if let Ok(bank) = TemplateBank::load_dir(&dir) {
                    if bank.is_fresh_cache()
                        && bank.is_complete()
                        && bank.origin == TemplateOrigin::StartposVerified
                        && bank_matches_live_skin(&bank, Some(live), skin_fp)
                    {
                        return Some(bank);
                    }
                }
            }
        }
    }
    if let Ok(mut guard) = SKIN_CACHE_MISS_COOLDOWN.lock() {
        *guard = Some((cache_key.to_string(), skin_fp, Instant::now()));
    }
    None
}

pub(crate) fn save_cached_templates(app: &AppHandle, cache_key: &str, bank: &TemplateBank) {
    if !bank.is_fresh_cache() {
        return;
    }
    if let Ok(root) = LinkState::template_cache_dir(app) {
        let app_dir = root.join(sanitize_id(cache_key));
        let skin_key = bank
            .skin_profile
            .as_ref()
            .map(|p| format!("{:016x}", p.fingerprint))
            .unwrap_or_else(|| "default".to_string());
        let dir = app_dir.join(skin_key);
        // Never overwrite a verified complete 15-class startpos bank with a weak or partial bank.
        if (!bank.is_complete() || bank.origin == TemplateOrigin::PartialZeroShot)
            && dir.join("templates.json").is_file()
        {
            if let Ok(existing) = TemplateBank::load_dir(&dir) {
                if existing.is_fresh_cache()
                    && existing.origin == TemplateOrigin::StartposVerified
                    && existing.is_complete()
                {
                    return;
                }
            }
        }
        let _ = bank.save_dir(&dir);
        if let Ok(mut guard) = SKIN_CACHE_MISS_COOLDOWN.lock() {
            *guard = None;
        }
        prune_old_skin_caches(&app_dir, 8);
        prune_old_skin_caches(&root, 24);
    }
}

fn prune_old_prefixed_dirs(root: &Path, prefix: &str, keep: usize) {
    let Ok(rd) = fs::read_dir(root) else {
        return;
    };
    let mut dirs: Vec<(String, PathBuf)> = rd
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            name.starts_with(prefix).then(|| (name, e.path()))
        })
        .collect();
    if dirs.len() <= keep {
        return;
    }
    dirs.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, path) in dirs.into_iter().skip(keep) {
        let _ = fs::remove_dir_all(path);
    }
}

pub fn load_profile(app: &AppHandle, id: &str) -> Result<TargetProfile, String> {
    let id = sanitize_id(id);
    let p = LinkState::profiles_dir(app)?.join(id).join("profile.json");
    let text = fs::read_to_string(p).map_err(|e| e.to_string())?;
    serde_json::from_str(&text).map_err(|e| e.to_string())
}

pub fn load_profile_templates(app: &AppHandle, id: &str) -> Result<Option<TemplateBank>, String> {
    let id = sanitize_id(id);
    let dir = LinkState::profiles_dir(app)?.join(id).join("templates");
    if !dir.join("templates.json").is_file() {
        return Ok(None);
    }
    TemplateBank::load_dir(&dir)
        .map(Some)
        .map_err(|e| e.to_string())
}

fn persist_linked_game(
    app: &AppHandle,
    games_state: &GamesState,
    draft: GameRecordDraft,
) -> Result<(), String> {
    let red = if draft.our_side == "red" {
        "连线红方"
    } else {
        "对手红方"
    };
    let black = if draft.our_side == "black" {
        "连线黑方"
    } else {
        "对手黑方"
    };
    let mut headers = std::collections::BTreeMap::new();
    headers.insert("Site".to_string(), "象棋X 自动连线".to_string());
    headers.insert("X-XiangqiX-Category".to_string(), "recent".to_string());
    let upsert = GameUpsert {
        id: None,
        uuid: None,
        source: "history".to_string(),
        origin: "xiangqix_link".to_string(),
        pinned: Some(false),
        red: Some(red.to_string()),
        black: Some(black.to_string()),
        event: Some("象棋X 连线对局".to_string()),
        date: None,
        result: Some(draft.result),
        start_fen: Some(draft.start_fen),
        moves_uci: draft.moves_uci,
        headers: Some(headers),
        review_json: None,
        tree_json: None,
    };
    save_linked_game(app, games_state, upsert).map(|_| ())
}

fn recognizer_label(source: RecognizerUsed, has_detector: bool) -> String {
    match source {
        RecognizerUsed::Template if !has_detector => "template_no_ai".to_string(),
        RecognizerUsed::Template => "template".to_string(),
        RecognizerUsed::Detector => "detector".to_string(),
        RecognizerUsed::Fused => "fused".to_string(),
    }
}

pub(crate) fn count_pieces_in_fen(fen: &str) -> u8 {
    fen.split_whitespace()
        .next()
        .unwrap_or("")
        .chars()
        .filter(|c| c.is_ascii_alphabetic())
        .count()
        .min(32) as u8
}

fn same_board_placement(a: &Position, b: &Position) -> bool {
    use xq_rules::{Square, FILES, RANKS};
    for rank in 0..RANKS {
        for file in 0..FILES {
            let sq = Square::new(file, rank).expect("valid square");
            if a.get(sq) != b.get(sq) {
                return false;
            }
        }
    }
    true
}

pub(crate) fn recognized_fen_from_obs_with_hint(
    obs: &xq_link_vision::Observation,
    preferred_stm: Option<xq_rules::Color>,
) -> Option<String> {
    use xq_rules::Color;
    let base_pos = obs.argmax_position_unchecked(Color::Red);
    let start = Position::start();
    let preferred = if same_board_placement(&base_pos, &start) {
        Color::Red
    } else if start.legal_moves().into_iter().any(|mv| {
        let mut next = start.clone();
        next.apply(mv).is_ok() && same_board_placement(&base_pos, &next)
    }) {
        Color::Black
    } else {
        preferred_stm.unwrap_or(match obs.orientation {
            Orientation::BlackBottom => Color::Black,
            Orientation::RedBottom => Color::Red,
        })
    };
    let other = match preferred {
        Color::Red => Color::Black,
        Color::Black => Color::Red,
    };
    for stm in [preferred, other] {
        if let Some(pos) = obs.argmax_position(stm) {
            if pos.validate_setup().is_ok() {
                return Some(pos.to_fen());
            }
        }
    }
    None
}

#[cfg(test)]
pub(crate) fn recognized_fen_from_obs(obs: &xq_link_vision::Observation) -> Option<String> {
    recognized_fen_from_obs_with_hint(obs, None)
}

fn preview_frame_signature(frame: &RgbaFrame) -> (u32, u32, u64) {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    let len = frame.data.len();
    if len > 0 {
        let step = (len / 256).max(4) & !3;
        let mut idx = 0usize;
        while idx + 3 < len {
            let px = u32::from_le_bytes([
                frame.data[idx],
                frame.data[idx + 1],
                frame.data[idx + 2],
                frame.data[idx + 3],
            ]);
            h ^= u64::from(px);
            h = h.wrapping_mul(0x0000_0100_0000_01b3);
            idx += step;
        }
    }
    (frame.width, frame.height, h)
}

#[derive(serde::Serialize)]
struct JsonlLine<'a> {
    ts_ms: u64,
    #[serde(flatten)]
    ev: &'a LinkEvent,
}

struct JsonlAppender {
    path: PathBuf,
    writer: Option<BufWriter<File>>,
    bytes_written: u64,
}

impl JsonlAppender {
    fn new(path: PathBuf) -> Self {
        let bytes_written = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        Self {
            path,
            writer: None,
            bytes_written,
        }
    }

    fn rotate_if_needed(&mut self) {
        if self.bytes_written < MAX_JSONL_BYTES {
            return;
        }
        if let Some(mut w) = self.writer.take() {
            let _ = w.flush();
        }
        let mut rotated = self.path.as_os_str().to_os_string();
        rotated.push(".1");
        let rotated_path = PathBuf::from(rotated);
        let _ = crate::download::replace_file_atomic(&self.path, &rotated_path);
        self.bytes_written = 0;
    }

    fn append(&mut self, ev: &LinkEvent) {
        let Ok(line) = serde_json::to_string(&JsonlLine {
            ts_ms: now_ms(),
            ev,
        }) else {
            return;
        };
        self.rotate_if_needed();
        if self.writer.is_none() {
            if let Ok(file) = OpenOptions::new()
                .create(true)
                .append(true)
                .open(&self.path)
            {
                self.bytes_written = file.metadata().map(|m| m.len()).unwrap_or(0);
                self.writer = Some(BufWriter::new(file));
            }
        }
        if let Some(writer) = self.writer.as_mut() {
            if writeln!(writer, "{line}").is_ok() {
                self.bytes_written = self.bytes_written.saturating_add(line.len() as u64 + 1);
                if matches!(
                    ev,
                    LinkEvent::StateChanged { .. }
                        | LinkEvent::GameOver { .. }
                        | LinkEvent::Warning { .. }
                        | LinkEvent::ResyncSuggested { .. }
                ) {
                    let _ = writer.flush();
                }
            }
        }
    }
}

impl Drop for JsonlAppender {
    fn drop(&mut self) {
        if let Some(writer) = self.writer.as_mut() {
            let _ = writer.flush();
        }
    }
}

fn save_ring_frame(dir: &Path, seq: u32, reason: &str, frame: &RgbaFrame) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let safe_reason: String = reason
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    let path = dir.join(format!("err_{seq:04}_{safe_reason}.png"));
    frame.save_png(&path).map_err(|e| e.to_string())?;

    let mut entries: Vec<PathBuf> = fs::read_dir(dir)
        .map_err(|e| e.to_string())?
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("png"))
        .collect();
    entries.sort();
    while entries.len() > MAX_DIAG_FRAMES {
        let oldest = entries.remove(0);
        let _ = fs::remove_file(oldest);
    }
    Ok(())
}

pub fn sanitize_id(raw: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c.to_ascii_lowercase()
            } else {
                '_'
            }
        })
        .collect();
    if cleaned.is_empty() {
        format!("profile_{}", now_ms())
    } else {
        cleaned
    }
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn prune_old_sessions(sessions_dir: &Path, keep: usize) {
    let Ok(rd) = fs::read_dir(sessions_dir) else {
        return;
    };
    let mut dirs: Vec<(u128, String, PathBuf)> = rd
        .flatten()
        .filter_map(|entry| {
            let p = entry.path();
            if !p.is_dir() {
                return None;
            }
            let name = p.file_name()?.to_str()?.to_string();
            let rest = name.strip_prefix("s_")?;
            let ts = rest.parse::<u128>().unwrap_or(0);
            Some((ts, name, p))
        })
        .collect();
    if dirs.len() <= keep {
        return;
    }
    dirs.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let drop_count = dirs.len() - keep;
    for (_, _, p) in dirs.into_iter().take(drop_count) {
        let _ = fs::remove_dir_all(p);
    }
}

#[allow(dead_code)]
fn _unused_orient_check(_: Orientation, _: ScreenPx) {}

#[cfg(test)]
mod tests {
    use super::{prune_old_sessions, query_builtin_xqbook, recognized_fen_from_obs};
    use std::collections::BTreeSet;
    use std::fs;
    use std::path::PathBuf;
    use xq_book::{select_move_for_position, SelectionPolicy};
    use xq_link_vision::{
        BoardGeometry, CellClass, CellDist, FrameQuality, Observation, Orientation, RecognizerUsed,
    };
    use xq_rules::{Move, Position, Square, FILES, RANKS};

    fn make_obs(pos: &Position, orientation: Orientation) -> Observation {
        let mut cells = [[CellDist::uniform(); 9]; 10];
        for rank in 0..RANKS {
            for file in 0..FILES {
                let sq = Square::new(file, rank).unwrap();
                let cls = CellClass::from_piece(pos.get(sq));
                let mut scores = [0.0f32; 15];
                scores[cls.index()] = 4.5;
                cells[rank as usize][file as usize] = CellDist::from_scores(&scores, 1.0);
            }
        }
        Observation {
            frame_ts_ms: 1000,
            geometry: BoardGeometry::from_affine(100.0, 80.0, 50.0, 50.0),
            cells,
            orientation,
            quality: FrameQuality::default(),
            source: RecognizerUsed::Template,
            mean_confidence: 0.95,
            min_confidence: 0.90,
            drifted_cells: 0,
            drifted_squares: 0,
            visibility: xq_link_vision::BoardVisibility::Clear,
            skin_fingerprint: None,
        }
    }

    #[test]
    fn recognized_fen_from_obs_prefers_black_stm_on_ply1_and_red_on_startpos() {
        let start = Position::start();
        let start_obs = make_obs(&start, Orientation::BlackBottom);
        let start_fen = recognized_fen_from_obs(&start_obs).expect("startpos fen");
        assert_eq!(start_fen.split_whitespace().nth(1), Some("w"));

        let mut ply1 = start.clone();
        ply1.apply(Move::from_uci("h2e2").unwrap()).unwrap();
        let ply1_obs = make_obs(&ply1, Orientation::BlackBottom);
        let ply1_fen = recognized_fen_from_obs(&ply1_obs).expect("ply1 fen");
        assert_eq!(ply1_fen.split_whitespace().nth(1), Some("b"));
    }

    #[test]
    fn prune_old_sessions_keeps_newest_only() {
        let base = std::env::temp_dir().join(format!(
            "xiangqix_sessions_prune_{}_{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(base.join("other_dir")).unwrap();
        for ts in [100u64, 500, 200, 900, 300] {
            fs::create_dir_all(base.join(format!("s_{ts}"))).unwrap();
        }
        prune_old_sessions(&base, 2);
        assert!(base.join("other_dir").is_dir());
        assert!(!base.join("s_100").exists());
        assert!(!base.join("s_200").exists());
        assert!(!base.join("s_300").exists());
        assert!(base.join("s_500").is_dir());
        assert!(base.join("s_900").is_dir());
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn link_builtin_xqbook_selection_produces_diverse_openings() {
        let book_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources/books/xiangqix_book_v7.xqbook");
        if !book_path.is_file() {
            return;
        }
        let book = xiangqix_engine::OpeningBook::load_from_file(&book_path).expect("load xqbook");
        let start = Position::start();
        let fen = start.to_fen();
        let cands = query_builtin_xqbook(&book, &start, &fen).expect("startpos xqbook candidates");
        assert!(cands.entries.len() >= 10);

        let mut picked = BTreeSet::new();
        for seed in 1u64..=64 {
            let chosen = select_move_for_position(
                &start,
                &cands.entries,
                SelectionPolicy::default(),
                40,
                seed.wrapping_mul(0x9E37_79B9_7F4A_7C15),
            )
            .expect("selected move");
            picked.insert(chosen.uci);
        }
        assert!(
            picked.len() >= 4,
            "expected >= 4 distinct ply-0 moves from xiangqix_book_v7 across 64 seeds, got {picked:?}"
        );
    }

    #[test]
    fn source_cache_key_isolates_shared_browser_and_electron_platforms() {
        let tt_chrome = super::build_source_cache_key(
            "Google Chrome",
            "Google Chrome",
            "天天象棋 - 第128桌 - Google Chrome",
            "",
        );
        let tt_chrome_other_room = super::build_source_cache_key(
            "Google Chrome",
            "Google Chrome",
            "天天象棋 - 第456桌 - Google Chrome",
            "",
        );
        let yike_chrome = super::build_source_cache_key(
            "Google Chrome",
            "Google Chrome",
            "弈客象棋 - 对弈大厅 - Google Chrome",
            "",
        );
        let tt_electron = super::build_source_cache_key("electron.exe", "Electron", "天天象棋", "");
        let jj_electron =
            super::build_source_cache_key("electron.exe", "Electron", "JJ象棋客户端", "");
        let dedicated =
            super::build_source_cache_key("xiangqi_wizard.exe", "象棋巫师", "对局 12", "");
        let dedicated_other_room =
            super::build_source_cache_key("xiangqi_wizard.exe", "象棋巫师", "对局 99", "");

        assert_eq!(tt_chrome, tt_chrome_other_room);
        assert_ne!(tt_chrome, yike_chrome);
        assert_ne!(tt_electron, jj_electron);
        assert_eq!(dedicated, dedicated_other_room);
        assert_eq!(dedicated, "xiangqi_wizard");
    }
}
