from __future__ import annotations

import os
import shutil
import struct
import subprocess
import time
import unittest
from pathlib import Path
from unittest import mock

import cv2
import numpy as np

from app.main import (
    TEMP_DIR,
    check_disk_space_preflight,
    estimate_render_disk_bytes,
    sweep_stale_temp_files,
)
from app.models import (
    EnrichedSubtitleCue,
    RenderConfig,
    SequenceConfig,
    TimelineAudioClipSpec,
    TimelineBackgroundClipSpec,
    TimelineClipSpec,
    TimelineOverlayClipSpec,
    TimelineSpec,
    WordTiming,
    clip_end_sec,
    clip_start_sec,
)
from app.services import background_engine, cache_service, normalized_layout
from app.services.video_pipeline import (
    VideoPipeline,
    _build_v3_overlay_patches,
    build_multitrack_audio_filter,
    mux_audio,
)
from fastapi import HTTPException
from tests.conftest import (
    BackendTestCase,
    create_synthetic_mp4,
    create_synthetic_wav,
    create_test_client,
    get_ffmpeg_exe,
    managed_temp_dir,
)


def _decode_audio_pcm_s16le(media_path: Path, sample_rate: int = 48000) -> np.ndarray:
    cmd = [
        get_ffmpeg_exe(),
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        str(media_path),
        "-ac",
        "1",
        "-ar",
        str(sample_rate),
        "-f",
        "s16le",
        "pipe:1",
    ]
    res = subprocess.run(cmd, capture_output=True, check=True)
    return np.frombuffer(res.stdout, dtype=np.int16).astype(np.float64) / 32768.0


class TestTier1Models(BackendTestCase):
    """Tier 1 tests for app/models.py contracts."""

    def test_sequence_level_fps_and_no_per_clip_fps(self) -> None:
        self.assertNotIn("fps", TimelineClipSpec.model_fields)
        clip = TimelineClipSpec.model_validate(
            {
                "id": "spk_1",
                "track_id": "v1",
                "startFrame": 15,
                "endFrame": 75,
                "fps": 60,  # legacy stray per-clip fps ignored
            }
        )
        self.assertFalse(hasattr(clip, "fps"))
        self.assertEqual(clip.startFrame, 15)
        self.assertEqual(clip.endFrame, 75)

    def test_frame_to_second_derivations_across_fps_presets(self) -> None:
        clip = TimelineClipSpec(id="c1", track_id="v1", startFrame=24, endFrame=96)
        self.assertAlmostEqual(clip_start_sec(clip, 24), 1.0, places=6)
        self.assertAlmostEqual(clip_end_sec(clip, 24), 4.0, places=6)
        self.assertAlmostEqual(clip.start_seconds(30), 0.8, places=6)
        self.assertAlmostEqual(clip.end_seconds(60), 1.6, places=6)

    def test_legacy_timeline_coercion_from_seconds_and_aliases(self) -> None:
        tl = TimelineSpec.model_validate(
            {
                "sequence_width": 1920,
                "sequence_height": 1080,
                "fps": 25,
                "sequence_duration": 4.0,
                "tracks": [
                    {"id": "v2", "hidden": True},
                    {"id": "a2", "muted": True, "solo": False},
                ],
                "speaker": {"start": 0.5, "end": 2.5, "media_path": "speaker.mp4"},
                "bg_clips": [
                    {
                        "start": 0.0,
                        "end": 4.0,
                        "fit_mode": "cover",
                        "theme_id": "room_teal_slats",
                    }
                ],
                "music_clips": [{"start": 1.0, "end": 4.0, "volume": 50.0, "media_path": "m.wav"}],
            }
        )
        self.assertEqual(tl.sequence_config.width, 1920)
        self.assertEqual(tl.sequence_config.height, 1080)
        self.assertEqual(tl.sequence_config.fps, 25)
        self.assertEqual(tl.speaker_clips[0].startFrame, 12)  # round(0.5 * 25) = 12 in Python banker's rounding
        self.assertEqual(tl.speaker_clips[0].endFrame, 62)
        self.assertEqual(tl.background_clips[0].fit_mode, "cover")
        self.assertEqual(normalized_layout.normalize_fit_mode(tl.background_clips[0].fit_mode), "fill")
        self.assertEqual(tl.background_clips[0].endFrame, 100)
        self.assertAlmostEqual(tl.audio_clips[0].volume, 0.5, places=6)
        self.assertTrue(tl.audio_clips[0].muted)
        self.assertFalse(tl.track_visibility["v2"])

    def test_render_config_syncs_geometry_from_sequence_config(self) -> None:
        tl = TimelineSpec(
            sequence_config=SequenceConfig(aspect_ratio="16:9", width=1920, height=1080, fps=60)
        )
        cfg = RenderConfig(timeline=tl)
        self.assertEqual(cfg.width, 1920)
        self.assertEqual(cfg.height, 1080)
        self.assertEqual(cfg.fps, 60)
        self.assertEqual(cfg.y_position, 540)

    def test_clip_frame_ordering_clamp_and_odd_dimension_rejection(self) -> None:
        clip = TimelineClipSpec(id="rev", track_id="v1", startFrame=90, endFrame=45)
        self.assertEqual(clip.endFrame, 90)
        with self.assertRaises(ValueError):
            RenderConfig(width=1081, height=1920)


class TestTier1CacheAndMediaEndpoints(BackendTestCase):
    """Tier 1 tests for cache_service.py and /api/media/* router."""

    def setUp(self) -> None:
        super().setUp()
        self.client = create_test_client()
        self._created_sha_keys: list[str] = []

    def tearDown(self) -> None:
        for sha_key in self._created_sha_keys:
            for wf in cache_service.WAVEFORMS_DIR.glob(f"{sha_key}_*.json"):
                wf.unlink(missing_ok=True)
            for td in cache_service.THUMBNAILS_DIR.glob(f"{sha_key}_*"):
                shutil.rmtree(td, ignore_errors=True)
        super().tearDown()

    def test_waveform_all_allowed_lods_and_invalid_lod_rejected(self) -> None:
        with managed_temp_dir("t1_wf_") as tmp:
            wav = create_synthetic_wav(tmp / "tone.wav", duration_s=1.0, frequency_hz=440.0)
            for lod in sorted(cache_service.ALLOWED_WAVEFORM_LODS):
                res = cache_service.get_or_create_waveform(wav, samples_per_second=lod)
                self._created_sha_keys.append(res["sha256"])
                self.assertEqual(res["samples_per_second"], lod)
                self.assertEqual(len(res["peaks"]), lod)
                self.assertGreater(max(res["peaks"]), 0.1)

            with self.assertRaises(ValueError):
                cache_service.get_or_create_waveform(wav, samples_per_second=75)

    def test_waveform_sha256_cache_hit(self) -> None:
        with managed_temp_dir("t1_wf_hit_") as tmp:
            wav = create_synthetic_wav(tmp / "hit.wav", duration_s=0.8)
            first = cache_service.get_or_create_waveform(wav, samples_per_second=50)
            self._created_sha_keys.append(first["sha256"])
            self.assertFalse(first["cached"])

            second = cache_service.get_or_create_waveform(wav, samples_per_second=50)
            self.assertTrue(second["cached"])
            self.assertEqual(first["sha256"], second["sha256"])
            self.assertEqual(first["peaks"], second["peaks"])

    def test_thumbnails_generation_count_width_and_endpoint(self) -> None:
        with managed_temp_dir("t1_th_") as tmp:
            mp4 = create_synthetic_mp4(tmp / "clip.mp4", duration_s=0.8, fps=30, width=320, height=180)
            r1 = self.client.get(
                "/api/media/thumbnails",
                params={"media_path": str(mp4), "count": 5, "width": 120},
            )
            self.assertEqual(r1.status_code, 200, r1.text)
            body = r1.json()
            self._created_sha_keys.append(body["sha256"])
            self.assertEqual(body["count"], 5)
            self.assertEqual(len(body["frame_urls"]), 5)
            self.assertEqual(body["thumb_width"], 120)

            first_url = body["frame_urls"][0]
            jpg_res = self.client.get(first_url)
            self.assertEqual(jpg_res.status_code, 200)
            self.assertEqual(jpg_res.headers["content-type"], "image/jpeg")
            self.assertTrue(jpg_res.content.startswith(b"\xff\xd8"))

    def test_media_waveform_endpoint_returns_peaks(self) -> None:
        with managed_temp_dir("t1_wf_api_") as tmp:
            wav = create_synthetic_wav(tmp / "api_tone.wav", duration_s=0.6)
            res = self.client.get("/api/media/waveform", params={"media_path": str(wav), "lod": 100})
            self.assertEqual(res.status_code, 200, res.text)
            payload = res.json()
            self._created_sha_keys.append(payload["sha256"])
            self.assertEqual(payload["samples_per_second"], 100)
            self.assertGreaterEqual(len(payload["peaks"]), 50)

    def test_thumb_endpoint_rejects_traversal_400_and_missing_404(self) -> None:
        bad_sha = "not_a_sha"
        r_bad = self.client.get(f"/api/media/thumb/{bad_sha}/thumb_0000.jpg")
        self.assertEqual(r_bad.status_code, 400)

        self.assertFalse(cache_service.validate_thumbnail_request("a" * 64, "../secret.jpg"))
        self.assertFalse(cache_service.validate_thumbnail_request("a" * 64, "subdir/thumb_0000.jpg"))

        missing_sha_key = f"{'b' * 64}_c5_w120"
        r_miss = self.client.get(f"/api/media/thumb/{missing_sha_key}/frame_0000.jpg")
        self.assertEqual(r_miss.status_code, 404)

        r_no_media = self.client.get(
            "/api/media/waveform",
            params={"media_path": str(Path(__file__).parent / "does_not_exist.wav"), "lod": 50},
        )
        self.assertEqual(r_no_media.status_code, 404)


class TestTier1BackgroundEngine(BackendTestCase):
    """Tier 1 tests for app/services/background_engine.py."""

    def test_slice_background_intervals_with_gaps_and_visibility(self) -> None:
        clips = [
            TimelineBackgroundClipSpec(id="bg1", track_id="v2", startFrame=15, endFrame=45, theme_id="room_teal_slats"),
            TimelineBackgroundClipSpec(id="bg2", track_id="v2", startFrame=60, endFrame=90, theme_id="studio_dark_amber"),
            TimelineBackgroundClipSpec(id="bg_off", track_id="v2", startFrame=90, endFrame=120, enabled=False),
        ]
        slices = background_engine.slice_background_intervals(clips, {"v2": True}, seq_fps=30, total_duration_sec=4.0)
        kinds = [
            ("clip" if s["clip"] is not None else "gap", round(s["start_sec"], 2), round(s["end_sec"], 2))
            for s in slices
        ]
        self.assertEqual(
            kinds,
            [("gap", 0.0, 0.5), ("clip", 0.5, 1.5), ("gap", 1.5, 2.0), ("clip", 2.0, 3.0), ("gap", 3.0, 4.0)],
        )

        hidden_slices = background_engine.slice_background_intervals(clips, {"v2": False}, seq_fps=30, total_duration_sec=2.0)
        self.assertEqual(len(hidden_slices), 1)
        self.assertIsNone(hidden_slices[0]["clip"])
        self.assertAlmostEqual(hidden_slices[0]["duration"], 2.0, places=6)

    def test_video_background_renders_continuous_motion_no_frame0_freeze(self) -> None:
        with managed_temp_dir("t1_bg_motion_") as tmp:
            src_mp4 = create_synthetic_mp4(
                tmp / "moving_bg.mp4",
                duration_s=1.0,
                fps=30,
                width=320,
                height=180,
                bg_bgr=(15, 20, 45),
                bar_bgr=(255, 220, 40),
                moving_bar=True,
                with_audio=False,
            )
            out_mp4 = tmp / "rendered_bg.mp4"
            clip = TimelineBackgroundClipSpec(
                id="bg_vid",
                track_id="v2",
                startFrame=0,
                endFrame=30,
                sourceIn=0.0,
                sourceOut=1.0,
                media_path=str(src_mp4),
                fit_mode="fill",
            )
            background_engine.render_background_timeline_video(
                clips=[clip],
                track_visibility={"v2": True},
                seq_w=360,
                seq_h=640,
                seq_fps=30,
                total_duration_sec=1.0,
                output_path=out_mp4,
            )
            cap = cv2.VideoCapture(str(out_mp4))
            frames = []
            while True:
                ok, frm = cap.read()
                if not ok:
                    break
                frames.append(frm)
            cap.release()
            self.assertGreaterEqual(len(frames), 25)
            diff_early_mid = float(np.mean(np.abs(frames[2].astype(np.float32) - frames[14].astype(np.float32))))
            diff_mid_late = float(np.mean(np.abs(frames[14].astype(np.float32) - frames[-2].astype(np.float32))))
            self.assertGreater(diff_early_mid, 3.0)
            self.assertGreater(diff_mid_late, 3.0)

    def test_apply_background_optics_fit_blur_sigma_22(self) -> None:
        src = np.zeros((180, 320, 3), dtype=np.uint8)
        src[:, :160] = (200, 80, 40)
        src[:, 160:] = (40, 210, 120)
        out = background_engine.apply_background_optics_bgr(
            src,
            target_width=360,
            target_height=640,
            fit_mode="fit_blur",
            vignette=0.0,
        )
        self.assertEqual(out.shape, (640, 360, 3))
        # Top & bottom pillarbox zones must NOT be flat black (blurred cover image fills them)
        top_strip = out[20:80, 40:320]
        self.assertGreater(float(np.mean(top_strip)), 30.0)
        self.assertGreater(float(np.std(top_strip)), 2.0)

    def test_write_filter_complex_script_and_cleanup(self) -> None:
        with managed_temp_dir("t1_fscript_") as tmp:
            script_path = background_engine.write_filter_complex_script("[0:v]null[vout]", temp_dir=tmp)
            self.assertTrue(script_path.is_file())
            self.assertEqual(script_path.read_text(encoding="utf-8"), "[0:v]null[vout]")
            flag = background_engine.resolve_filter_script_flag()
            self.assertIn(flag, ("-filter_complex_script", "-/filter_complex"))

    def test_render_background_timeline_video_cleans_filter_script_files(self) -> None:
        with managed_temp_dir("t1_bg_clean_") as tmp:
            before = {p.name for p in TEMP_DIR.glob("*.filter")} if TEMP_DIR.exists() else set()
            clip = TimelineBackgroundClipSpec(
                id="bg_theme",
                track_id="v2",
                startFrame=0,
                endFrame=24,
                theme_id="room_teal_slats",
            )
            out_mp4 = tmp / "bg_clean.mp4"
            background_engine.render_background_timeline_video(
                clips=[clip],
                track_visibility={"v2": True},
                seq_w=360,
                seq_h=640,
                seq_fps=24,
                total_duration_sec=1.0,
                output_path=out_mp4,
            )
            after = {p.name for p in TEMP_DIR.glob("*.filter")} if TEMP_DIR.exists() else set()
            self.assertEqual(after - before, set())
            self.assertTrue(out_mp4.is_file())


class TestTier1VideoPipelineAndAudioSync(BackendTestCase):
    """Tier 1 tests for app/services/video_pipeline.py."""

    def test_adelay_multitrack_audio_sync_within_one_frame(self) -> None:
        with managed_temp_dir("t1_adelay_") as tmp:
            fps = 30
            delay_frames = 18  # 0.600s
            delay_sec = delay_frames / float(fps)
            video_only = create_synthetic_mp4(
                tmp / "vid.mp4",
                duration_s=1.2,
                fps=fps,
                width=240,
                height=320,
                with_audio=False,
            )
            silent_voice = create_synthetic_wav(tmp / "voice.wav", duration_s=1.2, silent=True)
            tone_music = create_synthetic_wav(tmp / "music.wav", duration_s=0.6, frequency_hz=880.0, amplitude=0.5)
            tl = TimelineSpec(
                sequence_config=SequenceConfig(width=240, height=320, fps=fps),
                audio_clips=[
                    TimelineAudioClipSpec(
                        id="a2_delay",
                        track_id="a2",
                        startFrame=delay_frames,
                        endFrame=36,
                        sourceIn=0.0,
                        sourceOut=0.6,
                        media_path=str(tone_music),
                        volume=1.0,
                    )
                ],
                track_visibility={"a1": True, "a2": True},
            )
            _, fragments, _ = build_multitrack_audio_filter(
                primary_media_path=silent_voice,
                primary_media_input_idx=1,
                extra_input_start_idx=2,
                total_duration=1.2,
                seq_fps=fps,
                tl_spec=tl,
                enable_mastering=False,
            )
            self.assertTrue(any(f"adelay={int(round(delay_sec * 1000))}" in frag for frag in fragments))

            muxed = tmp / "muxed_delay.mp4"
            mux_audio(
                video_only,
                silent_voice,
                muxed,
                fps=fps,
                enable_mastering=False,
                tl_spec=tl,
                total_duration=1.2,
            )
            pcm = _decode_audio_pcm_s16le(muxed, sample_rate=48000)
            # First active sample > 0.05 amplitude marks tone onset
            active_idx = int(np.argmax(np.abs(pcm) > 0.05))
            measured_sec = active_idx / 48000.0
            self.assertLessEqual(abs(measured_sec - delay_sec), 1.0 / fps)

    def test_audio_track_visibility_mute_and_enabled_enforcement(self) -> None:
        with managed_temp_dir("t1_aud_vis_") as tmp:
            voice = create_synthetic_wav(tmp / "v.wav", duration_s=1.0, silent=True)
            m1 = create_synthetic_wav(tmp / "m1.wav", duration_s=1.0)
            tl = TimelineSpec(
                sequence_config=SequenceConfig(width=240, height=320, fps=30),
                audio_clips=[
                    TimelineAudioClipSpec(id="c_dis", track_id="a2", startFrame=0, endFrame=30, media_path=str(m1), enabled=False),
                    TimelineAudioClipSpec(id="c_mute", track_id="a3", startFrame=0, endFrame=30, media_path=str(m1), muted=True),
                    TimelineAudioClipSpec(id="c_hid", track_id="a4", startFrame=0, endFrame=30, media_path=str(m1)),
                ],
                track_visibility={"a1": False, "a2": True, "a3": True, "a4": False},
            )
            extra_inputs, fragments, _ = build_multitrack_audio_filter(
                primary_media_path=voice,
                primary_media_input_idx=1,
                extra_input_start_idx=2,
                total_duration=1.0,
                seq_fps=30,
                tl_spec=tl,
                enable_mastering=False,
            )
            self.assertEqual(extra_inputs, [])
            self.assertTrue(any("anullsrc" in frag for frag in fragments))

    def test_audio_solo_gate_silences_non_solo_clips(self) -> None:
        with managed_temp_dir("t1_aud_solo_") as tmp:
            voice = create_synthetic_wav(tmp / "v.wav", duration_s=1.0, silent=False)
            solo_wav = create_synthetic_wav(tmp / "solo.wav", duration_s=1.0, frequency_hz=660.0)
            other_wav = create_synthetic_wav(tmp / "other.wav", duration_s=1.0, frequency_hz=220.0)
            tl = TimelineSpec(
                sequence_config=SequenceConfig(width=240, height=320, fps=30),
                audio_clips=[
                    TimelineAudioClipSpec(id="a_solo", track_id="a2", startFrame=0, endFrame=30, media_path=str(solo_wav), solo=True),
                    TimelineAudioClipSpec(id="a_other", track_id="a3", startFrame=0, endFrame=30, media_path=str(other_wav), solo=False),
                ],
                track_visibility={"a1": True, "a2": True, "a3": True},
            )
            extra_inputs, _, _ = build_multitrack_audio_filter(
                primary_media_path=voice,
                primary_media_input_idx=1,
                extra_input_start_idx=2,
                total_duration=1.0,
                seq_fps=30,
                tl_spec=tl,
                enable_mastering=False,
            )
            self.assertEqual(len(extra_inputs), 2)  # only [-i, solo_wav] added

    def test_v3_overlay_patches_respect_track_visibility(self) -> None:
        with managed_temp_dir("t1_ov_vis_") as tmp:
            ov_img = tmp / "badge.png"
            rgba = np.full((120, 120, 4), (0, 128, 255, 255), dtype=np.uint8)
            cv2.imwrite(str(ov_img), rgba)

            tl_vis = TimelineSpec(
                sequence_config=SequenceConfig(width=1080, height=1920, fps=30),
                overlay_clips=[
                    TimelineOverlayClipSpec(
                        id="ov1",
                        track_id="v3",
                        startFrame=15,
                        endFrame=45,
                        media_path=str(ov_img),
                    )
                ],
                track_visibility={"v3": True},
            )
            patches = _build_v3_overlay_patches(tl_vis, 1080, 1920, 30)
            self.assertEqual(len(patches), 1)
            self.assertAlmostEqual(patches[0][0], 0.5, places=6)
            self.assertAlmostEqual(patches[0][1], 1.5, places=6)

            tl_hidden = tl_vis.model_copy(update={"track_visibility": {"v3": False}})
            self.assertEqual(_build_v3_overlay_patches(tl_hidden, 1080, 1920, 30), [])

    def test_render_cues_respects_s1_visibility_hidden(self) -> None:
        from app.services.font_manager import FontManager

        with managed_temp_dir("t1_s1_vis_") as tmp:
            speaker_mp4 = create_synthetic_mp4(
                tmp / "s1_speaker.mp4",
                duration_s=0.6,
                fps=24,
                width=360,
                height=640,
                bg_bgr=(16, 32, 48),
                bar_bgr=None,
                moving_bar=False,
                with_audio=True,
            )
            tl = TimelineSpec(
                sequence_config=SequenceConfig(width=360, height=640, fps=24),
                track_visibility={"s1": False, "v1": True, "v2": True, "a1": True},
            )
            cfg_hidden = RenderConfig(
                width=360,
                height=640,
                fps=24,
                y_position=320,
                font_size=28,
                horizontal_margin=24,
                enable_speaker_video=True,
                enable_auto_zoom=False,
                studio_theme="none",
                timeline=tl,
                enable_audio_mastering=False,
            )
            tl_visible = TimelineSpec(
                sequence_config=SequenceConfig(width=360, height=640, fps=24),
                track_visibility={"s1": True, "v1": True, "v2": True, "a1": True},
            )
            cfg_visible = cfg_hidden.model_copy(update={"timeline": tl_visible})
            cue = EnrichedSubtitleCue(
                index=0,
                start=0.0,
                end=0.6,
                text="TEST CAPTION",
                words=[WordTiming(word="TEST", start=0.0, end=0.3), WordTiming(word="CAPTION", start=0.3, end=0.6)],
            )
            out_hidden = tmp / "hidden_s1.mp4"
            out_visible = tmp / "visible_s1.mp4"
            pipeline = VideoPipeline(FontManager())
            pipeline.render_cues(speaker_mp4, [cue], cfg_hidden, out_hidden)
            pipeline.render_cues(speaker_mp4, [cue], cfg_visible, out_visible)

            def _read_mid_frame(path: Path) -> np.ndarray:
                cap = cv2.VideoCapture(str(path))
                frames = []
                while True:
                    ok_f, f = cap.read()
                    if not ok_f:
                        break
                    frames.append(f)
                cap.release()
                self.assertTrue(len(frames) > 2)
                return frames[len(frames) // 2]

            frm_hid = _read_mid_frame(out_hidden)
            frm_vis = _read_mid_frame(out_visible)
            # Caption band around y=320 (inner region avoids H.264 frame-border ringing)
            band_hid = frm_hid[250:390, 40:320]
            band_vis = frm_vis[250:390, 40:320]
            self.assertGreater(int(np.max(band_vis)), 200)
            self.assertGreater(float(np.max(np.std(band_vis, axis=(0, 1)))), 30.0)
            self.assertLess(int(np.max(band_hid)), 70)
            # Zero spatial variance per channel inside backdrop -> no subtitle text rendered
            self.assertLess(float(np.max(np.std(band_hid, axis=(0, 1)))), 3.0)


class TestTier1MainAppSafetyAndPreview(BackendTestCase):
    """Tier 1 tests for app/main.py temp sweep, disk check 507, and /api/preview-frame."""

    def setUp(self) -> None:
        super().setUp()
        self.client = create_test_client()

    def test_sweep_stale_temp_files_deletes_old_preserves_fresh(self) -> None:
        with managed_temp_dir("t1_sweep_") as tmp:
            stale_file = tmp / "stale.tmp"
            stale_file.write_text("old", encoding="utf-8")
            stale_dir = tmp / "stale_dir"
            stale_dir.mkdir()
            (stale_dir / "inner.txt").write_text("inner", encoding="utf-8")
            fresh_file = tmp / "fresh.tmp"
            fresh_file.write_text("new", encoding="utf-8")

            old_ts = time.time() - 7200
            os.utime(stale_file, (old_ts, old_ts))
            os.utime(stale_dir, (old_ts, old_ts))

            removed = sweep_stale_temp_files(tmp, max_age_seconds=3600)
            self.assertEqual(removed, 2)
            self.assertFalse(stale_file.exists())
            self.assertFalse(stale_dir.exists())
            self.assertTrue(fresh_file.is_file())

    def test_disk_space_preflight_507_unit_and_render_endpoint(self) -> None:
        est = estimate_render_disk_bytes(5.0, 1920, 1080, 30)
        self.assertGreater(est, 500 * 1024 * 1024)

        with mock.patch.dict(os.environ, {"MEDSUB_DISK_FREE_BYTES_OVERRIDE": "1048576"}):
            with self.assertRaises(HTTPException) as ctx:
                check_disk_space_preflight(est)
            self.assertEqual(ctx.exception.status_code, 507)

            res = self.client.post(
                "/api/render",
                json={
                    "timeline": {
                        "sequence_config": {"aspect_ratio": "9:16", "width": 360, "height": 640, "fps": 30},
                        "cues": [
                            {
                                "index": 0,
                                "start": 0.0,
                                "end": 1.0,
                                "text": "Hello",
                                "words": [{"word": "Hello", "start": 0.0, "end": 1.0}],
                            }
                        ],
                    }
                },
            )
            self.assertEqual(res.status_code, 507, res.text)

        # Regression: 60s 1080x1920 @ 60fps transparent caption render must not demand tens of GB
        # (piped qtrle .mov writes compressed output, never uncompressed raw RGBA frames).
        est_60s_trans = estimate_render_disk_bytes(60.0, 1080, 1920, 60, transparent_bg=True)
        self.assertLess(est_60s_trans, 2 * 1024 * 1024 * 1024)
        with mock.patch.dict(os.environ, {"MEDSUB_DISK_FREE_BYTES_OVERRIDE": str(2 * 1024 * 1024 * 1024)}):
            res_ok = self.client.post(
                "/api/render",
                json={
                    "sync": True,
                    "config": {
                        "width": 360,
                        "height": 640,
                        "fps": 30,
                        "transparent_bg": True,
                        "enable_sfx": False,
                    },
                    "timeline": {
                        "sequence_config": {"aspect_ratio": "9:16", "width": 360, "height": 640, "fps": 60},
                        "cues": [
                            {
                                "index": 0,
                                "start": 0.0,
                                "end": 0.4,
                                "text": "Alpha",
                                "words": [{"word": "Alpha", "start": 0.0, "end": 0.4}],
                            }
                        ],
                    },
                },
            )
            self.assertEqual(res_ok.status_code, 200, res_ok.text)
            payload = res_ok.json()
            self.assertEqual(payload.get("state"), "completed")
            self.assertTrue(str(payload.get("output_filename", "")).endswith(".mov"))

    def test_cue_text_edit_overrides_stale_transcribed_words(self) -> None:
        from app.models import EnrichedSubtitleCue, WordTiming

        # Same word count: preserve original acoustic timings while updating word text
        cue_same = EnrichedSubtitleCue(
            index=0,
            start=1.0,
            end=2.2,
            text="Edited Final Words",
            words=[
                WordTiming(word="Original", start=1.0, end=1.35),
                WordTiming(word="Auto", start=1.35, end=1.7),
                WordTiming(word="Words", start=1.7, end=2.2),
            ],
        )
        self.assertEqual([w.word for w in cue_same.words], ["Edited", "Final", "Words"])
        self.assertAlmostEqual(cue_same.words[1].start, 1.35, places=3)
        self.assertAlmostEqual(cue_same.words[1].end, 1.7, places=3)

        # Different word count: rebuild word timings cleanly from modified text
        cue_diff = EnrichedSubtitleCue(
            index=1,
            start=2.5,
            end=3.5,
            text="Just Two",
            words=[
                WordTiming(word="Old", start=2.5, end=2.8),
                WordTiming(word="Three", start=2.8, end=3.1),
                WordTiming(word="Words", start=3.1, end=3.5),
            ],
        )
        self.assertEqual([w.word for w in cue_diff.words], ["Just", "Two"])
        self.assertAlmostEqual(cue_diff.words[0].start, 2.5, places=3)
        self.assertAlmostEqual(cue_diff.words[-1].end, 3.5, places=3)

        # Multi-word aligned token matching full text must preserve exact acoustic timings
        cue_multi = EnrichedSubtitleCue(
            index=2,
            start=4.0,
            end=5.0,
            text="فيها بزاف les produits",
            words=[
                WordTiming(word="فيها", start=4.0, end=4.2),
                WordTiming(word="بزاف", start=4.2, end=4.45),
                WordTiming(word="les produits", start=4.45, end=5.0),
            ],
        )
        self.assertEqual([w.word for w in cue_multi.words], ["فيها", "بزاف", "les produits"])
        self.assertAlmostEqual(cue_multi.words[2].start, 4.45, places=3)

    def test_preview_frame_16_9_png_dimensions(self) -> None:
        res = self.client.post(
            "/api/preview-frame",
            json={
                "sequence_config": {"aspect_ratio": "16:9", "width": 1920, "height": 1080, "fps": 30},
                "text": "Preview 16:9",
                "response_format": "png",
            },
        )
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.headers["content-type"], "image/png")
        self.assertTrue(res.content.startswith(b"\x89PNG\r\n\x1a\n"))
        w, h = struct.unpack(">II", res.content[16:24])
        self.assertEqual((w, h), (1920, 1080))

    def test_preview_frame_1_1_png_dimensions(self) -> None:
        res = self.client.post(
            "/api/preview-frame",
            json={
                "sequence_config": {"aspect_ratio": "1:1", "width": 1080, "height": 1080, "fps": 30},
                "text": "Preview 1:1",
                "response_format": "png",
            },
        )
        self.assertEqual(res.status_code, 200, res.text)
        w, h = struct.unpack(">II", res.content[16:24])
        self.assertEqual((w, h), (1080, 1080))

    def test_health_and_config_defaults_endpoints(self) -> None:
        r_health = self.client.get("/api/health")
        self.assertEqual(r_health.status_code, 200)
        self.assertIn("status", r_health.json())

        r_cfg = self.client.get("/api/config/defaults")
        self.assertEqual(r_cfg.status_code, 200)
        self.assertEqual(r_cfg.json()["width"], 1080)
        self.assertEqual(r_cfg.json()["height"], 1920)


if __name__ == "__main__":
    unittest.main()
