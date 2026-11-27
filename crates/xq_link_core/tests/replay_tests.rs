use xq_link_core::config::{AutoPlayRiskAck, LinkConfig, LinkMode, CURRENT_RISK_NOTICE_VERSION};
use xq_link_core::decode::{decode_observation, DecodeConfig, DecodeOutcome};
use xq_link_core::event::{
    ActuatorEvent, BookResult, Command, DecisionSource, Effect, EngineEvent, Input, LinkEvent,
    SessionState, SourceKind,
};
use xq_link_core::session::Session;
use xq_link_core::time::{ComplexityInputs, TimeControl, TimeManager};
use xq_link_vision::{
    BoardGeometry, CellClass, CellDist, FrameQuality, Observation, Orientation, RecognizerUsed,
    ScreenMap,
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
    }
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

    // Animation frame during verify is rejected cleanly
    let mut after_h2e2 = Position::start();
    after_h2e2.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    let anim_obs = obs_from_pos(&after_h2e2, Orientation::RedBottom, 1600, &[], true);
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
    for ts in [100u64, 450, 800, 1150, 1550] {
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
