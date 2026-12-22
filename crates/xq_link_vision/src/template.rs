use std::fs::{self, File};
use std::io::{Cursor, Read, Write};
use std::path::Path;
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use xq_rules::{Color, Piece, PieceKind, Position, Square, FILES, RANKS};
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

use crate::geometry::{BoardGeometry, Orientation};
use crate::image::{rgb_to_hsv, RgbaFrame};
use crate::skin::{
    analyze_board_skin, lab_dist, reorient_skin_cells, rgb_to_lab, CampHint, SkinAnalysis,
    SkinProfile,
};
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

pub const TEMPLATE_BANK_SCHEMA_VERSION: u32 = 4;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TemplateOrigin {
    StartposVerified,
    UserCorrected,
    PartialZeroShot,
    #[default]
    Legacy,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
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
    pub patch: Vec<f32>, // PATCH_DIM * PATCH_DIM normalized luma values (r = 0.40 * pitch)
    pub patch_rot180: Vec<f32>,
    pub chroma: ChromaStats,
    /// Inner-circle normalized luma patch (`r = 0.28 * pitch`, immune to selection/last-move halos).
    #[serde(default)]
    pub inner_patch: Vec<f32>,
    #[serde(default)]
    pub inner_patch_rot180: Vec<f32>,
    #[serde(default)]
    pub ink_lab: Option<[f32; 3]>,
    #[serde(default)]
    pub face_lab: Option<[f32; 3]>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TemplateBank {
    pub schema_version: u32,
    pub brand: String,
    pub asset_license: String,
    pub orientation: Orientation,
    pub entries: Vec<TemplateEntry>,
    #[serde(default)]
    pub skin_profile: Option<SkinProfile>,
    #[serde(default)]
    pub origin: TemplateOrigin,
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
            skin_profile: None,
            origin: TemplateOrigin::Legacy,
        }
    }
}

impl TemplateBank {
    pub fn is_fresh_cache(&self) -> bool {
        self.schema_version >= TEMPLATE_BANK_SCHEMA_VERSION && self.is_usable()
    }

    pub fn is_high_trust(&self) -> bool {
        matches!(
            self.origin,
            TemplateOrigin::StartposVerified | TemplateOrigin::UserCorrected
        ) && self.is_complete()
    }
    pub fn is_complete(&self) -> bool {
        let mut seen = [false; 15];
        for e in &self.entries {
            seen[e.class.index()] = true;
        }
        seen.iter().all(|&x| x)
    }

    pub fn is_usable(&self) -> bool {
        let mut seen = [false; 15];
        for e in &self.entries {
            seen[e.class.index()] = true;
        }
        seen[CellClass::Empty.index()]
            && seen[CellClass::RedKing.index()]
            && seen[CellClass::BlackKing.index()]
            && self.is_sane_partial()
    }

    pub fn covers_position(&self, pos: &Position) -> bool {
        let mut seen = [false; 15];
        for e in &self.entries {
            seen[e.class.index()] = true;
        }
        if !seen[CellClass::Empty.index()] {
            return false;
        }
        for rank in 0..RANKS {
            for file in 0..FILES {
                let sq = Square::new(file, rank).expect("valid");
                let cls = CellClass::from_piece(pos.get(sq));
                if !seen[cls.index()] {
                    return false;
                }
            }
        }
        true
    }

    pub fn has_any(&self) -> bool {
        !self.entries.is_empty()
    }

    /// Reject poisoned template banks (e.g. an empty intersection sampled as a piece)
    /// while supporting partial mid-game banks that omit already-captured piece classes.
    pub fn is_sane_partial(&self) -> bool {
        let has_empty = self.entries.iter().any(|e| e.class == CellClass::Empty);
        let has_r_king = self.entries.iter().any(|e| e.class == CellClass::RedKing);
        let has_b_king = self.entries.iter().any(|e| e.class == CellClass::BlackKing);
        if !has_empty || !has_r_king || !has_b_king {
            return false;
        }
        for cls in CellClass::ALL {
            if cls == CellClass::Empty {
                continue;
            }
            let group: Vec<&TemplateEntry> =
                self.entries.iter().filter(|e| e.class == cls).collect();
            if group.len() >= 2 {
                for i in 0..group.len() {
                    for j in (i + 1)..group.len() {
                        if chroma_dist(&group[i].chroma, &group[j].chroma) > 0.45 {
                            return false;
                        }
                    }
                }
            }
        }
        let red_chromas: Vec<&ChromaStats> = self
            .entries
            .iter()
            .filter(|e| e.class.color() == Some(Color::Red))
            .map(|e| &e.chroma)
            .collect();
        let black_chromas: Vec<&ChromaStats> = self
            .entries
            .iter()
            .filter(|e| e.class.color() == Some(Color::Black))
            .map(|e| &e.chroma)
            .collect();
        let empty_chromas: Vec<&ChromaStats> = self
            .entries
            .iter()
            .filter(|e| e.class == CellClass::Empty)
            .map(|e| &e.chroma)
            .collect();
        if red_chromas.is_empty() || black_chromas.is_empty() || empty_chromas.is_empty() {
            return false;
        }
        let red_med = median_chroma(&red_chromas);
        let black_med = median_chroma(&black_chromas);
        let empty_med = median_chroma(&empty_chromas);
        let mut empty_total = 0usize;
        let mut empty_bad = 0usize;
        for e in &self.entries {
            match e.class.color() {
                Some(Color::Red) => {
                    if chroma_dist(&e.chroma, &red_med) >= chroma_dist(&e.chroma, &empty_med) {
                        return false;
                    }
                }
                Some(Color::Black) => {
                    if chroma_dist(&e.chroma, &black_med) >= chroma_dist(&e.chroma, &empty_med) {
                        return false;
                    }
                }
                None => {
                    empty_total += 1;
                    let d_emp = chroma_dist(&e.chroma, &empty_med);
                    if d_emp >= chroma_dist(&e.chroma, &red_med)
                        || d_emp >= chroma_dist(&e.chroma, &black_med)
                    {
                        empty_bad += 1;
                    }
                }
            }
        }
        // Tolerate 1..2 heavy-stroke empty intersections (e.g. thick palace X-diagonals
        // next to a single dark piece), while rejecting wholesale empty/piece collapse.
        if !(empty_total > 0 && empty_bad * 4 <= empty_total) {
            return false;
        }

        if self.schema_version >= TEMPLATE_BANK_SCHEMA_VERSION {
            if let Some((red_ink, black_ink, _, _, camp_sep)) = bank_camp_prototypes(self) {
                if camp_sep >= 14.0 {
                    for e in &self.entries {
                        let Some(ink) = e.ink_lab else {
                            continue;
                        };
                        match e.class.color() {
                            Some(Color::Red)
                                if lab_dist(ink, red_ink) > lab_dist(ink, black_ink) + 6.0 =>
                            {
                                return false;
                            }
                            Some(Color::Black)
                                if lab_dist(ink, black_ink) > lab_dist(ink, red_ink) + 6.0 =>
                            {
                                return false;
                            }
                            _ => {}
                        }
                    }
                }
            }
            for cls in CellClass::ALL {
                if cls == CellClass::Empty {
                    continue;
                }
                let group: Vec<&TemplateEntry> =
                    self.entries.iter().filter(|e| e.class == cls).collect();
                if group.len() >= 2 {
                    for i in 0..group.len() {
                        for j in (i + 1)..group.len() {
                            if !group[i].inner_patch.is_empty() && !group[j].inner_patch.is_empty()
                            {
                                let z_dir = max_shifted_patch_zncc(
                                    &group[i].inner_patch,
                                    &group[j].inner_patch,
                                    3,
                                );
                                let z_rot = max_shifted_patch_zncc(
                                    &group[i].inner_patch,
                                    &group[j].inner_patch_rot180,
                                    3,
                                );
                                if z_dir.max(z_rot) < 0.50 {
                                    return false;
                                }
                            }
                        }
                    }
                }
            }
        }
        true
    }

    pub fn is_sane(&self) -> bool {
        self.is_complete() && self.is_sane_partial()
    }

    /// Infer orientation from the distribution of high-contrast red ink across top vs bottom halves.
    /// Returns `None` when red presence is ambiguous or too weak (e.g. blank frame).
    pub fn sample_from_start_position(
        frame: &RgbaFrame,
        geom: &BoardGeometry,
    ) -> Result<Self, VisionError> {
        Self::sample_from_start_position_inner(frame, geom, None, false)
    }

    /// Infer orientation (or honor `orientation_hint`) on a starting position frame —
    /// tolerating 1–2 hover/selection highlights and optionally falling back to a ply-1
    /// opening board (e.g. `BlackBottom` after Red's first move).
    pub fn sample_from_start_position_with_hint(
        frame: &RgbaFrame,
        geom: &BoardGeometry,
        orientation_hint: Option<Orientation>,
    ) -> Result<Self, VisionError> {
        Self::sample_from_start_position_inner(frame, geom, orientation_hint, true)
    }

    fn sample_from_start_position_inner(
        frame: &RgbaFrame,
        geom: &BoardGeometry,
        orientation_hint: Option<Orientation>,
        allow_ply1: bool,
    ) -> Result<Self, VisionError> {
        let skin = analyze_board_skin(frame, geom);
        let inferred_primary = orientation_hint
            .or(skin.inferred_orientation)
            .or_else(|| infer_orientation_from_chroma(frame, geom))
            .unwrap_or(Orientation::RedBottom);

        let start = Position::start();
        let try_orient_start = |orient: Orientation| -> Result<(Self, usize), VisionError> {
            let mut bank =
                Self::sample_from_fen_with_skin(frame, geom, orient, &start, Some(&skin))?;
            bank.origin = TemplateOrigin::StartposVerified;
            if !bank.is_sane() {
                return Err(VisionError::MissingTemplates);
            }
            let (cells, stats) = TemplateClassifier::classify(frame, geom, orient, &bank);
            let mut matches = 0usize;
            let mut empty_false_positives = 0usize;
            for rank in 0..RANKS {
                for file in 0..FILES {
                    let sq = Square::new(file, rank).expect("valid");
                    let (got, _) = cells[rank as usize][file as usize].argmax();
                    let exp = start.get(sq);
                    if got == CellClass::from_piece(exp) {
                        matches += 1;
                    } else if exp.is_none() {
                        empty_false_positives += 1;
                    }
                }
            }
            // Tolerate up to 1-2 highlighted/decorative empty cells (e.g. hover/river artifact)
            if empty_false_positives > 2 || stats.mean_confidence < 0.55 {
                return Err(VisionError::MissingTemplates);
            }
            Ok((bank, matches))
        };

        // Check if Stage B sees ~32 pieces (or 14-pair symmetry holds for synthetic test boards)
        let sym_ok = count_start_symmetry_pairs(frame, geom, inferred_primary, allow_ply1);
        let stage_b_looks_start =
            skin.occupied_count >= 30 && skin.red_count >= 14 && skin.black_count >= 14;
        if stage_b_looks_start || sym_ok >= if allow_ply1 { 12 } else { 14 } {
            let first = try_orient_start(inferred_primary);
            if orientation_hint.is_none() && first.as_ref().map_or(true, |(_, m)| *m < 89) {
                if let Ok((fb_bank, fb_matches)) = try_orient_start(inferred_primary.flipped()) {
                    let first_matches = first.as_ref().map_or(0, |(_, m)| *m);
                    if fb_matches >= 88 && fb_matches > first_matches {
                        return Ok(fb_bank);
                    }
                }
            }
            if let Ok((bank, matches)) = first {
                if matches >= 88 {
                    return Ok(bank);
                }
            }
        }

        if allow_ply1 {
            if let Ok(bank) = Self::sample_from_ply1_start_position(
                frame,
                geom,
                orientation_hint,
                inferred_primary,
                &skin,
            ) {
                return Ok(bank);
            }
        }

        Err(VisionError::MissingTemplates)
    }

    fn sample_from_ply1_start_position(
        frame: &RgbaFrame,
        geom: &BoardGeometry,
        orientation_hint: Option<Orientation>,
        primary: Orientation,
        skin: &SkinAnalysis,
    ) -> Result<Self, VisionError> {
        let start = Position::start();
        let legal_ply1 = start.legal_moves();
        let candidates: Vec<Orientation> = if let Some(forced) = orientation_hint {
            vec![forced]
        } else {
            vec![primary, primary.flipped()]
        };

        let mut best_overall: Option<(usize, f32, Self)> = None;
        for orient in candidates {
            let skin_cells = reorient_skin_cells(skin, orient);
            let mut patches: Vec<Vec<f32>> = Vec::with_capacity(90);
            let mut chromas: Vec<ChromaStats> = Vec::with_capacity(90);
            let mut ok = true;
            for rank in 0..RANKS {
                for file in 0..FILES {
                    let sq = Square::new(file, rank).expect("valid");
                    let Some((ix, iy)) = geom.square_to_image(sq, orient) else {
                        ok = false;
                        break;
                    };
                    let (patch, chroma) = extract_cell_patch(frame, geom, ix, iy);
                    patches.push(patch);
                    chromas.push(chroma);
                }
                if !ok {
                    break;
                }
            }
            if !ok {
                continue;
            }
            let idx_of = |sq: Square| -> usize {
                (sq.rank as usize) * (FILES as usize) + (sq.file as usize)
            };

            let mut red_sqs = Vec::with_capacity(16);
            let mut black_sqs = Vec::with_capacity(16);
            let mut empty_sqs = Vec::with_capacity(58);
            for rank in 0..RANKS {
                for file in 0..FILES {
                    let sq = Square::new(file, rank).expect("valid");
                    match start.get(sq) {
                        Some(p) if p.color == Color::Red => red_sqs.push(sq),
                        Some(_) => black_sqs.push(sq),
                        None => empty_sqs.push(sq),
                    }
                }
            }

            let red_refs: Vec<&ChromaStats> =
                red_sqs.iter().map(|&sq| &chromas[idx_of(sq)]).collect();
            let black_refs: Vec<&ChromaStats> =
                black_sqs.iter().map(|&sq| &chromas[idx_of(sq)]).collect();
            let empty_refs: Vec<&ChromaStats> =
                empty_sqs.iter().map(|&sq| &chromas[idx_of(sq)]).collect();
            let red_med = median_chroma(&red_refs);
            let black_med = median_chroma(&black_refs);
            let empty_med = median_chroma(&empty_refs);

            let red_occ = red_sqs
                .iter()
                .filter(|&&sq| {
                    let sf = &skin_cells[sq.rank as usize][sq.file as usize];
                    let c = &chromas[idx_of(sq)];
                    sf.camp == CampHint::Red
                        || chroma_dist(c, &red_med) < chroma_dist(c, &empty_med)
                })
                .count();
            let blk_occ = black_sqs
                .iter()
                .filter(|&&sq| {
                    let sf = &skin_cells[sq.rank as usize][sq.file as usize];
                    let c = &chromas[idx_of(sq)];
                    sf.camp == CampHint::Black
                        || chroma_dist(c, &black_med) < chroma_dist(c, &empty_med)
                })
                .count();
            if red_occ < 14 || blk_occ < 14 {
                continue;
            }

            let mut red_vacated: Vec<(Square, f32)> = red_sqs
                .iter()
                .filter_map(|&sq| {
                    let sf = &skin_cells[sq.rank as usize][sq.file as usize];
                    let c = &chromas[idx_of(sq)];
                    let d_red = chroma_dist(c, &red_med);
                    if sf.camp == CampHint::Empty || d_red >= 0.12 {
                        Some((
                            sq,
                            (1.0 - sf.occupied_prob) + d_red - chroma_dist(c, &empty_med),
                        ))
                    } else {
                        None
                    }
                })
                .collect();
            red_vacated.sort_by(|a, b| b.1.total_cmp(&a.1));
            let vacated_cands: Vec<Square> =
                red_vacated.into_iter().take(3).map(|(sq, _)| sq).collect();
            if vacated_cands.is_empty() {
                continue;
            }

            let mut empty_occupied: Vec<(Square, f32)> = empty_sqs
                .iter()
                .filter_map(|&sq| {
                    let sf = &skin_cells[sq.rank as usize][sq.file as usize];
                    let c = &chromas[idx_of(sq)];
                    let d_emp = chroma_dist(c, &empty_med);
                    let d_red = chroma_dist(c, &red_med);
                    if sf.camp == CampHint::Red || (d_emp >= 0.12 && d_red < d_emp + 0.15) {
                        Some((sq, sf.occupied_prob + d_emp - d_red))
                    } else {
                        None
                    }
                })
                .collect();
            empty_occupied.sort_by(|a, b| b.1.total_cmp(&a.1));
            let occupied_cands: Vec<Square> = empty_occupied
                .into_iter()
                .take(4)
                .map(|(sq, _)| sq)
                .collect();
            if occupied_cands.is_empty() {
                continue;
            }

            for &mv in &legal_ply1 {
                if !vacated_cands.contains(&mv.from) || !occupied_cands.contains(&mv.to) {
                    continue;
                }
                if let Some(mp) = start.get(mv.from) {
                    if let Some(twin) = red_sqs
                        .iter()
                        .copied()
                        .find(|&sq| sq != mv.from && start.get(sq) == Some(mp))
                    {
                        let p_to = &patches[idx_of(mv.to)];
                        let p_twin = &patches[idx_of(twin)];
                        let z = zncc(p_to, p_twin).max(zncc(p_to, &rotate_patch_180(p_twin)));
                        if z < 0.40 {
                            continue;
                        }
                    }
                }

                let mut pos = start.clone();
                if pos.apply(mv).is_err() {
                    continue;
                }
                let Ok(mut bank) =
                    Self::sample_from_fen_with_skin(frame, geom, orient, &pos, Some(skin))
                else {
                    continue;
                };
                bank.origin = TemplateOrigin::StartposVerified;
                if !bank.is_sane() {
                    continue;
                }
                let (cells, stats) = TemplateClassifier::classify(frame, geom, orient, &bank);
                let mut matches = 0usize;
                for rank in 0..RANKS {
                    for file in 0..FILES {
                        let sq = Square::new(file, rank).expect("valid");
                        let (got, _) = cells[rank as usize][file as usize].argmax();
                        if got == CellClass::from_piece(pos.get(sq)) {
                            matches += 1;
                        }
                    }
                }
                if matches >= 88 && stats.mean_confidence >= 0.62 {
                    let better = match &best_overall {
                        None => true,
                        Some((bm, bc, _)) => {
                            matches > *bm || (matches == *bm && stats.mean_confidence > *bc)
                        }
                    };
                    if better {
                        best_overall = Some((matches, stats.mean_confidence, bank));
                    }
                }
            }
            if best_overall.is_some() {
                break;
            }
        }

        best_overall
            .map(|(_, _, bank)| bank)
            .ok_or(VisionError::MissingTemplates)
    }

    /// Sample templates for all pieces present in `pos` (requiring all 15 classes).
    pub fn sample_from_fen(
        frame: &RgbaFrame,
        geom: &BoardGeometry,
        orientation: Orientation,
        pos: &Position,
    ) -> Result<Self, VisionError> {
        let skin = analyze_board_skin(frame, geom);
        let bank = Self::sample_from_fen_with_skin(frame, geom, orientation, pos, Some(&skin))?;
        if !bank.is_complete() {
            return Err(VisionError::MissingTemplates);
        }
        Ok(bank)
    }

    /// Sample templates for all piece classes actually present on `pos` (supports mid-game boards
    /// where captured piece types are absent, since Xiangqi pieces never promote).
    pub fn sample_from_fen_partial(
        frame: &RgbaFrame,
        geom: &BoardGeometry,
        orientation: Orientation,
        pos: &Position,
    ) -> Result<Self, VisionError> {
        let skin = analyze_board_skin(frame, geom);
        let bank = Self::sample_from_fen_with_skin(frame, geom, orientation, pos, Some(&skin))?;
        if !bank.is_usable() {
            return Err(VisionError::MissingTemplates);
        }
        Ok(bank)
    }

    /// Incrementally learn/replace one class sample from a user-corrected square.
    pub fn merge_entry_from_square(
        &mut self,
        frame: &RgbaFrame,
        geom: &BoardGeometry,
        orientation: Orientation,
        sq: Square,
        cls: CellClass,
    ) {
        let Some((ix, iy)) = geom.square_to_image(sq, orientation) else {
            return;
        };
        let (patch, chroma) = extract_cell_patch(frame, geom, ix, iy);
        let inner_patch = extract_inner_glyph_patch(frame, geom, ix, iy);
        let (face_lab, ink_lab) = extract_cell_labs(frame, geom, ix, iy);
        let entry = TemplateEntry {
            class: cls,
            patch_rot180: rotate_patch_180(&patch),
            patch,
            chroma,
            inner_patch_rot180: rotate_patch_180(&inner_patch),
            inner_patch,
            ink_lab: Some(ink_lab),
            face_lab: Some(face_lab),
        };
        // Keep up to 2 samples for piece classes (or 14 for empty)
        let cap = if cls == CellClass::Empty { 14 } else { 2 };
        let existing: Vec<usize> = self
            .entries
            .iter()
            .enumerate()
            .filter_map(|(i, e)| (e.class == cls).then_some(i))
            .collect();
        if existing.len() >= cap {
            if let Some(&drop_idx) = existing.first() {
                self.entries.remove(drop_idx);
            }
        }
        self.entries.push(entry);
        self.schema_version = TEMPLATE_BANK_SCHEMA_VERSION;
        if matches!(
            self.origin,
            TemplateOrigin::Legacy | TemplateOrigin::PartialZeroShot
        ) {
            self.origin = TemplateOrigin::UserCorrected;
        }
    }

    fn sample_from_fen_with_skin(
        frame: &RgbaFrame,
        geom: &BoardGeometry,
        orientation: Orientation,
        pos: &Position,
        skin: Option<&SkinAnalysis>,
    ) -> Result<Self, VisionError> {
        let owned_skin;
        let skin = match skin {
            Some(s) => s,
            None => {
                owned_skin = analyze_board_skin(frame, geom);
                &owned_skin
            }
        };
        let mut bank = Self {
            orientation,
            skin_profile: Some(skin.profile.clone()),
            ..Self::default()
        };
        let mut empty_count = 0usize;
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
                let inner_patch = extract_inner_glyph_patch(frame, geom, ix, iy);
                let (face_lab, ink_lab) = extract_cell_labs(frame, geom, ix, iy);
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
                        let irot = rotate_patch_180(&inner_patch);
                        bank.entries.push(TemplateEntry {
                            class: cls,
                            patch,
                            patch_rot180: rot,
                            chroma,
                            inner_patch,
                            inner_patch_rot180: irot,
                            ink_lab: Some(ink_lab),
                            face_lab: Some(face_lab),
                        });
                        empty_buckets[bucket] += 1;
                        empty_count += 1;
                    }
                } else if count_per_class[cls.index()] < 2 {
                    let rot = rotate_patch_180(&patch);
                    let irot = rotate_patch_180(&inner_patch);
                    bank.entries.push(TemplateEntry {
                        class: cls,
                        patch,
                        patch_rot180: rot,
                        chroma,
                        inner_patch,
                        inner_patch_rot180: irot,
                        ink_lab: Some(ink_lab),
                        face_lab: Some(face_lab),
                    });
                    count_per_class[cls.index()] += 1;
                }
            }
        }

        if !bank.covers_position(pos) {
            return Err(VisionError::MissingTemplates);
        }
        Ok(bank)
    }

    /// Online learn a vacated L-corner Empty intersection (`a0/i0/a9/i9`) once a corner
    /// Rook moves away, since Startpos has pieces on all 4 corners and initial empty
    /// buckets contain zero L-border intersections.
    pub fn learn_vacated_corner_empty(
        &mut self,
        frame: &RgbaFrame,
        geom: &BoardGeometry,
        orientation: Orientation,
        sq: Square,
    ) -> bool {
        let is_corner = (sq.file == 0 || sq.file == 8) && (sq.rank == 0 || sq.rank == 9);
        if !is_corner {
            return false;
        }
        const MAX_EMPTY_ENTRIES: usize = 18;
        let empty_count = self
            .entries
            .iter()
            .filter(|e| e.class == CellClass::Empty)
            .count();
        if empty_count >= MAX_EMPTY_ENTRIES {
            return false;
        }
        let Some((ix, iy)) = geom.square_to_image(sq, orientation) else {
            return false;
        };
        let (patch, chroma) = extract_cell_patch(frame, geom, ix, iy);
        let inner_patch = extract_inner_glyph_patch(frame, geom, ix, iy);
        let (face_lab, ink_lab) = extract_cell_labs(frame, geom, ix, iy);

        // Guard against poisoning: compute inner-zone chroma (immune to outer board bezel)
        // and check that the corner does not score strongly as any existing piece template
        // under the same penalized scoring used by the classifier.
        let (_, inner_chroma) = extract_patch_with_radius_ratio(frame, geom, ix, iy, 0.25);
        let use_lab = self.schema_version >= 3;
        let cell_labs = (face_lab, ink_lab);
        let mut max_empty_red = 0.0f32;
        let mut best_twin_match = -1.0f32;
        let mut best_piece_match = -1.0f32;
        for e in &self.entries {
            if e.class == CellClass::Empty {
                max_empty_red = max_empty_red.max(e.chroma.red_ratio);
            } else {
                let raw_s = max_piece_raw_zncc(&patch, &inner_patch, e);
                let twin_s = raw_s
                    - ((chroma.contrast_std - e.chroma.contrast_std).abs() * 0.35
                        + (chroma.mean_val - e.chroma.mean_val).abs() * 0.45);
                if twin_s > best_twin_match {
                    best_twin_match = twin_s;
                }
                let pen = (chroma.ink_ratio - e.chroma.ink_ratio).abs() * 0.7
                    + (chroma.mean_val - e.chroma.mean_val).abs() * 0.45
                    + (chroma.mean_sat - e.chroma.mean_sat).abs() * 0.45
                    + (chroma.contrast_std - e.chroma.contrast_std).abs() * 0.35
                    + (chroma.red_ratio - e.chroma.red_ratio).abs() * 0.45
                    + entry_lab_pen(use_lab, cell_labs, e);
                let s = raw_s - pen;
                if s > best_piece_match {
                    best_piece_match = s;
                }
            }
        }
        if inner_chroma.red_ratio > max_empty_red + 0.06
            || best_piece_match >= 0.65
            || best_twin_match >= 0.75
        {
            return false;
        }

        // Skip if an existing Empty template already achieves a strong *penalized* Pass-1
        // score on this corner (matching `score_against_bank_sliding_prepared` so chroma/Lab
        // differences from an outer bezel trigger learning whenever Empty confidence drops).
        let best_empty_match = self
            .entries
            .iter()
            .filter(|e| e.class == CellClass::Empty)
            .map(|e| {
                let oz = zncc(&patch, &e.patch);
                let mut s = if !e.inner_patch.is_empty() {
                    let iz = zncc(&inner_patch, &e.inner_patch);
                    iz * 0.72 + oz * 0.28
                } else {
                    oz
                };
                let ink_diff = (chroma.ink_ratio - e.chroma.ink_ratio).abs();
                let val_diff = (chroma.mean_val - e.chroma.mean_val).abs();
                let sat_diff = (chroma.mean_sat - e.chroma.mean_sat).abs();
                let std_diff = (chroma.contrast_std - e.chroma.contrast_std).abs();
                let lab_pen = entry_lab_pen(use_lab, cell_labs, e);
                s -= std_diff * 0.5 + ink_diff * 0.8 + val_diff * 0.4 + sat_diff * 0.4 + lab_pen;
                s
            })
            .fold(-1.0f32, f32::max);
        if best_empty_match >= 0.78 {
            return false;
        }

        let rot = rotate_patch_180(&patch);
        let irot = rotate_patch_180(&inner_patch);
        self.entries.push(TemplateEntry {
            class: CellClass::Empty,
            patch,
            patch_rot180: rot,
            chroma,
            inner_patch,
            inner_patch_rot180: irot,
            ink_lab: Some(ink_lab),
            face_lab: Some(face_lab),
        });
        true
    }

    /// Remove any `Empty` entry whose inner/outer patch strongly correlates (color-agnostic
    /// ZNCC >= 0.75) with an existing piece template, healing banks where a corner piece was
    /// mistakenly learned into `Empty`. Always retains at least one `Empty` entry.
    pub fn sanitize_empty_entries(&mut self) -> usize {
        let empty_count = self
            .entries
            .iter()
            .filter(|e| e.class == CellClass::Empty)
            .count();
        if empty_count <= 1 || !self.entries.iter().any(|e| e.class != CellClass::Empty) {
            return 0;
        }
        let mut poisoned_indices = Vec::new();
        for (idx, e) in self.entries.iter().enumerate() {
            if e.class != CellClass::Empty {
                continue;
            }
            let max_piece_zncc = self
                .entries
                .iter()
                .filter(|p| p.class != CellClass::Empty)
                .map(|p| max_piece_raw_zncc(&e.patch, &e.inner_patch, p))
                .fold(-1.0f32, f32::max);
            let has_piece_stroke_signature =
                (e.chroma.ink_ratio + e.chroma.red_ratio) >= 0.05 && e.chroma.contrast_std >= 0.14;
            if max_piece_zncc >= 0.82 && has_piece_stroke_signature {
                poisoned_indices.push(idx);
            }
        }
        if poisoned_indices.is_empty() {
            return 0;
        }
        if poisoned_indices.len() >= empty_count {
            poisoned_indices.truncate(empty_count.saturating_sub(1));
        }
        let mut removed = 0usize;
        for idx in poisoned_indices.into_iter().rev() {
            self.entries.remove(idx);
            removed += 1;
        }
        removed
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
        let mut bank: Self = serde_json::from_str(&text)?;
        if bank.sanitize_empty_entries() > 0 {
            let _ = bank.save_dir(dir);
        }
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

#[derive(Clone, Debug, Default)]
pub struct CellPatchSnapshot {
    pub luma: Vec<f32>,
    pub chroma: ChromaStats,
}

pub type CellGrid = [[CellDist; 9]; 10];
pub type PatchGrid = [[CellPatchSnapshot; 9]; 10];

pub struct TemplateClassifier;

impl TemplateClassifier {
    pub fn classify(
        frame: &RgbaFrame,
        geom: &BoardGeometry,
        orientation: Orientation,
        bank: &TemplateBank,
    ) -> (CellGrid, TemplateStats) {
        let (cells, _, stats) = Self::classify_with_patches(frame, geom, orientation, bank);
        (cells, stats)
    }

    pub fn classify_with_patches(
        frame: &RgbaFrame,
        geom: &BoardGeometry,
        orientation: Orientation,
        bank: &TemplateBank,
    ) -> (CellGrid, PatchGrid, TemplateStats) {
        let empty_cells = [[CellDist::uniform(); 9]; 10];
        let empty_patches: PatchGrid =
            std::array::from_fn(|_| std::array::from_fn(|_| CellPatchSnapshot::default()));
        let (cells, patches, stats, _) = Self::classify_incremental(
            frame,
            geom,
            orientation,
            bank,
            &empty_cells,
            &empty_patches,
            -1.0,
        );
        (cells, patches, stats)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn classify_incremental(
        frame: &RgbaFrame,
        geom: &BoardGeometry,
        orientation: Orientation,
        bank: &TemplateBank,
        prev_cells: &CellGrid,
        prev_patches: &PatchGrid,
        patch_mae_threshold: f32,
    ) -> (CellGrid, PatchGrid, TemplateStats, usize) {
        let mut cells = [[CellDist::uniform(); 9]; 10];
        let mut patches: PatchGrid =
            std::array::from_fn(|_| std::array::from_fn(|_| CellPatchSnapshot::default()));
        let mut conf_sum = 0.0f32;
        let mut conf_min = 1.0f32;
        let mut reclassified = 0usize;
        let same_orientation = orientation == bank.orientation;
        let mut prepared_state: Option<std::sync::Arc<(PreparedBank, Option<CampPrototypes>)>> =
            None;

        for rank in 0..RANKS {
            for file in 0..FILES {
                let r = rank as usize;
                let f = file as usize;
                let sq = Square::new(file, rank).expect("valid square");
                let Some((cx, cy)) = geom.square_to_image(sq, orientation) else {
                    continue;
                };
                let (live_patch, chroma) = extract_cell_patch(frame, geom, cx, cy);
                let prev_snap = &prev_patches[r][f];
                let can_reuse = patch_mae_threshold >= 0.0
                    && !prev_snap.luma.is_empty()
                    && patch_mae(&live_patch, &prev_snap.luma) <= patch_mae_threshold
                    && (chroma.red_ratio - prev_snap.chroma.red_ratio).abs() <= 0.02
                    && (chroma.ink_ratio - prev_snap.chroma.ink_ratio).abs() <= 0.02
                    && (chroma.mean_sat - prev_snap.chroma.mean_sat).abs() <= 0.025
                    && (chroma.contrast_std - prev_snap.chroma.contrast_std).abs() <= 0.015;
                if can_reuse {
                    let dist = prev_cells[r][f];
                    let (_, top_conf) = dist.argmax();
                    cells[r][f] = dist;
                    patches[r][f] = prev_snap.clone();
                    conf_sum += top_conf;
                    if top_conf < conf_min {
                        conf_min = top_conf;
                    }
                    continue;
                }

                let cached = prepared_state
                    .get_or_insert_with(|| cached_prepared_bank(bank, same_orientation));
                let (prepared, camp_proto) = (&cached.0, &cached.1);
                let (dist, top_conf) = classify_cell_with_patch(
                    frame,
                    geom,
                    bank,
                    prepared,
                    cx,
                    cy,
                    &live_patch,
                    &chroma,
                    same_orientation,
                    camp_proto.as_ref(),
                );
                cells[r][f] = dist;
                patches[r][f] = CellPatchSnapshot {
                    luma: live_patch,
                    chroma,
                };
                conf_sum += top_conf;
                if top_conf < conf_min {
                    conf_min = top_conf;
                }
                reclassified += 1;
            }
        }
        (
            cells,
            patches,
            TemplateStats {
                mean_confidence: conf_sum / 90.0,
                min_confidence: conf_min,
            },
            reclassified,
        )
    }

    pub fn classify_cell_at(
        frame: &RgbaFrame,
        geom: &BoardGeometry,
        orientation: Orientation,
        bank: &TemplateBank,
        sq: Square,
    ) -> Option<(CellDist, f32)> {
        let (cx, cy) = geom.square_to_image(sq, orientation)?;
        let same_orientation = orientation == bank.orientation;
        let cached = cached_prepared_bank(bank, same_orientation);
        Some(classify_cell_prepared(
            frame,
            geom,
            bank,
            &cached.0,
            cx,
            cy,
            same_orientation,
            cached.1.as_ref(),
        ))
    }
}

fn template_bank_fingerprint(bank: &TemplateBank, same_orientation: bool) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    let mix = |h: &mut u64, v: u64| {
        *h ^= v;
        *h = h.wrapping_mul(0x0000_0100_0000_01b3);
    };
    mix(&mut h, bank.entries.len() as u64);
    mix(&mut h, bank.orientation as u64);
    mix(&mut h, u64::from(same_orientation));
    for e in &bank.entries {
        mix(&mut h, e.class as u64);
        mix(&mut h, e.patch.len() as u64);
        if let Some(first) = e.patch.first() {
            mix(&mut h, u64::from(first.to_bits()));
        }
        if let Some(mid) = e.patch.get(e.patch.len() / 2) {
            mix(&mut h, u64::from(mid.to_bits()));
        }
        if let Some(last) = e.patch.last() {
            mix(&mut h, u64::from(last.to_bits()));
        }
        mix(&mut h, u64::from(e.chroma.red_ratio.to_bits()));
        mix(&mut h, u64::from(e.chroma.ink_ratio.to_bits()));
        mix(&mut h, u64::from(e.chroma.mean_sat.to_bits()));
        mix(&mut h, u64::from(e.chroma.mean_val.to_bits()));
        mix(&mut h, u64::from(e.chroma.contrast_std.to_bits()));
    }
    h
}

fn cached_prepared_bank(
    bank: &TemplateBank,
    same_orientation: bool,
) -> std::sync::Arc<(PreparedBank, Option<CampPrototypes>)> {
    thread_local! {
        static CACHE: std::cell::RefCell<Option<(u64, std::sync::Arc<(PreparedBank, Option<CampPrototypes>)>)>> =
            const { std::cell::RefCell::new(None) };
    }
    let key = template_bank_fingerprint(bank, same_orientation);
    CACHE.with(|cell| {
        if let Some((cached_key, arc)) = cell.borrow().as_ref() {
            if *cached_key == key {
                return std::sync::Arc::clone(arc);
            }
        }
        let built = std::sync::Arc::new((
            PreparedBank::new(bank, same_orientation),
            bank_camp_prototypes(bank),
        ));
        *cell.borrow_mut() = Some((key, std::sync::Arc::clone(&built)));
        built
    })
}

struct PreparedInner {
    /// Zero-mean, unit-L2-norm values gathered in `inner_mask_coords()` order.
    unit_masked: Vec<f32>,
    is_flat: bool,
}

impl PreparedInner {
    fn from_patch(patch: &[f32]) -> Option<Self> {
        if patch.len() != PATCH_LEN {
            return None;
        }
        let mask = inner_mask_coords();
        let n = mask.len() as f32;
        let mut vals = Vec::with_capacity(mask.len());
        let mut sum = 0.0f32;
        for &(py, px) in mask {
            let v = patch[py * PATCH_DIM + px];
            sum += v;
            vals.push(v);
        }
        let mean = sum / n;
        let mut norm_sq = 0.0f32;
        for v in &mut vals {
            *v -= mean;
            norm_sq += *v * *v;
        }
        if norm_sq <= 1e-4 {
            vals.fill(0.0);
            return Some(Self {
                unit_masked: vals,
                is_flat: true,
            });
        }
        let inv = 1.0 / norm_sq.sqrt();
        for v in &mut vals {
            *v *= inv;
        }
        Some(Self {
            unit_masked: vals,
            is_flat: false,
        })
    }
}

struct PreparedEntry {
    inner: Option<PreparedInner>,
    inner_rot180: Option<PreparedInner>,
}

struct PreparedBank {
    has_v3_inner: bool,
    entries: Vec<PreparedEntry>,
}

impl PreparedBank {
    fn new(bank: &TemplateBank, same_orientation: bool) -> Self {
        let mut has_v3_inner = false;
        let mut entries = Vec::with_capacity(bank.entries.len());
        for entry in &bank.entries {
            let inner = if entry.inner_patch.is_empty() {
                None
            } else {
                has_v3_inner = true;
                PreparedInner::from_patch(&entry.inner_patch)
            };
            let inner_rot180 = if !same_orientation && !entry.inner_patch_rot180.is_empty() {
                PreparedInner::from_patch(&entry.inner_patch_rot180)
            } else {
                None
            };
            entries.push(PreparedEntry {
                inner,
                inner_rot180,
            });
        }
        Self {
            has_v3_inner,
            entries,
        }
    }
}

const SLIDE_PAD: usize = 4;
const PADDED_DIM: usize = PATCH_DIM + 2 * SLIDE_PAD;
const PADDED_LEN: usize = PADDED_DIM * PADDED_DIM;

type CampPrototypes = ([f32; 3], [f32; 3], [f32; 3], [f32; 3], f32);

fn inner_mask_coords() -> &'static [(usize, usize)] {
    static MASK: OnceLock<Vec<(usize, usize)>> = OnceLock::new();
    MASK.get_or_init(|| {
        let mut pts = Vec::with_capacity(PATCH_LEN);
        for py in 0..PATCH_DIM {
            let ny = (py as f64 + 0.5) / PATCH_DIM as f64 * 2.0 - 1.0;
            for px in 0..PATCH_DIM {
                let nx = (px as f64 + 0.5) / PATCH_DIM as f64 * 2.0 - 1.0;
                if nx * nx + ny * ny <= 1.0 {
                    pts.push((py, px));
                }
            }
        }
        pts
    })
}

fn bank_camp_prototypes(bank: &TemplateBank) -> Option<CampPrototypes> {
    if let Some(ref sp) = bank.skin_profile {
        let sep = lab_dist(sp.red_ink_lab, sp.black_ink_lab)
            + 0.5 * lab_dist(sp.red_face_lab, sp.black_face_lab);
        return Some((
            sp.red_ink_lab,
            sp.black_ink_lab,
            sp.red_face_lab,
            sp.black_face_lab,
            sep,
        ));
    }
    let mut r_inks = Vec::new();
    let mut b_inks = Vec::new();
    let mut r_faces = Vec::new();
    let mut b_faces = Vec::new();
    for e in &bank.entries {
        match e.class.color() {
            Some(Color::Red) => {
                if let Some(v) = e.ink_lab {
                    r_inks.push(v);
                }
                if let Some(v) = e.face_lab {
                    r_faces.push(v);
                }
            }
            Some(Color::Black) => {
                if let Some(v) = e.ink_lab {
                    b_inks.push(v);
                }
                if let Some(v) = e.face_lab {
                    b_faces.push(v);
                }
            }
            None => {}
        }
    }
    if r_inks.is_empty() || b_inks.is_empty() {
        return None;
    }
    let median3 = |items: &[[f32; 3]]| -> [f32; 3] {
        let mut ls: Vec<f32> = items.iter().map(|c| c[0]).collect();
        let mut as_: Vec<f32> = items.iter().map(|c| c[1]).collect();
        let mut bs: Vec<f32> = items.iter().map(|c| c[2]).collect();
        let m = items.len() / 2;
        let (_, lm, _) = ls.select_nth_unstable_by(m, f32::total_cmp);
        let (_, am, _) = as_.select_nth_unstable_by(m, f32::total_cmp);
        let (_, bm, _) = bs.select_nth_unstable_by(m, f32::total_cmp);
        [*lm, *am, *bm]
    };
    let ri = median3(&r_inks);
    let bi = median3(&b_inks);
    let rf = if r_faces.is_empty() {
        ri
    } else {
        median3(&r_faces)
    };
    let bf = if b_faces.is_empty() {
        bi
    } else {
        median3(&b_faces)
    };
    let sep = lab_dist(ri, bi) + 0.5 * lab_dist(rf, bf);
    Some((ri, bi, rf, bf, sep))
}

fn inner_mask_offsets() -> &'static [usize] {
    static OFFSETS: OnceLock<Vec<usize>> = OnceLock::new();
    OFFSETS.get_or_init(|| {
        let mask = inner_mask_coords();
        let pad = SLIDE_PAD;
        mask.iter()
            .map(|&(py, px)| (py + pad) * PADDED_DIM + (px + pad))
            .collect()
    })
}

pub fn patch_mae(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() || a.is_empty() {
        return 1.0;
    }
    let mut sum = 0.0f32;
    for (x, y) in a.iter().zip(b.iter()) {
        sum += (x - y).abs();
    }
    sum / a.len() as f32
}

#[allow(clippy::too_many_arguments)]
fn classify_cell_prepared(
    frame: &RgbaFrame,
    geom: &BoardGeometry,
    bank: &TemplateBank,
    prepared: &PreparedBank,
    cx: f64,
    cy: f64,
    same_orientation: bool,
    camp_proto: Option<&CampPrototypes>,
) -> (CellDist, f32) {
    let (patch0, chroma0) = extract_cell_patch(frame, geom, cx, cy);
    classify_cell_with_patch(
        frame,
        geom,
        bank,
        prepared,
        cx,
        cy,
        &patch0,
        &chroma0,
        same_orientation,
        camp_proto,
    )
}

#[allow(clippy::too_many_arguments)]
fn classify_cell_with_patch(
    frame: &RgbaFrame,
    geom: &BoardGeometry,
    bank: &TemplateBank,
    prepared: &PreparedBank,
    cx: f64,
    cy: f64,
    patch0: &[f32],
    chroma0: &ChromaStats,
    same_orientation: bool,
    camp_proto: Option<&CampPrototypes>,
) -> (CellDist, f32) {
    let mut best_scores = [-1.0f32; 15];

    if prepared.has_v3_inner {
        let padded = extract_padded_inner_luma(frame, geom, cx, cy);
        let labs0 = extract_cell_labs(frame, geom, cx, cy);
        score_against_bank_sliding_prepared(
            patch0,
            &padded,
            chroma0,
            labs0,
            bank,
            prepared,
            same_orientation,
            camp_proto,
            &mut best_scores,
        );
    } else {
        let mut best_overall = -1.0f32;
        let inner0 = extract_inner_glyph_patch(frame, geom, cx, cy);
        let labs0 = extract_cell_labs(frame, geom, cx, cy);
        score_against_bank(
            patch0,
            Some(&inner0),
            chroma0,
            Some(labs0),
            bank,
            &mut best_scores,
        );
        for &s in &best_scores {
            if s > best_overall {
                best_overall = s;
            }
        }
        if best_overall < 0.86 {
            for (ox, oy) in [(-1.0, 0.0), (1.0, 0.0), (0.0, -1.0), (0.0, 1.0)] {
                let (p, ch) = extract_cell_patch(frame, geom, cx + ox, cy + oy);
                let ip = extract_inner_glyph_patch(frame, geom, cx + ox, cy + oy);
                let labs = extract_cell_labs(frame, geom, cx + ox, cy + oy);
                score_against_bank(&p, Some(&ip), &ch, Some(labs), bank, &mut best_scores);
            }
        }
    }

    let dist = CellDist::from_scores(&best_scores, 12.0);
    let (_, top_p) = dist.argmax();
    (dist, top_p)
}

#[allow(clippy::too_many_arguments)]
fn score_against_bank_sliding_prepared(
    patch0: &[f32],
    padded_inner: &[f32; PADDED_LEN],
    chroma: &ChromaStats,
    cell_labs: ([f32; 3], [f32; 3]),
    bank: &TemplateBank,
    prepared: &PreparedBank,
    same_orientation: bool,
    camp_proto: Option<&CampPrototypes>,
    best_scores: &mut [f32; 15],
) {
    let use_lab = bank.schema_version >= 3;
    let camp_bias: Option<Color> = camp_proto.and_then(|&(ri, bi, rf, bf, sep)| {
        if sep < 14.0 {
            return None;
        }
        let d_red = lab_dist(cell_labs.1, ri) + 0.4 * lab_dist(cell_labs.0, rf);
        let d_blk = lab_dist(cell_labs.1, bi) + 0.4 * lab_dist(cell_labs.0, bf);
        if d_red - d_blk >= 12.0 {
            Some(Color::Black)
        } else if d_blk - d_red >= 12.0 {
            Some(Color::Red)
        } else {
            None
        }
    });

    // Pass 1: score Empty entries at center (0, 0) so pieces never match empty borders by sliding.
    for (entry, prep) in bank.entries.iter().zip(prepared.entries.iter()) {
        if entry.class != CellClass::Empty {
            continue;
        }
        let outer_z = zncc(patch0, &entry.patch);
        let mut s = if let Some(ref p_in) = prep.inner {
            let iz0 = subpatch_zncc_prepared(padded_inner, 0, 0, p_in);
            iz0 * 0.72 + outer_z * 0.28
        } else {
            outer_z
        };
        let ink_diff = (chroma.ink_ratio - entry.chroma.ink_ratio).abs();
        let val_diff = (chroma.mean_val - entry.chroma.mean_val).abs();
        let sat_diff = (chroma.mean_sat - entry.chroma.mean_sat).abs();
        let std_diff = (chroma.contrast_std - entry.chroma.contrast_std).abs();
        let lab_pen = entry_lab_pen(use_lab, cell_labs, entry);
        s -= std_diff * 0.5 + ink_diff * 0.8 + val_diff * 0.4 + sat_diff * 0.4 + lab_pen;
        let idx = entry.class.index();
        if s > best_scores[idx] {
            best_scores[idx] = s;
        }
    }

    let clearly_empty = best_scores[CellClass::Empty.index()] >= 0.80
        && chroma.contrast_std < 0.12
        && chroma.ink_ratio < 0.08;
    let mut global_best = best_scores[CellClass::Empty.index()];

    // Pass 2: score non-Empty piece entries with pre-normalized sliding ZNCC, camp gate, and
    // scalar-penalty upper-bound pruning so mismatched/same-class duplicates skip 2D search.
    for (entry, prep) in bank.entries.iter().zip(prepared.entries.iter()) {
        if entry.class == CellClass::Empty {
            continue;
        }
        let idx = entry.class.index();
        let camp_mismatch = camp_bias.is_some_and(|c| Some(c) != entry.class.color());
        let red_diff = (chroma.red_ratio - entry.chroma.red_ratio).abs();
        let ink_diff = (chroma.ink_ratio - entry.chroma.ink_ratio).abs();
        let val_diff = (chroma.mean_val - entry.chroma.mean_val).abs();
        let sat_diff = (chroma.mean_sat - entry.chroma.mean_sat).abs();
        let std_diff = (chroma.contrast_std - entry.chroma.contrast_std).abs();
        let lab_pen = entry_lab_pen(use_lab, cell_labs, entry);
        let pen = ink_diff * 0.7
            + val_diff * 0.45
            + sat_diff * 0.45
            + std_diff * 0.35
            + red_diff * 0.45
            + lab_pen
            + if camp_mismatch { 0.65 } else { 0.0 };

        // Upper-bound prune: even with ZNCC = 1.0, this entry cannot improve its class score.
        if 1.0 - pen <= best_scores[idx] - 0.01 {
            continue;
        }

        let outer_z = if same_orientation {
            zncc(patch0, &entry.patch)
        } else {
            zncc(patch0, &entry.patch).max(zncc(patch0, &entry.patch_rot180))
        };

        let raw_s = if let Some(ref p_in) = prep.inner {
            let skip_slide = clearly_empty || camp_mismatch || (1.0 - pen < global_best - 0.45);
            if skip_slide {
                let iz0 = subpatch_zncc_prepared(padded_inner, 0, 0, p_in);
                let iz_best = if let Some(ref p_rot) = prep.inner_rot180 {
                    iz0.max(subpatch_zncc_prepared(padded_inner, 0, 0, p_rot))
                } else {
                    iz0
                };
                iz_best * 0.72 + outer_z * 0.28
            } else {
                let (mut best_iz, best_ox, best_oy) =
                    sliding_inner_zncc_prepared(padded_inner, p_in);
                let mut shift_mag = best_ox.abs().max(best_oy.abs());
                if let Some(ref p_rot) = prep.inner_rot180 {
                    let (rz, rox, roy) = sliding_inner_zncc_prepared(padded_inner, p_rot);
                    if rz > best_iz {
                        best_iz = rz;
                        shift_mag = rox.abs().max(roy.abs());
                    }
                }
                let outer_w = if shift_mag <= 1 { 0.20 } else { 0.0 };
                best_iz * (1.0 - outer_w) + outer_z * outer_w
            }
        } else {
            outer_z
        };

        let s = raw_s - pen;
        if s > best_scores[idx] {
            best_scores[idx] = s;
        }
        if s > global_best {
            global_best = s;
        }
    }
}

#[inline]
fn entry_lab_pen(use_lab: bool, cell_labs: ([f32; 3], [f32; 3]), entry: &TemplateEntry) -> f32 {
    if !use_lab {
        return 0.0;
    }
    if let (Some(e_face), Some(e_ink)) = (entry.face_lab, entry.ink_lab) {
        let d_ink = lab_dist(cell_labs.1, e_ink) * 0.008;
        let d_face = lab_dist(cell_labs.0, e_face) * 0.005;
        (d_ink + d_face).min(0.85)
    } else {
        0.0
    }
}

fn score_against_bank(
    patch: &[f32],
    inner_patch: Option<&[f32]>,
    chroma: &ChromaStats,
    cell_labs: Option<([f32; 3], [f32; 3])>,
    bank: &TemplateBank,
    best_scores: &mut [f32; 15],
) {
    // Legacy v1 banks computed `red_ratio` with a wider hue cutoff (35°..=325°) that
    // treated warm wooden boards as red; soften red_ratio checks for them.
    let use_strict_red = bank.schema_version == 2;
    let use_lab = bank.schema_version >= 3;
    for entry in &bank.entries {
        let z0 = zncc(patch, &entry.patch);
        let z180 = if entry.class == CellClass::Empty {
            z0
        } else {
            zncc(patch, &entry.patch_rot180)
        };
        let outer_z = z0.max(z180);

        // When inner-glyph templates exist (v3), prioritize the inner r <= 0.28*pitch
        // glyph ZNCC (0.72 weight) so outer selection/move-halo rings never flip piece identity.
        let mut s = if let (Some(ip), false) = (inner_patch, entry.inner_patch.is_empty()) {
            let iz0 = zncc(ip, &entry.inner_patch);
            let iz180 = if entry.class == CellClass::Empty {
                iz0
            } else {
                zncc(ip, &entry.inner_patch_rot180)
            };
            iz0.max(iz180) * 0.72 + outer_z * 0.28
        } else {
            outer_z
        };

        let red_diff = (chroma.red_ratio - entry.chroma.red_ratio).abs();
        let ink_diff = (chroma.ink_ratio - entry.chroma.ink_ratio).abs();
        let val_diff = (chroma.mean_val - entry.chroma.mean_val).abs();
        let sat_diff = (chroma.mean_sat - entry.chroma.mean_sat).abs();
        let std_diff = (chroma.contrast_std - entry.chroma.contrast_std).abs();

        let outer_pen = if !entry.inner_patch.is_empty() {
            0.0 // v3 inner-glyph scoring ignores outer ring glow artifacts
        } else {
            match (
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
            }
        };

        // Adaptive Lab ink/face penalty for v3 banks (handles vermilion/low-sat crimson/3D discs)
        let lab_pen = if use_lab {
            if let (Some((face, ink)), Some(e_face), Some(e_ink)) =
                (cell_labs, entry.face_lab, entry.ink_lab)
            {
                let d_ink = lab_dist(ink, e_ink) * 0.008;
                let d_face = lab_dist(face, e_face) * 0.005;
                (d_ink + d_face).min(0.85)
            } else {
                0.0
            }
        } else {
            0.0
        };

        // Penalize chroma/camp mismatches
        match entry.class.color() {
            Some(Color::Red) => {
                s -= ink_diff * 0.8
                    + val_diff * 0.5
                    + sat_diff * 0.5
                    + std_diff * 0.4
                    + outer_pen
                    + lab_pen;
                if use_strict_red {
                    s -= red_diff * 1.1;
                    if chroma.red_ratio < 0.03 && entry.chroma.red_ratio > 0.08 {
                        s -= 0.45;
                    }
                } else if use_lab {
                    s -= red_diff * 0.5;
                } else {
                    s -= red_diff * 0.3;
                }
            }
            Some(Color::Black) => {
                s -= ink_diff * 0.8
                    + val_diff * 0.5
                    + sat_diff * 0.5
                    + std_diff * 0.4
                    + outer_pen
                    + lab_pen;
                if use_strict_red {
                    s -= red_diff * 1.1;
                    if chroma.red_ratio > entry.chroma.red_ratio + 0.09 {
                        s -= 0.45;
                    }
                } else if use_lab {
                    s -= red_diff * 0.5;
                } else {
                    s -= red_diff * 0.3;
                }
            }
            None => {
                s -= std_diff * 0.5
                    + ink_diff * 0.8
                    + val_diff * 0.4
                    + sat_diff * 0.4
                    + outer_pen
                    + lab_pen;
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

fn count_start_symmetry_pairs(
    frame: &RgbaFrame,
    geom: &BoardGeometry,
    primary: Orientation,
    allow_ply1: bool,
) -> usize {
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
    let (max_red_diff, max_val_diff) = if allow_ply1 {
        (0.11f32, 0.14f32)
    } else {
        (0.09f32, 0.11f32)
    };
    let mut sym_ok = 0usize;
    for (f1, f2, r) in sym_pairs {
        let sq1 = Square::new(f1, r).expect("valid");
        let sq2 = Square::new(f2, r).expect("valid");
        let (Some((x1, y1)), Some((x2, y2))) = (
            geom.square_to_image(sq1, primary),
            geom.square_to_image(sq2, primary),
        ) else {
            return 0;
        };
        let (_, ch1) = extract_cell_patch(frame, geom, x1, y1);
        let (_, ch2) = extract_cell_patch(frame, geom, x2, y2);
        if (ch1.red_ratio - ch2.red_ratio).abs() <= max_red_diff
            && (ch1.mean_val - ch2.mean_val).abs() <= max_val_diff
        {
            sym_ok += 1;
        }
    }
    sym_ok
}

fn extract_padded_inner_luma(
    frame: &RgbaFrame,
    geom: &BoardGeometry,
    cx: f64,
    cy: f64,
) -> [f32; PADDED_LEN] {
    let step_x = (geom.cell_pitch_x * 0.56).max(7.0) / PATCH_DIM as f64;
    let step_y = (geom.cell_pitch_y * 0.56).max(7.0) / PATCH_DIM as f64;
    let half = (PADDED_DIM as f64 - 1.0) * 0.5;
    let mut grid = [0.0f32; PADDED_LEN];
    for y in 0..PADDED_DIM {
        let sy = cy + (y as f64 - half) * step_y;
        let row = y * PADDED_DIM;
        for x in 0..PADDED_DIM {
            let sx = cx + (x as f64 - half) * step_x;
            let rgba = frame.bilinear_sample_rgba(sx, sy);
            grid[row + x] = (0.299 * rgba[0] + 0.587 * rgba[1] + 0.114 * rgba[2]) / 255.0;
        }
    }
    grid
}

fn subpatch_zncc_prepared(grid: &[f32; PADDED_LEN], ox: i32, oy: i32, prep: &PreparedInner) -> f32 {
    let offsets = inner_mask_offsets();
    let shift = oy * (PADDED_DIM as i32) + ox;
    let first_idx = (offsets[0] as i32 + shift) as usize;
    let a0 = grid[first_idx];
    let n = offsets.len() as f32;

    let mut sum_d = 0.0f32;
    let mut sum_d2 = 0.0f32;
    let mut dot = 0.0f32;
    for (&base, &tv) in offsets.iter().zip(prep.unit_masked.iter()) {
        let d = grid[(base as i32 + shift) as usize] - a0;
        sum_d += d;
        sum_d2 += d * d;
        dot += d * tv;
    }
    let na = (sum_d2 - sum_d * sum_d / n).max(0.0);
    if prep.is_flat {
        return if na <= 1e-4 { 0.9 } else { -0.5 };
    }
    if na > 1e-8 {
        (dot / na.sqrt()).clamp(-1.0, 1.0)
    } else {
        -0.5
    }
}

fn sliding_inner_zncc_prepared(grid: &[f32; PADDED_LEN], prep: &PreparedInner) -> (f32, i32, i32) {
    let mut best_z = f32::NEG_INFINITY;
    let mut best_ox = 0i32;
    let mut best_oy = 0i32;
    for oy in [-4, -2, 0, 2, 4] {
        for ox in [-3, -1, 0, 1, 3] {
            let z = subpatch_zncc_prepared(grid, ox, oy, prep);
            if z > best_z {
                best_z = z;
                best_ox = ox;
                best_oy = oy;
            }
        }
    }
    let (bx, by) = (best_ox, best_oy);
    for oy in (by - 1).max(-(SLIDE_PAD as i32))..=(by + 1).min(SLIDE_PAD as i32) {
        for ox in (bx - 1).max(-(SLIDE_PAD as i32))..=(bx + 1).min(SLIDE_PAD as i32) {
            if ox == bx && oy == by {
                continue;
            }
            let z = subpatch_zncc_prepared(grid, ox, oy, prep);
            if z > best_z {
                best_z = z;
                best_ox = ox;
                best_oy = oy;
            }
        }
    }
    (best_z, best_ox, best_oy)
}

#[cfg(test)]
fn subpatch_zncc(grid: &[f32; PADDED_LEN], ox: i32, oy: i32, tmpl: &[f32]) -> f32 {
    if tmpl.len() != PATCH_LEN {
        return 0.0;
    }
    let mask = inner_mask_coords();
    let n = mask.len() as f32;
    let pad = SLIDE_PAD as i32;
    let mut sum = 0.0f32;
    for &(py, px) in mask {
        let gy = (py as i32 + pad + oy) as usize;
        let gx = (px as i32 + pad + ox) as usize;
        sum += grid[gy * PADDED_DIM + gx];
    }
    let mean = sum / n;
    let mut dot = 0.0f32;
    let mut na = 0.0f32;
    let mut nb = 0.0f32;
    for &(py, px) in mask {
        let gy = (py as i32 + pad + oy) as usize;
        let gx = (px as i32 + pad + ox) as usize;
        let da = grid[gy * PADDED_DIM + gx] - mean;
        let tv = tmpl[py * PATCH_DIM + px];
        dot += da * tv;
        na += da * da;
        nb += tv * tv;
    }
    let denom = (na * nb).sqrt();
    if denom > 1e-6 {
        (dot / denom).clamp(-1.0, 1.0)
    } else if na <= 1e-4 && nb <= 1e-4 {
        0.9
    } else {
        -0.5
    }
}

#[cfg(test)]
fn sliding_inner_zncc(grid: &[f32; PADDED_LEN], tmpl: &[f32]) -> (f32, i32, i32) {
    let mut best_z = f32::NEG_INFINITY;
    let mut best_ox = 0i32;
    let mut best_oy = 0i32;
    for oy in [-4, -2, 0, 2, 4] {
        for ox in [-3, -1, 0, 1, 3] {
            let z = subpatch_zncc(grid, ox, oy, tmpl);
            if z > best_z {
                best_z = z;
                best_ox = ox;
                best_oy = oy;
            }
        }
    }
    let (bx, by) = (best_ox, best_oy);
    for oy in (by - 1).max(-(SLIDE_PAD as i32))..=(by + 1).min(SLIDE_PAD as i32) {
        for ox in (bx - 1).max(-(SLIDE_PAD as i32))..=(bx + 1).min(SLIDE_PAD as i32) {
            let z = subpatch_zncc(grid, ox, oy, tmpl);
            if z > best_z {
                best_z = z;
                best_ox = ox;
                best_oy = oy;
            }
        }
    }
    (best_z, best_ox, best_oy)
}

fn max_shifted_patch_zncc(a: &[f32], b: &[f32], max_shift: i32) -> f32 {
    if a.len() != PATCH_LEN || b.len() != PATCH_LEN {
        return 0.0;
    }
    let mask = inner_mask_coords();
    let mut best = zncc(a, b);
    for oy in -max_shift..=max_shift {
        for ox in -max_shift..=max_shift {
            if ox == 0 && oy == 0 {
                continue;
            }
            let mut dot = 0.0f32;
            let mut na = 0.0f32;
            let mut nb = 0.0f32;
            for &(py, px) in mask {
                let qy = py as i32 + oy;
                let qx = px as i32 + ox;
                if qy < 0 || qx < 0 || qy >= PATCH_DIM as i32 || qx >= PATCH_DIM as i32 {
                    continue;
                }
                let va = a[py * PATCH_DIM + px];
                let vb = b[(qy as usize) * PATCH_DIM + (qx as usize)];
                dot += va * vb;
                na += va * va;
                nb += vb * vb;
            }
            let denom = (na * nb).sqrt();
            if denom > 1e-6 {
                best = best.max((dot / denom).clamp(-1.0, 1.0));
            }
        }
    }
    best
}

fn extract_inner_glyph_patch(
    frame: &RgbaFrame,
    geom: &BoardGeometry,
    cx: f64,
    cy: f64,
) -> Vec<f32> {
    extract_patch_with_radius_ratio(frame, geom, cx, cy, 0.28).0
}

fn extract_cell_labs(
    frame: &RgbaFrame,
    geom: &BoardGeometry,
    cx: f64,
    cy: f64,
) -> ([f32; 3], [f32; 3]) {
    let rx = (geom.cell_pitch_x * 0.34).max(4.5);
    let ry = (geom.cell_pitch_y * 0.34).max(4.5);
    let mut face_labs = Vec::with_capacity(96);
    let mut inner_labs = Vec::with_capacity(144);
    const GRID: i32 = 14;
    for py in 0..GRID {
        let ny = (py as f64 + 0.5) / GRID as f64 * 2.0 - 1.0;
        let sy = cy + ny * ry;
        for px in 0..GRID {
            let nx = (px as f64 + 0.5) / GRID as f64 * 2.0 - 1.0;
            let r = (nx * nx + ny * ny).sqrt();
            if r > 1.0 {
                continue;
            }
            let sx = cx + nx * rx;
            let rgba = frame.bilinear_sample_rgba(sx, sy);
            let lab = rgb_to_lab(rgba[0] / 255.0, rgba[1] / 255.0, rgba[2] / 255.0);
            // Outer disc-face annulus r in [0.22, 0.34]*pitch (norm 0.65..=1.0) stays clear of dense strokes.
            if r >= 0.65 {
                face_labs.push(lab);
            }
            // Inner glyph region r <= 0.28*pitch (norm <= 0.82).
            if r <= 0.82 {
                inner_labs.push(lab);
            }
        }
    }
    let face_src = if face_labs.is_empty() {
        &inner_labs
    } else {
        &face_labs
    };
    if face_src.is_empty() || inner_labs.is_empty() {
        return ([50.0, 0.0, 0.0], [50.0, 0.0, 0.0]);
    }
    let mut ls: Vec<f32> = face_src.iter().map(|c| c[0]).collect();
    let mut as_: Vec<f32> = face_src.iter().map(|c| c[1]).collect();
    let mut bs: Vec<f32> = face_src.iter().map(|c| c[2]).collect();
    let m = face_src.len() / 2;
    let (_, lm, _) = ls.select_nth_unstable_by(m, f32::total_cmp);
    let (_, am, _) = as_.select_nth_unstable_by(m, f32::total_cmp);
    let (_, bm, _) = bs.select_nth_unstable_by(m, f32::total_cmp);
    let face_lab = [*lm, *am, *bm];
    let mut ranked: Vec<(f32, [f32; 3])> = inner_labs
        .into_iter()
        .map(|l| (lab_dist(l, face_lab), l))
        .collect();
    let k = (ranked.len() / 6).max(3).min(ranked.len());
    if k < ranked.len() {
        ranked.select_nth_unstable_by(k - 1, |a, b| b.0.total_cmp(&a.0));
    }
    let mut ink = [0.0f32; 3];
    for &(_, l) in ranked.iter().take(k) {
        ink[0] += l[0];
        ink[1] += l[1];
        ink[2] += l[2];
    }
    ink[0] /= k as f32;
    ink[1] /= k as f32;
    ink[2] /= k as f32;
    (face_lab, ink)
}

/// Extract circular-masked normalized grayscale patch (`PATCH_DIM x PATCH_DIM`) and chroma summary.
pub fn extract_cell_patch(
    frame: &RgbaFrame,
    geom: &BoardGeometry,
    cx: f64,
    cy: f64,
) -> (Vec<f32>, ChromaStats) {
    extract_patch_with_radius_ratio(frame, geom, cx, cy, 0.40)
}

fn extract_patch_with_radius_ratio(
    frame: &RgbaFrame,
    geom: &BoardGeometry,
    cx: f64,
    cy: f64,
    radius_ratio: f64,
) -> (Vec<f32>, ChromaStats) {
    let radius_x = (geom.cell_pitch_x * radius_ratio).max(3.5);
    let radius_y = (geom.cell_pitch_y * radius_ratio).max(3.5);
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

fn chroma_dist(a: &ChromaStats, b: &ChromaStats) -> f32 {
    (a.red_ratio - b.red_ratio).abs() * 1.4
        + (a.ink_ratio - b.ink_ratio).abs() * 1.2
        + (a.mean_val - b.mean_val).abs() * 1.0
        + (a.contrast_std - b.contrast_std).abs() * 1.2
}

fn median_f32(vals: &mut [f32]) -> f32 {
    if vals.is_empty() {
        return 0.0;
    }
    vals.sort_by(|a, b| a.total_cmp(b));
    vals[vals.len() / 2]
}

fn median_chroma(items: &[&ChromaStats]) -> ChromaStats {
    let mut red: Vec<f32> = items.iter().map(|c| c.red_ratio).collect();
    let mut ink: Vec<f32> = items.iter().map(|c| c.ink_ratio).collect();
    let mut sat: Vec<f32> = items.iter().map(|c| c.mean_sat).collect();
    let mut val: Vec<f32> = items.iter().map(|c| c.mean_val).collect();
    let mut std: Vec<f32> = items.iter().map(|c| c.contrast_std).collect();
    ChromaStats {
        red_ratio: median_f32(&mut red),
        ink_ratio: median_f32(&mut ink),
        mean_sat: median_f32(&mut sat),
        mean_val: median_f32(&mut val),
        contrast_std: median_f32(&mut std),
        outer_red_ratio: None,
        outer_ink_ratio: None,
        outer_mean_sat: None,
        outer_mean_val: None,
    }
}

/// Infer board orientation from the distribution of high-contrast red ink across the
/// top half (`r_img <= 4`) vs bottom half (`r_img >= 5`) of all 90 intersections.
/// Returns `None` when red presence is ambiguous or too weak (e.g., blank/occluded frame).
pub fn infer_orientation_from_chroma(
    frame: &RgbaFrame,
    geom: &BoardGeometry,
) -> Option<Orientation> {
    let mut top_red = 0.0f32;
    let mut bot_red = 0.0f32;
    for r_img in 0..RANKS {
        for f in 0..FILES {
            let Some((x, y)) = geom.board_point_to_image(f as f64, r_img as f64) else {
                continue;
            };
            let (_, chroma) = extract_cell_patch(frame, geom, x, y);
            if chroma.contrast_std >= 0.05 {
                if r_img <= 4 {
                    top_red += chroma.red_ratio;
                } else {
                    bot_red += chroma.red_ratio;
                }
            }
        }
    }
    if (bot_red - top_red).abs() >= 0.03 {
        if bot_red > top_red {
            Some(Orientation::RedBottom)
        } else {
            Some(Orientation::BlackBottom)
        }
    } else {
        None
    }
}

fn max_piece_raw_zncc(patch: &[f32], inner_patch: &[f32], entry: &TemplateEntry) -> f32 {
    let oz = zncc(patch, &entry.patch).max(zncc(patch, &entry.patch_rot180));
    if !entry.inner_patch.is_empty() && !inner_patch.is_empty() {
        let iz =
            zncc(inner_patch, &entry.inner_patch).max(zncc(inner_patch, &entry.inner_patch_rot180));
        iz * 0.72 + oz * 0.28
    } else {
        oz
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use xq_rules::{Move, PieceKind};

    fn paint_test_board(pos: &Position, orient: Orientation) -> (RgbaFrame, BoardGeometry) {
        let (w, h, x0, y0, dx, dy) = (640u32, 680u32, 110.0f64, 90.0f64, 50.0f64, 50.0f64);
        let mut data = vec![0u8; (w as usize) * (h as usize) * 4];
        for px in data.chunks_exact_mut(4) {
            px[0] = 220;
            px[1] = 185;
            px[2] = 132;
            px[3] = 255;
        }
        let draw_line = |buf: &mut [u8], lx0: i32, ly0: i32, lx1: i32, ly1: i32, col: [u8; 3]| {
            let steps = (lx1 - lx0).abs().max((ly1 - ly0).abs()).max(1);
            for s in 0..=steps {
                let t = s as f64 / steps as f64;
                let x = (lx0 as f64 + (lx1 - lx0) as f64 * t).round() as i32;
                let y = (ly0 as f64 + (ly1 - ly0) as f64 * t).round() as i32;
                for oy in -1..=1 {
                    for ox in -1..=1 {
                        let px = x + ox;
                        let py = y + oy;
                        if px >= 0 && py >= 0 && px < w as i32 && py < h as i32 {
                            let idx = ((py as usize) * (w as usize) + (px as usize)) * 4;
                            buf[idx] = col[0];
                            buf[idx + 1] = col[1];
                            buf[idx + 2] = col[2];
                        }
                    }
                }
            }
        };
        let geom = BoardGeometry::from_affine(x0, y0, dx, dy);
        for r in 0..10 {
            let py = (y0 + r as f64 * dy).round() as i32;
            draw_line(
                &mut data,
                x0.round() as i32,
                py,
                (x0 + 8.0 * dx).round() as i32,
                py,
                [60, 40, 24],
            );
        }
        for f in 0..9 {
            let px = (x0 + f as f64 * dx).round() as i32;
            if f == 0 || f == 8 {
                draw_line(
                    &mut data,
                    px,
                    y0.round() as i32,
                    px,
                    (y0 + 9.0 * dy).round() as i32,
                    [60, 40, 24],
                );
            } else {
                draw_line(
                    &mut data,
                    px,
                    y0.round() as i32,
                    px,
                    (y0 + 4.0 * dy).round() as i32,
                    [60, 40, 24],
                );
                draw_line(
                    &mut data,
                    px,
                    (y0 + 5.0 * dy).round() as i32,
                    px,
                    (y0 + 9.0 * dy).round() as i32,
                    [60, 40, 24],
                );
            }
        }
        let r_disc = (dx * 0.40).round() as i32;
        for rank in 0..RANKS {
            for file in 0..FILES {
                let sq = Square::new(file, rank).unwrap();
                let Some(piece) = pos.get(sq) else {
                    continue;
                };
                let (cx, cy) = geom.square_to_image(sq, orient).unwrap();
                let (icx, icy) = (cx.round() as i32, cy.round() as i32);
                let ink = match piece.color {
                    Color::Red => [200, 28, 28],
                    Color::Black => [24, 26, 30],
                };
                for dy_i in -r_disc..=r_disc {
                    for dx_i in -r_disc..=r_disc {
                        if dx_i * dx_i + dy_i * dy_i <= r_disc * r_disc {
                            let idx = (((icy + dy_i) as usize) * (w as usize)
                                + ((icx + dx_i) as usize))
                                * 4;
                            data[idx] = 246;
                            data[idx + 1] = 234;
                            data[idx + 2] = 206;
                        }
                    }
                }
                let s = 9i32;
                match piece.kind {
                    PieceKind::King => {
                        draw_line(&mut data, icx - s, icy, icx + s, icy, ink);
                        draw_line(&mut data, icx, icy - s, icx, icy + s, ink);
                    }
                    PieceKind::Advisor => {
                        draw_line(&mut data, icx - s, icy - s, icx + s, icy + s, ink);
                        draw_line(&mut data, icx + s, icy - s, icx - s, icy + s, ink);
                    }
                    PieceKind::Elephant => {
                        draw_line(&mut data, icx, icy - s, icx + s, icy, ink);
                        draw_line(&mut data, icx + s, icy, icx, icy + s, ink);
                        draw_line(&mut data, icx, icy + s, icx - s, icy, ink);
                        draw_line(&mut data, icx - s, icy, icx, icy - s, ink);
                    }
                    PieceKind::Knight => {
                        draw_line(&mut data, icx - s / 2, icy - s, icx - s / 2, icy + s, ink);
                        draw_line(&mut data, icx - s / 2, icy, icx + s, icy + s, ink);
                    }
                    PieceKind::Rook => {
                        draw_line(&mut data, icx - s, icy - s, icx + s, icy - s, ink);
                        draw_line(&mut data, icx - s, icy + s, icx + s, icy + s, ink);
                        draw_line(&mut data, icx - s, icy - s, icx - s, icy + s, ink);
                        draw_line(&mut data, icx + s, icy - s, icx + s, icy + s, ink);
                    }
                    PieceKind::Cannon => {
                        draw_line(&mut data, icx - s, icy - s / 2, icx + s, icy - s / 2, ink);
                        draw_line(&mut data, icx - s, icy + s / 2, icx + s, icy + s / 2, ink);
                    }
                    PieceKind::Pawn => {
                        draw_line(&mut data, icx, icy - s, icx + s, icy + s, ink);
                        draw_line(&mut data, icx + s, icy + s, icx - s, icy + s, ink);
                    }
                }
            }
        }
        (RgbaFrame::new(w, h, data).unwrap(), geom)
    }

    #[test]
    fn infer_orientation_from_chroma_distinguishes_red_and_black_bottom() {
        let start = Position::start();
        let (red_frame, geom) = paint_test_board(&start, Orientation::RedBottom);
        let (black_frame, _) = paint_test_board(&start, Orientation::BlackBottom);
        assert_eq!(
            infer_orientation_from_chroma(&red_frame, &geom),
            Some(Orientation::RedBottom)
        );
        assert_eq!(
            infer_orientation_from_chroma(&black_frame, &geom),
            Some(Orientation::BlackBottom)
        );
    }

    #[test]
    fn sample_from_start_position_with_hint_honors_black_bottom_and_highlight() {
        let start = Position::start();
        let (mut frame, geom) = paint_test_board(&start, Orientation::BlackBottom);
        let bank = TemplateBank::sample_from_start_position_with_hint(
            &frame,
            &geom,
            Some(Orientation::BlackBottom),
        )
        .expect("black bottom startpos");
        assert_eq!(bank.orientation, Orientation::BlackBottom);
        assert!(bank.is_complete());

        // Highlight one starting square (`h0`) with a gold ring.
        let h0 = Square::from_uci("h0").unwrap();
        let (cx, cy) = geom.square_to_image(h0, Orientation::BlackBottom).unwrap();
        let (icx, icy) = (cx.round() as i32, cy.round() as i32);
        let r = (geom.cell_pitch_x * 0.38).round() as i32;
        for dy in -r..=r {
            for dx in -r..=r {
                let d2 = dx * dx + dy * dy;
                if d2 >= (r - 4) * (r - 4) && d2 <= r * r {
                    let x = (icx + dx) as usize;
                    let y = (icy + dy) as usize;
                    let idx = (y * frame.width as usize + x) * 4;
                    frame.data[idx] = 250;
                    frame.data[idx + 1] = 205;
                    frame.data[idx + 2] = 45;
                }
            }
        }
        let bank_hl = TemplateBank::sample_from_start_position_with_hint(&frame, &geom, None)
            .expect("startpos with 1 highlighted piece");
        assert_eq!(bank_hl.orientation, Orientation::BlackBottom);
    }

    #[test]
    fn sample_from_start_position_with_hint_bootstraps_from_ply1_black_bottom() {
        let mut ply1 = Position::start();
        ply1.apply(Move::from_uci("h2e2").unwrap()).unwrap();
        let (frame, geom) = paint_test_board(&ply1, Orientation::BlackBottom);
        let bank = TemplateBank::sample_from_start_position_with_hint(
            &frame,
            &geom,
            Some(Orientation::BlackBottom),
        )
        .expect("ply-1 BlackBottom bootstrap");
        assert_eq!(bank.orientation, Orientation::BlackBottom);
        let (cells, _) = TemplateClassifier::classify(&frame, &geom, bank.orientation, &bank);
        for rank in 0..RANKS {
            for file in 0..FILES {
                let sq = Square::new(file, rank).unwrap();
                assert_eq!(
                    cells[rank as usize][file as usize].argmax().0,
                    CellClass::from_piece(ply1.get(sq))
                );
            }
        }
    }

    #[test]
    fn template_bank_is_sane_rejects_empty_square_poisoned_into_red_cannon() {
        let start = Position::start();
        let (frame, geom) = paint_test_board(&start, Orientation::BlackBottom);
        let mut bank =
            TemplateBank::sample_from_fen(&frame, &geom, Orientation::BlackBottom, &start)
                .expect("valid start bank");
        assert!(bank.is_sane());

        // Simulate the exact `google_chrome` failure: an empty intersection sampled as RedCannon.
        let empty_chroma = bank
            .entries
            .iter()
            .find(|e| e.class == CellClass::Empty)
            .unwrap()
            .chroma
            .clone();
        let poisoned = bank
            .entries
            .iter_mut()
            .rfind(|e| e.class == CellClass::RedCannon)
            .expect("two RedCannon entries");
        poisoned.chroma = empty_chroma;
        assert!(!bank.is_sane());
    }

    #[test]
    fn sample_from_start_position_with_hint_ply1_h2e2_never_poisons_red_cannon() {
        let mut ply1 = Position::start();
        ply1.apply(Move::from_uci("h2e2").unwrap()).unwrap();
        let (mut frame, geom) = paint_test_board(&ply1, Orientation::BlackBottom);

        // Paint a yellow last-move origin highlight box on vacated `h2` (matching web clients).
        let h2 = Square::from_uci("h2").unwrap();
        let (hx, hy) = geom.square_to_image(h2, Orientation::BlackBottom).unwrap();
        let (ihx, ihy) = (hx.round() as i32, hy.round() as i32);
        let half = (geom.cell_pitch_x * 0.38).round() as i32;
        for d in -half..=half {
            for edge in [half - 1, half, -half, -half + 1] {
                for (x, y) in [(ihx + d, ihy + edge), (ihx + edge, ihy + d)] {
                    let idx = (y as usize * frame.width as usize + x as usize) * 4;
                    frame.data[idx] = 245;
                    frame.data[idx + 1] = 200;
                    frame.data[idx + 2] = 40;
                }
            }
        }

        // Strict startpos sampler MUST reject ply-1!
        assert!(TemplateBank::sample_from_start_position(&frame, &geom).is_err());

        // Hint-capable sampler with `None` must detect BlackBottom & sample ply-1 cleanly.
        let bank = TemplateBank::sample_from_start_position_with_hint(&frame, &geom, None)
            .expect("ply-1 BlackBottom with origin highlight");
        assert!(bank.is_sane());
        assert_eq!(bank.orientation, Orientation::BlackBottom);

        let (cells, _) = TemplateClassifier::classify(&frame, &geom, bank.orientation, &bank);
        let mut red_cannons = 0usize;
        let mut pos_check = Position::empty();
        pos_check.side_to_move = Color::Black;
        for rank in 0..RANKS {
            for file in 0..FILES {
                let sq = Square::new(file, rank).unwrap();
                let cls = cells[rank as usize][file as usize].argmax().0;
                if cls == CellClass::RedCannon {
                    red_cannons += 1;
                }
                pos_check.set(sq, cls.to_piece());
                assert_eq!(cls, CellClass::from_piece(ply1.get(sq)));
            }
        }
        assert_eq!(red_cannons, 2);
        assert!(pos_check.validate_setup().is_ok());
    }

    /// Paint a 2.5D-like board where row-by-row glyph y-offset varies from `-8% pitch` (top row)
    /// to `-3% pitch` (bottom row) and river gap is `+5% pitch` wider.
    fn paint_25d_shifted_board(pos: &Position, orient: Orientation) -> (RgbaFrame, BoardGeometry) {
        let (w, h, x0, y0, dx, dy) = (1000u32, 1080u32, 140.0f64, 120.0f64, 88.0f64, 88.0f64);
        let mut data = vec![0u8; (w as usize) * (h as usize) * 4];
        for px in data.chunks_exact_mut(4) {
            px[0] = 220;
            px[1] = 185;
            px[2] = 132;
            px[3] = 255;
        }
        let draw_line = |buf: &mut [u8], lx0: i32, ly0: i32, lx1: i32, ly1: i32, col: [u8; 3]| {
            let steps = (lx1 - lx0).abs().max((ly1 - ly0).abs()).max(1);
            for s in 0..=steps {
                let t = s as f64 / steps as f64;
                let x = (lx0 as f64 + (lx1 - lx0) as f64 * t).round() as i32;
                let y = (ly0 as f64 + (ly1 - ly0) as f64 * t).round() as i32;
                for oy in -1..=1 {
                    for ox in -1..=1 {
                        let px = x + ox;
                        let py = y + oy;
                        if px >= 0 && py >= 0 && px < w as i32 && py < h as i32 {
                            let idx = ((py as usize) * (w as usize) + (px as usize)) * 4;
                            buf[idx] = col[0];
                            buf[idx + 1] = col[1];
                            buf[idx + 2] = col[2];
                        }
                    }
                }
            }
        };
        let row_y = |r_img: f64| -> f64 {
            let river_extra = if r_img >= 5.0 { dy * 0.05 } else { 0.0 };
            y0 + r_img * dy + river_extra
        };
        for r in 0..10 {
            let py = row_y(r as f64).round() as i32;
            draw_line(
                &mut data,
                x0.round() as i32,
                py,
                (x0 + 8.0 * dx).round() as i32,
                py,
                [60, 40, 24],
            );
        }
        for f in 0..9 {
            let px = (x0 + f as f64 * dx).round() as i32;
            if f == 0 || f == 8 {
                draw_line(
                    &mut data,
                    px,
                    row_y(0.0).round() as i32,
                    px,
                    row_y(9.0).round() as i32,
                    [60, 40, 24],
                );
            } else {
                draw_line(
                    &mut data,
                    px,
                    row_y(0.0).round() as i32,
                    px,
                    row_y(4.0).round() as i32,
                    [60, 40, 24],
                );
                draw_line(
                    &mut data,
                    px,
                    row_y(5.0).round() as i32,
                    px,
                    row_y(9.0).round() as i32,
                    [60, 40, 24],
                );
            }
        }
        let geom = BoardGeometry::from_affine(x0, y0, dx, dy);
        let r_disc = (dx * 0.40).round() as i32;
        for rank in 0..RANKS {
            for file in 0..FILES {
                let sq = Square::new(file, rank).unwrap();
                let Some(piece) = pos.get(sq) else {
                    continue;
                };
                let (bf, br) = match orient {
                    Orientation::RedBottom => (file as f64, (RANKS - 1 - rank) as f64),
                    Orientation::BlackBottom => ((FILES - 1 - file) as f64, rank as f64),
                };
                // Perspective 2.5D glyph shift: -8% pitch at top row -> -3% pitch at bottom row
                let shift_y = dy * (-0.08 + 0.05 * (br / 9.0));
                let cx = x0 + bf * dx;
                let cy = row_y(br) + shift_y;
                let (icx, icy) = (cx.round() as i32, cy.round() as i32);
                let ink = match piece.color {
                    Color::Red => [200, 28, 28],
                    Color::Black => [24, 26, 30],
                };
                for dy_i in -r_disc..=r_disc {
                    for dx_i in -r_disc..=r_disc {
                        if dx_i * dx_i + dy_i * dy_i <= r_disc * r_disc {
                            let idx = (((icy + dy_i) as usize) * (w as usize)
                                + ((icx + dx_i) as usize))
                                * 4;
                            data[idx] = 246;
                            data[idx + 1] = 234;
                            data[idx + 2] = 206;
                        }
                    }
                }
                let s = 15i32;
                match piece.kind {
                    PieceKind::King => {
                        draw_line(&mut data, icx - s, icy, icx + s, icy, ink);
                        draw_line(&mut data, icx, icy - s, icx, icy + s, ink);
                    }
                    PieceKind::Advisor => {
                        draw_line(&mut data, icx - s, icy - s, icx + s, icy + s, ink);
                        draw_line(&mut data, icx + s, icy - s, icx - s, icy + s, ink);
                    }
                    PieceKind::Elephant => {
                        draw_line(&mut data, icx, icy - s, icx + s, icy, ink);
                        draw_line(&mut data, icx + s, icy, icx, icy + s, ink);
                        draw_line(&mut data, icx, icy + s, icx - s, icy, ink);
                        draw_line(&mut data, icx - s, icy, icx, icy - s, ink);
                    }
                    PieceKind::Knight => {
                        draw_line(&mut data, icx - s / 2, icy - s, icx - s / 2, icy + s, ink);
                        draw_line(&mut data, icx - s / 2, icy, icx + s, icy + s, ink);
                    }
                    PieceKind::Rook => {
                        draw_line(&mut data, icx - s, icy - s, icx + s, icy - s, ink);
                        draw_line(&mut data, icx - s, icy + s, icx + s, icy + s, ink);
                        draw_line(&mut data, icx - s, icy - s, icx - s, icy + s, ink);
                        draw_line(&mut data, icx + s, icy - s, icx + s, icy + s, ink);
                    }
                    PieceKind::Cannon => {
                        draw_line(&mut data, icx - s, icy - s / 2, icx + s, icy - s / 2, ink);
                        draw_line(&mut data, icx - s, icy + s / 2, icx + s, icy + s / 2, ink);
                    }
                    PieceKind::Pawn => {
                        draw_line(&mut data, icx, icy - s, icx + s, icy + s, ink);
                        draw_line(&mut data, icx + s, icy + s, icx - s, icy + s, ink);
                    }
                }
            }
        }
        (RgbaFrame::new(w, h, data).unwrap(), geom)
    }

    #[test]
    fn sliding_zncc_handles_3d_row_offset_and_cross_river_moves() {
        let start = Position::start();
        let (start_frame, start_geom) = paint_25d_shifted_board(&start, Orientation::BlackBottom);
        let bank = TemplateBank::sample_from_start_position_with_hint(
            &start_frame,
            &start_geom,
            Some(Orientation::BlackBottom),
        )
        .expect("startpos 2.5D bank");
        assert_eq!(bank.origin, TemplateOrigin::StartposVerified);
        assert!(bank.is_sane());

        // Move Black Rook, Cannon, and Knight all the way across the river to Red's back rank/half,
        // and move Red Rook to Black's bottom half.
        let mut cross =
            Position::from_fen("2bak4/4a4/4b4/3R5/2p1P1p2/8P/P1r3P2/3R5/4A4/c1nAKNr2 b - - 0 1")
                .unwrap();
        cross.side_to_move = Color::Black;
        let (mid_frame, _) = paint_25d_shifted_board(&cross, Orientation::BlackBottom);
        let (cells, _) =
            TemplateClassifier::classify(&mid_frame, &start_geom, Orientation::BlackBottom, &bank);

        let mut occ_min = 1.0f32;
        for rank in 0..RANKS {
            for file in 0..FILES {
                let sq = Square::new(file, rank).unwrap();
                let (got, p) = cells[rank as usize][file as usize].argmax();
                let exp = CellClass::from_piece(cross.get(sq));
                assert_eq!(got, exp, "mismatch at {}", sq.to_uci());
                if exp != CellClass::Empty {
                    occ_min = occ_min.min(p);
                }
            }
        }
        assert!(
            occ_min >= 0.85,
            "expected occupied min_conf >= 0.85 across 2.5D river shift, got {occ_min}"
        );
    }

    #[test]
    fn dense_glyph_lab_does_not_invert_and_camp_gate_blocks_cross_color() {
        // Dense black glyph filling > 55% of center r <= 0.25*pitch
        let (w, h, x0, y0, dx, dy) = (320u32, 320u32, 160.0f64, 160.0f64, 150.0f64, 150.0f64);
        let mut data = vec![0u8; (w as usize) * (h as usize) * 4];
        for px in data.chunks_exact_mut(4) {
            px[0] = 235;
            px[1] = 205;
            px[2] = 148;
            px[3] = 255;
        }
        for y in 0..h as i32 {
            for x in 0..w as i32 {
                let dist_c = ((x as f64 - x0).powi(2) + (y as f64 - y0).powi(2)).sqrt();
                let idx = (y as usize * w as usize + x as usize) * 4;
                if dist_c <= 34.0 {
                    // Dense dark stroke blob in inner zone
                    data[idx] = 24;
                    data[idx + 1] = 24;
                    data[idx + 2] = 26;
                } else if dist_c <= 60.0 {
                    // Bright ivory/wood disc face in outer ring
                    data[idx] = 244;
                    data[idx + 1] = 228;
                    data[idx + 2] = 192;
                }
            }
        }
        let frame = RgbaFrame::new(w, h, data).unwrap();
        let geom = BoardGeometry::from_affine(x0, y0, dx, dy);
        let (face_lab, ink_lab) = extract_cell_labs(&frame, &geom, x0, y0);
        assert!(
            face_lab[0] > 75.0,
            "face_lab must anchor on outer wood disc (L* > 75), got {:?}",
            face_lab
        );
        assert!(
            ink_lab[0] < 30.0,
            "ink_lab must recover dark ink (L* < 30) without inversion, got {:?}",
            ink_lab
        );
    }

    #[test]
    fn sane_partial_rejects_inverted_ink_lab_and_misaligned_duplicates() {
        let start = Position::start();
        let (frame, geom) = paint_test_board(&start, Orientation::BlackBottom);
        let base = TemplateBank::sample_from_fen(&frame, &geom, Orientation::BlackBottom, &start)
            .expect("valid start bank");
        assert_eq!(base.schema_version, TEMPLATE_BANK_SCHEMA_VERSION);
        assert!(base.is_sane());

        // 1) Poison one BlackElephant's ink_lab to look bright/reddish (inverted wood face).
        let mut bad_ink = base.clone();
        let red_ink = bad_ink
            .entries
            .iter()
            .find(|e| e.class == CellClass::RedRook)
            .unwrap()
            .ink_lab;
        let be = bad_ink
            .entries
            .iter_mut()
            .find(|e| e.class == CellClass::BlackElephant)
            .unwrap();
        be.ink_lab = red_ink;
        assert!(
            !bad_ink.is_sane_partial(),
            "must reject inverted/cross-camp ink_lab in v4 bank"
        );

        // 2) Poison one BlackKnight's inner_patch with a completely unrelated glyph (BlackAdvisor).
        let mut bad_patch = base.clone();
        let adv = bad_patch
            .entries
            .iter()
            .find(|e| e.class == CellClass::BlackAdvisor)
            .unwrap()
            .inner_patch
            .clone();
        let bk = bad_patch
            .entries
            .iter_mut()
            .find(|e| e.class == CellClass::BlackKnight)
            .unwrap();
        bk.inner_patch = adv.clone();
        bk.inner_patch_rot180 = adv;
        assert!(
            !bad_patch.is_sane_partial(),
            "must reject mismatched duplicate inner_patch within same class"
        );
    }

    #[test]
    fn prepared_subpatch_zncc_matches_reference_implementation() {
        let start = Position::start();
        let (frame, geom) = paint_test_board(&start, Orientation::RedBottom);
        let bank = TemplateBank::sample_from_fen(&frame, &geom, Orientation::RedBottom, &start)
            .expect("bank");

        let mut max_single_diff = 0.0f32;
        let mut max_slide_diff = 0.0f32;
        for sq_uci in ["h2", "e0", "a9", "e4", "b7"] {
            let sq = Square::from_uci(sq_uci).unwrap();
            let (cx, cy) = geom.square_to_image(sq, Orientation::RedBottom).unwrap();
            let padded = extract_padded_inner_luma(&frame, &geom, cx, cy);
            for entry in bank.entries.iter().take(10) {
                let prep = PreparedInner::from_patch(&entry.inner_patch).expect("prepared");
                for (ox, oy) in [(0, 0), (-2, 1), (3, -2)] {
                    let ref_z = subpatch_zncc(&padded, ox, oy, &entry.inner_patch);
                    let fast_z = subpatch_zncc_prepared(&padded, ox, oy, &prep);
                    max_single_diff = max_single_diff.max((ref_z - fast_z).abs());
                }
                let (ref_best, _, _) = sliding_inner_zncc(&padded, &entry.inner_patch);
                let (fast_best, _, _) = sliding_inner_zncc_prepared(&padded, &prep);
                max_slide_diff = max_slide_diff.max((ref_best - fast_best).abs());
            }
        }
        assert!(
            max_single_diff < 1e-4,
            "prepared subpatch ZNCC drifted from reference by {max_single_diff}"
        );
        assert!(
            max_slide_diff < 1e-4,
            "prepared sliding best drifted by {max_slide_diff}"
        );

        // Flat patch corner case
        let flat_grid = [0.42f32; PADDED_LEN];
        let flat_prep = PreparedInner {
            unit_masked: vec![0.0; inner_mask_coords().len()],
            is_flat: true,
        };
        let flat_tmpl = vec![0.0f32; PATCH_LEN];
        assert!(
            (subpatch_zncc(&flat_grid, 0, 0, &flat_tmpl)
                - subpatch_zncc_prepared(&flat_grid, 0, 0, &flat_prep))
            .abs()
                < 1e-4
        );
    }

    #[test]
    fn learn_vacated_corner_empty_boosts_confidence_and_rejects_pieces() {
        let start = Position::start();
        let (mut start_frame, geom) = paint_test_board(&start, Orientation::RedBottom);
        let paint_outer_bezel = |f: &mut RgbaFrame| {
            let b = geom.outer_bounds(f.width, f.height);
            let x_min = (geom.h_img_from_board.0[0][2] - 0.12 * geom.cell_pitch_x).round() as i32;
            let x_max = (geom.h_img_from_board.0[0][2] + 8.12 * geom.cell_pitch_x).round() as i32;
            let y_min = (geom.h_img_from_board.0[1][2] - 0.12 * geom.cell_pitch_y).round() as i32;
            let y_max = (geom.h_img_from_board.0[1][2] + 9.12 * geom.cell_pitch_y).round() as i32;
            let _ = b;
            for y in 0..f.height as i32 {
                for x in 0..f.width as i32 {
                    if x < x_min || x > x_max || y < y_min || y > y_max {
                        let idx = (y as usize * f.width as usize + x as usize) * 4;
                        f.data[idx] = 28;
                        f.data[idx + 1] = 22;
                        f.data[idx + 2] = 18;
                    }
                }
            }
        };
        paint_outer_bezel(&mut start_frame);

        let mut bank =
            TemplateBank::sample_from_fen(&start_frame, &geom, Orientation::RedBottom, &start)
                .expect("startpos bank");

        // Must refuse to learn an occupied corner Rook as Empty.
        let corner_a0 = Square::from_uci("a0").unwrap();
        assert!(
            !bank.learn_vacated_corner_empty(
                &start_frame,
                &geom,
                Orientation::RedBottom,
                corner_a0
            ),
            "must never learn occupied corner Rook as Empty"
        );

        // Move Red's i0 Rook away cleanly: vacate i0 by playing i0i1.
        let mut mid = start.clone();
        mid.apply(Move::from_uci("h2e2").unwrap()).unwrap();
        mid.apply(Move::from_uci("b9c7").unwrap()).unwrap();
        mid.apply(Move::from_uci("i0i1").unwrap()).unwrap();
        let (mut mid_frame, _) = paint_test_board(&mid, Orientation::RedBottom);
        paint_outer_bezel(&mut mid_frame);

        let corner_i0 = Square::from_uci("i0").unwrap();
        let (before_dist, _) = TemplateClassifier::classify_cell_at(
            &mid_frame,
            &geom,
            Orientation::RedBottom,
            &bank,
            corner_i0,
        )
        .unwrap();
        let before_empty = before_dist.prob(None);

        let learned =
            bank.learn_vacated_corner_empty(&mid_frame, &geom, Orientation::RedBottom, corner_i0);
        if before_empty < 0.78 {
            assert!(
                learned,
                "distinct dark-bezel vacated corner should be learned (before_empty={before_empty})"
            );
            let (after_dist, _) = TemplateClassifier::classify_cell_at(
                &mid_frame,
                &geom,
                Orientation::RedBottom,
                &bank,
                corner_i0,
            )
            .unwrap();
            assert!(
                after_dist.prob(None) > before_empty && after_dist.prob(None) >= 0.80,
                "learned corner empty must boost prob(None) from {before_empty} -> {}",
                after_dist.prob(None)
            );
        }

        // Empty entry cap stays bounded at <= 18 even under repeated calls.
        let empty_cnt = bank
            .entries
            .iter()
            .filter(|e| e.class == CellClass::Empty)
            .count();
        assert!(empty_cnt <= 18, "empty templates exceeded cap: {empty_cnt}");

        // Reject learning BOTH Red and Black corner Rooks as Empty.
        let corner_a9 = Square::from_uci("a9").unwrap();
        let corner_i9 = Square::from_uci("i9").unwrap();
        assert!(
            !bank.learn_vacated_corner_empty(
                &start_frame,
                &geom,
                Orientation::RedBottom,
                corner_a9
            ),
            "must never learn occupied black corner Rook a9 as Empty"
        );
        assert!(
            !bank.learn_vacated_corner_empty(
                &start_frame,
                &geom,
                Orientation::RedBottom,
                corner_i9
            ),
            "must never learn occupied black corner Rook i9 as Empty"
        );
    }

    #[test]
    fn sanitize_empty_entries_purges_poisoned_rook_without_dropping_valid_empties() {
        let start = Position::start();
        let (frame, geom) = paint_test_board(&start, Orientation::RedBottom);
        let mut bank = TemplateBank::sample_from_fen(&frame, &geom, Orientation::RedBottom, &start)
            .expect("startpos bank");
        let clean_empties = bank
            .entries
            .iter()
            .filter(|e| e.class == CellClass::Empty)
            .count();

        // Inject a poisoned Empty entry cloned from BlackRook (simulating historical bug).
        let mut poisoned = bank
            .entries
            .iter()
            .find(|e| e.class == CellClass::BlackRook)
            .cloned()
            .expect("black rook entry");
        poisoned.class = CellClass::Empty;
        bank.entries.push(poisoned);

        let removed = bank.sanitize_empty_entries();
        assert_eq!(removed, 1);
        let remaining_empties = bank
            .entries
            .iter()
            .filter(|e| e.class == CellClass::Empty)
            .count();
        assert_eq!(remaining_empties, clean_empties);
    }

    #[test]
    fn incremental_classify_skips_unchanged_cells_and_reclassifies_moved_squares() {
        let start = Position::start();
        let (frame0, geom) = paint_test_board(&start, Orientation::RedBottom);
        let bank = TemplateBank::sample_from_fen(&frame0, &geom, Orientation::RedBottom, &start)
            .expect("startpos bank");

        let (cells0, patches0, _) = TemplateClassifier::classify_with_patches(
            &frame0,
            &geom,
            Orientation::RedBottom,
            &bank,
        );

        // Identical frame must reclassify 0 squares and preserve exact distributions.
        let (cells_same, patches_same, _, re_same) = TemplateClassifier::classify_incremental(
            &frame0,
            &geom,
            Orientation::RedBottom,
            &bank,
            &cells0,
            &patches0,
            0.025,
        );
        assert_eq!(re_same, 0);
        assert_eq!(cells_same, cells0);

        // One legal move h2e2 must reclassify only the 2 touched squares and match full classify.
        let mut after_move = start.clone();
        after_move.apply(Move::from_uci("h2e2").unwrap()).unwrap();
        let (frame1, _) = paint_test_board(&after_move, Orientation::RedBottom);
        let (cells_inc, _, _, re_move) = TemplateClassifier::classify_incremental(
            &frame1,
            &geom,
            Orientation::RedBottom,
            &bank,
            &cells_same,
            &patches_same,
            0.025,
        );
        assert_eq!(re_move, 2, "expected only h2 & e2 reclassified");
        let (cells_full, _) =
            TemplateClassifier::classify(&frame1, &geom, Orientation::RedBottom, &bank);
        for r in 0..RANKS as usize {
            for f in 0..FILES as usize {
                assert_eq!(cells_inc[r][f].argmax().0, cells_full[r][f].argmax().0);
            }
        }
    }
}
