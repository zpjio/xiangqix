# xq_rules

Authoritative Xiangqi rules and board representation for XiangqiX:

- 9×10 board state, strict `FEN` parsing/serialization, and legal move generation
- Chinese WXF notation parsing and formatting (`parse_wxf` / `format_wxf`, including tandem pieces and multi-pawn columns)
- Zobrist position and horizontal-mirror hashing (`zobrist_key`, `zobrist_mirror_key`)
- Setup validation (`validate_setup`), tactical threat detection (`analyze_tactical_threats`), and repetition / perpetual-check / 60-move draw adjudication (`adjudicate_history`)
