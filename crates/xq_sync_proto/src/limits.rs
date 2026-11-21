//! Protocol bounds and sizing limits shared by clients and `xiangqix-server`.

/// Current sync protocol version.
pub const PROTOCOL_VERSION: u16 = 1;

/// Maximum mutations accepted in a single `/v1/sync/push` request.
pub const MAX_MUTATIONS_PER_PUSH: usize = 200;

/// Maximum records returned by a single `/v1/sync/pull` request.
pub const MAX_PULL_LIMIT: u32 = 500;

/// Default pull page size when `limit` is omitted.
pub const DEFAULT_PULL_LIMIT: u32 = 200;

/// Maximum ASCII character length for a sync `entity_id`.
pub const MAX_ENTITY_ID_LEN: usize = 80;

/// Maximum canonical JSON byte length for a `game` payload (512 KiB).
pub const MAX_GAME_PAYLOAD_BYTES: usize = 512 * 1024;

/// Maximum canonical JSON byte length for non-game payloads (64 KiB).
pub const MAX_OTHER_PAYLOAD_BYTES: usize = 64 * 1024;

/// Maximum forward clock skew tolerated before clamping `client_updated_at` to `server_now_ms`.
pub const MAX_CLOCK_SKEW_MS: i64 = 5 * 60 * 1000;
