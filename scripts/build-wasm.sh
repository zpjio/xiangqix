#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if ! rustup target list --installed | grep -q '^wasm32-unknown-unknown$'; then
  echo "==> installing rustup target wasm32-unknown-unknown"
  rustup target add wasm32-unknown-unknown
fi

echo "==> building xq_wasm (wasm32-unknown-unknown release)"
cargo build -p xq_wasm --target wasm32-unknown-unknown --release

OUT_DIR="$ROOT/apps/desktop/public"
mkdir -p "$OUT_DIR"
cp "$ROOT/target/wasm32-unknown-unknown/release/xq_wasm.wasm" "$OUT_DIR/xq_wasm.wasm"

ls -lh "$OUT_DIR/xq_wasm.wasm"
