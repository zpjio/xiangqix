use xq_link_vision::{CellClass, CellDist, Observation};
use xq_rules::{Color, Move, Piece, Position, Square, FILES, RANKS};

const START_BOARD_FEN: &str = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR";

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

#[derive(Clone, Copy)]
struct ScoredRef {
    mv1: Move,
    mv2: Option<Move>,
    nll: f32,
    fit: usize,
    worst_prob: f32,
}

/// Precomputed per-frame grid cache enabling O(1) delta scoring for 1-ply and 2-ply moves
/// without cloning `Position` or rescanning all 90 squares per candidate.
struct ObsScoreCache {
    argmax_cls: [[CellClass; FILES as usize]; RANKS as usize],
    conf_cls: [[CellClass; FILES as usize]; RANKS as usize],
    base_cell_nll: [[f32; FILES as usize]; RANKS as usize],
    saturated: [bool; 15],
    base_nll: f32,
    base_fit: usize,
}

impl ObsScoreCache {
    fn new(confirmed: &Position, obs: &Observation) -> Self {
        let conf_counts = material_counts(confirmed);
        let mut matched_counts = [0u8; 15];
        let mut argmax_cls = [[CellClass::Empty; FILES as usize]; RANKS as usize];
        let mut conf_cls = [[CellClass::Empty; FILES as usize]; RANKS as usize];
        let mut base_fit = 0usize;

        for rank in 0..RANKS {
            let r = rank as usize;
            for file in 0..FILES {
                let f = file as usize;
                let sq = Square::new(file, rank).expect("valid");
                let exp = CellClass::from_piece(confirmed.get(sq));
                let (got, p) = obs.cells[r][f].argmax();
                argmax_cls[r][f] = got;
                conf_cls[r][f] = exp;
                if got == exp {
                    base_fit += 1;
                    if exp != CellClass::Empty && p >= 0.50 {
                        matched_counts[exp.index()] = matched_counts[exp.index()].saturating_add(1);
                    }
                }
            }
        }

        let mut saturated = [false; 15];
        for idx in 1..15 {
            saturated[idx] = conf_counts[idx] > 0 && matched_counts[idx] >= conf_counts[idx];
        }

        let mut base_cell_nll = [[0.0f32; FILES as usize]; RANKS as usize];
        let mut base_nll = 0.0f32;
        for rank in 0..RANKS {
            let r = rank as usize;
            for file in 0..FILES {
                let f = file as usize;
                let c_nll = Self::cell_nll_raw(
                    &obs.cells[r][f],
                    conf_cls[r][f],
                    conf_cls[r][f],
                    argmax_cls[r][f],
                    &saturated,
                );
                base_cell_nll[r][f] = c_nll;
                base_nll += c_nll;
            }
        }

        Self {
            argmax_cls,
            conf_cls,
            base_cell_nll,
            saturated,
            base_nll,
            base_fit,
        }
    }

    #[inline]
    fn cell_nll_raw(
        cell: &CellDist,
        cls: CellClass,
        conf_cls: CellClass,
        obs_top: CellClass,
        saturated: &[bool; 15],
    ) -> f32 {
        let mut p = cell.probs[cls.index()].max(1e-6);
        if obs_top != CellClass::Empty && saturated[obs_top.index()] && conf_cls != obs_top {
            if cls == obs_top {
                p = (p * 0.05).max(1e-4);
            } else if cls == conf_cls && cls != CellClass::Empty {
                p = p.max(0.40);
            }
        }
        -p.ln()
    }

    #[inline]
    fn cell_nll(&self, obs: &Observation, sq: Square, cls: CellClass) -> f32 {
        let r = sq.rank as usize;
        let f = sq.file as usize;
        Self::cell_nll_raw(
            &obs.cells[r][f],
            cls,
            self.conf_cls[r][f],
            self.argmax_cls[r][f],
            &self.saturated,
        )
    }

    /// O(1) delta NLL & fit for a single move `mv` from `confirmed`.
    #[inline]
    fn score_one_ply(&self, confirmed: &Position, obs: &Observation, mv: Move) -> (f32, usize, f32) {
        let moved_piece = confirmed.get(mv.from);
        let moved_cls = CellClass::from_piece(moved_piece);
        let r1 = mv.from.rank as usize;
        let f1 = mv.from.file as usize;
        let r2 = mv.to.rank as usize;
        let f2 = mv.to.file as usize;

        let new_nll_from = self.cell_nll(obs, mv.from, CellClass::Empty);
        let new_nll_to = self.cell_nll(obs, mv.to, moved_cls);
        let nll = self.base_nll - self.base_cell_nll[r1][f1] - self.base_cell_nll[r2][f2]
            + new_nll_from
            + new_nll_to;

        let mut fit = self.base_fit as isize;
        if self.argmax_cls[r1][f1] == self.conf_cls[r1][f1] {
            fit -= 1;
        }
        if self.argmax_cls[r1][f1] == CellClass::Empty {
            fit += 1;
        }
        if self.argmax_cls[r2][f2] == self.conf_cls[r2][f2] {
            fit -= 1;
        }
        if self.argmax_cls[r2][f2] == moved_cls {
            fit += 1;
        }

        let worst_moved = obs.cells[r1][f1]
            .prob(None)
            .min(obs.cells[r2][f2].prob(moved_piece));

        (nll, fit.max(0) as usize, worst_moved)
    }

    /// O(1) delta NLL & fit for `mv2` applied on top of `after1` (which resulted from `mv1`).
    #[inline]
    fn score_two_ply(
        &self,
        after1: &Position,
        obs: &Observation,
        mv1: Move,
        mv2: Move,
    ) -> (f32, usize, f32) {
        let moved2_piece = after1.get(mv2.from);
        let moved2_cls = CellClass::from_piece(moved2_piece);

        // Deduplicate up to 4 touched squares so overlapping squares (e.g. recapture on mv1.to)
        // are adjusted exactly once against `confirmed`.
        let mut touched = [mv1.from, mv1.to, mv2.from, mv2.to];
        let mut unique_len = 0usize;
        for i in 0..4 {
            let sq = touched[i];
            if !touched[..unique_len].contains(&sq) {
                touched[unique_len] = sq;
                unique_len += 1;
            }
        }

        let mut nll = self.base_nll;
        let mut fit = self.base_fit as isize;
        let mut worst = 1.0f32;

        for &sq in &touched[..unique_len] {
            let r = sq.rank as usize;
            let f = sq.file as usize;
            let final_piece: Option<Piece> = if sq == mv2.to {
                moved2_piece
            } else if sq == mv2.from {
                None
            } else {
                after1.get(sq)
            };
            let final_cls = CellClass::from_piece(final_piece);

            nll = nll - self.base_cell_nll[r][f] + self.cell_nll(obs, sq, final_cls);
            if self.argmax_cls[r][f] == self.conf_cls[r][f] {
                fit -= 1;
            }
            if self.argmax_cls[r][f] == final_cls {
                fit += 1;
            }
            worst = worst.min(obs.cells[r][f].prob(final_piece));
        }

        (nll, fit.max(0) as usize, worst)
    }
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

/// Decode `obs` against confirmed `pos` by scoring only legal 1-ply (and lazily pruned 2-ply) transitions.
pub fn decode_observation(
    confirmed: &Position,
    obs: &Observation,
    cfg: &DecodeConfig,
) -> DecodeOutcome {
    if matches_position_argmax(confirmed, obs) || is_in_place_piece_noise(confirmed, obs) {
        return DecodeOutcome::Unchanged;
    }

    let cache = ObsScoreCache::new(confirmed, obs);
    let legal1 = confirmed.legal_moves();
    if legal1.is_empty() {
        return DecodeOutcome::Unreachable {
            argmax_pos: obs.argmax_position(confirmed.side_to_move),
            mean_conf: obs.mean_confidence,
        };
    }

    // Collect cell disagreement indices to prune 2-ply expansion safely and quickly
    let mut changed_squares = Vec::with_capacity(8);
    for rank in 0..RANKS {
        for file in 0..FILES {
            let sq = Square::new(file, rank).expect("valid");
            let p = obs.cells[rank as usize][file as usize].prob(confirmed.get(sq));
            if p < 0.35 {
                changed_squares.push(sq);
            }
        }
    }

    let mut candidates: Vec<ScoredRef> = Vec::with_capacity(legal1.len() + 32);
    for &mv in &legal1 {
        let (nll, fit, worst_prob) = cache.score_one_ply(confirmed, obs, mv);
        candidates.push(ScoredRef {
            mv1: mv,
            mv2: None,
            nll,
            fit,
            worst_prob,
        });
    }

    candidates.sort_by(|a, b| a.nll.total_cmp(&b.nll));

    // Check if 1-ply already gives a decisive explanation; if not, expand 2-ply lazily.
    // Using `changed_squares.len() >= 2` also recovers same-piece-type trade+recapture
    // sequences (e.g. R×R×R) where the capture square keeps the same piece class.
    let one_ply_decisive = if let Some(best1) = candidates.first() {
        let imp1 = cache.base_nll - best1.nll;
        let second1 = candidates
            .get(1)
            .map(|c| c.nll)
            .unwrap_or(cache.base_nll);
        imp1 >= cfg.margin && (second1 - best1.nll) >= cfg.second_gap && changed_squares.len() < 3
    } else {
        false
    };

    if cfg.enable_two_ply && changed_squares.len() >= 2 && !one_ply_decisive {
        let mut first_hits: Vec<usize> = candidates
            .iter()
            .enumerate()
            .filter_map(|(idx, c)| {
                if changed_squares.contains(&c.mv1.from) || changed_squares.contains(&c.mv1.to) {
                    Some(idx)
                } else {
                    None
                }
            })
            .collect();
        // `candidates` is already sorted ascending by `nll`, so `first_hits` is in NLL order.
        first_hits.truncate(12);

        let mut two_ply = Vec::new();
        for idx in first_hits {
            let mv1 = candidates[idx].mv1;
            let mut after1 = confirmed.clone();
            if after1.apply(mv1).is_err() {
                continue;
            }
            for mv2 in after1.legal_moves() {
                if !changed_squares.contains(&mv2.from) && !changed_squares.contains(&mv2.to) {
                    continue;
                }
                let (raw_nll, fit2, worst_prob) = cache.score_two_ply(&after1, obs, mv1, mv2);
                two_ply.push(ScoredRef {
                    mv1,
                    mv2: Some(mv2),
                    // Mild parsimony bias so single-move explanation wins unless 2-ply is clearly stronger
                    nll: raw_nll + 0.75,
                    fit: fit2,
                    worst_prob,
                });
            }
        }
        if !two_ply.is_empty() {
            candidates.extend(two_ply);
            candidates.sort_by(|a, b| a.nll.total_cmp(&b.nll));
        }
    }

    let Some(best) = candidates.first().copied() else {
        return DecodeOutcome::Unreachable {
            argmax_pos: obs.argmax_position(confirmed.side_to_move),
            mean_conf: obs.mean_confidence,
        };
    };

    let improvement = cache.base_nll - best.nll;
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

    let apply_ref = |r: ScoredRef| -> Option<Position> {
        let mut p = confirmed.clone();
        p.apply(r.mv1).ok()?;
        if let Some(m2) = r.mv2 {
            p.apply(m2).ok()?;
        }
        Some(p)
    };

    let Some(best_pos) = apply_ref(best) else {
        return DecodeOutcome::Unreachable {
            argmax_pos: obs.argmax_position(confirmed.side_to_move),
            mean_conf: obs.mean_confidence,
        };
    };

    // Distinct resulting board positions for second-best margin check
    let mut second_nll = cache.base_nll;
    for cand in candidates.iter().skip(1) {
        if let Some(cand_pos) = apply_ref(*cand) {
            if cand_pos != best_pos {
                second_nll = cand.nll;
                break;
            }
        }
    }
    let second_gap = second_nll - best.nll;

    let best_moves: Vec<Move> = match best.mv2 {
        Some(m2) => vec![best.mv1, m2],
        None => vec![best.mv1],
    };

    if second_gap < cfg.second_gap {
        // Soft-accept 1-ply by board fit, not NLL gap.
        let soft_one_ply = best_moves.len() == 1
            && obs.mean_confidence >= 0.70
            && best.fit >= 85
            && best.fit > cache.base_fit
            && improvement >= (cfg.margin * 0.5);
        if !soft_one_ply {
            return DecodeOutcome::Ambiguous;
        }
    }

    if best.worst_prob < cfg.min_worst_cell_prob {
        let two_ply_soft_ok = best_moves.len() == 2
            && best.fit >= 88
            && best.worst_prob >= 0.01
            && best_moves.iter().all(|mv| {
                [mv.from, mv.to].into_iter().all(|sq| {
                    let cell = &obs.cells[sq.rank as usize][sq.file as usize];
                    match best_pos.get(sq) {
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
        moves: best_moves,
        resulting: best_pos,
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
    let cache = ObsScoreCache::new(confirmed, obs);
    let mut cands: Vec<(Move, usize, f32)> = Vec::new();
    for mv in confirmed.legal_moves() {
        let (nll, fit, _) = cache.score_one_ply(confirmed, obs, mv);
        let moved_piece = confirmed.get(mv.from);
        let dest_cls = CellClass::from_piece(moved_piece);
        let from_obs = cache.argmax_cls[mv.from.rank as usize][mv.from.file as usize];
        let to_cell = &obs.cells[mv.to.rank as usize][mv.to.file as usize];
        let to_obs = cache.argmax_cls[mv.to.rank as usize][mv.to.file as usize];
        let dest_masked_match = to_obs != CellClass::Empty
            && cache.saturated[to_obs.index()]
            && cache.conf_cls[mv.to.rank as usize][mv.to.file as usize] != to_obs
            && to_cell.prob(moved_piece) >= 0.15;
        let origin_artifact_move = fit == cache.base_fit + 1
            && fit >= 88
            && from_obs != cache.conf_cls[mv.from.rank as usize][mv.from.file as usize]
            && (to_obs == dest_cls || dest_masked_match);
        let clean_two_cell_move = fit >= cache.base_fit + 2 && fit >= 85;
        if !origin_artifact_move && !clean_two_cell_move {
            continue;
        }
        cands.push((mv, fit, nll));
    }
    if cands.is_empty() {
        return None;
    }
    cands.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.2.total_cmp(&b.2)));
    let best = cands[0];
    let mut best_pos = confirmed.clone();
    best_pos.apply(best.0).ok()?;

    for &(mv, fit, nll) in cands.iter().skip(1) {
        let mut p = confirmed.clone();
        if p.apply(mv).is_err() || p == best_pos {
            continue;
        }
        if best.1 == cache.base_fit + 1 && fit >= best.1 {
            return None;
        }
        if fit == best.1 && (nll - best.2) < 0.45 {
            return None;
        }
        break;
    }
    Some((best.0, best_pos, best.1))
}

/// Targeted verification for `expected_mv` and immediate opponent reply during `Verifying`.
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
    let has_piece_or_camp = |cell: &CellDist, piece: Piece, min_piece: f32| {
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

    // Precompute argmax and per-cell NLL relative to `expected_pos` for O(1) reply scoring.
    let mut exp_argmax = [[CellClass::Empty; FILES as usize]; RANKS as usize];
    let mut exp_cls = [[CellClass::Empty; FILES as usize]; RANKS as usize];
    let mut exp_cell_nll = [[0.0f32; FILES as usize]; RANKS as usize];
    let mut exp_nll = 0.0f32;
    for rank in 0..RANKS {
        let r = rank as usize;
        for file in 0..FILES {
            let f = file as usize;
            let sq = Square::new(file, rank).expect("valid");
            let piece = expected_pos.get(sq);
            exp_cls[r][f] = CellClass::from_piece(piece);
            exp_argmax[r][f] = obs.cells[r][f].argmax().0;
            let c_nll = -obs.cells[r][f].prob(piece).ln();
            exp_cell_nll[r][f] = c_nll;
            exp_nll += c_nll;
        }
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
        let r1 = opp_mv.from.rank as usize;
        let f1 = opp_mv.from.file as usize;
        let r2 = opp_mv.to.rank as usize;
        let f2 = opp_mv.to.file as usize;
        let opp_from_cell = &obs.cells[r1][f1];
        let opp_to_cell = &obs.cells[r2][f2];
        if !is_vacated(opp_from_cell) || !has_piece_or_camp(opp_to_cell, opp_piece, 0.20) {
            continue;
        }

        let opp_cls = CellClass::from_piece(Some(opp_piece));
        let mut fit2_signed = exp_fit as isize;
        if exp_argmax[r1][f1] == exp_cls[r1][f1] {
            fit2_signed -= 1;
        }
        if exp_argmax[r1][f1] == CellClass::Empty {
            fit2_signed += 1;
        }
        if exp_argmax[r2][f2] == exp_cls[r2][f2] {
            fit2_signed -= 1;
        }
        if exp_argmax[r2][f2] == opp_cls {
            fit2_signed += 1;
        }
        let fit2 = fit2_signed.max(0) as usize;
        if fit2 < 87 || (fit2 < base_fit + 2 && !(exp_fit >= 86 && fit2 > exp_fit)) {
            continue;
        }

        let nll2 = exp_nll - exp_cell_nll[r1][f1] - exp_cell_nll[r2][f2]
            - opp_from_cell.prob(None).ln()
            - opp_to_cell.prob(Some(opp_piece)).ln();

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
    fen.split_whitespace().next() == Some(START_BOARD_FEN)
}

pub fn infer_our_side(obs: &Observation) -> Color {
    match obs.orientation {
        xq_link_vision::Orientation::RedBottom => Color::Red,
        xq_link_vision::Orientation::BlackBottom => Color::Black,
    }
}
