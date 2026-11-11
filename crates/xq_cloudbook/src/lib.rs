//! chessdb.cn query client (read-only). Default base from Shark Config.ini.

use serde::Serialize;

pub const DEFAULT_CLOUD_ADDR: &str = "http://api.chessdb.cn:81/chessdb.php";

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct CloudMove {
    pub uci: String,
    pub raw: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct CloudQueryResult {
    pub fen: String,
    pub status: String,
    pub moves: Vec<CloudMove>,
    pub raw: String,
}

pub fn query_board(fen: &str) -> Result<CloudQueryResult, String> {
    query_board_at(DEFAULT_CLOUD_ADDR, fen)
}

pub fn query_board_at(base: &str, fen: &str) -> Result<CloudQueryResult, String> {
    let url = format!("{base}?action=queryall&board={}", urlencoding_fen(fen));
    let raw = ureq::get(&url)
        .timeout(std::time::Duration::from_secs(3))
        .call()
        .map_err(|e| e.to_string())?
        .into_string()
        .map_err(|e| e.to_string())?;

    let status = if raw.starts_with("move:") {
        "ok".into()
    } else if raw.contains("unknown") {
        "unknown".into()
    } else {
        "other".into()
    };

    let mut moves = Vec::new();
    // Formats vary; collect tokens that look like uci moves (e2e4 style length 4+)
    for part in raw.split(|c: char| c == '|' || c == ',' || c == ' ' || c == ':') {
        let p = part.trim();
        if p.len() >= 4
            && p.as_bytes()[0].is_ascii_lowercase()
            && p.chars().all(|c| c.is_ascii_alphanumeric())
        {
            if p.starts_with("move") {
                continue;
            }
            moves.push(CloudMove {
                uci: p.to_string(),
                raw: p.to_string(),
            });
        }
    }

    Ok(CloudQueryResult {
        fen: fen.to_string(),
        status,
        moves,
        raw,
    })
}

fn urlencoding_fen(fen: &str) -> String {
    fen.replace(' ', "%20")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encode_spaces() {
        assert!(urlencoding_fen("a b").contains("%20"));
    }
}
