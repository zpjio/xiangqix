//! Built-in clean-room Xiangqi opening book (ply 0..=4 classical mainlines).
//!
//! Used as an offline fallback in [`crate::BookChain`] after user-supplied
//! `.xqbook.sqlite` files and the optional cloud book, so AutoPlay never
//! degenerates into a single deterministic ply-0 engine move when offline or
//! when the cloud book times out.

use std::collections::HashMap;
use std::sync::OnceLock;

use xq_rules::{Color, Move, Position, Square, FILES};

use crate::BookCandidate;

#[derive(Clone, Copy)]
struct BuiltinLine {
    score: i32,
    weight: f64,
    moves: &'static [&'static str],
}

/// Curated classical opening lines (`Position::start()`, ply 0..=4).
/// Weights on ply 0 reflect classical tournament prevalence across distinct
/// opening systems (中炮 / 仙人指路 / 飞相局 / 起马局 / 过宫炮 / 仕角炮).
const BUILTIN_LINES: &[BuiltinLine] = &[
    // ==================== 1. 中炮局 (h2e2 / 炮二平五) ====================
    // vs 屏风马 (h9g7)
    BuiltinLine {
        score: 15,
        weight: 9.0,
        moves: &["h2e2", "h9g7", "h0g2", "i9h9", "i0h0"],
    },
    BuiltinLine {
        score: 15,
        weight: 8.0,
        moves: &["h2e2", "h9g7", "h0g2", "b9c7", "i0h0", "g6g5"],
    },
    BuiltinLine {
        score: 15,
        weight: 6.0,
        moves: &["h2e2", "h9g7", "b0c2", "b9c7", "c3c4"],
    },
    BuiltinLine {
        score: 14,
        weight: 4.0,
        moves: &["h2e2", "h9g7", "c3c4", "g6g5", "h0g2"],
    },
    // vs 顺手炮 (h7e7)
    BuiltinLine {
        score: 15,
        weight: 3.0,
        moves: &["h2e2", "h7e7", "h0g2", "h9g7", "i0h0"],
    },
    BuiltinLine {
        score: 14,
        weight: 2.0,
        moves: &["h2e2", "h7e7", "h0g2", "i9i8", "i0h0"],
    },
    // vs 反宫马 / 单提马 / 列手炮
    BuiltinLine {
        score: 15,
        weight: 2.0,
        moves: &["h2e2", "b9c7", "h0g2", "h7f7", "c3c4"],
    },
    BuiltinLine {
        score: 14,
        weight: 1.5,
        moves: &["h2e2", "b9c7", "h0g2", "h9i7", "i0h0"],
    },
    BuiltinLine {
        score: 14,
        weight: 1.5,
        moves: &["h2e2", "b7e7", "h0g2", "b9c7", "i0h0"],
    },
    // ==================== 2. 仙人指路 (c3c4 / 兵七进一) ====================
    BuiltinLine {
        score: 14,
        weight: 7.0,
        moves: &["c3c4", "b7c7", "h2e2", "h9g7", "h0g2"],
    },
    BuiltinLine {
        score: 14,
        weight: 5.0,
        moves: &["c3c4", "b7c7", "g0e2", "h9g7", "b0c2"],
    },
    BuiltinLine {
        score: 13,
        weight: 4.5,
        moves: &["c3c4", "g6g5", "h2e2", "b9c7", "h0g2"],
    },
    BuiltinLine {
        score: 13,
        weight: 3.5,
        moves: &["c3c4", "h9g7", "h2e2", "b9c7", "h0g2"],
    },
    BuiltinLine {
        score: 13,
        weight: 2.5,
        moves: &["c3c4", "c9e7", "h2e2", "h9g7", "h0g2"],
    },
    // ==================== 3. 飞相局 (g0e2 / 相三进五) ====================
    BuiltinLine {
        score: 12,
        weight: 6.0,
        moves: &["g0e2", "b7e7", "h0g2", "b9c7", "i0h0"],
    },
    BuiltinLine {
        score: 12,
        weight: 5.0,
        moves: &["g0e2", "h7d7", "h0g2", "h9g7", "c3c4"],
    },
    BuiltinLine {
        score: 12,
        weight: 4.0,
        moves: &["g0e2", "g6g5", "h0g2", "b9c7", "c3c4"],
    },
    BuiltinLine {
        score: 11,
        weight: 3.0,
        moves: &["g0e2", "h7f7", "b0c2", "h9g7", "a0b0"],
    },
    // ==================== 4. 起马局 (h0g2 / 马二进三) ====================
    BuiltinLine {
        score: 12,
        weight: 5.0,
        moves: &["h0g2", "g6g5", "b2e2", "h9g7", "c3c4"],
    },
    BuiltinLine {
        score: 12,
        weight: 4.0,
        moves: &["h0g2", "b7e7", "b0c2", "b9c7", "c0e2"],
    },
    BuiltinLine {
        score: 11,
        weight: 3.0,
        moves: &["h0g2", "b7c7", "b2e2", "h9g7", "i0h0"],
    },
    BuiltinLine {
        score: 11,
        weight: 2.0,
        moves: &["h0g2", "c9e7", "c3c4", "b9c7", "b2e2"],
    },
    // ==================== 5. 过宫炮 (h2d2 / 炮二平六) ====================
    BuiltinLine {
        score: 10,
        weight: 3.5,
        moves: &["h2d2", "h9g7", "h0g2", "i9h9", "c3c4"],
    },
    BuiltinLine {
        score: 10,
        weight: 2.0,
        moves: &["h2d2", "h7e7", "h0g2", "h9g7", "f0e1"],
    },
    BuiltinLine {
        score: 10,
        weight: 1.5,
        moves: &["h2d2", "g6g5", "h0g2", "h9g7", "i0h0"],
    },
    // ==================== 6. 仕角炮 (h2f2 / 炮二平四) ====================
    BuiltinLine {
        score: 8,
        weight: 2.0,
        moves: &["h2f2", "h9g7", "h0g2", "c6c5", "i0h0"],
    },
    BuiltinLine {
        score: 8,
        weight: 1.0,
        moves: &["h2f2", "b7e7", "h0g2", "h9g7", "g0e2"],
    },
];

#[derive(Clone, Debug)]
struct StoredMove {
    uci: String,
    score_sum: i64,
    count: u32,
    weight: f64,
}

type BuiltinMap = HashMap<(u64, u8), Vec<StoredMove>>;

static BUILTIN_BOOK: OnceLock<BuiltinMap> = OnceLock::new();

fn side_code(color: Color) -> u8 {
    match color {
        Color::Red => 0,
        Color::Black => 1,
    }
}

pub(crate) fn mirror_move_lr(mv: Move) -> Move {
    Move {
        from: Square::new(FILES - 1 - mv.from.file, mv.from.rank).expect("valid"),
        to: Square::new(FILES - 1 - mv.to.file, mv.to.rank).expect("valid"),
    }
}

fn canonical_key_and_move(pos: &Position, mv: Move) -> (u64, Move) {
    let (exact, mirror, _) = pos.canonical_zobrist();
    if exact <= mirror {
        (exact, mv)
    } else {
        (mirror, mirror_move_lr(mv))
    }
}

fn build_index() -> BuiltinMap {
    let mut map: BuiltinMap = HashMap::new();
    for line in BUILTIN_LINES {
        let mut pos = Position::start();
        for uci in line.moves {
            let mv = Move::from_uci(uci)
                .unwrap_or_else(|| panic!("invalid UCI move in built-in opening book: {uci}"));
            let (canon, norm_mv) = canonical_key_and_move(&pos, mv);
            let norm_uci = norm_mv.to_uci();
            let list = map.entry((canon, side_code(pos.side_to_move))).or_default();
            if let Some(existing) = list.iter_mut().find(|e| e.uci == norm_uci) {
                existing.score_sum += line.score as i64;
                existing.count += 1;
                existing.weight += line.weight;
            } else {
                list.push(StoredMove {
                    uci: norm_uci,
                    score_sum: line.score as i64,
                    count: 1,
                    weight: line.weight,
                });
            }
            pos.apply(mv).unwrap_or_else(|e| {
                panic!(
                    "illegal move `{uci}` in built-in opening line {:?}: {e}",
                    line.moves
                )
            });
        }
    }
    map
}

fn book_index() -> &'static BuiltinMap {
    BUILTIN_BOOK.get_or_init(build_index)
}

/// Query curated built-in classical opening lines for `pos` (with left-right
/// horizontal symmetry resolution). Returns legal moves sorted by score desc,
/// weight desc, and UCI asc.
pub fn query_position(pos: &Position) -> Vec<BookCandidate> {
    let legal = pos.legal_moves();
    if legal.is_empty() {
        return Vec::new();
    }
    let (exact, mirror, _) = pos.canonical_zobrist();
    let (canon, unmirror_lr) = if exact <= mirror {
        (exact, false)
    } else {
        (mirror, true)
    };
    let Some(entries) = book_index().get(&(canon, side_code(pos.side_to_move))) else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for entry in entries {
        let Some(mut mv) = Move::from_uci(&entry.uci) else {
            continue;
        };
        if unmirror_lr {
            mv = mirror_move_lr(mv);
        }
        if !legal.contains(&mv) {
            continue;
        }
        let avg_score = (entry.score_sum / entry.count.max(1) as i64) as i32;
        out.push(BookCandidate {
            uci: mv.to_uci(),
            score: avg_score,
            wins: 0,
            draws: 0,
            losses: 0,
            count: entry.count,
            weight: entry.weight.max(0.01),
        });
    }
    out.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| b.weight.total_cmp(&a.weight))
            .then_with(|| a.uci.cmp(&b.uci))
    });
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_builtin_lines_are_legal() {
        let idx = book_index();
        assert!(!idx.is_empty());
        let start = Position::start();
        let hits = query_position(&start);
        assert!(hits.len() >= 6, "expected >=6 ply-0 systems, got {hits:?}");
        assert!(
            hits.iter().all(|c| c.uci != "h2c2" && c.uci != "b2g2"),
            "builtin opening book must not monopolize 金钩炮: {hits:?}"
        );
    }
}
