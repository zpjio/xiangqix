use std::fs::{self, File};
use std::io::{Cursor, Read, Write};
use std::path::Path;

use serde::{Deserialize, Serialize};
use xq_rules::{Color, Piece, PieceKind, Position, Square, FILES, RANKS};
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

use crate::geometry::{BoardGeometry, Orientation};
use crate::image::{rgb_to_hsv, RgbaFrame};
use crate::{VisionError, ASSET_LICENSE, BRAND_ID};

pub const PATCH_DIM: usize = 24;
const PATCH_LEN: usize = PATCH_DIM * PATCH_DIM;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[repr(u8)]
pub enum CellClass {
    Empty = 0,
    RedRook = 1,
    RedKnight = 2,
    RedElephant = 3,
    RedAdvisor = 4,
    RedKing = 5,
    RedCannon = 6,
    RedPawn = 7,
    BlackRook = 8,
    BlackKnight = 9,
    BlackElephant = 10,
    BlackAdvisor = 11,
    BlackKing = 12,
    BlackCannon = 13,
    BlackPawn = 14,
}

impl CellClass {
    pub const ALL: [CellClass; 15] = [
        CellClass::Empty,
        CellClass::RedRook,
        CellClass::RedKnight,
        CellClass::RedElephant,
        CellClass::RedAdvisor,
        CellClass::RedKing,
        CellClass::RedCannon,
        CellClass::RedPawn,
        CellClass::BlackRook,
        CellClass::BlackKnight,
        CellClass::BlackElephant,
        CellClass::BlackAdvisor,
        CellClass::BlackKing,
        CellClass::BlackCannon,
        CellClass::BlackPawn,
    ];

    pub fn from_index(idx: usize) -> Option<Self> {
        Self::ALL.get(idx).copied()
    }

    pub fn index(self) -> usize {
        self as usize
    }

    pub fn key_name(self) -> &'static str {
        match self {
            CellClass::Empty => "empty",
            CellClass::RedRook => "r_rook",
            CellClass::RedKnight => "r_knight",
            CellClass::RedElephant => "r_elephant",
            CellClass::RedAdvisor => "r_advisor",
            CellClass::RedKing => "r_king",
            CellClass::RedCannon => "r_cannon",
            CellClass::RedPawn => "r_pawn",
            CellClass::BlackRook => "b_rook",
            CellClass::BlackKnight => "b_knight",
            CellClass::BlackElephant => "b_elephant",
            CellClass::BlackAdvisor => "b_advisor",
            CellClass::BlackKing => "b_king",
            CellClass::BlackCannon => "b_cannon",
            CellClass::BlackPawn => "b_pawn",
        }
    }

    pub fn from_piece(piece: Option<Piece>) -> Self {
        let Some(p) = piece else {
            return CellClass::Empty;
        };
        match (p.color, p.kind) {
            (Color::Red, PieceKind::Rook) => CellClass::RedRook,
            (Color::Red, PieceKind::Knight) => CellClass::RedKnight,
            (Color::Red, PieceKind::Elephant) => CellClass::RedElephant,
            (Color::Red, PieceKind::Advisor) => CellClass::RedAdvisor,
            (Color::Red, PieceKind::King) => CellClass::RedKing,
            (Color::Red, PieceKind::Cannon) => CellClass::RedCannon,
            (Color::Red, PieceKind::Pawn) => CellClass::RedPawn,
            (Color::Black, PieceKind::Rook) => CellClass::BlackRook,
            (Color::Black, PieceKind::Knight) => CellClass::BlackKnight,
            (Color::Black, PieceKind::Elephant) => CellClass::BlackElephant,
            (Color::Black, PieceKind::Advisor) => CellClass::BlackAdvisor,
            (Color::Black, PieceKind::King) => CellClass::BlackKing,
            (Color::Black, PieceKind::Cannon) => CellClass::BlackCannon,
            (Color::Black, PieceKind::Pawn) => CellClass::BlackPawn,
        }
    }

    pub fn to_piece(self) -> Option<Piece> {
        let (color, kind) = match self {
            CellClass::Empty => return None,
            CellClass::RedRook => (Color::Red, PieceKind::Rook),
            CellClass::RedKnight => (Color::Red, PieceKind::Knight),
            CellClass::RedElephant => (Color::Red, PieceKind::Elephant),
            CellClass::RedAdvisor => (Color::Red, PieceKind::Advisor),
            CellClass::RedKing => (Color::Red, PieceKind::King),
            CellClass::RedCannon => (Color::Red, PieceKind::Cannon),
            CellClass::RedPawn => (Color::Red, PieceKind::Pawn),
            CellClass::BlackRook => (Color::Black, PieceKind::Rook),
            CellClass::BlackKnight => (Color::Black, PieceKind::Knight),
            CellClass::BlackElephant => (Color::Black, PieceKind::Elephant),
            CellClass::BlackAdvisor => (Color::Black, PieceKind::Advisor),
            CellClass::BlackKing => (Color::Black, PieceKind::King),
            CellClass::BlackCannon => (Color::Black, PieceKind::Cannon),
            CellClass::BlackPawn => (Color::Black, PieceKind::Pawn),
        };
        Some(Piece { color, kind })
    }

    pub fn color(self) -> Option<Color> {
        self.to_piece().map(|p| p.color)
    }
}

/// 15-class probability distribution for a single board intersection.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct CellDist {
    pub probs: [f32; 15],
}

impl Default for CellDist {
    fn default() -> Self {
        Self::uniform()
    }
}

impl CellDist {
    pub fn uniform() -> Self {
        Self {
            probs: [1.0 / 15.0; 15],
        }
    }

    pub fn from_scores(scores: &[f32; 15], temperature: f32) -> Self {
        let mut max_s = f32::NEG_INFINITY;
        for &s in scores {
            if s > max_s {
                max_s = s;
            }
        }
        let mut probs = [0.0f32; 15];
        let mut sum = 0.0f32;
        for i in 0..15 {
            let e = ((scores[i] - max_s) * temperature).exp();
            probs[i] = e;
            sum += e;
        }
        let inv = if sum > 1e-12 { 1.0 / sum } else { 1.0 / 15.0 };
        for p in &mut probs {
            *p = (*p * inv).max(1e-5);
        }
        let renorm: f32 = probs.iter().sum();
        for p in &mut probs {
            *p /= renorm;
        }
        Self { probs }
    }

    pub fn argmax(&self) -> (CellClass, f32) {
        let mut best_i = 0usize;
        let mut best_p = self.probs[0];
        for (i, &p) in self.probs.iter().enumerate().skip(1) {
            if p > best_p {
                best_p = p;
                best_i = i;
            }
        }
        (
            CellClass::from_index(best_i).unwrap_or(CellClass::Empty),
            best_p,
        )
    }

    #[inline]
    pub fn prob(&self, piece: Option<Piece>) -> f32 {
        let cls = CellClass::from_piece(piece);
        self.probs[cls.index()].clamp(1e-5, 1.0)
    }

    #[inline]
    pub fn log_prob(&self, piece: Option<Piece>) -> f32 {
        self.prob(piece).ln()
    }

    /// Down-weight one class and renormalize — used when the cell patch drifted
    /// away from the last confirmed look of that intersection.
    pub fn suppress_class(&mut self, class: CellClass, factor: f32) {
        let idx = class.index();
        self.probs[idx] = (self.probs[idx] * factor).max(1e-5);
        let sum: f32 = self.probs.iter().sum();
        if sum > 1e-12 {
            for p in &mut self.probs {
                *p /= sum;
            }
        }
    }
}

pub const TEMPLATE_BANK_SCHEMA_VERSION: u32 = 2;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ChromaStats {
    pub red_ratio: f32,
    pub ink_ratio: f32,
    pub mean_sat: f32,
    pub mean_val: f32,
    pub contrast_std: f32,
    /// Annulus (`0.6..=1.0` of patch radius = `0.24..=0.40 * cell_pitch`) stats
    /// to separate full piece discs/selection glows from empty backgrounds & thin lines.
    #[serde(default)]
    pub outer_red_ratio: Option<f32>,
    #[serde(default)]
    pub outer_ink_ratio: Option<f32>,
    #[serde(default)]
    pub outer_mean_sat: Option<f32>,
    #[serde(default)]
    pub outer_mean_val: Option<f32>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TemplateEntry {
    pub class: CellClass,
    pub patch: Vec<f32>, // PATCH_DIM * PATCH_DIM normalized luma values
    pub patch_rot180: Vec<f32>,
    pub chroma: ChromaStats,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TemplateBank {
    pub schema_version: u32,
    pub brand: String,
    pub asset_license: String,
    pub orientation: Orientation,
    pub entries: Vec<TemplateEntry>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TemplateStats {
    pub mean_confidence: f32,
    pub min_confidence: f32,
}

impl Default for TemplateBank {
    fn default() -> Self {
        Self {
            schema_version: TEMPLATE_BANK_SCHEMA_VERSION,
            brand: BRAND_ID.to_string(),
            asset_license: ASSET_LICENSE.to_string(),
            orientation: Orientation::RedBottom,
            entries: Vec::new(),
        }
    }
}

impl TemplateBank {
    pub fn is_complete(&self) -> bool {
        let mut seen = [false; 15];
        for e in &self.entries {
            seen[e.class.index()] = true;
        }
        seen.iter().all(|&x| x)
    }

    pub fn has_any(&self) -> bool {
        !self.entries.is_empty()
    }

    /// Infer orientation on a standard starting position frame by comparing red ink presence
    /// in top vs bottom half, verify that the 32 starting squares vs 58 empty squares match
    /// standard initial occupancy, and sample all 14 piece classes plus diverse empty cells.
    pub fn sample_from_start_position(
        frame: &RgbaFrame,
        geom: &BoardGeometry,
    ) -> Result<Self, VisionError> {
        let mut top_red = 0.0f32;
        let mut bot_red = 0.0f32;
        for f in 0..FILES {
            for r_img in [0u8, 2, 3] {
                if let Some((x, y)) = geom.board_point_to_image(f as f64, r_img as f64) {
                    let (_, chroma) = extract_cell_patch(frame, geom, x, y);
                    top_red += chroma.red_ratio;
                }
            }
            for r_img in [6u8, 7, 9] {
                if let Some((x, y)) = geom.board_point_to_image(f as f64, r_img as f64) {
                    let (_, chroma) = extract_cell_patch(frame, geom, x, y);
                    bot_red += chroma.red_ratio;
                }
            }
        }
        let orientation = if bot_red >= top_red {
            Orientation::RedBottom
        } else {
            Orientation::BlackBottom
        };

        let start = Position::start();
        let sym_pairs: [(u8, u8, u8); 14] = [
            (0, 8, 0),
            (1, 7, 0),
            (2, 6, 0),
            (3, 5, 0),
            (1, 7, 2),
            (0, 8, 3),
            (2, 6, 3),
            (0, 8, 6),
            (2, 6, 6),
            (1, 7, 7),
            (0, 8, 9),
            (1, 7, 9),
            (2, 6, 9),
            (3, 5, 9),
        ];
        for (f1, f2, r) in sym_pairs {
            let sq1 = Square::new(f1, r).expect("valid");
            let sq2 = Square::new(f2, r).expect("valid");
            let (Some((x1, y1)), Some((x2, y2))) = (
                geom.square_to_image(sq1, orientation),
                geom.square_to_image(sq2, orientation),
            ) else {
                return Err(VisionError::MissingTemplates);
            };
            let (_, ch1) = extract_cell_patch(frame, geom, x1, y1);
            let (_, ch2) = extract_cell_patch(frame, geom, x2, y2);
            if (ch1.red_ratio - ch2.red_ratio).abs() > 0.09
                || (ch1.mean_val - ch2.mean_val).abs() > 0.11
            {
                return Err(VisionError::MissingTemplates);
            }
        }

        let bank = Self::sample_from_fen(frame, geom, orientation, &start)?;
        let (cells, _) = TemplateClassifier::classify(frame, geom, orientation, &bank);
        let mut matches = 0usize;
        for rank in 0..RANKS {
            for file in 0..FILES {
                let sq = Square::new(file, rank).expect("valid");
                let (got, _) = cells[rank as usize][file as usize].argmax();
                if got == CellClass::from_piece(start.get(sq)) {
                    matches += 1;
                }
            }
        }
        if matches < 88 {
            return Err(VisionError::MissingTemplates);
        }

        Ok(bank)
    }

    /// Sample templates for all pieces present in `pos` plus varied empty intersections across board regions.
    pub fn sample_from_fen(
        frame: &RgbaFrame,
        geom: &BoardGeometry,
        orientation: Orientation,
        pos: &Position,
    ) -> Result<Self, VisionError> {
        let mut bank = Self {
            orientation,
            ..Self::default()
        };
        let mut empty_count = 0usize;
        // Partition empty samples across border, edge, river, palace, and south/north interiors
        // so lighting gradients & border aesthetics are covered on both halves of the board.
        let mut empty_buckets = [0usize; 8];
        let mut count_per_class = [0usize; 15];

        for rank in 0..RANKS {
            for file in 0..FILES {
                let sq = Square::new(file, rank).expect("valid square");
                let cls = CellClass::from_piece(pos.get(sq));
                let Some((ix, iy)) = geom.square_to_image(sq, orientation) else {
                    continue;
                };
                let (patch, chroma) = extract_cell_patch(frame, geom, ix, iy);
                if cls == CellClass::Empty {
                    let bucket = if rank == 0 || rank == 9 {
                        if rank == 0 {
                            0
                        } else {
                            1
                        }
                    } else if rank == 4 {
                        2
                    } else if rank == 5 {
                        3
                    } else if (3..=5).contains(&file) && (rank <= 2 || rank >= 7) {
                        if rank <= 2 {
                            4
                        } else {
                            5
                        }
                    } else if file == 0 || file == 8 || rank < 5 {
                        6
                    } else {
                        7
                    };
                    if empty_count < 14 && empty_buckets[bucket] < 2 {
                        let rot = rotate_patch_180(&patch);
                        bank.entries.push(TemplateEntry {
                            class: cls,
                            patch,
                            patch_rot180: rot,
                            chroma,
                        });
                        empty_buckets[bucket] += 1;
                        empty_count += 1;
                    }
                } else if count_per_class[cls.index()] < 2 {
                    let rot = rotate_patch_180(&patch);
                    bank.entries.push(TemplateEntry {
                        class: cls,
                        patch,
                        patch_rot180: rot,
                        chroma,
                    });
                    count_per_class[cls.index()] += 1;
                }
            }
        }

        if !bank.is_complete() {
            return Err(VisionError::MissingTemplates);
        }
        Ok(bank)
    }

    pub fn save_dir(&self, dir: &Path) -> Result<(), VisionError> {
        fs::create_dir_all(dir)?;
        let path = dir.join("templates.json");
        let json = serde_json::to_string_pretty(self)?;
        fs::write(path, json)?;
        Ok(())
    }

    pub fn load_dir(dir: &Path) -> Result<Self, VisionError> {
        let path = dir.join("templates.json");
        let text = fs::read_to_string(path)?;
        let bank: Self = serde_json::from_str(&text)?;
        Ok(bank)
    }

    pub fn export_zip_bytes(&self) -> Result<Vec<u8>, VisionError> {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut writer = ZipWriter::new(&mut cursor);
            let opts = SimpleFileOptions::default();
            writer
                .start_file("templates.json", opts)
                .map_err(|e| VisionError::Zip(e.to_string()))?;
            let json = serde_json::to_vec_pretty(self)?;
            writer.write_all(&json)?;
            writer
                .finish()
                .map_err(|e| VisionError::Zip(e.to_string()))?;
        }
        Ok(cursor.into_inner())
    }

    pub fn import_zip_file(path: &Path) -> Result<Self, VisionError> {
        const MAX_TEMPLATES_ZIP_ENTRY_BYTES: u64 = 16 * 1024 * 1024;
        let file = File::open(path)?;
        let mut archive = ZipArchive::new(file).map_err(|e| VisionError::Zip(e.to_string()))?;
        let entry = archive
            .by_name("templates.json")
            .map_err(|e| VisionError::Zip(e.to_string()))?;
        let mut bytes = Vec::new();
        entry
            .take(MAX_TEMPLATES_ZIP_ENTRY_BYTES + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() as u64 > MAX_TEMPLATES_ZIP_ENTRY_BYTES {
            return Err(VisionError::Zip(
                "templates.json exceeds maximum allowed size (16 MiB)".to_string(),
            ));
        }
        let bank: Self = serde_json::from_slice(&bytes)?;
        Ok(bank)
    }
}

pub struct TemplateClassifier;

impl TemplateClassifier {
    pub fn classify(
        frame: &RgbaFrame,
        geom: &BoardGeometry,
        orientation: Orientation,
        bank: &TemplateBank,
    ) -> ([[CellDist; 9]; 10], TemplateStats) {
        let mut cells = [[CellDist::uniform(); 9]; 10];
        let mut conf_sum = 0.0f32;
        let mut conf_min = 1.0f32;

        for rank in 0..RANKS {
            for file in 0..FILES {
                let sq = Square::new(file, rank).expect("valid square");
                let Some((cx, cy)) = geom.square_to_image(sq, orientation) else {
                    continue;
                };
                let (dist, top_conf) = classify_cell(frame, geom, bank, cx, cy);
                cells[rank as usize][file as usize] = dist;
                conf_sum += top_conf;
                if top_conf < conf_min {
                    conf_min = top_conf;
                }
            }
        }
        (
            cells,
            TemplateStats {
                mean_confidence: conf_sum / 90.0,
                min_confidence: conf_min,
            },
        )
    }
}

fn classify_cell(
    frame: &RgbaFrame,
    geom: &BoardGeometry,
    bank: &TemplateBank,
    cx: f64,
    cy: f64,
) -> (CellDist, f32) {
    let mut best_scores = [-1.0f32; 15];
    let mut best_overall = -1.0f32;

    // Initial center sample
    let (patch0, chroma0) = extract_cell_patch(frame, geom, cx, cy);
    score_against_bank(&patch0, &chroma0, bank, &mut best_scores);
    for &s in &best_scores {
        if s > best_overall {
            best_overall = s;
        }
    }

    // Sub-pixel ±1px refinement when initial score is modest
    if best_overall < 0.86 {
        for (ox, oy) in [(-1.0, 0.0), (1.0, 0.0), (0.0, -1.0), (0.0, 1.0)] {
            let (p, ch) = extract_cell_patch(frame, geom, cx + ox, cy + oy);
            score_against_bank(&p, &ch, bank, &mut best_scores);
        }
    }

    let dist = CellDist::from_scores(&best_scores, 12.0);
    let (_, top_p) = dist.argmax();
    (dist, top_p)
}

fn score_against_bank(
    patch: &[f32],
    chroma: &ChromaStats,
    bank: &TemplateBank,
    best_scores: &mut [f32; 15],
) {
    // Legacy v1 banks computed `red_ratio` with a wider hue cutoff (35°..=325°) that
    // treated warm wooden boards as red; soften red_ratio checks for them.
    let use_strict_red = bank.schema_version >= TEMPLATE_BANK_SCHEMA_VERSION;
    for entry in &bank.entries {
        let z0 = zncc(patch, &entry.patch);
        let z180 = if entry.class == CellClass::Empty {
            z0
        } else {
            zncc(patch, &entry.patch_rot180)
        };
        let mut s = z0.max(z180);

        let red_diff = (chroma.red_ratio - entry.chroma.red_ratio).abs();
        let ink_diff = (chroma.ink_ratio - entry.chroma.ink_ratio).abs();
        let val_diff = (chroma.mean_val - entry.chroma.mean_val).abs();
        let sat_diff = (chroma.mean_sat - entry.chroma.mean_sat).abs();
        let std_diff = (chroma.contrast_std - entry.chroma.contrast_std).abs();

        let outer_pen = match (
            chroma.outer_mean_val,
            entry.chroma.outer_mean_val,
            chroma.outer_mean_sat,
            entry.chroma.outer_mean_sat,
            chroma.outer_ink_ratio,
            entry.chroma.outer_ink_ratio,
            chroma.outer_red_ratio,
            entry.chroma.outer_red_ratio,
        ) {
            (
                Some(ov),
                Some(e_ov),
                Some(os),
                Some(e_os),
                Some(oi),
                Some(e_oi),
                Some(or_),
                Some(e_or),
            ) => {
                let red_pen = if use_strict_red {
                    (or_ - e_or).abs() * 0.8
                } else {
                    0.0
                };
                (ov - e_ov).abs() * 0.9
                    + (os - e_os).abs() * 0.5
                    + (oi - e_oi).abs() * 0.9
                    + red_pen
            }
            _ => 0.0,
        };

        // Penalize chroma/camp/annulus mismatches and bright-empty vs full-disc pieces
        match entry.class.color() {
            Some(Color::Red) => {
                s -= ink_diff * 1.0 + val_diff * 0.6 + sat_diff * 0.6 + std_diff * 0.4 + outer_pen;
                if use_strict_red {
                    s -= red_diff * 1.1;
                    if chroma.red_ratio < 0.03 && entry.chroma.red_ratio > 0.08 {
                        s -= 0.45;
                    }
                } else {
                    s -= red_diff * 0.3;
                }
            }
            Some(Color::Black) => {
                s -= ink_diff * 1.0 + val_diff * 0.6 + sat_diff * 0.6 + std_diff * 0.4 + outer_pen;
                if use_strict_red {
                    s -= red_diff * 1.1;
                    if chroma.red_ratio > entry.chroma.red_ratio + 0.09 {
                        s -= 0.45;
                    }
                } else {
                    s -= red_diff * 0.3;
                }
            }
            None => {
                s -= std_diff * 0.5 + ink_diff * 0.9 + val_diff * 0.4 + sat_diff * 0.4 + outer_pen;
                if use_strict_red {
                    s -= red_diff * 0.8;
                }
            }
        }

        let idx = entry.class.index();
        if s > best_scores[idx] {
            best_scores[idx] = s;
        }
    }
}

/// Extract circular-masked normalized grayscale patch (`PATCH_DIM x PATCH_DIM`) and chroma summary.
pub fn extract_cell_patch(
    frame: &RgbaFrame,
    geom: &BoardGeometry,
    cx: f64,
    cy: f64,
) -> (Vec<f32>, ChromaStats) {
    let radius_x = (geom.cell_pitch_x * 0.40).max(4.0);
    let radius_y = (geom.cell_pitch_y * 0.40).max(4.0);
    let mut luma = vec![0.0f32; PATCH_LEN];
    let mut mask = [false; PATCH_LEN];
    let mut red_hits = 0u32;
    let mut ink_hits = 0u32;
    let mut sat_sum = 0.0f32;
    let mut val_sum = 0.0f32;
    let mut n_inside = 0u32;
    let mut outer_red_hits = 0u32;
    let mut outer_ink_hits = 0u32;
    let mut outer_sat_sum = 0.0f32;
    let mut outer_val_sum = 0.0f32;
    let mut outer_n = 0u32;

    for py in 0..PATCH_DIM {
        let ny = (py as f64 + 0.5) / PATCH_DIM as f64 * 2.0 - 1.0;
        let sy = cy + ny * radius_y;
        for px in 0..PATCH_DIM {
            let nx = (px as f64 + 0.5) / PATCH_DIM as f64 * 2.0 - 1.0;
            let idx = py * PATCH_DIM + px;
            let r2 = nx * nx + ny * ny;
            if r2 <= 1.0 {
                mask[idx] = true;
                let sx = cx + nx * radius_x;
                let rgba = frame.bilinear_sample_rgba(sx, sy);
                let r = rgba[0] / 255.0;
                let g = rgba[1] / 255.0;
                let b = rgba[2] / 255.0;
                let y_val = 0.299 * r + 0.587 * g + 0.114 * b;
                luma[idx] = y_val;

                let (h, s, v) = rgb_to_hsv(r, g, b);
                sat_sum += s;
                val_sum += v;
                // Exclude warm wood/tan board hues (~25°–42°) from red ink hits.
                let is_red = s > 0.30 && v > 0.18 && (!(22.0..=338.0).contains(&h));
                let is_ink = v < 0.28;
                if is_red {
                    red_hits += 1;
                }
                if is_ink {
                    ink_hits += 1;
                }
                n_inside += 1;

                if r2 >= 0.36 {
                    outer_sat_sum += s;
                    outer_val_sum += v;
                    if is_red {
                        outer_red_hits += 1;
                    }
                    if is_ink {
                        outer_ink_hits += 1;
                    }
                    outer_n += 1;
                }
            }
        }
    }

    let n_f = n_inside.max(1) as f32;
    let outer_n_f = outer_n.max(1) as f32;
    let mut mean = 0.0f32;
    for i in 0..PATCH_LEN {
        if mask[i] {
            mean += luma[i];
        }
    }
    mean /= n_f;

    let mut var = 0.0f32;
    for i in 0..PATCH_LEN {
        if mask[i] {
            let d = luma[i] - mean;
            var += d * d;
        }
    }
    let std = (var / n_f).sqrt();
    let inv_std = if std > 1e-4 { 1.0 / std } else { 0.0 };
    for i in 0..PATCH_LEN {
        if mask[i] {
            luma[i] = (luma[i] - mean) * inv_std;
        } else {
            luma[i] = 0.0;
        }
    }

    (
        luma,
        ChromaStats {
            red_ratio: red_hits as f32 / n_f,
            ink_ratio: ink_hits as f32 / n_f,
            mean_sat: sat_sum / n_f,
            mean_val: val_sum / n_f,
            contrast_std: std,
            outer_red_ratio: Some(outer_red_hits as f32 / outer_n_f),
            outer_ink_ratio: Some(outer_ink_hits as f32 / outer_n_f),
            outer_mean_sat: Some(outer_sat_sum / outer_n_f),
            outer_mean_val: Some(outer_val_sum / outer_n_f),
        },
    )
}

fn rotate_patch_180(patch: &[f32]) -> Vec<f32> {
    let mut out = patch.to_vec();
    out.reverse();
    out
}

fn zncc(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() || a.is_empty() {
        return 0.0;
    }
    let mut dot = 0.0f32;
    let mut na = 0.0f32;
    let mut nb = 0.0f32;
    for i in 0..a.len() {
        dot += a[i] * b[i];
        na += a[i] * a[i];
        nb += b[i] * b[i];
    }
    let denom = (na * nb).sqrt();
    if denom > 1e-6 {
        (dot / denom).clamp(-1.0, 1.0)
    } else if na <= 1e-4 && nb <= 1e-4 {
        0.9 // Both patches are near-uniform flat empty backgrounds
    } else {
        -0.5
    }
}
