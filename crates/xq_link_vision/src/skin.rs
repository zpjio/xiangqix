use serde::{Deserialize, Serialize};
use xq_rules::{Color, FILES, RANKS};

use crate::geometry::{BoardGeometry, Orientation};
use crate::image::RgbaFrame;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CampHint {
    Empty,
    Red,
    Black,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SkinProfile {
    pub fingerprint: u64,
    pub board_lab: [f32; 3],
    pub red_face_lab: [f32; 3],
    pub black_face_lab: [f32; 3],
    pub red_ink_lab: [f32; 3],
    pub black_ink_lab: [f32; 3],
}

impl SkinProfile {
    /// Returns true if another skin profile matches this one by fingerprint or
    /// closely matching board surface and piece ink colors in CIE Lab space.
    pub fn is_compatible_with(&self, other: &Self) -> bool {
        if self.fingerprint == other.fingerprint {
            return true;
        }
        lab_dist(self.board_lab, other.board_lab) <= 18.0
            && lab_dist(self.red_ink_lab, other.red_ink_lab) <= 22.0
            && lab_dist(self.black_ink_lab, other.black_ink_lab) <= 22.0
    }
}

#[derive(Clone, Debug)]
pub struct CellSkinFeatures {
    pub occupied_prob: f32,
    pub camp: CampHint,
    pub camp_conf: f32,
    pub face_lab: [f32; 3],
    pub ink_lab: [f32; 3],
    pub inner_stroke_energy: f32,
}

#[derive(Clone, Debug)]
pub struct SkinAnalysis {
    pub profile: SkinProfile,
    pub cells: [[CellSkinFeatures; 9]; 10],
    pub occupied_count: u8,
    pub red_count: u8,
    pub black_count: u8,
    pub inferred_orientation: Option<Orientation>,
}

/// Convert sRGB `[0..1]` to CIE `L*a*b*` (`D65`).
#[inline]
pub fn rgb_to_lab(r: f32, g: f32, b: f32) -> [f32; 3] {
    #[inline]
    fn lin(c: f32) -> f32 {
        let c = c.clamp(0.0, 1.0);
        if c <= 0.04045 {
            c / 12.92
        } else {
            ((c + 0.055) / 1.055).powf(2.4)
        }
    }
    let rl = lin(r);
    let gl = lin(g);
    let bl = lin(b);
    let x = (0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl) / 0.95047;
    let y = 0.2126729 * rl + 0.7151522 * gl + 0.0721750 * bl;
    let z = (0.0193339 * rl + 0.119_192 * gl + 0.9503041 * bl) / 1.08883;
    #[inline]
    fn f(t: f32) -> f32 {
        if t > 0.008856 {
            t.cbrt()
        } else {
            7.787 * t + 16.0 / 116.0
        }
    }
    let fx = f(x);
    let fy = f(y);
    let fz = f(z);
    [116.0 * fy - 16.0, 500.0 * (fx - fy), 200.0 * (fy - fz)]
}

#[inline]
pub fn lab_dist(a: [f32; 3], b: [f32; 3]) -> f32 {
    let dl = a[0] - b[0];
    let da = a[1] - b[1];
    let db = a[2] - b[2];
    (dl * dl + da * da + db * db).sqrt()
}

struct RawCellSample {
    face_lab: [f32; 3],
    ink_lab: [f32; 3],
    inner_stroke_energy: f32,
    rim_grad: f32,
}

fn sample_cell_skin(frame: &RgbaFrame, geom: &BoardGeometry, cx: f64, cy: f64) -> RawCellSample {
    let rx = (geom.cell_pitch_x * 0.48).max(5.0);
    let ry = (geom.cell_pitch_y * 0.48).max(5.0);

    let mut inner_luma = Vec::with_capacity(144);
    let mut inner_labs = Vec::with_capacity(144);
    let mut face_labs = Vec::with_capacity(96);
    let mut rim_inner_l = 0.0f32;
    let mut rim_inner_n = 0u32;
    let mut rim_outer_l = 0.0f32;
    let mut rim_outer_n = 0u32;

    const GRID: i32 = 16;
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
            let rf = rgba[0] / 255.0;
            let gf = rgba[1] / 255.0;
            let bf = rgba[2] / 255.0;
            let lab = rgb_to_lab(rf, gf, bf);
            let luma = 0.299 * rf + 0.587 * gf + 0.114 * bf;

            // Inner glyph zone: r <= 0.28 * pitch -> norm r <= 0.28 / 0.48 = 0.583
            if r <= 0.58 {
                inner_luma.push(luma);
                inner_labs.push(lab);
            }
            // Outer disc-face annulus: 0.22..0.34 * pitch -> norm 0.46..0.71 (avoids dense strokes)
            if (0.46..=0.71).contains(&r) {
                face_labs.push(lab);
            }
            // Outer board ring: 0.41..0.48 * pitch -> norm 0.85..1.0
            if r >= 0.85 {
                rim_outer_l += lab[0];
                rim_outer_n += 1;
            } else if (0.58..=0.78).contains(&r) {
                rim_inner_l += lab[0];
                rim_inner_n += 1;
            }
        }
    }

    let face_lab = median_lab(&face_labs);

    // High-contrast ink pixels inside inner glyph zone relative to piece face Lab
    let mut ranked_ink: Vec<(f32, [f32; 3])> = inner_labs
        .iter()
        .map(|&lab| (lab_dist(lab, face_lab), lab))
        .collect();
    ranked_ink.sort_by(|a, b| b.0.total_cmp(&a.0));
    let top_k = (ranked_ink.len() / 6).max(3).min(ranked_ink.len());
    let ink_lab = if top_k > 0 {
        let mut sum = [0.0f32; 3];
        for &(_, lab) in ranked_ink.iter().take(top_k) {
            sum[0] += lab[0];
            sum[1] += lab[1];
            sum[2] += lab[2];
        }
        [
            sum[0] / top_k as f32,
            sum[1] / top_k as f32,
            sum[2] / top_k as f32,
        ]
    } else {
        face_lab
    };

    let inner_stroke_energy = std_dev(&inner_luma);
    let rim_grad = if rim_inner_n > 0 && rim_outer_n > 0 {
        (rim_inner_l / rim_inner_n as f32 - rim_outer_l / rim_outer_n as f32).abs()
    } else {
        0.0
    };

    RawCellSample {
        face_lab,
        ink_lab,
        inner_stroke_energy,
        rim_grad,
    }
}

/// Template-free Stage B board skin & piece camp analyzer.
///
/// Uses the Xiangqi domain invariant that at most 32 of 90 intersections are occupied (>= 58 empty)
/// to isolate the board's empty baseline in Lab space, detect occupied cells, and separate Red vs Black
/// via deterministic 2-means clustering in CIE Lab without hard-coded HSV hue thresholds.
pub fn analyze_board_skin(frame: &RgbaFrame, geom: &BoardGeometry) -> SkinAnalysis {
    let mut raw: Vec<RawCellSample> = Vec::with_capacity(90);
    for r_img in 0..RANKS {
        for f_img in 0..FILES {
            let (cx, cy) = geom
                .board_point_to_image(f_img as f64, r_img as f64)
                .unwrap_or((0.0, 0.0));
            raw.push(sample_cell_skin(frame, geom, cx, cy));
        }
    }

    // At least 58/90 intersections are always empty -> lowest-contrast 55% reliably gives board background.
    let mut by_energy: Vec<usize> = (0..90).collect();
    by_energy.sort_by(|&a, &b| {
        raw[a]
            .inner_stroke_energy
            .total_cmp(&raw[b].inner_stroke_energy)
    });
    let empty_ref_labs: Vec<[f32; 3]> = by_energy
        .iter()
        .take(48)
        .map(|&i| raw[i].face_lab)
        .collect();
    let global_board_lab = median_lab(&empty_ref_labs);

    let mut occ_scores = [0.0f32; 90];
    for (i, s) in raw.iter().enumerate() {
        let face_shift = lab_dist(s.face_lab, global_board_lab);
        // Weight disc-surface contrast & carved rim much higher than raw center contrast so
        // empty palace diagonal intersections (×) cannot impersonate pieces.
        occ_scores[i] = face_shift * 0.085 + s.rim_grad * 0.055 + s.inner_stroke_energy * 2.0;
    }

    // Empty baseline from bottom 52 scores (still safely below the >= 58 empty invariant)
    let mut sorted_occ = occ_scores;
    sorted_occ.sort_by(f32::total_cmp);
    let emp_med = sorted_occ[26];
    let mut devs: Vec<f32> = sorted_occ[..52]
        .iter()
        .map(|&v| (v - emp_med).abs())
        .collect();
    devs.sort_by(f32::total_cmp);
    let emp_mad = devs[devs.len() / 2].max(0.08);
    let occ_thresh = (emp_med + emp_mad * 4.2).max(emp_med + 0.65);

    // Cap at 34 plausible occupied cells if noise creeps in, or mark all above thresh.
    let mut is_occ = [false; 90];
    let mut occ_indices: Vec<usize> = (0..90).filter(|&i| occ_scores[i] >= occ_thresh).collect();
    if occ_indices.len() > 36 {
        occ_indices.sort_by(|&a, &b| occ_scores[b].total_cmp(&occ_scores[a]));
        occ_indices.truncate(32);
    }
    for &idx in &occ_indices {
        is_occ[idx] = true;
    }

    // Build joint [ink_lab, face_lab*0.4] 6D feature for occupied cells to separate Red vs Black
    // cleanly across both colored-ink skins and colored-disc skins.
    let mut red_ink_lab = [45.0f32, 48.0, 28.0];
    let mut black_ink_lab = [18.0f32, 0.0, 0.0];
    let mut red_face_lab = global_board_lab;
    let mut black_face_lab = global_board_lab;
    let mut is_red_occ = vec![false; occ_indices.len()];

    if occ_indices.len() >= 2 {
        let feats: Vec<[f32; 6]> = occ_indices
            .iter()
            .map(|&idx| {
                let s = &raw[idx];
                [
                    s.ink_lab[0],
                    s.ink_lab[1] * 1.6,
                    s.ink_lab[2] * 0.7,
                    s.face_lab[0] * 0.35,
                    s.face_lab[1] * 0.7,
                    s.face_lab[2] * 0.35,
                ]
            })
            .collect();

        // Deterministic seeds: max (a*_ink + 0.5*a*_face) vs min
        let mut seed_a = 0usize;
        let mut seed_b = 0usize;
        let mut max_warm = f32::NEG_INFINITY;
        let mut min_warm = f32::INFINITY;
        for (k, &idx) in occ_indices.iter().enumerate() {
            let warm = raw[idx].ink_lab[1] + 0.5 * raw[idx].face_lab[1] + 0.2 * raw[idx].ink_lab[2];
            if warm > max_warm {
                max_warm = warm;
                seed_a = k;
            }
            if warm < min_warm {
                min_warm = warm;
                seed_b = k;
            }
        }
        let mut ca = feats[seed_a];
        let mut cb = feats[seed_b];
        let mut assign = vec![0u8; feats.len()];
        for _ in 0..8 {
            for (k, f) in feats.iter().enumerate() {
                let da = dist6(*f, ca);
                let db = dist6(*f, cb);
                assign[k] = if da <= db { 0 } else { 1 };
            }
            let mut sa = [0.0f32; 6];
            let mut sb = [0.0f32; 6];
            let mut na = 0usize;
            let mut nb = 0usize;
            for (k, f) in feats.iter().enumerate() {
                if assign[k] == 0 {
                    for d in 0..6 {
                        sa[d] += f[d];
                    }
                    na += 1;
                } else {
                    for d in 0..6 {
                        sb[d] += f[d];
                    }
                    nb += 1;
                }
            }
            if na > 0 {
                for d in 0..6 {
                    ca[d] = sa[d] / na as f32;
                }
            }
            if nb > 0 {
                for d in 0..6 {
                    cb[d] = sb[d] / nb as f32;
                }
            }
        }
        // Cluster with higher redness a* (or warmer b* if tie) is Red
        let warm_a = ca[1] + ca[4] + 0.2 * ca[2];
        let warm_b = cb[1] + cb[4] + 0.2 * cb[2];
        let red_cluster = if warm_a >= warm_b { 0u8 } else { 1u8 };

        let mut r_inks = Vec::new();
        let mut b_inks = Vec::new();
        let mut r_faces = Vec::new();
        let mut b_faces = Vec::new();
        for (k, &idx) in occ_indices.iter().enumerate() {
            let red = assign[k] == red_cluster;
            is_red_occ[k] = red;
            if red {
                r_inks.push(raw[idx].ink_lab);
                r_faces.push(raw[idx].face_lab);
            } else {
                b_inks.push(raw[idx].ink_lab);
                b_faces.push(raw[idx].face_lab);
            }
        }
        if !r_inks.is_empty() {
            red_ink_lab = median_lab(&r_inks);
            red_face_lab = median_lab(&r_faces);
        }
        if !b_inks.is_empty() {
            black_ink_lab = median_lab(&b_inks);
            black_face_lab = median_lab(&b_faces);
        }
    }

    // Infer board orientation from vertical distribution of Red vs Black pieces in image coords
    let mut red_y_sum = 0.0f32;
    let mut red_n = 0u8;
    let mut blk_y_sum = 0.0f32;
    let mut blk_n = 0u8;
    for (k, &idx) in occ_indices.iter().enumerate() {
        let r_img = (idx / FILES as usize) as f32;
        if is_red_occ[k] {
            red_y_sum += r_img;
            red_n += 1;
        } else {
            blk_y_sum += r_img;
            blk_n += 1;
        }
    }
    let inferred_orientation = if red_n >= 2 && blk_n >= 2 {
        let red_avg = red_y_sum / red_n as f32;
        let blk_avg = blk_y_sum / blk_n as f32;
        if (red_avg - blk_avg).abs() >= 1.2 {
            Some(if red_avg > blk_avg {
                Orientation::RedBottom
            } else {
                Orientation::BlackBottom
            })
        } else {
            None
        }
    } else {
        None
    };

    let orient = inferred_orientation.unwrap_or(Orientation::RedBottom);
    let mut cells: [[CellSkinFeatures; 9]; 10] = std::array::from_fn(|_| {
        std::array::from_fn(|_| CellSkinFeatures {
            occupied_prob: 0.0,
            camp: CampHint::Empty,
            camp_conf: 1.0,
            face_lab: global_board_lab,
            ink_lab: global_board_lab,
            inner_stroke_energy: 0.0,
        })
    });

    for (k, &idx) in occ_indices.iter().enumerate() {
        let r_img = (idx / FILES as usize) as u8;
        let f_img = (idx % FILES as usize) as u8;
        let (rank, file) = match orient {
            Orientation::RedBottom => ((RANKS - 1 - r_img) as usize, f_img as usize),
            Orientation::BlackBottom => (r_img as usize, (FILES - 1 - f_img) as usize),
        };
        let s = &raw[idx];
        let camp = if is_red_occ[k] {
            CampHint::Red
        } else {
            CampHint::Black
        };
        let d_red = lab_dist(s.ink_lab, red_ink_lab) + 0.5 * lab_dist(s.face_lab, red_face_lab);
        let d_blk = lab_dist(s.ink_lab, black_ink_lab) + 0.5 * lab_dist(s.face_lab, black_face_lab);
        let sep = (d_red - d_blk).abs();
        let camp_conf = (0.55 + sep * 0.015).clamp(0.55, 0.99);
        let occ_prob = ((occ_scores[idx] - emp_med) / emp_mad.max(0.1) * 0.12).clamp(0.55, 0.99);
        cells[rank][file] = CellSkinFeatures {
            occupied_prob: occ_prob,
            camp,
            camp_conf,
            face_lab: s.face_lab,
            ink_lab: s.ink_lab,
            inner_stroke_energy: s.inner_stroke_energy,
        };
    }

    for i in 0..90 {
        if is_occ[i] {
            continue;
        }
        let r_img = (i / FILES as usize) as u8;
        let f_img = (i % FILES as usize) as u8;
        let (rank, file) = match orient {
            Orientation::RedBottom => ((RANKS - 1 - r_img) as usize, f_img as usize),
            Orientation::BlackBottom => (r_img as usize, (FILES - 1 - f_img) as usize),
        };
        let s = &raw[i];
        let occ_prob =
            ((occ_scores[i] - emp_med) / (occ_thresh - emp_med).max(0.1) * 0.45).clamp(0.01, 0.45);
        cells[rank][file] = CellSkinFeatures {
            occupied_prob: occ_prob,
            camp: CampHint::Empty,
            camp_conf: 1.0 - occ_prob,
            face_lab: s.face_lab,
            ink_lab: s.ink_lab,
            inner_stroke_energy: s.inner_stroke_energy,
        };
    }

    let fingerprint = compute_skin_fingerprint(
        global_board_lab,
        red_face_lab,
        black_face_lab,
        red_ink_lab,
        black_ink_lab,
    );

    SkinAnalysis {
        profile: SkinProfile {
            fingerprint,
            board_lab: global_board_lab,
            red_face_lab,
            black_face_lab,
            red_ink_lab,
            black_ink_lab,
        },
        cells,
        occupied_count: occ_indices.len().min(90) as u8,
        red_count: red_n,
        black_count: blk_n,
        inferred_orientation,
    }
}

/// Re-index `SkinAnalysis.cells` into `target_orient` if `inferred_orientation` differed.
pub fn reorient_skin_cells(
    analysis: &SkinAnalysis,
    target_orient: Orientation,
) -> [[CellSkinFeatures; 9]; 10] {
    let base_orient = analysis
        .inferred_orientation
        .unwrap_or(Orientation::RedBottom);
    if base_orient == target_orient {
        return analysis.cells.clone();
    }
    std::array::from_fn(|r| {
        std::array::from_fn(|f| {
            analysis.cells[(RANKS as usize) - 1 - r][(FILES as usize) - 1 - f].clone()
        })
    })
}

pub fn camp_distance_to_profile(
    ink_lab: [f32; 3],
    face_lab: [f32; 3],
    color: Color,
    profile: &SkinProfile,
) -> f32 {
    match color {
        Color::Red => {
            lab_dist(ink_lab, profile.red_ink_lab) + 0.5 * lab_dist(face_lab, profile.red_face_lab)
        }
        Color::Black => {
            lab_dist(ink_lab, profile.black_ink_lab)
                + 0.5 * lab_dist(face_lab, profile.black_face_lab)
        }
    }
}

fn compute_skin_fingerprint(
    board: [f32; 3],
    r_face: [f32; 3],
    b_face: [f32; 3],
    r_ink: [f32; 3],
    b_ink: [f32; 3],
) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for triple in [board, r_face, b_face, r_ink, b_ink] {
        for v in triple {
            // Coarse 8-unit quantization in Lab space so slight lighting jitter stays same skin
            let q = ((v + 128.0) / 8.0).round().clamp(0.0, 48.0) as u8;
            h ^= u64::from(q);
            h = h.wrapping_mul(0x100_0000_01b3);
        }
    }
    h
}

fn median_lab(items: &[[f32; 3]]) -> [f32; 3] {
    if items.is_empty() {
        return [50.0, 0.0, 0.0];
    }
    let mut l: Vec<f32> = items.iter().map(|c| c[0]).collect();
    let mut a: Vec<f32> = items.iter().map(|c| c[1]).collect();
    let mut b: Vec<f32> = items.iter().map(|c| c[2]).collect();
    l.sort_by(f32::total_cmp);
    a.sort_by(f32::total_cmp);
    b.sort_by(f32::total_cmp);
    let m = items.len() / 2;
    [l[m], a[m], b[m]]
}

fn std_dev(vals: &[f32]) -> f32 {
    if vals.is_empty() {
        return 0.0;
    }
    let mean = vals.iter().sum::<f32>() / vals.len() as f32;
    let var = vals
        .iter()
        .map(|&v| {
            let d = v - mean;
            d * d
        })
        .sum::<f32>()
        / vals.len() as f32;
    var.sqrt()
}

#[inline]
fn dist6(a: [f32; 6], b: [f32; 6]) -> f32 {
    let mut s = 0.0f32;
    for i in 0..6 {
        let d = a[i] - b[i];
        s += d * d;
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_profile(
        fp: u64,
        board_lab: [f32; 3],
        red_ink: [f32; 3],
        black_ink: [f32; 3],
    ) -> SkinProfile {
        SkinProfile {
            fingerprint: fp,
            board_lab,
            red_face_lab: [82.0, 2.0, 12.0],
            black_face_lab: [80.0, 1.0, 10.0],
            red_ink_lab: red_ink,
            black_ink_lab: black_ink,
        }
    }

    #[test]
    fn skin_compatibility_matches_fingerprint_or_close_lab_and_rejects_different_platform() {
        let a = sample_profile(100, [75.0, 8.0, 25.0], [45.0, 50.0, 30.0], [18.0, 0.0, 0.0]);
        let same_fp = sample_profile(100, [10.0, 0.0, 0.0], [0.0, 0.0, 0.0], [90.0, 0.0, 0.0]);
        assert!(a.is_compatible_with(&same_fp));

        let slight_lighting =
            sample_profile(101, [79.0, 9.0, 27.0], [47.0, 48.0, 29.0], [20.0, 1.0, 1.0]);
        assert!(a.is_compatible_with(&slight_lighting));

        let dark_wood = sample_profile(
            102,
            [40.0, 12.0, 35.0],
            [45.0, 50.0, 30.0],
            [18.0, 0.0, 0.0],
        );
        assert!(!a.is_compatible_with(&dark_wood));

        let green_red_mismatch = sample_profile(
            103,
            [75.0, 8.0, 25.0],
            [45.0, -30.0, 10.0],
            [18.0, 0.0, 0.0],
        );
        assert!(!a.is_compatible_with(&green_red_mismatch));
    }
}
