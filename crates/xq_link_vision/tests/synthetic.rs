use std::time::{SystemTime, UNIX_EPOCH};

use xq_link_vision::autolabel::{export_sample, AutoLabelMeta};
use xq_link_vision::detector::{Detection, DetectorOutput, MockDetector};
use xq_link_vision::fusion::{HybridRecognizer, RecognitionStrategy, RecognizerUsed};
use xq_link_vision::geometry::{BoardGeometry, Orientation};
use xq_link_vision::image::RgbaFrame;
use xq_link_vision::locate::{BoardLocator, RoiTracker};
use xq_link_vision::template::{CellClass, TemplateBank, TemplateClassifier};
use xq_rules::{Color, Move, PieceKind, Position, Square, FILES, RANKS};

#[derive(Clone, Copy)]
struct Theme {
    bg: [u8; 3],
    board: [u8; 3],
    line: [u8; 3],
    disc: [u8; 3],
    disc_rim: [u8; 3],
    red_ink: [u8; 3],
    black_ink: [u8; 3],
}

const LIGHT_THEME: Theme = Theme {
    bg: [36, 38, 42],
    board: [222, 186, 130],
    line: [72, 48, 28],
    disc: [246, 234, 206],
    disc_rim: [125, 92, 54],
    red_ink: [196, 32, 32],
    black_ink: [28, 30, 36],
};

const DARK_THEME: Theme = Theme {
    bg: [18, 20, 24],
    board: [46, 52, 64],
    line: [130, 145, 168],
    disc: [72, 78, 92],
    disc_rim: [170, 182, 200],
    red_ink: [232, 82, 72],
    black_ink: [228, 234, 244],
};

#[allow(clippy::too_many_arguments)]
fn render_board(
    pos: &Position,
    orientation: Orientation,
    theme: Theme,
    width: u32,
    height: u32,
    x0: f64,
    y0: f64,
    dx: f64,
    dy: f64,
    noise_amp: i16,
) -> RgbaFrame {
    let mut data = vec![0u8; width as usize * height as usize * 4];
    for y in 0..height {
        for x in 0..width {
            let idx = (y as usize * width as usize + x as usize) * 4;
            data[idx] = theme.bg[0];
            data[idx + 1] = theme.bg[1];
            data[idx + 2] = theme.bg[2];
            data[idx + 3] = 255;
        }
    }

    // Outer clutter panel to ensure locator finds the board inside larger window
    fill_rect(
        &mut data,
        width,
        height,
        (x0 - dx * 0.7).round() as i32,
        (y0 - dy * 0.7).round() as i32,
        (x0 + 8.7 * dx).round() as i32,
        (y0 + 9.7 * dy).round() as i32,
        theme.board,
    );

    // Horizontal lines (10)
    for r in 0..10 {
        let py = (y0 + r as f64 * dy).round() as i32;
        draw_thick_line(
            &mut data,
            width,
            height,
            x0.round() as i32,
            py,
            (x0 + 8.0 * dx).round() as i32,
            py,
            1,
            theme.line,
        );
    }

    // Vertical lines (9): edges continuous, interior broken across river (rows 4..5)
    for f in 0..9 {
        let px = (x0 + f as f64 * dx).round() as i32;
        if f == 0 || f == 8 {
            draw_thick_line(
                &mut data,
                width,
                height,
                px,
                y0.round() as i32,
                px,
                (y0 + 9.0 * dy).round() as i32,
                1,
                theme.line,
            );
        } else {
            draw_thick_line(
                &mut data,
                width,
                height,
                px,
                y0.round() as i32,
                px,
                (y0 + 4.0 * dy).round() as i32,
                1,
                theme.line,
            );
            draw_thick_line(
                &mut data,
                width,
                height,
                px,
                (y0 + 5.0 * dy).round() as i32,
                px,
                (y0 + 9.0 * dy).round() as i32,
                1,
                theme.line,
            );
        }
    }

    // Palace diagonals
    for r0 in [0.0f64, 7.0] {
        draw_thick_line(
            &mut data,
            width,
            height,
            (x0 + 3.0 * dx).round() as i32,
            (y0 + r0 * dy).round() as i32,
            (x0 + 5.0 * dx).round() as i32,
            (y0 + (r0 + 2.0) * dy).round() as i32,
            1,
            theme.line,
        );
        draw_thick_line(
            &mut data,
            width,
            height,
            (x0 + 5.0 * dx).round() as i32,
            (y0 + r0 * dy).round() as i32,
            (x0 + 3.0 * dx).round() as i32,
            (y0 + (r0 + 2.0) * dy).round() as i32,
            1,
            theme.line,
        );
    }

    let geom = BoardGeometry::from_affine(x0, y0, dx, dy);
    let r_disc = (dx.min(dy) * 0.42).round() as i32;

    for rank in 0..RANKS {
        for file in 0..FILES {
            let sq = Square::new(file, rank).unwrap();
            let Some(piece) = pos.get(sq) else {
                continue;
            };
            let (cx, cy) = geom.square_to_image(sq, orientation).unwrap();
            let icx = cx.round() as i32;
            let icy = cy.round() as i32;
            fill_circle(&mut data, width, height, icx, icy, r_disc, theme.disc);
            stroke_circle(&mut data, width, height, icx, icy, r_disc, theme.disc_rim);
            let ink = match piece.color {
                Color::Red => theme.red_ink,
                Color::Black => theme.black_ink,
            };
            draw_piece_glyph(&mut data, width, height, icx, icy, r_disc, piece.kind, ink);
        }
    }

    if noise_amp > 0 {
        let mut s = 0x1234_5678_9abc_def0u64;
        for chunk in data.chunks_exact_mut(4) {
            s = s.wrapping_mul(6364136223846793005).wrapping_add(1);
            let n = (((s >> 32) as i64 % (2 * noise_amp as i64 + 1)) - noise_amp as i64) as i16;
            for ch in &mut chunk[..3] {
                *ch = (*ch as i16 + n).clamp(0, 255) as u8;
            }
        }
    }

    RgbaFrame::new(width, height, data).unwrap()
}

fn put_px(data: &mut [u8], w: u32, h: u32, x: i32, y: i32, c: [u8; 3]) {
    if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 {
        return;
    }
    let idx = (y as usize * w as usize + x as usize) * 4;
    data[idx] = c[0];
    data[idx + 1] = c[1];
    data[idx + 2] = c[2];
}

#[allow(clippy::too_many_arguments)]
fn fill_rect(data: &mut [u8], w: u32, h: u32, x0: i32, y0: i32, x1: i32, y1: i32, c: [u8; 3]) {
    for y in y0..=y1 {
        for x in x0..=x1 {
            put_px(data, w, h, x, y, c);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_thick_line(
    data: &mut [u8],
    w: u32,
    h: u32,
    x0: i32,
    y0: i32,
    x1: i32,
    y1: i32,
    radius: i32,
    c: [u8; 3],
) {
    let steps = (x1 - x0).abs().max((y1 - y0).abs()).max(1);
    for i in 0..=steps {
        let t = i as f64 / steps as f64;
        let x = (x0 as f64 + (x1 - x0) as f64 * t).round() as i32;
        let y = (y0 as f64 + (y1 - y0) as f64 * t).round() as i32;
        for dy in -radius..=radius {
            for dx in -radius..=radius {
                put_px(data, w, h, x + dx, y + dy, c);
            }
        }
    }
}

fn fill_circle(data: &mut [u8], w: u32, h: u32, cx: i32, cy: i32, r: i32, c: [u8; 3]) {
    for dy in -r..=r {
        for dx in -r..=r {
            if dx * dx + dy * dy <= r * r {
                put_px(data, w, h, cx + dx, cy + dy, c);
            }
        }
    }
}

fn stroke_circle(data: &mut [u8], w: u32, h: u32, cx: i32, cy: i32, r: i32, c: [u8; 3]) {
    for dy in -r..=r {
        for dx in -r..=r {
            let d2 = dx * dx + dy * dy;
            if d2 <= r * r && d2 >= (r - 2).max(0).pow(2) {
                put_px(data, w, h, cx + dx, cy + dy, c);
            }
        }
    }
}

/// Unique deterministic stroke glyph per `PieceKind` so templates distinguish all 7 piece kinds cleanly.
#[allow(clippy::too_many_arguments)]
fn draw_piece_glyph(
    data: &mut [u8],
    w: u32,
    h: u32,
    cx: i32,
    cy: i32,
    r: i32,
    kind: PieceKind,
    ink: [u8; 3],
) {
    let s = (r as f32 * 0.52).round() as i32;
    match kind {
        PieceKind::King => {
            // Plus + top bar + bottom bar
            draw_thick_line(data, w, h, cx - s, cy, cx + s, cy, 1, ink);
            draw_thick_line(data, w, h, cx, cy - s, cx, cy + s, 1, ink);
            draw_thick_line(data, w, h, cx - s, cy - s, cx + s, cy - s, 1, ink);
        }
        PieceKind::Advisor => {
            // X cross
            draw_thick_line(data, w, h, cx - s, cy - s, cx + s, cy + s, 1, ink);
            draw_thick_line(data, w, h, cx + s, cy - s, cx - s, cy + s, 1, ink);
        }
        PieceKind::Elephant => {
            // Diamond
            draw_thick_line(data, w, h, cx, cy - s, cx + s, cy, 1, ink);
            draw_thick_line(data, w, h, cx + s, cy, cx, cy + s, 1, ink);
            draw_thick_line(data, w, h, cx, cy + s, cx - s, cy, 1, ink);
            draw_thick_line(data, w, h, cx - s, cy, cx, cy - s, 1, ink);
        }
        PieceKind::Knight => {
            // L-shape + diagonal tail
            draw_thick_line(data, w, h, cx - s / 2, cy - s, cx - s / 2, cy + s, 1, ink);
            draw_thick_line(data, w, h, cx - s / 2, cy - s, cx + s, cy - s, 1, ink);
            draw_thick_line(data, w, h, cx - s / 2, cy, cx + s, cy + s, 1, ink);
        }
        PieceKind::Rook => {
            // Box + center vertical
            draw_thick_line(data, w, h, cx - s, cy - s, cx + s, cy - s, 1, ink);
            draw_thick_line(data, w, h, cx - s, cy + s, cx + s, cy + s, 1, ink);
            draw_thick_line(data, w, h, cx - s, cy - s, cx - s, cy + s, 1, ink);
            draw_thick_line(data, w, h, cx + s, cy - s, cx + s, cy + s, 1, ink);
            draw_thick_line(data, w, h, cx, cy - s, cx, cy + s, 1, ink);
        }
        PieceKind::Cannon => {
            // Double horizontal bars + left vertical + circle dot
            draw_thick_line(data, w, h, cx - s, cy - s / 2, cx + s, cy - s / 2, 1, ink);
            draw_thick_line(data, w, h, cx - s, cy + s / 2, cx + s, cy + s / 2, 1, ink);
            draw_thick_line(data, w, h, cx + s / 2, cy - s, cx + s / 2, cy + s, 1, ink);
        }
        PieceKind::Pawn => {
            // Triangle pointing up
            draw_thick_line(data, w, h, cx, cy - s, cx + s, cy + s, 1, ink);
            draw_thick_line(data, w, h, cx + s, cy + s, cx - s, cy + s, 1, ink);
            draw_thick_line(data, w, h, cx - s, cy + s, cx, cy - s, 1, ink);
        }
    }
}

#[test]
fn locates_and_classifies_light_and_dark_synthetic_games() {
    let moves = [
        "h2e2", "h9g7", "h0g2", "i9h9", "i0h0", "b9c7", "b0c2", "a9b9", "c3c4", "g6g5",
    ];

    for (theme_name, theme, orient) in [
        ("light_red_bottom", LIGHT_THEME, Orientation::RedBottom),
        ("dark_black_bottom", DARK_THEME, Orientation::BlackBottom),
    ] {
        let mut pos = Position::start();
        let x0 = 110.0;
        let y0 = 75.0;
        let dx = 52.0;
        let dy = 54.0;
        let start_frame = render_board(&pos, orient, theme, 680, 660, x0, y0, dx, dy, 0);

        let loc = BoardLocator::locate(&start_frame).expect("locate synthetic board");
        let corners = loc.geometry.grid_corners();
        let err_tl = ((corners[0].0 - x0).powi(2) + (corners[0].1 - y0).powi(2)).sqrt();
        let err_br = ((corners[2].0 - (x0 + 8.0 * dx)).powi(2)
            + (corners[2].1 - (y0 + 9.0 * dy)).powi(2))
        .sqrt();
        assert!(
            err_tl <= 2.5 && err_br <= 2.5,
            "{theme_name} corner error too large: tl={err_tl:.2}, br={err_br:.2}"
        );

        let bank = TemplateBank::sample_from_start_position(&start_frame, &loc.geometry)
            .expect("sample start templates");
        assert_eq!(
            bank.orientation, orient,
            "{theme_name} orientation mismatch"
        );

        let mut total_cells = 0usize;
        let mut correct_cells = 0usize;

        for mv_str in moves {
            let mv = Move::from_uci(mv_str).unwrap();
            pos.apply(mv).unwrap();
            let frame = render_board(&pos, orient, theme, 680, 660, x0, y0, dx, dy, 4);
            let (cells, _) = TemplateClassifier::classify(&frame, &loc.geometry, orient, &bank);
            for rank in 0..RANKS {
                for file in 0..FILES {
                    let sq = Square::new(file, rank).unwrap();
                    let expected = CellClass::from_piece(pos.get(sq));
                    let (got, _) = cells[rank as usize][file as usize].argmax();
                    total_cells += 1;
                    if got == expected {
                        correct_cells += 1;
                    }
                }
            }
        }
        let acc = correct_cells as f64 / total_cells as f64;
        assert!(
            acc >= 0.995,
            "{theme_name} accuracy {acc:.4} below 99.5% ({correct_cells}/{total_cells})"
        );
    }
}

#[test]
fn perspective_homography_roundtrips_all_90_squares() {
    let corners = [(140.0, 90.0), (580.0, 115.0), (630.0, 660.0), (95.0, 645.0)];
    let geom = BoardGeometry::from_four_corners(corners).expect("homography");
    for orient in [Orientation::RedBottom, Orientation::BlackBottom] {
        for rank in 0..RANKS {
            for file in 0..FILES {
                let sq = Square::new(file, rank).unwrap();
                let (ix, iy) = geom.square_to_image(sq, orient).unwrap();
                let back = geom.image_to_square(ix, iy, orient);
                assert_eq!(back, Some(sq), "roundtrip failed for {sq:?}");
            }
        }
    }
}

#[test]
fn hybrid_detector_bootstraps_templates_and_autolabel_writes_metadata() {
    let pos = Position::start();
    let x0 = 90.0;
    let y0 = 60.0;
    let dx = 48.0;
    let dy = 48.0;
    let frame = render_board(
        &pos,
        Orientation::RedBottom,
        DARK_THEME,
        560,
        560,
        x0,
        y0,
        dx,
        dy,
        0,
    );
    let geom = BoardGeometry::from_affine(x0, y0, dx, dy);

    let mut pieces = Vec::new();
    for rank in 0..RANKS {
        for file in 0..FILES {
            let sq = Square::new(file, rank).unwrap();
            let Some(p) = pos.get(sq) else {
                continue;
            };
            let (cx, cy) = geom.square_to_image(sq, Orientation::RedBottom).unwrap();
            pieces.push(Detection {
                class_id: CellClass::from_piece(Some(p)).index() as u8,
                conf: 0.95,
                x1: cx as f32 - 18.0,
                y1: cy as f32 - 18.0,
                x2: cx as f32 + 18.0,
                y2: cy as f32 + 18.0,
            });
        }
    }
    let mock = MockDetector {
        output: DetectorOutput {
            board_box: Some([65.0, 35.0, 495.0, 515.0]),
            pieces,
        },
    };

    let mut rec = HybridRecognizer::new(None, Some(Box::new(mock)), RecognitionStrategy::Hybrid);
    rec.set_strategy(RecognitionStrategy::DetectorOnly);
    let obs = rec
        .process_frame(&frame, 1000)
        .expect("detector-only process");
    assert_eq!(obs.source, RecognizerUsed::Detector);
    assert!(
        rec.templates().is_some(),
        "detector should bootstrap template bank"
    );
    let decoded = obs.argmax_position(Color::Red).expect("valid start setup");
    assert_eq!(decoded.to_fen(), pos.to_fen());

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let tmp = std::env::temp_dir().join(format!("xq_autolabel_{stamp}"));
    export_sample(
        &tmp,
        "sample_001",
        &frame,
        &pos,
        &geom,
        Orientation::RedBottom,
        &AutoLabelMeta::default(),
    )
    .expect("export sample");

    let txt = std::fs::read_to_string(tmp.join("sample_001.txt")).unwrap();
    let json = std::fs::read_to_string(tmp.join("sample_001.json")).unwrap();
    assert_eq!(txt.lines().count(), 33); // 1 board + 32 pieces
    assert!(json.contains("xiangqix.com"));
    assert!(json.contains("XiangqiX-Asset-1.0"));
    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn python_generated_synthetic_fixtures_locate_and_decode_3ply() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/link");
    for rel in [
        "synthetic/images/screen_wood_0000.png",
        "synthetic/images/screen_dark_0001.png",
        "synthetic/images/screen_slate_0002.png",
    ] {
        let frame = RgbaFrame::from_file(&root.join(rel)).expect("load synthetic fixture");
        let loc = BoardLocator::locate(&frame).expect("locate board on synthetic fixture");
        let corners = loc.geometry.grid_corners();
        let err_tl = ((corners[0].0 - 60.0).powi(2) + (corners[0].1 - 60.0).powi(2)).sqrt();
        assert!(err_tl <= 2.5, "{rel} corner error too large: {err_tl:.2}");
    }

    let replay_dir = root.join("replays/opening_3ply");
    let frame0 = RgbaFrame::from_file(&replay_dir.join("0000.png")).expect("load replay 0000");
    let loc0 = BoardLocator::locate(&frame0).expect("locate replay start board");
    let bank = TemplateBank::sample_from_start_position(&frame0, &loc0.geometry)
        .expect("bootstrap template bank from synthetic start fixture");
    assert_eq!(bank.orientation, Orientation::RedBottom);

    let frame1 = RgbaFrame::from_file(&replay_dir.join("0001.png")).expect("load replay 0001");
    assert!(
        TemplateBank::sample_from_start_position(&frame1, &loc0.geometry).is_err(),
        "non-start position must not false-bootstrap as start template bank"
    );

    let mut pos = Position::start();
    let plies = [
        (0usize, None),
        (1, Some("h2e2")),
        (2, Some("h9g7")),
        (3, Some("h0g2")),
    ];
    for (idx, mv_opt) in plies {
        if let Some(uci) = mv_opt {
            pos.apply(Move::from_uci(uci).unwrap()).unwrap();
        }
        let f = RgbaFrame::from_file(&replay_dir.join(format!("{idx:04}.png")))
            .expect("load replay png");
        let (cells, _) =
            TemplateClassifier::classify(&f, &loc0.geometry, Orientation::RedBottom, &bank);
        for rank in 0..RANKS {
            for file in 0..FILES {
                let sq = Square::new(file, rank).unwrap();
                let expected = CellClass::from_piece(pos.get(sq));
                let (got, _) = cells[rank as usize][file as usize].argmax();
                assert_eq!(
                    got, expected,
                    "replay frame {idx:04} mismatch at {sq:?}: expected {expected:?}, got {got:?}"
                );
            }
        }
    }
}

#[test]
fn roi_tracker_fast_verify_and_relocate_on_shift() {
    let pos = Position::start();
    let f1 = render_board(
        &pos,
        Orientation::RedBottom,
        LIGHT_THEME,
        960,
        820,
        140.0,
        80.0,
        62.0,
        62.0,
        0,
    );
    let mut tracker = RoiTracker::default();
    let res1 = tracker.update(&f1).expect("initial locate");
    let res2 = tracker.update(&f1).expect("fast verify locate");
    assert!(
        (res1.geometry.h_img_from_board.0[0][2] - res2.geometry.h_img_from_board.0[0][2]).abs()
            < 1e-6,
        "fast verify should keep geometry steady"
    );

    // Shift board by 28px horizontally/vertically (still inside padded ROI).
    let f_shifted = render_board(
        &pos,
        Orientation::RedBottom,
        LIGHT_THEME,
        960,
        820,
        168.0,
        108.0,
        62.0,
        62.0,
        0,
    );
    let res3 = tracker.update(&f_shifted).expect("relocate after shift");
    let c = res3.geometry.grid_corners();
    let err = ((c[0].0 - 168.0).powi(2) + (c[0].1 - 108.0).powi(2)).sqrt();
    assert!(
        err <= 3.0,
        "expected shifted corner near (168,108), got {:?}, err={err:.2}",
        c[0]
    );
}

#[test]
fn warm_wood_origin_marker_and_selection_glow_do_not_spawn_phantom_pieces() {
    use xq_link_vision::template::ChromaStats;

    // Backwards-compatibility: legacy v1 ChromaStats JSON without outer_* fields must deserialize.
    let legacy_json =
        r#"{"red_ratio":0.1,"ink_ratio":0.2,"mean_sat":0.3,"mean_val":0.6,"contrast_std":0.1}"#;
    let legacy_stats: ChromaStats =
        serde_json::from_str(legacy_json).expect("deserialize v1 ChromaStats");
    assert_eq!(legacy_stats.outer_mean_val, None);

    // Warm wood board (H ≈ 32°) with crimson Red discs and charcoal Black discs (white glyphs),
    // matching web clients where warm wood overlaps naive red-hue cutoffs.
    const WARM_WOOD_THEME: Theme = Theme {
        bg: [242, 240, 236],
        board: [218, 176, 130], // H ≈ 32°, S ≈ 0.40
        line: [120, 86, 52],
        disc: [158, 36, 32], // overridden below per color in helper
        disc_rim: [232, 200, 170],
        red_ink: [246, 226, 214],
        black_ink: [236, 236, 238],
    };

    let render_two_tone =
        |pos: &Position, origin_markers: &[(u8, u8)], glow_sq: Option<(u8, u8)>| -> RgbaFrame {
            let (w, h, x0, y0, dx, dy) = (720u32, 700u32, 120.0, 80.0, 60.0, 60.0);
            let mut frame = render_board(
                pos,
                Orientation::RedBottom,
                WARM_WOOD_THEME,
                w,
                h,
                x0,
                y0,
                dx,
                dy,
                0,
            );
            let geom = BoardGeometry::from_affine(x0, y0, dx, dy);
            let r_disc = (dx * 0.42).round() as i32;

            // Re-paint pieces with distinct Red crimson vs Black charcoal discs + white glyphs
            for rank in 0..RANKS {
                for file in 0..FILES {
                    let sq = Square::new(file, rank).unwrap();
                    let Some(piece) = pos.get(sq) else {
                        continue;
                    };
                    let (cx, cy) = geom.square_to_image(sq, Orientation::RedBottom).unwrap();
                    let (icx, icy) = (cx.round() as i32, cy.round() as i32);
                    let disc_col = match piece.color {
                        Color::Red => [158, 34, 30],
                        Color::Black => [46, 46, 50],
                    };
                    if glow_sq == Some((file, rank)) {
                        stroke_circle(&mut frame.data, w, h, icx, icy, r_disc + 2, [252, 252, 252]);
                    }
                    fill_circle(&mut frame.data, w, h, icx, icy, r_disc, disc_col);
                    stroke_circle(&mut frame.data, w, h, icx, icy, r_disc - 1, [226, 216, 206]);
                    draw_piece_glyph(
                        &mut frame.data,
                        w,
                        h,
                        icx,
                        icy,
                        r_disc,
                        piece.kind,
                        [244, 240, 236],
                    );
                }
            }

            // Paint hollow white circle + center dot on empty origin squares
            for &(mf, mr) in origin_markers {
                let sq = Square::new(mf, mr).unwrap();
                let (cx, cy) = geom.square_to_image(sq, Orientation::RedBottom).unwrap();
                let (icx, icy) = (cx.round() as i32, cy.round() as i32);
                let r_marker = (dx * 0.16).round() as i32;
                stroke_circle(&mut frame.data, w, h, icx, icy, r_marker, [248, 248, 248]);
                fill_circle(&mut frame.data, w, h, icx, icy, 2, [248, 248, 248]);
            }
            frame
        };

    let start = Position::start();
    let start_frame = render_two_tone(&start, &[], None);
    let loc = BoardLocator::locate(&start_frame).expect("locate warm wood start board");
    let bank = TemplateBank::sample_from_start_position(&start_frame, &loc.geometry)
        .expect("bootstrap warm wood template bank");
    assert_eq!(bank.orientation, Orientation::RedBottom);

    // Move b0->c2 (leaving b0 empty with white origin marker) and c6->c5 (leaving c6 empty with
    // marker, plus selection glow on a Black piece b9->b7 or c6->c5). Also check c4 vacated.
    let mut mid = Position::start();
    for uci in ["b0c2", "c6c5", "b2b4", "c5c4"] {
        mid.apply(Move::from_uci(uci).unwrap()).unwrap();
    }
    let test_frame = render_two_tone(&mid, &[(1, 0), (2, 4)], Some((1, 9)));
    let (cells, _) =
        TemplateClassifier::classify(&test_frame, &loc.geometry, Orientation::RedBottom, &bank);

    let mut wrong = Vec::new();
    for rank in 0..RANKS {
        for file in 0..FILES {
            let sq = Square::new(file, rank).unwrap();
            let expected = CellClass::from_piece(mid.get(sq));
            let (got, conf) = cells[rank as usize][file as usize].argmax();
            if got != expected {
                wrong.push((file, rank, expected, got, conf));
            }
        }
    }
    assert!(
        wrong.is_empty(),
        "expected 90/90 accuracy with origin markers & glow on warm wood, mismatches: {wrong:?}"
    );
}

#[test]
fn roi_tracker_periodic_refine_does_not_jump_grid() {
    let endgame = Position::from_fen(
        "2b1kar2/4a4/2n1b4/p1C1p1N1C/6r1P/2P1P4/PR7/4B3B/4Ar3/c1NAK4 w - - 13 37",
    )
    .unwrap();
    let (w, h, x0, y0, dx, dy) = (1100u32, 960u32, 260.0, 180.0, 64.0, 64.0);
    let mut frame = render_board(
        &endgame,
        Orientation::RedBottom,
        LIGHT_THEME,
        w,
        h,
        x0,
        y0,
        dx,
        dy,
        0,
    );

    // Paint strong outer double-border lines 1 cell outside the playable grid plus
    // UI sidebar panel lines so an unanchored comb search could be tempted to shift.
    let bx0 = (x0 - dx).round() as i32;
    let by0 = (y0 - dy).round() as i32;
    let bx1 = (x0 + 9.0 * dx).round() as i32;
    let by1 = (y0 + 10.0 * dy).round() as i32;
    draw_thick_line(
        &mut frame.data,
        w,
        h,
        bx0,
        by0,
        bx1,
        by0,
        1,
        LIGHT_THEME.line,
    );
    draw_thick_line(
        &mut frame.data,
        w,
        h,
        bx0,
        by1,
        bx1,
        by1,
        1,
        LIGHT_THEME.line,
    );
    draw_thick_line(
        &mut frame.data,
        w,
        h,
        bx0,
        by0,
        bx0,
        by1,
        1,
        LIGHT_THEME.line,
    );
    draw_thick_line(
        &mut frame.data,
        w,
        h,
        bx1,
        by0,
        bx1,
        by1,
        1,
        LIGHT_THEME.line,
    );

    let mut tracker = RoiTracker::default();
    for frame_idx in 1..=35 {
        let loc = tracker.update(&frame).expect("roi tracker locked");
        let got_x0 = loc.geometry.h_img_from_board.0[0][2];
        let got_y0 = loc.geometry.h_img_from_board.0[1][2];
        let got_dx = loc.geometry.cell_pitch_x;
        let got_dy = loc.geometry.cell_pitch_y;
        assert!(
            (got_x0 - x0).abs() <= 3.0
                && (got_y0 - y0).abs() <= 3.0
                && (got_dx - dx).abs() <= 3.0
                && (got_dy - dy).abs() <= 3.0,
            "frame {frame_idx} drifted: got ({got_x0:.2}, {got_y0:.2}, {got_dx:.2}, {got_dy:.2}) expected ({x0:.2}, {y0:.2}, {dx:.2}, {dy:.2})"
        );
    }
}

#[test]
fn vermilion_low_sat_crimson_boards_and_halo_ring_classify_cleanly() {
    // 1) Vermilion board (hue ~28°) + low-sat crimson Red discs (sat ~0.24) + dark 3D discs with
    //    bright white move halo at ~0.38 * pitch (outside inner glyph radius 0.28 * pitch).
    const VERMILION_LOW_SAT: Theme = Theme {
        bg: [34, 28, 26],
        board: [215, 118, 66], // vermilion ~28°
        line: [96, 46, 24],
        disc: [192, 146, 142], // low-sat crimson (~0.24)
        disc_rim: [232, 206, 202],
        red_ink: [170, 56, 52],
        black_ink: [28, 30, 34],
    };

    let render_styled = |pos: &Position, halo_sq: Option<(u8, u8)>| -> RgbaFrame {
        let (w, h, x0, y0, dx, dy) = (760u32, 740u32, 130.0, 90.0, 62.0, 62.0);
        let mut frame = render_board(
            pos,
            Orientation::RedBottom,
            VERMILION_LOW_SAT,
            w,
            h,
            x0,
            y0,
            dx,
            dy,
            0,
        );
        let geom = BoardGeometry::from_affine(x0, y0, dx, dy);
        let r_disc = (dx * 0.42).round() as i32;
        for rank in 0..RANKS {
            for file in 0..FILES {
                let sq = Square::new(file, rank).unwrap();
                let Some(piece) = pos.get(sq) else {
                    continue;
                };
                let (cx, cy) = geom.square_to_image(sq, Orientation::RedBottom).unwrap();
                let (icx, icy) = (cx.round() as i32, cy.round() as i32);
                let (disc_col, ink_col) = match piece.color {
                    Color::Red => ([192, 146, 142], [164, 48, 44]),
                    Color::Black => ([42, 46, 54], [238, 240, 244]),
                };
                fill_circle(&mut frame.data, w, h, icx, icy, r_disc, disc_col);
                if halo_sq == Some((file, rank)) {
                    // Paint thick bright white selection/move halo at r ≈ 0.37*pitch
                    let r_halo = (dx * 0.37).round() as i32;
                    stroke_circle(&mut frame.data, w, h, icx, icy, r_halo, [252, 252, 252]);
                    stroke_circle(&mut frame.data, w, h, icx, icy, r_halo - 1, [252, 252, 252]);
                }
                draw_piece_glyph(&mut frame.data, w, h, icx, icy, r_disc, piece.kind, ink_col);
            }
        }
        frame
    };

    let start = Position::start();
    let start_frame = render_styled(&start, None);
    let mut rec = HybridRecognizer::new(None, None, RecognitionStrategy::Hybrid);
    let obs0 = rec.process_frame(&start_frame, 1000).expect("start frame");
    assert!(obs0.skin_fingerprint.is_some());
    assert!(
        rec.templates().is_some_and(|b| b.is_usable()),
        "start board should bootstrap usable template bank on vermilion/low-sat skin"
    );

    // Move h2e2 / b9c7 / b0c2 / c6c5 (Black Knight moves to c7, pawn advances to c5)
    let mut mid = Position::start();
    for uci in ["h2e2", "b9c7", "b0c2", "c6c5"] {
        mid.apply(Move::from_uci(uci).unwrap()).unwrap();
    }
    let halo_frame = render_styled(&mid, Some((2, 7)));
    let obs1 = rec.process_frame(&halo_frame, 1500).expect("halo frame");
    let decoded = obs1
        .argmax_position(Color::Red)
        .expect("halo frame should still decode to valid position");
    assert_eq!(
        decoded.to_fen().split(' ').next(),
        mid.to_fen().split(' ').next(),
        "outer move halo on dark 3D disc must not misclassify piece"
    );
}

#[test]
fn midgame_partial_template_bank_and_five_stage_diagnosis_work() {
    use xq_link_vision::RecognitionStage;
    use xq_rules::Piece;

    // Endgame position missing both Advisors & Elephants -> partial bank (Kings not facing)
    let endgame = Position::from_fen("4k4/9/9/9/9/9/4P4/9/9/3K1R3 w - - 0 1").unwrap();
    let frame = render_board(
        &endgame,
        Orientation::RedBottom,
        LIGHT_THEME,
        760,
        740,
        130.0,
        90.0,
        62.0,
        62.0,
        0,
    );
    let loc = BoardLocator::locate(&frame).expect("locate endgame board");
    let partial = TemplateBank::sample_from_fen_partial(
        &frame,
        &loc.geometry,
        Orientation::RedBottom,
        &endgame,
    )
    .expect("partial bank from endgame");
    assert!(partial.is_usable());
    assert!(partial.covers_position(&endgame));

    // Also verify missing class returns covers_position = false
    let with_cannon = Position::from_fen("4k4/9/9/9/9/9/4P4/1C7/9/3K1R3 w - - 0 1").unwrap();
    assert!(!partial.covers_position(&with_cannon));

    // 5-stage diagnostics on blank frame -> GridNotFound
    let rec_blank = HybridRecognizer::new(None, None, RecognitionStrategy::Hybrid);
    let blank = RgbaFrame::new(640, 480, vec![25u8; 640 * 480 * 4]).unwrap();
    let mut rec_mut = HybridRecognizer::new(None, None, RecognitionStrategy::Hybrid);
    let blank_res = rec_mut.process_frame(&blank, 100);
    let rep_blank = rec_blank.diagnose_observation(&blank_res, Some(Color::Red));
    assert_eq!(rep_blank.stage, RecognitionStage::GridNotFound);

    // Interactive square correction upgrades partial/unknown recognizer and reaches Ready
    let mut rec = HybridRecognizer::new(None, None, RecognitionStrategy::Hybrid);
    rec.set_templates(partial);
    let obs = rec.process_frame(&frame, 1000).expect("endgame process");
    let rep = rec.diagnose_observation(&Ok(obs), Some(Color::Red));
    assert_eq!(rep.stage, RecognitionStage::Ready);
    assert_eq!(rep.piece_count, 4);

    // Apply square correction onto missing RedCannon at b2 -> bank learns RedCannon and stays valid
    let cannon_frame = render_board(
        &with_cannon,
        Orientation::RedBottom,
        LIGHT_THEME,
        760,
        740,
        130.0,
        90.0,
        62.0,
        62.0,
        0,
    );
    let b2 = Square::new(1, 2).unwrap();
    let obs_corr = rec
        .apply_square_corrections(
            &cannon_frame,
            Some(loc.geometry),
            Orientation::RedBottom,
            &[(
                b2,
                Some(Piece {
                    color: Color::Red,
                    kind: PieceKind::Cannon,
                }),
            )],
            1200,
        )
        .expect("apply square correction");
    assert!(rec
        .templates()
        .is_some_and(|b| b.covers_position(&with_cannon)));
    assert_eq!(
        obs_corr
            .argmax_position(Color::Red)
            .expect("valid after correction")
            .to_fen(),
        with_cannon.to_fen()
    );
}

#[test]
fn zero_shot_stage_bc_recognizes_chinese_stroke_board_without_templates() {
    // Draw authentic simplified Xiangqi Chinese stroke shapes matching glyph_prior so Stage B+C
    // decodes a non-start board with zero prior TemplateBank!
    #[allow(clippy::too_many_arguments)]
    fn draw_hanzi_segments(
        data: &mut [u8],
        w: u32,
        h: u32,
        cx: i32,
        cy: i32,
        r_disc: i32,
        piece: xq_rules::Piece,
        ink: [u8; 3],
    ) {
        let segs: &[(f32, f32, f32, f32)] = match (piece.color, piece.kind) {
            (Color::Red, PieceKind::King) => &[
                // 帅
                (0.28, 0.25, 0.28, 0.72),
                (0.42, 0.16, 0.42, 0.84),
                (0.54, 0.34, 0.84, 0.34),
                (0.54, 0.34, 0.54, 0.68),
                (0.84, 0.34, 0.84, 0.68),
                (0.69, 0.16, 0.69, 0.88),
            ],
            (Color::Black, PieceKind::King) => &[
                // 将
                (0.28, 0.18, 0.28, 0.86),
                (0.16, 0.30, 0.28, 0.44),
                (0.48, 0.22, 0.84, 0.22),
                (0.44, 0.56, 0.88, 0.56),
                (0.74, 0.44, 0.74, 0.86),
            ],
            (Color::Red, PieceKind::Pawn) => &[
                // 兵
                (0.32, 0.22, 0.74, 0.18),
                (0.30, 0.24, 0.30, 0.62),
                (0.28, 0.42, 0.78, 0.42),
                (0.20, 0.62, 0.84, 0.62),
                (0.18, 0.84, 0.42, 0.70),
                (0.62, 0.70, 0.84, 0.84),
            ],
            (Color::Black, PieceKind::Pawn) => &[
                // 卒 (with double 人 strokes so Stage C separates 卒 from 车 cleanly)
                (0.50, 0.12, 0.50, 0.24),
                (0.18, 0.26, 0.82, 0.26),
                (0.34, 0.34, 0.20, 0.56),
                (0.30, 0.44, 0.44, 0.56),
                (0.68, 0.34, 0.56, 0.56),
                (0.64, 0.44, 0.80, 0.56),
                (0.16, 0.66, 0.84, 0.66),
                (0.50, 0.54, 0.50, 0.90),
            ],
            (_, PieceKind::Rook) => &[
                // 车
                (0.24, 0.22, 0.78, 0.22),
                (0.34, 0.48, 0.74, 0.48),
                (0.18, 0.70, 0.84, 0.70),
                (0.52, 0.14, 0.52, 0.88),
            ],
            _ => &[],
        };
        let span = r_disc as f32 * 1.15;
        for &(x0, y0, x1, y1) in segs {
            let ax = cx + ((x0 - 0.5) * span).round() as i32;
            let ay = cy + ((y0 - 0.5) * span).round() as i32;
            let bx = cx + ((x1 - 0.5) * span).round() as i32;
            let by = cy + ((y1 - 0.5) * span).round() as i32;
            draw_thick_line(data, w, h, ax, ay, bx, by, 1, ink);
        }
    }

    let pos = Position::from_fen("4k4/9/9/4p4/9/4P4/9/9/9/3K1R3 w - - 0 1").unwrap();
    let (w, h, x0, y0, dx, dy) = (760u32, 740u32, 130.0, 90.0, 62.0, 62.0);
    let mut frame = render_board(
        &pos,
        Orientation::RedBottom,
        LIGHT_THEME,
        w,
        h,
        x0,
        y0,
        dx,
        dy,
        0,
    );
    let geom = BoardGeometry::from_affine(x0, y0, dx, dy);
    let r_disc = (dx * 0.42).round() as i32;
    for rank in 0..RANKS {
        for file in 0..FILES {
            let sq = Square::new(file, rank).unwrap();
            let Some(piece) = pos.get(sq) else {
                continue;
            };
            let (cx, cy) = geom.square_to_image(sq, Orientation::RedBottom).unwrap();
            let (icx, icy) = (cx.round() as i32, cy.round() as i32);
            fill_circle(&mut frame.data, w, h, icx, icy, r_disc, LIGHT_THEME.disc);
            stroke_circle(
                &mut frame.data,
                w,
                h,
                icx,
                icy,
                r_disc,
                LIGHT_THEME.disc_rim,
            );
            let ink = if piece.color == Color::Red {
                LIGHT_THEME.red_ink
            } else {
                LIGHT_THEME.black_ink
            };
            draw_hanzi_segments(&mut frame.data, w, h, icx, icy, r_disc, piece, ink);
        }
    }

    let mut rec = HybridRecognizer::new(None, None, RecognitionStrategy::Hybrid);
    let obs = rec
        .process_frame(&frame, 1000)
        .expect("stage B+C zero-shot process");
    let decoded = obs
        .argmax_position(Color::Red)
        .expect("stage B+C zero-shot valid setup");
    assert_eq!(decoded.to_fen(), pos.to_fen());
}
