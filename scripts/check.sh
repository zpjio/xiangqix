#!/usr/bin/env bash
# Mechanical gates for XiangqiX — run before merging agent-heavy UI/crate changes.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "==> rustfmt (check)"
cargo fmt --all -- --check

echo "==> clippy"
cargo clippy --workspace --all-targets -- -D warnings

echo "==> cargo test"
cargo test --workspace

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

if command -v flutter >/dev/null 2>&1 && [[ -f "$ROOT/apps/mobile/pubspec.yaml" ]]; then
  echo "==> flutter analyze"
  (cd "$ROOT/apps/mobile" && flutter analyze)
else
  echo "==> flutter analyze (skipped: Flutter SDK not on PATH)"
fi

echo "OK"
