"""Dual-half projective geometry and Rust-aligned sampling primitives.

Matches `crates/xq_link_vision/src/geometry.rs` bit-for-bit in keypoint order,
board coordinates `(bf in 0..8, br in 0..9)`, rectified cell sampling, and
letterbox preprocessing.
"""

from __future__ import annotations

import math
import random
from dataclasses import dataclass
from typing import Any, Sequence

import numpy as np

from . import (
    BOARD_KEYPOINTS_8,
    CLASS_ID_TO_CHAR,
    GRID_CELL_SIZE,
    GRID_CROP_SCALE,
    LOC_INPUT_SIZE,
    PIECE_TO_CLASS_ID,
)


def solve_homography(
    src_pts: Sequence[tuple[float, float]],
    dst_pts: Sequence[tuple[float, float]],
) -> np.ndarray:
    """Solve 3x3 projective homography H mapping src_pts -> dst_pts."""
    a_rows: list[list[float]] = []
    b_vals: list[float] = []
    for (sx, sy), (dx, dy) in zip(src_pts, dst_pts):
        a_rows.append([sx, sy, 1.0, 0.0, 0.0, 0.0, -dx * sx, -dx * sy])
        b_vals.append(dx)
        a_rows.append([0.0, 0.0, 0.0, sx, sy, 1.0, -dy * sx, -dy * sy])
        b_vals.append(dy)
    a = np.asarray(a_rows, dtype=np.float64)
    b = np.asarray(b_vals, dtype=np.float64)
    h = np.linalg.solve(a, b)
    return np.array(
        [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], 1.0]],
        dtype=np.float64,
    )


def project_point(h: np.ndarray, bx: float, by: float) -> tuple[float, float]:
    nx = float(h[0, 0] * bx + h[0, 1] * by + h[0, 2])
    ny = float(h[1, 0] * bx + h[1, 1] * by + h[1, 2])
    nw = float(h[2, 0] * bx + h[2, 1] * by + h[2, 2])
    if abs(nw) < 1e-12:
        raise ValueError("Singular homography projection")
    return (nx / nw, ny / nw)


def project_points_vec(h: np.ndarray, bx: np.ndarray, by: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    nx = h[0, 0] * bx + h[0, 1] * by + h[0, 2]
    ny = h[1, 0] * bx + h[1, 1] * by + h[1, 2]
    nw = h[2, 0] * bx + h[2, 1] * by + h[2, 2]
    nw = np.where(np.abs(nw) < 1e-12, 1e-12, nw)
    return nx / nw, ny / nw


@dataclass(frozen=True)
class DualHalfGeometry:
    """Two-half planar homography geometry for a 9x10 Xiangqi board.

    Canonical 8 keypoints:
      0: (0,0) TL, 1: (8,0) TR, 2: (8,4) River-Top-Right, 3: (0,4) River-Top-Left,
      4: (0,5) River-Bot-Left, 5: (8,5) River-Bot-Right, 6: (8,9) BR, 7: (0,9) BL.
    Both `h_top` and `h_bot` are parameterized directly in global board coords
    `(bf in [0,8], br in [0,9])` so `board_point_to_image` needs no offset.
    """

    corners_8: tuple[tuple[float, float], ...]
    h_top: np.ndarray
    h_bot: np.ndarray
    h_full: np.ndarray

    @classmethod
    def from_eight_keypoints(
        cls,
        pts: Sequence[Sequence[float]],
    ) -> "DualHalfGeometry":
        if len(pts) != 8:
            raise ValueError(f"Expected 8 keypoints, got {len(pts)}")
        c8 = tuple((float(p[0]), float(p[1])) for p in pts)
        h_top = solve_homography(BOARD_KEYPOINTS_8[0:4], c8[0:4])
        h_bot = solve_homography(BOARD_KEYPOINTS_8[4:8], c8[4:8])
        outer_src = [(0.0, 0.0), (8.0, 0.0), (8.0, 9.0), (0.0, 9.0)]
        outer_dst = [c8[0], c8[1], c8[6], c8[7]]
        h_full = solve_homography(outer_src, outer_dst)
        return cls(corners_8=c8, h_top=h_top, h_bot=h_bot, h_full=h_full)

    @classmethod
    def from_four_corners(
        cls,
        corners_4: Sequence[Sequence[float]],
    ) -> "DualHalfGeometry":
        if len(corners_4) != 4:
            raise ValueError(f"Expected 4 corners, got {len(corners_4)}")
        dst4 = [(float(p[0]), float(p[1])) for p in corners_4]
        src4 = [(0.0, 0.0), (8.0, 0.0), (8.0, 9.0), (0.0, 9.0)]
        h_full = solve_homography(src4, dst4)
        c8 = tuple(project_point(h_full, bx, by) for bx, by in BOARD_KEYPOINTS_8)
        return cls(corners_8=c8, h_top=h_full.copy(), h_bot=h_full.copy(), h_full=h_full)

    @classmethod
    def from_meta(cls, meta: dict[str, Any]) -> "DualHalfGeometry":
        c8 = meta.get("corners_8")
        if isinstance(c8, list) and len(c8) == 8:
            return cls.from_eight_keypoints(c8)
        c4 = meta.get("corners")
        if isinstance(c4, list) and len(c4) == 4:
            return cls.from_four_corners(c4)
        raise ValueError("Metadata missing valid `corners_8` or `corners`")

    def outer_corners_4(self) -> list[tuple[float, float]]:
        return [self.corners_8[0], self.corners_8[1], self.corners_8[6], self.corners_8[7]]

    def board_point_to_image(self, bf: float, br: float) -> tuple[float, float]:
        h = self.h_top if br <= 4.5 else self.h_bot
        return project_point(h, bf, br)

    def cell_pitch_px(self) -> tuple[float, float]:
        c = self.corners_8
        w_top = math.hypot(c[1][0] - c[0][0], c[1][1] - c[0][1]) / 8.0
        w_bot = math.hypot(c[6][0] - c[7][0], c[6][1] - c[7][1]) / 8.0
        h_top = 0.5 * (
            math.hypot(c[3][0] - c[0][0], c[3][1] - c[0][1]) / 4.0
            + math.hypot(c[2][0] - c[1][0], c[2][1] - c[1][1]) / 4.0
        )
        h_bot = 0.5 * (
            math.hypot(c[7][0] - c[4][0], c[7][1] - c[4][1]) / 4.0
            + math.hypot(c[6][0] - c[5][0], c[6][1] - c[5][1]) / 4.0
        )
        return 0.5 * (w_top + w_bot), 0.5 * (h_top + h_bot)

    def jittered(self, rng: random.Random, max_frac: float = 0.03) -> "DualHalfGeometry":
        """Apply slight keypoint jitter proportional to cell pitch to simulate Stage 1 error."""
        px, py = self.cell_pitch_px()
        amp_x = max(0.5, px * max_frac)
        amp_y = max(0.5, py * max_frac)
        pts = [
            (x + rng.uniform(-amp_x, amp_x), y + rng.uniform(-amp_y, amp_y))
            for x, y in self.corners_8
        ]
        try:
            return DualHalfGeometry.from_eight_keypoints(pts)
        except Exception:
            return self


def regularize_eight_keypoints(
    pts: Sequence[Sequence[float]],
) -> list[tuple[float, float]]:
    """Repair a single outlier outer corner (e.g., Rook pull on opening boards).

    Uses mirrored river-axis symmetry while leaving clean 2D boards and
    symmetric 3D camera trapezoids completely untouched.
    Matches `crates/xq_link_vision/src/board_loc_ai.rs::regularize_eight_keypoints`.
    """
    orig = [(float(p[0]), float(p[1])) for p in pts]
    if len(orig) != 8:
        return orig

    def dist(a: tuple[float, float], b: tuple[float, float]) -> float:
        return math.hypot(a[0] - b[0], a[1] - b[1])

    sides = sorted(
        [
            dist(orig[0], orig[3]),
            dist(orig[1], orig[2]),
            dist(orig[7], orig[4]),
            dist(orig[6], orig[5]),
        ]
    )
    h_ref = 0.5 * (sides[1] + sides[2])
    if not math.isfinite(h_ref) or h_ref < 1e-3:
        return orig

    out = list(orig)
    halves = (
        (0, 1, 3, 2, 7, 6, 4, 5),
        (7, 6, 4, 5, 0, 1, 3, 2),
    )
    for ol, or_, rl, rr, ool, oor, orl, orr in halves:
        p_ol, p_or, p_rl, p_rr = orig[ol], orig[or_], orig[rl], orig[rr]
        riv_dx = p_rr[0] - p_rl[0]
        riv_dy = p_rr[1] - p_rl[1]
        riv_len = math.hypot(riv_dx, riv_dy)
        if not math.isfinite(riv_len) or riv_len < 1e-3:
            continue
        ux, uy = riv_dx / riv_len, riv_dy / riv_len
        nx, ny = -uy, ux

        vl = (p_ol[0] - p_rl[0], p_ol[1] - p_rl[1])
        vr = (p_or[0] - p_rr[0], p_or[1] - p_rr[1])
        par_l = vl[0] * ux + vl[1] * uy
        perp_l = vl[0] * nx + vl[1] * ny
        par_r = vr[0] * ux + vr[1] * uy
        perp_r = vr[0] * nx + vr[1] * ny

        cand_l = (
            p_rl[0] + (-par_r) * ux + perp_r * nx,
            p_rl[1] + (-par_r) * uy + perp_r * ny,
        )
        cand_r = (
            p_rr[0] + (-par_l) * ux + perp_l * nx,
            p_rr[1] + (-par_l) * uy + perp_l * ny,
        )

        if dist(p_ol, cand_l) <= 0.08 * h_ref:
            continue

        opp_vl = (orig[ool][0] - orig[orl][0], orig[ool][1] - orig[orl][1])
        opp_vr = (orig[oor][0] - orig[orr][0], orig[oor][1] - orig[orr][1])
        pred_l = (p_rl[0] - opp_vl[0], p_rl[1] - opp_vl[1])
        pred_r = (p_rr[0] - opp_vr[0], p_rr[1] - opp_vr[1])
        score_l = dist(p_ol, pred_l) / h_ref
        score_r = dist(p_or, pred_r) / h_ref

        if score_l > score_r * 1.8 + 0.03:
            out[ol] = cand_l
        elif score_r > score_l * 1.8 + 0.03:
            out[or_] = cand_r
    return out


def is_valid_eight_quad(pts: Sequence[Sequence[float]], min_span: float = 24.0) -> bool:
    if len(pts) != 8:
        return False
    xs = [float(p[0]) for p in pts]
    ys = [float(p[1]) for p in pts]
    if any(not (math.isfinite(v)) for v in xs + ys):
        return False
    if (max(xs) - min(xs)) < min_span or (max(ys) - min(ys)) < min_span:
        return False

    def quad_area(quad: Sequence[Sequence[float]]) -> float:
        s = 0.0
        for i in range(4):
            x1, y1 = quad[i]
            x2, y2 = quad[(i + 1) % 4]
            s += x1 * y2 - x2 * y1
        return 0.5 * s

    a_top = quad_area(pts[0:4])
    a_bot = quad_area(pts[4:8])
    return abs(a_top) > min_span * 2.0 and abs(a_bot) > min_span * 2.0 and (a_top * a_bot > 0.0)


def sample_90_cells_rectified_nchw(
    img_rgb_u8: np.ndarray,
    geom: DualHalfGeometry,
    orientation: str = "red_bottom",
    cell_size: int = GRID_CELL_SIZE,
    crop_scale: float = GRID_CROP_SCALE,
) -> np.ndarray:
    """Sample all 90 rectified cells into `[90, 3, cell_size, cell_size]` float32 in [0, 1].

    Row-major `(rank=0..9, file=0..8)` matching `xq_rules::Square::new(file, rank)`.
    Matches `crates/xq_link_vision/src/geometry.rs::sample_board_cells_rectified_nchw`.
    """
    if img_rgb_u8.ndim != 3 or img_rgb_u8.shape[2] < 3:
        raise ValueError(f"Expected HxWx3+ image array, got shape {img_rgb_u8.shape}")
    h_img, w_img = img_rgb_u8.shape[:2]
    max_x = float(max(0, w_img - 1))
    max_y = float(max(0, h_img - 1))
    rgb = img_rgb_u8[:, :, :3].astype(np.float32) * (1.0 / 255.0)

    offs = ((np.arange(cell_size, dtype=np.float64) + 0.5) / float(cell_size) - 0.5) * float(crop_scale)
    uu, vv = np.meshgrid(offs, offs)  # shape (cell_size, cell_size), indexing='xy'

    out = np.empty((90, 3, cell_size, cell_size), dtype=np.float32)
    is_black_bot = str(orientation).lower() == "black_bottom"

    for rank in range(10):
        for file_idx in range(9):
            cell_idx = rank * 9 + file_idx
            if is_black_bot:
                bf = float(8 - file_idx)
                br = float(rank)
            else:
                bf = float(file_idx)
                br = float(9 - rank)
            h_mat = geom.h_top if br <= 4.5 else geom.h_bot
            sx, sy = project_points_vec(h_mat, bf + uu, br + vv)
            sx = np.clip(sx, 0.0, max_x)
            sy = np.clip(sy, 0.0, max_y)

            x0 = np.floor(sx).astype(np.int32)
            y0 = np.floor(sy).astype(np.int32)
            x1 = np.minimum(x0 + 1, w_img - 1)
            y1 = np.minimum(y0 + 1, h_img - 1)
            fx = (sx - x0).astype(np.float32)[..., None]
            fy = (sy - y0).astype(np.float32)[..., None]

            p00 = rgb[y0, x0]
            p10 = rgb[y0, x1]
            p01 = rgb[y1, x0]
            p11 = rgb[y1, x1]

            w00 = (1.0 - fx) * (1.0 - fy)
            w10 = fx * (1.0 - fy)
            w01 = (1.0 - fx) * fy
            w11 = fx * fy
            patch = np.clip(p00 * w00 + p10 * w10 + p01 * w01 + p11 * w11, 0.0, 1.0)
            out[cell_idx] = np.transpose(patch, (2, 0, 1))
    return out


def letterbox_rgb_nchw(
    img_rgb_u8: np.ndarray,
    target_size: int = LOC_INPUT_SIZE,
) -> tuple[np.ndarray, float, float, float]:
    """Resize with aspect ratio preserved and center pad with 114/255 gray.

    Matches `crates/xq_link_vision/src/board_loc_ai.rs` and `detector.rs`.
    Returns `(tensor [1, 3, S, S] float32, scale, pad_x, pad_y)`.
    """
    from PIL import Image

    h_img, w_img = img_rgb_u8.shape[:2]
    scale = min(float(target_size) / max(1, w_img), float(target_size) / max(1, h_img))
    rw = max(1, min(target_size, int(round(w_img * scale))))
    rh = max(1, min(target_size, int(round(h_img * scale))))
    pad_x = float((target_size - rw) // 2)
    pad_y = float((target_size - rh) // 2)

    pil_img = Image.fromarray(img_rgb_u8[:, :, :3]).resize((rw, rh), Image.Resampling.BILINEAR)
    canvas = np.full((target_size, target_size, 3), 114.0 / 255.0, dtype=np.float32)
    resized = np.asarray(pil_img, dtype=np.float32) * (1.0 / 255.0)
    px_i, py_i = int(pad_x), int(pad_y)
    canvas[py_i : py_i + rh, px_i : px_i + rw, :] = resized
    tensor = np.transpose(canvas, (2, 0, 1))[None, ...].copy()
    return tensor, scale, pad_x, pad_y


def letterbox_points(
    pts: Sequence[Sequence[float]],
    scale: float,
    pad_x: float,
    pad_y: float,
    target_size: int = LOC_INPUT_SIZE,
) -> np.ndarray:
    """Map image-pixel points into normalized [0, 1] letterbox coordinates."""
    arr = np.asarray(pts, dtype=np.float32)
    out = np.empty_like(arr, dtype=np.float32)
    inv_s = 1.0 / float(target_size)
    out[:, 0] = (arr[:, 0] * scale + pad_x) * inv_s
    out[:, 1] = (arr[:, 1] * scale + pad_y) * inv_s
    return out


def unletterbox_points(
    pts_norm: np.ndarray,
    scale: float,
    pad_x: float,
    pad_y: float,
    orig_w: float,
    orig_h: float,
    target_size: int = LOC_INPUT_SIZE,
) -> list[tuple[float, float]]:
    """Map normalized [0, 1] letterbox points back to original image pixels."""
    out: list[tuple[float, float]] = []
    for p in pts_norm:
        x = (float(p[0]) * float(target_size) - pad_x) / scale
        y = (float(p[1]) * float(target_size) - pad_y) / scale
        x = max(0.0, min(orig_w, x))
        y = max(0.0, min(orig_h, y))
        out.append((x, y))
    return out


def parse_fen_board(fen: str) -> list[list[int]]:
    """Parse Xiangqi FEN placement into `board[rank][file]` (`rank=0` Red bottom)."""
    placement = fen.strip().split()[0]
    rows = placement.split("/")
    if len(rows) != 10:
        raise ValueError(f"Expected 10 ranks in FEN, got {len(rows)}: {fen!r}")
    board = [[0 for _ in range(9)] for _ in range(10)]
    for fen_row_idx, row_str in enumerate(rows):
        rank = 9 - fen_row_idx
        file_idx = 0
        for ch in row_str:
            if ch.isdigit():
                file_idx += int(ch)
            else:
                cls_id = PIECE_TO_CLASS_ID.get(ch)
                if cls_id is None:
                    raise ValueError(f"Unknown piece char {ch!r} in {fen!r}")
                if file_idx >= 9:
                    raise ValueError(f"FEN row overflow in {fen!r}")
                board[rank][file_idx] = cls_id
                file_idx += 1
        if file_idx != 9:
            raise ValueError(f"Expected 9 files on rank {rank}, got {file_idx} in {fen!r}")
    return board


def board_to_fen_placement(board: Sequence[Sequence[int]]) -> str:
    """Serialize `board[rank][file]` (`rank=0` Red bottom) to FEN placement string."""
    rows: list[str] = []
    for rank in range(9, -1, -1):
        empty_run = 0
        parts: list[str] = []
        for file_idx in range(9):
            cls_id = int(board[rank][file_idx])
            if cls_id == 0:
                empty_run += 1
            else:
                if empty_run > 0:
                    parts.append(str(empty_run))
                    empty_run = 0
                parts.append(CLASS_ID_TO_CHAR[cls_id])
        if empty_run > 0:
            parts.append(str(empty_run))
        rows.append("".join(parts))
    return "/".join(rows)


def assign_group_splits(
    groups: Sequence[tuple[str, str]],
    val_ratio: float = 0.2,
    seed: int = 42,
    val_themes: set[str] | None = None,
) -> dict[tuple[str, str], str]:
    """Strictly isolate `(theme, source)` groups between train and val."""
    unique = sorted(set(groups))
    if val_themes:
        return {g: ("val" if g[0] in val_themes else "train") for g in unique}
    if len(unique) <= 1:
        return {g: "train" for g in unique}
    rng = random.Random(seed)
    shuffled = list(unique)
    rng.shuffle(shuffled)
    n_val = max(1, min(len(unique) - 1, int(round(len(unique) * val_ratio))))
    val_set = set(shuffled[:n_val])
    return {g: ("val" if g in val_set else "train") for g in unique}
