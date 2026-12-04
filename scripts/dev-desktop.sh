#!/usr/bin/env bash
# One-shot desktop launch: checks engine path / NNUE, then `npm run tauri dev`.
# Local machine only — engines are never vendored in-repo (see docs/licensing.md).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "==> fetch builtin engine net (xiangqix_v6_l384_l2_16_118m.xqnn)"
"$ROOT/scripts/fetch-engine-net.sh"

ENGINE="${XIANGQIX_ENGINE:-}"
NNUE_HINT=""

find_engine() {
  if [[ -n "$ENGINE" && -x "$ENGINE" ]]; then
    echo "$ENGINE"
    return 0
  fi
  local c
  for c in \
    "$ROOT/engines/Pikafish-Linux-x86-64-universal" \
    "$ROOT/engines/pikafish" \
    "$ROOT/engines/Pikafish.exe" \
    "./Pikafish"
  do
    if [[ -x "$c" ]]; then
      echo "$c"
      return 0
    fi
  done
  return 1
}

if ENG="$(find_engine)"; then
  export XIANGQIX_ENGINE="$(cd "$(dirname "$ENG")" && pwd)/$(basename "$ENG")"
  echo "==> XIANGQIX_ENGINE=$XIANGQIX_ENGINE"
  ENG_DIR="$(dirname "$XIANGQIX_ENGINE")"
  if [[ -f "$ENG_DIR/pikafish.nnue" ]]; then
    NNUE_HINT="$ENG_DIR/pikafish.nnue"
  elif ls "$ROOT"/engines/*.nnue >/dev/null 2>&1; then
    NNUE_HINT="$(ls "$ROOT"/engines/*.nnue | head -1)"
  else
    echo "!! 未找到 engines/*.nnue — 将 EvalFile 指到本机 NNUE，或把 pikafish.nnue 放在引擎同目录。"
  fi
  if [[ -n "$NNUE_HINT" ]]; then
    echo "==> NNUE candidate: $NNUE_HINT"
  fi
else
  echo "==> 未配置外部引擎，将默认使用内置「象棋X 引擎 (xiangqix-engine)」开箱分析。"
  echo "   如需使用外部 UCI/UCCI 引擎，可设置 XIANGQIX_ENGINE=/path/to/engine，或在应用「引擎设置」中切换。"
fi

cd "$ROOT/apps/desktop"
if [[ ! -d node_modules ]]; then
  echo "==> npm install"
  npm install
fi

echo "==> npm run tauri dev"
exec npm run tauri dev
