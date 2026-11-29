# 安装包（v1.0）

**内置** `xiangqix-engine` 与钉扎自训网 `xiangqix_v4_0.xqnn` 打进安装包（见 [licensing.md](licensing.md)）；**第三方**引擎与 `pikafish.nnue` 仍外置。发版前执行 `./scripts/fetch-engine-net.sh`（`dev-desktop.sh` / `build-desktop.sh` / CI 已自动调用）。

版本号与 `apps/desktop/package.json`、`src-tauri/tauri.conf.json` 对齐为 **1.0.0**。

## 一键脚本

```bash
./scripts/dev-desktop.sh     # 开发窗
./scripts/build-desktop.sh   # check link crates + vite；有 WebKit 时 tauri build
```

产物目录（tauri build 成功时）：

`apps/desktop/src-tauri/target/release/bundle/`

## 应用图标

品牌标为红底「象」（与标题栏一致），源图 `apps/desktop/app-icon-src/xq-logo-1024.png`。

| 平台 | 打包用图标 | 安装后出现位置 |
|------|------------|----------------|
| Windows | `icons/icon.ico` | 资源管理器 / 任务栏 / NSIS 安装包 |
| macOS | `icons/icon.icns` | Dock / Finder / `.app`·DMG |
| Linux | `icons/icon.png` 等 PNG | `.desktop` / 启动器 / `.deb`·AppImage |

重新生成全套尺寸：

```bash
cd apps/desktop && npx tauri icon app-icon-src/xq-logo-1024.png -o src-tauri/icons
```

运行时窗口图标由 `src-tauri/src/lib.rs` 的 `set_icon(icon.png)` 再设一遍，避免仅依赖 shell 缓存。

## Linux

| 产物 | 说明 |
|------|------|
| `.deb` / AppImage | `tauri.conf` bundle targets：`deb` + `appimage` |
| 二进制 | `target/release/` 下主程序 |
| 图形栈兼容 | 启动时若检测到 Wayland 或 NVIDIA 专有驱动且未显式覆盖，自动设置 `WEBKIT_DISABLE_DMABUF_RENDERER=1` 避免 WebKitGTK DMABUF 白屏/崩溃；如需强制开启可设置 `XIANGQIX_FORCE_DMABUF=1` |

CI：`desktop-tauri` job 在 Ubuntu 安装 WebKit/GTK 后执行 `npm run tauri build`。
（若使用 GitHub Actions 三端矩阵，见 `.github/workflows/ci.yml` 的 `desktop-tauri`、`desktop-windows`、`desktop-macos`；本机发版可执行 `./scripts/build-desktop.sh`。）

## Windows

- Runner / 本机：`npm run tauri build` → NSIS（`bundle.targets` 含 `nsis`；中文/英文可选向导，免 WiX；`xq_link_capture` / `xq_link_input` 按 `cfg(windows)` 自动启用原生截屏与输入驱动）
- `msi` 已移出默认 targets：非主渠道，且需要本机安装 WiX Toolset v3

## macOS

- CI `desktop-macos` / 本机：`npm run tauri build` → `.app` / DMG（`bundle.targets` 含 `app`、`dmg`）；签名与公证可在 CI 中配置 `APPLE_CERTIFICATE` / `APPLE_ID` 等 Secrets。

## Release 清单

见 [v1-release.md](v1-release.md)。

## 应用更新清单（轻量检查）

桌面端每 24 小时自动静默检查更新（含启动检查及长期驻留/休眠唤醒跨天检查，发现新版本并缓存结果），亦可在 **顶部 `?` 帮助与用户手册 → 关于与更新** 或 **设置 → 关于** 手动点击 **检查更新**（GET 远程 JSON；默认地址 `https://xiangqix.com/version.json`，与 `apps/desktop/src/productLinks.ts` / `src-tauri/src/app_update.rs` 同步，桌面端亦支持通过环境变量 `XIANGQIX_UPDATE_MANIFEST_URL` 覆盖为自定义 `https://` 清单地址）。

约定字段：

```json
{
  "version": "1.0.1",
  "downloadUrl": "https://xiangqix.com",
  "platforms": {
    "macos": "https://xiangqix.com/dl/XiangqiX-1.0.1.dmg",
    "windows": "https://xiangqix.com/dl/XiangqiX-1.0.1-setup.exe",
    "linux": "https://xiangqix.com/dl/XiangqiX-1.0.1.AppImage"
  },
  "notes": ""
}
```

- `version`：最新 semver；高于本机则触发顶部横幅与关于页下载提示
- `platforms.<os>` / `downloadUrl`：可选 `https://` 下载地址（按 `platforms.<当前系统>` → `downloadUrl` → 默认 `DOWNLOAD_URL` `https://xiangqix.com` 顺序回退；非 `https://` 地址会被忽略）
- `notes`：可选短说明

官网与默认下载页常量均已指向 `https://xiangqix.com`；客服通道 `SUPPORT_URL` 仍留空占位。
