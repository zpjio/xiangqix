//! Local game history + library + multi-entity bookmarks + changeset sync (delegates to `xq_storage`).

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Manager, State};
pub use xq_storage::{
    BookmarkRecord, BookmarkUpsert, FolderRecord, FolderUpsert, GameRecord, GameSummaryRecord,
    GameUpsert, GamesListFilter, LocalLibraryMigratePayload, MistakeCardRecord, MistakeCardUpsert,
    OpeningMoveStatDto, PositionSearchHitDto, StorageDb, SyncApplySummary, SyncChangeset,
};

/// Cap for PGN / sync JSON import payloads (string or file).
const MAX_IMPORT_BYTES: u64 = 32 * 1024 * 1024;

fn ensure_import_text_budget(text: &str, label: &str) -> Result<(), String> {
    let len = text.len() as u64;
    if len > MAX_IMPORT_BYTES {
        return Err(format!(
            "{label}过大（{len} 字节），上限为 {} MiB",
            MAX_IMPORT_BYTES / (1024 * 1024)
        ));
    }
    Ok(())
}

fn read_import_text_file(path: &Path, label: &str) -> Result<String, String> {
    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    if meta.len() > MAX_IMPORT_BYTES {
        return Err(format!(
            "{label}过大（{} 字节），上限为 {} MiB",
            meta.len(),
            MAX_IMPORT_BYTES / (1024 * 1024)
        ));
    }
    std::fs::read_to_string(path).map_err(|e| e.to_string())
}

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

pub(crate) fn with_db<F, T>(app: &AppHandle, state: &GamesState, f: F) -> Result<T, String>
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

const MAX_GAME_FIELD_BYTES: usize = 4 * 1024 * 1024;
const MAX_GAME_MOVES_LEN: usize = 2000;
const MAX_UPSERT_BATCH_GAMES: usize = 500;
const MAX_EXPORT_PGN_IDS: usize = 5000;

fn validate_game_upsert_bounds(game: &GameUpsert) -> Result<(), String> {
    if game.moves_uci.len() > MAX_GAME_MOVES_LEN {
        return Err(format!("棋谱步数超出上限（{MAX_GAME_MOVES_LEN}）"));
    }
    if game.tree_json.as_deref().map(str::len).unwrap_or(0) > MAX_GAME_FIELD_BYTES {
        return Err("变着树数据超出安全上限（4 MiB）".to_string());
    }
    if game.review_json.as_deref().map(str::len).unwrap_or(0) > MAX_GAME_FIELD_BYTES {
        return Err("复盘报告数据超出安全上限（4 MiB）".to_string());
    }
    Ok(())
}

#[tauri::command]
pub async fn games_upsert(
    app: AppHandle,
    state: State<'_, GamesState>,
    game: GameUpsert,
) -> Result<GameRecord, String> {
    validate_game_upsert_bounds(&game)?;
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || with_db(&app, &st, |db| db.upsert_game(game)))
        .await
        .map_err(|e| format!("保存棋谱任务失败：{e}"))?
}

#[tauri::command]
pub async fn games_upsert_batch(
    app: AppHandle,
    state: State<'_, GamesState>,
    games: Vec<GameUpsert>,
) -> Result<Vec<GameRecord>, String> {
    if games.len() > MAX_UPSERT_BATCH_GAMES {
        return Err(format!(
            "单次批量保存对局数超出上限（{MAX_UPSERT_BATCH_GAMES}）"
        ));
    }
    for game in &games {
        validate_game_upsert_bounds(game)?;
    }
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        with_db(&app, &st, |db| db.upsert_games_batch(games))
    })
    .await
    .map_err(|e| format!("批量保存棋谱任务失败：{e}"))?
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
    ensure_import_text_budget(&text, "PGN 文本")?;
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
    if ids.len() > MAX_EXPORT_PGN_IDS {
        return Err(format!("单次导出棋谱数量超出上限（{MAX_EXPORT_PGN_IDS}）"));
    }
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || with_db(&app, &st, |db| db.export_pgn(&ids)))
        .await
        .map_err(|e| format!("导出 PGN 任务失败：{e}"))?
}

#[tauri::command]
pub async fn games_export_pgn_file(
    app: AppHandle,
    state: State<'_, GamesState>,
    ids: Vec<i64>,
) -> Result<Option<String>, String> {
    let st = state.inner().clone();
    let text =
        tauri::async_runtime::spawn_blocking(move || with_db(&app, &st, |db| db.export_pgn(&ids)))
            .await
            .map_err(|e| format!("导出 PGN 任务失败：{e}"))??;
    save_pgn_text_file(text).await
}

#[tauri::command]
pub async fn games_save_pgn_text(text: String) -> Result<Option<String>, String> {
    save_pgn_text_file(text).await
}

#[tauri::command]
pub async fn games_save_text_file(
    filename: String,
    content: String,
    filter_name: Option<String>,
    extensions: Option<Vec<String>>,
) -> Result<Option<String>, String> {
    let safe_name = if filename.trim().is_empty() {
        "xiangqix.txt".to_string()
    } else {
        filename.trim().to_string()
    };
    let mut dialog = rfd::AsyncFileDialog::new().set_file_name(&safe_name);
    if let (Some(name), Some(exts)) = (filter_name.as_deref(), extensions.as_ref()) {
        let ext_refs: Vec<&str> = exts
            .iter()
            .map(|e| e.trim().trim_start_matches('.'))
            .filter(|e| !e.is_empty())
            .collect();
        if !ext_refs.is_empty() {
            dialog = dialog.add_filter(name, &ext_refs);
        }
    }
    let Some(handle) = dialog.save_file().await else {
        return Ok(None);
    };
    let path = handle.path().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::write(&path, content).map_err(|e| e.to_string())?;
        Ok(Some(path.display().to_string()))
    })
    .await
    .map_err(|e| format!("写入文件失败：{e}"))?
}

#[tauri::command]
pub async fn games_save_binary_file(
    filename: String,
    base64_data: String,
    filter_name: Option<String>,
    extensions: Option<Vec<String>>,
) -> Result<Option<String>, String> {
    use base64::Engine as _;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(base64_data.trim())
        .map_err(|e| format!("解码图片数据失败：{e}"))?;
    let safe_name = if filename.trim().is_empty() {
        "xiangqix.png".to_string()
    } else {
        filename.trim().to_string()
    };
    let mut dialog = rfd::AsyncFileDialog::new().set_file_name(&safe_name);
    if let (Some(name), Some(exts)) = (filter_name.as_deref(), extensions.as_ref()) {
        let ext_refs: Vec<&str> = exts
            .iter()
            .map(|e| e.trim().trim_start_matches('.'))
            .filter(|e| !e.is_empty())
            .collect();
        if !ext_refs.is_empty() {
            dialog = dialog.add_filter(name, &ext_refs);
        }
    }
    let Some(handle) = dialog.save_file().await else {
        return Ok(None);
    };
    let path = handle.path().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
        Ok(Some(path.display().to_string()))
    })
    .await
    .map_err(|e| format!("写入文件失败：{e}"))?
}

async fn save_pgn_text_file(text: String) -> Result<Option<String>, String> {
    let picked = rfd::AsyncFileDialog::new()
        .add_filter("PGN", &["pgn"])
        .set_file_name("xiangqix.pgn")
        .save_file()
        .await;
    let Some(handle) = picked else {
        return Ok(None);
    };
    let path = handle.path().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::write(&path, text).map_err(|e| e.to_string())?;
        Ok(Some(path.display().to_string()))
    })
    .await
    .map_err(|e| format!("写入 PGN 文件失败：{e}"))?
}

#[tauri::command]
pub async fn games_import_pgn_file(
    app: AppHandle,
    state: State<'_, GamesState>,
    source: Option<String>,
) -> Result<Vec<i64>, String> {
    let picked = rfd::AsyncFileDialog::new()
        .add_filter("PGN", &["pgn", "txt"])
        .pick_file()
        .await;
    let Some(handle) = picked else {
        return Ok(Vec::new());
    };
    let path = handle.path().to_path_buf();
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let text = read_import_text_file(&path, "PGN 文件")?;
        with_db(&app, &st, |db| db.import_pgn(&text, source))
    })
    .await
    .map_err(|e| format!("导入 PGN 文件失败：{e}"))?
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
        let encoded_len = serde_json::to_vec(&changeset)
            .map(|v| v.len() as u64)
            .map_err(|e| format!("同步变更包序列化失败：{e}"))?;
        if encoded_len > MAX_IMPORT_BYTES {
            return Err(format!(
                "同步变更包过大（{encoded_len} 字节），上限为 {} MiB",
                MAX_IMPORT_BYTES / (1024 * 1024)
            ));
        }
        with_db(&app, &st, |db| db.apply_changeset(&changeset))
    })
    .await
    .map_err(|e| format!("合并同步变更包失败：{e}"))?
}

#[tauri::command]
pub async fn sync_export_changeset_file(
    app: AppHandle,
    state: State<'_, GamesState>,
    since_revision: Option<i64>,
) -> Result<Option<String>, String> {
    let st = state.inner().clone();
    let app_for_export = app.clone();
    let json = tauri::async_runtime::spawn_blocking(move || {
        let cs = with_db(&app_for_export, &st, |db| {
            db.export_changeset(since_revision.unwrap_or(0))
        })?;
        serde_json::to_string_pretty(&cs).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("生成同步变更包失败：{e}"))??;

    let picked = rfd::AsyncFileDialog::new()
        .add_filter("XiangqiX Sync JSON", &["json"])
        .set_file_name("xiangqix-sync-changeset.json")
        .save_file()
        .await;
    let Some(handle) = picked else {
        return Ok(None);
    };
    let path = handle.path().to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::write(&path, json).map_err(|e| e.to_string())?;
        Ok(Some(path.display().to_string()))
    })
    .await
    .map_err(|e| format!("保存同步变更包失败：{e}"))?
}

#[tauri::command]
pub async fn sync_import_changeset_file(
    app: AppHandle,
    state: State<'_, GamesState>,
) -> Result<Option<SyncApplySummary>, String> {
    let picked = rfd::AsyncFileDialog::new()
        .add_filter("XiangqiX Sync JSON", &["json"])
        .pick_file()
        .await;
    let Some(handle) = picked else {
        return Ok(None);
    };
    let path = handle.path().to_path_buf();
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let text = read_import_text_file(&path, "同步变更包")?;
        let cs: SyncChangeset =
            serde_json::from_str(&text).map_err(|e| format!("同步变更包格式错误：{e}"))?;
        let summary = with_db(&app, &st, |db| db.apply_changeset(&cs))?;
        Ok(Some(summary))
    })
    .await
    .map_err(|e| format!("导入同步变更包失败：{e}"))?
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

#[tauri::command]
pub async fn library_upsert_folder(
    app: AppHandle,
    state: State<'_, GamesState>,
    folder: FolderUpsert,
) -> Result<FolderRecord, String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        with_db(&app, &st, |db| db.upsert_folder(&folder.id, &folder.name))
    })
    .await
    .map_err(|e| format!("保存专题失败：{e}"))?
}

#[tauri::command]
pub async fn library_delete_folder(
    app: AppHandle,
    state: State<'_, GamesState>,
    id: String,
) -> Result<(), String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || with_db(&app, &st, |db| db.delete_folder(&id)))
        .await
        .map_err(|e| format!("删除专题失败：{e}"))?
}

#[tauri::command]
pub async fn library_replace_folders(
    app: AppHandle,
    state: State<'_, GamesState>,
    folders: Vec<FolderUpsert>,
) -> Result<(), String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        with_db(&app, &st, |db| db.replace_folders(&folders))
    })
    .await
    .map_err(|e| format!("同步专题列表失败：{e}"))?
}

#[tauri::command]
pub async fn library_replace_mistake_cards(
    app: AppHandle,
    state: State<'_, GamesState>,
    cards: Vec<MistakeCardUpsert>,
) -> Result<(), String> {
    let st = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        with_db(&app, &st, |db| db.replace_mistake_cards(&cards))
    })
    .await
    .map_err(|e| format!("同步错题本失败：{e}"))?
}
