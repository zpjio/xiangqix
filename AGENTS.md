# Agent guide — XiangqiX / 象棋X

Cross-platform desktop Xiangqi analysis host. Prefer project docs and Cursor rules over generic coding/aesthetic skills.

## Docs (source of truth)

| Doc | Purpose |
|-----|---------|
| [docs/ui-principles.md](docs/ui-principles.md) | IA slots, density, anti-patterns |
| [docs/interaction-patterns.md](docs/interaction-patterns.md) | Core flows (move, FEN, palette, engine) |
| [docs/desktop-parity.md](docs/desktop-parity.md) | Desktop capability boundaries and non-goals |
| [docs/licensing.md](docs/licensing.md) | License, engines, trademarks |
| [docs/asset-distribution.md](docs/asset-distribution.md) | 商业化引擎资产加密、密钥管理与发行规范 |
| [docs/game-library.md](docs/game-library.md) | History + local PGN library |
| [docs/account-sync.md](docs/account-sync.md) | Multi-platform account, light membership, and cloud sync protocol |
| [docs/play-vs-engine.md](docs/play-vs-engine.md) | Desktop play-vs-engine scope |
| [docs/engine-mobile-weights.md](docs/engine-mobile-weights.md) | Mobile/weapp NNUE integration roadmap vs desktop bundled `.xqnn` |
| [docs/game-review.md](docs/game-review.md) | Whole-game analysis / eval graph |
| [docs/link.md](docs/link.md) | Link / 自动连线架构、风控与验收 |
| [docs/link-dataset.md](docs/link-dataset.md) | 连线视觉数据集与标注规范 |
| [docs/link-models.md](docs/link-models.md) | 按需 AI 模型清单与签名 |
| [docs/v1-release.md](docs/v1-release.md) | v1.0 scope and release gates |
| [docs/packaging.md](docs/packaging.md) | Packaging / CI artifacts |
| [docs/user-guide.md](docs/user-guide.md) | End-user setup |

## Cursor rules

| Rule | Scope |
|------|--------|
| `.cursor/rules/xiangqix-core.mdc` | Always — product, crates, licensing |
| `.cursor/rules/xiangqix-ui.mdc` | `apps/desktop/**` |
| `.cursor/rules/xiangqix-desktop-parity.mdc` | Desktop app + `crates/xq_uci*` |

## Layout

```
crates/          # thin Rust: rules / pgn / uci / storage / sync_proto / book / cloudbook / link / wasm
apps/desktop/    # Tauri 2 + Vite + React
fixtures/        # sample positions / PGN
```

## Checks

```bash
./scripts/check.sh
```

Desktop UI: [xiangqix-ui](https://github.com/zpjio/xiangqix-ui) is the visual/IA reference (merged into `apps/desktop`). Tokens live in `apps/desktop/src/index.css` (`--xq-*` + Tailwind). Do not invent per-screen palettes.

## Skills

Do **not** install generic aesthetic/UI skills or design packs that override project tokens.
Domain Skills (Xiangqi/UCI) are deferred until a repeated workflow needs a `SKILL.md`; prefer docs + Cursor rules.
