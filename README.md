# XiangqiX / 象棋X

Cross-platform Xiangqi analysis host.

- **Desktop**: Tauri + local UCI engines (Pikafish), V2.5.3-class analysis density
- **Mobile**: separate Flutter app (view scores / short analysis)
- **Shared**: thin Rust crates for rules / FEN / PGN / UCI wire parse only

Not affiliated with 鲨鱼象棋 / ChessShark. No registration gate.

## Layout (target)

```
xiangqix/
  crates/xq_rules
  crates/xq_pgn
  crates/xq_uci_wire
  crates/xq_uci_host_desktop
  apps/desktop/
  apps/mobile/
  docs/
  fixtures/
```

## License

Application shell: TBD (prefer MIT/Apache-compatible deps).  
Bundled Pikafish: GPLv3 — see `docs/licensing.md` when added.
