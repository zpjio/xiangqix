use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use xq_book::build_from_pgn_text;
use xq_link_capture::{
    camera_unavailable_reason, default_enumerator, list_cameras, open_camera_permission_settings,
    open_screen_permission_settings, open_source, CameraInfo, CapturePermissions, MonitorInfo,
    SourceSpec, WindowInfo,
};
use xq_link_core::config::{
    AutoPlayRiskAck, LinkConfig, LinkMode, TargetProfile, CURRENT_RISK_NOTICE_VERSION,
    RISK_NOTICE_TEXT,
};
use xq_link_core::event::{Command, LinkEvent, PauseReason, RecognitionDiagnosisDto};
use xq_link_input::open_input_permission_settings;
use xq_link_vision::autolabel::{export_sample, AutoLabelMeta};
use xq_link_vision::{
    analyze_board_skin, infer_orientation_from_chroma, recognize_static_image_with_ai,
    BoardGeometry, BoardLocator, HybridRecognizer, Orientation, RecognitionStage, RgbaFrame,
    StaticRecognitionResult, TemplateBank,
};
use xq_rules::{Color, Piece, Position, Square};
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

use crate::cloud_sync::{self, CloudSyncState};
use crate::engine_cmd::EngineState;
use crate::games_cmd::GamesState;
use crate::link::access::{self, LinkAccess};
use crate::link::{
    count_pieces_in_fen, load_active_ai_models_report, load_cached_templates_for_skin,
    load_pinned_geometry, load_profile, load_profile_templates, now_ms, resolve_source_cache_key,
    sanitize_id, save_cached_templates, save_pinned_geometry, try_load_compatible_skin_cache,
    LinkState, LinkStatusSnapshot, VisionControlMsg,
};

const MAX_ZIP_ENTRY_BYTES: u64 = 16 * 1024 * 1024;
/// ~16 MiB decoded payload ceiling for pasted/clipboard board images.
const MAX_RECOGNIZE_BASE64_CHARS: usize = 22 * 1024 * 1024;
const MAX_RECOGNIZE_PIXELS: u64 = 12_000_000;
const MAX_REMEMBERED_PICKED_IMAGES: usize = 8;

static LAST_PICKED_IMAGE_PATHS: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

fn remember_picked_image_path(path: PathBuf) {
    if let Ok(mut guard) = LAST_PICKED_IMAGE_PATHS.lock() {
        guard.retain(|p| p != &path);
        guard.push(path);
        while guard.len() > MAX_REMEMBERED_PICKED_IMAGES {
            guard.remove(0);
        }
    }
}

fn is_allowed_recognize_path(path: &Path) -> bool {
    let Ok(canon) = fs::canonicalize(path) else {
        return false;
    };
    let Ok(guard) = LAST_PICKED_IMAGE_PATHS.lock() else {
        return false;
    };
    guard
        .iter()
        .any(|p| fs::canonicalize(p).ok().as_ref() == Some(&canon))
}

fn ensure_frame_pixel_budget(frame: &RgbaFrame) -> Result<(), String> {
    let pixels = (frame.width as u64).saturating_mul(frame.height as u64);
    if pixels > MAX_RECOGNIZE_PIXELS {
        return Err(format!(
            "图片分辨率过大（{pixels} 像素），上限为 {MAX_RECOGNIZE_PIXELS}"
        ));
    }
    Ok(())
}

fn read_zip_entry_capped<R: Read>(entry: R, name: &str) -> Result<Vec<u8>, String> {
    let mut buf = Vec::new();
    entry
        .take(MAX_ZIP_ENTRY_BYTES + 1)
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;
    if buf.len() as u64 > MAX_ZIP_ENTRY_BYTES {
        return Err(format!("{name} 超出最大限制（16 MiB）"));
    }
    Ok(buf)
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetCandidateWindowDto {
    pub window: WindowInfo,
    pub board_score: Option<f32>,
    pub requires_elevation: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumbnail_base64: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetsListDto {
    pub windows: Vec<TargetCandidateWindowDto>,
    pub monitors: Vec<MonitorInfo>,
    #[serde(default)]
    pub cameras: Vec<CameraInfo>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub camera_unavailable_reason: Option<String>,
    pub permissions: CapturePermissions,
    pub input_ready: bool,
    pub input_note: String,
    pub is_elevated: bool,
    pub can_relaunch_elevated: bool,
    pub recommended_window_id: Option<u64>,
    pub hidden_window_count: usize,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkStartArgs {
    pub spec: SourceSpec,
    pub profile_id: Option<String>,
    #[serde(default)]
    pub auto_play: bool,
    #[serde(default)]
    pub initial_orientation: Option<Orientation>,
    #[serde(default)]
    pub initial_our_side: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetPreviewDto {
    pub jpeg_base64: String,
    pub width: u32,
    pub height: u32,
    pub geometry: Option<BoardGeometry>,
    pub orientation: Orientation,
    pub pieces_ready: bool,
    pub confidence_pct: Option<u8>,
    pub recognized_fen: Option<String>,
    pub recognized_piece_count: Option<u8>,
    pub has_templates: bool,
    pub has_detector: bool,
    pub diagnosis: RecognitionDiagnosisDto,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SquareCorrectionDto {
    pub square: String,
    pub piece: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CorrectPreviewSquaresArgs {
    pub spec: Option<SourceSpec>,
    pub profile_id: Option<String>,
    pub orientation: Orientation,
    pub corrections: Vec<SquareCorrectionDto>,
    pub geometry_override: Option<BoardGeometry>,
    pub preferred_stm: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileSummaryDto {
    pub id: String,
    pub name: String,
    pub app_name: String,
    pub has_templates: bool,
    pub orientation: Option<Orientation>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookSummaryDto {
    pub name: String,
    pub path: String,
    pub entries: u64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecognizeImageArgs {
    pub path: Option<String>,
    pub base64_bytes: Option<String>,
    pub profile_id: Option<String>,
    pub side_to_move: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RiskNoticeDto {
    pub version: u32,
    pub text: String,
    pub accepted: bool,
}

fn is_self_xiangqix_window(title: &str, app_name: &str) -> bool {
    let hay = format!("{title} {app_name}").to_lowercase();
    hay.contains("xiangqix")
        || hay.contains("xiangqi x")
        || title.contains("象棋X")
        || app_name.contains("象棋X")
}

/// Conservative denylist of OS shell, system utility, and developer IDE/terminal apps.
/// Browsers, WeChat/QQ, emulators, and unknown third-party apps are never excluded.
fn is_excluded_non_board_window(_title: &str, app_name: &str, width: f64, height: f64) -> bool {
    if width < 240.0 || height < 240.0 {
        return true;
    }
    let normalized = app_name.trim().to_lowercase();
    let base = normalized.strip_suffix(".exe").unwrap_or(&normalized);
    matches!(
        base,
        // macOS / system utilities
        "finder"
            | "dock"
            | "windowserver"
            | "controlcenter"
            | "control center"
            | "notificationcenter"
            | "notification center"
            | "spotlight"
            | "systemuiserver"
            | "system settings"
            | "system preferences"
            | "activity monitor"
            | "console"
            | "disk utility"
            | "keychain access"
            | "notes"
            | "mail"
            | "calendar"
            | "reminders"
            | "calculator"
            | "music"
            | "podcasts"
            | "photos"
            | "preview"
            | "textedit"
            | "contacts"
            | "facetime"
            | "messages"
            | "home"
            | "weather"
            | "stocks"
            | "voice memos"
            | "books"
            | "app store"
            | "font book"
            | "screenshot"
            | "访达"
            | "系统设置"
            | "系统偏好设置"
            | "活动监视器"
            | "备忘录"
            | "邮件"
            | "日历"
            | "提醒事项"
            | "计算器"
            | "音乐"
            | "照片"
            | "预览"
            | "文本编辑"
            | "信息"
            | "终端"
            // Developer IDEs / terminals / tools
            | "terminal"
            | "iterm"
            | "iterm2"
            | "warp"
            | "ghostty"
            | "alacritty"
            | "kitty"
            | "wezterm"
            | "xcode"
            | "cursor"
            | "code"
            | "visual studio code"
            | "vscodium"
            | "antigravity"
            | "intellij idea"
            | "webstorm"
            | "pycharm"
            | "goland"
            | "clion"
            | "rustrover"
            | "android studio"
            | "datagrip"
            | "sublime text"
            | "zed"
            | "opencode"
            | "docker"
            | "docker desktop"
            | "postman"
            | "tableplus"
            | "fork"
            | "sourcetree"
            | "github desktop"
            // Windows system/dev shells
            | "explorer"
            | "taskmgr"
            | "cmd"
            | "powershell"
            | "pwsh"
            | "windowsterminal"
            | "systemsettings"
            | "shellexperiencehost"
            | "searchhost"
            | "textinputhost"
            | "devenv"
            | "notepad"
            | "notepad++"
            | "calc"
            | "calculatorapp"
            | "mspaint"
            | "snippingtool"
    )
}

const MIN_BOARD_CANDIDATE_SCORE: f32 = 0.35;
const MIN_AI_BOARD_PROBE_SCORE: f32 = 0.65;
const MIN_AI_BOARD_PROBE_SCORE_LOCATOR_ONLY: f32 = 0.80;
const MIN_AI_CORNER_VIS_MEAN: f32 = 0.55;
const MIN_STRICT_BOARD_PIECES: usize = 4;
const MIN_STRICT_PIECE_MEAN_CONF: f32 = 0.68;
const WINDOW_THUMBNAIL_MAX_DIM: u32 = 280;
const LOCATOR_RAW_SCORE_FLOOR: f32 = 22.0;
const LOCATOR_RAW_SCORE_SCALE: f32 = 42.0;
const MAX_NORMALIZED_BOARD_SCORE: f32 = 0.99;

/// Normalize raw `BoardLocator::locate` grid-contrast energy (`>= 22.0`, unbounded)
/// into a `[0.0, 0.99]` confidence score so candidate filtering (`>= 0.35`),
/// keyword prior bonuses (`+0.03`/`+0.08`), recommendation margins (`+0.12`),
/// and frontend percentage badges all share a consistent `0..1` scale.
fn normalize_board_probe_score(raw_score: f32) -> f32 {
    if !raw_score.is_finite() || raw_score <= 0.0 {
        return 0.0;
    }
    if raw_score < LOCATOR_RAW_SCORE_FLOOR {
        return (raw_score / LOCATOR_RAW_SCORE_FLOOR) * MIN_BOARD_CANDIDATE_SCORE;
    }
    let excess = raw_score - LOCATOR_RAW_SCORE_FLOOR;
    let span = MAX_NORMALIZED_BOARD_SCORE - MIN_BOARD_CANDIDATE_SCORE;
    let normalized =
        MIN_BOARD_CANDIDATE_SCORE + span * (1.0 - (-excess / LOCATOR_RAW_SCORE_SCALE).exp());
    normalized.clamp(0.0, MAX_NORMALIZED_BOARD_SCORE)
}

/// Heuristic priority for un-probed or low-score windows so chess apps and emulators
/// surface ahead of unrelated desktop windows instead of arbitrary alphabetical order.
fn chess_window_keyword_rank(title: &str, app_name: &str) -> u8 {
    let hay = format!("{} {}", title.to_lowercase(), app_name.to_lowercase());
    // Avoid boosting AI chat, code hosting, or doc tabs whose title happens to mention "象棋".
    const NON_GAME_DOC_MARKERS: &[&str] = &[
        "gemini",
        "chatgpt",
        "claude",
        "github",
        "gitlab",
        "notion",
        "feishu",
        "飞书",
        "语雀",
        "yuque",
        "docs.google",
        "stackoverflow",
    ];
    if NON_GAME_DOC_MARKERS.iter().any(|m| hay.contains(m)) {
        return 0;
    }
    const CHESS_KEYWORDS: &[&str] = &[
        "象棋",
        "天天",
        "弈天",
        "棋社",
        "棋院",
        "巫师",
        "残局",
        "棋盘",
        "xiangqi",
        "playok",
        "chess",
        "qqgame",
        "jj比赛",
        "同城游",
    ];
    if CHESS_KEYWORDS.iter().any(|k| hay.contains(k)) {
        return 2;
    }
    const CONTAINER_KEYWORDS: &[&str] = &[
        "mumu",
        "雷电",
        "ldplayer",
        "夜神",
        "nox",
        "bluestacks",
        "蓝叠",
        "模拟器",
        "逍遥",
        "腾讯手游",
        "wechat",
        "微信",
    ];
    if CONTAINER_KEYWORDS.iter().any(|k| hay.contains(k)) {
        return 1;
    }
    0
}

/// Modest ranking prior for windows that already passed the visual board threshold.
/// Keeps raw visual `board_score` intact for UI display while breaking ties in favor of
/// chess clients / emulators without letting weak keyword hits override strong visual hits.
fn chess_window_prior_bonus(title: &str, app_name: &str) -> f32 {
    match chess_window_keyword_rank(title, app_name) {
        2 => 0.08,
        1 => 0.03,
        _ => 0.0,
    }
}

fn effective_board_rank_score(raw_score: f32, title: &str, app_name: &str) -> f32 {
    raw_score + chess_window_prior_bonus(title, app_name)
}

/// Prefer a single clear board hit; if several look similar, leave recommendation empty
/// so the UI asks the user to confirm.
fn recommend_board_window(scored: &[(u64, f32)]) -> Option<u64> {
    if scored.is_empty() {
        return None;
    }
    let mut ranked = scored.to_vec();
    ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let (best_id, best_score) = ranked[0];
    if best_score < MIN_BOARD_CANDIDATE_SCORE {
        return None;
    }
    if ranked.len() == 1 {
        return Some(best_id);
    }
    let second = ranked[1].1;
    // Clear winner only — otherwise require explicit user confirmation.
    if best_score >= second + 0.12 {
        Some(best_id)
    } else {
        None
    }
}

#[tauri::command]
pub async fn link_list_targets(
    app: AppHandle,
    detect_boards: Option<bool>,
    include_all: Option<bool>,
) -> Result<TargetsListDto, String> {
    let do_probe = detect_boards.unwrap_or(false);
    let show_all = include_all.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        let enumerator = default_enumerator();
        let windows = enumerator.list_windows().unwrap_or_default();
        let monitors = enumerator.list_monitors().unwrap_or_default();
        let cameras = list_cameras();
        let camera_unavailable_reason = camera_unavailable_reason();
        let permissions = LinkState::permissions_status();
        let caps = xq_link_input::default_driver().capabilities();

        // Load installed AI board locator + grid classifier once for all candidate windows
        // so we strictly verify real chessboards with valid pieces instead of rectangular UIs.
        let (mut ai_board_locator, mut ai_board_grid) = if do_probe {
            let (active_models, _) = load_active_ai_models_report(&app);
            (active_models.board_locator, active_models.board_grid)
        } else {
            (None, None)
        };

        let mut candidates = Vec::with_capacity(windows.len());
        let mut scored_hits: Vec<(u64, f32)> = Vec::new();
        let mut hidden_window_count = 0usize;
        for w in windows {
            if is_self_xiangqix_window(&w.title, &w.app_name) {
                continue;
            }
            if !show_all
                && is_excluded_non_board_window(
                    &w.title,
                    &w.app_name,
                    w.bounds.width,
                    w.bounds.height,
                )
            {
                hidden_window_count = hidden_window_count.saturating_add(1);
                continue;
            }
            let can_capture_screen =
                permissions.screen_recording != xq_link_capture::PermissionState::Denied;
            let (score, thumbnail_base64) = if do_probe {
                probe_window_target(w.id, ai_board_locator.as_mut(), ai_board_grid.as_mut())
            } else {
                (None, None)
            };
            // Drop background/suspended/ghost windows that cannot produce a live frame
            // when screen recording is available, so closed apps do not show blank cards.
            if do_probe
                && !show_all
                && can_capture_screen
                && score.is_none()
                && thumbnail_base64.is_none()
            {
                hidden_window_count = hidden_window_count.saturating_add(1);
                continue;
            }
            if let Some(s) = score {
                scored_hits.push((w.id, effective_board_rank_score(s, &w.title, &w.app_name)));
            }
            let requires_elevation = xq_link_input::target_window_requires_elevation(w.id);
            candidates.push(TargetCandidateWindowDto {
                window: w,
                board_score: score,
                requires_elevation,
                thumbnail_base64,
            });
        }

        // Scored windows first (highest board confidence), then chess/emulator keyword hits,
        // then larger visible windows, with title as final tie-breaker.
        candidates.sort_by(|a, b| match (a.board_score, b.board_score) {
            (Some(sa), Some(sb)) => {
                let ea = effective_board_rank_score(sa, &a.window.title, &a.window.app_name);
                let eb = effective_board_rank_score(sb, &b.window.title, &b.window.app_name);
                eb.partial_cmp(&ea)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| sb.partial_cmp(&sa).unwrap_or(std::cmp::Ordering::Equal))
            }
            (Some(_), None) => std::cmp::Ordering::Less,
            (None, Some(_)) => std::cmp::Ordering::Greater,
            (None, None) => {
                let ra = chess_window_keyword_rank(&a.window.title, &a.window.app_name);
                let rb = chess_window_keyword_rank(&b.window.title, &b.window.app_name);
                rb.cmp(&ra)
                    .then_with(|| {
                        let area_a = (a.window.bounds.width * a.window.bounds.height).max(0.0);
                        let area_b = (b.window.bounds.width * b.window.bounds.height).max(0.0);
                        area_b
                            .partial_cmp(&area_a)
                            .unwrap_or(std::cmp::Ordering::Equal)
                    })
                    .then_with(|| a.window.title.cmp(&b.window.title))
            }
        });

        let recommended_window_id = if do_probe {
            recommend_board_window(&scored_hits)
        } else {
            None
        };

        let is_elevated = xq_link_input::is_process_elevated();
        let can_relaunch_elevated = cfg!(target_os = "windows") && !is_elevated;
        Ok(TargetsListDto {
            windows: candidates,
            monitors,
            cameras,
            camera_unavailable_reason,
            permissions,
            input_ready: caps.foreground && caps.permission_granted,
            input_note: caps.note,
            is_elevated,
            can_relaunch_elevated,
            recommended_window_id,
            hidden_window_count,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn is_plausible_board_prediction(
    pred: &xq_link_vision::BoardCornerPrediction,
    frame_w: u32,
    frame_h: u32,
) -> bool {
    if pred.board_score < MIN_AI_BOARD_PROBE_SCORE {
        return false;
    }
    let mean_vis = pred.corner_vis.iter().copied().sum::<f32>() / 8.0;
    if !mean_vis.is_finite() || mean_vis < MIN_AI_CORNER_VIS_MEAN {
        return false;
    }
    let Some(ref geom) = pred.geometry else {
        return false;
    };
    let bounds = geom.outer_bounds(frame_w, frame_h);
    if bounds.width < 100 || bounds.height < 100 {
        return false;
    }
    let aspect = bounds.height as f32 / bounds.width.max(1) as f32;
    (0.75..=1.55).contains(&aspect)
}

/// Strictly verify that 90 classified cells represent an actual Xiangqi game position
/// (not an IDE, browser, or game lobby with 88 confident empty squares + 2 forced kings).
fn strict_chessboard_piece_score_oriented(
    cells: &[[xq_link_vision::CellDist; 9]; 10],
    flipped: bool,
) -> Option<f32> {
    use xq_rules::{Color, PieceKind};
    let mut red_kings = 0usize;
    let mut black_kings = 0usize;
    let mut piece_count = 0usize;
    let mut piece_conf_sum = 0.0f32;
    let mut rule_bad = 0usize;

    for r in 0..10usize {
        for f in 0..9usize {
            let (sr, sf) = if flipped { (9 - r, 8 - f) } else { (r, f) };
            let (top1, prob) = cells[sr][sf].argmax();
            let Some(pc) = top1.to_piece() else {
                continue;
            };
            piece_count += 1;
            piece_conf_sum += prob;
            match (pc.color, pc.kind) {
                (Color::Red, PieceKind::King) => red_kings += 1,
                (Color::Black, PieceKind::King) => black_kings += 1,
                _ => {}
            }
            let bad = match pc.kind {
                PieceKind::King => {
                    !(3..=5).contains(&f)
                        || !matches!((pc.color, r), (Color::Red, 0..=2) | (Color::Black, 7..=9))
                }
                PieceKind::Advisor => !matches!(
                    (pc.color, f, r),
                    (Color::Red, 3 | 5, 0 | 2)
                        | (Color::Red, 4, 1)
                        | (Color::Black, 3 | 5, 7 | 9)
                        | (Color::Black, 4, 8)
                ),
                PieceKind::Elephant => !matches!(
                    (pc.color, f, r),
                    (Color::Red, 2 | 6, 0 | 4)
                        | (Color::Red, 0 | 4 | 8, 2)
                        | (Color::Black, 2 | 6, 5 | 9)
                        | (Color::Black, 0 | 4 | 8, 7)
                ),
                PieceKind::Pawn => match pc.color {
                    Color::Red => r < 3 || (r < 5 && f % 2 != 0),
                    Color::Black => r > 6 || (r > 4 && f % 2 != 0),
                },
                _ => false,
            };
            if bad {
                rule_bad += 1;
            }
        }
    }

    if red_kings != 1 || black_kings != 1 {
        return None;
    }
    if !(MIN_STRICT_BOARD_PIECES..=32).contains(&piece_count) || rule_bad > 0 {
        return None;
    }
    let mean_piece_conf = piece_conf_sum / piece_count as f32;
    if !mean_piece_conf.is_finite() || mean_piece_conf < MIN_STRICT_PIECE_MEAN_CONF {
        return None;
    }
    Some(mean_piece_conf.clamp(0.0, 0.99))
}

fn strict_chessboard_piece_score(cells: &[[xq_link_vision::CellDist; 9]; 10]) -> Option<f32> {
    strict_chessboard_piece_score_oriented(cells, false)
        .or_else(|| strict_chessboard_piece_score_oriented(cells, true))
}

fn probe_window_target(
    window_id: u64,
    ai_board_locator: Option<&mut Box<dyn xq_link_vision::BoardCornerBackend>>,
    ai_board_grid: Option<&mut Box<dyn xq_link_vision::BoardGridBackend>>,
) -> (Option<f32>, Option<String>) {
    let Ok(mut src) = open_source(&SourceSpec::Window(window_id)) else {
        return (None, None);
    };
    let Ok(cf) = src.grab() else {
        return (None, None);
    };
    if cf.health == xq_link_capture::CaptureHealth::OffSpaceOrSuspended {
        return (None, None);
    }
    let thumbnail_base64 = cf
        .frame
        .encode_jpeg_bytes(WINDOW_THUMBNAIL_MAX_DIM)
        .ok()
        .map(|bytes| base64::engine::general_purpose::STANDARD.encode(bytes));
    let board_score = if let Some(locator) = ai_board_locator {
        locator.locate(&cf.frame).ok().and_then(|pred| {
            if !is_plausible_board_prediction(&pred, cf.frame.width, cf.frame.height) {
                return None;
            }
            let geom = pred.geometry.as_ref()?;
            if let Some(grid) = ai_board_grid {
                // Stage 2 strict piece verification: rejects IDEs, browsers, and game lobbies.
                let grid_pred = grid
                    .recognize_board(&cf.frame, geom, Orientation::RedBottom)
                    .ok()?;
                strict_chessboard_piece_score(&grid_pred.cells)
            } else if pred.board_score >= MIN_AI_BOARD_PROBE_SCORE_LOCATOR_ONLY {
                Some(pred.board_score.clamp(0.0, 0.99))
            } else {
                None
            }
        })
    } else {
        BoardLocator::locate(&cf.frame)
            .map(|loc| normalize_board_probe_score(loc.score))
            .filter(|s| *s >= MIN_BOARD_CANDIDATE_SCORE)
    };
    (board_score, thumbnail_base64)
}

fn reject_ipc_replay_spec(spec: &SourceSpec) -> Result<(), String> {
    if matches!(spec, SourceSpec::Replay(_)) {
        return Err("出于安全策略，桌面端连线不支持通过 IPC 直接读取本地回放路径".to_string());
    }
    Ok(())
}

#[tauri::command]
pub async fn link_preview_target(
    app: AppHandle,
    link_state: State<'_, LinkState>,
    games_state: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    spec: SourceSpec,
    profile_id: Option<String>,
    orientation_override: Option<Orientation>,
) -> Result<TargetPreviewDto, String> {
    reject_ipc_replay_spec(&spec)?;
    let link_state = link_state.inner().clone();
    let games_state = games_state.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut access = access::from_cloud(&app, &games_state, &cloud_state);
        let need_camera = matches!(spec, SourceSpec::Camera(_));
        if !access.can_observe || (need_camera && !access.can_camera) {
            let _ = cloud_sync::try_refresh_entitlements_blocking(&app, &games_state, &cloud_state);
            access = access::from_cloud(&app, &games_state, &cloud_state);
        }
        if !access.can_observe {
            return Err(access::deny_observe_msg().to_string());
        }
        if need_camera && !access.can_camera {
            return Err(access::deny_camera_msg().to_string());
        }
        let (source_info, cf) = if matches!(spec, SourceSpec::Camera(_)) {
            link_state.grab_preview_camera(&spec)?
        } else {
            link_state.release_preview_camera();
            let mut src = open_source(&spec).map_err(|e| e.to_string())?;
            let info = src.describe();
            let frame = src.grab().map_err(|e| e.to_string())?;
            (info, frame)
        };
        let jpeg = cf
            .frame
            .encode_jpeg_bytes(420)
            .map_err(|e| format!("预览图像编码失败：{e}"))?;
        let jpeg_base64 = base64::engine::general_purpose::STANDARD.encode(jpeg);

        let config = link_state.get_config(&app)?;
        let strategy = config.derived_recognition_strategy();
        let (mut active_models, _) = load_active_ai_models_report(&app);
        let has_detector = active_models.is_any();
        let has_ai_board_locator = active_models.board_locator.is_some();
        let has_ai_board_grid = active_models.board_grid.is_some();

        let cache_key = resolve_source_cache_key(&spec, &source_info.title);
        let profile_templates = profile_id
            .as_deref()
            .and_then(|id| load_profile_templates(&app, id).ok())
            .flatten();

        let pinned_camera_geom = matches!(spec, SourceSpec::Camera(_))
            .then(|| load_pinned_geometry(&app, &cache_key))
            .flatten();

        // When AI board locator is installed (and user hasn't pinned camera corners or forced
        // TemplateOnly), gate preview detection with the same AI plausibility check used by
        // `probe_window_target`. Without this, `HybridRecognizer` runs classical grid-energy
        // `BoardLocator::locate` first, which can lock onto chat-list rows (e.g. WeChat) and
        // feed an out-of-distribution crop into `board_grid`.
        let ai_gate_geom: Option<Option<BoardGeometry>> = if cf.health
            != xq_link_capture::CaptureHealth::OffSpaceOrSuspended
            && pinned_camera_geom.is_none()
            && strategy != xq_link_vision::RecognitionStrategy::TemplateOnly
        {
            active_models.board_locator.as_mut().map(|locator| {
                locator.locate(&cf.frame).ok().and_then(|pred| {
                    if is_plausible_board_prediction(&pred, cf.frame.width, cf.frame.height) {
                        pred.geometry
                    } else {
                        None
                    }
                })
            })
        } else {
            None
        };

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
        if let Some(o) = orientation_override {
            recognizer.set_orientation_override(Some(o));
        }
        if let Some(pinned) = pinned_camera_geom {
            recognizer.set_pinned_geometry(Some(pinned), None);
        } else if let Some(Some(ai_geom)) = ai_gate_geom.as_ref() {
            recognizer.set_pinned_geometry(
                Some(ai_geom.clone()),
                Some((cf.frame.width, cf.frame.height)),
            );
        }

        let mut obs_res = if cf.health == xq_link_capture::CaptureHealth::OffSpaceOrSuspended
            || matches!(ai_gate_geom, Some(None))
        {
            Err(xq_link_vision::VisionError::BoardNotFound)
        } else {
            recognizer.process_frame(&cf.frame, cf.ts_ms)
        };
        if let Ok(ref obs) = obs_res {
            if try_load_compatible_skin_cache(&app, &cache_key, &mut recognizer, obs) {
                obs_res = recognizer.process_frame(&cf.frame, cf.ts_ms);
            }
        }
        if let Some(bank) = recognizer.take_templates_if_dirty() {
            save_cached_templates(&app, &cache_key, &bank);
        }
        let has_templates = recognizer.templates().is_some_and(|b| b.is_usable());
        let report = recognizer.diagnose_observation(&obs_res, None);
        let mut diagnosis = RecognitionDiagnosisDto::from(&report);
        crate::link::apply_capture_health_diagnosis(&mut diagnosis, cf.health);

        let (
            geometry,
            orientation,
            pieces_ready,
            confidence_pct,
            recognized_fen,
            recognized_piece_count,
        ) = match obs_res {
            Ok(obs) if !diagnosis.capture_suspended => {
                let strict_piece_score = strict_chessboard_piece_score(&obs.cells);
                if has_ai_board_locator && has_ai_board_grid && strict_piece_score.is_none() {
                    // AI found a rectangular UI region (e.g. game lobby buttons) with no real
                    // Xiangqi pieces; show the clean raw screen without a misleading green grid.
                    (None, obs.orientation, false, None, None, None)
                } else {
                    let fen = report.valid_fen.clone();
                    let ready = strict_piece_score.is_some()
                        && (report.stage == RecognitionStage::Ready
                            || (obs.mean_confidence >= 0.40 && obs.min_confidence > 0.05))
                        && fen.is_some();
                    let conf_pct = if obs.mean_confidence > 0.0 {
                        Some((obs.mean_confidence * 100.0).round().clamp(0.0, 100.0) as u8)
                    } else {
                        None
                    };
                    let pcount = fen.as_deref().map(count_pieces_in_fen);
                    (
                        Some(obs.geometry),
                        obs.orientation,
                        ready,
                        conf_pct,
                        fen,
                        pcount,
                    )
                }
            }
            Ok(_) | Err(_) => {
                let geom = if diagnosis.capture_suspended {
                    None
                } else if has_ai_board_locator {
                    // When the AI board locator is installed and returned no board (e.g. game
                    // lobby or non-chess window), do not fall back to classical grid-energy
                    // heuristics that draw misleading grids over text/UI windows.
                    report.geometry.clone()
                } else {
                    report
                        .geometry
                        .clone()
                        .or_else(|| BoardLocator::locate(&cf.frame).map(|l| l.geometry))
                };
                let orient = orientation_override
                    .or_else(|| {
                        geom.as_ref()
                            .and_then(|g| infer_orientation_from_chroma(&cf.frame, g))
                    })
                    .unwrap_or(report.orientation);
                (geom, orient, false, None, None, None)
            }
        };

        Ok(TargetPreviewDto {
            jpeg_base64,
            width: cf.frame.width,
            height: cf.frame.height,
            geometry,
            orientation,
            pieces_ready,
            confidence_pct,
            recognized_fen,
            recognized_piece_count,
            has_templates,
            has_detector,
            diagnosis,
        })
    })
    .await
    .map_err(|e| format!("预览目标画面失败：{e}"))?
}

#[tauri::command]
pub async fn link_activate_target_window(window_id: u64) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        xq_link_input::activate_window(window_id).map_err(|e| format!("无法切换至目标窗口：{e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn parse_square_name(raw: &str) -> Result<Square, String> {
    let bytes = raw.trim().as_bytes();
    if bytes.len() != 2 {
        return Err(format!("无效坐标：{raw}"));
    }
    let file = match bytes[0] {
        b'a'..=b'i' => bytes[0] - b'a',
        b'A'..=b'I' => bytes[0] - b'A',
        _ => return Err(format!("无效坐标列：{raw}")),
    };
    let rank = match bytes[1] {
        b'0'..=b'9' => bytes[1] - b'0',
        _ => return Err(format!("无效坐标行：{raw}")),
    };
    Square::new(file, rank).ok_or_else(|| format!("越界坐标：{raw}"))
}

fn parse_piece_opt(raw: Option<&str>) -> Result<Option<Piece>, String> {
    let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let mut chars = s.chars();
    let ch = chars.next().ok_or_else(|| "棋子字符为空".to_string())?;
    if chars.next().is_some() {
        return Err(format!("无效棋子标识：{s}"));
    }
    Piece::from_fen_char(ch)
        .map(Some)
        .ok_or_else(|| format!("无效 FEN 棋子字符：{s}"))
}

#[tauri::command]
pub async fn link_correct_preview_squares(
    app: AppHandle,
    link_state: State<'_, LinkState>,
    games_state: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    args: CorrectPreviewSquaresArgs,
) -> Result<TargetPreviewDto, String> {
    let link_state = link_state.inner().clone();
    let games_state = games_state.inner().clone();
    let cloud_state = cloud.inner().clone();
    let mut parsed_corrections: Vec<(Square, Option<Piece>)> =
        Vec::with_capacity(args.corrections.len());
    for item in &args.corrections {
        let sq = parse_square_name(&item.square)?;
        let pc = parse_piece_opt(item.piece.as_deref())?;
        parsed_corrections.push((sq, pc));
    }
    let preferred_stm = match args.preferred_stm.as_deref() {
        Some("red" | "r") => Some(Color::Red),
        Some("black" | "b") => Some(Color::Black),
        _ => None,
    };

    tauri::async_runtime::spawn_blocking(move || {
        let access = access::from_cloud(&app, &games_state, &cloud_state);
        if !access.can_observe {
            return Err(access::deny_observe_msg().to_string());
        }
        let is_camera = matches!(args.spec, Some(SourceSpec::Camera(_)))
            || access::is_active_camera(&link_state);
        if is_camera && !access.can_camera {
            return Err(access::deny_camera_msg().to_string());
        }
        // Active live session path: apply corrections directly into the live vision worker
        if link_state.last_snapshot().is_some() {
            if let Ok(out) = link_state.request_correct_squares(
                args.orientation,
                args.geometry_override.clone(),
                parsed_corrections.clone(),
                preferred_stm,
            ) {
                if out.pieces_ready {
                    if let Some(ref fen) = out.recognized_fen {
                        let _ = link_state.send_command(Command::ResyncWithFen {
                            fen: fen.clone(),
                            our_side: args.preferred_stm.clone(),
                            orientation: Some(out.orientation),
                        });
                    }
                }
                if let Some(snap) = link_state.last_snapshot() {
                    let jpeg = snap
                        .frame
                        .encode_jpeg_bytes(420)
                        .map_err(|e| format!("预览图像编码失败：{e}"))?;
                    let jpeg_base64 = base64::engine::general_purpose::STANDARD.encode(jpeg);
                    let recognized_piece_count =
                        out.recognized_fen.as_deref().map(count_pieces_in_fen);
                    return Ok(TargetPreviewDto {
                        jpeg_base64,
                        width: snap.frame.width,
                        height: snap.frame.height,
                        geometry: out.geometry,
                        orientation: out.orientation,
                        pieces_ready: out.pieces_ready,
                        confidence_pct: out.confidence_pct,
                        recognized_fen: out.recognized_fen,
                        recognized_piece_count,
                        has_templates: out.has_templates,
                        has_detector: out.has_detector,
                        diagnosis: out.diagnosis,
                    });
                }
            }
        }

        // Idle preview path: grab from spec and apply corrections against skin-cached bank
        let spec = args
            .spec
            .ok_or_else(|| "当前无活跃会话且未提供目标源，无法应用校准".to_string())?;
        reject_ipc_replay_spec(&spec)?;
        let mut src = open_source(&spec).map_err(|e| e.to_string())?;
        let source_info = src.describe();
        let cf = src.grab().map_err(|e| e.to_string())?;
        let jpeg = cf
            .frame
            .encode_jpeg_bytes(420)
            .map_err(|e| format!("预览图像编码失败：{e}"))?;
        let jpeg_base64 = base64::engine::general_purpose::STANDARD.encode(jpeg);

        let config = link_state.get_config(&app)?;
        let strategy = config.derived_recognition_strategy();
        let (active_models, _) = load_active_ai_models_report(&app);
        let has_detector = active_models.is_any();

        let cache_key = resolve_source_cache_key(&spec, &source_info.title);
        let profile_templates = args
            .profile_id
            .as_deref()
            .and_then(|id| load_profile_templates(&app, id).ok())
            .flatten();
        let cached_templates = if profile_templates.is_none() {
            args.geometry_override
                .as_ref()
                .cloned()
                .or_else(|| BoardLocator::locate(&cf.frame).map(|l| l.geometry))
                .and_then(|geom| {
                    let skin = analyze_board_skin(&cf.frame, &geom);
                    load_cached_templates_for_skin(
                        &app,
                        &cache_key,
                        Some(skin.profile.fingerprint),
                        Some(&skin.profile),
                    )
                })
        } else {
            None
        };

        let mut recognizer =
            HybridRecognizer::new(profile_templates, active_models.detector, strategy);
        recognizer.set_cell_classifier(active_models.cell_classifier);
        recognizer.set_board_locator(active_models.board_locator);
        recognizer.set_board_grid(active_models.board_grid);
        if let Some(cached) = cached_templates {
            recognizer.set_cached_templates(cached);
        }
        let is_camera = matches!(spec, SourceSpec::Camera(_));
        if is_camera {
            recognizer.set_camera_mode(true);
            if let Some(ref g) = args.geometry_override {
                save_pinned_geometry(&app, &cache_key, g);
            } else if let Some(pinned) = load_pinned_geometry(&app, &cache_key) {
                recognizer.set_pinned_geometry(Some(pinned), None);
            }
        }
        let obs_res = recognizer.apply_square_corrections(
            &cf.frame,
            args.geometry_override,
            args.orientation,
            &parsed_corrections,
            cf.ts_ms,
        );
        if let Some(bank) = recognizer.take_templates_if_dirty() {
            save_cached_templates(&app, &cache_key, &bank);
        }
        let has_templates = recognizer.templates().is_some_and(|b| b.is_usable());
        let report = recognizer.diagnose_observation(&obs_res, preferred_stm);
        let diagnosis = RecognitionDiagnosisDto::from(&report);
        let (
            geometry,
            orientation,
            pieces_ready,
            confidence_pct,
            recognized_fen,
            recognized_piece_count,
        ) = match obs_res {
            Ok(obs) => {
                let fen = report.valid_fen.clone();
                let ready = (report.stage == RecognitionStage::Ready
                    || (obs.mean_confidence >= 0.40 && obs.min_confidence > 0.05))
                    && fen.is_some();
                let conf_pct = if obs.mean_confidence > 0.0 {
                    Some((obs.mean_confidence * 100.0).round().clamp(0.0, 100.0) as u8)
                } else {
                    None
                };
                let pcount = fen.as_deref().map(count_pieces_in_fen);
                (
                    Some(obs.geometry),
                    obs.orientation,
                    ready,
                    conf_pct,
                    fen,
                    pcount,
                )
            }
            Err(_) => (
                report.geometry.clone(),
                report.orientation,
                false,
                None,
                None,
                None,
            ),
        };
        Ok(TargetPreviewDto {
            jpeg_base64,
            width: cf.frame.width,
            height: cf.frame.height,
            geometry,
            orientation,
            pieces_ready,
            confidence_pct,
            recognized_fen,
            recognized_piece_count,
            has_templates,
            has_detector,
            diagnosis,
        })
    })
    .await
    .map_err(|e| format!("应用棋子纠错失败：{e}"))?
}

#[tauri::command]
pub async fn link_start(
    app: AppHandle,
    link_state: State<'_, LinkState>,
    engine_state: State<'_, Arc<EngineState>>,
    games_state: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    args: LinkStartArgs,
    on_event: Channel<LinkEvent>,
) -> Result<LinkStatusSnapshot, String> {
    reject_ipc_replay_spec(&args.spec)?;
    let link_state = link_state.inner().clone();
    let engine_state = Arc::clone(engine_state.inner());
    let games_state = games_state.inner().clone();
    let cloud_state = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Best-effort refresh so expired membership / stale cache is less likely to slip through.
        let _ = cloud_sync::try_refresh_entitlements_blocking(&app, &games_state, &cloud_state);
        let access = access::from_cloud(&app, &games_state, &cloud_state);
        if !access.can_observe {
            return Err(access::deny_observe_msg().to_string());
        }
        if matches!(args.spec, SourceSpec::Camera(_)) && !access.can_camera {
            return Err(access::deny_camera_msg().to_string());
        }
        // Persist clamped mode before start (AutoPlay without membership → Observe).
        let is_window_source = matches!(args.spec, SourceSpec::Window(_));
        let want_autoplay = args.auto_play && access.can_autoplay && is_window_source;
        if let Ok(mut cfg) = link_state.get_config(&app) {
            let before = cfg.mode;
            let before_ack = cfg.autoplay_risk_ack.is_current();
            if want_autoplay {
                cfg.mode = LinkMode::AutoPlay;
                if !before_ack {
                    cfg.autoplay_risk_ack = AutoPlayRiskAck::Accepted {
                        version: CURRENT_RISK_NOTICE_VERSION,
                        accepted_at_unix_ms: now_ms(),
                    };
                }
            } else {
                cfg.mode = LinkMode::Observe;
            }
            access::clamp_config_mode(&mut cfg, access);
            if cfg.mode != before || cfg.autoplay_risk_ack.is_current() != before_ack {
                let _ = link_state.save_config(&app, &cfg);
            }
        }
        let mut snap = link_state.start(
            app,
            engine_state,
            games_state,
            args.spec,
            args.profile_id,
            args.initial_orientation,
            args.initial_our_side,
            on_event,
        )?;
        if want_autoplay
            && link_state
                .send_command(Command::ConfirmAutoPlaySession { confirmed: true })
                .is_ok()
        {
            snap.autoplay_active = true;
        }
        Ok(snap)
    })
    .await
    .map_err(|e| format!("启动连线任务失败：{e}"))?
}

#[tauri::command]
pub async fn link_stop(app: AppHandle, link_state: State<'_, LinkState>) -> Result<(), String> {
    let link_state = link_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        link_state.release_preview_camera();
        link_state.stop(&app);
    })
    .await
    .map_err(|e| format!("停止连线任务失败：{e}"))?;
    Ok(())
}

#[tauri::command]
pub async fn link_release_preview_camera(link_state: State<'_, LinkState>) -> Result<(), String> {
    let link_state = link_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        link_state.release_preview_camera();
    })
    .await
    .map_err(|e| format!("释放预览摄像头失败：{e}"))?;
    Ok(())
}

#[tauri::command]
pub fn link_pause(link_state: State<'_, LinkState>) -> Result<(), String> {
    link_state.send_command(Command::Pause {
        reason: PauseReason::Manual,
    })
}

#[tauri::command]
pub fn link_resume(link_state: State<'_, LinkState>) -> Result<(), String> {
    link_state.send_command(Command::Resume)
}

#[tauri::command]
pub async fn link_set_mode(
    app: AppHandle,
    link_state: State<'_, LinkState>,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    mode: LinkMode,
) -> Result<LinkConfig, String> {
    let link_state = link_state.inner().clone();
    let games = games.inner().clone();
    let cloud = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let access = access::from_cloud(&app, &games, &cloud);
        let mut mode = mode.normalized();
        if mode == LinkMode::AutoPlay && !access.can_autoplay {
            return Err(access::deny_autoplay_msg().to_string());
        }
        if !access.can_observe {
            return Err(access::deny_observe_msg().to_string());
        }
        let mut cfg = link_state.get_config(&app)?;
        cfg.mode = mode;
        access::clamp_config_mode(&mut cfg, access);
        mode = cfg.mode;
        link_state.save_config(&app, &cfg)?;
        let _ = link_state.send_command(Command::SetMode { mode });
        Ok(cfg)
    })
    .await
    .map_err(|e| format!("切换连线模式失败：{e}"))?
}

#[tauri::command]
pub fn link_get_risk_notice(
    app: AppHandle,
    link_state: State<'_, LinkState>,
) -> Result<RiskNoticeDto, String> {
    let cfg = link_state.get_config(&app)?;
    Ok(RiskNoticeDto {
        version: CURRENT_RISK_NOTICE_VERSION,
        text: RISK_NOTICE_TEXT.to_string(),
        accepted: cfg.autoplay_risk_ack.is_current(),
    })
}

#[tauri::command]
pub fn link_accept_autoplay_risk(
    app: AppHandle,
    link_state: State<'_, LinkState>,
) -> Result<LinkConfig, String> {
    let mut cfg = link_state.get_config(&app)?;
    cfg.autoplay_risk_ack = AutoPlayRiskAck::Accepted {
        version: CURRENT_RISK_NOTICE_VERSION,
        accepted_at_unix_ms: now_ms(),
    };
    link_state.save_config(&app, &cfg)?;
    Ok(cfg)
}

#[tauri::command]
pub async fn link_confirm_autoplay_session(
    app: AppHandle,
    link_state: State<'_, LinkState>,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    confirmed: bool,
) -> Result<(), String> {
    let link_state = link_state.inner().clone();
    let games = games.inner().clone();
    let cloud = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if confirmed {
            let access = access::from_cloud(&app, &games, &cloud);
            if !access.can_autoplay {
                return Err(access::deny_autoplay_msg().to_string());
            }
        }
        link_state.send_command(Command::ConfirmAutoPlaySession { confirmed })
    })
    .await
    .map_err(|e| format!("确认自动走棋会话失败：{e}"))?
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisionResyncResultDto {
    pub fen: String,
    pub orientation: Orientation,
    pub diagnosis: Option<RecognitionDiagnosisDto>,
}

#[tauri::command]
pub async fn link_resync_fen(
    app: AppHandle,
    link_state: State<'_, LinkState>,
    fen: String,
    our_side: Option<String>,
    orientation: Option<Orientation>,
) -> Result<(), String> {
    let link_state = link_state.inner().clone();
    let orient = orientation.unwrap_or(Orientation::RedBottom);
    link_state.send_command(Command::ResyncWithFen {
        fen: fen.clone(),
        our_side,
        orientation: Some(orient),
    })?;
    // Best-effort template bootstrap. Mid-game FEN often cannot form a complete
    // bank; keep existing templates when sampling fails.
    let boot = tauri::async_runtime::spawn_blocking(move || {
        bootstrap_templates_from_snapshot(&app, &link_state, &fen, orient)
    })
    .await
    .map_err(|e| format!("采样棋子模板任务失败：{e}"))?;
    boot?;
    Ok(())
}

/// Immediately re-locate & re-identify the live external window frame and sync
/// tracking to it. Supports `orientation: None` (auto-detect) or explicit override,
/// and `reset_templates: true` to clear stale piece templates (e.g. skin change).
#[tauri::command]
pub async fn link_resync_vision(
    link_state: State<'_, LinkState>,
    our_side: Option<String>,
    orientation: Option<Orientation>,
    reset_templates: Option<bool>,
) -> Result<VisionResyncResultDto, String> {
    let link_state = link_state.inner().clone();
    let reset = reset_templates.unwrap_or(false);
    let preferred_stm = match our_side.as_deref() {
        Some("red" | "r") => Some(Color::Red),
        Some("black" | "b") => Some(Color::Black),
        _ => None,
    };
    let (fen, detected_orient, diagnosis) = tauri::async_runtime::spawn_blocking({
        let link_state = link_state.clone();
        move || link_state.request_reidentify(orientation, reset, preferred_stm)
    })
    .await
    .map_err(|e| format!("重新识别外部画面失败：{e}"))??;

    if reset {
        link_state.send_command(Command::ResyncWithFen {
            fen: fen.clone(),
            our_side,
            orientation: Some(detected_orient),
        })?;
    } else {
        link_state.send_command(Command::ReconcileVision {
            fen: fen.clone(),
            our_side,
            orientation: Some(detected_orient),
        })?;
    }
    Ok(VisionResyncResultDto {
        fen,
        orientation: detected_orient,
        diagnosis: Some(diagnosis),
    })
}

/// Switch live orientation mode (`None` = auto-detect) and/or our AutoPlay side
/// immediately without wiping the current move tree.
#[tauri::command]
pub fn link_set_orientation(
    link_state: State<'_, LinkState>,
    orientation: Option<Orientation>,
    our_side: Option<String>,
) -> Result<(), String> {
    link_state.notify_vision(VisionControlMsg::Orientation(orientation));
    if orientation.is_some() || our_side.is_some() {
        link_state.send_command(Command::SetOurSide {
            our_side,
            orientation,
        })?;
    }
    Ok(())
}

fn bootstrap_templates_from_snapshot(
    app: &AppHandle,
    link_state: &LinkState,
    fen: &str,
    orientation: Orientation,
) -> Result<(), String> {
    let snap = link_state
        .last_snapshot()
        .ok_or_else(|| "尚未获取到连线画面帧".to_string())?;
    let had_templates = snap.has_templates;
    let geom = snap
        .geometry
        .or_else(|| BoardLocator::locate(&snap.frame).map(|l| l.geometry))
        .ok_or_else(|| "当前帧未检测到棋盘网格".to_string())?;
    let pos = Position::from_fen(fen)?;
    if pos.validate_setup().is_err() {
        return Err("FEN 局面不合法，无法采样棋子模板".into());
    }
    match TemplateBank::sample_from_fen_partial(&snap.frame, &geom, orientation, &pos) {
        Ok(bank) => {
            link_state.save_active_cache_templates(app, &bank);
            link_state.notify_vision(VisionControlMsg::Orientation(Some(orientation)));
            link_state.notify_vision(VisionControlMsg::Templates(bank));
            Ok(())
        }
        Err(e) => {
            if had_templates {
                // Mid-game rarely has all piece classes; keep the live bank.
                link_state.notify_vision(VisionControlMsg::Orientation(Some(orientation)));
                Ok(())
            } else {
                Err(format!(
                    "棋子模板采样失败：{e}。请等外部仍是开局时同步一次以建立模板，或使用已保存的识别方案"
                ))
            }
        }
    }
}

#[tauri::command]
pub fn link_sync_our_turn(link_state: State<'_, LinkState>) -> Result<(), String> {
    link_state.send_command(Command::SyncOurTurnNow)
}

#[tauri::command]
pub async fn link_get_config(
    app: AppHandle,
    link_state: State<'_, LinkState>,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
) -> Result<LinkConfig, String> {
    let link_state = link_state.inner().clone();
    let games = games.inner().clone();
    let cloud = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut cfg = link_state.get_config(&app)?;
        let access = access::from_cloud(&app, &games, &cloud);
        access::clamp_config_mode(&mut cfg, access);
        Ok(cfg)
    })
    .await
    .map_err(|e| format!("读取连线配置失败：{e}"))?
}

#[tauri::command]
pub async fn link_set_config(
    app: AppHandle,
    link_state: State<'_, LinkState>,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
    mut config: LinkConfig,
) -> Result<LinkConfig, String> {
    let link_state = link_state.inner().clone();
    let games = games.inner().clone();
    let cloud = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(endpoint) = config
            .advanced
            .cloud_book_endpoint
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            xq_cloudbook::validate_http_endpoint(endpoint)
                .map_err(|e| format!("云库地址无效：{e}"))?;
        }
        if let Some(mirror) = config
            .advanced
            .model_mirror_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            xq_cloudbook::validate_http_endpoint(mirror)
                .map_err(|e| format!("模型镜像地址无效：{e}"))?;
        }
        let access = access::from_cloud(&app, &games, &cloud);
        access::clamp_config_mode(&mut config, access);
        link_state.save_config(&app, &config)?;
        link_state.get_config(&app)
    })
    .await
    .map_err(|e| format!("保存连线配置失败：{e}"))?
}

#[tauri::command]
pub async fn link_access(
    app: AppHandle,
    games: State<'_, GamesState>,
    cloud: State<'_, CloudSyncState>,
) -> Result<LinkAccess, String> {
    let games = games.inner().clone();
    let cloud = cloud.inner().clone();
    tauri::async_runtime::spawn_blocking(move || Ok(access::from_cloud(&app, &games, &cloud)))
        .await
        .map_err(|e| format!("读取连线权限失败：{e}"))?
}

#[tauri::command]
pub fn link_status(link_state: State<'_, LinkState>) -> Result<LinkStatusSnapshot, String> {
    Ok(link_state.status_snapshot())
}

#[tauri::command]
pub fn link_permissions_status() -> Result<CapturePermissions, String> {
    Ok(LinkState::permissions_status())
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LinkDiagnosticsIssueDto {
    pub ts_ms: u64,
    pub kind: String,
    pub message: String,
    pub count: u32,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LinkDiagnosticsSummaryDto {
    pub session_id: Option<String>,
    pub session_count: usize,
    pub total_events: usize,
    pub position_confirmed_count: usize,
    pub action_planned_count: usize,
    pub action_executed_count: usize,
    pub warning_count: usize,
    pub last_state: Option<String>,
    pub last_reason: Option<String>,
    pub last_confidence_pct: Option<u8>,
    pub last_fps: Option<u32>,
    pub last_latency_p95_ms: Option<u32>,
    pub last_recognizer: Option<String>,
    pub recent_issues: Vec<LinkDiagnosticsIssueDto>,
}

fn push_dedup_issue(
    issues: &mut Vec<LinkDiagnosticsIssueDto>,
    ts_ms: u64,
    kind: &str,
    message: String,
    max_events: usize,
) {
    let trimmed = message.trim();
    if trimmed.is_empty() {
        return;
    }
    if let Some(last) = issues.last_mut() {
        if last.kind == kind && last.message == trimmed {
            last.ts_ms = ts_ms;
            last.count = last.count.saturating_add(1);
            return;
        }
    }
    if issues.len() >= max_events {
        issues.remove(0);
    }
    issues.push(LinkDiagnosticsIssueDto {
        ts_ms,
        kind: kind.to_string(),
        message: trimmed.to_string(),
        count: 1,
    });
}

pub(crate) fn summarize_link_sessions_dir(
    sessions_dir: &Path,
    max_events: usize,
) -> LinkDiagnosticsSummaryDto {
    let max_events = max_events.clamp(1, 60);
    let mut dirs: Vec<(String, PathBuf)> = fs::read_dir(sessions_dir)
        .ok()
        .into_iter()
        .flatten()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with("s_") {
                Some((name, e.path()))
            } else {
                None
            }
        })
        .collect();
    // Sort newest first by session folder name (s_<epoch_ms>).
    dirs.sort_by(|a, b| b.0.cmp(&a.0));

    let session_count = dirs.len();
    let Some((session_id, session_path)) = dirs
        .iter()
        .find(|(_, p)| p.join("events.jsonl").is_file())
        .cloned()
    else {
        return LinkDiagnosticsSummaryDto {
            session_count,
            ..Default::default()
        };
    };

    let mut summary = LinkDiagnosticsSummaryDto {
        session_id: Some(session_id),
        session_count,
        ..Default::default()
    };

    const MAX_DIAG_TAIL_BYTES: u64 = 256 * 1024;
    let tail_text = (|| -> Option<String> {
        use std::io::{Read as _, Seek as _, SeekFrom};
        let mut f = fs::File::open(session_path.join("events.jsonl")).ok()?;
        let len = f.metadata().ok()?.len();
        let truncated = len > MAX_DIAG_TAIL_BYTES;
        if truncated {
            f.seek(SeekFrom::End(-(MAX_DIAG_TAIL_BYTES as i64))).ok()?;
        }
        let mut buf = Vec::with_capacity(len.min(MAX_DIAG_TAIL_BYTES) as usize);
        f.read_to_end(&mut buf).ok()?;
        let mut s = String::from_utf8_lossy(&buf).into_owned();
        if truncated {
            if let Some(idx) = s.find('\n') {
                s = s[idx + 1..].to_string();
            }
        }
        Some(s)
    })();
    if let Some(content) = tail_text {
        for line in content.lines() {
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else {
                continue;
            };
            summary.total_events += 1;
            let ts_ms = v.get("ts_ms").and_then(|x| x.as_u64()).unwrap_or(0);
            let ev_type = v.get("type").and_then(|x| x.as_str()).unwrap_or("");
            match ev_type {
                "position_confirmed" => {
                    summary.position_confirmed_count += 1;
                }
                "action_planned" => {
                    summary.action_planned_count += 1;
                }
                "action_executed" => {
                    summary.action_executed_count += 1;
                    if v.get("ok").and_then(|x| x.as_bool()) == Some(false) {
                        let msg = v
                            .get("message")
                            .and_then(|x| x.as_str())
                            .unwrap_or("走子执行失败");
                        push_dedup_issue(
                            &mut summary.recent_issues,
                            ts_ms,
                            "action_failed",
                            msg.to_string(),
                            max_events,
                        );
                    }
                }
                "warning" => {
                    summary.warning_count += 1;
                    if let Some(msg) = v.get("message").and_then(|x| x.as_str()) {
                        push_dedup_issue(
                            &mut summary.recent_issues,
                            ts_ms,
                            "warning",
                            msg.to_string(),
                            max_events,
                        );
                    }
                }
                "resync_suggested" => {
                    if let Some(msg) = v.get("message").and_then(|x| x.as_str()) {
                        push_dedup_issue(
                            &mut summary.recent_issues,
                            ts_ms,
                            "resync_suggested",
                            msg.to_string(),
                            max_events,
                        );
                    }
                }
                "state_changed" => {
                    if let Some(st) = v.get("state").and_then(|x| x.as_str()) {
                        summary.last_state = Some(st.to_string());
                        let reason = v
                            .get("reason")
                            .and_then(|x| x.as_str())
                            .map(str::trim)
                            .filter(|r| !r.is_empty());
                        if let Some(r) = reason {
                            summary.last_reason = Some(r.to_string());
                            if st == "paused" || st == "error" {
                                push_dedup_issue(
                                    &mut summary.recent_issues,
                                    ts_ms,
                                    st,
                                    r.to_string(),
                                    max_events,
                                );
                            }
                        }
                    }
                }
                _ => {}
            }
        }
    }

    if let Ok(diag_content) = fs::read_to_string(session_path.join("diag.jsonl")) {
        if let Some(last_line) = diag_content.lines().rev().find(|l| !l.trim().is_empty()) {
            if let Ok(v) = serde_json::from_str::<serde_json::Value>(last_line) {
                summary.last_confidence_pct = v
                    .get("confidence_pct")
                    .and_then(|x| x.as_u64())
                    .and_then(|n| u8::try_from(n).ok());
                summary.last_fps = v
                    .get("fps")
                    .and_then(|x| x.as_u64())
                    .and_then(|n| u32::try_from(n).ok());
                summary.last_latency_p95_ms = v
                    .get("latency_p95_ms")
                    .and_then(|x| x.as_u64())
                    .and_then(|n| u32::try_from(n).ok());
                summary.last_recognizer = v
                    .get("recognizer")
                    .and_then(|x| x.as_str())
                    .map(|x| x.to_string());
            }
        }
    }

    summary
}

#[tauri::command]
pub async fn link_recent_diagnostics(
    app: AppHandle,
    max_events: Option<usize>,
) -> Result<LinkDiagnosticsSummaryDto, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let sessions_dir = LinkState::sessions_dir(&app)?;
        Ok(summarize_link_sessions_dir(
            &sessions_dir,
            max_events.unwrap_or(25),
        ))
    })
    .await
    .map_err(|e| format!("读取连线诊断日志失败：{e}"))?
}

#[tauri::command]
pub fn link_open_permission_settings(kind: String) -> Result<(), String> {
    match kind.as_str() {
        "screen" => open_screen_permission_settings().map_err(|e| e.to_string()),
        "accessibility" | "input" => open_input_permission_settings().map_err(|e| e.to_string()),
        "camera" => open_camera_permission_settings().map_err(|e| e.to_string()),
        _ => Err(format!("未知权限类型：{kind}")),
    }
}

/// Relaunch XiangqiX cleanly (e.g. after macOS Screen Recording permission grant, or
/// on Windows when elevating via UAC `runas` to interact with an admin-level target window).
#[tauri::command]
pub async fn link_relaunch_app(
    app: AppHandle,
    link_state: State<'_, LinkState>,
    elevated: Option<bool>,
) -> Result<(), String> {
    let want_elevated = elevated.unwrap_or(false);
    let link_state = link_state.inner().clone();
    if want_elevated {
        #[cfg(target_os = "windows")]
        {
            if xq_link_input::is_process_elevated() {
                return Ok(());
            }
            // Run ShellExecuteW("runas") off the IPC/main thread so the UAC dialog does
            // not freeze the WebView UI, and spawn before exiting so cancelling UAC keeps
            // the current window open without losing the user's session.
            tauri::async_runtime::spawn_blocking(xq_link_input::relaunch_as_administrator)
                .await
                .map_err(|e| format!("拉起管理员实例任务失败：{e}"))?
                .map_err(|e| e.to_string())?;
            let app_for_stop = app.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                link_state.stop(&app_for_stop);
            })
            .await;
            crate::window_state::save_window_state(&app);
            app.exit(0);
            return Ok(());
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = (&app, &link_state);
            return Err("当前系统不支持以管理员身份重启".into());
        }
    }
    let app_for_stop = app.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        link_state.stop(&app_for_stop);
    })
    .await;
    crate::window_state::save_window_state(&app);
    app.restart();
}

#[tauri::command]
pub async fn link_list_profiles(app: AppHandle) -> Result<Vec<ProfileSummaryDto>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = LinkState::profiles_dir(&app)?;
        if !root.exists() {
            return Ok(Vec::new());
        }
        let mut out = Vec::new();
        for entry in fs::read_dir(&root).map_err(|e| e.to_string())?.flatten() {
            let dir = entry.path();
            if !dir.is_dir() {
                continue;
            }
            let Some(id) = dir.file_name().and_then(|s| s.to_str()).map(String::from) else {
                continue;
            };
            if let Ok(prof) = load_profile(&app, &id) {
                let has_templates = dir.join("templates").join("templates.json").is_file();
                out.push(ProfileSummaryDto {
                    id,
                    name: prof.name,
                    app_name: prof.app_name,
                    has_templates,
                    orientation: prof.orientation,
                });
            }
        }
        out.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(out)
    })
    .await
    .map_err(|e| format!("读取连线配置列表失败：{e}"))?
}

fn save_profile_blocking(
    app: &AppHandle,
    mut profile: TargetProfile,
) -> Result<TargetProfile, String> {
    let id = sanitize_id(if profile.id.trim().is_empty() {
        &profile.name
    } else {
        &profile.id
    });
    profile.id = id.clone();
    profile.schema_version = 1;
    profile.brand = "xiangqix.com".to_string();
    let dir = LinkState::profiles_dir(app)?.join(&id);
    let json = serde_json::to_string_pretty(&profile).map_err(|e| e.to_string())?;
    crate::download::atomic_write_bytes(&dir.join("profile.json"), json.as_bytes())?;
    Ok(profile)
}

#[tauri::command]
pub async fn link_save_profile(
    app: AppHandle,
    profile: TargetProfile,
) -> Result<TargetProfile, String> {
    tauri::async_runtime::spawn_blocking(move || save_profile_blocking(&app, profile))
        .await
        .map_err(|e| format!("保存连线配置失败：{e}"))?
}

#[tauri::command]
pub async fn link_delete_profile(app: AppHandle, profile_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = LinkState::profiles_dir(&app)?.join(sanitize_id(&profile_id));
        if dir.exists() {
            fs::remove_dir_all(dir).map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("删除连线配置失败：{e}"))?
}

#[tauri::command]
pub async fn link_export_profile_zip(
    app: AppHandle,
    profile_id: String,
) -> Result<Option<String>, String> {
    let id = sanitize_id(&profile_id);
    let dir = LinkState::profiles_dir(&app)?.join(&id);
    if !dir.is_dir() {
        return Err("方案不存在".into());
    }
    let Some(dest_handle) = rfd::AsyncFileDialog::new()
        .add_filter("XiangqiX Profile", &["zip"])
        .set_file_name(format!("xiangqix-link-{id}.zip"))
        .save_file()
        .await
    else {
        return Ok(None);
    };
    let dest = dest_handle.path().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        let file = File::create(&dest).map_err(|e| e.to_string())?;
        let mut writer = ZipWriter::new(file);
        let opts = SimpleFileOptions::default();
        for rel in ["profile.json", "templates/templates.json"] {
            let p = dir.join(rel);
            if p.is_file() {
                let bytes = fs::read(&p).map_err(|e| e.to_string())?;
                writer.start_file(rel, opts).map_err(|e| e.to_string())?;
                writer.write_all(&bytes).map_err(|e| e.to_string())?;
            }
        }
        writer.finish().map_err(|e| e.to_string())?;
        Ok(Some(dest.display().to_string()))
    })
    .await
    .map_err(|e| format!("导出方案任务失败：{e}"))?
}

#[tauri::command]
pub async fn link_import_profile_zip(app: AppHandle) -> Result<Option<ProfileSummaryDto>, String> {
    let Some(src_handle) = rfd::AsyncFileDialog::new()
        .add_filter("XiangqiX Profile", &["zip"])
        .pick_file()
        .await
    else {
        return Ok(None);
    };
    let src = src_handle.path().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        let file = File::open(&src).map_err(|e| e.to_string())?;
        let mut archive = ZipArchive::new(file).map_err(|e| e.to_string())?;
        let prof_bytes = {
            let entry = archive
                .by_name("profile.json")
                .map_err(|_| "压缩包中缺少 profile.json".to_string())?;
            read_zip_entry_capped(entry, "profile.json")?
        };
        let prof_text =
            String::from_utf8(prof_bytes).map_err(|e| format!("profile.json 编码无效：{e}"))?;
        let prof: TargetProfile = serde_json::from_str(&prof_text).map_err(|e| e.to_string())?;
        let saved = save_profile_blocking(&app, prof)?;
        let dir = LinkState::profiles_dir(&app)?.join(&saved.id);
        let tpl_bytes = match archive.by_name("templates/templates.json") {
            Ok(tpl_entry) => Some(read_zip_entry_capped(
                tpl_entry,
                "templates/templates.json",
            )?),
            Err(_) => None,
        };
        if let Some(tpl_bytes) = tpl_bytes {
            let tdir = dir.join("templates");
            crate::download::atomic_write_bytes(&tdir.join("templates.json"), &tpl_bytes)?;
        }
        Ok(Some(ProfileSummaryDto {
            has_templates: dir.join("templates").join("templates.json").is_file(),
            id: saved.id,
            name: saved.name,
            app_name: saved.app_name,
            orientation: saved.orientation,
        }))
    })
    .await
    .map_err(|e| format!("导入方案任务失败：{e}"))?
}

#[tauri::command]
pub async fn link_capture_templates_from_fen(
    app: AppHandle,
    link_state: State<'_, LinkState>,
    profile_id: String,
    fen: String,
    orientation: Orientation,
) -> Result<(), String> {
    let link_state = link_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let snap = link_state
            .last_snapshot()
            .ok_or_else(|| "尚未获取到连线画面帧，请先启动连线".to_string())?;
        let geom = snap
            .geometry
            .or_else(|| BoardLocator::locate(&snap.frame).map(|l| l.geometry))
            .ok_or_else(|| "当前帧未检测到棋盘网格".to_string())?;
        let pos = Position::from_fen(&fen)?;
        let bank = TemplateBank::sample_from_fen(&snap.frame, &geom, orientation, &pos)
            .map_err(|e| e.to_string())?;
        let id = sanitize_id(&profile_id);
        let prof_dir = LinkState::profiles_dir(&app)?.join(&id);
        let tpl_dir = prof_dir.join("templates");
        bank.save_dir(&tpl_dir).map_err(|e| e.to_string())?;

        let mut prof = load_profile(&app, &id).unwrap_or_else(|_| {
            let display_name = if profile_id.trim().is_empty() {
                id.clone()
            } else {
                profile_id.trim().to_string()
            };
            TargetProfile::new(id.clone(), display_name)
        });
        prof.orientation = Some(orientation);
        prof.geometry = Some(geom);
        let _ = save_profile_blocking(&app, prof);

        link_state.save_active_cache_templates(&app, &bank);
        link_state.notify_vision(VisionControlMsg::Templates(bank));
        Ok(())
    })
    .await
    .map_err(|e| format!("采样子棋模板失败：{e}"))?
}

#[tauri::command]
pub async fn link_pick_board_image() -> Result<Option<String>, String> {
    let picked = rfd::AsyncFileDialog::new()
        .add_filter("棋盘图片", &["png", "jpg", "jpeg", "webp", "bmp"])
        .pick_file()
        .await;
    Ok(picked.map(|p| {
        let path = p.path().to_path_buf();
        remember_picked_image_path(path.clone());
        path.display().to_string()
    }))
}

#[tauri::command]
pub async fn link_recognize_image(
    app: AppHandle,
    args: RecognizeImageArgs,
) -> Result<StaticRecognitionResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let frame = if let Some(b64) = args.base64_bytes.as_deref() {
            let trimmed = b64.trim();
            if trimmed.len() > MAX_RECOGNIZE_BASE64_CHARS {
                return Err(format!(
                    "图片 Base64 过大（{} 字符），上限约 16 MiB 解码体积",
                    trimmed.len()
                ));
            }
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(trimmed)
                .map_err(|e| format!("图片 Base64 解码失败：{e}"))?;
            RgbaFrame::from_image_bytes(&bytes).map_err(|e| e.to_string())?
        } else if let Some(p) = args.path.as_deref() {
            let path = PathBuf::from(p);
            if !is_allowed_recognize_path(&path) {
                return Err("仅允许识别通过「选择棋盘图片」对话框选取的文件路径".into());
            }
            RgbaFrame::from_file(&path).map_err(|e| e.to_string())?
        } else {
            return Err("请先选择或粘贴棋盘图片".into());
        };
        ensure_frame_pixel_budget(&frame)?;

        let bank = args
            .profile_id
            .as_deref()
            .and_then(|id| load_profile_templates(&app, id).ok())
            .flatten()
            .or_else(|| load_profile_templates(&app, "default").ok().flatten());
        let (mut active_models, _) = load_active_ai_models_report(&app);
        let side = match args.side_to_move.as_deref() {
            Some("black" | "b") => Color::Black,
            _ => Color::Red,
        };
        if active_models.board_grid.is_some() || active_models.board_locator.is_some() {
            xq_link_vision::recognize_static_image_v2(
                &frame,
                bank.as_ref(),
                active_models.board_locator.as_deref_mut(),
                active_models.board_grid.as_deref_mut(),
                side,
            )
            .map_err(|e| e.to_string())
        } else {
            recognize_static_image_with_ai(
                &frame,
                bank.as_ref(),
                active_models.detector.as_deref_mut(),
                active_models.cell_classifier.as_deref_mut(),
                side,
            )
            .map_err(|e| e.to_string())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn link_export_dataset(
    app: AppHandle,
    link_state: State<'_, LinkState>,
    fen: String,
    orientation: Orientation,
) -> Result<String, String> {
    let link_state = link_state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let snap = link_state
            .last_snapshot()
            .ok_or_else(|| "暂无可用画面帧".to_string())?;
        let geom = snap
            .geometry
            .or_else(|| BoardLocator::locate(&snap.frame).map(|l| l.geometry))
            .ok_or_else(|| "当前画面未识别到棋盘几何".to_string())?;
        let pos = Position::from_fen(&fen)?;
        let dir = LinkState::datasets_dir(&app)?.join("manual_export");
        let stem = format!("manual_{}", now_ms());
        export_sample(
            &dir,
            &stem,
            &snap.frame,
            &pos,
            &geom,
            orientation,
            &AutoLabelMeta {
                source: "screen".to_string(),
                theme: "user_session".to_string(),
                backend: snap.backend,
                device: None,
                lighting: None,
                perspective_deg: 0.0,
            },
        )
        .map_err(|e| e.to_string())?;
        Ok(dir.join(format!("{stem}.png")).display().to_string())
    })
    .await
    .map_err(|e| format!("导出数据集样本失败：{e}"))?
}

#[tauri::command]
pub async fn link_list_books(
    app: AppHandle,
    engine_state: State<'_, Arc<EngineState>>,
) -> Result<Vec<BookSummaryDto>, String> {
    let engine_state = Arc::clone(engine_state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let mut out = Vec::new();
        if let (Some(book), Some(path)) = (
            engine_state
                .builtin_book
                .lock()
                .ok()
                .and_then(|g| g.clone()),
            engine_state
                .builtin_book_file
                .lock()
                .ok()
                .and_then(|g| g.clone()),
        ) {
            let stem = path
                .file_stem()
                .and_then(|s| s.to_str())
                .filter(|s| !s.is_empty())
                .unwrap_or("builtin");
            out.push(BookSummaryDto {
                name: format!("官方内置开局库 ({stem})"),
                path: path.display().to_string(),
                entries: book.len_entries() as u64,
            });
        }
        let dir = LinkState::books_dir(&app)?;
        if dir.exists() {
            let mut user_books = Vec::new();
            for entry in fs::read_dir(&dir).map_err(|e| e.to_string())?.flatten() {
                let p = entry.path();
                if p.is_file()
                    && p.file_name()
                        .and_then(|s| s.to_str())
                        .is_some_and(|n| n.ends_with(".xqbook.sqlite"))
                {
                    if let Ok(book) = xq_book::LocalBook::open(&p) {
                        let entries = book.entry_count().unwrap_or(0);
                        user_books.push(BookSummaryDto {
                            name: book.name().to_string(),
                            path: p.display().to_string(),
                            entries,
                        });
                    }
                }
            }
            user_books.sort_by(|a, b| a.name.cmp(&b.name));
            out.extend(user_books);
        }
        Ok(out)
    })
    .await
    .map_err(|e| format!("读取本地开局库失败：{e}"))?
}

#[tauri::command]
pub async fn link_build_book_from_pgn(
    app: AppHandle,
    book_name: Option<String>,
    max_ply: Option<u32>,
) -> Result<Option<xq_book::BuildStats>, String> {
    let Some(pgn_handle) = rfd::AsyncFileDialog::new()
        .add_filter("PGN 棋谱文件", &["pgn", "txt"])
        .pick_file()
        .await
    else {
        return Ok(None);
    };
    let pgn_path = pgn_handle.path().to_path_buf();
    let name = sanitize_id(
        book_name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("custom_book"),
    );
    let dest = LinkState::books_dir(&app)?.join(format!("{name}.xqbook.sqlite"));
    let cap = max_ply.unwrap_or(20).clamp(4, 60);
    tauri::async_runtime::spawn_blocking(move || {
        let text = fs::read_to_string(&pgn_path).map_err(|e| format!("读取 PGN 失败：{e}"))?;
        let stats = build_from_pgn_text(&text, &dest, cap).map_err(|e| e.to_string())?;
        Ok(Some(stats))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn link_set_preview_enabled(link_state: State<'_, LinkState>, enabled: bool) {
    link_state.set_preview_enabled(enabled);
}

#[cfg(test)]
mod tests {
    use super::{
        chess_window_keyword_rank, effective_board_rank_score, is_excluded_non_board_window,
        normalize_board_probe_score, recommend_board_window, MAX_NORMALIZED_BOARD_SCORE,
        MIN_BOARD_CANDIDATE_SCORE,
    };

    #[test]
    fn excludes_os_and_dev_windows_while_keeping_browsers_and_chess_clients() {
        assert!(is_excluded_non_board_window("桌面", "Finder", 800.0, 600.0));
        assert!(is_excluded_non_board_window(
            "zsh", "Terminal", 900.0, 600.0
        ));
        assert!(is_excluded_non_board_window(
            "xiangqix", "Cursor", 1200.0, 800.0
        ));
        assert!(is_excluded_non_board_window(
            "Main", "Code.exe", 1200.0, 800.0
        ));
        assert!(is_excluded_non_board_window("Tiny", "Chrome", 200.0, 300.0));

        assert!(!is_excluded_non_board_window(
            "天天象棋 - Chrome",
            "Google Chrome",
            1024.0,
            768.0
        ));
        assert!(!is_excluded_non_board_window(
            "Safari", "Safari", 1024.0, 768.0
        ));
        assert!(!is_excluded_non_board_window(
            "微信", "WeChat", 900.0, 700.0
        ));
        assert!(!is_excluded_non_board_window(
            "微信小程序",
            "微信",
            500.0,
            800.0
        ));
        assert!(!is_excluded_non_board_window("QQ象棋", "QQ", 900.0, 700.0));
        assert!(!is_excluded_non_board_window(
            "iPhone Mirroring",
            "iPhone Mirroring",
            420.0,
            820.0
        ));
        assert!(!is_excluded_non_board_window(
            "UnknownChessApp",
            "CustomChessClient",
            800.0,
            600.0
        ));
    }

    #[test]
    fn chess_window_keyword_rank_prioritizes_chess_then_emulators() {
        assert_eq!(chess_window_keyword_rank("天天象棋 - 对局中", "WeChat"), 2);
        assert_eq!(chess_window_keyword_rank("PlayOK Xiangqi", "Chrome"), 2);
        assert_eq!(chess_window_keyword_rank("MuMu模拟器12", "MuMuPlayer"), 1);
        assert_eq!(chess_window_keyword_rank("收件箱", "Mail"), 0);
        assert_eq!(
            chess_window_keyword_rank("象棋仓库功能优化方案 - Google Gemini", "Google Chrome"),
            0
        );
    }

    #[test]
    fn effective_board_rank_breaks_ties_for_chess_window_over_noisy_grid() {
        let chess_eff = effective_board_rank_score(0.52, "天天象棋 - 对局中", "WeChat");
        let grid_eff = effective_board_rank_score(0.45, "季度预算表", "Microsoft Excel");
        assert!(chess_eff > grid_eff);
        assert_eq!(
            recommend_board_window(&[(10, chess_eff), (20, grid_eff)]),
            Some(10)
        );
    }

    #[test]
    fn strong_visual_emulator_still_beats_weak_chess_titled_window() {
        let emu_eff = effective_board_rank_score(0.85, "MuMu模拟器12", "MuMuPlayer");
        let video_eff = effective_board_rank_score(0.42, "象棋绝杀教学 - 哔哩哔哩", "Chrome");
        assert!(emu_eff > video_eff);
        assert_eq!(
            recommend_board_window(&[(1, emu_eff), (2, video_eff)]),
            Some(1)
        );
    }

    #[test]
    fn two_close_chess_windows_still_require_user_confirmation() {
        let a_eff = effective_board_rank_score(0.78, "天天象棋 - 房间1", "WeChat");
        let b_eff = effective_board_rank_score(0.75, "天天象棋 - 房间2", "WeChat");
        assert_eq!(recommend_board_window(&[(1, a_eff), (2, b_eff)]), None);
    }

    #[test]
    fn normalize_board_probe_score_maps_raw_energy_to_unit_confidence() {
        assert_eq!(normalize_board_probe_score(f32::NAN), 0.0);
        assert_eq!(normalize_board_probe_score(-5.0), 0.0);
        assert!(normalize_board_probe_score(10.0) < MIN_BOARD_CANDIDATE_SCORE);
        assert!((normalize_board_probe_score(22.0) - MIN_BOARD_CANDIDATE_SCORE).abs() < 1e-5);
        let mid = normalize_board_probe_score(40.26);
        assert!(mid > 0.50 && mid < 0.65, "unexpected mid score: {mid}");
        let strong = normalize_board_probe_score(80.0);
        let extreme = normalize_board_probe_score(500.0);
        assert!(strong > mid && strong < 0.90);
        assert!(extreme > strong && extreme <= MAX_NORMALIZED_BOARD_SCORE);
    }

    #[test]
    fn summarize_link_sessions_dir_reads_latest_session_and_dedups_warnings() {
        let base = std::env::temp_dir().join(format!(
            "xiangqix_diag_summary_{}_{}",
            std::process::id(),
            super::now_ms()
        ));
        let s1 = base.join("s_1000");
        let s2 = base.join("s_2000");
        std::fs::create_dir_all(&s1).unwrap();
        std::fs::create_dir_all(&s2).unwrap();
        std::fs::write(
            s2.join("events.jsonl"),
            concat!(
                r#"{"ts_ms":2001,"type":"position_confirmed"}"#,
                "
",
                r#"{"ts_ms":2002,"type":"action_planned","uci":"h2e2"}"#,
                "
",
                r#"{"ts_ms":2003,"type":"warning","message":"目标窗口未置顶"}"#,
                "
",
                r#"{"ts_ms":2004,"type":"warning","message":"目标窗口未置顶"}"#,
                "
",
                r#"{"ts_ms":2005,"type":"state_changed","state":"paused","reason":"连线已暂停"}"#,
                "
"
            ),
        )
        .unwrap();
        std::fs::write(
            s2.join("diag.jsonl"),
            r#"{"ts_ms":2004,"type":"diagnostics","fps":6,"latency_p95_ms":207,"confidence_pct":100,"recognizer":"template"}"#,
        )
        .unwrap();

        let summary = super::summarize_link_sessions_dir(&base, 20);
        assert_eq!(summary.session_id.as_deref(), Some("s_2000"));
        assert_eq!(summary.session_count, 2);
        assert_eq!(summary.position_confirmed_count, 1);
        assert_eq!(summary.action_planned_count, 1);
        assert_eq!(summary.warning_count, 2);
        assert_eq!(summary.last_state.as_deref(), Some("paused"));
        assert_eq!(summary.last_confidence_pct, Some(100));
        assert_eq!(summary.last_fps, Some(6));
        assert_eq!(summary.last_latency_p95_ms, Some(207));
        assert_eq!(summary.last_recognizer.as_deref(), Some("template"));
        assert_eq!(summary.recent_issues.len(), 2);
        assert_eq!(summary.recent_issues[0].kind, "warning");
        assert_eq!(summary.recent_issues[0].count, 2);
        assert_eq!(summary.recent_issues[1].kind, "paused");

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn reject_ipc_replay_spec_blocks_replay_and_allows_live_sources() {
        let replay = xq_link_capture::SourceSpec::Replay(std::path::PathBuf::from("/etc"));
        assert!(super::reject_ipc_replay_spec(&replay).is_err());

        let monitor = xq_link_capture::SourceSpec::Monitor(0);
        assert!(super::reject_ipc_replay_spec(&monitor).is_ok());
    }
}
