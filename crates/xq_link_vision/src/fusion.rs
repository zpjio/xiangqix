use serde::{Deserialize, Serialize};
use xq_rules::{Color, Position, Square, FILES, RANKS};

use crate::board_grid_ai::BoardGridBackend;
use crate::board_loc_ai::BoardCornerBackend;
use crate::cell_classifier::CellClassifierBackend;
use crate::constrained_decode::decode_constrained_board;
use crate::detector::{detections_to_cells, fit_grid_from_detections, DetectorBackend};
use crate::geometry::{BoardGeometry, Mat3, Orientation};
use crate::glyph_prior::solve_zero_shot_cells;
use crate::image::RgbaFrame;
use crate::locate::{BoardLocator, RoiTracker};
use crate::quality::{FrameQuality, QualityEvaluator};
use crate::skin::{analyze_board_skin, lab_dist, SkinAnalysis, SkinProfile};
use crate::template::{
    extract_cell_patch, infer_orientation_from_chroma, patch_mae, CellClass, CellDist, PatchGrid,
    TemplateBank, TemplateClassifier, TemplateOrigin, TemplateStats, PATCH_DIM,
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

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BoardVisibility {
    #[default]
    Clear,
    TransientEffect,
    Occluded {
        unreadable_cells: u8,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecognitionStage {
    CaptureError,
    GridNotFound,
    LearningSkin,
    PieceUncertain,
    RuleInvalid,
    Ready,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CellDiagnosis {
    pub square: String,
    pub top1_class: CellClass,
    pub top2_class: Option<CellClass>,
    pub conf_pct: u8,
    pub reason: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecognitionReport {
    pub stage: RecognitionStage,
    pub stage_message: String,
    pub geometry: Option<BoardGeometry>,
    pub orientation: Orientation,
    pub raw_fen: Option<String>,
    pub valid_fen: Option<String>,
    pub piece_count: u8,
    pub red_count: u8,
    pub black_count: u8,
    pub confidence_pct: Option<u8>,
    pub has_templates: bool,
    pub has_detector: bool,
    pub skin_fingerprint: Option<u64>,
    pub problem_squares: Vec<CellDiagnosis>,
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
    /// Structured board readability classification decoupled from transient visual effects.
    #[serde(default)]
    pub visibility: BoardVisibility,
    /// Quantized visual skin fingerprint from Stage B adaptive analysis.
    #[serde(default)]
    pub skin_fingerprint: Option<u64>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct OccupiedConfidence {
    pub piece_count: u8,
    pub mean_conf: f32,
    pub min_conf: f32,
    pub low_conf_count: u8,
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

    /// Confidence statistics restricted to occupied intersections (`argmax != Empty`) so
    /// 70+ empty endgame squares never dilute low-confidence piece warnings into "96% ready".
    pub fn occupied_confidence(&self, low_threshold: f32) -> OccupiedConfidence {
        let mut count = 0u8;
        let mut sum = 0.0f32;
        let mut min_c = 1.0f32;
        let mut low = 0u8;
        for cell in self.cells.iter().flatten() {
            let (cls, p) = cell.argmax();
            if cls != CellClass::Empty {
                count = count.saturating_add(1);
                sum += p;
                if p < min_c {
                    min_c = p;
                }
                if p < low_threshold {
                    low = low.saturating_add(1);
                }
            }
        }
        if count == 0 {
            return OccupiedConfidence {
                piece_count: 0,
                mean_conf: self.mean_confidence,
                min_conf: self.min_confidence,
                low_conf_count: 0,
            };
        }
        OccupiedConfidence {
            piece_count: count,
            mean_conf: sum / f32::from(count),
            min_conf: min_c,
            low_conf_count: low,
        }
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
struct PrevClassifiedBoard {
    geom: BoardGeometry,
    orientation: Orientation,
    frame_dims: (u32, u32),
    cells: [[CellDist; 9]; 10],
    patches: PatchGrid,
    full_refresh_countdown: u8,
}

const INCREMENTAL_FULL_REFRESH_INTERVAL: u8 = 24;
const INCREMENTAL_PATCH_MAE_THRESHOLD: f32 = 0.012;
const CAMERA_CALM_STREAK_REQUIRED: u8 = 3;
const CAMERA_MOTION_MAX: f32 = 18.0;
const CAMERA_BLUR_MIN: f32 = 8.0;

pub struct HybridRecognizer {
    tracker: RoiTracker,
    quality: QualityEvaluator,
    templates: Option<TemplateBank>,
    detector: Option<Box<dyn DetectorBackend>>,
    cell_classifier: Option<Box<dyn CellClassifierBackend>>,
    board_locator: Option<Box<dyn BoardCornerBackend>>,
    board_grid: Option<Box<dyn BoardGridBackend>>,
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
    /// Consecutive static frames where classification clearly matches `expected_classes`
    /// while `expected_patches` still shows large drift (captured during transient banner).
    calm_mismatch_streak: u8,
    /// Latest Stage B skin analysis for diagnostics and skin-keyed caching.
    last_skin: Option<SkinAnalysis>,
    /// Cap ONNX rate when triggered only by residual (low-tpl always runs).
    detector_cooldown_until_ms: u64,
    /// Cooldown for partial-bank startpos relearn probes so midgame frames do not
    /// re-run full startpos bootstrap on every tick.
    relearn_cooldown_until_ms: u64,
    last_valid_geom: Option<BoardGeometry>,
    last_valid_geom_dims: Option<(u32, u32)>,
    prev_classified: Option<PrevClassifiedBoard>,
    /// Hard-locked 4-corner homography (e.g. manually calibrated camera view).
    /// When set and frame dimensions match, per-frame board localization is skipped.
    pinned_geometry: Option<(BoardGeometry, (u32, u32))>,
    /// Camera-source mode: enables hand-occlusion / motion-blur settling gate.
    camera_mode: bool,
    camera_needs_settle: bool,
    camera_calm_streak: u8,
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
            cell_classifier: None,
            board_locator: None,
            board_grid: None,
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
            calm_mismatch_streak: 0,
            last_skin: None,
            detector_cooldown_until_ms: 0,
            relearn_cooldown_until_ms: 0,
            last_valid_geom: None,
            last_valid_geom_dims: None,
            prev_classified: None,
            pinned_geometry: None,
            camera_mode: false,
            camera_needs_settle: false,
            camera_calm_streak: 0,
        }
    }

    pub fn set_strategy(&mut self, strategy: RecognitionStrategy) {
        self.strategy = strategy;
    }

    pub fn set_camera_mode(&mut self, enabled: bool) {
        self.camera_mode = enabled;
        self.camera_needs_settle = false;
        self.camera_calm_streak = 0;
    }

    pub fn set_pinned_geometry(
        &mut self,
        geom: Option<BoardGeometry>,
        frame_dims: Option<(u32, u32)>,
    ) {
        match geom {
            Some(g) => {
                let dims = frame_dims.unwrap_or((0, 0));
                self.pinned_geometry = Some((g.clone(), dims));
                if dims.0 > 0 && dims.1 > 0 {
                    self.tracker.restore_geometry_with_dims(g, dims);
                } else {
                    self.tracker.restore_geometry(g);
                }
            }
            None => {
                self.pinned_geometry = None;
            }
        }
        self.prev_classified = None;
    }

    pub fn pinned_geometry(&self) -> Option<&BoardGeometry> {
        self.pinned_geometry.as_ref().map(|(g, _)| g)
    }

    fn camera_stability_gate_blocks(&mut self, quality: &mut FrameQuality) -> bool {
        let disturbed = quality.is_animating
            || quality.is_exposed_bad
            || quality.motion_energy > CAMERA_MOTION_MAX
            || quality.blur_score < CAMERA_BLUR_MIN;
        if disturbed {
            self.camera_needs_settle = true;
            self.camera_calm_streak = 0;
            quality.is_animating = true;
            return true;
        }
        if self.camera_needs_settle {
            self.camera_calm_streak = self.camera_calm_streak.saturating_add(1);
            if self.camera_calm_streak < CAMERA_CALM_STREAK_REQUIRED {
                quality.is_animating = true;
                return true;
            }
            self.camera_needs_settle = false;
        }
        false
    }

    pub fn set_templates(&mut self, bank: TemplateBank) {
        if self.orientation_override.is_none() {
            self.active_orientation = bank.orientation;
        }
        self.flip_candidate_streak = 0;
        self.expected_patches = None;
        self.expected_geom = None;
        self.calm_mismatch_streak = 0;
        self.templates_from_cache = false;
        self.templates_dirty = false;
        self.templates = Some(bank);
        self.prev_classified = None;
    }

    pub fn set_cached_templates(&mut self, bank: TemplateBank) {
        if !bank.is_usable() {
            return;
        }
        self.flip_candidate_streak = 0;
        self.expected_patches = None;
        self.expected_geom = None;
        self.calm_mismatch_streak = 0;
        self.templates_from_cache = true;
        self.templates_dirty = false;
        self.templates = Some(bank);
        self.prev_classified = None;
    }

    /// Drops an incompatible template bank (e.g. a stale manual profile applied to a
    /// different platform/skin) so zero-shot / startpos auto-learning can recover cleanly.
    pub fn clear_mismatched_templates(&mut self) {
        self.flip_candidate_streak = 0;
        self.expected_patches = None;
        self.expected_geom = None;
        self.calm_mismatch_streak = 0;
        self.templates_from_cache = false;
        self.templates_dirty = false;
        self.templates = None;
        self.last_valid_geom = None;
        self.prev_classified = None;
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

    pub fn set_cell_classifier(&mut self, classifier: Option<Box<dyn CellClassifierBackend>>) {
        self.cell_classifier = classifier;
    }

    pub fn has_cell_classifier(&self) -> bool {
        self.cell_classifier.is_some()
    }

    pub fn set_board_locator(&mut self, locator: Option<Box<dyn BoardCornerBackend>>) {
        self.board_locator = locator;
    }

    pub fn set_board_grid(&mut self, grid: Option<Box<dyn BoardGridBackend>>) {
        self.board_grid = grid;
    }

    pub fn has_board_locator(&self) -> bool {
        self.board_locator.is_some()
    }

    pub fn has_board_grid(&self) -> bool {
        self.board_grid.is_some()
    }

    pub fn has_ai_model(&self) -> bool {
        self.detector.is_some()
            || self.cell_classifier.is_some()
            || self.board_locator.is_some()
            || self.board_grid.is_some()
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
        self.prev_classified = None;
    }

    /// Reset tracked ROI geometry and incremental patch baselines when the capture
    /// window is suspended (e.g. off-Space), while preserving learned templates and expected board.
    pub fn on_capture_suspended(&mut self) {
        self.tracker.reset();
        self.prev_classified = None;
        self.expected_patches = None;
        self.expected_geom = None;
        self.calm_mismatch_streak = 0;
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
        self.calm_mismatch_streak = 0;
        self.flip_candidate_streak = 0;
        self.prev_classified = None;
        if clear_templates {
            self.templates = None;
        }
    }

    /// Multi-hypothesis smart re-identification: evaluates cached templates, fresh
    /// startpos/zero-shot skin learning, and optional orientation flip, adopting
    /// whichever hypothesis yields a valid legal setup with highest confidence.
    pub fn smart_reidentify_frame(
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
        let score_obs = |obs: &Observation| -> (bool, f32) {
            let valid = cells_have_valid_setup(&obs.cells);
            (valid, obs.mean_confidence)
        };

        let first_ok = first.as_ref().ok().is_some_and(|o| {
            let (valid, mc) = score_obs(o);
            valid && mc >= 0.55 && o.min_confidence > 0.08
        });
        if first_ok {
            return first;
        }

        // Hypothesis 2: ignore existing/cached templates and run fresh Stage B+C + startpos learning.
        // Never discard a verified full 15-class startpos bank during mid-game unless the
        // frame looks like a fresh startpos or the board skin actually changed.
        let preserve_startpos_midgame = prev_templates
            .as_ref()
            .is_some_and(|b| b.origin == TemplateOrigin::StartposVerified && b.is_complete())
            && first.as_ref().is_ok_and(|o| {
                let occ = o.occupied_confidence(0.45);
                if occ.piece_count >= 30 {
                    return false;
                }
                if let Some(sp) = prev_templates
                    .as_ref()
                    .and_then(|b| b.skin_profile.as_ref())
                {
                    let live_skin = analyze_board_skin(frame, &o.geometry);
                    lab_dist(live_skin.profile.board_lab, sp.board_lab) < 18.0
                        && lab_dist(live_skin.profile.red_ink_lab, sp.red_ink_lab) < 22.0
                        && lab_dist(live_skin.profile.black_ink_lab, sp.black_ink_lab) < 22.0
                } else {
                    true
                }
            });
        let mut fresh_candidate: Option<Observation> = None;
        if prev_templates.is_some() && !force_reset_templates && !preserve_startpos_midgame {
            self.reset_for_reidentify(true);
            let fresh = self.process_frame(frame, ts_ms);
            if let Ok(fo) = fresh {
                let (fv, fc) = score_obs(&fo);
                if fv && fc >= 0.55 && fo.min_confidence > 0.08 {
                    return Ok(fo);
                }
                fresh_candidate = Some(fo);
            }
            if self.templates.is_none() {
                self.templates = prev_templates.clone();
                self.templates_from_cache = prev_from_cache;
            }
        }

        // Hypothesis 3: when orientation is auto, test 180°-flipped orientation.
        if orientation_override.is_none() {
            let flipped = self.active_orientation.flipped();
            self.set_orientation_override(Some(flipped));
            self.reset_for_reidentify(force_reset_templates);
            if let Ok(flip_obs) = self.process_frame(frame, ts_ms) {
                if score_obs(&flip_obs).0 {
                    self.set_orientation_override(None);
                    self.active_orientation = flipped;
                    return Ok(flip_obs);
                }
            }
            self.set_orientation_override(None);
            if self.templates.is_none() && prev_templates.is_some() {
                self.templates = prev_templates.clone();
                self.templates_from_cache = prev_from_cache;
            }
        }

        if let Some(fo) = fresh_candidate {
            if let Ok(ref o1) = first {
                let (fv, fc) = score_obs(&fo);
                let (v1, c1) = score_obs(o1);
                if (fv && !v1) || (fv == v1 && fc > c1 + 0.03) {
                    return Ok(fo);
                }
            } else {
                return Ok(fo);
            }
        }

        if force_reset_templates && self.templates.is_none() && prev_templates.is_some() {
            self.templates = prev_templates;
            self.templates_from_cache = prev_from_cache;
        }

        first
    }

    /// Apply user-corrected `(Square, Option<Piece>)` pairs directly onto the current frame,
    /// incrementally updating the active `TemplateBank` and re-classifying immediately.
    pub fn apply_square_corrections(
        &mut self,
        frame: &RgbaFrame,
        geom_override: Option<BoardGeometry>,
        orientation: Orientation,
        corrections: &[(Square, Option<xq_rules::Piece>)],
        ts_ms: u64,
    ) -> Result<Observation, VisionError> {
        if let Some(ref g) = geom_override {
            self.tracker
                .restore_geometry_with_dims(g.clone(), (frame.width, frame.height));
            if self.camera_mode || self.pinned_geometry.is_some() {
                self.pinned_geometry = Some((g.clone(), (frame.width, frame.height)));
            }
        }
        let geom = geom_override
            .or_else(|| self.tracker.update(frame).map(|l| l.geometry))
            .or_else(|| {
                let pred = self.board_locator.as_mut()?.locate(frame).ok()?;
                let g = pred.geometry?;
                self.tracker
                    .restore_geometry_with_dims(g.clone(), (frame.width, frame.height));
                Some(g)
            })
            .ok_or(VisionError::BoardNotFound)?;

        self.set_orientation_override(Some(orientation));
        let mut bank = self.templates.take().unwrap_or_else(|| TemplateBank {
            orientation,
            ..TemplateBank::default()
        });
        bank.orientation = orientation;
        for &(sq, piece) in corrections {
            bank.merge_entry_from_square(
                frame,
                &geom,
                orientation,
                sq,
                CellClass::from_piece(piece),
            );
        }

        if !bank.entries.iter().any(|e| e.class == CellClass::Empty) {
            let skin = analyze_board_skin(frame, &geom);
            let cells = crate::skin::reorient_skin_cells(&skin, orientation);
            for r in 0..RANKS {
                for f in 0..FILES {
                    if cells[r as usize][f as usize].camp == crate::skin::CampHint::Empty {
                        let sq = Square::new(f, r).expect("valid");
                        if !corrections.iter().any(|&(csq, _)| csq == sq) {
                            bank.merge_entry_from_square(
                                frame,
                                &geom,
                                orientation,
                                sq,
                                CellClass::Empty,
                            );
                            if bank
                                .entries
                                .iter()
                                .filter(|e| e.class == CellClass::Empty)
                                .count()
                                >= 6
                            {
                                break;
                            }
                        }
                    }
                }
            }
            bank.skin_profile = Some(skin.profile);
        }

        self.templates = Some(bank);
        self.templates_from_cache = false;
        self.templates_dirty = true;
        self.expected_patches = None;
        self.expected_geom = None;
        self.calm_mismatch_streak = 0;
        self.prev_classified = None;

        self.process_frame(frame, ts_ms)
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
        self.smart_reidentify_frame(frame, ts_ms, orientation_override, force_reset_templates)
    }

    pub fn has_detector(&self) -> bool {
        self.detector.is_some()
    }

    pub fn orientation_override(&self) -> Option<Orientation> {
        self.orientation_override
    }

    pub fn last_skin_fingerprint(&self) -> Option<u64> {
        self.last_skin
            .as_ref()
            .map(|s| s.profile.fingerprint)
            .or_else(|| {
                self.templates
                    .as_ref()
                    .and_then(|b| b.skin_profile.as_ref().map(|p| p.fingerprint))
            })
    }

    pub fn last_skin_profile(&self) -> Option<&SkinProfile> {
        self.last_skin.as_ref().map(|s| &s.profile).or_else(|| {
            self.templates
                .as_ref()
                .and_then(|b| b.skin_profile.as_ref())
        })
    }

    /// Anchor recognition to the last confirmed board placement (FEN). Works for
    /// any piece skin: we compare live cell patches to the calm look of *this*
    /// board after the last confirm, not to a fixed animation timeout.
    pub fn set_expected_board(&mut self, fen: Option<&str>) {
        self.expected_patches = None;
        self.expected_geom = None;
        self.calm_mismatch_streak = 0;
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
        if self.last_valid_geom_dims != Some((frame.width, frame.height)) {
            if self.last_valid_geom_dims.is_some() {
                self.expected_patches = None;
                self.expected_geom = None;
                self.calm_mismatch_streak = 0;
                self.prev_classified = None;
            }
            self.last_valid_geom = None;
            self.last_valid_geom_dims = Some((frame.width, frame.height));
        }

        let has_ai =
            self.detector.is_some() || self.cell_classifier.is_some() || self.board_grid.is_some();
        let effective_strategy = if self.strategy == RecognitionStrategy::DetectorOnly && !has_ai {
            RecognitionStrategy::Hybrid
        } else {
            self.strategy
        };

        let pinned_geom = self
            .pinned_geometry
            .as_ref()
            .filter(|(_, dims)| *dims == (0, 0) || *dims == (frame.width, frame.height))
            .map(|(g, _)| g.clone());
        let mut located = None;
        let mut ai_geom = pinned_geom;
        if ai_geom.is_none()
            && effective_strategy == RecognitionStrategy::DetectorOnly
            && self.last_valid_geom.is_none()
        {
            if let Some(loc_ai) = self.board_locator.as_mut() {
                if let Ok(pred) = loc_ai.locate(frame) {
                    if let Some(g) = pred.geometry {
                        self.tracker
                            .restore_geometry_with_dims(g.clone(), (frame.width, frame.height));
                        ai_geom = Some(g);
                    }
                }
            }
        }
        if ai_geom.is_none() {
            located = self.tracker.update(frame);
        }

        let mut geom = if let Some(g) = ai_geom {
            g
        } else {
            match (&located, effective_strategy) {
                (Some(loc), _) => loc.geometry.clone(),
                (None, RecognitionStrategy::Hybrid | RecognitionStrategy::DetectorOnly) => {
                    if let Some(loc_ai) = self.board_locator.as_mut() {
                        let pred = loc_ai.locate(frame)?;
                        let g = pred.geometry.ok_or(VisionError::BoardNotFound)?;
                        self.tracker
                            .restore_geometry_with_dims(g.clone(), (frame.width, frame.height));
                        g
                    } else {
                        let det = self.detector.as_mut().ok_or(VisionError::BoardNotFound)?;
                        let out = det.detect(frame)?;
                        fit_grid_from_detections(&out).ok_or(VisionError::BoardNotFound)?
                    }
                }
                (None, RecognitionStrategy::TemplateOnly) => {
                    return Err(VisionError::BoardNotFound)
                }
            }
        };

        let bounds = geom.outer_bounds(frame.width, frame.height);
        let mut quality = self.quality.evaluate(frame, bounds);
        if self.camera_mode && self.camera_stability_gate_blocks(&mut quality) {
            let orientation = self.orientation_override.unwrap_or(self.active_orientation);
            let cells = self
                .prev_classified
                .as_ref()
                .map(|p| p.cells)
                .unwrap_or_else(|| [[CellDist::uniform(); 9]; 10]);
            return Ok(Observation {
                frame_ts_ms: ts_ms,
                geometry: geom,
                cells,
                orientation,
                quality,
                source: RecognizerUsed::Template,
                mean_confidence: 0.0,
                min_confidence: 0.0,
                drifted_cells: 0,
                drifted_squares: 0,
                visibility: BoardVisibility::TransientEffect,
                skin_fingerprint: None,
            });
        }

        // Auto-bootstrap templates if missing and frame matches a start/ply-1 board
        if self.templates.is_none() && effective_strategy != RecognitionStrategy::DetectorOnly {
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

        let use_detector_only = effective_strategy == RecognitionStrategy::DetectorOnly;
        let has_templates = self.templates.as_ref().is_some_and(|b| b.is_usable());

        if !use_detector_only && has_templates {
            let mut orientation = self.orientation_override.unwrap_or(self.active_orientation);
            let can_incremental = !quality.is_exposed_bad
                && self.prev_classified.as_ref().is_some_and(|prev| {
                    let dual_ok = match (&prev.geom.dual_halves, &geom.dual_halves) {
                        (None, None) => true,
                        (Some(a), Some(b)) => (0..2).all(|i| {
                            (a[i].0[0][2] - b[i].0[0][2]).abs() <= 1.0
                                && (a[i].0[1][2] - b[i].0[1][2]).abs() <= 1.0
                        }),
                        _ => false,
                    };
                    prev.orientation == orientation
                        && prev.frame_dims == (frame.width, frame.height)
                        && prev.full_refresh_countdown > 0
                        && dual_ok
                        && prev.geom.col_x_offsets == geom.col_x_offsets
                        && prev.geom.row_y_offsets == geom.row_y_offsets
                        && (geom.h_img_from_board.0[0][2] - prev.geom.h_img_from_board.0[0][2])
                            .abs()
                            <= 1.0
                        && (geom.h_img_from_board.0[1][2] - prev.geom.h_img_from_board.0[1][2])
                            .abs()
                            <= 1.0
                        && (geom.cell_pitch_x - prev.geom.cell_pitch_x).abs() <= 0.5
                        && (geom.cell_pitch_y - prev.geom.cell_pitch_y).abs() <= 0.5
                });
            let (mut tpl_cells, mut stats) = {
                let bank = self.templates.as_ref().expect("checked");
                if can_incremental {
                    let prev = self.prev_classified.as_ref().expect("checked");
                    let (cells, patches, st, reclassified) =
                        TemplateClassifier::classify_incremental(
                            frame,
                            &geom,
                            orientation,
                            bank,
                            &prev.cells,
                            &prev.patches,
                            INCREMENTAL_PATCH_MAE_THRESHOLD,
                        );
                    if reclassified >= 8 {
                        let (full_cells, full_patches, full_st) =
                            TemplateClassifier::classify_with_patches(
                                frame,
                                &geom,
                                orientation,
                                bank,
                            );
                        self.prev_classified = Some(PrevClassifiedBoard {
                            geom: geom.clone(),
                            orientation,
                            frame_dims: (frame.width, frame.height),
                            cells: full_cells,
                            patches: full_patches,
                            full_refresh_countdown: INCREMENTAL_FULL_REFRESH_INTERVAL,
                        });
                        (full_cells, full_st)
                    } else {
                        self.prev_classified = Some(PrevClassifiedBoard {
                            geom: prev.geom.clone(),
                            orientation,
                            frame_dims: (frame.width, frame.height),
                            cells,
                            patches,
                            full_refresh_countdown: prev.full_refresh_countdown.saturating_sub(1),
                        });
                        (cells, st)
                    }
                } else {
                    let (cells, patches, st) =
                        TemplateClassifier::classify_with_patches(frame, &geom, orientation, bank);
                    self.prev_classified = Some(PrevClassifiedBoard {
                        geom: geom.clone(),
                        orientation,
                        frame_dims: (frame.width, frame.height),
                        cells,
                        patches,
                        full_refresh_countdown: INCREMENTAL_FULL_REFRESH_INTERVAL,
                    });
                    (cells, st)
                }
            };

            if self.orientation_override.is_none() {
                let low_cells = tpl_cells
                    .iter()
                    .flatten()
                    .filter(|c| c.argmax().1 < 0.60)
                    .count();
                let clear_enough_to_orient =
                    !quality.is_exposed_bad && stats.mean_confidence >= 0.65 && low_cells < 6;
                if clear_enough_to_orient {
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
                        self.calm_mismatch_streak = 0;
                        self.last_valid_geom = None;
                        self.prev_classified = None;
                    } else if cur_valid {
                        self.flip_candidate_streak = 0;
                    }
                } else {
                    self.flip_candidate_streak = 0;
                }
            }

            let bank_incomplete = self.templates.as_ref().is_some_and(|b| !b.is_complete());
            let non_empty_est: usize = tpl_cells
                .iter()
                .flatten()
                .filter(|c| c.argmax().0 != CellClass::Empty)
                .count();
            let setup_valid = cells_have_valid_setup(&tpl_cells);
            let severe_skin_mismatch = !setup_valid
                && stats.mean_confidence < 0.55
                && !quality.is_animating
                && !quality.is_exposed_bad;
            if (self.templates_from_cache || bank_incomplete || severe_skin_mismatch)
                && ts_ms >= self.relearn_cooldown_until_ms
                && (!setup_valid
                    || stats.mean_confidence < 0.50
                    || (bank_incomplete && non_empty_est >= 30))
            {
                match TemplateBank::sample_from_start_position_with_hint(
                    frame,
                    &geom,
                    self.orientation_override,
                ) {
                    Ok(fresh_bank) => {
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
                        self.calm_mismatch_streak = 0;
                        self.last_valid_geom = None;
                        self.prev_classified = None;
                    }
                    Err(_) => {
                        self.relearn_cooldown_until_ms = ts_ms.saturating_add(2_000);
                    }
                }
            }

            let bank = self.templates.as_ref().expect("checked");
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
                    if self.orientation_override.is_none()
                        && !quality.is_exposed_bad
                        && prev_stats.mean_confidence >= 0.65
                        && !cells_have_valid_setup(&prev_cells)
                    {
                        let prev_flipped = rotate_cells_180(&prev_cells);
                        if cells_have_valid_setup(&prev_flipped) {
                            orientation = orientation.flipped();
                            self.active_orientation = orientation;
                            prev_cells = prev_flipped;
                            self.expected_patches = None;
                            self.expected_geom = None;
                            self.calm_mismatch_streak = 0;
                            self.prev_classified = None;
                        }
                    }
                    if cells_have_valid_setup(&prev_cells) {
                        geom = prev_g.clone();
                        tpl_cells = prev_cells;
                        stats = prev_stats;
                        self.tracker
                            .restore_geometry_with_dims(prev_g, (frame.width, frame.height));
                        self.prev_classified = None;
                    }
                }
            }
            if cells_have_valid_setup(&tpl_cells) && stats.mean_confidence >= 0.70 {
                self.last_valid_geom = Some(geom.clone());
                self.last_valid_geom_dims = Some((frame.width, frame.height));
            }

            let skin_fp = self
                .templates
                .as_ref()
                .and_then(|b| b.skin_profile.as_ref())
                .map(|p| p.fingerprint);

            let (drifted_cells, drifted_squares) = self.apply_expected_residual(
                frame,
                &geom,
                orientation,
                quality.is_animating,
                &mut tpl_cells,
                &mut stats,
            );
            self.maybe_learn_corner_empties(
                frame,
                &geom,
                orientation,
                quality.is_animating,
                drifted_squares,
                &mut tpl_cells,
                &mut stats,
            );
            let setup_valid_after = cells_have_valid_setup(&tpl_cells);
            let low_tpl = stats.min_confidence < self.low_conf_tau || stats.mean_confidence < 0.72;
            let severe_drift = drifted_cells >= 6;
            let incomplete_moved = bank_incomplete && drifted_cells > 0;
            let cooled = ts_ms >= self.detector_cooldown_until_ms;
            let need_detector = effective_strategy == RecognitionStrategy::Hybrid
                && has_ai
                && (low_tpl
                    || !setup_valid_after
                    || ((severe_drift || incomplete_moved) && cooled));

            if !need_detector {
                let visibility = self.compute_visibility(
                    &quality,
                    &tpl_cells,
                    drifted_cells,
                    stats.mean_confidence,
                );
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
                    visibility,
                    skin_fingerprint: skin_fp,
                });
            }

            if !low_tpl && setup_valid_after {
                self.detector_cooldown_until_ms = ts_ms.saturating_add(500);
            }

            if let Some(det) = self.detector.as_mut() {
                if let Ok(out) = det.detect(frame) {
                    let det_cells = detections_to_cells(&out, &geom, orientation);
                    let fused = fuse_cells(&tpl_cells, &det_cells, 0.55, 0.45);
                    let (mean_c, min_c) = summarize_cell_confidence(&fused);
                    let visibility =
                        self.compute_visibility(&quality, &fused, drifted_cells, mean_c);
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
                        visibility,
                        skin_fingerprint: skin_fp,
                    });
                }
            } else if let Some(grid) = self.board_grid.as_mut() {
                if let Ok(gp) = grid.recognize_board(frame, &geom, orientation) {
                    let fused = match self.templates.as_ref() {
                        Some(bank) => fuse_cells_with_bank(&tpl_cells, &gp.cells, bank),
                        None => fuse_cells(&tpl_cells, &gp.cells, 0.45, 0.55),
                    };
                    let dec = decode_constrained_board(&fused, None, orientation);
                    let (mean_c, min_c) = summarize_cell_confidence(&dec.cells);
                    let ai_occ = gp.effective_occluded_count(0.60, 0.85);
                    if bank_incomplete && mean_c >= 0.85 && ai_occ == 0 {
                        let tmp_obs = Observation {
                            frame_ts_ms: ts_ms,
                            geometry: geom.clone(),
                            cells: dec.cells,
                            orientation,
                            quality,
                            source: RecognizerUsed::Fused,
                            mean_confidence: mean_c,
                            min_confidence: min_c,
                            drifted_cells: drifted_cells.min(90) as u8,
                            drifted_squares,
                            visibility: BoardVisibility::Clear,
                            skin_fingerprint: skin_fp,
                        };
                        if let Some(valid_pos) = [Color::Red, Color::Black]
                            .into_iter()
                            .find_map(|c| tmp_obs.argmax_position(c))
                        {
                            if let Some(bank) = self.templates.as_mut() {
                                let mut added = false;
                                for r in 0..RANKS {
                                    for f in 0..FILES {
                                        let sq = Square::new(f, r).expect("valid");
                                        if let Some(pc) = valid_pos.get(sq) {
                                            let cell_conf =
                                                dec.cells[r as usize][f as usize].argmax().1;
                                            let cls = CellClass::from_piece(Some(pc));
                                            if cell_conf >= 0.82
                                                && !bank.entries.iter().any(|e| e.class == cls)
                                            {
                                                bank.merge_entry_from_square(
                                                    frame,
                                                    &geom,
                                                    orientation,
                                                    sq,
                                                    cls,
                                                );
                                                added = true;
                                            }
                                        }
                                    }
                                }
                                if added {
                                    self.templates_dirty = true;
                                    self.prev_classified = None;
                                }
                            }
                        }
                    }
                    let visibility = if ai_occ >= 3 {
                        BoardVisibility::Occluded {
                            unreadable_cells: ai_occ.min(90) as u8,
                        }
                    } else {
                        self.compute_visibility(&quality, &dec.cells, drifted_cells, mean_c)
                    };
                    return Ok(Observation {
                        frame_ts_ms: ts_ms,
                        geometry: geom,
                        cells: dec.cells,
                        orientation,
                        quality,
                        source: RecognizerUsed::Fused,
                        mean_confidence: mean_c,
                        min_confidence: min_c,
                        drifted_cells: drifted_cells.min(90) as u8,
                        drifted_squares,
                        visibility,
                        skin_fingerprint: skin_fp,
                    });
                }
            } else if let Some(cls) = self.cell_classifier.as_mut() {
                if let Ok(cls_cells) = cls.classify_board(frame, &geom, orientation) {
                    let fused = match self.templates.as_ref() {
                        Some(bank) => fuse_cells_with_bank(&tpl_cells, &cls_cells, bank),
                        None => fuse_cells(&tpl_cells, &cls_cells, 0.50, 0.50),
                    };
                    let (mean_c, min_c) = summarize_cell_confidence(&fused);
                    let visibility =
                        self.compute_visibility(&quality, &fused, drifted_cells, mean_c);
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
                        visibility,
                        skin_fingerprint: skin_fp,
                    });
                }
            }

            let visibility =
                self.compute_visibility(&quality, &tpl_cells, drifted_cells, stats.mean_confidence);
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
                visibility,
                skin_fingerprint: skin_fp,
            });
        }

        // Detector fallback / DetectorOnly path
        if effective_strategy != RecognitionStrategy::TemplateOnly {
            if let Some(det) = self.detector.as_mut() {
                let out = det.detect(frame)?;
                let orientation = self
                    .orientation_override
                    .unwrap_or_else(|| infer_orientation_from_detections(&out, &geom));
                let det_cells = detections_to_cells(&out, &geom, orientation);
                let (mean_c, min_c) = summarize_cell_confidence(&det_cells);
                let visibility = self.compute_visibility(&quality, &det_cells, 0, mean_c);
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
                    visibility,
                    skin_fingerprint: None,
                };
                if self.templates.is_none() && min_c >= 0.72 {
                    if let Some(pos) = [Color::Red, Color::Black]
                        .into_iter()
                        .find_map(|c| obs.argmax_position(c))
                    {
                        if let Ok(bank) =
                            TemplateBank::sample_from_fen_partial(frame, &geom, orientation, &pos)
                        {
                            self.templates_from_cache = false;
                            self.templates_dirty = true;
                            self.templates = Some(bank);
                        }
                    }
                }
                return Ok(obs);
            }
        }

        // Vision v2 Stage 2 full-board context recognizer fallback when no templates exist yet.
        if effective_strategy != RecognitionStrategy::TemplateOnly {
            if let Some(grid) = self.board_grid.as_mut() {
                let skin = analyze_board_skin(frame, &geom);
                let skin_fp = Some(skin.profile.fingerprint);
                let init_orient = self
                    .orientation_override
                    .or(skin.inferred_orientation)
                    .or_else(|| infer_orientation_from_chroma(frame, &geom))
                    .unwrap_or(self.active_orientation);
                self.last_skin = Some(skin);
                let gp = grid.recognize_board(frame, &geom, init_orient)?;
                let orient_hint = if self.orientation_override.is_none() {
                    Some(gp.orient_probs)
                } else {
                    None
                };
                let dec = decode_constrained_board(&gp.cells, orient_hint, init_orient);
                if self.orientation_override.is_none() {
                    self.active_orientation = dec.orientation;
                }
                let (mean_c, min_c) = summarize_cell_confidence(&dec.cells);
                let ai_occ = gp.effective_occluded_count(0.60, 0.85);
                let visibility = if ai_occ >= 3 {
                    BoardVisibility::Occluded {
                        unreadable_cells: ai_occ.min(90) as u8,
                    }
                } else {
                    self.compute_visibility(&quality, &dec.cells, 0, mean_c)
                };
                let obs = Observation {
                    frame_ts_ms: ts_ms,
                    geometry: geom.clone(),
                    cells: dec.cells,
                    orientation: dec.orientation,
                    quality,
                    source: RecognizerUsed::Detector,
                    mean_confidence: mean_c,
                    min_confidence: min_c,
                    drifted_cells: 0,
                    drifted_squares: 0,
                    visibility,
                    skin_fingerprint: skin_fp,
                };
                if mean_c >= 0.80 && ai_occ == 0 && cells_have_valid_setup(&dec.cells) {
                    self.last_valid_geom = Some(geom.clone());
                    self.last_valid_geom_dims = Some((frame.width, frame.height));
                }
                if self.templates.is_none() && mean_c >= 0.88 && min_c >= 0.45 && ai_occ == 0 {
                    if let Some(pos) = [Color::Red, Color::Black]
                        .into_iter()
                        .find_map(|c| obs.argmax_position(c))
                    {
                        if let Ok(bank) = TemplateBank::sample_from_fen_partial(
                            frame,
                            &geom,
                            dec.orientation,
                            &pos,
                        ) {
                            self.templates_from_cache = false;
                            self.templates_dirty = true;
                            self.templates = Some(bank);
                        }
                    }
                }
                return Ok(obs);
            }
        }

        // Lightweight 90-cell 15-class ONNX classifier fallback when no templates exist yet.
        if effective_strategy != RecognitionStrategy::TemplateOnly {
            if let Some(cls) = self.cell_classifier.as_mut() {
                let skin = analyze_board_skin(frame, &geom);
                let skin_fp = Some(skin.profile.fingerprint);
                let mut orientation = self
                    .orientation_override
                    .or(skin.inferred_orientation)
                    .or_else(|| infer_orientation_from_chroma(frame, &geom))
                    .unwrap_or(self.active_orientation);
                self.last_skin = Some(skin);
                let mut cls_cells = cls.classify_board(frame, &geom, orientation)?;
                if self.orientation_override.is_none() {
                    let flipped = rotate_cells_180(&cls_cells);
                    if orientation_legality_score(&flipped)
                        > orientation_legality_score(&cls_cells) + 20
                    {
                        orientation = orientation.flipped();
                        cls_cells = flipped;
                    }
                    self.active_orientation = orientation;
                }
                let (mean_c, min_c) = summarize_cell_confidence(&cls_cells);
                let visibility = self.compute_visibility(&quality, &cls_cells, 0, mean_c);
                let obs = Observation {
                    frame_ts_ms: ts_ms,
                    geometry: geom.clone(),
                    cells: cls_cells,
                    orientation,
                    quality,
                    source: RecognizerUsed::Detector,
                    mean_confidence: mean_c,
                    min_confidence: min_c,
                    drifted_cells: 0,
                    drifted_squares: 0,
                    visibility,
                    skin_fingerprint: skin_fp,
                };
                if self.templates.is_none() && min_c >= 0.72 {
                    if let Some(pos) = [Color::Red, Color::Black]
                        .into_iter()
                        .find_map(|c| obs.argmax_position(c))
                    {
                        if let Ok(bank) =
                            TemplateBank::sample_from_fen_partial(frame, &geom, orientation, &pos)
                        {
                            self.templates_from_cache = false;
                            self.templates_dirty = true;
                            self.templates = Some(bank);
                        }
                    }
                }
                return Ok(obs);
            }
        }

        // Stage B + Stage C zero-shot fallback when no templates or AI model exist yet.
        let skin = analyze_board_skin(frame, &geom);
        let skin_fp = Some(skin.profile.fingerprint);
        let orientation = self
            .orientation_override
            .or(skin.inferred_orientation)
            .or_else(|| infer_orientation_from_chroma(frame, &geom))
            .unwrap_or(self.active_orientation);
        if self.orientation_override.is_none() {
            self.active_orientation = orientation;
        }
        self.last_skin = Some(skin.clone());

        if skin.occupied_count >= 2 {
            let (zs_cells, zs_stats) = solve_zero_shot_cells(frame, &geom, orientation, &skin);
            let zs_valid = cells_have_valid_setup(&zs_cells);
            let visibility =
                self.compute_visibility(&quality, &zs_cells, 0, zs_stats.mean_confidence);
            let obs = Observation {
                frame_ts_ms: ts_ms,
                geometry: geom.clone(),
                cells: zs_cells,
                orientation,
                quality,
                source: RecognizerUsed::Template,
                mean_confidence: zs_stats.mean_confidence,
                min_confidence: zs_stats.min_confidence,
                drifted_cells: 0,
                drifted_squares: 0,
                visibility,
                skin_fingerprint: skin_fp,
            };
            if self.templates.is_none() && zs_valid && zs_stats.mean_confidence >= 0.62 {
                if let Some(pos) = [Color::Red, Color::Black]
                    .into_iter()
                    .find_map(|c| obs.argmax_position(c))
                {
                    if let Ok(mut bank) =
                        TemplateBank::sample_from_fen_partial(frame, &geom, orientation, &pos)
                    {
                        bank.origin = TemplateOrigin::PartialZeroShot;
                        self.templates_from_cache = false;
                        self.templates_dirty = true;
                        self.templates = Some(bank);
                    }
                }
            }
            return Ok(obs);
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
            visibility: if quality.is_exposed_bad {
                BoardVisibility::Occluded {
                    unreadable_cells: 90,
                }
            } else {
                BoardVisibility::Clear
            },
            skin_fingerprint: skin_fp,
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn maybe_learn_corner_empties(
        &mut self,
        frame: &RgbaFrame,
        geom: &BoardGeometry,
        orientation: Orientation,
        is_animating: bool,
        drifted_squares: u128,
        cells: &mut [[CellDist; 9]; 10],
        stats: &mut TemplateStats,
    ) {
        if is_animating || stats.mean_confidence < 0.78 {
            return;
        }
        let Some(expected) = self.expected_classes else {
            return;
        };
        let expected_matches: usize = (0..RANKS as usize)
            .map(|r| {
                (0..FILES as usize)
                    .filter(|&f| cells[r][f].argmax().0 == expected[r][f])
                    .count()
            })
            .sum();
        if expected_matches < 86 {
            return;
        }
        let Some(ref mut bank) = self.templates else {
            return;
        };
        if !bank.is_usable() || bank.orientation != orientation {
            return;
        }
        const CORNERS: [(u8, u8); 4] = [(0, 0), (8, 0), (0, 9), (8, 9)];
        let mut learned = Vec::new();
        for &(file, rank) in &CORNERS {
            let r = rank as usize;
            let f = file as usize;
            let (top_cls, top_conf) = cells[r][f].argmax();
            if expected[r][f] != CellClass::Empty
                || cells[r][f].prob(None) >= 0.72
                || (top_cls != CellClass::Empty && top_conf >= 0.85)
            {
                continue;
            }
            let sq = Square::new(file, rank).expect("valid corner");
            if (drifted_squares & Observation::square_bit(sq)) != 0 {
                continue;
            }
            if bank.learn_vacated_corner_empty(frame, geom, orientation, sq) {
                self.templates_dirty = true;
                learned.push(sq);
            }
        }
        if learned.is_empty() {
            return;
        }
        self.prev_classified = None;
        let bank_ref = self.templates.as_ref().expect("just mutated");
        for sq in learned {
            if let Some((dist, _)) =
                TemplateClassifier::classify_cell_at(frame, geom, orientation, bank_ref, sq)
            {
                cells[sq.rank as usize][sq.file as usize] = dist;
            }
        }
        let (mean_c, min_c) = summarize_cell_confidence(cells);
        stats.mean_confidence = mean_c;
        stats.min_confidence = min_c;
    }

    fn compute_visibility(
        &self,
        quality: &FrameQuality,
        cells: &[[CellDist; 9]; 10],
        drifted_cells: usize,
        mean_confidence: f32,
    ) -> BoardVisibility {
        if quality.is_exposed_bad {
            return BoardVisibility::Occluded {
                unreadable_cells: 90,
            };
        }
        let low_cells = cells
            .iter()
            .flatten()
            .filter(|c| c.argmax().1 < 0.60)
            .count()
            .min(90) as u8;
        if low_cells >= 6 {
            if quality.is_animating {
                return BoardVisibility::TransientEffect;
            }
            if low_cells <= 14 {
                if let Some(expected) = self.expected_classes {
                    let expected_match_on_clear: usize = (0..RANKS as usize)
                        .map(|r| {
                            (0..FILES as usize)
                                .filter(|&f| {
                                    let (cls, conf) = cells[r][f].argmax();
                                    conf >= 0.60 && cls == expected[r][f]
                                })
                                .count()
                        })
                        .sum();
                    if expected_match_on_clear >= 74 && mean_confidence >= 0.72 {
                        return BoardVisibility::TransientEffect;
                    }
                }
            }
            return BoardVisibility::Occluded {
                unreadable_cells: low_cells,
            };
        }
        if drifted_cells >= 8 {
            let match_cnt = self.expected_classes.map(|expected| {
                (0..RANKS as usize)
                    .map(|r| {
                        (0..FILES as usize)
                            .filter(|&f| cells[r][f].argmax().0 == expected[r][f])
                            .count()
                    })
                    .sum::<usize>()
            });
            if match_cnt.is_some_and(|m| m >= 88) && mean_confidence >= 0.80 && low_cells <= 2 {
                return BoardVisibility::Clear;
            }
            if !quality.is_animating && !cells_have_valid_setup(cells) {
                return BoardVisibility::Occluded {
                    unreadable_cells: drifted_cells.min(90) as u8,
                };
            }
            // A calm, valid board that differs markedly from the previous game's
            // `expected_classes` (e.g. external rematch to startpos or switching to
            // another midgame board) naturally drifts >= 8 cells against the old
            // game's `expected_patches`. Returning `TransientEffect` here deadlocks
            // tracker's new-game / foreign-board detection because `expected_patches`
            // only resets after tracker confirms the new board.
            if !quality.is_animating
                && low_cells <= 4
                && mean_confidence >= 0.75
                && match_cnt.is_some_and(|m| m <= 82)
                && cells_have_valid_setup(cells)
            {
                return BoardVisibility::Clear;
            }
            return BoardVisibility::TransientEffect;
        }
        BoardVisibility::Clear
    }

    /// Produce a 5-stage diagnostic report even when setup validation fails so the UI can
    /// tell the user exactly whether capture, grid, occupancy/color, glyph, or rule check failed.
    pub fn diagnose_observation(
        &self,
        obs_res: &Result<Observation, VisionError>,
        preferred_stm: Option<Color>,
    ) -> RecognitionReport {
        let has_templates = self.templates.as_ref().is_some_and(|b| b.is_usable());
        let has_detector = self.has_ai_model();
        let obs = match obs_res {
            Ok(o) => o,
            Err(VisionError::BoardNotFound) => {
                return RecognitionReport {
                    stage: RecognitionStage::GridNotFound,
                    stage_message: "未定位到 9×10 棋盘网格：请确认棋盘完整可见、无强反光或极端裁剪"
                        .into(),
                    geometry: self.tracker.last_geometry().cloned(),
                    orientation: self.orientation_override.unwrap_or(self.active_orientation),
                    raw_fen: None,
                    valid_fen: None,
                    piece_count: 0,
                    red_count: 0,
                    black_count: 0,
                    confidence_pct: None,
                    has_templates,
                    has_detector,
                    skin_fingerprint: self.last_skin_fingerprint(),
                    problem_squares: Vec::new(),
                };
            }
            Err(e) => {
                return RecognitionReport {
                    stage: RecognitionStage::CaptureError,
                    stage_message: format!("画面识别异常：{e}"),
                    geometry: self.tracker.last_geometry().cloned(),
                    orientation: self.orientation_override.unwrap_or(self.active_orientation),
                    raw_fen: None,
                    valid_fen: None,
                    piece_count: 0,
                    red_count: 0,
                    black_count: 0,
                    confidence_pct: None,
                    has_templates,
                    has_detector,
                    skin_fingerprint: self.last_skin_fingerprint(),
                    problem_squares: Vec::new(),
                };
            }
        };

        let start = Position::start();
        let base_pos = obs.argmax_position_unchecked(Color::Red);
        let same_board = |a: &Position, b: &Position| -> bool {
            (0..RANKS).all(|r| {
                (0..FILES).all(|f| {
                    let sq = Square::new(f, r).expect("valid");
                    a.get(sq) == b.get(sq)
                })
            })
        };
        let stm = if same_board(&base_pos, &start) {
            Color::Red
        } else if start.legal_moves().into_iter().any(|mv| {
            let mut next = start.clone();
            next.apply(mv).is_ok() && same_board(&base_pos, &next)
        }) {
            Color::Black
        } else {
            preferred_stm.unwrap_or(match obs.orientation {
                Orientation::BlackBottom => Color::Black,
                Orientation::RedBottom => Color::Red,
            })
        };
        let raw_pos = obs.argmax_position_unchecked(stm);
        let raw_fen = raw_pos.to_fen();
        let mut piece_count = 0u8;
        let mut red_count = 0u8;
        let mut black_count = 0u8;
        for r in 0..RANKS {
            for f in 0..FILES {
                let sq = Square::new(f, r).expect("valid");
                if let Some(p) = raw_pos.get(sq) {
                    piece_count += 1;
                    match p.color {
                        Color::Red => red_count += 1,
                        Color::Black => black_count += 1,
                    }
                }
            }
        }
        let occ = obs.occupied_confidence(0.50);
        let effective_conf = if occ.piece_count > 0 {
            obs.mean_confidence.min(occ.mean_conf)
        } else {
            obs.mean_confidence
        };
        let conf_pct = if obs.mean_confidence > 0.0 {
            Some((effective_conf * 100.0).round().clamp(0.0, 100.0) as u8)
        } else {
            None
        };

        let valid_fen = [stm, stm.opposite()]
            .into_iter()
            .find_map(|cand_stm| obs.argmax_position(cand_stm).map(|p| p.to_fen()));

        let mut problem_squares: Vec<CellDiagnosis> = Vec::new();
        for r in 0..RANKS {
            for f in 0..FILES {
                let cell = &obs.cells[r as usize][f as usize];
                let sq = Square::new(f, r).expect("valid");
                let (top1, p1) = cell.argmax();
                let mut second: Option<(CellClass, f32)> = None;
                for (idx, &p) in cell.probs.iter().enumerate() {
                    if let Some(cls) = CellClass::from_index(idx) {
                        if cls != top1 && second.map_or(true, |(_, bp)| p > bp) {
                            second = Some((cls, p));
                        }
                    }
                }
                let p_pct = (p1 * 100.0).round().clamp(0.0, 100.0) as u8;
                let rule_bad = top1.to_piece().is_some_and(|pc| {
                    use xq_rules::PieceKind;
                    match pc.kind {
                        PieceKind::King => {
                            !(3..=5).contains(&sq.file)
                                || !matches!(
                                    (pc.color, sq.rank),
                                    (xq_rules::Color::Red, 0..=2) | (xq_rules::Color::Black, 7..=9)
                                )
                        }
                        PieceKind::Advisor => !matches!(
                            (pc.color, sq.file, sq.rank),
                            (xq_rules::Color::Red, 3 | 5, 0 | 2)
                                | (xq_rules::Color::Red, 4, 1)
                                | (xq_rules::Color::Black, 3 | 5, 7 | 9)
                                | (xq_rules::Color::Black, 4, 8)
                        ),
                        PieceKind::Elephant => !matches!(
                            (pc.color, sq.file, sq.rank),
                            (xq_rules::Color::Red, 2 | 6, 0 | 4)
                                | (xq_rules::Color::Red, 0 | 4 | 8, 2)
                                | (xq_rules::Color::Black, 2 | 6, 5 | 9)
                                | (xq_rules::Color::Black, 0 | 4 | 8, 7)
                        ),
                        PieceKind::Pawn => match pc.color {
                            xq_rules::Color::Red => {
                                sq.rank < 3 || (sq.rank < 5 && sq.file % 2 != 0)
                            }
                            xq_rules::Color::Black => {
                                sq.rank > 6 || (sq.rank > 4 && sq.file % 2 != 0)
                            }
                        },
                        _ => false,
                    }
                });
                if rule_bad {
                    problem_squares.push(CellDiagnosis {
                        square: sq.to_uci(),
                        top1_class: top1,
                        top2_class: second.map(|(c, _)| c),
                        conf_pct: p_pct,
                        reason: "该格棋子位置不符合象棋走法/九宫规则".into(),
                    });
                } else if p1 < 0.62 && obs.mean_confidence > 0.0 {
                    problem_squares.push(CellDiagnosis {
                        square: sq.to_uci(),
                        top1_class: top1,
                        top2_class: second.map(|(c, _)| c),
                        conf_pct: p_pct,
                        reason: format!("字形置信度偏低 ({p_pct}%)"),
                    });
                }
            }
        }
        problem_squares.sort_by_key(|d| d.conf_pct);
        problem_squares.truncate(6);

        if obs.mean_confidence < 0.05 && !has_templates && !has_detector {
            return RecognitionReport {
                stage: RecognitionStage::LearningSkin,
                stage_message:
                    "网格已锁定，尚未检出足够棋子；请确认外部窗口处于对局画面并点「重新识别」"
                        .into(),
                geometry: Some(obs.geometry.clone()),
                orientation: obs.orientation,
                raw_fen: Some(raw_fen),
                valid_fen: None,
                piece_count,
                red_count,
                black_count,
                confidence_pct: conf_pct,
                has_templates,
                has_detector,
                skin_fingerprint: obs.skin_fingerprint,
                problem_squares,
            };
        }

        if let Some(v_fen) = valid_fen {
            let pieces_confident = occ.low_conf_count < 2 || occ.min_conf >= 0.45;
            if obs.mean_confidence >= 0.40
                && effective_conf >= 0.45
                && obs.min_confidence > 0.05
                && pieces_confident
            {
                return RecognitionReport {
                    stage: RecognitionStage::Ready,
                    stage_message: format!(
                        "棋盘与 {piece_count} 枚棋子识别就绪（红{red_count}/黑{black_count}）"
                    ),
                    geometry: Some(obs.geometry.clone()),
                    orientation: obs.orientation,
                    raw_fen: Some(raw_fen),
                    valid_fen: Some(v_fen),
                    piece_count,
                    red_count,
                    black_count,
                    confidence_pct: conf_pct,
                    has_templates,
                    has_detector,
                    skin_fingerprint: obs.skin_fingerprint,
                    problem_squares,
                };
            }
            let uncertain_msg = match obs.visibility {
                BoardVisibility::Occluded { unreadable_cells } if unreadable_cells >= 4 => format!(
                    "棋盘局部可能被弹窗或遮挡物盖住（约 {unreadable_cells} 格受影响），请移开遮挡后重试"
                ),
                BoardVisibility::TransientEffect => {
                    "检测到落子动画或特效干扰，请等待画面静止后自动刷新".into()
                }
                _ if obs.quality.is_exposed_bad => {
                    if obs.quality.mean_luma < 18.0 {
                        "画面过暗，请调亮目标窗口或改善光线后重试".into()
                    } else {
                        "画面过曝发白，请避免强光反光或调低亮度后重试".into()
                    }
                }
                _ if obs.quality.is_animating => {
                    "画面仍在移动或播放动画，请等待静止后自动刷新".into()
                }
                _ => "棋盘已锁定，但部分棋子置信度偏低；可在预览图点击高亮棋子一键纠偏".into(),
            };
            return RecognitionReport {
                stage: RecognitionStage::PieceUncertain,
                stage_message: uncertain_msg,
                geometry: Some(obs.geometry.clone()),
                orientation: obs.orientation,
                raw_fen: Some(raw_fen),
                valid_fen: Some(v_fen),
                piece_count,
                red_count,
                black_count,
                confidence_pct: conf_pct,
                has_templates,
                has_detector,
                skin_fingerprint: obs.skin_fingerprint,
                problem_squares,
            };
        }

        let rule_err = raw_pos
            .validate_setup()
            .err()
            .unwrap_or_else(|| "棋面未通过合法性校验".into());
        let first_sq_hint = problem_squares
            .first()
            .map(|d| format!("（如 {}）", d.square))
            .unwrap_or_default();
        let invalid_msg = match obs.visibility {
            BoardVisibility::Occluded { unreadable_cells } if unreadable_cells >= 4 => format!(
                "棋盘局部被遮挡（约 {unreadable_cells} 格不可读），导致校验未通过；请移开弹窗/遮挡物后重试"
            ),
            BoardVisibility::TransientEffect => {
                "检测到落子动画或弹窗特效干扰，请等待画面静止后自动重试".into()
            }
            _ if obs.quality.is_exposed_bad => {
                if obs.quality.mean_luma < 18.0 {
                    "画面过暗导致棋子识别异常，请调亮目标窗口后重试".into()
                } else {
                    "画面过曝发白导致棋子识别异常，请减少反光或调低亮度后重试".into()
                }
            }
            _ if obs.quality.is_animating => {
                "检测到画面动画尚未静止，请稍候自动重新识别".into()
            }
            _ => format!(
                "棋盘与 {piece_count} 子位置已对齐（红{red_count}/黑{black_count}），但校验未通过：{rule_err}{first_sq_hint}；可在预览图直接点击错子修正"
            ),
        };
        RecognitionReport {
            stage: RecognitionStage::RuleInvalid,
            stage_message: invalid_msg,
            geometry: Some(obs.geometry.clone()),
            orientation: obs.orientation,
            raw_fen: Some(raw_fen),
            valid_fen: None,
            piece_count,
            red_count,
            black_count,
            confidence_pct: conf_pct,
            has_templates,
            has_detector,
            skin_fingerprint: obs.skin_fingerprint,
            problem_squares,
        }
    }

    /// Returns `(drifted_count, drifted_mask)` for intersections whose live patch drifted vs the expected calm patches.
    fn apply_expected_residual(
        &mut self,
        frame: &RgbaFrame,
        geom: &BoardGeometry,
        orientation: Orientation,
        is_animating: bool,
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
                || prev_g.dual_halves.is_some() != geom.dual_halves.is_some()
                || prev_g.col_x_offsets != geom.col_x_offsets
                || prev_g.row_y_offsets != geom.row_y_offsets
            {
                self.expected_patches = None;
                self.expected_geom = None;
                self.calm_mismatch_streak = 0;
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
            if !is_animating && matching_cells >= 88 && stats.mean_confidence >= 0.70 {
                self.expected_patches = Some(capture_expected_patches(
                    frame,
                    geom,
                    orientation,
                    self.prev_classified.as_ref(),
                ));
                self.expected_geom = Some(geom.clone());
                self.calm_mismatch_streak = 0;
            }
            return (0, 0);
        }

        let ref_geom = self.expected_geom.as_ref().unwrap_or(geom).clone();
        let patches = self.expected_patches.as_ref().expect("checked");
        let mut residuals = [0.0f32; 90];
        let mut idx = 0usize;
        if let Some(prev) = self
            .prev_classified
            .as_ref()
            .filter(|p| p.orientation == orientation && same_grid_geom(&p.geom, &ref_geom))
        {
            for (rank, patch_row) in patches.iter().enumerate().take(RANKS as usize) {
                for (file, exp_patch) in patch_row.iter().enumerate().take(FILES as usize) {
                    let live = &prev.patches[rank][file].luma;
                    residuals[idx] = if live.is_empty() {
                        0.0
                    } else {
                        patch_mae(live, exp_patch)
                    };
                    idx += 1;
                }
            }
        } else {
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
        }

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
            self.calm_mismatch_streak = 0;
        } else if !is_animating
            && drifted_total >= 6
            && matching_cells >= 89
            && stats.mean_confidence >= 0.84
        {
            let low_cells = cells
                .iter()
                .flatten()
                .filter(|c| c.argmax().1 < 0.62)
                .count();
            if low_cells <= 1 {
                self.calm_mismatch_streak = self.calm_mismatch_streak.saturating_add(1);
                if self.calm_mismatch_streak >= 2 {
                    self.expected_patches = Some(capture_expected_patches(
                        frame,
                        geom,
                        orientation,
                        self.prev_classified.as_ref(),
                    ));
                    self.expected_geom = Some(geom.clone());
                    self.calm_mismatch_streak = 0;
                    self.residual_calm_ema = 0.04;
                    return (0, 0);
                }
            } else {
                self.calm_mismatch_streak = 0;
            }
        } else {
            self.calm_mismatch_streak = 0;
        }
        if drifted_total == 0 {
            return (0, 0);
        }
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
                    if top_cls == expected_cls {
                        modified = true;
                        if matches!(expected_cls, CellClass::RedKing | CellClass::BlackKing) {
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

fn same_homography(a: &Mat3, b: &Mat3) -> bool {
    for r in 0..3 {
        for c in 0..3 {
            let tol = if c == 2 && r < 2 { 0.01 } else { 1e-4 };
            if (a.0[r][c] - b.0[r][c]).abs() > tol {
                return false;
            }
        }
    }
    true
}

fn same_grid_geom(a: &BoardGeometry, b: &BoardGeometry) -> bool {
    if !same_homography(&a.h_img_from_board, &b.h_img_from_board) {
        return false;
    }
    let dual_eq = match (&a.dual_halves, &b.dual_halves) {
        (None, None) => true,
        (Some(ha), Some(hb)) => same_homography(&ha[0], &hb[0]) && same_homography(&ha[1], &hb[1]),
        _ => false,
    };
    dual_eq
        && (a.cell_pitch_x - b.cell_pitch_x).abs() <= 0.01
        && (a.cell_pitch_y - b.cell_pitch_y).abs() <= 0.01
        && a.col_x_offsets == b.col_x_offsets
        && a.row_y_offsets == b.row_y_offsets
}

fn capture_expected_patches(
    frame: &RgbaFrame,
    geom: &BoardGeometry,
    orientation: Orientation,
    prev_classified: Option<&PrevClassifiedBoard>,
) -> [[Vec<f32>; 9]; 10] {
    if let Some(prev) =
        prev_classified.filter(|p| p.orientation == orientation && same_grid_geom(&p.geom, geom))
    {
        return std::array::from_fn(|r| {
            std::array::from_fn(|f| {
                let luma = &prev.patches[r][f].luma;
                if luma.len() == PATCH_DIM * PATCH_DIM {
                    luma.clone()
                } else {
                    vec![0.0f32; PATCH_DIM * PATCH_DIM]
                }
            })
        });
    }
    snapshot_cell_patches(frame, geom, orientation)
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

/// Bank-aware log-linear fusion between template bank (`tpl`) and AI classifier (`ai`).
/// When `bank` is incomplete (e.g. mid-game partial bootstrap), classes missing from the bank
/// must not be suppressed by template scores, so we weight AI heavily (`0.10 / 0.90`) on those
/// cells and moderately (`0.35 / 0.65`) on covered cells. Complete banks keep symmetric `0.50 / 0.50`.
pub fn fuse_cells_with_bank(
    tpl: &[[CellDist; 9]; 10],
    ai: &[[CellDist; 9]; 10],
    bank: &TemplateBank,
) -> [[CellDist; 9]; 10] {
    if bank.is_complete() {
        return fuse_cells(tpl, ai, 0.50, 0.50);
    }
    let mut covered = [false; 15];
    for entry in &bank.entries {
        covered[entry.class.index()] = true;
    }
    let mut out = [[CellDist::uniform(); 9]; 10];
    for rank in 0..RANKS as usize {
        for file in 0..FILES as usize {
            let (ai_cls, _) = ai[rank][file].argmax();
            let (w_tpl, w_ai) = if covered[ai_cls.index()] {
                (0.35, 0.65)
            } else {
                (0.10, 0.90)
            };
            let mut log_scores = [0.0f32; 15];
            for (k, ls) in log_scores.iter_mut().enumerate() {
                *ls = w_tpl * tpl[rank][file].probs[k].max(1e-5).ln()
                    + w_ai * ai[rank][file].probs[k].max(1e-5).ln();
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
    recognize_static_image_with_ai(frame, bank, detector, None, side_to_move)
}

pub fn recognize_static_image_with_ai<'d, 'c>(
    frame: &RgbaFrame,
    bank: Option<&TemplateBank>,
    detector: Option<&mut (dyn DetectorBackend + 'd)>,
    cell_classifier: Option<&mut (dyn CellClassifierBackend + 'c)>,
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

    let (cells, orientation, source_used, min_conf) = match (bank, det_out, cell_classifier) {
        (Some(b), Some(out), _) if b.is_complete() => {
            let (tpl_raw, _) = TemplateClassifier::classify(frame, &geom, b.orientation, b);
            let (orient, tpl, _) = choose_best_orientation(&tpl_raw, b.orientation);
            let det = detections_to_cells(&out, &geom, orient);
            let fused = fuse_cells(&tpl, &det, 0.55, 0.45);
            let (_, mc) = summarize_cell_confidence(&fused);
            (fused, orient, RecognizerUsed::Fused, mc)
        }
        (Some(b), None, Some(cls)) if b.is_complete() => {
            let (tpl_raw, _) = TemplateClassifier::classify(frame, &geom, b.orientation, b);
            let (orient, tpl, _) = choose_best_orientation(&tpl_raw, b.orientation);
            if let Ok(cls_cells) = cls.classify_board(frame, &geom, orient) {
                let fused = fuse_cells(&tpl, &cls_cells, 0.50, 0.50);
                let (_, mc) = summarize_cell_confidence(&fused);
                (fused, orient, RecognizerUsed::Fused, mc)
            } else {
                let (_, mc) = summarize_cell_confidence(&tpl);
                (tpl, orient, RecognizerUsed::Template, mc)
            }
        }
        (Some(b), None, None) if b.is_complete() => {
            let (tpl_raw, _) = TemplateClassifier::classify(frame, &geom, b.orientation, b);
            let (orient, tpl, _) = choose_best_orientation(&tpl_raw, b.orientation);
            let (_, mc) = summarize_cell_confidence(&tpl);
            (tpl, orient, RecognizerUsed::Template, mc)
        }
        (_, Some(out), _) => {
            let orient = infer_orientation_from_detections(&out, &geom);
            let det = detections_to_cells(&out, &geom, orient);
            let (_, mc) = summarize_cell_confidence(&det);
            (det, orient, RecognizerUsed::Detector, mc)
        }
        (_, None, Some(cls)) => {
            let skin = analyze_board_skin(frame, &geom);
            let init_orient = skin
                .inferred_orientation
                .or_else(|| infer_orientation_from_chroma(frame, &geom))
                .unwrap_or(Orientation::RedBottom);
            let cls_raw = cls.classify_board(frame, &geom, init_orient)?;
            let (orient, cls_cells, _) = choose_best_orientation(&cls_raw, init_orient);
            let (_, mc) = summarize_cell_confidence(&cls_cells);
            (cls_cells, orient, RecognizerUsed::Detector, mc)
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
        visibility: BoardVisibility::Clear,
        skin_fingerprint: bank.and_then(|b| b.skin_profile.as_ref().map(|p| p.fingerprint)),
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

/// Vision v2 static recognition supporting `BoardCornerBackend` + `BoardGridBackend`
/// with constrained global decoding.
pub fn recognize_static_image_v2<'l, 'g>(
    frame: &RgbaFrame,
    bank: Option<&TemplateBank>,
    board_locator: Option<&mut (dyn BoardCornerBackend + 'l)>,
    board_grid: Option<&mut (dyn BoardGridBackend + 'g)>,
    side_to_move: Color,
) -> Result<StaticRecognitionResult, VisionError> {
    let mut warnings = Vec::new();
    let geom = if let Some(loc_ai) = board_locator {
        match loc_ai.locate(frame) {
            Ok(pred) => pred
                .geometry
                .or_else(|| BoardLocator::locate(frame).map(|l| l.geometry))
                .ok_or(VisionError::BoardNotFound)?,
            Err(e) => BoardLocator::locate(frame).map(|l| l.geometry).ok_or(e)?,
        }
    } else {
        BoardLocator::locate(frame)
            .map(|l| l.geometry)
            .ok_or(VisionError::BoardNotFound)?
    };

    let (cells, orientation, source_used, mean_conf, min_conf) = match (bank, board_grid) {
        (Some(b), Some(grid)) if b.is_complete() => {
            let (tpl_raw, _) = TemplateClassifier::classify(frame, &geom, b.orientation, b);
            let (orient, tpl, _) = choose_best_orientation(&tpl_raw, b.orientation);
            let gp = grid.recognize_board(frame, &geom, orient)?;
            let fused = fuse_cells_with_bank(&tpl, &gp.cells, b);
            let dec = decode_constrained_board(&fused, Some(gp.orient_probs), orient);
            let (mean_c, mc) = summarize_cell_confidence(&dec.cells);
            (
                dec.cells,
                dec.orientation,
                RecognizerUsed::Fused,
                mean_c,
                mc,
            )
        }
        (_, Some(grid)) => {
            let skin = analyze_board_skin(frame, &geom);
            let init_orient = skin
                .inferred_orientation
                .or_else(|| infer_orientation_from_chroma(frame, &geom))
                .unwrap_or(Orientation::RedBottom);
            let gp = grid.recognize_board(frame, &geom, init_orient)?;
            let dec = decode_constrained_board(&gp.cells, Some(gp.orient_probs), init_orient);
            if dec.repaired {
                warnings.push("已通过象棋规则约束自动修复边界异常格".to_string());
            }
            let (mean_c, mc) = summarize_cell_confidence(&dec.cells);
            (
                dec.cells,
                dec.orientation,
                RecognizerUsed::Detector,
                mean_c,
                mc,
            )
        }
        (Some(b), None) if b.is_complete() => {
            let (tpl_raw, _) = TemplateClassifier::classify(frame, &geom, b.orientation, b);
            let (orient, tpl, _) = choose_best_orientation(&tpl_raw, b.orientation);
            let (mean_c, mc) = summarize_cell_confidence(&tpl);
            (tpl, orient, RecognizerUsed::Template, mean_c, mc)
        }
        _ => {
            if let Ok(auto_bank) = TemplateBank::sample_from_start_position(frame, &geom) {
                let (tpl, stats) =
                    TemplateClassifier::classify(frame, &geom, auto_bank.orientation, &auto_bank);
                warnings.push("未加载本地模板或 AI 模型，已尝试按开局棋盘采样".to_string());
                (
                    tpl,
                    auto_bank.orientation,
                    RecognizerUsed::Template,
                    stats.mean_confidence,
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
        mean_confidence: mean_conf,
        min_confidence: min_conf,
        drifted_cells: 0,
        drifted_squares: 0,
        visibility: BoardVisibility::Clear,
        skin_fingerprint: bank.and_then(|b| b.skin_profile.as_ref().map(|p| p.fingerprint)),
    };
    let pos = obs.argmax_position_unchecked(side_to_move);
    let valid_setup = pos.validate_setup().is_ok();
    if !valid_setup {
        warnings.push("识别盘面未通过象棋规则合法性校验，请核对或重新定位".to_string());
    }
    let mut piece_count = 0usize;
    for r in 0..RANKS {
        for f in 0..FILES {
            if pos.get(Square::new(f, r).unwrap()).is_some() {
                piece_count += 1;
            }
        }
    }
    let occ = obs.occupied_confidence(0.50);
    let eff = if occ.piece_count > 0 {
        mean_conf.min(occ.mean_conf)
    } else {
        mean_conf
    };
    Ok(StaticRecognitionResult {
        fen: pos.to_fen(),
        piece_count,
        empty_count: 90 - piece_count,
        orientation,
        confidence_pct: Some((eff.clamp(0.0, 1.0) * 100.0).round() as u8),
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
                false,
                &mut cells0,
                &mut stats0
            ),
            (0, 0)
        );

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
                false,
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

        let global_shift = make_striped_frame(520, 560, 230, 30);
        let mut cells2 = cells_from_pos(&start, 0.80);
        let mut stats2 = TemplateStats {
            mean_confidence: 0.80,
            min_confidence: 0.80,
        };
        let (drifted_cnt, _) = rec.apply_expected_residual(
            &global_shift,
            &geom,
            Orientation::RedBottom,
            false,
            &mut cells2,
            &mut stats2,
        );
        assert!(
            drifted_cnt > 8,
            "expected > 8 drifted cells, got {drifted_cnt}"
        );
        assert_eq!(stats2.mean_confidence, 0.80);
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
                false,
                &mut cells0,
                &mut stats0
            ),
            (0, 0)
        );

        let dimmed = make_striped_frame(520, 560, 220, 60);
        for _ in 0..20 {
            let mut cells_m = cells_from_pos(&start, 0.70);
            let mut stats_m = TemplateStats {
                mean_confidence: 0.70,
                min_confidence: 0.55,
            };
            let (drifted, _) = rec.apply_expected_residual(
                &dimmed,
                &geom,
                Orientation::RedBottom,
                false,
                &mut cells_m,
                &mut stats_m,
            );
            assert!(
                drifted >= 8,
                "persistent modal overlay must remain detected as drifted >= 8, got {drifted}"
            );
        }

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
                false,
                &mut cells_clear,
                &mut stats_clear,
            ),
            (0, 0)
        );
    }

    #[test]
    fn expected_residual_reanchors_after_capture_banner_clears() {
        let start = Position::start();
        let geom = BoardGeometry::from_affine(40.0, 40.0, 48.0, 48.0);
        let banner_frame = make_striped_frame(520, 560, 230, 30);
        let clean_frame = make_solid_frame(520, 560, 120);

        let mut rec = HybridRecognizer::new(None, None, RecognitionStrategy::TemplateOnly);
        rec.set_expected_board(Some(&start.to_fen()));

        let mut cells0 = cells_from_pos(&start, 0.92);
        let mut stats0 = TemplateStats {
            mean_confidence: 0.92,
            min_confidence: 0.92,
        };
        assert_eq!(
            rec.apply_expected_residual(
                &banner_frame,
                &geom,
                Orientation::RedBottom,
                false,
                &mut cells0,
                &mut stats0,
            ),
            (0, 0)
        );

        let mut cells1 = cells_from_pos(&start, 0.96);
        let mut stats1 = TemplateStats {
            mean_confidence: 0.96,
            min_confidence: 0.90,
        };
        let (d1, _) = rec.apply_expected_residual(
            &clean_frame,
            &geom,
            Orientation::RedBottom,
            false,
            &mut cells1,
            &mut stats1,
        );
        assert!(d1 >= 6);

        let mut cells2 = cells_from_pos(&start, 0.96);
        let mut stats2 = TemplateStats {
            mean_confidence: 0.96,
            min_confidence: 0.90,
        };
        let (d2, _) = rec.apply_expected_residual(
            &clean_frame,
            &geom,
            Orientation::RedBottom,
            false,
            &mut cells2,
            &mut stats2,
        );
        assert_eq!(
            d2, 0,
            "clean calm board must re-anchor residual baseline to 0"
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
                false,
                &mut cells0,
                &mut stats0
            ),
            (0, 0)
        );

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
                false,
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
                false,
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
            false,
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
    fn no_template_fallback_detects_black_bottom_via_skin_analysis() {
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
        assert!(obs.skin_fingerprint.is_some());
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

    #[test]
    fn smart_reidentify_frame_tries_180_flip_when_orientation_override_is_none() {
        let start = Position::start();
        let (frame_bb, geom_bb) = render_synthetic_board(&start, Orientation::BlackBottom);
        let bank_bb =
            TemplateBank::sample_from_fen(&frame_bb, &geom_bb, Orientation::BlackBottom, &start)
                .expect("sample black-bottom bank");
        // Seed recognizer expecting RedBottom; smart_reidentify_frame should test flipped
        // orientation and resolve BlackBottom cleanly with a valid setup.
        let mut rec = HybridRecognizer::new(Some(bank_bb), None, RecognitionStrategy::TemplateOnly);
        rec.set_initial_orientation(Orientation::RedBottom);
        let obs = rec
            .smart_reidentify_frame(&frame_bb, 1000, None, false)
            .expect("smart reidentify should succeed");
        assert_eq!(obs.orientation, Orientation::BlackBottom);
        assert!(obs.argmax_position(Color::Red).is_some());
    }

    #[test]
    fn partial_template_bank_auto_upgrades_to_complete_on_new_game() {
        let endgame = Position::from_fen("4k4/9/9/9/9/9/4P4/9/9/3K1R3 w - - 0 1").unwrap();
        let (end_frame, end_geom) = render_synthetic_board(&endgame, Orientation::RedBottom);
        let partial = TemplateBank::sample_from_fen_partial(
            &end_frame,
            &end_geom,
            Orientation::RedBottom,
            &endgame,
        )
        .expect("sample partial bank");
        assert!(partial.is_usable());
        assert!(!partial.is_complete());

        let start = Position::start();
        let (start_frame, _) = render_synthetic_board(&start, Orientation::RedBottom);
        let mut rec = HybridRecognizer::new(Some(partial), None, RecognitionStrategy::TemplateOnly);
        let obs = rec
            .process_frame(&start_frame, 2000)
            .expect("upgrade on new game start frame");
        assert!(
            rec.templates().is_some_and(|b| b.is_complete()),
            "partial TemplateBank must auto-upgrade to full 15-class bank when a new start game appears"
        );
        assert_eq!(
            obs.argmax_position(Color::Red)
                .expect("valid start setup after upgrade")
                .to_fen()
                .split_whitespace()
                .next(),
            start.to_fen().split_whitespace().next()
        );
    }

    #[test]
    fn diagnose_uses_occupied_confidence_not_empty_dilution() {
        let endgame =
            Position::from_fen("2bak4/4a4/4r4/3R5/2p1P1p2/8P/P1p3P2/3R5/4A4/C3KNp2 b - - 0 1")
                .unwrap();
        let geom = BoardGeometry::from_affine(40.0, 40.0, 48.0, 48.0);
        let mut cells = cells_from_pos(&endgame, 0.99);
        // Set 3 occupied pieces to 0.38 confidence while all 71 empties are 0.999 -> raw mean ~0.97!
        for uci in ["a0", "g0", "e7"] {
            let sq = Square::from_uci(uci).unwrap();
            let cls = CellClass::from_piece(endgame.get(sq));
            cells[sq.rank as usize][sq.file as usize] = one_hot_dist(cls, 0.38);
        }
        let (mean_c, min_c) = summarize_cell_confidence(&cells);
        assert!(mean_c > 0.90, "raw 90-cell mean is diluted by empties");
        let obs = Observation {
            frame_ts_ms: 1000,
            geometry: geom,
            cells,
            orientation: Orientation::BlackBottom,
            quality: FrameQuality::default(),
            source: RecognizerUsed::Template,
            mean_confidence: mean_c,
            min_confidence: min_c,
            drifted_cells: 0,
            drifted_squares: 0,
            visibility: BoardVisibility::Clear,
            skin_fingerprint: None,
        };
        let rec = HybridRecognizer::new(None, None, RecognitionStrategy::TemplateOnly);
        let report = rec.diagnose_observation(&Ok(obs), Some(Color::Black));
        assert_eq!(
            report.stage,
            RecognitionStage::PieceUncertain,
            "3 low-conf pieces must trigger PieceUncertain rather than 96% Ready"
        );
        assert!(report.confidence_pct.unwrap_or(100) <= 95);
        assert!(report.problem_squares.len() >= 3);
    }

    #[test]
    fn smart_reidentify_preserves_startpos_verified_bank_midgame() {
        let start = Position::start();
        let (start_frame, start_geom) = render_synthetic_board(&start, Orientation::BlackBottom);
        let mut rec = HybridRecognizer::new(None, None, RecognitionStrategy::TemplateOnly);
        let _ = rec
            .process_frame(&start_frame, 100)
            .expect("bootstrap startpos bank");
        assert!(rec
            .templates()
            .is_some_and(|b| b.origin == TemplateOrigin::StartposVerified && b.is_complete()));

        let mut mid = Position::from_fen(
            "r1bakab1r/9/1cnc2n2/p3p3p/2p3p2/9/P1P1P1P1P/1CN1B1N1C/R8/2BAKA1R1 b - - 0 1",
        )
        .unwrap();
        mid.side_to_move = Color::Black;
        let (mut mid_frame, _) = render_synthetic_board(&mid, Orientation::BlackBottom);
        // Simulate a transient glare/occluded square on c7 so smart_reidentify checks Hypothesis 2.
        let b_sq = Square::from_uci("c7").unwrap();
        paint_patch_at(
            &mut mid_frame,
            &start_geom,
            b_sq,
            Orientation::BlackBottom,
            248,
            8,
        );
        let _ = rec.smart_reidentify_frame(&mid_frame, 200, Some(Orientation::BlackBottom), false);
        assert!(
            rec.templates()
                .is_some_and(|b| b.origin == TemplateOrigin::StartposVerified && b.is_complete()),
            "must never downgrade StartposVerified 15-class bank to PartialZeroShot in midgame"
        );
    }

    #[test]
    fn compute_visibility_distinguishes_localized_banner_from_full_popup() {
        let start = Position::start();
        let mut rec = HybridRecognizer::new(None, None, RecognitionStrategy::TemplateOnly);
        rec.set_expected_board(Some(&start.to_fen()));

        let make_cells = |low_positions: &[(usize, usize)]| {
            let mut cells = [[CellDist::uniform(); 9]; 10];
            for (r, row) in cells.iter_mut().enumerate() {
                for (f, cell) in row.iter_mut().enumerate() {
                    let sq = Square::new(f as u8, r as u8).unwrap();
                    let cls = CellClass::from_piece(start.get(sq));
                    let mut scores = [0.0f32; 15];
                    if low_positions.contains(&(r, f)) {
                        scores[cls.index()] = 0.4;
                    } else {
                        scores[cls.index()] = 4.5;
                    }
                    *cell = CellDist::from_scores(&scores, 1.0);
                }
            }
            cells
        };

        // Localized 8-cell capture/check banner in board center with is_animating == false
        // must be classified as TransientEffect rather than Occluded.
        let banner_squares: Vec<(usize, usize)> =
            (4..=5).flat_map(|r| (2..=5).map(move |f| (r, f))).collect();
        let banner_cells = make_cells(&banner_squares);
        let banner_mean: f32 = banner_cells
            .iter()
            .flatten()
            .map(|c| c.argmax().1)
            .sum::<f32>()
            / 90.0;
        let vis_banner =
            rec.compute_visibility(&FrameQuality::default(), &banner_cells, 8, banner_mean);
        assert_eq!(
            vis_banner,
            BoardVisibility::TransientEffect,
            "localized 8-cell capture/check banner should not report Occluded"
        );

        // Broad 20-cell popup overlay must remain Occluded.
        let popup_squares: Vec<(usize, usize)> =
            (3..=6).flat_map(|r| (2..=6).map(move |f| (r, f))).collect();
        let popup_cells = make_cells(&popup_squares);
        let popup_mean: f32 = popup_cells
            .iter()
            .flatten()
            .map(|c| c.argmax().1)
            .sum::<f32>()
            / 90.0;
        let vis_popup =
            rec.compute_visibility(&FrameQuality::default(), &popup_cells, 20, popup_mean);
        assert!(
            matches!(
                vis_popup,
                BoardVisibility::Occluded {
                    unreadable_cells: 20
                }
            ),
            "20-cell popup overlay must remain Occluded, got {vis_popup:?}"
        );
    }

    #[test]
    fn compute_visibility_clears_calm_valid_new_game_and_foreign_midgame_despite_drift() {
        let endgame =
            Position::from_fen("3ak4/9/4R4/9/9/9/9/9/9/2R1K4 w - - 0 1").expect("endgame fen");
        let start = Position::start();
        let midgame = Position::from_fen(
            "r1bakab1r/9/1cn4c1/p1p1p1p1p/9/2P6/P3P1P1P/1C2C1N2/9/R1BAKAB1R w - - 0 6",
        )
        .expect("midgame fen");

        let mut rec = HybridRecognizer::new(None, None, RecognitionStrategy::TemplateOnly);
        rec.set_expected_board(Some(&endgame.to_fen()));

        // External rematch to startpos after endgame: many cells drifted vs old expected_patches,
        // but the board is calm, high-confidence, and a valid setup -> must be Clear.
        let start_cells = cells_from_pos(&start, 0.90);
        let vis_start = rec.compute_visibility(&FrameQuality::default(), &start_cells, 28, 0.90);
        assert_eq!(
            vis_start,
            BoardVisibility::Clear,
            "calm rematch startpos must report Clear so tracker can switch games"
        );

        // Switching to another midgame board -> must also report Clear.
        let mid_cells = cells_from_pos(&midgame, 0.86);
        let vis_mid = rec.compute_visibility(&FrameQuality::default(), &mid_cells, 22, 0.86);
        assert_eq!(
            vis_mid,
            BoardVisibility::Clear,
            "calm switched midgame must report Clear so tracker can detect foreign board"
        );

        // Dimmed modal overlay on the SAME endgame board (match_cnt == 90, mean_conf == 0.76)
        // must still NOT report Clear.
        let dimmed_same = cells_from_pos(&endgame, 0.76);
        let vis_dimmed = rec.compute_visibility(&FrameQuality::default(), &dimmed_same, 12, 0.76);
        assert_eq!(
            vis_dimmed,
            BoardVisibility::TransientEffect,
            "dimmed overlay on same board must remain TransientEffect"
        );
    }

    #[test]
    fn clear_mismatched_templates_resets_stale_bank_and_incremental_state() {
        let mut rec = HybridRecognizer::new(None, None, RecognitionStrategy::TemplateOnly);
        let bank = TemplateBank {
            orientation: Orientation::RedBottom,
            origin: crate::TemplateOrigin::StartposVerified,
            ..TemplateBank::default()
        };
        rec.set_templates(bank);
        rec.calm_mismatch_streak = 3;
        rec.last_valid_geom = Some(BoardGeometry::from_affine(40.0, 40.0, 48.0, 48.0));
        assert!(rec.templates().is_some());

        rec.clear_mismatched_templates();

        assert!(rec.templates().is_none());
        assert!(!rec.templates_from_cache);
        assert!(!rec.templates_dirty);
        assert!(rec.expected_patches.is_none());
        assert!(rec.expected_geom.is_none());
        assert!(rec.last_valid_geom.is_none());
        assert!(rec.prev_classified.is_none());
        assert_eq!(rec.calm_mismatch_streak, 0);
    }

    #[test]
    fn frame_dimension_change_clears_stale_geometry_and_incremental_patches() {
        let mut rec = HybridRecognizer::new(None, None, RecognitionStrategy::TemplateOnly);
        let geom = BoardGeometry::from_affine(40.0, 40.0, 48.0, 48.0);
        rec.last_valid_geom = Some(geom.clone());
        rec.last_valid_geom_dims = Some((800, 900));
        rec.expected_geom = Some(geom);
        rec.calm_mismatch_streak = 2;

        // Feeding a frame with different dimensions (e.g. window resize / DPI switch)
        // must clear stale geometry and incremental patch state before re-detecting.
        let resized = RgbaFrame::new(640, 720, vec![0u8; 640 * 720 * 4]).expect("frame");
        let _ = rec.process_frame(&resized, 100);

        assert_eq!(rec.last_valid_geom_dims, Some((640, 720)));
        assert!(rec.expected_patches.is_none());
        assert!(rec.expected_geom.is_none());
        assert!(rec.prev_classified.is_none());
        assert_eq!(rec.calm_mismatch_streak, 0);
    }

    #[test]
    fn cell_classifier_zero_shot_recognizes_midgame_and_bootstraps_templates() {
        let midgame = Position::from_fen(
            "r1bakab1r/9/1cn4c1/p1p1p1p1p/9/2P6/P3P1P1P/1C2C1N2/9/R1BAKAB1R w - - 0 6",
        )
        .expect("midgame fen");
        let (frame, _) = render_synthetic_board(&midgame, Orientation::RedBottom);

        let mock_cells = crate::cell_classifier::cells_from_position(&midgame, 0.94);
        let mut rec = HybridRecognizer::new(None, None, RecognitionStrategy::Hybrid);
        rec.set_cell_classifier(Some(Box::new(crate::cell_classifier::MockCellClassifier {
            cells: mock_cells,
        })));
        assert!(rec.has_cell_classifier());
        assert!(rec.has_ai_model());

        let obs = rec.process_frame(&frame, 100).expect("obs");
        assert_eq!(obs.source, RecognizerUsed::Detector);
        assert!(obs.min_confidence >= 0.90);
        let recognized = obs.argmax_position(Color::Red).expect("valid pos");
        assert_eq!(
            recognized.to_fen().split_whitespace().next(),
            midgame.to_fen().split_whitespace().next()
        );
        // High-confidence cell classifier output must bootstrap partial templates automatically.
        assert!(rec.templates().is_some());
    }

    #[test]
    fn cell_classifier_is_skipped_when_strategy_is_template_only() {
        let midgame = Position::from_fen(
            "r1bakab1r/9/1cn4c1/p1p1p1p1p/9/2P6/P3P1P1P/1C2C1N2/9/R1BAKAB1R w - - 0 6",
        )
        .expect("midgame fen");
        let (frame, _) = render_synthetic_board(&midgame, Orientation::RedBottom);

        let mock_cells = crate::cell_classifier::cells_from_position(&midgame, 0.96);
        let mut rec = HybridRecognizer::new(None, None, RecognitionStrategy::TemplateOnly);
        rec.set_cell_classifier(Some(Box::new(crate::cell_classifier::MockCellClassifier {
            cells: mock_cells,
        })));

        let obs = rec.process_frame(&frame, 100).expect("obs");
        assert_ne!(
            obs.source,
            RecognizerUsed::Detector,
            "TemplateOnly strategy must never invoke cell_classifier"
        );
    }

    #[test]
    fn recognize_static_image_with_ai_uses_cell_classifier_without_templates() {
        let midgame = Position::from_fen(
            "r1bakab1r/9/1cn4c1/p1p1p1p1p/9/2P6/P3P1P1P/1C2C1N2/9/R1BAKAB1R w - - 0 6",
        )
        .expect("midgame fen");
        let (frame, _) = render_synthetic_board(&midgame, Orientation::RedBottom);
        let mut mock_cls = crate::cell_classifier::MockCellClassifier {
            cells: crate::cell_classifier::cells_from_position(&midgame, 0.93),
        };

        let res =
            recognize_static_image_with_ai(&frame, None, None, Some(&mut mock_cls), Color::Red)
                .expect("static recognition with cell classifier");
        assert_eq!(res.source_used, RecognizerUsed::Detector);
        assert!(res.valid_setup);
        assert_eq!(
            res.fen.split_whitespace().next(),
            midgame.to_fen().split_whitespace().next()
        );
    }

    #[test]
    fn detector_only_without_ai_model_falls_back_to_template_recognition() {
        let start = Position::start();
        let (frame, _) = render_synthetic_board(&start, Orientation::RedBottom);

        let mut rec = HybridRecognizer::new(None, None, RecognitionStrategy::DetectorOnly);
        let obs = rec
            .process_frame(&frame, 100)
            .expect("DetectorOnly without AI model should fall back to template bootstrap");
        assert_eq!(obs.source, RecognizerUsed::Template);
        let pos = obs.argmax_position(Color::Red).expect("valid startpos");
        assert_eq!(
            pos.to_fen().split_whitespace().next(),
            start.to_fen().split_whitespace().next()
        );
    }

    #[test]
    fn fuse_cells_with_bank_trusts_ai_for_uncovered_classes() {
        let kings_only =
            Position::from_fen("4k4/9/9/9/9/9/9/9/9/4K4 w - - 0 1").expect("kings only fen");
        let (frame, geom) = render_synthetic_board(&kings_only, Orientation::RedBottom);
        let bank = TemplateBank::sample_from_fen_partial(
            &frame,
            &geom,
            Orientation::RedBottom,
            &kings_only,
        )
        .expect("partial bank");
        assert!(!bank.is_complete());

        let mut tpl = [[CellDist::uniform(); 9]; 10];
        let mut ai = [[CellDist::uniform(); 9]; 10];

        // Template strongly predicts Empty (because RedRook is missing from bank),
        // while AI strongly predicts RedRook.
        let mut tpl_probs = [1e-4f32; 15];
        tpl_probs[CellClass::Empty.index()] = 0.99;
        tpl[0][0] = CellDist { probs: tpl_probs };

        let mut ai_probs = [1e-4f32; 15];
        ai_probs[CellClass::RedRook.index()] = 0.96;
        ai[0][0] = CellDist { probs: ai_probs };

        let fused = fuse_cells_with_bank(&tpl, &ai, &bank);
        let (cls, conf) = fused[0][0].argmax();
        assert_eq!(
            cls,
            CellClass::RedRook,
            "uncovered class in partial bank should trust AI prediction"
        );
        assert!(
            conf > 0.70,
            "expected confident fused AI prediction, got {conf}"
        );
    }

    #[test]
    fn diagnose_observation_reports_has_detector_when_cell_classifier_is_loaded() {
        let midgame = Position::from_fen(
            "r1bakab1r/9/1cn4c1/p1p1p1p1p/9/2P6/P3P1P1P/1C2C1N2/9/R1BAKAB1R w - - 0 6",
        )
        .expect("midgame fen");
        let (frame, _) = render_synthetic_board(&midgame, Orientation::RedBottom);
        let mock_cells = crate::cell_classifier::cells_from_position(&midgame, 0.94);

        let mut rec = HybridRecognizer::new(None, None, RecognitionStrategy::Hybrid);
        rec.set_cell_classifier(Some(Box::new(crate::cell_classifier::MockCellClassifier {
            cells: mock_cells,
        })));
        let obs_res = rec.process_frame(&frame, 100);
        let report = rec.diagnose_observation(&obs_res, Some(Color::Red));
        assert!(
            report.has_detector,
            "diagnose_observation must report has_detector=true when cell_classifier is loaded"
        );
    }

    #[test]
    fn incomplete_bank_in_hybrid_mode_invokes_cell_classifier_for_fusion() {
        let kings_only =
            Position::from_fen("4k4/9/9/9/9/9/9/9/9/4K4 w - - 0 1").expect("kings only fen");
        let (kings_frame, kings_geom) = render_synthetic_board(&kings_only, Orientation::RedBottom);
        let partial_bank = TemplateBank::sample_from_fen_partial(
            &kings_frame,
            &kings_geom,
            Orientation::RedBottom,
            &kings_only,
        )
        .expect("partial bank");
        assert!(!partial_bank.is_complete());

        let midgame = Position::from_fen(
            "r1bakab1r/9/1cn4c1/p1p1p1p1p/9/2P6/P3P1P1P/1C2C1N2/9/R1BAKAB1R w - - 0 6",
        )
        .expect("midgame fen");
        let (mid_frame, _) = render_synthetic_board(&midgame, Orientation::RedBottom);

        let mut rec = HybridRecognizer::new(Some(partial_bank), None, RecognitionStrategy::Hybrid);
        rec.set_cell_classifier(Some(Box::new(crate::cell_classifier::MockCellClassifier {
            cells: crate::cell_classifier::cells_from_position(&midgame, 0.96),
        })));

        let obs = rec.process_frame(&mid_frame, 100).expect("hybrid obs");
        assert_eq!(
            obs.source,
            RecognizerUsed::Fused,
            "incomplete template bank in Hybrid mode must invoke cell_classifier fusion"
        );
        let recognized = obs.argmax_position(Color::Red).expect("valid midgame");
        assert_eq!(
            recognized.to_fen().split_whitespace().next(),
            midgame.to_fen().split_whitespace().next()
        );
    }

    #[test]
    fn vision_v2_board_locator_and_grid_recognize_and_propagate_occlusion() {
        let midgame = Position::from_fen(
            "r1bakab1r/9/1cn4c1/p1p1p1p1p/9/2P6/P3P1P1P/1C2C1N2/9/R1BAKAB1R w - - 0 6",
        )
        .expect("midgame fen");
        let (frame, geom) = render_synthetic_board(&midgame, Orientation::RedBottom);
        let c4 = geom.grid_corners();
        let c8 = [
            c4[0],
            c4[1],
            geom.board_point_to_image(8.0, 4.0).unwrap(),
            geom.board_point_to_image(0.0, 4.0).unwrap(),
            geom.board_point_to_image(0.0, 5.0).unwrap(),
            geom.board_point_to_image(8.0, 5.0).unwrap(),
            c4[2],
            c4[3],
        ];
        let mut occ = [[0.0f32; 9]; 10];
        occ[4][3] = 0.85;
        occ[4][4] = 0.82;
        occ[4][5] = 0.88;
        let mut cells = crate::cell_classifier::cells_from_position(&midgame, 0.95);
        for &(r, f) in &[(4usize, 3usize), (4, 4), (4, 5)] {
            cells[r][f] = one_hot_dist(CellClass::Empty, 0.45);
        }

        let mut rec = HybridRecognizer::new(None, None, RecognitionStrategy::DetectorOnly);
        rec.set_board_locator(Some(Box::new(
            crate::board_loc_ai::MockBoardCornerLocator {
                prediction: crate::board_loc_ai::BoardCornerPrediction {
                    corners_8: c8,
                    corner_vis: [0.99; 8],
                    board_score: 0.99,
                    geometry: BoardGeometry::from_eight_keypoints(c8),
                },
            },
        )));
        rec.set_board_grid(Some(Box::new(
            crate::board_grid_ai::MockBoardGridRecognizer {
                prediction: crate::board_grid_ai::BoardGridPrediction {
                    cells,
                    occluded: occ,
                    orient_probs: [0.98, 0.02],
                    embeddings: Vec::new(),
                },
            },
        )));

        let obs = rec.process_frame(&frame, 100).expect("v2 obs");
        assert_eq!(obs.source, RecognizerUsed::Detector);
        assert!(rec.has_ai_model());
        assert!(
            rec.diagnose_observation(&Ok(obs.clone()), Some(Color::Red))
                .has_detector
        );
        assert!(matches!(
            obs.visibility,
            BoardVisibility::Occluded {
                unreadable_cells: 3
            }
        ));
        assert_eq!(
            obs.argmax_position(Color::Red)
                .unwrap()
                .to_fen()
                .split_whitespace()
                .next(),
            midgame.to_fen().split_whitespace().next()
        );
    }

    #[test]
    fn recognize_static_image_v2_uses_mocks_and_returns_valid_fen() {
        let midgame = Position::from_fen(
            "r1bakab1r/9/1cn4c1/p1p1p1p1p/9/2P6/P3P1P1P/1C2C1N2/9/R1BAKAB1R w - - 0 6",
        )
        .expect("midgame fen");
        let (frame, geom) = render_synthetic_board(&midgame, Orientation::RedBottom);
        let c4 = geom.grid_corners();
        let c8 = [
            c4[0],
            c4[1],
            geom.board_point_to_image(8.0, 4.0).unwrap(),
            geom.board_point_to_image(0.0, 4.0).unwrap(),
            geom.board_point_to_image(0.0, 5.0).unwrap(),
            geom.board_point_to_image(8.0, 5.0).unwrap(),
            c4[2],
            c4[3],
        ];
        let mut mock_loc = crate::board_loc_ai::MockBoardCornerLocator {
            prediction: crate::board_loc_ai::BoardCornerPrediction {
                corners_8: c8,
                corner_vis: [0.99; 8],
                board_score: 0.99,
                geometry: BoardGeometry::from_eight_keypoints(c8),
            },
        };
        let mut mock_grid = crate::board_grid_ai::MockBoardGridRecognizer {
            prediction: crate::board_grid_ai::BoardGridPrediction {
                cells: crate::cell_classifier::cells_from_position(&midgame, 0.95),
                occluded: [[0.0f32; 9]; 10],
                orient_probs: [0.98, 0.02],
                embeddings: Vec::new(),
            },
        };
        let res = recognize_static_image_v2(
            &frame,
            None,
            Some(&mut mock_loc),
            Some(&mut mock_grid),
            Color::Red,
        )
        .expect("static v2 recognition");
        assert!(res.valid_setup);
        assert_eq!(res.source_used, RecognizerUsed::Detector);
        assert_eq!(
            res.fen.split_whitespace().next(),
            midgame.to_fen().split_whitespace().next()
        );
    }

    #[test]
    fn board_grid_high_conf_false_occlusion_does_not_block_template_bootstrap() {
        let midgame = Position::from_fen(
            "r1bakab1r/9/1cn4c1/p1p1p1p1p/9/2P6/P3P1P1P/1C2C1N2/9/R1BAKAB1R w - - 0 6",
        )
        .expect("midgame fen");
        let (frame, _) = render_synthetic_board(&midgame, Orientation::RedBottom);
        let mut occ = [[0.0f32; 9]; 10];
        for &(r, f) in &[(0usize, 0usize), (0, 8), (4, 4), (9, 0), (9, 8)] {
            occ[r][f] = 0.90;
        }
        let mut rec = HybridRecognizer::new(None, None, RecognitionStrategy::Hybrid);
        rec.set_board_grid(Some(Box::new(
            crate::board_grid_ai::MockBoardGridRecognizer {
                prediction: crate::board_grid_ai::BoardGridPrediction {
                    cells: crate::cell_classifier::cells_from_position(&midgame, 0.98),
                    occluded: occ,
                    orient_probs: [0.99, 0.01],
                    embeddings: Vec::new(),
                },
            },
        )));
        let obs = rec.process_frame(&frame, 100).expect("v2 obs");
        assert_eq!(obs.visibility, BoardVisibility::Clear);
        assert!(
            rec.templates().is_some(),
            "high-confidence valid board with false-positive occlusion must bootstrap templates on frame 1"
        );
    }

    #[test]
    fn hybrid_clean_single_move_skips_ai_while_ambiguous_move_invokes_ai() {
        let start = Position::start();
        let (frame_start, geom) = render_synthetic_board(&start, Orientation::RedBottom);
        let bank =
            TemplateBank::sample_from_start_position(&frame_start, &geom).expect("start bank");
        let mut moved = start.clone();
        moved
            .apply(xq_rules::Move::from_uci("h2e2").expect("move"))
            .expect("apply h2e2");
        let (frame_moved, _) = render_synthetic_board(&moved, Orientation::RedBottom);

        let mut rec = HybridRecognizer::new(Some(bank), None, RecognitionStrategy::Hybrid);
        rec.set_expected_board(Some(&start.to_fen()));
        rec.set_board_grid(Some(Box::new(
            crate::board_grid_ai::MockBoardGridRecognizer {
                prediction: crate::board_grid_ai::BoardGridPrediction {
                    cells: crate::cell_classifier::cells_from_position(&moved, 0.97),
                    occluded: [[0.0f32; 9]; 10],
                    orient_probs: [0.99, 0.01],
                    embeddings: Vec::new(),
                },
            },
        )));

        // Frame 1: calm start snapshot establishes expected_patches.
        let obs0 = rec.process_frame(&frame_start, 100).expect("start obs");
        assert_eq!(obs0.source, RecognizerUsed::Template);

        // Frame 2: clean 1-ply move (drifted_cells == 2) with high template confidence skips AI!
        let obs1 = rec.process_frame(&frame_moved, 200).expect("moved obs");
        assert_eq!(obs1.source, RecognizerUsed::Template);
        assert_eq!(
            obs1.argmax_position(Color::Black)
                .unwrap()
                .to_fen()
                .split_whitespace()
                .next(),
            moved.to_fen().split_whitespace().next()
        );

        // Frame 3: force ambiguous low_conf_tau so Hybrid MUST invoke AI fusion!
        rec.low_conf_tau = 0.999;
        let obs2 = rec.process_frame(&frame_moved, 900).expect("fused obs");
        assert_eq!(obs2.source, RecognizerUsed::Fused);
    }

    #[test]
    fn board_grid_bootstraps_templates_with_single_low_conf_cell() {
        let midgame = Position::from_fen(
            "r1bakab1r/9/1cn4c1/p1p1p1p1p/9/2P6/P3P1P1P/1C2C1N2/9/R1BAKAB1R w - - 0 6",
        )
        .expect("midgame");
        let (frame, _geom) = render_synthetic_board(&midgame, Orientation::RedBottom);

        let mut cells = crate::cell_classifier::cells_from_position(&midgame, 0.99);
        // Mirror jj_default_dd: 89 cells at ~0.99, 1 empty cell at 0.58 -> mean_c ~ 0.985, min_c = 0.58
        let mut low = [0.42 / 14.0; 15];
        low[CellClass::Empty.index()] = 0.58;
        cells[4][4] = CellDist { probs: low };

        let mut rec = HybridRecognizer::new(None, None, RecognitionStrategy::Hybrid);
        rec.set_board_grid(Some(Box::new(
            crate::board_grid_ai::MockBoardGridRecognizer {
                prediction: crate::board_grid_ai::BoardGridPrediction {
                    cells,
                    occluded: [[0.0f32; 9]; 10],
                    orient_probs: [0.99, 0.01],
                    embeddings: Vec::new(),
                },
            },
        )));
        let obs = rec.process_frame(&frame, 100).expect("v2 obs");
        assert!(obs.mean_confidence >= 0.88 && obs.min_confidence < 0.72);
        assert!(
            rec.templates().is_some(),
            "mean_c >= 0.88 && min_c >= 0.45 valid board must bootstrap templates"
        );
    }

    #[test]
    fn recognize_static_image_v2_prefers_board_locator_over_classical() {
        let start = Position::start();
        let (frame, affine) = render_synthetic_board(&start, Orientation::RedBottom);
        let x0 = affine.h_img_from_board.0[0][2];
        let y0 = affine.h_img_from_board.0[1][2];
        let dx = affine.cell_pitch_x;
        let dy = affine.cell_pitch_y;
        let pts = [
            (x0, y0),
            (x0 + 8.0 * dx, y0),
            (x0 + 8.0 * dx, y0 + 4.0 * dy),
            (x0, y0 + 4.0 * dy),
            (x0 + 2.0, y0 + 5.0 * dy),
            (x0 + 8.0 * dx + 2.0, y0 + 5.0 * dy),
            (x0 + 8.0 * dx + 2.0, y0 + 9.0 * dy),
            (x0 + 2.0, y0 + 9.0 * dy),
        ];
        let dual_geom = BoardGeometry::from_eight_keypoints(pts).expect("dual geom");

        let mut cells = crate::cell_classifier::cells_from_position(&start, 0.99);
        let mut low = [0.42 / 14.0; 15];
        low[CellClass::Empty.index()] = 0.58;
        cells[4][4] = CellDist { probs: low };

        let mut loc_ai = crate::board_loc_ai::MockBoardCornerLocator {
            prediction: crate::board_loc_ai::BoardCornerPrediction {
                corners_8: pts,
                corner_vis: [0.99; 8],
                board_score: 0.99,
                geometry: Some(dual_geom),
            },
        };
        let mut grid_ai = crate::board_grid_ai::MockBoardGridRecognizer {
            prediction: crate::board_grid_ai::BoardGridPrediction {
                cells,
                occluded: [[0.0f32; 9]; 10],
                orient_probs: [0.99, 0.01],
                embeddings: Vec::new(),
            },
        };

        let res = recognize_static_image_v2(
            &frame,
            None,
            Some(&mut loc_ai),
            Some(&mut grid_ai),
            Color::Red,
        )
        .expect("static v2 ok");
        assert!(
            res.geometry.dual_halves.is_some(),
            "static v2 must prefer board_locator dual_halves geometry over classical BoardLocator"
        );
        assert!(
            res.confidence_pct.unwrap_or(0) >= 90,
            "confidence_pct should reflect mean/occupied mean confidence, not min_conf (got {:?})",
            res.confidence_pct
        );
    }

    #[test]
    fn same_grid_geom_detects_dual_halves_change() {
        let base = BoardGeometry::from_affine(40.0, 40.0, 50.0, 50.0);
        let mut with_dual_a = base.clone();
        with_dual_a.dual_halves = Some(Box::new([
            Mat3([[50.0, 0.0, 40.0], [0.0, 50.0, 40.0], [0.0, 0.0, 1.0]]),
            Mat3([[50.0, 0.0, 40.0], [0.0, 50.0, 40.0], [0.0, 0.0, 1.0]]),
        ]));
        let mut with_dual_b = base.clone();
        with_dual_b.dual_halves = Some(Box::new([
            Mat3([[50.0, 0.0, 40.0], [0.0, 50.0, 40.0], [0.0, 0.0, 1.0]]),
            Mat3([[50.0, 0.0, 45.0], [0.0, 50.0, 40.0], [0.0, 0.0, 1.0]]),
        ]));
        assert!(!same_grid_geom(&base, &with_dual_a));
        assert!(!same_grid_geom(&with_dual_a, &with_dual_b));
        assert!(same_grid_geom(&with_dual_a, &with_dual_a));
    }

    #[test]
    fn camera_stability_gate_requires_three_calm_frames_after_disturbance() {
        let mut rec = HybridRecognizer::new(None, None, RecognitionStrategy::Hybrid);
        rec.set_camera_mode(true);

        let calm = || FrameQuality {
            blur_score: 40.0,
            mean_luma: 120.0,
            is_exposed_bad: false,
            motion_energy: 2.0,
            is_animating: false,
        };

        // Initial calm frame passes immediately
        let mut q = calm();
        assert!(!rec.camera_stability_gate_blocks(&mut q));

        // Hand sweep triggers disturbance
        let mut hand = FrameQuality {
            blur_score: 40.0,
            mean_luma: 120.0,
            is_exposed_bad: false,
            motion_energy: 25.0,
            is_animating: false,
        };
        assert!(rec.camera_stability_gate_blocks(&mut hand));
        assert!(hand.is_animating);

        // Next 2 calm frames are still held for settling
        let mut q1 = calm();
        assert!(rec.camera_stability_gate_blocks(&mut q1));
        let mut q2 = calm();
        assert!(rec.camera_stability_gate_blocks(&mut q2));

        // 3rd consecutive calm frame releases the gate
        let mut q3 = calm();
        assert!(!rec.camera_stability_gate_blocks(&mut q3));
        assert!(!q3.is_animating);
    }

    #[test]
    fn diagnose_observation_surfaces_occlusion_exposure_animation_and_invalid_coords() {
        let midgame = Position::from_fen(
            "r1bakab1r/9/1cn4c1/p1p1p1p1p/9/2P6/P3P1P1P/1C2C1N2/9/R1BAKAB1R w - - 0 6",
        )
        .expect("midgame fen");
        let (frame, _) = render_synthetic_board(&midgame, Orientation::RedBottom);
        let mock_cells = crate::cell_classifier::cells_from_position(&midgame, 0.94);

        let mut rec = HybridRecognizer::new(None, None, RecognitionStrategy::Hybrid);
        rec.set_cell_classifier(Some(Box::new(crate::cell_classifier::MockCellClassifier {
            cells: mock_cells,
        })));
        let base_obs = rec.process_frame(&frame, 100).expect("base obs");

        // 1) Occluded board with degraded confidence
        let mut occluded = base_obs.clone();
        occluded.mean_confidence = 0.30;
        occluded.visibility = BoardVisibility::Occluded {
            unreadable_cells: 6,
        };
        let occ_report = rec.diagnose_observation(&Ok(occluded), Some(Color::Red));
        assert_eq!(occ_report.stage, RecognitionStage::PieceUncertain);
        assert!(
            occ_report.stage_message.contains("遮挡"),
            "expected occlusion hint, got: {}",
            occ_report.stage_message
        );

        // 2) Underexposed & overexposed frames
        let mut dark = base_obs.clone();
        dark.mean_confidence = 0.30;
        dark.quality.is_exposed_bad = true;
        dark.quality.mean_luma = 10.0;
        let dark_report = rec.diagnose_observation(&Ok(dark), Some(Color::Red));
        assert_eq!(dark_report.stage, RecognitionStage::PieceUncertain);
        assert!(
            dark_report.stage_message.contains("过暗"),
            "expected underexposure hint, got: {}",
            dark_report.stage_message
        );

        let mut bright = base_obs.clone();
        bright.mean_confidence = 0.30;
        bright.quality.is_exposed_bad = true;
        bright.quality.mean_luma = 245.0;
        let bright_report = rec.diagnose_observation(&Ok(bright), Some(Color::Red));
        assert_eq!(bright_report.stage, RecognitionStage::PieceUncertain);
        assert!(
            bright_report.stage_message.contains("过曝"),
            "expected overexposure hint, got: {}",
            bright_report.stage_message
        );

        // 3) Transient animation / effect
        let mut anim = base_obs.clone();
        anim.mean_confidence = 0.30;
        anim.visibility = BoardVisibility::TransientEffect;
        let anim_report = rec.diagnose_observation(&Ok(anim), Some(Color::Red));
        assert_eq!(anim_report.stage, RecognitionStage::PieceUncertain);
        assert!(
            anim_report.stage_message.contains("动画"),
            "expected animation hint, got: {}",
            anim_report.stage_message
        );

        // 4) Pure-coordinate rule violations (Advisor outside palace, Elephant off legal points,
        //    un-crossed Pawn on odd file) must be flagged in problem_squares.
        let mut illegal = base_obs;
        let make_dist = |cls: CellClass| {
            let mut probs = [1e-4f32; 15];
            probs[cls.index()] = 0.96;
            CellDist { probs }
        };
        // a0 (file=0, rank=0): RedAdvisor outside palace
        illegal.cells[0][0] = make_dist(CellClass::RedAdvisor);
        // b1 (file=1, rank=1): RedElephant on illegal square
        illegal.cells[1][1] = make_dist(CellClass::RedElephant);
        // b3 (file=1, rank=3): RedPawn on odd file before crossing river
        illegal.cells[3][1] = make_dist(CellClass::RedPawn);

        let illegal_report = rec.diagnose_observation(&Ok(illegal), Some(Color::Red));
        let flagged: Vec<&str> = illegal_report
            .problem_squares
            .iter()
            .map(|d| d.square.as_str())
            .collect();
        for sq in ["a0", "b1", "b3"] {
            assert!(
                flagged.contains(&sq),
                "expected illegal square {sq} in problem_squares, got {flagged:?}"
            );
        }
    }

    #[test]
    fn diagnose_observation_keeps_red_to_move_on_startpos_even_when_black_bottom() {
        let make_obs_for = |pos: &Position, orientation: Orientation| {
            let mut cells = [[CellDist::uniform(); 9]; 10];
            for r in 0..RANKS {
                for f in 0..FILES {
                    let sq = Square::new(f, r).unwrap();
                    let cls = CellClass::from_piece(pos.get(sq));
                    let mut probs = [1e-4f32; 15];
                    probs[cls.index()] = 0.99;
                    cells[r as usize][f as usize] = CellDist { probs };
                }
            }
            Observation {
                frame_ts_ms: 1000,
                geometry: BoardGeometry::from_affine(100.0, 80.0, 50.0, 50.0),
                cells,
                orientation,
                quality: FrameQuality {
                    blur_score: 120.0,
                    mean_luma: 130.0,
                    is_exposed_bad: false,
                    motion_energy: 0.0,
                    is_animating: false,
                },
                source: RecognizerUsed::Detector,
                mean_confidence: 0.99,
                min_confidence: 0.99,
                drifted_cells: 0,
                drifted_squares: 0,
                visibility: BoardVisibility::Clear,
                skin_fingerprint: None,
            }
        };

        let rec = HybridRecognizer::new(None, None, RecognitionStrategy::Hybrid);
        let start = Position::start();
        let obs_start = make_obs_for(&start, Orientation::BlackBottom);
        let report_start = rec.diagnose_observation(&Ok(obs_start), Some(Color::Black));
        assert_eq!(report_start.stage, RecognitionStage::Ready);
        let valid_start = report_start.valid_fen.expect("startpos valid_fen");
        assert!(
            valid_start.contains(" w "),
            "startpos must remain Red to move even with BlackBottom + preferred_stm=Black, got: {valid_start}"
        );

        // After 1 legal Red opening move (c0e2), side-to-move must infer Black ('b').
        let mut after_red = start.clone();
        after_red
            .apply(xq_rules::Move::from_uci("c0e2").unwrap())
            .unwrap();
        let obs_ply1 = make_obs_for(&after_red, Orientation::RedBottom);
        let report_ply1 = rec.diagnose_observation(&Ok(obs_ply1), Some(Color::Red));
        assert_eq!(report_ply1.stage, RecognitionStage::Ready);
        let valid_ply1 = report_ply1.valid_fen.expect("ply1 valid_fen");
        assert!(
            valid_ply1.contains(" b "),
            "1-ply Red opening must infer Black to move, got: {valid_ply1}"
        );
    }
}
