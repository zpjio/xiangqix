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
    /// Client likely plays piece-move animation; default `wait_animate` on.
    #[serde(default)]
    pub assume_animation: bool,
    /// Experimental / fragile host (mini-program, flash, emulator).
    #[serde(default)]
    pub experimental: bool,
}

fn matcher(title: &str) -> WindowMatcher {
    WindowMatcher {
        title_contains: title.into(),
        class_contains: String::new(),
    }
}

/// Built-in platforms. Add new clients here + a `schemes/<id>/` skeleton.
pub fn builtin_platforms() -> Vec<PlatformDescriptor> {
    vec![
        PlatformDescriptor {
            id: "tiantian_pc".into(),
            display_name: "天天象棋 (PC)".into(),
            default_scheme_dir: "tiantian_pc".into(),
            window_matchers: vec![matcher("天天象棋"), matcher("QQXiangqi")],
            process_names: vec![
                "QQXiangqi.exe".into(),
                "xiangqi.exe".into(),
                "天天象棋.exe".into(),
            ],
            default_cell: Some(32),
            assume_animation: true,
            experimental: false,
        },
        PlatformDescriptor {
            id: "qq_xinxiang".into(),
            display_name: "QQ新象".into(),
            default_scheme_dir: "qq_xinxiang".into(),
            window_matchers: vec![matcher("QQ新象"), matcher("新象棋")],
            process_names: vec!["QQXiangqi.exe".into(), "XinXiang.exe".into()],
            default_cell: Some(32),
            assume_animation: true,
            experimental: false,
        },
        PlatformDescriptor {
            id: "jj_pc".into(),
            display_name: "JJ象棋 (PC)".into(),
            default_scheme_dir: "jj_pc".into(),
            window_matchers: vec![matcher("JJ象棋"), matcher("JJ棋牌")],
            process_names: vec![
                "JJChess.exe".into(),
                "JJXiangqi.exe".into(),
                "JJGame.exe".into(),
            ],
            default_cell: Some(32),
            assume_animation: true,
            experimental: false,
        },
        PlatformDescriptor {
            id: "yitian_pc".into(),
            display_name: "弈天".into(),
            default_scheme_dir: "yitian_pc".into(),
            window_matchers: vec![matcher("弈天"), matcher("弈天棋")],
            process_names: vec!["YiTian.exe".into(), "yitian.exe".into()],
            default_cell: Some(32),
            assume_animation: false,
            experimental: false,
        },
        PlatformDescriptor {
            id: "yuanyou_pc".into(),
            display_name: "元游新象棋".into(),
            default_scheme_dir: "yuanyou_pc".into(),
            window_matchers: vec![matcher("元游"), matcher("新象棋")],
            process_names: vec!["YuanYou.exe".into(), "Chess.exe".into()],
            default_cell: Some(32),
            assume_animation: true,
            experimental: false,
        },
        PlatformDescriptor {
            id: "boke_pc".into(),
            display_name: "波克城市".into(),
            default_scheme_dir: "boke_pc".into(),
            window_matchers: vec![matcher("波克"), matcher("波克城市")],
            process_names: vec!["Boke.exe".into(), "BokeCity.exe".into()],
            default_cell: Some(32),
            assume_animation: true,
            experimental: false,
        },
        PlatformDescriptor {
            id: "chinagame_pc".into(),
            display_name: "中国游戏中心".into(),
            default_scheme_dir: "chinagame_pc".into(),
            window_matchers: vec![matcher("中国游戏中心"), matcher("游戏中心")],
            process_names: vec!["ChinaGame.exe".into(), "CGChess.exe".into()],
            default_cell: Some(32),
            assume_animation: true,
            experimental: false,
        },
        PlatformDescriptor {
            id: "tongcheng_pc".into(),
            display_name: "同城游电脑版".into(),
            default_scheme_dir: "tongcheng_pc".into(),
            window_matchers: vec![matcher("同城游"), matcher("同城象棋")],
            process_names: vec!["TongCheng.exe".into(), "TCChess.exe".into()],
            default_cell: Some(32),
            assume_animation: true,
            experimental: false,
        },
        PlatformDescriptor {
            id: "qq_flash".into(),
            display_name: "QQ象棋 Flash".into(),
            default_scheme_dir: "qq_flash".into(),
            window_matchers: vec![matcher("QQ象棋"), matcher("象棋")],
            process_names: vec!["FlashPlayer.exe".into(), "plugin-container.exe".into()],
            default_cell: Some(32),
            assume_animation: true,
            experimental: true,
        },
        PlatformDescriptor {
            id: "boxiang_sim".into(),
            display_name: "猩猩模拟博雅 (480×800)".into(),
            default_scheme_dir: "boxiang_sim".into(),
            window_matchers: vec![matcher("博雅"), matcher("480"), matcher("模拟器")],
            process_names: vec![
                "Nox.exe".into(),
                "LdVBoxHeadless.exe".into(),
                "MEmu.exe".into(),
            ],
            default_cell: Some(28),
            assume_animation: true,
            experimental: true,
        },
        PlatformDescriptor {
            id: "jj_mini".into(),
            display_name: "JJ象棋小程序（实验）".into(),
            default_scheme_dir: "jj_mini".into(),
            window_matchers: vec![matcher("微信"), matcher("JJ象棋")],
            process_names: vec!["WeChat.exe".into(), "Weixin.exe".into()],
            default_cell: Some(32),
            assume_animation: true,
            experimental: true,
        },
        PlatformDescriptor {
            id: "weile_mini".into(),
            display_name: "微乐象棋小程序（实验）".into(),
            default_scheme_dir: "weile_mini".into(),
            window_matchers: vec![matcher("微信"), matcher("微乐")],
            process_names: vec!["WeChat.exe".into(), "Weixin.exe".into()],
            default_cell: Some(32),
            assume_animation: true,
            experimental: true,
        },
        PlatformDescriptor {
            id: "tiantian_mini".into(),
            display_name: "天天象棋小程序（实验）".into(),
            default_scheme_dir: "tiantian_mini".into(),
            window_matchers: vec![matcher("微信"), matcher("天天象棋")],
            process_names: vec!["WeChat.exe".into(), "Weixin.exe".into()],
            default_cell: Some(32),
            assume_animation: true,
            experimental: true,
        },
        PlatformDescriptor {
            id: "custom".into(),
            display_name: "自定义".into(),
            default_scheme_dir: "custom".into(),
            window_matchers: vec![],
            process_names: vec![],
            default_cell: Some(32),
            assume_animation: false,
            experimental: false,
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

/// Hit from scanning all non-custom platforms.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct DetectedConnectTarget {
    pub platform_id: String,
    pub platform_name: String,
    pub window: crate::WindowInfo,
    pub experimental: bool,
}

/// Enumerate top windows and match against every built-in platform (skip `custom`).
///
/// Each HWND appears at most once. Prefer non-experimental platforms when several match.
pub fn detect_connect_targets(windows: &[crate::WindowInfo]) -> Vec<DetectedConnectTarget> {
    let mut best: std::collections::BTreeMap<usize, DetectedConnectTarget> =
        std::collections::BTreeMap::new();
    for p in builtin_platforms() {
        if p.id == "custom" {
            continue;
        }
        for w in windows {
            if !window_matches_platform(w, &p) {
                continue;
            }
            let candidate = DetectedConnectTarget {
                platform_id: p.id.clone(),
                platform_name: p.display_name.clone(),
                window: w.clone(),
                experimental: p.experimental,
            };
            match best.get(&w.hwnd) {
                None => {
                    best.insert(w.hwnd, candidate);
                }
                Some(prev) if prev.experimental && !candidate.experimental => {
                    best.insert(w.hwnd, candidate);
                }
                Some(_) => {}
            }
        }
    }
    best.into_values().collect()
}
