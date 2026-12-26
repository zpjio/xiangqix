use serde::{Deserialize, Serialize};
use xq_rules::{Square, FILES, RANKS};

use crate::locate::Rect;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Mat3(pub [[f64; 3]; 3]);

impl Mat3 {
    pub fn identity() -> Self {
        Self([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]])
    }

    pub fn from_affine(x0: f64, y0: f64, dx: f64, dy: f64) -> Self {
        Self([[dx, 0.0, x0], [0.0, dy, y0], [0.0, 0.0, 1.0]])
    }

    pub fn mul(&self, rhs: &Self) -> Self {
        let mut out = [[0.0; 3]; 3];
        for (r, out_row) in out.iter_mut().enumerate() {
            for (c, cell) in out_row.iter_mut().enumerate() {
                *cell = self.0[r][0] * rhs.0[0][c]
                    + self.0[r][1] * rhs.0[1][c]
                    + self.0[r][2] * rhs.0[2][c];
            }
        }
        Self(out)
    }

    pub fn transform(&self, x: f64, y: f64) -> Option<(f64, f64)> {
        let nx = self.0[0][0] * x + self.0[0][1] * y + self.0[0][2];
        let ny = self.0[1][0] * x + self.0[1][1] * y + self.0[1][2];
        let nw = self.0[2][0] * x + self.0[2][1] * y + self.0[2][2];
        if nw.abs() < 1e-12 {
            return None;
        }
        Some((nx / nw, ny / nw))
    }

    pub fn invert(&self) -> Option<Self> {
        let m = &self.0;
        let c00 = m[1][1] * m[2][2] - m[1][2] * m[2][1];
        let c01 = m[1][2] * m[2][0] - m[1][0] * m[2][2];
        let c02 = m[1][0] * m[2][1] - m[1][1] * m[2][0];
        let det = m[0][0] * c00 + m[0][1] * c01 + m[0][2] * c02;
        if det.abs() < 1e-12 {
            return None;
        }
        let inv_det = 1.0 / det;
        let out = [
            [
                c00 * inv_det,
                (m[0][2] * m[2][1] - m[0][1] * m[2][2]) * inv_det,
                (m[0][1] * m[1][2] - m[0][2] * m[1][1]) * inv_det,
            ],
            [
                c01 * inv_det,
                (m[0][0] * m[2][2] - m[0][2] * m[2][0]) * inv_det,
                (m[0][2] * m[1][0] - m[0][0] * m[1][2]) * inv_det,
            ],
            [
                c02 * inv_det,
                (m[0][1] * m[2][0] - m[0][0] * m[2][1]) * inv_det,
                (m[0][0] * m[1][1] - m[0][1] * m[1][0]) * inv_det,
            ],
        ];
        Some(Self(out))
    }

    /// Solve projective homography mapping `src[i] -> dst[i]` for 4 non-collinear correspondences.
    pub fn from_four_corners(src: [(f64, f64); 4], dst: [(f64, f64); 4]) -> Option<Self> {
        let mut a = [[0.0f64; 9]; 8];
        for i in 0..4 {
            let (sx, sy) = src[i];
            let (dx, dy) = dst[i];
            let r0 = i * 2;
            let r1 = r0 + 1;
            a[r0] = [sx, sy, 1.0, 0.0, 0.0, 0.0, -dx * sx, -dx * sy, dx];
            a[r1] = [0.0, 0.0, 0.0, sx, sy, 1.0, -dy * sx, -dy * sy, dy];
        }
        for col in 0..8 {
            let mut pivot = col;
            let mut max_val = a[col][col].abs();
            for (r, row) in a.iter().enumerate().skip(col + 1) {
                if row[col].abs() > max_val {
                    max_val = row[col].abs();
                    pivot = r;
                }
            }
            if max_val < 1e-12 {
                return None;
            }
            if pivot != col {
                a.swap(col, pivot);
            }
            let div = a[col][col];
            for item in a[col].iter_mut().skip(col) {
                *item /= div;
            }
            for r in 0..8 {
                if r == col {
                    continue;
                }
                let factor = a[r][col];
                if factor.abs() > 1e-15 {
                    let row_col = a[col];
                    for (c, val) in a[r].iter_mut().enumerate().skip(col) {
                        *val -= factor * row_col[c];
                    }
                }
            }
        }
        Some(Self([
            [a[0][8], a[1][8], a[2][8]],
            [a[3][8], a[4][8], a[5][8]],
            [a[6][8], a[7][8], 1.0],
        ]))
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Orientation {
    #[default]
    RedBottom,
    BlackBottom,
}

impl Orientation {
    pub fn flipped(self) -> Self {
        match self {
            Orientation::RedBottom => Orientation::BlackBottom,
            Orientation::BlackBottom => Orientation::RedBottom,
        }
    }
}

/// Maps 9x10 logical board coordinates `(file 0..8, rank_img 0..9)` to image pixels.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct BoardGeometry {
    pub h_img_from_board: Mat3,
    pub cell_pitch_x: f64,
    pub cell_pitch_y: f64,
    /// Optional per-column x offsets (in image pixels) to absorb slight non-uniformity.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub col_x_offsets: Option<Box<[f64; 9]>>,
    /// Optional per-row y offsets (in image pixels) to absorb non-uniform river gap or 2.5D warp.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub row_y_offsets: Option<Box<[f64; 10]>>,
    /// Optional dual-half homographies `(h_top, h_bot)` parameterized in global `(bf, br)` coords
    /// (`h_top` for `br <= 4.5`, `h_bot` for `br > 4.5`) from Vision v2 `BoardCornerNet`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dual_halves: Option<Box<[Mat3; 2]>>,
}

impl BoardGeometry {
    pub fn from_affine(x0: f64, y0: f64, pitch_x: f64, pitch_y: f64) -> Self {
        Self {
            h_img_from_board: Mat3::from_affine(x0, y0, pitch_x, pitch_y),
            cell_pitch_x: pitch_x,
            cell_pitch_y: pitch_y,
            col_x_offsets: None,
            row_y_offsets: None,
            dual_halves: None,
        }
    }

    /// Construct homography from outer intersection corners `[top_left, top_right, bottom_right, bottom_left]`.
    pub fn from_four_corners(img_corners: [(f64, f64); 4]) -> Option<Self> {
        let board_corners = [(0.0, 0.0), (8.0, 0.0), (8.0, 9.0), (0.0, 9.0)];
        let h = Mat3::from_four_corners(board_corners, img_corners)?;
        let top_w = dist(img_corners[0], img_corners[1]) / 8.0;
        let bot_w = dist(img_corners[3], img_corners[2]) / 8.0;
        let left_h = dist(img_corners[0], img_corners[3]) / 9.0;
        let right_h = dist(img_corners[1], img_corners[2]) / 9.0;
        Some(Self {
            h_img_from_board: h,
            cell_pitch_x: 0.5 * (top_w + bot_w),
            cell_pitch_y: 0.5 * (left_h + right_h),
            col_x_offsets: None,
            row_y_offsets: None,
            dual_halves: None,
        })
    }

    /// Construct dual-half projective geometry from canonical 8 keypoints:
    /// `[TL(0,0), TR(8,0), RR_top(8,4), RL_top(0,4), RL_bot(0,5), RR_bot(8,5), BR(8,9), BL(0,9)]`.
    pub fn from_eight_keypoints(pts: [(f64, f64); 8]) -> Option<Self> {
        let h_top = Mat3::from_four_corners(
            [(0.0, 0.0), (8.0, 0.0), (8.0, 4.0), (0.0, 4.0)],
            [pts[0], pts[1], pts[2], pts[3]],
        )?;
        let h_bot = Mat3::from_four_corners(
            [(0.0, 5.0), (8.0, 5.0), (8.0, 9.0), (0.0, 9.0)],
            [pts[4], pts[5], pts[6], pts[7]],
        )?;
        let h_full = Mat3::from_four_corners(
            [(0.0, 0.0), (8.0, 0.0), (8.0, 9.0), (0.0, 9.0)],
            [pts[0], pts[1], pts[6], pts[7]],
        )?;
        let w_top = dist(pts[0], pts[1]) / 8.0;
        let w_bot = dist(pts[7], pts[6]) / 8.0;
        let h_top_px = 0.5 * (dist(pts[0], pts[3]) / 4.0 + dist(pts[1], pts[2]) / 4.0);
        let h_bot_px = 0.5 * (dist(pts[4], pts[7]) / 4.0 + dist(pts[5], pts[6]) / 4.0);
        Some(Self {
            h_img_from_board: h_full,
            cell_pitch_x: 0.5 * (w_top + w_bot),
            cell_pitch_y: 0.5 * (h_top_px + h_bot_px),
            col_x_offsets: None,
            row_y_offsets: None,
            dual_halves: Some(Box::new([h_top, h_bot])),
        })
    }

    #[inline]
    pub fn homography_for_row(&self, rank_img: f64) -> &Mat3 {
        if let Some(ref halves) = self.dual_halves {
            if rank_img <= 4.5 {
                &halves[0]
            } else {
                &halves[1]
            }
        } else {
            &self.h_img_from_board
        }
    }

    #[inline]
    pub fn board_point_to_image(&self, file_img: f64, rank_img: f64) -> Option<(f64, f64)> {
        let (mut x, mut y) = self
            .homography_for_row(rank_img)
            .transform(file_img, rank_img)?;
        if let Some(ref cols) = self.col_x_offsets {
            x += interp_axis_offset(cols.as_slice(), file_img);
        }
        if let Some(ref rows) = self.row_y_offsets {
            y += interp_axis_offset(rows.as_slice(), rank_img);
        }
        Some((x, y))
    }

    pub fn square_to_image(&self, sq: Square, orientation: Orientation) -> Option<(f64, f64)> {
        let (bf, br) = match orientation {
            Orientation::RedBottom => (sq.file as f64, (RANKS - 1 - sq.rank) as f64),
            Orientation::BlackBottom => ((FILES - 1 - sq.file) as f64, sq.rank as f64),
        };
        self.board_point_to_image(bf, br)
    }

    pub fn image_to_square(&self, x: f64, y: f64, orientation: Orientation) -> Option<Square> {
        if let Some(ref halves) = self.dual_halves {
            let inv_top = halves[0].invert();
            let inv_bot = halves[1].invert();
            let top_pt = inv_top.as_ref().and_then(|inv| inv.transform(x, y));
            let bot_pt = inv_bot.as_ref().and_then(|inv| inv.transform(x, y));

            let top_in_half = top_pt
                .is_some_and(|(bf, br)| (-0.5..=8.5).contains(&bf) && (-0.5..=4.5).contains(&br));
            let bot_in_half = bot_pt
                .is_some_and(|(bf, br)| (-0.5..=8.5).contains(&bf) && (4.5..=9.5).contains(&br));

            if top_in_half && !bot_in_half {
                if let Some(inv) = inv_top.as_ref() {
                    return self.image_to_square_with_inv(inv, x, y, orientation);
                }
            } else if bot_in_half && !top_in_half {
                if let Some(inv) = inv_bot.as_ref() {
                    return self.image_to_square_with_inv(inv, x, y, orientation);
                }
            } else if top_in_half && bot_in_half {
                let top_dist = (top_pt.unwrap().1 - 4.5).max(0.0);
                let bot_dist = (4.5 - bot_pt.unwrap().1).max(0.0);
                let chosen = if top_dist <= bot_dist {
                    inv_top.as_ref()
                } else {
                    inv_bot.as_ref()
                };
                if let Some(inv) = chosen {
                    return self.image_to_square_with_inv(inv, x, y, orientation);
                }
            } else {
                let board_dist = |(bf, br): (f64, f64)| -> f64 {
                    let df = (0.0 - bf).max(bf - 8.0).max(0.0);
                    let dr = (0.0 - br).max(br - 9.0).max(0.0);
                    df + dr
                };
                let chosen = match (top_pt, bot_pt) {
                    (Some(t), Some(b)) => {
                        if board_dist(t) <= board_dist(b) {
                            inv_top.as_ref()
                        } else {
                            inv_bot.as_ref()
                        }
                    }
                    (Some(_), None) => inv_top.as_ref(),
                    (None, Some(_)) => inv_bot.as_ref(),
                    (None, None) => None,
                };
                if let Some(inv) = chosen {
                    if let Some(sq) = self.image_to_square_with_inv(inv, x, y, orientation) {
                        return Some(sq);
                    }
                }
            }
        }
        let inv = self.h_img_from_board.invert()?;
        self.image_to_square_with_inv(&inv, x, y, orientation)
    }

    /// Map image coordinates to a board square using a precomputed inverse homography.
    pub fn image_to_square_with_inv(
        &self,
        inv: &Mat3,
        x: f64,
        y: f64,
        orientation: Orientation,
    ) -> Option<Square> {
        let (mut bf, mut br) = inv.transform(x, y)?;
        if self.col_x_offsets.is_some() || self.row_y_offsets.is_some() {
            let dx_off = self
                .col_x_offsets
                .as_ref()
                .map_or(0.0, |cols| interp_axis_offset(cols.as_slice(), bf));
            let dy_off = self
                .row_y_offsets
                .as_ref()
                .map_or(0.0, |rows| interp_axis_offset(rows.as_slice(), br));
            (bf, br) = inv.transform(x - dx_off, y - dy_off)?;
        }
        let rf = bf.round();
        let rr = br.round();
        if (bf - rf).abs() > 0.48 || (br - rr).abs() > 0.48 {
            return None;
        }
        if rf < 0.0 || rf > 8.0 || rr < 0.0 || rr > 9.0 {
            return None;
        }
        let fi = rf as u8;
        let ri = rr as u8;
        match orientation {
            Orientation::RedBottom => Square::new(fi, RANKS - 1 - ri),
            Orientation::BlackBottom => Square::new(FILES - 1 - fi, ri),
        }
    }

    /// Four intersection corners `[top_left, top_right, bottom_right, bottom_left]`.
    pub fn grid_corners(&self) -> [(f64, f64); 4] {
        [
            self.board_point_to_image(0.0, 0.0).unwrap_or((0.0, 0.0)),
            self.board_point_to_image(8.0, 0.0).unwrap_or((0.0, 0.0)),
            self.board_point_to_image(8.0, 9.0).unwrap_or((0.0, 0.0)),
            self.board_point_to_image(0.0, 9.0).unwrap_or((0.0, 0.0)),
        ]
    }

    pub fn outer_bounds(&self, frame_w: u32, frame_h: u32) -> Rect {
        let pts = [
            self.board_point_to_image(-0.55, -0.55),
            self.board_point_to_image(8.55, -0.55),
            self.board_point_to_image(8.55, 9.55),
            self.board_point_to_image(-0.55, 9.55),
        ];
        let mut min_x = f64::INFINITY;
        let mut min_y = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        let mut max_y = f64::NEG_INFINITY;
        for (px, py) in pts.into_iter().flatten() {
            min_x = min_x.min(px);
            min_y = min_y.min(py);
            max_x = max_x.max(px);
            max_y = max_y.max(py);
        }
        if !min_x.is_finite() {
            return Rect {
                x: 0,
                y: 0,
                width: frame_w,
                height: frame_h,
            };
        }
        let x0 = min_x.floor().max(0.0) as u32;
        let y0 = min_y.floor().max(0.0) as u32;
        let x1 = (max_x.ceil().max(0.0) as u32).min(frame_w);
        let y1 = (max_y.ceil().max(0.0) as u32).min(frame_h);
        Rect {
            x: x0.min(frame_w),
            y: y0.min(frame_h),
            width: x1.saturating_sub(x0),
            height: y1.saturating_sub(y0),
        }
    }

    pub fn offset_by(&self, dx: f64, dy: f64) -> Self {
        let shift = Mat3([[1.0, 0.0, dx], [0.0, 1.0, dy], [0.0, 0.0, 1.0]]);
        let dual_halves = self
            .dual_halves
            .as_ref()
            .map(|h| Box::new([shift.mul(&h[0]), shift.mul(&h[1])]));
        Self {
            h_img_from_board: shift.mul(&self.h_img_from_board),
            cell_pitch_x: self.cell_pitch_x,
            cell_pitch_y: self.cell_pitch_y,
            col_x_offsets: self.col_x_offsets.clone(),
            row_y_offsets: self.row_y_offsets.clone(),
            dual_halves,
        }
    }
}

/// Sample all 90 board cells in row-major `(rank 0..10, file 0..9)` order using
/// local projective rectification via `BoardGeometry::homography_for_row`.
/// Matches `tools/vision/vision_core/geometry.py::sample_90_cells_rectified_nchw`.
/// Sample all 90 rectified board cells into a caller-provided NCHW buffer
/// (`len >= 90 * 3 * dim * dim`) to avoid multi-megabyte heap allocations per frame.
pub fn sample_board_cells_rectified_nchw_into(
    frame: &crate::image::RgbaFrame,
    geom: &BoardGeometry,
    orientation: Orientation,
    cell_size: usize,
    crop_scale: f64,
    tensor: &mut [f32],
) {
    let dim = cell_size.max(8);
    let plane = dim * dim;
    let cell_stride = 3 * plane;
    let required = 90 * cell_stride;
    debug_assert!(tensor.len() >= required);
    if tensor.len() < required {
        return;
    }
    if frame.width == 0 || frame.height == 0 {
        tensor[..required].fill(0.0);
        return;
    }
    let w = frame.width as usize;
    let h = frame.height as usize;
    let max_x = (w - 1) as f64;
    let max_y = (h - 1) as f64;
    const INV_255: f32 = 1.0 / 255.0;

    let mut offs = Vec::with_capacity(dim);
    for i in 0..dim {
        offs.push(((i as f64 + 0.5) / dim as f64 - 0.5) * crop_scale);
    }

    let has_axis_offsets = geom.col_x_offsets.is_some() || geom.row_y_offsets.is_some();

    for rank in 0..RANKS {
        for file in 0..FILES {
            let cell_idx = (rank as usize) * (FILES as usize) + (file as usize);
            let (bf, br) = match orientation {
                Orientation::RedBottom => (file as f64, (RANKS - 1 - rank) as f64),
                Orientation::BlackBottom => ((FILES - 1 - file) as f64, rank as f64),
            };
            let h_mat = geom.homography_for_row(br);
            let base = cell_idx * cell_stride;

            for (py, &v) in offs.iter().enumerate() {
                for (px, &u) in offs.iter().enumerate() {
                    let pt = if has_axis_offsets {
                        geom.board_point_to_image(bf + u, br + v)
                    } else {
                        h_mat.transform(bf + u, br + v)
                    };
                    let dst = py * dim + px;
                    let Some((raw_x, raw_y)) = pt.filter(|(x, y)| x.is_finite() && y.is_finite())
                    else {
                        tensor[base + dst] = 0.0;
                        tensor[base + plane + dst] = 0.0;
                        tensor[base + 2 * plane + dst] = 0.0;
                        continue;
                    };
                    let sx = raw_x.clamp(0.0, max_x);
                    let sy = raw_y.clamp(0.0, max_y);
                    let x0 = (sx.floor() as usize).min(w - 1);
                    let y0 = (sy.floor() as usize).min(h - 1);
                    let x1 = (x0 + 1).min(w - 1);
                    let y1 = (y0 + 1).min(h - 1);
                    let fx = (sx - x0 as f64) as f32;
                    let fy = (sy - y0 as f64) as f32;

                    let o00 = (y0 * w + x0) * 4;
                    let o10 = (y0 * w + x1) * 4;
                    let o01 = (y1 * w + x0) * 4;
                    let o11 = (y1 * w + x1) * 4;
                    let w00 = (1.0 - fx) * (1.0 - fy);
                    let w10 = fx * (1.0 - fy);
                    let w01 = (1.0 - fx) * fy;
                    let w11 = fx * fy;
                    for c in 0..3 {
                        let val = frame.data[o00 + c] as f32 * w00
                            + frame.data[o10 + c] as f32 * w10
                            + frame.data[o01 + c] as f32 * w01
                            + frame.data[o11 + c] as f32 * w11;
                        tensor[base + c * plane + dst] = (val * INV_255).clamp(0.0, 1.0);
                    }
                }
            }
        }
    }
}

pub fn sample_board_cells_rectified_nchw(
    frame: &crate::image::RgbaFrame,
    geom: &BoardGeometry,
    orientation: Orientation,
    cell_size: usize,
    crop_scale: f64,
) -> Vec<f32> {
    let dim = cell_size.max(8);
    let mut tensor = vec![0.0f32; 90 * 3 * dim * dim];
    sample_board_cells_rectified_nchw_into(frame, geom, orientation, dim, crop_scale, &mut tensor);
    tensor
}

#[inline]
fn interp_axis_offset(offsets: &[f64], coord: f64) -> f64 {
    if offsets.is_empty() {
        return 0.0;
    }
    let max_idx = (offsets.len() - 1) as f64;
    let clamped = coord.clamp(0.0, max_idx);
    let lo = (clamped.floor() as usize).min(offsets.len() - 1);
    let hi = (lo + 1).min(offsets.len() - 1);
    let frac = clamped - lo as f64;
    offsets[lo] * (1.0 - frac) + offsets[hi] * frac
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct ScreenMap {
    pub offset_x: f64,
    pub offset_y: f64,
    pub scale_x: f64,
    pub scale_y: f64,
}

impl Default for ScreenMap {
    fn default() -> Self {
        Self {
            offset_x: 0.0,
            offset_y: 0.0,
            scale_x: 1.0,
            scale_y: 1.0,
        }
    }
}

impl ScreenMap {
    pub fn image_to_screen(&self, img_x: f64, img_y: f64) -> (f64, f64) {
        (
            self.offset_x + img_x * self.scale_x,
            self.offset_y + img_y * self.scale_y,
        )
    }
}

fn dist(a: (f64, f64), b: (f64, f64)) -> f64 {
    ((a.0 - b.0).powi(2) + (a.1 - b.1).powi(2)).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::image::RgbaFrame;

    #[test]
    fn rectified_nchw_respects_row_y_offsets() {
        let (w, h) = (400u32, 500u32);
        let mut data = vec![0u8; (w * h * 4) as usize];
        // Paint unshifted intersection (file=0, rank_img=0 -> (40, 40)) dark blue
        // and shifted intersection (y = 40 + 18 = 58) bright red.
        let paint_disk = |buf: &mut [u8], cx: i32, cy: i32, r: i32, rgb: [u8; 3]| {
            for dy in -r..=r {
                for dx in -r..=r {
                    let x = cx + dx;
                    let y = cy + dy;
                    if x >= 0 && x < w as i32 && y >= 0 && y < h as i32 {
                        let o = ((y as u32 * w + x as u32) * 4) as usize;
                        buf[o] = rgb[0];
                        buf[o + 1] = rgb[1];
                        buf[o + 2] = rgb[2];
                        buf[o + 3] = 255;
                    }
                }
            }
        };
        paint_disk(&mut data, 40, 40, 6, [0, 0, 255]);
        paint_disk(&mut data, 40, 58, 6, [255, 0, 0]);
        let frame = RgbaFrame {
            width: w,
            height: h,
            data,
        };
        let mut geom = BoardGeometry::from_affine(40.0, 40.0, 36.0, 36.0);
        let mut row_off = [0.0f64; 10];
        row_off[0] = 18.0;
        geom.row_y_offsets = Some(Box::new(row_off));

        let tensor =
            sample_board_cells_rectified_nchw(&frame, &geom, Orientation::RedBottom, 8, 1.0);
        // RedBottom: rank=9, file=0 maps to (bf=0, br=0)
        let cell_idx = 9 * 9;
        let plane = 8 * 8;
        let base = cell_idx * 3 * plane;
        let center = 4 * 8 + 4;
        let r = tensor[base + center];
        let b = tensor[base + 2 * plane + center];
        assert!(
            r > 0.8 && b < 0.2,
            "expected shifted red pixel, got r={r} b={b}"
        );
    }

    #[test]
    fn image_to_square_uses_dual_halves() {
        let mut pts = [(0.0f64, 0.0f64); 8];
        // Top half: y from 50 to 210 (pitch 40), bottom half shifted right by +35px and down by +40px
        pts[0] = (40.0, 50.0);
        pts[1] = (360.0, 50.0);
        pts[2] = (360.0, 210.0);
        pts[3] = (40.0, 210.0);
        pts[4] = (75.0, 290.0);
        pts[5] = (395.0, 290.0);
        pts[6] = (395.0, 450.0);
        pts[7] = (75.0, 450.0);
        let geom = BoardGeometry::from_eight_keypoints(pts).expect("valid dual half geom");

        for rank in 0..RANKS {
            for file in 0..FILES {
                let sq = Square::new(file, rank).unwrap();
                let (px, py) = geom
                    .square_to_image(sq, Orientation::RedBottom)
                    .expect("projected");
                let back = geom.image_to_square(px, py, Orientation::RedBottom);
                assert_eq!(
                    back,
                    Some(sq),
                    "round-trip failed for {sq:?} at ({px},{py})"
                );
            }
        }
    }
}
