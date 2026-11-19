use serde::{Deserialize, Serialize};

use crate::image::{GrayImage, RgbaFrame};
use crate::locate::Rect;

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

        let motion_energy = if let Some(prev) = &self.prev_roi {
            if prev.width == roi.width && prev.height == roi.height && !roi.data.is_empty() {
                let mut diff_sum = 0u64;
                let mut cnt = 0u64;
                for (a, b) in prev.data.iter().zip(roi.data.iter()).step_by(4) {
                    diff_sum += a.abs_diff(*b) as u64;
                    cnt += 1;
                }
                if cnt > 0 {
                    diff_sum as f32 / cnt as f32
                } else {
                    0.0
                }
            } else {
                0.0
            }
        } else {
            0.0
        };

        self.prev_roi = Some(roi);
        FrameQuality {
            blur_score,
            mean_luma,
            is_exposed_bad,
            motion_energy,
            is_animating: motion_energy > 9.5,
        }
    }

    pub fn reset(&mut self) {
        self.prev_roi = None;
    }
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
            x += 2;
        }
        y += 2;
    }
    let var = if n > 0 {
        let m = lap_sum / n as f64;
        (lap_sq / n as f64 - m * m).max(0.0) as f32
    } else {
        0.0
    };
    (mean, var)
}
