use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use xq_cloudbook::{query_board_at, CloudQueryResult, DEFAULT_CLOUD_ADDR};
use xq_pgn::Game;
use xq_rules::{Move, Position, START_FEN};
use xq_uci_host_desktop::{engine_dir, resolve_engine, EngineConfig, EngineHost};
use xq_uci_wire::{EngineLine, EngineOption, Score};

pub struct EngineState {
    pub host: Mutex<Option<EngineHost>>,
    /// Bumped to cancel in-flight stream loops.
    pub stream_gen: AtomicU64,
    /// User-configured engine binary (prefs / dialog).
    pub program: Mutex<Option<PathBuf>>,
    pub working_dir: Mutex<Option<PathBuf>>,
    pub eval_file: Mutex<Option<String>>,
    /// Optional second process. Never downloaded; only a user-supplied path.
    pub secondary_host: Mutex<Option<EngineHost>>,
    pub secondary_program: Mutex<Option<PathBuf>>,
    pub secondary_stream_gen: AtomicU64,
    /// `id name` captured after the primary host's handshake.
    pub engine_name: Mutex<Option<String>>,
}

impl Default for EngineState {
    fn default() -> Self {
        Self {
            host: Mutex::new(None),
            stream_gen: AtomicU64::new(0),
            program: Mutex::new(None),
            working_dir: Mutex::new(None),
            eval_file: Mutex::new(None),
            secondary_host: Mutex::new(None),
            secondary_program: Mutex::new(None),
            secondary_stream_gen: AtomicU64::new(0),
            engine_name: Mutex::new(None),
        }
    }
}

#[derive(Clone, Serialize)]
pub struct AnalysisLineDto {
    pub multipv: u32,
    pub depth: u32,
    pub seldepth: u32,
    pub score_cp: i32,
    pub nodes: u64,
    /// Raw UCI `nps` from the engine; `None`/0 means the engine did not send it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nps: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub time_ms: Option<u64>,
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
    /// 0=movetime, 1=depth, 2=infinite stream (AnalyzeOpts / UCI thinktype)
    pub thinktype: Option<u8>,
    pub thinktime_sec: Option<u64>,
    pub thinkdepth: Option<u32>,
}

#[derive(Deserialize)]
pub struct SetOptionArgs {
    pub name: String,
    pub value: String,
}

#[derive(Deserialize)]
pub struct EngineConfigArgs {
    pub path: String,
    pub working_dir: Option<String>,
    pub eval_file: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineConfigDto {
    pub path: Option<String>,
    pub working_dir: Option<String>,
    pub eval_file: Option<String>,
    pub resolved: Option<String>,
    pub available: bool,
    /// UCI `id name` captured after the host started; None before first analysis.
    pub engine_name: Option<String>,
}

pub(crate) fn configured_program(state: &EngineState) -> Option<PathBuf> {
    state
        .program
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .filter(|p| p.exists())
}

fn start_host(state: &EngineState) -> Result<String, String> {
    let explicit = configured_program(state);
    let program = resolve_engine(explicit.as_deref()).ok_or_else(|| {
        "未找到引擎。请在「配置引擎」中选择可执行文件，或设置 XIANGQIX_ENGINE。".to_string()
    })?;
    let work = state
        .working_dir
        .lock()
        .map_err(|e| e.to_string())?
        .clone()
        .filter(|p| p.is_dir())
        .unwrap_or_else(|| engine_dir(&program));
    let eval = state.eval_file.lock().map_err(|e| e.to_string())?.clone();

    let mut cfg = EngineConfig::new(program.clone());
    cfg.working_dir = Some(work);

    let mut guard = state.host.lock().map_err(|e| e.to_string())?;
    if let Some(old) = guard.take() {
        let _ = old.quit();
    }
    let mut host = EngineHost::start(cfg).map_err(|e| e.to_string())?;
    if let Some(ef) = eval {
        if !ef.is_empty() {
            let _ = host.set_option("EvalFile", &ef);
        }
    }
    let engine_name = host.engine_name().map(str::to_string);
    *guard = Some(host);
    *state.engine_name.lock().map_err(|e| e.to_string())? = engine_name;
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

fn fold_infos(multipv: u32, infos: &[xq_uci_wire::Info]) -> (Vec<AnalysisLineDto>, Option<u32>) {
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
                seldepth: info.seldepth.unwrap_or(0),
                score_cp: score_to_cp(info.score),
                nodes: info.nodes.unwrap_or(0),
                nps: info.nps,
                time_ms: info.time_ms,
                hashfull: info.hashfull,
                pv: info.pv.join(" "),
                bestmove: info.pv.first().cloned().unwrap_or_default(),
            });
        }
    }
    (lines, hashfull)
}

#[tauri::command]
pub fn engine_status(state: State<'_, Arc<EngineState>>) -> Result<String, String> {
    let explicit = configured_program(&state);
    match resolve_engine(explicit.as_deref()) {
        Some(p) => Ok(format!("engine={}", p.display())),
        None => Err("未找到引擎。请配置引擎路径或设置 XIANGQIX_ENGINE。".into()),
    }
}

#[tauri::command]
pub fn engine_get_config(state: State<'_, Arc<EngineState>>) -> Result<EngineConfigDto, String> {
    let path = state
        .program
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
        .map(|p| p.display().to_string());
    let working_dir = state
        .working_dir
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
        .map(|p| p.display().to_string());
    let eval_file = state.eval_file.lock().map_err(|e| e.to_string())?.clone();
    let explicit = configured_program(&state);
    let resolved = resolve_engine(explicit.as_deref()).map(|p| p.display().to_string());
    let available = resolved.is_some();
    let engine_name = state.engine_name.lock().map_err(|e| e.to_string())?.clone();
    Ok(EngineConfigDto {
        path,
        working_dir,
        eval_file,
        resolved,
        available,
        engine_name,
    })
}

#[tauri::command]
pub fn engine_set_config(
    state: State<'_, Arc<EngineState>>,
    args: EngineConfigArgs,
) -> Result<EngineConfigDto, String> {
    let path = PathBuf::from(args.path.trim());
    if !path.exists() {
        return Err(format!("引擎路径不存在：{}", path.display()));
    }
    *state.program.lock().map_err(|e| e.to_string())? = Some(path.clone());
    *state.working_dir.lock().map_err(|e| e.to_string())? = args
        .working_dir
        .as_ref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .or_else(|| Some(engine_dir(&path)));
    *state.eval_file.lock().map_err(|e| e.to_string())? = args
        .eval_file
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    // Force restart on next ensure
    state.stream_gen.fetch_add(1, Ordering::SeqCst);
    {
        let mut guard = state.host.lock().map_err(|e| e.to_string())?;
        if let Some(old) = guard.take() {
            let _ = old.quit();
        }
    }
    // Cached `id name` belongs to the previous binary; refresh on next start.
    *state.engine_name.lock().map_err(|e| e.to_string())? = None;
    let explicit = configured_program(&state);
    let resolved = resolve_engine(explicit.as_deref()).map(|p| p.display().to_string());
    let engine_name = state.engine_name.lock().map_err(|e| e.to_string())?.clone();
    Ok(EngineConfigDto {
        path: Some(path.display().to_string()),
        working_dir: state
            .working_dir
            .lock()
            .map_err(|e| e.to_string())?
            .as_ref()
            .map(|p| p.display().to_string()),
        eval_file: state.eval_file.lock().map_err(|e| e.to_string())?.clone(),
        available: resolved.is_some(),
        resolved,
        engine_name,
    })
}

#[tauri::command]
pub fn engine_pick_binary() -> Result<Option<String>, String> {
    let picked = rfd::FileDialog::new()
        .set_title("选择 UCI 引擎可执行文件")
        .pick_file();
    Ok(picked.map(|p| p.display().to_string()))
}

#[tauri::command]
pub fn engine_pick_eval_file() -> Result<Option<String>, String> {
    let picked = rfd::FileDialog::new()
        .set_title("选择 NNUE / EvalFile")
        .add_filter("NNUE", &["nnue"])
        .pick_file();
    Ok(picked.map(|p| p.display().to_string()))
}

#[tauri::command]
pub async fn engine_start(state: State<'_, Arc<EngineState>>) -> Result<String, String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || start_host(&state_arc))
        .await
        .map_err(|e| format!("启动引擎任务失败：{e}"))?
}

#[tauri::command]
pub async fn engine_options(
    state: State<'_, Arc<EngineState>>,
) -> Result<Vec<EngineOption>, String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        ensure_host(&state_arc)?;
        let guard = state_arc.host.lock().map_err(|e| e.to_string())?;
        let host = guard.as_ref().ok_or("engine not started")?;
        Ok(host.listed_options().to_vec())
    })
    .await
    .map_err(|e| format!("读取引擎选项任务失败：{e}"))?
}

#[tauri::command]
pub async fn engine_set_option(
    state: State<'_, Arc<EngineState>>,
    args: SetOptionArgs,
) -> Result<(), String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        ensure_host(&state_arc)?;
        let mut guard = state_arc.host.lock().map_err(|e| e.to_string())?;
        let host = guard.as_mut().ok_or("engine not started")?;
        host.set_option(&args.name, &args.value)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("设置引擎选项任务失败：{e}"))?
}

#[tauri::command]
pub async fn engine_analyze(
    state: State<'_, Arc<EngineState>>,
    opts: AnalyzeOpts,
) -> Result<AnalysisResultDto, String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        // Cancel any stream first
        state_arc.stream_gen.fetch_add(1, Ordering::SeqCst);
        ensure_host(&state_arc)?;
        let multipv = opts.multipv.unwrap_or(1).clamp(1, 8);
        let thinktype = opts.thinktype.unwrap_or(0);
        let thinktime = opts.thinktime_sec.unwrap_or(1).max(1);
        let thinkdepth = opts.thinkdepth.unwrap_or(12);
        let movetime = opts.movetime_ms.unwrap_or(thinktime.saturating_mul(1000));

        let mut guard = state_arc.host.lock().map_err(|e| e.to_string())?;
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
                seldepth: 0,
                score_cp: 0,
                nodes: 0,
                nps: None,
                time_ms: None,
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
    })
    .await
    .map_err(|e| format!("引擎分析任务失败：{e}"))?
}

/// Start continuous MultiPV analysis; emits `engine://info` until stop / new stream.
#[tauri::command]
pub async fn engine_analyze_stream(
    app: AppHandle,
    state: State<'_, Arc<EngineState>>,
    opts: AnalyzeOpts,
) -> Result<(), String> {
    let state_arc = Arc::clone(state.inner());
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        ensure_host(&state_arc)?;
        let multipv = opts.multipv.unwrap_or(3).clamp(1, 8);
        let gen = state_arc.stream_gen.fetch_add(1, Ordering::SeqCst) + 1;

        {
            let mut guard = state_arc.host.lock().map_err(|e| e.to_string())?;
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
            let thinktype = opts.thinktype.unwrap_or(2);
            let thinkdepth = opts.thinkdepth.unwrap_or(24);
            let movetime = opts.movetime_ms.unwrap_or(3000).max(50);
            if thinktype == 1 {
                // Depth-capped stream: write `go depth N` without collecting so the
                // poller thread can stream `info` lines until `bestmove`.
                host.go_depth(thinkdepth).map_err(|e| e.to_string())?;
            } else if thinktype == 0 {
                host.go_movetime_start(movetime)
                    .map_err(|e| e.to_string())?;
            } else {
                host.go_infinite().map_err(|e| e.to_string())?;
            }
        }

        let state_bg = Arc::clone(&state_arc);
        thread::spawn(move || {
            let mut latest: Vec<xq_uci_wire::Info> = Vec::new();
            loop {
                if state_bg.stream_gen.load(Ordering::SeqCst) != gen {
                    break;
                }
                let line = {
                    let Ok(mut guard) = state_bg.host.lock() else {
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
                            let _ = app_clone
                                .emit("engine://info", StreamInfoEvent { lines, hashfull });
                        }
                    }
                    Ok(Some(EngineLine::BestMove(bm))) => {
                        let _ = app_clone.emit(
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
    })
    .await
    .map_err(|e| format!("启动实时分析任务失败：{e}"))?
}

#[tauri::command]
pub async fn engine_stop(state: State<'_, Arc<EngineState>>) -> Result<(), String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        state_arc.stream_gen.fetch_add(1, Ordering::SeqCst);
        let mut guard = state_arc.host.lock().map_err(|e| e.to_string())?;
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
    })
    .await
    .map_err(|e| format!("停止引擎任务失败：{e}"))?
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
    let mut games = Game::parse_multi(&text)?;
    if games.is_empty() {
        return Err("未解析到对局".into());
    }
    let game_count = games.len();
    let g = games.remove(0);
    let end = g.replay_from_start()?;
    Ok(serde_json::json!({
        "headers": g.headers,
        "moves": g.moves,
        "result": g.result,
        "endFen": end.to_fen(),
        "startFen": g.headers.get("FEN").cloned().unwrap_or_else(|| START_FEN.to_string()),
        "gameCount": game_count,
        "evalsCp": g.evals_cp,
    }))
}

#[tauri::command]
pub fn pgn_export(
    moves: Vec<String>,
    result: Option<String>,
    headers: Option<std::collections::BTreeMap<String, String>>,
    evals_cp: Option<Vec<Option<i32>>>,
) -> String {
    let mut map = headers.unwrap_or_default();
    map.entry("Event".into())
        .or_insert_with(|| "XiangqiX".into());
    if let Some(evals) = evals_cp {
        Game::from_moves_with_evals(moves, result, map, evals).export()
    } else {
        Game::from_moves(moves, result, map).export()
    }
}

fn secondary_program(state: &EngineState) -> Option<PathBuf> {
    state
        .secondary_program
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .filter(|p| p.exists())
}

fn start_secondary_host(state: &EngineState) -> Result<String, String> {
    let program = secondary_program(state).ok_or_else(|| {
        "未配置第二引擎。请在设置中选择本机可执行文件，不会自动下载。".to_string()
    })?;
    let mut cfg = EngineConfig::new(program.clone());
    cfg.working_dir = Some(engine_dir(&program));
    let mut guard = state.secondary_host.lock().map_err(|e| e.to_string())?;
    if let Some(old) = guard.take() {
        let _ = old.quit();
    }
    let host = EngineHost::start(cfg).map_err(|e| e.to_string())?;
    *guard = Some(host);
    Ok(format!("started {}", program.display()))
}

fn ensure_secondary_host(state: &EngineState) -> Result<(), String> {
    let need = {
        let guard = state.secondary_host.lock().map_err(|e| e.to_string())?;
        guard.is_none()
    };
    if need {
        start_secondary_host(state)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn engine_set_secondary_program(
    state: State<'_, Arc<EngineState>>,
    path: String,
) -> Result<String, String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let program = PathBuf::from(path.trim());
        if !program.exists() {
            return Err(format!("第二引擎路径不存在：{}", program.display()));
        }
        *state_arc
            .secondary_program
            .lock()
            .map_err(|e| e.to_string())? = Some(program);
        state_arc
            .secondary_stream_gen
            .fetch_add(1, Ordering::SeqCst);
        {
            let mut guard = state_arc.secondary_host.lock().map_err(|e| e.to_string())?;
            if let Some(old) = guard.take() {
                let _ = old.quit();
            }
        }
        start_secondary_host(&state_arc)
    })
    .await
    .map_err(|e| format!("配置第二引擎任务失败：{e}"))?
}

#[tauri::command]
pub async fn engine_secondary_start(state: State<'_, Arc<EngineState>>) -> Result<String, String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || start_secondary_host(&state_arc))
        .await
        .map_err(|e| format!("启动第二引擎任务失败：{e}"))?
}

/// Set a UCI option on the secondary engine (Threads / Hash …). Starts the
/// host on demand so prefs can be applied right after the path is configured.
#[tauri::command]
pub async fn engine_secondary_set_option(
    state: State<'_, Arc<EngineState>>,
    args: SetOptionArgs,
) -> Result<(), String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        ensure_secondary_host(&state_arc)?;
        let mut guard = state_arc.secondary_host.lock().map_err(|e| e.to_string())?;
        let host = guard.as_mut().ok_or("secondary engine not started")?;
        host.set_option(&args.name, &args.value)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("设置第二引擎选项任务失败：{e}"))?
}

/// Second analyze stream on the user-supplied binary. Emits `engine://secondary-info`.
#[tauri::command]
pub async fn engine_secondary_analyze_stream(
    app: AppHandle,
    state: State<'_, Arc<EngineState>>,
    opts: AnalyzeOpts,
) -> Result<(), String> {
    let state_arc = Arc::clone(state.inner());
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        ensure_secondary_host(&state_arc)?;
        let multipv = opts.multipv.unwrap_or(1).clamp(1, 8);
        let gen = state_arc
            .secondary_stream_gen
            .fetch_add(1, Ordering::SeqCst)
            + 1;

        {
            let mut guard = state_arc.secondary_host.lock().map_err(|e| e.to_string())?;
            let host = guard.as_mut().ok_or("secondary engine not started")?;
            let _ = host.stop();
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
            host.position_fen(&opts.fen, &[])
                .map_err(|e| e.to_string())?;
            let thinktype = opts.thinktype.unwrap_or(2);
            let thinkdepth = opts.thinkdepth.unwrap_or(24);
            let movetime = opts.movetime_ms.unwrap_or(3000).max(50);
            if thinktype == 1 {
                host.go_depth(thinkdepth).map_err(|e| e.to_string())?;
            } else if thinktype == 0 {
                host.go_movetime_start(movetime)
                    .map_err(|e| e.to_string())?;
            } else {
                host.go_infinite().map_err(|e| e.to_string())?;
            }
        }

        let state_bg = Arc::clone(&state_arc);
        thread::spawn(move || {
            let mut latest: Vec<xq_uci_wire::Info> = Vec::new();
            loop {
                if state_bg.secondary_stream_gen.load(Ordering::SeqCst) != gen {
                    break;
                }
                let line = {
                    let Ok(mut guard) = state_bg.secondary_host.lock() else {
                        break;
                    };
                    let Some(host) = guard.as_mut() else {
                        break;
                    };
                    host.poll_line(Duration::from_millis(80))
                };
                match line {
                    Ok(Some(EngineLine::Info(info))) => {
                        latest.push(info);
                        if latest.len() > 64 {
                            latest.drain(0..latest.len() - 48);
                        }
                        let (lines, hashfull) = fold_infos(multipv, &latest);
                        if !lines.is_empty() {
                            let _ = app_clone.emit(
                                "engine://secondary-info",
                                StreamInfoEvent { lines, hashfull },
                            );
                        }
                    }
                    Ok(Some(EngineLine::BestMove(bm))) => {
                        let _ = app_clone.emit(
                            "engine://secondary-bestmove",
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
    })
    .await
    .map_err(|e| format!("启动第二引擎分析任务失败：{e}"))?
}

#[tauri::command]
pub async fn engine_secondary_stop(state: State<'_, Arc<EngineState>>) -> Result<(), String> {
    let state_arc = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || {
        state_arc
            .secondary_stream_gen
            .fetch_add(1, Ordering::SeqCst);
        let mut guard = state_arc.secondary_host.lock().map_err(|e| e.to_string())?;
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
    })
    .await
    .map_err(|e| format!("停止第二引擎任务失败：{e}"))?
}

#[tauri::command]
pub async fn cloud_query(fen: String, addr: Option<String>) -> Result<CloudQueryResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let base = addr.unwrap_or_else(|| DEFAULT_CLOUD_ADDR.to_string());
        query_board_at(&base, &fen)
    })
    .await
    .map_err(|e| format!("云库查询任务失败：{e}"))?
}

/// UCI thinktype help for AnalyzeOpts parity.
#[tauri::command]
pub fn parity_thinktype_help() -> String {
    "AnalyzeOpts.thinktype: 0=movetime (thinktime_sec / movetime_ms), 1=depth (thinkdepth), ponder → setoption Ponder, hashfull from info; thinktype=2 → go infinite stream. MultiPV via AnalyzeOpts.multipv.".into()
}
