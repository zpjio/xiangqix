# 对弈实战（桌面）

象棋X 仍是**分析宿主**；对弈是桌面上一类**对弈会话**，不是游戏大厅，也不是连线里的「跟人跟走」。

正式名称：**实战对弈**（工作空间 `play`，顶栏入口显示「实战对弈」），含两种形态：

- **人机对弈**：与同机 UCI 引擎对战（与连线观棋/对弈识别区分开）
- **本地双人对弈**：同屏面对面轮走，共用棋钟与棋规裁判，不启动引擎

## 范围（v1）

- 仅桌面
- **对战模式与执方**：人机（我方执红先手 / 我方执黑后手，执黑自动翻盘）或本地双人
- 开局向导：让子（分先 / 让先 / 让左马 / 让双马）+ 难度预设；人机执黑时让子由红方撤马；亦可从「局面编辑」携带已校验自定义局面直接开局
- 引擎代走一方：`go movetime` / `go depth`，`MultiPV=1`，着法落到本机主线；人机执黑时电脑先走红方第 1 手
- 模式态：顶栏工作空间切回「拆棋复盘」、棋盘 rim、状态栏
- 立即走子、悔棋（人机一次退 2 步，双人单步）、终局牌「转入复盘分析」/「转入复盘并扫描」（后者直接开整局棋谱分析），对弈面板仍保留「分析本局」
- 默认隐藏 MultiPV 箭头；可选「偷看思路」
- **棋钟**：不限时 / 5+3 / 10+5 / 20+10，包干加秒，可暂停 / 继续；末 10 秒逐秒提示音；超时按 `timeout` 判负且禁止悔棋
- **裁决**：向电脑提和 / 双方议和（长将违例拒绝、死和直接结算、人机按 `aiCamp` 评估婉拒）、认输（双人按当前行棋方）、单方长将违例判负
- **分享**：终局牌「分享战报」直达导出弹窗——`1080×1400` 战报图与 `#share=` 直链（见 [interaction-patterns.md](./interaction-patterns.md)）
- **配置 → 引擎 · 常用**：人机默认（我方 / 难度 / 默认偷看）；对局中改难度/偷看立即作用于下一手；换边只影响下次开局
- **配置 → 引擎 · 高级**：路径 / NNUE / 线程 / 哈希 / 后台思考 / 记住局面（默认收起）

## 非目标（v1）

- 服务端权威 `go wtime…` / 在线房间 / 联机对战与裁判
- `UCI_Elo`、人格 Bot、辅助徽章分级
- 真实 ponder 跟走（`go ponder`）
- 移动端与小程序对弈（独立仓库开发）、引擎联赛
- 前端模拟选招（`playBotEngine`）：应手必须来自真实引擎（开局变化走引擎 `OwnBook`，不在前端抽签）

对弈是顶栏三个工作空间之一，不是藏在菜单里的临时模式。侧栏难度文案为初级 / 中级 / 高级 / 大师，对应 `scholar` / `strategist` / `grandmaster` / `deity`。应手仍是 `engineBestMove`。

## 互斥

| 冲突 | 处理 |
|------|------|
| 推演 | 进对弈前退出推演；对弈中禁用推演 |
| 连线 | 不可并行；提示先停连线 |
| 实时分析 | 对弈占用主引擎；拆棋里的持续分析不会在对弈中继续跑 |

## 难度映射

侧栏四档 → `PLAY_DIFFICULTIES`（`playVsEngine.ts`）→ `AnalyzeOpts`（movetime/depth + UCI `Skill Level`）：

| 侧栏档位 | `skillTier` | 预设 | Skill Level | OwnBook / Variety | thinktype | 参数 |
|----------|-------------|------|-------------|-------------------|-----------|------|
| 初级 | `scholar` | `beginner` | 2 | on / 80 | movetime | 0.4s |
| 中级 | `strategist` | `amateur` | 9 | on / 60 | movetime | 0.9s |
| 高级 | `grandmaster` | `expert` | 17 | on / 50 | movetime | 3.5s |
| 大师 | `deity` | `master` | 20 | on / 35（可开关） | depth | 24 |

初级到高级默认按对应 `Skill Level` / `UCI_Elo` 与 `bookVariety` 梯度走内置开局库；大师满棋力（Skill Level 20、`limitStrength=false`），默认启用 `xiangqix_book_v7.xqbook`（较低随机度 `bookVariety=35`），出库后以已加载的 `xiangqix_v7_0.xqnn` 做深度 24 搜索。实战面板支持随时开关「电脑使用开局库」（默认开，关闭后全程纯引擎搜索）。分析流 / 复盘关闭 OwnBook 并复位 Skill Level=20。宿主等待预算取 `thinktime_sec`（大师 90s）。预算用尽时宿主发送 `stop`，并落下已完成迭代的最佳着法，而不是把这步丢掉。

预设表里另有 `novice` / `advanced` 两档，当前侧栏不走；映射见 `utils/gameRecordMapper.ts` 的 `skillTierToPlayDifficulty`。不迁入参考仓库的前端模拟选招（`playBotEngine.ts`），应手始终来自本机引擎。

## 对标（模式级）

- 象棋巫师：引擎座位、级别预设、立即走棋、人执黑自动翻盘
- Lichess：开局对话框、与分析分轨、终局后分析
- Arena：对局中默认克制 PV 噪音

详见产品交互：[interaction-patterns.md](./interaction-patterns.md)。
