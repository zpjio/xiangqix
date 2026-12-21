use x11rb::connection::Connection;
use x11rb::protocol::xproto::{
    AtomEnum, ClientMessageData, ClientMessageEvent, ConfigureWindowAux, ConnectionExt as _,
    EventMask, InputFocus, MapState, StackMode, WindowClass,
};
use x11rb::protocol::xtest::ConnectionExt as _;
use x11rb::rust_connection::RustConnection;

use crate::engine::{PlatformBackend, TopmostCheck};
use crate::{InputCaps, InputError, MouseButton, ScreenPx};

pub struct X11Backend {
    conn: Option<RustConnection>,
    root: u32,
    atom_net_active_window: Option<u32>,
    atom_net_wm_pid: Option<u32>,
}

impl X11Backend {
    pub fn new() -> Self {
        match RustConnection::connect(None) {
            Ok((conn, screen_num)) => {
                let root = conn.setup().roots[screen_num].root;
                let atom_net_active_window = intern(&conn, "_NET_ACTIVE_WINDOW").ok();
                let atom_net_wm_pid = intern(&conn, "_NET_WM_PID").ok();
                Self {
                    conn: Some(conn),
                    root,
                    atom_net_active_window,
                    atom_net_wm_pid,
                }
            }
            Err(_) => Self {
                conn: None,
                root: 0,
                atom_net_active_window: None,
                atom_net_wm_pid: None,
            },
        }
    }
}

impl Default for X11Backend {
    fn default() -> Self {
        Self::new()
    }
}

impl PlatformBackend for X11Backend {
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

    fn points_on_screen(&self, points: &[ScreenPx]) -> bool {
        let Some(conn) = self.conn.as_ref() else {
            return true;
        };
        let Ok(cookie) = conn.get_geometry(self.root) else {
            return true;
        };
        let Ok(geom) = cookie.reply() else {
            return true;
        };
        let w = geom.width as f64;
        let h = geom.height as f64;
        points.iter().all(|pt| {
            pt.x.is_finite()
                && pt.y.is_finite()
                && pt.x >= 0.0
                && pt.x < w
                && pt.y >= 0.0
                && pt.y < h
        })
    }

    fn cursor(&self) -> Option<ScreenPx> {
        let conn = self.conn.as_ref()?;
        let reply = conn.query_pointer(self.root).ok()?.reply().ok()?;
        Some(ScreenPx {
            x: reply.root_x as f64,
            y: reply.root_y as f64,
        })
    }

    fn check_topmost(&self, window_id: u64, points: &[ScreenPx]) -> TopmostCheck {
        let Some(conn) = self.conn.as_ref() else {
            return TopmostCheck::Covered;
        };
        check_x11_topmost(
            conn,
            self.root,
            window_id as u32,
            points,
            self.atom_net_active_window,
            self.atom_net_wm_pid,
        )
    }

    fn activate_window(&mut self, window_id: u64) -> Result<(), InputError> {
        let Some(conn) = self.conn.as_ref() else {
            return Err(InputError::Unsupported(
                "当前会话不支持 X11 XTEST 输入".into(),
            ));
        };
        let wid = window_id as u32;
        if let Some(atom) = self.atom_net_active_window {
            // source_indication = 2 (pager) avoids Mutter/KWin focus-stealing rejection.
            let ev =
                ClientMessageEvent::new(32, wid, atom, ClientMessageData::from([2u32, 0, 0, 0, 0]));
            let _ = conn.send_event(
                false,
                self.root,
                EventMask::SUBSTRUCTURE_REDIRECT | EventMask::SUBSTRUCTURE_NOTIFY,
                ev,
            );
        }
        let _ = conn.configure_window(wid, &ConfigureWindowAux::new().stack_mode(StackMode::ABOVE));
        let _ = conn.set_input_focus(InputFocus::POINTER_ROOT, wid, x11rb::CURRENT_TIME);
        conn.flush()
            .map_err(|e| InputError::Platform(e.to_string()))?;
        Ok(())
    }

    fn move_pointer(&mut self, pos: ScreenPx, _dragging: bool) -> Result<(), InputError> {
        let Some(conn) = self.conn.as_ref() else {
            return Err(InputError::Unsupported(
                "当前会话不支持 X11 XTEST 输入".into(),
            ));
        };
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
            .map_err(|e| InputError::Platform(e.to_string()))
    }

    fn button(&mut self, pos: ScreenPx, btn: MouseButton, down: bool) -> Result<(), InputError> {
        let Some(conn) = self.conn.as_ref() else {
            return Err(InputError::Unsupported(
                "当前会话不支持 X11 XTEST 输入".into(),
            ));
        };
        let _ = conn.xtest_fake_input(
            x11rb::protocol::xproto::MOTION_NOTIFY_EVENT,
            0,
            0,
            self.root,
            pos.x.round() as i16,
            pos.y.round() as i16,
            0,
        );
        let detail = match btn {
            MouseButton::Left => 1,
            MouseButton::Right => 3,
        };
        let ev_type = if down {
            x11rb::protocol::xproto::BUTTON_PRESS_EVENT
        } else {
            x11rb::protocol::xproto::BUTTON_RELEASE_EVENT
        };
        conn.xtest_fake_input(ev_type, detail, 0, self.root, 0, 0, 0)
            .map_err(|e| InputError::Platform(e.to_string()))?;
        conn.flush()
            .map_err(|e| InputError::Platform(e.to_string()))
    }
}

fn check_x11_topmost(
    conn: &RustConnection,
    root: u32,
    expected_wid: u32,
    points: &[ScreenPx],
    atom_net_active_window: Option<u32>,
    atom_net_wm_pid: Option<u32>,
) -> TopmostCheck {
    // Verify target is mapped & viewable
    if let Ok(c) = conn.get_window_attributes(expected_wid) {
        if let Ok(attrs) = c.reply() {
            if attrs.map_state != MapState::VIEWABLE {
                return TopmostCheck::Covered;
            }
        }
    }

    let target_pid = read_pid(conn, expected_wid, atom_net_wm_pid);
    // Check Z-order at test points via root's children list (bottom-to-top in X11),
    // pipelining X11 requests so N windows cost ~2 round-trips instead of 2*N.
    if let Ok(tree_cookie) = conn.query_tree(root) {
        if let Ok(tree) = tree_cookie.reply() {
            let children_top_down: Vec<u32> = tree.children.iter().rev().copied().collect();
            let attr_cookies: Vec<_> = children_top_down
                .iter()
                .map(|&child| (child, conn.get_window_attributes(child).ok()))
                .collect();

            let mut viewable_children: Vec<u32> = Vec::with_capacity(children_top_down.len());
            for (child, cookie) in attr_cookies {
                let Some(attrs) = cookie.and_then(|c| c.reply().ok()) else {
                    continue;
                };
                if attrs.map_state != MapState::VIEWABLE || attrs.class == WindowClass::INPUT_ONLY {
                    continue;
                }
                viewable_children.push(child);
            }

            let geom_cookies: Vec<_> = viewable_children
                .iter()
                .map(|&child| (child, conn.get_geometry(child).ok()))
                .collect();

            let mut rects: Vec<(u32, i32, i32, i32, i32)> = Vec::with_capacity(geom_cookies.len());
            for (child, cookie) in geom_cookies {
                let Some(geom) = cookie.and_then(|c| c.reply().ok()) else {
                    continue;
                };
                if geom.width < 10 || geom.height < 10 {
                    continue;
                }
                rects.push((
                    child,
                    geom.x as i32,
                    geom.y as i32,
                    geom.width as i32,
                    geom.height as i32,
                ));
            }

            if !rects.is_empty() {
                for pt in points {
                    let px = pt.x.round() as i32;
                    let py = pt.y.round() as i32;
                    let Some(&(top_win, ..)) = rects
                        .iter()
                        .find(|&&(_, x, y, w, h)| px >= x && px < x + w && py >= y && py < y + h)
                    else {
                        return TopmostCheck::Covered;
                    };
                    if !window_belongs_to(
                        conn,
                        root,
                        top_win,
                        expected_wid,
                        target_pid,
                        atom_net_wm_pid,
                    ) {
                        return TopmostCheck::Covered;
                    }
                }
            }
        }
    }

    // Check active / focus ownership
    if let Some(atom) = atom_net_active_window {
        if let Some(prop) = conn
            .get_property(false, root, atom, AtomEnum::WINDOW, 0, 1)
            .ok()
            .and_then(|c| c.reply().ok())
        {
            if let Some(active) = prop.value32().and_then(|mut it| it.next()) {
                if active != 0
                    && window_belongs_to(
                        conn,
                        root,
                        active,
                        expected_wid,
                        target_pid,
                        atom_net_wm_pid,
                    )
                {
                    return TopmostCheck::TopmostAndFocused;
                }
            }
        }
    }

    if let Some(focus) = conn.get_input_focus().ok().and_then(|c| c.reply().ok()) {
        if window_belongs_to(
            conn,
            root,
            focus.focus,
            expected_wid,
            target_pid,
            atom_net_wm_pid,
        ) {
            return TopmostCheck::TopmostAndFocused;
        }
    }

    TopmostCheck::TopmostUnfocused
}

fn window_belongs_to(
    conn: &RustConnection,
    root: u32,
    cand: u32,
    expected_wid: u32,
    expected_pid: Option<u32>,
    atom_net_wm_pid: Option<u32>,
) -> bool {
    if cand == 0 {
        return false;
    }
    if cand == expected_wid {
        return true;
    }
    if let (Some(ep), Some(cp)) = (expected_pid, read_pid(conn, cand, atom_net_wm_pid)) {
        if ep != 0 && ep == cp {
            return true;
        }
    }
    // Check if cand is a descendant of expected_wid or expected_wid is wrapped inside WM frame `cand`
    let mut cur = cand;
    for _ in 0..12 {
        if cur == 0 || cur == root {
            break;
        }
        let Some(tree) = conn.query_tree(cur).ok().and_then(|c| c.reply().ok()) else {
            break;
        };
        if tree.parent == expected_wid {
            return true;
        }
        if tree.children.contains(&expected_wid) {
            return true;
        }
        cur = tree.parent;
    }
    // Also check ancestors of expected_wid (reparented WM frame contains expected_wid)
    cur = expected_wid;
    for _ in 0..8 {
        if cur == 0 || cur == root {
            break;
        }
        let Some(tree) = conn.query_tree(cur).ok().and_then(|c| c.reply().ok()) else {
            break;
        };
        if tree.parent == cand {
            return true;
        }
        cur = tree.parent;
    }
    false
}

fn read_pid(conn: &RustConnection, win: u32, atom_net_wm_pid: Option<u32>) -> Option<u32> {
    let pid_atom = atom_net_wm_pid?;
    let reply = conn
        .get_property(false, win, pid_atom, AtomEnum::CARDINAL, 0, 1)
        .ok()?
        .reply()
        .ok()?;
    reply.value32().and_then(|mut it| it.next())
}

fn intern(conn: &RustConnection, name: &str) -> Result<u32, InputError> {
    conn.intern_atom(false, name.as_bytes())
        .map_err(|e| InputError::Platform(e.to_string()))?
        .reply()
        .map(|r| r.atom)
        .map_err(|e| InputError::Platform(e.to_string()))
}
