from __future__ import annotations

import shutil
import subprocess
import unittest
import uuid
from pathlib import Path

import cv2
import numpy as np

from app.main import BACKGROUNDS_DIR, TEMP_DIR
from app.models import (
    EnrichedSubtitleCue,
    RenderConfig,
    SequenceConfig,
    TimelineAudioClipSpec,
    TimelineBackgroundClipSpec,
    TimelineClipSpec,
    TimelineSpec,
    WordTiming,
)
from app.services.background_engine import (
    build_studio_background,
    build_studio_background_at_time,
    render_background_timeline_video,
    resolve_background_media_path,
)
from app.services.font_manager import FontManager
from app.services.matting_engine import render_chromakey_studio_video
from app.services.video_pipeline import VideoPipeline
from tests.conftest import (
    BackendTestCase,
    create_synthetic_mp4,
    create_synthetic_wav,
    get_ffmpeg_exe,
)


def _create_blue_screen_mp4(
    output_path: Path,
    duration_s: float = 0.6,
    fps: int = 15,
    width: int = 360,
    height: int = 640,
) -> Path:
    """Create a synthetic pure-blue (#0000FF) speaker video with a centered red/skin subject."""
    ffmpeg_exe = get_ffmpeg_exe()
    total_frames = max(1, int(round(duration_s * fps)))
    cmd = [
        ffmpeg_exe,
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "rawvideo",
        "-vcodec",
        "rawvideo",
        "-pix_fmt",
        "bgr24",
        "-s",
        f"{width}x{height}",
        "-r",
        str(fps),
        "-i",
        "-",
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        str(output_path),
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    assert proc.stdin is not None
    try:
        for _ in range(total_frames):
            frame = np.empty((height, width, 3), dtype=np.uint8)
            frame[:, :] = (255, 0, 0)  # Pure BGR blue (#0000FF RGB)
            subj_w = width // 3
            subj_h = height // 2
            x0 = (width - subj_w) // 2
            y0 = height - subj_h
            cv2.rectangle(frame, (x0, y0), (x0 + subj_w, height), (40, 80, 210), thickness=-1)
            cv2.circle(frame, (width // 2, y0 + subj_h // 4), subj_w // 4, (175, 195, 225), thickness=-1)
            proc.stdin.write(frame.tobytes())
        proc.stdin.close()
        stderr_bytes = proc.stderr.read() if proc.stderr is not None else b""
        rc = proc.wait(timeout=60)
    except Exception:
        proc.kill()
        proc.wait()
        raise
    finally:
        for pipe in (proc.stdin, proc.stdout, proc.stderr):
            if pipe is not None:
                try:
                    pipe.close()
                except OSError:
                    pass
    if rc != 0:
        raise RuntimeError(f"FFmpeg blue-screen MP4 failed: {stderr_bytes.decode(errors='ignore')}")
    return output_path


def _write_vivid_bg_png(output_path: Path, width: int = 640, height: int = 360) -> Path:
    """Create a bright, non-black custom PNG background with distinct color blocks."""
    img = np.zeros((height, width, 3), dtype=np.uint8)
    img[:, :] = (50, 145, 245)  # Vivid BGR orange
    cv2.rectangle(img, (0, 0), (width // 2, height // 2), (220, 75, 210), thickness=-1)  # Magenta quadrant
    cv2.rectangle(img, (width // 3, height // 3), (2 * width // 3, 2 * height // 3), (240, 200, 60), thickness=-1)
    ok = cv2.imwrite(str(output_path), img)
    if not ok:
        raise RuntimeError(f"Failed writing test PNG: {output_path}")
    return output_path


def _decode_mp4_frames(video_path: Path) -> list[np.ndarray]:
    """Read all BGR frames from an MP4 file."""
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        raise RuntimeError(f"Unable to open rendered video: {video_path}")
    frames: list[np.ndarray] = []
    try:
        while True:
            ok, frame = cap.read()
            if not ok or frame is None:
                break
            frames.append(frame)
    finally:
        cap.release()
    return frames


class TestBugfixesRegression(BackendTestCase):
    """Backend regression suite covering BUG 1 (backgrounds + chroma key), audio-only theme, and BUG 3 TimelineSpec."""

    def test_resolve_background_media_path_all_forms(self) -> None:
        tmp = self.make_temp_dir("bg_resolve_")
        BACKGROUNDS_DIR.mkdir(parents=True, exist_ok=True)
        unique_name = f"test_bg_{uuid.uuid4().hex[:8]}.png"
        bg_in_store = BACKGROUNDS_DIR / unique_name
        bg_in_tmp = tmp / "direct_scene.png"

        try:
            _write_vivid_bg_png(bg_in_store, 320, 180)
            _write_vivid_bg_png(bg_in_tmp, 320, 180)

            p_url = resolve_background_media_path(
                "room_teal_slats",
                media_path=f"/api/backgrounds/file/{unique_name}",
            )
            self.assertIsNotNone(p_url)
            self.assertEqual(p_url.resolve(), bg_in_store.resolve())

            p_file = resolve_background_media_path(f"file:{unique_name}")
            self.assertIsNotNone(p_file)
            self.assertEqual(p_file.resolve(), bg_in_store.resolve())

            p_raw = resolve_background_media_path("none", media_path=str(bg_in_tmp))
            self.assertIsNotNone(p_raw)
            self.assertEqual(p_raw.resolve(), bg_in_tmp.resolve())

            for builtin in ("room_teal_slats", "room_navy_lounge", "room_warm_office"):
                p_builtin = resolve_background_media_path(builtin)
                self.assertIsNotNone(p_builtin, f"Built-in room {builtin} resolved to None")
                self.assertTrue(p_builtin.is_file(), f"Missing built-in room file: {p_builtin}")
                loaded = cv2.imread(str(p_builtin))
                self.assertIsNotNone(loaded)
                self.assertGreater(float(np.mean(loaded)), 5.0)
        finally:
            if bg_in_store.is_file():
                bg_in_store.unlink()

    def test_build_studio_background_at_time_image_and_video_modes(self) -> None:
        tmp = self.make_temp_dir("bg_at_time_")
        bg_png = _write_vivid_bg_png(tmp / "vivid.png", 640, 360)
        bg_mp4 = create_synthetic_mp4(
            tmp / "bg_motion.mp4",
            duration_s=1.2,
            fps=30,
            width=640,
            height=360,
            bg_bgr=(60, 40, 180),
            bar_bgr=(0, 245, 255),
            moving_bar=True,
            with_audio=False,
        )

        for fit_mode in ("fill", "fit", "custom"):
            img_out = build_studio_background_at_time(
                "custom",
                width=360,
                height=640,
                time_sec=0.0,
                media_path=str(bg_png),
                fit_mode=fit_mode,
                fit_color="#203060",
                scale=1.25 if fit_mode == "custom" else 1.0,
                pan_x=10.0 if fit_mode == "custom" else 0.0,
                rotation=12.0 if fit_mode == "custom" else 0.0,
                blur=0.0,
                dim=0.0,
                vignette=0.0,
            )
            self.assertEqual(img_out.size, (360, 640))
            arr = np.asarray(img_out, dtype=np.float32)
            self.assertGreater(float(arr.mean()), 35.0, f"PNG background {fit_mode} rendered too dark")

            vid_t0 = build_studio_background_at_time(
                "custom",
                width=360,
                height=640,
                time_sec=0.0,
                media_path=str(bg_mp4),
                fit_mode=fit_mode,
                fit_color="#203060",
                scale=1.2 if fit_mode == "custom" else 1.0,
                pan_x=8.0 if fit_mode == "custom" else 0.0,
                rotation=-10.0 if fit_mode == "custom" else 0.0,
                blur=0.0,
                dim=0.0,
                vignette=0.0,
            )
            vid_t1 = build_studio_background_at_time(
                "custom",
                width=360,
                height=640,
                time_sec=0.8,
                media_path=str(bg_mp4),
                fit_mode=fit_mode,
                fit_color="#203060",
                scale=1.2 if fit_mode == "custom" else 1.0,
                pan_x=8.0 if fit_mode == "custom" else 0.0,
                rotation=-10.0 if fit_mode == "custom" else 0.0,
                blur=0.0,
                dim=0.0,
                vignette=0.0,
            )
            arr0 = np.asarray(vid_t0, dtype=np.float32)
            arr1 = np.asarray(vid_t1, dtype=np.float32)
            self.assertGreater(float(arr0.mean()), 30.0)
            self.assertGreater(
                float(np.mean(np.abs(arr0 - arr1))),
                1.0,
                f"Video background frame froze on frame 0 in mode={fit_mode}",
            )

    def test_render_background_timeline_video_image_and_video_slices(self) -> None:
        tmp = self.make_temp_dir("bg_timeline_")
        bg_png = _write_vivid_bg_png(tmp / "slice_img.png", 640, 360)
        bg_mp4 = create_synthetic_mp4(
            tmp / "slice_vid.mp4",
            duration_s=1.0,
            fps=30,
            width=640,
            height=360,
            bg_bgr=(40, 120, 210),
            bar_bgr=(255, 240, 0),
            moving_bar=True,
            with_audio=False,
        )
        out_mp4 = tmp / "bg_timeline_out.mp4"

        clips = [
            TimelineBackgroundClipSpec(
                id="bg_1",
                track_id="v2",
                startFrame=0,
                endFrame=18,
                sourceIn=0.0,
                sourceOut=0.6,
                media_path=str(bg_png),
                theme_id="custom",
                fit_mode="fit",
                fit_color="#183060",
                blur=0.0,
                dim=0.0,
            ),
            TimelineBackgroundClipSpec(
                id="bg_2",
                track_id="v2",
                startFrame=18,
                endFrame=42,
                sourceIn=0.0,
                sourceOut=0.8,
                media_path=str(bg_mp4),
                theme_id="custom",
                fit_mode="custom",
                scale=1.25,
                pan_x=10.0,
                rotation=14.0,
                blur=0.0,
                dim=0.0,
            ),
        ]

        render_background_timeline_video(
            clips=clips,
            track_visibility={"v2": True},
            seq_w=360,
            seq_h=640,
            seq_fps=30,
            total_duration_sec=1.4,
            output_path=out_mp4,
        )
        self.assertTrue(out_mp4.is_file())
        frames = _decode_mp4_frames(out_mp4)
        self.assertGreaterEqual(len(frames), 38)
        self.assertEqual(frames[0].shape[:2], (640, 360))
        # Both image slice (index 4) and video slice (index 24 vs 36) must be bright & video slice must animate
        self.assertGreater(float(frames[4].mean()), 30.0)
        self.assertGreater(float(frames[28].mean()), 30.0)
        motion_diff = float(np.mean(np.abs(frames[22].astype(np.float32) - frames[-2].astype(np.float32))))
        self.assertGreater(motion_diff, 1.0, "Video slice in background timeline did not animate")

    def test_render_chromakey_studio_video_green_and_blue_screens(self) -> None:
        tmp = self.make_temp_dir("chroma_composite_")
        bg_png = _write_vivid_bg_png(tmp / "bright_room.png", 360, 640)

        green_mp4 = create_synthetic_mp4(
            tmp / "speaker_green.mp4",
            duration_s=0.5,
            fps=15,
            width=360,
            height=640,
            moving_bar=False,
            bar_bgr=None,
            with_audio=False,
            green_screen_subject=True,
        )
        blue_mp4 = _create_blue_screen_mp4(
            tmp / "speaker_blue.mp4",
            duration_s=0.5,
            fps=15,
            width=360,
            height=640,
        )

        for spk_mp4, key_hex, tag, unwanted_channel in (
            (green_mp4, "0x00FF00", "green", 1),  # G channel shouldn't dominate corner magenta/orange
            (blue_mp4, "0x0000FF", "blue", 0),    # B channel shouldn't flood corner
        ):
            out_mp4 = tmp / f"keyed_{tag}.mp4"
            rendered_path, key_used = render_chromakey_studio_video(
                video_path=spk_mp4,
                output_path=out_mp4,
                studio_theme=str(bg_png),
                key_hex=key_hex,
                similarity=0.22,
                blend=0.05,
                width=360,
                height=640,
                bg_blur=0.0,
                bg_dim=0.0,
                bg_vignette=0.0,
                fg_scale=1.0,
                foreground_id=None,
                quality_mode="fast",
            )
            self.assertTrue(rendered_path.is_file())
            self.assertEqual(key_used.upper(), f"#{key_hex[2:].upper()}")
            frames = _decode_mp4_frames(rendered_path)
            self.assertGreater(len(frames), 3)
            mid = frames[len(frames) // 2]

            # Top-left corner was magenta BGR=(220,75,210), top-right was orange BGR=(50,145,245)
            top_right_bgr = mid[15:45, 315:345].mean(axis=(0, 1))
            self.assertGreater(
                float(top_right_bgr[2]),
                160.0,
                f"Custom background failed to show through keyed corner ({key_hex}): {top_right_bgr}",
            )
            self.assertLess(
                float(top_right_bgr[unwanted_channel]),
                175.0,
                f"Key color residue remained in corner ({key_hex}): {top_right_bgr}",
            )

            # Bottom-center subject must remain visible above the background
            subj_patch_bgr = mid[520:580, 150:210].mean(axis=(0, 1))
            self.assertGreater(float(subj_patch_bgr.mean()), 40.0)
            self.assertNotAlmostEqual(
                float(subj_patch_bgr[2] - subj_patch_bgr[0]),
                float(top_right_bgr[2] - top_right_bgr[0]),
                delta=10.0,
            )

    def test_audio_only_warm_paper_and_unlinked_timeline_spec(self) -> None:
        tmp = self.make_temp_dir("audio_only_warm_")
        wav_path = create_synthetic_wav(tmp / "voice.wav", duration_s=0.8, sample_rate=48000, frequency_hz=330.0)
        out_mp4 = tmp / "warm_paper_out.mp4"

        warm_img = build_studio_background("warm_paper", width=360, height=640)
        self.assertEqual(warm_img.size, (360, 640))
        self.assertGreater(float(np.asarray(warm_img, dtype=np.float32).mean()), 200.0)

        cfg = RenderConfig(
            studio_theme="warm_paper",
            enable_speaker_video=False,
            enable_kinetic_text=False,
            enable_emojis=False,
            enable_motion_graphics=False,
            enable_sfx=False,
            enable_broll=False,
            enable_smart_cut=False,
            enable_auto_zoom=False,
            enable_audio_mastering=False,
            width=360,
            height=640,
            fps=15,
            y_position=320,
            horizontal_margin=24,
            font_size=36,
            bg_blur=0.0,
            bg_dim=0.0,
            bg_vignette=0.0,
        )
        cue = EnrichedSubtitleCue(
            index=0,
            start=0.0,
            end=0.7,
            text="Warm paper test",
            words=[
                WordTiming(word="Warm", start=0.0, end=0.25),
                WordTiming(word="paper", start=0.25, end=0.5),
                WordTiming(word="test", start=0.5, end=0.7),
            ],
        )
        pipeline = VideoPipeline(FontManager())
        pipeline.render_cues(wav_path, [cue], cfg, out_mp4)
        self.assertTrue(out_mp4.is_file())
        frames = _decode_mp4_frames(out_mp4)
        self.assertGreater(len(frames), 4)
        # Corners must reflect the warm_paper light background, not black
        corner_mean = float(frames[2][10:50, 10:50].mean())
        self.assertGreater(corner_mean, 180.0, f"warm_paper rendered too dark in corner: {corner_mean}")

        # BUG 3: Validate TimelineSpec accepts unlinked, independently moved and trimmed speaker & audio clips
        spec = TimelineSpec(
            sequence_config=SequenceConfig(width=1080, height=1920, fps=30),
            speaker_clips=[
                TimelineClipSpec(
                    id="clip_speaker_main",
                    track_id="v1",
                    startFrame=15,
                    endFrame=75,
                    sourceIn=0.25,
                    sourceOut=2.25,
                    enabled=True,
                )
            ],
            audio_clips=[
                TimelineAudioClipSpec(
                    id="clip_voice_main",
                    track_id="a1",
                    startFrame=45,
                    endFrame=90,
                    sourceIn=0.5,
                    sourceOut=2.0,
                    volume=1.0,
                    enabled=True,
                )
            ],
        )
        self.assertEqual(len(spec.speaker_clips), 1)
        self.assertEqual(spec.speaker_clips[0].startFrame, 15)
        self.assertEqual(spec.speaker_clips[0].endFrame, 75)
        self.assertEqual(len(spec.audio_clips), 1)
        self.assertEqual(spec.audio_clips[0].startFrame, 45)
        self.assertEqual(spec.audio_clips[0].endFrame, 90)
        self.assertAlmostEqual(spec.audio_clips[0].sourceOut, 2.0, places=5)
