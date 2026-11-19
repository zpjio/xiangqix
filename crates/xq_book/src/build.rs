use std::path::Path;

use serde::{Deserialize, Serialize};
use xq_pgn::Game;
use xq_rules::{Color, Move, Position};

use crate::local::LocalBook;
use crate::BookError;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildStats {
    pub games_processed: usize,
    pub moves_indexed: usize,
    pub unique_entries: u64,
}

/// Build or append a `.xqbook.sqlite` opening book from multi-game PGN text.
pub fn build_from_pgn_text(
    pgn_text: &str,
    db_path: &Path,
    max_ply: u32,
) -> Result<BuildStats, BookError> {
    let games = Game::parse_multi(pgn_text).map_err(BookError::Build)?;
    let mut book = LocalBook::create_empty(db_path)?;
    let mut stats = BuildStats::default();

    for game in &games {
        let start_pos = match game.header("FEN") {
            Some(fen) => Position::from_fen(fen).map_err(BookError::Build)?,
            None => Position::start(),
        };
        let result_str = game
            .result
            .as_deref()
            .or_else(|| game.header("Result"))
            .unwrap_or("*");
        let mut pos = start_pos;
        let mut game_ok = false;

        for (ply_idx, mv_str) in game.moves.iter().enumerate() {
            if ply_idx as u32 >= max_ply {
                break;
            }
            let Some(mv) = Move::from_uci(mv_str) else {
                break;
            };
            if !pos.legal_moves().contains(&mv) {
                break;
            }
            let mover = pos.side_to_move;
            let (win, draw, loss) = match (result_str, mover) {
                ("1-0", Color::Red) | ("0-1", Color::Black) => (1, 0, 0),
                ("1-0", Color::Black) | ("0-1", Color::Red) => (0, 0, 1),
                ("1/2-1/2", _) => (0, 1, 0),
                _ => (0, 1, 0),
            };
            let eval_cp = game
                .evals_cp
                .get(ply_idx)
                .copied()
                .flatten()
                .map(|cp| if mover == Color::Red { cp } else { -cp })
                .unwrap_or_else(|| match (win, loss) {
                    (1, 0) => 40,
                    (0, 1) => -40,
                    _ => 0,
                });
            book.record_move(&pos, mv, win, draw, loss, eval_cp)?;
            if pos.apply(mv).is_err() {
                break;
            }
            stats.moves_indexed += 1;
            game_ok = true;
        }
        if game_ok {
            stats.games_processed += 1;
        }
    }

    stats.unique_entries = book.entry_count()?;
    Ok(stats)
}
