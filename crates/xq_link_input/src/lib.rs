//! Cross-platform pointer actuation abstraction, smooth trajectory builder, and safety guards.

pub mod engine;
pub mod hotkey;
pub mod motion;

#[cfg(target_os = "linux")]
pub mod linux_portal;
#[cfg(target_os = "linux")]
pub mod linux_x11;
#[cfg(target_os = "macos")]
pub mod mac;
#[cfg(target_os = "windows")]
pub mod win;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

pub use hotkey::{
    is_cursor_in_failsafe_corner, is_hotkey_pressed, parse_hotkey, ParsedHotkey,
    DEFAULT_FAILSAFE_CORNER_PX,
};
pub use motion::{build_move_plan, build_target_only_click_plan, MotionProfile};

#[derive(Debug, thiserror::Error)]
pub enum InputError {
    #[error("input permission denied: {0}")]
    PermissionDenied(String),
    #[error("target window is not in foreground")]
    TargetNotForeground,
    #[error("目标棋盘部分超出屏幕可视区域，请将外部棋盘窗口完整移入屏幕内后再继续")]
    TargetOffScreen,
    #[error("user moved pointer during execution")]
    UserIntervened,
    #[error("input action aborted")]
    Aborted,
    #[error("unsupported input capability: {0}")]
    Unsupported(String),
    #[error("platform input error: {0}")]
    Platform(String),
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct ScreenPx {
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MouseButton {
    Left,
    Right,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MoveGesture {
    #[default]
    Click,
    Drag,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum InputAction {
    MoveTo {
        pos: ScreenPx,
        step_delay_ms: u32,
        dragging: bool,
    },
    MouseDown(MouseButton),
    MouseUp(MouseButton),
    WaitMs(u32),
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct InputPlan {
    pub actions: Vec<InputAction>,
    pub target_from: ScreenPx,
    pub target_to: ScreenPx,
    pub gesture: MoveGesture,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InputCaps {
    pub foreground: bool,
    pub background: bool,
    pub drag: bool,
    pub requires_permission: bool,
    pub permission_granted: bool,
    pub note: String,
}

pub trait PointerDriver: Send {
    fn capabilities(&self) -> InputCaps;
    fn cursor(&self) -> Option<ScreenPx>;
    fn execute(
        &mut self,
        plan: &InputPlan,
        expected_window_id: Option<u64>,
        abort_flag: &AtomicBool,
    ) -> Result<(), InputError>;
    /// Optional platform-specific diagnostic note explaining the most recent failure
    /// (e.g. which window covered the target on macOS).
    fn last_diagnostic(&self) -> Option<String> {
        None
    }
}

/// Deterministic no-op driver that records all plans for tests and previews.
#[derive(Clone, Debug, Default)]
pub struct DryRunDriver {
    pub recorded: Arc<Mutex<Vec<InputPlan>>>,
}

impl DryRunDriver {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn take_plans(&self) -> Vec<InputPlan> {
        let mut g = self.recorded.lock().expect("dryrun mutex");
        std::mem::take(&mut *g)
    }
}

impl PointerDriver for DryRunDriver {
    fn capabilities(&self) -> InputCaps {
        InputCaps {
            foreground: true,
            background: true,
            drag: true,
            requires_permission: false,
            permission_granted: true,
            note: "DryRun 模拟输入驱动".to_string(),
        }
    }

    fn cursor(&self) -> Option<ScreenPx> {
        None
    }

    fn execute(
        &mut self,
        plan: &InputPlan,
        _expected_window_id: Option<u64>,
        abort_flag: &AtomicBool,
    ) -> Result<(), InputError> {
        if abort_flag.load(Ordering::Relaxed) {
            return Err(InputError::Aborted);
        }
        self.recorded
            .lock()
            .expect("dryrun mutex")
            .push(plan.clone());
        Ok(())
    }
}

pub fn default_driver() -> Box<dyn PointerDriver> {
    #[cfg(target_os = "macos")]
    {
        Box::new(engine::ActuatorEngine::new(mac::MacBackend::new()))
    }
    #[cfg(target_os = "windows")]
    {
        Box::new(engine::ActuatorEngine::new(win::WinBackend::new()))
    }
    #[cfg(target_os = "linux")]
    {
        // Prefer X11/XWayland whenever DISPLAY is available. Pure Wayland
        // (no DISPLAY) falls back to the Portal stub which refuses injection.
        if std::env::var_os("DISPLAY").is_some() {
            Box::new(engine::ActuatorEngine::new(linux_x11::X11Backend::new()))
        } else {
            Box::new(linux_portal::WaylandPortalDriver)
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        Box::new(DryRunDriver::new())
    }
}

pub fn check_input_permission() -> bool {
    #[cfg(target_os = "macos")]
    {
        mac::check_permission()
    }
    #[cfg(not(target_os = "macos"))]
    {
        default_driver().capabilities().permission_granted
    }
}

/// Bring the target external window to the foreground (switching macOS Spaces if needed).
pub fn activate_window(window_id: u64) -> Result<(), InputError> {
    use engine::PlatformBackend;
    #[cfg(target_os = "macos")]
    {
        let mut backend = mac::MacBackend::new();
        backend.activate_window(window_id)
    }
    #[cfg(target_os = "windows")]
    {
        let mut backend = win::WinBackend::new();
        backend.activate_window(window_id)
    }
    #[cfg(target_os = "linux")]
    {
        if std::env::var_os("DISPLAY").is_some() {
            let mut backend = linux_x11::X11Backend::new();
            backend.activate_window(window_id)
        } else {
            Err(InputError::Unsupported(
                "当前 Wayland 环境不支持自动置前外部窗口".into(),
            ))
        }
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = window_id;
        Err(InputError::Unsupported(
            "当前平台不支持自动激活外部窗口".into(),
        ))
    }
}

pub fn open_input_permission_settings() -> Result<(), InputError> {
    #[cfg(target_os = "macos")]
    {
        mac::open_permission_settings()
    }
    #[cfg(not(target_os = "macos"))]
    {
        Err(InputError::Unsupported(
            "当前系统无需单独开启输入权限设置".into(),
        ))
    }
}

/// Returns true when the current process is already running with elevated (Administrator) privileges.
pub fn is_process_elevated() -> bool {
    #[cfg(target_os = "windows")]
    {
        win::is_current_process_elevated()
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

/// Returns true on Windows when the target window runs at a higher integrity level than
/// XiangqiX, meaning UIPI will block `SendInput` unless XiangqiX relaunches as administrator.
pub fn target_window_requires_elevation(window_id: u64) -> bool {
    #[cfg(target_os = "windows")]
    {
        win::target_window_requires_elevation(window_id)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = window_id;
        false
    }
}

/// Spawns an elevated copy of the current executable via UAC (`ShellExecuteW("runas")`).
pub fn relaunch_as_administrator() -> Result<(), InputError> {
    #[cfg(target_os = "windows")]
    {
        win::relaunch_as_administrator()
    }
    #[cfg(not(target_os = "windows"))]
    {
        Err(InputError::Unsupported(
            "当前系统不支持以管理员身份重启".into(),
        ))
    }
}

/// Keeps the host process responsive in the background (prevents OS timer
/// coalescing / App Nap while a live link session is tracking an external board).
pub struct ActivityGuard {
    #[cfg(target_os = "macos")]
    _inner: mac::MacActivityGuard,
}

pub fn acquire_background_activity(reason: &str) -> ActivityGuard {
    #[cfg(target_os = "macos")]
    {
        ActivityGuard {
            _inner: mac::MacActivityGuard::new(reason),
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = reason;
        ActivityGuard {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn curved_click_and_drag_plans_hit_targets_within_jitter_and_abort() {
        let profile = MotionProfile::default();
        let from = ScreenPx { x: 200.0, y: 300.0 };
        let to = ScreenPx { x: 450.0, y: 500.0 };

        let click_plan = build_move_plan(None, from, to, MoveGesture::Click, &profile, 77);
        assert!(click_plan.actions.len() >= 10);
        let downs = click_plan
            .actions
            .iter()
            .filter(|a| matches!(a, InputAction::MouseDown(_)))
            .count();
        let ups = click_plan
            .actions
            .iter()
            .filter(|a| matches!(a, InputAction::MouseUp(_)))
            .count();
        assert_eq!(downs, 2);
        assert_eq!(ups, 2);

        let last_move = click_plan
            .actions
            .iter()
            .rev()
            .find_map(|a| match a {
                InputAction::MoveTo { pos, .. } => Some(*pos),
                _ => None,
            })
            .unwrap();
        assert!((last_move.x - to.x).abs() <= profile.jitter_px + 0.1);
        assert!((last_move.y - to.y).abs() <= profile.jitter_px + 0.1);

        let drag_plan = build_move_plan(
            Some(ScreenPx { x: 100.0, y: 100.0 }),
            from,
            to,
            MoveGesture::Drag,
            &profile,
            99,
        );
        assert!(drag_plan
            .actions
            .iter()
            .any(|a| matches!(a, InputAction::MoveTo { dragging: true, .. })));

        let mut driver = DryRunDriver::new();
        let abort = AtomicBool::new(false);
        driver.execute(&click_plan, None, &abort).unwrap();
        assert_eq!(driver.take_plans().len(), 1);

        abort.store(true, Ordering::Relaxed);
        assert!(matches!(
            driver.execute(&click_plan, None, &abort),
            Err(InputError::Aborted)
        ));
    }

    #[cfg(not(target_os = "windows"))]
    #[test]
    fn non_windows_elevation_helpers_are_safe_noops() {
        assert!(!is_process_elevated());
        assert!(!target_window_requires_elevation(12345));
        assert!(matches!(
            relaunch_as_administrator(),
            Err(InputError::Unsupported(_))
        ));
    }
}
