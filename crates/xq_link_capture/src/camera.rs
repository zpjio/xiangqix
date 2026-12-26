//! Native system camera capture (UVC / macOS Continuity Camera / virtual cameras).
//!
//! Uses lightweight OS-native bridges without heavy third-party capture crates:
//! - macOS: AVFoundation (`src/mac_cam.m`)
//! - Windows: Media Foundation `IMFSourceReader` (`src/win_cam.cpp`)
//! - Linux: Pure-Rust V4L2 (`src/camera_linux.rs`)

use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use xq_link_vision::{RgbaFrame, ScreenMap};

use crate::{
    CameraInfo, CameraSpec, CaptureError, CaptureHealth, CapturedFrame, FrameSource,
    PermissionState, ScreenRect, SourceInfo, SourceKind,
};

pub const DEFAULT_CAMERA_WIDTH: u32 = 1280;
pub const DEFAULT_CAMERA_HEIGHT: u32 = 720;
pub const MIN_CAMERA_WIDTH: u32 = 320;
pub const MIN_CAMERA_HEIGHT: u32 = 240;
pub const MAX_CAMERA_WIDTH: u32 = 1920;
pub const MAX_CAMERA_HEIGHT: u32 = 1080;

/// Minimum interval between camera grabs (~5 fps ceiling) to keep CPU/vision load bounded.
const MIN_CAMERA_GRAB_INTERVAL: Duration = Duration::from_millis(200);
const CAMERA_GRAB_TIMEOUT_MS: u32 = 2500;
/// Continuity Camera (wireless iPhone) often takes 3-5s to wake and deliver its first frame.
const CAMERA_FIRST_GRAB_TIMEOUT_MS: u32 = 6500;

/// Clamp requested camera dimensions into `[320..=1920] x [240..=1080]`,
/// defaulting unset (`0`) dimensions to `1280x720`.
pub fn normalize_camera_spec(spec: CameraSpec) -> CameraSpec {
    let w = if spec.width == 0 {
        DEFAULT_CAMERA_WIDTH
    } else {
        spec.width.clamp(MIN_CAMERA_WIDTH, MAX_CAMERA_WIDTH)
    };
    let h = if spec.height == 0 {
        DEFAULT_CAMERA_HEIGHT
    } else {
        spec.height.clamp(MIN_CAMERA_HEIGHT, MAX_CAMERA_HEIGHT)
    };
    CameraSpec {
        device_index: spec.device_index,
        width: w,
        height: h,
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Convert packed YUYV (4:2:2) bytes to RGBA8888.
pub fn yuyv_to_rgba(src: &[u8], width: u32, height: u32) -> Result<Vec<u8>, CaptureError> {
    let w = width as usize;
    let h = height as usize;
    let expected = w
        .checked_mul(h)
        .and_then(|n| n.checked_mul(2))
        .ok_or_else(|| CaptureError::Platform("摄像头分辨率溢出".into()))?;
    if src.len() < expected {
        return Err(CaptureError::Platform(format!(
            "YUYV 摄像头帧字节不足（实际 {}，期望 {}）",
            src.len(),
            expected
        )));
    }
    let mut out = vec![0u8; w * h * 4];
    let clamp_u8 = |v: i32| v.clamp(0, 255) as u8;
    let pair_count = (w * h) / 2;
    for i in 0..pair_count {
        let s = i * 4;
        let y0 = i32::from(src[s]);
        let u = i32::from(src[s + 1]) - 128;
        let y1 = i32::from(src[s + 2]);
        let v = i32::from(src[s + 3]) - 128;

        let r_off = (359 * v) >> 8;
        let g_off = (-88 * u - 183 * v) >> 8;
        let b_off = (454 * u) >> 8;

        let d0 = i * 8;
        out[d0] = clamp_u8(y0 + r_off);
        out[d0 + 1] = clamp_u8(y0 + g_off);
        out[d0 + 2] = clamp_u8(y0 + b_off);
        out[d0 + 3] = 255;

        out[d0 + 4] = clamp_u8(y1 + r_off);
        out[d0 + 5] = clamp_u8(y1 + g_off);
        out[d0 + 6] = clamp_u8(y1 + b_off);
        out[d0 + 7] = 255;
    }
    Ok(out)
}

#[cfg(target_os = "macos")]
mod platform {
    use std::ffi::{c_char, c_void, CStr};
    use std::process::Command;

    use super::*;

    #[repr(C)]
    struct XqMacCameraEntry {
        device_index: u32,
        is_continuity_or_virtual: u8,
        name: [c_char; 256],
    }

    extern "C" {
        fn xq_mac_camera_is_tcc_safe() -> i32;
        fn xq_mac_camera_auth_status() -> i32;
        fn xq_mac_camera_list(out_buf: *mut XqMacCameraEntry, max_count: i32) -> i32;
        fn xq_mac_camera_open(
            device_index: u32,
            req_w: u32,
            req_h: u32,
            err_buf: *mut c_char,
            err_cap: usize,
        ) -> *mut c_void;
        fn xq_mac_camera_grab(
            handle: *mut c_void,
            timeout_ms: u32,
            out_rgba: *mut *mut u8,
            out_w: *mut u32,
            out_h: *mut u32,
        ) -> i32;
        fn xq_mac_camera_free_buf(buf: *mut u8);
        fn xq_mac_camera_close(handle: *mut c_void);
    }

    pub fn unavailable_reason() -> Option<String> {
        if unsafe { xq_mac_camera_is_tcc_safe() } == 0 {
            Some(
                "当前为未打包开发版（非 .app 包），macOS 暂不枚举摄像头；请使用打包版 .app 测试"
                    .to_string(),
            )
        } else {
            None
        }
    }

    pub fn check_permission() -> PermissionState {
        match unsafe { xq_mac_camera_auth_status() } {
            2 => PermissionState::Granted,
            1 => PermissionState::Denied,
            // NotDetermined: opening a camera will trigger the native macOS consent prompt.
            _ => PermissionState::NotRequired,
        }
    }

    pub fn open_permission_settings() -> Result<(), CaptureError> {
        let status = Command::new("open")
            .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Camera")
            .status()
            .map_err(|e| CaptureError::Platform(format!("无法打开系统摄像头权限设置：{e}")))?;
        if status.success() {
            Ok(())
        } else {
            Err(CaptureError::Platform("打开系统摄像头权限设置失败".into()))
        }
    }

    pub fn list_cameras() -> Vec<CameraInfo> {
        let mut entries: Vec<XqMacCameraEntry> = (0..32)
            .map(|_| XqMacCameraEntry {
                device_index: 0,
                is_continuity_or_virtual: 0,
                name: [0; 256],
            })
            .collect();
        let count = unsafe { xq_mac_camera_list(entries.as_mut_ptr(), entries.len() as i32) };
        if count <= 0 {
            return Vec::new();
        }
        entries
            .into_iter()
            .take(count as usize)
            .map(|e| {
                let raw = unsafe { CStr::from_ptr(e.name.as_ptr()) }
                    .to_string_lossy()
                    .trim()
                    .to_string();
                let name = if raw.is_empty() {
                    format!("摄像头 #{}", e.device_index)
                } else {
                    raw
                };
                CameraInfo {
                    device_index: e.device_index,
                    name,
                    is_continuity_or_virtual: e.is_continuity_or_virtual != 0,
                }
            })
            .collect()
    }

    pub struct NativeCamera {
        handle: *mut c_void,
        name: String,
    }

    unsafe impl Send for NativeCamera {}

    impl NativeCamera {
        pub fn open(spec: CameraSpec) -> Result<Self, CaptureError> {
            let name = list_cameras()
                .into_iter()
                .find(|c| c.device_index == spec.device_index)
                .map(|c| c.name)
                .unwrap_or_else(|| format!("摄像头 #{}", spec.device_index));

            let mut err_buf = [0 as c_char; 512];
            let handle = unsafe {
                xq_mac_camera_open(
                    spec.device_index,
                    spec.width,
                    spec.height,
                    err_buf.as_mut_ptr(),
                    err_buf.len(),
                )
            };
            if handle.is_null() {
                let msg = unsafe { CStr::from_ptr(err_buf.as_ptr()) }
                    .to_string_lossy()
                    .trim()
                    .to_string();
                let err_text = if msg.is_empty() {
                    "无法打开系统摄像头".to_string()
                } else {
                    msg
                };
                if check_permission() == PermissionState::Denied {
                    return Err(CaptureError::PermissionDenied(err_text));
                }
                return Err(CaptureError::SourceUnavailable(err_text));
            }
            Ok(Self { handle, name })
        }

        pub fn name(&self) -> &str {
            &self.name
        }

        pub fn grab(&mut self, timeout_ms: u32) -> Result<RgbaFrame, CaptureError> {
            let mut ptr: *mut u8 = std::ptr::null_mut();
            let mut w = 0u32;
            let mut h = 0u32;
            let rc =
                unsafe { xq_mac_camera_grab(self.handle, timeout_ms, &mut ptr, &mut w, &mut h) };
            if rc != 0 || ptr.is_null() || w == 0 || h == 0 {
                if !ptr.is_null() {
                    unsafe { xq_mac_camera_free_buf(ptr) };
                }
                return Err(CaptureError::Platform(
                    "读取摄像头画面超时，请确认设备未被占用且镜头正常".into(),
                ));
            }
            let len = (w as usize) * (h as usize) * 4;
            let data = unsafe { std::slice::from_raw_parts(ptr, len) }.to_vec();
            unsafe { xq_mac_camera_free_buf(ptr) };
            Ok(RgbaFrame {
                width: w,
                height: h,
                data,
            })
        }
    }

    impl Drop for NativeCamera {
        fn drop(&mut self) {
            if !self.handle.is_null() {
                unsafe { xq_mac_camera_close(self.handle) };
                self.handle = std::ptr::null_mut();
            }
        }
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use std::ffi::{c_char, c_void, CStr};

    use super::*;

    #[repr(C)]
    struct XqWinCameraEntry {
        device_index: u32,
        is_continuity_or_virtual: u8,
        name: [c_char; 256],
    }

    extern "C" {
        fn xq_win_camera_list(out_buf: *mut XqWinCameraEntry, max_count: i32) -> i32;
        fn xq_win_camera_open(
            device_index: u32,
            req_w: u32,
            req_h: u32,
            err_buf: *mut c_char,
            err_cap: usize,
        ) -> *mut c_void;
        fn xq_win_camera_grab(
            handle: *mut c_void,
            timeout_ms: u32,
            out_rgba: *mut *mut u8,
            out_w: *mut u32,
            out_h: *mut u32,
        ) -> i32;
        fn xq_win_camera_free_buf(buf: *mut u8);
        fn xq_win_camera_close(handle: *mut c_void);
    }

    pub fn check_permission() -> PermissionState {
        PermissionState::NotRequired
    }

    pub fn open_permission_settings() -> Result<(), CaptureError> {
        let _ = std::process::Command::new("cmd")
            .args(["/C", "start", "", "ms-settings:privacy-webcam"])
            .status();
        Ok(())
    }

    pub fn list_cameras() -> Vec<CameraInfo> {
        let mut entries: Vec<XqWinCameraEntry> = (0..32)
            .map(|_| XqWinCameraEntry {
                device_index: 0,
                is_continuity_or_virtual: 0,
                name: [0; 256],
            })
            .collect();
        let count = unsafe { xq_win_camera_list(entries.as_mut_ptr(), entries.len() as i32) };
        if count <= 0 {
            return Vec::new();
        }
        entries
            .into_iter()
            .take(count as usize)
            .map(|e| {
                let raw = unsafe { CStr::from_ptr(e.name.as_ptr()) }
                    .to_string_lossy()
                    .trim()
                    .to_string();
                let name = if raw.is_empty() {
                    format!("摄像头 #{}", e.device_index)
                } else {
                    raw
                };
                CameraInfo {
                    device_index: e.device_index,
                    name,
                    is_continuity_or_virtual: e.is_continuity_or_virtual != 0,
                }
            })
            .collect()
    }

    pub struct NativeCamera {
        handle: *mut c_void,
        name: String,
    }

    unsafe impl Send for NativeCamera {}

    impl NativeCamera {
        pub fn open(spec: CameraSpec) -> Result<Self, CaptureError> {
            let name = list_cameras()
                .into_iter()
                .find(|c| c.device_index == spec.device_index)
                .map(|c| c.name)
                .unwrap_or_else(|| format!("摄像头 #{}", spec.device_index));

            let mut err_buf = [0 as c_char; 512];
            let handle = unsafe {
                xq_win_camera_open(
                    spec.device_index,
                    spec.width,
                    spec.height,
                    err_buf.as_mut_ptr(),
                    err_buf.len(),
                )
            };
            if handle.is_null() {
                let msg = unsafe { CStr::from_ptr(err_buf.as_ptr()) }
                    .to_string_lossy()
                    .trim()
                    .to_string();
                let err_text = if msg.is_empty() {
                    "无法打开系统摄像头".to_string()
                } else {
                    msg
                };
                return Err(CaptureError::SourceUnavailable(err_text));
            }
            Ok(Self { handle, name })
        }

        pub fn name(&self) -> &str {
            &self.name
        }

        pub fn grab(&mut self, timeout_ms: u32) -> Result<RgbaFrame, CaptureError> {
            let mut ptr: *mut u8 = std::ptr::null_mut();
            let mut w = 0u32;
            let mut h = 0u32;
            let rc =
                unsafe { xq_win_camera_grab(self.handle, timeout_ms, &mut ptr, &mut w, &mut h) };
            if rc != 0 || ptr.is_null() || w == 0 || h == 0 || w > 16384 || h > 16384 {
                if !ptr.is_null() {
                    unsafe { xq_win_camera_free_buf(ptr) };
                }
                return Err(CaptureError::Platform(
                    "读取摄像头画面超时，请确认设备未被其他程序占用".into(),
                ));
            }
            let Some(len) = (w as usize)
                .checked_mul(h as usize)
                .and_then(|px| px.checked_mul(4))
            else {
                unsafe { xq_win_camera_free_buf(ptr) };
                return Err(CaptureError::Platform("摄像头画面尺寸异常".into()));
            };
            let data = unsafe { std::slice::from_raw_parts(ptr, len) }.to_vec();
            unsafe { xq_win_camera_free_buf(ptr) };
            Ok(RgbaFrame {
                width: w,
                height: h,
                data,
            })
        }
    }

    impl Drop for NativeCamera {
        fn drop(&mut self) {
            if !self.handle.is_null() {
                unsafe { xq_win_camera_close(self.handle) };
                self.handle = std::ptr::null_mut();
            }
        }
    }
}

#[cfg(target_os = "linux")]
mod platform {
    use super::*;

    pub fn check_permission() -> PermissionState {
        PermissionState::NotRequired
    }

    pub fn open_permission_settings() -> Result<(), CaptureError> {
        Err(CaptureError::Unsupported(
            "Linux 无需单独打开摄像头权限设置，请确认当前用户在 video 用户组".into(),
        ))
    }

    pub fn list_cameras() -> Vec<CameraInfo> {
        crate::camera_linux::list_cameras()
    }

    pub struct NativeCamera {
        inner: crate::camera_linux::LinuxCamera,
    }

    impl NativeCamera {
        pub fn open(spec: CameraSpec) -> Result<Self, CaptureError> {
            let inner =
                crate::camera_linux::LinuxCamera::open(spec.device_index, spec.width, spec.height)?;
            Ok(Self { inner })
        }

        pub fn name(&self) -> &str {
            self.inner.name()
        }

        pub fn grab(&mut self, timeout_ms: u32) -> Result<RgbaFrame, CaptureError> {
            self.inner.grab(timeout_ms as i32)
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
mod platform {
    use super::*;

    pub fn check_permission() -> PermissionState {
        PermissionState::NotRequired
    }

    pub fn open_permission_settings() -> Result<(), CaptureError> {
        Err(CaptureError::Unsupported(
            "当前平台暂不支持摄像头权限设置".into(),
        ))
    }

    pub fn list_cameras() -> Vec<CameraInfo> {
        Vec::new()
    }

    pub struct NativeCamera;

    impl NativeCamera {
        pub fn open(_spec: CameraSpec) -> Result<Self, CaptureError> {
            Err(CaptureError::Unsupported(
                "当前平台暂不支持原生摄像头采集".into(),
            ))
        }

        pub fn name(&self) -> &str {
            "Camera"
        }

        pub fn grab(&mut self, _timeout_ms: u32) -> Result<RgbaFrame, CaptureError> {
            Err(CaptureError::Unsupported(
                "当前平台暂不支持原生摄像头采集".into(),
            ))
        }
    }
}

/// Enumerate available system video capture devices (UVC, iPhone Continuity Camera, virtual cameras).
pub fn list_cameras() -> Vec<CameraInfo> {
    platform::list_cameras()
}

pub fn check_camera_permission() -> PermissionState {
    platform::check_permission()
}

pub fn open_camera_permission_settings() -> Result<(), CaptureError> {
    platform::open_permission_settings()
}

pub fn camera_unavailable_reason() -> Option<String> {
    #[cfg(target_os = "macos")]
    {
        platform::unavailable_reason()
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

pub struct CameraSource {
    spec: CameraSpec,
    native: platform::NativeCamera,
    last_grab: Option<Instant>,
}

impl CameraSource {
    pub fn open(spec: CameraSpec) -> Result<Self, CaptureError> {
        let normalized = normalize_camera_spec(spec);
        let native = platform::NativeCamera::open(normalized.clone())?;
        Ok(Self {
            spec: normalized,
            native,
            last_grab: None,
        })
    }
}

impl FrameSource for CameraSource {
    fn describe(&self) -> SourceInfo {
        let backend = if cfg!(target_os = "macos") {
            "avfoundation"
        } else if cfg!(target_os = "windows") {
            "media_foundation"
        } else if cfg!(target_os = "linux") {
            "v4l2"
        } else {
            "unsupported"
        };
        SourceInfo {
            kind: SourceKind::Camera,
            id: u64::from(self.spec.device_index),
            title: self.native.name().to_string(),
            width: self.spec.width,
            height: self.spec.height,
            dpi_scale: 1.0,
            backend: backend.to_string(),
        }
    }

    fn grab(&mut self) -> Result<CapturedFrame, CaptureError> {
        if let Some(prev) = self.last_grab {
            let elapsed = prev.elapsed();
            if elapsed < MIN_CAMERA_GRAB_INTERVAL {
                std::thread::sleep(MIN_CAMERA_GRAB_INTERVAL - elapsed);
            }
        }
        let timeout_ms = if self.last_grab.is_none() {
            CAMERA_FIRST_GRAB_TIMEOUT_MS
        } else {
            CAMERA_GRAB_TIMEOUT_MS
        };
        let frame = self.native.grab(timeout_ms)?;
        self.last_grab = Some(Instant::now());
        let rect = ScreenRect {
            x: 0.0,
            y: 0.0,
            width: f64::from(frame.width),
            height: f64::from(frame.height),
        };
        Ok(CapturedFrame {
            frame: std::sync::Arc::new(frame),
            ts_ms: now_ms(),
            screen_rect: rect,
            dpi_scale: 1.0,
            input_map: ScreenMap::default(),
            health: CaptureHealth::Healthy,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_camera_spec_defaults_and_clamps() {
        let def = normalize_camera_spec(CameraSpec {
            device_index: 1,
            width: 0,
            height: 0,
        });
        assert_eq!(def.device_index, 1);
        assert_eq!(def.width, DEFAULT_CAMERA_WIDTH);
        assert_eq!(def.height, DEFAULT_CAMERA_HEIGHT);

        let hi = normalize_camera_spec(CameraSpec {
            device_index: 0,
            width: 3840,
            height: 2160,
        });
        assert_eq!(hi.width, MAX_CAMERA_WIDTH);
        assert_eq!(hi.height, MAX_CAMERA_HEIGHT);

        let lo = normalize_camera_spec(CameraSpec {
            device_index: 0,
            width: 100,
            height: 80,
        });
        assert_eq!(lo.width, MIN_CAMERA_WIDTH);
        assert_eq!(lo.height, MIN_CAMERA_HEIGHT);
    }

    #[test]
    fn yuyv_to_rgba_converts_neutral_gray_pixels() {
        // Y=128, U=128, V=128 -> R=128, G=128, B=128, A=255
        let yuyv = [128u8, 128, 200, 128];
        let rgba = yuyv_to_rgba(&yuyv, 2, 1).expect("convert");
        assert_eq!(rgba, vec![128, 128, 128, 255, 200, 200, 200, 255]);
    }
}
