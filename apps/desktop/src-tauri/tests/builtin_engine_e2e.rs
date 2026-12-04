use std::time::{Duration, Instant};

use xq_rules::{Move, Position, START_FEN};
use xq_uci_host_desktop::{EngineConfig, EngineHost, EngineProtocol};
use xq_uci_wire::EngineLine;

fn assert_legal_move(fen: &str, uci: &str) {
    let mv = Move::from_uci(uci).unwrap_or_else(|| panic!("invalid UCI move '{uci}' for {fen}"));
    let pos = Position::from_fen(fen).expect("valid FEN");
    let legal = pos.legal_moves();
    assert!(
        legal.contains(&mv),
        "move '{uci}' is not legal in FEN '{fen}'"
    );
}

#[test]
fn builtin_engine_binary_supports_multipv_play_and_review() {
    let mut cfg = EngineConfig::new(env!("CARGO_BIN_EXE_xiangqix-desktop"));
    cfg.args = vec!["--builtin-engine".to_string()];
    cfg.protocol_preference = Some(EngineProtocol::Uci);
    cfg.auto_restart = false;

    let mut host = EngineHost::start(cfg).unwrap_or_else(|e| {
        panic!(
            "start builtin engine subprocess failed: {e}; \
             a stale `xiangqix-desktop --builtin-engine` child from an earlier run may still hold the pipe"
        )
    });
    assert_eq!(host.protocol(), EngineProtocol::Uci);
    assert!(
        host.engine_name()
            .unwrap_or_default()
            .starts_with("XiangqiX Engine"),
        "unexpected engine name: {:?}",
        host.engine_name()
    );

    // 1. Live MultiPV 3 infinite streaming + async stop.
    host.set_option("MultiPV", "3").expect("set MultiPV 3");
    host.position_fen(START_FEN, &[]).expect("set startpos");
    host.go_infinite().expect("start go infinite");

    let ctrl = host.control();
    let deadline = Instant::now() + Duration::from_secs(8);
    let mut max_depth = 0u32;
    let mut seen_multipv_2 = false;
    let mut stopped = false;
    let mut infinite_bestmove = None;

    while Instant::now() < deadline {
        match host.poll_line(Duration::from_millis(50)) {
            Ok(Some(EngineLine::Info(info))) => {
                if let Some(d) = info.depth {
                    max_depth = max_depth.max(d);
                }
                if info.multipv.unwrap_or(1) >= 2 && !info.pv.is_empty() {
                    seen_multipv_2 = true;
                }
                if !stopped && max_depth >= 4 && seen_multipv_2 {
                    ctrl.stop().expect("send async stop");
                    stopped = true;
                }
            }
            Ok(Some(EngineLine::BestMove(bm))) => {
                infinite_bestmove = Some(bm);
                break;
            }
            Ok(Some(_)) | Ok(None) => {}
            Err(e) => panic!("poll_line failed during infinite stream: {e}"),
        }
    }

    if !stopped {
        let _ = ctrl.stop();
    }
    let infinite_bm = infinite_bestmove.expect("expected bestmove after go infinite + stop");
    assert!(
        max_depth >= 4,
        "expected infinite search to reach depth >= 4, got {max_depth}"
    );
    assert!(seen_multipv_2, "expected MultiPV >= 2 PV line in output");
    assert_legal_move(START_FEN, &infinite_bm.mv);

    // 2. Play-vs-engine timed search (`movetime`).
    host.set_option("MultiPV", "1").expect("set MultiPV 1");
    let play_fen = "r1bakab1r/9/1cn2nc2/p1p1p1p1p/9/2P6/P3P1P1P/1C2C1N2/9/RNBAKABR1 b - - 1 2";
    host.position_fen(play_fen, &[]).expect("set play position");
    let (play_bm, play_infos) = host
        .go_movetime_infos(150, Duration::from_secs(5))
        .expect("go movetime");
    assert!(
        !play_infos.is_empty(),
        "expected info lines during movetime search"
    );
    assert_legal_move(play_fen, &play_bm.mv);

    // 3. Whole-game review sequential scan.
    host.new_game().expect("ucinewgame before review");
    let mut pos = Position::from_fen(START_FEN).expect("startpos");
    let fen_0 = pos.to_fen();
    pos.apply(Move::from_uci("h2e2").expect("h2e2"))
        .expect("apply h2e2");
    let fen_1 = pos.to_fen();
    pos.apply(Move::from_uci("h9g7").expect("h9g7"))
        .expect("apply h9g7");
    let fen_2 = pos.to_fen();

    for fen in [fen_0, fen_1, fen_2] {
        host.position_fen(&fen, &[]).expect("set review position");
        let (bm, infos) = host
            .go_thinktype(1, 0, 4, Duration::from_secs(5))
            .expect("go depth 4 for review");
        assert!(
            infos.iter().any(|i| i.score.is_some()),
            "expected scored info line for review FEN '{fen}'"
        );
        assert_legal_move(&fen, &bm.mv);
    }

    host.quit().expect("quit builtin engine");
}
