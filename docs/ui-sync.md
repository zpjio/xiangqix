# 桌面 UI 同步

对照 `apps/desktop/UI_REF` 所记的 xiangqix-ui 提交（`00eca70`）。交互与功能以参考仓库的 `docs/PRODUCT_INTERACTION_SPEC.md` 为准。移动端不在这次范围内。

## 已对齐

- 五个工作空间：复盘分析、开局研习、残局题库、人机对弈、摆子编辑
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

## 仍未完全同步

- chessdb 原始记录没有 `winrate` 字段时不画胜率条（只有分）
- 模板 SAD 无法映射置信度时（无命中棋子 / `max_sad = 0`）不显示百分比

## 故意不对齐

- 旋风 / 天机一键安装行：只提供皮卡鱼一键安装 + 用户自选第二可执行文件
- 假 nps、哈希占用、安装阶段、连线状态：界面不编造这些数字
- 假精准度 / 空库种子对局（不迁 `INITIAL_LIBRARY_GAMES`）
- 非 Tauri 浏览器假装分析 / 走子 / 识图成功：现在是可见错误提示
