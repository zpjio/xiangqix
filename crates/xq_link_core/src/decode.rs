use xq_link_vision::{CellClass, CellDist, Observation};
use xq_rules::{Color, Move, Position, Square, FILES, RANKS};

#[inline]
pub fn color_prob(cell: &CellDist, color: Color) -> f32 {
    let range = match color {
        Color::Red => 1..=7,
        Color::Black => 8..=14,
    };
    range.map(|i| cell.probs[i]).sum::<f32>().clamp(0.0, 1.0)
}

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
            margin: 1.5,
            // Opening / highlight noise often leaves two close 1-ply scores; too
            // high a gap forces Ambiguous until a later 2-ply catch-up (multi-second lag).
            second_gap: 0.45,
            min_worst_cell_prob: 0.05,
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

pub fn material_counts(pos: &Position) -> [u8; 15] {
    let mut counts = [0u8; 15];
    for rank in 0..RANKS {
        for file in 0..FILES {
            let sq = Square::new(file, rank).expect("valid");
            let cls = CellClass::from_piece(pos.get(sq));
            counts[cls.index()] = counts[cls.index()].saturating_add(1);
        }
    }
    counts
}

pub fn board_hamming_distance(a: &Position, b: &Position) -> usize {
    let mut diff = 0usize;
    for rank in 0..RANKS {
        for file in 0..FILES {
            let sq = Square::new(file, rank).expect("valid");
            if a.get(sq) != b.get(sq) {
                diff += 1;
            }
        }
    }
    diff
}

/// Returns which non-empty `CellClass` indices are already 100% saturated on their
/// exact `confirmed` squares in `obs` (i.e., every instance of that piece kind on `confirmed`
/// is still present at the exact same square, so no third square can legally hold that class).
fn saturated_piece_classes(confirmed: &Position, obs: &Observation) -> [bool; 15] {
    let conf_counts = material_counts(confirmed);
    let mut matched_counts = [0u8; 15];
    for rank in 0..RANKS {
        for file in 0..FILES {
            let sq = Square::new(file, rank).expect("valid");
            let exp = CellClass::from_piece(confirmed.get(sq));
            if exp == CellClass::Empty {
                continue;
            }
            let (got, p) = obs.cells[rank as usize][file as usize].argmax();
            if got == exp && p >= 0.50 {
                matched_counts[exp.index()] = matched_counts[exp.index()].saturating_add(1);
            }
        }
    }
    let mut saturated = [false; 15];
    for idx in 1..15 {
        saturated[idx] = conf_counts[idx] > 0 && matched_counts[idx] >= conf_counts[idx];
    }
    saturated
}

/// True when `obs` only differs from `confirmed` by 1..=2 in-place piece class mutations
/// (no occupied cell vacated to Empty, no Empty cell became occupied) — physically impossible
/// as any legal Xiangqi move and characteristic of a move halo or local glare on a piece.
fn is_in_place_piece_noise(confirmed: &Position, obs: &Observation) -> bool {
    let mut matched = 0usize;
    let mut vacated = 0usize;
    let mut spawned = 0usize;
    let mut in_place_mutations = 0usize;
    for rank in 0..RANKS {
        for file in 0..FILES {
            let sq = Square::new(file, rank).expect("valid");
            let exp = CellClass::from_piece(confirmed.get(sq));
            let (got, _) = obs.cells[rank as usize][file as usize].argmax();
            if got == exp {
                matched += 1;
            } else if exp != CellClass::Empty && got == CellClass::Empty {
                vacated += 1;
            } else if exp == CellClass::Empty && got != CellClass::Empty {
                spawned += 1;
            } else {
                in_place_mutations += 1;
            }
        }
    }
    matched >= 88 && vacated == 0 && spawned == 0 && (1..=2).contains(&in_place_mutations)
}

/// Score NLL with quota-saturation penalty: if an occupied square on `obs` looks like a saturated
/// piece class `C` whose quota is already 100% untouched on `confirmed`, penalize scoring a different
/// class on `pos` less harshly while penalizing impossible extra instances of `C`.
fn score_position_nll_with_quota(
    pos: &Position,
    confirmed: &Position,
    obs: &Observation,
    saturated: &[bool; 15],
) -> f32 {
    let mut sum = 0.0f32;
    for rank in 0..RANKS {
        for file in 0..FILES {
            let sq = Square::new(file, rank).expect("valid");
            let piece = pos.get(sq);
            let cls = CellClass::from_piece(piece);
            let conf_cls = CellClass::from_piece(confirmed.get(sq));
            let mut p = obs.cells[rank as usize][file as usize].prob(piece);
            let (obs_top, _) = obs.cells[rank as usize][file as usize].argmax();
            // If `obs` sees a saturated class `obs_top` on a square that did NOT already have `obs_top`
            // in `confirmed`, mask the spurious confidence in `obs_top` for non-saturated hypotheses.
            if obs_top != CellClass::Empty && saturated[obs_top.index()] && conf_cls != obs_top {
                if cls == obs_top {
                    p = (p * 0.05).max(1e-4);
                } else if cls == conf_cls && cls != CellClass::Empty {
                    p = p.max(0.40);
                }
            }
            sum -= p.ln();
        }
    }
    sum
}

/// Decode `obs` against confirmed `pos` by scoring only legal 1-ply (and pruned 2-ply) transitions.
pub fn decode_observation(
    confirmed: &Position,
    obs: &Observation,
    cfg: &DecodeConfig,
) -> DecodeOutcome {
    if matches_position_argmax(confirmed, obs) || is_in_place_piece_noise(confirmed, obs) {
        return DecodeOutcome::Unchanged;
    }

    let saturated = saturated_piece_classes(confirmed, obs);
    let base_nll = score_position_nll_with_quota(confirmed, confirmed, obs, &saturated);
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
        let nll = score_position_nll_with_quota(&next, confirmed, obs, &saturated);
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
                let raw_nll = score_position_nll_with_quota(&next2, confirmed, obs, &saturated);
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
        // Soft-accept 1-ply by board fit, not NLL gap. Real clients often leave two
        // close scores (highlight / clock); waiting for second_gap forced every ply
        // to lag until the opponent also moved (2-ply catch-up ≈ 多秒).
        let fit = count_matching_cells(&best.pos, obs);
        let base_fit = count_matching_cells(confirmed, obs);
        let soft_one_ply = best.moves.len() == 1
            && obs.mean_confidence >= 0.70
            && fit >= 85
            && fit > base_fit
            && improvement >= (cfg.margin * 0.5);
        if !soft_one_ply {
            return DecodeOutcome::Ambiguous;
        }
    }

    if best.worst_prob < cfg.min_worst_cell_prob {
        let two_ply_soft_ok = best.moves.len() == 2
            && count_matching_cells(&best.pos, obs) >= 88
            && best.worst_prob >= 0.01
            && best.moves.iter().all(|mv| {
                [mv.from, mv.to].into_iter().all(|sq| {
                    let cell = &obs.cells[sq.rank as usize][sq.file as usize];
                    match best.pos.get(sq) {
                        None => cell.prob(None) >= 0.55,
                        Some(p) => color_prob(cell, p.color) >= 0.70,
                    }
                })
            });
        if !two_ply_soft_ok {
            return DecodeOutcome::Unreachable {
                argmax_pos: obs.argmax_position(confirmed.side_to_move),
                mean_conf: obs.mean_confidence,
            };
        }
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

/// Soft board match — move-highlight / one noisy cell must not block 1-ply confirm.
pub fn nearly_matches_position(pos: &Position, obs: &Observation, min_cells: usize) -> bool {
    count_matching_cells(pos, obs) >= min_cells && obs.mean_confidence >= 0.75
}

/// Best legal 1-ply by cell fit — primary Observe follow path when NLL is noisy.
pub fn best_fit_one_ply(
    confirmed: &Position,
    obs: &Observation,
) -> Option<(Move, Position, usize)> {
    let saturated = saturated_piece_classes(confirmed, obs);
    let base_fit = count_matching_cells(confirmed, obs);
    let mut cands: Vec<(Move, Position, usize, f32)> = Vec::new();
    for mv in confirmed.legal_moves() {
        let mut next = confirmed.clone();
        if next.apply(mv).is_err() {
            continue;
        }
        let fit = count_matching_cells(&next, obs);
        // Normally a move changes 2 cells cleanly (`fit >= base_fit + 2`).
        // Also allow +1 (`fit >= 88`) when an origin move-marker fools `mv.from`
        // while `mv.to` cleanly matches the moved piece.
        let from_obs = obs.cells[mv.from.rank as usize][mv.from.file as usize]
            .argmax()
            .0;
        let to_cell = &obs.cells[mv.to.rank as usize][mv.to.file as usize];
        let to_obs = to_cell.argmax().0;
        let dest_cls = CellClass::from_piece(next.get(mv.to));
        let dest_masked_match = to_obs != CellClass::Empty
            && saturated[to_obs.index()]
            && CellClass::from_piece(confirmed.get(mv.to)) != to_obs
            && to_cell.prob(next.get(mv.to)) >= 0.15;
        let origin_artifact_move = fit == base_fit + 1
            && fit >= 88
            && from_obs != CellClass::from_piece(confirmed.get(mv.from))
            && (to_obs == dest_cls || dest_masked_match);
        let clean_two_cell_move = fit >= base_fit + 2 && fit >= 85;
        if !origin_artifact_move && !clean_two_cell_move {
            continue;
        }
        let nll = score_position_nll_with_quota(&next, confirmed, obs, &saturated);
        cands.push((mv, next, fit, nll));
    }
    if cands.is_empty() {
        return None;
    }
    cands.sort_by(|a, b| b.2.cmp(&a.2).then_with(|| a.3.total_cmp(&b.3)));
    let best = &cands[0];
    if let Some(second) = cands.iter().skip(1).find(|c| c.1 != best.1) {
        if best.2 == base_fit + 1 && second.2 >= best.2 {
            return None;
        }
        if second.2 == best.2 && (second.3 - best.3) < 0.45 {
            return None;
        }
    }
    Some((best.0, best.1.clone(), best.2))
}

/// Targeted verification for `expected_mv` and immediate opponent reply during `Verifying`.
///
/// Unlike generic `decode_observation`'s Top-12 pruned 2-ply search, this enumerates every
/// legal reply from `expected_pos` (~30-45 moves) and accepts same-camp occupied destination
/// confidence when one of the touched squares has glow/shift noise.
pub fn verify_expected_or_instant_reply(
    confirmed: &Position,
    expected_mv: Move,
    expected_pos: &Position,
    obs: &Observation,
) -> Option<Option<Move>> {
    let moved = confirmed.get(expected_mv.from)?;
    let from_cell = &obs.cells[expected_mv.from.rank as usize][expected_mv.from.file as usize];
    let to_cell = &obs.cells[expected_mv.to.rank as usize][expected_mv.to.file as usize];
    let is_vacated = |cell: &CellDist| {
        cell.prob(None) >= 0.65 || (cell.argmax().0 == CellClass::Empty && cell.prob(None) >= 0.50)
    };
    let has_piece_or_camp = |cell: &CellDist, piece: xq_rules::Piece, min_piece: f32| {
        cell.prob(Some(piece)) >= min_piece || color_prob(cell, piece.color) >= 0.72
    };

    let base_fit = count_matching_cells(confirmed, obs);
    let exp_fit = count_matching_cells(expected_pos, obs);
    let from_vacated = is_vacated(from_cell);

    if from_vacated
        && has_piece_or_camp(to_cell, moved, 0.25)
        && exp_fit >= 87
        && exp_fit > base_fit
    {
        return Some(None);
    }

    let mut best: Option<(Move, usize, f32)> = None;
    let mut second_nll: Option<f32> = None;
    let mut second_fit: usize = 0;

    for opp_mv in expected_pos.legal_moves() {
        let Some(opp_piece) = expected_pos.get(opp_mv.from) else {
            continue;
        };
        if opp_mv.to != expected_mv.from && !from_vacated {
            continue;
        }
        if opp_mv.to != expected_mv.to && !has_piece_or_camp(to_cell, moved, 0.20) {
            continue;
        }
        let opp_from_cell = &obs.cells[opp_mv.from.rank as usize][opp_mv.from.file as usize];
        let opp_to_cell = &obs.cells[opp_mv.to.rank as usize][opp_mv.to.file as usize];
        if !is_vacated(opp_from_cell) || !has_piece_or_camp(opp_to_cell, opp_piece, 0.20) {
            continue;
        }

        let mut after2 = expected_pos.clone();
        if after2.apply(opp_mv).is_err() {
            continue;
        }
        let fit2 = count_matching_cells(&after2, obs);
        if fit2 < 87 || (fit2 < base_fit + 2 && !(exp_fit >= 86 && fit2 > exp_fit)) {
            continue;
        }
        let nll2 = score_position_nll(&after2, obs);
        match best {
            None => best = Some((opp_mv, fit2, nll2)),
            Some((_, bf, bn)) if fit2 > bf || (fit2 == bf && nll2 < bn) => {
                second_fit = bf;
                second_nll = Some(bn);
                best = Some((opp_mv, fit2, nll2));
            }
            Some((_, _bf, _)) => {
                if fit2 > second_fit
                    || (fit2 == second_fit && second_nll.map_or(true, |s| nll2 < s))
                {
                    second_fit = fit2;
                    second_nll = Some(nll2);
                }
            }
        }
    }

    let (best_mv, best_fit, best_nll) = best?;
    if second_fit == best_fit && second_nll.is_some_and(|s| s - best_nll < 0.45) {
        return None;
    }
    Some(Some(best_mv))
}

/// Checks whether an observation visually confirms a specific checkmating/stalemating
/// move even when an endgame banner/animation partially occludes unrelated squares.
pub fn matches_occluded_mate_move(
    confirmed: &Position,
    mv: Move,
    next: &Position,
    obs: &Observation,
    min_cell_prob: f32,
) -> bool {
    matches_occluded_mate_move_with_base(confirmed, mv, next, obs, min_cell_prob, None)
}

fn matches_occluded_mate_move_with_base(
    confirmed: &Position,
    mv: Move,
    next: &Position,
    obs: &Observation,
    min_cell_prob: f32,
    base_fit_opt: Option<usize>,
) -> bool {
    let from_cell = &obs.cells[mv.from.rank as usize][mv.from.file as usize];
    let to_cell = &obs.cells[mv.to.rank as usize][mv.to.file as usize];
    let to_cls = CellClass::from_piece(next.get(mv.to));
    if from_cell.argmax().0 != CellClass::Empty || from_cell.prob(None) < min_cell_prob {
        return false;
    }
    if to_cell.argmax().0 != to_cls || to_cell.prob(next.get(mv.to)) < min_cell_prob {
        return false;
    }
    if !next.legal_moves().is_empty() {
        return false;
    }
    let base_fit = base_fit_opt.unwrap_or_else(|| count_matching_cells(confirmed, obs));
    let fit = count_matching_cells(next, obs);
    fit >= base_fit + 2 && fit >= 55
}

/// Fallback 1-ply matcher for final checkmating/stalemating moves when an external
/// client pops up an end-of-game overlay covering unrelated center squares.
/// Requires a strictly unique legal mating move whose `from` and `to` squares
/// remain clearly visible.
pub fn best_fit_occluded_mate(confirmed: &Position, obs: &Observation) -> Option<(Move, Position)> {
    let base_fit = count_matching_cells(confirmed, obs);
    let mut matches: Vec<(Move, Position)> = Vec::new();
    for mv in confirmed.legal_moves() {
        let from_cell = &obs.cells[mv.from.rank as usize][mv.from.file as usize];
        let to_cell = &obs.cells[mv.to.rank as usize][mv.to.file as usize];
        let moved_piece = confirmed.get(mv.from);
        let to_cls = CellClass::from_piece(moved_piece);
        if from_cell.argmax().0 != CellClass::Empty || from_cell.prob(None) < 0.50 {
            continue;
        }
        if to_cell.argmax().0 != to_cls || to_cell.prob(moved_piece) < 0.50 {
            continue;
        }
        let mut next = confirmed.clone();
        if next.apply(mv).is_err() {
            continue;
        }
        if matches_occluded_mate_move_with_base(confirmed, mv, &next, obs, 0.50, Some(base_fit)) {
            matches.push((mv, next));
            if matches.len() > 1 {
                return None;
            }
        }
    }
    if matches.len() == 1 {
        matches.into_iter().next()
    } else {
        None
    }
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
    // Slightly soft: external clients often have HUD chrome / one noisy cell on reset.
    count_matching_cells(&start, obs) >= 84 && obs.mean_confidence >= 0.50
}

/// Board placement only (ignore STM / counters) equals the standard start array.
pub fn is_start_board_fen(fen: &str) -> bool {
    let start_board = Position::start()
        .to_fen()
        .split_whitespace()
        .next()
        .unwrap_or("")
        .to_string();
    fen.split_whitespace().next() == Some(start_board.as_str())
}

pub fn infer_our_side(obs: &Observation) -> Color {
    match obs.orientation {
        xq_link_vision::Orientation::RedBottom => Color::Red,
        xq_link_vision::Orientation::BlackBottom => Color::Black,
    }
}
