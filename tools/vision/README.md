# XiangqiX Link Vision Tooling

Clean-room training, synthetic dataset generation, ONNX export, and evaluation tooling for **XiangqiX Link** (`xq_link_vision`).

## Licensing & Clean-Room Rules

- Repository source code is licensed under **Apache-2.0** (see root `LICENSE-APACHE`).
- Training and export use auditable local toolchains; any weights distributed with or hosted for XiangqiX must retain provenance metadata.
- Proprietary UI screenshots, scraped commercial icon packs, and unlicensed external weights are not accepted.
- **Asset & Brand Protection**: All datasets, trained weights, and exported `.onnx` artifacts carry `xiangqix.com` / `XiangqiX-Asset-1.0` metadata and are governed by [ASSET-LICENSE.md](../../ASSET-LICENSE.md).

## Scripts

### 1. Synthetic Dataset Generator (`synth.py`)

Generates zero-dependency clean-room synthetic Xiangqi boards (`images/*.png`, 15-class YOLO `labels/*.txt`, and `docs/link-dataset.md` `meta/*.json` sidecars):

```bash
python3 tools/vision/synth.py --out /tmp/xq_synth --count 20 --theme wood --mode screen --seed 42
python3 tools/vision/synth.py --out /tmp/xq_cam --count 20 --theme dark --mode camera --seed 99
```

For deterministic multi-ply replay clips compatible with `xq_link_capture::ReplaySource`:

```bash
python3 tools/vision/synth.py --replay-dir fixtures/link/replays/opening_3ply --theme wood --seed 1
```

### 2. Model Training Config (`train/config_yolov9t.yaml`)

15-class detection layout matching `crates/xq_link_vision/src/template.rs` and `autolabel.rs`:

- `0`: `board`
- `1..7`: Red `R, N, B, A, K, C, P`
- `8..14`: Black `r, n, b, a, k, c, p`

### 3. ONNX Export & Manifest Helper (`export_onnx.py`)

Stamps ONNX Opset 17 `metadata_props` (`producer=xiangqix.com`, `asset_license=XiangqiX-Asset-1.0`, `model_id`, `classes=15`), computes SHA-256 + byte size, and emits the canonical `xq-manifest-v1:...` payload compatible with `apps/desktop/src-tauri/src/model_install.rs` (plus optional Ed25519 signing).

```bash
python3 tools/vision/export_onnx.py \
  --onnx /path/to/model.onnx \
  --out /path/to/xq-det-v9t-416-v1.onnx \
  --manifest-out /path/to/manifest.json
```

### 4. Split-Safe Evaluation (`eval.py`)

Evaluates predictions grouped strictly by `theme` and `source` (`screen | camera | synthetic`) and checks split directories for theme/source leakage before reporting corner error (px), cell accuracy, and exact FEN rate.

```bash
python3 tools/vision/eval.py --dataset fixtures/link/synthetic
```

### 5. Lightweight 15-Class Cell Classifier Pipeline (`extract_cells.py` + `train/train_cell_cls.py`)

Pairs with `xq_link_vision::RoiTracker` (`BoardGeometry`) and `TractCellClassifier` (`[90, 3, 48, 48]` -> `[90, 15]` logits, ~350 KB FP32 ONNX):

1. **Extract 48×48 cell crops** from synthetic boards (`synth.py`) and/or desktop `autolabel.rs` captures (strict `(theme, source)` group isolation):

```bash
python3 tools/vision/extract_cells.py \
  --input /tmp/xq_synth_wood \
  --input /tmp/xq_synth_dark \
  --input ~/Library/Application\ Support/com.xiangqix.desktop/link/autolabel \
  --out /tmp/xq_cells_48 \
  --size 48 --max-empty-per-board 18
```

2. **Train `XiangqiCellNet` and export watermarked ONNX + `manifest.json`**:

```bash
pip install -r tools/vision/train/requirements.txt
python3 tools/vision/train/train_cell_cls.py \
  --data /tmp/xq_cells_48 \
  --out-dir /tmp/xq_cell_cls_run \
  --epochs 40 --batch-size 128
```
