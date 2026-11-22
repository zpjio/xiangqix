use std::path::PathBuf;
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use crossbeam_channel::{Receiver, Sender};
use xq_link_core::{EngineEvent, Input, SearchReq};
use xq_uci_host_desktop::{resolve_engine, EngineConfig, EngineHost};
use xq_uci_wire::{EngineLine, Score};

use crate::engine_cmd::EngineState;

pub enum EngineWorkerMsg {
    Search(SearchReq),
    Stop,
    Restart,
    Shutdown,
}

pub fn spawn_engine_worker(
    engine_state: Arc<EngineState>,
    input_tx: Sender<Input>,
) -> Result<(Sender<EngineWorkerMsg>, JoinHandle<()>), String> {
    let (tx, rx) = crossbeam_channel::unbounded::<EngineWorkerMsg>();
    let handle = thread::Builder::new()
        .name("xq-link-engine".to_string())
        .spawn(move || engine_loop(engine_state, rx, input_tx))
        .map_err(|e| format!("无法启动连线引擎线程：{e}"))?;
    Ok((tx, handle))
}

fn engine_loop(
    engine_state: Arc<EngineState>,
    rx: Receiver<EngineWorkerMsg>,
    input_tx: Sender<Input>,
) {
    let mut host: Option<EngineHost> = None;
    let mut active_search: Option<(u64, Instant, bool)> = None;

    loop {
        let timeout = if active_search.is_some() {
            Duration::from_millis(6)
        } else {
            Duration::from_millis(150)
        };

        match rx.recv_timeout(timeout) {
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
                        Some((epoch, Instant::now() + Duration::from_millis(600), true));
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
                if let Err(err) = ensure_host(&engine_state, &mut host) {
                    let _ = input_tx.send(Input::Engine {
                        epoch: req.epoch,
                        ev: EngineEvent::Error { message: err },
                    });
                    continue;
                }
                if let Some(h) = host.as_mut() {
                    if let Err(e) = h.position_fen(&req.fen, &[]) {
                        let _ = input_tx.send(Input::Engine {
                            epoch: req.epoch,
                            ev: EngineEvent::Error {
                                message: format!("引擎设置局面失败：{e}"),
                            },
                        });
                        continue;
                    }
                    if let Err(e) = h.go_infinite() {
                        let _ = input_tx.send(Input::Engine {
                            epoch: req.epoch,
                            ev: EngineEvent::Error {
                                message: format!("启动引擎搜索失败：{e}"),
                            },
                        });
                        continue;
                    }
                    let deadline =
                        Instant::now() + Duration::from_millis(req.budget.hard_ms.max(80));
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
                        Some((epoch, Instant::now() + Duration::from_millis(600), true));
                } else {
                    active_search = None;
                    continue;
                }
            }
            loop {
                match h.poll_line(Duration::from_millis(3)) {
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
                        let _ = input_tx.send(Input::Engine {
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

fn ensure_host(engine_state: &EngineState, host: &mut Option<EngineHost>) -> Result<(), String> {
    if let Some(h) = host.as_mut() {
        if h.is_running() {
            return Ok(());
        }
    }
    let explicit: Option<PathBuf> = engine_state
        .primary
        .program
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .filter(|p| p.exists());
    let program = resolve_engine(explicit.as_deref()).ok_or_else(|| {
        "未配置可用象棋引擎（请在设置中导入引擎压缩包或选择本地 UCI/UCCI 可执行文件）".to_string()
    })?;
    let working_dir = engine_state
        .primary
        .working_dir
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .or_else(|| program.parent().map(PathBuf::from));
    let protocol_preference = engine_state
        .primary
        .protocol_pref
        .lock()
        .ok()
        .and_then(|g| *g);
    let eval_file = engine_state
        .primary
        .eval_file
        .lock()
        .ok()
        .and_then(|g| g.clone());
    let budget = engine_state.budget.lock().ok().map(|b| b.clone());

    let mut cfg = EngineConfig::new(program);
    cfg.working_dir = working_dir;
    cfg.protocol_preference = protocol_preference;
    cfg.auto_restart = true;

    let mut started = EngineHost::start(cfg).map_err(|e| format!("启动连线专用引擎失败：{e}"))?;
    if let Some(ef) = eval_file {
        let _ = started.set_option("EvalFile", &ef);
    }
    let default_threads = std::thread::available_parallelism()
        .map(|n| n.get() as u32)
        .unwrap_or(4)
        .saturating_div(2)
        .clamp(1, 8);
    let link_threads = budget
        .as_ref()
        .and_then(|b| b.threads)
        .map(|t| (t / 2).max(1))
        .unwrap_or(default_threads);
    let link_hash = budget
        .as_ref()
        .and_then(|b| b.hash_mb)
        .map(|h| (h / 2).max(32))
        .unwrap_or(128);
    let _ = started.set_option("Threads", &link_threads.to_string());
    let _ = started.set_option("Hash", &link_hash.to_string());
    *host = Some(started);
    Ok(())
}
