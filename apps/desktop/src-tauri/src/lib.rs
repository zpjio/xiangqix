mod app_update;
mod connect_cmd;
mod engine_cmd;
mod engine_install;
mod games_cmd;

use app_update::{app_check_update, app_get_version, app_open_url, app_product_links};
use connect_cmd::{
    connect_arm_pick_dual_origin, connect_arm_pick_origin, connect_arm_pick_window,
    connect_attach_window, connect_auto_detect, connect_auto_setup, connect_calibrate,
    connect_cancel_pick, connect_capture_mode, connect_classify_board_image,
    connect_classify_image, connect_delete_user_scheme, connect_detect_targets,
    connect_export_scheme_zip, connect_get_capabilities, connect_import_scheme_zip,
    connect_list_platforms, connect_list_schemes, connect_list_user_schemes, connect_list_windows,
    connect_pick_and_classify_board_image, connect_pick_board_image, connect_play_move,
    connect_poll, connect_poll_pick, connect_preview_frame, connect_preview_frame_bytes,
    connect_sample_templates, connect_save_user_scheme, connect_scheme_health,
    connect_schemes_root, connect_select_scheme, connect_set_click_interval, connect_set_lock_size,
    connect_set_mintime, connect_set_move_gesture, connect_set_side, connect_set_stable_frames,
    connect_set_wait_animate, connect_start, connect_stop, connect_subscribe_events,
    connect_user_schemes_root, ConnectState,
};
use engine_cmd::{
    cloud_query, engine_analyze, engine_analyze_channel, engine_analyze_stream, engine_get_config,
    engine_review_game_channel,
    engine_get_secondary_config, engine_new_game, engine_options, engine_pick_binary,
    engine_pick_eval_file, engine_secondary_analyze_channel, engine_secondary_analyze_stream,
    engine_secondary_set_option, engine_secondary_start, engine_secondary_stop, engine_set_config,
    engine_set_option, engine_set_resource_budget, engine_set_secondary_config,
    engine_set_secondary_program, engine_start, engine_status, engine_stop, parity_thinktype_help,
    pgn_export, pgn_parse, rules_apply_move, rules_legal_moves, rules_replay, rules_replay_all,
    rules_start_fen, rules_tactical_threats, EngineState,
};
use engine_install::{
    engine_install_recommended, engine_install_status, engine_open_pikafish_page,
};
use games_cmd::{
    bookmarks_delete, bookmarks_list, bookmarks_upsert, games_delete, games_export_pgn,
    games_export_pgn_file, games_get, games_import_pgn, games_import_pgn_file, games_list,
    games_list_summaries, games_opening_stats, games_save_pgn_text, games_search_position,
    games_set_pinned, games_upsert, library_list_folders, library_list_mistake_cards,
    library_migrate_local_cache,
    sync_apply_changeset, sync_export_changeset, sync_export_changeset_file,
    sync_import_changeset_file, GamesState,
};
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(Arc::new(EngineState::default()))
        .manage(ConnectState::default())
        .manage(GamesState::default())
        .setup(|app| {
            apply_window_icons(app.handle());
            let engine_for_panic = Arc::clone(app.state::<Arc<EngineState>>().inner());
            let prev_hook = std::panic::take_hook();
            std::panic::set_hook(Box::new(move |info| {
                engine_for_panic.shutdown_all();
                prev_hook(info);
            }));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_get_version,
            app_product_links,
            app_open_url,
            app_check_update,
            engine_status,
            engine_start,
            engine_analyze,
            engine_analyze_stream,
            engine_analyze_channel,
            engine_review_game_channel,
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
            engine_install_recommended,
            engine_open_pikafish_page,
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
            games_delete,
            games_set_pinned,
            games_search_position,
            games_list_summaries,
            games_opening_stats,
            library_migrate_local_cache,
            library_list_folders,
            library_list_mistake_cards,
            games_import_pgn,
            games_import_pgn_file,
            games_export_pgn,
            games_export_pgn_file,
            games_save_pgn_text,
            bookmarks_list,
            bookmarks_upsert,
            bookmarks_delete,
            sync_export_changeset,
            sync_apply_changeset,
            sync_export_changeset_file,
            sync_import_changeset_file,
            connect_get_capabilities,
            connect_list_platforms,
            connect_list_windows,
            connect_list_schemes,
            connect_list_user_schemes,
            connect_attach_window,
            connect_auto_detect,
            connect_auto_setup,
            connect_detect_targets,
            connect_arm_pick_window,
            connect_arm_pick_origin,
            connect_arm_pick_dual_origin,
            connect_cancel_pick,
            connect_poll_pick,
            connect_select_scheme,
            connect_calibrate,
            connect_start,
            connect_stop,
            connect_subscribe_events,
            connect_poll,
            connect_play_move,
            connect_set_click_interval,
            connect_set_side,
            connect_set_mintime,
            connect_set_wait_animate,
            connect_set_stable_frames,
            connect_set_lock_size,
            connect_set_move_gesture,
            connect_sample_templates,
            connect_save_user_scheme,
            connect_delete_user_scheme,
            connect_scheme_health,
            connect_export_scheme_zip,
            connect_import_scheme_zip,
            connect_preview_frame,
            connect_preview_frame_bytes,
            connect_capture_mode,
            connect_schemes_root,
            connect_user_schemes_root,
            connect_pick_board_image,
            connect_classify_image,
            connect_classify_board_image,
            connect_pick_and_classify_board_image,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| match event {
            RunEvent::Ready => apply_window_icons(app_handle),
            RunEvent::Exit => app_handle.state::<Arc<EngineState>>().shutdown_all(),
            _ => {}
        });
}
