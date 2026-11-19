//! Local game history + library + multi-entity bookmarks + changeset sync (delegates to `xq_storage`).

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Manager, State};
pub use xq_storage::{
    BookmarkRecord, BookmarkUpsert, FolderRecord, GameRecord, GameSummaryRecord, GameUpsert,
    GamesListFilter, LocalLibraryMigratePayload, MistakeCardRecord, OpeningMoveStatDto,
    PositionSearchHitDto, StorageDb, SyncApplySummary, SyncChangeset,
};

#[derive(Clone, Default)]
pub struct GamesState {
    db: Arc<Mutex<Option<StorageDb>>>,
}

fn db_path(app: &AppHandle) -> Result<PathBuf, String> {
    let data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法解析应用数据目录：{e}"))?;
    Ok(data.join("games.sqlite"))
}

fn with_db<F, T>(app: &AppHandle, state: &GamesState, f: F) -> Result<T, String>
where
    F: FnOnce(&StorageDb) -> Result<T, String>,
{
    let mut guard = state.db.lock().map_err(|e| e.to_string())?;
    if guard.is_none() {
        let path = db_path(app)?;
        *guard = Some(StorageDb::open(&path)?);
    }
    let db = guard.as_ref().ok_or("games db missing")?;
    f(db)
}

pub fn save_linked_game(
    app: &AppHandle,
    state: &GamesState,
    upsert: GameUpsert,
) -> Result<GameRecord, String> {
    with_db(app, state, |db| db.upsert_game(upsert))
}

#[tauri::command]
pub async fn games_list(
    app: AppHandle,
    state: State<'_, GamesState>,
    filter: Option<GamesListFilter>,
) -> Result<Vec<GameRecord>, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || with_db(&app, &st, |db| db.list_games(filter)))
        .await
        .map_err(|e| format!("读取棋谱列表任务失败：{e}"))?
}

#[tauri::command]
pub async fn games_get(
    app: AppHandle,
    state: State<'_, GamesState>,
    id: i64,
) -> Result<GameRecord, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || with_db(&app, &st, |db| db.get_game(id)))
        .await
        .map_err(|e| format!("读取棋谱任务失败：{e}"))?
}

#[tauri::command]
pub async fn games_upsert(
    app: AppHandle,
    state: State<'_, GamesState>,
    game: GameUpsert,
) -> Result<GameRecord, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || with_db(&app, &st, |db| db.upsert_game(game)))
        .await
        .map_err(|e| format!("保存棋谱任务失败：{e}"))?
}

#[tauri::command]
pub async fn games_delete(
    app: AppHandle,
    state: State<'_, GamesState>,
    id: i64,
) -> Result<(), String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || with_db(&app, &st, |db| db.delete_game(id)))
        .await
        .map_err(|e| format!("删除棋谱任务失败：{e}"))?
}

#[tauri::command]
pub async fn games_set_pinned(
    app: AppHandle,
    state: State<'_, GamesState>,
    id: i64,
    pinned: bool,
) -> Result<GameRecord, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        with_db(&app, &st, |db| db.set_game_pinned(id, pinned))
    })
    .await
    .map_err(|e| format!("收藏状态更新失败：{e}"))?
}

#[tauri::command]
pub async fn games_import_pgn(
    app: AppHandle,
    state: State<'_, GamesState>,
    text: String,
    source: Option<String>,
) -> Result<Vec<i64>, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        with_db(&app, &st, |db| db.import_pgn(&text, source))
    })
    .await
    .map_err(|e| format!("导入 PGN 任务失败：{e}"))?
}

#[tauri::command]
pub async fn games_export_pgn(
    app: AppHandle,
    state: State<'_, GamesState>,
    ids: Vec<i64>,
) -> Result<String, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || with_db(&app, &st, |db| db.export_pgn(&ids)))
        .await
        .map_err(|e| format!("导出 PGN 任务失败：{e}"))?
}

#[tauri::command]
pub fn games_export_pgn_file(
    app: AppHandle,
    state: State<'_, GamesState>,
    ids: Vec<i64>,
) -> Result<Option<String>, String> {
    let text = with_db(&app, &state, |db| db.export_pgn(&ids))?;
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
    with_db(&app, &state, |db| db.import_pgn(&text, source))
}

#[tauri::command]
pub async fn bookmarks_list(
    app: AppHandle,
    state: State<'_, GamesState>,
    entity_type: Option<String>,
) -> Result<Vec<BookmarkRecord>, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        with_db(&app, &st, |db| db.list_bookmarks(entity_type.as_deref()))
    })
    .await
    .map_err(|e| format!("读取收藏列表失败：{e}"))?
}

#[tauri::command]
pub async fn bookmarks_upsert(
    app: AppHandle,
    state: State<'_, GamesState>,
    bookmark: BookmarkUpsert,
) -> Result<BookmarkRecord, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        with_db(&app, &st, |db| db.upsert_bookmark(bookmark))
    })
    .await
    .map_err(|e| format!("保存收藏条目失败：{e}"))?
}

#[tauri::command]
pub async fn bookmarks_delete(
    app: AppHandle,
    state: State<'_, GamesState>,
    uuid: String,
) -> Result<(), String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || with_db(&app, &st, |db| db.delete_bookmark(&uuid)))
        .await
        .map_err(|e| format!("删除收藏条目失败：{e}"))?
}

#[tauri::command]
pub async fn sync_export_changeset(
    app: AppHandle,
    state: State<'_, GamesState>,
    since_revision: Option<i64>,
) -> Result<SyncChangeset, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        with_db(&app, &st, |db| {
            db.export_changeset(since_revision.unwrap_or(0))
        })
    })
    .await
    .map_err(|e| format!("导出同步变更包失败：{e}"))?
}

#[tauri::command]
pub async fn sync_apply_changeset(
    app: AppHandle,
    state: State<'_, GamesState>,
    changeset: SyncChangeset,
) -> Result<SyncApplySummary, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        with_db(&app, &st, |db| db.apply_changeset(&changeset))
    })
    .await
    .map_err(|e| format!("合并同步变更包失败：{e}"))?
}

#[tauri::command]
pub fn sync_export_changeset_file(
    app: AppHandle,
    state: State<'_, GamesState>,
    since_revision: Option<i64>,
) -> Result<Option<String>, String> {
    let cs = with_db(&app, &state, |db| {
        db.export_changeset(since_revision.unwrap_or(0))
    })?;
    let json = serde_json::to_string_pretty(&cs).map_err(|e| e.to_string())?;
    let picked = rfd::FileDialog::new()
        .add_filter("XiangqiX Sync JSON", &["json"])
        .set_file_name("xiangqix-sync-changeset.json")
        .save_file();
    let Some(path) = picked else {
        return Ok(None);
    };
    std::fs::write(&path, json).map_err(|e| e.to_string())?;
    Ok(Some(path.display().to_string()))
}

#[tauri::command]
pub fn sync_import_changeset_file(
    app: AppHandle,
    state: State<'_, GamesState>,
) -> Result<Option<SyncApplySummary>, String> {
    let picked = rfd::FileDialog::new()
        .add_filter("XiangqiX Sync JSON", &["json"])
        .pick_file();
    let Some(path) = picked else {
        return Ok(None);
    };
    let text = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let cs: SyncChangeset =
        serde_json::from_str(&text).map_err(|e| format!("同步变更包格式错误：{e}"))?;
    let summary = with_db(&app, &state, |db| db.apply_changeset(&cs))?;
    Ok(Some(summary))
}

#[tauri::command]
pub async fn games_search_position(
    app: AppHandle,
    state: State<'_, GamesState>,
    fen: String,
    source: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<PositionSearchHitDto>, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        with_db(&app, &st, |db| {
            db.search_by_position(&fen, source.as_deref(), limit.unwrap_or(200))
        })
    })
    .await
    .map_err(|e| format!("局面索引检索任务失败：{e}"))?
}

#[tauri::command]
pub async fn games_list_summaries(
    app: AppHandle,
    state: State<'_, GamesState>,
    filter: Option<GamesListFilter>,
) -> Result<Vec<GameSummaryRecord>, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        with_db(&app, &st, |db| db.list_game_summaries(filter))
    })
    .await
    .map_err(|e| format!("读取棋谱摘要列表失败：{e}"))?
}

#[tauri::command]
pub async fn games_opening_stats(
    app: AppHandle,
    state: State<'_, GamesState>,
    fen: String,
    folder_id: Option<String>,
) -> Result<Vec<OpeningMoveStatDto>, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        with_db(&app, &st, |db| {
            db.opening_stats_for_position(&fen, folder_id.as_deref())
        })
    })
    .await
    .map_err(|e| format!("私人开局统计查询失败：{e}"))?
}

#[tauri::command]
pub async fn library_migrate_local_cache(
    app: AppHandle,
    state: State<'_, GamesState>,
    payload: LocalLibraryMigratePayload,
) -> Result<(), String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        with_db(&app, &st, |db| db.migrate_local_library_cache(&payload))
    })
    .await
    .map_err(|e| format!("本地棋谱缓存迁移失败：{e}"))?
}

#[tauri::command]
pub async fn library_list_folders(
    app: AppHandle,
    state: State<'_, GamesState>,
) -> Result<Vec<FolderRecord>, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || with_db(&app, &st, |db| db.list_folders()))
        .await
        .map_err(|e| format!("读取文件夹失败：{e}"))?
}

#[tauri::command]
pub async fn library_list_mistake_cards(
    app: AppHandle,
    state: State<'_, GamesState>,
) -> Result<Vec<MistakeCardRecord>, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || with_db(&app, &st, |db| db.list_mistake_cards()))
        .await
        .map_err(|e| format!("读取错题本失败：{e}"))?
}
