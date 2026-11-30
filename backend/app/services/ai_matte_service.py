"""Robust Video Matting (RVM, ONNX Runtime) AI background matte generator & cache.

Generates a single grayscale alpha-matte MP4 per source video clip (preserving exact
source resolution, frame rate, and frame count) backed by the SHA-256 disk cache in
``app.services.cache_service``. Designed strictly for local execution via ONNX Runtime
with provider priority: CUDA -> DirectML (Windows GPU) -> CPU.
"""

from __future__ import annotations

import hashlib
import logging
import os
import re
import shutil
import subprocess
import threading
import time
import urllib.request
import uuid
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

import cv2
import numpy as np

from .. import config as app_config
from . import cache_service

logger = logging.getLogger("medsub.ai_matte")

PREFERRED_EXECUTION_PROVIDERS: Tuple[str, ...] = (
    "CUDAExecutionProvider",
    "DmlExecutionProvider",
    "CPUExecutionProvider",
)

_QUALITY_TARGET_MAX_SIDE: Dict[str, int] = {
    "fast": 384,
    "balanced": 512,
    "high": 1024,
}

_FPS_STREAM_RE = re.compile(r"^\s*Stream\s+#\d+:\d+.*?:\s*Video:.*?,\s*(\d+(?:\.\d+)?)\s*fps\b", re.MULTILINE)
_MODEL_DOWNLOAD_LOCK = threading.Lock()
_SESSION_LOCK = threading.Lock()
_INFERENCE_LOCK = threading.Lock()
_CACHED_SESSION: Optional[Tuple[str, Any, str]] = None  # (model_path_str, InferenceSession, primary_provider)


class AiMatteError(RuntimeError):
    """Raised when RVM ONNX setup, inference, or matte encoding fails."""


class MatteCancelledError(AiMatteError):
    """Raised when a matte generation job is aborted via cancellation token."""


def _import_onnxruntime():
    try:
        import onnxruntime as ort
    except ImportError as exc:  # pragma: no cover - environment dependent
        raise AiMatteError(
            "onnxruntime is not installed. Install onnxruntime-directml in backend environment."
        ) from exc
    return ort


def select_onnx_providers(available: Optional[Sequence[str]] = None) -> List[str]:
    """Return available ONNX Runtime execution providers in strict preference order."""
    if available is None:
        ort = _import_onnxruntime()
        avail_list = list(ort.get_available_providers())
    else:
        avail_list = list(available)
    avail_set = set(avail_list)
    selected = [provider for provider in PREFERRED_EXECUTION_PROVIDERS if provider in avail_set]
    if not selected and avail_list:
        selected = avail_list
    if not selected:
        raise AiMatteError("No ONNX Runtime execution providers are available.")
    return selected


def verify_file_sha256(path: Path, expected_sha256: str) -> bool:
    """Return True if ``path`` exists and matches ``expected_sha256``."""
    file_path = Path(path)
    if not file_path.is_file():
        return False
    digest = hashlib.sha256()
    with file_path.open("rb") as handle:
        while chunk := handle.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest().lower() == expected_sha256.strip().lower()


def _candidate_model_paths() -> List[Path]:
    candidates: List[Path] = []
    env_override = os.getenv("MEDSUB_RVM_MODEL_PATH", "").strip()
    if env_override:
        candidates.append(Path(env_override).expanduser())

    env_dir = os.getenv("MEDSUB_MODELS_DIR", "").strip()
    if env_dir:
        candidates.append(Path(env_dir).expanduser() / app_config.RVM_MODEL_FILENAME)

    candidates.append(app_config.MODELS_DIR / app_config.RVM_MODEL_FILENAME)
    candidates.append(app_config.ASSETS_MODELS_DIR / app_config.RVM_MODEL_FILENAME)
    if getattr(app_config, "IS_FROZEN", False):
        candidates.append(app_config.APP_DIR / "assets" / "models" / app_config.RVM_MODEL_FILENAME)
    candidates.append(app_config.STORAGE_MODELS_DIR / app_config.RVM_MODEL_FILENAME)

    seen: set[str] = set()
    unique: List[Path] = []
    for cand in candidates:
        key = str(cand.resolve(strict=False)).lower()
        if key not in seen:
            seen.add(key)
            unique.append(cand)
    return unique


def find_existing_rvm_model() -> Optional[Path]:
    """Locate a pre-bundled or cached RVM ONNX model whose SHA-256 matches the pinned checksum."""
    expected = app_config.RVM_MODEL_SHA256
    for cand in _candidate_model_paths():
        if not cand.is_file():
            continue
        if verify_file_sha256(cand, expected):
            return cand
        logger.warning("Ignoring RVM ONNX file with mismatched SHA-256: %s", cand)
    return None


def _check_cancelled(cancel_event: Optional[threading.Event], message: str = "AI matte job cancelled") -> None:
    if cancel_event is not None and cancel_event.is_set():
        raise MatteCancelledError(message)


def ensure_rvm_model(cancel_event: Optional[threading.Event] = None) -> Path:
    """Return verified path to ``rvm_mobilenetv3_fp32.onnx``, downloading atomically if absent."""
    _check_cancelled(cancel_event)
    existing = find_existing_rvm_model()
    if existing is not None:
        return existing

    with _MODEL_DOWNLOAD_LOCK:
        _check_cancelled(cancel_event)
        existing = find_existing_rvm_model()
        if existing is not None:
            return existing

        target_dir = app_config.STORAGE_MODELS_DIR
        target_dir.mkdir(parents=True, exist_ok=True)
        target_path = target_dir / app_config.RVM_MODEL_FILENAME
        tmp_path = target_path.with_name(f".{target_path.name}.{uuid.uuid4().hex[:8]}.tmp")

        logger.info("Downloading RVM ONNX model from %s -> %s", app_config.RVM_MODEL_URL, target_path)
        digest = hashlib.sha256()
        try:
            req = urllib.request.Request(
                app_config.RVM_MODEL_URL,
                headers={"User-Agent": "MedSub-Studio/2.0"},
            )
            with urllib.request.urlopen(req, timeout=120) as resp:
                with tmp_path.open("wb") as out_handle:
                    while True:
                        _check_cancelled(cancel_event, "AI matte model download cancelled")
                        chunk = resp.read(256 * 1024)
                        if not chunk:
                            break
                        out_handle.write(chunk)
                        digest.update(chunk)

            actual_sha = digest.hexdigest().lower()
            expected_sha = app_config.RVM_MODEL_SHA256.lower()
            if actual_sha != expected_sha:
                raise AiMatteError(
                    f"Downloaded RVM model failed SHA-256 verification: expected {expected_sha}, got {actual_sha}"
                )
            tmp_path.replace(target_path)
            logger.info("Verified RVM ONNX model ready at %s (sha256=%s)", target_path, actual_sha)
            return target_path
        except MatteCancelledError:
            tmp_path.unlink(missing_ok=True)
            raise
        except Exception as exc:
            tmp_path.unlink(missing_ok=True)
            if isinstance(exc, AiMatteError):
                raise
            raise AiMatteError(f"Failed to download RVM ONNX model: {exc}") from exc


def clear_cached_rvm_session() -> None:
    """Release the cached ONNX Runtime session (useful in tests or device resets)."""
    global _CACHED_SESSION
    with _SESSION_LOCK:
        _CACHED_SESSION = None


def _build_session_options(ort) -> Any:
    opts = ort.SessionOptions()
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    # Sequential execution + disabled mem_pattern avoids DirectML dynamic-shape buffer aliasing
    opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
    opts.enable_mem_pattern = False
    return opts


def get_rvm_session(model_path: Optional[Path] = None) -> Tuple[Any, str]:
    """Return cached ``(InferenceSession, active_provider)`` for RVM ONNX inference."""
    global _CACHED_SESSION
    resolved_model = Path(model_path) if model_path is not None else ensure_rvm_model()
    model_key = str(resolved_model.resolve(strict=False))

    with _SESSION_LOCK:
        if _CACHED_SESSION is not None and _CACHED_SESSION[0] == model_key:
            return _CACHED_SESSION[1], _CACHED_SESSION[2]

        ort = _import_onnxruntime()
        providers = select_onnx_providers()
        opts = _build_session_options(ort)
        try:
            session = ort.InferenceSession(model_key, sess_options=opts, providers=providers)
        except Exception as exc:
            if providers != ["CPUExecutionProvider"] and "CPUExecutionProvider" in ort.get_available_providers():
                logger.warning(
                    "ONNX Runtime failed initializing %s (%s); falling back to CPUExecutionProvider.",
                    providers,
                    exc,
                )
                session = ort.InferenceSession(
                    model_key,
                    sess_options=_build_session_options(ort),
                    providers=["CPUExecutionProvider"],
                )
            else:
                raise AiMatteError(f"Failed to create RVM ONNX session: {exc}") from exc

        active = list(session.get_providers())
        primary = active[0] if active else "CPUExecutionProvider"
        _CACHED_SESSION = (model_key, session, primary)
        logger.info("Initialized RVM ONNX session with providers=%s (primary=%s)", active, primary)
        return session, primary


def compute_rvm_downsample_ratio(width: int, height: int, quality: str = "balanced") -> float:
    """Compute RVM ``downsample_ratio`` bounded in ``[0.125, 1.0]`` for a given frame size."""
    q = (quality or "balanced").strip().lower()
    if q not in _QUALITY_TARGET_MAX_SIDE:
        raise ValueError(f"Invalid matte quality '{quality}'. Expected one of {sorted(_QUALITY_TARGET_MAX_SIDE)}")
    max_dim = max(1, int(width), int(height))
    target = float(_QUALITY_TARGET_MAX_SIDE[q])
    raw = min(1.0, target / float(max_dim))
    # Keep tiny synthetic test frames safely above MobileNetV3's /16 encoder stride
    min_safe = 32.0 / float(max(32, min(int(width), int(height))))
    clamped = max(0.125, min(1.0, max(raw, min_safe)))
    return round(clamped, 4)


def _probe_video_fps_and_dims(video_path: Path) -> Tuple[int, int, float, int]:
    """Return ``(width, height, fps, frame_count_est)`` using OpenCV + FFmpeg stream metadata."""
    cap = cv2.VideoCapture(str(video_path))
    try:
        if not cap.isOpened():
            raise AiMatteError(f"Cannot open video file: {video_path.name}")
        width = int(round(cap.get(cv2.CAP_PROP_FRAME_WIDTH)))
        height = int(round(cap.get(cv2.CAP_PROP_FRAME_HEIGHT)))
        cv_fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
        est_frames = int(round(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0.0))
    finally:
        cap.release()

    if width <= 0 or height <= 0:
        raise AiMatteError(f"Video file has invalid dimensions ({width}x{height}): {video_path.name}")

    fps = cv_fps if 1.0 <= cv_fps <= 240.0 else 0.0
    if fps <= 0.0:
        ffmpeg = app_config.resolve_ffmpeg_binary()
        res = subprocess.run(
            [ffmpeg, "-hide_banner", "-i", str(video_path)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
            timeout=20,
        )
        m = _FPS_STREAM_RE.search(res.stderr or "")
        if m:
            parsed = float(m.group(1))
            if 1.0 <= parsed <= 240.0:
                fps = parsed

    if fps <= 0.0:
        fps = 30.0
    return width, height, fps, max(0, est_frames)


def _frame_bgr_to_rvm_tensor(frame_bgr: np.ndarray) -> np.ndarray:
    """Convert BGR ``(H, W, 3)`` uint8 frame into NCHW RGB float32 ``[0.0, 1.0]``."""
    rgb = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2RGB)
    chw = np.transpose(rgb, (2, 0, 1)).astype(np.float32) * np.float32(1.0 / 255.0)
    return np.ascontiguousarray(chw[None, :, :, :])


def _spawn_matte_ffmpeg_encoder(
    *,
    width: int,
    height: int,
    fps: float,
    output_path: Path,
) -> subprocess.Popen[bytes]:
    """Spawn FFmpeg encoding raw full-range ``gray`` frames to TV-range ``yuv420p`` H.264 MP4."""
    ffmpeg = app_config.resolve_ffmpeg_binary()
    fps_str = f"{fps:.6f}".rstrip("0").rstrip(".") or "30"
    # Full-range 0..255 gray -> BT.601 TV-range yuv420p preserves exact [0, 128, 255] across cv2 & FFmpeg rgb24.
    cmd = [
        ffmpeg,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "gray",
        "-s",
        f"{width}x{height}",
        "-r",
        fps_str,
        "-i",
        "pipe:0",
        "-an",
        "-vf",
        "scale=in_range=full:out_range=tv,format=yuv420p",
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        "10",
        "-pix_fmt",
        "yuv420p",
        "-color_range",
        "tv",
        "-g",
        "15",
        "-movflags",
        "+faststart",
        str(output_path),
    ]
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    return subprocess.Popen(
        cmd,
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        creationflags=creationflags,
    )


def _terminate_process(proc: Optional[subprocess.Popen[bytes]]) -> None:
    if proc is None:
        return
    for pipe in (proc.stdin, proc.stderr, proc.stdout):
        if pipe is None:
            continue
        try:
            if not pipe.closed:
                pipe.close()
        except OSError:
            pass
    if proc.poll() is None:
        try:
            proc.kill()
        except OSError:
            pass
    try:
        proc.wait(timeout=5)
    except Exception:
        pass


def lookup_ai_matte_for_media(media_path: Path, quality: str = "balanced") -> Optional[Dict[str, Any]]:
    """Check whether a valid cached RVM alpha matte already exists for ``media_path``."""
    src_path = Path(media_path)
    if not src_path.is_file():
        return None
    cache_service.ensure_cache_dirs()
    source_sha256 = cache_service.compute_file_sha256(src_path)
    cache_key = cache_service.compute_matte_cache_key(source_sha256, quality)
    return cache_service.lookup_matte_cache(cache_key)


def generate_ai_matte(
    media_path: Path,
    *,
    quality: str = "balanced",
    force: bool = False,
    progress_cb: Optional[Callable[[float, str], None]] = None,
    cancel_event: Optional[threading.Event] = None,
) -> Dict[str, Any]:
    """Generate (or return cached) grayscale alpha-matte MP4 matching ``media_path`` frame-for-frame."""
    src_path = Path(media_path)
    if not src_path.is_file():
        raise FileNotFoundError(f"Media file not found: {src_path}")

    q = (quality or "balanced").strip().lower()
    if q not in cache_service.ALLOWED_MATTE_QUALITIES:
        raise ValueError(f"Invalid matte quality '{quality}'. Allowed: {sorted(cache_service.ALLOWED_MATTE_QUALITIES)}")

    _check_cancelled(cancel_event)
    cache_service.ensure_cache_dirs()
    source_sha256 = cache_service.compute_file_sha256(src_path)
    cache_key = cache_service.compute_matte_cache_key(source_sha256, q)

    if not force:
        cached = cache_service.lookup_matte_cache(cache_key)
        if cached is not None:
            if progress_cb is not None:
                progress_cb(1.0, "Loaded cached AI matte")
            return cached

    if progress_cb is not None:
        progress_cb(0.02, "Verifying RVM AI matting model")

    model_path = ensure_rvm_model(cancel_event=cancel_event)
    _check_cancelled(cancel_event)

    src_w, src_h, src_fps, est_frames = _probe_video_fps_and_dims(src_path)
    pad_w = src_w & 1
    pad_h = src_h & 1
    enc_w = src_w + pad_w
    enc_h = src_h + pad_h
    downsample_ratio = compute_rvm_downsample_ratio(src_w, src_h, q)

    session, active_provider = get_rvm_session(model_path)
    if progress_cb is not None:
        progress_cb(0.05, f"Extracting AI alpha matte ({active_provider})")

    cache_dir = cache_service.get_matte_cache_dir(cache_key)
    tmp_dir = cache_service.MATTES_DIR / f".tmp_{cache_key}_{uuid.uuid4().hex[:8]}"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    tmp_matte = tmp_dir / "matte.mp4"

    cap: Optional[cv2.VideoCapture] = None
    proc: Optional[subprocess.Popen[bytes]] = None
    frames_written = 0
    started = time.perf_counter()

    try:
        cap = cv2.VideoCapture(str(src_path))
        if not cap.isOpened():
            raise AiMatteError(f"Failed to open source video: {src_path.name}")

        rec: List[np.ndarray] = [np.zeros((1, 1, 1, 1), dtype=np.float32) for _ in range(4)]
        ds_tensor = np.array([downsample_ratio], dtype=np.float32)
        last_report = 0.0

        with _INFERENCE_LOCK:
            _check_cancelled(cancel_event)
            proc = _spawn_matte_ffmpeg_encoder(
                width=enc_w,
                height=enc_h,
                fps=src_fps,
                output_path=tmp_matte,
            )
            assert proc.stdin is not None
            while True:
                _check_cancelled(cancel_event)
                ok, frame_bgr = cap.read()
                if not ok or frame_bgr is None:
                    break
                if frame_bgr.shape[1] != src_w or frame_bgr.shape[0] != src_h:
                    frame_bgr = cv2.resize(frame_bgr, (src_w, src_h), interpolation=cv2.INTER_LINEAR)

                src_tensor = _frame_bgr_to_rvm_tensor(frame_bgr)
                outputs = session.run(
                    ["pha", "r1o", "r2o", "r3o", "r4o"],
                    {
                        "src": src_tensor,
                        "r1i": rec[0],
                        "r2i": rec[1],
                        "r3i": rec[2],
                        "r4i": rec[3],
                        "downsample_ratio": ds_tensor,
                    },
                )
                pha = outputs[0]
                rec = list(outputs[1:5])

                pha_2d = pha[0, 0]
                if pha_2d.shape[0] != src_h or pha_2d.shape[1] != src_w:
                    pha_2d = cv2.resize(pha_2d, (src_w, src_h), interpolation=cv2.INTER_LINEAR)
                alpha_u8 = np.clip(np.round(pha_2d * 255.0), 0.0, 255.0).astype(np.uint8)
                if pad_w or pad_h:
                    alpha_u8 = cv2.copyMakeBorder(alpha_u8, 0, pad_h, 0, pad_w, cv2.BORDER_REPLICATE)

                try:
                    proc.stdin.write(np.ascontiguousarray(alpha_u8).tobytes())
                except BrokenPipeError as exc:
                    raise AiMatteError("FFmpeg matte encoder pipe closed unexpectedly") from exc

                frames_written += 1
                now = time.perf_counter()
                if progress_cb is not None and (now - last_report >= 0.15 or frames_written == 1):
                    last_report = now
                    denom = max(est_frames, frames_written + 1, 1)
                    frac = 0.05 + 0.90 * min(1.0, float(frames_written) / float(denom))
                    progress_cb(frac, f"AI matting frame {frames_written}/{est_frames or '?'}")

        _check_cancelled(cancel_event)
        if frames_written <= 0:
            raise AiMatteError(f"Video contained zero readable frames: {src_path.name}")

        proc.stdin.close()
        stderr_bytes = b""
        if proc.stderr is not None:
            try:
                stderr_bytes = proc.stderr.read()
            finally:
                proc.stderr.close()
        rc = proc.wait(timeout=120)
        if rc != 0:
            err_text = stderr_bytes.decode("utf-8", errors="replace").strip()
            raise AiMatteError(f"FFmpeg matte encode failed (code {rc}): {err_text}")

        if not tmp_matte.is_file() or tmp_matte.stat().st_size <= 0:
            raise AiMatteError("FFmpeg matte output was missing or empty.")

        duration_sec = round(float(frames_written) / float(src_fps), 6)
        meta = {
            "cache_key": cache_key,
            "source_sha256": source_sha256,
            "quality": q,
            "width": src_w,
            "height": src_h,
            "encoded_width": enc_w,
            "encoded_height": enc_h,
            "fps": round(src_fps, 6),
            "frame_count": frames_written,
            "duration_sec": duration_sec,
            "provider": active_provider,
            "downsample_ratio": downsample_ratio,
            "model_filename": app_config.RVM_MODEL_FILENAME,
            "model_sha256": app_config.RVM_MODEL_SHA256,
            "elapsed_seconds": round(time.perf_counter() - started, 3),
        }
        cache_service._atomic_write_json(tmp_dir / "meta.json", meta)

        if cache_dir.exists():
            if not force:
                race_hit = cache_service.lookup_matte_cache(cache_key)
                if race_hit is not None:
                    shutil.rmtree(tmp_dir, ignore_errors=True)
                    return race_hit
            shutil.rmtree(cache_dir, ignore_errors=True)

        tmp_dir.replace(cache_dir)
    except Exception:
        _terminate_process(proc)
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise
    finally:
        if cap is not None:
            cap.release()

    if progress_cb is not None:
        progress_cb(1.0, "AI alpha matte ready")

    return {
        "cache_key": cache_key,
        "source_sha256": source_sha256,
        "quality": q,
        "width": src_w,
        "height": src_h,
        "fps": round(src_fps, 6),
        "frame_count": frames_written,
        "duration_sec": round(float(frames_written) / float(src_fps), 6),
        "provider": active_provider,
        "downsample_ratio": downsample_ratio,
        "model_sha256": app_config.RVM_MODEL_SHA256,
        "matte_path": str(cache_dir / "matte.mp4"),
        "matte_url": f"{app_config.API_PREFIX}/media/matte/{cache_key}.mp4",
        "cached": False,
    }
