//! OS-level emergency hotkey polling and screen-corner fail-safe helpers.
//!
//! Global shortcut hooks (e.g. `RegisterHotKey` on Windows or Carbon hotkeys on macOS)
//! can be silently dropped or blocked when focus remains on an external game window
//! (especially elevated/borderless windows) or when another app claims the shortcut.
//! Polling OS key state directly provides a reliable, focus-independent backup while
//! AutoPlay is active.

use crate::ScreenPx;

/// Default top-left corner hot-zone radius (in logical/screen pixels) that triggers
/// an emergency pause when the user slams the mouse cursor into `(0, 0)`.
pub const DEFAULT_FAILSAFE_CORNER_PX: f64 = 6.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HotkeyKey {
    Letter(char),
    Digit(char),
    Function(u8),
    Escape,
    Space,
    Pause,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ParsedHotkey {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub meta: bool,
    pub key: HotkeyKey,
}

/// Parse a Tauri-style shortcut string (e.g. `"CommandOrControl+Alt+P"`, `"Ctrl+Shift+F12"`)
/// into modifier flags and a primary key.
pub fn parse_hotkey(raw: &str) -> Option<ParsedHotkey> {
    parse_hotkey_for_platform(raw, cfg!(target_os = "macos"))
}

fn parse_hotkey_for_platform(raw: &str, is_macos: bool) -> Option<ParsedHotkey> {
    let mut ctrl = false;
    let mut alt = false;
    let mut shift = false;
    let mut meta = false;
    let mut key: Option<HotkeyKey> = None;

    for part in raw.split('+') {
        let tok = part.trim().to_ascii_lowercase();
        if tok.is_empty() {
            continue;
        }
        match tok.as_str() {
            "commandorcontrol" | "cmdorctrl" => {
                if is_macos {
                    meta = true;
                } else {
                    ctrl = true;
                }
            }
            "control" | "ctrl" => ctrl = true,
            "alt" | "option" => alt = true,
            "shift" => shift = true,
            "command" | "cmd" | "super" | "meta" | "win" => meta = true,
            "esc" | "escape" => key = Some(HotkeyKey::Escape),
            "space" => key = Some(HotkeyKey::Space),
            "pause" => key = Some(HotkeyKey::Pause),
            other => {
                let parsed = parse_primary_key(other)?;
                key = Some(parsed);
            }
        }
    }

    Some(ParsedHotkey {
        ctrl,
        alt,
        shift,
        meta,
        key: key?,
    })
}

fn parse_primary_key(tok: &str) -> Option<HotkeyKey> {
    if let Some(rest) = tok.strip_prefix("key") {
        let ch = single_ascii_char(rest)?;
        if ch.is_ascii_alphabetic() {
            return Some(HotkeyKey::Letter(ch.to_ascii_uppercase()));
        }
    }
    if let Some(rest) = tok.strip_prefix("digit") {
        let ch = single_ascii_char(rest)?;
        if ch.is_ascii_digit() {
            return Some(HotkeyKey::Digit(ch));
        }
    }
    if let Some(ch) = single_ascii_char(tok) {
        if ch.is_ascii_alphabetic() {
            return Some(HotkeyKey::Letter(ch.to_ascii_uppercase()));
        }
        if ch.is_ascii_digit() {
            return Some(HotkeyKey::Digit(ch));
        }
    }
    if let Some(rest) = tok.strip_prefix('f') {
        if let Ok(n) = rest.parse::<u8>() {
            if (1..=12).contains(&n) {
                return Some(HotkeyKey::Function(n));
            }
        }
    }
    None
}

fn single_ascii_char(s: &str) -> Option<char> {
    let mut chars = s.chars();
    let first = chars.next()?;
    if chars.next().is_none() && first.is_ascii() {
        Some(first)
    } else {
        None
    }
}

/// Returns true if the pointer is inside the top-left fail-safe corner `[0..=margin, 0..=margin]`.
pub fn is_cursor_in_failsafe_corner(pos: ScreenPx, margin_px: f64) -> bool {
    let m = margin_px.max(0.0);
    pos.x >= 0.0 && pos.x <= m && pos.y >= 0.0 && pos.y <= m
}

/// Returns true if all modifiers and the primary key of `hotkey` are currently held down
/// at the OS level, regardless of which application window currently holds focus.
pub fn is_hotkey_pressed(hotkey: &ParsedHotkey) -> bool {
    #[cfg(target_os = "windows")]
    {
        win_poll::is_pressed(hotkey)
    }
    #[cfg(target_os = "macos")]
    {
        mac_poll::is_pressed(hotkey)
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = hotkey;
        false
    }
}

#[cfg(target_os = "windows")]
mod win_poll {
    use super::{HotkeyKey, ParsedHotkey};

    const VK_SHIFT: i32 = 0x10;
    const VK_CONTROL: i32 = 0x11;
    const VK_MENU: i32 = 0x12;
    const VK_PAUSE: i32 = 0x13;
    const VK_ESCAPE: i32 = 0x1B;
    const VK_SPACE: i32 = 0x20;
    const VK_LWIN: i32 = 0x5B;
    const VK_RWIN: i32 = 0x5C;
    const VK_F1: i32 = 0x70;

    #[link(name = "user32")]
    extern "system" {
        fn GetAsyncKeyState(v_key: i32) -> i16;
    }

    fn vk_down(vk: i32) -> bool {
        // High-order bit indicates the key is currently down.
        unsafe { (GetAsyncKeyState(vk) as u16 & 0x8000) != 0 }
    }

    fn key_to_vk(key: HotkeyKey) -> Option<i32> {
        match key {
            HotkeyKey::Letter(c) if c.is_ascii_uppercase() => Some(c as i32),
            HotkeyKey::Digit(c) if c.is_ascii_digit() => Some(c as i32),
            HotkeyKey::Function(n) if (1..=12).contains(&n) => Some(VK_F1 + i32::from(n - 1)),
            HotkeyKey::Escape => Some(VK_ESCAPE),
            HotkeyKey::Space => Some(VK_SPACE),
            HotkeyKey::Pause => Some(VK_PAUSE),
            _ => None,
        }
    }

    pub fn is_pressed(hotkey: &ParsedHotkey) -> bool {
        let Some(vk) = key_to_vk(hotkey.key) else {
            return false;
        };
        if !vk_down(vk) {
            return false;
        }
        if hotkey.ctrl && !vk_down(VK_CONTROL) {
            return false;
        }
        if hotkey.alt && !vk_down(VK_MENU) {
            return false;
        }
        if hotkey.shift && !vk_down(VK_SHIFT) {
            return false;
        }
        if hotkey.meta && !(vk_down(VK_LWIN) || vk_down(VK_RWIN)) {
            return false;
        }
        true
    }
}

#[cfg(target_os = "macos")]
mod mac_poll {
    use super::{HotkeyKey, ParsedHotkey};

    // kCGEventSourceStateCombinedSessionState = 0
    const K_CG_EVENT_SOURCE_STATE_COMBINED_SESSION_STATE: i32 = 0;

    // Carbon/HIToolbox virtual key codes (ANSI layout)
    const KVK_COMMAND: u16 = 0x37;
    const KVK_RIGHT_COMMAND: u16 = 0x36;
    const KVK_SHIFT: u16 = 0x38;
    const KVK_RIGHT_SHIFT: u16 = 0x3C;
    const KVK_OPTION: u16 = 0x3A;
    const KVK_RIGHT_OPTION: u16 = 0x3D;
    const KVK_CONTROL: u16 = 0x3B;
    const KVK_RIGHT_CONTROL: u16 = 0x3E;
    const KVK_SPACE: u16 = 0x31;
    const KVK_ESCAPE: u16 = 0x35;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceKeyState(state_id: i32, key: u16) -> bool;
    }

    fn cg_down(code: u16) -> bool {
        unsafe { CGEventSourceKeyState(K_CG_EVENT_SOURCE_STATE_COMBINED_SESSION_STATE, code) }
    }

    fn key_to_kvk(key: HotkeyKey) -> Option<u16> {
        match key {
            HotkeyKey::Letter(c) => match c {
                'A' => Some(0x00),
                'S' => Some(0x01),
                'D' => Some(0x02),
                'F' => Some(0x03),
                'H' => Some(0x04),
                'G' => Some(0x05),
                'Z' => Some(0x06),
                'X' => Some(0x07),
                'C' => Some(0x08),
                'V' => Some(0x09),
                'B' => Some(0x0B),
                'Q' => Some(0x0C),
                'W' => Some(0x0D),
                'E' => Some(0x0E),
                'R' => Some(0x0F),
                'Y' => Some(0x10),
                'T' => Some(0x11),
                'O' => Some(0x1F),
                'U' => Some(0x20),
                'I' => Some(0x22),
                'P' => Some(0x23),
                'L' => Some(0x25),
                'J' => Some(0x26),
                'K' => Some(0x28),
                'N' => Some(0x2D),
                'M' => Some(0x2E),
                _ => None,
            },
            HotkeyKey::Digit(c) => match c {
                '1' => Some(0x12),
                '2' => Some(0x13),
                '3' => Some(0x14),
                '4' => Some(0x15),
                '6' => Some(0x16),
                '5' => Some(0x17),
                '9' => Some(0x19),
                '7' => Some(0x1A),
                '8' => Some(0x1C),
                '0' => Some(0x1D),
                _ => None,
            },
            HotkeyKey::Function(n) => match n {
                1 => Some(0x7A),
                2 => Some(0x78),
                3 => Some(0x63),
                4 => Some(0x76),
                5 => Some(0x60),
                6 => Some(0x61),
                7 => Some(0x62),
                8 => Some(0x64),
                9 => Some(0x65),
                10 => Some(0x6D),
                11 => Some(0x67),
                12 => Some(0x6F),
                _ => None,
            },
            HotkeyKey::Escape => Some(KVK_ESCAPE),
            HotkeyKey::Space => Some(KVK_SPACE),
            HotkeyKey::Pause => None,
        }
    }

    pub fn is_pressed(hotkey: &ParsedHotkey) -> bool {
        let Some(code) = key_to_kvk(hotkey.key) else {
            return false;
        };
        if !cg_down(code) {
            return false;
        }
        if hotkey.ctrl && !(cg_down(KVK_CONTROL) || cg_down(KVK_RIGHT_CONTROL)) {
            return false;
        }
        if hotkey.alt && !(cg_down(KVK_OPTION) || cg_down(KVK_RIGHT_OPTION)) {
            return false;
        }
        if hotkey.shift && !(cg_down(KVK_SHIFT) || cg_down(KVK_RIGHT_SHIFT)) {
            return false;
        }
        if hotkey.meta && !(cg_down(KVK_COMMAND) || cg_down(KVK_RIGHT_COMMAND)) {
            return false;
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_default_hotkey_for_win_and_macos() {
        let win = parse_hotkey_for_platform("CommandOrControl+Alt+P", false).unwrap();
        assert_eq!(
            win,
            ParsedHotkey {
                ctrl: true,
                alt: true,
                shift: false,
                meta: false,
                key: HotkeyKey::Letter('P'),
            }
        );

        let mac = parse_hotkey_for_platform("CmdOrCtrl+Option+p", true).unwrap();
        assert_eq!(
            mac,
            ParsedHotkey {
                ctrl: false,
                alt: true,
                shift: false,
                meta: true,
                key: HotkeyKey::Letter('P'),
            }
        );
    }

    #[test]
    fn parses_function_digits_and_special_keys() {
        let f12 = parse_hotkey_for_platform("Ctrl+Shift+F12", false).unwrap();
        assert_eq!(f12.key, HotkeyKey::Function(12));
        assert!(f12.ctrl && f12.shift && !f12.alt);

        let esc = parse_hotkey_for_platform("Alt+Escape", false).unwrap();
        assert_eq!(esc.key, HotkeyKey::Escape);

        let digit = parse_hotkey_for_platform("Ctrl+Digit9", false).unwrap();
        assert_eq!(digit.key, HotkeyKey::Digit('9'));

        assert!(parse_hotkey_for_platform("Ctrl+Alt", false).is_none());
        assert!(parse_hotkey_for_platform("", false).is_none());
    }

    #[test]
    fn failsafe_corner_checks_top_left_bounds() {
        assert!(is_cursor_in_failsafe_corner(
            ScreenPx { x: 0.0, y: 0.0 },
            DEFAULT_FAILSAFE_CORNER_PX
        ));
        assert!(is_cursor_in_failsafe_corner(
            ScreenPx { x: 6.0, y: 4.5 },
            DEFAULT_FAILSAFE_CORNER_PX
        ));
        assert!(!is_cursor_in_failsafe_corner(
            ScreenPx { x: 7.0, y: 2.0 },
            DEFAULT_FAILSAFE_CORNER_PX
        ));
        assert!(!is_cursor_in_failsafe_corner(
            ScreenPx { x: -1.0, y: 0.0 },
            DEFAULT_FAILSAFE_CORNER_PX
        ));
    }
}
