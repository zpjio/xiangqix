# V2.5.3 对标（桌面）

象棋X 桌面端以「鲨鱼象棋 / ChessShark」分析宿主 **V2.5.3** 为能力对标，不复制皮肤、商标或二进制。

## P0

- [x] UCI + `position fen`（`xq_uci_host_desktop` + Tauri `engine_analyze`）
- [x] 单 PV（主变；MultiPV=1 可用）
- [x] 棋盘编辑 / FEN 导入导出（侧栏 FEN + 命令面板）
- [x] 基础 thinktype：`0=movetime` / `1=depth`（对照 Config.ini `thinktype`）
- [x] 合法着过滤（`rules_legal_moves` / `rules_apply_move`）

## P1

- [x] ponder 选项（`setoption Ponder`）
- [x] HashFull 显示（info.hashfull → UI）
- [x] MultiPV + 箭头（侧栏 + 棋盘 SVG）
- [x] 引擎选项面板（MultiPV / thinktype / ponder；完整 option 列表可续）
- [x] 时间方案（movetime 秒 / depth；Shark 时控矩阵简化为预设）
- [x] PGN 导入导出（`xq_pgn` + Tauri）
- [x] chessdb.cn 云库客户端（`xq_cloudbook`）

## P2（移动，另表）

见 `mobile-scope.md`：Flutter 棋盘 / FEN / 历史 / 短分析。

## P3

- [x] 连线 sidecar + `docs/connect-parity.md`（`xq_connect_win`）
- [x] 模板找图算法（SAD）+ `MockCapture` 可测闭环
- [x] 真实 Win32 截窗（`win32-capture` feature；非 Windows 用 Mock）
- [x] 完整 FEN 重建 + `xq-connect` stdio IPC

## P4

- [x] `scripts/dev-desktop.sh` 一键 `tauri dev`
- [x] 流式 MultiPV（`go infinite` + Tauri events）
- [x] 着法 ply 复盘（`rules_replay`）
- [x] 完整 UCI `option` 列表写回
- [x] 桌面连线面板
- [x] 移动 lite 短分析 + 历史持久化
- [x] CI + [packaging.md](packaging.md) 草案
- [x] [p4-roadmap.md](p4-roadmap.md)

## P5

- [x] 着法键盘导航（← → Home End）
- [x] 棋盘翻转 + 偏好 `localStorage` 持久化
- [x] 连线合成 20 手正确率单测（≥90%）
- [x] `rust-toolchain.toml` + `scripts/build-desktop.sh` + CI release 冒烟
- [x] [p5-roadmap.md](p5-roadmap.md)
- [ ] Windows 真窗 20 手人工门槛

## v1.0

- [x] 正式版范围文档 [v1-release.md](v1-release.md)
- [x] 引擎配置 UI + 路径持久化；无引擎不静默 mock
- [x] 连线标实验；去掉 Shark 商标向文案
- [x] 连线平台注册（天天/JJ PC）+ 方案包 + 可选自动走棋（见 [connect-parity.md](connect-parity.md)）
- [x] LICENSE / NOTICE / [user-guide.md](user-guide.md)
- [x] 版本 `1.0.0` + bundle targets + CI tauri artifacts
- [ ] GitHub Release 打 tag（发版操作）

## 非目标

- Enigma
- HWID / 注册验证
- VCL 界面克隆
- 发行鲨鱼预置 `.skcc` / `Connect.dat` 图包
- `.xqb` 深度逆向

## L3 抽检笔记

| Shark `engineset` | XiangqiX |
|-------------------|----------|
| `thinktype=0` + `thinktime` | `AnalyzeOpts.thinktype=0` + `thinktime_sec` / `movetime_ms` |
| `thinktype=1` + `thinkdepth` | `thinktype=1` + `thinkdepth` |
| `ponder=1` | `AnalyzeOpts.ponder` → `setoption name Ponder` |
| `showhashfull=1` | 展示 `info hashfull` |
| `fencmdlist` `position fen` | `position fen …` |
