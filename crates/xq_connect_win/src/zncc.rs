//! Multi-scale bilinear template resampling + Zero-Mean Normalized Cross-Correlation (ZNCC)
//! for robust board recognition across DPI scaling, brightness shifts, and UI shadows.

use crate::{match_sad, BoardGeometry, GrayImage, Template};

impl GrayImage {
    /// Center-aligned bilinear resize for scale-invariant template matching.
    pub fn resize_bilinear(&self, dst_w: u32, dst_h: u32) -> GrayImage {
        let out_w = dst_w.max(1);
        let out_h = dst_h.max(1);
        if self.width == 0 || self.height == 0 {
            return GrayImage::new(out_w, out_h, 0);
        }
        if self.width == out_w && self.height == out_h {
            return self.clone();
        }
        let mut pixels = Vec::with_capacity((out_w * out_h) as usize);
        let scale_x = self.width as f64 / out_w as f64;
        let scale_y = self.height as f64 / out_h as f64;
        let max_sx = (self.width - 1) as f64;
        let max_sy = (self.height - 1) as f64;

        for y in 0..out_h {
            let sy = ((y as f64 + 0.5) * scale_y - 0.5).clamp(0.0, max_sy);
            let y0 = sy.floor() as u32;
            let y1 = (y0 + 1).min(self.height - 1);
            let fy = sy - y0 as f64;
            for x in 0..out_w {
                let sx = ((x as f64 + 0.5) * scale_x - 0.5).clamp(0.0, max_sx);
                let x0 = sx.floor() as u32;
                let x1 = (x0 + 1).min(self.width - 1);
                let fx = sx - x0 as f64;

                let p00 = self.get(x0, y0).unwrap_or(0) as f64;
                let p10 = self.get(x1, y0).unwrap_or(0) as f64;
                let p01 = self.get(x0, y1).unwrap_or(0) as f64;
                let p11 = self.get(x1, y1).unwrap_or(0) as f64;

                let top = p00 * (1.0 - fx) + p10 * fx;
                let bot = p01 * (1.0 - fx) + p11 * fx;
                let v = top * (1.0 - fy) + bot * fy;
                pixels.push(v.round().clamp(0.0, 255.0) as u8);
            }
        }
        GrayImage {
            width: out_w,
            height: out_h,
            pixels,
        }
    }
}

pub fn patch_stddev(img: &GrayImage, at_x: u32, at_y: u32, w: u32, h: u32) -> Option<f64> {
    if w == 0 || h == 0 || at_x + w > img.width || at_y + h > img.height {
        return None;
    }
    let n = (w * h) as f64;
    let mut sum = 0.0f64;
    for y in at_y..at_y + h {
        for x in at_x..at_x + w {
            sum += img.get(x, y)? as f64;
        }
    }
    let mean = sum / n;
    let mut var = 0.0f64;
    for y in at_y..at_y + h {
        for x in at_x..at_x + w {
            let d = img.get(x, y)? as f64 - mean;
            var += d * d;
        }
    }
    Some((var / n).sqrt())
}

/// Zero-mean normalized cross-correlation in `[-1.0, 1.0]`.
/// Returns `None` if out of bounds or if either patch has near-zero variance.
pub fn match_zncc(hay: &GrayImage, needle: &GrayImage, at_x: u32, at_y: u32) -> Option<f64> {
    if needle.width == 0
        || needle.height == 0
        || at_x + needle.width > hay.width
        || at_y + needle.height > hay.height
    {
        return None;
    }
    let n = (needle.width * needle.height) as f64;
    let mut sum_i = 0.0f64;
    let mut sum_t = 0.0f64;
    for y in 0..needle.height {
        for x in 0..needle.width {
            sum_i += hay.get(at_x + x, at_y + y)? as f64;
            sum_t += needle.get(x, y)? as f64;
        }
    }
    let mean_i = sum_i / n;
    let mean_t = sum_t / n;

    let mut num = 0.0f64;
    let mut den_i = 0.0f64;
    let mut den_t = 0.0f64;
    for y in 0..needle.height {
        for x in 0..needle.width {
            let di = hay.get(at_x + x, at_y + y)? as f64 - mean_i;
            let dt = needle.get(x, y)? as f64 - mean_t;
            num += di * dt;
            den_i += di * di;
            den_t += dt * dt;
        }
    }
    if den_i <= 1e-6 || den_t <= 1e-6 {
        return None;
    }
    Some((num / (den_i * den_t).sqrt()).clamp(-1.0, 1.0))
}

struct PreparedTemplate {
    piece: char,
    image: GrayImage,
    stddev: f64,
    zero_mean: Vec<f64>,
    inv_norm: f64,
}

fn prepare_templates(templates: &[Template], geo: &BoardGeometry) -> Vec<PreparedTemplate> {
    let (target_tw, target_th) = geo.sample_size();
    templates
        .iter()
        .map(|tmpl| {
            let adapted = if tmpl.image.width >= 7
                && tmpl.image.height >= 7
                && (tmpl.image.width != target_tw || tmpl.image.height != target_th)
            {
                tmpl.image.resize_bilinear(target_tw, target_th)
            } else {
                tmpl.image.clone()
            };
            let n = adapted.pixels.len().max(1) as f64;
            let mean = adapted.pixels.iter().map(|&p| p as f64).sum::<f64>() / n;
            let mut zero_mean = Vec::with_capacity(adapted.pixels.len());
            let mut sum_sq = 0.0f64;
            for &p in &adapted.pixels {
                let d = p as f64 - mean;
                zero_mean.push(d);
                sum_sq += d * d;
            }
            let stddev = (sum_sq / n).sqrt();
            let inv_norm = if sum_sq > 1e-6 {
                1.0 / sum_sq.sqrt()
            } else {
                0.0
            };
            PreparedTemplate {
                piece: tmpl.piece,
                image: adapted,
                stddev,
                zero_mean,
                inv_norm,
            }
        })
        .collect()
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct PatchKey {
    x: u32,
    y: u32,
    w: u32,
    h: u32,
}

struct PatchStats {
    diffs: Vec<f64>,
    stddev: f64,
    sum_sq: f64,
}

fn extract_patch_stats(
    frame: &GrayImage,
    at_x: u32,
    at_y: u32,
    w: u32,
    h: u32,
) -> Option<PatchStats> {
    if w == 0 || h == 0 || at_x + w > frame.width || at_y + h > frame.height {
        return None;
    }
    let count = (w * h) as usize;
    let mut sum = 0.0f64;
    for y in at_y..at_y + h {
        let row_start = (y * frame.width + at_x) as usize;
        for &px in &frame.pixels[row_start..row_start + w as usize] {
            sum += px as f64;
        }
    }
    let mean = sum / count as f64;
    let mut diffs = Vec::with_capacity(count);
    let mut sum_sq = 0.0f64;
    for y in at_y..at_y + h {
        let row_start = (y * frame.width + at_x) as usize;
        for &px in &frame.pixels[row_start..row_start + w as usize] {
            let d = px as f64 - mean;
            diffs.push(d);
            sum_sq += d * d;
        }
    }
    let stddev = (sum_sq / count as f64).sqrt();
    Some(PatchStats {
        diffs,
        stddev,
        sum_sq,
    })
}

fn fast_zncc_and_mad(
    frame: &GrayImage,
    at_x: u32,
    at_y: u32,
    patch_diffs: &[f64],
    patch_den: f64,
    tmpl: &PreparedTemplate,
) -> (f64, f64) {
    let w = tmpl.image.width as usize;
    let h = tmpl.image.height as usize;
    let mut dot = 0.0f64;
    let mut sad = 0u64;
    for y in 0..h {
        let f_row = ((at_y as usize + y) * frame.width as usize) + at_x as usize;
        let t_row = y * w;
        for x in 0..w {
            dot += patch_diffs[t_row + x] * tmpl.zero_mean[t_row + x];
            sad += frame.pixels[f_row + x].abs_diff(tmpl.image.pixels[t_row + x]) as u64;
        }
    }
    let zncc = (dot * patch_den * tmpl.inv_norm).clamp(-1.0, 1.0);
    let mad = sad as f64 / (w * h).max(1) as f64;
    (zncc, mad)
}

/// Multi-scale ZNCC + legacy flat-template SAD hybrid classifier.
/// Returns `(grid, confidence)` where `confidence` is derived from the worst matched cell.
pub fn classify_board_adaptive(
    frame: &GrayImage,
    geo: &BoardGeometry,
    templates: &[Template],
    max_sad: u64,
    min_zncc: f64,
) -> ([[char; 9]; 10], Option<u8>) {
    let prepared = prepare_templates(templates, geo);
    let mut grid = [['.'; 9]; 10];
    let mut worst_quality: Option<f64> = None;

    for rank in 0..10u8 {
        for file in 0..9u8 {
            let (cx, cy) = geo.cell_center(file, rank);
            let mut best_score = f64::NEG_INFINITY;
            let mut best_piece: Option<char> = None;
            let mut best_quality: f64 = 0.0;

            let mut cached_stats: Option<(PatchKey, Option<PatchStats>)> = None;

            for tmpl in &prepared {
                let tw = tmpl.image.width;
                let th = tmpl.image.height;
                let base_x = cx.saturating_sub(tw / 2);
                let base_y = cy.saturating_sub(th / 2);

                if tmpl.stddev < 1.0 {
                    if let Some(sad) = match_sad(frame, &tmpl.image, base_x, base_y) {
                        if sad <= max_sad && max_sad > 0 {
                            let q = 1.0 - (sad as f64) / (max_sad as f64);
                            if q > best_score {
                                best_score = q;
                                best_piece = Some(tmpl.piece);
                                best_quality = q;
                            }
                        }
                    }
                    continue;
                }

                let key = PatchKey {
                    x: base_x,
                    y: base_y,
                    w: tw,
                    h: th,
                };
                let base_stats = match &cached_stats {
                    Some((k, s)) if *k == key => s.as_ref(),
                    _ => {
                        let s = extract_patch_stats(frame, base_x, base_y, tw, th);
                        cached_stats = Some((key, s));
                        cached_stats.as_ref().and_then(|(_, opt)| opt.as_ref())
                    }
                };
                let Some(stats) = base_stats else {
                    continue;
                };
                if stats.stddev < 2.5 || stats.sum_sq <= 1e-6 {
                    continue;
                }

                let (mut local_best_zncc, mut local_best_mad) = fast_zncc_and_mad(
                    frame,
                    base_x,
                    base_y,
                    &stats.diffs,
                    1.0 / stats.sum_sq.sqrt(),
                    tmpl,
                );

                if local_best_zncc < min_zncc && tw >= 9 && th >= 9 {
                    for &(dx, dy) in &[(-1i32, 0i32), (1, 0), (0, -1), (0, 1)] {
                        let ax = (base_x as i32 + dx).max(0) as u32;
                        let ay = (base_y as i32 + dy).max(0) as u32;
                        let Some(offset_stats) = extract_patch_stats(frame, ax, ay, tw, th) else {
                            continue;
                        };
                        if offset_stats.stddev < 2.5 || offset_stats.sum_sq <= 1e-6 {
                            continue;
                        }
                        let (z, m) = fast_zncc_and_mad(
                            frame,
                            ax,
                            ay,
                            &offset_stats.diffs,
                            1.0 / offset_stats.sum_sq.sqrt(),
                            tmpl,
                        );
                        if z > local_best_zncc {
                            local_best_zncc = z;
                            local_best_mad = m;
                        }
                    }
                }

                if local_best_zncc >= min_zncc {
                    let score = local_best_zncc - 0.04 * (local_best_mad / 255.0);
                    if score > best_score {
                        best_score = score;
                        best_piece = Some(tmpl.piece);
                        best_quality = local_best_zncc.clamp(0.0, 1.0);
                    }
                }
            }

            if let Some(piece) = best_piece {
                grid[rank as usize][file as usize] = piece;
                worst_quality = Some(match worst_quality {
                    Some(w) => w.min(best_quality),
                    None => best_quality,
                });
            }
        }
    }

    let confidence = worst_quality.map(|q| (q * 100.0).round().clamp(0.0, 100.0) as u8);
    (grid, confidence)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::diff_grids_to_uci;

    const PIECE_KINDS: [char; 14] = [
        'K', 'A', 'B', 'N', 'R', 'C', 'P', 'k', 'a', 'b', 'n', 'r', 'c', 'p',
    ];

    /// Unique 7x7 spatial glyph pattern per piece type so ZNCC distinguishes shapes cleanly.
    fn glyph_bit(piece: char, gx: usize, gy: usize) -> bool {
        let on_border = gx == 0 || gx == 6 || gy == 0 || gy == 6;
        let on_inner = gx == 1 || gx == 5 || gy == 1 || gy == 5;
        let diag_main = gx == gy;
        let diag_anti = gx + gy == 6;
        let mid_cross = gx == 3 || gy == 3;
        match piece {
            'K' => on_border || mid_cross,
            'A' => on_border || diag_main || diag_anti,
            'B' => diag_main || diag_anti || (gx == 3 && gy == 1),
            'N' => gx == 1 || gx == 5 || (gy == gx && (1..=5).contains(&gx)),
            'R' => on_inner || (gy == 3 && (2..=4).contains(&gx)),
            'C' => on_border && gx != 6,
            'P' => gx == 3 || gy == 2 || (gy == 1 && (2..=4).contains(&gx)),
            'k' => (mid_cross && !(gx == 3 && gy == 3)) || (gx == 0 && gy == 0),
            'a' => diag_main || (gx == 1 && gy == 5) || (gx == 5 && gy == 1),
            'b' => diag_anti || gy == 0 || gy == 6,
            'n' => gy == 1 || gy == 5 || (gx + gy == 6),
            'r' => gx == 1 || gy == 1 || (gx == 5 && gy <= 3) || (gy == 3 && (1..=5).contains(&gx)),
            'c' => on_inner && gy != 5,
            'p' => ((2..=4).contains(&gx) && (2..=4).contains(&gy)) || gy == 5,
            _ => false,
        }
    }

    fn render_piece_cell(
        frame: &mut GrayImage,
        cx: u32,
        cy: u32,
        cell_size: u32,
        piece: char,
        bg: u8,
        fg: u8,
    ) {
        let patch_side = ((cell_size * 3 / 4).max(7)) | 1;
        let x0 = cx.saturating_sub(patch_side / 2);
        let y0 = cy.saturating_sub(patch_side / 2);
        for py in 0..patch_side {
            let gy = ((py * 7) / patch_side).min(6) as usize;
            for px in 0..patch_side {
                let gx = ((px * 7) / patch_side).min(6) as usize;
                let v = if glyph_bit(piece, gx, gy) { fg } else { bg };
                frame.set(x0 + px, y0 + py, v);
            }
        }
    }

    fn render_board(grid: &[[char; 9]; 10], geo: &BoardGeometry, bg: u8, fg: u8) -> GrayImage {
        let w = geo.origin_x + 9 * geo.cell_w + geo.origin_x;
        let h = geo.origin_y + 10 * geo.cell_h + geo.origin_y;
        let mut frame = GrayImage::new(w, h, bg);
        for rank in 0..10u8 {
            for file in 0..9u8 {
                let piece = grid[rank as usize][file as usize];
                if piece == '.' {
                    continue;
                }
                let (cx, cy) = geo.cell_center(file, rank);
                render_piece_cell(&mut frame, cx, cy, geo.cell_w, piece, bg, fg);
            }
        }
        frame
    }

    #[test]
    fn synthetic_scaled_and_shaded_twenty_move_gate() {
        // 1. Sample 14 piece templates at 100% DPI (cell = 32, bright palette).
        let geo_100 = BoardGeometry {
            origin_x: 16,
            origin_y: 16,
            cell_w: 32,
            cell_h: 32,
        };
        let mut sample_grid = [['.'; 9]; 10];
        for (idx, &piece) in PIECE_KINDS.iter().enumerate() {
            sample_grid[idx / 9][idx % 9] = piece;
        }
        let sample_frame = render_board(&sample_grid, &geo_100, 210, 60);
        let (tw, th) = geo_100.sample_size();
        let templates: Vec<Template> = PIECE_KINDS
            .iter()
            .enumerate()
            .map(|(idx, &piece)| {
                let (cx, cy) = geo_100.cell_center((idx % 9) as u8, (idx / 9) as u8);
                let img = sample_frame
                    .crop(cx - tw / 2, cy - th / 2, tw, th)
                    .expect("crop 100% template");
                Template {
                    id: piece.to_string(),
                    piece,
                    image: img,
                }
            })
            .collect();

        // 2. Evaluate 20 consecutive moves at 150% DPI (cell = 48) AND 40% brightness darkening.
        let geo_150 = BoardGeometry {
            origin_x: 24,
            origin_y: 24,
            cell_w: 48,
            cell_h: 48,
        };
        let dark_bg = ((210u16 * 60) / 100 + 12) as u8;
        let dark_fg = ((60u16 * 60) / 100 + 12) as u8;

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

        let mut prev_grid = [['.'; 9]; 10];
        prev_grid[0][0] = 'R';
        prev_grid[9][4] = 'k';
        prev_grid[1][4] = 'K';

        let mut ok = 0u32;
        for i in 0..20 {
            let (ff, fr) = path[i];
            let (tf, tr) = path[i + 1];
            let mut next = [['.'; 9]; 10];
            next[tr as usize][tf as usize] = 'R';
            next[9][4] = 'k';
            next[1][4] = 'K';
            let expected_uci =
                format!("{}{}{}{}", (b'a' + ff) as char, fr, (b'a' + tf) as char, tr);

            let frame = render_board(&next, &geo_150, dark_bg, dark_fg);
            let (classified, conf) =
                classify_board_adaptive(&frame, &geo_150, &templates, 80, 0.68);
            assert!(conf.unwrap_or(0) >= 80, "move {i} low confidence {conf:?}");
            let board_ok = classified == next;
            let uci_ok = diff_grids_to_uci(&prev_grid, &classified).as_deref()
                == Some(expected_uci.as_str());
            if board_ok && uci_ok {
                ok += 1;
            }
            prev_grid = classified;
        }
        assert!(
            ok >= 19,
            "150% scaled + 40% darkened 20-move gate got {ok}/20 (< 95%)"
        );
    }
}
