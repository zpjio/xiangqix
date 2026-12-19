# 象棋X 识别模型安装与签名规范

## 安装体积与按需加载策略

- **基础安装包**：仅含纯 Rust `xq_link_vision` 网格定位 + ZNCC/色相模板识别（体积增量极小），零外部模型文件也能开箱识图与连线；`tract-onnx` 推理运行时按 `ai` 特性编译进桌面后端。
- **AI 模型按需下载**：用户在 **连线 → 设置 / 高级 → 识别模型** 按需安装或卸载；若模板路径连续出现低置信告警，界面提供引导提示。

## 训练框架许可红线

- 严禁使用无法审计或与分发许可冲突的训练栈产出随 XiangqiX 分发或官方托管的模型权重。
- `tools/vision/train/` 采用 YOLOv9-t / YOLOX-nano 训练并导出 ONNX（Opset 17，FP32 / INT8，输入 `416×416`，目标文件 ≤ 6MB）。

## 清单格式与密码学校验

默认主清单：`https://api.xiangqix.com/v1/download/models/manifest.json`（xiangqix-server 内网代理；备用源为 GitHub `models-v1` tag 的 `manifest.json`；支持用户自定义镜像 URL，若填官方 OSS 直链会被 `oss_proxy.rs` 改写为代理，客户端不直连 OSS 公网）。当前 OSS 未放置 `models/manifest.json` 时代理返回 `404`，客户端自动回退 GitHub 备用源与内置占位目录。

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
        "https://api.xiangqix.com/v1/download/models/xq-det-v9t-416-v1.onnx",
        "https://github.com/zpjio/xiangqix/releases/download/models-v1/xq-det-v9t-416-v1.onnx"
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
