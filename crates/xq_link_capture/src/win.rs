use std::ffi::c_void;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use xq_link_vision::RgbaFrame;

use crate::{
    frame_looks_blank, resolve_virtualized_client_crop, screen_map_for_rect, CaptureError,
    CaptureHealth, CapturedFrame, FrameSource, MonitorInfo, ScreenRect, SourceInfo, SourceKind,
    WindowEnumerator, WindowInfo,
};

const PW_RENDERFULLCONTENT: u32 = 0x0000_0002;
const SRCCOPY: u32 = 0x00CC_0020;
const BI_RGB: u32 = 0;
const DIB_RGB_COLORS: u32 = 0;
const MONITORINFOF_PRIMARY: u32 = 1;
const DWMWA_EXTENDED_FRAME_BOUNDS: u32 = 9;
const GA_ROOT: u32 = 2;
const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
const DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2: isize = -4;
const SM_XVIRTUALSCREEN: i32 = 76;
const SM_YVIRTUALSCREEN: i32 = 77;
const SM_CXVIRTUALSCREEN: i32 = 78;
const SM_CYVIRTUALSCREEN: i32 = 79;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct RECT {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct MONITORINFOEXW {
    cb_size: u32,
    rc_monitor: RECT,
    rc_work: RECT,
    dw_flags: u32,
    sz_device: [u16; 32],
}

impl Default for MONITORINFOEXW {
    fn default() -> Self {
        Self {
            cb_size: std::mem::size_of::<Self>() as u32,
            rc_monitor: RECT::default(),
            rc_work: RECT::default(),
            dw_flags: 0,
            sz_device: [0; 32],
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct POINT {
    x: i32,
    y: i32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct BITMAPINFOHEADER {
    bi_size: u32,
    bi_width: i32,
    bi_height: i32,
    bi_planes: u16,
    bi_bit_count: u16,
    bi_compression: u32,
    bi_size_image: u32,
    bi_x_pels_per_meter: i32,
    bi_y_pels_per_meter: i32,
    bi_clr_used: u32,
    bi_clr_important: u32,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct BITMAPINFO {
    bmi_header: BITMAPINFOHEADER,
    bmi_colors: [u32; 1],
}

#[link(name = "user32")]
extern "system" {
    fn EnumWindows(
        lp_enum_func: unsafe extern "system" fn(isize, isize) -> i32,
        l_param: isize,
    ) -> i32;
    fn EnumDisplayMonitors(
        hdc: isize,
        lprc_clip: *const RECT,
        lpfn_enum: unsafe extern "system" fn(isize, isize, *mut RECT, isize) -> i32,
        dw_data: isize,
    ) -> i32;
    fn GetMonitorInfoW(h_monitor: isize, lpmi: *mut MONITORINFOEXW) -> i32;
    fn IsWindowVisible(hwnd: isize) -> i32;
    fn IsIconic(hwnd: isize) -> i32;
    fn IsWindow(hwnd: isize) -> i32;
    fn GetWindowTextW(hwnd: isize, lp_string: *mut u16, n_max_count: i32) -> i32;
    fn GetWindowTextLengthW(hwnd: isize) -> i32;
    fn GetWindowThreadProcessId(hwnd: isize, lpdw_process_id: *mut u32) -> u32;
    fn GetClientRect(hwnd: isize, lp_rect: *mut RECT) -> i32;
    fn ClientToScreen(hwnd: isize, lp_point: *mut POINT) -> i32;
    fn GetDC(hwnd: isize) -> isize;
    fn ReleaseDC(hwnd: isize, hdc: isize) -> i32;
    fn PrintWindow(hwnd: isize, hdc_blt: isize, n_flags: u32) -> i32;
    fn GetWindowRect(hwnd: isize, lp_rect: *mut RECT) -> i32;
    fn GetDpiForWindow(hwnd: isize) -> u32;
    fn GetSystemMetrics(n_index: i32) -> i32;
    fn WindowFromPoint(point: POINT) -> isize;
    fn GetAncestor(hwnd: isize, ga_flags: u32) -> isize;
}

#[link(name = "dwmapi")]
extern "system" {
    fn DwmGetWindowAttribute(
        hwnd: isize,
        dw_attribute: u32,
        pv_attribute: *mut c_void,
        cb_attribute: u32,
    ) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn GetModuleHandleW(lp_module_name: *const u16) -> isize;
    fn LoadLibraryW(lp_lib_file_name: *const u16) -> isize;
    fn GetProcAddress(h_module: isize, lp_proc_name: *const u8) -> isize;
    fn OpenProcess(dw_desired_access: u32, b_inherit_handle: i32, dw_process_id: u32) -> isize;
    fn QueryFullProcessImageNameW(
        h_process: isize,
        dw_flags: u32,
        lp_exe_name: *mut u16,
        lpdw_size: *mut u32,
    ) -> i32;
    fn CloseHandle(h_object: isize) -> i32;
}

#[link(name = "gdi32")]
extern "system" {
    fn CreateCompatibleDC(hdc: isize) -> isize;
    fn DeleteDC(hdc: isize) -> i32;
    fn CreateCompatibleBitmap(hdc: isize, cx: i32, cy: i32) -> isize;
    fn SelectObject(hdc: isize, h: isize) -> isize;
    fn DeleteObject(ho: isize) -> i32;
    fn BitBlt(
        hdc: isize,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        hdc_src: isize,
        x1: i32,
        y1: i32,
        rop: u32,
    ) -> i32;
    fn GetDIBits(
        hdc: isize,
        hbm: isize,
        start: u32,
        c_lines: u32,
        lpv_bits: *mut c_void,
        lpbmi: *mut BITMAPINFO,
        usage: u32,
    ) -> i32;
}

struct DcGuard(isize, isize);
impl Drop for DcGuard {
    fn drop(&mut self) {
        if self.1 != 0 {
            unsafe { ReleaseDC(self.0, self.1) };
        }
    }
}

/// Reusable offscreen GDI surface (`mem_dc` + `bmp`).
/// Eliminates per-frame CreateCompatibleDC / CreateCompatibleBitmap handle allocations
/// at 14-18 FPS while recreating cleanly whenever the captured dimensions change.
#[derive(Default)]
struct WinGdiScratch {
    mem_dc: isize,
    bmp: isize,
    width: i32,
    height: i32,
    dib_buf: Vec<u8>,
    last_frame: Option<Arc<RgbaFrame>>,
}

// SAFETY: GDI handles are exclusively owned and accessed by the single capture
// thread inside WinWindowSource / WinMonitorSource and released on Drop.
unsafe impl Send for WinGdiScratch {}

impl WinGdiScratch {
    fn release_gdi(&mut self) {
        if self.bmp != 0 {
            unsafe { DeleteObject(self.bmp) };
            self.bmp = 0;
        }
        if self.mem_dc != 0 {
            unsafe { DeleteDC(self.mem_dc) };
            self.mem_dc = 0;
        }
        self.width = 0;
        self.height = 0;
        self.last_frame = None;
    }

    fn ensure(&mut self, ref_dc: isize, w: i32, h: i32) -> bool {
        if ref_dc == 0 || w <= 0 || h <= 0 {
            return false;
        }
        if self.mem_dc != 0 && self.bmp != 0 && self.width == w && self.height == h {
            return true;
        }
        self.release_gdi();
        let mem_dc = unsafe { CreateCompatibleDC(ref_dc) };
        if mem_dc == 0 {
            return false;
        }
        let bmp = unsafe { CreateCompatibleBitmap(ref_dc, w, h) };
        if bmp == 0 {
            unsafe { DeleteDC(mem_dc) };
            return false;
        }
        self.mem_dc = mem_dc;
        self.bmp = bmp;
        self.width = w;
        self.height = h;
        true
    }

    fn read_dib_into_scratch(&mut self) -> Result<(), CaptureError> {
        let mut bmi = BITMAPINFO::default();
        bmi.bmi_header.bi_size = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        bmi.bmi_header.bi_width = self.width;
        bmi.bmi_header.bi_height = -self.height; // top-down
        bmi.bmi_header.bi_planes = 1;
        bmi.bmi_header.bi_bit_count = 32;
        bmi.bmi_header.bi_compression = BI_RGB;

        let needed = (self.width as usize) * (self.height as usize) * 4;
        if self.dib_buf.len() != needed {
            self.dib_buf.resize(needed, 0);
        }
        let lines = unsafe {
            GetDIBits(
                self.mem_dc,
                self.bmp,
                0,
                self.height as u32,
                self.dib_buf.as_mut_ptr().cast(),
                &mut bmi,
                DIB_RGB_COLORS,
            )
        };
        if lines == 0 {
            return Err(CaptureError::Platform("GetDIBits failed".into()));
        }
        Ok(())
    }

    fn read_rgba(&mut self) -> Result<RgbaFrame, CaptureError> {
        self.read_dib_into_scratch()?;
        let mut out = vec![0u8; self.dib_buf.len()];
        for (dst, src) in out.chunks_exact_mut(4).zip(self.dib_buf.chunks_exact(4)) {
            dst[0] = src[2];
            dst[1] = src[1];
            dst[2] = src[0];
            dst[3] = 255;
        }
        RgbaFrame::new(self.width as u32, self.height as u32, out)
            .map_err(|e| CaptureError::Platform(e.to_string()))
    }

    /// Reads the bitmap into the reusable scratch buffer and compares losslessly
    /// against `last_frame`. On static frames, returns `Arc::clone` with zero heap
    /// allocation.
    fn read_rgba_arc(&mut self) -> Result<Arc<RgbaFrame>, CaptureError> {
        self.read_dib_into_scratch()?;
        let w = self.width as u32;
        let h = self.height as u32;
        if let Some(prev) = self.last_frame.as_ref() {
            if prev.width == w && prev.height == h && prev.data.len() == self.dib_buf.len() {
                let identical = prev
                    .data
                    .chunks_exact(4)
                    .zip(self.dib_buf.chunks_exact(4))
                    .all(|(p, s)| p[0] == s[2] && p[1] == s[1] && p[2] == s[0]);
                if identical {
                    return Ok(Arc::clone(prev));
                }
            }
        }
        let mut out = vec![0u8; self.dib_buf.len()];
        for (dst, src) in out.chunks_exact_mut(4).zip(self.dib_buf.chunks_exact(4)) {
            dst[0] = src[2];
            dst[1] = src[1];
            dst[2] = src[0];
            dst[3] = 255;
        }
        let arc =
            Arc::new(RgbaFrame::new(w, h, out).map_err(|e| CaptureError::Platform(e.to_string()))?);
        self.last_frame = Some(Arc::clone(&arc));
        Ok(arc)
    }
}

impl Drop for WinGdiScratch {
    fn drop(&mut self) {
        self.release_gdi();
    }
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

fn monitor_dpi_scale(hmonitor: isize) -> f64 {
    if hmonitor == 0 {
        return 1.0;
    }
    type GetDpiForMonitorFn = unsafe extern "system" fn(isize, u32, *mut u32, *mut u32) -> i32;
    static FN_PTR: std::sync::OnceLock<Option<GetDpiForMonitorFn>> = std::sync::OnceLock::new();
    let getter = *FN_PTR.get_or_init(|| {
        let mut shcore_w: Vec<u16> = "shcore.dll\0".encode_utf16().collect();
        let mut hmod = unsafe { GetModuleHandleW(shcore_w.as_ptr()) };
        if hmod == 0 {
            hmod = unsafe { LoadLibraryW(shcore_w.as_mut_ptr()) };
        }
        if hmod == 0 {
            return None;
        }
        let proc = unsafe { GetProcAddress(hmod, b"GetDpiForMonitor\0".as_ptr()) };
        if proc == 0 {
            return None;
        }
        Some(unsafe { std::mem::transmute::<isize, GetDpiForMonitorFn>(proc) })
    });
    let Some(get_dpi) = getter else {
        return 1.0;
    };
    let mut dpi_x: u32 = 96;
    let mut dpi_y: u32 = 96;
    // MDT_EFFECTIVE_DPI = 0
    let hr = unsafe { get_dpi(hmonitor, 0, &mut dpi_x, &mut dpi_y) };
    if hr == 0 && dpi_x > 0 {
        (dpi_x as f64 / 96.0).clamp(0.5, 4.0)
    } else {
        1.0
    }
}

fn resolve_process_exe_name(pid: u32) -> Option<String> {
    if pid == 0 {
        return None;
    }
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle == 0 {
        return None;
    }
    let mut buf = [0u16; 512];
    let mut len = buf.len() as u32;
    let ok = unsafe { QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len) };
    unsafe { CloseHandle(handle) };
    if ok == 0 || len == 0 {
        return None;
    }
    let full = String::from_utf16_lossy(&buf[..len as usize]);
    let base = full
        .rsplit(['\\', '/'])
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    Some(base.to_string())
}

fn window_dwm_bounds(hwnd: isize) -> RECT {
    let mut rect = RECT::default();
    let hr = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            (&mut rect as *mut RECT).cast(),
            std::mem::size_of::<RECT>() as u32,
        )
    };
    if hr == 0 && rect.right > rect.left && rect.bottom > rect.top {
        rect
    } else {
        unsafe { GetWindowRect(hwnd, &mut rect) };
        rect
    }
}

fn is_client_region_topmost_and_on_screen(hwnd: isize, x: i32, y: i32, w: i32, h: i32) -> bool {
    if w < 16 || h < 16 {
        return false;
    }
    let vx = unsafe { GetSystemMetrics(SM_XVIRTUALSCREEN) };
    let vy = unsafe { GetSystemMetrics(SM_YVIRTUALSCREEN) };
    let vw = unsafe { GetSystemMetrics(SM_CXVIRTUALSCREEN) };
    let vh = unsafe { GetSystemMetrics(SM_CYVIRTUALSCREEN) };
    if x < vx || y < vy || x + w > vx + vw || y + h > vy + vh {
        return false;
    }
    let mut target_pid: u32 = 0;
    unsafe { GetWindowThreadProcessId(hwnd, &mut target_pid) };
    let target_root = unsafe { GetAncestor(hwnd, GA_ROOT) };
    let inset_x = (w / 10).clamp(4, 24);
    let inset_y = (h / 10).clamp(4, 24);
    let pts = [
        POINT {
            x: x + w / 2,
            y: y + h / 2,
        },
        POINT {
            x: x + inset_x,
            y: y + inset_y,
        },
        POINT {
            x: x + w - inset_x,
            y: y + inset_y,
        },
        POINT {
            x: x + inset_x,
            y: y + h - inset_y,
        },
        POINT {
            x: x + w - inset_x,
            y: y + h - inset_y,
        },
    ];
    for pt in pts {
        let hit = unsafe { WindowFromPoint(pt) };
        if hit == 0 {
            return false;
        }
        let hit_root = unsafe { GetAncestor(hit, GA_ROOT) };
        if hit == hwnd || hit_root == hwnd || (target_root != 0 && hit_root == target_root) {
            continue;
        }
        let mut hit_pid: u32 = 0;
        unsafe { GetWindowThreadProcessId(hit, &mut hit_pid) };
        if target_pid != 0 && hit_pid == target_pid {
            continue;
        }
        return false;
    }
    true
}

fn detect_dpi_virtualized_content_dims(
    frame: &RgbaFrame,
    cli_w: u32,
    cli_h: u32,
) -> Option<(u32, u32)> {
    // When PrintWindow captures a DPI-unaware window on a scaled desktop (125%~250%),
    // Windows renders the logical client into `[0..cli_w/scale, 0..cli_h/scale]` and leaves
    // zeroed/black padding on the right and bottom margins.
    if cli_w < 120 || cli_h < 120 || frame.width < cli_w || frame.height < cli_h {
        return None;
    }
    let mut max_x = 0u32;
    let mut max_y = 0u32;
    let w = frame.width as usize;
    let h = frame.height as usize;
    for y in (0..h).step_by(4) {
        let row = y * w;
        for x in (0..w).step_by(4) {
            let o = (row + x) * 4;
            if frame.data[o] > 4 || frame.data[o + 1] > 4 || frame.data[o + 2] > 4 {
                if x as u32 > max_x {
                    max_x = x as u32;
                }
                if y as u32 > max_y {
                    max_y = y as u32;
                }
            }
        }
    }
    let used_w = (max_x + 4).min(cli_w);
    let used_h = (max_y + 4).min(cli_h);
    let rx = cli_w as f64 / used_w.max(1) as f64;
    let ry = cli_h as f64 / used_h.max(1) as f64;
    if rx >= 1.15 && ry >= 1.15 && (rx - ry).abs() <= 0.18 && used_w >= 80 && used_h >= 80 {
        Some((used_w, used_h))
    } else {
        None
    }
}

unsafe extern "system" fn enum_windows_cb(hwnd: isize, l_param: isize) -> i32 {
    if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
        return 1;
    }
    let dwm = window_dwm_bounds(hwnd);
    if (dwm.right - dwm.left) < 160 || (dwm.bottom - dwm.top) < 160 {
        return 1;
    }
    let len = GetWindowTextLengthW(hwnd);
    if len <= 0 {
        return 1;
    }
    let mut rect = RECT::default();
    if GetClientRect(hwnd, &mut rect) == 0 || rect.right < 160 || rect.bottom < 160 {
        return 1;
    }
    let mut buf = vec![0u16; len as usize + 1];
    let copied = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
    let title = String::from_utf16_lossy(&buf[..copied.max(0) as usize]);
    if title.trim().is_empty() {
        return 1;
    }
    let mut pid: u32 = 0;
    GetWindowThreadProcessId(hwnd, &mut pid);
    let mut pt = POINT::default();
    ClientToScreen(hwnd, &mut pt);
    let exe = resolve_process_exe_name(pid).unwrap_or_else(|| format!("pid:{pid}"));

    let list = &mut *(l_param as *mut Vec<WindowInfo>);
    list.push(WindowInfo {
        id: hwnd as u64,
        title,
        app_name: exe.clone(),
        exe_name: exe,
        pid,
        bounds: ScreenRect {
            x: pt.x as f64,
            y: pt.y as f64,
            width: rect.right as f64,
            height: rect.bottom as f64,
        },
    });
    1
}

unsafe extern "system" fn enum_monitors_cb(
    h_monitor: isize,
    _hdc: isize,
    _lprc: *mut RECT,
    l_param: isize,
) -> i32 {
    let mut info = MONITORINFOEXW::default();
    if GetMonitorInfoW(h_monitor, &mut info) != 0 {
        let out = &mut *(l_param as *mut Vec<(isize, String, RECT, bool)>);
        let len = info
            .sz_device
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(info.sz_device.len());
        let dev = String::from_utf16_lossy(&info.sz_device[..len]);
        let is_primary = (info.dw_flags & MONITORINFOF_PRIMARY) != 0;
        out.push((h_monitor, dev, info.rc_monitor, is_primary));
    }
    1
}

fn enumerate_monitors() -> Vec<(isize, String, RECT, bool)> {
    let mut out = Vec::new();
    let ptr = (&mut out as *mut Vec<(isize, String, RECT, bool)>) as isize;
    unsafe {
        EnumDisplayMonitors(0, std::ptr::null(), enum_monitors_cb, ptr);
    }
    out
}

pub struct WinEnumerator;

impl WindowEnumerator for WinEnumerator {
    fn list_windows(&self) -> Result<Vec<WindowInfo>, CaptureError> {
        let _dpi = DpiAwarenessGuard::enter_per_monitor_v2();
        let mut out: Vec<WindowInfo> = Vec::new();
        let ptr = (&mut out as *mut Vec<WindowInfo>) as isize;
        unsafe {
            EnumWindows(enum_windows_cb, ptr);
        }
        let own_pid = std::process::id();
        out.retain(|w| w.pid != own_pid);
        Ok(out)
    }

    fn list_monitors(&self) -> Result<Vec<MonitorInfo>, CaptureError> {
        let _dpi = DpiAwarenessGuard::enter_per_monitor_v2();
        let raw = enumerate_monitors();
        if raw.is_empty() {
            let w = unsafe { GetSystemMetrics(0) }.max(1) as f64;
            let h = unsafe { GetSystemMetrics(1) }.max(1) as f64;
            return Ok(vec![MonitorInfo {
                id: 0,
                name: format!("主显示器 ({}×{})", w as u32, h as u32),
                bounds: ScreenRect {
                    x: 0.0,
                    y: 0.0,
                    width: w,
                    height: h,
                },
                dpi_scale: 1.0,
                is_primary: true,
            }]);
        }
        Ok(raw
            .into_iter()
            .map(|(hmon, dev, rc, is_primary)| {
                let w = (rc.right - rc.left).max(1) as f64;
                let h = (rc.bottom - rc.top).max(1) as f64;
                let label = dev.trim_start_matches("\\\\.\\");
                let prefix = if is_primary {
                    "主显示器"
                } else {
                    "显示器"
                };
                let name = if label.is_empty() {
                    format!("{prefix} ({}×{})", w as u32, h as u32)
                } else {
                    format!("{prefix} {label} ({}×{})", w as u32, h as u32)
                };
                MonitorInfo {
                    id: hmon as usize as u64,
                    name,
                    bounds: ScreenRect {
                        x: rc.left as f64,
                        y: rc.top as f64,
                        width: w,
                        height: h,
                    },
                    dpi_scale: monitor_dpi_scale(hmon),
                    is_primary,
                }
            })
            .collect())
    }
}

pub struct WinWindowSource {
    hwnd: isize,
    last_info: SourceInfo,
    desktop_scratch: WinGdiScratch,
    window_scratch: WinGdiScratch,
}

impl WinWindowSource {
    pub fn open(window_id: u64) -> Result<Self, CaptureError> {
        let _dpi = DpiAwarenessGuard::enter_per_monitor_v2();
        let hwnd = window_id as isize;
        if unsafe { IsWindow(hwnd) } == 0 {
            return Err(CaptureError::SourceUnavailable("目标窗口句柄无效".into()));
        }
        let mut rect = RECT::default();
        unsafe { GetClientRect(hwnd, &mut rect) };
        let dpi = unsafe { GetDpiForWindow(hwnd) };
        let scale = if dpi > 0 { dpi as f64 / 96.0 } else { 1.0 };
        Ok(Self {
            hwnd,
            last_info: SourceInfo {
                kind: SourceKind::Window,
                id: window_id,
                title: format!("HWND #{window_id}"),
                width: rect.right.max(0) as u32,
                height: rect.bottom.max(0) as u32,
                dpi_scale: scale,
                backend: "win32-printwindow".to_string(),
            },
            desktop_scratch: WinGdiScratch::default(),
            window_scratch: WinGdiScratch::default(),
        })
    }
}

impl FrameSource for WinWindowSource {
    fn describe(&self) -> SourceInfo {
        self.last_info.clone()
    }

    fn grab(&mut self) -> Result<CapturedFrame, CaptureError> {
        let _dpi = DpiAwarenessGuard::enter_per_monitor_v2();
        if unsafe { IsWindow(self.hwnd) } == 0 {
            return Err(CaptureError::SourceUnavailable("目标窗口已关闭".into()));
        }
        if unsafe { IsIconic(self.hwnd) } != 0 {
            return Err(CaptureError::SourceUnavailable(
                "目标窗口已最小化，请还原窗口后继续".into(),
            ));
        }

        let mut client_rect = RECT::default();
        unsafe { GetClientRect(self.hwnd, &mut client_rect) };
        let cli_w = client_rect.right.max(1);
        let cli_h = client_rect.bottom.max(1);

        let mut pt = POINT { x: 0, y: 0 };
        unsafe { ClientToScreen(self.hwnd, &mut pt) };

        let screen_rect = ScreenRect {
            x: pt.x as f64,
            y: pt.y as f64,
            width: cli_w as f64,
            height: cli_h as f64,
        };

        let mut frame_opt: Option<Arc<RgbaFrame>> = None;
        let mut used_screen_bitblt = false;

        // Path A: Foreground & unoccluded fast path using desktop DC BitBlt.
        // Immune to Chromium/Electron/DirectX PrintWindow black frames and avoids
        // sending WM_PRINT into the target UI thread.
        if is_client_region_topmost_and_on_screen(self.hwnd, pt.x, pt.y, cli_w, cli_h) {
            let scr_dc = DcGuard(0, unsafe { GetDC(0) });
            if self.desktop_scratch.ensure(scr_dc.1, cli_w, cli_h) {
                let old =
                    unsafe { SelectObject(self.desktop_scratch.mem_dc, self.desktop_scratch.bmp) };
                let blt_ok = unsafe {
                    BitBlt(
                        self.desktop_scratch.mem_dc,
                        0,
                        0,
                        cli_w,
                        cli_h,
                        scr_dc.1,
                        pt.x,
                        pt.y,
                        SRCCOPY,
                    )
                };
                unsafe { SelectObject(self.desktop_scratch.mem_dc, old) };
                if blt_ok != 0 {
                    if let Ok(f) = self.desktop_scratch.read_rgba_arc() {
                        if !frame_looks_blank(&f) {
                            frame_opt = Some(f);
                            used_screen_bitblt = true;
                        }
                    }
                }
            }
        }

        // Path B: Occluded / background fallback via PrintWindow.
        // Note: PrintWindow renders starting at GetWindowRect's origin (which includes the
        // invisible DWM shadow margin), NOT DWMWA_EXTENDED_FRAME_BOUNDS! Using win_rect here
        // aligns (pt.x - win_rect.left, pt.y - win_rect.top) accurately to the client area.
        let input_map;
        let frame = if let Some(f) = frame_opt {
            input_map = screen_map_for_rect(screen_rect, f.width, f.height);
            f
        } else {
            let mut win_rect = RECT::default();
            unsafe { GetWindowRect(self.hwnd, &mut win_rect) };
            let full_w = (win_rect.right - win_rect.left).max(cli_w);
            let full_h = (win_rect.bottom - win_rect.top).max(cli_h);

            let src_dc = DcGuard(self.hwnd, unsafe { GetDC(self.hwnd) });
            if !self.window_scratch.ensure(src_dc.1, full_w, full_h) {
                return Err(CaptureError::Platform("Win32 DC/Bitmap 创建失败".into()));
            }
            let old = unsafe { SelectObject(self.window_scratch.mem_dc, self.window_scratch.bmp) };
            let ok =
                unsafe { PrintWindow(self.hwnd, self.window_scratch.mem_dc, PW_RENDERFULLCONTENT) };
            if ok == 0 {
                let _ = unsafe {
                    BitBlt(
                        self.window_scratch.mem_dc,
                        0,
                        0,
                        cli_w,
                        cli_h,
                        src_dc.1,
                        0,
                        0,
                        SRCCOPY,
                    )
                };
            }
            unsafe { SelectObject(self.window_scratch.mem_dc, old) };

            let frame_full = self.window_scratch.read_rgba()?;
            let off_x = (pt.x - win_rect.left).max(0) as u32;
            let off_y = (pt.y - win_rect.top).max(0) as u32;
            let raw_client = if ok != 0
                && off_x + cli_w as u32 <= full_w as u32
                && off_y + cli_h as u32 <= full_h as u32
            {
                frame_full.crop(off_x, off_y, cli_w as u32, cli_h as u32)
            } else {
                frame_full.crop(0, 0, cli_w as u32, cli_h as u32)
            };

            let final_frame = if let Some((cw, ch)) =
                detect_dpi_virtualized_content_dims(&raw_client, cli_w as u32, cli_h as u32)
            {
                let (crop_w, crop_h, virt_map) = resolve_virtualized_client_crop(
                    pt.x as f64,
                    pt.y as f64,
                    cli_w as u32,
                    cli_h as u32,
                    cw,
                    ch,
                );
                input_map = virt_map;
                raw_client.crop(0, 0, crop_w, crop_h)
            } else {
                input_map = screen_map_for_rect(screen_rect, raw_client.width, raw_client.height);
                raw_client
            };

            if frame_looks_blank(&final_frame) {
                return Err(CaptureError::Platform(
                    "目标窗口为硬件加速渲染且当前被遮挡（或最小化），请将目标窗口置于前台可见位置"
                        .into(),
                ));
            }
            Arc::new(final_frame)
        };

        let _ = used_screen_bitblt;
        let dpi = unsafe { GetDpiForWindow(self.hwnd) };
        let scale = if dpi > 0 { dpi as f64 / 96.0 } else { 1.0 };
        self.last_info.width = frame.width;
        self.last_info.height = frame.height;
        self.last_info.dpi_scale = scale;

        Ok(CapturedFrame {
            frame,
            ts_ms: now_ms(),
            screen_rect,
            dpi_scale: scale,
            input_map,
            health: CaptureHealth::Healthy,
        })
    }
}

pub struct WinMonitorSource {
    hmonitor: isize,
    rect: RECT,
    last_info: SourceInfo,
    scratch: WinGdiScratch,
}

impl WinMonitorSource {
    pub fn open(monitor_id: u64) -> Result<Self, CaptureError> {
        let _dpi = DpiAwarenessGuard::enter_per_monitor_v2();
        let monitors = enumerate_monitors();
        if monitors.is_empty() {
            if monitor_id != 0 {
                return Err(CaptureError::SourceUnavailable(
                    "目标显示器不存在或已断开".into(),
                ));
            }
            let vx = unsafe { GetSystemMetrics(76) };
            let vy = unsafe { GetSystemMetrics(77) };
            let w = unsafe { GetSystemMetrics(78) }.max(1);
            let h = unsafe { GetSystemMetrics(79) }.max(1);
            return Ok(Self {
                hmonitor: 0,
                rect: RECT {
                    left: vx,
                    top: vy,
                    right: vx + w,
                    bottom: vy + h,
                },
                last_info: SourceInfo {
                    kind: SourceKind::Monitor,
                    id: 0,
                    title: "全屏显示器".to_string(),
                    width: w as u32,
                    height: h as u32,
                    dpi_scale: 1.0,
                    backend: "win32-desktop".to_string(),
                },
                scratch: WinGdiScratch::default(),
            });
        }

        let selected = if monitor_id == 0 {
            monitors
                .iter()
                .find(|m| m.3)
                .or_else(|| monitors.first())
                .cloned()
        } else {
            monitors
                .into_iter()
                .find(|m| (m.0 as usize as u64) == monitor_id)
        };

        let Some((hmonitor, dev, rect, is_primary)) = selected else {
            return Err(CaptureError::SourceUnavailable(
                "目标显示器不存在或已断开".into(),
            ));
        };
        let w = (rect.right - rect.left).max(1) as u32;
        let h = (rect.bottom - rect.top).max(1) as u32;
        let label = dev.trim_start_matches("\\\\.\\");
        let title = if is_primary {
            format!("主显示器 {label}").trim().to_string()
        } else {
            format!("显示器 {label}").trim().to_string()
        };
        let dpi_scale = monitor_dpi_scale(hmonitor);
        Ok(Self {
            hmonitor,
            rect,
            last_info: SourceInfo {
                kind: SourceKind::Monitor,
                id: hmonitor as usize as u64,
                title,
                width: w,
                height: h,
                dpi_scale,
                backend: "win32-desktop".to_string(),
            },
            scratch: WinGdiScratch::default(),
        })
    }
}

impl FrameSource for WinMonitorSource {
    fn describe(&self) -> SourceInfo {
        self.last_info.clone()
    }

    fn grab(&mut self) -> Result<CapturedFrame, CaptureError> {
        let _dpi = DpiAwarenessGuard::enter_per_monitor_v2();
        let (mx, my, mw, mh) = if self.hmonitor != 0 {
            let mut info = MONITORINFOEXW::default();
            if unsafe { GetMonitorInfoW(self.hmonitor, &mut info) } == 0 {
                return Err(CaptureError::SourceUnavailable(
                    "目标显示器已断开连接".into(),
                ));
            }
            self.rect = info.rc_monitor;
            (
                self.rect.left,
                self.rect.top,
                (self.rect.right - self.rect.left).max(1),
                (self.rect.bottom - self.rect.top).max(1),
            )
        } else {
            (
                unsafe { GetSystemMetrics(76) },
                unsafe { GetSystemMetrics(77) },
                unsafe { GetSystemMetrics(78) }.max(1),
                unsafe { GetSystemMetrics(79) }.max(1),
            )
        };

        let scr_dc = DcGuard(0, unsafe { GetDC(0) });
        if !self.scratch.ensure(scr_dc.1, mw, mh) {
            return Err(CaptureError::Platform("Win32 屏幕截取创建失败".into()));
        }
        let old = unsafe { SelectObject(self.scratch.mem_dc, self.scratch.bmp) };
        unsafe { BitBlt(self.scratch.mem_dc, 0, 0, mw, mh, scr_dc.1, mx, my, SRCCOPY) };
        unsafe { SelectObject(self.scratch.mem_dc, old) };

        let frame = self.scratch.read_rgba_arc()?;
        let dpi_scale = monitor_dpi_scale(self.hmonitor);
        self.last_info.width = frame.width;
        self.last_info.height = frame.height;
        self.last_info.dpi_scale = dpi_scale;
        let screen_rect = ScreenRect {
            x: mx as f64,
            y: my as f64,
            width: mw as f64,
            height: mh as f64,
        };
        let input_map = screen_map_for_rect(screen_rect, frame.width, frame.height);
        Ok(CapturedFrame {
            frame,
            ts_ms: now_ms(),
            screen_rect,
            dpi_scale,
            input_map,
            health: CaptureHealth::Healthy,
        })
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}
