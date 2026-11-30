from __future__ import annotations

import math
import subprocess
import unittest
from pathlib import Path

import cv2
import numpy as np
from imageio_ffmpeg import get_ffmpeg_exe

from app.models import (
    EnrichedSubtitleCue,
    RenderConfig,
    SequenceConfig,
    TimelineBackgroundClipSpec,
    TimelineClipSpec,
    TimelineOverlayClipSpec,
    TimelineSpec,
    WordTiming,
)
from app.services.font_manager import FontManager
from app.services.matting_engine import extract_greenscreen_transparent_video
from app.services.normalized_layout import (
    compute_background_layout,
    compute_overlay_layout,
    compute_speaker_foreground_layout,
    compute_subtitle_y,
    warp_rgba_with_matrix,
)
from app.services.video_pipeline import VideoPipeline
from tests.conftest import (
    BackendTestCase,
    create_synthetic_mp4,
    managed_temp_dir,
)


def _decode_mp4_bt709(mp4_path: Path, width: int, height: int) -> list[np.ndarray]:
    """Decode BT.709 H.264 MP4 accurately via FFmpeg instead of cv2 (which assumes BT.601)."""
    cmd = [
        get_ffmpeg_exe(),
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        str(mp4_path),
        "-vf",
        "scale=in_color_matrix=bt709:in_range=tv:out_range=pc,format=bgr24",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "bgr24",
        "pipe:1",
    ]
    raw = subprocess.check_output(cmd)
    frame_bytes = width * height * 3
    count = len(raw) // frame_bytes
    arr = np.frombuffer(raw[: count * frame_bytes], dtype=np.uint8).reshape((count, height, width, 3))
    return [arr[i].copy() for i in range(count)]


def _decode_rgba_frame0(mov_path: Path, width: int, height: int) -> np.ndarray:
    cmd = [
        get_ffmpeg_exe(),
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        str(mov_path),
        "-vframes",
        "1",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgba",
        "pipe:1",
    ]
    raw = subprocess.check_output(cmd)
    return np.frombuffer(raw[: width * height * 4], dtype=np.uint8).reshape((height, width, 4)).copy()


def _compute_mse_psnr(ref_bgr: np.ndarray, test_bgr: np.ndarray, mask: np.ndarray) -> tuple[float, float]:
    diff = (ref_bgr.astype(np.float64) - test_bgr.astype(np.float64))[mask]
    mse = float(np.mean(diff * diff))
    if mse <= 1e-12:
        return 0.0, 100.0
    psnr = 10.0 * math.log10((255.0 * 255.0) / mse)
    return mse, psnr


def _render_canonical_reference_frame(
    *,
    bg_bgr: np.ndarray,
    bg_fit_mode: str,
    bg_rotation: float,
    bg_scale: float,
    bg_pan_x: float,
    bg_pan_y: float,
    bg_crops: tuple[float, float, float, float],
    fg_rgba: np.ndarray,
    fg_scale: float,
    fg_pan_x: float,
    fg_pan_y: float,
    fg_rotation: float,
    ov_rgba: np.ndarray,
    ov_x: float,
    ov_y: float,
    ov_scale: float,
    ov_opacity: float,
    seq_w: int,
    seq_h: int,
) -> np.ndarray:
    """Compose canonical reference frame using shared normalized_layout geometry."""
    # 1. Background crop -> warpAffine via compute_background_layout
    crop_top, crop_bottom, crop_left, crop_right = bg_crops
    bg_layout = compute_background_layout(
        src_w=bg_bgr.shape[1],
        src_h=bg_bgr.shape[0],
        seq_w=seq_w,
        seq_h=seq_h,
        fit_mode=bg_fit_mode,
        user_scale=bg_scale,
        pan_x=bg_pan_x,
        pan_y=bg_pan_y,
        rotation_deg=bg_rotation,
        crop_top=crop_top,
        crop_bottom=crop_bottom,
        crop_left=crop_left,
        crop_right=crop_right,
    )
    cr = bg_layout["crop_rect"]
    cropped_bg = bg_bgr[
        int(cr["y"]) : int(cr["y"] + cr["height"]),
        int(cr["x"]) : int(cr["x"] + cr["width"]),
    ]
    fitted_bg = cv2.resize(
        cropped_bg,
        (max(1, int(bg_layout["fitted_w"])), max(1, int(bg_layout["fitted_h"]))),
        interpolation=cv2.INTER_LANCZOS4,
    )
    mat_bg = np.asarray(bg_layout["affine_matrix"], dtype=np.float64)
    canvas_bgr = cv2.warpAffine(
        fitted_bg,
        mat_bg,
        (seq_w, seq_h),
        flags=cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=(0, 0, 0),
    )

    # 2. Foreground speaker RGBA warped with normalized_layout matrix
    fg_layout = compute_speaker_foreground_layout(
        src_w=fg_rgba.shape[1],
        src_h=fg_rgba.shape[0],
        seq_w=seq_w,
        seq_h=seq_h,
        fg_scale=fg_scale,
        pan_x=fg_pan_x,
        pan_y=fg_pan_y,
        rotation_deg=fg_rotation,
    )
    base_w = int(fg_layout["base_w"])
    base_h = int(fg_layout["base_h"])
    fg_scaled = cv2.resize(fg_rgba, (base_w, base_h), interpolation=cv2.INTER_LANCZOS4)
    warped_fg_rgba = warp_rgba_with_matrix(fg_scaled, fg_layout["affine_matrix"], seq_w, seq_h)

    fg_a = warped_fg_rgba[:, :, 3:4].astype(np.float32) / 255.0
    fg_bgr_warped = cv2.cvtColor(warped_fg_rgba[:, :, :3], cv2.COLOR_RGB2BGR).astype(np.float32)
    canvas_f = canvas_bgr.astype(np.float32) * (1.0 - fg_a) + fg_bgr_warped * fg_a

    # 3. V3 Overlay compositing via compute_overlay_layout
    ov_layout = compute_overlay_layout(
        seq_w=seq_w,
        seq_h=seq_h,
        x_percent=ov_x,
        y_percent=ov_y,
        scale=ov_scale,
        rotation_deg=0.0,
        opacity=ov_opacity,
        src_w=ov_rgba.shape[1],
        src_h=ov_rgba.shape[0],
    )
    ov_w = max(1, int(ov_layout["width"]))
    ov_h = max(1, int(ov_layout["height"]))
    px = int(ov_layout["pos_x"])
    py = int(ov_layout["pos_y"])
    ov_resized = cv2.resize(ov_rgba, (ov_w, ov_h), interpolation=cv2.INTER_AREA)

    x0 = max(0, px)
    y0 = max(0, py)
    x1 = min(seq_w, px + ov_w)
    y1 = min(seq_h, py + ov_h)
    if x1 > x0 and y1 > y0:
        crop_ov = ov_resized[y0 - py : y1 - py, x0 - px : x1 - px]
        ov_a = (crop_ov[:, :, 3:4].astype(np.float32) / 255.0) * float(ov_layout["opacity"])
        ov_bgr_patch = crop_ov[:, :, :3].astype(np.float32)  # cv2.imread BGRA -> BGR in :3
        canvas_f[y0:y1, x0:x1] = canvas_f[y0:y1, x0:x1] * (1.0 - ov_a) + ov_bgr_patch * ov_a

    return np.clip(np.round(canvas_f), 0, 255).astype(np.uint8)


class TestPSNRParity(BackendTestCase):
    """TASK-M6-06 / §9.1 Render-to-Preview PSNR Parity Validation (PSNR > 32.0 dB, MSE < 35.0)."""

    def test_rendered_mp4_matches_normalized_layout_reference_above_32db(self) -> None:
        seq_w, seq_h, fps = 720, 1280, 30
        with managed_temp_dir("psnr_parity_") as tmp:
            # 1. Crisp geometric landscape background PNG
            bg_bgr = np.zeros((480, 640, 3), dtype=np.uint8)
            bg_bgr[:240, :320] = (180, 80, 40)
            bg_bgr[:240, 320:] = (45, 130, 195)
            bg_bgr[240:, :320] = (60, 165, 120)
            bg_bgr[240:, 320:] = (140, 75, 175)
            bg_png = tmp / "bg_quad.png"
            cv2.imwrite(str(bg_png), bg_bgr)

            # 2. Pure green-screen speaker video (subject anchored bottom-center, no moving bar)
            speaker_mp4 = create_synthetic_mp4(
                tmp / "spk_gs.mp4",
                duration_s=0.6,
                fps=fps,
                width=540,
                height=960,
                green_screen_subject=True,
                bar_bgr=None,
                moving_bar=False,
                with_audio=True,
                audio_freq_hz=300.0,
            )

            # Extract keyed RGBA speaker via matting_engine for canonical reference comparison
            fg_mov_path, fg_cache_id, _, _ = extract_greenscreen_transparent_video(
                speaker_mp4,
                tmp / "fg_extract.mov",
                similarity=0.18,
                blend=0.0,
                despill_mix=0.0,
                edge_choke=0.0,
                edge_blur=0.1,
                denoise=0.0,
                quality_mode="fast",
            )
            fg_rgba_frame0 = _decode_rgba_frame0(fg_mov_path, 540, 960)

            # 3. Crisp RGBA V3 overlay PNG
            ov_bgra = np.full((180, 180, 4), (200, 90, 230, 255), dtype=np.uint8)
            ov_png = tmp / "ov_block.png"
            cv2.imwrite(str(ov_png), ov_bgra)

            # Subtitle cue placed in bottom-safe zone at 82% height so we mask safe band per §9.1
            sub_y_info = compute_subtitle_y(82.0, seq_h, seq_w)
            sub_y = int(sub_y_info["y"])

            bg_rot = -15.0
            bg_scale = 1.05
            bg_pan_x = 4.0
            bg_pan_y = -2.0
            bg_crops = (5.0, 5.0, 10.0, 10.0)
            fg_rot = 8.0
            fg_scale = 0.85
            fg_pan_x = 2.0
            fg_pan_y = 0.0
            ov_x, ov_y, ov_scale, ov_opacity = 78.0, 20.0, 1.0, 0.85

            tl = TimelineSpec(
                sequence_config=SequenceConfig(aspect_ratio="9:16", width=seq_w, height=seq_h, fps=fps),
                speaker_clips=[
                    TimelineClipSpec(
                        id="spk_psnr",
                        track_id="v1",
                        startFrame=0,
                        endFrame=18,
                        sourceIn=0.0,
                        sourceOut=0.6,
                        media_path=str(speaker_mp4),
                    )
                ],
                background_clips=[
                    TimelineBackgroundClipSpec(
                        id="bg_psnr",
                        track_id="v2",
                        startFrame=0,
                        endFrame=18,
                        media_path=str(bg_png),
                        fit_mode="fit",
                        rotation=bg_rot,
                        scale=bg_scale,
                        pan_x=bg_pan_x,
                        pan_y=bg_pan_y,
                        crop_top=bg_crops[0],
                        crop_bottom=bg_crops[1],
                        crop_left=bg_crops[2],
                        crop_right=bg_crops[3],
                    )
                ],
                overlay_clips=[
                    TimelineOverlayClipSpec(
                        id="ov_psnr",
                        track_id="v3",
                        startFrame=0,
                        endFrame=18,
                        media_path=str(ov_png),
                        x=ov_x,
                        y=ov_y,
                        scale=ov_scale,
                        opacity=ov_opacity,
                    )
                ],
                track_visibility={"v1": True, "v2": True, "v3": True, "s1": True, "a1": True},
            )
            cfg = RenderConfig(
                width=seq_w,
                height=seq_h,
                fps=fps,
                y_position=sub_y,
                font_size=40,
                horizontal_margin=48,
                enable_chroma_key=True,
                enable_auto_zoom=False,
                enable_speaker_video=True,
                enable_speaker_shadow=False,
                enable_sfx=False,
                chroma_similarity=0.18,
                chroma_blend=0.0,
                chroma_spill=0.0,
                chroma_choke=0.0,
                chroma_blur=0.1,
                bg_vignette=0.0,
                fg_scale=fg_scale,
                fg_pos_x=fg_pan_x,
                fg_pos_y=fg_pan_y,
                fg_rotation=fg_rot,
                studio_theme="room_teal_slats",
                timeline=tl,
            )
            cue = EnrichedSubtitleCue(
                index=0,
                start=0.0,
                end=0.6,
                text="PARITY CHECK",
                words=[
                    WordTiming(word="PARITY", start=0.0, end=0.3),
                    WordTiming(word="CHECK", start=0.3, end=0.6),
                ],
            )

            out_mp4 = tmp / "parity_render.mp4"
            pipeline = VideoPipeline(FontManager())
            try:
                pipeline.render_cues(speaker_mp4, [cue], cfg, out_mp4)
            finally:
                from app.services.matting_engine import get_cached_foreground_path

                cached_mov = get_cached_foreground_path(fg_cache_id)
                if cached_mov is not None:
                    cached_mov.unlink(missing_ok=True)

            rendered_frames = _decode_mp4_bt709(out_mp4, seq_w, seq_h)
            self.assertGreaterEqual(len(rendered_frames), 12)

            ref_bgr = _render_canonical_reference_frame(
                bg_bgr=bg_bgr,
                bg_fit_mode="fit",
                bg_rotation=bg_rot,
                bg_scale=bg_scale,
                bg_pan_x=bg_pan_x,
                bg_pan_y=bg_pan_y,
                bg_crops=bg_crops,
                fg_rgba=fg_rgba_frame0,
                fg_scale=fg_scale,
                fg_pan_x=fg_pan_x,
                fg_pan_y=fg_pan_y,
                fg_rotation=fg_rot,
                ov_rgba=ov_bgra,
                ov_x=ov_x,
                ov_y=ov_y,
                ov_scale=ov_scale,
                ov_opacity=ov_opacity,
                seq_w=seq_w,
                seq_h=seq_h,
            )

            # Mask safe subtitle band (y around sub_y) per §9.1 parity spec
            mask = np.ones((seq_h, seq_w), dtype=bool)
            band_top = max(0, sub_y - 90)
            band_bot = min(seq_h, sub_y + 90)
            mask[band_top:band_bot, :] = False

            sample_indices = [1, len(rendered_frames) // 2, len(rendered_frames) - 2]
            psnrs = []
            mses = []
            for idx in sample_indices:
                mse, psnr = _compute_mse_psnr(ref_bgr, rendered_frames[idx], mask)
                mses.append(mse)
                psnrs.append(psnr)
            mean_mse = float(np.mean(mses))
            mean_psnr = float(np.mean(psnrs))
            print(
                f"[PSNR_PARITY] samples={sample_indices} mean_psnr_db={mean_psnr:.2f} "
                f"mean_mse={mean_mse:.2f} per_frame_psnr={[round(p, 2) for p in psnrs]}"
            )
            self.assertGreater(mean_psnr, 32.0, f"PSNR below 32.0 dB: {mean_psnr:.2f}")
            self.assertLess(mean_mse, 35.0, f"MSE above 35.0: {mean_mse:.2f}")

    def test_ai_matte_rendered_mp4_matches_canonical_reference_above_32db(self) -> None:
        seq_w, seq_h, fps, total_frames = 720, 1280, 30, 18
        src_w, src_h = 540, 960
        with managed_temp_dir("psnr_ai_matte_") as tmp:
            bg_bgr = np.zeros((480, 640, 3), dtype=np.uint8)
            bg_bgr[:240, :320] = (180, 80, 40)
            bg_bgr[:240, 320:] = (45, 130, 195)
            bg_bgr[240:, :320] = (60, 165, 120)
            bg_bgr[240:, 320:] = (140, 75, 175)
            bg_png = tmp / "bg_quad.png"
            cv2.imwrite(str(bg_png), bg_bgr)

            # Non-green-screen studio speaker with a green shirt inside the subject silhouette
            frame_bgr = np.full((src_h, src_w, 3), (55, 42, 38), dtype=np.uint8)
            frame_bgr[200:500, 165:375] = (160, 190, 235)  # skin tone upper subject
            frame_bgr[500:860, 135:405] = (40, 210, 45)    # bright green jacket inside foreground

            speaker_mp4 = tmp / "spk_non_gs.mp4"
            subprocess.run(
                [
                    get_ffmpeg_exe(),
                    "-y",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-f",
                    "rawvideo",
                    "-pix_fmt",
                    "bgr24",
                    "-s",
                    f"{src_w}x{src_h}",
                    "-r",
                    str(fps),
                    "-i",
                    "pipe:0",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "ultrafast",
                    "-crf",
                    "12",
                    "-pix_fmt",
                    "yuv420p",
                    str(speaker_mp4),
                ],
                input=frame_bgr.tobytes() * total_frames,
                check=True,
            )

            alpha_u8 = np.zeros((src_h, src_w), dtype=np.uint8)
            alpha_u8[200:500, 165:375] = 255
            alpha_u8[500:860, 135:405] = 255
            matte_mp4 = tmp / "spk_matte.mp4"
            subprocess.run(
                [
                    get_ffmpeg_exe(),
                    "-y",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-f",
                    "rawvideo",
                    "-pix_fmt",
                    "gray",
                    "-s",
                    f"{src_w}x{src_h}",
                    "-r",
                    str(fps),
                    "-i",
                    "pipe:0",
                    "-vf",
                    "scale=in_range=full:out_range=tv,format=yuv420p",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "ultrafast",
                    "-crf",
                    "10",
                    "-pix_fmt",
                    "yuv420p",
                    "-color_range",
                    "tv",
                    str(matte_mp4),
                ],
                input=alpha_u8.tobytes() * total_frames,
                check=True,
            )

            fg_mov_path, used_hex, fg_cache_id, extract_meta = extract_greenscreen_transparent_video(
                speaker_mp4,
                tmp / "fg_ai_extract.mov",
                key_mode="ai",
                matte_path=matte_mp4,
                quality_mode="fast",
            )
            self.assertEqual(used_hex, "AIMATTE")
            self.assertEqual(extract_meta["key_mode"], "ai")
            fg_rgba_frame0 = _decode_rgba_frame0(fg_mov_path, src_w, src_h)
            try:
                from app.services.matting_engine import get_cached_foreground_path

                cached_mov = get_cached_foreground_path(fg_cache_id)
                if cached_mov is not None:
                    cached_mov.unlink(missing_ok=True)
            except Exception:
                pass

            # Verify AI matte preserved the green jacket RGB without chroma despill
            r_j, g_j, b_j, a_j = [int(v) for v in fg_rgba_frame0[650, 270]]
            self.assertGreater(g_j, 170)
            self.assertLess(r_j, 90)
            self.assertLess(b_j, 90)
            self.assertEqual(a_j, 255)
            self.assertEqual(int(fg_rgba_frame0[80, 60, 3]), 0)

            ov_bgra = np.full((180, 180, 4), (200, 90, 230, 255), dtype=np.uint8)
            ov_png = tmp / "ov_block.png"
            cv2.imwrite(str(ov_png), ov_bgra)

            sub_y_info = compute_subtitle_y(82.0, seq_h, seq_w)
            sub_y = int(sub_y_info["y"])
            bg_rot, bg_scale, bg_pan_x, bg_pan_y = -15.0, 1.05, 4.0, -2.0
            bg_crops = (5.0, 5.0, 10.0, 10.0)
            fg_scale, fg_pan_x, fg_pan_y = 0.85, 2.0, 0.0
            ov_x, ov_y, ov_scale, ov_opacity = 78.0, 20.0, 1.0, 0.85

            pipeline = VideoPipeline(FontManager())
            cue = EnrichedSubtitleCue(
                index=0,
                start=0.0,
                end=0.6,
                text="AI MATTE",
                words=[
                    WordTiming(word="AI", start=0.0, end=0.3),
                    WordTiming(word="MATTE", start=0.3, end=0.6),
                ],
            )
            mask = np.ones((seq_h, seq_w), dtype=bool)
            mask[max(0, sub_y - 90) : min(seq_h, sub_y + 90), :] = False

            for fg_rot in (0.0, 8.0):
                tl = TimelineSpec(
                    sequence_config=SequenceConfig(aspect_ratio="9:16", width=seq_w, height=seq_h, fps=fps),
                    speaker_clips=[
                        TimelineClipSpec(
                            id="spk_ai_psnr",
                            track_id="v1",
                            startFrame=0,
                            endFrame=total_frames,
                            sourceIn=0.0,
                            sourceOut=0.6,
                            media_path=str(speaker_mp4),
                            key_mode="ai",
                            matte_path=str(matte_mp4),
                        )
                    ],
                    background_clips=[
                        TimelineBackgroundClipSpec(
                            id="bg_ai_psnr",
                            track_id="v2",
                            startFrame=0,
                            endFrame=total_frames,
                            media_path=str(bg_png),
                            fit_mode="fit",
                            rotation=bg_rot,
                            scale=bg_scale,
                            pan_x=bg_pan_x,
                            pan_y=bg_pan_y,
                            crop_top=bg_crops[0],
                            crop_bottom=bg_crops[1],
                            crop_left=bg_crops[2],
                            crop_right=bg_crops[3],
                        )
                    ],
                    overlay_clips=[
                        TimelineOverlayClipSpec(
                            id="ov_ai_psnr",
                            track_id="v3",
                            startFrame=0,
                            endFrame=total_frames,
                            media_path=str(ov_png),
                            x=ov_x,
                            y=ov_y,
                            scale=ov_scale,
                            opacity=ov_opacity,
                        )
                    ],
                    track_visibility={"v1": True, "v2": True, "v3": True, "s1": True, "a1": True},
                )
                cfg = RenderConfig(
                    width=seq_w,
                    height=seq_h,
                    fps=fps,
                    y_position=sub_y,
                    font_size=40,
                    horizontal_margin=48,
                    enable_chroma_key=False,
                    enable_auto_zoom=False,
                    enable_speaker_video=True,
                    enable_speaker_shadow=False,
                    enable_sfx=False,
                    bg_vignette=0.0,
                    fg_scale=fg_scale,
                    fg_pos_x=fg_pan_x,
                    fg_pos_y=fg_pan_y,
                    fg_rotation=fg_rot,
                    studio_theme="room_teal_slats",
                    timeline=tl,
                )

                out_mp4 = tmp / f"ai_parity_rot_{int(fg_rot)}.mp4"
                pipeline.render_cues(speaker_mp4, [cue], cfg, out_mp4)
                rendered_frames = _decode_mp4_bt709(out_mp4, seq_w, seq_h)
                self.assertGreaterEqual(len(rendered_frames), 12)

                ref_bgr = _render_canonical_reference_frame(
                    bg_bgr=bg_bgr,
                    bg_fit_mode="fit",
                    bg_rotation=bg_rot,
                    bg_scale=bg_scale,
                    bg_pan_x=bg_pan_x,
                    bg_pan_y=bg_pan_y,
                    bg_crops=bg_crops,
                    fg_rgba=fg_rgba_frame0,
                    fg_scale=fg_scale,
                    fg_pan_x=fg_pan_x,
                    fg_pan_y=fg_pan_y,
                    fg_rotation=fg_rot,
                    ov_rgba=ov_bgra,
                    ov_x=ov_x,
                    ov_y=ov_y,
                    ov_scale=ov_scale,
                    ov_opacity=ov_opacity,
                    seq_w=seq_w,
                    seq_h=seq_h,
                )

                sample_indices = [1, len(rendered_frames) // 2, len(rendered_frames) - 2]
                psnrs = []
                mses = []
                for idx in sample_indices:
                    mse, psnr = _compute_mse_psnr(ref_bgr, rendered_frames[idx], mask)
                    mses.append(mse)
                    psnrs.append(psnr)
                mean_mse = float(np.mean(mses))
                mean_psnr = float(np.mean(psnrs))
                print(
                    f"[AI_MATTE_PSNR_PARITY rot={fg_rot}] samples={sample_indices} "
                    f"mean_psnr_db={mean_psnr:.2f} mean_mse={mean_mse:.2f}"
                )
                self.assertGreater(mean_psnr, 32.0, f"AI Matte PSNR below 32.0 dB (rot={fg_rot}): {mean_psnr:.2f}")
                self.assertLess(mean_mse, 35.0, f"AI Matte MSE above 35.0 (rot={fg_rot}): {mean_mse:.2f}")


if __name__ == "__main__":
    unittest.main()
