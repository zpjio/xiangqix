//! XiangqiX clean-room opening book chain: local `.xqbook` / SQLite + builtin `.xqbook` + cloud book fallback.

pub mod build;
pub mod builtin;
pub mod cloud;
pub mod local;

use std::path::PathBuf;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use xq_rules::{Move, Position};

pub use build::{build_from_pgn_text, BuildStats};
pub use cloud::CloudBookSource;
pub use local::LocalBook;

pub const BRAND_ID: &str = "xiangqix.com";

#[derive(Debug, thiserror::Error)]
pub enum BookError {
    #[error("sqlite error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("book build error: {0}")]
    Build(String),
    #[error("cloud book timeout")]
    Timeout,
    #[error("cloud book network error: {0}")]
    Network(String),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MoveSourceId {
    LocalBook,
    CloudBook,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookCandidate {
    pub uci: String,
    pub score: i32,
    pub wins: u32,
    pub draws: u32,
    pub losses: u32,
    pub count: u32,
    pub weight: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookCandidates {
    pub source: MoveSourceId,
    pub entries: Vec<BookCandidate>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SelectionPolicy {
    Best,
    WeightedRandom { top_k: usize, temperature: f64 },
}

impl Default for SelectionPolicy {
    fn default() -> Self {
        Self::WeightedRandom {
            top_k: 6,
            temperature: 1.0,
        }
    }
}

pub trait MoveSource: Send {
    fn id(&self) -> MoveSourceId;
    fn query(
        &self,
        pos: &Position,
        ply: u32,
        deadline: Instant,
    ) -> Result<Option<BookCandidates>, BookError>;
}

pub fn select_move(
    candidates: &[BookCandidate],
    policy: SelectionPolicy,
    score_drop_limit_cp: i32,
    rng_seed: u64,
) -> Option<&BookCandidate> {
    if candidates.is_empty() {
        return None;
    }
    let best_score = candidates.iter().map(|c| c.score).max().unwrap_or(0);
    let eligible: Vec<&BookCandidate> = candidates
        .iter()
        .filter(|c| best_score - c.score <= score_drop_limit_cp.max(0))
        .collect();
    if eligible.is_empty() {
        return candidates.first();
    }

    match policy {
        SelectionPolicy::Best => eligible.first().copied(),
        SelectionPolicy::WeightedRandom { top_k, temperature } => {
            let k = top_k.max(1).min(eligible.len());
            let pool = &eligible[..k];
            let temp = temperature.max(0.05);
            let weights: Vec<f64> = pool
                .iter()
                .map(|c| {
                    let score_factor = ((c.score - best_score) as f64 / (60.0 * temp)).exp();
                    (c.weight.max(0.01) * score_factor).max(1e-4)
                })
                .collect();
            let sum: f64 = weights.iter().sum();
            if sum <= 0.0 {
                return pool.first().copied();
            }
            let unit = splitmix_unit(rng_seed);
            let mut acc = 0.0;
            let target = unit * sum;
            for (cand, w) in pool.iter().zip(weights.iter()) {
                acc += *w;
                if acc >= target {
                    return Some(*cand);
                }
            }
            pool.last().copied()
        }
    }
}

fn splitmix_unit(mut x: u64) -> f64 {
    x = x.wrapping_add(0x9e37_79b9_7f4a_7c15);
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^= x >> 31;
    (x >> 11) as f64 / ((1u64 << 53) as f64)
}

/// Select a book move for `pos`, collapsing left-right symmetric move pairs on
/// horizontally symmetric positions (e.g. `Position::start()`) so mirror pairs
/// do not crowd out `top_k`, and flipping between left/right wings 50% of the
/// time under `WeightedRandom`.
pub fn select_move_for_position(
    pos: &Position,
    candidates: &[BookCandidate],
    policy: SelectionPolicy,
    score_drop_limit_cp: i32,
    rng_seed: u64,
) -> Option<BookCandidate> {
    if candidates.is_empty() {
        return None;
    }
    if matches!(policy, SelectionPolicy::Best) {
        let mut sorted = candidates.to_vec();
        sorted.sort_by(|a, b| {
            b.score
                .cmp(&a.score)
                .then_with(|| b.weight.total_cmp(&a.weight))
        });
        return select_move(&sorted, policy, score_drop_limit_cp, rng_seed).cloned();
    }

    let (_, _, is_symmetric) = pos.canonical_zobrist();
    let legal = pos.legal_moves();

    let mut pool: Vec<BookCandidate> = if is_symmetric {
        let mut grouped: Vec<BookCandidate> = Vec::with_capacity(candidates.len());
        let mut keys: Vec<String> = Vec::with_capacity(candidates.len());
        for cand in candidates {
            let key = if let Some(mv) = Move::from_uci(&cand.uci) {
                let mir = builtin::mirror_move_lr(mv).to_uci();
                cand.uci.clone().min(mir)
            } else {
                cand.uci.clone()
            };
            if let Some(idx) = keys.iter().position(|k| *k == key) {
                let slot = &mut grouped[idx];
                slot.score = slot.score.max(cand.score);
                slot.wins = slot.wins.saturating_add(cand.wins);
                slot.draws = slot.draws.saturating_add(cand.draws);
                slot.losses = slot.losses.saturating_add(cand.losses);
                slot.count = slot.count.saturating_add(cand.count);
                slot.weight += cand.weight;
            } else {
                keys.push(key);
                grouped.push(cand.clone());
            }
        }
        grouped
    } else {
        candidates.to_vec()
    };

    pool.sort_by(|a, b| {
        b.score
            .cmp(&a.score)
            .then_with(|| b.weight.total_cmp(&a.weight))
            .then_with(|| a.uci.cmp(&b.uci))
    });

    let mut chosen = select_move(&pool, policy, score_drop_limit_cp, rng_seed)?.clone();
    if is_symmetric && splitmix_unit(rng_seed ^ 0x5359_4D4D_4D4F_5645) >= 0.5 {
        if let Some(mv) = Move::from_uci(&chosen.uci) {
            let mir = builtin::mirror_move_lr(mv);
            if mir != mv && legal.contains(&mir) {
                chosen.uci = mir.to_uci();
            }
        }
    }
    Some(chosen)
}

pub struct BookChain {
    pub local_books: Vec<LocalBook>,
    pub cloud: Option<CloudBookSource>,
    pub max_ply: u32,
}

impl BookChain {
    pub fn from_paths(
        book_paths: &[PathBuf],
        use_cloud: bool,
        cloud_endpoint: Option<String>,
        cloud_timeout_ms: u64,
        max_ply: u32,
    ) -> Self {
        let mut local_books = Vec::new();
        for p in book_paths {
            if let Ok(book) = LocalBook::open(p) {
                local_books.push(book);
            }
        }
        let cloud = if use_cloud {
            Some(CloudBookSource {
                endpoint: cloud_endpoint
                    .unwrap_or_else(|| xq_cloudbook::DEFAULT_CLOUD_ADDR.to_string()),
                timeout_ms: cloud_timeout_ms,
            })
        } else {
            None
        };
        Self {
            local_books,
            cloud,
            max_ply,
        }
    }

    pub fn query_local(&self, pos: &Position, ply: u32) -> Option<BookCandidates> {
        if ply > self.max_ply {
            return None;
        }
        for book in &self.local_books {
            if let Ok(entries) = book.query_position(pos) {
                if !entries.is_empty() {
                    return Some(BookCandidates {
                        source: MoveSourceId::LocalBook,
                        entries,
                    });
                }
            }
        }
        None
    }

    pub fn query_cloud(&self, pos: &Position, ply: u32) -> Option<BookCandidates> {
        if ply > self.max_ply {
            return None;
        }
        if let Some(cloud) = &self.cloud {
            let deadline = Instant::now() + Duration::from_millis(cloud.timeout_ms.max(100));
            if let Ok(Some(cands)) = cloud.query(pos, ply, deadline) {
                return Some(cands);
            }
        }
        None
    }

    pub fn query(&self, pos: &Position, ply: u32) -> Option<BookCandidates> {
        if ply > self.max_ply {
            return None;
        }
        if let Some(local) = self.query_local(pos, ply) {
            return Some(local);
        }
        if let Some(cloud) = self.query_cloud(pos, ply) {
            return Some(cloud);
        }
        let entries = builtin::query_position(pos);
        if !entries.is_empty() {
            return Some(BookCandidates {
                source: MoveSourceId::LocalBook,
                entries,
            });
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use std::time::{SystemTime, UNIX_EPOCH};

    use super::*;
    use xq_rules::Move;

    #[test]
    fn builds_and_queries_mirrored_and_color_flipped_book() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!("xq_book_test_{stamp}.xqbook.sqlite"));
        let pgn = r#"[Event "Test"]
[Result "1-0"]

1. h2e2 h9g7 2. h0g2 i9h9 1-0
"#;
        let stats = build_from_pgn_text(pgn, &path, 20).expect("build book");
        assert_eq!(stats.games_processed, 1);
        assert_eq!(stats.moves_indexed, 4);

        let book = LocalBook::open(&path).expect("open");
        assert_eq!(book.meta("brand").unwrap().as_deref(), Some("xiangqix.com"));
        assert_eq!(
            book.meta("asset_license").unwrap().as_deref(),
            Some("XiangqiX-Asset-1.0")
        );

        let start = Position::start();
        let hits = book.query_position(&start).expect("query start");
        assert_eq!(hits[0].uci, "h2e2");

        // After red played b2e2 (left-right mirror of h2e2), query black response -> should mirror h9g7 to b9c7!
        let mut after_b2e2 = Position::start();
        after_b2e2.apply(Move::from_uci("b2e2").unwrap()).unwrap();
        let mirrored_hits = book.query_position(&after_b2e2).expect("query mirrored");
        assert_eq!(mirrored_hits.len(), 1);
        assert_eq!(mirrored_hits[0].uci, "b9c7");

        // Weighted random returns eligible legal move deterministically
        let chosen = select_move(&hits, SelectionPolicy::default(), 50, 42).unwrap();
        assert_eq!(chosen.uci, "h2e2");

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn builtin_book_chain_offers_opening_variety_and_symmetric_replies() {
        let chain = BookChain::from_paths(&[], false, None, 1800, 20);
        let start = Position::start();
        let cands = chain.query(&start, 0).expect("builtin start candidates");
        assert_eq!(cands.source, MoveSourceId::LocalBook);

        let mut picked = std::collections::BTreeSet::new();
        for seed in 1u64..=64 {
            let chosen = select_move_for_position(
                &start,
                &cands.entries,
                SelectionPolicy::default(),
                40,
                seed.wrapping_mul(0x9E37_79B9_7F4A_7C15),
            )
            .expect("chosen ply-0 move");
            assert_ne!(chosen.uci, "h2c2");
            assert_ne!(chosen.uci, "b2g2");
            picked.insert(chosen.uci);
        }
        assert!(
            picked.len() >= 4,
            "expected >=4 distinct ply-0 moves across 64 seeds, got {picked:?}"
        );
        // Verify both left and right wings can appear on symmetric start board.
        let has_left_or_right_pair = picked.iter().any(|u| {
            let mv = Move::from_uci(u).unwrap();
            let mir = builtin::mirror_move_lr(mv).to_uci();
            mir != *u && picked.contains(&mir)
        });
        assert!(
            has_left_or_right_pair,
            "expected left/right wing variation on symmetric start board, got {picked:?}"
        );

        // Mirrored ply-1 lookup: after Red plays b2e2 (left-wing 中炮), builtin book must
        // return mirrored Black responses (e.g. b9c7 屏风马 / b7e7 顺手炮).
        let mut after_b2e2 = Position::start();
        after_b2e2.apply(Move::from_uci("b2e2").unwrap()).unwrap();
        let black_cands = chain
            .query(&after_b2e2, 1)
            .expect("mirrored ply-1 builtin hits");
        assert!(
            black_cands.entries.iter().any(|c| c.uci == "b9c7"),
            "expected mirrored b9c7 against b2e2, got {:?}",
            black_cands.entries
        );
    }

    #[test]
    fn select_move_for_position_collapses_symmetric_pairs_and_keeps_best_deterministic() {
        let start = Position::start();
        let make_cand = |uci: &str, score: i32, weight: f64| BookCandidate {
            uci: uci.to_string(),
            score,
            wins: 0,
            draws: 0,
            losses: 0,
            count: 1,
            weight,
        };
        // Symmetric cloud-like list where pairs would normally fill top_k=4 before reaching h2e2/b2e2.
        let cands = vec![
            make_cand("c3c4", 1, 2.0),
            make_cand("g3g4", 1, 2.0),
            make_cand("b0c2", 1, 2.0),
            make_cand("h0g2", 1, 2.0),
            make_cand("h2e2", 1, 2.0),
            make_cand("b2e2", 1, 2.0),
            make_cand("g0e2", 1, 2.0),
            make_cand("c0e2", 1, 2.0),
        ];

        let mut seen = std::collections::BTreeSet::new();
        for seed in 1u64..=80 {
            let chosen = select_move_for_position(
                &start,
                &cands,
                SelectionPolicy::WeightedRandom {
                    top_k: 4,
                    temperature: 1.0,
                },
                40,
                seed.wrapping_mul(0xBF58_476D_1CE4_E5B9),
            )
            .unwrap();
            seen.insert(chosen.uci);
        }
        assert!(
            seen.contains("h2e2") || seen.contains("b2e2"),
            "collapsing symmetric pairs under top_k=4 must allow reaching h2e2/b2e2, got {seen:?}"
        );

        let best_a =
            select_move_for_position(&start, &cands, SelectionPolicy::Best, 40, 1).unwrap();
        let best_b =
            select_move_for_position(&start, &cands, SelectionPolicy::Best, 40, 9999).unwrap();
        assert_eq!(best_a.uci, "c3c4");
        assert_eq!(best_b.uci, "c3c4");
    }
}
