# xq_uci_host_desktop

Spawn and talk to a local UCI or UCCI Xiangqi engine (e.g. Pikafish) with automatic UCI→UCCI protocol detection and OS-level child lifecycle guards (`os_guard`).

```bash
export XIANGQIX_ENGINE=/path/to/Pikafish-Linux-x86-64-universal
# nnue should sit beside the binary (working_dir defaults to its parent)
cargo test -p xq_uci_host_desktop -- --nocapture
```

Does not vendor engine binaries or NNUE weights.
