"""High-Craft Studio Card & Vector Icon Compositor ported from Pipeline B.

Replaces legacy Pillow primitive badges with 2x-supersampled editorial cards:
- Frosted Glass & Neo-Brutalist offset shadows, crisp borders, and brand pills
- Native SVG `<path>` vector rasterizer for `backend/assets/icons/*.svg` and `fazti-logo.svg`
- Full Arabic RTL & mixed Latin shaping via `rtl_layout.shape_word` + `visual_order_rtl`
- Analytical 60fps `ease_out_back` / `spring` / `ease_in_cubic` motion envelopes from `kit_math.py`
"""

from __future__ import annotations

import math
import re
from functools import lru_cache
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

import arabic_reshaper
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

from ..config import BRAND_DIR, ICONS_DIR
from ..models import MotionGraphicType, VisualCuePlan
from .kit_math import clamp, ease_in_cubic, ease_out_back, ease_out_cubic, lerp, prog
from .rtl_layout import shape_word, split_words, visual_order_rtl, word_direction

_TOKEN_RE = re.compile(r"[MmLlHhVvCcSsQqZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?")
_PATH_D_RE = re.compile(r'<path[^>]*\bd="([^"]+)"', re.IGNORECASE)
_VIEWBOX_RE = re.compile(r'viewBox="\s*([0-9.-]+)\s+([0-9.-]+)\s+([0-9.-]+)\s+([0-9.-]+)\s*"', re.IGNORECASE)
_EMOJI_STRIP_RE = re.compile(
    "["
    "\U0001F300-\U0001FAFF"
    "\U00002600-\U000027BF"
    "\U0000FE00-\U0000FE0F"
    "\U0000200D"
    "]+",
    flags=re.UNICODE,
)


def _sample_cubic(
    p0: Tuple[float, float],
    p1: Tuple[float, float],
    p2: Tuple[float, float],
    p3: Tuple[float, float],
    steps: int = 10,
) -> List[Tuple[float, float]]:
    pts: List[Tuple[float, float]] = []
    for i in range(1, steps + 1):
        t = i / steps
        mt = 1.0 - t
        x = (mt ** 3) * p0[0] + 3 * (mt ** 2) * t * p1[0] + 3 * mt * (t ** 2) * p2[0] + (t ** 3) * p3[0]
        y = (mt ** 3) * p0[1] + 3 * (mt ** 2) * t * p1[1] + 3 * mt * (t ** 2) * p2[1] + (t ** 3) * p3[1]
        pts.append((x, y))
    return pts


def _sample_quad(
    p0: Tuple[float, float],
    p1: Tuple[float, float],
    p2: Tuple[float, float],
    steps: int = 8,
) -> List[Tuple[float, float]]:
    pts: List[Tuple[float, float]] = []
    for i in range(1, steps + 1):
        t = i / steps
        mt = 1.0 - t
        x = (mt ** 2) * p0[0] + 2 * mt * t * p1[0] + (t ** 2) * p2[0]
        y = (mt ** 2) * p0[1] + 2 * mt * t * p1[1] + (t ** 2) * p2[1]
        pts.append((x, y))
    return pts


def _parse_svg_subpaths(d: str) -> List[List[Tuple[float, float]]]:
    """Parse an SVG `<path d="...">` into a list of closed polygon point lists."""
    tokens = _TOKEN_RE.findall(d)
    subpaths: List[List[Tuple[float, float]]] = []
    current: List[Tuple[float, float]] = []
    cx, cy = 0.0, 0.0
    sx, sy = 0.0, 0.0
    prev_ctrl: Optional[Tuple[float, float]] = None
    cmd = ""
    i = 0
    n = len(tokens)

    def _next_float() -> float:
        nonlocal i
        val = float(tokens[i])
        i += 1
        return val

    while i < n:
        tok = tokens[i]
        if tok.isalpha():
            cmd = tok
            i += 1
            if cmd in ("Z", "z"):
                if current:
                    subpaths.append(current)
                    current = []
                cx, cy = sx, sy
                prev_ctrl = None
                continue

        if cmd == "M":
            cx, cy = _next_float(), _next_float()
            sx, sy = cx, cy
            if current:
                subpaths.append(current)
            current = [(cx, cy)]
            cmd = "L"
            prev_ctrl = None
        elif cmd == "m":
            cx += _next_float()
            cy += _next_float()
            sx, sy = cx, cy
            if current:
                subpaths.append(current)
            current = [(cx, cy)]
            cmd = "l"
            prev_ctrl = None
        elif cmd == "L":
            cx, cy = _next_float(), _next_float()
            current.append((cx, cy))
            prev_ctrl = None
        elif cmd == "l":
            cx += _next_float()
            cy += _next_float()
            current.append((cx, cy))
            prev_ctrl = None
        elif cmd == "H":
            cx = _next_float()
            current.append((cx, cy))
            prev_ctrl = None
        elif cmd == "h":
            cx += _next_float()
            current.append((cx, cy))
            prev_ctrl = None
        elif cmd == "V":
            cy = _next_float()
            current.append((cx, cy))
            prev_ctrl = None
        elif cmd == "v":
            cy += _next_float()
            current.append((cx, cy))
            prev_ctrl = None
        elif cmd == "Q":
            x1, y1 = _next_float(), _next_float()
            x2, y2 = _next_float(), _next_float()
            current.extend(_sample_quad((cx, cy), (x1, y1), (x2, y2)))
            prev_ctrl = (x1, y1)
            cx, cy = x2, y2
        elif cmd == "q":
            x1, y1 = cx + _next_float(), cy + _next_float()
            x2, y2 = cx + _next_float(), cy + _next_float()
            current.extend(_sample_quad((cx, cy), (x1, y1), (x2, y2)))
            prev_ctrl = (x1, y1)
            cx, cy = x2, y2
        elif cmd == "C":
            x1, y1 = _next_float(), _next_float()
            x2, y2 = _next_float(), _next_float()
            x3, y3 = _next_float(), _next_float()
            current.extend(_sample_cubic((cx, cy), (x1, y1), (x2, y2), (x3, y3)))
            prev_ctrl = (x2, y2)
            cx, cy = x3, y3
        elif cmd == "c":
            x1, y1 = cx + _next_float(), cy + _next_float()
            x2, y2 = cx + _next_float(), cy + _next_float()
            x3, y3 = cx + _next_float(), cy + _next_float()
            current.extend(_sample_cubic((cx, cy), (x1, y1), (x2, y2), (x3, y3)))
            prev_ctrl = (x2, y2)
            cx, cy = x3, y3
        elif cmd in ("S", "s"):
            if prev_ctrl is not None:
                x1 = 2 * cx - prev_ctrl[0]
                y1 = 2 * cy - prev_ctrl[1]
            else:
                x1, y1 = cx, cy
            if cmd == "S":
                x2, y2 = _next_float(), _next_float()
                x3, y3 = _next_float(), _next_float()
            else:
                x2, y2 = cx + _next_float(), cy + _next_float()
                x3, y3 = cx + _next_float(), cy + _next_float()
            current.extend(_sample_cubic((cx, cy), (x1, y1), (x2, y2), (x3, y3)))
            prev_ctrl = (x2, y2)
            cx, cy = x3, y3
        else:
            i += 1

    if current:
        subpaths.append(current)
    return subpaths


@lru_cache(maxsize=64)
def render_svg_icon(
    icon_name: str,
    size_px: int,
    color_rgb: Tuple[int, int, int] = (255, 255, 255),
) -> Optional[Image.Image]:
    """Rasterize a vector SVG from `backend/assets/icons/` or `backend/assets/brand/` at 2x DPI."""
    if icon_name == "fazti-logo":
        svg_path = BRAND_DIR / "fazti-logo.svg"
    else:
        svg_path = ICONS_DIR / f"{icon_name}.svg"
    if not svg_path.is_file():
        return None

    raw = svg_path.read_text(encoding="utf-8", errors="ignore")
    vb_match = _VIEWBOX_RE.search(raw)
    if vb_match:
        vb_w = max(1.0, float(vb_match.group(3)))
        vb_h = max(1.0, float(vb_match.group(4)))
    else:
        vb_w, vb_h = 300.0, 300.0

    flip_y = "scale(1, -1)" in raw
    ss = 2  # 2x supersampling
    aspect = vb_w / vb_h
    if aspect >= 1.0:
        out_w = max(8, int(round(size_px * aspect)) if icon_name == "fazti-logo" else size_px)
        out_h = size_px
    else:
        out_w = size_px
        out_h = size_px

    hi_w, hi_h = out_w * ss, out_h * ss
    mask = np.zeros((hi_h, hi_w), dtype=np.uint8)

    scale_x = hi_w / vb_w
    scale_y = hi_h / vb_h

    for d_match in _PATH_D_RE.finditer(raw):
        subpaths = _parse_svg_subpaths(d_match.group(1))
        polys: List[np.ndarray] = []
        for sp in subpaths:
            if len(sp) < 3:
                continue
            pts = []
            for x, y in sp:
                py = (vb_h - y) if flip_y else y
                pts.append([int(round(x * scale_x)), int(round(py * scale_y))])
            polys.append(np.array(pts, dtype=np.int32))
        if polys:
            # Fill with even-odd rule via XOR on individual contours so inner holes stay hollow
            for poly in polys:
                single = np.zeros((hi_h, hi_w), dtype=np.uint8)
                cv2.fillPoly(single, [poly], 255, lineType=cv2.LINE_AA)
                mask = cv2.bitwise_xor(mask, single)

    rgba = np.zeros((hi_h, hi_w, 4), dtype=np.uint8)
    rgba[:, :, 0] = color_rgb[0]
    rgba[:, :, 1] = color_rgb[1]
    rgba[:, :, 2] = color_rgb[2]
    rgba[:, :, 3] = mask
    img = Image.fromarray(rgba, mode="RGBA")
    return img.resize((out_w, out_h), Image.Resampling.LANCZOS)


# Card theme definitions inspired by Pipeline B (OTHMANZR Neo-Brutalist & Frosted Glass Studio)
_CARD_THEMES: Dict[str, dict] = {
    "spotlight": {
        "bg": (15, 21, 35, 246),
        "border": (56, 189, 248, 255),
        "accent": (56, 189, 248),
        "badge_bg": (56, 189, 248),
        "badge_fg": (10, 15, 26),
        "text": (255, 255, 255),
        "subtext": (148, 163, 184),
        "icon": "bolt",
        "tag": "SPOTLIGHT",
    },
    "stat_badge": {
        "bg": (251, 249, 245, 252),
        "border": (17, 17, 17, 255),
        "accent": (230, 50, 40),
        "badge_bg": (230, 50, 40),
        "badge_fg": (255, 255, 255),
        "text": (17, 17, 17),
        "subtext": (82, 82, 91),
        "icon": "coins",
        "tag": "METRIC",
        "brutalist": True,
    },
    "mistake_stamp": {
        "bg": (26, 11, 14, 248),
        "border": (239, 68, 68, 255),
        "accent": (239, 68, 68),
        "badge_bg": (239, 68, 68),
        "badge_fg": (255, 255, 255),
        "text": (255, 241, 242),
        "subtext": (252, 165, 165),
        "icon": "target",
        "tag": "WARNING",
    },
    "solution_stamp": {
        "bg": (6, 24, 20, 248),
        "border": (0, 169, 143, 255),
        "accent": (0, 169, 143),
        "badge_bg": (0, 169, 143),
        "badge_fg": (255, 255, 255),
        "text": (240, 253, 250),
        "subtext": (153, 246, 228),
        "icon": "check",
        "tag": "SOLUTION",
    },
    "step_badge": {
        "bg": (251, 249, 245, 252),
        "border": (17, 17, 17, 255),
        "accent": (0, 169, 143),
        "badge_bg": (17, 17, 17),
        "badge_fg": (255, 225, 77),
        "text": (17, 17, 17),
        "subtext": (82, 82, 91),
        "icon": "box",
        "tag": "STEP",
        "brutalist": True,
    },
    "notification_toast": {
        "bg": (17, 24, 39, 246),
        "border": (99, 102, 241, 255),
        "accent": (99, 102, 241),
        "badge_bg": (99, 102, 241),
        "badge_fg": (255, 255, 255),
        "text": (255, 255, 255),
        "subtext": (165, 180, 252),
        "icon": "package",
        "tag": "LIVE EVENT",
    },
    "cta_bio": {
        "bg": (255, 225, 77, 255),
        "border": (17, 17, 17, 255),
        "accent": (17, 17, 17),
        "badge_bg": (17, 17, 17),
        "badge_fg": (255, 225, 77),
        "text": (17, 17, 17),
        "subtext": (55, 55, 55),
        "icon": "hand-point-down",
        "tag": "LINK IN BIO",
        "brutalist": True,
    },
    "cta_follow": {
        "bg": (230, 50, 40, 252),
        "border": (255, 255, 255, 255),
        "accent": (255, 255, 255),
        "badge_bg": (255, 255, 255),
        "badge_fg": (230, 50, 40),
        "text": (255, 255, 255),
        "subtext": (254, 226, 226),
        "icon": "globe",
        "tag": "FOLLOW +",
    },
    "neon_tape": {
        "bg": (255, 235, 0, 255),
        "border": (17, 17, 17, 255),
        "accent": (17, 17, 17),
        "badge_bg": (17, 17, 17),
        "badge_fg": (255, 235, 0),
        "text": (17, 17, 17),
        "subtext": (45, 45, 45),
        "icon": "bolt",
        "tag": "HOOK",
        "brutalist": True,
    },
}


def shape_mixed_rtl_line(text: str, reshaper: Optional[arabic_reshaper.ArabicReshaper] = None) -> str:
    """Shape an Arabic/Latin mixed line into visual left-to-right display order for Pillow."""
    clean = _EMOJI_STRIP_RE.sub("", text or "").strip()
    words = split_words(clean)
    if not words:
        return ""
    directions = [word_direction(w) for w in words]
    shaped_words = [shape_word(w, reshaper) for w in words]
    if "rtl" not in directions:
        return " ".join(shaped_words)
    order = visual_order_rtl(directions)
    # `visual_order_rtl` returns indices from rightmost to leftmost; reverse for left-to-right join
    ltr_visual = [shaped_words[idx] for idx in reversed(order)]
    return " ".join(ltr_visual)


class StudioCardCompositor:
    """Renders and caches Pipeline B studio cards with 60fps analytical easing."""

    def __init__(
        self,
        font: ImageFont.FreeTypeFont,
        reshaper: Optional[arabic_reshaper.ArabicReshaper] = None,
        canvas_size: Tuple[int, int] = (1080, 1920),
    ) -> None:
        self.font = font
        self.reshaper = reshaper
        self.canvas_size = canvas_size
        self._card_cache: Dict[Tuple[str, str, str], Image.Image] = {}

    def draw_floating_emoji(
        self,
        canvas: Image.Image,
        emoji_or_icon: str,
        word_box: Tuple[int, int, int, int],
        anim_frame: int = 8,
    ) -> None:
        """Deprecated per Merger Blueprint (Section 3.2): low-craft floating emoji badges are disabled."""
        return

    def draw_motion_graphic(
        self,
        canvas: Image.Image,
        visual_plan: VisualCuePlan,
        cue_frame_offset: int = 12,
        total_cue_frames: int = 90,
        fps: int = 60,
    ) -> None:
        """Composite a high-craft Studio Card onto `canvas` using `kit_math` analytical easing."""
        mg_type: MotionGraphicType = visual_plan.motion_graphic
        if mg_type == "none":
            return

        headline = (visual_plan.graphic_text or "").strip()
        subtext = (getattr(visual_plan, "graphic_subtext", None) or "").strip()
        cache_key = (mg_type, headline, subtext)
        sprite = self._card_cache.get(cache_key)
        if sprite is None:
            sprite = self._build_studio_card_sprite(mg_type, headline, subtext)
            self._card_cache[cache_key] = sprite

        # Analytical entrance (first 16 frames ~ 0.27s) + subtle hold float + exit
        t_sec = cue_frame_offset / max(1, fps)
        enter_frames = max(6, int(round(0.32 * fps)))
        if cue_frame_offset < enter_frames:
            u = clamp(cue_frame_offset / float(enter_frames), 0.0, 1.0)
            scale = lerp(0.82, 1.0, ease_out_back(u, overshoot=1.55))
            alpha = ease_out_cubic(min(1.0, u * 1.35))
            dy_anim = int(round(lerp(34.0, 0.0, ease_out_cubic(u))))
        else:
            scale = 1.0
            alpha = 1.0
            dy_anim = int(round(math.sin((t_sec - 0.32) * 2.8) * 3.0))

        user_scale = float(getattr(visual_plan, "motion_scale", 1.0) or 1.0)
        final_scale = max(0.35, min(2.2, scale * user_scale))

        work = sprite
        if abs(final_scale - 1.0) > 0.01:
            sw = max(24, int(round(work.width * final_scale)))
            sh = max(24, int(round(work.height * final_scale)))
            work = work.resize((sw, sh), Image.Resampling.BICUBIC)

        if alpha < 0.99:
            work = work.copy()
            r, g, b, a = work.split()
            a = a.point(lambda p: int(round(p * alpha)))
            work.putalpha(a)

        cw, ch = self.canvas_size
        user_x = getattr(visual_plan, "motion_x", None)
        user_y = getattr(visual_plan, "motion_y", None)
        cx = int(round((float(user_x) / 100.0) * cw)) if user_x is not None else (cw // 2)
        # Default safe zone: upper-top studio zone (y = 18% of canvas height = 345px)
        cy = int(round((float(user_y) / 100.0) * ch)) if user_y is not None else int(round(ch * 0.18))

        paste_x = cx - work.width // 2
        paste_y = cy - work.height // 2 + dy_anim

        if canvas.mode == "RGBA":
            canvas.alpha_composite(work, (paste_x, paste_y))
        else:
            canvas.paste(work.convert("RGB"), (paste_x, paste_y), work.split()[3])

    def _build_studio_card_sprite(
        self,
        mg_type: MotionGraphicType,
        headline: str,
        subtext: str,
    ) -> Image.Image:
        """Render a 1x studio card sprite with crisp borders, shadow, vector icon, and RTL text."""
        theme = _CARD_THEMES.get(mg_type, _CARD_THEMES["spotlight"])
        is_brutalist = bool(theme.get("brutalist", False))

        shaped_main = shape_mixed_rtl_line(headline or theme["tag"], self.reshaper)
        bbox_main = self.font.getbbox(shaped_main, anchor="lt") if shaped_main else (0, 0, 180, 44)
        text_w = max(140, bbox_main[2] - bbox_main[0])
        text_h = max(36, bbox_main[3] - bbox_main[1])

        icon_box_size = 64
        pad_x = 30
        pad_y = 22
        gap = 20

        card_w = min(self.canvas_size[0] - 80, max(420, pad_x * 2 + icon_box_size + gap + text_w + 24))
        card_h = max(108, pad_y * 2 + max(icon_box_size, text_h + 18))

        margin = 24
        sprite_w = card_w + margin * 2
        sprite_h = card_h + margin * 2
        sprite = Image.new("RGBA", (sprite_w, sprite_h), (0, 0, 0, 0))

        x1, y1 = margin, margin
        x2, y2 = margin + card_w, margin + card_h
        radius = 20 if is_brutalist else 26

        # 1. Shadow layer (Neo-Brutalist hard 10px offset shadow OR diffused studio drop shadow)
        if is_brutalist:
            s_draw = ImageDraw.Draw(sprite)
            s_draw.rounded_rectangle(
                (x1 + 10, y1 + 10, x2 + 10, y2 + 10),
                radius=radius,
                fill=(17, 17, 17, 240),
            )
        else:
            shadow = Image.new("RGBA", (sprite_w, sprite_h), (0, 0, 0, 0))
            s_draw = ImageDraw.Draw(shadow)
            s_draw.rounded_rectangle(
                (x1, y1 + 10, x2, y2 + 10),
                radius=radius,
                fill=(0, 0, 0, 145),
            )
            shadow = shadow.filter(ImageFilter.GaussianBlur(11))
            sprite.alpha_composite(shadow)

        draw = ImageDraw.Draw(sprite)

        # 2. Card body + border
        border_w = 4 if is_brutalist else 2
        draw.rounded_rectangle(
            (x1, y1, x2, y2),
            radius=radius,
            fill=theme["bg"],
            outline=theme["border"],
            width=border_w,
        )

        # 3. Left icon badge container + vector SVG icon
        ib_x1 = x1 + pad_x
        ib_y1 = y1 + (card_h - icon_box_size) // 2
        ib_x2 = ib_x1 + icon_box_size
        ib_y2 = ib_y1 + icon_box_size
        draw.rounded_rectangle(
            (ib_x1, ib_y1, ib_x2, ib_y2),
            radius=16,
            fill=(*theme["badge_bg"], 255),
        )

        icon_img = render_svg_icon(theme["icon"], size_px=36, color_rgb=theme["badge_fg"])
        if icon_img is not None:
            ix = ib_x1 + (icon_box_size - icon_img.width) // 2
            iy = ib_y1 + (icon_box_size - icon_img.height) // 2
            sprite.alpha_composite(icon_img, (ix, iy))

        # 4. Top-right accent pill (FAZTI / Studio Tag)
        pill_w, pill_h = 18, 6
        draw.rounded_rectangle(
            (x2 - pad_x - 44, y1 + 12, x2 - pad_x, y1 + 12 + pill_h),
            radius=3,
            fill=(*theme["accent"], 255),
        )

        # 5. Main RTL/Latin headline centered vertically in the text region
        text_area_left = ib_x2 + gap
        text_area_right = x2 - pad_x
        avail_w = max(80, text_area_right - text_area_left)
        tx = text_area_left + max(0, (avail_w - text_w) // 2) - bbox_main[0]
        ty = y1 + (card_h - text_h) // 2 - bbox_main[1]

        draw.text(
            (tx, ty),
            shaped_main,
            font=self.font,
            fill=(*theme["text"], 255),
            anchor="lt",
        )

        return sprite
