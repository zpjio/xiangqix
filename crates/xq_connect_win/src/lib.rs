//! Connect / 连线 sidecar skeleton (P3).
//!
//! Clean-room reimplementation target: Shark V2.5.3 behavior (window pick →
//! calibrate → PrintWindow/BitBlt → template match → board diffs over IPC).
//! No Shark binaries or `.skcc` assets are bundled.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct ConnectSchemeMeta {
    pub name: String,
    pub platform: String,
    /// Path to user-owned templates directory (not Shark presets).
    pub templates_dir: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub enum ConnectEvent {
    BoardFen { fen: String },
    MoveUci { uci: String },
    Status { message: String },
    Error { message: String },
}

#[derive(Clone, Debug, Default)]
pub struct ConnectSidecar {
    pub active: bool,
    pub scheme: Option<ConnectSchemeMeta>,
}

impl ConnectSidecar {
    pub fn select_scheme(&mut self, scheme: ConnectSchemeMeta) {
        self.scheme = Some(scheme);
    }

    pub fn start(&mut self) -> Result<(), String> {
        if self.scheme.is_none() {
            return Err("请先选择连线方案".into());
        }
        self.active = true;
        Ok(())
    }

    pub fn stop(&mut self) {
        self.active = false;
    }

    /// Placeholder tick — real capture/match lands in later P3 work.
    pub fn poll(&self) -> Vec<ConnectEvent> {
        if !self.active {
            return Vec::new();
        }
        vec![ConnectEvent::Status {
            message: "sidecar idle: capture/template match not implemented yet".into(),
        }]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requires_scheme() {
        let mut s = ConnectSidecar::default();
        assert!(s.start().is_err());
        s.select_scheme(ConnectSchemeMeta {
            name: "demo".into(),
            platform: "local".into(),
            templates_dir: "./templates".into(),
        });
        assert!(s.start().is_ok());
        assert!(!s.poll().is_empty());
    }
}
