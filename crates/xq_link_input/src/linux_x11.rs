use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;

use x11rb::connection::Connection;
use x11rb::protocol::xproto::{AtomEnum, ConnectionExt as _};
use x11rb::protocol::xtest::ConnectionExt as _;
use x11rb::rust_connection::RustConnection;

use crate::{InputAction, InputCaps, InputError, InputPlan, MouseButton, PointerDriver, ScreenPx};

const POINTER_RECLAIM_TOLERANCE_PX: f64 = 4.0;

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
        expected_window_id: Option<u64>,
        abort_flag: &AtomicBool,
    ) -> Result<(), InputError> {
        let Some(conn) = self.conn.as_ref() else {
            return Err(InputError::Unsupported(
                "当前会话不支持 X11 XTEST 输入".into(),
            ));
        };
        check_x11_foreground(conn, self.root, expected_window_id)?;
        let mut expected_cursor: Option<ScreenPx> = None;
        let mut pressed: Option<MouseButton> = None;

        let res = (|| -> Result<(), InputError> {
            for action in &plan.actions {
                if abort_flag.load(Ordering::Relaxed) {
                    return Err(InputError::Aborted);
                }
                check_x11_foreground(conn, self.root, expected_window_id)?;
                match *action {
                    InputAction::MoveTo {
                        pos,
                        step_delay_ms,
                        dragging,
                    } => {
                        // Drag plans MouseDown then MoveTo(dragging=true). If the press
                        // was lost, re-assert left button so the motion stays a drag.
                        if dragging && pressed.is_none() {
                            conn.xtest_fake_input(
                                x11rb::protocol::xproto::BUTTON_PRESS_EVENT,
                                1,
                                0,
                                self.root,
                                0,
                                0,
                                0,
                            )
                            .map_err(|e| InputError::Platform(e.to_string()))?;
                            conn.flush()
                                .map_err(|e| InputError::Platform(e.to_string()))?;
                            pressed = Some(MouseButton::Left);
                        }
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
                        if let Some(target) = expected_cursor {
                            if self.cursor().is_some_and(|c| {
                                ((c.x - target.x).powi(2) + (c.y - target.y).powi(2)).sqrt()
                                    > POINTER_RECLAIM_TOLERANCE_PX
                            }) {
                                conn.xtest_fake_input(
                                    x11rb::protocol::xproto::MOTION_NOTIFY_EVENT,
                                    0,
                                    0,
                                    self.root,
                                    target.x.round() as i16,
                                    target.y.round() as i16,
                                    0,
                                )
                                .map_err(|e| InputError::Platform(e.to_string()))?;
                                conn.flush()
                                    .map_err(|e| InputError::Platform(e.to_string()))?;
                                thread::sleep(Duration::from_millis(10));
                                if abort_flag.load(Ordering::Relaxed) {
                                    return Err(InputError::Aborted);
                                }
                                check_x11_foreground(conn, self.root, expected_window_id)?;
                            }
                        }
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
                        pressed = Some(btn);
                    }
                    InputAction::MouseUp(btn) => {
                        if let Some(target) = expected_cursor {
                            if self.cursor().is_some_and(|c| {
                                ((c.x - target.x).powi(2) + (c.y - target.y).powi(2)).sqrt()
                                    > POINTER_RECLAIM_TOLERANCE_PX
                            }) {
                                conn.xtest_fake_input(
                                    x11rb::protocol::xproto::MOTION_NOTIFY_EVENT,
                                    0,
                                    0,
                                    self.root,
                                    target.x.round() as i16,
                                    target.y.round() as i16,
                                    0,
                                )
                                .map_err(|e| InputError::Platform(e.to_string()))?;
                                conn.flush()
                                    .map_err(|e| InputError::Platform(e.to_string()))?;
                                thread::sleep(Duration::from_millis(10));
                                if abort_flag.load(Ordering::Relaxed) {
                                    return Err(InputError::Aborted);
                                }
                                check_x11_foreground(conn, self.root, expected_window_id)?;
                            }
                        }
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
                let detail = match btn {
                    MouseButton::Left => 1,
                    MouseButton::Right => 3,
                };
                let _ = conn.xtest_fake_input(
                    x11rb::protocol::xproto::BUTTON_RELEASE_EVENT,
                    detail,
                    0,
                    self.root,
                    0,
                    0,
                    0,
                );
                let _ = conn.flush();
            }
        }
        res
    }
}

fn check_x11_foreground(
    conn: &RustConnection,
    root: u32,
    expected_window_id: Option<u64>,
) -> Result<(), InputError> {
    let Some(expected_wid) = expected_window_id else {
        return Ok(());
    };
    if let Ok(cookie) = conn.intern_atom(false, b"_NET_ACTIVE_WINDOW") {
        if let Ok(atom_reply) = cookie.reply() {
            if atom_reply.atom != 0 {
                if let Ok(prop_cookie) =
                    conn.get_property(false, root, atom_reply.atom, AtomEnum::WINDOW, 0, 1)
                {
                    if let Ok(prop) = prop_cookie.reply() {
                        if let Some(active) = prop.value32().and_then(|mut it| it.next()) {
                            if active != 0 {
                                if active as u64 == expected_wid {
                                    return Ok(());
                                }
                                return Err(InputError::TargetNotForeground);
                            }
                        }
                    }
                }
            }
        }
    }
    let focus = conn
        .get_input_focus()
        .map_err(|_| InputError::TargetNotForeground)?
        .reply()
        .map_err(|_| InputError::TargetNotForeground)?
        .focus;
    if focus as u64 == expected_wid {
        return Ok(());
    }
    let mut cur = focus;
    for _ in 0..16 {
        if cur == 0 || cur == root {
            break;
        }
        let Ok(tree_cookie) = conn.query_tree(cur) else {
            break;
        };
        let Ok(tree) = tree_cookie.reply() else {
            break;
        };
        if tree.parent as u64 == expected_wid {
            return Ok(());
        }
        cur = tree.parent;
    }
    Err(InputError::TargetNotForeground)
}
