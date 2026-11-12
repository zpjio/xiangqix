# 象棋X 设计简报（桌面 · xiangqix-ui 合入后）

面向视觉与前端的交接文档。**范围：桌面端 only**。当前正式前端来自 `xiangqix-ui` 合入 [`apps/desktop`](../apps/desktop)，视觉以该工作台为准。

**交付现状**：壳层、四大工作空间、弹窗套件、棋盘考工与 token（`--xq-*` / Tailwind）已进主工程，并接回 Tauri 引擎 / 安装 / 棋谱库 / 连线 / 识图。

相关文档：[interaction-patterns.md](./interaction-patterns.md) · [play-vs-engine.md](./play-vs-engine.md) · [game-review.md](./game-review.md) · [game-library.md](./game-library.md) · [licensing.md](./licensing.md) · [user-guide.md](./user-guide.md)

---

## 1. 产品定位

| 项 | 内容 |
|----|------|
| 名称 | **象棋X / XiangqiX** |
| 一句话 | 桌面象棋**分析宿主**（棋盘复盘 + 本机 UCI 引擎），不是游戏大厅 |
| 引擎 | 安装包不捆绑引擎；一键安装 Pikafish；无引擎时正式壳不静默假分析 |
| 门禁 | 无注册门禁 |

---

## 2. 范围

- **唯一平台**：桌面（Tauri 2 + React + Tailwind），Windows / Linux
- **不写**：移动端

---

## 3. 桌面信息架构（合入后）

顶栏为三区：**品牌 | 四大工作空间导航 | 工具（库 / 导入 / 连线 / 设置 / 命令面板）**。

主舞台：席位条 + 评估条 + 棋盘 + BoardNav；右侧常驻引擎舱 +（棋谱 / 复盘报告 / 残局列表 / 人机设置）。

```mermaid
flowchart TB
  titlebar[Titlebar 三区]
  canvas[Board Stage]
  seats[PlayerSeatBar]
  engine[EnginePanel]
  right[Moves or Review or Challenge or Play]
  status[StatusBar]
  titlebar --> canvas
  canvas --> seats
  canvas --- engine
  engine --> right
  canvas --> status
```

### 3.1 四大工作空间

| ID | 名称 | 要点 |
|----|------|------|
| `study` | 复盘分析 | 无感内联分支推演；双栏棋谱；整局复盘报告 |
| `challenge` | 残局题库 | 古谱杀局、正着提示、重摆 |
| `play` | 人机对弈 | 让子（分先/让先/让左马/让双马）+ 棋力档 |
| `setup` | 摆子编辑 | 库存轨摆子，完成后转入复盘 |

### 3.2 常驻与浮层

- 引擎舱：未安装引导 / 安装进度 / MultiPV / 威胁雷达
- 弹窗：命令面板、棋谱库、FEN·PGN·识图、连线向导、对局信息、设置（含关于与检查更新）

---

## 4. 功能清单（摘要）

- 点选走子、分支推演、自动回放、翻转、支招
- 真实 UCI 流式 MultiPV；停分析清箭头；无引擎不假装分析
- 引擎一键安装；偏好持久化（主题 / 字号 / 棋盘材质 / 棋子工艺 / MultiPV 等）
- 棋谱库读写（`games.sqlite`）；收藏 pin
- 连线（Tauri `connect_*`）；识图（本地模板分类）
- 残局题库、人机、摆子

---

## 5. 前端包约定

- 源码根：[`apps/desktop/src`](../apps/desktop/src)
- Token：[`apps/desktop/src/index.css`](../apps/desktop/src/index.css)（`--xq-*`，`data-theme`）
- 业务桥：`engineBridge.ts` / `appBridge.ts` / `hostEngine.ts` / `fenAdapter.ts` / `prefs.ts`
- 不引入 Gemini / Express 等 AI Studio 脚手架依赖

---

## 6. 硬约束

- 盘面为中国象棋可读结构
- 资源自有或许可清晰（Lucide 图标；字体见 licensing）
- 视觉气质由 UI 工作台定稿；工程不另起平行旧皮肤
