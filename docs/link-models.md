# 象棋X 识别模型安装与签名规范（Vision v2）

## 安装体积与按需加载策略

- **基础安装包**：仅含纯 Rust `xq_link_vision` 网格定位 + ZNCC/色相模板识别（体积增量极小），零外部模型文件也能开箱识图与连线；`tract-onnx` 推理运行时按 `ai` 特性编译进桌面后端（无 C++ 动态库膨胀）。
- **AI 模型按需下载**：用户在 **连线 → 设置 / 高级 → 识别模型** 按需安装或卸载；若模板路径连续出现低置信告警，界面提供引导提示。

## 训练框架许可红线与终态架构（Vision v2）

- 严禁使用 GPL/AGPL 等与分发许可冲突的训练栈产出随 XiangqiX 分发或官方托管的模型权重。
- `tools/vision/` 为 100% 清洁室 **Apache-2.0** PyTorch 训练栈，导出极简算子白名单 ONNX Opset 17 双模型组合（总计 ≤ 2.8 MB FP32）：
  1. **`xq-board-loc-320-v2`**（`task: board_corner_loc`，输入 `[1, 3, 320, 320]`，≤ 1.0 MB）：8 关键点双半盘单应性定位器（`BoardCornerNet`，RepConv + FPN + DSNT 2D 软期望坐标），覆盖透视倾斜、非均匀河界与折叠实体棋盘；
  2. **`xq-board-grid-64-v2`**（`task: board_grid_cls`，输入 `[90, 3, 64, 64]`，≤ 1.8 MB）：无位置编码全盘 90-Token 上下文注意力识别器（`BoardGridFormer`），同步输出温度校准的 `cell_logits`、`cell_occluded`、`orient_logits` 与度量嵌入 `cell_embed`。
- 兼容旧任务路由（`piece_cell_cls` / `piece_board_det`）。

## 清单格式与密码学校验

默认主清单：`https://api.xiangqix.com/v1/download/models/manifest.json`（xiangqix-server 内网代理读取 OSS `models/manifest.json`；视觉模型当前仅走 OSS 内网代理分发，不公开镜像至 GitHub Release；支持用户自定义镜像 URL，若填官方 OSS 直链会被 `oss_proxy.rs` 改写为代理，客户端不直连 OSS 公网）。当前 OSS 未放置 `models/manifest.json` 时代理返回 `404`，客户端自动回退内置占位目录。

```json
{
  "schema": 1,
  "brand": "xiangqix.com",
  "assetLicense": "XiangqiX-Asset-1.0",
  "models": [
    {
      "id": "xq-board-loc-320-v2",
      "name": "象棋X 双半盘定位模型 v2",
      "task": "board_corner_loc",
      "classes": 15,
      "input": 320,
      "format": "onnx",
      "license": "XiangqiX-Asset-1.0",
      "size": 565433,
      "sha256": "...",
      "urls": [
        "https://api.xiangqix.com/v1/download/models/xq-board-loc-320-v2.onnx"
      ],
      "minApp": "1.0.0"
    },
    {
      "id": "xq-board-grid-64-v2",
      "name": "象棋X 全盘上下文识别模型 v2",
      "task": "board_grid_cls",
      "classes": 15,
      "input": 64,
      "format": "onnx",
      "license": "XiangqiX-Asset-1.0",
      "size": 1809834,
      "sha256": "...",
      "urls": [
        "https://api.xiangqix.com/v1/download/models/xq-board-grid-64-v2.onnx"
      ],
      "minApp": "1.0.0"
    }
  ],
  "signatureHex": "..."
}
```

客户端校验流程：
1. 下载清单后先使用内置 Ed25519 公钥验证规范化载荷签名（`xq-manifest-v1:<schema>:<brand>:<assetLicense>:<canonical_models_json>`），签名无效即拒绝；
2. 下载 `.onnx` 后校验精确 `sha256` 与 `size`；
3. 校验 ONNX 元数据水印标记（`xiangqix.com` / `XiangqiX-Asset-1.0`），并按任务类型同时激活定位与全盘识别双模型，落盘 `<app_data>/link/models/manifest.lock.json`。

## v1.8.0 视觉 v2 模型上线规划与实施记录

> 分发决策（2026-12-20 用户确认）：**模型不进安装包，仅通过签名清单按需远程下发**；清单**只走 OSS 内网代理单源**（不建 GitHub 备用源，客户端当前无回退逻辑）。安装包保持精简，与 v1.7.2 分层打包策略一致。

### 模型来源与权威性

- **权威源**：训练服务器 `admin-remote:/home/admin/MyProjects/XiangqiX/vision_v2_artifacts/`（本机如有同名文件，必须与下列 SHA 逐一核对，不一致以远程为准）。
- 两个 ONNX（FP32，Opset 17，算子白名单）：

| id | 文件 | size | sha256 | task / input |
| --- | --- | --- | --- | --- |
| `xq-board-grid-64-v2` | `xq-board-grid-64-v2.onnx` | 1,809,834 | `e7362bbe1928f29e0592ad8376e06ee99c339765c656a0b1afbef559e62a6e97` | `board_grid_cls` / 64 |
| `xq-board-loc-320-v2` | `xq-board-loc-320-v2.onnx` | 565,433 | `b9cb66b4f1c0a03563b0cfefdc1469518935d7675ecc7fc735b3321c27067616` | `board_corner_loc` / 320 |

- 远程 `eval_e2e_fixed.json`：定位 pos_recall=1.0 / neg_fpr=0 / p95_err=1.63px；级联全盘 cell_acc=99.93% / piece_acc=99.77% / FEN exact=95%（解码后）/ orient=100% / ECE=0.00067。该指标用于发版说明，不写入清单。

### 部署目标（OSS + 客户端读取路径）

两个 ONNX 与清单统一上传 `oss://xiangqix-website/models/`：

- `models/xq-board-grid-64-v2.onnx`
- `models/xq-board-loc-320-v2.onnx`
- `models/manifest.json`

客户端实际读取 `https://api.xiangqix.com/v1/download/models/manifest.json`（`model_install.rs::DEFAULT_MANIFEST_PRIMARY`），由 xiangqix-server 下载代理读 OSS 同字节返回；模型 URL 写同一代理前缀 `/v1/download/models/<id>.onnx`。服务端白名单 `ALLOWED_KEY_PREFIXES` 已含 `models/`（无需再改服务端）。

### 清单签名（离线私钥，绝不入库/CI）

- 签名私钥：`~/Documents/苹果开发者/XiangqiX-asset-manifest.key`（PKCS8 PEM，600），与资产清单共用；验签公钥即客户端 `XIANGQIX_MODEL_PUBKEY_HEX = 3d49e9fb…219899`，**已内置，本次无需改代码/Secret**。
- 规范载荷（`model_install.rs::canonical_manifest_payload`）：
  `xq-manifest-v1:<schema>:<brand>:<assetLicense>:<models_json>`
  其中 `<models_json>` = `serde_json::to_string(&manifest.models)` 的**逐字节**结果（紧凑无空格、字段顺序按 `ModelCatalogEntry` 定义：`id,name,task,classes,input,format,license,size,sha256,urls,minApp`、中文 name 保持 UTF-8 不转义）。
- 流程：取远程 `manifest.json` → 填两个模型精确 `size`/`sha256` → 用 Rust 生成 canonical payload → `openssl pkeyutl` 离线签出 128 hex → 填入 `signatureHex` → 临时 Rust 测试调客户端 `verify_manifest_signature` 验 VALID + brand 篡改被拒 → 上传 OSS。
- 远程训练产出的 `manifest.json` 中 `signatureHex` 为空字符串，**不可直接上传**，必须按上述流程签名后覆盖。

### 执行步骤（写文档后即执行）

1. 从远程 `scp` 两个 ONNX + `manifest.json` 到临时目录，逐个核对 SHA。
2. 离线签名清单并用客户端验证函数做正/负向验签自检。
3. 上传两个 ONNX + 签名后的 `manifest.json` 到 OSS `models/`（`application/json` + `no-cache` for manifest）。
4. 经代理校验：`GET /v1/download/models/manifest.json` 返回合法签名清单、两个模型 URL HEAD/GET 200、代理读回字节 SHA 与清单一致。
5. 走 v1.8.0 标准发版：五处版本 + `docs/packaging.md` → `check.sh` → commit/tag/push → CI → DRY_RUN → 正式 publish → 线上端到端校验（沿用已修复的 CDN 302 可达判定 + latest.json 代理白名单）。

### 客户端行为（部署后）

- 用户进入 **连线 → 设置 → 识别模型** 可看到官方双模型（loc + grid）；支持按需安装/卸载、后台静默检查（24h 冷却，见 `9e7c7fe`）。
- 内置占位条目保证清单缺失/验签失败时界面仍有目录（占位 `sha256` 为空、不可下载）；清单上线后以签名条目为准激活。

### 回滚

- 清单回滚：把上一版 `models/manifest.json`（或删除使客户端回退内置占位）覆盖 OSS 同名对象；ONNX 版本化命名（`-v2`）不覆盖，新增版本用新 id。
- 发版回滚：`version.json` 用 OSS `version.json.bak`（当前 1.7.1）覆盖；updater 换回上一版 latest.json。
