#!/usr/bin/env bash
# Fetch pinned builtin NNUE (.xqnn) for the desktop bundle. Never commit the binary.
# The xiangqix-engine release is private: local `gh` auth, or GH_TOKEN with
# contents:read on zpjio/xiangqix-engine (CI secret XIANGQIX_ENGINE_TOKEN).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MANIFEST="$ROOT/apps/desktop/src-tauri/engine-net.json"
OUT_DIR="$ROOT/apps/desktop/src-tauri/resources/nets"

if [[ ! -f "$MANIFEST" ]]; then
  echo "ERROR: missing $MANIFEST" >&2
  exit 1
fi

PY=""
if command -v python3 >/dev/null 2>&1; then
  PY="python3"
elif command -v python >/dev/null 2>&1; then
  PY="python"
else
  echo "ERROR: python3 required to read engine-net.json" >&2
  exit 1
fi

eval "$("$PY" - "$MANIFEST" <<'PY'
import json, shlex, sys
m = json.load(open(sys.argv[1], encoding="utf-8"))
file = str(m["file"])
if (
    not file.endswith(".xqnn")
    or ".." in file
    or any(c not in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-" for c in file)
):
    raise SystemExit(f"ERROR: illegal net file name: {file}")

def emit(key, value):
    print(f"{key}={shlex.quote(str(value))}")

emit("FILE", file)
emit("BYTES", int(m["bytes"]))
emit("SHA", str(m["sha256"]).lower())
emit("URL", m["url"])
emit("ENGINE_REF", m.get("engineRef", ""))
PY
)"

mkdir -p "$OUT_DIR"
DEST="$OUT_DIR/$FILE"

file_digest() {
  "$PY" - "$1" <<'PY'
import hashlib, pathlib, sys
data = pathlib.Path(sys.argv[1]).read_bytes()
print(len(data))
print(hashlib.sha256(data).hexdigest())
PY
}

verify() {
  local size got
  [[ -f "$DEST" ]] || return 1
  size="$(file_digest "$DEST" | sed -n '1p')"
  got="$(file_digest "$DEST" | sed -n '2p')"
  if [[ "$size" != "$BYTES" ]]; then
    echo "ERROR: $DEST size $size != expected $BYTES" >&2
    return 1
  fi
  if [[ "$got" != "$SHA" ]]; then
    echo "ERROR: $DEST sha256 mismatch (got $got)" >&2
    return 1
  fi
}

if [[ -f "$DEST" ]] && verify; then
  echo "==> builtin net OK ($FILE, engineRef=$ENGINE_REF)"
  exit 0
fi

echo "==> downloading $FILE (xiangqix-engine $ENGINE_REF)"
rm -f "$DEST" "${DEST}.part"
TMP="${DEST}.part"

download_with_gh() {
  command -v gh >/dev/null 2>&1 || return 1
  [[ -n "$ENGINE_REF" ]] || return 1
  # An empty GH_TOKEN makes gh ignore the local keyring and then fail closed.
  if [[ -n "${GH_TOKEN:-}" || -n "${GITHUB_TOKEN:-}" ]]; then
    GH_TOKEN="${GH_TOKEN:-$GITHUB_TOKEN}" gh release download "$ENGINE_REF" \
      --repo zpjio/xiangqix-engine --pattern "$FILE" -D "$OUT_DIR" --clobber
  else
    gh release download "$ENGINE_REF" \
      --repo zpjio/xiangqix-engine --pattern "$FILE" -D "$OUT_DIR" --clobber
  fi
}

if download_with_gh; then
  :
else
  echo "==> gh download failed, trying $URL" >&2
  curl -fL --retry 3 -o "$TMP" "$URL"
  mv "$TMP" "$DEST"
fi

if ! verify; then
  echo "ERROR: 未能取得 $FILE。该 Release 是私有的，需要能读取 zpjio/xiangqix-engine 的 GH_TOKEN（CI 密钥 XIANGQIX_ENGINE_TOKEN）。" >&2
  exit 1
fi
echo "==> saved $DEST"
