mod app_update;
mod asset_catalog;
pub mod asset_keys;
mod cloud_sync;
mod coach_broadcast;
mod coach_cmd;
mod download;
mod engine_cmd;
mod engine_install;
mod engine_net;
mod entitlement_guard;
mod games_cmd;
mod link;
#[cfg(target_os = "macos")]
mod macos_menu;
mod model_install;
mod oss_proxy;
mod window_state;

use app_update::{
    app_check_update, app_download_and_install_update, app_download_update,
    app_download_update_bundle, app_get_version, app_install_staged_update, app_install_update,
    app_open_url, app_product_links, PendingAppUpdateState,
};
use asset_catalog::{
    asset_catalog_activate, asset_catalog_install, asset_catalog_list, asset_catalog_uninstall,
};
use cloud_sync::{
    cloud_billing_create_order, cloud_billing_fetch_qrcode, cloud_billing_get_order,
    cloud_billing_list_skus, cloud_billing_mark_paid, cloud_cancel_pending_auth, cloud_coach_quota,
    cloud_complete_pending_auth, cloud_create_share_snapshot, cloud_delete_account,
    cloud_device_evict_login, cloud_download_content_pack, cloud_email_bind, cloud_email_send,
    cloud_email_verify, cloud_fetch_meta, cloud_get_status, cloud_list_content_packs,
    cloud_list_devices, cloud_logout, cloud_messages_delete, cloud_messages_list,
    cloud_messages_mark_read, cloud_messages_unread_count, cloud_qr_create, cloud_qr_poll,
    cloud_redeem_code, cloud_refresh_entitlements, cloud_revoke_device,
    cloud_submit_vision_feedback, cloud_sync_now, CloudSyncState,
};
use coach_cmd::{
    coach_broadcast_narrate_move, coach_broadcast_set_config, coach_broadcast_status,
    coach_broadcast_stop, coach_broadcast_test, coach_build_position_evidence,
    coach_cancel_request, coach_clear_api_key, coach_explain_game_review, coach_explain_position,
    coach_get_config, coach_list_models, coach_mcp_set_enabled, coach_mcp_status, coach_set_config,
    coach_test_connection, coach_update_live_context, CoachState,
};
use engine_cmd::{
    cloud_query, engine_analyze, engine_analyze_channel, engine_analyze_stream,
    engine_explain_position, engine_get_config, engine_get_secondary_config,
    engine_identify_opening, engine_load_xqpack, engine_new_game, engine_options,
    engine_pick_binary, engine_pick_eval_file, engine_probe_book, engine_review_game_channel,
    engine_review_move, engine_secondary_analyze_channel, engine_secondary_analyze_stream,
    engine_secondary_set_option, engine_secondary_start, engine_secondary_stop, engine_set_config,
    engine_set_option, engine_set_resource_budget, engine_set_secondary_config,
    engine_set_secondary_program, engine_start, engine_status, engine_stop, engine_use_builtin,
    parity_thinktype_help, pgn_export, pgn_parse, rules_apply_move, rules_legal_moves,
    rules_replay, rules_replay_all, rules_start_fen, rules_tactical_threats, EngineState,
};
use engine_install::{engine_import_archive, engine_install_status, engine_open_guide_page};
use games_cmd::{
    bookmarks_delete, bookmarks_list, bookmarks_upsert, games_delete, games_export_pgn,
    games_export_pgn_file, games_get, games_import_pgn, games_import_pgn_file, games_list,
    games_list_summaries, games_opening_stats, games_save_binary_file, games_save_pgn_text,
    games_save_text_file, games_search_position, games_set_pinned, games_upsert,
    games_upsert_batch, library_delete_folder, library_list_folders, library_list_mistake_cards,
    library_migrate_local_cache, library_replace_folders, library_replace_mistake_cards,
    library_upsert_folder, sync_apply_changeset, sync_export_changeset, sync_export_changeset_file,
    sync_import_changeset_file, GamesState,
};
use link::commands::{
    link_accept_autoplay_risk, link_access, link_activate_target_window, link_build_book_from_pgn,
    link_capture_templates_from_fen, link_confirm_autoplay_session, link_correct_preview_squares,
    link_delete_profile, link_export_dataset, link_export_profile_zip, link_get_config,
    link_get_risk_notice, link_import_profile_zip, link_list_books, link_list_profiles,
    link_list_targets, link_open_permission_settings, link_pause, link_permissions_status,
    link_pick_board_image, link_preview_target, link_recent_diagnostics, link_recognize_image,
    link_relaunch_app, link_release_preview_camera, link_resume, link_resync_fen,
    link_resync_vision, link_save_profile, link_set_config, link_set_mode, link_set_orientation,
    link_set_preview_enabled, link_start, link_status, link_stop, link_sync_our_turn,
};
use link::LinkState;
use model_install::{model_install, model_list_catalog, model_set_active, model_uninstall};
use std::sync::Arc;
use tauri::{image::Image, AppHandle, Manager, RunEvent};

/// Apply the brand window icon (macOS Dock / Windows taskbar / Linux launcher).
/// Packaged installs also ship `bundle.icon` (ico / icns / png) via tauri.conf.
fn apply_window_icons(app: &AppHandle) {
    let icon = match Image::from_bytes(include_bytes!("../icons/icon.png")).or_else(|err| {
        eprintln!("decode icon.png failed: {err}; trying 128x128");
        Image::from_bytes(include_bytes!("../icons/128x128.png"))
    }) {
        Ok(icon) => icon,
        Err(err) => {
            eprintln!("decode window icon failed: {err}");
            return;
        }
    };
    for (label, window) in app.webview_windows() {
        if let Err(err) = window.set_icon(icon.clone()) {
            eprintln!("set_icon({label}) failed: {err}");
        }
    }
}

#[tauri::command]
fn window_set_link_mini_mode(
    app: tauri::AppHandle,
    enabled: bool,
    show_board: Option<bool>,
) -> Result<bool, String> {
    window_state::set_link_mini_mode(&app, enabled, show_board.unwrap_or(false))
}

#[tauri::command]
fn window_set_always_on_top(app: tauri::AppHandle, enabled: bool) -> Result<bool, String> {
    window_state::set_window_always_on_top(&app, enabled)
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(Arc::new(EngineState::default()))
        .manage(LinkState::default())
        .manage(GamesState::default())
        .manage(CloudSyncState::default())
        .manage(CoachState::default())
        .manage(PendingAppUpdateState::default())
        .manage(window_state::WindowStateStore::default())
        .setup(|app| {
            #[cfg(target_os = "macos")]
            macos_menu::install_macos_menu(app)?;
            apply_window_icons(app.handle());
            window_state::restore_main_window(app.handle());
            let engine_arc = Arc::clone(app.state::<Arc<EngineState>>().inner());
            engine_arc.set_app_handle(app.handle().clone());
            match engine_net::resolve_builtin_eval_file(app.handle()) {
                Ok(path) => {
                    *engine_arc
                        .builtin_eval_file
                        .lock()
                        .map_err(|e| e.to_string())? = Some(path);
                    *engine_arc
                        .builtin_eval_error
                        .lock()
                        .map_err(|e| e.to_string())? = None;
                }
                Err(err) => {
                    eprintln!("xiangqix builtin net: {err}");
                    *engine_arc
                        .builtin_eval_file
                        .lock()
                        .map_err(|e| e.to_string())? = None;
                    *engine_arc
                        .builtin_eval_error
                        .lock()
                        .map_err(|e| e.to_string())? = Some(err);
                }
            }
            match engine_net::resolve_builtin_book_file(app.handle()) {
                Ok(path) => {
                    let loaded = if engine_net::is_xqpack_path(&path) {
                        std::fs::read(&path)
                            .map_err(|e| format!("读取内置加密开局库失败：{e}"))
                            .and_then(|bytes| {
                                let hdr = xiangqix_engine::inspect_pack_header(&bytes)?;
                                let key =
                                    asset_keys::resolve_pack_key(Some(app.handle()), hdr.key_id)?;
                                xiangqix_engine::OpeningBook::from_xqpack_bytes(&bytes, &key)
                            })
                    } else {
                        xiangqix_engine::OpeningBook::load_from_file(&path)
                    };
                    match loaded {
                        Ok(book) => {
                            let entries = book.len_entries();
                            *engine_arc
                                .builtin_book_file
                                .lock()
                                .map_err(|e| e.to_string())? = Some(path.clone());
                            *engine_arc.builtin_book.lock().map_err(|e| e.to_string())? =
                                Some(Arc::new(book));
                            eprintln!(
                                "xiangqix builtin book: {} ({entries} entries)",
                                path.display()
                            );
                        }
                        Err(err) => {
                            eprintln!("xiangqix builtin book load failed: {err}");
                        }
                    }
                }
                Err(err) => {
                    eprintln!("xiangqix builtin book: {err}");
                }
            }
            if let Some(pack_path) = engine_net::resolve_builtin_tablebase_pack(app.handle()) {
                eprintln!("xiangqix builtin tablebase pack: {}", pack_path.display());
                let shards = engine_net::manifest()
                    .ok()
                    .and_then(|m| m.tablebase_unique_shards)
                    .unwrap_or(1);
                *engine_arc
                    .builtin_tb_dir
                    .lock()
                    .map_err(|e| e.to_string())? = Some(pack_path);
                *engine_arc
                    .builtin_tb_shards
                    .lock()
                    .map_err(|e| e.to_string())? = shards;
            } else {
                match engine_net::resolve_builtin_tablebase_dir(app.handle()) {
                    Ok((dir, count)) => {
                        eprintln!(
                            "xiangqix builtin tablebase: {} ({count} shards)",
                            dir.display()
                        );
                        *engine_arc
                            .builtin_tb_dir
                            .lock()
                            .map_err(|e| e.to_string())? = Some(dir);
                        *engine_arc
                            .builtin_tb_shards
                            .lock()
                            .map_err(|e| e.to_string())? = count;
                    }
                    Err(err) => {
                        eprintln!("xiangqix builtin tablebase: {err}");
                    }
                }
            }
            asset_catalog::apply_active_overrides_on_startup(app.handle(), &engine_arc);
            asset_catalog::spawn_background_tablebase_ensure(
                app.handle().clone(),
                Arc::clone(&engine_arc),
            );
            model_install::spawn_background_vision_models_ensure(
                app.handle().clone(),
                app.state::<LinkState>().inner().clone(),
            );
            app.state::<CoachState>().maybe_autostart_mcp(app.handle());
            let engine_for_panic = Arc::clone(&engine_arc);
            let link_for_panic = app.state::<LinkState>().inner().clone();
            let coach_for_panic = app.state::<CoachState>().inner().clone();
            let panic_log_path = app.path().app_data_dir().ok().map(|d| d.join("panic.log"));
            let prev_hook = std::panic::take_hook();
            std::panic::set_hook(Box::new(move |info| {
                if let Some(ref path) = panic_log_path {
                    if let Some(parent) = path.parent() {
                        let _ = std::fs::create_dir_all(parent);
                    }
                    const MAX_PANIC_LOG_BYTES: u64 = 1024 * 1024;
                    if std::fs::metadata(path)
                        .map(|m| m.len() >= MAX_PANIC_LOG_BYTES)
                        .unwrap_or(false)
                    {
                        let rotated = path.with_extension("log.old");
                        let _ = std::fs::rename(path, rotated);
                    }
                    if let Ok(mut file) = std::fs::OpenOptions::new()
                        .create(true)
                        .append(true)
                        .open(path)
                    {
                        use std::io::Write as _;
                        let ts = std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .map(|d| d.as_secs())
                            .unwrap_or(0);
                        let thread_name = std::thread::current()
                            .name()
                            .unwrap_or("<unnamed>")
                            .to_string();
                        let bt = std::backtrace::Backtrace::force_capture();
                        let _ = writeln!(
                            file,
                            "=== panic ts={ts} thread={thread_name} ===\n{info}\n{bt}\n"
                        );
                    }
                }
                coach_for_panic.shutdown();
                link_for_panic.shutdown();
                engine_for_panic.shutdown_all();
                prev_hook(info);
            }));
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Moved(_) => {
                    let store = window
                        .app_handle()
                        .state::<window_state::WindowStateStore>();
                    window_state::record_window_geometry(window, store.inner());
                }
                tauri::WindowEvent::CloseRequested { .. } => {
                    let app = window.app_handle();
                    let store = app.state::<window_state::WindowStateStore>();
                    window_state::record_window_geometry(window, store.inner());
                    window_state::save_window_state(app);
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            app_get_version,
            app_product_links,
            app_open_url,
            app_check_update,
            app_download_update,
            app_install_update,
            app_download_update_bundle,
            app_install_staged_update,
            app_download_and_install_update,
            engine_status,
            engine_start,
            engine_use_builtin,
            engine_analyze,
            engine_analyze_stream,
            engine_analyze_channel,
            engine_review_game_channel,
            engine_explain_position,
            engine_identify_opening,
            engine_load_xqpack,
            engine_probe_book,
            engine_review_move,
            engine_options,
            engine_set_option,
            engine_get_config,
            engine_set_config,
            engine_get_secondary_config,
            engine_set_secondary_config,
            engine_set_resource_budget,
            engine_pick_binary,
            engine_pick_eval_file,
            engine_install_status,
            engine_import_archive,
            engine_open_guide_page,
            engine_stop,
            engine_new_game,
            engine_set_secondary_program,
            engine_secondary_start,
            engine_secondary_set_option,
            engine_secondary_analyze_stream,
            engine_secondary_analyze_channel,
            engine_secondary_stop,
            rules_start_fen,
            rules_legal_moves,
            rules_apply_move,
            rules_replay,
            rules_replay_all,
            rules_tactical_threats,
            pgn_parse,
            pgn_export,
            cloud_query,
            parity_thinktype_help,
            games_list,
            games_get,
            games_upsert,
            games_upsert_batch,
            games_delete,
            games_set_pinned,
            games_search_position,
            games_list_summaries,
            games_opening_stats,
            library_migrate_local_cache,
            library_list_folders,
            library_list_mistake_cards,
            library_upsert_folder,
            library_delete_folder,
            library_replace_folders,
            library_replace_mistake_cards,
            games_import_pgn,
            games_import_pgn_file,
            games_export_pgn,
            games_export_pgn_file,
            games_save_pgn_text,
            games_save_text_file,
            games_save_binary_file,
            bookmarks_list,
            bookmarks_upsert,
            bookmarks_delete,
            sync_export_changeset,
            sync_apply_changeset,
            sync_export_changeset_file,
            sync_import_changeset_file,
            link_list_targets,
            link_preview_target,
            link_release_preview_camera,
            link_activate_target_window,
            link_correct_preview_squares,
            link_start,
            link_stop,
            window_set_link_mini_mode,
            window_set_always_on_top,
            link_pause,
            link_resume,
            link_set_mode,
            link_access,
            link_get_risk_notice,
            link_accept_autoplay_risk,
            link_confirm_autoplay_session,
            link_resync_fen,
            link_resync_vision,
            link_set_orientation,
            link_set_preview_enabled,
            link_sync_our_turn,
            link_get_config,
            link_set_config,
            link_status,
            link_permissions_status,
            link_recent_diagnostics,
            link_open_permission_settings,
            link_relaunch_app,
            link_list_profiles,
            link_save_profile,
            link_delete_profile,
            link_export_profile_zip,
            link_import_profile_zip,
            link_capture_templates_from_fen,
            link_pick_board_image,
            link_recognize_image,
            link_export_dataset,
            link_list_books,
            link_build_book_from_pgn,
            model_list_catalog,
            model_install,
            model_uninstall,
            model_set_active,
            asset_catalog_list,
            asset_catalog_install,
            asset_catalog_uninstall,
            asset_catalog_activate,
            cloud_get_status,
            cloud_fetch_meta,
            cloud_qr_create,
            cloud_qr_poll,
            cloud_complete_pending_auth,
            cloud_cancel_pending_auth,
            cloud_email_send,
            cloud_email_verify,
            cloud_device_evict_login,
            cloud_email_bind,
            cloud_delete_account,
            cloud_sync_now,
            cloud_refresh_entitlements,
            cloud_list_devices,
            cloud_revoke_device,
            cloud_redeem_code,
            cloud_billing_list_skus,
            cloud_billing_create_order,
            cloud_billing_mark_paid,
            cloud_billing_get_order,
            cloud_billing_fetch_qrcode,
            cloud_messages_list,
            cloud_messages_unread_count,
            cloud_messages_mark_read,
            cloud_messages_delete,
            cloud_logout,
            cloud_list_content_packs,
            cloud_download_content_pack,
            cloud_submit_vision_feedback,
            cloud_create_share_snapshot,
            cloud_coach_quota,
            coach_get_config,
            coach_set_config,
            coach_clear_api_key,
            coach_update_live_context,
            coach_build_position_evidence,
            coach_explain_position,
            coach_explain_game_review,
            coach_cancel_request,
            coach_test_connection,
            coach_list_models,
            coach_mcp_status,
            coach_mcp_set_enabled,
            coach_broadcast_set_config,
            coach_broadcast_status,
            coach_broadcast_test,
            coach_broadcast_narrate_move,
            coach_broadcast_stop,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| match event {
            RunEvent::Ready => apply_window_icons(app_handle),
            RunEvent::Exit => {
                window_state::save_window_state(app_handle);
                app_handle.state::<CoachState>().shutdown();
                app_handle.state::<LinkState>().shutdown();
                app_handle.state::<Arc<EngineState>>().shutdown_all();
            }
            _ => {}
        });
}
