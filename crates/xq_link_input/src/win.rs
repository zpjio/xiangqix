use std::ffi::c_void;
use std::sync::OnceLock;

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
const GW_OWNER: u32 = 4;
const SW_SHOWNORMAL: i32 = 1;
const SW_RESTORE: i32 = 9;
const DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2: isize = -4;
const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
const TOKEN_QUERY: u32 = 0x0008;
const TOKEN_INTEGRITY_LEVEL: u32 = 25;
const SECURITY_MANDATORY_HIGH_RID: u32 = 0x3000;
const ERROR_ACCESS_DENIED: u32 = 5;

// UTF-16 "user32.dll\0"
const USER32_W: &[u16] = &[
    b'u' as u16,
    b's' as u16,
    b'e' as u16,
    b'r' as u16,
    b'3' as u16,
    b'2' as u16,
    b'.' as u16,
    b'd' as u16,
    b'l' as u16,
    b'l' as u16,
    0,
];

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

#[allow(non_camel_case_types, clippy::upper_case_acronyms)]
#[repr(C)]
struct SID_AND_ATTRIBUTES {
    sid: *mut c_void,
    attributes: u32,
}

#[allow(non_camel_case_types, clippy::upper_case_acronyms)]
#[repr(C)]
struct TOKEN_MANDATORY_LABEL {
    label: SID_AND_ATTRIBUTES,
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
    fn MonitorFromPoint(pt: POINT, dw_flags: u32) -> isize;
    fn GetAncestor(hwnd: isize, ga_flags: u32) -> isize;
    fn GetWindow(hwnd: isize, u_cmd: u32) -> isize;
    fn GetWindowThreadProcessId(hwnd: isize, lpdw_process_id: *mut u32) -> u32;
    fn AttachThreadInput(id_attach: u32, id_attach_to: u32, f_attach: i32) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn GetLastError() -> u32;
    fn GetCurrentThreadId() -> u32;
    fn GetCurrentProcess() -> isize;
    fn OpenProcess(dw_desired_access: u32, b_inherit_handle: i32, dw_process_id: u32) -> isize;
    fn CloseHandle(h_object: isize) -> i32;
    fn GetModuleHandleW(lp_module_name: *const u16) -> isize;
    fn GetProcAddress(h_module: isize, lp_proc_name: *const u8) -> isize;
}

#[link(name = "shell32")]
extern "system" {
    fn ShellExecuteW(
        hwnd: isize,
        lp_operation: *const u16,
        lp_file: *const u16,
        lp_parameters: *const u16,
        lp_directory: *const u16,
        n_show_cmd: i32,
    ) -> isize;
}

#[link(name = "advapi32")]
extern "system" {
    fn OpenProcessToken(
        process_handle: isize,
        desired_access: u32,
        token_handle: *mut isize,
    ) -> i32;
    fn GetTokenInformation(
        token_handle: isize,
        token_information_class: u32,
        token_information: *mut c_void,
        token_information_length: u32,
        return_length: *mut u32,
    ) -> i32;
    fn GetSidSubAuthorityCount(p_sid: *mut c_void) -> *mut u8;
    fn GetSidSubAuthority(p_sid: *mut c_void, n_sub_authority: u32) -> *mut u32;
}

type SetThreadDpiAwarenessFn = unsafe extern "system" fn(isize) -> isize;

static SET_THREAD_DPI_FN: OnceLock<Option<SetThreadDpiAwarenessFn>> = OnceLock::new();

fn resolve_set_thread_dpi_fn() -> Option<SetThreadDpiAwarenessFn> {
    *SET_THREAD_DPI_FN.get_or_init(|| {
        let hmod = unsafe { GetModuleHandleW(USER32_W.as_ptr()) };
        if hmod == 0 {
            return None;
        }
        let proc = unsafe { GetProcAddress(hmod, b"SetThreadDpiAwarenessContext\0".as_ptr()) };
        if proc == 0 {
            return None;
        }
        Some(unsafe { std::mem::transmute::<isize, SetThreadDpiAwarenessFn>(proc) })
    })
}

struct DpiAwarenessGuard {
    prev: isize,
    setter: Option<SetThreadDpiAwarenessFn>,
}

impl DpiAwarenessGuard {
    fn enter_per_monitor_v2() -> Self {
        let Some(setter) = resolve_set_thread_dpi_fn() else {
            return Self {
                prev: 0,
                setter: None,
            };
        };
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

struct HandleGuard(isize);

impl Drop for HandleGuard {
    fn drop(&mut self) {
        if self.0 != 0 {
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}

static CURRENT_INTEGRITY_RID: OnceLock<Option<u32>> = OnceLock::new();

fn query_process_integrity_rid(process_handle: isize) -> Result<u32, u32> {
    let mut token: isize = 0;
    if unsafe { OpenProcessToken(process_handle, TOKEN_QUERY, &mut token) } == 0 {
        return Err(unsafe { GetLastError() });
    }
    let _token_guard = HandleGuard(token);

    let mut needed: u32 = 0;
    unsafe {
        let _ = GetTokenInformation(
            token,
            TOKEN_INTEGRITY_LEVEL,
            std::ptr::null_mut(),
            0,
            &mut needed,
        );
    }
    if (needed as usize) < std::mem::size_of::<TOKEN_MANDATORY_LABEL>() {
        return Err(unsafe { GetLastError() });
    }

    let mut buf = vec![0u64; (needed as usize).div_ceil(8)];
    if unsafe {
        GetTokenInformation(
            token,
            TOKEN_INTEGRITY_LEVEL,
            buf.as_mut_ptr().cast::<c_void>(),
            needed,
            &mut needed,
        )
    } == 0
    {
        return Err(unsafe { GetLastError() });
    }

    let label = unsafe { &*(buf.as_ptr().cast::<TOKEN_MANDATORY_LABEL>()) };
    let sid = label.label.sid;
    if sid.is_null() {
        return Err(0);
    }
    let count_ptr = unsafe { GetSidSubAuthorityCount(sid) };
    if count_ptr.is_null() {
        return Err(0);
    }
    let count = unsafe { *count_ptr };
    if count == 0 {
        return Err(0);
    }
    let sub_ptr = unsafe { GetSidSubAuthority(sid, (count - 1) as u32) };
    if sub_ptr.is_null() {
        return Err(0);
    }
    Ok(unsafe { *sub_ptr })
}

fn current_process_integrity_rid() -> Option<u32> {
    *CURRENT_INTEGRITY_RID.get_or_init(|| {
        let proc_handle = unsafe { GetCurrentProcess() };
        query_process_integrity_rid(proc_handle).ok()
    })
}

pub fn is_current_process_elevated() -> bool {
    current_process_integrity_rid().is_some_and(|rid| rid >= SECURITY_MANDATORY_HIGH_RID)
}

pub fn target_window_requires_elevation(window_id: u64) -> bool {
    let hwnd = window_id as isize;
    let mut target_pid: u32 = 0;
    unsafe {
        let _ = GetWindowThreadProcessId(hwnd, &mut target_pid);
    }
    if target_pid == 0 {
        return false;
    }
    let our_rid = current_process_integrity_rid();
    let h_proc = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, target_pid) };
    if h_proc == 0 {
        let err = unsafe { GetLastError() };
        return err == ERROR_ACCESS_DENIED
            && our_rid.is_none_or(|r| r < SECURITY_MANDATORY_HIGH_RID);
    }
    let _proc_guard = HandleGuard(h_proc);
    match query_process_integrity_rid(h_proc) {
        Err(ERROR_ACCESS_DENIED) if our_rid.is_none_or(|r| r < SECURITY_MANDATORY_HIGH_RID) => true,
        Ok(target_rid) if our_rid.is_some_and(|our| target_rid > our) => true,
        _ => false,
    }
}

fn to_wide_null(s: &std::ffi::OsStr) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    s.encode_wide().chain(std::iter::once(0)).collect()
}

pub fn relaunch_as_administrator() -> Result<(), InputError> {
    let exe = std::env::current_exe()
        .map_err(|e| InputError::Platform(format!("无法定位当前程序路径：{e}")))?;
    let exe_w = to_wide_null(exe.as_os_str());
    let verb_w = to_wide_null(std::ffi::OsStr::new("runas"));
    let cwd_w = std::env::current_dir()
        .ok()
        .map(|d| to_wide_null(d.as_os_str()));
    let cwd_ptr = cwd_w.as_ref().map_or(std::ptr::null(), |buf| buf.as_ptr());
    let rc = unsafe {
        ShellExecuteW(
            0,
            verb_w.as_ptr(),
            exe_w.as_ptr(),
            std::ptr::null(),
            cwd_ptr,
            SW_SHOWNORMAL,
        )
    };
    if rc <= 32 {
        if rc == 5 {
            return Err(InputError::PermissionDenied(
                "已取消管理员权限确认，可稍后再次点击重试".into(),
            ));
        }
        return Err(InputError::Platform(format!(
            "拉起管理员实例失败（ShellExecuteW 返回 {rc}）"
        )));
    }
    Ok(())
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

    fn check_target_permission(&self, window_id: u64) -> Result<(), InputError> {
        const UIPI_MSG: &str = "目标窗口权限高于象棋X（可能以管理员身份运行），Windows UIPI 会拦截自动走棋；请在连线设置中点击「以管理员身份重启」后重试";
        if target_window_requires_elevation(window_id) {
            Err(InputError::PermissionDenied(UIPI_MSG.into()))
        } else {
            Ok(())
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

    fn points_on_screen(&self, points: &[ScreenPx]) -> bool {
        const MONITOR_DEFAULTTONULL: u32 = 0;
        let _dpi = DpiAwarenessGuard::enter_per_monitor_v2();
        points.iter().all(|pt| {
            if !pt.x.is_finite() || !pt.y.is_finite() {
                return false;
            }
            let hmon = unsafe {
                MonitorFromPoint(
                    POINT {
                        x: pt.x.round() as i32,
                        y: pt.y.round() as i32,
                    },
                    MONITOR_DEFAULTTONULL,
                )
            };
            hmon != 0
        })
    }

    fn check_topmost(&self, window_id: u64, points: &[ScreenPx]) -> TopmostCheck {
        let _dpi = DpiAwarenessGuard::enter_per_monitor_v2();
        let hwnd = window_id as isize;
        if unsafe { IsWindow(hwnd) } == 0 || unsafe { IsIconic(hwnd) } != 0 {
            return TopmostCheck::Covered;
        }
        let target_root = unsafe { GetAncestor(hwnd, GA_ROOT) };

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
            let hit_owner_root = if hit_root != 0 {
                let owner = unsafe { GetWindow(hit_root, GW_OWNER) };
                if owner != 0 {
                    unsafe { GetAncestor(owner, GA_ROOT) }
                } else {
                    0
                }
            } else {
                0
            };
            let same_window = hit == hwnd
                || hit_root == hwnd
                || (target_root != 0 && hit_root == target_root)
                || (target_root != 0 && hit_owner_root == target_root);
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
        let fg_owner_root = if fg_root != 0 {
            let owner = unsafe { GetWindow(fg_root, GW_OWNER) };
            if owner != 0 {
                unsafe { GetAncestor(owner, GA_ROOT) }
            } else {
                0
            }
        } else {
            0
        };
        if fg == hwnd
            || (target_root != 0 && fg_root == target_root)
            || (target_root != 0 && fg_owner_root == target_root)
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
        send_inputs(&[make_mouse_input(
            nx,
            ny,
            MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
        )])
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
        // Emit move and button as two distinct INPUT records in a single atomic SendInput call
        // so Win32/Qt/DirectInput clients observe cursor positioning before click dispatch.
        send_inputs(&[
            make_mouse_input(
                nx,
                ny,
                MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
            ),
            make_mouse_input(
                nx,
                ny,
                MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK | btn_flag,
            ),
        ])
    }
}

fn normalize_virtual_screen(pos: ScreenPx) -> (i32, i32) {
    let vx = unsafe { GetSystemMetrics(SM_XVIRTUALSCREEN) } as f64;
    let vy = unsafe { GetSystemMetrics(SM_YVIRTUALSCREEN) } as f64;
    let vw = unsafe { GetSystemMetrics(SM_CXVIRTUALSCREEN) }.max(1) as f64;
    let vh = unsafe { GetSystemMetrics(SM_CYVIRTUALSCREEN) }.max(1) as f64;
    let nx = (((pos.x - vx) + 0.5) * 65536.0 / vw)
        .floor()
        .clamp(0.0, 65535.0) as i32;
    let ny = (((pos.y - vy) + 0.5) * 65536.0 / vh)
        .floor()
        .clamp(0.0, 65535.0) as i32;
    (nx, ny)
}

fn make_mouse_input(dx: i32, dy: i32, dw_flags: u32) -> INPUT {
    INPUT {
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
    }
}

fn send_inputs(inputs: &[INPUT]) -> Result<(), InputError> {
    let sent = unsafe {
        SendInput(
            inputs.len() as u32,
            inputs.as_ptr(),
            std::mem::size_of::<INPUT>() as i32,
        )
    };
    if sent == 0 {
        let err = unsafe { GetLastError() };
        if err == ERROR_ACCESS_DENIED {
            return Err(InputError::PermissionDenied(
                "Windows UIPI 拒绝发送输入，请在连线设置中点击「以管理员身份重启」后重试".into(),
            ));
        }
        return Err(InputError::Platform(format!(
            "SendInput failed (err={err})"
        )));
    }
    Ok(())
}
