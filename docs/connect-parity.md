# 连线 P3 行为对标（V2.5.3）

清洁室实现；不发行鲨鱼预置 `.skcc` / `Connect.dat` 方案图包。

## 管线

1. 选择方案（用户自建模板）
2. 点选目标窗口
3. 靶心标定（左下「車」等）
4. 截窗：`PrintWindow` / BitBlt / 桌面复制
5. 找图 / 模板匹配 → 局面 FEN / 着法差分
6. IPC 推送到桌面分析壳（`ConnectEvent`）

## 配置对照（`[connectset]`）

- `curconnect` / `curconnectname`
- `mintime` / `autosave` / `antishade` / `forbidminimized`

## 资产

- 自有方案格式优先；`.skcc` 只读导入另议
- 证据来源：lang 文案、`Connect.dat` 结构笔记、dump 符号（`TFormConnect*` / `PrintWindow`）

## 本仓库

- crate：`xq_connect_win`
  - [x] 事件合同 `ConnectEvent`
  - [x] `MockCapture` + SAD 模板匹配（单测）
  - [x] `ConnectSession`（方案 / 标定 / poll）
  - [x] 真实 Win32 `PrintWindow` / BitBlt（`win32-capture` feature）
  - [x] 格子几何 → `classify_board` / `grid_to_fen` / 着法差分
  - [x] IPC 常驻进程 `xq-connect`（stdio JSON lines）
  - [x] 桌面壳连线面板（选方案 / 标定 / 开始 / 暂停 → 驱动分析 FEN）
  - [x] Tauri `connect_*` 命令内嵌 `ConnectSession`（与 `xq-connect` 同合同）

## v1.0

**非正式产品表面。** 桌面侧栏标「连线（实验）」；进程内为 MockCapture。Win32 真窗与方案 UX 属 v1.1+。见 [v1-release.md](v1-release.md)。

## 验收门槛（P4/P5）

自采 **1** 个平台模板，固定窗口尺寸下连续 **20** 手：格子分类 + FEN/着法差分正确率 ≥ **90%**（18/20）视为通过。记录模板哈希、窗口客户区尺寸与 `BoardGeometry` 于方案目录；失败局保留截帧。不发行鲨鱼预置图包。

- [x] 合成帧单测：`synthetic_twenty_move_accuracy_gate`（`xq_connect_win`）
- [ ] Windows 真窗人工门槛（本机；非 v1.0 阻塞）
