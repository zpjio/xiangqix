#!/usr/bin/env bash
# L3 publish: GitHub Release -> OSS (versioned immutable paths) -> atomic version.json
# update -> publish the tauri-plugin-updater latest.json manifest to the OSS root.
#
# This is the LAST step of a release. The client polls https://xiangqix.com/version.json
# every 24h, so installer files MUST be uploaded and verified BEFORE the manifest
# points at them, otherwise users see "update available" with a 404 download.
# The updater's primary endpoint is https://xiangqix.com/latest.json, whose URLs point
# at GitHub Release assets; therefore latest.json is published only AFTER version.json,
# once the Release is known to be complete.
#
# OSS 账号沿用 WorkBuddy 里已连接的阿里云：从 Workbench CLI 的 active profile
# (~/.workbench/config.json) 读取 AccessKey；本机 ossutil 的默认 profile 是另一个账号，
# 看不到官网桶，所以这里显式传凭证。也可用 OSS_ACCESS_KEY_ID/SECRET 覆盖。
#
# Requires: gh (logged in), ossutil, workbench (已 config), python3, curl, sha256sum/shasum.
#
# Environment variables (all optional, defaults shown):
#   OSS_BUCKET          default: oss://xiangqix-website
#   OSS_ENDPOINT        default: oss-cn-beijing.aliyuncs.com
#   OSS_PUBLIC_BASE     default: https://www.xiangqix.com
#   VERSION_JSON_URL    default: https://xiangqix.com/version.json
#   LATEST_JSON_URL     default: https://xiangqix.com/latest.json (updater 主 endpoint 校验)
#   SKIP_UPDATER_MANIFEST=1  skip latest.json publish (仅用于重跑历史 Release)
#   WORKBENCH_PROFILE   optional Workbench profile name (default: active profile)
#   OSS_ACCESS_KEY_ID / OSS_ACCESS_KEY_SECRET   override Workbench credentials
#   RELEASE_TAG         e.g. v1.0.1 (default: latest release)
#   RELEASE_NOTES       中文发布说明（写入 version.json 的 notes，供客户端展示；留空则不显示）
#   CDN_PURGE_URL       optional: CDN refresh URL after upload
#   DRY_RUN=1           only print actions, do not upload
#
# Usage:
#   DRY_RUN=1 ./scripts/publish-release.sh       # preview
#   ./scripts/publish-release.sh                 # publish latest release
#   RELEASE_TAG=v1.0.1 ./scripts/publish-release.sh

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

OSS_BUCKET="${OSS_BUCKET:-oss://xiangqix-website}"
OSS_ENDPOINT="${OSS_ENDPOINT:-oss-cn-beijing.aliyuncs.com}"
OSS_PUBLIC_BASE="${OSS_PUBLIC_BASE:-https://www.xiangqix.com}"
VERSION_JSON_URL="${VERSION_JSON_URL:-https://xiangqix.com/version.json}"
LATEST_JSON_URL="${LATEST_JSON_URL:-https://xiangqix.com/latest.json}"
SKIP_UPDATER_MANIFEST="${SKIP_UPDATER_MANIFEST:-0}"
OSS_PUBLIC_BASE="${OSS_PUBLIC_BASE%/}"
WORKBENCH_PROFILE="${WORKBENCH_PROFILE:-}"
RELEASE_TAG="${RELEASE_TAG:-}"
DRY_RUN="${DRY_RUN:-0}"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

for cmd in gh ossutil curl python3; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "缺少命令: $cmd" >&2; exit 1; }
done

# 从 Workbench CLI（WorkBuddy 的阿里云连接）读取 AccessKey，不打印、不落盘。
load_workbench_credentials() {
  python3 - "$WORKBENCH_PROFILE" 2>/dev/null <<'PY'
import json, os, sys
path = os.path.expanduser("~/.workbench/config.json")
name = sys.argv[1] or None
try:
    cfg = json.load(open(path, encoding="utf-8"))
except Exception:
    sys.exit(0)
profiles = cfg.get("profiles") or {}
key = name or cfg.get("current") or "default"
p = profiles.get(key) if isinstance(profiles, dict) else None
if not p or not p.get("access_key_id") or not p.get("access_key_secret"):
    sys.exit(0)
print(p["access_key_id"])
print(p["access_key_secret"])
PY
}

AK="${OSS_ACCESS_KEY_ID:-}"
SK="${OSS_ACCESS_KEY_SECRET:-}"
if [[ -z "$AK" || -z "$SK" ]] && command -v workbench >/dev/null 2>&1; then
  WB_CRED_TEXT="$(load_workbench_credentials)"
  if [[ -n "$WB_CRED_TEXT" ]]; then
    WB_AK="$(printf '%s\n' "$WB_CRED_TEXT" | sed -n '1p')"
    WB_SK="$(printf '%s\n' "$WB_CRED_TEXT" | sed -n '2p')"
    AK="${AK:-$WB_AK}"
    SK="${SK:-$WB_SK}"
  fi
fi
if [[ -z "$AK" || -z "$SK" ]]; then
  echo "缺少 OSS 凭证：请保持 Workbench CLI 已配置（workbench config），或设置 OSS_ACCESS_KEY_ID / OSS_ACCESS_KEY_SECRET" >&2
  exit 1
fi

OSS_ARGS=(--endpoint "$OSS_ENDPOINT" --access-key-id "$AK" --access-key-secret "$SK")

oss() { ossutil "${OSS_ARGS[@]}" "$@"; }
run() {
  if [[ "$DRY_RUN" = "1" ]]; then
    echo "[dry-run] $*"
  else
    "$@"
  fi
}

if [[ -n "$RELEASE_TAG" ]]; then
  echo "==> 获取 Release $RELEASE_TAG"
else
  RELEASE_TAG="$(gh release view --json tagName -q .tagName)"
  echo "==> 使用最新 Release: $RELEASE_TAG"
fi

VERSION="${RELEASE_TAG#v}"
DIST="$WORK/dist"
mkdir -p "$DIST"
echo "==> 下载 Release 产物到临时目录"
gh release download "$RELEASE_TAG" --dir "$DIST" --clobber

sha_of() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    sha256sum "$1" | awk '{print $1}'
  fi
}

# 校验 SHA-256（Release 内含 SHA256SUMS-*.txt，逐项核对实际文件）。
# 注意：productName 为中文「象棋X」时，GitHub Release 产物的实际文件名被归一成
# 「X_...」（如 X_1.0.1_universal.dmg），而 SHA256SUMS 里仍写「象棋X_1.0.1_universal.dmg」，
# 且带 deb/ dmg/ appimage/ nsis/ 等子目录前缀。这里做归一化后再匹配：
#   1) 去目录前缀（basename）；2) 中文「象棋X」前缀归一为「X」。
echo "==> 校验产物 SHA-256"
for SUMS in "$DIST"/SHA256SUMS-*.txt; do
  [[ -f "$SUMS" ]] || continue
  while read -r expected name; do
    [[ -n "$expected" && -n "$name" ]] || continue
    base="$(basename "$name")"
    base="${base#象棋X}"
    base="X${base#X}"
    file="$DIST/$base"
    if [[ ! -f "$file" ]]; then
      # 兜底：按扩展名在 DIST 里找唯一同名（去前缀）文件
      ext="${base##*.}"
      match=()
      while IFS= read -r f; do match+=("$f"); done \
        < <(find "$DIST" -maxdepth 1 -name "*.${ext}" -print 2>/dev/null)
      if [[ ${#match[@]} -eq 1 ]]; then
        file="${match[0]}"
      else
        echo "校验失败：缺少 ${base}（SHA256SUMS 记录名 $(basename "$name")）" >&2
        exit 1
      fi
    fi
    actual="$(sha_of "$file")"
    if [[ "$actual" != "$expected" ]]; then
      echo "校验失败：$(basename "$file") 期望 ${expected}，实际 ${actual}" >&2
      exit 1
    fi
    echo "  OK $(basename "$file")"
  done < "$SUMS"
done

# 远端目标路径：版本化、不可变。切勿覆盖旧版本目录。
REMOTE_DIR="$OSS_BUCKET/dl/$VERSION"
echo "==> 上传安装包到 ${REMOTE_DIR}（版本化路径，不覆盖旧版）"

# macOS 自带 bash 3.2，无 mapfile / declare -A，用兼容写法收集文件。
DMG=(); EXE=(); APPIM=(); DEB=()
while IFS= read -r f; do DMG+=("$f"); done   < <(find "$DIST" -maxdepth 1 -name '*.dmg' -print)
while IFS= read -r f; do EXE+=("$f"); done   < <(find "$DIST" -maxdepth 1 -name '*.exe' -print)
while IFS= read -r f; do APPIM+=("$f"); done < <(find "$DIST" -maxdepth 1 -name '*.AppImage' -print)
while IFS= read -r f; do DEB+=("$f"); done   < <(find "$DIST" -maxdepth 1 -name '*.deb' -print)

MACOS_URL="" WINDOWS_URL="" LINUX_URL=""
MACOS_SHA="" WINDOWS_SHA="" LINUX_SHA=""
upload_one() {
  local src="$1" dst="$2"
  [[ -f "$src" ]] || return 0
  run oss cp -f "$src" "$REMOTE_DIR/$dst"
}

if [[ ${#DMG[@]} -gt 0 ]]; then
  DST="XiangqiX-$VERSION-universal.dmg"
  upload_one "${DMG[0]}" "$DST"
  MACOS_URL="$OSS_PUBLIC_BASE/dl/$VERSION/$DST"
  MACOS_SHA="$(sha_of "${DMG[0]}")"
fi
if [[ ${#EXE[@]} -gt 0 ]]; then
  DST="XiangqiX-$VERSION-setup.exe"
  upload_one "${EXE[0]}" "$DST"
  WINDOWS_URL="$OSS_PUBLIC_BASE/dl/$VERSION/$DST"
  WINDOWS_SHA="$(sha_of "${EXE[0]}")"
fi
if [[ ${#APPIM[@]} -gt 0 ]]; then
  DST="XiangqiX-$VERSION.AppImage"
  upload_one "${APPIM[0]}" "$DST"
  LINUX_URL="$OSS_PUBLIC_BASE/dl/$VERSION/$DST"
  LINUX_SHA="$(sha_of "${APPIM[0]}")"
fi
for deb in "${DEB[@]}"; do
  upload_one "$deb" "$(basename "$deb")"
done

# 所有包上传完成后，HEAD 校验可达性
echo "==> 校验安装包 URL 可达"
for url in "$MACOS_URL" "$WINDOWS_URL" "$LINUX_URL"; do
  [[ -n "$url" ]] || continue
  if [[ "$DRY_RUN" = "1" ]]; then echo "[dry-run] HEAD $url"; continue; fi
  code="$(curl -sS -o /dev/null -w '%{http_code}' -I "$url")"
  [[ "$code" = "200" ]] || { echo "URL 不可达($code): $url" >&2; exit 1; }
  echo "  OK $url"
done

# 原子更新 version.json：先下载旧清单，合并 platforms，写临时文件，上传覆盖。
# 保留远端备份 version.json.bak，便于回滚。
echo "==> 原子更新 version.json"
OLD="$WORK/version.old.json"
NEW="$WORK/version.new.json"
if [[ "$DRY_RUN" = "1" ]]; then
  echo "[dry-run] curl -o $OLD $VERSION_JSON_URL"
  printf '{"version":"%s","platforms":{},"sha256":{},"notes":""}\n' "$VERSION" > "$NEW"
else
  if ! curl -fsSL "$VERSION_JSON_URL" -o "$OLD"; then
    echo '{}' > "$OLD"
  elif ! python3 -c 'import json,sys; json.load(open(sys.argv[1], encoding="utf-8"))' "$OLD" 2>/dev/null; then
    echo "警告：$VERSION_JSON_URL 当前返回的不是 JSON（官网桶尚未放置 version.json），按空清单处理" >&2
    echo '{}' > "$OLD"
  fi
  # 发布说明面向中文用户，展示在客户端的更新横幅/弹窗里。
  # 优先用 RELEASE_NOTES 环境变量（人工撰写中文说明）；未提供时留空，
  # 绝不回退为 GitHub 自动生成的英文 Markdown changelog（会含 PR 标题等技术噪音）。
  RELEASE_NOTES="${RELEASE_NOTES:-}"
  if [[ -z "$RELEASE_NOTES" ]]; then
    echo "提示：未设置 RELEASE_NOTES，version.json 的 notes 将留空（客户端不显示说明）。" >&2
  fi
  VERSION="$VERSION" MACOS_URL="$MACOS_URL" WINDOWS_URL="$WINDOWS_URL" LINUX_URL="$LINUX_URL" \
  MACOS_SHA="$MACOS_SHA" WINDOWS_SHA="$WINDOWS_SHA" LINUX_SHA="$LINUX_SHA" \
  NOTES="$RELEASE_NOTES" OLD="$OLD" NEW="$NEW" python3 - <<'PY'
import json, os
old = json.load(open(os.environ["OLD"]))
platforms = old.get("platforms") or {}
sha256 = old.get("sha256") or {}
def setfield(target, k, v):
    if v:
        target[k] = v
setfield(platforms, "macos", os.environ["MACOS_URL"])
setfield(platforms, "windows", os.environ["WINDOWS_URL"])
setfield(platforms, "linux", os.environ["LINUX_URL"])
setfield(sha256, "macos", os.environ["MACOS_SHA"])
setfield(sha256, "windows", os.environ["WINDOWS_SHA"])
setfield(sha256, "linux", os.environ["LINUX_SHA"])
out = dict(old)
out["version"] = os.environ["VERSION"]
out["platforms"] = platforms
out["sha256"] = sha256
out["notes"] = os.environ.get("NOTES", "")[:500]
json.dump(out, open(os.environ["NEW"], "w"), ensure_ascii=False, indent=2)
print("新清单:", json.dumps(out, ensure_ascii=False))
PY
  # 备份必须来自「覆盖前的旧清单」：用已下载的 $OLD 直接回传，
  # 而不是 oss cp 远端 version.json（远端可能已存在 .bak，缺 -f 会卡交互提示导致备份未更新）。
  if [[ -s "$OLD" ]] && python3 -c 'import json,sys; json.load(open(sys.argv[1], encoding="utf-8"))' "$OLD" 2>/dev/null; then
    run oss cp -f --content-type application/json "$OLD" "$OSS_BUCKET/version.json.bak"
  fi
fi
run oss cp -f --content-type application/json --cache-control no-cache "$NEW" "$OSS_BUCKET/version.json"

# 发布 tauri-plugin-updater 的 latest.json 到 OSS 根。
# 该清单由 release.yml 的 publish job 生成并随 Release 一同上传，url 指向 GitHub
# Release 资产（含 .sig 签名），所以必须在 Release 完成后、最后一步发布。
# 客户端 tauri.conf.json 的主 endpoint 就是 https://xiangqix.com/latest.json，
# 若不上传，OSS 会把该路径 fallback 成官网 SPA 首页 HTML，updater 解析失败。
echo "==> 发布 updater latest.json 到 $OSS_BUCKET/latest.json"
LATEST="$DIST/latest.json"
if [[ "$SKIP_UPDATER_MANIFEST" = "1" ]]; then
  echo "  跳过（SKIP_UPDATER_MANIFEST=1）"
elif [[ ! -f "$LATEST" ]]; then
  echo "错误：Release $RELEASE_TAG 缺少 latest.json，一键更新将失效。" >&2
  echo "      该清单由 release.yml 生成；若为改造前的历史 Release，可设 SKIP_UPDATER_MANIFEST=1 重跑。" >&2
  exit 1
else
  # 校验内容：合法 JSON、版本与本次一致、四平台键齐全且每个都有 url + 非空 signature。
  VERSION="$VERSION" LATEST="$LATEST" python3 - <<'PY'
import json, os
p = os.environ["LATEST"]
try:
    m = json.load(open(p, encoding="utf-8"))
except Exception as e:
    raise SystemExit(f"错误：latest.json 不是合法 JSON：{e}")
version = os.environ["VERSION"]
if m.get("version") != version:
    raise SystemExit(f"错误：latest.json version={m.get('version')!r}，期望 {version!r}")
expected = {"darwin-aarch64", "darwin-x86_64", "windows-x86_64", "linux-x86_64"}
platforms = m.get("platforms") or {}
missing = expected - set(platforms)
if missing:
    raise SystemExit(f"错误：latest.json 缺少平台键：{sorted(missing)}")
for k in sorted(expected):
    entry = platforms[k]
    if not isinstance(entry, dict) or not entry.get("url") or not entry.get("signature"):
        raise SystemExit(f"错误：latest.json 平台 {k} 缺少 url 或 signature")
    if not str(entry["url"]).startswith("https://"):
        raise SystemExit(f"错误：latest.json 平台 {k} 的 url 非法：{entry['url']}")
print(f"  OK latest.json v{version}（{len(expected)} 平台，签名齐全）")
PY
  run oss cp -f --content-type application/json --cache-control no-cache "$LATEST" "$OSS_BUCKET/latest.json"
  if [[ "$DRY_RUN" = "1" ]]; then
    echo "[dry-run] GET ${LATEST_JSON_URL}（应为合法 JSON 且 version=${VERSION}）"
  else
    # xiangqix.com 会 301 到 www 域名，需 -L；且必须断言返回的是 JSON，避免 SPA fallback。
    if ! curl -fsSL "$LATEST_JSON_URL" -o "$WORK/latest.published.json"; then
      echo "错误：无法读取 $LATEST_JSON_URL" >&2
      exit 1
    fi
    VERSION="$VERSION" FILE="$WORK/latest.published.json" python3 - <<'PY'
import json, os
try:
    m = json.load(open(os.environ["FILE"], encoding="utf-8"))
except Exception as e:
    raise SystemExit(f"错误：线上 latest.json 返回的不是 JSON（可能被官网 SPA fallback 覆盖）：{e}")
if m.get("version") != os.environ["VERSION"]:
    raise SystemExit(f"错误：线上 latest.json version={m.get('version')!r}，期望 {os.environ['VERSION']!r}，可能存在 CDN 缓存")
print(f"  OK 线上 latest.json = v{m['version']}")
PY
  fi
fi

if [[ -n "${CDN_PURGE_URL:-}" && "$DRY_RUN" != "1" ]]; then
  echo "==> 刷新 CDN 缓存"
  curl -fsSL "$CDN_PURGE_URL" >/dev/null || echo "::warning::CDN 刷新失败，请手动处理"
fi

if [[ "$SKIP_UPDATER_MANIFEST" = "1" ]]; then
  echo "==> 发布完成：version.json 已指向 v${VERSION}（本次跳过 latest.json）"
else
  echo "==> 发布完成：version.json 已指向 v${VERSION}，latest.json 已发布（updater 可用）"
fi
echo "回滚 version.json：ossutil cp $OSS_BUCKET/version.json.bak 覆盖 $OSS_BUCKET/version.json"
echo "回滚 updater：把 $OSS_BUCKET/latest.json 换回上一版本的 latest.json（或删除以回退到 GitHub 备用 endpoint）"
