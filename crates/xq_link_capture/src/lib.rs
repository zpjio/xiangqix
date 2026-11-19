//! Cross-platform window/monitor frame capture, replay backend, and camera stub.

pub mod camera;
pub mod replay;

#[cfg(target_os = "linux")]
pub mod linux;
#[cfg(target_os = "macos")]
pub mod mac;
#[cfg(target_os = "windows")]
pub mod win;

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use xq_link_vision::RgbaFrame;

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

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowInfo {
    pub id: u64,
    pub title: String,
    pub app_name: String,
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
    pub frame: RgbaFrame,
    pub ts_ms: u64,
    pub screen_rect: ScreenRect,
    pub dpi_scale: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionState {
    Granted,
    Denied,
    NotRequired,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturePermissions {
    pub screen_recording: PermissionState,
    pub accessibility: PermissionState,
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
            device_index: 0,
            width: 1280,
            height: 720,
        }));
        assert!(matches!(cam_err, Err(CaptureError::Unsupported(_))));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
