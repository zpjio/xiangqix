use crate::engine::{PlatformBackend, TopmostCheck};
use crate::{InputCaps, InputError, MouseButton, ScreenPx};

const INPUT_MOUSE: u32 = 0;
const MOUSEEVENTF_MOVE: u32 = 0x0001;
const MOUSEEVENTF_LEFTDOWN: u32 = 0x0002;
const MOUSEEVENTF_LEFTUP: u32 = 0x0004;
const MOUSEEVENTF_RIGHTDOWN: u32 = 0x0008;
const MOUSEEVENTF_RIGHTUP: u32 = 0x0010;
const MOUSEEVENTF_VIRTUALDESK: u32 = 0x4000;
const MOUSEEVENTF_ABSOLUTE: u32 = 0x8000;

const SM_XVIRTUALSCREEN: i32 = 76;
const SM_YVIRTUALSCREEN: i32 = 77;
const SM_CXVIRTUALSCREEN: i32 = 78;
const SM_CYVIRTUALSCREEN: i32 = 79;

const GA_ROOT: u32 = 2;
const SW_RESTORE: i32 = 9;
const DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2: isize = -4;

#[repr(C)]
#[derive(Clone, Copy)]
struct POINT {
    x: i32,
    y: i32,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct MOUSEINPUT {
    dx: i32,
    dy: i32,
    mouse_data: u32,
    dw_flags: u32,
    time: u32,
    dw_extra_info: usize,
}

#[repr(C)]
#[derive(Clone, Copy)]
union INPUT_UNION {
    mi: MOUSEINPUT,
    _pad: [u8; 32],
}

#[repr(C)]
#[derive(Clone, Copy)]
struct INPUT {
    r#type: u32,
    u: INPUT_UNION,
}

#[link(name = "user32")]
extern "system" {
    fn SendInput(c_inputs: u32, p_inputs: *const INPUT, cb_size: i32) -> u32;
    fn GetCursorPos(lp_point: *mut POINT) -> i32;
    fn GetForegroundWindow() -> isize;
    fn SetForegroundWindow(hwnd: isize) -> i32;
    fn BringWindowToTop(hwnd: isize) -> i32;
    fn ShowWindow(hwnd: isize, n_cmd_show: i32) -> i32;
    fn IsIconic(hwnd: isize) -> i32;
    fn IsWindow(hwnd: isize) -> i32;
    fn GetSystemMetrics(n_index: i32) -> i32;
    fn WindowFromPoint(point: POINT) -> isize;
    fn GetAncestor(hwnd: isize, ga_flags: u32) -> isize;
    fn GetWindowThreadProcessId(hwnd: isize, lpdw_process_id: *mut u32) -> u32;
    fn AttachThreadInput(id_attach: u32, id_attach_to: u32, f_attach: i32) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn GetLastError() -> u32;
    fn GetCurrentThreadId() -> u32;
    fn GetModuleHandleW(lp_module_name: *const u16) -> isize;
    fn GetProcAddress(h_module: isize, lp_proc_name: *const u8) -> isize;
}

struct DpiAwarenessGuard {
    prev: isize,
    setter: Option<unsafe extern "system" fn(isize) -> isize>,
}

impl DpiAwarenessGuard {
    fn enter_per_monitor_v2() -> Self {
        let mut user32_w: Vec<u16> = "user32.dll\0".encode_utf16().collect();
        let hmod = unsafe { GetModuleHandleW(user32_w.as_mut_ptr()) };
        if hmod == 0 {
            return Self {
                prev: 0,
                setter: None,
            };
        }
        let proc = unsafe { GetProcAddress(hmod, b"SetThreadDpiAwarenessContext\0".as_ptr()) };
        if proc == 0 {
            return Self {
                prev: 0,
                setter: None,
            };
        }
        let setter: unsafe extern "system" fn(isize) -> isize =
            unsafe { std::mem::transmute(proc) };
        let prev = unsafe { setter(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
        Self {
            prev,
            setter: Some(setter),
        }
    }
}

impl Drop for DpiAwarenessGuard {
    fn drop(&mut self) {
        if let (Some(setter), prev) = (self.setter, self.prev) {
            if prev != 0 {
                unsafe {
                    let _ = setter(prev);
                }
            }
        }
    }
}

pub struct WinBackend;

impl WinBackend {
    pub fn new() -> Self {
        Self
    }
}

impl Default for WinBackend {
    fn default() -> Self {
        Self::new()
    }
}

impl PlatformBackend for WinBackend {
    fn capabilities(&self) -> InputCaps {
        InputCaps {
            foreground: true,
            background: false,
            drag: true,
            requires_permission: false,
            permission_granted: true,
            note: "Windows SendInput 前台输入已就绪（目标窗口以管理员运行时需同权启动）"
                .to_string(),
        }
    }

    fn cursor(&self) -> Option<ScreenPx> {
        let _dpi = DpiAwarenessGuard::enter_per_monitor_v2();
        let mut pt = POINT { x: 0, y: 0 };
        let ok = unsafe { GetCursorPos(&mut pt) };
        if ok != 0 {
            Some(ScreenPx {
                x: pt.x as f64,
                y: pt.y as f64,
            })
        } else {
            None
        }
    }

    fn check_topmost(&self, window_id: u64, points: &[ScreenPx]) -> TopmostCheck {
        let _dpi = DpiAwarenessGuard::enter_per_monitor_v2();
        let hwnd = window_id as isize;
        if unsafe { IsWindow(hwnd) } == 0 || unsafe { IsIconic(hwnd) } != 0 {
            return TopmostCheck::Covered;
        }
        let target_root = unsafe { GetAncestor(hwnd, GA_ROOT) };
        let mut target_pid: u32 = 0;
        unsafe { GetWindowThreadProcessId(hwnd, &mut target_pid) };

        for pt in points {
            let hit = unsafe {
                WindowFromPoint(POINT {
                    x: pt.x.round() as i32,
                    y: pt.y.round() as i32,
                })
            };
            if hit == 0 {
                return TopmostCheck::Covered;
            }
            let hit_root = unsafe { GetAncestor(hit, GA_ROOT) };
            let mut hit_pid: u32 = 0;
            unsafe { GetWindowThreadProcessId(hit, &mut hit_pid) };
            let same_window = hit == hwnd
                || hit_root == hwnd
                || (target_root != 0 && hit_root == target_root)
                || (target_pid != 0 && hit_pid == target_pid);
            if !same_window {
                return TopmostCheck::Covered;
            }
        }

        let fg = unsafe { GetForegroundWindow() };
        let fg_root = if fg != 0 {
            unsafe { GetAncestor(fg, GA_ROOT) }
        } else {
            0
        };
        let mut fg_pid: u32 = 0;
        if fg != 0 {
            unsafe { GetWindowThreadProcessId(fg, &mut fg_pid) };
        }
        if fg == hwnd
            || (target_root != 0 && fg_root == target_root)
            || (target_pid != 0 && fg_pid == target_pid)
        {
            TopmostCheck::TopmostAndFocused
        } else {
            TopmostCheck::TopmostUnfocused
        }
    }

    fn activate_window(&mut self, window_id: u64) -> Result<(), InputError> {
        let _dpi = DpiAwarenessGuard::enter_per_monitor_v2();
        let hwnd = window_id as isize;
        if unsafe { IsWindow(hwnd) } == 0 {
            return Err(InputError::TargetNotForeground);
        }
        if unsafe { IsIconic(hwnd) } != 0 {
            unsafe { ShowWindow(hwnd, SW_RESTORE) };
        }
        unsafe {
            let _ = BringWindowToTop(hwnd);
            if SetForegroundWindow(hwnd) == 0 {
                // Attach thread input briefly to bypass Windows foreground lock when invoked from
                // a newly unfocused desktop click.
                let fg = GetForegroundWindow();
                if fg != 0 && fg != hwnd {
                    let fg_tid = GetWindowThreadProcessId(fg, std::ptr::null_mut());
                    let cur_tid = GetCurrentThreadId();
                    if fg_tid != 0
                        && fg_tid != cur_tid
                        && AttachThreadInput(cur_tid, fg_tid, 1) != 0
                    {
                        let _ = BringWindowToTop(hwnd);
                        let _ = SetForegroundWindow(hwnd);
                        let _ = AttachThreadInput(cur_tid, fg_tid, 0);
                    }
                }
            }
        }
        Ok(())
    }

    fn move_pointer(&mut self, pos: ScreenPx, _dragging: bool) -> Result<(), InputError> {
        let _dpi = DpiAwarenessGuard::enter_per_monitor_v2();
        let (nx, ny) = normalize_virtual_screen(pos);
        send_flags(
            nx,
            ny,
            MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
        )
    }

    fn button(&mut self, pos: ScreenPx, btn: MouseButton, down: bool) -> Result<(), InputError> {
        let _dpi = DpiAwarenessGuard::enter_per_monitor_v2();
        let (nx, ny) = normalize_virtual_screen(pos);
        let btn_flag = match (btn, down) {
            (MouseButton::Left, true) => MOUSEEVENTF_LEFTDOWN,
            (MouseButton::Left, false) => MOUSEEVENTF_LEFTUP,
            (MouseButton::Right, true) => MOUSEEVENTF_RIGHTDOWN,
            (MouseButton::Right, false) => MOUSEEVENTF_RIGHTUP,
        };
        send_flags(
            nx,
            ny,
            MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK | btn_flag,
        )
    }
}

fn normalize_virtual_screen(pos: ScreenPx) -> (i32, i32) {
    let vx = unsafe { GetSystemMetrics(SM_XVIRTUALSCREEN) } as f64;
    let vy = unsafe { GetSystemMetrics(SM_YVIRTUALSCREEN) } as f64;
    let vw = unsafe { GetSystemMetrics(SM_CXVIRTUALSCREEN) }.max(1) as f64;
    let vh = unsafe { GetSystemMetrics(SM_CYVIRTUALSCREEN) }.max(1) as f64;
    let nx = (((pos.x - vx) * 65535.0) / (vw - 1.0).max(1.0))
        .round()
        .clamp(0.0, 65535.0) as i32;
    let ny = (((pos.y - vy) * 65535.0) / (vh - 1.0).max(1.0))
        .round()
        .clamp(0.0, 65535.0) as i32;
    (nx, ny)
}

fn send_flags(dx: i32, dy: i32, dw_flags: u32) -> Result<(), InputError> {
    let input = INPUT {
        r#type: INPUT_MOUSE,
        u: INPUT_UNION {
            mi: MOUSEINPUT {
                dx,
                dy,
                mouse_data: 0,
                dw_flags,
                time: 0,
                dw_extra_info: 0,
            },
        },
    };
    let sent = unsafe { SendInput(1, &input, std::mem::size_of::<INPUT>() as i32) };
    if sent == 0 {
        let err = unsafe { GetLastError() };
        if err == 5 {
            return Err(InputError::PermissionDenied(
                "Windows UIPI 拒绝发送输入，请以相同权限运行象棋X".into(),
            ));
        }
        return Err(InputError::Platform(format!(
            "SendInput failed (err={err})"
        )));
    }
    Ok(())
}
