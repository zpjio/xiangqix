#!/usr/bin/env python3
"""Train Stage 2 `BoardGridFormer` (full-board context recognizer) with calibration & distillation."""

from __future__ import annotations

import argparse
import copy
import json
import math
import random
import subprocess
import sys
from collections import Counter
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import DataLoader

VISION_ROOT = Path(__file__).resolve().parent.parent
if str(VISION_ROOT) not in sys.path:
    sys.path.insert(0, str(VISION_ROOT))
if str(Path(__file__).resolve().parent) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parent))

from model_board_grid import BoardGridDeployWrapper, BoardGridFormer  # noqa: E402
from rep_blocks import ModelEMA, split_weight_decay_params  # noqa: E402
from vision_core import (  # noqa: E402
    CLASS_ID_TO_CAMP,
    CLASS_ID_TO_KIND,
    CLASS_NAMES,
    GRID_CELL_SIZE,
    GRID_CROP_SCALE,
)
from vision_core.constrained_decode import decode_constrained_board  # noqa: E402
from vision_core.dataset import DiskBoardGridDataset, OnlineBoardGridDataset  # noqa: E402
from vision_core.renderer import TRAIN_THEMES  # noqa: E402


def select_device(req: str) -> torch.device:
    if req != "auto":
        return torch.device(req)
    if torch.cuda.is_available():
        return torch.device("cuda")
    if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
        return torch.device("mps")
    return torch.device("cpu")


def in_board_supcon_loss(embeds: torch.Tensor, labels: torch.Tensor, temp: float = 0.12) -> torch.Tensor:
    """Supervised contrastive loss within each 90-cell board (pulls same class together)."""
    # embeds: [B, 90, E] (L2 normalized), labels: [B, 90]
    bsz = embeds.shape[0]
    loss_sum = embeds.sum() * 0.0
    valid_boards = 0
    for b in range(bsz):
        # Focus on occupied squares + subsample empty to avoid empty dominating
        lbl = labels[b]
        emb = embeds[b]
        piece_idx = (lbl > 0).nonzero(as_tuple=True)[0]
        if piece_idx.numel() < 4:
            continue
        p_emb = emb[piece_idx]  # [M, E]
        p_lbl = lbl[piece_idx]  # [M]
        sim = torch.matmul(p_emb, p_emb.T) / temp  # [M, M]
        m = p_lbl.shape[0]
        eye = torch.eye(m, device=embeds.device, dtype=torch.bool)
        pos = (p_lbl.unsqueeze(0) == p_lbl.unsqueeze(1)) & (~eye)
        has_pos = pos.any(dim=1)
        if not has_pos.any():
            continue
        sim = sim - sim.amax(dim=1, keepdim=True).detach()
        exp_sim = torch.exp(sim) * (~eye).float()
        log_prob = sim - torch.log(exp_sim.sum(dim=1, keepdim=True) + 1e-8)
        pos_f = pos.float()
        mean_log_pos = (log_prob * pos_f).sum(dim=1) / pos_f.sum(dim=1).clamp(min=1.0)
        loss_sum = loss_sum - mean_log_pos[has_pos].mean()
        valid_boards += 1
    if valid_boards == 0:
        return embeds.sum() * 0.0
    return loss_sum / float(valid_boards)


def compute_ece(logits: np.ndarray, targets: np.ndarray, n_bins: int = 15) -> tuple[float, float]:
    """Compute (NLL, Expected Calibration Error) from flat `[N, 15]` logits."""
    l = logits.astype(np.float64)
    l = l - l.max(axis=1, keepdims=True)
    probs = np.exp(l)
    probs = probs / (probs.sum(axis=1, keepdims=True) + 1e-12)
    n = len(targets)
    if n == 0:
        return 0.0, 0.0
    nll = float(-np.log(np.clip(probs[np.arange(n), targets], 1e-12, 1.0)).mean())
    confs = probs.max(axis=1)
    preds = probs.argmax(axis=1)
    accs = (preds == targets).astype(np.float64)
    ece = 0.0
    for i in range(n_bins):
        lo = i / n_bins
        hi = (i + 1) / n_bins
        m = (confs > lo) & (confs <= hi)
        if m.any():
            ece += (m.sum() / n) * abs(float(accs[m].mean() - confs[m].mean()))
    return nll, float(ece)


def fit_temperature_lbfgs(logits_np: np.ndarray, targets_np: np.ndarray) -> float:
    """Optimize scalar temperature T in [0.25, 5.0] minimizing NLL on OOD val logits."""
    logits = torch.from_numpy(logits_np.astype(np.float32))
    targets = torch.from_numpy(targets_np.astype(np.int64))
    log_t = nn.Parameter(torch.zeros(1))
    opt = torch.optim.LBFGS([log_t], lr=0.1, max_iter=50)

    def closure():
        opt.zero_grad()
        t = torch.exp(log_t).clamp(0.25, 5.0)
        loss = F.cross_entropy(logits / t, targets)
        loss.backward()
        return loss

    opt.step(closure)
    return float(torch.exp(log_t).clamp(0.25, 5.0).item())


@torch.no_grad()
def evaluate_grid(
    model: BoardGridFormer,
    loader: DataLoader,
    device: torch.device,
    return_logits: bool = False,
) -> dict:
    model.eval()
    all_logits: list[np.ndarray] = []
    all_targets: list[np.ndarray] = []
    occ_tp = occ_fp = occ_fn = 0
    ori_ok = ori_tot = 0
    fen_raw_ok = fen_dec_ok = boards_tot = 0
    conf_pairs: Counter[tuple[int, int]] = Counter()
    per_theme: dict[str, list[int]] = {}  # [cell_ok, cell_tot, piece_ok, piece_tot, fen_ok, boards]

    for batch in loader:
        cells = batch["cells"].to(device)
        labels = batch["labels"].to(device)
        occ_gt = batch["occluded"].to(device)
        ori_gt = batch["orient"].to(device)
        themes = batch.get("theme", ["unknown"] * cells.shape[0])

        c_l, c_o, ori_l, _emb = model.forward_board(cells, return_aux=False)
        c_l_np = c_l.float().cpu().numpy()
        c_o_np = (torch.sigmoid(c_o.squeeze(-1)) >= 0.5).cpu().numpy()
        ori_p_np = ori_l.argmax(dim=-1).cpu().numpy()
        ori_l_np = ori_l.float().cpu().numpy()
        lbl_np = labels.cpu().numpy()
        occ_np = (occ_gt >= 0.5).cpu().numpy()
        ori_g_np = ori_gt.cpu().numpy()

        all_logits.append(c_l_np.reshape(-1, 15))
        all_targets.append(lbl_np.reshape(-1))

        occ_tp += int((c_o_np & occ_np).sum())
        occ_fp += int((c_o_np & ~occ_np).sum())
        occ_fn += int((~c_o_np & occ_np).sum())
        ori_ok += int((ori_p_np == ori_g_np).sum())
        ori_tot += int(ori_g_np.size)

        for b in range(cells.shape[0]):
            boards_tot += 1
            gt_90 = lbl_np[b]
            pr_90 = c_l_np[b].argmax(axis=-1)
            for g, p in zip(gt_90, pr_90):
                if g != p:
                    conf_pairs[(int(g), int(p))] += 1
            if np.array_equal(gt_90, pr_90):
                fen_raw_ok += 1
            dec_b, _dec_o, _rep = decode_constrained_board(c_l_np[b], ori_l_np[b])
            dec_90 = np.asarray(dec_b, dtype=np.int64).reshape(90)
            if np.array_equal(gt_90, dec_90):
                fen_dec_ok += 1

            th = str(themes[b])
            st = per_theme.setdefault(th, [0, 0, 0, 0, 0, 0])
            st[0] += int((gt_90 == pr_90).sum())
            st[1] += 90
            pm = gt_90 > 0
            st[2] += int((gt_90[pm] == pr_90[pm]).sum())
            st[3] += int(pm.sum())
            st[4] += int(np.array_equal(gt_90, dec_90))
            st[5] += 1

    logits_flat = np.concatenate(all_logits, axis=0)
    targets_flat = np.concatenate(all_targets, axis=0)
    preds_flat = logits_flat.argmax(axis=1)
    cell_acc = float((preds_flat == targets_flat).mean())
    pm = targets_flat > 0
    piece_acc = float((preds_flat[pm] == targets_flat[pm]).mean()) if pm.any() else 0.0
    per_cls = []
    for c in range(15):
        m = targets_flat == c
        if m.any():
            per_cls.append((CLASS_NAMES[c], float((preds_flat[m] == c).mean())))
    min_cls_acc = min((v for _, v in per_cls), default=0.0)
    nll, ece = compute_ece(logits_flat, targets_flat)
    occ_f1 = (2.0 * occ_tp) / max(1.0, 2.0 * occ_tp + occ_fp + occ_fn)

    out = {
        "cell_acc": cell_acc,
        "piece_acc": piece_acc,
        "min_class_acc": min_cls_acc,
        "fen_exact_raw": fen_raw_ok / max(1, boards_tot),
        "fen_exact_decoded": fen_dec_ok / max(1, boards_tot),
        "occ_f1": float(occ_f1),
        "orient_acc": ori_ok / max(1, ori_tot),
        "nll": nll,
        "ece": ece,
        "worst3": sorted(per_cls, key=lambda kv: kv[1])[:3],
        "top_confusions": [
            {"gt": CLASS_NAMES[g], "pred": CLASS_NAMES[p], "count": cnt}
            for (g, p), cnt in conf_pairs.most_common(10)
        ],
        "per_theme": {
            th: {
                "cell_acc": st[0] / max(1, st[1]),
                "piece_acc": st[2] / max(1, st[3]),
                "fen_exact_decoded": st[4] / max(1, st[5]),
                "boards": st[5],
            }
            for th, st in sorted(per_theme.items())
        },
    }
    if return_logits:
        out["_logits"] = logits_flat
        out["_targets"] = targets_flat
    return out


def export_and_verify_onnx(model_eval: BoardGridFormer, out_onnx: Path, cell_size: int) -> float | None:
    model_orig = copy.deepcopy(model_eval).to("cpu").eval()
    sample = torch.rand(90, 3, cell_size, cell_size, dtype=torch.float32)
    with torch.no_grad():
        o_l, o_o, o_ori, o_emb = BoardGridDeployWrapper(model_orig)(sample)

    model_dep = copy.deepcopy(model_eval).to("cpu").eval().reparameterize()
    wrapper = BoardGridDeployWrapper(model_dep).eval()
    with torch.no_grad():
        d_l, d_o, d_ori, d_emb = wrapper(sample)
    rep_diff = max(
        float((o_l - d_l).abs().max().item()),
        float((o_o - d_o).abs().max().item()),
        float((o_ori - d_ori).abs().max().item()),
        float((o_emb - d_emb).abs().max().item()),
    )
    if rep_diff > 1e-4:
        raise RuntimeError(f"BoardGridFormer reparameterize parity failed: max_diff={rep_diff:.6e}")
    print(f"BoardGridFormer reparameterize parity OK: max_diff={rep_diff:.3e}")

    out_onnx.parent.mkdir(parents=True, exist_ok=True)
    export_kwargs = dict(
        export_params=True,
        opset_version=17,
        do_constant_folding=True,
        input_names=["cells"],
        output_names=["cell_logits", "cell_occluded", "orient_logits", "cell_embed"],
    )
    try:
        torch.onnx.export(wrapper, sample, str(out_onnx), dynamo=False, **export_kwargs)
    except TypeError:
        torch.onnx.export(wrapper, sample, str(out_onnx), **export_kwargs)

    try:
        import onnxruntime as ort
    except ImportError:
        return None
    sess = ort.InferenceSession(str(out_onnx), providers=["CPUExecutionProvider"])
    ort_l, ort_o, ort_ori, ort_emb = sess.run(None, {"cells": sample.numpy()})
    ort_diff = max(
        float(abs(d_l.numpy() - ort_l).max()),
        float(abs(d_o.numpy() - ort_o).max()),
        float(abs(d_ori.numpy() - ort_ori).max()),
        float(abs(d_emb.numpy() - ort_emb).max()),
    )
    if ort_diff > 1e-3:
        raise RuntimeError(f"BoardGridFormer ORT parity failed: max_diff={ort_diff:.6e}")
    print(f"BoardGridFormer ORT parity OK: max_diff={ort_diff:.3e}")
    return ort_diff


def main() -> int:
    parser = argparse.ArgumentParser(description="Train XiangqiX Vision v2 Stage 2 BoardGridFormer")
    parser.add_argument("--val-dir", type=Path, required=True, help="Held-out OOD validation dataset dir")
    parser.add_argument("--out-dir", type=Path, required=True)
    parser.add_argument("--real-dir", type=Path, action="append", default=None)
    parser.add_argument("--fen-file", type=Path, default=None)
    parser.add_argument("--font-dir", default=None)
    parser.add_argument("--arch", default="small", choices=["small", "nano", "teacher"])
    parser.add_argument("--teacher-ckpt", type=Path, default=None)
    parser.add_argument("--teacher-arch", default="teacher", choices=["small", "teacher"])
    parser.add_argument("--cell-size", type=int, default=GRID_CELL_SIZE)
    parser.add_argument("--crop-scale", type=float, default=GRID_CROP_SCALE)
    parser.add_argument("--epochs", type=int, default=40)
    parser.add_argument("--samples-per-epoch", type=int, default=1200)
    parser.add_argument("--batch-size", type=int, default=12, help="Boards per batch (x90 cells)")
    parser.add_argument("--lr", type=float, default=2e-3)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--device", default="auto", choices=["auto", "cpu", "cuda", "mps"])
    parser.add_argument("--model-id", default="xq-board-grid-64-v2")
    parser.add_argument("--model-name", default="XiangqiX 全盘上下文识别模型 v2 (64x64)")
    parser.add_argument("--merge-manifest", type=Path, default=None)
    parser.add_argument("--sign-key-hex", default=None)
    parser.add_argument("--seed", type=int, default=100)
    args = parser.parse_args()

    random.seed(args.seed)
    torch.manual_seed(args.seed)
    device = select_device(args.device)
    use_bf16 = device.type == "cuda" and torch.cuda.is_bf16_supported()

    train_ds = OnlineBoardGridDataset(
        samples_per_epoch=args.samples_per_epoch,
        themes=TRAIN_THEMES,
        cell_size=args.cell_size,
        crop_scale=args.crop_scale,
        font_dir=args.font_dir,
        fen_file=args.fen_file,
        real_dirs=args.real_dir,
        seed=args.seed,
    )
    val_ds = DiskBoardGridDataset([args.val_dir], cell_size=args.cell_size, crop_scale=args.crop_scale)
    train_loader = DataLoader(
        train_ds, batch_size=args.batch_size, shuffle=False,
        num_workers=args.workers, pin_memory=(device.type == "cuda"),
    )
    val_loader = DataLoader(
        val_ds, batch_size=min(16, len(val_ds)), shuffle=False,
        num_workers=min(2, args.workers), pin_memory=(device.type == "cuda"),
    )

    model = BoardGridFormer(arch=args.arch, cell_size=args.cell_size).to(device)
    ema = ModelEMA(model, decay=0.995)
    raw_params = sum(p.numel() for p in model.parameters())
    print(f"Training BoardGridFormer({args.arch}, {raw_params:,} train params) on {device} bf16={use_bf16}")

    teacher: BoardGridFormer | None = None
    if args.teacher_ckpt is not None and args.teacher_ckpt.is_file():
        teacher = BoardGridFormer(arch=args.teacher_arch, cell_size=args.cell_size).to(device)
        teacher.load_state_dict(torch.load(args.teacher_ckpt, map_location=device, weights_only=True))
        teacher.eval()
        for p in teacher.parameters():
            p.requires_grad_(False)
        print(f"Loaded teacher checkpoint for distillation: {args.teacher_ckpt}")

    # Down-weight empty class (0) slightly so 58 empties never drown 32 pieces
    cls_weights = torch.tensor([0.35] + [1.25] * 14, dtype=torch.float32, device=device)
    camp_lut = torch.tensor(CLASS_ID_TO_CAMP, dtype=torch.long, device=device)
    kind_lut = torch.tensor(CLASS_ID_TO_KIND, dtype=torch.long, device=device)

    optimizer = torch.optim.AdamW(split_weight_decay_params(model, 2e-2), lr=args.lr)
    warmup_epochs = max(1, min(4, args.epochs // 6))

    def lr_lambda(ep: int) -> float:
        if ep < warmup_epochs:
            return float(ep + 1) / float(warmup_epochs)
        prog = (ep - warmup_epochs) / max(1, args.epochs - warmup_epochs)
        return 0.03 + 0.97 * 0.5 * (1.0 + math.cos(math.pi * prog))

    scheduler = torch.optim.lr_scheduler.LambdaLR(optimizer, lr_lambda)

    args.out_dir.mkdir(parents=True, exist_ok=True)
    best_pt = args.out_dir / "best_grid.pt"
    best_score = -1.0
    history = []

    for epoch in range(1, args.epochs + 1):
        train_ds.set_epoch(epoch)
        model.train()
        loss_sum = 0.0
        n_steps = 0
        for batch in train_loader:
            cells = batch["cells"].to(device, non_blocking=True)
            labels = batch["labels"].to(device, non_blocking=True)
            occ_gt = batch["occluded"].to(device, non_blocking=True)
            ori_gt = batch["orient"].to(device, non_blocking=True)

            flat_lbl = labels.reshape(-1)
            flat_camp = camp_lut[flat_lbl]
            flat_kind = kind_lut[flat_lbl]

            optimizer.zero_grad(set_to_none=True)

            def _forward_loss() -> torch.Tensor:
                c_l, c_o, ori_l, emb, aux_loc, aux_camp, aux_kind = model.forward_board(cells, return_aux=True)
                l_main = F.cross_entropy(c_l.reshape(-1, 15), flat_lbl, weight=cls_weights, label_smoothing=0.04)
                l_loc = F.cross_entropy(aux_loc.reshape(-1, 15), flat_lbl, weight=cls_weights, label_smoothing=0.04)
                l_camp = F.cross_entropy(aux_camp.reshape(-1, 3), flat_camp)
                l_kind = F.cross_entropy(aux_kind.reshape(-1, 8), flat_kind)
                # Balance rare occluded cells via pos_weight
                pos_w = torch.tensor([6.0], device=device, dtype=c_o.dtype)
                l_occ = F.binary_cross_entropy_with_logits(c_o.squeeze(-1), occ_gt, pos_weight=pos_w)
                l_ori = F.cross_entropy(ori_l, ori_gt)
                l_sup = in_board_supcon_loss(emb.float(), labels, temp=0.12)
                loss = l_main + 0.35 * l_loc + 0.20 * l_camp + 0.25 * l_kind + 0.25 * l_occ + 0.15 * l_ori + 0.15 * l_sup
                if teacher is not None:
                    with torch.no_grad():
                        t_l, _, _, _ = teacher.forward_board(cells, return_aux=False)
                    t_kd = 2.0
                    kd = F.kl_div(
                        F.log_softmax(c_l.reshape(-1, 15) / t_kd, dim=-1),
                        F.softmax(t_l.reshape(-1, 15) / t_kd, dim=-1),
                        reduction="batchmean",
                    ) * (t_kd * t_kd)
                    loss = loss + 0.50 * kd
                return loss

            if use_bf16:
                with torch.autocast("cuda", dtype=torch.bfloat16):
                    loss = _forward_loss()
            else:
                loss = _forward_loss()

            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            optimizer.step()
            ema.update(model)
            loss_sum += float(loss.item())
            n_steps += 1
        scheduler.step()

        m = evaluate_grid(ema.ema, val_loader, device)
        avg_loss = loss_sum / max(1, n_steps)
        w3 = ", ".join(f"{k}={v*100:.1f}%" for k, v in m["worst3"])
        history.append({"epoch": epoch, "loss": avg_loss, **{k: v for k, v in m.items() if k not in {"worst3", "top_confusions", "per_theme"}}})
        print(
            f"[grid {epoch:03d}/{args.epochs:03d}] loss={avg_loss:.4f} "
            f"cell={m['cell_acc']*100:.2f}% piece={m['piece_acc']*100:.2f}% "
            f"FEN={m['fen_exact_decoded']*100:.1f}% occF1={m['occ_f1']*100:.1f}% "
            f"ori={m['orient_acc']*100:.1f}% ece={m['ece']:.4f} | worst: {w3}"
        )
        score = 0.25 * m["cell_acc"] + 0.40 * m["piece_acc"] + 0.20 * m["min_class_acc"] + 0.15 * m["fen_exact_decoded"]
        if score >= best_score:
            best_score = score
            torch.save(ema.ema.state_dict(), best_pt)

    best_model = BoardGridFormer(arch=args.arch, cell_size=args.cell_size).to(device)
    best_model.load_state_dict(torch.load(best_pt, map_location=device, weights_only=True))
    best_model.eval()

    pre = evaluate_grid(best_model, val_loader, device, return_logits=True)
    logits_val = pre.pop("_logits")
    targets_val = pre.pop("_targets")
    temp_opt = fit_temperature_lbfgs(logits_val, targets_val)
    post_nll, post_ece = compute_ece(logits_val / temp_opt, targets_val)
    print(
        f"OOD Temperature Scaling: T*={temp_opt:.3f} | "
        f"NLL {pre['nll']:.4f} -> {post_nll:.4f} | ECE {pre['ece']:.4f} -> {post_ece:.4f}"
    )

    best_model_cpu = best_model.to("cpu").eval()
    best_model_cpu.bake_temperature(temp_opt)

    raw_onnx = args.out_dir / f"{args.model_id}.raw.onnx"
    stamped_onnx = args.out_dir / f"{args.model_id}.onnx"
    manifest_path = args.out_dir / "manifest.json"
    export_and_verify_onnx(best_model_cpu, raw_onnx, args.cell_size)

    dep_params = sum(p.numel() for p in copy.deepcopy(best_model_cpu).reparameterize().parameters())
    export_script = VISION_ROOT / "export_onnx.py"
    cmd = [
        sys.executable, str(export_script),
        "--onnx", str(raw_onnx),
        "--out", str(stamped_onnx),
        "--manifest-out", str(manifest_path),
        "--task", "board_grid_cls",
        "--model-id", args.model_id,
        "--model-name", args.model_name,
        "--input-size", str(args.cell_size),
        "--meta", f"arch=BoardGridFormer-{args.arch}",
        "--meta", f"deploy_params={dep_params}",
        "--meta", f"temperature={temp_opt:.4f}",
        "--meta", f"ece_pre={pre['ece']:.4f}",
        "--meta", f"ece_post={post_ece:.4f}",
        "--meta", f"ood_piece_acc={pre['piece_acc']:.4f}",
        "--meta", f"ood_fen_exact={pre['fen_exact_decoded']:.4f}",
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
        "temperature": temp_opt,
        "nll_pre": pre["nll"],
        "nll_post": post_nll,
        "ece_pre": pre["ece"],
        "ece_post": post_ece,
        "final_ood": pre,
        "history": history,
    }
    (args.out_dir / "metrics_grid.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(
        f"Done! {stamped_onnx} ({size_bytes / 1024:.1f} KB) | "
        f"OOD piece={pre['piece_acc']*100:.2f}% FEN={pre['fen_exact_decoded']*100:.1f}%"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
