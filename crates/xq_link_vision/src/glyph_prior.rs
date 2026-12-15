use std::sync::OnceLock;

use xq_rules::{Color, Piece, PieceKind, Square, FILES, RANKS};

use crate::geometry::{BoardGeometry, Orientation};
use crate::image::RgbaFrame;
use crate::skin::{
    lab_dist, reorient_skin_cells, rgb_to_lab, CampHint, CellSkinFeatures, SkinAnalysis,
};
use crate::template::{CellClass, CellDist, TemplateStats};

const GLYPH_DIM: usize = 16;
const GLYPH_LEN: usize = GLYPH_DIM * GLYPH_DIM;

type Seg = (f32, f32, f32, f32);

struct ProtoBank {
    /// For each `(Color, PieceKind)` -> list of `16x16` normalized prototypes (0° & 180°).
    by_kind: [[Vec<[f32; GLYPH_LEN]>; 7]; 2],
}

fn kind_idx(k: PieceKind) -> usize {
    match k {
        PieceKind::King => 0,
        PieceKind::Advisor => 1,
        PieceKind::Elephant => 2,
        PieceKind::Knight => 3,
        PieceKind::Rook => 4,
        PieceKind::Cannon => 5,
        PieceKind::Pawn => 6,
    }
}

const ALL_KINDS: [PieceKind; 7] = [
    PieceKind::King,
    PieceKind::Advisor,
    PieceKind::Elephant,
    PieceKind::Knight,
    PieceKind::Rook,
    PieceKind::Cannon,
    PieceKind::Pawn,
];

fn rasterize_strokes(segs: &[Seg]) -> [f32; GLYPH_LEN] {
    let mut grid = [0.0f32; GLYPH_LEN];
    for &(x0, y0, x1, y1) in segs {
        let steps = 28;
        for s in 0..=steps {
            let t = s as f32 / steps as f32;
            let px = (x0 + (x1 - x0) * t) * (GLYPH_DIM as f32 - 1.0);
            let py = (y0 + (y1 - y0) * t) * (GLYPH_DIM as f32 - 1.0);
            for iy in 0..GLYPH_DIM {
                for ix in 0..GLYPH_DIM {
                    let dx = ix as f32 - px;
                    let dy = iy as f32 - py;
                    let d2 = dx * dx + dy * dy;
                    let w = (-d2 / 1.4).exp();
                    let idx = iy * GLYPH_DIM + ix;
                    if w > grid[idx] {
                        grid[idx] = w;
                    }
                }
            }
        }
    }
    normalize_vec(&mut grid);
    grid
}

fn rotate_180(src: &[f32; GLYPH_LEN]) -> [f32; GLYPH_LEN] {
    let mut out = [0.0f32; GLYPH_LEN];
    for i in 0..GLYPH_LEN {
        out[i] = src[GLYPH_LEN - 1 - i];
    }
    out
}

fn proto_bank() -> &'static ProtoBank {
    static BANK: OnceLock<ProtoBank> = OnceLock::new();
    BANK.get_or_init(|| {
        // Clean-room canonical stroke skeletons in [0.1..0.9]^2 normalized glyph box
        // covering simplified & traditional Chinese Xiangqi piece glyphs.
        let red_king_trad: &[Seg] = &[
            // 帥
            (0.22, 0.16, 0.22, 0.85),
            (0.14, 0.28, 0.36, 0.28),
            (0.14, 0.28, 0.14, 0.56),
            (0.36, 0.28, 0.36, 0.56),
            (0.14, 0.56, 0.36, 0.56),
            (0.14, 0.78, 0.38, 0.72),
            (0.48, 0.28, 0.88, 0.28),
            (0.48, 0.28, 0.48, 0.72),
            (0.88, 0.28, 0.88, 0.72),
            (0.68, 0.12, 0.68, 0.90),
        ];
        let red_king_simp: &[Seg] = &[
            // 帅
            (0.22, 0.22, 0.22, 0.70),
            (0.38, 0.16, 0.38, 0.84),
            (0.50, 0.28, 0.86, 0.28),
            (0.50, 0.28, 0.50, 0.72),
            (0.86, 0.28, 0.86, 0.72),
            (0.68, 0.12, 0.68, 0.90),
        ];
        let blk_king: &[Seg] = &[
            // 將 / 将
            (0.20, 0.16, 0.20, 0.86),
            (0.34, 0.16, 0.34, 0.86),
            (0.14, 0.36, 0.34, 0.30),
            (0.14, 0.62, 0.34, 0.56),
            (0.46, 0.22, 0.86, 0.16),
            (0.44, 0.46, 0.88, 0.46),
            (0.44, 0.64, 0.90, 0.64),
            (0.76, 0.48, 0.76, 0.88),
            (0.56, 0.72, 0.64, 0.78),
        ];
        let red_advisor: &[Seg] = &[
            // 仕
            (0.34, 0.14, 0.16, 0.48),
            (0.26, 0.36, 0.26, 0.88),
            (0.40, 0.46, 0.88, 0.46),
            (0.64, 0.16, 0.64, 0.84),
            (0.42, 0.84, 0.86, 0.84),
        ];
        let blk_advisor: &[Seg] = &[
            // 士
            (0.16, 0.44, 0.84, 0.44),
            (0.50, 0.14, 0.50, 0.84),
            (0.24, 0.84, 0.76, 0.84),
        ];
        let red_elephant: &[Seg] = &[
            // 相
            (0.14, 0.36, 0.46, 0.36),
            (0.32, 0.14, 0.32, 0.88),
            (0.32, 0.38, 0.14, 0.68),
            (0.32, 0.42, 0.46, 0.56),
            (0.52, 0.20, 0.86, 0.20),
            (0.52, 0.20, 0.52, 0.84),
            (0.86, 0.20, 0.86, 0.84),
            (0.52, 0.42, 0.86, 0.42),
            (0.52, 0.62, 0.86, 0.62),
            (0.52, 0.84, 0.86, 0.84),
        ];
        let blk_elephant: &[Seg] = &[
            // 象
            (0.42, 0.12, 0.26, 0.28),
            (0.42, 0.14, 0.66, 0.14),
            (0.22, 0.32, 0.78, 0.32),
            (0.22, 0.32, 0.22, 0.48),
            (0.78, 0.32, 0.78, 0.48),
            (0.22, 0.48, 0.78, 0.48),
            (0.50, 0.32, 0.50, 0.54),
            (0.48, 0.54, 0.20, 0.72),
            (0.48, 0.56, 0.54, 0.88),
            (0.50, 0.64, 0.22, 0.84),
            (0.54, 0.64, 0.86, 0.84),
        ];
        let knight_trad: &[Seg] = &[
            // 馬
            (0.24, 0.16, 0.76, 0.16),
            (0.24, 0.16, 0.24, 0.60),
            (0.50, 0.16, 0.50, 0.60),
            (0.24, 0.30, 0.72, 0.30),
            (0.24, 0.44, 0.72, 0.44),
            (0.24, 0.60, 0.82, 0.60),
            (0.82, 0.60, 0.78, 0.88),
            (0.20, 0.76, 0.24, 0.86),
            (0.36, 0.76, 0.38, 0.86),
            (0.52, 0.76, 0.54, 0.86),
            (0.66, 0.76, 0.68, 0.86),
        ];
        let knight_simp: &[Seg] = &[
            // 马
            (0.22, 0.18, 0.74, 0.18),
            (0.74, 0.18, 0.68, 0.50),
            (0.38, 0.20, 0.34, 0.52),
            (0.34, 0.52, 0.82, 0.52),
            (0.82, 0.52, 0.76, 0.88),
            (0.16, 0.70, 0.66, 0.70),
        ];
        let rook_trad: &[Seg] = &[
            // 車
            (0.18, 0.20, 0.82, 0.20),
            (0.22, 0.34, 0.78, 0.34),
            (0.22, 0.34, 0.22, 0.62),
            (0.78, 0.34, 0.78, 0.62),
            (0.22, 0.48, 0.78, 0.48),
            (0.22, 0.62, 0.78, 0.62),
            (0.16, 0.76, 0.84, 0.76),
            (0.50, 0.10, 0.50, 0.90),
        ];
        let rook_simp: &[Seg] = &[
            // 车
            (0.20, 0.22, 0.80, 0.22),
            (0.46, 0.22, 0.24, 0.56),
            (0.24, 0.56, 0.76, 0.56),
            (0.16, 0.72, 0.84, 0.72),
            (0.52, 0.12, 0.52, 0.90),
        ];
        let cannon_pao: &[Seg] = &[
            // 炮 (火 + 包)
            (0.28, 0.16, 0.28, 0.84),
            (0.16, 0.38, 0.22, 0.54),
            (0.40, 0.34, 0.32, 0.52),
            (0.28, 0.62, 0.42, 0.82),
            (0.56, 0.14, 0.46, 0.40),
            (0.54, 0.26, 0.84, 0.26),
            (0.84, 0.26, 0.80, 0.64),
            (0.50, 0.44, 0.72, 0.44),
            (0.50, 0.44, 0.50, 0.84),
            (0.50, 0.84, 0.88, 0.84),
        ];
        let cannon_stone: &[Seg] = &[
            // 砲 (石 + 包)
            (0.14, 0.24, 0.44, 0.24),
            (0.28, 0.24, 0.16, 0.62),
            (0.22, 0.50, 0.40, 0.50),
            (0.22, 0.50, 0.22, 0.78),
            (0.40, 0.50, 0.40, 0.78),
            (0.22, 0.78, 0.40, 0.78),
            (0.56, 0.14, 0.46, 0.40),
            (0.54, 0.26, 0.84, 0.26),
            (0.84, 0.26, 0.80, 0.64),
            (0.50, 0.44, 0.72, 0.44),
            (0.50, 0.44, 0.50, 0.84),
            (0.50, 0.84, 0.88, 0.84),
        ];
        let cannon_bao: &[Seg] = &[
            // 包
            (0.38, 0.14, 0.18, 0.44),
            (0.34, 0.26, 0.82, 0.26),
            (0.82, 0.26, 0.78, 0.68),
            (0.32, 0.46, 0.66, 0.46),
            (0.32, 0.46, 0.32, 0.84),
            (0.32, 0.84, 0.86, 0.84),
        ];
        let red_pawn: &[Seg] = &[
            // 兵
            (0.54, 0.14, 0.26, 0.26),
            (0.26, 0.26, 0.26, 0.64),
            (0.26, 0.44, 0.76, 0.44),
            (0.56, 0.44, 0.56, 0.64),
            (0.16, 0.64, 0.84, 0.64),
            (0.38, 0.70, 0.20, 0.88),
            (0.62, 0.70, 0.80, 0.88),
        ];
        let blk_pawn: &[Seg] = &[
            // 卒
            (0.50, 0.12, 0.50, 0.24),
            (0.18, 0.26, 0.82, 0.26),
            (0.34, 0.34, 0.20, 0.56),
            (0.30, 0.44, 0.44, 0.56),
            (0.68, 0.34, 0.56, 0.56),
            (0.64, 0.44, 0.80, 0.56),
            (0.16, 0.66, 0.84, 0.66),
            (0.50, 0.54, 0.50, 0.90),
        ];

        let build = |list: &[&[Seg]]| -> Vec<[f32; GLYPH_LEN]> {
            let mut out = Vec::with_capacity(list.len() * 2);
            for segs in list {
                let p = rasterize_strokes(segs);
                out.push(rotate_180(&p));
                out.push(p);
            }
            out
        };

        ProtoBank {
            by_kind: [
                [
                    build(&[red_king_trad, red_king_simp]),
                    build(&[red_advisor, blk_advisor]),
                    build(&[red_elephant]),
                    build(&[knight_trad, knight_simp]),
                    build(&[rook_trad, rook_simp]),
                    build(&[cannon_pao, cannon_stone, cannon_bao]),
                    build(&[red_pawn]),
                ],
                [
                    build(&[blk_king]),
                    build(&[blk_advisor, red_advisor]),
                    build(&[blk_elephant]),
                    build(&[knight_trad, knight_simp]),
                    build(&[rook_trad, rook_simp]),
                    build(&[cannon_pao, cannon_stone, cannon_bao]),
                    build(&[blk_pawn]),
                ],
            ],
        }
    })
}

/// Extract normalized `16x16` ink bitmap from the inner `r <= 0.26 * pitch` disc (immune to outer halos).
pub fn extract_inner_ink_glyph(
    frame: &RgbaFrame,
    geom: &BoardGeometry,
    cx: f64,
    cy: f64,
    face_lab: [f32; 3],
) -> Option<[f32; GLYPH_LEN]> {
    const SAMPLE_N: usize = 20;
    let rx = (geom.cell_pitch_x * 0.27).max(3.5);
    let ry = (geom.cell_pitch_y * 0.27).max(3.5);
    let mut raw = [0.0f32; SAMPLE_N * SAMPLE_N];
    let mut max_d = 0.0f32;

    for py in 0..SAMPLE_N {
        let ny = (py as f64 + 0.5) / SAMPLE_N as f64 * 2.0 - 1.0;
        let sy = cy + ny * ry;
        for px in 0..SAMPLE_N {
            let nx = (px as f64 + 0.5) / SAMPLE_N as f64 * 2.0 - 1.0;
            if nx * nx + ny * ny > 1.0 {
                continue;
            }
            let sx = cx + nx * rx;
            let rgba = frame.bilinear_sample_rgba(sx, sy);
            let lab = rgb_to_lab(rgba[0] / 255.0, rgba[1] / 255.0, rgba[2] / 255.0);
            let d = lab_dist(lab, face_lab);
            raw[py * SAMPLE_N + px] = d;
            if d > max_d {
                max_d = d;
            }
        }
    }
    if max_d < 8.0 {
        return None;
    }

    let thresh = max_d * 0.42;
    let mut min_x = SAMPLE_N;
    let mut max_x = 0usize;
    let mut min_y = SAMPLE_N;
    let mut max_y = 0usize;
    for y in 0..SAMPLE_N {
        for x in 0..SAMPLE_N {
            if raw[y * SAMPLE_N + x] >= thresh {
                min_x = min_x.min(x);
                max_x = max_x.max(x);
                min_y = min_y.min(y);
                max_y = max_y.max(y);
            }
        }
    }
    if max_x <= min_x || max_y <= min_y {
        return None;
    }

    let bw = (max_x - min_x + 1) as f32;
    let bh = (max_y - min_y + 1) as f32;
    let mut out = [0.0f32; GLYPH_LEN];
    for gy in 0..GLYPH_DIM {
        let sy = min_y as f32 + (gy as f32 + 0.5) / GLYPH_DIM as f32 * bh - 0.5;
        let y0 = (sy.floor().max(0.0) as usize).min(SAMPLE_N - 1);
        let y1 = (y0 + 1).min(SAMPLE_N - 1);
        let wy = (sy - y0 as f32).clamp(0.0, 1.0);
        for gx in 0..GLYPH_DIM {
            let sx = min_x as f32 + (gx as f32 + 0.5) / GLYPH_DIM as f32 * bw - 0.5;
            let x0 = (sx.floor().max(0.0) as usize).min(SAMPLE_N - 1);
            let x1 = (x0 + 1).min(SAMPLE_N - 1);
            let wx = (sx - x0 as f32).clamp(0.0, 1.0);
            let v00 = (raw[y0 * SAMPLE_N + x0] / max_d).clamp(0.0, 1.0);
            let v10 = (raw[y0 * SAMPLE_N + x1] / max_d).clamp(0.0, 1.0);
            let v01 = (raw[y1 * SAMPLE_N + x0] / max_d).clamp(0.0, 1.0);
            let v11 = (raw[y1 * SAMPLE_N + x1] / max_d).clamp(0.0, 1.0);
            let top = v00 * (1.0 - wx) + v10 * wx;
            let bot = v01 * (1.0 - wx) + v11 * wx;
            out[gy * GLYPH_DIM + gx] = top * (1.0 - wy) + bot * wy;
        }
    }
    normalize_vec(&mut out);
    Some(out)
}

/// Zero-shot Stage C classifier combining Stage B camp separation, multi-style Chinese glyph
/// prototypes, positional legality masks, and piece-quota assignment.
pub fn solve_zero_shot_cells(
    frame: &RgbaFrame,
    geom: &BoardGeometry,
    orientation: Orientation,
    skin: &SkinAnalysis,
) -> ([[CellDist; 9]; 10], TemplateStats) {
    let bank = proto_bank();
    let reoriented: [[CellSkinFeatures; 9]; 10] = reorient_skin_cells(skin, orientation);

    let mut raw_scores = [[[-4.0f32; 15]; 9]; 10];
    let mut glyph_cache: Vec<Option<[f32; GLYPH_LEN]>> = vec![None; 90];

    for rank in 0..RANKS {
        for file in 0..FILES {
            let r = rank as usize;
            let f = file as usize;
            let feat = &reoriented[r][f];
            let sq = Square::new(file, rank).expect("valid square");

            if feat.camp == CampHint::Empty {
                let empty_logit = (2.4 + (0.5 - feat.occupied_prob) * 3.0).clamp(0.8, 4.2);
                raw_scores[r][f][CellClass::Empty.index()] = empty_logit;
                continue;
            }

            let color = match feat.camp {
                CampHint::Red => Color::Red,
                CampHint::Black => Color::Black,
                CampHint::Empty => unreachable!(),
            };
            let color_i = if color == Color::Red { 0 } else { 1 };
            let glyph = geom
                .square_to_image(sq, orientation)
                .and_then(|(cx, cy)| extract_inner_ink_glyph(frame, geom, cx, cy, feat.face_lab));
            glyph_cache[r * 9 + f] = glyph;

            raw_scores[r][f][CellClass::Empty.index()] = -3.0;

            for &kind in &ALL_KINDS {
                let cls = CellClass::from_piece(Some(Piece { color, kind }));
                if !is_piece_square_legal(color, kind, sq) {
                    raw_scores[r][f][cls.index()] = -12.0;
                    continue;
                }
                let mut proto_sim = 0.0f32;
                if let Some(ref g) = glyph {
                    let mut best = -1.0f32;
                    for p in &bank.by_kind[color_i][kind_idx(kind)] {
                        let z = dot_unit(g, p);
                        if z > best {
                            best = z;
                        }
                    }
                    proto_sim = best;
                }
                // Mild positional prior when a piece sits on a strongly characteristic square
                let pos_prior = match kind {
                    PieceKind::King if sq.file == 4 && (sq.rank == 0 || sq.rank == 9) => 0.35,
                    PieceKind::Advisor => 0.25,
                    PieceKind::Elephant => 0.25,
                    _ => 0.0,
                };
                raw_scores[r][f][cls.index()] = proto_sim * 3.2 + pos_prior;
            }

            // Cross-camp mild fallback probability in case camp clustering was borderline
            let other_color = color.opposite();
            let other_penalty = (feat.camp_conf - 0.5) * 4.0 + 1.2;
            for &kind in &ALL_KINDS {
                let cls = CellClass::from_piece(Some(Piece {
                    color: other_color,
                    kind,
                }));
                if is_piece_square_legal(other_color, kind, sq) {
                    raw_scores[r][f][cls.index()] = -other_penalty;
                } else {
                    raw_scores[r][f][cls.index()] = -12.0;
                }
            }
        }
    }

    // Quota-aware refinement per camp: enforce `[1, 2, 2, 2, 2, 2, 5]` limits by assigning
    // high-confidence cells first and boosting twin glyphs via self-similarity.
    for color in [Color::Red, Color::Black] {
        let mut quotas = [1u8, 2, 2, 2, 2, 2, 5];
        let expected_camp = if color == Color::Red {
            CampHint::Red
        } else {
            CampHint::Black
        };
        let mut occ_cells: Vec<(usize, usize)> = Vec::new();
        for (r, row) in reoriented.iter().enumerate() {
            for (f, cell) in row.iter().enumerate() {
                if cell.camp == expected_camp {
                    occ_cells.push((r, f));
                }
            }
        }

        // Order by legal-domain tightness (King/Advisor/Elephant slots first) + best-vs-2nd margin
        occ_cells.sort_by(|&(r1, f1), &(r2, f2)| {
            let m1 = top2_margin_for_color(&raw_scores[r1][f1], color);
            let m2 = top2_margin_for_color(&raw_scores[r2][f2], color);
            m2.total_cmp(&m1)
        });

        let mut assigned_glyphs: [(usize, [f32; GLYPH_LEN]); 7] =
            std::array::from_fn(|_| (0, [0.0f32; GLYPH_LEN]));

        for (r, f) in occ_cells {
            let mut best_k: Option<PieceKind> = None;
            let mut best_s = f32::NEG_INFINITY;
            for &kind in &ALL_KINDS {
                let ki = kind_idx(kind);
                if quotas[ki] == 0 {
                    continue;
                }
                let cls = CellClass::from_piece(Some(Piece { color, kind }));
                let mut s = raw_scores[r][f][cls.index()];
                if s <= -10.0 {
                    continue;
                }
                if assigned_glyphs[ki].0 > 0 {
                    if let Some(ref g) = glyph_cache[r * 9 + f] {
                        let twin_sim = dot_unit(g, &assigned_glyphs[ki].1);
                        s += twin_sim * 1.4;
                    }
                }
                if s > best_s {
                    best_s = s;
                    best_k = Some(kind);
                }
            }
            if let Some(kind) = best_k {
                let ki = kind_idx(kind);
                quotas[ki] -= 1;
                let cls = CellClass::from_piece(Some(Piece { color, kind }));
                // Mildly reinforce winning legal assignment while suppressing exhausted quotas
                raw_scores[r][f][cls.index()] = raw_scores[r][f][cls.index()].max(best_s) + 0.6;
                if let Some(ref g) = glyph_cache[r * 9 + f] {
                    if assigned_glyphs[ki].0 == 0 {
                        assigned_glyphs[ki] = (1, *g);
                    }
                }
                for &other_k in &ALL_KINDS {
                    if quotas[kind_idx(other_k)] == 0 && other_k != kind {
                        let ocls = CellClass::from_piece(Some(Piece {
                            color,
                            kind: other_k,
                        }));
                        raw_scores[r][f][ocls.index()] -= 2.5;
                    }
                }
            }
        }
    }

    let mut cells = [[CellDist::uniform(); 9]; 10];
    let mut sum_conf = 0.0f32;
    let mut min_conf = 1.0f32;
    for r in 0..RANKS as usize {
        for f in 0..FILES as usize {
            let dist = CellDist::from_scores(&raw_scores[r][f], 1.0);
            let (_, p) = dist.argmax();
            sum_conf += p;
            if p < min_conf {
                min_conf = p;
            }
            cells[r][f] = dist;
        }
    }

    (
        cells,
        TemplateStats {
            mean_confidence: sum_conf / 90.0,
            min_confidence: min_conf,
        },
    )
}

fn top2_margin_for_color(scores: &[f32; 15], color: Color) -> f32 {
    let mut a = f32::NEG_INFINITY;
    let mut b = f32::NEG_INFINITY;
    let mut legal_cnt = 0;
    for &k in &ALL_KINDS {
        let s = scores[CellClass::from_piece(Some(Piece { color, kind: k })).index()];
        if s > -10.0 {
            legal_cnt += 1;
        }
        if s > a {
            b = a;
            a = s;
        } else if s > b {
            b = s;
        }
    }
    let domain_bonus = (7 - legal_cnt).max(0) as f32 * 0.6;
    (a - b).max(0.0) + domain_bonus
}

fn is_piece_square_legal(color: Color, kind: PieceKind, sq: Square) -> bool {
    match kind {
        PieceKind::King => match color {
            Color::Red => (3..=5).contains(&sq.file) && sq.rank <= 2,
            Color::Black => (3..=5).contains(&sq.file) && sq.rank >= 7,
        },
        PieceKind::Advisor => match color {
            Color::Red => {
                matches!(
                    (sq.file, sq.rank),
                    (3, 0) | (5, 0) | (4, 1) | (3, 2) | (5, 2)
                )
            }
            Color::Black => {
                matches!(
                    (sq.file, sq.rank),
                    (3, 9) | (5, 9) | (4, 8) | (3, 7) | (5, 7)
                )
            }
        },
        PieceKind::Elephant => match color {
            Color::Red => {
                matches!(
                    (sq.file, sq.rank),
                    (2, 0) | (6, 0) | (0, 2) | (4, 2) | (8, 2) | (2, 4) | (6, 4)
                )
            }
            Color::Black => {
                matches!(
                    (sq.file, sq.rank),
                    (2, 9) | (6, 9) | (0, 7) | (4, 7) | (8, 7) | (2, 5) | (6, 5)
                )
            }
        },
        PieceKind::Pawn => match color {
            Color::Red => {
                sq.rank >= 5
                    || ((sq.rank == 3 || sq.rank == 4) && matches!(sq.file, 0 | 2 | 4 | 6 | 8))
            }
            Color::Black => {
                sq.rank <= 4
                    || ((sq.rank == 5 || sq.rank == 6) && matches!(sq.file, 0 | 2 | 4 | 6 | 8))
            }
        },
        PieceKind::Rook | PieceKind::Knight | PieceKind::Cannon => true,
    }
}

fn normalize_vec(v: &mut [f32; GLYPH_LEN]) {
    let mean = v.iter().sum::<f32>() / GLYPH_LEN as f32;
    let mut norm2 = 0.0f32;
    for x in v.iter_mut() {
        *x -= mean;
        norm2 += *x * *x;
    }
    let inv = if norm2 > 1e-6 {
        1.0 / norm2.sqrt()
    } else {
        0.0
    };
    for x in v.iter_mut() {
        *x *= inv;
    }
}

#[inline]
fn dot_unit(a: &[f32; GLYPH_LEN], b: &[f32; GLYPH_LEN]) -> f32 {
    let mut s = 0.0f32;
    for i in 0..GLYPH_LEN {
        s += a[i] * b[i];
    }
    s
}
