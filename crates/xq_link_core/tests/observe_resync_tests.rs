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
