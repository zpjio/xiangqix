//! Entity ID validation, deterministic conflict copy IDs, and game fingerprinting.

use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::limits::MAX_ENTITY_ID_LEN;

/// Fixed UUIDv5 namespace for deterministic conflict-copy IDs.
pub const CONFLICT_COPY_NAMESPACE: Uuid =
    Uuid::from_u128(0x9b6d_3c4a_7e81_4f2b_a1d5_8c0e_4f6a_2b19);

/// Canonical initial position key (`board side`) when `start_fen` is empty.
pub const STANDARD_START_FEN_KEY: &str =
    "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w";

/// Validates that `id` is non-empty, <= `MAX_ENTITY_ID_LEN`, and contains only `[A-Za-z0-9_:.-]`.
pub fn validate_entity_id(id: &str) -> Result<(), String> {
    if id.is_empty() {
        return Err("entity_id must not be empty".to_string());
    }
    if id.len() > MAX_ENTITY_ID_LEN {
        return Err(format!(
            "entity_id length {} exceeds max {MAX_ENTITY_ID_LEN}",
            id.len()
        ));
    }
    if !id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b':' | b'.' | b'-'))
    {
        return Err("entity_id contains characters outside [A-Za-z0-9_:.-]".to_string());
    }
    Ok(())
}

/// Builds and validates a preference entity ID (`pref:<key>`).
pub fn pref_entity_id(key: &str) -> Result<String, String> {
    if key.is_empty() {
        return Err("pref key must not be empty".to_string());
    }
    let id = format!("pref:{key}");
    validate_entity_id(&id)?;
    Ok(id)
}

/// Derives a deterministic conflict-copy entity ID from the original ID and `mutation_id`.
pub fn conflict_copy_id(entity_id: &str, mutation_id: Uuid) -> String {
    let input = format!("{entity_id}:{mutation_id}");
    let derived = Uuid::new_v5(&CONFLICT_COPY_NAMESPACE, input.as_bytes());
    format!("cc-{derived}")
}

/// Normalize side-to-move token: `r`/`R`/`w` → `w`, everything else → lowercase (`b`).
fn normalize_stm_token(turn: &str) -> &'static str {
    match turn.trim() {
        "w" | "W" | "r" | "R" => "w",
        _ => "b",
    }
}

/// Computes a stable 32-char lowercase hex fingerprint from `start_fen` and mainline UCI moves.
///
/// Format hashed: `xqfp1|<fen_board> <turn>|<mv1> <mv2> ...` (first 16 bytes of SHA-256).
pub fn game_fingerprint(start_fen: &str, mainline_uci: &[&str]) -> String {
    let fen_tokens: Vec<&str> = start_fen.split_whitespace().take(2).collect();
    let fen_key = match fen_tokens.as_slice() {
        [] => STANDARD_START_FEN_KEY.to_string(),
        [board] => format!("{board} w"),
        [board, turn, ..] => format!("{board} {}", normalize_stm_token(turn)),
    };

    let normalized_moves: Vec<String> = mainline_uci
        .iter()
        .map(|mv| mv.trim().to_ascii_lowercase().replace('-', ""))
        .filter(|mv| !mv.is_empty())
        .collect();

    let canonical = format!("xqfp1|{fen_key}|{}", normalized_moves.join(" "));
    let digest = Sha256::digest(canonical.as_bytes());
    hex::encode(&digest[..16])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn entity_id_validation_accepts_expected_and_rejects_bad() {
        assert!(validate_entity_id("game_01-abc.def:1").is_ok());
        assert!(validate_entity_id("").is_err());
        assert!(validate_entity_id("has space").is_err());
        assert!(validate_entity_id("bad/slash").is_err());
        assert!(validate_entity_id(&"a".repeat(MAX_ENTITY_ID_LEN + 1)).is_err());
        assert!(validate_entity_id(&"a".repeat(MAX_ENTITY_ID_LEN)).is_ok());
    }

    #[test]
    fn pref_entity_id_builds_and_validates() {
        assert_eq!(pref_entity_id("boardTheme").unwrap(), "pref:boardTheme");
        assert!(pref_entity_id("").is_err());
        assert!(pref_entity_id("bad key").is_err());
    }

    #[test]
    fn conflict_copy_id_is_deterministic_and_valid() {
        let mid = Uuid::parse_str("550e8400-e29b-41d4-a716-446655440000").unwrap();
        let a = conflict_copy_id("game-1", mid);
        let b = conflict_copy_id("game-1", mid);
        assert_eq!(a, b);
        assert!(a.starts_with("cc-"));
        assert!(validate_entity_id(&a).is_ok());
    }

    #[test]
    fn game_fingerprint_normalizes_fen_and_moves() {
        let fp1 = game_fingerprint(
            "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1",
            &["h2e2", "h9g7", "b0c2"],
        );
        let fp2 = game_fingerprint("", &["H2-E2", " h9-g7 ", "B0C2"]);
        assert_eq!(fp1, fp2);
        assert_eq!(fp1.len(), 32);

        let fp_r = game_fingerprint(
            "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR r - - 0 1",
            &["h2e2", "h9g7", "b0c2"],
        );
        assert_eq!(fp1, fp_r);

        let fp3 = game_fingerprint("", &["b2e2", "h9g7", "b0c2"]);
        assert_ne!(fp1, fp3);
    }
}
