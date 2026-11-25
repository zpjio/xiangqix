# UI 原则

产品：象棋X / XiangqiX。桌面界面 UI **以 [xiangqix-ui](https://github.com/zpjio/xiangqix-ui) 为准**（已合入 `apps/desktop`：React + Tailwind + `--xq-*` token）。后续桌面视觉 / IA 变更优先对齐该仓库，再合入本仓库。

## 桌面骨架

- **顶栏三区**：品牌 | 三个工作空间（拆棋复盘 / 实战对弈 / 局面编辑）| 工具（导入/导出、棋谱库、连线、命令面板、音效、主题、设置）
- **主画布优先**：席位条 + 评估条 + 棋盘 + 步进栏；右侧工作台可收起。侧栏宽按字号档：标准 `clamp(385px, 36vw, 530px)`，大号 `clamp(395px, 36.5vw, 545px)`，特大 `clamp(400px, 37vw, 560px)`（窗口默认高度 820px，不是棋盘列上限）
- **命令面板**：`Ctrl/Cmd+K` 为加速层，不替代顶栏工具入口
- **可读性**：字号档位标准 16px / 大 18px / 特大 20px（`html[data-font-scale]`）；主题为深色、浅色、护眼三套 token
- **棋盘反馈**：选中、合法点分型、上一手轨迹、MultiPV / 预警（威胁雷达）/ 支招箭头

## 移动端与小程序

- 本仓库专注桌面端；移动端与小程序在**独立仓库**定制开发，不共享桌面多 pane 壳

## 视觉主导权

视觉气质以 [xiangqix-ui](https://github.com/zpjio/xiangqix-ui) 与桌面 `apps/desktop/src/index.css` 为准；不并行发明第二套皮肤。
