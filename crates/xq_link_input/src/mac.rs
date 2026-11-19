use std::ffi::c_void;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

use crate::{InputAction, InputCaps, InputError, InputPlan, MouseButton, PointerDriver, ScreenPx};

const DRIFT_THRESHOLD_PX: f64 = 24.0;

#[repr(C)]
#[derive(Clone, Copy, Debug)]
struct CGPoint {
    x: f64,
    y: f64,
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
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRelease(cf: *const c_void);
}

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> bool;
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
        _expected_window_id: Option<u64>,
        abort_flag: &AtomicBool,
    ) -> Result<(), InputError> {
        if !check_permission() {
            return Err(InputError::PermissionDenied(
                "macOS 需要授予「辅助功能」权限才可执行自动走棋".into(),
            ));
        }
        let mut expected_cursor = self.cursor();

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
                    let pos = expected_cursor
                        .or(self.last_pos)
                        .unwrap_or(plan.target_from);
                    let (ty, b) = match btn {
                        MouseButton::Left => (K_CG_EVENT_LEFT_MOUSE_DOWN, K_CG_MOUSE_BUTTON_LEFT),
                        MouseButton::Right => {
                            (K_CG_EVENT_RIGHT_MOUSE_DOWN, K_CG_MOUSE_BUTTON_RIGHT)
                        }
                    };
                    post_mouse(ty, pos, b)?;
                }
                InputAction::MouseUp(btn) => {
                    let pos = expected_cursor.or(self.last_pos).unwrap_or(plan.target_to);
                    let (ty, b) = match btn {
                        MouseButton::Left => (K_CG_EVENT_LEFT_MOUSE_UP, K_CG_MOUSE_BUTTON_LEFT),
                        MouseButton::Right => (K_CG_EVENT_RIGHT_MOUSE_UP, K_CG_MOUSE_BUTTON_RIGHT),
                    };
                    post_mouse(ty, pos, b)?;
                }
                InputAction::WaitMs(ms) => {
                    thread::sleep(Duration::from_millis(ms as u64));
                }
            }
        }
        Ok(())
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
