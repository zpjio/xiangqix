use serde::{Deserialize, Serialize};
use xq_rules::{FILES, RANKS};

use crate::geometry::{BoardGeometry, Orientation};
use crate::image::RgbaFrame;
use crate::template::{CellClass, CellDist};
use crate::VisionError;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Detection {
    /// 0 = board, 1..=14 = pieces matching `CellClass`
    pub class_id: u8,
    pub conf: f32,
    pub x1: f32,
    pub y1: f32,
    pub x2: f32,
    pub y2: f32,
}

impl Detection {
    pub fn center(&self) -> (f64, f64) {
        (
            0.5 * (self.x1 as f64 + self.x2 as f64),
            0.5 * (self.y1 as f64 + self.y2 as f64),
        )
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct DetectorOutput {
    pub board_box: Option<[f32; 4]>,
    pub pieces: Vec<Detection>,
}

pub trait DetectorBackend: Send + Sync {
    fn name(&self) -> &str;
    fn detect(&mut self, frame: &RgbaFrame) -> Result<DetectorOutput, VisionError>;
}

/// Deterministic mock detector for unit & fusion testing.
#[derive(Clone, Debug, Default)]
pub struct MockDetector {
    pub output: DetectorOutput,
}

impl DetectorBackend for MockDetector {
    fn name(&self) -> &str {
        "mock"
    }

    fn detect(&mut self, _frame: &RgbaFrame) -> Result<DetectorOutput, VisionError> {
        Ok(self.output.clone())
    }
}

pub fn nms(mut dets: Vec<Detection>, iou_thresh: f32) -> Vec<Detection> {
    dets.sort_by(|a, b| b.conf.total_cmp(&a.conf));
    let mut kept: Vec<Detection> = Vec::with_capacity(dets.len());
    for det in dets {
        let suppress = kept.iter().any(|k| iou(&det, k) > iou_thresh);
        if !suppress {
            kept.push(det);
        }
    }
    kept
}

fn iou(a: &Detection, b: &Detection) -> f32 {
    let ix1 = a.x1.max(b.x1);
    let iy1 = a.y1.max(b.y1);
    let ix2 = a.x2.min(b.x2);
    let iy2 = a.y2.min(b.y2);
    let iw = (ix2 - ix1).max(0.0);
    let ih = (iy2 - iy1).max(0.0);
    let inter = iw * ih;
    let area_a = ((a.x2 - a.x1).max(0.0)) * ((a.y2 - a.y1).max(0.0));
    let area_b = ((b.x2 - b.x1).max(0.0)) * ((b.y2 - b.y1).max(0.0));
    let union = area_a + area_b - inter;
    if union > 1e-6 {
        inter / union
    } else {
        0.0
    }
}

/// Derive a grid geometry from detected board box + piece centers when edge grid locator struggles.
pub fn fit_grid_from_detections(out: &DetectorOutput) -> Option<BoardGeometry> {
    if out.pieces.len() >= 6 {
        let mut xs: Vec<f64> = out.pieces.iter().map(|p| p.center().0).collect();
        let mut ys: Vec<f64> = out.pieces.iter().map(|p| p.center().1).collect();
        xs.sort_by(f64::total_cmp);
        ys.sort_by(f64::total_cmp);
        let avg_w =
            out.pieces.iter().map(|p| (p.x2 - p.x1) as f64).sum::<f64>() / out.pieces.len() as f64;
        let avg_h =
            out.pieces.iter().map(|p| (p.y2 - p.y1) as f64).sum::<f64>() / out.pieces.len() as f64;
        if let Some([bx1, by1, bx2, by2]) = out.board_box {
            let bw = (bx2 - bx1) as f64;
            let bh = (by2 - by1) as f64;
            let dx = avg_w.max(bw / 9.2);
            let dy = avg_h.max(bh / 10.2);
            let x0 = bx1 as f64 + (bw - 8.0 * dx) * 0.5;
            let y0 = by1 as f64 + (bh - 9.0 * dy) * 0.5;
            if dx > 8.0 && dy > 8.0 {
                return Some(BoardGeometry::from_affine(x0, y0, dx, dy));
            }
        }
        let span_x = xs.last()? - xs.first()?;
        let span_y = ys.last()? - ys.first()?;
        if span_x > avg_w * 4.0 && span_y > avg_h * 5.0 && avg_w > 8.0 && avg_h > 8.0 {
            let dx = avg_w * 1.05;
            let dy = avg_h * 1.05;
            return Some(BoardGeometry::from_affine(xs[0], ys[0], dx, dy));
        }
    }
    let [bx1, by1, bx2, by2] = out.board_box?;
    let bw = (bx2 - bx1) as f64;
    let bh = (by2 - by1) as f64;
    if bw < 64.0 || bh < 72.0 {
        return None;
    }
    let dx = bw / 9.0;
    let dy = bh / 10.0;
    Some(BoardGeometry::from_affine(
        bx1 as f64 + 0.5 * dx,
        by1 as f64 + 0.5 * dy,
        dx,
        dy,
    ))
}

/// Snap piece detections onto the 9x10 grid and produce per-cell 15-class probability distributions.
pub fn detections_to_cells(
    out: &DetectorOutput,
    geom: &BoardGeometry,
    orientation: Orientation,
) -> [[CellDist; 9]; 10] {
    let mut scores = [[[-3.0f32; 15]; 9]; 10];
    for row in &mut scores {
        for cell in row {
            cell[0] = 1.2; // default prior toward Empty unless a piece snaps here
        }
    }

    if let Some(inv) = geom.h_img_from_board.invert() {
        for det in &out.pieces {
            let Some(cls) = CellClass::from_index(det.class_id as usize) else {
                continue;
            };
            if cls == CellClass::Empty {
                continue;
            }
            let (cx, cy) = det.center();
            let Some(sq) = geom.image_to_square_with_inv(&inv, cx, cy, orientation) else {
                continue;
            };
            let cell = &mut scores[sq.rank as usize][sq.file as usize];
            let conf = det.conf.clamp(0.05, 0.99);
            let logit = (conf / (1.0 - conf)).ln().clamp(-2.0, 5.0);
            if logit > cell[cls.index()] {
                cell[cls.index()] = logit;
                cell[0] = -logit * 0.8;
            }
        }
    }

    let mut out_cells = [[CellDist::uniform(); 9]; 10];
    for rank in 0..RANKS as usize {
        for file in 0..FILES as usize {
            out_cells[rank][file] = CellDist::from_scores(&scores[rank][file], 1.0);
        }
    }
    out_cells
}

#[cfg(feature = "ai")]
mod tract_impl {
    use std::path::Path;
    use std::sync::Arc;

    use tract_onnx::prelude::*;

    use super::{nms, Detection, DetectorBackend, DetectorOutput};
    use crate::image::RgbaFrame;
    use crate::VisionError;

    type TractPlan = SimplePlan<TypedFact, Box<dyn TypedOp>, Graph<TypedFact, Box<dyn TypedOp>>>;

    pub struct TractYoloDetector {
        model_id: String,
        input_dim: usize,
        conf_thresh: f32,
        iou_thresh: f32,
        plan: TractPlan,
        /// Reusable aligned `[1, 3, dim, dim]` input tensor to avoid per-frame allocations.
        input_tensor: Arc<Tensor>,
    }

    impl TractYoloDetector {
        pub fn load_onnx(
            model_path: &Path,
            model_id: impl Into<String>,
            input_dim: usize,
            conf_thresh: f32,
        ) -> Result<Self, VisionError> {
            let input_dim = input_dim.max(128);
            let model = tract_onnx::onnx()
                .model_for_path(model_path)
                .map_err(|e| {
                    VisionError::Detector(format!("load onnx {}: {e}", model_path.display()))
                })?
                .with_input_fact(0, f32::fact([1, 3, input_dim, input_dim]).into())
                .map_err(|e| VisionError::Detector(format!("input fact: {e}")))?
                .into_optimized()
                .map_err(|e| VisionError::Detector(format!("optimize onnx: {e}")))?
                .into_runnable()
                .map_err(|e| VisionError::Detector(format!("runnable onnx: {e}")))?;
            let input_tensor = Arc::new(
                Tensor::zero::<f32>(&[1, 3, input_dim, input_dim])
                    .map_err(|e| VisionError::Detector(format!("alloc yolo input tensor: {e}")))?,
            );

            Ok(Self {
                model_id: model_id.into(),
                input_dim,
                conf_thresh: conf_thresh.clamp(0.05, 0.95),
                iou_thresh: 0.45,
                plan: model,
                input_tensor,
            })
        }
    }

    impl DetectorBackend for TractYoloDetector {
        fn name(&self) -> &str {
            &self.model_id
        }

        fn detect(&mut self, frame: &RgbaFrame) -> Result<DetectorOutput, VisionError> {
            if frame.width == 0 || frame.height == 0 {
                return Err(VisionError::InvalidImage("empty frame".into()));
            }
            let dim = self.input_dim;
            let scale = (dim as f32 / frame.width as f32).min(dim as f32 / frame.height as f32);
            let rw = ((frame.width as f32 * scale).round() as u32).clamp(1, dim as u32);
            let rh = ((frame.height as f32 * scale).round() as u32).clamp(1, dim as u32);
            let pad_x = (dim as u32).saturating_sub(rw) / 2;
            let pad_y = (dim as u32).saturating_sub(rh) / 2;

            let resized = frame.resize_bilinear(rw, rh);
            {
                let tensor = Arc::make_mut(&mut self.input_tensor);
                let tensor_data = tensor
                    .as_slice_mut::<f32>()
                    .map_err(|e| VisionError::Detector(e.to_string()))?;
                tensor_data.fill(114.0f32 / 255.0);
                let plane = dim * dim;
                const INV_255: f32 = 1.0 / 255.0;
                for y in 0..rh as usize {
                    let y_dst = y + pad_y as usize;
                    if y_dst >= dim {
                        continue;
                    }
                    for x in 0..rw as usize {
                        let x_dst = x + pad_x as usize;
                        if x_dst >= dim {
                            continue;
                        }
                        let src_idx = (y * rw as usize + x) * 4;
                        let dst_idx = y_dst * dim + x_dst;
                        tensor_data[dst_idx] = resized.data[src_idx] as f32 * INV_255;
                        tensor_data[plane + dst_idx] = resized.data[src_idx + 1] as f32 * INV_255;
                        tensor_data[2 * plane + dst_idx] =
                            resized.data[src_idx + 2] as f32 * INV_255;
                    }
                }
            }

            let outputs = self
                .plan
                .run(tvec!(TValue::Const(Arc::clone(&self.input_tensor))))
                .map_err(|e| VisionError::Detector(format!("onnx inference: {e}")))?;

            let out_tensor = outputs[0]
                .to_array_view::<f32>()
                .map_err(|e| VisionError::Detector(format!("output view: {e}")))?;

            let shape = out_tensor.shape();
            let raw_dets = parse_yolo_output(
                out_tensor.as_slice().unwrap_or(&[]),
                shape,
                self.conf_thresh,
                scale,
                pad_x as f32,
                pad_y as f32,
                frame.width as f32,
                frame.height as f32,
            );

            let mut board_box: Option<[f32; 4]> = None;
            let mut best_board_conf = 0.0f32;
            let mut piece_dets = Vec::with_capacity(raw_dets.len());
            for det in raw_dets {
                if det.class_id == 0 {
                    if det.conf > best_board_conf {
                        best_board_conf = det.conf;
                        board_box = Some([det.x1, det.y1, det.x2, det.y2]);
                    }
                } else {
                    piece_dets.push(det);
                }
            }
            let pieces = nms(piece_dets, self.iou_thresh);
            Ok(DetectorOutput { board_box, pieces })
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn parse_yolo_output(
        data: &[f32],
        shape: &[usize],
        conf_thresh: f32,
        scale: f32,
        pad_x: f32,
        pad_y: f32,
        orig_w: f32,
        orig_h: f32,
    ) -> Vec<Detection> {
        let mut dets = Vec::new();
        if shape.len() != 3 || data.is_empty() {
            return dets;
        }
        // Layout A: [1, 4+C, N] (YOLOv8/v9/YOLOX) where C=15 => rows=19
        if shape[1] >= 19 && shape[1] <= 32 && shape[2] > shape[1] {
            let attrs = shape[1];
            let n_boxes = shape[2];
            let Some(expected) = shape[0]
                .checked_mul(attrs)
                .and_then(|v| v.checked_mul(n_boxes))
            else {
                return dets;
            };
            if data.len() < expected || expected == 0 {
                return dets;
            }
            let classes = (attrs - 4).min(15);
            for i in 0..n_boxes {
                let mut best_c = 0usize;
                let mut best_p = 0.0f32;
                for c in 0..classes {
                    let p = data[(4 + c) * n_boxes + i];
                    if p > best_p {
                        best_p = p;
                        best_c = c;
                    }
                }
                if best_p < conf_thresh {
                    continue;
                }
                let cx = data[i];
                let cy = data[n_boxes + i];
                let bw = data[2 * n_boxes + i];
                let bh = data[3 * n_boxes + i];
                dets.push(to_orig_box(
                    best_c as u8,
                    best_p,
                    cx,
                    cy,
                    bw,
                    bh,
                    scale,
                    pad_x,
                    pad_y,
                    orig_w,
                    orig_h,
                ));
            }
        } else if shape[2] >= 20 && shape[2] <= 32 {
            // Layout B: [1, N, 5+C] (YOLOv5 style)
            let n_boxes = shape[1];
            let attrs = shape[2];
            let Some(expected) = shape[0]
                .checked_mul(n_boxes)
                .and_then(|v| v.checked_mul(attrs))
            else {
                return dets;
            };
            if data.len() < expected || expected == 0 {
                return dets;
            }
            let classes = (attrs - 5).min(15);
            for i in 0..n_boxes {
                let row = &data[i * attrs..(i + 1) * attrs];
                let obj = row[4];
                if obj < conf_thresh * 0.5 {
                    continue;
                }
                let mut best_c = 0usize;
                let mut best_p = 0.0f32;
                for (c, &prob) in row[5..5 + classes].iter().enumerate() {
                    let p = obj * prob;
                    if p > best_p {
                        best_p = p;
                        best_c = c;
                    }
                }
                if best_p < conf_thresh {
                    continue;
                }
                dets.push(to_orig_box(
                    best_c as u8,
                    best_p,
                    row[0],
                    row[1],
                    row[2],
                    row[3],
                    scale,
                    pad_x,
                    pad_y,
                    orig_w,
                    orig_h,
                ));
            }
        }
        dets
    }

    #[allow(clippy::too_many_arguments)]
    fn to_orig_box(
        class_id: u8,
        conf: f32,
        cx: f32,
        cy: f32,
        bw: f32,
        bh: f32,
        scale: f32,
        pad_x: f32,
        pad_y: f32,
        orig_w: f32,
        orig_h: f32,
    ) -> Detection {
        let x1 = ((cx - bw * 0.5 - pad_x) / scale).clamp(0.0, orig_w);
        let y1 = ((cy - bh * 0.5 - pad_y) / scale).clamp(0.0, orig_h);
        let x2 = ((cx + bw * 0.5 - pad_x) / scale).clamp(0.0, orig_w);
        let y2 = ((cy + bh * 0.5 - pad_y) / scale).clamp(0.0, orig_h);
        Detection {
            class_id,
            conf,
            x1,
            y1,
            x2,
            y2,
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn parse_yolo_output_ignores_truncated_tensors_without_panicking() {
            // Layout A: claims [1, 19, 100] = 1900 floats, but slice only has 10 floats
            let truncated = vec![0.9f32; 10];
            assert!(parse_yolo_output(
                &truncated,
                &[1, 19, 100],
                0.25,
                1.0,
                0.0,
                0.0,
                416.0,
                416.0
            )
            .is_empty());

            // Layout B: claims [1, 50, 20] = 1000 floats, but slice only has 20 floats
            let truncated_b = vec![0.9f32; 20];
            assert!(parse_yolo_output(
                &truncated_b,
                &[1, 50, 20],
                0.25,
                1.0,
                0.0,
                0.0,
                416.0,
                416.0
            )
            .is_empty());
        }
    }
}

#[cfg(feature = "ai")]
pub use tract_impl::TractYoloDetector;
