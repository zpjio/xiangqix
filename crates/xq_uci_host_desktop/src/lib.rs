//! Desktop UCI engine process host (spawn / line IO / restart).
//!
//! Does not bundle an external engine. Point `EngineConfig::program` at a local binary
//! (and usually place its evaluation weights beside it or set EvalFile).

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

mod os_guard;

pub use xq_uci_wire::EngineProtocol;
use xq_uci_wire::{parse_line, BestMove, EngineLine, EngineOption, Info};

const STDERR_RING_CAP: usize = 40;
/// Bound stdout reader → host queue so a chatty/malicious engine cannot OOM the host.
const STDOUT_CHANNEL_CAP: usize = 4096;

fn is_critical_engine_line(line: &str) -> bool {
    let t = line.trim_start();
    t.starts_with("bestmove")
        || t.starts_with("nobestmove")
        || t.starts_with("uciok")
        || t.starts_with("ucciok")
        || t.starts_with("readyok")
        || t.starts_with("id ")
        || t.starts_with("option ")
}

fn enqueue_stdout_line(tx: &SyncSender<ReaderMsg>, line: String) -> bool {
    match tx.try_send(ReaderMsg::Line(line.clone())) {
        Ok(()) => true,
        Err(TrySendError::Disconnected(_)) => false,
        Err(TrySendError::Full(_)) => {
            if is_critical_engine_line(&line) {
                // Block briefly so handshake / bestmove are not lost under backpressure.
                tx.send(ReaderMsg::Line(line)).is_ok()
            } else {
                // Drop surplus info lines.
                true
            }
        }
    }
}

const MAX_UCI_LINE_BYTES: usize = 64 * 1024;
const MAX_COLLECTED_INFOS: usize = 4096;

fn read_line_capped<R: BufRead>(reader: &mut R, out: &mut Vec<u8>) -> std::io::Result<usize> {
    out.clear();
    let mut total = 0usize;
    loop {
        let buf = reader.fill_buf()?;
        if buf.is_empty() {
            return Ok(total);
        }
        if let Some(pos) = buf.iter().position(|&b| b == b'\n') {
            let take = pos + 1;
            let room = MAX_UCI_LINE_BYTES.saturating_sub(out.len());
            if room > 0 {
                out.extend_from_slice(&buf[..take.min(room)]);
            }
            reader.consume(take);
            total = total.saturating_add(take);
            return Ok(total);
        }
        let len = buf.len();
        let room = MAX_UCI_LINE_BYTES.saturating_sub(out.len());
        if room > 0 {
            out.extend_from_slice(&buf[..len.min(room)]);
        }
        reader.consume(len);
        total = total.saturating_add(len);
    }
}

fn push_capped_info(infos: &mut Vec<Info>, info: Info) {
    if infos.len() >= MAX_COLLECTED_INFOS {
        infos.drain(..MAX_COLLECTED_INFOS / 2);
    }
    infos.push(info);
}

#[derive(Clone, Debug)]
pub struct EngineConfig {
    pub program: PathBuf,
    pub working_dir: Option<PathBuf>,
    pub args: Vec<String>,
    /// Auto-restart after unexpected exit (default true).
    pub auto_restart: bool,
    /// Explicit protocol override (`None` = auto-detect UCI first, fallback UCCI).
    pub protocol_preference: Option<EngineProtocol>,
}

impl EngineConfig {
    pub fn new(program: impl Into<PathBuf>) -> Self {
        Self {
            program: program.into(),
            working_dir: None,
            args: Vec::new(),
            auto_restart: true,
            protocol_preference: None,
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

/// Lightweight write-only control handle decoupled from blocking stdout reads.
#[derive(Clone)]
pub struct EngineControl {
    stdin: Arc<Mutex<Option<ChildStdin>>>,
}

impl EngineControl {
    pub fn write_cmd(&self, cmd: &str) -> Result<(), HostError> {
        if cmd.contains(['\r', '\n', '\0']) {
            return Err(HostError::Protocol(
                "UCI/UCCI command must not contain newline or NUL characters".into(),
            ));
        }
        let mut guard = self
            .stdin
            .lock()
            .map_err(|_| HostError::Protocol("stdin lock poisoned".into()))?;
        let stdin = guard.as_mut().ok_or(HostError::NotRunning)?;
        writeln!(stdin, "{cmd}")?;
        stdin.flush()?;
        Ok(())
    }

    /// Immediately send `stop` without waiting for stdout/reader locks.
    pub fn stop(&self) -> Result<(), HostError> {
        match self.write_cmd("stop") {
            Ok(()) | Err(HostError::NotRunning) => Ok(()),
            Err(HostError::Io(e)) if e.kind() == std::io::ErrorKind::BrokenPipe => Ok(()),
            Err(e) => Err(e),
        }
    }
}

/// Blocking UCI host suitable for desktop backends / tests.
pub struct EngineHost {
    config: EngineConfig,
    child: Option<Child>,
    stdin: Arc<Mutex<Option<ChildStdin>>>,
    rx: Option<Receiver<ReaderMsg>>,
    reader: Option<JoinHandle<()>>,
    stderr_reader: Option<JoinHandle<()>>,
    stderr_lines: Arc<Mutex<VecDeque<String>>>,
    applied_options: Vec<(String, String)>,
    /// Options advertised during the last `uci`/`ucci` handshake.
    pub options: Vec<EngineOption>,
    /// `id name` reported during the last handshake (e.g. "Example Engine 2024-09-06").
    engine_name: Option<String>,
    /// Protocol negotiated for this running process (`Uci` or `Ucci`).
    detected_protocol: EngineProtocol,
    /// True while a `go ...` search command is in flight and `bestmove` has not yet been read.
    searching: bool,
}

impl EngineHost {
    pub fn start(config: EngineConfig) -> Result<Self, HostError> {
        Self::start_with_timeout(config, Duration::from_secs(10))
    }

    /// `start` with a caller-controlled handshake timeout (also used by tests).
    ///
    /// A failed handshake must never leave the spawned engine alive: on macOS
    /// there is no parent-death guard, and an orphan `--builtin-engine` child
    /// holding its stdin pipe makes the next e2e run time out. Reap the child
    /// before returning the error instead of relying on `Drop` timing at the
    /// call site (which does not run at all if the host process is killed).
    fn start_with_timeout(config: EngineConfig, timeout: Duration) -> Result<Self, HostError> {
        let mut host = Self {
            config,
            child: None,
            stdin: Arc::new(Mutex::new(None)),
            rx: None,
            reader: None,
            stderr_reader: None,
            stderr_lines: Arc::new(Mutex::new(VecDeque::with_capacity(STDERR_RING_CAP))),
            applied_options: Vec::new(),
            options: Vec::new(),
            engine_name: None,
            detected_protocol: EngineProtocol::Uci,
            searching: false,
        };
        host.spawn()?;
        if let Err(err) = host.handshake(timeout) {
            host.clear_process();
            return Err(err);
        }
        Ok(host)
    }

    /// Return a lock-free-from-reads control handle sharing this host's stdin.
    pub fn control(&self) -> EngineControl {
        EngineControl {
            stdin: Arc::clone(&self.stdin),
        }
    }

    /// Recent stderr lines (up to 40) emitted by the engine process.
    pub fn stderr_tail(&self) -> String {
        let Ok(guard) = self.stderr_lines.lock() else {
            return String::new();
        };
        guard.iter().cloned().collect::<Vec<_>>().join(" | ")
    }

    /// Engine display name captured from the UCI/UCCI `id name` handshake line.
    pub fn engine_name(&self) -> Option<&str> {
        self.engine_name.as_deref()
    }

    /// Negotiated protocol (`uci` or `ucci`) for this host.
    pub fn protocol(&self) -> EngineProtocol {
        self.detected_protocol
    }

    /// True when a `go` search is currently in flight and `bestmove` has not yet been read.
    pub fn is_searching(&self) -> bool {
        self.searching
    }

    /// True if `setoption` for `name` has ever been recorded on this host instance.
    pub fn has_applied_option(&self, name: &str) -> bool {
        self.applied_options
            .iter()
            .any(|(k, _)| k.eq_ignore_ascii_case(name))
    }

    fn spawn(&mut self) -> Result<(), HostError> {
        let mut cmd = Command::new(&self.config.program);
        cmd.args(&self.config.args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(dir) = &self.config.working_dir {
            cmd.current_dir(dir);
        } else if let Some(parent) = self.config.program.parent() {
            cmd.current_dir(parent);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
            cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
        }

        let mut child = os_guard::spawn_guarded(cmd)?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| HostError::Protocol("missing stdout".into()))?;
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| HostError::Protocol("missing stdin".into()))?;
        let stderr = child.stderr.take();

        if let Ok(mut buf) = self.stderr_lines.lock() {
            buf.clear();
        }
        let stderr_ring = Arc::clone(&self.stderr_lines);
        let stderr_reader = stderr.map(|err_pipe| {
            thread::spawn(move || {
                let mut buf = BufReader::new(err_pipe);
                let mut line_bytes = Vec::new();
                loop {
                    match read_line_capped(&mut buf, &mut line_bytes) {
                        Ok(0) | Err(_) => break,
                        Ok(_) => {
                            let line = String::from_utf8_lossy(&line_bytes);
                            let trimmed = line.trim_end_matches(['\r', '\n']).trim().to_string();
                            if !trimmed.is_empty() {
                                if let Ok(mut ring) = stderr_ring.lock() {
                                    if ring.len() >= STDERR_RING_CAP {
                                        ring.pop_front();
                                    }
                                    ring.push_back(trimmed);
                                }
                            }
                        }
                    }
                }
            })
        });

        let (tx, rx) = mpsc::sync_channel::<ReaderMsg>(STDOUT_CHANNEL_CAP);
        let reader = thread::spawn(move || {
            let mut buf = BufReader::new(stdout);
            let mut line_bytes = Vec::new();
            loop {
                match read_line_capped(&mut buf, &mut line_bytes) {
                    Ok(0) => {
                        let _ = tx.send(ReaderMsg::Exited(None));
                        break;
                    }
                    Ok(_) => {
                        let line = String::from_utf8_lossy(&line_bytes);
                        let trimmed = line.trim_end_matches(['\r', '\n']).to_string();
                        if !enqueue_stdout_line(&tx, trimmed) {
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
        if let Ok(mut guard) = self.stdin.lock() {
            *guard = Some(stdin);
        }
        self.rx = Some(rx);
        self.reader = Some(reader);
        self.stderr_reader = stderr_reader;
        self.searching = false;
        Ok(())
    }

    fn write_line(&mut self, cmd: &str) -> Result<(), HostError> {
        match self.control().write_cmd(cmd) {
            Ok(()) => Ok(()),
            Err(HostError::Io(e)) if e.kind() == std::io::ErrorKind::BrokenPipe => {
                let (code, signal) = self.capture_exit_info(None);
                if code.is_some() || signal.is_some() {
                    Err(HostError::Protocol(
                        self.format_exit_message(code, signal, false),
                    ))
                } else {
                    Err(HostError::Io(e))
                }
            }
            Err(e) => Err(e),
        }
    }

    fn capture_exit_info(&mut self, fallback: Option<i32>) -> (Option<i32>, Option<i32>) {
        if fallback.is_some() {
            return (fallback, None);
        }
        let status = self.child.as_mut().and_then(|c| {
            c.wait_timeout_soft(Duration::from_millis(80))
                .ok()
                .flatten()
        });
        let code = status.as_ref().and_then(|s| s.code());
        #[cfg(unix)]
        let signal = status
            .as_ref()
            .and_then(std::os::unix::process::ExitStatusExt::signal);
        #[cfg(not(unix))]
        let signal = None;
        (code, signal)
    }

    fn format_exit_message(
        &self,
        code: Option<i32>,
        signal: Option<i32>,
        restarted: bool,
    ) -> String {
        let tail = self.stderr_tail();
        let mut msg = match (code, signal) {
            (Some(c), _) => format!("engine exited (code {c})"),
            (None, Some(sig)) => format!("engine exited (signal {sig})"),
            (None, None) => "engine exited (None)".to_string(),
        };
        if restarted {
            msg.push_str("; restarted");
        }
        if !tail.is_empty() {
            msg.push_str(&format!(" | stderr: {tail}"));
        }
        msg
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
                    if matches!(parsed, EngineLine::BestMove(_)) {
                        self.searching = false;
                    }
                    if pred(&parsed) {
                        return Ok(parsed);
                    }
                }
                Ok(ReaderMsg::Exited(code)) => {
                    let (real_code, real_sig) = self.capture_exit_info(code);
                    let msg = self.format_exit_message(real_code, real_sig, allow_restart);
                    self.clear_process();
                    if allow_restart {
                        self.spawn()?;
                        // Handshake & replay use allow_restart=false so a crashing binary cannot recurse.
                        self.handshake(Duration::from_secs(10))?;
                        self.replay_applied_options()?;
                    }
                    return Err(HostError::Protocol(msg));
                }
                Err(mpsc::RecvTimeoutError::Timeout) => return Err(HostError::Timeout),
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err(HostError::NotRunning);
                }
            }
        }
    }

    fn handshake_single(
        &mut self,
        proto: EngineProtocol,
        initial_timeout: Duration,
        max_timeout: Duration,
    ) -> Result<(), HostError> {
        self.options.clear();
        self.engine_name = None;
        let init_cmd = match proto {
            EngineProtocol::Uci => "uci",
            EngineProtocol::Ucci => "ucci",
        };
        self.write_line(init_cmd)?;
        let started = Instant::now();
        let mut deadline = started + initial_timeout;
        let max_deadline = started + max_timeout;
        loop {
            let line = self.recv_until_inner(deadline, false, |_| true)?;
            match line {
                EngineLine::Option(opt) => {
                    deadline = max_deadline;
                    self.options.push(opt);
                }
                EngineLine::Id { key, value } => {
                    deadline = max_deadline;
                    if key == "name" {
                        self.engine_name = Some(value);
                    }
                }
                EngineLine::UciOk if proto == EngineProtocol::Uci => break,
                EngineLine::UcciOk if proto == EngineProtocol::Ucci => break,
                _ => {}
            }
        }
        self.detected_protocol = proto;
        if proto == EngineProtocol::Ucci
            && self
                .options
                .iter()
                .any(|o| o.name.eq_ignore_ascii_case("usemillisec"))
        {
            self.write_line("setoption usemillisec true")?;
        }
        self.wait_ready_for_protocol(max_deadline)?;
        Ok(())
    }

    fn wait_ready_for_protocol(&mut self, deadline: Instant) -> Result<(), HostError> {
        self.write_line("isready")?;
        match self.detected_protocol {
            EngineProtocol::Uci => {
                self.recv_until_inner(deadline, false, |l| matches!(l, EngineLine::ReadyOk))?;
                Ok(())
            }
            EngineProtocol::Ucci => {
                // Legacy UCCI engines may not answer `isready` after `ucciok`.
                let ready_deadline = (Instant::now() + Duration::from_millis(800)).min(deadline);
                match self
                    .recv_until_inner(ready_deadline, false, |l| matches!(l, EngineLine::ReadyOk))
                {
                    Ok(_) | Err(HostError::Timeout) => Ok(()),
                    Err(e) => Err(e),
                }
            }
        }
    }

    fn handshake(&mut self, timeout: Duration) -> Result<(), HostError> {
        if let Some(proto) = self.config.protocol_preference {
            return self.handshake_single(proto, timeout, timeout);
        }
        let uci_probe_timeout = timeout.min(Duration::from_millis(1500));
        match self.handshake_single(EngineProtocol::Uci, uci_probe_timeout, timeout) {
            Ok(()) => Ok(()),
            Err(HostError::Timeout | HostError::Protocol(_)) => {
                // Always restart before trying UCCI so a slow pure-UCI process
                // is never fed a second handshake protocol on the same stdin.
                self.clear_process();
                self.spawn()?;
                let ucci_timeout = timeout
                    .saturating_sub(uci_probe_timeout)
                    .max(Duration::from_millis(2500));
                self.handshake_single(EngineProtocol::Ucci, ucci_timeout, ucci_timeout)
            }
            Err(e) => Err(e),
        }
    }

    fn record_option(&mut self, name: &str, value: &str) {
        if let Some((_, v)) = self
            .applied_options
            .iter_mut()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
        {
            *v = value.to_string();
        } else {
            self.applied_options
                .push((name.to_string(), value.to_string()));
        }
    }

    fn format_set_option(&self, name: &str, value: &str) -> String {
        match self.detected_protocol {
            EngineProtocol::Uci => format!("setoption name {name} value {value}"),
            EngineProtocol::Ucci => {
                let candidate = match name.to_ascii_lowercase().as_str() {
                    "hash" | "hashsize" => "hashsize",
                    "threads" => "threads",
                    "multipv" => "multipv",
                    "evalfile" => "evalfile",
                    "ponder" => "ponder",
                    _ => name,
                };
                let resolved = self
                    .options
                    .iter()
                    .find(|o| {
                        o.name.eq_ignore_ascii_case(candidate) || o.name.eq_ignore_ascii_case(name)
                    })
                    .map(|o| o.name.as_str())
                    .unwrap_or(candidate);
                format!("setoption {resolved} {value}")
            }
        }
    }

    fn go_movetime_cmd(&self, movetime_ms: u64) -> String {
        match self.detected_protocol {
            EngineProtocol::Uci => format!("go movetime {movetime_ms}"),
            EngineProtocol::Ucci => format!("go time {movetime_ms} movestogo 1"),
        }
    }

    fn replay_applied_options(&mut self) -> Result<(), HostError> {
        if self.applied_options.is_empty() {
            return Ok(());
        }
        let cached = self.applied_options.clone();
        for (name, value) in &cached {
            let cmd = self.format_set_option(name, value);
            self.write_line(&cmd)?;
        }
        self.wait_ready_for_protocol(Instant::now() + Duration::from_secs(5))?;
        Ok(())
    }

    pub fn is_running(&mut self) -> bool {
        match self.child.as_mut() {
            Some(child) => matches!(child.try_wait(), Ok(None)),
            None => false,
        }
    }

    /// Ensure process is alive; restart + handshake + replay cached options if needed.
    pub fn ensure_alive(&mut self) -> Result<(), HostError> {
        if self.is_running() {
            return Ok(());
        }
        self.clear_process();
        self.spawn()?;
        self.handshake(Duration::from_secs(10))?;
        self.replay_applied_options()
    }

    pub fn new_game(&mut self) -> Result<(), HostError> {
        self.ensure_alive()?;
        let cmd = match self.detected_protocol {
            EngineProtocol::Uci => "ucinewgame",
            EngineProtocol::Ucci => "uccinewgame",
        };
        self.write_line(cmd)?;
        self.wait_ready_for_protocol(Instant::now() + Duration::from_secs(5))?;
        Ok(())
    }

    pub fn position_fen(&mut self, fen: &str, moves: &[&str]) -> Result<(), HostError> {
        if fen.contains(['\r', '\n', '\0']) || moves.iter().any(|m| m.contains(['\r', '\n', '\0']))
        {
            return Err(HostError::Protocol(
                "position command arguments must not contain newline or NUL".into(),
            ));
        }
        self.ensure_alive()?;
        if moves.is_empty() {
            self.write_line(&format!("position fen {fen}"))?;
        } else {
            self.write_line(&format!("position fen {fen} moves {}", moves.join(" ")))?;
        }
        Ok(())
    }

    /// Send `eval` then `isready`, and return the `info string` line that reports `mode=`.
    /// The engine processes both on its worker queue, so this observes the eval mode after
    /// a preceding `EvalFile` / `Use NNUE` option.
    pub fn eval_mode_line(&mut self, timeout: Duration) -> Result<String, HostError> {
        self.ensure_alive()?;
        self.write_line("eval")?;
        self.write_line("isready")?;
        let deadline = Instant::now() + timeout;
        let mut mode_line = None;
        loop {
            match self.recv_until(deadline, |_| true)? {
                EngineLine::Info(info) => {
                    if let Some(text) = info.string.filter(|s| s.contains("mode=")) {
                        mode_line = Some(text);
                    }
                }
                EngineLine::ReadyOk => {
                    return mode_line.ok_or_else(|| {
                        HostError::Protocol("引擎未返回 eval mode（无法确认权重是否加载）".into())
                    });
                }
                _ => {}
            }
        }
    }

    pub fn set_option(&mut self, name: &str, value: &str) -> Result<(), HostError> {
        if name.contains(['\r', '\n', '\0']) || value.contains(['\r', '\n', '\0']) {
            return Err(HostError::Protocol(
                "option name/value must not contain newline or NUL".into(),
            ));
        }
        self.ensure_alive()?;
        self.record_option(name, value);
        let cmd = self.format_set_option(name, value);
        self.write_line(&cmd)
    }

    /// Send `setoption` only if the engine process does not already have this exact
    /// option value applied. Avoids redundant per-move `MultiPV`/`Ponder` synchronization.
    pub fn set_option_if_changed(&mut self, name: &str, value: &str) -> Result<(), HostError> {
        if name.contains(['\r', '\n', '\0']) || value.contains(['\r', '\n', '\0']) {
            return Err(HostError::Protocol(
                "option name/value must not contain newline or NUL".into(),
            ));
        }
        self.ensure_alive()?;
        if self
            .applied_options
            .iter()
            .any(|(k, v)| k.eq_ignore_ascii_case(name) && v == value)
        {
            return Ok(());
        }
        self.record_option(name, value);
        let cmd = self.format_set_option(name, value);
        self.write_line(&cmd)
    }

    /// UCI/UCCI thinktype: 0=movetime(sec→ms), 1=depth, 2=nodes (approx via movetime fallback).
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
                self.go_movetime_cmd(ms)
            }
        };
        self.write_line(&cmd)?;
        self.searching = true;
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
        let cmd = self.go_movetime_cmd(movetime_ms);
        self.write_line(&cmd)?;
        self.searching = true;
        self.collect_go(timeout)
    }

    fn collect_go(&mut self, timeout: Duration) -> Result<(BestMove, Vec<Info>), HostError> {
        let deadline = Instant::now() + timeout;
        let mut infos = Vec::new();
        loop {
            match self.recv_until(deadline, |_| true) {
                Ok(EngineLine::Info(info)) => push_capped_info(&mut infos, info),
                Ok(EngineLine::BestMove(bm)) => return Ok((bm, infos)),
                Ok(_) => {}
                // The wait budget expired while `go` was still running. Stop the
                // search and keep the best move of the last finished iteration.
                // Dropping the result leaves play-vs-engine with a finished
                // "thinking" spinner and no move on the board.
                Err(HostError::Timeout) => return self.finish_search_on_timeout(infos),
                Err(e) => return Err(e),
            }
        }
    }

    fn finish_search_on_timeout(
        &mut self,
        mut infos: Vec<Info>,
    ) -> Result<(BestMove, Vec<Info>), HostError> {
        if self.is_running() && self.searching {
            let _ = self.write_line("stop");
        }
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            match self.recv_until(deadline, |_| true) {
                Ok(EngineLine::Info(info)) => push_capped_info(&mut infos, info),
                Ok(EngineLine::BestMove(bm)) => return Ok((bm, infos)),
                Ok(_) => {}
                Err(e) => return Err(e),
            }
        }
    }

    /// Start depth-capped search without collecting; caller drains with
    /// [`poll_line`] so `info` lines can be streamed as they arrive.
    pub fn go_depth(&mut self, depth: u32) -> Result<(), HostError> {
        self.ensure_alive()?;
        self.write_line(&format!("go depth {depth}"))?;
        self.searching = true;
        Ok(())
    }

    /// Start infinite search; caller drains with [`poll_line`] / [`stop`].
    pub fn go_infinite(&mut self) -> Result<(), HostError> {
        self.ensure_alive()?;
        self.write_line("go infinite")?;
        self.searching = true;
        Ok(())
    }

    /// Start time-capped search without collecting; caller drains with
    /// [`poll_line`] so `info` lines can be streamed until `bestmove`.
    pub fn go_movetime_start(&mut self, movetime_ms: u64) -> Result<(), HostError> {
        self.ensure_alive()?;
        let cmd = self.go_movetime_cmd(movetime_ms);
        self.write_line(&cmd)?;
        self.searching = true;
        Ok(())
    }

    /// Non-blocking poll of one engine line (timeout).
    pub fn poll_line(&mut self, timeout: Duration) -> Result<Option<EngineLine>, HostError> {
        let rx = self.rx.as_ref().ok_or(HostError::NotRunning)?;
        match rx.recv_timeout(timeout) {
            Ok(ReaderMsg::Line(line)) => {
                let parsed = parse_line(&line);
                if matches!(parsed, EngineLine::BestMove(_)) {
                    self.searching = false;
                }
                Ok(Some(parsed))
            }
            Ok(ReaderMsg::Exited(code)) => {
                let (real_code, real_sig) = self.capture_exit_info(code);
                let msg = self.format_exit_message(real_code, real_sig, false);
                self.clear_process();
                Err(HostError::Protocol(msg))
            }
            Err(mpsc::RecvTimeoutError::Timeout) => Ok(None),
            Err(mpsc::RecvTimeoutError::Disconnected) => Err(HostError::NotRunning),
        }
    }

    pub fn stop(&mut self) -> Result<(), HostError> {
        if self.is_running() && self.searching {
            let _ = self.write_line("stop");
        }
        Ok(())
    }

    /// Stop an active search and drain trailing output; force-restarts if wedged.
    /// When the engine is already idle (`!self.searching`), drains any queued
    /// stdout lines and returns immediately without stalling or restarting.
    pub fn stop_and_drain(&mut self, timeout: Duration) -> Result<(), HostError> {
        if !self.is_running() {
            self.searching = false;
            return Ok(());
        }
        while let Ok(Some(_)) = self.poll_line(Duration::ZERO) {}
        if !self.searching {
            return Ok(());
        }
        let _ = self.write_line("stop");
        let deadline = Instant::now() + timeout;
        let mut got_bestmove = false;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            let slice = remaining.min(Duration::from_millis(5));
            match self.poll_line(slice) {
                Ok(Some(EngineLine::BestMove(_))) => {
                    got_bestmove = true;
                    break;
                }
                Ok(Some(_)) | Ok(None) => {}
                Err(_) => {
                    self.clear_process();
                    return self.ensure_alive();
                }
            }
        }
        if !got_bestmove {
            self.clear_process();
            self.ensure_alive()?;
        } else {
            while let Ok(Some(_)) = self.poll_line(Duration::ZERO) {}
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
        self.searching = false;
        if let Ok(mut guard) = self.stdin.lock() {
            *guard = None;
        }
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        self.rx = None;
        // Wait briefly for reader threads to observe EOF; detach if an external grandchild
        // inherited stdout/stderr so app shutdown or engine switching can never deadlock.
        for h in [self.reader.take(), self.stderr_reader.take()]
            .into_iter()
            .flatten()
        {
            let deadline = Instant::now() + Duration::from_millis(250);
            while !h.is_finished() && Instant::now() < deadline {
                thread::sleep(Duration::from_millis(5));
            }
            if h.is_finished() {
                let _ = h.join();
            }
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
        "./engines/uci-engine-Linux-x86-64-universal",
        "./engines/uci-engine",
        "./engines/uci-engine.exe",
        "./uci-engine",
        "./uci-engine.exe",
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

    /// A failed handshake must reap the child process. Otherwise an orphan
    /// `--builtin-engine` left by an interrupted e2e run holds its stdin pipe
    /// and makes the next run time out (macOS has no parent-death guard).
    #[cfg(unix)]
    #[test]
    fn failed_handshake_reaps_engine_child() {
        use std::fs;

        let pid_file =
            std::env::temp_dir().join(format!("xq_uci_host_handshake_{}.pid", std::process::id()));
        let _ = fs::remove_file(&pid_file);
        // `exec` keeps the recorded pid on the process we spawn (no grandchild).
        let script = format!("echo $$ > '{}'; exec sleep 10", pid_file.display());
        let mut cfg = EngineConfig::new("/bin/sh");
        cfg.args = vec!["-c".to_string(), script];
        cfg.protocol_preference = Some(EngineProtocol::Uci);
        cfg.auto_restart = false;

        let err = EngineHost::start_with_timeout(cfg, Duration::from_millis(250))
            .err()
            .expect("handshake against a silent engine must fail");
        assert!(
            matches!(
                err,
                HostError::Timeout | HostError::NotRunning | HostError::Protocol(_)
            ),
            "unexpected error: {err}"
        );

        let mut recorded = None;
        for _ in 0..20 {
            if let Ok(text) = fs::read_to_string(&pid_file) {
                recorded = Some(text);
                break;
            }
            thread::sleep(Duration::from_millis(25));
        }
        let pid: i32 = recorded
            .expect("fake engine recorded its pid")
            .trim()
            .parse()
            .expect("valid pid");
        let _ = fs::remove_file(&pid_file);
        let alive = std::process::Command::new("kill")
            .args(["-0", &pid.to_string()])
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        assert!(!alive, "engine child {pid} survived a failed handshake");
    }

    const START: &str = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1";

    #[test]
    fn critical_engine_lines_are_recognized() {
        assert!(is_critical_engine_line("bestmove h2e2"));
        assert!(is_critical_engine_line("  uciok"));
        assert!(is_critical_engine_line("ucciok"));
        assert!(is_critical_engine_line("readyok"));
        assert!(is_critical_engine_line("id name Mock"));
        assert!(is_critical_engine_line("option name Threads type spin"));
        assert!(!is_critical_engine_line("info depth 12 score cp 20"));
    }

    #[test]
    fn enqueue_drops_info_when_channel_full_keeps_bestmove() {
        let (tx, rx) = mpsc::sync_channel::<ReaderMsg>(1);
        assert!(enqueue_stdout_line(&tx, "info depth 1".into()));
        // Fill is already at cap; next info should be dropped without blocking.
        assert!(enqueue_stdout_line(&tx, "info depth 2".into()));
        // Critical line may block until consumer drains — do so on another thread.
        let tx2 = tx.clone();
        let join = thread::spawn(move || enqueue_stdout_line(&tx2, "bestmove a0a1".into()));
        // Drain the buffered info so the blocking bestmove send can complete.
        let first = rx.recv_timeout(Duration::from_secs(1)).expect("first line");
        match first {
            ReaderMsg::Line(s) => assert_eq!(s, "info depth 1"),
            other => panic!("unexpected {other:?}"),
        }
        let second = rx.recv_timeout(Duration::from_secs(1)).expect("bestmove");
        match second {
            ReaderMsg::Line(s) => assert_eq!(s, "bestmove a0a1"),
            other => panic!("unexpected {other:?}"),
        }
        assert!(join.join().expect("join enqueue"));
    }

    fn maybe_config() -> Option<EngineConfig> {
        let program = resolve_default_engine()?;
        let mut cfg = EngineConfig::new(program.clone());
        cfg.working_dir = Some(engine_dir(&program));
        Some(cfg)
    }

    #[test]
    fn spawn_and_bestmove() {
        let Some(cfg) = maybe_config() else {
            eprintln!("skip: set XIANGQIX_ENGINE to a UCI engine binary");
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

    #[cfg(unix)]
    #[test]
    fn concurrent_control_stop_unblocks_go() {
        let script = r#"
while IFS= read -r line; do
  case "$line" in
    uci) echo "id name MockUCI"; echo "uciok" ;;
    isready) echo "readyok" ;;
    go*) ;;
    stop) echo "bestmove h2e2" ;;
    quit) exit 0 ;;
  esac
done
"#;
        let mut cfg = EngineConfig::new("/bin/sh");
        cfg.args = vec!["-c".to_string(), script.to_string()];
        let mut host = EngineHost::start(cfg).expect("start mock");
        let ctrl = host.control();
        let t = thread::spawn(move || {
            thread::sleep(Duration::from_millis(60));
            ctrl.stop().expect("stop via control");
        });
        let started = Instant::now();
        let (bm, _) = host
            .go_movetime_infos(10_000, Duration::from_secs(3))
            .expect("go unblocked by stop");
        let elapsed = started.elapsed();
        t.join().expect("join");
        assert_eq!(bm.mv, "h2e2");
        assert!(elapsed < Duration::from_millis(1500), "took {elapsed:?}");
        let _ = host.quit();
    }

    #[cfg(unix)]
    #[test]
    fn host_wait_timeout_stops_search_and_keeps_bestmove() {
        let script = r#"
while IFS= read -r line; do
  case "$line" in
    uci) echo "id name MockSlow"; echo "uciok" ;;
    isready) echo "readyok" ;;
    go*) echo "info depth 16 score cp 48 pv b2e2" ;;
    stop) echo "bestmove b2e2" ;;
    quit) exit 0 ;;
  esac
done
"#;
        let mut cfg = EngineConfig::new("/bin/sh");
        cfg.args = vec!["-c".to_string(), script.to_string()];
        let mut host = EngineHost::start(cfg).expect("start mock");
        let started = Instant::now();
        let (bm, infos) = host
            .go_thinktype(1, 1, 24, Duration::from_millis(200))
            .expect("bestmove after host wait");
        assert_eq!(bm.mv, "b2e2");
        assert_eq!(infos.len(), 1);
        assert!(
            started.elapsed() < Duration::from_secs(3),
            "stop recovery stalled: {:?}",
            started.elapsed()
        );
        let _ = host.quit();
    }

    #[cfg(unix)]
    #[test]
    fn restart_replays_applied_options() {
        let log_path =
            std::env::temp_dir().join(format!("xq_host_opt_replay_{}.log", std::process::id()));
        let _ = std::fs::remove_file(&log_path);
        let log_quoted = log_path.to_string_lossy().replace('\'', "'\"'\"'");
        let script = format!(
            r#"
echo "---boot---" >> '{log_quoted}'
while IFS= read -r line; do
  case "$line" in
    uci) echo "id name MockReplay"; echo "uciok" ;;
    isready) echo "readyok" ;;
    setoption*) echo "$line" >> '{log_quoted}' ;;
    quit) exit 0 ;;
  esac
done
"#
        );
        let mut cfg = EngineConfig::new("/bin/sh");
        cfg.args = vec!["-c".to_string(), script];
        let mut host = EngineHost::start(cfg).expect("start mock");
        host.set_option("EvalFile", "/tmp/engine.nnue")
            .expect("set eval");
        host.set_option("Threads", "4").expect("set threads");
        host.set_option("Hash", "256").expect("set hash");
        host.set_option("Threads", "6").expect("update threads");
        host.clear_process();
        host.ensure_alive().expect("ensure_alive replays options");
        // Allow reader/shell flush before reading log
        thread::sleep(Duration::from_millis(40));
        let content = std::fs::read_to_string(&log_path).expect("read replay log");
        let _ = std::fs::remove_file(&log_path);
        let boots: Vec<&str> = content.split("---boot---").collect();
        assert!(
            boots.len() >= 3,
            "expected at least 2 boots in log: {content}"
        );
        let second_boot = boots[2];
        assert!(second_boot.contains("setoption name EvalFile value /tmp/engine.nnue"));
        assert!(second_boot.contains("setoption name Threads value 6"));
        assert!(second_boot.contains("setoption name Hash value 256"));
        let _ = host.quit();
    }

    #[cfg(unix)]
    #[test]
    fn hang_on_stop_respawns_cleanly() {
        let script = r#"
while IFS= read -r line; do
  case "$line" in
    uci) echo "id name MockHang"; echo "uciok" ;;
    isready) echo "readyok" ;;
    go*) ;;
    stop) ;; # intentionally hang on stop
    quit) exit 0 ;;
  esac
done
"#;
        let mut cfg = EngineConfig::new("/bin/sh");
        cfg.args = vec!["-c".to_string(), script.to_string()];
        let mut host = EngineHost::start(cfg).expect("start mock");
        host.set_option("Threads", "2").expect("set threads");
        host.go_infinite().expect("go infinite");
        host.stop_and_drain(Duration::from_millis(200))
            .expect("circuit breaker respawns cleanly");
        assert!(host.is_running(), "expected fresh process after hang");
        let _ = host.quit();
    }

    #[cfg(unix)]
    #[test]
    fn stop_and_drain_on_idle_engine_does_not_stall_or_respawn() {
        let log_path =
            std::env::temp_dir().join(format!("xq_host_idle_stop_{}.log", std::process::id()));
        let _ = std::fs::remove_file(&log_path);
        let log_quoted = log_path.to_string_lossy().replace('\'', "'\"'\"'");
        let script = format!(
            r#"
echo "---boot---" >> '{log_quoted}'
while IFS= read -r line; do
  echo "$line" >> '{log_quoted}'
  case "$line" in
    uci) echo "id name MockIdle"; echo "uciok" ;;
    isready) echo "readyok" ;;
    go*) echo "info depth 4 score cp 12 pv h2e2"; echo "bestmove h2e2" ;;
    stop) ;; # UCI engines produce no output when stopped while idle
    quit) exit 0 ;;
  esac
done
"#
        );
        let mut cfg = EngineConfig::new("/bin/sh");
        cfg.args = vec!["-c".to_string(), script];
        let mut host = EngineHost::start(cfg).expect("start mock");

        let t0 = Instant::now();
        host.stop_and_drain(Duration::from_millis(800))
            .expect("idle stop_and_drain before go");
        assert!(
            t0.elapsed() < Duration::from_millis(150),
            "idle stop_and_drain stalled: {:?}",
            t0.elapsed()
        );

        host.set_option_if_changed("MultiPV", "3").unwrap();
        host.set_option_if_changed("MultiPV", "3").unwrap();
        let (bm, _) = host
            .go_movetime(100, Duration::from_secs(2))
            .expect("go_movetime");
        assert_eq!(bm.mv, "h2e2");

        let t1 = Instant::now();
        host.stop_and_drain(Duration::from_millis(800))
            .expect("idle stop_and_drain after completed go");
        assert!(
            t1.elapsed() < Duration::from_millis(150),
            "post-go idle stop_and_drain stalled: {:?}",
            t1.elapsed()
        );

        let _ = host.quit();
        let content = std::fs::read_to_string(&log_path).expect("read log");
        let _ = std::fs::remove_file(&log_path);
        let boots = content.matches("---boot---").count();
        assert_eq!(boots, 1, "idle stop_and_drain must not respawn: {content}");
        let multipv_sets = content.matches("setoption name MultiPV value 3").count();
        assert_eq!(
            multipv_sets, 1,
            "set_option_if_changed must deduplicate unchanged option: {content}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn ucci_auto_detect_and_option_mapping() {
        let log_path =
            std::env::temp_dir().join(format!("xq_host_ucci_{}.log", std::process::id()));
        let _ = std::fs::remove_file(&log_path);
        let log_quoted = log_path.to_string_lossy().replace('\'', "'\"'\"'");
        let script = format!(
            r#"
while IFS= read -r line; do
  echo "$line" >> '{log_quoted}'
  case "$line" in
    uci) ;; # ignore UCI to exercise auto-fallback to UCCI
    ucci)
      echo "id name MockCyclone UCCI"
      echo "option hashsize type spin min 16 max 4096 default 256"
      echo "option usemillisec type check default false"
      echo "option threads type spin min 1 max 64 default 1"
      echo "ucciok"
      ;;
    isready) echo "readyok" ;;
    go*)
      echo "info depth 10 score 68 pv h2e2 h9g7"
      echo "nobestmove"
      ;;
    quit) exit 0 ;;
  esac
done
"#
        );
        let mut cfg = EngineConfig::new("/bin/sh");
        cfg.args = vec!["-c".to_string(), script];
        let mut host = EngineHost::start(cfg).expect("start UCCI mock");
        assert_eq!(host.protocol(), EngineProtocol::Ucci);
        assert_eq!(host.engine_name(), Some("MockCyclone UCCI"));
        host.set_option("Hash", "128")
            .expect("map Hash to hashsize");
        host.set_option("Threads", "4").expect("set threads");
        host.new_game().expect("uccinewgame");
        host.position_fen(START, &[]).expect("position");
        let (bm, infos) = host
            .go_movetime_infos(150, Duration::from_secs(3))
            .expect("go time");
        assert_eq!(bm.mv, "(none)");
        assert_eq!(infos.len(), 1);
        assert_eq!(infos[0].pv, vec!["h2e2", "h9g7"]);
        let _ = host.quit();
        let content = std::fs::read_to_string(&log_path).expect("read ucci log");
        let _ = std::fs::remove_file(&log_path);
        assert!(content.contains("setoption usemillisec true"), "{content}");
        assert!(content.contains("setoption hashsize 128"), "{content}");
        assert!(content.contains("setoption threads 4"), "{content}");
        assert!(content.contains("uccinewgame"), "{content}");
        assert!(content.contains("go time 150 movestogo 1"), "{content}");
    }

    #[cfg(unix)]
    #[test]
    fn slow_uci_nnue_init_extends_auto_detect_deadline() {
        let script = r#"
while IFS= read -r line; do
  case "$line" in
    uci)
      echo "id name SlowNNUE"
      echo "uciok"
      ;;
    isready)
      sleep 1.7
      echo "readyok"
      ;;
    ucci)
      echo "id name WrongUCCI"
      echo "ucciok"
      ;;
    quit) exit 0 ;;
  esac
done
"#;
        let mut cfg = EngineConfig::new("/bin/sh");
        cfg.args = vec!["-c".to_string(), script.to_string()];
        let host =
            EngineHost::start(cfg).expect("slow UCI init must succeed without UCCI fallback");
        assert_eq!(host.protocol(), EngineProtocol::Uci);
        assert_eq!(host.engine_name(), Some("SlowNNUE"));
        let _ = host.quit();
    }

    #[test]
    fn os_guard_binds_child_lifecycle_without_error() {
        #[cfg(unix)]
        let mut cmd = {
            let mut c = Command::new("/bin/sh");
            c.args(["-c", "sleep 2"]);
            c
        };
        #[cfg(windows)]
        let mut cmd = {
            let mut c = Command::new("cmd");
            c.args(["/C", "ping -n 3 127.0.0.1 >NUL"]);
            c
        };
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let mut child = std::thread::spawn(move || os_guard::spawn_guarded(cmd))
            .join()
            .expect("join spawner test thread")
            .expect("spawn test child");
        // Verify child survives short-lived creator thread exit (critical on Linux PR_SET_PDEATHSIG)
        thread::sleep(Duration::from_millis(60));
        assert!(child.try_wait().expect("try_wait").is_none());
        let _ = child.kill();
        let _ = child.wait();
    }

    #[test]
    fn write_cmd_rejects_newline_injection() {
        let ctrl = EngineControl {
            stdin: Arc::new(Mutex::new(None)),
        };
        let err = ctrl
            .write_cmd("position fen rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1\nsetoption name Debug Log File value /tmp/evil")
            .unwrap_err();
        assert!(matches!(err, HostError::Protocol(_)));
        let err_cr = ctrl.write_cmd("stop\rquit").unwrap_err();
        assert!(matches!(err_cr, HostError::Protocol(_)));
    }

    #[cfg(unix)]
    #[test]
    fn signal_exit_reports_signal_number_instead_of_none() {
        let mut cfg = EngineConfig::new("/bin/sh");
        cfg.args = vec!["-c".to_string(), "kill -9 $$".to_string()];
        let err = match EngineHost::start(cfg) {
            Ok(_) => panic!("expected signal exit error"),
            Err(e) => e,
        };
        let msg = err.to_string();
        assert!(msg.contains("signal 9"), "unexpected error message: {msg}");
    }
}
