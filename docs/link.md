# 象棋X 自动连线（Link）规范

清洁室实现；源码双许可 `MIT OR Apache-2.0`，护城河资产（官方识别模型、合成/标注数据集与成品开局库）适用 [`ASSET-LICENSE.md`](../ASSET-LICENSE.md)（`XiangqiX-Asset-1.0`）。不分发第三方商业象棋软件图包、商标或 `.skcc` / `.obk` 私有数据结构。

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
  2. **走子快慢**（仅自动走棋显示）：`Fast`（偏快）/ `Balanced`（适中，默认）/ `Calm`（偏慢）——推导思考用时与鼠标移动节奏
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
  - 顶部常驻「自动走棋运行中」警示条；
  - 全局急停热键随时暂停；
  - 执行指针动作前校验目标窗口几何与前台状态，检测到用户移动鼠标即中止并暂停；
  - 落子后 1.5s 内回验目标局面，失败最多补点一次否则暂停告警；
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
- AI 模型清单与权重下载支持 `https://xiangqix.com/models/manifest.json` 与镜像 URL，客户端使用内置 Ed25519 公钥校验清单签名，并校验 `.onnx` SHA-256。

## 验收门槛

1. **纯核确定性**：`xq_link_core` 回放测试覆盖单格噪声纠偏、动画帧过滤、漏帧两步恢复、悔棋、新局、epoch 丢弃及 `Observe` 永不产出 `Effect::Act` 不变量。
2. **视觉基准**：合成浅色/深色棋盘定位 100% 通过、逐格分类准确率 ≥ 99.5%，单应性透视往返精度满足摄像头几何要求。
3. **端到端观棋**：Windows / macOS / Linux X11 对真实棋盘窗口连线观棋 20 手以上无错手，对局结束可入库 `games.sqlite` 并进入复盘。
