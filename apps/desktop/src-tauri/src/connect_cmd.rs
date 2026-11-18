//! In-process connect session for the desktop shell.
//! Windows + `win32-capture`: real HWND capture / click. Otherwise MockCapture.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::{
    ipc::{Channel, Response},
    AppHandle, State,
};
use xq_connect_win::{
    allocate_user_scheme_dir, builtin_platforms, classify_gray_frame,
    classify_image_gray_with_scheme, count_pieces, decode_image_bytes, default_user_schemes_root,
    delete_scheme_dir, detect_connect_targets, detect_host_capabilities, evaluate_scheme_health,
    export_scheme_zip, filter_windows_for_platform, find_platform_windows, geometry_from_a0_i9,
    import_scheme_zip, infer_opening_from_grid, list_scheme_dirs, list_top_windows,
    load_scheme_pack, origin_from_a0_center, pick_lbutton_edge, platform_by_id,
    resolve_or_estimate_geometry, save_manifest, screen_to_client_xy, window_info_for_hwnd,
    BoardGeometry, ClassifyImageResult, ConnectCapabilityReport, ConnectEvent, ConnectSchemeMeta,
    ConnectSession, DynCapture, GrayImage, MockBoardInput, MockCapture, MoveGesture, PickPoll,
    SchemeHealthLevel, SchemeHealthReport, SchemeManifest, Template, Win32BoardInput, Win32Capture,
    WindowInfo,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PickMode {
    None,
    Window,
    Origin,
    /// Second corner for unequal cell width/height (i9 車).
    OriginI9,
}

struct PickArmed {
    mode: PickMode,
    /// Wait until LBUTTON is released before accepting the next press (edge).
    wait_release: bool,
    cell_w: u32,
    cell_h: u32,
    a0_cx: Option<u32>,
    a0_cy: Option<u32>,
}

#[derive(Clone)]
pub struct ConnectState {
    pub session: Arc<Mutex<Option<ConnectSession<DynCapture>>>>,
    pub schemes_root: Arc<Mutex<PathBuf>>,
    pub user_schemes_root: Arc<Mutex<PathBuf>>,
    pub capture_mode: Arc<Mutex<String>>,
    pub subscribe_gen: Arc<AtomicU64>,
    pick: Arc<Mutex<PickArmed>>,
}

impl Default for ConnectState {
    fn default() -> Self {
        Self {
            session: Arc::new(Mutex::new(None)),
            schemes_root: Arc::new(Mutex::new(xq_connect_win::default_schemes_root())),
            user_schemes_root: Arc::new(Mutex::new(default_user_schemes_root())),
            capture_mode: Arc::new(Mutex::new("mock".into())),
            subscribe_gen: Arc::new(AtomicU64::new(0)),
            pick: Arc::new(Mutex::new(PickArmed {
                mode: PickMode::None,
                wait_release: false,
                cell_w: 32,
                cell_h: 32,
                a0_cx: None,
                a0_cy: None,
            })),
        }
    }
}

fn win32_enabled() -> bool {
    cfg!(all(feature = "win32-capture", target_os = "windows"))
}

fn ensure_session(state: &ConnectState) -> Result<(), String> {
    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    if guard.is_none() {
        let mut frame = GrayImage::new(288, 320, 16);
        let geo = BoardGeometry {
            origin_x: 0,
            origin_y: 0,
            cell_w: 32,
            cell_h: 32,
        };
        let (cx, cy) = geo.cell_center(0, 0);
        frame.stamp_rect(cx.saturating_sub(1), cy.saturating_sub(1), 3, 3, 200);
        let mut session = ConnectSession::new(DynCapture::Mock(MockCapture { frame }));
        session.calibrate(geo);
        session.templates.push(Template {
            id: "R".into(),
            piece: 'R',
            image: GrayImage::new(3, 3, 200),
        });
        session.set_input(Some(Box::new(MockBoardInput::default())));
        *guard = Some(session);
        let mut mode = state.capture_mode.lock().map_err(|e| e.to_string())?;
        *mode = "mock".into();
    }
    Ok(())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformDto {
    pub id: String,
    pub display_name: String,
    pub default_scheme_dir: String,
    pub default_cell: Option<u32>,
    pub assume_animation: bool,
    pub experimental: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowDto {
    pub hwnd: usize,
    pub title: String,
    pub class_name: String,
    pub pid: u32,
    pub exe_name: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoDetectDto {
    pub hwnd: Option<usize>,
    pub windows: Vec<WindowDto>,
    pub message: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickResultDto {
    /// idle | cancelled | picked | error | waiting
    pub status: String,
    pub hwnd: Option<usize>,
    pub title: Option<String>,
    pub origin_x: Option<u32>,
    pub origin_y: Option<u32>,
    pub message: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemeDto {
    pub name: String,
    pub platform: String,
    pub path: String,
    pub health_level: Option<String>,
    pub health_message: Option<String>,
    pub lock_client_size: bool,
    pub move_gesture: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectTargetDto {
    pub platform_id: String,
    pub platform_name: String,
    pub hwnd: usize,
    pub title: String,
    pub exe_name: String,
    pub experimental: bool,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemeHealthDto {
    pub level: String,
    pub message: String,
    pub piece_count: u32,
    pub template_count: u32,
    pub reasons: Vec<String>,
    pub opening_kind: Option<String>,
    pub opening_message: Option<String>,
    pub side_to_move: Option<String>,
}

fn health_level_str(l: SchemeHealthLevel) -> String {
    match l {
        SchemeHealthLevel::Ok => "ok".into(),
        SchemeHealthLevel::Warn => "warn".into(),
        SchemeHealthLevel::Fail => "fail".into(),
    }
}

fn health_to_dto(h: &SchemeHealthReport) -> SchemeHealthDto {
    SchemeHealthDto {
        level: health_level_str(h.level),
        message: h.message.clone(),
        piece_count: h.piece_count,
        template_count: h.template_count,
        reasons: h.reasons.clone(),
        opening_kind: None,
        opening_message: None,
        side_to_move: None,
    }
}

fn scheme_to_dto(dir: &std::path::Path, loaded: &xq_connect_win::LoadedScheme) -> SchemeDto {
    SchemeDto {
        name: loaded.manifest.name.clone(),
        platform: loaded.manifest.platform.clone(),
        path: dir.to_string_lossy().into_owned(),
        health_level: loaded
            .manifest
            .last_health
            .as_ref()
            .map(|h| health_level_str(h.level)),
        health_message: loaded
            .manifest
            .last_health
            .as_ref()
            .map(|h| h.message.clone()),
        lock_client_size: loaded.manifest.lock_client_size,
        move_gesture: match loaded.manifest.move_gesture {
            MoveGesture::Click => "click".into(),
            MoveGesture::Drag => "drag".into(),
        },
    }
}

#[derive(Deserialize)]
pub struct ConnectSchemeArgs {
    pub name: String,
    pub platform: Option<String>,
    pub templates_dir: Option<String>,
}

#[derive(Deserialize)]
pub struct ConnectCalibrateArgs {
    pub origin_x: u32,
    pub origin_y: u32,
    pub cell_w: u32,
    pub cell_h: u32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectAutoSetupArgs {
    pub name: Option<String>,
    pub platform: Option<String>,
    pub hint_cell: Option<u32>,
    /// When true, skip geometry estimate and use session.geometry (rook fallback).
    pub use_calibrated_geo: Option<bool>,
    pub lock_client_size: Option<bool>,
    pub move_gesture: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoSetupDto {
    pub scheme: SchemeDto,
    pub origin_x: u32,
    pub origin_y: u32,
    pub cell_w: u32,
    pub cell_h: u32,
    pub match_score: u32,
    pub health_level: String,
    pub health_message: String,
    pub opening_kind: String,
    pub opening_message: String,
    pub side_to_move: String,
}

fn platform_short_label(platform: &str) -> String {
    platform_by_id(platform)
        .map(|p| {
            let d = p.display_name;
            let cut = d.find([' ', '(', '（']).unwrap_or(d.len()).max(1);
            d[..cut].to_string()
        })
        .unwrap_or_else(|| platform.to_string())
}

#[derive(Deserialize)]
pub struct ConnectAttachArgs {
    pub hwnd: usize,
}

#[derive(Deserialize)]
pub struct ConnectPlayArgs {
    pub uci: String,
}

#[derive(Deserialize)]
pub struct ConnectSampleArgs {
    pub save: Option<bool>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectClassifyImageArgs {
    /// Absolute path to a board screenshot (PNG/JPEG/WebP/BMP).
    pub path: Option<String>,
    /// Raw image bytes as standard base64 (clipboard / in-memory).
    pub image_base64: Option<String>,
    /// Platform id under schemes root (`tiantian_pc` / `jj_pc` / `custom`).
    pub platform: Option<String>,
    pub side: Option<String>,
    pub origin_x: Option<u32>,
    pub origin_y: Option<u32>,
    pub cell: Option<u32>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassifyImageDto {
    pub fen: String,
    pub piece_count: u32,
    pub empty_count: u32,
    /// 0–100 when derivable from template SAD; absent → UI shows no percent.
    pub confidence: Option<u8>,
    pub origin_x: u32,
    pub origin_y: u32,
    pub cell_w: u32,
    pub cell_h: u32,
}

impl From<ClassifyImageResult> for ClassifyImageDto {
    fn from(r: ClassifyImageResult) -> Self {
        Self {
            fen: r.fen,
            piece_count: r.piece_count,
            empty_count: r.empty_count,
            confidence: r.confidence,
            origin_x: r.origin_x,
            origin_y: r.origin_y,
            cell_w: r.cell_w,
            cell_h: r.cell_h,
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectEventDto {
    pub kind: String,
    pub fen: Option<String>,
    pub uci: Option<String>,
    pub message: Option<String>,
}

fn to_dto(ev: ConnectEvent) -> ConnectEventDto {
    match ev {
        ConnectEvent::BoardFen { fen } => ConnectEventDto {
            kind: "boardFen".into(),
            fen: Some(fen),
            uci: None,
            message: None,
        },
        ConnectEvent::MoveUci { uci } => ConnectEventDto {
            kind: "moveUci".into(),
            fen: None,
            uci: Some(uci),
            message: None,
        },
        ConnectEvent::Status { message } => ConnectEventDto {
            kind: "status".into(),
            fen: None,
            uci: None,
            message: Some(message),
        },
        ConnectEvent::Error { message } => ConnectEventDto {
            kind: "error".into(),
            fen: None,
            uci: None,
            message: Some(message),
        },
    }
}

fn window_to_dto(w: WindowInfo) -> WindowDto {
    WindowDto {
        hwnd: w.hwnd,
        title: w.title,
        class_name: w.class_name,
        pid: w.pid,
        exe_name: w.exe_name,
    }
}

fn attach_hwnd(state: &ConnectState, hwnd: usize) -> Result<String, String> {
    ensure_session(state)?;
    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    let session = guard.as_mut().ok_or("no session")?;
    session.hwnd = Some(hwnd);

    let title = window_info_for_hwnd(hwnd)
        .map(|w| w.title)
        .filter(|t| !t.is_empty())
        .unwrap_or_else(|| format!("HWND {hwnd:#x}"));

    if win32_enabled() {
        session.set_capture(DynCapture::Win32(Win32Capture::from_hwnd(hwnd)));
        session.set_input(Some(Box::new(Win32BoardInput { hwnd })));
        session.antishade = true;
        session.forbid_minimized = true;
        let mut mode = state.capture_mode.lock().map_err(|e| e.to_string())?;
        *mode = "win32".into();
        Ok(format!("已附加「{title}」({hwnd:#x}) · Win32 截窗"))
    } else {
        session.set_input(Some(Box::new(MockBoardInput::default())));
        let mut mode = state.capture_mode.lock().map_err(|e| e.to_string())?;
        *mode = "mock".into();
        Ok(format!("已记录「{title}」({hwnd:#x}) · 当前为 MockCapture"))
    }
}

#[tauri::command]
pub fn connect_get_capabilities() -> ConnectCapabilityReport {
    detect_host_capabilities()
}

#[tauri::command]
pub fn connect_list_platforms() -> Vec<PlatformDto> {
    builtin_platforms()
        .into_iter()
        .map(|p| PlatformDto {
            id: p.id,
            display_name: p.display_name,
            default_scheme_dir: p.default_scheme_dir,
            default_cell: p.default_cell,
            assume_animation: p.assume_animation,
            experimental: p.experimental,
        })
        .collect()
}

#[tauri::command]
pub fn connect_list_windows(
    state: State<'_, ConnectState>,
    platform: Option<String>,
) -> Result<Vec<WindowDto>, String> {
    let _ = ensure_session(&state);
    let wins = list_top_windows()?;
    let filtered = if let Some(id) = platform.as_deref() {
        if let Some(desc) = platform_by_id(id) {
            filter_windows_for_platform(&wins, &desc)
        } else {
            wins
        }
    } else {
        wins
    };
    Ok(filtered.into_iter().map(window_to_dto).collect())
}

#[tauri::command]
pub fn connect_list_schemes(state: State<'_, ConnectState>) -> Result<Vec<SchemeDto>, String> {
    let root = state
        .schemes_root
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    let mut out = Vec::new();
    for dir in list_scheme_dirs(&root) {
        if let Ok(loaded) = load_scheme_pack(&dir) {
            out.push(scheme_to_dto(&dir, &loaded));
        } else {
            out.push(SchemeDto {
                name: dir
                    .file_name()
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_else(|| dir.to_string_lossy().into_owned()),
                platform: String::new(),
                path: dir.to_string_lossy().into_owned(),
                health_level: None,
                health_message: None,
                lock_client_size: false,
                move_gesture: "click".into(),
            });
        }
    }
    Ok(out)
}

#[tauri::command]
pub fn connect_attach_window(
    state: State<'_, ConnectState>,
    args: ConnectAttachArgs,
) -> Result<String, String> {
    attach_hwnd(&state, args.hwnd)
}

#[tauri::command]
pub fn connect_auto_detect(
    state: State<'_, ConnectState>,
    platform: String,
) -> Result<AutoDetectDto, String> {
    let _ = ensure_session(&state);
    let Some(desc) = platform_by_id(&platform) else {
        return Ok(AutoDetectDto {
            hwnd: None,
            windows: vec![],
            message: format!("未知平台 {platform}"),
        });
    };
    let wins = find_platform_windows(&desc)?;
    let dtos: Vec<_> = wins.iter().cloned().map(window_to_dto).collect();
    match wins.len() {
        0 => Ok(AutoDetectDto {
            hwnd: None,
            windows: dtos,
            message: "未检测到客户端，请点选目标棋盘或检查是否已启动".into(),
        }),
        1 => {
            let hwnd = wins[0].hwnd;
            let msg = attach_hwnd(&state, hwnd)?;
            Ok(AutoDetectDto {
                hwnd: Some(hwnd),
                windows: dtos,
                message: msg,
            })
        }
        _ => Ok(AutoDetectDto {
            hwnd: None,
            windows: dtos,
            message: format!("检测到 {} 个窗口，请在列表中选择或点选棋盘", wins.len()),
        }),
    }
}

#[tauri::command]
pub fn connect_arm_pick_window(state: State<'_, ConnectState>) -> Result<String, String> {
    if !win32_enabled() {
        return Err("点选目标窗仅在 Windows + win32-capture 可用".into());
    }
    let mut pick = state.pick.lock().map_err(|e| e.to_string())?;
    pick.mode = PickMode::Window;
    pick.wait_release = true;
    Ok("请左键点击目标棋盘任意位置（右键/Esc 取消）".into())
}

#[tauri::command]
pub fn connect_arm_pick_origin(
    state: State<'_, ConnectState>,
    cell: Option<u32>,
) -> Result<String, String> {
    if !win32_enabled() {
        return Err("点选标定仅在 Windows + win32-capture 可用".into());
    }
    let cell = cell.unwrap_or(32).max(1);
    let mut pick = state.pick.lock().map_err(|e| e.to_string())?;
    pick.mode = PickMode::Origin;
    pick.wait_release = true;
    pick.cell_w = cell;
    pick.cell_h = cell;
    pick.a0_cx = None;
    pick.a0_cy = None;
    Ok("请左键点击棋盘左下角「車」中心（右键/Esc 取消）".into())
}

#[tauri::command]
pub fn connect_arm_pick_dual_origin(state: State<'_, ConnectState>) -> Result<String, String> {
    if !win32_enabled() {
        return Err("点选标定仅在 Windows + win32-capture 可用".into());
    }
    let mut pick = state.pick.lock().map_err(|e| e.to_string())?;
    pick.mode = PickMode::Origin;
    pick.wait_release = true;
    pick.a0_cx = None;
    pick.a0_cy = None;
    // Sentinel: cell_w == 0 means dual-corner flow.
    pick.cell_w = 0;
    pick.cell_h = 0;
    Ok("双角标定：先点左下角紅車中心，再点右上角黑車中心".into())
}

#[tauri::command]
pub fn connect_cancel_pick(state: State<'_, ConnectState>) -> Result<(), String> {
    let mut pick = state.pick.lock().map_err(|e| e.to_string())?;
    pick.mode = PickMode::None;
    pick.wait_release = false;
    Ok(())
}

#[tauri::command]
pub fn connect_poll_pick(state: State<'_, ConnectState>) -> Result<PickResultDto, String> {
    let mut pick = state.pick.lock().map_err(|e| e.to_string())?;
    if pick.mode == PickMode::None {
        return Ok(PickResultDto {
            status: "idle".into(),
            hwnd: None,
            title: None,
            origin_x: None,
            origin_y: None,
            message: None,
        });
    }

    if pick.wait_release {
        match pick_lbutton_edge() {
            PickPoll::Picked { .. } => {
                // Still holding from the arm click — wait for release.
                return Ok(PickResultDto {
                    status: "waiting".into(),
                    hwnd: None,
                    title: None,
                    origin_x: None,
                    origin_y: None,
                    message: Some("请松开鼠标后点击目标".into()),
                });
            }
            PickPoll::Cancelled => {
                pick.mode = PickMode::None;
                pick.wait_release = false;
                return Ok(PickResultDto {
                    status: "cancelled".into(),
                    hwnd: None,
                    title: None,
                    origin_x: None,
                    origin_y: None,
                    message: Some("已取消点选".into()),
                });
            }
            PickPoll::Idle => {
                pick.wait_release = false;
            }
            PickPoll::Error(e) => {
                pick.mode = PickMode::None;
                pick.wait_release = false;
                return Ok(PickResultDto {
                    status: "error".into(),
                    hwnd: None,
                    title: None,
                    origin_x: None,
                    origin_y: None,
                    message: Some(e),
                });
            }
        }
        return Ok(PickResultDto {
            status: "waiting".into(),
            hwnd: None,
            title: None,
            origin_x: None,
            origin_y: None,
            message: Some("等待点击…".into()),
        });
    }

    let mode = pick.mode;
    let cell_w = pick.cell_w;
    let cell_h = pick.cell_h;
    drop(pick);

    match pick_lbutton_edge() {
        PickPoll::Idle => Ok(PickResultDto {
            status: "waiting".into(),
            hwnd: None,
            title: None,
            origin_x: None,
            origin_y: None,
            message: Some("等待点击…".into()),
        }),
        PickPoll::Cancelled => {
            let mut pick = state.pick.lock().map_err(|e| e.to_string())?;
            pick.mode = PickMode::None;
            Ok(PickResultDto {
                status: "cancelled".into(),
                hwnd: None,
                title: None,
                origin_x: None,
                origin_y: None,
                message: Some("已取消点选".into()),
            })
        }
        PickPoll::Error(e) => {
            let mut pick = state.pick.lock().map_err(|e| e.to_string())?;
            pick.mode = PickMode::None;
            Ok(PickResultDto {
                status: "error".into(),
                hwnd: None,
                title: None,
                origin_x: None,
                origin_y: None,
                message: Some(e),
            })
        }
        PickPoll::Picked {
            hwnd,
            screen_x,
            screen_y,
        } => {
            let mut pick = state.pick.lock().map_err(|e| e.to_string())?;
            pick.mode = PickMode::None;
            pick.wait_release = true; // consume until release so we don't re-fire
            drop(pick);

            match mode {
                PickMode::Window => {
                    let msg = attach_hwnd(&state, hwnd)?;
                    let title = window_info_for_hwnd(hwnd).map(|w| w.title);
                    Ok(PickResultDto {
                        status: "picked".into(),
                        hwnd: Some(hwnd),
                        title,
                        origin_x: None,
                        origin_y: None,
                        message: Some(msg),
                    })
                }
                PickMode::Origin | PickMode::OriginI9 => {
                    ensure_session(&state)?;
                    let session_hwnd = {
                        let guard = state.session.lock().map_err(|e| e.to_string())?;
                        guard.as_ref().and_then(|s| s.hwnd)
                    };
                    let target = session_hwnd.unwrap_or(hwnd);
                    if session_hwnd.is_none() {
                        let _ = attach_hwnd(&state, hwnd)?;
                    }
                    let (cx, cy) = screen_to_client_xy(target, screen_x, screen_y)?;
                    if cx < 0 || cy < 0 {
                        return Ok(PickResultDto {
                            status: "error".into(),
                            hwnd: Some(target),
                            title: None,
                            origin_x: None,
                            origin_y: None,
                            message: Some("点击不在目标窗口客户区内".into()),
                        });
                    }
                    let cx = cx as u32;
                    let cy = cy as u32;

                    let mut pick = state.pick.lock().map_err(|e| e.to_string())?;
                    // Dual arm sets cell_w=0 as sentinel; OriginI9 is the second click.
                    let is_dual = pick.cell_w == 0 || mode == PickMode::OriginI9;
                    if is_dual && pick.a0_cx.is_none() {
                        pick.a0_cx = Some(cx);
                        pick.a0_cy = Some(cy);
                        pick.mode = PickMode::OriginI9;
                        pick.wait_release = true;
                        return Ok(PickResultDto {
                            status: "waiting".into(),
                            hwnd: Some(target),
                            title: window_info_for_hwnd(target).map(|w| w.title),
                            origin_x: None,
                            origin_y: None,
                            message: Some("已记下左下角，请再点右上角黑車中心".into()),
                        });
                    }
                    if is_dual {
                        let a0x = pick.a0_cx.unwrap_or(cx);
                        let a0y = pick.a0_cy.unwrap_or(cy);
                        pick.mode = PickMode::None;
                        pick.a0_cx = None;
                        pick.a0_cy = None;
                        drop(pick);
                        let geo = geometry_from_a0_i9(a0x, a0y, cx, cy)?;
                        {
                            let mut guard = state.session.lock().map_err(|e| e.to_string())?;
                            let session = guard.as_mut().ok_or("no session")?;
                            session.calibrate(geo);
                        }
                        return Ok(PickResultDto {
                            status: "picked".into(),
                            hwnd: Some(target),
                            title: window_info_for_hwnd(target).map(|w| w.title),
                            origin_x: Some(geo.origin_x),
                            origin_y: Some(geo.origin_y),
                            message: Some(format!(
                                "双角已标定 ({},{}) · 格 {}×{}",
                                geo.origin_x, geo.origin_y, geo.cell_w, geo.cell_h
                            )),
                        });
                    }
                    drop(pick);
                    let (ox, oy) = origin_from_a0_center(cx, cy, cell_w, cell_h);
                    {
                        let mut guard = state.session.lock().map_err(|e| e.to_string())?;
                        let session = guard.as_mut().ok_or("no session")?;
                        session.calibrate(BoardGeometry {
                            origin_x: ox,
                            origin_y: oy,
                            cell_w,
                            cell_h,
                        });
                    }
                    Ok(PickResultDto {
                        status: "picked".into(),
                        hwnd: Some(target),
                        title: window_info_for_hwnd(target).map(|w| w.title),
                        origin_x: Some(ox),
                        origin_y: Some(oy),
                        message: Some(format!("已标定原点 ({ox},{oy}) · 格宽 {cell_w}")),
                    })
                }
                PickMode::None => Ok(PickResultDto {
                    status: "idle".into(),
                    hwnd: None,
                    title: None,
                    origin_x: None,
                    origin_y: None,
                    message: None,
                }),
            }
        }
    }
}

#[tauri::command]
pub fn connect_select_scheme(
    state: State<'_, ConnectState>,
    args: ConnectSchemeArgs,
) -> Result<(), String> {
    ensure_session(&state)?;
    let root = state
        .schemes_root
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    let platform = args.platform.unwrap_or_else(|| "custom".into());

    let dir = if let Some(td) = args.templates_dir.filter(|s| !s.is_empty() && s != ".") {
        PathBuf::from(td)
    } else if let Some(desc) = platform_by_id(&platform) {
        root.join(&desc.default_scheme_dir)
    } else {
        root.join(&args.name)
    };

    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    let session = guard.as_mut().ok_or("no session")?;

    if dir.join("manifest.json").is_file() {
        session.load_scheme_dir(&dir)?;
    } else {
        session.select_scheme(ConnectSchemeMeta {
            name: args.name,
            platform,
            templates_dir: dir.to_string_lossy().into_owned(),
        });
        // Keep demo templates if pack empty (dev / first run).
    }
    Ok(())
}

#[tauri::command]
pub fn connect_calibrate(
    state: State<'_, ConnectState>,
    args: ConnectCalibrateArgs,
) -> Result<(), String> {
    ensure_session(&state)?;
    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    let session = guard.as_mut().ok_or("no session")?;
    session.calibrate(BoardGeometry {
        origin_x: args.origin_x,
        origin_y: args.origin_y,
        cell_w: args.cell_w.max(1),
        cell_h: args.cell_h.max(1),
    });
    Ok(())
}

/// Capture → estimate board geometry → sample start templates → save user scheme.
#[tauri::command]
pub async fn connect_auto_setup(
    state: State<'_, ConnectState>,
    args: ConnectAutoSetupArgs,
) -> Result<AutoSetupDto, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        ensure_session(&state)?;
        let user_root = state
            .user_schemes_root
            .lock()
            .map_err(|e| e.to_string())?
            .clone();

        let mut guard = state.session.lock().map_err(|e| e.to_string())?;
        let session = guard.as_mut().ok_or("no session")?;

        let platform = args
            .platform
            .filter(|s| !s.is_empty())
            .or_else(|| session.scheme.as_ref().map(|s| s.platform.clone()))
            .unwrap_or_else(|| "custom".into());
        let hint = args
            .hint_cell
            .or_else(|| platform_by_id(&platform).and_then(|p| p.default_cell))
            .unwrap_or(32)
            .max(12);

        if let Some(lock) = args.lock_client_size {
            session.lock_client_size = lock;
        }
        if let Some(g) = args.move_gesture.as_deref() {
            session.move_gesture = match g {
                "drag" => MoveGesture::Drag,
                _ => MoveGesture::Click,
            };
        }

        let known_geo = if args.use_calibrated_geo.unwrap_or(false) {
            Some(
                session
                    .geometry
                    .ok_or_else(|| "请先点左下角红車完成定位".to_string())?,
            )
        } else {
            None
        };

        // Peek one frame for auto-naming (auto_setup captures again).
        let peek = session.capture_frame()?;
        let name = args
            .name
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| {
                format!(
                    "{}-{}x{}",
                    platform_short_label(&platform),
                    peek.width,
                    peek.height
                )
            });
        let dir = allocate_user_scheme_dir(&user_root, &name)?;

        let result = session.auto_setup(&dir, &name, &platform, hint, known_geo)?;
        let loaded = load_scheme_pack(&dir)?;
        Ok(AutoSetupDto {
            scheme: scheme_to_dto(&dir, &loaded),
            origin_x: result.origin_x,
            origin_y: result.origin_y,
            cell_w: result.cell_w,
            cell_h: result.cell_h,
            match_score: result.match_score,
            health_level: result.health_level,
            health_message: result.health_message,
            opening_kind: result.opening_kind,
            opening_message: result.opening_message,
            side_to_move: result.side_to_move,
        })
    })
    .await
    .map_err(|e| format!("自动校准任务失败：{e}"))?
}

#[tauri::command]
pub fn connect_start(state: State<'_, ConnectState>) -> Result<String, String> {
    ensure_session(&state)?;
    let mode = state
        .capture_mode
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    let session = guard.as_mut().ok_or("no session")?;
    session.start()?;
    Ok(format!("started · capture={mode}"))
}

#[tauri::command]
pub fn connect_stop(state: State<'_, ConnectState>) -> Result<(), String> {
    state.subscribe_gen.fetch_add(1, Ordering::SeqCst);
    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    if let Some(session) = guard.as_mut() {
        session.stop();
    }
    Ok(())
}

#[tauri::command]
pub fn connect_subscribe_events(
    state: State<'_, ConnectState>,
    on_event: Channel<Vec<ConnectEventDto>>,
) -> Result<u64, String> {
    ensure_session(&state)?;
    let my_gen = state.subscribe_gen.fetch_add(1, Ordering::SeqCst) + 1;
    let state_bg = state.inner().clone();
    std::thread::spawn(move || loop {
        if state_bg.subscribe_gen.load(Ordering::SeqCst) != my_gen {
            break;
        }
        let (active, sleep_ms, batch): (bool, u64, Vec<ConnectEventDto>) = {
            let Ok(mut guard) = state_bg.session.lock() else {
                break;
            };
            let Some(session) = guard.as_mut() else {
                break;
            };
            if !session.active {
                (false, 200, Vec::new())
            } else {
                let events: Vec<ConnectEventDto> = session.poll().into_iter().map(to_dto).collect();
                (true, session.mintime_ms, events)
            }
        };
        if !active || state_bg.subscribe_gen.load(Ordering::SeqCst) != my_gen {
            break;
        }
        if !batch.is_empty() && on_event.send(batch).is_err() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(sleep_ms.clamp(120, 500)));
    });
    Ok(my_gen)
}

#[tauri::command]
pub async fn connect_poll(state: State<'_, ConnectState>) -> Result<Vec<ConnectEventDto>, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        ensure_session(&state)?;
        let mut guard = state.session.lock().map_err(|e| e.to_string())?;
        let session = guard.as_mut().ok_or("no session")?;
        Ok(session.poll().into_iter().map(to_dto).collect())
    })
    .await
    .map_err(|e| format!("连线轮询任务失败：{e}"))?
}

#[tauri::command]
pub async fn connect_play_move(
    state: State<'_, ConnectState>,
    args: ConnectPlayArgs,
) -> Result<(), String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        ensure_session(&state)?;
        let mut guard = state.session.lock().map_err(|e| e.to_string())?;
        let session = guard.as_mut().ok_or("no session")?;
        session.play_uci(&args.uci)
    })
    .await
    .map_err(|e| format!("连线代走任务失败：{e}"))?
}

#[tauri::command]
pub fn connect_set_click_interval(state: State<'_, ConnectState>, ms: u64) -> Result<(), String> {
    ensure_session(&state)?;
    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    let session = guard.as_mut().ok_or("no session")?;
    session.click_interval_ms = ms.clamp(50, 2000);
    Ok(())
}

#[tauri::command]
pub fn connect_set_side(state: State<'_, ConnectState>, side: String) -> Result<(), String> {
    ensure_session(&state)?;
    let ch = side
        .chars()
        .next()
        .filter(|c| *c == 'w' || *c == 'b')
        .ok_or_else(|| "side must be \"w\" or \"b\"".to_string())?;
    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    let session = guard.as_mut().ok_or("no session")?;
    session.set_side_to_move(ch)
}

#[tauri::command]
pub fn connect_sample_templates(
    state: State<'_, ConnectState>,
    args: ConnectSampleArgs,
) -> Result<usize, String> {
    ensure_session(&state)?;
    let root = state
        .schemes_root
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    let session = guard.as_mut().ok_or("no session")?;
    let save_dir = if args.save.unwrap_or(true) {
        let platform = session
            .scheme
            .as_ref()
            .map(|s| s.platform.as_str())
            .unwrap_or("custom");
        let dir = if let Some(desc) = platform_by_id(platform) {
            root.join(&desc.default_scheme_dir)
        } else {
            root.join(platform)
        };
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        Some(dir)
    } else {
        None
    };
    let n = session.sample_start_templates(save_dir.as_deref())?;
    Ok(n)
}

#[tauri::command]
pub fn connect_capture_mode(state: State<'_, ConnectState>) -> Result<String, String> {
    Ok(state
        .capture_mode
        .lock()
        .map_err(|e| e.to_string())?
        .clone())
}

#[tauri::command]
pub fn connect_schemes_root(state: State<'_, ConnectState>) -> Result<String, String> {
    Ok(state
        .schemes_root
        .lock()
        .map_err(|e| e.to_string())?
        .to_string_lossy()
        .into_owned())
}

#[tauri::command]
pub fn connect_pick_board_image() -> Result<Option<String>, String> {
    let picked = rfd::FileDialog::new()
        .set_title("选择棋盘截图")
        .add_filter("图片", &["png", "jpg", "jpeg", "webp", "bmp"])
        .pick_file();
    Ok(picked.map(|p| p.display().to_string()))
}

fn resolve_platform_id(state: &ConnectState, platform: Option<&str>) -> String {
    if let Some(p) = platform.map(str::trim).filter(|s| !s.is_empty()) {
        return p.to_string();
    }
    let guard = state.session.lock().ok();
    guard
        .as_ref()
        .and_then(|g| g.as_ref())
        .and_then(|s| s.scheme.as_ref())
        .map(|s| s.platform.clone())
        .unwrap_or_else(|| "custom".into())
}

fn classify_with_loaded_pack(
    frame: &GrayImage,
    loaded: &xq_connect_win::LoadedScheme,
    side: char,
    geometry_override: Option<BoardGeometry>,
    default_cell: u32,
) -> Result<ClassifyImageDto, String> {
    let geo = resolve_or_estimate_geometry(
        frame,
        loaded.geometry.as_ref(),
        geometry_override.as_ref(),
        default_cell,
    )?;
    let result = classify_gray_frame(frame, &loaded.templates, &geo, side, 80, 2)?;
    Ok(result.into())
}

fn classify_image_inner(
    state: &ConnectState,
    args: ConnectClassifyImageArgs,
) -> Result<ClassifyImageDto, String> {
    let side = args
        .side
        .as_deref()
        .and_then(|s| s.chars().next())
        .filter(|c| *c == 'w' || *c == 'b')
        .unwrap_or('w');
    let platform = resolve_platform_id(state, args.platform.as_deref());
    let root = state
        .schemes_root
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    let user_root = state
        .user_schemes_root
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    let geo = match (args.origin_x, args.origin_y, args.cell) {
        (Some(ox), Some(oy), Some(cell)) if cell > 0 => Some(BoardGeometry {
            origin_x: ox,
            origin_y: oy,
            cell_w: cell,
            cell_h: cell,
        }),
        _ => {
            let guard = state.session.lock().map_err(|e| e.to_string())?;
            guard.as_ref().and_then(|s| s.geometry)
        }
    };

    let bytes = if let Some(path) = args
        .path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        std::fs::read(path).map_err(|e| format!("读取图片失败：{e}"))?
    } else if let Some(b64) = args
        .image_base64
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        base64::Engine::decode(&base64::engine::general_purpose::STANDARD, b64)
            .map_err(|e| format!("图片 base64 解码失败：{e}"))?
    } else {
        return Err("请提供图片路径或剪贴板图片数据".into());
    };

    // Decode screenshot into grayscale once, outside all scheme loops.
    let frame = decode_image_bytes(&bytes)?;

    let default_cell = platform_by_id(&platform)
        .and_then(|p| p.default_cell)
        .unwrap_or(32);

    // Prefer user-sampled packs for this platform (bundled skeletons are usually empty).
    let mut last_err: Option<String> = None;
    for dir in list_scheme_dirs(&user_root) {
        let Ok(loaded) = load_scheme_pack(&dir) else {
            continue;
        };
        if loaded.manifest.platform != platform || loaded.templates.is_empty() {
            continue;
        }
        match classify_with_loaded_pack(&frame, &loaded, side, geo, default_cell) {
            Ok(dto) => return Ok(dto),
            Err(e) => last_err = Some(e),
        }
    }

    match classify_image_gray_with_scheme(&frame, root.as_path(), &platform, side, geo) {
        Ok(result) => Ok(result.into()),
        Err(err) => {
            let guard = state.session.lock().map_err(|e| e.to_string())?;
            let Some(session) = guard.as_ref() else {
                return Err(last_err.unwrap_or(err));
            };
            if session.templates.is_empty() {
                return Err(last_err.unwrap_or(err));
            }
            let geo = resolve_or_estimate_geometry(
                &frame,
                session.geometry.as_ref(),
                geo.as_ref(),
                default_cell,
            )
            .map_err(|_| {
                format!(
                    "{}（会话亦无标定几何；请在识图对话框填写原点/格宽或先连线标定）",
                    last_err.as_deref().unwrap_or(&err)
                )
            })?;
            let result = classify_gray_frame(&frame, &session.templates, &geo, side, 80, 2)?;
            Ok(result.into())
        }
    }
}

#[tauri::command]
pub async fn connect_classify_image(
    state: State<'_, ConnectState>,
    args: ConnectClassifyImageArgs,
) -> Result<ClassifyImageDto, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || classify_image_inner(&state, args))
        .await
        .map_err(|e| format!("识图任务失败：{e}"))?
}

/// Back-compat alias: same single classifier as `connect_classify_image`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassifyBoardImageArgs {
    pub path: Option<String>,
    pub image_base64: Option<String>,
    pub scheme_dir: Option<String>,
    pub origin_x: Option<u32>,
    pub origin_y: Option<u32>,
    pub cell_w: Option<u32>,
    pub cell_h: Option<u32>,
    pub side: Option<String>,
    pub max_sad: Option<u64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassifyBoardImageDto {
    pub fen: String,
    pub filled_cells: u32,
    pub origin_x: u32,
    pub origin_y: u32,
    pub cell_w: u32,
    pub cell_h: u32,
}

fn board_args_to_classify(
    args: ClassifyBoardImageArgs,
) -> Result<ConnectClassifyImageArgs, String> {
    let cell = match (args.cell_w, args.cell_h) {
        (Some(a), Some(b)) if a == b && a > 0 => Some(a),
        (Some(a), None) if a > 0 => Some(a),
        (None, Some(b)) if b > 0 => Some(b),
        (None, None) => None,
        (Some(a), Some(b)) => {
            return Err(format!("cellW/cellH 须相等（收到 {a}×{b}）"));
        }
        _ => return Err("格宽无效".into()),
    };
    let platform = args.scheme_dir.as_deref().and_then(|raw| {
        let name = PathBuf::from(raw)
            .file_name()
            .and_then(|s| s.to_str())
            .map(str::to_string)?;
        Some(name)
    });
    let _ = args.max_sad; // single pipeline uses default SAD threshold
    Ok(ConnectClassifyImageArgs {
        path: args.path,
        image_base64: args.image_base64,
        platform,
        side: args.side,
        origin_x: args.origin_x,
        origin_y: args.origin_y,
        cell,
    })
}

#[tauri::command]
pub async fn connect_classify_board_image(
    state: State<'_, ConnectState>,
    args: ClassifyBoardImageArgs,
) -> Result<ClassifyBoardImageDto, String> {
    let state = state.inner().clone();
    let classify_args = board_args_to_classify(args)?;
    tauri::async_runtime::spawn_blocking(move || {
        let result = classify_image_inner(&state, classify_args)?;
        Ok(ClassifyBoardImageDto {
            fen: result.fen,
            filled_cells: result.piece_count,
            origin_x: result.origin_x,
            origin_y: result.origin_y,
            cell_w: result.cell_w,
            cell_h: result.cell_h,
        })
    })
    .await
    .map_err(|e| format!("识图任务失败：{e}"))?
}

/// File dialog → classify. Returns `None` if user cancels.
#[tauri::command]
pub async fn connect_pick_and_classify_board_image(
    app: AppHandle,
    state: State<'_, ConnectState>,
    args: ClassifyBoardImageArgs,
) -> Result<Option<ClassifyBoardImageDto>, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let picked = rfd::FileDialog::new()
            .add_filter("棋盘图片", &["png", "jpg", "jpeg", "webp", "bmp"])
            .set_title("选择棋盘截图")
            .pick_file();
        let _ = tx.send(picked);
    })
    .map_err(|e| format!("打开文件选择框失败：{e}"))?;

    let picked = tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
        .await
        .map_err(|e| format!("等待文件选择失败：{e}"))?;
    let Some(path) = picked else {
        return Ok(None);
    };
    let mut args = args;
    args.path = Some(path.to_string_lossy().into_owned());
    args.image_base64 = None;
    let classify_args = board_args_to_classify(args)?;
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = classify_image_inner(&state, classify_args)?;
        Ok(Some(ClassifyBoardImageDto {
            fen: result.fen,
            filled_cells: result.piece_count,
            origin_x: result.origin_x,
            origin_y: result.origin_y,
            cell_w: result.cell_w,
            cell_h: result.cell_h,
        }))
    })
    .await
    .map_err(|e| format!("识图任务失败：{e}"))?
}

#[tauri::command]
pub fn connect_detect_targets(
    state: State<'_, ConnectState>,
) -> Result<Vec<DetectTargetDto>, String> {
    let _ = ensure_session(&state);
    let wins = list_top_windows()?;
    Ok(detect_connect_targets(&wins)
        .into_iter()
        .map(|t| DetectTargetDto {
            platform_id: t.platform_id,
            platform_name: t.platform_name,
            hwnd: t.window.hwnd,
            title: t.window.title,
            exe_name: t.window.exe_name,
            experimental: t.experimental,
        })
        .collect())
}

#[tauri::command]
pub fn connect_list_user_schemes(state: State<'_, ConnectState>) -> Result<Vec<SchemeDto>, String> {
    let root = state
        .user_schemes_root
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    let _ = std::fs::create_dir_all(&root);
    let mut out = Vec::new();
    for dir in list_scheme_dirs(&root) {
        if let Ok(loaded) = load_scheme_pack(&dir) {
            out.push(scheme_to_dto(&dir, &loaded));
        }
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveUserSchemeArgs {
    pub name: String,
    pub platform: String,
    pub lock_client_size: Option<bool>,
    pub move_gesture: Option<String>,
    /// If true, sample templates into the new dir from current capture.
    pub sample: Option<bool>,
}

#[tauri::command]
pub fn connect_save_user_scheme(
    state: State<'_, ConnectState>,
    args: SaveUserSchemeArgs,
) -> Result<SchemeDto, String> {
    ensure_session(&state)?;
    let user_root = state
        .user_schemes_root
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    let dir = allocate_user_scheme_dir(&user_root, &args.name)?;
    let gesture = match args.move_gesture.as_deref() {
        Some("drag") => MoveGesture::Drag,
        _ => MoveGesture::Click,
    };
    let lock = args.lock_client_size.unwrap_or(true);

    {
        let mut guard = state.session.lock().map_err(|e| e.to_string())?;
        let session = guard.as_mut().ok_or("no session")?;
        session.lock_client_size = lock;
        session.move_gesture = gesture;
        session.select_scheme(ConnectSchemeMeta {
            name: args.name.clone(),
            platform: args.platform.clone(),
            templates_dir: dir.to_string_lossy().into_owned(),
        });
        if args.sample.unwrap_or(true) {
            session.sample_start_templates(Some(&dir))?;
        } else {
            let geo = session
                .geometry
                .ok_or_else(|| "请先完成棋盘标定".to_string())?;
            let mut man = SchemeManifest::new(&args.name, &args.platform);
            man.origin_x = Some(geo.origin_x);
            man.origin_y = Some(geo.origin_y);
            man.cell_w = Some(geo.cell_w);
            man.cell_h = Some(geo.cell_h);
            man.lock_client_size = lock;
            man.move_gesture = gesture;
            if let (Some(w), Some(h)) = (session.locked_window_w, session.locked_window_h) {
                man.window_w = Some(w);
                man.window_h = Some(h);
            }
            let health = evaluate_scheme_health(&man, &session.templates, None, None);
            man.last_health = Some(health);
            save_manifest(&dir, &man)?;
            for t in &session.templates {
                let mut m = load_scheme_pack(&dir)?.manifest;
                xq_connect_win::save_template_pgm(&dir, t.piece, &t.image, &mut m)?;
            }
        }
    }

    let loaded = load_scheme_pack(&dir)?;
    Ok(scheme_to_dto(&dir, &loaded))
}

#[tauri::command]
pub fn connect_delete_user_scheme(
    state: State<'_, ConnectState>,
    path: String,
) -> Result<(), String> {
    let user_root = state
        .user_schemes_root
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    let dir = PathBuf::from(&path);
    let canon_user = user_root.canonicalize().unwrap_or(user_root);
    let canon_dir = dir.canonicalize().map_err(|e| e.to_string())?;
    if !canon_dir.starts_with(&canon_user) {
        return Err("只能删除用户方案目录中的方案".into());
    }
    delete_scheme_dir(&canon_dir)
}

#[tauri::command]
pub fn connect_scheme_health(
    state: State<'_, ConnectState>,
    path: Option<String>,
) -> Result<SchemeHealthDto, String> {
    ensure_session(&state)?;
    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    let session = guard.as_mut().ok_or("no session")?;

    if let Some(p) = path.filter(|s| !s.is_empty()) {
        let scheme_path = PathBuf::from(&p);
        let loaded = load_scheme_pack(&scheme_path)?;
        session.apply_loaded_scheme(loaded.clone());
        let (grid, frame) = session.dry_run_classify().map_err(|e| {
            format!("方案干跑失败：{e}（请确认已附加目标窗且定位正确，或重新拍摄）")
        })?;
        let pieces = count_pieces(&grid);
        let health = evaluate_scheme_health(
            &loaded.manifest,
            &loaded.templates,
            Some(pieces),
            Some((frame.width, frame.height)),
        );
        let opening = infer_opening_from_grid(&grid);
        session.side_to_move = opening.side_to_move;
        let mut dto = health_to_dto(&health);
        dto.opening_kind = Some(opening.kind);
        dto.opening_message = Some(opening.message);
        dto.side_to_move = Some(opening.side_to_move.to_string());
        let mut man = loaded.manifest;
        man.last_health = Some(health);
        let _ = save_manifest(&scheme_path, &man);
        return Ok(dto);
    }

    let (grid, frame) = session.dry_run_classify()?;
    let pieces = count_pieces(&grid);
    let mut man = SchemeManifest::new(
        session
            .scheme
            .as_ref()
            .map(|s| s.name.as_str())
            .unwrap_or("session"),
        session
            .scheme
            .as_ref()
            .map(|s| s.platform.as_str())
            .unwrap_or("custom"),
    );
    if let Some(g) = session.geometry {
        man.origin_x = Some(g.origin_x);
        man.origin_y = Some(g.origin_y);
        man.cell_w = Some(g.cell_w);
        man.cell_h = Some(g.cell_h);
    }
    man.window_w = Some(frame.width);
    man.window_h = Some(frame.height);
    man.lock_client_size = session.lock_client_size;
    let health = evaluate_scheme_health(
        &man,
        &session.templates,
        Some(pieces),
        Some((frame.width, frame.height)),
    );
    let opening = infer_opening_from_grid(&grid);
    session.side_to_move = opening.side_to_move;
    let mut dto = health_to_dto(&health);
    dto.opening_kind = Some(opening.kind);
    dto.opening_message = Some(opening.message);
    dto.side_to_move = Some(opening.side_to_move.to_string());
    Ok(dto)
}

#[tauri::command]
pub fn connect_export_scheme_zip(
    state: State<'_, ConnectState>,
    path: String,
) -> Result<String, String> {
    let _ = state;
    let dest = rfd::FileDialog::new()
        .set_title("导出连线方案")
        .add_filter("XiangqiX 方案", &["zip"])
        .set_file_name("xiangqix-scheme.zip")
        .save_file()
        .ok_or_else(|| "已取消导出".to_string())?;
    export_scheme_zip(PathBuf::from(path).as_path(), &dest)?;
    Ok(dest.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn connect_import_scheme_zip(state: State<'_, ConnectState>) -> Result<SchemeDto, String> {
    let src = rfd::FileDialog::new()
        .set_title("导入连线方案")
        .add_filter("XiangqiX 方案", &["zip"])
        .pick_file()
        .ok_or_else(|| "已取消导入".to_string())?;
    let user_root = state
        .user_schemes_root
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    let dir = import_scheme_zip(&src, &user_root)?;
    let loaded = load_scheme_pack(&dir)?;
    Ok(scheme_to_dto(&dir, &loaded))
}

#[tauri::command]
pub fn connect_set_mintime(state: State<'_, ConnectState>, ms: u64) -> Result<(), String> {
    ensure_session(&state)?;
    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    let session = guard.as_mut().ok_or("no session")?;
    session.mintime_ms = ms.min(5000);
    Ok(())
}

#[tauri::command]
pub fn connect_set_wait_animate(state: State<'_, ConnectState>, ms: u64) -> Result<(), String> {
    ensure_session(&state)?;
    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    let session = guard.as_mut().ok_or("no session")?;
    session.wait_animate_ms = ms.min(2000);
    Ok(())
}

#[tauri::command]
pub fn connect_set_stable_frames(state: State<'_, ConnectState>, n: u32) -> Result<(), String> {
    ensure_session(&state)?;
    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    let session = guard.as_mut().ok_or("no session")?;
    session.stable_frames = n.clamp(1, 10);
    Ok(())
}

#[tauri::command]
pub fn connect_set_lock_size(state: State<'_, ConnectState>, lock: bool) -> Result<(), String> {
    ensure_session(&state)?;
    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    let session = guard.as_mut().ok_or("no session")?;
    session.lock_client_size = lock;
    Ok(())
}

#[tauri::command]
pub fn connect_set_move_gesture(
    state: State<'_, ConnectState>,
    gesture: String,
) -> Result<(), String> {
    ensure_session(&state)?;
    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    let session = guard.as_mut().ok_or("no session")?;
    session.move_gesture = match gesture.as_str() {
        "drag" => MoveGesture::Drag,
        _ => MoveGesture::Click,
    };
    Ok(())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewDto {
    pub width: u32,
    pub height: u32,
    pub origin_x: Option<u32>,
    pub origin_y: Option<u32>,
    pub cell_w: Option<u32>,
    pub cell_h: Option<u32>,
    /// Downscaled grayscale preview as data URL (PNG base64), if available.
    pub preview_data_url: Option<String>,
    pub mean_luma: u8,
}

#[tauri::command]
pub fn connect_preview_frame(state: State<'_, ConnectState>) -> Result<PreviewDto, String> {
    ensure_session(&state)?;
    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    let session = guard.as_mut().ok_or("no session")?;
    let frame = session
        .capture_frame()
        .map_err(|e| format!("截屏失败: {e}"))?;
    let mean = xq_connect_win::frame_mean_luma(&frame);
    let geo = session.geometry;
    let png = xq_connect_win::gray_to_png_bytes(&frame, 240)?;
    let b64 = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &png);
    Ok(PreviewDto {
        width: frame.width,
        height: frame.height,
        origin_x: geo.map(|g| g.origin_x),
        origin_y: geo.map(|g| g.origin_y),
        cell_w: geo.map(|g| g.cell_w),
        cell_h: geo.map(|g| g.cell_h),
        preview_data_url: Some(format!("data:image/png;base64,{b64}")),
        mean_luma: mean,
    })
}

/// Binary PNG preview over Tauri Response (zero base64 overhead).
#[tauri::command]
pub async fn connect_preview_frame_bytes(
    state: State<'_, ConnectState>,
    max_side: Option<u32>,
) -> Result<Response, String> {
    let state = state.inner().clone();
    let png = tauri::async_runtime::spawn_blocking(move || {
        ensure_session(&state)?;
        let mut guard = state.session.lock().map_err(|e| e.to_string())?;
        let session = guard.as_mut().ok_or("no session")?;
        let frame = session
            .capture_frame()
            .map_err(|e| format!("截屏失败: {e}"))?;
        xq_connect_win::gray_to_png_bytes(&frame, max_side.unwrap_or(240).clamp(64, 1280))
    })
    .await
    .map_err(|e| format!("预览捕获任务失败：{e}"))??;
    Ok(Response::new(png))
}

#[tauri::command]
pub fn connect_user_schemes_root(state: State<'_, ConnectState>) -> Result<String, String> {
    Ok(state
        .user_schemes_root
        .lock()
        .map_err(|e| e.to_string())?
        .to_string_lossy()
        .into_owned())
}
