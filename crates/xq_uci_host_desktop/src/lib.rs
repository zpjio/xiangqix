//! Desktop UCI engine process host (spawn / line IO / restart).
//!
//! Does not bundle Pikafish. Point `EngineConfig::program` at a local binary
//! (and usually place `pikafish.nnue` beside it or set EvalFile).

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver, Sender};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use xq_uci_wire::{parse_line, BestMove, EngineLine, EngineOption, Info};

#[derive(Clone, Debug)]
pub struct EngineConfig {
    pub program: PathBuf,
    pub working_dir: Option<PathBuf>,
    pub args: Vec<String>,
    /// Auto-restart after unexpected exit (default true).
    pub auto_restart: bool,
}

impl EngineConfig {
    pub fn new(program: impl Into<PathBuf>) -> Self {
        Self {
            program: program.into(),
            working_dir: None,
            args: Vec::new(),
            auto_restart: true,
        }
    }
}

#[derive(Debug)]
pub enum HostError {
    Io(std::io::Error),
    NotRunning,
    Protocol(String),
    Timeout,
}

impl std::fmt::Display for HostError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            HostError::Io(e) => write!(f, "io: {e}"),
            HostError::NotRunning => write!(f, "engine not running"),
            HostError::Protocol(s) => write!(f, "protocol: {s}"),
            HostError::Timeout => write!(f, "timeout"),
        }
    }
}

impl std::error::Error for HostError {}

impl From<std::io::Error> for HostError {
    fn from(value: std::io::Error) -> Self {
        HostError::Io(value)
    }
}

#[derive(Debug)]
enum ReaderMsg {
    Line(String),
    Exited(Option<i32>),
}

/// Blocking UCI host suitable for desktop backends / tests.
pub struct EngineHost {
    config: EngineConfig,
    child: Option<Child>,
    stdin: Option<ChildStdin>,
    rx: Option<Receiver<ReaderMsg>>,
    reader: Option<JoinHandle<()>>,
    /// Options advertised during the last `uci` handshake.
    pub options: Vec<EngineOption>,
    /// `id name` reported during the last handshake (e.g. "Pikafish 2024-09-06").
    engine_name: Option<String>,
}

impl EngineHost {
    pub fn start(config: EngineConfig) -> Result<Self, HostError> {
        let mut host = Self {
            config,
            child: None,
            stdin: None,
            rx: None,
            reader: None,
            options: Vec::new(),
            engine_name: None,
        };
        host.spawn()?;
        host.handshake(Duration::from_secs(10))?;
        Ok(host)
    }

    /// Engine display name captured from the UCI `id name` handshake line.
    pub fn engine_name(&self) -> Option<&str> {
        self.engine_name.as_deref()
    }

    fn spawn(&mut self) -> Result<(), HostError> {
        let mut cmd = Command::new(&self.config.program);
        cmd.args(&self.config.args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if let Some(dir) = &self.config.working_dir {
            cmd.current_dir(dir);
        } else if let Some(parent) = self.config.program.parent() {
            cmd.current_dir(parent);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd.spawn()?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| HostError::Protocol("missing stdout".into()))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| HostError::Protocol("missing stdin".into()))?;

        let (tx, rx): (Sender<ReaderMsg>, Receiver<ReaderMsg>) = mpsc::channel();
        let reader = thread::spawn(move || {
            let mut buf = BufReader::new(stdout);
            let mut line = String::new();
            loop {
                line.clear();
                match buf.read_line(&mut line) {
                    Ok(0) => {
                        let _ = tx.send(ReaderMsg::Exited(None));
                        break;
                    }
                    Ok(_) => {
                        let trimmed = line.trim_end_matches(['\r', '\n']).to_string();
                        if tx.send(ReaderMsg::Line(trimmed)).is_err() {
                            break;
                        }
                    }
                    Err(_) => {
                        let _ = tx.send(ReaderMsg::Exited(None));
                        break;
                    }
                }
            }
        });

        self.child = Some(child);
        self.stdin = Some(stdin);
        self.rx = Some(rx);
        self.reader = Some(reader);
        Ok(())
    }

    fn write_line(&mut self, cmd: &str) -> Result<(), HostError> {
        let stdin = self.stdin.as_mut().ok_or(HostError::NotRunning)?;
        writeln!(stdin, "{cmd}")?;
        stdin.flush()?;
        Ok(())
    }

    fn recv_until(
        &mut self,
        deadline: Instant,
        pred: impl FnMut(&EngineLine) -> bool,
    ) -> Result<EngineLine, HostError> {
        self.recv_until_inner(deadline, self.config.auto_restart, pred)
    }

    fn recv_until_inner(
        &mut self,
        deadline: Instant,
        allow_restart: bool,
        mut pred: impl FnMut(&EngineLine) -> bool,
    ) -> Result<EngineLine, HostError> {
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(HostError::Timeout);
            }
            let rx = self.rx.as_ref().ok_or(HostError::NotRunning)?;
            match rx.recv_timeout(remaining) {
                Ok(ReaderMsg::Line(line)) => {
                    let parsed = parse_line(&line);
                    if pred(&parsed) {
                        return Ok(parsed);
                    }
                }
                Ok(ReaderMsg::Exited(code)) => {
                    self.clear_process();
                    if allow_restart {
                        self.spawn()?;
                        // Handshake uses allow_restart=false so a crashing binary cannot recurse.
                        self.handshake(Duration::from_secs(10))?;
                        return Err(HostError::Protocol(format!(
                            "engine exited ({code:?}); restarted"
                        )));
                    }
                    return Err(HostError::Protocol(format!("engine exited ({code:?})")));
                }
                Err(mpsc::RecvTimeoutError::Timeout) => return Err(HostError::Timeout),
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err(HostError::NotRunning);
                }
            }
        }
    }

    fn handshake(&mut self, timeout: Duration) -> Result<(), HostError> {
        self.options.clear();
        self.write_line("uci")?;
        let deadline = Instant::now() + timeout;
        loop {
            let line = self.recv_until_inner(deadline, false, |_| true)?;
            match line {
                EngineLine::Option(opt) => self.options.push(opt),
                EngineLine::Id { key, value } => {
                    if key == "name" {
                        self.engine_name = Some(value);
                    }
                }
                EngineLine::UciOk => break,
                _ => {}
            }
        }
        self.write_line("isready")?;
        self.recv_until_inner(deadline, false, |l| matches!(l, EngineLine::ReadyOk))?;
        Ok(())
    }

    pub fn is_running(&mut self) -> bool {
        match self.child.as_mut() {
            Some(child) => matches!(child.try_wait(), Ok(None)),
            None => false,
        }
    }

    /// Ensure process is alive; restart + handshake if needed.
    pub fn ensure_alive(&mut self) -> Result<(), HostError> {
        if self.is_running() {
            return Ok(());
        }
        self.clear_process();
        self.spawn()?;
        self.handshake(Duration::from_secs(10))
    }

    pub fn new_game(&mut self) -> Result<(), HostError> {
        self.ensure_alive()?;
        self.write_line("ucinewgame")?;
        self.write_line("isready")?;
        self.recv_until(Instant::now() + Duration::from_secs(5), |l| {
            matches!(l, EngineLine::ReadyOk)
        })?;
        Ok(())
    }

    pub fn position_fen(&mut self, fen: &str, moves: &[&str]) -> Result<(), HostError> {
        self.ensure_alive()?;
        if moves.is_empty() {
            self.write_line(&format!("position fen {fen}"))?;
        } else {
            self.write_line(&format!("position fen {fen} moves {}", moves.join(" ")))?;
        }
        Ok(())
    }

    pub fn set_option(&mut self, name: &str, value: &str) -> Result<(), HostError> {
        self.ensure_alive()?;
        self.write_line(&format!("setoption name {name} value {value}"))
    }

    /// UCI thinktype: 0=movetime(sec→ms), 1=depth, 2=nodes (approx via movetime fallback).
    pub fn go_thinktype(
        &mut self,
        thinktype: u8,
        thinktime_sec: u64,
        thinkdepth: u32,
        timeout: Duration,
    ) -> Result<(BestMove, Vec<Info>), HostError> {
        self.ensure_alive()?;
        let cmd = match thinktype {
            1 => format!("go depth {thinkdepth}"),
            _ => {
                let ms = thinktime_sec.saturating_mul(1000).max(50);
                format!("go movetime {ms}")
            }
        };
        self.write_line(&cmd)?;
        self.collect_go(timeout)
    }

    /// Go movetime; return bestmove and infos collected (MultiPV friendly).
    pub fn go_movetime(
        &mut self,
        movetime_ms: u64,
        timeout: Duration,
    ) -> Result<(BestMove, Option<Info>), HostError> {
        let (bm, infos) = self.go_movetime_infos(movetime_ms, timeout)?;
        Ok((bm, infos.into_iter().next_back()))
    }

    pub fn go_movetime_infos(
        &mut self,
        movetime_ms: u64,
        timeout: Duration,
    ) -> Result<(BestMove, Vec<Info>), HostError> {
        self.ensure_alive()?;
        self.write_line(&format!("go movetime {movetime_ms}"))?;
        self.collect_go(timeout)
    }

    fn collect_go(&mut self, timeout: Duration) -> Result<(BestMove, Vec<Info>), HostError> {
        let deadline = Instant::now() + timeout;
        let mut infos = Vec::new();
        loop {
            let line = self.recv_until(deadline, |_| true)?;
            match line {
                EngineLine::Info(info) => infos.push(info),
                EngineLine::BestMove(bm) => return Ok((bm, infos)),
                _ => {}
            }
        }
    }

    /// Start depth-capped search without collecting; caller drains with
    /// [`poll_line`] so `info` lines can be streamed as they arrive.
    pub fn go_depth(&mut self, depth: u32) -> Result<(), HostError> {
        self.ensure_alive()?;
        self.write_line(&format!("go depth {depth}"))
    }

    /// Start infinite search; caller drains with [`poll_line`] / [`stop`].
    pub fn go_infinite(&mut self) -> Result<(), HostError> {
        self.ensure_alive()?;
        self.write_line("go infinite")
    }

    /// Start time-capped search without collecting; caller drains with
    /// [`poll_line`] so `info` lines can be streamed until `bestmove`.
    pub fn go_movetime_start(&mut self, movetime_ms: u64) -> Result<(), HostError> {
        self.ensure_alive()?;
        self.write_line(&format!("go movetime {movetime_ms}"))
    }

    /// Non-blocking poll of one engine line (timeout).
    pub fn poll_line(&mut self, timeout: Duration) -> Result<Option<EngineLine>, HostError> {
        let rx = self.rx.as_ref().ok_or(HostError::NotRunning)?;
        match rx.recv_timeout(timeout) {
            Ok(ReaderMsg::Line(line)) => Ok(Some(parse_line(&line))),
            Ok(ReaderMsg::Exited(code)) => {
                self.clear_process();
                Err(HostError::Protocol(format!("engine exited ({code:?})")))
            }
            Err(mpsc::RecvTimeoutError::Timeout) => Ok(None),
            Err(mpsc::RecvTimeoutError::Disconnected) => Err(HostError::NotRunning),
        }
    }

    pub fn stop(&mut self) -> Result<(), HostError> {
        if self.is_running() {
            let _ = self.write_line("stop");
        }
        Ok(())
    }

    pub fn listed_options(&self) -> &[EngineOption] {
        &self.options
    }

    pub fn quit(mut self) -> Result<(), HostError> {
        if self.is_running() {
            let _ = self.write_line("quit");
            if let Some(mut child) = self.child.take() {
                let _ = child.wait_timeout_soft(Duration::from_secs(2));
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        self.clear_process();
        Ok(())
    }

    fn clear_process(&mut self) {
        self.stdin = None;
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        self.rx = None;
        if let Some(h) = self.reader.take() {
            let _ = h.join();
        }
    }
}

impl Drop for EngineHost {
    fn drop(&mut self) {
        if self.is_running() {
            let _ = self.write_line("quit");
        }
        self.clear_process();
    }
}

trait WaitSoft {
    fn wait_timeout_soft(
        &mut self,
        dur: Duration,
    ) -> std::io::Result<Option<std::process::ExitStatus>>;
}

impl WaitSoft for Child {
    fn wait_timeout_soft(
        &mut self,
        dur: Duration,
    ) -> std::io::Result<Option<std::process::ExitStatus>> {
        let start = Instant::now();
        loop {
            if let Some(status) = self.try_wait()? {
                return Ok(Some(status));
            }
            if start.elapsed() >= dur {
                return Ok(None);
            }
            thread::sleep(Duration::from_millis(20));
        }
    }
}

/// Resolve engine from `XIANGQIX_ENGINE` or local `engines/` / cwd (never vendored).
pub fn resolve_default_engine() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("XIANGQIX_ENGINE") {
        let path = PathBuf::from(p);
        if path.exists() {
            return Some(path);
        }
    }
    let candidates = [
        "./engines/Pikafish-Linux-x86-64-universal",
        "./engines/pikafish",
        "./engines/Pikafish.exe",
        "./Pikafish",
        "./Pikafish.exe",
    ];
    candidates
        .into_iter()
        .map(PathBuf::from)
        .find(|p| p.exists())
}

/// Prefer an explicit user path when it exists; else [`resolve_default_engine`].
pub fn resolve_engine(explicit: Option<&Path>) -> Option<PathBuf> {
    if let Some(p) = explicit {
        if p.exists() {
            return Some(p.to_path_buf());
        }
    }
    resolve_default_engine()
}

pub fn engine_dir(program: &Path) -> PathBuf {
    program
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."))
}

#[cfg(test)]
mod tests {
    use super::*;

    const START: &str = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1";

    fn maybe_config() -> Option<EngineConfig> {
        let program = resolve_default_engine()?;
        let mut cfg = EngineConfig::new(program.clone());
        cfg.working_dir = Some(engine_dir(&program));
        Some(cfg)
    }

    #[test]
    fn spawn_and_bestmove() {
        let Some(cfg) = maybe_config() else {
            eprintln!("skip: set XIANGQIX_ENGINE to a Pikafish binary");
            return;
        };
        let mut host = match EngineHost::start(cfg) {
            Ok(h) => h,
            Err(e) => {
                eprintln!("skip start ({e}); need runnable engine for this arch");
                return;
            }
        };
        host.new_game().expect("new game");
        host.position_fen(START, &[]).expect("position");
        let (bm, info) = host.go_movetime(200, Duration::from_secs(30)).expect("go");
        assert!(!bm.mv.is_empty(), "empty bestmove");
        assert!(bm.mv.len() >= 4);
        eprintln!("bestmove={} info={info:?}", bm.mv);
        host.quit().ok();
    }

    #[test]
    fn restart_after_kill() {
        let Some(cfg) = maybe_config() else {
            eprintln!("skip: set XIANGQIX_ENGINE");
            return;
        };
        let mut host = match EngineHost::start(cfg) {
            Ok(h) => h,
            Err(e) => {
                eprintln!("skip start ({e})");
                return;
            }
        };
        host.clear_process();
        host.ensure_alive().expect("restart");
        host.position_fen(START, &[]).expect("position");
        let (bm, _) = host
            .go_movetime(100, Duration::from_secs(30))
            .expect("go after restart");
        assert!(!bm.mv.is_empty());
        host.quit().ok();
    }

    #[cfg(unix)]
    #[test]
    fn immediate_exit_does_not_recurse_on_start() {
        let mut cfg = EngineConfig::new("/bin/sh");
        cfg.args = vec!["-c".to_string(), "exit 1".to_string()];
        cfg.auto_restart = true;
        let res = EngineHost::start(cfg);
        assert!(res.is_err(), "expected failing start without recursion");
    }
}
