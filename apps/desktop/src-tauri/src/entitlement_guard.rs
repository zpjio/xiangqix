//! Cryptographic Ed25519 entitlement lease verification and backend Rust capability gates.
//!
//! Prevents DevTools / WebView tampering from bypassing paid gates (AI Coach, Live Broadcast,
//! Link AutoPlay) and rejects unsigned/forged entitlement payloads when the release Ed25519
//! verifying key (`XIANGQIX_ENTITLEMENT_PUBKEY_HEX`) is embedded at build time.

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::cloud_sync::{self, CloudSyncState};
use crate::games_cmd::GamesState;

mod embedded_pubkey {
    include!(concat!(env!("OUT_DIR"), "/entitlement_pubkey.rs"));
}

#[derive(Clone, Debug, Deserialize)]
struct LeaseHeader {
    alg: String,
    typ: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntitlementLeaseClaims {
    pub iss: String,
    pub sub: String,
    pub sid: String,
    pub plan_code: String,
    pub expires_at: Option<i64>,
    pub link_auto_play: bool,
    pub ai_coach: bool,
    #[serde(default)]
    pub ai_coach_daily: u32,
    pub live_broadcast: bool,
    pub iat: i64,
    pub exp: i64,
}

pub fn has_embedded_pubkey() -> bool {
    embedded_pubkey::HAS_ENTITLEMENT_PUBKEY
}

pub fn embedded_verifying_key() -> Option<VerifyingKey> {
    if !embedded_pubkey::HAS_ENTITLEMENT_PUBKEY {
        return None;
    }
    VerifyingKey::from_bytes(&embedded_pubkey::ENTITLEMENT_PUBKEY).ok()
}

pub fn now_unix_sec() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Verifies an Ed25519-signed `XQ-ENT` entitlement lease against a given verifying key.
pub fn verify_lease_with_key(
    key: &VerifyingKey,
    token: &str,
    expected_user_id: Option<&str>,
    now_sec: i64,
) -> Result<EntitlementLeaseClaims, String> {
    let mut parts = token.trim().split('.');
    let header_b64 = parts.next().ok_or("权益凭证格式无效")?;
    let claims_b64 = parts.next().ok_or("权益凭证格式无效")?;
    let sig_b64 = parts.next().ok_or("权益凭证格式无效")?;
    if parts.next().is_some() {
        return Err("权益凭证格式无效".to_string());
    }

    let header_bytes = URL_SAFE_NO_PAD
        .decode(header_b64)
        .map_err(|_| "权益凭证头部编码无效".to_string())?;
    let header: LeaseHeader =
        serde_json::from_slice(&header_bytes).map_err(|_| "权益凭证头部解析失败".to_string())?;
    if header.alg != "EdDSA" || header.typ != "XQ-ENT" {
        return Err("权益凭证算法或类型不受支持".to_string());
    }

    let sig_bytes = URL_SAFE_NO_PAD
        .decode(sig_b64)
        .map_err(|_| "权益凭证签名编码无效".to_string())?;
    let sig_arr: [u8; 64] = sig_bytes
        .try_into()
        .map_err(|_| "权益凭证签名长度无效".to_string())?;
    let sig = Signature::from_bytes(&sig_arr);

    let signing_input = format!("{header_b64}.{claims_b64}");
    key.verify(signing_input.as_bytes(), &sig)
        .map_err(|_| "权益凭证签名校验失败".to_string())?;

    let claims_bytes = URL_SAFE_NO_PAD
        .decode(claims_b64)
        .map_err(|_| "权益凭证载荷编码无效".to_string())?;
    let claims: EntitlementLeaseClaims =
        serde_json::from_slice(&claims_bytes).map_err(|_| "权益凭证载荷解析失败".to_string())?;

    if claims.iss != "xiangqix-server" {
        return Err("权益凭证签发方不受信任".to_string());
    }
    if claims.exp <= now_sec {
        return Err("权益凭证已过期，请联网刷新会员状态".to_string());
    }
    if now_sec.saturating_add(86_400) < claims.iat {
        return Err("系统时间异常落后于权益签发时间，请校准时间后重试".to_string());
    }
    if let Some(uid) = expected_user_id {
        if !uid.trim().is_empty() && !claims.sub.eq_ignore_ascii_case(uid.trim()) {
            return Err("权益凭证与当前登录账号不匹配".to_string());
        }
    }
    Ok(claims)
}

/// Verifies an entitlement lease using the build-time embedded Ed25519 verifying key.
pub fn verify_embedded_lease(
    token: &str,
    expected_user_id: Option<&str>,
) -> Result<EntitlementLeaseClaims, String> {
    let key =
        embedded_verifying_key().ok_or_else(|| "当前构建未嵌入服务端权益验签公钥".to_string())?;
    verify_lease_with_key(&key, token, expected_user_id, now_unix_sec())
}

/// Non-blocking snapshot check for local HTTP endpoints (MCP / SSE) to prevent
/// config-file tampering or post-logout/post-expiry bypass without blocking the request thread.
pub fn is_ai_coach_entitled_now(app: &AppHandle) -> bool {
    let games_state = app.state::<GamesState>();
    let cloud_state = app.state::<CloudSyncState>();
    let snap = cloud_sync::peek_entitlement_snapshot(app, games_state.inner(), cloud_state.inner());
    snap.signed_in && snap.ai_coach
}

pub fn is_live_broadcast_entitled_now(app: &AppHandle) -> bool {
    let games_state = app.state::<GamesState>();
    let cloud_state = app.state::<CloudSyncState>();
    let snap = cloud_sync::peek_entitlement_snapshot(app, games_state.inner(), cloud_state.inner());
    snap.signed_in && snap.live_broadcast
}

fn require_ai_coach_blocking(app: &AppHandle) -> Result<(), String> {
    let games_state = app.state::<GamesState>();
    let cloud_state = app.state::<CloudSyncState>();
    let snap = cloud_sync::peek_entitlement_snapshot(app, games_state.inner(), cloud_state.inner());
    if !snap.signed_in {
        return Err("请先登录象棋X云端账号后再使用 AI 教练功能".to_string());
    }
    if snap.ai_coach {
        return Ok(());
    }
    let _ = cloud_sync::try_refresh_entitlements_blocking(
        app,
        games_state.inner(),
        cloud_state.inner(),
    );
    let refreshed =
        cloud_sync::peek_entitlement_snapshot(app, games_state.inner(), cloud_state.inner());
    if refreshed.signed_in && refreshed.ai_coach {
        Ok(())
    } else {
        Err("AI 教练深度讲棋需要象棋X Pro 权益（常规本地引擎分析与复盘可继续免费使用）".to_string())
    }
}

fn require_live_broadcast_blocking(app: &AppHandle) -> Result<(), String> {
    let games_state = app.state::<GamesState>();
    let cloud_state = app.state::<CloudSyncState>();
    let snap = cloud_sync::peek_entitlement_snapshot(app, games_state.inner(), cloud_state.inner());
    if !snap.signed_in {
        return Err("请先登录象棋X云端账号后再使用直播数字人功能".to_string());
    }
    if snap.live_broadcast {
        return Ok(());
    }
    let _ = cloud_sync::try_refresh_entitlements_blocking(
        app,
        games_state.inner(),
        cloud_state.inner(),
    );
    let refreshed =
        cloud_sync::peek_entitlement_snapshot(app, games_state.inner(), cloud_state.inner());
    if refreshed.signed_in && refreshed.live_broadcast {
        Ok(())
    } else {
        Err("数字人直播推流为年卡/终身专属功能，本地观棋与引擎分析可继续免费使用".to_string())
    }
}

/// Enforces Pro / Paid membership in Rust before executing AI Coach commands.
pub async fn require_ai_coach(app: &AppHandle) -> Result<(), String> {
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || require_ai_coach_blocking(&app_clone))
        .await
        .map_err(|e| format!("会员权益校验任务失败：{e}"))?
}

/// Enforces Annual / Lifetime membership in Rust before executing Live Broadcast commands.
pub async fn require_live_broadcast(app: &AppHandle) -> Result<(), String> {
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || require_live_broadcast_blocking(&app_clone))
        .await
        .map_err(|e| format!("会员权益校验任务失败：{e}"))?
}
#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    fn make_token(sk: &SigningKey, typ: &str, claims: &EntitlementLeaseClaims) -> String {
        let header = format!(r#"{{"alg":"EdDSA","typ":"{typ}","kid":"01020304"}}"#);
        let h_b64 = URL_SAFE_NO_PAD.encode(header.as_bytes());
        let c_b64 = URL_SAFE_NO_PAD.encode(serde_json::to_vec(claims).unwrap());
        let input = format!("{h_b64}.{c_b64}");
        let sig = sk.sign(input.as_bytes());
        let s_b64 = URL_SAFE_NO_PAD.encode(sig.to_bytes());
        format!("{input}.{s_b64}")
    }

    #[test]
    fn verify_lease_roundtrip_and_rejections() {
        let sk = SigningKey::from_bytes(&[7u8; 32]);
        let vk = sk.verifying_key();
        let claims = EntitlementLeaseClaims {
            iss: "xiangqix-server".to_string(),
            sub: "user-123".to_string(),
            sid: "sess-456".to_string(),
            plan_code: "pro_yearly".to_string(),
            expires_at: Some(1_800_000_000_000),
            link_auto_play: true,
            ai_coach: true,
            ai_coach_daily: 150,
            live_broadcast: true,
            iat: 1_700_000_000,
            exp: 1_700_086_400,
        };
        let tok = make_token(&sk, "XQ-ENT", &claims);
        let parsed = verify_lease_with_key(&vk, &tok, Some("user-123"), 1_700_000_100).unwrap();
        assert_eq!(parsed, claims);

        // Wrong user ID rejected
        assert!(verify_lease_with_key(&vk, &tok, Some("user-999"), 1_700_000_100).is_err());
        // Expired lease rejected
        assert!(verify_lease_with_key(&vk, &tok, Some("user-123"), 1_700_086_400).is_err());
        // Wrong typ (e.g. access JWT) rejected
        let wrong_typ = make_token(&sk, "JWT", &claims);
        assert!(verify_lease_with_key(&vk, &wrong_typ, Some("user-123"), 1_700_000_100).is_err());
        // Tampered payload rejected
        let mut parts: Vec<&str> = tok.split('.').collect();
        let mut forged = claims.clone();
        forged.plan_code = "lifetime".to_string();
        let forged_b64 = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&forged).unwrap());
        parts[1] = &forged_b64;
        assert!(
            verify_lease_with_key(&vk, &parts.join("."), Some("user-123"), 1_700_000_100).is_err()
        );
        // Untrusted issuer rejected
        let mut bad_iss = claims.clone();
        bad_iss.iss = "evil-issuer".to_string();
        let bad_iss_tok = make_token(&sk, "XQ-ENT", &bad_iss);
        assert!(verify_lease_with_key(&vk, &bad_iss_tok, Some("user-123"), 1_700_000_100).is_err());
        // Large backward clock skew rejected (>24h before iat)
        assert!(verify_lease_with_key(&vk, &tok, Some("user-123"), claims.iat - 90_000).is_err());
    }
}
