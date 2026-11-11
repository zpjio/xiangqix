//! In-process connect session (MockCapture) for the desktop shell.
//! Windows users can also run the external `xq-connect` binary; this path
//! drives FEN into the analysis UI without spawning a sidecar.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::State;
use xq_connect_win::{
    BoardGeometry, ConnectEvent, ConnectSchemeMeta, ConnectSession, GrayImage, MockCapture,
    Template,
};

pub struct ConnectState {
    pub session: Mutex<Option<ConnectSession<MockCapture>>>,
}

impl Default for ConnectState {
    fn default() -> Self {
        Self {
            session: Mutex::new(None),
        }
    }
}

#[derive(Deserialize)]
pub struct ConnectSchemeArgs {
    pub name: String,
    pub platform: Option<String>,
    pub templates_dir: Option<String>,
}

#[derive(Deserialize)]
pub struct ConnectCalibrateArgs {
    pub origin_x: u32,
    pub origin_y: u32,
    pub cell_w: u32,
    pub cell_h: u32,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectEventDto {
    pub kind: String,
    pub fen: Option<String>,
    pub uci: Option<String>,
    pub message: Option<String>,
}

fn to_dto(ev: ConnectEvent) -> ConnectEventDto {
    match ev {
        ConnectEvent::BoardFen { fen } => ConnectEventDto {
            kind: "boardFen".into(),
            fen: Some(fen),
            uci: None,
            message: None,
        },
        ConnectEvent::MoveUci { uci } => ConnectEventDto {
            kind: "moveUci".into(),
            fen: None,
            uci: Some(uci),
            message: None,
        },
        ConnectEvent::Status { message } => ConnectEventDto {
            kind: "status".into(),
            fen: None,
            uci: None,
            message: Some(message),
        },
        ConnectEvent::Error { message } => ConnectEventDto {
            kind: "error".into(),
            fen: None,
            uci: None,
            message: Some(message),
        },
    }
}

fn ensure_session(state: &ConnectState) -> Result<(), String> {
    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    if guard.is_none() {
        // Demo frame (9×10 cells × 32px) with a stamped red rook at a0.
        let mut frame = GrayImage::new(288, 320, 16);
        let geo = BoardGeometry {
            origin_x: 0,
            origin_y: 0,
            cell_w: 32,
            cell_h: 32,
        };
        let (cx, cy) = geo.cell_center(0, 0);
        frame.stamp_rect(cx.saturating_sub(1), cy.saturating_sub(1), 3, 3, 200);
        let mut session = ConnectSession::new(MockCapture { frame });
        session.calibrate(geo);
        session.templates.push(Template {
            id: "R".into(),
            piece: 'R',
            image: GrayImage::new(3, 3, 200),
        });
        *guard = Some(session);
    }
    Ok(())
}

#[tauri::command]
pub fn connect_select_scheme(
    state: State<'_, ConnectState>,
    args: ConnectSchemeArgs,
) -> Result<(), String> {
    ensure_session(&state)?;
    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    let session = guard.as_mut().ok_or("no session")?;
    session.select_scheme(ConnectSchemeMeta {
        name: args.name,
        platform: args.platform.unwrap_or_else(|| "mock".into()),
        templates_dir: args.templates_dir.unwrap_or_else(|| ".".into()),
    });
    Ok(())
}

#[tauri::command]
pub fn connect_calibrate(
    state: State<'_, ConnectState>,
    args: ConnectCalibrateArgs,
) -> Result<(), String> {
    ensure_session(&state)?;
    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    let session = guard.as_mut().ok_or("no session")?;
    session.calibrate(BoardGeometry {
        origin_x: args.origin_x,
        origin_y: args.origin_y,
        cell_w: args.cell_w.max(1),
        cell_h: args.cell_h.max(1),
    });
    Ok(())
}

#[tauri::command]
pub fn connect_start(state: State<'_, ConnectState>) -> Result<(), String> {
    ensure_session(&state)?;
    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    let session = guard.as_mut().ok_or("no session")?;
    session.start()
}

#[tauri::command]
pub fn connect_stop(state: State<'_, ConnectState>) -> Result<(), String> {
    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    if let Some(session) = guard.as_mut() {
        session.stop();
    }
    Ok(())
}

#[tauri::command]
pub fn connect_poll(state: State<'_, ConnectState>) -> Result<Vec<ConnectEventDto>, String> {
    ensure_session(&state)?;
    let mut guard = state.session.lock().map_err(|e| e.to_string())?;
    let session = guard.as_mut().ok_or("no session")?;
    Ok(session.poll().into_iter().map(to_dto).collect())
}
