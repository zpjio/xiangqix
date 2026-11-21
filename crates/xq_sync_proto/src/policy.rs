//! Deterministic canonical JSON hashing, mutation validation, and server-side conflict resolution.

use std::fmt;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::ids::{conflict_copy_id, validate_entity_id};
use crate::limits::{MAX_CLOCK_SKEW_MS, MAX_GAME_PAYLOAD_BYTES, MAX_OTHER_PAYLOAD_BYTES};
use crate::types::{
    BookmarkPayloadV1, EntityType, FolderPayloadV1, GamePayloadV1, KvPayloadV1,
    MistakeCardPayloadV1, Mutation, MutationOp, PrefPayloadV1, StoredState,
};

/// Context supplied by the server when evaluating a single mutation.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveContext {
    pub server_now_ms: i64,
    pub device_id: String,
    pub allow_review_sync: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub existing_by_fingerprint: Option<StoredState>,
}

/// Deterministic outcome produced by `resolve` for the server to execute inside a transaction.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Decision {
    #[serde(rename_all = "camelCase")]
    Apply {
        deleted: bool,
        effective_updated_at: i64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        payload: Option<serde_json::Value>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        payload_hash: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        fingerprint: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        dropped_fields: Vec<String>,
    },
    #[serde(rename_all = "camelCase")]
    Merge {
        effective_updated_at: i64,
        payload: serde_json::Value,
        payload_hash: String,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        dropped_fields: Vec<String>,
    },
    #[serde(rename_all = "camelCase")]
    ConflictCopy {
        copy_entity_id: String,
        conflict_of: String,
        effective_updated_at: i64,
        copy_payload: serde_json::Value,
        copy_payload_hash: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        fingerprint: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        dropped_fields: Vec<String>,
    },
    #[serde(rename_all = "camelCase")]
    Duplicate {
        existing_entity_id: String,
        existing_server_version: i64,
    },
    #[serde(rename_all = "camelCase")]
    Superseded { current_server_version: i64 },
}

/// Validation failure returned before conflict evaluation.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PolicyError {
    InvalidEntityId(String),
    NegativeBaseVersion(i64),
    MissingPayload,
    UnexpectedPayloadOnDelete,
    PayloadTooLarge { size: usize, max: usize },
    InvalidPayloadSchema(String),
}

impl PolicyError {
    /// Machine-readable error code for `MutationResult.error_code` and `ProblemDetails.code`.
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidEntityId(_) => "invalid_entity_id",
            Self::NegativeBaseVersion(_) => "invalid_base_version",
            Self::MissingPayload => "missing_payload",
            Self::UnexpectedPayloadOnDelete => "unexpected_payload_on_delete",
            Self::PayloadTooLarge { .. } => "payload_too_large",
            Self::InvalidPayloadSchema(_) => "invalid_payload_schema",
        }
    }
}

impl fmt::Display for PolicyError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidEntityId(msg) => write!(f, "invalid entityId: {msg}"),
            Self::NegativeBaseVersion(v) => write!(f, "baseVersion must be >= 0, got {v}"),
            Self::MissingPayload => f.write_str("upsert mutation requires payload"),
            Self::UnexpectedPayloadOnDelete => {
                f.write_str("delete mutation must not carry payload")
            }
            Self::PayloadTooLarge { size, max } => {
                write!(f, "payload size {size} bytes exceeds limit {max} bytes")
            }
            Self::InvalidPayloadSchema(msg) => write!(f, "invalid payload schema: {msg}"),
        }
    }
}

impl std::error::Error for PolicyError {}

/// Serializes any `serde_json::Value` deterministically with object keys sorted recursively.
///
/// Immune to `serde_json/preserve_order` feature unification in downstream crates.
pub fn canonical_json(value: &serde_json::Value) -> String {
    let mut out = String::new();
    write_canonical_json(value, &mut out);
    out
}

fn write_canonical_json(value: &serde_json::Value, out: &mut String) {
    match value {
        serde_json::Value::Null => out.push_str("null"),
        serde_json::Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        serde_json::Value::Number(n) => out.push_str(&n.to_string()),
        serde_json::Value::String(s) => {
            if let Ok(escaped) = serde_json::to_string(s) {
                out.push_str(&escaped);
            }
        }
        serde_json::Value::Array(arr) => {
            out.push('[');
            for (i, item) in arr.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_canonical_json(item, out);
            }
            out.push(']');
        }
        serde_json::Value::Object(map) => {
            let mut entries: Vec<(&String, &serde_json::Value)> = map.iter().collect();
            entries.sort_by(|a, b| a.0.cmp(b.0));
            out.push('{');
            for (i, (k, v)) in entries.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                if let Ok(escaped_key) = serde_json::to_string(k) {
                    out.push_str(&escaped_key);
                }
                out.push(':');
                write_canonical_json(v, out);
            }
            out.push('}');
        }
    }
}

/// Computes lowercase SHA-256 hex digest of `canonical_json(value)`.
pub fn payload_hash(value: &serde_json::Value) -> String {
    let canonical = canonical_json(value);
    hex::encode(Sha256::digest(canonical.as_bytes()))
}

/// Validates structural invariants, payload size limits, and entity payload schema.
pub fn validate_mutation(mutation: &Mutation) -> Result<(), PolicyError> {
    validate_entity_id(&mutation.entity_id).map_err(PolicyError::InvalidEntityId)?;
    if mutation.base_version < 0 {
        return Err(PolicyError::NegativeBaseVersion(mutation.base_version));
    }

    match mutation.op {
        MutationOp::Delete => {
            if mutation.payload.is_some() {
                return Err(PolicyError::UnexpectedPayloadOnDelete);
            }
            Ok(())
        }
        MutationOp::Upsert => {
            let raw = mutation
                .payload
                .as_ref()
                .ok_or(PolicyError::MissingPayload)?;
            let canonical_len = canonical_json(raw).len();
            let max_bytes = if mutation.entity_type == EntityType::Game {
                MAX_GAME_PAYLOAD_BYTES
            } else {
                MAX_OTHER_PAYLOAD_BYTES
            };
            if canonical_len > max_bytes {
                return Err(PolicyError::PayloadTooLarge {
                    size: canonical_len,
                    max: max_bytes,
                });
            }
            validate_typed_payload(mutation.entity_type, raw)
        }
    }
}

fn validate_typed_payload(
    entity_type: EntityType,
    raw: &serde_json::Value,
) -> Result<(), PolicyError> {
    match entity_type {
        EntityType::Game => {
            let g: GamePayloadV1 = serde_json::from_value(raw.clone())
                .map_err(|e| PolicyError::InvalidPayloadSchema(e.to_string()))?;
            if g.pgn.trim().is_empty() {
                return Err(PolicyError::InvalidPayloadSchema(
                    "game.pgn must not be empty".to_string(),
                ));
            }
            if g.fingerprint.trim().is_empty() {
                return Err(PolicyError::InvalidPayloadSchema(
                    "game.fingerprint must not be empty".to_string(),
                ));
            }
            if g.source.trim().is_empty() {
                return Err(PolicyError::InvalidPayloadSchema(
                    "game.source must not be empty".to_string(),
                ));
            }
        }
        EntityType::Folder => {
            let f: FolderPayloadV1 = serde_json::from_value(raw.clone())
                .map_err(|e| PolicyError::InvalidPayloadSchema(e.to_string()))?;
            if f.name.trim().is_empty() {
                return Err(PolicyError::InvalidPayloadSchema(
                    "folder.name must not be empty".to_string(),
                ));
            }
        }
        EntityType::Bookmark => {
            let b: BookmarkPayloadV1 = serde_json::from_value(raw.clone())
                .map_err(|e| PolicyError::InvalidPayloadSchema(e.to_string()))?;
            if b.entity_type.trim().is_empty() || b.target_ref.trim().is_empty() {
                return Err(PolicyError::InvalidPayloadSchema(
                    "bookmark.entityType and bookmark.targetRef must not be empty".to_string(),
                ));
            }
        }
        EntityType::MistakeCard => {
            let m: MistakeCardPayloadV1 = serde_json::from_value(raw.clone())
                .map_err(|e| PolicyError::InvalidPayloadSchema(e.to_string()))?;
            if m.fen.trim().is_empty()
                || m.bad_move_uci.trim().is_empty()
                || m.best_move_uci.trim().is_empty()
            {
                return Err(PolicyError::InvalidPayloadSchema(
                    "mistake_card fen/badMoveUci/bestMoveUci must not be empty".to_string(),
                ));
            }
        }
        EntityType::Pref => {
            let p: PrefPayloadV1 = serde_json::from_value(raw.clone())
                .map_err(|e| PolicyError::InvalidPayloadSchema(e.to_string()))?;
            if p.key.trim().is_empty() {
                return Err(PolicyError::InvalidPayloadSchema(
                    "pref.key must not be empty".to_string(),
                ));
            }
        }
        EntityType::Kv => {
            let kv: KvPayloadV1 = serde_json::from_value(raw.clone())
                .map_err(|e| PolicyError::InvalidPayloadSchema(e.to_string()))?;
            if kv.namespace.trim().is_empty() || kv.key.trim().is_empty() {
                return Err(PolicyError::InvalidPayloadSchema(
                    "kv.namespace and kv.key must not be empty".to_string(),
                ));
            }
        }
    }
    Ok(())
}

/// Evaluates an incoming `Mutation` against the server's `StoredState` and `ResolveContext`.
pub fn resolve(
    current: Option<&StoredState>,
    mutation: &Mutation,
    ctx: &ResolveContext,
) -> Result<Decision, PolicyError> {
    validate_mutation(mutation)?;

    let eff_ts = if mutation.client_updated_at > ctx.server_now_ms.saturating_add(MAX_CLOCK_SKEW_MS)
    {
        ctx.server_now_ms
    } else {
        mutation.client_updated_at
    };

    let (sanitized_payload, incoming_hash, incoming_fp, dropped_fields) = match mutation.op {
        MutationOp::Delete => (None, None, None, Vec::new()),
        MutationOp::Upsert => {
            let mut val = mutation
                .payload
                .clone()
                .ok_or(PolicyError::MissingPayload)?;
            let mut dropped = Vec::new();
            let mut fp = None;

            if mutation.entity_type == EntityType::Game {
                if !ctx.allow_review_sync {
                    if let Some(obj) = val.as_object_mut() {
                        if let Some(removed) = obj.remove("review") {
                            if !removed.is_null() {
                                dropped.push("review".to_string());
                            }
                        }
                    }
                }
                if let Some(fp_str) = val.get("fingerprint").and_then(|v| v.as_str()) {
                    fp = Some(fp_str.to_string());
                }
            }

            let hash = payload_hash(&val);
            (Some(val), Some(hash), fp, dropped)
        }
    };

    match current {
        None => {
            if mutation.op == MutationOp::Upsert && mutation.entity_type == EntityType::Game {
                if let Some(ref existing) = ctx.existing_by_fingerprint {
                    if !existing.deleted {
                        return Ok(Decision::Duplicate {
                            existing_entity_id: existing.entity_id.clone(),
                            existing_server_version: existing.server_version,
                        });
                    }
                }
            }

            Ok(Decision::Apply {
                deleted: mutation.op == MutationOp::Delete,
                effective_updated_at: eff_ts,
                payload: sanitized_payload,
                payload_hash: incoming_hash,
                fingerprint: incoming_fp,
                dropped_fields,
            })
        }
        Some(cur) => {
            // Fast-forward: client based its mutation on the exact current server version.
            if mutation.base_version == cur.server_version {
                return Ok(Decision::Apply {
                    deleted: mutation.op == MutationOp::Delete,
                    effective_updated_at: eff_ts,
                    payload: sanitized_payload,
                    payload_hash: incoming_hash,
                    fingerprint: incoming_fp,
                    dropped_fields,
                });
            }

            // Stale / concurrent edit handling.
            if mutation.op == MutationOp::Delete && cur.deleted {
                return Ok(Decision::Duplicate {
                    existing_entity_id: cur.entity_id.clone(),
                    existing_server_version: cur.server_version,
                });
            }

            if mutation.op == MutationOp::Upsert && !cur.deleted {
                let cur_hash = cur
                    .payload_hash
                    .clone()
                    .or_else(|| cur.payload.as_ref().map(payload_hash));
                if cur_hash.is_some() && cur_hash == incoming_hash {
                    return Ok(Decision::Duplicate {
                        existing_entity_id: cur.entity_id.clone(),
                        existing_server_version: cur.server_version,
                    });
                }
            }

            match mutation.entity_type {
                EntityType::Game => resolve_stale_game(
                    cur,
                    mutation,
                    eff_ts,
                    sanitized_payload,
                    incoming_hash,
                    incoming_fp,
                    dropped_fields,
                ),
                EntityType::Folder | EntityType::Bookmark | EntityType::Pref | EntityType::Kv => {
                    resolve_lww(
                        cur,
                        mutation,
                        ctx,
                        eff_ts,
                        sanitized_payload,
                        incoming_hash,
                        incoming_fp,
                        dropped_fields,
                    )
                }
                EntityType::MistakeCard => resolve_stale_mistake_card(
                    cur,
                    mutation,
                    ctx,
                    eff_ts,
                    sanitized_payload,
                    incoming_hash,
                    dropped_fields,
                ),
            }
        }
    }
}

fn resolve_stale_game(
    cur: &StoredState,
    mutation: &Mutation,
    eff_ts: i64,
    sanitized_payload: Option<serde_json::Value>,
    incoming_hash: Option<String>,
    incoming_fp: Option<String>,
    dropped_fields: Vec<String>,
) -> Result<Decision, PolicyError> {
    match mutation.op {
        MutationOp::Delete => Ok(Decision::Superseded {
            current_server_version: cur.server_version,
        }),
        MutationOp::Upsert => {
            // Edit beats delete: revive soft-deleted game.
            if cur.deleted {
                return Ok(Decision::Apply {
                    deleted: false,
                    effective_updated_at: eff_ts,
                    payload: sanitized_payload,
                    payload_hash: incoming_hash,
                    fingerprint: incoming_fp,
                    dropped_fields,
                });
            }

            // Divergent concurrent edit: preserve server version and create a conflict copy.
            let raw = sanitized_payload.ok_or(PolicyError::MissingPayload)?;
            let mut copy_game: GamePayloadV1 = serde_json::from_value(raw)
                .map_err(|e| PolicyError::InvalidPayloadSchema(e.to_string()))?;

            let copy_id = conflict_copy_id(&cur.entity_id, mutation.mutation_id);
            copy_game.conflict_of = Some(cur.entity_id.clone());

            let base_title = copy_game
                .title
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("未命名棋谱");
            let suffix = "（冲突副本）";
            copy_game.title = Some(if base_title.ends_with(suffix) {
                base_title.to_string()
            } else {
                format!("{base_title}{suffix}")
            });

            let copy_fp = Some(copy_game.fingerprint.clone());
            let copy_payload = serde_json::to_value(&copy_game)
                .map_err(|e| PolicyError::InvalidPayloadSchema(e.to_string()))?;
            let copy_hash = payload_hash(&copy_payload);

            Ok(Decision::ConflictCopy {
                copy_entity_id: copy_id,
                conflict_of: cur.entity_id.clone(),
                effective_updated_at: eff_ts,
                copy_payload,
                copy_payload_hash: copy_hash,
                fingerprint: copy_fp,
                dropped_fields,
            })
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn resolve_lww(
    cur: &StoredState,
    mutation: &Mutation,
    ctx: &ResolveContext,
    eff_ts: i64,
    sanitized_payload: Option<serde_json::Value>,
    incoming_hash: Option<String>,
    incoming_fp: Option<String>,
    dropped_fields: Vec<String>,
) -> Result<Decision, PolicyError> {
    let incoming_wins =
        (eff_ts, ctx.device_id.as_str()) > (cur.client_updated_at, cur.device_id.as_str());
    if incoming_wins {
        Ok(Decision::Apply {
            deleted: mutation.op == MutationOp::Delete,
            effective_updated_at: eff_ts,
            payload: sanitized_payload,
            payload_hash: incoming_hash,
            fingerprint: incoming_fp,
            dropped_fields,
        })
    } else {
        Ok(Decision::Superseded {
            current_server_version: cur.server_version,
        })
    }
}

fn resolve_stale_mistake_card(
    cur: &StoredState,
    mutation: &Mutation,
    ctx: &ResolveContext,
    eff_ts: i64,
    sanitized_payload: Option<serde_json::Value>,
    incoming_hash: Option<String>,
    dropped_fields: Vec<String>,
) -> Result<Decision, PolicyError> {
    if cur.deleted || mutation.op == MutationOp::Delete {
        return resolve_lww(
            cur,
            mutation,
            ctx,
            eff_ts,
            sanitized_payload,
            incoming_hash,
            None,
            dropped_fields,
        );
    }

    let Some(cur_val) = cur.payload.as_ref() else {
        return resolve_lww(
            cur,
            mutation,
            ctx,
            eff_ts,
            sanitized_payload,
            incoming_hash,
            None,
            dropped_fields,
        );
    };

    let Ok(cur_card) = serde_json::from_value::<MistakeCardPayloadV1>(cur_val.clone()) else {
        return resolve_lww(
            cur,
            mutation,
            ctx,
            eff_ts,
            sanitized_payload,
            incoming_hash,
            None,
            dropped_fields,
        );
    };

    let inc_val = sanitized_payload.ok_or(PolicyError::MissingPayload)?;
    let inc_card: MistakeCardPayloadV1 = serde_json::from_value(inc_val)
        .map_err(|e| PolicyError::InvalidPayloadSchema(e.to_string()))?;

    let incoming_newer =
        (eff_ts, ctx.device_id.as_str()) > (cur.client_updated_at, cur.device_id.as_str());

    let mut merged = if incoming_newer {
        inc_card.clone()
    } else {
        cur_card.clone()
    };

    let use_incoming_srs = match (
        inc_card.review.last_reviewed_at,
        cur_card.review.last_reviewed_at,
    ) {
        (Some(i), Some(c)) => {
            if i != c {
                i > c
            } else {
                incoming_newer
            }
        }
        (Some(_), None) => true,
        (None, Some(_)) => false,
        (None, None) => incoming_newer,
    };

    let srs_src = if use_incoming_srs {
        &inc_card.review
    } else {
        &cur_card.review
    };

    merged.review.count = cur_card.review.count.max(inc_card.review.count);
    merged.review.review_box = srs_src.review_box;
    merged.review.mastered = srs_src.mastered;
    merged.review.last_reviewed_at = srs_src.last_reviewed_at;
    merged.review.next_review_at = srs_src.next_review_at;

    let merged_payload = serde_json::to_value(&merged)
        .map_err(|e| PolicyError::InvalidPayloadSchema(e.to_string()))?;
    let merged_hash = payload_hash(&merged_payload);

    Ok(Decision::Merge {
        effective_updated_at: eff_ts.max(cur.client_updated_at),
        payload: merged_payload,
        payload_hash: merged_hash,
        dropped_fields,
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use uuid::Uuid;

    use super::*;
    use crate::limits::MAX_GAME_PAYLOAD_BYTES;

    fn sample_game_payload() -> serde_json::Value {
        json!({
            "pgn": "[Game \"Chinese Chess\"]\n[Format \"ICCS\"]\n1. h2e2 h9g7 *",
            "fingerprint": "0123456789abcdef0123456789abcdef",
            "title": "中炮对屏风马",
            "source": "library",
            "pinned": false,
            "folderIds": [],
            "tags": [],
            "createdAt": 1700000000000_i64,
            "review": { "accuracyRed": 92.5 }
        })
    }

    fn base_mutation(entity_type: EntityType, payload: Option<serde_json::Value>) -> Mutation {
        Mutation {
            mutation_id: Uuid::parse_str("11111111-1111-4111-8111-111111111111").unwrap(),
            entity_type,
            entity_id: "g-1".to_string(),
            base_version: 0,
            op: if payload.is_some() {
                MutationOp::Upsert
            } else {
                MutationOp::Delete
            },
            client_updated_at: 1700000001000,
            payload,
        }
    }

    #[test]
    fn canonical_json_sorts_nested_keys() {
        let a = json!({"b": 1, "a": {"z": 2, "x": 3}});
        let b = json!({"a": {"x": 3, "z": 2}, "b": 1});
        assert_eq!(canonical_json(&a), canonical_json(&b));
        assert_eq!(payload_hash(&a), payload_hash(&b));
    }

    #[test]
    fn non_member_drops_review_field_on_game_upsert() {
        let mut m = base_mutation(EntityType::Game, Some(sample_game_payload()));
        m.client_updated_at = 1700000001000;
        let ctx = ResolveContext {
            server_now_ms: 1700000005000,
            device_id: "dev-mac".to_string(),
            allow_review_sync: false,
            existing_by_fingerprint: None,
        };
        let decision = resolve(None, &m, &ctx).unwrap();
        match decision {
            Decision::Apply {
                payload,
                dropped_fields,
                ..
            } => {
                assert_eq!(dropped_fields, vec!["review".to_string()]);
                assert!(payload.unwrap().get("review").is_none());
            }
            other => panic!("expected Apply, got {other:?}"),
        }
    }

    #[test]
    fn validation_rejects_bad_ids_and_oversized_payloads() {
        let mut bad_id = base_mutation(EntityType::Folder, Some(json!({"name":"F","createdAt":1})));
        bad_id.entity_id = "bad id/with slash".to_string();
        assert_eq!(
            validate_mutation(&bad_id).unwrap_err().code(),
            "invalid_entity_id"
        );

        let huge_pgn = "1. h2e2 ".repeat(MAX_GAME_PAYLOAD_BYTES / 6);
        let huge_game = base_mutation(
            EntityType::Game,
            Some(json!({
                "pgn": huge_pgn,
                "fingerprint": "0123456789abcdef0123456789abcdef",
                "source": "library",
                "createdAt": 1
            })),
        );
        assert_eq!(
            validate_mutation(&huge_game).unwrap_err().code(),
            "payload_too_large"
        );

        let bad_del = Mutation {
            payload: Some(json!({"name": "x"})),
            op: MutationOp::Delete,
            ..base_mutation(EntityType::Folder, None)
        };
        assert_eq!(
            validate_mutation(&bad_del).unwrap_err().code(),
            "unexpected_payload_on_delete"
        );
    }
}
