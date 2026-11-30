"""Normalized Sequence Layout Specification (v1.0.0) — Python Reference Implementation.

Matches frontend/src/utils/normalizedLayout.ts and shared/specs/layout_spec_v1.json 1:1.
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np

LAYOUT_SPEC_VERSION = "1.0.0"
FIT_BLUR_SIGMA = 22.0
OVERLAY_WIDTH_FACTOR = 0.22222
SUBTITLE_SAFE_MARGIN_PERCENT = 5.0

AffineMatrix2x3 = List[List[float]]


def round_half_up(value: float) -> int:
    """Deterministic half-towards-+infinity rounding bit-identical to JS Math.round()."""
    fl = math.floor(value)
    return int(fl + 1) if (value - fl) >= 0.5 else int(fl)


def _clean_zero(value: float) -> float:
    return 0.0 if value == 0.0 else float(value)


def _clamp(value: float, min_val: float, max_val: float) -> float:
    return max(min_val, min(max_val, value))


def normalize_fit_mode(mode: Optional[str]) -> str:
    m = (mode or "fill").strip().lower()
    if m in ("cover", "fill"):
        return "fill"
    if m in ("contain", "fit"):
        return "fit"
    if m == "fit_blur":
        return "fit_blur"
    if m == "stretch":
        return "stretch"
    if m == "custom":
        return "custom"
    return "fill"


def transform_point(
    x: float,
    y: float,
    cx: float,
    cy: float,
    rotation_deg: float,
) -> Dict[str, float]:
    """Rotate (x, y) clockwise by rotation_deg around center (cx, cy) in Y-down coordinates."""
    rad = rotation_deg * (math.pi / 180.0)
    cos_r = math.cos(rad)
    sin_r = math.sin(rad)
    dx = x - cx
    dy = y - cy
    return {
        "x": _clean_zero(cx + dx * cos_r - dy * sin_r),
        "y": _clean_zero(cy + dx * sin_r + dy * cos_r),
    }


def apply_affine_matrix_to_point(
    matrix: AffineMatrix2x3,
    x: float,
    y: float,
) -> Dict[str, float]:
    """Apply a 2x3 affine transformation matrix to local coordinates (x, y)."""
    return {
        "x": _clean_zero(matrix[0][0] * x + matrix[0][1] * y + matrix[0][2]),
        "y": _clean_zero(matrix[1][0] * x + matrix[1][1] * y + matrix[1][2]),
    }


def compute_background_affine_matrix(
    fitted_w: float,
    fitted_h: float,
    pos_x: float,
    pos_y: float,
    rotation_deg: float,
) -> AffineMatrix2x3:
    """Compute OpenCV 2x3 affine matrix for center-anchored (0.5, 0.5) background layer.

    Negates rotation_deg so positive degrees match CSS clockwise rotation.
    """
    mat = cv2.getRotationMatrix2D(
        (fitted_w / 2.0, fitted_h / 2.0),
        -float(rotation_deg),
        1.0,
    )
    mat[0, 2] += float(pos_x)
    mat[1, 2] += float(pos_y)
    return [
        [_clean_zero(float(mat[0, 0])), _clean_zero(float(mat[0, 1])), _clean_zero(float(mat[0, 2]))],
        [_clean_zero(float(mat[1, 0])), _clean_zero(float(mat[1, 1])), _clean_zero(float(mat[1, 2]))],
    ]


def compute_background_layout(
    src_w: float,
    src_h: float,
    seq_w: float,
    seq_h: float,
    fit_mode: str = "fill",
    user_scale: float = 1.0,
    pan_x: float = 0.0,
    pan_y: float = 0.0,
    rotation_deg: float = 0.0,
    crop_top: float = 0.0,
    crop_bottom: float = 0.0,
    crop_left: float = 0.0,
    crop_right: float = 0.0,
) -> Dict[str, Any]:
    """Evaluate background layout geometry: Crop -> Scale -> Pan -> Center Rotation (0.5, 0.5)."""
    s_w = max(1.0, float(src_w))
    s_h = max(1.0, float(src_h))
    q_w = max(1.0, float(seq_w))
    q_h = max(1.0, float(seq_h))
    mode = normalize_fit_mode(fit_mode)
    u_scale = max(0.05, float(user_scale))
    px_pct = float(pan_x)
    py_pct = float(pan_y)
    rot_deg = float(rotation_deg)

    c_top = _clamp(float(crop_top), 0.0, 49.0)
    c_bottom = _clamp(float(crop_bottom), 0.0, 49.0)
    c_left = _clamp(float(crop_left), 0.0, 49.0)
    c_right = _clamp(float(crop_right), 0.0, 49.0)

    eff_src_w = max(1e-6, s_w * (1.0 - (c_left + c_right) / 100.0))
    eff_src_h = max(1e-6, s_h * (1.0 - (c_top + c_bottom) / 100.0))

    crop_x = round_half_up((s_w * c_left) / 100.0)
    crop_y = round_half_up((s_h * c_top) / 100.0)
    crop_right_px = round_half_up((s_w * c_right) / 100.0)
    crop_bottom_px = round_half_up((s_h * c_bottom) / 100.0)
    crop_rect = {
        "x": crop_x,
        "y": crop_y,
        "width": max(1, round_half_up(s_w - crop_x - crop_right_px)),
        "height": max(1, round_half_up(s_h - crop_y - crop_bottom_px)),
    }

    src_aspect = eff_src_w / eff_src_h
    seq_aspect = q_w / q_h

    if mode in ("fit", "fit_blur"):
        scale = (q_w / eff_src_w) if (src_aspect > seq_aspect) else (q_h / eff_src_h)
        scale_x = scale
        scale_y = scale
        fitted_w = round_half_up(eff_src_w * scale)
        fitted_h = round_half_up(eff_src_h * scale)
        pos_x = round_half_up((q_w - fitted_w) / 2.0)
        pos_y = round_half_up((q_h - fitted_h) / 2.0)
    elif mode == "fill":
        scale = (q_h / eff_src_h) if (src_aspect > seq_aspect) else (q_w / eff_src_w)
        scale_x = scale
        scale_y = scale
        fitted_w = round_half_up(eff_src_w * scale)
        fitted_h = round_half_up(eff_src_h * scale)
        pos_x = round_half_up((q_w - fitted_w) / 2.0 + (px_pct / 100.0) * q_w)
        pos_y = round_half_up((q_h - fitted_h) / 2.0 + (py_pct / 100.0) * q_h)
    elif mode == "stretch":
        scale_x = q_w / eff_src_w
        scale_y = q_h / eff_src_h
        scale = scale_x
        fitted_w = round_half_up(q_w)
        fitted_h = round_half_up(q_h)
        pos_x = 0
        pos_y = 0
    else:
        # custom
        base_scale = min(q_w / eff_src_w, q_h / eff_src_h)
        scale = base_scale * u_scale
        scale_x = scale
        scale_y = scale
        fitted_w = round_half_up(eff_src_w * base_scale * u_scale)
        fitted_h = round_half_up(eff_src_h * base_scale * u_scale)
        pos_x = round_half_up((q_w - fitted_w) / 2.0 + (px_pct / 100.0) * q_w)
        pos_y = round_half_up((q_h - fitted_h) / 2.0 + (py_pct / 100.0) * q_h)

    cx = _clean_zero(pos_x + fitted_w / 2.0)
    cy = _clean_zero(pos_y + fitted_h / 2.0)
    affine_matrix = compute_background_affine_matrix(
        fitted_w, fitted_h, pos_x, pos_y, rot_deg
    )

    blur_layer: Optional[Dict[str, Any]] = None
    if mode == "fit_blur":
        cover_scale = (q_h / eff_src_h) if (src_aspect > seq_aspect) else (q_w / eff_src_w)
        cover_w = round_half_up(eff_src_w * cover_scale)
        cover_h = round_half_up(eff_src_h * cover_scale)
        cover_pos_x = round_half_up((q_w - cover_w) / 2.0 + (px_pct / 100.0) * q_w)
        cover_pos_y = round_half_up((q_h - cover_h) / 2.0 + (py_pct / 100.0) * q_h)
        blur_layer = {
            "fitted_w": cover_w,
            "fitted_h": cover_h,
            "pos_x": cover_pos_x,
            "pos_y": cover_pos_y,
            "cx": _clean_zero(cover_pos_x + cover_w / 2.0),
            "cy": _clean_zero(cover_pos_y + cover_h / 2.0),
            "scale": cover_scale,
            "sigma": FIT_BLUR_SIGMA,
            "rotation_deg": _clean_zero(rot_deg),
            "affine_matrix": compute_background_affine_matrix(
                cover_w, cover_h, cover_pos_x, cover_pos_y, rot_deg
            ),
        }

    return {
        "fit_mode": mode,
        "eff_src_w": eff_src_w,
        "eff_src_h": eff_src_h,
        "crop_rect": crop_rect,
        "scale": scale,
        "scale_x": scale_x,
        "scale_y": scale_y,
        "fitted_w": fitted_w,
        "fitted_h": fitted_h,
        "pos_x": pos_x,
        "pos_y": pos_y,
        "cx": cx,
        "cy": cy,
        "rotation_deg": _clean_zero(rot_deg),
        "anchor": [0.5, 0.5],
        "affine_matrix": affine_matrix,
        "blur_layer": blur_layer,
    }


def compute_speaker_foreground_layout(
    src_w: float,
    src_h: float,
    seq_w: float,
    seq_h: float,
    fg_scale: float = 1.0,
    pan_x: float = 0.0,
    pan_y: float = 0.0,
    rotation_deg: float = 0.0,
) -> Dict[str, Any]:
    """Evaluate keyed foreground speaker layout anchored at bottom-center (0.5, 1.0)."""
    s_w = max(1.0, float(src_w))
    s_h = max(1.0, float(src_h))
    q_w = max(1.0, float(seq_w))
    q_h = max(1.0, float(seq_h))
    sc = max(0.05, float(fg_scale))
    rot_deg = float(rotation_deg)

    base_scale = min(q_w / s_w, q_h / s_h)
    base_w = round_half_up(s_w * base_scale)
    base_h = round_half_up(s_h * base_scale)

    dx = _clean_zero((float(pan_x) / 100.0) * q_w)
    dy = _clean_zero((float(pan_y) / 100.0) * q_h)

    anchor_x = _clean_zero(q_w / 2.0 + dx)
    anchor_y = _clean_zero(q_h + dy)

    raw_scaled_w = base_w * sc
    raw_scaled_h = base_h * sc
    fitted_w = round_half_up(raw_scaled_w)
    fitted_h = round_half_up(raw_scaled_h)
    pos_x = round_half_up(anchor_x - raw_scaled_w / 2.0)
    pos_y = round_half_up(anchor_y - raw_scaled_h)

    uc = base_w / 2.0
    vc = float(base_h)
    mat = cv2.getRotationMatrix2D((uc, vc), -rot_deg, sc)
    mat[0, 2] += anchor_x - uc
    mat[1, 2] += anchor_y - vc

    affine_matrix: AffineMatrix2x3 = [
        [_clean_zero(float(mat[0, 0])), _clean_zero(float(mat[0, 1])), _clean_zero(float(mat[0, 2]))],
        [_clean_zero(float(mat[1, 0])), _clean_zero(float(mat[1, 1])), _clean_zero(float(mat[1, 2]))],
    ]

    return {
        "anchor": [0.5, 1.0],
        "base_scale": base_scale,
        "base_w": base_w,
        "base_h": base_h,
        "fg_scale": sc,
        "fitted_w": fitted_w,
        "fitted_h": fitted_h,
        "dx": dx,
        "dy": dy,
        "anchor_x": anchor_x,
        "anchor_y": anchor_y,
        "pos_x": pos_x,
        "pos_y": pos_y,
        "rotation_deg": _clean_zero(rot_deg),
        "preserve_alpha": True,
        "affine_matrix": affine_matrix,
    }


def warp_rgba_with_matrix(
    rgba_image: np.ndarray,
    affine_matrix: AffineMatrix2x3,
    seq_w: int,
    seq_h: int,
) -> np.ndarray:
    """Warp an RGBA/BGRA numpy image into (seq_h, seq_w, 4) preserving transparent alpha."""
    mat = np.asarray(affine_matrix, dtype=np.float64)
    return cv2.warpAffine(
        rgba_image,
        mat,
        (int(seq_w), int(seq_h)),
        flags=cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=(0, 0, 0, 0),
    )


def compute_overlay_layout(
    seq_w: float,
    seq_h: float,
    x_percent: float,
    y_percent: float,
    scale: float = 1.0,
    rotation_deg: float = 0.0,
    opacity: float = 1.0,
    src_w: float = 240.0,
    src_h: float = 240.0,
) -> Dict[str, Any]:
    """Evaluate overlay graphic placement using normalized percent coordinates and widthFactor=0.22222."""
    q_w = max(1.0, float(seq_w))
    q_h = max(1.0, float(seq_h))
    s_w = max(1.0, float(src_w))
    s_h = max(1.0, float(src_h))
    sc = max(0.01, float(scale))
    rot_deg = float(rotation_deg)
    raw_op = float(opacity)
    op = _clamp(raw_op / 100.0 if raw_op > 1.0 else raw_op, 0.0, 1.0)

    width = max(1, round_half_up(q_w * OVERLAY_WIDTH_FACTOR * sc))
    height = max(1, round_half_up(width * (s_h / s_w)))

    center_x_f = (float(x_percent) / 100.0) * q_w
    center_y_f = (float(y_percent) / 100.0) * q_h
    center_x = round_half_up(center_x_f)
    center_y = round_half_up(center_y_f)
    pos_x = round_half_up(center_x_f - width / 2.0)
    pos_y = round_half_up(center_y_f - height / 2.0)

    affine_matrix = compute_background_affine_matrix(
        width, height, pos_x, pos_y, rot_deg
    )

    return {
        "anchor": [0.5, 0.5],
        "width": width,
        "height": height,
        "center_x": center_x,
        "center_y": center_y,
        "pos_x": pos_x,
        "pos_y": pos_y,
        "rotation_deg": _clean_zero(rot_deg),
        "opacity": op,
        "scale": sc,
        "affine_matrix": affine_matrix,
    }


def compute_subtitle_y(
    style_y_percent: float,
    seq_h: float,
    seq_w: float = 1080.0,
) -> Dict[str, Any]:
    """Compute subtitle Y position clamped to the 5% title safe margin."""
    q_h = max(1.0, float(seq_h))
    q_w = max(1.0, float(seq_w))
    raw_pct = float(style_y_percent)
    clamped_pct = _clamp(
        raw_pct,
        SUBTITLE_SAFE_MARGIN_PERCENT,
        100.0 - SUBTITLE_SAFE_MARGIN_PERCENT,
    )
    return {
        "y": round_half_up((clamped_pct / 100.0) * q_h),
        "center_x": round_half_up(q_w / 2.0),
        "y_percent": clamped_pct,
        "raw_y_percent": raw_pct,
        "safe_margin_x": round_half_up((SUBTITLE_SAFE_MARGIN_PERCENT / 100.0) * q_w),
        "safe_margin_y": round_half_up((SUBTITLE_SAFE_MARGIN_PERCENT / 100.0) * q_h),
        "clamped": clamped_pct != raw_pct,
    }
