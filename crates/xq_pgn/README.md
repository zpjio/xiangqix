# xq_pgn

Xiangqi PGN-XQ and recursive variation tree (`MoveTree`) parser & exporter for XiangqiX:

- Parse single / multi-game PGN in both ICCS/UCI coordinates (including hyphenated ICCS) and Chinese WXF notation (`炮二平五` / `炮2平5`)
- Full recursive RAV variation tree `( ... )`, NAGs (`$1..$6` / `!!`, `!`, `!?`, `?!`, `?`, `??`), and board annotations (`[%cal]`, `[%csl]`)
- Replay and legal move validation from custom `FEN` or `START_FEN` via `xq_rules`
- Export PGN-XQ with `[Game "Chinese Chess"]`, `Red`/`Black`, `Format "ICCS"` or Chinese notation, and optional `{%eval …}` centipawn/mate comments
