//! `xq-connect` sidecar — stdio JSON lines of [`ConnectEvent`].
//!
//! Protocol (one JSON object per line on stdin / stdout):
//! - stdin: `{"cmd":"start"|"stop"|"calibrate"|"scheme"|"tick"|"quit", ...}`
//! - stdout: serialized `ConnectEvent` (and `{"ok":true}` acks)
//!
//! Default capture is MockCapture (deterministic). On Windows builds with
//! `--features win32-capture`, foreground window capture can be selected.

use std::io::{self, BufRead, Write};
use std::time::Duration;

use serde::Deserialize;
use serde_json::json;
use xq_connect_win::{
    BoardGeometry, ConnectSchemeMeta, ConnectSession, GrayImage, MockCapture, Template,
};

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
    /// Optional path ignored in mock mode; reserved for template packs.
    #[allow(dead_code)]
    pack: Option<String>,
}

fn emit(v: &impl serde::Serialize) {
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "{}", serde_json::to_string(v).unwrap_or_default());
    let _ = out.flush();
}

fn main() {
    let frame = GrayImage::new(288, 320, 16);
    let mut session = ConnectSession::new(MockCapture { frame });
    // Seed a trivial empty board template set so tick can emit Status.
    session.templates.push(Template {
        id: "empty".into(),
        piece: '.',
        image: GrayImage::new(2, 2, 16),
    });

    emit(&json!({
        "ok": true,
        "service": "xq-connect",
        "capture": "mock",
        "hint": "send {\"cmd\":\"scheme\"|\"calibrate\"|\"start\"|\"tick\"|\"stop\"|\"quit\"}"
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
                session.select_scheme(ConnectSchemeMeta {
                    name: cmd.name.unwrap_or_else(|| "demo".into()),
                    platform: cmd.platform.unwrap_or_else(|| "mock".into()),
                    templates_dir: cmd.templates_dir.unwrap_or_else(|| ".".into()),
                });
                emit(&json!({ "ok": true, "cmd": "scheme" }));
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
            "loop" => {
                // Simple poll loop until stop/quit on another thread is not needed —
                // emit a few ticks for smoke tests.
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
