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
    pub can_autoplay: bool,
}

impl LinkAccess {
    pub const DENIED: Self = Self {
        can_observe: false,
        can_autoplay: false,
    };
}

/// Pure gate: signed-in → observe; non-`free` plan → autoplay.
pub fn evaluate(signed_in: bool, plan_code: Option<&str>) -> LinkAccess {
    let can_observe = signed_in;
    let can_autoplay = signed_in
        && plan_code
            .map(|code| {
                let trimmed = code.trim();
                !trimmed.is_empty() && !trimmed.eq_ignore_ascii_case("free")
            })
            .unwrap_or(false);
    LinkAccess {
        can_observe,
        can_autoplay,
    }
}

pub fn from_cloud(
    app: &AppHandle,
    games: &GamesState,
    cloud: &CloudSyncState,
) -> LinkAccess {
    let (signed_in, plan_code) = cloud_sync::peek_link_credentials(app, games, cloud);
    evaluate(signed_in, plan_code.as_deref())
}

pub fn deny_observe_msg() -> &'static str {
    "请先登录后再使用连线"
}

pub fn deny_autoplay_msg() -> &'static str {
    "自动走棋为付费会员功能，请登录并升级会员后启用"
}

/// Clamp config mode according to access (Assist→Observe always via validate).
pub fn clamp_config_mode(cfg: &mut LinkConfig, access: LinkAccess) {
    cfg.mode = cfg.mode.normalized();
    if cfg.mode == LinkMode::AutoPlay && !access.can_autoplay {
        cfg.mode = LinkMode::Observe;
    }
}

/// After logout / entitlements drop: stop session or demote AutoPlay.
pub fn enforce_after_auth_change(
    app: &AppHandle,
    link: &LinkState,
    access: LinkAccess,
) {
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
        let a = evaluate(false, None);
        assert!(!a.can_observe);
        assert!(!a.can_autoplay);
        let a = evaluate(false, Some("member"));
        assert!(!a.can_observe);
        assert!(!a.can_autoplay);
    }

    #[test]
    fn free_can_observe_only() {
        let a = evaluate(true, Some("free"));
        assert!(a.can_observe);
        assert!(!a.can_autoplay);
        let a = evaluate(true, None);
        assert!(a.can_observe);
        assert!(!a.can_autoplay);
    }

    #[test]
    fn paid_can_autoplay() {
        let a = evaluate(true, Some("member"));
        assert!(a.can_observe);
        assert!(a.can_autoplay);
        let a = evaluate(true, Some("pro"));
        assert!(a.can_autoplay);
        let a = evaluate(true, Some("FREE"));
        assert!(!a.can_autoplay);
    }

    #[test]
    fn clamp_strips_autoplay_without_access() {
        let mut cfg = LinkConfig::default();
        cfg.mode = LinkMode::AutoPlay;
        clamp_config_mode(&mut cfg, evaluate(true, Some("free")));
        assert_eq!(cfg.mode, LinkMode::Observe);

        cfg.mode = LinkMode::Assist;
        clamp_config_mode(&mut cfg, evaluate(true, Some("member")));
        assert_eq!(cfg.mode, LinkMode::Observe);
    }
}
