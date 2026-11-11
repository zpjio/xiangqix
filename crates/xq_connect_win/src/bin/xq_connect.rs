//! `xq-connect` sidecar — stdio JSON lines of [`ConnectEvent`].
//!
//! Protocol (one JSON object per line on stdin / stdout):
//! - stdin: `{"cmd":"start"|"stop"|"calibrate"|"scheme"|"tick"|"play"|"quit", ...}`
//! - stdout: serialized `ConnectEvent` (and `{"ok":true}` acks)
//!
//! Default capture is MockCapture. On Windows with `--features win32-capture`,
//! `attach` can select HWND capture.

use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::time::Duration;

use serde::Deserialize;
use serde_json::json;
use xq_connect_win::{
    BoardGeometry, ConnectSchemeMeta, ConnectSession, DynCapture, GrayImage, MockBoardInput,
    MockCapture, Template, Win32Capture,
};

#[cfg(all(feature = "win32-capture", target_os = "windows"))]
use xq_connect_win::Win32BoardInput;

#[derive(Debug, Deserialize)]
struct InCmd {
    cmd: String,
    name: Option<String>,
    platform: Option<String>,
    templates_dir: Option<String>,
    origin_x: Option<u32>,
    origin_y: Option<u32>,
    cell_w: Option<u32>,
    cell_h: Option<u32>,
    hwnd: Option<usize>,
    uci: Option<String>,
    ms: Option<u64>,
}

fn emit(v: &impl serde::Serialize) {
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "{}", serde_json::to_string(v).unwrap_or_default());
    let _ = out.flush();
}

fn main() {
    let frame = GrayImage::new(288, 320, 16);
    let mut session = ConnectSession::new(DynCapture::Mock(MockCapture { frame }));
    session.templates.push(Template {
        id: "empty".into(),
        piece: '.',
        image: GrayImage::new(2, 2, 16),
    });
    session.set_input(Some(Box::new(MockBoardInput::default())));

    emit(&json!({
        "ok": true,
        "service": "xq-connect",
        "capture": "mock",
        "hint": "scheme|calibrate|attach|start|tick|play|sample|stop|quit"
    }));

    let stdin = io::stdin();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let cmd: InCmd = match serde_json::from_str(line) {
            Ok(c) => c,
            Err(e) => {
                emit(&json!({ "error": format!("bad json: {e}") }));
                continue;
            }
        };
        match cmd.cmd.as_str() {
            "scheme" => {
                let dir = cmd.templates_dir.clone().unwrap_or_default();
                if !dir.is_empty() && PathBuf::from(&dir).join("manifest.json").is_file() {
                    match session.load_scheme_dir(PathBuf::from(&dir).as_path()) {
                        Ok(_) => emit(&json!({ "ok": true, "cmd": "scheme", "loaded": dir })),
                        Err(e) => emit(&json!({ "error": e })),
                    }
                } else {
                    session.select_scheme(ConnectSchemeMeta {
                        name: cmd.name.unwrap_or_else(|| "demo".into()),
                        platform: cmd.platform.unwrap_or_else(|| "custom".into()),
                        templates_dir: if dir.is_empty() { ".".into() } else { dir },
                    });
                    emit(&json!({ "ok": true, "cmd": "scheme" }));
                }
            }
            "calibrate" => {
                session.calibrate(BoardGeometry {
                    origin_x: cmd.origin_x.unwrap_or(0),
                    origin_y: cmd.origin_y.unwrap_or(0),
                    cell_w: cmd.cell_w.unwrap_or(32),
                    cell_h: cmd.cell_h.unwrap_or(32),
                });
                emit(&json!({ "ok": true, "cmd": "calibrate" }));
            }
            "attach" => {
                let Some(hwnd) = cmd.hwnd else {
                    emit(&json!({ "error": "attach requires hwnd" }));
                    continue;
                };
                session.hwnd = Some(hwnd);
                #[cfg(all(feature = "win32-capture", target_os = "windows"))]
                {
                    session.set_capture(DynCapture::Win32(Win32Capture::from_hwnd(hwnd)));
                    session.set_input(Some(Box::new(Win32BoardInput { hwnd })));
                    emit(&json!({ "ok": true, "cmd": "attach", "capture": "win32", "hwnd": hwnd }));
                }
                #[cfg(not(all(feature = "win32-capture", target_os = "windows")))]
                {
                    let _ = Win32Capture::from_hwnd(hwnd);
                    session.set_input(Some(Box::new(MockBoardInput::default())));
                    emit(&json!({ "ok": true, "cmd": "attach", "capture": "mock", "hwnd": hwnd }));
                }
            }
            "start" => match session.start() {
                Ok(()) => emit(&json!({ "ok": true, "cmd": "start" })),
                Err(e) => emit(&json!({ "error": e })),
            },
            "stop" => {
                session.stop();
                emit(&json!({ "ok": true, "cmd": "stop" }));
            }
            "tick" => {
                for ev in session.poll() {
                    emit(&ev);
                }
            }
            "play" => {
                let Some(uci) = cmd.uci.as_deref() else {
                    emit(&json!({ "error": "play requires uci" }));
                    continue;
                };
                if let Some(ms) = cmd.ms {
                    session.click_interval_ms = ms;
                }
                match session.play_uci(uci) {
                    Ok(()) => emit(&json!({ "ok": true, "cmd": "play", "uci": uci })),
                    Err(e) => emit(&json!({ "error": e })),
                }
            }
            "sample" => match session.sample_start_templates(None) {
                Ok(n) => emit(&json!({ "ok": true, "cmd": "sample", "count": n })),
                Err(e) => emit(&json!({ "error": e })),
            },
            "loop" => {
                for _ in 0..3 {
                    for ev in session.poll() {
                        emit(&ev);
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
                emit(&json!({ "ok": true, "cmd": "loop" }));
            }
            "quit" => {
                emit(&json!({ "ok": true, "cmd": "quit" }));
                break;
            }
            other => emit(&json!({ "error": format!("unknown cmd {other}") })),
        }
    }
}
