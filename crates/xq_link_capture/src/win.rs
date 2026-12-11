use std::ffi::c_void;
use std::time::{SystemTime, UNIX_EPOCH};

use xq_link_vision::RgbaFrame;

use crate::{
    CaptureError, CapturedFrame, FrameSource, MonitorInfo, ScreenRect, SourceInfo, SourceKind,
    WindowEnumerator, WindowInfo,
};

const PW_RENDERFULLCONTENT: u32 = 0x0000_0002;
const SRCCOPY: u32 = 0x00CC_0020;
const BI_RGB: u32 = 0;
const DIB_RGB_COLORS: u32 = 0;
const MONITORINFOF_PRIMARY: u32 = 1;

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

struct MemDcGuard(isize);
impl Drop for MemDcGuard {
    fn drop(&mut self) {
        if self.0 != 0 {
            unsafe { DeleteDC(self.0) };
        }
    }
}

struct ObjGuard(isize);
impl Drop for ObjGuard {
    fn drop(&mut self) {
        if self.0 != 0 {
            unsafe { DeleteObject(self.0) };
        }
    }
}

unsafe extern "system" fn enum_windows_cb(hwnd: isize, l_param: isize) -> i32 {
    if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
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

    let list = &mut *(l_param as *mut Vec<WindowInfo>);
    list.push(WindowInfo {
        id: hwnd as u64,
        title,
        app_name: format!("pid:{pid}"),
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
                    dpi_scale: 1.0,
                    is_primary,
                }
            })
            .collect())
    }
}

pub struct WinWindowSource {
    hwnd: isize,
    last_info: SourceInfo,
}

impl WinWindowSource {
    pub fn open(window_id: u64) -> Result<Self, CaptureError> {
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
        })
    }
}

impl FrameSource for WinWindowSource {
    fn describe(&self) -> SourceInfo {
        self.last_info.clone()
    }

    fn grab(&mut self) -> Result<CapturedFrame, CaptureError> {
        if unsafe { IsWindow(self.hwnd) } == 0 {
            return Err(CaptureError::SourceUnavailable("目标窗口已关闭".into()));
        }
        if unsafe { IsIconic(self.hwnd) } != 0 {
            return Err(CaptureError::SourceUnavailable(
                "目标窗口已最小化，请还原窗口后继续".into(),
            ));
        }

        let mut win_rect = RECT::default();
        unsafe { GetWindowRect(self.hwnd, &mut win_rect) };
        let mut client_rect = RECT::default();
        unsafe { GetClientRect(self.hwnd, &mut client_rect) };
        let full_w = (win_rect.right - win_rect.left).max(1);
        let full_h = (win_rect.bottom - win_rect.top).max(1);
        let cli_w = client_rect.right.max(1);
        let cli_h = client_rect.bottom.max(1);

        let mut pt = POINT { x: 0, y: 0 };
        unsafe { ClientToScreen(self.hwnd, &mut pt) };

        let src_dc = DcGuard(self.hwnd, unsafe { GetDC(self.hwnd) });
        let mem_dc = MemDcGuard(unsafe { CreateCompatibleDC(src_dc.1) });
        let bmp = ObjGuard(unsafe { CreateCompatibleBitmap(src_dc.1, full_w, full_h) });
        if src_dc.1 == 0 || mem_dc.0 == 0 || bmp.0 == 0 {
            return Err(CaptureError::Platform("Win32 DC/Bitmap 创建失败".into()));
        }
        let old = unsafe { SelectObject(mem_dc.0, bmp.0) };
        let ok = unsafe { PrintWindow(self.hwnd, mem_dc.0, PW_RENDERFULLCONTENT) };
        if ok == 0 {
            let _ = unsafe { BitBlt(mem_dc.0, 0, 0, cli_w, cli_h, src_dc.1, 0, 0, SRCCOPY) };
        }
        unsafe { SelectObject(mem_dc.0, old) };

        let frame_full = read_bitmap_rgba(mem_dc.0, bmp.0, full_w, full_h)?;
        let off_x = (pt.x - win_rect.left).max(0) as u32;
        let off_y = (pt.y - win_rect.top).max(0) as u32;
        let frame = if ok != 0
            && off_x + cli_w as u32 <= full_w as u32
            && off_y + cli_h as u32 <= full_h as u32
        {
            frame_full.crop(off_x, off_y, cli_w as u32, cli_h as u32)
        } else {
            frame_full.crop(0, 0, cli_w as u32, cli_h as u32)
        };

        let dpi = unsafe { GetDpiForWindow(self.hwnd) };
        let scale = if dpi > 0 { dpi as f64 / 96.0 } else { 1.0 };
        self.last_info.width = frame.width;
        self.last_info.height = frame.height;
        self.last_info.dpi_scale = scale;

        Ok(CapturedFrame {
            frame,
            ts_ms: now_ms(),
            screen_rect: ScreenRect {
                x: pt.x as f64,
                y: pt.y as f64,
                width: cli_w as f64,
                height: cli_h as f64,
            },
            dpi_scale: scale,
        })
    }
}

pub struct WinMonitorSource {
    hmonitor: isize,
    rect: RECT,
    last_info: SourceInfo,
}

impl WinMonitorSource {
    pub fn open(monitor_id: u64) -> Result<Self, CaptureError> {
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
        Ok(Self {
            hmonitor,
            rect,
            last_info: SourceInfo {
                kind: SourceKind::Monitor,
                id: hmonitor as usize as u64,
                title,
                width: w,
                height: h,
                dpi_scale: 1.0,
                backend: "win32-desktop".to_string(),
            },
        })
    }
}

impl FrameSource for WinMonitorSource {
    fn describe(&self) -> SourceInfo {
        self.last_info.clone()
    }

    fn grab(&mut self) -> Result<CapturedFrame, CaptureError> {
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
        let mem_dc = MemDcGuard(unsafe { CreateCompatibleDC(scr_dc.1) });
        let bmp = ObjGuard(unsafe { CreateCompatibleBitmap(scr_dc.1, mw, mh) });
        if scr_dc.1 == 0 || mem_dc.0 == 0 || bmp.0 == 0 {
            return Err(CaptureError::Platform("Win32 屏幕截取创建失败".into()));
        }
        let old = unsafe { SelectObject(mem_dc.0, bmp.0) };
        unsafe { BitBlt(mem_dc.0, 0, 0, mw, mh, scr_dc.1, mx, my, SRCCOPY) };
        unsafe { SelectObject(mem_dc.0, old) };

        let frame = read_bitmap_rgba(mem_dc.0, bmp.0, mw, mh)?;
        self.last_info.width = frame.width;
        self.last_info.height = frame.height;
        Ok(CapturedFrame {
            frame,
            ts_ms: now_ms(),
            screen_rect: ScreenRect {
                x: mx as f64,
                y: my as f64,
                width: mw as f64,
                height: mh as f64,
            },
            dpi_scale: 1.0,
        })
    }
}

fn read_bitmap_rgba(hdc: isize, hbm: isize, w: i32, h: i32) -> Result<RgbaFrame, CaptureError> {
    let mut bmi = BITMAPINFO::default();
    bmi.bmi_header.bi_size = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
    bmi.bmi_header.bi_width = w;
    bmi.bmi_header.bi_height = -h; // top-down
    bmi.bmi_header.bi_planes = 1;
    bmi.bmi_header.bi_bit_count = 32;
    bmi.bmi_header.bi_compression = BI_RGB;

    let mut buf = vec![0u8; (w * h * 4) as usize];
    let lines = unsafe {
        GetDIBits(
            hdc,
            hbm,
            0,
            h as u32,
            buf.as_mut_ptr().cast(),
            &mut bmi,
            DIB_RGB_COLORS,
        )
    };
    if lines == 0 {
        return Err(CaptureError::Platform("GetDIBits failed".into()));
    }
    for px in buf.chunks_exact_mut(4) {
        px.swap(0, 2); // BGRA -> RGBA
        px[3] = 255;
    }
    RgbaFrame::new(w as u32, h as u32, buf).map_err(|e| CaptureError::Platform(e.to_string()))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}
