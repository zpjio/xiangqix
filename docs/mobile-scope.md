# 移动端范围

象棋X 移动端（Flutter）与桌面**独立**，不做多窗格分析宿主的缩水版。

## v1.0

**非正式发布表面。** 仓库内保留为技术预览；不进 v1.0 安装包 / 商店上架。见 [v1-release.md](v1-release.md)。

## 做（P2）

- [x] 导入 FEN（底部 sheet）
- [x] 对局 / 局面历史
- [x] 可选短时 lite 分析（当前为模拟建议着；可接本地引擎）
- [x] 单栏 + 底部导航

## P4

- [x] Dart lite 启发式短分析（`lite_engine.dart`；不捆绑 GPLv3 引擎）
- [x] 历史 `shared_preferences` 持久化
- [x] UCI 二进制 / `xq_rules` FFI 挂钩预留（后装）

## 不做

- 多窗格布局
- 连线 / connect
- 完整时间方案（时控矩阵）

桌面 dock / 多 pane 壳不复用到移动端。
