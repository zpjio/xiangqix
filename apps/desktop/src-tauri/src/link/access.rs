//! Link feature access — single adjudication point for account gates.
//!
//! WebView UI is UX only; Rust host commands must call [`evaluate`] /
//! [`from_cloud`] before starting a session or enabling AutoPlay.

use serde::Serialize;
use tauri::AppHandle;
use xq_link_core::config::{LinkConfig, LinkMode};
use xq_link_core::event::Command;

use crate::cloud_sync::{self, CloudSyncState};
use crate::games_cmd::GamesState;
use crate::link::LinkState;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkAccess {
    pub can_observe: bool,
    pub can_camera: bool,
    pub can_autoplay: bool,
}

impl LinkAccess {
    pub const DENIED: Self = Self {
        can_observe: false,
        can_camera: false,
        can_autoplay: false,
    };
}

/// Pure gate: signed-in → observe; Pro monthly+ → camera; yearly/lifetime (`link_auto_play`) → autoplay.
pub fn evaluate(signed_in: bool, can_camera_pro: bool, link_auto_play: bool) -> LinkAccess {
    let can_observe = signed_in;
    let can_camera = signed_in && (can_camera_pro || link_auto_play);
    let can_autoplay = signed_in && link_auto_play;
    LinkAccess {
        can_observe,
        can_camera,
        can_autoplay,
    }
}

pub fn from_cloud(app: &AppHandle, games: &GamesState, cloud: &CloudSyncState) -> LinkAccess {
    let snap = cloud_sync::peek_entitlement_snapshot(app, games, cloud);
    evaluate(
        snap.signed_in,
        snap.is_pro || snap.link_auto_play,
        snap.link_auto_play,
    )
}

pub(crate) fn is_active_camera(link: &LinkState) -> bool {
    if !link.status_snapshot().active {
        return false;
    }
    link.active_cache_key
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|k| k.starts_with("camera_")))
        .unwrap_or(false)
}

pub fn deny_observe_msg() -> &'static str {
    "请先登录后再使用连线"
}

pub fn deny_camera_msg() -> &'static str {
    "摄像头俯拍观棋为象棋X Pro 会员功能，请登录并升级会员后使用"
}

pub fn deny_autoplay_msg() -> &'static str {
    "连线自动下棋仅对 Pro 年卡 / 终身版开放，请登录并升级年卡后启用"
}

/// Clamp config mode according to access (Assist→Observe always via validate).
pub fn clamp_config_mode(cfg: &mut LinkConfig, access: LinkAccess) {
    cfg.mode = cfg.mode.normalized();
    if cfg.mode == LinkMode::AutoPlay && !access.can_autoplay {
        cfg.mode = LinkMode::Observe;
    }
}

/// After logout / entitlements drop: stop session or demote AutoPlay.
pub fn enforce_after_auth_change(app: &AppHandle, link: &LinkState, access: LinkAccess) {
    if !access.can_observe {
        link.stop(app);
        if let Ok(mut cfg) = link.get_config(app) {
            if cfg.mode == LinkMode::AutoPlay {
                cfg.mode = LinkMode::Observe;
                let _ = link.save_config(app, &cfg);
            }
        }
        return;
    }

    if !access.can_camera && is_active_camera(link) {
        link.stop(app);
        return;
    }

    if !access.can_autoplay {
        let _ = link.send_command(Command::ConfirmAutoPlaySession { confirmed: false });
        let _ = link.send_command(Command::SetMode {
            mode: LinkMode::Observe,
        });
        if let Ok(mut cfg) = link.get_config(app) {
            if cfg.mode == LinkMode::AutoPlay {
                cfg.mode = LinkMode::Observe;
                let _ = link.save_config(app, &cfg);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unsigned_cannot_use_link() {
        let a = evaluate(false, false, false);
        assert!(!a.can_observe);
        assert!(!a.can_camera);
        assert!(!a.can_autoplay);
        let a = evaluate(false, true, true);
        assert!(!a.can_observe);
        assert!(!a.can_camera);
        assert!(!a.can_autoplay);
    }

    #[test]
    fn free_can_observe_only() {
        let a = evaluate(true, false, false);
        assert!(a.can_observe);
        assert!(!a.can_camera);
        assert!(!a.can_autoplay);
    }

    #[test]
    fn free_with_cloud_ai_coach_cannot_use_camera() {
        // Simulates free account where features.ai_coach=true (3/day trial) but is_pro=false.
        let is_pro = false;
        let link_auto_play = false;
        let a = evaluate(true, is_pro || link_auto_play, link_auto_play);
        assert!(a.can_observe);
        assert!(!a.can_camera);
        assert!(!a.can_autoplay);
    }

    #[test]
    fn monthly_pro_can_use_camera_not_autoplay() {
        let a = evaluate(true, true, false);
        assert!(a.can_observe);
        assert!(a.can_camera);
        assert!(!a.can_autoplay);
    }

    #[test]
    fn yearly_or_lifetime_can_camera_and_autoplay() {
        let a = evaluate(true, true, true);
        assert!(a.can_observe);
        assert!(a.can_camera);
        assert!(a.can_autoplay);
    }

    #[test]
    fn clamp_strips_autoplay_without_access() {
        let mut cfg = LinkConfig {
            mode: LinkMode::AutoPlay,
            ..LinkConfig::default()
        };
        clamp_config_mode(&mut cfg, evaluate(true, false, false));
        assert_eq!(cfg.mode, LinkMode::Observe);

        cfg.mode = LinkMode::Assist;
        clamp_config_mode(&mut cfg, evaluate(true, true, true));
        assert_eq!(cfg.mode, LinkMode::Observe);
    }
}
