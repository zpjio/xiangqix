//! Win32 PrintWindow / BitBlt capture + window enumeration / pick (feature `win32-capture`).
//! Clean-room: uses public Win32 APIs only.

#![allow(non_snake_case)]

use crate::{GrayImage, ScreenCapture, WindowInfo};
use std::mem::size_of;

type BOOL = i32;
type HWND = *mut std::ffi::c_void;
type HDC = *mut std::ffi::c_void;
type HBITMAP = *mut std::ffi::c_void;
type HGDIOBJ = *mut std::ffi::c_void;
type HANDLE = *mut std::ffi::c_void;
type LPARAM = isize;
type WNDENUMPROC = Option<unsafe extern "system" fn(HWND, LPARAM) -> BOOL>;
type DWORD = u32;

#[repr(C)]
struct RECT {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[repr(C)]
struct POINT {
    x: i32,
    y: i32,
}

#[repr(C)]
struct BITMAPINFOHEADER {
    biSize: u32,
    biWidth: i32,
    biHeight: i32,
    biPlanes: u16,
    biBitCount: u16,
    biCompression: u32,
    biSizeImage: u32,
    biXPelsPerMeter: i32,
    biYPelsPerMeter: i32,
    biClrUsed: u32,
    biClrImportant: u32,
}

#[repr(C)]
struct BITMAPINFO {
    bmiHeader: BITMAPINFOHEADER,
    bmiColors: [u32; 1],
}

#[link(name = "user32")]
unsafe extern "system" {
    fn GetForegroundWindow() -> HWND;
    fn GetClientRect(hwnd: HWND, rect: *mut RECT) -> BOOL;
    fn GetDC(hwnd: HWND) -> HDC;
    fn ReleaseDC(hwnd: HWND, hdc: HDC) -> i32;
    fn PrintWindow(hwnd: HWND, hdc_b: HDC, flags: u32) -> BOOL;
    fn EnumWindows(lpEnumFunc: WNDENUMPROC, lParam: LPARAM) -> BOOL;
    fn IsWindowVisible(hwnd: HWND) -> BOOL;
    fn GetWindowTextW(hwnd: HWND, lpString: *mut u16, nMaxCount: i32) -> i32;
    fn GetClassNameW(hwnd: HWND, lpClassName: *mut u16, nMaxCount: i32) -> i32;
    fn GetWindowThreadProcessId(hwnd: HWND, lpdwProcessId: *mut u32) -> u32;
    fn GetCursorPos(lpPoint: *mut POINT) -> BOOL;
    fn WindowFromPoint(point: POINT) -> HWND;
    fn GetAncestor(hwnd: HWND, gaFlags: u32) -> HWND;
    fn ScreenToClient(hwnd: HWND, lpPoint: *mut POINT) -> BOOL;
    fn GetAsyncKeyState(vKey: i32) -> i16;
    fn IsIconic(hwnd: HWND) -> BOOL;
}

#[link(name = "gdi32")]
unsafe extern "system" {
    fn CreateCompatibleDC(hdc: HDC) -> HDC;
    fn CreateCompatibleBitmap(hdc: HDC, w: i32, h: i32) -> HBITMAP;
    fn SelectObject(hdc: HDC, obj: HGDIOBJ) -> HGDIOBJ;
    fn BitBlt(
        hdc: HDC,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        hdc_src: HDC,
        x1: i32,
        y1: i32,
        rop: u32,
    ) -> BOOL;
    fn GetDIBits(
        hdc: HDC,
        hbm: HBITMAP,
        start: u32,
        lines: u32,
        bits: *mut u8,
        bmi: *mut BITMAPINFO,
        usage: u32,
    ) -> i32;
    fn DeleteObject(obj: HGDIOBJ) -> BOOL;
    fn DeleteDC(hdc: HDC) -> BOOL;
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn OpenProcess(dwDesiredAccess: DWORD, bInheritHandle: BOOL, dwProcessId: DWORD) -> HANDLE;
    fn CloseHandle(hObject: HANDLE) -> BOOL;
    fn QueryFullProcessImageNameW(
        hProcess: HANDLE,
        dwFlags: DWORD,
        lpExeName: *mut u16,
        lpdwSize: *mut DWORD,
    ) -> BOOL;
}

const SRCCOPY: u32 = 0x00CC_0020;
const BI_RGB: u32 = 0;
const DIB_RGB_COLORS: u32 = 0;
const PW_CLIENTONLY: u32 = 0x1;
const PW_RENDERFULLCONTENT: u32 = 0x2;
const GA_ROOT: u32 = 2;
const PROCESS_QUERY_LIMITED_INFORMATION: DWORD = 0x1000;
const VK_LBUTTON: i32 = 0x01;
const VK_RBUTTON: i32 = 0x02;
const VK_ESCAPE: i32 = 0x1B;

#[derive(Clone, Debug)]
pub struct Win32Capture {
    pub hwnd: usize,
}

impl Win32Capture {
    pub fn try_foreground() -> Result<Self, String> {
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd.is_null() {
                return Err("GetForegroundWindow returned null".into());
            }
            Ok(Self {
                hwnd: hwnd as usize,
            })
        }
    }

    pub fn from_hwnd(hwnd: usize) -> Self {
        Self { hwnd }
    }
}

impl ScreenCapture for Win32Capture {
    fn try_rebind(&mut self, hwnd: usize) -> bool {
        unsafe {
            use windows_sys::Win32::UI::WindowsAndMessaging::IsWindow;
            if IsWindow(hwnd as _) == 0 {
                return false;
            }
        }
        self.hwnd = hwnd;
        true
    }

    fn capture(&mut self) -> Result<GrayImage, String> {
        unsafe {
            let hwnd = self.hwnd as HWND;
            let mut rect = RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            if GetClientRect(hwnd, &mut rect) == 0 {
                return Err("GetClientRect failed".into());
            }
            let w = (rect.right - rect.left).max(1);
            let h = (rect.bottom - rect.top).max(1);

            let hdc_win = GetDC(hwnd);
            if hdc_win.is_null() {
                return Err("GetDC failed".into());
            }
            let hdc_mem = CreateCompatibleDC(hdc_win);
            let hbmp = CreateCompatibleBitmap(hdc_win, w, h);
            let old = SelectObject(hdc_mem, hbmp as HGDIOBJ);

            let printed = PrintWindow(hwnd, hdc_mem, PW_CLIENTONLY | PW_RENDERFULLCONTENT);
            if printed == 0 {
                let _ = BitBlt(hdc_mem, 0, 0, w, h, hdc_win, 0, 0, SRCCOPY);
            }

            let mut bmi: BITMAPINFO = std::mem::zeroed();
            bmi.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
            bmi.bmiHeader.biWidth = w;
            bmi.bmiHeader.biHeight = -h; // top-down
            bmi.bmiHeader.biPlanes = 1;
            bmi.bmiHeader.biBitCount = 32;
            bmi.bmiHeader.biCompression = BI_RGB;

            let mut bgra = vec![0u8; (w * h * 4) as usize];
            if GetDIBits(
                hdc_mem,
                hbmp,
                0,
                h as u32,
                bgra.as_mut_ptr(),
                &mut bmi,
                DIB_RGB_COLORS,
            ) == 0
            {
                SelectObject(hdc_mem, old);
                DeleteObject(hbmp as HGDIOBJ);
                DeleteDC(hdc_mem);
                ReleaseDC(hwnd, hdc_win);
                return Err("GetDIBits failed".into());
            }

            SelectObject(hdc_mem, old);
            DeleteObject(hbmp as HGDIOBJ);
            DeleteDC(hdc_mem);
            ReleaseDC(hwnd, hdc_win);

            let mut pixels = Vec::with_capacity((w * h) as usize);
            for px in bgra.chunks_exact(4) {
                let b = px[0] as u32;
                let g = px[1] as u32;
                let r = px[2] as u32;
                pixels.push(((r * 30 + g * 59 + b * 11) / 100) as u8);
            }
            Ok(GrayImage {
                width: w as u32,
                height: h as u32,
                pixels,
            })
        }
    }
}

fn wide_to_string(buf: &[u16]) -> String {
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..len])
}

fn exe_base_name(path: &str) -> String {
    path.rsplit(['/', '\\']).next().unwrap_or(path).to_string()
}

fn process_exe_name(pid: u32) -> String {
    if pid == 0 {
        return String::new();
    }
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return String::new();
        }
        let mut buf = [0u16; 520];
        let mut size = buf.len() as DWORD;
        let ok = QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut size);
        let _ = CloseHandle(h);
        if ok == 0 {
            return String::new();
        }
        exe_base_name(&wide_to_string(&buf))
    }
}

struct EnumState {
    out: Vec<WindowInfo>,
}

unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let state = &mut *(lparam as *mut EnumState);
    unsafe {
        if IsWindowVisible(hwnd) == 0 {
            return 1;
        }
        let mut title_buf = [0u16; 512];
        let tlen = GetWindowTextW(hwnd, title_buf.as_mut_ptr(), title_buf.len() as i32);
        if tlen <= 0 {
            return 1;
        }
        let mut class_buf = [0u16; 256];
        let _ = GetClassNameW(hwnd, class_buf.as_mut_ptr(), class_buf.len() as i32);
        let mut pid = 0u32;
        let _ = GetWindowThreadProcessId(hwnd, &mut pid);
        let exe_name = process_exe_name(pid);
        state.out.push(WindowInfo {
            hwnd: hwnd as usize,
            title: wide_to_string(&title_buf),
            class_name: wide_to_string(&class_buf),
            pid,
            exe_name,
        });
    }
    1
}

pub fn list_windows() -> Result<Vec<WindowInfo>, String> {
    let mut state = EnumState { out: Vec::new() };
    unsafe {
        if EnumWindows(Some(enum_proc), &mut state as *mut _ as LPARAM) == 0 {
            return Err("EnumWindows failed".into());
        }
    }
    Ok(state.out)
}

pub fn get_cursor_pos() -> Result<(i32, i32), String> {
    unsafe {
        let mut pt = POINT { x: 0, y: 0 };
        if GetCursorPos(&mut pt) == 0 {
            return Err("GetCursorPos failed".into());
        }
        Ok((pt.x, pt.y))
    }
}

pub fn root_hwnd_from_point(screen_x: i32, screen_y: i32) -> Result<usize, String> {
    unsafe {
        let hwnd = WindowFromPoint(POINT {
            x: screen_x,
            y: screen_y,
        });
        if hwnd.is_null() {
            return Err("WindowFromPoint returned null".into());
        }
        let root = GetAncestor(hwnd, GA_ROOT);
        let top = if root.is_null() { hwnd } else { root };
        Ok(top as usize)
    }
}

pub fn screen_to_client(hwnd: usize, screen_x: i32, screen_y: i32) -> Result<(i32, i32), String> {
    unsafe {
        let mut pt = POINT {
            x: screen_x,
            y: screen_y,
        };
        if ScreenToClient(hwnd as HWND, &mut pt) == 0 {
            return Err("ScreenToClient failed".into());
        }
        Ok((pt.x, pt.y))
    }
}

/// True if the virtual key is currently down.
pub fn key_down(vk: i32) -> bool {
    unsafe { GetAsyncKeyState(vk) as u16 & 0x8000 != 0 }
}

pub fn lbutton_down() -> bool {
    key_down(VK_LBUTTON)
}

pub fn rbutton_down() -> bool {
    key_down(VK_RBUTTON)
}

pub fn escape_down() -> bool {
    key_down(VK_ESCAPE)
}

pub fn is_iconic(hwnd: usize) -> bool {
    if hwnd == 0 {
        return false;
    }
    unsafe { IsIconic(hwnd as HWND) != 0 }
}

pub fn window_info_for_hwnd(hwnd: usize) -> Option<WindowInfo> {
    if hwnd == 0 {
        return None;
    }
    unsafe {
        let h = hwnd as HWND;
        if IsWindowVisible(h) == 0 {
            // Still allow attach to momentarily obscured windows.
        }
        let mut title_buf = [0u16; 512];
        let _ = GetWindowTextW(h, title_buf.as_mut_ptr(), title_buf.len() as i32);
        let mut class_buf = [0u16; 256];
        let _ = GetClassNameW(h, class_buf.as_mut_ptr(), class_buf.len() as i32);
        let mut pid = 0u32;
        let _ = GetWindowThreadProcessId(h, &mut pid);
        Some(WindowInfo {
            hwnd,
            title: wide_to_string(&title_buf),
            class_name: wide_to_string(&class_buf),
            pid,
            exe_name: process_exe_name(pid),
        })
    }
}
