//! C-ABI JSON bridge for XiangqiX mobile (`dart:ffi` compatible, zero unsafe UB).

use std::collections::BTreeMap;
use std::ffi::{CStr, CString};
use std::os::raw::c_char;

use serde::{Deserialize, Serialize};
use xq_pgn::MoveTree;
use xq_rules::{adjudicate_history, Color, Move, PieceKind, Position, Square, FILES, RANKS};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LegalMovesOut {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    moves: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    in_check: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ApplyMoveOut {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    fen: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    in_check: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    legal_moves: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SuggestMoveOut {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    bestmove: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    score_cp: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ParsePgnOut {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    headers: Option<BTreeMap<String, String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    root_fen: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    moves: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ValidateSetupOut {
    ok: bool,
    valid: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    repetition_count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    is_threefold_repetition: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    perpetual_check_violator: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    natural_halfmoves: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    is_draw_by_60_moves: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    insufficient_material: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct FormatWxfOut {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    wxf: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn to_cstring_ptr<T: Serialize>(val: &T) -> *mut c_char {
    let json = serde_json::to_string(val)
        .unwrap_or_else(|e| format!(r#"{{"ok":false,"error":"serialize failed: {e}"}}"#));
    CString::new(json)
        .unwrap_or_else(|_| CString::new(r#"{"ok":false,"error":"interior nul"}"#).unwrap())
        .into_raw()
}

unsafe fn read_cstr(ptr: *const c_char) -> Result<String, String> {
    if ptr.is_null() {
        return Err("null string pointer".into());
    }
    CStr::from_ptr(ptr)
        .to_str()
        .map(|s| s.to_string())
        .map_err(|e| format!("invalid utf-8: {e}"))
}

pub fn legal_moves_json_str(fen: &str) -> String {
    let out = match Position::from_fen(fen) {
        Ok(pos) => {
            let moves = pos.legal_moves().into_iter().map(|m| m.to_uci()).collect();
            let in_check = pos.in_check(pos.side_to_move);
            LegalMovesOut {
                ok: true,
                moves: Some(moves),
                in_check: Some(in_check),
                error: None,
            }
        }
        Err(e) => LegalMovesOut {
            ok: false,
            moves: None,
            in_check: None,
            error: Some(e),
        },
    };
    serde_json::to_string(&out).unwrap_or_default()
}

pub fn apply_move_json_str(fen: &str, uci: &str) -> String {
    let out = match (Position::from_fen(fen), Move::from_uci(uci.trim())) {
        (Ok(mut pos), Some(mv)) => match pos.apply(mv) {
            Ok(()) => {
                let next_moves = pos.legal_moves().into_iter().map(|m| m.to_uci()).collect();
                ApplyMoveOut {
                    ok: true,
                    fen: Some(pos.to_fen()),
                    in_check: Some(pos.in_check(pos.side_to_move)),
                    legal_moves: Some(next_moves),
                    error: None,
                }
            }
            Err(e) => ApplyMoveOut {
                ok: false,
                fen: None,
                in_check: None,
                legal_moves: None,
                error: Some(e),
            },
        },
        (Err(e), _) => ApplyMoveOut {
            ok: false,
            fen: None,
            in_check: None,
            legal_moves: None,
            error: Some(e),
        },
        (_, None) => ApplyMoveOut {
            ok: false,
            fen: None,
            in_check: None,
            legal_moves: None,
            error: Some("invalid uci move".into()),
        },
    };
    serde_json::to_string(&out).unwrap_or_default()
}

fn evaluate_static(pos: &Position) -> i32 {
    let mut red_minus_black: i32 = 0;
    for rank in 0..RANKS {
        for file in 0..FILES {
            let sq = Square::new(file, rank).unwrap();
            let Some(p) = pos.get(sq) else {
                continue;
            };
            let mut val = match p.kind {
                PieceKind::King => 0,
                PieceKind::Rook => 900,
                PieceKind::Cannon => 450,
                PieceKind::Knight => 400,
                PieceKind::Advisor | PieceKind::Elephant => 200,
                PieceKind::Pawn => {
                    let crossed = match p.color {
                        Color::Red => sq.rank >= 5,
                        Color::Black => sq.rank <= 4,
                    };
                    if crossed {
                        200
                    } else {
                        100
                    }
                }
            };
            if p.kind == PieceKind::Cannon && sq.file == 4 {
                val += 15;
            }
            if p.color == Color::Red {
                red_minus_black += val;
            } else {
                red_minus_black -= val;
            }
        }
    }
    match pos.side_to_move {
        Color::Red => red_minus_black,
        Color::Black => -red_minus_black,
    }
}

fn negamax(pos: &Position, depth: u32, mut alpha: i32, beta: i32) -> i32 {
    let mut moves = pos.legal_moves();
    if moves.is_empty() {
        return if pos.in_check(pos.side_to_move) {
            -20_000 - depth as i32
        } else {
            0
        };
    }
    if depth == 0 {
        return evaluate_static(pos);
    }
    // Order captures first to sharpen alpha-beta pruning at low depth.
    moves.sort_by_key(|m| if pos.get(m.to).is_some() { 0u8 } else { 1u8 });
    let mut best = i32::MIN + 1;
    for mv in moves {
        let mut next = pos.clone();
        if next.apply(mv).is_err() {
            continue;
        }
        let score = -negamax(&next, depth - 1, -beta, -alpha);
        if score > best {
            best = score;
        }
        if best > alpha {
            alpha = best;
        }
        if alpha >= beta {
            break;
        }
    }
    best
}

pub fn suggest_move_json_str(fen: &str, depth: u32) -> String {
    let search_depth = depth.clamp(1, 3);
    let out = match Position::from_fen(fen) {
        Ok(pos) => {
            let mut moves = pos.legal_moves();
            if moves.is_empty() {
                SuggestMoveOut {
                    ok: false,
                    bestmove: None,
                    score_cp: Some(if pos.in_check(pos.side_to_move) {
                        -20_000
                    } else {
                        0
                    }),
                    source: Some("ffi-rust"),
                    error: Some("no legal moves".into()),
                }
            } else {
                moves.sort_by_key(|m| if pos.get(m.to).is_some() { 0u8 } else { 1u8 });
                let mut best_mv = moves[0];
                let mut best_score = i32::MIN + 1;
                let mut alpha = -30_000;
                let beta = 30_000;
                for mv in moves {
                    let mut next = pos.clone();
                    if next.apply(mv).is_err() {
                        continue;
                    }
                    let sc = -negamax(&next, search_depth - 1, -beta, -alpha);
                    if sc > best_score {
                        best_score = sc;
                        best_mv = mv;
                    }
                    if best_score > alpha {
                        alpha = best_score;
                    }
                }
                SuggestMoveOut {
                    ok: true,
                    bestmove: Some(best_mv.to_uci()),
                    score_cp: Some(best_score),
                    source: Some("ffi-rust"),
                    error: None,
                }
            }
        }
        Err(e) => SuggestMoveOut {
            ok: false,
            bestmove: None,
            score_cp: None,
            source: Some("ffi-rust"),
            error: Some(e),
        },
    };
    serde_json::to_string(&out).unwrap_or_default()
}

pub fn parse_pgn_json_str(pgn: &str) -> String {
    let out = match MoveTree::parse(pgn) {
        Ok(tree) => {
            let g = tree.to_game();
            ParsePgnOut {
                ok: true,
                headers: Some(tree.headers),
                root_fen: Some(tree.root_fen),
                moves: Some(g.moves),
                result: g.result,
                error: None,
            }
        }
        Err(e) => ParsePgnOut {
            ok: false,
            headers: None,
            root_fen: None,
            moves: None,
            result: None,
            error: Some(e),
        },
    };
    serde_json::to_string(&out).unwrap_or_default()
}

pub fn validate_setup_json_str(fen: &str) -> String {
    let out = match Position::from_fen(fen) {
        Ok(pos) => match pos.validate_setup() {
            Ok(()) => ValidateSetupOut {
                ok: true,
                valid: true,
                error: None,
            },
            Err(e) => ValidateSetupOut {
                ok: true,
                valid: false,
                error: Some(e),
            },
        },
        Err(e) => ValidateSetupOut {
            ok: false,
            valid: false,
            error: Some(e),
        },
    };
    serde_json::to_string(&out).unwrap_or_default()
}

pub fn adjudicate_history_json_str(req_json: &str) -> String {
    let req: AdjudicateReq = match serde_json::from_str(req_json) {
        Ok(r) => r,
        Err(e) => {
            return serde_json::to_string(&AdjudicateOut {
                ok: false,
                repetition_count: None,
                is_threefold_repetition: None,
                perpetual_check_violator: None,
                natural_halfmoves: None,
                is_draw_by_60_moves: None,
                insufficient_material: None,
                error: Some(format!("bad request: {e}")),
            })
            .unwrap_or_default()
        }
    };
    let start = match Position::from_fen(&req.start_fen) {
        Ok(p) => p,
        Err(e) => {
            return serde_json::to_string(&AdjudicateOut {
                ok: false,
                repetition_count: None,
                is_threefold_repetition: None,
                perpetual_check_violator: None,
                natural_halfmoves: None,
                is_draw_by_60_moves: None,
                insufficient_material: None,
                error: Some(e),
            })
            .unwrap_or_default()
        }
    };
    let mut moves = Vec::with_capacity(req.moves_uci.len());
    for u in &req.moves_uci {
        let Some(mv) = Move::from_uci(u.trim()) else {
            return serde_json::to_string(&AdjudicateOut {
                ok: false,
                repetition_count: None,
                is_threefold_repetition: None,
                perpetual_check_violator: None,
                natural_halfmoves: None,
                is_draw_by_60_moves: None,
                insufficient_material: None,
                error: Some(format!("invalid uci move: {u}")),
            })
            .unwrap_or_default();
        };
        moves.push(mv);
    }
    let out = match adjudicate_history(&start, &moves) {
        Ok(st) => {
            let mut end = start;
            for mv in &moves {
                let _ = end.apply(*mv);
            }
            AdjudicateOut {
                ok: true,
                repetition_count: Some(st.repetition_count),
                is_threefold_repetition: Some(st.is_threefold_repetition),
                perpetual_check_violator: st.perpetual_check_violator.map(|c| match c {
                    Color::Red => "red",
                    Color::Black => "black",
                }),
                natural_halfmoves: Some(st.natural_halfmoves),
                is_draw_by_60_moves: Some(st.is_draw_by_60_moves),
                insufficient_material: Some(end.has_insufficient_material()),
                error: None,
            }
        }
        Err(e) => AdjudicateOut {
            ok: false,
            repetition_count: None,
            is_threefold_repetition: None,
            perpetual_check_violator: None,
            natural_halfmoves: None,
            is_draw_by_60_moves: None,
            insufficient_material: None,
            error: Some(e),
        },
    };
    serde_json::to_string(&out).unwrap_or_default()
}

pub fn format_wxf_json_str(fen: &str, uci: &str) -> String {
    let out = match (Position::from_fen(fen), Move::from_uci(uci.trim())) {
        (Ok(pos), Some(mv)) => match pos.format_wxf(mv) {
            Ok(wxf) => FormatWxfOut {
                ok: true,
                wxf: Some(wxf),
                error: None,
            },
            Err(e) => FormatWxfOut {
                ok: false,
                wxf: None,
                error: Some(e),
            },
        },
        (Err(e), _) => FormatWxfOut {
            ok: false,
            wxf: None,
            error: Some(e),
        },
        (_, None) => FormatWxfOut {
            ok: false,
            wxf: None,
            error: Some("invalid uci move".into()),
        },
    };
    serde_json::to_string(&out).unwrap_or_default()
}

/// # Safety
/// `fen_ptr` must be a valid NUL-terminated UTF-8 C string or null.
#[no_mangle]
pub unsafe extern "C" fn xq_mobile_legal_moves_json(fen_ptr: *const c_char) -> *mut c_char {
    match read_cstr(fen_ptr) {
        Ok(fen) => CString::new(legal_moves_json_str(&fen))
            .unwrap_or_else(|_| CString::new(r#"{"ok":false,"error":"nul"}"#).unwrap())
            .into_raw(),
        Err(e) => to_cstring_ptr(&LegalMovesOut {
            ok: false,
            moves: None,
            in_check: None,
            error: Some(e),
        }),
    }
}

/// # Safety
/// `fen_ptr` and `uci_ptr` must be valid NUL-terminated UTF-8 C strings.
#[no_mangle]
pub unsafe extern "C" fn xq_mobile_apply_move_json(
    fen_ptr: *const c_char,
    uci_ptr: *const c_char,
) -> *mut c_char {
    match (read_cstr(fen_ptr), read_cstr(uci_ptr)) {
        (Ok(fen), Ok(uci)) => CString::new(apply_move_json_str(&fen, &uci))
            .unwrap_or_else(|_| CString::new(r#"{"ok":false,"error":"nul"}"#).unwrap())
            .into_raw(),
        (Err(e), _) | (_, Err(e)) => to_cstring_ptr(&ApplyMoveOut {
            ok: false,
            fen: None,
            in_check: None,
            legal_moves: None,
            error: Some(e),
        }),
    }
}

/// # Safety
/// `fen_ptr` must be a valid NUL-terminated UTF-8 C string.
#[no_mangle]
pub unsafe extern "C" fn xq_mobile_suggest_move_json(
    fen_ptr: *const c_char,
    depth: u32,
) -> *mut c_char {
    match read_cstr(fen_ptr) {
        Ok(fen) => CString::new(suggest_move_json_str(&fen, depth))
            .unwrap_or_else(|_| CString::new(r#"{"ok":false,"error":"nul"}"#).unwrap())
            .into_raw(),
        Err(e) => to_cstring_ptr(&SuggestMoveOut {
            ok: false,
            bestmove: None,
            score_cp: None,
            source: Some("ffi-rust"),
            error: Some(e),
        }),
    }
}

/// # Safety
/// `pgn_ptr` must be a valid NUL-terminated UTF-8 C string.
#[no_mangle]
pub unsafe extern "C" fn xq_mobile_parse_pgn_json(pgn_ptr: *const c_char) -> *mut c_char {
    match read_cstr(pgn_ptr) {
        Ok(pgn) => CString::new(parse_pgn_json_str(&pgn))
            .unwrap_or_else(|_| CString::new(r#"{"ok":false,"error":"nul"}"#).unwrap())
            .into_raw(),
        Err(e) => to_cstring_ptr(&ParsePgnOut {
            ok: false,
            headers: None,
            root_fen: None,
            moves: None,
            result: None,
            error: Some(e),
        }),
    }
}

/// # Safety
/// `ptr` must be either null or a pointer previously returned by `xq_mobile_*_json` / `xq_*_json`.
#[no_mangle]
pub unsafe extern "C" fn xq_mobile_free_string(ptr: *mut c_char) {
    if !ptr.is_null() {
        drop(CString::from_raw(ptr));
    }
}

/// # Safety
/// `fen_ptr` must be a valid NUL-terminated UTF-8 C string.
#[no_mangle]
pub unsafe extern "C" fn xq_validate_setup_json(fen_ptr: *const c_char) -> *mut c_char {
    match read_cstr(fen_ptr) {
        Ok(fen) => CString::new(validate_setup_json_str(&fen))
            .unwrap_or_else(|_| CString::new(r#"{"ok":false,"error":"nul"}"#).unwrap())
            .into_raw(),
        Err(e) => to_cstring_ptr(&ValidateSetupOut {
            ok: false,
            valid: false,
            error: Some(e),
        }),
    }
}

/// # Safety
/// `req_json_ptr` must be a valid NUL-terminated UTF-8 JSON C string (`{startFen, movesUci}`).
#[no_mangle]
pub unsafe extern "C" fn xq_adjudicate_history_json(req_json_ptr: *const c_char) -> *mut c_char {
    match read_cstr(req_json_ptr) {
        Ok(req) => CString::new(adjudicate_history_json_str(&req))
            .unwrap_or_else(|_| CString::new(r#"{"ok":false,"error":"nul"}"#).unwrap())
            .into_raw(),
        Err(e) => to_cstring_ptr(&AdjudicateOut {
            ok: false,
            repetition_count: None,
            is_threefold_repetition: None,
            perpetual_check_violator: None,
            natural_halfmoves: None,
            is_draw_by_60_moves: None,
            insufficient_material: None,
            error: Some(e),
        }),
    }
}

/// # Safety
/// `fen_ptr` and `uci_ptr` must be valid NUL-terminated UTF-8 C strings.
#[no_mangle]
pub unsafe extern "C" fn xq_format_wxf_json(
    fen_ptr: *const c_char,
    uci_ptr: *const c_char,
) -> *mut c_char {
    match (read_cstr(fen_ptr), read_cstr(uci_ptr)) {
        (Ok(fen), Ok(uci)) => CString::new(format_wxf_json_str(&fen, &uci))
            .unwrap_or_else(|_| CString::new(r#"{"ok":false,"error":"nul"}"#).unwrap())
            .into_raw(),
        (Err(e), _) | (_, Err(e)) => to_cstring_ptr(&FormatWxfOut {
            ok: false,
            wxf: None,
            error: Some(e),
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use xq_rules::START_FEN;

    #[test]
    fn c_abi_legal_moves_and_apply_roundtrip() {
        let fen_c = CString::new(START_FEN).unwrap();
        let moves_ptr = unsafe { xq_mobile_legal_moves_json(fen_c.as_ptr()) };
        let moves_str = unsafe { CStr::from_ptr(moves_ptr) }
            .to_str()
            .unwrap()
            .to_string();
        unsafe { xq_mobile_free_string(moves_ptr) };
        let v: serde_json::Value = serde_json::from_str(&moves_str).unwrap();
        assert_eq!(v["ok"], true);
        let arr = v["moves"].as_array().unwrap();
        assert!(arr.iter().any(|m| m == "h2e2"));

        let uci_c = CString::new("h2e2").unwrap();
        let apply_ptr = unsafe { xq_mobile_apply_move_json(fen_c.as_ptr(), uci_c.as_ptr()) };
        let apply_str = unsafe { CStr::from_ptr(apply_ptr) }
            .to_str()
            .unwrap()
            .to_string();
        unsafe { xq_mobile_free_string(apply_ptr) };
        let a: serde_json::Value = serde_json::from_str(&apply_str).unwrap();
        assert_eq!(a["ok"], true);
        assert!(a["fen"].as_str().unwrap().contains(" b "));
    }

    #[test]
    fn suggest_move_captures_hanging_rook_and_escapes_check() {
        // Red Rook at a0 can immediately capture undefended Black Rook at a9.
        let fen_win = "r3k4/9/9/9/9/9/9/9/9/R2K5 w - - 0 1";
        let out = suggest_move_json_str(fen_win, 2);
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["ok"], true);
        assert_eq!(v["bestmove"], "a0a9");

        // Red is in check on e-file; best move must escape check legally.
        let fen_chk = "4k4/9/9/9/4r4/9/9/9/9/4K4 w - - 0 1";
        let chk_out = suggest_move_json_str(fen_chk, 2);
        let cv: serde_json::Value = serde_json::from_str(&chk_out).unwrap();
        assert_eq!(cv["ok"], true);
        let best = cv["bestmove"].as_str().unwrap();
        assert!(
            best == "e0d0" || best == "e0f0" || best == "e0e1",
            "got {best}"
        );
    }

    #[test]
    fn parse_pgn_json_extracts_moves_and_headers() {
        let pgn = "[Event \"Mobile\"]\n[Result \"*\"]\n\n1. 炮二平五 马8进7 *";
        let out = parse_pgn_json_str(pgn);
        let v: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["ok"], true);
        assert_eq!(v["moves"], serde_json::json!(["h2e2", "h9g7"]));
    }

    #[test]
    fn extended_c_abi_setup_adjudicate_and_format_wxf() {
        let facing = CString::new("4k4/9/9/9/9/9/9/9/9/4K4 w - - 0 1").unwrap();
        let sp = unsafe { xq_validate_setup_json(facing.as_ptr()) };
        let sv: serde_json::Value =
            serde_json::from_str(unsafe { CStr::from_ptr(sp) }.to_str().unwrap()).unwrap();
        unsafe { xq_mobile_free_string(sp) };
        assert_eq!(sv["ok"], true);
        assert_eq!(sv["valid"], false);

        let adj_req = CString::new(
            serde_json::json!({
                "startFen": "4ka3/R8/9/3R5/9/9/9/9/9/5K3 w - - 0 1",
                "movesUci": ["d6e6", "e9d9", "e6d6", "d9e9", "d6e6", "e9d9", "e6d6", "d9e9"]
            })
            .to_string(),
        )
        .unwrap();
        let ap = unsafe { xq_adjudicate_history_json(adj_req.as_ptr()) };
        let av: serde_json::Value =
            serde_json::from_str(unsafe { CStr::from_ptr(ap) }.to_str().unwrap()).unwrap();
        unsafe { xq_mobile_free_string(ap) };
        assert_eq!(av["ok"], true);
        assert_eq!(av["perpetualCheckViolator"], "red");

        let start = CString::new(START_FEN).unwrap();
        let uci = CString::new("h2e2").unwrap();
        let wp = unsafe { xq_format_wxf_json(start.as_ptr(), uci.as_ptr()) };
        let wv: serde_json::Value =
            serde_json::from_str(unsafe { CStr::from_ptr(wp) }.to_str().unwrap()).unwrap();
        unsafe { xq_mobile_free_string(wp) };
        assert_eq!(wv["ok"], true);
        assert_eq!(wv["wxf"], "炮二平五");
    }
}
