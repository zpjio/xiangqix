# 安装包（v1.0）

引擎与 NNUE **外置**，不打进安装包；见 [licensing.md](licensing.md) / [user-guide.md](user-guide.md)。

版本号与 `apps/desktop/package.json`、`src-tauri/tauri.conf.json` 对齐为 **1.0.0**。

## 一键脚本

```bash
./scripts/dev-desktop.sh     # 开发窗
./scripts/build-desktop.sh   # xq-connect release + vite；有 WebKit 时 tauri build
```

产物目录（tauri build 成功时）：

`apps/desktop/src-tauri/target/release/bundle/`

## 应用图标

品牌标为红底「象」（与标题栏一致），源图 `apps/desktop/app-icon-src/xq-logo-1024.png`。

| 平台 | 打包用图标 | 安装后出现位置 |
|------|------------|----------------|
| Windows | `icons/icon.ico` | 资源管理器 / 任务栏 / NSIS·MSI 安装包 |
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

CI：`desktop-tauri` job 在 Ubuntu 安装 WebKit/GTK 后执行 `npm run tauri build`。
（当前仓库 GitHub Actions 已停用，实际发版以本机 `./scripts/build-desktop.sh` 为准。）

## Windows

- Runner / 本机：`npm run tauri build` → NSIS（`bundle.targets` 含 `nsis`；中文/英文可选向导，免 WiX）
- `msi` 已移出默认 targets：非主渠道，且需要本机安装 WiX Toolset v3
- 连线实验：`cargo build -p xq_connect_win --release --features win32-capture`（非正式 v1.0 功能）

## macOS

- 本机或 Apple runner：`npm run tauri build` → `.app` / DMG（`bundle.targets` 含 `app`、`dmg`）；公证另议。

## 移动

- 非 v1.0 发布物；`flutter build` 仅预览。

## Release 清单

见 [v1-release.md](v1-release.md)。

## 应用更新清单（轻量检查）

桌面端 **配置 → 关于 → 检查更新** 会 GET 远程 JSON（常量 `UPDATE_MANIFEST_URL`，与 `apps/desktop/src/productLinks.ts` / `src-tauri/src/app_update.rs` 同步；发版前填入）。

约定字段：

```json
{
  "version": "1.0.1",
  "downloadUrl": "",
  "notes": ""
}
```

- `version`：最新 semver；高于本机则提示有更新
- `downloadUrl`：可选；非空时覆盖本地 `DOWNLOAD_URL`；皆空则只提示、不跳转
- `notes`：可选短说明

官网 / 客服 / 默认下载页同在上述常量文件中占位，后期补齐即可。
