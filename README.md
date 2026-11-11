# XiangqiX / 象棋X

Cross-platform Xiangqi analysis host.

- **Desktop**: Tauri + local UCI engines (Pikafish), V2.5.3-class analysis density
- **Mobile**: separate Flutter app (view scores / short analysis)
- **Shared**: thin Rust crates for rules / FEN / PGN / UCI wire parse only

Not affiliated with 鲨鱼象棋 / ChessShark. No registration gate.

## Layout

```
xiangqix/
  Cargo.toml
  crates/          # rules / PGN / UCI / cloudbook / connect
  apps/desktop/    # Tauri 2 + Vite + React（象棋X）
  apps/mobile/     # Flutter
  docs/
  fixtures/
  scripts/
  engines/         # local only — gitignored binaries / NNUE
```

## Develop（本机）

```bash
# 一键原生窗口（检查 XIANGQIX_ENGINE / NNUE → tauri dev）
./scripts/dev-desktop.sh

# 或手动
export XIANGQIX_ENGINE=/path/to/Pikafish   # 本机路径；勿提交二进制
cd apps/desktop && npm install && npm run tauri dev
```

浏览器 Vite 预览（**无引擎**，模拟 MultiPV）：

```bash
cd apps/desktop && npm install && npm run dev
# → http://127.0.0.1:1420
```

Shared Rust：

```bash
cargo test --workspace
./scripts/check.sh
```

连线 sidecar：

```bash
cargo run -p xq_connect_win --bin xq-connect
# Windows 真截窗：cargo build -p xq_connect_win --features win32-capture
```

JieqiBox MIT pattern only — do not vendor third-party engine trees. No Shark binaries / NNUE in-repo.

P4：[docs/p4-roadmap.md](docs/p4-roadmap.md) · P5：[docs/p5-roadmap.md](docs/p5-roadmap.md) · 打包：[docs/packaging.md](docs/packaging.md)

```bash
./scripts/build-desktop.sh   # release 冒烟
```

## License

Application shell: MIT OR Apache-2.0 (workspace).  
Bundled/user Pikafish: GPLv3 — see `docs/licensing.md`.
