//! Lightweight 15-class Xiangqi cell classifier backend (`[N, 3, 48, 48]` -> `[N, 15]`).
//!
//! Pairs with [`crate::locate::RoiTracker`] (`BoardGeometry`) to classify all 90 grid cells
//! in a single batched ONNX forward pass. Class indices match [`crate::template::CellClass`]:
//! `0 = Empty`, `1..=7 = Red R,N,B,A,K,C,P`, `8..=14 = Black r,n,b,a,k,c,p`.

use xq_rules::{Square, FILES, RANKS};

use crate::geometry::{BoardGeometry, Orientation};
use crate::image::RgbaFrame;
use crate::template::{CellClass, CellDist};
use crate::VisionError;

/// Default spatial input resolution for the lightweight cell classifier (`48x48` RGB).
pub const DEFAULT_CELL_CLS_INPUT: usize = 48;

/// Square crop side length relative to `min(cell_pitch_x, cell_pitch_y)`.
/// Must match `tools/vision/extract_cells.py` (`--cell-scale 1.05`).
pub const CELL_CLS_CROP_SCALE: f64 = 1.05;

/// Pluggable 90-cell 15-class classifier backend (ONNX or mock).
pub trait CellClassifierBackend: Send + Sync {
    fn name(&self) -> &str;

    fn classify_board(
        &mut self,
        frame: &RgbaFrame,
        geom: &BoardGeometry,
        orientation: Orientation,
    ) -> Result<[[CellDist; 9]; 10], VisionError>;
}

/// Deterministic mock cell classifier for unit & fusion testing.
#[derive(Clone, Debug, Default)]
pub struct MockCellClassifier {
    pub cells: [[CellDist; 9]; 10],
}

impl CellClassifierBackend for MockCellClassifier {
    fn name(&self) -> &str {
        "mock-cell-cls"
    }

    fn classify_board(
        &mut self,
        _frame: &RgbaFrame,
        _geom: &BoardGeometry,
        _orientation: Orientation,
    ) -> Result<[[CellDist; 9]; 10], VisionError> {
        Ok(self.cells)
    }
}

/// Extract all 90 board cells into a caller-provided NCHW buffer (`len >= 90 * 3 * dim * dim`).
pub fn extract_cell_rgb_nchw_into(
    frame: &RgbaFrame,
    geom: &BoardGeometry,
    orientation: Orientation,
    input_dim: usize,
    tensor: &mut [f32],
) {
    let dim = input_dim.max(8);
    let plane = dim * dim;
    let cell_stride = 3 * plane;
    let required = 90 * cell_stride;
    debug_assert!(tensor.len() >= required);
    if tensor.len() < required {
        return;
    }

    let half_w = 0.5 * geom.cell_pitch_x * CELL_CLS_CROP_SCALE;
    let half_h = 0.5 * geom.cell_pitch_y * CELL_CLS_CROP_SCALE;
    let max_x = frame.width.saturating_sub(1) as f64;
    let max_y = frame.height.saturating_sub(1) as f64;
    const INV_255: f32 = 1.0 / 255.0;

    for rank in 0..RANKS {
        for file in 0..FILES {
            let cell_idx = (rank as usize) * (FILES as usize) + (file as usize);
            let sq = Square::new(file, rank).expect("valid square");
            let base = cell_idx * cell_stride;
            let Some((cx, cy)) = geom.square_to_image(sq, orientation) else {
                tensor[base..base + cell_stride].fill(0.0);
                continue;
            };
            let x0 = cx - half_w;
            let y0 = cy - half_h;
            let span_x = 2.0 * half_w;
            let span_y = 2.0 * half_h;

            for py in 0..dim {
                let sy = (y0 + ((py as f64 + 0.5) / dim as f64) * span_y).clamp(0.0, max_y);
                for px in 0..dim {
                    let sx = (x0 + ((px as f64 + 0.5) / dim as f64) * span_x).clamp(0.0, max_x);
                    let [r, g, b] = sample_rgb_bilinear(frame, sx, sy);
                    let dst = py * dim + px;
                    tensor[base + dst] = r * INV_255;
                    tensor[base + plane + dst] = g * INV_255;
                    tensor[base + 2 * plane + dst] = b * INV_255;
                }
            }
        }
    }
}

/// Extract all 90 board cells in row-major `(rank 0..10, file 0..9)` order into a
/// contiguous NCHW `f32` tensor `[90, 3, input_dim, input_dim]` with RGB values in `[0.0, 1.0]`.
pub fn extract_cell_rgb_nchw(
    frame: &RgbaFrame,
    geom: &BoardGeometry,
    orientation: Orientation,
    input_dim: usize,
) -> Vec<f32> {
    let dim = input_dim.max(8);
    let mut tensor = vec![0.0f32; 90 * 3 * dim * dim];
    extract_cell_rgb_nchw_into(frame, geom, orientation, dim, &mut tensor);
    tensor
}

#[inline]
fn sample_rgb_bilinear(frame: &RgbaFrame, x: f64, y: f64) -> [f32; 3] {
    if frame.width == 0 || frame.height == 0 {
        return [0.0; 3];
    }
    let w = frame.width as usize;
    let h = frame.height as usize;
    let x0 = (x.floor() as isize).clamp(0, (w - 1) as isize) as usize;
    let y0 = (y.floor() as isize).clamp(0, (h - 1) as isize) as usize;
    let x1 = (x0 + 1).min(w - 1);
    let y1 = (y0 + 1).min(h - 1);
    let fx = (x - x0 as f64).clamp(0.0, 1.0) as f32;
    let fy = (y - y0 as f64).clamp(0.0, 1.0) as f32;

    let o00 = (y0 * w + x0) * 4;
    let o10 = (y0 * w + x1) * 4;
    let o01 = (y1 * w + x0) * 4;
    let o11 = (y1 * w + x1) * 4;

    let w00 = (1.0 - fx) * (1.0 - fy);
    let w10 = fx * (1.0 - fy);
    let w01 = (1.0 - fx) * fy;
    let w11 = fx * fy;

    let mut out = [0.0f32; 3];
    for (c, val) in out.iter_mut().enumerate() {
        *val = frame.data[o00 + c] as f32 * w00
            + frame.data[o10 + c] as f32 * w10
            + frame.data[o01 + c] as f32 * w01
            + frame.data[o11 + c] as f32 * w11;
    }
    out
}

/// Convert a flat `[90 * 15]` logits slice into `[[CellDist; 9]; 10]` via softmax.
pub fn logits_to_board_cells(logits: &[f32]) -> Result<[[CellDist; 9]; 10], VisionError> {
    if logits.len() < 90 * 15 {
        return Err(VisionError::Detector(format!(
            "cell classifier output too short: expected >= {}, got {}",
            90 * 15,
            logits.len()
        )));
    }
    let mut cells = [[CellDist::uniform(); 9]; 10];
    for (rank, row) in cells.iter_mut().enumerate() {
        for (file, dist) in row.iter_mut().enumerate() {
            let off = (rank * (FILES as usize) + file) * 15;
            let mut scores = [0.0f32; 15];
            scores.copy_from_slice(&logits[off..off + 15]);
            *dist = CellDist::from_scores(&scores, 1.0);
        }
    }
    Ok(cells)
}

/// Helper for tests and zero-shot verification: build a `[[CellDist; 9]; 10]` with a
/// confident class at every square matching a given [`xq_rules::Position`].
pub fn cells_from_position(pos: &xq_rules::Position, top_prob: f32) -> [[CellDist; 9]; 10] {
    let top = top_prob.clamp(0.1, 0.999);
    let rest = (1.0 - top) / 14.0;
    let mut cells = [[CellDist::uniform(); 9]; 10];
    for rank in 0..RANKS {
        for file in 0..FILES {
            let sq = Square::new(file, rank).expect("valid square");
            let cls = CellClass::from_piece(pos.get(sq));
            let mut probs = [rest; 15];
            probs[cls.index()] = top;
            cells[rank as usize][file as usize] = CellDist { probs };
        }
    }
    cells
}

#[cfg(feature = "ai")]
mod tract_cell_impl {
    use std::path::Path;
    use std::sync::Arc;

    use tract_onnx::prelude::*;

    use super::{
        extract_cell_rgb_nchw_into, logits_to_board_cells, CellClassifierBackend,
        DEFAULT_CELL_CLS_INPUT,
    };
    use crate::geometry::{BoardGeometry, Orientation};
    use crate::image::RgbaFrame;
    use crate::template::CellDist;
    use crate::VisionError;

    type TractPlan = SimplePlan<TypedFact, Box<dyn TypedOp>, Graph<TypedFact, Box<dyn TypedOp>>>;

    /// Batched 90-cell 15-class ONNX classifier powered by `tract-onnx`.
    pub struct TractCellClassifier {
        model_id: String,
        input_dim: usize,
        plan: TractPlan,
        /// Reusable aligned `[90, 3, dim, dim]` input tensor to avoid per-frame allocations.
        input_tensor: Arc<Tensor>,
    }

    impl TractCellClassifier {
        pub fn load_onnx(
            model_path: &Path,
            model_id: impl Into<String>,
            input_dim: usize,
        ) -> Result<Self, VisionError> {
            let input_dim = if input_dim == 0 {
                DEFAULT_CELL_CLS_INPUT
            } else {
                input_dim.clamp(24, 128)
            };
            let model = tract_onnx::onnx()
                .model_for_path(model_path)
                .map_err(|e| {
                    VisionError::Detector(format!("load cell onnx {}: {e}", model_path.display()))
                })?
                .with_input_fact(0, f32::fact([90, 3, input_dim, input_dim]).into())
                .map_err(|e| VisionError::Detector(format!("cell input fact: {e}")))?
                .into_optimized()
                .map_err(|e| VisionError::Detector(format!("optimize cell onnx: {e}")))?
                .into_runnable()
                .map_err(|e| VisionError::Detector(format!("runnable cell onnx: {e}")))?;
            let input_tensor = Arc::new(
                Tensor::zero::<f32>(&[90, 3, input_dim, input_dim])
                    .map_err(|e| VisionError::Detector(format!("alloc cell input tensor: {e}")))?,
            );

            Ok(Self {
                model_id: model_id.into(),
                input_dim,
                plan: model,
                input_tensor,
            })
        }
    }

    impl CellClassifierBackend for TractCellClassifier {
        fn name(&self) -> &str {
            &self.model_id
        }

        fn classify_board(
            &mut self,
            frame: &RgbaFrame,
            geom: &BoardGeometry,
            orientation: Orientation,
        ) -> Result<[[CellDist; 9]; 10], VisionError> {
            if frame.width == 0 || frame.height == 0 {
                return Err(VisionError::InvalidImage("empty frame".into()));
            }
            let dim = self.input_dim;
            {
                let tensor = Arc::make_mut(&mut self.input_tensor);
                let buf = tensor
                    .as_slice_mut::<f32>()
                    .map_err(|e| VisionError::Detector(e.to_string()))?;
                extract_cell_rgb_nchw_into(frame, geom, orientation, dim, buf);
            }
            let outputs = self
                .plan
                .run(tvec!(TValue::Const(Arc::clone(&self.input_tensor))))
                .map_err(|e| VisionError::Detector(format!("cell onnx inference: {e}")))?;
            let out_tensor = outputs[0]
                .to_array_view::<f32>()
                .map_err(|e| VisionError::Detector(format!("cell output view: {e}")))?;
            let slice = out_tensor.as_slice().ok_or_else(|| {
                VisionError::Detector("cell classifier output is not contiguous".into())
            })?;
            logits_to_board_cells(slice)
        }
    }
}

#[cfg(feature = "ai")]
pub use tract_cell_impl::TractCellClassifier;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extract_cell_rgb_nchw_produces_expected_shape_and_normalized_range() {
        let mut rgba = vec![0u8; 400 * 440 * 4];
        for px in rgba.chunks_exact_mut(4) {
            px[0] = 200;
            px[1] = 100;
            px[2] = 50;
            px[3] = 255;
        }
        let frame = RgbaFrame::new(400, 440, rgba).expect("frame");
        let geom = BoardGeometry::from_affine(40.0, 40.0, 40.0, 40.0);
        let tensor = extract_cell_rgb_nchw(&frame, &geom, Orientation::RedBottom, 48);
        assert_eq!(tensor.len(), 90 * 3 * 48 * 48);
        let plane = 48 * 48;
        assert!((tensor[0] - 200.0 / 255.0).abs() < 1e-4);
        assert!((tensor[plane] - 100.0 / 255.0).abs() < 1e-4);
        assert!((tensor[2 * plane] - 50.0 / 255.0).abs() < 1e-4);
    }

    #[test]
    fn logits_to_board_cells_maps_argmax_and_rejects_short_buffer() {
        assert!(logits_to_board_cells(&[0.0; 100]).is_err());

        let mut logits = vec![-2.0f32; 90 * 15];
        // rank 0, file 4 -> RedKing (class 5)
        logits[4 * 15 + CellClass::RedKing.index()] = 6.0;
        // rank 9, file 4 -> BlackKing (class 12)
        logits[(9 * 9 + 4) * 15 + CellClass::BlackKing.index()] = 6.0;

        let cells = logits_to_board_cells(&logits).expect("cells");
        assert_eq!(cells[0][4].argmax().0, CellClass::RedKing);
        assert!(cells[0][4].argmax().1 > 0.95);
        assert_eq!(cells[9][4].argmax().0, CellClass::BlackKing);
        assert!(cells[9][4].argmax().1 > 0.95);
    }
}
