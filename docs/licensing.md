# 许可

产品：象棋X / XiangqiX。本仓库**不附带**第三方引擎二进制。

## 应用壳

- 双许可：**MIT OR Apache-2.0**（见根目录 `LICENSE-MIT`、`LICENSE-APACHE`、`NOTICE`）
- 优先 MIT/Apache 兼容依赖

## 引擎（终用户）

- **安装包不捆绑** Pikafish / NNUE
- 桌面端可提供 **一键下载**：从官方 GitHub Release 拉取到用户本机数据目录并自动配置（非随包分发）
- 若日后安装包内捆绑 Pikafish：须附 GPLv3 **源码要约**（source offer）及版本钉扎
- 不分发第三方商业象棋软件的二进制或预置方案包

## 商标与素材

- 不使用第三方商业象棋软件的商标、图标或专有资源

## 字体与图标

- 桌面 UI 使用 Google Fonts CDN 加载 Noto Serif SC / JetBrains Mono 等（SIL OFL / 各字体许可）
- 图标：**Lucide**（ISC / 兼容许可），依赖 `lucide-react`

## 脚手架参考

- **JieqiBox**：MIT，结构参考（非抄袭代码时仍尊重其许可）
- 桌面界面 UI 以 [xiangqix-ui](https://github.com/zpjio/xiangqix-ui) 为准并合入本仓库（Apache-2.0 声明文件头）；不引入其 AI Studio 专用依赖（如 Gemini SDK）
