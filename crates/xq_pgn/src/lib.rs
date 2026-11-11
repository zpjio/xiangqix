//! Minimal PGN headers + ICCS move list (XiangqiX).
//!
//! Interchange follows xqbase PGN-XQ: `[Game "Chinese Chess"]`, `Red`/`Black`,
//! optional `Format "ICCS"`. Internal move tokens are UCI/ICCS without hyphens
//! (e.g. `h2e2`), matching the engine wire format.

use std::collections::BTreeMap;
use xq_rules::{Move, Position};

const TAG_ORDER: &[&str] = &[
    "Game",
    "Event",
    "Site",
    "Date",
    "Round",
    "RedTeam",
    "Red",
    "BlackTeam",
    "Black",
    "Result",
    "Opening",
    "Variation",
    "ECCO",
    "FEN",
    "Format",
];

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Game {
    pub headers: BTreeMap<String, String>,
    pub moves: Vec<String>, // ICCS/UCI tokens like h2e2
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
                let inner = line.trim_start_matches('[').trim_end_matches(']').trim();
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
            // Accept hyphenated ICCS (H2-E2) by normalizing to h2e2.
            let normalized = normalize_move_token(t);
            if Move::from_uci(&normalized).is_some() {
                game.moves.push(normalized);
            }
        }
        Ok(game)
    }

    /// Split a multi-game PGN by starting a new game when a tag block follows movetext.
    pub fn parse_multi(text: &str) -> Result<Vec<Self>, String> {
        let mut games = Vec::new();
        let mut buf = String::new();
        let mut after_movetext = false;

        for raw in text.lines() {
            let line = raw.trim();
            let is_tag = line.starts_with('[') && line.contains(']');
            if is_tag && after_movetext {
                let chunk = buf.trim();
                if !chunk.is_empty() {
                    games.push(Game::parse(chunk)?);
                }
                buf.clear();
                after_movetext = false;
            }
            if !line.is_empty() && !is_tag {
                after_movetext = true;
            }
            buf.push_str(raw);
            buf.push('\n');
        }

        let chunk = buf.trim();
        if !chunk.is_empty() {
            games.push(Game::parse(chunk)?);
        }
        Ok(games)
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

    /// Build a PGN-XQ text with minimal required tags and ICCS/UCI movetext.
    pub fn export(&self) -> String {
        let mut headers = self.headers.clone();
        headers
            .entry("Game".into())
            .or_insert_with(|| "Chinese Chess".into());
        headers
            .entry("Format".into())
            .or_insert_with(|| "ICCS".into());
        let result = self
            .result
            .clone()
            .or_else(|| headers.get("Result").cloned())
            .unwrap_or_else(|| "*".into());
        headers.insert("Result".into(), result.clone());

        let mut out = String::new();
        let mut written = std::collections::HashSet::new();
        for key in TAG_ORDER {
            if let Some(v) = headers.get(*key) {
                out.push_str(&format!("[{key} \"{v}\"]\n"));
                written.insert(*key);
            }
        }
        for (k, v) in &headers {
            if written.contains(k.as_str()) {
                continue;
            }
            out.push_str(&format!("[{k} \"{v}\"]\n"));
        }
        out.push('\n');

        for (i, mv) in self.moves.iter().enumerate() {
            if i % 2 == 0 {
                out.push_str(&format!("{}. ", i / 2 + 1));
            }
            out.push_str(mv);
            out.push(' ');
        }
        out.push_str(&result);
        out.push('\n');
        out
    }

    pub fn export_multi(games: &[Game]) -> String {
        let mut out = String::new();
        for (i, g) in games.iter().enumerate() {
            if i > 0 {
                out.push('\n');
            }
            out.push_str(&g.export());
        }
        out
    }

    pub fn header(&self, key: &str) -> Option<&str> {
        self.headers.get(key).map(|s| s.as_str())
    }

    /// Construct a game from UCI moves and optional headers/result.
    pub fn from_moves(
        moves: Vec<String>,
        result: Option<String>,
        headers: BTreeMap<String, String>,
    ) -> Self {
        let mut g = Game {
            headers,
            moves,
            result: result.clone(),
        };
        if let Some(r) = result {
            g.headers.insert("Result".into(), r);
        }
        g
    }
}

fn normalize_move_token(tok: &str) -> String {
    let lower = tok.to_ascii_lowercase();
    if Move::from_uci(&lower).is_some() {
        return lower;
    }
    // H2-E2 / h2-e2 → h2e2
    let compact: String = lower.chars().filter(|c| *c != '-').collect();
    compact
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
    fn parse_hyphenated_iccs() {
        let text = r#"
[Game "Chinese Chess"]
[Format "ICCS"]
[Result "*"]

1. H2-E2 H9-G7
"#;
        let g = Game::parse(text).unwrap();
        assert_eq!(g.moves, vec!["h2e2", "h9g7"]);
    }

    #[test]
    fn parse_multi_two_games() {
        let text = r#"
[Game "Chinese Chess"]
[Event "A"]
[Red "甲"]
[Black "乙"]
[Result "1-0"]
[Format "ICCS"]

1. h2e2 h9g7 1-0

[Game "Chinese Chess"]
[Event "B"]
[Red "丙"]
[Black "丁"]
[Result "0-1"]
[Format "ICCS"]

1. h2e2 h7e7 0-1
"#;
        let games = Game::parse_multi(text).unwrap();
        assert_eq!(games.len(), 2);
        assert_eq!(games[0].header("Event"), Some("A"));
        assert_eq!(games[0].moves, vec!["h2e2", "h9g7"]);
        assert_eq!(games[0].result.as_deref(), Some("1-0"));
        assert_eq!(games[1].header("Event"), Some("B"));
        assert_eq!(games[1].moves, vec!["h2e2", "h7e7"]);
    }

    #[test]
    fn export_roundtrip_tags() {
        let mut headers = BTreeMap::new();
        headers.insert("Event".into(), "Fixture".into());
        headers.insert("Red".into(), "红".into());
        headers.insert("Black".into(), "黑".into());
        let g = Game::from_moves(
            vec!["h2e2".into(), "h9g7".into()],
            Some("1-0".into()),
            headers,
        );
        let text = g.export();
        assert!(text.contains("[Game \"Chinese Chess\"]"));
        assert!(text.contains("[Format \"ICCS\"]"));
        assert!(text.contains("[Red \"红\"]"));
        assert!(text.contains("[Black \"黑\"]"));
        let back = Game::parse(&text).unwrap();
        assert_eq!(back.moves, g.moves);
        assert_eq!(back.result.as_deref(), Some("1-0"));
        assert_eq!(back.header("Red"), Some("红"));
    }

    #[test]
    fn export_multi_joins_games() {
        let a = Game::from_moves(vec!["h2e2".into()], Some("*".into()), BTreeMap::new());
        let b = Game::from_moves(
            vec!["h2e2".into(), "h9g7".into()],
            Some("1-0".into()),
            BTreeMap::new(),
        );
        let text = Game::export_multi(&[a, b]);
        let games = Game::parse_multi(&text).unwrap();
        assert_eq!(games.len(), 2);
        assert_eq!(games[1].moves.len(), 2);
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

    #[test]
    fn fixtures_multi_pgn() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../fixtures/sample_multi.pgn"
        );
        let Ok(text) = fs::read_to_string(path) else {
            return;
        };
        let games = Game::parse_multi(&text).unwrap();
        assert!(games.len() >= 2);
        for g in &games {
            g.replay_from_start().unwrap();
        }
    }
}
