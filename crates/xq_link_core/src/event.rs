use serde::{Deserialize, Serialize};
use xq_link_input::{InputPlan, ScreenPx};
use xq_link_vision::{
    BoardGeometry, CellClass, Observation, Orientation, RecognitionReport, RecognitionStage,
    ScreenMap,
};

use crate::config::{LinkConfig, LinkMode};
use crate::schedule::FrameRate;
use crate::time::SearchBudget;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceKind {
    Window,
    Monitor,
    Portal,
    Replay,
    Camera,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DecisionSource {
    LocalBook,
    CloudBook,
    Engine,
    PonderHit,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PauseReason {
    Manual,
    EmergencyHotkey,
    UserIntervention,
    VerificationFailed,
    PermissionLost,
    TargetLost,
    NewGameReady,
    BoardOccluded,
    BoardSwitched,
    MoveRejectedByClient,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProblemSquareDto {
    pub square: String,
    pub top1: CellClass,
    pub top2: Option<CellClass>,
    pub conf_pct: u8,
    pub reason: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecognitionDiagnosisDto {
    pub stage: RecognitionStage,
    pub stage_message: String,
    pub raw_fen: Option<String>,
    pub red_count: u8,
    pub black_count: u8,
    pub problem_squares: Vec<ProblemSquareDto>,
    #[serde(default)]
    pub capture_suspended: bool,
}

impl From<&RecognitionReport> for RecognitionDiagnosisDto {
    fn from(r: &RecognitionReport) -> Self {
        Self {
            stage: r.stage,
            stage_message: r.stage_message.clone(),
            raw_fen: r.raw_fen.clone(),
            red_count: r.red_count,
            black_count: r.black_count,
            problem_squares: r
                .problem_squares
                .iter()
                .map(|c| ProblemSquareDto {
                    square: c.square.clone(),
                    top1: c.top1_class,
                    top2: c.top2_class,
                    conf_pct: c.conf_pct,
                    reason: c.reason.clone(),
                })
                .collect(),
            capture_suspended: false,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionState {
    #[default]
    Idle,
    Acquiring,
    Calibrating,
    Syncing,
    Tracking,
    Reacquiring,
    GameOver,
    Paused,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TurnPhase {
    OpponentTurn,
    OurTurn,
    Deciding,
    Pacing,
    Acting,
    Verifying,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
pub enum Command {
    Start {
        source_kind: SourceKind,
        window_id: Option<u64>,
        screen_map: ScreenMap,
    },
    Stop,
    Pause {
        reason: PauseReason,
    },
    Resume,
    SetMode {
        mode: LinkMode,
    },
    UpdateConfig {
        config: Box<LinkConfig>,
    },
    ConfirmAutoPlaySession {
        confirmed: bool,
    },
    ResyncWithFen {
        fen: String,
        our_side: Option<String>,
        #[serde(default)]
        orientation: Option<Orientation>,
    },
    /// User-triggered vision reidentify that prefers legal soft-reconciliation against
    /// existing game history before falling back to a full FEN reset.
    ReconcileVision {
        fen: String,
        our_side: Option<String>,
        #[serde(default)]
        orientation: Option<Orientation>,
    },
    SetOurSide {
        our_side: Option<String>,
        #[serde(default)]
        orientation: Option<Orientation>,
    },
    SyncOurTurnNow,
    UpdateScreenMap {
        screen_map: ScreenMap,
    },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum EngineEvent {
    Info {
        depth: u32,
        seldepth: u32,
        score_cp: i32,
        is_mate: bool,
        pv: Vec<String>,
        nps: Option<u64>,
    },
    BestMove {
        uci: String,
        ponder: Option<String>,
    },
    Error {
        message: String,
    },
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BookResult {
    pub hit_uci: Option<String>,
    pub source: Option<DecisionSource>,
    pub score_cp: Option<i32>,
    pub note: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ActuatorEvent {
    Completed,
    UserIntervened,
    PermissionDenied {
        message: String,
    },
    TargetNotForeground,
    Failed {
        message: String,
    },
    /// Cancelled before click (abort / superseded by a newer act generation).
    Aborted,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ExternalGameEvent {
    DrawOffer { message: String },
    Terminal { result: String, reason: String },
}

#[derive(Clone, Debug)]
pub enum Input {
    Command(Command),
    BoardAcquired,
    BoardLost,
    Observation {
        obs: Box<Observation>,
        screen_map: ScreenMap,
        cursor: Option<ScreenPx>,
    },
    Engine {
        epoch: u64,
        ev: EngineEvent,
    },
    Book {
        epoch: u64,
        res: BookResult,
    },
    Actuator {
        epoch: u64,
        ev: ActuatorEvent,
    },
    ExternalGameEvent(ExternalGameEvent),
    Tick,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SearchReq {
    pub epoch: u64,
    pub fen: String,
    #[serde(default)]
    pub start_fen: String,
    #[serde(default)]
    pub moves_uci: Vec<String>,
    pub budget: SearchBudget,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameRecordDraft {
    pub start_fen: String,
    pub moves_uci: Vec<String>,
    pub result: String,
    pub our_side: String,
}

#[derive(Clone, Debug)]
pub enum Effect {
    SetFrameRate(FrameRate),
    Search(SearchReq),
    StopSearch,
    RestartEngine,
    QueryBook {
        epoch: u64,
        fen: String,
        ply: u32,
    },
    Act {
        epoch: u64,
        uci: String,
        think_delay_ms: u64,
        plan: InputPlan,
        window_id: Option<u64>,
    },
    AbortActuator,
    Emit(LinkEvent),
    PersistGame(GameRecordDraft),
    SaveDiagFrame {
        reason: String,
    },
    AutoReidentify {
        reset_templates: bool,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum LinkEvent {
    StateChanged {
        state: SessionState,
        phase: Option<TurnPhase>,
        mode: LinkMode,
        our_side: Option<String>,
        epoch: u64,
        autoplay_active: bool,
        reason: Option<String>,
    },
    PositionConfirmed {
        fen: String,
        uci: Option<String>,
        wxf: Option<String>,
        ply: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        truncate_to_ply: Option<u32>,
        orientation: Orientation,
        geometry: BoardGeometry,
        is_new_game: bool,
        by_us: bool,
        confidence_pct: Option<u8>,
    },
    Analysis {
        epoch: u64,
        depth: u32,
        score_cp: i32,
        pv: Vec<String>,
        nps: Option<u64>,
    },
    Decision {
        epoch: u64,
        uci: String,
        source: DecisionSource,
        score_cp: Option<i32>,
        budget_ms: u64,
    },
    ActionPlanned {
        epoch: u64,
        uci: String,
        delay_ms: u64,
    },
    ActionDone {
        epoch: u64,
        uci: String,
        ok: bool,
        message: Option<String>,
    },
    ResyncSuggested {
        fen: String,
        message: String,
    },
    OrientationChanged {
        orientation: Orientation,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        our_side: Option<String>,
    },
    GameOver {
        result: String,
        reason: String,
    },
    Warning {
        message: String,
    },
    Diagnostics {
        fps: u8,
        latency_p95_ms: u64,
        confidence_pct: Option<u8>,
        recognizer: String,
        /// True when vision has a complete piece template bank (or detector path).
        has_templates: bool,
        /// True when latest observation mean confidence suggests pieces are classified.
        pieces_ready: bool,
        /// Vision motion flag (piece flight / large board change).
        is_animating: bool,
        /// Tracker observe path: unchanged / pending / animating / confirmed / …
        follow_status: String,
        /// Live detected board orientation (`red_bottom` / `black_bottom`).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        orientation: Option<Orientation>,
        /// Latest valid setup FEN recognized by vision (for calibration overlay).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        recognized_fen: Option<String>,
        /// Piece count parsed from `recognized_fen`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        recognized_piece_count: Option<u8>,
        /// Structured 5-stage calibration diagnosis (capture/grid/skin/glyph/rules).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        diagnosis: Option<RecognitionDiagnosisDto>,
    },
    Preview {
        jpeg_base64: String,
        width: u32,
        height: u32,
        geometry: Option<BoardGeometry>,
    },
}
