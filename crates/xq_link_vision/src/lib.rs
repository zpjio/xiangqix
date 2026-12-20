//! XiangqiX clean-room vision pipeline for board localization, coordinate
//! geometry, ZNCC + chroma template matching, optional ONNX detection fusion,
//! and dataset auto-labeling.

pub mod autolabel;
pub mod board_grid_ai;
pub mod board_loc_ai;
pub mod cell_classifier;
pub mod constrained_decode;
pub mod detector;
pub mod fusion;
pub mod geometry;
pub mod glyph_prior;
pub mod image;
pub mod locate;
pub mod quality;
pub mod skin;
pub mod static_fastpath;
pub mod template;

pub use autolabel::{export_sample, AutoLabelMeta, AutoLabelSidecar};
#[cfg(feature = "ai")]
pub use board_grid_ai::TractBoardGridRecognizer;
pub use board_grid_ai::{
    decode_board_grid_outputs, BoardGridBackend, BoardGridPrediction, MockBoardGridRecognizer,
    DEFAULT_BOARD_GRID_CROP_SCALE, DEFAULT_BOARD_GRID_INPUT,
};
#[cfg(feature = "ai")]
pub use board_loc_ai::TractBoardCornerLocator;
pub use board_loc_ai::{
    decode_corner_outputs, letterbox_frame_nchw, BoardCornerBackend, BoardCornerPrediction,
    MockBoardCornerLocator, DEFAULT_BOARD_LOC_INPUT,
};
#[cfg(feature = "ai")]
pub use cell_classifier::TractCellClassifier;
pub use cell_classifier::{
    cells_from_position, extract_cell_rgb_nchw, logits_to_board_cells, CellClassifierBackend,
    MockCellClassifier, CELL_CLS_CROP_SCALE, DEFAULT_CELL_CLS_INPUT,
};
pub use constrained_decode::{decode_constrained_board, ConstrainedDecodeResult};
#[cfg(feature = "ai")]
pub use detector::TractYoloDetector;
pub use detector::{
    detections_to_cells, fit_grid_from_detections, nms, Detection, DetectorBackend, DetectorOutput,
    MockDetector,
};
pub use fusion::{
    recognize_static_image, recognize_static_image_v2, recognize_static_image_with_ai,
    BoardVisibility, CellDiagnosis, Observation, OccupiedConfidence, RecognitionReport,
    RecognitionStage, RecognitionStrategy, RecognizerUsed, StaticRecognitionResult,
};
pub use geometry::{
    sample_board_cells_rectified_nchw, BoardGeometry, Mat3, Orientation, ScreenMap,
};
pub use glyph_prior::solve_zero_shot_cells;
pub use image::{rgb_to_hsv, GrayImage, RgbaFrame};
pub use locate::{BoardLocator, LocateResult, Rect, RoiTracker};
pub use quality::{FrameQuality, QualityEvaluator};
pub use skin::{analyze_board_skin, rgb_to_lab, CampHint, SkinAnalysis, SkinProfile};
pub use static_fastpath::{compute_board_roi_hash, HybridRecognizer, STATIC_FAST_PATH_MAX_STREAK};
pub use template::{
    infer_orientation_from_chroma, CellClass, CellDist, TemplateBank, TemplateClassifier,
    TemplateOrigin, TemplateStats,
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
