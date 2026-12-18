//! Focus-independent AutoPlay emergency stop monitor.
//!
//! Supplements Tauri's `global_shortcut` registration with a lightweight OS-level
//! key-state poller (`GetAsyncKeyState` on Windows, `CGEventSourceKeyState` on macOS)
//! plus a top-left screen-corner mouse fail-safe (`(0, 0)`). This ensures AutoPlay can
//! always be paused immediately even when keyboard focus stays on the external chess
//! window or when global hotkey registration is blocked by another app or privilege
//! boundary.

use std::thread;
use std::time::{Duration, Instant};

use tauri::AppHandle;
use xq_link_core::event::PauseReason;
use xq_link_core::session::Command;

use crate::link::LinkState;

const IDLE_POLL_MS: u64 = 150;
const ACTIVE_POLL_MS: u64 = 30;
const CONFIG_REFRESH_MS: u64 = 1000;
const CORNER_CONFIRM_TICKS: u8 = 2;

/// Spawns a daemon thread that monitors OS-level emergency hotkey presses and
/// top-left corner cursor slams whenever an AutoPlay link session is active.
pub fn spawn(app: AppHandle, link_state: LinkState) {
    let _ = thread::Builder::new()
        .name("xq-link-emergency-monitor".to_string())
        .spawn(move || {
            let cursor_driver = xq_link_input::default_driver();
            let mut prev_hotkey_down = false;
            let mut corner_ticks: u8 = 0;
            let mut corner_latched = false;
            let mut cached_hotkey: Option<xq_link_input::ParsedHotkey> = None;
            let mut last_cfg_refresh: Option<Instant> = None;

            loop {
                let snap = link_state.status_snapshot();
                if !snap.active || !snap.autoplay_active {
                    prev_hotkey_down = false;
                    corner_ticks = 0;
                    corner_latched = false;
                    last_cfg_refresh = None;
                    thread::sleep(Duration::from_millis(IDLE_POLL_MS));
                    continue;
                }

                let should_refresh = match last_cfg_refresh {
                    None => true,
                    Some(ts) => ts.elapsed() >= Duration::from_millis(CONFIG_REFRESH_MS),
                };
                if should_refresh {
                    let raw = link_state
                        .get_config(&app)
                        .map(|c| c.advanced.emergency_hotkey)
                        .unwrap_or_else(|_| "CommandOrControl+Alt+P".to_string());
                    cached_hotkey = xq_link_input::parse_hotkey(&raw);
                    last_cfg_refresh = Some(Instant::now());
                }

                let hotkey_down = cached_hotkey
                    .as_ref()
                    .is_some_and(xq_link_input::is_hotkey_pressed);
                if hotkey_down && !prev_hotkey_down {
                    let _ = link_state.send_command(Command::Pause {
                        reason: PauseReason::EmergencyHotkey,
                    });
                }
                prev_hotkey_down = hotkey_down;

                if let Some(pos) = cursor_driver.cursor() {
                    if xq_link_input::is_cursor_in_failsafe_corner(
                        pos,
                        xq_link_input::DEFAULT_FAILSAFE_CORNER_PX,
                    ) {
                        corner_ticks = corner_ticks.saturating_add(1);
                        if corner_ticks >= CORNER_CONFIRM_TICKS && !corner_latched {
                            corner_latched = true;
                            let _ = link_state.send_command(Command::Pause {
                                reason: PauseReason::UserIntervention,
                            });
                        }
                    } else {
                        corner_ticks = 0;
                        corner_latched = false;
                    }
                }

                thread::sleep(Duration::from_millis(ACTIVE_POLL_MS));
            }
        });
}
