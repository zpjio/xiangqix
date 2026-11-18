//! Connect / 连线 sidecar (P3/P4) — clean-room.
//!
//! Target behavior: pick window → calibrate → capture →
//! template match → board/move events over IPC; optional auto-move clicks.
//! Real Win32 PrintWindow/BitBlt is feature-gated; tests use MockCapture.

mod capability;
mod image_classify;
mod input;
mod platform;
mod scheme;
mod zncc;

pub use capability::{detect_host_capabilities, ConnectCapabilityReport};
pub use image_classify::{
    classify_gray_frame, classify_image_bytes, classify_image_gray_with_scheme,
    classify_image_path, decode_image_bytes, decode_image_path, geometry_full_bleed,
    gray_image_from_bytes, resolve_or_estimate_geometry, rgba_to_luma, ClassifyImageResult,
};
pub use input::{parse_uci_move, uci_to_cell_centers, BoardInput, MockBoardInput, Win32BoardInput};
pub use platform::{
    builtin_platforms, detect_connect_targets, platform_by_id, window_matches_platform,
    DetectedConnectTarget, PlatformDescriptor, WindowMatcher,
};
pub use scheme::{
    allocate_user_scheme_dir, default_schemes_root, default_user_schemes_root, delete_scheme_dir,
    evaluate_scheme_health, export_scheme_zip, import_scheme_zip, list_scheme_dirs, load_pgm,
    load_scheme_pack, save_manifest, save_pgm, save_template_pgm, LoadedScheme, MoveGesture,
    SchemeHealthLevel, SchemeHealthReport, SchemeManifest, SchemeTemplateEntry,
};
pub use zncc::{classify_board_adaptive, match_zncc, patch_stddev};

use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::{Duration, Instant};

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
    fn try_rebind(&mut self, _hwnd: usize) -> bool {
        false
    }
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

    fn try_rebind(&mut self, hwnd: usize) -> bool {
        match self {
            DynCapture::Mock(_) => false,
            DynCapture::Win32(c) => c.try_rebind(hwnd),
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

/// Dual-corner calibration: a0 (red 車) + i9 (black 車) centers → geometry.
pub fn geometry_from_a0_i9(
    a0_cx: u32,
    a0_cy: u32,
    i9_cx: u32,
    i9_cy: u32,
) -> Result<BoardGeometry, String> {
    if i9_cx <= a0_cx || a0_cy <= i9_cy {
        return Err("双角标定：请先点左下角紅車，再点右上角黑車".into());
    }
    let cell_w = ((i9_cx - a0_cx) as f64 / 8.0).round().max(1.0) as u32;
    let cell_h = ((a0_cy - i9_cy) as f64 / 9.0).round().max(1.0) as u32;
    let origin_x = a0_cx.saturating_sub(cell_w / 2);
    let origin_y = i9_cy.saturating_sub(cell_h / 2);
    Ok(BoardGeometry {
        origin_x,
        origin_y,
        cell_w,
        cell_h,
    })
}

pub fn count_pieces(grid: &[[char; 9]; 10]) -> u32 {
    grid.iter().flatten().filter(|&&c| c != '.').count() as u32
}

pub fn starting_grid() -> [[char; 9]; 10] {
    let mut grid = [['.'; 9]; 10];
    for ((f, r), p) in starting_piece_map() {
        grid[r as usize][f as usize] = p;
    }
    grid
}

/// Infer opening side / first-move state from a classified grid.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OpeningInference {
    pub side_to_move: char,
    pub message: String,
    /// start | opponent_moved | midgame
    pub kind: String,
}

pub fn infer_opening_from_grid(grid: &[[char; 9]; 10]) -> OpeningInference {
    let start = starting_grid();
    if *grid == start {
        return OpeningInference {
            side_to_move: 'w',
            message: "已认出：开局，红方先行".into(),
            kind: "start".into(),
        };
    }
    if let Some(uci) = diff_grids_to_uci(&start, grid) {
        // One legal-looking relocation from start → opponent (or red) already moved.
        let _ = uci;
        return OpeningInference {
            side_to_move: 'b',
            message: "已认出：对方刚走完一手".into(),
            kind: "opponent_moved".into(),
        };
    }
    OpeningInference {
        side_to_move: 'w',
        message: "中途连线：请确认下一手是红还是黑".into(),
        kind: "midgame".into(),
    }
}

pub fn frame_mean_luma(frame: &GrayImage) -> u8 {
    if frame.pixels.is_empty() {
        return 0;
    }
    let sum: u64 = frame.pixels.iter().map(|&p| p as u64).sum();
    (sum / frame.pixels.len() as u64) as u8
}

/// Reject frames that are likely blacked-out or washed out.
pub fn antishade_reject(frame: &GrayImage, dark: u8, bright: u8) -> Option<&'static str> {
    let m = frame_mean_luma(frame);
    if m <= dark {
        return Some("画面过暗，可能被遮挡或最小化");
    }
    if m >= bright {
        return Some("画面过亮，请检查截屏");
    }
    None
}

/// Downscale grayscale frame to PNG bytes (for UI preview).
pub fn gray_to_png_bytes(frame: &GrayImage, max_side: u32) -> Result<Vec<u8>, String> {
    use image::{ImageBuffer, ImageEncoder, Luma};
    let scale = (frame.width.max(frame.height) as f32 / max_side.max(1) as f32).max(1.0);
    let w = ((frame.width as f32) / scale).round().max(1.0) as u32;
    let h = ((frame.height as f32) / scale).round().max(1.0) as u32;
    let mut img: ImageBuffer<Luma<u8>, Vec<u8>> = ImageBuffer::new(w, h);
    for y in 0..h {
        for x in 0..w {
            let sx = ((x as f32) * scale) as u32;
            let sy = ((y as f32) * scale) as u32;
            let v = frame
                .get(
                    sx.min(frame.width.saturating_sub(1)),
                    sy.min(frame.height.saturating_sub(1)),
                )
                .unwrap_or(0);
            img.put_pixel(x, y, Luma([v]));
        }
    }
    let mut buf = Vec::new();
    let encoder = image::codecs::png::PngEncoder::new(&mut buf);
    encoder
        .write_image(img.as_raw(), w, h, image::ExtendedColorType::L8)
        .map_err(|e| e.to_string())?;
    Ok(buf)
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

#[derive(Clone, Copy, Debug)]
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

/// Classify using fast SAD first, falling back to multi-scale ZNCC when DPI scales differ
/// or raw SAD finds fewer than 2 pieces.
pub fn classify_with_adaptive_fallback(
    frame: &GrayImage,
    geo: &BoardGeometry,
    templates: &[Template],
    max_sad: u64,
) -> [[char; 9]; 10] {
    let raw_grid = classify_board(frame, geo, templates, max_sad);
    let raw_count = count_pieces(&raw_grid);
    let (target_tw, target_th) = geo.sample_size();
    let has_scaled_template = templates.iter().any(|t| {
        t.image.width >= 7
            && t.image.height >= 7
            && (t.image.width != target_tw || t.image.height != target_th)
    });
    if raw_count < 2 || has_scaled_template {
        let (adaptive_grid, _) = classify_board_adaptive(frame, geo, templates, max_sad, 0.68);
        if count_pieces(&adaptive_grid) > raw_count {
            return adaptive_grid;
        }
    }
    raw_grid
}

/// Classify 90 cell centers against templates; empty if no match under max_sad.
pub fn classify_board(
    frame: &GrayImage,
    geo: &BoardGeometry,
    templates: &[Template],
    max_sad: u64,
) -> [[char; 9]; 10] {
    classify_board_with_sad(frame, geo, templates, max_sad).0
}

/// Like `classify_board`, but also reports each matched cell's best SAD
/// (0 for empty cells) so callers can derive a match-confidence number.
pub fn classify_board_with_sad(
    frame: &GrayImage,
    geo: &BoardGeometry,
    templates: &[Template],
    max_sad: u64,
) -> ([[char; 9]; 10], [[u64; 9]; 10]) {
    let mut grid = [['.'; 9]; 10];
    let mut sads = [[0u64; 9]; 10];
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
            if let Some((sad, piece)) = best {
                grid[rank as usize][file as usize] = piece;
                sads[rank as usize][file as usize] = sad;
            }
        }
    }
    (grid, sads)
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

/// Minimum start-piece matches after sampling to accept auto geometry.
pub const AUTO_GEO_MIN_MATCH: u32 = 26;
/// Minimum piece-vs-empty contrast (MAD) while searching lattice placement.
pub const AUTO_GEO_MIN_CONTRAST: i64 = 4;

fn board_fits(frame: &GrayImage, geo: &BoardGeometry) -> bool {
    geo.cell_w > 0
        && geo.cell_h > 0
        && geo.origin_x.saturating_add(9 * geo.cell_w) <= frame.width
        && geo.origin_y.saturating_add(10 * geo.cell_h) <= frame.height
}

/// Local contrast around a point (mean absolute deviation from local mean).
fn cell_energy(frame: &GrayImage, cx: u32, cy: u32, radius: u32) -> u32 {
    let r = radius.max(1);
    let x0 = cx.saturating_sub(r);
    let y0 = cy.saturating_sub(r);
    let x1 = (cx + r).min(frame.width.saturating_sub(1));
    let y1 = (cy + r).min(frame.height.saturating_sub(1));
    let mut sum = 0u32;
    let mut n = 0u32;
    for y in y0..=y1 {
        for x in x0..=x1 {
            if let Some(v) = frame.get(x, y) {
                sum += v as u32;
                n += 1;
            }
        }
    }
    if n == 0 {
        return 0;
    }
    let mean = sum / n;
    let mut mad = 0u32;
    for y in y0..=y1 {
        for x in x0..=x1 {
            if let Some(v) = frame.get(x, y) {
                mad += v.abs_diff(mean as u8) as u32;
            }
        }
    }
    mad / n
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct GeoScore {
    /// piece_energy - empty_energy (higher ⇒ pieces sit on textured cells, empties flat).
    contrast: i64,
    piece_energy: u32,
    empty_energy: u32,
}

impl GeoScore {
    fn better_than(self, other: Self) -> bool {
        self.contrast > other.contrast
            || (self.contrast == other.contrast && self.piece_energy > other.piece_energy)
    }
}

/// Score geometry by start-square texture contrast (no self-sampled templates).
fn score_geometry_detail(frame: &GrayImage, geo: &BoardGeometry) -> Option<GeoScore> {
    if !board_fits(frame, geo) {
        return None;
    }
    let radius = (geo.cell_w.min(geo.cell_h) / 4).max(2);
    let start = starting_grid();
    let mut piece_e = 0u32;
    let mut empty_e = 0u32;
    let mut pn = 0u32;
    let mut en = 0u32;
    for rank in 0..10u8 {
        for file in 0..9u8 {
            let (cx, cy) = geo.cell_center(file, rank);
            let e = cell_energy(frame, cx, cy, radius);
            if start[rank as usize][file as usize] == '.' {
                empty_e = empty_e.saturating_add(e);
                en += 1;
            } else {
                piece_e = piece_e.saturating_add(e);
                pn += 1;
            }
        }
    }
    if pn == 0 || en == 0 {
        return None;
    }
    let piece_avg = piece_e / pn;
    let empty_avg = empty_e / en;
    Some(GeoScore {
        contrast: piece_avg as i64 - empty_avg as i64,
        piece_energy: piece_avg,
        empty_energy: empty_avg,
    })
}

/// Verify recovered start layout after sampling (returns exact piece matches 0..32).
pub fn score_geometry_against_start(
    frame: &GrayImage,
    geo: &BoardGeometry,
    max_sad: u64,
) -> Option<u32> {
    if !board_fits(frame, geo) {
        return None;
    }
    let templates = sample_templates_from_start(frame, geo).ok()?;
    if templates.len() < 10 {
        return None;
    }
    let mut exact = 0u32;
    for ((file, rank), piece) in starting_piece_map() {
        let (cx, cy) = geo.cell_center(file, rank);
        let mut best: Option<(u64, char)> = None;
        for tmpl in &templates {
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
        if best.map(|(_, p)| p) == Some(piece) {
            exact += 1;
        }
    }
    Some(exact)
}

fn candidate_cell_sizes(frame: &GrayImage, hint_cell: u32) -> Vec<u32> {
    let hint = hint_cell.max(12);
    let fit = (frame.width / 9).min(frame.height / 10).max(12);
    let mut cells = vec![hint, fit, frame.width / 9, frame.height / 10];
    let lo = hint.saturating_sub(16).max(12);
    let hi = (hint + 16).min(fit.max(hint));
    let mut c = lo;
    while c <= hi {
        cells.push(c);
        c += 2;
    }
    // Also try sizes that nearly fill the frame.
    for pct in [85u32, 90, 95, 100] {
        let cw = ((frame.width * pct) / 100 / 9).max(12);
        let ch = ((frame.height * pct) / 100 / 10).max(12);
        cells.push(cw.min(ch));
    }
    cells.retain(|c| *c >= 12 && 9 * *c <= frame.width && 10 * *c <= frame.height);
    cells.sort_unstable();
    cells.dedup();
    cells
}

fn candidate_origins(frame_w: u32, frame_h: u32, board_w: u32, board_h: u32) -> Vec<(u32, u32)> {
    if board_w > frame_w || board_h > frame_h {
        return Vec::new();
    }
    let lw = frame_w - board_w;
    let lh = frame_h - board_h;
    let mut out = vec![
        (lw / 2, lh / 2),
        (lw / 2, (lh * 2 / 3).min(lh)),
        (0, 0),
        (lw, lh),
        (lw / 2, 0),
        (0, lh / 2),
    ];
    for pct in [0u32, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100] {
        out.push((lw * pct / 100, lh * pct / 100));
        out.push((lw * pct / 100, lh / 2));
        out.push((lw / 2, lh * pct / 100));
        // Prefer slightly lower placements (chat/title bars often on top).
        out.push((lw * pct / 100, (lh * 3 / 4).min(lh)));
    }
    // Dense scan when leftover margins are modest (common for cropped boards).
    if lw <= 96 && lh <= 120 {
        let step = 4u32;
        let mut oy = 0u32;
        while oy <= lh {
            let mut ox = 0u32;
            while ox <= lw {
                out.push((ox, oy));
                if ox == lw {
                    break;
                }
                ox = (ox + step).min(lw);
            }
            if oy == lh {
                break;
            }
            oy = (oy + step).min(lh);
        }
    }
    out.sort_unstable();
    out.dedup();
    out
}

/// Estimate board geometry from a captured client frame (opening / near-opening).
pub fn estimate_board_geometry(frame: &GrayImage, hint_cell: u32) -> Result<BoardGeometry, String> {
    if frame.width < 9 * 12 || frame.height < 10 * 12 {
        return Err("截图太小，无法估棋盘".into());
    }
    let cells = candidate_cell_sizes(frame, hint_cell);
    let mut best: Option<(GeoScore, BoardGeometry)> = None;

    for cell in cells {
        let board_w = 9 * cell;
        let board_h = 10 * cell;
        for (ox, oy) in candidate_origins(frame.width, frame.height, board_w, board_h) {
            let geo = BoardGeometry {
                origin_x: ox,
                origin_y: oy,
                cell_w: cell,
                cell_h: cell,
            };
            let Some(score) = score_geometry_detail(frame, &geo) else {
                continue;
            };
            if score.contrast < AUTO_GEO_MIN_CONTRAST {
                continue;
            }
            if best.map(|(s, _)| score.better_than(s)).unwrap_or(true) {
                best = Some((score, geo));
            }
        }
    }

    // Fine-tune top hit.
    if let Some((_score0, geo0)) = best {
        let span = (geo0.cell_w as i32 / 2).max(8);
        for dcell in [-2i32, -1, 0, 1, 2] {
            let cell = (geo0.cell_w as i32 + dcell).max(12) as u32;
            if 9 * cell > frame.width || 10 * cell > frame.height {
                continue;
            }
            let mut dx = -span;
            while dx <= span {
                let mut dy = -span;
                while dy <= span {
                    let ox = (geo0.origin_x as i32 + dx).max(0) as u32;
                    let oy = (geo0.origin_y as i32 + dy).max(0) as u32;
                    let geo = BoardGeometry {
                        origin_x: ox,
                        origin_y: oy,
                        cell_w: cell,
                        cell_h: cell,
                    };
                    if let Some(score) = score_geometry_detail(frame, &geo) {
                        if score.contrast >= AUTO_GEO_MIN_CONTRAST
                            && best.map(|(s, _)| score.better_than(s)).unwrap_or(true)
                        {
                            best = Some((score, geo));
                        }
                    }
                    dy += 2;
                }
                dx += 2;
            }
        }
    }

    let (_score, geo) = best.ok_or_else(|| "未能从截图估出棋盘位置".to_string())?;
    // Confirm by sampling + rematch (guards against texture false positives).
    let exact = score_geometry_against_start(frame, &geo, 80).unwrap_or(0);
    if exact < AUTO_GEO_MIN_MATCH {
        return Err(format!(
            "截图校准不够准（认对 {exact}/32 子）。请摆成开局，或点左下角红車。"
        ));
    }
    Ok(geo)
}

/// Result of capture → estimate → sample → save.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AutoSetupResult {
    pub scheme_path: String,
    pub name: String,
    pub platform: String,
    pub origin_x: u32,
    pub origin_y: u32,
    pub cell_w: u32,
    pub cell_h: u32,
    pub template_count: u32,
    pub match_score: u32,
    pub health_level: String,
    pub health_message: String,
    pub opening_kind: String,
    pub opening_message: String,
    pub side_to_move: String,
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
    /// Require N identical classified frames before accepting a change.
    pub stable_frames: u32,
    /// Minimum ms between accepted board changes.
    pub mintime_ms: u64,
    /// Wait after a change is first seen (animation settle).
    pub wait_animate_ms: u64,
    pub forbid_minimized: bool,
    pub antishade: bool,
    pub lock_client_size: bool,
    pub locked_window_w: Option<u32>,
    pub locked_window_h: Option<u32>,
    pub move_gesture: MoveGesture,
    pub hwnd: Option<usize>,
    capture: C,
    input: Option<Box<dyn BoardInput>>,
    pending_grid: Option<[[char; 9]; 10]>,
    pending_count: u32,
    pending_since: Option<Instant>,
    last_accept_at: Option<Instant>,
    last_rebind_attempt: Option<Instant>,
    capture_fail_streak: u32,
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
            stable_frames: 2,
            mintime_ms: 80,
            wait_animate_ms: 0,
            forbid_minimized: true,
            // Off by default so Mock/synthetic frames are not rejected; enable on Win32 attach.
            antishade: false,
            lock_client_size: false,
            locked_window_w: None,
            locked_window_h: None,
            move_gesture: MoveGesture::Click,
            hwnd: None,
            capture,
            input: None,
            pending_grid: None,
            pending_count: 0,
            pending_since: None,
            last_accept_at: None,
            last_rebind_attempt: None,
            capture_fail_streak: 0,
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
        self.lock_client_size = loaded.manifest.lock_client_size;
        self.locked_window_w = loaded.manifest.window_w;
        self.locked_window_h = loaded.manifest.window_h;
        self.move_gesture = loaded.manifest.move_gesture;
        if let Some(p) = platform_by_id(&loaded.manifest.platform) {
            if self.wait_animate_ms == 0 && p.assume_animation {
                self.wait_animate_ms = 120;
            }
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
            .ok_or_else(|| "请先完成棋盘标定".to_string())?;
        let input = self
            .input
            .as_mut()
            .ok_or_else(|| "未附加目标窗口输入".to_string())?;
        let drag = matches!(self.move_gesture, MoveGesture::Drag);
        input.play_uci_gesture(&geo, uci, self.click_interval_ms, drag)
    }

    /// Capture one frame, sample start-position templates, optionally save to dir.
    pub fn sample_start_templates(&mut self, save_dir: Option<&Path>) -> Result<usize, String> {
        let geo = self
            .geometry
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
            let mut man = SchemeManifest::new(name, platform);
            man.origin_x = Some(geo.origin_x);
            man.origin_y = Some(geo.origin_y);
            man.cell_w = Some(geo.cell_w);
            man.cell_h = Some(geo.cell_h);
            man.window_w = Some(frame.width);
            man.window_h = Some(frame.height);
            man.lock_client_size = self.lock_client_size;
            man.move_gesture = self.move_gesture;
            for t in &templates {
                save_template_pgm(dir, t.piece, &t.image, &mut man)?;
            }
            let grid = classify_board(&frame, &geo, &templates, self.max_sad);
            let health = evaluate_scheme_health(
                &man,
                &templates,
                Some(count_pieces(&grid)),
                Some((frame.width, frame.height)),
            );
            man.last_health = Some(health);
            man.touch_updated();
            save_manifest(dir, &man)?;
            self.scheme = Some(ConnectSchemeMeta {
                name: man.name.clone(),
                platform: man.platform.clone(),
                templates_dir: dir.to_string_lossy().into_owned(),
            });
            self.locked_window_w = Some(frame.width);
            self.locked_window_h = Some(frame.height);
        }
        self.templates = templates;
        Ok(n)
    }

    pub fn capture_frame(&mut self) -> Result<GrayImage, String> {
        self.capture.capture()
    }

    /// Capture → estimate geometry → sample templates → save user scheme.
    ///
    /// `known_geo`: when set (e.g. after rook-click fallback), skip estimate.
    pub fn auto_setup(
        &mut self,
        save_dir: &Path,
        name: &str,
        platform: &str,
        hint_cell: u32,
        known_geo: Option<BoardGeometry>,
    ) -> Result<AutoSetupResult, String> {
        let frame = self.capture.capture()?;
        let (geo, match_score) = if let Some(geo) = known_geo {
            let score = score_geometry_against_start(&frame, &geo, self.max_sad).unwrap_or(0);
            (geo, score)
        } else {
            let geo = estimate_board_geometry(&frame, hint_cell.max(12))?;
            let score = score_geometry_against_start(&frame, &geo, self.max_sad)
                .unwrap_or(AUTO_GEO_MIN_MATCH);
            (geo, score)
        };
        self.calibrate(geo);
        self.lock_client_size = true;
        self.select_scheme(ConnectSchemeMeta {
            name: name.to_string(),
            platform: platform.to_string(),
            templates_dir: save_dir.to_string_lossy().into_owned(),
        });

        // Sample from the same frame we estimated (avoid a second capture race).
        let templates = sample_templates_from_start(&frame, &geo)?;
        let mut man = SchemeManifest::new(name, platform);
        man.origin_x = Some(geo.origin_x);
        man.origin_y = Some(geo.origin_y);
        man.cell_w = Some(geo.cell_w);
        man.cell_h = Some(geo.cell_h);
        man.window_w = Some(frame.width);
        man.window_h = Some(frame.height);
        man.lock_client_size = true;
        man.move_gesture = self.move_gesture;
        for t in &templates {
            save_template_pgm(save_dir, t.piece, &t.image, &mut man)?;
        }
        let grid = classify_board(&frame, &geo, &templates, self.max_sad);
        let health = evaluate_scheme_health(
            &man,
            &templates,
            Some(count_pieces(&grid)),
            Some((frame.width, frame.height)),
        );
        let opening = infer_opening_from_grid(&grid);
        self.side_to_move = opening.side_to_move;
        let health_level = match health.level {
            SchemeHealthLevel::Ok => "ok",
            SchemeHealthLevel::Warn => "warn",
            SchemeHealthLevel::Fail => "fail",
        }
        .to_string();
        let health_message = health.message.clone();
        if health.level == SchemeHealthLevel::Fail {
            return Err(format!("自动校准后方案不合格：{}", health.message));
        }
        man.last_health = Some(health);
        man.touch_updated();
        save_manifest(save_dir, &man)?;

        self.templates = templates;
        self.locked_window_w = Some(frame.width);
        self.locked_window_h = Some(frame.height);
        self.scheme = Some(ConnectSchemeMeta {
            name: man.name.clone(),
            platform: man.platform.clone(),
            templates_dir: save_dir.to_string_lossy().into_owned(),
        });
        self.last_fen = None;
        self.last_grid = None;

        Ok(AutoSetupResult {
            scheme_path: save_dir.to_string_lossy().into_owned(),
            name: man.name,
            platform: man.platform,
            origin_x: geo.origin_x,
            origin_y: geo.origin_y,
            cell_w: geo.cell_w,
            cell_h: geo.cell_h,
            template_count: self.templates.len() as u32,
            match_score,
            health_level,
            health_message,
            opening_kind: opening.kind,
            opening_message: opening.message,
            side_to_move: opening.side_to_move.to_string(),
        })
    }

    /// Dry-run classify current capture for scheme health / opening inference.
    pub fn dry_run_classify(&mut self) -> Result<([[char; 9]; 10], GrayImage), String> {
        let geo = self
            .geometry
            .ok_or_else(|| "请先完成棋盘标定".to_string())?;
        if self.templates.is_empty() {
            return Err("没有模板".into());
        }
        let frame = self.capture.capture()?;
        let grid = classify_with_adaptive_fallback(&frame, &geo, &self.templates, self.max_sad);
        Ok((grid, frame))
    }

    pub fn poll(&mut self) -> Vec<ConnectEvent> {
        if !self.active {
            return Vec::new();
        }

        if self.forbid_minimized {
            if let Some(hwnd) = self.hwnd {
                if window_is_minimized(hwnd) {
                    return vec![ConnectEvent::Status {
                        message: "目标窗口已最小化，暂停识别".into(),
                    }];
                }
            }
        }

        let frame = match self.capture.capture() {
            Ok(f) => {
                self.capture_fail_streak = 0;
                f
            }
            Err(e) => {
                self.capture_fail_streak = self.capture_fail_streak.saturating_add(1);
                let throttle = Duration::from_secs(2);
                let may_rebind = self
                    .last_rebind_attempt
                    .map(|t| t.elapsed() >= throttle)
                    .unwrap_or(true);
                if self.capture_fail_streak >= 2
                    && may_rebind
                    && self.hwnd.is_some_and(|hwnd| self.capture.try_rebind(hwnd))
                {
                    self.last_rebind_attempt = Some(Instant::now());
                    self.capture_fail_streak = 0;
                    return vec![ConnectEvent::Status {
                        message: "截帧失败，已节流重绑目标窗口".into(),
                    }];
                }
                return vec![ConnectEvent::Error { message: e }];
            }
        };

        if self.lock_client_size {
            if let (Some(ew), Some(eh)) = (self.locked_window_w, self.locked_window_h) {
                if frame.width != ew || frame.height != eh {
                    return vec![ConnectEvent::Status {
                        message: format!(
                            "窗口大小变了（{ew}×{eh} → {}×{}），请重新拍摄",
                            frame.width, frame.height
                        ),
                    }];
                }
            }
        }

        if self.antishade {
            if let Some(msg) = antishade_reject(&frame, 8, 248) {
                return vec![ConnectEvent::Status {
                    message: msg.into(),
                }];
            }
        }

        let Some(geo) = self.geometry else {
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

        let grid = classify_with_adaptive_fallback(&frame, &geo, &self.templates, self.max_sad);

        // Stable-frame gate: require `stable_frames` identical classifications.
        let same_as_pending = self.pending_grid.as_ref() == Some(&grid);
        if same_as_pending {
            self.pending_count = self.pending_count.saturating_add(1);
        } else {
            self.pending_grid = Some(grid);
            self.pending_count = 1;
            self.pending_since = Some(Instant::now());
        }

        let need = self.stable_frames.max(1);
        if self.pending_count < need {
            return ev;
        }

        if self.wait_animate_ms > 0 {
            if let Some(since) = self.pending_since {
                if since.elapsed() < Duration::from_millis(self.wait_animate_ms) {
                    return ev;
                }
            }
        }

        if self.mintime_ms > 0 {
            if let Some(last) = self.last_accept_at {
                if last.elapsed() < Duration::from_millis(self.mintime_ms) {
                    return ev;
                }
            }
        }

        let grid = self.pending_grid.unwrap_or(grid);

        if let Some(prev) = &self.last_grid {
            if *prev != grid {
                if let Some(uci) = diff_grids_to_uci(prev, &grid) {
                    ev.push(ConnectEvent::MoveUci { uci });
                    self.side_to_move = if self.side_to_move == 'w' { 'b' } else { 'w' };
                }
            }
        }

        let fen = grid_to_fen(&grid, self.side_to_move);
        if self.last_fen.as_deref() != Some(fen.as_str()) {
            self.last_fen = Some(fen.clone());
            self.last_accept_at = Some(Instant::now());
            ev.push(ConnectEvent::BoardFen { fen });
        }
        self.last_grid = Some(grid);
        ev
    }
}

/// Minimized check; non-Windows always false.
pub fn window_is_minimized(hwnd: usize) -> bool {
    #[cfg(all(feature = "win32-capture", target_os = "windows"))]
    {
        win32::is_iconic(hwnd)
    }
    #[cfg(not(all(feature = "win32-capture", target_os = "windows")))]
    {
        let _ = hwnd;
        false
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
        s.stable_frames = 1;
        s.mintime_ms = 0;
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
        s.stable_frames = 1;
        s.mintime_ms = 0;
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
    fn stable_frames_skip_unstable() {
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
        s.stable_frames = 3;
        s.mintime_ms = 0;
        s.start().unwrap();
        assert!(!s
            .poll()
            .iter()
            .any(|e| matches!(e, ConnectEvent::BoardFen { .. })));
        assert!(!s
            .poll()
            .iter()
            .any(|e| matches!(e, ConnectEvent::BoardFen { .. })));
        assert!(s
            .poll()
            .iter()
            .any(|e| matches!(e, ConnectEvent::BoardFen { .. })));
    }

    #[test]
    fn dual_corner_geometry() {
        let a0 = (16u32, 9 * 32 + 16);
        let i9 = (8 * 32 + 16, 16);
        let geo = geometry_from_a0_i9(a0.0, a0.1, i9.0, i9.1).unwrap();
        assert_eq!(geo.cell_w, 32);
        assert_eq!(geo.cell_h, 32);
        assert_eq!(geo.origin_x, 0);
        assert_eq!(geo.origin_y, 0);
    }

    #[test]
    fn detect_targets_across_platforms() {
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
                title: "JJ象棋".into(),
                class_name: "Qt".into(),
                pid: 2,
                exe_name: "JJChess.exe".into(),
            },
        ];
        let hits = detect_connect_targets(&wins);
        assert!(hits.iter().any(|h| h.platform_id == "tiantian_pc"));
        assert!(hits.iter().any(|h| h.platform_id == "jj_pc"));
        assert_eq!(hits.len(), 2);
    }

    #[test]
    fn detect_targets_dedupes_hwnd_prefer_non_experimental() {
        let wins = vec![WindowInfo {
            hwnd: 9,
            title: "微信 - 天天象棋".into(),
            class_name: "WeChat".into(),
            pid: 9,
            exe_name: "WeChat.exe".into(),
        }];
        let hits = detect_connect_targets(&wins);
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].window.hwnd, 9);
        // Prefer non-experimental when title matches both mini + PC heuristics.
        assert!(!hits[0].experimental || hits[0].platform_id.contains("mini"));
    }

    #[test]
    fn infer_opening_start_and_one_move() {
        let start = starting_grid();
        let inf = infer_opening_from_grid(&start);
        assert_eq!(inf.kind, "start");
        let mut moved = start;
        moved[0][0] = '.';
        moved[0][1] = 'R';
        let inf2 = infer_opening_from_grid(&moved);
        assert_eq!(inf2.kind, "opponent_moved");
    }

    #[test]
    fn estimate_geometry_recovers_synthetic_start() {
        let geo = BoardGeometry {
            origin_x: 8,
            origin_y: 12,
            cell_w: 16,
            cell_h: 16,
        };
        let start = starting_grid();
        // Stamp unique levels per piece letter so SAD templates stay distinct.
        let mut levels = std::collections::BTreeMap::new();
        let mut next = 40u8;
        for ((_, _), p) in starting_piece_map() {
            levels.entry(p).or_insert_with(|| {
                let v = next;
                next = next.saturating_add(12);
                v
            });
        }
        let w = geo.origin_x + 9 * geo.cell_w + 16;
        let h = geo.origin_y + 10 * geo.cell_h + 16;
        let mut frame = GrayImage::new(w, h, 10);
        for rank in 0..10u8 {
            for file in 0..9u8 {
                let p = start[rank as usize][file as usize];
                if p == '.' {
                    continue;
                }
                let (cx, cy) = geo.cell_center(file, rank);
                let lv = *levels.get(&p).unwrap_or(&200);
                frame.stamp_rect(cx.saturating_sub(2), cy.saturating_sub(2), 5, 5, lv);
            }
        }
        let est = estimate_board_geometry(&frame, 16).expect("estimate");
        assert!((est.cell_w as i32 - 16).abs() <= 2, "cell_w={:?}", est);
        assert!((est.cell_h as i32 - 16).abs() <= 2, "cell_h={:?}", est);
        assert!(
            (est.origin_x as i32 - geo.origin_x as i32).abs() <= 4,
            "origin_x est={est:?} true={geo:?}"
        );
        assert!(
            (est.origin_y as i32 - geo.origin_y as i32).abs() <= 4,
            "origin_y est={est:?} true={geo:?}"
        );

        let mut session = ConnectSession::new(MockCapture { frame });
        let dir = std::env::temp_dir().join(format!("xq_auto_setup_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let result = session
            .auto_setup(&dir, "auto-test", "custom", 16, None)
            .expect("auto_setup");
        assert!(result.template_count >= 10);
        assert_eq!(result.health_level, "ok");
        let _ = std::fs::remove_dir_all(&dir);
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
