//! Zero-external-CLI WebAssembly bridge exposing `xq_rules` and `xq_pgn`
//! as the authoritative single source of truth for web & desktop frontends.
//!
//! The bridge embeds [`xiangqix_engine`] for search/explain/review. As of ABI 4 the engine
//! polls a host-provided clock inside its search loop, so the module now **requires** the
//! import `env.xiangqix_now_ms() -> f64`. Hosts must supply it at instantiation time
//! (`() => performance.now()`); omitting it makes `WebAssembly.instantiate` fail outright.
//! Hosts should assert [`XQ_WASM_ABI_VERSION`] through `xq_wasm_abi_version` after binding.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use xiangqix_engine::position::RepetitionKind;
use xiangqix_engine::{
    identify_opening, identify_opening_from_moves, inspect_pack_header, parse_key_hex,
    Color as EngineColor, EngineOptionUpdate, LocalEngineSession, Move as EngineMove,
    Position as EnginePosition, SearchConfig, SearchLimits,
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
        let wdl: [u32; 3] = out
            .lines
            .first()
            .map(|l| [l.wdl.0, l.wdl.1, l.wdl.2])
            .unwrap_or([0, 1000, 0]);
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
            "wdl": wdl,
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

fn engine_color_str(c: EngineColor) -> &'static str {
    match c {
        EngineColor::Red => "red",
        EngineColor::Black => "black",
    }
}

fn decode_base64_std(input: &str) -> Result<Vec<u8>, String> {
    let cleaned: Vec<u8> = input.bytes().filter(|b| !b.is_ascii_whitespace()).collect();
    if !cleaned.chunks_exact(4).remainder().is_empty() {
        return Err("invalid base64 length".to_string());
    }
    let mut out = Vec::with_capacity((cleaned.len() / 4) * 3);
    for chunk in cleaned.chunks_exact(4) {
        let mut vals = [0u8; 4];
        let mut pad = 0usize;
        for (i, &b) in chunk.iter().enumerate() {
            if b == b'=' {
                if i < 2 {
                    return Err("invalid base64 padding".to_string());
                }
                pad += 1;
                vals[i] = 0;
            } else {
                if pad > 0 {
                    return Err("unexpected base64 character after padding".to_string());
                }
                vals[i] = match b {
                    b'A'..=b'Z' => b - b'A',
                    b'a'..=b'z' => b - b'a' + 26,
                    b'0'..=b'9' => b - b'0' + 52,
                    b'+' => 62,
                    b'/' => 63,
                    _ => return Err(format!("invalid base64 byte: {b}")),
                };
            }
        }
        out.push((vals[0] << 2) | (vals[1] >> 4));
        if pad < 2 {
            out.push((vals[1] << 4) | (vals[2] >> 2));
        }
        if pad == 0 {
            out.push((vals[2] << 6) | vals[3]);
        }
    }
    Ok(out)
}

fn resolve_payload_bytes(
    bytes: Option<Vec<u8>>,
    data_base64: Option<String>,
) -> Result<Vec<u8>, String> {
    if let Some(raw) = bytes {
        return Ok(raw);
    }
    if let Some(b64) = data_base64 {
        return decode_base64_std(&b64);
    }
    Err("missing bytes or dataBase64".to_string())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EngineOpeningReq {
    fen: Option<String>,
    start_fen: Option<String>,
    moves_uci: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EngineLoadPackReq {
    bytes: Option<Vec<u8>>,
    data_base64: Option<String>,
    key_hex: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EngineLoadBytesReq {
    bytes: Option<Vec<u8>>,
    data_base64: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EngineAdjudicate2020Req {
    start_fen: Option<String>,
    moves_uci: Vec<String>,
}

fn handle_engine_identify_opening(req_json: &str) -> String {
    let req: EngineOpeningReq = match serde_json::from_str(req_json) {
        Ok(r) => r,
        Err(e) => return err_json(format!("bad request: {e}")),
    };
    if let Some(moves_uci) = req.moves_uci.filter(|m| !m.is_empty()) {
        let start_str = req
            .start_fen
            .as_deref()
            .or(req.fen.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(xq_rules::START_FEN);
        let start = match EnginePosition::from_fen(start_str) {
            Ok(p) => p,
            Err(e) => return err_json(e),
        };
        let mut moves = Vec::with_capacity(moves_uci.len());
        for u in &moves_uci {
            let Some(mv) = EngineMove::from_uci(u.trim()) else {
                return err_json(format!("invalid uci move: {u}"));
            };
            moves.push(mv);
        }
        let matched = identify_opening_from_moves(&start, &moves);
        return serde_json::json!({
            "ok": true,
            "openingNameZh": matched.map(|(_, name)| name),
            "matchedPly": matched.map(|(ply, _)| ply),
        })
        .to_string();
    }
    let Some(fen_str) = req
        .fen
        .as_deref()
        .or(req.start_fen.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return err_json("missing fen or movesUci");
    };
    let pos = match EnginePosition::from_fen(fen_str) {
        Ok(p) => p,
        Err(e) => return err_json(e),
    };
    let name = identify_opening(&pos);
    serde_json::json!({
        "ok": true,
        "openingNameZh": name,
        "matchedPly": serde_json::Value::Null,
    })
    .to_string()
}

fn handle_engine_load_pack(req_json: &str) -> String {
    let req: EngineLoadPackReq = match serde_json::from_str(req_json) {
        Ok(r) => r,
        Err(e) => return err_json(format!("bad request: {e}")),
    };
    let raw = match resolve_payload_bytes(req.bytes, req.data_base64) {
        Ok(b) => b,
        Err(e) => return err_json(e),
    };
    let key = match parse_key_hex(&req.key_hex) {
        Ok(k) => k,
        Err(e) => return err_json(e),
    };
    let hdr = match inspect_pack_header(&raw) {
        Ok(h) => h,
        Err(e) => return err_json(e),
    };
    WASM_ENGINE.with(|cell| {
        let mut session = cell.borrow_mut();
        match session.apply_option(EngineOptionUpdate::LoadPackBytes {
            data: Arc::from(raw),
            key,
        }) {
            Ok(()) => serde_json::json!({
                "ok": true,
                "assetKind": hdr.asset_kind.name(),
                "version": hdr.version,
                "keyId": hdr.key_id,
                "plainLen": hdr.plain_len,
            })
            .to_string(),
            Err(e) => err_json(e),
        }
    })
}

fn handle_engine_load_tablebase(req_json: &str) -> String {
    let req: EngineLoadBytesReq = match serde_json::from_str(req_json) {
        Ok(r) => r,
        Err(e) => return err_json(format!("bad request: {e}")),
    };
    let raw = match resolve_payload_bytes(req.bytes, req.data_base64) {
        Ok(b) => b,
        Err(e) => return err_json(e),
    };
    let len = raw.len();
    WASM_ENGINE.with(|cell| {
        let mut session = cell.borrow_mut();
        match session.apply_option(EngineOptionUpdate::TablebaseBytes(Arc::from(raw))) {
            Ok(()) => serde_json::json!({ "ok": true, "bytes": len }).to_string(),
            Err(e) => err_json(e),
        }
    })
}

fn handle_engine_load_nnue(req_json: &str) -> String {
    let req: EngineLoadBytesReq = match serde_json::from_str(req_json) {
        Ok(r) => r,
        Err(e) => return err_json(format!("bad request: {e}")),
    };
    let raw = match resolve_payload_bytes(req.bytes, req.data_base64) {
        Ok(b) => b,
        Err(e) => return err_json(e),
    };
    let len = raw.len();
    WASM_ENGINE.with(|cell| {
        let mut session = cell.borrow_mut();
        match session.apply_option(EngineOptionUpdate::EvalBytes(Arc::from(raw))) {
            Ok(()) => serde_json::json!({ "ok": true, "bytes": len }).to_string(),
            Err(e) => err_json(e),
        }
    })
}

fn handle_engine_load_book(req_json: &str) -> String {
    let req: EngineLoadBytesReq = match serde_json::from_str(req_json) {
        Ok(r) => r,
        Err(e) => return err_json(format!("bad request: {e}")),
    };
    let raw = match resolve_payload_bytes(req.bytes, req.data_base64) {
        Ok(b) => b,
        Err(e) => return err_json(e),
    };
    let len = raw.len();
    WASM_ENGINE.with(|cell| {
        let mut session = cell.borrow_mut();
        match session.apply_option(EngineOptionUpdate::BookBytes(Arc::from(raw))) {
            Ok(()) => serde_json::json!({ "ok": true, "bytes": len }).to_string(),
            Err(e) => err_json(e),
        }
    })
}

fn handle_engine_adjudicate_2020(req_json: &str) -> String {
    let req: EngineAdjudicate2020Req = match serde_json::from_str(req_json) {
        Ok(r) => r,
        Err(e) => return err_json(format!("bad request: {e}")),
    };
    let start_str = req
        .start_fen
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(xq_rules::START_FEN);
    let mut pos = match EnginePosition::from_fen(start_str) {
        Ok(p) => p,
        Err(e) => return err_json(e),
    };
    for u in &req.moves_uci {
        if let Err(e) = pos.apply_uci_move(u.trim()) {
            return err_json(e);
        }
    }
    let (status, violator) = match pos.game_repetition_status() {
        RepetitionKind::None => ("none", None),
        RepetitionKind::Draw => ("draw", None),
        RepetitionKind::PerpetualCheckBy(c) => ("perpetual_check", Some(engine_color_str(c))),
        RepetitionKind::PerpetualChaseBy(c) => ("perpetual_chase", Some(engine_color_str(c))),
    };
    serde_json::json!({
        "ok": true,
        "status": status,
        "violator": violator,
        "isForbidden": violator.is_some(),
        "isDraw": status == "draw",
    })
    .to_string()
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
        "engine_identify_opening" => handle_engine_identify_opening(req_json),
        "engine_load_pack" => handle_engine_load_pack(req_json),
        "engine_load_tablebase" => handle_engine_load_tablebase(req_json),
        "engine_load_nnue" => handle_engine_load_nnue(req_json),
        "engine_load_book" => handle_engine_load_book(req_json),
        "engine_adjudicate_2020" => handle_engine_adjudicate_2020(req_json),
        other => err_json(format!("unknown operation: {other}")),
    }
}

/// ABI version of this bridge, asserted by every host after instantiation.
///
/// * `1..=3` — implicit versions of the module built before the engine moved to wasm ABI 4:
///   no imports, no `xq_wasm_abi_version` export.
/// * `4` — embeds `xiangqix-engine` wasm ABI 4. The module now requires the
///   `env.xiangqix_now_ms` import (the engine polls it for `movetime`), and the engine's
///   own `xiangqix_wasm_*` exports it re-exports are ABI 4 as well.
pub const XQ_WASM_ABI_VERSION: u32 = 4;

#[no_mangle]
pub extern "C" fn xq_wasm_abi_version() -> u32 {
    XQ_WASM_ABI_VERSION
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

        // Verify WDL permille tuple in engine_search
        let wdl = search["wdl"].as_array().unwrap();
        assert_eq!(wdl.len(), 3);
        let wdl_sum: u64 = wdl.iter().map(|v| v.as_u64().unwrap()).sum();
        assert_eq!(wdl_sum, 1000);
    }

    #[test]
    fn wasm_engine_v6_openings_pack_tb_and_rules_2020() {
        // 1. Classical opening identification (FEN and move list)
        let after_h2e2 = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR b - - 0 1";
        let mut p = EnginePosition::from_fen(START_FEN).unwrap();
        p.apply_uci_move("h2e2").unwrap();
        let op_fen: serde_json::Value = serde_json::from_str(&dispatch_op(
            "engine_identify_opening",
            &serde_json::json!({ "fen": after_h2e2 }).to_string(),
        ))
        .unwrap();
        assert_eq!(op_fen["ok"], true);
        assert_eq!(op_fen["openingNameZh"], "中炮局");

        let op_moves: serde_json::Value = serde_json::from_str(&dispatch_op(
            "engine_identify_opening",
            &serde_json::json!({
                "startFen": START_FEN,
                "movesUci": ["h2e2", "h9g7"]
            })
            .to_string(),
        ))
        .unwrap();
        assert_eq!(op_moves["ok"], true);
        assert_eq!(op_moves["openingNameZh"], "中炮对屏风马");
        assert_eq!(op_moves["matchedPly"], 2);

        // 2. Encrypted .xqpack AEAD in-memory load & tamper rejection
        let key_hex = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
        let key = parse_key_hex(key_hex).unwrap();
        let nonce = [1u8, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
        let raw_book = xiangqix_engine::book::OpeningBook::init_builtin().to_binary_bytes();
        let packed = xiangqix_engine::pack_asset(
            xiangqix_engine::PackAssetKind::Book,
            1,
            &key,
            &nonce,
            &raw_book,
        );
        let load_ok: serde_json::Value = serde_json::from_str(&dispatch_op(
            "engine_load_pack",
            &serde_json::json!({
                "bytes": packed,
                "keyHex": key_hex
            })
            .to_string(),
        ))
        .unwrap();
        assert_eq!(load_ok["ok"], true);
        assert_eq!(load_ok["assetKind"], "book");
        assert_eq!(load_ok["keyId"], 1);

        let mut tampered = packed;
        let last = tampered.len() - 1;
        tampered[last] ^= 0xff;
        let load_bad: serde_json::Value = serde_json::from_str(&dispatch_op(
            "engine_load_pack",
            &serde_json::json!({
                "bytes": tampered,
                "keyHex": key_hex
            })
            .to_string(),
        ))
        .unwrap();
        assert_eq!(load_bad["ok"], false);

        // 3. Endgame tablebase (.xqtb) in-memory load
        let mut entries = BTreeMap::new();
        entries.insert(
            p.hash,
            (
                xiangqix_engine::TbWdl::Win,
                Some(2),
                EngineMove::from_uci("h9g7"),
            ),
        );
        let tb_bytes = xiangqix_engine::Tablebase::encode_entries(&entries);
        let tb_ok: serde_json::Value = serde_json::from_str(&dispatch_op(
            "engine_load_tablebase",
            &serde_json::json!({ "bytes": tb_bytes }).to_string(),
        ))
        .unwrap();
        assert_eq!(tb_ok["ok"], true);

        // 4. 2020 Xiangqi Competition Rules repetition adjudication
        let adj_perp: serde_json::Value = serde_json::from_str(&dispatch_op(
            "engine_adjudicate_2020",
            &serde_json::json!({
                "startFen": "4ka3/R8/9/3R5/9/9/9/9/9/5K3 w - - 0 1",
                "movesUci": ["d6e6", "e9d9", "e6d6", "d9e9", "d6e6", "e9d9", "e6d6", "d9e9"]
            })
            .to_string(),
        ))
        .unwrap();
        assert_eq!(adj_perp["ok"], true);
        assert_eq!(adj_perp["status"], "perpetual_check");
        assert_eq!(adj_perp["violator"], "red");
        assert_eq!(adj_perp["isForbidden"], true);

        let adj_draw: serde_json::Value = serde_json::from_str(&dispatch_op(
            "engine_adjudicate_2020",
            &serde_json::json!({
                "startFen": "4k4/9/9/9/9/9/9/9/9/3K5 w - - 0 1",
                "movesUci": ["d0d1", "e9e8", "d1d0", "e8e9", "d0d1", "e9e8", "d1d0", "e8e9"]
            })
            .to_string(),
        ))
        .unwrap();
        assert_eq!(adj_draw["ok"], true);
        assert_eq!(adj_draw["status"], "draw");
        assert_eq!(adj_draw["isDraw"], true);
        assert_eq!(adj_draw["isForbidden"], false);
    }
}
