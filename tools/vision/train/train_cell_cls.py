#!/usr/bin/env python3
"""
XiangqiX Clean-Room Lightweight 15-Class Cell Classifier Training & ONNX Export Script.

Architecture: `XiangqiCellNet` (~85K params, ~350 KB FP32 ONNX)
  - Input:  `[N, 3, 48, 48]` float32 RGB in `[0.0, 1.0]`
  - Output: `[N, 15]` logits matching `xq_link_vision::template::CellClass::index()`
            (`0 = Empty`, `1..7 = Red R,N,B,A,K,C,P`, `8..14 = Black r,n,b,a,k,c,p`)

Clean-room Apache-2.0 PyTorch training stack. Explicitly disables horizontal/vertical flips
because Chinese piece glyphs are asymmetric.
"""

from __future__ import annotations

import argparse
import io
import json
import math
import random
import subprocess
import sys
from pathlib import Path

import torch
import torch.nn as nn
from PIL import Image, ImageDraw, ImageFilter
from torch.utils.data import DataLoader
from torchvision import datasets, transforms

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


class DepthwiseSeparableBlock(nn.Module):
    def __init__(self, in_ch: int, out_ch: int, stride: int = 1) -> None:
        super().__init__()
        self.use_res = stride == 1 and in_ch == out_ch
        self.net = nn.Sequential(
            nn.Conv2d(in_ch, in_ch, kernel_size=3, stride=stride, padding=1, groups=in_ch, bias=False),
            nn.BatchNorm2d(in_ch),
            nn.SiLU(inplace=True),
            nn.Conv2d(in_ch, out_ch, kernel_size=1, stride=1, padding=0, bias=False),
            nn.BatchNorm2d(out_ch),
            nn.SiLU(inplace=True),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        out = self.net(x)
        return out + x if self.use_res else out


class XiangqiCellNet(nn.Module):
    """Compact ~85K-param Depthwise-Separable CNN tailored for 48x48 Xiangqi cell crops."""

    def __init__(self, num_classes: int = 15, dropout: float = 0.15) -> None:
        super().__init__()
        self.stem = nn.Sequential(
            nn.Conv2d(3, 24, kernel_size=3, stride=2, padding=1, bias=False),  # 48 -> 24
            nn.BatchNorm2d(24),
            nn.SiLU(inplace=True),
        )
        self.stages = nn.Sequential(
            DepthwiseSeparableBlock(24, 32, stride=1),
            DepthwiseSeparableBlock(32, 48, stride=2),  # 24 -> 12
            DepthwiseSeparableBlock(48, 48, stride=1),
            DepthwiseSeparableBlock(48, 96, stride=2),  # 12 -> 6
            DepthwiseSeparableBlock(96, 96, stride=1),
            DepthwiseSeparableBlock(96, 128, stride=2),  # 6 -> 3
            DepthwiseSeparableBlock(128, 128, stride=1),
        )
        self.head = nn.Sequential(
            nn.AdaptiveAvgPool2d(1),
            nn.Flatten(),
            nn.Dropout(p=dropout),
            nn.Linear(128, num_classes),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        x = self.stem(x)
        x = self.stages(x)
        return self.head(x)


class XiangqiArtifactAugment:
    """Simulates real screen-capture artifacts (JPEG compression, slight blur, selection ring)."""

    def __init__(self, ring_prob: float = 0.20, jpeg_prob: float = 0.25, blur_prob: float = 0.15) -> None:
        self.ring_prob = ring_prob
        self.jpeg_prob = jpeg_prob
        self.blur_prob = blur_prob

    def __call__(self, img: Image.Image) -> Image.Image:
        if random.random() < self.ring_prob:
            img = img.copy()
            draw = ImageDraw.Draw(img)
            w, h = img.size
            margin = random.uniform(1.5, 4.0)
            color = random.choice([(255, 220, 60), (60, 210, 255), (255, 95, 70), (90, 235, 110)])
            draw.ellipse([margin, margin, w - margin, h - margin], outline=color, width=random.choice([1, 2]))
        if random.random() < self.blur_prob:
            img = img.filter(ImageFilter.GaussianBlur(radius=random.uniform(0.3, 0.9)))
        if random.random() < self.jpeg_prob:
            buf = io.BytesIO()
            img.save(buf, format="JPEG", quality=random.randint(45, 85))
            buf.seek(0)
            img = Image.open(buf).convert("RGB")
        return img


def select_device(requested: str) -> torch.device:
    if requested != "auto":
        return torch.device(requested)
    if torch.cuda.is_available():
        return torch.device("cuda")
    if hasattr(torch.backends, "mps") and torch.backends.mps.is_available():
        return torch.device("mps")
    return torch.device("cpu")


def build_loaders(data_dir: Path, input_size: int, batch_size: int, num_workers: int):
    train_tf = transforms.Compose(
        [
            transforms.Resize((input_size, input_size)),
            XiangqiArtifactAugment(),
            transforms.RandomAffine(
                degrees=6.0,
                translate=(0.08, 0.08),
                scale=(0.90, 1.08),
                interpolation=transforms.InterpolationMode.BILINEAR,
            ),
            transforms.ColorJitter(brightness=0.25, contrast=0.25, saturation=0.25, hue=0.025),
            transforms.ToTensor(),
        ]
    )
    val_tf = transforms.Compose(
        [
            transforms.Resize((input_size, input_size)),
            transforms.ToTensor(),
        ]
    )

    train_ds = datasets.ImageFolder(str(data_dir / "train"), transform=train_tf)
    val_ds = datasets.ImageFolder(str(data_dir / "val"), transform=val_tf)
    if train_ds.classes != CLASS_NAMES or val_ds.classes != CLASS_NAMES:
        raise ValueError(
            f"Dataset classes mismatch.\nExpected: {CLASS_NAMES}\nTrain: {train_ds.classes}\nVal: {val_ds.classes}"
        )

    class_counts = [0] * len(CLASS_NAMES)
    for _, target in train_ds.samples:
        class_counts[target] += 1
    total = max(1, sum(class_counts))
    weights = [
        math.sqrt(total / max(1, c * len(CLASS_NAMES))) if c > 0 else 1.0 for c in class_counts
    ]
    class_weights = torch.tensor(weights, dtype=torch.float32)

    train_loader = DataLoader(
        train_ds, batch_size=batch_size, shuffle=True, num_workers=num_workers, pin_memory=True
    )
    val_loader = DataLoader(
        val_ds, batch_size=batch_size, shuffle=False, num_workers=num_workers, pin_memory=True
    )
    return train_loader, val_loader, class_weights


@torch.no_grad()
def evaluate(
    model: nn.Module, loader: DataLoader, device: torch.device
) -> tuple[float, float, dict[str, float]]:
    model.eval()
    correct_all = 0
    total_all = 0
    correct_piece = 0
    total_piece = 0
    per_cls_ok = [0] * len(CLASS_NAMES)
    per_cls_tot = [0] * len(CLASS_NAMES)
    for imgs, targets in loader:
        imgs = imgs.to(device)
        targets = targets.to(device)
        preds = model(imgs).argmax(dim=1)
        correct_all += int((preds == targets).sum().item())
        total_all += int(targets.numel())
        piece_mask = targets > 0
        if piece_mask.any():
            correct_piece += int((preds[piece_mask] == targets[piece_mask]).sum().item())
            total_piece += int(piece_mask.sum().item())
        for cls_i in range(len(CLASS_NAMES)):
            m = targets == cls_i
            if m.any():
                per_cls_ok[cls_i] += int((preds[m] == cls_i).sum().item())
                per_cls_tot[cls_i] += int(m.sum().item())
    acc_all = correct_all / max(1, total_all)
    acc_piece = correct_piece / max(1, total_piece)
    per_class = {
        CLASS_NAMES[i]: (per_cls_ok[i] / per_cls_tot[i])
        for i in range(len(CLASS_NAMES))
        if per_cls_tot[i] > 0
    }
    return acc_all, acc_piece, per_class


def verify_onnx_parity(model: nn.Module, onnx_path: Path, input_size: int) -> float | None:
    """Verify exported ONNX logits match PyTorch on a [90, 3, H, W] batch."""
    try:
        import onnxruntime as ort  # type: ignore
    except ImportError:
        print("Skipping ONNXRuntime parity check (`onnxruntime` not installed).")
        return None
    model_cpu = model.to("cpu").eval()
    sample = torch.rand(90, 3, input_size, input_size, dtype=torch.float32)
    with torch.no_grad():
        pt_out = model_cpu(sample).numpy()
    sess = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
    ort_out = sess.run(None, {"cells": sample.numpy()})[0]
    max_diff = float(abs(pt_out - ort_out).max())
    if max_diff > 1e-3:
        raise RuntimeError(f"ONNX parity check failed: max_abs_diff={max_diff:.6f} > 1e-3")
    print(f"ONNXRuntime parity check passed: max_abs_diff={max_diff:.6e}")
    return max_diff


def export_model_onnx(model: nn.Module, input_size: int, raw_onnx_path: Path) -> None:
    model_cpu = model.to("cpu").eval()
    dummy = torch.randn(90, 3, input_size, input_size, dtype=torch.float32)
    raw_onnx_path.parent.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(
        model_cpu,
        dummy,
        str(raw_onnx_path),
        export_params=True,
        opset_version=17,
        do_constant_folding=True,
        input_names=["cells"],
        output_names=["logits"],
        dynamic_axes={"cells": {0: "batch"}, "logits": {0: "batch"}},
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="Train XiangqiX 15-class lightweight cell classifier")
    parser.add_argument("--data", type=Path, required=True, help="Dataset dir produced by extract_cells.py")
    parser.add_argument("--out-dir", type=Path, required=True, help="Output directory for checkpoints & ONNX")
    parser.add_argument("--epochs", type=int, default=40)
    parser.add_argument("--batch-size", type=int, default=128)
    parser.add_argument("--lr", type=float, default=2e-3)
    parser.add_argument("--input-size", type=int, default=48)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--device", default="auto", choices=["auto", "cpu", "cuda", "mps"])
    parser.add_argument("--model-id", default="xq-cell-cls-48-v1")
    parser.add_argument("--model-name", default="XiangqiX 轻量棋子分类模型 v1 (48x48)")
    parser.add_argument("--sign-key-hex", default=None)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    random.seed(args.seed)
    torch.manual_seed(args.seed)
    device = select_device(args.device)

    train_loader, val_loader, class_weights = build_loaders(
        args.data, args.input_size, args.batch_size, args.workers
    )
    model = XiangqiCellNet(num_classes=len(CLASS_NAMES)).to(device)
    param_count = sum(p.numel() for p in model.parameters())
    print(f"Training XiangqiCellNet ({param_count:,} params) on {device} for {args.epochs} epochs")

    criterion = nn.CrossEntropyLoss(weight=class_weights.to(device), label_smoothing=0.05)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=max(1, args.epochs))

    args.out_dir.mkdir(parents=True, exist_ok=True)
    best_pt = args.out_dir / "best.pt"
    best_score = -1.0
    history = []

    for epoch in range(1, args.epochs + 1):
        model.train()
        loss_sum = 0.0
        n_batches = 0
        for imgs, targets in train_loader:
            imgs = imgs.to(device)
            targets = targets.to(device)
            optimizer.zero_grad(set_to_none=True)
            loss = criterion(model(imgs), targets)
            loss.backward()
            optimizer.step()
            loss_sum += float(loss.item())
            n_batches += 1
        scheduler.step()

        val_all, val_piece, per_class = evaluate(model, val_loader, device)
        avg_loss = loss_sum / max(1, n_batches)
        worst3 = sorted(per_class.items(), key=lambda kv: kv[1])[:3]
        worst_str = ", ".join(f"{k}={v * 100:.1f}%" for k, v in worst3)
        history.append({"epoch": epoch, "loss": avg_loss, "val_all": val_all, "val_piece": val_piece})
        print(
            f"[epoch {epoch:03d}/{args.epochs:03d}] loss={avg_loss:.4f} "
            f"val_all={val_all * 100:.2f}% val_piece={val_piece * 100:.2f}% | worst: {worst_str}"
        )
        score = 0.5 * val_all + 0.5 * val_piece
        if score >= best_score:
            best_score = score
            torch.save(model.state_dict(), best_pt)

    model.load_state_dict(torch.load(best_pt, map_location="cpu", weights_only=True))
    raw_onnx = args.out_dir / f"{args.model_id}.raw.onnx"
    stamped_onnx = args.out_dir / f"{args.model_id}.onnx"
    manifest_path = args.out_dir / "manifest.json"
    export_model_onnx(model, args.input_size, raw_onnx)
    verify_onnx_parity(model, raw_onnx, args.input_size)

    export_script = Path(__file__).resolve().parent.parent / "export_onnx.py"
    cmd = [
        sys.executable,
        str(export_script),
        "--onnx",
        str(raw_onnx),
        "--out",
        str(stamped_onnx),
        "--manifest-out",
        str(manifest_path),
        "--task",
        "piece_cell_cls",
        "--model-id",
        args.model_id,
        "--model-name",
        args.model_name,
        "--input-size",
        str(args.input_size),
    ]
    if args.sign_key_hex:
        cmd.extend(["--sign-key-hex", args.sign_key_hex])
    subprocess.run(cmd, check=True)

    (args.out_dir / "metrics.json").write_text(
        json.dumps({"params": param_count, "best_score": best_score, "history": history}, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"Done! Watermarked ONNX: {stamped_onnx} | Manifest: {manifest_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
