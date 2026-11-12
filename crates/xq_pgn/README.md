# xq_pgn

Minimal Xiangqi PGN-XQ helpers for XiangqiX:

- Parse single / multi-game PGN (ICCS/UCI tokens; hyphenated ICCS normalized)
- Replay from `FEN` or startpos via `xq_rules`
- Export PGN-XQ with `[Game "Chinese Chess"]`, `Red`/`Black`, `Format "ICCS"`

Optional `{%eval …}` comments are round-tripped as red-advantage centipawns (`evals_cp`).

Does **not** parse Chinese notation, RAV variations, or NAGs.
