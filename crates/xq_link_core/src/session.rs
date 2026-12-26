use xq_link_input::{MoveGesture, ScreenPx};
use xq_link_vision::{BoardGeometry, BoardVisibility, ScreenMap};
use xq_rules::{Move, Position};

use crate::config::{LinkConfig, LinkMode};
use crate::event::{
    ActuatorEvent, Command, DecisionSource, Effect, EngineEvent, Input, LinkEvent, PauseReason,
    SearchReq, SessionState, SourceKind, TurnPhase,
};
use crate::pacing::Pacer;
use crate::schedule::{adaptive_frame_rate, Watchdog};
use crate::self_heal::{
    evaluate_self_heal_observation, fen_placement, obs_matches_confirmed_high_conf,
    AutoplaySelfHeal, SelfHealEvaluation, AUTOPLAY_SELF_HEAL_TIMEOUT_MS,
};
use crate::time::{ComplexityInputs, TimeManager};
use crate::tracker::{GameTracker, TrackerAction};

#[derive(Clone, Debug)]
struct CachedPonder {
    expected_fen: String,
    best_uci: String,
    score_cp: Option<i32>,
}

/// A click that was blocked by a *transient* execution guard (target window not
/// topmost) is retried in place instead of pausing the whole session. The plan
/// is cached so retries don't re-run decision/verify logic.
#[derive(Clone, Debug)]
struct PendingActRetry {
    epoch: u64,
    next_at_ms: u64,
    /// Timestamp of the first blocked failure (not decision time, so a long
    /// `think_delay_ms` does not consume the retry window before the first click).
    first_blocked_ms: Option<u64>,
    attempts: u32,
    user_intervened: bool,
    plan: xq_link_input::InputPlan,
}

/// How often a blocked click is re-attempted, and the overall retry window.
// Must stay well inside `GameTracker::verify_timeout_ms` (4000ms): the verify
// timer starts at decision time and still governs the whole acting phase.
const ACT_RETRY_INTERVAL_MS: u64 = 250;
const ACT_RETRY_MAX_ATTEMPTS: u32 = 3;
const ACT_RETRY_WINDOW_MS: u64 = 1_200;
/// When the user nudges the mouse during auto-play, yield politely and retry once
/// the cursor has been still instead of locking into permanent Paused state.
const USER_INTERVENED_RETRY_DELAY_MS: u64 = 2_500;
const USER_INTERVENED_RETRY_MAX_ATTEMPTS: u32 = 6;
const USER_INTERVENED_RETRY_WINDOW_MS: u64 = 20_000;

/// After a verify failure we don't hard-pause immediately. The click usually
/// DID land; recognition just lagged (observed 1-2 fps, ~2s/frame). Hand the
/// board back to the normal follow path so `decode_observation` can catch up
/// via 1-ply / 2-ply recovery, and only pause if nothing advances in time.
const VERIFY_CATCHUP_MS: u64 = 9_000;
const VERIFY_CATCHUP_STARTPOS_MS: u64 = 4_000;

#[derive(Clone, Debug)]
struct DeferredAct {
    epoch: u64,
    mv: Move,
    uci: String,
    deferred_at_ms: u64,
}

const OCCLUSION_WAIT_TIMEOUT_MS: u64 = 30_000;
const OCCLUSION_WARNING_PERSIST_MS: u64 = 1_500;
const OCCLUSION_WARNING_MIN_FRAMES: u32 = 3;
const TRANSIENT_EFFECT_MAX_WAIT_MS: u64 = 2_500;
const OCCLUSION_CLEAR_STREAK: u32 = 2;
const AUTO_REIDENTIFY_SYNC_FRAMES: u32 = 5;
const AUTO_REIDENTIFY_SYNC_OCCLUDED_FRAMES: u32 = 8;
const AUTO_REIDENTIFY_SYNC_RETRY_COOLDOWN_MS: u64 = 4_000;
const AUTO_REIDENTIFY_UNREACHABLE_MS: u64 = 3_500;
const AUTO_REIDENTIFY_OCCLUDED_MS: u64 = 6_000;
const AUTO_REIDENTIFY_COOLDOWN_MS: u64 = 18_000;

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
    book_query_deadline_ms: Option<u64>,
    search_hard_deadline_ms: Option<u64>,
    soft_stop_sent: bool,
    engine_error_retries: u8,
    reacquiring_synced: bool,
    pending_act_retry: Option<PendingActRetry>,
    /// Deadline for the post-verify-failure catch-up window, plus the ply count
    /// at entry so we can tell whether the follow path actually advanced.
    verify_catchup: Option<(u64, usize)>,
    autoplay_self_heal: Option<AutoplaySelfHeal>,
    autoplay_self_heal_used_this_turn: bool,
    pending_ponder: Option<CachedPonder>,
    last_ponder_hint: Option<String>,
    paused_from: Option<(SessionState, Option<TurnPhase>)>,
    /// Frames spent in Syncing without a successful InitialSynced; used to nudge calibrate UI.
    sync_wait_frames: u32,
    sync_nudge_emitted: bool,
    sync_auto_reidentify_attempts: u8,
    tracking_auto_reidentify_attempts: u8,
    last_auto_reidentify_ms: Option<u64>,
    board_occluded_since_ms: Option<u64>,
    transient_effect_since_ms: Option<u64>,
    occluded_frame_streak: u32,
    occlusion_clear_streak: u32,
    occlusion_warning_emitted: bool,
    deferred_act: Option<DeferredAct>,
    act_click_start_ms: Option<u64>,
    last_obs: Option<(std::sync::Arc<xq_link_vision::Observation>, u64)>,
    last_analysis_emit_ms: u64,
    last_analysis_depth: u32,
    cached_search_legal_moves: Option<(u64, usize)>,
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
            watchdog: Watchdog::new(10_000),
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
            book_query_deadline_ms: None,
            search_hard_deadline_ms: None,
            soft_stop_sent: false,
            engine_error_retries: 0,
            reacquiring_synced: false,
            pending_act_retry: None,
            verify_catchup: None,
            autoplay_self_heal: None,
            autoplay_self_heal_used_this_turn: false,
            pending_ponder: None,
            last_ponder_hint: None,
            paused_from: None,
            sync_wait_frames: 0,
            sync_nudge_emitted: false,
            sync_auto_reidentify_attempts: 0,
            tracking_auto_reidentify_attempts: 0,
            last_auto_reidentify_ms: None,
            board_occluded_since_ms: None,
            transient_effect_since_ms: None,
            occluded_frame_streak: 0,
            occlusion_clear_streak: 0,
            occlusion_warning_emitted: false,
            deferred_act: None,
            act_click_start_ms: None,
            last_obs: None,
            last_analysis_emit_ms: 0,
            last_analysis_depth: 0,
            cached_search_legal_moves: None,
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
        // Deciding watchdogs (book query timeout / engine silence / search hard cap)
        // must run on *every* input so 6+ fps observations don't starve `Input::Tick`.
        self.check_deciding_watchdogs(now_ms, &mut effects);
        self.check_occlusion_timeout(now_ms, &mut effects);
        // Retry is tick-driven by *any* input (observations arrive at 6+ fps in
        // AutoPlay Acting, while bare Tick inputs are rare at that frame rate).
        self.maybe_retry_act(now_ms, &mut effects);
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
                    self.reacquiring_synced = self.tracker.synced;
                    self.tracker.verifying = None;
                    self.pending_act_retry = None;
                    self.verify_catchup = None;
                    self.autoplay_self_heal = None;
                    self.book_query_deadline_ms = None;
                    self.search_hard_deadline_ms = None;
                    self.pending_book_fallback = false;
                    self.clear_occlusion_state();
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
                let obs = std::sync::Arc::new(*obs);
                self.screen_map = screen_map;
                self.last_cursor = cursor;
                self.last_geometry = Some(obs.geometry.clone());
                self.last_obs = Some((std::sync::Arc::clone(&obs), now_ms));
                if matches!(
                    self.state,
                    SessionState::Acquiring | SessionState::Calibrating | SessionState::Reacquiring
                ) {
                    self.state = SessionState::Syncing;
                    self.sync_wait_frames = 0;
                    self.sync_nudge_emitted = false;
                    self.sync_auto_reidentify_attempts = 0;
                    self.emit_state(&mut effects, None);
                    self.emit_rate(&mut effects);
                }
                let in_click_execution = self.phase == Some(TurnPhase::Acting)
                    && self.act_click_start_ms.is_some_and(|start| now_ms >= start);
                let in_verifying = self.phase == Some(TurnPhase::Verifying);
                let frame_vis = self.effective_visibility(&obs);
                match frame_vis {
                    BoardVisibility::Occluded { .. } => {
                        self.board_occluded_since_ms.get_or_insert(now_ms);
                        self.transient_effect_since_ms = None;
                        self.occluded_frame_streak = self.occluded_frame_streak.saturating_add(1);
                        self.occlusion_clear_streak = 0;
                        if self.can_act()
                            && self.phase == Some(TurnPhase::Acting)
                            && (!in_click_execution || self.occluded_frame_streak >= 2)
                        {
                            if let Some(ver) = self
                                .tracker
                                .verifying
                                .as_ref()
                                .filter(|v| v.click_done_ms.is_none())
                                .cloned()
                            {
                                self.epoch = self.epoch.wrapping_add(1);
                                effects.push(Effect::AbortActuator);
                                self.tracker.verifying = None;
                                self.pending_act_retry = None;
                                self.defer_act_for_occlusion(
                                    ver.expected_mv,
                                    ver.expected_mv.to_uci(),
                                    false,
                                    now_ms,
                                    &mut effects,
                                );
                            }
                        }
                    }
                    BoardVisibility::TransientEffect
                        if !(in_click_execution || in_verifying)
                            && self.board_occluded_since_ms.is_none() =>
                    {
                        let since = *self.transient_effect_since_ms.get_or_insert(now_ms);
                        if now_ms.saturating_sub(since) < TRANSIENT_EFFECT_MAX_WAIT_MS
                            && self.can_act()
                            && self.phase == Some(TurnPhase::Acting)
                        {
                            if let Some(ver) = self
                                .tracker
                                .verifying
                                .as_ref()
                                .filter(|v| v.click_done_ms.is_none())
                                .cloned()
                            {
                                self.epoch = self.epoch.wrapping_add(1);
                                effects.push(Effect::AbortActuator);
                                self.tracker.verifying = None;
                                self.pending_act_retry = None;
                                self.defer_act_for_occlusion(
                                    ver.expected_mv,
                                    ver.expected_mv.to_uci(),
                                    true,
                                    now_ms,
                                    &mut effects,
                                );
                            }
                        }
                    }
                    BoardVisibility::Clear if self.state == SessionState::Syncing => {
                        self.occluded_frame_streak = 0;
                    }
                    _ => {}
                }
                if matches!(
                    self.state,
                    SessionState::Syncing | SessionState::Tracking | SessionState::GameOver
                ) {
                    let had_self_heal = self.autoplay_self_heal.is_some();
                    let action = self.tracker.on_observation(&obs, now_ms);
                    self.handle_tracker_action(action, &obs, now_ms, &mut effects);
                    if had_self_heal {
                        self.resolve_autoplay_self_heal(&obs, frame_vis, now_ms, &mut effects);
                    }
                }
                if self.state == SessionState::Tracking && self.tracker.synced {
                    match frame_vis {
                        BoardVisibility::Clear => {
                            self.transient_effect_since_ms = None;
                            let mut cleared_after_warning = false;
                            if self.board_occluded_since_ms.is_some() {
                                self.occlusion_clear_streak =
                                    self.occlusion_clear_streak.saturating_add(1);
                                if self.occlusion_clear_streak >= OCCLUSION_CLEAR_STREAK {
                                    self.board_occluded_since_ms = None;
                                    self.occluded_frame_streak = 0;
                                    self.occlusion_clear_streak = 0;
                                    cleared_after_warning =
                                        std::mem::take(&mut self.occlusion_warning_emitted);
                                }
                            }
                            if self.board_occluded_since_ms.is_none() {
                                if let Some(deferred) = self.deferred_act.take() {
                                    if deferred.epoch == self.epoch
                                        && self.can_act()
                                        && self
                                            .tracker
                                            .confirmed
                                            .legal_moves()
                                            .contains(&deferred.mv)
                                    {
                                        self.dispatch_move_act(
                                            deferred.mv,
                                            &deferred.uci,
                                            150,
                                            now_ms,
                                            if cleared_after_warning {
                                                Some("外部弹窗已关闭，继续自动走棋".into())
                                            } else {
                                                None
                                            },
                                            &mut effects,
                                        );
                                    }
                                }
                            }
                        }
                        BoardVisibility::TransientEffect => {
                            self.check_occlusion_timeout(now_ms, &mut effects);
                        }
                        BoardVisibility::Occluded { .. } => {
                            self.check_occlusion_timeout(now_ms, &mut effects);
                        }
                    }
                }
                // Recover seamlessly when returning from `BoardLost` to an unchanged synced board.
                if self.state == SessionState::Syncing
                    && self.reacquiring_synced
                    && self.tracker.synced
                    && !obs.quality.is_exposed_bad
                    && obs.mean_confidence >= 0.55
                    && !self.tracker.confirmed.legal_moves().is_empty()
                {
                    self.reacquiring_synced = false;
                    self.state = SessionState::Tracking;
                    let analyze = self.wants_stm_analysis();
                    self.phase = Some(if analyze {
                        TurnPhase::OurTurn
                    } else {
                        TurnPhase::OpponentTurn
                    });
                    self.emit_state(&mut effects, Some("棋盘已重新定位，恢复跟踪".into()));
                    self.emit_rate(&mut effects);
                    if analyze {
                        self.begin_our_turn(now_ms, &mut effects);
                    }
                }
                // Grid locked but piece recognition not ready → stay Syncing; try silent auto-reidentify (and periodic retries) before/after nudging user.
                if self.state == SessionState::Syncing && !self.tracker.synced {
                    self.sync_wait_frames = self.sync_wait_frames.saturating_add(1);
                    let sync_reidentify_due = (frame_vis == BoardVisibility::Clear
                        && self.sync_wait_frames >= AUTO_REIDENTIFY_SYNC_FRAMES)
                        || self.occluded_frame_streak >= AUTO_REIDENTIFY_SYNC_OCCLUDED_FRAMES;
                    if sync_reidentify_due
                        && !obs.quality.is_animating
                        && !obs.quality.is_exposed_bad
                        && self.sync_auto_reidentify_cooled(now_ms)
                    {
                        let reset_templates =
                            self.sync_auto_reidentify_attempts >= 2 && obs.mean_confidence < 0.70;
                        self.sync_auto_reidentify_attempts =
                            self.sync_auto_reidentify_attempts.saturating_add(1);
                        self.last_auto_reidentify_ms = Some(now_ms);
                        effects.push(Effect::AutoReidentify { reset_templates });
                    }
                    if !self.sync_nudge_emitted && self.sync_wait_frames >= 10 {
                        self.sync_nudge_emitted = true;
                        let fen = Position::start().to_fen();
                        let (resync_msg, warn_msg) = if self.sync_auto_reidentify_attempts > 0 {
                            (
                                "已自动尝试重新识别，但棋子识别仍未就绪。请打开「校准与预览」查看失败原因或直接点击红/黄格修正",
                                "已自动尝试重新识别仍未同步——请到校准页查看并修正",
                            )
                        } else {
                            (
                                "棋盘网格已锁定，但棋子识别尚未就绪。请打开「校准与预览」，点「重新识别」或展开「高级纠错」按 FEN 校准一次",
                                "棋盘已找到，等待局面同步——请到校准页点「重新识别」",
                            )
                        };
                        effects.push(Effect::Emit(LinkEvent::ResyncSuggested {
                            fen,
                            message: resync_msg.into(),
                        }));
                        effects.push(Effect::Emit(LinkEvent::Warning {
                            message: warn_msg.into(),
                        }));
                    }
                } else if self.state == SessionState::Tracking && self.tracker.synced {
                    if frame_vis == BoardVisibility::Clear
                        && self.board_occluded_since_ms.is_none()
                        && self.tracker.unreachable_elapsed_ms(now_ms).is_none()
                    {
                        self.tracking_auto_reidentify_attempts = 0;
                    } else if !matches!(self.phase, Some(TurnPhase::Acting | TurnPhase::Verifying))
                        && self.tracker.verifying.is_none()
                        && self.autoplay_self_heal.is_none()
                        && !obs.quality.is_animating
                        && !obs.quality.is_exposed_bad
                        && self.auto_reidentify_cooled(now_ms)
                    {
                        let clear_unreachable = frame_vis == BoardVisibility::Clear
                            && self.board_occluded_since_ms.is_none()
                            && self.transient_effect_since_ms.is_none()
                            && self
                                .tracker
                                .unreachable_elapsed_ms(now_ms)
                                .is_some_and(|ms| ms >= AUTO_REIDENTIFY_UNREACHABLE_MS);
                        let sustained_occluded =
                            self.board_occluded_since_ms.is_some_and(|since| {
                                now_ms.saturating_sub(since) >= AUTO_REIDENTIFY_OCCLUDED_MS
                            });
                        if clear_unreachable || sustained_occluded {
                            let reset_templates = self.tracking_auto_reidentify_attempts >= 1
                                && obs.mean_confidence < 0.65;
                            self.tracking_auto_reidentify_attempts =
                                self.tracking_auto_reidentify_attempts.saturating_add(1);
                            self.last_auto_reidentify_ms = Some(now_ms);
                            effects.push(Effect::AutoReidentify { reset_templates });
                        }
                    }
                }
            }
            Input::Book { epoch, res } => {
                if epoch != self.epoch {
                    return effects;
                }
                self.book_query_deadline_ms = None;
                if self.state != SessionState::Tracking || self.phase != Some(TurnPhase::Deciding) {
                    return effects;
                }
                if let Some(uci) = res.hit_uci {
                    self.pending_book_fallback = false;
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

                        let should_emit_analysis = depth > self.last_analysis_depth
                            || now_ms.saturating_sub(self.last_analysis_emit_ms) >= 100;
                        if should_emit_analysis {
                            self.last_analysis_depth = depth;
                            self.last_analysis_emit_ms = now_ms;
                            effects.push(Effect::Emit(LinkEvent::Analysis {
                                epoch,
                                depth,
                                score_cp,
                                pv,
                                nps,
                            }));
                        }

                        // Soft time-limit stop check
                        let legal_move_count = match self.cached_search_legal_moves {
                            Some((ep, cnt)) if ep == epoch => cnt,
                            _ => {
                                let cnt = self.tracker.confirmed.legal_moves().len();
                                self.cached_search_legal_moves = Some((epoch, cnt));
                                cnt
                            }
                        };
                        let style_cap = self.config.derived_pacing().max_ms;
                        let budget = self.time_mgr.allocate_budget_for_side(
                            self.tracker.history.len() as u32,
                            &ComplexityInputs {
                                legal_move_count,
                                is_recapture: false,
                                is_book_hit: false,
                                bestmove_changes: self.bestmove_changes,
                                eval_swing_cp: self.eval_swing_cp,
                                is_mate,
                            },
                            style_cap,
                            self.tracker.our_side,
                        );
                        let elapsed = now_ms.saturating_sub(self.search_started_ms);
                        if !self.soft_stop_sent
                            && (is_mate || (elapsed >= budget.soft_ms && depth >= 10))
                        {
                            self.soft_stop_sent = true;
                            effects.push(Effect::StopSearch);
                        }
                    }
                    EngineEvent::BestMove { uci, ponder } => {
                        self.clear_search_state();
                        self.book_query_deadline_ms = None;
                        self.pending_book_fallback = false;
                        self.engine_error_retries = 0;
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
                        self.clear_search_state();
                        effects.push(Effect::Emit(LinkEvent::Warning { message }));
                        if self.state == SessionState::Tracking
                            && self.phase == Some(TurnPhase::Deciding)
                        {
                            if self.engine_error_retries < 2 {
                                self.engine_error_retries =
                                    self.engine_error_retries.saturating_add(1);
                                self.epoch = self.epoch.wrapping_add(1);
                                effects.push(Effect::RestartEngine);
                                self.start_engine_search(now_ms, &mut effects);
                            } else {
                                self.pause_with_reason(PauseReason::Manual, &mut effects);
                            }
                        }
                    }
                }
            }
            Input::Actuator { epoch, ev } => {
                if epoch != self.epoch {
                    return effects;
                }
                match ev {
                    ActuatorEvent::Completed => {
                        self.pending_act_retry = None;
                        self.act_click_start_ms = None;
                        self.tracker.on_action_completed(now_ms);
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
                        self.act_click_start_ms = None;
                        effects.push(Effect::Emit(LinkEvent::Warning {
                            message: "检测到鼠标移动，鼠标静止后将自动继续走棋".into(),
                        }));
                        if !self.schedule_act_retry_inner(epoch, now_ms, true) {
                            self.pause_with_reason(PauseReason::UserIntervention, &mut effects);
                        }
                    }
                    // Transient execution guard: the target window may briefly lose
                    // topmost (e.g. notification banner). Retry in place instead of
                    // dropping into Paused immediately.
                    ActuatorEvent::TargetNotForeground { detail } => {
                        let base = "目标窗口未置顶且未能自动切到前台，请切到外部棋盘所在桌面/窗口（如在 macOS 多桌面请开启「切换到包含打开窗口的桌面」；按急停热键可停止）";
                        let message =
                            match detail.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
                                Some(d) => format!("{base} [诊断: {d}]"),
                                None => base.into(),
                            };
                        effects.push(Effect::Emit(LinkEvent::Warning { message }));
                        if !self.schedule_act_retry(epoch, now_ms) {
                            self.pause_with_reason(PauseReason::Manual, &mut effects);
                        }
                    }
                    ActuatorEvent::PermissionDenied { message } => {
                        self.pending_act_retry = None;
                        effects.push(Effect::Emit(LinkEvent::Warning {
                            message: message.clone(),
                        }));
                        self.pause_with_reason_message(
                            PauseReason::PermissionLost,
                            Some(message),
                            &mut effects,
                        );
                    }
                    ActuatorEvent::Failed { message } => {
                        self.pending_act_retry = None;
                        effects.push(Effect::Emit(LinkEvent::Warning {
                            message: message.clone(),
                        }));
                        self.pause_with_reason_message(
                            PauseReason::VerificationFailed,
                            Some(message),
                            &mut effects,
                        );
                    }
                    ActuatorEvent::Aborted => {
                        // Cancelled by abort flag / superseded generation. Keep the
                        // cached plan for the retry path (a newer Act already cleared it).
                    }
                }
            }
            Input::Tick => {}
        }
        // Check post-verify-failure catch-up *after* handling the incoming observation
        // so a valid landing frame arriving right at/after the deadline confirms first.
        self.check_verify_catchup(now_ms, &mut effects);
        self.check_autoplay_self_heal_timeout(now_ms, &mut effects);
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
                self.pending_act_retry = None;
                self.verify_catchup = None;
                self.autoplay_self_heal = None;
                self.autoplay_self_heal_used_this_turn = false;
                self.book_query_deadline_ms = None;
                self.search_hard_deadline_ms = None;
                self.pending_book_fallback = false;
                self.engine_error_retries = 0;
                self.reacquiring_synced = false;
                self.clear_occlusion_state();
                if self.config.mode == LinkMode::AutoPlay {
                    // Pure core stays in Observe until host sends ConfirmAutoPlaySession.
                    self.config.mode = LinkMode::Observe;
                }
                self.tracker.reset();
                self.time_mgr.reset(self.config.advanced.time_control);
                self.watchdog.on_search_stopped();
                self.state = SessionState::Acquiring;
                self.phase = None;
                self.sync_wait_frames = 0;
                self.sync_nudge_emitted = false;
                self.sync_auto_reidentify_attempts = 0;
                self.tracking_auto_reidentify_attempts = 0;
                self.last_auto_reidentify_ms = None;
                self.emit_state(effects, None);
                self.emit_rate(effects);
            }
            Command::Stop => {
                let already_terminal = self.state == SessionState::GameOver
                    || self.paused_from.map(|(s, _)| s) == Some(SessionState::GameOver);
                if self.state != SessionState::Idle && !already_terminal {
                    let game = self.tracker.draft_record("*");
                    if !game.moves_uci.is_empty() {
                        effects.push(Effect::PersistGame(game));
                    }
                }
                self.epoch = self.epoch.wrapping_add(1);
                self.session_autoplay_confirmed = false;
                self.tracking_auto_reidentify_attempts = 0;
                self.last_auto_reidentify_ms = None;
                self.pending_act_retry = None;
                self.verify_catchup = None;
                self.autoplay_self_heal = None;
                self.autoplay_self_heal_used_this_turn = false;
                self.book_query_deadline_ms = None;
                self.search_hard_deadline_ms = None;
                self.pending_book_fallback = false;
                self.engine_error_retries = 0;
                self.reacquiring_synced = false;
                self.paused_from = None;
                self.clear_occlusion_state();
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
                self.pending_act_retry = None;
                self.verify_catchup = None;
                self.autoplay_self_heal = None;
                self.autoplay_self_heal_used_this_turn = false;
                self.book_query_deadline_ms = None;
                self.search_hard_deadline_ms = None;
                self.pending_book_fallback = false;
                self.engine_error_retries = 0;
                self.clear_occlusion_state();
                if self.state == SessionState::Paused {
                    let (prev_state, prev_phase) = self
                        .paused_from
                        .take()
                        .unwrap_or((SessionState::Syncing, None));
                    self.state = prev_state;
                    self.phase = match prev_phase {
                        Some(TurnPhase::Verifying)
                        | Some(TurnPhase::Acting)
                        | Some(TurnPhase::Deciding) => {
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
                    if self.state != SessionState::Tracking && self.auto_reidentify_cooled(now_ms) {
                        self.last_auto_reidentify_ms = Some(now_ms);
                        effects.push(Effect::AutoReidentify {
                            reset_templates: false,
                        });
                    }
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
                if was_can_act && !self.can_act() {
                    self.abort_autoplay_inflight(effects);
                } else if !self.can_act() {
                    self.deferred_act = None;
                }
                self.emit_state(effects, None);
                self.emit_rate(effects);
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
                    self.emit_rate(effects);
                    self.kick_turn_if_newly_actionable(was_can_act, now_ms, effects);
                } else {
                    self.session_autoplay_confirmed = false;
                    if self.config.mode == LinkMode::AutoPlay {
                        self.config.mode = LinkMode::Observe;
                    }
                    if was_can_act && !self.can_act() {
                        self.abort_autoplay_inflight(effects);
                    } else {
                        self.deferred_act = None;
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
                    self.emit_rate(effects);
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
                if was_can_act && !self.can_act() {
                    self.abort_autoplay_inflight(effects);
                } else if !self.can_act() {
                    self.deferred_act = None;
                }
                self.emit_state(effects, None);
                self.emit_rate(effects);
                self.kick_turn_if_newly_actionable(was_can_act, now_ms, effects);
            }
            Command::ResyncWithFen {
                fen,
                our_side,
                orientation,
            } => {
                self.apply_full_resync(&fen, our_side, orientation, now_ms, effects);
            }
            Command::ReconcileVision {
                fen,
                our_side,
                orientation,
            } => {
                let stay_paused =
                    self.state == SessionState::Paused && self.config.mode == LinkMode::AutoPlay;
                if self.tracker.synced && !self.tracker.history.is_empty() {
                    let orient_matches =
                        orientation.map_or(true, |o| o == self.tracker.orientation);
                    if orient_matches {
                        if let Some((last_obs, rx_ms)) = self.last_obs.clone() {
                            if now_ms.saturating_sub(rx_ms) <= 5_000 {
                                self.epoch = self.epoch.wrapping_add(1);
                                self.pending_act_retry = None;
                                self.verify_catchup = None;
                                self.autoplay_self_heal = None;
                                self.autoplay_self_heal_used_this_turn = false;
                                self.deferred_act = None;
                                self.book_query_deadline_ms = None;
                                self.search_hard_deadline_ms = None;
                                self.pending_book_fallback = false;
                                self.engine_error_retries = 0;
                                self.reacquiring_synced = false;
                                self.clear_occlusion_state();
                                self.watchdog.on_search_stopped();
                                effects.push(Effect::StopSearch);
                                effects.push(Effect::AbortActuator);
                                match our_side.as_deref() {
                                    Some("black" | "b") => {
                                        self.tracker.our_side_override =
                                            Some(xq_rules::Color::Black);
                                        self.tracker.our_side = xq_rules::Color::Black;
                                    }
                                    Some("red" | "r") => {
                                        self.tracker.our_side_override = Some(xq_rules::Color::Red);
                                        self.tracker.our_side = xq_rules::Color::Red;
                                    }
                                    _ => {}
                                }
                                if let Some(action) =
                                    self.tracker.try_soft_reconcile(&last_obs, now_ms)
                                {
                                    if matches!(action, TrackerAction::None) {
                                        self.sync_wait_frames = 0;
                                        self.sync_nudge_emitted = false;
                                        self.sync_auto_reidentify_attempts = 0;
                                        let analyze = self.wants_stm_analysis();
                                        let next_phase = Some(if analyze {
                                            TurnPhase::OurTurn
                                        } else {
                                            TurnPhase::OpponentTurn
                                        });
                                        let conf_pct = Some(
                                            (last_obs.mean_confidence * 100.0)
                                                .round()
                                                .clamp(1.0, 100.0)
                                                as u8,
                                        );
                                        effects.push(Effect::Emit(LinkEvent::PositionConfirmed {
                                            fen: self.tracker.confirmed.to_fen(),
                                            uci: None,
                                            wxf: None,
                                            ply: self.tracker.history.len() as u32,
                                            truncate_to_ply: None,
                                            orientation: self.tracker.orientation,
                                            geometry: last_obs.geometry.clone(),
                                            is_new_game: false,
                                            by_us: false,
                                            confidence_pct: conf_pct,
                                        }));
                                        if stay_paused {
                                            self.state = SessionState::Paused;
                                            self.phase = next_phase;
                                            self.paused_from =
                                                Some((SessionState::Tracking, next_phase));
                                            self.emit_state(
                                                effects,
                                                Some(
                                                    "已对齐当前盘面，确认无误后点击「继续走棋」"
                                                        .into(),
                                                ),
                                            );
                                            self.emit_rate(effects);
                                        } else {
                                            self.state = SessionState::Tracking;
                                            self.paused_from = None;
                                            self.phase = next_phase;
                                            self.emit_state(
                                                effects,
                                                Some("已对齐当前对局，保留历史着法".into()),
                                            );
                                            self.emit_rate(effects);
                                            if analyze {
                                                self.begin_our_turn(now_ms, effects);
                                            }
                                        }
                                    } else if stay_paused {
                                        // Refresh board state while staying safely paused in AutoPlay.
                                        self.apply_full_resync(
                                            &fen,
                                            our_side,
                                            orientation,
                                            now_ms,
                                            effects,
                                        );
                                    } else {
                                        self.state = SessionState::Tracking;
                                        self.paused_from = None;
                                        self.handle_tracker_action(
                                            action, &last_obs, now_ms, effects,
                                        );
                                    }
                                    return;
                                }
                            }
                        }
                    }
                }
                self.apply_full_resync(&fen, our_side, orientation, now_ms, effects);
            }
            Command::SetOurSide {
                our_side,
                orientation,
            } => {
                if let Some(orient) = orientation {
                    self.tracker.orientation = orient;
                }
                let mut side_changed = false;
                if let Some(raw) = our_side.as_deref() {
                    let (override_val, next_side) = match raw {
                        "black" | "b" => {
                            (Some(xq_rules::Color::Black), Some(xq_rules::Color::Black))
                        }
                        "red" | "r" => (Some(xq_rules::Color::Red), Some(xq_rules::Color::Red)),
                        "auto" => (
                            None,
                            Some(match self.tracker.orientation {
                                xq_link_vision::Orientation::BlackBottom => xq_rules::Color::Black,
                                xq_link_vision::Orientation::RedBottom => xq_rules::Color::Red,
                            }),
                        ),
                        _ => (self.tracker.our_side_override, None),
                    };
                    self.tracker.our_side_override = override_val;
                    if let Some(s) = next_side {
                        if self.tracker.our_side != s {
                            self.tracker.our_side = s;
                            side_changed = true;
                        }
                    }
                }
                let side_label = if side_changed || our_side.is_some() {
                    Some(
                        match self.tracker.our_side {
                            xq_rules::Color::Red => "red",
                            xq_rules::Color::Black => "black",
                        }
                        .to_string(),
                    )
                } else {
                    None
                };
                effects.push(Effect::Emit(LinkEvent::OrientationChanged {
                    orientation: self.tracker.orientation,
                    our_side: side_label,
                }));
                if self.state == SessionState::Tracking {
                    let analyze = self.wants_stm_analysis();
                    let in_flight = matches!(
                        self.phase,
                        Some(
                            TurnPhase::Deciding
                                | TurnPhase::Pacing
                                | TurnPhase::Acting
                                | TurnPhase::Verifying
                        )
                    );
                    if !in_flight || side_changed {
                        if in_flight && side_changed {
                            self.epoch = self.epoch.wrapping_add(1);
                            self.clear_search_state();
                            self.deferred_act = None;
                            self.pending_act_retry = None;
                            self.tracker.verifying = None;
                            effects.push(Effect::StopSearch);
                            effects.push(Effect::AbortActuator);
                        }
                        self.phase = Some(if analyze {
                            TurnPhase::OurTurn
                        } else {
                            TurnPhase::OpponentTurn
                        });
                        self.emit_state(effects, None);
                        if analyze {
                            self.begin_our_turn(now_ms, effects);
                        }
                    } else {
                        self.emit_state(effects, None);
                    }
                } else {
                    self.emit_state(effects, None);
                }
            }
            Command::SyncOurTurnNow => {
                if self.state == SessionState::Tracking {
                    if self.config.mode == LinkMode::AutoPlay {
                        self.epoch = self.epoch.wrapping_add(1);
                        self.clear_search_state();
                        self.deferred_act = None;
                        self.pending_act_retry = None;
                        self.tracker.verifying = None;
                        self.book_query_deadline_ms = None;
                        self.search_hard_deadline_ms = None;
                        self.pending_book_fallback = false;
                        effects.push(Effect::StopSearch);
                        effects.push(Effect::AbortActuator);
                        self.begin_our_turn(now_ms, effects);
                    }
                } else {
                    effects.push(Effect::Emit(LinkEvent::ResyncSuggested {
                        fen: Position::start().to_fen(),
                        message: "尚未完成局面同步。请打开「校准与预览」，点「重新识别」完成校准"
                            .into(),
                    }));
                    effects.push(Effect::Emit(LinkEvent::Warning {
                        message: match self.state {
                            SessionState::Acquiring => {
                                "仍在寻窗：请确认目标窗口可见；预览有网格时可到校准页点「重新识别」"
                                    .into()
                            }
                            SessionState::Syncing => {
                                "棋盘已定位但未同步：请到「校准与预览」点「重新识别」".into()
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

    fn apply_full_resync(
        &mut self,
        fen: &str,
        our_side: Option<String>,
        orientation: Option<xq_link_vision::Orientation>,
        now_ms: u64,
        effects: &mut Vec<Effect>,
    ) {
        if let Ok(pos) = Position::from_fen(fen) {
            if pos.validate_setup().is_ok() {
                self.epoch = self.epoch.wrapping_add(1);
                self.pending_act_retry = None;
                self.verify_catchup = None;
                self.autoplay_self_heal = None;
                self.autoplay_self_heal_used_this_turn = false;
                self.deferred_act = None;
                self.book_query_deadline_ms = None;
                self.search_hard_deadline_ms = None;
                self.pending_book_fallback = false;
                self.engine_error_retries = 0;
                self.reacquiring_synced = false;
                self.clear_occlusion_state();
                self.watchdog.on_search_stopped();
                effects.push(Effect::StopSearch);
                effects.push(Effect::AbortActuator);
                let orient = orientation.unwrap_or(self.tracker.orientation);
                let (side_override, side) = match our_side.as_deref() {
                    Some("black" | "b") => (Some(xq_rules::Color::Black), xq_rules::Color::Black),
                    Some("red" | "r") => (Some(xq_rules::Color::Red), xq_rules::Color::Red),
                    None | Some("auto") => (
                        None,
                        match orient {
                            xq_link_vision::Orientation::BlackBottom => xq_rules::Color::Black,
                            xq_link_vision::Orientation::RedBottom => xq_rules::Color::Red,
                        },
                    ),
                    Some(_) => (None, xq_rules::Color::Red),
                };
                let stay_paused =
                    self.state == SessionState::Paused && self.config.mode == LinkMode::AutoPlay;
                self.tracker.our_side_override = side_override;
                self.tracker.force_resync(pos.clone(), side, orient);
                self.tracker.mark_stm_uncertain_if_unknown();
                self.sync_wait_frames = 0;
                self.sync_nudge_emitted = false;
                self.sync_auto_reidentify_attempts = 0;
                self.tracking_auto_reidentify_attempts = 0;
                self.last_auto_reidentify_ms = None;
                let analyze = self.wants_stm_analysis();
                let next_phase = Some(if analyze {
                    TurnPhase::OurTurn
                } else {
                    TurnPhase::OpponentTurn
                });
                let geom = self
                    .last_geometry
                    .clone()
                    .unwrap_or_else(|| BoardGeometry::from_affine(0.0, 0.0, 1.0, 1.0));
                effects.push(Effect::Emit(LinkEvent::PositionConfirmed {
                    fen: self.tracker.confirmed.to_fen(),
                    uci: None,
                    wxf: None,
                    ply: 0,
                    truncate_to_ply: None,
                    orientation: orient,
                    geometry: geom,
                    is_new_game: false,
                    by_us: false,
                    confidence_pct: None,
                }));
                if stay_paused {
                    self.state = SessionState::Paused;
                    self.phase = next_phase;
                    self.paused_from = Some((SessionState::Tracking, next_phase));
                    self.emit_state(
                        effects,
                        Some("已对齐当前盘面，确认无误后点击「继续走棋」".into()),
                    );
                    self.emit_rate(effects);
                } else {
                    self.state = SessionState::Tracking;
                    self.paused_from = None;
                    self.phase = next_phase;
                    self.emit_state(effects, Some("已重新同步当前画面".into()));
                    self.emit_rate(effects);
                    if analyze {
                        self.begin_our_turn(now_ms, effects);
                    }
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

    // Board-jump handling carries one event's worth of context; keep the explicit
    // argument list rather than hiding it behind a single-use parameter struct.
    #[allow(clippy::too_many_arguments)]
    fn on_board_jump(
        &mut self,
        mut pos: xq_rules::Position,
        prev_game: crate::event::GameRecordDraft,
        obs: &xq_link_vision::Observation,
        conf_pct: Option<u8>,
        now_ms: u64,
        reason: &str,
        is_new_game: bool,
        autoplay_pause_reason: Option<PauseReason>,
        effects: &mut Vec<Effect>,
    ) {
        // `argmax_position` stamps the new board with the OLD `confirmed`
        // side-to-move, which is unreliable after a forced resync. On a real
        // table switch / catch-up the client has already landed on the position
        // we must respond to, so align STM with our calibrated side. Otherwise
        // the session sits in OpponentTurn waiting for a move that will never
        // come (and the engine would search the wrong side).
        if self.config.mode == LinkMode::AutoPlay
            && !is_new_game
            && pos.side_to_move != self.tracker.our_side
        {
            // Only align STM with our side if the resulting position is legal
            // (e.g., if the opponent's king is currently in check, it must be
            // the opponent's turn and flipping STM would create an illegal FEN).
            let mut candidate = pos.clone();
            candidate.side_to_move = self.tracker.our_side;
            if candidate.validate_setup().is_ok() {
                pos.side_to_move = self.tracker.our_side;
                self.tracker
                    .set_resynced_side_to_move(self.tracker.our_side);
            }
        }
        self.epoch = self.epoch.wrapping_add(1);
        self.pending_act_retry = None;
        self.verify_catchup = None;
        self.autoplay_self_heal = None;
        self.book_query_deadline_ms = None;
        self.search_hard_deadline_ms = None;
        self.pending_book_fallback = false;
        self.engine_error_retries = 0;
        self.reacquiring_synced = false;
        self.clear_occlusion_state();
        self.watchdog.on_search_stopped();
        effects.push(Effect::StopSearch);
        effects.push(Effect::AbortActuator);
        if !prev_game.moves_uci.is_empty() {
            effects.push(Effect::PersistGame(prev_game));
        }
        self.time_mgr.reset(self.config.advanced.time_control);
        self.state = SessionState::Tracking;
        self.sync_wait_frames = 0;
        self.sync_nudge_emitted = false;
        self.sync_auto_reidentify_attempts = 0;
        self.tracking_auto_reidentify_attempts = 0;
        self.last_auto_reidentify_ms = None;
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
            truncate_to_ply: None,
            orientation: self.tracker.orientation,
            geometry: obs.geometry.clone(),
            is_new_game,
            by_us: false,
            confidence_pct: conf_pct,
        }));
        if let Some(pause_reason) = autoplay_pause_reason {
            if self.config.mode == LinkMode::AutoPlay
                && !self.config.advanced.auto_continue_new_game
            {
                self.pause_with_reason(pause_reason, effects);
                return;
            }
        }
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
                self.autoplay_self_heal = None;
                self.autoplay_self_heal_used_this_turn = false;
                self.reacquiring_synced = false;
                self.clear_occlusion_state();
                self.state = SessionState::Tracking;
                self.sync_wait_frames = 0;
                self.sync_nudge_emitted = false;
                self.sync_auto_reidentify_attempts = 0;
                self.tracking_auto_reidentify_attempts = 0;
                self.last_auto_reidentify_ms = None;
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
                    truncate_to_ply: None,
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
                self.verify_catchup = None;
                self.autoplay_self_heal = None;
                self.autoplay_self_heal_used_this_turn = false;
                self.deferred_act = None;
                self.book_query_deadline_ms = None;
                self.search_hard_deadline_ms = None;
                self.pending_book_fallback = false;
                self.engine_error_retries = 0;
                if (self.reacquiring_synced && self.state == SessionState::Syncing)
                    || self.state == SessionState::GameOver
                {
                    self.state = SessionState::Tracking;
                }
                self.reacquiring_synced = false;
                self.epoch = self.epoch.wrapping_add(1);
                self.tracking_auto_reidentify_attempts = 0;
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
                        truncate_to_ply: None,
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
            TrackerAction::LastMoveRevised {
                to_ply,
                step,
                pos,
                confidence: _,
            } => {
                self.verify_catchup = None;
                self.autoplay_self_heal = None;
                self.autoplay_self_heal_used_this_turn = false;
                self.deferred_act = None;
                self.pending_act_retry = None;
                self.book_query_deadline_ms = None;
                self.search_hard_deadline_ms = None;
                self.pending_book_fallback = false;
                self.engine_error_retries = 0;
                if (self.reacquiring_synced && self.state == SessionState::Syncing)
                    || (self.state == SessionState::GameOver && !pos.legal_moves().is_empty())
                {
                    self.state = SessionState::Tracking;
                }
                self.reacquiring_synced = false;
                self.epoch = self.epoch.wrapping_add(1);
                self.tracking_auto_reidentify_attempts = 0;
                self.clear_search_state();
                effects.push(Effect::StopSearch);
                effects.push(Effect::AbortActuator);
                self.turn_started_ms = now_ms;
                effects.push(Effect::Emit(LinkEvent::PositionConfirmed {
                    fen: step.fen.clone(),
                    uci: Some(step.mv.to_uci()),
                    wxf: Some(step.wxf.clone()),
                    ply: step.ply,
                    truncate_to_ply: Some(to_ply as u32),
                    orientation: self.tracker.orientation,
                    geometry: obs.geometry.clone(),
                    is_new_game: false,
                    by_us: step.by_us,
                    confidence_pct: conf_pct,
                }));

                if pos.legal_moves().is_empty() {
                    let result = if pos.side_to_move == xq_rules::Color::Red {
                        "0-1"
                    } else {
                        "1-0"
                    }
                    .to_string();
                    let game = self.tracker.draft_record(&result);
                    if !game.moves_uci.is_empty() {
                        effects.push(Effect::PersistGame(game));
                    }
                    self.state = SessionState::GameOver;
                    self.phase = None;
                    effects.push(Effect::Emit(LinkEvent::GameOver {
                        result,
                        reason: "无合法着法（绝杀或困毙）".to_string(),
                    }));
                    self.emit_state(effects, None);
                    self.emit_rate(effects);
                } else {
                    let analyze = self.wants_stm_analysis_for(&pos);
                    self.phase = Some(if analyze {
                        TurnPhase::OurTurn
                    } else {
                        TurnPhase::OpponentTurn
                    });
                    self.emit_state(effects, Some("已修正滑动中途着法并保留棋谱".into()));
                    self.emit_rate(effects);
                    if analyze {
                        self.begin_our_turn(now_ms, effects);
                    }
                }
            }
            TrackerAction::UndoDetected { to_ply, pos } => {
                self.verify_catchup = None;
                self.autoplay_self_heal = None;
                self.autoplay_self_heal_used_this_turn = false;
                self.pending_act_retry = None;
                self.book_query_deadline_ms = None;
                self.search_hard_deadline_ms = None;
                self.pending_book_fallback = false;
                self.engine_error_retries = 0;
                self.clear_occlusion_state();
                if (self.reacquiring_synced && self.state == SessionState::Syncing)
                    || self.state == SessionState::GameOver
                {
                    self.state = SessionState::Tracking;
                }
                self.reacquiring_synced = false;
                self.epoch = self.epoch.wrapping_add(1);
                self.tracking_auto_reidentify_attempts = 0;
                self.watchdog.on_search_stopped();
                effects.push(Effect::StopSearch);
                effects.push(Effect::AbortActuator);
                effects.push(Effect::Emit(LinkEvent::PositionConfirmed {
                    fen: pos.to_fen(),
                    uci: None,
                    wxf: None,
                    ply: to_ply as u32,
                    truncate_to_ply: Some(to_ply as u32),
                    orientation: self.tracker.orientation,
                    geometry: obs.geometry.clone(),
                    is_new_game: false,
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
                self.autoplay_self_heal_used_this_turn = false;
                self.on_board_jump(
                    pos,
                    prev_game,
                    obs,
                    conf_pct,
                    now_ms,
                    "检测到新对局开始",
                    true,
                    Some(PauseReason::NewGameReady),
                    effects,
                );
            }
            TrackerAction::NewGameWithOpeningMove {
                step,
                pos,
                our_side: _,
                prev_game,
            } => {
                self.epoch = self.epoch.wrapping_add(1);
                self.pending_act_retry = None;
                self.verify_catchup = None;
                self.autoplay_self_heal = None;
                self.autoplay_self_heal_used_this_turn = false;
                self.deferred_act = None;
                self.clear_search_state();
                self.engine_error_retries = 0;
                self.reacquiring_synced = false;
                self.clear_occlusion_state();
                self.watchdog.on_search_stopped();
                effects.push(Effect::StopSearch);
                effects.push(Effect::AbortActuator);
                if !prev_game.moves_uci.is_empty() {
                    effects.push(Effect::PersistGame(prev_game));
                }
                self.time_mgr.reset(self.config.advanced.time_control);
                self.state = SessionState::Tracking;
                self.sync_wait_frames = 0;
                self.sync_nudge_emitted = false;
                self.sync_auto_reidentify_attempts = 0;
                self.tracking_auto_reidentify_attempts = 0;
                self.last_auto_reidentify_ms = None;
                self.turn_started_ms = now_ms;
                effects.push(Effect::Emit(LinkEvent::PositionConfirmed {
                    fen: Position::start().to_fen(),
                    uci: None,
                    wxf: None,
                    ply: 0,
                    truncate_to_ply: None,
                    orientation: self.tracker.orientation,
                    geometry: obs.geometry.clone(),
                    is_new_game: true,
                    by_us: false,
                    confidence_pct: conf_pct,
                }));
                effects.push(Effect::Emit(LinkEvent::PositionConfirmed {
                    fen: step.fen,
                    uci: Some(step.mv.to_uci()),
                    wxf: Some(step.wxf),
                    ply: step.ply,
                    truncate_to_ply: None,
                    orientation: self.tracker.orientation,
                    geometry: obs.geometry.clone(),
                    is_new_game: false,
                    by_us: step.by_us,
                    confidence_pct: conf_pct,
                }));
                if self.config.mode == LinkMode::AutoPlay
                    && !self.config.advanced.auto_continue_new_game
                {
                    self.pause_with_reason(PauseReason::NewGameReady, effects);
                } else {
                    let analyze = self.wants_stm_analysis_for(&pos);
                    self.phase = Some(if analyze {
                        TurnPhase::OurTurn
                    } else {
                        TurnPhase::OpponentTurn
                    });
                    self.emit_state(effects, Some("检测到新对局并同步首步着法".to_string()));
                    self.emit_rate(effects);
                    if analyze {
                        self.begin_our_turn(now_ms, effects);
                    }
                }
            }
            TrackerAction::ForeignBoardDetected {
                pos,
                our_side: _,
                prev_game,
            } => {
                self.autoplay_self_heal_used_this_turn = false;
                // Table switch / seek board — sync cleanly and pause AutoPlay unless auto-continue is enabled.
                self.on_board_jump(
                    pos,
                    prev_game,
                    obs,
                    conf_pct,
                    now_ms,
                    "检测到外部切换到其它局面，已自动同步",
                    false,
                    Some(PauseReason::BoardSwitched),
                    effects,
                );
            }
            TrackerAction::UnreachableResync {
                pos,
                our_side: _,
                prev_game,
            } => {
                // Bounded in-game catchup: keep playing without a BoardSwitched pause.
                self.verify_catchup = None;
                self.autoplay_self_heal_used_this_turn = false;
                self.pending_act_retry = None;
                self.on_board_jump(
                    pos,
                    prev_game,
                    obs,
                    conf_pct,
                    now_ms,
                    "盘面已自动同步追赶到当前局面",
                    false,
                    None,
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
                self.verify_catchup = None;
                self.autoplay_self_heal = None;
                self.autoplay_self_heal_used_this_turn = false;
                self.deferred_act = None;
                self.book_query_deadline_ms = None;
                self.search_hard_deadline_ms = None;
                self.pending_book_fallback = false;
                self.engine_error_retries = 0;
                self.epoch = self.epoch.wrapping_add(1);
                self.turn_started_ms = now_ms;
                effects.push(Effect::Emit(LinkEvent::PositionConfirmed {
                    fen: pos.to_fen(),
                    uci: Some(mv.to_uci()),
                    wxf: Some(wxf),
                    ply: self.tracker.history.len() as u32,
                    truncate_to_ply: None,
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
            TrackerAction::VerifyCompleteTargetOnly { mv } => {
                if self.can_act() {
                    if self.board_occluded_since_ms.is_some() {
                        self.epoch = self.epoch.wrapping_add(1);
                        self.tracker.verifying = None;
                        self.pending_act_retry = None;
                        self.defer_act_for_occlusion(mv, mv.to_uci(), false, now_ms, effects);
                    } else if let Some(plan) = self.build_target_only_input_plan(mv) {
                        self.epoch = self.epoch.wrapping_add(1);
                        effects.push(Effect::AbortActuator);
                        self.phase = Some(TurnPhase::Acting);
                        self.act_click_start_ms = Some(now_ms.saturating_add(80));
                        self.pending_act_retry = Some(PendingActRetry {
                            epoch: self.epoch,
                            next_at_ms: 0,
                            first_blocked_ms: None,
                            attempts: 0,
                            user_intervened: false,
                            plan: plan.clone(),
                        });
                        effects.push(Effect::Act {
                            epoch: self.epoch,
                            uci: mv.to_uci(),
                            think_delay_ms: 80,
                            plan,
                            window_id: self.window_id,
                        });
                        self.emit_state(effects, None);
                        self.emit_rate(effects);
                    }
                }
            }
            TrackerAction::VerifyRetryClick { mv, prefer_drag } => {
                if self.can_act() {
                    if self.board_occluded_since_ms.is_some() {
                        self.epoch = self.epoch.wrapping_add(1);
                        self.tracker.verifying = None;
                        self.pending_act_retry = None;
                        self.defer_act_for_occlusion(mv, mv.to_uci(), false, now_ms, effects);
                    } else {
                        let gesture = if prefer_drag {
                            MoveGesture::Drag
                        } else {
                            self.config.advanced.move_gesture
                        };
                        if let Some(plan) = self.build_move_input_plan_with_gesture(mv, gesture) {
                            self.epoch = self.epoch.wrapping_add(1);
                            effects.push(Effect::AbortActuator);
                            self.phase = Some(TurnPhase::Acting);
                            self.act_click_start_ms = Some(now_ms.saturating_add(80));
                            self.pending_act_retry = Some(PendingActRetry {
                                epoch: self.epoch,
                                next_at_ms: 0,
                                first_blocked_ms: None,
                                attempts: 0,
                                user_intervened: false,
                                plan: plan.clone(),
                            });
                            effects.push(Effect::Act {
                                epoch: self.epoch,
                                uci: mv.to_uci(),
                                think_delay_ms: 80,
                                plan,
                                window_id: self.window_id,
                            });
                            self.emit_state(effects, None);
                            self.emit_rate(effects);
                        }
                    }
                }
            }
            TrackerAction::VerifyMoveRejected { mv: _, reason } => {
                self.deferred_act = None;
                effects.push(Effect::SaveDiagFrame {
                    reason: "verify_rejected".into(),
                });
                if !obs_matches_confirmed_high_conf(obs, &self.tracker.confirmed)
                    && self.try_start_autoplay_self_heal(
                        PauseReason::MoveRejectedByClient,
                        reason.clone(),
                        now_ms,
                        effects,
                    )
                {
                    return;
                }
                effects.push(Effect::Emit(LinkEvent::Warning { message: reason }));
                self.pause_with_reason(PauseReason::MoveRejectedByClient, effects);
            }
            TrackerAction::VerifyFailed { reason } => {
                self.deferred_act = None;
                effects.push(Effect::SaveDiagFrame {
                    reason: "verify_failed".into(),
                });
                // The click almost always landed; recognition simply lagged
                // behind the verify window (1-2 fps, ~2s/frame). Hard-pausing
                // here forced a manual "继续" every few plies even though the
                // board was fine. Instead, hand it to the normal follow path
                // for a bounded catch-up window; only pause if nothing advances.
                if self.can_act() && self.state == SessionState::Tracking {
                    let static_startpos = self.tracker.history.is_empty()
                        && crate::decode::is_start_board_fen(&self.tracker.confirmed.to_fen())
                        && obs.visibility == BoardVisibility::Clear
                        && obs_matches_confirmed_high_conf(obs, &self.tracker.confirmed);
                    let catchup_ms = if static_startpos {
                        VERIFY_CATCHUP_STARTPOS_MS
                    } else {
                        VERIFY_CATCHUP_MS
                    };
                    self.epoch = self.epoch.wrapping_add(1);
                    effects.push(Effect::Emit(LinkEvent::Warning {
                        message: format!("{reason}，正在自动追赶盘面"),
                    }));
                    effects.push(Effect::AbortActuator);
                    self.pending_act_retry = None;
                    self.book_query_deadline_ms = None;
                    self.search_hard_deadline_ms = None;
                    self.pending_book_fallback = false;
                    self.engine_error_retries = 0;
                    self.watchdog.on_search_stopped();
                    effects.push(Effect::StopSearch);
                    self.verify_catchup = Some((
                        now_ms.saturating_add(catchup_ms),
                        self.tracker.history.len(),
                    ));
                    // Let the follow path confirm the landed move(s); when it
                    // does, MovesConfirmed will re-enter our turn and decide.
                    self.phase = Some(TurnPhase::OurTurn);
                    self.emit_state(effects, None);
                    self.emit_rate(effects);
                } else {
                    effects.push(Effect::Emit(LinkEvent::Warning { message: reason }));
                    self.pause_with_reason(PauseReason::VerificationFailed, effects);
                }
            }
            TrackerAction::GameEnded {
                steps,
                result,
                reason,
                game,
            } => {
                self.verify_catchup = None;
                self.autoplay_self_heal = None;
                self.autoplay_self_heal_used_this_turn = false;
                self.pending_act_retry = None;
                self.book_query_deadline_ms = None;
                self.search_hard_deadline_ms = None;
                self.pending_book_fallback = false;
                self.engine_error_retries = 0;
                self.reacquiring_synced = false;
                self.clear_occlusion_state();
                self.epoch = self.epoch.wrapping_add(1);
                self.tracking_auto_reidentify_attempts = 0;
                self.watchdog.on_search_stopped();
                effects.push(Effect::StopSearch);
                effects.push(Effect::AbortActuator);
                for step in &steps {
                    effects.push(Effect::Emit(LinkEvent::PositionConfirmed {
                        fen: step.fen.clone(),
                        uci: Some(step.mv.to_uci()),
                        wxf: Some(step.wxf.clone()),
                        ply: step.ply,
                        truncate_to_ply: None,
                        orientation: self.tracker.orientation,
                        geometry: obs.geometry.clone(),
                        is_new_game: false,
                        by_us: step.by_us,
                        confidence_pct: conf_pct,
                    }));
                }
                if !game.moves_uci.is_empty() {
                    effects.push(Effect::PersistGame(game));
                }
                self.state = SessionState::GameOver;
                self.phase = None;
                effects.push(Effect::Emit(LinkEvent::GameOver { result, reason }));
                self.emit_state(effects, None);
                self.emit_rate(effects);
            }
            TrackerAction::OrientationChanged { orientation } => {
                effects.push(Effect::Emit(LinkEvent::OrientationChanged {
                    orientation,
                    our_side: None,
                }));
                self.emit_state(effects, Some("检测到外部棋盘翻转，已自动同步方向".into()));
                self.emit_rate(effects);
            }
        }
    }

    /// Cleanly aborts any in-flight AutoPlay search, click actuation, or verification
    /// when leaving AutoPlay (e.g. switching to Observe or revoking session confirmation)
    /// so subsequent Observe frames are never stuck in Verify/Act mode or corrupted by
    /// late engine/actuator completions.
    fn abort_autoplay_inflight(&mut self, effects: &mut Vec<Effect>) {
        self.epoch = self.epoch.wrapping_add(1);
        self.deferred_act = None;
        self.tracker.verifying = None;
        self.verify_catchup = None;
        self.autoplay_self_heal = None;
        self.autoplay_self_heal_used_this_turn = false;
        self.pending_act_retry = None;
        self.pending_ponder = None;
        self.book_query_deadline_ms = None;
        self.search_hard_deadline_ms = None;
        self.pending_book_fallback = false;
        self.engine_error_retries = 0;
        self.watchdog.on_search_stopped();
        effects.push(Effect::StopSearch);
        effects.push(Effect::AbortActuator);
        if self.state == SessionState::Tracking
            && matches!(
                self.phase,
                Some(TurnPhase::Deciding)
                    | Some(TurnPhase::Pacing)
                    | Some(TurnPhase::Acting)
                    | Some(TurnPhase::Verifying)
            )
        {
            self.phase = Some(TurnPhase::OpponentTurn);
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

        // Check Ponder cache hit first, rejecting any move that would trigger or
        // repeat a position while ahead so the full-history engine search picks another plan.
        let cur_fen = self.tracker.confirmed.to_fen();
        if let Some(ponder) = self.pending_ponder.take() {
            if ponder.expected_fen == cur_fen {
                let avoid_repetition = Move::from_uci(&ponder.best_uci).is_some_and(|mv| {
                    let occ = self.tracker.repetition_count_after(mv);
                    occ >= 3 || (occ >= 2 && ponder.score_cp.is_some_and(|cp| cp >= 150))
                });
                if !avoid_repetition {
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
        }

        let ply = self.tracker.history.len() as u32;
        if self.config.use_opening_book && ply <= self.config.advanced.book_max_ply {
            self.phase = Some(TurnPhase::Deciding);
            let parallel_engine = self.config.advanced.use_cloud_book;
            self.pending_book_fallback = !parallel_engine;
            self.book_query_deadline_ms = if parallel_engine {
                None
            } else {
                Some(
                    now_ms
                        .saturating_add(self.config.advanced.cloud_timeout_ms.max(500))
                        .saturating_add(1_500),
                )
            };
            effects.push(Effect::QueryBook {
                epoch: self.epoch,
                fen: cur_fen,
                ply,
            });
            if parallel_engine {
                // Start engine search in parallel with cloud book HTTP lookup so
                // cloud misses/timeouts never stall AutoPlay by 500-800ms.
                self.start_engine_search(now_ms, effects);
            } else {
                self.emit_state(effects, None);
            }
            return;
        }

        self.start_engine_search(now_ms, effects);
    }

    fn clear_search_state(&mut self) {
        self.last_analysis_depth = 0;
        self.last_analysis_emit_ms = 0;
        self.cached_search_legal_moves = None;
        self.watchdog.on_search_stopped();
        self.search_hard_deadline_ms = None;
        self.soft_stop_sent = false;
    }

    fn start_engine_search(&mut self, now_ms: u64, effects: &mut Vec<Effect>) {
        self.pending_book_fallback = false;
        self.book_query_deadline_ms = None;
        self.soft_stop_sent = false;
        self.phase = Some(TurnPhase::Deciding);
        self.search_started_ms = now_ms;
        let style_cap = self.config.derived_pacing().max_ms;
        let budget = self.time_mgr.allocate_budget_for_side(
            self.tracker.history.len() as u32,
            &ComplexityInputs {
                legal_move_count: self.tracker.confirmed.legal_moves().len(),
                ..ComplexityInputs::default()
            },
            style_cap,
            self.tracker.our_side,
        );
        self.watchdog
            .on_search_started_with_budget(now_ms, budget.hard_ms);
        self.search_hard_deadline_ms =
            Some(now_ms.saturating_add(budget.hard_ms).saturating_add(6_000));
        let confirmed_fen = self.tracker.confirmed.to_fen();
        let (start_fen, moves_uci) = if self.engine_error_retries > 0 {
            (confirmed_fen.clone(), Vec::new())
        } else {
            self.tracker.engine_position_history()
        };
        effects.push(Effect::Search(SearchReq {
            epoch: self.epoch,
            fen: confirmed_fen,
            start_fen,
            moves_uci,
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
        let legal_moves = self.tracker.confirmed.legal_moves();
        let valid_mv = Move::from_uci(uci).filter(|mv| legal_moves.contains(mv));
        let Some(mv) = valid_mv else {
            if source != DecisionSource::Engine {
                effects.push(Effect::Emit(LinkEvent::Warning {
                    message: format!("决策输出非法着法 {uci}，已自动回退引擎计算"),
                }));
                self.start_engine_search(now_ms, effects);
            } else if legal_moves.is_empty() {
                let result = if self.tracker.confirmed.side_to_move == xq_rules::Color::Red {
                    "0-1"
                } else {
                    "1-0"
                }
                .to_string();
                let game = self.tracker.draft_record(&result);
                if !game.moves_uci.is_empty() {
                    effects.push(Effect::PersistGame(game));
                }
                self.epoch = self.epoch.wrapping_add(1);
                self.tracking_auto_reidentify_attempts = 0;
                self.clear_search_state();
                self.state = SessionState::GameOver;
                self.phase = None;
                effects.push(Effect::Emit(LinkEvent::GameOver {
                    result,
                    reason: "无合法着法（绝杀或困毙）".to_string(),
                }));
                self.emit_state(effects, None);
                self.emit_rate(effects);
            } else if self.try_start_autoplay_self_heal(
                PauseReason::Manual,
                "外部局面与当前盘面不一致，已暂停自动走棋；确认后点击「继续走棋」".into(),
                now_ms,
                effects,
            ) {
                return;
            } else if self.engine_error_retries < 2 {
                effects.push(Effect::Emit(LinkEvent::Warning {
                    message: format!("引擎输出非法着法 {uci}，已自动重启引擎计算"),
                }));
                self.engine_error_retries = self.engine_error_retries.saturating_add(1);
                self.epoch = self.epoch.wrapping_add(1);
                self.tracking_auto_reidentify_attempts = 0;
                self.clear_search_state();
                effects.push(Effect::RestartEngine);
                self.start_engine_search(now_ms, effects);
            } else {
                effects.push(Effect::Emit(LinkEvent::Warning {
                    message: format!("引擎连续输出非法着法 {uci}，已暂停自动走棋"),
                }));
                self.pause_with_reason(PauseReason::Manual, effects);
            }
            return;
        };

        if self.watchdog.search_started_ms.is_some() {
            self.clear_search_state();
            effects.push(Effect::StopSearch);
        }

        let style_cap = self.config.derived_pacing().max_ms;
        let legal_cnt = legal_moves.len();
        let budget = self.time_mgr.allocate_budget_for_side(
            self.tracker.history.len() as u32,
            &ComplexityInputs {
                is_book_hit: matches!(
                    source,
                    DecisionSource::LocalBook | DecisionSource::CloudBook
                ),
                legal_move_count: legal_cnt,
                bestmove_changes: self.bestmove_changes,
                eval_swing_cp: self.eval_swing_cp,
                ..ComplexityInputs::default()
            },
            style_cap,
            self.tracker.our_side,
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

        if self.board_occluded_since_ms.is_some() || self.transient_effect_since_ms.is_some() {
            let silent = self.board_occluded_since_ms.is_none();
            self.defer_act_for_occlusion(mv, uci.to_string(), silent, now_ms, effects);
            return;
        }

        let elapsed = now_ms.saturating_sub(self.turn_started_ms);
        let complexity_factor = match source {
            DecisionSource::LocalBook | DecisionSource::CloudBook => 0.50,
            DecisionSource::PonderHit => 0.40,
            DecisionSource::Engine if legal_cnt <= 2 => 0.35,
            DecisionSource::Engine => 1.0 + (self.bestmove_changes.min(3) as f64) * 0.15,
        };
        let floor_ms = self.pacer.think_floor_ms(
            self.tracker.history.len() as u32,
            complexity_factor,
            budget.hard_ms,
        );
        let delay_ms = floor_ms.saturating_sub(elapsed);

        self.dispatch_move_act(mv, uci, delay_ms, now_ms, None, effects);
    }

    /// Watch the bounded post-verify-failure catch-up window. Success is signalled
    /// by the follow path advancing `history`; that clears `verify_catchup` in
    /// `MovesConfirmed` / `VerifySucceeded`. If nothing advanced by the deadline,
    /// fall back to a real pause so we never stall indefinitely.
    fn check_verify_catchup(&mut self, now_ms: u64, effects: &mut Vec<Effect>) {
        let Some((deadline, entry_ply)) = self.verify_catchup else {
            return;
        };
        if self.state != SessionState::Tracking || !self.can_act() {
            self.verify_catchup = None;
            return;
        }
        if self.tracker.history.len() > entry_ply {
            // Follow path caught up (MovesConfirmed normally clears this too).
            self.verify_catchup = None;
            return;
        }
        if now_ms >= deadline {
            // If the tracker is already about to force an unreachable resync,
            // let it win instead of pausing — but cap the grace extension so a
            // permanently occluded / low-confidence board still pauses eventually.
            let hard_cap = deadline.saturating_add(crate::tracker::UNREACHABLE_RESYNC_MS);
            if now_ms < hard_cap && self.tracker.unreachable_resync_pending(now_ms) {
                return;
            }
            self.verify_catchup = None;
            let at_startpos = self.tracker.history.is_empty()
                && crate::decode::is_start_board_fen(&self.tracker.confirmed.to_fen());
            let message = if at_startpos {
                "开局落子未生效（盘面追赶超时，请确认外部对局已点击「开始」且轮到己方行棋），已暂停自动走棋；就绪后点击「继续走棋」"
            } else {
                "自动落子未生效（盘面追赶超时，若当前在旁观或非己方执棋请改用观棋模式），已暂停自动走棋"
            };
            effects.push(Effect::Emit(LinkEvent::Warning {
                message: message.into(),
            }));
            self.pause_with_reason(PauseReason::VerificationFailed, effects);
        }
    }

    /// Trigger at most one bounded silent re-identification per turn when AutoPlay
    /// hits an illegal move, pre-verify failure, or suspected board desync.
    fn try_start_autoplay_self_heal(
        &mut self,
        fallback_pause_reason: PauseReason,
        fallback_warning: String,
        now_ms: u64,
        effects: &mut Vec<Effect>,
    ) -> bool {
        if !self.can_act()
            || self.state != SessionState::Tracking
            || !self.tracker.synced
            || self.autoplay_self_heal_used_this_turn
            || self.autoplay_self_heal.is_some()
            || self.board_occluded_since_ms.is_some()
        {
            return false;
        }
        self.autoplay_self_heal_used_this_turn = true;
        self.autoplay_self_heal = Some(AutoplaySelfHeal {
            started_at_ms: now_ms,
            deadline_ms: now_ms.saturating_add(AUTOPLAY_SELF_HEAL_TIMEOUT_MS),
            pre_heal_pos: self.tracker.confirmed.clone(),
            pre_heal_placement: fen_placement(&self.tracker.confirmed),
            fallback_pause_reason,
            fallback_warning,
        });
        self.epoch = self.epoch.wrapping_add(1);
        self.clear_search_state();
        self.deferred_act = None;
        self.pending_act_retry = None;
        self.verify_catchup = None;
        self.tracker.verifying = None;
        self.watchdog.on_search_stopped();
        self.last_auto_reidentify_ms = Some(now_ms);
        self.phase = Some(TurnPhase::OurTurn);
        effects.push(Effect::StopSearch);
        effects.push(Effect::AbortActuator);
        effects.push(Effect::AutoReidentify {
            reset_templates: false,
        });
        // Keep self-healing genuinely silent: do not spam internal jargon to the user banner.
        self.emit_state(effects, None);
        self.emit_rate(effects);
        true
    }

    /// Resolve an active `AutoplaySelfHeal` once a fresh, clear, high-confidence
    /// observation arrives after `Effect::AutoReidentify`.
    fn resolve_autoplay_self_heal(
        &mut self,
        obs: &xq_link_vision::Observation,
        frame_vis: BoardVisibility,
        now_ms: u64,
        effects: &mut Vec<Effect>,
    ) {
        let Some(heal) = self.autoplay_self_heal.clone() else {
            return;
        };
        if self.state != SessionState::Tracking || !self.can_act() {
            self.autoplay_self_heal = None;
            return;
        }
        match evaluate_self_heal_observation(
            &heal,
            obs,
            frame_vis,
            self.tracker.our_side,
            self.tracker.confirmed.side_to_move,
        ) {
            SelfHealEvaluation::Wait => {}
            SelfHealEvaluation::UnchangedBoard => {
                self.autoplay_self_heal = None;
                effects.push(Effect::Emit(LinkEvent::Warning {
                    message: heal.fallback_warning,
                }));
                self.pause_with_reason(heal.fallback_pause_reason, effects);
            }
            SelfHealEvaluation::NewGame { pos } => {
                self.autoplay_self_heal = None;
                self.autoplay_self_heal_used_this_turn = false;
                let prev_game = self.tracker.draft_record("*");
                let conf_pct = Some((obs.mean_confidence * 100.0).round().clamp(1.0, 100.0) as u8);
                self.tracker
                    .force_resync(pos.clone(), self.tracker.our_side, obs.orientation);
                self.on_board_jump(
                    pos,
                    prev_game,
                    obs,
                    conf_pct,
                    now_ms,
                    "检测到新对局开始",
                    true,
                    Some(PauseReason::NewGameReady),
                    effects,
                );
            }
            SelfHealEvaluation::BoardSwitched { pos } => {
                self.autoplay_self_heal = None;
                self.autoplay_self_heal_used_this_turn = false;
                let prev_game = self.tracker.draft_record("*");
                let conf_pct = Some((obs.mean_confidence * 100.0).round().clamp(1.0, 100.0) as u8);
                self.tracker
                    .force_resync(pos.clone(), self.tracker.our_side, obs.orientation);
                self.on_board_jump(
                    pos,
                    prev_game,
                    obs,
                    conf_pct,
                    now_ms,
                    "检测到外部切换到其它局面，已自动同步",
                    false,
                    Some(PauseReason::BoardSwitched),
                    effects,
                );
            }
            SelfHealEvaluation::Recovered { pos } => {
                self.autoplay_self_heal = None;
                let prev_game = self.tracker.draft_record("*");
                let conf_pct = Some((obs.mean_confidence * 100.0).round().clamp(1.0, 100.0) as u8);
                self.tracker
                    .force_resync(pos.clone(), self.tracker.our_side, obs.orientation);
                if pos.legal_moves().is_empty() {
                    let result = if pos.side_to_move == xq_rules::Color::Red {
                        "0-1"
                    } else {
                        "1-0"
                    }
                    .to_string();
                    if !prev_game.moves_uci.is_empty() {
                        effects.push(Effect::PersistGame(prev_game));
                    }
                    self.epoch = self.epoch.wrapping_add(1);
                    self.clear_search_state();
                    self.state = SessionState::GameOver;
                    self.phase = None;
                    effects.push(Effect::Emit(LinkEvent::GameOver {
                        result,
                        reason: "无合法着法（绝杀或困毙）".to_string(),
                    }));
                    self.emit_state(effects, None);
                    self.emit_rate(effects);
                    return;
                }
                self.on_board_jump(
                    pos,
                    prev_game,
                    obs,
                    conf_pct,
                    now_ms,
                    "已静默重新识别外部盘面并恢复自动走棋",
                    false,
                    None,
                    effects,
                );
            }
        }
    }

    fn check_autoplay_self_heal_timeout(&mut self, now_ms: u64, effects: &mut Vec<Effect>) {
        let Some(heal) = self.autoplay_self_heal.as_ref() else {
            return;
        };
        if self.state != SessionState::Tracking || !self.can_act() {
            self.autoplay_self_heal = None;
            return;
        }
        if now_ms >= heal.deadline_ms {
            let heal = self.autoplay_self_heal.take().expect("checked");
            effects.push(Effect::Emit(LinkEvent::Warning {
                message: heal.fallback_warning,
            }));
            self.pause_with_reason(heal.fallback_pause_reason, effects);
        }
    }

    /// Guard `TurnPhase::Deciding` against stalled book queries or wedged/silent
    /// engines on *every* input so high-fps observations cannot starve `Tick`.
    fn check_deciding_watchdogs(&mut self, now_ms: u64, effects: &mut Vec<Effect>) {
        if self.state != SessionState::Tracking || self.phase != Some(TurnPhase::Deciding) {
            return;
        }
        if self.pending_book_fallback && self.book_query_deadline_ms.is_some_and(|dl| now_ms >= dl)
        {
            self.pending_book_fallback = false;
            self.book_query_deadline_ms = None;
            effects.push(Effect::Emit(LinkEvent::Warning {
                message: "开局库查询超时，自动回退引擎计算".into(),
            }));
            self.start_engine_search(now_ms, effects);
            return;
        }
        if self.watchdog.is_engine_wedged(now_ms)
            || self.search_hard_deadline_ms.is_some_and(|dl| now_ms >= dl)
        {
            self.clear_search_state();
            if self.engine_error_retries < 2 {
                self.engine_error_retries = self.engine_error_retries.saturating_add(1);
                self.epoch = self.epoch.wrapping_add(1);
                effects.push(Effect::RestartEngine);
                effects.push(Effect::Emit(LinkEvent::Warning {
                    message: "引擎响应超时，正在重启分析引擎".into(),
                }));
                self.start_engine_search(now_ms, effects);
            } else {
                effects.push(Effect::Emit(LinkEvent::Warning {
                    message: "引擎连续无响应，已暂停自动走棋".into(),
                }));
                self.pause_with_reason(PauseReason::Manual, effects);
            }
        }
    }

    /// Arm a retry after a blocked click. Returns false when retries are exhausted
    /// or no longer applicable, so the caller falls back to a hard pause.
    fn schedule_act_retry(&mut self, epoch: u64, now_ms: u64) -> bool {
        self.schedule_act_retry_inner(epoch, now_ms, false)
    }

    fn schedule_act_retry_inner(&mut self, epoch: u64, now_ms: u64, user_intervened: bool) -> bool {
        if !self.can_act()
            || self.state != SessionState::Tracking
            || self.phase != Some(TurnPhase::Acting)
        {
            self.pending_act_retry = None;
            return false;
        }
        let Some(mut retry) = self.pending_act_retry.take() else {
            return false;
        };
        if user_intervened {
            retry.user_intervened = true;
            // Refresh verify timer so the polite 2.5s mouse cooldown does not trip verify_timeout.
            self.tracker.on_action_retried(now_ms);
        }
        let started_ms = *retry.first_blocked_ms.get_or_insert(now_ms);
        let (interval_ms, max_attempts, max_window_ms) = if retry.user_intervened {
            (
                USER_INTERVENED_RETRY_DELAY_MS,
                USER_INTERVENED_RETRY_MAX_ATTEMPTS,
                USER_INTERVENED_RETRY_WINDOW_MS,
            )
        } else {
            (
                ACT_RETRY_INTERVAL_MS,
                ACT_RETRY_MAX_ATTEMPTS,
                ACT_RETRY_WINDOW_MS,
            )
        };
        if retry.epoch != epoch
            || retry.attempts >= max_attempts
            || now_ms.saturating_sub(started_ms) >= max_window_ms
        {
            return false;
        }
        retry.next_at_ms = now_ms.saturating_add(interval_ms);
        self.pending_act_retry = Some(retry);
        true
    }

    fn maybe_retry_act(&mut self, now_ms: u64, effects: &mut Vec<Effect>) {
        let Some(retry) = self.pending_act_retry.clone() else {
            return;
        };
        if retry.next_at_ms == 0 || now_ms < retry.next_at_ms {
            return;
        }
        if !self.can_act()
            || self.state != SessionState::Tracking
            || self.phase != Some(TurnPhase::Acting)
            || retry.epoch != self.epoch
            || self.tracker.verifying.is_none()
        {
            self.pending_act_retry = None;
            return;
        }
        if self.board_occluded_since_ms.is_some() || self.transient_effect_since_ms.is_some() {
            self.pending_act_retry = None;
            if let Some(ver) = self.tracker.verifying.take() {
                self.epoch = self.epoch.wrapping_add(1);
                let silent = self.board_occluded_since_ms.is_none();
                self.defer_act_for_occlusion(
                    ver.expected_mv,
                    ver.expected_mv.to_uci(),
                    silent,
                    now_ms,
                    effects,
                );
            }
            return;
        }
        let attempts = retry.attempts.saturating_add(1);
        let started_ms = retry.first_blocked_ms.unwrap_or(now_ms);
        let (max_attempts, max_window_ms) = if retry.user_intervened {
            (
                USER_INTERVENED_RETRY_MAX_ATTEMPTS,
                USER_INTERVENED_RETRY_WINDOW_MS,
            )
        } else {
            (ACT_RETRY_MAX_ATTEMPTS, ACT_RETRY_WINDOW_MS)
        };
        if attempts > max_attempts || now_ms.saturating_sub(started_ms) >= max_window_ms {
            self.pending_act_retry = None;
            if retry.user_intervened {
                self.pause_with_reason(PauseReason::UserIntervention, effects);
            } else {
                effects.push(Effect::Emit(LinkEvent::Warning {
                    message: "多次尝试走子未成功，已暂停自动走棋；请确认目标窗口置顶后继续".into(),
                }));
                self.pause_with_reason(PauseReason::Manual, effects);
            }
            return;
        }
        self.pending_act_retry = Some(PendingActRetry {
            attempts,
            next_at_ms: 0, // re-armed only when the next Actuator result arrives
            ..retry.clone()
        });
        self.tracker.on_action_retried(now_ms);
        self.act_click_start_ms = Some(now_ms);
        effects.push(Effect::Act {
            epoch: retry.epoch,
            uci: self
                .tracker
                .verifying
                .as_ref()
                .map(|v| v.expected_mv.to_uci())
                .unwrap_or_default(),
            // The thinking pause already elapsed before the first attempt;
            // retrying immediately avoids re-burning the retry/verify windows.
            think_delay_ms: 0,
            plan: retry.plan,
            window_id: self.window_id,
        });
    }

    fn build_move_input_plan(&mut self, mv: Move) -> Option<xq_link_input::InputPlan> {
        self.build_move_input_plan_with_gesture(mv, self.config.advanced.move_gesture)
    }

    fn build_move_input_plan_with_gesture(
        &mut self,
        mv: Move,
        gesture: MoveGesture,
    ) -> Option<xq_link_input::InputPlan> {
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
            gesture,
        ))
    }

    fn build_target_only_input_plan(&mut self, mv: Move) -> Option<xq_link_input::InputPlan> {
        let geom = self.last_geometry.as_ref()?;
        let orient = self.tracker.orientation;
        let (tx, ty) = geom.square_to_image(mv.to, orient)?;
        let (stx, sty) = self.screen_map.image_to_screen(tx, ty);
        Some(
            self.pacer
                .build_target_only_plan(self.last_cursor, ScreenPx { x: stx, y: sty }),
        )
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
        self.pause_with_reason_message(reason, None, effects);
    }

    fn pause_with_reason_message(
        &mut self,
        reason: PauseReason,
        detail: Option<String>,
        effects: &mut Vec<Effect>,
    ) {
        if self.state != SessionState::Paused && self.state != SessionState::Idle {
            self.paused_from = Some((self.state, self.phase));
        }
        self.pending_act_retry = None;
        self.verify_catchup = None;
        self.autoplay_self_heal = None;
        self.book_query_deadline_ms = None;
        self.search_hard_deadline_ms = None;
        self.pending_book_fallback = false;
        self.engine_error_retries = 0;
        self.clear_occlusion_state();
        self.epoch = self.epoch.wrapping_add(1);
        self.watchdog.on_search_stopped();
        effects.push(Effect::StopSearch);
        effects.push(Effect::AbortActuator);
        self.state = SessionState::Paused;
        let default_msg = match reason {
            PauseReason::Manual => "连线已暂停",
            PauseReason::EmergencyHotkey => "触发全局急停热键，已暂停自动走棋",
            PauseReason::UserIntervention => "检测到鼠标人工移动，已安全暂停自动走棋",
            PauseReason::VerificationFailed => "落子回验未通过，已暂停",
            PauseReason::PermissionLost => "缺少系统输入权限，已暂停自动走棋",
            PauseReason::TargetLost => "目标棋盘丢失，已暂停",
            PauseReason::NewGameReady => {
                "检测到新对局已就绪，自动走棋已暂停；点击「继续走棋」或按快捷键开始"
            }
            PauseReason::BoardOccluded => {
                "外部棋盘持续被弹窗遮挡，已安全暂停自动走棋；请处理后点击继续"
            }
            PauseReason::BoardSwitched => {
                "检测到外部切换了对局/棋盘，已同步当前盘面并暂停自动走棋；确认后点击继续"
            }
            PauseReason::MoveRejectedByClient => {
                "外部客户端未接受着法（焦点或落点被拒绝），已暂停自动走棋；请检查后继续"
            }
        };
        let msg = detail
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| default_msg.to_string());
        self.emit_state(effects, Some(msg));
        self.emit_rate(effects);
    }

    fn clear_occlusion_state(&mut self) {
        self.board_occluded_since_ms = None;
        self.transient_effect_since_ms = None;
        self.occluded_frame_streak = 0;
        self.occlusion_clear_streak = 0;
        self.occlusion_warning_emitted = false;
        self.deferred_act = None;
        self.act_click_start_ms = None;
    }

    fn auto_reidentify_cooled(&self, now_ms: u64) -> bool {
        self.last_auto_reidentify_ms.map_or(true, |t| {
            now_ms.saturating_sub(t) >= AUTO_REIDENTIFY_COOLDOWN_MS
        })
    }

    fn sync_auto_reidentify_cooled(&self, now_ms: u64) -> bool {
        if self.sync_auto_reidentify_attempts == 0 {
            self.auto_reidentify_cooled(now_ms)
        } else if self.sync_auto_reidentify_attempts <= 3 {
            self.last_auto_reidentify_ms.map_or(true, |t| {
                now_ms.saturating_sub(t) >= AUTO_REIDENTIFY_SYNC_RETRY_COOLDOWN_MS
            })
        } else {
            self.auto_reidentify_cooled(now_ms)
        }
    }

    fn effective_visibility(&self, obs: &xq_link_vision::Observation) -> BoardVisibility {
        if obs.quality.is_exposed_bad || obs.mean_confidence < 0.50 {
            return BoardVisibility::Occluded {
                unreadable_cells: obs.low_conf_cells(0.60).min(90) as u8,
            };
        }
        if obs.visibility != BoardVisibility::Clear {
            return obs.visibility;
        }
        let low_cells = obs.low_conf_cells(0.60);
        if obs.mean_confidence < 0.60 || low_cells >= 6 {
            return BoardVisibility::Occluded {
                unreadable_cells: low_cells.min(90) as u8,
            };
        }
        BoardVisibility::Clear
    }

    fn defer_act_for_occlusion(
        &mut self,
        mv: Move,
        uci: String,
        silent: bool,
        now_ms: u64,
        effects: &mut Vec<Effect>,
    ) {
        self.deferred_act = Some(DeferredAct {
            epoch: self.epoch,
            mv,
            uci,
            deferred_at_ms: now_ms,
        });
        self.phase = Some(TurnPhase::OurTurn);
        if !silent
            && !self.occlusion_warning_emitted
            && self.occluded_frame_streak >= OCCLUSION_WARNING_MIN_FRAMES
            && self
                .board_occluded_since_ms
                .is_some_and(|since| now_ms.saturating_sub(since) >= OCCLUSION_WARNING_PERSIST_MS)
        {
            self.occlusion_warning_emitted = true;
            effects.push(Effect::Emit(LinkEvent::Warning {
                message: "检测到外部棋盘被弹窗遮挡，已暂缓落子；请先处理外部弹窗，关闭后将自动继续"
                    .into(),
            }));
        }
        self.emit_state(effects, None);
        self.emit_rate(effects);
    }

    fn dispatch_move_act(
        &mut self,
        mv: Move,
        uci: &str,
        delay_ms: u64,
        now_ms: u64,
        state_reason: Option<String>,
        effects: &mut Vec<Effect>,
    ) {
        let Some(plan) = self.build_move_input_plan(mv) else {
            effects.push(Effect::Emit(LinkEvent::Warning {
                message: "棋盘几何缺失，无法映射到屏幕坐标".into(),
            }));
            self.pause_with_reason(PauseReason::TargetLost, effects);
            return;
        };

        self.tracker
            .update_verify_timings_from_p95(self.time_mgr.latency.p95_ms());
        if let Err(e) = self
            .tracker
            .start_verify(mv, now_ms, delay_ms.saturating_add(3_500))
        {
            if self.try_start_autoplay_self_heal(
                PauseReason::VerificationFailed,
                "外部局面发生变化，已暂停自动走棋；确认后点击「继续走棋」".into(),
                now_ms,
                effects,
            ) {
                return;
            }
            effects.push(Effect::Emit(LinkEvent::Warning {
                message: format!("无法启动走棋回验：{e}"),
            }));
            self.pause_with_reason(PauseReason::VerificationFailed, effects);
            return;
        }
        self.phase = Some(TurnPhase::Acting);
        self.act_click_start_ms = Some(now_ms.saturating_add(delay_ms));
        effects.push(Effect::Emit(LinkEvent::ActionPlanned {
            epoch: self.epoch,
            uci: uci.to_string(),
            delay_ms,
        }));
        // Cache the plan so a transient execution guard can retry the exact same
        // click without re-running the decision / start_verify path.
        self.pending_act_retry = Some(PendingActRetry {
            epoch: self.epoch,
            next_at_ms: 0,
            first_blocked_ms: None,
            attempts: 0,
            user_intervened: false,
            plan: plan.clone(),
        });
        effects.push(Effect::Act {
            epoch: self.epoch,
            uci: uci.to_string(),
            think_delay_ms: delay_ms,
            plan,
            window_id: self.window_id,
        });
        self.emit_state(effects, state_reason);
        self.emit_rate(effects);
    }

    fn check_occlusion_timeout(&mut self, now_ms: u64, effects: &mut Vec<Effect>) {
        if self.state != SessionState::Tracking || !self.can_act() {
            self.deferred_act = None;
            return;
        }
        // Transient banner/check effect: never warn or 30s-pause; auto-release once faded or >= 2.5s.
        if self.board_occluded_since_ms.is_none() {
            if let Some(since) = self.transient_effect_since_ms {
                if now_ms.saturating_sub(since) >= TRANSIENT_EFFECT_MAX_WAIT_MS {
                    self.transient_effect_since_ms = None;
                    if let Some(deferred) = self.deferred_act.take() {
                        if deferred.epoch == self.epoch
                            && self.tracker.confirmed.legal_moves().contains(&deferred.mv)
                        {
                            self.dispatch_move_act(
                                deferred.mv,
                                &deferred.uci,
                                80,
                                now_ms,
                                None,
                                effects,
                            );
                        }
                    }
                }
            }
            return;
        }
        if let Some(since) = self.board_occluded_since_ms {
            if self.deferred_act.is_some()
                && !self.occlusion_warning_emitted
                && self.occluded_frame_streak >= OCCLUSION_WARNING_MIN_FRAMES
                && now_ms.saturating_sub(since) >= OCCLUSION_WARNING_PERSIST_MS
            {
                self.occlusion_warning_emitted = true;
                effects.push(Effect::Emit(LinkEvent::Warning {
                    message:
                        "检测到外部棋盘被弹窗遮挡，已暂缓落子；请先处理外部弹窗，关闭后将自动继续"
                            .into(),
                }));
            }
        }
        let Some(deferred) = &self.deferred_act else {
            return;
        };
        if deferred.epoch != self.epoch {
            self.deferred_act = None;
            return;
        }
        if now_ms.saturating_sub(deferred.deferred_at_ms) >= OCCLUSION_WAIT_TIMEOUT_MS {
            self.deferred_act = None;
            effects.push(Effect::Emit(LinkEvent::Warning {
                message: "外部棋盘持续被弹窗遮挡，已安全暂停自动走棋；请处理后点击继续".into(),
            }));
            self.pause_with_reason(PauseReason::BoardOccluded, effects);
        }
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
