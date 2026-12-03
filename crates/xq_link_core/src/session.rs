use xq_link_input::ScreenPx;
use xq_link_vision::{BoardGeometry, ScreenMap};
use xq_rules::{Move, Position};

use crate::config::{LinkConfig, LinkMode};
use crate::event::{
    ActuatorEvent, Command, DecisionSource, Effect, EngineEvent, Input, LinkEvent, PauseReason,
    SearchReq, SessionState, SourceKind, TurnPhase,
};
use crate::pacing::Pacer;
use crate::schedule::{adaptive_frame_rate, Watchdog};
use crate::time::{ComplexityInputs, TimeManager};
use crate::tracker::{GameTracker, TrackerAction};

#[derive(Clone, Debug)]
struct CachedPonder {
    expected_fen: String,
    best_uci: String,
    score_cp: Option<i32>,
}

pub struct Session {
    pub config: LinkConfig,
    pub state: SessionState,
    pub phase: Option<TurnPhase>,
    pub epoch: u64,
    pub source_kind: SourceKind,
    pub window_id: Option<u64>,
    pub screen_map: ScreenMap,
    pub session_autoplay_confirmed: bool,

    pub tracker: GameTracker,
    pub time_mgr: TimeManager,
    pub pacer: Pacer,
    pub watchdog: Watchdog,

    last_geometry: Option<BoardGeometry>,
    last_cursor: Option<ScreenPx>,
    turn_started_ms: u64,
    search_started_ms: u64,
    last_best_pv_head: Option<String>,
    last_pv: Vec<String>,
    bestmove_changes: u32,
    last_eval_cp: Option<i32>,
    eval_swing_cp: i32,
    pending_book_fallback: bool,
    pending_ponder: Option<CachedPonder>,
    last_ponder_hint: Option<String>,
    paused_from: Option<(SessionState, Option<TurnPhase>)>,
    /// Frames spent in Syncing without a successful InitialSynced; used to nudge calibrate UI.
    sync_wait_frames: u32,
    sync_nudge_emitted: bool,
}

impl Session {
    pub fn new(mut config: LinkConfig, rng_seed: u64) -> Self {
        config.validate();
        let pacing = config.derived_pacing();
        let time_mgr = TimeManager::new(config.advanced.time_control);
        let mut tracker =
            GameTracker::new(config.advanced.debounce_frames, config.advanced.mintime_ms);
        tracker.animation_wait_ms = config.advanced.animation_wait_ms;
        Self {
            config,
            state: SessionState::Idle,
            phase: None,
            epoch: 0,
            source_kind: SourceKind::Window,
            window_id: None,
            screen_map: ScreenMap::default(),
            session_autoplay_confirmed: false,
            tracker,
            time_mgr,
            pacer: Pacer::new(rng_seed, pacing),
            watchdog: Watchdog::new(30_000),
            last_geometry: None,
            last_cursor: None,
            turn_started_ms: 0,
            search_started_ms: 0,
            last_best_pv_head: None,
            last_pv: Vec::new(),
            bestmove_changes: 0,
            last_eval_cp: None,
            eval_swing_cp: 0,
            pending_book_fallback: false,
            pending_ponder: None,
            last_ponder_hint: None,
            paused_from: None,
            sync_wait_frames: 0,
            sync_nudge_emitted: false,
        }
    }

    /// Auto-play requires a bound window so the input driver can verify foreground.
    /// Monitor / Portal / Camera / Replay have no stable foreground window id → never Act.
    pub fn source_allows_autoplay(kind: SourceKind) -> bool {
        matches!(kind, SourceKind::Window)
    }

    fn autoplay_source_block_message(kind: SourceKind) -> Option<&'static str> {
        match kind {
            SourceKind::Camera => Some("摄像头模式仅支持观棋或辅助分析，禁止自动走棋"),
            SourceKind::Monitor => {
                Some("全屏监视模式无法校验目标窗口前台，请改选具体应用窗口后再开启自动走棋")
            }
            SourceKind::Portal => {
                Some("当前采集源无法绑定前台窗口，自动走棋已禁用（请改选应用窗口）")
            }
            SourceKind::Replay => Some("回放源仅用于观棋/调试，禁止自动走棋"),
            SourceKind::Window => None,
        }
    }

    pub fn can_act(&self) -> bool {
        self.config.mode == LinkMode::AutoPlay
            && self.config.autoplay_risk_ack.is_current()
            && self.session_autoplay_confirmed
            && Self::source_allows_autoplay(self.source_kind)
    }

    /// AutoPlay analyzes our side via the Link UCI slot. Observe leaves analysis to
    /// the desktop study MultiPV stream (avoids dual-engine contention).
    fn wants_stm_analysis_for(&self, pos: &Position) -> bool {
        self.config.mode == LinkMode::AutoPlay && pos.side_to_move == self.tracker.our_side
    }

    fn wants_stm_analysis(&self) -> bool {
        self.wants_stm_analysis_for(&self.tracker.confirmed)
    }

    pub fn handle(&mut self, input: Input, now_ms: u64) -> Vec<Effect> {
        let mut effects = Vec::new();
        match input {
            Input::Command(cmd) => self.handle_command(cmd, now_ms, &mut effects),
            Input::BoardAcquired => {
                if self.state == SessionState::Acquiring || self.state == SessionState::Reacquiring
                {
                    self.state = SessionState::Syncing;
                    self.emit_state(&mut effects, None);
                    self.emit_rate(&mut effects);
                }
            }
            Input::BoardLost => {
                if self.state == SessionState::Tracking {
                    self.epoch = self.epoch.wrapping_add(1);
                    self.watchdog.on_search_stopped();
                    effects.push(Effect::StopSearch);
                    effects.push(Effect::AbortActuator);
                    effects.push(Effect::SaveDiagFrame {
                        reason: "board_lost".to_string(),
                    });
                    self.state = SessionState::Reacquiring;
                    self.phase = None;
                    self.emit_state(&mut effects, Some("棋盘丢失，正在重新定位".into()));
                    self.emit_rate(&mut effects);
                }
            }
            Input::Observation {
                obs,
                screen_map,
                cursor,
            } => {
                self.screen_map = screen_map;
                self.last_cursor = cursor;
                self.last_geometry = Some(obs.geometry.clone());
                if matches!(
                    self.state,
                    SessionState::Acquiring
                        | SessionState::Calibrating
                        | SessionState::Reacquiring
                        | SessionState::GameOver
                ) {
                    self.state = SessionState::Syncing;
                    self.sync_wait_frames = 0;
                    self.sync_nudge_emitted = false;
                    self.emit_state(&mut effects, None);
                    self.emit_rate(&mut effects);
                }
                if self.state == SessionState::Syncing || self.state == SessionState::Tracking {
                    let action = self.tracker.on_observation(&obs, now_ms);
                    self.handle_tracker_action(action, &obs, now_ms, &mut effects);
                }
                // Grid locked but piece recognition not ready → stay Syncing; nudge calibrate once.
                if self.state == SessionState::Syncing && !self.tracker.synced {
                    self.sync_wait_frames = self.sync_wait_frames.saturating_add(1);
                    if !self.sync_nudge_emitted && self.sync_wait_frames >= 10 {
                        self.sync_nudge_emitted = true;
                        let fen = Position::start().to_fen();
                        effects.push(Effect::Emit(LinkEvent::ResyncSuggested {
                            fen,
                            message: "棋盘网格已锁定，但棋子识别尚未就绪。请打开「校准与预览」，等识别就绪后点「同步当前画面」（开局/中局均可，无需在象棋X摆盘）".into(),
                        }));
                        effects.push(Effect::Emit(LinkEvent::Warning {
                            message: "棋盘已找到，等待局面同步——请到校准页点「同步当前画面」"
                                .into(),
                        }));
                    }
                }
            }
            Input::Book { epoch, res } => {
                if epoch != self.epoch {
                    return effects;
                }
                if self.state != SessionState::Tracking || self.phase != Some(TurnPhase::Deciding) {
                    return effects;
                }
                if let Some(uci) = res.hit_uci {
                    let src = res.source.unwrap_or(DecisionSource::LocalBook);
                    let score = res.score_cp;
                    self.on_move_decided(&uci, src, score, now_ms, &mut effects);
                } else if self.pending_book_fallback {
                    self.pending_book_fallback = false;
                    self.start_engine_search(now_ms, &mut effects);
                }
            }
            Input::Engine { epoch, ev } => {
                if epoch != self.epoch {
                    return effects;
                }
                match ev {
                    EngineEvent::Info {
                        depth,
                        score_cp,
                        is_mate,
                        pv,
                        nps,
                        ..
                    } => {
                        self.watchdog.on_engine_progress(now_ms);
                        if !pv.is_empty() {
                            self.last_pv = pv.clone();
                        }
                        if let Some(head) = pv.first() {
                            if self.last_best_pv_head.as_ref() != Some(head) {
                                self.bestmove_changes = self.bestmove_changes.saturating_add(1);
                                self.last_best_pv_head = Some(head.clone());
                            }
                        }
                        if let Some(prev) = self.last_eval_cp {
                            self.eval_swing_cp = self.eval_swing_cp.max((score_cp - prev).abs());
                        }
                        self.last_eval_cp = Some(score_cp);

                        effects.push(Effect::Emit(LinkEvent::Analysis {
                            epoch,
                            depth,
                            score_cp,
                            pv,
                            nps,
                        }));

                        // Soft time-limit stop check
                        let style_cap = self.config.derived_pacing().max_ms;
                        let budget = self.time_mgr.allocate_budget(
                            self.tracker.history.len() as u32,
                            &ComplexityInputs {
                                legal_move_count: self.tracker.confirmed.legal_moves().len(),
                                is_recapture: false,
                                is_book_hit: false,
                                bestmove_changes: self.bestmove_changes,
                                eval_swing_cp: self.eval_swing_cp,
                                is_mate,
                            },
                            style_cap,
                        );
                        let elapsed = now_ms.saturating_sub(self.search_started_ms);
                        if is_mate || elapsed >= budget.soft_ms && depth >= 10 {
                            effects.push(Effect::StopSearch);
                        }
                    }
                    EngineEvent::BestMove { uci, ponder } => {
                        self.watchdog.on_search_stopped();
                        self.last_ponder_hint = ponder.clone();
                        if self.state == SessionState::Tracking
                            && self.phase == Some(TurnPhase::Deciding)
                        {
                            if let Some(ref opp_uci) = ponder {
                                if self.last_pv.len() >= 3
                                    && self.last_pv[0] == uci
                                    && self.last_pv[1] == *opp_uci
                                {
                                    let our_reply = self.last_pv[2].clone();
                                    self.record_ponder_move(
                                        &uci,
                                        opp_uci,
                                        &our_reply,
                                        self.last_eval_cp,
                                    );
                                }
                            }
                            self.on_move_decided(
                                &uci,
                                DecisionSource::Engine,
                                self.last_eval_cp,
                                now_ms,
                                &mut effects,
                            );
                        }
                    }
                    EngineEvent::Error { message } => {
                        self.watchdog.on_search_stopped();
                        effects.push(Effect::Emit(LinkEvent::Warning { message }));
                    }
                }
            }
            Input::Actuator { epoch, ev } => {
                if epoch != self.epoch {
                    return effects;
                }
                match ev {
                    ActuatorEvent::Completed => {
                        self.time_mgr
                            .on_our_move_done(now_ms.saturating_sub(self.turn_started_ms));
                        self.phase = Some(TurnPhase::Verifying);
                        effects.push(Effect::Emit(LinkEvent::ActionDone {
                            epoch,
                            uci: self
                                .tracker
                                .verifying
                                .as_ref()
                                .map(|v| v.expected_mv.to_uci())
                                .unwrap_or_default(),
                            ok: true,
                            message: None,
                        }));
                        self.emit_state(&mut effects, None);
                        self.emit_rate(&mut effects);
                    }
                    ActuatorEvent::UserIntervened => {
                        self.pause_with_reason(PauseReason::UserIntervention, &mut effects);
                    }
                    ActuatorEvent::PermissionDenied { message } => {
                        effects.push(Effect::Emit(LinkEvent::Warning { message }));
                        self.pause_with_reason(PauseReason::PermissionLost, &mut effects);
                    }
                    ActuatorEvent::TargetNotForeground => {
                        effects.push(Effect::Emit(LinkEvent::Warning {
                            message: "目标窗口未置顶，已暂停自动走棋".into(),
                        }));
                        self.pause_with_reason(PauseReason::Manual, &mut effects);
                    }
                    ActuatorEvent::Failed { message } => {
                        effects.push(Effect::Emit(LinkEvent::Warning { message }));
                        self.pause_with_reason(PauseReason::VerificationFailed, &mut effects);
                    }
                    ActuatorEvent::Aborted => {
                        // Stale or cancelled click — do not treat as a hard failure.
                    }
                }
            }
            Input::Tick => {
                if self.watchdog.is_engine_wedged(now_ms)
                    && self.state == SessionState::Tracking
                    && self.phase == Some(TurnPhase::Deciding)
                {
                    self.watchdog.on_search_stopped();
                    effects.push(Effect::RestartEngine);
                    effects.push(Effect::Emit(LinkEvent::Warning {
                        message: "引擎响应超时，正在重启分析引擎".into(),
                    }));
                    self.start_engine_search(now_ms, &mut effects);
                }
            }
        }
        effects
    }

    fn handle_command(&mut self, cmd: Command, now_ms: u64, effects: &mut Vec<Effect>) {
        match cmd {
            Command::Start {
                source_kind,
                window_id,
                screen_map,
            } => {
                self.epoch = self.epoch.wrapping_add(1);
                self.source_kind = source_kind;
                self.window_id = window_id;
                self.screen_map = screen_map;
                self.session_autoplay_confirmed = false;
                if self.config.mode == LinkMode::AutoPlay {
                    // Require explicit per-session confirmation every time a session starts
                    self.config.mode = LinkMode::Observe;
                    effects.push(Effect::Emit(LinkEvent::Warning {
                        message: "每次会话默认以「观棋」启动，如需自动走棋请在面板内完成风险确认"
                            .into(),
                    }));
                }
                self.tracker.reset();
                self.time_mgr.reset(self.config.advanced.time_control);
                self.watchdog.on_search_stopped();
                self.state = SessionState::Acquiring;
                self.phase = None;
                self.sync_wait_frames = 0;
                self.sync_nudge_emitted = false;
                self.emit_state(effects, None);
                self.emit_rate(effects);
            }
            Command::Stop => {
                self.epoch = self.epoch.wrapping_add(1);
                self.session_autoplay_confirmed = false;
                self.watchdog.on_search_stopped();
                effects.push(Effect::StopSearch);
                effects.push(Effect::AbortActuator);
                self.state = SessionState::Idle;
                self.phase = None;
                self.emit_state(effects, None);
                self.emit_rate(effects);
            }
            Command::Pause { reason } => {
                self.pause_with_reason(reason, effects);
            }
            Command::Resume => {
                if self.state == SessionState::Paused {
                    let (prev_state, prev_phase) = self
                        .paused_from
                        .take()
                        .unwrap_or((SessionState::Syncing, None));
                    self.state = prev_state;
                    self.phase = match prev_phase {
                        Some(TurnPhase::Verifying) | Some(TurnPhase::Acting) => {
                            if self.tracker.confirmed.side_to_move == self.tracker.our_side {
                                Some(TurnPhase::OurTurn)
                            } else {
                                Some(TurnPhase::OpponentTurn)
                            }
                        }
                        other => other,
                    };
                    self.tracker.verifying = None;
                    self.emit_state(effects, None);
                    self.emit_rate(effects);
                    if self.state == SessionState::Tracking && self.wants_stm_analysis() {
                        self.begin_our_turn(now_ms, effects);
                    }
                }
            }
            Command::SetMode { mode } => {
                let was_can_act = self.can_act();
                let mode = mode.normalized();
                if mode == LinkMode::AutoPlay
                    && (!self.config.autoplay_risk_ack.is_current()
                        || !self.session_autoplay_confirmed
                        || !Self::source_allows_autoplay(self.source_kind))
                {
                    let msg = if let Some(m) = Self::autoplay_source_block_message(self.source_kind)
                    {
                        m
                    } else if !self.config.autoplay_risk_ack.is_current() {
                        "请先阅读并接受自动走棋风险告知"
                    } else {
                        "请确认本次会话开启自动走棋"
                    };
                    effects.push(Effect::Emit(LinkEvent::Warning {
                        message: msg.into(),
                    }));
                    self.config.mode = LinkMode::Observe;
                } else {
                    self.config.mode = mode;
                }
                self.emit_state(effects, None);
                self.kick_turn_if_newly_actionable(was_can_act, now_ms, effects);
            }
            Command::ConfirmAutoPlaySession { confirmed } => {
                let was_can_act = self.can_act();
                if confirmed
                    && self.config.autoplay_risk_ack.is_current()
                    && Self::source_allows_autoplay(self.source_kind)
                {
                    self.session_autoplay_confirmed = true;
                    self.config.mode = LinkMode::AutoPlay;
                    self.emit_state(effects, None);
                    self.kick_turn_if_newly_actionable(was_can_act, now_ms, effects);
                } else {
                    self.session_autoplay_confirmed = false;
                    if self.config.mode == LinkMode::AutoPlay {
                        self.config.mode = LinkMode::Observe;
                    }
                    if confirmed {
                        if let Some(m) = Self::autoplay_source_block_message(self.source_kind) {
                            effects.push(Effect::Emit(LinkEvent::Warning { message: m.into() }));
                        } else if !self.config.autoplay_risk_ack.is_current() {
                            effects.push(Effect::Emit(LinkEvent::Warning {
                                message: "尚未完成自动走棋风险告知勾选".into(),
                            }));
                        }
                    }
                    self.emit_state(effects, None);
                }
            }
            Command::UpdateConfig { config } => {
                let was_can_act = self.can_act();
                let mut config = *config;
                config.validate();
                let mut requested_mode = config.mode;
                if requested_mode == LinkMode::AutoPlay
                    && (!config.autoplay_risk_ack.is_current()
                        || !self.session_autoplay_confirmed
                        || !Self::source_allows_autoplay(self.source_kind))
                {
                    requested_mode = LinkMode::Observe;
                }
                config.mode = requested_mode;
                self.pacer.set_params(config.derived_pacing());
                self.tracker.debounce_frames = config.advanced.debounce_frames;
                self.tracker.mintime_ms = config.advanced.mintime_ms;
                self.tracker.animation_wait_ms = config.advanced.animation_wait_ms;
                self.time_mgr.control = config.advanced.time_control;
                self.config = config;
                self.emit_state(effects, None);
                self.kick_turn_if_newly_actionable(was_can_act, now_ms, effects);
            }
            Command::ResyncWithFen { fen, our_side } => {
                if let Ok(pos) = Position::from_fen(&fen) {
                    if pos.validate_setup().is_ok() {
                        self.epoch = self.epoch.wrapping_add(1);
                        let side = match our_side.as_deref() {
                            Some("black" | "b") => xq_rules::Color::Black,
                            Some("red" | "r") => xq_rules::Color::Red,
                            None => match self.tracker.orientation {
                                xq_link_vision::Orientation::BlackBottom => xq_rules::Color::Black,
                                xq_link_vision::Orientation::RedBottom => xq_rules::Color::Red,
                            },
                            Some(_) => xq_rules::Color::Red,
                        };
                        let orient = self.tracker.orientation;
                        self.tracker.force_resync(pos.clone(), side, orient);
                        self.state = SessionState::Tracking;
                        self.sync_wait_frames = 0;
                        self.sync_nudge_emitted = false;
                        let analyze = self.wants_stm_analysis_for(&pos);
                        self.phase = Some(if analyze {
                            TurnPhase::OurTurn
                        } else {
                            TurnPhase::OpponentTurn
                        });
                        let geom = self
                            .last_geometry
                            .clone()
                            .unwrap_or_else(|| BoardGeometry::from_affine(0.0, 0.0, 1.0, 1.0));
                        effects.push(Effect::Emit(LinkEvent::PositionConfirmed {
                            fen: pos.to_fen(),
                            uci: None,
                            wxf: None,
                            ply: 0,
                            orientation: orient,
                            geometry: geom,
                            is_new_game: false,
                            by_us: false,
                            confidence_pct: None,
                        }));
                        self.emit_state(effects, Some("已手动校准同步局面".into()));
                        if analyze {
                            self.begin_our_turn(now_ms, effects);
                        }
                    } else {
                        effects.push(Effect::Emit(LinkEvent::Warning {
                            message: "FEN 局面不合法，请检查后重试".into(),
                        }));
                    }
                } else {
                    effects.push(Effect::Emit(LinkEvent::Warning {
                        message: "无法解析 FEN，请检查格式".into(),
                    }));
                }
            }
            Command::SyncOurTurnNow => {
                if self.state == SessionState::Tracking {
                    if self.config.mode == LinkMode::AutoPlay {
                        self.begin_our_turn(now_ms, effects);
                    }
                } else {
                    effects.push(Effect::Emit(LinkEvent::ResyncSuggested {
                        fen: Position::start().to_fen(),
                        message:
                            "尚未完成局面同步。请打开「校准与预览」，等识别就绪后点「同步当前画面」"
                                .into(),
                    }));
                    effects.push(Effect::Emit(LinkEvent::Warning {
                        message: match self.state {
                            SessionState::Acquiring => {
                                "仍在寻窗：请确认目标窗口可见；预览有网格时可到校准页点「同步当前画面」"
                                    .into()
                            }
                            SessionState::Syncing => {
                                "棋盘已定位但未同步：请到「校准与预览」点「同步当前画面」"
                                    .into()
                            }
                            _ => "当前未在跟踪状态，请先到校准页完成同步".into(),
                        },
                    }));
                }
            }
            Command::UpdateScreenMap { screen_map } => {
                self.screen_map = screen_map;
            }
        }
    }

    // Board-jump handling carries one event's worth of context; keep the explicit
    // argument list rather than hiding it behind a single-use parameter struct.
    #[allow(clippy::too_many_arguments)]
    fn on_board_jump(
        &mut self,
        pos: xq_rules::Position,
        prev_game: crate::event::GameRecordDraft,
        obs: &xq_link_vision::Observation,
        conf_pct: Option<u8>,
        now_ms: u64,
        reason: &str,
        is_new_game: bool,
        effects: &mut Vec<Effect>,
    ) {
        self.epoch = self.epoch.wrapping_add(1);
        self.watchdog.on_search_stopped();
        effects.push(Effect::StopSearch);
        if !prev_game.moves_uci.is_empty() {
            effects.push(Effect::PersistGame(prev_game));
        }
        self.time_mgr.reset(self.config.advanced.time_control);
        self.state = SessionState::Tracking;
        self.sync_wait_frames = 0;
        self.sync_nudge_emitted = false;
        let analyze = self.wants_stm_analysis_for(&pos);
        self.phase = Some(if analyze {
            TurnPhase::OurTurn
        } else {
            TurnPhase::OpponentTurn
        });
        effects.push(Effect::Emit(LinkEvent::PositionConfirmed {
            fen: pos.to_fen(),
            uci: None,
            wxf: None,
            ply: 0,
            orientation: self.tracker.orientation,
            geometry: obs.geometry.clone(),
            is_new_game,
            by_us: false,
            confidence_pct: conf_pct,
        }));
        self.emit_state(effects, Some(reason.to_string()));
        self.emit_rate(effects);
        if analyze {
            self.begin_our_turn(now_ms, effects);
        }
    }

    fn handle_tracker_action(
        &mut self,
        action: TrackerAction,
        obs: &xq_link_vision::Observation,
        now_ms: u64,
        effects: &mut Vec<Effect>,
    ) {
        let conf_pct = Some((obs.mean_confidence * 100.0).round().clamp(1.0, 100.0) as u8);
        match action {
            TrackerAction::None => {}
            TrackerAction::InitialSynced {
                pos,
                our_side: _,
                orientation,
                is_new_game,
            } => {
                self.epoch = self.epoch.wrapping_add(1);
                self.state = SessionState::Tracking;
                self.sync_wait_frames = 0;
                self.sync_nudge_emitted = false;
                let analyze = self.wants_stm_analysis_for(&pos);
                self.phase = Some(if analyze {
                    TurnPhase::OurTurn
                } else {
                    TurnPhase::OpponentTurn
                });
                effects.push(Effect::Emit(LinkEvent::PositionConfirmed {
                    fen: pos.to_fen(),
                    uci: None,
                    wxf: None,
                    ply: 0,
                    orientation,
                    geometry: obs.geometry.clone(),
                    is_new_game,
                    by_us: false,
                    confidence_pct: conf_pct,
                }));
                self.emit_state(effects, None);
                self.emit_rate(effects);
                if analyze {
                    self.begin_our_turn(now_ms, effects);
                }
            }
            TrackerAction::MovesConfirmed {
                steps,
                pos,
                by_us,
                confidence: _,
            } => {
                self.epoch = self.epoch.wrapping_add(1);
                self.watchdog.on_search_stopped();
                effects.push(Effect::StopSearch);
                if !by_us {
                    self.time_mgr
                        .on_opp_move_done(now_ms.saturating_sub(self.turn_started_ms));
                }
                self.turn_started_ms = now_ms;
                for step in &steps {
                    effects.push(Effect::Emit(LinkEvent::PositionConfirmed {
                        fen: step.fen.clone(),
                        uci: Some(step.mv.to_uci()),
                        wxf: Some(step.wxf.clone()),
                        ply: step.ply,
                        orientation: self.tracker.orientation,
                        geometry: obs.geometry.clone(),
                        is_new_game: false,
                        by_us: step.by_us,
                        confidence_pct: conf_pct,
                    }));
                }

                let analyze = self.wants_stm_analysis_for(&pos);
                self.phase = Some(if analyze {
                    TurnPhase::OurTurn
                } else {
                    TurnPhase::OpponentTurn
                });
                self.emit_state(effects, None);
                self.emit_rate(effects);
                if analyze {
                    self.begin_our_turn(now_ms, effects);
                }
            }
            TrackerAction::UndoDetected { to_ply, pos } => {
                self.epoch = self.epoch.wrapping_add(1);
                self.watchdog.on_search_stopped();
                effects.push(Effect::StopSearch);
                effects.push(Effect::Emit(LinkEvent::PositionConfirmed {
                    fen: pos.to_fen(),
                    uci: None,
                    wxf: None,
                    ply: to_ply as u32,
                    orientation: self.tracker.orientation,
                    geometry: obs.geometry.clone(),
                    is_new_game: true,
                    by_us: false,
                    confidence_pct: conf_pct,
                }));
                let analyze = self.wants_stm_analysis_for(&pos);
                self.phase = Some(if analyze {
                    TurnPhase::OurTurn
                } else {
                    TurnPhase::OpponentTurn
                });
                self.emit_state(effects, Some("检测到悔棋回退，已重新同步".into()));
                self.emit_rate(effects);
                if analyze {
                    self.begin_our_turn(now_ms, effects);
                }
            }
            TrackerAction::NewGameDetected {
                pos,
                our_side: _,
                prev_game,
            } => {
                self.on_board_jump(
                    pos,
                    prev_game,
                    obs,
                    conf_pct,
                    now_ms,
                    "检测到新对局开始",
                    true,
                    effects,
                );
            }
            TrackerAction::ForeignBoardDetected {
                pos,
                our_side: _,
                prev_game,
            } => {
                // Table switch / seek board — not a finished-game "新开一局".
                self.on_board_jump(
                    pos,
                    prev_game,
                    obs,
                    conf_pct,
                    now_ms,
                    "检测到外部切换到其它局面，已自动同步",
                    false,
                    effects,
                );
            }
            TrackerAction::ResyncSuggested { fen, reason } => {
                effects.push(Effect::SaveDiagFrame {
                    reason: "unreachable_position".into(),
                });
                effects.push(Effect::Emit(LinkEvent::ResyncSuggested {
                    fen,
                    message: reason,
                }));
            }
            TrackerAction::VerifySucceeded {
                mv,
                wxf,
                pos,
                confidence: _,
            } => {
                self.epoch = self.epoch.wrapping_add(1);
                self.turn_started_ms = now_ms;
                effects.push(Effect::Emit(LinkEvent::PositionConfirmed {
                    fen: pos.to_fen(),
                    uci: Some(mv.to_uci()),
                    wxf: Some(wxf),
                    ply: self.tracker.history.len() as u32,
                    orientation: self.tracker.orientation,
                    geometry: obs.geometry.clone(),
                    is_new_game: false,
                    by_us: true,
                    confidence_pct: conf_pct,
                }));
                self.phase = Some(TurnPhase::OpponentTurn);
                self.emit_state(effects, None);
                self.emit_rate(effects);
            }
            TrackerAction::VerifyRetryClick { mv } => {
                if self.can_act() {
                    if let Some(plan) = self.build_move_input_plan(mv) {
                        effects.push(Effect::Act {
                            epoch: self.epoch,
                            uci: mv.to_uci(),
                            think_delay_ms: 80,
                            plan,
                            window_id: self.window_id,
                        });
                    }
                }
            }
            TrackerAction::VerifyFailed { reason } => {
                effects.push(Effect::SaveDiagFrame {
                    reason: "verify_failed".into(),
                });
                effects.push(Effect::Emit(LinkEvent::Warning { message: reason }));
                self.pause_with_reason(PauseReason::VerificationFailed, effects);
            }
            TrackerAction::GameEnded {
                result,
                reason,
                game,
            } => {
                self.epoch = self.epoch.wrapping_add(1);
                self.watchdog.on_search_stopped();
                effects.push(Effect::StopSearch);
                if !game.moves_uci.is_empty() {
                    effects.push(Effect::PersistGame(game));
                }
                self.state = SessionState::GameOver;
                self.phase = None;
                effects.push(Effect::Emit(LinkEvent::GameOver { result, reason }));
                self.emit_state(effects, None);
                self.emit_rate(effects);
            }
        }
    }

    fn kick_turn_if_newly_actionable(
        &mut self,
        was_can_act: bool,
        now_ms: u64,
        effects: &mut Vec<Effect>,
    ) {
        if !was_can_act
            && self.can_act()
            && self.state == SessionState::Tracking
            && self.wants_stm_analysis()
            && self.tracker.verifying.is_none()
            && !matches!(
                self.phase,
                Some(TurnPhase::Deciding) | Some(TurnPhase::Acting) | Some(TurnPhase::Verifying)
            )
        {
            self.begin_our_turn(now_ms, effects);
        }
    }

    fn begin_our_turn(&mut self, now_ms: u64, effects: &mut Vec<Effect>) {
        self.turn_started_ms = now_ms;
        self.bestmove_changes = 0;
        self.last_best_pv_head = None;
        self.last_pv.clear();
        self.last_eval_cp = None;
        self.eval_swing_cp = 0;

        // Check Ponder cache hit first
        let cur_fen = self.tracker.confirmed.to_fen();
        if let Some(ponder) = self.pending_ponder.take() {
            if ponder.expected_fen == cur_fen {
                self.phase = Some(TurnPhase::Deciding);
                self.on_move_decided(
                    &ponder.best_uci,
                    DecisionSource::PonderHit,
                    ponder.score_cp,
                    now_ms,
                    effects,
                );
                return;
            }
        }

        let ply = self.tracker.history.len() as u32;
        if self.config.use_opening_book && ply <= self.config.advanced.book_max_ply {
            self.phase = Some(TurnPhase::Deciding);
            self.pending_book_fallback = true;
            effects.push(Effect::QueryBook {
                epoch: self.epoch,
                fen: cur_fen,
                ply,
            });
            self.emit_state(effects, None);
            return;
        }

        self.start_engine_search(now_ms, effects);
    }

    fn start_engine_search(&mut self, now_ms: u64, effects: &mut Vec<Effect>) {
        self.phase = Some(TurnPhase::Deciding);
        self.search_started_ms = now_ms;
        self.watchdog.on_search_started(now_ms);
        let style_cap = self.config.derived_pacing().max_ms;
        let budget = self.time_mgr.allocate_budget(
            self.tracker.history.len() as u32,
            &ComplexityInputs {
                legal_move_count: self.tracker.confirmed.legal_moves().len(),
                ..ComplexityInputs::default()
            },
            style_cap,
        );
        effects.push(Effect::Search(SearchReq {
            epoch: self.epoch,
            fen: self.tracker.confirmed.to_fen(),
            budget,
        }));
        self.emit_state(effects, None);
    }

    fn on_move_decided(
        &mut self,
        uci: &str,
        source: DecisionSource,
        score_cp: Option<i32>,
        now_ms: u64,
        effects: &mut Vec<Effect>,
    ) {
        let valid_mv =
            Move::from_uci(uci).filter(|mv| self.tracker.confirmed.legal_moves().contains(mv));
        let Some(mv) = valid_mv else {
            effects.push(Effect::Emit(LinkEvent::Warning {
                message: format!("决策输出非法着法 {uci}，已自动回退引擎计算"),
            }));
            if source != DecisionSource::Engine {
                self.start_engine_search(now_ms, effects);
            }
            return;
        };

        let style_cap = self.config.derived_pacing().max_ms;
        let budget = self.time_mgr.allocate_budget(
            self.tracker.history.len() as u32,
            &ComplexityInputs {
                is_book_hit: matches!(
                    source,
                    DecisionSource::LocalBook | DecisionSource::CloudBook
                ),
                legal_move_count: self.tracker.confirmed.legal_moves().len(),
                bestmove_changes: self.bestmove_changes,
                eval_swing_cp: self.eval_swing_cp,
                ..ComplexityInputs::default()
            },
            style_cap,
        );

        effects.push(Effect::Emit(LinkEvent::Decision {
            epoch: self.epoch,
            uci: uci.to_string(),
            source,
            score_cp,
            budget_ms: budget.hard_ms,
        }));

        if !self.can_act() {
            // Observe / Assist never emit Effect::Act; remain in OurTurn waiting for board change or mode switch
            self.phase = Some(TurnPhase::OurTurn);
            self.emit_state(effects, None);
            return;
        }

        let Some(plan) = self.build_move_input_plan(mv) else {
            effects.push(Effect::Emit(LinkEvent::Warning {
                message: "棋盘几何缺失，无法映射到屏幕坐标".into(),
            }));
            self.pause_with_reason(PauseReason::TargetLost, effects);
            return;
        };

        let elapsed = now_ms.saturating_sub(self.turn_started_ms);
        let complexity_factor = 1.0 + (self.bestmove_changes.min(3) as f64) * 0.15;
        let floor_ms = self.pacer.think_floor_ms(
            self.tracker.history.len() as u32,
            complexity_factor,
            budget.hard_ms,
        );
        let delay_ms = floor_ms.saturating_sub(elapsed);

        if self.tracker.start_verify(mv, now_ms).is_err() {
            return;
        }
        self.phase = Some(TurnPhase::Acting);
        effects.push(Effect::Emit(LinkEvent::ActionPlanned {
            epoch: self.epoch,
            uci: uci.to_string(),
            delay_ms,
        }));
        effects.push(Effect::Act {
            epoch: self.epoch,
            uci: uci.to_string(),
            think_delay_ms: delay_ms,
            plan,
            window_id: self.window_id,
        });
        self.emit_state(effects, None);
        self.emit_rate(effects);
    }

    fn build_move_input_plan(&mut self, mv: Move) -> Option<xq_link_input::InputPlan> {
        let geom = self.last_geometry.as_ref()?;
        let orient = self.tracker.orientation;
        let (fx, fy) = geom.square_to_image(mv.from, orient)?;
        let (tx, ty) = geom.square_to_image(mv.to, orient)?;
        let (sfx, sfy) = self.screen_map.image_to_screen(fx, fy);
        let (stx, sty) = self.screen_map.image_to_screen(tx, ty);
        Some(self.pacer.build_plan(
            self.last_cursor,
            ScreenPx { x: sfx, y: sfy },
            ScreenPx { x: stx, y: sty },
            self.config.advanced.move_gesture,
        ))
    }

    pub fn record_ponder_move(
        &mut self,
        our_mv_uci: &str,
        opp_ponder_uci: &str,
        our_reply_uci: &str,
        score_cp: Option<i32>,
    ) {
        if !self.config.advanced.enable_ponder {
            return;
        }
        let (Some(mv1), Some(mv2), Some(mv3)) = (
            Move::from_uci(our_mv_uci),
            Move::from_uci(opp_ponder_uci),
            Move::from_uci(our_reply_uci),
        ) else {
            return;
        };
        let mut p = self.tracker.confirmed.clone();
        if p.apply(mv1).is_err() || p.apply(mv2).is_err() {
            return;
        }
        if p.legal_moves().contains(&mv3) {
            self.pending_ponder = Some(CachedPonder {
                expected_fen: p.to_fen(),
                best_uci: mv3.to_uci(),
                score_cp,
            });
        }
    }

    fn pause_with_reason(&mut self, reason: PauseReason, effects: &mut Vec<Effect>) {
        if self.state != SessionState::Paused && self.state != SessionState::Idle {
            self.paused_from = Some((self.state, self.phase));
        }
        self.epoch = self.epoch.wrapping_add(1);
        self.watchdog.on_search_stopped();
        effects.push(Effect::StopSearch);
        effects.push(Effect::AbortActuator);
        self.state = SessionState::Paused;
        let msg = match reason {
            PauseReason::Manual => "连线已暂停",
            PauseReason::EmergencyHotkey => "触发全局急停热键，已暂停自动走棋",
            PauseReason::UserIntervention => "检测到鼠标人工移动，已安全暂停自动走棋",
            PauseReason::VerificationFailed => "落子回验未通过，已暂停",
            PauseReason::PermissionLost => "缺少系统输入权限，已暂停自动走棋",
            PauseReason::TargetLost => "目标棋盘丢失，已暂停",
        };
        self.emit_state(effects, Some(msg.to_string()));
        self.emit_rate(effects);
    }

    fn emit_state(&self, effects: &mut Vec<Effect>, reason: Option<String>) {
        effects.push(Effect::Emit(LinkEvent::StateChanged {
            state: self.state,
            phase: self.phase,
            mode: self.config.mode,
            our_side: if self.tracker.synced {
                Some(match self.tracker.our_side {
                    xq_rules::Color::Red => "red".to_string(),
                    xq_rules::Color::Black => "black".to_string(),
                })
            } else {
                None
            },
            epoch: self.epoch,
            autoplay_active: self.can_act()
                && matches!(self.state, SessionState::Tracking | SessionState::Syncing),
            reason,
        }));
    }

    fn emit_rate(&self, effects: &mut Vec<Effect>) {
        effects.push(Effect::SetFrameRate(adaptive_frame_rate(
            self.state,
            self.phase,
            self.config.mode,
        )));
    }
}
