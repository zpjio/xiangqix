# 连线方案包（自建格式）

象棋X **不发行** 鲨鱼 `.skcc` / `Connect.dat` 图包。本目录为自有 `manifest.json` + PGM 灰度模板骨架。

## 目录

| 路径 | 平台 id |
|------|---------|
| `tiantian_pc/` | 天天象棋 PC 客户端 |
| `jj_pc/` | JJ象棋 PC 客户端 |
| `custom/` | 任意窗口 |

后续平台：复制骨架、在 `crates/xq_connect_win/src/platform.rs` 的 `builtin_platforms()` 增加描述符即可。

## 采集模板（推荐）

1. 打开目标 PC 客户端，将棋盘摆到**标准开局**
2. 桌面壳连线面板：选平台 → 刷新窗口 → 附加 → 标定原点/格宽
3. 点 **开局采样模板**：从当前截帧按格裁切 16 种棋子（红黑各一套字母）写入本方案 `templates/*.pgm`，并更新 `manifest.json`
4. 固定窗口尺寸后再开始轮询；验收见 `docs/connect-parity.md`

也可手写 `templates/<piece>.pgm`（P5，maxval 255）并在 `manifest.templates` 登记。

## 环境变量

`XIANGQIX_SCHEMES` — 覆盖方案根目录（默认搜索 cwd/`schemes`）。
