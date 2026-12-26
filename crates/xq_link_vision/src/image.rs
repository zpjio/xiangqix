use std::io::Cursor;
use std::path::Path;

use image::imageops::FilterType;
use image::{DynamicImage, ImageFormat, RgbaImage};

use crate::VisionError;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RgbaFrame {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

impl RgbaFrame {
    pub fn new(width: u32, height: u32, data: Vec<u8>) -> Result<Self, VisionError> {
        let expected = (width as usize)
            .checked_mul(height as usize)
            .and_then(|n| n.checked_mul(4))
            .ok_or_else(|| VisionError::InvalidImage("dimensions overflow".into()))?;
        if data.len() != expected {
            return Err(VisionError::InvalidImage(format!(
                "expected {expected} bytes for {width}x{height} RGBA, got {}",
                data.len()
            )));
        }
        Ok(Self {
            width,
            height,
            data,
        })
    }

    pub fn from_dynamic_image(img: DynamicImage) -> Self {
        let rgba = img.to_rgba8();
        let (width, height) = rgba.dimensions();
        Self {
            width,
            height,
            data: rgba.into_raw(),
        }
    }

    pub fn from_image_bytes(bytes: &[u8]) -> Result<Self, VisionError> {
        let img = image::load_from_memory(bytes)
            .map_err(|e| VisionError::ImageCodec(format!("decode bytes: {e}")))?;
        Ok(Self::from_dynamic_image(img))
    }

    pub fn from_file(path: &Path) -> Result<Self, VisionError> {
        let img = image::open(path)
            .map_err(|e| VisionError::ImageCodec(format!("open {}: {e}", path.display())))?;
        Ok(Self::from_dynamic_image(img))
    }

    pub fn to_rgba_image(&self) -> Result<RgbaImage, VisionError> {
        RgbaImage::from_raw(self.width, self.height, self.data.clone())
            .ok_or_else(|| VisionError::InvalidImage("raw buffer mismatch".into()))
    }

    pub fn save_png(&self, path: &Path) -> Result<(), VisionError> {
        let img = self.to_rgba_image()?;
        img.save_with_format(path, ImageFormat::Png)
            .map_err(|e| VisionError::ImageCodec(format!("save png {}: {e}", path.display())))
    }

    pub fn encode_jpeg_bytes(&self, max_dim: u32) -> Result<Vec<u8>, VisionError> {
        let expected_len = (self.width as usize)
            .checked_mul(self.height as usize)
            .and_then(|n| n.checked_mul(4))
            .ok_or_else(|| VisionError::InvalidImage("dimensions overflow".into()))?;
        if self.width == 0 || self.height == 0 || self.data.len() < expected_len {
            return Err(VisionError::InvalidImage(
                "invalid frame dimensions or buffer length".into(),
            ));
        }

        let max_dim = max_dim.max(32);
        let (nw, nh) = if self.width <= max_dim && self.height <= max_dim {
            (self.width, self.height)
        } else {
            let scale = max_dim as f64 / self.width.max(self.height) as f64;
            (
                ((self.width as f64 * scale).round() as u32).max(1),
                ((self.height as f64 * scale).round() as u32).max(1),
            )
        };

        let mut rgb = image::RgbImage::new(nw, nh);
        let src_w = self.width as u64;
        let src_h = self.height as u64;
        let dst_w = nw as u64;
        let dst_h = nh as u64;
        let out_buf = rgb.as_mut();
        for dy in 0..dst_h {
            let sy = ((dy * src_h) / dst_h).min(src_h - 1) as usize;
            let src_row = sy * self.width as usize;
            let dst_row = dy as usize * nw as usize;
            for dx in 0..dst_w {
                let sx = ((dx * src_w) / dst_w).min(src_w - 1) as usize;
                let si = (src_row + sx) * 4;
                let di = (dst_row + dx as usize) * 3;
                out_buf[di] = self.data[si];
                out_buf[di + 1] = self.data[si + 1];
                out_buf[di + 2] = self.data[si + 2];
            }
        }

        let mut out = Cursor::new(Vec::new());
        rgb.write_to(&mut out, ImageFormat::Jpeg)
            .map_err(|e| VisionError::ImageCodec(format!("encode jpeg: {e}")))?;
        Ok(out.into_inner())
    }

    pub fn encode_png_bytes(&self, max_dim: u32) -> Result<Vec<u8>, VisionError> {
        let img = self.to_rgba_image()?;
        let dyn_img = DynamicImage::ImageRgba8(img);
        let resized = resize_to_max_dim(dyn_img, max_dim);
        let mut out = Cursor::new(Vec::new());
        resized
            .write_to(&mut out, ImageFormat::Png)
            .map_err(|e| VisionError::ImageCodec(format!("encode png: {e}")))?;
        Ok(out.into_inner())
    }

    pub fn crop(&self, x: u32, y: u32, width: u32, height: u32) -> Self {
        let x0 = x.min(self.width);
        let y0 = y.min(self.height);
        let cw = width.min(self.width.saturating_sub(x0));
        let ch = height.min(self.height.saturating_sub(y0));
        let mut out = Vec::with_capacity(cw as usize * ch as usize * 4);
        let stride = self.width as usize * 4;
        let row_bytes = cw as usize * 4;
        for row in y0..y0 + ch {
            let start = row as usize * stride + x0 as usize * 4;
            out.extend_from_slice(&self.data[start..start + row_bytes]);
        }
        Self {
            width: cw,
            height: ch,
            data: out,
        }
    }

    pub fn resize_bilinear(&self, dst_w: u32, dst_h: u32) -> Self {
        if dst_w == 0 || dst_h == 0 || self.width == 0 || self.height == 0 {
            return Self {
                width: dst_w,
                height: dst_h,
                data: vec![0u8; dst_w as usize * dst_h as usize * 4],
            };
        }
        let mut out = vec![0u8; dst_w as usize * dst_h as usize * 4];
        let sx = self.width as f64 / dst_w as f64;
        let sy = self.height as f64 / dst_h as f64;
        for dy in 0..dst_h {
            let src_y = (dy as f64 + 0.5) * sy - 0.5;
            for dx in 0..dst_w {
                let src_x = (dx as f64 + 0.5) * sx - 0.5;
                let px = self.bilinear_sample_rgba(src_x, src_y);
                let idx = (dy as usize * dst_w as usize + dx as usize) * 4;
                out[idx] = px[0].round().clamp(0.0, 255.0) as u8;
                out[idx + 1] = px[1].round().clamp(0.0, 255.0) as u8;
                out[idx + 2] = px[2].round().clamp(0.0, 255.0) as u8;
                out[idx + 3] = px[3].round().clamp(0.0, 255.0) as u8;
            }
        }
        Self {
            width: dst_w,
            height: dst_h,
            data: out,
        }
    }

    #[inline]
    pub fn bilinear_sample_rgba(&self, x: f64, y: f64) -> [f32; 4] {
        if self.width == 0 || self.height == 0 {
            return [0.0; 4];
        }
        let max_x = (self.width - 1) as f64;
        let max_y = (self.height - 1) as f64;
        let cx = x.clamp(0.0, max_x);
        let cy = y.clamp(0.0, max_y);
        let x0 = cx.floor() as u32;
        let y0 = cy.floor() as u32;
        let x1 = (x0 + 1).min(self.width - 1);
        let y1 = (y0 + 1).min(self.height - 1);
        let fx = (cx - x0 as f64) as f32;
        let fy = (cy - y0 as f64) as f32;

        let idx =
            |px: u32, py: u32| -> usize { (py as usize * self.width as usize + px as usize) * 4 };
        let i00 = idx(x0, y0);
        let i10 = idx(x1, y0);
        let i01 = idx(x0, y1);
        let i11 = idx(x1, y1);

        let w00 = (1.0 - fx) * (1.0 - fy);
        let w10 = fx * (1.0 - fy);
        let w01 = (1.0 - fx) * fy;
        let w11 = fx * fy;

        let mut out = [0.0f32; 4];
        for (c, slot) in out.iter_mut().enumerate() {
            *slot = self.data[i00 + c] as f32 * w00
                + self.data[i10 + c] as f32 * w10
                + self.data[i01 + c] as f32 * w01
                + self.data[i11 + c] as f32 * w11;
        }
        out
    }

    pub fn to_gray(&self) -> GrayImage {
        let len = self.width as usize * self.height as usize;
        let mut out = vec![0u8; len];
        for (dst, px) in out.iter_mut().zip(self.data.chunks_exact(4)) {
            *dst =
                ((77u32 * px[0] as u32 + 150u32 * px[1] as u32 + 29u32 * px[2] as u32) >> 8) as u8;
        }
        GrayImage {
            width: self.width,
            height: self.height,
            data: out,
        }
    }

    pub fn crop_to_gray(&self, x: u32, y: u32, width: u32, height: u32) -> GrayImage {
        let x0 = x.min(self.width);
        let y0 = y.min(self.height);
        let cw = width.min(self.width.saturating_sub(x0));
        let ch = height.min(self.height.saturating_sub(y0));
        let mut out = vec![0u8; cw as usize * ch as usize];
        let src_w = self.width as usize;
        let cw_usize = cw as usize;
        for row in 0..ch as usize {
            let src_start = ((y0 as usize + row) * src_w + x0 as usize) * 4;
            let src_row = &self.data[src_start..src_start + cw_usize * 4];
            let dst_row = &mut out[row * cw_usize..(row + 1) * cw_usize];
            for (dst, px) in dst_row.iter_mut().zip(src_row.chunks_exact(4)) {
                *dst = ((77u32 * px[0] as u32 + 150u32 * px[1] as u32 + 29u32 * px[2] as u32) >> 8)
                    as u8;
            }
        }
        GrayImage {
            width: cw,
            height: ch,
            data: out,
        }
    }

    pub fn crop_to_gray_strided(
        &self,
        x: u32,
        y: u32,
        width: u32,
        height: u32,
        stride: u32,
    ) -> GrayImage {
        if stride <= 1 {
            return self.crop_to_gray(x, y, width, height);
        }
        let x0 = x.min(self.width);
        let y0 = y.min(self.height);
        let cw = width.min(self.width.saturating_sub(x0));
        let ch = height.min(self.height.saturating_sub(y0));
        if cw == 0 || ch == 0 {
            return GrayImage {
                width: cw,
                height: ch,
                data: Vec::new(),
            };
        }
        let nw = (cw / stride).max(1);
        let nh = (ch / stride).max(1);
        let mut out = vec![0u8; nw as usize * nh as usize];
        let src_w = self.width as usize;
        let nw_usize = nw as usize;
        for dy in 0..nh {
            let sy = y0 as usize + (dy * stride).min(ch - 1) as usize;
            let row_base = sy * src_w + x0 as usize;
            let dst_row = &mut out[dy as usize * nw_usize..(dy as usize + 1) * nw_usize];
            for (dx, dst) in dst_row.iter_mut().enumerate() {
                let sx = ((dx as u32) * stride).min(cw - 1) as usize;
                let si = (row_base + sx) * 4;
                *dst = ((77u32 * self.data[si] as u32
                    + 150u32 * self.data[si + 1] as u32
                    + 29u32 * self.data[si + 2] as u32)
                    >> 8) as u8;
            }
        }
        GrayImage {
            width: nw,
            height: nh,
            data: out,
        }
    }
}

fn resize_to_max_dim(img: DynamicImage, max_dim: u32) -> DynamicImage {
    let max_dim = max_dim.max(32);
    let (w, h) = (img.width(), img.height());
    if w <= max_dim && h <= max_dim {
        return img;
    }
    let scale = max_dim as f64 / w.max(h) as f64;
    let nw = ((w as f64 * scale).round() as u32).max(1);
    let nh = ((h as f64 * scale).round() as u32).max(1);
    img.resize_exact(nw, nh, FilterType::Triangle)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GrayImage {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

impl GrayImage {
    pub fn crop(&self, x: u32, y: u32, width: u32, height: u32) -> Self {
        let x0 = x.min(self.width);
        let y0 = y.min(self.height);
        let cw = width.min(self.width.saturating_sub(x0));
        let ch = height.min(self.height.saturating_sub(y0));
        let mut out = Vec::with_capacity(cw as usize * ch as usize);
        let stride = self.width as usize;
        for row in y0..y0 + ch {
            let start = row as usize * stride + x0 as usize;
            out.extend_from_slice(&self.data[start..start + cw as usize]);
        }
        Self {
            width: cw,
            height: ch,
            data: out,
        }
    }

    pub fn downsample_stride(&self, stride: u32) -> Self {
        if stride <= 1 || self.width == 0 || self.height == 0 || self.data.is_empty() {
            return self.clone();
        }
        let nw = (self.width / stride).max(1);
        let nh = (self.height / stride).max(1);
        let mut data = Vec::with_capacity(nw as usize * nh as usize);
        for y in 0..nh {
            let sy = (y * stride).min(self.height - 1) as usize;
            for x in 0..nw {
                let sx = (x * stride).min(self.width - 1) as usize;
                data.push(self.data[sy * self.width as usize + sx]);
            }
        }
        Self {
            width: nw,
            height: nh,
            data,
        }
    }

    /// Compute `(|Gx|, |Gy|)` Sobel magnitudes across interior pixels.
    pub fn sobel_xy(&self) -> (Vec<u16>, Vec<u16>) {
        let w = self.width as usize;
        let h = self.height as usize;
        let len = w * h;
        let mut gx = vec![0u16; len];
        let mut gy = vec![0u16; len];
        if w < 3 || h < 3 {
            return (gx, gy);
        }
        for y in 1..h - 1 {
            let r0 = (y - 1) * w;
            let r1 = y * w;
            let r2 = (y + 1) * w;
            for x in 1..w - 1 {
                let a = self.data[r0 + x - 1] as i32;
                let b = self.data[r0 + x] as i32;
                let c = self.data[r0 + x + 1] as i32;
                let d = self.data[r1 + x - 1] as i32;
                let f = self.data[r1 + x + 1] as i32;
                let g = self.data[r2 + x - 1] as i32;
                let h_px = self.data[r2 + x] as i32;
                let i = self.data[r2 + x + 1] as i32;

                let sx = (c + 2 * f + i) - (a + 2 * d + g);
                let sy = (g + 2 * h_px + i) - (a + 2 * b + c);
                gx[r1 + x] = sx.unsigned_abs() as u16;
                gy[r1 + x] = sy.unsigned_abs() as u16;
            }
        }
        (gx, gy)
    }

    #[inline]
    pub fn bilinear_sample(&self, x: f64, y: f64) -> f32 {
        if self.width == 0 || self.height == 0 {
            return 0.0;
        }
        let max_x = (self.width - 1) as f64;
        let max_y = (self.height - 1) as f64;
        let cx = x.clamp(0.0, max_x);
        let cy = y.clamp(0.0, max_y);
        let x0 = cx.floor() as u32;
        let y0 = cy.floor() as u32;
        let x1 = (x0 + 1).min(self.width - 1);
        let y1 = (y0 + 1).min(self.height - 1);
        let fx = (cx - x0 as f64) as f32;
        let fy = (cy - y0 as f64) as f32;
        let w = self.width as usize;
        let p00 = self.data[y0 as usize * w + x0 as usize] as f32;
        let p10 = self.data[y0 as usize * w + x1 as usize] as f32;
        let p01 = self.data[y1 as usize * w + x0 as usize] as f32;
        let p11 = self.data[y1 as usize * w + x1 as usize] as f32;
        p00 * (1.0 - fx) * (1.0 - fy)
            + p10 * fx * (1.0 - fy)
            + p01 * (1.0 - fx) * fy
            + p11 * fx * fy
    }
}

/// Convert normalized `r, g, b in [0, 1]` to `(hue_deg [0, 360), sat [0, 1], val [0, 1])`.
pub fn rgb_to_hsv(r: f32, g: f32, b: f32) -> (f32, f32, f32) {
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let delta = max - min;
    let sat = if max > 1e-6 { delta / max } else { 0.0 };
    let hue = if delta <= 1e-6 {
        0.0
    } else if (max - r).abs() <= 1e-6 {
        60.0 * (((g - b) / delta).rem_euclid(6.0))
    } else if (max - g).abs() <= 1e-6 {
        60.0 * (((b - r) / delta) + 2.0)
    } else {
        60.0 * (((r - g) / delta) + 4.0)
    };
    (hue, sat, max)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encode_jpeg_bytes_downsamples_large_frame_cleanly() {
        let w = 1600u32;
        let h = 1200u32;
        let mut data = vec![0u8; w as usize * h as usize * 4];
        for y in 0..h {
            for x in 0..w {
                let idx = (y as usize * w as usize + x as usize) * 4;
                data[idx] = (x % 256) as u8;
                data[idx + 1] = (y % 256) as u8;
                data[idx + 2] = 128;
                data[idx + 3] = 255;
            }
        }
        let frame = RgbaFrame::new(w, h, data).unwrap();
        let jpeg = frame.encode_jpeg_bytes(420).expect("encode jpeg");
        let decoded = image::load_from_memory(&jpeg).expect("decode jpeg");
        assert_eq!(decoded.width(), 420);
        assert_eq!(decoded.height(), 315);
    }

    #[test]
    fn crop_to_gray_and_strided_match_crop_then_downsample() {
        let w = 137u32;
        let h = 113u32;
        let mut data = vec![0u8; w as usize * h as usize * 4];
        for y in 0..h {
            for x in 0..w {
                let idx = (y as usize * w as usize + x as usize) * 4;
                data[idx] = ((x * 13 + y * 7) % 256) as u8;
                data[idx + 1] = ((x * 5 + y * 19) % 256) as u8;
                data[idx + 2] = ((x * 23 + y * 3) % 256) as u8;
                data[idx + 3] = 255;
            }
        }
        let frame = RgbaFrame::new(w, h, data).unwrap();
        let ref_gray = frame.crop(17, 11, 95, 83).to_gray();
        let direct_gray = frame.crop_to_gray(17, 11, 95, 83);
        assert_eq!(direct_gray, ref_gray);

        for stride in [1u32, 2, 3, 4] {
            let ref_strided = ref_gray.downsample_stride(stride);
            let direct_strided = frame.crop_to_gray_strided(17, 11, 95, 83, stride);
            assert_eq!(direct_strided, ref_strided, "stride={stride}");
        }
    }
}
