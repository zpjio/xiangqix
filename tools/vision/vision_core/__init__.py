"""XiangqiX Vision v2 clean-room core package (Apache-2.0).

Shared constants, dual-half homography geometry, legal Xiangqi position
generator, rich CJK domain-randomization renderer, constrained global board
decoder, and streaming/disk dataset adapters.
"""

from __future__ import annotations

BRAND_ID = "xiangqix.com"
ASSET_LICENSE = "XiangqiX-Asset-1.0"

LOC_INPUT_SIZE = 320
GRID_CELL_SIZE = 64
GRID_CROP_SCALE = 1.08

CLASS_NAMES = [
    "00_empty",
    "01_red_rook",
    "02_red_knight",
    "03_red_bishop",
    "04_red_advisor",
    "05_red_king",
    "06_red_cannon",
    "07_red_pawn",
    "08_black_rook",
    "09_black_knight",
    "10_black_bishop",
    "11_black_advisor",
    "12_black_king",
    "13_black_cannon",
    "14_black_pawn",
]

PIECE_TO_CLASS_ID: dict[str, int] = {
    "R": 1,
    "N": 2,
    "B": 3,
    "E": 3,
    "A": 4,
    "K": 5,
    "C": 6,
    "P": 7,
    "r": 8,
    "n": 9,
    "b": 10,
    "e": 10,
    "a": 11,
    "k": 12,
    "c": 13,
    "p": 14,
}

CLASS_ID_TO_CHAR: dict[int, str] = {
    0: ".",
    1: "R",
    2: "N",
    3: "B",
    4: "A",
    5: "K",
    6: "C",
    7: "P",
    8: "r",
    9: "n",
    10: "b",
    11: "a",
    12: "k",
    13: "c",
    14: "p",
}

# 0 = empty, 1 = red, 2 = black
CLASS_ID_TO_CAMP: list[int] = [0] + [1] * 7 + [2] * 7

# 0 = empty, 1=R, 2=N, 3=B, 4=A, 5=K, 6=C, 7=P
CLASS_ID_TO_KIND: list[int] = [0, 1, 2, 3, 4, 5, 6, 7, 1, 2, 3, 4, 5, 6, 7]

# Canonical 8-keypoint ordering for DualHalfGeometry:
#   0: (0, 0) Top-Left        1: (8, 0) Top-Right
#   2: (8, 4) River-Top-Right 3: (0, 4) River-Top-Left
#   4: (0, 5) River-Bot-Left  5: (8, 5) River-Bot-Right
#   6: (8, 9) Bottom-Right    7: (0, 9) Bottom-Left
BOARD_KEYPOINTS_8: list[tuple[float, float]] = [
    (0.0, 0.0),
    (8.0, 0.0),
    (8.0, 4.0),
    (0.0, 4.0),
    (0.0, 5.0),
    (8.0, 5.0),
    (8.0, 9.0),
    (0.0, 9.0),
]

__all__ = [
    "BRAND_ID",
    "ASSET_LICENSE",
    "LOC_INPUT_SIZE",
    "GRID_CELL_SIZE",
    "GRID_CROP_SCALE",
    "CLASS_NAMES",
    "PIECE_TO_CLASS_ID",
    "CLASS_ID_TO_CHAR",
    "CLASS_ID_TO_CAMP",
    "CLASS_ID_TO_KIND",
    "BOARD_KEYPOINTS_8",
]
