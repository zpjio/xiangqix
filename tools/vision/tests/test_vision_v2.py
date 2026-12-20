"""Unit tests for XiangqiX Vision v2 core invariants."""

from __future__ import annotations

import copy
import random
import sys
from pathlib import Path

import numpy as np
import torch

VISION_ROOT = Path(__file__).resolve().parent.parent
if str(VISION_ROOT) not in sys.path:
    sys.path.insert(0, str(VISION_ROOT))
if str(VISION_ROOT / "train") not in sys.path:
    sys.path.insert(0, str(VISION_ROOT / "train"))

from model_board_grid import BoardGridFormer  # noqa: E402
from model_board_loc import BoardCornerNet  # noqa: E402
from vision_core import BOARD_KEYPOINTS_8  # noqa: E402
from vision_core.constrained_decode import decode_constrained_board  # noqa: E402
from vision_core.geometry import (  # noqa: E402
    DualHalfGeometry,
    board_to_fen_placement,
    letterbox_points,
    letterbox_rgb_nchw,
    parse_fen_board,
    regularize_eight_keypoints,
    sample_90_cells_rectified_nchw,
    unletterbox_points,
)
from vision_core.positions import (  # noqa: E402
    BLACK_ADVISORS,
    BLACK_ELEPHANTS,
    BLACK_PALACE,
    RED_ADVISORS,
    RED_ELEPHANTS,
    RED_PALACE,
    START_FEN,
    generate_random_board,
    kings_facing,
)
from vision_core.renderer import (  # noqa: E402
    TRAIN_THEMES,
    VAL_OOD_THEMES,
    THEMES,
    render_negative_scene,
    render_rich_sample,
)


def test_theme_split_disjoint() -> None:
    assert set(TRAIN_THEMES).isdisjoint(set(VAL_OOD_THEMES))
    assert len(TRAIN_THEMES) >= 12
    assert len(VAL_OOD_THEMES) >= 4


def test_dual_half_geometry_roundtrip_and_non_uniform_river() -> None:
    # Non-uniform river gap + tilted perspective
    c8 = [
        (50.0, 40.0), (370.0, 48.0), (382.0, 210.0), (42.0, 204.0),
        (40.0, 260.0), (386.0, 268.0), (398.0, 438.0), (26.0, 428.0),
    ]
    g = DualHalfGeometry.from_eight_keypoints(c8)
    for (bf, br), expected in zip(BOARD_KEYPOINTS_8, c8):
        px, py = g.board_point_to_image(bf, br)
        assert abs(px - expected[0]) < 1e-6
        assert abs(py - expected[1]) < 1e-6

    # Check letterbox roundtrip
    dummy = np.zeros((480, 640, 3), dtype=np.uint8)
    tensor, scale, pad_x, pad_y = letterbox_rgb_nchw(dummy, 320)
    assert tensor.shape == (1, 3, 320, 320)
    pts_norm = letterbox_points(c8, scale, pad_x, pad_y, 320)
    pts_back = unletterbox_points(pts_norm, scale, pad_x, pad_y, 640.0, 480.0, 320)
    for (ax, ay), (bx, by) in zip(c8, pts_back):
        assert abs(ax - bx) < 1e-3
        assert abs(ay - by) < 1e-3


def test_procedural_positions_strictly_legal() -> None:
    rng = random.Random(123)
    for phase in ("opening", "corner_heavy", "midgame", "endgame", "sparse", "mixed"):
        for _ in range(30):
            board = generate_random_board(rng, phase=phase)
            assert not kings_facing(board)
            counts: dict[int, int] = {}
            for r in range(10):
                for f in range(9):
                    c = board[r][f]
                    if c == 0:
                        continue
                    counts[c] = counts.get(c, 0) + 1
                    if c == 5:
                        assert (r, f) in RED_PALACE
                    elif c == 12:
                        assert (r, f) in BLACK_PALACE
                    elif c == 4:
                        assert (r, f) in RED_ADVISORS
                    elif c == 11:
                        assert (r, f) in BLACK_ADVISORS
                    elif c == 3:
                        assert (r, f) in RED_ELEPHANTS
                    elif c == 10:
                        assert (r, f) in BLACK_ELEPHANTS
            assert counts.get(5) == 1
            assert counts.get(12) == 1
            assert counts.get(1, 0) <= 2 and counts.get(8, 0) <= 2
            assert counts.get(7, 0) <= 5 and counts.get(14, 0) <= 5
            # FEN roundtrip
            fen = board_to_fen_placement(board)
            assert parse_fen_board(fen) == board


def test_rich_renderer_and_negative_scene() -> None:
    rng = random.Random(7)
    rgb, geom, yolo, meta = render_rich_sample(
        START_FEN, THEMES["wood_warm"], mode="camera", orientation="red_bottom",
        rng=rng, width=512, height=560, occlusion_prob=1.0, opponent_rot_prob=0.5,
    )
    assert rgb.shape == (560, 512, 3)
    assert len(meta["corners_8"]) == 8
    assert len(meta["occluded_mask"]) == 90
    assert any(v == 1 for v in meta["occluded_mask"])
    assert len(yolo) == 33  # 1 board + 32 pieces
    cells = sample_90_cells_rectified_nchw(rgb, geom, "red_bottom", cell_size=64)
    assert cells.shape == (90, 3, 64, 64)
    assert 0.0 <= float(cells.min()) and float(cells.max()) <= 1.0

    neg_rgb, neg_meta = render_negative_scene(rng, width=512, height=560)
    assert neg_rgb.shape == (560, 512, 3)
    assert neg_meta["has_board"] is False

    # Portrait aspect ratio with OFL-1.1 font dir if available
    font_dir = "/home/admin/MyProjects/XiangqiX/xiangqi_synth_kit/my_assets/fonts"
    prgb, pgeom, _, pmeta = render_rich_sample(
        START_FEN, THEMES["wood_warm"], mode="screen", orientation="red_bottom",
        rng=rng, width=480, height=720,
        font_dir=font_dir if Path(font_dir).is_dir() else None,
        occlusion_prob=0.0,
    )
    assert prgb.shape == (720, 480, 3)
    assert pgeom.cell_pitch_px()[0] > 32.0
    assert pmeta["piece_style"] in {
        "cylinder_3d", "carved_3d", "asymmetric_contrast",
        "flat_modern", "inverted_solid", "wood_textured",
    }


def test_board_corner_net_reparameterize_parity() -> None:
    torch.manual_seed(0)
    model = BoardCornerNet(arch="small", input_size=320).eval()
    x = torch.rand(1, 3, 320, 320)
    with torch.no_grad():
        o1, o2, o3 = model(x)
    dep = copy.deepcopy(model).reparameterize().eval()
    with torch.no_grad():
        d1, d2, d3 = dep(x)
    assert (o1 - d1).abs().max().item() < 1e-4
    assert (o2 - d2).abs().max().item() < 1e-4
    assert (o3 - d3).abs().max().item() < 1e-4
    assert o1.shape == (1, 8, 2)
    assert o2.shape == (1, 8)
    assert o3.shape == (1, 1)


def test_board_grid_former_reparam_temp_and_permutation_equivariance() -> None:
    torch.manual_seed(0)
    model = BoardGridFormer(arch="small", cell_size=64).eval()
    cells = torch.rand(90, 3, 64, 64)

    with torch.no_grad():
        c_l, c_o, ori, emb = model(cells)

    # 1. Strict permutation equivariance on cell_logits, cell_occluded, cell_embed!
    perm = torch.randperm(90)
    with torch.no_grad():
        p_l, p_o, _p_ori, p_emb = model(cells[perm])
    assert (c_l[perm] - p_l).abs().max().item() < 1e-4, "cell_logits must be permutation-equivariant"
    assert (c_o[perm] - p_o).abs().max().item() < 1e-4, "cell_occluded must be permutation-equivariant"
    assert (c_emb_diff := (emb[perm] - p_emb).abs().max().item()) < 1e-4, f"cell_embed diff={c_emb_diff}"

    # 2. Reparameterize numerical equivalence
    dep = copy.deepcopy(model).reparameterize().eval()
    with torch.no_grad():
        d_l, d_o, d_ori, d_emb = dep(cells)
    assert (c_l - d_l).abs().max().item() < 1e-4
    assert (c_o - d_o).abs().max().item() < 1e-4
    assert (ori - d_ori).abs().max().item() < 1e-4
    assert (emb - d_emb).abs().max().item() < 1e-4

    # 3. Temperature baking exactness
    t_baked = copy.deepcopy(dep)
    t_baked.bake_temperature(1.75)
    with torch.no_grad():
        t_l, _, _, _ = t_baked(cells)
    assert (t_l - d_l / 1.75).abs().max().item() < 1e-5


def test_constrained_decoder_repairs_illegal_board() -> None:
    board = parse_fen_board(START_FEN)
    logits = np.full((90, 15), -6.0, dtype=np.float32)
    for r in range(10):
        for f in range(9):
            logits[r * 9 + f, board[r][f]] = 6.0
    # Valid start board passes untouched
    dec, ori, repaired = decode_constrained_board(logits)
    assert dec == board and ori == "red_bottom" and repaired is False

    # Inject duplicate Red King outside palace (at rank=5, file=4)
    logits[5 * 9 + 4, 0] = -6.0
    logits[5 * 9 + 4, 5] = 8.0
    dec2, _ori2, repaired2 = decode_constrained_board(logits)
    assert repaired2 is True
    assert dec2[5][4] != 5
    assert sum(1 for r in range(10) for f in range(9) if dec2[r][f] == 5) == 1


def test_regularize_eight_keypoints() -> None:
    rect = [
        (100.0, 100.0), (500.0, 100.0), (500.0, 300.0), (100.0, 300.0),
        (100.0, 350.0), (500.0, 350.0), (500.0, 550.0), (100.0, 550.0),
    ]
    assert regularize_eight_keypoints(rect) == rect

    # Symmetric 3D camera trapezoid untouched
    trap = [
        (160.0, 120.0), (440.0, 120.0), (470.0, 280.0), (130.0, 280.0),
        (120.0, 330.0), (480.0, 330.0), (530.0, 580.0), (70.0, 580.0),
    ]
    assert regularize_eight_keypoints(trap) == trap

    # Single-corner Rook pull repaired cleanly
    pulled = list(rect)
    pulled[7] = (180.0, 670.0)
    fixed = regularize_eight_keypoints(pulled)
    assert np.hypot(fixed[7][0] - rect[7][0], fixed[7][1] - rect[7][1]) < 1e-6
    for i in range(7):
        assert np.hypot(fixed[i][0] - pulled[i][0], fixed[i][1] - pulled[i][1]) < 1e-6
