use std::ffi::{c_char, c_void, CStr};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use xq_link_vision::RgbaFrame;

use crate::{
    frame_looks_blank, frame_looks_suspended_white, screen_map_for_rect, CaptureError,
    CaptureHealth, CapturedFrame, FrameSource, MonitorInfo, PermissionState, ScreenRect,
    SourceInfo, SourceKind, WindowEnumerator, WindowInfo,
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
    fn CFBooleanGetValue(boolean: *const c_void) -> bool;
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

/// Cached immutable CFString keys to avoid per-window CString/CFString allocations.
struct CachedCfKeys {
    window_layer: *const c_void,
    window_number: *const c_void,
    window_owner_pid: *const c_void,
    window_bounds: *const c_void,
    window_owner_name: *const c_void,
    window_name: *const c_void,
    window_is_onscreen: *const c_void,
}

unsafe impl Send for CachedCfKeys {}
unsafe impl Sync for CachedCfKeys {}

fn cf_keys() -> &'static CachedCfKeys {
    static KEYS: OnceLock<CachedCfKeys> = OnceLock::new();
    KEYS.get_or_init(|| {
        let make = |s: &[u8]| -> *const c_void {
            unsafe {
                CFStringCreateWithCString(
                    std::ptr::null(),
                    s.as_ptr().cast(),
                    K_CF_STRING_ENCODING_UTF8,
                )
            }
        };
        CachedCfKeys {
            window_layer: make(b"kCGWindowLayer\0"),
            window_number: make(b"kCGWindowNumber\0"),
            window_owner_pid: make(b"kCGWindowOwnerPID\0"),
            window_bounds: make(b"kCGWindowBounds\0"),
            window_owner_name: make(b"kCGWindowOwnerName\0"),
            window_name: make(b"kCGWindowName\0"),
            window_is_onscreen: make(b"kCGWindowIsOnscreen\0"),
        }
    })
}

unsafe fn dict_i64_key(dict: *const c_void, key: *const c_void) -> Option<i64> {
    if key.is_null() {
        return None;
    }
    let val = CFDictionaryGetValue(dict, key);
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

unsafe fn dict_str_key(dict: *const c_void, key: *const c_void) -> Option<String> {
    if key.is_null() {
        return None;
    }
    let val = CFDictionaryGetValue(dict, key);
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

unsafe fn dict_rect_key(dict: *const c_void, key: *const c_void) -> Option<CGRect> {
    if key.is_null() {
        return None;
    }
    let val = CFDictionaryGetValue(dict, key);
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

unsafe fn dict_bool_key(dict: *const c_void, key: *const c_void) -> Option<bool> {
    if key.is_null() {
        return None;
    }
    let val = CFDictionaryGetValue(dict, key);
    if val.is_null() {
        return None;
    }
    Some(CFBooleanGetValue(val))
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
    // Trigger the TCC prompt so the current process appears in the Screen Recording list.
    // Dev builds show up as "xiangqix-desktop", not the product name「象棋X」.
    let _ = request_screen_permission();
    Command::new("open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
        .spawn()
        .map_err(|e| CaptureError::Platform(e.to_string()))?;
    Ok(())
}

static SCREEN_PERMISSION_PROMPTED: AtomicBool = AtomicBool::new(false);

pub struct MacEnumerator;

impl WindowEnumerator for MacEnumerator {
    fn list_windows(&self) -> Result<Vec<WindowInfo>, CaptureError> {
        // Include covered / other-Space windows. OnScreenOnly made the picker look
        // like “only works when tiled next to 象棋X”.
        // Request TCC registration at most once per launch during enumeration so repeated
        // picker refreshes do not spam the macOS permission prompt.
        if check_screen_permission() == PermissionState::Denied
            && !SCREEN_PERMISSION_PROMPTED.swap(true, Ordering::AcqRel)
        {
            let _ = request_screen_permission();
        }
        Ok(list_windows_filtered(false))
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

#[cfg_attr(not(xq_has_sck), allow(dead_code))]
enum SckGrab {
    Frame(RgbaFrame),
    Unchanged,
    NotReady,
    Stopped,
}

#[cfg(xq_has_sck)]
extern "C" {
    fn xq_sck_window_open(window_id: u32) -> *mut c_void;
    fn xq_sck_window_grab(
        handle: *mut c_void,
        out_rgba: *mut *mut u8,
        out_w: *mut u32,
        out_h: *mut u32,
    ) -> i32;
    fn xq_sck_window_close(handle: *mut c_void);
    fn xq_sck_display_open(display_id: u32) -> *mut c_void;
    fn xq_sck_display_grab(
        handle: *mut c_void,
        out_rgba: *mut *mut u8,
        out_w: *mut u32,
        out_h: *mut u32,
    ) -> i32;
    fn xq_sck_display_close(handle: *mut c_void);
    fn xq_sck_free_buffer(ptr: *mut u8);
}

struct SckStream {
    #[cfg(xq_has_sck)]
    handle: *mut c_void,
    #[cfg(xq_has_sck)]
    is_window: bool,
}

// SAFETY: XQSckStreamHolder protects all mutable state with os_unfair_lock
// and delivers callbacks on its own serial dispatch queue.
unsafe impl Send for SckStream {}

impl SckStream {
    #[cfg(xq_has_sck)]
    fn open_window(window_id: u32) -> Option<Self> {
        let handle = unsafe { xq_sck_window_open(window_id) };
        if handle.is_null() {
            None
        } else {
            Some(Self {
                handle,
                is_window: true,
            })
        }
    }

    #[cfg(not(xq_has_sck))]
    fn open_window(_window_id: u32) -> Option<Self> {
        None
    }

    #[cfg(xq_has_sck)]
    fn open_display(display_id: u32) -> Option<Self> {
        let handle = unsafe { xq_sck_display_open(display_id) };
        if handle.is_null() {
            None
        } else {
            Some(Self {
                handle,
                is_window: false,
            })
        }
    }

    #[cfg(not(xq_has_sck))]
    fn open_display(_display_id: u32) -> Option<Self> {
        None
    }

    #[cfg(xq_has_sck)]
    fn grab(&mut self) -> SckGrab {
        let mut ptr: *mut u8 = std::ptr::null_mut();
        let mut w: u32 = 0;
        let mut h: u32 = 0;
        let rc = unsafe {
            if self.is_window {
                xq_sck_window_grab(self.handle, &mut ptr, &mut w, &mut h)
            } else {
                xq_sck_display_grab(self.handle, &mut ptr, &mut w, &mut h)
            }
        };
        if rc == 1 && !ptr.is_null() && w > 0 && h > 0 && w <= 16384 && h <= 16384 {
            let Some(len) = (w as usize)
                .checked_mul(h as usize)
                .and_then(|px| px.checked_mul(4))
            else {
                unsafe { xq_sck_free_buffer(ptr) };
                return SckGrab::Stopped;
            };
            let data = unsafe { std::slice::from_raw_parts(ptr, len).to_vec() };
            unsafe { xq_sck_free_buffer(ptr) };
            match RgbaFrame::new(w, h, data) {
                Ok(frame) => SckGrab::Frame(frame),
                Err(_) => SckGrab::Stopped,
            }
        } else if rc == 2 {
            SckGrab::Unchanged
        } else if rc == 0 {
            SckGrab::NotReady
        } else {
            SckGrab::Stopped
        }
    }

    #[cfg(not(xq_has_sck))]
    fn grab(&mut self) -> SckGrab {
        SckGrab::Stopped
    }
}

#[cfg(xq_has_sck)]
impl Drop for SckStream {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            unsafe {
                if self.is_window {
                    xq_sck_window_close(self.handle);
                } else {
                    xq_sck_display_close(self.handle);
                }
            }
            self.handle = std::ptr::null_mut();
        }
    }
}

pub struct MacWindowSource {
    window_id: u64,
    last_info: SourceInfo,
    last_bounds: ScreenRect,
    last_onscreen: bool,
    last_meta_check_ms: u64,
    sck: Option<SckStream>,
    sck_bounds: (u32, u32),
    last_sck_frame: Option<Arc<RgbaFrame>>,
    grab_count: u32,
}

fn bounds_dims(bounds: ScreenRect) -> (u32, u32) {
    (
        bounds.width.max(0.0).round() as u32,
        bounds.height.max(0.0).round() as u32,
    )
}

impl MacWindowSource {
    pub fn open(window_id: u64) -> Result<Self, CaptureError> {
        if check_screen_permission() == PermissionState::Denied {
            let _ = request_screen_permission();
            return Err(CaptureError::PermissionDenied(
                "请在系统设置 → 隐私与安全性 → 屏幕录制 中授权象棋X".into(),
            ));
        }
        // Prefer single-window lookup (which includes other Spaces); fall back to full list if needed.
        let meta = lookup_single_window_with_onscreen(window_id)
            .map(|(w, _)| w)
            .or_else(|| lookup_window(window_id, true));
        let title = meta
            .as_ref()
            .map(|w| w.title.clone())
            .unwrap_or_else(|| format!("窗口 #{window_id}"));
        let bounds = meta.as_ref().map(|m| m.bounds).unwrap_or_default();
        let sck_bounds = bounds_dims(bounds);
        Ok(Self {
            window_id,
            last_bounds: bounds,
            last_info: SourceInfo {
                kind: SourceKind::Window,
                id: window_id,
                title,
                width: bounds.width.max(0.0) as u32,
                height: bounds.height.max(0.0) as u32,
                dpi_scale: 1.0,
                backend: "coregraphics".to_string(),
            },
            last_onscreen: true,
            last_meta_check_ms: 0,
            sck: None,
            sck_bounds,
            last_sck_frame: None,
            grab_count: 0,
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
        // Do NOT require OnScreenOnly: covered / other-Space windows must still capture
        // via CGWindowListCreateImage(IncludingWindow). Only fail hard if the window
        // disappeared entirely and we have no cached bounds.
        let now = now_ms();
        let should_refresh_meta = self.sck.is_none()
            || self.grab_count < 2
            || self.last_bounds.width < 1.0
            || self.last_bounds.height < 1.0
            || now.saturating_sub(self.last_meta_check_ms) >= 250;
        let mut is_onscreen = self.last_onscreen;
        if should_refresh_meta {
            self.last_meta_check_ms = now;
            if let Some((meta, onscreen)) = lookup_single_window_with_onscreen(self.window_id) {
                is_onscreen = onscreen;
                self.last_onscreen = onscreen;
                self.last_bounds = meta.bounds;
                if !meta.title.is_empty() {
                    self.last_info.title = meta.title;
                }
            } else if let Some((meta, onscreen)) = lookup_window_with_onscreen(self.window_id, true)
            {
                is_onscreen = onscreen;
                self.last_onscreen = onscreen;
                self.last_bounds = meta.bounds;
                if !meta.title.is_empty() {
                    self.last_info.title = meta.title;
                }
            } else if self.last_bounds.width < 1.0 || self.last_bounds.height < 1.0 {
                return Err(CaptureError::SourceUnavailable(format!(
                    "目标窗口 #{} 已关闭",
                    self.window_id
                )));
            }
        }

        self.grab_count = self.grab_count.saturating_add(1);
        let cur_dims = bounds_dims(self.last_bounds);
        if self.grab_count == 2 && self.sck.is_none() && cur_dims.0 > 0 && cur_dims.1 > 0 {
            self.sck = SckStream::open_window(self.window_id as u32);
            self.sck_bounds = cur_dims;
            self.last_info.backend = if self.sck.is_some() {
                "screencapturekit".to_string()
            } else {
                "coregraphics".to_string()
            };
        } else if self.sck.is_some()
            && (cur_dims.0.abs_diff(self.sck_bounds.0) > 2
                || cur_dims.1.abs_diff(self.sck_bounds.1) > 2)
        {
            self.sck = None;
            self.last_sck_frame = None;
            if cur_dims.0 > 0 && cur_dims.1 > 0 {
                self.sck = SckStream::open_window(self.window_id as u32);
                self.sck_bounds = cur_dims;
            }
            self.last_info.backend = if self.sck.is_some() {
                "screencapturekit".to_string()
            } else {
                "coregraphics".to_string()
            };
        }

        let mut sck_frame: Option<Arc<RgbaFrame>> = None;
        if let Some(sck) = self.sck.as_mut() {
            match sck.grab() {
                SckGrab::Frame(f) if !frame_looks_blank(&f) => {
                    self.last_info.backend = "screencapturekit".to_string();
                    let arc = Arc::new(f);
                    self.last_sck_frame = Some(Arc::clone(&arc));
                    sck_frame = Some(arc);
                }
                SckGrab::Unchanged => {
                    if let Some(cached) = self.last_sck_frame.as_ref().map(Arc::clone) {
                        self.last_info.backend = "screencapturekit".to_string();
                        sck_frame = Some(cached);
                    }
                }
                SckGrab::Frame(_) | SckGrab::NotReady => {}
                SckGrab::Stopped => {
                    self.sck = None;
                    self.last_sck_frame = None;
                    self.last_info.backend = "coregraphics".to_string();
                }
            }
        }
        let mut frame = match sck_frame {
            Some(f) => f,
            None => Arc::new(capture_window_cgimage(self.window_id)?),
        };
        if frame_looks_blank(&frame) {
            // CGWindowListCreateImage often returns black for occluded windows when
            // TCC is incomplete; screencapture -l can still succeed after permission.
            if let Ok(cli_frame) = capture_window_screencapture_cli(self.window_id) {
                if !frame_looks_blank(&cli_frame) {
                    frame = Arc::new(cli_frame);
                }
            }
        }
        let is_blank = frame_looks_blank(&frame);
        let is_suspended = frame_looks_suspended_white(&frame);
        let health = if (!is_onscreen && (is_blank || is_suspended)) || is_suspended {
            CaptureHealth::OffSpaceOrSuspended
        } else if is_blank {
            return Err(CaptureError::PermissionDenied(
                "截到的窗口画面为空。开发启动请在「屏幕录制」中勾选「xiangqix-desktop」（不是「象棋X」），勾选后完全退出再开；连线选外部象棋【窗口】即可，不必并排同屏".into(),
            ));
        } else {
            CaptureHealth::Healthy
        };
        let win_rect = self.last_bounds;
        let scale = if win_rect.width > 1.0 {
            frame.width as f64 / win_rect.width
        } else {
            1.0
        };
        self.last_info.width = frame.width;
        self.last_info.height = frame.height;
        self.last_info.dpi_scale = scale;

        let input_map = screen_map_for_rect(win_rect, frame.width, frame.height);
        Ok(CapturedFrame {
            frame,
            ts_ms: now_ms(),
            screen_rect: win_rect,
            dpi_scale: scale,
            input_map,
            health,
        })
    }
}

pub struct MacMonitorSource {
    display_id: u32,
    last_info: SourceInfo,
    sck: Option<SckStream>,
    last_sck_frame: Option<Arc<RgbaFrame>>,
    grab_count: u32,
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
            sck: None,
            last_sck_frame: None,
            grab_count: 0,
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
        self.grab_count = self.grab_count.saturating_add(1);
        if self.grab_count == 2 && self.sck.is_none() {
            self.sck = SckStream::open_display(self.display_id);
            self.last_info.backend = if self.sck.is_some() {
                "screencapturekit".to_string()
            } else {
                "coregraphics".to_string()
            };
        }
        let mut sck_frame: Option<Arc<RgbaFrame>> = None;
        if let Some(sck) = self.sck.as_mut() {
            match sck.grab() {
                SckGrab::Frame(f) if !frame_looks_blank(&f) => {
                    self.last_info.backend = "screencapturekit".to_string();
                    let arc = Arc::new(f);
                    self.last_sck_frame = Some(Arc::clone(&arc));
                    sck_frame = Some(arc);
                }
                SckGrab::Unchanged => {
                    if let Some(cached) = self.last_sck_frame.as_ref().map(Arc::clone) {
                        self.last_info.backend = "screencapturekit".to_string();
                        sck_frame = Some(cached);
                    }
                }
                SckGrab::Frame(_) | SckGrab::NotReady => {}
                SckGrab::Stopped => {
                    self.sck = None;
                    self.last_sck_frame = None;
                    self.last_info.backend = "coregraphics".to_string();
                }
            }
        }
        let frame = match sck_frame {
            Some(f) => f,
            None => {
                let img = unsafe { CfGuard(CGDisplayCreateImage(self.display_id)) };
                if img.0.is_null() {
                    return Err(CaptureError::SourceUnavailable("无法截取显示器图像".into()));
                }
                Arc::new(cg_image_to_rgba(img.0)?)
            }
        };
        let bounds = unsafe { CGDisplayBounds(self.display_id) };
        let scale = if bounds.size.width > 1.0 {
            frame.width as f64 / bounds.size.width
        } else {
            1.0
        };
        self.last_info.width = frame.width;
        self.last_info.height = frame.height;
        self.last_info.dpi_scale = scale;

        let screen_rect = ScreenRect {
            x: bounds.origin.x,
            y: bounds.origin.y,
            width: bounds.size.width,
            height: bounds.size.height,
        };
        let input_map = screen_map_for_rect(screen_rect, frame.width, frame.height);
        Ok(CapturedFrame {
            frame,
            ts_ms: now_ms(),
            screen_rect,
            dpi_scale: scale,
            input_map,
            health: CaptureHealth::Healthy,
        })
    }
}

fn list_windows_filtered(on_screen_only: bool) -> Vec<WindowInfo> {
    list_windows_with_onscreen(on_screen_only)
        .into_iter()
        .map(|(w, _)| w)
        .collect()
}

unsafe fn parse_window_dict(
    dict: *const c_void,
    keys: &CachedCfKeys,
    own_pid: u32,
) -> Option<(WindowInfo, bool)> {
    if dict.is_null() {
        return None;
    }
    let layer = dict_i64_key(dict, keys.window_layer).unwrap_or(-1);
    if layer != 0 {
        return None;
    }
    let wid = match dict_i64_key(dict, keys.window_number) {
        Some(id) if id > 0 => id as u64,
        _ => return None,
    };
    let pid = dict_i64_key(dict, keys.window_owner_pid)
        .unwrap_or(0)
        .max(0) as u32;
    if pid == own_pid {
        return None;
    }
    let rect = dict_rect_key(dict, keys.window_bounds).unwrap_or_default();
    if rect.size.width < 240.0 || rect.size.height < 240.0 {
        return None;
    }
    let owner = dict_str_key(dict, keys.window_owner_name).unwrap_or_default();
    let title_raw = dict_str_key(dict, keys.window_name).unwrap_or_default();
    let title = if title_raw.is_empty() {
        owner.clone()
    } else {
        title_raw
    };
    if title.is_empty() {
        return None;
    }
    let onscreen = dict_bool_key(dict, keys.window_is_onscreen).unwrap_or(true);
    Some((
        WindowInfo {
            id: wid,
            title,
            app_name: owner.clone(),
            exe_name: owner,
            pid,
            bounds: ScreenRect {
                x: rect.origin.x,
                y: rect.origin.y,
                width: rect.size.width,
                height: rect.size.height,
            },
        },
        onscreen,
    ))
}

fn list_windows_with_onscreen(on_screen_only: bool) -> Vec<(WindowInfo, bool)> {
    let mut opts = K_CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS;
    if on_screen_only {
        opts |= K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY;
    }
    let arr = unsafe { CfGuard(CGWindowListCopyWindowInfo(opts, 0)) };
    if arr.0.is_null() {
        return Vec::new();
    }
    let keys = cf_keys();
    let count = unsafe { CFArrayGetCount(arr.0) };
    let own_pid = std::process::id();
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::<u64>::new();
    for i in 0..count {
        let dict = unsafe { CFArrayGetValueAtIndex(arr.0, i) };
        let Some((win, onscreen)) = (unsafe { parse_window_dict(dict, keys, own_pid) }) else {
            continue;
        };
        if !seen.insert(win.id) {
            continue;
        }
        out.push((win, onscreen));
    }
    // Prefer currently visible windows at the top of the picker.
    out.sort_by(|(a, a_on), (b, b_on)| match (*a_on, *b_on) {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => b
            .bounds
            .width
            .partial_cmp(&a.bounds.width)
            .unwrap_or(std::cmp::Ordering::Equal),
    });
    out
}

fn lookup_single_window_with_onscreen(window_id: u64) -> Option<(WindowInfo, bool)> {
    let arr = unsafe {
        CfGuard(CGWindowListCopyWindowInfo(
            K_CG_WINDOW_LIST_OPTION_INCLUDING_WINDOW,
            window_id as u32,
        ))
    };
    if arr.0.is_null() {
        return None;
    }
    let keys = cf_keys();
    let count = unsafe { CFArrayGetCount(arr.0) };
    let own_pid = std::process::id();
    for i in 0..count {
        let dict = unsafe { CFArrayGetValueAtIndex(arr.0, i) };
        if let Some((win, onscreen)) = unsafe { parse_window_dict(dict, keys, own_pid) } {
            if win.id == window_id {
                return Some((win, onscreen));
            }
        }
    }
    None
}

fn capture_window_cgimage(window_id: u64) -> Result<RgbaFrame, CaptureError> {
    let img = unsafe {
        CfGuard(CGWindowListCreateImage(
            CGRectNull,
            K_CG_WINDOW_LIST_OPTION_INCLUDING_WINDOW,
            window_id as u32,
            K_CG_WINDOW_IMAGE_BOUNDS_IGNORE_FRAMING | (1 << 3), // BestResolution
        ))
    };
    if img.0.is_null() {
        return Err(CaptureError::SourceUnavailable(
            "无法截取目标窗口图像（可检查屏幕录制权限，或确认外部棋盘窗口未退出）".into(),
        ));
    }
    cg_image_to_rgba(img.0)
}

fn capture_window_screencapture_cli(window_id: u64) -> Result<RgbaFrame, CaptureError> {
    let pid = std::process::id();
    let path = std::env::temp_dir().join(format!("xq_link_win_{pid}_{window_id}.png"));
    let _ = std::fs::remove_file(&path);
    let mut child = Command::new("screencapture")
        .args([
            "-l",
            &window_id.to_string(),
            "-x",
            "-t",
            "png",
            path.to_str().unwrap_or("/tmp/xq_link_win.png"),
        ])
        .spawn()
        .map_err(|e| CaptureError::Platform(format!("screencapture: {e}")))?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(1500);
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if std::time::Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = std::fs::remove_file(&path);
                    return Err(CaptureError::SourceUnavailable(
                        "screencapture 截窗超时".into(),
                    ));
                }
                std::thread::sleep(std::time::Duration::from_millis(15));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = std::fs::remove_file(&path);
                return Err(CaptureError::Platform(format!("screencapture: {e}")));
            }
        }
    };
    if !status.success() || !path.exists() {
        let _ = std::fs::remove_file(&path);
        return Err(CaptureError::SourceUnavailable(
            "screencapture 截窗失败".into(),
        ));
    }
    let frame = RgbaFrame::from_file(&path).map_err(|e| CaptureError::Platform(e.to_string()))?;
    let _ = std::fs::remove_file(&path);
    Ok(frame)
}

fn lookup_window_with_onscreen(window_id: u64, on_screen_only: bool) -> Option<(WindowInfo, bool)> {
    list_windows_with_onscreen(on_screen_only)
        .into_iter()
        .find(|(w, _)| w.id == window_id)
}

fn lookup_window(window_id: u64, on_screen_only: bool) -> Option<WindowInfo> {
    lookup_window_with_onscreen(window_id, on_screen_only).map(|(w, _)| w)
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
        let row_bytes = w
            .checked_mul(4)
            .ok_or_else(|| CaptureError::Platform("CGImage row width overflow".into()))?;
        let needed_bytes = h
            .checked_mul(bpr)
            .ok_or_else(|| CaptureError::Platform("CGImage buffer size overflow".into()))?;
        if ptr.is_null() || bpr < row_bytes || len < needed_bytes || w > 16384 || h > 16384 {
            return Err(CaptureError::Platform("CFData buffer truncated".into()));
        }
        let raw = std::slice::from_raw_parts(ptr, len);

        let byte_order = bitmap_info & 0x7000;
        let alpha_info = bitmap_info & 0x1F;
        let is_little = byte_order == 0x2000 || byte_order == 0;
        let alpha_first = matches!(alpha_info, 2 | 4 | 6);

        let total_rgba = h
            .checked_mul(row_bytes)
            .ok_or_else(|| CaptureError::Platform("CGImage RGBA size overflow".into()))?;
        let mut rgba = vec![0u8; total_rgba];
        match (is_little, alpha_first) {
            (true, true) => {
                // Memory bytes: B, G, R, A (32Little + AlphaFirst = ARGB32 in LE)
                for row in 0..h {
                    let src_row = &raw[row * bpr..row * bpr + row_bytes];
                    let dst_row = &mut rgba[row * row_bytes..(row + 1) * row_bytes];
                    for (dst, src) in dst_row.chunks_exact_mut(4).zip(src_row.chunks_exact(4)) {
                        dst[0] = src[2];
                        dst[1] = src[1];
                        dst[2] = src[0];
                        dst[3] = src[3];
                    }
                }
            }
            (true, false) => {
                // Memory bytes: A, B, G, R
                for row in 0..h {
                    let src_row = &raw[row * bpr..row * bpr + row_bytes];
                    let dst_row = &mut rgba[row * row_bytes..(row + 1) * row_bytes];
                    for (dst, src) in dst_row.chunks_exact_mut(4).zip(src_row.chunks_exact(4)) {
                        dst[0] = src[3];
                        dst[1] = src[2];
                        dst[2] = src[1];
                        dst[3] = src[0];
                    }
                }
            }
            (false, true) => {
                // Big endian ARGB: A, R, G, B
                for row in 0..h {
                    let src_row = &raw[row * bpr..row * bpr + row_bytes];
                    let dst_row = &mut rgba[row * row_bytes..(row + 1) * row_bytes];
                    for (dst, src) in dst_row.chunks_exact_mut(4).zip(src_row.chunks_exact(4)) {
                        dst[0] = src[1];
                        dst[1] = src[2];
                        dst[2] = src[3];
                        dst[3] = src[0];
                    }
                }
            }
            (false, false) => {
                // Big endian RGBA: R, G, B, A
                for row in 0..h {
                    let src_row = &raw[row * bpr..row * bpr + row_bytes];
                    let dst_row = &mut rgba[row * row_bytes..(row + 1) * row_bytes];
                    dst_row.copy_from_slice(src_row);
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
