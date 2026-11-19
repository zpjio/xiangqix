//! XiangqiX clean-room opening book chain: local `.xqbook.sqlite` + cloud book fallback.

pub mod build;
pub mod cloud;
pub mod local;

use std::path::PathBuf;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use xq_rules::Position;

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
            top_k: 3,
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

    pub fn query(&self, pos: &Position, ply: u32) -> Option<BookCandidates> {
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
        if let Some(cloud) = &self.cloud {
            let deadline = Instant::now() + Duration::from_millis(cloud.timeout_ms.max(100));
            if let Ok(Some(cands)) = cloud.query(pos, ply, deadline) {
                return Some(cands);
            }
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
}
