use std::ffi::{c_char, c_void, CStr, CString};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use xq_link_vision::RgbaFrame;

use crate::{
    CaptureError, CapturedFrame, FrameSource, MonitorInfo, PermissionState, ScreenRect, SourceInfo,
    SourceKind, WindowEnumerator, WindowInfo,
};

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
struct CGPoint {
    x: f64,
    y: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
struct CGSize {
    width: f64,
    height: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
struct CGRect {
    origin: CGPoint,
    size: CGSize,
}

const K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY: u32 = 1 << 0;
const K_CG_WINDOW_LIST_OPTION_INCLUDING_WINDOW: u32 = 1 << 3;
const K_CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS: u32 = 1 << 4;
const K_CG_WINDOW_IMAGE_BOUNDS_IGNORE_FRAMING: u32 = 1 << 0;
const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
const K_CF_NUMBER_SINT64_TYPE: isize = 4;

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    static CGRectNull: CGRect;
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
    fn CGWindowListCopyWindowInfo(option: u32, relative_to_window: u32) -> *const c_void;
    fn CGWindowListCreateImage(
        screen_bounds: CGRect,
        list_option: u32,
        window_id: u32,
        image_option: u32,
    ) -> *const c_void;
    fn CGGetActiveDisplayList(
        max_displays: u32,
        active_displays: *mut u32,
        display_count: *mut u32,
    ) -> i32;
    fn CGMainDisplayID() -> u32;
    fn CGDisplayBounds(display: u32) -> CGRect;
    fn CGDisplayPixelsWide(display: u32) -> usize;
    fn CGDisplayPixelsHigh(display: u32) -> usize;
    fn CGDisplayCreateImage(display: u32) -> *const c_void;
    fn CGImageGetWidth(image: *const c_void) -> usize;
    fn CGImageGetHeight(image: *const c_void) -> usize;
    fn CGImageGetBitsPerPixel(image: *const c_void) -> usize;
    fn CGImageGetBytesPerRow(image: *const c_void) -> usize;
    fn CGImageGetBitmapInfo(image: *const c_void) -> u32;
    fn CGImageGetDataProvider(image: *const c_void) -> *const c_void;
    fn CGDataProviderCopyData(provider: *const c_void) -> *const c_void;
    fn CGRectMakeWithDictionaryRepresentation(dict: *const c_void, rect: *mut CGRect) -> bool;
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRelease(cf: *const c_void);
    fn CFArrayGetCount(the_array: *const c_void) -> isize;
    fn CFArrayGetValueAtIndex(the_array: *const c_void, idx: isize) -> *const c_void;
    fn CFDictionaryGetValue(the_dict: *const c_void, key: *const c_void) -> *const c_void;
    fn CFStringCreateWithCString(
        alloc: *const c_void,
        c_str: *const c_char,
        encoding: u32,
    ) -> *const c_void;
    fn CFStringGetCString(
        the_string: *const c_void,
        buffer: *mut c_char,
        buffer_size: isize,
        encoding: u32,
    ) -> bool;
    fn CFNumberGetValue(number: *const c_void, the_type: isize, value_ptr: *mut c_void) -> bool;
    fn CFDataGetLength(the_data: *const c_void) -> isize;
    fn CFDataGetBytePtr(the_data: *const c_void) -> *const u8;
}

struct CfGuard(*const c_void);

impl Drop for CfGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CFRelease(self.0) };
        }
    }
}

fn cf_str(s: &str) -> Option<CfGuard> {
    let cs = CString::new(s).ok()?;
    let ptr = unsafe {
        CFStringCreateWithCString(std::ptr::null(), cs.as_ptr(), K_CF_STRING_ENCODING_UTF8)
    };
    if ptr.is_null() {
        None
    } else {
        Some(CfGuard(ptr))
    }
}

unsafe fn dict_i64(dict: *const c_void, key: &str) -> Option<i64> {
    let k = cf_str(key)?;
    let val = CFDictionaryGetValue(dict, k.0);
    if val.is_null() {
        return None;
    }
    let mut out: i64 = 0;
    if CFNumberGetValue(val, K_CF_NUMBER_SINT64_TYPE, (&mut out as *mut i64).cast()) {
        Some(out)
    } else {
        None
    }
}

unsafe fn dict_str(dict: *const c_void, key: &str) -> Option<String> {
    let k = cf_str(key)?;
    let val = CFDictionaryGetValue(dict, k.0);
    if val.is_null() {
        return None;
    }
    let mut buf = [0i8; 512];
    if CFStringGetCString(
        val,
        buf.as_mut_ptr(),
        buf.len() as isize,
        K_CF_STRING_ENCODING_UTF8,
    ) {
        let s = CStr::from_ptr(buf.as_ptr()).to_string_lossy().into_owned();
        Some(s)
    } else {
        None
    }
}

unsafe fn dict_rect(dict: *const c_void, key: &str) -> Option<CGRect> {
    let k = cf_str(key)?;
    let val = CFDictionaryGetValue(dict, k.0);
    if val.is_null() {
        return None;
    }
    let mut rect = CGRect::default();
    if CGRectMakeWithDictionaryRepresentation(val, &mut rect) {
        Some(rect)
    } else {
        None
    }
}

pub fn check_screen_permission() -> PermissionState {
    let ok = unsafe { CGPreflightScreenCaptureAccess() };
    if ok {
        PermissionState::Granted
    } else {
        PermissionState::Denied
    }
}

pub fn request_screen_permission() -> bool {
    unsafe { CGRequestScreenCaptureAccess() }
}

pub fn open_screen_permission_settings() -> Result<(), CaptureError> {
    Command::new("open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
        .spawn()
        .map_err(|e| CaptureError::Platform(e.to_string()))?;
    Ok(())
}

pub struct MacEnumerator;

impl WindowEnumerator for MacEnumerator {
    fn list_windows(&self) -> Result<Vec<WindowInfo>, CaptureError> {
        let opts =
            K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY | K_CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS;
        let arr = unsafe { CfGuard(CGWindowListCopyWindowInfo(opts, 0)) };
        if arr.0.is_null() {
            return Ok(Vec::new());
        }
        let count = unsafe { CFArrayGetCount(arr.0) };
        let own_pid = std::process::id();
        let mut out = Vec::new();
        for i in 0..count {
            let dict = unsafe { CFArrayGetValueAtIndex(arr.0, i) };
            if dict.is_null() {
                continue;
            }
            let layer = unsafe { dict_i64(dict, "kCGWindowLayer") }.unwrap_or(-1);
            if layer != 0 {
                continue;
            }
            let wid = match unsafe { dict_i64(dict, "kCGWindowNumber") } {
                Some(id) if id > 0 => id as u64,
                _ => continue,
            };
            let pid = unsafe { dict_i64(dict, "kCGWindowOwnerPID") }
                .unwrap_or(0)
                .max(0) as u32;
            if pid == own_pid {
                continue;
            }
            let rect = unsafe { dict_rect(dict, "kCGWindowBounds") }.unwrap_or_default();
            if rect.size.width < 160.0 || rect.size.height < 160.0 {
                continue;
            }
            let owner = unsafe { dict_str(dict, "kCGWindowOwnerName") }.unwrap_or_default();
            let title_raw = unsafe { dict_str(dict, "kCGWindowName") }.unwrap_or_default();
            let title = if title_raw.is_empty() {
                owner.clone()
            } else {
                title_raw
            };
            if title.is_empty() {
                continue;
            }
            out.push(WindowInfo {
                id: wid,
                title,
                app_name: owner,
                pid,
                bounds: ScreenRect {
                    x: rect.origin.x,
                    y: rect.origin.y,
                    width: rect.size.width,
                    height: rect.size.height,
                },
            });
        }
        Ok(out)
    }

    fn list_monitors(&self) -> Result<Vec<MonitorInfo>, CaptureError> {
        let mut ids = [0u32; 16];
        let mut count: u32 = 0;
        let rc = unsafe { CGGetActiveDisplayList(16, ids.as_mut_ptr(), &mut count) };
        if rc != 0 {
            return Err(CaptureError::Platform(format!(
                "CGGetActiveDisplayList error {rc}"
            )));
        }
        let main_id = unsafe { CGMainDisplayID() };
        let mut out = Vec::new();
        for &did in &ids[..(count as usize).min(16)] {
            let bounds = unsafe { CGDisplayBounds(did) };
            let px_w = unsafe { CGDisplayPixelsWide(did) } as u32;
            let px_h = unsafe { CGDisplayPixelsHigh(did) } as u32;
            let scale = if bounds.size.width > 1.0 {
                px_w as f64 / bounds.size.width
            } else {
                1.0
            };
            out.push(MonitorInfo {
                id: did as u64,
                name: if did == main_id {
                    format!("主显示器 ({px_w}×{px_h})")
                } else {
                    format!("显示器 {did} ({px_w}×{px_h})")
                },
                bounds: ScreenRect {
                    x: bounds.origin.x,
                    y: bounds.origin.y,
                    width: bounds.size.width,
                    height: bounds.size.height,
                },
                dpi_scale: scale,
                is_primary: did == main_id,
            });
        }
        Ok(out)
    }
}

pub struct MacWindowSource {
    window_id: u64,
    last_info: SourceInfo,
}

impl MacWindowSource {
    pub fn open(window_id: u64) -> Result<Self, CaptureError> {
        if check_screen_permission() == PermissionState::Denied {
            let _ = request_screen_permission();
            return Err(CaptureError::PermissionDenied(
                "请在系统设置 → 隐私与安全性 → 屏幕录制 中授权象棋X".into(),
            ));
        }
        let meta = MacEnumerator
            .list_windows()?
            .into_iter()
            .find(|w| w.id == window_id);
        let title = meta
            .as_ref()
            .map(|w| w.title.clone())
            .unwrap_or_else(|| format!("窗口 #{window_id}"));
        Ok(Self {
            window_id,
            last_info: SourceInfo {
                kind: SourceKind::Window,
                id: window_id,
                title,
                width: meta.as_ref().map(|m| m.bounds.width as u32).unwrap_or(0),
                height: meta.as_ref().map(|m| m.bounds.height as u32).unwrap_or(0),
                dpi_scale: 1.0,
                backend: "coregraphics".to_string(),
            },
        })
    }
}

impl FrameSource for MacWindowSource {
    fn describe(&self) -> SourceInfo {
        self.last_info.clone()
    }

    fn grab(&mut self) -> Result<CapturedFrame, CaptureError> {
        if check_screen_permission() == PermissionState::Denied {
            return Err(CaptureError::PermissionDenied(
                "缺少 macOS 屏幕录制权限".into(),
            ));
        }
        let win_rect = MacEnumerator
            .list_windows()?
            .into_iter()
            .find(|w| w.id == self.window_id)
            .map(|w| w.bounds)
            .ok_or_else(|| {
                CaptureError::SourceUnavailable(format!(
                    "目标窗口 #{} 已关闭或最小化",
                    self.window_id
                ))
            })?;

        let img = unsafe {
            CfGuard(CGWindowListCreateImage(
                CGRectNull,
                K_CG_WINDOW_LIST_OPTION_INCLUDING_WINDOW,
                self.window_id as u32,
                K_CG_WINDOW_IMAGE_BOUNDS_IGNORE_FRAMING,
            ))
        };
        if img.0.is_null() {
            return Err(CaptureError::SourceUnavailable(
                "无法截取目标窗口图像".into(),
            ));
        }
        let frame = cg_image_to_rgba(img.0)?;
        let scale = if win_rect.width > 1.0 {
            frame.width as f64 / win_rect.width
        } else {
            1.0
        };
        self.last_info.width = frame.width;
        self.last_info.height = frame.height;
        self.last_info.dpi_scale = scale;

        Ok(CapturedFrame {
            frame,
            ts_ms: now_ms(),
            screen_rect: win_rect,
            dpi_scale: scale,
        })
    }
}

pub struct MacMonitorSource {
    display_id: u32,
    last_info: SourceInfo,
}

impl MacMonitorSource {
    pub fn open(monitor_id: u64) -> Result<Self, CaptureError> {
        if check_screen_permission() == PermissionState::Denied {
            let _ = request_screen_permission();
            return Err(CaptureError::PermissionDenied(
                "请在系统设置 → 隐私与安全性 → 屏幕录制 中授权象棋X".into(),
            ));
        }
        let display_id = if monitor_id == 0 {
            unsafe { CGMainDisplayID() }
        } else {
            monitor_id as u32
        };
        let bounds = unsafe { CGDisplayBounds(display_id) };
        let px_w = unsafe { CGDisplayPixelsWide(display_id) } as u32;
        let px_h = unsafe { CGDisplayPixelsHigh(display_id) } as u32;
        let scale = if bounds.size.width > 1.0 {
            px_w as f64 / bounds.size.width
        } else {
            1.0
        };
        Ok(Self {
            display_id,
            last_info: SourceInfo {
                kind: SourceKind::Monitor,
                id: display_id as u64,
                title: format!("显示器 {display_id}"),
                width: px_w,
                height: px_h,
                dpi_scale: scale,
                backend: "coregraphics".to_string(),
            },
        })
    }
}

impl FrameSource for MacMonitorSource {
    fn describe(&self) -> SourceInfo {
        self.last_info.clone()
    }

    fn grab(&mut self) -> Result<CapturedFrame, CaptureError> {
        if check_screen_permission() == PermissionState::Denied {
            return Err(CaptureError::PermissionDenied(
                "缺少 macOS 屏幕录制权限".into(),
            ));
        }
        let img = unsafe { CfGuard(CGDisplayCreateImage(self.display_id)) };
        if img.0.is_null() {
            return Err(CaptureError::SourceUnavailable("无法截取显示器图像".into()));
        }
        let frame = cg_image_to_rgba(img.0)?;
        let bounds = unsafe { CGDisplayBounds(self.display_id) };
        let scale = if bounds.size.width > 1.0 {
            frame.width as f64 / bounds.size.width
        } else {
            1.0
        };
        self.last_info.width = frame.width;
        self.last_info.height = frame.height;
        self.last_info.dpi_scale = scale;

        Ok(CapturedFrame {
            frame,
            ts_ms: now_ms(),
            screen_rect: ScreenRect {
                x: bounds.origin.x,
                y: bounds.origin.y,
                width: bounds.size.width,
                height: bounds.size.height,
            },
            dpi_scale: scale,
        })
    }
}

fn cg_image_to_rgba(img: *const c_void) -> Result<RgbaFrame, CaptureError> {
    unsafe {
        let w = CGImageGetWidth(img);
        let h = CGImageGetHeight(img);
        let bpp = CGImageGetBitsPerPixel(img);
        let bpr = CGImageGetBytesPerRow(img);
        let bitmap_info = CGImageGetBitmapInfo(img);
        if w == 0 || h == 0 || bpp != 32 {
            return Err(CaptureError::Platform(format!(
                "不支持的图像格式: {w}x{h} bpp={bpp}"
            )));
        }
        let provider = CGImageGetDataProvider(img);
        if provider.is_null() {
            return Err(CaptureError::Platform("missing CGDataProvider".into()));
        }
        let data_cf = CfGuard(CGDataProviderCopyData(provider));
        if data_cf.0.is_null() {
            return Err(CaptureError::Platform(
                "CGDataProviderCopyData failed".into(),
            ));
        }
        let len = CFDataGetLength(data_cf.0).max(0) as usize;
        let ptr = CFDataGetBytePtr(data_cf.0);
        if ptr.is_null() || len < h * bpr {
            return Err(CaptureError::Platform("CFData buffer truncated".into()));
        }
        let raw = std::slice::from_raw_parts(ptr, len);

        let byte_order = bitmap_info & 0x7000;
        let alpha_info = bitmap_info & 0x1F;
        let is_little = byte_order == 0x2000 || byte_order == 0;
        let alpha_first = matches!(alpha_info, 2 | 4 | 6);

        let mut rgba = Vec::with_capacity(w * h * 4);
        for row in 0..h {
            let row_slice = &raw[row * bpr..row * bpr + w * 4];
            for px in row_slice.chunks_exact(4) {
                match (is_little, alpha_first) {
                    (true, true) => {
                        // Memory bytes: B, G, R, A (32Little + AlphaFirst = ARGB32 in LE)
                        rgba.extend_from_slice(&[px[2], px[1], px[0], px[3]]);
                    }
                    (true, false) => {
                        // Memory bytes: A, B, G, R
                        rgba.extend_from_slice(&[px[3], px[2], px[1], px[0]]);
                    }
                    (false, true) => {
                        // Big endian ARGB: A, R, G, B
                        rgba.extend_from_slice(&[px[1], px[2], px[3], px[0]]);
                    }
                    (false, false) => {
                        // Big endian RGBA: R, G, B, A
                        rgba.extend_from_slice(&[px[0], px[1], px[2], px[3]]);
                    }
                }
            }
        }
        RgbaFrame::new(w as u32, h as u32, rgba).map_err(|e| CaptureError::Platform(e.to_string()))
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}
