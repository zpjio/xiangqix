use xq_link_core::config::{LinkConfig, LinkMode};
use xq_link_core::event::{Command, Effect, Input, LinkEvent, PauseReason};
use xq_link_core::session::Session;
use xq_link_core::tracker::{GameTracker, TrackerAction};
use xq_link_vision::{
    BoardGeometry, BoardVisibility, CellClass, CellDist, FrameQuality, Observation, Orientation,
    RecognizerUsed, ScreenMap,
};
use xq_rules::{Color, Move, Position, Square, FILES, RANKS};

fn obs_from_pos(pos: &Position, orient: Orientation, ts_ms: u64) -> Observation {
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
        orientation: orient,
        quality: FrameQuality {
            blur_score: 120.0,
            mean_luma: 130.0,
            is_exposed_bad: false,
            motion_energy: 0.0,
            is_animating: false,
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

#[test]
fn resync_with_fen_restores_capture_rate_and_recovers_opposite_stm() {
    let cfg = LinkConfig {
        mode: LinkMode::Observe,
        ..Default::default()
    };
    let mut sess = Session::new(cfg, 991);

    let pause_out = sess.handle(
        Input::Command(Command::Pause {
            reason: PauseReason::Manual,
        }),
        100,
    );
    assert!(
        pause_out
            .iter()
            .any(|e| matches!(e, Effect::SetFrameRate(rate) if rate.fps <= 1)),
        "Pause should lower frame rate to 1 fps: {pause_out:?}"
    );

    let midgame_fen = "3rkabr1/4a4/1c2b1n2/4p1p1p/p1pN5/6Pc1/n1P1P3P/N3C4/C2R5/2BAKABR1 w - - 0 1";
    let resync_out = sess.handle(
        Input::Command(Command::ResyncWithFen {
            fen: midgame_fen.into(),
            our_side: Some("red".into()),
            orientation: Some(Orientation::RedBottom),
        }),
        200,
    );
    assert!(
        resync_out
            .iter()
            .any(|e| matches!(e, Effect::SetFrameRate(rate) if rate.fps > 1)),
        "ResyncWithFen from Paused must restore Tracking frame rate (> 1 fps): {resync_out:?}"
    );
    assert!(
        sess.tracker.stm_uncertain,
        "midgame ResyncWithFen must mark stm_uncertain = true"
    );

    // Actual side to move on the external board is Black: Black plays b7b5.
    let mut black_turn = Position::from_fen(midgame_fen).unwrap();
    black_turn.side_to_move = Color::Black;
    let mut after_b7b5 = black_turn.clone();
    after_b7b5.apply(Move::from_uci("b7b5").unwrap()).unwrap();

    let obs = obs_from_pos(&after_b7b5, Orientation::RedBottom, 450);
    let out = sess.handle(
        Input::Observation {
            obs: Box::new(obs),
            screen_map: ScreenMap::default(),
            cursor: None,
        },
        450,
    );
    assert!(
        out.iter().any(|e| matches!(
            e,
            Effect::Emit(LinkEvent::PositionConfirmed {
                uci: Some(ref u),
                ..
            }) if u == "b7b5"
        )),
        "Observe must confirm opposite-side 1-ply move b7b5 immediately after midgame ResyncWithFen: {out:?}"
    );
}

#[test]
fn sustained_opposite_stm_recovers_even_when_stm_uncertain_is_false() {
    let midgame_fen = "3rkabr1/4a4/1c2b1n2/4p1p1p/p1pN5/6Pc1/n1P1P3P/N3C4/C2R5/2BAKABR1 w - - 0 1";
    let pos = Position::from_fen(midgame_fen).unwrap();
    let mut tracker = GameTracker::new(1, 0);
    tracker.force_resync(pos.clone(), Color::Red, Orientation::RedBottom);
    assert!(!tracker.stm_uncertain);

    let mut black_turn = pos.clone();
    black_turn.side_to_move = Color::Black;
    let mut after_b7b5 = black_turn.clone();
    after_b7b5.apply(Move::from_uci("b7b5").unwrap()).unwrap();

    let obs1 = obs_from_pos(&after_b7b5, Orientation::RedBottom, 1000);
    let a1 = tracker.on_observation(&obs1, 1000);
    assert!(
        matches!(a1, TrackerAction::None),
        "first opposite-STM frame should wait for stability: {a1:?}"
    );

    let obs2 = obs_from_pos(&after_b7b5, Orientation::RedBottom, 1600);
    let a2 = tracker.on_observation(&obs2, 1600);
    assert!(
        matches!(a2, TrackerAction::MovesConfirmed { ref steps, .. } if steps.len() == 1 && steps[0].mv.to_uci() == "b7b5"),
        "sustained clean opposite-STM 1-ply move must recover instead of deadlocking in noise_guard: {a2:?}"
    );
}

#[test]
fn engine_position_history_anchors_after_opposite_stm_turn_flip() {
    let mut tracker = GameTracker::new(1, 0);
    let start = Position::start();
    tracker.force_resync(start.clone(), Color::Black, Orientation::BlackBottom);

    // Ply 1: Red plays h2e2 normally.
    let mut p1 = start.clone();
    p1.apply(Move::from_uci("h2e2").unwrap()).unwrap();
    let a1 = tracker.on_observation(&obs_from_pos(&p1, Orientation::BlackBottom, 1000), 1000);
    assert!(matches!(a1, TrackerAction::MovesConfirmed { .. }));

    // Ply 2: Red moves AGAIN (b0c2) via sustained opposite-STM recovery (reproduces Game 2 ply 10->11).
    let mut p1_red = p1.clone();
    p1_red.side_to_move = Color::Red;
    let mut p2 = p1_red.clone();
    p2.apply(Move::from_uci("b0c2").unwrap()).unwrap();
    let _ = tracker.on_observation(&obs_from_pos(&p2, Orientation::BlackBottom, 2000), 2000);
    let a2 = tracker.on_observation(&obs_from_pos(&p2, Orientation::BlackBottom, 2600), 2600);
    assert!(matches!(a2, TrackerAction::MovesConfirmed { .. }));
    assert_eq!(tracker.history.len(), 2);

    // Right after the discontinuity, engine_position_history must NOT emit [h2e2, b0c2] from startpos!
    let (anchor2, moves2) = tracker.engine_position_history();
    assert!(
        moves2.is_empty(),
        "discontinuous tail must anchor to confirmed FEN"
    );
    assert_eq!(anchor2, tracker.confirmed.to_fen());

    // Ply 3: Black plays h9g7, Ply 4: Red plays a0b0 (b0 vacated by b0c2).
    let mut p3 = p2.clone();
    p3.apply(Move::from_uci("h9g7").unwrap()).unwrap();
    let a3 = tracker.on_observation(&obs_from_pos(&p3, Orientation::BlackBottom, 3200), 3200);
    assert!(matches!(a3, TrackerAction::MovesConfirmed { .. }));

    let mut p4 = p3.clone();
    p4.apply(Move::from_uci("a0b0").unwrap()).unwrap();
    let a4 = tracker.on_observation(&obs_from_pos(&p4, Orientation::BlackBottom, 3800), 3800);
    assert!(matches!(a4, TrackerAction::MovesConfirmed { .. }));
    assert_eq!(tracker.history.len(), 4);

    // Post-discontinuity suffix [h9g7, a0b0] must replay cleanly from anchor p2 to confirmed p4.
    let (anchor4, moves4) = tracker.engine_position_history();
    assert_eq!(moves4, vec!["h9g7".to_string(), "a0b0".to_string()]);
    let mut replayed = Position::from_fen(&anchor4).unwrap();
    for uci in &moves4 {
        replayed.apply(Move::from_uci(uci).unwrap()).unwrap();
    }
    assert_eq!(
        replayed.to_fen().split_whitespace().next(),
        tracker.confirmed.to_fen().split_whitespace().next()
    );
    assert_eq!(replayed.side_to_move, tracker.confirmed.side_to_move);
}

#[test]
fn initial_sync_rejects_occluded_low_conf_board_even_when_setup_valid() {
    // Real occluded board from Windows session s_1798265712475 that accidentally satisfied validate_setup.
    let bogus_fen = "5k1PP/1PP6/9/2c1r4/8N/1nPn1c2r/3C1p1p1/3KC4/1Rp1p2N1/4pA2R w - - 0 1";
    let bogus_pos = Position::from_fen(bogus_fen).unwrap();
    assert!(bogus_pos.validate_setup().is_ok());

    let mut obs = obs_from_pos(&bogus_pos, Orientation::RedBottom, 1000);
    obs.mean_confidence = 0.75;
    obs.visibility = BoardVisibility::Occluded {
        unreadable_cells: 21,
    };
    // Lower confidence on 6 squares to mirror the real popup-occluded observation.
    for sq_str in ["h4", "h1", "e0", "d2", "h6", "h3"] {
        let sq = Square::from_uci(sq_str).unwrap();
        let cls = CellClass::from_piece(bogus_pos.get(sq));
        let mut probs = [0.045f32; 15];
        probs[cls.index()] = 0.37;
        obs.cells[sq.rank as usize][sq.file as usize] = CellDist { probs };
    }

    let mut tracker = GameTracker::new(1, 0);
    let action = tracker.on_observation(&obs, 1000);
    assert!(
        matches!(action, TrackerAction::None),
        "occluded/low-conf board must NOT be confirmed during initial sync: {action:?}"
    );
    assert!(!tracker.synced);
}
