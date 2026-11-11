//! In-process connect session for the desktop shell.
//! Windows + `win32-capture`: real HWND capture / click. Otherwise MockCapture.

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::State;
use xq_connect_win::{
    builtin_platforms, classify_image_path, classify_static_image, decode_image_bytes,
    decode_image_path, filter_windows_for_platform, find_platform_windows, list_scheme_dirs,
    list_top_windows, load_scheme_pack, load_templates_for_classify, origin_from_a0_center,
    pick_lbutton_edge, platform_by_id, resolve_geometry, screen_to_client_xy, window_info_for_hwnd,
    BoardGeometry, ClassifyImageResult, ConnectEvent, ConnectSchemeMeta, ConnectSession, DynCapture,
    GrayImage, MockBoardInput, MockCapture, PickPoll, Template, Win32BoardInput, Win32Capture,
    WindowInfo,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PickMode {
    None,
    Window,
    Origin,
}

struct PickArmed {
    mode: PickMode,
    /// Wait until LBUTTON is released before accepting the next press (edge).
    wait_release: bool,
    cell_w: u32,
    cell_h: u32,
}

pub struct ConnectState {
    pub session: Mutex<Option<ConnectSession<DynCapture>>>,
    pub schemes_root: Mutex<PathBuf>,
    pub capture_mode: Mutex<String>,
    pick: Mutex<PickArmed>,
}

impl Default for ConnectState {
    fn default() -> Self {
        Self {
            session: Mutex::new(None),
            schemes_root: Mutex::new(default_schemes_root()),
            capture_mode: Mutex::new("mock".into()),
            pick: Mutex::new(PickArmed {
                mode: PickMode::None,
                wait_release: false,
                cell_w: 32,
                cell_h: 32,
            }),
        }
    }
}

fn default_schemes_root() -> PathBuf {
    if let Ok(p) = std::env::var("XIANGQIX_SCHEMES") {
        return PathBuf::from(p);
    }
    // Dev: repo `schemes/` next to cwd; else user-data style relative path.
    let cwd = std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let candidates = [
        cwd.join("schemes"),
        cwd.join("../../schemes"),
        cwd.join("../../../schemes"),
    ];
    for c in candidates {
        if c.is_dir() {
            return c;
        }
    }
    cwd.join("schemes")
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
    pub path: String,
    pub platform: String,
    pub side: String,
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
        let mut mode = state.capture_mode.lock().map_err(|e| e.to_string())?;
        *mode = "win32".into();
        Ok(format!("已附加「{title}」({hwnd:#x}) · Win32 截窗"))
    } else {
        session.set_input(Some(Box::new(MockBoardInput::default())));
        let mut mode = state.capture_mode.lock().map_err(|e| e.to_string())?;
        *mode = "mock".into();
        Ok(format!(
            "已记录「{title}」({hwnd:#x}) · 当前为 MockCapture"
        ))
    }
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
    let root = state.schemes_root.lock().map_err(|e| e.to_string())?.clone();
    let mut out = Vec::new();
    for dir in list_scheme_dirs(&root) {
        if let Ok(loaded) = load_scheme_pack(&dir) {
            out.push(SchemeDto {
                name: loaded.manifest.name,
                platform: loaded.manifest.platform,
                path: dir.to_string_lossy().into_owned(),
            });
        } else {
            out.push(SchemeDto {
                name: dir
                    .file_name()
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_else(|| dir.to_string_lossy().into_owned()),
                platform: String::new(),
                path: dir.to_string_lossy().into_owned(),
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
    Ok("请左键点击棋盘左下角「車」中心（右键/Esc 取消）".into())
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
                PickMode::Origin => {
                    // Prefer attached session hwnd; else use clicked root.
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
                    let (ox, oy) = origin_from_a0_center(cx as u32, cy as u32, cell_w, cell_h);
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
    let root = state.schemes_root.lock().map_err(|e| e.to_string())?.clone();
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

#[tauri::command]
pub fn connect_start(state: State<'_, ConnectState>) -> Result<String, String> {
    ensure_session(&state)?;
    let mode = state.capture_mode.lock().map_err(|e| e.to_string())?.clone();
    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    let session = guard.as_mut().ok_or("no session")?;
    session.start()?;
    Ok(format!("started · capture={mode}"))
}

#[tauri::command]
pub fn connect_stop(state: State<'_, ConnectState>) -> Result<(), String> {
    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    if let Some(session) = guard.as_mut() {
        session.stop();
    }
    Ok(())
}

#[tauri::command]
pub fn connect_poll(state: State<'_, ConnectState>) -> Result<Vec<ConnectEventDto>, String> {
    ensure_session(&state)?;
    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    let session = guard.as_mut().ok_or("no session")?;
    Ok(session.poll().into_iter().map(to_dto).collect())
}

#[tauri::command]
pub fn connect_play_move(
    state: State<'_, ConnectState>,
    args: ConnectPlayArgs,
) -> Result<(), String> {
    ensure_session(&state)?;
    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    let session = guard.as_mut().ok_or("no session")?;
    session.play_uci(&args.uci)
}

#[tauri::command]
pub fn connect_set_click_interval(
    state: State<'_, ConnectState>,
    ms: u64,
) -> Result<(), String> {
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
    let root = state.schemes_root.lock().map_err(|e| e.to_string())?.clone();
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
    Ok(state.capture_mode.lock().map_err(|e| e.to_string())?.clone())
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

#[tauri::command]
pub fn connect_classify_image(
    state: State<'_, ConnectState>,
    args: ConnectClassifyImageArgs,
) -> Result<ClassifyImageDto, String> {
    let side = args
        .side
        .chars()
        .next()
        .filter(|c| *c == 'w' || *c == 'b')
        .ok_or_else(|| "side must be \"w\" or \"b\"".to_string())?;
    let root = state.schemes_root.lock().map_err(|e| e.to_string())?.clone();
    let geo = match (args.origin_x, args.origin_y, args.cell) {
        (Some(ox), Some(oy), Some(cell)) if cell > 0 => Some(BoardGeometry {
            origin_x: ox,
            origin_y: oy,
            cell_w: cell,
            cell_h: cell,
        }),
        _ => None,
    };
    let result = classify_image_path(
        PathBuf::from(&args.path).as_path(),
        root.as_path(),
        &args.platform,
        side,
        geo,
    )?;
    Ok(result.into())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClassifyBoardImageArgs {
    /// Absolute path to a PNG/JPEG board screenshot.
    pub path: Option<String>,
    /// Raw image bytes as standard base64 (clipboard / in-memory).
    pub image_base64: Option<String>,
    /// Scheme directory (absolute, or relative to schemes root).
    pub scheme_dir: Option<String>,
    pub origin_x: Option<u32>,
    pub origin_y: Option<u32>,
    pub cell_w: Option<u32>,
    pub cell_h: Option<u32>,
    /// `"w"` or `"b"`; default `"w"`.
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

fn resolve_scheme_dir(state: &ConnectState, scheme_dir: Option<&str>) -> Result<PathBuf, String> {
    let root = state.schemes_root.lock().map_err(|e| e.to_string())?.clone();
    if let Some(raw) = scheme_dir.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(raw);
        if p.is_absolute() {
            return Ok(p);
        }
        return Ok(root.join(p));
    }
    // Prefer session scheme platform dir, else custom.
    let platform = {
        let guard = state.session.lock().map_err(|e| e.to_string())?;
        guard
            .as_ref()
            .and_then(|s| s.scheme.as_ref())
            .map(|s| s.platform.clone())
    };
    let dir_name = platform.unwrap_or_else(|| "custom".into());
    if let Some(desc) = platform_by_id(&dir_name) {
        Ok(root.join(&desc.default_scheme_dir))
    } else {
        Ok(root.join(dir_name))
    }
}

fn classify_board_image_inner(
    state: &ConnectState,
    args: ClassifyBoardImageArgs,
) -> Result<ClassifyBoardImageDto, String> {
    let frame = if let Some(path) = args.path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        decode_image_path(std::path::Path::new(path))?
    } else if let Some(b64) = args
        .image_base64
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let bytes = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, b64)
            .map_err(|e| format!("图片 base64 解码失败：{e}"))?;
        decode_image_bytes(&bytes)?
    } else {
        return Err("请提供图片路径或剪贴板图片数据".into());
    };

    let scheme_dir = resolve_scheme_dir(state, args.scheme_dir.as_deref())?;
    if !scheme_dir.join("manifest.json").is_file() {
        return Err(format!(
            "方案目录无效（缺少 manifest.json）：{}",
            scheme_dir.display()
        ));
    }

    let (mut templates, scheme_geo) = load_templates_for_classify(&scheme_dir)?;

    // Fall back to in-memory session templates (e.g. just sampled, not yet saved).
    if templates.is_empty() {
        let guard = state.session.lock().map_err(|e| e.to_string())?;
        if let Some(session) = guard.as_ref() {
            if !session.templates.is_empty() {
                templates = session.templates.clone();
            }
        }
    }

    let explicit = match (args.origin_x, args.origin_y, args.cell_w, args.cell_h) {
        (Some(ox), Some(oy), Some(cw), Some(ch)) if cw > 0 && ch > 0 => Some(BoardGeometry {
            origin_x: ox,
            origin_y: oy,
            cell_w: cw,
            cell_h: ch,
        }),
        (None, None, None, None) => None,
        _ => {
            return Err("标定参数须同时提供 originX/originY/cellW/cellH".into());
        }
    };

    // Prefer session calibration when caller omitted geometry.
    let session_geo = {
        let guard = state.session.lock().map_err(|e| e.to_string())?;
        guard.as_ref().and_then(|s| s.geometry.clone())
    };
    let geo = resolve_geometry(&frame, explicit, scheme_geo.or(session_geo))?;

    let side = args
        .side
        .as_deref()
        .and_then(|s| s.chars().next())
        .unwrap_or('w');
    let max_sad = args.max_sad.unwrap_or(80);
    let result = classify_static_image(&frame, &templates, geo, side, max_sad)?;
    Ok(ClassifyBoardImageDto {
        fen: result.fen,
        filled_cells: result.filled_cells,
        origin_x: result.geometry.origin_x,
        origin_y: result.geometry.origin_y,
        cell_w: result.geometry.cell_w,
        cell_h: result.geometry.cell_h,
    })
}

#[tauri::command]
pub fn connect_classify_board_image(
    state: State<'_, ConnectState>,
    args: ClassifyBoardImageArgs,
) -> Result<ClassifyBoardImageDto, String> {
    classify_board_image_inner(&state, args)
}

/// File dialog → classify with current/default scheme. Returns `None` if user cancels.
#[tauri::command]
pub fn connect_pick_and_classify_board_image(
    state: State<'_, ConnectState>,
    args: ClassifyBoardImageArgs,
) -> Result<Option<ClassifyBoardImageDto>, String> {
    let picked = rfd::FileDialog::new()
        .add_filter("棋盘图片", &["png", "jpg", "jpeg", "PNG", "JPG", "JPEG"])
        .set_title("选择棋盘截图")
        .pick_file();
    let Some(path) = picked else {
        return Ok(None);
    };
    let mut args = args;
    args.path = Some(path.to_string_lossy().into_owned());
    args.image_base64 = None;
    Ok(Some(classify_board_image_inner(&state, args)?))
}
