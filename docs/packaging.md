# 安装包（v1.0）

**内置** `xiangqix-engine` 与钉扎资产——自训评估网 `xiangqix_v7_0.xqnn`、官方开局库 `xiangqix_book_v7.xqbook` 与去重残局库分片 `xiangqix_tb_v7`（25 个 `.xqtb`）均打进安装包（见 [licensing.md](licensing.md)）；外部引擎与权重仍外置。发版前执行 `./scripts/fetch-engine-net.sh`（`dev-desktop.sh` / `build-desktop.sh` / CI 已自动调用；本地快速跳过残局库可设 `XIANGQIX_SKIP_TB=1`）。

版本号与 `apps/desktop/package.json`、`src-tauri/tauri.conf.json` 对齐为 **1.6.0**。

## 发版流程（三层）

打包耗时约 25 分钟且 macOS runner 计费，因此验证与打包分离：

| 层 | Workflow / 脚本 | 触发 | 产出 |
|----|-----------------|------|------|
| L1 快速检查 | `.github/workflows/ci.yml` | 每次 push / PR | fmt/clippy/test/wasm build/前端 build，约 1 分钟，不出包 |
| L2 打包发布 | `.github/workflows/release.yml` | 手动 Run workflow 或推送 `v*` tag | 四平台安装包 + SHA-256，上传 GitHub Release |
| L3 上线官网 | `./scripts/publish-release.sh` | 人工执行（建议审批后） | 复用 WorkBuddy 的阿里云凭证上传到 OSS 版本化路径 → 校验 → 原子更新 `version.json` |

发版前置检查（官方加密资产，详见 [asset-distribution.md](asset-distribution.md)）：
- **内置资产自 v1.5.0 起已全量加密**：权重、开局库、25 片残局库均打包为 `key_id=1` 的 `.xqpack`，
  存放于 OSS `assets/v7/`，客户端统一经内网代理 `https://api.xiangqix.com/v1/download/assets/v7/` 读取（`oss_proxy::resolve_download_urls` 会把旧 OSS 公网 URL 改写为代理），由 `engine-net.json` 钉扎字节数与 SHA-256。
  打包目录中不得残留明文 `.xqnn` / `.xqbook` / `.xqtb`（`tauri.conf.json` 按整个目录打包）。
- `release.yml` 三平台打包都会注入 CI Secret `XIANGQIX_ASSET_KEY_SEED`（64 位 hex）。**该 Secret 必须与资产打包时的
  `--seed-hex` 一致**，否则官方包解不开资产、内置引擎加载失败（无 seed 时构建仍成功，但只支持明文或 `key_id=0`
  测试包，易被忽略）。seed 生产后不可轮换，须离线备份。可用
  `XIANGQIX_ASSET_KEY_SEED=... cargo test --lib compiled_seed_unlocks_real_builtin_packs`
- **按需资产清单自 v1.5.1 起启用**：主源 `https://api.xiangqix.com/v1/download/assets/manifest.json`（经 xiangqix-server 内网代理读取 OSS `assets/manifest.json`），备用源 GitHub `zpjio/xiangqix` 的 `assets-v1` tag 中同名 `manifest.json`（两源保持逐字节一致），均为 Ed25519 签名清单，客户端用 `model_install.rs::XIANGQIX_MODEL_PUBKEY_HEX` 验签。签名私钥离线保存在 `~/Documents/苹果开发者/XiangqiX-asset-manifest.key`，**不在仓库/CI**。自 v1.5.2 起清单已挂入三项官方资产（`xiangqix-nnue-v7`/`xiangqix-book-v7`/`xiangqix-tb-v7`，`channel=base`、`key_id=1` 由内置 seed 解密、下载 URL 统一指向内网代理 `https://api.xiangqix.com/v1/download/assets/v7/*.xqpack`、`minApp=1.5.2`），2026-12-19 重签后双源 SHA-256 `244c807f…aa17`（签名已更新，旧清单 URL 在客户端也会被改写为代理）。后续增删资产用同一私钥重签并更新两源即可，**无需再发版**。载荷格式为 `xq-asset-manifest-v1:<schema>:<brand>:<assetLicense>:<assets_json>`，其中 `assets_json` 必须与 Rust `serde_json::to_string` 逐字节一致（compact + camelCase + 字段顺序按 `AssetCatalogEntry` 定义）。
  验证 build.rs 拆分的 seed 能解开真实资产。
- 若本轮升级了引擎，同步 `release.yml` 的 `ref`、`engine-net.json` 的 `engineRef`、`Cargo.lock` 三处版本。

发版步骤：
1. 修改 `package.json` / `tauri.conf.json` 版本号并推送（`ci.yml` 自动快速检查）。
2. Actions → **release** → Run workflow（可传 tag，留空则用当前版本），或 `git tag v1.6.0 && git push origin v1.6.0`。release 会断言 tag 与代码版本一致，任一平台签名/公证缺失即失败。
3. 在 Release 页确认安装包与 `SHA256SUMS-*.txt` 齐全。
4. 先 `DRY_RUN=1 ./scripts/publish-release.sh` 预览，确认后运行 `./scripts/publish-release.sh`。OSS 凭证默认复用 WorkBuddy 已连接的阿里云（Workbench CLI 的 active profile，桶 `oss://xiangqix-website`），无需再配一套 AccessKey；如需覆盖可设 `OSS_ACCESS_KEY_ID`/`OSS_ACCESS_KEY_SECRET`、`OSS_BUCKET`。`INTERNAL_DOWNLOAD_BASE` 默认 `https://api.xiangqix.com/v1/download`，脚本会拒绝指向 `www.xiangqix.com` / `xiangqix.com` / `dl.xiangqix.com` / `*.aliyuncs.com` 等 OSS 公网直连地址。脚本先传版本化安装包并逐个经代理 HEAD 校验，最后才更新 `version.json` 与 `latest.json`，并保留 `version.json.bak` 供回滚。

> 注意：线上 `version.json`、`latest.json`、`assets/manifest.json` 已统一为内网代理 URL（2026-12-19 核验，无 OSS 公网直链）；客户端主清单入口为 `https://api.xiangqix.com/v1/download/version.json` / `latest.json`，不再读取 `www.xiangqix.com` 同源清单。服务端对官网桶缺失对象已改判 `404`（不再把 `index.html` fallback 当下载内容返回）。

### 下载链路（version.json + latest.json）

所有客户端下载统一经 `xiangqix-server` 内网代理 `https://api.xiangqix.com/v1/download/<key>`（在 `download_channel.mode=cdn` 且 key 命中白名单时 302 到 CDN 签名 URL），禁止直连 OSS 公网域名。安装包本体存 OSS `dl/<version>/`：

- **桌面端手动下载 / 应用内检查更新 / 一键更新**：`version.json` 的 `platforms`、`internalDownloadBase`（`https://api.xiangqix.com/v1/download`）+ `objectKeys.<os>` 均指向代理 URL（`GET /v1/download/dl/<version>/<file>`），由 xiangqix-server 用 OSS **内网 endpoint** 流式转发；带 `XiangqiX-Desktop/<version>` UA 供服务端统计来源。桌面端 `oss_proxy.rs` 会把清单中残留的官方 OSS URL 强制改写为代理 URL，仅保留 GitHub 等非 OSS 回退源，不再回退 OSS 公网直链。
- **官网手动下载**：`DownloadCenter` 运行时读取代理 `version.json`，使用 `resolveReleaseDownloadUrl` 把下载地址统一解析为内网代理 / CDN URL，不回退同源 `/version.json` 或 OSS 公网直链。
- **应用内自动更新**（tauri-plugin-updater，客户端主 endpoint 为 `https://api.xiangqix.com/v1/download/latest.json`）：`latest.json` 四个平台 URL 均指向代理：
  - macOS → `X.app.tar.gz`（**updater 专用 bundle，与 `.dmg` 字节不同**，发布脚本单独上传）
  - Windows → `XiangqiX-<version>-setup.exe`
  - Linux → `XiangqiX-<version>.AppImage`

> 区分：`/v1/download/{key}` = 内网下载代理（安装包字节流，客户端用）；`/v1/admin/downloads` = 管理员下载**统计**接口（需 admin 鉴权、返回 JSON 汇总，供后台看板用）。二者不可混用。

`release.yml` 生成的 `latest.json` 即使仍带旧 OSS URL，`publish-release.sh` 也会**再次强制改写**各平台 URL 为 `INTERNAL_DOWNLOAD_BASE/dl/<version>/...`，并在线上复验 `latest.json` 为合法 JSON、版本一致且所有 URL 走代理。minisign 签名绑定的是**文件字节而非 URL**，OSS 上放的是同字节文件，故签名仍有效；`.sig` 由 CI 用签名私钥生成，随 Release 上传。

> GitHub Release 仍保留原始产物与一份 `latest.json` 作为备用参考（`releases/latest/download/latest.json`），其 URL 可能是 GitHub 域名；生产客户端只配置代理主 endpoint，不会回退到 OSS 公网直链。GitHub CDN 对该别名有缓存，更新后短期可能仍是旧内容，不影响主路径。

## 一键脚本

```bash
./scripts/dev-desktop.sh     # 开发窗
./scripts/build-desktop.sh   # check link crates + vite；有 WebKit 时 tauri build
```

产物目录（tauri build 成功时）：

`apps/desktop/src-tauri/target/release/bundle/`

## 应用图标

品牌标为红底「象」（与标题栏一致），源图 `apps/desktop/app-icon-src/xq-logo-1024.png`。

| 平台 | 打包用图标 | 安装后出现位置 |
|------|------------|----------------|
| Windows | `icons/icon.ico` | 资源管理器 / 任务栏 / NSIS 安装包 |
| macOS | `icons/icon.icns` | Dock / Finder / `.app`·DMG |
| Linux | `icons/icon.png` 等 PNG | `.desktop` / 启动器 / `.deb`·AppImage |

重新生成全套尺寸：

```bash
cd apps/desktop && npx tauri icon app-icon-src/xq-logo-1024.png -o src-tauri/icons
```

运行时窗口图标由 `src-tauri/src/lib.rs` 的 `set_icon(icon.png)` 再设一遍，避免仅依赖 shell 缓存。

## Linux

| 产物 | 说明 |
|------|------|
| `.deb` / AppImage | `tauri.conf` bundle targets：`deb` + `appimage` |
| 二进制 | `target/release/` 下主程序 |
| 图形栈兼容 | 启动时若检测到 Wayland 或 NVIDIA 专有驱动且未显式覆盖，自动设置 `WEBKIT_DISABLE_DMABUF_RENDERER=1` 避免 WebKitGTK DMABUF 白屏/崩溃；如需强制开启可设置 `XIANGQIX_FORCE_DMABUF=1` |

CI：发布流水线 `release.yml` 的 `build-linux` job 在 Ubuntu 安装 WebKit/GTK 后执行 `npm run tauri build`。
（三端打包矩阵见 `.github/workflows/release.yml`；快速检查 `ci.yml` 不出包；本机发版可执行 `./scripts/build-desktop.sh`。）

## Windows

- Runner / 本机：`npm run tauri build` → NSIS（`bundle.targets` 含 `nsis`；中文/英文可选向导，免 WiX；`xq_link_capture` / `xq_link_input` 按 `cfg(windows)` 自动启用原生截屏与输入驱动）
- `msi` 已移出默认 targets：非主渠道，且需要本机安装 WiX Toolset v3

## macOS

- 本机默认 `npm run tauri build` 只出当前架构 DMG；发布用 universal：`npm run tauri build -- --target universal-apple-darwin -b dmg`，产出 `target/universal-apple-darwin/release/bundle/dmg/` 下的单个 DMG，**Intel 与 Apple Silicon 通吃**（体积约为单架构两倍）。客户端 `app_update.rs` 按 `macos` 一个键取包，universal 使架构路由无需改动。
- 官网直装的 DMG **必须签名 + 公证 + staple**,否则 macOS 15+ 的 Gatekeeper 会直接拦截(不是「右键打开」能绕过的)。发布流水线 `release.yml` 的 `build-macos` job 接好这条链路：**Secrets 缺失直接失败**（不产出不可用的未签名/未公证包），并在上传前用 `codesign --verify` / `spctl` / `xcrun stapler validate` 逐项校验。快速检查 `ci.yml` 已不再构建 DMG。

### 一次性凭证配置

在本机(需 `gh` 已登录账号且有 repo 权限)运行:

```bash
./scripts/setup-macos-signing.sh
```

脚本会引导你在 Apple Developer 生成 **Developer ID Application** 证书(只有 Account Holder 能创建)与 **App Store Connect API Key**,把 `.p12` 与 `.p8` 导出成 base64,并通过 `gh secret set` 写入以下 Secrets:

| Secret | 说明 |
|--------|------|
| `APPLE_CERTIFICATE` | Developer ID Application 证书 `.p12` 的 base64 |
| `APPLE_CERTIFICATE_PASSWORD` | 上面 `.p12` 的导出密码 |
| `KEYCHAIN_PASSWORD` | CI 临时 keychain 密码(可选,默认 `xiangqix-ci`) |
| `APPLE_API_ISSUER` | App Store Connect 的 Issuer ID |
| `APPLE_API_KEY` | API Key 的 Key ID |
| `APPLE_API_KEY_P8` | 下载的 `.p8` 私钥的 base64 |

旧方式(Apple ID + 应用专用密码)仍作为回退:若未设 `APPLE_API_*`,可改用 `APPLE_ID` + `APPLE_PASSWORD`(须是 app-specific password,不是登录密码)。脚本生成的 `.p12`/`.p8` 中间文件在运行结束时删除,私钥只以加密 Secret 形式留在仓库。

### CI 流程

`release.yml` 的 `build-macos` 中 `configure apple signing & notarization` 步骤会:解码证书 → 建临时 keychain → 导入并提取 Developer ID 身份 → 恢复 `.p8` → 注入环境变量。随后 `npm run tauri build -- --target universal-apple-darwin -b dmg` 由 Tauri 2 自动完成签名、公证与 staple。产物在 `target/universal-apple-darwin/release/bundle/dmg/`，上传前用 `xcrun stapler validate <dmg>` 验证票证。

本机发版:证书装进 login 钥匙串后直接 `./scripts/build-desktop.sh`,Tauri 会用 `security find-identity` 找到的身份签名;可用 `spctl -a -vvv -t install <app>` 与 `xcrun stapler validate` 验证。


## Release 清单

见 [v1-release.md](v1-release.md)。

## 应用更新清单（轻量检查）

桌面端每 24 小时自动静默检查更新（含启动检查及长期驻留/休眠唤醒跨天检查，发现新版本并缓存结果），亦可在 **顶部 `?` 帮助与用户手册 → 关于与更新** 或 **设置 → 关于** 手动点击 **检查更新**（GET 远程 JSON；默认地址 `https://api.xiangqix.com/v1/download/version.json`，与 `apps/desktop/src/productLinks.ts` / `src-tauri/src/app_update.rs` 同步，桌面端亦支持通过环境变量 `XIANGQIX_UPDATE_MANIFEST_URL` 覆盖为自定义 `https://` 清单地址）。

约定字段：

```json
{
  "version": "1.6.0",
  "downloadUrl": "https://xiangqix.com",
  "platforms": {
    "macos": "https://api.xiangqix.com/v1/download/dl/1.6.0/XiangqiX-1.6.0-universal.dmg",
    "windows": "https://api.xiangqix.com/v1/download/dl/1.6.0/XiangqiX-1.6.0-setup.exe",
    "linux": "https://api.xiangqix.com/v1/download/dl/1.6.0/XiangqiX-1.6.0.AppImage"
  },
  "notes": "",
  "internalDownloadBase": "https://api.xiangqix.com/v1/download",
  "objectKeys": {
    "macos": "dl/1.6.0/XiangqiX-1.6.0-universal.dmg",
    "windows": "dl/1.6.0/XiangqiX-1.6.0-setup.exe",
    "linux": "dl/1.6.0/XiangqiX-1.6.0.AppImage"
  }
}
```

- `version`：最新 semver；高于本机则触发顶部横幅与关于页下载提示
- `platforms.<os>` / `downloadUrl`：可选 `https://` 下载地址（按 `platforms.<当前系统>` → `downloadUrl` → 默认 `DOWNLOAD_URL` `https://xiangqix.com` 顺序回退；非 `https://` 地址会被忽略；官方 OSS 公网 URL 会被 `oss_proxy.rs` 强制改写为内网代理 URL，不会原样返回）
- `notes`：可选短说明
- `internalDownloadBase` + `objectKeys`：**内网下载代理**（v1.5.3 起客户端支持）。客户端优先以 `internalDownloadBase/<objectKeys.<当前系统>>` 下载安装包，经 xiangqix-server 的 `/v1/download/{key}` 从 OSS **内网 endpoint** 流式转发，规避 OSS 公网流出费用；两个字段由 `publish-release.sh` 默认写入。主清单地址为 `https://api.xiangqix.com/v1/download/version.json`。注意 `/v1/admin/downloads` 是管理员**下载统计**接口（需鉴权、返回 JSON），不是安装包下载地址。

官网与默认下载页常量均已指向 `https://xiangqix.com`；客服通道 `SUPPORT_URL` 仍留空占位。
