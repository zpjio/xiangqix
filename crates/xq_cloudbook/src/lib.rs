//! chessdb.cn query client (read-only). Default base: api.chessdb.cn.

use serde::Serialize;

pub const DEFAULT_CLOUD_ADDR: &str = "http://api.chessdb.cn:81/chessdb.php";

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct CloudMove {
    pub uci: String,
    pub raw: String,
    /// Present only when the raw chessdb record contains a `score:` field.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub score: Option<i32>,
    /// Present only when the raw record contains a `winrate:` field. Not invented.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub winrate: Option<String>,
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

    let moves = parse_cloud_moves(&raw);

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

fn looks_like_uci(token: &str) -> bool {
    token.len() >= 4
        && token.as_bytes()[0].is_ascii_lowercase()
        && token.chars().all(|c| c.is_ascii_alphanumeric())
        && !token.starts_with("move")
}

/// Split chessdb records on `|`. Score and winrate are copied only when those
/// fields are actually present in the raw string.
fn parse_cloud_moves(raw: &str) -> Vec<CloudMove> {
    let mut moves = Vec::new();
    for segment in raw.split('|') {
        let segment = segment.trim();
        if segment.is_empty() {
            continue;
        }
        let mut uci: Option<String> = None;
        let mut score: Option<i32> = None;
        let mut winrate: Option<String> = None;
        for part in segment.split([',', ' ', '\t']) {
            let part = part.trim();
            if part.is_empty() {
                continue;
            }
            if let Some(rest) = part.strip_prefix("move:") {
                if looks_like_uci(rest) {
                    uci = Some(rest.to_string());
                }
            } else if let Some(rest) = part.strip_prefix("score:") {
                if let Ok(n) = rest.trim().parse::<i32>() {
                    score = Some(n);
                }
            } else if let Some(rest) = part.strip_prefix("winrate:") {
                let w = rest.trim().trim_end_matches('%').to_string();
                if !w.is_empty() {
                    winrate = Some(w);
                }
            } else if uci.is_none() && looks_like_uci(part) {
                uci = Some(part.to_string());
            }
        }
        if let Some(u) = uci {
            moves.push(CloudMove {
                uci: u,
                raw: segment.to_string(),
                score,
                winrate,
            });
        }
    }
    moves
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encode_spaces() {
        assert!(urlencoding_fen("a b").contains("%20"));
    }

    #[test]
    fn parse_score_and_winrate_only_when_present() {
        let with = parse_cloud_moves("move:h2e2,score:18,winrate:52.3|move:b2e2");
        assert_eq!(with.len(), 2);
        assert_eq!(with[0].uci, "h2e2");
        assert_eq!(with[0].score, Some(18));
        assert_eq!(with[0].winrate.as_deref(), Some("52.3"));
        assert_eq!(with[1].score, None);
        assert_eq!(with[1].winrate, None);

        let bare = parse_cloud_moves("move:h2e2|move:b0c2");
        assert!(bare
            .iter()
            .all(|m| m.score.is_none() && m.winrate.is_none()));
        assert_eq!(bare[0].uci, "h2e2");
    }
}
