//! Xiangqi rules: board, FEN, legal moves (XiangqiX).

use std::fmt;

pub const FILES: u8 = 9;
pub const RANKS: u8 = 10;

/// Starting position used by Pikafish / common UCI hosts.
pub const START_FEN: &str =
    "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PieceKind {
    King,    // 帅/将 K/k
    Advisor, // 仕/士 A/a
    Elephant,// 相/象 B/b
    Knight,  // 马 N/n
    Rook,    // 车 R/r
    Cannon,  // 炮 C/c
    Pawn,    // 兵/卒 P/p
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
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
        if s.len() < 4 {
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
                if ch.is_ascii_digit() {
                    file = file
                        .checked_add(ch.to_digit(10).unwrap() as u8)
                        .ok_or("file overflow")?;
                } else {
                    let piece = Piece::from_fen_char(ch)
                        .ok_or_else(|| format!("bad piece {ch}"))?;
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
        let (Some(rk), Some(bk)) = (self.find_king(Color::Red), self.find_king(Color::Black)) else {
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
        let piece = self.get(mv.from);
        self.set(mv.from, None);
        self.set(mv.to, piece);
        if self.side_to_move == Color::Black {
            self.fullmove_number += 1;
        }
        self.side_to_move = self.side_to_move.opposite();
        self.halfmove_clock += 1;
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
            loop {
                let Some(to) = offset(from, df * steps, dr * steps) else {
                    break;
                };
                match self.get(to) {
                    None => {
                        if !cannon || !jumped {
                            if !cannon || !jumped {
                                // rook: empty ok; cannon: empty only before screen
                                if !cannon {
                                    out.push(Move { from, to });
                                } else if !jumped {
                                    out.push(Move { from, to });
                                }
                            }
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
}
