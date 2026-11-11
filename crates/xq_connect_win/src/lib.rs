//! Connect / 连线 sidecar (P3) — clean-room.
//!
//! Target behavior (Shark V2.5.3): pick window → calibrate → capture →
//! template match → board/move events over IPC.
//! Real Win32 PrintWindow/BitBlt is feature-gated; tests use MockCapture.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct ConnectSchemeMeta {
    pub name: String,
    pub platform: String,
    pub templates_dir: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum ConnectEvent {
    BoardFen { fen: String },
    MoveUci { uci: String },
    Status { message: String },
    Error { message: String },
}

/// 8-bit grayscale frame.
#[derive(Clone, Debug)]
pub struct GrayImage {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u8>,
}

impl GrayImage {
    pub fn new(width: u32, height: u32, fill: u8) -> Self {
        Self {
            width,
            height,
            pixels: vec![fill; (width * height) as usize],
        }
    }

    pub fn get(&self, x: u32, y: u32) -> Option<u8> {
        if x >= self.width || y >= self.height {
            return None;
        }
        Some(self.pixels[(y * self.width + x) as usize])
    }

    pub fn set(&mut self, x: u32, y: u32, v: u8) {
        if x < self.width && y < self.height {
            self.pixels[(y * self.width + x) as usize] = v;
        }
    }

    /// Stamp a rectangular template (solid) for tests.
    pub fn stamp_rect(&mut self, x0: u32, y0: u32, w: u32, h: u32, v: u8) {
        for y in y0..y0.saturating_add(h).min(self.height) {
            for x in x0..x0.saturating_add(w).min(self.width) {
                self.set(x, y, v);
            }
        }
    }
}

pub trait ScreenCapture: Send {
    fn capture(&mut self) -> Result<GrayImage, String>;
}

#[derive(Clone, Debug)]
pub struct MockCapture {
    pub frame: GrayImage,
}

impl ScreenCapture for MockCapture {
    fn capture(&mut self) -> Result<GrayImage, String> {
        Ok(self.frame.clone())
    }
}

#[derive(Clone, Debug)]
pub struct Template {
    pub id: String,
    pub image: GrayImage,
}

/// Sum of absolute differences; lower is better. Returns None if out of bounds.
pub fn match_sad(hay: &GrayImage, needle: &GrayImage, at_x: u32, at_y: u32) -> Option<u64> {
    if at_x + needle.width > hay.width || at_y + needle.height > hay.height {
        return None;
    }
    let mut sum = 0u64;
    for y in 0..needle.height {
        for x in 0..needle.width {
            let a = hay.get(at_x + x, at_y + y)? as i16;
            let b = needle.get(x, y)? as i16;
            sum += a.abs_diff(b) as u64;
        }
    }
    Some(sum)
}

pub fn find_template(
    hay: &GrayImage,
    needle: &GrayImage,
    max_sad: u64,
) -> Option<(u32, u32, u64)> {
    let mut best: Option<(u32, u32, u64)> = None;
    if needle.width > hay.width || needle.height > hay.height {
        return None;
    }
    for y in 0..=(hay.height - needle.height) {
        for x in 0..=(hay.width - needle.width) {
            if let Some(sad) = match_sad(hay, needle, x, y) {
                if sad <= max_sad {
                    if best.map(|(_, _, s)| sad < s).unwrap_or(true) {
                        best = Some((x, y, sad));
                    }
                }
            }
        }
    }
    best
}

#[derive(Clone, Debug)]
pub struct BoardGeometry {
    /// Top-left of a0-equivalent cell in capture coords.
    pub origin_x: u32,
    pub origin_y: u32,
    pub cell_w: u32,
    pub cell_h: u32,
}

impl BoardGeometry {
    pub fn cell_center(&self, file: u8, rank: u8) -> (u32, u32) {
        let x = self.origin_x + file as u32 * self.cell_w + self.cell_w / 2;
        // rank 9 at top of image in typical screenshots
        let y = self.origin_y + (9 - rank as u32) * self.cell_h + self.cell_h / 2;
        (x, y)
    }
}

#[derive(Clone, Debug)]
pub struct ConnectSession<C: ScreenCapture> {
    pub active: bool,
    pub scheme: Option<ConnectSchemeMeta>,
    pub geometry: Option<BoardGeometry>,
    pub templates: Vec<Template>,
    pub last_fen: Option<String>,
    capture: C,
}

impl<C: ScreenCapture> ConnectSession<C> {
    pub fn new(capture: C) -> Self {
        Self {
            active: false,
            scheme: None,
            geometry: None,
            templates: Vec::new(),
            last_fen: None,
            capture,
        }
    }

    pub fn select_scheme(&mut self, scheme: ConnectSchemeMeta) {
        self.scheme = Some(scheme);
    }

    pub fn calibrate(&mut self, geometry: BoardGeometry) {
        self.geometry = Some(geometry);
    }

    pub fn start(&mut self) -> Result<(), String> {
        if self.scheme.is_none() {
            return Err("请先选择连线方案".into());
        }
        if self.geometry.is_none() {
            return Err("请先完成棋盘标定".into());
        }
        self.active = true;
        Ok(())
    }

    pub fn stop(&mut self) {
        self.active = false;
    }

    pub fn poll(&mut self) -> Vec<ConnectEvent> {
        if !self.active {
            return Vec::new();
        }
        let frame = match self.capture.capture() {
            Ok(f) => f,
            Err(e) => {
                return vec![ConnectEvent::Error {
                    message: e,
                }];
            }
        };
        let Some(geo) = self.geometry.clone() else {
            return vec![ConnectEvent::Error {
                message: "missing geometry".into(),
            }];
        };

        // Detect which templates appear near cell centers (demo: any match → note status).
        let mut hits = 0u32;
        for tmpl in &self.templates {
            if find_template(&frame, &tmpl.image, 50).is_some() {
                hits += 1;
            }
        }

        let mut ev = vec![ConnectEvent::Status {
            message: format!(
                "capture {}x{} · template_hits={hits} · origin=({},{})",
                frame.width, frame.height, geo.origin_x, geo.origin_y
            ),
        }];

        // If we have a prior fen and hits changed, emit a placeholder move event.
        if hits > 0 {
            let fen = self
                .last_fen
                .clone()
                .unwrap_or_else(|| {
                    "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1"
                        .into()
                });
            ev.push(ConnectEvent::BoardFen { fen });
        }
        ev
    }
}

/// Backward-compatible thin wrapper used by earlier callers.
#[derive(Clone, Debug, Default)]
pub struct ConnectSidecar {
    pub active: bool,
    pub scheme: Option<ConnectSchemeMeta>,
}

impl ConnectSidecar {
    pub fn select_scheme(&mut self, scheme: ConnectSchemeMeta) {
        self.scheme = Some(scheme);
    }

    pub fn start(&mut self) -> Result<(), String> {
        if self.scheme.is_none() {
            return Err("请先选择连线方案".into());
        }
        self.active = true;
        Ok(())
    }

    pub fn stop(&mut self) {
        self.active = false;
    }

    pub fn poll(&self) -> Vec<ConnectEvent> {
        if !self.active {
            return Vec::new();
        }
        vec![ConnectEvent::Status {
            message: "use ConnectSession for capture/match".into(),
        }]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sad_finds_stamped_block() {
        let mut hay = GrayImage::new(40, 40, 0);
        hay.stamp_rect(10, 12, 4, 4, 255);
        let needle = GrayImage::new(4, 4, 255);
        let hit = find_template(&hay, &needle, 0).expect("hit");
        assert_eq!(hit.0, 10);
        assert_eq!(hit.1, 12);
    }

    #[test]
    fn session_requires_scheme_and_calib() {
        let mut s = ConnectSession::new(MockCapture {
            frame: GrayImage::new(10, 10, 0),
        });
        assert!(s.start().is_err());
        s.select_scheme(ConnectSchemeMeta {
            name: "demo".into(),
            platform: "mock".into(),
            templates_dir: "./t".into(),
        });
        assert!(s.start().is_err());
        s.calibrate(BoardGeometry {
            origin_x: 0,
            origin_y: 0,
            cell_w: 1,
            cell_h: 1,
        });
        assert!(s.start().is_ok());
    }

    #[test]
    fn session_poll_emits_board_when_template_hits() {
        let mut frame = GrayImage::new(32, 32, 0);
        frame.stamp_rect(2, 2, 3, 3, 200);
        let mut s = ConnectSession::new(MockCapture { frame });
        s.select_scheme(ConnectSchemeMeta {
            name: "demo".into(),
            platform: "mock".into(),
            templates_dir: "./t".into(),
        });
        s.calibrate(BoardGeometry {
            origin_x: 0,
            origin_y: 0,
            cell_w: 3,
            cell_h: 3,
        });
        s.templates.push(Template {
            id: "piece".into(),
            image: GrayImage::new(3, 3, 200),
        });
        s.start().unwrap();
        let ev = s.poll();
        assert!(ev.iter().any(|e| matches!(e, ConnectEvent::BoardFen { .. })));
    }
}
