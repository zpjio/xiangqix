use serde::{Deserialize, Serialize};

use crate::image::{GrayImage, RgbaFrame};
use crate::locate::Rect;

/// Mean absolute pixel diff above this ⇒ treat as piece-flight / large board change.
/// Mild UI chrome (cursor, clocks, move-highlight fade) and geometry micro-jitter
/// must stay below — too-low tau made confirm wait for the full highlight fade.
const MOTION_ANIM_TAU: f32 = 42.0;
/// Peak 9x10 tile mean absolute diff above this ⇒ single-piece flight / local animation.
/// Full-board mean diff dilutes a single moving piece (~1-2% area) to ~2-3 luma levels,
/// whereas tile-max catches a piece lifting/landing in any square without reacting to mild fades.
const BLOCK_ANIM_TAU: f32 = 32.0;
/// Bounds shifts within this many pixels are still compared; larger shifts reset the baseline
/// so grid locate jitter does not look like a flying piece.
const BOUNDS_SHIFT_TOL_PX: i64 = 2;

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct FrameQuality {
    pub blur_score: f32,
    pub mean_luma: f32,
    pub is_exposed_bad: bool,
    pub motion_energy: f32,
    pub is_animating: bool,
}

#[derive(Clone, Debug, Default)]
pub struct QualityEvaluator {
    prev_roi: Option<GrayImage>,
    prev_bounds: Option<Rect>,
}

impl QualityEvaluator {
    pub fn evaluate(&mut self, frame: &RgbaFrame, bounds: Rect) -> FrameQuality {
        let roi = frame
            .crop(
                bounds.x,
                bounds.y,
                bounds.width.max(1),
                bounds.height.max(1),
            )
            .to_gray();

        let (mean_luma, blur_score) = compute_luma_and_blur(&roi);
        let is_exposed_bad = !(18.0..=242.0).contains(&mean_luma);

        let (motion_energy, max_block_diff) = match (&self.prev_roi, self.prev_bounds) {
            (Some(prev), Some(pb))
                if prev.width == roi.width
                    && prev.height == roi.height
                    && !roi.data.is_empty()
                    && !bounds_shifted(pb, bounds) =>
            {
                compute_motion_metrics(prev, &roi)
            }
            _ => (0.0, 0.0),
        };

        self.prev_roi = Some(roi);
        self.prev_bounds = Some(bounds);
        FrameQuality {
            blur_score,
            mean_luma,
            is_exposed_bad,
            motion_energy,
            is_animating: motion_energy > MOTION_ANIM_TAU || max_block_diff > BLOCK_ANIM_TAU,
        }
    }

    pub fn reset(&mut self) {
        self.prev_roi = None;
        self.prev_bounds = None;
    }
}

fn compute_motion_metrics(prev: &GrayImage, curr: &GrayImage) -> (f32, f32) {
    let w = curr.width as usize;
    let h = curr.height as usize;
    if w == 0 || h == 0 {
        return (0.0, 0.0);
    }
    const COLS: usize = 9;
    const ROWS: usize = 10;
    let mut tile_sum = [0u64; COLS * ROWS];
    let mut tile_cnt = [0u32; COLS * ROWS];
    let mut total_sum = 0u64;
    let mut total_cnt = 0u64;

    let step_y = if h >= 40 { 2 } else { 1 };
    let step_x = if w >= 36 { 2 } else { 1 };

    let mut y = 0usize;
    while y < h {
        let ty = (y * ROWS / h).min(ROWS - 1);
        let row_off = y * w;
        let tile_row_off = ty * COLS;
        let mut x = 0usize;
        while x < w {
            let idx = row_off + x;
            let d = prev.data[idx].abs_diff(curr.data[idx]) as u64;
            total_sum += d;
            total_cnt += 1;
            let tx = (x * COLS / w).min(COLS - 1);
            let tidx = tile_row_off + tx;
            tile_sum[tidx] += d;
            tile_cnt[tidx] += 1;
            x += step_x;
        }
        y += step_y;
    }

    let global_mean = if total_cnt > 0 {
        total_sum as f32 / total_cnt as f32
    } else {
        0.0
    };
    let mut max_tile = 0.0f32;
    for i in 0..(COLS * ROWS) {
        if tile_cnt[i] > 0 {
            let m = tile_sum[i] as f32 / tile_cnt[i] as f32;
            if m > max_tile {
                max_tile = m;
            }
        }
    }
    (global_mean, max_tile)
}

fn bounds_shifted(a: Rect, b: Rect) -> bool {
    (a.x as i64 - b.x as i64).abs() > BOUNDS_SHIFT_TOL_PX
        || (a.y as i64 - b.y as i64).abs() > BOUNDS_SHIFT_TOL_PX
        || a.width != b.width
        || a.height != b.height
}

fn compute_luma_and_blur(gray: &GrayImage) -> (f32, f32) {
    let w = gray.width as usize;
    let h = gray.height as usize;
    if w < 4 || h < 4 || gray.data.is_empty() {
        return (128.0, 0.0);
    }
    let mut sum = 0u64;
    for &p in &gray.data {
        sum += p as u64;
    }
    let mean = sum as f32 / gray.data.len() as f32;

    // Sampled Laplacian variance (fast on 4px grid)
    let mut lap_sum = 0.0f64;
    let mut lap_sq = 0.0f64;
    let mut n = 0usize;
    let mut y = 1usize;
    while y + 1 < h {
        let mut x = 1usize;
        while x + 1 < w {
            let c = gray.data[y * w + x] as f64;
            let l = gray.data[y * w + x - 1] as f64;
            let r = gray.data[y * w + x + 1] as f64;
            let u = gray.data[(y - 1) * w + x] as f64;
            let d = gray.data[(y + 1) * w + x] as f64;
            let lap = l + r + u + d - 4.0 * c;
            lap_sum += lap;
            lap_sq += lap * lap;
            n += 1;
            x += 4;
        }
        y += 4;
    }
    let var = if n > 0 {
        let m = lap_sum / n as f64;
        (lap_sq / n as f64 - m * m).max(0.0) as f32
    } else {
        0.0
    };
    (mean, var)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::image::RgbaFrame;

    fn solid_frame(w: u32, h: u32, luma: u8) -> RgbaFrame {
        let mut data = vec![0u8; (w * h * 4) as usize];
        for px in data.chunks_exact_mut(4) {
            px[0] = luma;
            px[1] = luma;
            px[2] = luma;
            px[3] = 255;
        }
        RgbaFrame {
            width: w,
            height: h,
            data,
        }
    }

    #[test]
    fn geometry_jitter_does_not_look_like_animation() {
        let mut q = QualityEvaluator::default();
        let frame_a = solid_frame(120, 140, 120);
        let frame_b = solid_frame(120, 140, 120);
        let b0 = Rect {
            x: 10,
            y: 10,
            width: 90,
            height: 100,
        };
        let b1 = Rect {
            x: 14, // > 2px shift — locate jitter
            y: 11,
            width: 90,
            height: 100,
        };
        let _ = q.evaluate(&frame_a, b0);
        let q2 = q.evaluate(&frame_b, b1);
        assert!(!q2.is_animating, "bounds shift must reset motion baseline");
        assert_eq!(q2.motion_energy, 0.0);
    }

    #[test]
    fn large_content_change_marks_animating() {
        let mut q = QualityEvaluator::default();
        let dark = solid_frame(120, 140, 40);
        let bright = solid_frame(120, 140, 220);
        let bounds = Rect {
            x: 0,
            y: 0,
            width: 120,
            height: 140,
        };
        let _ = q.evaluate(&dark, bounds);
        let q2 = q.evaluate(&bright, bounds);
        assert!(q2.is_animating);
        assert!(q2.motion_energy > MOTION_ANIM_TAU);
    }

    #[test]
    fn single_piece_flight_marks_animating() {
        let mut q = QualityEvaluator::default();
        let frame_a = solid_frame(180, 200, 120);
        let mut frame_b = solid_frame(180, 200, 120);
        // Simulate a single piece moving into one 20x20 cell (~1% of board area).
        for y in 20..40 {
            for x in 20..40 {
                let idx = (y * 180 + x) * 4;
                frame_b.data[idx] = 220;
                frame_b.data[idx + 1] = 220;
                frame_b.data[idx + 2] = 220;
            }
        }
        let bounds = Rect {
            x: 0,
            y: 0,
            width: 180,
            height: 200,
        };
        let _ = q.evaluate(&frame_a, bounds);
        let q2 = q.evaluate(&frame_b, bounds);
        assert!(
            q2.motion_energy < MOTION_ANIM_TAU,
            "global mean should stay small"
        );
        assert!(
            q2.is_animating,
            "9x10 tile-max motion should detect single-piece flight"
        );
    }
}
