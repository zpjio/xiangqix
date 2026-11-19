use xq_link_vision::{Observation, Orientation};
use xq_rules::{adjudicate_history, Color, Move, Position};

use crate::decode::{
    decode_observation, infer_our_side, is_likely_start_position, matches_position_argmax,
    DecodeConfig, DecodeOutcome,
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
    pub verify_timeout_ms: u64,
    pub synced: bool,
    pub start_pos: Position,
    pub confirmed: Position,
    pub our_side: Color,
    pub orientation: Orientation,
    pub history: Vec<TrackedMove>,
    pending: Option<PendingCandidate>,
    sustained_start: Option<SustainedCandidate>,
    sustained_unreachable: Option<SustainedCandidate>,
    pub verifying: Option<VerifyState>,
}

impl GameTracker {
    pub fn new(debounce_frames: u32, mintime_ms: u64) -> Self {
        Self {
            decode_cfg: DecodeConfig::default(),
            debounce_frames: debounce_frames.max(1),
            mintime_ms,
            verify_timeout_ms: 1500,
            synced: false,
            start_pos: Position::start(),
            confirmed: Position::start(),
            our_side: Color::Red,
            orientation: Orientation::RedBottom,
            history: Vec::new(),
            pending: None,
            sustained_start: None,
            sustained_unreachable: None,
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
        self.verifying = None;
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
        self.verifying = None;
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
        if obs.quality.is_animating || obs.quality.is_exposed_bad {
            return TrackerAction::None;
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
                    return TrackerAction::VerifyRetryClick {
                        mv: ver.expected_mv,
                    };
                }
                self.verifying = None;
                return TrackerAction::VerifyFailed {
                    reason: "走棋回验超时，目标客户端盘面未按预期变化".to_string(),
                };
            }
            return TrackerAction::None;
        }

        // Normal legal-transition decode
        match decode_observation(&self.confirmed, obs, &self.decode_cfg) {
            DecodeOutcome::Unchanged | DecodeOutcome::Ambiguous => {
                self.pending = None;
                self.sustained_start = None;
                self.sustained_unreachable = None;
                TrackerAction::None
            }
            DecodeOutcome::Moves {
                moves,
                resulting,
                worst_cell_prob,
                ..
            } => {
                self.sustained_start = None;
                self.sustained_unreachable = None;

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
                    p.streak >= self.debounce_frames
                        && now_ms.saturating_sub(p.first_seen_ms) >= self.mintime_ms
                });
                if !ready {
                    return TrackerAction::None;
                }

                let accepted = self.pending.take().expect("checked");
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

                // Check terminal state via xq_rules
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
            DecodeOutcome::Unreachable {
                argmax_pos,
                mean_conf,
            } => {
                self.pending = None;

                // 1) Check takeback / undo against history
                if let Some((undo_idx, pos)) = self.match_history_undo(obs) {
                    self.history.truncate(undo_idx);
                    self.confirmed = pos.clone();
                    self.sustained_start = None;
                    self.sustained_unreachable = None;
                    return TrackerAction::UndoDetected {
                        to_ply: undo_idx,
                        pos,
                    };
                }

                // 2) Check new game start board sustained >= 800ms & >= 2 frames
                if is_likely_start_position(obs) && !self.history.is_empty() {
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
                        s.streak >= 2 && now_ms.saturating_sub(s.first_seen_ms) >= 700
                    });
                    if ready {
                        let prev_game = self.draft_record("*");
                        let our_side = infer_our_side(obs);
                        let start = Position::start();
                        self.force_resync(start.clone(), our_side, obs.orientation);
                        return TrackerAction::NewGameDetected {
                            pos: start,
                            our_side,
                            prev_game,
                        };
                    }
                    return TrackerAction::None;
                }

                // 3) Sustained valid unreachable setup => Resync suggestion
                if let Some(_pos) = argmax_pos {
                    if mean_conf >= 0.65 {
                        let fen = _pos.to_fen();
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
                        if self.sustained_unreachable.as_ref().is_some_and(|s| {
                            s.streak >= 3 && now_ms.saturating_sub(s.first_seen_ms) >= 1000
                        }) {
                            let cand = self.sustained_unreachable.take().expect("checked");
                            return TrackerAction::ResyncSuggested {
                                fen: cand.fen,
                                reason: "检测到新局面与当前棋步无法衔接，请确认是否同步至识别局面"
                                    .to_string(),
                            };
                        }
                    }
                }
                TrackerAction::None
            }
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
