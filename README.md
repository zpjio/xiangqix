# XiangqiX / 象棋X

跨平台**桌面**象棋分析宿主（Windows / macOS / Linux；v1.0 正式版）。

- **Desktop**：Tauri + 默认内置 `xiangqix-engine`，也可自备第三方 UCI / UCCI 引擎
- **Shared**：薄 Rust crates（规则 / FEN / PGN / UCI·UCCI / 云库 / 本地库 / 连线 / sync_proto）；`xq_wasm` 可供其他端复用棋规
- 移动端与小程序在**独立仓库**开发，不在本仓库范围内

独立产品。无注册门禁。

## 用户

1. 安装桌面版（见 [docs/user-guide.md](docs/user-guide.md)）
2. 开箱即用内置引擎；需要更强外置引擎时按设置里的 **外部引擎指南** 导入
3. 开始流式分析 / 复盘 / PGN

范围与验收：[docs/v1-release.md](docs/v1-release.md)

## 开发者

```bash
./scripts/check.sh
./scripts/dev-desktop.sh          # 默认内置 xiangqix-engine；可选 XIANGQIX_ENGINE / engines/
./scripts/dev-restart.sh          # 停旧进程 → 构建 → 再启动
cd apps/desktop && npm run dev    # 浏览器预览（无法进行引擎分析）
./scripts/build-desktop.sh        # 打包冒烟
```

```
xiangqix/
  crates/          # rules / pgn / uci / storage / sync_proto / book / cloudbook / link / wasm
  apps/desktop/    # Tauri 2 + Vite + React
  docs/
  scripts/
  tools/           # 连线视觉等离线工具
```

引擎与 NNUE 放 `engines/`（gitignore），勿提交二进制。

## 许可

壳：MIT OR Apache-2.0（`LICENSE-MIT` / `LICENSE-APACHE`）。  
引擎自备：见 [docs/licensing.md](docs/licensing.md)。
