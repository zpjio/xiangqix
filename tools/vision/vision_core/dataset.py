"""Online streaming and disk dataset adapters for XiangqiX Vision v2.

Supports:
  - Infinite on-the-fly Domain Randomization synthesis (zero disk usage)
  - Optional mixing of real desktop `autolabel` captures with oversampling
  - Held-out OOD disk validation sets
"""

from __future__ import annotations

import io
import json
import random
from pathlib import Path
from typing import Any

import numpy as np
import torch
from PIL import Image, ImageFilter
from torch.utils.data import Dataset

from . import GRID_CELL_SIZE, GRID_CROP_SCALE, LOC_INPUT_SIZE
from .geometry import (
    DualHalfGeometry,
    letterbox_points,
    letterbox_rgb_nchw,
    parse_fen_board,
    sample_90_cells_rectified_nchw,
)
from .positions import generate_random_position, load_fen_file
from .renderer import (
    THEMES,
    TRAIN_THEMES,
    render_negative_scene,
    render_rich_sample,
)


def discover_disk_samples(roots: list[Path], require_board: bool = False) -> list[tuple[Path, Path]]:
    """Discover `(image_path, meta_json_path)` pairs from synth or autolabel dirs."""
    pairs: list[tuple[Path, Path]] = []
    seen: set[Path] = set()
    for root in roots:
        if not root.exists():
            raise FileNotFoundError(f"Dataset directory not found: {root}")
        for json_path in sorted(root.rglob("*.json")):
            if json_path.name in {"dataset_meta.json", "manifest.json", "manifest.lock.json", "replay.json"}:
                continue
            stem = json_path.stem
            cands = [
                json_path.with_suffix(".png"),
                json_path.with_suffix(".jpg"),
                json_path.with_suffix(".webp"),
            ]
            if json_path.parent.name == "meta":
                img_dir = json_path.parent.parent / "images"
                cands.extend(
                    [img_dir / f"{stem}.png", img_dir / f"{stem}.jpg", img_dir / f"{stem}.webp"]
                )
            img_path = next((c for c in cands if c.is_file()), None)
            if img_path is None:
                continue
            resolved = img_path.resolve()
            if resolved in seen:
                continue
            seen.add(resolved)
            if require_board:
                try:
                    m = json.loads(json_path.read_text(encoding="utf-8"))
                    if m.get("has_board") is False or not m.get("fen"):
                        continue
                except Exception:
                    continue
            pairs.append((img_path, json_path))
    return pairs


def _apply_board_photometric_jitter(cells: np.ndarray, rng: random.Random) -> np.ndarray:
    """Apply consistent board-wide color/exposure/gamma jitter to `[90, 3, H, W]` in [0,1].

    Keeps relative contrast between pieces and board intact while forcing the
    permutation-equivariant transformer to learn skin-invariant relationships.
    """
    out = cells.copy()
    if rng.random() < 0.85:
        gain = rng.uniform(0.75, 1.25)
        bias = rng.uniform(-0.08, 0.08)
        out = out * gain + bias
    if rng.random() < 0.55:
        # Per-channel white-balance shift
        wb = np.array(
            [rng.uniform(0.86, 1.14), rng.uniform(0.90, 1.10), rng.uniform(0.86, 1.14)],
            dtype=np.float32,
        )[None, :, None, None]
        out = out * wb
    if rng.random() < 0.40:
        gamma = rng.uniform(0.75, 1.35)
        out = np.clip(out, 1e-4, 1.0) ** gamma
    if rng.random() < 0.20:
        # Mild contrast adjustment around board mean
        mean = float(out.mean())
        c = rng.uniform(0.75, 1.35)
        out = (out - mean) * c + mean
    if rng.random() < 0.15:
        # Random small desaturation (forces glyph shape reliance, not just red ink!)
        sat = rng.uniform(0.35, 0.90)
        gray = (0.299 * out[:, 0:1] + 0.587 * out[:, 1:2] + 0.114 * out[:, 2:3])
        out = gray + (out - gray) * sat
    if rng.random() < 0.30:
        # Gaussian sensor noise
        std = rng.uniform(0.005, 0.030)
        gen = np.random.default_rng(rng.randint(0, 2**31 - 1))
        out = out + gen.normal(0.0, std, size=out.shape).astype(np.float32)
    return np.clip(out, 0.0, 1.0).astype(np.float32)


def _apply_random_erasing_cells(
    cells: np.ndarray,
    occ_mask: np.ndarray,
    rng: random.Random,
    prob_per_board: float = 0.25,
) -> tuple[np.ndarray, np.ndarray]:
    """Randomly erase small patches inside 1..4 cells to simulate cursor/spark occlusion."""
    if rng.random() >= prob_per_board:
        return cells, occ_mask
    out = cells
    _, _, h, w = out.shape
    for _ in range(rng.randint(1, 4)):
        ci = rng.randint(0, 89)
        eh = rng.randint(h // 8, h // 3)
        ew = rng.randint(w // 8, w // 3)
        ey = rng.randint(0, h - eh)
        ex = rng.randint(0, w - ew)
        fill = rng.uniform(0.0, 1.0)
        out[ci, :, ey : ey + eh, ex : ex + ew] = fill
    return out, occ_mask


class OnlineBoardLocDataset(Dataset):
    """Streaming Stage 1 dataset for `BoardCornerNet` (`[3, 320, 320]` + 8 keypoints)."""

    def __init__(
        self,
        samples_per_epoch: int,
        themes: list[str] | None = None,
        input_size: int = LOC_INPUT_SIZE,
        negative_prob: float = 0.14,
        camera_prob: float = 0.45,
        occlusion_prob: float = 0.25,
        font_dir: str | None = None,
        fen_file: Path | None = None,
        real_dirs: list[Path] | None = None,
        real_prob: float = 0.20,
        seed: int = 42,
    ) -> None:
        self.samples_per_epoch = int(samples_per_epoch)
        self.themes = themes or list(TRAIN_THEMES)
        self.input_size = int(input_size)
        self.negative_prob = float(negative_prob)
        self.camera_prob = float(camera_prob)
        self.occlusion_prob = float(occlusion_prob)
        self.font_dir = font_dir
        self.fens = load_fen_file(fen_file) if fen_file else None
        self.real_pairs = discover_disk_samples(real_dirs or []) if real_dirs else []
        self.real_prob = float(real_prob) if self.real_pairs else 0.0
        self.seed = int(seed)
        self.epoch = 0

    def set_epoch(self, epoch: int) -> None:
        self.epoch = int(epoch)

    def __len__(self) -> int:
        return self.samples_per_epoch

    def __getitem__(self, idx: int) -> dict[str, torch.Tensor]:
        rng = random.Random(self.seed + self.epoch * 1_000_003 + idx * 97)

        # Optional real autolabel sample mixing
        if self.real_pairs and rng.random() < self.real_prob:
            img_path, json_path = rng.choice(self.real_pairs)
            return _load_loc_item(img_path, json_path, self.input_size)

        # Cover portrait mobile/tablet (incl. ~0.695 ratio like 1640x2360), near-square, and widescreen desktop
        w, h = rng.choice(
            [
                (460, 662),
                (500, 720),
                (540, 778),
                (480, 720),
                (512, 740),
                (540, 780),
                (512, 560),
                (576, 600),
                (768, 512),
                (840, 520),
            ]
        )

        if rng.random() < self.negative_prob:
            rgb, _ = render_negative_scene(rng, width=w, height=h)
            tensor, _, _, _ = letterbox_rgb_nchw(rgb, self.input_size)
            return {
                "image": torch.from_numpy(tensor[0]),
                "corners_xy": torch.zeros((8, 2), dtype=torch.float32),
                "corner_vis": torch.zeros((8,), dtype=torch.float32),
                "has_board": torch.tensor(0.0, dtype=torch.float32),
            }

        theme = THEMES[rng.choice(self.themes)]
        mode = "camera" if rng.random() < self.camera_prob else "screen"
        orientation = "black_bottom" if rng.random() < 0.35 else "red_bottom"
        if self.fens:
            fen = rng.choice(self.fens)
        else:
            p_roll = rng.random()
            if p_roll < 0.35:
                pos_phase = "opening"
            elif p_roll < 0.50:
                pos_phase = "corner_heavy"
            else:
                pos_phase = "mixed"
            fen = generate_random_position(rng, phase=pos_phase)
        rgb, geom, _, _ = render_rich_sample(
            fen=fen,
            theme=theme,
            mode=mode,
            orientation=orientation,
            rng=rng,
            width=w,
            height=h,
            font_dir=self.font_dir,
            occlusion_prob=self.occlusion_prob,
            opponent_rot_prob=0.12 if mode == "camera" else 0.0,
        )
        # Mild photometric + compression augmentation for cross-platform generalization
        if rng.random() < 0.45:
            arr = rgb.astype(np.float32)
            gain = rng.uniform(0.86, 1.14)
            wb = np.array(
                [rng.uniform(0.93, 1.07), rng.uniform(0.94, 1.06), rng.uniform(0.93, 1.07)],
                dtype=np.float32,
            )
            arr = (arr - 127.5) * rng.uniform(0.88, 1.12) + 127.5
            arr = arr * gain * wb
            rgb = np.clip(arr, 0.0, 255.0).astype(np.uint8)
        if rng.random() < 0.20:
            pil_aug = Image.fromarray(rgb, mode="RGB")
            if rng.random() < 0.5:
                pil_aug = pil_aug.filter(ImageFilter.GaussianBlur(radius=rng.uniform(0.3, 0.9)))
            else:
                buf = io.BytesIO()
                pil_aug.save(buf, format="JPEG", quality=rng.randint(65, 92))
                buf.seek(0)
                pil_aug = Image.open(buf).convert("RGB")
            rgb = np.asarray(pil_aug, dtype=np.uint8)
        tensor, scale, pad_x, pad_y = letterbox_rgb_nchw(rgb, self.input_size)
        corners_norm = letterbox_points(geom.corners_8, scale, pad_x, pad_y, self.input_size)
        corners_norm = np.clip(corners_norm, 0.0, 1.0)
        return {
            "image": torch.from_numpy(tensor[0]),
            "corners_xy": torch.from_numpy(corners_norm),
            "corner_vis": torch.ones((8,), dtype=torch.float32),
            "has_board": torch.tensor(1.0, dtype=torch.float32),
        }


def _load_loc_item(img_path: Path, json_path: Path, input_size: int) -> dict[str, torch.Tensor]:
    with Image.open(img_path) as im:
        rgb = np.asarray(im.convert("RGB"), dtype=np.uint8)
    meta = json.loads(json_path.read_text(encoding="utf-8"))
    tensor, scale, pad_x, pad_y = letterbox_rgb_nchw(rgb, input_size)
    if meta.get("has_board") is False or (meta.get("corners") is None and meta.get("corners_8") is None):
        return {
            "image": torch.from_numpy(tensor[0]),
            "corners_xy": torch.zeros((8, 2), dtype=torch.float32),
            "corner_vis": torch.zeros((8,), dtype=torch.float32),
            "has_board": torch.tensor(0.0, dtype=torch.float32),
        }
    geom = DualHalfGeometry.from_meta(meta)
    corners_norm = letterbox_points(geom.corners_8, scale, pad_x, pad_y, input_size)
    corners_norm = np.clip(corners_norm, 0.0, 1.0)
    return {
        "image": torch.from_numpy(tensor[0]),
        "corners_xy": torch.from_numpy(corners_norm),
        "corner_vis": torch.ones((8,), dtype=torch.float32),
        "has_board": torch.tensor(1.0, dtype=torch.float32),
    }


class DiskBoardLocDataset(Dataset):
    """Disk validation/training dataset for Stage 1 `BoardCornerNet`."""

    def __init__(self, roots: list[Path], input_size: int = LOC_INPUT_SIZE) -> None:
        self.pairs = discover_disk_samples(roots)
        self.input_size = int(input_size)
        if not self.pairs:
            raise ValueError(f"No samples found in {roots}")

    def __len__(self) -> int:
        return len(self.pairs)

    def __getitem__(self, idx: int) -> dict[str, torch.Tensor]:
        img_path, json_path = self.pairs[idx]
        return _load_loc_item(img_path, json_path, self.input_size)


class OnlineBoardGridDataset(Dataset):
    """Streaming Stage 2 dataset for `BoardGridFormer` (`[90, 3, 64, 64]` rectified).

    Applies Stage-1 corner jitter *before* perspective-rectified sampling so
    zero black borders ever enter the classifier.
    """

    def __init__(
        self,
        samples_per_epoch: int,
        themes: list[str] | None = None,
        cell_size: int = GRID_CELL_SIZE,
        crop_scale: float = GRID_CROP_SCALE,
        camera_prob: float = 0.42,
        occlusion_prob: float = 0.35,
        opponent_rot_prob: float = 0.08,
        corner_jitter_frac: float = 0.05,
        font_dir: str | None = None,
        fen_file: Path | None = None,
        real_dirs: list[Path] | None = None,
        real_prob: float = 0.25,
        seed: int = 100,
    ) -> None:
        self.samples_per_epoch = int(samples_per_epoch)
        self.themes = themes or list(TRAIN_THEMES)
        self.cell_size = int(cell_size)
        self.crop_scale = float(crop_scale)
        self.camera_prob = float(camera_prob)
        self.occlusion_prob = float(occlusion_prob)
        self.opponent_rot_prob = float(opponent_rot_prob)
        self.corner_jitter_frac = float(corner_jitter_frac)
        self.font_dir = font_dir
        self.fens = load_fen_file(fen_file) if fen_file else None
        self.real_pairs = discover_disk_samples(real_dirs or [], require_board=True) if real_dirs else []
        self.real_prob = float(real_prob) if self.real_pairs else 0.0
        self.seed = int(seed)
        self.epoch = 0

    def set_epoch(self, epoch: int) -> None:
        self.epoch = int(epoch)

    def __len__(self) -> int:
        return self.samples_per_epoch

    def __getitem__(self, idx: int) -> dict[str, torch.Tensor]:
        rng = random.Random(self.seed + self.epoch * 1_000_003 + idx * 131)

        if self.real_pairs and rng.random() < self.real_prob:
            img_path, json_path = rng.choice(self.real_pairs)
            return _load_grid_item(
                img_path,
                json_path,
                self.cell_size,
                self.crop_scale,
                jitter_rng=rng,
                jitter_frac=self.corner_jitter_frac,
                augment=True,
            )

        theme = THEMES[rng.choice(self.themes)]
        mode = "camera" if rng.random() < self.camera_prob else "screen"
        orientation = "black_bottom" if rng.random() < 0.40 else "red_bottom"
        fen = rng.choice(self.fens) if self.fens else generate_random_position(rng, phase="mixed")
        rgb, geom, _, meta = render_rich_sample(
            fen=fen,
            theme=theme,
            mode=mode,
            orientation=orientation,
            rng=rng,
            width=512,
            height=560,
            font_dir=self.font_dir,
            occlusion_prob=self.occlusion_prob,
            opponent_rot_prob=self.opponent_rot_prob if mode == "camera" else 0.0,
        )

        # Jitter corners BEFORE sampling to match Stage 1 error distribution with ZERO black borders
        sample_geom = geom.jittered(rng, self.corner_jitter_frac) if self.corner_jitter_frac > 0 else geom
        crop_s = self.crop_scale * rng.uniform(0.95, 1.07)

        # Randomly choose sampling frame orientation so orient head learns both orientations
        sample_orient = "red_bottom" if rng.random() < 0.5 else "black_bottom"
        orient_target = 0 if sample_orient == orientation else 1

        cells = sample_90_cells_rectified_nchw(
            rgb, sample_geom, orientation=sample_orient, cell_size=self.cell_size, crop_scale=crop_s
        )
        board = parse_fen_board(fen)
        labels = np.array([board[r][f] for r in range(10) for f in range(9)], dtype=np.int64)
        occ = np.array(meta.get("occluded_mask", [0] * 90), dtype=np.float32)

        if sample_orient != orientation:
            # 180-degree board flip reverses row-major 90 array
            labels = labels[::-1].copy()
            occ = occ[::-1].copy()

        cells = _apply_board_photometric_jitter(cells, rng)
        cells, occ = _apply_random_erasing_cells(cells, occ, rng, prob_per_board=0.22)

        return {
            "cells": torch.from_numpy(cells),
            "labels": torch.from_numpy(labels),
            "occluded": torch.from_numpy(occ),
            "orient": torch.tensor(orient_target, dtype=torch.long),
        }


def _load_grid_item(
    img_path: Path,
    json_path: Path,
    cell_size: int,
    crop_scale: float,
    jitter_rng: random.Random | None = None,
    jitter_frac: float = 0.0,
    augment: bool = False,
) -> dict[str, Any]:
    with Image.open(img_path) as im:
        rgb = np.asarray(im.convert("RGB"), dtype=np.uint8)
    meta = json.loads(json_path.read_text(encoding="utf-8"))
    geom = DualHalfGeometry.from_meta(meta)
    orientation = str(meta.get("orientation", "red_bottom")).lower()
    if jitter_rng is not None and jitter_frac > 0:
        geom = geom.jittered(jitter_rng, jitter_frac)
        crop_s = crop_scale * jitter_rng.uniform(0.95, 1.07)
    else:
        crop_s = crop_scale

    # When evaluating on disk, sample in metadata's nominal orientation (target orient=0)
    # unless augmented randomly
    sample_orient = orientation
    orient_target = 0
    if augment and jitter_rng is not None and jitter_rng.random() < 0.5:
        sample_orient = "black_bottom" if orientation == "red_bottom" else "red_bottom"
        orient_target = 1

    cells = sample_90_cells_rectified_nchw(
        rgb, geom, orientation=sample_orient, cell_size=cell_size, crop_scale=crop_s
    )
    board = parse_fen_board(meta["fen"])
    labels = np.array([board[r][f] for r in range(10) for f in range(9)], dtype=np.int64)
    occ = np.array(meta.get("occluded_mask", [0] * 90), dtype=np.float32)
    if sample_orient != orientation:
        labels = labels[::-1].copy()
        occ = occ[::-1].copy()

    if augment and jitter_rng is not None:
        cells = _apply_board_photometric_jitter(cells, jitter_rng)

    return {
        "cells": torch.from_numpy(cells),
        "labels": torch.from_numpy(labels),
        "occluded": torch.from_numpy(occ),
        "orient": torch.tensor(orient_target, dtype=torch.long),
        "theme": str(meta.get("theme", "unknown")),
        "source": str(meta.get("source", "screen")),
    }


class DiskBoardGridDataset(Dataset):
    """Disk validation/training dataset for Stage 2 `BoardGridFormer`."""

    def __init__(
        self,
        roots: list[Path],
        cell_size: int = GRID_CELL_SIZE,
        crop_scale: float = GRID_CROP_SCALE,
    ) -> None:
        self.pairs = discover_disk_samples(roots, require_board=True)
        self.cell_size = int(cell_size)
        self.crop_scale = float(crop_scale)
        if not self.pairs:
            raise ValueError(f"No board samples found in {roots}")

    def __len__(self) -> int:
        return len(self.pairs)

    def __getitem__(self, idx: int) -> dict[str, Any]:
        img_path, json_path = self.pairs[idx]
        return _load_grid_item(img_path, json_path, self.cell_size, self.crop_scale)
