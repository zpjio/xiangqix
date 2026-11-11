mod engine_cmd;

use engine_cmd::{engine_analyze, engine_start, engine_status, engine_stop, EngineState};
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
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
