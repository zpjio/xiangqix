# 象棋X 识别模型安装与签名规范

## 安装体积与按需加载策略

- **基础安装包**：仅含纯 Rust `xq_link_vision` 网格定位 + ZNCC/色相模板识别（体积增量极小），零外部模型文件也能开箱识图与连线；`tract-onnx` 推理运行时按 `ai` 特性编译进桌面后端。
- **AI 模型按需下载**：用户在 **连线 → 设置 / 高级 → 识别模型** 按需安装或卸载；若模板路径连续出现低置信告警，界面提供引导提示。

## 训练框架许可红线

- **严禁使用 AGPL 许可的训练栈**（如 Ultralytics YOLOv5/v8/v11）产出随 XiangqiX 分发或官方托管的模型权重。
- `tools/vision/train/` 采用 **MIT 许可（YOLOv9-t）** 或 **Apache-2.0（YOLOX-nano）** 训练并导出 ONNX（Opset 17，FP32 / INT8，输入 `416×416`，目标文件 ≤ 6MB）。

## 清单格式与密码学校验

默认主清单：`https://xiangqix.com/models/manifest.json`（支持备用源与用户自定义镜像 URL）。

```json
{
  "schema": 1,
  "brand": "xiangqix.com",
  "asset_license": "XiangqiX-Asset-1.0",
  "models": [
    {
      "id": "xq-det-v9t-416-v1",
      "name": "XiangqiX 轻量混合识别模型 v1",
      "task": "piece_board_det",
      "classes": 15,
      "input": 416,
      "format": "onnx",
      "license": "XiangqiX-Asset-1.0",
      "size": 5242880,
      "sha256": "...",
      "urls": [
        "https://xiangqix.com/models/xq-det-v9t-416-v1.onnx"
      ],
      "min_app": "1.0.0"
    }
  ],
  "signature_hex": "..."
}
```

客户端校验流程：
1. 下载清单后先使用内置 Ed25519 公钥验证规范化载荷签名（`xq-manifest-v1:<schema>:<brand>:<assetLicense>:<canonical_models_json>`），签名无效即拒绝；
2. 下载 `.onnx` 后校验精确 `sha256` 与 `size`；
3. 校验 ONNX 元数据水印标记（`xiangqix.com` / `XiangqiX-Asset-1.0`），并落盘 `<app_data>/link/models/manifest.lock.json`。
