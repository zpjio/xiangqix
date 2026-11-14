# 象棋X v1.0 正式版

## 范围（IN）

- **桌面分析宿主**（Tauri）：UCI 流式 MultiPV、FEN/PGN、ply 复盘、云库、引擎配置、偏好持久化
- **外置引擎**：安装包不捆绑；桌面端支持一键下载官方 Pikafish 到本机并自动配置（亦可手动指定）
- **安装包**：Windows NSIS（主渠道）+ Linux deb/AppImage（次要）
- **许可**：壳 MIT OR Apache-2.0；见根目录 `LICENSE*` / `NOTICE`

## 非范围（OUT / 非正式表面）

- 移动 Flutter：仓库内 **预览**，不进 v1.0 发布物与商店上架
- 连线 / connect：侧栏可用；非 Windows 为 Mock；Win32 真窗 + 天天/JJ 人工 20 手门槛属持续验收（见 connect-parity）
- 捆绑 Pikafish/NNUE、第三方商业象棋软件商标/预置方案包、Enigma/注册、Electron、`.xqb`

## 验收门槛

- [x] 版本号 `1.0.0`（`package.json` / `tauri.conf.json`）
- [x] Tauri 正式运行：无引擎时**不可**静默模拟分析；须提示配置引擎
- [x] 浏览器 Vite 预览可模拟，且硬标签「预览」
- [x] 引擎路径 / EvalFile / Threads / Hash 可配置并持久化
- [x] 本机构建产出安装包：Windows NSIS / Linux deb·AppImage / macOS dmg（`./scripts/build-desktop.sh`；仓库 Actions 已停用）
- [x] 根 LICENSE + [user-guide.md](user-guide.md)
- [x] 连线默认实验；移动标明非 v1.0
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

- **v1.1**：桌面**整局棋谱分析**（局势图、着法质量、开/中/残简报、可取消批处理、落库）；见 [game-review.md](game-review.md)
- **实验轨（不挡 v1.1）**：连线 Win32 真窗人工验收（见 [connect-parity.md](connect-parity.md)）
- **更后**：可选引擎捆绑+GPLv3 offer、移动 FFI、变着树 / RAV
