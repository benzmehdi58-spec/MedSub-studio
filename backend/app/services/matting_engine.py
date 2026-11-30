"""Professional Green-Screen Matting, Spill Suppression, Edge Decontamination & Scene Integration Engine.

Key Architectural Guarantees (Fixes Problems 2 & 3):
1. Sharp Foreground RGB Preservation:
   - `[0:v]` is split BEFORE any denoising or blurring into:
     * `[fg_sharp]`: 100% native-sharpness RGB stream (only color-preserving despill & scene color matching applied).
     * `[matte_src]`: Alpha matte extraction stream where spatial/temporal denoising (`hqdn3d`, `tmix`),
       shadow-tolerant multi-pass keying, small-hole morphological cleanup, edge choke (`lut`), and
       adjustable edge feathering (`gblur`) are applied exclusively to the alpha channel.
2. Uneven Green-Screen Lighting & Dark Corner Removal:
   - Multi-patch border sampling (`detect_chroma_key_color`) detects both primary bright green/blue
     and darker shadowed corner key colors, running a dual-stage keyer on the matte branch so
     unevenly lit corners (like bottom-right studio shadows) are cleanly removed without eating
     into dark hair, glasses, or black clothing.
3. Original Resolution, Frame Rate, Duration & Audio Preservation:
   - Never downscales or distorts the source video during transparent extraction (`extract_greenscreen_transparent_video`).
   - Encodes transparent foregrounds with lossless RGBA (`-c:v png -pix_fmt rgba`), avoiding multi-GB
     uncompressed file duplication and automatically pruning stale temp caches so disk space is never exhausted.
"""

from __future__ import annotations

import logging
import math
import os
import shutil
import subprocess
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np

from ..config import OUTPUTS_DIR, TEMP_DIR
from .normalized_layout import compute_speaker_foreground_layout, warp_rgba_with_matrix

logger = logging.getLogger("medsub.matting")


def normalize_key_hex(key_hex: Optional[str], default: str = "00FF00") -> str:
    """Normalize '#RRGGBB', '0xRRGGBB', 'RRGGBB', or 'auto' into uppercase 6-char hex without prefix."""
    fallback = str(default or "00FF00").lstrip("#").upper()
    if fallback[:2] == "0X":
        fallback = fallback[2:]
    if len(fallback) != 6 or any(ch not in "0123456789ABCDEF" for ch in fallback):
        fallback = "00FF00"
    if not key_hex:
        return fallback
    raw = str(key_hex).strip()
    if not raw or raw.lower() == "auto":
        return fallback
    if raw.startswith("#"):
        raw = raw[1:]
    elif raw[:2].lower() == "0x":
        raw = raw[2:]
    raw = raw.upper()
    if len(raw) == 3 and all(ch in "0123456789ABCDEF" for ch in raw):
        raw = "".join(ch * 2 for ch in raw)
    if len(raw) == 6 and all(ch in "0123456789ABCDEF" for ch in raw):
        return raw
    return fallback


def prune_stale_foreground_cache(max_keep: int = 3) -> None:
    """Keep only the most recent `max_keep` cached transparent foreground `.mov` files to prevent disk exhaustion."""
    try:
        for folder, pattern in ((TEMP_DIR, "fg_*.mov"), (OUTPUTS_DIR, "transparent_subject_*.mov")):
            if not folder.is_dir():
                continue
            files = sorted(folder.glob(pattern), key=lambda p: p.stat().st_mtime, reverse=True)
            for stale in files[max_keep:]:
                try:
                    stale.unlink(missing_ok=True)
                except OSError:
                    pass
    except Exception as exc:
        logger.debug("Cache prune warning: %s", exc)


def detect_chroma_key_color(video_path: Path) -> Tuple[bool, str]:
    """Inspect multiple border patches (top-left, top-right, mid-left, mid-right) of `video_path`.

    Returns `(is_chroma_screen, hex_color_6chars)` — e.g. `(True, "00FF00")`.
    """
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        return False, "00FF00"
    try:
        ok, frame = cap.read()
        if not ok or frame is None:
            return False, "00FF00"
        h, w = frame.shape[:2]
        ps = max(8, min(36, w // 18, h // 18))
        patches: List[np.ndarray] = [
            frame[:ps, :ps],
            frame[:ps, w - ps :],
            frame[h // 4 : h // 4 + ps, :ps],
            frame[h // 4 : h // 4 + ps, w - ps :],
        ]
        valid_Greens: List[np.ndarray] = []
        valid_Blues: List[np.ndarray] = []
        for p in patches:
            med = np.median(p.reshape(-1, 3), axis=0)
            pb, pg, pr = float(med[0]), float(med[1]), float(med[2])
            if pg > 75 and pg > pr * 1.18 and pg > pb * 1.15:
                valid_Greens.append(med)
            elif pb > 75 and pb > pr * 1.18 and pb > pg * 1.15:
                valid_Blues.append(med)

        if valid_Greens:
            mean_bgr = np.median(np.array(valid_Greens), axis=0).astype(int)
            b, g, r = int(mean_bgr[0]), int(mean_bgr[1]), int(mean_bgr[2])
            return True, f"{r:02X}{g:02X}{b:02X}"
        if valid_Blues:
            mean_bgr = np.median(np.array(valid_Blues), axis=0).astype(int)
            b, g, r = int(mean_bgr[0]), int(mean_bgr[1]), int(mean_bgr[2])
            return True, f"{r:02X}{g:02X}{b:02X}"

        corners = np.concatenate([patches[0].reshape(-1, 3), patches[1].reshape(-1, 3)], axis=0)
        mean_bgr = np.median(corners, axis=0).astype(int)
        b, g, r = int(mean_bgr[0]), int(mean_bgr[1]), int(mean_bgr[2])
        is_green = (g > 85) and (g > r * 1.2) and (g > b * 1.18)
        is_blue = (b > 85) and (b > r * 1.2) and (b > g * 1.18)
        hex_str = f"{r:02X}{g:02X}{b:02X}"
        return bool(is_green or is_blue), hex_str
    finally:
        cap.release()


def _compute_shadow_key_hex(primary_hex: str) -> str:
    """Compute a darker shadow-green/blue companion key color to catch unevenly lit backdrop corners."""
    clean = primary_hex.lstrip("#").upper()
    if len(clean) != 6:
        clean = "00FF00"
    r = int(clean[0:2], 16)
    g = int(clean[2:4], 16)
    b = int(clean[4:6], 16)
    # Shadowed green screen corners typically have ~58% luminance of the main lit backdrop
    sr = max(0, min(255, int(round(r * 0.58))))
    sg = max(0, min(255, int(round(g * 0.58))))
    sb = max(0, min(255, int(round(b * 0.58))))
    return f"{sr:02X}{sg:02X}{sb:02X}"


def get_cached_foreground_path(foreground_id: Optional[str]) -> Optional[Path]:
    """Return the cached transparent `.mov` path for `foreground_id` if it exists and is valid."""
    if not foreground_id:
        return None
    safe_id = "".join(c for c in foreground_id if c.isalnum() or c in ("_", "-"))[:40]
    if not safe_id:
        return None
    cand = TEMP_DIR / f"fg_{safe_id}.mov"
    if cand.is_file() and cand.stat().st_size > 1024:
        return cand
    return None


def _hex_to_rgb_norm(hex_str: str, default: Tuple[float, float, float] = (0.5, 0.5, 0.5)) -> Tuple[float, float, float]:
    clean = (hex_str or "").strip().lstrip("#")
    if len(clean) == 6:
        try:
            return (
                int(clean[0:2], 16) / 255.0,
                int(clean[2:4], 16) / 255.0,
                int(clean[4:6], 16) / 255.0,
            )
        except ValueError:
            pass
    return default


def build_foreground_color_expr(
    fg_brightness: float = 0.0,
    fg_contrast: float = 0.0,
    fg_exposure: float = 0.0,
    fg_saturation: float = 0.0,
    fg_temperature: float = 0.0,
    fg_tint: float = 0.0,
    fg_highlights: float = 0.0,
    fg_shadows: float = 0.0,
    fg_depth_contrast: float = 0.0,
    fg_vibrance: float = 0.0,
    fg_highlight_color: str = "#FFF6E8",
    fg_shadow_color: str = "#16222F",
    fg_split_tone: float = 0.0,
    fg_ambient_hex: str = "#2A6F7F",
    fg_ambient_intensity: float = 0.0,
    fg_light_spill: float = 0.0,
    fg_atmosphere: float = 0.0,
) -> str:
    """Build an FFmpeg RGB color-matching & relighting filter chain for the foreground subject."""
    filters = []

    # 1. Brightness, Exposure, Contrast & Saturation/Vibrance via `eq`
    atmo_lift = max(0.0, float(fg_atmosphere)) * 0.08
    eff_bright = np.clip((fg_brightness + fg_exposure * 0.85 + atmo_lift) / 100.0, -0.45, 0.45)
    eff_contrast = np.clip(1.0 + (fg_contrast + fg_depth_contrast * 0.35 - atmo_lift * 0.6) / 100.0, 0.55, 1.65)
    eff_sat = np.clip(1.0 + (fg_saturation + fg_vibrance * 0.55) / 80.0, 0.35, 1.85)
    if abs(eff_bright) > 0.005 or abs(eff_contrast - 1.0) > 0.005 or abs(eff_sat - 1.0) > 0.005:
        filters.append(f"eq=brightness={eff_bright:.3f}:contrast={eff_contrast:.3f}:saturation={eff_sat:.3f}")

    # 2. Color Temperature, Tint, Highlights, Shadows, Split-Toning & Ambient Light Spill via `colorbalance`
    amb_r, amb_g, amb_b = _hex_to_rgb_norm(fg_ambient_hex, (0.35, 0.55, 0.65))
    hi_r, hi_g, hi_b = _hex_to_rgb_norm(fg_highlight_color, (1.0, 0.96, 0.90))
    sh_r, sh_g, sh_b = _hex_to_rgb_norm(fg_shadow_color, (0.09, 0.13, 0.18))

    amb_weight = np.clip((fg_ambient_intensity * 0.45 + fg_light_spill * 0.35) / 100.0, 0.0, 0.40) * 0.22
    split_weight = np.clip(fg_split_tone / 100.0, 0.0, 0.80) * 0.20

    rm = np.clip(fg_temperature / 140.0 + fg_tint / 220.0 + (amb_r - 0.5) * amb_weight, -0.35, 0.35)
    gm = np.clip(-fg_tint / 150.0 + fg_temperature / 420.0 + (amb_g - 0.5) * amb_weight, -0.35, 0.35)
    bm = np.clip(-fg_temperature / 140.0 + fg_tint / 220.0 + (amb_b - 0.5) * amb_weight, -0.35, 0.35)
    rh = np.clip(fg_highlights / 160.0 + rm * 0.4 + (hi_r - 0.5) * split_weight, -0.35, 0.35)
    gh = np.clip(fg_highlights / 160.0 + gm * 0.4 + (hi_g - 0.5) * split_weight, -0.35, 0.35)
    bh = np.clip(fg_highlights / 160.0 + bm * 0.4 + (hi_b - 0.5) * split_weight, -0.35, 0.35)
    rs = np.clip(fg_shadows / 160.0 + rm * 0.25 + (sh_r - 0.3) * split_weight, -0.35, 0.35)
    gs = np.clip(fg_shadows / 160.0 + gm * 0.25 + (sh_g - 0.3) * split_weight, -0.35, 0.35)
    bs = np.clip(fg_shadows / 160.0 + bm * 0.25 + (sh_b - 0.3) * split_weight, -0.35, 0.35)

    if any(abs(v) > 0.005 for v in (rm, gm, bm, rh, gh, bh, rs, gs, bs)):
        filters.append(
            f"colorbalance=rs={rs:.3f}:gs={gs:.3f}:bs={bs:.3f}:"
            f"rm={rm:.3f}:gm={gm:.3f}:bm={bm:.3f}:"
            f"rh={rh:.3f}:gh={gh:.3f}:bh={bh:.3f}"
        )

    return ("," + ",".join(filters)) if filters else ""


def _build_sharp_rgb_and_clean_matte_chain(
    input_label: str,
    out_rgb_label: str,
    out_matte_label: str,
    clean_hex: str,
    despill_type: str,
    similarity: float,
    blend: float,
    despill_mix: float,
    edge_choke: float,
    edge_blur: float,
    denoise: float,
    fg_color_expr: str = "",
    quality_mode: str = "high",
) -> str:
    """Split `input_label` into a 100% sharp RGB branch and a denoised, shadow-keyed, edge-refined alpha matte branch.

    Why this solves Problem 2 & Problem 3:
    - `[fg_raw]` is NEVER passed through `hqdn3d` or `gblur`, preserving 100% of original hair, skin,
      glasses, and fabric texture sharpness.
    - `[matte_src]` undergoes pre-key chroma denoising, primary + shadow-corner dual keying, temporal
      smoothing (`tmix`), small-hole morphological cleanup, halo choke (`lut`), and controlled edge
      anti-aliasing (`gblur`).
    """
    sim_clamped = max(0.01, min(0.50, float(similarity)))
    blend_clamped = max(0.005, min(0.30, float(blend)))
    spill_clamped = max(0.0, min(1.0, float(despill_mix)))
    choke_clamped = max(0.0, min(60.0, float(edge_choke)))
    # Keep edge feathering subtle (0.2 to 2.2 sigma) so edges are anti-aliased without looking blurry
    blur_clamped = max(0.15, min(2.2, float(edge_blur) * 0.75))
    denoise_clamped = max(0.0, min(5.0, float(denoise)))

    shadow_hex = _compute_shadow_key_hex(clean_hex)
    shadow_sim = max(0.04, min(0.28, sim_clamped * 0.72))
    shadow_blend = max(0.01, min(0.18, blend_clamped * 0.85))

    # Denoising is applied ONLY to `[matte_src]` so noise in the green screen doesn't cause pinhole chatter
    matte_denoise = (
        f"hqdn3d={max(1.2, denoise_clamped):.2f}:{max(1.2, denoise_clamped):.2f}:"
        f"{max(2.0, denoise_clamped * 1.8):.2f}:{max(2.0, denoise_clamped * 1.8):.2f},"
        if denoise_clamped > 0.05 or quality_mode in ("balanced", "high")
        else ""
    )

    # Morphological cleanup (dilation -> erosion closes tiny pinholes inside hair/glasses while smoothing jagged steps)
    morph_stage = "dilation=threshold0=35:coordinates=170,erosion=threshold0=25:coordinates=170," if quality_mode == "high" else ""

    # Gain factor for crisp alpha transition after choking green-spill fringe
    gain = 1.18 if choke_clamped > 5.0 else 1.08

    return (
        f"[{input_label}]split[fg_sharp_in][matte_src];"
        # Branch 1: Sharp RGB stream — zero spatial blur! Only color-accurate despill + optional scene grade
        f"[fg_sharp_in]format=gbrap,"
        f"despill=type={despill_type}:mix={spill_clamped:.2f}:expand=0.0,"
        f"format=rgba{fg_color_expr}[{out_rgb_label}];"
        # Branch 2: Dedicated Alpha Matte stream with shadow-corner keyer + temporal & morphological refinement
        f"[matte_src]{matte_denoise}"
        f"chromakey=0x{clean_hex}:{sim_clamped:.3f}:{blend_clamped:.3f},"
        f"chromakey=0x{shadow_hex}:{shadow_sim:.3f}:{shadow_blend:.3f},"
        f"format=rgba,alphaextract,"
        f"tmix=frames=3:weights='1 3 1',"
        f"{morph_stage}"
        f"lut=c0='clip((val-{choke_clamped:.1f})*{gain:.2f},0,255)',"
        f"gblur=sigma={blur_clamped:.2f}[{out_matte_label}]"
    )


def extract_greenscreen_transparent_video(
    video_path: Path,
    output_mov_path: Path,
    key_hex: Optional[str] = None,
    similarity: float = 0.16,
    blend: float = 0.05,
    despill_mix: float = 0.85,
    edge_choke: float = 18.0,
    edge_blur: float = 0.6,
    denoise: float = 1.5,
    quality_mode: str = "high",
    key_mode: str = "chroma",
    matte_path: Optional[Path] = None,
    ai_edge_refine: float = 0.0,
    ai_feather: float = 0.0,
) -> Tuple[Path, str, str, Dict[str, Any]]:
    """Phase 2 — Dedicated Background Removal ONLY (Chroma Key or AI RVM Matte).

    Removes the background without compositing a new one, generating a clean transparent
    foreground video (`.mov` with lossless RGBA alpha channel) while preserving 100% of
    the original video dimensions, frame rate, duration, sharpness, and audio stream.
    Caches the extracted transparent foreground under `foreground_id` for reuse.
    """
    from .cut_service import resolve_ffmpeg_binary

    prune_stale_foreground_cache(max_keep=2)

    # Probe original dimensions, fps, and duration — preserved 1:1 without resizing!
    cap = cv2.VideoCapture(str(video_path))
    orig_w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 1080)
    orig_h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 1920)
    orig_fps = float(cap.get(cv2.CAP_PROP_FPS) or 30.0)
    frame_cnt = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
    duration = round(frame_cnt / max(1.0, orig_fps), 3) if frame_cnt > 0 else 0.0
    cap.release()

    TEMP_DIR.mkdir(parents=True, exist_ok=True)
    output_mov_path.parent.mkdir(parents=True, exist_ok=True)
    fg_id = uuid.uuid4().hex[:12]
    cached_fg_path = TEMP_DIR / f"fg_{fg_id}.mov"

    eff_key_mode = (key_mode or "chroma").strip().lower()
    if eff_key_mode == "ai":
        resolved_matte = Path(matte_path) if matte_path is not None else None
        if resolved_matte is None or not resolved_matte.is_file():
            from .ai_matte_service import generate_ai_matte

            q_mode = quality_mode if quality_mode in ("fast", "balanced", "high") else "balanced"
            matte_info = generate_ai_matte(video_path, quality=q_mode)
            resolved_matte = Path(matte_info["matte_path"])

        refine_chain = build_ai_matte_refinement_expr(ai_edge_refine=ai_edge_refine, ai_feather=ai_feather)
        filter_complex = (
            f"[0:v]format=rgba[fg_rgb];"
            f"[1:v]crop={orig_w}:{orig_h}:0:0,format=gray{refine_chain}[matte];"
            f"[fg_rgb][matte]alphamerge,format=rgba[outv]"
        )
        input_args = ["-i", str(video_path), "-i", str(resolved_matte)]
        resolved_hex = "AIMATTE"
        despill_type = "none"
    else:
        is_detected, detected_hex = detect_chroma_key_color(video_path)
        auto_fallback = detected_hex if is_detected else "00FF00"
        resolved_hex = normalize_key_hex(key_hex, default=auto_fallback)

        g_val = int(resolved_hex[2:4], 16)
        b_val = int(resolved_hex[4:6], 16)
        despill_type = "blue" if b_val > g_val else "green"

        filter_complex = (
            _build_sharp_rgb_and_clean_matte_chain(
                input_label="0:v",
                out_rgb_label="fg_rgb",
                out_matte_label="matte",
                clean_hex=resolved_hex,
                despill_type=despill_type,
                similarity=similarity,
                blend=blend,
                despill_mix=despill_mix,
                edge_choke=edge_choke,
                edge_blur=edge_blur,
                denoise=denoise,
                fg_color_expr="",
                quality_mode=quality_mode,
            )
            + ";[fg_rgb][matte]alphamerge,format=rgba[outv]"
        )
        input_args = ["-i", str(video_path)]

    # Use lossless PNG-in-MOV (`-c:v png -pix_fmt rgba`) — preserves 100% lossless RGBA + original resolution
    # while being ~5-8x more compact on disk than uncompressed `qtrle`.
    cmd = [
        resolve_ffmpeg_binary(),
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        *input_args,
        "-filter_complex",
        filter_complex,
        "-map",
        "[outv]",
        "-map",
        "0:a?",
        "-c:v",
        "png",
        "-pix_fmt",
        "rgba",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        str(cached_fg_path),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if res.returncode != 0 or not cached_fg_path.is_file():
        cached_fg_path.unlink(missing_ok=True)
        raise RuntimeError(f"Transparent background extraction failed: {(res.stderr or '')[-400:]}")

    # Create a hardlink (zero extra disk usage!) or fallback copy to `output_mov_path`
    try:
        output_mov_path.unlink(missing_ok=True)
        os.link(cached_fg_path, output_mov_path)
    except OSError:
        shutil.copy2(cached_fg_path, output_mov_path)

    meta = {
        "width": orig_w,
        "height": orig_h,
        "fps": round(orig_fps, 2),
        "duration": duration,
        "key_mode": eff_key_mode,
        "despill_type": despill_type,
        "quality_mode": quality_mode,
        "codec": "png_rgba_lossless",
    }
    try:
        import json as _json
        (TEMP_DIR / f"fg_{fg_id}.json").write_text(_json.dumps(meta), encoding="utf-8")
    except Exception:
        pass
    return output_mov_path, (resolved_hex if eff_key_mode == "ai" else f"#{resolved_hex}"), fg_id, meta


def build_ai_matte_refinement_expr(
    *,
    ai_edge_refine: float = 0.0,
    ai_feather: float = 0.0,
) -> str:
    """Return optional FFmpeg filter suffix (starting with ',') refining a grayscale matte stream."""
    parts: List[str] = []
    refine = max(-50.0, min(50.0, float(ai_edge_refine)))
    if abs(refine) > 0.5:
        shift = refine * 0.8
        gain = 1.12 if refine > 0 else 1.05
        parts.append(f"lut=c0='clip((val-{shift:.2f})*{gain:.3f},0,255)'")
    feather = max(0.0, min(10.0, float(ai_feather)))
    if feather > 0.15:
        parts.append(f"gblur=sigma={feather:.2f}")
    return ("," + ",".join(parts)) if parts else ""


def _resolve_shadow_and_overlay_coords(
    *,
    shadow_opacity: float,
    shadow_blur: float,
    shadow_angle: float,
    shadow_distance: float,
    fg_pos_x: float,
    fg_pos_y: float,
    overlay_x: Optional[int],
    overlay_y: Optional[int],
) -> Tuple[float, float, str, str, str, str]:
    sh_alpha = max(0.05, min(0.85, float(shadow_opacity) / 100.0))
    sh_sigma = max(4.0, min(48.0, float(shadow_blur)))
    rad = math.radians(float(shadow_angle))
    dist = max(0.0, min(80.0, float(shadow_distance)))
    sh_dx = int(round(math.cos(rad) * dist))
    sh_dy = int(round(math.sin(rad) * dist))

    if overlay_x is not None and overlay_y is not None:
        ox_expr = str(int(overlay_x))
        oy_expr = str(int(overlay_y))
        sh_ox_expr = str(int(overlay_x) + sh_dx)
        sh_oy_expr = str(int(overlay_y) + sh_dy)
    else:
        ox_expr = f"(W-w)/2+({float(fg_pos_x):.2f}*W/100)"
        oy_expr = f"(H-h)/2+({float(fg_pos_y):.2f}*H/100)"
        sh_ox_expr = f"{ox_expr}+{sh_dx}"
        sh_oy_expr = f"{oy_expr}+{sh_dy}"
    return sh_alpha, sh_sigma, ox_expr, oy_expr, sh_ox_expr, sh_oy_expr


def _compose_matte_over_background_chain(
    *,
    rgb_label: str,
    matte_label: str,
    bg_label: str,
    output_label: str,
    enable_speaker_shadow: bool,
    shadow_opacity: float,
    shadow_blur: float,
    shadow_angle: float,
    shadow_distance: float,
    fg_pos_x: float,
    fg_pos_y: float,
    overlay_x: Optional[int] = None,
    overlay_y: Optional[int] = None,
) -> str:
    sh_alpha, sh_sigma, ox_expr, oy_expr, sh_ox_expr, sh_oy_expr = _resolve_shadow_and_overlay_coords(
        shadow_opacity=shadow_opacity,
        shadow_blur=shadow_blur,
        shadow_angle=shadow_angle,
        shadow_distance=shadow_distance,
        fg_pos_x=fg_pos_x,
        fg_pos_y=fg_pos_y,
        overlay_x=overlay_x,
        overlay_y=overlay_y,
    )
    if enable_speaker_shadow:
        return (
            f"[{matte_label}]split[matte][sh_src];"
            f"[sh_src]gblur=sigma={sh_sigma:.1f},lut=c0='val*{sh_alpha:.2f}'[sh_a];"
            f"[{rgb_label}]split[fg_rgb1][fg_sh_base];"
            f"[fg_sh_base]lutrgb=r=0:g=0:b=0[sh_black];"
            f"[sh_black][sh_a]alphamerge[shadow_layer];"
            f"[fg_rgb1][matte]alphamerge[keyed];"
            f"[{bg_label}][shadow_layer]overlay={sh_ox_expr}:{sh_oy_expr}:shortest=1:format=auto[bg_sh];"
            f"[bg_sh][keyed]overlay={ox_expr}:{oy_expr}:shortest=1:format=auto[{output_label}]"
        )
    return (
        f"[{rgb_label}][{matte_label}]alphamerge[keyed];"
        f"[{bg_label}][keyed]overlay={ox_expr}:{oy_expr}:shortest=1:format=auto[{output_label}]"
    )


def build_ai_matte_filter(
    *,
    fg_label: str = "fg_in",
    matte_label: str = "matte_in",
    bg_label: str = "bg",
    output_label: str = "speaker_comp",
    ai_edge_refine: float = 0.0,
    ai_feather: float = 0.0,
    enable_speaker_shadow: bool = True,
    shadow_opacity: float = 32.0,
    shadow_blur: float = 18.0,
    shadow_angle: float = 135.0,
    shadow_distance: float = 14.0,
    fg_pos_x: float = 0.0,
    fg_pos_y: float = 0.0,
    fg_color_expr: str = "",
    overlay_x: Optional[int] = None,
    overlay_y: Optional[int] = None,
) -> str:
    """Build FFmpeg filtergraph merging an external grayscale RVM AI matte onto foreground RGB + background."""
    refine_chain = build_ai_matte_refinement_expr(ai_edge_refine=ai_edge_refine, ai_feather=ai_feather)
    prep = (
        f"[{fg_label}]format=rgba{fg_color_expr}[fg_graded];"
        f"[{matte_label}]format=gray{refine_chain}[matte_raw];"
    )
    comp = _compose_matte_over_background_chain(
        rgb_label="fg_graded",
        matte_label="matte_raw",
        bg_label=bg_label,
        output_label=output_label,
        enable_speaker_shadow=enable_speaker_shadow,
        shadow_opacity=shadow_opacity,
        shadow_blur=shadow_blur,
        shadow_angle=shadow_angle,
        shadow_distance=shadow_distance,
        fg_pos_x=fg_pos_x,
        fg_pos_y=fg_pos_y,
        overlay_x=overlay_x,
        overlay_y=overlay_y,
    )
    return prep + comp


def build_chroma_key_filter(
    input_label: str = "0:v",
    bg_label: str = "bg",
    output_label: str = "speaker_comp",
    key_hex: str = "00FF00",
    similarity: float = 0.15,
    blend: float = 0.04,
    despill_type: str = "green",
    despill_mix: float = 0.85,
    edge_choke: float = 18.0,
    edge_blur: float = 0.6,
    denoise: float = 0.0,
    enable_speaker_shadow: bool = True,
    shadow_opacity: float = 32.0,
    shadow_blur: float = 18.0,
    shadow_angle: float = 135.0,
    shadow_distance: float = 14.0,
    fg_pos_x: float = 0.0,
    fg_pos_y: float = 0.0,
    fg_color_expr: str = "",
    already_keyed_alpha: bool = False,
    quality_mode: str = "high",
    overlay_x: Optional[int] = None,
    overlay_y: Optional[int] = None,
) -> str:
    """Build the high-sharpness FFmpeg chroma-key + despill + edge-cleanup + scene-matching filtergraph."""
    clean_hex = normalize_key_hex(key_hex)

    if already_keyed_alpha:
        # Input already has clean lossless RGBA alpha channel from Phase 2 (`extract_greenscreen_transparent_video`)
        prep = (
            f"[{input_label}]format=rgba,split[fg_rgb][fg_a];"
            f"[fg_a]alphaextract[matte_raw];"
            f"[fg_rgb]format=rgba{fg_color_expr}[fg_graded];"
        )
        return prep + _compose_matte_over_background_chain(
            rgb_label="fg_graded",
            matte_label="matte_raw",
            bg_label=bg_label,
            output_label=output_label,
            enable_speaker_shadow=enable_speaker_shadow,
            shadow_opacity=shadow_opacity,
            shadow_blur=shadow_blur,
            shadow_angle=shadow_angle,
            shadow_distance=shadow_distance,
            fg_pos_x=fg_pos_x,
            fg_pos_y=fg_pos_y,
            overlay_x=overlay_x,
            overlay_y=overlay_y,
        )

    base_chain = _build_sharp_rgb_and_clean_matte_chain(
        input_label=input_label,
        out_rgb_label="fg_graded",
        out_matte_label="matte_raw",
        clean_hex=clean_hex,
        despill_type=despill_type,
        similarity=similarity,
        blend=blend,
        despill_mix=despill_mix,
        edge_choke=edge_choke,
        edge_blur=edge_blur,
        denoise=denoise,
        fg_color_expr=fg_color_expr,
        quality_mode=quality_mode,
    )

    return base_chain + ";" + _compose_matte_over_background_chain(
        rgb_label="fg_graded",
        matte_label="matte_raw",
        bg_label=bg_label,
        output_label=output_label,
        enable_speaker_shadow=enable_speaker_shadow,
        shadow_opacity=shadow_opacity,
        shadow_blur=shadow_blur,
        shadow_angle=shadow_angle,
        shadow_distance=shadow_distance,
        fg_pos_x=fg_pos_x,
        fg_pos_y=fg_pos_y,
        overlay_x=overlay_x,
        overlay_y=overlay_y,
    )


def render_chromakey_studio_video(
    video_path: Path,
    output_path: Path,
    studio_theme: str = "room_teal_slats",
    key_hex: Optional[str] = None,
    similarity: float = 0.16,
    blend: float = 0.05,
    despill_mix: float = 0.85,
    edge_choke: float = 18.0,
    edge_blur: float = 0.6,
    denoise: float = 0.0,
    width: int = 1080,
    height: int = 1920,
    bg_blur: float = 8.0,
    bg_depth_blur: float = 0.0,
    bg_dim: float = -8.0,
    bg_brightness: float = 0.0,
    bg_contrast: float = 0.0,
    bg_saturation: float = 0.0,
    bg_warmth: float = 0.0,
    bg_tint: float = 0.0,
    bg_highlights: float = 0.0,
    bg_shadows: float = 0.0,
    bg_scale: float = 1.0,
    bg_pan_x: float = 0.0,
    bg_pan_y: float = 0.0,
    bg_rotation: float = 0.0,
    bg_fit_mode: str = "fill",
    bg_fit_color: str = "#090D16",
    bg_crop_top: float = 0.0,
    bg_crop_bottom: float = 0.0,
    bg_crop_left: float = 0.0,
    bg_crop_right: float = 0.0,
    bg_vignette: float = 15.0,
    bg_color_grading: str = "none",
    bg_cinematic_lighting: float = 0.0,
    bg_film_grain: float = 0.0,
    enable_speaker_shadow: bool = True,
    fg_brightness: float = 0.0,
    fg_contrast: float = 0.0,
    fg_exposure: float = 0.0,
    fg_saturation: float = 0.0,
    fg_temperature: float = 0.0,
    fg_tint: float = 0.0,
    fg_highlights: float = 0.0,
    fg_shadows: float = 0.0,
    fg_depth_contrast: float = 0.0,
    fg_shadow_opacity: float = 35.0,
    fg_shadow_blur: float = 18.0,
    fg_shadow_angle: float = 135.0,
    fg_shadow_distance: float = 14.0,
    fg_scale: float = 1.0,
    fg_pos_x: float = 0.0,
    fg_pos_y: float = 0.0,
    fg_vibrance: float = 0.0,
    fg_highlight_color: str = "#FFF6E8",
    fg_shadow_color: str = "#16222F",
    fg_split_tone: float = 0.0,
    fg_ambient_hex: str = "#2A6F7F",
    fg_ambient_intensity: float = 0.0,
    fg_light_spill: float = 0.0,
    fg_atmosphere: float = 0.0,
    foreground_id: Optional[str] = None,
    quality_mode: str = "high",
    fg_rotation: float = 0.0,
) -> Tuple[Path, str]:
    """Composite the extracted foreground subject over the customized background with AI Scene Matching."""
    from .background_engine import save_studio_background_png
    from .cut_service import resolve_ffmpeg_binary

    cached_fg = get_cached_foreground_path(foreground_id)
    using_cached_fg = cached_fg is not None and cached_fg.is_file()
    source_video = cached_fg if using_cached_fg else video_path

    # Probe source dimensions and native frame rate (reading cached sidecar JSON first if using PNG-in-MOV)
    orig_fps = 0.0
    orig_w = 0
    orig_h = 0
    if using_cached_fg and foreground_id:
        try:
            import json as _json
            meta_file = cached_fg.with_suffix(".json")
            if meta_file.is_file():
                meta_d = _json.loads(meta_file.read_text(encoding="utf-8"))
                orig_fps = float(meta_d.get("fps", 0.0))
                orig_w = int(meta_d.get("width", 0))
                orig_h = int(meta_d.get("height", 0))
        except Exception:
            pass
    cap_src = cv2.VideoCapture(str(source_video))
    if cap_src.isOpened():
        if orig_fps < 1.0 or orig_fps > 240.0:
            orig_fps = float(cap_src.get(cv2.CAP_PROP_FPS) or 30.0)
        if orig_w <= 0:
            orig_w = int(cap_src.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
        if orig_h <= 0:
            orig_h = int(cap_src.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
        cap_src.release()
    if orig_fps < 1.0 or orig_fps > 240.0:
        orig_fps = 30.0
    if orig_w <= 0 or orig_h <= 0:
        orig_w, orig_h = width, height

    is_detected, detected_hex = detect_chroma_key_color(video_path)
    auto_fallback = detected_hex if is_detected else "00FF00"
    resolved_hex = normalize_key_hex(key_hex, default=auto_fallback)

    r_val = int(resolved_hex[0:2], 16)
    g_val = int(resolved_hex[2:4], 16)
    b_val = int(resolved_hex[4:6], 16)
    despill_type = "blue" if b_val > g_val else "green"

    theme = studio_theme if studio_theme and studio_theme != "none" else "room_teal_slats"
    bg_png = save_studio_background_png(
        theme,
        width=width,
        height=height,
        blur=bg_blur,
        depth_blur=bg_depth_blur,
        dim=bg_dim,
        brightness=bg_brightness,
        contrast=bg_contrast,
        saturation=bg_saturation,
        warmth=bg_warmth,
        tint=bg_tint,
        highlights=bg_highlights,
        shadows=bg_shadows,
        scale=bg_scale,
        pan_x=bg_pan_x,
        pan_y=bg_pan_y,
        rotation=bg_rotation,
        fit_mode=bg_fit_mode,
        fit_color=bg_fit_color,
        crop_top=bg_crop_top,
        crop_bottom=bg_crop_bottom,
        crop_left=bg_crop_left,
        crop_right=bg_crop_right,
        vignette=bg_vignette,
        color_grading=bg_color_grading,
        cinematic_lighting=bg_cinematic_lighting,
        film_grain=bg_film_grain,
    )
    output_path.parent.mkdir(parents=True, exist_ok=True)

    fg_color_expr = build_foreground_color_expr(
        fg_brightness=fg_brightness,
        fg_contrast=fg_contrast,
        fg_exposure=fg_exposure,
        fg_saturation=fg_saturation,
        fg_temperature=fg_temperature,
        fg_tint=fg_tint,
        fg_highlights=fg_highlights,
        fg_shadows=fg_shadows,
        fg_depth_contrast=fg_depth_contrast,
        fg_vibrance=fg_vibrance,
        fg_highlight_color=fg_highlight_color,
        fg_shadow_color=fg_shadow_color,
        fg_split_tone=fg_split_tone,
        fg_ambient_hex=fg_ambient_hex,
        fg_ambient_intensity=fg_ambient_intensity,
        fg_light_spill=fg_light_spill,
        fg_atmosphere=fg_atmosphere,
    )

    fg_layout = compute_speaker_foreground_layout(
        src_w=orig_w,
        src_h=orig_h,
        seq_w=width,
        seq_h=height,
        fg_scale=float(fg_scale),
        pan_x=float(fg_pos_x),
        pan_y=float(fg_pos_y),
        rotation_deg=float(fg_rotation),
    )
    crf_val = "16" if quality_mode == "high" else ("18" if quality_mode == "balanced" else "20")
    preset_val = "medium" if quality_mode == "high" else "fast"
    ff_bin = resolve_ffmpeg_binary()

    if abs(float(fg_rotation)) > 1e-4:
        base_w = max(2, int(fg_layout["base_w"]))
        base_h = max(2, int(fg_layout["base_h"]))
        fg_mat = np.asarray(fg_layout["affine_matrix"], dtype=np.float64)
        bg_bgr = cv2.imread(str(bg_png))
        if bg_bgr is None:
            bg_bgr = np.zeros((height, width, 3), dtype=np.uint8)
        elif bg_bgr.shape[1] != width or bg_bgr.shape[0] != height:
            bg_bgr = cv2.resize(bg_bgr, (width, height), interpolation=cv2.INTER_AREA)

        if using_cached_fg:
            fg_extract_filter = f"[0:v]scale={base_w}:{base_h}:flags=lanczos,format=rgba{fg_color_expr},format=bgra[fgout]"
        else:
            base_chain = _build_sharp_rgb_and_clean_matte_chain(
                input_label="fg_scaled",
                out_rgb_label="fg_graded",
                out_matte_label="matte_raw",
                clean_hex=resolved_hex,
                despill_type=despill_type,
                similarity=similarity,
                blend=blend,
                despill_mix=despill_mix,
                edge_choke=edge_choke,
                edge_blur=edge_blur,
                denoise=denoise,
                fg_color_expr=fg_color_expr,
                quality_mode=quality_mode,
            )
            fg_extract_filter = (
                f"[0:v]scale={base_w}:{base_h}:flags=lanczos[fg_scaled];"
                f"{base_chain};"
                f"[fg_graded][matte_raw]alphamerge,format=bgra[fgout]"
            )

        dec_cmd = [
            ff_bin,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(source_video),
            "-filter_complex",
            fg_extract_filter,
            "-map",
            "[fgout]",
            "-r",
            f"{orig_fps:.3f}",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "bgra",
            "pipe:1",
        ]
        enc_cmd = [
            ff_bin,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "bgr24",
            "-s",
            f"{width}x{height}",
            "-r",
            f"{orig_fps:.3f}",
            "-i",
            "pipe:0",
            "-i",
            str(source_video),
            "-map",
            "0:v",
            "-map",
            "1:a?",
            "-c:v",
            "libx264",
            "-preset",
            preset_val,
            "-crf",
            crf_val,
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
            str(output_path),
        ]
        dec_proc = subprocess.Popen(dec_cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        enc_proc = subprocess.Popen(enc_cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
        assert dec_proc.stdout is not None and enc_proc.stdin is not None
        frame_bytes = base_w * base_h * 4
        sh_alpha = max(0.05, min(0.85, float(fg_shadow_opacity) / 100.0))
        sh_blur = max(3, int(round(float(fg_shadow_blur))) | 1)
        sh_rad = math.radians(float(fg_shadow_angle))
        sh_dist = max(0.0, min(80.0, float(fg_shadow_distance)))
        sh_dx = int(round(math.cos(sh_rad) * sh_dist))
        sh_dy = int(round(math.sin(sh_rad) * sh_dist))
        try:
            while True:
                buf = dec_proc.stdout.read(frame_bytes)
                if len(buf) < frame_bytes:
                    break
                fg_bgra = np.frombuffer(buf, dtype=np.uint8).reshape((base_h, base_w, 4))
                warped = warp_rgba_with_matrix(fg_bgra, fg_mat, width, height)
                alpha_f = warped[:, :, 3:4].astype(np.float32) / 255.0
                comp = bg_bgr.astype(np.float32)
                if enable_speaker_shadow and np.any(alpha_f > 0.02):
                    sh_map = np.roll(alpha_f[:, :, 0], shift=(sh_dy, sh_dx), axis=(0, 1))
                    if sh_blur > 3:
                        sh_map = cv2.GaussianBlur(sh_map, (sh_blur, sh_blur), 0)
                    sh_factor = np.clip(1.0 - sh_map[:, :, None] * sh_alpha, 0.0, 1.0)
                    comp = comp * sh_factor
                comp = warped[:, :, :3].astype(np.float32) * alpha_f + comp * (1.0 - alpha_f)
                enc_proc.stdin.write(np.clip(comp, 0, 255).astype(np.uint8).tobytes())
        finally:
            try:
                enc_proc.stdin.close()
            except Exception:
                pass
            dec_err = dec_proc.stderr.read() if dec_proc.stderr else b""
            enc_err = enc_proc.stderr.read() if enc_proc.stderr else b""
            dec_rc = dec_proc.wait()
            enc_rc = enc_proc.wait()
        if dec_rc != 0 or enc_rc != 0 or not output_path.is_file():
            err_tail = (dec_err + b"\n" + enc_err).decode("utf-8", errors="replace")[-500:]
            raise RuntimeError(f"Chroma-key rotated studio render failed: {err_tail}")
        return output_path, f"#{resolved_hex}"

    # Bottom-center anchor layout via normalized_layout.py (1:1 parity with live preview & VideoPipeline)
    fw = max(2, int(fg_layout["fitted_w"]))
    fh = max(2, int(fg_layout["fitted_h"]))
    ox = int(fg_layout["pos_x"])
    oy = int(fg_layout["pos_y"])
    ck_filter = (
        f"[0:v]scale={fw}:{fh}:flags=lanczos[fg_in];"
        f"[1:v]scale={width}:{height}:flags=lanczos[bg];"
        + build_chroma_key_filter(
            "fg_in",
            "bg",
            "outv",
            key_hex=resolved_hex,
            similarity=similarity,
            blend=blend,
            despill_type=despill_type,
            despill_mix=despill_mix,
            edge_choke=edge_choke,
            edge_blur=edge_blur,
            denoise=denoise,
            enable_speaker_shadow=enable_speaker_shadow,
            shadow_opacity=fg_shadow_opacity,
            shadow_blur=fg_shadow_blur,
            shadow_angle=fg_shadow_angle,
            shadow_distance=fg_shadow_distance,
            fg_pos_x=fg_pos_x,
            fg_pos_y=fg_pos_y,
            fg_color_expr=fg_color_expr,
            already_keyed_alpha=using_cached_fg,
            quality_mode=quality_mode,
            overlay_x=ox,
            overlay_y=oy,
        )
    )
    cmd = [
        ff_bin,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        str(source_video),
        "-framerate",
        f"{orig_fps:.3f}",
        "-loop",
        "1",
        "-i",
        str(bg_png),
        "-filter_complex",
        ck_filter,
        "-map",
        "[outv]",
        "-map",
        "0:a?",
        "-r",
        f"{orig_fps:.3f}",
        "-c:v",
        "libx264",
        "-preset",
        preset_val,
        "-crf",
        crf_val,
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        str(output_path),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if res.returncode != 0 or not output_path.is_file():
        raise RuntimeError(f"Chroma-key studio render failed: {(res.stderr or '')[-400:]}")
    return output_path, f"#{resolved_hex}"
