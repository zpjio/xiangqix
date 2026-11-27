#!/usr/bin/env bash
# Stop the running desktop dev session, rebuild, then start Tauri again.
#
# Usage:
#   ./scripts/dev-restart.sh              # stop -> frontend build -> cargo build -> tauri dev
#   ./scripts/dev-restart.sh --no-build   # stop -> tauri dev (dev server rebuilds incrementally)
#
# Engines stay external. The pinned builtin .xqnn is fetched (not committed).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DESKTOP="$ROOT/apps/desktop"
DO_BUILD=1

for arg in "$@"; do
  case "$arg" in
    --no-build) DO_BUILD=0 ;;
    -h|--help)
      sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

# rustup installs cargo outside the non-interactive PATH.
if ! command -v cargo >/dev/null 2>&1 && [[ -f "$HOME/.cargo/env" ]]; then
  # shellcheck disable=SC1091
  . "$HOME/.cargo/env"
fi

echo "==> stopping existing desktop dev processes"
pkill -f "$DESKTOP/node_modules/.bin/tauri dev" 2>/dev/null || true
pkill -f "$DESKTOP/node_modules/.bin/vite" 2>/dev/null || true
pkill -f "target/debug/xiangqix-desktop" 2>/dev/null || true

for _ in $(seq 1 20); do
  pgrep -f "target/debug/xiangqix-desktop" >/dev/null 2>&1 || break
  sleep 0.5
done
pkill -9 -f "target/debug/xiangqix-desktop" 2>/dev/null || true

if [[ ! -d "$DESKTOP/node_modules" ]] \
  || [[ "$DESKTOP/package-lock.json" -nt "$DESKTOP/node_modules/.package-lock.json" ]]; then
  echo "==> npm install"
  (cd "$DESKTOP" && npm install)
fi

if [[ "$DO_BUILD" == "1" ]]; then
  echo "==> frontend build"
  (cd "$DESKTOP" && npm run build)

  echo "==> rust build"
  (cd "$DESKTOP" && cargo build --manifest-path src-tauri/Cargo.toml)
fi

echo "==> fetch builtin engine net"
"$ROOT/scripts/fetch-engine-net.sh"

echo "==> starting tauri dev"
cd "$DESKTOP"
exec npm run tauri dev
