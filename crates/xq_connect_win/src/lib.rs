//! Connect / 连线 sidecar (P3/P4) — clean-room.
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

    /// Mean intensity in a small window around (cx, cy).
    pub fn sample_mean(&self, cx: u32, cy: u32, radius: u32) -> u8 {
        let mut sum = 0u32;
        let mut n = 0u32;
        let x0 = cx.saturating_sub(radius);
        let y0 = cy.saturating_sub(radius);
        let x1 = (cx + radius).min(self.width.saturating_sub(1));
        let y1 = (cy + radius).min(self.height.saturating_sub(1));
        for y in y0..=y1 {
            for x in x0..=x1 {
                if let Some(v) = self.get(x, y) {
                    sum += v as u32;
                    n += 1;
                }
            }
        }
        sum.checked_div(n).unwrap_or(0) as u8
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

#[cfg(all(feature = "win32-capture", target_os = "windows"))]
mod win32;

#[cfg(all(feature = "win32-capture", target_os = "windows"))]
pub use win32::Win32Capture;

/// Non-Windows / feature-off placeholder so callers can feature-gate uniformly.
#[cfg(not(all(feature = "win32-capture", target_os = "windows")))]
#[derive(Clone, Debug, Default)]
pub struct Win32Capture;

#[cfg(not(all(feature = "win32-capture", target_os = "windows")))]
impl Win32Capture {
    pub fn try_foreground() -> Result<Self, String> {
        Err("win32-capture only available on Windows with feature enabled; use MockCapture".into())
    }
}

#[derive(Clone, Debug)]
pub struct Template {
    pub id: String,
    /// Single FEN piece letter (K/A/B/N/R/C/P / lower for black) or "." empty.
    pub piece: char,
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

pub fn find_template(hay: &GrayImage, needle: &GrayImage, max_sad: u64) -> Option<(u32, u32, u64)> {
    let mut best: Option<(u32, u32, u64)> = None;
    if needle.width > hay.width || needle.height > hay.height {
        return None;
    }
    for y in 0..=(hay.height - needle.height) {
        for x in 0..=(hay.width - needle.width) {
            if let Some(sad) = match_sad(hay, needle, x, y) {
                if sad <= max_sad && best.map(|(_, _, s)| sad < s).unwrap_or(true) {
                    best = Some((x, y, sad));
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

/// Classify 90 cell centers against templates; empty if no match under max_sad.
pub fn classify_board(
    frame: &GrayImage,
    geo: &BoardGeometry,
    templates: &[Template],
    max_sad: u64,
) -> [[char; 9]; 10] {
    let mut grid = [['.'; 9]; 10];
    for rank in 0..10u8 {
        for file in 0..9u8 {
            let (cx, cy) = geo.cell_center(file, rank);
            let mut best: Option<(u64, char)> = None;
            for tmpl in templates {
                let tw = tmpl.image.width;
                let th = tmpl.image.height;
                let at_x = cx.saturating_sub(tw / 2);
                let at_y = cy.saturating_sub(th / 2);
                if let Some(sad) = match_sad(frame, &tmpl.image, at_x, at_y) {
                    if sad <= max_sad && best.map(|(s, _)| sad < s).unwrap_or(true) {
                        best = Some((sad, tmpl.piece));
                    }
                }
            }
            if let Some((_, piece)) = best {
                grid[rank as usize][file as usize] = piece;
            }
        }
    }
    grid
}

/// Build Xiangqi FEN board+side from a 10×9 piece grid (rank 9…0 top→bottom in FEN).
pub fn grid_to_fen(grid: &[[char; 9]; 10], side_to_move: char) -> String {
    let mut ranks = Vec::with_capacity(10);
    for rank in (0..10).rev() {
        let mut empty = 0u8;
        let mut row = String::new();
        for &c in &grid[rank] {
            if c == '.' {
                empty += 1;
            } else {
                if empty > 0 {
                    row.push(char::from(b'0' + empty));
                    empty = 0;
                }
                row.push(c);
            }
        }
        if empty > 0 {
            row.push(char::from(b'0' + empty));
        }
        ranks.push(row);
    }
    format!("{} {} - - 0 1", ranks.join("/"), side_to_move)
}

/// Diff two piece grids → single UCI move if exactly one piece relocated.
pub fn diff_grids_to_uci(before: &[[char; 9]; 10], after: &[[char; 9]; 10]) -> Option<String> {
    let mut from: Option<(u8, u8)> = None;
    let mut to: Option<(u8, u8)> = None;
    for rank in 0..10u8 {
        for file in 0..9u8 {
            let a = before[rank as usize][file as usize];
            let b = after[rank as usize][file as usize];
            if a == b {
                continue;
            }
            if a != '.' && b == '.' {
                if from.is_some() {
                    return None;
                }
                from = Some((file, rank));
            } else if b != '.' {
                if to.is_some() {
                    return None;
                }
                to = Some((file, rank));
            } else {
                return None;
            }
        }
    }
    let (ff, fr) = from?;
    let (tf, tr) = to?;
    Some(format!(
        "{}{}{}{}",
        (b'a' + ff) as char,
        fr,
        (b'a' + tf) as char,
        tr
    ))
}

#[derive(Clone, Debug)]
pub struct ConnectSession<C: ScreenCapture> {
    pub active: bool,
    pub scheme: Option<ConnectSchemeMeta>,
    pub geometry: Option<BoardGeometry>,
    pub templates: Vec<Template>,
    pub last_fen: Option<String>,
    pub last_grid: Option<[[char; 9]; 10]>,
    pub side_to_move: char,
    pub max_sad: u64,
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
            last_grid: None,
            side_to_move: 'w',
            max_sad: 80,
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
                return vec![ConnectEvent::Error { message: e }];
            }
        };
        let Some(geo) = self.geometry.clone() else {
            return vec![ConnectEvent::Error {
                message: "missing geometry".into(),
            }];
        };

        let mut ev = vec![ConnectEvent::Status {
            message: format!(
                "capture {}x{} · templates={} · origin=({},{})",
                frame.width,
                frame.height,
                self.templates.len(),
                geo.origin_x,
                geo.origin_y
            ),
        }];

        if self.templates.is_empty() {
            return ev;
        }

        let grid = classify_board(&frame, &geo, &self.templates, self.max_sad);
        let fen = grid_to_fen(&grid, self.side_to_move);

        if let Some(prev) = &self.last_grid {
            if let Some(uci) = diff_grids_to_uci(prev, &grid) {
                ev.push(ConnectEvent::MoveUci { uci });
                self.side_to_move = if self.side_to_move == 'w' { 'b' } else { 'w' };
            }
        }

        if self.last_fen.as_deref() != Some(fen.as_str()) {
            self.last_fen = Some(fen.clone());
            ev.push(ConnectEvent::BoardFen { fen });
        }
        self.last_grid = Some(grid);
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
    fn grid_to_fen_start_empty_side() {
        let mut grid = [['.'; 9]; 10];
        grid[0][0] = 'R';
        grid[9][4] = 'k';
        let fen = grid_to_fen(&grid, 'w');
        assert!(fen.starts_with("4k4/9/9/9/9/9/9/9/9/R8 w"));
    }

    #[test]
    fn diff_detects_single_move() {
        let mut a = [['.'; 9]; 10];
        let mut b = [['.'; 9]; 10];
        a[0][0] = 'R';
        b[0][1] = 'R';
        assert_eq!(diff_grids_to_uci(&a, &b).as_deref(), Some("a0b0"));
    }

    #[test]
    fn classify_and_session_fen() {
        // 9x10 cells of 4px → 36x40 image
        let mut frame = GrayImage::new(36, 40, 0);
        // Place a red rook template stamp at a0 center
        let geo = BoardGeometry {
            origin_x: 0,
            origin_y: 0,
            cell_w: 4,
            cell_h: 4,
        };
        let (cx, cy) = geo.cell_center(0, 0);
        frame.stamp_rect(cx - 1, cy - 1, 3, 3, 200);
        let tmpl = Template {
            id: "R".into(),
            piece: 'R',
            image: GrayImage::new(3, 3, 200),
        };
        let grid = classify_board(&frame, &geo, std::slice::from_ref(&tmpl), 10);
        assert_eq!(grid[0][0], 'R');
        let fen = grid_to_fen(&grid, 'w');
        assert!(fen.contains('R'));

        let mut s = ConnectSession::new(MockCapture { frame });
        s.select_scheme(ConnectSchemeMeta {
            name: "demo".into(),
            platform: "mock".into(),
            templates_dir: "./t".into(),
        });
        s.calibrate(geo);
        s.templates.push(tmpl);
        s.start().unwrap();
        let ev = s.poll();
        assert!(ev
            .iter()
            .any(|e| matches!(e, ConnectEvent::BoardFen { .. })));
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

    fn render_grid(grid: &[[char; 9]; 10], geo: &BoardGeometry, level: u8) -> GrayImage {
        let w = geo.origin_x + 9 * geo.cell_w;
        let h = geo.origin_y + 10 * geo.cell_h;
        let mut frame = GrayImage::new(w, h, 8);
        for rank in 0..10u8 {
            for file in 0..9u8 {
                if grid[rank as usize][file as usize] == '.' {
                    continue;
                }
                let (cx, cy) = geo.cell_center(file, rank);
                frame.stamp_rect(cx.saturating_sub(1), cy.saturating_sub(1), 3, 3, level);
            }
        }
        frame
    }

    /// P4/P5 gate: 20 consecutive single-piece moves, classify + UCI diff ≥ 90%.
    #[test]
    fn synthetic_twenty_move_accuracy_gate() {
        let geo = BoardGeometry {
            origin_x: 0,
            origin_y: 0,
            cell_w: 8,
            cell_h: 8,
        };
        let tmpl = Template {
            id: "R".into(),
            piece: 'R',
            image: GrayImage::new(3, 3, 220),
        };
        // 20 rook slides on rank 0 / file shuttle (fixed window size).
        let path: [(u8, u8); 21] = [
            (0, 0),
            (1, 0),
            (2, 0),
            (3, 0),
            (4, 0),
            (5, 0),
            (6, 0),
            (7, 0),
            (8, 0),
            (8, 1),
            (8, 2),
            (8, 3),
            (7, 3),
            (6, 3),
            (5, 3),
            (4, 3),
            (3, 3),
            (2, 3),
            (1, 3),
            (0, 3),
            (0, 4),
        ];
        let mut ok = 0u32;
        let mut prev_grid = [['.'; 9]; 10];
        prev_grid[0][0] = 'R';
        for i in 0..20 {
            let (ff, fr) = path[i];
            let (tf, tr) = path[i + 1];
            let mut next = [['.'; 9]; 10];
            next[tr as usize][tf as usize] = 'R';
            let expected = format!("{}{}{}{}", (b'a' + ff) as char, fr, (b'a' + tf) as char, tr);
            let frame = render_grid(&next, &geo, 220);
            let classified = classify_board(&frame, &geo, std::slice::from_ref(&tmpl), 40);
            let fen_ok = classified[tr as usize][tf as usize] == 'R'
                && classified.iter().flatten().filter(|&&c| c == 'R').count() == 1;
            let uci_ok =
                diff_grids_to_uci(&prev_grid, &classified).as_deref() == Some(expected.as_str());
            if fen_ok && uci_ok {
                ok += 1;
            }
            prev_grid = classified;
        }
        let rate = ok as f64 / 20.0;
        assert!(
            rate >= 0.90,
            "connect synthetic accuracy {ok}/20 = {rate:.2} < 0.90"
        );
    }
}
