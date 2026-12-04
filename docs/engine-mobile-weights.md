# 移动端 / 小程序如何使用引擎权重

桌面端已随包分发 **xiangqix-engine v6.0.0** + **`xiangqix_v6_l384_l2_16_118m.xqnn`**（约 5.7 MiB，`.xqnn` v4 Dual-Net 架构，清单见 [`xiangqix-engine` `docs/nets.md`](https://github.com/zpjio/xiangqix-engine/blob/v6.0.0/docs/nets.md)）。

## 现状（xiangqix-mobile，已接入）

`xiangqix-engine` 以 `wasm32-unknown-unknown` 编译（~460 KB，Brotli ~95 KB，单线程，无 wasm-bindgen），
经 `src/wasm_api.rs` 暴露极简 C-ABI（`xq_alloc/xq_init/xq_load_nnue/xq_analyze`，JSON 结果）；
唯一 import 为 `env.xq_now_ms`（`std::time::Instant` 在 wasm 上不可用，见 `src/clock.rs`）。

| 端 | 加载方式 | 权重来源 |
|----|----------|----------|
| H5 | Web Worker 内 `fetch('/engine/xiangqix_engine.wasm')` + `WebAssembly.instantiate` | Cache Storage 缓存；首次从 `TARO_APP_NNUE_URL`（默认 Release URL）下载 |
| 微信小程序 | Worker 内 `WXWebAssembly.instantiate('workers/xiangqix_engine.wasm.br')` | 主线程下载到 `USER_DATA_PATH/xqnn/`（不限制网络类型），Worker 读取 |

- 两端均在加载后以 `NNUE_NET_MANIFEST`（与 `engine-net.json` 一致）校验字节数 + SHA-256；校验失败删除缓存并回退。
- **渐进增强**：wasm/权重未就绪、下载失败、校验失败、wasm 运行异常时，`searchPosition` 自动使用原 TS 引擎；`engineClient` 协议不变，
  可通过 `engineClient.nnueStatus` 观察状态。
- 小程序需把权重所在域名加入 `downloadFile` 合法域名（推荐阿里云 OSS + CDN 自托管，域名须已 ICP 备案，并设置 `TARO_APP_NNUE_URL`）；H5 自托管需允许 CORS。
- 重新生成 wasm：`pnpm --filter @xiangqix/app build:engine-wasm`（需 Rust + `wasm32-unknown-unknown` target）。

## 后续可选

1. wasm SIMD / `wasm32` 多线程（SharedArrayBuffer）提升 NPS；
2. 原生 FFI（非默认）：v3.1 Release 已提供 Android `.so` / iOS `.a`，仅适用于未来原生壳。
