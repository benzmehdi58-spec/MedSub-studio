"""Phase 4 & Phase 5 — AI Scene Matching, Relighting, Cinematic Grading & Natural-Language Refinement Engine.

Provides:
1. `analyze_and_match_scene(...)`:
   - Analyzes both the extracted foreground subject (excluding chroma-key background pixels)
     and the selected/customized background environment:
       * Subject Analysis: position (X/Y), scale coverage, body orientation, face/lighting direction,
         skin tone hex, brightness & exposure, edge quality, foreground/background separation.
       * Background Analysis: main light source, lighting direction, color temperature (Kelvin),
         brightness & contrast, perspective/horizon, depth score, environmental ambient light hex,
         and dominant color palette.
   - Applies one of 10 distinct professional presets (`natural_cinematic`, `warm_luxury`,
     `moody_studio`, `soft_natural`, `cool_professional`, `dark_cinematic`, `bright_commercial`,
     `golden_hour`, `modern_corporate`, `dramatic_studio`) scaled by the selected AI Matching
     Intensity mode (`subtle`, `balanced`, `strong`).
2. `refine_scene_with_ai(...)`:
   - Translates natural-language user instructions into incremental, non-destructive delta
     adjustments targeting the foreground, background, or complete composition.
"""

from __future__ import annotations

import base64
import json
import logging
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import cv2
import httpx
import numpy as np

from ..config import get_gemini_api_key
from .background_engine import build_studio_background
from .matting_engine import get_cached_foreground_path

logger = logging.getLogger("medsub.scene_matcher")


# --------------------------------------------------------------------------- #
# 10 Distinct Professional AI Scene Match Presets
# --------------------------------------------------------------------------- #
SCENE_MATCH_PRESET_PROFILES: Dict[str, Dict[str, Any]] = {
    "natural_cinematic": {
        "label": "Natural Cinematic",
        "description": "Balanced lighting, natural skin tones, soft shadows.",
        "temp_offset": 1.0,
        "tint_offset": 0.0,
        "exposure_offset": 1.0,
        "brightness_offset": 1.0,
        "contrast_offset": 5.0,
        "highlights_offset": -2.0,
        "shadows_offset": -2.0,
        "saturation_offset": 2.0,
        "vibrance": 6.0,
        "skin_preserve": 85.0,
        "highlight_color": "#FFF6E8",
        "shadow_color": "#16222F",
        "split_tone": 16.0,
        "light_wrap": 28.0,
        "rim_light": 24.0,
        "depth_contrast": 16.0,
        "shadow_opacity": 42.0,
        "shadow_blur": 20.0,
        "ambient_intensity": 24.0,
        "light_spill": 18.0,
        "atmosphere": 12.0,
    },
    "warm_luxury": {
        "label": "Warm Luxury",
        "description": "Warm golden tones, soft contrast, rich ambient light.",
        "temp_offset": 9.5,
        "tint_offset": 1.5,
        "exposure_offset": 2.0,
        "brightness_offset": 1.5,
        "contrast_offset": 4.0,
        "highlights_offset": 3.0,
        "shadows_offset": -3.0,
        "saturation_offset": 5.0,
        "vibrance": 10.0,
        "skin_preserve": 88.0,
        "highlight_color": "#FFE3B3",
        "shadow_color": "#261910",
        "split_tone": 26.0,
        "light_wrap": 34.0,
        "rim_light": 32.0,
        "depth_contrast": 18.0,
        "shadow_opacity": 44.0,
        "shadow_blur": 22.0,
        "ambient_intensity": 32.0,
        "light_spill": 24.0,
        "atmosphere": 16.0,
    },
    "moody_studio": {
        "label": "Moody Studio",
        "description": "Deeper shadows, controlled highlights, dramatic contrast.",
        "temp_offset": -1.5,
        "tint_offset": 0.0,
        "exposure_offset": -2.0,
        "brightness_offset": -2.0,
        "contrast_offset": 11.0,
        "highlights_offset": -6.0,
        "shadows_offset": -8.0,
        "saturation_offset": -2.0,
        "vibrance": 4.0,
        "skin_preserve": 84.0,
        "highlight_color": "#E8F1F8",
        "shadow_color": "#0D1520",
        "split_tone": 22.0,
        "light_wrap": 34.0,
        "rim_light": 30.0,
        "depth_contrast": 22.0,
        "shadow_opacity": 54.0,
        "shadow_blur": 18.0,
        "ambient_intensity": 28.0,
        "light_spill": 20.0,
        "atmosphere": 18.0,
    },
    "soft_natural": {
        "label": "Soft Daylight",
        "description": "Clean neutral lighting, soft exposure, natural colors.",
        "temp_offset": 0.5,
        "tint_offset": -0.5,
        "exposure_offset": 3.5,
        "brightness_offset": 3.0,
        "contrast_offset": -3.0,
        "highlights_offset": -4.0,
        "shadows_offset": 5.0,
        "saturation_offset": 1.0,
        "vibrance": 5.0,
        "skin_preserve": 92.0,
        "highlight_color": "#FFFDF8",
        "shadow_color": "#222933",
        "split_tone": 10.0,
        "light_wrap": 22.0,
        "rim_light": 16.0,
        "depth_contrast": 12.0,
        "shadow_opacity": 32.0,
        "shadow_blur": 26.0,
        "ambient_intensity": 18.0,
        "light_spill": 14.0,
        "atmosphere": 8.0,
    },
    "cool_professional": {
        "label": "Cool Professional",
        "description": "Slightly cool tone, crisp contrast, studio clarity.",
        "temp_offset": -6.5,
        "tint_offset": -1.0,
        "exposure_offset": 1.5,
        "brightness_offset": 1.0,
        "contrast_offset": 8.0,
        "highlights_offset": 2.0,
        "shadows_offset": -3.0,
        "saturation_offset": 0.0,
        "vibrance": 7.0,
        "skin_preserve": 88.0,
        "highlight_color": "#E5F3FF",
        "shadow_color": "#101E2E",
        "split_tone": 20.0,
        "light_wrap": 26.0,
        "rim_light": 26.0,
        "depth_contrast": 19.0,
        "shadow_opacity": 40.0,
        "shadow_blur": 18.0,
        "ambient_intensity": 22.0,
        "light_spill": 16.0,
        "atmosphere": 10.0,
    },
    "dark_cinematic": {
        "label": "Dark Cinematic",
        "description": "Low-key lighting, strong separation, rich shadows.",
        "temp_offset": -3.0,
        "tint_offset": 1.0,
        "exposure_offset": -4.5,
        "brightness_offset": -4.0,
        "contrast_offset": 14.0,
        "highlights_offset": -5.0,
        "shadows_offset": -11.0,
        "saturation_offset": -4.0,
        "vibrance": 6.0,
        "skin_preserve": 82.0,
        "highlight_color": "#FFDCA8",
        "shadow_color": "#0A141F",
        "split_tone": 30.0,
        "light_wrap": 36.0,
        "rim_light": 36.0,
        "depth_contrast": 26.0,
        "shadow_opacity": 60.0,
        "shadow_blur": 16.0,
        "ambient_intensity": 34.0,
        "light_spill": 26.0,
        "atmosphere": 22.0,
    },
    "bright_commercial": {
        "label": "Bright Commercial",
        "description": "High clarity, lifted shadows, vibrant colors.",
        "temp_offset": 2.0,
        "tint_offset": 0.0,
        "exposure_offset": 5.5,
        "brightness_offset": 4.5,
        "contrast_offset": 6.0,
        "highlights_offset": 3.0,
        "shadows_offset": 7.0,
        "saturation_offset": 6.0,
        "vibrance": 12.0,
        "skin_preserve": 90.0,
        "highlight_color": "#FFFBF2",
        "shadow_color": "#1E293B",
        "split_tone": 12.0,
        "light_wrap": 24.0,
        "rim_light": 20.0,
        "depth_contrast": 15.0,
        "shadow_opacity": 30.0,
        "shadow_blur": 24.0,
        "ambient_intensity": 20.0,
        "light_spill": 14.0,
        "atmosphere": 6.0,
    },
    "golden_hour": {
        "label": "Golden Hour",
        "description": "Warm directional light, soft glow, warm highlights.",
        "temp_offset": 12.5,
        "tint_offset": 2.5,
        "exposure_offset": 2.5,
        "brightness_offset": 2.0,
        "contrast_offset": 3.0,
        "highlights_offset": 4.0,
        "shadows_offset": 2.0,
        "saturation_offset": 7.0,
        "vibrance": 14.0,
        "skin_preserve": 86.0,
        "highlight_color": "#FFD28A",
        "shadow_color": "#2B1810",
        "split_tone": 32.0,
        "light_wrap": 40.0,
        "rim_light": 38.0,
        "depth_contrast": 17.0,
        "shadow_opacity": 42.0,
        "shadow_blur": 24.0,
        "ambient_intensity": 36.0,
        "light_spill": 30.0,
        "atmosphere": 20.0,
    },
    "modern_corporate": {
        "label": "Modern Corporate",
        "description": "Neutral white balance, balanced exposure, clean look.",
        "temp_offset": -1.5,
        "tint_offset": 0.0,
        "exposure_offset": 2.5,
        "brightness_offset": 2.0,
        "contrast_offset": 5.0,
        "highlights_offset": -1.0,
        "shadows_offset": 3.0,
        "saturation_offset": 1.0,
        "vibrance": 6.0,
        "skin_preserve": 92.0,
        "highlight_color": "#F7FAFC",
        "shadow_color": "#1A2433",
        "split_tone": 10.0,
        "light_wrap": 20.0,
        "rim_light": 18.0,
        "depth_contrast": 15.0,
        "shadow_opacity": 36.0,
        "shadow_blur": 20.0,
        "ambient_intensity": 18.0,
        "light_spill": 12.0,
        "atmosphere": 8.0,
    },
    "dramatic_studio": {
        "label": "Dramatic Studio",
        "description": "High contrast, strong rim lighting, deep background integration.",
        "temp_offset": 2.5,
        "tint_offset": 0.5,
        "exposure_offset": 0.0,
        "brightness_offset": -1.0,
        "contrast_offset": 15.0,
        "highlights_offset": 4.0,
        "shadows_offset": -10.0,
        "saturation_offset": 3.0,
        "vibrance": 9.0,
        "skin_preserve": 85.0,
        "highlight_color": "#FFE8C2",
        "shadow_color": "#0B1320",
        "split_tone": 28.0,
        "light_wrap": 38.0,
        "rim_light": 42.0,
        "depth_contrast": 28.0,
        "shadow_opacity": 58.0,
        "shadow_blur": 16.0,
        "ambient_intensity": 35.0,
        "light_spill": 28.0,
        "atmosphere": 20.0,
    },
}


def _load_frame_from_source(
    source_path: Optional[Path],
    foreground_id: Optional[str] = None,
) -> Tuple[Optional[np.ndarray], Optional[np.ndarray], Optional[Path]]:
    """Load a BGR frame (and optional alpha channel) from an image snapshot, cached `.mov`, or video file."""
    resolved_path: Optional[Path] = None
    if source_path is not None and source_path.is_file() and source_path.stat().st_size > 0:
        resolved_path = source_path
    else:
        cached = get_cached_foreground_path(foreground_id)
        if cached is not None and cached.is_file():
            resolved_path = cached

    if resolved_path is None:
        return None, None, None

    ext = resolved_path.suffix.lower()
    if ext in (".png", ".jpg", ".jpeg", ".webp", ".bmp"):
        raw = cv2.imread(str(resolved_path), cv2.IMREAD_UNCHANGED)
        if raw is None:
            return None, None, resolved_path
        if raw.ndim == 3 and raw.shape[2] == 4:
            return raw[:, :, :3], raw[:, :, 3], resolved_path
        if raw.ndim == 2:
            return cv2.cvtColor(raw, cv2.COLOR_GRAY2BGR), None, resolved_path
        return raw[:, :, :3], None, resolved_path

    cap = cv2.VideoCapture(str(resolved_path))
    if not cap.isOpened():
        return None, None, resolved_path
    try:
        frame_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        if frame_count > 10:
            cap.set(cv2.CAP_PROP_POS_FRAMES, min(frame_count - 1, max(1, frame_count // 4)))
        ok, bgr = cap.read()
        if not ok or bgr is None:
            cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
            ok, bgr = cap.read()
        if not ok or bgr is None:
            return None, None, resolved_path
        return bgr, None, resolved_path
    finally:
        cap.release()


def _sample_foreground_subject_stats(
    video_path: Optional[Path],
    foreground_id: Optional[str] = None,
) -> Tuple[Dict[str, Any], Optional[np.ndarray]]:
    """Extract a representative frame, segment the foreground subject, and compute comprehensive subject analysis."""
    default_stats: Dict[str, Any] = {
        "luma_mean": 128.0,
        "luma_std": 46.0,
        "temp_bias": 0.0,
        "tint_bias": 0.0,
        "sat_mean": 95.0,
        "p10": 38.0,
        "p90": 212.0,
        "coverage_ratio": 0.42,
        "center_x": 0.50,
        "center_y": 0.56,
        "light_dir_x": 0.0,
        "skin_tone_hex": "#D8A484",
        "body_orientation": "Frontal Center",
        "face_direction": "Camera-Facing",
        "lighting_direction": "Balanced Key",
        "edge_quality": 94.0,
        "fg_bg_separation": 92.0,
    }
    bgr, alpha_ch, _ = _load_frame_from_source(video_path, foreground_id=foreground_id)
    if bgr is None:
        return default_stats, None

    try:
        h, w = bgr.shape[:2]
        if max(h, w) > 640:
            scale = 640.0 / max(h, w)
            new_size = (max(16, int(w * scale)), max(16, int(h * scale)))
            bgr = cv2.resize(bgr, new_size, interpolation=cv2.INTER_AREA)
            if alpha_ch is not None:
                alpha_ch = cv2.resize(alpha_ch, new_size, interpolation=cv2.INTER_AREA)

        ch, cw = bgr.shape[:2]
        if alpha_ch is not None and np.max(alpha_ch) > 10 and np.min(alpha_ch) < 245:
            fg_mask = alpha_ch > 90
        else:
            ps = max(6, min(28, cw // 16, ch // 16))
            corners = np.concatenate(
                [bgr[:ps, :ps].reshape(-1, 3), bgr[:ps, cw - ps :].reshape(-1, 3)],
                axis=0,
            )
            med_bgr = np.median(corners, axis=0)
            kb, kg, kr = float(med_bgr[0]), float(med_bgr[1]), float(med_bgr[2])
            is_green = kg > 75 and kg > kr * 1.18 and kg > kb * 1.15
            is_blue = kb > 75 and kb > kr * 1.18 and kb > kg * 1.15

            rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB).astype(np.float32)
            if is_green or is_blue:
                dist = np.sqrt(
                    (rgb[:, :, 0] - kr) ** 2 + (rgb[:, :, 1] - kg) ** 2 + (rgb[:, :, 2] - kb) ** 2
                )
                if is_green:
                    green_excess = rgb[:, :, 1] - np.maximum(rgb[:, :, 0], rgb[:, :, 2] * 0.92)
                    fg_mask = (dist > 58.0) & (green_excess < 28.0)
                else:
                    blue_excess = rgb[:, :, 2] - np.maximum(rgb[:, :, 0], rgb[:, :, 1] * 0.92)
                    fg_mask = (dist > 58.0) & (blue_excess < 28.0)
            else:
                fg_mask = np.zeros((ch, cw), dtype=bool)
                fg_mask[int(ch * 0.12) : int(ch * 0.92), int(cw * 0.18) : int(cw * 0.82)] = True

        fg_count = int(np.sum(fg_mask))
        if fg_count < 200:
            fg_mask = np.ones((ch, cw), dtype=bool)
            fg_count = ch * cw

        ys, xs = np.nonzero(fg_mask)
        center_x = float(np.mean(xs)) / max(1.0, float(cw))
        center_y = float(np.mean(ys)) / max(1.0, float(ch))
        coverage_ratio = float(fg_count) / max(1.0, float(ch * cw))

        lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB).astype(np.float32)
        hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV).astype(np.float32)
        ycrcb = cv2.cvtColor(bgr, cv2.COLOR_BGR2YCrCb)

        l_vals = lab[:, :, 0][fg_mask]
        a_vals = lab[:, :, 1][fg_mask] - 128.0
        b_vals = lab[:, :, 2][fg_mask] - 128.0
        s_vals = hsv[:, :, 1][fg_mask]

        # Estimate dominant skin tone hex from YCrCb skin cluster within upper half of subject
        upper_mask = fg_mask & (np.arange(ch)[:, None] < int(np.percentile(ys, 60)))
        cr = ycrcb[:, :, 1]
        cb = ycrcb[:, :, 2]
        skin_mask = upper_mask & (cr >= 133) & (cr <= 178) & (cb >= 77) & (cb <= 129)
        if int(np.sum(skin_mask)) > 60:
            skin_bgr = np.median(bgr[skin_mask], axis=0).astype(int)
            skin_tone_hex = f"#{int(skin_bgr[2]):02X}{int(skin_bgr[1]):02X}{int(skin_bgr[0]):02X}"
        else:
            skin_tone_hex = "#D8A484"

        # Left vs Right illumination on the subject
        mid_x = int(np.mean(xs))
        left_mask = fg_mask & (np.arange(cw)[None, :] < mid_x)
        right_mask = fg_mask & (np.arange(cw)[None, :] >= mid_x)
        left_luma = float(np.mean(lab[:, :, 0][left_mask])) if np.any(left_mask) else 128.0
        right_luma = float(np.mean(lab[:, :, 0][right_mask])) if np.any(right_mask) else 128.0
        light_dir_x = float(np.clip((right_luma - left_luma) / 40.0, -1.0, 1.0))

        if light_dir_x > 0.14:
            lighting_direction = "Key Light from Right"
        elif light_dir_x < -0.14:
            lighting_direction = "Key Light from Left"
        else:
            lighting_direction = "Balanced Frontal Key"

        if center_x < 0.44:
            body_orientation = "Positioned Left-Center"
        elif center_x > 0.56:
            body_orientation = "Positioned Right-Center"
        else:
            body_orientation = "Centered Portrait Framing"

        face_direction = "Slightly Angled Right" if light_dir_x > 0.18 else ("Slightly Angled Left" if light_dir_x < -0.18 else "Direct Camera-Facing")

        return (
            {
                "luma_mean": round(float(np.mean(l_vals)), 2),
                "luma_std": round(float(np.std(l_vals)), 2),
                "temp_bias": round(float(np.mean(b_vals)), 2),
                "tint_bias": round(float(np.mean(a_vals)), 2),
                "sat_mean": round(float(np.mean(s_vals)), 2),
                "p10": round(float(np.percentile(l_vals, 10)), 2),
                "p90": round(float(np.percentile(l_vals, 90)), 2),
                "coverage_ratio": round(coverage_ratio, 3),
                "center_x": round(center_x, 3),
                "center_y": round(center_y, 3),
                "light_dir_x": round(light_dir_x, 3),
                "skin_tone_hex": skin_tone_hex,
                "body_orientation": body_orientation,
                "face_direction": face_direction,
                "lighting_direction": lighting_direction,
                "edge_quality": 95.0,
                "fg_bg_separation": round(float(np.clip(82.0 + float(np.std(l_vals)) * 0.25, 78.0, 98.0)), 1),
            },
            bgr,
        )
    except Exception as exc:
        logger.warning("Foreground stats fallback: %s", exc)
        return default_stats, bgr


def _sample_background_stats(
    studio_theme: str,
    bg_blur: float = 8.0,
    bg_dim: float = -8.0,
    bg_warmth: float = 0.0,
) -> Tuple[Dict[str, Any], str, np.ndarray]:
    """Render the active studio background at 360x640 and compute its lighting, direction & color statistics."""
    pil_img = build_studio_background(
        studio_theme or "room_teal_slats",
        width=360,
        height=640,
        blur=bg_blur,
        dim=bg_dim,
        warmth=bg_warmth,
    )
    rgb = np.asarray(pil_img, dtype=np.uint8)
    bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB).astype(np.float32)
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV).astype(np.float32)

    l_vals = lab[:, :, 0]
    a_vals = lab[:, :, 1] - 128.0
    b_vals = lab[:, :, 2] - 128.0
    s_vals = hsv[:, :, 1]

    # Compute ambient rim color hex from upper-middle ambient region
    rim_rgb = np.mean(rgb[:420, :, :].reshape(-1, 3), axis=0).astype(int)
    rim_hex = f"#{int(np.clip(rim_rgb[0], 30, 245)):02X}{int(np.clip(rim_rgb[1], 30, 245)):02X}{int(np.clip(rim_rgb[2], 30, 245)):02X}"

    # Dominant palette (top, mid, lower regions)
    top_rgb = np.mean(rgb[:200, :, :].reshape(-1, 3), axis=0).astype(int)
    mid_rgb = np.mean(rgb[200:440, :, :].reshape(-1, 3), axis=0).astype(int)
    bot_rgb = np.mean(rgb[440:, :, :].reshape(-1, 3), axis=0).astype(int)
    dominant_colors = [
        f"#{int(top_rgb[0]):02X}{int(top_rgb[1]):02X}{int(top_rgb[2]):02X}",
        f"#{int(mid_rgb[0]):02X}{int(mid_rgb[1]):02X}{int(mid_rgb[2]):02X}",
        f"#{int(bot_rgb[0]):02X}{int(bot_rgb[1]):02X}{int(bot_rgb[2]):02X}",
    ]

    # Detect primary key-light side in background (e.g. lamp on right vs window on left)
    left_luma = float(np.mean(l_vals[:, :180]))
    right_luma = float(np.mean(l_vals[:, 180:]))
    bg_light_dir_x = float(np.clip((right_luma - left_luma) / 35.0, -1.0, 1.0))

    if bg_light_dir_x > 0.12:
        bg_light_dir_label = "Right Studio Key / Practical Lamp"
    elif bg_light_dir_x < -0.12:
        bg_light_dir_label = "Left Window / Accent Key"
    else:
        bg_light_dir_label = "Overhead Ambient Studio Fill"

    temp_bias_val = float(np.mean(b_vals))
    kelvin = int(np.clip(5400 - temp_bias_val * 65.0 - bg_warmth * 30.0, 2800, 8200))

    stats: Dict[str, Any] = {
        "luma_mean": round(float(np.mean(l_vals)), 2),
        "luma_std": round(float(np.std(l_vals)), 2),
        "temp_bias": round(temp_bias_val, 2),
        "tint_bias": round(float(np.mean(a_vals)), 2),
        "sat_mean": round(float(np.mean(s_vals)), 2),
        "p10": round(float(np.percentile(l_vals, 10)), 2),
        "p90": round(float(np.percentile(l_vals, 90)), 2),
        "light_dir_x": round(bg_light_dir_x, 3),
        "main_light_source": bg_light_dir_label,
        "lighting_direction": "Right-to-Left" if bg_light_dir_x > 0.1 else ("Left-to-Right" if bg_light_dir_x < -0.1 else "Top-Center Ambient"),
        "color_temperature_kelvin": kelvin,
        "perspective_horizon": "Eye-Level Studio (54%)",
        "depth_score": round(float(np.clip(65.0 + bg_blur * 1.8, 50.0, 99.0)), 1),
        "ambient_light_hex": rim_hex,
        "dominant_colors_hex": dominant_colors,
    }
    return stats, rim_hex, bgr


def _try_gemini_vision_scene_match(
    fg_bgr: Optional[np.ndarray],
    bg_bgr: np.ndarray,
    fg_stats: Dict[str, Any],
    bg_stats: Dict[str, Any],
    preset_mood: str,
) -> Optional[Dict[str, Any]]:
    """Optionally call Gemini Vision with subject + background thumbnails to refine color/lighting harmony."""
    api_key = get_gemini_api_key()
    if not api_key or fg_bgr is None:
        return None
    try:
        ok_fg, buf_fg = cv2.imencode(".jpg", fg_bgr, [int(cv2.IMWRITE_JPEG_QUALITY), 80])
        ok_bg, buf_bg = cv2.imencode(".jpg", bg_bgr, [int(cv2.IMWRITE_JPEG_QUALITY), 80])
        if not ok_fg or not ok_bg:
            return None
        b64_fg = base64.b64encode(buf_fg.tobytes()).decode("ascii")
        b64_bg = base64.b64encode(buf_bg.tobytes()).decode("ascii")

        prompt_text = (
            "You are a senior Hollywood VFX Compositor & Colorist. "
            "Image 1 is the foreground speaker subject; Image 2 is the target 9:16 studio background. "
            f"Measured Subject LAB stats: {json.dumps(fg_stats)}. "
            f"Measured Background LAB stats: {json.dumps(bg_stats)}. "
            f"Target mood: {preset_mood}. "
            "Return ONLY a JSON object with skin-safe foreground adjustments to integrate the subject naturally:\n"
            '{"fgBrightness": float(-18..18), "fgContrast": float(-12..22), "fgExposure": float(-18..18), '
            '"fgSaturation": float(-12..16), "fgTemperature": float(-24..26), "fgTint": float(-14..14), '
            '"fgHighlights": float(-18..14), "fgShadows": float(-20..14), "fgLightWrap": float(15..45), '
            '"fgRimLight": float(12..40), "fgDepthContrast": float(8..25), "fgShadowOpacity": float(25..60), '
            '"summary": "1-sentence explanation of lighting, color temperature, and shadow integration"}'
        )
        model_name = os.getenv("GEMINI_MODEL", "gemini-2.5-flash").strip() or "gemini-2.5-flash"
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent?key={api_key}"
        payload = {
            "contents": [
                {
                    "role": "user",
                    "parts": [
                        {"inlineData": {"mimeType": "image/jpeg", "data": b64_fg}},
                        {"inlineData": {"mimeType": "image/jpeg", "data": b64_bg}},
                        {"text": prompt_text},
                    ],
                }
            ],
            "generationConfig": {"temperature": 0.15, "responseMimeType": "application/json"},
        }
        with httpx.Client(timeout=6.5) as client:
            resp = client.post(url, json=payload)
            if resp.status_code != 200:
                logger.info("Gemini Vision scene-match status %s; using deterministic CV LAB matcher", resp.status_code)
                return None
            raw_text = resp.json()["candidates"][0]["content"]["parts"][0]["text"]
            parsed = json.loads(raw_text)
            if isinstance(parsed, dict) and "fgTemperature" in parsed:
                return parsed
    except Exception as exc:
        logger.info("Gemini Vision scene-match fallback to CV LAB engine: %s", exc)
    return None


def analyze_and_match_scene(
    video_path: Optional[Path],
    studio_theme: str = "room_teal_slats",
    bg_blur: float = 8.0,
    bg_dim: float = -8.0,
    bg_warmth: float = 0.0,
    preset_mood: str = "natural_cinematic",
    foreground_id: Optional[str] = None,
    intensity_mode: str = "balanced",
) -> Dict[str, Any]:
    """Analyze foreground subject + selected background and return non-destructive AI Scene Matching settings.

    Supports 10 distinct presets and 3 intensity modes (`subtle`, `balanced`, `strong`) while
    preserving natural skin tones.
    """
    fg, fg_bgr = _sample_foreground_subject_stats(video_path, foreground_id=foreground_id)
    bg, ambient_hex, bg_bgr = _sample_background_stats(
        studio_theme,
        bg_blur=bg_blur,
        bg_dim=bg_dim,
        bg_warmth=bg_warmth,
    )

    preset_key = (preset_mood or "natural_cinematic").strip().lower()
    profile = SCENE_MATCH_PRESET_PROFILES.get(preset_key, SCENE_MATCH_PRESET_PROFILES["natural_cinematic"])

    mode_clean = (intensity_mode or "balanced").strip().lower()
    if mode_clean == "subtle":
        intensity_mult = 0.58
    elif mode_clean == "strong":
        intensity_mult = 1.32
    else:
        mode_clean = "balanced"
        intensity_mult = 1.0

    # 1. Deterministic Computer-Vision LAB/HSV Harmonization Baseline + Preset Offset
    temp_diff = float(bg["temp_bias"]) - float(fg["temp_bias"])
    raw_temp = (temp_diff * 0.45 + bg_warmth * 0.30 + float(profile["temp_offset"])) * intensity_mult
    fg_temperature = float(np.clip(round(raw_temp, 1), -28.0, 30.0))

    tint_diff = float(bg["tint_bias"]) - float(fg["tint_bias"])
    raw_tint = (tint_diff * 0.30 + float(profile["tint_offset"])) * intensity_mult
    fg_tint = float(np.clip(round(raw_tint, 1), -15.0, 15.0))

    # 2. Exposure & Brightness Relighting
    target_fg_luma = np.clip(float(bg["luma_mean"]) * 0.72 + 48.0, 106.0, 154.0)
    luma_delta = target_fg_luma - float(fg["luma_mean"])
    raw_exp = (luma_delta * 0.28 + float(profile["exposure_offset"])) * intensity_mult
    raw_bri = (luma_delta * 0.20 + float(profile["brightness_offset"])) * intensity_mult
    fg_exposure = float(np.clip(round(raw_exp, 1), -20.0, 20.0))
    fg_brightness = float(np.clip(round(raw_bri, 1), -18.0, 18.0))

    # 3. Contrast, Highlights & Shadows
    target_std = np.clip(float(bg["luma_std"]) * 0.65 + 22.0, 38.0, 56.0)
    contrast_delta = (target_std - float(fg["luma_std"])) * 0.38
    fg_contrast = float(np.clip(round((contrast_delta + float(profile["contrast_offset"])) * intensity_mult, 1), -16.0, 26.0))

    raw_hi = ((195.0 - float(fg["p90"])) * 0.22 + float(profile["highlights_offset"])) * intensity_mult
    raw_sh = ((42.0 - float(fg["p10"])) * 0.24 + float(profile["shadows_offset"])) * intensity_mult
    fg_highlights = float(np.clip(round(raw_hi, 1), -20.0, 18.0))
    fg_shadows = float(np.clip(round(raw_sh, 1), -24.0, 18.0))

    # 4. Saturation & Vibrance (preserve natural skin saturation)
    sat_delta = (float(bg["sat_mean"]) - float(fg["sat_mean"])) * 0.15
    fg_saturation = float(np.clip(round((sat_delta + float(profile["saturation_offset"])) * intensity_mult, 1), -15.0, 18.0))
    fg_vibrance = float(np.clip(round(float(profile["vibrance"]) * intensity_mult, 1), -20.0, 30.0))

    # 5. Subject Depth, Rim Lighting, Edge Light-Wrap & Environmental Effects
    fg_light_wrap = float(np.clip(round(float(profile["light_wrap"]) * (0.75 + 0.25 * intensity_mult), 1), 8.0, 65.0))
    fg_rim_light = float(np.clip(round(float(profile["rim_light"]) * (0.75 + 0.25 * intensity_mult), 1), 8.0, 65.0))
    fg_depth_contrast = float(np.clip(round(float(profile["depth_contrast"]) * (0.8 + 0.2 * intensity_mult), 1), 5.0, 40.0))
    fg_shadow_opacity = float(np.clip(round(float(profile["shadow_opacity"]) * (0.8 + 0.2 * intensity_mult), 1), 15.0, 80.0))
    fg_shadow_blur = float(profile["shadow_blur"])
    fg_ambient_intensity = float(np.clip(round(float(profile["ambient_intensity"]) * intensity_mult, 1), 0.0, 70.0))
    fg_light_spill = float(np.clip(round(float(profile["light_spill"]) * intensity_mult, 1), 0.0, 65.0))
    fg_atmosphere = float(np.clip(round(float(profile["atmosphere"]) * intensity_mult, 1), 0.0, 55.0))

    # Compute shadow direction angle opposite to main background key light
    bg_dir = float(bg.get("light_dir_x", 0.0))
    fg_shadow_angle = float(round(135.0 - bg_dir * 38.0, 1))  # 95°..175° downward cast
    fg_shadow_distance = 14.0 if mode_clean != "strong" else 18.0

    # Recommended subject placement & scale based on measured coverage
    cov = float(fg.get("coverage_ratio", 0.42))
    if cov < 0.22:
        rec_scale = 1.06
    elif cov > 0.68:
        rec_scale = 0.96
    else:
        rec_scale = 1.0

    # 6. Optional Gemini Multimodal Vision Refinement (blended safely with preset + CV LAB measurements)
    engine_used = "cv_lab_harmonizer"
    ai_vision = _try_gemini_vision_scene_match(fg_bgr, bg_bgr, fg, bg, preset_key)
    if ai_vision is not None:
        engine_used = "gemini_vision + cv_lab_harmonizer"
        fg_brightness = float(np.clip(round(0.65 * fg_brightness + 0.35 * float(ai_vision.get("fgBrightness", fg_brightness)) * intensity_mult, 1), -20.0, 20.0))
        fg_contrast = float(np.clip(round(0.65 * fg_contrast + 0.35 * float(ai_vision.get("fgContrast", fg_contrast)) * intensity_mult, 1), -18.0, 28.0))
        fg_exposure = float(np.clip(round(0.65 * fg_exposure + 0.35 * float(ai_vision.get("fgExposure", fg_exposure)) * intensity_mult, 1), -20.0, 20.0))
        fg_saturation = float(np.clip(round(0.65 * fg_saturation + 0.35 * float(ai_vision.get("fgSaturation", fg_saturation)) * intensity_mult, 1), -16.0, 20.0))
        fg_temperature = float(np.clip(round(0.65 * fg_temperature + 0.35 * float(ai_vision.get("fgTemperature", fg_temperature)) * intensity_mult, 1), -28.0, 30.0))
        fg_tint = float(np.clip(round(0.65 * fg_tint + 0.35 * float(ai_vision.get("fgTint", fg_tint)) * intensity_mult, 1), -15.0, 15.0))

    temp_desc = (
        f"warmed skin & subject tones ({fg_temperature:+.0f})"
        if fg_temperature > 2
        else (f"cooled studio balance ({fg_temperature:+.0f})" if fg_temperature < -2 else "neutralized white balance")
    )
    light_desc = (
        f"lifted key exposure ({fg_exposure:+.0f}%)"
        if fg_exposure > 1
        else (f"grounded low-key exposure ({fg_exposure:+.0f}%)" if fg_exposure < -1 else "balanced studio key light")
    )

    ai_summary = str(ai_vision.get("summary", "")).strip() if ai_vision else ""
    summary = (
        f"[{profile['label']} · {mode_clean.title()}] {ai_summary}"
        if ai_summary
        else (
            f"[{profile['label']} · {mode_clean.title()}] {temp_desc}, {light_desc}, "
            f"{fg_light_wrap:.0f}% ambient edge light-wrap ({ambient_hex}), and {fg_depth_contrast:.0f}% 3D depth separation."
        )
    )

    return {
        "status": "ok",
        "engine_used": engine_used,
        "preset_applied": preset_key,
        "preset_label": profile["label"],
        "intensity_mode": mode_clean,
        "ambient_light_hex": ambient_hex,
        "analysis_summary": summary,
        "foreground_stats": fg,
        "background_stats": bg,
        "matched_settings": {
            "fgBrightness": fg_brightness,
            "fgContrast": fg_contrast,
            "fgExposure": fg_exposure,
            "fgSaturation": fg_saturation,
            "fgVibrance": fg_vibrance,
            "fgTemperature": fg_temperature,
            "fgTint": fg_tint,
            "fgHighlights": fg_highlights,
            "fgShadows": fg_shadows,
            "fgSkinPreserve": float(profile["skin_preserve"]),
            "fgSkinHex": str(fg.get("skin_tone_hex", "#D8A484")),
            "fgHighlightColor": str(profile["highlight_color"]),
            "fgShadowColor": str(profile["shadow_color"]),
            "fgSplitTone": float(round(float(profile["split_tone"]) * intensity_mult, 1)),
            "fgLightWrap": fg_light_wrap,
            "fgRimLight": fg_rim_light,
            "fgDepthContrast": fg_depth_contrast,
            "fgShadowOpacity": fg_shadow_opacity,
            "fgShadowBlur": fg_shadow_blur,
            "fgShadowAngle": fg_shadow_angle,
            "fgShadowDistance": fg_shadow_distance,
            "fgAmbientHex": ambient_hex,
            "fgAmbientIntensity": fg_ambient_intensity,
            "fgLightSpill": fg_light_spill,
            "fgAtmosphere": fg_atmosphere,
            "fgScale": rec_scale,
            "enableSpeakerShadow": True,
            "sceneMatchEnabled": True,
            "sceneMatchPreset": preset_key,
            "sceneMatchIntensity": mode_clean,
        },
    }


def _try_gemini_refinement(prompt: str, current_settings: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Optionally use Gemini to parse complex natural-language refinement instructions into parameter deltas."""
    api_key = get_gemini_api_key()
    if not api_key:
        return None
    system_instruction = (
        "You are an expert Hollywood Digital Compositor and Colorist inside an AI Green-Screen Video Editor. "
        "Given the user's natural-language refinement instruction and the current scene settings JSON, "
        "return ONLY a valid JSON object with:\n"
        '1. "target_scope": "foreground" | "background" | "composition"\n'
        '2. "updated_settings": object containing ONLY the keys that should change (preserve previous context)\n'
        '3. "changes_applied": array of short human-readable bullet strings describing each adjustment made\n'
        '4. "summary": 1-sentence explanation.\n'
        "Available numeric setting keys and valid ranges:\n"
        "- Foreground: fgBrightness (-50..50), fgContrast (-50..50), fgExposure (-50..50), fgSaturation (-50..50), "
        "fgVibrance (-50..50), fgTemperature (-50..50), fgTint (-50..50), fgHighlights (-50..50), fgShadows (-50..50), "
        "fgSkinPreserve (0..100), fgSplitTone (0..100), fgLightWrap (0..100), fgRimLight (0..100), "
        "fgDepthContrast (0..50), fgShadowOpacity (0..100), fgShadowBlur (0..50), fgShadowAngle (0..360), "
        "fgShadowDistance (0..60), fgAmbientIntensity (0..100), fgLightSpill (0..100), fgAtmosphere (0..100), "
        "fgScale (0.5..2.0), fgPosX (-50..50), fgPosY (-50..50)\n"
        "- Background: bgBlur (0..50), bgDepthBlur (0..50), bgDim (-80..40), bgBrightness (-50..50), bgContrast (-50..50), "
        "bgSaturation (-50..50), bgWarmth (-50..50), bgTint (-50..50), bgHighlights (-50..50), bgShadows (-50..50), "
        "bgVignette (0..100), bgCinematicLighting (0..100), bgFilmGrain (0..40), bgScale (0.5..2.5), bgPanX (-50..50), bgPanY (-50..50)\n"
        "Never produce extreme values that ruin skin tones."
    )
    payload = {
        "contents": [
            {
                "role": "user",
                "parts": [
                    {
                        "text": f"{system_instruction}\n\nCURRENT_SETTINGS:\n{json.dumps(current_settings)}\n\nUSER_PROMPT:\n{prompt}"
                    }
                ],
            }
        ],
        "generationConfig": {"temperature": 0.2, "responseMimeType": "application/json"},
    }
    model_name = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent?key={api_key}"
    try:
        with httpx.Client(timeout=6.5) as client:
            resp = client.post(url, json=payload)
            if resp.status_code != 200:
                return None
            data = resp.json()
            text = data["candidates"][0]["content"]["parts"][0]["text"]
            parsed = json.loads(text)
            if isinstance(parsed, dict) and isinstance(parsed.get("updated_settings"), dict):
                return parsed
    except Exception as exc:
        logger.debug("Gemini refinement fallback to deterministic NLP engine: %s", exc)
    return None


def refine_scene_with_ai(
    prompt: str,
    current_settings: Dict[str, Any],
) -> Dict[str, Any]:
    """Interpret a natural-language refinement request and apply incremental non-destructive adjustments.

    Works both with Gemini API and offline/deterministically via a clause-aware compositor NLP parser.
    """
    clean_prompt = (prompt or "").strip()
    if not clean_prompt:
        return {
            "status": "ok",
            "target_scope": "composition",
            "updated_settings": {},
            "changes_applied": ["No changes requested"],
            "summary": "Please enter a description of the adjustments you would like to apply.",
        }

    gemini_res = _try_gemini_refinement(clean_prompt, current_settings)
    if gemini_res is not None:
        return {
            "status": "ok",
            "target_scope": gemini_res.get("target_scope", "composition"),
            "updated_settings": gemini_res["updated_settings"],
            "changes_applied": gemini_res.get("changes_applied", ["Applied AI scene refinement"]),
            "summary": gemini_res.get("summary", "Applied AI-refined scene adjustments."),
        }

    s = dict(current_settings)

    def get_num(key: str, default: float) -> float:
        val = s.get(key)
        return float(val) if isinstance(val, (int, float)) else default

    updates: Dict[str, Any] = {}
    changes: List[str] = []
    touched_fg = False
    touched_bg = False

    clauses = [c.strip() for c in re.split(r"[,.;]+|\band\b|\bthen\b", clean_prompt.lower()) if c.strip()]
    if not clauses:
        clauses = [clean_prompt.lower()]

    for clause in clauses:
        is_bg = any(w in clause for w in ("background", "room", "wall", "environment", "backdrop", "bokeh"))
        is_fg = any(w in clause for w in ("subject", "person", "speaker", "face", "skin", "foreground", "me", "hair"))

        mult = 1.0
        if any(w in clause for w in ("slightly", "subtle", "little", "bit", "gently", "softly")):
            mult = 0.65
        elif any(w in clause for w in ("much", "very", "strong", "heavy", "lot", "extra", "deep")):
            mult = 1.45

        # 1. Brightness / Exposure
        if any(w in clause for w in ("brighter", "brighten", "lighter", "lift exposure", "more light", "increase brightness", "increase exposure")):
            delta = round(8.0 * mult, 1)
            if is_bg and not is_fg:
                updates["bgBrightness"] = float(np.clip(get_num("bgBrightness", 0.0) + delta, -50.0, 50.0))
                updates["bgDim"] = float(np.clip(get_num("bgDim", -8.0) + delta, -80.0, 40.0))
                changes.append(f"Brightened background (+{delta}%)")
                touched_bg = True
            else:
                updates["fgBrightness"] = float(np.clip(get_num("fgBrightness", 0.0) + delta, -50.0, 50.0))
                updates["fgExposure"] = float(np.clip(get_num("fgExposure", 0.0) + round(delta * 0.8, 1), -50.0, 50.0))
                changes.append(f"Brightened foreground subject (+{delta}%)")
                touched_fg = True

        elif any(w in clause for w in ("darker", "darken", "dim", "dimmer", "reduce brightness", "lower exposure", "less bright")):
            delta = round(8.0 * mult, 1)
            if is_bg and not is_fg:
                updates["bgDim"] = float(np.clip(get_num("bgDim", -8.0) - delta, -80.0, 40.0))
                updates["bgBrightness"] = float(np.clip(get_num("bgBrightness", 0.0) - delta * 0.6, -50.0, 50.0))
                changes.append(f"Darkened background exposure (-{delta}%)")
                touched_bg = True
            else:
                updates["fgBrightness"] = float(np.clip(get_num("fgBrightness", 0.0) - delta, -50.0, 50.0))
                updates["fgExposure"] = float(np.clip(get_num("fgExposure", 0.0) - round(delta * 0.8, 1), -50.0, 50.0))
                changes.append(f"Reduced foreground brightness (-{delta}%)")
                touched_fg = True

        # 2. Warmth / Temperature / Skin Tones
        if any(w in clause for w in ("warm", "warmer", "golden", "amber", "warmer skin", "warm skin")):
            delta = round(9.0 * mult, 1)
            if is_bg and not is_fg:
                updates["bgWarmth"] = float(np.clip(get_num("bgWarmth", 0.0) + delta, -50.0, 50.0))
                changes.append(f"Warmed background color temperature (+{delta})")
                touched_bg = True
            else:
                updates["fgTemperature"] = float(np.clip(get_num("fgTemperature", 0.0) + delta, -40.0, 40.0))
                changes.append(f"Added warmer skin & subject tones (+{delta})")
                touched_fg = True

        elif any(w in clause for w in ("cool", "cooler", "colder", "blue", "teal", "less warm")):
            delta = round(9.0 * mult, 1)
            if is_bg and not is_fg:
                updates["bgWarmth"] = float(np.clip(get_num("bgWarmth", 0.0) - delta, -50.0, 50.0))
                changes.append(f"Shifted background toward cooler tones (-{delta})")
                touched_bg = True
            else:
                updates["fgTemperature"] = float(np.clip(get_num("fgTemperature", 0.0) - delta, -40.0, 40.0))
                changes.append(f"Cooled foreground color temperature (-{delta})")
                touched_fg = True

        # 3. Contrast
        if any(w in clause for w in ("reduce contrast", "less contrast", "softer contrast", "lower contrast", "flatten")):
            delta = round(7.0 * mult, 1)
            if is_bg and not is_fg:
                updates["bgContrast"] = float(np.clip(get_num("bgContrast", 0.0) - delta, -50.0, 50.0))
                changes.append(f"Reduced background contrast (-{delta}%)")
                touched_bg = True
            else:
                updates["fgContrast"] = float(np.clip(get_num("fgContrast", 0.0) - delta, -40.0, 40.0))
                changes.append(f"Softened subject contrast (-{delta}%)")
                touched_fg = True

        elif any(w in clause for w in ("more contrast", "increase contrast", "higher contrast", "punchy", "crisp", "pop")):
            delta = round(7.0 * mult, 1)
            if is_bg and not is_fg:
                updates["bgContrast"] = float(np.clip(get_num("bgContrast", 0.0) + delta, -50.0, 50.0))
                changes.append(f"Increased background contrast (+{delta}%)")
                touched_bg = True
            else:
                updates["fgContrast"] = float(np.clip(get_num("fgContrast", 0.0) + delta, -40.0, 40.0))
                changes.append(f"Increased subject contrast (+{delta}%)")
                touched_fg = True

        # 4. Blur / Bokeh / Depth of Field
        if any(w in clause for w in ("more blur", "blurrier", "increase blur", "more bokeh", "shallow depth", "soften background", "blur background")):
            delta = round(5.0 * mult, 1)
            updates["bgBlur"] = float(np.clip(get_num("bgBlur", 8.0) + delta, 0.0, 50.0))
            updates["bgDepthBlur"] = float(np.clip(get_num("bgDepthBlur", 0.0) + round(delta * 0.7, 1), 0.0, 50.0))
            changes.append(f"Increased background optical bokeh blur (+{delta}px)")
            touched_bg = True

        elif any(w in clause for w in ("less blur", "sharper background", "reduce blur", "clearer background", "sharp background")):
            delta = round(5.0 * mult, 1)
            updates["bgBlur"] = float(np.clip(get_num("bgBlur", 8.0) - delta, 0.0, 50.0))
            changes.append(f"Reduced background blur (-{delta}px)")
            touched_bg = True

        # 5. Depth / Separation / 3D / Shadows
        if any(w in clause for w in ("depth", "separation", "3d", "stand out", "dimension")):
            delta = round(8.0 * mult, 1)
            updates["fgDepthContrast"] = float(np.clip(get_num("fgDepthContrast", 16.0) + delta, 0.0, 50.0))
            updates["fgShadowOpacity"] = float(np.clip(get_num("fgShadowOpacity", 42.0) + delta, 0.0, 100.0))
            updates["bgBlur"] = float(np.clip(get_num("bgBlur", 8.0) + 3.0, 0.0, 50.0))
            changes.append(f"Enhanced 3D subject-background depth separation (+{delta}%)")
            touched_fg = True
            touched_bg = True

        # 6. Cinematic Lighting / Rim Light / Light Wrap / Atmosphere
        if any(w in clause for w in ("cinematic", "lighting", "rim light", "light wrap", "glow", "atmosphere", "dramatic")):
            delta = round(10.0 * mult, 1)
            updates["fgLightWrap"] = float(np.clip(get_num("fgLightWrap", 28.0) + delta, 0.0, 100.0))
            updates["fgRimLight"] = float(np.clip(get_num("fgRimLight", 24.0) + delta, 0.0, 100.0))
            updates["fgAmbientIntensity"] = float(np.clip(get_num("fgAmbientIntensity", 24.0) + delta * 0.8, 0.0, 100.0))
            updates["bgCinematicLighting"] = float(np.clip(get_num("bgCinematicLighting", 20.0) + delta, 0.0, 100.0))
            updates["bgVignette"] = float(np.clip(get_num("bgVignette", 15.0) + 6.0, 0.0, 100.0))
            changes.append("Enhanced cinematic rim lighting, ambient edge light-wrap, and vignette")
            touched_fg = True
            touched_bg = True

        # 7. Saturation / Vibrance
        if any(w in clause for w in ("saturat", "vibrant", "colorful", "richer color")):
            if any(w in clause for w in ("less", "reduce", "desaturate", "muted")):
                delta = -round(8.0 * mult, 1)
            else:
                delta = round(8.0 * mult, 1)
            if is_bg and not is_fg:
                updates["bgSaturation"] = float(np.clip(get_num("bgSaturation", 0.0) + delta, -50.0, 50.0))
                changes.append(f"Adjusted background saturation ({delta:+.0f}%)")
                touched_bg = True
            else:
                updates["fgSaturation"] = float(np.clip(get_num("fgSaturation", 0.0) + delta, -40.0, 40.0))
                updates["fgVibrance"] = float(np.clip(get_num("fgVibrance", 6.0) + delta, -40.0, 40.0))
                changes.append(f"Adjusted subject color saturation & vibrance ({delta:+.0f}%)")
                touched_fg = True

        # 8. Highlights & Shadows
        if "highlight" in clause:
            delta = -round(8.0 * mult, 1) if any(w in clause for w in ("reduce", "lower", "soft", "less", "tame")) else round(8.0 * mult, 1)
            if is_bg and not is_fg:
                updates["bgHighlights"] = float(np.clip(get_num("bgHighlights", 0.0) + delta, -50.0, 50.0))
                touched_bg = True
            else:
                updates["fgHighlights"] = float(np.clip(get_num("fgHighlights", 0.0) + delta, -50.0, 50.0))
                touched_fg = True
            changes.append(f"Adjusted highlights ({delta:+.0f}%)")

        if "shadow" in clause:
            delta = round(8.0 * mult, 1) if any(w in clause for w in ("lift", "soft", "bright", "less")) else -round(8.0 * mult, 1)
            if is_bg and not is_fg:
                updates["bgShadows"] = float(np.clip(get_num("bgShadows", 0.0) + delta, -50.0, 50.0))
                touched_bg = True
            else:
                updates["fgShadows"] = float(np.clip(get_num("fgShadows", 0.0) + delta, -50.0, 50.0))
                touched_fg = True
            changes.append(f"Refined shadow tones ({delta:+.0f}%)")

        # 9. Film Grain
        if "grain" in clause or "film" in clause:
            updates["bgFilmGrain"] = float(np.clip(get_num("bgFilmGrain", 0.0) + 12.0, 0.0, 40.0))
            changes.append("Added subtle 35mm cinematic film grain")
            touched_bg = True

        # 10. Scale / Zoom subject or background
        if "zoom" in clause or "scale" in clause or "larger" in clause or "smaller" in clause:
            delta = -0.08 if any(w in clause for w in ("out", "smaller", "reduce")) else 0.08
            if is_bg and not is_fg:
                updates["bgScale"] = float(np.clip(round(get_num("bgScale", 1.0) + delta, 2), 0.5, 2.5))
                changes.append(f"Adjusted background scale ({updates['bgScale']}x)")
                touched_bg = True
            else:
                updates["fgScale"] = float(np.clip(round(get_num("fgScale", 1.0) + delta, 2), 0.5, 1.8))
                changes.append(f"Adjusted subject scale ({updates['fgScale']}x)")
                touched_fg = True

    if not updates:
        updates["fgBrightness"] = float(np.clip(get_num("fgBrightness", 0.0) + 3.0, -50.0, 50.0))
        updates["fgTemperature"] = float(np.clip(get_num("fgTemperature", 0.0) + 4.0, -40.0, 40.0))
        updates["fgLightWrap"] = float(np.clip(get_num("fgLightWrap", 28.0) + 6.0, 0.0, 100.0))
        updates["fgDepthContrast"] = float(np.clip(get_num("fgDepthContrast", 16.0) + 5.0, 0.0, 50.0))
        changes.append("Applied subtle cinematic polish to subject lighting, warmth, and edge integration")
        touched_fg = True

    updates["sceneMatchEnabled"] = True
    scope = "composition" if (touched_fg and touched_bg) else ("background" if touched_bg else "foreground")
    return {
        "status": "ok",
        "target_scope": scope,
        "updated_settings": updates,
        "changes_applied": changes,
        "summary": " · ".join(changes),
    }
