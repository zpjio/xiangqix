use serde::{Deserialize, Serialize};

use crate::config::LinkMode;
use crate::event::{SessionState, TurnPhase};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameRate {
    pub fps: u8,
}

impl FrameRate {
    pub fn interval_ms(self) -> u64 {
        1000 / self.fps.max(1) as u64
    }
}

pub fn adaptive_frame_rate(
    state: SessionState,
    phase: Option<TurnPhase>,
    mode: LinkMode,
) -> FrameRate {
    let observe = matches!(mode.normalized(), LinkMode::Observe | LinkMode::Assist);
    let fps = match state {
        SessionState::Idle | SessionState::Acquiring | SessionState::Reacquiring => 2,
        SessionState::Calibrating | SessionState::Syncing => 4,
        SessionState::Paused => 1,
        SessionState::GameOver => 2,
        SessionState::Tracking => {
            if observe {
                match phase {
                    Some(TurnPhase::Verifying) => 15,
                    Some(TurnPhase::OpponentTurn) => 12,
                    Some(
                        TurnPhase::OurTurn
                        | TurnPhase::Deciding
                        | TurnPhase::Pacing
                        | TurnPhase::Acting,
                    ) => 10,
                    None => 10,
                }
            } else {
                match phase {
                    Some(TurnPhase::Verifying) => 15,
                    Some(TurnPhase::OpponentTurn) => 12,
                    Some(
                        TurnPhase::OurTurn
                        | TurnPhase::Deciding
                        | TurnPhase::Pacing
                        | TurnPhase::Acting,
                    ) => 6,
                    None => 6,
                }
            }
        }
    };
    FrameRate { fps }
}

#[derive(Clone, Debug, Default)]
pub struct Watchdog {
    pub search_started_ms: Option<u64>,
    pub last_engine_progress_ms: Option<u64>,
    pub received_any_progress: bool,
    pub initial_response_timeout_ms: u64,
    pub engine_silence_timeout_ms: u64,
    pub active_silence_timeout_ms: u64,
}

impl Watchdog {
    pub fn new(engine_silence_timeout_ms: u64) -> Self {
        Self {
            search_started_ms: None,
            last_engine_progress_ms: None,
            received_any_progress: false,
            initial_response_timeout_ms: engine_silence_timeout_ms.min(6_000),
            engine_silence_timeout_ms,
            active_silence_timeout_ms: engine_silence_timeout_ms,
        }
    }

    pub fn on_search_started(&mut self, now_ms: u64) {
        self.search_started_ms = Some(now_ms);
        self.last_engine_progress_ms = Some(now_ms);
        self.received_any_progress = false;
        self.initial_response_timeout_ms = self.engine_silence_timeout_ms.min(6_000);
        self.active_silence_timeout_ms = self.engine_silence_timeout_ms;
    }

    /// Arm the watchdog using the allocated hard search budget so long endgame
    /// deep iterations (`hard_ms` up to 14s+) are not prematurely killed at 10s
    /// once the engine has begun reporting `info` progress.
    pub fn on_search_started_with_budget(&mut self, now_ms: u64, hard_budget_ms: u64) {
        self.search_started_ms = Some(now_ms);
        self.last_engine_progress_ms = Some(now_ms);
        self.received_any_progress = false;
        self.initial_response_timeout_ms = 5_000u64.max(hard_budget_ms.min(6_000));
        self.active_silence_timeout_ms = self
            .engine_silence_timeout_ms
            .max(hard_budget_ms.saturating_add(3_500));
    }

    pub fn on_engine_progress(&mut self, now_ms: u64) {
        self.last_engine_progress_ms = Some(now_ms);
        self.received_any_progress = true;
    }

    pub fn on_search_stopped(&mut self) {
        self.search_started_ms = None;
        self.last_engine_progress_ms = None;
        self.received_any_progress = false;
    }

    pub fn is_engine_wedged(&self, now_ms: u64) -> bool {
        if !self.received_any_progress {
            let Some(started) = self.search_started_ms else {
                return false;
            };
            let limit = if self.initial_response_timeout_ms > 0 {
                self.initial_response_timeout_ms
            } else {
                self.active_silence_timeout_ms
                    .max(self.engine_silence_timeout_ms)
            };
            return now_ms.saturating_sub(started) > limit;
        }
        let Some(last) = self.last_engine_progress_ms else {
            return false;
        };
        let limit = if self.active_silence_timeout_ms > 0 {
            self.active_silence_timeout_ms
        } else {
            self.engine_silence_timeout_ms
        };
        now_ms.saturating_sub(last) > limit
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn observe_frame_rates_are_bounded_for_low_end_machines() {
        assert_eq!(
            adaptive_frame_rate(
                SessionState::Tracking,
                Some(TurnPhase::OpponentTurn),
                LinkMode::Observe,
            )
            .fps,
            12
        );
        assert_eq!(
            adaptive_frame_rate(
                SessionState::Tracking,
                Some(TurnPhase::Verifying),
                LinkMode::Observe,
            )
            .fps,
            15
        );
        assert_eq!(
            adaptive_frame_rate(
                SessionState::Tracking,
                Some(TurnPhase::OurTurn),
                LinkMode::Observe,
            )
            .fps,
            10
        );
    }
}
