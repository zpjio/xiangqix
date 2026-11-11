mod connect_cmd;
mod engine_cmd;

use connect_cmd::{
    connect_calibrate, connect_poll, connect_select_scheme, connect_start, connect_stop,
    ConnectState,
};
use engine_cmd::{
    cloud_query, engine_analyze, engine_analyze_stream, engine_get_config, engine_options,
    engine_pick_binary, engine_pick_eval_file, engine_set_config, engine_set_option, engine_start,
    engine_status, engine_stop, parity_thinktype_help, pgn_export, pgn_parse, rules_apply_move,
    rules_legal_moves, rules_replay, rules_start_fen, EngineState,
};
use std::sync::Arc;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(Arc::new(EngineState::default()))
        .manage(ConnectState::default())
        .invoke_handler(tauri::generate_handler![
            engine_status,
            engine_start,
            engine_analyze,
            engine_analyze_stream,
            engine_options,
            engine_set_option,
            engine_get_config,
            engine_set_config,
            engine_pick_binary,
            engine_pick_eval_file,
            engine_stop,
            rules_start_fen,
            rules_legal_moves,
            rules_apply_move,
            rules_replay,
            pgn_parse,
            pgn_export,
            cloud_query,
            parity_thinktype_help,
            connect_select_scheme,
            connect_calibrate,
            connect_start,
            connect_stop,
            connect_poll,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
