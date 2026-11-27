#!/usr/bin/env bash
# Mechanical gates for XiangqiX — run before merging agent-heavy UI/crate changes.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

if [[ -x "$ROOT/scripts/fetch-engine-net.sh" ]]; then
  echo "==> fetch builtin engine net"
  "$ROOT/scripts/fetch-engine-net.sh"
fi

echo "==> rustfmt (check)"
cargo fmt --all -- --check
cargo fmt --manifest-path apps/desktop/src-tauri/Cargo.toml -- --check

echo "==> clippy"
cargo clippy --workspace --all-targets -- -D warnings

echo "==> cargo test"
cargo test --workspace

if [[ -f "$ROOT/apps/desktop/src-tauri/Cargo.toml" ]]; then
  HOST="$(uname -s)"
  if [[ "$HOST" == "Linux" ]] && { ! command -v pkg-config >/dev/null 2>&1 || ! pkg-config --exists webkit2gtk-4.1; }; then
    echo "==> src-tauri clippy & test (skipped: webkit2gtk-4.1 not found)"
  else
    echo "==> src-tauri clippy & test"
    cargo clippy --manifest-path apps/desktop/src-tauri/Cargo.toml --all-targets -- -D warnings
    cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
  fi
fi

if [[ -f "$ROOT/apps/desktop/package.json" ]]; then
  echo "==> desktop tsc"
  (
    cd "$ROOT/apps/desktop"
    if [[ ! -d node_modules ]]; then
      npm install
    fi
    npx tsc --noEmit
    if npm run 2>/dev/null | grep -qE '^  test'; then
      echo "==> desktop vitest"
      npm test
    fi
  )
  if [[ -f "$ROOT/apps/desktop/scripts/check-play-vs-engine.mjs" ]]; then
    echo "==> play-vs-engine helpers"
    node "$ROOT/apps/desktop/scripts/check-play-vs-engine.mjs"
  fi
  if [[ -f "$ROOT/apps/desktop/scripts/check-rules-parity.mjs" ]]; then
    if command -v rustup >/dev/null 2>&1 && rustup target list --installed | grep -q '^wasm32-unknown-unknown$'; then
      "$ROOT/scripts/build-wasm.sh"
    elif [[ ! -f "$ROOT/apps/desktop/public/xq_wasm.wasm" ]] && [[ -x "$ROOT/scripts/build-wasm.sh" ]]; then
      "$ROOT/scripts/build-wasm.sh"
    fi
    echo "==> rules WASM parity"
    node "$ROOT/apps/desktop/scripts/check-rules-parity.mjs"
  fi
fi

echo "OK"
