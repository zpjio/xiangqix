use std::time::{SystemTime, UNIX_EPOCH};

use x11rb::connection::Connection;
use x11rb::protocol::xproto::{AtomEnum, ConnectionExt as _, ImageFormat, MapState};
use x11rb::rust_connection::RustConnection;
use xq_link_vision::RgbaFrame;

use crate::{
    frame_looks_blank, screen_map_for_rect, CaptureError, CaptureHealth, CapturedFrame,
    FrameSource, MonitorInfo, ScreenRect, SourceInfo, SourceKind, WindowEnumerator, WindowInfo,
};

pub struct LinuxEnumerator;

impl WindowEnumerator for LinuxEnumerator {
    fn list_windows(&self) -> Result<Vec<WindowInfo>, CaptureError> {
        let Ok((conn, screen_num)) = RustConnection::connect(None) else {
            return Ok(Vec::new());
        };
        let root = conn.setup().roots[screen_num].root;
        let client_atom = intern(&conn, "_NET_CLIENT_LIST");
        let name_atom = intern(&conn, "_NET_WM_NAME");
        let utf8_atom = intern(&conn, "UTF8_STRING");
        let pid_atom = intern(&conn, "_NET_WM_PID");
        let own_pid = std::process::id();

        let Ok(cookie) = conn.get_property(false, root, client_atom, AtomEnum::WINDOW, 0, 1024)
        else {
            return Ok(Vec::new());
        };
        let Ok(reply) = cookie.reply() else {
            return Ok(Vec::new());
        };

        let mut out = Vec::new();
        for win_id in reply.value32().into_iter().flatten() {
            let Ok(cookie) = conn.get_geometry(win_id) else {
                continue;
            };
            let Ok(geom) = cookie.reply() else {
                continue;
            };
            if geom.width < 160 || geom.height < 160 {
                continue;
            }
            let pid = conn
                .get_property(false, win_id, pid_atom, AtomEnum::CARDINAL, 0, 1)
                .ok()
                .and_then(|c| c.reply().ok())
                .and_then(|r| r.value32().and_then(|mut it| it.next()))
                .unwrap_or(0);
            if pid == own_pid {
                continue;
            }
            let title = conn
                .get_property(false, win_id, name_atom, utf8_atom, 0, 256)
                .ok()
                .and_then(|c| c.reply().ok())
                .map(|r| String::from_utf8_lossy(&r.value).into_owned())
                .unwrap_or_default();
            if title.trim().is_empty() {
                continue;
            }
            let wm_class = read_wm_class(&conn, win_id).unwrap_or_else(|| "x11".to_string());
            let coords = conn
                .translate_coordinates(win_id, root, 0, 0)
                .ok()
                .and_then(|c| c.reply().ok());
            let (sx, sy) = coords
                .map(|c| (c.dst_x as f64, c.dst_y as f64))
                .unwrap_or((geom.x as f64, geom.y as f64));
            out.push(WindowInfo {
                id: win_id as u64,
                title,
                app_name: wm_class.clone(),
                exe_name: wm_class,
                pid,
                bounds: ScreenRect {
                    x: sx,
                    y: sy,
                    width: geom.width as f64,
                    height: geom.height as f64,
                },
            });
        }
        Ok(out)
    }

    fn list_monitors(&self) -> Result<Vec<MonitorInfo>, CaptureError> {
        let Ok((conn, screen_num)) = RustConnection::connect(None) else {
            return Ok(Vec::new());
        };
        let screen = &conn.setup().roots[screen_num];
        Ok(vec![MonitorInfo {
            id: screen.root as u64,
            name: format!(
                "X11 屏幕 ({}×{})",
                screen.width_in_pixels, screen.height_in_pixels
            ),
            bounds: ScreenRect {
                x: 0.0,
                y: 0.0,
                width: screen.width_in_pixels as f64,
                height: screen.height_in_pixels as f64,
            },
            dpi_scale: 1.0,
            is_primary: true,
        }])
    }
}

pub struct X11CaptureSource {
    conn: RustConnection,
    root: u32,
    drawable: u32,
    kind: SourceKind,
    last_info: SourceInfo,
}

impl X11CaptureSource {
    pub fn open_window(window_id: u64) -> Result<Self, CaptureError> {
        let (conn, screen_num) =
            RustConnection::connect(None).map_err(|e| CaptureError::Platform(e.to_string()))?;
        let root = conn.setup().roots[screen_num].root;
        let geom = conn
            .get_geometry(window_id as u32)
            .map_err(|e| CaptureError::SourceUnavailable(e.to_string()))?
            .reply()
            .map_err(|e| CaptureError::SourceUnavailable(e.to_string()))?;
        Ok(Self {
            conn,
            root,
            drawable: window_id as u32,
            kind: SourceKind::Window,
            last_info: SourceInfo {
                kind: SourceKind::Window,
                id: window_id,
                title: format!("X11 窗口 #{window_id}"),
                width: geom.width as u32,
                height: geom.height as u32,
                dpi_scale: 1.0,
                backend: "x11".to_string(),
            },
        })
    }

    pub fn open_monitor(monitor_id: u64) -> Result<Self, CaptureError> {
        let (conn, screen_num) =
            RustConnection::connect(None).map_err(|e| CaptureError::Platform(e.to_string()))?;
        let screen = &conn.setup().roots[screen_num];
        let screen_root = screen.root;
        let width = screen.width_in_pixels as u32;
        let height = screen.height_in_pixels as u32;
        let root = if monitor_id == 0 {
            screen_root
        } else {
            monitor_id as u32
        };
        Ok(Self {
            conn,
            root: screen_root,
            drawable: root,
            kind: SourceKind::Monitor,
            last_info: SourceInfo {
                kind: SourceKind::Monitor,
                id: root as u64,
                title: "X11 全屏".to_string(),
                width,
                height,
                dpi_scale: 1.0,
                backend: "x11".to_string(),
            },
        })
    }
}

impl FrameSource for X11CaptureSource {
    fn describe(&self) -> SourceInfo {
        self.last_info.clone()
    }

    fn grab(&mut self) -> Result<CapturedFrame, CaptureError> {
        let geom = self
            .conn
            .get_geometry(self.drawable)
            .map_err(|e| CaptureError::SourceUnavailable(e.to_string()))?
            .reply()
            .map_err(|e| CaptureError::SourceUnavailable(e.to_string()))?;
        if geom.width == 0 || geom.height == 0 {
            return Err(CaptureError::SourceUnavailable(
                "目标窗口或显示区域尺寸为 0".into(),
            ));
        }

        if self.kind == SourceKind::Window {
            if let Ok(attrs_cookie) = self.conn.get_window_attributes(self.drawable) {
                if let Ok(attrs) = attrs_cookie.reply() {
                    if attrs.map_state != MapState::VIEWABLE {
                        return Err(CaptureError::SourceUnavailable(
                            "目标 X11 窗口未映射或已最小化".into(),
                        ));
                    }
                }
            }
        }

        let (clip_x, clip_y, clip_w, clip_h, sx, sy, root_rx, root_ry) =
            if self.kind == SourceKind::Window {
                let root_geom = self
                    .conn
                    .get_geometry(self.root)
                    .map_err(|e| CaptureError::SourceUnavailable(e.to_string()))?
                    .reply()
                    .map_err(|e| CaptureError::SourceUnavailable(e.to_string()))?;
                let (wx, wy) = self
                    .conn
                    .translate_coordinates(self.drawable, self.root, 0, 0)
                    .ok()
                    .and_then(|c| c.reply().ok())
                    .map(|r| (r.dst_x as i32, r.dst_y as i32))
                    .unwrap_or((geom.x as i32, geom.y as i32));
                let ww = geom.width as i32;
                let wh = geom.height as i32;
                let rw = root_geom.width as i32;
                let rh = root_geom.height as i32;
                let rx0 = wx.max(0);
                let ry0 = wy.max(0);
                let rx1 = (wx + ww).min(rw);
                let ry1 = (wy + wh).min(rh);
                let cw = rx1 - rx0;
                let ch = ry1 - ry0;
                if cw <= 0 || ch <= 0 {
                    return Err(CaptureError::SourceUnavailable(
                        "目标窗口当前位于屏幕可视区域之外".into(),
                    ));
                }
                (
                    (rx0 - wx) as i16,
                    (ry0 - wy) as i16,
                    cw as u16,
                    ch as u16,
                    rx0 as f64,
                    ry0 as f64,
                    rx0 as i16,
                    ry0 as i16,
                )
            } else {
                (0i16, 0i16, geom.width, geom.height, 0.0, 0.0, 0i16, 0i16)
            };

        let mut frame: Option<RgbaFrame> = None;
        // Fast path for unoccluded foreground X11 window: grab from composited root drawable so
        // Electron/Chromium/GPU subwindows never produce missing child surfaces or blank frames.
        if self.kind == SourceKind::Window
            && is_x11_window_topmost(
                &self.conn,
                self.root,
                self.drawable,
                root_rx,
                root_ry,
                clip_w,
                clip_h,
            )
        {
            if let Ok(c) = self.conn.get_image(
                ImageFormat::Z_PIXMAP,
                self.root,
                root_rx,
                root_ry,
                clip_w,
                clip_h,
                !0,
            ) {
                if let Ok(root_img) = c.reply() {
                    if let Ok(rf) = x11_pixmap_to_rgba(clip_w, clip_h, root_img.data) {
                        if !frame_looks_blank(&rf) {
                            frame = Some(rf);
                        }
                    }
                }
            }
        }

        let mut frame = match frame {
            Some(rf) => rf,
            None => {
                let img_res = self
                    .conn
                    .get_image(
                        ImageFormat::Z_PIXMAP,
                        self.drawable,
                        clip_x,
                        clip_y,
                        clip_w,
                        clip_h,
                        !0,
                    )
                    .ok()
                    .and_then(|c| c.reply().ok());
                match img_res {
                    Some(img) => x11_pixmap_to_rgba(clip_w, clip_h, img.data)?,
                    None => {
                        if self.kind != SourceKind::Window {
                            return Err(CaptureError::Platform("X11 get_image 截屏失败".into()));
                        }
                        let root_img = self
                            .conn
                            .get_image(
                                ImageFormat::Z_PIXMAP,
                                self.root,
                                root_rx,
                                root_ry,
                                clip_w,
                                clip_h,
                                !0,
                            )
                            .map_err(|e| CaptureError::Platform(e.to_string()))?
                            .reply()
                            .map_err(|e| CaptureError::Platform(e.to_string()))?;
                        x11_pixmap_to_rgba(clip_w, clip_h, root_img.data)?
                    }
                }
            }
        };

        if self.kind == SourceKind::Window && frame_looks_blank(&frame) {
            if let Ok(c) = self.conn.get_image(
                ImageFormat::Z_PIXMAP,
                self.root,
                root_rx,
                root_ry,
                clip_w,
                clip_h,
                !0,
            ) {
                if let Ok(root_img) = c.reply() {
                    if let Ok(rf) = x11_pixmap_to_rgba(clip_w, clip_h, root_img.data) {
                        if !frame_looks_blank(&rf) {
                            frame = rf;
                        }
                    }
                }
            }
        }
        if frame_looks_blank(&frame) {
            return Err(CaptureError::Platform(
                "X11 截取到的窗口画面为空，请确认目标窗口未被最小化或遮挡".into(),
            ));
        }

        self.last_info.width = frame.width;
        self.last_info.height = frame.height;
        let screen_rect = ScreenRect {
            x: sx,
            y: sy,
            width: clip_w as f64,
            height: clip_h as f64,
        };
        let input_map = screen_map_for_rect(screen_rect, frame.width, frame.height);
        Ok(CapturedFrame {
            frame,
            ts_ms: now_ms(),
            screen_rect,
            dpi_scale: 1.0,
            input_map,
            health: CaptureHealth::Healthy,
        })
    }
}

fn x11_pixmap_to_rgba(w: u16, h: u16, mut data: Vec<u8>) -> Result<RgbaFrame, CaptureError> {
    for px in data.chunks_exact_mut(4) {
        px.swap(0, 2); // BGRX -> RGBA
        px[3] = 255;
    }
    RgbaFrame::new(w as u32, h as u32, data).map_err(|e| CaptureError::Platform(e.to_string()))
}

fn is_x11_window_topmost(
    conn: &RustConnection,
    root: u32,
    expected_wid: u32,
    rx: i16,
    ry: i16,
    rw: u16,
    rh: u16,
) -> bool {
    let Ok(tree_cookie) = conn.query_tree(root) else {
        return false;
    };
    let Ok(tree) = tree_cookie.reply() else {
        return false;
    };
    let expected_pid = read_x11_pid(conn, expected_wid);
    let mut rects: Vec<(u32, i32, i32, i32, i32)> = Vec::new();
    for &child in tree.children.iter().rev() {
        let Some(attrs) = conn
            .get_window_attributes(child)
            .ok()
            .and_then(|c| c.reply().ok())
        else {
            continue;
        };
        if attrs.map_state != MapState::VIEWABLE {
            continue;
        }
        let Some(geom) = conn.get_geometry(child).ok().and_then(|c| c.reply().ok()) else {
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
    if rects.is_empty() {
        return false;
    }
    let w = rw as i32;
    let h = rh as i32;
    let ix = (w / 10).clamp(4, 24);
    let iy = (h / 10).clamp(4, 24);
    let pts = [
        (rx as i32 + w / 2, ry as i32 + h / 2),
        (rx as i32 + ix, ry as i32 + iy),
        (rx as i32 + w - ix, ry as i32 + iy),
        (rx as i32 + ix, ry as i32 + h - iy),
        (rx as i32 + w - ix, ry as i32 + h - iy),
    ];
    for (px, py) in pts {
        if let Some(&(top_win, ..)) = rects
            .iter()
            .find(|&&(_, x, y, ww, hh)| px >= x && px < x + ww && py >= y && py < y + hh)
        {
            if !x11_window_belongs_to(conn, root, top_win, expected_wid, expected_pid) {
                return false;
            }
        }
    }
    true
}

fn x11_window_belongs_to(
    conn: &RustConnection,
    root: u32,
    cand: u32,
    expected_wid: u32,
    expected_pid: Option<u32>,
) -> bool {
    if cand == 0 {
        return false;
    }
    if cand == expected_wid {
        return true;
    }
    if let (Some(ep), Some(cp)) = (expected_pid, read_x11_pid(conn, cand)) {
        if ep != 0 && ep == cp {
            return true;
        }
    }
    let mut cur = expected_wid;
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

fn read_x11_pid(conn: &RustConnection, win: u32) -> Option<u32> {
    let pid_atom = intern(conn, "_NET_WM_PID");
    let reply = conn
        .get_property(false, win, pid_atom, AtomEnum::CARDINAL, 0, 1)
        .ok()?
        .reply()
        .ok()?;
    reply.value32().and_then(|mut it| it.next())
}

fn read_wm_class(conn: &RustConnection, win_id: u32) -> Option<String> {
    let reply = conn
        .get_property(false, win_id, AtomEnum::WM_CLASS, AtomEnum::STRING, 0, 128)
        .ok()?
        .reply()
        .ok()?;
    let parts: Vec<String> = reply
        .value
        .split(|&b| b == 0)
        .map(|s| String::from_utf8_lossy(s).trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    parts.last().or_else(|| parts.first()).cloned()
}

fn intern(conn: &RustConnection, name: &str) -> u32 {
    conn.intern_atom(false, name.as_bytes())
        .ok()
        .and_then(|c| c.reply().ok())
        .map(|r| r.atom)
        .unwrap_or(0)
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}
