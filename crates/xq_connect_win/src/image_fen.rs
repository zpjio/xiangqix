//! Static board image → FEN via the same SAD classifier as live connect.

use std::io::Cursor;
use std::path::Path;

use image::ImageReader;

use crate::{classify_board, grid_to_fen, load_scheme_pack, BoardGeometry, GrayImage, Template};

/// Luma matching Win32 capture: `(r*30 + g*59 + b*11) / 100`.
pub fn rgba_to_luma(r: u8, g: u8, b: u8) -> u8 {
    ((u16::from(r) * 30 + u16::from(g) * 59 + u16::from(b) * 11) / 100) as u8
}

/// Decode PNG/JPEG bytes into an 8-bit grayscale frame.
pub fn decode_image_bytes(bytes: &[u8]) -> Result<GrayImage, String> {
    let reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| format!("无法识别图片格式：{e}"))?;
    let img = reader
        .decode()
        .map_err(|e| format!("无法解码图片：{e}"))?
        .to_rgba8();
    let (width, height) = img.dimensions();
    if width < 9 || height < 10 {
        return Err(format!("图片过小（{width}×{height}），无法作为棋盘"));
    }
    let mut pixels = Vec::with_capacity((width * height) as usize);
    for px in img.pixels() {
        pixels.push(rgba_to_luma(px[0], px[1], px[2]));
    }
    Ok(GrayImage {
        width,
        height,
        pixels,
    })
}

pub fn decode_image_path(path: &Path) -> Result<GrayImage, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("读取图片失败：{e}"))?;
    decode_image_bytes(&bytes)
}

/// Assume the image is a full-bleed 9×10 board (origin at top-left of a0 cell bottom-left orientation).
pub fn geometry_full_bleed(frame: &GrayImage) -> Result<BoardGeometry, String> {
    if frame.width < 9 || frame.height < 10 {
        return Err("图片尺寸不足以铺满 9×10 棋盘".into());
    }
    let cell_w = frame.width / 9;
    let cell_h = frame.height / 10;
    if cell_w == 0 || cell_h == 0 {
        return Err("推算格宽/格高失败".into());
    }
    // Keep board flush to top-left; leftover pixels on right/bottom are ignored.
    Ok(BoardGeometry {
        origin_x: 0,
        origin_y: 0,
        cell_w,
        cell_h,
    })
}

#[derive(Clone, Debug)]
pub struct ClassifyImageResult {
    pub fen: String,
    pub filled_cells: u32,
    pub geometry: BoardGeometry,
}

/// Classify a static frame with templates + geometry → FEN.
pub fn classify_static_image(
    frame: &GrayImage,
    templates: &[Template],
    geo: BoardGeometry,
    side_to_move: char,
    max_sad: u64,
) -> Result<ClassifyImageResult, String> {
    if side_to_move != 'w' && side_to_move != 'b' {
        return Err("side must be 'w' or 'b'".into());
    }
    if templates.is_empty() {
        return Err(
            "方案模板为空：请先在连线中对开局局面「采样模板」，或选用含 PGM 模板的方案目录".into(),
        );
    }
    let max_x = geo.origin_x + 8 * geo.cell_w + geo.cell_w;
    let max_y = geo.origin_y + 9 * geo.cell_h + geo.cell_h;
    if max_x > frame.width || max_y > frame.height {
        return Err(format!(
            "标定几何超出图片范围（图 {}×{}，需要至少 {}×{}）",
            frame.width, frame.height, max_x, max_y
        ));
    }
    let grid = classify_board(frame, &geo, templates, max_sad);
    let mut filled = 0u32;
    for rank in &grid {
        for &c in rank {
            if c != '.' {
                filled += 1;
            }
        }
    }
    if filled == 0 {
        return Err("未能识别任何棋子：请检查方案模板、标定原点/格宽，或换更清晰的棋盘截图".into());
    }
    Ok(ClassifyImageResult {
        fen: grid_to_fen(&grid, side_to_move),
        filled_cells: filled,
        geometry: geo,
    })
}

/// Resolve geometry: explicit → scheme pack → full-bleed inference.
pub fn resolve_geometry(
    frame: &GrayImage,
    explicit: Option<BoardGeometry>,
    scheme_geo: Option<BoardGeometry>,
) -> Result<BoardGeometry, String> {
    if let Some(g) = explicit {
        return Ok(g);
    }
    if let Some(g) = scheme_geo {
        return Ok(g);
    }
    geometry_full_bleed(frame)
}

/// Load scheme templates (+ optional geometry) from a directory with `manifest.json`.
pub fn load_templates_for_classify(
    scheme_dir: &Path,
) -> Result<(Vec<Template>, Option<BoardGeometry>), String> {
    let loaded = load_scheme_pack(scheme_dir)?;
    Ok((loaded.templates, loaded.geometry))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sample_templates_from_start;
    use image::{ImageBuffer, Rgba, RgbaImage};

    fn encode_gray_png(frame: &GrayImage) -> Vec<u8> {
        let mut img: RgbaImage = ImageBuffer::new(frame.width, frame.height);
        for y in 0..frame.height {
            for x in 0..frame.width {
                let v = frame.get(x, y).unwrap_or(0);
                img.put_pixel(x, y, Rgba([v, v, v, 255]));
            }
        }
        let mut buf = Vec::new();
        image::DynamicImage::ImageRgba8(img)
            .write_to(&mut Cursor::new(&mut buf), image::ImageFormat::Png)
            .expect("png encode");
        buf
    }

    #[test]
    fn decode_roundtrip_and_classify() {
        let mut frame = GrayImage::new(90, 100, 16);
        let geo = BoardGeometry {
            origin_x: 0,
            origin_y: 0,
            cell_w: 10,
            cell_h: 10,
        };
        // Stamp a bright rook patch at a0 and sample templates from a synthetic start-like frame.
        let (cx, cy) = geo.cell_center(0, 0);
        frame.stamp_rect(cx - 2, cy - 2, 5, 5, 220);
        // Also stamp other start squares lightly so sample_templates_from_start can crop.
        for ((f, r), _) in crate::starting_piece_map() {
            let (x, y) = geo.cell_center(f, r);
            if frame.get(x, y) == Some(16) {
                frame.stamp_rect(x.saturating_sub(1), y.saturating_sub(1), 3, 3, 180);
            }
        }
        let templates = sample_templates_from_start(&frame, &geo).expect("templates");
        assert!(!templates.is_empty());

        let png = encode_gray_png(&frame);
        let decoded = decode_image_bytes(&png).expect("decode");
        assert_eq!(decoded.width, 90);
        assert_eq!(decoded.height, 100);

        let result = classify_static_image(&decoded, &templates, geo, 'w', 500).expect("classify");
        assert!(result.filled_cells > 0);
        assert!(result.fen.contains('w'));
    }

    #[test]
    fn empty_templates_fail_clearly() {
        let frame = GrayImage::new(90, 100, 0);
        let geo = geometry_full_bleed(&frame).unwrap();
        let err = classify_static_image(&frame, &[], geo, 'w', 80).unwrap_err();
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
        assert_eq!(rgba_to_luma(255, 0, 0), 76); // 255*30/100
    }
}
