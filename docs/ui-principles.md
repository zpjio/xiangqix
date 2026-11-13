# UI 原则

产品：象棋X / XiangqiX。桌面界面 UI **以 [xiangqix-ui](https://github.com/zpjio/xiangqix-ui) 为准**（已合入 `apps/desktop`：React + Tailwind + `--xq-*` token）。后续桌面视觉 / IA 变更优先对齐该仓库，再合入本仓库。

## 桌面骨架

- **顶栏三区**：品牌 | 四大工作空间（复盘 / 残局 / 人机 / 摆子）| 工具（棋谱库、导入、连线、设置、命令面板）
- **主画布优先**：席位条 + 评估条 + 棋盘 + 步进栏；右侧引擎舱可收起
- **命令面板**：`Ctrl/Cmd+K` 为加速层，不替代顶栏工具入口
- **可读性**：字号档位标准 / 大 / 特大；深 / 浅主题
- **棋盘反馈**：选中、合法点分型、上一手轨迹、MultiPV / 威胁 / 支招箭头

## 移动

- 独立 Flutter 预览；**不要**共享桌面多 pane 壳（见 [mobile-scope.md](./mobile-scope.md)）

## 视觉主导权

视觉气质以 [xiangqix-ui](https://github.com/zpjio/xiangqix-ui) 与桌面 `apps/desktop/src/index.css` 为准；不并行发明第二套皮肤。
