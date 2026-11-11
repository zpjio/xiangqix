mod engine_cmd;

use engine_cmd::{
    cloud_query, engine_analyze, engine_analyze_stream, engine_options, engine_set_option,
    engine_start, engine_status, engine_stop, parity_thinktype_help, pgn_export, pgn_parse,
    rules_apply_move, rules_legal_moves, rules_replay, rules_start_fen, EngineState,
};
use std::sync::Arc;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(Arc::new(EngineState::default()))
        .invoke_handler(tauri::generate_handler![
            engine_status,
            engine_start,
            engine_analyze,
            engine_analyze_stream,
            engine_options,
            engine_set_option,
            engine_stop,
            rules_start_fen,
            rules_legal_moves,
            rules_apply_move,
            rules_replay,
            pgn_parse,
            pgn_export,
            cloud_query,
            parity_thinktype_help,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
