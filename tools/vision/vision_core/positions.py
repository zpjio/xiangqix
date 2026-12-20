"""Procedural legal Xiangqi position generator across all game phases.

Enforces exact Xiangqi placement rules:
  - Both Kings strictly inside their 3x3 palaces and never facing each other unobstructed.
  - Advisors strictly on the 5 legal palace points.
  - Elephants strictly on the 7 legal home-side points.
  - Uncrossed Pawns strictly on their side's 5 valid pawn files (rank >= 3/4 for Red, etc.).
  - Piece counts obey standard caps (K=1, A<=2, B<=2, R<=2, N<=2, C<=2, P<=5).
"""

from __future__ import annotations

import random
from pathlib import Path

from .geometry import board_to_fen_placement

START_FEN = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1"

# Curated diverse legal openings (1..10 ply)
OPENING_FENS: list[str] = [
    START_FEN,
    "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR b - - 1 1",
    "rnbakab1r/9/1c4nc1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR w - - 2 2",
    "rnbakab1r/9/1c4nc1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C1N2/9/RNBAKAB1R b - - 3 2",
    "r1bakab1r/9/1cn3nc1/p1p1p1p1p/9/2P6/P3P1P1P/1CN1C1N2/9/R1BAKAB1R w - - 4 4",
    "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/4A4/RNBAK1BNR b - - 1 1",
    "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNB1KABNR b - - 1 1",
    "rnbakabnr/9/1c5c1/p1p1p1p1p/9/6P2/P1P1P3P/1C5C1/9/RNBAKABNR b - - 1 1",
    "rnbakabnr/9/1c5c1/p1p1p1p1p/9/2P6/P3P1P1P/1C5C1/9/RNBAKABNR b - - 1 1",
    "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C4C2/9/RNBAKABNR b - - 1 1",
    "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/2N6/R1BAKABNR b - - 1 1",
    "r1bakab1r/9/1cn3nc1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C1N2/4A4/RNBAK1B1R w - - 4 4",
    "r1bakab1r/9/1cn2cn2/p1p1p1p1p/9/2P6/P3P1P1P/1CN1C1N2/9/R1BAKAB1R w - - 5 5",
    "r1bakab1r/9/1cn4c1/p1p1p1p1p/6n2/2P6/P3P1P1P/1CN1C1N2/9/R1BAKAB1R w - - 6 6",
    "r1ba1ab1r/4k4/1cn1c1n2/p1p1p1p1p/9/2P6/P3P1P1P/1CN1C1N2/4A4/R1B1K1B1R w - - 8 8",
    "r1b1kab1r/4a4/1cn1c1n2/p1p1p1p1p/9/2P3P2/P3P3P/1CN1C1N2/4A4/R1BAK1BR1 w - - 8 8",
    "r1bak1b1r/4a4/2n1c1nc1/p1p1p1p1p/9/9/P1P1P1P1P/1CN1C1N2/4A4/R1BAK1B1R w - - 8 8",
    "2bakab1r/9/1cn2rnc1/p1p1p1p1p/9/6P2/P1P1P3P/1CN1C1N2/9/R1BAKAB1R w - - 6 6",
    "rnbakab1r/9/1c5cn/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR w - - 2 2",
    "rnbaka1nr/9/1c2b2c1/p1p1p1p1p/9/9/P1P1P1P1P/1C2C4/9/RNBAKABNR w - - 2 2",
]

# Legal domains as (rank, file) with rank=0 at Red bottom, rank=9 at Black top.
RED_PALACE = [(r, f) for r in (0, 1, 2) for f in (3, 4, 5)]
BLACK_PALACE = [(r, f) for r in (7, 8, 9) for f in (3, 4, 5)]

RED_ADVISORS = [(0, 3), (0, 5), (1, 4), (2, 3), (2, 5)]
BLACK_ADVISORS = [(9, 3), (9, 5), (8, 4), (7, 3), (7, 5)]

RED_ELEPHANTS = [(0, 2), (0, 6), (2, 0), (2, 4), (2, 8), (4, 2), (4, 6)]
BLACK_ELEPHANTS = [(9, 2), (9, 6), (7, 0), (7, 4), (7, 8), (5, 2), (5, 6)]

RED_PAWNS_UNCROSSED = [(r, f) for r in (3, 4) for f in (0, 2, 4, 6, 8)]
RED_PAWNS_CROSSED = [(r, f) for r in range(5, 10) for f in range(9)]

BLACK_PAWNS_UNCROSSED = [(r, f) for r in (5, 6) for f in (0, 2, 4, 6, 8)]
BLACK_PAWNS_CROSSED = [(r, f) for r in range(0, 5) for f in range(9)]

ALL_SQUARES = [(r, f) for r in range(10) for f in range(9)]


def kings_facing(board: list[list[int]]) -> bool:
    rk = bk = None
    for r in range(10):
        for f in range(9):
            c = board[r][f]
            if c == 5:
                rk = (r, f)
            elif c == 12:
                bk = (r, f)
    if rk is None or bk is None or rk[1] != bk[1]:
        return False
    f = rk[1]
    lo, hi = min(rk[0], bk[0]) + 1, max(rk[0], bk[0])
    return all(board[r][f] == 0 for r in range(lo, hi))


def _place_piece(
    board: list[list[int]],
    cls_id: int,
    candidates: list[tuple[int, int]],
    rng: random.Random,
) -> tuple[int, int] | None:
    empty = [(r, f) for (r, f) in candidates if board[r][f] == 0]
    if not empty:
        return None
    r, f = rng.choice(empty)
    board[r][f] = cls_id
    return (r, f)


def generate_random_board(
    rng: random.Random,
    phase: str = "mixed",
    rare_boost: bool = True,
) -> list[list[int]]:
    """Generate a legal Xiangqi board matrix `board[rank][file]` with class IDs 0..14."""
    if phase == "mixed":
        roll = rng.random()
        if roll < 0.14:
            phase = "opening"
        elif roll < 0.62:
            phase = "midgame"
        elif roll < 0.88:
            phase = "endgame"
        else:
            phase = "sparse"

    if phase == "opening":
        from .geometry import parse_fen_board

        return parse_fen_board(rng.choice(OPENING_FENS))

    if phase == "corner_heavy":
        from .geometry import parse_fen_board

        if rng.random() < 0.60:
            return parse_fen_board(rng.choice(OPENING_FENS))
        board = parse_fen_board(rng.choice(OPENING_FENS))
        corners = [(0, 0), (0, 8), (9, 0), (9, 8)]
        keep_corners = set(rng.sample(corners, k=rng.randint(2, 4)))
        removable = [
            (r, f)
            for r in range(10)
            for f in range(9)
            if board[r][f] not in (0, 5, 12) and (r, f) not in keep_corners
        ]
        n_clear = min(len(removable), rng.randint(2, 12))
        for r, f in rng.sample(removable, k=n_clear):
            board[r][f] = 0
        if kings_facing(board):
            return parse_fen_board(rng.choice(OPENING_FENS))
        return board

    for _attempt in range(32):
        board = [[0 for _ in range(9)] for _ in range(10)]
        # Kings (always exactly 1 per side)
        rk = _place_piece(board, 5, RED_PALACE, rng)
        bk_cands = list(BLACK_PALACE)
        rng.shuffle(bk_cands)
        bk = None
        for r, f in bk_cands:
            if rk is not None and f == rk[1]:
                # Temporarily allow; we check unobstructed later
                pass
            board[r][f] = 12
            bk = (r, f)
            break

        if phase == "sparse":
            target_extra = rng.randint(0, 6)
            p_adv = 0.55 if rare_boost else 0.35
            p_ele = 0.50 if rare_boost else 0.30
            caps = {1: 2, 2: 2, 6: 2, 7: 3}
        elif phase == "endgame":
            target_extra = rng.randint(6, 16)
            p_adv = 0.72 if rare_boost else 0.55
            p_ele = 0.68 if rare_boost else 0.50
            caps = {1: 2, 2: 2, 6: 2, 7: 5}
        else:  # midgame
            target_extra = rng.randint(16, 28)
            p_adv = 0.88
            p_ele = 0.84
            caps = {1: 2, 2: 2, 6: 2, 7: 5}

        # Advisors & Elephants placed in legal domains first
        for cls_id, dom, prob in (
            (4, RED_ADVISORS, p_adv),
            (11, BLACK_ADVISORS, p_adv),
            (3, RED_ELEPHANTS, p_ele),
            (10, BLACK_ELEPHANTS, p_ele),
        ):
            for _ in range(2):
                if rng.random() < prob:
                    _place_piece(board, cls_id, dom, rng)

        # Build remaining piece pool (R, N, C, P for both sides)
        pool: list[int] = []
        for cls_base in (1, 2, 6, 7):
            cnt_r = rng.randint(0, caps[cls_base])
            cnt_b = rng.randint(0, caps[cls_base])
            pool.extend([cls_base] * cnt_r)
            pool.extend([cls_base + 7] * cnt_b)
        rng.shuffle(pool)

        # Trim pool roughly to target_extra
        placed = sum(1 for r in range(10) for f in range(9) if board[r][f] != 0) - 2
        need = max(0, target_extra - placed)
        for cls_id in pool[:need]:
            if cls_id == 7:
                cands = RED_PAWNS_CROSSED if rng.random() < 0.62 else RED_PAWNS_UNCROSSED
            elif cls_id == 14:
                cands = BLACK_PAWNS_CROSSED if rng.random() < 0.62 else BLACK_PAWNS_UNCROSSED
            else:
                cands = ALL_SQUARES
            _place_piece(board, cls_id, cands, rng)

        if kings_facing(board):
            # Insert a random blocker between kings without exceeding piece caps
            if rk is not None and bk is not None and rk[1] == bk[1]:
                f = rk[1]
                mids = [(r, f) for r in range(rk[0] + 1, bk[0]) if board[r][f] == 0]
                eligible = [
                    cid
                    for cid in (1, 2, 6, 8, 9, 13)
                    if sum(c == cid for row in board for c in row) < 2
                ]
                if mids and eligible:
                    mr, mf = rng.choice(mids)
                    board[mr][mf] = rng.choice(eligible)
            if kings_facing(board):
                continue
        return board

    # Guaranteed valid fallback
    from .geometry import parse_fen_board

    return parse_fen_board(START_FEN)


def generate_random_position(
    rng: random.Random,
    phase: str = "mixed",
    rare_boost: bool = True,
) -> str:
    board = generate_random_board(rng, phase=phase, rare_boost=rare_boost)
    stm = "w" if rng.random() < 0.5 else "b"
    return f"{board_to_fen_placement(board)} {stm} - - 0 1"


def load_fen_file(path: Path) -> list[str]:
    fens: list[str] = []
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        fens.append(line)
    if not fens:
        raise ValueError(f"No valid FENs found in {path}")
    return fens
