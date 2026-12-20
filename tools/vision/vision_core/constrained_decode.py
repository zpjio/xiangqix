"""Clean-room Xiangqi physical hard-constraint global board decoder.

Python mirror of `crates/xq_link_vision/src/constrained_decode.rs`.
When the raw argmax board is already a legal Xiangqi setup, it is returned
untouched. Otherwise it applies domain hard-masks (palace, advisor, elephant,
uncrossed pawn files) and enforces piece-count caps & non-facing kings via
minimum-cost log-likelihood repair.
"""

from __future__ import annotations

import math

import numpy as np

RED_PALACE = {(r, f) for r in (0, 1, 2) for f in (3, 4, 5)}
BLACK_PALACE = {(r, f) for r in (7, 8, 9) for f in (3, 4, 5)}

RED_ADVISORS = {(0, 3), (0, 5), (1, 4), (2, 3), (2, 5)}
BLACK_ADVISORS = {(9, 3), (9, 5), (8, 4), (7, 3), (7, 5)}

RED_ELEPHANTS = {(0, 2), (0, 6), (2, 0), (2, 4), (2, 8), (4, 2), (4, 6)}
BLACK_ELEPHANTS = {(9, 2), (9, 6), (7, 0), (7, 4), (7, 8), (5, 2), (5, 6)}

RED_PAWNS_OK = {(r, f) for r in (3, 4) for f in (0, 2, 4, 6, 8)} | {
    (r, f) for r in range(5, 10) for f in range(9)
}
BLACK_PAWNS_OK = {(r, f) for r in (5, 6) for f in (0, 2, 4, 6, 8)} | {
    (r, f) for r in range(0, 5) for f in range(9)
}

PIECE_CAPS: dict[int, int] = {
    1: 2,
    2: 2,
    3: 2,
    4: 2,
    5: 1,
    6: 2,
    7: 5,
    8: 2,
    9: 2,
    10: 2,
    11: 2,
    12: 1,
    13: 2,
    14: 5,
}


def _is_class_legal_at(cls_id: int, rank: int, file_idx: int) -> bool:
    if cls_id in (0, 1, 2, 6, 8, 9, 13):
        return True
    sq = (rank, file_idx)
    if cls_id == 5:
        return sq in RED_PALACE
    if cls_id == 12:
        return sq in BLACK_PALACE
    if cls_id == 4:
        return sq in RED_ADVISORS
    if cls_id == 11:
        return sq in BLACK_ADVISORS
    if cls_id == 3:
        return sq in RED_ELEPHANTS
    if cls_id == 10:
        return sq in BLACK_ELEPHANTS
    if cls_id == 7:
        return sq in RED_PAWNS_OK
    if cls_id == 14:
        return sq in BLACK_PAWNS_OK
    return False


def _log_softmax_rows(logits: np.ndarray) -> np.ndarray:
    m = logits.max(axis=1, keepdims=True)
    shifted = logits - m
    return shifted - np.log(np.sum(np.exp(shifted), axis=1, keepdims=True) + 1e-12)


def _kings_facing(board: list[list[int]]) -> tuple[bool, tuple[int, int] | None, tuple[int, int] | None]:
    rk = bk = None
    for r in range(10):
        for f in range(9):
            if board[r][f] == 5:
                rk = (r, f)
            elif board[r][f] == 12:
                bk = (r, f)
    if rk is None or bk is None or rk[1] != bk[1]:
        return False, rk, bk
    f = rk[1]
    lo, hi = min(rk[0], bk[0]) + 1, max(rk[0], bk[0])
    facing = all(board[r][f] == 0 for r in range(lo, hi))
    return facing, rk, bk


def _decode_one_orientation(logp_90x15: np.ndarray) -> tuple[list[list[int]], float, bool]:
    # Build legality-masked log probabilities
    masked = np.full_like(logp_90x15, -1e9, dtype=np.float64)
    for r in range(10):
        for f in range(9):
            idx = r * 9 + f
            for c in range(15):
                if _is_class_legal_at(c, r, f):
                    masked[idx, c] = float(logp_90x15[idx, c])

    chosen = np.argmax(masked, axis=1).astype(np.int32)
    repaired = False

    # Enforce exactly 1 Red King (5) and 1 Black King (12)
    for king_cls, palace in ((5, RED_PALACE), (12, BLACK_PALACE)):
        cur = [r * 9 + f for r in range(10) for f in range(9) if chosen[r * 9 + f] == king_cls]
        if len(cur) == 0:
            repaired = True
            best_idx = max(
                (r * 9 + f for (r, f) in palace),
                key=lambda i: masked[i, king_cls] - masked[i, chosen[i]],
            )
            chosen[best_idx] = king_cls
        elif len(cur) > 1:
            repaired = True
            keep = max(cur, key=lambda i: masked[i, king_cls])
            for i in cur:
                if i == keep:
                    continue
                row = masked[i].copy()
                row[king_cls] = -1e9
                chosen[i] = int(np.argmax(row))

    # Enforce upper piece count caps via min log-prob drop greedy repair
    for _ in range(32):
        counts: dict[int, list[int]] = {}
        for i in range(90):
            c = int(chosen[i])
            if c > 0:
                counts.setdefault(c, []).append(i)
        overflow = None
        for c, idxs in counts.items():
            if len(idxs) > PIECE_CAPS[c]:
                overflow = (c, idxs)
                break
        if overflow is None:
            break
        repaired = True
        c, idxs = overflow
        # Replace the square with smallest penalty to switch to best non-overflow class
        best_move: tuple[float, int, int] | None = None
        for i in idxs:
            cur_lp = masked[i, c]
            alt_lp = -1e18
            alt_c = 0
            for nc in range(15):
                if nc == c or nc in (5, 12):
                    continue
                if nc > 0 and len(counts.get(nc, ())) >= PIECE_CAPS[nc]:
                    continue
                if masked[i, nc] > alt_lp:
                    alt_lp = masked[i, nc]
                    alt_c = nc
            cost = cur_lp - alt_lp
            if best_move is None or cost < best_move[0]:
                best_move = (cost, i, alt_c)
        if best_move is not None:
            chosen[best_move[1]] = best_move[2]

    board = [[int(chosen[r * 9 + f]) for f in range(9)] for r in range(10)]

    # Check raw legality change
    raw_board = np.argmax(logp_90x15, axis=1).reshape(10, 9)
    if not np.array_equal(raw_board, np.asarray(board)):
        repaired = True

    facing, rk, bk = _kings_facing(board)
    score = float(sum(logp_90x15[i, chosen[i]] for i in range(90)))
    if facing and rk is not None and bk is not None:
        score -= 25.0  # heavy penalty if still facing after constraints
    return board, score, repaired


def decode_constrained_board(
    cell_logits: np.ndarray,
    orient_logits: np.ndarray | None = None,
) -> tuple[list[list[int]], str, bool]:
    """Decode calibrated `[90, 15]` logits into a legal Xiangqi board.

    Returns `(board[rank][file], chosen_orientation, was_repaired)`.
    """
    logits = np.asarray(cell_logits, dtype=np.float64)
    if logits.shape != (90, 15):
        raise ValueError(f"Expected cell_logits shape (90, 15), got {logits.shape}")
    logp = _log_softmax_rows(logits)

    # Check current orientation directly (rank=0 Red bottom)
    board_a, score_a, rep_a = _decode_one_orientation(logp)

    # If orient_logits strongly favors flipped, check rotated 180° too
    if orient_logits is not None and len(orient_logits) == 2:
        ol = np.asarray(orient_logits, dtype=np.float64)
        ol = ol - ol.max()
        op = np.exp(ol) / (np.sum(np.exp(ol)) + 1e-12)
        score_a += math.log(max(1e-6, float(op[0])))

        logp_rot = logp[::-1].copy()
        board_b, score_b, rep_b = _decode_one_orientation(logp_rot)
        score_b += math.log(max(1e-6, float(op[1])))
        if score_b > score_a + 1.5:
            return board_b, "black_bottom", rep_b

    return board_a, "red_bottom", rep_a
