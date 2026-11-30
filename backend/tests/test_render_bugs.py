"""Regression tests for Green/Blue chroma background routing and Transparent .mov visual parity."""

from __future__ import annotations

import shutil
import subprocess
import unittest
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from app.config import STORAGE_DIR, TEMP_DIR
from app.models import (
    EnrichedSubtitleCue,
    RenderConfig,
    TimelineOverlayClipSpec,
    TimelineSpec,
    WordTiming,
)
from app.services.font_manager import FontManager
from app.services.frame_renderer import FrameRenderer
from app.services.video_pipeline import VideoPipeline


def _make_silent_wav(path: Path, duration: float = 1.2) -> None:
    import wave

    path.parent.mkdir(parents=True, exist_ok=True)
    sr = 16000
    nframes = int(sr * duration)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(b"\x00\x00" * nframes)


def test_transparent_frame_has_antialias_and_non_overlapping_word_boxes():
    fm = FontManager()
    font = fm.get_font("Almarai-ExtraBold", 76)
    reshaper = fm.get_reshaper("Almarai-ExtraBold")
    cfg = RenderConfig(
        transparent_bg=True,
        shadow_enabled=False,
        box_color_hex="#00FFFF",
        box_radius=12,
        box_padding_x=18,
        box_padding_y=8,
        stroke_width=7,
        width=1080,
        height=1920,
    )
    renderer = FrameRenderer(cfg, font, reshaper=reshaper)
    layout = renderer.layout_lines([["حاسبين", "تاعك", "على", "بالنا"]])

    # Word boxes with active highlight padding must maintain horizontal clearance from neighbours
    for i in range(layout.word_count):
        px1, _, px2, _ = layout.words[i].padded(cfg.box_padding_x, cfg.box_padding_y)
        for j in range(layout.word_count):
            if i == j or layout.words[i].line_index != layout.words[j].line_index:
                continue
            wx1, _, wx2, _ = (layout.words[j].x1, layout.words[j].y1, layout.words[j].x2, layout.words[j].y2)
            assert px2 < wx1 or px1 > wx2, f"Word {j} overlaps padded highlight box of word {i}"

    # Highlight box rounded corners must have anti-aliased semi-transparent pixels (0 < alpha < 255)
    img = renderer.render(layout, active_index=1, anim_frame=8)
    arr = np.asarray(img)
    x1, y1, x2, y2 = layout.words[1].padded(cfg.box_padding_x, cfg.box_padding_y)
    corner_patch = arr[max(0, y1) : max(0, y1) + 16, max(0, x1) : max(0, x1) + 16, 3]
    semi_alpha = int(np.sum((corner_patch > 0) & (corner_patch < 255)))
    assert semi_alpha > 0, "Expected anti-aliased alpha pixels on rounded highlight box corner"


def test_green_screen_export_renders_solid_green_and_transparent_renders_v3_overlay():
    work_dir = TEMP_DIR / "test_render_bugs_work"
    shutil.rmtree(work_dir, ignore_errors=True)
    work_dir.mkdir(parents=True, exist_ok=True)
    try:
        audio_path = work_dir / "voice.wav"
        _make_silent_wav(audio_path, duration=1.0)

        overlay_path = work_dir / "badge.png"
        badge = Image.new("RGBA", (120, 80), (255, 0, 128, 255))
        badge.save(overlay_path)

        cue = EnrichedSubtitleCue(
            index=1,
            start=0.05,
            end=0.95,
            text="اختبار العرض",
            words=[
                WordTiming(word="اختبار", start=0.05, end=0.5),
                WordTiming(word="العرض", start=0.5, end=0.95),
            ],
        )
        tl_spec = TimelineSpec(
            fps=15,
            width=360,
            height=640,
            duration_sec=1.0,
            background_clips=[],
            overlay_clips=[
                TimelineOverlayClipSpec(
                    id="ov1",
                    track_id="v3",
                    startFrame=0,
                    endFrame=15,
                    media_path=str(overlay_path),
                    x=50.0,
                    y=20.0,
                    scale=1.0,
                    opacity=1.0,
                    enabled=True,
                )
            ],
            track_visibility={"v1": True, "v2": True, "v3": True, "s1": True, "a1": True, "a2": True},
        )

        pipeline = VideoPipeline(FontManager())

        # 1. Green (.mp4) export with timeline_spec (no studio/V2 bg) must stay solid green #00FF00
        green_out = work_dir / "green_out.mp4"
        green_cfg = RenderConfig(
            width=360,
            height=640,
            fps=15,
            green_screen_hex="#00FF00",
            transparent_bg=False,
            shadow_enabled=False,
            studio_theme="none",
            font_size=36,
            box_padding_x=10,
            box_padding_y=4,
            box_radius=8,
            timeline=tl_spec,
        )
        pipeline.render_cues(audio_path=audio_path, cues=[cue], config=green_cfg, output_path=green_out)
        assert green_out.is_file() and green_out.stat().st_size > 0
        cap = cv2.VideoCapture(str(green_out))
        ok, frame_bgr = cap.read()
        cap.release()
        assert ok and frame_bgr is not None
        # Top-left corner pixel must be bright pure green (BGR), NOT room_teal_slats or dark navy
        b, g, r = [int(v) for v in frame_bgr[10, 10]]
        assert g > 230 and r < 25 and b < 25, f"Expected pure green corner pixel, got BGR={(b, g, r)}"

        # 2. Transparent (.mov) export must preserve alpha=0 corners AND composite V3 overlay
        mov_out = work_dir / "trans_out.mov"
        mov_cfg = green_cfg.model_copy(update={"transparent_bg": True})
        pipeline.render_cues(audio_path=audio_path, cues=[cue], config=mov_cfg, output_path=mov_out)
        assert mov_out.is_file() and mov_out.stat().st_size > 0

        from app.config import resolve_ffmpeg_binary

        probe_png = work_dir / "mov_frame0.png"
        subprocess.run(
            [
                resolve_ffmpeg_binary(),
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                str(mov_out),
                "-frames:v",
                "1",
                "-pix_fmt",
                "rgba",
                str(probe_png),
            ],
            check=True,
        )
        rgba = np.asarray(Image.open(probe_png).convert("RGBA"))
        assert int(rgba[5, 5, 3]) == 0, "Expected corner background pixel to be 100% transparent"
        # Top overlay region around y=20% (y~128) should contain opaque V3 badge pixels
        ov_region_alpha = rgba[80:176, 120:240, 3]
        assert int(np.max(ov_region_alpha)) == 255, "Expected V3 overlay to appear in transparent MOV"
    finally:
        shutil.rmtree(work_dir, ignore_errors=True)


class RenderBugsRegressionTest(unittest.TestCase):
    def test_transparent_frame_antialias_and_spacing(self) -> None:
        test_transparent_frame_has_antialias_and_non_overlapping_word_boxes()

    def test_green_screen_and_transparent_mov(self) -> None:
        test_green_screen_export_renders_solid_green_and_transparent_renders_v3_overlay()


if __name__ == "__main__":
    unittest.main()
