# XiangqiX Link Vision Tooling (Vision v2)

Clean-room Apache-2.0 training, domain-randomization synthesis, ONNX export, and two-stage evaluation tooling for **XiangqiX Link** (`xq_link_vision`).

## Architecture (Vision v2 — Two-Stage Dual-Half + Full-Board Context)

1. **Stage 1 — `BoardCornerNet` (`xq-board-loc-320-v2.onnx`, `task=board_corner_loc`)**
   - Input: `image: [1, 3, 320, 320]` float32 RGB in `[0, 1]` (letterboxed `114/255`)
   - Outputs: `corners_xy: [1, 8, 2]` (8 canonical keypoints covering top/bottom halves & river gap via DSNT 2D spatial soft-argmax), `corner_vis: [1, 8]`, `board_score: [1, 1]`
2. **Stage 2 — `BoardGridFormer` (`xq-board-grid-64-v2.onnx`, `task=board_grid_cls`)**
   - Input: `cells: [90, 3, 64, 64]` float32 RGB in `[0, 1]` (locally perspective-rectified via dual-half homography)
   - Outputs: `cell_logits: [90, 15]` (temperature-calibrated logits baked in), `cell_occluded: [90, 1]`, `orient_logits: [2]`, `cell_embed: [90, 64]` (L2-normalized metric embeddings)
   - Permutation-equivariant 2-layer Pre-LN Self-Attention across all 90 tokens with **zero positional encoding** (cannot memorize opening piece positions; zero-shot skin & inverted-color adaptation in one pass).
3. **Constrained Global Decoder**: Rust `xq_link_vision::constrained_decode` & Python `vision_core.constrained_decode` enforce palace/advisor/elephant/pawn domain rules, piece caps, and non-facing kings.

## Licensing & Clean-Room Rules

- Repository source code is **Apache-2.0** (zero GPL/AGPL training stacks).
- All synthetic datasets, trained weights, and exported `.onnx` artifacts carry `xiangqix.com` / `XiangqiX-Asset-1.0` metadata and are governed by [ASSET-LICENSE.md](../../ASSET-LICENSE.md).

## Quick Start

```bash
# Install dependencies (clean-room Apache-2.0 / BSD / MIT)
pip install -r tools/vision/train/requirements.txt

# Run unit tests (including permutation-equivariance & reparameterize parity)
pytest tools/vision/tests/test_vision_v2.py -v

# Smoke end-to-end training & two-stage OOD evaluation
./tools/vision/run_train_v2.sh --mode smoke --work-dir /tmp/xq_vision_v2_smoke

# Full production training (optionally mixing real desktop autolabel captures)
./tools/vision/run_train_v2.sh --mode full --work-dir /tmp/xq_vision_v2_full \
  --real-dir ~/Library/Application\ Support/com.xiangqix.desktop/link/autolabel
```

## Scripts

- `vision_core/`: Shared constants, dual-half homography geometry (`geometry.py`), legal Xiangqi position generator (`positions.py`), rich CJK domain-randomization renderer (`renderer.py`), constrained decoder (`constrained_decode.py`), online streaming + disk datasets (`dataset.py`).
- `synth.py`: Dataset & replay CLI (`--renderer rich|geometric`, `--mode screen|camera|mixed`, `--workers N`, `--negatives K`).
- `train/train_board_loc.py`: Stage 1 `BoardCornerNet` trainer + reparameterization + ONNX export.
- `train/train_board_grid.py`: Stage 2 `BoardGridFormer` trainer + SupCon + optional distillation + OOD Temperature Scaling + ONNX export.
- `export_onnx.py`: Opset 17 `onnx.checker` validation, brand watermarking, provenance metadata, multi-model canonical Ed25519 `manifest.json` builder.
- `eval.py`: Split-leakage checks + direct ONNX eval (`--loc-onnx`, `--grid-onnx`, or cascaded two-stage end-to-end).
- `run_train_v2.sh`: One-command Vision v2 pipeline runner.
