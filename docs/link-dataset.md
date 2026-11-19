# 象棋X 连线视觉数据集规范（屏幕 + 摄像头）

本仓库**不包含**任何第三方商业象棋平台的 UI 截图或预置图标包。所有训练、验证与测试样本均来自：

1. **合成渲染器**（`tools/vision/synth.py`）：使用自绘棋盘纹理、多套字体/风格、随机光照、阴影、透视倾斜与运动模糊生成；
2. **应用内自动标注导出**（`xq_link_vision::autolabel`）：在连线会话中，用户显式勾选开启后，将已确认局面（已知 `FEN` 与 `BoardGeometry`）对应的帧导出至本机 `<app_data>/link/datasets/<ts>/`（绝不自动上传）；
3. **实体摄像头实拍**（后期 W6 接入后采集）：需人工标注棋盘四角与校准 `FEN`。

## 目录与标注格式

每个样本由三件文件组成（同 stem）：

- `<stem>.png`：原始 RGB/RGBA 图像；
- `<stem>.txt`：标准 YOLO 归一化检测标注（每行 `class_id cx cy w h`，15 类：`0=board`, `1..7=红 R N B A K C P`, `8..14=黑 r n b a k c p`）；
- `<stem>.json`：Sidecar 元数据：

```json
{
  "brand": "xiangqix.com",
  "asset_license": "XiangqiX-Asset-1.0",
  "fen": "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1",
  "corners": [[120.0, 80.0], [680.0, 80.0], [680.0, 700.0], [120.0, 700.0]],
  "orientation": "red_bottom",
  "source": "screen",
  "theme": "synthetic_wood",
  "backend": "replay",
  "device": null,
  "lighting": null,
  "perspective_deg": 0.0
}
```

### 字段说明

- `corners`：棋盘外角点按 `[左上, 右上, 右下, 左下]` 顺时针排列，供 `BoardGeometry::from_four_corners` 计算单应矩阵（屏幕端为矩形/仿射，摄像头端为任意四边形透视）。
- `source`：`screen | camera | synthetic`。
- `device` / `lighting` / `perspective_deg`：摄像头阶段字段，屏幕样本分别为 `null / null / 0.0`。

## 数据划分纪律

`tools/vision/eval.py` 与训练划分**必须按 `theme` 与 `source` 分组隔离**，禁止同一主题/同一录像片段既进训练集又进验证集。
