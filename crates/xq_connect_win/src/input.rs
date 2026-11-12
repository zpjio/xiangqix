//! Board click / auto-move input (clean-room Win32 SendInput).

use crate::BoardGeometry;

pub type Square = (u8, u8);
pub type ClientPoint = (u32, u32);

/// Parse UCI like `a0b0` → (from, to) squares.
pub fn parse_uci_move(uci: &str) -> Result<(Square, Square), String> {
    let b = uci.as_bytes();
    if b.len() < 4 {
        return Err(format!("uci too short: {uci}"));
    }
    let ff = b[0];
    let fr = b[1];
    let tf = b[2];
    let tr = b[3];
    if !(b'a'..=b'i').contains(&ff)
        || !(b'a'..=b'i').contains(&tf)
        || !fr.is_ascii_digit()
        || !tr.is_ascii_digit()
    {
        return Err(format!("invalid uci: {uci}"));
    }
    Ok(((ff - b'a', fr - b'0'), (tf - b'a', tr - b'0')))
}

pub fn uci_to_cell_centers(
    geo: &BoardGeometry,
    uci: &str,
) -> Result<(ClientPoint, ClientPoint), String> {
    let (from, to) = parse_uci_move(uci)?;
    Ok((geo.cell_center(from.0, from.1), geo.cell_center(to.0, to.1)))
}

pub trait BoardInput: Send {
    fn click_client(&mut self, x: u32, y: u32) -> Result<(), String>;

    /// Optional press-move-release; default falls back to two clicks.
    fn drag_client(&mut self, x0: u32, y0: u32, x1: u32, y1: u32) -> Result<(), String> {
        self.click_client(x0, y0)?;
        self.click_client(x1, y1)
    }

    fn play_uci(
        &mut self,
        geo: &BoardGeometry,
        uci: &str,
        click_interval_ms: u64,
    ) -> Result<(), String> {
        self.play_uci_gesture(geo, uci, click_interval_ms, false)
    }

    fn play_uci_gesture(
        &mut self,
        geo: &BoardGeometry,
        uci: &str,
        click_interval_ms: u64,
        drag: bool,
    ) -> Result<(), String> {
        let ((x0, y0), (x1, y1)) = uci_to_cell_centers(geo, uci)?;
        if drag {
            return self.drag_client(x0, y0, x1, y1);
        }
        self.click_client(x0, y0)?;
        if click_interval_ms > 0 {
            std::thread::sleep(std::time::Duration::from_millis(click_interval_ms));
        }
        self.click_client(x1, y1)?;
        Ok(())
    }
}

#[derive(Clone, Debug, Default)]
pub struct MockBoardInput {
    pub clicks: Vec<(u32, u32)>,
    pub drags: Vec<((u32, u32), (u32, u32))>,
}

impl BoardInput for MockBoardInput {
    fn click_client(&mut self, x: u32, y: u32) -> Result<(), String> {
        self.clicks.push((x, y));
        Ok(())
    }

    fn drag_client(&mut self, x0: u32, y0: u32, x1: u32, y1: u32) -> Result<(), String> {
        self.drags.push(((x0, y0), (x1, y1)));
        Ok(())
    }
}

#[cfg(all(feature = "win32-capture", target_os = "windows"))]
mod win32_input {
    use super::BoardInput;
    use std::mem::{size_of, zeroed};

    type BOOL = i32;
    type HWND = *mut std::ffi::c_void;
    type UINT = u32;
    type DWORD = u32;
    type LONG = i32;

    #[repr(C)]
    struct POINT {
        x: LONG,
        y: LONG,
    }

    #[repr(C)]
    struct MOUSEINPUT {
        dx: LONG,
        dy: LONG,
        mouseData: DWORD,
        dwFlags: DWORD,
        time: DWORD,
        dwExtraInfo: usize,
    }

    #[repr(C)]
    struct INPUT {
        type_: DWORD,
        mi: MOUSEINPUT,
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn ClientToScreen(hwnd: HWND, lpPoint: *mut POINT) -> BOOL;
        fn SetCursorPos(x: i32, y: i32) -> BOOL;
        fn SendInput(nInputs: UINT, pInputs: *mut INPUT, cbSize: i32) -> UINT;
        fn GetSystemMetrics(nIndex: i32) -> i32;
    }

    const INPUT_MOUSE: DWORD = 0;
    const MOUSEEVENTF_MOVE: DWORD = 0x0001;
    const MOUSEEVENTF_LEFTDOWN: DWORD = 0x0002;
    const MOUSEEVENTF_LEFTUP: DWORD = 0x0004;
    const MOUSEEVENTF_ABSOLUTE: DWORD = 0x8000;
    const SM_CXSCREEN: i32 = 0;
    const SM_CYSCREEN: i32 = 1;

    pub struct Win32BoardInput {
        pub hwnd: usize,
    }

    impl BoardInput for Win32BoardInput {
        fn click_client(&mut self, x: u32, y: u32) -> Result<(), String> {
            unsafe {
                let hwnd = self.hwnd as HWND;
                let mut pt = POINT {
                    x: x as i32,
                    y: y as i32,
                };
                if ClientToScreen(hwnd, &mut pt) == 0 {
                    return Err("ClientToScreen failed".into());
                }
                let sw = GetSystemMetrics(SM_CXSCREEN).max(1) as i64;
                let sh = GetSystemMetrics(SM_CYSCREEN).max(1) as i64;
                let abs_x = ((pt.x as i64) * 65535 / sw) as LONG;
                let abs_y = ((pt.y as i64) * 65535 / sh) as LONG;

                let _ = SetCursorPos(pt.x, pt.y);

                let mut inputs: [INPUT; 3] = [zeroed(), zeroed(), zeroed()];
                inputs[0].type_ = INPUT_MOUSE;
                inputs[0].mi.dx = abs_x;
                inputs[0].mi.dy = abs_y;
                inputs[0].mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE;
                inputs[1].type_ = INPUT_MOUSE;
                inputs[1].mi.dwFlags = MOUSEEVENTF_LEFTDOWN;
                inputs[2].type_ = INPUT_MOUSE;
                inputs[2].mi.dwFlags = MOUSEEVENTF_LEFTUP;

                let sent = SendInput(3, inputs.as_mut_ptr(), size_of::<INPUT>() as i32);
                if sent != 3 {
                    return Err(format!("SendInput sent {sent}/3"));
                }
                Ok(())
            }
        }
    }
}

#[cfg(all(feature = "win32-capture", target_os = "windows"))]
pub use win32_input::Win32BoardInput;

#[cfg(not(all(feature = "win32-capture", target_os = "windows")))]
#[derive(Clone, Debug, Default)]
pub struct Win32BoardInput {
    pub hwnd: usize,
}

#[cfg(not(all(feature = "win32-capture", target_os = "windows")))]
impl BoardInput for Win32BoardInput {
    fn click_client(&mut self, _x: u32, _y: u32) -> Result<(), String> {
        Err("Win32BoardInput only available on Windows with win32-capture".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mock_play_uci_two_clicks() {
        let geo = BoardGeometry {
            origin_x: 0,
            origin_y: 0,
            cell_w: 10,
            cell_h: 10,
        };
        let mut input = MockBoardInput::default();
        input.play_uci(&geo, "a0b0", 0).unwrap();
        assert_eq!(input.clicks.len(), 2);
        assert_eq!(input.clicks[0], geo.cell_center(0, 0));
        assert_eq!(input.clicks[1], geo.cell_center(1, 0));
    }
}
