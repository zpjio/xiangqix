use crate::{CameraSpec, CaptureError, CapturedFrame, FrameSource, SourceInfo};

/// Camera capture stub reserved for future hardware camera support (architecture & dataset ready).
pub struct CameraSource {
    _spec: CameraSpec,
}

impl CameraSource {
    pub fn open(spec: CameraSpec) -> Result<Self, CaptureError> {
        let _ = spec;
        Err(CaptureError::Unsupported(
            "摄像头采集将在后续版本实现；当前版本已完成几何单应性与数据集架构预留".into(),
        ))
    }
}

impl FrameSource for CameraSource {
    fn describe(&self) -> SourceInfo {
        unreachable!("CameraSource::open always returns Unsupported in this phase")
    }

    fn grab(&mut self) -> Result<CapturedFrame, CaptureError> {
        Err(CaptureError::Unsupported(
            "摄像头采集将在后续版本实现".into(),
        ))
    }
}
