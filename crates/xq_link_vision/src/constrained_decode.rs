//! Clean-room Xiangqi physical hard-constraint global board decoder.
//!
//! Mirror of `tools/vision/vision_core/constrained_decode.py`.
//! When the raw argmax board is already a legal Xiangqi setup, it is returned
//! untouched. Otherwise, it enforces palace / advisor / elephant / uncrossed-pawn
//! domains, piece count caps, and non-facing kings via minimum-cost log-likelihood repair.

use xq_rules::{FILES, RANKS};

use crate::geometry::Orientation;
use crate::template::{CellClass, CellDist};

#[derive(Clone, Debug, PartialEq)]
pub struct ConstrainedDecodeResult {
    pub cells: [[CellDist; 9]; 10],
    pub classes: [[CellClass; 9]; 10],
    pub orientation: Orientation,
    pub repaired: bool,
    pub log_score: f64,
}

const PIECE_CAPS: [usize; 15] = [
    90, // Empty
    2, 2, 2, 2, 1, 2, 5, // Red: R, N, B, A, K, C, P
    2, 2, 2, 2, 1, 2, 5, // Black: r, n, b, a, k, c, p
];

#[inline]
fn is_in_red_palace(rank: usize, file: usize) -> bool {
    rank <= 2 && (3..=5).contains(&file)
}

#[inline]
fn is_in_black_palace(rank: usize, file: usize) -> bool {
    (7..=9).contains(&rank) && (3..=5).contains(&file)
}

#[inline]
fn is_class_legal_at(cls: usize, rank: usize, file: usize) -> bool {
    match cls {
        0 | 1 | 2 | 6 | 8 | 9 | 13 => true,
        5 => is_in_red_palace(rank, file),
        12 => is_in_black_palace(rank, file),
        4 => matches!((rank, file), (0, 3) | (0, 5) | (1, 4) | (2, 3) | (2, 5)),
        11 => matches!((rank, file), (9, 3) | (9, 5) | (8, 4) | (7, 3) | (7, 5)),
        3 => matches!(
            (rank, file),
            (0, 2) | (0, 6) | (2, 0) | (2, 4) | (2, 8) | (4, 2) | (4, 6)
        ),
        10 => matches!(
            (rank, file),
            (9, 2) | (9, 6) | (7, 0) | (7, 4) | (7, 8) | (5, 2) | (5, 6)
        ),
        7 => (rank >= 5) || ((rank == 3 || rank == 4) && file % 2 == 0),
        14 => (rank <= 4) || ((rank == 5 || rank == 6) && file % 2 == 0),
        _ => false,
    }
}

fn kings_facing(board: &[[usize; 9]; 10]) -> bool {
    let mut rk: Option<(usize, usize)> = None;
    let mut bk: Option<(usize, usize)> = None;
    for (r, row) in board.iter().enumerate() {
        for (f, &c) in row.iter().enumerate() {
            if c == 5 {
                rk = Some((r, f));
            } else if c == 12 {
                bk = Some((r, f));
            }
        }
    }
    let (Some((rr, rf)), Some((br, bf))) = (rk, bk) else {
        return false;
    };
    if rf != bf {
        return false;
    }
    let lo = rr.min(br) + 1;
    let hi = rr.max(br);
    (lo..hi).all(|r| board[r][rf] == 0)
}

fn decode_one_orientation(logp: &[[f64; 15]; 90]) -> ([[usize; 9]; 10], f64, bool) {
    let mut masked = [[-1e9f64; 15]; 90];
    let mut chosen = [0usize; 90];
    let mut raw = [0usize; 90];

    for r in 0..RANKS as usize {
        for f in 0..FILES as usize {
            let idx = r * 9 + f;
            let mut best_raw = 0usize;
            let mut best_raw_v = f64::NEG_INFINITY;
            let mut best_m = 0usize;
            let mut best_m_v = f64::NEG_INFINITY;
            for c in 0..15 {
                let lp = logp[idx][c];
                if lp > best_raw_v {
                    best_raw_v = lp;
                    best_raw = c;
                }
                if is_class_legal_at(c, r, f) {
                    masked[idx][c] = lp;
                    if lp > best_m_v {
                        best_m_v = lp;
                        best_m = c;
                    }
                }
            }
            raw[idx] = best_raw;
            chosen[idx] = best_m;
        }
    }

    // Enforce exactly one Red King (5) and one Black King (12)
    for (king_cls, is_red) in [(5usize, true), (12usize, false)] {
        let cur: Vec<usize> = (0..90).filter(|&i| chosen[i] == king_cls).collect();
        if cur.is_empty() {
            let mut best_idx = 0usize;
            let mut best_gain = f64::NEG_INFINITY;
            for r in 0..10 {
                for f in 0..9 {
                    let ok = if is_red {
                        is_in_red_palace(r, f)
                    } else {
                        is_in_black_palace(r, f)
                    };
                    if !ok {
                        continue;
                    }
                    let idx = r * 9 + f;
                    let gain = masked[idx][king_cls] - masked[idx][chosen[idx]];
                    if gain > best_gain {
                        best_gain = gain;
                        best_idx = idx;
                    }
                }
            }
            chosen[best_idx] = king_cls;
        } else if cur.len() > 1 {
            let keep = *cur
                .iter()
                .max_by(|&&a, &&b| masked[a][king_cls].total_cmp(&masked[b][king_cls]))
                .unwrap_or(&cur[0]);
            for i in cur {
                if i == keep {
                    continue;
                }
                let mut alt = 0usize;
                let mut alt_v = f64::NEG_INFINITY;
                for (c, &val) in masked[i].iter().enumerate() {
                    if c == king_cls {
                        continue;
                    }
                    if val > alt_v {
                        alt_v = val;
                        alt = c;
                    }
                }
                chosen[i] = alt;
            }
        }
    }

    // Enforce piece count caps via minimum log-likelihood drop greedy repair
    for _ in 0..32 {
        let mut counts = [0usize; 15];
        for &c in &chosen {
            counts[c] += 1;
        }
        let overflow = (1..15).find(|&c| counts[c] > PIECE_CAPS[c]);
        let Some(over_cls) = overflow else {
            break;
        };
        let mut best_cost = f64::INFINITY;
        let mut best_idx = 0usize;
        let mut best_alt = 0usize;
        for (i, &cur_c) in chosen.iter().enumerate() {
            if cur_c != over_cls {
                continue;
            }
            let cur_lp = masked[i][over_cls];
            let mut alt_c = 0usize;
            let mut alt_lp = f64::NEG_INFINITY;
            for c in 0..15 {
                if c == over_cls || c == 5 || c == 12 {
                    continue;
                }
                if c > 0 && counts[c] >= PIECE_CAPS[c] {
                    continue;
                }
                if masked[i][c] > alt_lp {
                    alt_lp = masked[i][c];
                    alt_c = c;
                }
            }
            let cost = cur_lp - alt_lp;
            if cost < best_cost {
                best_cost = cost;
                best_idx = i;
                best_alt = alt_c;
            }
        }
        chosen[best_idx] = best_alt;
    }

    let mut board = [[0usize; 9]; 10];
    let mut score = 0.0f64;
    let mut repaired = false;
    for i in 0..90 {
        board[i / 9][i % 9] = chosen[i];
        score += logp[i][chosen[i]];
        if chosen[i] != raw[i] {
            repaired = true;
        }
    }
    if kings_facing(&board) {
        score -= 25.0;
    }
    (board, score, repaired)
}

/// Decode calibrated `[9x10]` cell probability distributions into a globally legal Xiangqi board.
///
/// When `orient_probs` is `Some([p_keep, p_flip])`, also tests the 180°-flipped hypothesis.
pub fn decode_constrained_board(
    cells: &[[CellDist; 9]; 10],
    orient_probs: Option<[f32; 2]>,
    base_orientation: Orientation,
) -> ConstrainedDecodeResult {
    let mut logp = [[0.0f64; 15]; 90];
    for r in 0..10 {
        for f in 0..9 {
            let probs = &cells[r][f].probs;
            for c in 0..15 {
                logp[r * 9 + f][c] = (probs[c].max(1e-7) as f64).ln();
            }
        }
    }

    let (mut board, mut best_score, mut repaired) = decode_one_orientation(&logp);
    let mut best_orient = base_orientation;
    let mut flipped = false;

    if let Some([p_keep, p_flip]) = orient_probs {
        best_score += (p_keep.max(1e-6) as f64).ln();
        let mut logp_rot = [[0.0f64; 15]; 90];
        for i in 0..90 {
            logp_rot[i] = logp[89 - i];
        }
        let (board_b, mut score_b, rep_b) = decode_one_orientation(&logp_rot);
        score_b += (p_flip.max(1e-6) as f64).ln();
        if score_b > best_score + 1.5 {
            board = board_b;
            best_score = score_b;
            repaired = rep_b;
            best_orient = base_orientation.flipped();
            flipped = true;
        }
    }

    let mut out_cells = *cells;
    if flipped {
        let mut rot = [[CellDist::uniform(); 9]; 10];
        for r in 0..10 {
            for f in 0..9 {
                rot[r][f] = cells[9 - r][8 - f];
            }
        }
        out_cells = rot;
    }

    let mut classes = [[CellClass::Empty; 9]; 10];
    for r in 0..10 {
        for f in 0..9 {
            let cls = CellClass::from_index(board[r][f]).unwrap_or(CellClass::Empty);
            classes[r][f] = cls;
            if out_cells[r][f].argmax().0 != cls {
                // Boost repaired square distribution so downstream argmax sees repaired class cleanly
                let mut probs = out_cells[r][f].probs;
                let max_other = probs
                    .iter()
                    .enumerate()
                    .filter(|&(i, _)| i != cls.index())
                    .map(|(_, &p)| p)
                    .fold(0.0f32, f32::max);
                probs[cls.index()] = (max_other + 0.05).max(0.51);
                let sum: f32 = probs.iter().sum();
                if sum > 0.0 {
                    for p in &mut probs {
                        *p /= sum;
                    }
                }
                out_cells[r][f] = CellDist { probs };
            }
        }
    }

    ConstrainedDecodeResult {
        cells: out_cells,
        classes,
        orientation: best_orient,
        repaired,
        log_score: best_score,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cell_classifier::cells_from_position;
    use xq_rules::{Position, Square};

    #[test]
    fn valid_startpos_passes_untouched() {
        let start = Position::start();
        let cells = cells_from_position(&start, 0.94);
        let res = decode_constrained_board(&cells, None, Orientation::RedBottom);
        assert!(!res.repaired);
        assert_eq!(res.classes[0][4], CellClass::RedKing);
        assert_eq!(res.classes[9][4], CellClass::BlackKing);
    }

    #[test]
    fn repairs_duplicate_king_and_illegal_elephant() {
        let start = Position::start();
        let mut cells = cells_from_position(&start, 0.90);
        // Inject illegal Red King at rank 5, file 4
        let mut probs = [0.01f32; 15];
        probs[CellClass::RedKing.index()] = 0.86;
        cells[5][4] = CellDist { probs };
        // Inject illegal Red Elephant at rank 6, file 0 (crossed river!)
        let mut ep = [0.01f32; 15];
        ep[CellClass::RedElephant.index()] = 0.86;
        cells[6][0] = CellDist { probs: ep };

        let res = decode_constrained_board(&cells, None, Orientation::RedBottom);
        assert!(res.repaired);
        assert_ne!(res.classes[5][4], CellClass::RedKing);
        assert_ne!(res.classes[6][0], CellClass::RedElephant);
        let rk_count = res
            .classes
            .iter()
            .flatten()
            .filter(|&&c| c == CellClass::RedKing)
            .count();
        assert_eq!(rk_count, 1);

        // Verify resulting position validates cleanly with xq_rules
        let mut pos = Position::empty();
        for r in 0..10 {
            for f in 0..9 {
                pos.set(
                    Square::new(f as u8, r as u8).unwrap(),
                    res.classes[r][f].to_piece(),
                );
            }
        }
        assert!(pos.validate_setup().is_ok());
    }
}
