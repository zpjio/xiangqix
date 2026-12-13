use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use xq_rules::{Move, Position};

use crate::{BookCandidate, BookCandidates, BookError, MoveSource, MoveSourceId};

pub struct CloudBookSource {
    pub endpoint: String,
    pub timeout_ms: u64,
}

impl Default for CloudBookSource {
    fn default() -> Self {
        Self {
            endpoint: xq_cloudbook::DEFAULT_CLOUD_ADDR.to_string(),
            timeout_ms: 1800,
        }
    }
}

impl MoveSource for CloudBookSource {
    fn id(&self) -> MoveSourceId {
        MoveSourceId::CloudBook
    }

    fn query(
        &self,
        pos: &Position,
        _ply: u32,
        deadline: Instant,
    ) -> Result<Option<BookCandidates>, BookError> {
        let now = Instant::now();
        if deadline <= now {
            return Err(BookError::Timeout);
        }
        let budget = deadline
            .saturating_duration_since(now)
            .min(Duration::from_millis(self.timeout_ms.max(100)));

        let fen = pos.to_fen();
        let endpoint = self.endpoint.clone();
        let legal = pos.legal_moves();
        let (tx, rx) = mpsc::channel();

        thread::spawn(move || {
            let res = xq_cloudbook::query_board_at(&endpoint, &fen);
            let _ = tx.send(res);
        });

        let result = match rx.recv_timeout(budget) {
            Ok(Ok(q)) => q,
            Ok(Err(e)) => return Err(BookError::Network(e)),
            Err(_) => return Err(BookError::Timeout),
        };

        let mut entries = Vec::new();
        for cm in result.moves {
            let Some(mv) = Move::from_uci(&cm.uci) else {
                continue;
            };
            if !legal.contains(&mv) {
                continue;
            }
            let score = cm.score.unwrap_or(0);
            let wr = cm
                .winrate
                .as_deref()
                .and_then(|s| s.parse::<f64>().ok())
                .unwrap_or(50.0);
            let weight = (wr.max(1.0) / 50.0) * (1.0 + (score.max(-200) + 200) as f64 / 200.0);
            entries.push(BookCandidate {
                uci: cm.uci,
                score,
                wins: 0,
                draws: 0,
                losses: 0,
                count: 1,
                weight: weight.max(0.01),
            });
        }
        if entries.is_empty() {
            return Ok(None);
        }
        Ok(Some(BookCandidates {
            source: MoveSourceId::CloudBook,
            entries,
        }))
    }
}
