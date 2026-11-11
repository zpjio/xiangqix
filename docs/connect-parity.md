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

- crate：`xq_connect_win`（骨架 + 事件合同）
- 未实现：真实截屏与找图算法
