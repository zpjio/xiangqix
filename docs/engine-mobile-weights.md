# 移动端 / 小程序如何使用引擎权重

桌面端随包分发 **xiangqix-engine v7.x** + **`xiangqix_v7_0.xqnn`**（约 7.6 MiB，`.xqnn` v4 架构，L1=512，清单见 [`xiangqix-engine` `docs/nets.md`](https://github.com/zpjio/xiangqix-engine/blob/v7.0.0/docs/nets.md)）。
Web / 小程序走 **`xiangqix_v6_0_small.xqnn`**（约 2.0 MiB，L1=128，桌面端 `engine-net.json` 里的 `webSmallFile`），两者架构同为 `.xqnn` v4。

## 现状（xiangqix-mobile，wasm ABI 5）

**产物归属**：wasm 由 `xiangqix-engine` 在 tag 发布时于 CI 编译并发布（`xiangqix_engine-scalar.wasm` / `.wasm.br` / `wasm-scalar.json`），移动仓只消费：

- 契约：`xiangqix-engine/docs/wasm-abi.md` + 机器可读 `docs/wasm-abi.json`；引擎仓 CI 每次 push 都跑 `tests/wasm_smoke.mjs` 与 `scripts/package-wasm.mjs`。
- 移动仓钉扎：`engine.lock.json`（engineRef / wasm sha256+bytes / ABI 版本 / import-export 清单 / 两档权重）。
- 同步与校验：`pnpm --filter @xiangqix/app engine:sync [--from-release|--from-file <wasm>]` 落盘到 `packages/app/engine-assets/`；`engine:verify`（已接入 `pnpm check`）比对产物、lock 与 `netManifest.ts`，任一处漂移即失败。
- **不再在移动仓里 `cargo build`**：旧的 `build-engine-wasm.mjs` 已删除（它只记录 git HEAD，曾出现"声称 v4.0.0、实为未提交 ABI"的不可复现产物）。

| 端 | 加载方式 | 权重来源 |
|----|----------|----------|
| H5 | Web Worker 内 `fetch('/engine/xiangqix_engine.wasm')` + `WebAssembly.instantiate` | Cache Storage 缓存；首次经内网代理 `https://api.xiangqix.com/v1/download/xqnn/...` 下载（`TARO_APP_NNUE_URL` 可覆盖，官方 OSS 覆盖值会被 `resolveNnueUrl` 改写为代理） |
| 微信小程序 | Worker 内 `WXWebAssembly.instantiate('workers/xiangqix_engine.wasm.br')` | 主线程下载到 `USER_DATA_PATH/xqnn/`（不限制网络类型），Worker 读取 |

- 唯一 import：`env.xiangqix_now_ms() -> f64`（实时毫秒）。**这是时间控制的前提**：搜索循环每 256 节点轮询一次，静态时钟会让 `movetime` 永不生效（旧 ABI v3 的缺陷）。`nnueWasmImports()` 默认给 `performance.now()`；核心层另加节点上限兜底，避免宿主时钟退化成常量时死循环。
- 两端均在加载后以 `NNUE_NET_MANIFEST`（与 `engine.lock.json` 一致）校验字节数 + SHA-256；校验失败删除缓存并回退。
- **渐进增强**：wasm/权重未就绪、下载失败、校验失败、wasm 运行异常时，`searchPosition` 自动使用原 TS 引擎；`engineClient` 协议不变，
  可通过 `engineClient.nnueStatus` 观察状态（ABI 不匹配会显式报 `wasm ABI x != expected 5`，不再静默降级；宿主 `NnueWasmBackend` 同时向后兼容 ABI 4）。
- 小程序需把权重所在域名 `api.xiangqix.com` 加入 `downloadFile` 合法域名（域名须已 ICP 备案）；H5 需允许该域名的 CORS（服务端默认 CORS 已含官网源）。`core` 导出的 `resolveNnueUrl` / `rewriteToProxy` 会把 `TARO_APP_NNUE_URL` 或清单里的官方 OSS 公网直链（`www.xiangqix.com` / `xiangqix.com` / `dl.xiangqix.com` / `*.oss-*.aliyuncs.com`）统一归一化为内网代理地址，客户端不再直连 OSS 公网。

> **✅ 权重已上线（2026-12-19 经内网代理核查）**：`netManifest.ts` / `engine.lock.json` / `.env.local` 中的权重 URL
> `https://api.xiangqix.com/v1/download/xqnn/v6_0_small/xiangqix_v6_0_small.xqnn`（2,074,060 B，sha256
> `95cdd76f…`）与 `https://api.xiangqix.com/v1/download/xqnn/v7_0/xiangqix_v7_0.xqnn`（7,930,060 B，sha256
> `66806544…`）均经 `xiangqix-server` `/v1/download/xqnn/{档}/<file>` 从 `oss://xiangqix-dist`（华北2 北京，`XQS_OSS_DIST_BUCKET=xiangqix-dist`）内网读取：实测 **HTTP 200 / Range 206**、`application/octet-stream`、下载字节数与 SHA-256 与清单完全一致。
> 服务端双桶路由：`xqnn/` 前缀走分发桶 `xiangqix-dist`（未配置 `XQS_OSS_DIST_BUCKET` 时回落主桶 `xiangqix-website`）；缺失对象不再返回官网桶的 `index.html` fallback，而是返回 `404 application/problem+json`。
> 发版时新增权重版本只需 `ossutil cp` 到 `oss://xiangqix-dist/xqnn/<档>/` 对应路径（`--acl public-read --content-type application/octet-stream --cache-control "public, max-age=31536000, immutable"`，文件路径含版本号可安全长缓存）；客户端统一走代理 `https://api.xiangqix.com/v1/download/xqnn/<档>/<file>`，禁止回退 `dl.xiangqix.com` 等 OSS 公网直链。

## 分档策略（实测，Node 单线程 scalar wasm）

| 权重 | 体积 | 开局 d8 | d10 | d12 | 用途 |
|---|---|---|---|---|---|
| `xiangqix_v6_0_small.xqnn` | 2.07 MB | 25 ms | 149 ms | 333 ms | Web / 小程序默认 |
| `xiangqix_v7_0.xqnn` | 7.93 MB | 189 ms | 796 ms | 2 616 ms | 桌面旗舰；移动端"深度分析"按需下载 |

发布的 `xiangqix_v7_0.xqnn` **未内嵌小网**（文件长度精确等于 L1=512 单网布局），Dual-Net lazy gating 在端侧用不上，因此分档必须用两个文件。

## 后续可选

1. wasm SIMD128 变体（引擎仓已随 Release 发布 `-simd128`；WXWebAssembly 的 simd 支持需真机确认后再切）；
2. 移动端"深度分析"档的按需下载 / 存储清理策略；
3. 原生 FFI（非默认）：v3.1 Release 已提供 Android `.so` / iOS `.a`，仅适用于未来原生壳。
