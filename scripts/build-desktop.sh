#!/usr/bin/env bash
# Desktop release smoke: frontend build + Tauri bundle (when deps present).
# Engines/NNUE stay external — see docs/packaging.md / docs/licensing.md.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "==> cargo build -p xq_connect_win --release"
cargo build -p xq_connect_win --release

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
elif [[ "$HOST" == MINGW* || "$HOST" == MSYS* || "$HOST" == CYGWIN* ]] && [[ "${XIANGQIX_NO_WIN32_CAPTURE:-0}" != "1" ]]; then
  echo "==> npm run tauri build ($HOST, --features win32-capture)"
  npm run tauri build -- --features win32-capture
  echo "    Windows 正式安装包为 NSIS（免 WiX，已默认启用 win32-capture 真窗连线）。"
else
  echo "==> npm run tauri build ($HOST)"
  npm run tauri build
  if [[ "$HOST" == MINGW* || "$HOST" == MSYS* || "$HOST" == CYGWIN* ]]; then
    echo "    Windows 正式安装包为 NSIS（已显式关闭 win32-capture）。"
  fi
fi

echo "OK — v1.0 bundles under apps/desktop/src-tauri/target/release/bundle/"
echo "     Windows: bundle/nsis/*.exe · macOS: bundle/dmg/*.dmg · Linux: bundle/deb, bundle/appimage"
echo "     Upload installers with docs/user-guide.md on GitHub Release."
