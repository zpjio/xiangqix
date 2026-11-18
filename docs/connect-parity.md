# 连线（象棋X）

清洁室实现；不发行第三方商业象棋软件的预置 `.skcc` / `Connect.dat` 方案图包。质量来自**用户本机保存的方案**。

## 管线

1. **开始连线** → 跨平台自动识窗（`detect_connect_targets`）；唯一命中则附加，0/多命中再点选
2. 若该平台已有**用户方案** → 加载最近方案并体检；不合格则自动重校准；软不合格确认后仍可连
3. 无方案 → **选窗后自动截图校准**（`connect_auto_setup`：估几何 → 采样开局模板 → 命名保存 → 开始）；几何不合格时才露出「点左下角红車」兜底
4. 截窗：`PrintWindow` / BitBlt（`win32-capture`，Windows）
5. 稳定帧 + `mintime_ms` + 可选 `wait_animate_ms` → 模板匹配 → FEN / 着法差分
6. 推送到桌面分析壳（`ConnectEvent`）
7. **模式**
   - **观棋（默认）**：每个新 `BoardFen` → 流式引擎分析；禁止自动走棋
   - **对弈识别**：可选自动走棋（`bestmove` → `SendInput` 点按或拖拽）

## 用户方案

- 根目录：应用数据 `schemes-user/`（`XIANGQIX_SCHEMES_USER` 可覆盖）
- 仓库 `schemes/` 仅空骨架 + 平台 id；**不**含可识别像素包
- CRUD：列表 / 保存 / 删除 / 导出·导入自有 **zip**（非 `.skcc`）
- **合格校验** `scheme_health`：硬失败（无模板/几何坏）禁止连线；软警告提示重采

## 静态截图识局与多尺度 ZNCC

- 入口：桌面顶栏 **编辑 → 从图片识别**
- 宿主能力检测：`connect_get_capabilities`（`detect_host_capabilities`）按系统与会话返回 `full`（Windows + `win32-capture`）或 `vision_only`（macOS / Linux），非全能力环境自动引导至截图识局
- 复用方案包模板 + `classify_board` / `classify_with_adaptive_fallback`（纯 Rust 双线性重采样 + 多尺度 ZNCC + 空白格平坦模板 SAD 混合匹配，支持 ±1px 亚像素偏移容错）；无模板时明确报错
- **置信度（confidence 0–100）**：`classify_board_with_sad` 对每个命中格记录最优模板 SAD / 混合质量 `q`，汇总取**最差命中格** `confidence = round(100 * min(q))`（一格很差则整体拉低，不做平均掩盖）。无任何命中棋子或 `max_sad = 0` 时字段缺省（`Option<u8>`），前端不显示百分比，也不编造数值。

## 平台注册

`xq_connect_win::builtin_platforms()`：

| id | 说明 | 备注 |
|----|------|------|
| `tiantian_pc` | 天天象棋 PC | P0 |
| `qq_xinxiang` | QQ新象 | P0 |
| `jj_pc` | JJ象棋 PC | P0 |
| `yitian_pc` | 弈天 | P0 |
| `yuanyou_pc` / `boke_pc` / `chinagame_pc` / `tongcheng_pc` | 元游 / 波克 / 游戏中心 / 同城游 | P1 |
| `qq_flash` / `boxiang_sim` | Flash / 模拟器 | 实验 |
| `jj_mini` / `weile_mini` / `tiantian_mini` | 小程序宿主启发式 | 实验；无协议破解 |
| `custom` | 任意窗口 | 兜底 |

字段：`assume_animation`（默认等动画）、`experimental`。

## 稳健性（清洁室）

| 能力 | 状态 |
|------|------|
| 稳定帧闸门 `stable_frames` | 已实现 |
| `mintime_ms` | 已实现 |
| `wait_animate_ms` + 平台默认 | 已实现 |
| `forbidminimized` | Win32 `IsIconic` |
| antishade lite（过暗/过曝） | Win32 附加后开启 |
| 双角标定（格宽高不同） | `geometry_from_a0_i9` |
| 锁定客户区尺寸 | 方案字段 + 轮询提示 |
| 点按 / 拖拽走棋 | `move_gesture` |
| 识别预览缩略图 | `connect_preview_frame` |
| HWND 丢失自动重连 | 部分（状态提示；完整重连后续） |

## 配置字段（XiangqiX / UCI）

| 能力 | XiangqiX |
|------|----------|
| 左键点目标棋盘 | `connect_arm_pick_window` |
| 靶心拖到左下角車 | `connect_arm_pick_origin` / 双角 |
| 用户方案持久化 | `schemes-user` + zip |
| 自动走棋点击间隔 | `click_interval_ms` |
| mintime / 等动画 / 禁止最小化 | 已建模 |
| VIP 模糊 / SubImg / 协议防封 | **非目标** |

## 本仓库

- crate：`xq_connect_win`
  - [x] 事件合同 `ConnectEvent`
  - [x] `MockCapture` + SAD 模板匹配（单测）
  - [x] `ConnectSession`（方案 / 标定 / 稳定 poll / play_uci）
  - [x] 全平台注册 + 用户方案 CRUD + 体检
  - [x] 开局自动判先后手
  - [x] 选窗后自动截图校准 + 红車失败兜底 + 我的方案
  - [x] `estimate_board_geometry` / `ConnectSession::auto_setup`（合成开局单测）
  - [x] Tauri `connect_*`（含 auto_setup / detect / health / zip / preview）

## 产品说明

- **Windows** + feature `win32-capture`：真窗截取、点选与点击
- **Linux/macOS** 或未开 feature：MockCapture 预览；点选返回明确错误
- **观棋**：镜像 + 持续分析，不点客户端
- **对弈**：自动走棋默认关；需引擎已配置
- 移动端：不做连线（见 `mobile-scope.md`）

## 验收门槛

自采模板，固定窗口尺寸下连续 **20** 手：格子分类 + FEN/着法差分正确率 ≥ **90%**（18/20）。

- [x] 合成帧单测：`synthetic_twenty_move_accuracy_gate`
- [x] 稳定帧 / 双角 / 跨平台 detect 单测
- [ ] Windows 真窗持续验收：天天 / JJ / QQ新象 各「开始连线 → 自动校准或加载方案」；20 手识别门槛（需 Windows 真机勾选）

真窗验收记录建议写入方案目录旁 `acceptance.md`：模板哈希、客户区尺寸、`BoardGeometry`、失败截帧。

## 非目标

- 发行第三方商业象棋软件的预置图包 / 商标；导入 `.skcc` 格式
- 小程序 **网络协议** 接入或破解；对战平台反作弊规避
- 复刻第三方专有连线二进制布局 / 色带算法原文
- 官方捆绑全平台预置像素包
