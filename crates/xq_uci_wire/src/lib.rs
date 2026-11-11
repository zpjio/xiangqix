//! Parse UCI engine → GUI lines (XiangqiX). No process I/O here.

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
    pub nodes: Option<u64>,
    pub nps: Option<u64>,
    pub hashfull: Option<u32>,
    pub time_ms: Option<u64>,
    pub pv: Vec<String>,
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
    ReadyOk,
    Info(Info),
    BestMove(BestMove),
    Option(EngineOption),
    Other(String),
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
        "readyok" => EngineLine::ReadyOk,
        "id" => {
            let key = parts.next().unwrap_or("").to_string();
            let value = parts.collect::<Vec<_>>().join(" ");
            EngineLine::Id { key, value }
        }
        "bestmove" => {
            let mv = parts.next().unwrap_or("").to_string();
            let mut ponder = None;
            if parts.next() == Some("ponder") {
                ponder = parts.next().map(|s| s.to_string());
            }
            EngineLine::BestMove(BestMove { mv, ponder })
        }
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
                i += 1;
                let kind = tokens.get(i).copied().unwrap_or("");
                i += 1;
                let val = tokens
                    .get(i)
                    .and_then(|t| t.parse::<i32>().ok())
                    .unwrap_or(0);
                info.score = Some(match kind {
                    "mate" => Score::Mate(val),
                    _ => Score::Cp(val),
                });
            }
            "pv" => {
                info.pv = tokens[i + 1..].iter().map(|s| (*s).to_string()).collect();
                break;
            }
            "string" => break,
            _ => {}
        }
        i += 1;
    }
    info
}

fn parse_option(line: &str) -> EngineOption {
    // option name Threads type spin default 1 min 1 max 512
    let tokens: Vec<&str> = line.split_whitespace().collect();
    let mut name = String::new();
    let mut opt_type = String::new();
    let mut default = None;
    let mut min = None;
    let mut max = None;
    let mut vars = Vec::new();
    let mut i = 1;
    while i < tokens.len() {
        match tokens[i] {
            "name" => {
                i += 1;
                let mut parts = Vec::new();
                while i < tokens.len()
                    && !matches!(tokens[i], "type" | "default" | "min" | "max" | "var")
                {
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
                default = tokens.get(i).map(|s| (*s).to_string());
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
                if let Some(v) = tokens.get(i) {
                    vars.push((*v).to_string());
                }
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
