//! Rule-verified Xiangqi coaching evidence, anti-hallucination prompt builders,
//! and a read-only MCP JSON-RPC 2.0 protocol engine.

pub mod evidence;
pub mod mcp;
pub mod prompt;

pub use evidence::{
    build_game_review_evidence, build_position_evidence, validate_and_apply_moves,
    EngineCandidateInput, GameReviewEvidence, MaterialSide, MaterialSummary,
    MoveComparisonEvidence, MoveComparisonInput, MoveValidationResult, MoveValidationStep,
    PhaseReviewSummary, PositionEvidence, PvLineEvidence, ThreatEvidence, TurningPointEvidence,
};
pub use mcp::{
    handle_mcp_request, CoachBackend, LinkStatusView, LiveGameContext, OfflineStorageBackend,
    MCP_PROTOCOL_VERSION,
};
pub use prompt::{
    build_game_review_coach_messages, build_position_coach_messages, ChatMessage, CoachStyle,
};
