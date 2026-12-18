use xq_link_vision::{BoardVisibility, Observation};
use xq_rules::{Color, Position, Square, FILES, RANKS};

use crate::decode::is_start_board_fen;
use crate::event::PauseReason;

/// Maximum time to wait for a post-reidentify observation before falling back
/// to pausing with the original `PauseReason`.
pub(crate) const AUTOPLAY_SELF_HEAL_TIMEOUT_MS: u64 = 4_000;

/// Minimum mean recognition confidence required to trust a re-identified board
/// for silent AutoPlay recovery (or to confirm an unchanged board).
pub(crate) const AUTOPLAY_SELF_HEAL_MIN_CONFIDENCE: f32 = 0.85;

/// Minimum number of changed cells vs. the pre-heal board to classify a
/// non-start re-identified position as a foreign table / board switch
/// (matches `tracker.rs`'s `ForeignBoardDetected` threshold).
pub(crate) const AUTOPLAY_SELF_HEAL_FOREIGN_BOARD_MIN_DIFF: usize = 10;

/// Tracks a single bounded silent re-identification attempt triggered when
/// AutoPlay encounters an illegal move, pre-verify failure, or suspected
/// desync during client rejection.
#[derive(Clone, Debug)]
pub(crate) struct AutoplaySelfHeal {
    pub(crate) started_at_ms: u64,
    pub(crate) deadline_ms: u64,
    pub(crate) pre_heal_pos: Position,
    pub(crate) pre_heal_placement: String,
    pub(crate) fallback_pause_reason: PauseReason,
    pub(crate) fallback_warning: String,
}

#[derive(Clone, Debug)]
pub(crate) enum SelfHealEvaluation {
    /// Keep waiting until a clear, fresh, high-confidence observation arrives or the deadline expires.
    Wait,
    /// The re-identified board is identical to the pre-heal board: not a desync, pause immediately.
    UnchangedBoard,
    /// The re-identified board is a fresh starting position while pre-heal was mid-game.
    NewGame { pos: Position },
    /// The re-identified board differs substantially (>= 10 cells) from pre-heal: treat as a table switch.
    BoardSwitched { pos: Position },
    /// The re-identified board is valid, high-confidence, and differs from pre-heal: silently realign.
    Recovered { pos: Position },
}

/// Extract the board placement field (piece layout only, ignoring side-to-move and counters).
pub(crate) fn fen_placement(pos: &Position) -> String {
    let fen = pos.to_fen();
    fen.split_whitespace().next().unwrap_or(&fen).to_string()
}

/// Count how many of the 90 board squares differ between `a` and `b`.
fn board_hamming_distance(a: &Position, b: &Position) -> usize {
    let mut diff = 0usize;
    for r in 0..RANKS {
        for f in 0..FILES {
            if let Some(sq) = Square::new(f, r) {
                if a.get(sq) != b.get(sq) {
                    diff += 1;
                }
            }
        }
    }
    diff
}

/// Returns true when `obs` is already high-confidence and matches `confirmed` cell-for-cell.
pub(crate) fn obs_matches_confirmed_high_conf(obs: &Observation, confirmed: &Position) -> bool {
    if obs.mean_confidence < AUTOPLAY_SELF_HEAL_MIN_CONFIDENCE {
        return false;
    }
    let obs_pos = obs.argmax_position_unchecked(confirmed.side_to_move);
    fen_placement(&obs_pos) == fen_placement(confirmed)
}

/// Align side-to-move on a re-identified position for AutoPlay recovery:
/// prefer `our_side` when legal, otherwise fall back to `fallback_stm` or the opposite side
/// if one king is currently in check.
fn align_reidentified_position(
    obs: &Observation,
    our_side: Color,
    fallback_stm: Color,
) -> Option<Position> {
    let mut candidate = obs.argmax_position_unchecked(our_side);
    if candidate.validate_setup().is_ok() {
        return Some(candidate);
    }
    candidate.side_to_move = fallback_stm;
    if candidate.validate_setup().is_ok() {
        return Some(candidate);
    }
    candidate.side_to_move = fallback_stm.opposite();
    if candidate.validate_setup().is_ok() {
        return Some(candidate);
    }
    None
}

/// Evaluate a candidate observation while an `AutoplaySelfHeal` is active.
pub(crate) fn evaluate_self_heal_observation(
    heal: &AutoplaySelfHeal,
    obs: &Observation,
    frame_vis: BoardVisibility,
    our_side: Color,
    fallback_stm: Color,
) -> SelfHealEvaluation {
    // Ignore frames captured before self-heal was triggered, or transient/noisy frames.
    if obs.frame_ts_ms < heal.started_at_ms
        || frame_vis != BoardVisibility::Clear
        || obs.quality.is_animating
        || obs.quality.is_exposed_bad
        || obs.mean_confidence < AUTOPLAY_SELF_HEAL_MIN_CONFIDENCE
    {
        return SelfHealEvaluation::Wait;
    }

    let Some(pos) = align_reidentified_position(obs, our_side, fallback_stm) else {
        return SelfHealEvaluation::Wait;
    };

    let obs_placement = fen_placement(&pos);
    if obs_placement == heal.pre_heal_placement {
        return SelfHealEvaluation::UnchangedBoard;
    }

    let start_placement = fen_placement(&Position::start());
    if is_start_board_fen(&pos.to_fen()) && heal.pre_heal_placement != start_placement {
        let mut start_pos = pos;
        start_pos.side_to_move = Color::Red;
        return SelfHealEvaluation::NewGame { pos: start_pos };
    }

    if board_hamming_distance(&heal.pre_heal_pos, &pos) >= AUTOPLAY_SELF_HEAL_FOREIGN_BOARD_MIN_DIFF
    {
        return SelfHealEvaluation::BoardSwitched { pos };
    }

    SelfHealEvaluation::Recovered { pos }
}

#[cfg(test)]
mod tests {
    use super::*;
    use xq_link_vision::{
        BoardGeometry, CellClass, CellDist, FrameQuality, Orientation, RecognizerUsed,
    };

    fn make_obs(pos: &Position, ts_ms: u64, conf: f32) -> Observation {
        let mut cells = [[CellDist::uniform(); FILES as usize]; RANKS as usize];
        for r in 0..RANKS {
            for f in 0..FILES {
                let sq = Square::new(f, r).unwrap();
                let cls = CellClass::from_piece(pos.get(sq));
                let mut scores = [0.0f32; 15];
                scores[cls.index()] = 4.5;
                cells[r as usize][f as usize] = CellDist::from_scores(&scores, 1.0);
            }
        }
        Observation {
            frame_ts_ms: ts_ms,
            geometry: BoardGeometry::from_affine(100.0, 80.0, 50.0, 50.0),
            orientation: Orientation::RedBottom,
            cells,
            quality: FrameQuality {
                blur_score: 120.0,
                mean_luma: 130.0,
                is_exposed_bad: false,
                motion_energy: 0.0,
                is_animating: false,
            },
            source: RecognizerUsed::Template,
            mean_confidence: conf,
            min_confidence: conf,
            drifted_cells: 0,
            drifted_squares: 0,
            visibility: BoardVisibility::Clear,
            skin_fingerprint: None,
        }
    }

    fn make_heal(pre_heal: &Position) -> AutoplaySelfHeal {
        AutoplaySelfHeal {
            started_at_ms: 1_000,
            deadline_ms: 5_000,
            pre_heal_pos: pre_heal.clone(),
            pre_heal_placement: fen_placement(pre_heal),
            fallback_pause_reason: PauseReason::Manual,
            fallback_warning: "err".into(),
        }
    }

    #[test]
    fn unchanged_high_conf_board_returns_unchanged() {
        let pos = Position::start();
        let heal = make_heal(&pos);
        let obs = make_obs(&pos, 1_100, 0.96);
        assert!(matches!(
            evaluate_self_heal_observation(
                &heal,
                &obs,
                BoardVisibility::Clear,
                Color::Red,
                Color::Red,
            ),
            SelfHealEvaluation::UnchangedBoard
        ));
    }

    #[test]
    fn stale_or_low_conf_frame_waits() {
        let start = Position::start();
        let shifted = Position::from_fen(
            "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR w - - 0 1",
        )
        .unwrap();
        let heal = make_heal(&start);
        let stale = make_obs(&shifted, 900, 0.96);
        assert!(matches!(
            evaluate_self_heal_observation(
                &heal,
                &stale,
                BoardVisibility::Clear,
                Color::Red,
                Color::Red,
            ),
            SelfHealEvaluation::Wait
        ));
        let low_conf = make_obs(&shifted, 1_100, 0.72);
        assert!(matches!(
            evaluate_self_heal_observation(
                &heal,
                &low_conf,
                BoardVisibility::Clear,
                Color::Red,
                Color::Red,
            ),
            SelfHealEvaluation::Wait
        ));
    }

    #[test]
    fn changed_high_conf_board_recovers() {
        let start = Position::start();
        let shifted = Position::from_fen(
            "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR w - - 0 1",
        )
        .unwrap();
        let heal = make_heal(&start);
        let obs = make_obs(&shifted, 1_100, 0.95);
        assert!(matches!(
            evaluate_self_heal_observation(
                &heal,
                &obs,
                BoardVisibility::Clear,
                Color::Red,
                Color::Red,
            ),
            SelfHealEvaluation::Recovered { .. }
        ));
    }

    #[test]
    fn start_board_from_midgame_flags_new_game() {
        let mid = Position::from_fen(
            "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR w - - 0 1",
        )
        .unwrap();
        let start = Position::start();
        let heal = make_heal(&mid);
        let obs = make_obs(&start, 1_100, 0.95);
        assert!(matches!(
            evaluate_self_heal_observation(
                &heal,
                &obs,
                BoardVisibility::Clear,
                Color::Red,
                Color::Red,
            ),
            SelfHealEvaluation::NewGame { .. }
        ));
    }

    #[test]
    fn large_foreign_board_jump_flags_board_switched() {
        let start = Position::start();
        let endgame = Position::from_fen("3ak4/9/4b4/9/9/9/9/4B4/4A4/4K4 w - - 0 1").unwrap();
        let heal = make_heal(&start);
        let obs = make_obs(&endgame, 1_100, 0.96);
        assert!(matches!(
            evaluate_self_heal_observation(
                &heal,
                &obs,
                BoardVisibility::Clear,
                Color::Red,
                Color::Red,
            ),
            SelfHealEvaluation::BoardSwitched { .. }
        ));
    }
}
