# UI 原则

产品：象棋X / XiangqiX。桌面界面 UI **以 [xiangqix-ui](https://github.com/zpjio/xiangqix-ui) 为准**（已合入 `apps/desktop`：React + Tailwind + `--xq-*` token）。后续桌面视觉 / IA 变更优先对齐该仓库，再合入本仓库。

## 桌面骨架

- **顶栏三区**：品牌 | 五个工作空间（复盘分析 / 开局研习 / 残局题库 / 人机对弈 / 自由摆子）| 工具（导入导出、棋谱库、连线、命令面板、音效、主题、设置）
- **主画布优先**：席位条 + 评估条 + 棋盘 + 步进栏；右侧工作台可收起。棋盘列最大约 820px，侧栏宽 `clamp(390px, 38vw, 600px)`
- **命令面板**：`Ctrl/Cmd+K` 为加速层，不替代顶栏工具入口
- **可读性**：字号档位标准 16px / 大 18px / 特大 20px（`html[data-font-scale]`）；主题为深色、浅色、护眼三套 token
- **棋盘反馈**：选中、合法点分型、上一手轨迹、MultiPV / 威胁 / 支招箭头

## 移动

- 独立 Flutter 预览；**不要**共享桌面多 pane 壳（见 [mobile-scope.md](./mobile-scope.md)）

## 视觉主导权

视觉气质以 [xiangqix-ui](https://github.com/zpjio/xiangqix-ui) 与桌面 `apps/desktop/src/index.css` 为准；不并行发明第二套皮肤。
