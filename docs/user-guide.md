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

安装包**不捆绑**引擎。首次打开若未检测到引擎，会弹出向导：

1. 点 **一键安装并启用 Pikafish**（从官方 GitHub Release 下载到本机应用数据目录，自动校验 SHA-256 并配置）
2. 状态栏显示「引擎已启用」后即可分析

也可在 **配置 → 引擎** 使用同一按钮。若一键失败或需自选版本，点旁侧 **官方下载页**（GitHub Releases），再展开「高级」手动指定可执行文件 / EvalFile。

环境变量备选：

```bash
export XIANGQIX_ENGINE=/path/to/Pikafish
```

并将 NNUE 放在引擎同目录。Pikafish 为 GPLv3；NNUE 权重遵循其官方许可，仅供合法个人使用。

未配置引擎时，正式桌面壳**不会**静默用模拟分析顶替。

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
→ 支持天天象棋 / JJ象棋 **PC 客户端**方案（自建模板，非鲨鱼图包）。Windows 开启 `win32-capture` 后为真窗截取；其它环境为 Mock 预览。自动走棋默认关闭，需已配置引擎。详见 `docs/connect-parity.md` 与 `schemes/README.md`。

## 许可

应用壳：MIT OR Apache-2.0（`LICENSE-MIT` / `LICENSE-APACHE`）。  
自备引擎：遵循该引擎许可证（Pikafish 为 GPLv3）。
