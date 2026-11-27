use xq_link_vision::{Observation, Orientation};
use xq_rules::{adjudicate_history, Color, Move, Position};

use crate::decode::{
    best_fit_one_ply, count_matching_cells, decode_observation, infer_our_side,
    is_likely_start_position, is_start_board_fen, matches_position_argmax, DecodeConfig,
    DecodeOutcome,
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
    pub retried: bool,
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
    UndoDetected {
        to_ply: usize,
        pos: Position,
    },
    NewGameDetected {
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
    VerifyRetryClick {
        mv: Move,
    },
    VerifyFailed {
        reason: String,
    },
    GameEnded {
        result: String,
        reason: String,
        game: GameRecordDraft,
    },
}

pub struct GameTracker {
    pub decode_cfg: DecodeConfig,
    pub debounce_frames: u32,
    pub mintime_ms: u64,
    pub animation_wait_ms: u64,
    pub verify_timeout_ms: u64,
    pub synced: bool,
    pub start_pos: Position,
    pub confirmed: Position,
    pub our_side: Color,
    pub orientation: Orientation,
    pub history: Vec<TrackedMove>,
    /// Latest observe path label for diagnostics UI (snake_case token).
    pub last_follow_status: &'static str,
    pending: Option<PendingCandidate>,
    sustained_start: Option<SustainedCandidate>,
    sustained_unreachable: Option<SustainedCandidate>,
    settle_until_ms: Option<u64>,
    pub verifying: Option<VerifyState>,
}

impl GameTracker {
    pub fn new(debounce_frames: u32, mintime_ms: u64) -> Self {
        Self {
            decode_cfg: DecodeConfig::default(),
            debounce_frames: debounce_frames.max(1),
            mintime_ms,
            animation_wait_ms: 240,
            verify_timeout_ms: 1500,
            synced: false,
            start_pos: Position::start(),
            confirmed: Position::start(),
            our_side: Color::Red,
            orientation: Orientation::RedBottom,
            history: Vec::new(),
            last_follow_status: "idle",
            pending: None,
            sustained_start: None,
            sustained_unreachable: None,
            settle_until_ms: None,
            verifying: None,
        }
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
        self.verifying = None;
        self.last_follow_status = "idle";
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
        self.verifying = None;
        self.last_follow_status = "synced";
    }

    pub fn start_verify(&mut self, mv: Move, now_ms: u64) -> Result<(), String> {
        let mut expected = self.confirmed.clone();
        expected.apply(mv)?;
        self.verifying = Some(VerifyState {
            expected_mv: mv,
            expected_pos: expected,
            started_ms: now_ms,
            retried: false,
        });
        Ok(())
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
        // Observe follow: ignore pixel-motion / highlight fade entirely. External
        // clients keep animating for seconds; gating on is_animating made every ply
        // wait for chrome to finish (or until a 2-ply catch-up). Mid-flight boards
        // still fail decode as Ambiguous/Unreachable; landed pieces confirm via
        // soft 1-ply. AutoPlay verify alone still requires a calm frame.
        if obs.quality.is_animating && self.verifying.is_some() {
            self.settle_until_ms = Some(now_ms.saturating_add(self.animation_wait_ms.max(80)));
            self.last_follow_status = "animating";
            return TrackerAction::None;
        }
        if let Some(until) = self.settle_until_ms {
            if now_ms < until && self.verifying.is_some() && obs.mean_confidence < 0.70 {
                self.last_follow_status = "settling";
                return TrackerAction::None;
            }
            self.settle_until_ms = None;
        }

        // Initial sync path
        if !self.synced {
            if is_likely_start_position(obs) {
                let our_side = infer_our_side(obs);
                let start = Position::start();
                self.force_resync(start.clone(), our_side, obs.orientation);
                return TrackerAction::InitialSynced {
                    pos: start,
                    our_side,
                    orientation: obs.orientation,
                    is_new_game: true,
                };
            }
            if let Some(pos) = obs.argmax_position(infer_our_side(obs)) {
                let our_side = infer_our_side(obs);
                self.force_resync(pos.clone(), our_side, obs.orientation);
                return TrackerAction::InitialSynced {
                    pos,
                    our_side,
                    orientation: obs.orientation,
                    is_new_game: false,
                };
            }
            self.last_follow_status = "await_sync";
            return TrackerAction::None;
        }

        // Post-action verification path
        if let Some(mut ver) = self.verifying.clone() {
            if matches_position_argmax(&ver.expected_pos, obs)
                || matches!(
                    decode_observation(&self.confirmed, obs, &self.decode_cfg),
                    DecodeOutcome::Moves { ref moves, .. } if moves == &[ver.expected_mv]
                )
            {
                self.verifying = None;
                let wxf = self
                    .confirmed
                    .format_wxf(ver.expected_mv)
                    .unwrap_or_else(|_| ver.expected_mv.to_uci());
                self.confirmed = ver.expected_pos.clone();
                self.history.push(TrackedMove {
                    mv: ver.expected_mv,
                    resulting: self.confirmed.clone(),
                    wxf: wxf.clone(),
                    ts_ms: now_ms,
                    by_us: true,
                    confidence: obs.mean_confidence,
                });
                self.last_follow_status = "verified";
                return TrackerAction::VerifySucceeded {
                    mv: ver.expected_mv,
                    wxf,
                    pos: self.confirmed.clone(),
                    confidence: obs.mean_confidence,
                };
            }

            if now_ms.saturating_sub(ver.started_ms) >= self.verify_timeout_ms {
                let piece_still_at_origin = obs.cells[ver.expected_mv.from.rank as usize]
                    [ver.expected_mv.from.file as usize]
                    .prob(self.confirmed.get(ver.expected_mv.from))
                    > 0.45;
                if !ver.retried && piece_still_at_origin {
                    ver.retried = true;
                    ver.started_ms = now_ms;
                    self.verifying = Some(ver.clone());
                    self.last_follow_status = "verify_retry";
                    return TrackerAction::VerifyRetryClick {
                        mv: ver.expected_mv,
                    };
                }
                self.verifying = None;
                self.last_follow_status = "verify_failed";
                return TrackerAction::VerifyFailed {
                    reason: "走棋回验超时，目标客户端盘面未按预期变化".to_string(),
                };
            }
            self.last_follow_status = "verifying";
            return TrackerAction::None;
        }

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

        // Primary Observe follow: confirm 1-ply by cell fit before NLL decode.
        // NLL Ambiguous was the dominant real-world failure (sessions logged as
        // exclusive 2-ply batches ≈ multi-second lag until the opponent moved).
        if self.verifying.is_none() && obs.mean_confidence >= 0.62 {
            if let Some((mv, resulting, _fit)) = best_fit_one_ply(&self.confirmed, obs) {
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
                let ready = self
                    .pending
                    .as_ref()
                    .is_some_and(|p| p.streak >= self.debounce_frames.max(1));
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
        }

        // Normal legal-transition decode
        match decode_observation(&self.confirmed, obs, &self.decode_cfg) {
            DecodeOutcome::Unchanged => {
                // Keep a fitting 1-ply pending across brief "looks like old board" flicker.
                if let Some(p) = &self.pending {
                    if p.moves.len() == 1
                        && count_matching_cells(&p.resulting, obs)
                            >= count_matching_cells(&self.confirmed, obs) + 1
                    {
                        self.last_follow_status = "unchanged_hold";
                        return TrackerAction::None;
                    }
                }
                self.pending = None;
                self.sustained_start = None;
                self.sustained_unreachable = None;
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
                            return self.note_sustained_foreign(obs, now_ms, pos);
                        }
                    }
                }
                self.sustained_start = None;
                self.last_follow_status = "ambiguous";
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
                            if !is_start_board_fen(&ax.to_fen()) {
                                return self.note_sustained_foreign(obs, now_ms, ax);
                            }
                            self.last_follow_status = "weak_multiply";
                            return TrackerAction::None;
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
                return self.confirm_pending_moves(accepted, obs, now_ms);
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
                if mean_conf >= 0.62 {
                    if let Some((mv, resulting, fit)) = best_fit_one_ply(&self.confirmed, obs) {
                        if fit >= 82 {
                            return self.confirm_pending_moves(
                                PendingCandidate {
                                    moves: vec![mv],
                                    resulting,
                                    first_seen_ms: now_ms,
                                    streak: 1,
                                    worst_prob: 1.0,
                                },
                                obs,
                                now_ms,
                            );
                        }
                    }
                }
                self.pending = None;

                // 1) External client reset to a new game (start array) — before undo.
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

                // 2) Check takeback / undo against history (partial rewind, not full reset)
                if let Some((undo_idx, pos)) = self.match_history_undo(obs) {
                    self.history.truncate(undo_idx);
                    self.confirmed = pos.clone();
                    self.sustained_start = None;
                    self.sustained_unreachable = None;
                    self.last_follow_status = "undo";
                    return TrackerAction::UndoDetected {
                        to_ply: undo_idx,
                        pos,
                    };
                }

                // 3) Sustained foreign board (other match / seek) → auto jump.
                // Require a longer sustain so fast multi-ply catch-up gaps do not wipe
                // the local tree; true table switches still resolve within ~1–1.5s.
                if let Some(pos) = argmax_pos {
                    if mean_conf >= 0.75 && !is_start_board_fen(&pos.to_fen()) {
                        return self.note_sustained_foreign(obs, now_ms, pos);
                    }
                }
                self.last_follow_status = "unreachable";
                TrackerAction::None
            }
        }
    }

    fn note_sustained_foreign(
        &mut self,
        obs: &Observation,
        now_ms: u64,
        pos: Position,
    ) -> TrackerAction {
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
            // Independent of move debounce: need several calm frames so a brief
            // 3+ ply observation gap during rapid play does not erase the game.
            (obs.mean_confidence >= 0.88 && s.streak >= 3 && elapsed >= 900)
                || (s.streak >= 4 && elapsed >= 1400)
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
                infer_our_side(obs)
            };
            self.force_resync(jump_pos.clone(), our_side, obs.orientation);
            self.last_follow_status = "board_jump";
            return TrackerAction::ForeignBoardDetected {
                pos: jump_pos,
                our_side,
                prev_game,
            };
        }
        self.last_follow_status = "unreachable";
        TrackerAction::None
    }

    fn note_sustained_new_game(&mut self, obs: &Observation, now_ms: u64) -> TrackerAction {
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
            let our_side = infer_our_side(obs);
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

    fn confirm_pending_moves(
        &mut self,
        accepted: PendingCandidate,
        obs: &Observation,
        now_ms: u64,
    ) -> TrackerAction {
        self.last_follow_status = "confirmed";
        let mut steps = Vec::with_capacity(accepted.moves.len());
        let mut cur = self.confirmed.clone();
        let mut all_by_us = true;
        for mv in accepted.moves {
            let mover = cur.side_to_move;
            let step_by_us = mover == self.our_side;
            if !step_by_us {
                all_by_us = false;
            }
            let wxf = cur.format_wxf(mv).unwrap_or_else(|_| mv.to_uci());
            if cur.apply(mv).is_err() {
                return TrackerAction::None;
            }
            let step_fen = cur.to_fen();
            self.history.push(TrackedMove {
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

        if self.confirmed.legal_moves().is_empty() {
            let result = if self.confirmed.side_to_move == Color::Red {
                "0-1"
            } else {
                "1-0"
            };
            return TrackerAction::GameEnded {
                result: result.to_string(),
                reason: "无合法着法（绝杀或困毙）".to_string(),
                game: self.draft_record(result),
            };
        }
        let mv_list: Vec<Move> = self.history.iter().map(|m| m.mv).collect();
        if let Ok(draw_status) = adjudicate_history(&self.start_pos, &mv_list) {
            if draw_status.is_draw_by_60_moves || draw_status.is_threefold_repetition {
                return TrackerAction::GameEnded {
                    result: "1/2-1/2".to_string(),
                    reason: if draw_status.is_draw_by_60_moves {
                        "自然限着 60 回合判和".to_string()
                    } else {
                        "三次重复局面判和".to_string()
                    },
                    game: self.draft_record("1/2-1/2"),
                };
            }
        }

        TrackerAction::MovesConfirmed {
            steps,
            pos: self.confirmed.clone(),
            by_us: all_by_us,
            confidence: obs.mean_confidence,
        }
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
}
