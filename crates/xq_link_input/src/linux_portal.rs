use std::sync::atomic::AtomicBool;

use crate::{InputCaps, InputError, InputPlan, PointerDriver, ScreenPx};

pub struct WaylandPortalDriver;

impl PointerDriver for WaylandPortalDriver {
    fn capabilities(&self) -> InputCaps {
        InputCaps {
            foreground: false,
            background: false,
            drag: false,
            requires_permission: true,
            permission_granted: false,
            note: "Wayland 会话下桌面输入驱动暂仅支持观棋/辅助模式，请在 X11 会话或人工走棋"
                .to_string(),
        }
    }

    fn cursor(&self) -> Option<ScreenPx> {
        None
    }

    fn execute(
        &mut self,
        _plan: &InputPlan,
        _expected_window_id: Option<u64>,
        _abort_flag: &AtomicBool,
    ) -> Result<(), InputError> {
        Err(InputError::Unsupported(
            "Wayland 暂不支持跨窗前台注入，已保护性降级为观棋/辅助提示".into(),
        ))
    }
}
