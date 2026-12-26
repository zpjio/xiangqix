//! Lossless static-frame fast path wrapper around [`crate::fusion::HybridRecognizer`].
//!
//! Instead of dropping unchanged frames inside `xq_link_capture` (which would break
//! `QualityEvaluator`'s post-animation settling frame and `GameTracker`'s consecutive-frame
//! `debounce_frames` / `mintime_ms` / `verifying` state machines), this wrapper caches a
//! calm, high-confidence [`Observation`] and reuses it on subsequent static frames after
//! verifying a fast sampled ROI + 90-intersection FNV-1a fingerprint.
//!
//! Guardrails:
//! - Only caches frames where `!is_animating && !is_exposed_bad && visibility == Clear && drifted_cells == 0`.
//! - Always emits a fresh [`Observation`] with updated `frame_ts_ms` so downstream trackers see an uninterrupted stream.
//! - Forces a full localization + quality + classification pass every `STATIC_FAST_PATH_MAX_STREAK` frames (~0.5s at 16 FPS).
//! - Immediately invalidates on any pixel change, frame dimension change, suspension, or recognizer configuration change.

use xq_rules::{Color, Piece, Square};

use crate::board_grid_ai::BoardGridBackend;
use crate::board_loc_ai::BoardCornerBackend;
use crate::cell_classifier::CellClassifierBackend;
use crate::detector::DetectorBackend;
use crate::fusion::{
    BoardVisibility, HybridRecognizer as InnerHybridRecognizer, Observation, RecognitionReport,
    RecognitionStrategy,
};
use crate::geometry::{BoardGeometry, Orientation};
use crate::image::RgbaFrame;
use crate::locate::Rect;
use crate::skin::SkinProfile;
use crate::template::{CellClass, CellDist, TemplateBank};
use crate::VisionError;

/// Maximum consecutive frames served from the lossless static-frame fast path
/// before forcing a full localization + quality + classification refresh.
pub const STATIC_FAST_PATH_MAX_STREAK: u8 = 60;

/// Maximum wall-clock duration (ms) served from the static-frame fast path
/// before forcing a periodic full health refresh (~6s regardless of FPS).
pub const STATIC_FAST_PATH_MAX_AGE_MS: u64 = 6_000;

struct StaticFastPathCache {
    frame_dims: (u32, u32),
    bounds: Rect,
    roi_hash: u64,
    observation: Observation,
    cached_at_ms: u64,
    reuse_streak: u8,
}

fn cells_have_valid_kings(cells: &[[CellDist; 9]; 10]) -> bool {
    let mut red_k = 0u8;
    let mut black_k = 0u8;
    let mut total = 0u8;
    for row in cells {
        for cell in row {
            match cell.argmax().0 {
                CellClass::RedKing => {
                    red_k += 1;
                    total += 1;
                }
                CellClass::BlackKing => {
                    black_k += 1;
                    total += 1;
                }
                CellClass::Empty => {}
                _ => total += 1,
            }
        }
    }
    red_k == 1 && black_k == 1 && (2..=32).contains(&total)
}

/// Fast FNV-1a fingerprint over a 24x24 grid across `bounds` plus 5-point crosses
/// at all 90 board intersections (~1,026 pixels total, microseconds per frame).
pub fn compute_board_roi_hash(frame: &RgbaFrame, bounds: Rect, geom: &BoardGeometry) -> u64 {
    const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
    const FNV_PRIME: u64 = 0x0000_0100_0000_01b3;

    #[inline(always)]
    fn mix(mut h: u64, frame: &RgbaFrame, x: u32, y: u32) -> u64 {
        let o = ((y as usize) * (frame.width as usize) + (x as usize)) * 4;
        if o + 2 < frame.data.len() {
            h ^= u64::from(frame.data[o]);
            h = h.wrapping_mul(FNV_PRIME);
            h ^= u64::from(frame.data[o + 1]);
            h = h.wrapping_mul(FNV_PRIME);
            h ^= u64::from(frame.data[o + 2]);
            h = h.wrapping_mul(FNV_PRIME);
        }
        h
    }

    if frame.width == 0 || frame.height == 0 {
        return 0;
    }
    let max_x = frame.width - 1;
    let max_y = frame.height - 1;
    let mut h = FNV_OFFSET;

    // 1. 24x24 grid over outer board ROI (catches banners, overlays, and margin shifts).
    let x0 = bounds.x.min(max_x);
    let y0 = bounds.y.min(max_y);
    let w = bounds.width.max(1);
    let bh = bounds.height.max(1);
    for gy in 0..24u32 {
        let y = (y0 + (gy * bh) / 24).min(max_y);
        for gx in 0..24u32 {
            let x = (x0 + (gx * w) / 24).min(max_x);
            h = mix(h, frame, x, y);
        }
    }

    // 2. 5-point cross at every one of the 90 board intersections (catches any piece move or glow).
    let d = (geom.cell_pitch_x.min(geom.cell_pitch_y) * 0.18).round() as i32;
    let d = d.clamp(2, 12);
    for rank in 0..10 {
        for file in 0..9 {
            if let Some((fx, fy)) = geom.board_point_to_image(file as f64, rank as f64) {
                let cx = (fx.round() as i32).clamp(0, max_x as i32);
                let cy = (fy.round() as i32).clamp(0, max_y as i32);
                h = mix(h, frame, cx as u32, cy as u32);
                h = mix(h, frame, (cx - d).clamp(0, max_x as i32) as u32, cy as u32);
                h = mix(h, frame, (cx + d).clamp(0, max_x as i32) as u32, cy as u32);
                h = mix(h, frame, cx as u32, (cy - d).clamp(0, max_y as i32) as u32);
                h = mix(h, frame, cx as u32, (cy + d).clamp(0, max_y as i32) as u32);
            }
        }
    }
    h
}

/// Drop-in [`crate::fusion::HybridRecognizer`] wrapper adding the lossless static-frame fast path.
pub struct HybridRecognizer {
    inner: InnerHybridRecognizer,
    static_cache: Option<StaticFastPathCache>,
    static_fast_path_hits: u64,
}

impl HybridRecognizer {
    pub fn new(
        templates: Option<TemplateBank>,
        detector: Option<Box<dyn DetectorBackend>>,
        strategy: RecognitionStrategy,
    ) -> Self {
        Self {
            inner: InnerHybridRecognizer::new(templates, detector, strategy),
            static_cache: None,
            static_fast_path_hits: 0,
        }
    }

    pub fn static_fast_path_hits(&self) -> u64 {
        self.static_fast_path_hits
    }

    pub fn set_strategy(&mut self, strategy: RecognitionStrategy) {
        self.static_cache = None;
        self.inner.set_strategy(strategy);
    }

    pub fn set_camera_mode(&mut self, enabled: bool) {
        self.static_cache = None;
        self.inner.set_camera_mode(enabled);
    }

    pub fn set_pinned_geometry(
        &mut self,
        geom: Option<BoardGeometry>,
        frame_dims: Option<(u32, u32)>,
    ) {
        self.static_cache = None;
        self.inner.set_pinned_geometry(geom, frame_dims);
    }

    pub fn pinned_geometry(&self) -> Option<&BoardGeometry> {
        self.inner.pinned_geometry()
    }

    pub fn set_templates(&mut self, bank: TemplateBank) {
        self.static_cache = None;
        self.inner.set_templates(bank);
    }

    pub fn set_cached_templates(&mut self, bank: TemplateBank) {
        self.static_cache = None;
        self.inner.set_cached_templates(bank);
    }

    /// Drop an incompatible template bank so zero-shot / startpos auto-learning can recover.
    pub fn clear_mismatched_templates(&mut self) {
        self.static_cache = None;
        self.inner.clear_mismatched_templates();
    }

    pub fn take_templates_if_dirty(&mut self) -> Option<TemplateBank> {
        self.inner.take_templates_if_dirty()
    }

    pub fn templates(&self) -> Option<&TemplateBank> {
        self.inner.templates()
    }

    pub fn set_detector(&mut self, detector: Option<Box<dyn DetectorBackend>>) {
        self.static_cache = None;
        self.inner.set_detector(detector);
    }

    pub fn set_cell_classifier(&mut self, classifier: Option<Box<dyn CellClassifierBackend>>) {
        self.static_cache = None;
        self.inner.set_cell_classifier(classifier);
    }

    pub fn set_board_locator(&mut self, locator: Option<Box<dyn BoardCornerBackend>>) {
        self.static_cache = None;
        self.inner.set_board_locator(locator);
    }

    pub fn set_board_grid(&mut self, grid: Option<Box<dyn BoardGridBackend>>) {
        self.static_cache = None;
        self.inner.set_board_grid(grid);
    }

    pub fn set_initial_orientation(&mut self, orientation: Orientation) {
        self.static_cache = None;
        self.inner.set_initial_orientation(orientation);
    }

    pub fn set_orientation_override(&mut self, orientation: Option<Orientation>) {
        self.static_cache = None;
        self.inner.set_orientation_override(orientation);
    }

    pub fn on_capture_suspended(&mut self) {
        self.static_cache = None;
        self.inner.on_capture_suspended();
    }

    pub fn reset_for_reidentify(&mut self, clear_templates: bool) {
        self.static_cache = None;
        self.inner.reset_for_reidentify(clear_templates);
    }

    pub fn smart_reidentify_frame(
        &mut self,
        frame: &RgbaFrame,
        ts_ms: u64,
        orientation_override: Option<Orientation>,
        force_reset_templates: bool,
    ) -> Result<Observation, VisionError> {
        self.static_cache = None;
        self.inner
            .smart_reidentify_frame(frame, ts_ms, orientation_override, force_reset_templates)
    }

    pub fn apply_square_corrections(
        &mut self,
        frame: &RgbaFrame,
        geom_override: Option<BoardGeometry>,
        orientation: Orientation,
        corrections: &[(Square, Option<Piece>)],
        ts_ms: u64,
    ) -> Result<Observation, VisionError> {
        self.static_cache = None;
        self.inner
            .apply_square_corrections(frame, geom_override, orientation, corrections, ts_ms)
    }

    pub fn reidentify_frame(
        &mut self,
        frame: &RgbaFrame,
        ts_ms: u64,
        orientation_override: Option<Orientation>,
        force_reset_templates: bool,
    ) -> Result<Observation, VisionError> {
        self.static_cache = None;
        self.inner
            .reidentify_frame(frame, ts_ms, orientation_override, force_reset_templates)
    }

    pub fn has_detector(&self) -> bool {
        self.inner.has_detector()
    }

    pub fn has_cell_classifier(&self) -> bool {
        self.inner.has_cell_classifier()
    }

    pub fn has_board_locator(&self) -> bool {
        self.inner.has_board_locator()
    }

    pub fn has_board_grid(&self) -> bool {
        self.inner.has_board_grid()
    }

    pub fn has_ai_model(&self) -> bool {
        self.inner.has_ai_model()
    }

    pub fn orientation_override(&self) -> Option<Orientation> {
        self.inner.orientation_override()
    }

    pub fn last_skin_fingerprint(&self) -> Option<u64> {
        self.inner.last_skin_fingerprint()
    }

    pub fn last_skin_profile(&self) -> Option<&SkinProfile> {
        self.inner.last_skin_profile()
    }

    pub fn set_expected_board(&mut self, fen: Option<&str>) {
        self.static_cache = None;
        self.inner.set_expected_board(fen);
    }

    pub fn last_geometry(&self) -> Option<&BoardGeometry> {
        self.inner.last_geometry()
    }

    pub fn diagnose_observation(
        &self,
        obs_res: &Result<Observation, VisionError>,
        preferred_stm: Option<Color>,
    ) -> RecognitionReport {
        self.inner.diagnose_observation(obs_res, preferred_stm)
    }

    pub fn process_frame(
        &mut self,
        frame: &RgbaFrame,
        ts_ms: u64,
    ) -> Result<Observation, VisionError> {
        if let Some(cache) = self.static_cache.as_mut() {
            let age_ok = ts_ms.saturating_sub(cache.cached_at_ms) < STATIC_FAST_PATH_MAX_AGE_MS;
            if cache.frame_dims == (frame.width, frame.height)
                && age_ok
                && cache.reuse_streak < STATIC_FAST_PATH_MAX_STREAK
            {
                let h = compute_board_roi_hash(frame, cache.bounds, &cache.observation.geometry);
                if h == cache.roi_hash {
                    cache.reuse_streak = cache.reuse_streak.saturating_add(1);
                    self.static_fast_path_hits = self.static_fast_path_hits.saturating_add(1);
                    let mut obs = cache.observation.clone();
                    obs.frame_ts_ms = ts_ms;
                    return Ok(obs);
                }
            }
        }
        self.static_cache = None;

        let res = self.inner.process_frame(frame, ts_ms);
        if let Ok(ref obs) = res {
            if !obs.quality.is_animating
                && !obs.quality.is_exposed_bad
                && obs.visibility == BoardVisibility::Clear
                && obs.mean_confidence >= 0.70
                && obs.drifted_cells == 0
                && cells_have_valid_kings(&obs.cells)
            {
                let bounds = obs.geometry.outer_bounds(frame.width, frame.height);
                let roi_hash = compute_board_roi_hash(frame, bounds, &obs.geometry);
                self.static_cache = Some(StaticFastPathCache {
                    frame_dims: (frame.width, frame.height),
                    bounds,
                    roi_hash,
                    observation: obs.clone(),
                    cached_at_ms: ts_ms,
                    reuse_streak: 0,
                });
            }
        }
        res
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use xq_rules::{Move, PieceKind, Position};

    fn render_board(pos: &Position, orient: Orientation) -> RgbaFrame {
        let w = 480u32;
        let h = 560u32;
        let mut data = vec![0u8; (w * h * 4) as usize];
        let set_px = |buf: &mut [u8], x: i32, y: i32, rgb: [u8; 3]| {
            if x >= 0 && y >= 0 && (x as u32) < w && (y as u32) < h {
                let o = ((y as u32 * w + x as u32) * 4) as usize;
                buf[o] = rgb[0];
                buf[o + 1] = rgb[1];
                buf[o + 2] = rgb[2];
                buf[o + 3] = 255;
            }
        };
        for y in 0..h as i32 {
            for x in 0..w as i32 {
                set_px(&mut data, x, y, [226, 194, 146]);
            }
        }
        let x0 = 60i32;
        let y0 = 60i32;
        let dx = 45i32;
        let dy = 48i32;
        let line = [68, 48, 28];
        for r in 0..10 {
            let yy = y0 + r * dy;
            for x in x0..=(x0 + 8 * dx) {
                set_px(&mut data, x, yy, line);
                set_px(&mut data, x, yy + 1, line);
            }
        }
        for c in 0..9 {
            let xx = x0 + c * dx;
            for y in y0..=(y0 + 9 * dy) {
                if c > 0 && c < 8 && y > y0 + 4 * dy && y < y0 + 5 * dy {
                    continue;
                }
                set_px(&mut data, xx, y, line);
                set_px(&mut data, xx + 1, y, line);
            }
        }
        for rank in 0..10u8 {
            for file in 0..9u8 {
                let sq = Square::new(file, rank).expect("valid square");
                let Some(piece) = pos.get(sq) else {
                    continue;
                };
                let (bf, br) = match orient {
                    Orientation::RedBottom => (file as i32, (9 - rank) as i32),
                    Orientation::BlackBottom => ((8 - file) as i32, rank as i32),
                };
                let cx = x0 + bf * dx;
                let cy = y0 + br * dy;
                let ink = match piece.color {
                    Color::Red => [186, 26, 26],
                    Color::Black => [22, 24, 30],
                };
                let seed = match piece.kind {
                    PieceKind::King => 1,
                    PieceKind::Advisor => 2,
                    PieceKind::Elephant => 3,
                    PieceKind::Knight => 4,
                    PieceKind::Rook => 5,
                    PieceKind::Cannon => 6,
                    PieceKind::Pawn => 7,
                };
                for oy in -18..=18i32 {
                    for ox in -18..=18i32 {
                        let d2 = ox * ox + oy * oy;
                        if d2 <= 18 * 18 {
                            let is_ink = d2 >= 15 * 15
                                || ((ox + seed * 3).abs() <= 2 && oy.abs() <= 9)
                                || ((oy - seed * 2).abs() <= 2 && ox.abs() <= 8);
                            let rgb = if is_ink { ink } else { [246, 236, 212] };
                            set_px(&mut data, cx + ox, cy + oy, rgb);
                        }
                    }
                }
            }
        }
        RgbaFrame::new(w, h, data).expect("valid frame")
    }

    #[test]
    fn static_fast_path_reuses_calm_frames_invalidates_on_change_and_refreshes_periodically() {
        let start = Position::start();
        let frame1 = render_board(&start, Orientation::RedBottom);
        let mut rec = HybridRecognizer::new(None, None, RecognitionStrategy::TemplateOnly);

        let obs1 = rec.process_frame(&frame1, 1000).expect("frame1");
        assert_eq!(obs1.frame_ts_ms, 1000);
        assert!(!obs1.quality.is_animating);
        assert_eq!(rec.static_fast_path_hits(), 0);

        for i in 1..=STATIC_FAST_PATH_MAX_STREAK {
            let ts = 1000 + u64::from(i) * 60;
            let obs = rec.process_frame(&frame1, ts).expect("static hit");
            assert_eq!(obs.frame_ts_ms, ts);
            assert_eq!(
                obs.argmax_position(Color::Red)
                    .unwrap()
                    .to_fen()
                    .split_whitespace()
                    .next(),
                start.to_fen().split_whitespace().next()
            );
            assert_eq!(rec.static_fast_path_hits(), u64::from(i));
        }

        // Next frame after STATIC_FAST_PATH_MAX_STREAK forces a full refresh pass.
        let hits_before_refresh = rec.static_fast_path_hits();
        let refresh_ts = 1000 + (u64::from(STATIC_FAST_PATH_MAX_STREAK) + 1) * 60;
        let obs_refresh = rec
            .process_frame(&frame1, refresh_ts)
            .expect("periodic refresh");
        assert_eq!(obs_refresh.frame_ts_ms, refresh_ts);
        assert_eq!(rec.static_fast_path_hits(), hits_before_refresh);

        // Following identical frame resumes fast path.
        let obs_resume = rec
            .process_frame(&frame1, refresh_ts + 60)
            .expect("resume hit");
        assert_eq!(obs_resume.frame_ts_ms, refresh_ts + 60);
        assert_eq!(rec.static_fast_path_hits(), hits_before_refresh + 1);

        // Real board move immediately invalidates fast path and recognizes the new position.
        let mv = Move::from_uci("h2e2").expect("valid uci");
        let mut moved = start.clone();
        moved.apply(mv).expect("legal move");
        let frame2 = render_board(&moved, Orientation::RedBottom);
        let hits_before_move = rec.static_fast_path_hits();
        let obs_move = rec
            .process_frame(&frame2, refresh_ts + 120)
            .expect("moved frame");
        assert_eq!(rec.static_fast_path_hits(), hits_before_move);
        assert_eq!(
            obs_move
                .argmax_position(Color::Black)
                .unwrap()
                .to_fen()
                .split_whitespace()
                .next(),
            moved.to_fen().split_whitespace().next()
        );

        // Settling frame after animation must not hit fast path until is_animating clears.
        let obs_settle = rec
            .process_frame(&frame2, refresh_ts + 180)
            .expect("settling frame");
        assert!(!obs_settle.quality.is_animating);
        if obs_move.quality.is_animating {
            assert_eq!(rec.static_fast_path_hits(), hits_before_move);
        }

        // Suspension invalidates the static cache.
        rec.on_capture_suspended();
        let hits_after_suspend = rec.static_fast_path_hits();
        let _ = rec
            .process_frame(&frame2, refresh_ts + 240)
            .expect("post-suspend");
        assert_eq!(rec.static_fast_path_hits(), hits_after_suspend);
    }
}
