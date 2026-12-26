use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use crossbeam_channel::{Receiver, Sender};
use xq_link_core::{EngineEvent, Input, SearchReq};
use xq_uci_host_desktop::EngineHost;
use xq_uci_wire::{EngineLine, Score};

use crate::engine_cmd::{resolve_primary_engine_config, EngineState};

pub enum EngineWorkerMsg {
    Prewarm,
    ReleaseHost,
    SetSharedWithStudy(bool),
    Search(SearchReq),
    Stop,
    Restart,
    Shutdown,
}

pub fn spawn_engine_worker(
    engine_state: Arc<EngineState>,
    input_tx: Sender<Input>,
    prewarm: bool,
    shared_with_study: bool,
) -> Result<(Sender<EngineWorkerMsg>, JoinHandle<()>), String> {
    let (tx, rx) = crossbeam_channel::unbounded::<EngineWorkerMsg>();
    let handle = thread::Builder::new()
        .name("xq-link-engine".to_string())
        .spawn(move || engine_loop(engine_state, rx, input_tx, prewarm, shared_with_study))
        .map_err(|e| format!("无法启动连线引擎线程：{e}"))?;
    Ok((tx, handle))
}

fn engine_loop(
    engine_state: Arc<EngineState>,
    rx: Receiver<EngineWorkerMsg>,
    input_tx: Sender<Input>,
    prewarm: bool,
    mut shared_with_study: bool,
) {
    let mut host: Option<EngineHost> = None;
    let mut active_search: Option<(u64, Instant, bool)> = None;
    // Only pre-warm the dedicated link engine process when AutoPlay is active so
    // Observe mode does not hold a duplicate ~228 MB idle engine subprocess.
    if prewarm {
        let _ = ensure_host(&engine_state, &mut host, shared_with_study);
    }

    loop {
        let timeout = if active_search.is_some() {
            Duration::from_millis(2)
        } else {
            Duration::from_millis(150)
        };

        match rx.recv_timeout(timeout) {
            Ok(EngineWorkerMsg::Prewarm) => {
                let _ = ensure_host(&engine_state, &mut host, shared_with_study);
            }
            Ok(EngineWorkerMsg::SetSharedWithStudy(shared)) => {
                if shared_with_study != shared {
                    shared_with_study = shared;
                    if let Some(h) = host.as_mut() {
                        if active_search.is_none() {
                            apply_link_resource_options(&engine_state, h, shared_with_study);
                        }
                    }
                }
            }
            Ok(EngineWorkerMsg::ReleaseHost) => {
                if let Some(h) = host.as_mut() {
                    if active_search.is_some() {
                        let _ = h.stop();
                    }
                }
                if let Some(h) = host.take() {
                    let _ = h.quit();
                }
                active_search = None;
            }
            Ok(EngineWorkerMsg::Shutdown) => {
                if let Some(h) = host.take() {
                    let _ = h.quit();
                }
                break;
            }
            Ok(EngineWorkerMsg::Stop) => {
                if let Some((epoch, _, false)) = active_search {
                    if let Some(h) = host.as_mut() {
                        let _ = h.stop();
                    }
                    // Keep active_search open briefly so poll_line reads and forwards bestmove
                    active_search =
                        Some((epoch, Instant::now() + Duration::from_millis(1200), true));
                }
            }
            Ok(EngineWorkerMsg::Restart) => {
                if let Some(h) = host.take() {
                    let _ = h.quit();
                }
                active_search = None;
            }
            Ok(EngineWorkerMsg::Search(req)) => {
                if active_search.is_some() {
                    if let Some(h) = host.as_mut() {
                        let _ = h.stop_and_drain(Duration::from_millis(350));
                    }
                    active_search = None;
                }
                if let Err(err) = ensure_host(&engine_state, &mut host, shared_with_study) {
                    let _ = input_tx.send(Input::Engine {
                        epoch: req.epoch,
                        ev: EngineEvent::Error { message: err },
                    });
                    continue;
                }
                if let Some(h) = host.as_mut() {
                    let (base_fen, move_refs) = resolve_safe_uci_position(&req);
                    if let Err(e) = h.position_fen(base_fen, &move_refs) {
                        let _ = input_tx.send(Input::Engine {
                            epoch: req.epoch,
                            ev: EngineEvent::Error {
                                message: format!("引擎设置局面失败：{e}"),
                            },
                        });
                        continue;
                    }
                    let hard_ms = req.budget.hard_ms.max(80);
                    if let Err(e) = h.go_movetime_start(hard_ms) {
                        let _ = input_tx.send(Input::Engine {
                            epoch: req.epoch,
                            ev: EngineEvent::Error {
                                message: format!("启动引擎搜索失败：{e}"),
                            },
                        });
                        continue;
                    }
                    // Safety watchdog slightly past native movetime so the engine can
                    // finish cleanly on its own while still bounding hung searches.
                    let deadline =
                        Instant::now() + Duration::from_millis(hard_ms.saturating_add(120));
                    active_search = Some((req.epoch, deadline, false));
                }
            }
            Err(crossbeam_channel::RecvTimeoutError::Disconnected) => {
                if let Some(h) = host.take() {
                    let _ = h.quit();
                }
                break;
            }
            Err(crossbeam_channel::RecvTimeoutError::Timeout) => {}
        }

        if let (Some((epoch, deadline, stop_sent)), Some(h)) = (active_search, host.as_mut()) {
            if Instant::now() >= deadline {
                if !stop_sent {
                    let _ = h.stop();
                    active_search =
                        Some((epoch, Instant::now() + Duration::from_millis(1200), true));
                } else {
                    active_search = None;
                    let _ = input_tx.send(Input::Engine {
                        epoch,
                        ev: EngineEvent::Error {
                            message: "引擎停止超时，将自动重启".into(),
                        },
                    });
                    if let Some(old) = host.take() {
                        let _ = old.quit();
                    }
                    continue;
                }
            }
            loop {
                match h.poll_line(Duration::from_millis(1)) {
                    Ok(Some(EngineLine::Info(info))) => {
                        if info.multipv.unwrap_or(1) != 1 {
                            continue;
                        }
                        let (score_cp, is_mate) = match info.score {
                            Some(Score::Cp(cp)) => (cp, false),
                            Some(Score::Mate(m)) => {
                                (if m >= 0 { 30_000 - m } else { -30_000 - m }, true)
                            }
                            None => (0, false),
                        };
                        let _ = input_tx.try_send(Input::Engine {
                            epoch,
                            ev: EngineEvent::Info {
                                depth: info.depth.unwrap_or(0),
                                seldepth: info.seldepth.unwrap_or(0),
                                score_cp,
                                is_mate,
                                pv: info.pv,
                                nps: info.nps,
                            },
                        });
                    }
                    Ok(Some(EngineLine::BestMove(bm))) => {
                        active_search = None;
                        let _ = input_tx.send(Input::Engine {
                            epoch,
                            ev: EngineEvent::BestMove {
                                uci: bm.mv,
                                ponder: bm.ponder,
                            },
                        });
                        break;
                    }
                    Ok(Some(_)) => {}
                    Ok(None) => break,
                    Err(e) => {
                        active_search = None;
                        let _ = input_tx.send(Input::Engine {
                            epoch,
                            ev: EngineEvent::Error {
                                message: format!("引擎通道异常：{e}"),
                            },
                        });
                        if let Some(old) = host.take() {
                            let _ = old.quit();
                        }
                        break;
                    }
                }
            }
        }
    }
}

fn compute_link_engine_resources(
    available_cores: u32,
    configured_threads: Option<u32>,
    configured_hash_mb: Option<u32>,
    shared_with_study: bool,
) -> (u32, u32) {
    // Reserve 1-2 cores for capture + vision so AutoPlay search never starves board tracking.
    let vision_reserve = if available_cores >= 6 { 2 } else { 1 };
    let max_exclusive_threads = available_cores.saturating_sub(vision_reserve).max(1);
    let default_exclusive_threads = if available_cores <= 4 {
        max_exclusive_threads.clamp(1, 2)
    } else {
        max_exclusive_threads.clamp(1, 8)
    };
    let threads = if shared_with_study {
        configured_threads
            .map(|t| (t / 2).max(1))
            .unwrap_or_else(|| (available_cores / 2).clamp(1, 4))
    } else {
        configured_threads
            .map(|t| t.clamp(1, max_exclusive_threads))
            .unwrap_or(default_exclusive_threads)
    };
    const MAX_LINK_HASH_MB: u32 = 2048;
    let default_exclusive_hash = if available_cores <= 4 { 128 } else { 256 };
    let default_shared_hash = if available_cores <= 4 { 64 } else { 128 };
    let hash_mb = if shared_with_study {
        configured_hash_mb
            .map(|h| (h / 2).clamp(32, MAX_LINK_HASH_MB / 2))
            .unwrap_or(default_shared_hash)
    } else {
        configured_hash_mb
            .map(|h| h.clamp(64, MAX_LINK_HASH_MB))
            .unwrap_or(default_exclusive_hash)
    };
    (threads, hash_mb)
}

fn apply_link_resource_options(
    engine_state: &EngineState,
    started: &mut EngineHost,
    shared_with_study: bool,
) {
    let budget = engine_state.budget.lock().ok().map(|b| b.clone());
    let available_cores = std::thread::available_parallelism()
        .map(|n| n.get() as u32)
        .unwrap_or(4);
    let (link_threads, link_hash) = compute_link_engine_resources(
        available_cores,
        budget.as_ref().and_then(|b| b.threads),
        budget.as_ref().and_then(|b| b.hash_mb),
        shared_with_study,
    );
    let _ = started.set_option("Threads", &link_threads.to_string());
    let _ = started.set_option("Hash", &link_hash.to_string());
}

fn ensure_host(
    engine_state: &EngineState,
    host: &mut Option<EngineHost>,
    shared_with_study: bool,
) -> Result<(), String> {
    if let Some(h) = host.as_mut() {
        if h.is_running() {
            return Ok(());
        }
    }
    let cfg = resolve_primary_engine_config(engine_state)?;
    let eval_file = engine_state
        .primary
        .eval_file
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .filter(|s| !s.trim().is_empty());

    let mut started = EngineHost::start(cfg).map_err(|e| format!("启动连线专用引擎失败：{e}"))?;
    if let Some(ef) = eval_file {
        let _ = started.set_option("EvalFile", &ef);
        let _ = started.set_option("Use NNUE", "true");
    } else if engine_state.is_primary_builtin() {
        if let Some(eval_path) = engine_state
            .builtin_eval_file
            .lock()
            .ok()
            .and_then(|g| g.clone())
        {
            if let Some(s) = eval_path.to_str() {
                if crate::engine_net::is_xqpack_path(&eval_path) {
                    let _ = started.set_option("EvalPack", s);
                } else {
                    let _ = started.set_option("EvalFile", s);
                }
                let _ = started.set_option("Use NNUE", "true");
            }
        }
    }
    if engine_state.is_primary_builtin() {
        if let Some(book_path) = engine_state
            .builtin_book_file
            .lock()
            .ok()
            .and_then(|g| g.clone())
        {
            if let Some(s) = book_path.to_str() {
                if crate::engine_net::is_xqpack_path(&book_path) {
                    let _ = started.set_option("BookPack", s);
                } else {
                    let _ = started.set_option("BookFile", s);
                }
                let _ = started.set_option("OwnBook", "false");
            }
        }
        if let Some(tb_path) = engine_state.resolved_tablebase_path() {
            if let Some(s) = tb_path.to_str() {
                if crate::engine_net::is_xqpack_path(&tb_path) {
                    let _ = started.set_option("TablebasePack", s);
                } else {
                    let _ = started.set_option("TablebasePath", s);
                }
            }
        }
    }
    apply_link_resource_options(engine_state, &mut started, shared_with_study);
    let _ = started.set_option("MultiPV", "1");
    *host = Some(started);
    Ok(())
}

fn same_board_and_stm(a: &xq_rules::Position, b: &xq_rules::Position) -> bool {
    if a.side_to_move != b.side_to_move {
        return false;
    }
    for rank in 0..xq_rules::RANKS {
        for file in 0..xq_rules::FILES {
            if let Some(sq) = xq_rules::Square::new(file, rank) {
                if a.get(sq) != b.get(sq) {
                    return false;
                }
            }
        }
    }
    true
}

/// Defense-in-depth guard before `position fen ... moves ...`: verify that
/// `req.start_fen` + `req.moves_uci` legally replays to `req.fen`. If any move
/// in the chain is illegal or diverges from `req.fen`, fall back to bare
/// `(req.fen, [])` so the UCI engine never stalls on a stale board.
fn resolve_safe_uci_position(req: &SearchReq) -> (&str, Vec<&str>) {
    if req.start_fen.is_empty() || req.moves_uci.is_empty() {
        return (req.fen.as_str(), Vec::new());
    }
    let (Ok(mut cur), Ok(target)) = (
        xq_rules::Position::from_fen(&req.start_fen),
        xq_rules::Position::from_fen(&req.fen),
    ) else {
        return (req.fen.as_str(), Vec::new());
    };
    let mut move_refs = Vec::with_capacity(req.moves_uci.len());
    for uci in &req.moves_uci {
        let Some(mv) = xq_rules::Move::from_uci(uci) else {
            return (req.fen.as_str(), Vec::new());
        };
        if cur.apply(mv).is_err() {
            return (req.fen.as_str(), Vec::new());
        }
        move_refs.push(uci.as_str());
    }
    if same_board_and_stm(&cur, &target) {
        (req.start_fen.as_str(), move_refs)
    } else {
        (req.fen.as_str(), Vec::new())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_safe_uci_position_falls_back_on_broken_move_chain() {
        let mut p1 = xq_rules::Position::start();
        p1.apply(xq_rules::Move::from_uci("h2e2").unwrap()).unwrap();
        let mut p2 = p1.clone();
        p2.apply(xq_rules::Move::from_uci("h9g7").unwrap()).unwrap();

        let budget = xq_link_core::time::SearchBudget {
            soft_ms: 1000,
            hard_ms: 3000,
            wtime_ms: 1_800_000,
            btime_ms: 1_800_000,
            inc_ms: 5_000,
        };
        let valid_req = SearchReq {
            epoch: 1,
            fen: p2.to_fen(),
            start_fen: xq_rules::Position::start().to_fen(),
            moves_uci: vec!["h2e2".into(), "h9g7".into()],
            budget,
        };
        let (base, moves) = resolve_safe_uci_position(&valid_req);
        assert_eq!(base, valid_req.start_fen);
        assert_eq!(moves, vec!["h2e2", "h9g7"]);

        // Two Red moves in a row (corrupted after opposite-STM flip): must fall back to target FEN.
        let broken_req = SearchReq {
            epoch: 2,
            fen: p2.to_fen(),
            start_fen: xq_rules::Position::start().to_fen(),
            moves_uci: vec!["h2e2".into(), "b0c2".into()],
            budget,
        };
        let (base2, moves2) = resolve_safe_uci_position(&broken_req);
        assert_eq!(base2, broken_req.fen);
        assert!(moves2.is_empty());
    }

    #[test]
    fn exclusive_autoplay_gets_full_hash_and_vision_headroom_threads() {
        // 8-core machine with 6 configured threads & 256 MB hash, study analysis off (default):
        let (t_excl, h_excl) = compute_link_engine_resources(8, Some(6), Some(256), false);
        assert_eq!(t_excl, 6);
        assert_eq!(h_excl, 256);

        // Same machine when user explicitly enables concurrent study analysis:
        let (t_shared, h_shared) = compute_link_engine_resources(8, Some(6), Some(256), true);
        assert_eq!(t_shared, 3);
        assert_eq!(h_shared, 128);

        // Caps exclusive threads to leave 2 cores for vision on >=6-core hosts:
        let (t_cap, _) = compute_link_engine_resources(8, Some(8), Some(256), false);
        assert_eq!(t_cap, 6);
    }
}
