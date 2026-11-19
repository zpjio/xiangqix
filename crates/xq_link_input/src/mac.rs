use std::ffi::{c_char, c_void, CString};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

use crate::{InputAction, InputCaps, InputError, InputPlan, MouseButton, PointerDriver, ScreenPx};

const DRIFT_THRESHOLD_PX: f64 = 24.0;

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
    pt.x >= r.origin.x
        && pt.x <= r.origin.x + r.size.width
        && pt.y >= r.origin.y
        && pt.y <= r.origin.y + r.size.height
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
        if layer != 0 {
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
    Command::new("open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
        .spawn()
        .map_err(|e| InputError::Platform(e.to_string()))?;
    Ok(())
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
        verify_target_visible_topmost(expected_window_id, &[plan.target_from, plan.target_to])?;
        let mut expected_cursor = self.cursor();
        let mut pressed: Option<MouseButton> = None;

        let res = (|| -> Result<(), InputError> {
            for action in &plan.actions {
                if abort_flag.load(Ordering::Relaxed) {
                    return Err(InputError::Aborted);
                }
                if let (Some(exp), Some(actual)) = (expected_cursor, self.cursor()) {
                    let d = ((exp.x - actual.x).powi(2) + (exp.y - actual.y).powi(2)).sqrt();
                    if d > DRIFT_THRESHOLD_PX {
                        return Err(InputError::UserIntervened);
                    }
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
                        thread::sleep(Duration::from_millis(step_delay_ms as u64));
                    }
                    InputAction::MouseDown(btn) => {
                        verify_target_visible_topmost(
                            expected_window_id,
                            &[expected_cursor
                                .or(self.last_pos)
                                .unwrap_or(plan.target_from)],
                        )?;
                        let pos = expected_cursor
                            .or(self.last_pos)
                            .unwrap_or(plan.target_from);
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
                    }
                    InputAction::MouseUp(btn) => {
                        let pos = expected_cursor.or(self.last_pos).unwrap_or(plan.target_to);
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
                    }
                    InputAction::WaitMs(ms) => {
                        thread::sleep(Duration::from_millis(ms as u64));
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
