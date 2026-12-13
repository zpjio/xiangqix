use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

use crate::{InputAction, InputCaps, InputError, InputPlan, MouseButton, PointerDriver, ScreenPx};

const POINTER_RECLAIM_TOLERANCE_PX: f64 = 4.0;
const INPUT_MOUSE: u32 = 0;
const MOUSEEVENTF_MOVE: u32 = 0x0001;
const MOUSEEVENTF_LEFTDOWN: u32 = 0x0002;
const MOUSEEVENTF_LEFTUP: u32 = 0x0004;
const MOUSEEVENTF_RIGHTDOWN: u32 = 0x0008;
const MOUSEEVENTF_RIGHTUP: u32 = 0x0010;
const MOUSEEVENTF_VIRTUALDESK: u32 = 0x4000;
const MOUSEEVENTF_ABSOLUTE: u32 = 0x8000;

const SM_XVIRTUALSCREEN: i32 = 76;
const SM_YVIRTUALSCREEN: i32 = 77;
const SM_CXVIRTUALSCREEN: i32 = 78;
const SM_CYVIRTUALSCREEN: i32 = 79;

#[repr(C)]
#[derive(Clone, Copy)]
struct POINT {
    x: i32,
    y: i32,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct MOUSEINPUT {
    dx: i32,
    dy: i32,
    mouse_data: u32,
    dw_flags: u32,
    time: u32,
    dw_extra_info: usize,
}

#[repr(C)]
#[derive(Clone, Copy)]
union INPUT_UNION {
    mi: MOUSEINPUT,
    _pad: [u8; 32],
}

#[repr(C)]
#[derive(Clone, Copy)]
struct INPUT {
    r#type: u32,
    u: INPUT_UNION,
}

#[link(name = "user32")]
extern "system" {
    fn SendInput(c_inputs: u32, p_inputs: *const INPUT, cb_size: i32) -> u32;
    fn GetCursorPos(lp_point: *mut POINT) -> i32;
    fn GetForegroundWindow() -> isize;
    fn GetSystemMetrics(n_index: i32) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn GetLastError() -> u32;
}

pub struct WinPointerDriver;

impl WinPointerDriver {
    pub fn new() -> Self {
        Self
    }
}

impl Default for WinPointerDriver {
    fn default() -> Self {
        Self::new()
    }
}

impl PointerDriver for WinPointerDriver {
    fn capabilities(&self) -> InputCaps {
        InputCaps {
            foreground: true,
            background: false,
            drag: true,
            requires_permission: false,
            permission_granted: true,
            note: "Windows SendInput 前台输入已就绪（目标窗口以管理员运行时需同权启动）"
                .to_string(),
        }
    }

    fn cursor(&self) -> Option<ScreenPx> {
        let mut pt = POINT { x: 0, y: 0 };
        let ok = unsafe { GetCursorPos(&mut pt) };
        if ok != 0 {
            Some(ScreenPx {
                x: pt.x as f64,
                y: pt.y as f64,
            })
        } else {
            None
        }
    }

    fn execute(
        &mut self,
        plan: &InputPlan,
        expected_window_id: Option<u64>,
        abort_flag: &AtomicBool,
    ) -> Result<(), InputError> {
        check_foreground_window(expected_window_id)?;
        let mut expected_cursor: Option<ScreenPx> = None;
        let mut pressed: Option<MouseButton> = None;

        let res = (|| -> Result<(), InputError> {
            for action in &plan.actions {
                if abort_flag.load(Ordering::Relaxed) {
                    return Err(InputError::Aborted);
                }
                check_foreground_window(expected_window_id)?;
                match *action {
                    InputAction::MoveTo {
                        pos,
                        step_delay_ms,
                        dragging: _,
                    } => {
                        send_move(pos)?;
                        expected_cursor = Some(pos);
                        thread::sleep(Duration::from_millis(step_delay_ms as u64));
                    }
                    InputAction::MouseDown(btn) => {
                        if let Some(target) = expected_cursor {
                            if self.cursor().is_some_and(|c| {
                                ((c.x - target.x).powi(2) + (c.y - target.y).powi(2)).sqrt()
                                    > POINTER_RECLAIM_TOLERANCE_PX
                            }) {
                                send_move(target)?;
                                thread::sleep(Duration::from_millis(10));
                                if abort_flag.load(Ordering::Relaxed) {
                                    return Err(InputError::Aborted);
                                }
                                check_foreground_window(expected_window_id)?;
                            }
                        }
                        let flag = match btn {
                            MouseButton::Left => MOUSEEVENTF_LEFTDOWN,
                            MouseButton::Right => MOUSEEVENTF_RIGHTDOWN,
                        };
                        send_flags(0, 0, flag)?;
                        pressed = Some(btn);
                    }
                    InputAction::MouseUp(btn) => {
                        if let Some(target) = expected_cursor {
                            if self.cursor().is_some_and(|c| {
                                ((c.x - target.x).powi(2) + (c.y - target.y).powi(2)).sqrt()
                                    > POINTER_RECLAIM_TOLERANCE_PX
                            }) {
                                send_move(target)?;
                                thread::sleep(Duration::from_millis(10));
                                if abort_flag.load(Ordering::Relaxed) {
                                    return Err(InputError::Aborted);
                                }
                                check_foreground_window(expected_window_id)?;
                            }
                        }
                        let flag = match btn {
                            MouseButton::Left => MOUSEEVENTF_LEFTUP,
                            MouseButton::Right => MOUSEEVENTF_RIGHTUP,
                        };
                        send_flags(0, 0, flag)?;
                        if pressed == Some(btn) {
                            pressed = None;
                        }
                    }
                    InputAction::WaitMs(ms) => {
                        let deadline = std::time::Instant::now() + Duration::from_millis(ms as u64);
                        while let Some(rem) =
                            deadline.checked_duration_since(std::time::Instant::now())
                        {
                            if abort_flag.load(Ordering::Relaxed) {
                                return Err(InputError::Aborted);
                            }
                            thread::sleep(rem.min(Duration::from_millis(25)));
                        }
                    }
                }
            }
            Ok(())
        })();

        if res.is_err() {
            if let Some(btn) = pressed.take() {
                let up_flag = match btn {
                    MouseButton::Left => MOUSEEVENTF_LEFTUP,
                    MouseButton::Right => MOUSEEVENTF_RIGHTUP,
                };
                let _ = send_flags(0, 0, up_flag);
            }
        }
        res
    }
}

fn check_foreground_window(expected_window_id: Option<u64>) -> Result<(), InputError> {
    if let Some(hwnd) = expected_window_id {
        let fg = unsafe { GetForegroundWindow() };
        if fg as u64 != hwnd {
            return Err(InputError::TargetNotForeground);
        }
    }
    Ok(())
}

fn send_move(pos: ScreenPx) -> Result<(), InputError> {
    let vx = unsafe { GetSystemMetrics(SM_XVIRTUALSCREEN) } as f64;
    let vy = unsafe { GetSystemMetrics(SM_YVIRTUALSCREEN) } as f64;
    let vw = unsafe { GetSystemMetrics(SM_CXVIRTUALSCREEN) }.max(1) as f64;
    let vh = unsafe { GetSystemMetrics(SM_CYVIRTUALSCREEN) }.max(1) as f64;
    let nx = (((pos.x - vx) * 65535.0) / (vw - 1.0).max(1.0))
        .round()
        .clamp(0.0, 65535.0) as i32;
    let ny = (((pos.y - vy) * 65535.0) / (vh - 1.0).max(1.0))
        .round()
        .clamp(0.0, 65535.0) as i32;
    send_flags(
        nx,
        ny,
        MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
    )
}

fn send_flags(dx: i32, dy: i32, dw_flags: u32) -> Result<(), InputError> {
    let input = INPUT {
        r#type: INPUT_MOUSE,
        u: INPUT_UNION {
            mi: MOUSEINPUT {
                dx,
                dy,
                mouse_data: 0,
                dw_flags,
                time: 0,
                dw_extra_info: 0,
            },
        },
    };
    let sent = unsafe { SendInput(1, &input, std::mem::size_of::<INPUT>() as i32) };
    if sent == 0 {
        let err = unsafe { GetLastError() };
        if err == 5 {
            return Err(InputError::PermissionDenied(
                "Windows UIPI 拒绝发送输入，请以相同权限运行象棋X".into(),
            ));
        }
        return Err(InputError::Platform(format!(
            "SendInput failed (err={err})"
        )));
    }
    Ok(())
}
