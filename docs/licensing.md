# 许可

产品：象棋X / XiangqiX。本仓库**不附带**外部引擎二进制。

## 应用壳

- 单一许可：**Apache-2.0**（见根目录 `LICENSE-APACHE`、`NOTICE`）
- 依赖以各自许可发布，具体版本与许可见锁定文件及依赖元数据

## 连线视觉模型、数据集与引擎商业资产

- 护城河非代码资产（`xiangqix.com` 发布的识别模型权重、训练数据集与合成器参数、官方开局库 `.xqbook` / `.xqbook.sqlite`、官方发行版加密资产包 `.xqpack` 及其解密后的权重/开局库/残局库内容）适用独立许可 [`ASSET-LICENSE.md`](../ASSET-LICENSE.md)（`XiangqiX-Asset-1.0`），技术分发标准见 [docs/asset-distribution.md](asset-distribution.md)
- 按需资产清单（视觉模型、云端开局库、残局库扩展包）不打进基础安装包时，从官方源（或用户镜像）下载并校验 Ed25519 签名与 SHA-256
- 训练工具链采用 YOLOv9 系列实现；随 XiangqiX 分发的权重适用上述资产许可
- **象棋X / XiangqiX / xiangqix.com** 商标保留（Apache-2.0 第 6 条），详见 `NOTICE`

## 引擎（内置 + 用户自备）

- **内置默认引擎**：`xiangqix` 内置独立自研纯 Rust 引擎 `xiangqix-engine` 及配套数据资产（自训评估网 **`xiangqix_v7_0.xqnn`** / `.xqpack`、开局库 **`xiangqix_book_v7.xqbook`** / `.xqpack` 与残局库分片 **`xiangqix_tb_v7`**，均钉扎于 [`apps/desktop/src-tauri/engine-net.json`](../apps/desktop/src-tauri/engine-net.json)，构建前由 [`scripts/fetch-engine-net.sh`](../scripts/fetch-engine-net.sh) 拉取，不进 git），开箱即用。采用双轨许可策略：社区公开旧版明文权重保留 `CC BY-NC 4.0`（引擎仓库 `LICENSE-WEIGHTS`），象棋X 官方商业发行包（`.xqpack` 及后续旗舰资产）适用 `XiangqiX-Asset-1.0`
- **安装包不捆绑且不内置自动下载**外部引擎二进制或权重，亦不在运行时修补或重签外部二进制
- 桌面端通过 **外部引擎指南**（`https://xiangqix.com/engines`）引导用户自行获取标准 UCI / UCCI 引擎压缩包（`.7z` / `.zip`）后在客户端内直接导入配置，或手动选择本地可执行文件（也可随时一键切回内置引擎）
- 自备引擎与权重的许可由提供方负责，本仓库不分发或镜像托管外部权重/二进制
- 不分发第三方商业象棋软件的二进制或预置方案包

## 商标与素材

- 不使用第三方商业象棋软件的商标、图标或专有资源

## 字体与图标

- 桌面 UI 仅使用本地/系统字体栈（不加载外部字体 CDN）
- 图标依赖见 `apps/desktop/package.json`

## 界面参考

- 桌面界面 UI 以 [xiangqix-ui](https://github.com/zpjio/xiangqix-ui) 为准并合入本仓库（Apache-2.0 声明文件头）；不引入其 AI Studio 专用依赖
