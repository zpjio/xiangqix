#!/usr/bin/env python3
"""
XiangqiX Clean-Room Synthetic Xiangqi Dataset & Replay Generator (v2).

Supports two renderers:
  - `rich` (default when Pillow/NumPy available): Authentic CJK fonts, 20 themes,
    4 piece styles (carved_3d / flat_modern / inverted_solid / wood_textured),
    non-uniform river gap + fold crease (`corners_8`), procedural legal positions,
    screen UI artifacts, camera 3D perspective & lighting, explicit occlusion masks,
    and negative non-board rejection scenes.
  - `geometric`: Zero-dependency pure-Python fallback preserving 100% compatibility
    with legacy `fixtures/link/` tests.
"""

from __future__ import annotations

import argparse
import json
import math
import random
import struct
import zlib
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Any

BRAND_ID = "xiangqix.com"
ASSET_LICENSE = "XiangqiX-Asset-1.0"

START_FEN = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1"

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

PIECE_TO_CLASS_ID = {
    "R": 1, "N": 2, "B": 3, "E": 3, "A": 4, "K": 5, "C": 6, "P": 7,
    "r": 8, "n": 9, "b": 10, "e": 10, "a": 11, "k": 12, "c": 13, "p": 14,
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


LEGACY_THEMES: dict[str, ThemePalette] = {
    "wood": ThemePalette("synthetic_wood", (36, 38, 42), (222, 186, 130), (72, 48, 28), (246, 234, 206), (125, 92, 54), (196, 32, 32), (28, 30, 36)),
    "dark": ThemePalette("synthetic_dark", (18, 20, 24), (46, 52, 64), (130, 145, 168), (72, 78, 92), (170, 182, 200), (232, 82, 72), (228, 234, 244)),
    "slate": ThemePalette("synthetic_slate", (30, 34, 38), (194, 198, 204), (54, 60, 72), (242, 244, 247), (98, 108, 122), (184, 42, 42), (32, 36, 44)),
    "jade": ThemePalette("synthetic_jade", (24, 40, 34), (184, 214, 192), (38, 72, 54), (244, 248, 240), (62, 112, 86), (198, 36, 36), (22, 42, 34)),
    "ivory": ThemePalette("synthetic_ivory", (48, 42, 36), (240, 228, 204), (92, 74, 52), (252, 248, 238), (148, 122, 86), (204, 28, 28), (26, 26, 28)),
    "mahogany": ThemePalette("synthetic_mahogany", (28, 18, 14), (146, 92, 58), (54, 28, 16), (236, 214, 178), (102, 58, 34), (178, 24, 24), (28, 22, 18)),
    "parchment": ThemePalette("synthetic_parchment", (60, 56, 48), (214, 202, 174), (68, 58, 44), (238, 230, 212), (116, 102, 78), (168, 38, 32), (42, 38, 32)),
}


def encode_png_rgba(width: int, height: int, rgba: bytearray) -> bytes:
    def chunk(tag: bytes, payload: bytes) -> bytes:
        crc = zlib.crc32(tag + payload) & 0xFFFFFFFF
        return struct.pack(">I", len(payload)) + tag + payload + struct.pack(">I", crc)

    stride = width * 4
    raw = bytearray((stride + 1) * height)
    for y in range(height):
        src_off = y * stride
        dst_off = y * (stride + 1)
        raw[dst_off] = 0
        raw[dst_off + 1 : dst_off + 1 + stride] = rgba[src_off : src_off + stride]
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw), level=6)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def _solve_homography_py(src_pts, dst_pts):
    a = []
    for (sx, sy), (dx, dy) in zip(src_pts, dst_pts):
        a.append([sx, sy, 1.0, 0.0, 0.0, 0.0, -dx * sx, -dx * sy, dx])
        a.append([0.0, 0.0, 0.0, sx, sy, 1.0, -dy * sx, -dy * sy, dy])
    for col in range(8):
        pivot = max(range(col, 8), key=lambda r: abs(a[r][col]))
        if pivot != col:
            a[col], a[pivot] = a[pivot], a[col]
        div = a[col][col]
        for c in range(col, 9):
            a[col][c] /= div
        for r in range(8):
            if r == col:
                continue
            factor = a[r][col]
            if abs(factor) > 1e-15:
                for c in range(col, 9):
                    a[r][c] -= factor * a[col][c]
    return [[a[0][8], a[1][8], a[2][8]], [a[3][8], a[4][8], a[5][8]], [a[6][8], a[7][8], 1.0]]


def _apply_h_py(h, x: float, y: float) -> tuple[float, float]:
    nx = h[0][0] * x + h[0][1] * y + h[0][2]
    ny = h[1][0] * x + h[1][1] * y + h[1][2]
    nw = h[2][0] * x + h[2][1] * y + h[2][2]
    return (nx / nw, ny / nw)


class _Canvas:
    def __init__(self, width: int, height: int, bg: tuple[int, int, int]) -> None:
        self.width = width
        self.height = height
        self.buf = bytearray(bytes((bg[0], bg[1], bg[2], 255)) * (width * height))

    def put_px(self, x: int, y: int, rgb: tuple[int, int, int]) -> None:
        if 0 <= x < self.width and 0 <= y < self.height:
            off = (y * self.width + x) * 4
            self.buf[off], self.buf[off + 1], self.buf[off + 2] = rgb

    def fill_rect(self, x0: int, y0: int, x1: int, y1: int, rgb: tuple[int, int, int]) -> None:
        cx0, cx1 = max(0, min(x0, x1)), min(self.width - 1, max(x0, x1))
        cy0, cy1 = max(0, min(y0, y1)), min(self.height - 1, max(y0, y1))
        if cx0 > cx1 or cy0 > cy1:
            return
        row_bytes = bytes((rgb[0], rgb[1], rgb[2], 255)) * (cx1 - cx0 + 1)
        for y in range(cy0, cy1 + 1):
            off = (y * self.width + cx0) * 4
            self.buf[off : off + len(row_bytes)] = row_bytes

    def fill_quad(self, pts, rgb):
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
                    if ((yi > py) != (yj > py)) and (px < (xj - xi) * (py - yi) / ((yj - yi) or 1e-12) + xi):
                        inside = not inside
                    j = i
                if inside:
                    self.put_px(x, y, rgb)

    def draw_line(self, x0: float, y0: float, x1: float, y1: float, radius: int, rgb):
        steps = max(1, int(math.ceil(max(abs(x1 - x0), abs(y1 - y0)))))
        for i in range(steps + 1):
            t = i / steps
            x, y = int(round(x0 + (x1 - x0) * t)), int(round(y0 + (y1 - y0) * t))
            for dy in range(-radius, radius + 1):
                for dx in range(-radius, radius + 1):
                    self.put_px(x + dx, y + dy, rgb)

    def fill_circle(self, cx: int, cy: int, r: int, rgb):
        r2 = r * r
        for dy in range(-r, r + 1):
            span = int(math.floor(math.sqrt(max(0, r2 - dy * dy))))
            x0, x1, y = max(0, cx - span), min(self.width - 1, cx + span), cy + dy
            if 0 <= y < self.height and x0 <= x1:
                row_bytes = bytes((rgb[0], rgb[1], rgb[2], 255)) * (x1 - x0 + 1)
                off = (y * self.width + x0) * 4
                self.buf[off : off + len(row_bytes)] = row_bytes

    def stroke_circle(self, cx: int, cy: int, r: int, rgb):
        r2, inner2 = r * r, max(0, r - 2) ** 2
        for dy in range(-r, r + 1):
            for dx in range(-r, r + 1):
                if inner2 <= dx * dx + dy * dy <= r2:
                    self.put_px(cx + dx, cy + dy, rgb)

    def draw_glyph(self, cx: int, cy: int, r: int, piece: str, ink):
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


def _parse_fen_py(fen: str) -> dict[tuple[int, int], str]:
    rows = fen.strip().split()[0].split("/")
    pieces: dict[tuple[int, int], str] = {}
    for r_idx, row in enumerate(rows):
        f = 0
        for ch in row:
            if ch.isdigit():
                f += int(ch)
            else:
                pieces[(f, r_idx)] = ch
                f += 1
    return pieces


def render_geometric_sample(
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
        lighting_label, device = "warm_indoor", "synthetic_camera_1080p"
    else:
        perspective_deg = 0.0
        corners = [(x0, y0), (x0 + 8.0 * dx, y0), (x0 + 8.0 * dx, y0 + 9.0 * dy), (x0, y0 + 9.0 * dy)]
        lighting_label, device = None, None

    h = _solve_homography_py([(0.0, 0.0), (8.0, 0.0), (8.0, 9.0), (0.0, 9.0)], corners)
    canvas = _Canvas(width, height, theme.bg)
    outer_pts = [_apply_h_py(h, -0.6, -0.6), _apply_h_py(h, 8.6, -0.6), _apply_h_py(h, 8.6, 9.6), _apply_h_py(h, -0.6, 9.6)]
    if mode == "screen":
        canvas.fill_rect(int(round(outer_pts[0][0])), int(round(outer_pts[0][1])), int(round(outer_pts[2][0])), int(round(outer_pts[2][1])), theme.board)
    else:
        canvas.fill_quad(outer_pts, theme.board)
    for r in range(10):
        canvas.draw_line(*_apply_h_py(h, 0.0, float(r)), *_apply_h_py(h, 8.0, float(r)), 1, theme.line)
    for f in range(9):
        if f in (0, 8):
            canvas.draw_line(*_apply_h_py(h, float(f), 0.0), *_apply_h_py(h, float(f), 9.0), 1, theme.line)
        else:
            canvas.draw_line(*_apply_h_py(h, float(f), 0.0), *_apply_h_py(h, float(f), 4.0), 1, theme.line)
            canvas.draw_line(*_apply_h_py(h, float(f), 5.0), *_apply_h_py(h, float(f), 9.0), 1, theme.line)
    for r0 in (0.0, 7.0):
        canvas.draw_line(*_apply_h_py(h, 3.0, r0), *_apply_h_py(h, 5.0, r0 + 2.0), 1, theme.line)
        canvas.draw_line(*_apply_h_py(h, 5.0, r0), *_apply_h_py(h, 3.0, r0 + 2.0), 1, theme.line)

    pieces = _parse_fen_py(fen)
    r_disc = int(round(min(dx, dy) * 0.40))
    bx0, bx1 = max(0.0, min(p[0] for p in outer_pts)), min(float(width), max(p[0] for p in outer_pts))
    by0, by1 = max(0.0, min(p[1] for p in outer_pts)), min(float(height), max(p[1] for p in outer_pts))
    yolo_lines = [f"0 {((bx0 + bx1) * 0.5) / width:.6f} {((by0 + by1) * 0.5) / height:.6f} {(bx1 - bx0) / width:.6f} {(by1 - by0) / height:.6f}"]
    bw_n, bh_n = (dx * 0.84) / width, (dy * 0.84) / height
    for (fi, fr), ch in sorted(pieces.items()):
        gf, gr = (float(fi), float(fr)) if orientation == "red_bottom" else (float(8 - fi), float(9 - fr))
        px, py = _apply_h_py(h, gf, gr)
        icx, icy = int(round(px)), int(round(py))
        canvas.fill_circle(icx, icy, r_disc, theme.disc)
        canvas.stroke_circle(icx, icy, r_disc, theme.disc_rim)
        canvas.draw_glyph(icx, icy, r_disc, ch, theme.red_ink if ch.isupper() else theme.black_ink)
        yolo_lines.append(f"{PIECE_TO_CLASS_ID[ch]} {min(1.0, max(0.0, px / width)):.6f} {min(1.0, max(0.0, py / height)):.6f} {bw_n:.6f} {bh_n:.6f}")

    meta = {
        "brand": BRAND_ID,
        "asset_license": ASSET_LICENSE,
        "has_board": True,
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
    return encode_png_rgba(width, height, canvas.buf), yolo_lines, meta


def _render_rich_worker(args_tuple: tuple[Any, ...]) -> None:
    (
        idx, out_dir_str, theme_name, mode, seed, width, height,
        font_dir, occ_prob, opp_rot_prob, fens, is_neg,
    ) = args_tuple
    from PIL import Image
    from vision_core.positions import generate_random_position
    from vision_core.renderer import THEMES, render_negative_scene, render_rich_sample

    out_dir = Path(out_dir_str)
    rng = random.Random(seed)
    if is_neg:
        stem = f"neg_{idx:04d}"
        rgb, meta = render_negative_scene(rng, width=width, height=height)
        Image.fromarray(rgb, mode="RGB").save(out_dir / "images" / f"{stem}.png", format="PNG")
        (out_dir / "labels" / f"{stem}.txt").write_text("", encoding="utf-8")
        (out_dir / "meta" / f"{stem}.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
        return

    theme = THEMES[theme_name]
    actual_mode = rng.choice(["screen", "camera"]) if mode == "mixed" else mode
    orientation = "black_bottom" if rng.random() < 0.35 else "red_bottom"
    fen = rng.choice(fens) if fens else generate_random_position(rng, phase="mixed")
    stem = f"{actual_mode}_{theme_name}_{idx:04d}"
    rgb, _geom, yolo_lines, meta = render_rich_sample(
        fen=fen,
        theme=theme,
        mode=actual_mode,
        orientation=orientation,
        rng=rng,
        width=width,
        height=height,
        font_dir=font_dir,
        occlusion_prob=occ_prob,
        opponent_rot_prob=opp_rot_prob if actual_mode == "camera" else 0.0,
    )
    Image.fromarray(rgb, mode="RGB").save(out_dir / "images" / f"{stem}.png", format="PNG")
    (out_dir / "labels" / f"{stem}.txt").write_text("\n".join(yolo_lines) + "\n", encoding="utf-8")
    (out_dir / "meta" / f"{stem}.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")


def write_rich_dataset(
    out_dir: Path,
    count: int,
    theme_names: list[str],
    mode: str,
    seed: int,
    width: int,
    height: int,
    workers: int,
    negatives: int,
    font_dir: str | None,
    occ_prob: float,
    opp_rot_prob: float,
    fen_file: Path | None,
) -> None:
    from vision_core.positions import load_fen_file
    from vision_core.renderer import THEMES

    for t in theme_names:
        if t not in THEMES:
            raise ValueError(f"Unknown rich theme '{t}'. Valid: {sorted(THEMES)}")
    fens = load_fen_file(fen_file) if fen_file else None

    for sub in ("images", "labels", "meta"):
        (out_dir / sub).mkdir(parents=True, exist_ok=True)

    jobs: list[tuple[Any, ...]] = []
    for i in range(count):
        tname = theme_names[i % len(theme_names)]
        jobs.append(
            (i, str(out_dir), tname, mode, seed + i * 97, width, height, font_dir, occ_prob, opp_rot_prob, fens, False)
        )
    for j in range(negatives):
        jobs.append(
            (j, str(out_dir), "", mode, seed + 1_000_000 + j * 131, width, height, font_dir, 0.0, 0.0, None, True)
        )

    if workers > 1 and len(jobs) > 4:
        with ProcessPoolExecutor(max_workers=workers) as ex:
            list(ex.map(_render_rich_worker, jobs))
    else:
        for job in jobs:
            _render_rich_worker(job)


def write_geometric_dataset(out_dir: Path, count: int, theme_names: list[str], mode: str, seed: int) -> None:
    rng = random.Random(seed)
    for sub in ("images", "labels", "meta"):
        (out_dir / sub).mkdir(parents=True, exist_ok=True)
    for i in range(count):
        tname = theme_names[i % len(theme_names)]
        theme = LEGACY_THEMES[tname]
        fen = SAMPLE_FENS[i % len(SAMPLE_FENS)]
        actual_mode = "screen" if mode == "mixed" else mode
        stem = f"{actual_mode}_{tname}_{i:04d}"
        png_bytes, yolo_lines, meta = render_geometric_sample(fen, theme, actual_mode, "red_bottom", rng)
        (out_dir / "images" / f"{stem}.png").write_bytes(png_bytes)
        (out_dir / "labels" / f"{stem}.txt").write_text("\n".join(yolo_lines) + "\n", encoding="utf-8")
        (out_dir / "meta" / f"{stem}.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")


def write_replay_sequence(replay_dir: Path, theme_name: str, seed: int) -> None:
    rng = random.Random(seed)
    theme = LEGACY_THEMES[theme_name]
    replay_dir.mkdir(parents=True, exist_ok=True)
    frames_meta: list[dict[str, Any]] = []
    for idx, (fen, move_uci) in enumerate(OPENING_3PLY_SEQUENCE):
        png_bytes, _yolo, meta = render_geometric_sample(fen, theme, "screen", "red_bottom", rng)
        filename = f"{idx:04d}.png"
        (replay_dir / filename).write_bytes(png_bytes)
        frames_meta.append({"file": filename, "move": move_uci, **meta})
    manifest = {"brand": BRAND_ID, "asset_license": ASSET_LICENSE, "theme": theme.name, "frames": frames_meta}
    (replay_dir / "replay.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate clean-room synthetic Xiangqi datasets (v2)")
    parser.add_argument("--out", type=Path, default=None, help="Output dataset root directory")
    parser.add_argument("--count", type=int, default=16, help="Number of board samples")
    parser.add_argument("--negatives", type=int, default=0, help="Number of negative non-board samples (rich mode)")
    parser.add_argument("--theme", default="auto", help="Theme name, comma list, 'train', 'ood', or 'auto'")
    parser.add_argument("--mode", choices=["screen", "camera", "mixed"], default="mixed")
    parser.add_argument("--renderer", choices=["auto", "rich", "geometric"], default="auto")
    parser.add_argument("--width", type=int, default=512)
    parser.add_argument("--height", type=int, default=560)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--font-dir", default=None)
    parser.add_argument("--occlusion-prob", type=float, default=0.25)
    parser.add_argument("--opponent-rot-prob", type=float, default=0.08)
    parser.add_argument("--fen-file", type=Path, default=None)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--replay-dir", type=Path, default=None, help="Generate deterministic 3-ply geometric replay")
    args = parser.parse_args()

    renderer = args.renderer
    if renderer == "auto":
        try:
            import numpy  # noqa: F401
            import PIL  # noqa: F401
            renderer = "rich"
        except ImportError:
            renderer = "geometric"

    if args.out is not None:
        if renderer == "rich":
            from vision_core.renderer import TRAIN_THEMES, VAL_OOD_THEMES
            if args.theme in ("auto", "train"):
                themes = list(TRAIN_THEMES)
            elif args.theme == "ood":
                themes = list(VAL_OOD_THEMES)
            else:
                themes = [t.strip() for t in args.theme.split(",") if t.strip()]
            write_rich_dataset(
                args.out, args.count, themes, args.mode, args.seed,
                args.width, args.height, args.workers, args.negatives,
                args.font_dir, args.occlusion_prob, args.opponent_rot_prob, args.fen_file,
            )
            print(f"Generated {args.count} rich boards + {args.negatives} negatives in {args.out}")
        else:
            themes = ["wood"] if args.theme in ("auto", "train", "ood") else [t.strip() for t in args.theme.split(",") if t.strip()]
            for t in themes:
                if t not in LEGACY_THEMES:
                    raise ValueError(f"Unknown geometric theme '{t}'. Valid: {sorted(LEGACY_THEMES)}")
            write_geometric_dataset(args.out, args.count, themes, args.mode, args.seed)
            print(f"Generated {args.count} geometric samples in {args.out}")

    if args.replay_dir is not None:
        tname = "wood" if args.theme in ("auto", "train", "ood") else args.theme.split(",")[0].strip()
        write_replay_sequence(args.replay_dir, tname, args.seed)
        print(f"Generated {len(OPENING_3PLY_SEQUENCE)} replay frames in {args.replay_dir}")

    if args.out is None and args.replay_dir is None:
        parser.error("Specify --out and/or --replay-dir")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
