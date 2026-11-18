//! One-shot board classification from a static client screenshot (not HWND).

use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::platform::platform_by_id;
use crate::scheme::load_scheme_pack;
use crate::{classify_board_with_sad, grid_to_fen, BoardGeometry, GrayImage, Template};

/// Result of classifying a single screenshot.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct ClassifyImageResult {
    pub fen: String,
    pub piece_count: u32,
    pub empty_count: u32,
    /// Match confidence 0–100, or `None` when it cannot be derived reliably
    /// (e.g. no piece matched under `max_sad`). UI must not invent a number.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub confidence: Option<u8>,
    pub origin_x: u32,
    pub origin_y: u32,
    pub cell_w: u32,
    pub cell_h: u32,
}

/// SAD → confidence mapping (documented here and in docs/connect-parity.md):
/// every matched cell has a best-template SAD `s` with `0 <= s <= max_sad`.
/// Per-cell quality `q = 1 - s / max_sad ∈ (0, 1]`; the aggregate keeps the
/// *worst* matched cell, i.e. `confidence = round(100 * min(q))`, so a single
/// bad cell pulls the number down instead of being averaged away. With no
/// matched piece there is nothing to measure and the field stays `None`.
fn confidence_from_sads(grid: &[[char; 9]; 10], sads: &[[u64; 9]; 10], max_sad: u64) -> Option<u8> {
    if max_sad == 0 {
        return None;
    }
    let mut worst: Option<u64> = None;
    for (grid_row, sad_row) in grid.iter().zip(sads.iter()) {
        for (&piece, &sad) in grid_row.iter().zip(sad_row.iter()) {
            if piece != '.' && worst.map(|w| sad > w).unwrap_or(true) {
                worst = Some(sad);
            }
        }
    }
    let worst = worst?;
    let q = 1.0 - (worst as f64) / (max_sad as f64);
    Some((q * 100.0).round().clamp(0.0, 100.0) as u8)
}

/// Luma matching Win32 capture: `(r*30 + g*59 + b*11) / 100`.
pub fn rgba_to_luma(r: u8, g: u8, b: u8) -> u8 {
    ((u16::from(r) * 30 + u16::from(g) * 59 + u16::from(b) * 11) / 100) as u8
}

/// Decode PNG/JPEG/WebP/BMP bytes to 8-bit grayscale (same luma as Win32 capture).
pub fn gray_image_from_bytes(bytes: &[u8]) -> Result<GrayImage, String> {
    let img = image::load_from_memory(bytes).map_err(|e| {
        format!(
            "无法解码图片（支持 PNG/JPEG/WebP/BMP）：{e}。实体棋盘照片暂不支持，请使用客户端截图。"
        )
    })?;
    let rgb = img.to_rgb8();
    let (w, h) = rgb.dimensions();
    if w < 9 || h < 10 {
        return Err(format!("图片过小（{w}×{h}），无法作为棋盘"));
    }
    let mut pixels = Vec::with_capacity((w * h) as usize);
    for px in rgb.pixels() {
        pixels.push(rgba_to_luma(px[0], px[1], px[2]));
    }
    Ok(GrayImage {
        width: w,
        height: h,
        pixels,
    })
}

/// Alias kept for call sites that historically used `decode_image_*`.
pub fn decode_image_bytes(bytes: &[u8]) -> Result<GrayImage, String> {
    gray_image_from_bytes(bytes)
}

pub fn decode_image_path(path: &Path) -> Result<GrayImage, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("读取图片失败：{e}"))?;
    gray_image_from_bytes(&bytes)
}

/// Full-bleed 9×10 board flush to top-left (leftover pixels ignored).
pub fn geometry_full_bleed(frame: &GrayImage) -> Result<BoardGeometry, String> {
    if frame.width < 9 || frame.height < 10 {
        return Err("图片尺寸不足以铺满 9×10 棋盘".into());
    }
    let cell_w = frame.width / 9;
    let cell_h = frame.height / 10;
    if cell_w == 0 || cell_h == 0 {
        return Err("推算格宽/格高失败".into());
    }
    Ok(BoardGeometry {
        origin_x: 0,
        origin_y: 0,
        cell_w,
        cell_h,
    })
}

fn resolve_geometry(
    frame: &GrayImage,
    scheme_geo: Option<&BoardGeometry>,
    override_geo: Option<&BoardGeometry>,
    default_cell: u32,
) -> Result<BoardGeometry, String> {
    if let Some(g) = override_geo {
        if g.cell_w == 0 || g.cell_h == 0 {
            return Err("格宽无效".into());
        }
        return Ok(*g);
    }
    if let Some(g) = scheme_geo {
        if g.cell_w > 0 && g.cell_h > 0 {
            return Ok(*g);
        }
    }
    let cell = default_cell.max(8);
    // Assume image is roughly a board crop: fit 9×10 cells.
    let cell_fit_w = (frame.width / 9).max(8);
    let cell_fit_h = (frame.height / 10).max(8);
    let cell_w = cell.min(cell_fit_w);
    let cell_h = cell.min(cell_fit_h);
    let board_w = cell_w * 9;
    let board_h = cell_h * 10;
    let origin_x = frame.width.saturating_sub(board_w) / 2;
    let origin_y = frame.height.saturating_sub(board_h) / 2;
    Ok(BoardGeometry {
        origin_x,
        origin_y,
        cell_w,
        cell_h,
    })
}

/// Resolve explicit/scheme board geometry, or try auto-estimating the grid from the frame
/// before falling back to centered cell estimation.
pub fn resolve_or_estimate_geometry(
    frame: &GrayImage,
    scheme_geo: Option<&BoardGeometry>,
    override_geo: Option<&BoardGeometry>,
    default_cell: u32,
) -> Result<BoardGeometry, String> {
    if let Some(g) = override_geo {
        if g.cell_w == 0 || g.cell_h == 0 {
            return Err("格宽无效".into());
        }
        return Ok(*g);
    }
    if let Some(g) = scheme_geo {
        if g.cell_w > 0 && g.cell_h > 0 {
            return Ok(*g);
        }
    }
    if let Ok(estimated) = crate::estimate_board_geometry(frame, default_cell.max(12)) {
        return Ok(estimated);
    }
    resolve_geometry(frame, None, None, default_cell)
}

fn count_pieces(grid: &[[char; 9]; 10]) -> (u32, u32) {
    let mut pieces = 0u32;
    let mut empty = 0u32;
    for row in grid {
        for &c in row {
            if c == '.' {
                empty += 1;
            } else {
                pieces += 1;
            }
        }
    }
    (pieces, empty)
}

/// Classify a grayscale frame with already-loaded templates.
pub fn classify_gray_frame(
    frame: &GrayImage,
    templates: &[Template],
    geo: &BoardGeometry,
    side: char,
    max_sad: u64,
    min_pieces: u32,
) -> Result<ClassifyImageResult, String> {
    if templates.is_empty() {
        return Err(
            "方案无棋子模板：请先在连线面板对客户端开局采样模板，或换用已采样的方案。".into(),
        );
    }
    if side != 'w' && side != 'b' {
        return Err("side must be 'w' or 'b'".into());
    }
    let need_w = geo.origin_x + geo.cell_w * 9;
    let need_h = geo.origin_y + geo.cell_h * 10;
    if need_w > frame.width || need_h > frame.height {
        return Err(format!(
            "几何超出图片尺寸（需至少 {}×{}，图为 {}×{}）。请调整原点/格宽，或裁切到棋盘区域。",
            need_w, need_h, frame.width, frame.height
        ));
    }
    let (raw_grid, sads) = classify_board_with_sad(frame, geo, templates, max_sad);
    let (raw_piece_count, raw_empty_count) = count_pieces(&raw_grid);
    let (target_tw, target_th) = geo.sample_size();
    let has_scaled_template = templates.iter().any(|t| {
        t.image.width >= 7
            && t.image.height >= 7
            && (t.image.width != target_tw || t.image.height != target_th)
    });

    let (grid, piece_count, empty_count, confidence) =
        if raw_piece_count < min_pieces || has_scaled_template {
            let (adaptive_grid, adaptive_conf) =
                crate::classify_board_adaptive(frame, geo, templates, max_sad, 0.68);
            let (adaptive_count, adaptive_empty) = count_pieces(&adaptive_grid);
            if adaptive_count > raw_piece_count {
                (adaptive_grid, adaptive_count, adaptive_empty, adaptive_conf)
            } else {
                (
                    raw_grid,
                    raw_piece_count,
                    raw_empty_count,
                    confidence_from_sads(&raw_grid, &sads, max_sad),
                )
            }
        } else {
            (
                raw_grid,
                raw_piece_count,
                raw_empty_count,
                confidence_from_sads(&raw_grid, &sads, max_sad),
            )
        };

    if piece_count < min_pieces {
        return Err(format!(
            "识别到的棋子过少（{piece_count}）。请确认是天天/JJ 等客户端截图、已采样对应平台模板，并检查原点/格宽。实体棋盘照片暂不支持。"
        ));
    }
    let fen = grid_to_fen(&grid, side);
    Ok(ClassifyImageResult {
        fen,
        piece_count,
        empty_count,
        confidence,
        origin_x: geo.origin_x,
        origin_y: geo.origin_y,
        cell_w: geo.cell_w,
        cell_h: geo.cell_h,
    })
}

/// Load scheme for `platform_id` under `schemes_root` and classify an already-decoded gray frame.
pub fn classify_image_gray_with_scheme(
    frame: &GrayImage,
    schemes_root: &Path,
    platform_id: &str,
    side: char,
    geometry_override: Option<BoardGeometry>,
) -> Result<ClassifyImageResult, String> {
    let platform = platform_by_id(platform_id).ok_or_else(|| format!("未知平台：{platform_id}"))?;
    let dir = schemes_root.join(&platform.default_scheme_dir);
    if !dir.join("manifest.json").is_file() {
        return Err(format!("未找到方案目录 {}", dir.display()));
    }
    let loaded = load_scheme_pack(&dir)?;
    let default_cell = platform.default_cell.unwrap_or(32);
    let geo = resolve_or_estimate_geometry(
        frame,
        loaded.geometry.as_ref(),
        geometry_override.as_ref(),
        default_cell,
    )?;
    classify_gray_frame(frame, &loaded.templates, &geo, side, 80, 2)
}

/// Load scheme for `platform_id` under `schemes_root` and classify image bytes.
pub fn classify_image_bytes(
    bytes: &[u8],
    schemes_root: &Path,
    platform_id: &str,
    side: char,
    geometry_override: Option<BoardGeometry>,
) -> Result<ClassifyImageResult, String> {
    let frame = gray_image_from_bytes(bytes)?;
    classify_image_gray_with_scheme(&frame, schemes_root, platform_id, side, geometry_override)
}

/// Classify an image file on disk.
pub fn classify_image_path(
    path: &Path,
    schemes_root: &Path,
    platform_id: &str,
    side: char,
    geometry_override: Option<BoardGeometry>,
) -> Result<ClassifyImageResult, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("读取图片失败：{e}"))?;
    classify_image_bytes(&bytes, schemes_root, platform_id, side, geometry_override)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Template;
    use image::{ImageBuffer, Rgb, RgbImage};
    fn encode_png_gray(w: u32, h: u32, level: u8) -> Vec<u8> {
        let img: RgbImage = ImageBuffer::from_fn(w, h, |_, _| Rgb([level, level, level]));
        let mut buf = Vec::new();
        let enc = image::codecs::png::PngEncoder::new(&mut buf);
        use image::ImageEncoder;
        enc.write_image(img.as_raw(), w, h, image::ExtendedColorType::Rgb8)
            .unwrap();
        buf
    }

    #[test]
    fn gray_image_from_png_bytes() {
        let bytes = encode_png_gray(16, 20, 100);
        let g = gray_image_from_bytes(&bytes).unwrap();
        assert_eq!(g.width, 16);
        assert_eq!(g.height, 20);
        assert!(g.pixels.iter().all(|&p| p == 100));
    }

    #[test]
    fn classify_synthetic_frame_to_fen() {
        let geo = BoardGeometry {
            origin_x: 0,
            origin_y: 0,
            cell_w: 4,
            cell_h: 4,
        };
        let mut frame = GrayImage::new(36, 40, 0);
        let (cx, cy) = geo.cell_center(0, 0);
        frame.stamp_rect(cx - 1, cy - 1, 3, 3, 200);
        let tmpl = Template {
            id: "R".into(),
            piece: 'R',
            image: GrayImage::new(3, 3, 200),
        };
        let res = classify_gray_frame(&frame, &[tmpl], &geo, 'w', 10, 1).unwrap();
        assert!(res.fen.starts_with("9/9/9/9/9/9/9/9/9/R8 "));
        assert!(res.fen.contains(" w "));
        assert_eq!(res.piece_count, 1);
    }

    #[test]
    fn classify_rejects_few_pieces() {
        let geo = BoardGeometry {
            origin_x: 0,
            origin_y: 0,
            cell_w: 4,
            cell_h: 4,
        };
        let frame = GrayImage::new(36, 40, 0);
        let tmpl = Template {
            id: "R".into(),
            piece: 'R',
            image: GrayImage::new(3, 3, 200),
        };
        let err = classify_gray_frame(&frame, &[tmpl], &geo, 'w', 10, 2).unwrap_err();
        assert!(err.contains("过少") || err.contains("实体"));
    }

    #[test]
    fn empty_templates_fail_clearly() {
        let frame = GrayImage::new(90, 100, 0);
        let geo = geometry_full_bleed(&frame).unwrap();
        let err = classify_gray_frame(&frame, &[], &geo, 'w', 80, 1).unwrap_err();
        assert!(err.contains("模板"));
    }

    #[test]
    fn full_bleed_geometry() {
        let frame = GrayImage::new(288, 320, 0);
        let g = geometry_full_bleed(&frame).unwrap();
        assert_eq!(g.cell_w, 32);
        assert_eq!(g.cell_h, 32);
    }

    #[test]
    fn luma_matches_win32_weights() {
        assert_eq!(rgba_to_luma(100, 100, 100), 100);
        assert_eq!(rgba_to_luma(255, 0, 0), 76);
    }

    #[test]
    fn confidence_takes_worst_matched_cell() {
        let mut grid = [['.'; 9]; 10];
        let mut sads = [[0u64; 9]; 10];
        grid[3][4] = 'R';
        sads[3][4] = 20;
        grid[7][2] = 'r';
        sads[7][2] = 60;
        // max_sad 80 → worst cell 60/80 → q = 0.25 → 25 (not averaged to ~88).
        assert_eq!(confidence_from_sads(&grid, &sads, 80), Some(25));
        // Perfect match on one cell; the other cell (SAD 20) is still the worst.
        sads[7][2] = 0;
        assert_eq!(confidence_from_sads(&grid, &sads, 80), Some(75));
        assert_eq!(confidence_from_sads(&[['.'; 9]; 10], &sads, 80), None);
        assert_eq!(confidence_from_sads(&grid, &sads, 0), None);
    }

    #[test]
    fn classify_gray_frame_reports_sad_confidence() {
        let geo = BoardGeometry {
            origin_x: 0,
            origin_y: 0,
            cell_w: 4,
            cell_h: 4,
        };
        let mut frame = GrayImage::new(36, 40, 0);
        let (cx, cy) = geo.cell_center(0, 0);
        frame.stamp_rect(cx - 1, cy - 1, 3, 3, 200);
        let tmpl = Template {
            id: "R".into(),
            piece: 'R',
            image: GrayImage::new(3, 3, 200),
        };
        let res = classify_gray_frame(&frame, &[tmpl], &geo, 'w', 80, 1).unwrap();
        assert_eq!(res.confidence, Some(100));
    }
}
