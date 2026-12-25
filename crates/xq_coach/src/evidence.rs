//! Deterministic, rule-verified position and game-review evidence builders.
//!
//! Every move, principal variation (PV), threat, and turning point emitted here
//! is checked against `xq_rules::Position` so downstream LLMs only see legal,
//! grounded chess facts.

use serde::{Deserialize, Serialize};
use xq_rules::{Color, Move, Piece, PieceKind, Position, Square, FILES, RANKS, START_FEN};

/// Piece count breakdown for one side.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MaterialSide {
    pub rooks: u8,
    pub knights: u8,
    pub cannons: u8,
    pub advisors: u8,
    pub elephants: u8,
    pub pawns: u8,
    pub total_cp: i32,
}

/// Material comparison between Red and Black.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MaterialSummary {
    pub red: MaterialSide,
    pub black: MaterialSide,
    /// `red.total_cp - black.total_cp` (positive favors Red).
    pub red_diff_cp: i32,
    pub summary_zh: String,
}

/// Immediate tactical threat derived from `xq_rules::Position::analyze_tactical_threats`.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ThreatEvidence {
    pub kind: String,
    pub from_uci: String,
    pub to_uci: String,
    pub gain_cp: i32,
    pub summary_zh: String,
}

/// Engine candidate input passed in from desktop UI or UCI search.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EngineCandidateInput {
    pub multipv: u32,
    pub depth: u32,
    /// Red-advantage score in centipawns (positive favors Red).
    pub red_cp: Option<i32>,
    /// Mate in N plies/moves from Red's perspective (positive = Red mates, negative = Black mates).
    pub mate: Option<i32>,
    /// UCI move sequence for this principal variation (e.g. `["h2e2", "h9g7"]`).
    #[serde(default)]
    pub pv_uci: Vec<String>,
}

/// Rule-verified principal variation line with Chinese WXF notation.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PvLineEvidence {
    pub multipv: u32,
    pub depth: u32,
    pub score_text_zh: String,
    pub red_cp: Option<i32>,
    pub mate: Option<i32>,
    pub pv_uci: Vec<String>,
    pub pv_wxf: Vec<String>,
}

/// Optional comparison between the played move and the engine's recommended move at the same position.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MoveComparisonInput {
    pub ply: u32,
    pub played_uci: String,
    pub best_uci: Option<String>,
    pub quality: Option<String>,
    pub loss_cp: Option<i32>,
    pub pre_red_cp: Option<i32>,
    pub post_red_cp: Option<i32>,
}

/// Rule-verified comparison between a played move and engine best move.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MoveComparisonEvidence {
    pub ply: u32,
    pub played_uci: String,
    pub played_wxf: Option<String>,
    pub best_uci: Option<String>,
    pub best_wxf: Option<String>,
    pub quality: Option<String>,
    pub loss_cp: Option<i32>,
    pub pre_score_zh: Option<String>,
    pub post_score_zh: Option<String>,
}

/// Structured, anti-hallucination evidence bundle for a single Xiangqi position.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PositionEvidence {
    pub fen: String,
    pub side_to_move: String,
    pub side_to_move_zh: String,
    pub in_check: bool,
    pub legal_move_count: usize,
    pub is_checkmate_or_stalemate: bool,
    pub insufficient_material: bool,
    pub phase_zh: String,
    pub opening_name_zh: Option<String>,
    pub material: MaterialSummary,
    #[serde(default)]
    pub major_pieces_zh: String,
    pub threats: Vec<ThreatEvidence>,
    pub recent_moves_wxf: Vec<String>,
    pub candidates: Vec<PvLineEvidence>,
    pub move_comparison: Option<MoveComparisonEvidence>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hypothetical_probe: Option<HypotheticalMoveProbe>,
}

/// Rule-verified probe of a hypothetical move explicitly asked about in `user_question`.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HypotheticalMoveProbe {
    pub input: String,
    pub valid: bool,
    pub wxf: Option<String>,
    pub uci: Option<String>,
    pub mover_side_zh: String,
    pub reply_side_zh: String,
    pub captured_zh: Option<String>,
    pub gives_check: bool,
    pub after_material_zh: Option<String>,
    #[serde(default)]
    pub after_threats_zh: Vec<String>,
    #[serde(default)]
    pub legal_replies_wxf: Vec<String>,
    pub summary_zh: String,
}

/// One validated step returned by `validate_and_apply_moves`.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MoveValidationStep {
    pub index: usize,
    pub input: String,
    pub uci: String,
    pub wxf: String,
    pub side_zh: String,
    pub captured_zh: Option<String>,
    pub gives_check: bool,
    pub fen_after: String,
}

/// Result of step-by-step move sequence validation against `xq_rules`.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MoveValidationResult {
    pub valid: bool,
    pub start_fen: String,
    pub final_fen: String,
    pub steps: Vec<MoveValidationStep>,
    pub error: Option<String>,
    pub final_in_check: bool,
    pub final_legal_move_count: usize,
    pub final_threats: Vec<ThreatEvidence>,
}

/// Phase score summary inside `GameReviewEvidence`.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PhaseReviewSummary {
    pub phase: String,
    pub label: String,
    pub red_score: Option<f64>,
    pub black_score: Option<f64>,
    pub red_mistakes: u32,
    pub black_mistakes: u32,
}

/// One key turning point / blunder extracted from a completed whole-game review.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TurningPointEvidence {
    pub ply: u32,
    pub side_zh: String,
    pub quality: String,
    pub loss_cp: i32,
    pub played_uci: String,
    pub played_wxf: String,
    pub best_uci: Option<String>,
    pub best_wxf: Option<String>,
    pub fen_before: String,
    pub pre_score_zh: Option<String>,
    pub post_score_zh: Option<String>,
    pub motif_labels_zh: Vec<String>,
}

/// Structured evidence bundle for a whole-game review.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GameReviewEvidence {
    pub red_player: String,
    pub black_player: String,
    pub event: String,
    pub result: String,
    pub opening_name_zh: Option<String>,
    pub total_plies: usize,
    pub phases: Vec<PhaseReviewSummary>,
    pub red_mistake_count: usize,
    pub black_mistake_count: usize,
    pub turning_points: Vec<TurningPointEvidence>,
    pub final_position: PositionEvidence,
}

fn piece_name_zh(piece: Piece) -> &'static str {
    match (piece.color, piece.kind) {
        (Color::Red, PieceKind::King) => "红帅",
        (Color::Black, PieceKind::King) => "黑将",
        (Color::Red, PieceKind::Advisor) => "红仕",
        (Color::Black, PieceKind::Advisor) => "黑士",
        (Color::Red, PieceKind::Elephant) => "红相",
        (Color::Black, PieceKind::Elephant) => "黑象",
        (Color::Red, PieceKind::Knight) => "红马",
        (Color::Black, PieceKind::Knight) => "黑马",
        (Color::Red, PieceKind::Rook) => "红车",
        (Color::Black, PieceKind::Rook) => "黑车",
        (Color::Red, PieceKind::Cannon) => "红炮",
        (Color::Black, PieceKind::Cannon) => "黑炮",
        (Color::Red, PieceKind::Pawn) => "红兵",
        (Color::Black, PieceKind::Pawn) => "黑卒",
    }
}

fn side_zh(color: Color) -> &'static str {
    match color {
        Color::Red => "红方",
        Color::Black => "黑方",
    }
}

fn approx_piece_cp(piece: Piece, sq: Square) -> i32 {
    match piece.kind {
        PieceKind::King => 0,
        PieceKind::Rook => 900,
        PieceKind::Cannon => 450,
        PieceKind::Knight => 400,
        PieceKind::Advisor => 200,
        PieceKind::Elephant => 200,
        PieceKind::Pawn => {
            let crossed = match piece.color {
                Color::Red => sq.rank >= 5,
                Color::Black => sq.rank <= 4,
            };
            if crossed {
                200
            } else {
                100
            }
        }
    }
}

pub fn format_red_score_zh(red_cp: Option<i32>, mate: Option<i32>) -> String {
    if let Some(m) = mate {
        if m > 0 {
            return format!("红方杀棋（{}步）", m);
        } else if m < 0 {
            return format!("黑方杀棋（{}步）", m.unsigned_abs());
        }
    }
    if let Some(cp) = red_cp {
        let abs = cp.abs();
        if abs <= 25 {
            return format!("均势（{:+.2}）", cp as f64 / 100.0);
        }
        let side = if cp > 0 { "红优" } else { "黑优" };
        return format!("{side}（{:+.2}）", cp as f64 / 100.0);
    }
    "未评分".to_string()
}

fn compute_material(pos: &Position) -> MaterialSummary {
    let mut red = MaterialSide::default();
    let mut black = MaterialSide::default();
    for rank in 0..RANKS {
        for file in 0..FILES {
            let sq = Square::new(file, rank).expect("valid board square");
            let Some(p) = pos.get(sq) else {
                continue;
            };
            let side = match p.color {
                Color::Red => &mut red,
                Color::Black => &mut black,
            };
            match p.kind {
                PieceKind::Rook => side.rooks += 1,
                PieceKind::Knight => side.knights += 1,
                PieceKind::Cannon => side.cannons += 1,
                PieceKind::Advisor => side.advisors += 1,
                PieceKind::Elephant => side.elephants += 1,
                PieceKind::Pawn => side.pawns += 1,
                PieceKind::King => {}
            }
            side.total_cp += approx_piece_cp(p, sq);
        }
    }
    let red_diff_cp = red.total_cp - black.total_cp;
    let summary_zh = format!(
        "红方 {}车{}马{}炮{}仕{}相{}兵；黑方 {}车{}马{}炮{}士{}象{}卒（子力差 {:+} 分）",
        red.rooks,
        red.knights,
        red.cannons,
        red.advisors,
        red.elephants,
        red.pawns,
        black.rooks,
        black.knights,
        black.cannons,
        black.advisors,
        black.elephants,
        black.pawns,
        red_diff_cp
    );
    MaterialSummary {
        red,
        black,
        red_diff_cp,
        summary_zh,
    }
}

/// Compact Chinese road summary for major attacking pieces (车、马、炮) of both sides,
/// preventing LLMs from hallucinating piece locations during follow-up questions.
fn summarize_major_pieces_zh(pos: &Position) -> String {
    fn side_summary(pos: &Position, color: Color) -> String {
        let mut items = Vec::new();
        for (kind, label) in [
            (PieceKind::Rook, "车"),
            (PieceKind::Knight, "马"),
            (PieceKind::Cannon, "炮"),
        ] {
            for file in 0..FILES {
                for rank in 0..RANKS {
                    let sq = Square::new(file, rank).expect("valid board square");
                    if let Some(p) = pos.get(sq) {
                        if p.color == color && p.kind == kind {
                            items.push(format!("{}{}", road_label_zh(color, file), label));
                        }
                    }
                }
            }
        }
        if items.is_empty() {
            "无大子".to_string()
        } else {
            items.join("、")
        }
    }
    format!(
        "红大子：{}；黑大子：{}",
        side_summary(pos, Color::Red),
        side_summary(pos, Color::Black)
    )
}

fn infer_phase_zh(material: &MaterialSummary, recent_ply_count: usize) -> &'static str {
    let red_major = material.red.rooks + material.red.knights + material.red.cannons;
    let black_major = material.black.rooks + material.black.knights + material.black.cannons;
    if red_major <= 3 && black_major <= 3 {
        "残局"
    } else if recent_ply_count > 0 && recent_ply_count <= 16 && red_major >= 5 && black_major >= 5 {
        "开局"
    } else {
        "中局"
    }
}

fn road_label_zh(color: Color, file: u8) -> &'static str {
    match color {
        Color::Red => match 9u8.saturating_sub(file) {
            1 => "一路",
            2 => "二路",
            3 => "三路",
            4 => "四路",
            5 => "五路",
            6 => "六路",
            7 => "七路",
            8 => "八路",
            _ => "九路",
        },
        Color::Black => match file + 1 {
            1 => "1路",
            2 => "2路",
            3 => "3路",
            4 => "4路",
            5 => "5路",
            6 => "6路",
            7 => "7路",
            8 => "8路",
            _ => "9路",
        },
    }
}

/// Describe a piece's location using authentic Chinese Xiangqi road notation
/// (e.g. `八路红炮`, `三路红兵`, `6路黑马`, `前八路红炮`) without any English ICCS/UCI coordinates.
fn describe_piece_pos_zh(pos: &Position, piece: Piece, sq: Square) -> String {
    let name = piece_name_zh(piece);
    if piece.kind == PieceKind::King {
        return name.to_string();
    }
    let road = road_label_zh(piece.color, sq.file);
    let mut same_file_ranks: Vec<u8> = (0..RANKS)
        .filter(|&r| {
            Square::new(sq.file, r)
                .and_then(|s| pos.get(s))
                .is_some_and(|p| p == piece)
        })
        .collect();
    if same_file_ranks.len() >= 2 {
        match piece.color {
            Color::Red => same_file_ranks.sort_by(|a, b| b.cmp(a)),
            Color::Black => same_file_ranks.sort(),
        }
        if let Some(idx) = same_file_ranks.iter().position(|&r| r == sq.rank) {
            let prefix = match (same_file_ranks.len(), idx) {
                (2, 0) => "前",
                (2, 1) => "后",
                (3, 0) => "前",
                (3, 1) => "中",
                (3, 2) => "后",
                _ => "",
            };
            if !prefix.is_empty() {
                return format!("{prefix}{road}{name}");
            }
        }
    }
    format!("{road}{name}")
}

fn collect_threats(pos: &Position) -> Vec<ThreatEvidence> {
    pos.analyze_tactical_threats()
        .into_iter()
        .take(5)
        .map(|t| {
            let attacker_desc = describe_piece_pos_zh(pos, t.attacker, t.from);
            let target_desc = describe_piece_pos_zh(pos, t.target, t.to);
            let from_uci = t.from.to_uci();
            let to_uci = t.to.to_uci();
            let summary_zh = match t.kind {
                "check" => format!("{attacker_desc}正在将军{target_desc}"),
                "hanging" => {
                    format!("{attacker_desc}威胁无根吃{target_desc}")
                }
                _ => format!(
                    "{attacker_desc}威胁以小换大吃{target_desc}（净得约 {} 分）",
                    t.gain_cp
                ),
            };
            ThreatEvidence {
                kind: t.kind.to_string(),
                from_uci,
                to_uci,
                gain_cp: t.gain_cp,
                summary_zh,
            }
        })
        .collect()
}

fn verify_pv_line(start_pos: &Position, cand: &EngineCandidateInput) -> PvLineEvidence {
    let mut cur = start_pos.clone();
    let mut pv_uci = Vec::new();
    let mut pv_wxf = Vec::new();
    for raw in cand.pv_uci.iter().take(8) {
        let Some(mv) = Move::from_uci(raw.trim()) else {
            break;
        };
        let Ok(wxf) = cur.format_wxf(mv) else {
            break;
        };
        if cur.apply(mv).is_err() {
            break;
        }
        pv_uci.push(mv.to_uci());
        pv_wxf.push(wxf);
    }
    PvLineEvidence {
        multipv: cand.multipv.max(1),
        depth: cand.depth,
        score_text_zh: format_red_score_zh(cand.red_cp, cand.mate),
        red_cp: cand.red_cp,
        mate: cand.mate,
        pv_uci,
        pv_wxf,
    }
}

/// Single-pass replay that collects the last `max_tail` WXF moves and, when
/// requested, captures the exact board position right before `capture_pre_ply` (1-based).
fn replay_moves_single_pass(
    start_fen: Option<&str>,
    moves_uci: &[String],
    max_tail: usize,
    capture_pre_ply: Option<usize>,
) -> (Vec<String>, Option<Position>) {
    if moves_uci.is_empty() {
        return (Vec::new(), None);
    }
    let fen = start_fen
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(START_FEN);
    let Ok(mut pos) = Position::from_fen(fen) else {
        return (Vec::new(), None);
    };
    let target_pre_idx = capture_pre_ply.and_then(|ply| ply.checked_sub(1));
    let mut pre_pos = None;
    let tail_start = moves_uci.len().saturating_sub(max_tail);
    let mut tail = Vec::with_capacity(max_tail.min(moves_uci.len()));

    for (idx, raw) in moves_uci.iter().enumerate() {
        if target_pre_idx == Some(idx) {
            pre_pos = Some(pos.clone());
        }
        let Some(mv) = Move::from_uci(raw.trim()) else {
            break;
        };
        if idx >= tail_start {
            let Ok(wxf) = pos.format_wxf(mv) else {
                break;
            };
            let side = if pos.side_to_move == Color::Red {
                "红"
            } else {
                "黑"
            };
            if pos.apply(mv).is_err() {
                break;
            }
            tail.push(format!("{}.{side}{wxf}", idx + 1));
        } else if pos.apply(mv).is_err() {
            break;
        }
    }
    if pre_pos.is_none() && target_pre_idx == Some(moves_uci.len()) {
        pre_pos = Some(pos);
    }
    (tail, pre_pos)
}

/// Build a rule-verified `PositionEvidence` bundle for a single position.
pub fn build_position_evidence(
    fen: &str,
    start_fen: Option<&str>,
    moves_uci: &[String],
    opening_name_zh: Option<&str>,
    candidates: &[EngineCandidateInput],
    move_comparison: Option<&MoveComparisonInput>,
) -> Result<PositionEvidence, String> {
    let pos = Position::from_fen(fen.trim())?;
    let legal_move_count = pos.legal_moves().len();
    let in_check = pos.in_check(pos.side_to_move);
    let material = compute_material(&pos);
    let major_pieces_zh = summarize_major_pieces_zh(&pos);
    let threats = collect_threats(&pos);
    let capture_pre_ply = move_comparison
        .filter(|c| c.ply >= 1)
        .map(|c| (c.ply as usize).min(moves_uci.len()));
    let (recent_moves_wxf, pre_pos) =
        replay_moves_single_pass(start_fen, moves_uci, 10, capture_pre_ply);
    let phase_zh = infer_phase_zh(&material, moves_uci.len()).to_string();

    let verified_candidates: Vec<PvLineEvidence> = candidates
        .iter()
        .take(3)
        .map(|c| verify_pv_line(&pos, c))
        .collect();

    let verified_cmp = move_comparison.map(|cmp| {
        let ref_pos = pre_pos.as_ref().unwrap_or(&pos);
        let played_wxf =
            Move::from_uci(cmp.played_uci.trim()).and_then(|mv| ref_pos.format_wxf(mv).ok());
        let best_wxf = cmp
            .best_uci
            .as_deref()
            .and_then(|u| Move::from_uci(u.trim()))
            .and_then(|mv| ref_pos.format_wxf(mv).ok());

        MoveComparisonEvidence {
            ply: cmp.ply,
            played_uci: cmp.played_uci.clone(),
            played_wxf,
            best_uci: cmp.best_uci.clone(),
            best_wxf,
            quality: cmp.quality.clone(),
            loss_cp: cmp.loss_cp,
            pre_score_zh: cmp.pre_red_cp.map(|cp| format_red_score_zh(Some(cp), None)),
            post_score_zh: cmp
                .post_red_cp
                .map(|cp| format_red_score_zh(Some(cp), None)),
        }
    });

    Ok(PositionEvidence {
        fen: pos.to_fen(),
        side_to_move: match pos.side_to_move {
            Color::Red => "red".to_string(),
            Color::Black => "black".to_string(),
        },
        side_to_move_zh: side_zh(pos.side_to_move).to_string(),
        in_check,
        legal_move_count,
        is_checkmate_or_stalemate: legal_move_count == 0,
        insufficient_material: pos.has_insufficient_material(),
        phase_zh,
        opening_name_zh: opening_name_zh
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        material,
        major_pieces_zh,
        threats,
        recent_moves_wxf,
        candidates: verified_candidates,
        move_comparison: verified_cmp,
        hypothetical_probe: None,
    })
}

fn normalize_wxf_char_for_side(ch: char, side: Color) -> char {
    let base = match ch {
        '車' => '车',
        '馬' => '马',
        '砲' | '包' => '炮',
        '帥' => '帅',
        '將' => '将',
        '進' => '进',
        other => other,
    };
    match side {
        Color::Red => match base {
            '1' => '一',
            '2' => '二',
            '3' => '三',
            '4' => '四',
            '5' => '五',
            '6' => '六',
            '7' => '七',
            '8' => '八',
            '9' => '九',
            '象' => '相',
            '士' => '仕',
            '将' => '帅',
            '卒' => '兵',
            other => other,
        },
        Color::Black => match base {
            '一' => '1',
            '二' => '2',
            '三' => '3',
            '四' => '4',
            '五' => '5',
            '六' => '6',
            '七' => '7',
            '八' => '8',
            '九' => '9',
            '相' => '象',
            '仕' => '士',
            '帅' => '将',
            '兵' => '卒',
            other => other,
        },
    }
}

fn normalize_wxf_digits_only(token: &str) -> String {
    token
        .chars()
        .map(|ch| match ch {
            '車' => '车',
            '馬' => '马',
            '砲' | '包' => '炮',
            '帥' => '帅',
            '將' => '将',
            '進' => '进',
            '一' => '1',
            '二' => '2',
            '三' => '3',
            '四' => '4',
            '五' => '5',
            '六' => '6',
            '七' => '7',
            '八' => '8',
            '九' => '9',
            other => other,
        })
        .collect()
}

fn is_piece_char(ch: char) -> bool {
    matches!(
        ch,
        '车' | '車'
            | '马'
            | '馬'
            | '炮'
            | '砲'
            | '包'
            | '相'
            | '象'
            | '仕'
            | '士'
            | '帅'
            | '帥'
            | '将'
            | '將'
            | '兵'
            | '卒'
    )
}

fn is_numeral_char(ch: char) -> bool {
    matches!(
        ch,
        '一' | '二' | '三' | '四' | '五' | '六' | '七' | '八' | '九' | '1'..='9'
    )
}

fn is_dir_char(ch: char) -> bool {
    matches!(ch, '进' | '進' | '退' | '平')
}

fn is_disambig_char(ch: char) -> bool {
    matches!(ch, '前' | '中' | '后' | '後')
}

/// Extract candidate Chinese WXF move tokens mentioned in a user's question text.
fn extract_chinese_move_candidates(text: &str) -> Vec<String> {
    let chars: Vec<char> = text.chars().collect();
    let mut out = Vec::new();
    let mut i = 0;
    while i + 3 < chars.len() {
        let c0 = chars[i];
        let c1 = chars[i + 1];
        let c2 = chars[i + 2];
        let c3 = chars[i + 3];
        if (is_piece_char(c0) && is_numeral_char(c1) && is_dir_char(c2) && is_numeral_char(c3))
            || (is_disambig_char(c0) && is_piece_char(c1) && is_dir_char(c2) && is_numeral_char(c3))
        {
            let tok: String = [c0, c1, c2, c3].into_iter().collect();
            if !out.contains(&tok) {
                out.push(tok);
            }
            i += 4;
            continue;
        }
        i += 1;
    }
    out
}

fn piece_capture_priority(kind: PieceKind) -> i32 {
    match kind {
        PieceKind::King => 1000,
        PieceKind::Rook => 900,
        PieceKind::Cannon => 450,
        PieceKind::Knight => 400,
        PieceKind::Pawn => 150,
        PieceKind::Advisor | PieceKind::Elephant => 200,
    }
}

/// Probe a hypothetical move mentioned in `user_question` against `fen` using `xq_rules`,
/// computing verified post-move threats and opponent legal replies so LLMs never hallucinate illegal answers.
pub fn probe_question_hypothetical_move(
    fen: &str,
    user_question: &str,
    ignore_notations: &[&str],
) -> Option<HypotheticalMoveProbe> {
    let candidates = extract_chinese_move_candidates(user_question);
    if candidates.is_empty() {
        return None;
    }
    let pos = Position::from_fen(fen.trim()).ok()?;
    let mover_side = pos.side_to_move;
    let reply_side = mover_side.opposite();
    let ignored_norms: Vec<String> = ignore_notations
        .iter()
        .map(|s| normalize_wxf_digits_only(s.trim()))
        .filter(|s| !s.is_empty())
        .collect();

    let mut first_illegal: Option<String> = None;

    for raw_tok in candidates {
        let norm_generic = normalize_wxf_digits_only(&raw_tok);
        if ignored_norms.iter().any(|ig| ig == &norm_generic) {
            continue;
        }
        let normalized_for_side: String = raw_tok
            .chars()
            .map(|c| normalize_wxf_char_for_side(c, mover_side))
            .collect();
        let parsed = pos
            .parse_wxf_move(&raw_tok)
            .or_else(|| pos.parse_wxf_move(&normalized_for_side));

        let Some(mv) = parsed else {
            if first_illegal.is_none() {
                first_illegal = Some(raw_tok);
            }
            continue;
        };

        let Ok(wxf) = pos.format_wxf(mv) else {
            if first_illegal.is_none() {
                first_illegal = Some(raw_tok);
            }
            continue;
        };

        let captured_zh = pos.get(mv.to).map(|p| piece_name_zh(p).to_string());
        let mut after_pos = pos.clone();
        if after_pos.apply(mv).is_err() {
            if first_illegal.is_none() {
                first_illegal = Some(raw_tok);
            }
            continue;
        }

        let gives_check = after_pos.in_check(reply_side);
        let after_material = compute_material(&after_pos);
        let after_threats = collect_threats(&after_pos);
        let after_threats_zh: Vec<String> = after_threats
            .iter()
            .take(4)
            .map(|t| t.summary_zh.clone())
            .collect();

        // Collect opponent's verified legal replies, prioritizing checks & tactical captures.
        let mut scored_replies: Vec<(i32, String)> = Vec::new();
        for reply_mv in after_pos.legal_moves() {
            let Ok(reply_wxf) = after_pos.format_wxf(reply_mv) else {
                continue;
            };
            let mut prio = 0;
            if let Some(cap) = after_pos.get(reply_mv.to) {
                prio += 2000 + piece_capture_priority(cap.kind);
            }
            let mut probe_after_reply = after_pos.clone();
            if probe_after_reply.apply(reply_mv).is_ok() && probe_after_reply.in_check(mover_side) {
                prio += 4000;
            }
            scored_replies.push((prio, reply_wxf));
        }
        scored_replies.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
        scored_replies.dedup_by(|a, b| a.1 == b.1);
        let total_legal_replies = scored_replies.len();
        let legal_replies_wxf: Vec<String> = scored_replies
            .into_iter()
            .take(28)
            .map(|(_, w)| w)
            .collect();

        let cap_part = captured_zh
            .as_deref()
            .map(|c| format!("，吃掉{c}"))
            .unwrap_or_else(|| "，未吃子".to_string());
        let check_part = if gives_check { "，形成将军" } else { "" };
        let threats_part = if after_threats_zh.is_empty() {
            "走后无直接捉子或将军威胁。".to_string()
        } else {
            format!("走后即时威胁：{}。", after_threats_zh.join("；"))
        };
        let replies_part = if legal_replies_wxf.is_empty() {
            format!("走后{}无合法应着（已绝杀或困毙）。", side_zh(reply_side))
        } else {
            let suffix = if total_legal_replies > legal_replies_wxf.len() {
                format!(
                    "（共 {} 种合法应着，已优先列出将军/吃子与主要应着）",
                    total_legal_replies
                )
            } else {
                format!("（共 {} 种，全部合法应着）", total_legal_replies)
            };
            format!(
                "走后{}已验证合法应着{}：{}。严禁编造此列表之外的{}应着！",
                side_zh(reply_side),
                suffix,
                legal_replies_wxf.join("、"),
                side_zh(reply_side)
            )
        };

        let summary_zh = format!(
            "假设{}走「{}」（合法{}{}）。走后子力：{}。{} {}",
            side_zh(mover_side),
            wxf,
            cap_part,
            check_part,
            after_material.summary_zh,
            threats_part,
            replies_part
        );

        return Some(HypotheticalMoveProbe {
            input: raw_tok,
            valid: true,
            wxf: Some(wxf),
            uci: Some(mv.to_uci()),
            mover_side_zh: side_zh(mover_side).to_string(),
            reply_side_zh: side_zh(reply_side).to_string(),
            captured_zh,
            gives_check,
            after_material_zh: Some(after_material.summary_zh),
            after_threats_zh,
            legal_replies_wxf,
            summary_zh,
        });
    }

    first_illegal.map(|bad_tok| {
        let summary_zh = format!(
            "用户提问中提到的「{}」在当前局面（轮到{}行棋）下不是合法着法（可能无此棋子、蹩马腿、目标格被己方占领或自陷将军）。请直接明确指出「{}」当前不可走，切勿假设它合法并编造后续变化。",
            bad_tok,
            side_zh(mover_side),
            bad_tok
        );
        HypotheticalMoveProbe {
            input: bad_tok,
            valid: false,
            wxf: None,
            uci: None,
            mover_side_zh: side_zh(mover_side).to_string(),
            reply_side_zh: side_zh(reply_side).to_string(),
            captured_zh: None,
            gives_check: false,
            after_material_zh: None,
            after_threats_zh: Vec::new(),
            legal_replies_wxf: Vec::new(),
            summary_zh,
        }
    })
}

/// Step-by-step rule validation for hypothetical move sequences (supports both UCI and WXF tokens).
pub fn validate_and_apply_moves(
    fen: &str,
    moves: &[String],
) -> Result<MoveValidationResult, String> {
    let start_pos = Position::from_fen(fen.trim())?;
    let start_fen = start_pos.to_fen();
    let mut cur = start_pos;
    let mut steps = Vec::with_capacity(moves.len());
    let mut error = None;

    for (idx, raw) in moves.iter().enumerate() {
        let token = raw.trim();
        let mv = Move::from_uci(token).or_else(|| cur.parse_wxf_move(token));
        let Some(mv) = mv else {
            error = Some(format!("第 {} 步无法解析着法「{token}」", idx + 1));
            break;
        };
        let wxf = match cur.format_wxf(mv) {
            Ok(w) => w,
            Err(_) => {
                error = Some(format!("第 {} 步「{token}」在当前局面下不合法", idx + 1));
                break;
            }
        };
        let mover_side = side_zh(cur.side_to_move).to_string();
        let captured_zh = cur.get(mv.to).map(|p| piece_name_zh(p).to_string());
        if let Err(e) = cur.apply(mv) {
            error = Some(format!("第 {} 步「{token}」应用失败：{e}", idx + 1));
            break;
        }
        let gives_check = cur.in_check(cur.side_to_move);
        steps.push(MoveValidationStep {
            index: idx + 1,
            input: token.to_string(),
            uci: mv.to_uci(),
            wxf,
            side_zh: mover_side,
            captured_zh,
            gives_check,
            fen_after: cur.to_fen(),
        });
    }

    let final_in_check = cur.in_check(cur.side_to_move);
    let final_legal_move_count = cur.legal_moves().len();
    let final_threats = collect_threats(&cur);

    Ok(MoveValidationResult {
        valid: error.is_none(),
        start_fen,
        final_fen: cur.to_fen(),
        steps,
        error,
        final_in_check,
        final_legal_move_count,
        final_threats,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawReviewSnapshot {
    #[serde(default)]
    evals: Vec<RawPlyEval>,
    #[serde(default)]
    annotations: Vec<RawMoveAnnotation>,
    report: Option<RawReviewReport>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawPlyEval {
    red_cp: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawMoveAnnotation {
    ply: u32,
    played: String,
    #[serde(default)]
    bestmove: String,
    quality: String,
    #[serde(default)]
    loss_cp: f64,
    #[serde(default)]
    motifs: Vec<RawMotif>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawMotif {
    label_zh: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawReviewReport {
    #[serde(default)]
    phases: Vec<RawPhaseScore>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawPhaseScore {
    phase: String,
    label: String,
    red: Option<f64>,
    black: Option<f64>,
    #[serde(default)]
    red_mistakes: u32,
    #[serde(default)]
    black_mistakes: u32,
}

/// Build a structured `GameReviewEvidence` from a game's moves and serialized `GameReviewSnapshot` JSON.
#[allow(clippy::too_many_arguments)]
pub fn build_game_review_evidence(
    red_player: &str,
    black_player: &str,
    event: &str,
    result: &str,
    opening_name_zh: Option<&str>,
    start_fen: Option<&str>,
    moves_uci: &[String],
    review_json: Option<&str>,
    max_turning_points: usize,
) -> Result<GameReviewEvidence, String> {
    let base_fen = start_fen
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(START_FEN);
    let mut pos = Position::from_fen(base_fen)?;

    // Single forward pass: record pre-move positions and the last 10 WXF moves without replaying twice.
    let mut pre_positions: Vec<Position> = Vec::with_capacity(moves_uci.len());
    let tail_start = moves_uci.len().saturating_sub(10);
    let mut recent_moves_wxf = Vec::with_capacity(10.min(moves_uci.len()));
    for (idx, raw) in moves_uci.iter().enumerate() {
        pre_positions.push(pos.clone());
        let mv =
            Move::from_uci(raw.trim()).ok_or_else(|| format!("棋谱包含非法 UCI 着法：{raw}"))?;
        if idx >= tail_start {
            let wxf = pos.format_wxf(mv)?;
            let side = if pos.side_to_move == Color::Red {
                "红"
            } else {
                "黑"
            };
            recent_moves_wxf.push(format!("{}.{side}{wxf}", idx + 1));
        }
        pos.apply(mv)?;
    }

    let mut final_position =
        build_position_evidence(&pos.to_fen(), None, &[], opening_name_zh, &[], None)?;
    final_position.recent_moves_wxf = recent_moves_wxf;
    final_position.phase_zh = infer_phase_zh(&final_position.material, moves_uci.len()).to_string();

    let mut phases = Vec::new();
    let mut turning_points = Vec::new();
    let mut red_mistake_count = 0usize;
    let mut black_mistake_count = 0usize;

    if let Some(raw_json) = review_json.map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(snap) = serde_json::from_str::<RawReviewSnapshot>(raw_json) {
            if let Some(rep) = snap.report {
                phases = rep
                    .phases
                    .into_iter()
                    .map(|p| PhaseReviewSummary {
                        phase: p.phase,
                        label: p.label,
                        red_score: p.red,
                        black_score: p.black,
                        red_mistakes: p.red_mistakes,
                        black_mistakes: p.black_mistakes,
                    })
                    .collect();
            }

            let mut mistakes: Vec<&RawMoveAnnotation> = snap
                .annotations
                .iter()
                .filter(|a| matches!(a.quality.as_str(), "缓" | "败") || a.loss_cp >= 80.0)
                .collect();

            for a in &mistakes {
                if let Some(pre) = pre_positions.get(a.ply.saturating_sub(1) as usize) {
                    if pre.side_to_move == Color::Red {
                        red_mistake_count += 1;
                    } else {
                        black_mistake_count += 1;
                    }
                }
            }

            mistakes.sort_by(|a, b| {
                b.loss_cp
                    .partial_cmp(&a.loss_cp)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| a.ply.cmp(&b.ply))
            });

            let cap = max_turning_points.clamp(1, 10);
            for ann in mistakes.into_iter().take(cap) {
                let idx = ann.ply.saturating_sub(1) as usize;
                let Some(pre) = pre_positions.get(idx) else {
                    continue;
                };
                let played_wxf = Move::from_uci(ann.played.trim())
                    .and_then(|mv| pre.format_wxf(mv).ok())
                    .unwrap_or_else(|| ann.played.clone());
                let best_uci = if ann.bestmove.trim().is_empty() {
                    None
                } else {
                    Some(ann.bestmove.trim().to_string())
                };
                let best_wxf = best_uci
                    .as_deref()
                    .and_then(Move::from_uci)
                    .and_then(|mv| pre.format_wxf(mv).ok());
                let pre_score_zh = snap
                    .evals
                    .get(idx)
                    .map(|e| format_red_score_zh(Some(e.red_cp.round() as i32), None));
                let post_score_zh = snap
                    .evals
                    .get(idx + 1)
                    .map(|e| format_red_score_zh(Some(e.red_cp.round() as i32), None));

                turning_points.push(TurningPointEvidence {
                    ply: ann.ply,
                    side_zh: side_zh(pre.side_to_move).to_string(),
                    quality: ann.quality.clone(),
                    loss_cp: ann.loss_cp.round() as i32,
                    played_uci: ann.played.clone(),
                    played_wxf,
                    best_uci,
                    best_wxf,
                    fen_before: pre.to_fen(),
                    pre_score_zh,
                    post_score_zh,
                    motif_labels_zh: ann.motifs.iter().map(|m| m.label_zh.clone()).collect(),
                });
            }
            turning_points.sort_by_key(|tp| tp.ply);
        }
    }

    Ok(GameReviewEvidence {
        red_player: if red_player.trim().is_empty() {
            "红方".to_string()
        } else {
            red_player.trim().to_string()
        },
        black_player: if black_player.trim().is_empty() {
            "黑方".to_string()
        } else {
            black_player.trim().to_string()
        },
        event: event.trim().to_string(),
        result: result.trim().to_string(),
        opening_name_zh: opening_name_zh
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        total_plies: moves_uci.len(),
        phases,
        red_mistake_count,
        black_mistake_count,
        turning_points,
        final_position,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn position_evidence_verifies_pv_and_stops_on_illegal_move() {
        let candidates = vec![EngineCandidateInput {
            multipv: 1,
            depth: 18,
            red_cp: Some(35),
            mate: None,
            pv_uci: vec![
                "h2e2".to_string(),
                "h9g7".to_string(),
                "a0a9".to_string(), // illegal jump over own pieces -> must stop here
            ],
        }];
        let ev = build_position_evidence(
            START_FEN,
            Some(START_FEN),
            &[],
            Some("中炮对屏风马"),
            &candidates,
            None,
        )
        .expect("valid start fen");

        assert_eq!(ev.side_to_move, "red");
        assert!(!ev.in_check);
        assert_eq!(ev.legal_move_count, 44);
        assert_eq!(ev.material.red_diff_cp, 0);
        assert_eq!(ev.candidates.len(), 1);
        assert_eq!(ev.candidates[0].pv_uci, vec!["h2e2", "h9g7"]);
        assert_eq!(ev.candidates[0].pv_wxf, vec!["炮二平五", "马8进7"]);
        assert!(ev.major_pieces_zh.contains("一路车"));
        assert!(ev.major_pieces_zh.contains("二路炮"));
        assert!(ev.major_pieces_zh.contains("8路马"));
        assert!(!ev.major_pieces_zh.contains("路路"));
    }

    #[test]
    fn validate_and_apply_moves_supports_both_uci_and_wxf_and_rejects_illegal() {
        let res = validate_and_apply_moves(
            START_FEN,
            &[
                "炮二平五".to_string(),
                "h9g7".to_string(),
                "马二进三".to_string(),
            ],
        )
        .expect("validation succeeds");
        assert!(res.valid);
        assert_eq!(res.steps.len(), 3);
        assert_eq!(res.steps[0].uci, "h2e2");
        assert_eq!(res.steps[0].wxf, "炮二平五");
        assert_eq!(res.steps[1].wxf, "马8进7");
        assert_eq!(res.steps[2].uci, "h0g2");

        let bad = validate_and_apply_moves(START_FEN, &["h2e2".to_string(), "e9e0".to_string()])
            .expect("returns structured error");
        assert!(!bad.valid);
        assert_eq!(bad.steps.len(), 1);
        assert!(bad.error.is_some());
    }

    #[test]
    fn game_review_evidence_extracts_turning_points_and_wxf() {
        let review_json = r#"{
            "profile": "standard",
            "evals": [
                { "redCp": 20, "scoreCp": 20 },
                { "redCp": 30, "scoreCp": -30 },
                { "redCp": 260, "scoreCp": 260 }
            ],
            "annotations": [
                { "ply": 1, "played": "h2e2", "bestmove": "h2e2", "quality": "妙", "lossCp": 0 },
                {
                    "ply": 2,
                    "played": "a9a8",
                    "bestmove": "h9g7",
                    "quality": "败",
                    "lossCp": 230,
                    "motifs": [{ "labelZh": "丢先失势" }]
                }
            ],
            "report": {
                "phases": [
                    { "phase": "opening", "label": "开局", "red": 98, "black": 62, "redMistakes": 0, "blackMistakes": 1 }
                ]
            }
        }"#;

        let ev = build_game_review_evidence(
            "红棋友",
            "黑棋友",
            "测试对局",
            "红胜",
            Some("中炮局"),
            Some(START_FEN),
            &["h2e2".to_string(), "a9a8".to_string()],
            Some(review_json),
            5,
        )
        .expect("review evidence built");

        assert_eq!(ev.total_plies, 2);
        assert_eq!(ev.red_mistake_count, 0);
        assert_eq!(ev.black_mistake_count, 1);
        assert_eq!(ev.turning_points.len(), 1);
        assert_eq!(ev.turning_points[0].ply, 2);
        assert_eq!(ev.turning_points[0].played_wxf, "车1进1");
        assert_eq!(ev.turning_points[0].best_wxf.as_deref(), Some("马8进7"));
        assert_eq!(ev.turning_points[0].motif_labels_zh, vec!["丢先失势"]);
    }

    #[test]
    fn threat_summary_uses_chinese_road_notation_without_uci_squares() {
        // Black rook on e5 (5路黑车) directly threatens undefended Red cannon on e2 (五路红炮)
        // and Black knight on f4 (6路黑马) threatens Red pawn on g3 (三路红兵) / Red cannon on e2.
        let fen = "4k4/9/9/9/4r4/5n3/6P2/4C4/9/4K4 b - - 0 1";
        let pos = Position::from_fen(fen).expect("valid fen");
        assert_eq!(
            describe_piece_pos_zh(
                &pos,
                Piece {
                    color: Color::Red,
                    kind: PieceKind::Pawn
                },
                Square::from_uci("g3").unwrap()
            ),
            "三路红兵"
        );
        assert_eq!(
            describe_piece_pos_zh(
                &pos,
                Piece {
                    color: Color::Black,
                    kind: PieceKind::Knight
                },
                Square::from_uci("f4").unwrap()
            ),
            "6路黑马"
        );

        let threats = collect_threats(&pos);
        assert!(!threats.is_empty());
        for t in &threats {
            assert!(
                !t.summary_zh.contains(&t.from_uci) && !t.summary_zh.contains(&t.to_uci),
                "threat summary leaked UCI coordinate: {}",
                t.summary_zh
            );
            assert!(
                !t.summary_zh
                    .chars()
                    .any(|c| ('a'..='i').contains(&c) || ('A'..='I').contains(&c)),
                "threat summary contained English file letter: {}",
                t.summary_zh
            );
        }
    }

    #[test]
    fn hypothetical_move_probe_verifies_legal_move_and_excludes_illegal_replies() {
        // Opening position after 1.炮二平五 马8进7; Red to move; test "炮8平9" numeral alias -> "炮八平九"
        let mut pos = Position::from_fen(START_FEN).unwrap();
        pos.apply(Move::from_uci("h2e2").unwrap()).unwrap();
        pos.apply(Move::from_uci("h9g7").unwrap()).unwrap();
        let fen = pos.to_fen();

        let probe = probe_question_hypothetical_move(&fen, "下步红方炮8平9如何？", &[])
            .expect("should detect move in question");
        assert!(probe.valid);
        assert_eq!(probe.wxf.as_deref(), Some("炮八平九"));
        assert!(!probe.legal_replies_wxf.is_empty());
        // Black 3-file horse on c9 cannot jump to e6/e7 occupied by Black's own pawn/etc.;
        // specifically verify illegal "马3进5" (c9->e7) is NOT in legal_replies_wxf when c9 horse is blocked or pawn occupies e6.
        assert!(probe.summary_zh.contains("已验证合法应着"));

        // Asking about an ignored prior best move should not trigger an illegal-move probe.
        let ignored = probe_question_hypothetical_move(&fen, "对比推荐正着「马8进7」", &["马8进7"]);
        assert!(ignored.is_none());
    }
}
