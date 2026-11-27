//! Parse UCI / UCCI engine → GUI lines (XiangqiX). No process I/O here.

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum EngineProtocol {
    #[default]
    Uci,
    Ucci,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ScoreBound {
    Exact,
    Lowerbound,
    Upperbound,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Score {
    Cp(i32),
    Mate(i32),
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Info {
    pub depth: Option<u32>,
    pub seldepth: Option<u32>,
    pub multipv: Option<u32>,
    pub score: Option<Score>,
    pub bound: Option<ScoreBound>,
    pub nodes: Option<u64>,
    pub nps: Option<u64>,
    pub hashfull: Option<u32>,
    pub time_ms: Option<u64>,
    pub pv: Vec<String>,
    /// Payload of `info string ...`, when the line is a text message rather than a search update.
    pub string: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BestMove {
    pub mv: String,
    pub ponder: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct EngineOption {
    pub name: String,
    pub opt_type: String,
    pub default: Option<String>,
    pub min: Option<String>,
    pub max: Option<String>,
    pub vars: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EngineLine {
    Id { key: String, value: String },
    UciOk,
    UcciOk,
    ReadyOk,
    Info(Info),
    BestMove(BestMove),
    Option(EngineOption),
    Other(String),
}

fn normalize_move_token(raw: &str) -> String {
    let b = raw.as_bytes();
    if b.len() == 5
        && b[2] == b'-'
        && b[0].is_ascii_alphabetic()
        && b[1].is_ascii_digit()
        && b[3].is_ascii_alphabetic()
        && b[4].is_ascii_digit()
    {
        let mut s = String::with_capacity(4);
        s.push((b[0] as char).to_ascii_lowercase());
        s.push(b[1] as char);
        s.push((b[3] as char).to_ascii_lowercase());
        s.push(b[4] as char);
        return s;
    }
    if b.len() == 4
        && b[0].is_ascii_alphabetic()
        && b[1].is_ascii_digit()
        && b[2].is_ascii_alphabetic()
        && b[3].is_ascii_digit()
    {
        return raw.to_ascii_lowercase();
    }
    raw.to_string()
}

pub fn parse_line(line: &str) -> EngineLine {
    let line = line.trim();
    if line.is_empty() {
        return EngineLine::Other(String::new());
    }
    let mut parts = line.split_whitespace();
    let cmd = parts.next().unwrap_or("");
    match cmd {
        "uciok" => EngineLine::UciOk,
        "ucciok" => EngineLine::UcciOk,
        "readyok" => EngineLine::ReadyOk,
        "id" => {
            let key = parts.next().unwrap_or("").to_string();
            let value = parts.collect::<Vec<_>>().join(" ");
            EngineLine::Id { key, value }
        }
        "bestmove" => {
            let mv = normalize_move_token(parts.next().unwrap_or(""));
            let mut ponder = None;
            if parts.next() == Some("ponder") {
                ponder = parts.next().map(normalize_move_token);
            }
            EngineLine::BestMove(BestMove { mv, ponder })
        }
        "nobestmove" => EngineLine::BestMove(BestMove {
            mv: "(none)".to_string(),
            ponder: None,
        }),
        "option" => EngineLine::Option(parse_option(line)),
        "info" => EngineLine::Info(parse_info(line)),
        _ => EngineLine::Other(line.to_string()),
    }
}

fn parse_info(line: &str) -> Info {
    let mut info = Info::default();
    let tokens: Vec<&str> = line.split_whitespace().collect();
    let mut i = 1; // skip "info"
    while i < tokens.len() {
        match tokens[i] {
            "depth" => {
                i += 1;
                info.depth = tokens.get(i).and_then(|t| t.parse().ok());
            }
            "seldepth" => {
                i += 1;
                info.seldepth = tokens.get(i).and_then(|t| t.parse().ok());
            }
            "multipv" => {
                i += 1;
                info.multipv = tokens.get(i).and_then(|t| t.parse().ok());
            }
            "nodes" => {
                i += 1;
                info.nodes = tokens.get(i).and_then(|t| t.parse().ok());
            }
            "nps" => {
                i += 1;
                info.nps = tokens.get(i).and_then(|t| t.parse().ok());
            }
            "hashfull" => {
                i += 1;
                info.hashfull = tokens.get(i).and_then(|t| t.parse().ok());
            }
            "time" => {
                i += 1;
                info.time_ms = tokens.get(i).and_then(|t| t.parse().ok());
            }
            "score" => {
                match tokens.get(i + 1).copied() {
                    Some("cp") => {
                        if let Some(val) = tokens.get(i + 2).and_then(|t| t.parse::<i32>().ok()) {
                            i += 2;
                            info.score = Some(Score::Cp(val));
                        } else {
                            i += 1;
                        }
                    }
                    Some("mate") => {
                        if let Some(val) = tokens.get(i + 2).and_then(|t| t.parse::<i32>().ok()) {
                            i += 2;
                            info.score = Some(Score::Mate(val));
                        } else {
                            i += 1;
                        }
                    }
                    Some(tok) => {
                        // UCCI engines may emit `score 45 pv ...` without `cp`.
                        if let Ok(val) = tok.parse::<i32>() {
                            i += 1;
                            info.score = Some(Score::Cp(val));
                        }
                    }
                    None => {}
                }
                if info.score.is_some() {
                    match tokens.get(i + 1).copied() {
                        Some("upperbound") => {
                            i += 1;
                            info.bound = Some(ScoreBound::Upperbound);
                        }
                        Some("lowerbound") => {
                            i += 1;
                            info.bound = Some(ScoreBound::Lowerbound);
                        }
                        _ => {
                            if info.bound.is_none() {
                                info.bound = Some(ScoreBound::Exact);
                            }
                        }
                    }
                }
            }
            "upperbound" => {
                info.bound = Some(ScoreBound::Upperbound);
            }
            "lowerbound" => {
                info.bound = Some(ScoreBound::Lowerbound);
            }
            "pv" => {
                info.pv = tokens[i + 1..]
                    .iter()
                    .map(|s| normalize_move_token(s))
                    .collect();
                break;
            }
            "string" => {
                info.string = Some(tokens[i + 1..].join(" "));
                break;
            }
            _ => {}
        }
        i += 1;
    }
    info
}

fn is_option_keyword(token: &str) -> bool {
    matches!(token, "name" | "type" | "default" | "min" | "max" | "var")
}

fn parse_option(line: &str) -> EngineOption {
    // UCI:  option name Threads type spin default 1 min 1 max 512
    // UCCI: option hashsize type spin min 16 max 4096 default 256
    let tokens: Vec<&str> = line.split_whitespace().collect();
    let mut name = String::new();
    let mut opt_type = String::new();
    let mut default = None;
    let mut min = None;
    let mut max = None;
    let mut vars = Vec::new();
    let mut i = 1;
    if tokens.get(1).is_some_and(|t| *t != "name" && *t != "type") {
        let mut parts = Vec::new();
        while i < tokens.len() && !is_option_keyword(tokens[i]) {
            parts.push(tokens[i]);
            i += 1;
        }
        name = parts.join(" ");
    }
    while i < tokens.len() {
        match tokens[i] {
            "name" => {
                i += 1;
                let mut parts = Vec::new();
                while i < tokens.len() && !is_option_keyword(tokens[i]) {
                    parts.push(tokens[i]);
                    i += 1;
                }
                name = parts.join(" ");
                continue;
            }
            "type" => {
                i += 1;
                opt_type = tokens.get(i).unwrap_or(&"").to_string();
            }
            "default" => {
                i += 1;
                let mut parts = Vec::new();
                while i < tokens.len() && !is_option_keyword(tokens[i]) {
                    parts.push(tokens[i]);
                    i += 1;
                }
                if !parts.is_empty() {
                    default = Some(parts.join(" "));
                }
                continue;
            }
            "min" => {
                i += 1;
                min = tokens.get(i).map(|s| (*s).to_string());
            }
            "max" => {
                i += 1;
                max = tokens.get(i).map(|s| (*s).to_string());
            }
            "var" => {
                i += 1;
                let mut parts = Vec::new();
                while i < tokens.len() && !is_option_keyword(tokens[i]) {
                    parts.push(tokens[i]);
                    i += 1;
                }
                if !parts.is_empty() {
                    vars.push(parts.join(" "));
                }
                continue;
            }
            _ => {}
        }
        i += 1;
    }
    EngineOption {
        name,
        opt_type,
        default,
        min,
        max,
        vars,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn parse_bestmove_ponder() {
        match parse_line("bestmove h2e2 ponder h9g7") {
            EngineLine::BestMove(b) => {
                assert_eq!(b.mv, "h2e2");
                assert_eq!(b.ponder.as_deref(), Some("h9g7"));
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn parse_info_string_keeps_eval_mode() {
        match parse_line("info string eval mode=nnue stm=Red cp=70") {
            EngineLine::Info(i) => {
                assert_eq!(i.string.as_deref(), Some("eval mode=nnue stm=Red cp=70"));
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn parse_info_multipv() {
        let line = "info depth 12 seldepth 18 multipv 1 score cp 42 nodes 1000 nps 50000 hashfull 120 time 20 pv h2e2 h9g7";
        match parse_line(line) {
            EngineLine::Info(i) => {
                assert_eq!(i.depth, Some(12));
                assert_eq!(i.multipv, Some(1));
                assert_eq!(i.score, Some(Score::Cp(42)));
                assert_eq!(i.hashfull, Some(120));
                assert_eq!(i.pv, vec!["h2e2", "h9g7"]);
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn parse_ucci_score_without_cp_preserves_pv() {
        let line = "info depth 12 score 45 pv h2e2 h9g7";
        match parse_line(line) {
            EngineLine::Info(i) => {
                assert_eq!(i.depth, Some(12));
                assert_eq!(i.score, Some(Score::Cp(45)));
                assert_eq!(i.bound, Some(ScoreBound::Exact));
                assert_eq!(i.pv, vec!["h2e2", "h9g7"]);
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn parse_upperbound_and_lowerbound() {
        let line = "info depth 14 multipv 1 score cp 88 lowerbound pv h2e2";
        match parse_line(line) {
            EngineLine::Info(i) => {
                assert_eq!(i.score, Some(Score::Cp(88)));
                assert_eq!(i.bound, Some(ScoreBound::Lowerbound));
                assert_eq!(i.pv, vec!["h2e2"]);
            }
            other => panic!("{other:?}"),
        }

        let upper = "info depth 10 score cp -30 upperbound pv b0c2";
        match parse_line(upper) {
            EngineLine::Info(i) => {
                assert_eq!(i.score, Some(Score::Cp(-30)));
                assert_eq!(i.bound, Some(ScoreBound::Upperbound));
                assert_eq!(i.pv, vec!["b0c2"]);
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn parse_ucci_protocol_lines_and_options() {
        assert_eq!(parse_line("ucciok"), EngineLine::UcciOk);
        match parse_line("nobestmove") {
            EngineLine::BestMove(b) => {
                assert_eq!(b.mv, "(none)");
                assert_eq!(b.ponder, None);
            }
            other => panic!("{other:?}"),
        }
        match parse_line("option hashsize type spin min 16 max 4096 default 256") {
            EngineLine::Option(opt) => {
                assert_eq!(opt.name, "hashsize");
                assert_eq!(opt.opt_type, "spin");
                assert_eq!(opt.min.as_deref(), Some("16"));
                assert_eq!(opt.max.as_deref(), Some("4096"));
                assert_eq!(opt.default.as_deref(), Some("256"));
            }
            other => panic!("{other:?}"),
        }
        match parse_line("option style type combo var solid var normal var risky default normal") {
            EngineLine::Option(opt) => {
                assert_eq!(opt.name, "style");
                assert_eq!(opt.opt_type, "combo");
                assert_eq!(opt.vars, vec!["solid", "normal", "risky"]);
                assert_eq!(opt.default.as_deref(), Some("normal"));
            }
            other => panic!("{other:?}"),
        }
        match parse_line("bestmove H2-E2 ponder H9-G7") {
            EngineLine::BestMove(b) => {
                assert_eq!(b.mv, "h2e2");
                assert_eq!(b.ponder.as_deref(), Some("h9g7"));
            }
            other => panic!("{other:?}"),
        }
        match parse_line("info depth 10 score 30 pv H2-E2 H9G7 b0-c2") {
            EngineLine::Info(i) => {
                assert_eq!(i.pv, vec!["h2e2", "h9g7", "b0c2"]);
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn parse_option_multi_word_default_and_var() {
        let line = "option name Opening Book Path type string default /Users/Alice Smith/My Books/main book.bin";
        match parse_line(line) {
            EngineLine::Option(opt) => {
                assert_eq!(opt.name, "Opening Book Path");
                assert_eq!(opt.opt_type, "string");
                assert_eq!(
                    opt.default.as_deref(),
                    Some("/Users/Alice Smith/My Books/main book.bin")
                );
            }
            other => panic!("{other:?}"),
        }

        let combo = "option name Play Style type combo default Very Aggressive var Very Safe var Solid Balanced var Very Aggressive";
        match parse_line(combo) {
            EngineLine::Option(opt) => {
                assert_eq!(opt.name, "Play Style");
                assert_eq!(opt.opt_type, "combo");
                assert_eq!(opt.default.as_deref(), Some("Very Aggressive"));
                assert_eq!(
                    opt.vars,
                    vec!["Very Safe", "Solid Balanced", "Very Aggressive"]
                );
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn fixtures_engine_lines() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/uci_lines.txt");
        let Ok(text) = fs::read_to_string(path) else {
            return;
        };
        for line in text.lines() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let _ = parse_line(line);
        }
    }
}
