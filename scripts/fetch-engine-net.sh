#!/usr/bin/env bash
# Fetch pinned builtin engine assets (.xqnn / .xqbook / .xqtb shards). Never commit binaries.
# The xiangqix-engine release is private: local `gh` auth, or GH_TOKEN with
# contents:read on zpjio/xiangqix-engine (CI secret XIANGQIX_ENGINE_TOKEN).
set -euo pipefail

CLEANUP_DIRS=()
cleanup_tmpdirs() {
  for d in "${CLEANUP_DIRS[@]:-}"; do
    if [[ -n "$d" && -d "$d" ]]; then
      rm -rf "$d"
    fi
  done
  return 0
}
trap cleanup_tmpdirs EXIT

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MANIFEST="$ROOT/apps/desktop/src-tauri/engine-net.json"
OUT_DIR="$ROOT/apps/desktop/src-tauri/resources/nets"
WEB_OUT_DIR="$ROOT/apps/desktop/public/nets"
BOOK_OUT_DIR="$ROOT/apps/desktop/src-tauri/resources/books"
TB_OUT_DIR="$ROOT/apps/desktop/src-tauri/resources/tablebase"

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

def check_name(file: str, key: str, suffixes: tuple[str, ...]) -> str:
    if (
        not any(file.endswith(s) for s in suffixes)
        or ".." in file
        or any(c not in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789._-" for c in file)
    ):
        raise SystemExit(f"ERROR: illegal {key} file name: {file}")
    return file

def emit(key, value):
    print(f"{key}={shlex.quote(str(value))}")

emit("FILE", check_name(str(m["file"]), "file", (".xqnn", ".xqpack")))
emit("BYTES", int(m["bytes"]))
emit("SHA", str(m["sha256"]).lower())
emit("URL", m["url"])
emit("ENGINE_REF", m.get("engineRef", ""))
emit("SMALL_FILE", check_name(str(m["webSmallFile"]), "webSmallFile", (".xqnn", ".xqpack")) if m.get("webSmallFile") else "")
emit("SMALL_BYTES", int(m.get("webSmallBytes", 0) or 0))
emit("SMALL_SHA", str(m.get("webSmallSha256", "")).lower())
emit("SMALL_URL", m.get("webSmallUrl", ""))
emit("BOOK_FILE", check_name(str(m["bookFile"]), "bookFile", (".xqbook", ".xqpack")) if m.get("bookFile") else "")
emit("BOOK_BYTES", int(m.get("bookBytes", 0) or 0))
emit("BOOK_SHA", str(m.get("bookSha256", "")).lower())
emit("BOOK_URL", m.get("bookUrl", ""))
emit("TB_PACK_FILE", check_name(str(m["tablebasePackFile"]), "tablebasePackFile", (".xqpack",)) if m.get("tablebasePackFile") else "")
emit("TB_PACK_BYTES", int(m.get("tablebasePackBytes", 0) or 0))
emit("TB_PACK_SHA", str(m.get("tablebasePackSha256", "")).lower())
emit("TB_PACK_URL", m.get("tablebasePackUrl", ""))
emit("TB_ARCHIVE", check_name(str(m["tablebaseArchive"]), "tablebaseArchive", (".tar.zst",)) if m.get("tablebaseArchive") else "")
emit("TB_BYTES", int(m.get("tablebaseBytes", 0) or 0))
emit("TB_SHA", str(m.get("tablebaseSha256", "")).lower())
emit("TB_URL", m.get("tablebaseUrl", ""))
emit("TB_SHARDS", int(m.get("tablebaseUniqueShards", 0) or 0))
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
    case "$url" in
      https://www.xiangqix.com/*|https://xiangqix.com/*|https://dl.xiangqix.com/*|https://*.aliyuncs.com/*)
        echo "ERROR: 拒绝直连 OSS 公网地址下载 $fname：$url（请改用 https://api.xiangqix.com/v1/download/ 代理或 GitHub Release）" >&2
        return 1
        ;;
    esac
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

fetch_tablebase() {
  local dir="$1" archive="$2" exp_bytes="$3" exp_sha="$4" url="$5" exp_shards="$6"
  mkdir -p "$dir"
  if [[ "${XIANGQIX_SKIP_TB:-0}" == "1" ]]; then
    echo "==> tablebase skipped (XIANGQIX_SKIP_TB=1)"
    return 0
  fi
  local marker="$dir/.tb-manifest.sha256"
  local expected_marker="${exp_sha} ${exp_shards}"
  if [[ -f "$marker" && "$exp_shards" -gt 0 ]]; then
    local existing_marker existing_count
    existing_marker="$(tr -d '\r\n' < "$marker" || true)"
    existing_count="$("$PY" - "$dir" <<'PY'
import pathlib, sys
print(sum(1 for p in pathlib.Path(sys.argv[1]).glob("*.xqtb") if p.is_file()))
PY
)"
    if [[ "$existing_marker" == "$expected_marker" && "$existing_count" == "$exp_shards" ]]; then
      echo "==> builtin tablebase OK (${existing_count} shards, engineRef=$ENGINE_REF)"
      return 0
    fi
  fi

  local tmpdir
  tmpdir="$(mktemp -d)"
  CLEANUP_DIRS+=("$tmpdir")

  fetch_one "builtin tablebase archive" "$tmpdir" "$archive" "$exp_bytes" "$exp_sha" "$url"
  local archive_path="$tmpdir/$archive"
  local extract_dir="$tmpdir/extracted"
  mkdir -p "$extract_dir"

  if ! tar --zstd -xf "$archive_path" -C "$extract_dir" 2>/dev/null; then
    rm -rf "$extract_dir"
    mkdir -p "$extract_dir"
    if [[ -x "/c/Windows/System32/tar.exe" ]] && /c/Windows/System32/tar.exe --zstd -xf "$archive_path" -C "$extract_dir" 2>/dev/null; then
      :
    elif command -v zstd >/dev/null 2>&1; then
      rm -rf "$extract_dir"
      mkdir -p "$extract_dir"
      zstd -dc "$archive_path" | tar -xf - -C "$extract_dir"
    else
      echo "ERROR: failed to extract $archive (install zstd or tar with zstd support)" >&2
      return 1
    fi
  fi

  "$PY" - "$extract_dir" "$dir" "$exp_shards" <<'PY'
import hashlib, pathlib, shutil, sys

src_root = pathlib.Path(sys.argv[1])
dst_dir = pathlib.Path(sys.argv[2])
exp_shards = int(sys.argv[3])

shards = sorted(
    (p for p in src_root.rglob("*.xqtb") if p.is_file()),
    key=lambda p: p.name,
)
if not shards:
    raise SystemExit("ERROR: extracted tablebase archive contained zero .xqtb files")

for old in dst_dir.glob("*.xqtb"):
    old.unlink()

seen_hashes: dict[str, str] = {}
written_names: set[str] = set()
written = 0
for p in shards:
    digest = hashlib.sha256(p.read_bytes()).hexdigest()
    if digest in seen_hashes:
        continue
    if p.name in written_names:
        raise SystemExit(f"ERROR: duplicate .xqtb filename with distinct content: {p.name}")
    seen_hashes[digest] = p.name
    written_names.add(p.name)
    shutil.copy2(p, dst_dir / p.name)
    written += 1

if exp_shards > 0 and written != exp_shards:
    raise SystemExit(f"ERROR: expected {exp_shards} unique .xqtb shards, got {written}")
print(f"==> staged {written} unique .xqtb shards into {dst_dir}")
PY

  printf '%s\n' "$expected_marker" > "$marker"
}

fetch_one "builtin net" "$OUT_DIR" "$FILE" "$BYTES" "$SHA" "$URL"
if [[ -n "$SMALL_FILE" ]]; then
  if [[ "${XIANGQIX_FETCH_WEB_NET:-0}" == "1" ]]; then
    fetch_one "web small net" "$WEB_OUT_DIR" "$SMALL_FILE" "$SMALL_BYTES" "$SMALL_SHA" "$SMALL_URL"
  else
    rm -f "$WEB_OUT_DIR/$SMALL_FILE"
    echo "==> web small net skipped for desktop build (set XIANGQIX_FETCH_WEB_NET=1 to fetch)"
  fi
fi
if [[ -n "$BOOK_FILE" ]]; then
  fetch_one "builtin book" "$BOOK_OUT_DIR" "$BOOK_FILE" "$BOOK_BYTES" "$BOOK_SHA" "$BOOK_URL"
fi
if [[ "${XIANGQIX_BUNDLE_TB:-0}" == "1" && "${XIANGQIX_SKIP_TB:-0}" != "1" ]]; then
  if [[ -n "$TB_PACK_FILE" ]]; then
    fetch_one "builtin tablebase pack" "$TB_OUT_DIR" "$TB_PACK_FILE" "$TB_PACK_BYTES" "$TB_PACK_SHA" "$TB_PACK_URL"
  elif [[ -n "$TB_ARCHIVE" ]]; then
    fetch_tablebase "$TB_OUT_DIR" "$TB_ARCHIVE" "$TB_BYTES" "$TB_SHA" "$TB_URL" "$TB_SHARDS"
  fi
else
  if [[ -n "$TB_PACK_FILE" ]]; then
    rm -f "$TB_OUT_DIR/$TB_PACK_FILE"
  fi
  echo "==> builtin tablebase skipped (downloaded & verified in background on app startup; set XIANGQIX_BUNDLE_TB=1 to bundle offline)"
fi
