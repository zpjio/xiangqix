//! Xiangqi rules: board, FEN, legal moves (XiangqiX).

mod mark;

pub use mark::{annotator_tag, origin_host, zobrist_seed, LEGACY_ZOBRIST_SEED};

use std::fmt;

pub const FILES: u8 = 9;
pub const RANKS: u8 = 10;

/// Starting position used by Pikafish / common UCI hosts.
pub const START_FEN: &str = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Color {
    Red,
    Black,
}

impl Color {
    pub fn opposite(self) -> Self {
        match self {
            Color::Red => Color::Black,
            Color::Black => Color::Red,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum PieceKind {
    King,     // 帅/将 K/k
    Advisor,  // 仕/士 A/a
    Elephant, // 相/象 B/b
    Knight,   // 马 N/n
    Rook,     // 车 R/r
    Cannon,   // 炮 C/c
    Pawn,     // 兵/卒 P/p
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Piece {
    pub color: Color,
    pub kind: PieceKind,
}

impl Piece {
    pub fn from_fen_char(c: char) -> Option<Self> {
        let color = if c.is_ascii_uppercase() {
            Color::Red
        } else {
            Color::Black
        };
        let kind = match c.to_ascii_lowercase() {
            'k' => PieceKind::King,
            'a' => PieceKind::Advisor,
            'b' => PieceKind::Elephant,
            'n' => PieceKind::Knight,
            'r' => PieceKind::Rook,
            'c' => PieceKind::Cannon,
            'p' => PieceKind::Pawn,
            _ => return None,
        };
        Some(Self { color, kind })
    }

    pub fn to_fen_char(self) -> char {
        let c = match self.kind {
            PieceKind::King => 'k',
            PieceKind::Advisor => 'a',
            PieceKind::Elephant => 'b',
            PieceKind::Knight => 'n',
            PieceKind::Rook => 'r',
            PieceKind::Cannon => 'c',
            PieceKind::Pawn => 'p',
        };
        if self.color == Color::Red {
            c.to_ascii_uppercase()
        } else {
            c
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Square {
    pub file: u8, // 0..8 (a..i)
    pub rank: u8, // 0..9 (0 = red bottom in FEN rank 9)
}

impl Square {
    pub fn new(file: u8, rank: u8) -> Option<Self> {
        if file < FILES && rank < RANKS {
            Some(Self { file, rank })
        } else {
            None
        }
    }

    /// ICCS / UCI square like `a0` .. `i9`.
    pub fn from_uci(s: &str) -> Option<Self> {
        let b = s.as_bytes();
        if b.len() != 2 {
            return None;
        }
        let file = b[0].wrapping_sub(b'a');
        let rank = b[1].wrapping_sub(b'0');
        Self::new(file, rank)
    }

    pub fn to_uci(self) -> String {
        format!("{}{}", (b'a' + self.file) as char, self.rank)
    }

    fn idx(self) -> usize {
        self.rank as usize * FILES as usize + self.file as usize
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Move {
    pub from: Square,
    pub to: Square,
}

impl Move {
    pub fn from_uci(s: &str) -> Option<Self> {
        if !s.is_ascii() || s.len() != 4 {
            return None;
        }
        Some(Self {
            from: Square::from_uci(&s[0..2])?,
            to: Square::from_uci(&s[2..4])?,
        })
    }

    pub fn to_uci(self) -> String {
        format!("{}{}", self.from.to_uci(), self.to.to_uci())
    }
}

impl fmt::Display for Move {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.to_uci())
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Position {
    squares: [Option<Piece>; 90],
    pub side_to_move: Color,
    pub halfmove_clock: u32,
    pub fullmove_number: u32,
}

impl Default for Position {
    fn default() -> Self {
        Self::start()
    }
}

impl Position {
    pub fn empty() -> Self {
        Self {
            squares: [None; 90],
            side_to_move: Color::Red,
            halfmove_clock: 0,
            fullmove_number: 1,
        }
    }

    pub fn start() -> Self {
        Self::from_fen(START_FEN).expect("START_FEN")
    }

    pub fn get(&self, sq: Square) -> Option<Piece> {
        self.squares[sq.idx()]
    }

    pub fn set(&mut self, sq: Square, piece: Option<Piece>) {
        self.squares[sq.idx()] = piece;
    }

    pub fn from_fen(fen: &str) -> Result<Self, String> {
        if fen.contains(['\r', '\n', '\0']) {
            return Err("invalid fen: unexpected control character".into());
        }
        let mut parts = fen.split_whitespace();
        let board = parts.next().ok_or("missing board")?;
        let stm = parts.next().unwrap_or("w");
        let _castle = parts.next(); // unused in xiangqi
        let _ep = parts.next();
        let half = parts
            .next()
            .unwrap_or("0")
            .parse::<u32>()
            .map_err(|_| "bad halfmove")?;
        let full = parts
            .next()
            .unwrap_or("1")
            .parse::<u32>()
            .map_err(|_| "bad fullmove")?;
        if parts.next().is_some() {
            return Err("invalid fen: trailing tokens".into());
        }

        let mut pos = Self::empty();
        pos.halfmove_clock = half;
        pos.fullmove_number = full;
        pos.side_to_move = match stm {
            "w" | "r" | "R" => Color::Red,
            "b" | "B" => Color::Black,
            _ => return Err(format!("bad side-to-move: {stm}")),
        };

        let ranks: Vec<&str> = board.split('/').collect();
        if ranks.len() != 10 {
            return Err(format!("expected 10 ranks, got {}", ranks.len()));
        }
        for (ri, rank_str) in ranks.iter().enumerate() {
            let fen_rank = 9 - ri; // FEN first rank is black's back rank (rank 9)
            let mut file: u8 = 0;
            for ch in rank_str.chars() {
                if matches!(ch, '1'..='9') {
                    file = file
                        .checked_add(ch.to_digit(10).unwrap() as u8)
                        .ok_or("file overflow")?;
                } else {
                    let piece =
                        Piece::from_fen_char(ch).ok_or_else(|| format!("bad piece {ch}"))?;
                    let sq = Square::new(file, fen_rank as u8).ok_or("bad square")?;
                    pos.set(sq, Some(piece));
                    file += 1;
                }
                if file > FILES {
                    return Err("too many files".into());
                }
            }
            if file != FILES {
                return Err(format!("rank {fen_rank} width {file}"));
            }
        }
        Ok(pos)
    }

    pub fn to_fen(&self) -> String {
        let mut ranks = Vec::with_capacity(10);
        for fen_row in 0..10 {
            let rank = 9 - fen_row;
            let mut empty = 0u8;
            let mut row = String::new();
            for file in 0..FILES {
                let sq = Square::new(file, rank).unwrap();
                match self.get(sq) {
                    None => empty += 1,
                    Some(p) => {
                        if empty > 0 {
                            row.push(char::from_digit(empty as u32, 10).unwrap());
                            empty = 0;
                        }
                        row.push(p.to_fen_char());
                    }
                }
            }
            if empty > 0 {
                row.push(char::from_digit(empty as u32, 10).unwrap());
            }
            ranks.push(row);
        }
        let stm = match self.side_to_move {
            Color::Red => 'w',
            Color::Black => 'b',
        };
        format!(
            "{} {stm} - - {} {}",
            ranks.join("/"),
            self.halfmove_clock,
            self.fullmove_number
        )
    }

    pub fn legal_moves(&self) -> Vec<Move> {
        let mut moves = Vec::new();
        for rank in 0..RANKS {
            for file in 0..FILES {
                let from = Square::new(file, rank).unwrap();
                if let Some(piece) = self.get(from) {
                    if piece.color != self.side_to_move {
                        continue;
                    }
                    self.gen_piece_moves(from, piece, &mut moves);
                }
            }
        }
        moves.retain(|m| self.is_legal_after(*m));
        moves
    }

    fn is_legal_after(&self, mv: Move) -> bool {
        let mut next = self.clone();
        next.apply_unchecked(mv);
        !next.kings_facing() && !next.in_check(self.side_to_move)
    }

    fn kings_facing(&self) -> bool {
        let (Some(rk), Some(bk)) = (self.find_king(Color::Red), self.find_king(Color::Black))
        else {
            return false;
        };
        if rk.file != bk.file {
            return false;
        }
        let (lo, hi) = if rk.rank < bk.rank {
            (rk.rank, bk.rank)
        } else {
            (bk.rank, rk.rank)
        };
        for r in (lo + 1)..hi {
            if self.get(Square::new(rk.file, r).unwrap()).is_some() {
                return false;
            }
        }
        true
    }

    fn find_king(&self, color: Color) -> Option<Square> {
        for rank in 0..RANKS {
            for file in 0..FILES {
                let sq = Square::new(file, rank).unwrap();
                if let Some(Piece {
                    color: c,
                    kind: PieceKind::King,
                }) = self.get(sq)
                {
                    if c == color {
                        return Some(sq);
                    }
                }
            }
        }
        None
    }

    pub fn in_check(&self, color: Color) -> bool {
        let Some(king) = self.find_king(color) else {
            return false;
        };
        let enemy = color.opposite();
        // Generate pseudo-attacks from enemy pieces without legality filter.
        for rank in 0..RANKS {
            for file in 0..FILES {
                let from = Square::new(file, rank).unwrap();
                if let Some(piece) = self.get(from) {
                    if piece.color != enemy {
                        continue;
                    }
                    let mut attacks = Vec::new();
                    self.gen_piece_moves(from, piece, &mut attacks);
                    if attacks.iter().any(|m| m.to == king) {
                        return true;
                    }
                }
            }
        }
        false
    }

    pub fn apply(&mut self, mv: Move) -> Result<(), String> {
        if !self.legal_moves().contains(&mv) {
            return Err(format!("illegal move {}", mv.to_uci()));
        }
        self.apply_unchecked(mv);
        Ok(())
    }

    fn apply_unchecked(&mut self, mv: Move) {
        let is_capture = self.get(mv.to).is_some();
        let piece = self.get(mv.from);
        self.set(mv.from, None);
        self.set(mv.to, piece);
        if self.side_to_move == Color::Black {
            self.fullmove_number += 1;
        }
        self.side_to_move = self.side_to_move.opposite();
        // FEN halfmove clock: reset on capture; otherwise count quiet half-moves.
        // (Natural 60-move adjudication separately excludes checking moves.)
        if is_capture {
            self.halfmove_clock = 0;
        } else {
            self.halfmove_clock = self.halfmove_clock.saturating_add(1);
        }
    }

    fn gen_piece_moves(&self, from: Square, piece: Piece, out: &mut Vec<Move>) {
        match piece.kind {
            PieceKind::King => self.gen_king(from, piece.color, out),
            PieceKind::Advisor => self.gen_advisor(from, piece.color, out),
            PieceKind::Elephant => self.gen_elephant(from, piece.color, out),
            PieceKind::Knight => self.gen_knight(from, piece.color, out),
            PieceKind::Rook => self.gen_rook_like(from, piece.color, false, out),
            PieceKind::Cannon => self.gen_rook_like(from, piece.color, true, out),
            PieceKind::Pawn => self.gen_pawn(from, piece.color, out),
        }
    }

    fn push_if_ok(&self, from: Square, to: Square, us: Color, out: &mut Vec<Move>) {
        if let Some(p) = self.get(to) {
            if p.color == us {
                return;
            }
        }
        out.push(Move { from, to });
    }

    fn in_palace(color: Color, sq: Square) -> bool {
        let files_ok = (3..=5).contains(&sq.file);
        match color {
            Color::Red => files_ok && sq.rank <= 2,
            Color::Black => files_ok && sq.rank >= 7,
        }
    }

    fn gen_king(&self, from: Square, us: Color, out: &mut Vec<Move>) {
        for (df, dr) in [(1i8, 0), (-1, 0), (0, 1), (0, -1)] {
            let Some(to) = offset(from, df, dr) else {
                continue;
            };
            if Self::in_palace(us, to) {
                self.push_if_ok(from, to, us, out);
            }
        }
    }

    fn gen_advisor(&self, from: Square, us: Color, out: &mut Vec<Move>) {
        for (df, dr) in [(1i8, 1), (1, -1), (-1, 1), (-1, -1)] {
            let Some(to) = offset(from, df, dr) else {
                continue;
            };
            if Self::in_palace(us, to) {
                self.push_if_ok(from, to, us, out);
            }
        }
    }

    fn gen_elephant(&self, from: Square, us: Color, out: &mut Vec<Move>) {
        for (df, dr) in [(2i8, 2), (2, -2), (-2, 2), (-2, -2)] {
            let Some(eye) = offset(from, df / 2, dr / 2) else {
                continue;
            };
            if self.get(eye).is_some() {
                continue;
            }
            let Some(to) = offset(from, df, dr) else {
                continue;
            };
            let river_ok = match us {
                Color::Red => to.rank <= 4,
                Color::Black => to.rank >= 5,
            };
            if river_ok {
                self.push_if_ok(from, to, us, out);
            }
        }
    }

    fn gen_knight(&self, from: Square, us: Color, out: &mut Vec<Move>) {
        // (block df,dr) -> destinations
        let hops = [
            ((0i8, 1), [(-1i8, 2), (1, 2)]),
            ((0, -1), [(-1, -2), (1, -2)]),
            ((1, 0), [(2, -1), (2, 1)]),
            ((-1, 0), [(-2, -1), (-2, 1)]),
        ];
        for ((bdf, bdr), dests) in hops {
            let Some(block) = offset(from, bdf, bdr) else {
                continue;
            };
            if self.get(block).is_some() {
                continue;
            }
            for (df, dr) in dests {
                if let Some(to) = offset(from, df, dr) {
                    self.push_if_ok(from, to, us, out);
                }
            }
        }
    }

    fn gen_rook_like(&self, from: Square, us: Color, cannon: bool, out: &mut Vec<Move>) {
        for (df, dr) in [(1i8, 0), (-1, 0), (0, 1), (0, -1)] {
            let mut jumped = false;
            let mut steps = 1i8;
            while let Some(to) = offset(from, df * steps, dr * steps) {
                match self.get(to) {
                    None => {
                        // rook: empty always ok; cannon: empty only before screen
                        if !cannon || !jumped {
                            out.push(Move { from, to });
                        }
                    }
                    Some(p) => {
                        if !cannon {
                            if p.color != us {
                                out.push(Move { from, to });
                            }
                            break;
                        } else if !jumped {
                            jumped = true;
                        } else {
                            if p.color != us {
                                out.push(Move { from, to });
                            }
                            break;
                        }
                    }
                }
                steps += 1;
            }
        }
    }

    fn gen_pawn(&self, from: Square, us: Color, out: &mut Vec<Move>) {
        let forward: i8 = match us {
            Color::Red => 1,
            Color::Black => -1,
        };
        if let Some(to) = offset(from, 0, forward) {
            self.push_if_ok(from, to, us, out);
        }
        let crossed = match us {
            Color::Red => from.rank >= 5,
            Color::Black => from.rank <= 4,
        };
        if crossed {
            for df in [-1i8, 1] {
                if let Some(to) = offset(from, df, 0) {
                    self.push_if_ok(from, to, us, out);
                }
            }
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ThreatItem {
    pub from: Square,
    pub to: Square,
    pub attacker: Piece,
    pub target: Piece,
    pub kind: &'static str, // "check" | "hanging" | "unequal_trade"
    pub gain_cp: i32,
}

fn piece_material_cp(piece: Piece, sq: Square) -> i32 {
    match piece.kind {
        PieceKind::King => 10_000,
        PieceKind::Rook => 900,
        PieceKind::Cannon => 450,
        PieceKind::Knight => 400,
        PieceKind::Advisor | PieceKind::Elephant => 200,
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

fn parse_wxf_numeral(ch: char) -> Option<u8> {
    match ch {
        '一' | '1' => Some(1),
        '二' | '2' => Some(2),
        '三' | '3' => Some(3),
        '四' | '4' => Some(4),
        '五' | '5' => Some(5),
        '六' | '6' => Some(6),
        '七' | '7' => Some(7),
        '八' | '8' => Some(8),
        '九' | '9' => Some(9),
        _ => None,
    }
}

fn normalize_wxf_char(ch: char) -> char {
    match ch {
        '帥' => '帅',
        '將' => '将',
        '仕' => '士',
        '相' => '象',
        '傌' | '馬' => '马',
        '俥' | '車' => '车',
        '砲' | '包' => '炮',
        '卒' => '兵',
        '進' => '进',
        '後' => '后',
        '１' => '1',
        '２' => '2',
        '３' => '3',
        '４' => '4',
        '５' => '5',
        '６' => '6',
        '７' => '7',
        '８' => '8',
        '９' => '9',
        _ => ch,
    }
}

fn wxf_piece_kind(ch: char) -> Option<PieceKind> {
    match ch {
        '帅' | '将' => Some(PieceKind::King),
        '士' | '仕' => Some(PieceKind::Advisor),
        '象' | '相' => Some(PieceKind::Elephant),
        '马' => Some(PieceKind::Knight),
        '车' => Some(PieceKind::Rook),
        '炮' => Some(PieceKind::Cannon),
        '兵' | '卒' => Some(PieceKind::Pawn),
        _ => None,
    }
}

fn red_numeral(v: u8) -> Option<char> {
    match v {
        1 => Some('一'),
        2 => Some('二'),
        3 => Some('三'),
        4 => Some('四'),
        5 => Some('五'),
        6 => Some('六'),
        7 => Some('七'),
        8 => Some('八'),
        9 => Some('九'),
        _ => None,
    }
}

fn format_wxf_numeral(color: Color, v: u8) -> Option<char> {
    match color {
        Color::Red => red_numeral(v),
        Color::Black => char::from_digit(v as u32, 10),
    }
}

fn wxf_piece_glyph(piece: Piece) -> char {
    match (piece.color, piece.kind) {
        (Color::Red, PieceKind::King) => '帅',
        (Color::Red, PieceKind::Advisor) => '仕',
        (Color::Red, PieceKind::Elephant) => '相',
        (Color::Red, PieceKind::Knight) => '马',
        (Color::Red, PieceKind::Rook) => '车',
        (Color::Red, PieceKind::Cannon) => '炮',
        (Color::Red, PieceKind::Pawn) => '兵',
        (Color::Black, PieceKind::King) => '将',
        (Color::Black, PieceKind::Advisor) => '士',
        (Color::Black, PieceKind::Elephant) => '象',
        (Color::Black, PieceKind::Knight) => '马',
        (Color::Black, PieceKind::Rook) => '车',
        (Color::Black, PieceKind::Cannon) => '炮',
        (Color::Black, PieceKind::Pawn) => '卒',
    }
}

fn is_valid_advisor_square(color: Color, sq: Square) -> bool {
    match color {
        Color::Red => matches!(
            (sq.file, sq.rank),
            (3, 0) | (5, 0) | (4, 1) | (3, 2) | (5, 2)
        ),
        Color::Black => matches!(
            (sq.file, sq.rank),
            (3, 9) | (5, 9) | (4, 8) | (3, 7) | (5, 7)
        ),
    }
}

fn is_valid_elephant_square(color: Color, sq: Square) -> bool {
    match color {
        Color::Red => matches!(
            (sq.file, sq.rank),
            (2, 0) | (6, 0) | (0, 2) | (4, 2) | (8, 2) | (2, 4) | (6, 4)
        ),
        Color::Black => matches!(
            (sq.file, sq.rank),
            (2, 9) | (6, 9) | (0, 7) | (4, 7) | (8, 7) | (2, 5) | (6, 5)
        ),
    }
}

fn is_valid_pawn_square(color: Color, sq: Square) -> bool {
    match color {
        Color::Red => {
            if sq.rank < 3 {
                return false;
            }
            if sq.rank <= 4 && sq.file % 2 != 0 {
                return false;
            }
            true
        }
        Color::Black => {
            if sq.rank > 6 {
                return false;
            }
            if sq.rank >= 5 && sq.file % 2 != 0 {
                return false;
            }
            true
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DrawRuleStatus {
    pub repetition_count: u32,
    pub natural_halfmoves: u32,
    pub perpetual_check_violator: Option<Color>,
    pub is_draw_by_60_moves: bool,
    pub is_threefold_repetition: bool,
}

/// Adjudicate threefold repetition, perpetual-check violator, and 60-move natural limit.
pub fn adjudicate_history(start: &Position, moves: &[Move]) -> Result<DrawRuleStatus, String> {
    let mut pos = start.clone();
    let mut keys: Vec<([Option<Piece>; 90], Color)> = Vec::with_capacity(moves.len() + 1);
    keys.push((pos.squares, pos.side_to_move));

    let mut step_records: Vec<(Color, bool)> = Vec::with_capacity(moves.len());
    let mut natural_halfmoves: u32 = 0;

    for mv in moves {
        let mover = pos.side_to_move;
        let is_capture = pos.get(mv.to).is_some();
        pos.apply(*mv)?;
        let gave_check = pos.in_check(mover.opposite());
        if is_capture {
            natural_halfmoves = 0;
        } else if !gave_check {
            natural_halfmoves += 1;
        }
        step_records.push((mover, gave_check));
        keys.push((pos.squares, pos.side_to_move));
    }

    let final_key = *keys.last().expect("at least initial position");
    let occ: Vec<usize> = keys
        .iter()
        .enumerate()
        .filter_map(|(idx, k)| if *k == final_key { Some(idx) } else { None })
        .collect();
    let repetition_count = occ.len() as u32;

    let mut perpetual_check_violator = None;
    let mut is_threefold_repetition = false;

    if repetition_count >= 3 {
        let first_idx = occ[occ.len() - 3];
        let cycle = &step_records[first_idx..];
        let mut red_count = 0usize;
        let mut red_all_check = true;
        let mut black_count = 0usize;
        let mut black_all_check = true;
        for &(mover, chk) in cycle {
            match mover {
                Color::Red => {
                    red_count += 1;
                    if !chk {
                        red_all_check = false;
                    }
                }
                Color::Black => {
                    black_count += 1;
                    if !chk {
                        black_all_check = false;
                    }
                }
            }
        }
        let red_perpetual = red_count > 0 && red_all_check;
        let black_perpetual = black_count > 0 && black_all_check;
        if red_perpetual && !black_perpetual {
            perpetual_check_violator = Some(Color::Red);
        } else if black_perpetual && !red_perpetual {
            perpetual_check_violator = Some(Color::Black);
        } else {
            is_threefold_repetition = true;
        }
    }

    Ok(DrawRuleStatus {
        repetition_count,
        natural_halfmoves,
        perpetual_check_violator,
        is_draw_by_60_moves: natural_halfmoves >= 120,
        is_threefold_repetition,
    })
}

const fn splitmix64(mut x: u64) -> u64 {
    x = x.wrapping_add(0x9e37_79b9_7f4a_7c15);
    x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}

struct ZobristTable {
    pieces: [[[u64; 90]; 7]; 2],
    black_to_move: u64,
}

const fn build_zobrist_table() -> ZobristTable {
    let mut seed: u64 = mark::zobrist_seed();
    let mut pieces = [[[0u64; 90]; 7]; 2];
    let mut c = 0;
    while c < 2 {
        let mut k = 0;
        while k < 7 {
            let mut sq = 0;
            while sq < 90 {
                seed = splitmix64(seed);
                pieces[c][k][sq] = seed;
                sq += 1;
            }
            k += 1;
        }
        c += 1;
    }
    seed = splitmix64(seed);
    ZobristTable {
        pieces,
        black_to_move: seed,
    }
}

const ZOBRIST: ZobristTable = build_zobrist_table();

fn piece_kind_index(kind: PieceKind) -> usize {
    match kind {
        PieceKind::King => 0,
        PieceKind::Advisor => 1,
        PieceKind::Elephant => 2,
        PieceKind::Knight => 3,
        PieceKind::Rook => 4,
        PieceKind::Cannon => 5,
        PieceKind::Pawn => 6,
    }
}

impl Position {
    /// Deterministic 64-bit Zobrist hash of board occupancy and side to move.
    pub fn zobrist_hash(&self) -> u64 {
        let mut h: u64 = 0;
        for (sq_idx, slot) in self.squares.iter().enumerate() {
            if let Some(piece) = slot {
                let c = match piece.color {
                    Color::Red => 0,
                    Color::Black => 1,
                };
                let k = piece_kind_index(piece.kind);
                h ^= ZOBRIST.pieces[c][k][sq_idx];
            }
        }
        if self.side_to_move == Color::Black {
            h ^= ZOBRIST.black_to_move;
        }
        h
    }

    /// Return a horizontally mirrored copy of this position (`file -> 8 - file`).
    pub fn mirror_horizontal(&self) -> Position {
        let mut out = Position {
            squares: [None; 90],
            side_to_move: self.side_to_move,
            halfmove_clock: self.halfmove_clock,
            fullmove_number: self.fullmove_number,
        };
        for rank in 0..RANKS {
            for file in 0..FILES {
                let src = Square::new(file, rank).unwrap();
                let dst = Square::new(FILES - 1 - file, rank).unwrap();
                out.set(dst, self.get(src));
            }
        }
        out
    }

    /// Return `(exact_hash, mirror_hash, is_symmetric)` for fast symmetric position lookup.
    pub fn canonical_zobrist(&self) -> (u64, u64, bool) {
        let exact = self.zobrist_hash();
        let mirror = self.mirror_horizontal().zobrist_hash();
        (exact, mirror, exact == mirror)
    }

    /// True when neither side possesses any attacking piece (Rook/Knight/Cannon/Pawn)
    /// and the side to move still has at least one legal move.
    pub fn has_insufficient_material(&self) -> bool {
        let mut has_red_king = false;
        let mut has_black_king = false;
        for p in self.squares.iter().flatten() {
            match p.kind {
                PieceKind::Rook | PieceKind::Knight | PieceKind::Cannon | PieceKind::Pawn => {
                    return false;
                }
                PieceKind::King => match p.color {
                    Color::Red => has_red_king = true,
                    Color::Black => has_black_king = true,
                },
                PieceKind::Advisor | PieceKind::Elephant => {}
            }
        }
        has_red_king && has_black_king && !self.legal_moves().is_empty()
    }

    /// Validate setup legality: single king per palace, no facing kings, waiting side not in check,
    /// piece quotas, and geometric constraints for advisors/elephants/pawns.
    pub fn validate_setup(&self) -> Result<(), String> {
        let mut red_counts = [0u8; 7];
        let mut black_counts = [0u8; 7];
        let kind_idx = |k: PieceKind| -> usize {
            match k {
                PieceKind::King => 0,
                PieceKind::Advisor => 1,
                PieceKind::Elephant => 2,
                PieceKind::Knight => 3,
                PieceKind::Rook => 4,
                PieceKind::Cannon => 5,
                PieceKind::Pawn => 6,
            }
        };

        for rank in 0..RANKS {
            for file in 0..FILES {
                let sq = Square::new(file, rank).unwrap();
                let Some(piece) = self.get(sq) else {
                    continue;
                };
                match piece.color {
                    Color::Red => red_counts[kind_idx(piece.kind)] += 1,
                    Color::Black => black_counts[kind_idx(piece.kind)] += 1,
                }
                match piece.kind {
                    PieceKind::King if !Self::in_palace(piece.color, sq) => {
                        return Err("将/帅必须位于九宫之内".into());
                    }
                    PieceKind::Advisor if !is_valid_advisor_square(piece.color, sq) => {
                        return Err("仕/士位置不合法".into());
                    }
                    PieceKind::Elephant if !is_valid_elephant_square(piece.color, sq) => {
                        return Err("相/象位置不合法或越过河界".into());
                    }
                    PieceKind::Pawn if !is_valid_pawn_square(piece.color, sq) => {
                        return Err("未过河或倒退兵/卒位置不合法".into());
                    }
                    _ => {}
                }
            }
        }

        if red_counts[0] != 1 || black_counts[0] != 1 {
            return Err("红帅与黑将必须各有一枚".into());
        }
        let limits = [1u8, 2, 2, 2, 2, 2, 5];
        for (idx, &max_n) in limits.iter().enumerate() {
            if red_counts[idx] > max_n || black_counts[idx] > max_n {
                return Err("棋子数量超过象棋编制上限".into());
            }
        }
        if self.kings_facing() {
            return Err("将帅不可直接照面".into());
        }
        if self.in_check(self.side_to_move.opposite()) {
            return Err("非行棋方不可处于被将军状态".into());
        }
        Ok(())
    }

    /// Format a legal move into standard Chinese WXF notation (`炮二平五`, `前车进二`, `二兵平五`).
    pub fn format_wxf(&self, mv: Move) -> Result<String, String> {
        if !self.legal_moves().contains(&mv) {
            return Err(format!("illegal move {}", mv.to_uci()));
        }
        let piece = self
            .get(mv.from)
            .ok_or_else(|| format!("missing piece at {}", mv.from.to_uci()))?;
        let us = self.side_to_move;
        let road_of = |file: u8| -> u8 {
            match us {
                Color::Red => 9 - file,
                Color::Black => file + 1,
            }
        };
        let glyph = wxf_piece_glyph(piece);

        let head = if matches!(piece.kind, PieceKind::Advisor | PieceKind::Elephant) {
            let road_ch = format_wxf_numeral(us, road_of(mv.from.file))
                .ok_or_else(|| "invalid file".to_string())?;
            format!("{glyph}{road_ch}")
        } else {
            let mut by_file: [Vec<Square>; 9] = Default::default();
            for rank in 0..RANKS {
                for file in 0..FILES {
                    let sq = Square::new(file, rank).unwrap();
                    if let Some(p) = self.get(sq) {
                        if p.color == us && p.kind == piece.kind {
                            by_file[file as usize].push(sq);
                        }
                    }
                }
            }
            let mut tandem_cols: Vec<Vec<Square>> = by_file
                .into_iter()
                .filter(|col| col.len() >= 2)
                .map(|mut col| {
                    col.sort_by(|a, b| match us {
                        Color::Red => b.rank.cmp(&a.rank),
                        Color::Black => a.rank.cmp(&b.rank),
                    });
                    col
                })
                .collect();

            if !tandem_cols.iter().any(|c| c[0].file == mv.from.file) {
                let road_ch = format_wxf_numeral(us, road_of(mv.from.file))
                    .ok_or_else(|| "invalid file".to_string())?;
                format!("{glyph}{road_ch}")
            } else if tandem_cols.len() >= 2 {
                // Multi-column tandem pawns: order columns ascending by road, then front-to-back.
                tandem_cols.sort_by_key(|col| road_of(col[0].file));
                let flat: Vec<Square> = tandem_cols.into_iter().flatten().collect();
                let idx = flat
                    .iter()
                    .position(|sq| *sq == mv.from)
                    .ok_or_else(|| "tandem pawn not found".to_string())?;
                let ord = red_numeral((idx + 1) as u8)
                    .ok_or_else(|| "too many tandem pawns".to_string())?;
                format!("{ord}{glyph}")
            } else {
                let col = &tandem_cols[0];
                let idx = col
                    .iter()
                    .position(|sq| *sq == mv.from)
                    .ok_or_else(|| "tandem piece not found".to_string())?;
                let pref = match col.len() {
                    2 => {
                        if idx == 0 {
                            '前'
                        } else {
                            '后'
                        }
                    }
                    3 => match idx {
                        0 => '前',
                        1 => '中',
                        _ => '后',
                    },
                    _ => red_numeral((idx + 1) as u8)
                        .ok_or_else(|| "too many pieces in file".to_string())?,
                };
                format!("{pref}{glyph}")
            }
        };

        if mv.from.rank == mv.to.rank {
            let to_ch = format_wxf_numeral(us, road_of(mv.to.file))
                .ok_or_else(|| "invalid target file".to_string())?;
            return Ok(format!("{head}平{to_ch}"));
        }

        let is_forward = match us {
            Color::Red => mv.to.rank > mv.from.rank,
            Color::Black => mv.to.rank < mv.from.rank,
        };
        let action = if is_forward { '进' } else { '退' };
        let diagonal = matches!(
            piece.kind,
            PieceKind::Knight | PieceKind::Elephant | PieceKind::Advisor
        );
        let arg = if diagonal {
            format_wxf_numeral(us, road_of(mv.to.file))
                .ok_or_else(|| "invalid target file".to_string())?
        } else {
            let steps = mv.to.rank.abs_diff(mv.from.rank);
            format_wxf_numeral(us, steps).ok_or_else(|| "invalid step count".to_string())?
        };
        Ok(format!("{head}{action}{arg}"))
    }

    /// Analyze immediate tactical threats posed by the waiting side (`side_to_move.opposite()`)
    /// directly on the legal board without flipping `side_to_move`.
    pub fn analyze_tactical_threats(&self) -> Vec<ThreatItem> {
        let attacker_color = self.side_to_move.opposite();
        let defender_color = self.side_to_move;
        let mut sim_base = self.clone();
        sim_base.side_to_move = attacker_color;

        let mut items: Vec<ThreatItem> = Vec::new();
        for rank in 0..RANKS {
            for file in 0..FILES {
                let from = Square::new(file, rank).unwrap();
                let Some(attacker) = self.get(from) else {
                    continue;
                };
                if attacker.color != attacker_color {
                    continue;
                }
                let mut pseudo = Vec::new();
                self.gen_piece_moves(from, attacker, &mut pseudo);
                for mv in pseudo {
                    let Some(target) = self.get(mv.to) else {
                        continue;
                    };
                    if target.color != defender_color {
                        continue;
                    }
                    if target.kind == PieceKind::King {
                        items.push(ThreatItem {
                            from,
                            to: mv.to,
                            attacker,
                            target,
                            kind: "check",
                            gain_cp: 10_000,
                        });
                        continue;
                    }
                    if !sim_base.is_legal_after(mv) {
                        continue;
                    }
                    let mut after = sim_base.clone();
                    after.apply_unchecked(mv);
                    let defended = after.legal_moves().into_iter().any(|r| r.to == mv.to);
                    let target_val = piece_material_cp(target, mv.to);
                    let attacker_val = piece_material_cp(attacker, from);
                    if !defended {
                        items.push(ThreatItem {
                            from,
                            to: mv.to,
                            attacker,
                            target,
                            kind: "hanging",
                            gain_cp: target_val,
                        });
                    } else if target_val > attacker_val {
                        items.push(ThreatItem {
                            from,
                            to: mv.to,
                            attacker,
                            target,
                            kind: "unequal_trade",
                            gain_cp: target_val - attacker_val,
                        });
                    }
                }
            }
        }

        items.sort_by(|a, b| {
            b.gain_cp
                .cmp(&a.gain_cp)
                .then_with(|| a.from.file.cmp(&b.from.file))
                .then_with(|| a.from.rank.cmp(&b.from.rank))
                .then_with(|| a.to.file.cmp(&b.to.file))
                .then_with(|| a.to.rank.cmp(&b.to.rank))
        });

        let mut deduped: Vec<ThreatItem> = Vec::with_capacity(items.len().min(8));
        for item in items {
            if deduped
                .iter()
                .any(|existing| existing.from == item.from && existing.to == item.to)
            {
                continue;
            }
            deduped.push(item);
            if deduped.len() >= 8 {
                break;
            }
        }
        deduped
    }

    /// Parse standard Chinese WXF notation (e.g. `炮二平五`, `马8进7`, `前车进二`, `二兵平五`).
    pub fn parse_wxf_move(&self, token: &str) -> Option<Move> {
        let stripped = token.trim().trim_end_matches(['!', '?']);
        let norm: Vec<char> = stripped.chars().map(normalize_wxf_char).collect();
        if norm.len() != 4 {
            return None;
        }

        let us = self.side_to_move;
        let road_of = |file: u8| -> u8 {
            match us {
                Color::Red => 9 - file,
                Color::Black => file + 1,
            }
        };

        let (prefix, target_kind, road_val, action, arg_val) = if matches!(
            norm[0],
            '前' | '中' | '后' | '一' | '二' | '三' | '四' | '五'
        ) && wxf_piece_kind(norm[1])
            .is_some()
        {
            let kind = wxf_piece_kind(norm[1])?;
            let action = norm[2];
            let arg = parse_wxf_numeral(norm[3])?;
            (Some(norm[0]), kind, None, action, arg)
        } else {
            let kind = wxf_piece_kind(norm[0])?;
            let road = parse_wxf_numeral(norm[1])?;
            let action = norm[2];
            let arg = parse_wxf_numeral(norm[3])?;
            (None, kind, Some(road), action, arg)
        };

        let candidate_squares: Vec<Square> = if let Some(pref) = prefix {
            let mut by_file: [Vec<Square>; 9] = Default::default();
            for rank in 0..RANKS {
                for file in 0..FILES {
                    let sq = Square::new(file, rank).unwrap();
                    if let Some(p) = self.get(sq) {
                        if p.color == us && p.kind == target_kind {
                            by_file[file as usize].push(sq);
                        }
                    }
                }
            }
            let mut multi: Vec<Square> = Vec::new();
            let mut tandem_cols: Vec<Vec<Square>> = by_file
                .into_iter()
                .filter(|col| col.len() >= 2)
                .map(|mut col| {
                    col.sort_by(|a, b| match us {
                        Color::Red => b.rank.cmp(&a.rank),
                        Color::Black => a.rank.cmp(&b.rank),
                    });
                    col
                })
                .collect();
            if tandem_cols.len() >= 2 && matches!(pref, '一' | '二' | '三' | '四' | '五') {
                tandem_cols.sort_by_key(|col| road_of(col[0].file));
                let flat: Vec<Square> = tandem_cols.into_iter().flatten().collect();
                let ord_idx = match pref {
                    '一' => 0,
                    '二' => 1,
                    '三' => 2,
                    '四' => 3,
                    '五' => 4,
                    _ => unreachable!(),
                };
                if let Some(sq) = flat.get(ord_idx).copied() {
                    multi.push(sq);
                }
            } else {
                for col in tandem_cols {
                    let pick = match (pref, col.len()) {
                        ('前', _) => col.first().copied(),
                        ('后', _) => col.last().copied(),
                        ('中', 3) => col.get(1).copied(),
                        ('一', _) => col.first().copied(),
                        ('二', _) => col.get(1).copied(),
                        ('三', _) => col.get(2).copied(),
                        ('四', _) => col.get(3).copied(),
                        ('五', _) => col.get(4).copied(),
                        _ => None,
                    };
                    if let Some(sq) = pick {
                        multi.push(sq);
                    }
                }
            }
            multi
        } else {
            let want_road = road_val?;
            let want_file = match us {
                Color::Red => 9u8.checked_sub(want_road)?,
                Color::Black => want_road.checked_sub(1)?,
            };
            if want_file >= FILES {
                return None;
            }
            let mut cols = Vec::new();
            for rank in 0..RANKS {
                let sq = Square::new(want_file, rank).unwrap();
                if let Some(p) = self.get(sq) {
                    if p.color == us && p.kind == target_kind {
                        cols.push(sq);
                    }
                }
            }
            cols
        };

        for mv in self.legal_moves() {
            if !candidate_squares.contains(&mv.from) {
                continue;
            }
            match action {
                '平' => {
                    if mv.from.rank == mv.to.rank && road_of(mv.to.file) == arg_val {
                        return Some(mv);
                    }
                }
                '进' | '退' => {
                    let is_forward = match us {
                        Color::Red => mv.to.rank > mv.from.rank,
                        Color::Black => mv.to.rank < mv.from.rank,
                    };
                    if mv.to.rank == mv.from.rank || (action == '进') != is_forward {
                        continue;
                    }
                    let diagonal = matches!(
                        target_kind,
                        PieceKind::Knight | PieceKind::Elephant | PieceKind::Advisor
                    );
                    if diagonal {
                        if mv.from.file != mv.to.file && road_of(mv.to.file) == arg_val {
                            return Some(mv);
                        }
                    } else if mv.from.file == mv.to.file
                        && mv.to.rank.abs_diff(mv.from.rank) == arg_val
                    {
                        return Some(mv);
                    }
                }
                _ => return None,
            }
        }
        None
    }
}

fn offset(from: Square, df: i8, dr: i8) -> Option<Square> {
    let file = from.file as i8 + df;
    let rank = from.rank as i8 + dr;
    if file < 0 || rank < 0 {
        return None;
    }
    Square::new(file as u8, rank as u8)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn start_fen_roundtrip() {
        let pos = Position::start();
        let fen = pos.to_fen();
        let again = Position::from_fen(&fen).unwrap();
        assert_eq!(pos, again);
        assert!(fen.starts_with("rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR"));
    }

    #[test]
    fn start_has_legal_moves() {
        let moves = Position::start().legal_moves();
        assert!(moves.len() > 20, "got {}", moves.len());
        assert!(moves.iter().any(|m| m.to_uci() == "h2e2")); // common cannon
    }

    #[test]
    fn fixtures_fen_roundtrip() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/fens.txt");
        let Ok(text) = fs::read_to_string(path) else {
            return;
        };
        for line in text.lines() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let pos = Position::from_fen(line).unwrap_or_else(|e| panic!("{line}: {e}"));
            let again = Position::from_fen(&pos.to_fen()).unwrap();
            assert_eq!(pos.side_to_move, again.side_to_move);
        }
    }

    #[test]
    fn parse_wxf_standard_and_tandem_moves() {
        let pos = Position::start();
        assert_eq!(
            pos.parse_wxf_move("炮二平五")
                .map(|m| m.to_uci())
                .as_deref(),
            Some("h2e2")
        );
        let mut after_red = pos.clone();
        after_red.apply(Move::from_uci("h2e2").unwrap()).unwrap();
        assert_eq!(
            after_red
                .parse_wxf_move("马8进7")
                .map(|m| m.to_uci())
                .as_deref(),
            Some("h9g7")
        );

        // Two red rooks on file 'a' (road 九): a3 (rank 3, front) and a1 (rank 1, back)
        let fen = "3k5/9/9/9/9/9/R8/9/R8/4K4 w - - 0 1";
        let tandem = Position::from_fen(fen).unwrap();
        assert_eq!(
            tandem
                .parse_wxf_move("前车进二")
                .map(|m| m.to_uci())
                .as_deref(),
            Some("a3a5")
        );
        assert_eq!(
            tandem
                .parse_wxf_move("后车进一")
                .map(|m| m.to_uci())
                .as_deref(),
            Some("a1a2")
        );
    }

    #[test]
    fn analyze_tactical_threats_handles_check_without_flipping_fen() {
        // Black is in check from Red rook at e8 AND Red threatens undefended Black knight at a5.
        let fen = "4k4/4R4/9/9/n8/9/9/9/9/4K4 b - - 0 1";
        let pos = Position::from_fen(fen).unwrap();
        let threats = pos.analyze_tactical_threats();
        assert!(!threats.is_empty());
        assert_eq!(threats[0].kind, "check");
        assert_eq!(threats[0].from.to_uci(), "e8");
        assert_eq!(threats[0].to.to_uci(), "e9");
    }

    #[test]
    fn validate_setup_checks_quotas_geometry_and_checks() {
        assert!(Position::start().validate_setup().is_ok());

        // Facing kings
        let facing = Position::from_fen("4k4/9/9/9/9/9/9/9/9/4K4 w - - 0 1").unwrap();
        assert!(facing.validate_setup().is_err());

        // Waiting side already in check (Black to move, Red king in check? Flip: Red to move, Black in check)
        let waiting_check = Position::from_fen("4k4/4R4/9/9/9/9/9/9/9/3K5 w - - 0 1").unwrap();
        assert!(waiting_check.validate_setup().is_err());

        // Red elephant crossed river (c5 -> rank 5)
        let bad_elephant = Position::from_fen("4k4/9/9/9/2B6/9/9/9/9/3K5 w - - 0 1").unwrap();
        assert!(bad_elephant.validate_setup().is_err());

        // Red advisor on wrong square inside palace (d1 is rank 1 file 3, invalid for advisor)
        let bad_advisor = Position::from_fen("4k4/9/9/9/9/9/9/9/3A5/3K5 w - - 0 1").unwrap();
        assert!(bad_advisor.validate_setup().is_err());

        // Uncrossed Red pawn on file b (odd file 1, rank 3)
        let bad_pawn = Position::from_fen("4k4/9/9/9/9/9/1P7/9/9/3K5 w - - 0 1").unwrap();
        assert!(bad_pawn.validate_setup().is_err());
    }

    #[test]
    fn format_wxf_roundtrips_standard_tandem_and_multi_column_pawns() {
        let pos = Position::start();
        let m1 = Move::from_uci("h2e2").unwrap();
        let wxf1 = pos.format_wxf(m1).unwrap();
        assert_eq!(wxf1, "炮二平五");
        assert_eq!(pos.parse_wxf_move(&wxf1), Some(m1));

        // 2-rook tandem
        let fen2 = "3k5/9/9/9/9/9/R8/9/R8/4K4 w - - 0 1";
        let p2 = Position::from_fen(fen2).unwrap();
        for uci in ["a3a5", "a1a2"] {
            let mv = Move::from_uci(uci).unwrap();
            let s = p2.format_wxf(mv).unwrap();
            assert_eq!(p2.parse_wxf_move(&s), Some(mv), "failed roundtrip {s}");
        }

        // 3-pawn tandem on file 'e': Front (e7), Middle (e6), Back (e5)
        let fen3 = "3k5/9/4P4/4P4/4P4/9/9/9/9/4K4 w - - 0 1";
        let p3 = Position::from_fen(fen3).unwrap();
        assert_eq!(
            p3.format_wxf(Move::from_uci("e7e8").unwrap()).unwrap(),
            "前兵进一"
        );
        assert_eq!(
            p3.format_wxf(Move::from_uci("e6d6").unwrap()).unwrap(),
            "中兵平六"
        );
        assert_eq!(
            p3.format_wxf(Move::from_uci("e5d5").unwrap()).unwrap(),
            "后兵平六"
        );

        // Multi-column tandem pawns (2 on road 二 / file 'h', 2 on road 四 / file 'f')
        let fen_multi = "3k5/9/5P1P1/5P1P1/9/9/9/9/9/4K4 w - - 0 1";
        let pm = Position::from_fen(fen_multi).unwrap();
        for uci in ["h7h8", "h6i6", "f7f8", "f6e6"] {
            let mv = Move::from_uci(uci).unwrap();
            let s = pm.format_wxf(mv).unwrap();
            assert_eq!(pm.parse_wxf_move(&s), Some(mv), "multi-col roundtrip {s}");
        }
    }

    #[test]
    fn adjudicate_history_detects_perpetual_check_and_60_move_draw() {
        // Perpetual check by Red Rook2 between d6 and e6 while Rook1 locks rank 8.
        let fen_perp = "4ka3/R8/9/3R5/9/9/9/9/9/5K3 w - - 0 1";
        let pos_perp = Position::from_fen(fen_perp).unwrap();
        assert!(pos_perp.validate_setup().is_ok());
        let cycle: Vec<Move> = [
            "d6e6", "e9d9", "e6d6", "d9e9", "d6e6", "e9d9", "e6d6", "d9e9",
        ]
        .into_iter()
        .map(|u| Move::from_uci(u).unwrap())
        .collect();
        let st = adjudicate_history(&pos_perp, &cycle).unwrap();
        assert_eq!(st.repetition_count, 3);
        assert_eq!(st.perpetual_check_violator, Some(Color::Red));
        assert!(!st.is_threefold_repetition);
        // Only the 4 non-checking Black escapes count toward natural halfmoves.
        assert_eq!(st.natural_halfmoves, 4);

        // Non-checking threefold repetition -> mutual draw.
        let fen_draw = "4k4/9/9/9/9/9/9/9/9/3K5 w - - 0 1";
        let pos_draw = Position::from_fen(fen_draw).unwrap();
        let quiet_rep: Vec<Move> = [
            "d0d1", "e9e8", "d1d0", "e8e9", "d0d1", "e9e8", "d1d0", "e8e9",
        ]
        .into_iter()
        .map(|u| Move::from_uci(u).unwrap())
        .collect();
        let st_draw = adjudicate_history(&pos_draw, &quiet_rep).unwrap();
        assert_eq!(st_draw.repetition_count, 3);
        assert_eq!(st_draw.perpetual_check_violator, None);
        assert!(st_draw.is_threefold_repetition);

        // 120 quiet halfmoves without capture or check -> 60-move draw.
        let mut simple_120 = Vec::with_capacity(120);
        for _ in 0..30 {
            simple_120.push(Move::from_uci("d0d1").unwrap());
            simple_120.push(Move::from_uci("e9e8").unwrap());
            simple_120.push(Move::from_uci("d1d0").unwrap());
            simple_120.push(Move::from_uci("e8e9").unwrap());
        }
        let st_60 = adjudicate_history(&pos_draw, &simple_120).unwrap();
        assert_eq!(st_60.natural_halfmoves, 120);
        assert!(st_60.is_draw_by_60_moves);
    }

    #[test]
    fn zobrist_start_hash_golden_locked_to_origin_mark() {
        // Golden value for START_FEN under LEGACY_ZOBRIST_SEED / origin-derived seed.
        const START_ZOBRIST: u64 = 0x1ca0_fe51_14c8_3c5b;
        assert_eq!(mark::zobrist_seed(), LEGACY_ZOBRIST_SEED);
        assert_eq!(Position::start().zobrist_hash(), START_ZOBRIST);
    }

    #[test]
    fn zobrist_mirror_and_insufficient_material() {
        let start = Position::start();
        assert_eq!(start.mirror_horizontal(), start);
        let (exact_s, mirror_s, sym_s) = start.canonical_zobrist();
        assert_eq!(exact_s, mirror_s);
        assert!(sym_s);
        assert!(!start.has_insufficient_material());

        let mut p_right = start.clone();
        p_right.apply(Move::from_uci("h2e2").unwrap()).unwrap();
        let mut p_left = start.clone();
        p_left.apply(Move::from_uci("b2e2").unwrap()).unwrap();
        let (er, mr, sym_r) = p_right.canonical_zobrist();
        assert!(!sym_r);
        assert_ne!(er, mr);
        assert_eq!(mr, p_left.zobrist_hash());

        let insuff = Position::from_fen("2ba1k3/4a4/4b4/9/9/9/9/4B4/4A4/3AKAB2 w - - 0 1").unwrap();
        assert!(insuff.has_insufficient_material());
        let with_pawn = Position::from_fen("4k4/9/9/9/4P4/9/9/9/9/4K4 w - - 0 1").unwrap();
        assert!(!with_pawn.has_insufficient_material());
    }

    #[test]
    fn from_fen_rejects_newline_injection_and_trailing_tokens() {
        let injected = format!("{START_FEN}\nsetoption name Debug Log File value /tmp/pwn");
        assert!(Position::from_fen(&injected).is_err());

        let trailing = format!("{START_FEN} moves h2e2");
        assert!(Position::from_fen(&trailing).is_err());
    }

    #[test]
    fn move_from_uci_requires_exact_four_chars() {
        assert_eq!(
            Move::from_uci("h2e2").map(|m| m.to_uci()).as_deref(),
            Some("h2e2")
        );
        assert!(Move::from_uci("h2e2foo").is_none());
        assert!(Move::from_uci("h2e").is_none());
    }

    #[test]
    fn halfmove_clock_resets_on_capture_and_increments_on_quiet() {
        let mut pos = Position::start();
        assert_eq!(pos.halfmove_clock, 0);
        assert_eq!(pos.fullmove_number, 1);

        pos.apply(Move::from_uci("h2e2").unwrap()).unwrap(); // quiet
        assert_eq!(pos.halfmove_clock, 1);
        assert_eq!(pos.fullmove_number, 1);

        pos.apply(Move::from_uci("h9g7").unwrap()).unwrap(); // quiet
        assert_eq!(pos.halfmove_clock, 2);
        assert_eq!(pos.fullmove_number, 2);

        // Red rook on a0 captures black pawn on a6.
        let mut cap = Position::from_fen("3k5/9/9/p8/9/9/9/9/9/R3K4 w - - 7 12").unwrap();
        assert_eq!(cap.halfmove_clock, 7);
        assert_eq!(cap.fullmove_number, 12);
        cap.apply(Move::from_uci("a0a6").unwrap()).unwrap();
        assert_eq!(
            cap.halfmove_clock, 0,
            "capture must reset FEN halfmove clock"
        );
        assert_eq!(cap.fullmove_number, 12);
        let fen = cap.to_fen();
        assert!(
            fen.ends_with(" 0 12"),
            "replay FEN halfmove field must reflect capture reset, got {fen}"
        );
    }
}
