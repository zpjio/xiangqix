#!/usr/bin/env bash
# L3 publish: GitHub Release -> OSS (versioned immutable paths) -> atomic version.json
# update -> publish the tauri-plugin-updater latest.json manifest to the OSS root.
#
# This is the LAST step of a release. The client polls
# https://api.xiangqix.com/v1/download/version.json every 24h, so installer files
# MUST be uploaded and verified BEFORE the manifest points at them, otherwise users
# see "update available" with a 404 download.
# ALL client downloads go through the xiangqix-server internal proxy
# (https://api.xiangqix.com/v1/download/<key> -> OSS internal endpoint, or CDN
# 302 in cdn mode): version.json (manual installer) and latest.json (updater
# bundle) both point at $INTERNAL_DOWNLOAD_BASE/dl/<version>/ — never at a public
# OSS hostname (www.xiangqix.com / xiangqix.com / dl.xiangqix.com / *.aliyuncs.com).
# latest.json is published last, once the Release is known to be complete and
# every bundle is uploaded and verified. Signatures are bound to file BYTES, not
# URLs, so serving the same bytes from OSS keeps the minisign signature valid.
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
#   INTERNAL_DOWNLOAD_BASE default: https://api.xiangqix.com/v1/download
#                        内网代理下载 base（写入 version.json 的 internalDownloadBase，
#                        同时作为 version.json / latest.json 中所有下载 URL 的前缀）。
#                        禁止指向 OSS 公网域名（www.xiangqix.com / dl.xiangqix.com 等）。
#   VERSION_JSON_URL    default: $INTERNAL_DOWNLOAD_BASE/version.json
#   LATEST_JSON_URL     default: $INTERNAL_DOWNLOAD_BASE/latest.json (updater 主 endpoint 校验)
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
SKIP_UPDATER_MANIFEST="${SKIP_UPDATER_MANIFEST:-0}"
# 所有客户端下载统一走 xiangqix-server 内网代理 / CDN，禁止直连 OSS 公网。
INTERNAL_DOWNLOAD_BASE="${INTERNAL_DOWNLOAD_BASE:-https://api.xiangqix.com/v1/download}"
INTERNAL_DOWNLOAD_BASE="${INTERNAL_DOWNLOAD_BASE%/}"
case "$INTERNAL_DOWNLOAD_BASE" in
  https://www.xiangqix.com|https://www.xiangqix.com/*|https://xiangqix.com|https://xiangqix.com/*|https://dl.xiangqix.com|https://dl.xiangqix.com/*|https://*.aliyuncs.com|https://*.aliyuncs.com/*)
    echo "错误：INTERNAL_DOWNLOAD_BASE 禁止指向 OSS 公网直连地址：$INTERNAL_DOWNLOAD_BASE" >&2
    exit 1
    ;;
  https://*)
    ;;
  *)
    echo "错误：INTERNAL_DOWNLOAD_BASE 必须是 https:// 地址：$INTERNAL_DOWNLOAD_BASE" >&2
    exit 1
    ;;
esac
VERSION_JSON_URL="${VERSION_JSON_URL:-$INTERNAL_DOWNLOAD_BASE/version.json}"
LATEST_JSON_URL="${LATEST_JSON_URL:-$INTERNAL_DOWNLOAD_BASE/latest.json}"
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
DMG=(); EXE=(); APPIM=(); DEB=(); TARGZ=()
while IFS= read -r f; do DMG+=("$f"); done   < <(find "$DIST" -maxdepth 1 -name '*.dmg' -print)
while IFS= read -r f; do EXE+=("$f"); done   < <(find "$DIST" -maxdepth 1 -name '*.exe' -print)
while IFS= read -r f; do APPIM+=("$f"); done < <(find "$DIST" -maxdepth 1 -name '*.AppImage' -print)
while IFS= read -r f; do DEB+=("$f"); done   < <(find "$DIST" -maxdepth 1 -name '*.deb' -print)
# updater-only bundle：macOS 的 .app.tar.gz（与 .dmg 内容不同，签名也不同）
while IFS= read -r f; do TARGZ+=("$f"); done < <(find "$DIST" -maxdepth 1 -name '*.app.tar.gz' -print)

MACOS_URL="" WINDOWS_URL="" LINUX_URL=""
MACOS_SHA="" WINDOWS_SHA="" LINUX_SHA=""
MACOS_KEY="" WINDOWS_KEY="" LINUX_KEY=""
UPDATER_MACOS_URL="" UPDATER_WINDOWS_URL="" UPDATER_LINUX_URL=""
upload_one() {
  local src="$1" dst="$2"
  [[ -f "$src" ]] || return 0
  run oss cp -f "$src" "$REMOTE_DIR/$dst"
}

if [[ ${#DMG[@]} -gt 0 ]]; then
  DST="XiangqiX-$VERSION-universal.dmg"
  upload_one "${DMG[0]}" "$DST"
  MACOS_URL="$INTERNAL_DOWNLOAD_BASE/dl/$VERSION/$DST"
  MACOS_KEY="dl/$VERSION/$DST"
  MACOS_SHA="$(sha_of "${DMG[0]}")"
fi
if [[ ${#EXE[@]} -gt 0 ]]; then
  DST="XiangqiX-$VERSION-setup.exe"
  upload_one "${EXE[0]}" "$DST"
  WINDOWS_URL="$INTERNAL_DOWNLOAD_BASE/dl/$VERSION/$DST"
  WINDOWS_KEY="dl/$VERSION/$DST"
  WINDOWS_SHA="$(sha_of "${EXE[0]}")"
fi
if [[ ${#APPIM[@]} -gt 0 ]]; then
  DST="XiangqiX-$VERSION.AppImage"
  upload_one "${APPIM[0]}" "$DST"
  LINUX_URL="$INTERNAL_DOWNLOAD_BASE/dl/$VERSION/$DST"
  LINUX_KEY="dl/$VERSION/$DST"
  LINUX_SHA="$(sha_of "${APPIM[0]}")"
fi
for deb in "${DEB[@]}"; do
  upload_one "$deb" "$(basename "$deb")"
done

# updater bundle 必须与 latest.json 的 URL 一一对应：
#   macOS 用 X.app.tar.gz（独立 bundle，与 .dmg 字节不同）；
#   Windows/Linux 复用已上传的安装包（字节相同，签名有效）。
# 若某平台缺失对应 bundle，一键更新会 404，故 fail-fast。
if [[ ${#TARGZ[@]} -gt 0 ]]; then
  DST="X.app.tar.gz"
  upload_one "${TARGZ[0]}" "$DST"
  UPDATER_MACOS_URL="$INTERNAL_DOWNLOAD_BASE/dl/$VERSION/$DST"
else
  echo "错误：Release 缺少 macOS updater bundle（*.app.tar.gz），一键更新会失效。" >&2
  exit 1
fi
if [[ -n "$WINDOWS_URL" ]]; then UPDATER_WINDOWS_URL="$WINDOWS_URL"; fi
if [[ -n "$LINUX_URL" ]]; then UPDATER_LINUX_URL="$LINUX_URL"; fi

# 经内网代理校验下载可达性（禁止直连 OSS 公网）。
# 服务端可能处于 CDN 模式：代理返回 302 跳转到带签名的 cdn.xiangqix.com URL。
# 302 即表示代理已确认 OSS 对象存在并签发了有效跳转，视为可达；不跟随到 CDN 域名，
# 避免本机网络环境对该域名的 TLS 差异影响发版校验。直连模式返回 200/206。
# 503 = 服务端未配置 OSS；404 = bucket/key 不一致；400 = key 未过白名单 — 都要 fail-fast。
probe_url_code() {
  curl -sS -o /dev/null -w '%{http_code}' -I --max-time 60 "$1"
}
url_reachable() {
  case "$1" in 200|206|302) return 0 ;; *) return 1 ;; esac
}
echo "==> 校验内网代理下载 URL 可达"
for url in "$MACOS_URL" "$WINDOWS_URL" "$LINUX_URL" "$UPDATER_MACOS_URL"; do
  [[ -n "$url" ]] || continue
  case "$url" in
    https://www.xiangqix.com*|https://xiangqix.com*|https://dl.xiangqix.com*|https://*.aliyuncs.com*)
      echo "错误：检测到 OSS 公网直连 URL，已中止：$url" >&2
      exit 1
      ;;
  esac
  if [[ "$DRY_RUN" = "1" ]]; then echo "[dry-run] HEAD $url"; continue; fi
  code="$(probe_url_code "$url")"
  url_reachable "$code" || { echo "代理 URL 不可达(${code}): ${url}（检查 xiangqix-server OSS 内网配置 / CDN 模式）" >&2; exit 1; }
  echo "  OK $url (HTTP ${code})"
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
  MACOS_KEY="$MACOS_KEY" WINDOWS_KEY="$WINDOWS_KEY" LINUX_KEY="$LINUX_KEY" \
  INTERNAL_DOWNLOAD_BASE="$INTERNAL_DOWNLOAD_BASE" \
  NOTES="$RELEASE_NOTES" OLD="$OLD" NEW="$NEW" python3 - <<'PY'
import json, os
from urllib.parse import urlparse

old = json.load(open(os.environ["OLD"]))
platforms = old.get("platforms") or {}
sha256 = old.get("sha256") or {}
base = os.environ["INTERNAL_DOWNLOAD_BASE"].strip().rstrip("/")
PROXYABLE = ("dl/", "assets/", "models/", "xqnn/")

def is_oss_host(host):
    host = (host or "").lower()
    return (
        host in ("xiangqix.com", "www.xiangqix.com", "dl.xiangqix.com")
        or host == "aliyuncs.com"
        or (host.endswith(".aliyuncs.com") and (host.startswith("oss-") or ".oss-" in host))
    )

def normalize_url(value):
    if not isinstance(value, str):
        return value
    parsed = urlparse(value.strip())
    if parsed.scheme != "https" or not is_oss_host(parsed.hostname):
        return value
    key = parsed.path.lstrip("/")
    if any(key.startswith(prefix) for prefix in PROXYABLE) or key in ("version.json", "latest.json"):
        return f"{base}/{key}"
    return value

def setfield(target, k, v):
    if v:
        target[k] = v

for platform in list(platforms.keys()):
    platforms[platform] = normalize_url(platforms[platform])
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
if "downloadUrl" in out:
    out["downloadUrl"] = normalize_url(out["downloadUrl"])
# 内网代理下载：客户端统一经 xiangqix-server /v1/download/<key> 从 OSS 内网转发，
# 禁止在清单里写入任何 OSS 公网直链。
object_keys = old.get("objectKeys") or {}
setfield(object_keys, "macos", os.environ["MACOS_KEY"])
setfield(object_keys, "windows", os.environ["WINDOWS_KEY"])
setfield(object_keys, "linux", os.environ["LINUX_KEY"])
out["internalDownloadBase"] = base
out["objectKeys"] = object_keys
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
# 该清单由 release.yml 生成并随 Release 一同上传，含 .sig 签名。这里强制把各平台
# url 改写为内网代理地址（即使 CI 生成的仍是旧 GitHub/OSS URL 也能纠正）；签名绑定
# 文件字节而非 URL，OSS 上放的是同字节文件，故签名仍有效。必须在 Release 完成后、
# 所有 bundle 上传并校验后，最后一步发布。客户端主 endpoint 就是本文件。
echo "==> 发布 updater latest.json 到 $OSS_BUCKET/latest.json（URL 统一指向内网代理）"
LATEST="$DIST/latest.json"
LATEST_OSS="$WORK/latest.oss.json"
if [[ "$SKIP_UPDATER_MANIFEST" = "1" ]]; then
  echo "  跳过（SKIP_UPDATER_MANIFEST=1）"
elif [[ ! -f "$LATEST" ]]; then
  echo "错误：Release $RELEASE_TAG 缺少 latest.json，一键更新将失效。" >&2
  echo "      该清单由 release.yml 生成；若为改造前的历史 Release，可设 SKIP_UPDATER_MANIFEST=1 重跑。" >&2
  exit 1
else
  # 校验内容 + 改写 URL：合法 JSON、版本一致、四平台键齐全且每个都有非空 signature，
  # 然后把 url 指向刚上传的内网代理文件，signature 原样保留。
  VERSION="$VERSION" LATEST="$LATEST" LATEST_OSS="$LATEST_OSS" \
  U_MACOS="${UPDATER_MACOS_URL}" U_WINDOWS="${UPDATER_WINDOWS_URL}" U_LINUX="${UPDATER_LINUX_URL}" \
  PROXY_BASE="${INTERNAL_DOWNLOAD_BASE}/dl/${VERSION}" python3 - <<'PY'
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
targets = {
    "darwin-aarch64": os.environ["U_MACOS"],
    "darwin-x86_64": os.environ["U_MACOS"],
    "windows-x86_64": os.environ["U_WINDOWS"],
    "linux-x86_64": os.environ["U_LINUX"],
}
base = os.environ["PROXY_BASE"]
for k in sorted(expected):
    entry = platforms[k]
    if not isinstance(entry, dict) or not entry.get("signature"):
        raise SystemExit(f"错误：latest.json 平台 {k} 缺少 signature")
    url = targets[k]
    if not url or not url.startswith(base + "/"):
        raise SystemExit(f"错误：平台 {k} 无对应内网代理 bundle URL（期望前缀 {base}/）")
    entry["url"] = url  # signature 绑定文件字节，URL 改变的字节远端一致，签名仍有效
json.dump(m, open(os.environ["LATEST_OSS"], "w", encoding="utf-8"), ensure_ascii=False, indent=2)
open(os.environ["LATEST_OSS"], "a", encoding="utf-8").write("\n")
print(f"  OK latest.json v{version}（{len(expected)} 平台，签名齐全，URL 已指向内网代理）")
for k in sorted(expected):
    print(f"    {k}: {platforms[k]['url']}")
PY
  run oss cp -f --content-type application/json --cache-control no-cache "$LATEST_OSS" "$OSS_BUCKET/latest.json"
  # 改写后的所有 updater URL 必须经代理真实可达。
  echo "==> 校验 updater bundle 代理 URL 可达"
  for url in "$UPDATER_MACOS_URL" "$UPDATER_WINDOWS_URL" "$UPDATER_LINUX_URL"; do
    [[ -n "$url" ]] || continue
    if [[ "$DRY_RUN" = "1" ]]; then echo "[dry-run] HEAD $url"; continue; fi
    code="$(probe_url_code "$url")"
    url_reachable "$code" || { echo "updater URL 不可达($code): $url" >&2; exit 1; }
    echo "  OK $url (HTTP ${code})"
  done
  if [[ "$DRY_RUN" = "1" ]]; then
    echo "[dry-run] GET ${LATEST_JSON_URL}（应为合法 JSON 且 version=${VERSION}）"
  else
    # 经内网代理读取线上 latest.json，且必须断言返回的是 JSON，避免 HTML fallback。
    if ! curl -fsSL "$LATEST_JSON_URL" -o "$WORK/latest.published.json"; then
      echo "错误：无法读取 $LATEST_JSON_URL" >&2
      exit 1
    fi
    VERSION="$VERSION" FILE="$WORK/latest.published.json" PROXY_BASE="$INTERNAL_DOWNLOAD_BASE" python3 - <<'PY'
import json, os
try:
    m = json.load(open(os.environ["FILE"], encoding="utf-8"))
except Exception as e:
    raise SystemExit(f"错误：线上 latest.json 返回的不是 JSON（可能被官网 SPA fallback 覆盖）：{e}")
if m.get("version") != os.environ["VERSION"]:
    raise SystemExit(f"错误：线上 latest.json version={m.get('version')!r}，期望 {os.environ['VERSION']!r}，可能存在 CDN 缓存")
proxy_base = os.environ["PROXY_BASE"].rstrip("/")
for k, e in (m.get("platforms") or {}).items():
    url = str(e.get("url", ""))
    if not url.startswith(proxy_base + "/dl/"):
        raise SystemExit(f"错误：线上 latest.json 平台 {k} 的 url 未走内网代理：{url}")
    if "www.xiangqix.com" in url or "dl.xiangqix.com" in url or ".aliyuncs.com" in url:
        raise SystemExit(f"错误：线上 latest.json 平台 {k} 仍指向 OSS 公网：{url}")
print(f"  OK 线上 latest.json = v{m['version']}（全部 URL 走内网代理）")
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
echo "回滚 updater：把 $OSS_BUCKET/latest.json 换回上一版本的 latest.json（上一版本 bundle 仍在 dl/<旧版本>/ 下）"
