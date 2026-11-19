//! Minimal PGN headers + ICCS move list (XiangqiX).
//!
//! Interchange follows xqbase PGN-XQ: `[Game "Chinese Chess"]`, `Red`/`Black`,
//! optional `Format "ICCS"`. Internal move tokens are UCI/ICCS without hyphens
//! (e.g. `h2e2`), matching the engine wire format.

use std::collections::BTreeMap;
use xq_rules::{annotator_tag, Move, Position};

pub mod tree;
pub use tree::{BoardShape, MoveNode, MoveTree, PgnDialect};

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
    /// Optional red-advantage centipawns after each move (parallel to `moves`).
    /// Populated from `{%eval …}` comments when present; ignored by replay.
    pub evals_cp: Vec<Option<i32>>,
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
        // Strip brace comments and parenthetical RAV variations; capture mainline {%eval …}.
        let (body_clean, evals) = strip_variations_and_comments(&body);
        let mut eval_iter = evals.into_iter();
        let mut pos = game
            .headers
            .get("FEN")
            .and_then(|f| Position::from_fen(f).ok())
            .unwrap_or_else(Position::start);
        for tok in body_clean.split_whitespace() {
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
            let after_num = t.trim_start_matches(|c: char| c.is_ascii_digit() || c == '.');
            let core = after_num.trim_end_matches(['!', '?']);
            if core.is_empty() || core.starts_with('$') {
                continue;
            }
            // Accept hyphenated ICCS (H2-E2) or Chinese WXF notation (`炮二平五`).
            let normalized = normalize_move_token(core);
            if let Some(mv) = Move::from_uci(&normalized) {
                game.moves.push(normalized);
                let _ = pos.apply(mv);
                game.evals_cp.push(eval_iter.next().flatten());
            } else if let Some(mv) = pos.parse_wxf_move(core) {
                game.moves.push(mv.to_uci());
                let _ = pos.apply(mv);
                game.evals_cp.push(eval_iter.next().flatten());
            }
        }
        // Drop trailing unpaired eval markers.
        game.evals_cp.truncate(game.moves.len());
        while game.evals_cp.len() < game.moves.len() {
            game.evals_cp.push(None);
        }
        Ok(game)
    }

    /// Split a multi-game PGN by starting a new game when a tag block follows movetext.
    pub fn parse_multi(text: &str) -> Result<Vec<Self>, String> {
        split_pgn_chunks(text)
            .into_iter()
            .map(|chunk| Game::parse(&chunk))
            .collect()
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
        headers
            .entry("Annotator".into())
            .or_insert_with(annotator_tag);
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
            if let Some(Some(cp)) = self.evals_cp.get(i) {
                out.push_str(&format!(" {{%eval {}}}", format_eval_cp(*cp)));
            }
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
        let n = moves.len();
        let mut g = Game {
            headers,
            moves,
            result: result.clone(),
            evals_cp: vec![None; n],
        };
        if let Some(r) = result {
            g.headers.insert("Result".into(), r);
        }
        g
    }

    /// Like [`from_moves`], with optional red-advantage cp after each move.
    pub fn from_moves_with_evals(
        moves: Vec<String>,
        result: Option<String>,
        headers: BTreeMap<String, String>,
        evals_cp: Vec<Option<i32>>,
    ) -> Self {
        let mut g = Self::from_moves(moves, result, headers);
        g.evals_cp = evals_cp;
        g.evals_cp.resize(g.moves.len(), None);
        g
    }
}

pub(crate) fn split_pgn_chunks(text: &str) -> Vec<String> {
    let mut chunks = Vec::new();
    let mut buf = String::new();
    let mut after_movetext = false;

    for raw in text.lines() {
        let line = raw.trim();
        let is_tag = line.starts_with('[') && !line.starts_with("[%") && line.contains(']');
        if is_tag && after_movetext {
            let chunk = buf.trim();
            if !chunk.is_empty() {
                chunks.push(chunk.to_string());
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
        chunks.push(chunk.to_string());
    }
    chunks
}

pub(crate) fn normalize_move_token(tok: &str) -> String {
    let lower = tok.to_ascii_lowercase();
    if Move::from_uci(&lower).is_some() {
        return lower;
    }
    // H2-E2 / h2-e2 → h2e2
    let compact: String = lower.chars().filter(|c| *c != '-').collect();
    compact
}

/// Remove nested `(...)` RAV variations and `{…}` comments; return cleaned
/// mainline text + ordered `%eval` values from the mainline.
fn strip_variations_and_comments(body: &str) -> (String, Vec<Option<i32>>) {
    let mut out = String::with_capacity(body.len());
    let mut evals = Vec::new();
    let mut chars = body.chars().peekable();
    let mut paren_depth: usize = 0;
    while let Some(c) = chars.next() {
        if c == '{' {
            let mut inner = String::new();
            for c2 in chars.by_ref() {
                if c2 == '}' {
                    break;
                }
                inner.push(c2);
            }
            if paren_depth == 0 {
                evals.push(parse_eval_comment(&inner));
                out.push(' ');
            }
        } else if c == '(' {
            paren_depth += 1;
            if paren_depth == 1 {
                out.push(' ');
            }
        } else if c == ')' {
            if paren_depth > 0 {
                paren_depth -= 1;
                if paren_depth == 0 {
                    out.push(' ');
                }
            }
        } else if paren_depth == 0 {
            out.push(c);
        }
    }
    (out, evals)
}

fn parse_eval_comment(inner: &str) -> Option<i32> {
    let trimmed = inner.trim();
    let rest = trimmed
        .strip_prefix("%eval")
        .or_else(|| trimmed.strip_prefix("%Eval"))?;
    let token = rest.split_whitespace().next()?;
    if let Some(mate) = token.strip_prefix('#') {
        let n: i32 = mate.parse().ok()?;
        let ply = n.unsigned_abs() as i32;
        let sign = if n >= 0 { 1 } else { -1 };
        return Some(sign * (100_000 - ply));
    }
    let pawns: f64 = token.parse().ok()?;
    Some((pawns * 100.0).round() as i32)
}

pub(crate) fn format_eval_cp(cp: i32) -> String {
    let abs = cp.unsigned_abs();
    if abs >= 99_000 {
        let ply = 100_000i32.saturating_sub(abs as i32);
        if cp >= 0 {
            format!("#{ply}")
        } else {
            format!("#-{ply}")
        }
    } else {
        let pawns = cp as f64 / 100.0;
        if pawns >= 0.0 {
            format!("+{pawns:.2}")
        } else {
            format!("{pawns:.2}")
        }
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
        assert!(text.contains("[Annotator \"XiangqiX https://xiangqix.com\"]"));
        assert!(text.contains("[Red \"红\"]"));
        assert!(text.contains("[Black \"黑\"]"));
        let back = Game::parse(&text).unwrap();
        assert_eq!(back.moves, g.moves);
        assert_eq!(back.result.as_deref(), Some("1-0"));
        assert_eq!(back.header("Red"), Some("红"));
        assert_eq!(
            back.header("Annotator"),
            Some("XiangqiX https://xiangqix.com")
        );
    }

    #[test]
    fn export_preserves_caller_annotator() {
        let mut headers = BTreeMap::new();
        headers.insert("Annotator".into(), "自定义注释者".into());
        let text = Game::from_moves(vec!["h2e2".into()], Some("*".into()), headers).export();
        assert!(text.contains("[Annotator \"自定义注释者\"]"));
        assert!(!text.contains("xiangqix.com"));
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

    #[test]
    fn eval_comment_roundtrip() {
        let g = Game::from_moves_with_evals(
            vec!["h2e2".into(), "h9g7".into()],
            Some("*".into()),
            BTreeMap::new(),
            vec![Some(42), Some(-15)],
        );
        let text = g.export();
        assert!(text.contains("{%eval +0.42}"));
        assert!(text.contains("{%eval -0.15}"));
        let back = Game::parse(&text).unwrap();
        assert_eq!(back.moves, g.moves);
        assert_eq!(back.evals_cp, vec![Some(42), Some(-15)]);
    }

    #[test]
    fn parse_chinese_wxf_and_rav_pgn() {
        let pgn = r#"
[Game "Chinese Chess"]
[Event "WXF Test"]
[Result "*"]

1. 炮二平五! ( 1. 相三进五 ) 马8进7 2. 马二进三 *
"#;
        let g = Game::parse(pgn).unwrap();
        assert_eq!(g.moves, vec!["h2e2", "h9g7", "h0g2"]);
        let exported = g.export();
        let roundtrip = Game::parse(&exported).unwrap();
        assert_eq!(roundtrip.moves, g.moves);
    }

    #[test]
    fn move_tree_roundtrips_nested_rav_eval_shapes_nags_in_both_dialects() {
        let pgn = r#"
[Game "Chinese Chess"]
[Event "Rich Tree Test"]
[Result "*"]

1. 炮二平五! {中炮开局 [%eval +0.35] [%cal Gh2e2] [%csl Re9]} ( 1. 相三进五? {飞相局 [%eval +0.10]} 1... h9g7 ) 1... h9g7 2. h0g2 $5 {灵动 [%cal Rg0e2]} *
"#;
        let tree = MoveTree::parse(pgn).unwrap();
        // Root + 2 root children (h2e2 mainline, c0e2 alt) + nested children
        assert_eq!(tree.nodes[tree.root_id].children.len(), 2);
        let first_main = &tree.nodes[tree.nodes[tree.root_id].children[0]];
        assert_eq!(first_main.uci.as_deref(), Some("h2e2"));
        assert_eq!(first_main.wxf.as_deref(), Some("炮二平五"));
        assert_eq!(first_main.eval_cp, Some(35));
        assert_eq!(first_main.nags, vec![1]);
        assert!(first_main.comment.as_deref().unwrap().contains("中炮开局"));
        assert_eq!(
            first_main.shapes,
            vec![
                BoardShape::Arrow {
                    color: 'G',
                    from: "h2".into(),
                    to: "e2".into()
                },
                BoardShape::Circle {
                    color: 'R',
                    sq: "e9".into()
                }
            ]
        );

        let alt = &tree.nodes[tree.nodes[tree.root_id].children[1]];
        assert_eq!(alt.uci.as_deref(), Some("g0e2"));
        assert_eq!(alt.wxf.as_deref(), Some("相三进五"));
        assert_eq!(alt.nags, vec![2]);
        assert_eq!(alt.eval_cp, Some(10));
        // Alt has child h9g7 plus nested sibling c6c5? Wait: after 相三进五, h9g7 is inside alt's continuation, wait inside alt's comment `( 1... c6c5 )` wasn't parsed as RAV because it was inside `{ ... }`! Let's test explicit nested RAV outside braces below too.

        // Export & roundtrip in ICCS dialect
        let iccs_text = tree.export(PgnDialect::Iccs);
        assert!(iccs_text.contains("[Format \"ICCS\"]"));
        assert!(iccs_text.contains("[%eval +0.35]"));
        assert!(iccs_text.contains("[%cal Gh2e2]"));
        assert!(iccs_text.contains("[%csl Re9]"));
        let back_iccs = MoveTree::parse(&iccs_text).unwrap();
        assert_eq!(back_iccs.nodes.len(), tree.nodes.len());
        assert_eq!(back_iccs.to_game().moves, vec!["h2e2", "h9g7", "h0g2"]);

        // Export & roundtrip in Chinese WXF dialect + explicit nested RAV
        let nested_pgn = r#"
[Event "Nested RAV"]
[Result "1-0"]

1. 炮二平五 ( 1. 相三进五 c6c5 ( 1... h9g7 {正应} ) 2. 马八进七 ) h9g7 2. 马二进三 $3 1-0
"#;
        let nested = MoveTree::parse(nested_pgn).unwrap();
        let zh_text = nested.export(PgnDialect::Chinese);
        assert!(zh_text.contains("[Format \"Chinese\"]"));
        assert!(zh_text.contains("炮二平五"));
        assert!(zh_text.contains("相三进五"));
        assert!(zh_text.contains("$3"));
        let back_zh = MoveTree::parse(&zh_text).unwrap();
        assert_eq!(back_zh.nodes.len(), nested.nodes.len());
        assert_eq!(back_zh.result.as_deref(), Some("1-0"));
        assert_eq!(back_zh.to_game().moves, vec!["h2e2", "h9g7", "h0g2"]);
    }

    #[test]
    fn parse_multi_move_tree_preserves_variations_and_detects_annotations() {
        let multi = r#"
[Event "Plain"]
[Result "*"]

1. h2e2 h9g7 *

[Event "Annotated"]
[Result "1-0"]

1. h2e2 $1 {中炮} ( 1. g0e2 h9g7 ) 1... h9g7 1-0
"#;
        let trees = MoveTree::parse_multi(multi).unwrap();
        assert_eq!(trees.len(), 2);
        assert!(!trees[0].has_rich_annotations());
        assert!(trees[1].has_rich_annotations());
        assert_eq!(trees[1].nodes[trees[1].root_id].children.len(), 2);
        let first_main = &trees[1].nodes[trees[1].nodes[trees[1].root_id].children[0]];
        assert_eq!(first_main.nags, vec![1]);
        assert!(first_main.comment.as_deref().unwrap().contains("中炮"));
    }
}
