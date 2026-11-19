use serde::{Deserialize, Serialize};
use xq_rules::{Color, Position, Square, FILES, RANKS};

use crate::detector::{detections_to_cells, fit_grid_from_detections, DetectorBackend};
use crate::geometry::{BoardGeometry, Orientation};
use crate::image::RgbaFrame;
use crate::locate::{BoardLocator, RoiTracker};
use crate::quality::{FrameQuality, QualityEvaluator};
use crate::template::{CellDist, TemplateBank, TemplateClassifier};
use crate::VisionError;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecognitionStrategy {
    TemplateOnly,
    #[default]
    Hybrid,
    DetectorOnly,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecognizerUsed {
    Template,
    Detector,
    Fused,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Observation {
    pub frame_ts_ms: u64,
    pub geometry: BoardGeometry,
    pub cells: [[CellDist; 9]; 10],
    pub orientation: Orientation,
    pub quality: FrameQuality,
    pub source: RecognizerUsed,
    pub mean_confidence: f32,
    pub min_confidence: f32,
}

impl Observation {
    pub fn argmax_position(&self, side_to_move: Color) -> Option<Position> {
        let mut pos = Position::empty();
        pos.side_to_move = side_to_move;
        for rank in 0..RANKS {
            for file in 0..FILES {
                let (cls, _) = self.cells[rank as usize][file as usize].argmax();
                let sq = Square::new(file, rank).expect("valid square");
                pos.set(sq, cls.to_piece());
            }
        }
        if pos.validate_setup().is_ok() {
            Some(pos)
        } else {
            None
        }
    }

    pub fn argmax_position_unchecked(&self, side_to_move: Color) -> Position {
        let mut pos = Position::empty();
        pos.side_to_move = side_to_move;
        for rank in 0..RANKS {
            for file in 0..FILES {
                let (cls, _) = self.cells[rank as usize][file as usize].argmax();
                let sq = Square::new(file, rank).expect("valid square");
                pos.set(sq, cls.to_piece());
            }
        }
        pos
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StaticRecognitionResult {
    pub fen: String,
    pub piece_count: usize,
    pub empty_count: usize,
    pub orientation: Orientation,
    pub confidence_pct: Option<u8>,
    pub geometry: BoardGeometry,
    pub source_used: RecognizerUsed,
    pub valid_setup: bool,
    pub warnings: Vec<String>,
}

/// Hybrid template + optional AI detector recognizer with ROI tracking and quality assessment.
pub struct HybridRecognizer {
    tracker: RoiTracker,
    quality: QualityEvaluator,
    templates: Option<TemplateBank>,
    detector: Option<Box<dyn DetectorBackend>>,
    strategy: RecognitionStrategy,
    orientation_override: Option<Orientation>,
    low_conf_tau: f32,
}

impl HybridRecognizer {
    pub fn new(
        templates: Option<TemplateBank>,
        detector: Option<Box<dyn DetectorBackend>>,
        strategy: RecognitionStrategy,
    ) -> Self {
        Self {
            tracker: RoiTracker::default(),
            quality: QualityEvaluator::default(),
            templates,
            detector,
            strategy,
            orientation_override: None,
            low_conf_tau: 0.62,
        }
    }

    pub fn set_strategy(&mut self, strategy: RecognitionStrategy) {
        self.strategy = strategy;
    }

    pub fn set_templates(&mut self, bank: TemplateBank) {
        self.templates = Some(bank);
    }

    pub fn templates(&self) -> Option<&TemplateBank> {
        self.templates.as_ref()
    }

    pub fn set_detector(&mut self, detector: Option<Box<dyn DetectorBackend>>) {
        self.detector = detector;
    }

    pub fn set_orientation_override(&mut self, orientation: Option<Orientation>) {
        self.orientation_override = orientation;
    }

    pub fn last_geometry(&self) -> Option<&BoardGeometry> {
        self.tracker.last_geometry()
    }

    pub fn process_frame(
        &mut self,
        frame: &RgbaFrame,
        ts_ms: u64,
    ) -> Result<Observation, VisionError> {
        let located = self.tracker.update(frame);

        let geom = match (&located, self.strategy) {
            (Some(loc), _) => loc.geometry.clone(),
            (None, RecognitionStrategy::Hybrid | RecognitionStrategy::DetectorOnly) => {
                let det = self.detector.as_mut().ok_or(VisionError::BoardNotFound)?;
                let out = det.detect(frame)?;
                fit_grid_from_detections(&out).ok_or(VisionError::BoardNotFound)?
            }
            (None, RecognitionStrategy::TemplateOnly) => return Err(VisionError::BoardNotFound),
        };

        let bounds = geom.outer_bounds(frame.width, frame.height);
        let quality = self.quality.evaluate(frame, bounds);

        // Auto-bootstrap templates if missing and frame genuinely matches a starting board
        if self.templates.is_none() && self.strategy != RecognitionStrategy::DetectorOnly {
            if let Ok(bank) = TemplateBank::sample_from_start_position(frame, &geom) {
                self.templates = Some(bank);
            }
        }

        let use_detector_only = self.strategy == RecognitionStrategy::DetectorOnly;
        let has_templates = self.templates.as_ref().is_some_and(|b| b.is_complete());

        if !use_detector_only && has_templates {
            let bank = self.templates.as_ref().expect("checked");
            let orientation = self.orientation_override.unwrap_or(bank.orientation);
            let (tpl_cells, stats) = TemplateClassifier::classify(frame, &geom, orientation, bank);

            let need_detector = self.strategy == RecognitionStrategy::Hybrid
                && self.detector.is_some()
                && (stats.min_confidence < self.low_conf_tau || stats.mean_confidence < 0.72);

            if !need_detector {
                return Ok(Observation {
                    frame_ts_ms: ts_ms,
                    geometry: geom,
                    cells: tpl_cells,
                    orientation,
                    quality,
                    source: RecognizerUsed::Template,
                    mean_confidence: stats.mean_confidence,
                    min_confidence: stats.min_confidence,
                });
            }

            if let Some(det) = self.detector.as_mut() {
                if let Ok(out) = det.detect(frame) {
                    let det_cells = detections_to_cells(&out, &geom, orientation);
                    let fused = fuse_cells(&tpl_cells, &det_cells, 0.55, 0.45);
                    let (mean_c, min_c) = summarize_cell_confidence(&fused);
                    return Ok(Observation {
                        frame_ts_ms: ts_ms,
                        geometry: geom,
                        cells: fused,
                        orientation,
                        quality,
                        source: RecognizerUsed::Fused,
                        mean_confidence: mean_c,
                        min_confidence: min_c,
                    });
                }
            }

            return Ok(Observation {
                frame_ts_ms: ts_ms,
                geometry: geom,
                cells: tpl_cells,
                orientation,
                quality,
                source: RecognizerUsed::Template,
                mean_confidence: stats.mean_confidence,
                min_confidence: stats.min_confidence,
            });
        }

        // Detector fallback / DetectorOnly path
        if let Some(det) = self.detector.as_mut() {
            let out = det.detect(frame)?;
            let orientation = self
                .orientation_override
                .unwrap_or_else(|| infer_orientation_from_detections(&out, &geom));
            let det_cells = detections_to_cells(&out, &geom, orientation);
            let (mean_c, min_c) = summarize_cell_confidence(&det_cells);
            let obs = Observation {
                frame_ts_ms: ts_ms,
                geometry: geom.clone(),
                cells: det_cells,
                orientation,
                quality,
                source: RecognizerUsed::Detector,
                mean_confidence: mean_c,
                min_confidence: min_c,
            };
            // Auto-bootstrap template bank if a high-confidence valid position is spotted
            if self.templates.is_none() && min_c >= 0.72 {
                if let Some(pos) = obs.argmax_position(Color::Red) {
                    if let Ok(bank) = TemplateBank::sample_from_fen(frame, &geom, orientation, &pos)
                    {
                        self.templates = Some(bank);
                    }
                }
            }
            return Ok(obs);
        }

        Err(VisionError::MissingTemplates)
    }
}

/// Log-linear fusion `log p = w_t * log p_t + w_y * log p_y`.
pub fn fuse_cells(
    a: &[[CellDist; 9]; 10],
    b: &[[CellDist; 9]; 10],
    w_a: f32,
    w_b: f32,
) -> [[CellDist; 9]; 10] {
    let mut out = [[CellDist::uniform(); 9]; 10];
    for rank in 0..RANKS as usize {
        for file in 0..FILES as usize {
            let mut log_scores = [0.0f32; 15];
            for (k, ls) in log_scores.iter_mut().enumerate() {
                *ls = w_a * a[rank][file].probs[k].max(1e-5).ln()
                    + w_b * b[rank][file].probs[k].max(1e-5).ln();
            }
            out[rank][file] = CellDist::from_scores(&log_scores, 1.0);
        }
    }
    out
}

pub fn summarize_cell_confidence(cells: &[[CellDist; 9]; 10]) -> (f32, f32) {
    let mut sum = 0.0f32;
    let mut min_c = 1.0f32;
    for row in cells {
        for cell in row {
            let (_, p) = cell.argmax();
            sum += p;
            if p < min_c {
                min_c = p;
            }
        }
    }
    (sum / 90.0, min_c)
}

fn infer_orientation_from_detections(
    out: &crate::detector::DetectorOutput,
    geom: &BoardGeometry,
) -> Orientation {
    let inv = geom.h_img_from_board.invert();
    let mut red_y_sum = 0.0f64;
    let mut red_n = 0usize;
    let mut blk_y_sum = 0.0f64;
    let mut blk_n = 0usize;
    for det in &out.pieces {
        let (cx, cy) = det.center();
        let ry = inv
            .as_ref()
            .and_then(|m| m.transform(cx, cy))
            .map(|(_, r)| r)
            .unwrap_or(cy);
        if (1..=7).contains(&det.class_id) {
            red_y_sum += ry;
            red_n += 1;
        } else if (8..=14).contains(&det.class_id) {
            blk_y_sum += ry;
            blk_n += 1;
        }
    }
    if red_n > 0 && blk_n > 0 {
        let red_avg = red_y_sum / red_n as f64;
        let blk_avg = blk_y_sum / blk_n as f64;
        if red_avg >= blk_avg {
            Orientation::RedBottom
        } else {
            Orientation::BlackBottom
        }
    } else {
        Orientation::RedBottom
    }
}

pub fn recognize_static_image<'d>(
    frame: &RgbaFrame,
    bank: Option<&TemplateBank>,
    detector: Option<&mut (dyn DetectorBackend + 'd)>,
    side_to_move: Color,
) -> Result<StaticRecognitionResult, VisionError> {
    let mut warnings = Vec::new();
    let located = BoardLocator::locate(frame);

    let (geom, det_out) = match (located, detector) {
        (Some(loc), Some(det)) => (loc.geometry, det.detect(frame).ok()),
        (Some(loc), None) => (loc.geometry, None),
        (None, Some(det)) => {
            let out = det.detect(frame)?;
            let g = fit_grid_from_detections(&out).ok_or(VisionError::BoardNotFound)?;
            (g, Some(out))
        }
        (None, None) => return Err(VisionError::BoardNotFound),
    };

    let (cells, orientation, source_used, min_conf) = match (bank, det_out) {
        (Some(b), Some(out)) if b.is_complete() => {
            let (tpl, stats) = TemplateClassifier::classify(frame, &geom, b.orientation, b);
            let det = detections_to_cells(&out, &geom, b.orientation);
            let fused = fuse_cells(&tpl, &det, 0.55, 0.45);
            let (_, mc) = summarize_cell_confidence(&fused);
            let _ = stats;
            (fused, b.orientation, RecognizerUsed::Fused, mc)
        }
        (Some(b), None) if b.is_complete() => {
            let (tpl, stats) = TemplateClassifier::classify(frame, &geom, b.orientation, b);
            (
                tpl,
                b.orientation,
                RecognizerUsed::Template,
                stats.min_confidence,
            )
        }
        (_, Some(out)) => {
            let orient = infer_orientation_from_detections(&out, &geom);
            let det = detections_to_cells(&out, &geom, orient);
            let (_, mc) = summarize_cell_confidence(&det);
            (det, orient, RecognizerUsed::Detector, mc)
        }
        _ => {
            // Try start-board template bootstrapping as a helpful last resort for static start images
            if let Ok(auto_bank) = TemplateBank::sample_from_start_position(frame, &geom) {
                let (tpl, stats) =
                    TemplateClassifier::classify(frame, &geom, auto_bank.orientation, &auto_bank);
                warnings.push("未加载本地模板或 AI 模型，已尝试按开局棋盘采样".to_string());
                (
                    tpl,
                    auto_bank.orientation,
                    RecognizerUsed::Template,
                    stats.min_confidence,
                )
            } else {
                return Err(VisionError::MissingTemplates);
            }
        }
    };

    let obs = Observation {
        frame_ts_ms: 0,
        geometry: geom.clone(),
        cells,
        orientation,
        quality: FrameQuality::default(),
        source: source_used,
        mean_confidence: 0.0,
        min_confidence: min_conf,
    };

    let pos = obs.argmax_position_unchecked(side_to_move);
    let valid_setup = pos.validate_setup().is_ok();
    if !valid_setup {
        warnings.push("识别盘面未通过象棋规则合法性校验，请核对或切换 AI 增强模型".into());
    }

    let mut piece_count = 0usize;
    for r in 0..RANKS {
        for f in 0..FILES {
            if pos.get(Square::new(f, r).unwrap()).is_some() {
                piece_count += 1;
            }
        }
    }

    let confidence_pct = if piece_count > 0 && min_conf > 0.0 {
        Some((min_conf * 100.0).round().clamp(1.0, 100.0) as u8)
    } else {
        None
    };

    Ok(StaticRecognitionResult {
        fen: pos.to_fen(),
        piece_count,
        empty_count: 90 - piece_count,
        orientation,
        confidence_pct,
        geometry: geom,
        source_used,
        valid_setup,
        warnings,
    })
}
