#!/usr/bin/env bash
# Desktop release smoke: frontend build + Tauri bundle (when deps present).
# Engines/NNUE stay external — see docs/packaging.md / docs/licensing.md.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "==> cargo build -p xq_connect_win --release"
cargo build -p xq_connect_win --release

echo "==> desktop npm build"
cd "$ROOT/apps/desktop"
if [[ ! -d node_modules ]]; then
  npm install
fi
npm run build

if command -v pkg-config >/dev/null 2>&1 && pkg-config --exists webkit2gtk-4.1; then
  echo "==> npm run tauri build"
  npm run tauri build
else
  echo "==> tauri build skipped (webkit2gtk-4.1 not found)"
  echo "    Install WebKitGTK/GTK dev packages, then re-run."
fi

echo "OK — see apps/desktop/src-tauri/target/release/bundle/ when tauri build ran"
