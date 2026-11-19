use xq_link_vision::{CellClass, Observation};
use xq_rules::{Color, Move, Position, Square, FILES, RANKS};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DecodeConfig {
    pub margin: f32,
    pub second_gap: f32,
    pub min_worst_cell_prob: f32,
    pub enable_two_ply: bool,
}

impl Default for DecodeConfig {
    fn default() -> Self {
        Self {
            margin: 1.8,
            second_gap: 0.9,
            min_worst_cell_prob: 0.06,
            enable_two_ply: true,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum DecodeOutcome {
    Unchanged,
    Moves {
        moves: Vec<Move>,
        resulting: Position,
        margin: f32,
        second_gap: f32,
        worst_cell_prob: f32,
    },
    Ambiguous,
    Unreachable {
        argmax_pos: Option<Position>,
        mean_conf: f32,
    },
}

#[derive(Clone)]
struct ScoredCandidate {
    moves: Vec<Move>,
    pos: Position,
    nll: f32,
    worst_prob: f32,
}

/// Decode `obs` against confirmed `pos` by scoring only legal 1-ply (and pruned 2-ply) transitions.
pub fn decode_observation(
    confirmed: &Position,
    obs: &Observation,
    cfg: &DecodeConfig,
) -> DecodeOutcome {
    if matches_position_argmax(confirmed, obs) {
        return DecodeOutcome::Unchanged;
    }

    let base_nll = score_position_nll(confirmed, obs);
    let legal1 = confirmed.legal_moves();
    if legal1.is_empty() {
        return DecodeOutcome::Unreachable {
            argmax_pos: obs.argmax_position(confirmed.side_to_move),
            mean_conf: obs.mean_confidence,
        };
    }

    // Collect cell disagreement indices to prune 2-ply expansion safely and quickly
    let mut changed_squares = Vec::new();
    for rank in 0..RANKS {
        for file in 0..FILES {
            let sq = Square::new(file, rank).expect("valid");
            let p = obs.cells[rank as usize][file as usize].prob(confirmed.get(sq));
            if p < 0.35 {
                changed_squares.push(sq);
            }
        }
    }

    let mut candidates: Vec<ScoredCandidate> = Vec::with_capacity(legal1.len() + 32);

    for &mv in &legal1 {
        let mut next = confirmed.clone();
        if next.apply(mv).is_err() {
            continue;
        }
        let nll = score_position_nll(&next, obs);
        let worst_moved = obs.cells[mv.from.rank as usize][mv.from.file as usize]
            .prob(next.get(mv.from))
            .min(obs.cells[mv.to.rank as usize][mv.to.file as usize].prob(next.get(mv.to)));
        candidates.push(ScoredCandidate {
            moves: vec![mv],
            pos: next,
            nll,
            worst_prob: worst_moved,
        });
    }

    // Fast pruned 2-ply search when no 1-ply move explains all observed changes (dropped frame recovery)
    if cfg.enable_two_ply && changed_squares.len() >= 3 {
        let mut first_hits: Vec<usize> = candidates
            .iter()
            .enumerate()
            .filter_map(|(idx, c)| {
                let mv = c.moves[0];
                if changed_squares.contains(&mv.from) || changed_squares.contains(&mv.to) {
                    Some(idx)
                } else {
                    None
                }
            })
            .collect();
        first_hits.sort_by(|&a, &b| candidates[a].nll.total_cmp(&candidates[b].nll));
        first_hits.truncate(12);

        let mut two_ply = Vec::new();
        for idx in first_hits {
            let first = &candidates[idx];
            let mv1 = first.moves[0];
            for mv2 in first.pos.legal_moves() {
                if !changed_squares.contains(&mv2.from) && !changed_squares.contains(&mv2.to) {
                    continue;
                }
                let mut next2 = first.pos.clone();
                if next2.apply(mv2).is_err() {
                    continue;
                }
                let raw_nll = score_position_nll(&next2, obs);
                let worst_moved = [mv1.from, mv1.to, mv2.from, mv2.to]
                    .into_iter()
                    .map(|sq| obs.cells[sq.rank as usize][sq.file as usize].prob(next2.get(sq)))
                    .fold(1.0f32, f32::min);
                two_ply.push(ScoredCandidate {
                    moves: vec![mv1, mv2],
                    pos: next2,
                    // Mild parsimony bias so single-move explanation wins unless 2-ply is clearly stronger
                    nll: raw_nll + 0.75,
                    worst_prob: worst_moved,
                });
            }
        }
        candidates.extend(two_ply);
    }

    candidates.sort_by(|a, b| a.nll.total_cmp(&b.nll));
    let Some(best) = candidates.first() else {
        return DecodeOutcome::Unreachable {
            argmax_pos: obs.argmax_position(confirmed.side_to_move),
            mean_conf: obs.mean_confidence,
        };
    };

    let improvement = base_nll - best.nll;
    if improvement < cfg.margin {
        return if changed_squares.len() >= 2 {
            DecodeOutcome::Unreachable {
                argmax_pos: obs.argmax_position(confirmed.side_to_move),
                mean_conf: obs.mean_confidence,
            }
        } else {
            DecodeOutcome::Unchanged
        };
    }

    // Distinct resulting board positions for second-best margin check
    let second_nll = candidates
        .iter()
        .skip(1)
        .find(|c| c.pos != best.pos)
        .map(|c| c.nll)
        .unwrap_or(base_nll);
    let second_gap = second_nll - best.nll;

    if second_gap < cfg.second_gap {
        return DecodeOutcome::Ambiguous;
    }

    if best.worst_prob < cfg.min_worst_cell_prob {
        return DecodeOutcome::Unreachable {
            argmax_pos: obs.argmax_position(confirmed.side_to_move),
            mean_conf: obs.mean_confidence,
        };
    }

    DecodeOutcome::Moves {
        moves: best.moves.clone(),
        resulting: best.pos.clone(),
        margin: improvement,
        second_gap,
        worst_cell_prob: best.worst_prob,
    }
}

pub fn score_position_nll(pos: &Position, obs: &Observation) -> f32 {
    let mut sum = 0.0f32;
    for rank in 0..RANKS {
        for file in 0..FILES {
            let sq = Square::new(file, rank).expect("valid");
            let p = obs.cells[rank as usize][file as usize].prob(pos.get(sq));
            sum -= p.ln();
        }
    }
    sum
}

pub fn matches_position_argmax(pos: &Position, obs: &Observation) -> bool {
    for rank in 0..RANKS {
        for file in 0..FILES {
            let sq = Square::new(file, rank).expect("valid");
            let (cls, _) = obs.cells[rank as usize][file as usize].argmax();
            if cls != CellClass::from_piece(pos.get(sq)) {
                return false;
            }
        }
    }
    true
}

pub fn count_matching_cells(pos: &Position, obs: &Observation) -> usize {
    let mut matches = 0usize;
    for rank in 0..RANKS {
        for file in 0..FILES {
            let sq = Square::new(file, rank).expect("valid");
            let (cls, _) = obs.cells[rank as usize][file as usize].argmax();
            if cls == CellClass::from_piece(pos.get(sq)) {
                matches += 1;
            }
        }
    }
    matches
}

pub fn is_likely_start_position(obs: &Observation) -> bool {
    let start = Position::start();
    count_matching_cells(&start, obs) >= 87 && obs.mean_confidence >= 0.55
}

pub fn infer_our_side(obs: &Observation) -> Color {
    match obs.orientation {
        xq_link_vision::Orientation::RedBottom => Color::Red,
        xq_link_vision::Orientation::BlackBottom => Color::Black,
    }
}
