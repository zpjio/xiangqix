//! Real `tract-onnx` 0.21 Vision v2 loader, accuracy verifier, and CPU latency benchmark.
//!
//! Usage:
//!   cargo run --release -p xq_link_vision --features ai --example bench_onnx -- \
//!     --loc-onnx /tmp/xq_vision_v2_smoke/out/xq-board-loc-320-v2.onnx \
//!     --grid-onnx /tmp/xq_vision_v2_smoke/out/xq-board-grid-64-v2.onnx \
//!     --dataset /tmp/xq_vision_v2_smoke/val_ood \
//!     --iters 5

#[cfg(not(feature = "ai"))]
fn main() {
    eprintln!("Rebuild with `--features ai` to run tract-onnx bench_onnx.");
}

#[cfg(feature = "ai")]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    use std::fs;
    use std::path::PathBuf;
    use std::time::Instant;

    use serde::Deserialize;
    use xq_link_vision::{
        decode_constrained_board, BoardCornerBackend, BoardGeometry, BoardGridBackend, Orientation,
        RgbaFrame, TractBoardCornerLocator, TractBoardGridRecognizer, DEFAULT_BOARD_GRID_INPUT,
        DEFAULT_BOARD_LOC_INPUT,
    };
    use xq_rules::{Position, Square};

    #[derive(Deserialize)]
    struct Sidecar {
        #[serde(default)]
        has_board: Option<bool>,
        fen: Option<String>,
        corners: Option<[[f64; 2]; 4]>,
        corners_8: Option<[[f64; 2]; 8]>,
        orientation: Option<String>,
    }

    let args: Vec<String> = std::env::args().collect();
    let mut loc_onnx: Option<PathBuf> = None;
    let mut grid_onnx: Option<PathBuf> = None;
    let mut dataset: Option<PathBuf> = None;
    let mut iters: usize = 5;

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--loc-onnx" => {
                loc_onnx = Some(PathBuf::from(&args[i + 1]));
                i += 2;
            }
            "--grid-onnx" => {
                grid_onnx = Some(PathBuf::from(&args[i + 1]));
                i += 2;
            }
            "--dataset" => {
                dataset = Some(PathBuf::from(&args[i + 1]));
                i += 2;
            }
            "--iters" => {
                iters = args[i + 1].parse().unwrap_or(5).max(1);
                i += 2;
            }
            _ => {
                i += 1;
            }
        }
    }

    let dataset = dataset.ok_or("missing --dataset <dir>")?;
    let mut loc = match loc_onnx {
        Some(ref p) => {
            let t0 = Instant::now();
            let l = TractBoardCornerLocator::load_onnx(p, "bench-loc", DEFAULT_BOARD_LOC_INPUT)?;
            println!(
                "Loaded Stage 1 `tract-onnx` ({}) in {:.1}ms",
                p.display(),
                t0.elapsed().as_secs_f64() * 1000.0
            );
            Some(l)
        }
        None => None,
    };
    let mut grid = match grid_onnx {
        Some(ref p) => {
            let t0 = Instant::now();
            let g = TractBoardGridRecognizer::load_onnx(p, "bench-grid", DEFAULT_BOARD_GRID_INPUT)?;
            println!(
                "Loaded Stage 2 `tract-onnx` ({}) in {:.1}ms",
                p.display(),
                t0.elapsed().as_secs_f64() * 1000.0
            );
            Some(g)
        }
        None => None,
    };

    let meta_dir = dataset.join("meta");
    let mut meta_files: Vec<PathBuf> = fs::read_dir(&meta_dir)?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().is_some_and(|ext| ext == "json"))
        .collect();
    meta_files.sort();

    let mut loc_ms = Vec::new();
    let mut grid_ms = Vec::new();
    let mut corner_errs = Vec::new();
    let mut cell_ok = 0usize;
    let mut cell_tot = 0usize;
    let mut fen_exact = 0usize;
    let mut boards = 0usize;
    let mut neg_tot = 0usize;
    let mut neg_fp = 0usize;

    for mp in meta_files {
        let stem = mp.file_stem().unwrap().to_string_lossy();
        let img_path = dataset.join("images").join(format!("{stem}.png"));
        if !img_path.is_file() {
            continue;
        }
        let meta: Sidecar = serde_json::from_str(&fs::read_to_string(&mp)?)?;
        let frame = RgbaFrame::from_file(&img_path)?;
        let is_neg = meta.has_board == Some(false);

        let mut pred_geom: Option<BoardGeometry> = None;
        if let Some(ref mut l) = loc {
            let mut last = None;
            for it in 0..iters {
                let t0 = Instant::now();
                let res = l.locate(&frame)?;
                if it > 0 || iters == 1 {
                    loc_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
                }
                last = Some(res);
            }
            let res = last.unwrap();
            if is_neg {
                neg_tot += 1;
                if res.board_score >= 0.5 {
                    neg_fp += 1;
                }
                continue;
            }
            if let Some(c8) = meta.corners_8 {
                let err: f64 = c8
                    .iter()
                    .zip(res.corners_8.iter())
                    .map(|(a, b)| ((a[0] - b.0).powi(2) + (a[1] - b.1).powi(2)).sqrt())
                    .sum::<f64>()
                    / 8.0;
                corner_errs.push(err);
            }
            pred_geom = res.geometry;
        } else if is_neg {
            continue;
        }

        let Some(ref mut g) = grid else { continue };
        let Some(fen) = meta.fen else { continue };
        let gt_pos = Position::from_fen(&fen)?;
        let orientation = if meta.orientation.as_deref() == Some("black_bottom") {
            Orientation::BlackBottom
        } else {
            Orientation::RedBottom
        };
        let geom = pred_geom
            .or_else(|| {
                meta.corners_8
                    .map(|c| c.map(|p| (p[0], p[1])))
                    .and_then(BoardGeometry::from_eight_keypoints)
            })
            .or_else(|| {
                meta.corners
                    .map(|c| c.map(|p| (p[0], p[1])))
                    .and_then(BoardGeometry::from_four_corners)
            });
        let Some(geom) = geom else { continue };

        let mut last = None;
        for it in 0..iters {
            let t0 = Instant::now();
            let pred = g.recognize_board(&frame, &geom, orientation)?;
            if it > 0 || iters == 1 {
                grid_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
            }
            last = Some(pred);
        }
        let pred = last.unwrap();
        let dec = decode_constrained_board(&pred.cells, Some(pred.orient_probs), orientation);
        let mut all_ok = true;
        for r in 0..10u8 {
            for f in 0..9u8 {
                let sq = Square::new(f, r).unwrap();
                let gt_cls = xq_link_vision::CellClass::from_piece(gt_pos.get(sq));
                cell_tot += 1;
                if dec.classes[r as usize][f as usize] == gt_cls {
                    cell_ok += 1;
                } else {
                    all_ok = false;
                }
            }
        }
        boards += 1;
        if all_ok {
            fen_exact += 1;
        }
    }

    let pct = |xs: &mut Vec<f64>, q: f64| -> f64 {
        if xs.is_empty() {
            return 0.0;
        }
        xs.sort_by(f64::total_cmp);
        xs[((xs.len() - 1) as f64 * q).round() as usize]
    };

    if loc.is_some() {
        let mean_e = if corner_errs.is_empty() {
            0.0
        } else {
            corner_errs.iter().sum::<f64>() / corner_errs.len() as f64
        };
        println!(
            "Stage 1 (tract-onnx): mean_err={mean_e:.2}px p50={:.2}ms p95={:.2}ms neg_fpr={neg_fp}/{neg_tot}",
            pct(&mut loc_ms, 0.50),
            pct(&mut loc_ms, 0.95)
        );
    }
    if grid.is_some() && boards > 0 {
        println!(
            "Stage 2 (tract-onnx): boards={boards} cell_acc={:.2}% fen_exact={:.2}% p50={:.2}ms p95={:.2}ms",
            cell_ok as f64 / cell_tot.max(1) as f64 * 100.0,
            fen_exact as f64 / boards as f64 * 100.0,
            pct(&mut grid_ms, 0.50),
            pct(&mut grid_ms, 0.95)
        );
    }
    Ok(())
}
