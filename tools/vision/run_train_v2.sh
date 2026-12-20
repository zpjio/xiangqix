#!/usr/bin/env bash
# XiangqiX Vision v2 End-to-End Training Runner
# Trains Stage 1 (`BoardCornerNet` stride-4 80x80 DSNT dual-half locator) and
# Stage 2 (`BoardGridFormer` RMSNorm permutation-equivariant context recognizer),
# applies OOD Temperature Scaling, merges both watermarked ONNX models into a
# single canonical `manifest.json`, and runs cascaded synthetic + optional real
# platform zero-shot evaluations.
#
# Usage:
#   ./tools/vision/run_train_v2.sh --mode smoke --work-dir /tmp/xq_vision_v2_smoke
#   ./tools/vision/run_train_v2.sh --mode full --wait-gpu \
#     --font-dir ../xiangqi_synth_kit/my_assets/fonts \
#     --real-eval-dir /tmp/xq_real_eval \
#     --work-dir /tmp/xq_vision_v2_full

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MODE="smoke"
WORK_DIR="${WORK_DIR:-/tmp/xq_vision_v2_work}"
PYTHON_BIN="${PYTHON_BIN:-python3}"
SIGN_KEY_HEX=""
FONT_DIR=""
REAL_EVAL_DIR=""
WAIT_GPU=0
REAL_ARGS=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    --mode) MODE="$2"; shift 2 ;;
    --work-dir) WORK_DIR="$2"; shift 2 ;;
    --python-bin) PYTHON_BIN="$2"; shift 2 ;;
    --font-dir) FONT_DIR="$2"; shift 2 ;;
    --real-dir) REAL_ARGS+=(--real-dir "$2"); shift 2 ;;
    --real-eval-dir) REAL_EVAL_DIR="$2"; shift 2 ;;
    --wait-gpu) WAIT_GPU=1; shift 1 ;;
    --sign-key-hex) SIGN_KEY_HEX="$2"; shift 2 ;;
    -h|--help)
      sed -n '2,14p' "$0"
      exit 0
      ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

if [[ "$MODE" == "smoke" ]]; then
  VAL_BOARDS=32
  VAL_NEGS=8
  LOC_EPOCHS=12
  LOC_SAMPLES=512
  LOC_BATCH=32
  GRID_EPOCHS=12
  GRID_SAMPLES=288
  GRID_BATCH=12
  ARCH="small"
  WORKERS=4
elif [[ "$MODE" == "full" ]]; then
  VAL_BOARDS=240
  VAL_NEGS=48
  LOC_EPOCHS=50
  LOC_SAMPLES=3200
  LOC_BATCH=32
  GRID_EPOCHS=70
  GRID_SAMPLES=2400
  GRID_BATCH=16
  ARCH="small"
  WORKERS=6
else
  echo "Invalid --mode '$MODE' (expected smoke or full)" >&2
  exit 1
fi

VAL_DIR="$WORK_DIR/val_ood"
OUT_DIR="$WORK_DIR/out"
mkdir -p "$OUT_DIR"

SIGN_ARGS=()
if [[ -n "$SIGN_KEY_HEX" ]]; then
  SIGN_ARGS+=(--sign-key-hex "$SIGN_KEY_HEX")
fi

FONT_ARGS=()
if [[ -n "$FONT_DIR" ]]; then
  FONT_ARGS+=(--font-dir "$FONT_DIR")
fi

echo "==> [1/4] Generating strictly held-out OOD validation set (${VAL_BOARDS} boards + ${VAL_NEGS} negatives) -> $VAL_DIR"
rm -rf "$VAL_DIR"
"$PYTHON_BIN" "$SCRIPT_DIR/synth.py" \
  --out "$VAL_DIR" \
  --count "$VAL_BOARDS" \
  --negatives "$VAL_NEGS" \
  --theme ood \
  --mode mixed \
  --renderer rich \
  --occlusion-prob 0.35 \
  --opponent-rot-prob 0.10 \
  --workers "$WORKERS" \
  --seed 2026 \
  "${FONT_ARGS[@]}"

if [[ "$WAIT_GPU" -eq 1 ]]; then
  echo "==> Checking GPU availability before Stage 1..."
  "$PYTHON_BIN" "$SCRIPT_DIR/wait_gpu_idle.py" --gpu-util-max 20 --min-avail-mem-gb 24 --stable-checks 2 --poll-sec 60
fi

echo "==> [2/4] Training Stage 1 BoardCornerNet ($ARCH stride-4 80x80, $LOC_EPOCHS epochs x $LOC_SAMPLES samples)"
nice -n 10 "$PYTHON_BIN" "$SCRIPT_DIR/train/train_board_loc.py" \
  --val-dir "$VAL_DIR" \
  --out-dir "$OUT_DIR" \
  --arch "$ARCH" \
  --epochs "$LOC_EPOCHS" \
  --samples-per-epoch "$LOC_SAMPLES" \
  --batch-size "$LOC_BATCH" \
  --workers "$WORKERS" \
  "${FONT_ARGS[@]}" \
  "${REAL_ARGS[@]}" \
  "${SIGN_ARGS[@]}"

if [[ "$WAIT_GPU" -eq 1 ]]; then
  echo "==> Checking GPU availability before Stage 2..."
  "$PYTHON_BIN" "$SCRIPT_DIR/wait_gpu_idle.py" --gpu-util-max 20 --min-avail-mem-gb 24 --stable-checks 2 --poll-sec 60
fi

echo "==> [3/4] Training Stage 2 BoardGridFormer ($ARCH RMSNorm, $GRID_EPOCHS epochs x $GRID_SAMPLES boards)"
nice -n 10 "$PYTHON_BIN" "$SCRIPT_DIR/train/train_board_grid.py" \
  --val-dir "$VAL_DIR" \
  --out-dir "$OUT_DIR" \
  --arch "$ARCH" \
  --epochs "$GRID_EPOCHS" \
  --samples-per-epoch "$GRID_SAMPLES" \
  --batch-size "$GRID_BATCH" \
  --workers "$WORKERS" \
  --merge-manifest "$OUT_DIR/manifest.json" \
  "${FONT_ARGS[@]}" \
  "${REAL_ARGS[@]}" \
  "${SIGN_ARGS[@]}"

echo "==> [4/4] Running two-stage cascaded end-to-end OOD evaluation"
"$PYTHON_BIN" "$SCRIPT_DIR/eval.py" \
  --dataset "$VAL_DIR" \
  --loc-onnx "$OUT_DIR/xq-board-loc-320-v2.onnx" \
  --grid-onnx "$OUT_DIR/xq-board-grid-64-v2.onnx" \
  --json-out "$OUT_DIR/eval_e2e.json" \
  --dump-errors "$OUT_DIR/eval_errors.json"

"$PYTHON_BIN" "$SCRIPT_DIR/eval.py" \
  --dataset "$VAL_DIR" \
  --grid-onnx "$OUT_DIR/xq-board-grid-64-v2.onnx" \
  --json-out "$OUT_DIR/eval_gt_grid.json"

if [[ -n "$REAL_EVAL_DIR" && -d "$REAL_EVAL_DIR" ]]; then
  echo "==> [Bonus] Evaluating on local real-platform Gold Benchmark: $REAL_EVAL_DIR"
  "$PYTHON_BIN" "$SCRIPT_DIR/eval.py" \
    --dataset "$REAL_EVAL_DIR" \
    --loc-onnx "$OUT_DIR/xq-board-loc-320-v2.onnx" \
    --grid-onnx "$OUT_DIR/xq-board-grid-64-v2.onnx" \
    --json-out "$OUT_DIR/eval_real_e2e.json" \
    --dump-errors "$OUT_DIR/eval_real_errors.json"
  "$PYTHON_BIN" "$SCRIPT_DIR/eval.py" \
    --dataset "$REAL_EVAL_DIR" \
    --grid-onnx "$OUT_DIR/xq-board-grid-64-v2.onnx" \
    --json-out "$OUT_DIR/eval_real_gt_grid.json" \
    --dump-errors "$OUT_DIR/eval_real_gt_errors.json"
fi

echo ""
echo "XiangqiX Vision v2 ($MODE) complete!"
echo "  Stage 1 ONNX: $OUT_DIR/xq-board-loc-320-v2.onnx"
echo "  Stage 2 ONNX: $OUT_DIR/xq-board-grid-64-v2.onnx"
echo "  Manifest:     $OUT_DIR/manifest.json"
echo "  E2E Report:   $OUT_DIR/eval_e2e.json"
