#!/usr/bin/env bash
# Fetch pinned builtin NNUE (.xqnn) assets (desktop flagship + optional Web small net). Never commit binaries.
# The xiangqix-engine release is private: local `gh` auth, or GH_TOKEN with
# contents:read on zpjio/xiangqix-engine (CI secret XIANGQIX_ENGINE_TOKEN).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MANIFEST="$ROOT/apps/desktop/src-tauri/engine-net.json"
OUT_DIR="$ROOT/apps/desktop/src-tauri/resources/nets"
WEB_OUT_DIR="$ROOT/apps/desktop/public/nets"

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

def check_name(file: str, key: str) -> str:
    if (
        not file.endswith(".xqnn")
        or ".." in file
        or any(c not in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-" for c in file)
    ):
        raise SystemExit(f"ERROR: illegal {key} file name: {file}")
    return file

def emit(key, value):
    print(f"{key}={shlex.quote(str(value))}")

emit("FILE", check_name(str(m["file"]), "file"))
emit("BYTES", int(m["bytes"]))
emit("SHA", str(m["sha256"]).lower())
emit("URL", m["url"])
emit("ENGINE_REF", m.get("engineRef", ""))
emit("SMALL_FILE", check_name(str(m["webSmallFile"]), "webSmallFile") if m.get("webSmallFile") else "")
emit("SMALL_BYTES", int(m.get("webSmallBytes", 0) or 0))
emit("SMALL_SHA", str(m.get("webSmallSha256", "")).lower())
emit("SMALL_URL", m.get("webSmallUrl", ""))
PY
)"

file_digest() {
  "$PY" - "$1" <<'PY'
import hashlib, pathlib, sys
data = pathlib.Path(sys.argv[1]).read_bytes()
print(len(data))
print(hashlib.sha256(data).hexdigest())
PY
}

fetch_one() {
  local label="$1" dir="$2" fname="$3" exp_bytes="$4" exp_sha="$5" url="$6"
  local dest="$dir/$fname"
  mkdir -p "$dir"

  verify_one() {
    local size got
    [[ -f "$dest" ]] || return 1
    size="$(file_digest "$dest" | sed -n '1p')"
    got="$(file_digest "$dest" | sed -n '2p')"
    if [[ "$size" != "$exp_bytes" ]]; then
      echo "ERROR: $dest size $size != expected $exp_bytes" >&2
      return 1
    fi
    if [[ "$got" != "$exp_sha" ]]; then
      echo "ERROR: $dest sha256 mismatch (got $got)" >&2
      return 1
    fi
  }

  if [[ -f "$dest" ]] && verify_one; then
    echo "==> $label OK ($fname, engineRef=$ENGINE_REF)"
    return 0
  fi

  echo "==> downloading $fname ($label, xiangqix-engine $ENGINE_REF)"
  rm -f "$dest" "${dest}.part"
  local tmp="${dest}.part"

  download_with_gh() {
    command -v gh >/dev/null 2>&1 || return 1
    [[ -n "$ENGINE_REF" ]] || return 1
    if [[ -n "${GH_TOKEN:-}" || -n "${GITHUB_TOKEN:-}" ]]; then
      GH_TOKEN="${GH_TOKEN:-$GITHUB_TOKEN}" gh release download "$ENGINE_REF" \
        --repo zpjio/xiangqix-engine --pattern "$fname" -D "$dir" --clobber
    else
      gh release download "$ENGINE_REF" \
        --repo zpjio/xiangqix-engine --pattern "$fname" -D "$dir" --clobber
    fi
  }

  if ! download_with_gh; then
    echo "==> gh download failed, trying $url" >&2
    curl -fL --retry 3 -o "$tmp" "$url"
    mv "$tmp" "$dest"
  fi

  if ! verify_one; then
    echo "ERROR: 未能取得 $fname。该 Release 是私有的，需要能读取 zpjio/xiangqix-engine 的 GH_TOKEN（CI 密钥 XIANGQIX_ENGINE_TOKEN）。" >&2
    return 1
  fi
  echo "==> saved $dest"
}

fetch_one "builtin net" "$OUT_DIR" "$FILE" "$BYTES" "$SHA" "$URL"
if [[ -n "$SMALL_FILE" ]]; then
  fetch_one "web small net" "$WEB_OUT_DIR" "$SMALL_FILE" "$SMALL_BYTES" "$SMALL_SHA" "$SMALL_URL"
fi
