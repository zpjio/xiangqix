use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use xq_link_vision::RgbaFrame;

use crate::{
    screen_map_for_rect, CaptureError, CaptureHealth, CapturedFrame, FrameSource, ScreenRect,
    SourceInfo, SourceKind,
};

pub struct ReplaySource {
    paths: Vec<PathBuf>,
    idx: usize,
    last_info: SourceInfo,
}

impl ReplaySource {
    pub fn open(path: &Path) -> Result<Self, CaptureError> {
        let mut paths = Vec::new();
        if path.is_file() {
            paths.push(path.to_path_buf());
        } else if path.is_dir() {
            for entry in fs::read_dir(path)? {
                let entry = entry?;
                let p = entry.path();
                if p.is_file() && is_image_ext(&p) {
                    paths.push(p);
                }
            }
            paths.sort();
        } else {
            return Err(CaptureError::SourceUnavailable(format!(
                "回放路径不存在: {}",
                path.display()
            )));
        }

        if paths.is_empty() {
            return Err(CaptureError::SourceUnavailable(format!(
                "目录内未找到图片序列: {}",
                path.display()
            )));
        }

        let first = RgbaFrame::from_file(&paths[0])
            .map_err(|e| CaptureError::Platform(format!("读取首帧失败: {e}")))?;

        Ok(Self {
            paths,
            idx: 0,
            last_info: SourceInfo {
                kind: SourceKind::Replay,
                id: 0,
                title: path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("replay")
                    .to_string(),
                width: first.width,
                height: first.height,
                dpi_scale: 1.0,
                backend: "replay".to_string(),
            },
        })
    }
}

impl FrameSource for ReplaySource {
    fn describe(&self) -> SourceInfo {
        self.last_info.clone()
    }

    fn grab(&mut self) -> Result<CapturedFrame, CaptureError> {
        let p = &self.paths[self.idx.min(self.paths.len() - 1)];
        let frame = RgbaFrame::from_file(p)
            .map_err(|e| CaptureError::Platform(format!("读取帧 {} 失败: {e}", p.display())))?;
        if self.idx + 1 < self.paths.len() {
            self.idx += 1;
        }
        self.last_info.width = frame.width;
        self.last_info.height = frame.height;
        let ts_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let screen_rect = ScreenRect {
            x: 0.0,
            y: 0.0,
            width: frame.width as f64,
            height: frame.height as f64,
        };
        let input_map = screen_map_for_rect(screen_rect, frame.width, frame.height);
        Ok(CapturedFrame {
            screen_rect,
            dpi_scale: 1.0,
            input_map,
            health: CaptureHealth::Healthy,
            ts_ms,
            frame: std::sync::Arc::new(frame),
        })
    }
}

fn is_image_ext(p: &Path) -> bool {
    let Some(ext) = p.extension().and_then(|s| s.to_str()) else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "png" | "jpg" | "jpeg" | "bmp" | "webp"
    )
}
