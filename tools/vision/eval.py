#!/usr/bin/env python3
"""
XiangqiX Vision Evaluator (schema hygiene + split-leakage check + direct ONNX eval).

Modes:
  1. Schema check: `eval.py --dataset <dir> [--train-dataset <dir>]`
  2. External predictions: `eval.py --dataset <dir> --predictions <json>`
  3. Stage 1 ONNX eval: `eval.py --dataset <dir> --loc-onnx <loc.onnx>`
  4. Stage 2 ONNX eval: `eval.py --dataset <dir> --grid-onnx <grid.onnx>`
  5. Full two-stage end-to-end cascaded ONNX eval:
     `eval.py --dataset <dir> --loc-onnx <loc.onnx> --grid-onnx <grid.onnx>`
"""

from __future__ import annotations

import argparse
import json
import math
import statistics
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

VISION_ROOT = Path(__file__).resolve().parent
if str(VISION_ROOT) not in sys.path:
    sys.path.insert(0, str(VISION_ROOT))

BRAND_ID = "xiangqix.com"
ASSET_LICENSE = "XiangqiX-Asset-1.0"
VALID_SOURCES = {"screen", "camera", "synthetic"}


def collect_samples(dataset_dir: Path) -> list[dict[str, Any]]:
    meta_dir = dataset_dir / "meta"
    json_files = sorted(meta_dir.glob("*.json")) if meta_dir.is_dir() else sorted(dataset_dir.glob("*.json"))
    samples: list[dict[str, Any]] = []
    for meta_path in json_files:
        if meta_path.name in {"replay.json", "dataset_meta.json", "manifest.json", "manifest.lock.json"}:
            continue
        stem = meta_path.stem
        img_path = dataset_dir / "images" / f"{stem}.png"
        if not img_path.is_file():
            img_path = dataset_dir / f"{stem}.png"
        txt_path = dataset_dir / "labels" / f"{stem}.txt"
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
    is_neg = meta.get("has_board") is False

    if sample["img_path"] is None:
        errors.append(f"{stem}: missing .png image")
    if meta.get("brand") != BRAND_ID:
        errors.append(f"{stem}: invalid brand `{meta.get('brand')}`")
    if meta.get("asset_license") != ASSET_LICENSE:
        errors.append(f"{stem}: invalid asset_license `{meta.get('asset_license')}`")
    if meta.get("source") not in VALID_SOURCES:
        errors.append(f"{stem}: invalid source `{meta.get('source')}`")

    if not is_neg:
        if sample["txt_path"] is None:
            errors.append(f"{stem}: missing .txt YOLO label")
        corners = meta.get("corners")
        corners_8 = meta.get("corners_8")
        valid_c4 = isinstance(corners, list) and len(corners) == 4
        valid_c8 = isinstance(corners_8, list) and len(corners_8) == 8
        if not (valid_c4 or valid_c8):
            errors.append(f"{stem}: must provide 4-point `corners` or 8-point `corners_8`")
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
    return sum(1 for x, y in zip(ca, cb) if x == y), 90


def mean_corner_err_px(c1: list[list[float]] | list[tuple[float, float]], c2: list[list[float]] | list[tuple[float, float]]) -> float:
    return sum(math.hypot(a[0] - b[0], a[1] - b[1]) for a, b in zip(c1, c2)) / max(1, len(c1))


def _compute_ece_np(logits, targets, n_bins: int = 15) -> float:
    import numpy as np

    l = logits.astype(np.float64)
    l = l - l.max(axis=1, keepdims=True)
    p = np.exp(l)
    p = p / (p.sum(axis=1, keepdims=True) + 1e-12)
    confs = p.max(axis=1)
    preds = p.argmax(axis=1)
    accs = (preds == targets).astype(np.float64)
    ece = 0.0
    n = len(targets)
    for i in range(n_bins):
        m = (confs > i / n_bins) & (confs <= (i + 1) / n_bins)
        if m.any():
            ece += (m.sum() / n) * abs(float(accs[m].mean() - confs[m].mean()))
    return float(ece)


def evaluate_onnx(
    samples: list[dict[str, Any]],
    loc_onnx: Path | None,
    grid_onnx: Path | None,
    dump_errors: Path | None,
) -> dict[str, Any]:
    import numpy as np
    import onnxruntime as ort
    from PIL import Image
    from vision_core import CLASS_NAMES, GRID_CELL_SIZE, GRID_CROP_SCALE, LOC_INPUT_SIZE
    from vision_core.constrained_decode import decode_constrained_board
    from vision_core.geometry import (
        DualHalfGeometry,
        board_to_fen_placement,
        is_valid_eight_quad,
        letterbox_rgb_nchw,
        parse_fen_board,
        regularize_eight_keypoints,
        sample_90_cells_rectified_nchw,
        unletterbox_points,
    )

    loc_sess = ort.InferenceSession(str(loc_onnx), providers=["CPUExecutionProvider"]) if loc_onnx else None
    grid_sess = ort.InferenceSession(str(grid_onnx), providers=["CPUExecutionProvider"]) if grid_onnx else None

    loc_ms: list[float] = []
    grid_ms: list[float] = []
    corner_errs: list[float] = []
    neg_tot = neg_fp = pos_tot = pos_tp = 0
    cell_ok = cell_tot = piece_ok = piece_tot = 0
    fen_raw_ok = fen_dec_ok = boards_tot = 0
    occ_tp = occ_fp = occ_fn = 0
    ori_ok = ori_tot = 0
    all_logits: list[np.ndarray] = []
    all_targets: list[np.ndarray] = []
    conf_pairs: Counter[tuple[int, int]] = Counter()
    error_records: list[dict[str, Any]] = []

    for s in samples:
        meta = s["meta"]
        with Image.open(s["img_path"]) as im:
            rgb = np.asarray(im.convert("RGB"), dtype=np.uint8)
        h_img, w_img = rgb.shape[:2]
        is_neg = meta.get("has_board") is False

        pred_geom: DualHalfGeometry | None = None
        if loc_sess is not None:
            t0 = time.perf_counter()
            inp, scale, pad_x, pad_y = letterbox_rgb_nchw(rgb, LOC_INPUT_SIZE)
            c_norm, _c_vis, b_score = loc_sess.run(None, {"image": inp})
            loc_ms.append((time.perf_counter() - t0) * 1000.0)
            prob = 1.0 / (1.0 + math.exp(-float(b_score.reshape(-1)[0])))
            if is_neg:
                neg_tot += 1
                if prob >= 0.5:
                    neg_fp += 1
                continue
            pos_tot += 1
            if prob >= 0.5:
                pos_tp += 1
            pts_px = unletterbox_points(c_norm[0], scale, pad_x, pad_y, float(w_img), float(h_img), LOC_INPUT_SIZE)
            pts_px = [
                (max(0.0, min(float(w_img), x)), max(0.0, min(float(h_img), y)))
                for x, y in regularize_eight_keypoints(pts_px)
            ]
            gt_geom = DualHalfGeometry.from_meta(meta)
            err = mean_corner_err_px(gt_geom.corners_8, pts_px)
            corner_errs.append(err)
            if is_valid_eight_quad(pts_px):
                try:
                    pred_geom = DualHalfGeometry.from_eight_keypoints(pts_px)
                except Exception:
                    pred_geom = None
        elif is_neg:
            continue

        if grid_sess is None:
            continue

        boards_tot += 1
        geom = pred_geom if pred_geom is not None else DualHalfGeometry.from_meta(meta)
        orientation = str(meta.get("orientation", "red_bottom")).lower()
        gt_board = np.asarray(parse_fen_board(meta["fen"]), dtype=np.int64)
        gt_90 = gt_board.reshape(90)

        t0 = time.perf_counter()
        cells_tensor = sample_90_cells_rectified_nchw(rgb, geom, orientation=orientation, cell_size=GRID_CELL_SIZE, crop_scale=GRID_CROP_SCALE)
        c_l, c_o, ori_l, _emb = grid_sess.run(None, {"cells": cells_tensor})
        grid_ms.append((time.perf_counter() - t0) * 1000.0)

        pr_90 = c_l.argmax(axis=-1)
        all_logits.append(c_l)
        all_targets.append(gt_90)
        cell_ok += int((pr_90 == gt_90).sum())
        cell_tot += 90
        pm = gt_90 > 0
        piece_ok += int((pr_90[pm] == gt_90[pm]).sum())
        piece_tot += int(pm.sum())

        raw_exact = bool(np.array_equal(pr_90, gt_90))
        if raw_exact:
            fen_raw_ok += 1
        dec_board, _dec_ori, _rep = decode_constrained_board(c_l, ori_l)
        dec_90 = np.asarray(dec_board, dtype=np.int64).reshape(90)
        dec_exact = bool(np.array_equal(dec_90, gt_90))
        if dec_exact:
            fen_dec_ok += 1
        else:
            for g, p in zip(gt_90, pr_90):
                if g != p:
                    conf_pairs[(int(g), int(p))] += 1
            error_records.append(
                {
                    "stem": s["stem"],
                    "theme": meta.get("theme"),
                    "source": meta.get("source"),
                    "gt_fen": board_fen_part(meta["fen"]),
                    "pred_fen": board_to_fen_placement(dec_board),
                    "used_pred_geom": pred_geom is not None,
                }
            )

        if "occluded_mask" in meta:
            occ_gt = np.asarray(meta["occluded_mask"], dtype=np.int32) >= 1
            occ_pr = (1.0 / (1.0 + np.exp(-c_o.reshape(90)))) >= 0.5
            occ_tp += int((occ_pr & occ_gt).sum())
            occ_fp += int((occ_pr & ~occ_gt).sum())
            occ_fn += int((~occ_pr & occ_gt).sum())
        ori_ok += int(int(ori_l.argmax()) == 0)
        ori_tot += 1

    report: dict[str, Any] = {}
    if loc_sess is not None:
        errs_sorted = sorted(corner_errs)
        report["stage1_loc"] = {
            "pos_boards": pos_tot,
            "pos_recall": pos_tp / max(1, pos_tot),
            "neg_scenes": neg_tot,
            "neg_fpr": neg_fp / max(1, neg_tot) if neg_tot else 0.0,
            "mean_err_px": statistics.mean(corner_errs) if corner_errs else None,
            "p95_err_px": errs_sorted[int(0.95 * (len(errs_sorted) - 1))] if errs_sorted else None,
            "max_err_px": max(corner_errs) if corner_errs else None,
            "p50_ms": statistics.median(loc_ms) if loc_ms else None,
            "p95_ms": sorted(loc_ms)[int(0.95 * (len(loc_ms) - 1))] if loc_ms else None,
        }
    if grid_sess is not None and boards_tot > 0:
        ece = _compute_ece_np(np.concatenate(all_logits, axis=0), np.concatenate(all_targets, axis=0))
        occ_f1 = (2.0 * occ_tp) / max(1.0, 2.0 * occ_tp + occ_fp + occ_fn)
        report["stage2_grid"] = {
            "mode": "end_to_end_cascaded" if loc_sess is not None else "gt_geometry",
            "boards": boards_tot,
            "cell_acc": cell_ok / max(1, cell_tot),
            "piece_acc": piece_ok / max(1, piece_tot),
            "fen_exact_raw": fen_raw_ok / max(1, boards_tot),
            "fen_exact_decoded": fen_dec_ok / max(1, boards_tot),
            "occ_f1": occ_f1,
            "orient_acc": ori_ok / max(1, ori_tot),
            "ece": ece,
            "p50_ms": statistics.median(grid_ms) if grid_ms else None,
            "p95_ms": sorted(grid_ms)[int(0.95 * (len(grid_ms) - 1))] if grid_ms else None,
            "top_confusions": [
                {"gt": CLASS_NAMES[g], "pred": CLASS_NAMES[p], "count": cnt}
                for (g, p), cnt in conf_pairs.most_common(10)
            ],
        }
    if dump_errors is not None and error_records:
        dump_errors.parent.mkdir(parents=True, exist_ok=True)
        dump_errors.write_text(json.dumps(error_records, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return report


def main() -> int:
    parser = argparse.ArgumentParser(description="Evaluate XiangqiX vision datasets & ONNX models")
    parser.add_argument("--dataset", type=Path, required=True)
    parser.add_argument("--train-dataset", type=Path, default=None)
    parser.add_argument("--predictions", type=Path, default=None)
    parser.add_argument("--loc-onnx", type=Path, default=None)
    parser.add_argument("--grid-onnx", type=Path, default=None)
    parser.add_argument("--json-out", type=Path, default=None)
    parser.add_argument("--dump-errors", type=Path, default=None)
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
        train_groups = {(str(s["meta"].get("theme", "unknown")), str(s["meta"].get("source", "unknown"))) for s in train_samples}
        overlap = train_groups & val_groups
        if overlap:
            raise SystemExit(f"Split leakage detected: overlapping (theme, source) groups {sorted(overlap)}")

    print(f"Validated {len(samples)} clean-room samples across {len(by_group)} (theme, source) groups.")

    if args.loc_onnx is not None or args.grid_onnx is not None:
        rep = evaluate_onnx(samples, args.loc_onnx, args.grid_onnx, args.dump_errors)
        print(json.dumps(rep, indent=2, ensure_ascii=False))
        if args.json_out is not None:
            args.json_out.parent.mkdir(parents=True, exist_ok=True)
            args.json_out.write_text(json.dumps(rep, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        return 0

    preds: dict[str, dict[str, Any]] = {}
    if args.predictions is not None:
        raw_preds = json.loads(args.predictions.read_text("utf-8"))
        preds = raw_preds if isinstance(raw_preds, dict) else {item["stem"]: item for item in raw_preds}

    for (theme, source), group_samples in sorted(by_group.items()):
        if not preds:
            print(f"  - theme={theme} source={source}: {len(group_samples)} samples (schema OK)")
            continue
        corner_errs: list[float] = []
        cell_hits = cell_total = fen_exact = evaluated = 0
        for s in group_samples:
            pred = preds.get(s["stem"])
            if pred is None:
                continue
            evaluated += 1
            if "corners" in pred and s["meta"].get("corners"):
                corner_errs.append(mean_corner_err_px(s["meta"]["corners"], pred["corners"]))
            if "fen" in pred and s["meta"].get("fen"):
                gt_b, pr_b = board_fen_part(s["meta"]["fen"]), board_fen_part(pred["fen"])
                h, tot = count_board_cells(gt_b, pr_b)
                cell_hits += h
                cell_total += tot
                if gt_b == pr_b:
                    fen_exact += 1
        avg_c = statistics.mean(corner_errs) if corner_errs else float("nan")
        print(
            f"  - theme={theme} source={source}: n={evaluated} corner_err={avg_c:.2f}px "
            f"cell_acc={(cell_hits / cell_total * 100.0) if cell_total else 0.0:.2f}% "
            f"fen_exact={(fen_exact / evaluated * 100.0) if evaluated else 0.0:.2f}%"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
