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

    // Opponent undoes back to start position => UndoDetected
    let undo_eff = sess.handle(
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

    // 2) Start in Observe on RedBottom, let initial engine decision finish without Act,
    //    then confirm AutoPlay mid-turn => must immediately re-kick our turn!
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
    let ep1 = init_eff
        .iter()
        .find_map(|e| match e {
            Effect::Search(req) => Some(req.epoch),
            _ => None,
        })
        .expect("initial observe search");
    sess.handle(
        Input::Engine {
            epoch: ep1,
            ev: EngineEvent::BestMove {
                uci: "h2e2".to_string(),
                ponder: None,
            },
        },
        250,
    );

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
