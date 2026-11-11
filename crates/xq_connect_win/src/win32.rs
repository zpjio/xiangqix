//! Win32 PrintWindow / BitBlt capture (feature `win32-capture`, Windows only).
//! Clean-room: uses public Win32 APIs; no Shark code.

#![allow(non_snake_case)]

use crate::{GrayImage, ScreenCapture};
use std::mem::size_of;

type BOOL = i32;
type HWND = *mut std::ffi::c_void;
type HDC = *mut std::ffi::c_void;
type HBITMAP = *mut std::ffi::c_void;
type HGDIOBJ = *mut std::ffi::c_void;

#[repr(C)]
struct RECT {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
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

const SRCCOPY: u32 = 0x00CC_0020;
const BI_RGB: u32 = 0;
const DIB_RGB_COLORS: u32 = 0;
const PW_CLIENTONLY: u32 = 0x1;
const PW_RENDERFULLCONTENT: u32 = 0x2;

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
                // Fallback BitBlt from window DC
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
                // BGRA → luma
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
