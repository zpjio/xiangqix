//! Stage 2: Vision v2 full-board context recognizer (`BoardGridFormer`).
//!
//! Input:  `[90, 3, 64, 64]` locally perspective-rectified cell crops (`[0, 1]` RGB).
//! Outputs:
//!   - `cell_logits: [90, 15]` (temperature-calibrated logits baked into head)
//!   - `cell_occluded: [90, 1]` (per-cell occlusion probability after sigmoid)
//!   - `orient_logits: [2]` (keep vs 180°-flip orientation probabilities)
//!   - `cell_embed: [90, 64]` (L2-normalized metric embeddings)

use crate::cell_classifier::logits_to_board_cells;
use crate::geometry::{BoardGeometry, Orientation};
use crate::image::RgbaFrame;
use crate::template::CellDist;
use crate::VisionError;

pub const DEFAULT_BOARD_GRID_INPUT: usize = 64;
pub const DEFAULT_BOARD_GRID_CROP_SCALE: f64 = 1.08;

#[derive(Clone, Debug)]
pub struct BoardGridPrediction {
    pub cells: [[CellDist; 9]; 10],
    /// Per-square occlusion probability in `[0, 1]`, indexed `[rank][file]`.
    pub occluded: [[f32; 9]; 10],
    /// `[p_keep_orientation, p_flip_orientation]`.
    pub orient_probs: [f32; 2],
    /// L2-normalized metric embeddings in row-major `[rank * 9 + file]`.
    pub embeddings: Vec<[f32; 64]>,
}

impl BoardGridPrediction {
    pub fn occluded_count(&self, threshold: f32) -> usize {
        self.occluded
            .iter()
            .flatten()
            .filter(|&&p| p >= threshold)
            .count()
    }

    /// Count squares that are both flagged by the occlusion head (`occ >= occ_thresh`)
    /// and uncertain in piece classification (`top1_prob < max_conf_if_occluded`).
    /// Prevents false-positive occlusion lockouts on real-platform glows/shadows when
    /// the classifier already recognizes the board with high confidence.
    pub fn effective_occluded_count(&self, occ_thresh: f32, max_conf_if_occluded: f32) -> usize {
        let mut count = 0usize;
        for r in 0..10 {
            for f in 0..9 {
                if self.occluded[r][f] >= occ_thresh
                    && self.cells[r][f].argmax().1 < max_conf_if_occluded
                {
                    count += 1;
                }
            }
        }
        count
    }
}

pub trait BoardGridBackend: Send + Sync {
    fn name(&self) -> &str;
    fn recognize_board(
        &mut self,
        frame: &RgbaFrame,
        geom: &BoardGeometry,
        orientation: Orientation,
    ) -> Result<BoardGridPrediction, VisionError>;
}

#[derive(Clone, Debug)]
pub struct MockBoardGridRecognizer {
    pub prediction: BoardGridPrediction,
}

impl BoardGridBackend for MockBoardGridRecognizer {
    fn name(&self) -> &str {
        "mock-board-grid"
    }

    fn recognize_board(
        &mut self,
        _frame: &RgbaFrame,
        _geom: &BoardGeometry,
        _orientation: Orientation,
    ) -> Result<BoardGridPrediction, VisionError> {
        Ok(self.prediction.clone())
    }
}

pub fn decode_board_grid_outputs(
    cell_logits: &[f32],
    occ_logits: &[f32],
    orient_logits: &[f32],
    embed_slice: &[f32],
) -> Result<BoardGridPrediction, VisionError> {
    let cells = logits_to_board_cells(cell_logits)?;
    if occ_logits.len() < 90 {
        return Err(VisionError::Detector(format!(
            "board grid occ_logits too short: expected >= 90, got {}",
            occ_logits.len()
        )));
    }
    let mut occluded = [[0.0f32; 9]; 10];
    for r in 0..10 {
        for f in 0..9 {
            let l = occ_logits[r * 9 + f];
            occluded[r][f] = 1.0 / (1.0 + (-l).exp());
        }
    }

    let orient_probs = if orient_logits.len() >= 2 {
        let a = orient_logits[0];
        let b = orient_logits[1];
        let m = a.max(b);
        let ea = (a - m).exp();
        let eb = (b - m).exp();
        let s = (ea + eb).max(1e-6);
        [ea / s, eb / s]
    } else {
        [0.5, 0.5]
    };

    let mut embeddings = Vec::with_capacity(90);
    if embed_slice.len() >= 90 * 64 {
        for i in 0..90 {
            let mut v = [0.0f32; 64];
            v.copy_from_slice(&embed_slice[i * 64..(i + 1) * 64]);
            embeddings.push(v);
        }
    }

    Ok(BoardGridPrediction {
        cells,
        occluded,
        orient_probs,
        embeddings,
    })
}

#[cfg(feature = "ai")]
mod tract_grid_impl {
    use std::path::Path;
    use std::sync::Arc;

    use tract_onnx::prelude::*;

    use super::{
        decode_board_grid_outputs, BoardGridBackend, BoardGridPrediction,
        DEFAULT_BOARD_GRID_CROP_SCALE, DEFAULT_BOARD_GRID_INPUT,
    };
    use crate::geometry::{sample_board_cells_rectified_nchw_into, BoardGeometry, Orientation};
    use crate::image::RgbaFrame;
    use crate::VisionError;

    type TractPlan = SimplePlan<TypedFact, Box<dyn TypedOp>, Graph<TypedFact, Box<dyn TypedOp>>>;

    pub struct TractBoardGridRecognizer {
        model_id: String,
        input_dim: usize,
        crop_scale: f64,
        plan: TractPlan,
        /// Reusable aligned `[90, 3, dim, dim]` input tensor to avoid ~4.4 MB per-frame allocs.
        input_tensor: Arc<Tensor>,
    }

    impl TractBoardGridRecognizer {
        pub fn load_onnx(
            model_path: &Path,
            model_id: impl Into<String>,
            input_dim: usize,
        ) -> Result<Self, VisionError> {
            let input_dim = if input_dim == 0 {
                DEFAULT_BOARD_GRID_INPUT
            } else {
                input_dim.clamp(32, 128)
            };
            let plan = tract_onnx::onnx()
                .model_for_path(model_path)
                .map_err(|e| {
                    VisionError::Detector(format!("load grid onnx {}: {e}", model_path.display()))
                })?
                .with_input_fact(0, f32::fact([90, 3, input_dim, input_dim]).into())
                .map_err(|e| VisionError::Detector(format!("grid input fact: {e}")))?
                .into_optimized()
                .map_err(|e| VisionError::Detector(format!("optimize grid onnx: {e}")))?
                .into_runnable()
                .map_err(|e| VisionError::Detector(format!("runnable grid onnx: {e}")))?;
            let input_tensor = Arc::new(
                Tensor::zero::<f32>(&[90, 3, input_dim, input_dim])
                    .map_err(|e| VisionError::Detector(format!("alloc grid input tensor: {e}")))?,
            );

            Ok(Self {
                model_id: model_id.into(),
                input_dim,
                crop_scale: DEFAULT_BOARD_GRID_CROP_SCALE,
                plan,
                input_tensor,
            })
        }
    }

    impl BoardGridBackend for TractBoardGridRecognizer {
        fn name(&self) -> &str {
            &self.model_id
        }

        fn recognize_board(
            &mut self,
            frame: &RgbaFrame,
            geom: &BoardGeometry,
            orientation: Orientation,
        ) -> Result<BoardGridPrediction, VisionError> {
            if frame.width == 0 || frame.height == 0 {
                return Err(VisionError::InvalidImage("empty frame".into()));
            }
            let dim = self.input_dim;
            {
                let tensor = Arc::make_mut(&mut self.input_tensor);
                let buf = tensor
                    .as_slice_mut::<f32>()
                    .map_err(|e| VisionError::Detector(e.to_string()))?;
                sample_board_cells_rectified_nchw_into(
                    frame,
                    geom,
                    orientation,
                    dim,
                    self.crop_scale,
                    buf,
                );
            }
            let outputs = self
                .plan
                .run(tvec!(TValue::Const(Arc::clone(&self.input_tensor))))
                .map_err(|e| VisionError::Detector(format!("grid onnx inference: {e}")))?;
            if outputs.len() < 4 {
                return Err(VisionError::Detector(format!(
                    "expected 4 outputs from BoardGridFormer, got {}",
                    outputs.len()
                )));
            }
            let l_view = outputs[0]
                .to_array_view::<f32>()
                .map_err(|e| VisionError::Detector(format!("cell_logits view: {e}")))?;
            let o_view = outputs[1]
                .to_array_view::<f32>()
                .map_err(|e| VisionError::Detector(format!("cell_occluded view: {e}")))?;
            let ori_view = outputs[2]
                .to_array_view::<f32>()
                .map_err(|e| VisionError::Detector(format!("orient_logits view: {e}")))?;
            let emb_view = outputs[3]
                .to_array_view::<f32>()
                .map_err(|e| VisionError::Detector(format!("cell_embed view: {e}")))?;

            decode_board_grid_outputs(
                l_view.as_slice().unwrap_or(&[]),
                o_view.as_slice().unwrap_or(&[]),
                ori_view.as_slice().unwrap_or(&[]),
                emb_view.as_slice().unwrap_or(&[]),
            )
        }
    }
}

#[cfg(feature = "ai")]
pub use tract_grid_impl::TractBoardGridRecognizer;
