# UI 原则

借**交互模式**，不借皮肤与商标。产品：象棋X / XiangqiX。

## 参考（模式级）

| 来源 | 借什么 |
|------|--------|
| 天天象棋 / JJ象棋 | 棋盘反馈：选中、合法点分型、走子路线、非法音效（不借皮肤/音效资源） |
| Lichess Analysis | 分析密度、棋盘优先、信息克制 |
| Chess.com Analysis / Review | 回顾流、移动端单屏节奏 |
| ChessBase | 多 pane 上限（信息架构，非外观） |
| VS Code + 命令面板 | 可发现操作、键盘驱动 |
| Figma | 画布优先、工具次要 |
| Linear | 清晰层级、少装饰 |
| TradingView | 主视图占满、侧栏可收 |
| 系统 sheets | 移动端模态与选项 |

## 桌面

- 骨架：VS Code / Figma（画布 + 可折叠侧栏）
- 密度：对齐 Lichess Analysis
- 上限：ChessBase 级 pane，不过度堆叠
- **必须**：命令面板（Command Palette）——加速入口，**不替代**常用常显按钮
- **常用常显**：开始/停止分析、编辑局面、翻转等文案按钮常驻；复杂项（引擎细项、连线实验、字号、说明）收进「配置」
- **可读性**：默认字号与点击区偏大；支持界面字号档位（标准 / 大 / 特大）

## 移动

- 节奏：Chess.com Review + 系统 sheets
- **不要**共享桌面 dock / 多 pane 壳
