# Agent guide — XiangqiX / 象棋X

Cross-platform Xiangqi analysis host. Prefer project docs and Cursor rules over generic coding/aesthetic skills.

## Docs (source of truth)

| Doc | Purpose |
|-----|---------|
| [docs/ui-principles.md](docs/ui-principles.md) | IA slots, density, anti-patterns |
| [docs/interaction-patterns.md](docs/interaction-patterns.md) | Core flows (move, FEN, palette, engine) |
| [docs/mobile-scope.md](docs/mobile-scope.md) | Mobile do / don't |
| [docs/desktop-parity.md](docs/desktop-parity.md) | Desktop capability boundaries and non-goals |
| [docs/licensing.md](docs/licensing.md) | License, engines, trademarks |
| [docs/game-library.md](docs/game-library.md) | History + local PGN library |
| [docs/play-vs-engine.md](docs/play-vs-engine.md) | Desktop play-vs-engine scope |
| [docs/game-review.md](docs/game-review.md) | Whole-game analysis / eval graph |
| [docs/connect-parity.md](docs/connect-parity.md) | Connect / 连线 pipeline and acceptance |
| [docs/v1-release.md](docs/v1-release.md) | v1.0 scope and release gates |
| [docs/packaging.md](docs/packaging.md) | Packaging / CI artifacts |
| [docs/user-guide.md](docs/user-guide.md) | End-user setup |

## Cursor rules

| Rule | Scope |
|------|--------|
| `.cursor/rules/xiangqix-core.mdc` | Always — product, crates, licensing |
| `.cursor/rules/xiangqix-ui.mdc` | `apps/desktop/**`, `apps/mobile/**` |
| `.cursor/rules/xiangqix-desktop-parity.mdc` | Desktop app + `crates/xq_uci*` |

## Layout

```
crates/          # thin Rust: rules / PGN / UCI only
apps/desktop/    # Tauri 2 + Vite + React
apps/mobile/     # Flutter (independent)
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
