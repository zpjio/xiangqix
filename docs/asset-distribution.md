# 商业化引擎资产保护与发行规范（Asset Distribution）

本文档定义象棋X / XiangqiX 自研引擎评估权重（`.xqnn`）、官方开局库（`.xqbook`）、残局库（`.xqtb`）以及视觉识别模型（`.onnx`）的商业化加密、密钥管理、签名分发、水印取证与跨端交付标准。

---

## 一、设计原则与威胁模型

1. **禁止传统重壳与硬件锁**：遵守 [desktop-parity.md](desktop-parity.md) 与 [v1-release.md](v1-release.md)，不使用 Enigma/VMP 加壳、HWID 硬件锁或离线注册卡密，确保零杀软误报与 macOS 公证畅通。
2. **消灭「零成本搬运」**：客户端内置与云端分发的商业资产统一封装为 `.xqpack`（RFC 8439 ChaCha20-Poly1305 AEAD）容器，**仅在内存解密加载**（`ZeroizingVec` 析构立即 `write_volatile` 擦除），绝不向磁盘写出明文 `.xqnn` / `.xqbook` / `.xqtb` 临时文件。
3. **本地离线优先，永不收回本地能力**：遵守 [account-sync.md](account-sync.md)，内置基础资产离线开箱即用；会员到期后已下载的本地资产与 Tier 2 密钥永久保留可用，仅停止接收新版本更新。
4. **开源应用壳可独立编译**：`xiangqix` 仓库保持 `Apache-2.0` 开源，**绝不向公开 Git 仓库提交生产密钥或私钥**；无 CI Secret 时自动回退 `KEY_ID_DEV (0)` 或本地明文测试资产。

---

## 二、资产分级矩阵

| 资产类别 | 具体产物 | 商业层级 | 分发通道 | 保护策略 | 密钥层级 |
|---|---|---|---|---|---|
| **基础内置权重** | 桌面 `v7_0` (~7.9 MB)<br>移动 `v6_0_small` (~2.1 MB) | 免费 / 离线刚需 | 桌面安装包内置；<br>Web/小程序 CDN 缓存 | `.xqpack` (`PackAssetKind::Nnue`) + SHA-256 + 纯内存加载 | **Tier 1**（CI 编译期混淆派生） |
| **进阶/旗舰权重（规划）** | 大参数旗舰网 (30–80 MB) | 会员增值 | 不进基础包；OSS 预签名按需下载 | `.xqpack` + Ed25519 清单 + 独立 `key_id` | **Tier 2**（账号下发 → OS Keyring） |
| **官方开局库** | 内置精简库 (~200 KB)<br>云端 `base` 季度 / `pro` 月度 | 持续运营护城河 | 内置随包；云端走 `/v1/catalog/books/manifest` | `.xqpack` (`PackAssetKind::Book`) + **隐式局面水印** | 内置 Tier 1；`pro` 云库 Tier 2 |
| **残局库（Tablebase）** | `tb_v7` 25 分片 (~45 MB) 及更高子力扩展 | 高算力生成、大体积 | 支持单分片 / `XQTBB001` 合并包；完整包可走资产扩展包按需下载 | `.xqpack` (`PackAssetKind::Tablebase`) + Ed25519 清单 + SHA-256 | 基础包 Tier 1；高子力扩展包 Tier 1 / Tier 2 |
| **连线视觉模型** | `xq-board-loc-320-v2.onnx` (≤ 1 MB)<br>`xq-board-grid-64-v2.onnx` (≤ 1.8 MB) | 连线护城河 | 按需从官方清单下载（见 [link-models.md](link-models.md)） | 统一 Ed25519 根公钥验签 + SHA-256 + 元数据水印 | 统一归入 `XiangqiX-Asset-1.0` |

---

## 三、密码学容器与协议格式

### 1. `.xqpack` v1 容器（`xiangqix-engine/src/pack.rs`）

- **48 字节认证头（作为 Poly1305 AAD 参与认证，防篡改）**：
  - `0..8`: Magic `b"XQPACK01"`
  - `8..12`: Version `u32 = 1`
  - `12..16`: `asset_kind: u32`（`1 = Nnue`, `2 = Book`, `3 = Tablebase`）
  - `16..20`: `key_id: u32`
  - `20..32`: `nonce: [u8; 12]`
  - `32..40`: `plain_len: u64`
  - `40..44`: `flags: u32`
  - `44..48`: `reserved: [u8; 4]`
- **Ciphertext**: `plain_len` 字节 ChaCha20 密文（counter 从 1 起）。
- **Tag**: 16 字节 Poly1305 认证标签。

### 2. 多分片残局合并容器 `XQTBB001`（`xiangqix-engine/src/tb.rs`）

为支持将 25 个 `.xqtb` 分片封装为单个 `.xqpack`（避免逐片泄露或管理 25 个独立密钥头）：
- `0..8`: Magic `b"XQTBB001"`
- `8..12`: Version `u32 = 1`
- `12..16`: `shard_count: u32`
- 随后紧接 `shard_count` 组 `[len: u32][raw_xqtb_bytes: len]`，`Tablebase::from_bytes` 原生自动识别并加载全部分片。

### 3. `key_id` 密钥槽位规范

| 槽位范围 | 用途 | 派生与存储机制 |
|---|---|---|
| `0x0000` (`KEY_ID_DEV`) | 开源自编译 / 本地测试 | 公开固定 `DEV_KEY_SEED` 派生，**严禁用于正式商业包** |
| `0x0001..=0x0FFF` (Tier 1) | 官方发行离线基础资产 | CI 读取 Secret `XIANGQIX_ASSET_KEY_SEED`，`build.rs` 以双掩码 XOR 拆分写入 `$OUT_DIR/asset_key_material.rs`；运行时在栈上重组并计算 `SHA256("xiangqix-asset-key-v1:" \|\| seed \|\| key_id.to_le_bytes())` |
| `0x1000..=0xFFFF` (Tier 2) | 会员 / 云端扩展资产 | 服务端鉴权后下发 32 字节密钥，客户端写入系统钥匙串（`keyring`，service=`com.xiangqix.desktop`，account=`asset_keys_v1`）；登出与会员到期均不删除已取得的密钥 |

### 4. `--builtin-engine` 子进程零泄露加载

- 主分析若启用 `--builtin-engine` 子进程，与主桌面端共用同一可执行文件及 `asset_keys::builtin_uci_key_resolver()`。
- 宿主仅通过 UCI `setoption name EvalPack value <path>` / `BookPack` / `TablebasePack` 传文件路径，子进程在内部按 `key_id` 派生密钥并纯内存解密，**绝不通过 CLI 参数、环境变量或临时明文文件暴露密钥与明文**。

---

## 四、统一 Ed25519 签名清单（`.xqpack` 资产目录）

桌面端通过 `asset_catalog`（主源 `https://api.xiangqix.com/v1/download/assets/manifest.json`，经 xiangqix-server 内网代理读取；云端开局库叠加 `/v1/catalog/books/manifest`）管理按需下载的残局扩展包与云端开局库。清单中的官方 OSS 公网 URL 会由 `oss_proxy::resolve_download_urls` 强制改写为内网代理地址，客户端不直连 OSS 公网：

- 规范化签名载荷：`xq-asset-manifest-v1:<schema>:<brand>:<asset_license>:<canonical_assets_json>`
- 验签通过后校验精确 `size` 与 `sha256`；对 `.xqpack` 文件会在落盘锁定前完成一次纯内存 `unpack_asset` 完整性校验。
- 安装记录持久化至 `<app_data>/assets/manifest.lock.json`。

---

## 五、发布工具链与水印取证

1. **构建加密包**：
   ```bash
   # 加密权重 / 开局库 / 残局库目录（自动打包去重分片为 XQTBB001）
   xiangqix-engine pack-build --kind nnue --in xiangqix_v7_0.xqnn --out xiangqix_v7_0.xqpack --seed-hex "$XIANGQIX_ASSET_KEY_SEED" --key-id 1
   xiangqix-engine pack-build --kind book --in xiangqix_book_v7.xqbook --out xiangqix_book_v7.xqpack --seed-hex "$XIANGQIX_ASSET_KEY_SEED" --key-id 1
   xiangqix-engine pack-build --kind tb --in resources/tablebase --out xiangqix_tb_v7.xqpack --seed-hex "$XIANGQIX_ASSET_KEY_SEED" --key-id 1
   ```
2. **水印取证**：云端 `base`/`pro` 开局库构建时对 16–32 个极低频边角局面微调末位权重（±1，零棋力影响）作为版本与渠道指纹；配合 `XiangqiX-Asset-1.0` 与 `.xqpack` AAD 头声明构成完整知识产权举证链。

---

## 六、当前部署状态（v1.5.0 起）

- **已生效**：内置权重 / 开局库 / 25 片残局库全部为 `key_id=1` 的 `.xqpack`（ChaCha20-Poly1305），
  存放于 OSS `assets/v7/`，客户端统一经内网代理 `https://api.xiangqix.com/v1/download/assets/v7/` 下载，由 `engine-net.json` 钉扎字节数与 SHA-256。
  安装包打包目录只保留 `.xqpack`，明文资产不入库、不进包。磁盘上无明文 `.xqnn` / `.xqbook` / `.xqtb` 落盘，
  客户端在内存解密后直接交给引擎；篡改任一字节或换用错误 seed 都会被 Poly1305 拒绝。
- **验证命令**：`XIANGQIX_ASSET_KEY_SEED=<seed> cargo test --lib compiled_seed_unlocks_real_builtin_packs`
  可验证 build.rs 拆分的 seed 能在运行时解开三类真实资产。
- **已启用（v1.5.1 起）**：按需资产清单双源上线——主源 `https://api.xiangqix.com/v1/download/assets/manifest.json`
  （代理读取 OSS `assets/manifest.json`），备用源 GitHub `zpjio/xiangqix` 的 `assets-v1` tag release 中同名 `manifest.json`。两源内容必须逐字节一致。
- **v1.5.2 起清单含三项真实资产**：`xiangqix-nnue-v7` / `xiangqix-book-v7` / `xiangqix-tb-v7`
  （`kind=nnue|book|tablebase`、`channel=base`、`format=xqpack`、`key_id=1`、`minApp=1.5.2`），
  下载 URL 统一为内网代理 `https://api.xiangqix.com/v1/download/assets/v7/*.xqpack`，size/sha256 与 `engine-net.json` 钉扎值一致，
  残局库 `shardCount=25`。这是随包内置资产的**按需重下/跨设备复用入口**（id 与内置条目不同、不冲突）；
  下载后走签名→SHA-256→xqpack 认证头→内置 seed 解密全链路，无需会员鉴权。
  2026-12-19 重签后双源 SHA-256 `244c807f4ddd39c3843f3fe37d8d65fa1dea51ade6b08fcf5936c26b16aaae17`（仅 URL 改为代理并重签，资产字节与摘要不变）。
  后续上架云端开局库 `pro`、会员旗舰权重等 Tier2 资产时，用同一私钥重签并更新两源即可，**无需再发版**
  （客户端公钥已烧入 v1.5.1）。内置资产不依赖该清单，不影响离线开箱与加密加载。
- **签名密钥**：Ed25519 私钥离线备份于 `~/Documents/苹果开发者/XiangqiX-asset-manifest.key`（600），
  公钥备份于同名 `.key.pub`，客户端常量为 `model_install.rs::XIANGQIX_MODEL_PUBKEY_HEX`
  （`3d49e9fb43ca32b9351af544bae5b0931f5d1bbd67eec0724344ccba76219899`，资产清单与视觉模型清单共用）。
  **私钥绝不入库、不入 CI**。原硬编码公钥 `7d5a8b34…e712` 是占位符、无私钥，v1.5.1 已轮换；
  轮换导致 v1.5.0 及更早客户端验不过新清单，但它们原本也无清单可用（回退内置目录），实际功能无损。
- **重签流程**：用 Rust `canonical_manifest_payload` 生成载荷（compact + camelCase，字段顺序按 `AssetCatalogEntry`），
  `openssl pkeyutl -sign -inkey XiangqiX-asset-manifest.key` 得到 64 字节签名转 hex 填 `signatureHex`，
  上传覆盖 OSS 主源 + GitHub `assets-v1` release asset（后者注意资产名必须是 `manifest.json`）。
- **Web/小程序**：`v6_0_small` 轻量权重当前仍以明文 `.xqnn` 经内网代理 `https://api.xiangqix.com/v1/download/xqnn/v6_0_small/xiangqix_v6_0_small.xqnn` 从分发桶 `xiangqix-dist` 读取（wasm 侧已有 `engine_load_pack`
  AEAD 能力，但下载链路尚未接入自动解密），可纳入后续迭代；客户端禁止回退 `dl.xiangqix.com` 等 OSS 公网直链。
