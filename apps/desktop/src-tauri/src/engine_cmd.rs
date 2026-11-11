use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::State;
use xq_uci_host_desktop::{engine_dir, resolve_default_engine, EngineConfig, EngineHost};
use xq_uci_wire::Score;

pub struct EngineState {
    pub host: Mutex<Option<EngineHost>>,
}

#[derive(Clone, Serialize)]
pub struct AnalysisLineDto {
    pub multipv: u32,
    pub depth: u32,
    pub score_cp: i32,
    pub nodes: u64,
    pub pv: String,
    pub bestmove: String,
}

fn start_host(state: &EngineState) -> Result<String, String> {
    let program = resolve_default_engine().ok_or_else(|| {
        "未找到引擎。请设置 XIANGQIX_ENGINE 指向 Pikafish 可执行文件。".to_string()
    })?;
    let mut cfg = EngineConfig::new(program.clone());
    cfg.working_dir = Some(engine_dir(&program));

    let mut guard = state.host.lock().map_err(|e| e.to_string())?;
    if let Some(old) = guard.take() {
        let _ = old.quit();
    }
    let host = EngineHost::start(cfg).map_err(|e| e.to_string())?;
    *guard = Some(host);
    Ok(format!("started {}", program.display()))
}

#[tauri::command]
pub fn engine_status() -> Result<String, String> {
    match resolve_default_engine() {
        Some(p) => Ok(format!("engine={}", p.display())),
        None => Err(
            "未找到引擎。请设置环境变量 XIANGQIX_ENGINE 指向 Pikafish 可执行文件。".into(),
        ),
    }
}

#[tauri::command]
pub fn engine_start(state: State<'_, EngineState>) -> Result<String, String> {
    start_host(&state)
}

#[tauri::command]
pub fn engine_analyze(
    state: State<'_, EngineState>,
    fen: String,
    movetime_ms: u64,
) -> Result<AnalysisLineDto, String> {
    {
        let guard = state.host.lock().map_err(|e| e.to_string())?;
        if guard.is_none() {
            drop(guard);
            start_host(&state)?;
        }
    }

    let mut guard = state.host.lock().map_err(|e| e.to_string())?;
    let host = guard.as_mut().ok_or("engine not started")?;
    host.new_game().map_err(|e| e.to_string())?;
    host.position_fen(&fen, &[])
        .map_err(|e| e.to_string())?;
    let timeout = Duration::from_millis(movetime_ms.saturating_add(15_000));
    let (bm, info) = host
        .go_movetime(movetime_ms, timeout)
        .map_err(|e| e.to_string())?;

    let (depth, score_cp, nodes, pv, multipv) = match info {
        Some(i) => {
            let score_cp = match i.score {
                Some(Score::Cp(cp)) => cp,
                Some(Score::Mate(m)) => {
                    if m >= 0 {
                        100_000 - m
                    } else {
                        -100_000 - m
                    }
                }
                None => 0,
            };
            (
                i.depth.unwrap_or(0),
                score_cp,
                i.nodes.unwrap_or(0),
                i.pv.join(" "),
                i.multipv.unwrap_or(1),
            )
        }
        None => (0, 0, 0, String::new(), 1),
    };

    Ok(AnalysisLineDto {
        multipv,
        depth,
        score_cp,
        nodes,
        pv,
        bestmove: bm.mv,
    })
}

#[tauri::command]
pub fn engine_stop(state: State<'_, EngineState>) -> Result<(), String> {
    let mut guard = state.host.lock().map_err(|e| e.to_string())?;
    if let Some(host) = guard.as_mut() {
        host.stop().map_err(|e| e.to_string())?;
    }
    Ok(())
}
