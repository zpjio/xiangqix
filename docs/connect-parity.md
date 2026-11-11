# 连线行为对标（V2.5.3 → 象棋X）

清洁室实现；不发行鲨鱼预置 `.skcc` / `Connect.dat` 方案图包。

## 管线

1. 选择**平台**（`tiantian_pc` / `jj_pc` / `custom`；可扩展）与方案目录
2. **选窗**（对标鲨鱼「左键点目标棋盘」）：
   - **自动检测**：标题启发式 **或** 进程名（`process_names`）→ 唯一命中则附加
   - **点选目标窗**：武装后左键 → `GetCursorPos` + `WindowFromPoint` + `GetAncestor(GA_ROOT)`
   - 高级：HWND 短列表后备
3. **标定**：点左下角「車」中心 → 客户区坐标反推 `origin`（格宽用方案默认）；或高级区手填
4. 截窗：`PrintWindow` / BitBlt（`win32-capture`，Windows）
5. 找图 / 模板匹配 → 局面 FEN / 着法差分
6. 推送到桌面分析壳（`ConnectEvent`）
7. **模式**
   - **观棋（默认）**：每个新 `BoardFen` → 流式引擎分析；禁止自动走棋；本机棋盘只读
   - **对弈识别**：仅镜像局面；可选自动走棋（`bestmove` → `SendInput`）
8. 行棋方：`connect_set_side` / UI「下一手」纠正 FEN 中 `w`/`b`（观战评分依赖）

## 静态截图识局（非 HWND）

- 入口：桌面顶栏 **编辑 → 从图片识别**（命令面板同名）
- 复用方案包模板 + `classify_board`；`connect_pick_board_image` / `connect_classify_image`
- 仅面向客户端截图；实体照片 / 透视矫正非本管线目标
- 无模板或匹配棋子过少时返回明确错误，不静默空局

## 平台注册

`xq_connect_win::builtin_platforms()`：

| id | 说明 |
|----|------|
| `tiantian_pc` | 天天象棋 PC；标题 + 进程名占位（如 `QQXiangqi.exe`） |
| `jj_pc` | JJ象棋 PC；标题 + 进程名占位（如 `JJChess.exe`） |
| `custom` | 任意窗口；无过滤 |

新增客户端：加平台描述符（`window_matchers` / `process_names`）+ `schemes/<id>/` 骨架。

## 方案格式

见仓库根 [`schemes/README.md`](../schemes/README.md)：

- `manifest.json`：`name` / `platform` / 可选几何 / `templates[]`（piece → `*.pgm`）
- 灰度 PGM（P5）；由「开局采样模板」或手工写入
- 环境变量 `XIANGQIX_SCHEMES` 可改方案根

## 配置对照（`[connectset]` 精神）

| Shark | 象棋X |
|-------|--------|
| 左键点目标棋盘 | `connect_arm_pick_window` + `connect_poll_pick` |
| 靶心拖到左下角車 | `connect_arm_pick_origin`（轻量一键） |
| `curconnect` / name | 平台 id + 方案目录 |
| 自动走棋点击间隔 | `click_interval_ms`（UI / `connect_set_click_interval`） |
| `mintime` / `antishade` / `forbidminimized` | 未全量建模；后续按需 |

## 本仓库

- crate：`xq_connect_win`
  - [x] 事件合同 `ConnectEvent`
  - [x] `MockCapture` + SAD 模板匹配（单测）
  - [x] `ConnectSession`（方案 / 标定 / poll / play_uci）
  - [x] 平台注册 + 方案包加载 + 开局采样
  - [x] 进程名 / 标题过滤 + 点选 HWND / 点車标定
  - [x] `BoardInput` / Mock + Win32 `SendInput`
  - [x] 真实 Win32 `PrintWindow` / BitBlt / `EnumWindows`（`win32-capture`）
  - [x] IPC 常驻进程 `xq-connect`（stdio JSON lines）
  - [x] 桌面连线面板（自动检测 / 点选 / 标定 / 观棋·对弈 / 自动走棋）
  - [x] Tauri `connect_*` 命令（`DynCapture` Mock|Win32；`connect_set_side`）

## 产品说明

- **Windows** + feature `win32-capture`：真窗截取、点选与点击
- **Linux/macOS** 或未开 feature：MockCapture 预览；点选返回明确错误
- **观棋**：镜像 + 持续分析，不点客户端；观战窗布局若异于对局，请重新标定
- **对弈**：自动走棋默认关；需引擎已配置
- 移动端：不做连线（见 `mobile-scope.md`）

## 验收门槛

自采模板，固定窗口尺寸下连续 **20** 手：格子分类 + FEN/着法差分正确率 ≥ **90%**（18/20）。记录模板哈希、窗口客户区尺寸与 `BoardGeometry` 于方案目录；失败局保留截帧。

- [x] 合成帧单测：`synthetic_twenty_move_accuracy_gate`（`xq_connect_win`）
- [x] 进程名过滤 / `origin_from_a0_center` 单测
- [ ] Windows 真窗：天天 PC、JJ PC 各「自动检测或点棋盘 → 点車 → 开始」；20 手识别门槛

## 非目标

- 发行鲨鱼预置图包 / 商标
- 小程序 / 模拟器专用路径（本阶段目标为 **PC 客户端**）
- 网络协议级「接入」对战服
