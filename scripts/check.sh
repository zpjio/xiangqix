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
  )
fi

if command -v flutter >/dev/null 2>&1 && [[ -f "$ROOT/apps/mobile/pubspec.yaml" ]]; then
  echo "==> flutter analyze"
  (cd "$ROOT/apps/mobile" && flutter analyze)
else
  echo "==> flutter analyze (skipped: no Flutter SDK or pubspec yet)"
fi

echo "OK"
