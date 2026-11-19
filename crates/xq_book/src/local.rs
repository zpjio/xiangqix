use std::path::{Path, PathBuf};

use rusqlite::{params, Connection};
use xq_rules::{Color, Move, Position, Square, FILES, RANKS};

use crate::{BookCandidate, BookError, BRAND_ID};

const ASSET_LICENSE: &str = "XiangqiX-Asset-1.0";

pub struct LocalBook {
    name: String,
    path: PathBuf,
    conn: Connection,
}

impl LocalBook {
    pub fn open(path: &Path) -> Result<Self, BookError> {
        let conn = Connection::open(path)?;
        init_schema(&conn)?;
        let name = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("local-book")
            .trim_end_matches(".xqbook")
            .to_string();
        Ok(Self {
            name,
            path: path.to_path_buf(),
            conn,
        })
    }

    pub fn create_empty(path: &Path) -> Result<Self, BookError> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        Self::open(path)
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn record_move(
        &mut self,
        pos: &Position,
        mv: Move,
        win: u32,
        draw: u32,
        loss: u32,
        score_cp: i32,
    ) -> Result<(), BookError> {
        let (canon, norm_mv) = canonical_key_and_move(pos, mv);
        let side = side_code(pos.side_to_move);
        self.conn.execute(
            r#"
            INSERT INTO book_moves (canon_hash, side, uci, wins, draws, losses, score_sum, count)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1)
            ON CONFLICT(canon_hash, side, uci) DO UPDATE SET
                wins = wins + excluded.wins,
                draws = draws + excluded.draws,
                losses = losses + excluded.losses,
                score_sum = score_sum + excluded.score_sum,
                count = count + 1
            "#,
            params![
                canon as i64,
                side,
                norm_mv.to_uci(),
                win as i64,
                draw as i64,
                loss as i64,
                score_cp as i64
            ],
        )?;
        Ok(())
    }

    pub fn query_position(&self, pos: &Position) -> Result<Vec<BookCandidate>, BookError> {
        let legal = pos.legal_moves();
        if legal.is_empty() {
            return Ok(Vec::new());
        }

        let direct = self.query_exact_and_lr(pos, false)?;
        let raw = if direct.is_empty() {
            let flipped = flip_colors(pos);
            self.query_exact_and_lr(&flipped, true)?
        } else {
            direct
        };

        let mut filtered: Vec<BookCandidate> = raw
            .into_iter()
            .filter(|cand| Move::from_uci(&cand.uci).is_some_and(|m| legal.contains(&m)))
            .collect();
        filtered.sort_by(|a, b| {
            b.score
                .cmp(&a.score)
                .then_with(|| b.count.cmp(&a.count))
                .then_with(|| a.uci.cmp(&b.uci))
        });
        Ok(filtered)
    }

    fn query_exact_and_lr(
        &self,
        pos: &Position,
        unflip_vertical: bool,
    ) -> Result<Vec<BookCandidate>, BookError> {
        let (exact, mirror, _) = pos.canonical_zobrist();
        let (canon, unmirror_lr) = if exact <= mirror {
            (exact, false)
        } else {
            (mirror, true)
        };
        let side = side_code(pos.side_to_move);
        let mut stmt = self.conn.prepare(
            "SELECT uci, wins, draws, losses, score_sum, count FROM book_moves WHERE canon_hash = ?1 AND side = ?2",
        )?;
        let rows = stmt.query_map(params![canon as i64, side], |row| {
            let uci: String = row.get(0)?;
            let wins: i64 = row.get(1)?;
            let draws: i64 = row.get(2)?;
            let losses: i64 = row.get(3)?;
            let score_sum: i64 = row.get(4)?;
            let count: i64 = row.get(5)?;
            Ok((uci, wins, draws, losses, score_sum, count))
        })?;

        let mut out = Vec::new();
        for row in rows {
            let (uci, wins, draws, losses, score_sum, count) = row?;
            let Some(mut mv) = Move::from_uci(&uci) else {
                continue;
            };
            if unmirror_lr {
                mv = mirror_move_lr(mv);
            }
            if unflip_vertical {
                mv = mirror_move_rb(mv);
            }
            let cnt = count.max(1) as u32;
            let avg_score = (score_sum / count.max(1)) as i32;
            let win_rate =
                (wins as f64 + 0.5 * draws as f64) / (wins + draws + losses).max(1) as f64;
            let weight = (cnt as f64) * (0.5 + win_rate);
            out.push(BookCandidate {
                uci: mv.to_uci(),
                score: avg_score,
                wins: wins.max(0) as u32,
                draws: draws.max(0) as u32,
                losses: losses.max(0) as u32,
                count: cnt,
                weight: weight.max(0.01),
            });
        }
        Ok(out)
    }

    pub fn entry_count(&self) -> Result<u64, BookError> {
        let cnt: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM book_moves", [], |r| r.get(0))?;
        Ok(cnt.max(0) as u64)
    }

    pub fn meta(&self, key: &str) -> Result<Option<String>, BookError> {
        let mut stmt = self
            .conn
            .prepare("SELECT value FROM book_meta WHERE key = ?1")?;
        let mut rows = stmt.query(params![key])?;
        if let Some(row) = rows.next()? {
            Ok(Some(row.get(0)?))
        } else {
            Ok(None)
        }
    }
}

fn init_schema(conn: &Connection) -> Result<(), BookError> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS book_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS book_moves (
            canon_hash INTEGER NOT NULL,
            side INTEGER NOT NULL,
            uci TEXT NOT NULL,
            wins INTEGER NOT NULL DEFAULT 0,
            draws INTEGER NOT NULL DEFAULT 0,
            losses INTEGER NOT NULL DEFAULT 0,
            score_sum INTEGER NOT NULL DEFAULT 0,
            count INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (canon_hash, side, uci)
        );
        CREATE INDEX IF NOT EXISTS idx_book_moves_lookup ON book_moves(canon_hash, side);
        "#,
    )?;
    conn.execute(
        "INSERT OR IGNORE INTO book_meta (key, value) VALUES ('schema_version', '1')",
        [],
    )?;
    conn.execute(
        "INSERT OR IGNORE INTO book_meta (key, value) VALUES ('brand', ?1)",
        params![BRAND_ID],
    )?;
    conn.execute(
        "INSERT OR IGNORE INTO book_meta (key, value) VALUES ('asset_license', ?1)",
        params![ASSET_LICENSE],
    )?;
    Ok(())
}

fn side_code(color: Color) -> i64 {
    match color {
        Color::Red => 0,
        Color::Black => 1,
    }
}

fn canonical_key_and_move(pos: &Position, mv: Move) -> (u64, Move) {
    let (exact, mirror, _) = pos.canonical_zobrist();
    if exact <= mirror {
        (exact, mv)
    } else {
        (mirror, mirror_move_lr(mv))
    }
}

fn mirror_move_lr(mv: Move) -> Move {
    Move {
        from: Square::new(FILES - 1 - mv.from.file, mv.from.rank).expect("valid"),
        to: Square::new(FILES - 1 - mv.to.file, mv.to.rank).expect("valid"),
    }
}

fn mirror_move_rb(mv: Move) -> Move {
    Move {
        from: Square::new(mv.from.file, RANKS - 1 - mv.from.rank).expect("valid"),
        to: Square::new(mv.to.file, RANKS - 1 - mv.to.rank).expect("valid"),
    }
}

fn flip_colors(pos: &Position) -> Position {
    let mut out = Position::empty();
    out.side_to_move = pos.side_to_move.opposite();
    out.halfmove_clock = pos.halfmove_clock;
    out.fullmove_number = pos.fullmove_number;
    for rank in 0..RANKS {
        for file in 0..FILES {
            let src = Square::new(file, rank).expect("valid");
            if let Some(mut p) = pos.get(src) {
                p.color = p.color.opposite();
                let dst = Square::new(file, RANKS - 1 - rank).expect("valid");
                out.set(dst, Some(p));
            }
        }
    }
    out
}
