use xq_link_core::config::{AutoPlayRiskAck, LinkConfig, LinkMode, CURRENT_RISK_NOTICE_VERSION};
use xq_link_core::event::{
    ActuatorEvent, Command, Effect, EngineEvent, Input, LinkEvent, SessionState, SourceKind,
    TurnPhase,
};
use xq_link_core::session::Session;
use xq_link_vision::{
    BoardGeometry, BoardVisibility, CellClass, CellDist, FrameQuality, Observation, Orientation,
    RecognizerUsed, ScreenMap,
};
use xq_rules::{Position, Square, FILES, RANKS};

fn obs_from_pos_with_conf(pos: &Position, ts_ms: u64, conf: f32) -> Observation {
    let mut cells = [[CellDist::uniform(); 9]; 10];
    for rank in 0..RANKS {
        for file in 0..FILES {
            let sq = Square::new(file, rank).unwrap();
            let cls = CellClass::from_piece(pos.get(sq));
            let mut scores = [0.0f32; 15];
            scores[cls.index()] = 4.5;
            cells[rank as usize][file as usize] = CellDist::from_scores(&scores, 1.0);
        }
    }
    Observation {
        frame_ts_ms: ts_ms,
        geometry: BoardGeometry::from_affine(100.0, 80.0, 50.0, 50.0),
        cells,
        orientation: Orientation::RedBottom,
        quality: FrameQuality {
            blur_score: 120.0,
            mean_luma: 130.0,
            is_exposed_bad: false,
            motion_energy: 0.0,
            is_animating: false,
        },
        source: RecognizerUsed::Template,
        mean_confidence: conf,
        min_confidence: conf,
        drifted_cells: 0,
        drifted_squares: 0,
        visibility: BoardVisibility::Clear,
        skin_fingerprint: None,
    }
}

fn setup_synced_autoplay_session(pos: &Position, auto_continue_new_game: bool) -> Session {
    let mut cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    cfg.advanced.mintime_ms = 0;
    cfg.advanced.debounce_frames = 1;
    cfg.advanced.use_cloud_book = false;
    cfg.advanced.auto_continue_new_game = auto_continue_new_game;
    let mut sess = Session::new(cfg, 42);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(7),
            screen_map: ScreenMap::default(),
        }),
        100,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        120,
    );
    sess.handle(Input::BoardAcquired, 150);
    // Feed initial observation so geometry + tracker are synced cleanly.
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos_with_conf(pos, 200, 0.96)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        200,
    );
    assert_eq!(sess.state, SessionState::Tracking);
    assert_eq!(sess.phase, Some(TurnPhase::Deciding));
    sess
}

#[test]
fn illegal_engine_move_triggers_silent_reidentify_and_resumes_on_changed_board() {
    let start = Position::start();
    let shifted = Position::from_fen(
        "r1bakab1r/9/1cn4c1/p1p1p1p1p/9/2P6/P3P1P1P/1C2C2N1/9/RNBAKAB1R w - - 0 1",
    )
    .unwrap();
    let mut sess = setup_synced_autoplay_session(&start, false);

    // Engine outputs an illegal move on `start`.
    let ep = sess.epoch;
    let eff = sess.handle(
        Input::Engine {
            epoch: ep,
            ev: EngineEvent::BestMove {
                uci: "a0a9".to_string(),
                ponder: None,
            },
        },
        1_000,
    );
    assert_eq!(sess.state, SessionState::Tracking);
    assert!(
        eff.iter().any(|e| matches!(
            e,
            Effect::AutoReidentify {
                reset_templates: false
            }
        )),
        "expected silent AutoReidentify on illegal engine move: {eff:?}"
    );

    // Post-reidentify observation with high confidence and a different board silently realigns.
    let eff_recover = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos_with_conf(&shifted, 1_150, 0.95)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1_150,
    );
    assert_eq!(sess.state, SessionState::Tracking);
    assert_eq!(sess.phase, Some(TurnPhase::Deciding));
    assert!(
        eff_recover
            .iter()
            .any(|e| matches!(e, Effect::Search { .. } | Effect::QueryBook { .. })),
        "expected resumed decision after silent self-heal: {eff_recover:?}"
    );
    assert!(
        eff_recover.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::PositionConfirmed { fen, .. })
                if fen.starts_with("r1bakab1r/9/1cn4c1/p1p1p1p1p/9/2P6/P3P1P1P/1C2C2N1/9/RNBAKAB1R")
        )),
        "expected PositionConfirmed with shifted board: {eff_recover:?}"
    );
}

#[test]
fn illegal_engine_move_pauses_immediately_when_reidentified_board_is_unchanged() {
    let start = Position::start();
    let mut sess = setup_synced_autoplay_session(&start, false);

    let ep = sess.epoch;
    let eff = sess.handle(
        Input::Engine {
            epoch: ep,
            ev: EngineEvent::BestMove {
                uci: "a0a9".to_string(),
                ponder: None,
            },
        },
        1_000,
    );
    assert!(eff
        .iter()
        .any(|e| matches!(e, Effect::AutoReidentify { .. })));
    assert_eq!(sess.state, SessionState::Tracking);

    // Fresh post-reidentify observation shows the exact same board -> not a desync -> pause immediately.
    let eff_same = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos_with_conf(&start, 1_150, 0.95)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1_150,
    );
    assert_eq!(sess.state, SessionState::Paused);
    assert!(
        !eff_same.iter().any(|e| matches!(e, Effect::Act { .. })),
        "must never click after unchanged-board self-heal: {eff_same:?}"
    );
}

#[test]
fn self_heal_is_bounded_to_once_per_turn_until_move_confirms() {
    let start = Position::start();
    let shifted = Position::from_fen(
        "r1bakab1r/9/1cn4c1/p1p1p1p1p/9/2P6/P3P1P1P/1C2C2N1/9/RNBAKAB1R w - - 0 1",
    )
    .unwrap();
    let mut sess = setup_synced_autoplay_session(&start, false);

    // 1st illegal engine move triggers self-heal.
    let ep1 = sess.epoch;
    let eff1 = sess.handle(
        Input::Engine {
            epoch: ep1,
            ev: EngineEvent::BestMove {
                uci: "a0a9".to_string(),
                ponder: None,
            },
        },
        1_000,
    );
    assert!(eff1
        .iter()
        .any(|e| matches!(e, Effect::AutoReidentify { .. })));

    // Recover to shifted board.
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos_with_conf(&shifted, 1_150, 0.95)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1_150,
    );
    assert_eq!(sess.state, SessionState::Tracking);

    // 2nd illegal engine move on the same turn (no move confirmed yet) must NOT re-trigger AutoReidentify.
    let ep2 = sess.epoch;
    let eff2 = sess.handle(
        Input::Engine {
            epoch: ep2,
            ev: EngineEvent::BestMove {
                uci: "a0a9".to_string(),
                ponder: None,
            },
        },
        1_300,
    );
    assert!(
        !eff2
            .iter()
            .any(|e| matches!(e, Effect::AutoReidentify { .. })),
        "must not trigger a second silent AutoReidentify in the same turn: {eff2:?}"
    );
    assert!(
        eff2.iter().any(|e| matches!(e, Effect::RestartEngine)),
        "expected fallback to RestartEngine after self-heal budget exhausted: {eff2:?}"
    );
}

#[test]
fn self_heal_timeout_pauses_cleanly_when_only_low_conf_frames_arrive() {
    let start = Position::start();
    let shifted = Position::from_fen(
        "r1bakab1r/9/1cn4c1/p1p1p1p1p/9/2P6/P3P1P1P/1C2C2N1/9/RNBAKAB1R w - - 0 1",
    )
    .unwrap();
    let mut sess = setup_synced_autoplay_session(&start, false);

    let ep = sess.epoch;
    sess.handle(
        Input::Engine {
            epoch: ep,
            ev: EngineEvent::BestMove {
                uci: "a0a9".to_string(),
                ponder: None,
            },
        },
        1_000,
    );
    assert_eq!(sess.state, SessionState::Tracking);

    // Low-confidence (< 0.85) observation must NOT silently realign AutoPlay.
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos_with_conf(&shifted, 1_500, 0.78)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1_500,
    );
    assert_eq!(sess.state, SessionState::Tracking);
    assert_eq!(sess.tracker.confirmed.to_fen(), start.to_fen());

    // Once the 4s self-heal deadline elapses, session pauses cleanly.
    sess.handle(Input::Tick, 5_100);
    assert_eq!(sess.state, SessionState::Paused);
}

#[test]
fn self_heal_preserves_new_game_ready_pause_guard() {
    let mid = Position::from_fen(
        "r1bakab1r/9/1cn4c1/p1p1p1p1p/9/2P6/P3P1P1P/1C2C2N1/9/RNBAKAB1R w - - 0 1",
    )
    .unwrap();
    let start = Position::start();
    let mut sess = setup_synced_autoplay_session(&mid, false);

    let ep = sess.epoch;
    sess.handle(
        Input::Engine {
            epoch: ep,
            ev: EngineEvent::BestMove {
                uci: "a0a9".to_string(),
                ponder: None,
            },
        },
        1_000,
    );

    // Re-identified board is a fresh start position while auto_continue_new_game = false.
    let eff = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos_with_conf(&start, 1_200, 0.96)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1_200,
    );
    assert_eq!(sess.state, SessionState::Paused);
    assert!(
        eff.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::StateChanged { reason: Some(r), .. }) if r.contains("新对局")
        )),
        "expected NewGameReady pause when self-heal sees start board: {eff:?}"
    );
}

#[test]
fn verify_move_rejected_on_degraded_obs_triggers_silent_reidentify_and_recovers() {
    let start = Position::start();
    let shifted = Position::from_fen(
        "r1bakab1r/9/1cn4c1/p1p1p1p1p/9/2P6/P3P1P1P/1C2C2N1/9/RNBAKAB1R w - - 0 1",
    )
    .unwrap();
    let mut sess = setup_synced_autoplay_session(&start, false);

    // Engine picks a legal move (h2e2) -> enters Acting + Verifying.
    let ep = sess.epoch;
    let eff_act = sess.handle(
        Input::Engine {
            epoch: ep,
            ev: EngineEvent::BestMove {
                uci: "h2e2".to_string(),
                ponder: None,
            },
        },
        1_000,
    );
    let act_ep = eff_act
        .iter()
        .find_map(|e| match e {
            Effect::Act { epoch, .. } => Some(*epoch),
            _ => None,
        })
        .expect("expected Effect::Act");
    sess.handle(
        Input::Actuator {
            epoch: act_ep,
            ev: ActuatorEvent::Completed,
        },
        1_100,
    );

    // Simulate origin still occupied with degraded confidence (< 0.85) + dest flash -> VerifyMoveRejected.
    let mut rejected_obs = obs_from_pos_with_conf(&start, 1_500, 0.78);
    let dest = Square::new(4, 2).unwrap();
    rejected_obs.drifted_squares = Observation::square_bit(dest);

    // Exhaust retries up to VerifyMoveRejected.
    let timeout = sess.tracker.verify_timeout_ms;
    let mut saw_reidentify = false;
    let mut t = 1_500u64;
    for _ in 0..5 {
        t += timeout + 1_600;
        rejected_obs.frame_ts_ms = t;
        let out = sess.handle(
            Input::Observation {
                obs: Box::new(rejected_obs.clone()),
                screen_map: ScreenMap::default(),
                cursor: None,
            },
            t,
        );
        if out.iter().any(|e| {
            matches!(
                e,
                Effect::AutoReidentify {
                    reset_templates: false
                }
            )
        }) {
            saw_reidentify = true;
            break;
        }
        // Complete any retry click so verify timer advances.
        if let Some(retry_ep) = out.iter().find_map(|e| match e {
            Effect::Act { epoch, .. } => Some(*epoch),
            _ => None,
        }) {
            t += 100;
            sess.handle(
                Input::Actuator {
                    epoch: retry_ep,
                    ev: ActuatorEvent::Completed,
                },
                t,
            );
        }
    }
    assert!(
        saw_reidentify,
        "expected degraded VerifyMoveRejected to trigger silent AutoReidentify"
    );
    assert_eq!(sess.state, SessionState::Tracking);

    // High-confidence re-identified board differs from pre-heal -> silently recovers and resumes!
    let eff_rec = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos_with_conf(&shifted, t + 200, 0.96)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t + 200,
    );
    assert_eq!(sess.state, SessionState::Tracking);
    assert!(
        eff_rec
            .iter()
            .any(|e| matches!(e, Effect::Search { .. } | Effect::QueryBook { .. })),
        "expected resumed decision after VerifyMoveRejected silent self-heal: {eff_rec:?}"
    );
}

#[test]
fn self_heal_preserves_board_switched_pause_guard() {
    let start = Position::start();
    // Large jump (>= 10 changed cells, non-start endgame) -> must pause with BoardSwitched.
    let endgame = Position::from_fen("3ak4/9/4b4/9/9/9/9/4B4/4A4/4K4 w - - 0 1").unwrap();
    let mut sess = setup_synced_autoplay_session(&start, false);

    let ep = sess.epoch;
    sess.handle(
        Input::Engine {
            epoch: ep,
            ev: EngineEvent::BestMove {
                uci: "a0a9".to_string(),
                ponder: None,
            },
        },
        1_000,
    );
    assert_eq!(sess.state, SessionState::Tracking);

    let eff = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos_with_conf(&endgame, 1_200, 0.96)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1_200,
    );
    assert_eq!(sess.state, SessionState::Paused);
    assert!(
        eff.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::StateChanged { reason: Some(r), .. }) if r.contains("切换")
        )),
        "expected BoardSwitched pause when self-heal sees foreign board jump: {eff:?}"
    );
}

#[test]
fn verify_move_rejected_does_not_resolve_self_heal_on_same_observation() {
    let start = Position::start();
    // Same origin square h2 still has red cannon, but another piece moved -> differs from `start`
    // while `obs.mean_confidence >= 0.85`, so `obs_matches_confirmed_high_conf` is false.
    let shifted = Position::from_fen(
        "r1bakab1r/9/1cn4c1/p1p1p1p1p/9/2P6/P3P1P1P/2C4C1/9/RNBAKAB1R w - - 0 1",
    )
    .unwrap();
    let mut sess = setup_synced_autoplay_session(&start, false);

    // Engine picks legal move h2e2 -> enters Acting + Verifying.
    let ep = sess.epoch;
    let eff_act = sess.handle(
        Input::Engine {
            epoch: ep,
            ev: EngineEvent::BestMove {
                uci: "h2e2".to_string(),
                ponder: None,
            },
        },
        1_000,
    );
    let act_ep = eff_act
        .iter()
        .find_map(|e| match e {
            Effect::Act { epoch, .. } => Some(*epoch),
            _ => None,
        })
        .expect("expected Effect::Act");
    sess.handle(
        Input::Actuator {
            epoch: act_ep,
            ev: ActuatorEvent::Completed,
        },
        1_100,
    );

    // High-confidence shifted observation with dest flash -> triggers VerifyMoveRejected.
    let mut rejected_obs = obs_from_pos_with_conf(&shifted, 1_500, 0.95);
    let dest = Square::new(4, 2).unwrap();
    rejected_obs.drifted_squares = Observation::square_bit(dest);

    let timeout = sess.tracker.verify_timeout_ms;
    let mut t = 1_500u64;
    let mut trigger_out = Vec::new();
    for _ in 0..5 {
        t += timeout + 1_600;
        rejected_obs.frame_ts_ms = t;
        let out = sess.handle(
            Input::Observation {
                obs: Box::new(rejected_obs.clone()),
                screen_map: ScreenMap::default(),
                cursor: None,
            },
            t,
        );
        if out.iter().any(|e| {
            matches!(
                e,
                Effect::AutoReidentify {
                    reset_templates: false
                }
            )
        }) {
            trigger_out = out;
            break;
        }
        if let Some(retry_ep) = out.iter().find_map(|e| match e {
            Effect::Act { epoch, .. } => Some(*epoch),
            _ => None,
        }) {
            t += 100;
            sess.handle(
                Input::Actuator {
                    epoch: retry_ep,
                    ev: ActuatorEvent::Completed,
                },
                t,
            );
        }
    }
    assert!(
        !trigger_out.is_empty(),
        "expected VerifyMoveRejected to trigger AutoReidentify"
    );
    // Must NOT have resolved on the same triggering frame (no PositionConfirmed or Search yet).
    assert!(
        !trigger_out
            .iter()
            .any(|e| matches!(e, Effect::Search { .. } | Effect::QueryBook { .. })),
        "self-heal must wait for post-reidentify frame instead of resolving on the triggering frame: {trigger_out:?}"
    );
    assert_eq!(sess.tracker.confirmed.to_fen(), start.to_fen());

    // Now the post-reidentify frame arrives -> resolves and resumes decision cleanly.
    let eff_post = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos_with_conf(&shifted, t + 150, 0.96)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t + 150,
    );
    assert_eq!(sess.state, SessionState::Tracking);
    assert!(
        eff_post
            .iter()
            .any(|e| matches!(e, Effect::Search { .. } | Effect::QueryBook { .. })),
        "expected self-heal to resolve on post-reidentify frame: {eff_post:?}"
    );
}

#[test]
fn reconcile_vision_and_resync_while_paused_keep_autoplay_paused_until_resume() {
    let start = Position::start();
    let shifted = Position::from_fen(
        "r1bakab1r/9/1cn4c1/p1p1p1p1p/9/2P6/P3P1P1P/1C2C2N1/9/RNBAKAB1R w - - 0 1",
    )
    .unwrap();
    let mut sess = setup_synced_autoplay_session(&start, false);

    // Pause AutoPlay manually.
    sess.handle(
        Input::Command(Command::Pause {
            reason: xq_link_core::event::PauseReason::Manual,
        }),
        500,
    );
    assert_eq!(sess.state, SessionState::Paused);

    // ReconcileVision while paused must refresh board FEN & emit PositionConfirmed,
    // yet NEVER unpause AutoPlay or trigger search/act.
    let eff_reconcile = sess.handle(
        Input::Command(Command::ReconcileVision {
            fen: shifted.to_fen(),
            our_side: Some("red".into()),
            orientation: Some(Orientation::RedBottom),
        }),
        700,
    );
    assert_eq!(sess.state, SessionState::Paused);
    assert_eq!(sess.tracker.confirmed.to_fen(), shifted.to_fen());
    assert!(
        eff_reconcile.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::PositionConfirmed { ref fen, .. }) if fen == &shifted.to_fen()
        )),
        "expected PositionConfirmed to refresh board while paused: {eff_reconcile:?}"
    );
    assert!(
        !eff_reconcile.iter().any(|e| matches!(
            e,
            Effect::Search { .. } | Effect::QueryBook { .. } | Effect::Act { .. }
        )),
        "reconcile while paused must NOT trigger search/act in AutoPlay: {eff_reconcile:?}"
    );

    // Explicit Resume then immediately acts on the reconciled position.
    let eff_resume = sess.handle(Input::Command(Command::Resume), 900);
    assert_eq!(sess.state, SessionState::Tracking);
    assert!(
        eff_resume
            .iter()
            .any(|e| matches!(e, Effect::Search { .. } | Effect::QueryBook { .. })),
        "expected Resume after paused reconcile to start our turn: {eff_resume:?}"
    );
}

#[test]
fn silent_self_heal_trigger_does_not_emit_jargon_warning() {
    let start = Position::start();
    let mut sess = setup_synced_autoplay_session(&start, false);
    let ep = sess.epoch;
    let eff = sess.handle(
        Input::Engine {
            epoch: ep,
            ev: EngineEvent::BestMove {
                uci: "a0a9".to_string(),
                ponder: None,
            },
        },
        1_000,
    );
    assert!(
        eff.iter().any(|e| matches!(
            e,
            Effect::AutoReidentify {
                reset_templates: false
            }
        )),
        "expected silent AutoReidentify: {eff:?}"
    );
    assert!(
        !eff.iter()
            .any(|e| matches!(e, Effect::Emit(LinkEvent::Warning { .. }))),
        "silent self-heal trigger must not spam warning banner: {eff:?}"
    );
}

#[test]
fn cloud_book_runs_engine_search_in_parallel_and_stops_engine_on_book_hit() {
    let start = Position::start();
    let mut cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        use_opening_book: true,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    cfg.advanced.use_cloud_book = true;
    cfg.advanced.mintime_ms = 0;
    cfg.advanced.debounce_frames = 1;

    let mut sess = Session::new(cfg, 77);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(7),
            screen_map: ScreenMap::default(),
        }),
        100,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        120,
    );
    sess.handle(Input::BoardAcquired, 150);

    let eff = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos_with_conf(&start, 200, 0.96)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        200,
    );
    assert!(
        eff.iter().any(|e| matches!(e, Effect::QueryBook { .. })),
        "expected QueryBook when cloud book enabled: {eff:?}"
    );
    assert!(
        eff.iter().any(|e| matches!(e, Effect::Search { .. })),
        "expected parallel engine Search alongside cloud book query: {eff:?}"
    );

    // Cloud book hits first -> immediately stops engine search and acts.
    let ep = sess.epoch;
    let book_eff = sess.handle(
        Input::Book {
            epoch: ep,
            res: xq_link_core::event::BookResult {
                hit_uci: Some("h2e2".into()),
                source: Some(xq_link_core::event::DecisionSource::CloudBook),
                score_cp: Some(25),
                note: None,
            },
        },
        260,
    );
    assert!(
        book_eff.iter().any(|e| matches!(e, Effect::StopSearch)),
        "expected cloud book hit to stop parallel engine search: {book_eff:?}"
    );
    assert!(
        book_eff
            .iter()
            .any(|e| matches!(e, Effect::Act { ref uci, .. } if uci == "h2e2")),
        "expected cloud book hit to act immediately: {book_eff:?}"
    );
}
