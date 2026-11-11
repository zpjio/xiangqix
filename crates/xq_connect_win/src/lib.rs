//! Connect / 连线 sidecar (P3/P4) — clean-room.
//!
//! Target behavior (Shark V2.5.3): pick window → calibrate → capture →
//! template match → board/move events over IPC; optional auto-move clicks.
//! Real Win32 PrintWindow/BitBlt is feature-gated; tests use MockCapture.

mod image_classify;
mod image_fen;
mod input;
mod platform;
mod scheme;

pub use image_classify::{
    classify_gray_frame, classify_image_bytes, classify_image_path, gray_image_from_bytes,
    ClassifyImageResult,
};
pub use image_fen::{
    classify_static_image, decode_image_bytes, decode_image_path, geometry_full_bleed,
    load_templates_for_classify, resolve_geometry, rgba_to_luma,
};
pub use input::{parse_uci_move, uci_to_cell_centers, BoardInput, MockBoardInput, Win32BoardInput};
pub use platform::{
    builtin_platforms, platform_by_id, window_matches_platform, PlatformDescriptor, WindowMatcher,
};
pub use scheme::{
    list_scheme_dirs, load_pgm, load_scheme_pack, save_manifest, save_pgm, save_template_pgm,
    LoadedScheme, SchemeManifest, SchemeTemplateEntry,
};

use serde::{Deserialize, Serialize};
use std::path::Path;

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

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct WindowInfo {
    pub hwnd: usize,
    pub title: String,
    pub class_name: String,
    pub pid: u32,
    /// Executable base name when known (e.g. `QQXiangqi.exe`).
    #[serde(default)]
    pub exe_name: String,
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

    /// Crop a rectangle; returns None if out of bounds or empty.
    pub fn crop(&self, x0: u32, y0: u32, w: u32, h: u32) -> Option<GrayImage> {
        if w == 0 || h == 0 || x0 + w > self.width || y0 + h > self.height {
            return None;
        }
        let mut pixels = Vec::with_capacity((w * h) as usize);
        for y in y0..y0 + h {
            for x in x0..x0 + w {
                pixels.push(self.get(x, y)?);
            }
        }
        Some(GrayImage {
            width: w,
            height: h,
            pixels,
        })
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

/// Capture that can be Mock or Win32 (for Tauri session switching).
#[derive(Clone, Debug)]
pub enum DynCapture {
    Mock(MockCapture),
    Win32(Win32Capture),
}

impl ScreenCapture for DynCapture {
    fn capture(&mut self) -> Result<GrayImage, String> {
        match self {
            DynCapture::Mock(c) => c.capture(),
            DynCapture::Win32(c) => c.capture(),
        }
    }
}

#[cfg(all(feature = "win32-capture", target_os = "windows"))]
mod win32;

#[cfg(all(feature = "win32-capture", target_os = "windows"))]
pub use win32::Win32Capture;

#[cfg(all(feature = "win32-capture", target_os = "windows"))]
pub fn list_top_windows() -> Result<Vec<WindowInfo>, String> {
    win32::list_windows()
}

#[cfg(all(feature = "win32-capture", target_os = "windows"))]
pub fn pick_root_hwnd_at_cursor() -> Result<(usize, i32, i32), String> {
    let (x, y) = win32::get_cursor_pos()?;
    let hwnd = win32::root_hwnd_from_point(x, y)?;
    Ok((hwnd, x, y))
}

#[cfg(all(feature = "win32-capture", target_os = "windows"))]
pub fn screen_to_client_xy(hwnd: usize, sx: i32, sy: i32) -> Result<(i32, i32), String> {
    win32::screen_to_client(hwnd, sx, sy)
}

#[cfg(all(feature = "win32-capture", target_os = "windows"))]
pub fn pick_lbutton_edge() -> PickPoll {
    if win32::escape_down() || win32::rbutton_down() {
        return PickPoll::Cancelled;
    }
    if win32::lbutton_down() {
        match pick_root_hwnd_at_cursor() {
            Ok((hwnd, sx, sy)) => PickPoll::Picked {
                hwnd,
                screen_x: sx,
                screen_y: sy,
            },
            Err(e) => PickPoll::Error(e),
        }
    } else {
        PickPoll::Idle
    }
}

#[cfg(all(feature = "win32-capture", target_os = "windows"))]
pub fn window_info_for_hwnd(hwnd: usize) -> Option<WindowInfo> {
    win32::window_info_for_hwnd(hwnd)
}

/// Non-Windows / feature-off placeholder so callers can feature-gate uniformly.
#[cfg(not(all(feature = "win32-capture", target_os = "windows")))]
#[derive(Clone, Debug, Default)]
pub struct Win32Capture {
    pub hwnd: usize,
}

#[cfg(not(all(feature = "win32-capture", target_os = "windows")))]
impl Win32Capture {
    pub fn try_foreground() -> Result<Self, String> {
        Err("win32-capture only available on Windows with feature enabled; use MockCapture".into())
    }

    pub fn from_hwnd(hwnd: usize) -> Self {
        Self { hwnd }
    }
}

#[cfg(not(all(feature = "win32-capture", target_os = "windows")))]
impl ScreenCapture for Win32Capture {
    fn capture(&mut self) -> Result<GrayImage, String> {
        Err("win32-capture only available on Windows with feature enabled".into())
    }
}

#[cfg(not(all(feature = "win32-capture", target_os = "windows")))]
pub fn list_top_windows() -> Result<Vec<WindowInfo>, String> {
    Ok(Vec::new())
}

#[cfg(not(all(feature = "win32-capture", target_os = "windows")))]
pub fn pick_root_hwnd_at_cursor() -> Result<(usize, i32, i32), String> {
    Err("点选目标窗仅在 Windows + win32-capture 可用".into())
}

#[cfg(not(all(feature = "win32-capture", target_os = "windows")))]
pub fn screen_to_client_xy(_hwnd: usize, _sx: i32, _sy: i32) -> Result<(i32, i32), String> {
    Err("ScreenToClient 仅在 Windows + win32-capture 可用".into())
}

#[cfg(not(all(feature = "win32-capture", target_os = "windows")))]
pub fn pick_lbutton_edge() -> PickPoll {
    PickPoll::Error("点选仅在 Windows + win32-capture 可用".into())
}

#[cfg(not(all(feature = "win32-capture", target_os = "windows")))]
pub fn window_info_for_hwnd(_hwnd: usize) -> Option<WindowInfo> {
    None
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PickPoll {
    Idle,
    Cancelled,
    Picked {
        hwnd: usize,
        screen_x: i32,
        screen_y: i32,
    },
    Error(String),
}

/// Filter windows by title/class OR process name.
pub fn filter_windows_for_platform(
    windows: &[WindowInfo],
    platform: &PlatformDescriptor,
) -> Vec<WindowInfo> {
    windows
        .iter()
        .filter(|w| window_matches_platform(w, platform))
        .cloned()
        .collect()
}

pub fn find_platform_windows(platform: &PlatformDescriptor) -> Result<Vec<WindowInfo>, String> {
    let wins = list_top_windows()?;
    Ok(filter_windows_for_platform(&wins, platform))
}

/// Given a click on the center of bottom-left 車 (a0), derive board origin.
pub fn origin_from_a0_center(cx: u32, cy: u32, cell_w: u32, cell_h: u32) -> (u32, u32) {
    let cw = cell_w.max(1);
    let ch = cell_h.max(1);
    let origin_x = cx.saturating_sub(cw / 2);
    let origin_y = cy.saturating_sub(9 * ch + ch / 2);
    (origin_x, origin_y)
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

    /// Crop size for template sampling (odd, centered on cell).
    pub fn sample_size(&self) -> (u32, u32) {
        let w = (self.cell_w * 3 / 4).max(3) | 1;
        let h = (self.cell_h * 3 / 4).max(3) | 1;
        (w, h)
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

/// Starting-position piece map for one-shot template sampling (file, rank) → piece.
pub fn starting_piece_map() -> Vec<((u8, u8), char)> {
    let mut out = Vec::new();
    // Red (bottom)
    let red = [
        (0u8, 0u8, 'R'),
        (1, 0, 'N'),
        (2, 0, 'B'),
        (3, 0, 'A'),
        (4, 0, 'K'),
        (5, 0, 'A'),
        (6, 0, 'B'),
        (7, 0, 'N'),
        (8, 0, 'R'),
        (1, 2, 'C'),
        (7, 2, 'C'),
        (0, 3, 'P'),
        (2, 3, 'P'),
        (4, 3, 'P'),
        (6, 3, 'P'),
        (8, 3, 'P'),
    ];
    for (f, r, p) in red {
        out.push(((f, r), p));
    }
    // Black (top)
    let black = [
        (0u8, 9u8, 'r'),
        (1, 9, 'n'),
        (2, 9, 'b'),
        (3, 9, 'a'),
        (4, 9, 'k'),
        (5, 9, 'a'),
        (6, 9, 'b'),
        (7, 9, 'n'),
        (8, 9, 'r'),
        (1, 7, 'c'),
        (7, 7, 'c'),
        (0, 6, 'p'),
        (2, 6, 'p'),
        (4, 6, 'p'),
        (6, 6, 'p'),
        (8, 6, 'p'),
    ];
    for (f, r, p) in black {
        out.push(((f, r), p));
    }
    out
}

/// Crop cell-centered patches from a start-position frame into templates.
pub fn sample_templates_from_start(
    frame: &GrayImage,
    geo: &BoardGeometry,
) -> Result<Vec<Template>, String> {
    let (tw, th) = geo.sample_size();
    let mut templates = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    for ((file, rank), piece) in starting_piece_map() {
        if !seen.insert(piece) {
            continue;
        }
        let (cx, cy) = geo.cell_center(file, rank);
        let x0 = cx.saturating_sub(tw / 2);
        let y0 = cy.saturating_sub(th / 2);
        let img = frame
            .crop(x0, y0, tw, th)
            .ok_or_else(|| format!("crop out of bounds for piece {piece} at {file},{rank}"))?;
        templates.push(Template {
            id: piece.to_string(),
            piece,
            image: img,
        });
    }
    Ok(templates)
}

pub struct ConnectSession<C: ScreenCapture> {
    pub active: bool,
    pub scheme: Option<ConnectSchemeMeta>,
    pub geometry: Option<BoardGeometry>,
    pub templates: Vec<Template>,
    pub last_fen: Option<String>,
    pub last_grid: Option<[[char; 9]; 10]>,
    pub side_to_move: char,
    pub max_sad: u64,
    pub click_interval_ms: u64,
    pub hwnd: Option<usize>,
    capture: C,
    input: Option<Box<dyn BoardInput>>,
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
            click_interval_ms: 150,
            hwnd: None,
            capture,
            input: None,
        }
    }

    pub fn set_input(&mut self, input: Option<Box<dyn BoardInput>>) {
        self.input = input;
    }

    pub fn set_capture(&mut self, capture: C) {
        self.capture = capture;
    }

    /// Set side to move for the next classified FEN (`w` or `b`).
    pub fn set_side_to_move(&mut self, side: char) -> Result<(), String> {
        if side != 'w' && side != 'b' {
            return Err("side must be 'w' or 'b'".into());
        }
        self.side_to_move = side;
        // Force next poll to re-emit BoardFen with updated side.
        self.last_fen = None;
        Ok(())
    }

    pub fn select_scheme(&mut self, scheme: ConnectSchemeMeta) {
        self.scheme = Some(scheme);
    }

    /// Load pack from disk into templates / optional geometry.
    pub fn load_scheme_dir(&mut self, dir: &Path) -> Result<LoadedScheme, String> {
        let loaded = load_scheme_pack(dir)?;
        self.apply_loaded_scheme(loaded.clone());
        Ok(loaded)
    }

    pub fn apply_loaded_scheme(&mut self, loaded: LoadedScheme) {
        self.scheme = Some(loaded.meta);
        self.templates = loaded.templates;
        if let Some(geo) = loaded.geometry {
            self.geometry = Some(geo);
        }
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

    pub fn play_uci(&mut self, uci: &str) -> Result<(), String> {
        let geo = self
            .geometry
            .clone()
            .ok_or_else(|| "请先完成棋盘标定".to_string())?;
        let input = self
            .input
            .as_mut()
            .ok_or_else(|| "未附加目标窗口输入".to_string())?;
        input.play_uci(&geo, uci, self.click_interval_ms)
    }

    /// Capture one frame, sample start-position templates, optionally save to dir.
    pub fn sample_start_templates(&mut self, save_dir: Option<&Path>) -> Result<usize, String> {
        let geo = self
            .geometry
            .clone()
            .ok_or_else(|| "请先完成棋盘标定".to_string())?;
        let frame = self.capture.capture()?;
        let templates = sample_templates_from_start(&frame, &geo)?;
        let n = templates.len();
        if let Some(dir) = save_dir {
            let platform = self
                .scheme
                .as_ref()
                .map(|s| s.platform.clone())
                .unwrap_or_else(|| "custom".into());
            let name = self
                .scheme
                .as_ref()
                .map(|s| s.name.clone())
                .unwrap_or_else(|| "sampled".into());
            let mut man = SchemeManifest {
                name,
                platform,
                origin_x: Some(geo.origin_x),
                origin_y: Some(geo.origin_y),
                cell_w: Some(geo.cell_w),
                cell_h: Some(geo.cell_h),
                window_w: Some(frame.width),
                window_h: Some(frame.height),
                templates: Vec::new(),
                template_hashes: Default::default(),
            };
            for t in &templates {
                save_template_pgm(dir, t.piece, &t.image, &mut man)?;
            }
            self.scheme = Some(ConnectSchemeMeta {
                name: man.name.clone(),
                platform: man.platform.clone(),
                templates_dir: dir.to_string_lossy().into_owned(),
            });
        }
        self.templates = templates;
        Ok(n)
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
        let mut frame = GrayImage::new(36, 40, 0);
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

    #[test]
    fn session_play_uci_with_mock_input() {
        let mut s = ConnectSession::new(MockCapture {
            frame: GrayImage::new(90, 100, 0),
        });
        s.select_scheme(ConnectSchemeMeta {
            name: "demo".into(),
            platform: "custom".into(),
            templates_dir: ".".into(),
        });
        s.calibrate(BoardGeometry {
            origin_x: 0,
            origin_y: 0,
            cell_w: 10,
            cell_h: 10,
        });
        assert!(s.play_uci("a0b0").is_err());
        s.set_input(Some(Box::new(MockBoardInput::default())));
        s.play_uci("a0b0").unwrap();
    }

    #[test]
    fn builtin_platforms_include_tiantian_jj() {
        let ids: Vec<_> = builtin_platforms().into_iter().map(|p| p.id).collect();
        assert!(ids.contains(&"tiantian_pc".to_string()));
        assert!(ids.contains(&"jj_pc".to_string()));
        assert!(ids.contains(&"custom".to_string()));
    }

    #[test]
    fn set_side_to_move_updates_fen_side() {
        let mut frame = GrayImage::new(36, 40, 0);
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
        let mut s = ConnectSession::new(MockCapture { frame });
        s.select_scheme(ConnectSchemeMeta {
            name: "demo".into(),
            platform: "mock".into(),
            templates_dir: ".".into(),
        });
        s.calibrate(geo);
        s.templates.push(tmpl);
        s.start().unwrap();
        let ev1 = s.poll();
        let fen1 = ev1.iter().find_map(|e| match e {
            ConnectEvent::BoardFen { fen } => Some(fen.clone()),
            _ => None,
        });
        assert!(fen1.as_deref().unwrap().contains(" w "));
        s.set_side_to_move('b').unwrap();
        let ev2 = s.poll();
        let fen2 = ev2.iter().find_map(|e| match e {
            ConnectEvent::BoardFen { fen } => Some(fen.clone()),
            _ => None,
        });
        assert!(fen2.as_deref().unwrap().contains(" b "));
    }

    #[test]
    fn filter_windows_title() {
        let p = platform_by_id("tiantian_pc").unwrap();
        let wins = vec![
            WindowInfo {
                hwnd: 1,
                title: "天天象棋 - 对局".into(),
                class_name: "Qt".into(),
                pid: 1,
                exe_name: String::new(),
            },
            WindowInfo {
                hwnd: 2,
                title: "Notepad".into(),
                class_name: "Notepad".into(),
                pid: 2,
                exe_name: "notepad.exe".into(),
            },
        ];
        let f = filter_windows_for_platform(&wins, &p);
        assert_eq!(f.len(), 1);
        assert_eq!(f[0].hwnd, 1);
    }

    #[test]
    fn filter_windows_by_process_name() {
        let p = platform_by_id("jj_pc").unwrap();
        let wins = vec![
            WindowInfo {
                hwnd: 3,
                title: "Game Lobby".into(),
                class_name: "Qt".into(),
                pid: 3,
                exe_name: "JJChess.exe".into(),
            },
            WindowInfo {
                hwnd: 4,
                title: "Other".into(),
                class_name: "X".into(),
                pid: 4,
                exe_name: "other.exe".into(),
            },
        ];
        let f = filter_windows_for_platform(&wins, &p);
        assert_eq!(f.len(), 1);
        assert_eq!(f[0].hwnd, 3);
    }

    #[test]
    fn origin_from_car_click() {
        let (ox, oy) = origin_from_a0_center(16, 9 * 32 + 16, 32, 32);
        assert_eq!(ox, 0);
        assert_eq!(oy, 0);
        let geo = BoardGeometry {
            origin_x: ox,
            origin_y: oy,
            cell_w: 32,
            cell_h: 32,
        };
        assert_eq!(geo.cell_center(0, 0), (16, 9 * 32 + 16));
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
