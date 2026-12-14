//! XiangqiX clean-room vision pipeline for board localization, coordinate
//! geometry, ZNCC + chroma template matching, optional ONNX detection fusion,
//! and dataset auto-labeling.

pub mod autolabel;
pub mod detector;
pub mod fusion;
pub mod geometry;
pub mod image;
pub mod locate;
pub mod quality;
pub mod template;

pub use autolabel::{export_sample, AutoLabelMeta, AutoLabelSidecar};
#[cfg(feature = "ai")]
pub use detector::TractYoloDetector;
pub use detector::{
    detections_to_cells, fit_grid_from_detections, nms, Detection, DetectorBackend, DetectorOutput,
    MockDetector,
};
pub use fusion::{
    recognize_static_image, HybridRecognizer, Observation, RecognitionStrategy, RecognizerUsed,
    StaticRecognitionResult,
};
pub use geometry::{BoardGeometry, Mat3, Orientation, ScreenMap};
pub use image::{rgb_to_hsv, GrayImage, RgbaFrame};
pub use locate::{BoardLocator, LocateResult, Rect, RoiTracker};
pub use quality::{FrameQuality, QualityEvaluator};
pub use template::{
    infer_orientation_from_chroma, CellClass, CellDist, TemplateBank, TemplateClassifier,
    TemplateStats,
};

pub const BRAND_ID: &str = "xiangqix.com";
pub const ASSET_LICENSE: &str = "XiangqiX-Asset-1.0";

#[derive(Debug, thiserror::Error)]
pub enum VisionError {
    #[error("invalid image buffer: {0}")]
    InvalidImage(String),
    #[error("image decode/encode failed: {0}")]
    ImageCodec(String),
    #[error("board not detected in frame")]
    BoardNotFound,
    #[error("template bank incomplete or missing")]
    MissingTemplates,
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("serialization error: {0}")]
    Serde(#[from] serde_json::Error),
    #[error("zip archive error: {0}")]
    Zip(String),
    #[error("detector error: {0}")]
    Detector(String),
    #[error("invalid fen or position: {0}")]
    InvalidPosition(String),
}
