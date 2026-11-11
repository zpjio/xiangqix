# P5 路线图 — 日常打磨与发布硬化

基线：P4 已合入 `main`（流式分析、ply 复盘、连线 sidecar、移动 lite、CI/打包草案）。

**P5 交付定义：** 桌面键盘复盘与棋盘翻转可用；分析偏好可持久；连线有合成 20 手正确率单测；CI 带工具链钉扎与打包冒烟；文档与对标勾选同步。

## Wave A — 桌面日常

- [x] 着法键盘导航：`←` / `→`（可选 `Home`/`End`）
- [x] 棋盘翻转（红方在下 / 黑方在下）
- [x] 分析偏好持久化（MultiPV / thinkMode / ponder 等 → `localStorage`）
- [x] 默认窗口加大；命令面板「翻转棋盘」
- [x] `scripts/build-desktop.sh` 发布冒烟入口

## Wave B — 连线验收

- [x] 合成帧 20 手分类/差分正确率单测（门槛 ≥ 90%，对齐 [connect-parity.md](connect-parity.md)）
- [ ] Windows 真窗 20 手人工门槛（仍需 Windows 本机）

## Wave C — 工程

- [x] `rust-toolchain.toml`（stable）
- [x] CI：`xq-connect` release 冒烟 + desktop `npm run build`（既有）
- [x] [packaging.md](packaging.md) 补充 build 脚本

## 明确不做

- 仍不做 Enigma / 注册 / 鲨鱼预置方案包 / `.xqb` 硬啃 / Electron

## 对标

- [v253-parity.md](v253-parity.md) P5 勾选
- [interaction-patterns.md](interaction-patterns.md) 着法回顾更新
