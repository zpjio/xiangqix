use serde::{Deserialize, Serialize};
use xq_rules::{Color, Position, Square, FILES, RANKS};

use crate::detector::{detections_to_cells, fit_grid_from_detections, DetectorBackend};
use crate::geometry::{BoardGeometry, Orientation};
use crate::image::RgbaFrame;
use crate::locate::{BoardLocator, RoiTracker};
use crate::quality::{FrameQuality, QualityEvaluator};
use crate::template::{
    extract_cell_patch, infer_orientation_from_chroma, CellClass, CellDist, TemplateBank,
    TemplateClassifier, TemplateStats, PATCH_DIM,
};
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
    /// Number of board intersections whose live patch drifted sharply from the
    /// calm snapshot of the last confirmed board (`0` when no prior snapshot).
    #[serde(default)]
    pub drifted_cells: u8,
    /// Bitmask of drifted intersections (`bit = rank * 9 + file`, `0` when unknown/synthetic).
    #[serde(skip)]
    pub drifted_squares: u128,
}

impl Observation {
    #[inline]
    pub fn square_bit(sq: Square) -> u128 {
        1u128 << ((sq.rank as usize) * (FILES as usize) + (sq.file as usize))
    }

    pub fn low_conf_cells(&self, threshold: f32) -> usize {
        self.cells
            .iter()
            .flatten()
            .filter(|c| c.argmax().1 < threshold)
            .count()
    }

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
    active_orientation: Orientation,
    flip_candidate_streak: u8,
    templates_from_cache: bool,
    templates_dirty: bool,
    low_conf_tau: f32,
    /// Last confirmed placement (board-agnostic prior). Cleared patches force a
    /// fresh calm snapshot on the next matching frame.
    expected_classes: Option<[[CellClass; 9]; 10]>,
    expected_patches: Option<[[Vec<f32>; 9]; 10]>,
    expected_geom: Option<BoardGeometry>,
    /// EMA of per-cell patch residual while the board matches expected.
    residual_calm_ema: f32,
    /// Cap ONNX rate when triggered only by residual (low-tpl always runs).
    detector_cooldown_until_ms: u64,
    last_valid_geom: Option<BoardGeometry>,
    last_valid_geom_dims: Option<(u32, u32)>,
}

impl HybridRecognizer {
    pub fn new(
        templates: Option<TemplateBank>,
        detector: Option<Box<dyn DetectorBackend>>,
        strategy: RecognitionStrategy,
    ) -> Self {
        let initial_orient = templates
            .as_ref()
            .map(|b| b.orientation)
            .unwrap_or(Orientation::RedBottom);
        Self {
            tracker: RoiTracker::default(),
            quality: QualityEvaluator::default(),
            templates,
            detector,
            strategy,
            orientation_override: None,
            active_orientation: initial_orient,
            flip_candidate_streak: 0,
            templates_from_cache: false,
            templates_dirty: false,
            low_conf_tau: 0.62,
            expected_classes: None,
            expected_patches: None,
            expected_geom: None,
            residual_calm_ema: 0.04,
            detector_cooldown_until_ms: 0,
            last_valid_geom: None,
            last_valid_geom_dims: None,
        }
    }

    pub fn set_strategy(&mut self, strategy: RecognitionStrategy) {
        self.strategy = strategy;
    }

    pub fn set_templates(&mut self, bank: TemplateBank) {
        if self.orientation_override.is_none() {
            self.active_orientation = bank.orientation;
        }
        self.flip_candidate_streak = 0;
        self.expected_patches = None;
        self.expected_geom = None;
        self.templates_from_cache = false;
        self.templates_dirty = false;
        self.templates = Some(bank);
    }

    pub fn set_cached_templates(&mut self, bank: TemplateBank) {
        if !bank.is_complete() || !bank.is_sane() {
            return;
        }
        self.flip_candidate_streak = 0;
        self.expected_patches = None;
        self.expected_geom = None;
        self.templates_from_cache = true;
        self.templates_dirty = false;
        self.templates = Some(bank);
    }

    pub fn take_templates_if_dirty(&mut self) -> Option<TemplateBank> {
        if self.templates_dirty {
            self.templates_dirty = false;
            self.templates.clone()
        } else {
            None
        }
    }

    pub fn templates(&self) -> Option<&TemplateBank> {
        self.templates.as_ref()
    }

    pub fn set_detector(&mut self, detector: Option<Box<dyn DetectorBackend>>) {
        self.detector = detector;
    }

    pub fn set_initial_orientation(&mut self, orientation: Orientation) {
        if self.orientation_override.is_none() {
            self.active_orientation = orientation;
        }
    }

    pub fn set_orientation_override(&mut self, orientation: Option<Orientation>) {
        self.orientation_override = orientation;
        if let Some(o) = orientation {
            self.active_orientation = o;
        }
        self.flip_candidate_streak = 0;
        self.expected_patches = None;
        self.expected_geom = None;
    }

    /// Clear cached ROI geometry, residual baseline, and optionally piece templates so
    /// the next frame re-locates and re-identifies the board from scratch.
    pub fn reset_for_reidentify(&mut self, clear_templates: bool) {
        self.tracker.reset();
        self.last_valid_geom = None;
        self.last_valid_geom_dims = None;
        self.expected_patches = None;
        self.expected_geom = None;
        self.expected_classes = None;
        self.residual_calm_ema = 0.04;
        self.flip_candidate_streak = 0;
        if clear_templates {
            self.templates = None;
        }
    }

    /// Non-destructive re-locate and re-identify helper: preserves working templates if
    /// re-learning on a mid-game/occluded frame cannot form a new bank, while auto-relearning
    /// on startpos/ply-1 frames when current templates fail to classify cleanly.
    pub fn reidentify_frame(
        &mut self,
        frame: &RgbaFrame,
        ts_ms: u64,
        orientation_override: Option<Orientation>,
        force_reset_templates: bool,
    ) -> Result<Observation, VisionError> {
        let prev_templates = self.templates.clone();
        let prev_from_cache = self.templates_from_cache;
        self.set_orientation_override(orientation_override);
        self.reset_for_reidentify(force_reset_templates);

        let first = self.process_frame(frame, ts_ms);
        let is_usable = |res: &Result<Observation, VisionError>| -> bool {
            matches!(
                res,
                Ok(obs)
                    if obs.mean_confidence >= 0.40
                        && obs.min_confidence > 0.05
                        && cells_have_valid_setup(&obs.cells)
            )
        };

        if !force_reset_templates && !is_usable(&first) && prev_templates.is_some() {
            self.templates = None;
            self.templates_from_cache = false;
            let second = self.process_frame(frame, ts_ms);
            if is_usable(&second) {
                return second;
            }
            self.templates = prev_templates;
            self.templates_from_cache = prev_from_cache;
            return first;
        }

        if force_reset_templates && self.templates.is_none() && prev_templates.is_some() {
            self.templates = prev_templates;
            self.templates_from_cache = prev_from_cache;
        }

        first
    }

    pub fn has_detector(&self) -> bool {
        self.detector.is_some()
    }

    /// Anchor recognition to the last confirmed board placement (FEN). Works for
    /// any piece skin: we compare live cell patches to the calm look of *this*
    /// board after the last confirm, not to a fixed animation timeout.
    pub fn set_expected_board(&mut self, fen: Option<&str>) {
        self.expected_patches = None;
        self.expected_geom = None;
        self.expected_classes = fen.and_then(placement_classes_from_fen);
        if self.expected_classes.is_none() {
            self.residual_calm_ema = 0.04;
        }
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

        let mut geom = match (&located, self.strategy) {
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

        // Auto-bootstrap templates if missing and frame matches a start/ply-1 board
        if self.templates.is_none() && self.strategy != RecognitionStrategy::DetectorOnly {
            if let Ok(bank) = TemplateBank::sample_from_start_position_with_hint(
                frame,
                &geom,
                self.orientation_override,
            ) {
                if self.orientation_override.is_none() {
                    self.active_orientation = bank.orientation;
                }
                self.templates_from_cache = false;
                self.templates_dirty = true;
                self.templates = Some(bank);
            }
        }

        let use_detector_only = self.strategy == RecognitionStrategy::DetectorOnly;
        let has_templates = self
            .templates
            .as_ref()
            .is_some_and(|b| b.is_complete() && b.is_sane());

        if !use_detector_only && has_templates {
            let mut orientation = self.orientation_override.unwrap_or(self.active_orientation);
            let (mut tpl_cells, mut stats) = {
                let bank = self.templates.as_ref().expect("checked");
                TemplateClassifier::classify(frame, &geom, orientation, bank)
            };

            if self.orientation_override.is_none() {
                let flipped = rotate_cells_180(&tpl_cells);
                let cur_valid = cells_have_valid_setup(&tpl_cells);
                let flip_valid = cells_have_valid_setup(&flipped);
                let cur_score = orientation_legality_score(&tpl_cells);
                let flip_score = orientation_legality_score(&flipped);
                let switch_now = flip_valid && !cur_valid;
                let switch_by_score = if !cur_valid && flip_score >= cur_score + 40 {
                    self.flip_candidate_streak = self.flip_candidate_streak.saturating_add(1);
                    self.flip_candidate_streak >= 2
                } else {
                    self.flip_candidate_streak = 0;
                    false
                };
                if switch_now || switch_by_score {
                    orientation = orientation.flipped();
                    self.active_orientation = orientation;
                    tpl_cells = flipped;
                    self.flip_candidate_streak = 0;
                    self.expected_patches = None;
                    self.expected_geom = None;
                    self.last_valid_geom = None;
                } else if cur_valid {
                    self.flip_candidate_streak = 0;
                }
            }

            if self.templates_from_cache
                && (!cells_have_valid_setup(&tpl_cells) || stats.mean_confidence < 0.50)
            {
                if let Ok(fresh_bank) = TemplateBank::sample_from_start_position_with_hint(
                    frame,
                    &geom,
                    self.orientation_override,
                ) {
                    let fresh_orient = fresh_bank.orientation;
                    self.templates = Some(fresh_bank);
                    self.templates_from_cache = false;
                    self.templates_dirty = true;
                    if self.orientation_override.is_none() {
                        orientation = fresh_orient;
                        self.active_orientation = orientation;
                    }
                    let (re_cells, re_stats) = TemplateClassifier::classify(
                        frame,
                        &geom,
                        orientation,
                        self.templates.as_ref().expect("just set"),
                    );
                    tpl_cells = re_cells;
                    stats = re_stats;
                    self.flip_candidate_streak = 0;
                    self.expected_patches = None;
                    self.expected_geom = None;
                    self.last_valid_geom = None;
                }
            }

            let bank = self.templates.as_ref().expect("checked");
            if self.last_valid_geom_dims != Some((frame.width, frame.height)) {
                self.last_valid_geom = None;
                self.last_valid_geom_dims = Some((frame.width, frame.height));
            }
            if let Some(prev_g) = self.last_valid_geom.clone() {
                let jumped = (geom.h_img_from_board.0[0][2] - prev_g.h_img_from_board.0[0][2])
                    .abs()
                    > 0.25 * prev_g.cell_pitch_x
                    || (geom.h_img_from_board.0[1][2] - prev_g.h_img_from_board.0[1][2]).abs()
                        > 0.25 * prev_g.cell_pitch_y
                    || !(0.95..=1.05).contains(&(geom.cell_pitch_x / prev_g.cell_pitch_x))
                    || !(0.95..=1.05).contains(&(geom.cell_pitch_y / prev_g.cell_pitch_y));
                if jumped && !cells_have_valid_setup(&tpl_cells) {
                    let (mut prev_cells, prev_stats) =
                        TemplateClassifier::classify(frame, &prev_g, orientation, bank);
                    if self.orientation_override.is_none() && !cells_have_valid_setup(&prev_cells) {
                        let prev_flipped = rotate_cells_180(&prev_cells);
                        if cells_have_valid_setup(&prev_flipped) {
                            orientation = orientation.flipped();
                            self.active_orientation = orientation;
                            prev_cells = prev_flipped;
                            self.expected_patches = None;
                            self.expected_geom = None;
                        }
                    }
                    if cells_have_valid_setup(&prev_cells) {
                        geom = prev_g.clone();
                        tpl_cells = prev_cells;
                        stats = prev_stats;
                        self.tracker.restore_geometry(prev_g);
                    }
                }
            }
            if cells_have_valid_setup(&tpl_cells) && stats.mean_confidence >= 0.70 {
                self.last_valid_geom = Some(geom.clone());
                self.last_valid_geom_dims = Some((frame.width, frame.height));
            }

            // Prior-anchored residual: compare live patches to the calm look of
            // the last confirmed board (any skin). Suppress the expected class on
            // drifted cells so we cannot sit in high-conf Unchanged on a stale
            // template match. No fixed animation-duration assumptions.
            let (drifted_cells, drifted_squares) =
                self.apply_expected_residual(frame, &geom, orientation, &mut tpl_cells, &mut stats);
            let drifted = drifted_cells > 0;

            let low_tpl = stats.min_confidence < self.low_conf_tau || stats.mean_confidence < 0.72;
            let cooled = ts_ms >= self.detector_cooldown_until_ms;
            let need_detector = self.strategy == RecognitionStrategy::Hybrid
                && self.detector.is_some()
                && (low_tpl || (drifted && cooled));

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
                    drifted_cells: drifted_cells.min(90) as u8,
                    drifted_squares,
                });
            }

            if !low_tpl {
                self.detector_cooldown_until_ms = ts_ms.saturating_add(120);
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
                        drifted_cells: drifted_cells.min(90) as u8,
                        drifted_squares,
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
                drifted_cells: drifted_cells.min(90) as u8,
                drifted_squares,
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
                drifted_cells: 0,
                drifted_squares: 0,
            };
            // Auto-bootstrap template bank if a high-confidence valid position is spotted
            if self.templates.is_none() && min_c >= 0.72 {
                if let Some(pos) = obs.argmax_position(Color::Red) {
                    if let Ok(bank) = TemplateBank::sample_from_fen(frame, &geom, orientation, &pos)
                    {
                        self.templates_from_cache = false;
                        self.templates_dirty = true;
                        self.templates = Some(bank);
                    }
                }
            }
            return Ok(obs);
        }

        // Grid locked but no piece templates / AI model yet.
        // Infer orientation from red-ink distribution when not explicitly locked so
        // BlackBottom boards do not wrongly display RedBottom before templates arrive.
        let orientation = self
            .orientation_override
            .or_else(|| infer_orientation_from_chroma(frame, &geom))
            .unwrap_or(self.active_orientation);
        if self.orientation_override.is_none() {
            self.active_orientation = orientation;
        }
        Ok(Observation {
            frame_ts_ms: ts_ms,
            geometry: geom,
            cells: [[CellDist::uniform(); 9]; 10],
            orientation,
            quality,
            source: RecognizerUsed::Template,
            mean_confidence: 0.0,
            min_confidence: 0.0,
            drifted_cells: 0,
            drifted_squares: 0,
        })
    }

    /// Returns `(drifted_count, drifted_mask)` for intersections whose live patch drifted vs the expected calm patches.
    fn apply_expected_residual(
        &mut self,
        frame: &RgbaFrame,
        geom: &BoardGeometry,
        orientation: Orientation,
        cells: &mut [[CellDist; 9]; 10],
        stats: &mut TemplateStats,
    ) -> (usize, u128) {
        let Some(expected) = self.expected_classes else {
            return (0, 0);
        };

        if let Some(prev_g) = &self.expected_geom {
            let ox = geom.h_img_from_board.0[0][2];
            let oy = geom.h_img_from_board.0[1][2];
            let pox = prev_g.h_img_from_board.0[0][2];
            let poy = prev_g.h_img_from_board.0[1][2];
            if (ox - pox).abs() > 2.0
                || (oy - poy).abs() > 2.0
                || (geom.cell_pitch_x - prev_g.cell_pitch_x).abs() > 1.0
                || (geom.cell_pitch_y - prev_g.cell_pitch_y).abs() > 1.0
            {
                self.expected_patches = None;
                self.expected_geom = None;
            }
        }

        let matching_cells: usize = (0..RANKS as usize)
            .map(|r| {
                (0..FILES as usize)
                    .filter(|&f| cells[r][f].argmax().0 == expected[r][f])
                    .count()
            })
            .sum();

        if self.expected_patches.is_none() {
            if matching_cells >= 88 && stats.mean_confidence >= 0.60 {
                self.expected_patches = Some(snapshot_cell_patches(frame, geom, orientation));
                self.expected_geom = Some(geom.clone());
            }
            return (0, 0);
        }

        // Sample live patches at `expected_geom` (the exact grid where the calm
        // patches were captured) so sub-pixel BoardTracker jitter cannot cause
        // synthetic drift on piece rims / grid lines.
        let ref_geom = self.expected_geom.as_ref().unwrap_or(geom).clone();
        let patches = self.expected_patches.as_ref().expect("checked");
        let mut residuals = [0.0f32; 90];
        let mut idx = 0usize;
        for rank in 0..RANKS {
            for file in 0..FILES {
                let sq = Square::new(file, rank).expect("valid");
                let res = ref_geom
                    .square_to_image(sq, orientation)
                    .map(|(cx, cy)| {
                        let (live, _) = extract_cell_patch(frame, &ref_geom, cx, cy);
                        patch_mae(&live, &patches[rank as usize][file as usize])
                    })
                    .unwrap_or(0.0);
                residuals[idx] = res;
                idx += 1;
            }
        }

        // Adaptive threshold from this board's own calm residual EMA — no
        // skin-specific constants beyond an absolute floor in z-score units.
        // Compute `tau` and `drifted_total` *before* updating the EMA, and only
        // update when the board is genuinely calm (`drifted_total <= 4`), so a
        // persistent modal or dim backdrop cannot creep the baseline upward.
        let mut sorted = residuals;
        sorted.sort_by(|a, b| a.total_cmp(b));
        let median = sorted[45];
        let tau = (self.residual_calm_ema * 3.5).max(0.10);
        let mut drifted_total = 0usize;
        let mut drifted_mask = 0u128;
        for (i, &r) in residuals.iter().enumerate() {
            if r > tau {
                drifted_total += 1;
                drifted_mask |= 1u128 << i;
            }
        }
        if matching_cells >= 88 && drifted_total <= 4 {
            self.residual_calm_ema = self.residual_calm_ema * 0.9 + median * 0.1;
        }
        if drifted_total == 0 {
            return (0, 0);
        }
        // Global shift / popup / lighting jump (>= 8 squares changed at once):
        // do not poison per-cell probabilities; still return `(drifted_total, drifted_mask)`
        // so callers and the occlusion guard see the drift cleanly.
        if drifted_total >= 8 {
            return (drifted_total, drifted_mask);
        }

        let mut modified = false;
        idx = 0;
        for rank in 0..RANKS as usize {
            for file in 0..FILES as usize {
                if residuals[idx] > tau {
                    let expected_cls = expected[rank][file];
                    let (top_cls, _) = cells[rank][file].argmax();
                    // Only intervene when template is still stuck on the old class;
                    // if template already switched (e.g. a capture), leave it intact.
                    if top_cls == expected_cls {
                        modified = true;
                        if matches!(expected_cls, CellClass::RedKing | CellClass::BlackKing) {
                            // Protect Kings under check-glow highlights from being erased to Empty.
                            cells[rank][file].suppress_class(expected_cls, 0.65);
                        } else {
                            cells[rank][file].suppress_class(expected_cls, 0.15);
                            if expected_cls != CellClass::Empty {
                                let empty_i = CellClass::Empty.index();
                                cells[rank][file].probs[empty_i] =
                                    (cells[rank][file].probs[empty_i] * 2.0).min(0.65);
                                let sum: f32 = cells[rank][file].probs.iter().sum();
                                if sum > 1e-12 {
                                    for p in &mut cells[rank][file].probs {
                                        *p /= sum;
                                    }
                                }
                            }
                        }
                    }
                }
                idx += 1;
            }
        }

        if modified {
            let (mean_c, min_c) = summarize_cell_confidence(cells);
            stats.mean_confidence = mean_c;
            stats.min_confidence = min_c;
        }
        (drifted_total, drifted_mask)
    }
}

fn cells_have_valid_setup(cells: &[[CellDist; 9]; 10]) -> bool {
    let mut base = Position::empty();
    for rank in 0..RANKS {
        for file in 0..FILES {
            let (cls, _) = cells[rank as usize][file as usize].argmax();
            let sq = Square::new(file, rank).expect("valid square");
            base.set(sq, cls.to_piece());
        }
    }
    for stm in [Color::Red, Color::Black] {
        let mut candidate = base.clone();
        candidate.side_to_move = stm;
        if candidate.validate_setup().is_ok() {
            return true;
        }
    }
    false
}

/// Rotating logical board cells 180° is exact for switching between `RedBottom` and `BlackBottom`
/// because `square_to_image(sq, orient.flipped()) == square_to_image((8 - file, 9 - rank), orient)`.
pub fn rotate_cells_180(cells: &[[CellDist; 9]; 10]) -> [[CellDist; 9]; 10] {
    std::array::from_fn(|r| {
        std::array::from_fn(|f| cells[(RANKS as usize) - 1 - r][(FILES as usize) - 1 - f])
    })
}

/// Scores how well a classified 9x10 grid obeys Xiangqi camp/palace geography and setup rules.
pub fn orientation_legality_score(cells: &[[CellDist; 9]; 10]) -> i32 {
    let mut score = if cells_have_valid_setup(cells) {
        100
    } else {
        0
    };
    for (rank, row) in cells.iter().enumerate() {
        for (file, cell) in row.iter().enumerate() {
            let (cls, _) = cell.argmax();
            match cls {
                CellClass::RedKing => {
                    if rank <= 2 && (3..=5).contains(&file) {
                        score += 30;
                    } else if rank >= 7 && (3..=5).contains(&file) {
                        score -= 30;
                    }
                }
                CellClass::BlackKing => {
                    if rank >= 7 && (3..=5).contains(&file) {
                        score += 30;
                    } else if rank <= 2 && (3..=5).contains(&file) {
                        score -= 30;
                    }
                }
                CellClass::RedAdvisor | CellClass::RedElephant => {
                    score += if rank <= 4 { 5 } else { -5 };
                }
                CellClass::BlackAdvisor | CellClass::BlackElephant => {
                    score += if rank >= 5 { 5 } else { -5 };
                }
                CellClass::RedPawn => {
                    score += if rank >= 3 { 1 } else { -3 };
                }
                CellClass::BlackPawn => {
                    score += if rank <= 6 { 1 } else { -3 };
                }
                _ => {}
            }
        }
    }
    score
}

fn choose_best_orientation(
    cells: &[[CellDist; 9]; 10],
    current: Orientation,
) -> (Orientation, [[CellDist; 9]; 10], bool) {
    let flipped = rotate_cells_180(cells);
    let cur_valid = cells_have_valid_setup(cells);
    let flip_valid = cells_have_valid_setup(&flipped);
    if flip_valid && !cur_valid {
        return (current.flipped(), flipped, true);
    }
    if cur_valid && !flip_valid {
        return (current, *cells, false);
    }
    let cur_score = orientation_legality_score(cells);
    let flip_score = orientation_legality_score(&flipped);
    if flip_score > cur_score + 10 {
        (current.flipped(), flipped, true)
    } else {
        (current, *cells, false)
    }
}

fn placement_classes_from_fen(fen: &str) -> Option<[[CellClass; 9]; 10]> {
    let pos = Position::from_fen(fen).ok()?;
    let mut out = [[CellClass::Empty; 9]; 10];
    for rank in 0..RANKS {
        for file in 0..FILES {
            let sq = Square::new(file, rank).expect("valid");
            out[rank as usize][file as usize] = CellClass::from_piece(pos.get(sq));
        }
    }
    Some(out)
}

fn snapshot_cell_patches(
    frame: &RgbaFrame,
    geom: &BoardGeometry,
    orientation: Orientation,
) -> [[Vec<f32>; 9]; 10] {
    // Vec::new placeholders then fill — avoid Copy bound on Vec.
    let empty = || vec![0.0f32; PATCH_DIM * PATCH_DIM];
    let mut out: [[Vec<f32>; 9]; 10] = std::array::from_fn(|_| std::array::from_fn(|_| empty()));
    for rank in 0..RANKS {
        for file in 0..FILES {
            let sq = Square::new(file, rank).expect("valid");
            if let Some((cx, cy)) = geom.square_to_image(sq, orientation) {
                let (patch, _) = extract_cell_patch(frame, geom, cx, cy);
                out[rank as usize][file as usize] = patch;
            }
        }
    }
    out
}

fn patch_mae(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() || a.is_empty() {
        return 1.0;
    }
    let mut sum = 0.0f32;
    for (x, y) in a.iter().zip(b.iter()) {
        sum += (x - y).abs();
    }
    sum / a.len() as f32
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
            let (tpl_raw, _) = TemplateClassifier::classify(frame, &geom, b.orientation, b);
            let (orient, tpl, _) = choose_best_orientation(&tpl_raw, b.orientation);
            let det = detections_to_cells(&out, &geom, orient);
            let fused = fuse_cells(&tpl, &det, 0.55, 0.45);
            let (_, mc) = summarize_cell_confidence(&fused);
            (fused, orient, RecognizerUsed::Fused, mc)
        }
        (Some(b), None) if b.is_complete() => {
            let (tpl_raw, _) = TemplateClassifier::classify(frame, &geom, b.orientation, b);
            let (orient, tpl, _) = choose_best_orientation(&tpl_raw, b.orientation);
            let (_, mc) = summarize_cell_confidence(&tpl);
            (tpl, orient, RecognizerUsed::Template, mc)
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
        drifted_cells: 0,
        drifted_squares: 0,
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

#[cfg(test)]
mod tests {
    use super::*;

    fn one_hot_dist(cls: CellClass, conf: f32) -> CellDist {
        let mut probs = [(1.0 - conf) / 14.0; 15];
        probs[cls.index()] = conf;
        CellDist { probs }
    }

    fn make_solid_frame(w: u32, h: u32, luma: u8) -> RgbaFrame {
        let mut data = vec![0u8; w as usize * h as usize * 4];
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

    fn make_striped_frame(w: u32, h: u32, a: u8, b: u8) -> RgbaFrame {
        let mut data = vec![0u8; w as usize * h as usize * 4];
        for y in 0..h {
            for x in 0..w {
                let luma = if ((x / 4) + (y / 4)) % 2 == 0 { a } else { b };
                let i = (y as usize * w as usize + x as usize) * 4;
                data[i] = luma;
                data[i + 1] = luma;
                data[i + 2] = luma;
                data[i + 3] = 255;
            }
        }
        RgbaFrame {
            width: w,
            height: h,
            data,
        }
    }

    fn paint_patch_at(
        frame: &mut RgbaFrame,
        geom: &BoardGeometry,
        sq: Square,
        orient: Orientation,
        a: u8,
        b: u8,
    ) {
        let (cx, cy) = geom.square_to_image(sq, orient).unwrap();
        let half = (geom.cell_pitch_x.min(geom.cell_pitch_y) * 0.45).round() as i32;
        let icx = cx.round() as i32;
        let icy = cy.round() as i32;
        for dy in -half..=half {
            for dx in -half..=half {
                let x = icx + dx;
                let y = icy + dy;
                if x >= 0 && y >= 0 && (x as u32) < frame.width && (y as u32) < frame.height {
                    let luma = if (dx + dy).rem_euclid(6) < 3 { a } else { b };
                    let i = (y as usize * frame.width as usize + x as usize) * 4;
                    frame.data[i] = luma;
                    frame.data[i + 1] = luma;
                    frame.data[i + 2] = luma;
                }
            }
        }
    }

    fn cells_from_pos(pos: &Position, conf: f32) -> [[CellDist; 9]; 10] {
        let mut cells = [[CellDist::uniform(); 9]; 10];
        for r in 0..RANKS {
            for f in 0..FILES {
                let sq = Square::new(f, r).unwrap();
                cells[r as usize][f as usize] =
                    one_hot_dist(CellClass::from_piece(pos.get(sq)), conf);
            }
        }
        cells
    }

    #[test]
    fn expected_residual_preserves_capture_king_glow_and_global_shift() {
        let start = Position::start();
        let start_fen = start.to_fen();
        let geom = BoardGeometry::from_affine(40.0, 40.0, 48.0, 48.0);
        let calm = make_solid_frame(520, 560, 120);

        let mut rec = HybridRecognizer::new(None, None, RecognitionStrategy::TemplateOnly);
        rec.set_expected_board(Some(&start_fen));

        // 1) Snapshot calm patches when cells match expected.
        let mut cells0 = cells_from_pos(&start, 0.90);
        let mut stats0 = TemplateStats {
            mean_confidence: 0.90,
            min_confidence: 0.90,
        };
        assert_eq!(
            rec.apply_expected_residual(
                &calm,
                &geom,
                Orientation::RedBottom,
                &mut cells0,
                &mut stats0
            ),
            (0, 0)
        );

        // 2a) Capture on h2 (RedCannon expected, template already sees BlackKnight):
        //     must NOT overwrite BlackKnight with Empty.
        // 2b) King glow on e0 (RedKing expected, template still sees RedKing):
        //     must keep RedKing as argmax.
        let mut live = calm.clone();
        let h2 = Square::from_uci("h2").unwrap();
        let e0 = Square::from_uci("e0").unwrap();
        paint_patch_at(&mut live, &geom, h2, Orientation::RedBottom, 240, 40);
        paint_patch_at(&mut live, &geom, e0, Orientation::RedBottom, 240, 40);

        let mut cells1 = cells_from_pos(&start, 0.90);
        cells1[h2.rank as usize][h2.file as usize] = one_hot_dist(CellClass::BlackKnight, 0.85);
        let mut stats1 = TemplateStats {
            mean_confidence: 0.90,
            min_confidence: 0.85,
        };
        assert_eq!(
            rec.apply_expected_residual(
                &live,
                &geom,
                Orientation::RedBottom,
                &mut cells1,
                &mut stats1
            ),
            (2, Observation::square_bit(h2) | Observation::square_bit(e0))
        );
        assert_eq!(
            cells1[h2.rank as usize][h2.file as usize].argmax().0,
            CellClass::BlackKnight,
            "template-detected capture must not be overwritten with Empty"
        );
        assert_eq!(
            cells1[e0.rank as usize][e0.file as usize].argmax().0,
            CellClass::RedKing,
            "King under check-glow residual must remain RedKing"
        );

        // 3) Global shift (> 8 cells drifted): must not poison cell probabilities, and
        //    repeated occluded/dim frames must not drift calm EMA away.
        let global_shift = make_striped_frame(520, 560, 230, 30);
        let mut cells2 = cells_from_pos(&start, 0.90);
        let mut stats2 = TemplateStats {
            mean_confidence: 0.90,
            min_confidence: 0.90,
        };
        let (drifted_cnt, _) = rec.apply_expected_residual(
            &global_shift,
            &geom,
            Orientation::RedBottom,
            &mut cells2,
            &mut stats2,
        );
        assert!(
            drifted_cnt > 8,
            "expected > 8 drifted cells, got {drifted_cnt}"
        );
        assert_eq!(stats2.mean_confidence, 0.90);
        assert_eq!(cells2[0][0].argmax().0, CellClass::RedRook);
    }

    #[test]
    fn expected_residual_detects_persistent_modal_overlay_without_ema_drift_and_recovers() {
        let start = Position::start();
        let start_fen = start.to_fen();
        let geom = BoardGeometry::from_affine(40.0, 40.0, 48.0, 48.0);
        let calm = make_solid_frame(520, 560, 120);

        let mut rec = HybridRecognizer::new(None, None, RecognitionStrategy::TemplateOnly);
        rec.set_expected_board(Some(&start_fen));

        // Establish calm snapshot
        let mut cells0 = cells_from_pos(&start, 0.92);
        let mut stats0 = TemplateStats {
            mean_confidence: 0.92,
            min_confidence: 0.92,
        };
        assert_eq!(
            rec.apply_expected_residual(
                &calm,
                &geom,
                Orientation::RedBottom,
                &mut cells0,
                &mut stats0
            ),
            (0, 0)
        );

        // Dim / modal-backdrop frame across the entire board over many consecutive frames
        let dimmed = make_striped_frame(520, 560, 220, 60);
        for _ in 0..20 {
            let mut cells_m = cells_from_pos(&start, 0.92);
            let mut stats_m = TemplateStats {
                mean_confidence: 0.92,
                min_confidence: 0.92,
            };
            let (drifted, _) = rec.apply_expected_residual(
                &dimmed,
                &geom,
                Orientation::RedBottom,
                &mut cells_m,
                &mut stats_m,
            );
            assert!(
                drifted >= 8,
                "persistent modal overlay must remain detected as drifted >= 8, got {drifted}"
            );
        }

        // Dismiss overlay -> drops right back to 0 drifted cells
        let mut cells_clear = cells_from_pos(&start, 0.92);
        let mut stats_clear = TemplateStats {
            mean_confidence: 0.92,
            min_confidence: 0.92,
        };
        assert_eq!(
            rec.apply_expected_residual(
                &calm,
                &geom,
                Orientation::RedBottom,
                &mut cells_clear,
                &mut stats_clear,
            ),
            (0, 0)
        );
    }

    #[test]
    fn expected_residual_ignores_subpixel_geometry_jitter() {
        let start = Position::start();
        let (frame, geom) = render_synthetic_board(&start, Orientation::RedBottom);
        let mut rec = HybridRecognizer::new(None, None, RecognitionStrategy::TemplateOnly);
        rec.set_expected_board(Some(&start.to_fen()));

        let mut cells0 = cells_from_pos(&start, 0.95);
        let mut stats0 = TemplateStats {
            mean_confidence: 0.95,
            min_confidence: 0.95,
        };
        assert_eq!(
            rec.apply_expected_residual(
                &frame,
                &geom,
                Orientation::RedBottom,
                &mut cells0,
                &mut stats0
            ),
            (0, 0)
        );

        // Sub-pixel BoardTracker jitter within 2px tolerance must sample at expected_geom
        // and produce zero drifted cells.
        let jittered = BoardGeometry::from_affine(
            geom.h_img_from_board.0[0][2] + 0.7,
            geom.h_img_from_board.0[1][2] + 0.6,
            geom.cell_pitch_x,
            geom.cell_pitch_y,
        );
        let mut cells1 = cells_from_pos(&start, 0.95);
        let mut stats1 = TemplateStats {
            mean_confidence: 0.95,
            min_confidence: 0.95,
        };
        assert_eq!(
            rec.apply_expected_residual(
                &frame,
                &jittered,
                Orientation::RedBottom,
                &mut cells1,
                &mut stats1
            ),
            (0, 0)
        );
    }

    #[test]
    fn expected_residual_records_drifted_squares_bitmask() {
        let start = Position::start();
        let geom = BoardGeometry::from_affine(40.0, 40.0, 48.0, 48.0);
        let calm = make_solid_frame(520, 560, 120);

        let mut rec = HybridRecognizer::new(None, None, RecognitionStrategy::TemplateOnly);
        rec.set_expected_board(Some(&start.to_fen()));

        let mut cells0 = cells_from_pos(&start, 0.92);
        let mut stats0 = TemplateStats {
            mean_confidence: 0.92,
            min_confidence: 0.92,
        };
        assert_eq!(
            rec.apply_expected_residual(
                &calm,
                &geom,
                Orientation::RedBottom,
                &mut cells0,
                &mut stats0
            ),
            (0, 0)
        );

        let h2 = Square::from_uci("h2").unwrap();
        let e0 = Square::from_uci("e0").unwrap();
        let mut live = calm.clone();
        paint_patch_at(&mut live, &geom, h2, Orientation::RedBottom, 240, 40);
        paint_patch_at(&mut live, &geom, e0, Orientation::RedBottom, 240, 40);

        let mut cells1 = cells_from_pos(&start, 0.92);
        let mut stats1 = TemplateStats {
            mean_confidence: 0.92,
            min_confidence: 0.92,
        };
        let (cnt, mask) = rec.apply_expected_residual(
            &live,
            &geom,
            Orientation::RedBottom,
            &mut cells1,
            &mut stats1,
        );
        assert_eq!(cnt, 2);
        assert_eq!(
            mask,
            Observation::square_bit(h2) | Observation::square_bit(e0)
        );
    }

    fn render_synthetic_board(pos: &Position, orient: Orientation) -> (RgbaFrame, BoardGeometry) {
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
        let bx0 = (x0 - dx).round() as i32;
        let by0 = (y0 - dy).round() as i32;
        let bx1 = (x0 + 9.0 * dx).round() as i32;
        let by1 = (y0 + 10.0 * dy).round() as i32;
        draw_line(&mut data, bx0, by0, bx1, by0, [60, 40, 24]);
        draw_line(&mut data, bx0, by1, bx1, by1, [60, 40, 24]);
        draw_line(&mut data, bx0, by0, bx0, by1, [60, 40, 24]);
        draw_line(&mut data, bx1, by0, bx1, by1, [60, 40, 24]);

        let true_geom = BoardGeometry::from_affine(x0, y0, dx, dy);
        let r_disc = (dx * 0.40).round() as i32;
        for rank in 0..RANKS {
            for file in 0..FILES {
                let sq = Square::new(file, rank).unwrap();
                let Some(piece) = pos.get(sq) else {
                    continue;
                };
                let (cx, cy) = true_geom.square_to_image(sq, orient).unwrap();
                let (icx, icy) = (cx.round() as i32, cy.round() as i32);
                let ink = match piece.color {
                    Color::Red => [200, 28, 28],
                    Color::Black => [24, 26, 30],
                };
                for dy_i in -r_disc..=r_disc {
                    for dx_i in -r_disc..=r_disc {
                        if dx_i * dx_i + dy_i * dy_i <= r_disc * r_disc {
                            let idx = (((icy + dy_i) as usize) * (w as usize)
                                + ((icx + dx_i) as usize))
                                * 4;
                            data[idx] = 246;
                            data[idx + 1] = 234;
                            data[idx + 2] = 206;
                        }
                    }
                }
                let s = 9i32;
                match piece.kind {
                    xq_rules::PieceKind::King => {
                        draw_line(&mut data, icx - s, icy, icx + s, icy, ink);
                        draw_line(&mut data, icx, icy - s, icx, icy + s, ink);
                        draw_line(&mut data, icx - s, icy - s, icx + s, icy - s, ink);
                    }
                    xq_rules::PieceKind::Advisor => {
                        draw_line(&mut data, icx - s, icy - s, icx + s, icy + s, ink);
                        draw_line(&mut data, icx + s, icy - s, icx - s, icy + s, ink);
                    }
                    xq_rules::PieceKind::Elephant => {
                        draw_line(&mut data, icx, icy - s, icx + s, icy, ink);
                        draw_line(&mut data, icx + s, icy, icx, icy + s, ink);
                        draw_line(&mut data, icx, icy + s, icx - s, icy, ink);
                        draw_line(&mut data, icx - s, icy, icx, icy - s, ink);
                    }
                    xq_rules::PieceKind::Knight => {
                        draw_line(&mut data, icx - s / 2, icy - s, icx - s / 2, icy + s, ink);
                        draw_line(&mut data, icx - s / 2, icy - s, icx + s, icy - s, ink);
                        draw_line(&mut data, icx - s / 2, icy, icx + s, icy + s, ink);
                    }
                    xq_rules::PieceKind::Rook => {
                        draw_line(&mut data, icx - s, icy - s, icx + s, icy - s, ink);
                        draw_line(&mut data, icx - s, icy + s, icx + s, icy + s, ink);
                        draw_line(&mut data, icx - s, icy - s, icx - s, icy + s, ink);
                        draw_line(&mut data, icx + s, icy - s, icx + s, icy + s, ink);
                        draw_line(&mut data, icx, icy - s, icx, icy + s, ink);
                    }
                    xq_rules::PieceKind::Cannon => {
                        draw_line(&mut data, icx - s, icy - s / 2, icx + s, icy - s / 2, ink);
                        draw_line(&mut data, icx - s, icy + s / 2, icx + s, icy + s / 2, ink);
                        draw_line(&mut data, icx + s / 2, icy - s, icx + s / 2, icy + s, ink);
                    }
                    xq_rules::PieceKind::Pawn => {
                        draw_line(&mut data, icx, icy - s, icx + s, icy + s, ink);
                        draw_line(&mut data, icx + s, icy + s, icx - s, icy + s, ink);
                        draw_line(&mut data, icx - s, icy + s, icx, icy - s, ink);
                    }
                }
            }
        }
        (RgbaFrame::new(w, h, data).unwrap(), true_geom)
    }

    #[test]
    fn hybrid_recognizer_reverts_invalid_geometry_jump() {
        let start = Position::start();
        let (frame, true_geom) = render_synthetic_board(&start, Orientation::RedBottom);
        let x0 = true_geom.h_img_from_board.0[0][2];
        let dx = true_geom.cell_pitch_x;
        let bank =
            TemplateBank::sample_from_fen(&frame, &true_geom, Orientation::RedBottom, &start)
                .expect("sample start bank");

        let mut rec = HybridRecognizer::new(Some(bank), None, RecognitionStrategy::TemplateOnly);
        let obs1 = rec.process_frame(&frame, 100).expect("obs1");
        assert!(obs1.argmax_position(Color::Red).is_some());
        assert!(rec.last_valid_geom.is_some());

        // Restore a valid geometry after injecting a shifted one (ensure locked_score resets).
        let shifted = BoardGeometry::from_affine(
            x0 + dx,
            true_geom.h_img_from_board.0[1][2],
            dx,
            true_geom.cell_pitch_y,
        );
        rec.tracker.restore_geometry(shifted);
        assert_eq!(rec.tracker.locked_score, 0.0);
        let obs2 = rec.process_frame(&frame, 200).expect("obs2");
        let got_x0 = obs2.geometry.h_img_from_board.0[0][2];
        assert!(
            (got_x0 - x0).abs() <= 2.0,
            "expected invalid jump to revert near {x0}, got {got_x0}"
        );
        assert!(
            obs2.argmax_position(Color::Red).is_some(),
            "restored geometry should classify a valid board setup"
        );
    }

    #[test]
    fn red_bottom_bank_auto_detects_black_bottom_board_and_midgame_flip() {
        let start = Position::start();
        let (red_frame, true_geom) = render_synthetic_board(&start, Orientation::RedBottom);
        let bank =
            TemplateBank::sample_from_fen(&red_frame, &true_geom, Orientation::RedBottom, &start)
                .expect("sample start bank");

        // 1) Feed a BlackBottom midgame frame into a recognizer holding a RedBottom bank.
        let mut mid = start.clone();
        mid.apply(xq_rules::Move::from_uci("h2e2").unwrap())
            .unwrap();
        mid.apply(xq_rules::Move::from_uci("h9g7").unwrap())
            .unwrap();
        let (black_mid_frame, _) = render_synthetic_board(&mid, Orientation::BlackBottom);
        let mut rec =
            HybridRecognizer::new(Some(bank.clone()), None, RecognitionStrategy::TemplateOnly);
        let obs_b = rec
            .process_frame(&black_mid_frame, 100)
            .expect("black bottom frame");
        assert_eq!(obs_b.orientation, Orientation::BlackBottom);
        assert_eq!(
            obs_b
                .argmax_position(Color::Red)
                .expect("valid black-bottom setup")
                .to_fen()
                .split_whitespace()
                .next(),
            mid.to_fen().split_whitespace().next()
        );

        // 2) Flip mid-game from RedBottom -> BlackBottom while expected_board & patches are active.
        let mut rec2 = HybridRecognizer::new(Some(bank), None, RecognitionStrategy::TemplateOnly);
        let (red_mid_frame, _) = render_synthetic_board(&mid, Orientation::RedBottom);
        rec2.set_expected_board(Some(&mid.to_fen()));
        let obs1 = rec2.process_frame(&red_mid_frame, 100).expect("red mid 1");
        assert_eq!(obs1.orientation, Orientation::RedBottom);
        let obs2 = rec2.process_frame(&red_mid_frame, 200).expect("red mid 2");
        assert_eq!(obs2.drifted_cells, 0);

        let obs3 = rec2
            .process_frame(&black_mid_frame, 300)
            .expect("flipped mid");
        assert_eq!(obs3.orientation, Orientation::BlackBottom);
        assert_eq!(obs3.drifted_cells, 0);
        assert_eq!(
            obs3.argmax_position(Color::Red)
                .expect("valid after flip")
                .to_fen()
                .split_whitespace()
                .next(),
            mid.to_fen().split_whitespace().next()
        );
    }

    #[test]
    fn recognize_static_image_handles_black_bottom_with_red_bank() {
        let start = Position::start();
        let (red_frame, true_geom) = render_synthetic_board(&start, Orientation::RedBottom);
        let bank =
            TemplateBank::sample_from_fen(&red_frame, &true_geom, Orientation::RedBottom, &start)
                .expect("sample start bank");

        let mut mid = start.clone();
        mid.apply(xq_rules::Move::from_uci("c3c4").unwrap())
            .unwrap();
        let (black_frame, _) = render_synthetic_board(&mid, Orientation::BlackBottom);

        let res = recognize_static_image(&black_frame, Some(&bank), None, Color::Black)
            .expect("static recognition");
        assert_eq!(res.orientation, Orientation::BlackBottom);
        assert!(res.valid_setup);
        assert_eq!(
            res.fen.split_whitespace().next(),
            mid.to_fen().split_whitespace().next()
        );
    }

    #[test]
    fn no_template_fallback_detects_black_bottom_via_chroma() {
        let mut mid = Position::start();
        for uci in ["h2e2", "h9g7", "h0g2", "i9h9", "i0h0", "b9c7"] {
            mid.apply(xq_rules::Move::from_uci(uci).unwrap()).unwrap();
        }
        let (black_mid, _) = render_synthetic_board(&mid, Orientation::BlackBottom);
        let mut rec = HybridRecognizer::new(None, None, RecognitionStrategy::TemplateOnly);
        let obs = rec
            .process_frame(&black_mid, 100)
            .expect("no-template black-bottom observation");
        assert_eq!(obs.orientation, Orientation::BlackBottom);
        assert_eq!(obs.mean_confidence, 0.0);
    }

    #[test]
    fn reidentify_frame_preserves_working_templates_when_midgame_reset_fails() {
        let start = Position::start();
        let (red_frame, geom) = render_synthetic_board(&start, Orientation::RedBottom);
        let bank = TemplateBank::sample_from_fen(&red_frame, &geom, Orientation::RedBottom, &start)
            .expect("sample bank");

        let mut mid = start.clone();
        for uci in [
            "h2e2", "h9g7", "h0g2", "i9h9", "i0h0", "b9c7", "c3c4", "g6g5", "c4c5", "g7f5",
        ] {
            mid.apply(xq_rules::Move::from_uci(uci).unwrap()).unwrap();
        }
        let (black_mid, _) = render_synthetic_board(&mid, Orientation::BlackBottom);

        let mut rec = HybridRecognizer::new(Some(bank), None, RecognitionStrategy::TemplateOnly);
        // Simulate accidental force-reset on a mid-game frame: cannot learn from startpos,
        // so existing working templates must be preserved instead of bricking recognition.
        let _ = rec.reidentify_frame(&black_mid, 200, Some(Orientation::BlackBottom), true);
        assert!(rec.templates().is_some_and(|b| b.is_complete()));

        let obs_after = rec
            .process_frame(&black_mid, 300)
            .expect("continues tracking after preserved templates");
        assert!(obs_after.mean_confidence >= 0.60);
        assert_eq!(obs_after.orientation, Orientation::BlackBottom);
        assert_eq!(
            obs_after
                .argmax_position(Color::Red)
                .expect("valid midgame after failed reset")
                .to_fen()
                .split_whitespace()
                .next(),
            mid.to_fen().split_whitespace().next()
        );
    }

    #[test]
    fn cached_templates_auto_relearn_when_skin_changes_on_startpos() {
        let start = Position::start();
        let (skin_a_frame, geom_a) = render_synthetic_board(&start, Orientation::RedBottom);
        let cached_bank =
            TemplateBank::sample_from_fen(&skin_a_frame, &geom_a, Orientation::RedBottom, &start)
                .expect("sample skin A bank");

        // Build a drastically different dark-disc Skin B start frame (preserving piece glyph shapes)
        // so Skin A light-disc templates fail to match and trigger auto-relearning.
        let (mut skin_b_frame, geom_b) = render_synthetic_board(&start, Orientation::BlackBottom);
        let r_disc = (geom_b.cell_pitch_x * 0.40).round() as i32;
        for rank in 0..RANKS {
            for file in 0..FILES {
                let sq = Square::new(file, rank).unwrap();
                if start.get(sq).is_none() {
                    continue;
                }
                let (cx, cy) = geom_b
                    .square_to_image(sq, Orientation::BlackBottom)
                    .unwrap();
                let (icx, icy) = (cx.round() as i32, cy.round() as i32);
                for dy_i in -r_disc..=r_disc {
                    for dx_i in -r_disc..=r_disc {
                        if dx_i * dx_i + dy_i * dy_i <= r_disc * r_disc {
                            let x = (icx + dx_i) as usize;
                            let y = (icy + dy_i) as usize;
                            let idx = (y * skin_b_frame.width as usize + x) * 4;
                            let r = skin_b_frame.data[idx];
                            let g = skin_b_frame.data[idx + 1];
                            let b = skin_b_frame.data[idx + 2];
                            if r > 200 && g > 200 && b > 180 {
                                // Invert ivory disc background -> dark slate disc
                                skin_b_frame.data[idx] = 38;
                                skin_b_frame.data[idx + 1] = 44;
                                skin_b_frame.data[idx + 2] = 54;
                            } else if r < 60 && g < 60 && b < 60 {
                                // Invert dark black ink -> bright silver ink
                                skin_b_frame.data[idx] = 228;
                                skin_b_frame.data[idx + 1] = 234;
                                skin_b_frame.data[idx + 2] = 244;
                            } else if r > 150 && g < 60 {
                                // Brighten crimson ink for contrast against dark disc
                                skin_b_frame.data[idx] = 245;
                                skin_b_frame.data[idx + 1] = 70;
                                skin_b_frame.data[idx + 2] = 70;
                            }
                        }
                    }
                }
            }
        }

        let mut rec = HybridRecognizer::new(None, None, RecognitionStrategy::TemplateOnly);
        rec.set_cached_templates(cached_bank);
        let obs = rec
            .process_frame(&skin_b_frame, 100)
            .expect("auto-relearn on skin B");
        assert_eq!(obs.orientation, Orientation::BlackBottom);
        assert!(obs.mean_confidence >= 0.70);
        assert!(rec.take_templates_if_dirty().is_some());
        assert_eq!(
            obs.argmax_position(Color::Red)
                .expect("valid startpos after relearn")
                .to_fen()
                .split_whitespace()
                .next(),
            start.to_fen().split_whitespace().next()
        );
    }
}
