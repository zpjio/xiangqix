fn main() {
    let env = std::env::var("XIANGQIX_ENGINE").unwrap_or_default();
    println!("env={env}");
    let mut cfg = xq_uci_host_desktop::EngineConfig::new(std::path::PathBuf::from(&env));
    // Optional engine working dir (e.g. NNUE location); no machine-specific
    // defaults — pass XIANGQIX_ENGINES_DIR when the engine needs one.
    cfg.working_dir = std::env::var("XIANGQIX_ENGINES_DIR")
        .ok()
        .filter(|d| !d.is_empty())
        .map(std::path::PathBuf::from);
    let mut host = match xq_uci_host_desktop::EngineHost::start(cfg) {
        Ok(h) => h,
        Err(e) => {
            println!("start err: {e:?}");
            return;
        }
    };
    println!("started");
    host.set_option("MultiPV", "3").ok();
    host.position_fen(
        "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1",
        &[],
    )
    .ok();
    host.go_infinite().ok();
    for _ in 0..40 {
        if let Ok(Some(line)) = host.poll_line(std::time::Duration::from_millis(100)) {
            match line {
                xq_uci_wire::EngineLine::Info(i) => println!(
                    "info depth={:?} nps={:?} pv={:?}",
                    i.depth,
                    i.nps,
                    i.pv.first()
                ),
                xq_uci_wire::EngineLine::BestMove(b) => {
                    println!("bestmove {}", b.mv);
                    break;
                }
                _ => {}
            }
        }
    }
    let _ = host.quit();
}
