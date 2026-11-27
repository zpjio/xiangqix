#!/usr/bin/env bash
# Desktop release smoke: frontend build + Tauri bundle (when deps present).
# Engines/NNUE & AI vision models stay external — see docs/packaging.md / docs/licensing.md.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "==> fetch builtin engine net"
"$ROOT/scripts/fetch-engine-net.sh"

echo "==> cargo check link crates"
cargo check -p xq_link_core -p xq_link_vision -p xq_link_capture -p xq_link_input -p xq_book

if command -v rustup >/dev/null 2>&1 && rustup target list --installed | grep -q '^wasm32-unknown-unknown$'; then
  "$ROOT/scripts/build-wasm.sh"
elif [[ ! -f "$ROOT/apps/desktop/public/xq_wasm.wasm" ]]; then
  echo "ERROR: apps/desktop/public/xq_wasm.wasm missing and wasm32-unknown-unknown target not installed" >&2
  exit 1
fi

echo "==> desktop npm build"
cd "$ROOT/apps/desktop"
if [[ ! -d node_modules ]]; then
  npm install
fi
npm run build

HOST="$(uname -s)"

if [[ "$HOST" == "Linux" ]] && { ! command -v pkg-config >/dev/null 2>&1 || ! pkg-config --exists webkit2gtk-4.1; }; then
  echo "==> tauri build skipped (webkit2gtk-4.1 not found)"
  echo "    Install WebKitGTK/GTK dev packages, then re-run."
else
  echo "==> npm run tauri build ($HOST)"
  npm run tauri build
fi

echo "OK — v1.0 bundles under apps/desktop/src-tauri/target/release/bundle/"
echo "     Windows: bundle/nsis/*.exe · macOS: bundle/dmg/*.dmg · Linux: bundle/deb, bundle/appimage"
echo "     Upload installers with docs/user-guide.md on GitHub Release."
