//! Read-only Model Context Protocol (MCP) JSON-RPC 2.0 router.
//!
//! Exposes 6 strictly read-only tools for external LLMs / Agents:
//! - `get_current_game`
//! - `analyze_position`
//! - `validate_and_apply_moves`
//! - `list_saved_games`
//! - `get_game_review`
//! - `get_link_status`
//!
//! Deliberately omits any input-injection / autoplay / file-mutation tools.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use xq_storage::{GamesListFilter, StorageDb};

use crate::evidence::{
    build_game_review_evidence, build_position_evidence, validate_and_apply_moves,
    EngineCandidateInput, GameReviewEvidence, MoveComparisonInput, PositionEvidence,
};

pub const MCP_PROTOCOL_VERSION: &str = "2024-11-05";

/// Snapshot of the currently open desktop game (synchronized from the UI).
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveGameContext {
    pub fen: String,
    pub start_fen: Option<String>,
    #[serde(default)]
    pub moves_uci: Vec<String>,
    pub current_ply: usize,
    pub opening_name_zh: Option<String>,
    pub red_player: Option<String>,
    pub black_player: Option<String>,
    pub result: Option<String>,
    #[serde(default)]
    pub candidates: Vec<EngineCandidateInput>,
    pub move_comparison: Option<MoveComparisonInput>,
    pub review_json: Option<String>,
    pub updated_at_ms: u64,
}

/// Read-only view of the screen-link recognition state.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkStatusView {
    pub active: bool,
    pub status: String,
    pub mode: String,
    pub recognized_fen: Option<String>,
    pub note: Option<String>,
}

/// Summary row returned by `list_saved_games`.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedGameItem {
    pub id: i64,
    pub red: String,
    pub black: String,
    pub event: String,
    pub date: String,
    pub result: String,
    pub ply_count: i64,
    pub source: String,
    pub pinned: bool,
    pub has_review: bool,
}

/// Backend abstraction shared by the desktop Streamable HTTP MCP server
/// and the standalone offline `xq_mcp` stdio server.
pub trait CoachBackend {
    fn current_game(&self) -> Result<Option<LiveGameContext>, String>;

    fn analyze_position(
        &self,
        fen: &str,
        candidates: &[EngineCandidateInput],
    ) -> Result<PositionEvidence, String> {
        build_position_evidence(fen, None, &[], None, candidates, None)
    }

    fn list_saved_games(
        &self,
        limit: usize,
        source: Option<String>,
        pinned_only: bool,
    ) -> Result<Vec<SavedGameItem>, String>;

    fn get_game_review(
        &self,
        game_id: i64,
        max_turning_points: usize,
    ) -> Result<GameReviewEvidence, String>;

    fn get_link_status(&self) -> Result<LinkStatusView, String>;
}

/// Offline `CoachBackend` backed directly by a local `xq_storage::StorageDb`.
pub struct OfflineStorageBackend<'a> {
    pub db: &'a StorageDb,
}

impl<'a> CoachBackend for OfflineStorageBackend<'a> {
    fn current_game(&self) -> Result<Option<LiveGameContext>, String> {
        Ok(None)
    }

    fn list_saved_games(
        &self,
        limit: usize,
        source: Option<String>,
        pinned_only: bool,
    ) -> Result<Vec<SavedGameItem>, String> {
        let filter = GamesListFilter {
            source,
            pinned_only: if pinned_only { Some(true) } else { None },
            limit: Some(limit.clamp(1, 50) as i64),
            ..Default::default()
        };
        let rows = self.db.list_games(Some(filter))?;
        Ok(rows
            .into_iter()
            .map(|r| SavedGameItem {
                id: r.id,
                red: r.red,
                black: r.black,
                event: r.event,
                date: r.date,
                result: r.result,
                ply_count: r.ply_count,
                source: r.source,
                pinned: r.pinned,
                has_review: !r.review_json.trim().is_empty(),
            })
            .collect())
    }

    fn get_game_review(
        &self,
        game_id: i64,
        max_turning_points: usize,
    ) -> Result<GameReviewEvidence, String> {
        let rec = self.db.get_game(game_id)?;
        let moves: Vec<String> = rec
            .moves_uci
            .split_whitespace()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect();
        let opening = rec.headers.get("Opening").map(String::as_str);
        build_game_review_evidence(
            &rec.red,
            &rec.black,
            &rec.event,
            &rec.result,
            opening,
            Some(&rec.start_fen),
            &moves,
            Some(&rec.review_json),
            max_turning_points,
        )
    }

    fn get_link_status(&self) -> Result<LinkStatusView, String> {
        Ok(LinkStatusView {
            active: false,
            status: "offline".to_string(),
            mode: "readonly-offline".to_string(),
            recognized_fen: None,
            note: Some("当前以离线模式运行，未连接桌面端实时连线状态。".to_string()),
        })
    }
}

fn tool_definitions() -> Value {
    json!([
        {
            "name": "get_current_game",
            "description": "Read the live board position, recent Chinese WXF moves, engine MultiPV candidates, and rule-verified PositionEvidence from the running XiangqiX desktop app (read-only).",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        },
        {
            "name": "analyze_position",
            "description": "Validate any Xiangqi FEN and return rule-verified PositionEvidence (material balance, check/legal move count, tactical threats, and verified WXF principal variations).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "fen": { "type": "string", "description": "Xiangqi FEN string to inspect." }
                },
                "required": ["fen"],
                "additionalProperties": false
            }
        },
        {
            "name": "validate_and_apply_moves",
            "description": "Verify a sequence of hypothetical Xiangqi moves (supports both UCI like 'h2e2' and Chinese WXF like '炮二平五') against xq_rules and return the resulting FEN, captures, checks, and tactical threats.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "fen": { "type": "string", "description": "Starting Xiangqi FEN." },
                    "moves": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Ordered list of UCI or Chinese WXF moves."
                    }
                },
                "required": ["fen", "moves"],
                "additionalProperties": false
            }
        },
        {
            "name": "list_saved_games",
            "description": "List saved games from the local XiangqiX SQLite library (read-only).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "limit": { "type": "integer", "minimum": 1, "maximum": 50, "default": 20 },
                    "source": { "type": "string", "description": "Optional source filter ('history' or 'library')." },
                    "pinnedOnly": { "type": "boolean", "default": false }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "get_game_review",
            "description": "Retrieve rule-verified GameReviewEvidence (phase scores, mistake counts, and top turning points with WXF alternatives) for a saved game ID.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "gameId": { "type": "integer", "description": "Numeric game ID from list_saved_games." },
                    "maxTurningPoints": { "type": "integer", "minimum": 1, "maximum": 10, "default": 5 }
                },
                "required": ["gameId"],
                "additionalProperties": false
            }
        },
        {
            "name": "get_link_status",
            "description": "Read-only status of XiangqiX screen-link recognition (never exposes input/autoplay controls).",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        }
    ])
}

fn ok_response(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result
    })
}

fn err_response(id: Value, code: i32, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message.into()
        }
    })
}

fn tool_ok(payload: Value) -> Value {
    let text = serde_json::to_string_pretty(&payload).unwrap_or_else(|_| payload.to_string());
    json!({
        "content": [
            {
                "type": "text",
                "text": text
            }
        ],
        "structuredContent": payload,
        "isError": false
    })
}

fn tool_err(message: impl Into<String>) -> Value {
    json!({
        "content": [
            {
                "type": "text",
                "text": message.into()
            }
        ],
        "isError": true
    })
}

/// Handle one JSON-RPC 2.0 MCP request. Returns `None` for notifications that expect no reply.
pub fn handle_mcp_request(req: &Value, backend: &dyn CoachBackend) -> Option<Value> {
    let id = req.get("id").cloned();
    let method = req.get("method").and_then(Value::as_str).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

    if method == "notifications/initialized" || method.starts_with("notifications/") {
        return None;
    }

    let id = id.unwrap_or(Value::Null);

    match method {
        "initialize" => Some(ok_response(
            id,
            json!({
                "protocolVersion": MCP_PROTOCOL_VERSION,
                "capabilities": {
                    "tools": {}
                },
                "serverInfo": {
                    "name": "xiangqix-coach-mcp",
                    "version": env!("CARGO_PKG_VERSION")
                }
            }),
        )),
        "ping" => Some(ok_response(id, json!({}))),
        "tools/list" => Some(ok_response(id, json!({ "tools": tool_definitions() }))),
        "tools/call" => {
            let Some(name) = params.get("name").and_then(Value::as_str) else {
                return Some(err_response(id, -32602, "missing tool name"));
            };
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let result = dispatch_tool(name, &args, backend);
            Some(ok_response(id, result))
        }
        other => Some(err_response(
            id,
            -32601,
            format!("method not found: {other}"),
        )),
    }
}

fn dispatch_tool(name: &str, args: &Value, backend: &dyn CoachBackend) -> Value {
    match name {
        "get_current_game" => match backend.current_game() {
            Ok(Some(ctx)) => {
                let prefix_len = ctx.current_ply.min(ctx.moves_uci.len());
                let has_review = ctx
                    .review_json
                    .as_deref()
                    .map(|s| !s.trim().is_empty())
                    .unwrap_or(false);
                let ev = build_position_evidence(
                    &ctx.fen,
                    ctx.start_fen.as_deref(),
                    &ctx.moves_uci[..prefix_len],
                    ctx.opening_name_zh.as_deref(),
                    &ctx.candidates,
                    ctx.move_comparison.as_ref(),
                );
                match ev {
                    Ok(evidence) => tool_ok(json!({
                        "available": true,
                        "redPlayer": ctx.red_player,
                        "blackPlayer": ctx.black_player,
                        "result": ctx.result,
                        "currentPly": ctx.current_ply,
                        "totalPlies": ctx.moves_uci.len(),
                        "hasReview": has_review,
                        "updatedAtMs": ctx.updated_at_ms,
                        "evidence": evidence
                    })),
                    Err(e) => tool_err(format!("当前桌面棋局 FEN 解析失败：{e}")),
                }
            }
            Ok(None) => tool_ok(json!({
                "available": false,
                "note": "当前未同步到桌面端实时棋局（可使用 analyze_position 或 list_saved_games）。"
            })),
            Err(e) => tool_err(e),
        },
        "analyze_position" => {
            let Some(fen) = args.get("fen").and_then(Value::as_str) else {
                return tool_err("缺少必填参数 fen");
            };
            match backend.analyze_position(fen, &[]) {
                Ok(ev) => tool_ok(serde_json::to_value(ev).unwrap_or(Value::Null)),
                Err(e) => tool_err(format!("FEN 分析失败：{e}")),
            }
        }
        "validate_and_apply_moves" => {
            let Some(fen) = args.get("fen").and_then(Value::as_str) else {
                return tool_err("缺少必填参数 fen");
            };
            let Some(arr) = args.get("moves").and_then(Value::as_array) else {
                return tool_err("缺少必填参数 moves（数组）");
            };
            let moves: Vec<String> = arr
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect();
            if moves.len() > 60 {
                return tool_err("单次最多校验 60 步着法");
            }
            match validate_and_apply_moves(fen, &moves) {
                Ok(res) => tool_ok(serde_json::to_value(res).unwrap_or(Value::Null)),
                Err(e) => tool_err(format!("着法校验失败：{e}")),
            }
        }
        "list_saved_games" => {
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(20)
                .clamp(1, 50) as usize;
            let source = args
                .get("source")
                .and_then(Value::as_str)
                .map(str::to_string);
            let pinned_only = args
                .get("pinnedOnly")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            match backend.list_saved_games(limit, source, pinned_only) {
                Ok(games) => tool_ok(json!({ "count": games.len(), "games": games })),
                Err(e) => tool_err(format!("读取棋谱库失败：{e}")),
            }
        }
        "get_game_review" => {
            let Some(game_id) = args.get("gameId").and_then(Value::as_i64) else {
                return tool_err("缺少必填参数 gameId");
            };
            let max_tp = args
                .get("maxTurningPoints")
                .and_then(Value::as_u64)
                .unwrap_or(5)
                .clamp(1, 10) as usize;
            match backend.get_game_review(game_id, max_tp) {
                Ok(ev) => tool_ok(serde_json::to_value(ev).unwrap_or(Value::Null)),
                Err(e) => tool_err(format!("读取复盘数据失败：{e}")),
            }
        }
        "get_link_status" => match backend.get_link_status() {
            Ok(status) => tool_ok(serde_json::to_value(status).unwrap_or(Value::Null)),
            Err(e) => tool_err(format!("读取连线状态失败：{e}")),
        },
        other => tool_err(format!("未知工具：{other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use xq_rules::START_FEN;
    use xq_storage::GameUpsert;

    #[test]
    fn mcp_router_handles_initialize_tools_list_and_readonly_calls() {
        let db = StorageDb::open_in_memory().expect("in-memory db");
        let saved = db
            .upsert_game(GameUpsert {
                id: None,
                uuid: None,
                source: "library".to_string(),
                origin: "test".to_string(),
                pinned: Some(true),
                red: Some("红方".to_string()),
                black: Some("黑方".to_string()),
                event: Some("测试赛".to_string()),
                date: Some("2026.12.17".to_string()),
                result: Some("1-0".to_string()),
                start_fen: Some(START_FEN.to_string()),
                moves_uci: vec!["h2e2".to_string(), "h9g7".to_string()],
                headers: None,
                review_json: None,
                tree_json: None,
            })
            .expect("insert game");

        let backend = OfflineStorageBackend { db: &db };

        let init = handle_mcp_request(
            &json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}),
            &backend,
        )
        .expect("init reply");
        assert_eq!(init["result"]["protocolVersion"], MCP_PROTOCOL_VERSION);

        let list = handle_mcp_request(
            &json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}),
            &backend,
        )
        .expect("tools/list reply");
        let tools = list["result"]["tools"].as_array().expect("tools array");
        assert_eq!(tools.len(), 6);
        assert!(!tools
            .iter()
            .any(|t| t["name"].as_str().unwrap_or("").contains("input")));

        let validate = handle_mcp_request(
            &json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "validate_and_apply_moves",
                    "arguments": { "fen": START_FEN, "moves": ["炮二平五", "马8进7"] }
                }
            }),
            &backend,
        )
        .expect("validate reply");
        assert_eq!(validate["result"]["isError"], false);
        assert_eq!(validate["result"]["structuredContent"]["valid"], true);

        let games = handle_mcp_request(
            &json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "name": "list_saved_games",
                    "arguments": { "limit": 10, "pinnedOnly": true }
                }
            }),
            &backend,
        )
        .expect("list games reply");
        assert_eq!(games["result"]["structuredContent"]["count"], 1);

        let review = handle_mcp_request(
            &json!({
                "jsonrpc": "2.0",
                "id": 5,
                "method": "tools/call",
                "params": {
                    "name": "get_game_review",
                    "arguments": { "gameId": saved.id }
                }
            }),
            &backend,
        )
        .expect("review reply");
        assert_eq!(review["result"]["isError"], false);
        assert_eq!(review["result"]["structuredContent"]["totalPlies"], 2);

        // Overlong move list must be rejected cleanly.
        let too_many: Vec<&str> = vec!["h2e2"; 61];
        let capped = handle_mcp_request(
            &json!({
                "jsonrpc": "2.0",
                "id": 6,
                "method": "tools/call",
                "params": {
                    "name": "validate_and_apply_moves",
                    "arguments": { "fen": START_FEN, "moves": too_many }
                }
            }),
            &backend,
        )
        .expect("capped reply");
        assert_eq!(capped["result"]["isError"], true);
    }

    #[test]
    fn get_current_game_slices_moves_to_current_ply() {
        struct MockLiveBackend;
        impl CoachBackend for MockLiveBackend {
            fn current_game(&self) -> Result<Option<LiveGameContext>, String> {
                Ok(Some(LiveGameContext {
                    fen: "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR b - - 1 1"
                        .to_string(),
                    start_fen: Some(START_FEN.to_string()),
                    moves_uci: vec!["h2e2".to_string(), "h9g7".to_string(), "h0g2".to_string()],
                    current_ply: 1,
                    opening_name_zh: Some("中炮局".to_string()),
                    red_player: Some("红".to_string()),
                    black_player: Some("黑".to_string()),
                    result: None,
                    candidates: vec![],
                    move_comparison: None,
                    review_json: None,
                    updated_at_ms: 123,
                }))
            }
            fn list_saved_games(
                &self,
                _: usize,
                _: Option<String>,
                _: bool,
            ) -> Result<Vec<SavedGameItem>, String> {
                Ok(vec![])
            }
            fn get_game_review(&self, _: i64, _: usize) -> Result<GameReviewEvidence, String> {
                Err("unused".to_string())
            }
            fn get_link_status(&self) -> Result<LinkStatusView, String> {
                Ok(LinkStatusView::default())
            }
        }

        let resp = handle_mcp_request(
            &json!({
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": { "name": "get_current_game", "arguments": {} }
            }),
            &MockLiveBackend,
        )
        .expect("live reply");
        let sc = &resp["result"]["structuredContent"];
        assert_eq!(sc["available"], true);
        assert_eq!(sc["currentPly"], 1);
        assert_eq!(sc["totalPlies"], 3);
        let recent = sc["evidence"]["recentMovesWxf"].as_array().unwrap();
        assert_eq!(recent.len(), 1);
        assert!(recent[0].as_str().unwrap().contains("炮二平五"));
    }
}
