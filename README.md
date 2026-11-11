# XiangqiX / 象棋X

Cross-platform Xiangqi analysis host.

- **Desktop**: Tauri + local UCI engines (Pikafish), V2.5.3-class analysis density
- **Mobile**: separate Flutter app (view scores / short analysis)
- **Shared**: thin Rust crates for rules / FEN / PGN / UCI wire parse only

Not affiliated with 鲨鱼象棋 / ChessShark. No registration gate.

## Layout

```
xiangqix/
  Cargo.toml                 # Rust workspace
  crates/
    xq_rules/                # rules helpers (stub)
    xq_pgn/                  # PGN helpers (stub)
    xq_uci_wire/             # UCI wire parse (stub)
    xq_uci_host_desktop/     # desktop UCI host (stub)
  apps/
    desktop/                 # Tauri 2 + Vite + React (象棋X)
    mobile/                  # Flutter placeholder
  docs/                      # product / licensing notes (when present)
  fixtures/                  # sample positions / PGN
```

## Develop

```bash
# Shared Rust crates
cargo check

# Desktop (needs Tauri Linux prerequisites: webkit2gtk, etc.)
cd apps/desktop && npm install && npm run tauri dev
```

JieqiBox MIT pattern only — do not vendor third-party engine trees. No Shark binaries / NNUE in-repo.

## License

Application shell: TBD (prefer MIT/Apache-compatible deps).  
Bundled Pikafish: GPLv3 — see `docs/licensing.md` when added.
