use xq_link_vision::{BoardVisibility, CellClass, Observation, Orientation};
use xq_rules::{adjudicate_history, Color, Move, Position};

use crate::decode::{
    best_fit_occluded_mate, best_fit_one_ply, board_hamming_distance, color_prob,
    count_matching_cells, decode_observation, infer_our_side, is_likely_start_position,
    is_start_board_fen, matches_occluded_mate_move, matches_position_argmax, material_counts,
    verify_expected_or_instant_reply, DecodeConfig, DecodeOutcome,
};
use crate::event::GameRecordDraft;

#[derive(Clone, Debug)]
pub struct TrackedMove {
    pub mv: Move,
    pub resulting: Position,
    pub wxf: String,
    pub ts_ms: u64,
    pub by_us: bool,
    pub confidence: f32,
}

#[derive(Clone, Debug)]
pub struct VerifyState {
    pub expected_mv: Move,
    pub expected_pos: Position,
    pub started_ms: u64,
    pub expected_act_delay_ms: u64,
    pub click_done_ms: Option<u64>,
    pub retry_count: u8,
    pub target_only_tried: bool,
    pub drag_tried: bool,
    /// After the verify timer expires we allow a short "grace frame" window so
    /// a slow recognition pipeline (observed ~2s/frame, 1-3 fps) can still
    /// deliver the landing board before we declare a false "回验超时" pause.
    /// Unlike retry clicks, this does NOT click again and does NOT reset the timer.
    pub grace_until_ms: Option<u64>,
    /// True once at least one frame captured *strictly after* `click_done_ms`
    /// has been observed for this click attempt.
    pub post_click_obs_seen: bool,
}

const MAX_VERIFY_RETRIES: u8 = 2;
const POST_CLICK_FRAME_MARGIN_MS: u64 = 250;

enum FuzzyUndo {
    Matched(usize, Position),
    Pending,
    None,
}

#[derive(Clone, Debug)]
struct PendingCandidate {
    moves: Vec<Move>,
    resulting: Position,
    first_seen_ms: u64,
    streak: u32,
    worst_prob: f32,
}

#[derive(Clone, Debug)]
struct SustainedCandidate {
    fen: String,
    first_seen_ms: u64,
    streak: u32,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ConfirmedStep {
    pub mv: Move,
    pub wxf: String,
    pub fen: String,
    pub by_us: bool,
    pub ply: u32,
}

#[derive(Clone, Debug, PartialEq)]
pub enum TrackerAction {
    None,
    InitialSynced {
        pos: Position,
        our_side: Color,
        orientation: Orientation,
        is_new_game: bool,
    },
    MovesConfirmed {
        steps: Vec<ConfirmedStep>,
        pos: Position,
        by_us: bool,
        confidence: f32,
    },
    /// The previous confirmed move caught a piece mid-slide (e.g. a long rook/cannon
    /// move with `debounce_frames = 1`), and the very next frame shows the same piece
    /// landed further along a legal move from the pre-move position.
    LastMoveRevised {
        to_ply: usize,
        step: ConfirmedStep,
        pos: Position,
        confidence: f32,
    },
    UndoDetected {
        to_ply: usize,
        pos: Position,
    },
    NewGameDetected {
        pos: Position,
        our_side: Color,
        prev_game: GameRecordDraft,
    },
    NewGameWithOpeningMove {
        step: ConfirmedStep,
        pos: Position,
        our_side: Color,
        prev_game: GameRecordDraft,
    },
    /// External window jumped to another live position (other match / seek board)
    /// that cannot be reached by legal play from `confirmed`.
    ForeignBoardDetected {
        pos: Position,
        our_side: Color,
        prev_game: GameRecordDraft,
    },
    /// The board stayed unreachable from `confirmed` for too long (dropped frames,
    /// a manual move on the client, or a mis-click). Resync to the observed board
    /// so the session stops replaying a stale decision forever.
    UnreachableResync {
        pos: Position,
        our_side: Color,
        prev_game: GameRecordDraft,
    },
    ResyncSuggested {
        fen: String,
        reason: String,
    },
    VerifySucceeded {
        mv: Move,
        wxf: String,
        pos: Position,
        confidence: f32,
    },
    /// The origin piece appears selected in the external client (selection ring /
    /// depressed origin confidence while destination is untouched). Only click `mv.to`
    /// so we never accidentally deselect `mv.from`.
    VerifyCompleteTargetOnly {
        mv: Move,
    },
    VerifyRetryClick {
        mv: Move,
        prefer_drag: bool,
    },
    /// Retries (and target/drag fallback) exhausted on a clear, responsive board;
    /// the external client rejected or ignored the move.
    VerifyMoveRejected {
        mv: Move,
        reason: String,
    },
    VerifyFailed {
        reason: String,
    },
    GameEnded {
        steps: Vec<ConfirmedStep>,
        result: String,
        reason: String,
        game: GameRecordDraft,
    },
    OrientationChanged {
        orientation: Orientation,
    },
}

pub struct GameTracker {
    pub decode_cfg: DecodeConfig,
    pub debounce_frames: u32,
    pub mintime_ms: u64,
    pub animation_wait_ms: u64,
    pub verify_timeout_ms: u64,
    /// Extra one-frame window after `verify_timeout_ms` before declaring a
    /// verify failure. Sized to cover the observed ~2000ms p95 recognition
    /// latency (1-3 fps on weak machines).
    pub verify_grace_ms: u64,
    pub synced: bool,
    pub start_pos: Position,
    pub confirmed: Position,
    pub our_side: Color,
    pub our_side_override: Option<Color>,
    pub orientation: Orientation,
    pub history: Vec<TrackedMove>,
    /// Latest observe path label for diagnostics UI (snake_case token).
    pub last_follow_status: &'static str,
    /// True after an arbitrary mid-game / table-jump resync where the side to move
    /// could not be deduced from opening history or check state.
    pub stm_uncertain: bool,
    pending: Option<PendingCandidate>,
    sustained_start: Option<SustainedCandidate>,
    sustained_unreachable: Option<SustainedCandidate>,
    settle_until_ms: Option<u64>,
    /// First time the normal follow path saw a board that cannot be reached from
    /// `confirmed`. Sustained for `UNREACHABLE_RESYNC_MS` → force a resync.
    unreachable_since_ms: Option<u64>,
    /// Consecutive-frame stability guard for `note_sustained_unreachable` so a
    /// single mid-animation frame right at the timeout boundary cannot wipe history.
    unreachable_candidate: Option<(String, u32)>,
    last_confirmed_was_capture: bool,
    last_confirmed_at_ms: Option<u64>,
    pending_fuzzy_undo: Option<(usize, u32)>,
    /// Consecutive-frame stability guard for recovering a desynced STM when
    /// `stm_uncertain` is false but a clean opposite-side 1-ply move persists.
    pending_opposite_stm: Option<(String, u64, u32)>,
    pub verifying: Option<VerifyState>,
}

/// Bounded window for a stuck board before forcing a resync. Must be shorter
/// than the session's verify-catchup deadline so the resync wins over a pause.
pub(crate) const UNREACHABLE_RESYNC_MS: u64 = 3_500;

impl GameTracker {
    pub fn new(debounce_frames: u32, mintime_ms: u64) -> Self {
        Self {
            decode_cfg: DecodeConfig::default(),
            debounce_frames: debounce_frames.max(1),
            mintime_ms,
            animation_wait_ms: 240,
            // Recognition can be slow on weak machines (observed latency_p95
            // ~2000ms at 1fps). A 1500ms window expired before the first
            // post-move frame even arrived, turning real moves into false
            // "回验超时" pauses. Leave room for at least two frames.
            verify_timeout_ms: 4000,
            verify_grace_ms: 2500,
            synced: false,
            start_pos: Position::start(),
            confirmed: Position::start(),
            our_side: Color::Red,
            our_side_override: None,
            orientation: Orientation::RedBottom,
            history: Vec::new(),
            last_follow_status: "idle",
            stm_uncertain: false,
            pending: None,
            sustained_start: None,
            sustained_unreachable: None,
            settle_until_ms: None,
            unreachable_since_ms: None,
            unreachable_candidate: None,
            last_confirmed_was_capture: false,
            last_confirmed_at_ms: None,
            pending_fuzzy_undo: None,
            pending_opposite_stm: None,
            verifying: None,
        }
    }

    /// Adapt verify timeout and grace windows from measured vision p95 latency
    /// so fast machines recover from dropped clicks quickly while slow machines
    /// retain full headroom.
    pub fn update_verify_timings_from_p95(&mut self, p95_ms: u64) {
        if p95_ms == 0 {
            return;
        }
        self.verify_timeout_ms = p95_ms.saturating_mul(2).clamp(1_500, 4_000);
        self.verify_grace_ms = p95_ms.clamp(800, 2_500);
    }

    pub fn reset(&mut self) {
        self.synced = false;
        self.start_pos = Position::start();
        self.confirmed = Position::start();
        self.history.clear();
        self.pending = None;
        self.sustained_start = None;
        self.sustained_unreachable = None;
        self.settle_until_ms = None;
        self.clear_unreachable_tracking();
        self.last_confirmed_was_capture = false;
        self.last_confirmed_at_ms = None;
        self.pending_fuzzy_undo = None;
        self.verifying = None;
        self.our_side_override = None;
        self.last_follow_status = "idle";
    }

    fn effective_our_side(&self, obs: &Observation) -> Color {
        self.our_side_override
            .unwrap_or_else(|| infer_our_side(obs))
    }

    pub fn force_resync(&mut self, pos: Position, our_side: Color, orientation: Orientation) {
        self.synced = true;
        self.start_pos = pos.clone();
        self.confirmed = pos;
        self.our_side = our_side;
        self.orientation = orientation;
        self.history.clear();
        self.pending = None;
        self.sustained_start = None;
        self.sustained_unreachable = None;
        self.settle_until_ms = None;
        self.clear_unreachable_tracking();
        self.last_confirmed_was_capture = false;
        self.last_confirmed_at_ms = None;
        self.pending_fuzzy_undo = None;
        self.pending_opposite_stm = None;
        self.verifying = None;
        self.stm_uncertain = false;
        self.last_follow_status = "synced";
    }

    pub fn mark_stm_uncertain_if_unknown(&mut self) {
        if is_start_board_fen(&self.confirmed.to_fen()) {
            self.stm_uncertain = false;
            return;
        }
        let red_check = self.confirmed.in_check(Color::Red);
        let black_check = self.confirmed.in_check(Color::Black);
        if red_check && !black_check {
            self.set_resynced_side_to_move(Color::Red);
            self.stm_uncertain = false;
        } else if black_check && !red_check {
            self.set_resynced_side_to_move(Color::Black);
            self.stm_uncertain = false;
        } else {
            self.stm_uncertain = true;
        }
    }

    /// Keep `start_pos` and `confirmed` side-to-move aligned when a resynced
    /// board's STM is adjusted immediately after `force_resync`.
    pub fn set_resynced_side_to_move(&mut self, stm: Color) {
        self.confirmed.side_to_move = stm;
        if self.history.is_empty() {
            self.start_pos.side_to_move = stm;
        }
    }

    fn clear_unreachable_tracking(&mut self) {
        self.unreachable_since_ms = None;
        self.unreachable_candidate = None;
    }

    /// True while the observe path has been stuck on an unreachable board long
    /// enough that a forced resync is imminent.
    pub fn unreachable_resync_pending(&self, now_ms: u64) -> bool {
        self.unreachable_since_ms
            .is_some_and(|since| now_ms.saturating_sub(since) >= UNREACHABLE_RESYNC_MS / 2)
    }

    pub fn history_len(&self) -> usize {
        self.history.len()
    }

    pub fn unreachable_elapsed_ms(&self, now_ms: u64) -> Option<u64> {
        self.unreachable_since_ms
            .map(|since| now_ms.saturating_sub(since))
    }

    pub fn start_verify(
        &mut self,
        mv: Move,
        now_ms: u64,
        expected_act_delay_ms: u64,
    ) -> Result<(), String> {
        let mut expected = self.confirmed.clone();
        expected.apply(mv)?;
        self.pending = None;
        self.sustained_start = None;
        self.sustained_unreachable = None;
        self.pending_fuzzy_undo = None;
        self.clear_unreachable_tracking();
        self.verifying = Some(VerifyState {
            expected_mv: mv,
            expected_pos: expected,
            started_ms: now_ms,
            expected_act_delay_ms,
            click_done_ms: None,
            retry_count: 0,
            target_only_tried: false,
            drag_tried: false,
            grace_until_ms: None,
            post_click_obs_seen: false,
        });
        Ok(())
    }

    pub fn on_action_completed(&mut self, now_ms: u64) {
        if let Some(ver) = &mut self.verifying {
            ver.click_done_ms = Some(now_ms);
            ver.post_click_obs_seen = false;
            // Any grace window that fired before `ActuatorEvent::Completed` (e.g. due to
            // slow macOS Space activation or pointer motion) must not strip the initial
            // post-click verify window of its own grace frame. After a retry click
            // (`retry_count > 0`), keep `grace_until_ms = Some(now_ms)` so a still-stuck
            // retry fails directly without a fresh grace window.
            if ver.retry_count == 0 {
                ver.grace_until_ms = None;
            }
            self.settle_until_ms = None;
        }
    }

    pub fn on_action_retried(&mut self, now_ms: u64) {
        if let Some(ver) = &mut self.verifying {
            if ver.click_done_ms.is_none() {
                let min_end = now_ms.saturating_add(500);
                let needed_delay = min_end.saturating_sub(ver.started_ms);
                ver.expected_act_delay_ms = ver.expected_act_delay_ms.max(needed_delay);
            }
        }
    }

    pub fn draft_record(&self, result: &str) -> GameRecordDraft {
        GameRecordDraft {
            start_fen: self.start_pos.to_fen(),
            moves_uci: self.history.iter().map(|m| m.mv.to_uci()).collect(),
            result: result.to_string(),
            our_side: match self.our_side {
                Color::Red => "red".to_string(),
                Color::Black => "black".to_string(),
            },
        }
    }

    pub fn on_observation(&mut self, obs: &Observation, now_ms: u64) -> TrackerAction {
        if obs.quality.is_exposed_bad {
            self.last_follow_status = "exposed_bad";
            return TrackerAction::None;
        }

        // Initial sync path
        if !self.synced {
            let start = Position::start();
            if obs.mean_confidence >= 0.70 {
                if let Some((_mv, ply1_pos, fit)) = best_fit_one_ply(&start, obs) {
                    if fit >= 89 {
                        let our_side = self.effective_our_side(obs);
                        self.force_resync(ply1_pos.clone(), our_side, obs.orientation);
                        return TrackerAction::InitialSynced {
                            pos: ply1_pos,
                            our_side,
                            orientation: obs.orientation,
                            is_new_game: false,
                        };
                    }
                }
            }
            if is_likely_start_position(obs) {
                let our_side = self.effective_our_side(obs);
                self.force_resync(start.clone(), our_side, obs.orientation);
                return TrackerAction::InitialSynced {
                    pos: start,
                    our_side,
                    orientation: obs.orientation,
                    is_new_game: true,
                };
            }
            let init_side = self.effective_our_side(obs);
            let occ = obs.occupied_confidence(0.55);
            let clear_for_initial_sync = obs.visibility == BoardVisibility::Clear
                && !obs.quality.is_animating
                && obs.mean_confidence >= 0.80
                && occ.mean_conf >= 0.78
                && obs.low_conf_cells(0.60) <= 2;
            if clear_for_initial_sync {
                if let Some(pos) = obs.argmax_position(init_side) {
                    self.force_resync(pos, init_side, obs.orientation);
                    self.mark_stm_uncertain_if_unknown();
                    return TrackerAction::InitialSynced {
                        pos: self.confirmed.clone(),
                        our_side: init_side,
                        orientation: obs.orientation,
                        is_new_game: false,
                    };
                }
            }
            self.last_follow_status = if obs.visibility != BoardVisibility::Clear {
                "occluded"
            } else {
                "await_sync"
            };
            return TrackerAction::None;
        }

        // Post-action verification path: check if the landed board already matches
        // *before* gating on `is_animating` so capture/check highlights don't
        // block an already-landed move.
        if let Some(mut ver) = self.verifying.clone() {
            // If we haven't clicked yet (`click_done_ms.is_none()`) and the opponent's
            // last confirmed move actually caught a piece mid-slide, revise that move
            // before our stale decision clicks on the board.
            if ver.click_done_ms.is_none() && self.history.last().is_some_and(|m| !m.by_us) {
                if let Some(revised) = self.try_revise_last_move(obs, now_ms) {
                    return revised;
                }
            }

            // Many web clients answer instantly after our move. By the time a
            // (slow, ~2s) recognition frame arrives the board already shows TWO
            // plies — our move AND the opponent's reply. Accept that as a
            // successful verify: the first decoded move must still be exactly
            // the one we played, and any follow-up must be a legal opponent
            // reply. Otherwise `expected_pos` (our move only) never matches and
            // every real move is misreported as "回验超时".
            let verified_ok = if matches_position_argmax(&ver.expected_pos, obs)
                || verify_expected_or_instant_reply(
                    &self.confirmed,
                    ver.expected_mv,
                    &ver.expected_pos,
                    obs,
                )
                .is_some()
            {
                true
            } else {
                let decoded = decode_observation(&self.confirmed, obs, &self.decode_cfg);
                let one_ply_ok = matches!(
                    &decoded,
                    DecodeOutcome::Moves { moves, .. } if moves.as_slice() == [ver.expected_mv]
                );
                let two_ply_ok = match &decoded {
                    DecodeOutcome::Moves { moves, .. }
                        if moves.len() == 2 && moves[0] == ver.expected_mv =>
                    {
                        // Guard: the reply must actually be legal from expected_pos.
                        let mut p = ver.expected_pos.clone();
                        p.apply(moves[1]).is_ok()
                    }
                    _ => false,
                };
                one_ply_ok
                    || two_ply_ok
                    || matches_occluded_mate_move(
                        &self.confirmed,
                        ver.expected_mv,
                        &ver.expected_pos,
                        obs,
                        0.45,
                    )
            };

            if verified_ok {
                let was_capture = self.confirmed.get(ver.expected_mv.to).is_some();
                self.verifying = None;
                self.settle_until_ms = None;
                self.sustained_start = None;
                self.clear_unreachable_tracking();
                self.last_confirmed_was_capture = was_capture;
                self.last_confirmed_at_ms = Some(now_ms);
                self.pending_fuzzy_undo = None;
                let wxf = self
                    .confirmed
                    .format_wxf(ver.expected_mv)
                    .unwrap_or_else(|_| ver.expected_mv.to_uci());
                self.confirmed = ver.expected_pos.clone();
                self.push_history_bounded(TrackedMove {
                    mv: ver.expected_mv,
                    resulting: self.confirmed.clone(),
                    wxf: wxf.clone(),
                    ts_ms: now_ms,
                    by_us: true,
                    confidence: obs.mean_confidence,
                });
                let step = ConfirmedStep {
                    mv: ver.expected_mv,
                    wxf: wxf.clone(),
                    fen: self.confirmed.to_fen(),
                    by_us: true,
                    ply: self.history.len() as u32,
                };
                if let Some(ended) = self.check_game_ended(&[step]) {
                    self.last_follow_status = "confirmed";
                    return ended;
                }
                self.last_follow_status = "verified";
                return TrackerAction::VerifySucceeded {
                    mv: ver.expected_mv,
                    wxf,
                    pos: self.confirmed.clone(),
                    confidence: obs.mean_confidence,
                };
            }

            let verify_origin_ms = ver
                .click_done_ms
                .unwrap_or_else(|| ver.started_ms.saturating_add(ver.expected_act_delay_ms));
            if ver
                .click_done_ms
                .is_some_and(|done| obs.frame_ts_ms == 0 || obs.frame_ts_ms > done)
            {
                ver.post_click_obs_seen = true;
                if let Some(active) = self.verifying.as_mut() {
                    active.post_click_obs_seen = true;
                }
            }
            let elapsed_since_origin = now_ms.saturating_sub(verify_origin_ms);
            let verify_timed_out = elapsed_since_origin >= self.verify_timeout_ms;

            // Defer briefly on board animation/settle while within the verify timeout,
            // but never let continuous ambient animation stall verification indefinitely.
            if !verify_timed_out {
                if obs.quality.is_animating {
                    self.settle_until_ms =
                        Some(now_ms.saturating_add(self.animation_wait_ms.max(80)));
                    self.last_follow_status = "animating";
                    return TrackerAction::None;
                }
                if let Some(until) = self.settle_until_ms {
                    if now_ms < until && obs.mean_confidence < 0.70 {
                        self.last_follow_status = "settling";
                        return TrackerAction::None;
                    }
                    self.settle_until_ms = None;
                }
                if !obs.quality.is_animating
                    && obs.visibility == BoardVisibility::Clear
                    && !ver.target_only_tried
                    && ver.retry_count < MAX_VERIFY_RETRIES
                {
                    if let Some(done_ms) = ver.click_done_ms {
                        // Frame-timestamp causality guard: only trust a dropped second click if the
                        // observation was captured strictly after `click_done_ms + margin`, never from
                        // an in-flight pre-click/mid-click capture under a slow vision pipeline.
                        if obs.frame_ts_ms >= done_ms.saturating_add(POST_CLICK_FRAME_MARGIN_MS)
                            && now_ms.saturating_sub(done_ms) >= 900
                            && (obs.drifted_squares & Observation::square_bit(ver.expected_mv.from))
                                != 0
                        {
                            let origin_piece = self.confirmed.get(ver.expected_mv.from);
                            let origin_prob = obs.cells[ver.expected_mv.from.rank as usize]
                                [ver.expected_mv.from.file as usize]
                                .prob(origin_piece);
                            let origin_empty_prob = obs.cells[ver.expected_mv.from.rank as usize]
                                [ver.expected_mv.from.file as usize]
                                .prob(None);
                            let dest_has_mover = obs.cells[ver.expected_mv.to.rank as usize]
                                [ver.expected_mv.to.file as usize]
                                .prob(origin_piece)
                                > 0.30;
                            let piece_still_at_origin =
                                origin_prob > 0.45 || (!dest_has_mover && origin_empty_prob < 0.70);
                            if piece_still_at_origin && !dest_has_mover {
                                ver.retry_count = ver.retry_count.saturating_add(1);
                                ver.target_only_tried = true;
                                ver.started_ms = now_ms;
                                ver.expected_act_delay_ms = 1_500;
                                ver.click_done_ms = None;
                                ver.post_click_obs_seen = false;
                                ver.grace_until_ms = Some(now_ms);
                                self.verifying = Some(ver.clone());
                                self.last_follow_status = "verify_target_only";
                                return TrackerAction::VerifyCompleteTargetOnly {
                                    mv: ver.expected_mv,
                                };
                            }
                        }
                    }
                }
            }

            if verify_timed_out {
                // Explicit grace frame: when the timer first expires, don't
                // fail immediately. Give the slow capture pipeline one more
                // frame window to deliver the landed board. This absorbs the
                // common "frame arrives just after the deadline" case without
                // clicking again or resetting the timer (which previously
                // stretched failures to ~6s).
                match ver.grace_until_ms {
                    None => {
                        ver.grace_until_ms = Some(now_ms.saturating_add(self.verify_grace_ms));
                        self.verifying = Some(ver.clone());
                        self.last_follow_status = "verify_grace";
                        return TrackerAction::None;
                    }
                    Some(until) if now_ms < until => {
                        self.verifying = Some(ver);
                        self.last_follow_status = "verify_grace";
                        return TrackerAction::None;
                    }
                    Some(_) => {}
                }

                // Genuine failure (grace exhausted). Allow up to MAX_VERIFY_RETRIES
                // re-clicks when the piece has not moved to its destination (including
                // when selection glow partially depressed the origin probability).
                let origin_piece = self.confirmed.get(ver.expected_mv.from);
                let origin_prob = obs.cells[ver.expected_mv.from.rank as usize]
                    [ver.expected_mv.from.file as usize]
                    .prob(origin_piece);
                let origin_empty_prob = obs.cells[ver.expected_mv.from.rank as usize]
                    [ver.expected_mv.from.file as usize]
                    .prob(None);
                let dest_has_mover = obs.cells[ver.expected_mv.to.rank as usize]
                    [ver.expected_mv.to.file as usize]
                    .prob(origin_piece)
                    > 0.30;
                let piece_still_at_origin =
                    origin_prob > 0.45 || (!dest_has_mover && origin_empty_prob < 0.70);
                let from_selected =
                    (obs.drifted_squares & Observation::square_bit(ver.expected_mv.from)) != 0
                        || ((0.25..0.78).contains(&origin_prob) && origin_empty_prob < 0.50);

                if ver.retry_count < MAX_VERIFY_RETRIES && piece_still_at_origin {
                    ver.retry_count = ver.retry_count.saturating_add(1);
                    ver.started_ms = now_ms;
                    ver.expected_act_delay_ms = 1_500;
                    ver.click_done_ms = None;
                    ver.post_click_obs_seen = false;
                    // Last resort: no fresh grace window after a retry click,
                    // so a still-stuck retry times out directly.
                    ver.grace_until_ms = Some(now_ms);
                    if from_selected && !ver.target_only_tried && !dest_has_mover {
                        ver.target_only_tried = true;
                        self.verifying = Some(ver.clone());
                        self.last_follow_status = "verify_target_only";
                        return TrackerAction::VerifyCompleteTargetOnly {
                            mv: ver.expected_mv,
                        };
                    }
                    let prefer_drag = ver.retry_count >= 2 && !ver.drag_tried;
                    if prefer_drag {
                        ver.drag_tried = true;
                    }
                    self.verifying = Some(ver.clone());
                    self.last_follow_status = "verify_retry";
                    return TrackerAction::VerifyRetryClick {
                        mv: ver.expected_mv,
                        prefer_drag,
                    };
                }
                self.verifying = None;
                let dest_rejected_flash =
                    (obs.drifted_squares & Observation::square_bit(ver.expected_mv.to)) != 0;
                let dest_same_camp = origin_piece.is_some_and(|op| {
                    let dest_cell = &obs.cells[ver.expected_mv.to.rank as usize]
                        [ver.expected_mv.to.file as usize];
                    color_prob(dest_cell, op.color) >= 0.70
                });
                let likely_landed_low_conf =
                    !piece_still_at_origin && origin_empty_prob >= 0.70 && dest_same_camp;
                if piece_still_at_origin
                    && !likely_landed_low_conf
                    && (ver.target_only_tried || dest_rejected_flash)
                    && !dest_has_mover
                    && obs.visibility == BoardVisibility::Clear
                {
                    self.last_follow_status = "verify_rejected";
                    return TrackerAction::VerifyMoveRejected {
                        mv: ver.expected_mv,
                        reason: "外部客户端未接受着法（目标落点被拒绝或焦点被拦截）".to_string(),
                    };
                }
                self.last_follow_status = "verify_failed";
                return TrackerAction::VerifyFailed {
                    reason: "走棋回验超时，目标客户端盘面未按预期变化".to_string(),
                };
            }
            self.last_follow_status = "verifying";
            return TrackerAction::None;
        }
        self.settle_until_ms = None;

        // External "新开一局" must beat cell-fit: mid→start often has a legal 1-ply
        // that improves fit (e.g. retracting a cannon) and must not confirm as a move.
        // Use exact start-array argmax only — is_likely_start_position is too soft for
        // early opening (still ≥84 cells match start after 2–3 plies).
        if !is_start_board_fen(&self.confirmed.to_fen())
            && obs.mean_confidence >= 0.55
            && obs
                .argmax_position(self.confirmed.side_to_move)
                .is_some_and(|p| is_start_board_fen(&p.to_fen()))
        {
            return self.note_sustained_new_game(obs, now_ms);
        }

        // Ply-1 rematch ("再来一局" + instant opening move) must also beat weak 1-ply
        // retreats (e.g. fit 85) when `start + 1 ply` fits >= 89/90 cells cleanly.
        if let Some(action) = self.maybe_note_ply1_new_game(obs, now_ms) {
            let cur_one_ply_fit = best_fit_one_ply(&self.confirmed, obs)
                .map(|(_, _, fit)| fit)
                .unwrap_or(0);
            if cur_one_ply_fit <= 87 {
                return action;
            }
        }

        let unchanged_argmax = matches_position_argmax(&self.confirmed, obs);
        if unchanged_argmax {
            self.pending_opposite_stm = None;
        }

        // Primary Observe follow: confirm 1-ply by cell fit before NLL decode,
        // with an occluded-mate fallback when an endgame popup covers unrelated squares.
        if !unchanged_argmax && self.verifying.is_none() && obs.mean_confidence >= 0.45 {
            let mut one_ply = if obs.mean_confidence >= 0.62 && obs.drifted_cells < 8 {
                best_fit_one_ply(&self.confirmed, obs)
            } else {
                None
            };
            if one_ply.is_none()
                && self.stm_uncertain
                && obs.mean_confidence >= 0.80
                && obs.drifted_cells < 8
            {
                let mut flipped = self.confirmed.clone();
                flipped.side_to_move = flipped.side_to_move.opposite();
                if let Some((mv, resulting, fit)) = best_fit_one_ply(&flipped, obs) {
                    if fit >= 88 {
                        self.set_resynced_side_to_move(flipped.side_to_move);
                        self.stm_uncertain = false;
                        self.pending_opposite_stm = None;
                        one_ply = Some((mv, resulting, fit));
                    }
                }
            } else if one_ply.is_none()
                && !self.stm_uncertain
                && obs.visibility == BoardVisibility::Clear
                && obs.mean_confidence >= 0.85
                && obs.drifted_cells < 8
            {
                let mut flipped = self.confirmed.clone();
                flipped.side_to_move = flipped.side_to_move.opposite();
                if let Some((mv, resulting, fit)) = best_fit_one_ply(&flipped, obs) {
                    if fit >= 89 {
                        let fen = resulting.to_fen();
                        let (first_seen_ms, streak) = match &self.pending_opposite_stm {
                            Some((prev_fen, first_ms, prev_streak)) if prev_fen == &fen => {
                                (*first_ms, prev_streak.saturating_add(1))
                            }
                            _ => (now_ms, 1),
                        };
                        if streak >= 2 && now_ms.saturating_sub(first_seen_ms) >= 500 {
                            self.pending_opposite_stm = None;
                            self.set_resynced_side_to_move(flipped.side_to_move);
                            one_ply = Some((mv, resulting, fit));
                        } else {
                            self.pending_opposite_stm = Some((fen, first_seen_ms, streak));
                        }
                    } else {
                        self.pending_opposite_stm = None;
                    }
                } else {
                    self.pending_opposite_stm = None;
                }
            } else if one_ply.is_some() {
                self.pending_opposite_stm = None;
            }
            let matched = one_ply.or_else(|| {
                best_fit_occluded_mate(&self.confirmed, obs).map(|(mv, pos)| (mv, pos, 90))
            });
            if let Some((mv, resulting, fit)) = matched {
                let same = self
                    .pending
                    .as_ref()
                    .is_some_and(|p| p.moves.len() == 1 && p.resulting == resulting);
                if !same {
                    self.pending = Some(PendingCandidate {
                        moves: vec![mv],
                        resulting,
                        first_seen_ms: now_ms,
                        streak: 1,
                        worst_prob: 1.0,
                    });
                } else if let Some(p) = &mut self.pending {
                    p.streak = p.streak.saturating_add(1);
                }
                let in_post_capture_cooldown = self.last_confirmed_was_capture
                    && self
                        .last_confirmed_at_ms
                        .is_some_and(|t| now_ms.saturating_sub(t) < 900);
                let (required_streak, required_elapsed_ms) = if in_post_capture_cooldown {
                    if obs.visibility != BoardVisibility::Clear || fit < 89 {
                        (self.debounce_frames.max(3), 550)
                    } else {
                        (self.debounce_frames.max(2), 0)
                    }
                } else if obs.quality.is_animating || obs.visibility != BoardVisibility::Clear {
                    (self.debounce_frames.max(2), 0)
                } else {
                    (self.debounce_frames.max(1), 0)
                };
                let ready = self.pending.as_ref().is_some_and(|p| {
                    p.streak >= required_streak
                        && now_ms.saturating_sub(p.first_seen_ms) >= required_elapsed_ms
                });
                // Always respect debounce — single-frame high fit caused false
                // confirms during highlight / noise, then a corrective catch-up.
                if ready {
                    let accepted = self.pending.take().expect("checked");
                    self.sustained_start = None;
                    self.sustained_unreachable = None;
                    return self.confirm_pending_moves(accepted, obs, now_ms);
                }
                self.last_follow_status = "fit_pending";
                return TrackerAction::None;
            }
            if obs.drifted_cells < 8 {
                if let Some(revised) = self.try_revise_last_move(obs, now_ms) {
                    return revised;
                }
            }
        }

        // Normal legal-transition decode
        let decoded = decode_observation(&self.confirmed, obs, &self.decode_cfg);
        if matches!(
            decoded,
            DecodeOutcome::Unchanged | DecodeOutcome::Moves { .. }
        ) {
            self.clear_unreachable_tracking();
        }
        match decoded {
            DecodeOutcome::Unchanged => {
                if obs.orientation != self.orientation {
                    self.orientation = obs.orientation;
                    self.pending = None;
                    self.sustained_start = None;
                    self.sustained_unreachable = None;
                    self.last_follow_status = "flipped";
                    return TrackerAction::OrientationChanged {
                        orientation: obs.orientation,
                    };
                }
                // Keep a fitting 1-ply pending across brief "looks like old board" flicker.
                if let Some(p) = &self.pending {
                    if p.moves.len() == 1
                        && count_matching_cells(&p.resulting, obs)
                            > count_matching_cells(&self.confirmed, obs)
                    {
                        self.last_follow_status = "unchanged_hold";
                        return TrackerAction::None;
                    }
                }
                self.pending = None;
                self.sustained_start = None;
                self.sustained_unreachable = None;
                self.pending_fuzzy_undo = None;
                self.last_follow_status = "unchanged";
                TrackerAction::None
            }
            DecodeOutcome::Ambiguous => {
                if let Some(p) = &mut self.pending {
                    if p.moves.len() == 1
                        && count_matching_cells(&p.resulting, obs) >= 80
                        && obs.mean_confidence >= 0.62
                    {
                        p.streak = p.streak.saturating_add(1);
                        if p.streak >= self.debounce_frames {
                            let accepted = self.pending.take().expect("checked");
                            return self.confirm_pending_moves(accepted, obs, now_ms);
                        }
                        self.last_follow_status = "ambiguous_hold";
                        return TrackerAction::None;
                    }
                }
                self.pending = None;
                if let Some(pos) = obs.argmax_position(self.confirmed.side_to_move) {
                    if pos != self.confirmed && obs.mean_confidence >= 0.80 {
                        if is_start_board_fen(&pos.to_fen())
                            && !is_start_board_fen(&self.confirmed.to_fen())
                        {
                            return self.note_sustained_new_game(obs, now_ms);
                        }
                        if !is_start_board_fen(&pos.to_fen()) {
                            if let Some(action) = self.maybe_note_ply1_new_game(obs, now_ms) {
                                return action;
                            }
                            return self.note_sustained_foreign(obs, now_ms, pos);
                        }
                    }
                }
                if let Some(action) = self.note_sustained_unreachable(obs, now_ms) {
                    return action;
                }
                self.sustained_start = None;
                self.last_follow_status = if !matches!(obs.visibility, BoardVisibility::Clear)
                    || obs.low_conf_cells(0.60) >= 6
                {
                    "occluded"
                } else {
                    "ambiguous"
                };
                TrackerAction::None
            }
            DecodeOutcome::Moves {
                moves,
                resulting,
                worst_cell_prob,
                ..
            } => {
                // Client "新开一局" often decodes as a multi-ply takeback to the start
                // array. Prefer NewGame over confirming reverse moves.
                if is_start_board_fen(&resulting.to_fen())
                    && !is_start_board_fen(&self.confirmed.to_fen())
                    && (is_likely_start_position(obs) || obs.mean_confidence >= 0.80)
                {
                    self.pending = None;
                    return self.note_sustained_new_game(obs, now_ms);
                }

                // Multi-ply bridges must fit the observation tightly. A weak 2-ply
                // path (other match that partially overlaps) must not confirm or
                // wipe — sustain foreign/new-game via argmax instead.
                if moves.len() >= 2 {
                    let mv_fit = count_matching_cells(&resulting, obs);
                    if let Some(ax) = obs.argmax_position(self.confirmed.side_to_move) {
                        let ax_fit = count_matching_cells(&ax, obs);
                        let prefer_jump = obs.mean_confidence >= 0.85
                            && ax != self.confirmed
                            && ax != resulting
                            && ax_fit >= 86
                            && ax_fit > mv_fit + 4;
                        let weak_bridge = mv_fit < 88;
                        if prefer_jump || weak_bridge {
                            self.pending = None;
                            if is_start_board_fen(&ax.to_fen()) {
                                return self.note_sustained_new_game(obs, now_ms);
                            }
                            if let Some(action) = self.maybe_note_ply1_new_game(obs, now_ms) {
                                return action;
                            }
                            return self.note_sustained_foreign(obs, now_ms, ax);
                        }
                    } else if mv_fit < 88 {
                        self.pending = None;
                        self.last_follow_status = "weak_multiply";
                        return TrackerAction::None;
                    }
                }

                self.sustained_start = None;
                // Keep foreign-board sustain across dubious multi-ply candidates so a
                // brief Moves decode does not reset an in-progress table switch.
                if moves.len() < 2 {
                    self.sustained_unreachable = None;
                }

                let is_same_pending = self
                    .pending
                    .as_ref()
                    .is_some_and(|p| p.moves == moves && p.resulting == resulting);
                if !is_same_pending {
                    self.pending = Some(PendingCandidate {
                        moves,
                        resulting,
                        first_seen_ms: now_ms,
                        streak: 1,
                        worst_prob: worst_cell_prob,
                    });
                } else if let Some(p) = &mut self.pending {
                    p.streak += 1;
                    p.worst_prob = p.worst_prob.min(worst_cell_prob);
                }

                let ready = self.pending.as_ref().is_some_and(|p| {
                    // Single ply: no mintime gate — real lag was waiting for 2-ply.
                    let mintime = if p.moves.len() == 1 {
                        0
                    } else {
                        self.mintime_ms
                    };
                    p.streak >= self.debounce_frames
                        && now_ms.saturating_sub(p.first_seen_ms) >= mintime
                });
                if !ready {
                    self.last_follow_status = "pending";
                    return TrackerAction::None;
                }

                let accepted = self.pending.take().expect("checked");
                self.confirm_pending_moves(accepted, obs, now_ms)
            }
            DecodeOutcome::Unreachable {
                argmax_pos,
                mean_conf,
            } => {
                if let Some(p) = &mut self.pending {
                    if p.moves.len() == 1 && count_matching_cells(&p.resulting, obs) >= 80 {
                        p.streak = p.streak.saturating_add(1);
                        if p.streak >= self.debounce_frames {
                            let accepted = self.pending.take().expect("checked");
                            return self.confirm_pending_moves(accepted, obs, now_ms);
                        }
                        self.last_follow_status = "unreachable_hold";
                        return TrackerAction::None;
                    }
                }
                self.pending = None;

                // 1) Exact partial takeback against history (`undo_idx > 0`, not the start array)
                //    must beat `is_likely_start_position`, because ply 1–3 boards still match
                //    >= 84/90 cells of the starting array.
                if let Some((undo_idx, pos)) = self.match_history_undo(obs) {
                    if undo_idx > 0 && !is_start_board_fen(&pos.to_fen()) {
                        self.history.truncate(undo_idx);
                        self.confirmed = pos.clone();
                        self.orientation = obs.orientation;
                        self.sustained_start = None;
                        self.sustained_unreachable = None;
                        self.last_confirmed_was_capture = false;
                        self.last_confirmed_at_ms = None;
                        self.pending_fuzzy_undo = None;
                        self.clear_unreachable_tracking();
                        self.last_follow_status = "undo";
                        return TrackerAction::UndoDetected {
                            to_ply: undo_idx,
                            pos,
                        };
                    }
                }

                // 2) New game that already played ply 1 (e.g. opponent insta-moved after rematch):
                //    Must run before soft `is_likely_start_position` (>= 84), because ply-1 still
                //    matches 88/90 cells of startpos while requiring fit >= 89 against start+1-ply.
                if let Some(action) = self.maybe_note_ply1_new_game(obs, now_ms) {
                    return action;
                }

                // 3) External client reset to a new game (start array) — before ply-0 undo.
                // Full rewind to the start array looks like undo-to-ply-0, but after a
                // finished game the client "新开一局" must auto-switch (and mid-game
                // vision resync clears history, so undo would not fire anyway).
                let already_on_start = is_start_board_fen(&self.confirmed.to_fen());
                let looks_like_start = is_likely_start_position(obs)
                    || argmax_pos
                        .as_ref()
                        .is_some_and(|p| is_start_board_fen(&p.to_fen()) && mean_conf >= 0.55);
                if looks_like_start && !already_on_start {
                    return self.note_sustained_new_game(obs, now_ms);
                }

                // 4) Check takeback / undo against history (fallback when already on start)
                if let Some((undo_idx, pos)) = self.match_history_undo(obs) {
                    self.history.truncate(undo_idx);
                    self.confirmed = pos.clone();
                    self.orientation = obs.orientation;
                    self.sustained_start = None;
                    self.sustained_unreachable = None;
                    self.last_confirmed_was_capture = false;
                    self.last_confirmed_at_ms = None;
                    self.pending_fuzzy_undo = None;
                    self.clear_unreachable_tracking();
                    self.last_follow_status = "undo";
                    return TrackerAction::UndoDetected {
                        to_ply: undo_idx,
                        pos,
                    };
                }

                // 4b) Tolerate 1..=2 unrelated low-confidence corner cells when reverting
                //     a single misconfirmed ply across two consecutive clear frames.
                match self.check_fuzzy_last_ply_undo(obs) {
                    FuzzyUndo::Matched(undo_idx, pos) => {
                        self.history.truncate(undo_idx);
                        self.confirmed = pos.clone();
                        self.orientation = obs.orientation;
                        self.sustained_start = None;
                        self.sustained_unreachable = None;
                        self.last_confirmed_was_capture = false;
                        self.last_confirmed_at_ms = None;
                        self.clear_unreachable_tracking();
                        self.last_follow_status = "undo";
                        return TrackerAction::UndoDetected {
                            to_ply: undo_idx,
                            pos,
                        };
                    }
                    FuzzyUndo::Pending => {
                        self.last_follow_status = "undo_pending";
                        return TrackerAction::None;
                    }
                    FuzzyUndo::None => {}
                }

                // 4) Sustained foreign board (other match / seek) → auto jump.
                // Require a longer sustain so fast multi-ply catch-up gaps do not wipe
                // the local tree; true table switches still resolve within ~1–1.5s.
                if let Some(pos) = argmax_pos {
                    if mean_conf >= 0.75 && !is_start_board_fen(&pos.to_fen()) {
                        return self.note_sustained_foreign(obs, now_ms, pos);
                    }
                }
                if let Some(action) = self.note_sustained_unreachable(obs, now_ms) {
                    return action;
                }
                self.last_follow_status = if !matches!(obs.visibility, BoardVisibility::Clear)
                    || obs.low_conf_cells(0.60) >= 6
                {
                    "occluded"
                } else {
                    "unreachable"
                };
                TrackerAction::None
            }
        }
    }

    /// Last-resort recovery for a board that stays unreachable from `confirmed`.
    /// Uses the observed argmax board directly (no legal-transition requirement),
    /// so dropped frames / a manual client move can be caught up. Bounded by
    /// `UNREACHABLE_RESYNC_MS` to avoid wiping the game tree on a transient blip.
    fn note_sustained_unreachable(
        &mut self,
        obs: &Observation,
        now_ms: u64,
    ) -> Option<TrackerAction> {
        if !matches!(obs.visibility, BoardVisibility::Clear) || obs.low_conf_cells(0.60) >= 6 {
            self.unreachable_since_ms = None;
            self.unreachable_candidate = None;
            return None;
        }
        let since = *self.unreachable_since_ms.get_or_insert(now_ms);
        if now_ms.saturating_sub(since) < UNREACHABLE_RESYNC_MS {
            self.unreachable_candidate = None;
            return None;
        }
        let Some(pos) = obs.argmax_position(self.confirmed.side_to_move) else {
            self.unreachable_candidate = None;
            return None;
        };
        if pos == self.confirmed || obs.mean_confidence < 0.70 {
            self.unreachable_candidate = None;
            return None;
        }
        let fen = pos.to_fen();
        let streak = match &self.unreachable_candidate {
            Some((prev_fen, count)) if prev_fen == &fen => count.saturating_add(1),
            _ => 1,
        };
        if streak < 2 {
            self.unreachable_candidate = Some((fen, streak));
            return None;
        }
        let prev_game = self.draft_record("*");
        let our_side = if self.synced {
            self.our_side
        } else {
            self.effective_our_side(obs)
        };
        self.force_resync(pos, our_side, obs.orientation);
        self.mark_stm_uncertain_if_unknown();
        self.last_follow_status = "unreachable_resync";
        Some(TrackerAction::UnreachableResync {
            pos: self.confirmed.clone(),
            our_side,
            prev_game,
        })
    }

    fn note_sustained_foreign(
        &mut self,
        obs: &Observation,
        now_ms: u64,
        pos: Position,
    ) -> TrackerAction {
        if !matches!(obs.visibility, BoardVisibility::Clear) || obs.low_conf_cells(0.60) >= 6 {
            self.sustained_unreachable = None;
            self.unreachable_since_ms = None;
            self.unreachable_candidate = None;
            self.last_follow_status = "occluded";
            return TrackerAction::None;
        }

        let dist = board_hamming_distance(&self.confirmed, &pos);
        // Never treat 1..=3 cell noise as a foreign board or mid-game jump.
        if dist < 4 {
            self.sustained_unreachable = None;
            self.last_follow_status = "noise_guard";
            return TrackerAction::None;
        }

        let conf_counts = material_counts(&self.confirmed);
        let pos_counts = material_counts(&pos);
        let material_conserved = (1..15).all(|i| pos_counts[i] <= conf_counts[i]);

        let is_in_game_catchup = dist < 10 && material_conserved && obs.mean_confidence >= 0.85;
        // Pieces reappearing (!material_conserved) across >= 4 cells with high clarity
        // cannot be a legal forward move — treat as a new game / table switch / undo.
        let is_material_jump = dist < 10 && !material_conserved && obs.mean_confidence >= 0.82;
        if dist < 10 && !is_in_game_catchup && !is_material_jump {
            self.sustained_unreachable = None;
            self.last_follow_status = "material_mismatch";
            return TrackerAction::None;
        }

        let fen = pos.to_fen();
        let same = self
            .sustained_unreachable
            .as_ref()
            .is_some_and(|s| s.fen == fen);
        if !same {
            self.sustained_unreachable = Some(SustainedCandidate {
                fen: fen.clone(),
                first_seen_ms: now_ms,
                streak: 1,
            });
        } else if let Some(s) = &mut self.sustained_unreachable {
            s.streak += 1;
        }

        let ready = self.sustained_unreachable.as_ref().is_some_and(|s| {
            let elapsed = now_ms.saturating_sub(s.first_seen_ms);
            if is_in_game_catchup {
                s.streak >= 3 && elapsed >= 1_200
            } else if is_material_jump {
                s.streak >= 3 && elapsed >= 1_500
            } else {
                // True foreign table switch: require >= 10 cells changed and sustained clarity.
                s.streak >= 3 && elapsed >= 1_500
            }
        });
        if ready {
            let cand = self.sustained_unreachable.take().expect("checked");
            let jump_pos = Position::from_fen(&cand.fen).unwrap_or(pos);
            let prev_game = self.draft_record("*");
            // Keep calibrated our_side after sync; orientation alone is a weak
            // proxy and would flip AutoPlay allegiance on table switches.
            let our_side = if self.synced {
                self.our_side
            } else {
                self.effective_our_side(obs)
            };
            self.force_resync(jump_pos, our_side, obs.orientation);
            self.mark_stm_uncertain_if_unknown();
            if is_in_game_catchup {
                self.last_follow_status = "in_game_catchup";
                return TrackerAction::UnreachableResync {
                    pos: self.confirmed.clone(),
                    our_side,
                    prev_game,
                };
            }
            self.last_follow_status = "board_jump";
            return TrackerAction::ForeignBoardDetected {
                pos: self.confirmed.clone(),
                our_side,
                prev_game,
            };
        }
        self.last_follow_status = "unreachable";
        TrackerAction::None
    }

    fn maybe_note_ply1_new_game(
        &mut self,
        obs: &Observation,
        now_ms: u64,
    ) -> Option<TrackerAction> {
        if !(self.history.len() >= 3 || self.confirmed.legal_moves().is_empty()) {
            return None;
        }
        if !matches!(obs.visibility, BoardVisibility::Clear) || obs.mean_confidence < 0.80 {
            return None;
        }
        let start = Position::start();
        let (mv, next_pos, fit) = best_fit_one_ply(&start, obs)?;
        if fit < 89 || next_pos == self.confirmed {
            return None;
        }
        if board_hamming_distance(&self.confirmed, &next_pos) < 3
            && !self.confirmed.legal_moves().is_empty()
        {
            return None;
        }
        Some(self.note_sustained_new_game_ply1(obs, start, mv, next_pos, now_ms))
    }

    fn note_sustained_new_game(&mut self, obs: &Observation, now_ms: u64) -> TrackerAction {
        if obs.quality.is_animating || obs.visibility != BoardVisibility::Clear {
            self.last_follow_status = "new_game_pending";
            return TrackerAction::None;
        }
        let start = Position::start();
        let fen = start.to_fen();
        let same = self.sustained_start.as_ref().is_some_and(|s| s.fen == fen);
        if !same {
            self.sustained_start = Some(SustainedCandidate {
                fen,
                first_seen_ms: now_ms,
                streak: 1,
            });
        } else if let Some(s) = &mut self.sustained_start {
            s.streak += 1;
        }
        let ready = self.sustained_start.as_ref().is_some_and(|s| {
            let elapsed = now_ms.saturating_sub(s.first_seen_ms);
            // Never confirm new-game on a single frame — rapid play / animation
            // leftovers must not wipe the local mainline.
            (obs.mean_confidence >= 0.85 && s.streak >= 2 && elapsed >= 450)
                || (s.streak >= 3 && elapsed >= 700)
        });
        if ready {
            let prev_game = self.draft_record("*");
            let our_side = self.effective_our_side(obs);
            self.force_resync(start.clone(), our_side, obs.orientation);
            self.last_follow_status = "new_game";
            return TrackerAction::NewGameDetected {
                pos: start,
                our_side,
                prev_game,
            };
        }
        self.last_follow_status = "new_game_pending";
        TrackerAction::None
    }

    fn note_sustained_new_game_ply1(
        &mut self,
        obs: &Observation,
        start_pos: Position,
        mv: Move,
        next_pos: Position,
        now_ms: u64,
    ) -> TrackerAction {
        let fen = next_pos.to_fen();
        let same = self.sustained_start.as_ref().is_some_and(|s| s.fen == fen);
        if !same {
            self.sustained_start = Some(SustainedCandidate {
                fen: fen.clone(),
                first_seen_ms: now_ms,
                streak: 1,
            });
        } else if let Some(s) = &mut self.sustained_start {
            s.streak += 1;
        }
        let ready = self.sustained_start.as_ref().is_some_and(|s| {
            let elapsed = now_ms.saturating_sub(s.first_seen_ms);
            (obs.mean_confidence >= 0.85 && s.streak >= 2 && elapsed >= 450)
                || (s.streak >= 3 && elapsed >= 700)
        });
        if ready {
            let prev_game = self.draft_record("*");
            let our_side = self.effective_our_side(obs);
            let step_by_us = start_pos.side_to_move == our_side;
            let wxf = start_pos.format_wxf(mv).unwrap_or_else(|_| mv.to_uci());
            self.force_resync(start_pos.clone(), our_side, obs.orientation);
            self.push_history_bounded(TrackedMove {
                mv,
                resulting: next_pos.clone(),
                wxf: wxf.clone(),
                ts_ms: now_ms,
                by_us: step_by_us,
                confidence: obs.mean_confidence,
            });
            self.confirmed = next_pos.clone();
            self.last_follow_status = "new_game_ply1";
            return TrackerAction::NewGameWithOpeningMove {
                step: ConfirmedStep {
                    mv,
                    wxf,
                    fen,
                    by_us: step_by_us,
                    ply: 1,
                },
                pos: next_pos,
                our_side,
                prev_game,
            };
        }
        self.last_follow_status = "new_game_pending";
        TrackerAction::None
    }

    fn confirm_pending_moves(
        &mut self,
        accepted: PendingCandidate,
        obs: &Observation,
        now_ms: u64,
    ) -> TrackerAction {
        self.clear_unreachable_tracking();
        self.stm_uncertain = false;
        self.orientation = obs.orientation;
        self.last_follow_status = "confirmed";
        let mut steps = Vec::with_capacity(accepted.moves.len());
        let mut cur = self.confirmed.clone();
        let mut all_by_us = true;
        let mut last_was_capture = false;
        for mv in accepted.moves {
            let mover = cur.side_to_move;
            let step_by_us = mover == self.our_side;
            if !step_by_us {
                all_by_us = false;
            }
            last_was_capture = cur.get(mv.to).is_some();
            let wxf = cur.format_wxf(mv).unwrap_or_else(|_| mv.to_uci());
            if cur.apply(mv).is_err() {
                return TrackerAction::None;
            }
            let step_fen = cur.to_fen();
            self.push_history_bounded(TrackedMove {
                mv,
                resulting: cur.clone(),
                wxf: wxf.clone(),
                ts_ms: now_ms,
                by_us: step_by_us,
                confidence: obs.mean_confidence,
            });
            steps.push(ConfirmedStep {
                mv,
                wxf,
                fen: step_fen,
                by_us: step_by_us,
                ply: self.history.len() as u32,
            });
        }
        self.confirmed = cur;
        self.last_confirmed_was_capture = last_was_capture;
        self.last_confirmed_at_ms = Some(now_ms);
        self.pending_fuzzy_undo = None;

        if let Some(ended) = self.check_game_ended(&steps) {
            return ended;
        }

        TrackerAction::MovesConfirmed {
            steps,
            pos: self.confirmed.clone(),
            by_us: all_by_us,
            confidence: obs.mean_confidence,
        }
    }

    fn push_history_bounded(&mut self, entry: TrackedMove) {
        const MAX_HISTORY_PLIES: usize = 1000;
        if self.history.len() >= MAX_HISTORY_PLIES {
            let excess = self.history.len() - MAX_HISTORY_PLIES + 1;
            if let Some(new_anchor) = self.history.get(excess - 1) {
                self.start_pos = new_anchor.resulting.clone();
            }
            self.history.drain(..excess);
        }
        self.history.push(entry);
    }

    /// Build a guaranteed-legal `(start_fen, moves_uci)` pair for the UCI engine
    /// that replays cleanly to `self.confirmed`.
    ///
    /// Normally returns `(self.start_pos, self.history)`. If a mid-game turn flip
    /// (e.g. `pending_opposite_stm`) or history discontinuity makes an earlier move
    /// illegal when replayed from `start_pos`, automatically anchors at the longest
    /// valid contiguous suffix ending at `self.confirmed` (falling back to bare
    /// `(self.confirmed.to_fen(), vec![])` if the final transition itself is broken).
    /// This prevents a corrupted UCI `position fen ... moves ...` chain from leaving
    /// the engine stuck searching a stale board.
    pub fn engine_position_history(&self) -> (String, Vec<String>) {
        if self.history.is_empty() {
            return (self.confirmed.to_fen(), Vec::new());
        }
        let same_state = |a: &Position, b: &Position| -> bool {
            if a.side_to_move != b.side_to_move {
                return false;
            }
            for rank in 0..xq_rules::RANKS {
                for file in 0..xq_rules::FILES {
                    if let Some(sq) = xq_rules::Square::new(file, rank) {
                        if a.get(sq) != b.get(sq) {
                            return false;
                        }
                    }
                }
            }
            true
        };
        if !self
            .history
            .last()
            .is_some_and(|last| same_state(&last.resulting, &self.confirmed))
        {
            return (self.confirmed.to_fen(), Vec::new());
        }
        let mut suffix_start = 0usize;
        for i in (0..self.history.len()).rev() {
            let prev = if i == 0 {
                &self.start_pos
            } else {
                &self.history[i - 1].resulting
            };
            let mut next = prev.clone();
            if next.apply(self.history[i].mv).is_err()
                || !same_state(&next, &self.history[i].resulting)
            {
                suffix_start = i + 1;
                break;
            }
        }
        if suffix_start >= self.history.len() {
            return (self.confirmed.to_fen(), Vec::new());
        }
        let anchor = if suffix_start == 0 {
            &self.start_pos
        } else {
            &self.history[suffix_start - 1].resulting
        };
        let moves = self.history[suffix_start..]
            .iter()
            .map(|m| m.mv.to_uci())
            .collect();
        (anchor.to_fen(), moves)
    }

    /// Count how many times the position reached by playing `mv` from `self.confirmed`
    /// has occurred across `self.start_pos` and `self.history` (plus 1 for the new position).
    /// Returns `0` if `mv` is illegal in `self.confirmed`.
    pub fn repetition_count_after(&self, mv: Move) -> usize {
        let mut next = self.confirmed.clone();
        if next.apply(mv).is_err() {
            return 0;
        }
        let same_pos = |a: &Position, b: &Position| -> bool {
            if a.side_to_move != b.side_to_move {
                return false;
            }
            for rank in 0..xq_rules::RANKS {
                for file in 0..xq_rules::FILES {
                    if let Some(sq) = xq_rules::Square::new(file, rank) {
                        if a.get(sq) != b.get(sq) {
                            return false;
                        }
                    }
                }
            }
            true
        };
        let mut count = 1usize; // the new position itself
        if same_pos(&self.start_pos, &next) {
            count += 1;
        }
        for step in &self.history {
            if same_pos(&step.resulting, &next) {
                count += 1;
            }
        }
        count
    }

    fn check_game_ended(&self, steps: &[ConfirmedStep]) -> Option<TrackerAction> {
        if self.confirmed.legal_moves().is_empty() {
            let result = if self.confirmed.side_to_move == Color::Red {
                "0-1"
            } else {
                "1-0"
            };
            return Some(TrackerAction::GameEnded {
                steps: steps.to_vec(),
                result: result.to_string(),
                reason: "无合法着法（绝杀或困毙）".to_string(),
                game: self.draft_record(result),
            });
        }
        let mv_list: Vec<Move> = self.history.iter().map(|m| m.mv).collect();
        if let Ok(draw_status) = adjudicate_history(&self.start_pos, &mv_list) {
            // Do NOT end the Link session on 3-fold repetition: Chinese Xiangqi
            // adjudicates perpetual check/chase rather than auto-drawing, so the
            // external platform often remains live. Ending here both stalls autoplay
            // prematurely and repeatedly emits GameOver on subsequent moves.
            if draw_status.is_draw_by_60_moves {
                return Some(TrackerAction::GameEnded {
                    steps: steps.to_vec(),
                    result: "1/2-1/2".to_string(),
                    reason: "自然限着 60 回合判和".to_string(),
                    game: self.draft_record("1/2-1/2"),
                });
            }
        }
        None
    }

    fn match_history_undo(&self, obs: &Observation) -> Option<(usize, Position)> {
        if self.history.is_empty() {
            return None;
        }
        for i in (0..self.history.len()).rev() {
            let candidate_pos = if i == 0 {
                &self.start_pos
            } else {
                &self.history[i - 1].resulting
            };
            if matches_position_argmax(candidate_pos, obs) {
                return Some((i, candidate_pos.clone()));
            }
        }
        None
    }

    fn check_fuzzy_last_ply_undo(&mut self, obs: &Observation) -> FuzzyUndo {
        if self.history.is_empty()
            || obs.visibility != BoardVisibility::Clear
            || obs.mean_confidence < 0.80
        {
            self.pending_fuzzy_undo = None;
            return FuzzyUndo::None;
        }
        let undo_idx = self.history.len() - 1;
        let last_mv = self.history[undo_idx].mv;
        let prev_pos = if undo_idx == 0 {
            &self.start_pos
        } else {
            &self.history[undo_idx - 1].resulting
        };
        let from_obs = obs.cells[last_mv.from.rank as usize][last_mv.from.file as usize]
            .argmax()
            .0;
        let to_obs = obs.cells[last_mv.to.rank as usize][last_mv.to.file as usize]
            .argmax()
            .0;
        let from_expected = CellClass::from_piece(prev_pos.get(last_mv.from));
        let to_expected = CellClass::from_piece(prev_pos.get(last_mv.to));
        if from_obs != from_expected || to_obs != to_expected {
            self.pending_fuzzy_undo = None;
            return FuzzyUndo::None;
        }
        let prev_fit = count_matching_cells(prev_pos, obs);
        let conf_fit = count_matching_cells(&self.confirmed, obs);
        if prev_fit < 88 || prev_fit < conf_fit + 2 {
            self.pending_fuzzy_undo = None;
            return FuzzyUndo::None;
        }
        let streak = match self.pending_fuzzy_undo {
            Some((idx, s)) if idx == undo_idx => s.saturating_add(1),
            _ => 1,
        };
        if streak >= 2 {
            self.pending_fuzzy_undo = None;
            return FuzzyUndo::Matched(undo_idx, prev_pos.clone());
        }
        self.pending_fuzzy_undo = Some((undo_idx, streak));
        FuzzyUndo::Pending
    }

    fn try_revise_last_move(&mut self, obs: &Observation, now_ms: u64) -> Option<TrackerAction> {
        if self.history.is_empty() || obs.mean_confidence < 0.70 {
            return None;
        }
        let base_fit = count_matching_cells(&self.confirmed, obs);
        if base_fit > 88 {
            return None;
        }
        let last_idx = self.history.len() - 1;
        let last_mv = self.history[last_idx].mv;
        let last_by_us = self.history[last_idx].by_us;
        let prev_pos = if last_idx == 0 {
            self.start_pos.clone()
        } else {
            self.history[last_idx - 1].resulting.clone()
        };

        let mut best: Option<(Move, Position, usize)> = None;
        let mut tied = false;
        for mv in prev_pos.legal_moves() {
            if mv.from != last_mv.from || mv.to == last_mv.to {
                continue;
            }
            let mut next = prev_pos.clone();
            if next.apply(mv).is_err() {
                continue;
            }
            let fit = count_matching_cells(&next, obs);
            if fit < 89 || fit < base_fit + 2 {
                continue;
            }
            match &best {
                None => {
                    best = Some((mv, next, fit));
                    tied = false;
                }
                Some((_, _, best_fit)) if fit > *best_fit => {
                    best = Some((mv, next, fit));
                    tied = false;
                }
                Some((_, _, best_fit)) if fit == *best_fit => {
                    tied = true;
                }
                _ => {}
            }
        }
        if tied {
            return None;
        }
        let (real_mv, real_pos, _) = best?;
        let wxf = prev_pos
            .format_wxf(real_mv)
            .unwrap_or_else(|_| real_mv.to_uci());
        let fen = real_pos.to_fen();
        let ply = (last_idx + 1) as u32;
        self.history[last_idx] = TrackedMove {
            mv: real_mv,
            resulting: real_pos.clone(),
            wxf: wxf.clone(),
            ts_ms: now_ms,
            by_us: last_by_us,
            confidence: obs.mean_confidence,
        };
        self.confirmed = real_pos.clone();
        self.orientation = obs.orientation;
        self.verifying = None;
        self.pending = None;
        self.settle_until_ms = None;
        self.clear_unreachable_tracking();
        self.last_follow_status = "revised";
        Some(TrackerAction::LastMoveRevised {
            to_ply: last_idx,
            step: ConfirmedStep {
                mv: real_mv,
                wxf,
                fen,
                by_us: last_by_us,
                ply,
            },
            pos: real_pos,
            confidence: obs.mean_confidence,
        })
    }

    /// Reconcile a user-triggered vision reidentify against an already-tracked game
    /// without wiping move history or overwriting confirmed piece identities when the
    /// live frame still matches occupancy/camp distribution or sits 1-2 legal plies ahead.
    pub fn try_soft_reconcile(&mut self, obs: &Observation, now_ms: u64) -> Option<TrackerAction> {
        if !self.synced || self.history.is_empty() || obs.orientation != self.orientation {
            return None;
        }
        let raw_fen = obs
            .argmax_position_unchecked(self.confirmed.side_to_move)
            .to_fen();
        if is_start_board_fen(&raw_fen) && !is_start_board_fen(&self.confirmed.to_fen()) {
            return None;
        }

        let mut occ_color_matches = 0usize;
        for rank in 0..xq_rules::RANKS {
            for file in 0..xq_rules::FILES {
                let sq = xq_rules::Square::new(file, rank).expect("valid");
                let cell = &obs.cells[rank as usize][file as usize];
                let ok = match self.confirmed.get(sq) {
                    None => cell.argmax().0 == xq_link_vision::CellClass::Empty,
                    Some(p) => {
                        color_prob(cell, p.color) >= 0.70
                            || cell.argmax().0.color() == Some(p.color)
                    }
                };
                if ok {
                    occ_color_matches += 1;
                }
            }
        }
        if occ_color_matches >= 89 {
            self.verifying = None;
            self.pending = None;
            self.settle_until_ms = None;
            self.sustained_start = None;
            self.sustained_unreachable = None;
            self.clear_unreachable_tracking();
            self.last_follow_status = "reconciled";
            return Some(TrackerAction::None);
        }

        if let DecodeOutcome::Moves {
            moves,
            resulting,
            worst_cell_prob,
            ..
        } = decode_observation(&self.confirmed, obs, &self.decode_cfg)
        {
            if count_matching_cells(&resulting, obs) >= 87 {
                self.verifying = None;
                self.settle_until_ms = None;
                self.sustained_start = None;
                self.sustained_unreachable = None;
                return Some(self.confirm_pending_moves(
                    PendingCandidate {
                        moves,
                        resulting,
                        first_seen_ms: now_ms,
                        streak: self.debounce_frames,
                        worst_prob: worst_cell_prob,
                    },
                    obs,
                    now_ms,
                ));
            }
        }

        None
    }
}
