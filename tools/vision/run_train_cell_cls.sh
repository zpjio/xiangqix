#!/usr/bin/env bash
# XiangqiX Stage 2.5 One-Command Cell Classifier Training Runner
# Generates multi-theme synthetic boards, optionally merges real desktop `autolabel`
# captures, extracts 48x48 group-isolated cell crops, trains XiangqiCellNet (auto
# CUDA / Apple Silicon MPS / CPU), verifies ONNXRuntime parity, and emits
# watermarked `xq-cell-cls-48-v1.onnx` + `manifest.json`.
#
# Usage:
#   ./tools/vision/run_train_cell_cls.sh
#   ./tools/vision/run_train_cell_cls.sh --real-dir "$HOME/Library/Application Support/com.xiangqix.desktop/link/autolabel" --epochs 50
#   ./tools/vision/run_train_cell_cls.sh --sign-key-hex "<64-hex-ed25519-seed>"

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK_DIR="${WORK_DIR:-/tmp/xq_cell_cls_workspace}"
SYNTH_PER_THEME=120
EPOCHS=40
BATCH_SIZE=128
MODEL_ID="xq-cell-cls-48-v1"
REAL_DIRS=()
SIGN_KEY_HEX=""
PYTHON_BIN="${PYTHON_BIN:-python3}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --work-dir) WORK_DIR="$2"; shift 2 ;;
    --synth-per-theme) SYNTH_PER_THEME="$2"; shift 2 ;;
    --epochs) EPOCHS="$2"; shift 2 ;;
    --batch-size) BATCH_SIZE="$2"; shift 2 ;;
    --model-id) MODEL_ID="$2"; shift 2 ;;
    --real-dir) REAL_DIRS+=("$2"); shift 2 ;;
    --sign-key-hex) SIGN_KEY_HEX="$2"; shift 2 ;;
    -h|--help)
      sed -n '2,12p' "$0"
      exit 0
      ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

THEMES=(wood dark slate jade ivory mahogany parchment)
SYNTH_ROOT="$WORK_DIR/synth"
CELLS_DIR="$WORK_DIR/cells_48"
OUT_DIR="$WORK_DIR/out"

mkdir -p "$SYNTH_ROOT" "$OUT_DIR"

echo "==> [1/3] Generating synthetic boards (${SYNTH_PER_THEME}/theme x ${#THEMES[@]} themes)"
EXTRACT_ARGS=()
SEED=100
for theme in "${THEMES[@]}"; do
  tdir="$SYNTH_ROOT/$theme"
  "$PYTHON_BIN" "$SCRIPT_DIR/synth.py" \
    --out "$tdir" \
    --count "$SYNTH_PER_THEME" \
    --theme "$theme" \
    --mode screen \
    --seed "$SEED"
  EXTRACT_ARGS+=(--input "$tdir")
  SEED=$((SEED + 17))
done

for rdir in "${REAL_DIRS[@]:-}"; do
  if [[ -n "$rdir" && -d "$rdir" ]]; then
    echo "==> Including real autolabel directory: $rdir"
    EXTRACT_ARGS+=(--input "$rdir")
  fi
done

echo "==> [2/3] Extracting 48x48 group-isolated cell crops -> $CELLS_DIR"
rm -rf "$CELLS_DIR"
"$PYTHON_BIN" "$SCRIPT_DIR/extract_cells.py" \
  "${EXTRACT_ARGS[@]}" \
  --out "$CELLS_DIR" \
  --size 48 \
  --max-empty-per-board 18

echo "==> [3/3] Training XiangqiCellNet & exporting watermarked ONNX -> $OUT_DIR"
TRAIN_ARGS=(
  --data "$CELLS_DIR"
  --out-dir "$OUT_DIR"
  --epochs "$EPOCHS"
  --batch-size "$BATCH_SIZE"
  --model-id "$MODEL_ID"
)
if [[ -n "$SIGN_KEY_HEX" ]]; then
  TRAIN_ARGS+=(--sign-key-hex "$SIGN_KEY_HEX")
fi

"$PYTHON_BIN" "$SCRIPT_DIR/train/train_cell_cls.py" "${TRAIN_ARGS[@]}"

echo ""
echo "Training complete!"
echo "  ONNX:     $OUT_DIR/${MODEL_ID}.onnx"
echo "  Manifest: $OUT_DIR/manifest.json"
echo "  Metrics:  $OUT_DIR/metrics.json"
