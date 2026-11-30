"""Shared unittest fixtures, path resolvers, FastAPI TestClient, and synthetic media generators."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import wave
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator, Optional, Sequence, Tuple

import cv2
import imageio_ffmpeg
import numpy as np
from fastapi.testclient import TestClient

TESTS_DIR: Path = Path(__file__).resolve().parent
BACKEND_DIR: Path = TESTS_DIR.parent
PROJECT_ROOT: Path = BACKEND_DIR.parent
SHARED_DIR: Path = PROJECT_ROOT / "shared"
WORKSPACE_ROOT: Path = PROJECT_ROOT.parent


def ensure_backend_on_syspath() -> None:
    """Ensure ``backend/`` is importable regardless of test runner working directory."""
    backend_str = str(BACKEND_DIR)
    if backend_str not in sys.path:
        sys.path.insert(0, backend_str)


ensure_backend_on_syspath()

from app.main import app  # noqa: E402


def resolve_backend_path(*parts: str | os.PathLike[str]) -> Path:
    """Resolve a path relative to ``MedSub-studio/backend``."""
    return BACKEND_DIR.joinpath(*parts)


def resolve_project_path(*parts: str | os.PathLike[str]) -> Path:
    """Resolve a path relative to ``MedSub-studio``."""
    return PROJECT_ROOT.joinpath(*parts)


def resolve_shared_path(*parts: str | os.PathLike[str]) -> Path:
    """Resolve a path relative to ``MedSub-studio/shared``."""
    return SHARED_DIR.joinpath(*parts)


def get_ffmpeg_exe() -> str:
    """Return the bundled imageio-ffmpeg executable path."""
    return imageio_ffmpeg.get_ffmpeg_exe()


@contextmanager
def managed_temp_dir(prefix: str = "medsub_test_") -> Iterator[Path]:
    """Create a temporary directory and remove it cleanly on exit."""
    tmp_dir = Path(tempfile.mkdtemp(prefix=prefix))
    try:
        yield tmp_dir
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


def create_test_client(raise_server_exceptions: bool = True) -> TestClient:
    """Create a FastAPI ``TestClient`` bound to ``app.main.app``."""
    return TestClient(app, raise_server_exceptions=raise_server_exceptions)


def create_synthetic_wav(
    output_path: Path | str,
    duration_s: float = 1.0,
    sample_rate: int = 48000,
    frequency_hz: float = 440.0,
    amplitude: float = 0.25,
    channels: int = 1,
    silent: bool = False,
    tone_segments: Optional[Sequence[Tuple[float, float, float]]] = None,
) -> Path:
    """Write a 16-bit PCM WAV file (silent, continuous sine tone, or segmented tones).

    Args:
        output_path: Destination ``.wav`` file path.
        duration_s: Total duration in seconds (must be > 0).
        sample_rate: Audio sample rate in Hz (default 48000).
        frequency_hz: Sine tone frequency when ``silent`` is False and ``tone_segments`` is None.
        amplitude: Normalized peak amplitude in [0.0, 1.0].
        channels: Number of interleaved PCM channels (1 = mono, 2 = stereo).
        silent: When True, writes pure zero samples regardless of frequency/amplitude.
        tone_segments: Optional sequence of ``(start_s, end_s, freq_hz)`` intervals;
            all other samples remain silent.
    """
    if duration_s <= 0:
        raise ValueError(f"duration_s must be > 0, got {duration_s}")
    if channels < 1:
        raise ValueError(f"channels must be >= 1, got {channels}")

    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)

    num_samples = max(1, int(round(duration_s * sample_rate)))
    amp = max(0.0, min(1.0, float(amplitude)))
    mono = np.zeros(num_samples, dtype=np.float32)

    if not silent and amp > 0.0:
        t = np.arange(num_samples, dtype=np.float32) / float(sample_rate)
        if tone_segments is not None:
            for seg_start, seg_end, seg_freq in tone_segments:
                s_idx = max(0, int(round(seg_start * sample_rate)))
                e_idx = min(num_samples, int(round(seg_end * sample_rate)))
                if e_idx > s_idx and seg_freq > 0.0:
                    mono[s_idx:e_idx] += amp * np.sin(2.0 * np.pi * seg_freq * t[s_idx:e_idx])
            mono = np.clip(mono, -1.0, 1.0)
        elif frequency_hz > 0.0:
            mono = amp * np.sin(2.0 * np.pi * frequency_hz * t)

    pcm16 = np.clip(np.round(mono * 32767.0), -32768, 32767).astype("<i2")
    if channels > 1:
        pcm16 = np.repeat(pcm16[:, None], channels, axis=1).reshape(-1)

    with wave.open(str(out), "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm16.tobytes())

    return out


def _draw_synthetic_frame(
    frame_idx: int,
    total_frames: int,
    width: int,
    height: int,
    bg_bgr: Tuple[int, int, int],
    bar_bgr: Optional[Tuple[int, int, int]],
    moving_bar: bool,
    green_screen_subject: bool,
) -> np.ndarray:
    """Render a deterministic BGR24 test frame using NumPy and OpenCV."""
    frame = np.empty((height, width, 3), dtype=np.uint8)
    frame[:, :] = bg_bgr

    if green_screen_subject:
        # Pure green backdrop with a centered foreground subject block anchored at bottom-center.
        frame[:, :] = (0, 255, 0)
        subj_w = max(8, width // 3)
        subj_h = max(8, height // 2)
        x0 = (width - subj_w) // 2
        y0 = height - subj_h
        cv2.rectangle(frame, (x0, y0), (x0 + subj_w, height), (45, 70, 200), thickness=-1)
        cv2.circle(frame, (width // 2, y0 + subj_h // 4), max(4, subj_w // 4), (180, 200, 220), thickness=-1)

    if bar_bgr is not None:
        bar_w = max(8, width // 6)
        bar_h = max(8, height // 8)
        if moving_bar and total_frames > 1:
            progress = frame_idx / float(total_frames - 1)
            x0 = int(round(progress * max(0, width - bar_w)))
        else:
            x0 = (width - bar_w) // 2
        y0 = (height - bar_h) // 2
        cv2.rectangle(frame, (x0, y0), (x0 + bar_w, y0 + bar_h), bar_bgr, thickness=-1)

    return frame


def create_synthetic_mp4(
    output_path: Path | str,
    duration_s: float = 1.0,
    fps: int = 30,
    width: int = 1080,
    height: int = 1920,
    bg_bgr: Tuple[int, int, int] = (20, 20, 30),
    bar_bgr: Optional[Tuple[int, int, int]] = (0, 235, 255),
    moving_bar: bool = True,
    with_audio: bool = True,
    audio_freq_hz: float = 440.0,
    silent_audio: bool = False,
    tone_segments: Optional[Sequence[Tuple[float, float, float]]] = None,
    green_screen_subject: bool = False,
) -> Path:
    """Create a deterministic H.264/AAC MP4 video using OpenCV + imageio-ffmpeg."""
    if duration_s <= 0:
        raise ValueError(f"duration_s must be > 0, got {duration_s}")
    if fps <= 0:
        raise ValueError(f"fps must be > 0, got {fps}")
    if width <= 0 or height <= 0 or width % 2 != 0 or height % 2 != 0:
        raise ValueError(f"width and height must be positive even integers for yuv420p, got {width}x{height}")

    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    total_frames = max(1, int(round(duration_s * fps)))
    ffmpeg_exe = get_ffmpeg_exe()

    with managed_temp_dir("medsub_mp4_") as tmp_dir:
        cmd = [
            ffmpeg_exe,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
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
        ]

        if with_audio:
            wav_path = tmp_dir / "audio.wav"
            create_synthetic_wav(
                wav_path,
                duration_s=total_frames / float(fps),
                sample_rate=48000,
                frequency_hz=audio_freq_hz,
                silent=silent_audio,
                tone_segments=tone_segments,
            )
            cmd.extend(["-i", str(wav_path), "-c:a", "aac", "-b:a", "128k"])

        cmd.extend(
            [
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-pix_fmt",
                "yuv420p",
                "-movflags",
                "+faststart",
                "-shortest",
                str(out),
            ]
        )

        proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        assert proc.stdin is not None
        try:
            for idx in range(total_frames):
                frame = _draw_synthetic_frame(
                    frame_idx=idx,
                    total_frames=total_frames,
                    width=width,
                    height=height,
                    bg_bgr=bg_bgr,
                    bar_bgr=bar_bgr,
                    moving_bar=moving_bar,
                    green_screen_subject=green_screen_subject,
                )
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
            raise RuntimeError(f"FFmpeg synthetic MP4 creation failed ({rc}): {stderr_bytes.decode(errors='ignore')}")

    return out


class BackendTestCase(unittest.TestCase):
    """Base ``unittest.TestCase`` with automatic temp directory cleanup and TestClient access."""

    def setUp(self) -> None:
        super().setUp()
        self._temp_dirs: list[Path] = []

    def tearDown(self) -> None:
        for tmp_dir in reversed(self._temp_dirs):
            shutil.rmtree(tmp_dir, ignore_errors=True)
        self._temp_dirs.clear()
        super().tearDown()

    def make_temp_dir(self, prefix: str = "medsub_case_") -> Path:
        tmp_dir = Path(tempfile.mkdtemp(prefix=prefix))
        self._temp_dirs.append(tmp_dir)
        return tmp_dir

    def make_client(self, raise_server_exceptions: bool = True) -> TestClient:
        return create_test_client(raise_server_exceptions=raise_server_exceptions)
