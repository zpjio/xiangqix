//! Host capability reporting for cross-platform connect / screenshot vision.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConnectCapabilityReport {
    pub os: String,
    pub session_type: Option<String>,
    /// `"full"` (Windows + `win32-capture`) or `"vision_only"`.
    pub tier: String,
    pub can_pick_window: bool,
    pub can_capture_live_hwnd: bool,
    pub can_auto_move: bool,
    pub can_classify_screenshot: bool,
    pub summary: String,
    pub guidance: String,
}

pub fn detect_host_capabilities() -> ConnectCapabilityReport {
    let os = std::env::consts::OS.to_string();
    let session_type = detect_linux_session_type();
    let full = cfg!(all(feature = "win32-capture", target_os = "windows"));

    if full {
        return ConnectCapabilityReport {
            os,
            session_type,
            tier: "full".into(),
            can_pick_window: true,
            can_capture_live_hwnd: true,
            can_auto_move: true,
            can_classify_screenshot: true,
            summary: "当前平台支持完整桌面连线（真窗截取、观棋同步与可选自动走棋）".into(),
            guidance: "可直接自动检测或点选外部对弈窗口进行连线同步。".into(),
        };
    }

    let (summary, guidance) = match os.as_str() {
        "macos" => (
            "macOS 仅支持静态截图识局（受系统窗口隔离与辅助权限限制，不支持跨应用静默连线）".to_string(),
            "请使用「从图片识别」导入或粘贴棋盘截图，系统将自动识别局面进入拆棋复盘。".to_string(),
        ),
        "linux" => {
            let is_wayland = session_type
                .as_deref()
                .is_some_and(|s| s.eq_ignore_ascii_case("wayland"));
            if is_wayland {
                (
                    "Linux Wayland 会话仅支持静态截图识局（Wayland 协议禁止跨应用静默截窗与鼠标注入）".to_string(),
                    "请使用「从图片识别」导入或粘贴截图识局；若需实验性调试可使用截图识别流程。".to_string(),
                )
            } else {
                (
                    "当前 Linux 构建仅支持静态截图识局（未启用跨窗口捕获与输入注入）".to_string(),
                    "请使用「从图片识别」导入或粘贴棋盘截图快速还原局面。".to_string(),
                )
            }
        }
        "windows" => (
            "当前 Windows 构建未开启 win32-capture 特性，仅支持静态截图识局".to_string(),
            "如需真窗连线，请使用开启 win32-capture 的正式 Windows 安装包；当前可直接使用「从图片识别」。".to_string(),
        ),
        _ => (
            "当前平台仅支持静态截图识局".to_string(),
            "请使用「从图片识别」导入或粘贴棋盘截图还原局面。".to_string(),
        ),
    };

    ConnectCapabilityReport {
        os,
        session_type,
        tier: "vision_only".into(),
        can_pick_window: false,
        can_capture_live_hwnd: false,
        can_auto_move: false,
        can_classify_screenshot: true,
        summary,
        guidance,
    }
}

fn detect_linux_session_type() -> Option<String> {
    if std::env::consts::OS != "linux" {
        return None;
    }
    if let Ok(v) = std::env::var("XDG_SESSION_TYPE") {
        let trimmed = v.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_ascii_lowercase());
        }
    }
    if std::env::var_os("WAYLAND_DISPLAY").is_some() {
        return Some("wayland".into());
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_capability_report_has_consistent_tier_and_flags() {
        let rep = detect_host_capabilities();
        assert!(!rep.os.is_empty());
        assert!(rep.can_classify_screenshot);
        assert!(!rep.summary.is_empty());
        assert!(!rep.guidance.is_empty());
        if cfg!(all(feature = "win32-capture", target_os = "windows")) {
            assert_eq!(rep.tier, "full");
            assert!(rep.can_pick_window);
        } else {
            assert_eq!(rep.tier, "vision_only");
            assert!(!rep.can_pick_window);
        }
    }
}
