use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

use x11rb::connection::Connection;
use x11rb::protocol::xproto::ConnectionExt as _;
use x11rb::protocol::xtest::ConnectionExt as _;
use x11rb::rust_connection::RustConnection;

use crate::{InputAction, InputCaps, InputError, InputPlan, MouseButton, PointerDriver, ScreenPx};

const DRIFT_THRESHOLD_PX: f64 = 24.0;

pub struct X11PointerDriver {
    conn: Option<RustConnection>,
    root: u32,
}

impl X11PointerDriver {
    pub fn new() -> Self {
        match RustConnection::connect(None) {
            Ok((conn, screen_num)) => {
                let root = conn.setup().roots[screen_num].root;
                Self {
                    conn: Some(conn),
                    root,
                }
            }
            Err(_) => Self {
                conn: None,
                root: 0,
            },
        }
    }
}

impl Default for X11PointerDriver {
    fn default() -> Self {
        Self::new()
    }
}

impl PointerDriver for X11PointerDriver {
    fn capabilities(&self) -> InputCaps {
        let ok = self.conn.is_some();
        InputCaps {
            foreground: ok,
            background: false,
            drag: ok,
            requires_permission: false,
            permission_granted: ok,
            note: if ok {
                "Linux X11 XTEST 前台输入就绪".to_string()
            } else {
                "未检测到可用 X11 显示连接，请使用观棋模式".to_string()
            },
        }
    }

    fn cursor(&self) -> Option<ScreenPx> {
        let conn = self.conn.as_ref()?;
        let reply = conn.query_pointer(self.root).ok()?.reply().ok()?;
        Some(ScreenPx {
            x: reply.root_x as f64,
            y: reply.root_y as f64,
        })
    }

    fn execute(
        &mut self,
        plan: &InputPlan,
        _expected_window_id: Option<u64>,
        abort_flag: &AtomicBool,
    ) -> Result<(), InputError> {
        if self.conn.is_none() {
            return Err(InputError::Unsupported(
                "当前会话不支持 X11 XTEST 输入".into(),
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
            let conn = self.conn.as_ref().expect("checked");
            match *action {
                InputAction::MoveTo {
                    pos,
                    step_delay_ms,
                    dragging: _,
                } => {
                    conn.xtest_fake_input(
                        x11rb::protocol::xproto::MOTION_NOTIFY_EVENT,
                        0,
                        0,
                        self.root,
                        pos.x.round() as i16,
                        pos.y.round() as i16,
                        0,
                    )
                    .map_err(|e| InputError::Platform(e.to_string()))?;
                    conn.flush()
                        .map_err(|e| InputError::Platform(e.to_string()))?;
                    expected_cursor = Some(pos);
                    thread::sleep(Duration::from_millis(step_delay_ms as u64));
                }
                InputAction::MouseDown(btn) => {
                    let detail = match btn {
                        MouseButton::Left => 1,
                        MouseButton::Right => 3,
                    };
                    conn.xtest_fake_input(
                        x11rb::protocol::xproto::BUTTON_PRESS_EVENT,
                        detail,
                        0,
                        self.root,
                        0,
                        0,
                        0,
                    )
                    .map_err(|e| InputError::Platform(e.to_string()))?;
                    conn.flush()
                        .map_err(|e| InputError::Platform(e.to_string()))?;
                }
                InputAction::MouseUp(btn) => {
                    let detail = match btn {
                        MouseButton::Left => 1,
                        MouseButton::Right => 3,
                    };
                    conn.xtest_fake_input(
                        x11rb::protocol::xproto::BUTTON_RELEASE_EVENT,
                        detail,
                        0,
                        self.root,
                        0,
                        0,
                        0,
                    )
                    .map_err(|e| InputError::Platform(e.to_string()))?;
                    conn.flush()
                        .map_err(|e| InputError::Platform(e.to_string()))?;
                }
                InputAction::WaitMs(ms) => {
                    thread::sleep(Duration::from_millis(ms as u64));
                }
            }
        }
        Ok(())
    }
}
