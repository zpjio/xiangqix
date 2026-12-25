# 多端账号、轻会员与云同步架构（Account & Sync）

本文档定义桌面端 `xiangqix`、移动端 `xiangqix-mobile`（微信小程序 / H5）与后端服务 `xiangqix-server` 之间的产品边界、账号体系、会员分层与同步协议。

> **当前状态（桌面已接入）**：同步协议 crate（[xq_sync_proto](../crates/xq_sync_proto)）、11 个冲突裁决 golden fixtures、服务端骨架（`xiangqix-server`）与桌面端 Schema v6 / `cloud_sync` / `Titlebar` 云朵入口 / `AccountSyncModal`（扫码、兑换、200 局 / 3 台设备、满库提示）均已落地。下列能力在本仓库桌面端仍未接入，勿与已接通的同步混为一谈：服务端 AI 识谱额度、`GET /v1/catalog/books/manifest` 云书目、分享短链 / 每日擂台、云端快照恢复界面。

---

## 一、产品原则（克制商业化）

| 原则 | 落地约束 |
|---|---|
| **本地优先（Local-First）** | 引擎分析、人机对弈、复盘标注、本地 SQLite 棋谱库与错题本**永远不强制登录**，离线完整可用，不弹开屏登录窗。**连线例外**：需登录后使用（见下表）；观棋对免费账号开放，自动走棋为付费会员能力 |
| **登录 = 让数据跟着人走** | 账号的核心价值是跨端同步，免费账号即可体验同步、云端基础能力与连线观棋 |
| **会员 = 有服务端持续成本的增值** | 对消耗服务器存储、算力或持续维护成本的能力，以及高风险自动走棋，设置会员权益：大额同步、整局分析结果同步、云端谱库月度更新、AI 识谱高额度、云端快照、连线自动走棋 |
| **永不收回本地能力** | 会员到期后，**本地棋谱不删除、已下载的云端谱库继续永久可用**（仅停止接收新版本更新），超出免费同步额度的棋谱保留在本机并标记为「仅本地」；自动走棋随会员失效降为观棋 |
| **不做注册锁与假入口** | 遵守 [desktop-parity.md](desktop-parity.md) 与 [v1-release.md](v1-release.md)：不做 HWID/注册卡密，服务端真实可用前不在前端展示空壳登录或收银台弹窗 |
| **轻量引导** | 同一提示 30 天内最多展示一次且支持「不再提示」；绝不使用红点轰炸、倒计时焦虑或开屏拦截 |

---

## 二、功能分层矩阵

| 能力 | 未登录 | 免费账号 | Pro 月/季卡（`member`） | Pro 年卡 / 终身（`member_yearly`） |
|---|---|---|---|---|
| 分析 / 对弈 / 本地整局复盘 / MultiPV 3 / 本地图片识局 / 本地棋谱库 / 错题本 / `chessdb.cn` 云库 | ✅ 完整无限 | ✅ 完整无限 | ✅ 完整无限 | ✅ 完整无限 |
| AI 教练（BYOK 自配 Key / 本地 Ollama / MCP） | —（需登录） | ✅ 免费不限次 | ✅ 免费不限次 | ✅ 免费不限次 |
| AI 教练（官方云端免配置） | — | 3 次/日 + 算力点 | 15 次/日 + 算力点 | 30 次/日 + 算力点 |
| 桌面双引擎并行对照 | — | — | ✅ | ✅ |
| 连线·窗口观棋（含建议箭头） | —（需登录） | ✅ | ✅ | ✅ |
| 连线·摄像头俯拍观棋 | — | — | ✅ | ✅ |
| 连线·自动走棋 | — | — | — | ✅（另需风险告知与会话确认） |
| 直播 AI 讲棋推流（OBS / 数字人 / Webhook） | — | — | — | ✅ |
| 棋谱跨端同步（PC ⇄ 小程序 ⇄ Web） | — | ✅ **200 局** | ✅ **5,000 局** | ✅ **5,000 局** |
| 文件夹 / 收藏 / 错题本 / 白名单外观偏好同步 | — | ✅ | ✅ | ✅ |
| 可同步登录设备数 | — | **3 台** | **5 台** | **5 台** |
| 整局分析结果（`review_json` 局势图）同步 | — | — | ✅ | ✅ |
| 云端精选谱库 | 内置版本 | 基础频道（季度更新） | 专业频道（月度更新） | 专业频道（月度更新） |
| 移动端服务端 AI 拍照 / 截图识谱 | — | 5 次 / 天 | 100 次 / 天 | 100 次 / 天 |
| 移动端棋艺积分（支招 / 复盘 / 残局提示） | 免费 5/3/5 + 积分 | 免费 5/3/5 + 积分 | ✅ **全端免积分** | ✅ **全端免积分** |
| 云端快照与历史恢复 | — | — | 保留 30 天 | 保留 30 天 |
| 分享短链 / 每日擂台榜 | — | ✅ | ✅ | ✅ |

> 额度参数全部托管在服务端 `plans` 表，运营可热调整，客户端无需发版。

### 轻量登录引导触点

1. **首次启动**：零登录弹窗。
2. **状态入口**：桌面标题栏右侧 / 移动端个人中心仅保留低打扰状态位（未接入或未登录时为「云同步：未开启」），点击打开说明卡。
3. **满 10 局温和提示**：本机棋谱库首次满 10 局时，在库内底部显示一次性内联条：「登录后，手机小程序也能同步查看这些棋谱」，提供「登录 / 不再提示」。
4. **云能力按需触发**：点击 AI 识谱、云端谱库更新或分享短链等强依赖服务端的能力时，就地弹出可取消的说明 Sheet。
5. **额度与会员触达**：仅当达到 200 局上限或点击会员专属能力时提示，并明确说明「超出部分仍安全保存在本机」。

---

## 三、身份认证与个人主体策略

结合中国大陆阿里云基础设施与个人主体起步的实际约束，身份体系按如下方式演进：

1. **账号模型（`users` 1—N `identities`）**
   - 微信小程序一键登录（`wechat_weapp`）：个人主体小程序直接使用 `{appid}:{openid}` 作为 `provider_uid`，无需等待微信开放平台企业认证的 `unionid`。
   - **桌面端 / Web 端微信扫码登录（主力方式）**：桌面端请求服务端生成**小程序码**（`wxacode.getUnlimited`，`scene = ticket_id`）→ 用户用微信扫码进入小程序确认页 → 点击确认授权 → 桌面端长轮询领取同一 `user_id` 的令牌。无需申请开放平台网站应用，同时让桌面用户天然与微信小程序账号同源打通。
   - **邮箱绑定（找回凭证）**：邮箱验证码（`email`，阿里云邮件推送 DirectMail）用于已登录账号的绑定/换绑（`POST /v1/auth/email/send` 带 `purpose=bind` → `POST /v1/me/email/bind`）。`purpose=login` 与 `/v1/auth/email/verify` 仍保留在契约中，由 `/v1/meta.features.emailLoginEnabled` 门控（默认关闭，禁止用验证码新建空邮箱账号）。手机号短信（`phone`）接口保留在协议中，由 `features.smsLoginEnabled` 控制展示。
   - **平滑升级路径**：后期完成企业主体与微信开放平台绑定后，服务端可将新增的 `wechat_union` 身份无缝关联至原有 `user_id`，客户端零迁移成本。

2. **令牌与合规边界**
   - Access JWT（15 分钟短效）+ Refresh Token（30 天，每次刷新轮换并检测重放；数据库仅存 SHA-256 哈希）。
   - 桌面端 Refresh Token 存入系统钥匙串（`keyring`），HTTP 请求由 Rust 宿主（`reqwest`）直接发出，**绝不落入 WebView `localStorage`**。
   - 遵循 PIPL：登录前须显式勾选《隐私政策》《用户协议》；支持账号数据导出及 15 天冷静期注销；小程序端按 `/v1/meta` 返回的 `features.redeemUiEnabled` 控制兑换入口显隐，避免个人主体虚拟商品审核风险。

---

## 四、同步协议（`crates/xq_sync_proto`）

### 1. 同步实体与冲突策略

| `entityType` | 来源 | `entityId` | 冲突裁决策略 |
|---|---|---|---|
| `game` | 桌面 `games`（**排除** `source = 'history'`）/ 移动 `savedGames` | UUID 字符串 | **分歧保留双份**（`cc-<uuidv5>`）；编辑胜过删除（复活） |
| `folder` | `folders` | 既有字符串 ID | LWW（按时钟钳制后的 `(clientUpdatedAt, deviceId)`） |
| `bookmark` | `bookmarks` | UUID | LWW |
| `mistake_card` | `mistake_cards` / `mistakeBook` | 既有字符串 ID | 内容字段 LWW；`review.count` 取最大值；SRS 复习进度取 `lastReviewedAt` 较新一方 |
| `pref` | 白名单外观偏好（主题、棋盘、棋子、音效、坐标等） | `pref:<key>` | LWW（**引擎路径、窗口尺寸、自动连线设置永不同步**） |
| `kv` | 移动端训练进度（Phase 2） | `kv:<ns>:<key>` | LWW |

### 2. 跨端规范棋谱载体（`GamePayloadV1`）

两端棋谱在同步层统一采用 `GamePayloadV1`：
- `pgn`：标准 **PGN-XQ** 文本（含嵌套 RAV 变着、注释与 `[%cal]` 标注），作为 Rust `xq_pgn` 与移动端 TS 解析器的共同语言；
- `fingerprint`：`game_fingerprint(start_fen, mainline_uci)` 生成的 32 位十六进制摘要，用于首登合并与多端去重；
- `review`：整局分析评分数据，非会员推送时服务端自动剥离并在响应 `droppedFields` 中声明 `"review"`（本地分析结果保留不删）；
- `conflictOf`：冲突副本指向原 `entityId`，标题自动追加 `（冲突副本）`。

### 3. 推送 / 拉取流程与核心不变量

- 服务端为每个用户维护单调递增的 `users.sync_seq`，每次写入生成严格递增的 `serverVersion`。
- **推（`POST /v1/sync/push`）**：每次最多 200 条 `Mutation`，携带 `mutationId`（30 天幂等表防重）与 `baseVersion`（新建为 `0`）。服务端运行 `xq_sync_proto::policy::resolve` 并逐条返回 `applied | merged | conflict_copied | duplicate | superseded | rejected`。
- **拉（`GET /v1/sync/pull`）**：按 `cursor` 增量拉取 `serverVersion > cursor` 的记录（每页最多 500 条）。支持 `mode=full | summary`：微信小程序受 10 MB 本地存储限制，默认使用 `summary` 模式拉取元数据，打开对局时再按需调用 `GET /v1/sync/records/{entity_type}/{entity_id}`。
- **客户端核心不变量**：**先推本地脏行，再拉远端增量；拉取落库时跳过本地仍标记为脏的行**。

### 4. 首登合并与账号切换

- 本机已有棋谱库对局时，扫码登录批准后**先不落库会话**，弹出二选一：
  - **合并入云端账号**：`cloud_prepare_account_switch(mark_dirty=true)` 后 persist，再 `syncNow`（推本地脏行；`fingerprint` 去重命中返回 `duplicate` 并重映射本地 `entityId`）。
  - **保留仅本地离线副本**：`cloud_prepare_account_switch(mark_dirty=false)` 后 persist，再 `syncNow`（只拉新账号云端数据，不上传本机棋谱库）。
- 退出登录清除会话令牌与 `cloud.user_id`，但保留 `cloud.last_linked_user_id`：同一账号再次扫码登录时不弹窗；换账号且本机有棋谱库时才二选一。无本地棋谱库时可无弹窗直接登录。
- 弹窗提供「取消登录」以丢弃 pending auth，不改动本机棋谱。
- 移动端同构闸门列为后续工作（当前仍为登录后自动 sync）。

---

## 五、桌面端落地要点（Schema v6）

1. **SQLite Schema v6（避免 `revision` 回声循环）**
   - `xq_storage` 现有的 `apply_changeset` 会为导入行分配新的本地自增 `revision`（用于跨机离线文件包），不可直接复用 `export_changeset(since_revision)` 作为云同步游标。
   - `games`、`folders`、`bookmarks`、`mistake_cards` 已有 `sync_dirty INTEGER NOT NULL DEFAULT 1`、`server_version`、`sync_error`，并在 `sync_meta` 中维护云端游标与账号元数据：
     - 本地写入/删除置 `sync_dirty = 1`；
     - 云同步仅推送 `sync_dirty = 1` 且排除 `games.source = 'history'` 的记录；
     - 拉取远端记录落库时写入远端 `server_version` 并置 `sync_dirty = 0`，不触发回推；
     - 现有「导出/合并离线同步包」保持兼容。
2. **宿主模块边界**
   - 桌面端 `apps/desktop/src-tauri` 的 `cloud_sync` 模块复用 `reqwest` 与 `keyring`；React 层仅通过 Tauri Command 获取脱敏状态与触发动作，不接触 Token。
   - 视觉稿按项目规范先在 `xiangqix-ui` 验证后合入 `apps/desktop`。

---

## 六、云端开局库分发

沿用 [link-models.md](link-models.md) 的 Ed25519 签名清单规范：
1. `GET /v1/catalog/books/manifest` 返回带 `signature_hex` 的签名清单（标明 `channel: base | pro`、版本、`size`、`sha256`、`minApp`）。
2. `POST /v1/catalog/books/{id}/download` 校验账号权益后签发 10 分钟有效的阿里云 OSS 预签名 URL（免费账号可下载 `base` 频道，会员可下载 `pro` 频道）。
3. 客户端先验证清单签名，再流式下载并校验精确 `sha256` 与 `size`，内容许可适用 `XiangqiX-Asset-1.0`。已下载到本地的开局库在会员到期后仍永久可用。
