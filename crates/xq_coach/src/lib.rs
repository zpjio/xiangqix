//! Rule-verified Xiangqi coaching evidence, anti-hallucination prompt builders,
//! live digital-human broadcast commentary engine, and a read-only MCP JSON-RPC 2.0 protocol engine.

pub mod evidence;
pub mod live_broadcast;
pub mod mcp;
pub mod prompt;

pub use evidence::{
    build_game_review_evidence, build_position_evidence, probe_question_hypothetical_move,
    validate_and_apply_moves, EngineCandidateInput, GameReviewEvidence, HypotheticalMoveProbe,
    MaterialSide, MaterialSummary, MoveComparisonEvidence, MoveComparisonInput,
    MoveValidationResult, MoveValidationStep, PhaseReviewSummary, PositionEvidence, PvLineEvidence,
    ThreatEvidence, TurningPointEvidence,
};
pub use live_broadcast::{
    build_live_broadcast_messages, build_livetalking_body, infer_broadcast_emotion,
    is_valid_broadcast_segment, render_template_broadcast_narration, render_webhook_body,
    sanitize_for_speech, strip_think_tags, BroadcastEmotion, BroadcastPayload, BroadcastSafetyMode,
    BroadcastTargetKind, BroadcastTriggerMode, SentenceChunker, DEFAULT_LIVETALKING_URL,
    DEFAULT_WEBHOOK_TEMPLATE,
};
pub use mcp::{
    handle_mcp_request, CoachBackend, LinkStatusView, LiveGameContext, OfflineStorageBackend,
    MCP_PROTOCOL_VERSION,
};
pub use prompt::{
    build_game_review_coach_messages, build_game_review_coach_messages_with_history,
    build_position_coach_messages, build_position_coach_messages_with_history, ChatMessage,
    CoachStyle,
};
