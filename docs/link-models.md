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

默认主清单：`https://api.xiangqix.com/v1/download/models/manifest.json`（xiangqix-server 内网代理；备用源为 GitHub `models-v1` tag 的 `manifest.json`；支持用户自定义镜像 URL，若填官方 OSS 直链会被 `oss_proxy.rs` 改写为代理，客户端不直连 OSS 公网）。当前 OSS 未放置 `models/manifest.json` 时代理返回 `404`，客户端自动回退 GitHub 备用源与内置占位目录。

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
      "size": 1048576,
      "sha256": "...",
      "urls": [
        "https://api.xiangqix.com/v1/download/models/xq-board-loc-320-v2.onnx",
        "https://github.com/zpjio/xiangqix/releases/download/models-v1/xq-board-loc-320-v2.onnx"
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
      "size": 1887436,
      "sha256": "...",
      "urls": [
        "https://api.xiangqix.com/v1/download/models/xq-board-grid-64-v2.onnx",
        "https://github.com/zpjio/xiangqix/releases/download/models-v1/xq-board-grid-64-v2.onnx"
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
