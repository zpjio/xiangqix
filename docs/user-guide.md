# 象棋X 用户指南（v1.0）

象棋X 是跨平台象棋**分析宿主**：棋盘复盘 + 本机 UCI 引擎（推荐 Pikafish）。  
**不附带**引擎二进制 / NNUE；**不附带**鲨鱼象棋方案包。移动端与连线为预览/实验，不在本版正式交付内。

## 安装

### Windows

1. 从 GitHub Release 下载 NSIS 安装包并安装
2. 启动「象棋X」

### Linux

1. 使用 Release 中的 `.deb` 或 AppImage，或自行 `./scripts/build-desktop.sh`
2. 需系统已具备 WebKitGTK 等依赖（见打包说明）

## 配置引擎（必须）

1. 自行下载 **Pikafish** 可执行文件与 `pikafish.nnue`（遵守其 GPLv3）
2. 打开应用 → **配置引擎**（或命令面板 `Ctrl/Cmd+K` →「配置引擎」）
3. 选择可执行文件；可选填写 EvalFile（NNUE 路径）与 Threads / Hash
4. **保存并应用**

也可在启动前设置环境变量：

```bash
export XIANGQIX_ENGINE=/path/to/Pikafish
```

并将 NNUE 放在引擎同目录，或在配置里指定 EvalFile。

未配置引擎时，正式桌面壳**不会**静默用模拟分析顶替；请先完成配置。

## 第一次分析

1. 确认状态栏显示「引擎可用」
2. 侧栏选择 MultiPV / 思考方式（持续 stream 推荐）
3. 点 **开始分析**；棋盘箭头与侧栏主变会刷新
4. 走子或用 `←` `→` 复盘时，持续分析会自动重发局面

## FEN / PGN

- 侧栏粘贴 FEN → **应用 FEN**；命令面板可复制当前 FEN
- **导入 PGN**：命令面板或粘贴对话框 / 选择文件
- **导出 PGN**：复制到剪贴板

## 键盘

| 键 | 作用 |
|----|------|
| `Ctrl/Cmd+K` | 命令面板 |
| `←` `→` | 着法逐步 |
| `Home` `End` | 到开始 / 最新 |
| `F` | 翻转棋盘 |

## 常见问题

**开始分析提示未配置引擎**  
→ 打开「配置引擎」选择真实可执行文件；确认路径存在且可运行。

**引擎启动失败**  
→ 检查 NNUE / EvalFile；确认架构匹配（如 x86_64）；看状态栏错误原文。

**浏览器打开只有「预览」**  
→ `npm run dev` 无本机引擎，仅 UI 预览。请用安装包或 `./scripts/dev-desktop.sh`。

**连线面板**  
→ 配置 → 连线。默认 **观棋**：选平台/窗口并开始后，局面会镜像到象棋X 并持续引擎分析（需已配置引擎）；本机棋盘只读、不会自动点击客户端。「下一手」可纠正行棋方。  
→ **对弈识别** 模式仅同步局面；可选自动走棋（默认关）。  
→ 支持天天 / JJ **PC** 自建模板（非鲨鱼图包）。Windows + `win32-capture` 为真窗；其它环境 Mock。详见 `docs/connect-parity.md`。

## 许可

应用壳：MIT OR Apache-2.0（`LICENSE-MIT` / `LICENSE-APACHE`）。  
自备引擎：遵循该引擎许可证（Pikafish 为 GPLv3）。
