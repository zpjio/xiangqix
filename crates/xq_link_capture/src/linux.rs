use std::time::{SystemTime, UNIX_EPOCH};

use x11rb::connection::Connection;
use x11rb::protocol::xproto::{AtomEnum, ConnectionExt as _, ImageFormat};
use x11rb::rust_connection::RustConnection;
use xq_link_vision::RgbaFrame;

use crate::{
    CaptureError, CapturedFrame, FrameSource, MonitorInfo, ScreenRect, SourceInfo, SourceKind,
    WindowEnumerator, WindowInfo,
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
                app_name: "x11".to_string(),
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

        let (clip_x, clip_y, clip_w, clip_h, sx, sy) = if self.kind == SourceKind::Window {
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
            )
        } else {
            (0i16, 0i16, geom.width, geom.height, 0.0, 0.0)
        };

        let img = self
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
            .map_err(|e| CaptureError::Platform(e.to_string()))?
            .reply()
            .map_err(|e| CaptureError::Platform(e.to_string()))?;

        let mut data = img.data;
        for px in data.chunks_exact_mut(4) {
            px.swap(0, 2); // BGRX -> RGBA
            px[3] = 255;
        }
        let frame = RgbaFrame::new(clip_w as u32, clip_h as u32, data)
            .map_err(|e| CaptureError::Platform(e.to_string()))?;
        self.last_info.width = frame.width;
        self.last_info.height = frame.height;
        Ok(CapturedFrame {
            frame,
            ts_ms: now_ms(),
            screen_rect: ScreenRect {
                x: sx,
                y: sy,
                width: clip_w as f64,
                height: clip_h as f64,
            },
            dpi_scale: 1.0,
        })
    }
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
