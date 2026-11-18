//! Local game history + library (SQLite in app data).

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use xq_pgn::Game;
use xq_rules::START_FEN;

const HISTORY_CAP: usize = 200;

pub struct GamesState {
    conn: Mutex<Option<Connection>>,
}

impl Default for GamesState {
    fn default() -> Self {
        Self {
            conn: Mutex::new(None),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameRecord {
    pub id: i64,
    pub source: String,
    pub origin: String,
    pub pinned: bool,
    pub created_at: i64,
    pub updated_at: i64,
    pub red: String,
    pub black: String,
    pub event: String,
    pub date: String,
    pub result: String,
    pub start_fen: String,
    pub moves_uci: String,
    pub ply_count: i64,
    /// Full PGN-XQ headers (Site, Opening, ECCO, …) as JSON object.
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    /// Whole-game review payload (局势图 / 着法质量); empty when unset.
    #[serde(default)]
    pub review_json: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameUpsert {
    pub id: Option<i64>,
    pub source: String,
    pub origin: String,
    pub pinned: Option<bool>,
    pub red: Option<String>,
    pub black: Option<String>,
    pub event: Option<String>,
    pub date: Option<String>,
    pub result: Option<String>,
    pub start_fen: Option<String>,
    pub moves_uci: Vec<String>,
    pub headers: Option<BTreeMap<String, String>>,
    /// Optional whole-game review JSON; omit to leave unchanged on update when None.
    pub review_json: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GamesListFilter {
    pub source: Option<String>,
    pub pinned_only: Option<bool>,
    pub player: Option<String>,
    pub event: Option<String>,
    pub result: Option<String>,
    pub date: Option<String>,
    pub limit: Option<i64>,
}

fn db_path(app: &AppHandle) -> Result<PathBuf, String> {
    let data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法解析应用数据目录：{e}"))?;
    Ok(data.join("games.sqlite"))
}

fn open_db(app: &AppHandle) -> Result<Connection, String> {
    let path = db_path(app)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let conn = Connection::open(&path).map_err(|e| e.to_string())?;
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS games (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source TEXT NOT NULL CHECK(source IN ('history','library')),
            origin TEXT NOT NULL DEFAULT 'played',
            pinned INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            red TEXT NOT NULL DEFAULT '',
            black TEXT NOT NULL DEFAULT '',
            event TEXT NOT NULL DEFAULT '',
            date TEXT NOT NULL DEFAULT '',
            result TEXT NOT NULL DEFAULT '*',
            start_fen TEXT NOT NULL,
            moves_uci TEXT NOT NULL DEFAULT '',
            ply_count INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_games_source_updated
            ON games(source, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_games_pinned ON games(pinned);
        "#,
    )
    .map_err(|e| e.to_string())?;
    // Migrate older DBs that lack headers_json / review_json.
    let _ = conn.execute(
        "ALTER TABLE games ADD COLUMN headers_json TEXT NOT NULL DEFAULT '{}'",
        [],
    );
    let _ = conn.execute(
        "ALTER TABLE games ADD COLUMN review_json TEXT NOT NULL DEFAULT ''",
        [],
    );
    Ok(conn)
}

fn with_conn<F, T>(app: &AppHandle, state: &GamesState, f: F) -> Result<T, String>
where
    F: FnOnce(&Connection) -> Result<T, String>,
{
    let mut guard = state.conn.lock().map_err(|e| e.to_string())?;
    if guard.is_none() {
        *guard = Some(open_db(app)?);
    }
    let conn = guard.as_ref().ok_or("games db missing")?;
    f(conn)
}

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn today_pgn_date() -> String {
    // yyyy.mm.dd — local date is fine for personal history.
    let secs = now_secs();
    let days = secs / 86400;
    // Civil from days since Unix epoch (Howard Hinnant algorithm).
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}.{m:02}.{d:02}")
}

fn parse_headers_json(raw: &str) -> BTreeMap<String, String> {
    serde_json::from_str::<BTreeMap<String, String>>(raw).unwrap_or_default()
}

fn headers_to_json(headers: &BTreeMap<String, String>) -> String {
    serde_json::to_string(headers).unwrap_or_else(|_| "{}".into())
}

fn merge_column_headers(
    mut headers: BTreeMap<String, String>,
    red: &str,
    black: &str,
    event: &str,
    date: &str,
    result: &str,
    start_fen: &str,
) -> BTreeMap<String, String> {
    if !red.is_empty() {
        headers.insert("Red".into(), red.to_string());
    }
    if !black.is_empty() {
        headers.insert("Black".into(), black.to_string());
    }
    if !event.is_empty() {
        headers.insert("Event".into(), event.to_string());
    }
    if !date.is_empty() {
        headers.insert("Date".into(), date.to_string());
    }
    if !result.is_empty() {
        headers.insert("Result".into(), result.to_string());
    }
    if start_fen != START_FEN {
        headers.insert("FEN".into(), start_fen.to_string());
    } else {
        headers.remove("FEN");
    }
    headers
}

fn row_to_record(row: &rusqlite::Row<'_>) -> rusqlite::Result<GameRecord> {
    let headers_raw: String = row.get(14).unwrap_or_else(|_| "{}".into());
    let review_json: String = row.get(15).unwrap_or_else(|_| String::new());
    Ok(GameRecord {
        id: row.get(0)?,
        source: row.get(1)?,
        origin: row.get(2)?,
        pinned: row.get::<_, i64>(3)? != 0,
        created_at: row.get(4)?,
        updated_at: row.get(5)?,
        red: row.get(6)?,
        black: row.get(7)?,
        event: row.get(8)?,
        date: row.get(9)?,
        result: row.get(10)?,
        start_fen: row.get(11)?,
        moves_uci: row.get(12)?,
        ply_count: row.get(13)?,
        headers: parse_headers_json(&headers_raw),
        review_json,
    })
}

const SELECT_COLS: &str = "id, source, origin, pinned, created_at, updated_at, red, black, event, date, result, start_fen, moves_uci, ply_count, headers_json, review_json";

fn prune_history(conn: &Connection) -> Result<(), String> {
    // Keep up to HISTORY_CAP unpinned history rows; pinned rows are never pruned.
    let mut stmt = conn
        .prepare(
            "SELECT id FROM games WHERE source = 'history' AND pinned = 0 ORDER BY updated_at DESC",
        )
        .map_err(|e| e.to_string())?;
    let unpinned: Vec<i64> = stmt
        .query_map([], |r| r.get(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    if unpinned.len() > HISTORY_CAP {
        for id in unpinned.into_iter().skip(HISTORY_CAP) {
            conn.execute("DELETE FROM games WHERE id = ?1", params![id])
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn insert_game(
    conn: &Connection,
    source: &str,
    origin: &str,
    pinned: bool,
    red: &str,
    black: &str,
    event: &str,
    date: &str,
    result: &str,
    start_fen: &str,
    moves_uci: &str,
    ply_count: i64,
    headers_json: &str,
    review_json: &str,
) -> Result<i64, String> {
    let ts = now_secs();
    conn.execute(
        r#"
        INSERT INTO games (
            source, origin, pinned, created_at, updated_at,
            red, black, event, date, result, start_fen, moves_uci, ply_count, headers_json, review_json
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
        "#,
        params![
            source,
            origin,
            if pinned { 1 } else { 0 },
            ts,
            ts,
            red,
            black,
            event,
            date,
            result,
            start_fen,
            moves_uci,
            ply_count,
            headers_json,
            review_json,
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

struct PgnColumns {
    red: String,
    black: String,
    event: String,
    date: String,
    result: String,
    start_fen: String,
    moves_uci: String,
    ply_count: i64,
    headers: BTreeMap<String, String>,
}

fn game_from_pgn(g: &Game) -> PgnColumns {
    let red = g.header("Red").unwrap_or("").to_string();
    let black = g.header("Black").unwrap_or("").to_string();
    let event = g.header("Event").unwrap_or("").to_string();
    let date = g
        .header("Date")
        .map(|s| s.to_string())
        .unwrap_or_else(today_pgn_date);
    let result = g
        .result
        .clone()
        .or_else(|| g.header("Result").map(|s| s.to_string()))
        .unwrap_or_else(|| "*".into());
    let start_fen = g
        .header("FEN")
        .map(|s| s.to_string())
        .unwrap_or_else(|| START_FEN.to_string());
    let moves_uci = g.moves.join(" ");
    let ply_count = g.moves.len() as i64;
    let headers = merge_column_headers(
        g.headers.clone(),
        &red,
        &black,
        &event,
        &date,
        &result,
        &start_fen,
    );
    PgnColumns {
        red,
        black,
        event,
        date,
        result,
        start_fen,
        moves_uci,
        ply_count,
        headers,
    }
}

#[tauri::command]
pub fn games_list(
    app: AppHandle,
    state: State<'_, GamesState>,
    filter: Option<GamesListFilter>,
) -> Result<Vec<GameRecord>, String> {
    with_conn(&app, &state, |conn| {
        let f = filter.unwrap_or(GamesListFilter {
            source: None,
            pinned_only: None,
            player: None,
            event: None,
            result: None,
            date: None,
            limit: Some(200),
        });
        let mut sql = format!("SELECT {SELECT_COLS} FROM games WHERE 1=1");
        let mut args: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();

        if let Some(ref source) = f.source {
            if source != "all" && !source.is_empty() {
                sql.push_str(&format!(" AND source = ?{}", args.len() + 1));
                args.push(Box::new(source.clone()));
            }
        }
        if f.pinned_only.unwrap_or(false) {
            sql.push_str(" AND pinned = 1");
        }
        if let Some(ref player) = f.player {
            let p = player.trim();
            if !p.is_empty() {
                let a = args.len() + 1;
                let b = args.len() + 2;
                sql.push_str(&format!(" AND (red LIKE ?{a} OR black LIKE ?{b})"));
                let pat = format!("%{p}%");
                args.push(Box::new(pat.clone()));
                args.push(Box::new(pat));
            }
        }
        if let Some(ref event) = f.event {
            let e = event.trim();
            if !e.is_empty() {
                sql.push_str(&format!(" AND event LIKE ?{}", args.len() + 1));
                args.push(Box::new(format!("%{e}%")));
            }
        }
        if let Some(ref result) = f.result {
            let r = result.trim();
            if !r.is_empty() && r != "all" {
                sql.push_str(&format!(" AND result = ?{}", args.len() + 1));
                args.push(Box::new(r.to_string()));
            }
        }
        if let Some(ref date) = f.date {
            let d = date.trim();
            if !d.is_empty() {
                sql.push_str(&format!(" AND date LIKE ?{}", args.len() + 1));
                args.push(Box::new(format!("%{d}%")));
            }
        }
        sql.push_str(" ORDER BY pinned DESC, updated_at DESC");
        let limit = f.limit.unwrap_or(200).clamp(1, 2000);
        sql.push_str(&format!(" LIMIT {limit}"));

        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let params_ref: Vec<&dyn rusqlite::types::ToSql> =
            args.iter().map(|a| a.as_ref()).collect();
        let rows = stmt
            .query_map(params_ref.as_slice(), row_to_record)
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    })
}

#[tauri::command]
pub fn games_get(
    app: AppHandle,
    state: State<'_, GamesState>,
    id: i64,
) -> Result<GameRecord, String> {
    with_conn(&app, &state, |conn| {
        conn.query_row(
            &format!("SELECT {SELECT_COLS} FROM games WHERE id = ?1"),
            params![id],
            row_to_record,
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("对局不存在：{id}"))
    })
}

#[tauri::command]
pub fn games_upsert(
    app: AppHandle,
    state: State<'_, GamesState>,
    game: GameUpsert,
) -> Result<GameRecord, String> {
    if game.source != "history" && game.source != "library" {
        return Err("source 须为 history 或 library".into());
    }
    let moves_uci = game.moves_uci.join(" ");
    let ply_count = game.moves_uci.len() as i64;
    let start_fen = game
        .start_fen
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| START_FEN.to_string());
    let has_custom_tree = game
        .headers
        .as_ref()
        .is_some_and(|h| h.contains_key("X-XiangqiX-MoveTree"));
    if ply_count == 0 && game.id.is_none() && start_fen == START_FEN && !has_custom_tree {
        return Err("空棋谱不保存".into());
    }
    let red = game.red.unwrap_or_default();
    let black = game.black.unwrap_or_default();
    let event = game.event.unwrap_or_default();
    let date = game
        .date
        .filter(|s| !s.is_empty())
        .unwrap_or_else(today_pgn_date);
    let result = game
        .result
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "*".into());
    let pinned_opt = game.pinned;
    let origin = if game.origin.is_empty() {
        "played".to_string()
    } else {
        game.origin
    };
    let headers = merge_column_headers(
        game.headers.unwrap_or_default(),
        &red,
        &black,
        &event,
        &date,
        &result,
        &start_fen,
    );
    let headers_json = headers_to_json(&headers);
    let review_json_opt = game.review_json;

    with_conn(&app, &state, |conn| {
        let id = if let Some(existing) = game.id {
            let ts = now_secs();
            // Preserve existing review_json when caller omits the field.
            // Explicit Some("") clears stale analysis after the mainline changes.
            let review_json = match &review_json_opt {
                Some(s) => s.clone(),
                None => conn
                    .query_row(
                        "SELECT review_json FROM games WHERE id = ?1",
                        params![existing],
                        |r| r.get::<_, String>(0),
                    )
                    .unwrap_or_default(),
            };
            let n = if let Some(pinned) = pinned_opt {
                conn.execute(
                    r#"
                    UPDATE games SET
                        source = ?1, origin = ?2, pinned = ?3, updated_at = ?4,
                        red = ?5, black = ?6, event = ?7, date = ?8, result = ?9,
                        start_fen = ?10, moves_uci = ?11, ply_count = ?12, headers_json = ?13,
                        review_json = ?14
                    WHERE id = ?15
                    "#,
                    params![
                        game.source,
                        origin,
                        if pinned { 1 } else { 0 },
                        ts,
                        red,
                        black,
                        event,
                        date,
                        result,
                        start_fen,
                        moves_uci,
                        ply_count,
                        headers_json,
                        review_json,
                        existing,
                    ],
                )
                .map_err(|e| e.to_string())?
            } else {
                conn.execute(
                    r#"
                    UPDATE games SET
                        source = ?1, origin = ?2, updated_at = ?3,
                        red = ?4, black = ?5, event = ?6, date = ?7, result = ?8,
                        start_fen = ?9, moves_uci = ?10, ply_count = ?11, headers_json = ?12,
                        review_json = ?13
                    WHERE id = ?14
                    "#,
                    params![
                        game.source,
                        origin,
                        ts,
                        red,
                        black,
                        event,
                        date,
                        result,
                        start_fen,
                        moves_uci,
                        ply_count,
                        headers_json,
                        review_json,
                        existing,
                    ],
                )
                .map_err(|e| e.to_string())?
            };
            if n == 0 {
                return Err(format!("对局不存在：{existing}"));
            }
            existing
        } else {
            let review_json = review_json_opt.unwrap_or_default();
            let id = insert_game(
                conn,
                &game.source,
                &origin,
                pinned_opt.unwrap_or(false),
                &red,
                &black,
                &event,
                &date,
                &result,
                &start_fen,
                &moves_uci,
                ply_count,
                &headers_json,
                &review_json,
            )?;
            if game.source == "history" {
                prune_history(conn)?;
            }
            id
        };

        conn.query_row(
            &format!("SELECT {SELECT_COLS} FROM games WHERE id = ?1"),
            params![id],
            row_to_record,
        )
        .map_err(|e| e.to_string())
    })
}

#[tauri::command]
pub fn games_delete(
    app: AppHandle,
    state: State<'_, GamesState>,
    id: i64,
) -> Result<(), String> {
    with_conn(&app, &state, |conn| {
        let n = conn
            .execute("DELETE FROM games WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err(format!("对局不存在：{id}"));
        }
        Ok(())
    })
}

#[tauri::command]
pub fn games_set_pinned(
    app: AppHandle,
    state: State<'_, GamesState>,
    id: i64,
    pinned: bool,
) -> Result<GameRecord, String> {
    with_conn(&app, &state, |conn| {
        let ts = now_secs();
        let n = conn
            .execute(
                "UPDATE games SET pinned = ?1, updated_at = ?2 WHERE id = ?3",
                params![if pinned { 1 } else { 0 }, ts, id],
            )
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err(format!("对局不存在：{id}"));
        }
        if !pinned {
            prune_history(conn)?;
        }
        conn.query_row(
            &format!("SELECT {SELECT_COLS} FROM games WHERE id = ?1"),
            params![id],
            row_to_record,
        )
        .map_err(|e| e.to_string())
    })
}

#[tauri::command]
pub fn games_import_pgn(
    app: AppHandle,
    state: State<'_, GamesState>,
    text: String,
    source: Option<String>,
) -> Result<Vec<i64>, String> {
    let source = source.unwrap_or_else(|| "library".into());
    if source != "history" && source != "library" {
        return Err("source 须为 history 或 library".into());
    }
    let games = Game::parse_multi(&text)?;
    if games.is_empty() {
        return Err("未解析到对局".into());
    }
    with_conn(&app, &state, |conn| {
        let mut ids = Vec::new();
        let mut skipped = 0usize;
        for g in &games {
            let cols = game_from_pgn(g);
            if cols.ply_count == 0 {
                skipped += 1;
                continue;
            }
            let id = insert_game(
                conn,
                &source,
                "imported",
                false,
                &cols.red,
                &cols.black,
                &cols.event,
                &cols.date,
                &cols.result,
                &cols.start_fen,
                &cols.moves_uci,
                cols.ply_count,
                &headers_to_json(&cols.headers),
                "",
            )?;
            ids.push(id);
        }
        if ids.is_empty() {
            return Err(if skipped > 0 {
                format!("未导入：{skipped} 局为空棋谱")
            } else {
                "未导入对局".into()
            });
        }
        if source == "history" {
            prune_history(conn)?;
        }
        Ok(ids)
    })
}

#[tauri::command]
pub fn games_export_pgn(
    app: AppHandle,
    state: State<'_, GamesState>,
    ids: Vec<i64>,
) -> Result<String, String> {
    if ids.is_empty() {
        return Err("未选择对局".into());
    }
    with_conn(&app, &state, |conn| {
        let mut games = Vec::new();
        for id in ids {
            let rec: GameRecord = conn
                .query_row(
                    &format!("SELECT {SELECT_COLS} FROM games WHERE id = ?1"),
                    params![id],
                    row_to_record,
                )
                .map_err(|e| format!("对局 {id}：{e}"))?;
            let headers = merge_column_headers(
                rec.headers,
                &rec.red,
                &rec.black,
                &rec.event,
                &rec.date,
                &rec.result,
                &rec.start_fen,
            );
            let moves: Vec<String> = if rec.moves_uci.trim().is_empty() {
                Vec::new()
            } else {
                rec.moves_uci
                    .split_whitespace()
                    .map(|s| s.to_string())
                    .collect()
            };
            games.push(Game::from_moves(
                moves,
                Some(rec.result),
                headers,
            ));
        }
        Ok(Game::export_multi(&games))
    })
}

#[tauri::command]
pub fn games_export_pgn_file(
    app: AppHandle,
    state: State<'_, GamesState>,
    ids: Vec<i64>,
) -> Result<Option<String>, String> {
    let text = games_export_pgn(app.clone(), state, ids)?;
    save_pgn_text_file(text)
}

#[tauri::command]
pub fn games_save_pgn_text(text: String) -> Result<Option<String>, String> {
    save_pgn_text_file(text)
}

fn save_pgn_text_file(text: String) -> Result<Option<String>, String> {
    let picked = rfd::FileDialog::new()
        .add_filter("PGN", &["pgn"])
        .set_file_name("xiangqix.pgn")
        .save_file();
    let Some(path) = picked else {
        return Ok(None);
    };
    std::fs::write(&path, text).map_err(|e| e.to_string())?;
    Ok(Some(path.display().to_string()))
}

#[tauri::command]
pub fn games_import_pgn_file(
    app: AppHandle,
    state: State<'_, GamesState>,
    source: Option<String>,
) -> Result<Vec<i64>, String> {
    let picked = rfd::FileDialog::new()
        .add_filter("PGN", &["pgn", "txt"])
        .pick_file();
    let Some(path) = picked else {
        return Ok(Vec::new());
    };
    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    games_import_pgn(app, state, text, source)
}
