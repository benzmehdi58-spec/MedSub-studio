from __future__ import annotations

import os
import shutil
import threading
import time
import unittest
from pathlib import Path
from unittest import mock

import cv2
import numpy as np

from app import config as app_config
from app.models import TimelineClipSpec, TimelineSpec
from app.services import ai_matte_service, cache_service
from tests.conftest import (
    BackendTestCase,
    create_synthetic_mp4,
    create_synthetic_wav,
    create_test_client,
    managed_temp_dir,
)


class TestAiMatteServiceAndCache(BackendTestCase):
    """Phase 2 tests for RVM ONNX setup, provider selection, caching, and cancellation."""

    def setUp(self) -> None:
        super().setUp()
        self.client = create_test_client()
        self._created_cache_keys: list[str] = []

    def tearDown(self) -> None:
        for key in self._created_cache_keys:
            if cache_service.validate_matte_cache_key(key):
                shutil.rmtree(cache_service.get_matte_cache_dir(key), ignore_errors=True)
        super().tearDown()

    def test_provider_selection_order_and_dml_active(self) -> None:
        ordered = ai_matte_service.select_onnx_providers(
            ["CPUExecutionProvider", "DmlExecutionProvider", "CUDAExecutionProvider"]
        )
        self.assertEqual(
            ordered,
            ["CUDAExecutionProvider", "DmlExecutionProvider", "CPUExecutionProvider"],
        )
        self.assertEqual(
            ai_matte_service.select_onnx_providers(["AzureExecutionProvider", "CPUExecutionProvider"]),
            ["CPUExecutionProvider"],
        )
        with self.assertRaises(ai_matte_service.AiMatteError):
            ai_matte_service.select_onnx_providers([])

        import onnxruntime as ort

        live_providers = ai_matte_service.select_onnx_providers()
        self.assertIn("CPUExecutionProvider", live_providers)
        if "DmlExecutionProvider" in ort.get_available_providers():
            self.assertIn("DmlExecutionProvider", live_providers)

    def test_model_sha256_verified_and_corrupt_download_rejected(self) -> None:
        model_path = ai_matte_service.ensure_rvm_model()
        self.assertTrue(model_path.is_file(), "rvm_mobilenetv3_fp32.onnx must be available or auto-downloaded")
        self.assertTrue(ai_matte_service.verify_file_sha256(model_path, app_config.RVM_MODEL_SHA256))

        with managed_temp_dir("bad_onnx_") as tmp:
            bad_model = tmp / "rvm_mobilenetv3_fp32.onnx"
            bad_model.write_bytes(b"corrupt_onnx_bytes")
            self.assertFalse(ai_matte_service.verify_file_sha256(bad_model, app_config.RVM_MODEL_SHA256))

            storage_models = tmp / "storage_models"
            with (
                mock.patch.dict(os.environ, {"MEDSUB_RVM_MODEL_PATH": str(bad_model)}, clear=False),
                mock.patch.object(app_config, "ASSETS_MODELS_DIR", tmp / "missing_assets"),
                mock.patch.object(app_config, "MODELS_DIR", tmp / "missing_models"),
                mock.patch.object(app_config, "STORAGE_MODELS_DIR", storage_models),
            ):
                self.assertIsNone(ai_matte_service.find_existing_rvm_model())

                class _FakeResp:
                    def __init__(self, payload: bytes) -> None:
                        self._payload = payload
                        self._offset = 0

                    def read(self, n: int = -1) -> bytes:
                        if self._offset >= len(self._payload):
                            return b""
                        end = len(self._payload) if n < 0 else self._offset + n
                        chunk = self._payload[self._offset : end]
                        self._offset = end
                        return chunk

                    def __enter__(self) -> "_FakeResp":
                        return self

                    def __exit__(self, *args) -> None:
                        return None

                with mock.patch("urllib.request.urlopen", return_value=_FakeResp(b"tampered")):
                    with self.assertRaises(ai_matte_service.AiMatteError):
                        ai_matte_service.ensure_rvm_model()
                self.assertFalse((storage_models / app_config.RVM_MODEL_FILENAME).exists())
                self.assertEqual(list(storage_models.glob("*.tmp")), [])

    def test_dml_session_fallback_to_cpu_on_init_error(self) -> None:
        ai_matte_service.clear_cached_rvm_session()
        model_path = ai_matte_service.ensure_rvm_model()
        fake_session = mock.MagicMock()
        fake_session.get_providers.return_value = ["CPUExecutionProvider"]

        import onnxruntime as ort

        calls: list[list[str]] = []

        def fake_inference_session(path: str, sess_options=None, providers=None):
            calls.append(list(providers or []))
            if "DmlExecutionProvider" in (providers or []):
                raise RuntimeError("Simulated D3D12 device removal")
            return fake_session

        with (
            mock.patch.object(ort, "InferenceSession", side_effect=fake_inference_session),
            mock.patch.object(ort, "get_available_providers", return_value=["DmlExecutionProvider", "CPUExecutionProvider"]),
        ):
            sess, primary = ai_matte_service.get_rvm_session(model_path)
            self.assertIs(sess, fake_session)
            self.assertEqual(primary, "CPUExecutionProvider")
            self.assertEqual(len(calls), 2)
        ai_matte_service.clear_cached_rvm_session()

    def test_generate_ai_matte_preserves_geometry_fps_frames_and_caches(self) -> None:
        with managed_temp_dir("rvm_gen_") as tmp:
            src_mp4 = create_synthetic_mp4(
                tmp / "speaker_portrait.mp4",
                duration_s=0.5,
                fps=24,
                width=240,
                height=320,
                green_screen_subject=True,
                moving_bar=True,
            )
            res = ai_matte_service.generate_ai_matte(src_mp4, quality="fast")
            self._created_cache_keys.append(res["cache_key"])

            self.assertFalse(res["cached"])
            self.assertEqual(res["width"], 240)
            self.assertEqual(res["height"], 320)
            self.assertAlmostEqual(res["fps"], 24.0, places=2)
            self.assertEqual(res["frame_count"], 12)
            self.assertEqual(res["provider"], ai_matte_service.select_onnx_providers()[0])

            matte_file = Path(res["matte_path"])
            self.assertTrue(matte_file.is_file())
            cap = cv2.VideoCapture(str(matte_file))
            try:
                self.assertTrue(cap.isOpened())
                self.assertEqual(int(round(cap.get(cv2.CAP_PROP_FRAME_WIDTH))), 240)
                self.assertEqual(int(round(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))), 320)
                self.assertAlmostEqual(float(cap.get(cv2.CAP_PROP_FPS)), 24.0, places=2)
                frames = []
                while True:
                    ok, fr = cap.read()
                    if not ok or fr is None:
                        break
                    frames.append(fr)
                self.assertEqual(len(frames), 12)
                # Grayscale encoding keeps R == G == B (within negligible 8-bit chroma tolerance 0..2)
                diff_rg = np.abs(frames[0][:, :, 2].astype(np.int16) - frames[0][:, :, 1].astype(np.int16))
                self.assertLessEqual(int(diff_rg.max()), 2)
            finally:
                cap.release()

            # Second call hits cache without running ONNX inference
            with mock.patch.object(ai_matte_service, "get_rvm_session", side_effect=AssertionError("Should hit cache")):
                hit = ai_matte_service.generate_ai_matte(src_mp4, quality="fast")
            self.assertTrue(hit["cached"])
            self.assertEqual(hit["cache_key"], res["cache_key"])

            stats = cache_service.get_cache_stats()
            self.assertGreaterEqual(stats["matte_entries"], 1)
            self.assertGreater(stats["matte_bytes"], 0)

    def test_generate_ai_matte_odd_dimensions_safe(self) -> None:
        import subprocess
        from tests.conftest import get_ffmpeg_exe

        with managed_temp_dir("rvm_odd_") as tmp:
            odd_mkv = tmp / "odd.mkv"
            frames = []
            for idx in range(4):
                frame = np.full((321, 241, 3), 60 + idx * 20, dtype=np.uint8)
                cv2.circle(frame, (120, 160), 40, (220, 180, 160), -1)
                frames.append(frame)
            raw_bytes = b"".join(fr.tobytes() for fr in frames)
            cmd = [
                get_ffmpeg_exe(),
                "-y",
                "-f",
                "rawvideo",
                "-pix_fmt",
                "bgr24",
                "-s",
                "241x321",
                "-r",
                "25",
                "-i",
                "pipe:0",
                "-c:v",
                "ffv1",
                str(odd_mkv),
            ]
            subprocess.run(cmd, input=raw_bytes, check=True, capture_output=True)

            res = ai_matte_service.generate_ai_matte(odd_mkv, quality="fast")
            self._created_cache_keys.append(res["cache_key"])
            self.assertEqual(res["width"], 241)
            self.assertEqual(res["height"], 321)
            self.assertEqual(res["frame_count"], 4)
            self.assertTrue(Path(res["matte_path"]).is_file())

    def test_cancellation_aborts_cleanly_without_poisoning_cache(self) -> None:
        with managed_temp_dir("rvm_cancel_") as tmp:
            src_mp4 = create_synthetic_mp4(tmp / "cancel_vid.mp4", duration_s=0.6, fps=25, width=240, height=320)
            src_sha = cache_service.compute_file_sha256(src_mp4)
            cache_key = cache_service.compute_matte_cache_key(src_sha, "fast")
            self._created_cache_keys.append(cache_key)

            ev = threading.Event()
            seen_frames = 0

            def on_prog(p: float, msg: str) -> None:
                nonlocal seen_frames
                seen_frames += 1
                if seen_frames >= 2:
                    ev.set()

            with self.assertRaises(ai_matte_service.MatteCancelledError):
                ai_matte_service.generate_ai_matte(src_mp4, quality="fast", progress_cb=on_prog, cancel_event=ev)

            self.assertIsNone(cache_service.lookup_matte_cache(cache_key))
            leftover_tmps = list(cache_service.MATTES_DIR.glob(f".tmp_{cache_key}_*"))
            self.assertEqual(leftover_tmps, [])


class TestAiMatteEndpointsAndModels(BackendTestCase):
    """Phase 2 tests for /api/matte, /api/media/matte/*, JobManager, and TimelineClipSpec."""

    def setUp(self) -> None:
        super().setUp()
        self.client = create_test_client()
        self._created_cache_keys: list[str] = []

    def tearDown(self) -> None:
        for key in self._created_cache_keys:
            if cache_service.validate_matte_cache_key(key):
                shutil.rmtree(cache_service.get_matte_cache_dir(key), ignore_errors=True)
        super().tearDown()

    def test_health_reports_ai_matte_and_broll_providers(self) -> None:
        res = self.client.get("/api/health")
        self.assertEqual(res.status_code, 200)
        ai_info = res.json()["ai"]
        self.assertIn("broll_providers", ai_info)
        self.assertIn("CPUExecutionProvider", ai_info["ai_matte_providers"])
        self.assertEqual(ai_info["ai_matte_providers"], ai_matte_service.select_onnx_providers())

    def test_matte_validation_errors_and_traversal_guards(self) -> None:
        self.assertEqual(self.client.get("/api/media/matte/../secret.mp4").status_code, 404)
        self.assertEqual(self.client.get("/api/media/matte/not_a_valid_key.mp4").status_code, 400)
        missing_key = f"{'a' * 64}_rvm_balanced"
        self.assertEqual(self.client.get(f"/api/media/matte/{missing_key}.mp4").status_code, 404)

        with managed_temp_dir("matte_err_") as tmp:
            wav = create_synthetic_wav(tmp / "audio_only.wav", duration_s=0.4)
            r_wav = self.client.post("/api/matte", json={"media_path": str(wav)})
            self.assertEqual(r_wav.status_code, 400)

            r_missing = self.client.post("/api/matte", json={"media_path": str(tmp / "missing.mp4")})
            self.assertEqual(r_missing.status_code, 404)

            r_bad_q = self.client.post("/api/matte", json={"media_path": str(wav), "quality": "ultra"})
            self.assertEqual(r_bad_q.status_code, 422)

    def test_matte_sync_lookup_range_stream_and_async_cancel(self) -> None:
        with managed_temp_dir("matte_api_") as tmp:
            vid = create_synthetic_mp4(tmp / "api_clip.mp4", duration_s=0.3, fps=24, width=240, height=320)

            r_lookup0 = self.client.get("/api/media/matte/lookup", params={"media_path": str(vid), "quality": "fast"})
            self.assertEqual(r_lookup0.status_code, 200)
            self.assertFalse(r_lookup0.json()["cached"])

            r_sync = self.client.post(
                "/api/matte",
                json={"media_path": str(vid), "quality": "fast", "sync": True},
            )
            self.assertEqual(r_sync.status_code, 200, r_sync.text)
            body = r_sync.json()
            self._created_cache_keys.append(body["cache_key"])
            self.assertEqual(body["job_type"], "matte")
            self.assertEqual(body["state"], "completed")
            self.assertFalse(body["cached"])
            self.assertTrue(body["matte_url"].endswith(".mp4"))

            r_lookup1 = self.client.get("/api/media/matte/lookup", params={"media_path": str(vid), "quality": "fast"})
            self.assertEqual(r_lookup1.status_code, 200)
            self.assertTrue(r_lookup1.json()["cached"])
            self.assertEqual(r_lookup1.json()["matte_url"], body["matte_url"])

            # Repeat POST hits cache immediately
            r_hit = self.client.post("/api/matte", json={"media_path": str(vid), "quality": "fast"})
            self.assertEqual(r_hit.status_code, 200)
            self.assertTrue(r_hit.json()["cached"])
            self.assertEqual(r_hit.json()["state"], "completed")

            # Serve MP4 & verify Range requests work for <video> seeking
            r_mp4 = self.client.get(body["matte_url"])
            self.assertEqual(r_mp4.status_code, 200)
            self.assertEqual(r_mp4.headers["content-type"], "video/mp4")
            self.assertIn(b"ftyp", r_mp4.content[:32])

            r_range = self.client.get(body["matte_url"], headers={"Range": "bytes=0-63"})
            self.assertEqual(r_range.status_code, 206)
            self.assertEqual(len(r_range.content), 64)

            # Async run (force=True) & job polling
            r_async = self.client.post("/api/matte", json={"media_path": str(vid), "quality": "fast", "force": True})
            self.assertEqual(r_async.status_code, 202)
            job_id = r_async.json()["job_id"]
            deadline = time.perf_counter() + 20.0
            final_job = r_async.json()
            while time.perf_counter() < deadline:
                poll = self.client.get(f"/api/jobs/{job_id}")
                self.assertEqual(poll.status_code, 200)
                final_job = poll.json()
                if final_job["state"] in ("completed", "failed"):
                    break
                time.sleep(0.05)
            self.assertEqual(final_job["state"], "completed", final_job)

            # Multipart fallback upload + cancel check
            with vid.open("rb") as fh:
                r_mp = self.client.post(
                    "/api/matte",
                    files={"media_file": ("upload_clip.mp4", fh, "video/mp4")},
                    data={"quality": "fast"},
                )
            self.assertEqual(r_mp.status_code, 200)
            self.assertEqual(r_mp.json()["cache_key"], body["cache_key"])

            # Cancel endpoint marks an in-flight matte job failed cleanly
            r_force2 = self.client.post("/api/matte", json={"media_path": str(vid), "quality": "fast", "force": True})
            self.assertEqual(r_force2.status_code, 202)
            jid2 = r_force2.json()["job_id"]
            r_can = self.client.post(f"/api/jobs/{jid2}/cancel")
            self.assertEqual(r_can.status_code, 200)
            self.assertEqual(r_can.json()["state"], "failed")
            self.assertEqual(r_can.json()["error"], "Cancelled")
            # Wait briefly so background thread finishes cleanup before tearDown
            time.sleep(0.25)

    def test_timeline_clip_spec_ai_matte_fields_and_no_fps(self) -> None:
        self.assertNotIn("fps", TimelineClipSpec.model_fields)
        default_clip = TimelineClipSpec(id="spk_0", track_id="v1", startFrame=0, endFrame=30)
        self.assertEqual(default_clip.key_mode, "chroma")
        self.assertIsNone(default_clip.matte_cache_key)

        camel_clip = TimelineClipSpec.model_validate(
            {
                "id": "spk_1",
                "track_id": "v1",
                "startFrame": 0,
                "endFrame": 60,
                "keyMode": "ai",
                "matteCacheKey": f"{'c' * 64}_rvm_balanced",
                "aiEdgeRefine": 12.0,
                "aiFeather": 1.5,
            }
        )
        self.assertEqual(camel_clip.key_mode, "ai")
        self.assertEqual(camel_clip.matte_cache_key, f"{'c' * 64}_rvm_balanced")
        self.assertAlmostEqual(camel_clip.ai_edge_refine, 12.0)
        self.assertAlmostEqual(camel_clip.ai_feather, 1.5)

        tl = TimelineSpec.model_validate(
            {
                "sequence_config": {"fps": 30, "width": 1080, "height": 1920},
                "speaker_clips": [
                    {
                        "id": "spk_legacy",
                        "start": 0.0,
                        "end": 2.0,
                        "keyMode": "ai",
                        "matteCacheKey": f"{'d' * 64}_rvm_fast",
                    }
                ],
            }
        )
        self.assertEqual(len(tl.speaker_clips), 1)
        self.assertEqual(tl.speaker_clips[0].key_mode, "ai")
        self.assertEqual(tl.speaker_clips[0].matte_cache_key, f"{'d' * 64}_rvm_fast")

    def test_render_and_extract_endpoints_support_ai_matte(self) -> None:
        with managed_temp_dir("ai_matte_render_") as tmp:
            vid = tmp / "spk_non_gs.mp4"
            create_synthetic_mp4(
                vid,
                duration_s=0.5,
                fps=24,
                width=192,
                height=320,
                green_screen_subject=False,
                with_audio=True,
            )

            r_matte = self.client.post("/api/matte", json={"media_path": str(vid), "quality": "fast", "sync": True})
            self.assertEqual(r_matte.status_code, 200, r_matte.text)
            cache_key = r_matte.json()["cache_key"]
            self._created_cache_keys.append(cache_key)

            with vid.open("rb") as fh:
                r_ext = self.client.post(
                    "/api/extract-greenscreen",
                    files={"media_file": ("spk.mp4", fh, "video/mp4")},
                    data={
                        "key_mode": "ai",
                        "matte_cache_key": cache_key,
                        "quality_mode": "fast",
                        "ai_edge_refine": "2.0",
                        "ai_feather": "0.5",
                    },
                )
            self.assertEqual(r_ext.status_code, 200, r_ext.text)
            ext_body = r_ext.json()
            self.assertEqual(ext_body["key_mode"], "ai")
            self.assertEqual(ext_body["key_color_used"], "AIMATTE")
            ext_out = app_config.OUTPUTS_DIR / ext_body["output_filename"]
            try:
                self.assertTrue(ext_out.is_file())
            finally:
                ext_out.unlink(missing_ok=True)
                from app.services.matting_engine import get_cached_foreground_path

                fg_cached = get_cached_foreground_path(ext_body.get("foreground_id"))
                if fg_cached is not None:
                    fg_cached.unlink(missing_ok=True)

            payload = {
                "sync": True,
                "timeline": {
                    "sequence_config": {"aspect_ratio": "9:16", "width": 360, "height": 640, "fps": 24},
                    "speaker_clips": [
                        {
                            "id": "spk_1",
                            "track_id": "v1",
                            "startFrame": 0,
                            "endFrame": 12,
                            "sourceIn": 0.0,
                            "sourceOut": 0.5,
                            "media_path": str(vid),
                            "keyMode": "ai",
                            "matteCacheKey": cache_key,
                            "aiEdgeRefine": 4.0,
                            "aiFeather": 1.0,
                        }
                    ],
                },
                "config": {
                    "width": 360,
                    "height": 640,
                    "fps": 24,
                    "enable_chroma_key": False,
                    "enable_speaker_video": True,
                    "enable_auto_zoom": False,
                    "enable_sfx": False,
                    "studio_theme": "room_teal_slats",
                },
                "cues": [
                    {
                        "index": 0,
                        "start": 0.0,
                        "end": 0.5,
                        "text": "HELLO WORLD",
                        "words": [{"word": "HELLO", "start": 0.0, "end": 0.25}, {"word": "WORLD", "start": 0.25, "end": 0.5}],
                    }
                ],
            }
            r_render = self.client.post("/api/render", json=payload)
            self.assertEqual(r_render.status_code, 200, r_render.text)
            render_body = r_render.json()
            self.assertEqual(render_body["state"], "completed", render_body)
            out_file = app_config.OUTPUTS_DIR / render_body["output_filename"]
            try:
                self.assertTrue(out_file.is_file())
                self.assertGreater(out_file.stat().st_size, 1000)
            finally:
                out_file.unlink(missing_ok=True)


if __name__ == "__main__":
    unittest.main()
