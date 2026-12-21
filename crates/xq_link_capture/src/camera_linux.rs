//! Pure-Rust Linux V4L2 camera backend (zero external C/bindgen dependencies).

use std::ffi::{c_int, c_short, c_void};
use std::fs::{File, OpenOptions};
use std::os::unix::io::AsRawFd;
use std::ptr;

use xq_link_vision::RgbaFrame;

use crate::{CameraInfo, CaptureError};

#[cfg(target_env = "musl")]
type IoctlReq = c_int;
#[cfg(not(target_env = "musl"))]
type IoctlReq = std::ffi::c_ulong;

const PROT_READ: c_int = 0x1;
const PROT_WRITE: c_int = 0x2;
const MAP_SHARED: c_int = 0x01;
const POLLIN: c_short = 0x0001;

// V4L2 ioctl request codes (Linux asm-generic/ioctl.h)
const VIDIOC_QUERYCAP: IoctlReq = 0x8068_5600;
const VIDIOC_S_FMT: IoctlReq = 0xC0D0_5605;
const VIDIOC_REQBUFS: IoctlReq = 0xC014_5608;
const VIDIOC_QUERYBUF: IoctlReq = 0xC058_5609;
const VIDIOC_QBUF: IoctlReq = 0xC058_560F;
const VIDIOC_DQBUF: IoctlReq = 0xC058_5611;
const VIDIOC_STREAMON: IoctlReq = 0x4004_5612;
const VIDIOC_STREAMOFF: IoctlReq = 0x4004_5613;

const V4L2_BUF_TYPE_VIDEO_CAPTURE: u32 = 1;
const V4L2_MEMORY_MMAP: u32 = 1;
const V4L2_FIELD_ANY: u32 = 0;

const V4L2_CAP_VIDEO_CAPTURE: u32 = 0x0000_0001;
const V4L2_CAP_STREAMING: u32 = 0x0400_0000;
const V4L2_CAP_DEVICE_CAPS: u32 = 0x8000_0000;

const PIX_FMT_YUYV: u32 = u32::from_le_bytes(*b"YUYV");
const PIX_FMT_MJPG: u32 = u32::from_le_bytes(*b"MJPG");
const PIX_FMT_RGB3: u32 = u32::from_le_bytes(*b"RGB3");

#[allow(dead_code)]
#[repr(C)]
struct PollFd {
    fd: c_int,
    events: c_short,
    revents: c_short,
}

extern "C" {
    fn ioctl(fd: c_int, request: IoctlReq, ...) -> c_int;
    fn mmap(
        addr: *mut c_void,
        length: usize,
        prot: c_int,
        flags: c_int,
        fd: c_int,
        offset: i64,
    ) -> *mut c_void;
    fn munmap(addr: *mut c_void, length: usize) -> c_int;
    fn poll(fds: *mut PollFd, nfds: std::ffi::c_ulong, timeout: c_int) -> c_int;
}

#[allow(dead_code)]
#[repr(C)]
struct V4l2Capability {
    driver: [u8; 16],
    card: [u8; 32],
    bus_info: [u8; 32],
    version: u32,
    capabilities: u32,
    device_caps: u32,
    reserved: [u32; 3],
}

#[allow(dead_code)]
#[repr(C)]
#[derive(Clone, Copy)]
struct V4l2PixFormat {
    width: u32,
    height: u32,
    pixelformat: u32,
    field: u32,
    bytesperline: u32,
    sizeimage: u32,
    colorspace: u32,
    priv_: u32,
    flags: u32,
    enc: u32,
    quantization: u32,
    xfer_func: u32,
}

#[allow(dead_code)]
#[repr(C)]
struct V4l2Format {
    type_: u32,
    _pad: u32,
    pix: V4l2PixFormat,
    _raw_tail: [u8; 200 - std::mem::size_of::<V4l2PixFormat>()],
}

#[allow(dead_code)]
#[repr(C)]
struct V4l2RequestBuffers {
    count: u32,
    type_: u32,
    memory: u32,
    capabilities: u32,
    flags: u8,
    reserved: [u8; 3],
}

#[allow(dead_code)]
#[repr(C)]
#[derive(Clone, Copy)]
struct Timeval {
    tv_sec: i64,
    tv_usec: i64,
}

#[allow(dead_code)]
#[repr(C)]
#[derive(Clone, Copy)]
struct V4l2Timecode {
    type_: u32,
    flags: u32,
    frames: u8,
    seconds: u8,
    minutes: u8,
    hours: u8,
    userbits: [u8; 4],
}

#[allow(dead_code)]
#[repr(C)]
struct V4l2Buffer {
    index: u32,
    type_: u32,
    bytesused: u32,
    flags: u32,
    field: u32,
    _pad0: u32,
    timestamp: Timeval,
    timecode: V4l2Timecode,
    sequence: u32,
    memory: u32,
    offset: u32,
    _pad1: u32,
    length: u32,
    reserved2: u32,
    request_fd: i32,
}

fn cstr_from_bytes(bytes: &[u8]) -> String {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    String::from_utf8_lossy(&bytes[..end]).trim().to_string()
}

fn device_supports_capture(cap: &V4l2Capability) -> bool {
    let effective = if (cap.capabilities & V4L2_CAP_DEVICE_CAPS) != 0 {
        cap.device_caps
    } else {
        cap.capabilities
    };
    (effective & V4L2_CAP_VIDEO_CAPTURE) != 0 && (effective & V4L2_CAP_STREAMING) != 0
}

fn name_looks_virtual(name: &str) -> bool {
    let low = name.to_ascii_lowercase();
    low.contains("virtual")
        || low.contains("obs")
        || low.contains("v4l2loopback")
        || low.contains("droidcam")
        || low.contains("iriun")
}

pub fn list_cameras() -> Vec<CameraInfo> {
    let mut out = Vec::new();
    for idx in 0u32..32 {
        let path = format!("/dev/video{idx}");
        let Ok(file) = OpenOptions::new().read(true).write(true).open(&path) else {
            continue;
        };
        let mut cap: V4l2Capability = unsafe { std::mem::zeroed() };
        let rc = unsafe { ioctl(file.as_raw_fd(), VIDIOC_QUERYCAP, &mut cap) };
        if rc == 0 && device_supports_capture(&cap) {
            let card = cstr_from_bytes(&cap.card);
            let name = if card.is_empty() {
                format!("摄像头 {path}")
            } else {
                card
            };
            out.push(CameraInfo {
                device_index: idx,
                is_continuity_or_virtual: name_looks_virtual(&name),
                name,
            });
        }
    }
    out
}

struct MmapBuf {
    ptr: *mut c_void,
    len: usize,
}

unsafe impl Send for MmapBuf {}

impl Drop for MmapBuf {
    fn drop(&mut self) {
        if !self.ptr.is_null() {
            unsafe {
                munmap(self.ptr, self.len);
            }
            self.ptr = ptr::null_mut();
        }
    }
}

pub struct LinuxCamera {
    file: File,
    name: String,
    width: u32,
    height: u32,
    pixfmt: u32,
    bufs: Vec<MmapBuf>,
}

impl LinuxCamera {
    pub fn open(device_index: u32, req_w: u32, req_h: u32) -> Result<Self, CaptureError> {
        let path = format!("/dev/video{device_index}");
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .open(&path)
            .map_err(|e| CaptureError::Platform(format!("无法打开 {path}：{e}")))?;
        let fd = file.as_raw_fd();

        let mut cap: V4l2Capability = unsafe { std::mem::zeroed() };
        if unsafe { ioctl(fd, VIDIOC_QUERYCAP, &mut cap) } != 0 || !device_supports_capture(&cap) {
            return Err(CaptureError::Platform(format!(
                "{path} 不支持 V4L2 视频流采集"
            )));
        }
        let card = cstr_from_bytes(&cap.card);
        let name = if card.is_empty() { path.clone() } else { card };

        // Negotiate YUYV, MJPG, or RGB24
        let mut negotiated: Option<(u32, u32, u32)> = None;
        for &pix in &[PIX_FMT_YUYV, PIX_FMT_MJPG, PIX_FMT_RGB3] {
            let mut fmt: V4l2Format = unsafe { std::mem::zeroed() };
            fmt.type_ = V4L2_BUF_TYPE_VIDEO_CAPTURE;
            fmt.pix.width = req_w;
            fmt.pix.height = req_h;
            fmt.pix.pixelformat = pix;
            fmt.pix.field = V4L2_FIELD_ANY;
            if unsafe { ioctl(fd, VIDIOC_S_FMT, &mut fmt) } == 0
                && fmt.pix.width > 0
                && fmt.pix.height > 0
                && matches!(
                    fmt.pix.pixelformat,
                    PIX_FMT_YUYV | PIX_FMT_MJPG | PIX_FMT_RGB3
                )
            {
                negotiated = Some((fmt.pix.width, fmt.pix.height, fmt.pix.pixelformat));
                break;
            }
        }
        let (width, height, pixfmt) = negotiated.ok_or_else(|| {
            CaptureError::Platform(format!(
                "无法协商 {path} 的视频格式（需支持 YUYV/MJPG/RGB24）"
            ))
        })?;

        let mut req: V4l2RequestBuffers = unsafe { std::mem::zeroed() };
        req.count = 2;
        req.type_ = V4L2_BUF_TYPE_VIDEO_CAPTURE;
        req.memory = V4L2_MEMORY_MMAP;
        if unsafe { ioctl(fd, VIDIOC_REQBUFS, &mut req) } != 0 || req.count == 0 {
            return Err(CaptureError::Platform("V4L2 申请采集缓冲区失败".into()));
        }

        let mut bufs = Vec::with_capacity(req.count as usize);
        for i in 0..req.count {
            let mut buf: V4l2Buffer = unsafe { std::mem::zeroed() };
            buf.type_ = V4L2_BUF_TYPE_VIDEO_CAPTURE;
            buf.memory = V4L2_MEMORY_MMAP;
            buf.index = i;
            if unsafe { ioctl(fd, VIDIOC_QUERYBUF, &mut buf) } != 0 {
                return Err(CaptureError::Platform("V4L2 查询缓冲区失败".into()));
            }
            let mapped = unsafe {
                mmap(
                    ptr::null_mut(),
                    buf.length as usize,
                    PROT_READ | PROT_WRITE,
                    MAP_SHARED,
                    fd,
                    i64::from(buf.offset),
                )
            };
            if mapped.is_null() || mapped as isize == -1 {
                return Err(CaptureError::Platform("V4L2 映射缓冲区失败".into()));
            }
            bufs.push(MmapBuf {
                ptr: mapped,
                len: buf.length as usize,
            });
            if unsafe { ioctl(fd, VIDIOC_QBUF, &mut buf) } != 0 {
                return Err(CaptureError::Platform("V4L2 入队缓冲区失败".into()));
            }
        }

        let mut stream_type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
        if unsafe { ioctl(fd, VIDIOC_STREAMON, &mut stream_type) } != 0 {
            return Err(CaptureError::Platform("V4L2 启动视频流失败".into()));
        }

        Ok(Self {
            file,
            name,
            width,
            height,
            pixfmt,
            bufs,
        })
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn grab(&mut self, timeout_ms: i32) -> Result<RgbaFrame, CaptureError> {
        let fd = self.file.as_raw_fd();
        let mut pfd = PollFd {
            fd,
            events: POLLIN,
            revents: 0,
        };
        let ready = unsafe { poll(&mut pfd, 1, timeout_ms) };
        if ready <= 0 {
            return Err(CaptureError::Platform("等待摄像头画面超时".into()));
        }

        // Dequeue the first ready buffer, then drain any newer already-queued frames
        // so throttled 3-5 fps grabs always decode the freshest image.
        let mut buf: V4l2Buffer = unsafe { std::mem::zeroed() };
        buf.type_ = V4L2_BUF_TYPE_VIDEO_CAPTURE;
        buf.memory = V4L2_MEMORY_MMAP;
        if unsafe { ioctl(fd, VIDIOC_DQBUF, &mut buf) } != 0 {
            return Err(CaptureError::Platform("读取 V4L2 帧失败".into()));
        }

        for _ in 0..self.bufs.len() {
            let mut next_pfd = PollFd {
                fd,
                events: POLLIN,
                revents: 0,
            };
            if unsafe { poll(&mut next_pfd, 1, 0) } <= 0 {
                break;
            }
            let _ = unsafe { ioctl(fd, VIDIOC_QBUF, &mut buf) };
            let mut next_buf: V4l2Buffer = unsafe { std::mem::zeroed() };
            next_buf.type_ = V4L2_BUF_TYPE_VIDEO_CAPTURE;
            next_buf.memory = V4L2_MEMORY_MMAP;
            if unsafe { ioctl(fd, VIDIOC_DQBUF, &mut next_buf) } != 0 {
                return Err(CaptureError::Platform("读取 V4L2 帧失败".into()));
            }
            buf = next_buf;
        }

        let idx = buf.index as usize;
        let result = if let Some(mb) = self.bufs.get(idx) {
            let used = (buf.bytesused as usize).min(mb.len);
            let slice = unsafe { std::slice::from_raw_parts(mb.ptr as *const u8, used) };
            decode_v4l2_frame(slice, self.width, self.height, self.pixfmt)
        } else {
            Err(CaptureError::Platform("V4L2 缓冲区索引越界".into()))
        };

        let _ = unsafe { ioctl(fd, VIDIOC_QBUF, &mut buf) };
        result
    }
}

impl Drop for LinuxCamera {
    fn drop(&mut self) {
        let fd = self.file.as_raw_fd();
        let mut stream_type = V4L2_BUF_TYPE_VIDEO_CAPTURE;
        let _ = unsafe { ioctl(fd, VIDIOC_STREAMOFF, &mut stream_type) };
        // MmapBuf::drop handles munmap for every mapped buffer.
    }
}

fn decode_v4l2_frame(
    data: &[u8],
    width: u32,
    height: u32,
    pixfmt: u32,
) -> Result<RgbaFrame, CaptureError> {
    match pixfmt {
        PIX_FMT_YUYV => {
            let rgba = crate::camera::yuyv_to_rgba(data, width, height)?;
            Ok(RgbaFrame {
                width,
                height,
                data: rgba,
            })
        }
        PIX_FMT_RGB3 => {
            let expected = (width as usize) * (height as usize) * 3;
            if data.len() < expected {
                return Err(CaptureError::Platform("RGB24 摄像头帧字节不足".into()));
            }
            let mut rgba = Vec::with_capacity((width as usize) * (height as usize) * 4);
            for px in data[..expected].chunks_exact(3) {
                rgba.extend_from_slice(&[px[0], px[1], px[2], 255]);
            }
            Ok(RgbaFrame {
                width,
                height,
                data: rgba,
            })
        }
        PIX_FMT_MJPG => {
            let img = image::load_from_memory(data)
                .map_err(|e| CaptureError::Platform(format!("解码 MJPG 摄像头帧失败：{e}")))?
                .to_rgba8();
            let (w, h) = img.dimensions();
            Ok(RgbaFrame {
                width: w,
                height: h,
                data: img.into_raw(),
            })
        }
        _ => Err(CaptureError::Platform("不支持的 V4L2 像素格式".into())),
    }
}
