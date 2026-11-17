# 桌面 UI 同步

对照 `apps/desktop/UI_REF` 所记的 xiangqix-ui 提交（`7b4d3fa` = 引擎流式 + XQF/JSON 导入 + 移动端布局）。交互与功能以参考仓库的 `docs/PRODUCT_INTERACTION_SPEC.md` 为准。移动端不在这次范围内。

参考仓库 `7b4d3fa` 的桌面范围已全部对齐（引擎搜索模式条、XQF/JSON 导入备份均已落地）；移动端布局与前端模拟流不迁入，见文末。

## 已对齐

- 五个工作空间：复盘分析、开局研习、残局题库、人机对弈、自由摆子
- 深色 / 浅色 / 护眼三套 token，字号标准 16px、大 18px、特大 20px；设置中心三态主题分段、字号、Threads / Hash、第二引擎路径入口均连通
- 棋盘将军射线、受将印、终局牌、非法着抖动
- 着法质量 妙 / 优 / 良 / 缓 / 败，准确度权重 99 / 95 / 88 / 74 / 48，未评分着法不计入
- 客户端同步合法着；点击走子不再等待宿主规则回退
- 棋谱库只来自本机 `gamesList`，空库计数为 0；不迁入参考仓库的 `INITIAL_LIBRARY_GAMES` 种子
- 保存与收藏分开：保存走 `gamesUpsert`，收藏只对已有库 id 调 `gamesSetPinned`
- 人机难度文案 初级 / 中级 / 高级 / 大师，应手仍是本机引擎
- 开局定式树与精练：应手取书中下一手，不启动实时分析，也不展示内置树的样本局数或假频率
- 复盘会话与开局探索隔离，`xiangqix_study_session_v1` 防抖保存
- 残局题库：与参考同提交对齐 **12 关**（六大古谱典籍，含 `bookSeries` / `expectedPlies` / 正着提示），典籍与难度筛选、仅看未破、破关进度持久化、转入复盘
- 导入 / 导出分页，识图只显示真实数据
- 连线保留 `connectStart` / `connectPoll` / `connectStop`，并增加手动拉取一手
- 非 Tauri 的分析、规则查询和第二引擎启动改为抛出可见错误

## 本次新开发后已对齐

- **云库胜率条**：`cloudQuery` 返回的着法带真实 `winrate` 时，出「云库」红/黑两段胜率条（chessdb 单值为行棋方胜率，无和棋分项就不画和段）；只有 `score` 时只显示分；云库着法用中文记谱（UCI→盘面走子→`formatChineseMoveNotation`），不再裸显 UCI
- **识图置信度**：`classify_board_with_sad` 记录命中格最优 SAD，`confidence = round(100 · min(1 − s/max_sad))`（取最差命中格，公式见 `docs/connect-parity.md`）；推不出时字段缺省、界面不显示百分比
- **双擎对比门控**：两路引擎就绪且已选定第二引擎路径即可开对照；关闭对照不受「尚未收到首包 info」卡住；共识 / 分歧横幅仍只在两路都有真实 info 时出现
- **副擎调度**：与主擎相同的 MultiPV 条数与深度档位（不再写死 `multipv: 1`）；副擎走新增的 `engine_secondary_set_option` 应用 Threads / Hash
- **nps 管道**：UCI info `nps` → `AnalysisLineDto.nps` → `MultiPVLine.nps`（kN/s），分析舱头部显示 `d=…·Nk`；引擎没发就是 0，不编造
- **prefs 持久化**：`threads` / `hashMb` / `secondaryEnginePath` 重启后写回，主副引擎启动时重新应用
- **引擎名称**：状态行与状态栏用解析出的真实引擎文件名 shortName，不再硬编码「皮卡鱼」盖住用户第二引擎
- **渲染抛光**：`GameReviewPanel` / `EvalGraph` / `EvalBar` / `ConnectWizard` 补 `React.memo`；旧「差/错」注释改为缓/败
- **内容**：残局数据文件清掉「Preview seeds」残留注释

## 4bee957 + 3246688（标注绘图与棋规闭环）已对齐

- **棋盘标注绘图**：右键四色战术画线 / 标圈（金 / 玉 / 绯 / 蓝），`清标注` 按钮在存在手绘时才出现在棋盘操控底栏
- **着法批注 NAG**：MoveList 单步批注编辑 `!! / ! / !? / ?! / ? / ??` 与文字批注，PGN 兼容 `$1~$6` 与 `{...}` 注释
- **棋钟赛制**：包干加秒 5+3 / 10+5 / 20+10，人机面板第三档选择、暂停 / 继续计时、超时判负；偏好持久化
- **对局裁决**：向电脑提和（开局不足 3 回合不受理、明显劣势婉拒、接近判和规则或局势平稳达成协议和）与认输
- **60 回合扣减将军**：自然限着计数自动扣除将军着数
- **单方长将识别（`perpetual-check`）**：三次重复区间内逐手将军记录识别单方连续长将——分析 / 研习 / 题库弹朱红违例警示（退回变着 / 忽略），人机自动判负且不为违例着加秒，提和被拒
- **双方无进攻子力死和（`draw-insufficient`）**：无车马炮兵卒时弹「死和」判和条，状态栏显示 `双方无进攻子力`，提和直接按死和结算
- **摆子严格校验**：`isSetupPiecePlacementAllowed` 落子越界即拦截并点亮合法 / 越界交点预览；`validateSetupPosition` 实时校验双将在位、将帅不照面、非先行方未被将军；将帅「可调位」重排与盘面点选，满额子力自动取消选中
- **棋盘路数坐标开关（`showBoardCoordinates`）**：默认开启，设置中心 / 命令面板（快捷键 `N`）实时切换，存入 prefs
- **席位条净多子力栏**：`calculateMaterialAndCaptures` 输出红黑净胜子力明细，`PlayerSeatBar` 以微缩圆章 + `×N` + 净分差展示
- **终局态随局面推导**：自然终局（绝杀 / 困毙）按棋盘与行棋方实时推导，回退历史手、载入残局或悔棋后自动收起 / 恢复终局牌，不残留上一次的终局遮罩
- **让先悔棋止于首手**：`move-first` 让先局悔棋最低停在电脑首手之后，不回退到空盘导致黑方不再应手
- **支招门控**：终局局面、电脑思考中、自由摆子均禁用支招（按钮与命令面板共用同一门控）

## 06499f8（分享与导出 + 对弈实战扩展）已对齐

- **对弈实战工作空间**：`play` 由「人机对弈」扩为 **人机 / 本地双人**，新增 `PlayOpponentMode = 'ai' | 'local-pvp'` 与 `playHumanCamp`；面板按「1. 模式与执方 → 2. 让子 → 3. 棋力（仅人机）→ 4. 棋钟」编号，切换即重开
- **人机自选执方**：`getPlaySetupConfig(mode, humanCamp, handicap)` 统一给 `aiCamp` / `concededBy` / `baseTurn` / `createBasePieces()`；我方执黑时棋盘自动翻转、电脑先走红方第 1 手，让子改由红方撤马（`createInitialPieces(handicap, concededBy)`）
- **本地双人**：关闭 AI 应手，共用一套棋钟与棋规裁判；悔棋单步（`1` 步），提和文案改「双方议和」，认输按钮按当前行棋方显示「红方/黑方认输」，终局理由不再写成「玩家/电脑」
- **棋钟末 10 秒提示**：`playClockWarningTickSound`（最后 3 秒升调双叩），受 `soundEnabled` / 暂停 / 弹窗遮罩门控；时钟读写走 `clockRedMsRef` / `clockBlackMsRef` + `lastClockTickSecRef`，副作用移出 `setState` 更新器
- **超时与悔棋**：超时判负（`timeout`）后不允许悔棋；人机悔棋仍一次退 2 步回到玩家决策回合，执黑时最低停在电脑首手之后（`minPlayPly`）
- **终局分享入口**：`Board` 终局牌新增「分享战报」，`onTerminalShareAction` 直达导出弹窗的「分享与导出」页
- **高清战报图（`1080×1400`）**：`utils/shareExport.ts` 新增 `renderBattleReportCanvas` / `exportBattleReportPngDataUrl` / `downloadBattleReportPng` / `copyBattleReportPngToClipboard`——还原当前主题、棋具工艺、路数坐标、上着与受将高亮、净多子力、红黑对局信息，并叠加右键手绘箭矢/标圈（`BoardAnnotationSnapshot`，坐标越界丢弃）；`eyecare` 有独立护眼配色
- **分享直链（`#share=`）**：Base64URL JSON 载荷（`bf` / `m` / `p` / `fl` / `r` / `b` / `e` / `o` / `res`），冷启动优先还原到对应手数与朝向的复盘工作台，`hadShareParam` 后 `history.replaceState` 清 hash；载荷无效时提示并回退本地会话
- **分享与导出弹窗**：导入 / 导出分页 → 导出页改为双栏（左侧战报图预览 + 下载/复制，右侧 1. 直链 2. FEN 3. PGN / 微信纯中文 + 可选评分批注）；`MoveList` 顶栏按钮改为「分享」
- **导出元数据按工作空间聚合**：`exportMetadata` 为对弈（含本地双人、让子、档位、赛果）/ 残局 / 开局 / 摆子分别生成真实选手名、赛事与开局名；`game-info` 弹窗仍用可编辑的会话 `metadata`
- **导出内容跟随当前谱线**：分享弹窗的 `moves` / `baseFen` 改用 `activeMovesList`，支线（in-line variation）下战报图、直链与 PGN 文本与所见盘面一致；非 Tauri 回退 PGN 的 `[FEN]` 也改用会话起始局面，不再写当前局面
- **视角与清理**：切回复盘时按存档恢复 `flipped`（无存档则回到红方在下）；`BoardNav` / `←→ Home End` 跳手在支线中不再误回主谱，摆子 / 电脑思考 / 精练防剧透时禁用
- **分享链接宿主适配（本仓库差异）**：桌面 WebView（`tauri://localhost`、`http://tauri.localhost`）没有公网地址，`buildShareUrl` 只输出 `#share=…` 片段并在弹窗内说明；配置 `VITE_SHARE_BASE_URL`（网页版地址）后生成完整直链
- **审查查漏补缺（对齐复核）**：命令面板新增「分享战报与导出（高清战报图 .png / 分享直链 / .pgn / .fen）」条目（快捷键 `E`，直达导出页签）；导出「附带引擎评分」勾选放开评分前置禁用（任何对局均可勾选，手写批注仍默认保留）；状态栏人机文案改「支持开局变例、低时提醒与认输提和」；悔棋禁用提示改「当前处于起始步，暂无可悔着法」；导入页签 PGN 预填改用 `exportMetadata`（与导出侧命名一致）；切换工作台时清空非法着警示

## 4b027fd（云端账号系统）桌面评估

`UI_REF` 已更新为 `4b027fd`。**结论：仅对齐「摆子编辑 → 自由摆子」全局更名；云端账号系统不迁入。**

- **已对齐（更名）**：用户可见文案全部改为「自由摆子」——顶栏导航、状态栏前缀、命令面板 `cmd-setup`（「打开『自由摆子』摆设自定义局面」）、工坊标题「自由摆子工坊」、支招禁用提示；`App.tsx` 内部状态与「摆子工坊」导出署名保持不变（参考同款保留）。相关文档（ui-principles / interaction-patterns / user-guide / ui-sync）同步更名
- **不迁入：`AuthModal` / `AccountCenterModal` / `cloudAccountSync.ts` / `SealAvatar`**——参考自述为「零真实网络请求演示闭环」，规范标注【需后端实现】（微信 OAuth 扫码轮询、短信 OTP、四域增量同步/WebSocket）。桌面端坚持「界面不编造」原则：不提供假登录、假配额、假会员权益；棋谱库已由 Rust/SQLite 真实持久化，跨端同步待真实后端立项后再评估（含命令面板 `cmd-account` 入口）

## b5acfff（SoloPay Pro 会员收银台）桌面评估

`UI_REF` 已更新为 `b5acfff`。**结论：无可移植内容，全部改动属云端账号体系（已按上文不迁入）。**

- SoloPay（¥12/年弈客 Pro）静态收款码收银台、付费门禁（`tier === 'pro'` 拦截云同步）、备注码/尾数金额模拟核销、`xiangqix_solopay_orders_v1` 订单持久化——均叠加在 `AccountCenterModal` / `cloudAccountSync.ts` / `App` 账号接线上，依赖不存在的支付与云后端；且含「扫码 UID 自动免密登录并强制开通 Pro」的演示逻辑，与桌面「不编造数据」原则冲突
- 桌面端无对应付费/账号域，UI_REF 仅跟进指针；如未来立项真实支付与云同步，应基于真实网关（`VITE_SOLOPAY_API_BASE` 对接的服务端）与 Rust 宿主凭据存储重新设计
- **重审复核**：逐文件复查 `4b027fd..b5acfff` 全量 diff——`types/xiangqi.ts` 仅新增 SoloPay 协议类型与 `MembershipQuotaSpec.priceLabel`；`App.tsx` 全部为账号接线（tier 门禁同步状态、`#sync-uid` 自动登录云仓恢复，内含棋谱库合并与残局破关进度恢复，属四域云同步流程，非独立可移植逻辑）；`AccountCenterModal` / `cloudAccountSync.ts` 为收银台与订单核销；`.env.example` 为 SoloPay 网关配置。无账号/支付域之外的功能改动，不迁入结论维持成立

## 305a74a（支付通道 SoloPay → DoloPay 迁移）桌面评估

`UI_REF` 已更新为 `305a74ac325a0c2555a304991e284faaf5fbd9a0`。**结论：无可移植内容。** 纯改名提交（±179 行对称）：`SoloPay*` 类型/函数/环境变量（`VITE_SOLOPAY_*`）整体更名 `DoloPay*`（`VITE_DOLOPAY_*`），收银台与订单核销逻辑不变，仍全部位于已决定不迁入的云端账号/支付域；过滤账号与支付关键词后全量 diff 无任何其他改动。

> 勘误：本文件此前记录的 `b5acfff` 完整哈希有误，正确值为 `b5acfffc4645378e4053eda7558f5c6cc9ed3fa2`（UI_REF 已随本次一并修正）。

## 仍未完全同步

- chessdb 原始记录没有 `winrate` 字段时不画胜率条（只有分）
- 模板 SAD 无法映射置信度时（无命中棋子 / `max_sad = 0`）不显示百分比
- 参考 `06499f8` 的 `utils/playBotEngine.ts`（前端模拟选招、开局热度随机）**不迁入**：应手仍走真实引擎 `engineBestMove`；因此「AI 开局随机变化」不生效
- 参考 `handleGoToOpeningWorkspace` 的「标准开局起步携带主线进精练」未迁入；本仓库「去精练」仍走 `handleSwitchWorkspace('opening')`
- 参考导出元数据的 `matchedOpeningNode` / `lastMatchedOpeningInfo` 开局名回填不适用（本仓库无该开局匹配状态）

## 7b4d3fa（引擎流式 + XQF/JSON 导入 + 移动端布局）桌面评估

`UI_REF` 已更新为 `7b4d3fa`。**结论：桌面范围内的功能已全部对齐；移动端布局与前端模拟流不迁入。**

| 领域 | 7b4d3fa 内容 | 桌面状态 |
|------|--------------|----------|
| 引擎流 | `startSimulatedEngineStream`（前端模拟 info/nps/缓存） | **已对齐（真实实现）**：Rust `engine_analyze_stream` → `engine://info` 流式推送，主/副擎都走宿主，不迁 `engineSimulation.ts` |
| 引擎面板 | 限深 / 限时 / 无限模式条 + `d/seldepth/nodes/elapsed/cache` 遥测 | **已对齐**：`EnginePanel` 三档模式条（限深 18/24/30、限时 3/5 秒、无限）+ 实时 `d/selDepth/节点/耗时`；宿主新增 `go_movetime_start`，`engine_analyze_stream` 按 `thinktype` 选 `go depth` / `go movetime` / `go infinite`；`engineSearchMode` / `engineMoveTimeMs` 持久化，主副擎同步 |
| MultiPV | 流式 MultiPV 条与双擎遥测 | **已对齐**：MultiPV 1–3、双擎对比、真实 nps/深度 |
| 批量复盘 | 快析 12 层 / 精析 18 层、进度、预计剩余、停止扫描 | **行为已对齐（真实实现）**：`GameReviewProfile` 浅 8 层 / 标准 12 层、真实逐 ply 引擎评分、百分比 + ETA、可取消；档位层数按桌面引擎能力取值 |
| 复盘生命周期 | 切工作台 / 新局 / 载入名局 / 转入复盘 / 主线变更时取消旧扫描 | **已对齐**：`cancelActiveGameReview()` 统一递增 `reviewGenRef` 并停引擎；覆盖切工作台、选关、新局、载入示例/库、导入 PGN、转入复盘、主线追加、支线升主 |
| 终局入口 | 主按钮「转入复盘分析」/「复盘报告」+ 对弈额外「转入复盘并扫描」 | **已对齐**：`Board` 新增 `onTerminalExtraAction`；对弈主按钮走 `handleTransferPlayToStudy`，额外按钮走 `handleAnalyzeThisGame` 自动扫描；重开文案「再来一局 / 重摆此关 / 新开一局」 |
| 正着演示 | 直接按失误前快照生成推演支线，去掉 `setTimeout` 竞态 | **已对齐**：`handleDemoBestAlternative` 用 `piecesSnapshot` 校验合法着并一次性落支线 |
| 导入 / 备份 | `fileImportExport.ts`：XQF 解析、JSON 全库备份/恢复（合并/覆盖）、拖拽导入 | **已对齐**：`utils/fileImportExport.ts` 完整移植；导入页签支持拖拽/选择 `.pgn/.xqf/.fen/.txt/.json`，XQF 明文主变预览后「导入 XQF 至复盘分析」；棋谱库「导出备份 / 恢复备份」经 `gamesList` / `gamesUpsert` / `gamesDelete` 落 Rust/SQLite（合并按棋手/赛事/日期/结果/手数去重更新，覆盖重建库） |
| 协议类型 | `EngineSearch*` / `BatchReview*` / `ParsedImportSession` / `LibraryBackupBundle` | **已对齐**：`EngineSearchMode`、`ParsedImportSession`、`LibraryBackupBundle`、`LibraryBackupImportStrategy` 已加入；批量复盘沿用桌面 `GameReviewProfile` / 进度事件 |
| 移动端 | `index.css`、`Titlebar` 下拉、`Board` 舞台宽度、`BoardNav` 44px 热区、`EvalBar` / `MoveList` / `StatusBar` 响应式 | **不做**（按本轮范围，移动端不在桌面同步内） |

### 桌面移植完成说明

1. **引擎搜索模式条**：三档（限深 / 限时 / 无限）+ 流式遥测；宿主 `go_movetime_start` 与 `engine_analyze_stream` 的 `movetime` 分支已接，偏好重启后写回。
2. **XQF / JSON 全库备份**：XQF 仅支持明文基础格式（加密/扩展格式给出错误并建议 PGN）；备份恢复走宿主棋谱库，不写前端数组。
3. **库来源自动复盘**：不属于参考的独立待移植项——参考仅在对弈终局以 `autoReviewPreset` 触发，桌面已由 `handleAnalyzeThisGame`（转入复盘并扫描）覆盖。

### 故意不迁

- `utils/engineSimulation.ts` 前端模拟流、假 nps / 假缓存命中
- `playBotEngine.ts` 前端模拟选招与开局热度随机；应手仍走真实引擎
- 空库种子 `INITIAL_LIBRARY_GAMES`

## 未同步参考提交

- `7b4d3fa` 的桌面功能已全部同步；移动端布局（`index.css` 响应式、`Titlebar` 下拉、44px 热区等）与前端模拟流不迁入。`UI_REF` 已更新为 `7b4d3fa`。

## 故意不对齐

- **右上角无「登录 / 个人中心」入口（常见疑问）**：参考 `4b027fd` 起 Titlebar 右区新增登录按钮、印章头像（`SealAvatar`）与同步状态指示，点开 `AuthModal` / `AccountCenterModal`——桌面端**有意不迁**：该体系为零网络演示闭环（规范标注【需后端实现】），含假登录态、假云配额、假会员权益与模拟收款码收银台，与「界面不编造数据」原则冲突。桌面端待真实云后端立项后再对接；此为预期现象，非对齐遗漏
- 旋风 / 天机一键安装行：只提供皮卡鱼一键安装 + 用户自选第二可执行文件
- 假 nps、哈希占用、安装阶段、连线状态：界面不编造这些数字
- 假精准度 / 空库种子对局（不迁 `INITIAL_LIBRARY_GAMES`）
- 非 Tauri 浏览器假装分析 / 走子 / 识图成功：现在是可见错误提示
