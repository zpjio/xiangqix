"""High-realism clean-room Xiangqi board renderer with full Domain Randomization.

Covers:
  - Authentic CJK font discovery (simplified, traditional, regional variants)
  - 20 distinct themes cleanly split into 16 TRAIN_THEMES + 4 held-out VAL_OOD_THEMES
  - 4 piece material styles: carved_3d, flat_modern, inverted_solid, wood_textured
  - Non-uniform river gap + optional physical fold crease (`corners_8` dual-half GT)
  - Screen UI artifacts (last-move brackets, legal dots, check glow, DPI blur, JPEG)
  - Camera optical degradations (3D tilt, lighting gradient, glare, shadow, noise, blur)
  - Explicit occlusion ground truth (`occluded_mask: list[int]` length 90)
  - Negative non-board scenes (`render_negative_scene`) for Stage 1 rejection
"""

from __future__ import annotations

import io
import math
import random
import subprocess
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

from . import ASSET_LICENSE, BRAND_ID, CLASS_ID_TO_CHAR
from .geometry import DualHalfGeometry, parse_fen_board, project_point, solve_homography


@dataclass(frozen=True)
class ThemePalette:
    name: str
    bg: tuple[int, int, int]
    board: tuple[int, int, int]
    board_alt: tuple[int, int, int]
    line: tuple[int, int, int]
    disc: tuple[int, int, int]
    disc_rim: tuple[int, int, int]
    red_ink: tuple[int, int, int]
    black_ink: tuple[int, int, int]
    default_style: str = "carved_3d"
    # Used for inverted_solid style (solid colored discs with light ink)
    red_disc: tuple[int, int, int] = (182, 34, 34)
    black_disc: tuple[int, int, int] = (34, 38, 48)
    light_ink: tuple[int, int, int] = (250, 240, 214)


THEMES: dict[str, ThemePalette] = {
    # --- 16 training themes ---
    "wood_warm": ThemePalette(
        "wood_warm", (42, 36, 30), (224, 184, 122), (206, 162, 102), (72, 46, 24),
        (248, 232, 198), (138, 96, 52), (194, 28, 26), (28, 28, 32), "carved_3d",
    ),
    "wood_pale": ThemePalette(
        "wood_pale", (56, 52, 46), (238, 212, 166), (224, 196, 148), (88, 66, 40),
        (252, 244, 224), (160, 124, 80), (188, 34, 30), (32, 32, 36), "wood_textured",
    ),
    "mahogany": ThemePalette(
        "mahogany", (28, 18, 14), (148, 90, 56), (124, 70, 42), (48, 24, 14),
        (238, 214, 174), (96, 54, 30), (178, 24, 22), (24, 18, 16), "carved_3d",
    ),
    "walnut": ThemePalette(
        "walnut", (24, 20, 18), (122, 88, 62), (102, 72, 50), (42, 28, 18),
        (228, 208, 178), (82, 56, 36), (190, 32, 28), (22, 20, 22), "wood_textured",
    ),
    "jade": ThemePalette(
        "jade", (24, 40, 34), (184, 216, 192), (166, 200, 174), (36, 70, 52),
        (244, 248, 238), (64, 112, 86), (196, 32, 32), (22, 42, 34), "flat_modern",
    ),
    "slate": ThemePalette(
        "slate", (30, 34, 38), (196, 200, 206), (178, 184, 192), (52, 58, 70),
        (242, 244, 247), (98, 108, 122), (184, 40, 38), (30, 34, 44), "flat_modern",
    ),
    "dark_navy": ThemePalette(
        "dark_navy", (14, 18, 28), (38, 48, 70), (30, 40, 58), (118, 138, 174),
        (68, 78, 102), (154, 174, 206), (240, 92, 82), (226, 234, 248), "flat_modern",
        red_disc=(172, 46, 46), black_disc=(28, 42, 68), light_ink=(246, 242, 232),
    ),
    "dark_oled": ThemePalette(
        "dark_oled", (6, 6, 8), (24, 26, 32), (18, 20, 26), (108, 116, 132),
        (46, 50, 60), (138, 146, 164), (244, 78, 70), (228, 232, 240), "inverted_solid",
        red_disc=(168, 34, 36), black_disc=(44, 52, 66), light_ink=(248, 244, 228),
    ),
    "ivory": ThemePalette(
        "ivory", (50, 44, 38), (242, 232, 208), (228, 216, 190), (96, 76, 54),
        (252, 249, 240), (146, 122, 86), (202, 28, 28), (26, 26, 28), "carved_3d",
    ),
    "ink_paper": ThemePalette(
        "ink_paper", (68, 66, 62), (236, 232, 222), (222, 218, 206), (48, 44, 40),
        (248, 246, 240), (74, 70, 64), (176, 26, 24), (20, 20, 22), "flat_modern",
    ),
    "marble": ThemePalette(
        "marble", (44, 46, 50), (218, 220, 222), (196, 200, 204), (66, 70, 78),
        (244, 244, 242), (112, 116, 124), (188, 30, 32), (28, 30, 34), "carved_3d",
    ),
    "minimal_flat": ThemePalette(
        "minimal_flat", (245, 245, 247), (232, 206, 168), (224, 196, 156), (92, 68, 44),
        (255, 250, 240), (120, 88, 56), (204, 36, 36), (34, 34, 38), "flat_modern",
    ),
    "crimson_web": ThemePalette(
        "crimson_web", (36, 28, 26), (214, 174, 126), (198, 156, 108), (74, 46, 24),
        (248, 238, 218), (128, 86, 48), (196, 22, 22), (22, 28, 40), "inverted_solid",
        red_disc=(188, 36, 32), black_disc=(30, 36, 48), light_ink=(252, 244, 220),
    ),
    "bamboo": ThemePalette(
        "bamboo", (36, 42, 28), (206, 200, 146), (188, 182, 126), (68, 66, 36),
        (246, 240, 212), (116, 104, 62), (186, 30, 26), (28, 32, 22), "wood_textured",
    ),
    "sandstone": ThemePalette(
        "sandstone", (54, 48, 40), (208, 182, 148), (190, 164, 130), (84, 64, 46),
        (244, 232, 210), (132, 104, 72), (182, 34, 30), (34, 30, 28), "carved_3d",
    ),
    "steel_blue": ThemePalette(
        "steel_blue", (22, 32, 42), (168, 190, 208), (150, 172, 192), (42, 62, 82),
        (236, 242, 248), (82, 108, 132), (192, 36, 38), (24, 38, 54), "inverted_solid",
        red_disc=(178, 38, 44), black_disc=(26, 52, 74), light_ink=(248, 250, 252),
    ),
    # --- 4 strictly held-out OOD validation themes ---
    "parchment": ThemePalette(
        "parchment", (60, 56, 48), (214, 202, 174), (196, 182, 154), (68, 58, 44),
        (240, 232, 212), (116, 102, 78), (168, 38, 32), (42, 38, 32), "wood_textured",
    ),
    "emerald_felt": ThemePalette(
        "emerald_felt", (16, 38, 28), (52, 114, 80), (42, 98, 68), (214, 224, 198),
        (244, 236, 214), (124, 110, 78), (196, 28, 26), (26, 32, 28), "carved_3d",
        red_disc=(178, 32, 30), black_disc=(24, 48, 38), light_ink=(250, 242, 218),
    ),
    "rosewood": ThemePalette(
        "rosewood", (32, 18, 22), (162, 104, 86), (140, 86, 68), (58, 26, 24),
        (244, 224, 206), (112, 66, 52), (186, 24, 28), (28, 20, 22), "carved_3d",
        red_disc=(168, 28, 36), black_disc=(46, 30, 34), light_ink=(252, 236, 212),
    ),
    "high_contrast": ThemePalette(
        "high_contrast", (12, 12, 12), (244, 240, 228), (232, 228, 214), (18, 18, 18),
        (255, 255, 250), (30, 30, 30), (216, 18, 18), (10, 10, 12), "flat_modern",
        red_disc=(204, 20, 20), black_disc=(18, 18, 22), light_ink=(255, 252, 240),
    ),
}

TRAIN_THEMES = [
    "wood_warm", "wood_pale", "mahogany", "walnut",
    "jade", "slate", "dark_navy", "dark_oled",
    "ivory", "ink_paper", "marble", "minimal_flat",
    "crimson_web", "bamboo", "sandstone", "steel_blue",
]
VAL_OOD_THEMES = ["parchment", "emerald_felt", "rosewood", "high_contrast"]

# Traditional / Simplified / Regional Chinese glyph variants
GLYPH_VARIANTS: dict[str, dict[str, list[str]]] = {
    "trad": {
        "K": ["帥"], "A": ["仕"], "B": ["相"], "N": ["傌", "馬"], "R": ["俥", "車"], "C": ["炮", "砲"], "P": ["兵"],
        "k": ["將"], "a": ["士"], "b": ["象"], "n": ["馬"], "r": ["車"], "c": ["砲", "包"], "p": ["卒"],
    },
    "simp": {
        "K": ["帅"], "A": ["仕", "士"], "B": ["相"], "N": ["马"], "R": ["车"], "C": ["炮"], "P": ["兵"],
        "k": ["将"], "a": ["士"], "b": ["象"], "n": ["马"], "r": ["车"], "c": ["炮", "砲"], "p": ["卒"],
    },
    "mixed": {
        "K": ["帥", "帅"], "A": ["仕", "士"], "B": ["相"], "N": ["傌", "馬", "马"], "R": ["俥", "車", "车"],
        "C": ["炮", "砲"], "P": ["兵"],
        "k": ["將", "将"], "a": ["士", "仕"], "b": ["象"], "n": ["馬", "马"], "r": ["車", "车"],
        "c": ["砲", "炮", "包"], "p": ["卒"],
    },
}


@lru_cache(maxsize=8)
def discover_cjk_fonts_split(
    extra_dir: str | None = None,
) -> tuple[tuple[tuple[str, int], ...], tuple[tuple[str, int], ...]]:
    """Return `(extra_fonts, system_fonts)` so custom OFL-1.1 fonts can be prioritized."""
    extra_candidates: list[Path] = []
    if extra_dir:
        d = Path(extra_dir)
        if d.is_dir():
            for ext in ("*.ttf", "*.otf", "*.ttc"):
                extra_candidates.extend(sorted(d.rglob(ext)))

    sys_candidates: list[Path] = []
    try:
        out = subprocess.check_output(
            ["fc-list", ":lang=zh", "file"],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=5,
        )
        for line in out.splitlines():
            p = Path(line.strip().rstrip(":"))
            if p.is_file():
                sys_candidates.append(p)
    except Exception:
        pass

    for known in (
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
        "/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc",
        "/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc",
        "/usr/share/fonts/truetype/arphic/ukai.ttc",
        "/usr/share/fonts/truetype/arphic/uming.ttc",
        "/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf",
        "/System/Library/Fonts/PingFang.ttc",
        "/System/Library/Fonts/STHeiti Medium.ttc",
    ):
        p = Path(known)
        if p.is_file():
            sys_candidates.append(p)

    def _filter_usable(cands: list[Path], seen: set[str]) -> tuple[tuple[str, int], ...]:
        out_list: list[tuple[str, int]] = []
        for p in cands:
            sp = str(p.resolve())
            if sp in seen:
                continue
            seen.add(sp)
            max_idx = 2 if sp.lower().endswith(".ttc") else 1
            for idx in range(max_idx):
                try:
                    font = ImageFont.truetype(sp, 28, index=idx)
                    mask = font.getmask("帥將車馬炮兵卒")
                    if mask.size[0] >= 20 and mask.size[1] >= 10:
                        out_list.append((sp, idx))
                except Exception:
                    break
        return tuple(out_list)

    seen_files: set[str] = set()
    extra_usable = _filter_usable(extra_candidates, seen_files)
    sys_usable = _filter_usable(sys_candidates, seen_files)
    return extra_usable, sys_usable


def discover_cjk_fonts(extra_dir: str | None = None) -> tuple[tuple[str, int], ...]:
    """Return combined list of usable `(font_path, ttc_index)` pairs."""
    extra_u, sys_u = discover_cjk_fonts_split(extra_dir)
    return extra_u + sys_u


def _pick_font_weighted(extra_dir: str | None, rng: random.Random) -> tuple[str, int] | None:
    extra_u, sys_u = discover_cjk_fonts_split(extra_dir)
    if extra_u and sys_u:
        return rng.choice(extra_u) if rng.random() < 0.72 else rng.choice(sys_u)
    if extra_u:
        return rng.choice(extra_u)
    if sys_u:
        return rng.choice(sys_u)
    return None


_FONT_CACHE: dict[tuple[str, int, int], ImageFont.FreeTypeFont] = {}


def _get_font(font_spec: tuple[str, int], size: int) -> ImageFont.FreeTypeFont:
    key = (font_spec[0], font_spec[1], int(size))
    f = _FONT_CACHE.get(key)
    if f is None:
        f = ImageFont.truetype(font_spec[0], int(size), index=font_spec[1])
        if len(_FONT_CACHE) < 512:
            _FONT_CACHE[key] = f
    return f


def _jitter_rgb(
    rgb: tuple[int, int, int],
    rng: random.Random,
    amp: int = 16,
) -> tuple[int, int, int]:
    return (
        max(0, min(255, rgb[0] + rng.randint(-amp, amp))),
        max(0, min(255, rgb[1] + rng.randint(-amp, amp))),
        max(0, min(255, rgb[2] + rng.randint(-amp, amp))),
    )


def _make_wood_texture(
    h: int,
    w: int,
    base_rgb: tuple[int, int, int],
    alt_rgb: tuple[int, int, int],
    rng: random.Random,
) -> np.ndarray:
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    freq = rng.uniform(0.04, 0.14)
    phase = rng.uniform(0.0, 2.0 * math.pi)
    wave = 0.5 + 0.5 * np.sin((yy * freq) + np.sin(xx * freq * 0.18 + phase) * 2.5 + phase)
    if rng.random() < 0.3:
        wave = wave.T if h == w else 0.5 + 0.5 * np.sin(xx * freq + phase)
    fine = rng.uniform(0.0, 1.0)
    grain = np.clip(wave * (0.45 + 0.25 * fine), 0.0, 1.0)[..., None]
    b = np.asarray(base_rgb, dtype=np.float32)
    a = np.asarray(alt_rgb, dtype=np.float32)
    tex = b * (1.0 - grain) + a * grain
    noise = np.random.default_rng(rng.randint(0, 2**31 - 1)).normal(0.0, 3.0, size=(h, w, 1)).astype(np.float32)
    return np.clip(tex + noise, 0, 255).astype(np.uint8)


def _draw_piece_stamp(
    diam: int,
    glyph: str,
    is_red: bool,
    style: str,
    theme: ThemePalette,
    font_spec: tuple[str, int] | None,
    rng: random.Random,
    rotate_180: bool = False,
) -> Image.Image:
    """Render one crisp RGBA piece disc stamp of size `(diam, diam)`."""
    pad = max(3, diam // 6)
    size = diam + 2 * pad
    cx = cy = size * 0.5
    r = diam * 0.5
    stamp = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(stamp)

    # Soft drop shadow + 2.5D cylindrical side wall (authentic mobile/PC piece depth)
    if style in ("carved_3d", "wood_textured", "cylinder_3d", "asymmetric_contrast"):
        sh_off_x = max(1, int(round(diam * 0.06)))
        sh_off_y = max(2, int(round(diam * (0.14 if style == "cylinder_3d" else 0.09))))
        draw.ellipse(
            [cx - r + sh_off_x, cy - r + sh_off_y, cx + r + sh_off_x, cy + r + sh_off_y],
            fill=(0, 0, 0, rng.randint(65, 118)),
        )

    if style == "inverted_solid":
        disc_col = _jitter_rgb(theme.red_disc if is_red else theme.black_disc, rng, 12)
        rim_col = tuple(max(0, c - 36) for c in disc_col)
        ink_col = _jitter_rgb(theme.light_ink, rng, 10)
    elif style == "asymmetric_contrast":
        # High-contrast dual-color sets (e.g. ivory ceramic red vs dark charcoal/white black)
        if is_red:
            disc_col = _jitter_rgb((248, 246, 242), rng, 8)
            rim_col = _jitter_rgb((196, 188, 178), rng, 10)
            ink_col = _jitter_rgb((196, 26, 24), rng, 14)
        else:
            dark_base = rng.choice([(44, 46, 52), (32, 38, 44), (52, 50, 48)])
            disc_col = _jitter_rgb(dark_base, rng, 10)
            rim_col = _jitter_rgb((175, 178, 182), rng, 14)
            ink_col = _jitter_rgb((246, 244, 238), rng, 8)
    else:
        disc_col = _jitter_rgb(theme.disc, rng, 10)
        rim_col = _jitter_rgb(theme.disc_rim, rng, 12)
        ink_col = _jitter_rgb(theme.red_ink if is_red else theme.black_ink, rng, 14)

    # 2.5D thick wooden/ceramic cylindrical skirt shifted downward
    if style in ("cylinder_3d", "asymmetric_contrast"):
        skirt_dy = max(2, int(round(diam * rng.uniform(0.07, 0.13))))
        skirt_col = tuple(max(0, int(c * 0.62)) for c in disc_col)
        for sy_step in range(skirt_dy, 0, -1):
            draw.ellipse(
                [cx - r, cy - r + sy_step, cx + r, cy + r + sy_step],
                fill=(*skirt_col, 255),
            )

    # Base disc with optional radial bevel shading
    if style in ("carved_3d", "wood_textured", "cylinder_3d", "asymmetric_contrast"):
        yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
        dx = (xx - cx) / max(1.0, r)
        dy = (yy - cy) / max(1.0, r)
        dist = np.sqrt(dx * dx + dy * dy)
        mask = dist <= 1.0
        # Slight top-left directional highlight
        shade = 1.0 + 0.16 * (-0.55 * dx - 0.82 * dy) - 0.14 * np.clip(dist, 0.0, 1.0) ** 2
        if style in ("wood_textured", "cylinder_3d"):
            grain = 0.045 * np.sin((yy * 0.42) + rng.uniform(0.0, 6.28))
            shade = shade + grain
        arr = np.zeros((size, size, 4), dtype=np.uint8)
        base = np.asarray(disc_col, dtype=np.float32)
        for ch in range(3):
            arr[:, :, ch] = np.clip(base[ch] * shade, 0, 255).astype(np.uint8)
        arr[:, :, 3] = (mask * 255).astype(np.uint8)
        bevel_layer = Image.fromarray(arr, mode="RGBA")
        stamp = Image.alpha_composite(stamp, bevel_layer)
        draw = ImageDraw.Draw(stamp)
    else:
        draw.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(*disc_col, 255))

    # Outer rim & optional double inner carved ring
    rim_w = max(1, diam // 22)
    draw.ellipse([cx - r, cy - r, cx + r, cy + r], outline=(*rim_col, 255), width=rim_w)
    if rng.random() < (0.90 if style != "flat_modern" else 0.55):
        inner_r = r * rng.uniform(0.76, 0.86)
        if style in ("cylinder_3d", "asymmetric_contrast") and rng.random() < 0.72:
            inner_col = ink_col
        elif style == "flat_modern" and rng.random() < 0.5:
            inner_col = ink_col
        else:
            inner_col = rim_col
        draw.ellipse(
            [cx - inner_r, cy - inner_r, cx + inner_r, cy + inner_r],
            outline=(*inner_col, 235),
            width=max(1, diam // 28),
        )

    # Render Chinese glyph
    glyph_layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    gdraw = ImageDraw.Draw(glyph_layer)
    if font_spec is not None:
        font_sz = int(round(diam * rng.uniform(0.56, 0.68)))
        font = _get_font(font_spec, max(12, font_sz))
        bbox = gdraw.textbbox((0, 0), glyph, font=font)
        tw = bbox[2] - bbox[0]
        th = bbox[3] - bbox[1]
        ox = cx - tw * 0.5 - bbox[0] + rng.uniform(-diam * 0.025, diam * 0.025)
        oy = cy - th * 0.5 - bbox[1] + rng.uniform(-diam * 0.025, diam * 0.025)
        if style == "carved_3d" and rng.random() < 0.6:
            # Subtle engraved highlight
            gdraw.text((ox + 1, oy + 1), glyph, font=font, fill=(255, 255, 255, 90))
        stroke_w = 1 if (diam >= 42 and rng.random() < 0.35) else 0
        gdraw.text((ox, oy), glyph, font=font, fill=(*ink_col, 255), stroke_width=stroke_w, stroke_fill=(*ink_col, 255))
    else:
        # Geometric fallback if no CJK font is available
        s = diam * 0.25
        gdraw.rectangle([cx - s, cy - s, cx + s, cy + s], outline=(*ink_col, 255), width=2)

    if rotate_180:
        glyph_layer = glyph_layer.rotate(180)
    elif rng.random() < 0.35:
        glyph_layer = glyph_layer.rotate(rng.uniform(-4.5, 4.5), resample=Image.Resampling.BILINEAR)

    stamp = Image.alpha_composite(stamp, glyph_layer)
    return stamp


def _draw_star_marker(
    draw: ImageDraw.ImageDraw,
    h_mat: np.ndarray,
    bf: float,
    br: float,
    line_col: tuple[int, int, int],
    width: int,
) -> None:
    d = 0.08
    arm = 0.16
    sides = []
    if bf > 0:
        sides.append(-1.0)
    if bf < 8:
        sides.append(1.0)
    for sx in sides:
        for sy in (-1.0, 1.0):
            p0 = project_point(h_mat, bf + sx * d, br + sy * d)
            p1 = project_point(h_mat, bf + sx * (d + arm), br + sy * d)
            p2 = project_point(h_mat, bf + sx * d, br + sy * (d + arm))
            draw.line([p0, p1], fill=line_col, width=width)
            draw.line([p0, p2], fill=line_col, width=width)


def _draw_ui_clutter(draw: ImageDraw.ImageDraw, w: int, h: int, bg: tuple[int, int, int], rng: random.Random) -> None:
    """Add realistic desktop/mobile chrome, top/bottom bars, and circular avatars/buttons."""
    # Optional top/bottom header & toolbar bands
    bar_h = rng.randint(24, max(32, h // 10))
    bar_col = _jitter_rgb(bg, rng, 28)
    draw.rectangle([0, 0, w, bar_h], fill=bar_col)
    if h > w * 1.15 or rng.random() < 0.55:
        bot_h = rng.randint(28, max(36, h // 9))
        draw.rectangle([0, h - bot_h, w, h], fill=_jitter_rgb(bg, rng, 26))
        # Circular mobile action buttons (distractors so Stage 1 never mistakes them for corners)
        n_btns = rng.randint(3, 5)
        for bi in range(n_btns):
            br = rng.randint(10, max(12, min(22, bot_h // 3)))
            bx = int((bi + 0.5) * w / n_btns) + rng.randint(-10, 10)
            by = h - bot_h // 2 + rng.randint(-6, 6)
            draw.ellipse([bx - br, by - br, bx + br, by + br], fill=_jitter_rgb(bg, rng, 72), outline=(220, 210, 190), width=1)
        # Circular avatar portraits above/below board
        if rng.random() < 0.72:
            ar = rng.randint(18, max(20, min(36, w // 12)))
            for ay in (bar_h + ar // 2, h - bot_h - ar // 2):
                ax = w // 2 + rng.randint(-w // 8, w // 8)
                draw.ellipse([ax - ar, ay - ar, ax + ar, ay + ar], fill=_jitter_rgb(bg, rng, 80), outline=(186, 152, 108), width=3)
    for _ in range(rng.randint(2, 5)):
        bx = rng.randint(8, max(16, w - 70))
        by = rng.randint(4, max(6, bar_h - 10))
        bw = rng.randint(18, 56)
        bh = rng.randint(6, 12)
        draw.rounded_rectangle([bx, by, bx + bw, by + bh], radius=3, fill=_jitter_rgb(bg, rng, 55))
    if rng.random() < 0.55:
        side_w = rng.randint(16, max(20, w // 12))
        side_col = _jitter_rgb(bg, rng, 24)
        if rng.random() < 0.5:
            draw.rectangle([0, bar_h, side_w, h], fill=side_col)
        else:
            draw.rectangle([w - side_w, bar_h, w, h], fill=side_col)


def _apply_camera_lighting(
    arr_u8: np.ndarray,
    rng: random.Random,
    mode: str,
) -> tuple[np.ndarray, str | None]:
    h, w = arr_u8.shape[:2]
    arr = arr_u8.astype(np.float32)
    lighting_label: str | None = None

    if mode == "camera":
        # Smooth directional illumination gradient + subtle warm/cool color cast
        yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
        nx = (xx / max(1, w - 1)) - 0.5
        ny = (yy / max(1, h - 1)) - 0.5
        angle = rng.uniform(0.0, 2.0 * math.pi)
        grad_amp = rng.uniform(0.10, 0.30)
        illum = 1.0 + grad_amp * (nx * math.cos(angle) + ny * math.sin(angle))
        # Optional vignette
        if rng.random() < 0.65:
            vig = rng.uniform(0.10, 0.28)
            illum = illum * (1.0 - vig * (nx * nx + ny * ny) * 2.2)
        # Optional glare spot
        if rng.random() < 0.45:
            gx = rng.uniform(-0.4, 0.4)
            gy = rng.uniform(-0.4, 0.4)
            g_sig = rng.uniform(0.08, 0.22)
            g_amp = rng.uniform(18.0, 62.0)
            glare = g_amp * np.exp(-((nx - gx) ** 2 + (ny - gy) ** 2) / (2.0 * g_sig * g_sig))
            arr = arr + glare[..., None]
        # Optional diagonal soft shadow strip
        if rng.random() < 0.35:
            s_off = rng.uniform(-0.5, 0.5)
            s_w = rng.uniform(0.12, 0.32)
            proj = nx * math.cos(angle + 1.1) + ny * math.sin(angle + 1.1)
            mask = np.clip(1.0 - np.abs(proj - s_off) / s_w, 0.0, 1.0)
            illum = illum * (1.0 - rng.uniform(0.18, 0.38) * mask)

        global_gain = rng.uniform(0.76, 1.18)
        tint = np.array(
            [rng.uniform(0.92, 1.10), rng.uniform(0.94, 1.06), rng.uniform(0.88, 1.10)],
            dtype=np.float32,
        )
        arr = arr * (illum[..., None] * global_gain) * tint
        noise_std = rng.uniform(1.5, 7.5)
        gen = np.random.default_rng(rng.randint(0, 2**31 - 1))
        arr = arr + gen.normal(0.0, noise_std, size=arr.shape).astype(np.float32)
        lighting_label = "warm_indoor" if tint[0] > tint[2] else "cool_ambient"
    else:
        # Mild screen gamma / brightness variation
        if rng.random() < 0.5:
            gain = rng.uniform(0.90, 1.08)
            arr = arr * gain
        if rng.random() < 0.25:
            gen = np.random.default_rng(rng.randint(0, 2**31 - 1))
            arr = arr + gen.normal(0.0, rng.uniform(0.5, 2.0), size=arr.shape).astype(np.float32)

    return np.clip(arr, 0, 255).astype(np.uint8), lighting_label


def _build_corners_8(
    width: int,
    height: int,
    mode: str,
    rng: random.Random,
) -> tuple[list[tuple[float, float]], float, float]:
    """Generate canonical 8 keypoints `[TL, TR, RR_top, RL_top, RL_bot, RR_bot, BR, BL]`."""
    aspect_ratio = height / max(1.0, float(width))
    if aspect_ratio >= 1.25:
        # Tall portrait mobile/tablet screenshot (e.g. 1640x2360 JJ/TTXQ/ZGXQ)
        max_board_w = width * rng.uniform(0.74, 0.92)
        max_board_h = height * rng.uniform(0.50, 0.70)
    elif aspect_ratio <= 0.80:
        # Wide desktop screenshot (e.g. 16:9 / 16:10)
        max_board_w = width * rng.uniform(0.46, 0.68)
        max_board_h = height * rng.uniform(0.68, 0.86)
    else:
        max_board_w = width * rng.uniform(0.58, 0.84)
        max_board_h = height * rng.uniform(0.60, 0.84)
    aspect = rng.uniform(0.88, 1.14)  # cell pitch_x / pitch_y
    river_ratio = rng.uniform(0.86, 1.28)
    est_pitch_y_by_h = max_board_h / (8.0 + river_ratio)
    est_pitch_y_by_w = (max_board_w / 8.0) / aspect
    pitch_y = min(est_pitch_y_by_h, est_pitch_y_by_w)
    pitch_x = pitch_y * aspect
    grid_w = 8.0 * pitch_x
    grid_h = (8.0 + river_ratio) * pitch_y

    cx = width * 0.5 + rng.uniform(-width * 0.08, width * 0.08)
    cy = height * 0.5 + rng.uniform(-height * 0.06, height * 0.06)
    margin = max(12.0, min(width, height) * 0.04)
    cx = max(grid_w * 0.5 + margin, min(width - grid_w * 0.5 - margin, cx))
    cy = max(grid_h * 0.5 + margin, min(height - grid_h * 0.5 - margin, cy))

    x0 = cx - grid_w * 0.5
    y0 = cy - grid_h * 0.5

    # Local 2D grid coordinates for canonical 8 keypoints (with non-uniform river gap)
    top_y = y0
    rtop_y = y0 + 4.0 * pitch_y
    rbot_y = rtop_y + river_ratio * pitch_y
    bot_y = rbot_y + 4.0 * pitch_y
    flat_8 = [
        (x0, top_y),
        (x0 + grid_w, top_y),
        (x0 + grid_w, rtop_y),
        (x0, rtop_y),
        (x0, rbot_y),
        (x0 + grid_w, rbot_y),
        (x0 + grid_w, bot_y),
        (x0, bot_y),
    ]

    if mode != "camera":
        return flat_8, 0.0, river_ratio

    # Apply genuine 3D perspective warp + optional river fold crease
    perspective_deg = round(rng.uniform(2.5, 22.0), 2)
    shrink = rng.uniform(0.05, 0.22) * (perspective_deg / 18.0)
    skew_x = rng.uniform(-0.14, 0.14) * grid_w * (perspective_deg / 18.0)
    tilt_y = rng.uniform(-0.08, 0.08) * grid_h * (perspective_deg / 18.0)

    outer_src = [(x0, top_y), (x0 + grid_w, top_y), (x0 + grid_w, bot_y), (x0, bot_y)]
    outer_dst = [
        (x0 + grid_w * shrink + skew_x * 0.5, top_y + max(0.0, tilt_y)),
        (x0 + grid_w * (1.0 - shrink) + skew_x * 0.5, top_y + max(0.0, -tilt_y)),
        (x0 + grid_w + skew_x * -0.3, bot_y - max(0.0, tilt_y * 0.6)),
        (x0 - skew_x * -0.3, bot_y - max(0.0, -tilt_y * 0.6)),
    ]
    h_persp = solve_homography(outer_src, outer_dst)
    warped = [project_point(h_persp, x, y) for (x, y) in flat_8]

    # Subtle river fold bow (demonstrating why DualHalfGeometry beats single H)
    if rng.random() < 0.45:
        bow = rng.uniform(-0.14, 0.14) * pitch_y
        warped[2] = (warped[2][0], warped[2][1] + bow)
        warped[3] = (warped[3][0], warped[3][1] + bow)
        warped[4] = (warped[4][0], warped[4][1] + bow)
        warped[5] = (warped[5][0], warped[5][1] + bow)

    # Clamp inside image safely
    pad_c = 6.0
    warped = [
        (max(pad_c, min(width - pad_c, x)), max(pad_c, min(height - pad_c, y)))
        for (x, y) in warped
    ]
    return warped, perspective_deg, river_ratio


def _draw_occlusion_and_label(
    img_rgba: Image.Image,
    geom: DualHalfGeometry,
    orientation: str,
    rng: random.Random,
    mode: str,
) -> tuple[Image.Image, list[int]]:
    """Optionally composite a popup/hand/banner occlusion and compute exact [90] occ labels."""
    w, h = img_rgba.size
    occ_mask = np.zeros((h, w), dtype=np.float32)
    overlay = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    odraw = ImageDraw.Draw(overlay)

    kind = rng.choice(["popup", "banner", "hand_shadow", "toast"])
    if kind == "popup":
        pw = int(w * rng.uniform(0.28, 0.56))
        ph = int(h * rng.uniform(0.18, 0.36))
        px = rng.randint(max(0, w // 6), max(w // 6 + 1, w - pw - w // 12))
        py = rng.randint(max(0, h // 5), max(h // 5 + 1, h - ph - h // 5))
        alpha = rng.randint(175, 245)
        bg_c = rng.choice([(245, 245, 248), (32, 36, 44), (250, 240, 222)])
        odraw.rounded_rectangle([px, py, px + pw, py + ph], radius=10, fill=(*bg_c, alpha), outline=(120, 120, 130, alpha), width=2)
        # Fake buttons / text lines inside popup
        line_c = (90, 96, 108, alpha) if bg_c[0] > 128 else (210, 214, 224, alpha)
        odraw.rectangle([px + 14, py + 16, px + pw - 14, py + 24], fill=line_c)
        odraw.rectangle([px + 14, py + 34, px + int(pw * 0.72), py + 42], fill=line_c)
        occ_mask[py : py + ph, px : px + pw] = alpha / 255.0
    elif kind == "banner":
        bh = int(h * rng.uniform(0.10, 0.22))
        py = rng.randint(int(h * 0.25), max(int(h * 0.26), int(h * 0.65)))
        alpha = rng.randint(165, 235)
        col = rng.choice([(20, 22, 28), (150, 32, 28), (22, 58, 102)])
        odraw.rectangle([0, py, w, py + bh], fill=(*col, alpha))
        occ_mask[py : py + bh, :] = alpha / 255.0
    elif kind == "hand_shadow":
        # Elongated rounded blob simulating hand/finger in camera mode
        rx = int(w * rng.uniform(0.12, 0.24))
        ry = int(h * rng.uniform(0.16, 0.34))
        cx = rng.randint(w // 6, w - w // 6)
        cy = rng.randint(h // 6, h - h // 6)
        alpha = rng.randint(195, 245) if mode == "camera" else rng.randint(165, 225)
        col = (rng.randint(170, 225), rng.randint(128, 178), rng.randint(98, 146))
        odraw.ellipse([cx - rx, cy - ry, cx + rx, cy + ry], fill=(*col, alpha))
        yy, xx = np.mgrid[0:h, 0:w]
        in_e = ((xx - cx) / max(1, rx)) ** 2 + ((yy - cy) / max(1, ry)) ** 2 <= 1.0
        occ_mask[in_e] = alpha / 255.0
    else:  # toast
        tw = int(w * rng.uniform(0.24, 0.44))
        th = int(h * rng.uniform(0.08, 0.14))
        tx = rng.randint(12, max(13, w - tw - 12))
        ty = rng.randint(12, max(13, h - th - 12))
        alpha = rng.randint(180, 240)
        odraw.rounded_rectangle([tx, ty, tx + tw, ty + th], radius=8, fill=(24, 24, 28, alpha))
        occ_mask[ty : ty + th, tx : tx + tw] = alpha / 255.0

    composited = Image.alpha_composite(img_rgba, overlay)

    # Mark each of the 90 squares occluded when mean opacity inside disc box >= 0.42
    px, py = geom.cell_pitch_px()
    half_x = max(3, int(round(px * 0.34)))
    half_y = max(3, int(round(py * 0.34)))
    occ_labels = [0] * 90
    is_black_bot = str(orientation).lower() == "black_bottom"
    for rank in range(10):
        for file_idx in range(9):
            bf = float(8 - file_idx) if is_black_bot else float(file_idx)
            br = float(rank) if is_black_bot else float(9 - rank)
            sx, sy = geom.board_point_to_image(bf, br)
            ix0 = max(0, int(round(sx)) - half_x)
            ix1 = min(w, int(round(sx)) + half_x + 1)
            iy0 = max(0, int(round(sy)) - half_y)
            iy1 = min(h, int(round(sy)) + half_y + 1)
            if ix1 > ix0 and iy1 > iy0:
                cov = float(occ_mask[iy0:iy1, ix0:ix1].mean())
                if cov >= 0.42:
                    occ_labels[rank * 9 + file_idx] = 1
    return composited, occ_labels


def render_rich_sample(
    fen: str,
    theme: ThemePalette,
    mode: str,
    orientation: str,
    rng: random.Random,
    width: int = 512,
    height: int = 560,
    font_dir: str | None = None,
    occlusion_prob: float = 0.25,
    opponent_rot_prob: float = 0.0,
) -> tuple[np.ndarray, DualHalfGeometry, list[str], dict[str, Any]]:
    """Render a photorealistic/rich clean-room Xiangqi board.

    Returns `(rgb_u8 [H,W,3], DualHalfGeometry, yolo_lines, meta_dict)`.
    """
    font_spec = _pick_font_weighted(font_dir, rng)
    # Per-camp independent script selection reproduces real mixed platforms (e.g. Red trad + Black simp)
    red_script = rng.choice(["trad", "simp", "mixed"])
    blk_script = red_script if rng.random() < 0.65 else rng.choice(["trad", "simp", "mixed"])
    board_glyphs: dict[str, str] = {}
    for k, v in GLYPH_VARIANTS[red_script].items():
        if k.isupper():
            board_glyphs[k] = rng.choice(v)
    for k, v in GLYPH_VARIANTS[blk_script].items():
        if k.islower():
            board_glyphs[k] = rng.choice(v)
    script = f"{red_script}_{blk_script}" if red_script != blk_script else red_script

    all_styles = ["cylinder_3d", "carved_3d", "asymmetric_contrast", "flat_modern", "inverted_solid", "wood_textured"]
    style_weights = [0.30, 0.18, 0.18, 0.12, 0.10, 0.12]
    if rng.random() < 0.42:
        style = theme.default_style
    else:
        style = rng.choices(all_styles, weights=style_weights, k=1)[0]

    bg_col = _jitter_rgb(theme.bg, rng, 14)
    board_col = _jitter_rgb(theme.board, rng, 12)
    board_alt = _jitter_rgb(theme.board_alt, rng, 12)
    line_col = _jitter_rgb(theme.line, rng, 10)

    corners_8, perspective_deg, river_ratio = _build_corners_8(width, height, mode, rng)
    geom = DualHalfGeometry.from_eight_keypoints(corners_8)
    pitch_x, pitch_y = geom.cell_pitch_px()

    # Rich gradient / wood / scenic outer background + optional window chrome
    bg_kind = rng.choice(["solid", "gradient", "wood", "scenic"])
    if bg_kind == "gradient":
        yy, xx = np.mgrid[0:height, 0:width].astype(np.float32)
        t = (yy / max(1, height)) * 0.75 + (xx / max(1, width)) * 0.25
        c0 = np.asarray(bg_col, dtype=np.float32)
        c1 = np.asarray(_jitter_rgb(bg_col, rng, 46), dtype=np.float32)
        bg_arr = np.clip(c0 * (1.0 - t[..., None]) + c1 * t[..., None], 0, 255).astype(np.uint8)
        base_img = Image.fromarray(bg_arr, mode="RGB")
    elif bg_kind == "wood":
        bg_arr = _make_wood_texture(height, width, bg_col, _jitter_rgb(bg_col, rng, 28), rng)
        base_img = Image.fromarray(bg_arr, mode="RGB")
    elif bg_kind == "scenic":
        yy, xx = np.mgrid[0:height, 0:width].astype(np.float32)
        t = yy / max(1, height)
        sky = np.asarray(_jitter_rgb(bg_col, rng, 40), dtype=np.float32)
        mid = np.asarray(_jitter_rgb(board_alt, rng, 48), dtype=np.float32)
        low = np.asarray(_jitter_rgb(bg_col, rng, 34), dtype=np.float32)
        bg_arr = np.where(
            (t < 0.45)[..., None],
            sky * (1.0 - (t / 0.45)[..., None]) + mid * (t / 0.45)[..., None],
            mid * (1.0 - ((t - 0.45) / 0.55)[..., None]) + low * ((t - 0.45) / 0.55)[..., None],
        )
        base_img = Image.fromarray(np.clip(bg_arr, 0, 255).astype(np.uint8), mode="RGB")
        s_draw = ImageDraw.Draw(base_img)
        for _ in range(rng.randint(2, 4)):
            hy = rng.uniform(height * 0.12, height * 0.88)
            hr = rng.uniform(width * 0.25, width * 0.65)
            hx = rng.uniform(-hr * 0.3, width + hr * 0.3)
            s_draw.ellipse([hx - hr, hy - hr * 0.38, hx + hr, hy + hr * 0.38], fill=_jitter_rgb(bg_col, rng, 44))
    else:
        base_img = Image.new("RGB", (width, height), bg_col)
    base_draw = ImageDraw.Draw(base_img)
    if rng.random() < 0.75:
        _draw_ui_clutter(base_draw, width, height, bg_col, rng)

    # Outer board polygon (slightly padded beyond 0..8, 0..9 grid)
    pad_f = rng.uniform(0.50, 0.95)
    pad_r = rng.uniform(0.50, 0.95)
    outer_poly = [
        project_point(geom.h_top, -pad_f, -pad_r),
        project_point(geom.h_top, 8.0 + pad_f, -pad_r),
        project_point(geom.h_bot, 8.0 + pad_f, 9.0 + pad_r),
        project_point(geom.h_bot, -pad_f, 9.0 + pad_r),
    ]

    # Optional 3D beveled slab drop shadow & rim (screen mode mobile/desktop boards)
    draw_slab = mode == "screen" and rng.random() < 0.65
    if draw_slab:
        sh_dy = pitch_y * rng.uniform(0.10, 0.18)
        sh_poly = [(px, py + sh_dy) for (px, py) in outer_poly]
        sh_layer = Image.new("RGBA", (width, height), (0, 0, 0, 0))
        ImageDraw.Draw(sh_layer).polygon(sh_poly, fill=(0, 0, 0, rng.randint(60, 120)))
        sh_layer = sh_layer.filter(ImageFilter.GaussianBlur(radius=max(2.0, pitch_y * 0.08)))
        base_img = Image.alpha_composite(base_img.convert("RGBA"), sh_layer).convert("RGB")

    # Textured or flat board panel composited via polygon mask
    mask_img = Image.new("L", (width, height), 0)
    ImageDraw.Draw(mask_img).polygon(outer_poly, fill=255)
    if style in ("wood_textured", "carved_3d", "cylinder_3d") or rng.random() < 0.55:
        tex_arr = _make_wood_texture(height, width, board_col, board_alt, rng)
        board_tex = Image.fromarray(tex_arr, mode="RGB")
        base_img.paste(board_tex, (0, 0), mask_img)
    else:
        ImageDraw.Draw(base_img).polygon(outer_poly, fill=board_col)

    draw = ImageDraw.Draw(base_img)
    if draw_slab:
        bevel_w = max(2, int(round(min(pitch_x, pitch_y) * rng.uniform(0.06, 0.14))))
        hi_col = tuple(min(255, c + 36) for c in board_col)
        lo_col = tuple(max(0, c - 44) for c in board_col)
        draw.line([outer_poly[3], outer_poly[0], outer_poly[1]], fill=hi_col, width=bevel_w)
        draw.line([outer_poly[1], outer_poly[2], outer_poly[3]], fill=lo_col, width=bevel_w)

    # Optional board-adjacent HUD distractors relative to outer_poly (mobile icon bars / avatars)
    if mode == "screen" and rng.random() < 0.70:
        min_yo = min(p[1] for p in outer_poly)
        max_yo = max(p[1] for p in outer_poly)
        if max_yo + pitch_y * 0.9 < height:
            by = int(max_yo + pitch_y * rng.uniform(0.32, 0.62))
            n_btns = rng.randint(4, 6)
            span_x0 = min(p[0] for p in outer_poly) + pitch_x * 0.4
            span_x1 = max(p[0] for p in outer_poly) - pitch_x * 0.4
            for bi in range(n_btns):
                bx = int(span_x0 + (span_x1 - span_x0) * (bi + 0.5) / n_btns)
                br = max(8, int(round(pitch_x * rng.uniform(0.22, 0.38))))
                ring_c = rng.choice([(240, 210, 130), (245, 245, 245), (186, 152, 98)])
                draw.ellipse([bx - br, by - br, bx + br, by + br], fill=_jitter_rgb(bg_col, rng, 65), outline=ring_c, width=2)
                draw.rectangle([bx - br // 2, by + br + 3, bx + br // 2, by + br + 7], fill=(225, 220, 208))
        if min_yo - pitch_y * 0.9 > 0:
            ty = int(min_yo - pitch_y * rng.uniform(0.36, 0.75))
            if rng.random() < 0.65:
                pw = int(pitch_x * rng.uniform(2.2, 3.8))
                ph = max(14, int(round(pitch_y * rng.uniform(0.32, 0.55))))
                px_c = int(width * 0.5 + rng.uniform(-pitch_x, pitch_x))
                draw.rounded_rectangle(
                    [px_c - pw // 2, ty - ph // 2, px_c + pw // 2, ty + ph // 2],
                    radius=ph // 2,
                    fill=_jitter_rgb(bg_col, rng, 60),
                    outline=(225, 198, 132),
                    width=2,
                )
            else:
                ar = max(14, int(round(pitch_x * rng.uniform(0.38, 0.62))))
                ax = int(width * rng.choice([0.18, 0.50, 0.82]))
                draw.ellipse([ax - ar, ty - ar, ax + ar, ty + ar], fill=_jitter_rgb(bg_col, rng, 75), outline=(218, 188, 128), width=3)

    line_w = max(1, int(round(min(pitch_x, pitch_y) * rng.uniform(0.025, 0.048))))

    # Optional stone-tile bevel grid tint (authentic stone/carved platform look)
    if rng.random() < 0.25:
        grout = _jitter_rgb(board_alt, rng, 14)
        for rr in range(4):
            for ff in range(8):
                q = [
                    project_point(geom.h_top, ff + 0.05, rr + 0.05),
                    project_point(geom.h_top, ff + 0.95, rr + 0.05),
                    project_point(geom.h_top, ff + 0.95, rr + 0.95),
                    project_point(geom.h_top, ff + 0.05, rr + 0.95),
                ]
                draw.line(q + [q[0]], fill=grout, width=1)
        for rr in range(5, 9):
            for ff in range(8):
                q = [
                    project_point(geom.h_bot, ff + 0.05, rr + 0.05),
                    project_point(geom.h_bot, ff + 0.95, rr + 0.05),
                    project_point(geom.h_bot, ff + 0.95, rr + 0.95),
                    project_point(geom.h_bot, ff + 0.05, rr + 0.95),
                ]
                draw.line(q + [q[0]], fill=grout, width=1)

    # Optional outer decorative frame (sometimes omitted for beveled stone-slab boards)
    if rng.random() < 0.45:
        fp = rng.uniform(0.10, 0.24)
        frame_poly = [
            project_point(geom.h_top, -fp, -fp),
            project_point(geom.h_top, 8.0 + fp, -fp),
            project_point(geom.h_bot, 8.0 + fp, 9.0 + fp),
            project_point(geom.h_bot, -fp, 9.0 + fp),
        ]
        draw.line(frame_poly + [frame_poly[0]], fill=line_col, width=line_w + 1)

    # Optional top/bottom margin coordinate numerals (1..9 / 九..一)
    if font_spec is not None and rng.random() < 0.35:
        n_font = _get_font(font_spec, max(9, int(round(min(pitch_x, pitch_y) * 0.22))))
        cn_nums = ["九", "八", "七", "六", "五", "四", "三", "二", "一"]
        for ff in range(9):
            tx_t, ty_t = project_point(geom.h_top, float(ff), -0.34)
            tx_b, ty_b = project_point(geom.h_bot, float(ff), 9.34)
            draw.text((tx_t - 4, ty_t - 6), str(ff + 1), font=n_font, fill=line_col)
            draw.text((tx_b - 6, ty_b - 6), cn_nums[ff], font=n_font, fill=line_col)

    # 10 horizontal lines
    for r in range(10):
        h_mat = geom.h_top if r <= 4 else geom.h_bot
        draw.line([project_point(h_mat, 0.0, float(r)), project_point(h_mat, 8.0, float(r))], fill=line_col, width=line_w)

    # 9 vertical lines (outer continuous across river, inner split)
    for f in range(9):
        if f in (0, 8):
            p0 = project_point(geom.h_top, float(f), 0.0)
            p1 = project_point(geom.h_top, float(f), 4.0)
            p2 = project_point(geom.h_bot, float(f), 5.0)
            p3 = project_point(geom.h_bot, float(f), 9.0)
            draw.line([p0, p1, p2, p3], fill=line_col, width=line_w)
        else:
            draw.line([project_point(geom.h_top, float(f), 0.0), project_point(geom.h_top, float(f), 4.0)], fill=line_col, width=line_w)
            draw.line([project_point(geom.h_bot, float(f), 5.0), project_point(geom.h_bot, float(f), 9.0)], fill=line_col, width=line_w)

    # Palace diagonals
    for r0, h_mat in ((0.0, geom.h_top), (7.0, geom.h_bot)):
        draw.line([project_point(h_mat, 3.0, r0), project_point(h_mat, 5.0, r0 + 2.0)], fill=line_col, width=line_w)
        draw.line([project_point(h_mat, 5.0, r0), project_point(h_mat, 3.0, r0 + 2.0)], fill=line_col, width=line_w)

    # Star/cross markers at cannon and pawn intersections
    if rng.random() < 0.78:
        for bf, br in ((1.0, 2.0), (7.0, 2.0), (0.0, 3.0), (2.0, 3.0), (4.0, 3.0), (6.0, 3.0), (8.0, 3.0)):
            _draw_star_marker(draw, geom.h_top, bf, br, line_col, max(1, line_w - 1))
        for bf, br in ((1.0, 7.0), (7.0, 7.0), (0.0, 6.0), (2.0, 6.0), (4.0, 6.0), (6.0, 6.0), (8.0, 6.0)):
            _draw_star_marker(draw, geom.h_bot, bf, br, line_col, max(1, line_w - 1))

    # River calligraphy ("楚 河" / "漢 界") + optional central oval badge
    if font_spec is not None and rng.random() < 0.85:
        r_font = _get_font(font_spec, max(12, int(round(pitch_y * river_ratio * rng.uniform(0.46, 0.62)))))
        left_txt = rng.choice(["楚 河", "楚河"])
        right_txt = rng.choice(["漢 界", "汉 界", "漢界", "汉界"])
        if orientation == "black_bottom":
            left_txt, right_txt = right_txt, left_txt
        for txt, bf_mid in ((left_txt, 1.8), (right_txt, 6.2)):
            p_top = project_point(geom.h_top, bf_mid, 4.0)
            p_bot = project_point(geom.h_bot, bf_mid, 5.0)
            rx = 0.5 * (p_top[0] + p_bot[0])
            ry = 0.5 * (p_top[1] + p_bot[1])
            bb = draw.textbbox((0, 0), txt, font=r_font)
            tw, th = bb[2] - bb[0], bb[3] - bb[1]
            draw.text((rx - tw * 0.5 - bb[0], ry - th * 0.5 - bb[1]), txt, font=r_font, fill=line_col)
        if rng.random() < 0.35:
            p_ct = project_point(geom.h_top, 4.0, 4.0)
            p_cb = project_point(geom.h_bot, 4.0, 5.0)
            rcx, rcy = 0.5 * (p_ct[0] + p_cb[0]), 0.5 * (p_ct[1] + p_cb[1])
            brx = pitch_x * 0.95
            bry = pitch_y * river_ratio * 0.32
            plaque_col = _jitter_rgb(board_alt, rng, 12)
            draw.rounded_rectangle([rcx - brx, rcy - bry, rcx + brx, rcy + bry], radius=int(bry), fill=plaque_col, outline=line_col, width=1)

    # Convert to RGBA for crisp compositing of highlights, pieces, and occlusions
    canvas = base_img.convert("RGBA")
    overlay_fx = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    fx_draw = ImageDraw.Draw(overlay_fx)

    # Authentic platform highlights (brackets, bright white/green glow halos, dark outer ring, target dots)
    board = parse_fen_board(fen)
    is_black_bot = orientation == "black_bottom"
    occupied_sq = [(r, f) for r in range(10) for f in range(9) if board[r][f] != 0]
    empties = [(r, f) for r in range(10) for f in range(9) if board[r][f] == 0]

    if rng.random() < 0.68:
        fx_kind = rng.choice(["brackets", "white_halo", "green_halo", "dark_ring"])
        target_list = rng.sample(occupied_sq, k=min(len(occupied_sq), rng.randint(1, 2))) if occupied_sq else []
        for hr, hf in target_list:
            bf = float(8 - hf) if is_black_bot else float(hf)
            br = float(hr) if is_black_bot else float(9 - hr)
            sx, sy = geom.board_point_to_image(bf, br)
            rr = min(pitch_x, pitch_y) * 0.48
            if fx_kind == "brackets":
                hl_col = rng.choice([(60, 195, 255, 220), (255, 204, 48, 220), (76, 228, 120, 210), (255, 92, 82, 215)])
                fx_draw.rectangle([sx - rr, sy - rr, sx + rr, sy + rr], outline=hl_col, width=max(2, int(rr * 0.12)))
            elif fx_kind == "white_halo":
                for k_step, alpha in ((1.14, 95), (1.06, 165), (0.98, 235)):
                    fx_draw.ellipse([sx - rr * k_step, sy - rr * k_step, sx + rr * k_step, sy + rr * k_step], outline=(255, 255, 255, alpha), width=max(2, int(rr * 0.10)))
            elif fx_kind == "green_halo":
                for k_step, alpha in ((1.12, 110), (1.02, 225)):
                    fx_draw.ellipse([sx - rr * k_step, sy - rr * k_step, sx + rr * k_step, sy + rr * k_step], outline=(72, 255, 92, alpha), width=max(3, int(rr * 0.14)))
            else:
                fx_draw.ellipse([sx - rr * 1.02, sy - rr * 1.02, sx + rr * 1.02, sy + rr * 1.02], outline=(24, 24, 28, 235), width=max(2, int(rr * 0.12)))

    if rng.random() < 0.52 and empties:
        dot_kind = rng.choice(["white_target", "bullseye", "legal_dot"])
        for hr, hf in rng.sample(empties, k=min(len(empties), 1 if dot_kind != "legal_dot" else rng.randint(2, 5))):
            bf = float(8 - hf) if is_black_bot else float(hf)
            br = float(hr) if is_black_bot else float(9 - hr)
            sx, sy = geom.board_point_to_image(bf, br)
            dr = max(3.0, min(pitch_x, pitch_y) * 0.16)
            if dot_kind == "white_target":
                fx_draw.ellipse([sx - dr * 1.6, sy - dr * 1.6, sx + dr * 1.6, sy + dr * 1.6], outline=(255, 255, 255, 190), width=2)
                fx_draw.ellipse([sx - dr * 0.8, sy - dr * 0.8, sx + dr * 0.8, sy + dr * 0.8], fill=(255, 255, 255, 240))
            elif dot_kind == "bullseye":
                fx_draw.ellipse([sx - dr * 1.3, sy - dr * 1.3, sx + dr * 1.3, sy + dr * 1.3], fill=(250, 250, 250, 235), outline=(22, 22, 26, 240), width=2)
                fx_draw.ellipse([sx - dr * 0.45, sy - dr * 0.45, sx + dr * 0.45, sy + dr * 0.45], fill=(20, 20, 24, 245))
            else:
                dot_col = rng.choice([(64, 210, 110, 190), (80, 180, 255, 185)])
                fx_draw.ellipse([sx - dr, sy - dr, sx + dr, sy + dr], fill=dot_col)

    canvas = Image.alpha_composite(canvas, overlay_fx)

    # Render pieces (cache per-board stamps by class_id for speed!)
    disc_scale = rng.uniform(0.86, 1.00) if rng.random() < 0.65 else rng.uniform(0.74, 0.88)
    diam = max(14, int(round(min(pitch_x, pitch_y) * disc_scale)))
    stamp_cache: dict[tuple[int, bool], Image.Image] = {}
    yolo_lines: list[str] = []

    xs_out = [p[0] for p in outer_poly]
    ys_out = [p[1] for p in outer_poly]
    bx0, bx1 = max(0.0, min(xs_out)), min(float(width), max(xs_out))
    by0, by1 = max(0.0, min(ys_out)), min(float(height), max(ys_out))
    yolo_lines.append(
        f"0 {((bx0 + bx1) * 0.5) / width:.6f} {((by0 + by1) * 0.5) / height:.6f} "
        f"{(bx1 - bx0) / width:.6f} {(by1 - by0) / height:.6f}"
    )

    bw_n = (pitch_x * 0.88) / width
    bh_n = (pitch_y * 0.88) / height
    for rank in range(10):
        for file_idx in range(9):
            cls_id = board[rank][file_idx]
            if cls_id == 0:
                continue
            ch = CLASS_ID_TO_CHAR[cls_id]
            is_red = 1 <= cls_id <= 7
            # Optional 180° rotated opponent pieces
            is_opponent = (not is_red) if not is_black_bot else is_red
            rot180 = is_opponent and (opponent_rot_prob > 0.0) and (rng.random() < opponent_rot_prob)

            key = (cls_id, rot180)
            stamp = stamp_cache.get(key)
            if stamp is None:
                stamp = _draw_piece_stamp(
                    diam, board_glyphs[ch], is_red, style, theme, font_spec, rng, rotate_180=rot180
                )
                stamp_cache[key] = stamp

            bf = float(8 - file_idx) if is_black_bot else float(file_idx)
            br = float(rank) if is_black_bot else float(9 - rank)
            sx, sy = geom.board_point_to_image(bf, br)
            # Slight sub-cell placement jitter on camera boards
            if mode == "camera":
                sx += rng.uniform(-pitch_x * 0.04, pitch_x * 0.04)
                sy += rng.uniform(-pitch_y * 0.04, pitch_y * 0.04)

            paste_x = int(round(sx - stamp.width * 0.5))
            paste_y = int(round(sy - stamp.height * 0.5))
            canvas.alpha_composite(stamp, (paste_x, paste_y))

            cx_n = max(0.0, min(1.0, sx / width))
            cy_n = max(0.0, min(1.0, sy / height))
            yolo_lines.append(f"{cls_id} {cx_n:.6f} {cy_n:.6f} {bw_n:.6f} {bh_n:.6f}")

    # Optional occlusion + exact per-square mask
    occ_labels = [0] * 90
    if occlusion_prob > 0.0 and rng.random() < occlusion_prob:
        canvas, occ_labels = _draw_occlusion_and_label(canvas, geom, orientation, rng, mode)

    rgb_img = canvas.convert("RGB")
    arr_u8 = np.asarray(rgb_img, dtype=np.uint8)
    arr_u8, lighting_label = _apply_camera_lighting(arr_u8, rng, mode)
    rgb_img = Image.fromarray(arr_u8, mode="RGB")

    # DPI downscale-upscale blur or optical blur
    if rng.random() < (0.35 if mode == "camera" else 0.18):
        rgb_img = rgb_img.filter(ImageFilter.GaussianBlur(radius=rng.uniform(0.35, 1.05)))
    if mode == "screen" and rng.random() < 0.22:
        sf = rng.uniform(0.68, 0.88)
        tmp = rgb_img.resize((max(32, int(width * sf)), max(32, int(height * sf))), Image.Resampling.BILINEAR)
        rgb_img = tmp.resize((width, height), Image.Resampling.BILINEAR)

    # JPEG compression artifact simulation
    if rng.random() < (0.45 if mode == "camera" else 0.28):
        buf = io.BytesIO()
        rgb_img.save(buf, format="JPEG", quality=rng.randint(48, 88))
        buf.seek(0)
        rgb_img = Image.open(buf).convert("RGB")

    rgb_arr = np.asarray(rgb_img, dtype=np.uint8)
    c4 = [[round(x, 2), round(y, 2)] for (x, y) in geom.outer_corners_4()]
    c8 = [[round(x, 2), round(y, 2)] for (x, y) in geom.corners_8]

    meta: dict[str, Any] = {
        "brand": BRAND_ID,
        "asset_license": ASSET_LICENSE,
        "has_board": True,
        "fen": fen,
        "corners": c4,
        "corners_8": c8,
        "orientation": orientation,
        "source": "camera" if mode == "camera" else "screen",
        "theme": theme.name,
        "backend": "synth_v2",
        "piece_style": style,
        "script": script,
        "river_ratio": round(river_ratio, 3),
        "device": "synthetic_camera_1080p" if mode == "camera" else None,
        "lighting": lighting_label,
        "perspective_deg": perspective_deg,
        "occluded_mask": occ_labels,
    }
    return rgb_arr, geom, yolo_lines, meta


def render_negative_scene(
    rng: random.Random,
    width: int = 512,
    height: int = 560,
) -> tuple[np.ndarray, dict[str, Any]]:
    """Render a non-board scene (desktop UI / wood grain / text / shapes) for Stage 1 rejection."""
    bg = (rng.randint(14, 240), rng.randint(14, 240), rng.randint(14, 240))
    kind = rng.choice(["ui", "wood", "grid_fake", "gradient"])
    if kind == "wood":
        alt = _jitter_rgb(bg, rng, 38)
        arr = _make_wood_texture(height, width, bg, alt, rng)
        img = Image.fromarray(arr, mode="RGB")
        draw = ImageDraw.Draw(img)
    elif kind == "gradient":
        yy, xx = np.mgrid[0:height, 0:width].astype(np.float32)
        t = (xx / max(1, width) + yy / max(1, height)) * 0.5
        c0 = np.asarray(bg, dtype=np.float32)
        c1 = np.asarray(_jitter_rgb(bg, rng, 70), dtype=np.float32)
        arr = np.clip(c0 * (1.0 - t[..., None]) + c1 * t[..., None], 0, 255).astype(np.uint8)
        img = Image.fromarray(arr, mode="RGB")
        draw = ImageDraw.Draw(img)
    else:
        img = Image.new("RGB", (width, height), bg)
        draw = ImageDraw.Draw(img)
        if kind == "grid_fake":
            # Random misleading lines / table layout (not a 9x10 Xiangqi board)
            lc = _jitter_rgb(bg, rng, 90)
            for _ in range(rng.randint(3, 7)):
                y = rng.randint(10, height - 10)
                draw.line([(0, y), (width, y)], fill=lc, width=rng.randint(1, 3))
            for _ in range(rng.randint(2, 5)):
                x = rng.randint(10, width - 10)
                draw.line([(x, 0), (x, height)], fill=lc, width=rng.randint(1, 3))
        else:
            _draw_ui_clutter(draw, width, height, bg, rng)

    for _ in range(rng.randint(3, 10)):
        x0 = rng.randint(0, width - 40)
        y0 = rng.randint(0, height - 30)
        x1 = min(width, x0 + rng.randint(30, 180))
        y1 = min(height, y0 + rng.randint(18, 90))
        col = _jitter_rgb(bg, rng, 60)
        if rng.random() < 0.7:
            draw.rounded_rectangle([x0, y0, x1, y1], radius=6, fill=col)
        else:
            draw.ellipse([x0, y0, x1, y1], fill=col)

    meta: dict[str, Any] = {
        "brand": BRAND_ID,
        "asset_license": ASSET_LICENSE,
        "has_board": False,
        "fen": None,
        "corners": None,
        "corners_8": None,
        "orientation": None,
        "source": "synthetic",
        "theme": f"negative_{kind}",
        "backend": "synth_v2_neg",
        "device": None,
        "lighting": None,
        "perspective_deg": 0.0,
    }
    return np.asarray(img, dtype=np.uint8), meta
