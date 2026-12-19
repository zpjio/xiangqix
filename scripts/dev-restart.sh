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

# Builtin encrypted assets (book / tablebase / NNUE) are keyed with key_id=1.
# build.rs needs the release seed at compile time, otherwise it generates a
# keyless material and ALL builtin assets fail to load in dev builds.
# The seed is read from the user's backup OUTSIDE the repo, by path only:
# it is never echoed, never written into the repo, never committed.
ASSET_SEED_BACKUP="${XIANGQIX_ASSET_KEY_SEED_FILE:-}"
if [[ -n "${XIANGQIX_ASSET_KEY_SEED:-}" ]]; then
  echo "==> using XIANGQIX_ASSET_KEY_SEED from environment"
elif [[ -n "$ASSET_SEED_BACKUP" && -f "$ASSET_SEED_BACKUP" ]]; then
  _seed="$(tr -d '[:space:]' < "$ASSET_SEED_BACKUP")"
  if [[ "$_seed" =~ ^[0-9a-fA-F]{64}$ ]]; then
    export XIANGQIX_ASSET_KEY_SEED="$_seed"
    echo "==> asset key seed injected from XIANGQIX_ASSET_KEY_SEED_FILE (value not echoed)"
  else
    echo "WARNING: asset seed file has invalid format; builtin encrypted assets will NOT load" >&2
  fi
else
  echo "WARNING: XIANGQIX_ASSET_KEY_SEED / XIANGQIX_ASSET_KEY_SEED_FILE not set; builtin encrypted assets will NOT load" >&2
fi
unset _seed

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
