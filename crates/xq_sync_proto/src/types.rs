//! Shared wire types for sync, payloads, auth, entitlements, metadata, and errors.

use std::collections::BTreeMap;
use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// Synced entity category.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "snake_case")]
pub enum EntityType {
    Game,
    Folder,
    Bookmark,
    MistakeCard,
    Pref,
    Kv,
}

impl EntityType {
    /// Canonical snake_case database & wire identifier.
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Game => "game",
            Self::Folder => "folder",
            Self::Bookmark => "bookmark",
            Self::MistakeCard => "mistake_card",
            Self::Pref => "pref",
            Self::Kv => "kv",
        }
    }
}

impl fmt::Display for EntityType {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for EntityType {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "game" => Ok(Self::Game),
            "folder" => Ok(Self::Folder),
            "bookmark" => Ok(Self::Bookmark),
            "mistake_card" => Ok(Self::MistakeCard),
            "pref" => Ok(Self::Pref),
            "kv" => Ok(Self::Kv),
            _ => Err(format!("unknown entity_type: {s}")),
        }
    }
}

/// Client mutation operation kind.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "snake_case")]
pub enum MutationOp {
    Upsert,
    Delete,
}

/// Per-mutation outcome returned by `/v1/sync/push`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "snake_case")]
pub enum MutationStatus {
    Applied,
    Merged,
    ConflictCopied,
    Duplicate,
    Superseded,
    Rejected,
}

/// Pull payload verbosity mode.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "snake_case")]
pub enum PullMode {
    #[default]
    Full,
    Summary,
}

/// Supported client platforms.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "kebab-case")]
pub enum Platform {
    DesktopMac,
    DesktopWin,
    DesktopLinux,
    Weapp,
    H5,
    Ios,
    Android,
}

impl Platform {
    /// Canonical kebab-case identifier stored in `sessions.platform`.
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::DesktopMac => "desktop-mac",
            Self::DesktopWin => "desktop-win",
            Self::DesktopLinux => "desktop-linux",
            Self::Weapp => "weapp",
            Self::H5 => "h5",
            Self::Ios => "ios",
            Self::Android => "android",
        }
    }
}

/// QR login ticket lifecycle state.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "snake_case")]
pub enum QrTicketStatus {
    Pending,
    Scanned,
    Approved,
    Rejected,
    Expired,
}

// ---------------------------------------------------------------------------
// Sync wire DTOs
// ---------------------------------------------------------------------------

/// Single client mutation pushed to `/v1/sync/push`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct Mutation {
    pub mutation_id: Uuid,
    pub entity_type: EntityType,
    pub entity_id: String,
    pub base_version: i64,
    pub op: MutationOp,
    pub client_updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub payload: Option<serde_json::Value>,
}

/// Batch push request.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct PushRequest {
    pub device_id: String,
    pub mutations: Vec<Mutation>,
}

/// Outcome of a single pushed mutation.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct MutationResult {
    pub mutation_id: Uuid,
    pub entity_type: EntityType,
    pub entity_id: String,
    pub status: MutationStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_version: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub record: Option<SyncRecord>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conflict_record: Option<SyncRecord>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub existing_entity_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub dropped_fields: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error_detail: Option<String>,
}

/// Batch push response.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct PushResponse {
    pub results: Vec<MutationResult>,
    pub server_seq: i64,
    pub server_time_ms: i64,
}

/// Canonical server record returned in pull and push responses.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct SyncRecord {
    pub entity_type: EntityType,
    pub entity_id: String,
    pub server_version: i64,
    pub schema_version: u16,
    pub deleted: bool,
    pub client_updated_at: i64,
    pub device_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub payload: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub payload_hash: Option<String>,
    #[serde(default)]
    pub payload_bytes: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
}

/// Query parameters for `/v1/sync/pull`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct PullQuery {
    #[serde(default)]
    pub cursor: i64,
    #[serde(default)]
    pub limit: Option<u32>,
    #[serde(default)]
    pub mode: PullMode,
}

/// Incremental pull response.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct PullResponse {
    pub records: Vec<SyncRecord>,
    pub next_cursor: i64,
    pub has_more: bool,
    pub server_time_ms: i64,
}

/// Existing server row snapshot supplied to `policy::resolve`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct StoredState {
    pub entity_type: EntityType,
    pub entity_id: String,
    pub server_version: i64,
    pub deleted: bool,
    pub client_updated_at: i64,
    pub device_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub payload: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub payload_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
}

// ---------------------------------------------------------------------------
// Entity Payload v1 schemas
// ---------------------------------------------------------------------------

/// Canonical game payload exchanged across desktop and mobile (`entity_type = "game"`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct GamePayloadV1 {
    pub pgn: String,
    pub fingerprint: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    pub source: String,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub folder_ids: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    pub created_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conflict_of: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub ext: BTreeMap<String, serde_json::Value>,
}

/// Custom library folder payload (`entity_type = "folder"`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct FolderPayloadV1 {
    pub name: String,
    pub created_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sort_order: Option<i32>,
}

/// Bookmark payload (`entity_type = "bookmark"`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct BookmarkPayloadV1 {
    pub entity_type: String,
    pub target_ref: String,
    #[serde(default)]
    pub fen: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub folder: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub note: String,
    pub created_at: i64,
}

/// Spaced-repetition progress sub-document on a mistake card.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct MistakeReviewState {
    #[serde(default)]
    pub count: u32,
    #[serde(default)]
    pub review_box: u8,
    #[serde(default)]
    pub mastered: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_reviewed_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_review_at: Option<i64>,
}

/// Mistake card payload (`entity_type = "mistake_card"`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct MistakeCardPayloadV1 {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_game_id: Option<String>,
    #[serde(default)]
    pub source_label: String,
    pub fen: String,
    pub bad_move_uci: String,
    #[serde(default)]
    pub bad_move_notation: String,
    pub best_move_uci: String,
    #[serde(default)]
    pub best_move_notation: String,
    #[serde(default)]
    pub loss_cp: i32,
    #[serde(default)]
    pub quality: String,
    #[serde(default)]
    pub opening_tag: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
    pub created_at: i64,
    #[serde(default)]
    pub review: MistakeReviewState,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub extra: BTreeMap<String, serde_json::Value>,
}

/// Allowlisted appearance preference payload (`entity_type = "pref"`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct PrefPayloadV1 {
    pub key: String,
    pub value: serde_json::Value,
}

/// Namespaced key-value training progress payload (`entity_type = "kv"`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct KvPayloadV1 {
    pub namespace: String,
    pub key: String,
    pub value: serde_json::Value,
}

// ---------------------------------------------------------------------------
// Error, Auth, Account, Entitlements & Meta DTOs
// ---------------------------------------------------------------------------

/// RFC 9457 `application/problem+json` error payload.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct ProblemDetails {
    #[serde(rename = "type")]
    pub r#type: String,
    pub title: String,
    pub status: u16,
    pub code: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
}

/// Registered device/session metadata.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<Uuid>,
    pub device_id: String,
    pub device_name: String,
    pub platform: Platform,
    pub app_version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_seen_at: Option<i64>,
    #[serde(default)]
    pub is_current: bool,
}

/// Access + refresh token pair returned by auth endpoints.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct TokenPair {
    pub access_token: String,
    pub refresh_token: String,
    pub expires_in_sec: u64,
    pub token_type: String,
}

/// Public profile summary for the authenticated user.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct UserProfile {
    pub user_id: Uuid,
    pub nickname: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar_url: Option<String>,
    #[serde(default)]
    pub providers: Vec<String>,
    /// Masked email bound to the account (e.g. `ali***@example.com`), when the
    /// server can disclose it. Serves as the authoritative source so clients can
    /// show the bound mailbox even after a QR login where no email was entered.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub masked_email: Option<String>,
    pub sync_seq: i64,
    pub created_at: i64,
}

/// Profile update request (`PATCH /v1/me`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct UpdateProfileRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nickname: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar_url: Option<String>,
    /// Optional first-touch download/install acquisition channel (recorded once when unset).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acquisition_channel: Option<String>,
}

/// Active devices list (`GET /v1/me/devices`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct DevicesResponse {
    pub devices: Vec<DeviceInfo>,
}

/// Unified auth completion payload.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct AuthResponse {
    pub user: UserProfile,
    pub tokens: TokenPair,
    pub session_id: Uuid,
}

/// WeChat Mini Program `wx.login` exchange request.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct WeappLoginRequest {
    pub code: String,
    pub device_id: String,
    pub device_name: String,
    pub app_version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nickname: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agreed_legal_version: Option<String>,
}

/// Request from desktop/Web to mint a Mini Program QR login ticket.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct QrTicketCreateRequest {
    pub device_id: String,
    pub device_name: String,
    pub platform: Platform,
    pub app_version: String,
}

/// Ticket info and Mini Program QR image URL returned to desktop/Web.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct QrTicketCreateResponse {
    pub ticket_id: Uuid,
    pub poll_secret: String,
    pub qr_image_url: String,
    pub scene: String,
    pub expires_at: i64,
}

/// Long-poll response for a desktop/Web QR ticket.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct QrTicketPollResponse {
    pub ticket_id: Uuid,
    pub status: QrTicketStatus,
    pub expires_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auth: Option<AuthResponse>,
}

/// Device summary shown inside the Mini Program confirmation page before approving login.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct QrTicketPreviewResponse {
    pub ticket_id: Uuid,
    pub status: QrTicketStatus,
    pub device_name: String,
    pub platform: Platform,
    pub app_version: String,
    pub expires_at: i64,
}

/// Confirmation sent from WeChat Mini Program after scanning the desktop QR code.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct QrTicketConfirmRequest {
    pub approve: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weapp_code: Option<String>,
}

/// Purpose of an email OTP: login issues a session; bind attaches mailbox ownership.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub enum EmailOtpPurpose {
    Login,
    Bind,
}

impl EmailOtpPurpose {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Login => "login",
            Self::Bind => "bind",
        }
    }
}

/// Email OTP send request.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct EmailSendRequest {
    pub email: String,
    /// When omitted, servers treat the request as `login` for backward compatibility.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub purpose: Option<EmailOtpPurpose>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub captcha_ticket: Option<String>,
}

/// Email OTP verification & login request.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct EmailVerifyRequest {
    pub email: String,
    pub code: String,
    pub device_id: String,
    pub device_name: String,
    pub platform: Platform,
    pub app_version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agreed_legal_version: Option<String>,
}

/// Email binding request for an already authenticated user.
///
/// Distinct from `EmailVerifyRequest`: binding attaches an email identity to an
/// existing account and never issues a new session. Clients must send the OTP
/// with `EmailSendRequest.purpose = bind` (`POST /v1/auth/email/send`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct EmailBindRequest {
    pub email: String,
    pub code: String,
}

/// Native / Web Sign in with Apple login request (`POST /v1/auth/apple/login`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct AppleLoginRequest {
    pub identity_token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub authorization_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nonce: Option<String>,
    pub device_id: String,
    pub device_name: String,
    pub platform: Platform,
    pub app_version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nickname: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agreed_legal_version: Option<String>,
}

/// Bind an Apple ID identity to an already authenticated account (`POST /v1/me/apple/bind`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct AppleBindRequest {
    pub identity_token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub authorization_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nonce: Option<String>,
}

/// Phone SMS OTP send request.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct SmsSendRequest {
    pub phone: String,
    pub captcha_ticket: String,
}

/// Phone SMS OTP verification & login request.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct SmsVerifyRequest {
    pub phone: String,
    pub code: String,
    pub device_id: String,
    pub device_name: String,
    pub platform: Platform,
    pub app_version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agreed_legal_version: Option<String>,
}

/// OTP send acknowledgement.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct OtpSendResponse {
    pub sent: bool,
    pub cooldown_sec: u32,
    pub expires_in_sec: u32,
}

/// Refresh token rotation request.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct RefreshRequest {
    pub refresh_token: String,
    pub device_id: String,
}

/// Logout request.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct LogoutRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_token: Option<String>,
    #[serde(default)]
    pub all_devices: bool,
}

/// Plan feature limits returned in `/v1/me/entitlements`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct PlanFeaturesDto {
    pub max_synced_games: u32,
    pub max_devices: u32,
    pub sync_review: bool,
    pub cloud_book_channel: String,
    pub vision_daily: u32,
    pub snapshot_days: u32,
    /// Unlocks desktop Link automatic move execution (`auto_play`); yearly & lifetime tiers only.
    #[serde(default)]
    pub link_auto_play: bool,
    /// Explicitly enables AI Coach narration & local read-only MCP (decoupled from plan_code).
    #[serde(default)]
    pub ai_coach: bool,
    /// Daily AI Coach quota (0 = unlimited when `ai_coach` is true; >0 = daily allowance, e.g. gentle free experience).
    #[serde(default)]
    pub ai_coach_daily: u32,
    /// Explicitly enables digital-human live broadcast (decoupled from `link_auto_play`).
    #[serde(default)]
    pub live_broadcast: bool,
}

/// Current usage counters against plan limits.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct UsageDto {
    pub synced_games: u32,
    pub active_devices: u32,
    pub vision_used_today: u32,
}

/// Effective account plan, features, and live usage.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct EntitlementsResponse {
    pub plan_code: String,
    pub plan_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<i64>,
    pub features: PlanFeaturesDto,
    pub usage: UsageDto,
    /// User's personal referral code (e.g. `REF-8X4K9M2P`), lazily generated on first query.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub referral_code: Option<String>,
    /// Whether this user has already bound an inviter's referral code.
    #[serde(default)]
    pub referred_by_bound: bool,
    /// Total successful referrals made by this user.
    #[serde(default)]
    pub referral_count: u32,
    /// Total Pro bonus days earned from referrals.
    #[serde(default)]
    pub referral_reward_days: u32,
    /// Current AI compute credit balance (soft fallback after daily free/Pro allowance).
    #[serde(default)]
    pub ai_credits_balance: i64,
}

/// Membership / early-bird code redemption request.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct RedeemRequest {
    pub code: String,
}

/// Redemption result.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct RedeemResponse {
    pub redeemed: bool,
    pub plan_code: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<i64>,
}

/// Remote feature switches exposed via `/v1/meta`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct MetaFeatureFlags {
    pub sync_enabled: bool,
    pub weapp_login_enabled: bool,
    pub qr_weapp_login_enabled: bool,
    pub email_login_enabled: bool,
    /// Allows `POST /v1/auth/email/send` with `purpose=bind` and `POST /v1/me/email/bind`.
    #[serde(default)]
    pub email_bind_enabled: bool,
    /// Enables native / web Sign in with Apple (`POST /v1/auth/apple/login`, `POST /v1/me/apple/bind`).
    #[serde(default)]
    pub apple_login_enabled: bool,
    pub sms_login_enabled: bool,
    pub redeem_ui_enabled: bool,
    pub cloud_books_enabled: bool,
    pub vision_enabled: bool,
    pub login_nudges_enabled: bool,
    /// Enables self-service QR billing/renewal endpoints & UI (never shown inside WeChat Mini Program).
    #[serde(default)]
    pub billing_enabled: bool,
}

// ---------------------------------------------------------------------------
// Billing / QR Renewal DTOs (DoloPay & pluggable gateways)
// ---------------------------------------------------------------------------

/// Supported personal QR / payment channels.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "snake_case")]
pub enum BillingChannel {
    Alipay,
    Wechat,
}

impl BillingChannel {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Alipay => "alipay",
            Self::Wechat => "wechat",
        }
    }
}

impl fmt::Display for BillingChannel {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for BillingChannel {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "alipay" => Ok(Self::Alipay),
            "wechat" => Ok(Self::Wechat),
            other => Err(format!("unknown billing channel: {other}")),
        }
    }
}

/// Lifecycle state of a billing order.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "snake_case")]
pub enum BillingOrderStatus {
    Pending,
    AwaitingApproval,
    Paid,
    Expired,
    Rejected,
    Refunded,
}

impl BillingOrderStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::AwaitingApproval => "awaiting_approval",
            Self::Paid => "paid",
            Self::Expired => "expired",
            Self::Rejected => "rejected",
            Self::Refunded => "refunded",
        }
    }
}

impl FromStr for BillingOrderStatus {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s {
            "pending" => Ok(Self::Pending),
            "awaiting_approval" => Ok(Self::AwaitingApproval),
            "paid" => Ok(Self::Paid),
            "expired" => Ok(Self::Expired),
            "rejected" => Ok(Self::Rejected),
            "refunded" => Ok(Self::Refunded),
            other => Err(format!("unknown billing order status: {other}")),
        }
    }
}

/// Purchasable membership SKU returned by `GET /v1/billing/skus`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct SkuDto {
    pub code: String,
    pub name: String,
    pub description: String,
    pub plan_code: String,
    /// `None` means lifetime entitlement (`ends_at IS NULL`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_days: Option<i32>,
    pub price_cents: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub original_price_cents: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub badge: Option<String>,
    #[serde(default)]
    pub recommended: bool,
    #[serde(default)]
    pub includes_link_auto_play: bool,
}

/// Public plan summary returned inside `BillingSkusResponse` / `GET /v1/billing/catalog`
/// so clients render quota copy dynamically without hardcoding numbers.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct CatalogPlanDto {
    pub code: String,
    pub name: String,
    pub features: PlanFeaturesDto,
}

/// Catalog response for `GET /v1/billing/skus`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct BillingSkusResponse {
    pub skus: Vec<SkuDto>,
    pub channels: Vec<BillingChannel>,
    #[serde(default)]
    pub plans: Vec<CatalogPlanDto>,
}

/// Request body for `POST /v1/billing/coupons/preview`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct CouponPreviewRequest {
    pub sku_code: String,
    pub coupon_code: String,
}

/// Response body for `POST /v1/billing/coupons/preview`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct CouponPreviewResponse {
    pub coupon_code: String,
    pub original_cents: i32,
    pub discount_cents: i32,
    pub final_cents: i32,
    pub final_yuan: String,
    pub description: String,
}

/// Request body for `POST /v1/billing/orders`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct CreateOrderRequest {
    pub sku_code: String,
    pub channel: BillingChannel,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub return_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub coupon_code: Option<String>,
}

/// Order snapshot returned by `POST /v1/billing/orders` and `GET /v1/billing/orders/{order_id}`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct BillingOrderDto {
    pub order_id: Uuid,
    pub out_trade_no: String,
    pub sku_code: String,
    pub sku_name: String,
    pub plan_code: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_days: Option<i32>,
    pub amount_cents: i32,
    pub amount_yuan: String,
    pub channel: BillingChannel,
    pub status: BillingOrderStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remark_code: Option<String>,
    /// Server-proxied personal QR code image path (e.g. `/v1/billing/qrcode/alipay`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub qr_image_url: Option<String>,
    /// Fallback external DoloPay cashier URL.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cashier_url: Option<String>,
    pub expires_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paid_at: Option<i64>,
    pub created_at: i64,
}

/// Response for `POST /v1/billing/orders/{order_id}/mark-paid`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct MarkPaidResponse {
    pub order_id: Uuid,
    pub status: BillingOrderStatus,
    pub message: String,
}

/// Response for `GET /v1/billing/orders`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct BillingOrdersListResponse {
    pub orders: Vec<BillingOrderDto>,
}

/// Minimum supported client version per platform.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct MetaMinClientVersions {
    pub desktop: String,
    pub weapp: String,
    pub h5: String,
}

/// Server metadata & capability discovery payload.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct MetaResponse {
    pub service: String,
    pub api_version: String,
    pub protocol_version: u16,
    pub login_methods: Vec<String>,
    pub min_client_versions: MetaMinClientVersions,
    pub features: MetaFeatureFlags,
    pub server_time_ms: i64,
}

/// Liveness / readiness check response.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct HealthResponse {
    pub ok: bool,
    pub service: String,
    pub version: String,
    pub timestamp_ms: i64,
}

// ---------------------------------------------------------------------------
// Inbox / Site Messages DTOs
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "snake_case")]
pub enum MessageCategory {
    System,
    Membership,
    Promo,
    Content,
}

impl MessageCategory {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::System => "system",
            Self::Membership => "membership",
            Self::Promo => "promo",
            Self::Content => "content",
        }
    }
}

impl FromStr for MessageCategory {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "system" => Ok(Self::System),
            "membership" => Ok(Self::Membership),
            "promo" => Ok(Self::Promo),
            "content" => Ok(Self::Content),
            other => Err(format!("unknown message category: {other}")),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "snake_case")]
pub enum MessageSource {
    Direct,
    Campaign,
}

impl MessageSource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Direct => "direct",
            Self::Campaign => "campaign",
        }
    }
}

impl FromStr for MessageSource {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "direct" => Ok(Self::Direct),
            "campaign" => Ok(Self::Campaign),
            other => Err(format!("unknown message source: {other}")),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "snake_case")]
pub enum MessageActionType {
    #[default]
    None,
    OpenUpgrade,
    OpenUrl,
    OpenSync,
}

impl MessageActionType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::OpenUpgrade => "open_upgrade",
            Self::OpenUrl => "open_url",
            Self::OpenSync => "open_sync",
        }
    }
}

impl FromStr for MessageActionType {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "none" | "" => Ok(Self::None),
            "open_upgrade" => Ok(Self::OpenUpgrade),
            "open_url" => Ok(Self::OpenUrl),
            "open_sync" => Ok(Self::OpenSync),
            other => Err(format!("unknown message action_type: {other}")),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct InboxMessageDto {
    pub id: Uuid,
    pub source: MessageSource,
    pub category: MessageCategory,
    pub title: String,
    pub body: String,
    pub action_type: MessageActionType,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action_target: Option<String>,
    pub read: bool,
    pub created_at: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct InboxListResponse {
    pub messages: Vec<InboxMessageDto>,
    pub unread_count: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct UnreadCountResponse {
    pub unread_count: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct MessageRef {
    pub id: Uuid,
    pub source: MessageSource,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct MarkMessagesReadRequest {
    #[serde(default)]
    pub all: bool,
    #[serde(default)]
    pub items: Vec<MessageRef>,
}

/// Single masked referral record returned by `GET /v1/me/referral`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct ReferralRecordDto {
    pub invitee_nickname_masked: String,
    pub reward_days: u32,
    pub created_at: i64,
}

/// Summary of the user's referral program status (`GET /v1/me/referral`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct ReferralSummaryResponse {
    pub referral_code: String,
    pub referred_by_bound: bool,
    pub referral_count: u32,
    pub referral_reward_days: u32,
    pub max_annual_referrals: u32,
    pub reward_days_per_referral: u32,
    #[serde(default)]
    pub records: Vec<ReferralRecordDto>,
}

/// Request body for `POST /v1/me/referral/bind`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct BindReferralRequest {
    pub code: String,
}

/// Response body for `POST /v1/me/referral/bind`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct BindReferralResponse {
    pub bound: bool,
    pub inviter_days: u32,
    pub invitee_days: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<i64>,
}

/// Single entry in the AI compute credit ledger (`GET /v1/me/credits`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct CreditLedgerEntryDto {
    pub id: String,
    pub delta: i64,
    pub balance_after: i64,
    pub reason: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ref_id: Option<String>,
    pub created_at: i64,
}

/// Response body for `GET /v1/me/credits`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[serde(rename_all = "camelCase")]
pub struct CreditWalletResponse {
    pub balance: i64,
    #[serde(default)]
    pub entries: Vec<CreditLedgerEntryDto>,
}
