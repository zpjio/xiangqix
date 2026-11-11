# 安装包草案（P4 Wave C）

引擎与 NNUE **外置下载**，不打进安装包；遵守 GPLv3 offer，见 [licensing.md](licensing.md)。

## Linux（本机 / CI runner）

```bash
# 一键开发窗
./scripts/dev-desktop.sh

# 发布冒烟（xq-connect release + vite build；有 WebKit 时再 tauri build）
./scripts/build-desktop.sh
```

Tauri 2 在 Linux 上可产出：

| 产物 | 说明 |
|------|------|
| `.deb` | `bundle` 开启 deb 时 |
| AppImage | 需系统依赖齐全（WebKitGTK 等） |
| 二进制 | `src-tauri/target/release/xiangqix-desktop`（名以 `tauri.conf` productName 为准） |

引擎：用户设置 `XIANGQIX_ENGINE`，或把 Pikafish + `pikafish.nnue` 放到 `engines/`（gitignore）。

## Windows

- 在 Windows runner / 本机：`npm run tauri build` → MSI / NSIS（按 `tauri.conf.json` bundle）
- 连线：`cargo build -p xq_connect_win --release --features win32-capture` → `xq-connect.exe`
- 交叉说明：Linux 主机不默认交叉编 Win；用 Windows runner 或本机 MSVC

## macOS

- Apple runner / 本机：`npm run tauri build` → `.app` / `.dmg`
- 公证与签名另议；引擎同样外置

## 移动

- `cd apps/mobile && flutter build apk` / `ipa`（本机 SDK）
- lite 分析为 Dart 启发式；UCI / `xq_rules` FFI 为后装可选路径，不捆绑 Pikafish

## GPLv3 offer（Pikafish）

发行说明中写明：用户自行获取对应版本引擎源码/二进制的方式与版本钉扎；XiangqiX 壳为 MIT/Apache 兼容依赖优先。
