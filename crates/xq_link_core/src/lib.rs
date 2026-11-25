//! Pure XiangqiX link session actor, legal-move decoder, time manager, and pacer.

pub mod config;
pub mod decode;
pub mod event;
pub mod pacing;
pub mod schedule;
pub mod session;
pub mod time;
pub mod tracker;

pub use config::{
    AdvancedConfig, AutoPlayRiskAck, LinkConfig, LinkMode, RecognitionMode, StylePreset,
    TargetProfile, ASSET_LICENSE, BRAND_ID, CURRENT_RISK_NOTICE_VERSION, RISK_NOTICE_TEXT,
};
pub use decode::{
    decode_observation, is_start_board_fen, DecodeConfig, DecodeOutcome,
};
pub use event::{
    ActuatorEvent, BookResult, Command, DecisionSource, Effect, EngineEvent, GameRecordDraft,
    Input, LinkEvent, PauseReason, SearchReq, SessionState, SourceKind, TurnPhase,
};
pub use pacing::{Pacer, PacingParams};
pub use schedule::{adaptive_frame_rate, FrameRate, Watchdog};
pub use session::Session;
pub use time::{ComplexityInputs, LatencyTracker, SearchBudget, TimeControl, TimeManager};
pub use tracker::{ConfirmedStep, GameTracker, TrackedMove, TrackerAction};
