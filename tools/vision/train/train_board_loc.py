#!/usr/bin/env python3
"""Train Stage 1 `BoardCornerNet` (8-keypoint dual-half board locator) and export ONNX."""

from __future__ import annotations

import argparse
import copy
import json
import math
import random
import subprocess
import sys
from pathlib import Path

import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import DataLoader

VISION_ROOT = Path(__file__).resolve().parent.parent
if str(VISION_ROOT) not in sys.path:
    sys.path.insert(0, str(VISION_ROOT))
if str(Path(__file__).resolve().parent) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from model_board_loc import BoardCornerNet  # noqa: E402
from rep_blocks import ModelEMA, split_weight_decay_params  # noqa: E402
from vision_core import LOC_INPUT_SIZE  # noqa: E402
from vision_core.dataset import DiskBoardLocDataset, OnlineBoardLocDataset  # noqa: E402
from vision_core.renderer import TRAIN_THEMES  # noqa: E402


def select_device(req: str) -> torch.device:
    if req != "auto":
        return torch.device(req)
    if torch.cuda.is_available():
        return torch.device("cuda")
    if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
        return torch.device("mps")
    return torch.device("cpu")


def wing_loss(pred: torch.Tensor, target: torch.Tensor, omega: float = 0.05, eps: float = 0.01) -> torch.Tensor:
    delta = (pred - target).abs()
    c = omega - omega * math.log(1.0 + omega / eps)
    return torch.where(delta < omega, omega * torch.log1p(delta / eps), delta - c)


def gaussian_heatmap_targets(corners_xy: torch.Tensor, grid: torch.Tensor, sigma: float = 0.045) -> torch.Tensor:
    """Build normalized 2D Gaussian target distributions `[B, 8, H*W]`."""
    # corners_xy: [B, 8, 2], grid: [N, 2]
    diff = grid.unsqueeze(0).unsqueeze(0) - corners_xy.unsqueeze(2)  # [B, 8, N, 2]
    dist2 = (diff * diff).sum(dim=-1)
    hm = torch.exp(-dist2 / (2.0 * sigma * sigma))
    return hm / (hm.sum(dim=-1, keepdim=True) + 1e-8)


EDGE_VECTOR_PAIRS: tuple[tuple[int, int], ...] = (
    # Horizontal lines
    (0, 1), (3, 2), (4, 5), (7, 6),
    # Vertical half-sides
    (0, 3), (1, 2), (4, 7), (5, 6),
    # River spans
    (3, 4), (2, 5),
    # Half-diagonals
    (0, 2), (1, 3), (4, 6), (5, 7),
)


def compute_loc_loss(
    corners_pred: torch.Tensor,
    vis_pred: torch.Tensor,
    pres_pred: torch.Tensor,
    hm_probs: torch.Tensor,
    corners_gt: torch.Tensor,
    vis_gt: torch.Tensor,
    has_board: torch.Tensor,
    coord_grid: torch.Tensor,
) -> tuple[torch.Tensor, dict[str, float]]:
    pres_loss = F.binary_cross_entropy_with_logits(pres_pred.squeeze(-1), has_board)
    vis_loss = F.binary_cross_entropy_with_logits(vis_pred, vis_gt)

    pos_mask = has_board > 0.5
    if pos_mask.any():
        cp = corners_pred[pos_mask]
        cg = corners_gt[pos_mask]
        hp = hm_probs[pos_mask]
        ht = gaussian_heatmap_targets(cg, coord_grid, sigma=0.028)
        kl_loss = (ht * (torch.log(ht + 1e-8) - torch.log(hp + 1e-8))).sum(dim=-1).mean()
        coord_loss = wing_loss(cp, cg, omega=0.05, eps=0.01).mean()
        idx_a = [a for a, _ in EDGE_VECTOR_PAIRS]
        idx_b = [b for _, b in EDGE_VECTOR_PAIRS]
        pred_vec = cp[:, idx_b, :] - cp[:, idx_a, :]
        gt_vec = cg[:, idx_b, :] - cg[:, idx_a, :]
        edge_loss = wing_loss(pred_vec, gt_vec, omega=0.05, eps=0.01).mean()
    else:
        kl_loss = corners_pred.sum() * 0.0
        coord_loss = corners_pred.sum() * 0.0
        edge_loss = corners_pred.sum() * 0.0

    total = 2.0 * kl_loss + 12.0 * coord_loss + 5.0 * edge_loss + 0.5 * pres_loss + 0.25 * vis_loss
    return total, {
        "kl": float(kl_loss.item()),
        "coord": float(coord_loss.item()),
        "edge": float(edge_loss.item()),
        "pres": float(pres_loss.item()),
    }


@torch.no_grad()
def evaluate_loc(
    model: nn.Module,
    loader: DataLoader,
    device: torch.device,
    input_size: int,
) -> dict[str, float]:
    model.eval()
    errs_px: list[float] = []
    neg_total = 0
    neg_fp = 0
    pos_total = 0
    pos_tp = 0
    for batch in loader:
        imgs = batch["image"].to(device)
        c_gt = batch["corners_xy"].to(device)
        hb = batch["has_board"].to(device)
        c_pr, _v_pr, p_pr = model(imgs)
        probs = torch.sigmoid(p_pr.squeeze(-1))

        for i in range(imgs.shape[0]):
            if hb[i].item() > 0.5:
                pos_total += 1
                if probs[i].item() >= 0.5:
                    pos_tp += 1
                d = ((c_pr[i] - c_gt[i]) * float(input_size)).norm(dim=-1)
                errs_px.extend(d.cpu().tolist())
            else:
                neg_total += 1
                if probs[i].item() >= 0.5:
                    neg_fp += 1

    if errs_px:
        errs_px.sort()
        mean_err = sum(errs_px) / len(errs_px)
        p95_err = errs_px[min(len(errs_px) - 1, int(0.95 * len(errs_px)))]
        max_err = errs_px[-1]
    else:
        mean_err = p95_err = max_err = 999.0

    return {
        "mean_err_px": mean_err,
        "p95_err_px": p95_err,
        "max_err_px": max_err,
        "pos_recall": pos_tp / max(1, pos_total),
        "neg_fpr": neg_fp / max(1, neg_total) if neg_total > 0 else 0.0,
    }


def export_and_verify_onnx(
    model_eval: BoardCornerNet,
    out_onnx: Path,
    input_size: int,
) -> float | None:
    model_orig = copy.deepcopy(model_eval).to("cpu").eval()
    sample = torch.rand(1, 3, input_size, input_size, dtype=torch.float32)
    with torch.no_grad():
        o_c, o_v, o_p = model_orig(sample)

    model_dep = copy.deepcopy(model_eval).to("cpu").eval().reparameterize()
    with torch.no_grad():
        d_c, d_v, d_p = model_dep(sample)
    rep_diff = max(
        float((o_c - d_c).abs().max().item()),
        float((o_v - d_v).abs().max().item()),
        float((o_p - d_p).abs().max().item()),
    )
    if rep_diff > 1e-4:
        raise RuntimeError(f"Reparameterize parity failed: max_diff={rep_diff:.6e}")
    print(f"BoardCornerNet reparameterize parity OK: max_diff={rep_diff:.3e}")

    out_onnx.parent.mkdir(parents=True, exist_ok=True)
    export_kwargs = dict(
        export_params=True,
        opset_version=17,
        do_constant_folding=True,
        input_names=["image"],
        output_names=["corners_xy", "corner_vis", "board_score"],
    )
    try:
        torch.onnx.export(model_dep, sample, str(out_onnx), dynamo=False, **export_kwargs)
    except TypeError:
        torch.onnx.export(model_dep, sample, str(out_onnx), **export_kwargs)

    try:
        import onnxruntime as ort
    except ImportError:
        return None
    sess = ort.InferenceSession(str(out_onnx), providers=["CPUExecutionProvider"])
    ort_c, ort_v, ort_p = sess.run(None, {"image": sample.numpy()})
    ort_diff = max(
        float(abs(d_c.numpy() - ort_c).max()),
        float(abs(d_v.numpy() - ort_v).max()),
        float(abs(d_p.numpy() - ort_p).max()),
    )
    if ort_diff > 1e-3:
        raise RuntimeError(f"ONNXRuntime parity failed: max_diff={ort_diff:.6e}")
    print(f"BoardCornerNet ORT parity OK: max_diff={ort_diff:.3e}")
    return ort_diff


def main() -> int:
    parser = argparse.ArgumentParser(description="Train XiangqiX Vision v2 Stage 1 BoardCornerNet")
    parser.add_argument("--val-dir", type=Path, required=True, help="OOD validation dataset dir")
    parser.add_argument("--out-dir", type=Path, required=True)
    parser.add_argument("--real-dir", type=Path, action="append", default=None)
    parser.add_argument("--fen-file", type=Path, default=None)
    parser.add_argument("--font-dir", default=None)
    parser.add_argument("--arch", default="small", choices=["small", "nano"])
    parser.add_argument("--input-size", type=int, default=LOC_INPUT_SIZE)
    parser.add_argument("--epochs", type=int, default=30)
    parser.add_argument("--samples-per-epoch", type=int, default=1600)
    parser.add_argument("--batch-size", type=int, default=32)
    parser.add_argument("--lr", type=float, default=2.5e-3)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--device", default="auto", choices=["auto", "cpu", "cuda", "mps"])
    parser.add_argument("--model-id", default="xq-board-loc-320-v2")
    parser.add_argument("--model-name", default="XiangqiX 双半盘定位模型 v2 (320x320)")
    parser.add_argument("--merge-manifest", type=Path, default=None)
    parser.add_argument("--sign-key-hex", default=None)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    random.seed(args.seed)
    torch.manual_seed(args.seed)
    device = select_device(args.device)
    use_bf16 = device.type == "cuda" and torch.cuda.is_bf16_supported()

    train_ds = OnlineBoardLocDataset(
        samples_per_epoch=args.samples_per_epoch,
        themes=TRAIN_THEMES,
        input_size=args.input_size,
        font_dir=args.font_dir,
        fen_file=args.fen_file,
        real_dirs=args.real_dir,
        seed=args.seed,
    )
    val_ds = DiskBoardLocDataset([args.val_dir], input_size=args.input_size)

    train_loader = DataLoader(
        train_ds, batch_size=args.batch_size, shuffle=False,
        num_workers=args.workers, pin_memory=(device.type == "cuda"),
    )
    val_loader = DataLoader(
        val_ds, batch_size=min(64, len(val_ds)), shuffle=False,
        num_workers=min(2, args.workers), pin_memory=(device.type == "cuda"),
    )

    model = BoardCornerNet(arch=args.arch, input_size=args.input_size).to(device)
    ema = ModelEMA(model, decay=0.994)
    raw_params = sum(p.numel() for p in model.parameters())
    print(f"Training BoardCornerNet({args.arch}, {raw_params:,} train params) on {device} bf16={use_bf16}")

    optimizer = torch.optim.AdamW(split_weight_decay_params(model, 1.5e-2), lr=args.lr)
    warmup_epochs = max(1, min(4, args.epochs // 6))

    def lr_lambda(ep: int) -> float:
        if ep < warmup_epochs:
            return float(ep + 1) / float(warmup_epochs)
        prog = (ep - warmup_epochs) / max(1, args.epochs - warmup_epochs)
        return 0.03 + 0.97 * 0.5 * (1.0 + math.cos(math.pi * prog))

    scheduler = torch.optim.lr_scheduler.LambdaLR(optimizer, lr_lambda)

    args.out_dir.mkdir(parents=True, exist_ok=True)
    best_pt = args.out_dir / "best_loc.pt"
    best_err = float("inf")
    history = []

    for epoch in range(1, args.epochs + 1):
        train_ds.set_epoch(epoch)
        model.train()
        loss_sum = 0.0
        n_steps = 0
        for batch in train_loader:
            imgs = batch["image"].to(device, non_blocking=True)
            c_gt = batch["corners_xy"].to(device, non_blocking=True)
            v_gt = batch["corner_vis"].to(device, non_blocking=True)
            hb = batch["has_board"].to(device, non_blocking=True)
            optimizer.zero_grad(set_to_none=True)
            if use_bf16:
                with torch.autocast("cuda", dtype=torch.bfloat16):
                    c_pr, v_pr, p_pr, hm = model.forward_with_heatmaps(imgs)
                    loss, _ = compute_loc_loss(c_pr, v_pr, p_pr, hm, c_gt, v_gt, hb, model.coord_grid)
            else:
                c_pr, v_pr, p_pr, hm = model.forward_with_heatmaps(imgs)
                loss, _ = compute_loc_loss(c_pr, v_pr, p_pr, hm, c_gt, v_gt, hb, model.coord_grid)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            optimizer.step()
            ema.update(model)
            loss_sum += float(loss.item())
            n_steps += 1
        scheduler.step()

        metrics = evaluate_loc(ema.ema, val_loader, device, args.input_size)
        avg_loss = loss_sum / max(1, n_steps)
        row = {"epoch": epoch, "loss": avg_loss, **metrics}
        history.append(row)
        print(
            f"[loc {epoch:03d}/{args.epochs:03d}] loss={avg_loss:.4f} "
            f"mean_err={metrics['mean_err_px']:.2f}px p95={metrics['p95_err_px']:.2f}px "
            f"recall={metrics['pos_recall']*100:.1f}% neg_fpr={metrics['neg_fpr']*100:.1f}%"
        )
        # Rank by corner error plus small FPR penalty
        score = metrics["mean_err_px"] + 15.0 * metrics["neg_fpr"] + 15.0 * (1.0 - metrics["pos_recall"])
        if score <= best_err:
            best_err = score
            torch.save(ema.ema.state_dict(), best_pt)

    best_model = BoardCornerNet(arch=args.arch, input_size=args.input_size)
    best_model.load_state_dict(torch.load(best_pt, map_location="cpu", weights_only=True))
    best_model.eval()
    final_metrics = evaluate_loc(best_model.to(device), val_loader, device, args.input_size)

    raw_onnx = args.out_dir / f"{args.model_id}.raw.onnx"
    stamped_onnx = args.out_dir / f"{args.model_id}.onnx"
    manifest_path = args.out_dir / "manifest.json"
    export_and_verify_onnx(best_model.to("cpu"), raw_onnx, args.input_size)

    dep_params = sum(p.numel() for p in copy.deepcopy(best_model).reparameterize().parameters())
    export_script = VISION_ROOT / "export_onnx.py"
    cmd = [
        sys.executable, str(export_script),
        "--onnx", str(raw_onnx),
        "--out", str(stamped_onnx),
        "--manifest-out", str(manifest_path),
        "--task", "board_corner_loc",
        "--model-id", args.model_id,
        "--model-name", args.model_name,
        "--input-size", str(args.input_size),
        "--meta", f"arch=BoardCornerNet-{args.arch}",
        "--meta", f"deploy_params={dep_params}",
        "--meta", f"ood_mean_err_px={final_metrics['mean_err_px']:.3f}",
        "--meta", f"ood_neg_fpr={final_metrics['neg_fpr']:.4f}",
    ]
    if args.merge_manifest and args.merge_manifest.is_file():
        cmd.extend(["--merge-manifest", str(args.merge_manifest)])
    if args.sign_key_hex:
        cmd.extend(["--sign-key-hex", args.sign_key_hex])
    subprocess.run(cmd, check=True)

    size_bytes = stamped_onnx.stat().st_size
    summary = {
        "model_id": args.model_id,
        "arch": args.arch,
        "train_params": raw_params,
        "deploy_params": dep_params,
        "onnx_bytes": size_bytes,
        "final_ood": final_metrics,
        "history": history,
    }
    (args.out_dir / "metrics_loc.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    print(f"Done! {stamped_onnx} ({size_bytes / 1024:.1f} KB) | OOD mean_err={final_metrics['mean_err_px']:.2f}px")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
