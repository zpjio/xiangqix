//! Minimal PGN headers + ICCS move list (XiangqiX).

use std::collections::BTreeMap;
use xq_rules::{Move, Position};

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Game {
    pub headers: BTreeMap<String, String>,
    pub moves: Vec<String>, // ICCS tokens like h2e2
    pub result: Option<String>,
}

impl Game {
    pub fn parse(text: &str) -> Result<Self, String> {
        let mut game = Game::default();
        let mut body = String::new();
        for raw in text.lines() {
            let line = raw.trim();
            if line.is_empty() {
                continue;
            }
            if line.starts_with('[') {
                let inner = line
                    .trim_start_matches('[')
                    .trim_end_matches(']')
                    .trim();
                let mut parts = inner.splitn(2, char::is_whitespace);
                let key = parts.next().unwrap_or("").to_string();
                let mut val = parts.next().unwrap_or("").trim().to_string();
                if val.starts_with('"') && val.ends_with('"') && val.len() >= 2 {
                    val = val[1..val.len() - 1].to_string();
                }
                if key == "Result" {
                    game.result = Some(val.clone());
                }
                game.headers.insert(key, val);
            } else {
                body.push_str(line);
                body.push(' ');
            }
        }
        for tok in body.split_whitespace() {
            let t = tok.trim_matches(|c| c == ';' || c == ',');
            if t.is_empty() {
                continue;
            }
            if matches!(t, "1-0" | "0-1" | "1/2-1/2" | "*") {
                game.result = Some(t.to_string());
                continue;
            }
            // skip move numbers: 1. 1... 
            if t.chars().all(|c| c.is_ascii_digit() || c == '.') {
                continue;
            }
            if Move::from_uci(t).is_some() {
                game.moves.push(t.to_string());
            }
        }
        Ok(game)
    }

    pub fn replay_from_start(&self) -> Result<Position, String> {
        let mut pos = if let Some(fen) = self.headers.get("FEN") {
            Position::from_fen(fen)?
        } else {
            Position::start()
        };
        for mv in &self.moves {
            let m = Move::from_uci(mv).ok_or_else(|| format!("bad move {mv}"))?;
            pos.apply(m)?;
        }
        Ok(pos)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn parse_simple_iccs_pgn() {
        let text = r#"
[Event "Test"]
[Result "*"]

1. h2e2 h9g7 2. e2e6
"#;
        let g = Game::parse(text).unwrap();
        assert_eq!(g.moves, vec!["h2e2", "h9g7", "e2e6"]);
        let pos = g.replay_from_start().unwrap();
        assert_eq!(pos.side_to_move, xq_rules::Color::Black);
    }

    #[test]
    fn fixtures_pgn() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/sample.pgn");
        let Ok(text) = fs::read_to_string(path) else {
            return;
        };
        let g = Game::parse(&text).unwrap();
        assert!(!g.moves.is_empty());
        g.replay_from_start().unwrap();
    }
}
