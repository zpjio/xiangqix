#!/usr/bin/env python3
"""
XiangqiX Clean-Room Synthetic Xiangqi Dataset & Replay Generator
Zero external dependencies (pure-Python PNG encoder + projective homography renderer).
Outputs <stem>.png, YOLO 15-class <stem>.txt, and `docs/link-dataset.md` <stem>.json sidecars.
"""

from __future__ import annotations

import argparse
import json
import math
import random
import struct
import zlib
from dataclasses import dataclass
from pathlib import Path
from typing import Any

BRAND_ID = "xiangqix.com"
ASSET_LICENSE = "XiangqiX-Asset-1.0"

START_FEN = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1"

# Diverse legal positions for synthetic training / validation variety.
SAMPLE_FENS = [
    START_FEN,
    "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR b - - 1 1",
    "rnbakab1r/9/1c4nc1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR w - - 2 2",
    "rnbakab1r/9/1c4nc1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C1N2/9/RNBAKAB1R b - - 3 2",
    "r1bakab1r/9/1cn3nc1/p1p1p1p1p/9/2P6/P3P1P1P/1CN1C1N2/9/R1BAKAB1R w - - 4 4",
]

OPENING_3PLY_SEQUENCE = [
    (START_FEN, "start"),
    ("rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR b - - 1 1", "h2e2"),
    ("rnbakab1r/9/1c4nc1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR w - - 2 2", "h9g7"),
    ("rnbakab1r/9/1c4nc1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C1N2/9/RNBAKAB1R b - - 3 2", "h0g2"),
]

# Matches `xq_link_vision::template::CellClass` indices 1..=14 (0 reserved for board class in YOLO).
PIECE_TO_CLASS_ID = {
    "R": 1,
    "N": 2,
    "B": 3,
    "E": 3,
    "A": 4,
    "K": 5,
    "C": 6,
    "P": 7,
    "r": 8,
    "n": 9,
    "b": 10,
    "e": 10,
    "a": 11,
    "k": 12,
    "c": 13,
    "p": 14,
}


@dataclass(frozen=True)
class ThemePalette:
    name: str
    bg: tuple[int, int, int]
    board: tuple[int, int, int]
    line: tuple[int, int, int]
    disc: tuple[int, int, int]
    disc_rim: tuple[int, int, int]
    red_ink: tuple[int, int, int]
    black_ink: tuple[int, int, int]


THEMES: dict[str, ThemePalette] = {
    "wood": ThemePalette(
        name="synthetic_wood",
        bg=(36, 38, 42),
        board=(222, 186, 130),
        line=(72, 48, 28),
        disc=(246, 234, 206),
        disc_rim=(125, 92, 54),
        red_ink=(196, 32, 32),
        black_ink=(28, 30, 36),
    ),
    "dark": ThemePalette(
        name="synthetic_dark",
        bg=(18, 20, 24),
        board=(46, 52, 64),
        line=(130, 145, 168),
        disc=(72, 78, 92),
        disc_rim=(170, 182, 200),
        red_ink=(232, 82, 72),
        black_ink=(228, 234, 244),
    ),
    "slate": ThemePalette(
        name="synthetic_slate",
        bg=(30, 34, 38),
        board=(194, 198, 204),
        line=(54, 60, 72),
        disc=(242, 244, 247),
        disc_rim=(98, 108, 122),
        red_ink=(184, 42, 42),
        black_ink=(32, 36, 44),
    ),
    "jade": ThemePalette(
        name="synthetic_jade",
        bg=(24, 40, 34),
        board=(184, 214, 192),
        line=(38, 72, 54),
        disc=(244, 248, 240),
        disc_rim=(62, 112, 86),
        red_ink=(198, 36, 36),
        black_ink=(22, 42, 34),
    ),
    "ivory": ThemePalette(
        name="synthetic_ivory",
        bg=(48, 42, 36),
        board=(240, 228, 204),
        line=(92, 74, 52),
        disc=(252, 248, 238),
        disc_rim=(148, 122, 86),
        red_ink=(204, 28, 28),
        black_ink=(26, 26, 28),
    ),
    "mahogany": ThemePalette(
        name="synthetic_mahogany",
        bg=(28, 18, 14),
        board=(146, 92, 58),
        line=(54, 28, 16),
        disc=(236, 214, 178),
        disc_rim=(102, 58, 34),
        red_ink=(178, 24, 24),
        black_ink=(28, 22, 18),
    ),
    "parchment": ThemePalette(
        name="synthetic_parchment",
        bg=(60, 56, 48),
        board=(214, 202, 174),
        line=(68, 58, 44),
        disc=(238, 230, 212),
        disc_rim=(116, 102, 78),
        red_ink=(168, 38, 32),
        black_ink=(42, 38, 32),
    ),
}


def encode_png_rgba(width: int, height: int, rgba: bytearray) -> bytes:
    """Minimal deterministic PNG writer supporting RGBA 8-bit pixels."""

    def chunk(tag: bytes, payload: bytes) -> bytes:
        crc = zlib.crc32(tag + payload) & 0xFFFFFFFF
        return struct.pack(">I", len(payload)) + tag + payload + struct.pack(">I", crc)

    stride = width * 4
    raw = bytearray((stride + 1) * height)
    for y in range(height):
        src_off = y * stride
        dst_off = y * (stride + 1)
        raw[dst_off] = 0  # filter type None
        raw[dst_off + 1 : dst_off + 1 + stride] = rgba[src_off : src_off + stride]

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw), level=6)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", idat)
        + chunk(b"IEND", b"")
    )


def solve_homography(
    src_pts: list[tuple[float, float]],
    dst_pts: list[tuple[float, float]],
) -> list[list[float]]:
    """Solve 3x3 planar homography H mapping src -> dst via Gaussian elimination."""
    a: list[list[float]] = []
    for (sx, sy), (dx, dy) in zip(src_pts, dst_pts):
        a.append([sx, sy, 1.0, 0.0, 0.0, 0.0, -dx * sx, -dx * sy, dx])
        a.append([0.0, 0.0, 0.0, sx, sy, 1.0, -dy * sx, -dy * sy, dy])

    for col in range(8):
        pivot = max(range(col, 8), key=lambda r: abs(a[r][col]))
        if pivot != col:
            a[col], a[pivot] = a[pivot], a[col]
        div = a[col][col]
        if abs(div) < 1e-12:
            raise ValueError("singular homography")
        for c in range(col, 9):
            a[col][c] /= div
        for r in range(8):
            if r == col:
                continue
            factor = a[r][col]
            if abs(factor) > 1e-15:
                for c in range(col, 9):
                    a[r][c] -= factor * a[col][c]

    return [
        [a[0][8], a[1][8], a[2][8]],
        [a[3][8], a[4][8], a[5][8]],
        [a[6][8], a[7][8], 1.0],
    ]


def apply_h(h: list[list[float]], x: float, y: float) -> tuple[float, float]:
    nx = h[0][0] * x + h[0][1] * y + h[0][2]
    ny = h[1][0] * x + h[1][1] * y + h[1][2]
    nw = h[2][0] * x + h[2][1] * y + h[2][2]
    return (nx / nw, ny / nw)


class Canvas:
    def __init__(self, width: int, height: int, bg: tuple[int, int, int]) -> None:
        self.width = width
        self.height = height
        pixel = bytes((bg[0], bg[1], bg[2], 255))
        self.buf = bytearray(pixel * (width * height))

    def put_px(self, x: int, y: int, rgb: tuple[int, int, int]) -> None:
        if 0 <= x < self.width and 0 <= y < self.height:
            off = (y * self.width + x) * 4
            self.buf[off] = rgb[0]
            self.buf[off + 1] = rgb[1]
            self.buf[off + 2] = rgb[2]

    def fill_rect(self, x0: int, y0: int, x1: int, y1: int, rgb: tuple[int, int, int]) -> None:
        cx0 = max(0, min(x0, x1))
        cx1 = min(self.width - 1, max(x0, x1))
        cy0 = max(0, min(y0, y1))
        cy1 = min(self.height - 1, max(y0, y1))
        if cx0 > cx1 or cy0 > cy1:
            return
        row_bytes = bytes((rgb[0], rgb[1], rgb[2], 255)) * (cx1 - cx0 + 1)
        for y in range(cy0, cy1 + 1):
            off = (y * self.width + cx0) * 4
            self.buf[off : off + len(row_bytes)] = row_bytes

    def fill_quad(
        self,
        pts: list[tuple[float, float]],
        rgb: tuple[int, int, int],
    ) -> None:
        min_x = max(0, int(math.floor(min(p[0] for p in pts))))
        max_x = min(self.width - 1, int(math.ceil(max(p[0] for p in pts))))
        min_y = max(0, int(math.floor(min(p[1] for p in pts))))
        max_y = min(self.height - 1, int(math.ceil(max(p[1] for p in pts))))
        n = len(pts)
        for y in range(min_y, max_y + 1):
            for x in range(min_x, max_x + 1):
                inside = False
                j = n - 1
                px, py = x + 0.5, y + 0.5
                for i in range(n):
                    xi, yi = pts[i]
                    xj, yj = pts[j]
                    if ((yi > py) != (yj > py)) and (
                        px < (xj - xi) * (py - yi) / ((yj - yi) or 1e-12) + xi
                    ):
                        inside = not inside
                    j = i
                if inside:
                    self.put_px(x, y, rgb)

    def draw_line(
        self,
        x0: float,
        y0: float,
        x1: float,
        y1: float,
        radius: int,
        rgb: tuple[int, int, int],
    ) -> None:
        steps = max(1, int(math.ceil(max(abs(x1 - x0), abs(y1 - y0)))))
        for i in range(steps + 1):
            t = i / steps
            x = int(round(x0 + (x1 - x0) * t))
            y = int(round(y0 + (y1 - y0) * t))
            if radius == 0:
                self.put_px(x, y, rgb)
            else:
                for dy in range(-radius, radius + 1):
                    for dx in range(-radius, radius + 1):
                        self.put_px(x + dx, y + dy, rgb)

    def fill_circle(self, cx: int, cy: int, r: int, rgb: tuple[int, int, int]) -> None:
        r2 = r * r
        for dy in range(-r, r + 1):
            span = int(math.floor(math.sqrt(max(0, r2 - dy * dy))))
            x0 = max(0, cx - span)
            x1 = min(self.width - 1, cx + span)
            y = cy + dy
            if 0 <= y < self.height and x0 <= x1:
                row_bytes = bytes((rgb[0], rgb[1], rgb[2], 255)) * (x1 - x0 + 1)
                off = (y * self.width + x0) * 4
                self.buf[off : off + len(row_bytes)] = row_bytes

    def stroke_circle(self, cx: int, cy: int, r: int, rgb: tuple[int, int, int]) -> None:
        r2 = r * r
        inner2 = max(0, r - 2) ** 2
        for dy in range(-r, r + 1):
            for dx in range(-r, r + 1):
                d2 = dx * dx + dy * dy
                if inner2 <= d2 <= r2:
                    self.put_px(cx + dx, cy + dy, rgb)

    def draw_glyph(self, cx: int, cy: int, r: int, piece: str, ink: tuple[int, int, int]) -> None:
        s = max(3, int(round(r * 0.52)))
        kind = piece.upper()
        rad = 1
        if kind == "K":
            self.draw_line(cx - s, cy, cx + s, cy, rad, ink)
            self.draw_line(cx, cy - s, cx, cy + s, rad, ink)
            self.draw_line(cx - s, cy - s, cx + s, cy - s, rad, ink)
        elif kind == "A":
            self.draw_line(cx - s, cy - s, cx + s, cy + s, rad, ink)
            self.draw_line(cx + s, cy - s, cx - s, cy + s, rad, ink)
        elif kind in ("B", "E"):
            self.draw_line(cx, cy - s, cx + s, cy, rad, ink)
            self.draw_line(cx + s, cy, cx, cy + s, rad, ink)
            self.draw_line(cx, cy + s, cx - s, cy, rad, ink)
            self.draw_line(cx - s, cy, cx, cy - s, rad, ink)
        elif kind == "N":
            self.draw_line(cx - s // 2, cy - s, cx - s // 2, cy + s, rad, ink)
            self.draw_line(cx - s // 2, cy - s, cx + s, cy - s, rad, ink)
            self.draw_line(cx - s // 2, cy, cx + s, cy + s, rad, ink)
        elif kind == "R":
            self.draw_line(cx - s, cy - s, cx + s, cy - s, rad, ink)
            self.draw_line(cx - s, cy + s, cx + s, cy + s, rad, ink)
            self.draw_line(cx - s, cy - s, cx - s, cy + s, rad, ink)
            self.draw_line(cx + s, cy - s, cx + s, cy + s, rad, ink)
            self.draw_line(cx, cy - s, cx, cy + s, rad, ink)
        elif kind == "C":
            self.draw_line(cx - s, cy - s // 2, cx + s, cy - s // 2, rad, ink)
            self.draw_line(cx - s, cy + s // 2, cx + s, cy + s // 2, rad, ink)
            self.draw_line(cx + s // 2, cy - s, cx + s // 2, cy + s, rad, ink)
        elif kind == "P":
            self.draw_line(cx, cy - s, cx + s, cy + s, rad, ink)
            self.draw_line(cx + s, cy + s, cx - s, cy + s, rad, ink)
            self.draw_line(cx - s, cy + s, cx, cy - s, rad, ink)

    def apply_gain_and_noise(self, rng: random.Random, lighting_scale: float, noise_amp: int) -> None:
        if abs(lighting_scale - 1.0) < 1e-3 and noise_amp <= 0:
            return
        buf = self.buf
        for i in range(0, len(buf), 4):
            n = rng.randint(-noise_amp, noise_amp) if noise_amp > 0 else 0
            for ch in range(3):
                v = int(round(buf[i + ch] * lighting_scale)) + n
                buf[i + ch] = 0 if v < 0 else 255 if v > 255 else v


def parse_fen_board(fen: str) -> dict[tuple[int, int], str]:
    board_part = fen.strip().split()[0]
    rows = board_part.split("/")
    if len(rows) != 10:
        raise ValueError(f"Expected 10 ranks in FEN, got {len(rows)}: {fen}")
    pieces: dict[tuple[int, int], str] = {}
    for r_idx, row in enumerate(rows):
        file_idx = 0
        for ch in row:
            if ch.isdigit():
                file_idx += int(ch)
            else:
                if ch not in PIECE_TO_CLASS_ID:
                    raise ValueError(f"Unknown piece '{ch}' in FEN")
                pieces[(file_idx, r_idx)] = ch
                file_idx += 1
        if file_idx != 9:
            raise ValueError(f"Expected 9 files on FEN rank {r_idx}, got {file_idx}")
    return pieces


def render_sample(
    fen: str,
    theme: ThemePalette,
    mode: str,
    orientation: str,
    rng: random.Random,
    width: int = 440,
    height: int = 480,
) -> tuple[bytes, list[str], dict[str, Any]]:
    x0, y0, dx, dy = 60.0, 60.0, 40.0, 40.0
    if mode == "camera":
        tilt_x = rng.uniform(-16.0, 16.0)
        tilt_y = rng.uniform(-10.0, 10.0)
        perspective_deg = round(rng.uniform(2.0, 7.5), 2)
        corners = [
            (x0 + tilt_x, y0 + max(0.0, tilt_y)),
            (x0 + 8.0 * dx - tilt_x * 0.6, y0 + max(0.0, -tilt_y)),
            (x0 + 8.0 * dx + tilt_x * 0.4, y0 + 9.0 * dy + tilt_y * 0.5),
            (x0 - tilt_x * 0.4, y0 + 9.0 * dy - tilt_y * 0.5),
        ]
        lighting_scale = rng.uniform(0.88, 1.08)
        lighting_label = "warm_indoor" if lighting_scale >= 1.0 else "dim_desk"
        noise_amp = 4
        device = "synthetic_camera_1080p"
    else:
        perspective_deg = 0.0
        corners = [
            (x0, y0),
            (x0 + 8.0 * dx, y0),
            (x0 + 8.0 * dx, y0 + 9.0 * dy),
            (x0, y0 + 9.0 * dy),
        ]
        lighting_scale = 1.0
        lighting_label = None
        noise_amp = 0
        device = None

    h = solve_homography([(0.0, 0.0), (8.0, 0.0), (8.0, 9.0), (0.0, 9.0)], corners)
    canvas = Canvas(width, height, theme.bg)

    outer_pts = [
        apply_h(h, -0.6, -0.6),
        apply_h(h, 8.6, -0.6),
        apply_h(h, 8.6, 9.6),
        apply_h(h, -0.6, 9.6),
    ]
    if mode == "screen":
        canvas.fill_rect(
            int(round(outer_pts[0][0])),
            int(round(outer_pts[0][1])),
            int(round(outer_pts[2][0])),
            int(round(outer_pts[2][1])),
            theme.board,
        )
    else:
        canvas.fill_quad(outer_pts, theme.board)

    # 10 horizontal lines
    for r in range(10):
        p0 = apply_h(h, 0.0, float(r))
        p1 = apply_h(h, 8.0, float(r))
        canvas.draw_line(p0[0], p0[1], p1[0], p1[1], 1, theme.line)

    # 9 vertical lines (river gap rows 4..5 for interior files)
    for f in range(9):
        if f in (0, 8):
            p0 = apply_h(h, float(f), 0.0)
            p1 = apply_h(h, float(f), 9.0)
            canvas.draw_line(p0[0], p0[1], p1[0], p1[1], 1, theme.line)
        else:
            p0 = apply_h(h, float(f), 0.0)
            p1 = apply_h(h, float(f), 4.0)
            canvas.draw_line(p0[0], p0[1], p1[0], p1[1], 1, theme.line)
            p2 = apply_h(h, float(f), 5.0)
            p3 = apply_h(h, float(f), 9.0)
            canvas.draw_line(p2[0], p2[1], p3[0], p3[1], 1, theme.line)

    # Palace diagonals
    for r0 in (0.0, 7.0):
        a0 = apply_h(h, 3.0, r0)
        a1 = apply_h(h, 5.0, r0 + 2.0)
        b0 = apply_h(h, 5.0, r0)
        b1 = apply_h(h, 3.0, r0 + 2.0)
        canvas.draw_line(a0[0], a0[1], a1[0], a1[1], 1, theme.line)
        canvas.draw_line(b0[0], b0[1], b1[0], b1[1], 1, theme.line)

    # Pieces + YOLO annotations
    pieces = parse_fen_board(fen)
    r_disc = int(round(min(dx, dy) * 0.40))
    yolo_lines: list[str] = []

    bx_vals = [p[0] for p in outer_pts]
    by_vals = [p[1] for p in outer_pts]
    b_min_x = max(0.0, min(bx_vals))
    b_max_x = min(float(width), max(bx_vals))
    b_min_y = max(0.0, min(by_vals))
    b_max_y = min(float(height), max(by_vals))
    yolo_lines.append(
        f"0 {((b_min_x + b_max_x) * 0.5) / width:.6f} {((b_min_y + b_max_y) * 0.5) / height:.6f} "
        f"{(b_max_x - b_min_x) / width:.6f} {(b_max_y - b_min_y) / height:.6f}"
    )

    bw_box = (dx * 0.84) / width
    bh_box = (dy * 0.84) / height
    for (file_idx, fen_row), piece_ch in sorted(pieces.items()):
        if orientation == "red_bottom":
            gf, gr = float(file_idx), float(fen_row)
        else:
            gf, gr = float(8 - file_idx), float(9 - fen_row)
        px, py = apply_h(h, gf, gr)
        icx, icy = int(round(px)), int(round(py))
        canvas.fill_circle(icx, icy, r_disc, theme.disc)
        canvas.stroke_circle(icx, icy, r_disc, theme.disc_rim)
        ink = theme.red_ink if piece_ch.isupper() else theme.black_ink
        canvas.draw_glyph(icx, icy, r_disc, piece_ch, ink)

        cls_id = PIECE_TO_CLASS_ID[piece_ch]
        cx_n = min(1.0, max(0.0, px / width))
        cy_n = min(1.0, max(0.0, py / height))
        yolo_lines.append(f"{cls_id} {cx_n:.6f} {cy_n:.6f} {bw_box:.6f} {bh_box:.6f}")

    canvas.apply_gain_and_noise(rng, lighting_scale, noise_amp)
    png_bytes = encode_png_rgba(width, height, canvas.buf)

    meta: dict[str, Any] = {
        "brand": BRAND_ID,
        "asset_license": ASSET_LICENSE,
        "fen": fen,
        "corners": [[round(c[0], 2), round(c[1], 2)] for c in corners],
        "orientation": orientation,
        "source": "camera" if mode == "camera" else "screen",
        "theme": theme.name,
        "backend": "synth",
        "device": device,
        "lighting": lighting_label,
        "perspective_deg": perspective_deg,
    }
    return png_bytes, yolo_lines, meta


def write_dataset(
    out_dir: Path,
    count: int,
    theme_names: list[str],
    mode: str,
    seed: int,
) -> None:
    rng = random.Random(seed)
    img_dir = out_dir / "images"
    lbl_dir = out_dir / "labels"
    meta_dir = out_dir / "meta"
    img_dir.mkdir(parents=True, exist_ok=True)
    lbl_dir.mkdir(parents=True, exist_ok=True)
    meta_dir.mkdir(parents=True, exist_ok=True)

    for i in range(count):
        theme = THEMES[theme_names[i % len(theme_names)]]
        fen = SAMPLE_FENS[i % len(SAMPLE_FENS)]
        orientation = "red_bottom"
        stem = f"{mode}_{theme_names[i % len(theme_names)]}_{i:04d}"
        png_bytes, yolo_lines, meta = render_sample(fen, theme, mode, orientation, rng)
        (img_dir / f"{stem}.png").write_bytes(png_bytes)
        (lbl_dir / f"{stem}.txt").write_text("\n".join(yolo_lines) + "\n", "utf-8")
        (meta_dir / f"{stem}.json").write_text(json.dumps(meta, indent=2) + "\n", "utf-8")


def write_replay_sequence(replay_dir: Path, theme_name: str, seed: int) -> None:
    rng = random.Random(seed)
    theme = THEMES[theme_name]
    replay_dir.mkdir(parents=True, exist_ok=True)
    frames_meta: list[dict[str, Any]] = []
    for idx, (fen, move_uci) in enumerate(OPENING_3PLY_SEQUENCE):
        png_bytes, _yolo, meta = render_sample(fen, theme, "screen", "red_bottom", rng)
        filename = f"{idx:04d}.png"
        (replay_dir / filename).write_bytes(png_bytes)
        frames_meta.append({"file": filename, "move": move_uci, **meta})

    manifest = {
        "brand": BRAND_ID,
        "asset_license": ASSET_LICENSE,
        "theme": theme.name,
        "frames": frames_meta,
    }
    (replay_dir / "replay.json").write_text(json.dumps(manifest, indent=2) + "\n", "utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate clean-room synthetic Xiangqi datasets")
    parser.add_argument("--out", type=Path, default=None, help="Output dataset root directory")
    parser.add_argument("--count", type=int, default=3, help="Number of samples to generate")
    parser.add_argument(
        "--theme",
        default="wood",
        help="Theme name or comma-separated list (`wood`, `dark`, `slate`)",
    )
    parser.add_argument("--mode", choices=["screen", "camera"], default="screen")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument(
        "--replay-dir",
        type=Path,
        default=None,
        help="Generate deterministic 3-ply replay PNG sequence in this directory",
    )
    args = parser.parse_args()

    theme_names = [t.strip() for t in args.theme.split(",") if t.strip()]
    for t in theme_names:
        if t not in THEMES:
            raise ValueError(f"Unknown theme '{t}'. Valid: {sorted(THEMES)}")

    if args.out is not None:
        write_dataset(args.out, args.count, theme_names, args.mode, args.seed)
        print(f"Generated {args.count} samples in {args.out}")

    if args.replay_dir is not None:
        write_replay_sequence(args.replay_dir, theme_names[0], args.seed)
        print(f"Generated {len(OPENING_3PLY_SEQUENCE)} replay frames in {args.replay_dir}")

    if args.out is None and args.replay_dir is None:
        parser.error("Specify --out and/or --replay-dir")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
