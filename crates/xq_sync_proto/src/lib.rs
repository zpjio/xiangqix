//! Shared multi-device cloud sync protocol, payload schemas, and conflict resolution policy.

pub mod ids;
pub mod limits;
pub mod policy;
pub mod types;

pub use ids::{conflict_copy_id, game_fingerprint, pref_entity_id, validate_entity_id};
pub use limits::{
    DEFAULT_PULL_LIMIT, MAX_CLOCK_SKEW_MS, MAX_ENTITY_ID_LEN, MAX_GAME_PAYLOAD_BYTES,
    MAX_MUTATIONS_PER_PUSH, MAX_OTHER_PAYLOAD_BYTES, MAX_PULL_LIMIT, PROTOCOL_VERSION,
};
pub use policy::{
    canonical_json, payload_hash, resolve, validate_mutation, Decision, PolicyError, ResolveContext,
};
pub use types::*;
