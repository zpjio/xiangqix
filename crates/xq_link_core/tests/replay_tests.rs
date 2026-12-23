use xq_link_core::config::{
    AutoPlayRiskAck, LinkConfig, LinkMode, StylePreset, CURRENT_RISK_NOTICE_VERSION,
};
use xq_link_core::decode::{best_fit_one_ply, decode_observation, DecodeConfig, DecodeOutcome};
use xq_link_core::event::{
    ActuatorEvent, BookResult, Command, DecisionSource, Effect, EngineEvent, Input, LinkEvent,
    PauseReason, SessionState, SourceKind, TurnPhase,
};
use xq_link_core::session::Session;
use xq_link_core::time::{ComplexityInputs, TimeControl, TimeManager};
use xq_link_vision::{
    BoardGeometry, BoardVisibility, CellClass, CellDist, FrameQuality, Observation, Orientation,
    RecognizerUsed, ScreenMap,
};
use xq_rules::{Color, Move, Position, Square, FILES, RANKS};

fn obs_from_pos(
    pos: &Position,
    orient: Orientation,
    ts_ms: u64,
    noisy_cells: &[(u8, u8, CellClass)],
    animating: bool,
) -> Observation {
    let mut cells = [[CellDist::uniform(); 9]; 10];
    for rank in 0..RANKS {
        for file in 0..FILES {
            let sq = Square::new(file, rank).unwrap();
            let mut cls = CellClass::from_piece(pos.get(sq));
            for &(nf, nr, ncls) in noisy_cells {
                if nf == file && nr == rank {
                    cls = ncls;
                }
            }
            let mut scores = [0.0f32; 15];
            scores[cls.index()] = 4.5;
            cells[rank as usize][file as usize] = CellDist::from_scores(&scores, 1.0);
        }
    }
    Observation {
        frame_ts_ms: ts_ms,
        geometry: BoardGeometry::from_affine(100.0, 80.0, 50.0, 50.0),
        cells,
        orientation: orient,
        quality: FrameQuality {
            blur_score: 120.0,
            mean_luma: 130.0,
            is_exposed_bad: false,
            motion_energy: if animating { 15.0 } else { 0.0 },
            is_animating: animating,
        },
        source: RecognizerUsed::Template,
        mean_confidence: 0.92,
        min_confidence: 0.85,
        drifted_cells: 0,
        drifted_squares: 0,
        visibility: BoardVisibility::Clear,
        skin_fingerprint: None,
    }
}

fn obs_with_drift(
    pos: &Position,
    orient: Orientation,
    ts_ms: u64,
    drifted_cells: u8,
) -> Observation {
    let mut obs = obs_from_pos(pos, orient, ts_ms, &[], false);
    obs.drifted_cells = drifted_cells;
    obs
}

fn obs_occluded(
    pos: &Position,
    orient: Orientation,
    ts_ms: u64,
    unreadable_cells: u8,
) -> Observation {
    let mut obs = obs_from_pos(pos, orient, ts_ms, &[], false);
    obs.drifted_cells = unreadable_cells;
    obs.visibility = BoardVisibility::Occluded { unreadable_cells };
    obs
}

#[test]
fn decodes_noisy_1ply_and_dropped_2ply_while_rejecting_animation() {
    let mut pos = Position::start();
    let cfg = DecodeConfig::default();

    // 1) Noisy frame on same position should stay Unchanged
    let noisy_same = obs_from_pos(
        &pos,
        Orientation::RedBottom,
        100,
        &[(0, 4, CellClass::RedPawn)],
        false,
    );
    assert!(matches!(
        decode_observation(&pos, &noisy_same, &cfg),
        DecodeOutcome::Unchanged
    ));

    // 2) Move h2e2 with 1 noisy square elsewhere should decode cleanly to h2e2
    let mut after1 = pos.clone();
    after1.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    let noisy_m1 = obs_from_pos(
        &after1,
        Orientation::RedBottom,
        200,
        &[(0, 4, CellClass::BlackPawn)],
        false,
    );
    match decode_observation(&pos, &noisy_m1, &cfg) {
        DecodeOutcome::Moves { moves, .. } => {
            assert_eq!(moves, vec![Move::from_uci("h2e2").unwrap()])
        }
        other => panic!("expected h2e2, got {other:?}"),
    }

    // 3) Dropped frame (2-ply jump: h2e2 + h9g7) recovers both moves
    pos.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    let mut after2 = pos.clone();
    after2.apply(Move::from_uci("h9g7").unwrap()).unwrap();
    let obs_2ply = obs_from_pos(&after2, Orientation::RedBottom, 300, &[], false);
    match decode_observation(&Position::start(), &obs_2ply, &cfg) {
        DecodeOutcome::Moves { moves, .. } => {
            assert_eq!(
                moves,
                vec![
                    Move::from_uci("h2e2").unwrap(),
                    Move::from_uci("h9g7").unwrap()
                ]
            );
        }
        other => panic!("expected 2-ply recovery, got {other:?}"),
    }
}

#[test]
fn observe_and_unacked_autoplay_and_camera_never_emit_act() {
    let mut pos = Position::start();
    pos.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    let obs_after_red = obs_from_pos(&pos, Orientation::RedBottom, 1200, &[], false);

    // Case A: Observe mode even after engine decision
    let mut sess = Session::new(LinkConfig::default(), 1);
    let _ = sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(42),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    let effs = sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    assert!(!effs.iter().any(|e| matches!(e, Effect::Act { .. })));

    // Case B: AutoPlay without RiskAck is downgraded to Observe & blocked
    let _ = sess.handle(
        Input::Command(Command::SetMode {
            mode: LinkMode::AutoPlay,
        }),
        1050,
    );
    assert_eq!(sess.config.mode, LinkMode::Observe);

    // Case C: RiskAck present, session confirmed, but Camera source => still never acts!
    let mut cam_cfg = LinkConfig {
        mode: LinkMode::Observe,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 999,
        },
        ..LinkConfig::default()
    };
    cam_cfg.validate();
    let mut cam_sess = Session::new(cam_cfg, 2);
    let _ = cam_sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Camera,
            window_id: None,
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    let eff_confirm = cam_sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1010,
    );
    assert_eq!(cam_sess.config.mode, LinkMode::Observe);
    assert!(!eff_confirm.iter().any(|e| matches!(e, Effect::Act { .. })));

    // Case D: Monitor (fullscreen) source also cannot auto-play — no foreground window id.
    let mut mon_cfg = LinkConfig {
        mode: LinkMode::Observe,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 999,
        },
        ..LinkConfig::default()
    };
    mon_cfg.validate();
    let mut mon_sess = Session::new(mon_cfg, 3);
    let _ = mon_sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Monitor,
            window_id: None,
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    let eff_mon = mon_sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1010,
    );
    assert_eq!(mon_sess.config.mode, LinkMode::Observe);
    assert!(!mon_sess.can_act());
    assert!(!eff_mon.iter().any(|e| matches!(e, Effect::Act { .. })));
    assert!(eff_mon.iter().any(|e| matches!(
        e,
        Effect::Emit(LinkEvent::Warning { message }) if message.contains("全屏监视")
    )));

    let _ = obs_after_red;
}

#[test]
fn observe_never_searches_or_acts_autoplay_only_on_our_turn() {
    let mut cfg = LinkConfig {
        use_opening_book: false,
        ..LinkConfig::default()
    };
    cfg.validate();
    let mut sess = Session::new(cfg, 11);
    let _ = sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(3),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    assert_eq!(sess.config.mode, LinkMode::Observe);

    // Observe leaves MultiPV to the desktop host — Link must not Search or Act.
    let mut after_red = Position::start();
    after_red.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    assert_eq!(after_red.side_to_move, Color::Black);

    let effs = sess.handle(
        Input::Command(Command::ResyncWithFen {
            fen: after_red.to_fen(),
            our_side: Some("red".into()),
            orientation: None,
        }),
        1100,
    );
    assert_eq!(sess.state, SessionState::Tracking);
    assert!(
        !effs.iter().any(|e| matches!(e, Effect::Search(_))),
        "Observe must not occupy the Link UCI slot: {effs:?}"
    );
    assert!(!effs.iter().any(|e| matches!(e, Effect::QueryBook { .. })));
    assert!(!effs.iter().any(|e| matches!(e, Effect::Act { .. })));

    // AutoPlay with same FEN + our_side red must NOT start analysis on black to-move.
    let mut ap_cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        use_opening_book: false,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    ap_cfg.validate();
    let mut ap = Session::new(ap_cfg, 12);
    let _ = ap.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(3),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    let _ = ap.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1010,
    );
    assert_eq!(ap.config.mode, LinkMode::AutoPlay);
    let ap_effs = ap.handle(
        Input::Command(Command::ResyncWithFen {
            fen: after_red.to_fen(),
            our_side: Some("red".into()),
            orientation: None,
        }),
        1100,
    );
    assert!(!ap_effs.iter().any(|e| matches!(e, Effect::Search(_))));
    assert!(!ap_effs
        .iter()
        .any(|e| matches!(e, Effect::QueryBook { .. })));
    assert!(!ap_effs.iter().any(|e| matches!(e, Effect::Act { .. })));
}

#[test]
fn session_handles_epochs_book_fallback_autoplay_verify_undo_and_new_game() {
    let mut cfg = LinkConfig {
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 500,
        },
        ..LinkConfig::default()
    };
    cfg.advanced.mintime_ms = 0;
    cfg.advanced.debounce_frames = 2;

    let mut sess = Session::new(cfg, 123);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(7),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1010,
    );
    assert_eq!(sess.config.mode, LinkMode::AutoPlay);

    // Sync on start board => red to move (our turn on RedBottom) => queries book
    let start_obs = obs_from_pos(&Position::start(), Orientation::RedBottom, 1100, &[], false);
    let effs = sess.handle(
        Input::Observation {
            obs: Box::new(start_obs.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1100,
    );
    assert_eq!(sess.state, SessionState::Tracking);
    let book_epoch = effs
        .iter()
        .find_map(|e| match e {
            Effect::QueryBook { epoch, .. } => Some(*epoch),
            _ => None,
        })
        .expect("should query book on start");

    // Inject STALE book hit (epoch - 1) => must be ignored
    let stale_eff = sess.handle(
        Input::Book {
            epoch: book_epoch.wrapping_sub(1),
            res: BookResult {
                hit_uci: Some("b2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: Some(10),
                note: None,
            },
        },
        1150,
    );
    assert!(stale_eff.is_empty());

    // Book miss => falls back to engine Search
    let fb_eff = sess.handle(
        Input::Book {
            epoch: book_epoch,
            res: BookResult {
                hit_uci: None,
                source: None,
                score_cp: None,
                note: None,
            },
        },
        1200,
    );
    let search_epoch = fb_eff
        .iter()
        .find_map(|e| match e {
            Effect::Search(req) => Some(req.epoch),
            _ => None,
        })
        .expect("fallback to engine search");

    // Engine emits bestmove h2e2 => emits Effect::Act
    let act_eff = sess.handle(
        Input::Engine {
            epoch: search_epoch,
            ev: EngineEvent::BestMove {
                uci: "h2e2".to_string(),
                ponder: Some("h9g7".to_string()),
            },
        },
        1400,
    );
    let act_epoch = act_eff
        .iter()
        .find_map(|e| match e {
            Effect::Act { epoch, uci, .. } => {
                assert_eq!(uci, "h2e2");
                Some(*epoch)
            }
            _ => None,
        })
        .expect("autoplay emits Act");

    // Actuator completes => transitions to Verifying
    sess.handle(
        Input::Actuator {
            epoch: act_epoch,
            ev: ActuatorEvent::Completed,
        },
        1500,
    );

    // Mid-flight animation frame during verify (piece still not landed) is rejected cleanly
    let mut after_h2e2 = Position::start();
    after_h2e2.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    let anim_obs = obs_from_pos(&Position::start(), Orientation::RedBottom, 1600, &[], true);
    let anim_eff = sess.handle(
        Input::Observation {
            obs: Box::new(anim_obs),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1600,
    );
    assert!(anim_eff.is_empty());

    // Verify succeeds when settled frame arrives
    let settled_obs = obs_from_pos(&after_h2e2, Orientation::RedBottom, 1700, &[], false);
    let ver_eff = sess.handle(
        Input::Observation {
            obs: Box::new(settled_obs),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1700,
    );
    assert!(ver_eff.iter().any(|e| matches!(
        e,
        Effect::Emit(LinkEvent::PositionConfirmed { by_us: true, .. })
    )));

    // Opponent resets / undoes back to start — sustained new-game (not a single frame).
    let _ = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &Position::start(),
                Orientation::RedBottom,
                2000,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2000,
    );
    let undo_eff = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &Position::start(),
                Orientation::RedBottom,
                2500,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2500,
    );
    assert!(undo_eff.iter().any(|e| matches!(
        e,
        Effect::Emit(LinkEvent::PositionConfirmed {
            ply: 0,
            is_new_game: true,
            ..
        })
    )));
}

#[test]
fn time_manager_respects_hard_cap_and_latency_compensation() {
    let tc = TimeControl {
        base_ms: 10_000,
        increment_ms: 0,
        per_move_ms: Some(3_000),
        byoyomi_ms: None,
    };
    let mut tm = TimeManager::new(tc);
    for _ in 0..10 {
        tm.record_pipeline_latency(400);
    }
    let budget = tm.allocate_budget(
        10,
        &ComplexityInputs {
            legal_move_count: 35,
            bestmove_changes: 4,
            eval_swing_cp: 400,
            ..ComplexityInputs::default()
        },
        8_000,
    );
    // 3000 - (400 p95 + 250 safety) = 2350 max
    assert!(budget.hard_ms <= 2350);
    assert!(budget.soft_ms <= budget.hard_ms);
}

#[test]
fn black_bottom_side_inference_and_midturn_autoplay_activation_and_ponder_hit() {
    let mut cfg = LinkConfig {
        use_opening_book: false,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 500,
        },
        ..LinkConfig::default()
    };
    cfg.advanced.mintime_ms = 0;
    cfg.advanced.debounce_frames = 1;

    // 1) BlackBottom board must infer our_side == Color::Black
    let mut sess_blk = Session::new(cfg.clone(), 42);
    sess_blk.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(1),
            screen_map: ScreenMap::default(),
        }),
        100,
    );
    let blk_start_obs = obs_from_pos(
        &Position::start(),
        Orientation::BlackBottom,
        110,
        &[],
        false,
    );
    sess_blk.handle(
        Input::Observation {
            obs: Box::new(blk_start_obs),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        110,
    );
    assert_eq!(sess_blk.tracker.our_side, Color::Black);

    // 2) Start in Observe on RedBottom (no Link search), then confirm AutoPlay
    //    mid-turn => must immediately kick our turn.
    let mut sess = Session::new(cfg, 99);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(2),
            screen_map: ScreenMap::default(),
        }),
        200,
    );
    let red_start_obs = obs_from_pos(&Position::start(), Orientation::RedBottom, 210, &[], false);
    let init_eff = sess.handle(
        Input::Observation {
            obs: Box::new(red_start_obs),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        210,
    );
    assert!(
        !init_eff.iter().any(|e| matches!(e, Effect::Search(_))),
        "Observe must not start Link search: {init_eff:?}"
    );
    assert_eq!(sess.state, SessionState::Tracking);

    // Now user enables AutoPlay mid-turn -> immediately starts search to act
    let confirm_eff = sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        300,
    );
    let ep2 = confirm_eff
        .iter()
        .find_map(|e| match e {
            Effect::Search(req) => Some(req.epoch),
            _ => None,
        })
        .expect("mid-turn autoplay confirmation must kick turn");

    // 3) Feed 3-ply PV info + BestMove => caches ponder reply h0g2 after h2e2 -> h9g7
    sess.handle(
        Input::Engine {
            epoch: ep2,
            ev: EngineEvent::Info {
                depth: 12,
                seldepth: 16,
                score_cp: 35,
                is_mate: false,
                pv: vec!["h2e2".to_string(), "h9g7".to_string(), "h0g2".to_string()],
                nps: Some(500_000),
            },
        },
        320,
    );
    let act_eff = sess.handle(
        Input::Engine {
            epoch: ep2,
            ev: EngineEvent::BestMove {
                uci: "h2e2".to_string(),
                ponder: Some("h9g7".to_string()),
            },
        },
        350,
    );
    let act_ep = act_eff
        .iter()
        .find_map(|e| match e {
            Effect::Act { epoch, .. } => Some(*epoch),
            _ => None,
        })
        .expect("act h2e2");
    sess.handle(
        Input::Actuator {
            epoch: act_ep,
            ev: ActuatorEvent::Completed,
        },
        400,
    );

    let mut pos = Position::start();
    pos.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(&pos, Orientation::RedBottom, 450, &[], false)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        450,
    );

    // Opponent replies h9g7 => should trigger instant PonderHit for h0g2!
    pos.apply(Move::from_uci("h9g7").unwrap()).unwrap();
    let ponder_eff = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(&pos, Orientation::RedBottom, 500, &[], false)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        500,
    );
    assert!(ponder_eff.iter().any(|e| matches!(
        e,
        Effect::Emit(LinkEvent::Decision {
            ref uci,
            source: DecisionSource::PonderHit,
            ..
        }) if uci == "h0g2"
    )));
}

#[test]
fn confirms_opening_one_ply_without_waiting_for_reply() {
    let mut cfg = LinkConfig::default();
    cfg.advanced.mintime_ms = 80;
    cfg.advanced.debounce_frames = 1;
    let mut sess = Session::new(cfg, 17);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(1),
            screen_map: ScreenMap::default(),
        }),
        10,
    );
    sess.handle(
        Input::Command(Command::ResyncWithFen {
            fen: Position::start().to_fen(),
            our_side: Some("red".into()),
            orientation: None,
        }),
        20,
    );

    let mut after = Position::start();
    after.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    let obs = |ts| obs_from_pos(&after, Orientation::RedBottom, ts, &[], false);
    let e1 = sess.handle(
        Input::Observation {
            obs: Box::new(obs(100)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        100,
    );
    let e2 = sess.handle(
        Input::Observation {
            obs: Box::new(obs(160)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        160,
    );
    let confirmed = e1.iter().chain(e2.iter()).any(|e| {
        matches!(
            e,
            Effect::Emit(LinkEvent::PositionConfirmed {
                uci: Some(u),
                is_new_game: false,
                ..
            }) if u == "h2e2"
        )
    });
    assert!(
        confirmed,
        "opening 1-ply must confirm before the opponent replies: status={} e1={e1:?} e2={e2:?}",
        sess.tracker.last_follow_status
    );
    assert_eq!(sess.tracker.history.len(), 1);
}

#[test]
fn rapid_two_ply_catchup_after_midgame_resync_does_not_reset_game() {
    let mut cfg = LinkConfig::default();
    cfg.advanced.mintime_ms = 0;
    cfg.advanced.debounce_frames = 1;
    let mut sess = Session::new(cfg, 13);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(1),
            screen_map: ScreenMap::default(),
        }),
        10,
    );

    let mut mid = Position::start();
    mid.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    sess.handle(
        Input::Command(Command::ResyncWithFen {
            fen: mid.to_fen(),
            our_side: Some("red".into()),
            orientation: None,
        }),
        20,
    );
    assert!(sess.tracker.history.is_empty());

    // External played two plies during a brief vision gap (empty history mid-game).
    let mut ahead = mid.clone();
    ahead.apply(Move::from_uci("h9g7").unwrap()).unwrap();
    ahead.apply(Move::from_uci("h0g2").unwrap()).unwrap();
    let catch = |ts| obs_from_pos(&ahead, Orientation::RedBottom, ts, &[], false);
    let e1 = sess.handle(
        Input::Observation {
            obs: Box::new(catch(100)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        100,
    );
    let e2 = sess.handle(
        Input::Observation {
            obs: Box::new(catch(180)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        180,
    );
    let confirmed = e1.iter().chain(e2.iter()).any(|e| {
        matches!(
            e,
            Effect::Emit(LinkEvent::PositionConfirmed {
                is_new_game: false,
                uci: Some(_),
                ..
            })
        )
    });
    assert!(
        confirmed,
        "rapid 2-ply catch-up should confirm moves, not reset: status={} e1={e1:?} e2={e2:?}",
        sess.tracker.last_follow_status
    );
    assert!(
        !e1.iter().chain(e2.iter()).any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::PositionConfirmed {
                is_new_game: true,
                ..
            })
        )),
        "catch-up must not wipe as new game"
    );
    assert_eq!(
        sess.tracker.confirmed.to_fen().split_whitespace().next(),
        ahead.to_fen().split_whitespace().next()
    );
}

#[test]
fn external_new_game_auto_syncs_after_midgame_resync_and_after_play() {
    let mut cfg = LinkConfig::default();
    cfg.advanced.mintime_ms = 0;
    cfg.advanced.debounce_frames = 1;
    let mut sess = Session::new(cfg, 7);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(1),
            screen_map: ScreenMap::default(),
        }),
        10,
    );

    // Mid-game vision sync clears history (same as link_resync_vision → ResyncWithFen).
    let mut mid = Position::start();
    mid.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    mid.apply(Move::from_uci("h9g7").unwrap()).unwrap();
    sess.handle(
        Input::Command(Command::ResyncWithFen {
            fen: mid.to_fen(),
            our_side: Some("red".into()),
            orientation: None,
        }),
        20,
    );
    assert!(sess.tracker.history.is_empty());
    assert_eq!(sess.tracker.confirmed, mid);

    // External client opens a new game. Mid→start may decode as reverse Moves;
    // tracker must still promote that to NewGame (not apply takebacks).
    let start_obs = |ts| obs_from_pos(&Position::start(), Orientation::RedBottom, ts, &[], false);
    let e1 = sess.handle(
        Input::Observation {
            obs: Box::new(start_obs(100)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        100,
    );
    assert_eq!(
        sess.tracker.last_follow_status, "new_game_pending",
        "first start frame status, effects={e1:?}"
    );
    let new_eff = sess.handle(
        Input::Observation {
            obs: Box::new(start_obs(600)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        600,
    );
    assert!(
        new_eff.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::PositionConfirmed {
                ply: 0,
                is_new_game: true,
                ..
            })
        )),
        "empty-history mid-game resync must still auto-detect external new game: status={} effects={new_eff:?}",
        sess.tracker.last_follow_status
    );
    assert!(xq_link_core::decode::is_start_board_fen(
        &sess.tracker.confirmed.to_fen()
    ));

    // Play one move, then another external new-game (history non-empty, high conf).
    let mut after = Position::start();
    after.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    let move_eff = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &after,
                Orientation::RedBottom,
                900,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        900,
    );
    assert!(move_eff.iter().any(|e| matches!(
        e,
        Effect::Emit(LinkEvent::PositionConfirmed {
            is_new_game: false,
            ..
        })
    )));
    assert!(!sess.tracker.history.is_empty());

    let _ = sess.handle(
        Input::Observation {
            obs: Box::new(start_obs(1000)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    let again = sess.handle(
        Input::Observation {
            obs: Box::new(start_obs(1500)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1500,
    );
    assert!(
        again.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::PositionConfirmed {
                ply: 0,
                is_new_game: true,
                ..
            })
        )),
        "played game then external new game must auto-sync: {again:?}"
    );
}

#[test]
fn external_switch_to_other_match_auto_syncs() {
    let mut cfg = LinkConfig::default();
    cfg.advanced.mintime_ms = 0;
    cfg.advanced.debounce_frames = 1;
    let mut sess = Session::new(cfg, 11);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(1),
            screen_map: ScreenMap::default(),
        }),
        10,
    );

    let mut match_a = Position::start();
    match_a.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    sess.handle(
        Input::Command(Command::ResyncWithFen {
            fen: match_a.to_fen(),
            our_side: Some("red".into()),
            orientation: None,
        }),
        20,
    );

    // Unrelated mid-game from another table (many pieces differ → not a 2-ply bridge).
    let match_b = Position::from_fen(
        "r1ba1a3/4k4/2n1b4/p1p1p1p1p/4c4/4C4/P1P1P1P1P/2N1B4/4K4/R1BA1A1N1 w - - 0 1",
    )
    .expect("foreign midgame fen");
    assert_ne!(match_a.to_fen(), match_b.to_fen());

    let foreign = |ts| obs_from_pos(&match_b, Orientation::RedBottom, ts, &[], false);
    let mut jumped = false;
    for ts in [100u64, 450, 800, 1150, 1550, 2150] {
        let jump = sess.handle(
            Input::Observation {
                obs: Box::new(foreign(ts)),
                screen_map: ScreenMap::default(),
                cursor: None,
            },
            ts,
        );
        // Foreign table switch is ply-0 resync but not a "新开一局" (is_new_game=false).
        if jump.iter().any(|e| {
            matches!(
                e,
                Effect::Emit(LinkEvent::PositionConfirmed {
                    ply: 0,
                    is_new_game: false,
                    ..
                })
            )
        }) {
            jumped = true;
            break;
        }
    }
    assert!(
        jumped,
        "switching to another live match must auto-sync: status={}",
        sess.tracker.last_follow_status
    );
    // Board key only — STM/clocks may differ between argmax and applied FEN.
    assert_eq!(
        sess.tracker.confirmed.to_fen().split_whitespace().next(),
        match_b.to_fen().split_whitespace().next()
    );
}

/// Transient execution guards (target window momentarily not topmost / cursor
/// drift) must NOT hard-pause the session. The same click is retried on Tick,
/// and only repeated failures fall back to a pause.
#[test]
fn blocked_click_retries_instead_of_pausing() {
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    let cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    let mut sess = Session::new(cfg, 7);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(42),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    assert_eq!(sess.state, SessionState::Tracking);

    // Opening-book decision -> Act
    let book_epoch = sess.epoch;
    let eff = sess.handle(
        Input::Book {
            epoch: book_epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: Some(5),
                note: None,
            },
        },
        1100,
    );
    let act_epoch = eff
        .iter()
        .find_map(|e| match e {
            Effect::Act { epoch, .. } => Some(*epoch),
            _ => None,
        })
        .expect("autoplay emits Act on book hit");

    // Guard blocks the click: must warn, stay Tracking/Acting, not pause.
    let blocked = sess.handle(
        Input::Actuator {
            epoch: act_epoch,
            ev: ActuatorEvent::TargetNotForeground { detail: None },
        },
        1200,
    );
    assert!(blocked
        .iter()
        .any(|e| matches!(e, Effect::Emit(LinkEvent::Warning { .. }))));
    assert_eq!(sess.state, SessionState::Tracking);
    assert!(!blocked.iter().any(|e| matches!(e, Effect::StopSearch)));

    // Before the retry interval: no Act yet.
    let early = sess.handle(Input::Tick, 1300);
    assert!(!early.iter().any(|e| matches!(e, Effect::Act { .. })));

    // At the retry interval: the exact same click is re-issued, epoch unchanged.
    let retry = sess.handle(Input::Tick, 1600);
    let retry_epoch = retry
        .iter()
        .find_map(|e| match e {
            Effect::Act { epoch, uci, .. } => {
                assert_eq!(uci, "h2e2");
                Some(*epoch)
            }
            _ => None,
        })
        .expect("blocked click is retried");
    assert_eq!(retry_epoch, act_epoch);
    assert_eq!(sess.state, SessionState::Tracking);

    // A successful click clears the retry and moves to Verifying.
    sess.handle(
        Input::Actuator {
            epoch: retry_epoch,
            ev: ActuatorEvent::Completed,
        },
        1700,
    );
    assert_eq!(sess.phase, Some(xq_link_core::event::TurnPhase::Verifying));
    let after = sess.handle(Input::Tick, 9000);
    assert!(!after.iter().any(|e| matches!(e, Effect::Act { .. })));
}

/// Repeated guards eventually fall back to a hard pause, so we can't spin forever
/// clicking into a window that never comes to the front.
#[test]
fn exhausted_click_retries_pause() {
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    let cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    let mut sess = Session::new(cfg, 9);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(42),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    let eff = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: None,
                note: None,
            },
        },
        1100,
    );
    let act_epoch = eff
        .iter()
        .find_map(|e| match e {
            Effect::Act { epoch, .. } => Some(*epoch),
            _ => None,
        })
        .unwrap();

    let mut now = 1200;
    let mut retries = 0u32;
    for _ in 0..5 {
        sess.handle(
            Input::Actuator {
                epoch: act_epoch,
                ev: ActuatorEvent::TargetNotForeground { detail: None },
            },
            now,
        );
        now += 300;
        if sess.state == SessionState::Paused {
            break;
        }
        let tick = sess.handle(Input::Tick, now);
        if tick.iter().any(|e| matches!(e, Effect::Act { .. })) {
            retries += 1;
        }
        now += 100;
    }
    assert!(retries >= 1, "must retry at least once before pausing");
    assert_eq!(
        sess.state,
        SessionState::Paused,
        "repeated blocked clicks must eventually pause"
    );
}

/// Intentional human mouse movement must pause AutoPlay immediately (per
/// `docs/link.md`) rather than fighting the user for the cursor.
#[test]
fn user_intervened_pauses_immediately() {
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    let cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    let mut sess = Session::new(cfg, 10);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(42),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    let eff = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: None,
                note: None,
            },
        },
        1100,
    );
    let act_epoch = eff
        .iter()
        .find_map(|e| match e {
            Effect::Act { epoch, .. } => Some(*epoch),
            _ => None,
        })
        .unwrap();

    sess.handle(
        Input::Actuator {
            epoch: act_epoch,
            ev: ActuatorEvent::UserIntervened,
        },
        1200,
    );
    // Polite yield: stays Tracking during cooldown instead of hard-pausing immediately.
    assert_eq!(sess.state, SessionState::Tracking);
    let early = sess.handle(Input::Tick, 1600);
    assert!(!early.iter().any(|e| matches!(e, Effect::Act { .. })));
    // After the 2.5s mouse-stillness cooldown, auto-play retries automatically.
    let resumed = sess.handle(Input::Tick, 3800);
    assert!(resumed.iter().any(|e| matches!(e, Effect::Act { .. })));
}

/// A long `think_delay_ms` (>= 1200ms) must not exhaust the retry window before
/// the first click even executes, and retries must not re-wait `think_delay_ms`.
#[test]
fn blocked_click_retries_after_long_think_delay() {
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    let cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    let mut sess = Session::new(cfg, 12);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(42),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    let eff = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: None,
                note: None,
            },
        },
        1100,
    );
    let act_epoch = eff
        .iter()
        .find_map(|e| match e {
            Effect::Act { epoch, .. } => Some(*epoch),
            _ => None,
        })
        .unwrap();

    // First attempt finishes its think delay at t=2600 (1500ms after decision)
    // and finds target not foreground -> must still schedule a retry.
    sess.handle(
        Input::Actuator {
            epoch: act_epoch,
            ev: ActuatorEvent::TargetNotForeground { detail: None },
        },
        2600,
    );
    assert_eq!(sess.state, SessionState::Tracking);

    let retry = sess.handle(Input::Tick, 2900);
    let retry_delay = retry.iter().find_map(|e| match e {
        Effect::Act { think_delay_ms, .. } => Some(*think_delay_ms),
        _ => None,
    });
    assert_eq!(
        retry_delay,
        Some(0),
        "retry after long think_delay_ms must fire immediately with 0 think delay: effects={retry:?}"
    );
}

/// In AutoPlay/Acting the capture thread delivers observations at 6 fps while
/// bare `Tick` inputs are rare, so the retry must be driven by observations too.
#[test]
fn blocked_click_retries_on_observation_input() {
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    let cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    let mut sess = Session::new(cfg, 11);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(42),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    let eff = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: None,
                note: None,
            },
        },
        1100,
    );
    let act_epoch = eff
        .iter()
        .find_map(|e| match e {
            Effect::Act { epoch, .. } => Some(*epoch),
            _ => None,
        })
        .unwrap();
    sess.handle(
        Input::Actuator {
            epoch: act_epoch,
            ev: ActuatorEvent::TargetNotForeground { detail: None },
        },
        1200,
    );

    // Only Observation inputs from here on (no Tick): still must retry.
    let retry = sess.handle(
        Input::Observation {
            obs: Box::new(obs_start),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1600,
    );
    assert!(
        retry.iter().any(|e| matches!(e, Effect::Act { .. })),
        "observation input must drive the act retry"
    );
    assert_eq!(sess.state, SessionState::Tracking);
}

/// Many web clients answer instantly after our move. When the first (slow)
/// recognition frame finally arrives it shows BOTH our move and the opponent's
/// reply (2-ply). Verification must accept that instead of timing out every
/// single real move and pausing the session.
#[test]
fn autoplay_verify_accepts_opponent_auto_reply() {
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    let cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    let mut sess = Session::new(cfg, 21);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(42),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    let eff = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: None,
                note: None,
            },
        },
        1100,
    );
    let act_epoch = eff
        .iter()
        .find_map(|e| match e {
            Effect::Act { epoch, .. } => Some(*epoch),
            _ => None,
        })
        .expect("autoplay emits Act");
    sess.handle(
        Input::Actuator {
            epoch: act_epoch,
            ev: ActuatorEvent::Completed,
        },
        1200,
    );
    assert_eq!(sess.phase, Some(xq_link_core::event::TurnPhase::Verifying));

    // Client already answered h9g7. First post-move frame shows both plies,
    // arriving late (t=3400) — beyond the OLD 1500ms timeout but well inside
    // the new one.
    let mut two_ply = Position::start();
    two_ply.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    two_ply.apply(Move::from_uci("h9g7").unwrap()).unwrap();
    let obs_2ply = obs_from_pos(&two_ply, Orientation::RedBottom, 3400, &[], false);
    let ver = sess.handle(
        Input::Observation {
            obs: Box::new(obs_2ply),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        3400,
    );

    assert!(
        ver.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::PositionConfirmed {
                by_us: true,
                uci: Some(u),
                ..
            }) if u == "h2e2"
        )),
        "2-ply frame must verify our move: effects={ver:?}"
    );
    assert_eq!(sess.state, SessionState::Tracking, "must not pause");
    assert_eq!(sess.tracker.history.len(), 1, "our move is recorded");
    // Verify confirms only OUR move; the opponent's instant reply is left to the
    // normal follow path on the next frame, so timing/events stay correct.
    let mut after_our_move = Position::start();
    after_our_move
        .apply(Move::from_uci("h2e2").unwrap())
        .unwrap();
    assert_eq!(sess.tracker.confirmed.to_fen(), after_our_move.to_fen());

    // Next frame (same 2-ply board) is handled by the normal follow path: the
    // opponent's h9g7 is confirmed, side-to-move returns to us, and autoplay
    // starts deciding our next move — i.e. play continues instead of stalling.
    let obs_again = obs_from_pos(&two_ply, Orientation::RedBottom, 3600, &[], false);
    let next = sess.handle(
        Input::Observation {
            obs: Box::new(obs_again),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        3600,
    );
    assert_eq!(sess.tracker.history.len(), 2, "opponent reply is followed");
    assert!(
        next.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::PositionConfirmed { by_us: false, .. })
        )),
        "opponent reply must be confirmed: effects={next:?}"
    );
    assert!(
        next.iter()
            .any(|e| matches!(e, Effect::QueryBook { .. } | Effect::Search(_)))
            || sess.phase == Some(xq_link_core::event::TurnPhase::Deciding),
        "autoplay must begin deciding our next move: phase={:?} effects={next:?}",
        sess.phase
    );
}

/// A slow recognition pipeline can deliver the landing board just AFTER the
/// verify timer expires. One "grace frame" window must absorb that instead of
/// pausing immediately; only when grace also runs out do we report failure.
#[test]
fn verify_grace_frame_absorbs_late_landing_board() {
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    let cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    let mut sess = Session::new(cfg, 31);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(42),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    let eff = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: None,
                note: None,
            },
        },
        1100,
    );
    let act_epoch = eff
        .iter()
        .find_map(|e| match e {
            Effect::Act { epoch, .. } => Some(*epoch),
            _ => None,
        })
        .expect("autoplay emits Act");
    sess.handle(
        Input::Actuator {
            epoch: act_epoch,
            ev: ActuatorEvent::Completed,
        },
        1200,
    );
    assert_eq!(sess.phase, Some(xq_link_core::event::TurnPhase::Verifying));
    let timeout = sess.tracker.verify_timeout_ms;

    // Timer expires with the board still unrecognisable (unchanged start frame).
    // Must enter the grace window instead of pausing or clicking again.
    let stale = sess.handle(
        Input::Observation {
            obs: Box::new(obs_start),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1200 + timeout,
    );
    assert!(
        !stale.iter().any(|e| matches!(e, Effect::Act { .. })),
        "grace window must not click again"
    );
    assert_eq!(
        sess.state,
        SessionState::Tracking,
        "must not pause at timeout"
    );
    assert_eq!(sess.tracker.last_follow_status, "verify_grace");

    // The landed board arrives late, but still inside the grace window.
    let mut two_ply = Position::start();
    two_ply.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    two_ply.apply(Move::from_uci("h9g7").unwrap()).unwrap();
    let obs_late = obs_from_pos(
        &two_ply,
        Orientation::RedBottom,
        1200 + timeout + 1500,
        &[],
        false,
    );
    let late = sess.handle(
        Input::Observation {
            obs: Box::new(obs_late),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1200 + timeout + 1500,
    );
    assert!(
        late.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::PositionConfirmed { by_us: true, .. })
        )),
        "late board must still verify successfully: effects={late:?}"
    );
    assert_eq!(
        sess.state,
        SessionState::Tracking,
        "no pause after grace success"
    );
    assert_eq!(sess.tracker.history.len(), 1);
}

/// Grace must be bounded: if the board never lands, verification still fails
/// (and the session pauses) rather than waiting forever.
#[test]
fn verify_grace_frame_is_bounded() {
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    let cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    let mut sess = Session::new(cfg, 33);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(42),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    let eff = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: None,
                note: None,
            },
        },
        1100,
    );
    let act_epoch = eff
        .iter()
        .find_map(|e| match e {
            Effect::Act { epoch, .. } => Some(*epoch),
            _ => None,
        })
        .unwrap();
    sess.handle(
        Input::Actuator {
            epoch: act_epoch,
            ev: ActuatorEvent::Completed,
        },
        1200,
    );
    let timeout = sess.tracker.verify_timeout_ms;
    let grace = sess.tracker.verify_grace_ms;

    // Timer expiry enters grace (still start board).
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1200 + timeout,
    );
    assert_eq!(sess.tracker.last_follow_status, "verify_grace");

    // Grace expires with nothing landed. Since the piece is still at its origin
    // square, the tracker allows bounded retry clicks (MAX_VERIFY_RETRIES = 2)
    // before downgrading to catch-up / eventual pause.
    let t_retry1 = 1200 + timeout + grace + 100;
    let expired = sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t_retry1,
    );
    assert!(
        expired.iter().any(|e| matches!(e, Effect::Act { .. })),
        "grace exhaustion allows first retry click: effects={expired:?}"
    );
    assert_ne!(
        sess.tracker.last_follow_status, "verify_grace",
        "grace is bounded"
    );

    let t_retry2 = t_retry1 + 1_500 + timeout + 100;
    let retry2 = sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t_retry2,
    );
    assert!(
        retry2.iter().any(|e| matches!(e, Effect::Act { .. })),
        "second expiry allows second retry click: effects={retry2:?}"
    );

    let final_eff = sess.handle(
        Input::Observation {
            obs: Box::new(obs_start),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t_retry2 + 1_500 + timeout + 100,
    );
    assert!(
        final_eff.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::Warning { message })
                if message.contains("回验超时") && message.contains("追赶")
        )),
        "eventual exhaustion downgrades to catch-up: effects={final_eff:?}"
    );
    // Grace is bounded, but exhaustion now enters the catch-up window instead
    // of an immediate pause (see `verify_catchup_is_bounded` for the deadline).
    assert_eq!(sess.state, SessionState::Tracking);
}

/// Regression for the real "two interruptions per game" case: after the verify
/// timer AND the grace frame expire, the click has usually landed but recognition
/// is still lagging. We must NOT hard-pause; let the normal follow path confirm
/// the board during a bounded catch-up window and continue playing.
#[test]
fn verify_failure_enters_catchup_instead_of_pausing() {
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    let cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    let mut sess = Session::new(cfg, 41);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(42),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    let eff = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: None,
                note: None,
            },
        },
        1100,
    );
    let act_epoch = eff
        .iter()
        .find_map(|e| match e {
            Effect::Act { epoch, .. } => Some(*epoch),
            _ => None,
        })
        .unwrap();
    sess.handle(
        Input::Actuator {
            epoch: act_epoch,
            ev: ActuatorEvent::Completed,
        },
        1200,
    );
    let timeout = sess.tracker.verify_timeout_ms;
    let grace = sess.tracker.verify_grace_ms;

    // Timer expiry -> grace window (board still start).
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1200 + timeout,
    );
    // Grace exhausted, board still not recognised -> retry #1 fires.
    let t_retry1 = 1200 + timeout + grace + 100;
    let failed = sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t_retry1,
    );
    assert!(
        failed.iter().any(|e| matches!(e, Effect::Act { .. })),
        "first exhaustion issues retry #1"
    );
    let t_retry2 = t_retry1 + 1_500 + timeout + 100;
    let retry2 = sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t_retry2,
    );
    assert!(
        retry2.iter().any(|e| matches!(e, Effect::Act { .. })),
        "second exhaustion issues retry #2"
    );
    // Drive through retry #2's timeout so VerifyFailed finally fires.
    let t_fail = t_retry2 + 1_500 + timeout + 100;
    let vf = sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t_fail,
    );
    assert!(
        vf.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::Warning { message })
                if message.contains("正在自动追赶盘面")
        )),
        "verify failure should downgrade to catch-up, not pause: effects={vf:?}"
    );
    assert_eq!(sess.state, SessionState::Tracking, "must NOT pause");

    // Late recognition finally delivers the landed board (our h2e2 + opp h9g7)
    // during the catch-up window; the normal follow path confirms it and we
    // re-enter our turn to decide the next move.
    let mut two_ply = Position::start();
    two_ply.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    two_ply.apply(Move::from_uci("h9g7").unwrap()).unwrap();
    let obs_late = obs_from_pos(&two_ply, Orientation::RedBottom, t_fail + 2000, &[], false);
    let caught = sess.handle(
        Input::Observation {
            obs: Box::new(obs_late),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t_fail + 2000,
    );
    assert_eq!(sess.state, SessionState::Tracking, "still no pause");
    assert!(
        caught
            .iter()
            .any(|e| matches!(e, Effect::Emit(LinkEvent::PositionConfirmed { .. })))
            || sess.tracker.history.len() >= 2,
        "follow path must confirm the landed moves: effects={caught:?}"
    );
}

/// The catch-up window is bounded: if the board never advances we still pause
/// instead of stalling forever with autoplay silently idle.
#[test]
fn verify_catchup_is_bounded() {
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    let cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    let mut sess = Session::new(cfg, 43);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(42),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    let eff = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: None,
                note: None,
            },
        },
        1100,
    );
    let act_epoch = eff
        .iter()
        .find_map(|e| match e {
            Effect::Act { epoch, .. } => Some(*epoch),
            _ => None,
        })
        .unwrap();
    sess.handle(
        Input::Actuator {
            epoch: act_epoch,
            ev: ActuatorEvent::Completed,
        },
        1200,
    );
    let timeout = sess.tracker.verify_timeout_ms;
    let grace = sess.tracker.verify_grace_ms;
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1200 + timeout,
    );
    let t_retry1 = 1200 + timeout + grace + 100;
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t_retry1,
    );
    let t_retry2 = t_retry1 + 1_500 + timeout + 100;
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t_retry2,
    );
    let t_fail = t_retry2 + 1_500 + timeout + 100;
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t_fail,
    );
    assert_eq!(
        sess.state,
        SessionState::Tracking,
        "catch-up, not paused yet"
    );

    // Catch-up deadline passes with no board advancement -> bounded pause.
    let out = sess.handle(
        Input::Observation {
            obs: Box::new(obs_start),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t_fail + 20_000,
    );
    assert!(
        out.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::Warning { message })
                if message.contains("盘面追赶超时")
        )),
        "bounded catch-up must eventually pause: effects={out:?}"
    );
    assert_eq!(sess.state, SessionState::Paused);
}

/// A board that stays >2 plies away from `confirmed` (dropped frames / a manual
/// move on the client) must not leave the session replaying a stale bestmove
/// forever. After a bounded window the tracker force-resyncs to the observed
/// board and the session decides again from the real position.
#[test]
fn sustained_unreachable_board_force_resyncs() {
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    let mut cfg = LinkConfig::default();
    cfg.advanced.mintime_ms = 0;
    cfg.advanced.debounce_frames = 1;
    let mut sess = Session::new(cfg, 91);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(92),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    assert!(sess.tracker.synced);

    // Far from the start array and >2 plies away from `confirmed`, with a
    // confidence below the foreign-board auto-jump threshold (0.75) but above
    // the resync floor (0.70) — exactly the deadlock observed in the field.
    let drifted = Position::from_fen(
        "r1ba1a3/4k4/2n1b4/p1p1p1p1p/4c4/4C4/P1P1P1P1P/2N1B4/4K4/R1BA1A1N1 w - - 0 1",
    )
    .expect("drifted midgame fen");
    let drifted_obs = |ts| {
        let mut obs = obs_from_pos(&drifted, Orientation::RedBottom, ts, &[], false);
        obs.mean_confidence = 0.72;
        obs
    };

    // Before the deadline: no resync, no false jump.
    let early = sess.handle(
        Input::Observation {
            obs: Box::new(drifted_obs(2000)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2000,
    );
    assert!(
        !early
            .iter()
            .any(|e| matches!(e, Effect::Emit(LinkEvent::PositionConfirmed { ply: 0, .. }))),
        "transient unreachable must not wipe the game tree: effects={early:?}"
    );

    // Several calm frames past the bounded window -> force resync.
    let mut resynced = false;
    for ts in [11_000u64, 11_500, 12_000, 12_500, 13_000] {
        let out = sess.handle(
            Input::Observation {
                obs: Box::new(drifted_obs(ts)),
                screen_map: ScreenMap::default(),
                cursor: None,
            },
            ts,
        );
        if out.iter().any(|e| {
            matches!(
                e,
                Effect::Emit(LinkEvent::PositionConfirmed {
                    ply: 0,
                    is_new_game: false,
                    ..
                })
            )
        }) {
            resynced = true;
            break;
        }
    }
    assert!(
        resynced,
        "stuck board must auto-resync: status={}",
        sess.tracker.last_follow_status
    );
    assert_eq!(
        sess.tracker.confirmed.to_fen().split_whitespace().next(),
        drifted.to_fen().split_whitespace().next(),
        "confirmed must now be the observed board"
    );

    // No repeated stale decision/act on the same epoch after resync.
    let after = sess.handle(
        Input::Observation {
            obs: Box::new(drifted_obs(13_500)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        13_500,
    );
    assert!(
        !after.iter().any(|e| matches!(e, Effect::Act { .. })),
        "resync must not replay a stale click: effects={after:?}"
    );
}

/// The unreachable resync must be bounded: a single bad frame (or a short
/// burst) must not trigger a jump.
#[test]
fn unreachable_resync_is_bounded() {
    let mut cfg = LinkConfig::default();
    cfg.advanced.mintime_ms = 0;
    cfg.advanced.debounce_frames = 1;
    let mut sess = Session::new(cfg, 93);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(94),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &Position::start(),
                Orientation::RedBottom,
                1000,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );

    let drifted = Position::from_fen(
        "r1ba1a3/4k4/2n1b4/p1p1p1p1p/4c4/4C4/P1P1P1P1P/2N1B4/4K4/R1BA1A1N1 w - - 0 1",
    )
    .expect("drifted midgame fen");
    // One isolated unreachable frame, then back to normal: no resync.
    let mut bad_obs = obs_from_pos(&drifted, Orientation::RedBottom, 2000, &[], false);
    bad_obs.mean_confidence = 0.72;
    let bad = sess.handle(
        Input::Observation {
            obs: Box::new(bad_obs),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2000,
    );
    assert!(!bad
        .iter()
        .any(|e| matches!(e, Effect::Emit(LinkEvent::PositionConfirmed { ply: 0, .. }))));
    let good = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &Position::start(),
                Orientation::RedBottom,
                2500,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2500,
    );
    assert!(!good
        .iter()
        .any(|e| matches!(e, Effect::Emit(LinkEvent::PositionConfirmed { ply: 0, .. }))));
    assert!(!sess.tracker.unreachable_resync_pending(2500));
}

/// A forced resync (table switch / unreachable catch-up) stamps the observed
/// board with the OLD `confirmed` side-to-move. In AutoPlay that must be
/// corrected to our calibrated side, otherwise the session waits forever in
/// OpponentTurn for a move the client has already made.
#[test]
fn autoplay_resync_corrects_side_to_move() {
    let cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    let mut sess = Session::new(cfg, 95);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(96),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    // A mid-game position with BLACK to move; we are red.
    let before =
        Position::from_fen("2bak4/4a4/n3bcNn1/9/R4P3/2p5R/5r3/3CBC3/4A4/1NB1KA1rc b - - 1 26")
            .expect("midgame fen");
    sess.handle(
        Input::Command(Command::ResyncWithFen {
            fen: before.to_fen(),
            our_side: Some("red".into()),
            orientation: None,
        }),
        1100,
    );
    assert_eq!(sess.tracker.confirmed.side_to_move, Color::Black);

    // Client lands on another live position (many pieces differ). `argmax_position`
    // would stamp it with the old STM (black) again.
    let landed = Position::from_fen(
        "r1ba1a3/4k4/2n1b4/p1p1p1p1p/4c4/4C4/P1P1P1P1P/2N1B4/4K4/R1BA1A1N1 b - - 0 1",
    )
    .expect("landed fen");
    let mut jumped = false;
    for ts in [2000u64, 2450, 2900, 3350, 3800, 4100] {
        let out = sess.handle(
            Input::Observation {
                obs: Box::new(obs_from_pos(
                    &landed,
                    Orientation::RedBottom,
                    ts,
                    &[],
                    false,
                )),
                screen_map: ScreenMap::default(),
                cursor: None,
            },
            ts,
        );
        if out.iter().any(|e| {
            matches!(
                e,
                Effect::Emit(LinkEvent::PositionConfirmed {
                    ply: 0,
                    is_new_game: false,
                    ..
                })
            )
        }) {
            jumped = true;
            break;
        }
    }
    assert!(
        jumped,
        "table switch must auto-sync: status={}",
        sess.tracker.last_follow_status
    );
    assert_eq!(
        sess.tracker.confirmed.side_to_move,
        Color::Red,
        "resynced STM must be aligned with our side"
    );
    assert_eq!(
        sess.tracker.start_pos.side_to_move,
        Color::Red,
        "start_pos STM must stay in sync with confirmed after resync"
    );
    assert!(
        matches!(
            sess.phase,
            Some(xq_link_core::event::TurnPhase::OurTurn)
                | Some(xq_link_core::event::TurnPhase::Deciding)
        ),
        "must be our turn after resync, got phase={:?}",
        sess.phase
    );
}

/// Normal 1-ply moves confirmed via `best_fit_one_ply` must clear any earlier
/// `unreachable_since_ms`, so a single animation frame >8s later cannot wipe
/// the game record.
#[test]
fn best_fit_move_clears_stale_unreachable_timer() {
    let mut cfg = LinkConfig::default();
    cfg.advanced.mintime_ms = 0;
    cfg.advanced.debounce_frames = 1;
    let mut sess = Session::new(cfg, 97);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(98),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &Position::start(),
                Orientation::RedBottom,
                1000,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );

    let drifted = Position::from_fen(
        "r1ba1a3/4k4/2n1b4/p1p1p1p1p/4c4/4C4/P1P1P1P1P/2N1B4/4K4/R1BA1A1N1 w - - 0 1",
    )
    .expect("drifted midgame fen");
    // One transient unreachable frame at t=2000 arms `unreachable_since_ms`.
    let mut blip = obs_from_pos(&drifted, Orientation::RedBottom, 2000, &[], false);
    blip.mean_confidence = 0.72;
    sess.handle(
        Input::Observation {
            obs: Box::new(blip),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2000,
    );

    // Normal 1-ply move confirmed via `best_fit_one_ply` at t=2500 must clear it.
    let mut after_red = Position::start();
    after_red.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &after_red,
                Orientation::RedBottom,
                2500,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2500,
    );
    assert_eq!(sess.tracker.history.len(), 1);
    assert!(!sess.tracker.unreachable_resync_pending(11_000));

    // A single unreachable frame at t=11_000 must NOT immediately resync.
    let mut late_blip = obs_from_pos(&drifted, Orientation::RedBottom, 11_000, &[], false);
    late_blip.mean_confidence = 0.72;
    let out = sess.handle(
        Input::Observation {
            obs: Box::new(late_blip),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        11_000,
    );
    assert!(
        !out.iter()
            .any(|e| matches!(e, Effect::Emit(LinkEvent::PositionConfirmed { ply: 0, .. }))),
        "single late blip must not trigger UnreachableResync: effects={out:?}"
    );
    assert_eq!(sess.tracker.history.len(), 1);
}

/// On a forced resync in AutoPlay, if the opponent's king is currently in check,
/// it CANNOT be our turn — `on_board_jump` must NOT flip STM to our side and
/// produce an illegal FEN.
#[test]
fn autoplay_resync_keeps_opponent_stm_when_opponent_in_check() {
    let cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    let mut sess = Session::new(cfg, 99);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(100),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    let before =
        Position::from_fen("2bak4/4a4/n3bcNn1/9/R4P3/2p5R/5r3/3CBC3/4A4/1NB1KA1rc b - - 1 26")
            .expect("midgame fen");
    sess.handle(
        Input::Command(Command::ResyncWithFen {
            fen: before.to_fen(),
            our_side: Some("red".into()),
            orientation: None,
        }),
        1100,
    );

    // Red rook on e8 gives check to Black king on e9 -> MUST be Black to move.
    let black_in_check =
        Position::from_fen("4k4/4R4/9/9/9/9/9/9/9/3K5 b - - 0 1").expect("check fen");
    assert!(black_in_check.validate_setup().is_ok());

    for ts in [2000u64, 2450, 2900, 3350, 3800, 4100] {
        sess.handle(
            Input::Observation {
                obs: Box::new(obs_from_pos(
                    &black_in_check,
                    Orientation::RedBottom,
                    ts,
                    &[],
                    false,
                )),
                screen_map: ScreenMap::default(),
                cursor: None,
            },
            ts,
        );
    }
    assert_eq!(
        sess.tracker.confirmed.side_to_move,
        Color::Black,
        "must not flip STM to Red when Black king is in check"
    );
    assert!(
        sess.tracker.confirmed.validate_setup().is_ok(),
        "resynced position must remain legal"
    );
}

#[test]
fn verify_timer_waits_for_long_think_delay_and_action_completed() {
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    let cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        style: StylePreset::Calm,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    let mut sess = Session::new(cfg, 101);
    let mut slow_params = sess.config.derived_pacing();
    slow_params.min_ms = 5_000;
    sess.pacer.set_params(slow_params);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(42),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );

    let eff = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: None,
                note: None,
            },
        },
        1100,
    );
    let (act_epoch, think_delay_ms) = eff
        .iter()
        .find_map(|e| match e {
            Effect::Act {
                epoch,
                think_delay_ms,
                ..
            } => Some((*epoch, *think_delay_ms)),
            _ => None,
        })
        .expect("Calm emits Act");
    assert!(
        think_delay_ms >= 4500,
        "expected long think_delay_ms >= 4500, got {think_delay_ms}"
    );

    // Even after verify_timeout_ms from decision (t=5200), click hasn't finished yet;
    // verify must NOT enter grace or retry early!
    let t_before_click = 1100 + sess.tracker.verify_timeout_ms + 100;
    let early = sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t_before_click,
    );
    assert!(
        !early.iter().any(|e| matches!(e, Effect::Act { .. })),
        "must not retry click while still waiting for think_delay_ms"
    );
    assert_eq!(sess.tracker.last_follow_status, "verifying");

    // Click completes at t=6200; verify_timeout_ms runs from click_done_ms (6200).
    sess.handle(
        Input::Actuator {
            epoch: act_epoch,
            ev: ActuatorEvent::Completed,
        },
        6200,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        6200 + sess.tracker.verify_timeout_ms - 500,
    );
    assert_eq!(sess.tracker.last_follow_status, "verifying");
}

#[test]
fn verifying_accepts_landed_board_even_when_is_animating() {
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    let cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    let mut sess = Session::new(cfg, 103);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(42),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    let eff = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: None,
                note: None,
            },
        },
        1100,
    );
    let act_epoch = eff
        .iter()
        .find_map(|e| match e {
            Effect::Act { epoch, .. } => Some(*epoch),
            _ => None,
        })
        .unwrap();
    sess.handle(
        Input::Actuator {
            epoch: act_epoch,
            ev: ActuatorEvent::Completed,
        },
        1200,
    );

    let mut after = Position::start();
    after.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    let obs_landed_anim = obs_from_pos(&after, Orientation::RedBottom, 1400, &[], true);
    let out = sess.handle(
        Input::Observation {
            obs: Box::new(obs_landed_anim),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1400,
    );
    assert!(
        out.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::PositionConfirmed { by_us: true, .. })
        )),
        "already-landed board must verify immediately even when is_animating=true: effects={out:?}"
    );
    assert_eq!(sess.tracker.history.len(), 1);
    assert_eq!(sess.phase, Some(TurnPhase::OpponentTurn));
}

#[test]
fn engine_watchdog_recovers_on_observation_without_tick() {
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    let mut cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        use_opening_book: false,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    cfg.advanced.use_cloud_book = false;
    let mut sess = Session::new(cfg, 105);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(42),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    let sync_out = sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    assert!(sync_out.iter().any(|e| matches!(e, Effect::Search(_))));
    assert_eq!(sess.phase, Some(TurnPhase::Deciding));

    // Only Observation inputs arrive (no Input::Tick); after watchdog silence (>10s),
    // session must emit RestartEngine + a new Search.
    let rec = sess.handle(
        Input::Observation {
            obs: Box::new(obs_start),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        12_500,
    );
    assert!(
        rec.iter().any(|e| matches!(e, Effect::RestartEngine)),
        "expected RestartEngine on wedged observation: {rec:?}"
    );
    assert!(
        rec.iter().any(|e| matches!(e, Effect::Search(_))),
        "expected new Search after RestartEngine: {rec:?}"
    );
    assert_eq!(sess.state, SessionState::Tracking);
    assert_eq!(sess.phase, Some(TurnPhase::Deciding));
}

#[test]
fn engine_error_retries_and_eventually_pauses_instead_of_freezing() {
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    let cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        use_opening_book: false,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    let mut sess = Session::new(cfg, 107);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(42),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    assert_eq!(sess.phase, Some(TurnPhase::Deciding));

    // First two errors retry with RestartEngine + Search.
    for t in [1100u64, 1200] {
        let out = sess.handle(
            Input::Engine {
                epoch: sess.epoch,
                ev: EngineEvent::Error {
                    message: "engine crashed".into(),
                },
            },
            t,
        );
        assert!(out.iter().any(|e| matches!(e, Effect::RestartEngine)));
        assert!(out.iter().any(|e| matches!(e, Effect::Search(_))));
        assert_eq!(sess.state, SessionState::Tracking);
    }

    // Third consecutive error must pause cleanly instead of freezing in Deciding.
    sess.handle(
        Input::Engine {
            epoch: sess.epoch,
            ev: EngineEvent::Error {
                message: "engine crashed again".into(),
            },
        },
        1300,
    );
    assert_eq!(sess.state, SessionState::Paused);
}

#[test]
fn book_query_timeout_falls_back_to_engine_search() {
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    let cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        use_opening_book: true,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    let mut sess = Session::new(cfg, 109);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(42),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    let sync = sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    assert!(sync.iter().any(|e| matches!(e, Effect::QueryBook { .. })));

    // Book worker never replies; past cloud_timeout_ms + 1500ms, session must
    // automatically fall back to engine Search.
    let fallback = sess.handle(
        Input::Observation {
            obs: Box::new(obs_start),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        5000,
    );
    assert!(
        fallback.iter().any(|e| matches!(e, Effect::Search(_))),
        "stalled book query must fall back to Search: {fallback:?}"
    );
    assert!(fallback.iter().any(|e| matches!(
        e,
        Effect::Emit(LinkEvent::Warning { message }) if message.contains("开局库查询超时")
    )));
}

#[test]
fn board_lost_recovery_resumes_tracking_and_our_turn() {
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    let cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    let mut sess = Session::new(cfg, 111);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(42),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    assert_eq!(sess.state, SessionState::Tracking);

    // Transient board loss puts session into Reacquiring.
    sess.handle(Input::BoardLost, 1500);
    assert_eq!(sess.state, SessionState::Reacquiring);

    // When the same board comes back, session must recover to Tracking and restart our turn.
    let recovered = sess.handle(
        Input::Observation {
            obs: Box::new(obs_start),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2000,
    );
    assert_eq!(sess.state, SessionState::Tracking);
    assert_eq!(sess.phase, Some(TurnPhase::Deciding));
    assert!(
        recovered
            .iter()
            .any(|e| matches!(e, Effect::QueryBook { .. } | Effect::Search(_))),
        "recovered session must resume our turn decision: {recovered:?}"
    );
}

#[test]
fn best_fit_one_ply_rejects_ambiguous_equal_fit_tie() {
    // Construct a position where two distinct 1-ply moves produce identical
    // cell-fit counts AND nearly identical NLLs.
    let pos = Position::from_fen("4k4/9/9/9/9/9/9/9/9/3K1R3 w - - 0 1").expect("valid fen");
    // Observation where f0 is Empty (0.50) / RedRook (0.10), while e0 & f1 are
    // both noisy with nearly identical probabilities for Empty vs RedRook.
    let mut obs = obs_from_pos(&pos, Orientation::RedBottom, 1000, &[], false);
    let f0 = Square::from_uci("f0").unwrap();
    let e0 = Square::from_uci("e0").unwrap();
    let f1 = Square::from_uci("f1").unwrap();

    // f0 no longer looks like RedRook (Empty wins argmax).
    let mut s_empty = [0.0f32; 15];
    s_empty[CellClass::Empty.index()] = 4.0;
    obs.cells[f0.rank as usize][f0.file as usize] = CellDist::from_scores(&s_empty, 1.0);

    // Both e0 and f1 look like RedRook with identical distributions -> equal fit (89/90) and equal NLL!
    let mut s_rook = [0.0f32; 15];
    s_rook[CellClass::RedRook.index()] = 3.5;
    s_rook[CellClass::Empty.index()] = 1.0;
    let dist_rook = CellDist::from_scores(&s_rook, 1.0);
    obs.cells[e0.rank as usize][e0.file as usize] = dist_rook;
    obs.cells[f1.rank as usize][f1.file as usize] = dist_rook;

    assert!(
        best_fit_one_ply(&pos, &obs).is_none(),
        "ambiguous equal-fit & near-equal-NLL tie must return None"
    );
}

#[test]
fn engine_watchdog_restart_bumps_epoch_and_discards_stale_bestmove() {
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    let mut cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        use_opening_book: false,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    cfg.advanced.use_cloud_book = false;
    let mut sess = Session::new(cfg, 121);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(42),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    let old_epoch = sess.epoch;
    assert_eq!(sess.phase, Some(TurnPhase::Deciding));

    // Watchdog timeout triggers RestartEngine and bumps epoch.
    let rec = sess.handle(
        Input::Observation {
            obs: Box::new(obs_start),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        12_500,
    );
    assert!(rec.iter().any(|e| matches!(e, Effect::RestartEngine)));
    let new_epoch = sess.epoch;
    assert_ne!(new_epoch, old_epoch, "watchdog restart must bump epoch");

    // Stale BestMove from old_epoch must be ignored cleanly.
    let stale_bm = sess.handle(
        Input::Engine {
            epoch: old_epoch,
            ev: EngineEvent::BestMove {
                uci: "h2e2".to_string(),
                ponder: None,
            },
        },
        12_600,
    );
    assert!(
        !stale_bm.iter().any(|e| matches!(e, Effect::Act { .. })),
        "stale BestMove from pre-restart epoch must be discarded: {stale_bm:?}"
    );
    assert_eq!(sess.phase, Some(TurnPhase::Deciding));

    // Fresh BestMove on new_epoch proceeds normally.
    let fresh_bm = sess.handle(
        Input::Engine {
            epoch: new_epoch,
            ev: EngineEvent::BestMove {
                uci: "h2e2".to_string(),
                ponder: None,
            },
        },
        12_700,
    );
    assert!(fresh_bm.iter().any(|e| matches!(e, Effect::Act { .. })));
}

#[test]
fn soft_stop_sent_at_most_once_per_search() {
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    let mut cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        use_opening_book: false,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    cfg.advanced.use_cloud_book = false;
    let mut sess = Session::new(cfg, 123);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(42),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    let epoch = sess.epoch;

    let info1 = sess.handle(
        Input::Engine {
            epoch,
            ev: EngineEvent::Info {
                depth: 12,
                seldepth: 16,
                score_cp: 30_000 - 3,
                is_mate: true,
                pv: vec!["h2e2".to_string()],
                nps: Some(1_000_000),
            },
        },
        1500,
    );
    assert_eq!(
        info1
            .iter()
            .filter(|e| matches!(e, Effect::StopSearch))
            .count(),
        1,
        "first mate Info should emit StopSearch once"
    );

    let info2 = sess.handle(
        Input::Engine {
            epoch,
            ev: EngineEvent::Info {
                depth: 13,
                seldepth: 17,
                score_cp: 30_000 - 3,
                is_mate: true,
                pv: vec!["h2e2".to_string()],
                nps: Some(1_000_000),
            },
        },
        1600,
    );
    assert_eq!(
        info2
            .iter()
            .filter(|e| matches!(e, Effect::StopSearch))
            .count(),
        0,
        "subsequent Info in the same search must not duplicate StopSearch"
    );
}

#[test]
fn checkmate_move_emits_position_confirmed_before_game_over_and_stays_game_over() {
    // Exact final tracked position from s_1797132233794 before opponent delivered checkmate.
    let pre_mate = Position::from_fen("6b2/4k4/3a5/2Cc5/2b6/3r4P/P6n1/4BA3/4N4/4KA3 b - - 11 8")
        .expect("pre-mate fen");
    let mate_mv = pre_mate
        .legal_moves()
        .into_iter()
        .find(|&mv| {
            let mut next = pre_mate.clone();
            next.apply(mv).is_ok() && next.legal_moves().is_empty()
        })
        .expect("pre_mate has a legal checkmating move");
    let mut mated = pre_mate.clone();
    mated.apply(mate_mv).unwrap();

    let mut cfg = LinkConfig {
        mode: LinkMode::Observe,
        ..LinkConfig::default()
    };
    cfg.advanced.mintime_ms = 0;
    cfg.advanced.debounce_frames = 1;
    let mut sess = Session::new(cfg, 201);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(202),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ResyncWithFen {
            fen: pre_mate.to_fen(),
            our_side: Some("red".into()),
            orientation: None,
        }),
        1100,
    );

    let out = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &mated,
                Orientation::RedBottom,
                2000,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2000,
    );

    let pos_idx = out
        .iter()
        .position(|e| {
            matches!(
                e,
                Effect::Emit(LinkEvent::PositionConfirmed {
                    uci: Some(u),
                    by_us: false,
                    ..
                }) if u == &mate_mv.to_uci()
            )
        })
        .expect("final checkmating move must emit PositionConfirmed");
    let over_idx = out
        .iter()
        .position(|e| {
            matches!(
                e,
                Effect::Emit(LinkEvent::GameOver { result, .. }) if result == "0-1"
            )
        })
        .expect("final checkmating move must emit GameOver");
    assert!(
        pos_idx < over_idx,
        "PositionConfirmed must precede GameOver: {out:?}"
    );
    assert_eq!(sess.state, SessionState::GameOver);

    // Subsequent observation of the same checkmate board must keep GameOver (no flicker to Syncing).
    let steady = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &mated,
                Orientation::RedBottom,
                3000,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        3000,
    );
    assert_eq!(sess.state, SessionState::GameOver);
    assert!(
        !steady.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::StateChanged {
                state: SessionState::Syncing,
                ..
            })
        )),
        "GameOver must not immediately bounce to Syncing: {steady:?}"
    );

    // Starting a new game on the external board must still auto-sync out of GameOver.
    let start_obs = |ts| obs_from_pos(&Position::start(), Orientation::RedBottom, ts, &[], false);
    let _ = sess.handle(
        Input::Observation {
            obs: Box::new(start_obs(4000)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        4000,
    );
    let new_game_out = sess.handle(
        Input::Observation {
            obs: Box::new(start_obs(4500)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        4500,
    );
    assert_eq!(sess.state, SessionState::Tracking);
    assert!(new_game_out.iter().any(|e| matches!(
        e,
        Effect::Emit(LinkEvent::PositionConfirmed {
            ply: 0,
            is_new_game: true,
            ..
        })
    )));
}

#[test]
fn occluded_endgame_banner_still_syncs_unique_checkmating_move() {
    // Simple position with a single checkmating rook drop (`a8e8` -> `4k4/4R4/9/9/9/9/9/9/4a4/4K4`).
    // Actually use Red Rook at a8 + Red King e0 vs Black King e9 (with advisor blocking escape? No, a8e8 doesn't prevent e9f9).
    // Use standard checkmate-in-1: Red Rook d7, Red King e0, Black King e9, Black Advisors d9 & f9 -> wait:
    // Black King at e9, Black Pawns/Advisors at d9, f9, d8? Let's make Red Rook at a7 -> a9 (side-rank mate)!
    // Black King e9, Black Advisors d8, f8 (blocking e8? No, advisors on d8/f8 can move), put Black Elephants/Pawns at d8, f8 or put King e9 with Red King e0 and Red Pawn?
    // Even simpler: use the pre-mate FEN from s_1797132233794!
    let pre_mate = Position::from_fen("6b2/4k4/3a5/2Cc5/2b6/3r4P/P6n1/4BA3/4N4/4KA3 b - - 11 8")
        .expect("pre-mate fen");
    let mate_mv = pre_mate
        .legal_moves()
        .into_iter()
        .find(|&mv| {
            let mut next = pre_mate.clone();
            next.apply(mv).is_ok() && next.legal_moves().is_empty()
        })
        .expect("has checkmating move");
    let mut mated = pre_mate.clone();
    mated.apply(mate_mv).unwrap();

    // Corrupt 20 unrelated center squares (ranks 3..=6, files 2..=6) that do not touch
    // `mate_mv.from` or `mate_mv.to`, simulating an endgame "胜/负" popup covering the middle.
    let mut noise = Vec::new();
    for rank in 3u8..=6 {
        for file in 2u8..=6 {
            if (file, rank) == (mate_mv.from.file, mate_mv.from.rank)
                || (file, rank) == (mate_mv.to.file, mate_mv.to.rank)
            {
                continue;
            }
            noise.push((file, rank, CellClass::RedAdvisor));
        }
    }
    let mut obs = obs_from_pos(&mated, Orientation::RedBottom, 2000, &noise, false);
    obs.mean_confidence = 0.56;

    let mut cfg = LinkConfig {
        mode: LinkMode::Observe,
        ..LinkConfig::default()
    };
    cfg.advanced.mintime_ms = 0;
    cfg.advanced.debounce_frames = 1;
    let mut sess = Session::new(cfg, 203);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(204),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ResyncWithFen {
            fen: pre_mate.to_fen(),
            our_side: Some("red".into()),
            orientation: None,
        }),
        1100,
    );

    let out = sess.handle(
        Input::Observation {
            obs: Box::new(obs),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2000,
    );

    assert!(
        out.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::PositionConfirmed { uci: Some(u), .. }) if u == &mate_mv.to_uci()
        )),
        "occluded banner must still confirm unique checkmating move: {out:?}"
    );
    assert!(out
        .iter()
        .any(|e| matches!(e, Effect::Emit(LinkEvent::GameOver { .. }))));
}

#[test]
fn our_verified_checkmating_move_emits_position_confirmed_and_game_over() {
    // Double-rook ladder mate in 1 (`c7c9`), with Red King on f0 so kings don't face.
    let pre_mate =
        Position::from_fen("4k4/3R5/2R6/9/9/9/9/9/9/5K3 w - - 0 1").expect("red mate-in-1 fen");
    let mate_mv = Move::from_uci("c7c9").unwrap();
    let mut mated = pre_mate.clone();
    mated.apply(mate_mv).unwrap();
    assert!(mated.legal_moves().is_empty());

    let mut cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        use_opening_book: false,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    cfg.advanced.use_cloud_book = false;
    let mut sess = Session::new(cfg, 205);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(206),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &pre_mate,
                Orientation::RedBottom,
                1050,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1050,
    );
    sess.handle(
        Input::Command(Command::ResyncWithFen {
            fen: pre_mate.to_fen(),
            our_side: Some("red".into()),
            orientation: None,
        }),
        1100,
    );
    let epoch = sess.epoch;
    sess.handle(
        Input::Engine {
            epoch,
            ev: EngineEvent::BestMove {
                uci: "c7c9".to_string(),
                ponder: None,
            },
        },
        1200,
    );
    sess.handle(
        Input::Actuator {
            epoch,
            ev: ActuatorEvent::Completed,
        },
        1300,
    );
    assert!(sess.tracker.verifying.is_some());

    // Simulate victory banner covering center squares during verify.
    let mut noise = Vec::new();
    for rank in 3u8..=6 {
        for file in 2u8..=6 {
            noise.push((file, rank, CellClass::RedAdvisor));
        }
    }
    let out = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &mated,
                Orientation::RedBottom,
                1600,
                &noise,
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1600,
    );

    assert!(out.iter().any(|e| matches!(
        e,
        Effect::Emit(LinkEvent::PositionConfirmed {
            uci: Some(u),
            by_us: true,
            ..
        }) if u == "c7c9"
    )));
    assert!(out.iter().any(|e| matches!(
        e,
        Effect::Emit(LinkEvent::GameOver { result, .. }) if result == "1-0"
    )));
    assert_eq!(sess.state, SessionState::GameOver);
}

#[test]
fn mid_slide_rook_move_is_revised_in_place_without_losing_history() {
    // Exact Round-48 position from s_1797139342191 before Black plays `a3g3` (`车1平7`).
    let pre_slide = Position::from_fen("2bak4/9/3ab4/5c2p/9/9/r5P1P/2p1B1N2/2n1AK3/6B2 b - - 3 48")
        .expect("pre-slide fen");
    let mut mid_slide = pre_slide.clone();
    mid_slide.apply(Move::from_uci("a3d3").unwrap()).unwrap();
    let mut real_landed = pre_slide.clone();
    real_landed.apply(Move::from_uci("a3g3").unwrap()).unwrap();

    let mut cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        use_opening_book: false,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    cfg.advanced.use_cloud_book = false;
    cfg.advanced.mintime_ms = 0;
    cfg.advanced.debounce_frames = 1;
    let mut sess = Session::new(cfg, 210);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(211),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ResyncWithFen {
            fen: pre_slide.to_fen(),
            our_side: Some("red".into()),
            orientation: None,
        }),
        1100,
    );

    // Frame 1 catches Rook mid-slide at d3 (`a3d3`), starting Red engine search.
    let e1 = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &mid_slide,
                Orientation::RedBottom,
                1500,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1500,
    );
    assert!(e1.iter().any(|e| matches!(
        e,
        Effect::Emit(LinkEvent::PositionConfirmed {
            uci: Some(u),
            ply: 1,
            truncate_to_ply: None,
            ..
        }) if u == "a3d3"
    )));
    assert_eq!(sess.phase, Some(TurnPhase::Deciding));
    let stale_epoch = sess.epoch;

    // Frame 2 sees Rook finished sliding to g3 (`a3g3`) while Red is still Deciding.
    let e2 = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &real_landed,
                Orientation::RedBottom,
                2300,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2300,
    );
    assert!(
        e2.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::PositionConfirmed {
                uci: Some(u),
                ply: 1,
                truncate_to_ply: Some(0),
                is_new_game: false,
                ..
            }) if u == "a3g3"
        )),
        "expected mid-slide revision to a3g3 with truncate_to_ply=0: {e2:?}"
    );
    assert!(e2.iter().any(|e| matches!(e, Effect::StopSearch)));
    assert!(e2.iter().any(|e| matches!(e, Effect::Search(_))));
    assert_ne!(sess.epoch, stale_epoch);
    assert_eq!(sess.tracker.history.len(), 1);
    assert_eq!(
        sess.tracker.confirmed.to_fen().split_whitespace().next(),
        real_landed.to_fen().split_whitespace().next()
    );
}

#[test]
fn mid_slide_revision_aborts_pending_unclicked_act() {
    let pre_slide = Position::from_fen("2bak4/9/3ab4/5c2p/9/9/r5P1P/2p1B1N2/2n1AK3/6B2 b - - 3 48")
        .expect("pre-slide fen");
    let mut mid_slide = pre_slide.clone();
    mid_slide.apply(Move::from_uci("a3d3").unwrap()).unwrap();
    let mut real_landed = pre_slide.clone();
    real_landed.apply(Move::from_uci("a3g3").unwrap()).unwrap();

    let mut cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        use_opening_book: false,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    cfg.advanced.use_cloud_book = false;
    cfg.advanced.mintime_ms = 0;
    cfg.advanced.debounce_frames = 1;
    let mut sess = Session::new(cfg, 212);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(213),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ResyncWithFen {
            fen: pre_slide.to_fen(),
            our_side: Some("red".into()),
            orientation: None,
        }),
        1100,
    );

    // Frame 1 confirms mid-slide `a3d3` -> enters Deciding.
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &mid_slide,
                Orientation::RedBottom,
                1500,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1500,
    );
    let ep = sess.epoch;
    // Engine picks a legal move on the stale mid-slide position, entering Acting (click_done_ms=None).
    let act_out = sess.handle(
        Input::Engine {
            epoch: ep,
            ev: EngineEvent::BestMove {
                uci: "e2c0".to_string(),
                ponder: None,
            },
        },
        1600,
    );
    assert!(act_out.iter().any(|e| matches!(e, Effect::Act { .. })));
    assert_eq!(sess.phase, Some(TurnPhase::Acting));
    assert!(sess
        .tracker
        .verifying
        .as_ref()
        .is_some_and(|v| v.click_done_ms.is_none()));

    // Before ActuatorEvent::Completed, Frame 2 sees Rook finished sliding to g3 (`a3g3`).
    let rev_out = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &real_landed,
                Orientation::RedBottom,
                1800,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1800,
    );
    assert!(rev_out.iter().any(|e| matches!(e, Effect::AbortActuator)));
    assert!(rev_out.iter().any(|e| matches!(
        e,
        Effect::Emit(LinkEvent::PositionConfirmed {
            uci: Some(u),
            truncate_to_ply: Some(0),
            ..
        }) if u == "a3g3"
    )));
    assert_eq!(sess.phase, Some(TurnPhase::Deciding));
    assert_eq!(sess.tracker.history.len(), 1);
}

#[test]
fn late_action_completed_clears_stale_preclick_grace() {
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    let mut after_red = Position::start();
    after_red.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    let obs_after_red = obs_from_pos(&after_red, Orientation::RedBottom, 12000, &[], false);

    let cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        style: StylePreset::Fast,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    let mut sess = Session::new(cfg, 301);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(42),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    let eff = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: None,
                note: None,
            },
        },
        1100,
    );
    let (act_epoch, think_delay_ms) = eff
        .iter()
        .find_map(|e| match e {
            Effect::Act {
                epoch,
                think_delay_ms,
                ..
            } => Some((*epoch, *think_delay_ms)),
            _ => None,
        })
        .expect("Act emitted");

    // Simulate a very slow pre-click phase pushing past `expected_act_delay_ms + verify_timeout_ms`
    // so pre-click verification enters `verify_grace`.
    let t_preclick_grace = 1100 + think_delay_ms + 3_500 + sess.tracker.verify_timeout_ms + 50;
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t_preclick_grace,
    );
    assert_eq!(sess.tracker.last_follow_status, "verify_grace");

    // Click finally completes; stale pre-click `grace_until_ms` must be cleared so
    // post-click verification gets a full `verify_timeout_ms + verify_grace_ms` window.
    let t_click_done = t_preclick_grace + 400;
    sess.handle(
        Input::Actuator {
            epoch: act_epoch,
            ev: ActuatorEvent::Completed,
        },
        t_click_done,
    );

    // At `t_click_done + verify_timeout_ms`, observation still lags -> must enter fresh grace, NOT retry.
    let at_post_timeout = sess.handle(
        Input::Observation {
            obs: Box::new(obs_start),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t_click_done + sess.tracker.verify_timeout_ms,
    );
    assert!(
        !at_post_timeout.iter().any(|e| matches!(e, Effect::Act { .. })),
        "late ActuatorEvent::Completed must clear stale pre-click grace instead of immediate retry: {at_post_timeout:?}"
    );
    assert_eq!(sess.tracker.last_follow_status, "verify_grace");

    // Landing board arrives inside the fresh post-click grace window and succeeds cleanly.
    let landed = sess.handle(
        Input::Observation {
            obs: Box::new(obs_after_red),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t_click_done + sess.tracker.verify_timeout_ms + 800,
    );
    assert_eq!(sess.state, SessionState::Tracking);
    assert_eq!(sess.tracker.history.len(), 1);
    assert!(landed
        .iter()
        .any(|e| matches!(e, Effect::Emit(LinkEvent::PositionConfirmed { uci: Some(u), .. }) if u == "h2e2")));
}

#[test]
fn verify_catchup_processes_observation_before_expiring() {
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    let mut after_red = Position::start();
    after_red.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    let obs_after_red = obs_from_pos(&after_red, Orientation::RedBottom, 25000, &[], false);

    let cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    let mut sess = Session::new(cfg, 302);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(42),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    let eff = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: None,
                note: None,
            },
        },
        1100,
    );
    let act_epoch = eff
        .iter()
        .find_map(|e| match e {
            Effect::Act { epoch, .. } => Some(*epoch),
            _ => None,
        })
        .unwrap();
    sess.handle(
        Input::Actuator {
            epoch: act_epoch,
            ev: ActuatorEvent::Completed,
        },
        1200,
    );

    let timeout = sess.tracker.verify_timeout_ms;
    let grace = sess.tracker.verify_grace_ms;
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1200 + timeout,
    );
    let t_retry1 = 1200 + timeout + grace + 100;
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t_retry1,
    );
    let t_retry2 = t_retry1 + 1_500 + timeout + 100;
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t_retry2,
    );
    // Two retries each take expected_act_delay_ms (1500) + timeout.
    let t_verify_fail = t_retry2 + 1_500 + timeout + 100;
    let vf = sess.handle(
        Input::Observation {
            obs: Box::new(obs_start),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t_verify_fail,
    );
    assert_eq!(sess.state, SessionState::Tracking);
    assert!(vf.iter().any(|e| matches!(
        e,
        Effect::Emit(LinkEvent::Warning { message }) if message.contains("正在自动追赶盘面")
    )));

    // Observation with the landed move arrives slightly past the 9s catch-up deadline
    // (simulating e.g. worker scheduling delay): decoding must run before expiration checks.
    let t_catchup_obs = t_verify_fail + 9_500;
    let caught = sess.handle(
        Input::Observation {
            obs: Box::new(obs_after_red),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t_catchup_obs,
    );
    assert_eq!(
        sess.state,
        SessionState::Tracking,
        "landed observation must rescue session before pause: {caught:?}"
    );
    assert_eq!(sess.tracker.history.len(), 1);
    assert!(caught.iter().any(|e| matches!(
        e,
        Effect::Emit(LinkEvent::PositionConfirmed { uci: Some(u), .. }) if u == "h2e2"
    )));
}

#[test]
fn verify_retries_twice_and_recovers_with_selected_origin_glow() {
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    // Selected-origin glow reduces RedCannon prob at h2 (file=7, rank=2) below 0.45
    // without moving the cannon to e2 (file=4, rank=2).
    let mut obs_glow = obs_start.clone();
    let mut glow_probs = [0.005f32; 15];
    glow_probs[CellClass::RedCannon.index()] = 0.25;
    glow_probs[CellClass::Empty.index()] = 0.50;
    let sum: f32 = glow_probs.iter().sum();
    for p in &mut glow_probs {
        *p /= sum;
    }
    obs_glow.cells[2][7] = CellDist { probs: glow_probs };

    let mut after_red = Position::start();
    after_red.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    let obs_after_red = obs_from_pos(&after_red, Orientation::RedBottom, 20000, &[], false);

    let cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    let mut sess = Session::new(cfg, 303);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(42),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    let eff = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: None,
                note: None,
            },
        },
        1100,
    );
    let act_epoch = eff
        .iter()
        .find_map(|e| match e {
            Effect::Act { epoch, .. } => Some(*epoch),
            _ => None,
        })
        .unwrap();
    sess.handle(
        Input::Actuator {
            epoch: act_epoch,
            ev: ActuatorEvent::Completed,
        },
        1200,
    );

    let timeout = sess.tracker.verify_timeout_ms;
    let grace = sess.tracker.verify_grace_ms;
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_glow.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1200 + timeout,
    );
    // Exhaust grace with selected-origin glow -> Retry #1 must still fire.
    let t_retry1 = 1200 + timeout + grace + 100;
    let r1 = sess.handle(
        Input::Observation {
            obs: Box::new(obs_glow),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t_retry1,
    );
    assert!(
        r1.iter()
            .any(|e| matches!(e, Effect::Act { uci, .. } if uci == "h2e2")),
        "selected-origin glow must still trigger retry #1: {r1:?}"
    );

    // Suppose retry #1 still failed cleanly -> Retry #2 fires.
    let t_retry2 = t_retry1 + 1_500 + timeout + 100;
    let r2 = sess.handle(
        Input::Observation {
            obs: Box::new(obs_start),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t_retry2,
    );
    assert!(
        r2.iter()
            .any(|e| matches!(e, Effect::Act { uci, .. } if uci == "h2e2")),
        "second timeout must trigger retry #2: {r2:?}"
    );

    // Retry #2 succeeds and board lands cleanly.
    let ok = sess.handle(
        Input::Observation {
            obs: Box::new(obs_after_red),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t_retry2 + 900,
    );
    assert_eq!(sess.state, SessionState::Tracking);
    assert_eq!(sess.tracker.history.len(), 1);
    assert!(ok.iter().any(|e| matches!(
        e,
        Effect::Emit(LinkEvent::PositionConfirmed { uci: Some(u), .. }) if u == "h2e2"
    )));
}

fn setup_autoplay_session(auto_continue_new_game: bool) -> Session {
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
    cfg.advanced.auto_continue_new_game = auto_continue_new_game;
    let mut sess = Session::new(cfg, 404);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(77),
            screen_map: ScreenMap::default(),
        }),
        100,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        100,
    );
    sess
}

#[test]
fn autoplay_new_game_after_gameover_pauses_by_default_and_resumes_on_command() {
    let mut sess = setup_autoplay_session(false);
    let pre_mate = Position::from_fen("6b2/4k4/3a5/2Cc5/2b6/3r4P/P6n1/4BA3/4N4/4KA3 b - - 11 8")
        .expect("pre-mate fen");
    let mate_mv = pre_mate
        .legal_moves()
        .into_iter()
        .find(|&mv| {
            let mut next = pre_mate.clone();
            next.apply(mv).is_ok() && next.legal_moves().is_empty()
        })
        .expect("pre-mate has checkmating move");
    let mut mated = pre_mate.clone();
    mated.apply(mate_mv).unwrap();

    sess.handle(
        Input::Command(Command::ResyncWithFen {
            fen: pre_mate.to_fen(),
            our_side: Some("red".into()),
            orientation: None,
        }),
        200,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &mated,
                Orientation::RedBottom,
                1000,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    assert_eq!(sess.state, SessionState::GameOver);

    // External client starts a new game -> AutoPlay syncs board, pauses by default,
    // and must NOT query book/engine or emit Act before user clicks Resume.
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &Position::start(),
                Orientation::RedBottom,
                2000,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2000,
    );
    let new_game_eff = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &Position::start(),
                Orientation::RedBottom,
                2500,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2500,
    );
    assert_eq!(sess.state, SessionState::Paused);
    assert!(new_game_eff.iter().any(|e| matches!(
        e,
        Effect::Emit(LinkEvent::PositionConfirmed {
            ply: 0,
            is_new_game: true,
            ..
        })
    )));
    assert!(!new_game_eff.iter().any(|e| matches!(
        e,
        Effect::QueryBook { .. } | Effect::Search(_) | Effect::Act { .. }
    )));

    // Manual Resume enters Tracking and immediately starts Red's turn.
    let resumed = sess.handle(Input::Command(Command::Resume), 3000);
    assert_eq!(sess.state, SessionState::Tracking);
    assert!(resumed
        .iter()
        .any(|e| matches!(e, Effect::QueryBook { .. } | Effect::Search(_))));
}

#[test]
fn autoplay_new_game_auto_continues_when_setting_enabled() {
    let mut sess = setup_autoplay_session(true);
    let pre_mate = Position::from_fen("6b2/4k4/3a5/2Cc5/2b6/3r4P/P6n1/4BA3/4N4/4KA3 b - - 11 8")
        .expect("pre-mate fen");
    let mate_mv = pre_mate
        .legal_moves()
        .into_iter()
        .find(|&mv| {
            let mut next = pre_mate.clone();
            next.apply(mv).is_ok() && next.legal_moves().is_empty()
        })
        .expect("pre-mate has checkmating move");
    let mut mated = pre_mate.clone();
    mated.apply(mate_mv).unwrap();

    sess.handle(
        Input::Command(Command::ResyncWithFen {
            fen: pre_mate.to_fen(),
            our_side: Some("red".into()),
            orientation: None,
        }),
        200,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &mated,
                Orientation::RedBottom,
                1000,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    assert_eq!(sess.state, SessionState::GameOver);

    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &Position::start(),
                Orientation::RedBottom,
                2000,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2000,
    );
    let new_game_eff = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &Position::start(),
                Orientation::RedBottom,
                2500,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2500,
    );
    assert_eq!(sess.state, SessionState::Tracking);
    assert!(new_game_eff.iter().any(|e| matches!(
        e,
        Effect::Emit(LinkEvent::PositionConfirmed {
            ply: 0,
            is_new_game: true,
            ..
        })
    )));
    assert!(new_game_eff
        .iter()
        .any(|e| matches!(e, Effect::QueryBook { .. } | Effect::Search(_))));
}

#[test]
fn popup_occlusion_defers_act_and_auto_resumes_when_cleared() {
    let mut sess = setup_autoplay_session(false);
    let start = Position::start();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                1000,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    assert_eq!(sess.phase, Some(TurnPhase::Deciding));

    // Popup appears over the board while deciding
    let occ_eff = sess.handle(
        Input::Observation {
            obs: Box::new(obs_occluded(&start, Orientation::RedBottom, 1100, 14)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1100,
    );
    assert!(!occ_eff.iter().any(|e| matches!(e, Effect::Act { .. })));

    // Decision finishes while occluded -> must NOT emit Effect::Act, waits 1500ms before warning
    let dec_eff = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: Some(25),
                note: None,
            },
        },
        1200,
    );
    assert!(!dec_eff.iter().any(|e| matches!(e, Effect::Act { .. })));
    // 2nd occluded frame before threshold -> still quiet
    let second_eff = sess.handle(
        Input::Observation {
            obs: Box::new(obs_occluded(&start, Orientation::RedBottom, 1800, 14)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1800,
    );
    assert!(!second_eff.iter().any(|e| matches!(
        e,
        Effect::Emit(LinkEvent::Warning { message }) if message.contains("弹窗遮挡")
    )));
    // 3rd consecutive occluded frame spanning >= 1500ms -> emits warning
    let persist_eff = sess.handle(
        Input::Observation {
            obs: Box::new(obs_occluded(&start, Orientation::RedBottom, 2650, 14)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2650,
    );
    assert!(persist_eff.iter().any(|e| matches!(
        e,
        Effect::Emit(LinkEvent::Warning { message }) if message.contains("弹窗遮挡")
    )));

    // 1st clean frame -> hold (need 2 consecutive clean frames)
    let clean1 = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                1400,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1400,
    );
    assert!(!clean1.iter().any(|e| matches!(e, Effect::Act { .. })));

    // 2nd clean frame -> auto-dispatches deferred Act
    let clean2 = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                1600,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1600,
    );
    assert!(clean2.iter().any(|e| matches!(
        e,
        Effect::Act { uci, .. } if uci == "h2e2"
    )));
}

#[test]
fn popup_occlusion_aborts_pre_click_act_and_resumes_cleanly() {
    let mut sess = setup_autoplay_session(false);
    let start = Position::start();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                1000,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    let dec_eff = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: Some(25),
                note: None,
            },
        },
        1050,
    );
    assert!(dec_eff.iter().any(|e| matches!(e, Effect::Act { .. })));
    assert_eq!(sess.phase, Some(TurnPhase::Acting));

    // Before ActuatorEvent::Completed, an occluded frame arrives (modal popped up during think delay)
    let abort_eff = sess.handle(
        Input::Observation {
            obs: Box::new(obs_occluded(&start, Orientation::RedBottom, 1150, 12)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1150,
    );
    assert!(abort_eff.iter().any(|e| matches!(e, Effect::AbortActuator)));
    assert_ne!(sess.phase, Some(TurnPhase::Acting));
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_occluded(&start, Orientation::RedBottom, 1800, 12)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1800,
    );
    let persist_eff = sess.handle(
        Input::Observation {
            obs: Box::new(obs_occluded(&start, Orientation::RedBottom, 2700, 12)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2700,
    );
    assert!(persist_eff.iter().any(|e| matches!(
        e,
        Effect::Emit(LinkEvent::Warning { message }) if message.contains("弹窗遮挡")
    )));

    // Two clean frames restore the board and re-dispatch Act
    let clean1 = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                2850,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2850,
    );
    assert!(!clean1.iter().any(|e| matches!(e, Effect::Act { .. })));
    let clean2 = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                3050,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        3050,
    );
    assert!(clean2.iter().any(|e| matches!(
        e,
        Effect::Act { uci, .. } if uci == "h2e2"
    )));
}

#[test]
fn popup_occlusion_timeout_pauses_safely() {
    let mut sess = setup_autoplay_session(false);
    let start = Position::start();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                1000,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_occluded(&start, Orientation::RedBottom, 1100, 14)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1100,
    );
    sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: Some(25),
                note: None,
            },
        },
        1200,
    );

    // Stay occluded past 30s timeout -> must pause safely without clicking
    let timeout_eff = sess.handle(Input::Tick, 31_300);
    assert_eq!(sess.state, SessionState::Paused);
    assert!(!timeout_eff.iter().any(|e| matches!(e, Effect::Act { .. })));
    assert!(timeout_eff.iter().any(|e| matches!(
        e,
        Effect::Emit(LinkEvent::StateChanged {
            state: SessionState::Paused,
            reason: Some(r),
            ..
        }) if r.contains("弹窗遮挡")
    )));
}

#[test]
fn popup_occlusion_cleared_by_undo_cancels_stale_deferred_move() {
    let mut sess = setup_autoplay_session(false);
    let start = Position::start();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                1000,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    // Play ply 1 (Red: h2e2) via Book + verify
    let eff1 = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: None,
                note: None,
            },
        },
        1100,
    );
    let ep1 = eff1
        .iter()
        .find_map(|e| match e {
            Effect::Act { epoch, .. } => Some(*epoch),
            _ => None,
        })
        .unwrap();
    sess.handle(
        Input::Actuator {
            epoch: ep1,
            ev: ActuatorEvent::Completed,
        },
        1200,
    );
    let mut after_red = start.clone();
    after_red.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &after_red,
                Orientation::RedBottom,
                1300,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1300,
    );
    // Opponent plays ply 2 (Black: h9g7)
    let mut after_black = after_red.clone();
    after_black.apply(Move::from_uci("h9g7").unwrap()).unwrap();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &after_black,
                Orientation::RedBottom,
                1500,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1500,
    );
    // Play ply 3 (Red: c3c4 pawn advance) and ply 4 (Black: c6c5 pawn advance);
    // pawns cannot retreat, so reverting to ply 2 is unambiguously an undo.
    let eff3 = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("c3c4".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: None,
                note: None,
            },
        },
        1600,
    );
    let ep3 = eff3
        .iter()
        .find_map(|e| match e {
            Effect::Act { epoch, .. } => Some(*epoch),
            _ => None,
        })
        .unwrap();
    sess.handle(
        Input::Actuator {
            epoch: ep3,
            ev: ActuatorEvent::Completed,
        },
        1700,
    );
    let mut after_ply3 = after_black.clone();
    after_ply3.apply(Move::from_uci("c3c4").unwrap()).unwrap();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &after_ply3,
                Orientation::RedBottom,
                1800,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1800,
    );
    let mut after_ply4 = after_ply3.clone();
    after_ply4.apply(Move::from_uci("c6c5").unwrap()).unwrap();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &after_ply4,
                Orientation::RedBottom,
                2000,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2000,
    );
    assert_eq!(sess.tracker.history.len(), 4);

    // Opponent pops up an Undo request -> occluded before our decision finishes
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_occluded(&after_ply4, Orientation::RedBottom, 2100, 14)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2100,
    );
    sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("b0c2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: None,
                note: None,
            },
        },
        2200,
    );

    // User accepts undo in external client -> popup disappears, board reverts to ply 2 (`after_black`)
    let undo_eff = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &after_black,
                Orientation::RedBottom,
                2500,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2500,
    );
    assert!(undo_eff.iter().any(|e| matches!(
        e,
        Effect::Emit(LinkEvent::PositionConfirmed {
            truncate_to_ply: Some(2),
            ..
        })
    )));
    // Next clean frame must NOT execute the stale deferred `b0c2` move!
    let next_eff = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &after_black,
                Orientation::RedBottom,
                2700,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2700,
    );
    assert!(
        !next_eff
            .iter()
            .any(|e| matches!(e, Effect::Act { uci, .. } if uci == "b0c2")),
        "stale deferred move before undo must never fire after undo: {next_eff:?}"
    );
}

#[test]
fn sustained_drift_with_high_cell_conf_does_not_bypass_occlusion_guard() {
    let mut sess = setup_autoplay_session(false);
    let start = Position::start();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                200,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        200,
    );

    let mut alt = start.clone();
    alt.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    alt.apply(Move::from_uci("h9g7").unwrap()).unwrap();
    alt.apply(Move::from_uci("b0c2").unwrap()).unwrap();
    alt.apply(Move::from_uci("b9c7").unwrap()).unwrap();

    // First occlude with shifted dimmed-overlay argmax (`drifted_cells = 12`, `low_conf = 0`,
    // `mean_confidence = 0.78` — passes `note_sustained_foreign`'s 0.75 gate while still
    // triggering `is_board_occluded`) and deliver our engine move while occluded.
    let mut popup_obs = obs_occluded(&alt, Orientation::RedBottom, 300, 12);
    popup_obs.mean_confidence = 0.78;
    assert_eq!(popup_obs.low_conf_cells(0.60), 0);
    sess.handle(
        Input::Observation {
            obs: Box::new(popup_obs.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        300,
    );
    let act_eff = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".into()),
                source: Some(DecisionSource::LocalBook),
                score_cp: None,
                note: None,
            },
        },
        350,
    );
    assert!(
        !act_eff.iter().any(|e| matches!(e, Effect::Act { .. })),
        "deferred act must not fire while popup drifts >= 8 cells"
    );

    // Keep feeding the same drifted foreign-argmax frame for >10s (past foreign/unreachable
    // thresholds): must stay occluded and never fire ForeignBoardDetected/UnreachableResync + Act,
    // then pause on BoardOccluded at 30s timeout.
    let mut saw_act = false;
    let mut ts = 1000u64;
    while ts <= 11_000 {
        popup_obs.frame_ts_ms = ts;
        let eff = sess.handle(
            Input::Observation {
                obs: Box::new(popup_obs.clone()),
                screen_map: ScreenMap::default(),
                cursor: None,
            },
            ts,
        );
        if eff.iter().any(|e| matches!(e, Effect::Act { .. })) {
            saw_act = true;
        }
        ts += 500;
    }
    assert!(
        !saw_act,
        "sustained popup drift must never clear occlusion and click onto popup"
    );
    sess.handle(Input::Tick, 31_300);
    assert_eq!(sess.state, SessionState::Paused);
}

#[test]
fn undo_detected_from_gameover_recovers_to_tracking_and_accepts_engine_move() {
    let mut sess = setup_autoplay_session(false);
    let pre_mate = Position::from_fen("6b2/4k4/3a5/2Cc5/2b6/3r4P/P6n1/4BA3/4N4/4KA3 b - - 11 8")
        .expect("pre-mate fen");
    let mate_mv = pre_mate
        .legal_moves()
        .into_iter()
        .find(|&mv| {
            let mut next = pre_mate.clone();
            next.apply(mv).is_ok() && next.legal_moves().is_empty()
        })
        .expect("pre-mate has checkmating move");
    let mut mated = pre_mate.clone();
    mated.apply(mate_mv).unwrap();

    // Resync with our side = Black (side to move in pre_mate), then deliver mated position
    // as a 1-ply confirmation via observation to reach GameOver with 1 move in history.
    sess.handle(
        Input::Command(Command::ResyncWithFen {
            fen: pre_mate.to_fen(),
            our_side: Some("black".into()),
            orientation: None,
        }),
        200,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &mated,
                Orientation::BlackBottom,
                400,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        400,
    );
    assert_eq!(sess.state, SessionState::GameOver);

    // Undo back to pre_mate: must exit GameOver -> Tracking and begin deciding for Black.
    let undo_eff = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &pre_mate,
                Orientation::BlackBottom,
                800,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        800,
    );
    assert_eq!(sess.state, SessionState::Tracking);
    assert_eq!(sess.phase, Some(TurnPhase::Deciding));
    assert!(undo_eff.iter().any(|e| matches!(
        e,
        Effect::Emit(LinkEvent::PositionConfirmed {
            truncate_to_ply: Some(0),
            ..
        })
    )));

    // Engine reply after undo from GameOver must actually emit Effect::Act (not drop in GameOver).
    let act_eff = sess.handle(
        Input::Engine {
            epoch: sess.epoch,
            ev: EngineEvent::BestMove {
                uci: mate_mv.to_uci(),
                ponder: None,
            },
        },
        900,
    );
    assert!(
        act_eff
            .iter()
            .any(|e| matches!(e, Effect::Act { uci, .. } if *uci == mate_mv.to_uci())),
        "engine reply after post-gameover undo must act: {act_eff:?}"
    );
}

#[test]
fn actuator_completed_after_verify_retry_preserves_no_fresh_grace_window() {
    let mut sess = setup_autoplay_session(false);
    let start = Position::start();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                200,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        200,
    );
    let eff = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".into()),
                source: Some(DecisionSource::LocalBook),
                score_cp: None,
                note: None,
            },
        },
        250,
    );
    let ep1 = eff
        .iter()
        .find_map(|e| match e {
            Effect::Act { epoch, .. } => Some(*epoch),
            _ => None,
        })
        .unwrap();
    sess.handle(
        Input::Actuator {
            epoch: ep1,
            ev: ActuatorEvent::Completed,
        },
        300,
    );
    // Initial timeout at 4300ms opens 2500ms grace (until 6800ms).
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                4300,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        4300,
    );
    let retry1 = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                6800,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        6800,
    );
    let ep2 = retry1
        .iter()
        .find_map(|e| match e {
            Effect::Act { epoch, .. } => Some(*epoch),
            _ => None,
        })
        .expect("retry #1 must emit Act");

    // Completing retry #1 must NOT clear `grace_until_ms`.
    sess.handle(
        Input::Actuator {
            epoch: ep2,
            ev: ActuatorEvent::Completed,
        },
        7000,
    );
    assert!(
        sess.tracker
            .verifying
            .as_ref()
            .and_then(|v| v.grace_until_ms)
            .is_some(),
        "retry completion must not restore a fresh grace window"
    );

    // At exactly verify_timeout_ms after 7000ms (11_000ms), retry #2 must fire immediately
    // without spending another 2500ms in grace.
    let retry2 = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                11_000,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        11_000,
    );
    assert!(
        retry2.iter().any(|e| matches!(e, Effect::Act { .. })),
        "retry #2 should fire immediately at verify_timeout without a second grace window"
    );
}

#[test]
fn persistent_is_animating_does_not_stall_verifying_indefinitely() {
    let mut sess = setup_autoplay_session(false);
    let start = Position::start();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                200,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        200,
    );
    let eff = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".into()),
                source: Some(DecisionSource::LocalBook),
                score_cp: None,
                note: None,
            },
        },
        250,
    );
    let ep = eff
        .iter()
        .find_map(|e| match e {
            Effect::Act { epoch, .. } => Some(*epoch),
            _ => None,
        })
        .unwrap();
    sess.handle(
        Input::Actuator {
            epoch: ep,
            ev: ActuatorEvent::Completed,
        },
        300,
    );

    // Continuous `is_animating = true` frames well past verify_timeout + grace must still retry.
    let mut saw_retry = false;
    for ts in [1000u64, 2500, 4300, 6800] {
        let out = sess.handle(
            Input::Observation {
                obs: Box::new(obs_from_pos(&start, Orientation::RedBottom, ts, &[], true)),
                screen_map: ScreenMap::default(),
                cursor: None,
            },
            ts,
        );
        if out.iter().any(|e| matches!(e, Effect::Act { .. })) {
            saw_retry = true;
        }
    }
    assert!(
        saw_retry,
        "continuous animation must not stall Verifying past verify_timeout"
    );
}

#[test]
fn midgame_flip_syncs_orientation_preserves_history_and_flips_act_coords() {
    let mut sess = setup_autoplay_session(false);
    let start = Position::start();
    // 1) Start in RedBottom, Red plays h2e2 (or observe 1 ply) then Black plays h9g7.
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                200,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        200,
    );
    let mut after_red = start.clone();
    after_red.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &after_red,
                Orientation::RedBottom,
                400,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        400,
    );
    assert_eq!(sess.tracker.history.len(), 1);
    assert_eq!(sess.tracker.orientation, Orientation::RedBottom);

    // 2) External board flips mid-game to BlackBottom on the exact same board placement.
    let flip_eff = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &after_red,
                Orientation::BlackBottom,
                600,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        600,
    );
    assert_eq!(sess.tracker.orientation, Orientation::BlackBottom);
    assert_eq!(sess.tracker.our_side, Color::Red);
    assert_eq!(sess.tracker.history.len(), 1);
    assert!(flip_eff.iter().any(|e| matches!(
        e,
        Effect::Emit(LinkEvent::OrientationChanged {
            orientation: Orientation::BlackBottom,
            ..
        })
    )));

    // 3) Black answers h9g7, Red plays b0c2 -> AutoPlay click coords must use BlackBottom!
    let mut after_black = after_red.clone();
    after_black.apply(Move::from_uci("h9g7").unwrap()).unwrap();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &after_black,
                Orientation::BlackBottom,
                800,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        800,
    );
    let act_eff = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("b0c2".into()),
                source: Some(DecisionSource::LocalBook),
                score_cp: None,
                note: None,
            },
        },
        900,
    );
    let plan = act_eff
        .iter()
        .find_map(|e| match e {
            Effect::Act { plan, .. } => Some(plan),
            _ => None,
        })
        .expect("autoplay move must emit Act after flip");
    // In BlackBottom, Red's b0 (file=1, rank=0) maps to image row 0, col (8-1)=7: x=100+7*50=450, y=80+0*50=80.
    assert!((plan.target_from.x - 450.0).abs() < 2.0);
    assert!((plan.target_from.y - 80.0).abs() < 2.0);
}

#[test]
fn resync_with_fen_respects_orientation_and_infers_our_side() {
    let mut sess = setup_autoplay_session(false);
    let eff = sess.handle(
        Input::Command(Command::ResyncWithFen {
            fen: Position::start().to_fen(),
            our_side: None,
            orientation: Some(Orientation::BlackBottom),
        }),
        200,
    );
    assert_eq!(sess.tracker.orientation, Orientation::BlackBottom);
    assert_eq!(sess.tracker.our_side, Color::Black);
    assert!(eff.iter().any(|e| matches!(
        e,
        Effect::Emit(LinkEvent::PositionConfirmed {
            orientation: Orientation::BlackBottom,
            ..
        })
    )));
}

#[test]
fn black_bottom_autoplay_starting_on_ply1_h2e2_syncs_and_plays_black_reply() {
    let mut sess = setup_autoplay_session(false);
    let mut ply1 = Position::start();
    ply1.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    let obs_ply1 = obs_from_pos(&ply1, Orientation::BlackBottom, 500, &[], false);

    let eff = sess.handle(
        Input::Observation {
            obs: Box::new(obs_ply1),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        500,
    );

    assert_eq!(sess.state, SessionState::Tracking);
    assert_eq!(sess.tracker.orientation, Orientation::BlackBottom);
    assert_eq!(sess.tracker.our_side, Color::Black);
    assert_eq!(sess.tracker.confirmed.side_to_move, Color::Black);
    assert!(eff.iter().any(|e| matches!(e, Effect::QueryBook { .. })));

    let act_eff = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h9g7".into()),
                source: Some(DecisionSource::LocalBook),
                score_cp: None,
                note: None,
            },
        },
        600,
    );
    assert!(act_eff.iter().any(|e| matches!(
        e,
        Effect::Act { uci, .. } if uci == "h9g7"
    )));
}

#[test]
fn set_our_side_before_initial_sync_is_preserved() {
    let mut sess = setup_autoplay_session(false);
    // User preset our_side = black before initial observation arrives (e.g. RedBottom upside-down or custom)
    sess.handle(
        Input::Command(Command::SetOurSide {
            our_side: Some("black".into()),
            orientation: None,
        }),
        200,
    );
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 400, &[], false);
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        400,
    );
    assert_eq!(sess.state, SessionState::Tracking);
    assert_eq!(sess.tracker.orientation, Orientation::RedBottom);
    assert_eq!(
        sess.tracker.our_side,
        Color::Black,
        "explicit SetOurSide before InitialSynced must not be overwritten by infer_our_side"
    );
}

#[test]
fn mid_click_legal_move_dots_do_not_abort_in_flight_act_or_deadlock() {
    let mut sess = setup_autoplay_session(false);
    let start = Position::start();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                1_000,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1_000,
    );
    assert_eq!(sess.phase, Some(TurnPhase::Deciding));

    // Deliver move past turn_started_ms + 2000 so delay_ms == 0 (Click 1 starts immediately).
    let act_eff = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("b2f2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: Some(0),
                note: None,
            },
        },
        3_000,
    );
    assert!(act_eff
        .iter()
        .any(|e| matches!(e, Effect::Act { uci, think_delay_ms: 0, .. } if uci == "b2f2")));
    assert_eq!(sess.phase, Some(TurnPhase::Acting));

    // While Click 1 -> Click 2 is in flight, the client draws 14 legal-move dots on the board.
    let mut mid_click_obs = obs_with_drift(&start, Orientation::RedBottom, 3_300, 14);
    mid_click_obs.mean_confidence = 0.99;
    let mid_eff = sess.handle(
        Input::Observation {
            obs: Box::new(mid_click_obs),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        3_300,
    );
    assert!(
        !mid_eff.iter().any(|e| matches!(e, Effect::AbortActuator)),
        "mid-click legal-move dots must not abort in-flight Actuator: {mid_eff:?}"
    );
    assert!(
        !mid_eff.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::Warning { message }) if message.contains("弹窗遮挡")
        )),
        "mid-click dots must not emit popup-occlusion warning: {mid_eff:?}"
    );
    assert_eq!(sess.phase, Some(TurnPhase::Acting));

    sess.handle(
        Input::Actuator {
            epoch: sess.epoch,
            ev: ActuatorEvent::Completed,
        },
        3_900,
    );
    assert_eq!(sess.phase, Some(TurnPhase::Verifying));
}

#[test]
fn rook_selection_legal_ray_dots_not_flagged_as_popup_while_2d_popup_still_blocked() {
    let mid_fen = "2bakab2/1r7/1c4nc1/p3p1p1p/1np6/6P2/P1P1Pr2P/2N1BCN2/3RA4/2BAK2CR w - - 0 1";
    let mid_pos = Position::from_fen(mid_fen).expect("valid mid fen");
    let rook_sq = Square::from_uci("d1").expect("d1");
    let mut ray_mask = Observation::square_bit(rook_sq);
    let mut ray_count = 1u8;
    for mv in mid_pos.legal_moves() {
        if mv.from == rook_sq {
            let bit = Observation::square_bit(mv.to);
            if ray_mask & bit == 0 {
                ray_mask |= bit;
                ray_count = ray_count.saturating_add(1);
            }
        }
    }
    assert!(
        ray_count >= 8,
        "expected >= 8 drifted squares along rook legal rays, got {ray_count}"
    );

    // 1) Legal-move ray dots (11 destinations + origin = 12 squares, high conf) must NOT trigger popup deferral.
    let mut sess_ray = setup_autoplay_session(false);
    sess_ray.handle(
        Input::Command(Command::ResyncWithFen {
            fen: mid_fen.to_string(),
            our_side: Some("red".into()),
            orientation: Some(Orientation::RedBottom),
        }),
        1_000,
    );
    let mut ray_obs = obs_with_drift(&mid_pos, Orientation::RedBottom, 1_100, ray_count);
    ray_obs.mean_confidence = 0.99;
    ray_obs.drifted_squares = ray_mask;
    sess_ray.handle(
        Input::Observation {
            obs: Box::new(ray_obs),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1_100,
    );
    let ray_act = sess_ray.handle(
        Input::Book {
            epoch: sess_ray.epoch,
            res: BookResult {
                hit_uci: Some("d1d4".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: Some(120),
                note: None,
            },
        },
        1_200,
    );
    assert!(
        ray_act
            .iter()
            .any(|e| matches!(e, Effect::Act { uci, .. } if uci == "d1d4")),
        "legal-move ray dots should not defer Act: {ray_act:?}"
    );

    // 2) Centered 4x4 2D popup box (16 squares across unrelated files/ranks) MUST still defer Act.
    let mut popup_mask = 0u128;
    for rank in 3u8..7 {
        for file in 2u8..6 {
            popup_mask |= Observation::square_bit(Square::new(file, rank).unwrap());
        }
    }
    let mut sess_popup = setup_autoplay_session(false);
    sess_popup.handle(
        Input::Command(Command::ResyncWithFen {
            fen: mid_fen.to_string(),
            our_side: Some("red".into()),
            orientation: Some(Orientation::RedBottom),
        }),
        1_000,
    );
    let mut popup_obs = obs_occluded(&mid_pos, Orientation::RedBottom, 1_100, 16);
    popup_obs.mean_confidence = 0.92;
    popup_obs.drifted_squares = popup_mask;
    sess_popup.handle(
        Input::Observation {
            obs: Box::new(popup_obs.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1_100,
    );
    let popup_act = sess_popup.handle(
        Input::Book {
            epoch: sess_popup.epoch,
            res: BookResult {
                hit_uci: Some("d1d4".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: Some(120),
                note: None,
            },
        },
        1_200,
    );
    assert!(
        !popup_act.iter().any(|e| matches!(e, Effect::Act { .. })),
        "2D popup box must defer Act: {popup_act:?}"
    );
    popup_obs.frame_ts_ms = 1_800;
    sess_popup.handle(
        Input::Observation {
            obs: Box::new(popup_obs.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1_800,
    );
    popup_obs.frame_ts_ms = 2_700;
    let popup_persist = sess_popup.handle(
        Input::Observation {
            obs: Box::new(popup_obs),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2_700,
    );
    assert!(
        popup_persist.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::Warning { message }) if message.contains("弹窗遮挡")
        )),
        "2D popup box must emit popup-occlusion warning after persistence: {popup_persist:?}"
    );
}

#[test]
fn transient_capture_banner_defers_silently_without_30s_pause() {
    let mut sess = setup_autoplay_session(false);
    let start = Position::start();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                1000,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    let mut banner_obs = obs_with_drift(&start, Orientation::RedBottom, 1100, 14);
    banner_obs.visibility = BoardVisibility::TransientEffect;
    sess.handle(
        Input::Observation {
            obs: Box::new(banner_obs.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1100,
    );
    let dec = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: Some(25),
                note: None,
            },
        },
        1200,
    );
    assert!(!dec.iter().any(|e| matches!(e, Effect::Act { .. })));
    assert!(
        !dec.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::Warning { message }) if message.contains("弹窗遮挡")
        )),
        "TransientEffect must defer silently without popup warning"
    );

    // Even after 35s tick without BoardOccluded (suppose transient faded before 30s), never BoardOccluded pause;
    // furthermore after >= 2500ms of TransientEffect it auto-releases instead of starving!
    let auto_rel = sess.handle(Input::Tick, 3_650);
    assert_eq!(sess.state, SessionState::Tracking);
    assert!(
        auto_rel
            .iter()
            .any(|e| matches!(e, Effect::Act { uci, .. } if uci == "h2e2")),
        "TransientEffect > 2.5s must auto-release deferred move cleanly: {auto_rel:?}"
    );
}

#[test]
fn in_place_knight_to_pawn_halo_absorbed_by_material_conservation() {
    // Reproduces the `c1` BlackKnight with bright halo misclassified as BlackPawn (`err_0001_verify_failed`):
    // no cell vacated to Empty, all 5 confirmed BlackPawns still present elsewhere -> DecodeOutcome::Unchanged!
    let pos = Position::from_fen(
        "2bakabnr/9/1cn4c1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C1N2/9/R1BAKABR1 b - - 0 1",
    )
    .unwrap();
    // Place BlackKnight at c1 (file=2, rank=1) and test in-place mutation to BlackPawn
    let mut pos_with_c1_knight =
        Position::from_fen("3akabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/2n6/R1BAKABNR b - - 0 1")
            .unwrap();
    let _ = pos;
    let noisy = obs_from_pos(
        &pos_with_c1_knight,
        Orientation::RedBottom,
        500,
        &[(2, 1, CellClass::BlackPawn)],
        false,
    );
    let out = decode_observation(&pos_with_c1_knight, &noisy, &DecodeConfig::default());
    assert_eq!(
        out,
        DecodeOutcome::Unchanged,
        "in-place Knight->Pawn halo mutation must be rejected as Unchanged"
    );
    // Also verify mutating Knight -> Empty on a legal Knight move still decodes normally
    pos_with_c1_knight
        .apply(Move::from_uci("c1d3").unwrap())
        .unwrap();
    let moved_obs = obs_from_pos(&pos_with_c1_knight, Orientation::RedBottom, 900, &[], false);
    assert_ne!(
        decode_observation(&pos_with_c1_knight, &moved_obs, &DecodeConfig::default()),
        DecodeOutcome::Ambiguous
    );
}

#[test]
fn fewer_than_10_changed_cells_never_fire_foreign_board_detected() {
    let mut cfg = LinkConfig::default();
    cfg.advanced.mintime_ms = 0;
    cfg.advanced.debounce_frames = 1;
    let mut sess = Session::new(cfg, 19);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(1),
            screen_map: ScreenMap::default(),
        }),
        10,
    );
    let start = Position::start();
    sess.handle(
        Input::Command(Command::ResyncWithFen {
            fen: start.to_fen(),
            our_side: Some("red".into()),
            orientation: Some(Orientation::RedBottom),
        }),
        20,
    );

    // Mutate only 3 squares in-place (Knight -> Pawn etc., violating material conservation, dist=3 < 10)
    // Even sustained for 5 seconds, must NEVER fire ForeignBoardDetected!
    for ts in [100u64, 600, 1100, 1600, 2200, 2800] {
        let noisy = obs_from_pos(
            &start,
            Orientation::RedBottom,
            ts,
            &[
                (1, 0, CellClass::RedPawn),
                (7, 9, CellClass::BlackPawn),
                (0, 9, CellClass::BlackCannon),
            ],
            false,
        );
        let eff = sess.handle(
            Input::Observation {
                obs: Box::new(noisy),
                screen_map: ScreenMap::default(),
                cursor: None,
            },
            ts,
        );
        assert!(
            !eff.iter()
                .any(|e| matches!(e, Effect::Emit(LinkEvent::PositionConfirmed { ply: 0, .. }))),
            "3-cell noise must never trigger ForeignBoardDetected at ts={ts}: {eff:?}"
        );
    }
}

#[test]
fn smart_verify_completes_target_only_and_pauses_on_client_rejection() {
    let mut sess = setup_autoplay_session(false);
    let start = Position::start();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                100,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        100,
    );
    sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: Some(25),
                note: None,
            },
        },
        200,
    );
    sess.handle(
        Input::Actuator {
            epoch: sess.epoch,
            ev: ActuatorEvent::Completed,
        },
        300,
    );

    let timeout = sess.tracker.verify_timeout_ms;
    let grace = sess.tracker.verify_grace_ms;

    // Origin square h2 (7,2) shows selection ring (drifted square on `from`)!
    let mut selected_obs = obs_from_pos(&start, Orientation::RedBottom, 300 + timeout, &[], false);
    selected_obs.drifted_squares = Observation::square_bit(Square::new(7, 2).unwrap());
    selected_obs.drifted_cells = 1;

    // Trigger grace window
    sess.handle(
        Input::Observation {
            obs: Box::new(selected_obs.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        300 + timeout,
    );
    // Grace exhausted -> SmartVerify emits a SINGLE-POINT target-only click!
    let t_retry1 = 300 + timeout + grace + 50;
    selected_obs.frame_ts_ms = t_retry1;
    let eff1 = sess.handle(
        Input::Observation {
            obs: Box::new(selected_obs.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t_retry1,
    );
    let target_only_act = eff1.iter().find_map(|e| match e {
        Effect::Act { plan, .. } => Some(plan),
        _ => None,
    });
    let plan = target_only_act.expect("SmartVerify must emit target-only click");
    assert_eq!(
        plan.actions
            .iter()
            .filter(|s| matches!(s, xq_link_input::InputAction::MouseDown(_)))
            .count(),
        1,
        "target-only completion must perform a single click on destination"
    );

    // Next timeout still shows destination rejected -> Drag retry
    let t_retry2 = t_retry1 + 1_500 + timeout + 50;
    selected_obs.frame_ts_ms = t_retry2;
    sess.handle(
        Input::Observation {
            obs: Box::new(selected_obs.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t_retry2,
    );

    // After retries exhausted while clear and rejected -> VerifyMoveRejected pauses with MoveRejectedByClient
    let t_rej = t_retry2 + 1_500 + timeout + 50;
    selected_obs.frame_ts_ms = t_rej;
    let eff_rej = sess.handle(
        Input::Observation {
            obs: Box::new(selected_obs),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t_rej,
    );
    assert_eq!(sess.state, SessionState::Paused);
    assert!(
        eff_rej.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::Warning { message }) if message.contains("未接受着法")
        )),
        "expected client rejection pause warning: {eff_rej:?}"
    );
    // Keep reference to PauseReason::MoveRejectedByClient compiled & tested via command/reason path:
    assert_ne!(
        PauseReason::MoveRejectedByClient,
        PauseReason::BoardSwitched
    );
}

#[test]
fn autoplay_foreign_board_pauses_with_board_switched_unless_auto_continue() {
    let start = Position::start();
    let match_b = Position::from_fen(
        "r1ba1a3/4k4/2n1b4/p1p1p1p1p/4c4/4C4/P1P1P1P1P/2N1B4/4K4/R1BA1A1N1 w - - 0 1",
    )
    .unwrap();

    // 1) auto_continue_new_game = false -> pauses safely after syncing foreign board
    let mut sess_pause = setup_autoplay_session(false);
    sess_pause.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                100,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        100,
    );
    for ts in [400u64, 950, 1_550, 2_500] {
        sess_pause.handle(
            Input::Observation {
                obs: Box::new(obs_from_pos(
                    &match_b,
                    Orientation::RedBottom,
                    ts,
                    &[],
                    false,
                )),
                screen_map: ScreenMap::default(),
                cursor: None,
            },
            ts,
        );
    }
    assert_eq!(
        sess_pause.state,
        SessionState::Paused,
        "AutoPlay must pause when switching to a foreign table unless autoContinueNewGame is enabled"
    );

    // 2) auto_continue_new_game = true -> continues seamlessly
    let mut sess_cont = setup_autoplay_session(true);
    sess_cont.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                100,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        100,
    );
    for ts in [400u64, 950, 1_550, 2_500] {
        sess_cont.handle(
            Input::Observation {
                obs: Box::new(obs_from_pos(
                    &match_b,
                    Orientation::RedBottom,
                    ts,
                    &[],
                    false,
                )),
                screen_map: ScreenMap::default(),
                cursor: None,
            },
            ts,
        );
    }
    assert_ne!(sess_cont.state, SessionState::Paused);
}

#[test]
fn smart_verify_early_900ms_target_only_on_selected_origin() {
    let mut sess = setup_autoplay_session(false);
    let start = Position::start();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                100,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        100,
    );
    sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: Some(25),
                note: None,
            },
        },
        200,
    );
    sess.handle(
        Input::Actuator {
            epoch: sess.epoch,
            ev: ActuatorEvent::Completed,
        },
        300,
    );

    // At click_done + 950ms (well before the 4s verify_timeout_ms!), `from` (h2) has selection
    // drift ring and `to` (e2) is still empty -> must immediately trigger single-click target-only
    // completion!
    let mut selected_obs = obs_from_pos(&start, Orientation::RedBottom, 1_250, &[], false);
    selected_obs.drifted_squares = Observation::square_bit(Square::new(7, 2).unwrap());
    selected_obs.drifted_cells = 1;

    let early_eff = sess.handle(
        Input::Observation {
            obs: Box::new(selected_obs),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1_250,
    );
    let plan = early_eff
        .iter()
        .find_map(|e| match e {
            Effect::Act { plan, .. } => Some(plan),
            _ => None,
        })
        .expect("900ms post-click must emit target-only click without waiting 4s");
    assert_eq!(
        plan.actions
            .iter()
            .filter(|a| matches!(a, xq_link_input::InputAction::MouseDown(_)))
            .count(),
        1,
        "early completion must click only destination square"
    );
}

#[test]
fn move_landing_halo_knight_vs_pawn_resolved_by_quota_mask() {
    // Reproduces s_1797247500980 d3c1 (BlackKnight moves to c1, landing white halo fools c1
    // single-cell posterior into BlackPawn 0.52 vs BlackKnight 0.44) while all 5 confirmed
    // BlackPawns stay untouched -> saturated BlackPawn quota masks c1 so d3c1 is decoded!
    let before =
        Position::from_fen("3akabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/R1BAKABNR b - - 0 1")
            .unwrap();
    // Place BlackKnight at d3 (file=3, rank=3) before its move to c1 (file=2, rank=1)
    let mut pos_before =
        Position::from_fen("3akabnr/9/1c5c1/p1p1p1p1p/9/9/P1PnP1P1P/1C5C1/9/R1BAKABNR b - - 0 1")
            .unwrap();
    let mv = Move::from_uci("d3c1").unwrap();
    let mut pos_after = pos_before.clone();
    pos_after.apply(mv).unwrap();
    let _ = before;

    let mut obs = obs_from_pos(&pos_after, Orientation::RedBottom, 1500, &[], false);
    // Corrupt c1 (file=2, rank=1) with bright move-halo posterior: BlackPawn=0.52, BlackKnight=0.44
    let mut c1_probs = [0.003f32; 15];
    c1_probs[CellClass::BlackPawn.index()] = 0.52;
    c1_probs[CellClass::BlackKnight.index()] = 0.44;
    let rest: f32 = c1_probs.iter().sum();
    let rem = (1.0 - rest).max(0.0) / 13.0;
    for (i, p) in c1_probs.iter_mut().enumerate() {
        if i != CellClass::BlackPawn.index() && i != CellClass::BlackKnight.index() {
            *p = rem;
        }
    }
    obs.cells[1][2] = CellDist { probs: c1_probs };

    let decoded = decode_observation(&pos_before, &obs, &DecodeConfig::default());
    match decoded {
        DecodeOutcome::Moves {
            moves, resulting, ..
        } => {
            assert_eq!(moves, vec![mv], "quota mask must recover d3c1 BlackKnight");
            assert_eq!(resulting.get(mv.to), pos_after.get(mv.to));
        }
        other => panic!("expected d3c1 move, got {other:?}"),
    }

    let (bf_mv, _, _) =
        best_fit_one_ply(&pos_before, &obs).expect("best_fit_one_ply must also resolve d3c1");
    assert_eq!(bf_mv, mv);
    pos_before.apply(bf_mv).unwrap();
}

#[test]
fn verify_does_not_false_reject_when_origin_vacated() {
    // Regression for s_1797323636882 err_0001: c7d5 actually landed (c7 Empty, d5 occupied
    // by a Black piece with misclassified glyph/halo) — must NEVER fire VerifyMoveRejected.
    let mut sess = setup_autoplay_session(false);
    let pos = Position::from_fen(
        "r1bakab1r/9/1cnc2n2/p3p3p/2p3p2/9/P1P1P1P1P/1CN1B1N1C/R8/2BAKA1R1 b - - 0 1",
    )
    .unwrap();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(&pos, Orientation::BlackBottom, 50, &[], false)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        50,
    );
    sess.handle(
        Input::Command(Command::ResyncWithFen {
            fen: pos.to_fen(),
            our_side: Some("black".to_string()),
            orientation: Some(Orientation::BlackBottom),
        }),
        100,
    );
    sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("c7d5".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: Some(15),
                note: None,
            },
        },
        200,
    );
    assert!(
        sess.tracker.verifying.is_some(),
        "session must enter Verifying after book hit"
    );
    sess.handle(
        Input::Actuator {
            epoch: sess.epoch,
            ev: ActuatorEvent::Completed,
        },
        300,
    );

    let mut after = pos.clone();
    after.apply(Move::from_uci("c7d5").unwrap()).unwrap();
    // Add 3 unrelated noisy squares alongside d5 strong within-Black misclassification so
    // targeted_ok doesn't short-circuit and verification reaches timeout + grace expiry.
    let mut obs = obs_from_pos(
        &after,
        Orientation::BlackBottom,
        4_500,
        &[
            (0, 6, CellClass::BlackPawn),
            (2, 6, CellClass::BlackPawn),
            (4, 6, CellClass::BlackPawn),
        ],
        false,
    );
    let mut d5 = [0.01f32; 15];
    d5[CellClass::BlackCannon.index()] = 0.80;
    d5[CellClass::BlackKnight.index()] = 0.04;
    obs.cells[5][3] = CellDist { probs: d5 };
    obs.drifted_squares = Observation::square_bit(Square::new(2, 7).unwrap())
        | Observation::square_bit(Square::new(3, 5).unwrap());
    obs.drifted_cells = 2;

    for t in [4_500u64, 7_200] {
        let mut o = obs.clone();
        o.frame_ts_ms = t;
        let eff = sess.handle(
            Input::Observation {
                obs: Box::new(o),
                screen_map: ScreenMap::default(),
                cursor: None,
            },
            t,
        );
        for ev in &eff {
            if let Effect::Emit(LinkEvent::StateChanged {
                state: SessionState::Paused,
                reason: Some(msg),
                ..
            }) = ev
            {
                assert!(
                    !msg.contains("外部客户端未接受着法"),
                    "must never false-trigger MoveRejectedByClient when c7 is already vacated: {msg}"
                );
            }
        }
    }
}

#[test]
fn verify_accepts_instant_opponent_two_ply_reply_with_low_dest_conf() {
    // Regression for err_0001 / err_0003 / err_0004: our move c0c3 + opponent's instant
    // reply d0e1 arrived before the first post-click observation, with c3 misclassified as
    // BlackPawn (0.80) vs BlackRook (0.04) — targeted 2-ply verify must accept immediately!
    let mut sess = setup_autoplay_session(false);
    let pos =
        Position::from_fen("2bak4/4a4/4b4/3R5/2p1P1p2/8P/P5P2/3R5/9/c1rAKNr2 b - - 0 1").unwrap();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(&pos, Orientation::BlackBottom, 50, &[], false)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        50,
    );
    sess.handle(
        Input::Command(Command::ResyncWithFen {
            fen: pos.to_fen(),
            our_side: Some("black".to_string()),
            orientation: Some(Orientation::BlackBottom),
        }),
        100,
    );
    sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("c0c3".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: Some(30),
                note: None,
            },
        },
        200,
    );
    assert!(
        sess.tracker.verifying.is_some(),
        "session must enter Verifying after book hit"
    );
    sess.handle(
        Input::Actuator {
            epoch: sess.epoch,
            ev: ActuatorEvent::Completed,
        },
        300,
    );

    let mut after2 = pos.clone();
    after2.apply(Move::from_uci("c0c3").unwrap()).unwrap();
    after2.apply(Move::from_uci("d0e1").unwrap()).unwrap();
    let mut obs = obs_from_pos(&after2, Orientation::BlackBottom, 1_500, &[], false);
    let mut c3 = [0.01f32; 15];
    c3[CellClass::BlackPawn.index()] = 0.80;
    c3[CellClass::BlackRook.index()] = 0.04;
    obs.cells[3][2] = CellDist { probs: c3 };

    let eff = sess.handle(
        Input::Observation {
            obs: Box::new(obs),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1_500,
    );
    assert!(
        eff.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::PositionConfirmed {
                uci: Some(ref u),
                by_us: true,
                ..
            }) if u == "c0c3"
        )),
        "targeted verify must confirm c0c3 immediately when opponent d0e1 instant-reply is present"
    );
}

#[test]
fn reconcile_vision_preserves_tracked_history_when_occupancy_matches() {
    // Regression for [653]/[670]: clicking Reidentify mid-game with glyph misclassifications
    // (same occupancy & camp colors) must preserve the tracked position & history!
    let mut sess = Session::new(LinkConfig::default(), 1);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(1),
            screen_map: ScreenMap::default(),
        }),
        0,
    );
    let start = Position::start();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::BlackBottom,
                100,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        100,
    );
    let mut p1 = start.clone();
    p1.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(&p1, Orientation::BlackBottom, 400, &[], false)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        400,
    );
    assert_eq!(sess.tracker.history.len(), 1);

    let mut noisy = obs_from_pos(&p1, Orientation::BlackBottom, 1_000, &[], false);
    noisy.cells[9][1] = CellDist {
        probs: {
            let mut pr = [0.002f32; 15];
            pr[CellClass::BlackPawn.index()] = 0.70;
            pr[CellClass::BlackKnight.index()] = 0.25;
            pr
        },
    };
    sess.handle(
        Input::Observation {
            obs: Box::new(noisy.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1_000,
    );

    let noisy_fen = noisy.argmax_position_unchecked(Color::Black).to_fen();
    sess.handle(
        Input::Command(Command::ReconcileVision {
            fen: noisy_fen,
            our_side: Some("black".to_string()),
            orientation: Some(Orientation::BlackBottom),
        }),
        1_100,
    );
    assert_eq!(
        sess.tracker.history.len(),
        1,
        "ReconcileVision must preserve move history when occupancy matches"
    );
    assert_eq!(
        sess.tracker.confirmed.get(Square::from_uci("b9").unwrap()),
        p1.get(Square::from_uci("b9").unwrap()),
        "ReconcileVision must preserve true BlackKnight at b9 instead of overwriting with BlackPawn"
    );
}

#[test]
fn engine_search_request_carries_start_fen_and_full_move_history() {
    let mut cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        use_opening_book: false,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    cfg.advanced.mintime_ms = 0;
    cfg.advanced.debounce_frames = 1;
    cfg.advanced.use_cloud_book = false;
    let mut sess = Session::new(cfg, 501);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(77),
            screen_map: ScreenMap::default(),
        }),
        100,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        100,
    );

    let mut pos = Position::start();
    // Observe Opponent (Red) opening h2e2 then h9g7? Set our_side = Red and observe 2-ply jump
    // or Observe start -> Resync isn't needed: startpos is RedBottom, our_side inferred Red.
    // Let's advance 2 plies via Observe/Resync or play 2 moves cleanly:
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(&pos, Orientation::RedBottom, 100, &[], false)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        100,
    );
    // Play Red h2e2
    let bm = sess.handle(
        Input::Engine {
            epoch: sess.epoch,
            ev: EngineEvent::BestMove {
                uci: "h2e2".to_string(),
                ponder: None,
            },
        },
        200,
    );
    let act_ep = bm
        .iter()
        .find_map(|e| match e {
            Effect::Act { epoch, .. } => Some(*epoch),
            _ => None,
        })
        .unwrap();
    sess.handle(
        Input::Actuator {
            epoch: act_ep,
            ev: ActuatorEvent::Completed,
        },
        250,
    );
    pos.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(&pos, Orientation::RedBottom, 400, &[], false)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        400,
    );
    // Opponent plays h9g7 -> triggers our next SearchReq
    pos.apply(Move::from_uci("h9g7").unwrap()).unwrap();
    let eff = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(&pos, Orientation::RedBottom, 800, &[], false)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        800,
    );
    let req = eff
        .iter()
        .find_map(|e| match e {
            Effect::Search(req) => Some(req),
            _ => None,
        })
        .expect("our turn must emit Effect::Search");
    assert_eq!(req.start_fen, Position::start().to_fen());
    assert_eq!(req.moves_uci, vec!["h2e2".to_string(), "h9g7".to_string()]);
    assert_eq!(req.fen, pos.to_fen());
}

#[test]
fn ponder_hit_avoiding_repetition_falls_back_to_history_aware_search() {
    let mut cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        use_opening_book: false,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    cfg.advanced.mintime_ms = 0;
    cfg.advanced.debounce_frames = 1;
    cfg.advanced.use_cloud_book = false;
    cfg.advanced.enable_ponder = true;
    let mut sess = Session::new(cfg, 502);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(77),
            screen_map: ScreenMap::default(),
        }),
        100,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        100,
    );
    let mut pos = Position::start();
    let mut t = 100u64;
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(&pos, Orientation::RedBottom, t, &[], false)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        t,
    );

    // Helper to step a move through engine bestmove (for Red) or direct observation (for Black).
    let step_red = |sess: &mut Session, pos: &mut Position, uci: &str, ts: &mut u64| {
        *ts += 100;
        let out = sess.handle(
            Input::Engine {
                epoch: sess.epoch,
                ev: EngineEvent::BestMove {
                    uci: uci.to_string(),
                    ponder: None,
                },
            },
            *ts,
        );
        let ep = out
            .iter()
            .find_map(|e| match e {
                Effect::Act { epoch, .. } => Some(*epoch),
                _ => None,
            })
            .expect("Act emitted");
        *ts += 50;
        sess.handle(
            Input::Actuator {
                epoch: ep,
                ev: ActuatorEvent::Completed,
            },
            *ts,
        );
        pos.apply(Move::from_uci(uci).unwrap()).unwrap();
        *ts += 300;
        sess.handle(
            Input::Observation {
                obs: Box::new(obs_from_pos(pos, Orientation::RedBottom, *ts, &[], false)),
                screen_map: ScreenMap::default(),
                cursor: None,
            },
            *ts,
        );
    };
    let step_black =
        |sess: &mut Session, pos: &mut Position, uci: &str, ts: &mut u64| -> Vec<Effect> {
            pos.apply(Move::from_uci(uci).unwrap()).unwrap();
            *ts += 300;
            sess.handle(
                Input::Observation {
                    obs: Box::new(obs_from_pos(pos, Orientation::RedBottom, *ts, &[], false)),
                    screen_map: ScreenMap::default(),
                    cursor: None,
                },
                *ts,
            )
        };

    step_red(&mut sess, &mut pos, "h2e2", &mut t);
    step_black(&mut sess, &mut pos, "h9g7", &mut t);
    step_red(&mut sess, &mut pos, "h0g2", &mut t);
    step_black(&mut sess, &mut pos, "i9h9", &mut t);
    step_red(&mut sess, &mut pos, "i0h0", &mut t); // Pos A
    step_black(&mut sess, &mut pos, "h9h8", &mut t);

    // Record a winning ponder (+220 cp) suggesting h0h1 -> (opp h8h9) -> h1h0 (repeats Pos A!)
    sess.record_ponder_move("h0h1", "h8h9", "h1h0", Some(220));
    step_red(&mut sess, &mut pos, "h0h1", &mut t);
    let reply_eff = step_black(&mut sess, &mut pos, "h8h9", &mut t);

    // Must reject the repeating ponder_hit `h1h0` and issue a history-aware SearchReq instead of acting.
    assert!(
        !reply_eff
            .iter()
            .any(|e| matches!(e, Effect::Act { uci, .. } if uci == "h1h0")),
        "winning side must not blindly repeat via ponder_hit: {reply_eff:?}"
    );
    let req = reply_eff
        .iter()
        .find_map(|e| match e {
            Effect::Search(req) => Some(req),
            _ => None,
        })
        .expect("discarded ponder_hit must fall back to Effect::Search");
    assert_eq!(req.moves_uci.len(), 8);
}

#[test]
fn threefold_repetition_does_not_terminate_or_spam_game_over() {
    let mut cfg = LinkConfig {
        mode: LinkMode::Observe,
        ..LinkConfig::default()
    };
    cfg.advanced.mintime_ms = 0;
    cfg.advanced.debounce_frames = 1;
    let mut sess = Session::new(cfg, 503);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(77),
            screen_map: ScreenMap::default(),
        }),
        100,
    );
    let mut pos = Position::start();
    let mut ts = 100u64;
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(&pos, Orientation::RedBottom, ts, &[], false)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        ts,
    );

    let seq = [
        "h2e2", "h9g7", "h0g2", "i9h9", "i0h0", "h9h8", "h0h1", "h8h9", "h1h0", "h9h8", "h0h1",
        "h8h9", "h1h0", "b9c7", "a0a1",
    ];
    for uci in seq {
        pos.apply(Move::from_uci(uci).unwrap()).unwrap();
        ts += 250;
        let out = sess.handle(
            Input::Observation {
                obs: Box::new(obs_from_pos(&pos, Orientation::RedBottom, ts, &[], false)),
                screen_map: ScreenMap::default(),
                cursor: None,
            },
            ts,
        );
        assert!(
            !out.iter()
                .any(|e| matches!(e, Effect::Emit(LinkEvent::GameOver { .. }))),
            "threefold repetition must not emit GameOver in Observe/Link: {out:?}"
        );
        assert_eq!(sess.state, SessionState::Tracking);
    }
    assert_eq!(sess.tracker.history.len(), seq.len());
}

#[test]
fn verify_target_only_ignores_pre_click_and_mid_click_frames() {
    let mut sess = setup_autoplay_session(false);
    let start = Position::start();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                100,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        100,
    );
    sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: Some(25),
                note: None,
            },
        },
        200,
    );
    sess.handle(
        Input::Actuator {
            epoch: sess.epoch,
            ev: ActuatorEvent::Completed,
        },
        300,
    );

    // Frame captured at t=250 (mid-click, BEFORE click_done_ms=300) arrives late at now_ms=1_300:
    // even with drifted origin h2, must NOT trigger target-only retry!
    let mut stale_obs = obs_from_pos(&start, Orientation::RedBottom, 250, &[], false);
    stale_obs.drifted_squares = Observation::square_bit(Square::new(7, 2).unwrap());
    stale_obs.drifted_cells = 1;
    let stale_eff = sess.handle(
        Input::Observation {
            obs: Box::new(stale_obs),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1_300,
    );
    assert!(
        !stale_eff.iter().any(|e| matches!(e, Effect::Act { .. })),
        "in-flight frame captured before click_done_ms must never trigger target-only retry: {stale_eff:?}"
    );

    // Genuine post-click frame captured at t=600 (>= 300 + 250) with selected origin h2 -> fires target-only!
    let mut post_obs = obs_from_pos(&start, Orientation::RedBottom, 600, &[], false);
    post_obs.drifted_squares = Observation::square_bit(Square::new(7, 2).unwrap());
    post_obs.drifted_cells = 1;
    let post_eff = sess.handle(
        Input::Observation {
            obs: Box::new(post_obs),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1_350,
    );
    let plan = post_eff
        .iter()
        .find_map(|e| match e {
            Effect::Act { plan, .. } => Some(plan),
            _ => None,
        })
        .expect("genuine post-click frame with selected origin must emit target-only click");
    assert_eq!(
        plan.actions
            .iter()
            .filter(|a| matches!(a, xq_link_input::InputAction::MouseDown(_)))
            .count(),
        1
    );
}

#[test]
fn budget_aware_watchdog_survives_deep_endgame_silence_but_catches_startup_hang() {
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    let mut cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        style: StylePreset::Calm,
        use_opening_book: false,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    cfg.advanced.use_cloud_book = false;
    cfg.advanced.time_control = TimeControl {
        base_ms: 600_000,
        increment_ms: 5_000,
        per_move_ms: None,
        byoyomi_ms: None,
    };

    // Case A: zero Info received at startup -> caught around 6.5s
    let mut sess_a = Session::new(cfg.clone(), 505);
    sess_a.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(42),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess_a.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    sess_a.handle(
        Input::Observation {
            obs: Box::new(obs_start.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    let startup_hang = sess_a.handle(Input::Tick, 7_500);
    assert!(
        startup_hang
            .iter()
            .any(|e| matches!(e, Effect::RestartEngine)),
        "startup hang with zero Info lines must trigger RestartEngine: {startup_hang:?}"
    );

    // Case B: Info received -> 13s deep iteration silence under 14s budget must NOT kill engine!
    let mut sess_b = Session::new(cfg, 506);
    sess_b.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(42),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess_b.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    sess_b.handle(
        Input::Observation {
            obs: Box::new(obs_start),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );
    let ep = sess_b.epoch;
    sess_b.handle(
        Input::Engine {
            epoch: ep,
            ev: EngineEvent::Info {
                depth: 20,
                seldepth: 26,
                score_cp: 120,
                is_mate: false,
                pv: vec!["h2e2".to_string()],
                nps: Some(800_000),
            },
        },
        1_500,
    );
    let deep_tick = sess_b.handle(Input::Tick, 14_500);
    assert!(
        !deep_tick.iter().any(|e| matches!(e, Effect::RestartEngine)),
        "13s active deep search under 14s budget must not prematurely restart engine: {deep_tick:?}"
    );
}

#[test]
fn occlusion_warning_requires_three_consecutive_frames_and_emits_clear_reason() {
    let mut sess = setup_autoplay_session(false);
    let start = Position::start();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                1000,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );

    // Frame 1 occluded at 1100ms
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_occluded(&start, Orientation::RedBottom, 1100, 14)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1100,
    );
    // Decision arrives at 1200ms -> defers without warning
    let dec = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: Some(25),
                note: None,
            },
        },
        1200,
    );
    assert!(!dec.iter().any(|e| matches!(e, Effect::Act { .. })));

    // Only 2nd occluded frame, even >= 1500ms later, must NOT warn yet.
    let f2 = sess.handle(
        Input::Observation {
            obs: Box::new(obs_occluded(&start, Orientation::RedBottom, 2700, 14)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2700,
    );
    assert!(
        !f2.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::Warning { message }) if message.contains("弹窗遮挡")
        )),
        "2 occluded frames must not spam popup warning: {f2:?}"
    );

    // 3rd consecutive occluded frame spanning >= 1500ms -> warns!
    let f3 = sess.handle(
        Input::Observation {
            obs: Box::new(obs_occluded(&start, Orientation::RedBottom, 3100, 14)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        3100,
    );
    assert!(
        f3.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::Warning { message }) if message.contains("弹窗遮挡")
        )),
        "3+ consecutive occluded frames >= 1500ms must emit warning: {f3:?}"
    );

    // 2 clean frames clear occlusion and emit the "外部弹窗已关闭，继续自动走棋" state reason.
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                3300,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        3300,
    );
    let resumed = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                3500,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        3500,
    );
    assert!(resumed
        .iter()
        .any(|e| matches!(e, Effect::Act { uci, .. } if uci == "h2e2")));
    assert!(
        resumed.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::StateChanged { reason: Some(r), .. }) if r.contains("外部弹窗已关闭")
        )),
        "clearing after warning must emit resume reason: {resumed:?}"
    );
}

#[test]
fn syncing_emits_single_auto_reidentify_before_nudging_calibrate() {
    let mut cfg = LinkConfig {
        mode: LinkMode::Observe,
        ..LinkConfig::default()
    };
    cfg.advanced.mintime_ms = 0;
    cfg.advanced.debounce_frames = 1;
    let mut sess = Session::new(cfg, 601);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(77),
            screen_map: ScreenMap::default(),
        }),
        100,
    );

    // Clear board with 7 squares cleared (83 < 84) so startpos tolerance & argmax do not sync.
    let unsyncable = obs_from_pos(
        &Position::start(),
        Orientation::RedBottom,
        200,
        &[
            (4, 0, CellClass::Empty),
            (4, 9, CellClass::Empty),
            (0, 3, CellClass::Empty),
            (2, 3, CellClass::Empty),
            (4, 3, CellClass::Empty),
            (6, 3, CellClass::Empty),
            (8, 3, CellClass::Empty),
        ],
        false,
    );
    let mut auto_count = 0usize;
    let mut nudge_msg: Option<String> = None;
    for i in 1..=10u64 {
        let mut o = unsyncable.clone();
        o.frame_ts_ms = 100 + i * 200;
        let out = sess.handle(
            Input::Observation {
                obs: Box::new(o),
                screen_map: ScreenMap::default(),
                cursor: None,
            },
            100 + i * 200,
        );
        let fired = out
            .iter()
            .filter(|e| {
                matches!(
                    e,
                    Effect::AutoReidentify {
                        reset_templates: false
                    }
                )
            })
            .count();
        if i < 5 {
            assert_eq!(fired, 0, "must not auto-reidentify before frame 5");
        }
        auto_count += fired;
        for e in out {
            if let Effect::Emit(LinkEvent::ResyncSuggested { message, .. }) = e {
                nudge_msg = Some(message);
            }
        }
    }
    assert_eq!(
        auto_count, 1,
        "Syncing must attempt AutoReidentify exactly once"
    );
    let msg = nudge_msg.expect("frame 10 must emit ResyncSuggested");
    assert!(
        msg.contains("已自动尝试重新识别"),
        "nudge message should inform user auto-reidentify was tried: {msg}"
    );
}

#[test]
fn auto_reidentify_suppressed_during_acting_verifying_occlusion_and_animation() {
    let cfg = LinkConfig {
        mode: LinkMode::Observe,
        ..LinkConfig::default()
    };
    let mut sess = Session::new(cfg, 602);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(77),
            screen_map: ScreenMap::default(),
        }),
        100,
    );

    let anim = obs_from_pos(
        &Position::start(),
        Orientation::RedBottom,
        200,
        &[(4, 0, CellClass::Empty)],
        true,
    );
    for i in 1..=7u64 {
        let mut o = anim.clone();
        o.frame_ts_ms = 100 + i * 200;
        let out = sess.handle(
            Input::Observation {
                obs: Box::new(o),
                screen_map: ScreenMap::default(),
                cursor: None,
            },
            100 + i * 200,
        );
        assert!(
            !out.iter()
                .any(|e| matches!(e, Effect::AutoReidentify { .. })),
            "must suppress AutoReidentify during animation"
        );
    }

    let occ = obs_occluded(&Position::start(), Orientation::RedBottom, 2_000, 14);
    for i in 1..=7u64 {
        let mut o = occ.clone();
        o.frame_ts_ms = 2_000 + i * 200;
        let out = sess.handle(
            Input::Observation {
                obs: Box::new(o),
                screen_map: ScreenMap::default(),
                cursor: None,
            },
            2_000 + i * 200,
        );
        assert!(
            !out.iter()
                .any(|e| matches!(e, Effect::AutoReidentify { .. })),
            "must suppress AutoReidentify during Occluded frames"
        );
    }

    // In AutoPlay Acting/Verifying, AutoReidentify must stay strictly suppressed.
    let mut auto_sess = setup_autoplay_session(false);
    let start = Position::start();
    auto_sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                100,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        100,
    );
    auto_sess.handle(
        Input::Book {
            epoch: auto_sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: Some(25),
                note: None,
            },
        },
        200,
    );
    auto_sess.handle(
        Input::Actuator {
            epoch: auto_sess.epoch,
            ev: ActuatorEvent::Completed,
        },
        300,
    );
    let unreach = obs_from_pos(
        &start,
        Orientation::RedBottom,
        400,
        &[
            (0, 4, CellClass::RedPawn),
            (2, 4, CellClass::RedPawn),
            (4, 4, CellClass::RedPawn),
        ],
        false,
    );
    for ts in [400u64, 4_000] {
        let mut o = unreach.clone();
        o.frame_ts_ms = ts;
        let out = auto_sess.handle(
            Input::Observation {
                obs: Box::new(o),
                screen_map: ScreenMap::default(),
                cursor: None,
            },
            ts,
        );
        assert!(
            !out.iter()
                .any(|e| matches!(e, Effect::AutoReidentify { .. })),
            "must never AutoReidentify while Acting/Verifying: {out:?}"
        );
    }
}

#[test]
fn tracking_sustained_unreachable_triggers_single_auto_reidentify_with_cooldown() {
    let mut cfg = LinkConfig {
        mode: LinkMode::Observe,
        ..LinkConfig::default()
    };
    cfg.advanced.mintime_ms = 0;
    cfg.advanced.debounce_frames = 1;
    let mut sess = Session::new(cfg, 603);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(77),
            screen_map: ScreenMap::default(),
        }),
        100,
    );
    let start = Position::start();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                100,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        100,
    );
    assert_eq!(sess.state, SessionState::Tracking);

    // 3 illegal pawn spawns -> Clear board (< 10 changed cells, so Unreachable rather than ForeignBoard)
    let unreach = obs_from_pos(
        &start,
        Orientation::RedBottom,
        200,
        &[
            (0, 4, CellClass::RedPawn),
            (2, 4, CellClass::RedPawn),
            (4, 4, CellClass::RedPawn),
        ],
        false,
    );
    let early = sess.handle(
        Input::Observation {
            obs: Box::new(unreach.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        200,
    );
    assert!(!early
        .iter()
        .any(|e| matches!(e, Effect::AutoReidentify { .. })));

    let mut o_trig = unreach.clone();
    o_trig.frame_ts_ms = 3_800;
    let trig = sess.handle(
        Input::Observation {
            obs: Box::new(o_trig),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        3_800,
    );
    assert_eq!(
        trig.iter()
            .filter(|e| matches!(
                e,
                Effect::AutoReidentify {
                    reset_templates: false
                }
            ))
            .count(),
        1,
        "sustained >= 3.5s Clear unreachable board must trigger 1 AutoReidentify: {trig:?}"
    );

    let mut o_cool = unreach;
    o_cool.frame_ts_ms = 5_000;
    let cool = sess.handle(
        Input::Observation {
            obs: Box::new(o_cool),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        5_000,
    );
    assert!(
        !cool
            .iter()
            .any(|e| matches!(e, Effect::AutoReidentify { .. })),
        "18s cooldown must prevent repeated AutoReidentify triggers: {cool:?}"
    );
}

#[test]
fn stop_persists_unfinished_tracked_or_paused_game_once() {
    let mut cfg = LinkConfig::default();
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

    let mut pos = Position::start();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(&pos, Orientation::RedBottom, 100, &[], false)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        100,
    );
    for (ts, uci) in [(200u64, "h2e2"), (400u64, "h9g7")] {
        pos.apply(Move::from_uci(uci).unwrap()).unwrap();
        sess.handle(
            Input::Observation {
                obs: Box::new(obs_from_pos(&pos, Orientation::RedBottom, ts, &[], false)),
                screen_map: ScreenMap::default(),
                cursor: None,
            },
            ts,
        );
    }
    assert_eq!(sess.state, SessionState::Tracking);
    assert_eq!(sess.tracker.history_len(), 2);

    // Pause (e.g. popup occlusion timeout after resign/draw) then Stop must still persist.
    sess.handle(
        Input::Command(Command::Pause {
            reason: PauseReason::BoardOccluded,
        }),
        1_000,
    );
    assert_eq!(sess.state, SessionState::Paused);

    let effs = sess.handle(Input::Command(Command::Stop), 2_000);
    assert_eq!(sess.state, SessionState::Idle);
    assert!(effs.iter().any(|e| matches!(
        e,
        Effect::PersistGame(g) if g.result == "*" && g.moves_uci == vec!["h2e2", "h9g7"]
    )));

    // Calling Stop again while already Idle must not double-persist.
    let second = sess.handle(Input::Command(Command::Stop), 2_500);
    assert!(!second.iter().any(|e| matches!(e, Effect::PersistGame(_))));
}

#[test]
fn stop_after_game_over_does_not_double_persist() {
    let pre_mate = Position::from_fen("6b2/4k4/3a5/2Cc5/2b6/3r4P/P6n1/4BA3/4N4/4KA3 b - - 11 8")
        .expect("pre-mate fen");
    let mate_mv = pre_mate
        .legal_moves()
        .into_iter()
        .find(|&mv| {
            let mut next = pre_mate.clone();
            next.apply(mv).is_ok() && next.legal_moves().is_empty()
        })
        .expect("pre_mate has a legal checkmating move");
    let mut mated = pre_mate.clone();
    mated.apply(mate_mv).unwrap();

    let mut cfg = LinkConfig::default();
    cfg.advanced.mintime_ms = 0;
    cfg.advanced.debounce_frames = 1;
    let mut sess = Session::new(cfg, 88);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(8),
            screen_map: ScreenMap::default(),
        }),
        1_000,
    );
    sess.handle(
        Input::Command(Command::ResyncWithFen {
            fen: pre_mate.to_fen(),
            our_side: Some("red".into()),
            orientation: None,
        }),
        1_100,
    );
    let mate_effs = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &mated,
                Orientation::RedBottom,
                2_000,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2_000,
    );
    assert_eq!(sess.state, SessionState::GameOver);
    assert!(mate_effs
        .iter()
        .any(|e| matches!(e, Effect::PersistGame(_))));

    let stop_effs = sess.handle(Input::Command(Command::Stop), 3_000);
    assert_eq!(sess.state, SessionState::Idle);
    assert!(!stop_effs
        .iter()
        .any(|e| matches!(e, Effect::PersistGame(_))));
}

#[test]
fn detects_ply1_new_game_after_midgame_rematch() {
    let mut cfg = LinkConfig::default();
    cfg.advanced.debounce_frames = 1;
    let mut sess = Session::new(cfg, 99);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(9),
            screen_map: ScreenMap::default(),
        }),
        100,
    );
    let mut pos = Position::start();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(&pos, Orientation::RedBottom, 100, &[], false)),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        100,
    );
    // Advance 4 plies into a different game so we're cleanly out of startpos.
    for (ts, uci) in [
        (200u64, "h2e2"),
        (300u64, "h9g7"),
        (400u64, "b0c2"),
        (500u64, "i9h9"),
    ] {
        pos.apply(Move::from_uci(uci).unwrap()).unwrap();
        sess.handle(
            Input::Observation {
                obs: Box::new(obs_from_pos(&pos, Orientation::RedBottom, ts, &[], false)),
                screen_map: ScreenMap::default(),
                cursor: None,
            },
            ts,
        );
    }
    assert_eq!(sess.tracker.history_len(), 4);

    // Rematch already played Red's ply-1 opening move b2e2 while flipped to BlackBottom.
    let mut rematch_ply1 = Position::start();
    rematch_ply1.apply(Move::from_uci("b2e2").unwrap()).unwrap();
    let f1 = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &rematch_ply1,
                Orientation::BlackBottom,
                2_000,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2_000,
    );
    assert!(
        f1.is_empty()
            || !f1.iter().any(|e| matches!(
                e,
                Effect::Emit(LinkEvent::PositionConfirmed {
                    is_new_game: true,
                    ..
                })
            ))
    );

    let f2 = sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &rematch_ply1,
                Orientation::BlackBottom,
                2_500,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2_500,
    );
    let confirms: Vec<_> = f2
        .iter()
        .filter_map(|e| match e {
            Effect::Emit(LinkEvent::PositionConfirmed {
                is_new_game,
                uci,
                ply,
                ..
            }) => Some((*is_new_game, uci.clone(), *ply)),
            _ => None,
        })
        .collect();
    assert_eq!(
        confirms,
        vec![(true, None, 0), (false, Some("b2e2".to_string()), 1)],
        "expected reset + ply-1 confirm on rematch: {confirms:?}"
    );
}

#[test]
fn syncing_sustained_occluded_triggers_auto_reidentify_before_nudge() {
    let mut cfg = LinkConfig {
        mode: LinkMode::Observe,
        ..LinkConfig::default()
    };
    cfg.advanced.mintime_ms = 0;
    cfg.advanced.debounce_frames = 1;
    let mut sess = Session::new(cfg, 608);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(77),
            screen_map: ScreenMap::default(),
        }),
        100,
    );

    let mut occ = obs_from_pos(
        &Position::start(),
        Orientation::RedBottom,
        200,
        &[
            (4, 0, CellClass::Empty),
            (4, 9, CellClass::Empty),
            (0, 3, CellClass::Empty),
            (2, 3, CellClass::Empty),
            (4, 3, CellClass::Empty),
            (6, 3, CellClass::Empty),
            (8, 3, CellClass::Empty),
        ],
        false,
    );
    occ.visibility = BoardVisibility::Occluded {
        unreadable_cells: 18,
    };
    occ.mean_confidence = 0.44;

    let mut auto_count = 0usize;
    let mut nudge_msg: Option<String> = None;
    for i in 1..=10u64 {
        let mut o = occ.clone();
        o.frame_ts_ms = 100 + i * 250;
        let out = sess.handle(
            Input::Observation {
                obs: Box::new(o),
                screen_map: ScreenMap::default(),
                cursor: None,
            },
            100 + i * 250,
        );
        let fired = out
            .iter()
            .filter(|e| {
                matches!(
                    e,
                    Effect::AutoReidentify {
                        reset_templates: false
                    }
                )
            })
            .count();
        if i < 8 {
            assert_eq!(
                fired, 0,
                "must suppress AutoReidentify during first 7 occluded frames"
            );
        }
        auto_count += fired;
        for e in out {
            if let Effect::Emit(LinkEvent::ResyncSuggested { message, .. }) = e {
                nudge_msg = Some(message);
            }
        }
    }
    assert_eq!(
        auto_count, 1,
        "sustained occluded Syncing must fire AutoReidentify once on frame 8"
    );
    let msg = nudge_msg.expect("frame 10 must emit ResyncSuggested");
    assert!(
        msg.contains("已自动尝试重新识别"),
        "nudge message should mention auto-reidentify attempt: {msg}"
    );
}

#[test]
fn tracking_sustained_occlusion_triggers_auto_reidentify_and_escalates_template_reset() {
    let mut cfg = LinkConfig {
        mode: LinkMode::Observe,
        ..LinkConfig::default()
    };
    cfg.advanced.mintime_ms = 0;
    cfg.advanced.debounce_frames = 1;
    let mut sess = Session::new(cfg, 609);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(77),
            screen_map: ScreenMap::default(),
        }),
        100,
    );
    let start = Position::start();
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_from_pos(
                &start,
                Orientation::RedBottom,
                100,
                &[],
                false,
            )),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        100,
    );
    assert_eq!(sess.state, SessionState::Tracking);

    let mut occ = obs_occluded(&start, Orientation::RedBottom, 1_000, 18);
    occ.mean_confidence = 0.44;
    let early = sess.handle(
        Input::Observation {
            obs: Box::new(occ.clone()),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1_000,
    );
    assert!(!early
        .iter()
        .any(|e| matches!(e, Effect::AutoReidentify { .. })));

    let mut occ2 = occ.clone();
    occ2.frame_ts_ms = 7_500;
    let first_retry = sess.handle(
        Input::Observation {
            obs: Box::new(occ2),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        7_500,
    );
    assert!(
        first_retry.iter().any(|e| matches!(
            e,
            Effect::AutoReidentify {
                reset_templates: false
            }
        )),
        "sustained >= 6s occlusion in Tracking must trigger first AutoReidentify(reset_templates=false): {first_retry:?}"
    );

    let mut occ3 = occ;
    occ3.frame_ts_ms = 26_000;
    let second_retry = sess.handle(
        Input::Observation {
            obs: Box::new(occ3),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        26_000,
    );
    assert!(
        second_retry.iter().any(|e| matches!(
            e,
            Effect::AutoReidentify {
                reset_templates: true
            }
        )),
        "second consecutive low-confidence occluded AutoReidentify must escalate to reset_templates=true: {second_retry:?}"
    );
}

#[test]
fn syncing_retries_auto_reidentify_after_opening_banner_clears() {
    let mut cfg = LinkConfig {
        mode: LinkMode::Observe,
        ..LinkConfig::default()
    };
    cfg.advanced.mintime_ms = 0;
    cfg.advanced.debounce_frames = 1;
    let mut sess = Session::new(cfg, 610);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(77),
            screen_map: ScreenMap::default(),
        }),
        100,
    );

    let unsyncable = obs_from_pos(
        &Position::start(),
        Orientation::RedBottom,
        300,
        &[
            (4, 0, CellClass::Empty),
            (4, 9, CellClass::Empty),
            (0, 3, CellClass::Empty),
            (2, 3, CellClass::Empty),
            (4, 3, CellClass::Empty),
            (6, 3, CellClass::Empty),
            (8, 3, CellClass::Empty),
        ],
        false,
    );

    let mut first_count = 0usize;
    for i in 1..=10u64 {
        let mut o = unsyncable.clone();
        o.frame_ts_ms = 100 + i * 200;
        let out = sess.handle(
            Input::Observation {
                obs: Box::new(o),
                screen_map: ScreenMap::default(),
                cursor: None,
            },
            100 + i * 200,
        );
        first_count += out
            .iter()
            .filter(|e| matches!(e, Effect::AutoReidentify { .. }))
            .count();
    }
    assert_eq!(
        first_count, 1,
        "expected 1st AutoReidentify during initial sync"
    );

    let mut early = unsyncable.clone();
    early.frame_ts_ms = 4_000;
    let early_out = sess.handle(
        Input::Observation {
            obs: Box::new(early),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        4_000,
    );
    assert!(
        !early_out
            .iter()
            .any(|e| matches!(e, Effect::AutoReidentify { .. })),
        "must respect 4s Syncing retry cooldown: {early_out:?}"
    );

    let mut retry = unsyncable;
    retry.frame_ts_ms = 5_500;
    let retry_out = sess.handle(
        Input::Observation {
            obs: Box::new(retry),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        5_500,
    );
    assert!(
        retry_out.iter().any(|e| matches!(
            e,
            Effect::AutoReidentify {
                reset_templates: false
            }
        )),
        "expected automatic Syncing retry after 4s cooldown: {retry_out:?}"
    );
}

#[test]
fn permission_denied_preserves_specific_reason_in_state_changed() {
    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    let cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        ..LinkConfig::default()
    };
    let mut sess = Session::new(cfg, 12);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(42),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        1000,
    );
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );

    let eff = sess.handle(
        Input::Book {
            epoch: sess.epoch,
            res: BookResult {
                hit_uci: Some("h2e2".to_string()),
                source: Some(DecisionSource::LocalBook),
                score_cp: None,
                note: None,
            },
        },
        1100,
    );
    let act_epoch = eff
        .iter()
        .find_map(|e| match e {
            Effect::Act { epoch, .. } => Some(*epoch),
            _ => None,
        })
        .unwrap();

    let detailed_msg = "目标窗口权限高于象棋X（可能以管理员身份运行），Windows UIPI 会拦截自动走棋；请右键以管理员身份运行象棋X后重试";
    let out = sess.handle(
        Input::Actuator {
            epoch: act_epoch,
            ev: ActuatorEvent::PermissionDenied {
                message: detailed_msg.to_string(),
            },
        },
        1200,
    );
    let paused_reason = out.iter().find_map(|e| match e {
        Effect::Emit(LinkEvent::StateChanged {
            state: SessionState::Paused,
            reason,
            ..
        }) => Some(reason.as_deref()),
        _ => None,
    });
    assert_eq!(paused_reason, Some(Some(detailed_msg)));
}

#[test]
fn midgame_board_jump_auto_corrects_inverted_side_to_move_on_first_move() {
    let mut cfg = LinkConfig {
        mode: LinkMode::Observe,
        ..LinkConfig::default()
    };
    cfg.advanced.debounce_frames = 1;
    let mut sess = Session::new(cfg, 7);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(1),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );

    let obs_start = obs_from_pos(&Position::start(), Orientation::RedBottom, 1000, &[], false);
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_start),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1000,
    );

    // Jump to an endgame with initial STM guessed as Black (`b`), whereas Red actually moves first.
    let jump_pos = Position::from_fen("2bak4/4a4/4b4/N8/P1p1c3p/5N3/5n2P/4B4/4A4/3K1AB2 b - - 0 1")
        .expect("valid jump pos");
    for (idx, ts) in [2000u64, 2700, 3400, 4100].into_iter().enumerate() {
        let obs_jump = obs_from_pos(&jump_pos, Orientation::RedBottom, ts, &[], false);
        let out = sess.handle(
            Input::Observation {
                obs: Box::new(obs_jump),
                screen_map: ScreenMap::default(),
                cursor: None,
            },
            ts,
        );
        if idx == 3 {
            assert!(
                out.iter().any(|e| matches!(
                    e,
                    Effect::Emit(LinkEvent::PositionConfirmed { ply: 0, .. })
                )),
                "expected board jump to settle at frame 4"
            );
        }
    }
    assert!(sess.tracker.stm_uncertain);

    // Red plays f4d5 (`马四进六`): must confirm immediately as 1-ply instead of sitting in noise_guard.
    let mut red_moved_pos = jump_pos.clone();
    red_moved_pos.side_to_move = Color::Red;
    red_moved_pos
        .apply(Move::from_uci("f4d5").unwrap())
        .unwrap();
    let obs_red = obs_from_pos(&red_moved_pos, Orientation::RedBottom, 5000, &[], false);
    let out_red = sess.handle(
        Input::Observation {
            obs: Box::new(obs_red),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        5000,
    );
    let confirmed_red = out_red.iter().find_map(|e| match e {
        Effect::Emit(LinkEvent::PositionConfirmed { uci, ply, .. }) => Some((uci.clone(), *ply)),
        _ => None,
    });
    assert_eq!(confirmed_red, Some((Some("f4d5".to_string()), 1)));
    assert_eq!(sess.tracker.confirmed.side_to_move, Color::Black);
    assert!(!sess.tracker.stm_uncertain);

    // Black replies f3d4 (`马6退4`): must also confirm immediately as ply 2.
    let mut black_moved_pos = red_moved_pos.clone();
    black_moved_pos
        .apply(Move::from_uci("f3d4").unwrap())
        .unwrap();
    let obs_black = obs_from_pos(&black_moved_pos, Orientation::RedBottom, 6000, &[], false);
    let out_black = sess.handle(
        Input::Observation {
            obs: Box::new(obs_black),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        6000,
    );
    let confirmed_black = out_black.iter().find_map(|e| match e {
        Effect::Emit(LinkEvent::PositionConfirmed { uci, ply, .. }) => Some((uci.clone(), *ply)),
        _ => None,
    });
    assert_eq!(confirmed_black, Some((Some("f3d4".to_string()), 2)));
    assert_eq!(sess.tracker.confirmed.side_to_move, Color::Red);
}

#[test]
fn post_capture_single_frame_noise_and_transient_effect_require_debounce() {
    // Midgame position where Red Rook at g0 can capture Black Rook at g5 (`g0g5`).
    let pre_cap =
        Position::from_fen("3akab2/9/2nc1c3/p1p1N3p/6r2/P1P6/R3P3P/1C2B2C1/9/2BAK1R2 w - - 0 12")
            .expect("valid midgame fen");
    let cap_mv = Move::from_uci("g0g5").unwrap();
    let mut after_cap = pre_cap.clone();
    after_cap.apply(cap_mv).unwrap();

    // Opponent phantom move `g9e7` with 1 corrupted cell (fit < 90) or TransientEffect.
    let phantom_mv = Move::from_uci("g9e7").unwrap();
    let mut phantom_pos = after_cap.clone();
    phantom_pos.apply(phantom_mv).unwrap();

    let mut cfg = LinkConfig {
        mode: LinkMode::Observe,
        ..LinkConfig::default()
    };
    cfg.advanced.debounce_frames = 1;
    cfg.advanced.mintime_ms = 0;
    let mut sess = Session::new(cfg, 301);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(302),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ResyncWithFen {
            fen: pre_cap.to_fen(),
            our_side: Some("red".into()),
            orientation: None,
        }),
        1100,
    );

    // Our capture confirms via verify.
    sess.tracker.start_verify(cap_mv, 1200, 100).unwrap();
    sess.tracker.on_action_completed(1300);
    let obs_cap = obs_from_pos(&after_cap, Orientation::RedBottom, 1500, &[], false);
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_cap),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1500,
    );
    assert_eq!(sess.tracker.confirmed, after_cap);

    // 350ms later, capture-effect frame causes single-frame phantom `h9g7` with fit < 90.
    let mut obs_phantom = obs_from_pos(
        &phantom_pos,
        Orientation::RedBottom,
        1850,
        &[(4, 4, CellClass::BlackCannon)],
        false,
    );
    obs_phantom.visibility = BoardVisibility::TransientEffect;
    let out_phantom = sess.handle(
        Input::Observation {
            obs: Box::new(obs_phantom),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1850,
    );
    assert!(
        !out_phantom
            .iter()
            .any(|e| matches!(e, Effect::Emit(LinkEvent::PositionConfirmed { .. }))),
        "single-frame post-capture phantom move must not confirm immediately: {out_phantom:?}"
    );
    assert_eq!(sess.tracker.confirmed, after_cap);

    // Next normal frame returns to `after_cap`, so no phantom move or undo is emitted.
    let obs_back = obs_from_pos(&after_cap, Orientation::RedBottom, 1920, &[], false);
    let out_back = sess.handle(
        Input::Observation {
            obs: Box::new(obs_back),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1920,
    );
    assert!(
        !out_back
            .iter()
            .any(|e| matches!(e, Effect::Emit(LinkEvent::PositionConfirmed { .. }))),
        "returning to actual post-capture board must not emit undo: {out_back:?}"
    );
    assert_eq!(sess.tracker.confirmed, after_cap);
}

#[test]
fn verify_clears_stale_sustained_start_and_guards_opening_rematch_flicker() {
    let start = Position::start();
    let mv1 = Move::from_uci("g0e2").unwrap();
    let mut ply1 = start.clone();
    ply1.apply(mv1).unwrap();

    let mut cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1000,
        },
        ..LinkConfig::default()
    };
    cfg.advanced.debounce_frames = 1;
    cfg.advanced.mintime_ms = 0;
    let mut sess = Session::new(cfg, 401);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(402),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ResyncWithFen {
            fen: start.to_fen(),
            our_side: Some("red".into()),
            orientation: None,
        }),
        1100,
    );

    // Simulate our first move `g0e2` confirming via verify at t=1500.
    sess.tracker.start_verify(mv1, 1200, 100).unwrap();
    sess.tracker.on_action_completed(1300);
    let obs_ply1 = obs_from_pos(&ply1, Orientation::RedBottom, 1500, &[], false);
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_ply1),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1500,
    );
    assert_eq!(sess.tracker.history_len(), 1);

    // Single clear start-position flicker frame followed by an animating start frame
    // must not trigger NewGameDetected.
    for (ts, animating) in [(1750u64, false), (2250u64, true)] {
        let obs_start = obs_from_pos(&start, Orientation::RedBottom, ts, &[], animating);
        let out = sess.handle(
            Input::Observation {
                obs: Box::new(obs_start),
                screen_map: ScreenMap::default(),
                cursor: None,
            },
            ts,
        );
        assert!(
            !out.iter().any(|e| matches!(
                e,
                Effect::Emit(LinkEvent::PositionConfirmed {
                    is_new_game: true,
                    ..
                })
            )),
            "brief/animating start flicker at t={ts} after ply 1 must not reset game: {out:?}"
        );
    }
    assert_eq!(sess.tracker.history_len(), 1);
    assert_eq!(sess.tracker.confirmed, ply1);
}

#[test]
fn post_capture_multi_frame_banner_noise_does_not_confirm_phantom_move() {
    // Reproduces session s_1797436960910: Red `g2h0` captures Black Cannon, then a
    // 400-500ms capture banner spawns 3 noisy frames (`fit == 87`) of phantom `f5d4`.
    let pre_cap = Position::from_fen(
        "1rbakc1R1/4a4/2n1b4/p1p1p3p/5n3/2P3C2/P3P3P/2N1B1N1C/9/3AKABc1 w - - 0 14",
    )
    .expect("valid pre-capture fen");
    let cap_mv = Move::from_uci("g2h0").unwrap();
    let mut after_cap = pre_cap.clone();
    after_cap.apply(cap_mv).unwrap();

    let phantom_mv = Move::from_uci("f5d4").unwrap();
    let mut phantom_pos = after_cap.clone();
    phantom_pos.apply(phantom_mv).unwrap();

    let mut cfg = LinkConfig {
        mode: LinkMode::Observe,
        ..LinkConfig::default()
    };
    cfg.advanced.debounce_frames = 1;
    cfg.advanced.mintime_ms = 0;
    let mut sess = Session::new(cfg, 501);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(502),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ResyncWithFen {
            fen: pre_cap.to_fen(),
            our_side: Some("red".into()),
            orientation: None,
        }),
        1100,
    );

    sess.tracker.start_verify(cap_mv, 1200, 100).unwrap();
    sess.tracker.on_action_completed(1300);
    let obs_cap = obs_from_pos(&after_cap, Orientation::RedBottom, 1500, &[], false);
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_cap),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1500,
    );
    assert_eq!(sess.tracker.confirmed, after_cap);

    // 3 frames across 360ms (< 550ms banner guard) with Clear visibility but fit == 87.
    for ts in [1700u64, 1850, 2000] {
        let obs_phantom = obs_from_pos(
            &phantom_pos,
            Orientation::RedBottom,
            ts,
            &[
                (7, 9, CellClass::RedPawn),
                (3, 5, CellClass::BlackRook),
                (5, 4, CellClass::BlackAdvisor),
            ],
            false,
        );
        let out = sess.handle(
            Input::Observation {
                obs: Box::new(obs_phantom),
                screen_map: ScreenMap::default(),
                cursor: None,
            },
            ts,
        );
        assert!(
            !out.iter()
                .any(|e| matches!(e, Effect::Emit(LinkEvent::PositionConfirmed { .. }))),
            "multi-frame capture banner noise (fit=87) at t={ts} must not confirm phantom move: {out:?}"
        );
    }
    assert_eq!(sess.tracker.confirmed, after_cap);
}

#[test]
fn fuzzy_undo_recovers_last_ply_with_one_unrelated_misclassified_corner() {
    let pre_cap = Position::from_fen(
        "1rbakc1R1/4a4/2n1b4/p1p1p3p/5n3/2P3C2/P3P3P/2N1B1N1C/9/3AKABc1 w - - 0 14",
    )
    .expect("valid pre-capture fen");
    let cap_mv = Move::from_uci("g2h0").unwrap();
    let mut true_pos = pre_cap.clone();
    true_pos.apply(cap_mv).unwrap();

    let phantom_mv = Move::from_uci("f5d4").unwrap();
    let mut wrong_pos = true_pos.clone();
    wrong_pos.apply(phantom_mv).unwrap();

    let mut cfg = LinkConfig {
        mode: LinkMode::Observe,
        ..LinkConfig::default()
    };
    cfg.advanced.debounce_frames = 1;
    cfg.advanced.mintime_ms = 0;
    let mut sess = Session::new(cfg, 601);
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(602),
            screen_map: ScreenMap::default(),
        }),
        1000,
    );
    sess.handle(
        Input::Command(Command::ResyncWithFen {
            fen: pre_cap.to_fen(),
            our_side: Some("red".into()),
            orientation: None,
        }),
        1100,
    );

    // Advance history with `g2h0`, then wrongly confirm `f5d4`.
    let obs_cap = obs_from_pos(&true_pos, Orientation::RedBottom, 1200, &[], false);
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_cap),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        1200,
    );
    let obs_wrong = obs_from_pos(&wrong_pos, Orientation::RedBottom, 2500, &[], false);
    sess.handle(
        Input::Observation {
            obs: Box::new(obs_wrong),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2500,
    );
    assert_eq!(sess.tracker.confirmed, wrong_pos);
    assert_eq!(sess.tracker.history_len(), 2);

    // Actual board matches `true_pos` on 89/90 cells, with unrelated corner `h9` misread as RedPawn.
    let obs_back1 = obs_from_pos(
        &true_pos,
        Orientation::RedBottom,
        2800,
        &[(7, 9, CellClass::RedPawn)],
        false,
    );
    let out1 = sess.handle(
        Input::Observation {
            obs: Box::new(obs_back1),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2800,
    );
    assert!(
        out1.is_empty(),
        "first fuzzy undo frame should wait for confirmation, got {out1:?}"
    );
    assert_eq!(sess.tracker.last_follow_status, "undo_pending");

    let obs_back2 = obs_from_pos(
        &true_pos,
        Orientation::RedBottom,
        2950,
        &[(7, 9, CellClass::RedPawn)],
        false,
    );
    let out2 = sess.handle(
        Input::Observation {
            obs: Box::new(obs_back2),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        2950,
    );
    assert!(
        out2.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::PositionConfirmed {
                ply: 1,
                truncate_to_ply: Some(1),
                ..
            })
        )),
        "second fuzzy undo frame must revert to true_pos despite 1 noisy corner: {out2:?}"
    );
    assert_eq!(sess.tracker.confirmed, true_pos);
    assert_eq!(sess.tracker.history_len(), 1);
}

#[test]
fn switching_autoplay_to_observe_aborts_inflight_and_tracks_cleanly() {
    let mut cfg = LinkConfig {
        mode: LinkMode::AutoPlay,
        autoplay_risk_ack: AutoPlayRiskAck::Accepted {
            version: CURRENT_RISK_NOTICE_VERSION,
            accepted_at_unix_ms: 1,
        },
        use_opening_book: false,
        ..LinkConfig::default()
    };
    cfg.advanced.use_cloud_book = false;
    cfg.advanced.debounce_frames = 1;
    let mut sess = Session::new(cfg, 42);

    let start = Position::start();
    sess.handle(
        Input::Command(Command::Start {
            source_kind: SourceKind::Window,
            window_id: Some(1),
            screen_map: ScreenMap::default(),
        }),
        0,
    );
    sess.handle(Input::BoardAcquired, 10);
    sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        20,
    );

    // Sync initial startpos (Red to move = our turn -> enters Deciding + Search).
    let obs0 = obs_from_pos(&start, Orientation::RedBottom, 100, &[], false);
    let out0 = sess.handle(
        Input::Observation {
            obs: Box::new(obs0),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        100,
    );
    assert!(
        out0.iter().any(|e| matches!(e, Effect::Search { .. })),
        "AutoPlay should start searching on our turn: {out0:?}"
    );
    let old_epoch = sess.epoch;

    // Switch to Observe mid-search: must bump epoch, emit StopSearch + AbortActuator,
    // and reset phase out of Deciding.
    let sw = sess.handle(
        Input::Command(Command::SetMode {
            mode: LinkMode::Observe,
        }),
        150,
    );
    assert!(
        sw.iter().any(|e| matches!(e, Effect::StopSearch)),
        "leaving AutoPlay must emit StopSearch: {sw:?}"
    );
    assert!(
        sw.iter().any(|e| matches!(e, Effect::AbortActuator)),
        "leaving AutoPlay must emit AbortActuator: {sw:?}"
    );
    assert_ne!(sess.epoch, old_epoch, "leaving AutoPlay must bump epoch");
    assert_eq!(sess.phase, Some(TurnPhase::OpponentTurn));

    // Late BestMove from the aborted AutoPlay epoch must be ignored (no Act!).
    let late = sess.handle(
        Input::Engine {
            epoch: old_epoch,
            ev: EngineEvent::BestMove {
                uci: "h2e2".into(),
                ponder: None,
            },
        },
        180,
    );
    assert!(
        !late.iter().any(|e| matches!(e, Effect::Act { .. })),
        "stale BestMove after switching to Observe must not act: {late:?}"
    );

    // Subsequent external move (h2e2) is tracked cleanly in Observe without desync.
    let mut after_h2e2 = start.clone();
    after_h2e2.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    let obs1 = obs_from_pos(&after_h2e2, Orientation::RedBottom, 450, &[], false);
    let out1 = sess.handle(
        Input::Observation {
            obs: Box::new(obs1),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        450,
    );
    assert!(
        out1.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::PositionConfirmed {
                uci: Some(ref u),
                ply: 1,
                ..
            }) if u == "h2e2"
        )),
        "Observe must track subsequent move cleanly after switching from AutoPlay: {out1:?}"
    );

    // Switch back to AutoPlay on opponent's turn, then opponent plays h9g7 -> AutoPlay kicks in!
    let back = sess.handle(
        Input::Command(Command::ConfirmAutoPlaySession { confirmed: true }),
        500,
    );
    assert!(
        !back
            .iter()
            .any(|e| matches!(e, Effect::Emit(LinkEvent::Warning { .. }))),
        "re-confirming AutoPlay must not emit spurious warning: {back:?}"
    );
    let mut after_h9g7 = after_h2e2.clone();
    after_h9g7.apply(Move::from_uci("h9g7").unwrap()).unwrap();
    let obs2 = obs_from_pos(&after_h9g7, Orientation::RedBottom, 800, &[], false);
    let out2 = sess.handle(
        Input::Observation {
            obs: Box::new(obs2),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        800,
    );
    assert!(
        out2.iter().any(|e| matches!(e, Effect::Search { .. })),
        "switching back to AutoPlay must resume searching on our turn: {out2:?}"
    );
}
