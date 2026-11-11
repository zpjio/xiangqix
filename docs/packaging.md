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

## Linux

| 产物 | 说明 |
|------|------|
| `.deb` / AppImage | `tauri.conf` bundle targets：`deb` + `appimage` |
| 二进制 | `target/release/` 下主程序 |

CI：`desktop-tauri` job 在 Ubuntu 安装 WebKit/GTK 后执行 `npm run tauri build`。

## Windows

- Runner / 本机：`npm run tauri build` → NSIS（`bundle.targets` 含 `nsis`）
- 连线实验：`cargo build -p xq_connect_win --release --features win32-capture`（非正式 v1.0 功能）

## macOS

- 本机或 Apple runner 构建；公证另议。v1.0 以 Windows + Linux 为主渠道。

## 移动

- 非 v1.0 发布物；`flutter build` 仅预览。

## Release 清单

见 [v1-release.md](v1-release.md)。
