"""Cinematic Room Background, Categorized Library & Optical Depth-of-Field Engine.

Supports:
1. 7 Categorized Background Library Collections (Phase 3.1C):
   - Modern Interiors (`modern_interiors`)
   - Offices and Workspaces (`offices_workspaces`)
   - Living Rooms (`living_rooms`)
   - Studios (`studios`)
   - Outdoor Environments (`outdoor_environments`)
   - Cinematic Environments (`cinematic_environments`)
   - Minimalist Backgrounds (`minimalist_backgrounds`)
2. User Uploaded Images (`.jpg`, `.png`, `.webp`) AND Videos (`.mp4`, `.mov`, `.webm`).
3. AI Background Generation (Gemini Imagen / Flux / Architectural Room Synthesizer).
4. Full Phase 3.2 Independent Background Adjustments & Effects:
   - Visual Adjustments: Brightness, Contrast, Exposure (`dim`), Saturation, Temperature (`warmth`),
     Tint, Highlights, Shadows.
   - Background Effects: Gaussian Blur, Background Depth Blur, Vignette, Color Grading,
     Cinematic Lighting, Subtle Film Grain.
   - Transform Controls: Scale, Position X/Y, Rotation, Fit / Fill.
"""

from __future__ import annotations

import base64
import hashlib
import logging
import math
import re
import subprocess
import threading
import urllib.parse
import uuid
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import cv2
import httpx
import numpy as np
from PIL import Image, ImageDraw

from ..config import (
    ASSETS_DIR,
    TEMP_DIR,
    UPLOADS_DIR,
    get_gemini_api_key,
    resolve_ffmpeg_binary,
)
from .normalized_layout import (
    FIT_BLUR_SIGMA,
    compute_background_layout,
    normalize_fit_mode,
    round_half_up,
)

logger = logging.getLogger("medsub.backgrounds")

BACKGROUNDS_DIR = ASSETS_DIR / "backgrounds"
BACKGROUNDS_DIR.mkdir(parents=True, exist_ok=True)

BUILTIN_ROOM_META: List[Dict[str, str]] = [
    # 1. Modern Interiors
    {
        "id": "room_teal_slats",
        "name": "Teal Studio & Wood Slats",
        "category": "Modern Interiors",
        "filename": "room_teal_slats.jpg",
        "badge": "Modern Interior",
    },
    {
        "id": "room_scandi_sage",
        "name": "Scandinavian Sage & Oak",
        "category": "Modern Interiors",
        "filename": "room_scandi_sage.jpg",
        "badge": "Warm Nordic",
    },
    # 2. Living Rooms
    {
        "id": "room_navy_lounge",
        "name": "Navy Lounge & Bookshelf",
        "category": "Living Rooms",
        "filename": "room_navy_lounge.jpg",
        "badge": "Luxury Lounge",
    },
    {
        "id": "room_amber_living",
        "name": "Warm Amber Evening Living Room",
        "category": "Living Rooms",
        "filename": "room_amber_living.jpg",
        "badge": "Cozy Living",
    },
    # 3. Offices and Workspaces
    {
        "id": "room_warm_office",
        "name": "Warm Walnut Executive Office",
        "category": "Offices and Workspaces",
        "filename": "room_warm_office.jpg",
        "badge": "Executive Desk",
    },
    {
        "id": "room_architect_desk",
        "name": "Minimalist Slate Workspace",
        "category": "Offices and Workspaces",
        "filename": "room_architect_desk.jpg",
        "badge": "Creator Office",
    },
    # 4. Studios
    {
        "id": "room_cyber_neon",
        "name": "Midnight Podcast & Neon Studio",
        "category": "Studios",
        "filename": "room_cyber_neon.jpg",
        "badge": "Podcast Studio",
    },
    {
        "id": "emerald_glow",
        "name": "Emerald Keylight Broadcast Studio",
        "category": "Studios",
        "filename": "",
        "badge": "Broadcast Set",
    },
    # 5. Outdoor Environments
    {
        "id": "outdoor_golden_terrace",
        "name": "Golden Hour Rooftop Terrace",
        "category": "Outdoor Environments",
        "filename": "outdoor_golden_terrace.jpg",
        "badge": "Sunset Bokeh",
    },
    {
        "id": "outdoor_emerald_garden",
        "name": "Lush Courtyard & Natural Light",
        "category": "Outdoor Environments",
        "filename": "outdoor_emerald_garden.jpg",
        "badge": "Natural Daylight",
    },
    # 6. Cinematic Environments
    {
        "id": "cinematic_teal_amber",
        "name": "Anamorphic Teal & Amber Stage",
        "category": "Cinematic Environments",
        "filename": "cinematic_teal_amber.jpg",
        "badge": "Film Stage",
    },
    {
        "id": "crimson_dark",
        "name": "Crimson Velvet Spotlight",
        "category": "Cinematic Environments",
        "filename": "",
        "badge": "Moody Cinema",
    },
    # 7. Minimalist Backgrounds
    {
        "id": "obsidian_grid",
        "name": "Obsidian Matte Studio Backdrop",
        "category": "Minimalist Backgrounds",
        "filename": "",
        "badge": "Clean Dark",
    },
    {
        "id": "warm_paper",
        "name": "Warm Editorial Paper Backdrop",
        "category": "Minimalist Backgrounds",
        "filename": "",
        "badge": "Clean Light",
    },
]


def _transform_room_variant(
    src_path: Path,
    dst_path: Path,
    hue_shift: float,
    sat_scale: float,
    val_scale: float,
    flip_x: bool = False,
    soft_blur: int = 0,
) -> None:
    if dst_path.is_file() or not src_path.is_file():
        return
    bgr = cv2.imread(str(src_path))
    if bgr is None:
        return
    if flip_x:
        bgr = cv2.flip(bgr, 1)
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV).astype(np.float32)
    hsv[:, :, 0] = np.mod(hsv[:, :, 0] + hue_shift, 180.0)
    hsv[:, :, 1] = np.clip(hsv[:, :, 1] * sat_scale, 0, 255)
    hsv[:, :, 2] = np.clip(hsv[:, :, 2] * val_scale, 0, 255)
    out = cv2.cvtColor(hsv.astype(np.uint8), cv2.COLOR_HSV2BGR)
    if soft_blur > 0:
        k = (soft_blur * 2) + 1
        out = cv2.GaussianBlur(out, (k, k), 0)
    cv2.imwrite(str(dst_path), out, [int(cv2.IMWRITE_JPEG_QUALITY), 92])


def ensure_builtin_room_variants() -> None:
    """Ensure all 7 categories of built-in 9:16 backgrounds exist on disk."""
    BACKGROUNDS_DIR.mkdir(parents=True, exist_ok=True)
    teal_src = BACKGROUNDS_DIR / "room_teal_slats.jpg"
    navy_src = BACKGROUNDS_DIR / "room_navy_lounge.jpg"

    # Offices & Workspaces
    _transform_room_variant(teal_src, BACKGROUNDS_DIR / "room_warm_office.jpg", -68.0, 0.72, 0.95, flip_x=False)
    _transform_room_variant(teal_src, BACKGROUNDS_DIR / "room_architect_desk.jpg", 12.0, 0.45, 0.88, flip_x=True)

    # Modern Interiors
    _transform_room_variant(teal_src, BACKGROUNDS_DIR / "room_scandi_sage.jpg", -24.0, 0.58, 1.06, flip_x=True)

    # Living Rooms
    _transform_room_variant(navy_src, BACKGROUNDS_DIR / "room_amber_living.jpg", -85.0, 0.82, 0.96, flip_x=True)

    # Studios
    _transform_room_variant(navy_src, BACKGROUNDS_DIR / "room_cyber_neon.jpg", 28.0, 1.15, 0.88, flip_x=False)

    # Outdoor Environments (synthesized natural bokeh terrace & garden lighting)
    _transform_room_variant(teal_src, BACKGROUNDS_DIR / "outdoor_golden_terrace.jpg", -55.0, 0.88, 1.10, flip_x=True, soft_blur=4)
    _transform_room_variant(teal_src, BACKGROUNDS_DIR / "outdoor_emerald_garden.jpg", -18.0, 1.05, 1.05, flip_x=False, soft_blur=3)

    # Cinematic Environments
    _transform_room_variant(navy_src, BACKGROUNDS_DIR / "cinematic_teal_amber.jpg", -14.0, 1.12, 0.84, flip_x=True)


def list_available_backgrounds() -> List[Dict[str, object]]:
    """Return all built-in categorized backgrounds, AI-generated rooms, and user-uploaded images/videos."""
    ensure_builtin_room_variants()
    items: List[Dict[str, object]] = []
    seen_files = set()

    for meta in BUILTIN_ROOM_META:
        fname = meta["filename"]
        if fname:
            seen_files.add(fname)
            fpath = BACKGROUNDS_DIR / fname
            if not fpath.is_file():
                continue
            items.append(
                {
                    "id": meta["id"],
                    "label": meta["name"],
                    "name": meta["name"],
                    "category": meta["category"],
                    "badge": meta["badge"],
                    "media_type": "image",
                    "preview_url": f"/api/backgrounds/file/{fname}",
                }
            )
        else:
            items.append(
                {
                    "id": meta["id"],
                    "label": meta["name"],
                    "name": meta["name"],
                    "category": meta["category"],
                    "badge": meta["badge"],
                    "media_type": "image",
                    "preview_url": f"/api/backgrounds/procedural/{meta['id']}.png",
                }
            )

    # Include any custom uploaded, stock, or AI-generated files in BACKGROUNDS_DIR
    for fpath in sorted(BACKGROUNDS_DIR.iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
        if not fpath.is_file() or fpath.name in seen_files or fpath.name.endswith("_poster.jpg"):
            continue
        ext = fpath.suffix.lower()
        if ext not in (".jpg", ".jpeg", ".png", ".webp", ".mp4", ".mov", ".webm"):
            continue
        is_video = ext in (".mp4", ".mov", ".webm")
        if fpath.name.startswith("ai_"):
            category = "Modern Interiors"
            badge = "AI Generated"
        elif is_video:
            category = "Cinematic Environments"
            badge = "Video BG"
        else:
            category = "Modern Interiors"
            badge = "Uploaded"

        poster_name = f"{fpath.stem}_poster.jpg"
        preview_url = (
            f"/api/backgrounds/file/{poster_name}"
            if (is_video and (BACKGROUNDS_DIR / poster_name).is_file())
            else f"/api/backgrounds/file/{fpath.name}"
        )
        items.append(
            {
                "id": f"file:{fpath.name}",
                "label": fpath.stem.replace("_", " ").title(),
                "name": fpath.stem.replace("_", " ").title(),
                "category": category,
                "badge": badge,
                "media_type": "video" if is_video else "image",
                "video_url": f"/api/backgrounds/file/{fpath.name}" if is_video else None,
                "preview_url": preview_url,
            }
        )
    return items


_BG_SEARCH_EXTENSIONS = (".jpg", ".jpeg", ".png", ".webp", ".mp4", ".mov", ".webm", ".mkv")


def _to_ffmpeg_color(color_str: Optional[str], default: str = "#0A0C12") -> str:
    """Normalize '#RRGGBB', '0xRRGGBB', or 'RRGGBB' into FFmpeg '0xRRGGBB' format."""
    for cand in (color_str, default, "#0A0C12"):
        if not cand or not isinstance(cand, str):
            continue
        raw = cand.strip()
        if raw.startswith("#"):
            raw = raw[1:]
        elif raw[:2].lower() == "0x":
            raw = raw[2:]
        if len(raw) == 3 and all(ch in "0123456789abcdefABCDEF" for ch in raw):
            raw = "".join(ch * 2 for ch in raw)
        if len(raw) >= 6 and all(ch in "0123456789abcdefABCDEF" for ch in raw[:6]):
            return f"0x{raw[:6].upper()}"
    return "0x0A0C12"


def _extract_bg_candidates(raw: str) -> List[str]:
    """Expand a background theme ID, asset URL, file:<name>, or filesystem path into lookup candidates."""
    cleaned = urllib.parse.unquote(raw.strip()).split("?")[0].split("#")[0].strip()
    if not cleaned or cleaned.lower() == "none":
        return []
    out: List[str] = [cleaned]
    for marker in ("/api/backgrounds/file/", "/backgrounds/file/", "/backgrounds/"):
        if marker in cleaned:
            tail = cleaned.split(marker, 1)[-1].lstrip("/")
            if tail:
                out.append(tail)
    if cleaned.startswith("file:"):
        fname = Path(cleaned[5:].strip()).name
        if fname:
            out.append(fname)
    return out


def resolve_background_media_path(theme: str, media_path: Optional[str] = None) -> Optional[Path]:
    """Resolve `media_path` or `theme` to a local image or video file in BACKGROUNDS_DIR/UPLOADS_DIR/TEMP_DIR."""
    ensure_builtin_room_variants()
    raw_media = (media_path or "").strip()
    theme_key = (theme or "room_teal_slats").strip()

    candidates: List[str] = []
    if raw_media:
        candidates.extend(_extract_bg_candidates(raw_media))
    if theme_key:
        for meta in BUILTIN_ROOM_META:
            if meta["id"] == theme_key and meta["filename"]:
                candidates.append(meta["filename"])
        candidates.extend(_extract_bg_candidates(theme_key))

    seen: set[str] = set()
    for cand in candidates:
        if not cand or cand in seen:
            continue
        seen.add(cand)
        direct = Path(cand)
        if direct.is_file():
            return direct
        fname = direct.name
        if fname:
            for folder in (BACKGROUNDS_DIR, UPLOADS_DIR, TEMP_DIR):
                fp = folder / fname
                if fp.is_file():
                    return fp
                if not Path(fname).suffix:
                    for ext in _BG_SEARCH_EXTENSIONS:
                        ep = folder / f"{fname}{ext}"
                        if ep.is_file():
                            return ep
    return None


@lru_cache(maxsize=32)
def build_studio_background(
    theme: str,
    width: int = 1080,
    height: int = 1920,
    blur: float = 0.0,
    depth_blur: float = 0.0,
    dim: float = 0.0,
    brightness: float = 0.0,
    contrast: float = 0.0,
    saturation: float = 0.0,
    warmth: float = 0.0,
    tint: float = 0.0,
    highlights: float = 0.0,
    shadows: float = 0.0,
    scale: float = 1.0,
    pan_x: float = 0.0,
    pan_y: float = 0.0,
    rotation: float = 0.0,
    fit_mode: str = "fill",
    vignette: float = 15.0,
    color_grading: str = "none",
    cinematic_lighting: float = 0.0,
    film_grain: float = 0.0,
    fit_color: str = "#000000",
    crop_top: float = 0.0,
    crop_bottom: float = 0.0,
    crop_left: float = 0.0,
    crop_right: float = 0.0,
    media_path: Optional[str] = None,
) -> Image.Image:
    """Build and cache a 1080x1920 RGB background with full Phase 3.2 visual, optical, and transform controls."""
    ensure_builtin_room_variants()
    theme_key = (theme or "room_teal_slats").strip()
    resolved_media = resolve_background_media_path(theme_key, media_path=media_path)

    bgr: Optional[np.ndarray] = None
    if resolved_media is not None and resolved_media.is_file():
        if resolved_media.suffix.lower() in VIDEO_BG_EXTENSIONS:
            cap = cv2.VideoCapture(str(resolved_media))
            if cap.isOpened():
                ok, frame = cap.read()
                if ok and frame is not None:
                    bgr = frame
                cap.release()
        else:
            bgr = cv2.imread(str(resolved_media))

    if bgr is None:
        # Procedural Studio Themes
        t_low = theme_key.lower()
        yy, xx = np.mgrid[0:height, 0:width].astype(np.float32)
        nx = (xx - width * 0.5) / (width * 0.5)
        ny = (yy - height * 0.42) / (height * 0.5)
        rad = np.clip(np.sqrt(nx * nx + ny * ny), 0.0, 1.5)

        if t_low == "warm_paper":
            base = np.zeros((height, width, 3), dtype=np.float32)
            vig = np.clip(1.0 - 0.12 * (rad ** 1.6), 0.82, 1.0)
            base[:, :, 0] = 251.0 * vig
            base[:, :, 1] = 249.0 * vig
            base[:, :, 2] = 245.0 * vig
            canvas = Image.fromarray(np.clip(base, 0, 255).astype(np.uint8), mode="RGB")
            draw = ImageDraw.Draw(canvas)
            step = 48
            for y in range(step, height, step):
                for x in range(step, width, step):
                    draw.ellipse((x - 1, y - 1, x + 1, y + 1), fill=(215, 208, 198))
        else:
            if t_low == "emerald_glow":
                glow = np.exp(-2.2 * (rad ** 2))
                base = np.zeros((height, width, 3), dtype=np.float32)
                base[:, :, 0] = 6.0 + 8.0 * glow
                base[:, :, 1] = 18.0 + 78.0 * glow
                base[:, :, 2] = 18.0 + 68.0 * glow
                grid_color = (16, 66, 58)
                accent_color = (0, 169, 143)
            elif t_low == "crimson_dark":
                glow = np.exp(-2.4 * (rad ** 2))
                base = np.zeros((height, width, 3), dtype=np.float32)
                base[:, :, 0] = 11.0 + 76.0 * glow
                base[:, :, 1] = 12.0 + 18.0 * glow
                base[:, :, 2] = 18.0 + 22.0 * glow
                grid_color = (48, 22, 26)
                accent_color = (230, 50, 40)
            else:
                glow = np.exp(-2.1 * (rad ** 2))
                base = np.zeros((height, width, 3), dtype=np.float32)
                base[:, :, 0] = 9.0 + 18.0 * glow
                base[:, :, 1] = 14.0 + 38.0 * glow
                base[:, :, 2] = 25.0 + 68.0 * glow
                grid_color = (24, 38, 62)
                accent_color = (56, 189, 248)

            canvas = Image.fromarray(np.clip(base, 0, 255).astype(np.uint8), mode="RGB")
            draw = ImageDraw.Draw(canvas)
            step = 60
            for x in range(0, width, step):
                draw.line([(x, 0), (x, height)], fill=grid_color, width=1)
            for y in range(0, height, step):
                draw.line([(0, y), (width, y)], fill=grid_color, width=1)
            pad = 44
            arm = 28
            for cx, cy, sx, sy in (
                (pad, pad, 1, 1),
                (width - pad, pad, -1, 1),
                (pad, height - pad, 1, -1),
                (width - pad, height - pad, -1, -1),
            ):
                draw.line([(cx, cy), (cx + sx * arm, cy)], fill=accent_color, width=3)
                draw.line([(cx, cy), (cx, cy + sy * arm)], fill=accent_color, width=3)
        bgr = cv2.cvtColor(np.asarray(canvas), cv2.COLOR_RGB2BGR)

    processed_bgr = apply_background_optics_bgr(
        bgr,
        target_width=width,
        target_height=height,
        blur=blur,
        depth_blur=depth_blur,
        dim=dim,
        brightness=brightness,
        contrast=contrast,
        saturation=saturation,
        warmth=warmth,
        tint=tint,
        highlights=highlights,
        shadows=shadows,
        scale=scale,
        pan_x=pan_x,
        pan_y=pan_y,
        rotation=rotation,
        fit_mode=fit_mode,
        vignette=vignette,
        color_grading=color_grading,
        cinematic_lighting=cinematic_lighting,
        film_grain=film_grain,
        fit_color=fit_color,
        crop_top=crop_top,
        crop_bottom=crop_bottom,
        crop_left=crop_left,
        crop_right=crop_right,
    )
    return Image.fromarray(cv2.cvtColor(processed_bgr, cv2.COLOR_BGR2RGB), mode="RGB")


def _hex_to_bgr(hex_color: str, default: Tuple[int, int, int] = (0, 0, 0)) -> Tuple[int, int, int]:
    clean = (hex_color or "").strip().lstrip("#")
    if len(clean) == 6:
        try:
            return int(clean[4:6], 16), int(clean[2:4], 16), int(clean[0:2], 16)
        except ValueError:
            return default
    return default


def apply_background_optics_bgr(
    src_bgr: np.ndarray,
    target_width: int = 1080,
    target_height: int = 1920,
    blur: float = 0.0,
    depth_blur: float = 0.0,
    dim: float = 0.0,
    brightness: float = 0.0,
    contrast: float = 0.0,
    saturation: float = 0.0,
    warmth: float = 0.0,
    tint: float = 0.0,
    highlights: float = 0.0,
    shadows: float = 0.0,
    scale: float = 1.0,
    pan_x: float = 0.0,
    pan_y: float = 0.0,
    rotation: float = 0.0,
    fit_mode: str = "fill",
    vignette: float = 15.0,
    color_grading: str = "none",
    cinematic_lighting: float = 0.0,
    film_grain: float = 0.0,
    fit_color: str = "#000000",
    crop_top: float = 0.0,
    crop_bottom: float = 0.0,
    crop_left: float = 0.0,
    crop_right: float = 0.0,
) -> np.ndarray:
    """Apply Transform (fill / fit / fit_blur / stretch / custom + crop), Visual Adjustments and Cinematic Effects on CPU.

    Geometry strictly delegates to `normalized_layout.compute_background_layout` so export matches
    frontend preview CSS 1:1 across 9:16, 16:9, 1:1, and custom sequence dimensions.
    """
    ch, cw = src_bgr.shape[:2]
    layout = compute_background_layout(
        src_w=cw,
        src_h=ch,
        seq_w=target_width,
        seq_h=target_height,
        fit_mode=fit_mode,
        user_scale=scale,
        pan_x=pan_x,
        pan_y=pan_y,
        rotation_deg=rotation,
        crop_top=crop_top,
        crop_bottom=crop_bottom,
        crop_left=crop_left,
        crop_right=crop_right,
    )

    cr = layout["crop_rect"]
    y0 = max(0, min(ch - 1, int(cr["y"])))
    x0 = max(0, min(cw - 1, int(cr["x"])))
    y1 = max(y0 + 1, min(ch, y0 + int(cr["height"])))
    x1 = max(x0 + 1, min(cw, x0 + int(cr["width"])))
    cropped_bgr = src_bgr[y0:y1, x0:x1]

    rw = max(1, int(layout["fitted_w"]))
    rh = max(1, int(layout["fitted_h"]))
    sh, sw = cropped_bgr.shape[:2]
    shrinking = rw * rh < sw * sh
    resized = cv2.resize(cropped_bgr, (rw, rh), interpolation=cv2.INTER_AREA if shrinking else cv2.INTER_CUBIC)

    mat = np.asarray(layout["affine_matrix"], dtype=np.float64)
    mode = layout["fit_mode"]
    letterbox = mode in ("fit", "fit_blur", "custom")
    pad_bgr = _hex_to_bgr(fit_color, (0, 0, 0)) if mode != "fit_blur" else (0, 0, 0)
    out = cv2.warpAffine(
        resized,
        mat,
        (target_width, target_height),
        flags=cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_CONSTANT if letterbox or abs(float(rotation)) > 1e-4 else cv2.BORDER_REFLECT_101,
        borderValue=pad_bgr,
    )

    blur_layer = layout.get("blur_layer")
    if mode == "fit_blur" and blur_layer is not None:
        bw = max(1, int(blur_layer["fitted_w"]))
        bh = max(1, int(blur_layer["fitted_h"]))
        b_shrink = bw * bh < sw * sh
        cover_resized = cv2.resize(
            cropped_bgr,
            (bw, bh),
            interpolation=cv2.INTER_AREA if b_shrink else cv2.INTER_CUBIC,
        )
        b_mat = np.asarray(blur_layer["affine_matrix"], dtype=np.float64)
        cover = cv2.warpAffine(
            cover_resized,
            b_mat,
            (target_width, target_height),
            flags=cv2.INTER_LINEAR,
            borderMode=cv2.BORDER_CONSTANT,
            borderValue=(0, 0, 0),
        )
        cover = cv2.GaussianBlur(cover, (0, 0), sigmaX=FIT_BLUR_SIGMA, sigmaY=FIT_BLUR_SIGMA)
        valid = (
            cv2.warpAffine(
                np.full((rh, rw), 255, dtype=np.uint8),
                mat,
                (target_width, target_height),
                flags=cv2.INTER_LINEAR,
                borderMode=cv2.BORDER_CONSTANT,
                borderValue=0,
            ).astype(np.float32)[:, :, None]
            / 255.0
        )
        out = np.clip(out.astype(np.float32) * valid + cover.astype(np.float32) * (1.0 - valid), 0, 255).astype(
            np.uint8
        )

    # 1. Optical Gaussian Blur (0 to 50)
    if blur > 0.25:
        out = cv2.GaussianBlur(out, (0, 0), sigmaX=float(blur), sigmaY=float(blur))

    # 2. Background Depth Blur (progressive vertical depth-of-field gradient)
    if depth_blur > 0.5:
        kd = int(round(float(depth_blur) * 2.2)) | 1
        kd = max(5, min(151, kd))
        deep_blurred = cv2.GaussianBlur(out, (kd, kd), 0)
        # Upper 65% of room is further away -> stronger depth blur; floor is closer
        grad = np.linspace(1.0, 0.25, target_height, dtype=np.float32)[:, None, None]
        out = np.clip(out.astype(np.float32) * (1.0 - grad) + deep_blurred.astype(np.float32) * grad, 0, 255).astype(
            np.uint8
        )

    # 3. Visual Adjustments: Exposure (`dim`), Brightness, Contrast, Highlights, Shadows
    f_out = out.astype(np.float32)
    if abs(dim) > 0.2 or abs(brightness) > 0.2 or abs(contrast) > 0.2:
        exp_factor = max(0.12, min(1.8, 1.0 + float(dim) / 100.0))
        c_factor = max(0.3, min(2.0, 1.0 + float(contrast) / 100.0))
        b_offset = float(brightness) * 1.6
        f_out = (f_out * exp_factor - 128.0) * c_factor + 128.0 + b_offset

    if abs(highlights) > 0.5 or abs(shadows) > 0.5:
        luma = (0.114 * f_out[:, :, 0] + 0.587 * f_out[:, :, 1] + 0.299 * f_out[:, :, 2]) / 255.0
        luma = np.clip(luma, 0.0, 1.0)[:, :, None]
        if abs(highlights) > 0.5:
            f_out += (luma ** 2) * (float(highlights) * 1.2)
        if abs(shadows) > 0.5:
            f_out += ((1.0 - luma) ** 2) * (float(shadows) * 1.2)

    # 4. Temperature (`warmth`) & Tint
    if abs(warmth) > 0.3 or abs(tint) > 0.3:
        w_shift = float(warmth) * 0.85
        t_shift = float(tint) * 0.70
        f_out[:, :, 2] += w_shift + t_shift * 0.4  # R
        f_out[:, :, 1] += w_shift * 0.2 - t_shift * 0.7  # G
        f_out[:, :, 0] -= w_shift - t_shift * 0.4  # B

    out = np.clip(f_out, 0, 255).astype(np.uint8)

    # 5. Saturation
    if abs(saturation) > 0.5:
        hsv = cv2.cvtColor(out, cv2.COLOR_BGR2HSV).astype(np.float32)
        sat_mult = max(0.0, min(2.2, 1.0 + float(saturation) / 60.0))
        hsv[:, :, 1] = np.clip(hsv[:, :, 1] * sat_mult, 0, 255)
        out = cv2.cvtColor(hsv.astype(np.uint8), cv2.COLOR_HSV2BGR)

    # 6. Color Grading LUT Preset
    if color_grading and color_grading != "none":
        cf = out.astype(np.float32)
        luma = (0.114 * cf[:, :, 0] + 0.587 * cf[:, :, 1] + 0.299 * cf[:, :, 2]) / 255.0
        sh_mask = np.clip(1.0 - luma, 0.0, 1.0)
        hi_mask = np.clip(luma, 0.0, 1.0)
        if color_grading == "cinematic_teal_orange":
            cf[:, :, 0] += sh_mask * 16.0 - hi_mask * 10.0  # B
            cf[:, :, 1] += sh_mask * 6.0 + hi_mask * 4.0  # G
            cf[:, :, 2] -= sh_mask * 12.0 - hi_mask * 16.0  # R
        elif color_grading == "warm_gold":
            cf[:, :, 2] += 14.0
            cf[:, :, 1] += 7.0
            cf[:, :, 0] -= 12.0
        elif color_grading == "moody_noir":
            gray = (luma * 255.0)[:, :, None]
            cf = cf * 0.45 + gray * 0.55
            cf = (cf - 128.0) * 1.18 + 118.0
        elif color_grading == "clean_studio":
            cf = (cf - 128.0) * 1.08 + 132.0
        out = np.clip(cf, 0, 255).astype(np.uint8)

    # 7. Cinematic Volumetric Lighting Pool (0..100)
    if cinematic_lighting > 1.0:
        yy, xx = np.mgrid[0:target_height, 0:target_width].astype(np.float32)
        nx = (xx - target_width * 0.5) / (target_width * 0.5)
        ny = (yy - target_height * 0.36) / (target_height * 0.5)
        beam = np.exp(-1.8 * (nx * nx + ny * ny))[:, :, None]
        strength = float(np.clip(cinematic_lighting / 100.0, 0.0, 1.0)) * 34.0
        cf = out.astype(np.float32)
        cf[:, :, 2] += beam[:, :, 0] * strength * 1.1
        cf[:, :, 1] += beam[:, :, 0] * strength * 0.85
        cf[:, :, 0] += beam[:, :, 0] * strength * 0.55
        out = np.clip(cf, 0, 255).astype(np.uint8)

    # 8. Subtle Vignette (0..100)
    if vignette > 1.0:
        vig_strength = float(np.clip(vignette / 100.0, 0.0, 0.85)) * 0.52
        yy, xx = np.mgrid[0:target_height, 0:target_width].astype(np.float32)
        nx = (xx - target_width * 0.5) / (target_width * 0.5)
        ny = (yy - target_height * 0.5) / (target_height * 0.5)
        mask = np.clip(1.0 - vig_strength * (nx * nx + ny * ny), 0.25, 1.0)
        out = (out.astype(np.float32) * mask[:, :, None]).astype(np.uint8)

    # 9. Subtle Film Grain (0..40)
    if film_grain > 0.5:
        rng = np.random.default_rng(42)
        sigma = float(np.clip(film_grain, 0.0, 40.0)) * 0.45
        noise = rng.normal(0.0, sigma, size=(target_height, target_width, 1)).astype(np.float32)
        out = np.clip(out.astype(np.float32) + noise, 0, 255).astype(np.uint8)

    return out


def save_studio_background_png(
    theme: str,
    width: int = 1080,
    height: int = 1920,
    blur: float = 0.0,
    depth_blur: float = 0.0,
    dim: float = 0.0,
    brightness: float = 0.0,
    contrast: float = 0.0,
    saturation: float = 0.0,
    warmth: float = 0.0,
    tint: float = 0.0,
    highlights: float = 0.0,
    shadows: float = 0.0,
    scale: float = 1.0,
    pan_x: float = 0.0,
    pan_y: float = 0.0,
    rotation: float = 0.0,
    fit_mode: str = "fill",
    vignette: float = 15.0,
    color_grading: str = "none",
    cinematic_lighting: float = 0.0,
    film_grain: float = 0.0,
    out_dir: Path = TEMP_DIR,
    fit_color: str = "#000000",
    crop_top: float = 0.0,
    crop_bottom: float = 0.0,
    crop_left: float = 0.0,
    crop_right: float = 0.0,
    media_path: Optional[str] = None,
) -> Path:
    """Render and save the processed studio background PNG to disk for FFmpeg filter_complex input."""
    out_dir.mkdir(parents=True, exist_ok=True)
    sig = (
        f"{theme}_{media_path or ''}_{width}x{height}_b{blur:.1f}_db{depth_blur:.1f}_d{dim:.1f}_br{brightness:.1f}_"
        f"c{contrast:.1f}_sat{saturation:.1f}_w{warmth:.1f}_t{tint:.1f}_hi{highlights:.1f}_sh{shadows:.1f}_"
        f"s{scale:.2f}_x{pan_x:.1f}_y{pan_y:.1f}_r{rotation:.1f}_{fit_mode}_v{vignette:.1f}_"
        f"cg{color_grading}_cl{cinematic_lighting:.1f}_fg{film_grain:.1f}_"
        f"fc{fit_color}_cr{crop_top:.1f}_{crop_bottom:.1f}_{crop_left:.1f}_{crop_right:.1f}"
    )
    digest = hashlib.md5(sig.encode("utf-8")).hexdigest()[:12]
    path = out_dir / f"studio_bg_{digest}.png"
    if not path.is_file():
        img = build_studio_background(
            theme,
            width=width,
            height=height,
            blur=blur,
            depth_blur=depth_blur,
            dim=dim,
            brightness=brightness,
            contrast=contrast,
            saturation=saturation,
            warmth=warmth,
            tint=tint,
            highlights=highlights,
            shadows=shadows,
            scale=scale,
            pan_x=pan_x,
            pan_y=pan_y,
            rotation=rotation,
            fit_mode=fit_mode,
            vignette=vignette,
            color_grading=color_grading,
            cinematic_lighting=cinematic_lighting,
            film_grain=film_grain,
            fit_color=fit_color,
            crop_top=crop_top,
            crop_bottom=crop_bottom,
            crop_left=crop_left,
            crop_right=crop_right,
            media_path=media_path,
        )
        img.save(path, format="PNG", compress_level=1)
    return path


def generate_ai_room_backgrounds(
    prompt: str = "Create a modern luxury living room with warm natural lighting, realistic furniture, a cinematic atmosphere, and a professional interior design.",
    style_preset: str = "teal_wood",
    count: int = 4,
) -> List[Dict[str, object]]:
    """Generate 4 vertical 9:16 creator room backgrounds (Gemini Imagen / Flux / Studio Room Synthesizer)."""
    ensure_builtin_room_variants()
    BACKGROUNDS_DIR.mkdir(parents=True, exist_ok=True)

    full_prompt = (
        f"Vertical 9:16 interior architectural photography: {prompt}. "
        "Important composition rule: keep the center wall area clean, calm, and uncluttered "
        "with negative space for a foreground subject; place bookshelves, indoor plants, "
        "wooden slats, and warm glowing lamps along the left and right edges. Soft cinematic lighting, 8k."
    )

    generated: List[Dict[str, object]] = []
    gemini_key = get_gemini_api_key()

    # 1. Try Gemini Imagen API if key is configured
    if gemini_key:
        try:
            url = f"https://generativelanguage.googleapis.com/v1beta/models/imagen-3.0-generate-002:predict?key={gemini_key}"
            payload = {
                "instances": [{"prompt": full_prompt}],
                "parameters": {"sampleCount": min(4, max(1, count)), "aspectRatio": "9:16"},
            }
            with httpx.Client(timeout=15.0) as client:
                resp = client.post(url, json=payload)
                if resp.status_code == 200:
                    preds = resp.json().get("predictions", [])
                    for idx, pred in enumerate(preds):
                        b64 = pred.get("bytesBase64Encoded")
                        if not b64:
                            continue
                        fname = f"ai_room_{uuid.uuid4().hex[:8]}_{idx + 1}.jpg"
                        fpath = BACKGROUNDS_DIR / fname
                        fpath.write_bytes(base64.b64decode(b64))
                        generated.append(
                            {
                                "id": f"file:{fname}",
                                "label": f"AI Studio Scene #{idx + 1}",
                                "name": f"AI Studio Scene #{idx + 1}",
                                "category": "Modern Interiors",
                                "badge": "Gemini AI",
                                "media_type": "image",
                                "preview_url": f"/api/backgrounds/file/{fname}",
                            }
                        )
        except Exception as exc:
            logger.info("Gemini Imagen endpoint fallback (%s); trying Flux / Studio Synthesizer", exc)

    # 2. Try Flux 9:16 Room Generator for any remaining slots
    if len(generated) < count:
        for idx in range(len(generated), count):
            seed = uuid.uuid4().int % 999999
            encoded = urllib.parse.quote(full_prompt)
            flux_url = f"https://image.pollinations.ai/prompt/{encoded}?width=1080&height=1920&seed={seed}&nologo=true&model=flux"
            try:
                with httpx.Client(timeout=8.0, follow_redirects=True) as client:
                    r = client.get(flux_url)
                    if r.status_code == 200 and len(r.content) > 15000:
                        fname = f"ai_room_{uuid.uuid4().hex[:8]}_{idx + 1}.jpg"
                        fpath = BACKGROUNDS_DIR / fname
                        fpath.write_bytes(r.content)
                        generated.append(
                            {
                                "id": f"file:{fname}",
                                "label": f"AI Scene #{idx + 1}",
                                "name": f"AI Scene #{idx + 1}",
                                "category": "Modern Interiors",
                                "badge": "AI Generated",
                                "media_type": "image",
                                "preview_url": f"/api/backgrounds/file/{fname}",
                            }
                        )
                        continue
            except Exception:
                pass

            # 3. Instant Local Architectural Room Variation Synthesizer (guaranteed offline fallback!)
            base_files = [
                BACKGROUNDS_DIR / "room_teal_slats.jpg",
                BACKGROUNDS_DIR / "room_navy_lounge.jpg",
            ]
            src_file = base_files[idx % len(base_files)]
            if src_file.is_file():
                bgr = cv2.imread(str(src_file))
                if bgr is not None:
                    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV).astype(np.float32)
                    hue_shifts = [0.0, 22.0, -36.0, 48.0]
                    sat_scales = [1.05, 0.88, 1.12, 0.78]
                    hsv[:, :, 0] = np.mod(hsv[:, :, 0] + hue_shifts[idx % 4], 180.0)
                    hsv[:, :, 1] = np.clip(hsv[:, :, 1] * sat_scales[idx % 4], 0, 255)
                    var_bgr = cv2.cvtColor(hsv.astype(np.uint8), cv2.COLOR_HSV2BGR)
                    if idx % 2 == 1:
                        var_bgr = cv2.flip(var_bgr, 1)
                    fname = f"ai_room_{uuid.uuid4().hex[:8]}_{idx + 1}.jpg"
                    fpath = BACKGROUNDS_DIR / fname
                    cv2.imwrite(str(fpath), var_bgr, [int(cv2.IMWRITE_JPEG_QUALITY), 92])
                    generated.append(
                        {
                            "id": f"file:{fname}",
                            "label": f"AI Studio Variation #{idx + 1}",
                            "name": f"AI Studio Variation #{idx + 1}",
                            "category": "Modern Interiors",
                            "badge": "AI Synthesized",
                            "media_type": "image",
                            "preview_url": f"/api/backgrounds/file/{fname}",
                        }
                    )

    return generated


# --------------------------------------------------------------------------- #
# Stage 2: Native FFmpeg Background Track Slicing & Layout Parity (TASK-BE-01)
# --------------------------------------------------------------------------- #
VIDEO_BG_EXTENSIONS = {".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"}


@lru_cache(maxsize=1)
def resolve_filter_script_flag() -> str:
    """Detect whether the FFmpeg binary expects `-filter_complex_script` or FFmpeg 8/9 `-/filter_complex`."""
    try:
        ff = resolve_ffmpeg_binary()
        proc = subprocess.run(
            [ff, "-h", "long"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=15,
        )
        if "-filter_complex_script" in (proc.stdout or "") + (proc.stderr or ""):
            return "-filter_complex_script"
    except Exception:
        pass
    return "-/filter_complex"


def write_filter_complex_script(filter_graph: str, temp_dir: Path = TEMP_DIR) -> Path:
    """Write a filter_complex graph to a UTF-8 `.filter` script file to avoid Windows 8191-char CLI limits."""
    temp_dir.mkdir(parents=True, exist_ok=True)
    script_path = temp_dir / f"fc_{uuid.uuid4().hex}.filter"
    script_path.write_text(filter_graph, encoding="utf-8")
    return script_path


def run_ffmpeg_cancellable(
    command: Sequence[str],
    *,
    cancel_event: Optional[threading.Event] = None,
    error_context: str = "FFmpeg",
) -> None:
    """Execute FFmpeg subprocess while polling `cancel_event`; terminates cleanly on abort."""
    import time

    proc = subprocess.Popen(
        list(command),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    stderr_chunks: List[bytes] = []

    def _drain_stderr() -> None:
        if proc.stderr is None:
            return
        try:
            while True:
                chunk = proc.stderr.read(4096)
                if not chunk:
                    break
                stderr_chunks.append(chunk)
        except Exception:
            pass

    drain_thread = threading.Thread(target=_drain_stderr, daemon=True)
    drain_thread.start()
    try:
        while proc.poll() is None:
            if cancel_event is not None and cancel_event.is_set():
                proc.terminate()
                try:
                    proc.wait(timeout=2.0)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
                raise RuntimeError(f"{error_context} cancelled by abort request")
            time.sleep(0.08)
        drain_thread.join(timeout=2.0)
    finally:
        if proc.stdout is not None:
            try:
                proc.stdout.close()
            except Exception:
                pass
        if proc.stderr is not None:
            try:
                proc.stderr.close()
            except Exception:
                pass

    if proc.returncode != 0:
        tail = b"".join(stderr_chunks).decode("utf-8", errors="replace").strip()[-2000:]
        raise RuntimeError(f"{error_context} failed (exit {proc.returncode}): {tail}")


def _probe_duration_via_ffmpeg(media_path: Path) -> float:
    try:
        proc = subprocess.run(
            [resolve_ffmpeg_binary(), "-hide_banner", "-i", str(media_path)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=10,
        )
        m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", proc.stderr or "")
        if m:
            return int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
    except Exception:
        pass
    return 0.0


def probe_background_media(media_path: Path) -> Dict[str, Any]:
    """Probe dimensions, FPS, and duration of a background image or video file."""
    ext = media_path.suffix.lower()
    if ext not in VIDEO_BG_EXTENSIONS:
        img = cv2.imread(str(media_path))
        if img is None:
            return {"width": 1080, "height": 1920, "fps": 30.0, "duration": 0.0, "is_video": False}
        h, w = img.shape[:2]
        return {"width": w, "height": h, "fps": 30.0, "duration": 0.0, "is_video": False}

    cap = cv2.VideoCapture(str(media_path))
    if not cap.isOpened():
        return {"width": 1080, "height": 1920, "fps": 30.0, "duration": 0.0, "is_video": True}
    try:
        w = max(1, int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 1080))
        h = max(1, int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 1920))
        fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
        if fps < 1.0 or fps > 240.0:
            fps = 30.0
        frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        dur = (frames / fps) if frames > 0 else 0.0
        if dur <= 0.0:
            dur = _probe_duration_via_ffmpeg(media_path)
        return {"width": w, "height": h, "fps": fps, "duration": dur, "is_video": True}
    finally:
        cap.release()


def resolve_background_clip_source(clip: Any) -> Tuple[Optional[Path], str]:
    """Resolve a TimelineBackgroundClipSpec's media_path or theme_id to `(local_file_path, theme_key)`."""
    theme_key = (getattr(clip, "theme_id", None) or getattr(clip, "theme", None) or "room_teal_slats").strip()
    raw_media = (getattr(clip, "media_path", None) or "").strip() or None
    resolved = resolve_background_media_path(theme_key, media_path=raw_media)
    return resolved, theme_key


def slice_background_intervals(
    clips: Sequence[Any],
    track_visibility: Dict[str, bool],
    seq_fps: int,
    total_duration_sec: float,
) -> List[Dict[str, Any]]:
    """Build non-overlapping chronological timeline intervals over `[0.0, total_duration_sec]`.

    Respects `track_visibility.get(clip.track_id, True)` and `clip.enabled`, deriving seconds
    strictly from integer frames using the authoritative sequence FPS (`startFrame / seq_fps`).
    """
    dur_total = max(0.05, float(total_duration_sec))
    fps = max(1, int(seq_fps))

    active_clips: List[Tuple[float, float, int, Any]] = []
    for idx, clip in enumerate(clips):
        track_id = str(getattr(clip, "track_id", "v2") or "v2")
        if not track_visibility.get(track_id, True):
            continue
        if not bool(getattr(clip, "enabled", True)):
            continue
        start_sec = float(getattr(clip, "startFrame", 0)) / float(fps)
        end_sec = float(getattr(clip, "endFrame", 0)) / float(fps)
        if end_sec <= start_sec or end_sec <= 0.0 or start_sec >= dur_total:
            continue
        c0 = max(0.0, start_sec)
        c1 = min(dur_total, end_sec)
        if c1 - c0 > 1e-4:
            active_clips.append((c0, c1, idx, clip))

    if not active_clips:
        return [{"start_sec": 0.0, "end_sec": dur_total, "duration": dur_total, "clip": None}]

    raw_cuts = [0.0, dur_total]
    for c0, c1, _, _ in active_clips:
        raw_cuts.append(c0)
        raw_cuts.append(c1)
    raw_cuts.sort()

    cuts: List[float] = []
    for pt in raw_cuts:
        if not cuts or (pt - cuts[-1]) > 1e-4:
            cuts.append(pt)
    if cuts[-1] < dur_total - 1e-4:
        cuts.append(dur_total)
    else:
        cuts[-1] = dur_total

    intervals: List[Dict[str, Any]] = []
    for a, b in zip(cuts, cuts[1:]):
        if b - a <= 1e-4:
            continue
        mid = 0.5 * (a + b)
        chosen = None
        for c0, c1, _, clip in active_clips:
            if c0 <= mid <= c1:
                chosen = clip
        if intervals and intervals[-1]["clip"] is chosen:
            intervals[-1]["end_sec"] = b
            intervals[-1]["duration"] = b - intervals[-1]["start_sec"]
        else:
            intervals.append({"start_sec": a, "end_sec": b, "duration": b - a, "clip": chosen})

    return intervals


def _render_rotated_video_slice_cv2(
    media_path: Path,
    out_mp4: Path,
    *,
    seq_w: int,
    seq_h: int,
    seq_fps: int,
    source_start: float,
    duration: float,
    clip: Any,
    fallback_fit_color: str = "#000000",
    cancel_event: Optional[threading.Event] = None,
) -> Path:
    """Render a rotated video background slice frame-by-frame using `normalized_layout.py` affine math."""
    info = probe_background_media(media_path)
    src_fps = float(info["fps"] or 30.0)
    src_dur = float(info["duration"] or 0.0)

    cap = cv2.VideoCapture(str(media_path))
    if not cap.isOpened():
        raise RuntimeError(f"Could not open rotated background video: {media_path}")

    total_out_frames = max(1, int(round(duration * seq_fps)))
    fit_mode = str(getattr(clip, "fit_mode", "fill") or "fill")
    user_scale = float(getattr(clip, "scale", 1.0))
    pan_x = float(getattr(clip, "pan_x", 0.0))
    pan_y = float(getattr(clip, "pan_y", 0.0))
    rotation = float(getattr(clip, "rotation", 0.0))
    blur = float(getattr(clip, "blur", 0.0))
    dim = float(getattr(clip, "dim", 0.0))
    brightness = float(getattr(clip, "brightness", 0.0))
    contrast = float(getattr(clip, "contrast", 0.0))
    fit_color = str(getattr(clip, "fit_color", None) or fallback_fit_color or "#000000")
    crop_top = float(getattr(clip, "crop_top", 0.0))
    crop_bottom = float(getattr(clip, "crop_bottom", 0.0))
    crop_left = float(getattr(clip, "crop_left", 0.0))
    crop_right = float(getattr(clip, "crop_right", 0.0))
    raw_op = float(getattr(clip, "opacity", 1.0))
    opacity = max(0.0, min(1.0, raw_op / 100.0 if raw_op > 1.0 else raw_op))

    cmd = [
        resolve_ffmpeg_binary(),
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "bgr24",
        "-s",
        f"{seq_w}x{seq_h}",
        "-r",
        str(seq_fps),
        "-i",
        "pipe:0",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-crf",
        "14",
        "-pix_fmt",
        "yuv420p",
        str(out_mp4),
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
    assert proc.stdin is not None
    try:
        src_pos = -1
        last_frame: Optional[np.ndarray] = None
        if source_start > 0.05:
            cap.set(cv2.CAP_PROP_POS_MSEC, source_start * 1000.0)
            src_pos = int(round(source_start * src_fps)) - 1

        for out_idx in range(total_out_frames):
            if cancel_event is not None and cancel_event.is_set():
                proc.terminate()
                raise RuntimeError("Rotated background render cancelled")

            t_rel = out_idx / float(seq_fps)
            t_src = source_start + t_rel
            if src_dur > 0.05:
                t_src = t_src % src_dur
            target_idx = int(t_src * src_fps)

            if target_idx < src_pos:
                cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
                src_pos = -1

            while src_pos < target_idx:
                ok, frame = cap.read()
                if not ok or frame is None:
                    cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
                    src_pos = -1
                    ok, frame = cap.read()
                    if not ok or frame is None:
                        break
                    src_pos = 0
                    last_frame = frame
                    break
                src_pos += 1
                last_frame = frame

            if last_frame is None:
                ok, frame = cap.read()
                if ok and frame is not None:
                    last_frame = frame
                    src_pos = 0
                else:
                    last_frame = np.zeros((seq_h, seq_w, 3), dtype=np.uint8)

            processed = apply_background_optics_bgr(
                last_frame,
                target_width=seq_w,
                target_height=seq_h,
                blur=blur,
                dim=dim,
                brightness=brightness,
                contrast=contrast,
                scale=user_scale,
                pan_x=pan_x,
                pan_y=pan_y,
                rotation=rotation,
                fit_mode=fit_mode,
                vignette=0.0,
                fit_color=fit_color,
                crop_top=crop_top,
                crop_bottom=crop_bottom,
                crop_left=crop_left,
                crop_right=crop_right,
            )
            if opacity < 0.995:
                processed = np.clip(processed.astype(np.float32) * opacity, 0, 255).astype(np.uint8)
            proc.stdin.write(processed.tobytes())
    finally:
        cap.release()
        try:
            proc.stdin.close()
        except Exception:
            pass

    stderr_bytes = proc.stderr.read() if proc.stderr else b""
    rc = proc.wait()
    if rc != 0 or not out_mp4.is_file():
        raise RuntimeError(
            f"Rotated background slice encode failed (exit {rc}): {stderr_bytes.decode('utf-8', errors='replace')[-1000:]}"
        )
    return out_mp4


def _render_image_clip_png(
    clip: Any,
    media_path: Optional[Path],
    theme_key: str,
    seq_w: int,
    seq_h: int,
    out_dir: Path,
    fallback_fit_color: str = "#000000",
) -> Path:
    """Render a static image / procedural studio background clip to a temp PNG using normalized_layout math."""
    out_dir.mkdir(parents=True, exist_ok=True)
    raw_op = float(getattr(clip, "opacity", 1.0))
    opacity = max(0.0, min(1.0, raw_op / 100.0 if raw_op > 1.0 else raw_op))
    fit_mode = str(getattr(clip, "fit_mode", "fill") or "fill")
    scale = float(getattr(clip, "scale", 1.0))
    pan_x = float(getattr(clip, "pan_x", 0.0))
    pan_y = float(getattr(clip, "pan_y", 0.0))
    rotation = float(getattr(clip, "rotation", 0.0))
    blur = float(getattr(clip, "blur", 0.0))
    dim = float(getattr(clip, "dim", 0.0))
    brightness = float(getattr(clip, "brightness", 0.0))
    contrast = float(getattr(clip, "contrast", 0.0))
    fit_color = str(getattr(clip, "fit_color", None) or fallback_fit_color or "#000000")
    crop_top = float(getattr(clip, "crop_top", 0.0))
    crop_bottom = float(getattr(clip, "crop_bottom", 0.0))
    crop_left = float(getattr(clip, "crop_left", 0.0))
    crop_right = float(getattr(clip, "crop_right", 0.0))

    if media_path is not None and media_path.is_file() and media_path.suffix.lower() not in VIDEO_BG_EXTENSIONS:
        src_bgr = cv2.imread(str(media_path))
        if src_bgr is not None:
            out_bgr = apply_background_optics_bgr(
                src_bgr,
                target_width=seq_w,
                target_height=seq_h,
                blur=blur,
                dim=dim,
                brightness=brightness,
                contrast=contrast,
                scale=scale,
                pan_x=pan_x,
                pan_y=pan_y,
                rotation=rotation,
                fit_mode=fit_mode,
                vignette=0.0,
                fit_color=fit_color,
                crop_top=crop_top,
                crop_bottom=crop_bottom,
                crop_left=crop_left,
                crop_right=crop_right,
            )
            if opacity < 0.995:
                out_bgr = np.clip(out_bgr.astype(np.float32) * opacity, 0, 255).astype(np.uint8)
            png_path = out_dir / f"bg_img_{uuid.uuid4().hex}.png"
            cv2.imwrite(str(png_path), out_bgr)
            return png_path

    img = build_studio_background(
        theme_key,
        width=seq_w,
        height=seq_h,
        blur=blur,
        dim=dim,
        brightness=brightness,
        contrast=contrast,
        scale=scale,
        pan_x=pan_x,
        pan_y=pan_y,
        rotation=rotation,
        fit_mode=fit_mode,
        vignette=0.0,
        fit_color=fit_color,
        crop_top=crop_top,
        crop_bottom=crop_bottom,
        crop_left=crop_left,
        crop_right=crop_right,
        media_path=str(media_path) if media_path is not None else None,
    )
    if opacity < 0.995:
        arr = np.clip(np.asarray(img, dtype=np.float32) * opacity, 0, 255).astype(np.uint8)
        img = Image.fromarray(arr, mode="RGB")
    png_path = out_dir / f"bg_img_{uuid.uuid4().hex}.png"
    img.save(png_path, format="PNG", compress_level=1)
    return png_path


def build_studio_background_at_time(
    theme: str,
    width: int = 1080,
    height: int = 1920,
    time_sec: float = 0.0,
    media_path: Optional[str] = None,
    **kwargs: Any,
) -> Image.Image:
    """Preview helper that samples video backgrounds at `time_sec` instead of freezing at frame 0."""
    resolved_media = resolve_background_media_path(theme, media_path=media_path)
    if (
        resolved_media is not None
        and resolved_media.is_file()
        and resolved_media.suffix.lower() in VIDEO_BG_EXTENSIONS
        and time_sec > 0.0
    ):
        info = probe_background_media(resolved_media)
        src_dur = float(info["duration"] or 0.0)
        seek_sec = (time_sec % src_dur) if src_dur > 0.05 else time_sec
        cap = cv2.VideoCapture(str(resolved_media))
        if cap.isOpened():
            try:
                cap.set(cv2.CAP_PROP_POS_MSEC, seek_sec * 1000.0)
                ok, frame = cap.read()
                if not ok or frame is None:
                    cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
                    ok, frame = cap.read()
                if ok and frame is not None:
                    processed = apply_background_optics_bgr(
                        frame,
                        target_width=width,
                        target_height=height,
                        **kwargs,
                    )
                    return Image.fromarray(cv2.cvtColor(processed, cv2.COLOR_BGR2RGB), mode="RGB")
            finally:
                cap.release()
    return build_studio_background(
        theme,
        width=width,
        height=height,
        media_path=str(resolved_media) if resolved_media is not None else media_path,
        **kwargs,
    )


def render_background_timeline_video(
    *,
    clips: Sequence[Any],
    track_visibility: Dict[str, bool],
    seq_w: int,
    seq_h: int,
    seq_fps: int,
    total_duration_sec: float,
    output_path: Path,
    fallback_theme: Optional[str] = None,
    fallback_optics: Optional[Dict[str, Any]] = None,
    cancel_event: Optional[threading.Event] = None,
) -> Path:
    """Render chronological V2 background intervals into a continuous motion MP4 using native FFmpeg.

    - Uses FFmpeg `trim`, `setpts=PTS-STARTPTS`, `fps=fps={seq_fps}`, `crop`, `scale`, `gblur=sigma=22`,
      `colorchannelmixer`, `overlay`, and `concat` written to a `.filter` script file.
    - Delegates geometry to `normalized_layout.compute_background_layout` (1:1 parity with frontend).
    - Guarantees cleanup of temporary `.filter` script, temp PNGs, and rotated slice artifacts.
    """
    TEMP_DIR.mkdir(parents=True, exist_ok=True)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    w = max(2, int(seq_w) & ~1)
    h = max(2, int(seq_h) & ~1)
    fps = max(1, int(seq_fps))
    dur_total = max(0.05, float(total_duration_sec))

    intervals = slice_background_intervals(clips, track_visibility, fps, dur_total)
    temp_artifacts: List[Path] = []
    filter_script_path: Optional[Path] = None

    try:
        ffmpeg_inputs: List[str] = []
        filter_parts: List[str] = []
        inp_idx = 0

        for idx, iv in enumerate(intervals):
            dur = max(0.02, float(iv["duration"]))
            t0 = float(iv["start_sec"])
            clip = iv["clip"]

            if clip is None:
                opts = dict(fallback_optics or {})
                fb_fit_color = str(opts.get("fit_color") or "#0A0C12")
                if fallback_theme and fallback_theme != "none" and track_visibility.get("v2", True):
                    fb_media_arg = opts.get("media_path")
                    fb_media = resolve_background_media_path(fallback_theme, media_path=fb_media_arg)
                    if fb_media is not None and fb_media.suffix.lower() in VIDEO_BG_EXTENSIONS:
                        # Video studio_theme or uploaded fallback video -> stream full motion across gap!
                        clip = type(
                            "_FallbackVideoBg",
                            (),
                            {
                                "theme_id": fallback_theme,
                                "media_path": str(fb_media),
                                "startFrame": 0,
                                "endFrame": int(math.ceil(dur_total * fps)),
                                "sourceIn": 0.0,
                                "sourceOut": 0.0,
                                "fit_mode": opts.get("fit_mode", "fill"),
                                "fit_color": fb_fit_color,
                                "scale": opts.get("scale", 1.0),
                                "pan_x": opts.get("pan_x", 0.0),
                                "pan_y": opts.get("pan_y", 0.0),
                                "rotation": opts.get("rotation", 0.0),
                                "opacity": 1.0,
                                "blur": opts.get("blur", 0.0),
                                "dim": opts.get("dim", 0.0),
                                "brightness": opts.get("brightness", 0.0),
                                "contrast": opts.get("contrast", 0.0),
                                "crop_top": opts.get("crop_top", 0.0),
                                "crop_bottom": opts.get("crop_bottom", 0.0),
                                "crop_left": opts.get("crop_left", 0.0),
                                "crop_right": opts.get("crop_right", 0.0),
                            },
                        )()
                    else:
                        fb_png = save_studio_background_png(fallback_theme, width=w, height=h, **opts)
                        ffmpeg_inputs += ["-loop", "1", "-t", f"{dur:.6f}", "-framerate", str(fps), "-i", str(fb_png)]
                        filter_parts.append(
                            f"[{inp_idx}:v]fps=fps={fps},scale={w}:{h}:flags=lanczos,setsar=1,"
                            f"trim=duration={dur:.6f},setpts=PTS-STARTPTS,format=yuv420p[seg_{idx}]"
                        )
                        inp_idx += 1
                        continue
                else:
                    gap_hex = "#000000" if not track_visibility.get("v2", True) else fb_fit_color
                    ff_gap_color = _to_ffmpeg_color(gap_hex, "#0A0C12")
                    filter_parts.append(
                        f"color=c={ff_gap_color}:s={w}x{h}:r={fps}:d={dur:.6f},setsar=1,format=yuv420p[seg_{idx}]"
                    )
                    continue

            media_path, theme_key = resolve_background_clip_source(clip)
            is_video = (
                media_path is not None
                and media_path.is_file()
                and media_path.suffix.lower() in VIDEO_BG_EXTENSIONS
            )

            if is_video and media_path is not None:
                info = probe_background_media(media_path)
                src_w = int(info["width"])
                src_h = int(info["height"])
                src_dur = float(info["duration"] or 0.0)

                clip_start_sec = float(getattr(clip, "startFrame", 0)) / float(fps)
                clip_rel_offset = max(0.0, t0 - clip_start_sec)
                base_in = max(0.0, float(getattr(clip, "sourceIn", 0.0)))
                base_out = float(getattr(clip, "sourceOut", 0.0))
                if base_out > base_in:
                    sub_span = base_out - base_in
                    source_in = base_in + (clip_rel_offset % sub_span) if dur > sub_span else base_in + clip_rel_offset
                else:
                    source_in = base_in + clip_rel_offset

                rot_deg = float(getattr(clip, "rotation", 0.0))
                if abs(rot_deg) > 1e-4:
                    rot_slice = TEMP_DIR / f"bg_rot_{uuid.uuid4().hex}.mp4"
                    temp_artifacts.append(rot_slice)
                    _render_rotated_video_slice_cv2(
                        media_path,
                        rot_slice,
                        seq_w=w,
                        seq_h=h,
                        seq_fps=fps,
                        source_start=source_in,
                        duration=dur,
                        clip=clip,
                        fallback_fit_color=str((fallback_optics or {}).get("fit_color", "#000000")),
                        cancel_event=cancel_event,
                    )
                    ffmpeg_inputs += ["-i", str(rot_slice)]
                    filter_parts.append(
                        f"[{inp_idx}:v]fps=fps={fps},trim=duration={dur:.6f},setpts=PTS-STARTPTS,"
                        f"setsar=1,format=yuv420p[seg_{idx}]"
                    )
                    inp_idx += 1
                    continue

                layout = compute_background_layout(
                    src_w=src_w,
                    src_h=src_h,
                    seq_w=w,
                    seq_h=h,
                    fit_mode=str(getattr(clip, "fit_mode", "fill")),
                    user_scale=float(getattr(clip, "scale", 1.0)),
                    pan_x=float(getattr(clip, "pan_x", 0.0)),
                    pan_y=float(getattr(clip, "pan_y", 0.0)),
                    rotation_deg=0.0,
                    crop_top=float(getattr(clip, "crop_top", 0.0)),
                    crop_bottom=float(getattr(clip, "crop_bottom", 0.0)),
                    crop_left=float(getattr(clip, "crop_left", 0.0)),
                    crop_right=float(getattr(clip, "crop_right", 0.0)),
                )

                eff_in = (source_in % src_dur) if (src_dur > 0.05 and source_in >= src_dur) else source_in
                needs_loop = src_dur <= 0.05 or (eff_in + dur > src_dur + 0.02)
                if needs_loop:
                    ffmpeg_inputs += ["-stream_loop", "-1", "-i", str(media_path)]
                else:
                    ffmpeg_inputs += ["-i", str(media_path)]
                src_chain = (
                    f"[{inp_idx}:v]trim=start={eff_in:.6f}:duration={dur:.6f},"
                    f"setpts=PTS-STARTPTS,fps=fps={fps}"
                )
                inp_idx += 1

                cr = layout["crop_rect"]
                if cr["x"] > 0 or cr["y"] > 0 or cr["width"] < src_w or cr["height"] < src_h:
                    src_chain += f",crop={int(cr['width'])}:{int(cr['height'])}:{int(cr['x'])}:{int(cr['y'])}"

                dim_val = float(getattr(clip, "dim", 0.0))
                exp_factor = max(0.12, min(1.8, 1.0 + dim_val / 100.0))
                if abs(exp_factor - 1.0) > 0.005:
                    src_chain += f",colorchannelmixer=rr={exp_factor:.4f}:gg={exp_factor:.4f}:bb={exp_factor:.4f}"

                br_val = float(getattr(clip, "brightness", 0.0))
                co_val = float(getattr(clip, "contrast", 0.0))
                if abs(br_val) > 0.2 or abs(co_val) > 0.2:
                    eq_br = max(-1.0, min(1.0, (br_val * 1.6) / 255.0))
                    eq_co = max(0.3, min(2.0, 1.0 + co_val / 100.0))
                    src_chain += f",eq=brightness={eq_br:.4f}:contrast={eq_co:.4f}"

                blur_val = float(getattr(clip, "blur", 0.0))
                if blur_val > 0.1:
                    src_chain += f",gblur=sigma={blur_val:.2f}"

                raw_op = float(getattr(clip, "opacity", 1.0))
                op = max(0.0, min(1.0, raw_op / 100.0 if raw_op > 1.0 else raw_op))
                alpha_tail = f",format=rgba,colorchannelmixer=aa={op:.4f}" if op < 0.995 else ""

                clip_fit_hex = getattr(clip, "fit_color", None) or (fallback_optics or {}).get("fit_color", "#0A0C12")
                ff_base_color = _to_ffmpeg_color(clip_fit_hex, "#0A0C12")
                filter_parts.append(f"color=c={ff_base_color}:s={w}x{h}:r={fps}:d={dur:.6f}[bgbase_{idx}]")
                fw = max(2, int(layout["fitted_w"]))
                fh = max(2, int(layout["fitted_h"]))
                px = int(layout["pos_x"])
                py = int(layout["pos_y"])

                blur_layer = layout.get("blur_layer")
                if layout["fit_mode"] == "fit_blur" and blur_layer is not None:
                    bw = max(2, int(blur_layer["fitted_w"]))
                    bh = max(2, int(blur_layer["fitted_h"]))
                    bpx = int(blur_layer["pos_x"])
                    bpy = int(blur_layer["pos_y"])
                    filter_parts.append(f"{src_chain}[vpre_{idx}]")
                    filter_parts.append(f"[vpre_{idx}]split[fgsrc_{idx}][bgsrc_{idx}]")
                    filter_parts.append(
                        f"[bgsrc_{idx}]scale={bw}:{bh}:flags=lanczos,gblur=sigma={FIT_BLUR_SIGMA:.1f}{alpha_tail}[bgblur_{idx}]"
                    )
                    filter_parts.append(
                        f"[bgbase_{idx}][bgblur_{idx}]overlay=x={bpx}:y={bpy}:eof_action=repeat,"
                        f"trim=duration={dur:.6f},setpts=PTS-STARTPTS[bd_{idx}]"
                    )
                    filter_parts.append(f"[fgsrc_{idx}]scale={fw}:{fh}:flags=lanczos{alpha_tail}[fgfit_{idx}]")
                    filter_parts.append(
                        f"[bd_{idx}][fgfit_{idx}]overlay=x={px}:y={py}:eof_action=repeat,"
                        f"trim=duration={dur:.6f},setpts=PTS-STARTPTS,setsar=1,format=yuv420p[seg_{idx}]"
                    )
                else:
                    filter_parts.append(f"{src_chain}{alpha_tail}[vpre_{idx}]")
                    filter_parts.append(f"[vpre_{idx}]scale={fw}:{fh}:flags=lanczos[fgfit_{idx}]")
                    filter_parts.append(
                        f"[bgbase_{idx}][fgfit_{idx}]overlay=x={px}:y={py}:eof_action=repeat,"
                        f"trim=duration={dur:.6f},setpts=PTS-STARTPTS,setsar=1,format=yuv420p[seg_{idx}]"
                    )
            else:
                img_png = _render_image_clip_png(
                    clip,
                    media_path,
                    theme_key,
                    w,
                    h,
                    TEMP_DIR,
                    fallback_fit_color=str((fallback_optics or {}).get("fit_color", "#000000")),
                )
                temp_artifacts.append(img_png)
                ffmpeg_inputs += ["-loop", "1", "-t", f"{dur:.6f}", "-framerate", str(fps), "-i", str(img_png)]
                filter_parts.append(
                    f"[{inp_idx}:v]fps=fps={fps},scale={w}:{h}:flags=lanczos,setsar=1,"
                    f"trim=duration={dur:.6f},setpts=PTS-STARTPTS,format=yuv420p[seg_{idx}]"
                )
                inp_idx += 1

        if len(intervals) == 1:
            filter_parts.append("[seg_0]fps=fps={fps},format=yuv420p[bgout]".format(fps=fps))
        else:
            concat_refs = "".join(f"[seg_{i}]" for i in range(len(intervals)))
            filter_parts.append(f"{concat_refs}concat=n={len(intervals)}:v=1:a=0,fps=fps={fps},format=yuv420p[bgout]")

        filter_graph = ";".join(filter_parts)
        filter_script_path = write_filter_complex_script(filter_graph, TEMP_DIR)
        script_flag = resolve_filter_script_flag()

        command = [
            resolve_ffmpeg_binary(),
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            *ffmpeg_inputs,
            script_flag,
            str(filter_script_path),
            "-map",
            "[bgout]",
            "-r",
            str(fps),
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "14",
            "-pix_fmt",
            "yuv420p",
            str(output_path),
        ]
        run_ffmpeg_cancellable(
            command,
            cancel_event=cancel_event,
            error_context="Background track render",
        )
        return output_path
    finally:
        if filter_script_path is not None:
            filter_script_path.unlink(missing_ok=True)
        for p in temp_artifacts:
            p.unlink(missing_ok=True)
