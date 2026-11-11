mod engine_cmd;

use engine_cmd::{
    cloud_query, engine_analyze, engine_start, engine_status, engine_stop, parity_thinktype_help,
    pgn_export, pgn_parse, rules_apply_move, rules_legal_moves, rules_start_fen, EngineState,
};
use std::sync::Mutex;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(EngineState {
            host: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![
            engine_status,
            engine_start,
            engine_analyze,
            engine_stop,
            rules_start_fen,
            rules_legal_moves,
            rules_apply_move,
            pgn_parse,
            pgn_export,
            cloud_query,
            parity_thinktype_help,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
