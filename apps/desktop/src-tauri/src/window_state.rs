use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, LogicalSize, Manager, Monitor, PhysicalPosition, Window};

pub const DEFAULT_WIDTH: f64 = 1200.0;
pub const DEFAULT_HEIGHT: f64 = 760.0;
pub const MIN_WIDTH: f64 = 900.0;
pub const MIN_HEIGHT: f64 = 640.0;
pub const MINI_WIDTH: f64 = 368.0;
pub const MINI_HEIGHT: f64 = 148.0;
pub const MINI_BOARD_HEIGHT: f64 = 488.0;
pub const MINI_MIN_WIDTH: f64 = 328.0;
pub const MINI_MIN_HEIGHT: f64 = 128.0;
const MINI_DOCK_MARGIN_LOGICAL: f64 = 18.0;
const TITLEBAR_RESERVE_LOGICAL: f64 = 36.0;
const WINDOW_STATE_FILENAME: &str = "window_state.json";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SavedWindowState {
    pub width: f64,
    pub height: f64,
    pub x: Option<i32>,
    pub y: Option<i32>,
    #[serde(default)]
    pub maximized: bool,
    #[serde(default)]
    pub mini_x: Option<i32>,
    #[serde(default)]
    pub mini_y: Option<i32>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct WindowRectPx {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct WorkAreaRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ResolvedWindowPlacement {
    pub width: f64,
    pub height: f64,
    pub position: Option<(i32, i32)>,
    pub maximized: bool,
}

#[derive(Default)]
pub struct WindowStateStore {
    inner: Mutex<Option<SavedWindowState>>,
    mini_mode: AtomicBool,
    mini_pos: Mutex<Option<(i32, i32)>>,
}

impl WindowStateStore {
    pub fn is_mini_mode(&self) -> bool {
        self.mini_mode.load(Ordering::SeqCst)
    }
}

fn sanitize_dimension(val: f64, fallback: f64, min_val: f64) -> f64 {
    if !val.is_finite() || val < 100.0 {
        fallback.max(min_val)
    } else {
        val.max(min_val)
    }
}

fn clamp_size_to_monitor(width: f64, height: f64, monitor: &WorkAreaRect) -> (f64, f64) {
    let scale = if monitor.scale_factor.is_finite() {
        monitor.scale_factor.max(0.5)
    } else {
        1.0
    };
    let max_w = (monitor.width as f64 / scale).max(MIN_WIDTH);
    let max_h = ((monitor.height as f64 / scale) - TITLEBAR_RESERVE_LOGICAL).max(MIN_HEIGHT);
    (
        width.clamp(MIN_WIDTH, max_w),
        height.clamp(MIN_HEIGHT, max_h),
    )
}

fn pick_best_monitor(
    x: i32,
    y: i32,
    raw_w: f64,
    raw_h: f64,
    monitors: &[WorkAreaRect],
) -> Option<&WorkAreaRect> {
    let mut best: Option<(&WorkAreaRect, i64)> = None;
    for m in monitors {
        let scale = if m.scale_factor.is_finite() {
            m.scale_factor.max(0.5)
        } else {
            1.0
        };
        let win_w = (raw_w * scale).round() as i64;
        let win_h = ((raw_h + TITLEBAR_RESERVE_LOGICAL) * scale).round() as i64;
        let m_right = i64::from(m.x) + i64::from(m.width);
        let m_bottom = i64::from(m.y) + i64::from(m.height);
        let w_right = i64::from(x) + win_w;
        let w_bottom = i64::from(y) + win_h;

        let overlap_w = (w_right.min(m_right) - i64::from(x).max(i64::from(m.x))).max(0);
        let overlap_h = (w_bottom.min(m_bottom) - i64::from(y).max(i64::from(m.y))).max(0);
        let area = overlap_w * overlap_h;
        let is_better = match best {
            Some((_, best_area)) => area > best_area,
            None => true,
        };
        if area > 0 && is_better {
            best = Some((m, area));
        }
    }
    best.map(|(m, _)| m)
}

fn pick_monitor_for_phys_rect(
    rect: WindowRectPx,
    monitors: &[WorkAreaRect],
) -> Option<&WorkAreaRect> {
    let mut best: Option<(&WorkAreaRect, i64)> = None;
    let r_w = i64::from(rect.width.max(1));
    let r_h = i64::from(rect.height.max(1));
    let w_right = i64::from(rect.x) + r_w;
    let w_bottom = i64::from(rect.y) + r_h;
    for m in monitors {
        let m_right = i64::from(m.x) + i64::from(m.width);
        let m_bottom = i64::from(m.y) + i64::from(m.height);
        let overlap_w = (w_right.min(m_right) - i64::from(rect.x).max(i64::from(m.x))).max(0);
        let overlap_h = (w_bottom.min(m_bottom) - i64::from(rect.y).max(i64::from(m.y))).max(0);
        let area = overlap_w * overlap_h;
        let is_better = match best {
            Some((_, best_area)) => area > best_area,
            None => true,
        };
        if area > 0 && is_better {
            best = Some((m, area));
        }
    }
    best.map(|(m, _)| m)
}

pub fn resolve_window_placement(
    saved: Option<&SavedWindowState>,
    monitors: &[WorkAreaRect],
) -> ResolvedWindowPlacement {
    let Some(s) = saved else {
        let (width, height) = monitors
            .first()
            .map(|m| clamp_size_to_monitor(DEFAULT_WIDTH, DEFAULT_HEIGHT, m))
            .unwrap_or((DEFAULT_WIDTH, DEFAULT_HEIGHT));
        return ResolvedWindowPlacement {
            width,
            height,
            position: None,
            maximized: false,
        };
    };

    let base_w = sanitize_dimension(s.width, DEFAULT_WIDTH, MIN_WIDTH);
    let base_h = sanitize_dimension(s.height, DEFAULT_HEIGHT, MIN_HEIGHT);

    if monitors.is_empty() {
        return ResolvedWindowPlacement {
            width: base_w,
            height: base_h,
            position: None,
            maximized: s.maximized,
        };
    }

    if let (Some(x), Some(y)) = (s.x, s.y) {
        if let Some(m) = pick_best_monitor(x, y, base_w, base_h, monitors) {
            let (width, height) = clamp_size_to_monitor(base_w, base_h, m);
            let scale = if m.scale_factor.is_finite() {
                m.scale_factor.max(0.5)
            } else {
                1.0
            };
            let phys_w = (width * scale).round() as i32;
            let phys_h = ((height + TITLEBAR_RESERVE_LOGICAL) * scale).round() as i32;
            let max_x = (m.x + m.width as i32 - phys_w).max(m.x);
            let max_y = (m.y + m.height as i32 - phys_h).max(m.y);
            let clamped_x = x.clamp(m.x, max_x);
            let clamped_y = y.clamp(m.y, max_y);
            return ResolvedWindowPlacement {
                width,
                height,
                position: Some((clamped_x, clamped_y)),
                maximized: s.maximized,
            };
        }
    }

    let (width, height) = clamp_size_to_monitor(base_w, base_h, &monitors[0]);
    ResolvedWindowPlacement {
        width,
        height,
        position: None,
        maximized: s.maximized,
    }
}

fn state_file_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|d| d.join(WINDOW_STATE_FILENAME))
}

fn monitor_to_work_area(m: &Monitor) -> WorkAreaRect {
    let wa = m.work_area();
    WorkAreaRect {
        x: wa.position.x,
        y: wa.position.y,
        width: wa.size.width,
        height: wa.size.height,
        scale_factor: m.scale_factor(),
    }
}

fn collect_monitors(window: &tauri::WebviewWindow) -> Vec<WorkAreaRect> {
    let mut rects = Vec::new();
    if let Ok(Some(primary)) = window.primary_monitor() {
        rects.push(monitor_to_work_area(&primary));
    }
    if let Ok(avail) = window.available_monitors() {
        for m in avail {
            let r = monitor_to_work_area(&m);
            if !rects.contains(&r) {
                rects.push(r);
            }
        }
    }
    rects
}

pub fn restore_main_window(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };

    let loaded = state_file_path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|raw| serde_json::from_str::<SavedWindowState>(&raw).ok());

    if let Some(ref s) = loaded {
        let store = app.state::<WindowStateStore>();
        if let Ok(mut guard) = store.inner.lock() {
            *guard = Some(s.clone());
        }
        if let (Some(mx), Some(my)) = (s.mini_x, s.mini_y) {
            if let Ok(mut guard) = store.mini_pos.lock() {
                *guard = Some((mx, my));
            }
        }
    }

    let monitors = collect_monitors(&window);
    let placement = resolve_window_placement(loaded.as_ref(), &monitors);

    if let Err(err) = window.set_size(LogicalSize::new(placement.width, placement.height)) {
        eprintln!("window_state set_size failed: {err}");
    }
    if let Some((x, y)) = placement.position {
        if let Err(err) = window.set_position(PhysicalPosition::new(x, y)) {
            eprintln!("window_state set_position failed: {err}");
        }
    } else if let Err(err) = window.center() {
        eprintln!("window_state center failed: {err}");
    }
    if placement.maximized {
        if let Err(err) = window.maximize() {
            eprintln!("window_state maximize failed: {err}");
        }
    }
}

pub fn record_window_geometry(window: &Window, store: &WindowStateStore) {
    if window.is_minimized().unwrap_or(false) || window.is_fullscreen().unwrap_or(false) {
        return;
    }

    if store.is_mini_mode() {
        if let Ok(pos) = window.outer_position() {
            if let Ok(mut guard) = store.mini_pos.lock() {
                *guard = Some((pos.x, pos.y));
            }
        }
        return;
    }

    if window.is_maximized().unwrap_or(false) {
        if let Ok(mut guard) = store.inner.lock() {
            match guard.as_mut() {
                Some(s) => s.maximized = true,
                None => {
                    *guard = Some(SavedWindowState {
                        width: DEFAULT_WIDTH,
                        height: DEFAULT_HEIGHT,
                        x: None,
                        y: None,
                        maximized: true,
                        mini_x: None,
                        mini_y: None,
                    });
                }
            }
        }
        return;
    }

    let Ok(inner) = window.inner_size() else {
        return;
    };
    if inner.width < 100 || inner.height < 100 {
        return;
    }
    let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
    let logical_w = (f64::from(inner.width) / scale).round();
    let logical_h = (f64::from(inner.height) / scale).round();
    let pos = window.outer_position().ok();

    if let Ok(mut guard) = store.inner.lock() {
        let (mini_x, mini_y) = guard
            .as_ref()
            .map(|prev| (prev.mini_x, prev.mini_y))
            .unwrap_or((None, None));
        *guard = Some(SavedWindowState {
            width: logical_w.max(MIN_WIDTH),
            height: logical_h.max(MIN_HEIGHT),
            x: pos.map(|p| p.x),
            y: pos.map(|p| p.y),
            maximized: false,
            mini_x,
            mini_y,
        });
    }
}

fn clamp_mini_to_monitor(x: i32, y: i32, mini_height: f64, m: &WorkAreaRect) -> (i32, i32) {
    let scale = m.scale_factor.max(0.5);
    let w_phys = (MINI_WIDTH * scale).round() as i32;
    let h_phys = ((mini_height + TITLEBAR_RESERVE_LOGICAL) * scale).round() as i32;
    let max_x = (m.x + m.width as i32 - w_phys).max(m.x);
    let max_y = (m.y + m.height as i32 - h_phys).max(m.y);
    (x.clamp(m.x, max_x), y.clamp(m.y, max_y))
}

fn resolve_mini_position(
    saved_pos: Option<(i32, i32)>,
    anchor_window: Option<WindowRectPx>,
    mini_height: f64,
    monitors: &[WorkAreaRect],
) -> Option<(i32, i32)> {
    if let Some((x, y)) = saved_pos {
        if let Some(m) = pick_best_monitor(x, y, MINI_WIDTH, mini_height, monitors) {
            return Some(clamp_mini_to_monitor(x, y, mini_height, m));
        }
    }
    if let Some(anchor) = anchor_window {
        if let Some(m) = pick_monitor_for_phys_rect(anchor, monitors).or_else(|| monitors.first()) {
            let scale = m.scale_factor.max(0.5);
            let w_phys = (MINI_WIDTH * scale).round() as i32;
            let margin = (MINI_DOCK_MARGIN_LOGICAL * scale).round() as i32;
            let centered_x = anchor.x + (anchor.width - w_phys) / 2;
            let top_y = if anchor.y <= m.y {
                m.y + margin
            } else {
                anchor.y
            };
            return Some(clamp_mini_to_monitor(centered_x, top_y, mini_height, m));
        }
    }
    let m = monitors.first()?;
    let scale = m.scale_factor.max(0.5);
    let w_phys = (MINI_WIDTH * scale).round() as i32;
    let margin = (MINI_DOCK_MARGIN_LOGICAL * scale).round() as i32;
    let x = m.x + (m.width as i32 - w_phys) / 2;
    let y = m.y + margin;
    Some(clamp_mini_to_monitor(x, y, mini_height, m))
}

pub fn set_link_mini_mode(
    app: &AppHandle,
    enabled: bool,
    show_board: bool,
) -> Result<bool, String> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "主窗口不可用".to_string())?;
    let store = app.state::<WindowStateStore>();

    let target_mini_height = if show_board {
        MINI_BOARD_HEIGHT
    } else {
        MINI_HEIGHT
    };

    if enabled {
        if store.is_mini_mode() {
            if let Err(err) = window.set_size(LogicalSize::new(MINI_WIDTH, target_mini_height)) {
                eprintln!("window_state mini resize failed: {err}");
            }
            if let Ok(pos) = window.outer_position() {
                let monitors = collect_monitors(&window);
                if let Some((cx, cy)) =
                    resolve_mini_position(Some((pos.x, pos.y)), None, target_mini_height, &monitors)
                {
                    if cx != pos.x || cy != pos.y {
                        let _ = window.set_position(PhysicalPosition::new(cx, cy));
                    }
                }
            }
            let _ = window.set_always_on_top(true);
            return Ok(true);
        }

        // Capture current window rect and any previously saved mini position
        // before unmaximize/resize triggers intermediate window move events.
        let pre_mini_rect = window
            .outer_position()
            .ok()
            .zip(window.outer_size().ok())
            .filter(|(_, s)| s.width >= 100 && s.height >= 100)
            .map(|(p, s)| WindowRectPx {
                x: p.x,
                y: p.y,
                width: s.width as i32,
                height: s.height as i32,
            });
        let saved_mini = store.mini_pos.lock().ok().and_then(|g| *g);

        if window.is_fullscreen().unwrap_or(false) {
            let _ = window.set_fullscreen(false);
        }
        if window.is_maximized().unwrap_or(false) {
            if let Ok(mut guard) = store.inner.lock() {
                match guard.as_mut() {
                    Some(s) => s.maximized = true,
                    None => {
                        *guard = Some(SavedWindowState {
                            width: DEFAULT_WIDTH,
                            height: DEFAULT_HEIGHT,
                            x: None,
                            y: None,
                            maximized: true,
                            mini_x: saved_mini.map(|(x, _)| x),
                            mini_y: saved_mini.map(|(_, y)| y),
                        });
                    }
                }
            }
            let _ = window.unmaximize();
        } else if let Ok(inner) = window.inner_size() {
            if inner.width >= 100 && inner.height >= 100 {
                let scale = window.scale_factor().unwrap_or(1.0).max(0.5);
                let logical_w = (f64::from(inner.width) / scale).round();
                let logical_h = (f64::from(inner.height) / scale).round();
                let pos = window.outer_position().ok();
                if let Ok(mut guard) = store.inner.lock() {
                    *guard = Some(SavedWindowState {
                        width: logical_w.max(MIN_WIDTH),
                        height: logical_h.max(MIN_HEIGHT),
                        x: pos.map(|p| p.x),
                        y: pos.map(|p| p.y),
                        maximized: false,
                        mini_x: saved_mini.map(|(x, _)| x),
                        mini_y: saved_mini.map(|(_, y)| y),
                    });
                }
            }
        }

        store.mini_mode.store(true, Ordering::SeqCst);

        let _ = window.set_min_size(Some(LogicalSize::new(MINI_MIN_WIDTH, MINI_MIN_HEIGHT)));
        if let Err(err) = window.set_size(LogicalSize::new(MINI_WIDTH, target_mini_height)) {
            eprintln!("window_state mini set_size failed: {err}");
        }
        let _ = window.set_always_on_top(true);

        let monitors = collect_monitors(&window);
        if let Some((x, y)) =
            resolve_mini_position(saved_mini, pre_mini_rect, target_mini_height, &monitors)
        {
            let _ = window.set_position(PhysicalPosition::new(x, y));
        }

        return Ok(true);
    }

    if !store.is_mini_mode() {
        return Ok(false);
    }

    if let Ok(pos) = window.outer_position() {
        if let Ok(mut guard) = store.mini_pos.lock() {
            *guard = Some((pos.x, pos.y));
        }
    }

    let _ = window.set_always_on_top(false);
    let _ = window.set_min_size(Some(LogicalSize::new(MIN_WIDTH, MIN_HEIGHT)));

    let saved = store.inner.lock().ok().and_then(|g| g.clone());
    let monitors = collect_monitors(&window);
    let placement = resolve_window_placement(saved.as_ref(), &monitors);

    if let Err(err) = window.set_size(LogicalSize::new(placement.width, placement.height)) {
        eprintln!("window_state restore set_size failed: {err}");
    }
    if let Some((x, y)) = placement.position {
        let _ = window.set_position(PhysicalPosition::new(x, y));
    } else {
        let _ = window.center();
    }
    if placement.maximized {
        let _ = window.maximize();
    }

    store.mini_mode.store(false, Ordering::SeqCst);
    Ok(false)
}

pub fn set_window_always_on_top(app: &AppHandle, enabled: bool) -> Result<bool, String> {
    let Some(window) = app.get_webview_window("main") else {
        return Err("未找到主窗口".to_string());
    };
    let store = app.state::<WindowStateStore>();
    let effective = enabled || store.is_mini_mode();
    window
        .set_always_on_top(effective)
        .map_err(|err| format!("设置窗口置顶失败：{err}"))?;
    Ok(effective)
}

pub fn save_window_state(app: &AppHandle) {
    let snapshot = {
        let store = app.state::<WindowStateStore>();
        let mini_pos = store.mini_pos.lock().ok().and_then(|g| *g);
        let Ok(guard) = store.inner.lock() else {
            return;
        };
        guard.clone().map(|mut state| {
            if let Some((mx, my)) = mini_pos {
                state.mini_x = Some(mx);
                state.mini_y = Some(my);
            }
            state
        })
    };
    let Some(state) = snapshot else {
        return;
    };
    let Some(path) = state_file_path(app) else {
        return;
    };
    if let Some(parent) = path.parent() {
        if let Err(err) = std::fs::create_dir_all(parent) {
            eprintln!("window_state create_dir_all failed: {err}");
            return;
        }
    }
    match serde_json::to_string_pretty(&state) {
        Ok(json) => {
            if let Err(err) = std::fs::write(&path, json) {
                eprintln!("window_state write failed: {err}");
            }
        }
        Err(err) => eprintln!("window_state serialize failed: {err}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn first_launch_on_1080p_125_keeps_default_size_centered() {
        // 1920x1020 physical work area @ 1.25 scale -> 1536x816 logical
        let monitors = [WorkAreaRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1020,
            scale_factor: 1.25,
        }];
        let res = resolve_window_placement(None, &monitors);
        assert_eq!(res.width, 1200.0);
        assert_eq!(res.height, 760.0);
        assert_eq!(res.position, None);
        assert!(!res.maximized);
    }

    #[test]
    fn first_launch_on_1080p_150_clamps_height_within_work_area() {
        // 1920x1008 physical work area @ 1.5 scale -> 1280x672 logical
        let monitors = [WorkAreaRect {
            x: 0,
            y: 0,
            width: 1920,
            height: 1008,
            scale_factor: 1.5,
        }];
        let res = resolve_window_placement(None, &monitors);
        assert_eq!(res.width, 1200.0);
        assert_eq!(res.height, MIN_HEIGHT);
        assert_eq!(res.position, None);
    }

    #[test]
    fn saved_state_on_secondary_monitor_restores_clamped_position_and_size() {
        let monitors = [
            WorkAreaRect {
                x: 0,
                y: 0,
                width: 1440,
                height: 875,
                scale_factor: 1.0,
            },
            WorkAreaRect {
                x: 1440,
                y: 0,
                width: 2560,
                height: 1400,
                scale_factor: 1.0,
            },
        ];
        let saved = SavedWindowState {
            width: 1600.0,
            height: 1000.0,
            x: Some(1500),
            y: Some(80),
            maximized: false,
            mini_x: None,
            mini_y: None,
        };
        let res = resolve_window_placement(Some(&saved), &monitors);
        assert_eq!(res.width, 1600.0);
        assert_eq!(res.height, 1000.0);
        assert_eq!(res.position, Some((1500, 80)));
        assert!(!res.maximized);
    }

    #[test]
    fn saved_state_on_disconnected_monitor_centers_on_primary_and_clamps_size() {
        let monitors = [WorkAreaRect {
            x: 0,
            y: 25,
            width: 1440,
            height: 840,
            scale_factor: 1.0,
        }];
        let saved = SavedWindowState {
            width: 1800.0,
            height: 1100.0,
            x: Some(3000),
            y: Some(100),
            maximized: false,
            mini_x: None,
            mini_y: None,
        };
        let res = resolve_window_placement(Some(&saved), &monitors);
        assert_eq!(res.width, 1440.0);
        assert_eq!(res.height, 840.0 - TITLEBAR_RESERVE_LOGICAL);
        assert_eq!(res.position, None);
    }

    #[test]
    fn saved_maximized_state_is_preserved_with_unmaximized_size() {
        let monitors = [WorkAreaRect {
            x: 0,
            y: 0,
            width: 2560,
            height: 1400,
            scale_factor: 1.0,
        }];
        let saved = SavedWindowState {
            width: 1320.0,
            height: 820.0,
            x: Some(120),
            y: Some(60),
            maximized: true,
            mini_x: None,
            mini_y: None,
        };
        let res = resolve_window_placement(Some(&saved), &monitors);
        assert_eq!(res.width, 1320.0);
        assert_eq!(res.height, 820.0);
        assert_eq!(res.position, Some((120, 60)));
        assert!(res.maximized);
    }

    #[test]
    fn mini_position_anchors_to_current_window_and_restores_saved() {
        let monitors = [
            WorkAreaRect {
                x: 0,
                y: 0,
                width: 1440,
                height: 900,
                scale_factor: 1.0,
            },
            WorkAreaRect {
                x: 1440,
                y: 0,
                width: 2560,
                height: 1400,
                scale_factor: 1.0,
            },
        ];

        // Anchors to the top-center of the current normal window on the same monitor
        let anchor = WindowRectPx {
            x: 120,
            y: 80,
            width: 1200,
            height: 760,
        };
        let anchored = resolve_mini_position(None, Some(anchor), MINI_HEIGHT, &monitors)
            .expect("anchored pos");
        assert_eq!(anchored, (120 + (1200 - MINI_WIDTH as i32) / 2, 80));

        // Maximized window on secondary monitor stays on secondary monitor's top-center
        let secondary_max = WindowRectPx {
            x: 1440,
            y: 0,
            width: 2560,
            height: 1400,
        };
        let sec_pos = resolve_mini_position(None, Some(secondary_max), MINI_HEIGHT, &monitors)
            .expect("sec pos");
        assert_eq!(
            sec_pos,
            (
                1440 + (2560 - MINI_WIDTH as i32) / 2,
                MINI_DOCK_MARGIN_LOGICAL as i32
            )
        );

        // Fallback without anchor centers near top of primary monitor instead of top-right corner
        let fallback =
            resolve_mini_position(None, None, MINI_HEIGHT, &monitors).expect("fallback pos");
        assert_eq!(
            fallback,
            (
                (1440 - MINI_WIDTH as i32) / 2,
                MINI_DOCK_MARGIN_LOGICAL as i32
            )
        );

        // Previously dragged mini position takes priority and stays clamped to its monitor
        let restored =
            resolve_mini_position(Some((200, 120)), Some(anchor), MINI_HEIGHT, &monitors)
                .expect("restored pos");
        assert_eq!(restored, (200, 120));
    }
}
