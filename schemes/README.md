# 连线方案包（自建格式）

象棋X **不发行** 鲨鱼 `.skcc` / `Connect.dat` 图包。本目录为自有 `manifest.json` + PGM 灰度模板骨架。

## 目录

| 路径 | 平台 id |
|------|---------|
| `tiantian_pc/` | 天天象棋 PC 客户端 |
| `jj_pc/` | JJ象棋 PC 客户端 |
| `custom/` | 任意窗口 |

后续平台：复制骨架、在 `crates/xq_connect_win/src/platform.rs` 的 `builtin_platforms()` 增加描述符即可。

## 观棋 / 对弈

- **观棋（默认）**：连线后镜像 FEN 并持续分析；观战窗若棋盘位置与对局不同，需重新标定原点/格宽。
- **对弈**：仅识别；可选自动走棋。

## 采集模板（推荐）

1. 打开目标 PC 客户端（对局或观战窗），将棋盘摆到**标准开局**（采样时）
2. 配置 → 连线：选平台 → 刷新窗口 → 附加 → 标定原点/格宽；「下一手」对准当前行棋方
3. 点 **开局采样模板**：从当前截帧按格裁切棋子模板写入本方案
4. 选 **观棋** 或 **对弈** → **开始**；验收见 `docs/connect-parity.md`

也可手写 `templates/<piece>.pgm`（P5，maxval 255）并在 `manifest.templates` 登记。

## 环境变量

`XIANGQIX_SCHEMES` — 覆盖方案根目录（默认搜索 cwd/`schemes`）。
