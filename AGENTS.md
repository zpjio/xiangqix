# Agent guide — XiangqiX / 象棋X

Cross-platform Xiangqi analysis host. Prefer project docs and Cursor rules over generic coding/aesthetic skills.

## Docs (source of truth)

| Doc | Purpose |
|-----|---------|
| [docs/ui-principles.md](docs/ui-principles.md) | IA slots, density, anti-patterns |
| [docs/interaction-patterns.md](docs/interaction-patterns.md) | Core flows (move, FEN, palette, engine) |
| [docs/mobile-scope.md](docs/mobile-scope.md) | Mobile do / don't |
| [docs/v253-parity.md](docs/v253-parity.md) | Desktop P0/P1 and non-goals |
| [docs/licensing.md](docs/licensing.md) | License, engines, trademarks |
| [docs/game-library.md](docs/game-library.md) | History + local PGN library |
| [docs/agent-skills.md](docs/agent-skills.md) | When (not) to add Skills |
| [docs/play-vs-engine.md](docs/play-vs-engine.md) | Desktop play-vs-engine scope |
| [docs/game-review.md](docs/game-review.md) | Whole-game analysis / eval graph |
| [docs/design-brief.md](docs/design-brief.md) | Desktop UI handoff (pages + design package) |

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

Desktop tokens: `apps/desktop/src/index.css` (`--xq-*` + Tailwind). Do not invent per-screen palettes.

## Skills policy

Do **not** install generic aesthetic/UI skills. Domain Skills are deferred — see [docs/agent-skills.md](docs/agent-skills.md).
