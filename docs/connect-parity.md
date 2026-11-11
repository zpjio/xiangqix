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
  - [ ] 真实 Win32 `PrintWindow` / BitBlt（`win32-capture` feature）
  - [ ] 格子几何 → 完整 FEN 重建
  - [ ] 与桌面壳 IPC 常驻进程
