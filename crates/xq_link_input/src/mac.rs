use std::ffi::{c_char, c_void, CString};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use crate::{InputAction, InputCaps, InputError, InputPlan, MouseButton, PointerDriver, ScreenPx};

const POINTER_RECLAIM_TOLERANCE_PX: f64 = 4.0;
const CURSOR_SETTLE_DELTA_PX: f64 = 6.0;

fn cursor_distance_px(a: ScreenPx, b: ScreenPx) -> f64 {
    ((a.x - b.x).powi(2) + (a.y - b.y).powi(2)).sqrt()
}

fn needs_pointer_reclaim(actual: Option<ScreenPx>, target: ScreenPx) -> bool {
    actual.is_some_and(|c| cursor_distance_px(c, target) > POINTER_RECLAIM_TOLERANCE_PX)
}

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
const K_CG_EVENT_LEFT_MOUSE_DOWN: u32 = 1;
const K_CG_EVENT_LEFT_MOUSE_UP: u32 = 2;
const K_CG_EVENT_RIGHT_MOUSE_DOWN: u32 = 3;
const K_CG_EVENT_RIGHT_MOUSE_UP: u32 = 4;
const K_CG_EVENT_MOUSE_MOVED: u32 = 5;
const K_CG_EVENT_LEFT_MOUSE_DRAGGED: u32 = 6;
const K_CG_MOUSE_BUTTON_LEFT: u32 = 0;
const K_CG_MOUSE_BUTTON_RIGHT: u32 = 1;
const K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY: u32 = 1 << 0;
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

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventCreate(source: *const c_void) -> *mut c_void;
    fn CGEventGetLocation(event: *const c_void) -> CGPoint;
    fn CGEventCreateMouseEvent(
        source: *const c_void,
        mouse_type: u32,
        mouse_cursor_position: CGPoint,
        mouse_button: u32,
    ) -> *mut c_void;
    fn CGEventPost(tap: u32, event: *mut c_void);
    fn CGWindowListCopyWindowInfo(option: u32, relative_to_window: u32) -> *const c_void;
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
    fn CFNumberGetValue(number: *const c_void, the_type: isize, value_ptr: *mut c_void) -> bool;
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

#[link(name = "objc")]
extern "C" {
    fn objc_getClass(name: *const c_char) -> *const c_void;
    fn sel_registerName(name: *const c_char) -> *const c_void;
    fn objc_msgSend();
    fn objc_autoreleasePoolPush() -> *mut c_void;
    fn objc_autoreleasePoolPop(pool: *mut c_void);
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

// These two CoreFoundation symbols are *struct constants*, not pointers to
// pointers. Declaring them as `*const c_void` and passing their value reads the
// first field (`version` == 0) and hands NULL callbacks to CFDictionaryCreate;
// the resulting dictionary then crashes inside AXIsProcessTrustedWithOptions.
// Keep them opaque and pass their ADDRESS instead.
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

unsafe fn dict_f64(dict: *const c_void, key: &str) -> Option<f64> {
    let k = cf_str(key)?;
    let val = CFDictionaryGetValue(dict, k.0);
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

fn rect_contains(r: &CGRect, pt: ScreenPx) -> bool {
    // Inset by ~1px so a point sitting exactly on a shared window border isn't
    // claimed by whichever of the two windows happens to enumerate first.
    const INSET: f64 = 1.0;
    pt.x >= r.origin.x + INSET
        && pt.x <= r.origin.x + r.size.width - INSET
        && pt.y >= r.origin.y + INSET
        && pt.y <= r.origin.y + r.size.height - INSET
}

fn verify_target_visible_topmost(
    expected_window_id: Option<u64>,
    pts: &[ScreenPx],
) -> Result<(), InputError> {
    let Some(expected_wid) = expected_window_id else {
        return Ok(());
    };
    let opts = K_CG_WINDOW_LIST_OPTION_ON_SCREEN_ONLY | K_CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS;
    let arr = unsafe { CfGuard(CGWindowListCopyWindowInfo(opts, 0)) };
    if arr.0.is_null() {
        return Err(InputError::TargetNotForeground);
    }
    let count = unsafe { CFArrayGetCount(arr.0) };
    let mut matched = vec![false; pts.len()];
    let mut decided = vec![false; pts.len()];

    for i in 0..count {
        let dict = unsafe { CFArrayGetValueAtIndex(arr.0, i) };
        if dict.is_null() {
            continue;
        }
        let layer = unsafe { dict_i64(dict, "kCGWindowLayer") }.unwrap_or(-1);
        // Skip desktop wallpaper/background (`layer < 0`) and system cursor /
        // screensaver layers (`layer >= 1000`), while keeping floating panels,
        // modal sheets, popovers, and notifications (`0 <= layer < 1000`) so an
        // occluding overlay covering the board is not clicked through.
        if !(0..1000).contains(&layer) {
            continue;
        }
        let alpha = unsafe { dict_f64(dict, "kCGWindowAlpha") }.unwrap_or(1.0);
        if alpha <= 0.01 {
            continue;
        }
        let Some(rect) = (unsafe { dict_rect(dict, "kCGWindowBounds") }) else {
            continue;
        };
        if rect.size.width < 10.0 || rect.size.height < 10.0 {
            continue;
        }
        let Some(wid) = (unsafe { dict_i64(dict, "kCGWindowNumber") })
            .filter(|&n| n > 0)
            .map(|n| n as u64)
        else {
            continue;
        };
        for (idx, &pt) in pts.iter().enumerate() {
            if !decided[idx] && rect_contains(&rect, pt) {
                decided[idx] = true;
                matched[idx] = wid == expected_wid;
            }
        }
        if decided.iter().all(|&d| d) {
            break;
        }
    }

    if matched.iter().all(|&m| m) {
        Ok(())
    } else {
        Err(InputError::TargetNotForeground)
    }
}

fn lookup_window_pid_and_bounds(expected_wid: u64) -> Option<(i32, CGRect)> {
    let opts = K_CG_WINDOW_LIST_EXCLUDE_DESKTOP_ELEMENTS;
    let arr = unsafe { CfGuard(CGWindowListCopyWindowInfo(opts, 0)) };
    if arr.0.is_null() {
        return None;
    }
    let count = unsafe { CFArrayGetCount(arr.0) };
    for i in 0..count {
        let dict = unsafe { CFArrayGetValueAtIndex(arr.0, i) };
        if dict.is_null() {
            continue;
        }
        let Some(wid) = (unsafe { dict_i64(dict, "kCGWindowNumber") })
            .filter(|&n| n > 0)
            .map(|n| n as u64)
        else {
            continue;
        };
        if wid != expected_wid {
            continue;
        }
        let pid = unsafe { dict_i64(dict, "kCGWindowOwnerPID") }
            .filter(|&n| n > 0)
            .map(|n| n as i32)?;
        let rect = unsafe { dict_rect(dict, "kCGWindowBounds") }.unwrap_or_default();
        return Some((pid, rect));
    }
    None
}

unsafe fn ax_copy_attr(el: *const c_void, attr: &str) -> Option<CfGuard> {
    let key = cf_str(attr)?;
    let mut out: *const c_void = std::ptr::null();
    if AXUIElementCopyAttributeValue(el, key.0, &mut out) == K_AX_ERROR_SUCCESS && !out.is_null() {
        Some(CfGuard(out))
    } else {
        None
    }
}

unsafe fn ax_window_bounds_diff(win_el: *const c_void, target: &CGRect) -> Option<f64> {
    let pos_val = ax_copy_attr(win_el, "AXPosition")?;
    let size_val = ax_copy_attr(win_el, "AXSize")?;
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

fn try_raise_ax_window(pid: i32, target_bounds: CGRect) {
    unsafe {
        let app_el = CfGuard(AXUIElementCreateApplication(pid));
        if app_el.0.is_null() {
            return;
        }
        let _ = AXUIElementSetMessagingTimeout(app_el.0, AX_MESSAGING_TIMEOUT_SECS);
        if let Some(wins) = ax_copy_attr(app_el.0, "AXWindows") {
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
                // Only raise the sole AXWindow fallback when its bounds couldn't be
                // measured (`best_diff.is_none()`), never when measured bounds differ
                // sharply (which means the target window is on another Space).
                if best_diff.map_or(count == 1, |d| d <= 24.0) {
                    if let Some(raise_act) = cf_str("AXRaise") {
                        let _ = AXUIElementPerformAction(win, raise_act.0);
                    }
                    if let Some(main_attr) = cf_str("AXMain") {
                        let _ = AXUIElementSetAttributeValue(win, main_attr.0, kCFBooleanTrue);
                    }
                }
            }
        }
        if let Some(front_attr) = cf_str("AXFrontmost") {
            let _ = AXUIElementSetAttributeValue(app_el.0, front_attr.0, kCFBooleanTrue);
        }
    }
}

/// On macOS multi-Space setups the target window may be on another Space (or occluded
/// behind XiangqiX). Activate its owning app via Accessibility so macOS switches to
/// that Space and brings the board to the foreground before mouse input is posted.
fn bring_target_window_to_front(
    expected_wid: u64,
    pts: &[ScreenPx],
    abort_flag: &AtomicBool,
) -> bool {
    let Some((pid, bounds)) = lookup_window_pid_and_bounds(expected_wid) else {
        return false;
    };
    try_raise_ax_window(pid, bounds);
    let started = Instant::now();
    let mut retried_raise = false;
    while started.elapsed() < Duration::from_millis(900) {
        if abort_flag.load(Ordering::Relaxed) {
            return false;
        }
        if verify_target_visible_topmost(Some(expected_wid), pts).is_ok() {
            let settle_deadline = Instant::now() + Duration::from_millis(220);
            while let Some(rem) = settle_deadline.checked_duration_since(Instant::now()) {
                if abort_flag.load(Ordering::Relaxed) {
                    return false;
                }
                thread::sleep(rem.min(Duration::from_millis(40)));
            }
            if abort_flag.load(Ordering::Relaxed) {
                return false;
            }
            if verify_target_visible_topmost(Some(expected_wid), pts).is_ok() {
                return true;
            }
        }
        if !retried_raise && started.elapsed() >= Duration::from_millis(250) {
            retried_raise = true;
            try_raise_ax_window(pid, bounds);
        }
        thread::sleep(Duration::from_millis(50));
    }
    false
}

fn next_step_sleep(
    scheduled_at: &mut Instant,
    now: Instant,
    step_delay: Duration,
) -> Option<Duration> {
    *scheduled_at += step_delay;
    scheduled_at.checked_duration_since(now)
}

struct EventGuard(*mut c_void);

impl Drop for EventGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CFRelease(self.0) };
        }
    }
}

pub struct MacPointerDriver {
    last_pos: Option<ScreenPx>,
}

impl MacPointerDriver {
    pub fn new() -> Self {
        Self { last_pos: None }
    }

    /// When the user bumped/moved the mouse, wait briefly for hand motion to
    /// settle before re-claiming the pointer onto `target`. Returns `Ok(true)` if
    /// drift was detected and settled, `Ok(false)` when already on target.
    fn wait_for_cursor_settle(
        &self,
        target: ScreenPx,
        abort_flag: &AtomicBool,
    ) -> Result<bool, InputError> {
        if !needs_pointer_reclaim(self.cursor(), target) {
            return Ok(false);
        }
        let started = Instant::now();
        let mut prev = self.cursor();
        let mut calm_since: Option<Instant> = None;
        while started.elapsed() < Duration::from_millis(1200) {
            if abort_flag.load(Ordering::Relaxed) {
                return Err(InputError::Aborted);
            }
            thread::sleep(Duration::from_millis(30));
            if abort_flag.load(Ordering::Relaxed) {
                return Err(InputError::Aborted);
            }
            let cur = self.cursor();
            if let (Some(p), Some(c)) = (prev, cur) {
                if cursor_distance_px(p, c) <= CURSOR_SETTLE_DELTA_PX {
                    let since = *calm_since.get_or_insert_with(Instant::now);
                    if since.elapsed() >= Duration::from_millis(120) {
                        return Ok(true);
                    }
                } else {
                    calm_since = None;
                }
            }
            prev = cur;
        }
        Ok(true)
    }
}

impl Default for MacPointerDriver {
    fn default() -> Self {
        Self::new()
    }
}

pub fn check_permission() -> bool {
    unsafe { AXIsProcessTrusted() }
}

pub fn open_permission_settings() -> Result<(), InputError> {
    // Trigger the TCC prompt for the *current* process first. Without this,
    // dev builds (unsigned, rebuilt in place) never appear in the Accessibility
    // list under the exact path the OS is checking, so a manually added entry
    // looks granted but AXIsProcessTrusted() still returns false.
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
    // Guard against a malformed dictionary ever reaching the AX API again:
    // AXIsProcessTrustedWithOptions calls CFGetTypeID on the value and crashes
    // with EXC_BAD_ACCESS at 0x8 when it is NULL.
    if unsafe { CFDictionaryGetValue(opts.0, key.0) }.is_null() {
        return check_permission();
    }
    unsafe { AXIsProcessTrustedWithOptions(opts.0) }
}

impl PointerDriver for MacPointerDriver {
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
                // Unsigned dev binaries are matched by their exact executable
                // path, so show it verbatim — adding a same-named app or a
                // stale path silently leaves AXIsProcessTrusted() false.
                let path = std::env::current_exe()
                    .map(|p| p.display().to_string())
                    .unwrap_or_else(|_| "<unknown>".to_string());
                format!("请在 系统设置 → 隐私与安全性 → 辅助功能 中授权进程：{path}")
            } else {
                "请在系统设置 → 隐私与安全性 → 辅助功能 中授权象棋X".to_string()
            },
        }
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

    fn execute(
        &mut self,
        plan: &InputPlan,
        expected_window_id: Option<u64>,
        abort_flag: &AtomicBool,
    ) -> Result<(), InputError> {
        if !check_permission() {
            return Err(InputError::PermissionDenied(
                "macOS 需要授予「辅助功能」权限才可执行自动走棋".into(),
            ));
        }
        if verify_target_visible_topmost(expected_window_id, &[plan.target_from, plan.target_to])
            .is_err()
        {
            if let Some(wid) = expected_window_id {
                if !bring_target_window_to_front(
                    wid,
                    &[plan.target_from, plan.target_to],
                    abort_flag,
                ) {
                    if abort_flag.load(Ordering::Relaxed) {
                        return Err(InputError::Aborted);
                    }
                    return Err(InputError::TargetNotForeground);
                }
            } else {
                return Err(InputError::TargetNotForeground);
            }
        }
        let mut expected_cursor: Option<ScreenPx> = None;
        let mut pressed: Option<MouseButton> = None;
        let mut scheduled_at = Instant::now();

        let res = (|| -> Result<(), InputError> {
            for action in &plan.actions {
                if abort_flag.load(Ordering::Relaxed) {
                    return Err(InputError::Aborted);
                }
                match *action {
                    InputAction::MoveTo {
                        pos,
                        step_delay_ms,
                        dragging,
                    } => {
                        let ev_type = if dragging {
                            K_CG_EVENT_LEFT_MOUSE_DRAGGED
                        } else {
                            K_CG_EVENT_MOUSE_MOVED
                        };
                        post_mouse(ev_type, pos, K_CG_MOUSE_BUTTON_LEFT)?;
                        self.last_pos = Some(pos);
                        expected_cursor = Some(pos);
                        if let Some(rem) = next_step_sleep(
                            &mut scheduled_at,
                            Instant::now(),
                            Duration::from_millis(step_delay_ms as u64),
                        ) {
                            thread::sleep(rem);
                        }
                    }
                    InputAction::MouseDown(btn) => {
                        let pos = expected_cursor
                            .or(self.last_pos)
                            .unwrap_or(plan.target_from);
                        let drifted = self.wait_for_cursor_settle(pos, abort_flag)?;
                        if verify_target_visible_topmost(expected_window_id, &[pos]).is_err() {
                            if let Some(wid) = expected_window_id {
                                if !bring_target_window_to_front(wid, &[pos], abort_flag) {
                                    if abort_flag.load(Ordering::Relaxed) {
                                        return Err(InputError::Aborted);
                                    }
                                    return Err(InputError::TargetNotForeground);
                                }
                            } else {
                                return Err(InputError::TargetNotForeground);
                            }
                        }
                        if drifted || needs_pointer_reclaim(self.cursor(), pos) {
                            post_mouse(K_CG_EVENT_MOUSE_MOVED, pos, K_CG_MOUSE_BUTTON_LEFT)?;
                            thread::sleep(Duration::from_millis(12));
                        }
                        let (ty, b) = match btn {
                            MouseButton::Left => {
                                (K_CG_EVENT_LEFT_MOUSE_DOWN, K_CG_MOUSE_BUTTON_LEFT)
                            }
                            MouseButton::Right => {
                                (K_CG_EVENT_RIGHT_MOUSE_DOWN, K_CG_MOUSE_BUTTON_RIGHT)
                            }
                        };
                        post_mouse(ty, pos, b)?;
                        pressed = Some(btn);
                        scheduled_at = Instant::now();
                    }
                    InputAction::MouseUp(btn) => {
                        let pos = expected_cursor.or(self.last_pos).unwrap_or(plan.target_to);
                        if pressed.is_some()
                            && verify_target_visible_topmost(expected_window_id, &[pos]).is_err()
                        {
                            return Err(InputError::TargetNotForeground);
                        }
                        if needs_pointer_reclaim(self.cursor(), pos) {
                            let ev_type = if pressed == Some(MouseButton::Left) {
                                K_CG_EVENT_LEFT_MOUSE_DRAGGED
                            } else {
                                K_CG_EVENT_MOUSE_MOVED
                            };
                            post_mouse(ev_type, pos, K_CG_MOUSE_BUTTON_LEFT)?;
                            thread::sleep(Duration::from_millis(10));
                            if abort_flag.load(Ordering::Relaxed) {
                                return Err(InputError::Aborted);
                            }
                        }
                        if pressed.is_some()
                            && verify_target_visible_topmost(expected_window_id, &[pos]).is_err()
                        {
                            return Err(InputError::TargetNotForeground);
                        }
                        let (ty, b) = match btn {
                            MouseButton::Left => (K_CG_EVENT_LEFT_MOUSE_UP, K_CG_MOUSE_BUTTON_LEFT),
                            MouseButton::Right => {
                                (K_CG_EVENT_RIGHT_MOUSE_UP, K_CG_MOUSE_BUTTON_RIGHT)
                            }
                        };
                        post_mouse(ty, pos, b)?;
                        if pressed == Some(btn) {
                            pressed = None;
                        }
                        scheduled_at = Instant::now();
                    }
                    InputAction::WaitMs(ms) => {
                        let wait_deadline = Instant::now() + Duration::from_millis(ms as u64);
                        while let Some(rem) = wait_deadline.checked_duration_since(Instant::now()) {
                            if abort_flag.load(Ordering::Relaxed) {
                                return Err(InputError::Aborted);
                            }
                            thread::sleep(rem.min(Duration::from_millis(25)));
                        }
                        scheduled_at = Instant::now();
                    }
                }
            }
            Ok(())
        })();

        if res.is_err() {
            if let Some(btn) = pressed.take() {
                let pos = expected_cursor.or(self.last_pos).unwrap_or(plan.target_to);
                let (ty, b) = match btn {
                    MouseButton::Left => (K_CG_EVENT_LEFT_MOUSE_UP, K_CG_MOUSE_BUTTON_LEFT),
                    MouseButton::Right => (K_CG_EVENT_RIGHT_MOUSE_UP, K_CG_MOUSE_BUTTON_RIGHT),
                };
                let _ = post_mouse(ty, pos, b);
            }
        }
        res
    }
}

fn post_mouse(ev_type: u32, pos: ScreenPx, button: u32) -> Result<(), InputError> {
    unsafe {
        let ev = EventGuard(CGEventCreateMouseEvent(
            std::ptr::null(),
            ev_type,
            CGPoint { x: pos.x, y: pos.y },
            button,
        ));
        if ev.0.is_null() {
            return Err(InputError::Platform(
                "CGEventCreateMouseEvent failed".into(),
            ));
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
    fn next_step_sleep_catches_up_after_overshoot() {
        let t0 = Instant::now();
        let mut scheduled = t0;
        let step = Duration::from_millis(12);

        // Simulate an OS sleep stall that jumps wall-clock time to t0 + 200ms.
        let now_after_stall = t0 + Duration::from_millis(200);

        // First 16 steps (16 * 12ms = 192ms <= 200ms) must return None to catch up.
        for _ in 0..16 {
            assert_eq!(next_step_sleep(&mut scheduled, now_after_stall, step), None);
        }

        // Step 17 puts schedule at t0 + 204ms -> 4ms positive sleep remains.
        assert_eq!(
            next_step_sleep(&mut scheduled, now_after_stall, step),
            Some(Duration::from_millis(4))
        );
        // Step 18 at t0 + 204ms resumes full 12ms cadence.
        assert_eq!(
            next_step_sleep(&mut scheduled, t0 + Duration::from_millis(204), step),
            Some(Duration::from_millis(12))
        );
    }

    #[test]
    fn needs_pointer_reclaim_detects_drift_above_threshold() {
        let target = ScreenPx { x: 400.0, y: 300.0 };
        assert!(!needs_pointer_reclaim(None, target));
        assert!(!needs_pointer_reclaim(
            Some(ScreenPx { x: 402.0, y: 302.0 }),
            target
        ));
        assert!(needs_pointer_reclaim(
            Some(ScreenPx { x: 410.0, y: 300.0 }),
            target
        ));
    }
}
