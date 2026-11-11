use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use xq_cloudbook::{query_board_at, CloudQueryResult, DEFAULT_CLOUD_ADDR};
use xq_pgn::Game;
use xq_rules::{Move, Position, START_FEN};
use xq_uci_host_desktop::{engine_dir, resolve_default_engine, EngineConfig, EngineHost};
use xq_uci_wire::{EngineLine, EngineOption, Score};

pub struct EngineState {
    pub host: Mutex<Option<EngineHost>>,
    /// Bumped to cancel in-flight stream loops.
    pub stream_gen: AtomicU64,
}

impl Default for EngineState {
    fn default() -> Self {
        Self {
            host: Mutex::new(None),
            stream_gen: AtomicU64::new(0),
        }
    }
}

#[derive(Clone, Serialize)]
pub struct AnalysisLineDto {
    pub multipv: u32,
    pub depth: u32,
    pub score_cp: i32,
    pub nodes: u64,
    pub hashfull: Option<u32>,
    pub pv: String,
    pub bestmove: String,
}

#[derive(Clone, Serialize)]
pub struct AnalysisResultDto {
    pub lines: Vec<AnalysisLineDto>,
    pub bestmove: String,
    pub ponder: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamInfoEvent {
    pub lines: Vec<AnalysisLineDto>,
    pub hashfull: Option<u32>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamBestmoveEvent {
    pub bestmove: String,
    pub ponder: Option<String>,
}

#[derive(Deserialize)]
pub struct AnalyzeOpts {
    pub fen: String,
    pub movetime_ms: Option<u64>,
    pub multipv: Option<u32>,
    pub ponder: Option<bool>,
    /// 0=movetime (Shark thinktype), 1=depth, 2=infinite stream
    pub thinktype: Option<u8>,
    pub thinktime_sec: Option<u64>,
    pub thinkdepth: Option<u32>,
}

#[derive(Deserialize)]
pub struct SetOptionArgs {
    pub name: String,
    pub value: String,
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

fn ensure_host(state: &EngineState) -> Result<(), String> {
    let need = {
        let guard = state.host.lock().map_err(|e| e.to_string())?;
        guard.is_none()
    };
    if need {
        start_host(state)?;
    }
    Ok(())
}

fn score_to_cp(score: Option<Score>) -> i32 {
    match score {
        Some(Score::Cp(cp)) => cp,
        Some(Score::Mate(m)) => {
            if m >= 0 {
                100_000 - m
            } else {
                -100_000 - m
            }
        }
        None => 0,
    }
}

fn drain_pending(host: &mut EngineHost) {
    while let Ok(Some(_)) = host.poll_line(Duration::from_millis(5)) {}
}

fn fold_infos(
    multipv: u32,
    infos: &[xq_uci_wire::Info],
) -> (Vec<AnalysisLineDto>, Option<u32>) {
    let mut best_by_pv: Vec<Option<xq_uci_wire::Info>> = vec![None; multipv as usize];
    let mut hashfull = None;
    for info in infos {
        if let Some(h) = info.hashfull {
            hashfull = Some(h);
        }
        let idx = info.multipv.unwrap_or(1).saturating_sub(1) as usize;
        if idx < best_by_pv.len() {
            best_by_pv[idx] = Some(info.clone());
        }
    }
    let mut lines = Vec::new();
    for (i, slot) in best_by_pv.into_iter().enumerate() {
        if let Some(info) = slot {
            lines.push(AnalysisLineDto {
                multipv: (i as u32) + 1,
                depth: info.depth.unwrap_or(0),
                score_cp: score_to_cp(info.score),
                nodes: info.nodes.unwrap_or(0),
                hashfull: info.hashfull,
                pv: info.pv.join(" "),
                bestmove: info.pv.first().cloned().unwrap_or_default(),
            });
        }
    }
    (lines, hashfull)
}

#[tauri::command]
pub fn engine_status() -> Result<String, String> {
    match resolve_default_engine() {
        Some(p) => Ok(format!("engine={}", p.display())),
        None => Err("未找到引擎。请设置 XIANGQIX_ENGINE。".into()),
    }
}

#[tauri::command]
pub fn engine_start(state: State<'_, Arc<EngineState>>) -> Result<String, String> {
    start_host(&state)
}

#[tauri::command]
pub fn engine_options(state: State<'_, Arc<EngineState>>) -> Result<Vec<EngineOption>, String> {
    ensure_host(&state)?;
    let guard = state.host.lock().map_err(|e| e.to_string())?;
    let host = guard.as_ref().ok_or("engine not started")?;
    Ok(host.listed_options().to_vec())
}

#[tauri::command]
pub fn engine_set_option(
    state: State<'_, Arc<EngineState>>,
    args: SetOptionArgs,
) -> Result<(), String> {
    ensure_host(&state)?;
    let mut guard = state.host.lock().map_err(|e| e.to_string())?;
    let host = guard.as_mut().ok_or("engine not started")?;
    host.set_option(&args.name, &args.value)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn engine_analyze(
    state: State<'_, Arc<EngineState>>,
    opts: AnalyzeOpts,
) -> Result<AnalysisResultDto, String> {
    // Cancel any stream first
    state.stream_gen.fetch_add(1, Ordering::SeqCst);
    ensure_host(&state)?;
    let multipv = opts.multipv.unwrap_or(1).clamp(1, 8);
    let thinktype = opts.thinktype.unwrap_or(0);
    let thinktime = opts.thinktime_sec.unwrap_or(1).max(1);
    let thinkdepth = opts.thinkdepth.unwrap_or(12);
    let movetime = opts.movetime_ms.unwrap_or(thinktime.saturating_mul(1000));

    let mut guard = state.host.lock().map_err(|e| e.to_string())?;
    let host = guard.as_mut().ok_or("engine not started")?;
    let _ = host.stop();
    drain_pending(host);
    host.set_option("MultiPV", &multipv.to_string())
        .map_err(|e| e.to_string())?;
    if let Some(p) = opts.ponder {
        host.set_option("Ponder", if p { "true" } else { "false" })
            .map_err(|e| e.to_string())?;
    }
    host.new_game().map_err(|e| e.to_string())?;
    host.position_fen(&opts.fen, &[])
        .map_err(|e| e.to_string())?;

    let timeout = Duration::from_secs(30);
    let (bm, infos) = if thinktype == 1 {
        host.go_thinktype(1, thinktime, thinkdepth, timeout)
            .map_err(|e| e.to_string())?
    } else {
        host.go_movetime_infos(movetime, timeout)
            .map_err(|e| e.to_string())?
    };

    let (mut lines, _) = fold_infos(multipv, &infos);
    if lines.is_empty() {
        lines.push(AnalysisLineDto {
            multipv: 1,
            depth: 0,
            score_cp: 0,
            nodes: 0,
            hashfull: None,
            pv: bm.mv.clone(),
            bestmove: bm.mv.clone(),
        });
    }

    Ok(AnalysisResultDto {
        lines,
        bestmove: bm.mv,
        ponder: bm.ponder,
    })
}

/// Start continuous MultiPV analysis; emits `engine://info` until stop / new stream.
#[tauri::command]
pub fn engine_analyze_stream(
    app: AppHandle,
    state: State<'_, Arc<EngineState>>,
    opts: AnalyzeOpts,
) -> Result<(), String> {
    ensure_host(&state)?;
    let multipv = opts.multipv.unwrap_or(3).clamp(1, 8);
    let gen = state.stream_gen.fetch_add(1, Ordering::SeqCst) + 1;

    {
        let mut guard = state.host.lock().map_err(|e| e.to_string())?;
        let host = guard.as_mut().ok_or("engine not started")?;
        let _ = host.stop();
        // Brief wait for bestmove after stop
        let deadline = std::time::Instant::now() + Duration::from_millis(400);
        while std::time::Instant::now() < deadline {
            match host.poll_line(Duration::from_millis(20)) {
                Ok(Some(EngineLine::BestMove(_))) => break,
                Ok(Some(_)) | Ok(None) => {}
                Err(_) => break,
            }
        }
        drain_pending(host);
        host.set_option("MultiPV", &multipv.to_string())
            .map_err(|e| e.to_string())?;
        if let Some(p) = opts.ponder {
            host.set_option("Ponder", if p { "true" } else { "false" })
                .map_err(|e| e.to_string())?;
        }
        host.position_fen(&opts.fen, &[])
            .map_err(|e| e.to_string())?;
        host.go_infinite().map_err(|e| e.to_string())?;
    }

    let state_arc = Arc::clone(&state);
    thread::spawn(move || {
        let mut latest: Vec<xq_uci_wire::Info> = Vec::new();
        loop {
            if state_arc.stream_gen.load(Ordering::SeqCst) != gen {
                break;
            }
            let line = {
                let Ok(mut guard) = state_arc.host.lock() else {
                    break;
                };
                let Some(host) = guard.as_mut() else {
                    break;
                };
                host.poll_line(Duration::from_millis(80))
            };
            match line {
                Ok(Some(EngineLine::Info(info))) => {
                    // Keep rolling window of latest per-multipv updates
                    latest.push(info);
                    if latest.len() > 64 {
                        latest.drain(0..latest.len() - 48);
                    }
                    let (lines, hashfull) = fold_infos(multipv, &latest);
                    if !lines.is_empty() {
                        let _ = app.emit(
                            "engine://info",
                            StreamInfoEvent { lines, hashfull },
                        );
                    }
                }
                Ok(Some(EngineLine::BestMove(bm))) => {
                    let _ = app.emit(
                        "engine://bestmove",
                        StreamBestmoveEvent {
                            bestmove: bm.mv,
                            ponder: bm.ponder,
                        },
                    );
                    break;
                }
                Ok(Some(_)) | Ok(None) => {}
                Err(_) => break,
            }
        }
    });

    Ok(())
}

#[tauri::command]
pub fn engine_stop(state: State<'_, Arc<EngineState>>) -> Result<(), String> {
    state.stream_gen.fetch_add(1, Ordering::SeqCst);
    let mut guard = state.host.lock().map_err(|e| e.to_string())?;
    if let Some(host) = guard.as_mut() {
        host.stop().map_err(|e| e.to_string())?;
        let deadline = std::time::Instant::now() + Duration::from_millis(500);
        while std::time::Instant::now() < deadline {
            match host.poll_line(Duration::from_millis(20)) {
                Ok(Some(EngineLine::BestMove(_))) => break,
                Ok(Some(_)) | Ok(None) => {}
                Err(_) => break,
            }
        }
        drain_pending(host);
    }
    Ok(())
}

#[tauri::command]
pub fn rules_start_fen() -> String {
    START_FEN.to_string()
}

#[tauri::command]
pub fn rules_legal_moves(fen: String) -> Result<Vec<String>, String> {
    let pos = Position::from_fen(&fen)?;
    Ok(pos.legal_moves().into_iter().map(|m| m.to_uci()).collect())
}

#[tauri::command]
pub fn rules_apply_move(fen: String, uci: String) -> Result<String, String> {
    let mut pos = Position::from_fen(&fen)?;
    let mv = Move::from_uci(&uci).ok_or_else(|| format!("bad uci {uci}"))?;
    pos.apply(mv)?;
    Ok(pos.to_fen())
}

/// Replay UCI plies from a start FEN (or default start) up to `ply` (0 = start).
#[tauri::command]
pub fn rules_replay(
    start_fen: Option<String>,
    moves: Vec<String>,
    ply: u32,
) -> Result<String, String> {
    let fen = start_fen.unwrap_or_else(|| START_FEN.to_string());
    let mut pos = Position::from_fen(&fen)?;
    let n = ply.min(moves.len() as u32) as usize;
    for uci in moves.iter().take(n) {
        let mv = Move::from_uci(uci).ok_or_else(|| format!("bad uci {uci}"))?;
        pos.apply(mv)?;
    }
    Ok(pos.to_fen())
}

#[tauri::command]
pub fn pgn_parse(text: String) -> Result<serde_json::Value, String> {
    let g = Game::parse(&text)?;
    let end = g.replay_from_start()?;
    Ok(serde_json::json!({
        "headers": g.headers,
        "moves": g.moves,
        "result": g.result,
        "endFen": end.to_fen(),
        "startFen": g.headers.get("FEN").cloned().unwrap_or_else(|| START_FEN.to_string()),
    }))
}

#[tauri::command]
pub fn pgn_export(moves: Vec<String>, result: Option<String>) -> String {
    let mut out = String::from("[Event \"XiangqiX\"]\n[Result \"");
    out.push_str(result.as_deref().unwrap_or("*"));
    out.push_str("\"]\n\n");
    for (i, mv) in moves.iter().enumerate() {
        if i % 2 == 0 {
            out.push_str(&format!("{}. ", i / 2 + 1));
        }
        out.push_str(mv);
        out.push(' ');
    }
    out.push_str(result.as_deref().unwrap_or("*"));
    out.push('\n');
    out
}

#[tauri::command]
pub fn cloud_query(fen: String, addr: Option<String>) -> Result<CloudQueryResult, String> {
    let base = addr.unwrap_or_else(|| DEFAULT_CLOUD_ADDR.to_string());
    query_board_at(&base, &fen)
}

/// Shark Config.ini thinktype mapping note for L3 parity.
#[tauri::command]
pub fn parity_thinktype_help() -> String {
    "Shark engineset.thinktype: 0=movetime(thinktime sec), 1=depth(thinkdepth), ponder=engineset.ponder, showhashfull=1. XiangqiX maps via AnalyzeOpts.thinktype / ponder / MultiPV; thinktype=2 → go infinite stream.".into()
}
