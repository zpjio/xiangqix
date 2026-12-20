use serde::{Deserialize, Serialize};

use crate::geometry::BoardGeometry;
use crate::image::{GrayImage, RgbaFrame};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LocateResult {
    pub geometry: BoardGeometry,
    pub score: f32,
    pub bounds: Rect,
}

#[derive(Clone, Copy, Debug)]
struct Comb1D {
    origin: f64,
    pitch: f64,
    score: f64,
}

/// Non-AI grid detector using Sobel edges + 1D comb-filter candidate search + 2D grid verification.
pub struct BoardLocator;

impl BoardLocator {
    pub fn locate(frame: &RgbaFrame) -> Option<LocateResult> {
        let gray = frame.to_gray();
        Self::locate_gray(&gray)
    }

    pub fn locate_gray(gray: &GrayImage) -> Option<LocateResult> {
        if gray.width < 90 || gray.height < 100 {
            return None;
        }
        let max_dim = gray.width.max(gray.height);
        let stride = if max_dim > 1600 {
            3
        } else if max_dim > 900 {
            2
        } else {
            1
        };
        let work = gray.downsample_stride(stride);
        let coarse = locate_on_gray(&work, None)?;

        let s = stride as f64;
        let geom = if stride > 1 {
            let x0 = coarse.geometry.h_img_from_board.0[0][2] * s;
            let y0 = coarse.geometry.h_img_from_board.0[1][2] * s;
            let dx = coarse.geometry.cell_pitch_x * s;
            let dy = coarse.geometry.cell_pitch_y * s;
            refine_on_full(gray, x0, y0, dx, dy)
                .unwrap_or_else(|| BoardGeometry::from_affine(x0, y0, dx, dy))
        } else {
            coarse.geometry
        };

        let bounds = geom.outer_bounds(gray.width, gray.height);
        Some(LocateResult {
            geometry: geom,
            score: coarse.score,
            bounds,
        })
    }
}

/// Compute centered thin-line ridge energy `(vx, hy)` that peaks at the center of 1–5px lines.
fn line_ridge_xy(gray: &GrayImage) -> (Vec<u16>, Vec<u16>) {
    let w = gray.width as usize;
    let h = gray.height as usize;
    let mut vx = vec![0u16; w * h];
    let mut hy = vec![0u16; w * h];
    if w < 7 || h < 7 {
        return (vx, hy);
    }
    for y in 3..h - 3 {
        let row = y * w;
        for x in 3..w - 3 {
            let c = gray.data[row + x] as i32;
            let r_x2 = (2 * c - gray.data[row + x - 2] as i32 - gray.data[row + x + 2] as i32)
                .unsigned_abs();
            let r_x3 = (2 * c - gray.data[row + x - 3] as i32 - gray.data[row + x + 3] as i32)
                .unsigned_abs();
            vx[row + x] = ((r_x2 + r_x3) / 2) as u16;

            let r_y2 =
                (2 * c - gray.data[(y - 2) * w + x] as i32 - gray.data[(y + 2) * w + x] as i32)
                    .unsigned_abs();
            let r_y3 =
                (2 * c - gray.data[(y - 3) * w + x] as i32 - gray.data[(y + 3) * w + x] as i32)
                    .unsigned_abs();
            hy[row + x] = ((r_y2 + r_y3) / 2) as u16;
        }
    }
    (vx, hy)
}

fn locate_on_gray(gray: &GrayImage, pitch_hint: Option<(f64, f64)>) -> Option<LocateResult> {
    let w = gray.width as usize;
    let h = gray.height as usize;
    if w < 64 || h < 72 {
        return None;
    }
    let (gx, gy) = line_ridge_xy(gray);

    let mut v_proj = vec![0.0f64; w];
    let mut h_proj = vec![0.0f64; h];
    for (y, h_slot) in h_proj.iter_mut().enumerate().take(h - 1).skip(1) {
        let row = y * w;
        let mut row_sum = 0.0f64;
        for (x, v_slot) in v_proj.iter_mut().enumerate().take(w - 1).skip(1) {
            let idx = row + x;
            *v_slot += gx[idx] as f64;
            row_sum += gy[idx] as f64;
        }
        *h_slot = row_sum;
    }

    let v_smooth = smooth_1d(&v_proj);
    let h_smooth = smooth_1d(&h_proj);

    let (min_dx, max_dx, min_dy, max_dy) = if let Some((hx, hy)) = pitch_hint {
        (
            (hx * 0.85).max(10.0),
            (hx * 1.15).min((w as f64 - 4.0) / 8.0),
            (hy * 0.85).max(10.0),
            (hy * 1.15).min((h as f64 - 4.0) / 9.0),
        )
    } else {
        (
            12.0f64.max(w as f64 / 45.0),
            (w as f64 - 4.0) / 8.0,
            12.0f64.max(h as f64 / 50.0),
            (h as f64 - 4.0) / 9.0,
        )
    };

    let col_combs = top_combs(&v_smooth, 9, min_dx, max_dx, 10);
    let row_combs = top_combs(&h_smooth, 10, min_dy, max_dy, 10);
    if col_combs.is_empty() || row_combs.is_empty() {
        return None;
    }

    let mut best_score = 0.0f64;
    let mut best_params: Option<(f64, f64, f64, f64)> = None;

    for rc in &row_combs {
        for cc in &col_combs {
            let ratio = rc.pitch / cc.pitch;
            if !(0.82..=1.24).contains(&ratio) {
                continue;
            }
            let s2d = score_2d_grid(w, h, &gx, &gy, cc.origin, rc.origin, cc.pitch, rc.pitch);
            let aspect_bonus = 1.0 - ((ratio - 1.0).abs() * 0.35).min(0.25);
            let total = s2d * aspect_bonus;
            if total > best_score {
                best_score = total;
                best_params = Some((cc.origin, rc.origin, cc.pitch, rc.pitch));
            }
        }
    }

    let (x0, y0, dx, dy) = best_params?;
    if best_score < 22.0 {
        return None;
    }

    let refined = refine_coords(w, h, &gx, &gy, x0, y0, dx, dy);
    let mut geom = BoardGeometry::from_affine(refined.0, refined.1, refined.2, refined.3);
    if pitch_hint.is_none() {
        let (col_off, row_off) =
            refine_line_offsets(w, h, &gx, &gy, refined.0, refined.1, refined.2, refined.3);
        geom.col_x_offsets = col_off;
        geom.row_y_offsets = row_off;
    }
    let bounds = geom.outer_bounds(gray.width, gray.height);
    Some(LocateResult {
        geometry: geom,
        score: best_score as f32,
        bounds,
    })
}

fn refine_on_full(gray: &GrayImage, x0: f64, y0: f64, dx: f64, dy: f64) -> Option<BoardGeometry> {
    let pad_x = (dx * 0.9) as u32;
    let pad_y = (dy * 0.9) as u32;
    let rx0 = (x0.round() as i64 - pad_x as i64).max(0) as u32;
    let ry0 = (y0.round() as i64 - pad_y as i64).max(0) as u32;
    let rx1 = ((x0 + 8.0 * dx).round() as u32 + pad_x).min(gray.width);
    let ry1 = ((y0 + 9.0 * dy).round() as u32 + pad_y).min(gray.height);
    let rw = rx1.saturating_sub(rx0);
    let rh = ry1.saturating_sub(ry0);
    if rw < 64 || rh < 72 {
        return None;
    }
    let roi = gray.crop(rx0, ry0, rw, rh);
    let (gx, gy) = line_ridge_xy(&roi);
    let local = refine_coords(
        rw as usize,
        rh as usize,
        &gx,
        &gy,
        x0 - rx0 as f64,
        y0 - ry0 as f64,
        dx,
        dy,
    );
    let (col_off, row_off) = refine_line_offsets(
        rw as usize,
        rh as usize,
        &gx,
        &gy,
        local.0,
        local.1,
        local.2,
        local.3,
    );
    let mut geom =
        BoardGeometry::from_affine(local.0 + rx0 as f64, local.1 + ry0 as f64, local.2, local.3);
    geom.col_x_offsets = col_off;
    geom.row_y_offsets = row_off;
    Some(geom)
}

type AxisOffsets = (Option<Box<[f64; 9]>>, Option<Box<[f64; 10]>>);

#[allow(clippy::too_many_arguments)]
fn refine_line_offsets(
    w: usize,
    h: usize,
    gx: &[u16],
    gy: &[u16],
    x0: f64,
    y0: f64,
    dx: f64,
    dy: f64,
) -> AxisOffsets {
    let x_start = (x0.round() as usize).clamp(1, w.saturating_sub(2));
    let x_end = ((x0 + 8.0 * dx).round() as usize).clamp(x_start, w.saturating_sub(2));
    let y_start = (y0.round() as usize).clamp(1, h.saturating_sub(2));
    let y_end = ((y0 + 9.0 * dy).round() as usize).clamp(y_start, h.saturating_sub(2));
    let step_x = ((dx * 8.0) / 72.0).max(1.0) as usize;
    let step_y = ((dy * 4.0) / 36.0).max(1.0) as usize;

    let max_shift_y = (dy * 0.065).round().clamp(1.0, 14.0) as i32;
    let mut row_off = [0.0f64; 10];
    let mut max_row_abs = 0.0f64;
    for (r, slot) in row_off.iter_mut().enumerate() {
        let base_y = y0 + r as f64 * dy;
        let eval_row = |cy: i32| -> f64 {
            if cy < 1 || cy >= h as i32 - 1 {
                return -1.0;
            }
            let py = cy as usize;
            let mut sum = 0.0;
            let mut x = x_start;
            while x <= x_end {
                sum += 0.5 * gy[py * w + x] as f64
                    + 0.25 * gy[(py - 1) * w + x] as f64
                    + 0.25 * gy[(py + 1) * w + x] as f64;
                x += step_x;
            }
            sum
        };
        let base_e = eval_row(base_y.round() as i32);
        let mut best_d = 0;
        let mut best_e = base_e;
        for d in -max_shift_y..=max_shift_y {
            if d == 0 {
                continue;
            }
            let e = eval_row(base_y.round() as i32 + d);
            if e > best_e && e >= base_e * 1.03 {
                best_e = e;
                best_d = d;
            }
        }
        *slot = best_d as f64;
        max_row_abs = max_row_abs.max((*slot).abs());
    }

    let max_shift_x = (dx * 0.065).round().clamp(1.0, 14.0) as i32;
    let y_river_top = (y0 + 4.15 * dy).round() as usize;
    let y_river_bot = (y0 + 4.85 * dy).round() as usize;
    let mut col_off = [0.0f64; 9];
    let mut max_col_abs = 0.0f64;
    for (f, slot) in col_off.iter_mut().enumerate() {
        let base_x = x0 + f as f64 * dx;
        let eval_col = |cx: i32| -> f64 {
            if cx < 1 || cx >= w as i32 - 1 {
                return -1.0;
            }
            let px = cx as usize;
            let mut sum = 0.0;
            let mut y = y_start;
            while y <= y_end {
                if !(y > y_river_top && y < y_river_bot && (1..=7).contains(&f)) {
                    sum += 0.5 * gx[y * w + px] as f64
                        + 0.25 * gx[y * w + px - 1] as f64
                        + 0.25 * gx[y * w + px + 1] as f64;
                }
                y += step_y;
            }
            sum
        };
        let base_e = eval_col(base_x.round() as i32);
        let mut best_d = 0;
        let mut best_e = base_e;
        for d in -max_shift_x..=max_shift_x {
            if d == 0 {
                continue;
            }
            let e = eval_col(base_x.round() as i32 + d);
            if e > best_e && e >= base_e * 1.03 {
                best_e = e;
                best_d = d;
            }
        }
        *slot = best_d as f64;
        max_col_abs = max_col_abs.max((*slot).abs());
    }

    (
        (max_col_abs >= 0.75).then(|| Box::new(col_off)),
        (max_row_abs >= 0.75).then(|| Box::new(row_off)),
    )
}

#[allow(clippy::too_many_arguments)]
fn refine_coords(
    w: usize,
    h: usize,
    gx: &[u16],
    gy: &[u16],
    mut x0: f64,
    mut y0: f64,
    mut dx: f64,
    mut dy: f64,
) -> (f64, f64, f64, f64) {
    let mut best = score_2d_grid(w, h, gx, gy, x0, y0, dx, dy);
    for (o_step, p_step) in [(2.0f64, 0.5f64), (1.0, 0.25), (0.35, 0.1)] {
        for ix in -3..=3 {
            let cx = x0 + ix as f64 * o_step;
            for idx_step in -3..=3 {
                let cdx = dx + idx_step as f64 * p_step;
                if cdx < 8.0 {
                    continue;
                }
                let s = score_2d_grid(w, h, gx, gy, cx, y0, cdx, dy);
                if s > best {
                    best = s;
                    x0 = cx;
                    dx = cdx;
                }
            }
        }
        for iy in -3..=3 {
            let cy = y0 + iy as f64 * o_step;
            for idy_step in -3..=3 {
                let cdy = dy + idy_step as f64 * p_step;
                if cdy < 8.0 {
                    continue;
                }
                let s = score_2d_grid(w, h, gx, gy, x0, cy, dx, cdy);
                if s > best {
                    best = s;
                    y0 = cy;
                    dy = cdy;
                }
            }
        }
    }
    (x0, y0, dx, dy)
}

fn smooth_1d(arr: &[f64]) -> Vec<f64> {
    if arr.len() < 3 {
        return arr.to_vec();
    }
    let mut out = vec![0.0; arr.len()];
    out[0] = arr[0];
    out[arr.len() - 1] = arr[arr.len() - 1];
    for i in 1..arr.len() - 1 {
        out[i] = 0.25 * arr[i - 1] + 0.5 * arr[i] + 0.25 * arr[i + 1];
    }
    out
}

fn top_combs(
    proj: &[f64],
    count: usize,
    min_pitch: f64,
    max_pitch: f64,
    keep: usize,
) -> Vec<Comb1D> {
    let mut best: Vec<Comb1D> = Vec::new();
    let len = proj.len();
    let n_lines = count as f64;
    let p_start = min_pitch.max(10.0);
    let p_end = max_pitch.min((len as f64 - 2.0) / (n_lines - 1.0));
    if p_end < p_start {
        return best;
    }

    let step_p = 0.5f64;
    let mut p = p_start;
    while p <= p_end + 1e-6 {
        let span = p * (n_lines - 1.0);
        let max_origin = (len as f64 - 2.0 - span).floor() as i32;
        if max_origin >= 1 {
            let step_o = if max_origin > 500 { 2 } else { 1 };
            let mut o = 1usize;
            while o <= max_origin as usize {
                let mut line_sum = 0.0;
                let mut min_peak = f64::INFINITY;
                for k in 0..count {
                    let pos = (o as f64 + k as f64 * p).round() as usize;
                    let pk = proj[pos]
                        .max(proj[pos.saturating_sub(1)])
                        .max(proj[(pos + 1).min(len - 1)]);
                    line_sum += pk;
                    if pk < min_peak {
                        min_peak = pk;
                    }
                }
                let mut gap_sum = 0.0;
                for k in 0..count - 1 {
                    let pos = (o as f64 + (k as f64 + 0.5) * p).round() as usize;
                    gap_sum += proj[pos];
                }
                let line_avg = line_sum / count as f64;
                let gap_avg = gap_sum / (count - 1) as f64;
                // Contrast above off-grid baseline, balanced with weakest line support
                let score = (line_avg - gap_avg * 0.7) * 0.7 + min_peak * 0.3;
                if score > 0.0 {
                    insert_dedup_comb(
                        &mut best,
                        Comb1D {
                            origin: o as f64,
                            pitch: p,
                            score,
                        },
                        keep,
                    );
                }
                o += step_o;
            }
        }
        p += step_p;
    }
    best
}

fn insert_dedup_comb(list: &mut Vec<Comb1D>, cand: Comb1D, keep: usize) {
    for existing in list.iter_mut() {
        if (existing.origin - cand.origin).abs() < 4.0 && (existing.pitch - cand.pitch).abs() < 2.5
        {
            if cand.score > existing.score {
                *existing = cand;
            }
            list.sort_by(|a, b| b.score.total_cmp(&a.score));
            return;
        }
    }
    list.push(cand);
    list.sort_by(|a, b| b.score.total_cmp(&a.score));
    if list.len() > keep {
        list.truncate(keep);
    }
}

#[allow(clippy::too_many_arguments)]
fn score_2d_grid(
    w: usize,
    h: usize,
    gx: &[u16],
    gy: &[u16],
    x0: f64,
    y0: f64,
    dx: f64,
    dy: f64,
) -> f64 {
    let x_end = (x0 + 8.0 * dx).round() as i32;
    let y_end = (y0 + 9.0 * dy).round() as i32;
    let x_start = x0.round() as i32;
    let y_start = y0.round() as i32;
    if x_start < 1 || y_start < 1 || x_end >= w as i32 - 1 || y_end >= h as i32 - 1 {
        return 0.0;
    }

    let sample_step_x = ((dx * 8.0) / 72.0).max(1.0) as usize;
    let sample_step_y = ((dy * 4.0) / 36.0).max(1.0) as usize;

    // 10 horizontal lines vs 9 mid-row gaps
    let mut h_line_vals = 0.0;
    let mut h_line_cnt = 0usize;
    for r in 0..10 {
        let py = (y0 + r as f64 * dy).round() as usize;
        let mut x = x_start as usize;
        while x <= x_end as usize {
            let m = 0.5 * gy[py * w + x] as f64
                + 0.25 * gy[(py.saturating_sub(1)) * w + x] as f64
                + 0.25 * gy[(py + 1).min(h - 1) * w + x] as f64;
            h_line_vals += m;
            h_line_cnt += 1;
            x += sample_step_x;
        }
    }
    let h_line_avg = h_line_vals / h_line_cnt.max(1) as f64;

    let mut h_gap_vals = 0.0;
    let mut h_gap_cnt = 0usize;
    for r in 0..9 {
        let py = (y0 + (r as f64 + 0.5) * dy).round() as usize;
        let mut x = x_start as usize;
        while x <= x_end as usize {
            h_gap_vals += gy[py * w + x] as f64;
            h_gap_cnt += 1;
            x += sample_step_x;
        }
    }
    let h_gap_avg = h_gap_vals / h_gap_cnt.max(1) as f64;

    // 9 vertical lines (split into upper/lower halves excluding river)
    let y_river_top = (y0 + 4.15 * dy).round() as usize;
    let y_river_bot = (y0 + 4.85 * dy).round() as usize;

    let mut v_line_vals = 0.0;
    let mut v_line_cnt = 0usize;
    let mut v_river_interior = 0.0;
    let mut v_river_cnt = 0usize;

    for f in 0..9 {
        let px = (x0 + f as f64 * dx).round() as usize;
        let mut y = y_start as usize;
        while y <= y_end as usize {
            let in_river = y > y_river_top && y < y_river_bot;
            let m = 0.5 * gx[y * w + px] as f64
                + 0.25 * gx[y * w + px.saturating_sub(1)] as f64
                + 0.25 * gx[y * w + (px + 1).min(w - 1)] as f64;
            if in_river && (1..=7).contains(&f) {
                v_river_interior += m;
                v_river_cnt += 1;
            } else {
                v_line_vals += m;
                v_line_cnt += 1;
            }
            y += sample_step_y;
        }
    }
    let v_line_avg = v_line_vals / v_line_cnt.max(1) as f64;
    let v_river_avg = v_river_interior / v_river_cnt.max(1) as f64;

    let mut v_gap_vals = 0.0;
    let mut v_gap_cnt = 0usize;
    for f in 0..8 {
        let px = (x0 + (f as f64 + 0.5) * dx).round() as usize;
        let mut y = y_start as usize;
        while y <= y_end as usize {
            v_gap_vals += gx[y * w + px] as f64;
            v_gap_cnt += 1;
            y += sample_step_y;
        }
    }
    let v_gap_avg = v_gap_vals / v_gap_cnt.max(1) as f64;

    let h_contrast = (h_line_avg - 0.65 * h_gap_avg).max(0.0);
    let v_contrast = (v_line_avg - 0.65 * v_gap_avg).max(0.0);
    if h_contrast < 10.0 || v_contrast < 10.0 {
        return 0.0;
    }
    let river_bonus = if v_river_avg < v_line_avg * 0.72 {
        1.15
    } else {
        1.0
    };
    (h_contrast * v_contrast).sqrt() * river_bonus
}

#[allow(clippy::too_many_arguments)]
fn score_projected_grid(
    w: usize,
    h: usize,
    rx0: u32,
    ry0: u32,
    stride: f64,
    gx: &[u16],
    gy: &[u16],
    geom: &BoardGeometry,
) -> f64 {
    if w < 8 || h < 8 || stride <= 0.0 {
        return 0.0;
    }
    let sample_at = |plane: &[u16], bf: f64, br: f64| -> Option<f64> {
        let (px, py) = geom.board_point_to_image(bf, br)?;
        let wx = ((px - rx0 as f64) / stride).round() as isize;
        let wy = ((py - ry0 as f64) / stride).round() as isize;
        if wx < 1 || wy < 1 || wx >= w as isize - 1 || wy >= h as isize - 1 {
            return None;
        }
        Some(plane[wy as usize * w + wx as usize] as f64)
    };
    let sample_max3_y = |bf: f64, br: f64| -> Option<f64> {
        let (px, py) = geom.board_point_to_image(bf, br)?;
        let wx = ((px - rx0 as f64) / stride).round() as isize;
        let wy = ((py - ry0 as f64) / stride).round() as isize;
        if wx < 1 || wy < 1 || wx >= w as isize - 1 || wy >= h as isize - 1 {
            return None;
        }
        let ux = wx as usize;
        let uy = wy as usize;
        Some(
            gy[(uy - 1) * w + ux]
                .max(gy[uy * w + ux])
                .max(gy[(uy + 1) * w + ux]) as f64,
        )
    };
    let sample_max3_x = |bf: f64, br: f64| -> Option<f64> {
        let (px, py) = geom.board_point_to_image(bf, br)?;
        let wx = ((px - rx0 as f64) / stride).round() as isize;
        let wy = ((py - ry0 as f64) / stride).round() as isize;
        if wx < 1 || wy < 1 || wx >= w as isize - 1 || wy >= h as isize - 1 {
            return None;
        }
        let ux = wx as usize;
        let uy = wy as usize;
        Some(
            gx[uy * w + (ux - 1)]
                .max(gx[uy * w + ux])
                .max(gx[uy * w + (ux + 1)]) as f64,
        )
    };

    let (mut h_line, mut h_line_n) = (0.0f64, 0usize);
    let (mut h_gap, mut h_gap_n) = (0.0f64, 0usize);
    let steps_x = 40usize;
    for r in 0..10 {
        for s in 0..=steps_x {
            let bf = 8.0 * (s as f64 / steps_x as f64);
            if let Some(v) = sample_max3_y(bf, r as f64) {
                h_line += v;
                h_line_n += 1;
            }
            if r < 9 {
                if let Some(v) = sample_at(gy, bf, r as f64 + 0.5) {
                    h_gap += v;
                    h_gap_n += 1;
                }
            }
        }
    }

    let (mut v_line, mut v_line_n) = (0.0f64, 0usize);
    let (mut v_gap, mut v_gap_n) = (0.0f64, 0usize);
    let steps_y = 45usize;
    for f in 0..9 {
        for s in 0..=steps_y {
            let br = 9.0 * (s as f64 / steps_y as f64);
            let in_river = br > 4.1 && br < 4.9;
            if !(in_river && f > 0 && f < 8) {
                if let Some(v) = sample_max3_x(f as f64, br) {
                    v_line += v;
                    v_line_n += 1;
                }
            }
            if f < 8 {
                if let Some(v) = sample_at(gx, f as f64 + 0.5, br) {
                    v_gap += v;
                    v_gap_n += 1;
                }
            }
        }
    }

    if h_line_n < 16 || v_line_n < 16 {
        return 0.0;
    }
    let h_contrast = (h_line / h_line_n as f64 - 0.65 * (h_gap / h_gap_n.max(1) as f64)).max(0.0);
    let v_contrast = (v_line / v_line_n as f64 - 0.65 * (v_gap / v_gap_n.max(1) as f64)).max(0.0);
    if h_contrast < 6.0 || v_contrast < 6.0 {
        return 0.0;
    }
    (h_contrast * v_contrast).sqrt()
}

/// Tracks a previously located board inside a padded ROI and falls back to full-frame search on misses.
#[derive(Clone, Debug)]
pub struct RoiTracker {
    last_geometry: Option<BoardGeometry>,
    consecutive_misses: u32,
    max_misses: u32,
    pub(crate) locked_score: f64,
    last_frame_dims: Option<(u32, u32)>,
}

impl Default for RoiTracker {
    fn default() -> Self {
        Self::new(3)
    }
}

impl RoiTracker {
    pub fn new(max_misses: u32) -> Self {
        Self {
            last_geometry: None,
            consecutive_misses: 0,
            max_misses: max_misses.max(1),
            locked_score: 0.0,
            last_frame_dims: None,
        }
    }

    pub fn last_geometry(&self) -> Option<&BoardGeometry> {
        self.last_geometry.as_ref()
    }

    pub fn reset(&mut self) {
        self.last_geometry = None;
        self.consecutive_misses = 0;
        self.locked_score = 0.0;
        self.last_frame_dims = None;
    }

    pub fn restore_geometry(&mut self, geom: BoardGeometry) {
        self.last_geometry = Some(geom);
        self.locked_score = 0.0;
        self.consecutive_misses = 0;
    }

    pub fn restore_geometry_with_dims(&mut self, geom: BoardGeometry, frame_dims: (u32, u32)) {
        self.last_geometry = Some(geom);
        self.last_frame_dims = Some(frame_dims);
        self.locked_score = 0.0;
        self.consecutive_misses = 0;
    }

    pub fn update(&mut self, frame: &RgbaFrame) -> Option<LocateResult> {
        if let Some(prev) = self.last_geometry.clone() {
            let bounds = prev.outer_bounds(frame.width, frame.height);
            let pad_x = (prev.cell_pitch_x * 1.2).round() as u32;
            let pad_y = (prev.cell_pitch_y * 1.2).round() as u32;
            let rx0 = bounds.x.saturating_sub(pad_x);
            let ry0 = bounds.y.saturating_sub(pad_y);
            let rx1 = (bounds.x + bounds.width + pad_x).min(frame.width);
            let ry1 = (bounds.y + bounds.height + pad_y).min(frame.height);
            let rw = rx1.saturating_sub(rx0);
            let rh = ry1.saturating_sub(ry0);
            if rw >= 80 && rh >= 90 {
                let max_dim = rw.max(rh);
                let stride = if max_dim > 1200 {
                    3
                } else if max_dim > 640 {
                    2
                } else {
                    1
                };
                let s = stride as f64;
                let work = frame.crop_to_gray_strided(rx0, ry0, rw, rh, stride);

                let prev_x0_work = (prev.h_img_from_board.0[0][2] - rx0 as f64) / s;
                let prev_y0_work = (prev.h_img_from_board.0[1][2] - ry0 as f64) / s;
                let prev_dx_work = prev.cell_pitch_x / s;
                let prev_dy_work = prev.cell_pitch_y / s;

                let is_affine = prev.h_img_from_board.0[2][0].abs() < 1e-9
                    && prev.h_img_from_board.0[2][1].abs() < 1e-9;
                let is_simple_affine = is_affine && prev.dual_halves.is_none();
                let prev_fast_score = if self.last_frame_dims == Some((frame.width, frame.height)) {
                    let (gx, gy) = line_ridge_xy(&work);
                    if is_simple_affine {
                        Some(score_2d_grid(
                            work.width as usize,
                            work.height as usize,
                            &gx,
                            &gy,
                            prev_x0_work,
                            prev_y0_work,
                            prev_dx_work,
                            prev_dy_work,
                        ))
                    } else {
                        Some(score_projected_grid(
                            work.width as usize,
                            work.height as usize,
                            rx0,
                            ry0,
                            s,
                            &gx,
                            &gy,
                            &prev,
                        ))
                    }
                } else {
                    None
                };

                let min_keep = if is_simple_affine {
                    (self.locked_score * 0.65).max(22.0)
                } else {
                    (self.locked_score * 0.65).max(12.0)
                };
                if let Some(fast_score) = prev_fast_score.filter(|&fs| fs >= min_keep) {
                    // Window dimensions are unchanged and the locked grid still scores strongly:
                    // keep `prev` anchored rather than re-fitting mid-game on sparse/occluded lines.
                    if self.locked_score <= 0.0 {
                        self.locked_score = fast_score;
                    }
                    self.consecutive_misses = 0;
                    return Some(LocateResult {
                        geometry: prev.clone(),
                        score: fast_score as f32,
                        bounds: prev.outer_bounds(frame.width, frame.height),
                    });
                }

                if let Some(local) = locate_on_gray(&work, Some((prev_dx_work, prev_dy_work))) {
                    let local_geom = if stride > 1 {
                        let x0 = local.geometry.h_img_from_board.0[0][2] * s;
                        let y0 = local.geometry.h_img_from_board.0[1][2] * s;
                        let dx = local.geometry.cell_pitch_x * s;
                        let dy = local.geometry.cell_pitch_y * s;
                        let roi_gray = frame.crop_to_gray(rx0, ry0, rw, rh);
                        refine_on_full(&roi_gray, x0, y0, dx, dy)
                            .unwrap_or_else(|| BoardGeometry::from_affine(x0, y0, dx, dy))
                    } else {
                        local.geometry
                    };
                    let geom = local_geom.offset_by(rx0 as f64, ry0 as f64);
                    let big_jump = (geom.h_img_from_board.0[0][2] - prev.h_img_from_board.0[0][2])
                        .abs()
                        > 0.35 * prev.cell_pitch_x
                        || (geom.h_img_from_board.0[1][2] - prev.h_img_from_board.0[1][2]).abs()
                            > 0.35 * prev.cell_pitch_y
                        || !(0.90..=1.10).contains(&(geom.cell_pitch_x / prev.cell_pitch_x))
                        || !(0.90..=1.10).contains(&(geom.cell_pitch_y / prev.cell_pitch_y));
                    if let Some(fast_score) = prev_fast_score.filter(|&fs| fs >= 22.0) {
                        if big_jump && (local.score as f64) <= fast_score * 1.35 {
                            self.locked_score = fast_score;
                            self.consecutive_misses = 0;
                            return Some(LocateResult {
                                geometry: prev.clone(),
                                score: fast_score as f32,
                                bounds: prev.outer_bounds(frame.width, frame.height),
                            });
                        }
                    }
                    if !is_simple_affine {
                        if let Some(fast_score) = prev_fast_score.filter(|&fs| fs >= 12.0) {
                            if big_jump || (local.score as f64) <= fast_score * 1.35 {
                                self.locked_score = fast_score;
                                self.consecutive_misses = 0;
                                return Some(LocateResult {
                                    geometry: prev.clone(),
                                    score: fast_score as f32,
                                    bounds: prev.outer_bounds(frame.width, frame.height),
                                });
                            }
                        }
                    }
                    let full_bounds = geom.outer_bounds(frame.width, frame.height);
                    self.last_geometry = Some(geom.clone());
                    self.locked_score = local.score as f64;
                    self.last_frame_dims = Some((frame.width, frame.height));
                    self.consecutive_misses = 0;
                    return Some(LocateResult {
                        geometry: geom,
                        score: local.score,
                        bounds: full_bounds,
                    });
                }
            }
            self.consecutive_misses += 1;
            if self.consecutive_misses < self.max_misses {
                // Hold last known geometry briefly across transient occlusion
                return Some(LocateResult {
                    geometry: prev.clone(),
                    score: 1.0,
                    bounds: prev.outer_bounds(frame.width, frame.height),
                });
            }
        }

        match BoardLocator::locate(frame) {
            Some(res) => {
                self.last_geometry = Some(res.geometry.clone());
                self.locked_score = res.score as f64;
                self.last_frame_dims = Some((frame.width, frame.height));
                self.consecutive_misses = 0;
                Some(res)
            }
            None => {
                self.last_geometry = None;
                self.locked_score = 0.0;
                self.last_frame_dims = None;
                None
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paint_uniform_board(pieces: &[(f64, f64, [u8; 3])]) -> (RgbaFrame, BoardGeometry) {
        let (w, h, x0, y0, dx, dy) = (640u32, 680u32, 110.0f64, 90.0f64, 50.0f64, 50.0f64);
        let mut data = vec![0u8; (w as usize) * (h as usize) * 4];
        for px in data.chunks_exact_mut(4) {
            px[0] = 220;
            px[1] = 185;
            px[2] = 132;
            px[3] = 255;
        }
        let draw_line = |buf: &mut [u8], lx0: i32, ly0: i32, lx1: i32, ly1: i32, col: [u8; 3]| {
            let steps = (lx1 - lx0).abs().max((ly1 - ly0).abs()).max(1);
            for s in 0..=steps {
                let t = s as f64 / steps as f64;
                let x = (lx0 as f64 + (lx1 - lx0) as f64 * t).round() as i32;
                let y = (ly0 as f64 + (ly1 - ly0) as f64 * t).round() as i32;
                for oy in -1..=1 {
                    for ox in -1..=1 {
                        let px = x + ox;
                        let py = y + oy;
                        if px >= 0 && py >= 0 && px < w as i32 && py < h as i32 {
                            let idx = ((py as usize) * (w as usize) + (px as usize)) * 4;
                            buf[idx] = col[0];
                            buf[idx + 1] = col[1];
                            buf[idx + 2] = col[2];
                        }
                    }
                }
            }
        };
        for r in 0..10 {
            let py = (y0 + r as f64 * dy).round() as i32;
            draw_line(
                &mut data,
                x0.round() as i32,
                py,
                (x0 + 8.0 * dx).round() as i32,
                py,
                [60, 40, 24],
            );
        }
        for f in 0..9 {
            let px = (x0 + f as f64 * dx).round() as i32;
            if f == 0 || f == 8 {
                draw_line(
                    &mut data,
                    px,
                    y0.round() as i32,
                    px,
                    (y0 + 9.0 * dy).round() as i32,
                    [60, 40, 24],
                );
            } else {
                draw_line(
                    &mut data,
                    px,
                    y0.round() as i32,
                    px,
                    (y0 + 4.0 * dy).round() as i32,
                    [60, 40, 24],
                );
                draw_line(
                    &mut data,
                    px,
                    (y0 + 5.0 * dy).round() as i32,
                    px,
                    (y0 + 9.0 * dy).round() as i32,
                    [60, 40, 24],
                );
            }
        }
        let r_disc = (dx * 0.40).round() as i32;
        for &(fx, ry, col) in pieces {
            let icx = (x0 + fx * dx).round() as i32;
            let icy = (y0 + ry * dy).round() as i32;
            for dy_i in -r_disc..=r_disc {
                for dx_i in -r_disc..=r_disc {
                    if dx_i * dx_i + dy_i * dy_i <= r_disc * r_disc {
                        let idx =
                            (((icy + dy_i) as usize) * (w as usize) + ((icx + dx_i) as usize)) * 4;
                        data[idx] = col[0];
                        data[idx + 1] = col[1];
                        data[idx + 2] = col[2];
                    }
                }
            }
        }
        (
            RgbaFrame::new(w, h, data).unwrap(),
            BoardGeometry::from_affine(x0, y0, dx, dy),
        )
    }

    #[test]
    fn roi_tracker_stays_locked_on_static_endgame_board() {
        let mut tracker = RoiTracker::default();
        // Startpos-like dense occlusion followed by sparse endgame with asymmetric heavy corner discs.
        let mut dense = Vec::new();
        for f in 0..9 {
            dense.push((f as f64, 0.0, [245, 232, 200]));
            dense.push((f as f64, 9.0, [245, 232, 200]));
        }
        let (frame0, _) = paint_uniform_board(&dense);
        let locked = tracker.update(&frame0).expect("initial lock").geometry;

        let sparse = [(0.0, 0.0, [245, 232, 200]), (4.0, 7.0, [245, 232, 200])];
        let (frame_end, _) = paint_uniform_board(&sparse);
        for _ in 0..40 {
            let res = tracker.update(&frame_end).expect("static endgame lock");
            assert!(
                (res.geometry.h_img_from_board.0[0][2] - locked.h_img_from_board.0[0][2]).abs()
                    <= 0.5
                    && (res.geometry.h_img_from_board.0[1][2] - locked.h_img_from_board.0[1][2])
                        .abs()
                        <= 0.5,
                "static window geometry must not drift across 40 frames"
            );
        }
    }

    #[test]
    fn roi_tracker_preserves_restored_dual_halves_geometry() {
        let (frame, affine) = paint_uniform_board(&[]);
        let x0 = affine.h_img_from_board.0[0][2];
        let y0 = affine.h_img_from_board.0[1][2];
        let dx = affine.cell_pitch_x;
        let dy = affine.cell_pitch_y;
        let pts = [
            (x0, y0),
            (x0 + 8.0 * dx, y0),
            (x0 + 8.0 * dx, y0 + 4.0 * dy),
            (x0, y0 + 4.0 * dy),
            (x0, y0 + 5.0 * dy),
            (x0 + 8.0 * dx, y0 + 5.0 * dy),
            (x0 + 8.0 * dx, y0 + 9.0 * dy),
            (x0, y0 + 9.0 * dy),
        ];
        let dual = BoardGeometry::from_eight_keypoints(pts).expect("dual half geom");
        assert!(dual.dual_halves.is_some());

        let mut tracker = RoiTracker::default();
        tracker.restore_geometry_with_dims(dual, (frame.width, frame.height));
        let updated = tracker.update(&frame).expect("tracker keeps dual half");
        assert!(
            updated.geometry.dual_halves.is_some(),
            "restored dual_halves geometry must not be downgraded to affine on next frame"
        );
    }
}
