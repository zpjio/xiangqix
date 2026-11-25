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
        SessionState::Paused | SessionState::GameOver => 1,
        SessionState::Tracking => {
            if observe {
                match phase {
                    Some(TurnPhase::Verifying) => 18,
                    Some(TurnPhase::OpponentTurn) => 16,
                    Some(
                        TurnPhase::OurTurn
                        | TurnPhase::Deciding
                        | TurnPhase::Pacing
                        | TurnPhase::Acting,
                    ) => 14,
                    None => 14,
                }
            } else {
                match phase {
                    Some(TurnPhase::Verifying) => 15,
                    Some(TurnPhase::OpponentTurn) => 8,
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
    pub engine_silence_timeout_ms: u64,
}

impl Watchdog {
    pub fn new(engine_silence_timeout_ms: u64) -> Self {
        Self {
            search_started_ms: None,
            last_engine_progress_ms: None,
            engine_silence_timeout_ms,
        }
    }

    pub fn on_search_started(&mut self, now_ms: u64) {
        self.search_started_ms = Some(now_ms);
        self.last_engine_progress_ms = Some(now_ms);
    }

    pub fn on_engine_progress(&mut self, now_ms: u64) {
        self.last_engine_progress_ms = Some(now_ms);
    }

    pub fn on_search_stopped(&mut self) {
        self.search_started_ms = None;
        self.last_engine_progress_ms = None;
    }

    pub fn is_engine_wedged(&self, now_ms: u64) -> bool {
        let Some(last) = self.last_engine_progress_ms else {
            return false;
        };
        now_ms.saturating_sub(last) > self.engine_silence_timeout_ms
    }
}
