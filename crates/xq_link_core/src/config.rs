use serde::{Deserialize, Serialize};
use xq_book::SelectionPolicy;
use xq_link_input::{MotionProfile, MoveGesture};
use xq_link_vision::{BoardGeometry, Orientation, RecognitionStrategy};

use crate::pacing::PacingParams;
use crate::time::TimeControl;

pub const BRAND_ID: &str = "xiangqix.com";
pub const ASSET_LICENSE: &str = "XiangqiX-Asset-1.0";
pub const CURRENT_RISK_NOTICE_VERSION: u32 = 1;

pub const RISK_NOTICE_TEXT: &str = "自动走棋功能仅建议用于个人人机练习与复盘研究。在第三方在线对弈平台开启自动走棋可能违反平台用户协议，存在被平台检测、限权或封号的风险；本软件不包含任何反作弊规避能力，使用自动走棋产生的一切后果与责任由用户本人自行承担。";

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum AutoPlayRiskAck {
    #[default]
    None,
    Accepted {
        version: u32,
        accepted_at_unix_ms: u64,
    },
}

impl AutoPlayRiskAck {
    pub fn is_current(&self) -> bool {
        matches!(
            self,
            AutoPlayRiskAck::Accepted { version, .. } if *version == CURRENT_RISK_NOTICE_VERSION
        )
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LinkMode {
    #[default]
    Observe,
    /// Deprecated alias of [`LinkMode::Observe`]; retained for older saved configs.
    /// New writes should use `Observe` (hints are always shown in the desktop UI).
    Assist,
    AutoPlay,
}

impl LinkMode {
    /// Collapse deprecated `Assist` into `Observe`.
    pub fn normalized(self) -> Self {
        match self {
            LinkMode::Assist => LinkMode::Observe,
            other => other,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StylePreset {
    Fast,
    #[default]
    Balanced,
    Calm,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecognitionMode {
    #[default]
    Auto,
    TemplateOnly,
    AiEnhanced,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdvancedConfig {
    pub time_control: TimeControl,
    pub use_cloud_book: bool,
    pub cloud_book_endpoint: Option<String>,
    pub cloud_timeout_ms: u64,
    pub book_max_ply: u32,
    pub book_policy: SelectionPolicy,
    pub book_score_drop_limit_cp: i32,
    pub enable_ponder: bool,
    pub emergency_hotkey: String,
    pub move_gesture: MoveGesture,
    pub restore_cursor: bool,
    pub animation_wait_ms: u64,
    pub debounce_frames: u32,
    pub mintime_ms: u64,
    pub model_mirror_url: Option<String>,
    pub active_model_id: Option<String>,
    pub export_dataset_opt_in: bool,
    #[serde(default)]
    pub auto_continue_new_game: bool,
}

impl Default for AdvancedConfig {
    fn default() -> Self {
        Self {
            time_control: TimeControl::default(),
            use_cloud_book: false,
            cloud_book_endpoint: None,
            cloud_timeout_ms: 1800,
            book_max_ply: 20,
            book_policy: SelectionPolicy::default(),
            book_score_drop_limit_cp: 40,
            enable_ponder: true,
            emergency_hotkey: "CommandOrControl+Alt+P".to_string(),
            move_gesture: MoveGesture::Click,
            restore_cursor: false,
            animation_wait_ms: 120,
            debounce_frames: 1,
            mintime_ms: 80,
            model_mirror_url: None,
            active_model_id: None,
            export_dataset_opt_in: false,
            auto_continue_new_game: false,
        }
    }
}

fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkConfig {
    pub schema_version: u32,
    pub brand: String,
    pub mode: LinkMode,
    pub style: StylePreset,
    pub use_opening_book: bool,
    pub recognition: RecognitionMode,
    #[serde(default = "default_true")]
    pub sync_board: bool,
    /// `None` = auto (Observe enables study MultiPV analysis; AutoPlay disables it to avoid dual-engine contention).
    #[serde(default)]
    pub sync_study_analysis: Option<bool>,
    /// Auto-enter the compact Mini HUD window when AutoPlay starts (opt-in, default false).
    #[serde(default)]
    pub auto_mini_on_auto_play: bool,
    pub autoplay_risk_ack: AutoPlayRiskAck,
    pub advanced: AdvancedConfig,
}

impl Default for LinkConfig {
    fn default() -> Self {
        Self {
            schema_version: 1,
            brand: BRAND_ID.to_string(),
            mode: LinkMode::Observe,
            style: StylePreset::Balanced,
            use_opening_book: true,
            recognition: RecognitionMode::Auto,
            sync_board: true,
            sync_study_analysis: None,
            auto_mini_on_auto_play: false,
            autoplay_risk_ack: AutoPlayRiskAck::None,
            advanced: AdvancedConfig::default(),
        }
    }
}

impl LinkConfig {
    pub fn derived_recognition_strategy(&self) -> RecognitionStrategy {
        match self.recognition {
            RecognitionMode::Auto => RecognitionStrategy::Hybrid,
            RecognitionMode::TemplateOnly => RecognitionStrategy::TemplateOnly,
            RecognitionMode::AiEnhanced => RecognitionStrategy::DetectorOnly,
        }
    }

    pub fn derived_pacing(&self) -> PacingParams {
        let motion = match self.style {
            StylePreset::Fast => MotionProfile {
                move_duration_min_ms: 95,
                move_duration_max_ms: 175,
                press_hold_min_ms: 35,
                press_hold_max_ms: 65,
                click_gap_min_ms: 45,
                click_gap_max_ms: 95,
                jitter_px: 1.5,
                curve_arc_ratio: 0.05,
                restore_cursor: self.advanced.restore_cursor,
            },
            StylePreset::Balanced => MotionProfile {
                move_duration_min_ms: 140,
                move_duration_max_ms: 260,
                press_hold_min_ms: 45,
                press_hold_max_ms: 90,
                click_gap_min_ms: 70,
                click_gap_max_ms: 150,
                jitter_px: 2.0,
                curve_arc_ratio: 0.08,
                restore_cursor: self.advanced.restore_cursor,
            },
            StylePreset::Calm => MotionProfile {
                move_duration_min_ms: 200,
                move_duration_max_ms: 350,
                press_hold_min_ms: 60,
                press_hold_max_ms: 110,
                click_gap_min_ms: 100,
                click_gap_max_ms: 210,
                jitter_px: 2.5,
                curve_arc_ratio: 0.10,
                restore_cursor: self.advanced.restore_cursor,
            },
        };

        match self.style {
            StylePreset::Fast => PacingParams {
                mu_opening_ms: 380.0,
                mu_midgame_ms: 850.0,
                mu_endgame_ms: 600.0,
                sigma: 0.25,
                min_ms: 220,
                max_ms: 3500,
                motion,
            },
            StylePreset::Balanced => PacingParams {
                mu_opening_ms: 650.0,
                mu_midgame_ms: 1650.0,
                mu_endgame_ms: 1100.0,
                sigma: 0.30,
                min_ms: 400,
                max_ms: 7500,
                motion,
            },
            StylePreset::Calm => PacingParams {
                mu_opening_ms: 1000.0,
                mu_midgame_ms: 2800.0,
                mu_endgame_ms: 1850.0,
                sigma: 0.35,
                min_ms: 650,
                max_ms: 14_000,
                motion,
            },
        }
    }

    pub fn validate(&mut self) {
        self.schema_version = 1;
        self.mode = self.mode.normalized();
        if self.brand.trim().is_empty() {
            self.brand = BRAND_ID.to_string();
        }
        self.advanced.cloud_timeout_ms = self.advanced.cloud_timeout_ms.clamp(200, 5000);
        // Migrate the legacy 800ms timeout (shorter than chessdb.cn's ~950ms TTFB)
        // and top_k=3 default so existing installs pick up reliable cloud & varied openings.
        if self.advanced.cloud_timeout_ms == 800 {
            self.advanced.cloud_timeout_ms = 1800;
        }
        if matches!(
            self.advanced.book_policy,
            SelectionPolicy::WeightedRandom {
                top_k: 3,
                temperature,
            } if (temperature - 1.0).abs() < 1e-6
        ) {
            self.advanced.book_policy = SelectionPolicy::default();
        }
        self.advanced.book_max_ply = self.advanced.book_max_ply.clamp(0, 60);
        self.advanced.book_score_drop_limit_cp =
            self.advanced.book_score_drop_limit_cp.clamp(0, 300);
        // Migrate the original factory follow-speed triad so existing installs pick up
        // the faster Observe defaults (changing Rust defaults alone never rewrites disk).
        if self.advanced.debounce_frames == 2
            && self.advanced.mintime_ms == 180
            && self.advanced.animation_wait_ms == 240
        {
            self.advanced.debounce_frames = 1;
            self.advanced.mintime_ms = 80;
            self.advanced.animation_wait_ms = 120;
        }
        self.advanced.debounce_frames = self.advanced.debounce_frames.clamp(1, 10);
        self.advanced.mintime_ms = self.advanced.mintime_ms.clamp(0, 5000);
        self.advanced.animation_wait_ms = self.advanced.animation_wait_ms.clamp(0, 2000);
        if self.advanced.emergency_hotkey.trim().is_empty() {
            self.advanced.emergency_hotkey = "CommandOrControl+Alt+P".to_string();
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetProfile {
    pub schema_version: u32,
    pub brand: String,
    pub id: String,
    pub name: String,
    pub app_name: String,
    pub title_regex: String,
    pub geometry: Option<BoardGeometry>,
    pub orientation: Option<Orientation>,
    pub move_gesture: MoveGesture,
    pub animation_wait_ms: u64,
    pub recognition: RecognitionMode,
}

impl TargetProfile {
    pub fn new(id: impl Into<String>, name: impl Into<String>) -> Self {
        Self {
            schema_version: 1,
            brand: BRAND_ID.to_string(),
            id: id.into(),
            name: name.into(),
            app_name: String::new(),
            title_regex: String::new(),
            geometry: None,
            orientation: None,
            move_gesture: MoveGesture::Click,
            animation_wait_ms: 120,
            recognition: RecognitionMode::Auto,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_normalizes_assist_to_observe() {
        let mut cfg = LinkConfig {
            mode: LinkMode::Assist,
            ..LinkConfig::default()
        };
        cfg.validate();
        assert_eq!(cfg.mode, LinkMode::Observe);
    }

    #[test]
    fn assist_roundtrips_as_observe_after_validate() {
        let raw = r#"{"schemaVersion":1,"brand":"xiangqix.com","mode":"assist","style":"balanced","useOpeningBook":true,"recognition":"auto","autoplayRiskAck":{"status":"none"},"advanced":{"timeControl":{"baseMs":600000,"incrementMs":5000,"perMoveMs":null,"byoyomiMs":null},"useCloudBook":true,"cloudBookEndpoint":null,"cloudTimeoutMs":800,"bookMaxPly":20,"bookPolicy":"best","bookScoreDropLimitCp":40,"enablePonder":true,"emergencyHotkey":"CommandOrControl+Alt+P","moveGesture":"click","restoreCursor":false,"animationWaitMs":240,"debounceFrames":2,"mintimeMs":180,"modelMirrorUrl":null,"activeModelId":null,"exportDatasetOptIn":false}}"#;
        let mut cfg: LinkConfig = serde_json::from_str(raw).expect("parse");
        assert_eq!(cfg.mode, LinkMode::Assist);
        cfg.validate();
        assert_eq!(cfg.mode, LinkMode::Observe);
        assert_eq!(cfg.advanced.debounce_frames, 1);
        assert_eq!(cfg.advanced.mintime_ms, 80);
        assert_eq!(cfg.advanced.animation_wait_ms, 120);
        assert!(cfg.sync_board);
        assert_eq!(cfg.sync_study_analysis, None);
    }

    #[test]
    fn validate_migrates_legacy_follow_speed_defaults() {
        let mut cfg = LinkConfig::default();
        cfg.advanced.debounce_frames = 2;
        cfg.advanced.mintime_ms = 180;
        cfg.advanced.animation_wait_ms = 240;
        cfg.validate();
        assert_eq!(cfg.advanced.debounce_frames, 1);
        assert_eq!(cfg.advanced.mintime_ms, 80);
        assert_eq!(cfg.advanced.animation_wait_ms, 120);
        assert!(cfg.sync_board);
        assert_eq!(cfg.sync_study_analysis, None);
    }

    #[test]
    fn validate_preserves_custom_follow_speed() {
        let mut cfg = LinkConfig::default();
        cfg.advanced.debounce_frames = 3;
        cfg.advanced.mintime_ms = 180;
        cfg.advanced.animation_wait_ms = 240;
        cfg.validate();
        assert_eq!(cfg.advanced.debounce_frames, 3);
        assert_eq!(cfg.advanced.mintime_ms, 180);
        assert_eq!(cfg.advanced.animation_wait_ms, 240);
    }

    #[test]
    fn validate_migrates_legacy_book_timeout_and_top_k_while_preserving_custom() {
        let mut legacy = LinkConfig::default();
        legacy.advanced.cloud_timeout_ms = 800;
        legacy.advanced.book_policy = SelectionPolicy::WeightedRandom {
            top_k: 3,
            temperature: 1.0,
        };
        legacy.validate();
        assert_eq!(legacy.advanced.cloud_timeout_ms, 1800);
        assert_eq!(
            legacy.advanced.book_policy,
            SelectionPolicy::WeightedRandom {
                top_k: 6,
                temperature: 1.0,
            }
        );

        let mut custom = LinkConfig::default();
        custom.advanced.cloud_timeout_ms = 1200;
        custom.advanced.book_policy = SelectionPolicy::Best;
        custom.validate();
        assert_eq!(custom.advanced.cloud_timeout_ms, 1200);
        assert_eq!(custom.advanced.book_policy, SelectionPolicy::Best);
    }

    #[test]
    fn recognition_mode_maps_to_expected_strategy() {
        let mut cfg = LinkConfig {
            recognition: RecognitionMode::Auto,
            ..LinkConfig::default()
        };
        assert_eq!(
            cfg.derived_recognition_strategy(),
            RecognitionStrategy::Hybrid
        );
        cfg.recognition = RecognitionMode::TemplateOnly;
        assert_eq!(
            cfg.derived_recognition_strategy(),
            RecognitionStrategy::TemplateOnly
        );
        cfg.recognition = RecognitionMode::AiEnhanced;
        assert_eq!(
            cfg.derived_recognition_strategy(),
            RecognitionStrategy::DetectorOnly
        );
    }
}
