//! Stage 1: Vision v2 8-keypoint dual-half board locator (`[1, 3, 320, 320]`).
//!
//! Outputs canonical 8 keypoints `[TL, TR, RR_top, RL_top, RL_bot, RR_bot, BR, BL]`,
//! per-keypoint visibility logits, and board presence logit, producing a
//! [`BoardGeometry`] with dual-half homographies (`from_eight_keypoints`).

use crate::geometry::BoardGeometry;
use crate::image::RgbaFrame;
use crate::VisionError;

pub const DEFAULT_BOARD_LOC_INPUT: usize = 320;

#[derive(Clone, Debug)]
pub struct BoardCornerPrediction {
    pub corners_8: [(f64, f64); 8],
    pub corner_vis: [f32; 8],
    pub board_score: f32,
    pub geometry: Option<BoardGeometry>,
}

pub trait BoardCornerBackend: Send + Sync {
    fn name(&self) -> &str;
    fn locate(&mut self, frame: &RgbaFrame) -> Result<BoardCornerPrediction, VisionError>;
}

#[derive(Clone, Debug)]
pub struct MockBoardCornerLocator {
    pub prediction: BoardCornerPrediction,
}

impl BoardCornerBackend for MockBoardCornerLocator {
    fn name(&self) -> &str {
        "mock-board-loc"
    }

    fn locate(&mut self, _frame: &RgbaFrame) -> Result<BoardCornerPrediction, VisionError> {
        Ok(self.prediction.clone())
    }
}

#[inline]
pub fn sigmoid_f32(x: f32) -> f32 {
    1.0 / (1.0 + (-x).exp())
}

/// Letterbox RGBA frame directly into a caller-provided `[3 * dim * dim]` NCHW RGB float32
/// buffer in `[0, 1]` with `114/255` padding, avoiding per-frame heap allocations.
pub fn letterbox_frame_nchw_into(
    frame: &RgbaFrame,
    dim: usize,
    tensor: &mut [f32],
) -> (f32, f32, f32) {
    let scale =
        (dim as f32 / frame.width.max(1) as f32).min(dim as f32 / frame.height.max(1) as f32);
    let rw = ((frame.width as f32 * scale).round() as u32).clamp(1, dim as u32);
    let rh = ((frame.height as f32 * scale).round() as u32).clamp(1, dim as u32);
    let pad_x = (dim as u32).saturating_sub(rw) / 2;
    let pad_y = (dim as u32).saturating_sub(rh) / 2;

    let plane = dim * dim;
    let required = 3 * plane;
    debug_assert!(tensor.len() >= required);
    if tensor.len() < required {
        return (scale, pad_x as f32, pad_y as f32);
    }
    tensor[..required].fill(114.0f32 / 255.0);
    const INV_255: f32 = 1.0 / 255.0;

    if scale < 0.5 && frame.width > 0 && frame.height > 0 {
        let src_w = frame.width as usize;
        let src_h = frame.height as usize;
        let fx = src_w as f32 / rw as f32;
        let fy = src_h as f32 / rh as f32;
        for y in 0..rh as usize {
            let yd = y + pad_y as usize;
            if yd >= dim {
                continue;
            }
            let sy0 = y as f32 * fy;
            let sy1 = ((y + 1) as f32 * fy).min(src_h as f32);
            let iy0 = sy0.floor() as usize;
            let iy1 = (sy1.ceil() as usize).min(src_h);
            for x in 0..rw as usize {
                let xd = x + pad_x as usize;
                if xd >= dim {
                    continue;
                }
                let sx0 = x as f32 * fx;
                let sx1 = ((x + 1) as f32 * fx).min(src_w as f32);
                let ix0 = sx0.floor() as usize;
                let ix1 = (sx1.ceil() as usize).min(src_w);
                let mut r_sum = 0.0f32;
                let mut g_sum = 0.0f32;
                let mut b_sum = 0.0f32;
                let mut w_sum = 0.0f32;
                for iy in iy0..iy1 {
                    let wy = (sy1.min((iy + 1) as f32) - sy0.max(iy as f32)).max(0.0);
                    if wy <= 0.0 {
                        continue;
                    }
                    let row_off = iy * src_w;
                    for ix in ix0..ix1 {
                        let wx = (sx1.min((ix + 1) as f32) - sx0.max(ix as f32)).max(0.0);
                        let w = wx * wy;
                        if w <= 0.0 {
                            continue;
                        }
                        let s = (row_off + ix) * 4;
                        r_sum += frame.data[s] as f32 * w;
                        g_sum += frame.data[s + 1] as f32 * w;
                        b_sum += frame.data[s + 2] as f32 * w;
                        w_sum += w;
                    }
                }
                let inv_w = if w_sum > 0.0 { INV_255 / w_sum } else { 0.0 };
                let d = yd * dim + xd;
                tensor[d] = (r_sum * inv_w).clamp(0.0, 1.0);
                tensor[plane + d] = (g_sum * inv_w).clamp(0.0, 1.0);
                tensor[2 * plane + d] = (b_sum * inv_w).clamp(0.0, 1.0);
            }
        }
    } else {
        let resized = frame.resize_bilinear(rw, rh);
        for y in 0..rh as usize {
            let yd = y + pad_y as usize;
            if yd >= dim {
                continue;
            }
            for x in 0..rw as usize {
                let xd = x + pad_x as usize;
                if xd >= dim {
                    continue;
                }
                let s = (y * rw as usize + x) * 4;
                let d = yd * dim + xd;
                tensor[d] = resized.data[s] as f32 * INV_255;
                tensor[plane + d] = resized.data[s + 1] as f32 * INV_255;
                tensor[2 * plane + d] = resized.data[s + 2] as f32 * INV_255;
            }
        }
    }
    (scale, pad_x as f32, pad_y as f32)
}

/// Letterbox RGBA frame into a freshly allocated `[1, 3, dim, dim]` NCHW RGB float32 vector.
pub fn letterbox_frame_nchw(frame: &RgbaFrame, dim: usize) -> (Vec<f32>, f32, f32, f32) {
    let mut tensor = vec![0.0f32; 3 * dim * dim];
    let (scale, pad_x, pad_y) = letterbox_frame_nchw_into(frame, dim, &mut tensor);
    (tensor, scale, pad_x, pad_y)
}

/// Repair a single outlier outer corner (e.g., Rook pull on full opening boards)
/// using mirrored river-axis symmetry while preserving symmetric 3D camera trapezoids.
pub fn regularize_eight_keypoints(pts: [(f64, f64); 8]) -> [(f64, f64); 8] {
    let dist = |a: (f64, f64), b: (f64, f64)| (a.0 - b.0).hypot(a.1 - b.1);
    let mut sides = [
        dist(pts[0], pts[3]),
        dist(pts[1], pts[2]),
        dist(pts[7], pts[4]),
        dist(pts[6], pts[5]),
    ];
    sides.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let h_ref = 0.5 * (sides[1] + sides[2]);
    if !h_ref.is_finite() || h_ref < 1e-3 {
        return pts;
    }

    let mut out = pts;
    // (outer_l, outer_r, river_l, river_r, opp_outer_l, opp_outer_r, opp_river_l, opp_river_r)
    let halves = [(0, 1, 3, 2, 7, 6, 4, 5), (7, 6, 4, 5, 0, 1, 3, 2)];
    for (ol, or, rl, rr, ool, oor, orl, orr) in halves {
        let p_ol = pts[ol];
        let p_or = pts[or];
        let p_rl = pts[rl];
        let p_rr = pts[rr];
        let riv_dx = p_rr.0 - p_rl.0;
        let riv_dy = p_rr.1 - p_rl.1;
        let riv_len = riv_dx.hypot(riv_dy);
        if !riv_len.is_finite() || riv_len < 1e-3 {
            continue;
        }
        let ux = riv_dx / riv_len;
        let uy = riv_dy / riv_len;
        let nx = -uy;
        let ny = ux;

        let vl = (p_ol.0 - p_rl.0, p_ol.1 - p_rl.1);
        let vr = (p_or.0 - p_rr.0, p_or.1 - p_rr.1);
        let par_l = vl.0 * ux + vl.1 * uy;
        let perp_l = vl.0 * nx + vl.1 * ny;
        let par_r = vr.0 * ux + vr.1 * uy;
        let perp_r = vr.0 * nx + vr.1 * ny;

        let cand_l = (
            p_rl.0 + (-par_r) * ux + perp_r * nx,
            p_rl.1 + (-par_r) * uy + perp_r * ny,
        );
        let cand_r = (
            p_rr.0 + (-par_l) * ux + perp_l * nx,
            p_rr.1 + (-par_l) * uy + perp_l * ny,
        );

        let asym_err = dist(p_ol, cand_l);
        if asym_err <= 0.08 * h_ref {
            continue;
        }

        let opp_vl = (pts[ool].0 - pts[orl].0, pts[ool].1 - pts[orl].1);
        let opp_vr = (pts[oor].0 - pts[orr].0, pts[oor].1 - pts[orr].1);
        let pred_l = (p_rl.0 - opp_vl.0, p_rl.1 - opp_vl.1);
        let pred_r = (p_rr.0 - opp_vr.0, p_rr.1 - opp_vr.1);
        let score_l = dist(p_ol, pred_l) / h_ref;
        let score_r = dist(p_or, pred_r) / h_ref;

        if score_l > score_r * 1.8 + 0.03 {
            out[ol] = cand_l;
        } else if score_r > score_l * 1.8 + 0.03 {
            out[or] = cand_r;
        }
    }
    out
}

#[allow(clippy::too_many_arguments)]
pub fn decode_corner_outputs(
    corners_norm: &[f32],
    vis_logits: &[f32],
    pres_logit: f32,
    dim: usize,
    scale: f32,
    pad_x: f32,
    pad_y: f32,
    orig_w: f64,
    orig_h: f64,
) -> Result<BoardCornerPrediction, VisionError> {
    if corners_norm.len() < 16 || vis_logits.len() < 8 {
        return Err(VisionError::Detector(format!(
            "board corner output too short: corners={}, vis={}",
            corners_norm.len(),
            vis_logits.len()
        )));
    }
    let dim_f = dim as f64;
    let scale_f = scale.max(1e-6) as f64;
    let mut corners_8 = [(0.0f64, 0.0f64); 8];
    let mut corner_vis = [0.0f32; 8];
    for i in 0..8 {
        let x = ((corners_norm[i * 2] as f64 * dim_f - pad_x as f64) / scale_f).clamp(0.0, orig_w);
        let y =
            ((corners_norm[i * 2 + 1] as f64 * dim_f - pad_y as f64) / scale_f).clamp(0.0, orig_h);
        corners_8[i] = (x, y);
        corner_vis[i] = sigmoid_f32(vis_logits[i]);
    }
    let corners_8 = regularize_eight_keypoints(corners_8);
    let corners_8 = corners_8.map(|(x, y)| (x.clamp(0.0, orig_w), y.clamp(0.0, orig_h)));
    let board_score = sigmoid_f32(pres_logit);
    let geometry = if board_score >= 0.35 && is_valid_eight_quad(&corners_8, 24.0) {
        BoardGeometry::from_eight_keypoints(corners_8)
    } else {
        None
    };
    Ok(BoardCornerPrediction {
        corners_8,
        corner_vis,
        board_score,
        geometry,
    })
}

fn is_valid_eight_quad(pts: &[(f64, f64); 8], min_span: f64) -> bool {
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for &(x, y) in pts {
        if !x.is_finite() || !y.is_finite() {
            return false;
        }
        min_x = min_x.min(x);
        max_x = max_x.max(x);
        min_y = min_y.min(y);
        max_y = max_y.max(y);
    }
    if (max_x - min_x) < min_span || (max_y - min_y) < min_span {
        return false;
    }
    let quad_area = |q: [(f64, f64); 4]| -> f64 {
        let mut s = 0.0;
        for i in 0..4 {
            let (x1, y1) = q[i];
            let (x2, y2) = q[(i + 1) % 4];
            s += x1 * y2 - x2 * y1;
        }
        0.5 * s
    };
    let a_top = quad_area([pts[0], pts[1], pts[2], pts[3]]);
    let a_bot = quad_area([pts[4], pts[5], pts[6], pts[7]]);
    a_top.abs() > min_span * 2.0 && a_bot.abs() > min_span * 2.0 && (a_top * a_bot) > 0.0
}

#[cfg(feature = "ai")]
mod tract_loc_impl {
    use std::path::Path;
    use std::sync::Arc;

    use tract_onnx::prelude::*;

    use super::{
        decode_corner_outputs, letterbox_frame_nchw_into, BoardCornerBackend,
        BoardCornerPrediction, DEFAULT_BOARD_LOC_INPUT,
    };
    use crate::image::RgbaFrame;
    use crate::VisionError;

    type TractPlan = SimplePlan<TypedFact, Box<dyn TypedOp>, Graph<TypedFact, Box<dyn TypedOp>>>;

    pub struct TractBoardCornerLocator {
        model_id: String,
        input_dim: usize,
        plan: TractPlan,
        /// Reusable aligned `[1, 3, dim, dim]` input tensor to avoid per-frame allocations.
        input_tensor: Arc<Tensor>,
    }

    impl TractBoardCornerLocator {
        pub fn load_onnx(
            model_path: &Path,
            model_id: impl Into<String>,
            input_dim: usize,
        ) -> Result<Self, VisionError> {
            let input_dim = if input_dim == 0 {
                DEFAULT_BOARD_LOC_INPUT
            } else {
                input_dim.clamp(160, 640)
            };
            let plan = tract_onnx::onnx()
                .model_for_path(model_path)
                .map_err(|e| {
                    VisionError::Detector(format!("load loc onnx {}: {e}", model_path.display()))
                })?
                .with_input_fact(0, f32::fact([1, 3, input_dim, input_dim]).into())
                .map_err(|e| VisionError::Detector(format!("loc input fact: {e}")))?
                .into_optimized()
                .map_err(|e| VisionError::Detector(format!("optimize loc onnx: {e}")))?
                .into_runnable()
                .map_err(|e| VisionError::Detector(format!("runnable loc onnx: {e}")))?;
            let input_tensor = Arc::new(
                Tensor::zero::<f32>(&[1, 3, input_dim, input_dim])
                    .map_err(|e| VisionError::Detector(format!("alloc loc input tensor: {e}")))?,
            );

            Ok(Self {
                model_id: model_id.into(),
                input_dim,
                plan,
                input_tensor,
            })
        }
    }

    impl BoardCornerBackend for TractBoardCornerLocator {
        fn name(&self) -> &str {
            &self.model_id
        }

        fn locate(&mut self, frame: &RgbaFrame) -> Result<BoardCornerPrediction, VisionError> {
            if frame.width == 0 || frame.height == 0 {
                return Err(VisionError::InvalidImage("empty frame".into()));
            }
            let dim = self.input_dim;
            let (scale, pad_x, pad_y) = {
                let tensor = Arc::make_mut(&mut self.input_tensor);
                let buf = tensor
                    .as_slice_mut::<f32>()
                    .map_err(|e| VisionError::Detector(e.to_string()))?;
                letterbox_frame_nchw_into(frame, dim, buf)
            };
            let outputs = self
                .plan
                .run(tvec!(TValue::Const(Arc::clone(&self.input_tensor))))
                .map_err(|e| VisionError::Detector(format!("loc onnx inference: {e}")))?;
            if outputs.len() < 3 {
                return Err(VisionError::Detector(format!(
                    "expected 3 outputs from BoardCornerNet, got {}",
                    outputs.len()
                )));
            }
            let c_view = outputs[0]
                .to_array_view::<f32>()
                .map_err(|e| VisionError::Detector(format!("corners view: {e}")))?;
            let v_view = outputs[1]
                .to_array_view::<f32>()
                .map_err(|e| VisionError::Detector(format!("vis view: {e}")))?;
            let p_view = outputs[2]
                .to_array_view::<f32>()
                .map_err(|e| VisionError::Detector(format!("pres view: {e}")))?;
            let c_slice = c_view.as_slice().unwrap_or(&[]);
            let v_slice = v_view.as_slice().unwrap_or(&[]);
            let pres_logit = p_view
                .as_slice()
                .and_then(|s| s.first().copied())
                .unwrap_or(-10.0);

            decode_corner_outputs(
                c_slice,
                v_slice,
                pres_logit,
                dim,
                scale,
                pad_x,
                pad_y,
                frame.width as f64,
                frame.height as f64,
            )
        }
    }
}

#[cfg(feature = "ai")]
pub use tract_loc_impl::TractBoardCornerLocator;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn letterbox_box_downsample_averages_high_res() {
        let w = 800u32;
        let h = 1200u32;
        let mut data = vec![0u8; (w * h * 4) as usize];
        // Checkerboard of 0 and 255 in R channel -> area average should stay near 0.5
        for y in 0..h {
            for x in 0..w {
                let i = ((y * w + x) * 4) as usize;
                let v = if (x + y) % 2 == 0 { 0 } else { 255 };
                data[i] = v;
                data[i + 1] = 128;
                data[i + 2] = 64;
                data[i + 3] = 255;
            }
        }
        let frame = RgbaFrame {
            width: w,
            height: h,
            data,
        };
        let dim = 320usize;
        let (tensor, scale, pad_x, pad_y) = letterbox_frame_nchw(&frame, dim);
        assert!(scale < 0.5);
        assert_eq!(tensor.len(), 3 * dim * dim);
        assert!(tensor
            .iter()
            .all(|v| v.is_finite() && (0.0..=1.0).contains(v)));
        let cx = (pad_x as usize) + 100;
        let cy = (pad_y as usize) + 160;
        let r_mid = tensor[cy * dim + cx];
        let g_mid = tensor[dim * dim + cy * dim + cx];
        assert!(
            (r_mid - 0.5).abs() < 0.08,
            "expected averaged R~0.5, got {r_mid}"
        );
        assert!((g_mid - 128.0 / 255.0).abs() < 0.02, "got {g_mid}");
    }

    #[test]
    fn regularize_preserves_clean_and_3d_trapezoid_and_repairs_single_outlier() {
        // 1. Flat rectangle untouched
        let rect = [
            (100.0, 100.0),
            (500.0, 100.0),
            (500.0, 300.0),
            (100.0, 300.0),
            (100.0, 350.0),
            (500.0, 350.0),
            (500.0, 550.0),
            (100.0, 550.0),
        ];
        assert_eq!(regularize_eight_keypoints(rect), rect);

        // 2. Symmetric 3D camera trapezoid untouched (top narrower & shorter than bottom)
        let trap = [
            (160.0, 120.0),
            (440.0, 120.0),
            (470.0, 280.0),
            (130.0, 280.0),
            (120.0, 330.0),
            (480.0, 330.0),
            (530.0, 580.0),
            (70.0, 580.0),
        ];
        assert_eq!(regularize_eight_keypoints(trap), trap);

        // 3. Single-corner Rook pull on BL (idx 7) repaired cleanly
        let mut pulled = rect;
        pulled[7] = (180.0, 670.0);
        let fixed = regularize_eight_keypoints(pulled);
        let err = (fixed[7].0 - rect[7].0).hypot(fixed[7].1 - rect[7].1);
        assert!(err < 1e-6, "expected exact repair of idx 7, err={err}");
        for i in 0..7 {
            assert!((fixed[i].0 - pulled[i].0).hypot(fixed[i].1 - pulled[i].1) < 1e-6);
        }
    }
}
