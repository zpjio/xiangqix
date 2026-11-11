# XiangqiX / 象棋X

跨平台象棋**分析宿主**（v1.0：桌面正式版）。

- **Desktop**：Tauri + 本机 UCI（Pikafish 等，**自备**）
- **Mobile**：Flutter **预览**（非 v1.0 发布物）
- **Shared**：薄 Rust crates（规则 / FEN / PGN / UCI）

不隶属鲨鱼象棋 / ChessShark。无注册门禁。

## 用户

1. 安装桌面版（见 [docs/user-guide.md](docs/user-guide.md)）
2. **配置引擎** → 指向本机 Pikafish + NNUE
3. 开始流式分析 / 复盘 / PGN

范围与验收：[docs/v1-release.md](docs/v1-release.md)

## 开发者

```bash
./scripts/check.sh
./scripts/dev-desktop.sh          # 需 XIANGQIX_ENGINE 或 engines/
cd apps/desktop && npm run dev    # 浏览器预览（无引擎）
./scripts/build-desktop.sh        # 打包冒烟
```

```
xiangqix/
  crates/          # rules / PGN / UCI / cloudbook / connect
  apps/desktop/    # Tauri 2 + Vite + React
  apps/mobile/     # Flutter preview
  docs/
  scripts/
```

引擎与 NNUE 放 `engines/`（gitignore），勿提交二进制。

## 许可

壳：MIT OR Apache-2.0（`LICENSE-MIT` / `LICENSE-APACHE`）。  
引擎自备：见 [docs/licensing.md](docs/licensing.md)。
