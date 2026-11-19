# 桌面对标（能力边界）

象棋X 桌面端作为**分析宿主**的能力边界与非目标。不复制第三方商业象棋软件的皮肤、商标或预置方案包。

界面 UI 以 [xiangqix-ui](https://github.com/zpjio/xiangqix-ui) 为准（见 [ui-principles.md](ui-principles.md)）。

## 已具备

- UCI / UCCI + `position fen`（`xq_uci_host_desktop` + Tauri，支持双引擎对比）
- MultiPV / 流式 `go infinite` / HashFull / ponder 选项
- 棋盘编辑 / FEN · PGN · XQF 导入导出 / 嵌套着法树（`MoveTreeState`）与逐节点标注复盘
- 分享与导出：`1080×1400` 战报图 PNG、`#share=` 直链还原、微信纯中文棋谱
- thinktype：`0=movetime` / `1=depth` / `2=infinite`
- 引擎选项面板、四源开局定式参考（内置树 / 私人树 / `.bin`·`.obk` / 云库 `chessdb.cn`）、对弈（人机自选执方 / 本地双人 / 棋钟与裁决）、整局复盘、三栏 SQLite 棋谱库（同形检索 + 错题本）
- 自动连线（Link，见 [link.md](link.md)）

正式版范围与发版验收见 [v1-release.md](v1-release.md)。

## UCI 字段对照

| 概念 | XiangqiX |
|------|----------|
| 按时长思考 | `AnalyzeOpts.thinktype=0` + `thinktime_sec` / `movetime_ms` |
| 按深度思考 | `thinktype=1` + `thinkdepth` |
| 无限分析 | `thinktype=2` → `go infinite` 流式 |
| 后台思考 | `AnalyzeOpts.ponder` → `setoption name Ponder` |
| Hash 占用 | 展示 `info hashfull` |
| 局面命令 | `position fen …` |

## 非目标

- Enigma / HWID / 注册验证
- VCL 界面克隆；第三方商业象棋软件的商标与预置方案包
- 发行预置 `.skcc` / `Connect.dat` 图包（格式名可出现在「不支持导入」说明中）
- `.xqb` 深度逆向
- 前端模拟假引擎 / 假胜率 / 假识图样本，以及无真实后端支撑的占位账号与收银台弹窗
