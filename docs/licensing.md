# 许可

产品：象棋X / XiangqiX。本仓库**不附带**第三方引擎二进制。

## 应用壳

- 双许可：**MIT OR Apache-2.0**（见根目录 `LICENSE-MIT`、`LICENSE-APACHE`、`NOTICE`）
- 优先 MIT/Apache 兼容依赖

## 连线视觉模型、数据集与开局库资产

- 护城河非代码资产（`xiangqix.com` 发布的识别模型权重、训练数据集与合成器参数、成品开局库 `.xqbook.sqlite`）适用独立许可 [`ASSET-LICENSE.md`](../ASSET-LICENSE.md)（`XiangqiX-Asset-1.0`）
- 模型清单与权重不打进基础安装包，按需从官方源（或用户镜像）下载并校验 Ed25519 签名与 SHA-256
- 训练工具链仅允许 MIT（YOLOv9-t）/ Apache-2.0（YOLOX）实现，**禁止使用 AGPL 框架**（如 Ultralytics）导出随 XiangqiX 分发的权重
- **象棋X / XiangqiX / xiangqix.com** 商标保留（Apache-2.0 第 6 条），详见 `NOTICE`

## 引擎（内置 + 终用户外部引擎）

- **内置默认引擎**：`xiangqix` 内置独立自研纯 Rust 开源引擎 [`xiangqix-engine`](https://github.com/zpjio/xiangqix-engine)（双许可 `MIT OR Apache-2.0`，清洁室实现）与配套自训评估网 **`xiangqix_v3_1.xqnn`**（钉扎于 [`apps/desktop/src-tauri/engine-net.json`](../apps/desktop/src-tauri/engine-net.json)，构建前由 [`scripts/fetch-engine-net.sh`](../scripts/fetch-engine-net.sh) 拉取，不进 git），开箱即用
- **安装包不捆绑且不内置自动下载**第三方引擎（如 Pikafish）或其 `pikafish.nnue`，亦不在运行时修补或重签第三方二进制
- 桌面端通过 **外部引擎指南**（`https://xiangqix.com/engines`）引导用户自行获取第三方官方发布压缩包（`.7z` / `.zip`）后在客户端内直接导入配置，或手动选择本地 UCI / UCCI 引擎可执行文件（也可随时一键切回内置引擎）
- 第三方许可注意：Pikafish 引擎源码适用 **GPL-3.0**，而官方 `pikafish.nnue` 神经网络权重适用其单独的非商业许可条款；终端用户自行从官方渠道下载供个人使用，象棋X 不再分发或镜像托管第三方权重/二进制
- 若日后安装包内捆绑开源第三方引擎：须附 GPLv3 **源码要约**（source offer）、对应商业权重授权（如含 NNUE）及版本钉扎
- 不分发第三方商业象棋软件的二进制或预置方案包

## 商标与素材

- 不使用第三方商业象棋软件的商标、图标或专有资源

## 字体与图标

- 桌面 UI 仅使用本地/系统字体栈（不加载 Google Fonts 等外部字体 CDN）
- 图标：**Lucide**（ISC / 兼容许可），依赖 `lucide-react`

## 脚手架参考

- **JieqiBox**：MIT，结构参考（非抄袭代码时仍尊重其许可）
- 桌面界面 UI 以 [xiangqix-ui](https://github.com/zpjio/xiangqix-ui) 为准并合入本仓库（Apache-2.0 声明文件头）；不引入其 AI Studio 专用依赖（如 Gemini SDK）
