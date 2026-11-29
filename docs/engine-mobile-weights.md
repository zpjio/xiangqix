# 移动端 / 小程序如何使用引擎权重

桌面端已随包分发 **xiangqix-engine v4.0.0** + **`xiangqix_v4_0.xqnn`**（约 5.6 MiB，清单见 [`xiangqix-engine` `docs/nets.md`](https://github.com/zpjio/xiangqix-engine/blob/v4.0.0/docs/nets.md)）。

## 现状（xiangqix-mobile）

| 端 | 搜索引擎 | 是否使用 `.xqnn` |
|----|----------|----------------|
| H5 | `@xiangqix/core` → `xiangqiEngineCore.ts`（Alpha-Beta + 内嵌 PST） | 否 |
| 微信小程序 | 同上，经 `workers/xiangqiEngine.js` Worker | 否 |

`xq_wasm` 仅承载 `xq_rules` / `xq_pgn` 规则对拍，不含搜索与 NNUE。

## 为何不能「抄表」

`xiangqix_v4_0.xqnn` 为量化 HalfKA NNUE（`7560 → 384×2 → 8` 输出桶），推理在 Rust [`xiangqix-engine/src/eval/nnue.rs`](https://github.com/zpjio/xiangqix-engine/blob/v4.0.0/src/eval/nnue.rs)。移动端 TypeScript 引擎为独立轻量实现，与桌面权重格式不兼容。

## 推荐接入路线（后续迭代）

1. **WASM**：将 `xiangqix-engine` 编译为 `wasm32-unknown-unknown`，在 Worker 内 `NnueWeights::from_bytes` + 搜索；H5 与 weapp 共用胶水层。
2. **权重不下发在代码包内**：小程序主包 &lt; 1.5MB 约束下，首次从与桌面相同的 Release URL 下载，校验 `engine-net.json` 中的 SHA256 后落盘；失败时回退现有 TS 引擎。
3. **业务边界**：`packages/app/src/adapters/engineClient.ts` 的 `analyze` / `pickBotMove` / `reviewGame` 协议保持不变。
4. **原生 FFI**（非默认）：v3.1 Release 已提供 Android `.so` / iOS `.a`，仅适用于未来原生壳，不适用于当前 Taro weapp。

钉扎信息与桌面一致时可复用 [`apps/desktop/src-tauri/engine-net.json`](../apps/desktop/src-tauri/engine-net.json) 字段作为移动端下载清单来源。