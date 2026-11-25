use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use xq_rules::{annotator_tag, Move, Position, START_FEN};

use crate::{
    format_eval_cp, format_pgn_tag_line, normalize_move_token, parse_pgn_tag_value_token, Game,
    TAG_ORDER,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum PgnDialect {
    Iccs,
    Chinese,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum BoardShape {
    Arrow {
        color: char,
        from: String,
        to: String,
    },
    Circle {
        color: char,
        sq: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MoveNode {
    pub id: usize,
    pub parent: Option<usize>,
    pub ply: u32,
    pub uci: Option<String>,
    pub wxf: Option<String>,
    pub comment: Option<String>,
    pub eval_cp: Option<i32>,
    pub nags: Vec<u8>,
    pub shapes: Vec<BoardShape>,
    pub children: Vec<usize>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MoveTree {
    pub headers: BTreeMap<String, String>,
    pub root_fen: String,
    pub nodes: Vec<MoveNode>,
    pub root_id: usize,
    pub result: Option<String>,
}

struct RavFrame {
    cur_node: usize,
    last_parent: usize,
    pos_at_cur: Position,
    pos_before_cur: Position,
}

enum Tok {
    OpenRav,
    CloseRav,
    Comment(String),
    Word(String),
}

fn tokenize_movetext(body: &str) -> Vec<Tok> {
    let mut out = Vec::new();
    let mut chars = body.chars().peekable();
    while let Some(c) = chars.next() {
        if c.is_whitespace() {
            continue;
        }
        if c == ';' {
            for ch in chars.by_ref() {
                if ch == '\n' {
                    break;
                }
            }
            continue;
        }
        if c == '{' {
            let mut inner = String::new();
            for ch in chars.by_ref() {
                if ch == '}' {
                    break;
                }
                inner.push(ch);
            }
            out.push(Tok::Comment(inner));
            continue;
        }
        if c == '(' {
            out.push(Tok::OpenRav);
            continue;
        }
        if c == ')' {
            out.push(Tok::CloseRav);
            continue;
        }
        let mut word = String::new();
        word.push(c);
        while let Some(&next) = chars.peek() {
            if next.is_whitespace() || matches!(next, '(' | ')' | '{' | '}' | ';') {
                break;
            }
            word.push(chars.next().unwrap());
        }
        out.push(Tok::Word(word));
    }
    out
}

fn parse_eval_token(token: &str) -> Option<i32> {
    let clean = token.trim().trim_end_matches([',', ';', ']']);
    if let Some(mate) = clean.strip_prefix('#') {
        let n: i32 = mate.parse().ok()?;
        let ply = n.unsigned_abs() as i32;
        let sign = if n >= 0 { 1 } else { -1 };
        return Some(sign * (100_000 - ply));
    }
    let pawns: f64 = clean.parse().ok()?;
    Some((pawns * 100.0).round() as i32)
}

fn parse_shape_color_char(ch: char) -> Option<char> {
    let up = ch.to_ascii_uppercase();
    if matches!(up, 'G' | 'R' | 'Y' | 'B') {
        Some(up)
    } else {
        None
    }
}

fn parse_comment_metadata(raw: &str) -> (Option<String>, Option<i32>, Vec<BoardShape>) {
    let mut eval_cp: Option<i32> = None;
    let mut shapes: Vec<BoardShape> = Vec::new();
    let mut prose = String::new();
    let mut rest = raw;

    while let Some(start) = rest.find("[%") {
        prose.push_str(&rest[..start]);
        let after_open = &rest[start + 2..];
        let Some(end) = after_open.find(']') else {
            rest = &rest[start..];
            break;
        };
        let tag = after_open[..end].trim();
        if let Some(val) = tag
            .strip_prefix("eval ")
            .or_else(|| tag.strip_prefix("Eval "))
        {
            if let Some(ev) = val.split_whitespace().next().and_then(parse_eval_token) {
                eval_cp = Some(ev);
            }
        } else if let Some(val) = tag
            .strip_prefix("cal ")
            .or_else(|| tag.strip_prefix("Cal "))
        {
            for item in val.split(',') {
                let t = item.trim();
                let mut cs = t.chars();
                if let Some(c) = cs.next().and_then(parse_shape_color_char) {
                    let coords: String = cs.collect();
                    let lower = coords.to_ascii_lowercase();
                    if lower.len() == 4 && Move::from_uci(&lower).is_some() {
                        shapes.push(BoardShape::Arrow {
                            color: c,
                            from: lower[0..2].to_string(),
                            to: lower[2..4].to_string(),
                        });
                    }
                }
            }
        } else if let Some(val) = tag
            .strip_prefix("csl ")
            .or_else(|| tag.strip_prefix("Csl "))
        {
            for item in val.split(',') {
                let t = item.trim();
                let mut cs = t.chars();
                if let Some(c) = cs.next().and_then(parse_shape_color_char) {
                    let coords: String = cs.collect();
                    let lower = coords.to_ascii_lowercase();
                    if lower.len() == 2 && xq_rules::Square::from_uci(&lower).is_some() {
                        shapes.push(BoardShape::Circle {
                            color: c,
                            sq: lower,
                        });
                    }
                }
            }
        }
        rest = &after_open[end + 1..];
    }
    prose.push_str(rest);

    let trimmed_prose = prose.trim();
    if eval_cp.is_none() {
        if let Some(ev_rest) = trimmed_prose
            .strip_prefix("%eval")
            .or_else(|| trimmed_prose.strip_prefix("%Eval"))
        {
            eval_cp = ev_rest.split_whitespace().next().and_then(parse_eval_token);
            let after_ev: String = ev_rest
                .split_whitespace()
                .skip(1)
                .collect::<Vec<_>>()
                .join(" ");
            let clean = if after_ev.is_empty() {
                None
            } else {
                Some(after_ev)
            };
            return (clean, eval_cp, shapes);
        }
    }

    let clean_prose = trimmed_prose
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let comment = if clean_prose.is_empty() {
        None
    } else {
        Some(clean_prose)
    };
    (comment, eval_cp, shapes)
}

fn trailing_nag_suffix(s: &str) -> (&str, Option<u8>) {
    let pairs = [
        ("!!", 3u8),
        ("??", 4u8),
        ("!?", 5u8),
        ("?!", 6u8),
        ("!", 1u8),
        ("?", 2u8),
    ];
    for (suf, code) in pairs {
        if let Some(core) = s.strip_suffix(suf) {
            return (core, Some(code));
        }
    }
    (s, None)
}

/// Strip trailing check/mate markers that some PGN exporters append to UCI/WXF tokens.
fn strip_check_mate_suffix(s: &str) -> &str {
    s.trim_end_matches(['+', '#'])
}

/// Heuristic: token looks like a move (UCI-ish or WXF-ish) rather than a result/NAG/annotation.
fn looks_like_move_token(s: &str) -> bool {
    if s.is_empty() {
        return false;
    }
    if matches!(s, "1-0" | "0-1" | "1/2-1/2" | "*") {
        return false;
    }
    if s.starts_with('$') {
        return false;
    }
    // UCI-like: file+rank pairs, optionally with dashes (h2e2 / h2-e2).
    let compact: String = s
        .chars()
        .filter(|c| *c != '-')
        .collect::<String>()
        .to_ascii_lowercase();
    if compact.len() == 4
        && compact.as_bytes()[0].is_ascii_alphabetic()
        && compact.as_bytes()[1].is_ascii_digit()
        && compact.as_bytes()[2].is_ascii_alphabetic()
        && compact.as_bytes()[3].is_ascii_digit()
    {
        return true;
    }
    // WXF / Chinese notation typically starts with a piece or digit marker.
    s.chars().next().is_some_and(|c| {
        c.is_alphabetic()
            || ('一'..='九').contains(&c)
            || ('１'..='９').contains(&c)
            || ('1'..='9').contains(&c)
            || matches!(c, '前' | '中' | '后')
    })
}

fn format_node_comment(node: &MoveNode) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    if let Some(c) = &node.comment {
        let t = c.trim();
        if !t.is_empty() {
            parts.push(t.to_string());
        }
    }
    if let Some(cp) = node.eval_cp {
        parts.push(format!("[%eval {}]", format_eval_cp(cp)));
    }
    let cal: Vec<String> = node
        .shapes
        .iter()
        .filter_map(|s| match s {
            BoardShape::Arrow { color, from, to } => Some(format!("{color}{from}{to}")),
            _ => None,
        })
        .collect();
    if !cal.is_empty() {
        parts.push(format!("[%cal {}]", cal.join(",")));
    }
    let csl: Vec<String> = node
        .shapes
        .iter()
        .filter_map(|s| match s {
            BoardShape::Circle { color, sq } => Some(format!("{color}{sq}")),
            _ => None,
        })
        .collect();
    if !csl.is_empty() {
        parts.push(format!("[%csl {}]", csl.join(",")));
    }
    if parts.is_empty() {
        None
    } else {
        Some(format!("{{{}}}", parts.join(" ")))
    }
}

impl MoveTree {
    pub fn empty(root_fen: String) -> Self {
        Self {
            headers: BTreeMap::new(),
            root_fen,
            nodes: vec![MoveNode {
                id: 0,
                parent: None,
                ply: 0,
                uci: None,
                wxf: None,
                comment: None,
                eval_cp: None,
                nags: Vec::new(),
                shapes: Vec::new(),
                children: Vec::new(),
            }],
            root_id: 0,
            result: None,
        }
    }

    pub fn parse(text: &str) -> Result<Self, String> {
        let mut headers = BTreeMap::new();
        let mut result: Option<String> = None;
        let mut body = String::new();

        for raw in text.lines() {
            let line = raw.trim();
            if line.is_empty() {
                continue;
            }
            if line.starts_with('[') && line.ends_with(']') {
                let inner = line.trim_start_matches('[').trim_end_matches(']').trim();
                let mut parts = inner.splitn(2, char::is_whitespace);
                let key = parts.next().unwrap_or("").to_string();
                let val = parse_pgn_tag_value_token(parts.next().unwrap_or(""));
                if key == "Result" {
                    result = Some(val.clone());
                }
                if !key.is_empty() {
                    headers.insert(key, val);
                }
            } else {
                body.push_str(line);
                body.push(' ');
            }
        }

        let (start_pos, root_fen) = if let Some(fen_str) = headers.get("FEN") {
            match Position::from_fen(fen_str) {
                Ok(pos) => (pos, fen_str.clone()),
                Err(e) => {
                    return Err(format!("invalid FEN header: {e}"));
                }
            }
        } else {
            (Position::start(), START_FEN.to_string())
        };

        let mut tree = Self::empty(root_fen);
        tree.headers = headers;
        tree.result = result;

        let mut cur_node: usize = tree.root_id;
        let mut last_parent: usize = tree.root_id;
        let mut pos_at_cur = start_pos.clone();
        let mut pos_before_cur = start_pos;
        let mut stack: Vec<RavFrame> = Vec::new();
        let mut skipped_moves: u32 = 0;

        for tok in tokenize_movetext(&body) {
            match tok {
                Tok::OpenRav => {
                    stack.push(RavFrame {
                        cur_node,
                        last_parent,
                        pos_at_cur: pos_at_cur.clone(),
                        pos_before_cur: pos_before_cur.clone(),
                    });
                    cur_node = last_parent;
                    pos_at_cur = pos_before_cur.clone();
                    last_parent = tree.nodes[cur_node].parent.unwrap_or(tree.root_id);
                }
                Tok::CloseRav => {
                    if let Some(frame) = stack.pop() {
                        cur_node = frame.cur_node;
                        last_parent = frame.last_parent;
                        pos_at_cur = frame.pos_at_cur;
                        pos_before_cur = frame.pos_before_cur;
                    }
                }
                Tok::Comment(raw_comment) => {
                    let (prose, ev, mut shapes) = parse_comment_metadata(&raw_comment);
                    let n = &mut tree.nodes[cur_node];
                    if let Some(p) = prose {
                        n.comment = Some(match &n.comment {
                            Some(existing) if !existing.is_empty() => format!("{existing} {p}"),
                            _ => p,
                        });
                    }
                    if ev.is_some() {
                        n.eval_cp = ev;
                    }
                    if !shapes.is_empty() {
                        n.shapes.append(&mut shapes);
                    }
                }
                Tok::Word(raw_word) => {
                    let t = raw_word.trim_matches(|c| c == ';' || c == ',');
                    if t.is_empty() {
                        continue;
                    }
                    if matches!(t, "1-0" | "0-1" | "1/2-1/2" | "*") {
                        if stack.is_empty() {
                            tree.result = Some(t.to_string());
                        }
                        continue;
                    }
                    if let Some(nag_num) = t.strip_prefix('$').and_then(|s| s.parse::<u8>().ok()) {
                        tree.nodes[cur_node].nags.push(nag_num);
                        continue;
                    }
                    if t.chars().all(|c| c.is_ascii_digit() || c == '.') {
                        continue;
                    }
                    let after_num = t.trim_start_matches(|c: char| c.is_ascii_digit() || c == '.');
                    if after_num.is_empty() {
                        continue;
                    }
                    let (core_raw, inline_nag) = trailing_nag_suffix(after_num);
                    if core_raw.is_empty() {
                        if let Some(code) = inline_nag {
                            tree.nodes[cur_node].nags.push(code);
                        }
                        continue;
                    }
                    let core = strip_check_mate_suffix(core_raw);
                    if core.is_empty() {
                        if let Some(code) = inline_nag {
                            tree.nodes[cur_node].nags.push(code);
                        }
                        continue;
                    }

                    let normalized = normalize_move_token(core);
                    let parsed_mv =
                        Move::from_uci(&normalized).or_else(|| pos_at_cur.parse_wxf_move(core));
                    if let Some(mv) = parsed_mv {
                        let wxf = pos_at_cur.format_wxf(mv).ok();
                        let mut next_pos = pos_at_cur.clone();
                        if next_pos.apply(mv).is_ok() {
                            let new_id = tree.nodes.len();
                            let ply = tree.nodes[cur_node].ply + 1;
                            tree.nodes.push(MoveNode {
                                id: new_id,
                                parent: Some(cur_node),
                                ply,
                                uci: Some(mv.to_uci()),
                                wxf,
                                comment: None,
                                eval_cp: None,
                                nags: inline_nag.into_iter().collect(),
                                shapes: Vec::new(),
                                children: Vec::new(),
                            });
                            tree.nodes[cur_node].children.push(new_id);
                            last_parent = cur_node;
                            pos_before_cur = pos_at_cur;
                            pos_at_cur = next_pos;
                            cur_node = new_id;
                        } else {
                            skipped_moves = skipped_moves.saturating_add(1);
                        }
                    } else if looks_like_move_token(core) {
                        // Looks like a move but could not be parsed — do not silently drop.
                        skipped_moves = skipped_moves.saturating_add(1);
                    }
                }
            }
        }

        if skipped_moves > 0 {
            return Err(format!(
                "PGN contains {skipped_moves} illegal move(s) that could not be applied"
            ));
        }

        Ok(tree)
    }

    pub fn parse_multi(text: &str) -> Result<Vec<Self>, String> {
        crate::split_pgn_chunks(text)
            .into_iter()
            .map(|chunk| Self::parse(&chunk))
            .collect()
    }

    /// Return `true` when the tree carries metadata beyond plain mainline moves
    /// (variations, comments, eval scores, NAGs, or board shapes).
    pub fn has_rich_annotations(&self) -> bool {
        self.nodes.iter().any(|n| {
            n.children.len() > 1
                || n.comment.as_deref().is_some_and(|c| !c.trim().is_empty())
                || n.eval_cp.is_some()
                || !n.nags.is_empty()
                || !n.shapes.is_empty()
        })
    }

    pub fn from_game(game: &Game) -> Result<Self, String> {
        let root_fen = game
            .headers
            .get("FEN")
            .cloned()
            .unwrap_or_else(|| START_FEN.to_string());
        let mut pos = Position::from_fen(&root_fen).unwrap_or_else(|_| Position::start());
        let mut tree = Self::empty(root_fen);
        tree.headers = game.headers.clone();
        tree.result = game.result.clone();

        let mut cur = tree.root_id;
        for (idx, uci) in game.moves.iter().enumerate() {
            let mv = Move::from_uci(uci).ok_or_else(|| format!("bad move {uci}"))?;
            let wxf = pos.format_wxf(mv).ok();
            pos.apply(mv)?;
            let new_id = tree.nodes.len();
            let eval_cp = game.evals_cp.get(idx).copied().flatten();
            tree.nodes.push(MoveNode {
                id: new_id,
                parent: Some(cur),
                ply: (idx + 1) as u32,
                uci: Some(mv.to_uci()),
                wxf,
                comment: None,
                eval_cp,
                nags: Vec::new(),
                shapes: Vec::new(),
                children: Vec::new(),
            });
            tree.nodes[cur].children.push(new_id);
            cur = new_id;
        }
        Ok(tree)
    }

    pub fn to_game(&self) -> Game {
        let mut moves = Vec::new();
        let mut evals_cp = Vec::new();
        let mut cur = self.root_id;
        while let Some(&first_child) = self.nodes[cur].children.first() {
            let n = &self.nodes[first_child];
            if let Some(u) = &n.uci {
                moves.push(u.clone());
                evals_cp.push(n.eval_cp);
            }
            cur = first_child;
        }
        let mut headers = self.headers.clone();
        if self.root_fen != START_FEN {
            headers
                .entry("FEN".into())
                .or_insert_with(|| self.root_fen.clone());
        }
        Game::from_moves_with_evals(moves, self.result.clone(), headers, evals_cp)
    }

    pub fn export(&self, dialect: PgnDialect) -> String {
        let mut headers = self.headers.clone();
        headers
            .entry("Game".into())
            .or_insert_with(|| "Chinese Chess".into());
        headers.insert(
            "Format".into(),
            match dialect {
                PgnDialect::Iccs => "ICCS".into(),
                PgnDialect::Chinese => "Chinese".into(),
            },
        );
        headers
            .entry("Annotator".into())
            .or_insert_with(annotator_tag);
        if self.root_fen != START_FEN {
            headers
                .entry("FEN".into())
                .or_insert_with(|| self.root_fen.clone());
        }
        let result = self
            .result
            .clone()
            .or_else(|| headers.get("Result").cloned())
            .unwrap_or_else(|| "*".into());
        headers.insert("Result".into(), result.clone());

        let mut out = String::new();
        let mut written = HashSet::new();
        for key in TAG_ORDER {
            if let Some(v) = headers.get(*key) {
                out.push_str(&format_pgn_tag_line(key, v));
                written.insert(*key);
            }
        }
        for (k, v) in &headers {
            if written.contains(k.as_str()) {
                continue;
            }
            out.push_str(&format_pgn_tag_line(k, v));
        }
        out.push('\n');

        let mut body_tokens: Vec<String> = Vec::new();
        if let Some(root_cmt) = format_node_comment(&self.nodes[self.root_id]) {
            body_tokens.push(root_cmt);
        }
        if let Some(&first_child) = self.nodes[self.root_id].children.first() {
            self.export_line(
                first_child,
                &self.nodes[self.root_id].children[1..],
                true,
                dialect,
                &mut body_tokens,
            );
        }
        body_tokens.push(result);
        out.push_str(&body_tokens.join(" "));
        out.push('\n');
        out
    }

    fn export_line(
        &self,
        start_child: usize,
        sibling_alts: &[usize],
        mut force_move_num: bool,
        dialect: PgnDialect,
        out: &mut Vec<String>,
    ) {
        let mut cur_id = start_child;
        let mut cur_alts = sibling_alts;
        loop {
            let node = &self.nodes[cur_id];
            let move_no = node.ply.div_ceil(2);
            let is_red = node.ply % 2 == 1;
            if is_red {
                out.push(format!("{move_no}."));
            } else if force_move_num {
                out.push(format!("{move_no}..."));
            }
            force_move_num = false;

            let tok = match dialect {
                PgnDialect::Iccs => node.uci.clone().or_else(|| node.wxf.clone()),
                PgnDialect::Chinese => node.wxf.clone().or_else(|| node.uci.clone()),
            }
            .unwrap_or_default();
            if !tok.is_empty() {
                out.push(tok);
            }
            for &nag in &node.nags {
                out.push(format!("${nag}"));
            }
            if let Some(cmt) = format_node_comment(node) {
                out.push(cmt);
                force_move_num = true;
            }

            for &alt_id in cur_alts {
                out.push("(".into());
                self.export_line(alt_id, &[], true, dialect, out);
                out.push(")".into());
                force_move_num = true;
            }

            if let Some(&next_main) = node.children.first() {
                cur_id = next_main;
                cur_alts = &node.children[1..];
            } else {
                break;
            }
        }
    }
}
