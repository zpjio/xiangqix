//! Shared SQLite v2 persistence, soft-delete tombstones, multi-entity bookmarks,
//! and conflict-preserving offline & cloud changeset sync (XiangqiX).

mod cloud_sync;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use xq_pgn::{Game, MoveTree, PgnDialect};
use xq_rules::{Move, Position, Square, FILES, START_FEN};

pub use cloud_sync::{CloudPackGameInput, CloudPackImportSummary, CloudSyncApplyStats};

pub const HISTORY_CAP: usize = 50;
pub const HISTORY_TOMBSTONE_RETENTION_SECS: i64 = 30 * 86_400;
pub const SCHEMA_VERSION: i64 = 7;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GameRecord {
    pub id: i64,
    #[serde(default)]
    pub uuid: String,
    #[serde(default = "default_revision")]
    pub revision: i64,
    #[serde(default)]
    pub device_id: String,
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
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    #[serde(default)]
    pub review_json: String,
    #[serde(default)]
    pub tree_json: String,
}

fn default_revision() -> i64 {
    1
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameUpsert {
    pub id: Option<i64>,
    pub uuid: Option<String>,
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
    /// Optional whole-game review payload; `None` preserves existing value on update.
    pub review_json: Option<String>,
    /// Optional serialized variation tree JSON; `None` preserves existing value on update.
    pub tree_json: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GamesListFilter {
    pub source: Option<String>,
    pub pinned_only: Option<bool>,
    pub player: Option<String>,
    pub event: Option<String>,
    pub result: Option<String>,
    pub date: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GameSummaryRecord {
    pub id: i64,
    #[serde(default)]
    pub uuid: String,
    #[serde(default = "default_revision")]
    pub revision: i64,
    #[serde(default)]
    pub device_id: String,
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
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OpeningMoveStatDto {
    pub uci: String,
    pub count: i64,
    pub red_wins: i64,
    pub draws: i64,
    pub black_wins: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FolderRecord {
    pub id: String,
    pub name: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub revision: i64,
    pub device_id: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderUpsert {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MistakeCardRecord {
    pub id: String,
    pub payload_json: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub revision: i64,
    pub device_id: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MistakeCardUpsert {
    pub id: String,
    pub payload_json: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalLibraryMigratePayload {
    pub folders: Vec<FolderUpsert>,
    pub mistake_cards: Vec<MistakeCardUpsert>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkRecord {
    pub uuid: String,
    pub entity_type: String,
    pub target_ref: String,
    pub fen: String,
    pub title: String,
    pub folder: String,
    pub tags: Vec<String>,
    pub note: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub revision: i64,
    pub device_id: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkUpsert {
    pub uuid: Option<String>,
    pub entity_type: String,
    pub target_ref: String,
    pub fen: Option<String>,
    pub title: Option<String>,
    pub folder: Option<String>,
    pub tags: Option<Vec<String>>,
    pub note: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncGameEntry {
    pub uuid: String,
    pub source: String,
    pub origin: String,
    pub pinned: bool,
    pub created_at: i64,
    pub updated_at: i64,
    pub deleted_at: Option<i64>,
    pub revision: i64,
    pub device_id: String,
    pub red: String,
    pub black: String,
    pub event: String,
    pub date: String,
    pub result: String,
    pub start_fen: String,
    pub moves_uci: String,
    pub ply_count: i64,
    pub headers_json: String,
    pub review_json: String,
    pub tree_json: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncBookmarkEntry {
    pub uuid: String,
    pub entity_type: String,
    pub target_ref: String,
    pub fen: String,
    pub title: String,
    pub folder: String,
    pub tags_json: String,
    pub note: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub deleted_at: Option<i64>,
    pub revision: i64,
    pub device_id: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncChangeset {
    pub schema_version: i64,
    pub source_device_id: String,
    pub exported_at: i64,
    pub max_revision: i64,
    pub games: Vec<SyncGameEntry>,
    pub bookmarks: Vec<SyncBookmarkEntry>,
    #[serde(default)]
    pub folders: Vec<SyncFolderEntry>,
    #[serde(default)]
    pub mistake_cards: Vec<SyncMistakeCardEntry>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncFolderEntry {
    pub id: String,
    pub name: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub deleted_at: Option<i64>,
    pub revision: i64,
    pub device_id: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncMistakeCardEntry {
    pub id: String,
    pub payload_json: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub deleted_at: Option<i64>,
    pub revision: i64,
    pub device_id: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncApplySummary {
    pub inserted_games: usize,
    pub updated_games: usize,
    pub deleted_games: usize,
    pub conflicts_preserved: usize,
    pub upserted_bookmarks: usize,
    pub deleted_bookmarks: usize,
    pub upserted_folders: usize,
    pub deleted_folders: usize,
    pub upserted_mistake_cards: usize,
    pub deleted_mistake_cards: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PositionSearchHitDto {
    pub game_id: i64,
    pub matched_ply: i64,
    pub matched_node_id: String,
    pub is_mirrored: bool,
    pub next_uci: Option<String>,
    pub next_move_notation: Option<String>,
    pub comment: Option<String>,
    pub source: String,
    pub pinned: bool,
    pub red: String,
    pub black: String,
    pub event: String,
    pub date: String,
    pub result: String,
    pub start_fen: String,
    pub ply_count: i64,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    pub updated_at: i64,
}

pub struct StorageDb {
    conn: Connection,
}

const SELECT_GAME_COLS: &str = "id, uuid, revision, device_id, source, origin, pinned, created_at, updated_at, red, black, event, date, result, start_fen, moves_uci, ply_count, headers_json, review_json, COALESCE(tree_json, '')";
const SELECT_GAME_SUMMARY_COLS: &str =
    "id, uuid, revision, device_id, source, origin, pinned, created_at, updated_at, red, black, event, date, result, start_fen, moves_uci, ply_count, headers_json";

impl StorageDb {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        if path.exists() {
            Self::maybe_backup_v1(path)?;
        }
        let conn = Connection::open(path).map_err(|e| e.to_string())?;
        let mut db = Self { conn };
        db.migrate()?;
        Ok(db)
    }

    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
        let mut db = Self { conn };
        db.migrate()?;
        Ok(db)
    }

    fn maybe_backup_v1(path: &Path) -> Result<(), String> {
        let needs_backup = {
            let probe = Connection::open(path).map_err(|e| e.to_string())?;
            let ver: i64 = probe
                .query_row("PRAGMA user_version", [], |r| r.get(0))
                .unwrap_or(0);
            let has_games: i64 = probe
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='games'",
                    [],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            ver < 2 && has_games > 0
        };
        if needs_backup {
            let mut bak_os = path.as_os_str().to_os_string();
            bak_os.push(".v1.bak");
            let bak_path = PathBuf::from(bak_os);
            if !bak_path.exists() {
                std::fs::copy(path, &bak_path).map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }

    fn migrate(&mut self) -> Result<(), String> {
        self.conn
            .execute_batch(
                r#"
                PRAGMA journal_mode = WAL;
                PRAGMA busy_timeout = 5000;
                PRAGMA synchronous = NORMAL;
                PRAGMA temp_store = MEMORY;
                PRAGMA cache_size = -16000;
                PRAGMA foreign_keys = ON;
                "#,
            )
            .map_err(|e| e.to_string())?;

        let current_ver: i64 = self
            .conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap_or(0);
        if current_ver >= SCHEMA_VERSION {
            return Ok(());
        }

        self.conn
            .execute_batch(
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
                    ply_count INTEGER NOT NULL DEFAULT 0,
                    headers_json TEXT NOT NULL DEFAULT '{}',
                    review_json TEXT NOT NULL DEFAULT '',
                    uuid TEXT NOT NULL DEFAULT '',
                    revision INTEGER NOT NULL DEFAULT 1,
                    deleted_at INTEGER,
                    device_id TEXT NOT NULL DEFAULT '',
                    tree_json TEXT,
                    sync_dirty INTEGER NOT NULL DEFAULT 1,
                    server_version INTEGER NOT NULL DEFAULT 0,
                    sync_error TEXT NOT NULL DEFAULT ''
                );
                CREATE TABLE IF NOT EXISTS bookmarks (
                    uuid TEXT PRIMARY KEY,
                    entity_type TEXT NOT NULL CHECK(entity_type IN ('game','position','opening','puzzle')),
                    target_ref TEXT NOT NULL,
                    fen TEXT NOT NULL DEFAULT '',
                    title TEXT NOT NULL DEFAULT '',
                    folder TEXT NOT NULL DEFAULT '',
                    tags_json TEXT NOT NULL DEFAULT '[]',
                    note TEXT NOT NULL DEFAULT '',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    deleted_at INTEGER,
                    revision INTEGER NOT NULL DEFAULT 1,
                    device_id TEXT NOT NULL DEFAULT '',
                    sync_dirty INTEGER NOT NULL DEFAULT 1,
                    server_version INTEGER NOT NULL DEFAULT 0,
                    sync_error TEXT NOT NULL DEFAULT ''
                );
                CREATE TABLE IF NOT EXISTS sync_meta (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS game_positions (
                    game_id INTEGER NOT NULL,
                    ordinal INTEGER NOT NULL,
                    ply INTEGER NOT NULL,
                    node_id TEXT NOT NULL,
                    zobrist_hash INTEGER NOT NULL,
                    next_uci TEXT NOT NULL DEFAULT '',
                    comment TEXT NOT NULL DEFAULT '',
                    PRIMARY KEY (game_id, ordinal),
                    FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE
                );
                CREATE TABLE IF NOT EXISTS folders (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    deleted_at INTEGER,
                    revision INTEGER NOT NULL DEFAULT 1,
                    device_id TEXT NOT NULL DEFAULT '',
                    sync_dirty INTEGER NOT NULL DEFAULT 1,
                    server_version INTEGER NOT NULL DEFAULT 0,
                    sync_error TEXT NOT NULL DEFAULT ''
                );
                CREATE TABLE IF NOT EXISTS mistake_cards (
                    id TEXT PRIMARY KEY,
                    payload_json TEXT NOT NULL,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    deleted_at INTEGER,
                    revision INTEGER NOT NULL DEFAULT 1,
                    device_id TEXT NOT NULL DEFAULT '',
                    sync_dirty INTEGER NOT NULL DEFAULT 1,
                    server_version INTEGER NOT NULL DEFAULT 0,
                    sync_error TEXT NOT NULL DEFAULT ''
                );
                CREATE TABLE IF NOT EXISTS game_folder_links (
                    game_id INTEGER NOT NULL,
                    folder_id TEXT NOT NULL,
                    PRIMARY KEY (game_id, folder_id),
                    FOREIGN KEY (game_id) REFERENCES games(id) ON DELETE CASCADE,
                    FOREIGN KEY (folder_id) REFERENCES folders(id) ON DELETE CASCADE
                );
                "#,
            )
            .map_err(|e| e.to_string())?;

        // Idempotent v1 -> v6 column additions for legacy databases.
        let alter_stmts = [
            "ALTER TABLE games ADD COLUMN headers_json TEXT NOT NULL DEFAULT '{}'",
            "ALTER TABLE games ADD COLUMN review_json TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE games ADD COLUMN uuid TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE games ADD COLUMN revision INTEGER NOT NULL DEFAULT 1",
            "ALTER TABLE games ADD COLUMN deleted_at INTEGER",
            "ALTER TABLE games ADD COLUMN device_id TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE games ADD COLUMN tree_json TEXT",
            "ALTER TABLE games ADD COLUMN sync_dirty INTEGER NOT NULL DEFAULT 1",
            "ALTER TABLE games ADD COLUMN server_version INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE games ADD COLUMN sync_error TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE folders ADD COLUMN sync_dirty INTEGER NOT NULL DEFAULT 1",
            "ALTER TABLE folders ADD COLUMN server_version INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE folders ADD COLUMN sync_error TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE bookmarks ADD COLUMN sync_dirty INTEGER NOT NULL DEFAULT 1",
            "ALTER TABLE bookmarks ADD COLUMN server_version INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE bookmarks ADD COLUMN sync_error TEXT NOT NULL DEFAULT ''",
            "ALTER TABLE mistake_cards ADD COLUMN sync_dirty INTEGER NOT NULL DEFAULT 1",
            "ALTER TABLE mistake_cards ADD COLUMN server_version INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE mistake_cards ADD COLUMN sync_error TEXT NOT NULL DEFAULT ''",
        ];
        for sql in alter_stmts {
            let _ = self.conn.execute(sql, []);
        }

        self.conn
            .execute_batch(
                r#"
                CREATE INDEX IF NOT EXISTS idx_games_source_updated
                    ON games(source, updated_at DESC);
                CREATE INDEX IF NOT EXISTS idx_games_pinned ON games(pinned);
                CREATE INDEX IF NOT EXISTS idx_games_uuid ON games(uuid);
                CREATE INDEX IF NOT EXISTS idx_games_revision ON games(revision);
                CREATE INDEX IF NOT EXISTS idx_games_sync_dirty ON games(source, sync_dirty);
                CREATE INDEX IF NOT EXISTS idx_bookmarks_type ON bookmarks(entity_type, updated_at DESC);
                CREATE INDEX IF NOT EXISTS idx_bookmarks_revision ON bookmarks(revision);
                CREATE INDEX IF NOT EXISTS idx_game_positions_zobrist
                    ON game_positions(zobrist_hash);
                "#,
            )
            .map_err(|e| e.to_string())?;

        let device_id = self.ensure_device_id()?;
        self.ensure_origin()?;
        self.ensure_local_seq_initialized()?;

        // Backfill UUIDs & device_id on legacy v1 rows.
        let legacy_ids: Vec<i64> = {
            let mut stmt = self
                .conn
                .prepare("SELECT id FROM games WHERE uuid = '' OR uuid IS NULL")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| r.get::<_, i64>(0))
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };
        for id in legacy_ids {
            let uid = generate_uuid_v4(&self.conn)?;
            let rev = self.next_revision()?;
            self.conn
                .execute(
                    "UPDATE games SET uuid = ?1, device_id = CASE WHEN device_id = '' THEN ?2 ELSE device_id END, revision = ?3 WHERE id = ?4",
                    params![uid, device_id, rev, id],
                )
                .map_err(|e| e.to_string())?;
        }

        // Backfill Zobrist position index for active games missing from `game_positions`.
        let unindexed: Vec<(i64, String, String, String, String)> = {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT id, start_fen, moves_uci, COALESCE(tree_json, ''), headers_json FROM games WHERE deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM game_positions gp WHERE gp.game_id = games.id)",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
                })
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };
        if !unindexed.is_empty() {
            self.with_savepoint("sp_backfill_positions", || {
                for (gid, start_fen, moves_uci, tree_json, headers_json) in &unindexed {
                    let tree_opt = if tree_json.trim().is_empty() {
                        None
                    } else {
                        Some(tree_json.as_str())
                    };
                    self.reindex_game_positions(
                        *gid,
                        start_fen,
                        moves_uci,
                        tree_opt,
                        headers_json,
                    )?;
                }
                Ok(())
            })?;
        }

        if current_ver < 5 {
            self.with_savepoint("sp_rebuild_folder_links", || {
                let _ = self.conn.execute("DELETE FROM game_folder_links", []);
                self.backfill_folder_links_from_headers()
            })?;
        }

        if current_ver < 7 {
            self.conn
                .execute_batch(
                    r#"
                    CREATE INDEX IF NOT EXISTS idx_games_active_list
                        ON games(source, pinned DESC, updated_at DESC)
                        WHERE deleted_at IS NULL;
                    CREATE INDEX IF NOT EXISTS idx_game_folder_links_folder
                        ON game_folder_links(folder_id, game_id);
                    CREATE INDEX IF NOT EXISTS idx_folders_sync_dirty
                        ON folders(sync_dirty, updated_at DESC);
                    CREATE INDEX IF NOT EXISTS idx_bookmarks_sync_dirty
                        ON bookmarks(sync_dirty, updated_at DESC);
                    CREATE INDEX IF NOT EXISTS idx_mistake_cards_sync_dirty
                        ON mistake_cards(sync_dirty, updated_at DESC);
                    "#,
                )
                .map_err(|e| e.to_string())?;
        }

        self.conn
            .execute_batch(&format!("PRAGMA user_version = {SCHEMA_VERSION};"))
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn device_id(&self) -> Result<String, String> {
        self.ensure_device_id()
    }

    fn ensure_device_id(&self) -> Result<String, String> {
        let existing: Option<String> = self
            .conn
            .query_row(
                "SELECT value FROM sync_meta WHERE key = 'device_id'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(id) = existing.filter(|s| !s.is_empty()) {
            return Ok(id);
        }
        let id = generate_uuid_v4(&self.conn)?;
        self.conn
            .execute(
                "INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('device_id', ?1)",
                params![id],
            )
            .map_err(|e| e.to_string())?;
        Ok(id)
    }

    /// Stamp product origin into sync_meta when missing. Never rejects older DBs.
    fn ensure_origin(&self) -> Result<(), String> {
        let existing: Option<String> = self
            .conn
            .query_row(
                "SELECT value FROM sync_meta WHERE key = 'origin'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if existing.filter(|s| !s.is_empty()).is_some() {
            return Ok(());
        }
        self.conn
            .execute(
                "INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('origin', ?1)",
                params![xq_rules::origin_host()],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn origin_mark(&self) -> Result<Option<String>, String> {
        self.conn
            .query_row(
                "SELECT value FROM sync_meta WHERE key = 'origin'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())
    }

    fn ensure_local_seq_initialized(&self) -> Result<(), String> {
        let existing: Option<String> = self
            .conn
            .query_row(
                "SELECT value FROM sync_meta WHERE key = 'local_seq'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if existing.is_none() {
            let max_game: i64 = self
                .conn
                .query_row("SELECT COALESCE(MAX(revision), 0) FROM games", [], |r| {
                    r.get(0)
                })
                .unwrap_or(0);
            let max_bm: i64 = self
                .conn
                .query_row(
                    "SELECT COALESCE(MAX(revision), 0) FROM bookmarks",
                    [],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            let base = max_game.max(max_bm);
            self.conn
                .execute(
                    "INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('local_seq', ?1)",
                    params![base.to_string()],
                )
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    fn next_revision(&self) -> Result<i64, String> {
        let cur: i64 = self
            .conn
            .query_row(
                "SELECT value FROM sync_meta WHERE key = 'local_seq'",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0);
        let next = cur + 1;
        self.conn
            .execute(
                "INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('local_seq', ?1)",
                params![next.to_string()],
            )
            .map_err(|e| e.to_string())?;
        Ok(next)
    }

    pub fn current_revision(&self) -> Result<i64, String> {
        Ok(self
            .conn
            .query_row(
                "SELECT value FROM sync_meta WHERE key = 'local_seq'",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0))
    }

    pub fn list_games(&self, filter: Option<GamesListFilter>) -> Result<Vec<GameRecord>, String> {
        let f = filter.unwrap_or(GamesListFilter {
            limit: Some(200),
            ..Default::default()
        });
        let mut sql = format!("SELECT {SELECT_GAME_COLS} FROM games WHERE deleted_at IS NULL");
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
        let offset = f.offset.unwrap_or(0).max(0);
        sql.push_str(&format!(" LIMIT {limit} OFFSET {offset}"));

        let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
        let params_ref: Vec<&dyn rusqlite::types::ToSql> =
            args.iter().map(|a| a.as_ref()).collect();
        let rows = stmt
            .query_map(params_ref.as_slice(), row_to_record)
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn list_game_summaries(
        &self,
        filter: Option<GamesListFilter>,
    ) -> Result<Vec<GameSummaryRecord>, String> {
        let f = filter.unwrap_or(GamesListFilter {
            limit: Some(200),
            ..Default::default()
        });
        let mut sql =
            format!("SELECT {SELECT_GAME_SUMMARY_COLS} FROM games WHERE deleted_at IS NULL");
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
        let offset = f.offset.unwrap_or(0).max(0);
        sql.push_str(&format!(" LIMIT {limit} OFFSET {offset}"));

        let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
        let params_ref: Vec<&dyn rusqlite::types::ToSql> =
            args.iter().map(|a| a.as_ref()).collect();
        let rows = stmt
            .query_map(params_ref.as_slice(), row_to_summary)
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn opening_stats_for_position(
        &self,
        fen: &str,
        folder_id: Option<&str>,
    ) -> Result<Vec<OpeningMoveStatDto>, String> {
        let pos = Position::from_fen(fen)?;
        let (exact_u64, mirror_u64, _) = pos.canonical_zobrist();
        let exact_i64 = exact_u64 as i64;
        let mirror_i64 = mirror_u64 as i64;

        let folder_scope = folder_id
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "all");

        let mut sql = String::from(
            r#"
            SELECT gp.next_uci, gp.zobrist_hash, g.result
            FROM game_positions gp
            JOIN games g ON g.id = gp.game_id
            WHERE g.deleted_at IS NULL
              AND gp.zobrist_hash IN (?1, ?2)
              AND TRIM(gp.next_uci) != ''
            "#,
        );
        let mut args: Vec<Box<dyn rusqlite::types::ToSql>> =
            vec![Box::new(exact_i64), Box::new(mirror_i64)];

        if let Some(fid) = folder_scope {
            sql.push_str(
                " AND EXISTS (SELECT 1 FROM game_folder_links gl WHERE gl.game_id = g.id AND gl.folder_id = ?3)",
            );
            args.push(Box::new(fid.to_string()));
        }

        let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
        let params_ref: Vec<&dyn rusqlite::types::ToSql> =
            args.iter().map(|a| a.as_ref()).collect();
        let raw_rows: Vec<(String, i64, String)> = stmt
            .query_map(params_ref.as_slice(), |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        let mut by_uci: HashMap<String, OpeningAgg> = HashMap::new();

        for (next_uci, hash, result_raw) in raw_rows {
            let is_mirrored = hash != exact_i64;
            let Some(raw_mv) = Move::from_uci(next_uci.trim()) else {
                continue;
            };
            let effective = if is_mirrored {
                mirror_move_horizontal(raw_mv)
            } else {
                raw_mv
            };
            let uci_key = effective.to_uci();
            let entry = by_uci.entry(uci_key).or_default();
            entry.count += 1;
            classify_result_wdl(&result_raw, entry);
        }

        let mut stats: Vec<OpeningMoveStatDto> = by_uci
            .into_iter()
            .map(|(uci, a)| OpeningMoveStatDto {
                uci,
                count: a.count,
                red_wins: a.red_wins,
                draws: a.draws,
                black_wins: a.black_wins,
            })
            .collect();
        stats.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.uci.cmp(&b.uci)));
        Ok(stats)
    }

    pub fn list_folders(&self) -> Result<Vec<FolderRecord>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, name, created_at, updated_at, revision, device_id FROM folders WHERE deleted_at IS NULL ORDER BY name ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(FolderRecord {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    created_at: r.get(2)?,
                    updated_at: r.get(3)?,
                    revision: r.get(4)?,
                    device_id: r.get(5)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn list_mistake_cards(&self) -> Result<Vec<MistakeCardRecord>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, payload_json, created_at, updated_at, revision, device_id FROM mistake_cards WHERE deleted_at IS NULL ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(MistakeCardRecord {
                    id: r.get(0)?,
                    payload_json: r.get(1)?,
                    created_at: r.get(2)?,
                    updated_at: r.get(3)?,
                    revision: r.get(4)?,
                    device_id: r.get(5)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn upsert_folder(&self, id: &str, name: &str) -> Result<FolderRecord, String> {
        let clean_id = id.trim();
        let clean_name = name.trim();
        if clean_id.is_empty() || clean_name.is_empty() {
            return Err("专题 id 与名称不能为空".into());
        }
        self.with_savepoint("sp_upsert_folder", || {
            let device_id = self.ensure_device_id()?;
            let ts = now_secs();
            let rev = self.next_revision()?;
            self.conn
                .execute(
                    r#"
                    INSERT INTO folders (id, name, created_at, updated_at, deleted_at, revision, device_id)
                    VALUES (?1, ?2, ?3, ?3, NULL, ?4, ?5)
                    ON CONFLICT(id) DO UPDATE SET
                        name = excluded.name,
                        updated_at = excluded.updated_at,
                        deleted_at = NULL,
                        revision = excluded.revision,
                        device_id = excluded.device_id,
                        sync_dirty = 1,
                        sync_error = ''
                    "#,
                    params![clean_id, clean_name, ts, rev, device_id],
                )
                .map_err(|e| e.to_string())?;
            self.conn
                .query_row(
                    "SELECT id, name, created_at, updated_at, revision, device_id FROM folders WHERE id = ?1",
                    params![clean_id],
                    |r| {
                        Ok(FolderRecord {
                            id: r.get(0)?,
                            name: r.get(1)?,
                            created_at: r.get(2)?,
                            updated_at: r.get(3)?,
                            revision: r.get(4)?,
                            device_id: r.get(5)?,
                        })
                    },
                )
                .map_err(|e| e.to_string())
        })
    }

    pub fn delete_folder(&self, id: &str) -> Result<(), String> {
        let clean_id = id.trim();
        if clean_id.is_empty() {
            return Ok(());
        }
        self.with_savepoint("sp_delete_folder", || {
            let ts = now_secs();
            let rev = self.next_revision()?;
            let device_id = self.ensure_device_id()?;
            self.conn
                .execute(
                    "UPDATE folders SET deleted_at = ?1, updated_at = ?1, revision = ?2, device_id = ?3, sync_dirty = 1, sync_error = '' WHERE id = ?4 AND deleted_at IS NULL",
                    params![ts, rev, device_id, clean_id],
                )
                .map_err(|e| e.to_string())?;
            self.conn
                .execute(
                    "DELETE FROM game_folder_links WHERE folder_id = ?1",
                    params![clean_id],
                )
                .map_err(|e| e.to_string())?;
            Ok(())
        })
    }

    pub fn replace_folders(&self, folders: &[FolderUpsert]) -> Result<(), String> {
        self.with_savepoint("sp_replace_folders", || {
            let device_id = self.ensure_device_id()?;
            let ts = now_secs();
            let keep: HashSet<&str> = folders.iter().map(|f| f.id.as_str()).collect();
            let existing_active: Vec<(String, String)> = {
                let mut stmt = self
                    .conn
                    .prepare("SELECT id, name FROM folders WHERE deleted_at IS NULL")
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                    .map_err(|e| e.to_string())?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|e| e.to_string())?
            };
            let active_map: HashMap<String, String> = existing_active.into_iter().collect();

            for old_id in active_map.keys() {
                if !keep.contains(old_id.as_str()) {
                    let rev = self.next_revision()?;
                    self.conn
                        .execute(
                            "UPDATE folders SET deleted_at = ?1, updated_at = ?1, revision = ?2, device_id = ?3, sync_dirty = 1, sync_error = '' WHERE id = ?4 AND deleted_at IS NULL",
                            params![ts, rev, device_id, old_id],
                        )
                        .map_err(|e| e.to_string())?;
                    self.conn
                        .execute(
                            "DELETE FROM game_folder_links WHERE folder_id = ?1",
                            params![old_id],
                        )
                        .map_err(|e| e.to_string())?;
                }
            }

            for f in folders {
                let id = f.id.trim();
                let name = f.name.trim();
                if id.is_empty() || name.is_empty() {
                    continue;
                }
                if active_map.get(id).is_some_and(|cur| cur == name) {
                    continue;
                }
                let rev = self.next_revision()?;
                self.conn
                    .execute(
                        r#"
                        INSERT INTO folders (id, name, created_at, updated_at, deleted_at, revision, device_id)
                        VALUES (?1, ?2, ?3, ?3, NULL, ?4, ?5)
                        ON CONFLICT(id) DO UPDATE SET
                            name = excluded.name,
                            updated_at = excluded.updated_at,
                            deleted_at = NULL,
                            revision = excluded.revision,
                            device_id = excluded.device_id,
                            sync_dirty = 1,
                            sync_error = ''
                        "#,
                        params![id, name, ts, rev, device_id],
                    )
                    .map_err(|e| e.to_string())?;
            }
            Ok(())
        })
    }

    pub fn replace_mistake_cards(&self, cards: &[MistakeCardUpsert]) -> Result<(), String> {
        self.with_savepoint("sp_replace_mistake_cards", || {
            let device_id = self.ensure_device_id()?;
            let ts = now_secs();
            let keep: HashSet<&str> = cards.iter().map(|c| c.id.as_str()).collect();
            let existing_active: Vec<(String, String)> = {
                let mut stmt = self
                    .conn
                    .prepare("SELECT id, payload_json FROM mistake_cards WHERE deleted_at IS NULL")
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                    .map_err(|e| e.to_string())?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|e| e.to_string())?
            };
            let active_map: HashMap<String, String> = existing_active.into_iter().collect();

            for old_id in active_map.keys() {
                if !keep.contains(old_id.as_str()) {
                    let rev = self.next_revision()?;
                    self.conn
                        .execute(
                            "UPDATE mistake_cards SET deleted_at = ?1, updated_at = ?1, revision = ?2, device_id = ?3, sync_dirty = 1, sync_error = '' WHERE id = ?4 AND deleted_at IS NULL",
                            params![ts, rev, device_id, old_id],
                        )
                        .map_err(|e| e.to_string())?;
                }
            }

            for card in cards {
                let id = card.id.trim();
                if id.is_empty() {
                    continue;
                }
                if active_map
                    .get(id)
                    .is_some_and(|cur| cur == &card.payload_json)
                {
                    continue;
                }
                let rev = self.next_revision()?;
                self.conn
                    .execute(
                        r#"
                        INSERT INTO mistake_cards (id, payload_json, created_at, updated_at, deleted_at, revision, device_id)
                        VALUES (?1, ?2, ?3, ?3, NULL, ?4, ?5)
                        ON CONFLICT(id) DO UPDATE SET
                            payload_json = excluded.payload_json,
                            updated_at = excluded.updated_at,
                            deleted_at = NULL,
                            revision = excluded.revision,
                            device_id = excluded.device_id,
                            sync_dirty = 1,
                            sync_error = ''
                        "#,
                        params![id, card.payload_json, ts, rev, device_id],
                    )
                    .map_err(|e| e.to_string())?;
            }
            Ok(())
        })
    }

    pub fn migrate_local_library_cache(
        &self,
        payload: &LocalLibraryMigratePayload,
    ) -> Result<(), String> {
        let device_id = self.ensure_device_id()?;
        let ts = now_secs();
        self.with_savepoint("sp_migrate_local_v4", || {
            for folder in &payload.folders {
                let rev = self.next_revision()?;
                let existing: Option<i64> = self
                    .conn
                    .query_row(
                        "SELECT revision FROM folders WHERE id = ?1",
                        params![folder.id],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                if existing.is_some() {
                    continue;
                }
                self.conn
                    .execute(
                        "INSERT INTO folders (id, name, created_at, updated_at, revision, device_id) VALUES (?1, ?2, ?3, ?3, ?4, ?5)",
                        params![folder.id, folder.name, ts, rev, device_id],
                    )
                    .map_err(|e| e.to_string())?;
            }
            for card in &payload.mistake_cards {
                let rev = self.next_revision()?;
                let existing: Option<i64> = self
                    .conn
                    .query_row(
                        "SELECT revision FROM mistake_cards WHERE id = ?1",
                        params![card.id],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                if existing.is_some() {
                    continue;
                }
                self.conn
                    .execute(
                        "INSERT INTO mistake_cards (id, payload_json, created_at, updated_at, revision, device_id) VALUES (?1, ?2, ?3, ?3, ?4, ?5)",
                        params![card.id, card.payload_json, ts, rev, device_id],
                    )
                    .map_err(|e| e.to_string())?;
            }
            self.backfill_folder_links_from_headers()?;
            Ok(())
        })
    }

    fn sync_game_folder_links(&self, game_id: i64, headers_raw: &str) -> Result<(), String> {
        self.remove_game_folder_links(game_id)?;
        let headers = parse_headers_json(headers_raw);
        let folder_ids = headers
            .get("X-XiangqiX-Folders")
            .and_then(|s| serde_json::from_str::<Vec<String>>(s).ok())
            .unwrap_or_default();
        for fid in folder_ids {
            let trimmed = fid.trim();
            if trimmed.is_empty() {
                continue;
            }
            let _ = self.conn.execute(
                "INSERT OR IGNORE INTO game_folder_links (game_id, folder_id) VALUES (?1, ?2)",
                params![game_id, trimmed],
            );
        }
        Ok(())
    }

    fn remove_game_folder_links(&self, game_id: i64) -> Result<(), String> {
        self.conn
            .execute(
                "DELETE FROM game_folder_links WHERE game_id = ?1",
                params![game_id],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn backfill_folder_links_from_headers(&self) -> Result<(), String> {
        let rows: Vec<(i64, String)> = {
            let mut stmt = self
                .conn
                .prepare("SELECT id, headers_json FROM games WHERE deleted_at IS NULL")
                .map_err(|e| e.to_string())?;
            let mapped = stmt
                .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
                .map_err(|e| e.to_string())?;
            mapped
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };
        for (game_id, headers_raw) in rows {
            self.sync_game_folder_links(game_id, &headers_raw)?;
        }
        Ok(())
    }

    pub fn get_game(&self, id: i64) -> Result<GameRecord, String> {
        self.conn
            .query_row(
                &format!(
                    "SELECT {SELECT_GAME_COLS} FROM games WHERE id = ?1 AND deleted_at IS NULL"
                ),
                params![id],
                row_to_record,
            )
            .optional()
            .map_err(|e| e.to_string())?
            .ok_or_else(|| format!("对局不存在：{id}"))
    }

    pub fn upsert_games_batch(&self, games: Vec<GameUpsert>) -> Result<Vec<GameRecord>, String> {
        self.with_savepoint("sp_upsert_games_batch", || {
            let mut out = Vec::with_capacity(games.len());
            for g in games {
                out.push(self.upsert_game(g)?);
            }
            Ok(out)
        })
    }

    pub fn upsert_game(&self, game: GameUpsert) -> Result<GameRecord, String> {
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
            .tree_json
            .as_ref()
            .is_some_and(|s| !s.trim().is_empty())
            || game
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

        self.with_savepoint("sp_upsert_game", || {
            let device_id = self.ensure_device_id()?;
            let rev = self.next_revision()?;

            let id = if let Some(existing) = game.id {
                let ts = now_secs();
                let existing_meta: Option<(String, Option<String>)> = self
                    .conn
                    .query_row(
                        "SELECT review_json, tree_json FROM games WHERE id = ?1 AND deleted_at IS NULL",
                        params![existing],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                let Some((prev_review, prev_tree)) = existing_meta else {
                    return Err(format!("对局不存在：{existing}"));
                };
                let review_json = game.review_json.unwrap_or(prev_review);
                let tree_json = match game.tree_json {
                    Some(t) => Some(t),
                    None => prev_tree,
                };
                let n = if let Some(pinned) = game.pinned {
                    self.conn
                        .execute(
                            r#"
                            UPDATE games SET
                                source = ?1, origin = ?2, pinned = ?3, updated_at = ?4,
                                red = ?5, black = ?6, event = ?7, date = ?8, result = ?9,
                                start_fen = ?10, moves_uci = ?11, ply_count = ?12, headers_json = ?13,
                                review_json = ?14, tree_json = ?15, revision = ?16, device_id = ?17,
                                sync_dirty = 1, sync_error = ''
                            WHERE id = ?18 AND deleted_at IS NULL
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
                                tree_json,
                                rev,
                                device_id,
                                existing,
                            ],
                        )
                        .map_err(|e| e.to_string())?
                } else {
                    self.conn
                        .execute(
                            r#"
                            UPDATE games SET
                                source = ?1, origin = ?2, updated_at = ?3,
                                red = ?4, black = ?5, event = ?6, date = ?7, result = ?8,
                                start_fen = ?9, moves_uci = ?10, ply_count = ?11, headers_json = ?12,
                                review_json = ?13, tree_json = ?14, revision = ?15, device_id = ?16,
                                sync_dirty = 1, sync_error = ''
                            WHERE id = ?17 AND deleted_at IS NULL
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
                                tree_json,
                                rev,
                                device_id,
                                existing,
                            ],
                        )
                        .map_err(|e| e.to_string())?
                };
                if n == 0 {
                    return Err(format!("对局不存在：{existing}"));
                }
                self.reindex_game_positions(
                    existing,
                    &start_fen,
                    &moves_uci,
                    tree_json.as_deref(),
                    &headers_json,
                )?;
                self.sync_game_folder_links(existing, &headers_json)?;
                existing
            } else {
                let uuid = match game.uuid.filter(|s| !s.trim().is_empty()) {
                    Some(u) => u,
                    None => generate_uuid_v4(&self.conn)?,
                };
                let review_json = game.review_json.unwrap_or_default();
                let tree_json = game.tree_json.as_deref();
                let id = self.insert_game_row(&NewGameRow {
                    uuid: &uuid,
                    revision: rev,
                    device_id: &device_id,
                    source: &game.source,
                    origin: &origin,
                    pinned: game.pinned.unwrap_or(false),
                    red: &red,
                    black: &black,
                    event: &event,
                    date: &date,
                    result: &result,
                    start_fen: &start_fen,
                    moves_uci: &moves_uci,
                    ply_count,
                    headers_json: &headers_json,
                    review_json: &review_json,
                    tree_json,
                })?;
                if game.source == "history" {
                    self.prune_history()?;
                }
                id
            };

            self.get_game(id)
        })
    }

    pub fn delete_game(&self, id: i64) -> Result<(), String> {
        self.with_savepoint("sp_delete_game", || {
            let ts = now_secs();
            let rev = self.next_revision()?;
            let n = self
                .conn
                .execute(
                    "UPDATE games SET deleted_at = ?1, updated_at = ?1, revision = ?2, sync_dirty = 1, sync_error = '' WHERE id = ?3 AND deleted_at IS NULL",
                    params![ts, rev, id],
                )
                .map_err(|e| e.to_string())?;
            if n == 0 {
                return Err(format!("对局不存在：{id}"));
            }
            self.remove_game_positions(id)?;
            self.remove_game_folder_links(id)?;
            Ok(())
        })
    }

    pub fn set_game_pinned(&self, id: i64, pinned: bool) -> Result<GameRecord, String> {
        self.with_savepoint("sp_set_game_pinned", || {
            let ts = now_secs();
            let rev = self.next_revision()?;
            let device_id = self.ensure_device_id()?;
            let n = self
                .conn
                .execute(
                    "UPDATE games SET pinned = ?1, updated_at = ?2, revision = ?3, device_id = ?4, sync_dirty = 1, sync_error = '' WHERE id = ?5 AND deleted_at IS NULL",
                    params![if pinned { 1 } else { 0 }, ts, rev, device_id, id],
                )
                .map_err(|e| e.to_string())?;
            if n == 0 {
                return Err(format!("对局不存在：{id}"));
            }
            if !pinned {
                self.prune_history()?;
            }
            self.get_game(id)
        })
    }

    fn with_savepoint<T, F>(&self, name: &str, f: F) -> Result<T, String>
    where
        F: FnOnce() -> Result<T, String>,
    {
        self.conn
            .execute_batch(&format!("SAVEPOINT {name};"))
            .map_err(|e| e.to_string())?;
        match f() {
            Ok(val) => {
                self.conn
                    .execute_batch(&format!("RELEASE SAVEPOINT {name};"))
                    .map_err(|e| e.to_string())?;
                Ok(val)
            }
            Err(err) => {
                let _ = self.conn.execute_batch(&format!(
                    "ROLLBACK TO SAVEPOINT {name}; RELEASE SAVEPOINT {name};"
                ));
                Err(err)
            }
        }
    }

    pub fn import_pgn(&self, text: &str, source: Option<String>) -> Result<Vec<i64>, String> {
        let source = source.unwrap_or_else(|| "library".into());
        if source != "history" && source != "library" {
            return Err("source 须为 history 或 library".into());
        }
        let trees = MoveTree::parse_multi(text)?;
        if trees.is_empty() {
            return Err("未解析到对局".into());
        }
        self.with_savepoint("sp_import_pgn", || {
            let device_id = self.ensure_device_id()?;
            let mut ids = Vec::new();
            let mut skipped = 0usize;
            for tree in &trees {
                let g = tree.to_game();
                let cols = game_from_pgn(&g);
                if cols.ply_count == 0 {
                    skipped += 1;
                    continue;
                }
                let tree_json_owned = if tree.has_rich_annotations() {
                    Some(serde_json::to_string(tree).map_err(|e| e.to_string())?)
                } else {
                    None
                };
                let uuid = generate_uuid_v4(&self.conn)?;
                let rev = self.next_revision()?;
                let id = self.insert_game_row(&NewGameRow {
                    uuid: &uuid,
                    revision: rev,
                    device_id: &device_id,
                    source: &source,
                    origin: "imported",
                    pinned: false,
                    red: &cols.red,
                    black: &cols.black,
                    event: &cols.event,
                    date: &cols.date,
                    result: &cols.result,
                    start_fen: &cols.start_fen,
                    moves_uci: &cols.moves_uci,
                    ply_count: cols.ply_count,
                    headers_json: &headers_to_json(&cols.headers),
                    review_json: "",
                    tree_json: tree_json_owned.as_deref(),
                })?;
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
                self.prune_history()?;
            }
            Ok(ids)
        })
    }

    pub fn export_pgn(&self, ids: &[i64]) -> Result<String, String> {
        if ids.is_empty() {
            return Err("未选择对局".into());
        }
        let mut fetched: std::collections::HashMap<i64, GameRecord> =
            std::collections::HashMap::with_capacity(ids.len());
        for chunk in ids.chunks(500) {
            let placeholders = vec!["?"; chunk.len()].join(",");
            let sql = format!(
                "SELECT {SELECT_GAME_COLS} FROM games WHERE id IN ({placeholders}) AND deleted_at IS NULL"
            );
            let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
            let params_vec: Vec<&dyn rusqlite::types::ToSql> = chunk
                .iter()
                .map(|id| id as &dyn rusqlite::types::ToSql)
                .collect();
            let rows = stmt
                .query_map(params_vec.as_slice(), row_to_record)
                .map_err(|e| e.to_string())?;
            for row in rows {
                let rec = row.map_err(|e| e.to_string())?;
                fetched.insert(rec.id, rec);
            }
        }
        let mut out_blocks = Vec::with_capacity(ids.len());
        for &id in ids {
            let rec = fetched
                .get(&id)
                .ok_or_else(|| format!("对局 {id}：对局不存在：{id}"))?;
            if !rec.tree_json.trim().is_empty() {
                if let Ok(tree) = serde_json::from_str::<MoveTree>(&rec.tree_json) {
                    out_blocks.push(tree.export(PgnDialect::Iccs));
                    continue;
                }
            }
            let headers = merge_column_headers(
                rec.headers.clone(),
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
            out_blocks.push(Game::from_moves(moves, Some(rec.result.clone()), headers).export());
        }
        Ok(out_blocks.join("\n"))
    }

    pub fn list_bookmarks(&self, entity_type: Option<&str>) -> Result<Vec<BookmarkRecord>, String> {
        let mut sql = String::from(
            "SELECT uuid, entity_type, target_ref, fen, title, folder, tags_json, note, created_at, updated_at, revision, device_id FROM bookmarks WHERE deleted_at IS NULL",
        );
        let mut args: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();
        if let Some(et) = entity_type.filter(|s| !s.is_empty() && *s != "all") {
            sql.push_str(" AND entity_type = ?1");
            args.push(Box::new(et.to_string()));
        }
        sql.push_str(" ORDER BY updated_at DESC");
        let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
        let params_ref: Vec<&dyn rusqlite::types::ToSql> =
            args.iter().map(|a| a.as_ref()).collect();
        let rows = stmt
            .query_map(params_ref.as_slice(), row_to_bookmark)
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())
    }

    pub fn upsert_bookmark(&self, input: BookmarkUpsert) -> Result<BookmarkRecord, String> {
        if !matches!(
            input.entity_type.as_str(),
            "game" | "position" | "opening" | "puzzle"
        ) {
            return Err("entity_type 须为 game / position / opening / puzzle".into());
        }
        let ts = now_secs();
        let rev = self.next_revision()?;
        let device_id = self.ensure_device_id()?;
        let uuid = match input.uuid.filter(|s| !s.trim().is_empty()) {
            Some(u) => u,
            None => generate_uuid_v4(&self.conn)?,
        };
        let fen = input.fen.unwrap_or_default();
        let title = input.title.unwrap_or_default();
        let folder = input.folder.unwrap_or_default();
        let tags_json =
            serde_json::to_string(&input.tags.unwrap_or_default()).unwrap_or_else(|_| "[]".into());
        let note = input.note.unwrap_or_default();

        let existing_created: Option<i64> = self
            .conn
            .query_row(
                "SELECT created_at FROM bookmarks WHERE uuid = ?1",
                params![uuid],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let created_at = existing_created.unwrap_or(ts);

        self.conn
            .execute(
                r#"
                INSERT INTO bookmarks (
                    uuid, entity_type, target_ref, fen, title, folder, tags_json, note,
                    created_at, updated_at, deleted_at, revision, device_id
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, NULL, ?11, ?12)
                ON CONFLICT(uuid) DO UPDATE SET
                    entity_type = excluded.entity_type,
                    target_ref = excluded.target_ref,
                    fen = excluded.fen,
                    title = excluded.title,
                    folder = excluded.folder,
                    tags_json = excluded.tags_json,
                    note = excluded.note,
                    updated_at = excluded.updated_at,
                    deleted_at = NULL,
                    revision = excluded.revision,
                    device_id = excluded.device_id,
                    sync_dirty = 1,
                    sync_error = ''
                "#,
                params![
                    uuid,
                    input.entity_type,
                    input.target_ref,
                    fen,
                    title,
                    folder,
                    tags_json,
                    note,
                    created_at,
                    ts,
                    rev,
                    device_id,
                ],
            )
            .map_err(|e| e.to_string())?;

        self.conn
            .query_row(
                "SELECT uuid, entity_type, target_ref, fen, title, folder, tags_json, note, created_at, updated_at, revision, device_id FROM bookmarks WHERE uuid = ?1",
                params![uuid],
                row_to_bookmark,
            )
            .map_err(|e| e.to_string())
    }

    pub fn delete_bookmark(&self, uuid: &str) -> Result<(), String> {
        let ts = now_secs();
        let rev = self.next_revision()?;
        let device_id = self.ensure_device_id()?;
        let n = self
            .conn
            .execute(
                "UPDATE bookmarks SET deleted_at = ?1, updated_at = ?1, revision = ?2, device_id = ?3, sync_dirty = 1, sync_error = '' WHERE uuid = ?4 AND deleted_at IS NULL",
                params![ts, rev, device_id, uuid],
            )
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Err(format!("收藏条目不存在：{uuid}"));
        }
        Ok(())
    }

    pub fn export_changeset(&self, since_revision: i64) -> Result<SyncChangeset, String> {
        let device_id = self.ensure_device_id()?;
        let max_revision = self.current_revision()?;

        let games = {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT uuid, source, origin, pinned, created_at, updated_at, deleted_at, revision, device_id, red, black, event, date, result, start_fen, moves_uci, ply_count, headers_json, review_json, COALESCE(tree_json, '') FROM games WHERE revision > ?1 ORDER BY revision ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![since_revision], |r| {
                    Ok(SyncGameEntry {
                        uuid: r.get(0)?,
                        source: r.get(1)?,
                        origin: r.get(2)?,
                        pinned: r.get::<_, i64>(3)? != 0,
                        created_at: r.get(4)?,
                        updated_at: r.get(5)?,
                        deleted_at: r.get(6)?,
                        revision: r.get(7)?,
                        device_id: r.get(8)?,
                        red: r.get(9)?,
                        black: r.get(10)?,
                        event: r.get(11)?,
                        date: r.get(12)?,
                        result: r.get(13)?,
                        start_fen: r.get(14)?,
                        moves_uci: r.get(15)?,
                        ply_count: r.get(16)?,
                        headers_json: r.get(17)?,
                        review_json: r.get(18)?,
                        tree_json: r.get(19)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };

        let bookmarks = {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT uuid, entity_type, target_ref, fen, title, folder, tags_json, note, created_at, updated_at, deleted_at, revision, device_id FROM bookmarks WHERE revision > ?1 ORDER BY revision ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![since_revision], |r| {
                    Ok(SyncBookmarkEntry {
                        uuid: r.get(0)?,
                        entity_type: r.get(1)?,
                        target_ref: r.get(2)?,
                        fen: r.get(3)?,
                        title: r.get(4)?,
                        folder: r.get(5)?,
                        tags_json: r.get(6)?,
                        note: r.get(7)?,
                        created_at: r.get(8)?,
                        updated_at: r.get(9)?,
                        deleted_at: r.get(10)?,
                        revision: r.get(11)?,
                        device_id: r.get(12)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };

        let folders = {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT id, name, created_at, updated_at, deleted_at, revision, device_id FROM folders WHERE revision > ?1 ORDER BY revision ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![since_revision], |r| {
                    Ok(SyncFolderEntry {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        created_at: r.get(2)?,
                        updated_at: r.get(3)?,
                        deleted_at: r.get(4)?,
                        revision: r.get(5)?,
                        device_id: r.get(6)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };

        let mistake_cards = {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT id, payload_json, created_at, updated_at, deleted_at, revision, device_id FROM mistake_cards WHERE revision > ?1 ORDER BY revision ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![since_revision], |r| {
                    Ok(SyncMistakeCardEntry {
                        id: r.get(0)?,
                        payload_json: r.get(1)?,
                        created_at: r.get(2)?,
                        updated_at: r.get(3)?,
                        deleted_at: r.get(4)?,
                        revision: r.get(5)?,
                        device_id: r.get(6)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };

        Ok(SyncChangeset {
            schema_version: SCHEMA_VERSION,
            source_device_id: device_id,
            exported_at: now_secs(),
            max_revision,
            games,
            bookmarks,
            folders,
            mistake_cards,
        })
    }

    pub fn apply_changeset(&self, cs: &SyncChangeset) -> Result<SyncApplySummary, String> {
        self.with_savepoint("sp_apply_changeset", || {
            let mut summary = SyncApplySummary {
                inserted_games: 0,
                updated_games: 0,
                deleted_games: 0,
                conflicts_preserved: 0,
                upserted_bookmarks: 0,
                deleted_bookmarks: 0,
                upserted_folders: 0,
                deleted_folders: 0,
                upserted_mistake_cards: 0,
                deleted_mistake_cards: 0,
            };

            for folder in &cs.folders {
                let local_updated: Option<i64> = self
                    .conn
                    .query_row(
                        "SELECT updated_at FROM folders WHERE id = ?1",
                        params![folder.id],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                if let Some(prev_ts) = local_updated {
                    if folder.updated_at < prev_ts {
                        continue;
                    }
                }
                let rev = self.next_revision()?;
                self.conn
                    .execute(
                        r#"
                        INSERT INTO folders (id, name, created_at, updated_at, deleted_at, revision, device_id)
                        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                        ON CONFLICT(id) DO UPDATE SET
                            name = excluded.name,
                            updated_at = excluded.updated_at,
                            deleted_at = excluded.deleted_at,
                            revision = excluded.revision,
                            device_id = excluded.device_id,
                            sync_dirty = 1,
                            sync_error = ''
                        "#,
                        params![
                            folder.id,
                            folder.name,
                            folder.created_at,
                            folder.updated_at,
                            folder.deleted_at,
                            rev,
                            folder.device_id,
                        ],
                    )
                    .map_err(|e| e.to_string())?;
                if folder.deleted_at.is_some() {
                    let _ = self.conn.execute(
                        "DELETE FROM game_folder_links WHERE folder_id = ?1",
                        params![folder.id],
                    );
                    summary.deleted_folders += 1;
                } else {
                    summary.upserted_folders += 1;
                }
            }

            for g in &cs.games {
            let existing: Option<(i64, SyncGameEntry)> = self
                .conn
                .query_row(
                    "SELECT id, uuid, source, origin, pinned, created_at, updated_at, deleted_at, revision, device_id, red, black, event, date, result, start_fen, moves_uci, ply_count, headers_json, review_json, COALESCE(tree_json, '') FROM games WHERE uuid = ?1 LIMIT 1",
                    params![g.uuid],
                    |r| {
                        Ok((
                            r.get::<_, i64>(0)?,
                            SyncGameEntry {
                                uuid: r.get(1)?,
                                source: r.get(2)?,
                                origin: r.get(3)?,
                                pinned: r.get::<_, i64>(4)? != 0,
                                created_at: r.get(5)?,
                                updated_at: r.get(6)?,
                                deleted_at: r.get(7)?,
                                revision: r.get(8)?,
                                device_id: r.get(9)?,
                                red: r.get(10)?,
                                black: r.get(11)?,
                                event: r.get(12)?,
                                date: r.get(13)?,
                                result: r.get(14)?,
                                start_fen: r.get(15)?,
                                moves_uci: r.get(16)?,
                                ply_count: r.get(17)?,
                                headers_json: r.get(18)?,
                                review_json: r.get(19)?,
                                tree_json: r.get(20)?,
                            },
                        ))
                    },
                )
                .optional()
                .map_err(|e| e.to_string())?;

            let rev = self.next_revision()?;
            match existing {
                None => {
                    self.insert_sync_game(g, rev)?;
                    if g.deleted_at.is_some() {
                        summary.deleted_games += 1;
                    } else {
                        summary.inserted_games += 1;
                    }
                }
                Some((local_id, local)) => {
                    if let Some(del_ts) = g.deleted_at {
                        if g.updated_at >= local.updated_at {
                            self.conn
                                .execute(
                                    "UPDATE games SET deleted_at = ?1, updated_at = ?2, revision = ?3, device_id = ?4, sync_dirty = 1, sync_error = '' WHERE id = ?5",
                                    params![del_ts, g.updated_at, rev, g.device_id, local_id],
                                )
                                .map_err(|e| e.to_string())?;
                            self.remove_game_positions(local_id)?;
                            self.remove_game_folder_links(local_id)?;
                            summary.deleted_games += 1;
                        }
                    } else if local.deleted_at.is_none()
                        && local.device_id != g.device_id
                        && (local.moves_uci != g.moves_uci || local.tree_json != g.tree_json)
                    {
                        // Concurrent divergent edit from another device: keep winner on canonical UUID and insert conflict copy.
                        let (winner, loser) = if g.updated_at >= local.updated_at {
                            (g, &local)
                        } else {
                            (&local, g)
                        };
                        self.update_sync_game(local_id, winner, rev)?;
                        let copy_rev = self.next_revision()?;
                        let mut conflict_entry = loser.clone();
                        conflict_entry.uuid = generate_uuid_v4(&self.conn)?;
                        conflict_entry.source = "library".into();
                        conflict_entry.pinned = false;
                        conflict_entry.event = if conflict_entry.event.trim().is_empty() {
                            "(冲突副本)".into()
                        } else {
                            format!("{} (冲突副本)", conflict_entry.event)
                        };
                        self.insert_sync_game(&conflict_entry, copy_rev)?;
                        summary.conflicts_preserved += 1;
                    } else if g.updated_at >= local.updated_at || local.deleted_at.is_some() {
                        self.update_sync_game(local_id, g, rev)?;
                        summary.updated_games += 1;
                    }
                }
            }
        }

        for bm in &cs.bookmarks {
            let local_updated: Option<i64> = self
                .conn
                .query_row(
                    "SELECT updated_at FROM bookmarks WHERE uuid = ?1",
                    params![bm.uuid],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(prev_ts) = local_updated {
                if bm.updated_at < prev_ts {
                    continue;
                }
            }
            let rev = self.next_revision()?;
            self.conn
                .execute(
                    r#"
                    INSERT INTO bookmarks (
                        uuid, entity_type, target_ref, fen, title, folder, tags_json, note,
                        created_at, updated_at, deleted_at, revision, device_id
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
                    ON CONFLICT(uuid) DO UPDATE SET
                        entity_type = excluded.entity_type,
                        target_ref = excluded.target_ref,
                        fen = excluded.fen,
                        title = excluded.title,
                        folder = excluded.folder,
                        tags_json = excluded.tags_json,
                        note = excluded.note,
                        updated_at = excluded.updated_at,
                        deleted_at = excluded.deleted_at,
                        revision = excluded.revision,
                        device_id = excluded.device_id,
                        sync_dirty = 1,
                        sync_error = ''
                    "#,
                    params![
                        bm.uuid,
                        bm.entity_type,
                        bm.target_ref,
                        bm.fen,
                        bm.title,
                        bm.folder,
                        bm.tags_json,
                        bm.note,
                        bm.created_at,
                        bm.updated_at,
                        bm.deleted_at,
                        rev,
                        bm.device_id,
                    ],
                )
                .map_err(|e| e.to_string())?;
                if bm.deleted_at.is_some() {
                    summary.deleted_bookmarks += 1;
                } else {
                    summary.upserted_bookmarks += 1;
                }
            }

            for card in &cs.mistake_cards {
                let local_updated: Option<i64> = self
                    .conn
                    .query_row(
                        "SELECT updated_at FROM mistake_cards WHERE id = ?1",
                        params![card.id],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                if let Some(prev_ts) = local_updated {
                    if card.updated_at < prev_ts {
                        continue;
                    }
                }
                let rev = self.next_revision()?;
                self.conn
                    .execute(
                        r#"
                        INSERT INTO mistake_cards (id, payload_json, created_at, updated_at, deleted_at, revision, device_id)
                        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                        ON CONFLICT(id) DO UPDATE SET
                            payload_json = excluded.payload_json,
                            updated_at = excluded.updated_at,
                            deleted_at = excluded.deleted_at,
                            revision = excluded.revision,
                            device_id = excluded.device_id,
                            sync_dirty = 1,
                            sync_error = ''
                        "#,
                        params![
                            card.id,
                            card.payload_json,
                            card.created_at,
                            card.updated_at,
                            card.deleted_at,
                            rev,
                            card.device_id,
                        ],
                    )
                    .map_err(|e| e.to_string())?;
                if card.deleted_at.is_some() {
                    summary.deleted_mistake_cards += 1;
                } else {
                    summary.upserted_mistake_cards += 1;
                }
            }

            Ok(summary)
        })
    }

    pub(crate) fn insert_game_row(&self, row: &NewGameRow<'_>) -> Result<i64, String> {
        let ts = now_secs();
        self.conn
            .execute(
                r#"
                INSERT INTO games (
                    uuid, revision, device_id, source, origin, pinned, created_at, updated_at,
                    red, black, event, date, result, start_fen, moves_uci, ply_count,
                    headers_json, review_json, tree_json
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)
                "#,
                params![
                    row.uuid,
                    row.revision,
                    row.device_id,
                    row.source,
                    row.origin,
                    if row.pinned { 1 } else { 0 },
                    ts,
                    ts,
                    row.red,
                    row.black,
                    row.event,
                    row.date,
                    row.result,
                    row.start_fen,
                    row.moves_uci,
                    row.ply_count,
                    row.headers_json,
                    row.review_json,
                    row.tree_json,
                ],
            )
            .map_err(|e| e.to_string())?;
        let id = self.conn.last_insert_rowid();
        self.reindex_game_positions(
            id,
            row.start_fen,
            row.moves_uci,
            row.tree_json,
            row.headers_json,
        )?;
        self.sync_game_folder_links(id, row.headers_json)?;
        Ok(id)
    }

    fn insert_sync_game(&self, g: &SyncGameEntry, rev: i64) -> Result<(), String> {
        let tree_opt = if g.tree_json.is_empty() {
            None
        } else {
            Some(g.tree_json.as_str())
        };
        self.conn
            .execute(
                r#"
                INSERT INTO games (
                    uuid, revision, device_id, source, origin, pinned, created_at, updated_at, deleted_at,
                    red, black, event, date, result, start_fen, moves_uci, ply_count,
                    headers_json, review_json, tree_json
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20)
                "#,
                params![
                    g.uuid,
                    rev,
                    g.device_id,
                    g.source,
                    g.origin,
                    if g.pinned { 1 } else { 0 },
                    g.created_at,
                    g.updated_at,
                    g.deleted_at,
                    g.red,
                    g.black,
                    g.event,
                    g.date,
                    g.result,
                    g.start_fen,
                    g.moves_uci,
                    g.ply_count,
                    g.headers_json,
                    g.review_json,
                    tree_opt,
                ],
            )
            .map_err(|e| e.to_string())?;
        if g.deleted_at.is_none() {
            let id = self.conn.last_insert_rowid();
            self.reindex_game_positions(id, &g.start_fen, &g.moves_uci, tree_opt, &g.headers_json)?;
            self.sync_game_folder_links(id, &g.headers_json)?;
        }
        Ok(())
    }

    fn update_sync_game(&self, local_id: i64, g: &SyncGameEntry, rev: i64) -> Result<(), String> {
        let tree_opt = if g.tree_json.is_empty() {
            None
        } else {
            Some(g.tree_json.as_str())
        };
        self.conn
            .execute(
                r#"
                UPDATE games SET
                    source = ?1, origin = ?2, pinned = ?3, updated_at = ?4, deleted_at = NULL,
                    revision = ?5, device_id = ?6, red = ?7, black = ?8, event = ?9, date = ?10,
                    result = ?11, start_fen = ?12, moves_uci = ?13, ply_count = ?14,
                    headers_json = ?15, review_json = ?16, tree_json = ?17,
                    sync_dirty = 1, sync_error = ''
                WHERE id = ?18
                "#,
                params![
                    g.source,
                    g.origin,
                    if g.pinned { 1 } else { 0 },
                    g.updated_at,
                    rev,
                    g.device_id,
                    g.red,
                    g.black,
                    g.event,
                    g.date,
                    g.result,
                    g.start_fen,
                    g.moves_uci,
                    g.ply_count,
                    g.headers_json,
                    g.review_json,
                    tree_opt,
                    local_id,
                ],
            )
            .map_err(|e| e.to_string())?;
        self.reindex_game_positions(
            local_id,
            &g.start_fen,
            &g.moves_uci,
            tree_opt,
            &g.headers_json,
        )?;
        self.sync_game_folder_links(local_id, &g.headers_json)?;
        Ok(())
    }

    fn prune_history(&self) -> Result<(), String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id FROM games WHERE source = 'history' AND pinned = 0 AND deleted_at IS NULL ORDER BY updated_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let unpinned: Vec<i64> = stmt
            .query_map([], |r| r.get(0))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        if unpinned.len() > HISTORY_CAP {
            let ts = now_secs();
            for id in unpinned.into_iter().skip(HISTORY_CAP) {
                let rev = self.next_revision()?;
                self.conn
                    .execute(
                        "UPDATE games SET deleted_at = ?1, updated_at = ?1, revision = ?2 WHERE id = ?3",
                        params![ts, rev, id],
                    )
                    .map_err(|e| e.to_string())?;
                self.remove_game_positions(id)?;
                self.remove_game_folder_links(id)?;
            }
        }
        self.purge_expired_history_tombstones(now_secs())?;
        Ok(())
    }

    /// Physically deletes soft-deleted `source = 'history'` tombstones older than 30 days.
    /// Never touches `source = 'library'` (user assets & cloud sync tombstones) or active rows.
    fn purge_expired_history_tombstones(&self, now_ts: i64) -> Result<usize, String> {
        let cutoff = now_ts.saturating_sub(HISTORY_TOMBSTONE_RETENTION_SECS);
        let deleted = self
            .conn
            .execute(
                "DELETE FROM games WHERE source = 'history' AND deleted_at IS NOT NULL AND deleted_at < ?1",
                params![cutoff],
            )
            .map_err(|e| e.to_string())?;
        Ok(deleted)
    }

    fn remove_game_positions(&self, game_id: i64) -> Result<(), String> {
        self.conn
            .execute(
                "DELETE FROM game_positions WHERE game_id = ?1",
                params![game_id],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn reindex_game_positions(
        &self,
        game_id: i64,
        start_fen: &str,
        moves_uci: &str,
        tree_json: Option<&str>,
        headers_json: &str,
    ) -> Result<(), String> {
        self.remove_game_positions(game_id)?;
        let rows = extract_indexed_positions(start_fen, moves_uci, tree_json, headers_json);
        if rows.is_empty() {
            return Ok(());
        }
        let mut stmt = self
            .conn
            .prepare_cached(
                "INSERT INTO game_positions (game_id, ordinal, ply, node_id, zobrist_hash, next_uci, comment) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )
            .map_err(|e| e.to_string())?;
        for row in rows {
            stmt.execute(params![
                game_id,
                row.ordinal,
                row.ply,
                row.node_id,
                row.zobrist_hash,
                row.next_uci,
                row.comment,
            ])
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    /// Search stored games by Zobrist hash (including horizontal mirror symmetry).
    pub fn search_by_position(
        &self,
        fen: &str,
        source: Option<&str>,
        limit: usize,
    ) -> Result<Vec<PositionSearchHitDto>, String> {
        let pos = Position::from_fen(fen)?;
        let (exact_u64, mirror_u64, _is_sym) = pos.canonical_zobrist();
        let exact_i64 = exact_u64 as i64;
        let mirror_i64 = mirror_u64 as i64;
        let cap = limit.clamp(1, 2000);

        let mut args: Vec<Box<dyn rusqlite::types::ToSql>> =
            vec![Box::new(exact_i64), Box::new(mirror_i64)];
        let source_clause = if let Some(src) = source.filter(|s| !s.is_empty() && *s != "all") {
            args.push(Box::new(src.to_string()));
            " AND g.source = ?3"
        } else {
            ""
        };
        let limit_param_idx = args.len() + 1;
        args.push(Box::new(cap as i64));

        let sql = format!(
            r#"
            WITH ranked AS (
                SELECT gp.game_id, gp.ply, gp.node_id, gp.zobrist_hash, gp.next_uci, gp.comment,
                       g.source, g.pinned, g.red, g.black, g.event, g.date, g.result,
                       g.start_fen, g.ply_count, g.headers_json, g.updated_at,
                       ROW_NUMBER() OVER (
                           PARTITION BY gp.game_id
                           ORDER BY CASE WHEN gp.zobrist_hash = ?1 THEN 0 ELSE 1 END ASC, gp.ordinal ASC
                       ) AS rn
                FROM game_positions gp
                JOIN games g ON g.id = gp.game_id
                WHERE g.deleted_at IS NULL
                  AND gp.zobrist_hash IN (?1, ?2){source_clause}
            )
            SELECT game_id, ply, node_id, zobrist_hash, next_uci, comment,
                   source, pinned, red, black, event, date, result,
                   start_fen, ply_count, headers_json, updated_at
            FROM ranked
            WHERE rn = 1
            ORDER BY CASE WHEN zobrist_hash = ?1 THEN 0 ELSE 1 END ASC,
                     CASE WHEN TRIM(next_uci) = '' THEN 1 ELSE 0 END ASC,
                     ply ASC,
                     game_id ASC
            LIMIT ?{limit_param_idx}
            "#
        );

        let mut stmt = self.conn.prepare(&sql).map_err(|e| e.to_string())?;
        let params_ref: Vec<&dyn rusqlite::types::ToSql> =
            args.iter().map(|a| a.as_ref()).collect();
        let raw_rows = stmt
            .query_map(params_ref.as_slice(), |r| {
                Ok((
                    (
                        r.get::<_, i64>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                    ),
                    (
                        r.get::<_, String>(6)?,
                        r.get::<_, i64>(7)? != 0,
                        r.get::<_, String>(8)?,
                        r.get::<_, String>(9)?,
                        r.get::<_, String>(10)?,
                        r.get::<_, String>(11)?,
                        r.get::<_, String>(12)?,
                        r.get::<_, String>(13)?,
                        r.get::<_, i64>(14)?,
                        r.get::<_, String>(15)?,
                        r.get::<_, i64>(16)?,
                    ),
                ))
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;

        let mut seen_games = HashSet::new();
        let mut hits = Vec::new();
        for (
            (game_id, ply, node_id, hash, next_uci, comment),
            (
                src,
                pinned,
                red,
                black,
                event,
                date,
                result,
                start_fen,
                ply_count,
                headers_raw,
                updated_at,
            ),
        ) in raw_rows
        {
            if !seen_games.insert(game_id) {
                continue;
            }
            let is_mirrored = hash != exact_i64;
            let raw_mv = if next_uci.trim().is_empty() {
                None
            } else {
                Move::from_uci(next_uci.trim())
            };
            let effective_mv = raw_mv.map(|mv| {
                if is_mirrored {
                    mirror_move_horizontal(mv)
                } else {
                    mv
                }
            });
            let next_move_notation = effective_mv.and_then(|mv| pos.format_wxf(mv).ok());
            let out_next_uci = effective_mv.map(|mv| mv.to_uci());
            let clean_comment = comment.trim().to_string();
            let mut headers = parse_headers_json(&headers_raw);
            headers.remove("X-XiangqiX-MoveTree");
            headers.remove("X-XiangqiX-MovesData");
            hits.push(PositionSearchHitDto {
                game_id,
                matched_ply: ply,
                matched_node_id: node_id,
                is_mirrored,
                next_uci: out_next_uci,
                next_move_notation,
                comment: if clean_comment.is_empty() {
                    None
                } else {
                    Some(clean_comment)
                },
                source: src,
                pinned,
                red,
                black,
                event,
                date,
                result,
                start_fen,
                ply_count,
                headers,
                updated_at,
            });
        }

        hits.sort_by(|a, b| {
            a.is_mirrored
                .cmp(&b.is_mirrored)
                .then_with(|| {
                    a.next_move_notation
                        .is_none()
                        .cmp(&b.next_move_notation.is_none())
                })
                .then_with(|| a.matched_ply.cmp(&b.matched_ply))
                .then_with(|| a.game_id.cmp(&b.game_id))
        });
        hits.truncate(cap);
        Ok(hits)
    }
}

struct IndexedPosRow {
    ordinal: i64,
    ply: i64,
    node_id: String,
    zobrist_hash: i64,
    next_uci: String,
    comment: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompactPosJson {
    row: i64,
    col: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompactNodeJson {
    from: CompactPosJson,
    to: CompactPosJson,
    #[serde(default)]
    comment: Option<String>,
    #[serde(default)]
    children_ids: Vec<String>,
}

fn default_compact_root_id() -> String {
    "root".to_string()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompactMoveTreeJson {
    #[serde(default = "default_compact_root_id")]
    root_id: String,
    #[serde(default)]
    root_children_ids: Vec<String>,
    #[serde(default)]
    nodes: BTreeMap<String, CompactNodeJson>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompactMoveItemJson {
    from: CompactPosJson,
    to: CompactPosJson,
    #[serde(default)]
    comment: Option<String>,
}

fn compact_coords_to_move(from: &CompactPosJson, to: &CompactPosJson) -> Option<Move> {
    if !(0..=9).contains(&from.row)
        || !(0..=8).contains(&from.col)
        || !(0..=9).contains(&to.row)
        || !(0..=8).contains(&to.col)
    {
        return None;
    }
    let f = Square::new(from.col as u8, (9 - from.row) as u8)?;
    let t = Square::new(to.col as u8, (9 - to.row) as u8)?;
    Some(Move { from: f, to: t })
}

fn mirror_move_horizontal(mv: Move) -> Move {
    Move {
        from: Square::new(FILES - 1 - mv.from.file, mv.from.rank).unwrap(),
        to: Square::new(FILES - 1 - mv.to.file, mv.to.rank).unwrap(),
    }
}

fn dfs_rust_tree(
    by_id: &HashMap<usize, &xq_pgn::MoveNode>,
    root_id: usize,
    node_id: usize,
    pos: Position,
    visited: &mut HashSet<usize>,
    out: &mut Vec<IndexedPosRow>,
) {
    if !visited.insert(node_id) {
        return;
    }
    let Some(node) = by_id.get(&node_id).copied() else {
        return;
    };
    let next_uci = node
        .children
        .first()
        .and_then(|cid| by_id.get(cid))
        .and_then(|c| c.uci.as_deref())
        .unwrap_or("")
        .trim()
        .to_string();
    let compact_node_id = if node_id == root_id {
        "root".to_string()
    } else {
        format!("rn_{node_id}")
    };
    out.push(IndexedPosRow {
        ordinal: out.len() as i64,
        ply: node.ply as i64,
        node_id: compact_node_id,
        zobrist_hash: pos.zobrist_hash() as i64,
        next_uci,
        comment: node.comment.as_deref().unwrap_or("").trim().to_string(),
    });
    for &child_id in &node.children {
        let Some(child) = by_id.get(&child_id).copied() else {
            continue;
        };
        let Some(uci) = child.uci.as_deref().and_then(Move::from_uci) else {
            continue;
        };
        let mut next_pos = pos.clone();
        if next_pos.apply(uci).is_ok() {
            dfs_rust_tree(by_id, root_id, child_id, next_pos, visited, out);
        }
    }
}

fn dfs_compact_tree(
    tree: &CompactMoveTreeJson,
    node_id: &str,
    ply: i64,
    pos: Position,
    visited: &mut HashSet<String>,
    out: &mut Vec<IndexedPosRow>,
) {
    if !visited.insert(node_id.to_string()) {
        return;
    }
    let (children, comment) = if node_id == tree.root_id {
        (tree.root_children_ids.as_slice(), String::new())
    } else if let Some(n) = tree.nodes.get(node_id) {
        (
            n.children_ids.as_slice(),
            n.comment.as_deref().unwrap_or("").trim().to_string(),
        )
    } else {
        return;
    };
    let next_uci = children
        .first()
        .and_then(|cid| tree.nodes.get(cid))
        .and_then(|c| compact_coords_to_move(&c.from, &c.to))
        .map(|m| m.to_uci())
        .unwrap_or_default();
    let out_node_id = if node_id == tree.root_id {
        "root".to_string()
    } else {
        node_id.to_string()
    };
    out.push(IndexedPosRow {
        ordinal: out.len() as i64,
        ply,
        node_id: out_node_id,
        zobrist_hash: pos.zobrist_hash() as i64,
        next_uci,
        comment,
    });
    for cid in children {
        let Some(child) = tree.nodes.get(cid) else {
            continue;
        };
        let Some(mv) = compact_coords_to_move(&child.from, &child.to) else {
            continue;
        };
        let mut next_pos = pos.clone();
        if next_pos.apply(mv).is_ok() {
            dfs_compact_tree(tree, cid, ply + 1, next_pos, visited, out);
        }
    }
}

fn extract_indexed_positions(
    start_fen: &str,
    moves_uci: &str,
    tree_json: Option<&str>,
    headers_json: &str,
) -> Vec<IndexedPosRow> {
    let headers = parse_headers_json(headers_json);
    let tree_raw = tree_json
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            headers
                .get("X-XiangqiX-MoveTree")
                .map(String::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
        });

    if let Some(raw) = tree_raw {
        if let Ok(tree) = serde_json::from_str::<MoveTree>(raw) {
            let base = Position::from_fen(&tree.root_fen)
                .or_else(|_| Position::from_fen(start_fen))
                .unwrap_or_else(|_| Position::start());
            let mut by_id = HashMap::new();
            for n in &tree.nodes {
                by_id.insert(n.id, n);
            }
            let mut out = Vec::new();
            let mut visited = HashSet::new();
            dfs_rust_tree(
                &by_id,
                tree.root_id,
                tree.root_id,
                base,
                &mut visited,
                &mut out,
            );
            if !out.is_empty() {
                return out;
            }
        }
        if let Ok(compact) = serde_json::from_str::<CompactMoveTreeJson>(raw) {
            let base = Position::from_fen(start_fen).unwrap_or_else(|_| Position::start());
            let mut out = Vec::new();
            let mut visited = HashSet::new();
            let root_id = compact.root_id.clone();
            dfs_compact_tree(&compact, &root_id, 0, base, &mut visited, &mut out);
            if !out.is_empty() {
                return out;
            }
        }
    }

    let mut step_moves: Vec<(Move, String)> = Vec::new();
    for tok in moves_uci.split_whitespace() {
        if let Some(mv) = Move::from_uci(tok.trim()) {
            step_moves.push((mv, String::new()));
        }
    }
    if step_moves.is_empty() {
        if let Some(raw_moves) = headers.get("X-XiangqiX-MovesData") {
            if let Ok(items) = serde_json::from_str::<Vec<CompactMoveItemJson>>(raw_moves) {
                for item in items {
                    if let Some(mv) = compact_coords_to_move(&item.from, &item.to) {
                        step_moves
                            .push((mv, item.comment.as_deref().unwrap_or("").trim().to_string()));
                    }
                }
            }
        }
    }

    let mut pos = Position::from_fen(start_fen).unwrap_or_else(|_| Position::start());
    let mut out = Vec::with_capacity(step_moves.len() + 1);
    out.push(IndexedPosRow {
        ordinal: 0,
        ply: 0,
        node_id: "root".to_string(),
        zobrist_hash: pos.zobrist_hash() as i64,
        next_uci: step_moves
            .first()
            .map(|(m, _)| m.to_uci())
            .unwrap_or_default(),
        comment: String::new(),
    });
    for (idx, (mv, comment)) in step_moves.iter().enumerate() {
        if pos.apply(*mv).is_err() {
            break;
        }
        let ply = (idx + 1) as i64;
        out.push(IndexedPosRow {
            ordinal: out.len() as i64,
            ply,
            node_id: format!("m_{ply}"),
            zobrist_hash: pos.zobrist_hash() as i64,
            next_uci: step_moves
                .get(idx + 1)
                .map(|(m, _)| m.to_uci())
                .unwrap_or_default(),
            comment: comment.clone(),
        });
    }
    out
}

pub(crate) struct NewGameRow<'a> {
    pub(crate) uuid: &'a str,
    pub(crate) revision: i64,
    pub(crate) device_id: &'a str,
    pub(crate) source: &'a str,
    pub(crate) origin: &'a str,
    pub(crate) pinned: bool,
    pub(crate) red: &'a str,
    pub(crate) black: &'a str,
    pub(crate) event: &'a str,
    pub(crate) date: &'a str,
    pub(crate) result: &'a str,
    pub(crate) start_fen: &'a str,
    pub(crate) moves_uci: &'a str,
    pub(crate) ply_count: i64,
    pub(crate) headers_json: &'a str,
    pub(crate) review_json: &'a str,
    pub(crate) tree_json: Option<&'a str>,
}

pub(crate) struct PgnColumns {
    pub(crate) red: String,
    pub(crate) black: String,
    pub(crate) event: String,
    pub(crate) date: String,
    pub(crate) result: String,
    pub(crate) start_fen: String,
    pub(crate) moves_uci: String,
    pub(crate) ply_count: i64,
    pub(crate) headers: BTreeMap<String, String>,
}

pub(crate) fn game_from_pgn(g: &Game) -> PgnColumns {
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

pub(crate) fn generate_uuid_v4(conn: &Connection) -> Result<String, String> {
    let mut b: Vec<u8> = conn
        .query_row("SELECT randomblob(16)", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if b.len() != 16 {
        return Err("randomblob(16) returned wrong length".into());
    }
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    Ok(format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]
    ))
}

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn today_pgn_date() -> String {
    let secs = now_secs();
    let days = secs / 86400;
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

pub(crate) fn parse_headers_json(raw: &str) -> BTreeMap<String, String> {
    serde_json::from_str::<BTreeMap<String, String>>(raw).unwrap_or_default()
}

pub(crate) fn headers_to_json(headers: &BTreeMap<String, String>) -> String {
    serde_json::to_string(headers).unwrap_or_else(|_| "{}".into())
}

pub(crate) fn merge_column_headers(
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

fn classify_result_wdl(result_raw: &str, entry: &mut impl WdlMut) {
    let r = result_raw.trim();
    if r == "1-0" || r.contains('红') {
        entry.add_red_win();
    } else if r == "0-1" || r.contains('黑') {
        entry.add_black_win();
    } else if r == "1/2-1/2" || r.contains('和') {
        entry.add_draw();
    }
}

trait WdlMut {
    fn add_red_win(&mut self);
    fn add_black_win(&mut self);
    fn add_draw(&mut self);
}

#[derive(Default)]
struct OpeningAgg {
    count: i64,
    red_wins: i64,
    draws: i64,
    black_wins: i64,
}

impl WdlMut for OpeningAgg {
    fn add_red_win(&mut self) {
        self.red_wins += 1;
    }
    fn add_black_win(&mut self) {
        self.black_wins += 1;
    }
    fn add_draw(&mut self) {
        self.draws += 1;
    }
}

fn row_to_summary(row: &rusqlite::Row<'_>) -> rusqlite::Result<GameSummaryRecord> {
    let headers_raw: String = row.get(17).unwrap_or_else(|_| "{}".into());
    Ok(GameSummaryRecord {
        id: row.get(0)?,
        uuid: row.get(1)?,
        revision: row.get(2)?,
        device_id: row.get(3)?,
        source: row.get(4)?,
        origin: row.get(5)?,
        pinned: row.get::<_, i64>(6)? != 0,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
        red: row.get(9)?,
        black: row.get(10)?,
        event: row.get(11)?,
        date: row.get(12)?,
        result: row.get(13)?,
        start_fen: row.get(14)?,
        moves_uci: row.get(15)?,
        ply_count: row.get(16)?,
        headers: parse_headers_json(&headers_raw),
    })
}

fn row_to_record(row: &rusqlite::Row<'_>) -> rusqlite::Result<GameRecord> {
    let headers_raw: String = row.get(17).unwrap_or_else(|_| "{}".into());
    let review_json: String = row.get(18).unwrap_or_else(|_| String::new());
    let tree_json: String = row.get(19).unwrap_or_else(|_| String::new());
    Ok(GameRecord {
        id: row.get(0)?,
        uuid: row.get(1)?,
        revision: row.get(2)?,
        device_id: row.get(3)?,
        source: row.get(4)?,
        origin: row.get(5)?,
        pinned: row.get::<_, i64>(6)? != 0,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
        red: row.get(9)?,
        black: row.get(10)?,
        event: row.get(11)?,
        date: row.get(12)?,
        result: row.get(13)?,
        start_fen: row.get(14)?,
        moves_uci: row.get(15)?,
        ply_count: row.get(16)?,
        headers: parse_headers_json(&headers_raw),
        review_json,
        tree_json,
    })
}

fn row_to_bookmark(row: &rusqlite::Row<'_>) -> rusqlite::Result<BookmarkRecord> {
    let tags_raw: String = row.get(6).unwrap_or_else(|_| "[]".into());
    let tags: Vec<String> = serde_json::from_str(&tags_raw).unwrap_or_default();
    Ok(BookmarkRecord {
        uuid: row.get(0)?,
        entity_type: row.get(1)?,
        target_ref: row.get(2)?,
        fen: row.get(3)?,
        title: row.get(4)?,
        folder: row.get(5)?,
        tags,
        note: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
        revision: row.get(10)?,
        device_id: row.get(11)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_temp_path(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("xq_storage_{tag}_{nanos}.sqlite"))
    }

    #[test]
    fn v1_migration_creates_backup_and_backfills_uuids() {
        let path = unique_temp_path("mig");
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE games (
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
                INSERT INTO games (source, origin, pinned, created_at, updated_at, red, black, event, date, result, start_fen, moves_uci, ply_count)
                VALUES ('library', 'user', 1, 1000, 1000, '甲', '乙', '旧版对局', '2026.01.01', '1-0', 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1', 'h2e2', 1);
                PRAGMA user_version = 1;
                "#,
            )
            .unwrap();
        }

        let db = StorageDb::open(&path).unwrap();
        let mut bak_os = path.as_os_str().to_os_string();
        bak_os.push(".v1.bak");
        let bak_path = PathBuf::from(bak_os);
        assert!(bak_path.exists(), "v1 backup must be created");

        let rows = db.list_games(None).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].event, "旧版对局");
        assert!(!rows[0].uuid.is_empty());
        assert!(rows[0].revision >= 1);

        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(&bak_path);
    }

    #[test]
    fn open_in_memory_stamps_sync_meta_origin() {
        let db = StorageDb::open_in_memory().unwrap();
        assert_eq!(db.origin_mark().unwrap().as_deref(), Some("xiangqix.com"));
    }

    #[test]
    fn soft_delete_hides_from_list_and_exports_tombstone() {
        let db = StorageDb::open_in_memory().unwrap();
        let rec = db
            .upsert_game(GameUpsert {
                id: None,
                uuid: None,
                source: "library".into(),
                origin: "user".into(),
                pinned: Some(false),
                red: Some("红".into()),
                black: Some("黑".into()),
                event: Some("测试".into()),
                date: None,
                result: Some("*".into()),
                start_fen: None,
                moves_uci: vec!["h2e2".into()],
                headers: None,
                review_json: None,
                tree_json: None,
            })
            .unwrap();
        let rev_before_delete = rec.revision;
        db.delete_game(rec.id).unwrap();

        assert!(db.list_games(None).unwrap().is_empty());
        assert!(db.get_game(rec.id).is_err());

        let cs = db.export_changeset(rev_before_delete).unwrap();
        assert_eq!(cs.games.len(), 1);
        assert_eq!(cs.games[0].uuid, rec.uuid);
        assert!(cs.games[0].deleted_at.is_some());
    }

    #[test]
    fn bookmarks_crud_supports_all_entity_types() {
        let db = StorageDb::open_in_memory().unwrap();
        let bm = db
            .upsert_bookmark(BookmarkUpsert {
                uuid: None,
                entity_type: "position".into(),
                target_ref: "midgame-01".into(),
                fen: Some(START_FEN.into()),
                title: Some("中炮巡河炮".into()),
                folder: Some("实战精选".into()),
                tags: Some(vec!["中炮".into(), "进攻".into()]),
                note: Some("注意退炮兑车".into()),
            })
            .unwrap();
        let all = db.list_bookmarks(Some("position")).unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(all[0].title, "中炮巡河炮");
        assert_eq!(all[0].tags, vec!["中炮", "进攻"]);

        db.delete_bookmark(&bm.uuid).unwrap();
        assert!(db.list_bookmarks(None).unwrap().is_empty());
    }

    #[test]
    fn concurrent_divergent_edits_preserve_conflict_copy() {
        let db_a = StorageDb::open_in_memory().unwrap();
        let db_b = StorageDb::open_in_memory().unwrap();

        let initial = db_a
            .upsert_game(GameUpsert {
                id: None,
                uuid: None,
                source: "library".into(),
                origin: "user".into(),
                pinned: Some(false),
                red: Some("甲".into()),
                black: Some("乙".into()),
                event: Some("名局".into()),
                date: None,
                result: Some("*".into()),
                start_fen: None,
                moves_uci: vec!["h2e2".into()],
                headers: None,
                review_json: None,
                tree_json: None,
            })
            .unwrap();

        // Sync initial game A -> B.
        let cs_init = db_a.export_changeset(0).unwrap();
        let sum_init = db_b.apply_changeset(&cs_init).unwrap();
        assert_eq!(sum_init.inserted_games, 1);

        // Diverge independently on A and B.
        let _ = db_a
            .upsert_game(GameUpsert {
                id: Some(initial.id),
                uuid: None,
                source: "library".into(),
                origin: "user".into(),
                pinned: None,
                red: None,
                black: None,
                event: Some("名局".into()),
                date: None,
                result: None,
                start_fen: None,
                moves_uci: vec!["h2e2".into(), "h9g7".into()],
                headers: None,
                review_json: None,
                tree_json: None,
            })
            .unwrap();

        let b_rec = &db_b.list_games(None).unwrap()[0];
        let _ = db_b
            .upsert_game(GameUpsert {
                id: Some(b_rec.id),
                uuid: None,
                source: "library".into(),
                origin: "user".into(),
                pinned: None,
                red: None,
                black: None,
                event: Some("名局".into()),
                date: None,
                result: None,
                start_fen: None,
                moves_uci: vec!["h2e2".into(), "c9e7".into()],
                headers: None,
                review_json: None,
                tree_json: None,
            })
            .unwrap();

        let cs_b = db_b.export_changeset(0).unwrap();
        let sum_merge = db_a.apply_changeset(&cs_b).unwrap();
        assert_eq!(sum_merge.conflicts_preserved, 1);

        let merged_games = db_a.list_games(None).unwrap();
        assert_eq!(merged_games.len(), 2);
        assert!(merged_games.iter().any(|g| g.event.contains("冲突副本")));
    }

    #[test]
    fn import_pgn_preserves_rich_move_tree_and_exports_rav() {
        let db = StorageDb::open_in_memory().unwrap();
        let rich_pgn = r#"
[Event "名手双变"]
[Red "甲"]
[Black "乙"]
[Result "1-0"]

1. h2e2 $1 {中炮 [%eval +0.35] [%cal Gh2e2]} ( 1. g0e2 ) 1... h9g7 1-0
"#;
        let ids = db.import_pgn(rich_pgn, Some("library".into())).unwrap();
        assert_eq!(ids.len(), 1);
        let rec = db.get_game(ids[0]).unwrap();
        assert!(!rec.tree_json.trim().is_empty());
        let parsed_tree: MoveTree = serde_json::from_str(&rec.tree_json).unwrap();
        assert_eq!(parsed_tree.nodes[parsed_tree.root_id].children.len(), 2);

        let exported = db.export_pgn(&ids).unwrap();
        assert!(exported.contains("( 1. g0e2 )"), "{exported}");
        assert!(exported.contains("中炮"), "{exported}");
        assert!(exported.contains("[%eval +0.35]"), "{exported}");
        assert!(exported.contains("[%cal Gh2e2]"), "{exported}");
        assert!(exported.contains("$1"), "{exported}");

        let plain_pgn = r#"
[Event "Plain"]
[Result "*"]

1. h2e2 h9g7 *
"#;
        let plain_ids = db.import_pgn(plain_pgn, Some("library".into())).unwrap();
        let plain_rec = db.get_game(plain_ids[0]).unwrap();
        assert!(plain_rec.tree_json.trim().is_empty());
    }

    #[test]
    fn zobrist_position_search_matches_exact_mirrored_trees_and_migration() {
        let path = unique_temp_path("zobrist_v3");
        {
            // Simulate a v2 DB that has rows without `game_positions`.
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                r#"
                CREATE TABLE games (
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
                    ply_count INTEGER NOT NULL DEFAULT 0,
                    headers_json TEXT NOT NULL DEFAULT '{}',
                    review_json TEXT NOT NULL DEFAULT '',
                    uuid TEXT NOT NULL DEFAULT 'u-legacy-1',
                    revision INTEGER NOT NULL DEFAULT 1,
                    deleted_at INTEGER,
                    device_id TEXT NOT NULL DEFAULT 'dev-1',
                    tree_json TEXT
                );
                INSERT INTO games (source, origin, pinned, created_at, updated_at, red, black, event, date, result, start_fen, moves_uci, ply_count)
                VALUES ('library', 'user', 0, 1000, 1000, '王', '李', 'v2迁入局', '2026.01.01', '*', 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1', 'h2e2 h9g7', 2);
                PRAGMA user_version = 2;
                "#,
            )
            .unwrap();
        }

        let db = StorageDb::open(&path).unwrap();

        // CompactMoveTree stored in tree_json (branch: 1. b2e2 ... and variation 1... b9c7).
        let compact_tree = serde_json::json!({
            "rootId": "root",
            "rootChildrenIds": ["n1"],
            "nodes": {
                "n1": {
                    "id": "n1",
                    "parentId": "root",
                    "ply": 1,
                    "from": { "row": 7, "col": 1 },
                    "to": { "row": 7, "col": 4 },
                    "comment": "左中炮",
                    "childrenIds": ["n2"]
                },
                "n2": {
                    "id": "n2",
                    "parentId": "n1",
                    "ply": 2,
                    "from": { "row": 0, "col": 1 },
                    "to": { "row": 2, "col": 2 },
                    "comment": "正马应对",
                    "childrenIds": []
                }
            }
        })
        .to_string();
        let tree_game = db
            .upsert_game(GameUpsert {
                id: None,
                uuid: None,
                source: "library".into(),
                origin: "user".into(),
                pinned: Some(false),
                red: Some("甲".into()),
                black: Some("乙".into()),
                event: Some("紧凑变例树".into()),
                date: None,
                result: Some("*".into()),
                start_fen: None,
                moves_uci: vec!["b2e2".into(), "b9c7".into()],
                headers: None,
                review_json: None,
                tree_json: Some(compact_tree),
            })
            .unwrap();

        // Query position after Red played 炮二平五 (h2e2).
        // Should match legacy v2 game EXACTLY at ply 1 (next_move_notation = "马8进7")
        // AND compact_tree game MIRRORED at ply 1 (next_move_notation = "马8进7" mirrored from "马2进3").
        let mut pos_after_h2e2 = Position::start();
        pos_after_h2e2
            .apply(Move::from_uci("h2e2").unwrap())
            .unwrap();
        let hits = db
            .search_by_position(&pos_after_h2e2.to_fen(), None, 50)
            .unwrap();
        assert_eq!(hits.len(), 2);
        assert!(!hits[0].is_mirrored);
        assert_eq!(hits[0].matched_ply, 1);
        assert_eq!(hits[0].next_move_notation.as_deref(), Some("马8进7"));
        assert_eq!(hits[0].red, "王");
        assert_eq!(hits[0].event, "v2迁入局");

        assert!(hits[1].is_mirrored);
        assert_eq!(hits[1].game_id, tree_game.id);
        assert_eq!(hits[1].matched_node_id, "n1");
        assert_eq!(hits[1].next_move_notation.as_deref(), Some("马8进7"));
        assert_eq!(hits[1].comment.as_deref(), Some("左中炮"));
        assert_eq!(hits[1].red, "甲");
        assert_eq!(hits[1].event, "紧凑变例树");

        // Soft delete hides hits immediately.
        db.delete_game(tree_game.id).unwrap();
        let after_del = db
            .search_by_position(&pos_after_h2e2.to_fen(), None, 50)
            .unwrap();
        assert_eq!(after_del.len(), 1);

        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn folder_links_and_v4_entities_stay_in_sync_on_upsert_delete_and_batch() {
        let db = StorageDb::open_in_memory().unwrap();
        db.upsert_folder("f1", "中炮研究").unwrap();
        db.upsert_folder("f2", "飞相研究").unwrap();

        let mut hdrs = BTreeMap::new();
        hdrs.insert("X-XiangqiX-Folders".into(), r#"["f1"]"#.into());
        let saved = db
            .upsert_games_batch(vec![
                GameUpsert {
                    id: None,
                    uuid: None,
                    source: "library".into(),
                    origin: "user".into(),
                    pinned: Some(false),
                    red: Some("甲".into()),
                    black: Some("乙".into()),
                    event: Some("测试1".into()),
                    date: None,
                    result: Some("1-0".into()),
                    start_fen: None,
                    moves_uci: vec!["h2e2".into(), "h9g7".into()],
                    headers: Some(hdrs),
                    review_json: None,
                    tree_json: None,
                },
                GameUpsert {
                    id: None,
                    uuid: None,
                    source: "library".into(),
                    origin: "user".into(),
                    pinned: Some(false),
                    red: Some("丙".into()),
                    black: Some("丁".into()),
                    event: Some("测试2".into()),
                    date: None,
                    result: Some("0-1".into()),
                    start_fen: None,
                    moves_uci: vec!["b2e2".into(), "b9c7".into()],
                    headers: None,
                    review_json: None,
                    tree_json: None,
                },
            ])
            .unwrap();
        assert_eq!(saved.len(), 2);

        // Pagination offset works for full list_games
        let page2 = db
            .list_games(Some(GamesListFilter {
                limit: Some(1),
                offset: Some(1),
                ..Default::default()
            }))
            .unwrap();
        assert_eq!(page2.len(), 1);

        // Opening stats filtered by folder f1 matches the linked game
        let stats_f1 = db
            .opening_stats_for_position(START_FEN, Some("f1"))
            .unwrap();
        assert_eq!(stats_f1.len(), 1);
        assert_eq!(stats_f1[0].count, 1);

        // Updating the game to move it from f1 -> f2 removes stale link to f1!
        let mut next_hdrs = BTreeMap::new();
        next_hdrs.insert("X-XiangqiX-Folders".into(), r#"["f2"]"#.into());
        db.upsert_game(GameUpsert {
            id: Some(saved[0].id),
            uuid: None,
            source: "library".into(),
            origin: "user".into(),
            pinned: None,
            red: None,
            black: None,
            event: None,
            date: None,
            result: None,
            start_fen: None,
            moves_uci: vec!["h2e2".into(), "h9g7".into()],
            headers: Some(next_hdrs),
            review_json: None,
            tree_json: None,
        })
        .unwrap();
        assert!(db
            .opening_stats_for_position(START_FEN, Some("f1"))
            .unwrap()
            .is_empty());
        assert_eq!(
            db.opening_stats_for_position(START_FEN, Some("f2"))
                .unwrap()
                .len(),
            1
        );

        // replace_folders + replace_mistake_cards handle upserts & soft deletes
        db.replace_folders(&[FolderUpsert {
            id: "f2".into(),
            name: "飞相研究改名".into(),
        }])
        .unwrap();
        let active_folders = db.list_folders().unwrap();
        assert_eq!(active_folders.len(), 1);
        assert_eq!(active_folders[0].name, "飞相研究改名");

        db.replace_mistake_cards(&[MistakeCardUpsert {
            id: "mc1".into(),
            payload_json: r#"{"id":"mc1"}"#.into(),
        }])
        .unwrap();
        assert_eq!(db.list_mistake_cards().unwrap().len(), 1);
        db.replace_mistake_cards(&[]).unwrap();
        assert!(db.list_mistake_cards().unwrap().is_empty());
    }

    #[test]
    fn schema_v6_cloud_sync_roundtrip_history_exclusion_and_no_echo() {
        use xq_sync_proto::{
            EntityType, GamePayloadV1, MutationOp, MutationResult, MutationStatus, SyncRecord,
        };

        let path = unique_temp_path("cloud_v6");
        let db = StorageDb::open(&path).unwrap();

        let ver: i64 = db
            .conn
            .query_row("PRAGMA user_version;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(ver, SCHEMA_VERSION);
        assert!(ver >= 6);

        // sync_meta CRUD
        assert_eq!(db.get_sync_meta("cloud.cursor").unwrap(), None);
        db.set_sync_meta("cloud.cursor", "42").unwrap();
        assert_eq!(
            db.get_sync_meta("cloud.cursor").unwrap().as_deref(),
            Some("42")
        );
        db.delete_sync_meta("cloud.cursor").unwrap();
        assert_eq!(db.get_sync_meta("cloud.cursor").unwrap(), None);

        // History game is excluded from cloud sync counts and mutations.
        db.upsert_game(GameUpsert {
            id: None,
            uuid: None,
            source: "history".into(),
            origin: "played".into(),
            pinned: Some(false),
            red: Some("A".into()),
            black: Some("B".into()),
            event: None,
            date: None,
            result: None,
            start_fen: None,
            moves_uci: vec!["h2e2".into()],
            headers: None,
            review_json: None,
            tree_json: None,
        })
        .unwrap();
        assert_eq!(db.cloud_count_local_library_games().unwrap(), 0);
        assert_eq!(db.cloud_count_dirty().unwrap(), 0);
        assert!(db.cloud_collect_dirty_mutations(50).unwrap().is_empty());

        // Add library game + folder + bookmark + mistake card -> 4 dirty mutations.
        let lib_game = db
            .upsert_game(GameUpsert {
                id: None,
                uuid: None,
                source: "library".into(),
                origin: "user".into(),
                pinned: Some(true),
                red: Some("许银川".into()),
                black: Some("吕钦".into()),
                event: Some("五羊杯".into()),
                date: Some("2026.11.21".into()),
                result: Some("1-0".into()),
                start_fen: None,
                moves_uci: vec!["h2e2".into(), "h9g7".into()],
                headers: None,
                review_json: None,
                tree_json: None,
            })
            .unwrap();
        let _folder = db.upsert_folder("f_sync", "中炮研究").unwrap();
        let _bm = db
            .upsert_bookmark(BookmarkUpsert {
                uuid: None,
                entity_type: "position".into(),
                target_ref: "fen_ref_1".into(),
                fen: Some(START_FEN.into()),
                title: Some("中炮开局".into()),
                folder: Some("f_sync".into()),
                tags: Some(vec!["开局".into()]),
                note: Some("常用布局".into()),
            })
            .unwrap();
        db.replace_mistake_cards(&[MistakeCardUpsert {
            id: "mc_sync_1".into(),
            payload_json: serde_json::json!({
                "id": "mc_sync_1",
                "fen": START_FEN,
                "badMoveUci": "a0a1",
                "bestMoveUci": "h2e2",
                "lossCp": 240,
                "createdAt": 1760000000000i64
            })
            .to_string(),
        }])
        .unwrap();

        assert_eq!(db.cloud_count_local_library_games().unwrap(), 1);
        assert_eq!(db.cloud_count_dirty().unwrap(), 4);

        let dirty = db.cloud_collect_dirty_mutations(10).unwrap();
        assert_eq!(dirty.len(), 4);
        let game_mut = dirty
            .iter()
            .find(|m| m.entity_type == EntityType::Game)
            .expect("game mutation present");
        assert_eq!(game_mut.entity_id, lib_game.uuid);
        assert_eq!(game_mut.op, MutationOp::Upsert);

        // Apply push results: mark all Applied -> sync_dirty drops to 0.
        let push_results: Vec<MutationResult> = dirty
            .iter()
            .enumerate()
            .map(|(i, m)| MutationResult {
                mutation_id: m.mutation_id,
                entity_type: m.entity_type,
                entity_id: m.entity_id.clone(),
                status: MutationStatus::Applied,
                server_version: Some((i + 10) as i64),
                record: None,
                conflict_record: None,
                existing_entity_id: None,
                dropped_fields: Vec::new(),
                error_code: None,
                error_detail: None,
            })
            .collect();
        let stats = db.cloud_apply_push_results(&push_results).unwrap();
        assert_eq!(stats.applied, 4);
        assert_eq!(db.cloud_count_dirty().unwrap(), 0);

        // Quota rejection records sync_error and clears sync_dirty until edited again.
        db.upsert_game(GameUpsert {
            id: Some(lib_game.id),
            uuid: None,
            source: "library".into(),
            origin: "user".into(),
            pinned: Some(true),
            red: Some("许银川".into()),
            black: Some("吕钦".into()),
            event: Some("五羊杯（修订）".into()),
            date: None,
            result: None,
            start_fen: None,
            moves_uci: vec!["h2e2".into(), "h9g7".into(), "b0c2".into()],
            headers: None,
            review_json: None,
            tree_json: None,
        })
        .unwrap();
        assert_eq!(db.cloud_count_dirty().unwrap(), 1);
        let dirty2 = db.cloud_collect_dirty_mutations(10).unwrap();
        let rej_stats = db
            .cloud_apply_push_results(&[MutationResult {
                mutation_id: dirty2[0].mutation_id,
                entity_type: EntityType::Game,
                entity_id: lib_game.uuid.clone(),
                status: MutationStatus::Rejected,
                server_version: None,
                record: None,
                conflict_record: None,
                existing_entity_id: None,
                dropped_fields: Vec::new(),
                error_code: Some("quota_exceeded".into()),
                error_detail: Some("limit reached".into()),
            }])
            .unwrap();
        assert_eq!(rej_stats.quota_rejected, 1);
        assert_eq!(db.cloud_count_dirty().unwrap(), 0);

        // Pulling a mobile game with source="study" stores it in library with origin="study" and sync_dirty=0 (no echo).
        let mobile_payload = GamePayloadV1 {
            pgn: "[Event \"手机复盘\"]\n[Red \"红方\"]\n[Black \"黑方\"]\n\n1. H2-E2 H9-G7 *"
                .into(),
            title: Some("手机复盘".into()),
            fingerprint: "abc123def456".into(),
            source: "study".into(),
            pinned: false,
            folder_ids: Vec::new(),
            tags: Vec::new(),
            created_at: 1760000001000,
            review: None,
            conflict_of: None,
            ext: Default::default(),
        };
        let pull_stats = db
            .cloud_apply_pulled_records(&[SyncRecord {
                entity_type: EntityType::Game,
                entity_id: "mob_game_1".into(),
                server_version: 21,
                schema_version: 1,
                deleted: false,
                client_updated_at: 1760000002000,
                device_id: "weapp_dev_1".into(),
                payload: Some(serde_json::to_value(mobile_payload).unwrap()),
                payload_hash: None,
                payload_bytes: 0,
                fingerprint: Some("abc123def456".into()),
            }])
            .unwrap();
        assert_eq!(pull_stats.applied, 1);
        assert_eq!(db.cloud_count_dirty().unwrap(), 0);

        let all_lib = db
            .list_games(Some(GamesListFilter {
                source: Some("library".into()),
                ..Default::default()
            }))
            .unwrap();
        let mob_rec = all_lib
            .iter()
            .find(|g| g.uuid == "mob_game_1")
            .expect("pulled mobile game present in library");
        assert_eq!(mob_rec.source, "library");
        assert_eq!(mob_rec.origin, "study");

        // Mark all dirty then clear sync state checks.
        assert!(db.cloud_mark_all_dirty().unwrap() >= 2);
        assert!(db.cloud_count_dirty().unwrap() >= 2);
        db.cloud_clear_sync_state().unwrap();
        assert!(db.cloud_count_dirty().unwrap() >= 2);

        // Keep-offline detach must zero versions without leaving pushable dirty rows.
        db.cloud_prepare_account_switch(false).unwrap();
        assert_eq!(db.cloud_count_dirty().unwrap(), 0);

        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn purge_expired_history_tombstones_only_removes_old_deleted_history() {
        let path = unique_temp_path("purge_hist_tombstones");
        let db = StorageDb::open(&path).unwrap();
        let now = 1_800_000_000_i64;
        let old_ts = now - HISTORY_TOMBSTONE_RETENTION_SECS - 10;
        let recent_ts = now - HISTORY_TOMBSTONE_RETENTION_SECS + 10;

        let insert = |uuid: &str, source: &str, deleted_at: Option<i64>| {
            db.conn
                .execute(
                    "INSERT INTO games (uuid, source, origin, start_fen, created_at, updated_at, deleted_at) VALUES (?1, ?2, 'study', ?3, ?4, ?4, ?5)",
                    params![uuid, source, START_FEN, now, deleted_at],
                )
                .unwrap();
        };

        insert("h_old_deleted", "history", Some(old_ts));
        insert("h_recent_deleted", "history", Some(recent_ts));
        insert("h_active", "history", None);
        insert("l_old_deleted", "library", Some(old_ts));
        insert("l_active", "library", None);

        let purged = db.purge_expired_history_tombstones(now).unwrap();
        assert_eq!(purged, 1);

        let remaining: Vec<String> = db
            .conn
            .prepare("SELECT uuid FROM games ORDER BY uuid ASC")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(
            remaining,
            vec!["h_active", "h_recent_deleted", "l_active", "l_old_deleted"]
        );

        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn schema_v7_creates_indexes_and_search_by_position_respects_limit() {
        let db = StorageDb::open_in_memory().unwrap();
        let ver: i64 = db
            .conn
            .query_row("PRAGMA user_version;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(ver, SCHEMA_VERSION);

        let idx_count: i64 = db
            .conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name IN ('idx_games_active_list', 'idx_game_folder_links_folder', 'idx_folders_sync_dirty', 'idx_bookmarks_sync_dirty', 'idx_mistake_cards_sync_dirty')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(idx_count, 5);

        let mut ids = Vec::new();
        for i in 0..5 {
            let rec = db
                .upsert_game(GameUpsert {
                    id: None,
                    uuid: None,
                    source: "library".into(),
                    origin: "imported".into(),
                    pinned: Some(false),
                    red: Some(format!("Red{i}")),
                    black: Some(format!("Black{i}")),
                    event: Some("Test".into()),
                    date: Some("2026-12-26".into()),
                    result: Some("*".into()),
                    start_fen: Some(START_FEN.into()),
                    moves_uci: vec!["h2e2".into()],
                    headers: Some(BTreeMap::new()),
                    review_json: None,
                    tree_json: None,
                })
                .unwrap();
            ids.push(rec.id);
        }

        let limited = db
            .search_by_position(START_FEN, Some("library"), 2)
            .unwrap();
        assert_eq!(limited.len(), 2);

        let exported = db.export_pgn(&ids).unwrap();
        assert!(exported.contains("Red0"));
        assert!(exported.contains("Red4"));
    }
}
