# P4 路线图 — 可日常使用的分析宿主

基线：`main` @ P0–P3（薄 crates、桌面壳、Pikafish 宿主、MultiPV/云库/PGN、Flutter 单栏、连线 SAD+Mock）。

**P4 交付定义：** 一条命令打开原生窗口并接引擎复盘；Windows 上连线可对自建方案跑通截窗→FEN→分析壳；移动可短时本地分析；有 CI 与安装包草案。

## Wave A — 桌面可用性

- [x] `scripts/dev-desktop.sh`：检查 `XIANGQIX_ENGINE` / `engines/*.nnue`，启动 `tauri dev`
- [x] README：本机路径；浏览器 Vite = 无引擎预览
- [x] 流式 MultiPV：`engine_analyze_stream` + `engine://info` / `engine://bestmove`
- [x] 局面变化时 `stop` + 重发 `go infinite`
- [x] 完整 `option` 列表 + 常用项 `setoption` 写回
- [x] 着法 ply 跳转：`rules_replay` + 着法列表
- [x] 命令面板「导入 PGN 文件」

## Wave B — 连线硬能力

- [x] feature `win32-capture`：`PrintWindow` / `BitBlt`（Windows）；非 Win 用 Mock
- [x] 格子几何 → `classify_board` / `grid_to_fen` / `diff_grids_to_uci`
- [x] sidecar binary `xq-connect`（stdio JSON `ConnectEvent`）
- [x] 桌面连线面板（方案 / 标定 / 开始 / 暂停 / 注入 FEN）
- [x] 桌面壳内嵌 `ConnectSession`（Tauri `connect_*` + MockCapture poll → BoardFen）
- [x] 验收门槛写入 [connect-parity.md](connect-parity.md)（20 手正确率）

不做：发行鲨鱼 `.skcc`；不先啃 `.xqb`。

## Wave C — 移动与发布

- [x] 移动 lite：Dart 启发式短分析 + `shared_preferences` 历史；UCI/FFI 挂钩预留
- [x] CI：`.github/workflows/ci.yml`（cargo / desktop build / flutter analyze）
- [x] 打包草案：[packaging.md](packaging.md)

## 明确不做

- Electron 回退、Flutter 桌面统一壳
- Enigma / 注册门禁 / 鲨鱼商标与预置方案包
- LAN / 完整 Shark 时控矩阵 / `.xqb` 硬啃

## 对标文档

- [v253-parity.md](v253-parity.md) — 桌面 P4 勾选
- [connect-parity.md](connect-parity.md) — 连线
- [mobile-scope.md](mobile-scope.md) — 移动
