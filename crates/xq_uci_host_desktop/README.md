# xq_uci_host_desktop

Spawn and talk to a local UCI engine (e.g. Pikafish).

```bash
export XIANGQIX_ENGINE=/path/to/Pikafish-Linux-x86-64-universal
# nnue should sit beside the binary (working_dir defaults to its parent)
cargo test -p xq_uci_host_desktop -- --nocapture
```

Does not vendor engine binaries or NNUE weights.
