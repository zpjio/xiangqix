//! Zero-external-CLI WebAssembly bridge exposing `xq_rules` and `xq_pgn`
//! as the authoritative single source of truth for web & desktop frontends.

use std::cell::RefCell;
use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use xiangqix_engine::{
    EngineOptionUpdate, LocalEngineSession, Move as EngineMove, Position as EnginePosition,
    SearchConfig, SearchLimits,
};
use xq_pgn::{Game, MoveTree};
use xq_rules::{adjudicate_history, Color, Move, PieceKind, Position, Square, FILES, RANKS};

thread_local! {
    static WASM_ENGINE: RefCell<LocalEngineSession> = RefCell::new(LocalEngineSession::new(SearchConfig {
        hash_mb: 16,
        threads: 1,
        ..SearchConfig::default()
    }));
}

#[derive(Serialize)]
struct ErrorOut {
    ok: bool,
    error: String,
}

fn err_json(msg: impl Into<String>) -> String {
    serde_json::to_string(&ErrorOut {
        ok: false,
        error: msg.into(),
    })
    .unwrap_or_else(|_| r#"{"ok":false,"error":"serialize error"}"#.to_string())
}

fn color_str(c: Color) -> &'static str {
    match c {
        Color::Red => "red",
        Color::Black => "black",
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FenReq {
    fen: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ValidateSetupOut {
    ok: bool,
    valid: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
    has_both_generals: bool,
    generals_facing: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    inactive_camp_in_check: Option<&'static str>,
    red_check: bool,
    black_check: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LegalMovesOut {
    ok: bool,
    moves: Vec<String>,
    in_check: bool,
    insufficient_material: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AdjudicateReq {
    start_fen: String,
    moves_uci: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AdjudicateOut {
    ok: bool,
    repetition_count: u32,
    is_threefold_repetition: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    perpetual_check_violator: Option<&'static str>,
    natural_halfmoves: u32,
    is_draw_by_60_moves: bool,
    insufficient_material: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FormatWxfReq {
    fen: String,
    uci: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FormatWxfOut {
    ok: bool,
    wxf: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ParseWxfReq {
    fen: String,
    token: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ParseWxfOut {
    ok: bool,
    uci: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PositionKeysOut {
    ok: bool,
    exact_hex: String,
    mirror_hex: String,
    is_symmetric: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PgnParseReq {
    text: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PgnParseOut {
    ok: bool,
    headers: BTreeMap<String, String>,
    root_fen: String,
    moves: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<String>,
    evals_cp: Vec<Option<i32>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PgnExportReq {
    moves: Vec<String>,
    result: Option<String>,
    headers: Option<BTreeMap<String, String>>,
    evals_cp: Option<Vec<Option<i32>>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PgnExportOut {
    ok: bool,
    pgn: String,
}

fn inspect_kings_facing(pos: &Position) -> (bool, bool) {
    let mut red_kings = Vec::new();
    let mut black_kings = Vec::new();
    for rank in 0..RANKS {
        for file in 0..FILES {
            let sq = Square::new(file, rank).unwrap();
            if let Some(p) = pos.get(sq) {
                if p.kind == PieceKind::King {
                    match p.color {
                        Color::Red => red_kings.push(sq),
                        Color::Black => black_kings.push(sq),
                    }
                }
            }
        }
    }
    let has_both = red_kings.len() == 1 && black_kings.len() == 1;
    let mut facing = false;
    if has_both {
        let rk = red_kings[0];
        let bk = black_kings[0];
        if rk.file == bk.file {
            let lo = rk.rank.min(bk.rank);
            let hi = rk.rank.max(bk.rank);
            facing = ((lo + 1)..hi).all(|r| pos.get(Square::new(rk.file, r).unwrap()).is_none());
        }
    }
    (has_both, facing)
}

fn handle_validate_setup(req_json: &str) -> String {
    let req: FenReq = match serde_json::from_str(req_json) {
        Ok(r) => r,
        Err(e) => return err_json(format!("bad request: {e}")),
    };
    let pos = match Position::from_fen(&req.fen) {
        Ok(p) => p,
        Err(e) => return err_json(e),
    };
    let (has_both_generals, generals_facing) = inspect_kings_facing(&pos);
    let red_check = pos.in_check(Color::Red);
    let black_check = pos.in_check(Color::Black);
    let inactive = pos.side_to_move.opposite();
    let inactive_camp_in_check = if pos.in_check(inactive) {
        Some(color_str(inactive))
    } else {
        None
    };
    let (valid, reason) = match pos.validate_setup() {
        Ok(()) => (true, None),
        Err(msg) => (false, Some(msg)),
    };
    serde_json::to_string(&ValidateSetupOut {
        ok: true,
        valid,
        reason,
        has_both_generals,
        generals_facing,
        inactive_camp_in_check,
        red_check,
        black_check,
    })
    .unwrap_or_else(|e| err_json(e.to_string()))
}

fn handle_legal_moves(req_json: &str) -> String {
    let req: FenReq = match serde_json::from_str(req_json) {
        Ok(r) => r,
        Err(e) => return err_json(format!("bad request: {e}")),
    };
    let pos = match Position::from_fen(&req.fen) {
        Ok(p) => p,
        Err(e) => return err_json(e),
    };
    let moves = pos.legal_moves().into_iter().map(|m| m.to_uci()).collect();
    serde_json::to_string(&LegalMovesOut {
        ok: true,
        moves,
        in_check: pos.in_check(pos.side_to_move),
        insufficient_material: pos.has_insufficient_material(),
    })
    .unwrap_or_else(|e| err_json(e.to_string()))
}

fn handle_adjudicate_history(req_json: &str) -> String {
    let req: AdjudicateReq = match serde_json::from_str(req_json) {
        Ok(r) => r,
        Err(e) => return err_json(format!("bad request: {e}")),
    };
    let start = match Position::from_fen(&req.start_fen) {
        Ok(p) => p,
        Err(e) => return err_json(e),
    };
    let mut moves = Vec::with_capacity(req.moves_uci.len());
    for u in &req.moves_uci {
        let Some(mv) = Move::from_uci(u.trim()) else {
            return err_json(format!("invalid uci move: {u}"));
        };
        moves.push(mv);
    }
    let st = match adjudicate_history(&start, &moves) {
        Ok(s) => s,
        Err(e) => return err_json(e),
    };
    let mut final_pos = start;
    for mv in &moves {
        if let Err(e) = final_pos.apply(*mv) {
            return err_json(e);
        }
    }
    serde_json::to_string(&AdjudicateOut {
        ok: true,
        repetition_count: st.repetition_count,
        is_threefold_repetition: st.is_threefold_repetition,
        perpetual_check_violator: st.perpetual_check_violator.map(color_str),
        natural_halfmoves: st.natural_halfmoves,
        is_draw_by_60_moves: st.is_draw_by_60_moves,
        insufficient_material: final_pos.has_insufficient_material(),
    })
    .unwrap_or_else(|e| err_json(e.to_string()))
}

fn handle_format_wxf(req_json: &str) -> String {
    let req: FormatWxfReq = match serde_json::from_str(req_json) {
        Ok(r) => r,
        Err(e) => return err_json(format!("bad request: {e}")),
    };
    let pos = match Position::from_fen(&req.fen) {
        Ok(p) => p,
        Err(e) => return err_json(e),
    };
    let Some(mv) = Move::from_uci(req.uci.trim()) else {
        return err_json(format!("invalid uci: {}", req.uci));
    };
    match pos.format_wxf(mv) {
        Ok(wxf) => serde_json::to_string(&FormatWxfOut { ok: true, wxf })
            .unwrap_or_else(|e| err_json(e.to_string())),
        Err(e) => err_json(e),
    }
}

fn handle_parse_wxf(req_json: &str) -> String {
    let req: ParseWxfReq = match serde_json::from_str(req_json) {
        Ok(r) => r,
        Err(e) => return err_json(format!("bad request: {e}")),
    };
    let pos = match Position::from_fen(&req.fen) {
        Ok(p) => p,
        Err(e) => return err_json(e),
    };
    match pos.parse_wxf_move(&req.token) {
        Some(mv) => serde_json::to_string(&ParseWxfOut {
            ok: true,
            uci: mv.to_uci(),
        })
        .unwrap_or_else(|e| err_json(e.to_string())),
        None => err_json(format!("unrecognized WXF move: {}", req.token)),
    }
}

fn handle_position_keys(req_json: &str) -> String {
    let req: FenReq = match serde_json::from_str(req_json) {
        Ok(r) => r,
        Err(e) => return err_json(format!("bad request: {e}")),
    };
    let pos = match Position::from_fen(&req.fen) {
        Ok(p) => p,
        Err(e) => return err_json(e),
    };
    let (exact, mirror, is_symmetric) = pos.canonical_zobrist();
    serde_json::to_string(&PositionKeysOut {
        ok: true,
        exact_hex: format!("{exact:016x}"),
        mirror_hex: format!("{mirror:016x}"),
        is_symmetric,
    })
    .unwrap_or_else(|e| err_json(e.to_string()))
}

fn handle_pgn_parse(req_json: &str) -> String {
    let req: PgnParseReq = match serde_json::from_str(req_json) {
        Ok(r) => r,
        Err(e) => return err_json(format!("bad request: {e}")),
    };
    match MoveTree::parse(&req.text) {
        Ok(tree) => {
            let g = tree.to_game();
            serde_json::to_string(&PgnParseOut {
                ok: true,
                headers: tree.headers,
                root_fen: tree.root_fen,
                moves: g.moves,
                result: g.result,
                evals_cp: g.evals_cp,
            })
            .unwrap_or_else(|e| err_json(e.to_string()))
        }
        Err(e) => err_json(e),
    }
}

fn handle_pgn_export(req_json: &str) -> String {
    let req: PgnExportReq = match serde_json::from_str(req_json) {
        Ok(r) => r,
        Err(e) => return err_json(format!("bad request: {e}")),
    };
    let headers = req.headers.unwrap_or_default();
    let pgn = if let Some(evals) = req.evals_cp {
        Game::from_moves_with_evals(req.moves, req.result, headers, evals).export()
    } else {
        Game::from_moves(req.moves, req.result, headers).export()
    };
    serde_json::to_string(&PgnExportOut { ok: true, pgn })
        .unwrap_or_else(|e| err_json(e.to_string()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EngineSearchReq {
    fen: String,
    depth: Option<u32>,
    nodes: Option<u64>,
    limit_strength: Option<bool>,
    uci_elo: Option<u16>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EngineReviewMoveReq {
    fen: String,
    played_uci: String,
    depth: Option<u32>,
}

fn handle_engine_search(req_json: &str) -> String {
    let req: EngineSearchReq = match serde_json::from_str(req_json) {
        Ok(r) => r,
        Err(e) => return err_json(format!("bad request: {e}")),
    };
    let pos = match EnginePosition::from_fen(req.fen.trim()) {
        Ok(p) => p,
        Err(e) => return err_json(e),
    };
    WASM_ENGINE.with(|cell| {
        let mut session = cell.borrow_mut();
        let limit = req.limit_strength.unwrap_or(false);
        let _ = session.apply_option(EngineOptionUpdate::LimitStrength(limit));
        if let Some(elo) = req.uci_elo {
            let _ = session.apply_option(EngineOptionUpdate::UciElo(elo));
        }
        let limits = SearchLimits {
            depth: req.depth.map(|d| d.clamp(1, 20)).or(Some(6)),
            nodes: req.nodes,
            ..SearchLimits::default()
        };
        let out = session.search(&pos, &limits, |_| {});
        let score_cp = out
            .lines
            .first()
            .map(|l| {
                if let Some(m) = l.mate_in {
                    if m >= 0 {
                        100_000 - m
                    } else {
                        -100_000 - m
                    }
                } else {
                    l.score_cp
                }
            })
            .unwrap_or(0);
        let depth = out.lines.first().map(|l| l.depth).unwrap_or(0);
        let pv: Vec<String> = out
            .lines
            .first()
            .map(|l| l.pv.iter().map(|m| m.to_uci()).collect())
            .unwrap_or_default();
        serde_json::json!({
            "ok": true,
            "bestmove": out.bestmove.to_uci(),
            "ponder": out.ponder.map(|m| m.to_uci()),
            "scoreCp": score_cp,
            "depth": depth,
            "nodes": out.nodes,
            "pv": pv,
        })
        .to_string()
    })
}

fn handle_engine_explain(req_json: &str) -> String {
    let req: FenReq = match serde_json::from_str(req_json) {
        Ok(r) => r,
        Err(e) => return err_json(format!("bad request: {e}")),
    };
    let pos = match EnginePosition::from_fen(req.fen.trim()) {
        Ok(p) => p,
        Err(e) => return err_json(e),
    };
    WASM_ENGINE.with(|cell| {
        let session = cell.borrow();
        let report = session.explain_position(&pos);
        format!("{{\"ok\":true,\"report\":{}}}", report.to_json())
    })
}

fn handle_engine_review_move(req_json: &str) -> String {
    let req: EngineReviewMoveReq = match serde_json::from_str(req_json) {
        Ok(r) => r,
        Err(e) => return err_json(format!("bad request: {e}")),
    };
    let pos = match EnginePosition::from_fen(req.fen.trim()) {
        Ok(p) => p,
        Err(e) => return err_json(e),
    };
    let Some(mv) = EngineMove::from_uci(req.played_uci.trim()) else {
        return err_json(format!("invalid uci move: {}", req.played_uci));
    };
    WASM_ENGINE.with(|cell| {
        let mut session = cell.borrow_mut();
        let _ = session.apply_option(EngineOptionUpdate::LimitStrength(false));
        let limits = SearchLimits {
            depth: req.depth.map(|d| d.clamp(1, 16)).or(Some(6)),
            ..SearchLimits::default()
        };
        match session.review_move(&pos, mv, &limits) {
            Ok(rev) => format!("{{\"ok\":true,\"review\":{}}}", rev.to_json()),
            Err(e) => err_json(e),
        }
    })
}

/// Dispatch JSON operation synchronously against `xq_rules`, `xq_pgn`, and `xiangqix-engine`.
pub fn dispatch_op(op: &str, req_json: &str) -> String {
    match op {
        "validate_setup" => handle_validate_setup(req_json),
        "legal_moves" => handle_legal_moves(req_json),
        "adjudicate_history" => handle_adjudicate_history(req_json),
        "format_wxf" => handle_format_wxf(req_json),
        "parse_wxf" => handle_parse_wxf(req_json),
        "position_keys" => handle_position_keys(req_json),
        "pgn_parse" => handle_pgn_parse(req_json),
        "pgn_export" => handle_pgn_export(req_json),
        "engine_search" => handle_engine_search(req_json),
        "engine_explain" => handle_engine_explain(req_json),
        "engine_review_move" => handle_engine_review_move(req_json),
        other => err_json(format!("unknown operation: {other}")),
    }
}

#[no_mangle]
pub extern "C" fn xq_wasm_alloc(len: usize) -> *mut u8 {
    if len == 0 {
        return std::ptr::NonNull::<u8>::dangling().as_ptr();
    }
    let boxed = vec![0u8; len].into_boxed_slice();
    Box::into_raw(boxed) as *mut u8
}

/// # Safety
/// `ptr` and `len` must match an allocation returned by `xq_wasm_alloc(len)` or `xq_wasm_call`.
#[no_mangle]
pub unsafe extern "C" fn xq_wasm_dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    let slice = std::slice::from_raw_parts_mut(ptr, len);
    drop(Box::from_raw(slice));
}

/// # Safety
/// `op_ptr..op_ptr+op_len` and `req_ptr..req_ptr+req_len` must point to valid UTF-8 byte ranges.
/// Returns `(out_ptr << 32) | out_len`; caller must free via `xq_wasm_dealloc(out_ptr, out_len)`.
#[no_mangle]
pub unsafe extern "C" fn xq_wasm_call(
    op_ptr: *const u8,
    op_len: usize,
    req_ptr: *const u8,
    req_len: usize,
) -> u64 {
    let op_bytes = if op_len == 0 || op_ptr.is_null() {
        &[][..]
    } else {
        std::slice::from_raw_parts(op_ptr, op_len)
    };
    let req_bytes = if req_len == 0 || req_ptr.is_null() {
        &[][..]
    } else {
        std::slice::from_raw_parts(req_ptr, req_len)
    };
    let resp = match (
        std::str::from_utf8(op_bytes),
        std::str::from_utf8(req_bytes),
    ) {
        (Ok(op), Ok(req)) => dispatch_op(op, req),
        _ => err_json("invalid utf-8 input"),
    };
    let boxed = resp.into_bytes().into_boxed_slice();
    let out_len = boxed.len() as u64;
    let out_ptr = Box::into_raw(boxed) as *mut u8 as usize as u64;
    (out_ptr << 32) | (out_len & 0xffff_ffff)
}

#[cfg(test)]
mod tests {
    use super::*;
    use xq_rules::START_FEN;

    #[test]
    fn wasm_ops_roundtrip_setup_wxf_adjudicate_keys_and_pgn() {
        let setup_ok: serde_json::Value = serde_json::from_str(&dispatch_op(
            "validate_setup",
            &serde_json::json!({ "fen": START_FEN }).to_string(),
        ))
        .unwrap();
        assert_eq!(setup_ok["ok"], true);
        assert_eq!(setup_ok["valid"], true);

        let setup_facing: serde_json::Value = serde_json::from_str(&dispatch_op(
            "validate_setup",
            &serde_json::json!({ "fen": "4k4/9/9/9/9/9/9/9/9/4K4 w - - 0 1" }).to_string(),
        ))
        .unwrap();
        assert_eq!(setup_facing["valid"], false);
        assert_eq!(setup_facing["generalsFacing"], true);

        let wxf: serde_json::Value = serde_json::from_str(&dispatch_op(
            "format_wxf",
            &serde_json::json!({ "fen": START_FEN, "uci": "h2e2" }).to_string(),
        ))
        .unwrap();
        assert_eq!(wxf["wxf"], "炮二平五");

        let parsed: serde_json::Value = serde_json::from_str(&dispatch_op(
            "parse_wxf",
            &serde_json::json!({ "fen": START_FEN, "token": "炮二平五" }).to_string(),
        ))
        .unwrap();
        assert_eq!(parsed["uci"], "h2e2");

        let perp: serde_json::Value = serde_json::from_str(&dispatch_op(
            "adjudicate_history",
            &serde_json::json!({
                "startFen": "4ka3/R8/9/3R5/9/9/9/9/9/5K3 w - - 0 1",
                "movesUci": ["d6e6", "e9d9", "e6d6", "d9e9", "d6e6", "e9d9", "e6d6", "d9e9"]
            })
            .to_string(),
        ))
        .unwrap();
        assert_eq!(perp["repetitionCount"], 3);
        assert_eq!(perp["perpetualCheckViolator"], "red");
        assert_eq!(perp["isThreefoldRepetition"], false);

        let keys: serde_json::Value = serde_json::from_str(&dispatch_op(
            "position_keys",
            &serde_json::json!({ "fen": START_FEN }).to_string(),
        ))
        .unwrap();
        assert_eq!(keys["isSymmetric"], true);
        assert_eq!(keys["exactHex"], keys["mirrorHex"]);

        // Verify embedded xiangqix-engine WASM ops: search, explain, review_move
        let search: serde_json::Value = serde_json::from_str(&dispatch_op(
            "engine_search",
            &serde_json::json!({
                "fen": START_FEN,
                "depth": 3,
                "limitStrength": true,
                "uciElo": 1400
            })
            .to_string(),
        ))
        .unwrap();
        assert_eq!(search["ok"], true);
        assert_eq!(search["bestmove"].as_str().unwrap().len(), 4);

        let explain: serde_json::Value = serde_json::from_str(&dispatch_op(
            "engine_explain",
            &serde_json::json!({ "fen": "4k4/9/9/9/9/9/9/4C4/9/4K4 w - - 0 1" }).to_string(),
        ))
        .unwrap();
        assert_eq!(explain["ok"], true);
        assert!(!explain["report"]["motifs"].as_array().unwrap().is_empty());

        let review: serde_json::Value = serde_json::from_str(&dispatch_op(
            "engine_review_move",
            &serde_json::json!({
                "fen": "4k4/9/9/9/4r4/9/4R4/9/9/3K5 w - - 0 1",
                "playedUci": "e3a3",
                "depth": 3
            })
            .to_string(),
        ))
        .unwrap();
        assert_eq!(review["ok"], true);
        assert_eq!(review["review"]["bestUci"], "e3e5");
    }
}
