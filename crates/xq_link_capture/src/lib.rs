//! Cross-platform window/monitor/camera frame capture and replay backend.

pub mod camera;
#[cfg(target_os = "linux")]
mod camera_linux;
pub mod replay;

#[cfg(target_os = "linux")]
pub mod linux;
#[cfg(target_os = "macos")]
pub mod mac;
#[cfg(target_os = "windows")]
pub mod win;

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use xq_link_vision::{RgbaFrame, ScreenMap};

#[derive(Debug, thiserror::Error)]
pub enum CaptureError {
    #[error("capture permission denied: {0}")]
    PermissionDenied(String),
    #[error("capture source unavailable: {0}")]
    SourceUnavailable(String),
    #[error("unsupported capture source: {0}")]
    Unsupported(String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("platform capture error: {0}")]
    Platform(String),
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceKind {
    Window,
    Monitor,
    Portal,
    Replay,
    Camera,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceInfo {
    pub kind: SourceKind,
    pub id: u64,
    pub title: String,
    pub width: u32,
    pub height: u32,
    pub dpi_scale: f64,
    pub backend: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CaptureHealth {
    #[default]
    Healthy,
    BlankOrBlack,
    Frozen,
    OffSpaceOrSuspended,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowInfo {
    pub id: u64,
    pub title: String,
    pub app_name: String,
    #[serde(default)]
    pub exe_name: String,
    pub pid: u32,
    pub bounds: ScreenRect,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    pub id: u64,
    pub name: String,
    pub bounds: ScreenRect,
    pub dpi_scale: f64,
    pub is_primary: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CameraInfo {
    pub device_index: u32,
    pub name: String,
    #[serde(default)]
    pub is_continuity_or_virtual: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CameraSpec {
    pub device_index: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "value", rename_all = "snake_case")]
pub enum SourceSpec {
    Window(u64),
    Monitor(u64),
    PortalStream(String),
    Replay(PathBuf),
    Camera(CameraSpec),
}

impl SourceSpec {
    pub fn source_kind(&self) -> SourceKind {
        match self {
            SourceSpec::Window(_) => SourceKind::Window,
            SourceSpec::Monitor(_) => SourceKind::Monitor,
            SourceSpec::PortalStream(_) => SourceKind::Portal,
            SourceSpec::Replay(_) => SourceKind::Replay,
            SourceSpec::Camera(_) => SourceKind::Camera,
        }
    }
}

#[derive(Clone, Debug)]
pub struct CapturedFrame {
    pub frame: std::sync::Arc<RgbaFrame>,
    pub ts_ms: u64,
    pub screen_rect: ScreenRect,
    pub dpi_scale: f64,
    pub input_map: ScreenMap,
    pub health: CaptureHealth,
}

/// Compute an exact `ScreenMap` mapping image pixels in `frame` onto `screen_rect` input coordinates.
pub fn screen_map_for_rect(screen_rect: ScreenRect, frame_w: u32, frame_h: u32) -> ScreenMap {
    ScreenMap {
        offset_x: screen_rect.x,
        offset_y: screen_rect.y,
        scale_x: if frame_w > 0 && screen_rect.width > 0.0 {
            screen_rect.width / frame_w as f64
        } else {
            1.0
        },
        scale_y: if frame_h > 0 && screen_rect.height > 0.0 {
            screen_rect.height / frame_h as f64
        } else {
            1.0
        },
    }
}

/// Screen-recording denial, GPU surface occlusion, or failed capture often yields a near-black buffer.
pub fn frame_looks_blank(frame: &RgbaFrame) -> bool {
    let w = frame.width as usize;
    let h = frame.height as usize;
    if w < 8 || h < 8 || frame.data.len() < w * h * 4 {
        return true;
    }
    let total = w * h;
    let step = (total / 500).max(1);
    let mut sum = 0u64;
    let mut n = 0u64;
    let mut max_v = 0u8;
    let mut i = 0usize;
    while i < total {
        let o = i * 4;
        let v = frame.data[o].max(frame.data[o + 1]).max(frame.data[o + 2]);
        max_v = max_v.max(v);
        sum += u64::from(v);
        n += 1;
        i += step;
    }
    n > 0 && max_v < 14 && (sum / n) < 5
}

/// Chromium/Electron windows on another Space or fully occluded often keep a title bar
/// while releasing GPU/Metal layers, leaving a near-uniform white or flat solid interior.
pub fn frame_looks_suspended_white(frame: &RgbaFrame) -> bool {
    let w = frame.width as usize;
    let h = frame.height as usize;
    if w < 32 || h < 32 || frame.data.len() < w * h * 4 {
        return false;
    }
    let x0 = (w * 5) / 100;
    let x1 = ((w * 95) / 100).max(x0 + 1);
    let y0 = (h * 12) / 100;
    let y1 = ((h * 95) / 100).max(y0 + 1);
    let cols = 24usize;
    let rows = 24usize;

    let mut sum_y = 0.0f64;
    let mut sum_y2 = 0.0f64;
    let mut white_hits = 0usize;
    let mut n = 0usize;
    let mut min_r = 255u8;
    let mut max_r = 0u8;
    let mut min_g = 255u8;
    let mut max_g = 0u8;
    let mut min_b = 255u8;
    let mut max_b = 0u8;

    for ry in 0..rows {
        let y = y0 + (ry * (y1 - y0)) / rows;
        for rx in 0..cols {
            let x = x0 + (rx * (x1 - x0)) / cols;
            let o = (y * w + x) * 4;
            let r = frame.data[o];
            let g = frame.data[o + 1];
            let b = frame.data[o + 2];
            min_r = min_r.min(r);
            max_r = max_r.max(r);
            min_g = min_g.min(g);
            max_g = max_g.max(g);
            min_b = min_b.min(b);
            max_b = max_b.max(b);
            if r >= 232 && g >= 232 && b >= 232 {
                white_hits += 1;
            }
            let luma = 0.299 * f64::from(r) + 0.587 * f64::from(g) + 0.114 * f64::from(b);
            sum_y += luma;
            sum_y2 += luma * luma;
            n += 1;
        }
    }
    if n == 0 {
        return false;
    }
    let n_f = n as f64;
    let mean = sum_y / n_f;
    let var = (sum_y2 / n_f - mean * mean).max(0.0);
    let luma_std = var.sqrt();
    let white_ratio = white_hits as f64 / n_f;
    let rgb_span = (max_r - min_r).max(max_g - min_g).max(max_b - min_b);

    (white_ratio >= 0.92 && luma_std < 12.0) || (luma_std < 3.5 && rgb_span <= 10)
}

/// Compute crop region and `ScreenMap` for a DPI-virtualized window bitmap where the OS rendered
/// a logical client surface of `(logical_w, logical_h)` into the top-left of a physical bitmap
/// of `(phys_w, phys_h)` located at `(screen_x, screen_y)`.
pub fn resolve_virtualized_client_crop(
    screen_x: f64,
    screen_y: f64,
    phys_w: u32,
    phys_h: u32,
    logical_w: u32,
    logical_h: u32,
) -> (u32, u32, ScreenMap) {
    let cw = logical_w.clamp(1, phys_w.max(1));
    let ch = logical_h.clamp(1, phys_h.max(1));
    let map = ScreenMap {
        offset_x: screen_x,
        offset_y: screen_y,
        scale_x: phys_w.max(1) as f64 / cw as f64,
        scale_y: phys_h.max(1) as f64 / ch as f64,
    };
    (cw, ch, map)
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionState {
    Granted,
    Denied,
    #[default]
    NotRequired,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturePermissions {
    pub screen_recording: PermissionState,
    pub accessibility: PermissionState,
    #[serde(default)]
    pub camera: PermissionState,
    pub note: String,
}

pub trait FrameSource: Send {
    fn describe(&self) -> SourceInfo;
    fn grab(&mut self) -> Result<CapturedFrame, CaptureError>;
}

pub trait WindowEnumerator: Send + Sync {
    fn list_windows(&self) -> Result<Vec<WindowInfo>, CaptureError>;
    fn list_monitors(&self) -> Result<Vec<MonitorInfo>, CaptureError>;
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
struct FallbackEnumerator;

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
impl WindowEnumerator for FallbackEnumerator {
    fn list_windows(&self) -> Result<Vec<WindowInfo>, CaptureError> {
        Ok(Vec::new())
    }

    fn list_monitors(&self) -> Result<Vec<MonitorInfo>, CaptureError> {
        Ok(Vec::new())
    }
}

pub fn default_enumerator() -> Box<dyn WindowEnumerator> {
    #[cfg(target_os = "macos")]
    {
        Box::new(mac::MacEnumerator)
    }
    #[cfg(target_os = "windows")]
    {
        Box::new(win::WinEnumerator)
    }
    #[cfg(target_os = "linux")]
    {
        Box::new(linux::LinuxEnumerator)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        Box::new(FallbackEnumerator)
    }
}

pub fn open_source(spec: &SourceSpec) -> Result<Box<dyn FrameSource>, CaptureError> {
    match spec {
        SourceSpec::Replay(path) => Ok(Box::new(replay::ReplaySource::open(path)?)),
        SourceSpec::Camera(cam) => Ok(Box::new(camera::CameraSource::open(cam.clone())?)),
        SourceSpec::PortalStream(_) => Err(CaptureError::Unsupported(
            "Wayland Portal ScreenCast 流需通过桌面端 Portal 会话建立".into(),
        )),
        SourceSpec::Window(id) => open_window(*id),
        SourceSpec::Monitor(id) => open_monitor(*id),
    }
}

fn open_window(id: u64) -> Result<Box<dyn FrameSource>, CaptureError> {
    #[cfg(target_os = "macos")]
    {
        Ok(Box::new(mac::MacWindowSource::open(id)?))
    }
    #[cfg(target_os = "windows")]
    {
        Ok(Box::new(win::WinWindowSource::open(id)?))
    }
    #[cfg(target_os = "linux")]
    {
        Ok(Box::new(linux::X11CaptureSource::open_window(id)?))
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = id;
        Err(CaptureError::Unsupported(
            "当前平台不支持原生窗口截取".into(),
        ))
    }
}

fn open_monitor(id: u64) -> Result<Box<dyn FrameSource>, CaptureError> {
    #[cfg(target_os = "macos")]
    {
        Ok(Box::new(mac::MacMonitorSource::open(id)?))
    }
    #[cfg(target_os = "windows")]
    {
        Ok(Box::new(win::WinMonitorSource::open(id)?))
    }
    #[cfg(target_os = "linux")]
    {
        Ok(Box::new(linux::X11CaptureSource::open_monitor(id)?))
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = id;
        Err(CaptureError::Unsupported("当前平台不支持全屏截取".into()))
    }
}

pub fn check_screen_permission() -> PermissionState {
    #[cfg(target_os = "macos")]
    {
        mac::check_screen_permission()
    }
    #[cfg(not(target_os = "macos"))]
    {
        PermissionState::NotRequired
    }
}

pub fn open_screen_permission_settings() -> Result<(), CaptureError> {
    #[cfg(target_os = "macos")]
    {
        mac::open_screen_permission_settings()
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err(CaptureError::Unsupported(
            "当前平台无需单独配置屏幕录制权限".into(),
        ))
    }
}

pub fn list_cameras() -> Vec<CameraInfo> {
    camera::list_cameras()
}

pub fn check_camera_permission() -> PermissionState {
    camera::check_camera_permission()
}

pub fn open_camera_permission_settings() -> Result<(), CaptureError> {
    camera::open_camera_permission_settings()
}

pub fn camera_unavailable_reason() -> Option<String> {
    camera::camera_unavailable_reason()
}

#[cfg(test)]
mod tests {
    use std::time::{SystemTime, UNIX_EPOCH};

    use image::{ImageFormat, Rgba, RgbaImage};

    use super::*;

    #[test]
    fn replay_source_reads_sequence_and_camera_returns_unsupported() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("xq_capture_replay_{stamp}"));
        std::fs::create_dir_all(&dir).unwrap();

        for (idx, c) in [(1, 30u8), (2, 180u8)] {
            let mut img = RgbaImage::new(64, 64);
            for p in img.pixels_mut() {
                *p = Rgba([c, c, c, 255]);
            }
            img.save_with_format(dir.join(format!("frame_{idx:02}.png")), ImageFormat::Png)
                .unwrap();
        }

        let mut src = open_source(&SourceSpec::Replay(dir.clone())).expect("open replay");
        assert_eq!(src.describe().kind, SourceKind::Replay);
        let f1 = src.grab().unwrap();
        let f2 = src.grab().unwrap();
        let f3 = src.grab().unwrap(); // holds last frame
        assert_eq!(f1.frame.data[0], 30);
        assert_eq!(f2.frame.data[0], 180);
        assert_eq!(f3.frame.data[0], 180);

        let cam_err = open_source(&SourceSpec::Camera(CameraSpec {
            device_index: 999,
            width: 1280,
            height: 720,
        }));
        assert!(cam_err.is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn screen_map_handles_retina_and_windows_dpi_virtualization() {
        // macOS Retina 2x: 1000x800 logical rect, 2000x1600 pixel frame -> 0.5 pt/px
        let mac_map = screen_map_for_rect(
            ScreenRect {
                x: 120.0,
                y: 80.0,
                width: 1000.0,
                height: 800.0,
            },
            2000,
            1600,
        );
        let (sx, sy) = mac_map.image_to_screen(1000.0, 800.0);
        assert!((sx - 620.0).abs() < 1e-6);
        assert!((sy - 480.0).abs() < 1e-6);

        // Windows 150% DPI-unaware window in PrintWindow: physical 1500x1200, logical 1000x800
        let (cw, ch, win_map) =
            resolve_virtualized_client_crop(300.0, 200.0, 1500, 1200, 1000, 800);
        assert_eq!((cw, ch), (1000, 800));
        let (wsx, wsy) = win_map.image_to_screen(500.0, 400.0);
        assert!((wsx - 1050.0).abs() < 1e-6);
        assert!((wsy - 800.0).abs() < 1e-6);
    }

    #[test]
    fn frame_looks_blank_detects_black_vs_content() {
        let black = RgbaFrame::new(32, 32, vec![0u8; 32 * 32 * 4]).unwrap();
        assert!(frame_looks_blank(&black));
        let mut lit = vec![0u8; 32 * 32 * 4];
        for px in lit.chunks_exact_mut(4) {
            px[0] = 200;
            px[1] = 170;
            px[2] = 120;
            px[3] = 255;
        }
        let ok = RgbaFrame::new(32, 32, lit).unwrap();
        assert!(!frame_looks_blank(&ok));
    }

    #[test]
    fn frame_looks_suspended_white_detects_white_and_flat_with_titlebar_and_rejects_board() {
        let (w, h) = (160u32, 160u32);
        let title_rows = (h * 8) / 100;

        // 1) White Electron interior with a dark title bar across top 8%
        let mut white_data = vec![255u8; (w * h * 4) as usize];
        for y in 0..title_rows {
            for x in 0..w {
                let o = ((y * w + x) * 4) as usize;
                white_data[o] = 45;
                white_data[o + 1] = 48;
                white_data[o + 2] = 52;
            }
        }
        let white_frame = RgbaFrame::new(w, h, white_data).unwrap();
        assert!(frame_looks_suspended_white(&white_frame));

        // 2) Flat dark-mode Electron shell with top title bar
        let mut flat_data = vec![30u8; (w * h * 4) as usize];
        for px in flat_data.chunks_exact_mut(4) {
            px[2] = 32;
            px[3] = 255;
        }
        for y in 0..title_rows {
            for x in 0..w {
                let o = ((y * w + x) * 4) as usize;
                flat_data[o] = 200;
                flat_data[o + 1] = 200;
                flat_data[o + 2] = 200;
            }
        }
        let flat_frame = RgbaFrame::new(w, h, flat_data).unwrap();
        assert!(frame_looks_suspended_white(&flat_frame));

        // 3) Live board texture (wood fill + dark grid lines) must not trigger
        let mut board_data = vec![0u8; (w * h * 4) as usize];
        for y in 0..h {
            for x in 0..w {
                let o = ((y * w + x) * 4) as usize;
                let on_line = x % 16 == 0 || y % 16 == 0;
                board_data[o] = if on_line { 40 } else { 220 };
                board_data[o + 1] = if on_line { 25 } else { 180 };
                board_data[o + 2] = if on_line { 15 } else { 120 };
                board_data[o + 3] = 255;
            }
        }
        let board_frame = RgbaFrame::new(w, h, board_data).unwrap();
        assert!(!frame_looks_suspended_white(&board_frame));
    }
}
