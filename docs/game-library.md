# 历史对局与棋谱库

象棋X 把三层能力拆开，并在桌面端以三栏归档工作台融合「内置典籍目录 + 本机 SQLite 棋谱库 + 私人开局树 / 错题本」：

| 层 | 作用 | 实现 |
|----|------|------|
| **历史对局 / 自存棋谱** | 自动与手动保存的个人对局（含完整嵌套着法树） | `games.sqlite`（Tauri，`tree_json` / `review_json` 列与 `X-XiangqiX-FinalFen` / `Material` / `MovesData` / `Folders` / `Tags` 等扩展头信息） |
| **内置典籍目录** | 31 局精选名局、古谱残局与开局示例（支持收藏/文件夹/标签本地覆写，un-reviewed 精准度显示 `—`） | `catalogRegistry.ts` + `utils/storage.ts` |
| **收藏 / 文件夹** | `pinned=1` 与自定义文件夹分组 | 当前局「收藏」/ 库列表「收藏」/ 自定义文件夹 CRUD |
| **多源开局库** | 局面 → 候选着 | 内置 81 节点镜像树 / 私人聚合适用树 / `.bin`・`.obk` 外挂库 / 可选云库（`xq_cloudbook` / `chessdb.cn`） |

侧栏「棋谱」仍表示**当前会话**的着法树（`MoveTreeState`），不浏览全库。

## 格式

- 交换：xqbase **PGN-XQ**，标签含 `[Game "Chinese Chess"]`、`Red`/`Black`、`Format "ICCS"`；支持嵌套 `( ... )` RAV 变着及 `[%cal]` / `[%csl]` 手绘标注与 `$1~$6` / `{...}` 批注
- XQF 导入：支持 `0x80`（有续着）/ `0x40`（有变着）标志位的 DFS 变着树解析
- 内部着法：UCI/ICCS 无连字符（`h2e2`），与引擎一致；解析时接受 `H2-E2`
- 多局与批量导入：棋谱库支持一次多选 `.pgn` / `.xqf` / `.fen` / `.txt` 批量导入并按对局指纹去重（`utils/libraryRepository.ts`）

## 桌面入口

命令面板（`Ctrl/Cmd+K`）与顶栏：

- 打开棋谱库（`Library` 三栏工作台：左侧文件夹/状态/子力筛选 + 中栏缩略棋盘与搜索/同形检索/错题本 + 右栏元信息与详情预览）
- 保存棋局 / 另存到棋谱库 / 收藏棋局
- 批量导入 / 导出备份（`xiangqix_library_backup_<date>.json`） / 恢复备份（合并去重或覆盖）
- **搜同形局**（`positionSearch.ts` + SQLite `game_positions` Zobrist 倒排索引）：按当前盘面（含左右镜像同形）在棋谱库全部对局（含变着节点，不设前端 500 局截断且支持排局/对弈模式）中反查出处并直跳对应手数
- **错题本与盲走特训**（`MistakeVault`）：收录并回顾复盘失误着，支持盲走特训纠错（真实历史着与失误前盘面评分来自会话 / 已保存评分）

从库打开的对局若为 SQLite 记录会绑定 `activeLibraryGameId`（写回同一行）；内置目录项支持收藏/标签/文件夹自定义及「编辑后另存为个人对局」。

`games.sqlite` Schema v5：`games`（含 `tree_json` / `review_json`）、`game_positions` 局面索引、`folders`、`mistake_cards`（软删除 + revision）、`game_folder_links` 多对多关联（随对局写入/删除及文件夹 `upsert`/`replace` 自动同步）；支持批量写入 `games_upsert_batch`、`folders_upsert` / `folders_delete` / `folders_replace`、`mistake_cards_replace` 以及离线增量同步 `export_changeset` / `import_changeset`。列表默认走 `games_list_summaries`（无大字段，支持 `limit` + `offset` 分页）；私人开局统计走 `games_opening_stats`。

## 存储位置

应用数据目录下 `games.sqlite`（与引擎安装目录同属 `app_data_dir`）。首次启动桌面端会将 `localStorage` 中的自定义文件夹与错题本幂等迁入 SQLite；内置目录个人标签覆盖仍存 `localStorage`（`utils/storage.ts`）。

## 棋谱分析落库

整局棋谱分析完成后，可把评分写入同行的 `review_json`（见 [game-review.md](game-review.md)），同时将精准度与着法质量同步至扩展头信息。打开对局时若有该字段则恢复局势图，无需重算。

## 备份与本地文件导入

- **导入本地文件**：导入弹窗「导入至复盘」及根窗口拖拽支持 `.pgn`、`.fen`、`.txt`、`.xqf`、`.json`；文本自动识别 UTF-8 与 GB18030，XQF 解析含完整变着树。棋谱库内支持批量导入与指纹去重
- **全库 JSON 备份与离线同步**：棋谱库顶栏「备份与同步」菜单下提供「导出全库备份」（下载 JSON，`schemaVersion: 2`，兼容 v1，含棋谱列表、自定义文件夹与错题本）、「从备份恢复」（合并去重或覆盖重建，SQLite 记录经 `gamesUpsertBatch` / `gamesDelete` / `foldersReplace` / `mistakeCardsReplace` 落库），以及桌面端「跨设备离线同步」（导出/合并同步文件，冲突自动保留双份）

## 非目标（本阶段）

- MXQ / CHE / CBL 原生读写；XQF / `.bin` / `.obk` 只读解析，不写回
- 本地 `.bin` / `.obk` 开局库编辑器
- 云同步客户端接入（协议与架构见 [account-sync.md](account-sync.md)，Phase 1 接入）
- 移动端与小程序完整棋库（独立仓库开发）
