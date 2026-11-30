from __future__ import annotations

import json
import subprocess
import unittest
from pathlib import Path
from typing import Any, Dict, Tuple

import cv2
import numpy as np

from app.main import OUTPUTS_DIR
from tests.conftest import (
    BackendTestCase,
    create_synthetic_mp4,
    create_synthetic_wav,
    create_test_client,
    get_ffmpeg_exe,
    managed_temp_dir,
)


def _ffprobe_streams(video_path: Path) -> Dict[str, Any]:
    ffmpeg_dir = Path(get_ffmpeg_exe()).parent
    ffprobe_candidates = list(ffmpeg_dir.glob("ffprobe*"))
    if ffprobe_candidates:
        cmd = [
            str(ffprobe_candidates[0]),
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,duration",
            "-show_entries",
            "format=duration",
            "-of",
            "json",
            str(video_path),
        ]
        res = subprocess.run(cmd, capture_output=True, text=True, check=True)
        return json.loads(res.stdout)

    # Fallback probe using ffmpeg -i stderr when standalone ffprobe binary isn't bundled
    proc = subprocess.run(
        [get_ffmpeg_exe(), "-hide_banner", "-i", str(video_path)],
        capture_output=True,
        text=True,
    )
    return {"ffmpeg_stderr": proc.stderr}


def _has_audio_via_ffmpeg(video_path: Path) -> bool:
    info = _ffprobe_streams(video_path)
    if "streams" in info:
        return any(s.get("codec_type") == "audio" for s in info["streams"])
    return "Audio:" in info.get("ffmpeg_stderr", "")


def _verify_rendered_mp4(
    test_case: unittest.TestCase,
    mp4_path: Path,
    expected_w: int,
    expected_h: int,
    expected_fps: int,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    test_case.assertTrue(mp4_path.is_file(), f"Missing rendered output: {mp4_path}")
    test_case.assertGreater(mp4_path.stat().st_size, 1024)
    test_case.assertTrue(_has_audio_via_ffmpeg(mp4_path), f"No audio stream in {mp4_path.name}")

    cap = cv2.VideoCapture(str(mp4_path))
    test_case.assertTrue(cap.isOpened())
    w = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
    h = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
    fps = float(cap.get(cv2.CAP_PROP_FPS))
    frame_count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    frames = []
    while True:
        ok, frm = cap.read()
        if not ok:
            break
        frames.append(frm)
    cap.release()

    test_case.assertEqual((w, h), (expected_w, expected_h))
    test_case.assertAlmostEqual(fps, float(expected_fps), delta=1.5)
    test_case.assertGreater(len(frames), 10)
    duration_sec = max(len(frames), frame_count) / max(1.0, fps)
    test_case.assertGreater(duration_sec, 0.5)
    return frames[1], frames[len(frames) // 2], frames[-2]


class TestTier4ProductionReels(BackendTestCase):
    """Tier 4 full production render tests via POST /api/render?sync=true."""

    def setUp(self) -> None:
        super().setUp()
        self.client = create_test_client()
        self._outputs_to_cleanup: list[Path] = []

    def tearDown(self) -> None:
        for p in self._outputs_to_cleanup:
            p.unlink(missing_ok=True)
        super().tearDown()

    def _download_and_track(self, job_json: Dict[str, Any]) -> Path:
        self.assertEqual(job_json["state"], "completed", job_json.get("error") or job_json)
        out_name = job_json["output_filename"]
        self.assertTrue(out_name)
        out_path = OUTPUTS_DIR / out_name
        self._outputs_to_cleanup.append(out_path)
        for url_key in ("download_url",):
            self.assertTrue(job_json[url_key])
        if job_json.get("srt_download_url"):
            srt_name = job_json["srt_download_url"].split("/")[-1]
            self._outputs_to_cleanup.append(OUTPUTS_DIR / srt_name)
        if job_json.get("sfx_download_url"):
            sfx_name = job_json["sfx_download_url"].split("/")[-1]
            self._outputs_to_cleanup.append(OUTPUTS_DIR / sfx_name)
        return out_path

    def test_reel1_9_16_darija_mixed_multitrack_portrait(self) -> None:
        with managed_temp_dir("t4_reel1_") as tmp:
            speaker_mp4 = create_synthetic_mp4(
                tmp / "speaker_9_16.mp4",
                duration_s=1.8,
                fps=30,
                width=540,
                height=960,
                green_screen_subject=True,
                bar_bgr=None,
                moving_bar=False,
                with_audio=True,
                audio_freq_hz=330.0,
            )
            bg_cut_1 = create_synthetic_mp4(
                tmp / "bg1.mp4",
                duration_s=1.0,
                fps=30,
                width=360,
                height=640,
                bg_bgr=(160, 40, 20),
                bar_bgr=(0, 230, 255),
                moving_bar=True,
                with_audio=False,
            )
            bg_cut_2 = create_synthetic_mp4(
                tmp / "bg2.mp4",
                duration_s=1.0,
                fps=30,
                width=360,
                height=640,
                bg_bgr=(25, 130, 50),
                bar_bgr=(255, 110, 220),
                moving_bar=True,
                with_audio=False,
            )
            overlay_png = tmp / "badge.png"
            ov = np.zeros((180, 180, 4), dtype=np.uint8)
            cv2.circle(ov, (90, 90), 80, (255, 80, 200, 240), -1)
            cv2.imwrite(str(overlay_png), ov)
            music_wav = create_synthetic_wav(tmp / "music.wav", duration_s=1.0, frequency_hz=520.0)

            payload = {
                "sync": True,
                "config": {
                    "width": 1080,
                    "height": 1920,
                    "fps": 30,
                    "enable_chroma_key": True,
                    "enable_auto_zoom": False,
                    "enable_speaker_video": True,
                    "enable_sfx": False,
                    "enable_audio_mastering": True,
                    "target_language": "darija_mixed",
                    "studio_theme": "room_teal_slats",
                },
                "timeline": {
                    "sequence_config": {
                        "id": "reel_9_16",
                        "aspect_ratio": "9:16",
                        "width": 1080,
                        "height": 1920,
                        "fps": 30,
                    },
                    "speaker_clips": [
                        {
                            "id": "spk_1",
                            "track_id": "v1",
                            "startFrame": 0,
                            "endFrame": 54,
                            "sourceIn": 0.0,
                            "sourceOut": 1.8,
                            "media_path": str(speaker_mp4),
                        }
                    ],
                    "background_clips": [
                        {
                            "id": "bg_slice_1",
                            "track_id": "v2",
                            "startFrame": 0,
                            "endFrame": 27,
                            "sourceIn": 0.0,
                            "sourceOut": 0.9,
                            "media_path": str(bg_cut_1),
                            "fit_mode": "fill",
                        },
                        {
                            "id": "bg_slice_2",
                            "track_id": "v2",
                            "startFrame": 27,
                            "endFrame": 54,
                            "sourceIn": 0.0,
                            "sourceOut": 0.9,
                            "media_path": str(bg_cut_2),
                            "fit_mode": "fill",
                        },
                    ],
                    "overlay_clips": [
                        {
                            "id": "ov_badge",
                            "track_id": "v3",
                            "startFrame": 6,
                            "endFrame": 48,
                            "media_path": str(overlay_png),
                            "x": 80.0,
                            "y": 18.0,
                            "scale": 1.0,
                            "opacity": 0.9,
                        }
                    ],
                    "audio_clips": [
                        {
                            "id": "a2_music",
                            "track_id": "a2",
                            "startFrame": 15,
                            "endFrame": 45,
                            "sourceIn": 0.0,
                            "sourceOut": 1.0,
                            "media_path": str(music_wav),
                            "volume": 0.35,
                        }
                    ],
                    "track_visibility": {"v1": True, "v2": True, "v3": True, "s1": True, "a1": True, "a2": True},
                },
                "cues": [
                    {
                        "index": 0,
                        "start": 0.0,
                        "end": 1.8,
                        "text": "السلام LABAS CODE",
                        "words": [
                            {"word": "السلام", "start": 0.0, "end": 0.6},
                            {"word": "LABAS", "start": 0.6, "end": 1.2},
                            {"word": "CODE", "start": 1.2, "end": 1.8},
                        ],
                    }
                ],
                "media_path": str(speaker_mp4),
            }

            res = self.client.post("/api/render", json=payload)
            self.assertEqual(res.status_code, 200, res.text)
            out_mp4 = self._download_and_track(res.json())
            f_early, f_mid, f_late = _verify_rendered_mp4(self, out_mp4, 1080, 1920, 30)
            # Background cut at frame 27 must yield visibly distinct frames between cut 1 (f_early) and cut 2 (f_late)
            bg_patch_early = f_early[80:280, 60:320]
            bg_patch_late = f_late[80:280, 60:320]
            self.assertGreater(
                float(np.mean(np.abs(bg_patch_early.astype(np.float32) - bg_patch_late.astype(np.float32)))),
                20.0,
            )

    def test_reel2_16_9_master_widescreen_fit_blur_and_speaker(self) -> None:
        with managed_temp_dir("t4_reel2_") as tmp:
            speaker_mp4 = create_synthetic_mp4(
                tmp / "speaker_16_9.mp4",
                duration_s=1.2,
                fps=30,
                width=540,
                height=960,
                green_screen_subject=True,
                bar_bgr=None,
                moving_bar=False,
                with_audio=True,
            )
            portrait_bg = tmp / "portrait_bg.png"
            bg_img = np.zeros((960, 540, 3), dtype=np.uint8)
            bg_img[:, :270] = (190, 90, 40)
            bg_img[:, 270:] = (40, 140, 210)
            cv2.imwrite(str(portrait_bg), bg_img)

            payload = {
                "sync": True,
                "config": {
                    "width": 1920,
                    "height": 1080,
                    "fps": 30,
                    "enable_chroma_key": True,
                    "enable_auto_zoom": False,
                    "enable_speaker_video": True,
                    "enable_sfx": False,
                    "studio_theme": "room_teal_slats",
                },
                "timeline": {
                    "sequence_config": {
                        "id": "reel_16_9",
                        "aspect_ratio": "16:9",
                        "width": 1920,
                        "height": 1080,
                        "fps": 30,
                    },
                    "speaker_clips": [
                        {
                            "id": "spk_169",
                            "track_id": "v1",
                            "startFrame": 0,
                            "endFrame": 36,
                            "sourceIn": 0.0,
                            "sourceOut": 1.2,
                            "media_path": str(speaker_mp4),
                        }
                    ],
                    "background_clips": [
                        {
                            "id": "bg_fitblur",
                            "track_id": "v2",
                            "startFrame": 0,
                            "endFrame": 36,
                            "media_path": str(portrait_bg),
                            "fit_mode": "fit_blur",
                        }
                    ],
                },
                "cues": [
                    {
                        "index": 0,
                        "start": 0.0,
                        "end": 1.2,
                        "text": "WIDESCREEN 16:9",
                        "words": [
                            {"word": "WIDESCREEN", "start": 0.0, "end": 0.6},
                            {"word": "16:9", "start": 0.6, "end": 1.2},
                        ],
                    }
                ],
                "media_path": str(speaker_mp4),
            }

            res = self.client.post("/api/render", json=payload)
            self.assertEqual(res.status_code, 200, res.text)
            out_mp4 = self._download_and_track(res.json())
            f_early, f_mid, _ = _verify_rendered_mp4(self, out_mp4, 1920, 1080, 30)
            # Fit-blur pillarbox sidebars on 16:9 canvas must be lit (non-black)
            left_bar = f_mid[:, 40:260]
            self.assertGreater(float(np.mean(left_bar)), 25.0)
            # Bottom-center speaker anchored along bottom edge (center x around 960, bottom y)
            bottom_center = f_mid[1000:1070, 920:1000]
            self.assertGreater(float(np.mean(bottom_center)), 20.0)

    def test_reel3_1_1_social_cut_rotated_bg_and_audio_mix(self) -> None:
        with managed_temp_dir("t4_reel3_") as tmp:
            voice_wav = create_synthetic_wav(tmp / "voice_11.wav", duration_s=1.2, frequency_hz=280.0, amplitude=0.35)
            music_wav = create_synthetic_wav(tmp / "music_11.wav", duration_s=1.2, frequency_hz=580.0, amplitude=0.25)
            custom_bg = tmp / "custom_bg.png"
            bg = np.zeros((720, 1280, 3), dtype=np.uint8)
            bg[:360, :] = (210, 90, 60)
            bg[360:, :] = (50, 175, 220)
            cv2.imwrite(str(custom_bg), bg)

            payload = {
                "sync": True,
                "config": {
                    "width": 1080,
                    "height": 1080,
                    "fps": 30,
                    "enable_speaker_video": False,
                    "enable_sfx": False,
                    "bg_vignette": 0.0,
                },
                "timeline": {
                    "sequence_config": {
                        "id": "reel_1_1",
                        "aspect_ratio": "1:1",
                        "width": 1080,
                        "height": 1080,
                        "fps": 30,
                    },
                    "background_clips": [
                        {
                            "id": "bg_rot_11",
                            "track_id": "v2",
                            "startFrame": 0,
                            "endFrame": 36,
                            "media_path": str(custom_bg),
                            "fit_mode": "fit",
                            "rotation": 25.0,
                            "scale": 1.1,
                        }
                    ],
                    "audio_clips": [
                        {
                            "id": "a2_mix",
                            "track_id": "a2",
                            "startFrame": 6,
                            "endFrame": 36,
                            "sourceIn": 0.0,
                            "sourceOut": 1.0,
                            "media_path": str(music_wav),
                            "volume": 0.5,
                        }
                    ],
                },
                "cues": [
                    {
                        "index": 0,
                        "start": 0.0,
                        "end": 1.2,
                        "text": "SQUARE CUT",
                        "words": [
                            {"word": "SQUARE", "start": 0.0, "end": 0.6},
                            {"word": "CUT", "start": 0.6, "end": 1.2},
                        ],
                    }
                ],
                "media_path": str(voice_wav),
            }

            res = self.client.post("/api/render", json=payload)
            self.assertEqual(res.status_code, 200, res.text)
            out_mp4 = self._download_and_track(res.json())
            _, f_mid, _ = _verify_rendered_mp4(self, out_mp4, 1080, 1080, 30)
            self.assertEqual(f_mid.shape, (1080, 1080, 3))


if __name__ == "__main__":
    unittest.main()
