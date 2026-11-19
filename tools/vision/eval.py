#!/usr/bin/env python3
"""
XiangqiX vision dataset & prediction evaluator with strict theme/source split isolation checks.
Matches metadata format documented in `docs/link-dataset.md`.
"""

from __future__ import annotations

import argparse
import json
import math
import statistics
from collections import defaultdict
from pathlib import Path
from typing import Any

BRAND_ID = "xiangqix.com"
ASSET_LICENSE = "XiangqiX-Asset-1.0"
VALID_SOURCES = {"screen", "camera", "synthetic"}


def collect_samples(dataset_dir: Path) -> list[dict[str, Any]]:
    meta_dir = dataset_dir / "meta"
    json_files = sorted(meta_dir.glob("*.json")) if meta_dir.is_dir() else sorted(dataset_dir.glob("*.json"))
    samples: list[dict[str, Any]] = []

    for meta_path in json_files:
        if meta_path.name == "replay.json":
            continue
        stem = meta_path.stem
        img_path = (dataset_dir / "images" / f"{stem}.png")
        if not img_path.is_file():
            img_path = dataset_dir / f"{stem}.png"
        txt_path = (dataset_dir / "labels" / f"{stem}.txt")
        if not txt_path.is_file():
            txt_path = dataset_dir / f"{stem}.txt"

        data = json.loads(meta_path.read_text("utf-8"))
        samples.append(
            {
                "stem": stem,
                "meta_path": meta_path,
                "img_path": img_path if img_path.is_file() else None,
                "txt_path": txt_path if txt_path.is_file() else None,
                "meta": data,
            }
        )
    return samples


def validate_sample(sample: dict[str, Any]) -> list[str]:
    errors: list[str] = []
    stem = sample["stem"]
    meta = sample["meta"]

    if sample["img_path"] is None:
        errors.append(f"{stem}: missing .png image")
    if sample["txt_path"] is None:
        errors.append(f"{stem}: missing .txt YOLO label")

    if meta.get("brand") != BRAND_ID:
        errors.append(f"{stem}: invalid brand `{meta.get('brand')}`")
    if meta.get("asset_license") != ASSET_LICENSE:
        errors.append(f"{stem}: invalid asset_license `{meta.get('asset_license')}`")
    if meta.get("source") not in VALID_SOURCES:
        errors.append(f"{stem}: invalid source `{meta.get('source')}`")
    corners = meta.get("corners")
    if not isinstance(corners, list) or len(corners) != 4:
        errors.append(f"{stem}: corners must be a 4-point list")

    if sample["txt_path"] is not None:
        lines = [ln.strip() for ln in sample["txt_path"].read_text("utf-8").splitlines() if ln.strip()]
        if not lines:
            errors.append(f"{stem}: empty YOLO label file")
        for idx, line in enumerate(lines, start=1):
            parts = line.split()
            if len(parts) != 5:
                errors.append(f"{stem}: label line {idx} expected 5 columns")
                break
            cls_id = int(parts[0])
            if not (0 <= cls_id <= 14):
                errors.append(f"{stem}: label class `{cls_id}` out of range 0..14")
            vals = [float(x) for x in parts[1:]]
            if any(not (0.0 <= v <= 1.0) for v in vals):
                errors.append(f"{stem}: normalized bbox out of [0,1] on line {idx}")

    return errors


def board_fen_part(fen: str) -> str:
    return fen.strip().split()[0]


def count_board_cells(board_a: str, board_b: str) -> tuple[int, int]:
    def expand(b: str) -> list[str]:
        out: list[str] = []
        for row in b.split("/"):
            for ch in row:
                if ch.isdigit():
                    out.extend(["."] * int(ch))
                else:
                    out.append(ch)
        return out

    ca, cb = expand(board_a), expand(board_b)
    if len(ca) != 90 or len(cb) != 90:
        return 0, 90
    matches = sum(1 for x, y in zip(ca, cb) if x == y)
    return matches, 90


def mean_corner_err_px(c1: list[list[float]], c2: list[list[float]]) -> float:
    return sum(math.hypot(a[0] - b[0], a[1] - b[1]) for a, b in zip(c1, c2)) / 4.0


def main() -> int:
    parser = argparse.ArgumentParser(description="Evaluate XiangqiX vision datasets by theme/source")
    parser.add_argument("--dataset", type=Path, required=True, help="Validation/test dataset root")
    parser.add_argument(
        "--train-dataset",
        type=Path,
        default=None,
        help="Optional training dataset root to enforce disjoint (theme, source) split hygiene",
    )
    parser.add_argument(
        "--predictions",
        type=Path,
        default=None,
        help="Optional JSON/JSONL mapping stem -> {fen, corners}",
    )
    args = parser.parse_args()

    samples = collect_samples(args.dataset)
    if not samples:
        raise SystemExit(f"No samples found under {args.dataset}")

    all_errors: list[str] = []
    val_groups: set[tuple[str, str]] = set()
    by_group: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)

    for s in samples:
        all_errors.extend(validate_sample(s))
        grp = (str(s["meta"].get("theme", "unknown")), str(s["meta"].get("source", "unknown")))
        val_groups.add(grp)
        by_group[grp].append(s)

    if all_errors:
        for err in all_errors[:20]:
            print(f"ERROR: {err}")
        raise SystemExit(f"Dataset schema validation failed ({len(all_errors)} errors)")

    if args.train_dataset is not None:
        train_samples = collect_samples(args.train_dataset)
        train_groups = {
            (str(s["meta"].get("theme", "unknown")), str(s["meta"].get("source", "unknown")))
            for s in train_samples
        }
        overlap = train_groups & val_groups
        if overlap:
            raise SystemExit(
                f"Split leakage detected: overlapping (theme, source) groups {sorted(overlap)}"
            )

    preds: dict[str, dict[str, Any]] = {}
    if args.predictions is not None:
        raw_preds = json.loads(args.predictions.read_text("utf-8"))
        if isinstance(raw_preds, dict):
            preds = raw_preds
        elif isinstance(raw_preds, list):
            for item in raw_preds:
                preds[item["stem"]] = item

    print(f"Validated {len(samples)} clean-room samples across {len(by_group)} (theme, source) groups.")
    for (theme, source), group_samples in sorted(by_group.items()):
        if not preds:
            print(f"  - theme={theme} source={source}: {len(group_samples)} samples (schema OK)")
            continue
        corner_errs: list[float] = []
        cell_hits = 0
        cell_total = 0
        fen_exact = 0
        evaluated = 0
        for s in group_samples:
            pred = preds.get(s["stem"])
            if pred is None:
                continue
            evaluated += 1
            if "corners" in pred:
                corner_errs.append(mean_corner_err_px(s["meta"]["corners"], pred["corners"]))
            if "fen" in pred:
                gt_b = board_fen_part(s["meta"]["fen"])
                pr_b = board_fen_part(pred["fen"])
                h, tot = count_board_cells(gt_b, pr_b)
                cell_hits += h
                cell_total += tot
                if gt_b == pr_b:
                    fen_exact += 1
        avg_c = statistics.mean(corner_errs) if corner_errs else float("nan")
        cell_acc = (cell_hits / cell_total * 100.0) if cell_total else 0.0
        fen_acc = (fen_exact / evaluated * 100.0) if evaluated else 0.0
        print(
            f"  - theme={theme} source={source}: n={evaluated} corner_err={avg_c:.2f}px cell_acc={cell_acc:.2f}% fen_exact={fen_acc:.2f}%"
        )

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
