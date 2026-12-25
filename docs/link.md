# 象棋X 自动连线（Link）规范

清洁室实现；源码许可 `Apache-2.0`，护城河资产（官方识别模型、合成/标注数据集与成品开局库）适用 [`ASSET-LICENSE.md`](../ASSET-LICENSE.md)（`XiangqiX-Asset-1.0`）。不分发第三方商业象棋软件图包、商标或 `.skcc` / `.obk` 私有数据结构。

## 管线与架构

```text
截窗 (xq_link_capture)
  → 棋盘定位与识别 (xq_link_vision: 网格检测 + 模板 ZNCC/色相 + 可选 AI YOLO 融合；跟谱以「上次确认盘面」为先验，用格残差纠偏，不依赖特定第三方棋盘皮肤或动画时长)
    → 坐标映射 / FEN / 合法性校验 (BoardGeometry 单应性 + xq_rules)
    → 规则防抖与棋局跟踪 (xq_link_core: 合法着法最大似然解码 + 动画过滤 + 悔棋/新局/Resync)
  → 决策链 (xq_book 本地库 → xq_cloudbook 云库 800ms → 独立 UCI 引擎 + Ponder)
  → 动态时间控制 (TimeManager: 局时/加秒/步时/读秒 + 复杂度伸缩 + p95 延迟补偿)
  → 节律与走棋控制 (Pacer 缓动曲线 + xq_link_input 前台指针 + 落子后回验)
```

运行时采用 **Actor + 纯函数核心**：`Session::handle(Input, now_ms) -> Vec<Effect>` 不做 IO 与阻塞；`capture` 与 `vision` 间采用容量为 1 的最新帧槽防止积压；每次确认新局面递增 `epoch`，丢弃过期引擎/云库/执行器回报。

## 模式与极简设置

- **日常设置**（登录后即可一键连线；模式置于面板顶部）：
  1. **模式**：`Observe`（观棋，**默认**；识别同步到拆棋复盘，开启拆棋实时 MultiPV 分析双方着法，不指定「我方」、不操作鼠标；本地可拆变着，主谱后台继续收外部着法，「回主谱」跳到最新同步手）/ `AutoPlay`（自动走棋，需指定我方执色，由连线侧 UCI 决策）。旧配置中的 `Assist` 在加载时归一为 `Observe`。观棋停用连线侧引擎搜索，避免双引擎抢资源；建议着法以 MultiPV 箭头展示，连线条不显示 UCI 文本。
  2. **思考节奏**（仅自动走棋显示）：`Fast`（快棋 ≤3.5s）/ `Balanced`（均衡 ≤7.5s，默认）/ `Calm`（全力 ≤14s）——推导思考用时与鼠标移动节奏；正常完局若在快棋/均衡档下和棋或落败（非超时），终局条会温和提示一键切换至「全力」
  3. **开局库优先**：开 / 关（默认开启，前 20 手优先查本地 `.xqbook.sqlite` → 云库 → 引擎）
  4. **识别增强**：`Auto`（自动混合）/ `TemplateOnly`（纯模板）/ `AiEnhanced`（AI 增强）
- **校准**：局面不同步或跳跃时打开「校准与预览」——对照预览与朝向 → 等棋子识别就绪后点「同步当前画面」（开局/中局均可，按外部窗口识别结果对齐；象棋X拆棋被拉齐后持续跟谱，无需在象棋X追着摆子）。外部**新开一局**或**切换到其它对局**且识别稳定时会自动跳转同步。FEN/采样收在高级里。观棋校准无「我方」；自动走棋校准需选执色。
- **高级设置折叠区**：时控细项、开局库上限手数/策略、Ponder、全局急停热键（默认 `CmdOrCtrl+Alt+P`）、点按/拖拽手势、按需 AI 模型管理与镜像 URL、PGN 构建本地开局库、Profile ZIP 导出/导入、本机数据集自动标注导出。

## 账号门控与自动走棋风险边界

- **登录后可用**：未登录禁止 `link_start` 与启用连线模式（宿主硬门控；UI 显示 Lock 并引导账号弹窗）。免费账号可观棋。
- **自动走棋仅付费会员**：`planCode !== "free"`；宿主在 `link_set_mode` / `link_set_config` / `link_confirm_autoplay_session` 统一裁决（`link/access.rs`），登出或权益降为免费时强制停会话或降为观棋。
- **默认观棋**：任何未确认的会话严格禁止产生输入动作（`Effect::Act`）。
- **开启 AutoPlay 门控顺序**：
  1. 已登录且付费会员（宿主校验）；
  2. 首次开启需完整阅读风险告知（含第三方平台协议违约、检测、限制或封号风险及责任自负声明）并显式接受（持久化版本化 `AutoPlayRiskAck`）；
  3. 每次新会话进入或切换至 `AutoPlay` 需再次做会话内确认。
- **运行护栏**：
  - 顶部常驻全局单行连线会话条（整合自动走棋警示护栏、急停快捷键提示，以及暂停/继续、校准、设置、断开控制）；
  - 全局急停热键随时暂停；
  - 执行指针动作前校验目标窗口几何与前台状态；人工移动鼠标不触发中断暂停，落子前自动重新接管光标至落点并支持回验补点；
  - 棋盘遮挡/弹窗防误点护栏：若在落子前检测到局部大面积像素漂移或低置信格异常（疑似外部和棋/悔棋弹窗或半透明遮罩），自动暂缓点击并中止待执行落子；连续帧恢复清晰后自动续走，持续遮挡超时则安全暂停；
  - 自动走棋终局默认暂停：一局结束后检测到外部开新局时先同步开局盘面并进入暂停，需手动继续或开启高级设置「新局自动继续走棋」（默认关闭；绝不自动点击外部「再来一局」按钮）；
  - 落子后 4s 内回验目标局面（含超时后 2.5s 宽限帧，失败最多补点 2 次并在兜底期继续追赶 9s），仍未就位则安全暂停告警；
  - 摄像头 / 全屏监视 / Portal / 回放源强制锁定为观棋（无绑定窗口则无法校验前台），仅窗口源可自动走棋；
  - Linux：有 `DISPLAY`（含 XWayland）时走 X11 指针驱动；纯 Wayland 无 `DISPLAY` 时拒绝注入并在 UI 展示 `input_note`。
- **显式非目标**：不包含反作弊规避、隐藏进程或窗口、内存读取、网络协议破解、驱动级或虚拟硬件输入、硬件指纹伪造以及无限自动续盘挂机。

## 平台能力矩阵

| 能力 | Windows | macOS | Linux X11 | Linux Wayland |
|---|---|---|---|---|
| 窗口枚举与全屏 | ✅ Win32 API | ✅ CoreGraphics | ✅ `x11rb` | ⚠️ 全屏/Portal |
| 后台/遮挡截屏 | ✅ `PrintWindow` / BitBlt | ✅ `CGWindowListCreateImage` | ⚠️ 视合成器 | ⚠️ `wayland` 特性 |
| 前台走棋输入 | ✅ `SendInput` | ✅ `CGEventPost`（需辅助功能） | ✅ XTEST | ❌（降级观棋） |
| 授权引导 | UIPI 提示 | 屏幕录制 + 辅助功能引导 | — | — |
| 摄像头接口 | `SourceSpec::Camera` stub（架构预留） | 同左 | 同左 | 同左 |

## 品牌出处与资产保护

- 本机配置文件、模板包、本地 `.xqbook.sqlite`、自动标注 sidecar 与模型清单均写入 `brand: "xiangqix.com"` 与 `asset_license: "XiangqiX-Asset-1.0"`。
- AI 模型清单与权重下载默认走内网代理 `https://api.xiangqix.com/v1/download/models/manifest.json`（备用源 GitHub `models-v1`）；支持自定义镜像 URL，官方 OSS 直链会被改写为代理。客户端使用内置 Ed25519 公钥校验清单签名，并校验 `.onnx` SHA-256，禁止直连 OSS 公网下载权重。

## 验收门槛

1. **纯核确定性**：`xq_link_core` 回放测试覆盖单格噪声纠偏、动画帧过滤、漏帧两步恢复、悔棋、新局、epoch 丢弃及 `Observe` 永不产出 `Effect::Act` 不变量。
2. **视觉基准**：合成浅色/深色棋盘定位 100% 通过、逐格分类准确率 ≥ 99.5%，单应性透视往返精度满足摄像头几何要求。
3. **端到端观棋**：Windows / macOS / Linux X11 对真实棋盘窗口连线观棋 20 手以上无错手，对局结束可入库 `games.sqlite` 并进入复盘。

## 6. 跨平台强化架构与校准诊断

1. **统一采集坐标契约 (`xq_link_capture`)**：`CapturedFrame` 携带 `input_map: ScreenMap` 与 `CaptureHealth`，消除各平台帧图像素空间与输入屏幕坐标系换算分歧；Windows 端启用 RAII `PER_MONITOR_AWARE_V2` DPI 感知、DWM 真实窗口边框裁剪、`BitBlt` 前台直采与 `PrintWindow` DPI 虚拟化兜底；Linux 端补齐 `WM_CLASS` 进程名与 `MapState::VIEWABLE` 检测。
2. **统一物理输入引擎 (`xq_link_input`)**：三端统一收敛至 `ActuatorEngine<B>`（`PlatformBackend`），内置前台激活轮询等待（900ms + 160ms 窗口落稳）、首击安全焦点唤醒、单调时钟节拍、光标回收以及仅点目标格 `build_target_only_click_plan`。
3. **三层自适应免模板识别 (`xq_link_vision`)**：
   - Stage A：9×10 网格透视定位 + 逐行/逐列脊线偏移微调（吸收非均匀河界宽窄差），静态窗口下 `RoiTracker` 保持锁定不重拟合漂移；
   - Stage B（`skin.rs`）：基于「>=58 空交点」不变式与外环底色（`r ∈ [0.22, 0.34] * pitch`）+ 内区对比墨色 Lab 提取，聚类棋盘与红黑阵营，生成基于原型的跨阵营硬门控并按 `<app_key>/<skin_fingerprint>` LRU 缓存；
   - Stage C（`template.rs` / `glyph_prior.rs`）：单次 `32×32` 扩窗粗到细二维滑窗平移不变 ZNCC（自适应 `±9.3% pitch` 吸收 2.5D 透视与落子微偏）+ Schema v4 模板库（`TemplateOrigin` 分级防止零样本或残缺样本覆盖已验证开局 15 类黄金模板）+ 占格独立置信度（去空位稀释）；
   - 五阶段结构化诊断 `RecognitionReport`（`CaptureError` / `GridNotFound` / `LearningSkin` / `PieceUncertain` / `RuleInvalid` / `Ready`）透传至「校准与预览」四步状态条与高亮问题格，支持点击任意交点实时纠错与四角网格微调（`link_correct_preview_squares`）。
4. **遮挡/特效分级与智能回验 (`xq_link_core`)**：
   - `BoardVisibility` 区分 `Clear`、`TransientEffect`（吃子/将军特效静默顺延 <=2.5s，不误报遮挡、不触发 30s 暂停）与 `Occluded`（静态持续 >=1.5s 才告警，30s 超时暂停 `BoardOccluded`）。
   - 解码与追踪加入「棋子材质守恒」校验与原地变异噪声抑制；`<10` 格变更不再误触发 `ForeignBoardDetected`，`AutoPlay` 切桌同步后默认暂停 `BoardSwitched`。
   - `SmartVerify` 内置定向 1-ply / 全量合法对手秒应 2-ply 校验；`MoveRejectedByClient` 严格要求源格棋子尚未离开（避免已成功落子后误报）；非重置型「重新识别」（`Command::ReconcileVision`）优先按占格与合法路径软对齐，保护已追踪残局身份与走法历史。
