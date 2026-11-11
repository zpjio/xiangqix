//! Built-in connect platform descriptors (extensible registry).

use serde::{Deserialize, Serialize};

/// How to match a top-level window for a platform.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct WindowMatcher {
    /// Substring match against window title (UTF-16 on Windows). Empty = ignore.
    pub title_contains: String,
    /// Exact or substring class name. Empty = ignore.
    pub class_contains: String,
}

/// Descriptor for a connectable client (not a network protocol adapter).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct PlatformDescriptor {
    pub id: String,
    pub display_name: String,
    /// Relative scheme directory name under the schemes root.
    pub default_scheme_dir: String,
    pub window_matchers: Vec<WindowMatcher>,
    /// Executable base names (case-insensitive), e.g. `QQXiangqi.exe`.
    #[serde(default)]
    pub process_names: Vec<String>,
    /// Optional default cell size hint (px) when calibrating.
    pub default_cell: Option<u32>,
}

/// Built-in platforms. Add new clients here + a `schemes/<id>/` skeleton.
pub fn builtin_platforms() -> Vec<PlatformDescriptor> {
    vec![
        PlatformDescriptor {
            id: "tiantian_pc".into(),
            display_name: "天天象棋 (PC)".into(),
            default_scheme_dir: "tiantian_pc".into(),
            window_matchers: vec![
                WindowMatcher {
                    title_contains: "天天象棋".into(),
                    class_contains: String::new(),
                },
                WindowMatcher {
                    title_contains: "QQXiangqi".into(),
                    class_contains: String::new(),
                },
            ],
            // Placeholder names; correct on live Windows installs as needed.
            process_names: vec![
                "QQXiangqi.exe".into(),
                "xiangqi.exe".into(),
                "天天象棋.exe".into(),
            ],
            default_cell: Some(32),
        },
        PlatformDescriptor {
            id: "jj_pc".into(),
            display_name: "JJ象棋 (PC)".into(),
            default_scheme_dir: "jj_pc".into(),
            window_matchers: vec![
                WindowMatcher {
                    title_contains: "JJ象棋".into(),
                    class_contains: String::new(),
                },
                WindowMatcher {
                    title_contains: "JJ棋牌".into(),
                    class_contains: String::new(),
                },
            ],
            process_names: vec![
                "JJChess.exe".into(),
                "JJXiangqi.exe".into(),
                "JJGame.exe".into(),
            ],
            default_cell: Some(32),
        },
        PlatformDescriptor {
            id: "custom".into(),
            display_name: "自定义".into(),
            default_scheme_dir: "custom".into(),
            window_matchers: vec![],
            process_names: vec![],
            default_cell: Some(32),
        },
    ]
}

pub fn platform_by_id(id: &str) -> Option<PlatformDescriptor> {
    builtin_platforms().into_iter().find(|p| p.id == id)
}

fn exe_base_eq(a: &str, b: &str) -> bool {
    let norm = |s: &str| {
        s.rsplit(['/', '\\'])
            .next()
            .unwrap_or(s)
            .to_ascii_lowercase()
    };
    norm(a) == norm(b)
}

/// Title/class matchers OR process-name match. Empty matchers+names → all titled.
pub fn window_matches_platform(w: &crate::WindowInfo, platform: &PlatformDescriptor) -> bool {
    if platform.window_matchers.is_empty() && platform.process_names.is_empty() {
        return true;
    }
    let title_hit = platform.window_matchers.iter().any(|m| {
        let title_ok = m.title_contains.is_empty() || w.title.contains(&m.title_contains);
        let class_ok = m.class_contains.is_empty() || w.class_name.contains(&m.class_contains);
        title_ok && class_ok
    });
    if title_hit {
        return true;
    }
    if w.exe_name.is_empty() {
        return false;
    }
    platform
        .process_names
        .iter()
        .any(|n| exe_base_eq(&w.exe_name, n))
}
