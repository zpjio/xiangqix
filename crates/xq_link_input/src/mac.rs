use std::ffi::{c_char, c_void, CStr, CString};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::Duration;

use crate::engine::{PlatformBackend, TopmostCheck};
use crate::{InputCaps, InputError, MouseButton, ScreenPx};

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

const K_CG_HID_EVENT_TAP: u32 = 0;
const K_CG_EVENT_SOURCE_STATE_PRIVATE: i32 = -1;
const K_CG_EVENT_LEFT_MOUSE_DOWN: u32 = 1;
const K_CG_EVENT_LEFT_MOUSE_UP: u32 = 2;
const K_CG_EVENT_RIGHT_MOUSE_DOWN: u32 = 3;
const K_CG_EVENT_RIGHT_MOUSE_UP: u32 = 4;
const K_CG_EVENT_MOUSE_MOVED: u32 = 5;
const K_CG_EVENT_LEFT_MOUSE_DRAGGED: u32 = 6;
const K_CG_MOUSE_BUTTON_LEFT: u32 = 0;
const K_CG_MOUSE_BUTTON_RIGHT: u32 = 1;
const K_CG_MOUSE_EVENT_CLICK_STATE: u32 = 1;
const K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY: u32 = 1 << 0;
const K_CG_WINDOW_LIST_OPTION_INCLUDING_WINDOW: u32 = 1 << 3;
const K_CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS: u32 = 1 << 4;
const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
const K_CF_NUMBER_SINT64_TYPE: isize = 4;
const K_CF_NUMBER_FLOAT64_TYPE: isize = 6;
const K_AX_ERROR_SUCCESS: i32 = 0;
const K_AX_VALUE_TYPE_CG_POINT: i32 = 1;
const K_AX_VALUE_TYPE_CG_SIZE: i32 = 2;
const AX_MESSAGING_TIMEOUT_SECS: f32 = 0.4;
// NSActivityUserInitiatedAllowingIdleSystemSleep | NSActivityLatencyCritical
const NS_ACTIVITY_USER_INITIATED_ALLOWING_IDLE_SLEEP_LATENCY_CRITICAL: u64 =
    (0x00FF_FFFFu64 & !(1u64 << 20)) | 0x0000_00FF_0000_0000u64;
// NSApplicationActivateIgnoringOtherApps
const NS_APPLICATION_ACTIVATE_IGNORING_OTHER_APPS: usize = 1 << 1;

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventSourceCreate(state_id: i32) -> *mut c_void;
    fn CGEventCreate(source: *const c_void) -> *mut c_void;
    fn CGEventGetLocation(event: *const c_void) -> CGPoint;
    fn CGEventCreateMouseEvent(
        source: *const c_void,
        mouse_type: u32,
        mouse_cursor_position: CGPoint,
        mouse_button: u32,
    ) -> *mut c_void;
    fn CGEventSetFlags(event: *mut c_void, flags: u64);
    fn CGEventSetIntegerValueField(event: *mut c_void, field: u32, value: i64);
    fn CGEventPost(tap: u32, event: *mut c_void);
    fn CGWindowListCopyWindowInfo(option: u32, relative_to_window: u32) -> *const c_void;
    fn CGRectMakeWithDictionaryRepresentation(dict: *const c_void, rect: *mut CGRect) -> bool;
    fn CGGetDisplaysWithPoint(
        point: CGPoint,
        max_displays: u32,
        displays: *mut u32,
        matching_display_count: *mut u32,
    ) -> i32;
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
    fn CFNumberGetValue(number: *const c_void, the_type: isize, value_ptr: *mut c_void) -> bool;
    fn CFStringGetCString(
        the_string: *const c_void,
        buffer: *mut c_char,
        buffer_size: isize,
        encoding: u32,
    ) -> bool;
}

extern "C" {
    fn pthread_main_np() -> i32;
    static _dispatch_main_q: u8;
    fn dispatch_async_f(
        queue: *const c_void,
        context: *mut c_void,
        work: extern "C" fn(*mut c_void),
    );
}

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> bool;
    /// With `kAXTrustedCheckOptionPrompt` set to kCFBooleanTrue, macOS registers
    /// the *current* process with TCC and shows the Accessibility prompt. This is
    /// the only reliable way to authorise an unsigned dev binary: manually "+"
    /// adding an entry often binds a different path than the running executable.
    fn AXIsProcessTrustedWithOptions(options: *const c_void) -> bool;
    fn AXUIElementCreateApplication(pid: i32) -> *const c_void;
    fn AXUIElementCreateSystemWide() -> *const c_void;
    fn AXUIElementGetPid(element: *const c_void, pid: *mut i32) -> i32;
    fn AXUIElementSetMessagingTimeout(element: *const c_void, timeout_in_seconds: f32) -> i32;
    fn AXUIElementCopyAttributeValue(
        element: *const c_void,
        attribute: *const c_void,
        value: *mut *const c_void,
    ) -> i32;
    fn AXUIElementSetAttributeValue(
        element: *const c_void,
        attribute: *const c_void,
        value: *const c_void,
    ) -> i32;
    fn AXUIElementPerformAction(element: *const c_void, action: *const c_void) -> i32;
    fn AXValueGetValue(value: *const c_void, the_type: i32, value_ptr: *mut c_void) -> bool;
}

#[link(name = "Foundation", kind = "framework")]
extern "C" {}

#[link(name = "AppKit", kind = "framework")]
extern "C" {}

#[link(name = "objc")]
extern "C" {
    fn objc_getClass(name: *const c_char) -> *const c_void;
    fn sel_registerName(name: *const c_char) -> *const c_void;
    fn objc_msgSend();
    fn objc_autoreleasePoolPush() -> *mut c_void;
    fn objc_autoreleasePoolPop(pool: *mut c_void);
}

/// Cached immutable CFString keys to avoid per-window CString/CFString allocations.
struct CachedCfKeys {
    window_layer: *const c_void,
    window_alpha: *const c_void,
    window_bounds: *const c_void,
    window_number: *const c_void,
    window_owner_pid: *const c_void,
    window_owner_name: *const c_void,
    window_name: *const c_void,
    ax_focused_app: *const c_void,
    ax_windows: *const c_void,
    ax_position: *const c_void,
    ax_size: *const c_void,
    ax_raise: *const c_void,
    ax_main: *const c_void,
    ax_minimized: *const c_void,
    ax_frontmost: *const c_void,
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
            window_alpha: make(b"kCGWindowAlpha\0"),
            window_bounds: make(b"kCGWindowBounds\0"),
            window_number: make(b"kCGWindowNumber\0"),
            window_owner_pid: make(b"kCGWindowOwnerPID\0"),
            window_owner_name: make(b"kCGWindowOwnerName\0"),
            window_name: make(b"kCGWindowName\0"),
            ax_focused_app: make(b"AXFocusedApplication\0"),
            ax_windows: make(b"AXWindows\0"),
            ax_position: make(b"AXPosition\0"),
            ax_size: make(b"AXSize\0"),
            ax_raise: make(b"AXRaise\0"),
            ax_main: make(b"AXMain\0"),
            ax_minimized: make(b"AXMinimized\0"),
            ax_frontmost: make(b"AXFrontmost\0"),
        }
    })
}

/// RAII assertion around `NSProcessInfo.beginActivityWithOptions:reason:` so macOS
/// does not put XiangqiX into App Nap while the external board window is active.
pub struct MacActivityGuard {
    token: *mut c_void,
}

unsafe impl Send for MacActivityGuard {}
unsafe impl Sync for MacActivityGuard {}

impl MacActivityGuard {
    pub fn new(reason: &str) -> Self {
        let Some(reason_cf) = cf_str(reason) else {
            return Self {
                token: std::ptr::null_mut(),
            };
        };
        let mut token = std::ptr::null_mut();
        unsafe {
            let pool = objc_autoreleasePoolPush();
            let cls = objc_getClass(b"NSProcessInfo\0".as_ptr().cast());
            if !cls.is_null() {
                let sel_process_info = sel_registerName(b"processInfo\0".as_ptr().cast());
                let msg_process_info: unsafe extern "C" fn(
                    *const c_void,
                    *const c_void,
                ) -> *mut c_void = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
                let process_info = msg_process_info(cls, sel_process_info);
                if !process_info.is_null() {
                    let sel_begin =
                        sel_registerName(b"beginActivityWithOptions:reason:\0".as_ptr().cast());
                    let msg_begin: unsafe extern "C" fn(
                        *mut c_void,
                        *const c_void,
                        u64,
                        *const c_void,
                    ) -> *mut c_void = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
                    let raw_token = msg_begin(
                        process_info,
                        sel_begin,
                        NS_ACTIVITY_USER_INITIATED_ALLOWING_IDLE_SLEEP_LATENCY_CRITICAL,
                        reason_cf.0,
                    );
                    if !raw_token.is_null() {
                        let sel_retain = sel_registerName(b"retain\0".as_ptr().cast());
                        let msg_retain: unsafe extern "C" fn(
                            *mut c_void,
                            *const c_void,
                        )
                            -> *mut c_void =
                            std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
                        token = msg_retain(raw_token, sel_retain);
                    }
                }
            }
            objc_autoreleasePoolPop(pool);
        }
        Self { token }
    }
}

impl Drop for MacActivityGuard {
    fn drop(&mut self) {
        if self.token.is_null() {
            return;
        }
        unsafe {
            let pool = objc_autoreleasePoolPush();
            let cls = objc_getClass(b"NSProcessInfo\0".as_ptr().cast());
            if !cls.is_null() {
                let sel_process_info = sel_registerName(b"processInfo\0".as_ptr().cast());
                let msg_process_info: unsafe extern "C" fn(
                    *const c_void,
                    *const c_void,
                ) -> *mut c_void = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
                let process_info = msg_process_info(cls, sel_process_info);
                if !process_info.is_null() {
                    let sel_end = sel_registerName(b"endActivity:\0".as_ptr().cast());
                    let msg_end: unsafe extern "C" fn(*mut c_void, *const c_void, *mut c_void) =
                        std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
                    msg_end(process_info, sel_end, self.token);
                }
            }
            let sel_release = sel_registerName(b"release\0".as_ptr().cast());
            let msg_release: unsafe extern "C" fn(*mut c_void, *const c_void) =
                std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
            msg_release(self.token, sel_release);
            self.token = std::ptr::null_mut();
            objc_autoreleasePoolPop(pool);
        }
    }
}

#[repr(C)]
struct CfDictionaryKeyCallBacks {
    _opaque: [usize; 6],
}
#[repr(C)]
struct CfDictionaryValueCallBacks {
    _opaque: [usize; 5],
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFDictionaryCreate(
        allocator: *const c_void,
        keys: *const *const c_void,
        values: *const *const c_void,
        count: isize,
        key_callbacks: *const CfDictionaryKeyCallBacks,
        value_callbacks: *const CfDictionaryValueCallBacks,
    ) -> *const c_void;
    static kCFBooleanTrue: *const c_void;
    static kCFBooleanFalse: *const c_void;
    static kCFTypeDictionaryKeyCallBacks: CfDictionaryKeyCallBacks;
    static kCFTypeDictionaryValueCallBacks: CfDictionaryValueCallBacks;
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

unsafe fn dict_f64_key(dict: *const c_void, key: *const c_void) -> Option<f64> {
    if key.is_null() {
        return None;
    }
    let val = CFDictionaryGetValue(dict, key);
    if val.is_null() {
        return None;
    }
    let mut out: f64 = 0.0;
    if CFNumberGetValue(val, K_CF_NUMBER_FLOAT64_TYPE, (&mut out as *mut f64).cast()) {
        Some(out)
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

unsafe fn dict_string_key(dict: *const c_void, key: *const c_void) -> Option<String> {
    if key.is_null() {
        return None;
    }
    let val = CFDictionaryGetValue(dict, key);
    if val.is_null() {
        return None;
    }
    let mut buf = [0u8; 256];
    if CFStringGetCString(
        val,
        buf.as_mut_ptr().cast(),
        buf.len() as isize,
        K_CF_STRING_ENCODING_UTF8,
    ) {
        let s = CStr::from_ptr(buf.as_ptr().cast())
            .to_string_lossy()
            .trim()
            .to_string();
        if s.is_empty() {
            None
        } else {
            Some(s)
        }
    } else {
        None
    }
}

fn is_non_blocking_system_owner(owner_name: &str) -> bool {
    matches!(
        owner_name,
        "Window Server"
            | "Control Center"
            | "SystemUIServer"
            | "Notification Center"
            | "Dock"
            | "Spotlight"
            | "CursorUIViewService"
            | "ScreenCaptureKit"
            | "screencapture"
            | "TextInputMenuAgent"
            | "TextInputSwitcher"
    )
}

fn rect_contained_within(inner: &CGRect, outer: &CGRect, margin: f64) -> bool {
    inner.origin.x >= outer.origin.x - margin
        && inner.origin.y >= outer.origin.y - margin
        && inner.origin.x + inner.size.width <= outer.origin.x + outer.size.width + margin
        && inner.origin.y + inner.size.height <= outer.origin.y + outer.size.height + margin
}

static LAST_TOPMOST_DIAGNOSTIC: Mutex<Option<String>> = Mutex::new(None);
static LAST_BLOCKER_WAS_SELF: AtomicBool = AtomicBool::new(false);

fn set_topmost_diagnostic(msg: Option<String>, blocker_was_self: bool) {
    LAST_BLOCKER_WAS_SELF.store(blocker_was_self, Ordering::Relaxed);
    if let Ok(mut slot) = LAST_TOPMOST_DIAGNOSTIC.lock() {
        *slot = msg;
    }
}

fn get_last_topmost_diagnostic() -> Option<String> {
    LAST_TOPMOST_DIAGNOSTIC.lock().ok().and_then(|g| g.clone())
}

/// Top titlebar / traffic-light button safety margin (logical px) on macOS windows.
/// Rejects synthetic clicks that drift into the top chrome (e.g. red close button).
const MAC_TITLEBAR_SAFE_TOP_PX: f64 = 28.0;
const MAC_TITLEBAR_MIN_WINDOW_HEIGHT_PX: f64 = 160.0;

fn point_in_titlebar_safe_zone(rect: &CGRect, pt: ScreenPx) -> bool {
    rect.size.height >= MAC_TITLEBAR_MIN_WINDOW_HEIGHT_PX
        && pt.y < rect.origin.y + MAC_TITLEBAR_SAFE_TOP_PX
}

fn rect_contains(r: &CGRect, pt: ScreenPx) -> bool {
    const INSET: f64 = 1.0;
    pt.x >= r.origin.x + INSET
        && pt.x <= r.origin.x + r.size.width - INSET
        && pt.y >= r.origin.y + INSET
        && pt.y <= r.origin.y + r.size.height - INSET
}

fn verify_target_visible_topmost(expected_wid: u64, pts: &[ScreenPx]) -> TopmostCheck {
    let keys = cf_keys();
    let self_pid = std::process::id() as i64;
    let opts = K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY | K_CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS;
    let arr = unsafe { CfGuard(CGWindowListCopyWindowInfo(opts, 0)) };
    if arr.0.is_null() {
        set_topmost_diagnostic(Some("cg_window_list_unavailable".into()), false);
        return TopmostCheck::Covered;
    }
    let count = unsafe { CFArrayGetCount(arr.0) };

    // Pre-scan for expected_wid so we know target_pid before evaluating front-to-back overlays.
    let mut target_pid: Option<i32> = None;
    let mut expected_rect: Option<CGRect> = None;
    for i in 0..count {
        let dict = unsafe { CFArrayGetValueAtIndex(arr.0, i) };
        if dict.is_null() {
            continue;
        }
        let wid = unsafe { dict_i64_key(dict, keys.window_number) }
            .filter(|&n| n > 0)
            .map(|n| n as u64);
        if wid == Some(expected_wid) {
            target_pid = unsafe { dict_i64_key(dict, keys.window_owner_pid) }
                .filter(|&n| n > 0)
                .map(|n| n as i32);
            expected_rect = unsafe { dict_rect_key(dict, keys.window_bounds) };
            break;
        }
    }
    let target_pid_i64 = target_pid.map(i64::from);

    if expected_rect.is_none() {
        let diag = format!("target_off_space_or_hidden(wid={expected_wid})");
        set_topmost_diagnostic(Some(diag), false);
        log_covered_diagnostic(expected_wid, target_pid, expected_rect, pts, None);
        return TopmostCheck::Covered;
    }

    if let Some(rect) = expected_rect {
        if let Some(bad_pt) = pts
            .iter()
            .copied()
            .find(|&pt| point_in_titlebar_safe_zone(&rect, pt))
        {
            let diag = format!(
                "titlebar_safe_zone(win_y={:.0}, pt_y={:.0})",
                rect.origin.y, bad_pt.y
            );
            set_topmost_diagnostic(Some(diag), false);
            log_covered_diagnostic(expected_wid, target_pid, expected_rect, pts, None);
            return TopmostCheck::Covered;
        }
    }

    let mut matched = vec![false; pts.len()];
    let mut decided = vec![false; pts.len()];
    #[allow(clippy::type_complexity)]
    let mut first_blocker: Option<(u64, Option<i64>, Option<String>, i64, f64, CGRect)> = None;

    for i in 0..count {
        let dict = unsafe { CFArrayGetValueAtIndex(arr.0, i) };
        if dict.is_null() {
            continue;
        }
        // Restrict occlusion checks to normal, floating, and modal windows (0..=19),
        // excluding Dock (20), MainMenu (24), and Status/Screen-Recording indicators (25).
        let layer = unsafe { dict_i64_key(dict, keys.window_layer) }.unwrap_or(-1);
        if !(0..=19).contains(&layer) {
            continue;
        }
        let alpha = unsafe { dict_f64_key(dict, keys.window_alpha) }.unwrap_or(1.0);
        if alpha <= 0.05 {
            continue;
        }
        let Some(wid) = (unsafe { dict_i64_key(dict, keys.window_number) })
            .filter(|&n| n > 0)
            .map(|n| n as u64)
        else {
            continue;
        };
        let owner_pid = unsafe { dict_i64_key(dict, keys.window_owner_pid) };
        let owner_name = unsafe { dict_string_key(dict, keys.window_owner_name) };
        if wid != expected_wid
            && owner_name
                .as_deref()
                .is_some_and(is_non_blocking_system_owner)
        {
            continue;
        }
        // Ignore XiangqiX's own floating/translucent overlay windows, as well as the target
        // app's own floating/translucent child overlays (e.g. WeChat MiniProgram / iPhone
        // Mirroring / emulator HUD layers).
        if wid != expected_wid
            && (owner_pid == Some(self_pid)
                || (target_pid_i64.is_some() && owner_pid == target_pid_i64))
            && (layer > 0 || alpha < 0.99)
        {
            continue;
        }
        let Some(rect) = (unsafe { dict_rect_key(dict, keys.window_bounds) }) else {
            continue;
        };
        if rect.size.width < 10.0 || rect.size.height < 10.0 {
            continue;
        }
        // Ignore unnamed compositor/child sub-surfaces owned by the target app that sit
        // inside the target window's own frame (common in WeChat MiniProgram, Chromium,
        // Electron, and Metal/iOS-on-Mac views).
        if wid != expected_wid
            && target_pid_i64.is_some()
            && owner_pid == target_pid_i64
            && unsafe { dict_string_key(dict, keys.window_name) }.is_none()
            && expected_rect
                .as_ref()
                .is_some_and(|exp| rect_contained_within(&rect, exp, 24.0))
        {
            continue;
        }
        for (idx, &pt) in pts.iter().enumerate() {
            if !decided[idx] && rect_contains(&rect, pt) {
                decided[idx] = true;
                let is_target = wid == expected_wid;
                matched[idx] = is_target;
                if !is_target && first_blocker.is_none() {
                    first_blocker = Some((wid, owner_pid, owner_name.clone(), layer, alpha, rect));
                }
            }
        }
        if decided.iter().all(|&d| d) {
            break;
        }
    }

    if !matched.iter().all(|&m| m) {
        let blocker_was_self = first_blocker
            .as_ref()
            .is_some_and(|(_, pid, _, _, _, _)| *pid == Some(self_pid));
        let diag = if let Some((_, pid, ref name, layer, alpha, _)) = first_blocker {
            let role = if pid == Some(self_pid) {
                "self"
            } else if target_pid_i64.is_some() && pid == target_pid_i64 {
                "same_app"
            } else {
                "other"
            };
            let owner = name.as_deref().unwrap_or("unknown");
            format!("covered_by={owner}({role},layer={layer},alpha={alpha:.2})")
        } else if let Some(rect) = expected_rect {
            format!(
                "points_outside_window(rect={:.0},{:.0} {}x{}, pts={:.0},{:.0})",
                rect.origin.x,
                rect.origin.y,
                rect.size.width as i64,
                rect.size.height as i64,
                pts.first().map(|p| p.x).unwrap_or(0.0),
                pts.first().map(|p| p.y).unwrap_or(0.0),
            )
        } else {
            "covered_unknown".to_string()
        };
        set_topmost_diagnostic(Some(diag), blocker_was_self);
        let short_blocker = first_blocker.map(|(w, p, _, l, a, r)| (w, p, l, a, r));
        log_covered_diagnostic(expected_wid, target_pid, expected_rect, pts, short_blocker);
        return TopmostCheck::Covered;
    }
    set_topmost_diagnostic(None, false);
    if let Some(tpid) = target_pid {
        if focused_app_pid() == Some(tpid) {
            return TopmostCheck::TopmostAndFocused;
        }
    }
    TopmostCheck::TopmostUnfocused
}
thread_local! {
    static FOCUSED_PID_CACHE: std::cell::RefCell<Option<(std::time::Instant, Option<i32>)>> =
        const { std::cell::RefCell::new(None) };
    static LAST_COVERED_LOG: std::cell::RefCell<Option<std::time::Instant>> =
        const { std::cell::RefCell::new(None) };
}

fn log_covered_diagnostic(
    expected_wid: u64,
    target_pid: Option<i32>,
    expected_rect: Option<CGRect>,
    pts: &[ScreenPx],
    blocker: Option<(u64, Option<i64>, i64, f64, CGRect)>,
) {
    let now = std::time::Instant::now();
    let should_log = LAST_COVERED_LOG.with(|cell| {
        let mut slot = cell.borrow_mut();
        if slot.is_some_and(|prev| now.saturating_duration_since(prev).as_millis() < 800) {
            return false;
        }
        *slot = Some(now);
        true
    });
    if !should_log {
        return;
    }
    eprintln!(
        "[xq-link-mac-topmost] covered expected_wid={expected_wid} target_pid={target_pid:?} expected_rect={expected_rect:?} pts={pts:?} blocker={blocker:?}"
    );
}

fn invalidate_focused_app_pid_cache() {
    FOCUSED_PID_CACHE.with(|c| {
        *c.borrow_mut() = None;
    });
}

fn focused_app_pid() -> Option<i32> {
    const CACHE_TTL: std::time::Duration = std::time::Duration::from_millis(35);
    let now = std::time::Instant::now();
    if let Some(pid) = FOCUSED_PID_CACHE.with(|c| {
        c.borrow()
            .as_ref()
            .filter(|(ts, _)| now.saturating_duration_since(*ts) < CACHE_TTL)
            .map(|(_, pid)| *pid)
    }) {
        return pid;
    }
    let keys = cf_keys();
    let result = unsafe {
        let sys = CfGuard(AXUIElementCreateSystemWide());
        if sys.0.is_null() {
            None
        } else {
            let _ = AXUIElementSetMessagingTimeout(sys.0, 0.15);
            ax_copy_attr_key(sys.0, keys.ax_focused_app).and_then(|app| {
                let mut pid: i32 = 0;
                if AXUIElementGetPid(app.0, &mut pid) == K_AX_ERROR_SUCCESS && pid > 0 {
                    Some(pid)
                } else {
                    None
                }
            })
        }
    };
    FOCUSED_PID_CACHE.with(|c| {
        *c.borrow_mut() = Some((now, result));
    });
    result
}

fn lookup_window_pid_and_bounds(expected_wid: u64) -> Option<(i32, CGRect)> {
    let keys = cf_keys();
    // Direct single-window query avoids enumerating all windows on the system.
    let arr = unsafe {
        CfGuard(CGWindowListCopyWindowInfo(
            K_CG_WINDOW_LIST_OPTION_INCLUDING_WINDOW,
            expected_wid as u32,
        ))
    };
    if arr.0.is_null() {
        return None;
    }
    let count = unsafe { CFArrayGetCount(arr.0) };
    for i in 0..count {
        let dict = unsafe { CFArrayGetValueAtIndex(arr.0, i) };
        if dict.is_null() {
            continue;
        }
        let pid = unsafe { dict_i64_key(dict, keys.window_owner_pid) }
            .filter(|&n| n > 0)
            .map(|n| n as i32)?;
        let rect = unsafe { dict_rect_key(dict, keys.window_bounds) }.unwrap_or_default();
        return Some((pid, rect));
    }
    None
}

unsafe fn ax_copy_attr_key(el: *const c_void, key: *const c_void) -> Option<CfGuard> {
    if key.is_null() {
        return None;
    }
    let mut out: *const c_void = std::ptr::null();
    if AXUIElementCopyAttributeValue(el, key, &mut out) == K_AX_ERROR_SUCCESS && !out.is_null() {
        Some(CfGuard(out))
    } else {
        None
    }
}

unsafe fn ax_window_bounds_diff(win_el: *const c_void, target: &CGRect) -> Option<f64> {
    let keys = cf_keys();
    let pos_val = ax_copy_attr_key(win_el, keys.ax_position)?;
    let size_val = ax_copy_attr_key(win_el, keys.ax_size)?;
    let mut pt = CGPoint::default();
    let mut sz = CGSize::default();
    if !AXValueGetValue(
        pos_val.0,
        K_AX_VALUE_TYPE_CG_POINT,
        (&mut pt as *mut CGPoint).cast(),
    ) {
        return None;
    }
    if !AXValueGetValue(
        size_val.0,
        K_AX_VALUE_TYPE_CG_SIZE,
        (&mut sz as *mut CGSize).cast(),
    ) {
        return None;
    }
    Some(
        (pt.x - target.origin.x).abs()
            + (pt.y - target.origin.y).abs()
            + (sz.width - target.size.width).abs()
            + (sz.height - target.size.height).abs(),
    )
}

/// Run an AppKit closure on the macOS main queue without risking deadlock if the
/// main runloop is not pumping (e.g. inside headless unit tests).
fn run_on_main_thread_bounded<F: FnOnce() + Send + 'static>(timeout_ms: u64, f: F) {
    if unsafe { pthread_main_np() != 0 } {
        f();
        return;
    }
    struct DispatchCtx {
        work: Option<Box<dyn FnOnce() + Send>>,
        done: Arc<(Mutex<bool>, Condvar)>,
    }
    extern "C" fn trampoline(raw: *mut c_void) {
        let mut ctx = unsafe { Box::from_raw(raw.cast::<DispatchCtx>()) };
        if let Some(work) = ctx.work.take() {
            work();
        }
        {
            let (lock, cv) = &*ctx.done;
            if let Ok(mut guard) = lock.lock() {
                *guard = true;
                cv.notify_all();
            };
        }
    }
    let done = Arc::new((Mutex::new(false), Condvar::new()));
    let ctx = Box::new(DispatchCtx {
        work: Some(Box::new(f)),
        done: Arc::clone(&done),
    });
    unsafe {
        dispatch_async_f(
            (&_dispatch_main_q as *const u8).cast(),
            Box::into_raw(ctx).cast(),
            trampoline,
        );
    }
    {
        let (lock, cv) = &*done;
        if let Ok(guard) = lock.lock() {
            let _ = cv.wait_timeout_while(guard, Duration::from_millis(timeout_ms), |finished| {
                !*finished
            });
        };
    }
}

fn activate_ns_running_app(pid: i32, push_self_behind: bool) {
    run_on_main_thread_bounded(150, move || unsafe {
        let pool = objc_autoreleasePoolPush();
        let cls = objc_getClass(b"NSRunningApplication\0".as_ptr().cast());
        if !cls.is_null() {
            let sel_by_pid = sel_registerName(
                b"runningApplicationWithProcessIdentifier:\0"
                    .as_ptr()
                    .cast(),
            );
            let msg_by_pid: unsafe extern "C" fn(*const c_void, *const c_void, i32) -> *mut c_void =
                std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
            let app = msg_by_pid(cls, sel_by_pid, pid);
            if !app.is_null() {
                // macOS 14+ Cooperative Activation MUST run on the main thread so
                // WindowServer honors yielding activation from XiangqiX to the target app.
                let ns_app_cls = objc_getClass(b"NSApplication\0".as_ptr().cast());
                let mut shared_app: *mut c_void = std::ptr::null_mut();
                let mut yielded_cooperative = false;
                if !ns_app_cls.is_null() {
                    let sel_shared = sel_registerName(b"sharedApplication\0".as_ptr().cast());
                    let msg_shared: unsafe extern "C" fn(
                        *const c_void,
                        *const c_void,
                    ) -> *mut c_void = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
                    shared_app = msg_shared(ns_app_cls, sel_shared);
                    if !shared_app.is_null() {
                        let sel_yield =
                            sel_registerName(b"yieldActivationToApplication:\0".as_ptr().cast());
                        let sel_responds =
                            sel_registerName(b"respondsToSelector:\0".as_ptr().cast());
                        let msg_responds: unsafe extern "C" fn(
                            *mut c_void,
                            *const c_void,
                            *const c_void,
                        ) -> i8 = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
                        if msg_responds(shared_app, sel_responds, sel_yield) != 0 {
                            let msg_yield: unsafe extern "C" fn(
                                *mut c_void,
                                *const c_void,
                                *mut c_void,
                            ) = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
                            msg_yield(shared_app, sel_yield, app);
                            yielded_cooperative = true;
                        }
                    }
                }
                let sel_act = sel_registerName(b"activateWithOptions:\0".as_ptr().cast());
                let msg_act: unsafe extern "C" fn(*mut c_void, *const c_void, usize) -> i8 =
                    std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
                if yielded_cooperative {
                    // macOS 14+ Cooperative Activation: prefer activateWithOptions:0 after yield,
                    // falling back to NSApplicationActivateIgnoringOtherApps if needed.
                    if msg_act(app, sel_act, 0) == 0 {
                        let _ = msg_act(app, sel_act, NS_APPLICATION_ACTIVATE_IGNORING_OTHER_APPS);
                    }
                } else {
                    // macOS 13 and earlier: use NSApplicationActivateIgnoringOtherApps.
                    let _ = msg_act(app, sel_act, NS_APPLICATION_ACTIVATE_IGNORING_OTHER_APPS);
                }

                // If XiangqiX's own normal window (level 0) was covering the external board
                // (e.g. autoMiniOnAutoPlay=false on a compact laptop screen), push our normal
                // window behind the target without hiding XiangqiX or touching floating HUDs.
                if push_self_behind && !shared_app.is_null() {
                    let sel_windows = sel_registerName(b"windows\0".as_ptr().cast());
                    let msg_windows: unsafe extern "C" fn(
                        *mut c_void,
                        *const c_void,
                    ) -> *mut c_void = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
                    let windows = msg_windows(shared_app, sel_windows);
                    if !windows.is_null() {
                        let sel_count = sel_registerName(b"count\0".as_ptr().cast());
                        let msg_count: unsafe extern "C" fn(*mut c_void, *const c_void) -> usize =
                            std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
                        let sel_at = sel_registerName(b"objectAtIndex:\0".as_ptr().cast());
                        let msg_at: unsafe extern "C" fn(
                            *mut c_void,
                            *const c_void,
                            usize,
                        ) -> *mut c_void =
                            std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
                        let sel_visible = sel_registerName(b"isVisible\0".as_ptr().cast());
                        let msg_visible: unsafe extern "C" fn(*mut c_void, *const c_void) -> i8 =
                            std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
                        let sel_level = sel_registerName(b"level\0".as_ptr().cast());
                        let msg_level: unsafe extern "C" fn(*mut c_void, *const c_void) -> isize =
                            std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
                        let sel_order_back = sel_registerName(b"orderBack:\0".as_ptr().cast());
                        let msg_order_back: unsafe extern "C" fn(
                            *mut c_void,
                            *const c_void,
                            *const c_void,
                        ) = std::mem::transmute(objc_msgSend as unsafe extern "C" fn());
                        let count = msg_count(windows, sel_count);
                        for idx in 0..count {
                            let win = msg_at(windows, sel_at, idx);
                            if !win.is_null()
                                && msg_visible(win, sel_visible) != 0
                                && msg_level(win, sel_level) == 0
                            {
                                msg_order_back(win, sel_order_back, std::ptr::null());
                            }
                        }
                    }
                }
            }
        }
        objc_autoreleasePoolPop(pool);
    });
}

fn try_raise_ax_window(pid: i32, target_bounds: CGRect, push_self_behind: bool) {
    let keys = cf_keys();
    // Activate via main-thread Cooperative Activation first so macOS switches Spaces reliably.
    activate_ns_running_app(pid, push_self_behind);
    unsafe {
        let app_el = CfGuard(AXUIElementCreateApplication(pid));
        if app_el.0.is_null() {
            return;
        }
        let _ = AXUIElementSetMessagingTimeout(app_el.0, AX_MESSAGING_TIMEOUT_SECS);
        let _ = AXUIElementSetAttributeValue(app_el.0, keys.ax_frontmost, kCFBooleanTrue);
        if let Some(wins) = ax_copy_attr_key(app_el.0, keys.ax_windows) {
            let count = CFArrayGetCount(wins.0);
            let mut best_el: Option<*const c_void> = None;
            let mut best_diff: Option<f64> = None;
            for i in 0..count {
                let win = CFArrayGetValueAtIndex(wins.0, i);
                if win.is_null() {
                    continue;
                }
                let _ = AXUIElementSetMessagingTimeout(win, AX_MESSAGING_TIMEOUT_SECS);
                if let Some(diff) = ax_window_bounds_diff(win, &target_bounds) {
                    if best_diff.map_or(true, |b| diff < b) {
                        best_diff = Some(diff);
                        best_el = Some(win);
                    }
                } else if best_el.is_none() && count == 1 {
                    best_el = Some(win);
                }
            }
            if let Some(win) = best_el {
                if best_diff.map_or(count == 1, |d| d <= 200.0 || count == 1) {
                    let _ = AXUIElementSetAttributeValue(win, keys.ax_minimized, kCFBooleanFalse);
                    let _ = AXUIElementPerformAction(win, keys.ax_raise);
                    let _ = AXUIElementSetAttributeValue(win, keys.ax_main, kCFBooleanTrue);
                }
            }
        }
        let _ = AXUIElementSetAttributeValue(app_el.0, keys.ax_frontmost, kCFBooleanTrue);
    }
}
pub struct MacBackend {
    event_source: *mut c_void,
}

unsafe impl Send for MacBackend {}

impl MacBackend {
    pub fn new() -> Self {
        let event_source = unsafe { CGEventSourceCreate(K_CG_EVENT_SOURCE_STATE_PRIVATE) };
        Self { event_source }
    }
}

impl Drop for MacBackend {
    fn drop(&mut self) {
        if !self.event_source.is_null() {
            unsafe { CFRelease(self.event_source.cast()) };
            self.event_source = std::ptr::null_mut();
        }
    }
}

impl Default for MacBackend {
    fn default() -> Self {
        Self::new()
    }
}

pub fn check_permission() -> bool {
    unsafe { AXIsProcessTrusted() }
}

pub fn open_permission_settings() -> Result<(), InputError> {
    prompt_accessibility_trust();
    Command::new("open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
        .spawn()
        .map_err(|e| InputError::Platform(e.to_string()))?;
    Ok(())
}

/// Registers this process with TCC and shows the Accessibility consent prompt.
/// Returns the current trust state (also obtainable via [`check_permission`]).
pub fn prompt_accessibility_trust() -> bool {
    let Some(key) = cf_str("AXTrustedCheckOptionPrompt") else {
        return check_permission();
    };
    let keys = [key.0];
    let values = [unsafe { kCFBooleanTrue }];
    let opts = unsafe {
        CfGuard(CFDictionaryCreate(
            std::ptr::null(),
            keys.as_ptr(),
            values.as_ptr(),
            1,
            &kCFTypeDictionaryKeyCallBacks,
            &kCFTypeDictionaryValueCallBacks,
        ))
    };
    if opts.0.is_null() {
        return check_permission();
    }
    if unsafe { CFDictionaryGetValue(opts.0, key.0) }.is_null() {
        return check_permission();
    }
    unsafe { AXIsProcessTrustedWithOptions(opts.0) }
}

struct EventGuard(*mut c_void);

impl Drop for EventGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CFRelease(self.0) };
        }
    }
}

impl PlatformBackend for MacBackend {
    fn capabilities(&self) -> InputCaps {
        let granted = check_permission();
        InputCaps {
            foreground: true,
            background: false,
            drag: true,
            requires_permission: true,
            permission_granted: granted,
            note: if granted {
                "macOS 前台指针已就绪".to_string()
            } else if cfg!(debug_assertions) {
                let path = std::env::current_exe()
                    .map(|p| p.display().to_string())
                    .unwrap_or_else(|_| "<unknown>".to_string());
                format!("请在 系统设置 → 隐私与安全性 → 辅助功能 中授权进程：{path}")
            } else {
                "请在系统设置 → 隐私与安全性 → 辅助功能 中授权象棋X".to_string()
            },
        }
    }

    fn points_on_screen(&self, points: &[ScreenPx]) -> bool {
        points.iter().all(|pt| {
            if !pt.x.is_finite() || !pt.y.is_finite() {
                return false;
            }
            let mut display_id: u32 = 0;
            let mut count: u32 = 0;
            let err = unsafe {
                CGGetDisplaysWithPoint(CGPoint { x: pt.x, y: pt.y }, 1, &mut display_id, &mut count)
            };
            // Fail-open if CoreGraphics returns an unexpected error so normal clicks aren't blocked.
            err != 0 || count > 0
        })
    }

    fn cursor(&self) -> Option<ScreenPx> {
        unsafe {
            let ev = EventGuard(CGEventCreate(std::ptr::null()));
            if ev.0.is_null() {
                return None;
            }
            let pt = CGEventGetLocation(ev.0);
            Some(ScreenPx { x: pt.x, y: pt.y })
        }
    }

    fn check_topmost(&self, window_id: u64, points: &[ScreenPx]) -> TopmostCheck {
        verify_target_visible_topmost(window_id, points)
    }

    fn activate_window(&mut self, window_id: u64) -> Result<(), InputError> {
        let Some((pid, bounds)) = lookup_window_pid_and_bounds(window_id) else {
            set_topmost_diagnostic(
                Some(format!("window_lookup_failed(wid={window_id})")),
                false,
            );
            return Err(InputError::TargetNotForeground);
        };
        let push_self_behind = LAST_BLOCKER_WAS_SELF.load(Ordering::Relaxed);
        try_raise_ax_window(pid, bounds, push_self_behind);
        invalidate_focused_app_pid_cache();
        Ok(())
    }

    fn last_diagnostic(&self) -> Option<String> {
        get_last_topmost_diagnostic()
    }

    fn move_pointer(&mut self, pos: ScreenPx, dragging: bool) -> Result<(), InputError> {
        let ev_type = if dragging {
            K_CG_EVENT_LEFT_MOUSE_DRAGGED
        } else {
            K_CG_EVENT_MOUSE_MOVED
        };
        post_mouse(
            self.event_source.cast(),
            ev_type,
            pos,
            K_CG_MOUSE_BUTTON_LEFT,
            false,
        )
    }

    fn button(&mut self, pos: ScreenPx, btn: MouseButton, down: bool) -> Result<(), InputError> {
        let (ty, b) = match (btn, down) {
            (MouseButton::Left, true) => (K_CG_EVENT_LEFT_MOUSE_DOWN, K_CG_MOUSE_BUTTON_LEFT),
            (MouseButton::Left, false) => (K_CG_EVENT_LEFT_MOUSE_UP, K_CG_MOUSE_BUTTON_LEFT),
            (MouseButton::Right, true) => (K_CG_EVENT_RIGHT_MOUSE_DOWN, K_CG_MOUSE_BUTTON_RIGHT),
            (MouseButton::Right, false) => (K_CG_EVENT_RIGHT_MOUSE_UP, K_CG_MOUSE_BUTTON_RIGHT),
        };
        post_mouse(self.event_source.cast(), ty, pos, b, true)
    }
}

fn post_mouse(
    source: *const c_void,
    ev_type: u32,
    pos: ScreenPx,
    button: u32,
    is_click_edge: bool,
) -> Result<(), InputError> {
    unsafe {
        let ev = EventGuard(CGEventCreateMouseEvent(
            source,
            ev_type,
            CGPoint { x: pos.x, y: pos.y },
            button,
        ));
        if ev.0.is_null() {
            return Err(InputError::Platform(
                "CGEventCreateMouseEvent failed".into(),
            ));
        }
        // Clear inherited physical modifier keys (Cmd/Shift/Ctrl/Option).
        CGEventSetFlags(ev.0, 0);
        if is_click_edge {
            // Prevent rapid consecutive clicks on nearby squares from merging into a double-click.
            CGEventSetIntegerValueField(ev.0, K_CG_MOUSE_EVENT_CLICK_STATE, 1);
        }
        CGEventPost(K_CG_HID_EVENT_TAP, ev.0);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn activity_guard_acquires_and_drops_cleanly() {
        let guard = MacActivityGuard::new("xiangqix-link-test");
        assert!(
            !guard.token.is_null(),
            "NSProcessInfo.beginActivityWithOptions should return a valid token"
        );
        drop(guard);
    }

    #[test]
    fn point_in_mac_titlebar_safe_zone_is_rejected() {
        let win = CGRect {
            origin: CGPoint { x: 100.0, y: 80.0 },
            size: CGSize {
                width: 520.0,
                height: 740.0,
            },
        };
        assert!(point_in_titlebar_safe_zone(
            &win,
            ScreenPx { x: 118.0, y: 94.0 }
        ));
        assert!(!point_in_titlebar_safe_zone(
            &win,
            ScreenPx { x: 260.0, y: 240.0 }
        ));
    }

    #[test]
    fn non_blocking_system_owners_and_child_rect_containment() {
        assert!(is_non_blocking_system_owner("Control Center"));
        assert!(is_non_blocking_system_owner("Window Server"));
        assert!(!is_non_blocking_system_owner("Safari"));

        let outer = CGRect {
            origin: CGPoint { x: 100.0, y: 100.0 },
            size: CGSize {
                width: 600.0,
                height: 700.0,
            },
        };
        let inner = CGRect {
            origin: CGPoint { x: 104.0, y: 108.0 },
            size: CGSize {
                width: 590.0,
                height: 685.0,
            },
        };
        let sibling = CGRect {
            origin: CGPoint { x: 300.0, y: 100.0 },
            size: CGSize {
                width: 600.0,
                height: 700.0,
            },
        };
        assert!(rect_contained_within(&inner, &outer, 24.0));
        assert!(!rect_contained_within(&sibling, &outer, 24.0));
    }
}
