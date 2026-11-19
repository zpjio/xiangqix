use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};
use xq_rules::{Position, Square, FILES, RANKS};

use crate::geometry::{BoardGeometry, Orientation};
use crate::image::RgbaFrame;
use crate::template::CellClass;
use crate::{VisionError, ASSET_LICENSE, BRAND_ID};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AutoLabelMeta {
    pub source: String, // "screen" | "camera" | "synthetic"
    pub theme: String,
    pub backend: String,
    pub device: Option<String>,
    pub lighting: Option<String>,
    pub perspective_deg: f32,
}

impl Default for AutoLabelMeta {
    fn default() -> Self {
        Self {
            source: "screen".to_string(),
            theme: "unknown".to_string(),
            backend: "capture".to_string(),
            device: None,
            lighting: None,
            perspective_deg: 0.0,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AutoLabelSidecar {
    pub brand: String,
    pub asset_license: String,
    pub fen: String,
    pub corners: [[f64; 2]; 4],
    pub orientation: String,
    pub source: String,
    pub theme: String,
    pub backend: String,
    pub device: Option<String>,
    pub lighting: Option<String>,
    pub perspective_deg: f32,
}

/// Export `<stem>.png`, `<stem>.txt` (YOLO normalized bboxes), and `<stem>.json` sidecar.
pub fn export_sample(
    out_dir: &Path,
    stem: &str,
    frame: &RgbaFrame,
    pos: &Position,
    geom: &BoardGeometry,
    orientation: Orientation,
    meta: &AutoLabelMeta,
) -> Result<(), VisionError> {
    if frame.width == 0 || frame.height == 0 {
        return Err(VisionError::InvalidImage("empty frame".into()));
    }
    fs::create_dir_all(out_dir)?;

    let png_path = out_dir.join(format!("{stem}.png"));
    frame.save_png(&png_path)?;

    let w_f = frame.width as f64;
    let h_f = frame.height as f64;
    let mut lines = Vec::new();

    // Class 0 = board bounding box (grid padded by 0.5 cell)
    let bounds = geom.outer_bounds(frame.width, frame.height);
    let bcx = (bounds.x as f64 + bounds.width as f64 * 0.5) / w_f;
    let bcy = (bounds.y as f64 + bounds.height as f64 * 0.5) / h_f;
    let bw = bounds.width as f64 / w_f;
    let bh = bounds.height as f64 / h_f;
    lines.push(format!("0 {bcx:.6} {bcy:.6} {bw:.6} {bh:.6}"));

    let box_w = (geom.cell_pitch_x * 0.88) / w_f;
    let box_h = (geom.cell_pitch_y * 0.88) / h_f;

    for rank in 0..RANKS {
        for file in 0..FILES {
            let sq = Square::new(file, rank).expect("valid square");
            let Some(piece) = pos.get(sq) else {
                continue;
            };
            let cls = CellClass::from_piece(Some(piece));
            let Some((ix, iy)) = geom.square_to_image(sq, orientation) else {
                continue;
            };
            let cx = (ix / w_f).clamp(0.0, 1.0);
            let cy = (iy / h_f).clamp(0.0, 1.0);
            lines.push(format!(
                "{} {cx:.6} {cy:.6} {box_w:.6} {box_h:.6}",
                cls.index()
            ));
        }
    }

    fs::write(out_dir.join(format!("{stem}.txt")), lines.join("\n") + "\n")?;

    let corners = geom.grid_corners();
    let sidecar = AutoLabelSidecar {
        brand: BRAND_ID.to_string(),
        asset_license: ASSET_LICENSE.to_string(),
        fen: pos.to_fen(),
        corners: [
            [corners[0].0, corners[0].1],
            [corners[1].0, corners[1].1],
            [corners[2].0, corners[2].1],
            [corners[3].0, corners[3].1],
        ],
        orientation: match orientation {
            Orientation::RedBottom => "red_bottom".to_string(),
            Orientation::BlackBottom => "black_bottom".to_string(),
        },
        source: meta.source.clone(),
        theme: meta.theme.clone(),
        backend: meta.backend.clone(),
        device: meta.device.clone(),
        lighting: meta.lighting.clone(),
        perspective_deg: meta.perspective_deg,
    };
    fs::write(
        out_dir.join(format!("{stem}.json")),
        serde_json::to_string_pretty(&sidecar)?,
    )?;

    Ok(())
}
