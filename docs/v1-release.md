# 象棋X v1.0 正式版

## 范围（IN）

- **桌面分析宿主**（Tauri）：UCI / UCCI 流式 MultiPV、双引擎对比、FEN/PGN/XQF、嵌套着法树复盘、整局棋谱分析（见 [game-review.md](game-review.md)）、实战对弈（见 [play-vs-engine.md](play-vs-engine.md)）、三栏 SQLite 棋谱库（见 [game-library.md](game-library.md)）、四源开局库与云库、自动连线（默认观棋，见 [link.md](link.md)）
- **内置 + 外置引擎**：默认内置自研纯 Rust 开源引擎 `xiangqix-engine`（`--builtin-engine` 子进程）实现开箱即用；安装包不捆绑第三方二进制，桌面端同时提供第三方官方页面外链（如 Pikafish 官网 / GitHub Releases），支持直接导入本地 `.7z` / `.zip` 引擎压缩包或手动指定 UCI / UCCI 可执行文件并可随时切回内置引擎
- **安装包**：Windows NSIS + macOS dmg（`.app`）+ Linux deb/AppImage
- **许可**：壳 MIT OR Apache-2.0；护城河非代码资产适用 `XiangqiX-Asset-1.0`；见根目录 `LICENSE*` / `NOTICE` / `ASSET-LICENSE.md`

## 非范围（OUT / 非正式表面）

- 移动端与小程序：在**独立仓库**开发，不在本仓库范围内
- 捆绑 Pikafish/NNUE、第三方商业象棋软件商标/预置方案包、Enigma/注册、Electron、`.xqb`
- 无真实后端支撑的占位账号/付费收银台与前端模拟引擎/假胜率数据

## 验收门槛

- [x] 版本号 `1.0.0`（`package.json` / `tauri.conf.json`）
- [x] Tauri 正式运行：无引擎时**不可**静默模拟分析；须提示配置引擎
- [x] 浏览器 Vite 预览可模拟，且硬标签「预览」
- [x] 引擎路径 / EvalFile / Threads / Hash 可配置并持久化
- [x] 本机构建产出安装包：Windows NSIS / Linux deb·AppImage / macOS dmg（`./scripts/build-desktop.sh`）
- [x] 根 LICENSE + [user-guide.md](user-guide.md)
- [x] 连线默认观棋与双重风控门控；移动端与小程序不在本仓库范围内
- [ ] 冒烟：`./scripts/check.sh`；有引擎时 start → stream → stop → ply → PGN（发版机）
- [ ] GitHub Release `v1.0.0` 附安装包 + 用户指南链接

## 发布冒烟清单

### 无引擎负面路径

1. 清除/未设置引擎路径，启动桌面壳
2. 「开始分析」不可伪装成功；状态提示配置引擎
3. 命令面板可打开「配置引擎」

### 有引擎正向路径

1. 配置 Pikafish + NNUE（EvalFile 或同目录）
2. 开始持续分析 → MultiPV / HashFull 刷新
3. 走子或跳 ply → 自动 stop 并重发
4. 停止分析；导入/导出 PGN；复制 FEN

### 包装

1. `./scripts/build-desktop.sh`（或 CI artifact）
2. 安装/解压后冷启动一次

## 版本之后

- **持续演进**：连线三端真窗与摄像头实拍扩展（见 [link.md](link.md) / [link-dataset.md](link-dataset.md)）
- **更后**：可选引擎捆绑+GPLv3 offer；移动端/小程序经独立仓库消费 `xq_wasm` 等领域制品
