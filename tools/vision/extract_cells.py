#!/usr/bin/env python3
"""
XiangqiX Stage 2 Cell-Crop Dataset Extractor (`piece_cell_cls`).

Reads board screenshots + JSON sidecars from:
  - `tools/vision/synth.py` layout (`images/*.png` + `meta/*.json`), AND/OR
  - desktop `xq_link_vision::autolabel::export_sample` layout (`*.png` + `*.json`),

crops every square using the exact `BoardGeometry` homography & `CELL_CLS_CROP_SCALE = 1.05`
matching `crates/xq_link_vision/src/cell_classifier.rs`, and outputs group-isolated
`train/` and `val/` ImageFolder directories (`00_empty` .. `14_black_pawn`).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import random
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

CELL_CLS_CROP_SCALE = 1.05
DEFAULT_CELL_SIZE = 48

CLASS_NAMES = [
    "00_empty",
    "01_red_rook",
    "02_red_knight",
    "03_red_bishop",
    "04_red_advisor",
    "05_red_king",
    "06_red_cannon",
    "07_red_pawn",
    "08_black_rook",
    "09_black_knight",
    "10_black_bishop",
    "11_black_advisor",
    "12_black_king",
    "13_black_cannon",
    "14_black_pawn",
]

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


def parse_fen_board(fen: str) -> list[list[int]]:
    """
    Parse Xiangqi FEN placement into `board[rank][file]` where:
      - `rank = 0` is Red's bottom rank (FEN's 10th/last row)
      - `rank = 9` is Black's top rank (FEN's 1st row)
      - `file = 0..8` is left-to-right (a..i)
    Matches `xq_rules::Square::new(file, rank)`.
    """
    placement = fen.strip().split()[0]
    rows = placement.split("/")
    if len(rows) != 10:
        raise ValueError(f"Expected 10 FEN ranks, got {len(rows)}: {fen!r}")
    board = [[0 for _ in range(9)] for _ in range(10)]
    for fen_row_idx, row_str in enumerate(rows):
        rank = 9 - fen_row_idx
        file = 0
        for ch in row_str:
            if ch.isdigit():
                file += int(ch)
            else:
                cls_id = PIECE_TO_CLASS_ID.get(ch)
                if cls_id is None:
                    raise ValueError(f"Unknown FEN piece char {ch!r} in {fen!r}")
                if file >= 9:
                    raise ValueError(f"FEN row overflow in {fen!r}")
                board[rank][file] = cls_id
                file += 1
        if file != 9:
            raise ValueError(f"FEN row width {file} != 9 in {fen!r}")
    return board


def solve_homography(
    src_pts: list[tuple[float, float]], dst_pts: list[tuple[float, float]]
) -> np.ndarray:
    """Solve 3x3 projective homography mapping `src_pts` -> `dst_pts`."""
    a_rows = []
    b_vals = []
    for (x, y), (u, v) in zip(src_pts, dst_pts):
        a_rows.append([x, y, 1.0, 0.0, 0.0, 0.0, -u * x, -u * y])
        b_vals.append(u)
        a_rows.append([0.0, 0.0, 0.0, x, y, 1.0, -v * x, -v * y])
        b_vals.append(v)
    a = np.asarray(a_rows, dtype=np.float64)
    b = np.asarray(b_vals, dtype=np.float64)
    h = np.linalg.solve(a, b)
    return np.array(
        [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], 1.0]], dtype=np.float64
    )


def project_point(h: np.ndarray, bx: float, by: float) -> tuple[float, float]:
    w = h[2, 0] * bx + h[2, 1] * by + h[2, 2]
    if abs(w) < 1e-9:
        raise ValueError("Degenerate homography")
    x = (h[0, 0] * bx + h[0, 1] * by + h[0, 2]) / w
    y = (h[1, 0] * bx + h[1, 1] * by + h[1, 2]) / w
    return x, y


def discover_samples(input_dirs: list[Path]) -> list[tuple[Path, Path]]:
    """Find `(image_path, sidecar_json_path)` pairs across synth and autolabel layouts."""
    pairs: list[tuple[Path, Path]] = []
    seen: set[Path] = set()
    for root in input_dirs:
        if not root.exists():
            raise FileNotFoundError(f"Input directory not found: {root}")
        for json_path in sorted(root.rglob("*.json")):
            if json_path.name in {"dataset_meta.json", "manifest.json", "manifest.lock.json"}:
                continue
            stem = json_path.stem
            candidates = [
                json_path.with_suffix(".png"),
                json_path.with_suffix(".jpg"),
                json_path.with_suffix(".webp"),
            ]
            if json_path.parent.name == "meta":
                img_dir = json_path.parent.parent / "images"
                candidates.extend(
                    [img_dir / f"{stem}.png", img_dir / f"{stem}.jpg", img_dir / f"{stem}.webp"]
                )
            img_path = next((c for c in candidates if c.is_file()), None)
            if img_path is None:
                continue
            resolved = img_path.resolve()
            if resolved in seen:
                continue
            seen.add(resolved)
            pairs.append((img_path, json_path))
    return pairs


def assign_group_splits(
    samples: list[tuple[Path, Path, dict[str, Any]]],
    val_ratio: float,
    seed: int,
) -> dict[tuple[str, str], str]:
    """
    Group samples strictly by `(theme, source)` so train and val never share a skin/source.
    Falls back to per-sample deterministic split only if there is a single group total.
    """
    groups = sorted(
        {
            (str(meta.get("theme", "unknown")), str(meta.get("source", "screen")))
            for _, _, meta in samples
        }
    )
    if len(groups) <= 1:
        return {g: "train" for g in groups}
    rng = random.Random(seed)
    shuffled = list(groups)
    rng.shuffle(shuffled)
    n_val = max(1, min(len(groups) - 1, int(round(len(groups) * val_ratio))))
    val_set = set(shuffled[:n_val])
    return {g: ("val" if g in val_set else "train") for g in groups}


def extract_board_cells(
    img: Image.Image,
    meta: dict[str, Any],
    cell_size: int,
    cell_scale: float,
    max_empty_per_board: int,
    rng: random.Random,
) -> list[tuple[int, int, int, Image.Image]]:
    """Return list of `(rank, file, class_id, rgb_crop)` for one board frame."""
    corners = meta.get("corners")
    fen = meta.get("fen")
    orientation = str(meta.get("orientation", "red_bottom")).lower()
    if not corners or len(corners) != 4 or not fen:
        return []

    board_corners = [(0.0, 0.0), (8.0, 0.0), (8.0, 9.0), (0.0, 9.0)]
    img_corners = [(float(c[0]), float(c[1])) for c in corners]
    h = solve_homography(board_corners, img_corners)

    top_w = math.hypot(img_corners[1][0] - img_corners[0][0], img_corners[1][1] - img_corners[0][1]) / 8.0
    bot_w = math.hypot(img_corners[2][0] - img_corners[3][0], img_corners[2][1] - img_corners[3][1]) / 8.0
    left_h = math.hypot(img_corners[3][0] - img_corners[0][0], img_corners[3][1] - img_corners[0][1]) / 9.0
    right_h = math.hypot(img_corners[2][0] - img_corners[1][0], img_corners[2][1] - img_corners[1][1]) / 9.0
    pitch_x = 0.5 * (top_w + bot_w)
    pitch_y = 0.5 * (left_h + right_h)
    half_w = 0.5 * pitch_x * cell_scale
    half_h = 0.5 * pitch_y * cell_scale

    board = parse_fen_board(fen)
    pieces: list[tuple[int, int, int]] = []
    empties: list[tuple[int, int, int]] = []
    for rank in range(10):
        for file in range(9):
            cls_id = board[rank][file]
            if cls_id == 0:
                empties.append((rank, file, cls_id))
            else:
                pieces.append((rank, file, cls_id))

    if max_empty_per_board >= 0 and len(empties) > max_empty_per_board:
        empties = rng.sample(empties, max_empty_per_board)

    selected = pieces + empties
    rgb_img = img.convert("RGB")
    pad = max(1, int(math.ceil(max(half_w, half_h))) + 2)
    padded_arr = np.pad(np.asarray(rgb_img), ((pad, pad), (pad, pad), (0, 0)), mode="edge")
    padded_img = Image.fromarray(padded_arr)
    w_pad, h_pad = padded_img.size
    crops: list[tuple[int, int, int, Image.Image]] = []

    for rank, file, cls_id in selected:
        if orientation == "black_bottom":
            bf, br = float(8 - file), float(rank)
        else:
            bf, br = float(file), float(9 - rank)
        cx, cy = project_point(h, bf, br)
        x0 = max(0.0, cx + pad - half_w)
        y0 = max(0.0, cy + pad - half_h)
        x1 = min(float(w_pad), cx + pad + half_w)
        y1 = min(float(h_pad), cy + pad + half_h)
        if x1 - x0 < 4.0 or y1 - y0 < 4.0:
            continue
        crop = padded_img.crop((x0, y0, x1, y1)).resize(
            (cell_size, cell_size), Image.Resampling.BILINEAR
        )
        crops.append((rank, file, cls_id, crop))
    return crops


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Extract 48x48 15-class cell crops from synth & desktop autolabel captures"
    )
    parser.add_argument(
        "--input",
        type=Path,
        action="append",
        required=True,
        help="Input dataset directory (repeatable; supports synth.py and autolabel.rs layouts)",
    )
    parser.add_argument("--out", type=Path, required=True, help="Output cell dataset directory")
    parser.add_argument("--size", type=int, default=DEFAULT_CELL_SIZE, help="Cell crop size (px)")
    parser.add_argument(
        "--cell-scale",
        type=float,
        default=CELL_CLS_CROP_SCALE,
        help="Crop side relative to cell pitch (must match cell_classifier.rs)",
    )
    parser.add_argument(
        "--max-empty-per-board",
        type=int,
        default=18,
        help="Cap empty cell crops per board to keep class balance healthy (-1 for all)",
    )
    parser.add_argument(
        "--val-ratio",
        type=float,
        default=0.2,
        help="Fraction of (theme, source) groups reserved for validation",
    )
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    raw_pairs = discover_samples(args.input)
    if not raw_pairs:
        raise SystemExit("No valid (image, sidecar.json) pairs found in input directories.")

    loaded: list[tuple[Path, Path, dict[str, Any]]] = []
    for img_path, json_path in raw_pairs:
        try:
            meta = json.loads(json_path.read_text(encoding="utf-8"))
        except Exception as exc:
            print(f"Skipping unreadable sidecar {json_path}: {exc}")
            continue
        if "fen" in meta and "corners" in meta:
            loaded.append((img_path, json_path, meta))

    group_splits = assign_group_splits(loaded, args.val_ratio, args.seed)
    single_group_fallback = len(group_splits) <= 1
    rng = random.Random(args.seed)

    for split in ("train", "val"):
        for cls_name in CLASS_NAMES:
            (args.out / split / cls_name).mkdir(parents=True, exist_ok=True)

    counts: dict[str, Counter[str]] = {"train": Counter(), "val": Counter()}
    group_board_counts: dict[str, Counter[str]] = defaultdict(Counter)

    for idx, (img_path, json_path, meta) in enumerate(loaded):
        group = (str(meta.get("theme", "unknown")), str(meta.get("source", "screen")))
        if single_group_fallback:
            h_byte = hashlib.sha1(str(img_path).encode("utf-8")).digest()[0]
            split = "val" if (h_byte / 255.0) < args.val_ratio else "train"
        else:
            split = group_splits[group]

        with Image.open(img_path) as img:
            crops = extract_board_cells(
                img, meta, args.size, args.cell_scale, args.max_empty_per_board, rng
            )
        if not crops:
            continue

        group_board_counts[split][f"{group[0]}|{group[1]}"] += 1
        stem_tag = f"{idx:05d}_{img_path.stem}"
        for rank, file, cls_id, crop in crops:
            cls_name = CLASS_NAMES[cls_id]
            out_path = args.out / split / cls_name / f"{stem_tag}_r{rank}f{file}.png"
            crop.save(out_path, format="PNG")
            counts[split][cls_name] += 1

    summary = {
        "cell_size": args.size,
        "cell_scale": args.cell_scale,
        "class_names": CLASS_NAMES,
        "group_isolated": not single_group_fallback,
        "boards_per_group": {k: dict(v) for k, v in group_board_counts.items()},
        "crops_per_class": {k: dict(sorted(v.items())) for k, v in counts.items()},
        "total_crops": {k: sum(v.values()) for k, v in counts.items()},
    }
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "dataset_meta.json").write_text(
        json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    print(
        f"Extracted {summary['total_crops']['train']} train crops + "
        f"{summary['total_crops']['val']} val crops across {len(loaded)} boards "
        f"(group_isolated={summary['group_isolated']}) -> {args.out}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
