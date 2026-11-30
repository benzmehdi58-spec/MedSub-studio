"""Content-addressed SHA256 disk cache for audio waveforms and video filmstrip thumbnails."""

from __future__ import annotations

import hashlib
import json
import logging
import re
import shutil
import subprocess
import uuid
from pathlib import Path
from typing import Any, Dict, FrozenSet, List, Optional, Tuple

import cv2
import numpy as np

from ..config import API_PREFIX, STORAGE_DIR, resolve_ffmpeg_binary

logger = logging.getLogger("medsub.cache")

MEDIA_CACHE_DIR: Path = STORAGE_DIR / "media_cache"
WAVEFORMS_DIR: Path = MEDIA_CACHE_DIR / "waveforms"
THUMBNAILS_DIR: Path = MEDIA_CACHE_DIR / "thumbnails"
MATTES_DIR: Path = MEDIA_CACHE_DIR / "mattes"

WAVEFORM_SAMPLE_RATE: int = 16000
ALLOWED_WAVEFORM_LODS: FrozenSet[int] = frozenset({20, 50, 100, 200})

DEFAULT_THUMB_COUNT: int = 12
MAX_THUMB_COUNT: int = 120
DEFAULT_THUMB_WIDTH: int = 160
MIN_THUMB_WIDTH: int = 32
MAX_THUMB_WIDTH: int = 640

ALLOWED_MATTE_QUALITIES: FrozenSet[str] = frozenset({"fast", "balanced", "high"})

_DURATION_RE = re.compile(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)")
_AUDIO_STREAM_RE = re.compile(r"^\s*Stream\s+#\d+:\d+.*?:\s*Audio:", re.MULTILINE)
_VIDEO_STREAM_RE = re.compile(r"^\s*Stream\s+#\d+:\d+.*?:\s*Video:(.*)$", re.MULTILINE)

_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
_THUMB_KEY_RE = re.compile(r"^([0-9a-f]{64})_c(\d{1,3})_w(\d{2,4})$")
_MATTE_KEY_RE = re.compile(r"^([0-9a-f]{64})_rvm_(fast|balanced|high)$")
_FRAME_NAME_RE = re.compile(r"^frame_(\d{3,4})\.jpg$")


def ensure_cache_dirs() -> None:
    """Create disk cache directories for waveforms, thumbnails, and AI mattes if absent."""
    WAVEFORMS_DIR.mkdir(parents=True, exist_ok=True)
    THUMBNAILS_DIR.mkdir(parents=True, exist_ok=True)
    MATTES_DIR.mkdir(parents=True, exist_ok=True)


def compute_file_sha256(path: Path) -> str:
    """Compute lowercase SHA256 hex digest of `path` reading in 1MB chunks."""
    file_path = Path(path)
    if not file_path.is_file():
        raise FileNotFoundError(f"Media file not found: {file_path}")
    digest = hashlib.sha256()
    chunk_size = 1024 * 1024
    with file_path.open("rb") as handle:
        while chunk := handle.read(chunk_size):
            digest.update(chunk)
    return digest.hexdigest()


def get_waveform_cache_path(sha256: str, samples_per_second: int) -> Path:
    """Return the canonical JSON path for a cached waveform LOD entry."""
    return WAVEFORMS_DIR / f"{sha256}_{int(samples_per_second)}.json"


def get_thumbnail_cache_dir(sha256: str, count: int, thumb_width: int) -> Path:
    """Return the canonical directory path for a cached filmstrip thumbnail set."""
    return THUMBNAILS_DIR / f"{sha256}_c{int(count)}_w{int(thumb_width)}"


def _atomic_write_json(target_path: Path, payload: Dict[str, Any]) -> None:
    target_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = target_path.with_name(f".{target_path.name}.{uuid.uuid4().hex[:8]}.tmp")
    try:
        tmp_path.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
        tmp_path.replace(target_path)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


def _probe_media_streams(media_path: Path) -> Tuple[float, bool, bool]:
    """Return `(duration_sec, has_audio, has_video)` via bundled FFmpeg."""
    ffmpeg = resolve_ffmpeg_binary()
    result = subprocess.run(
        [ffmpeg, "-hide_banner", "-i", str(media_path)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
        timeout=30,
    )
    stderr = result.stderr or ""

    duration_sec = 0.0
    match = _DURATION_RE.search(stderr)
    if match:
        hours, minutes, seconds = match.groups()
        duration_sec = int(hours) * 3600 + int(minutes) * 60 + float(seconds)

    has_audio = bool(_AUDIO_STREAM_RE.search(stderr))
    has_video = any(
        "attached pic" not in line_tail.lower()
        for line_tail in _VIDEO_STREAM_RE.findall(stderr)
    )
    return duration_sec, has_audio, has_video


def _compute_waveform_peaks(
    samples: np.ndarray,
    sample_rate: int,
    samples_per_second: int,
) -> List[float]:
    """Compute normalized [0.0..1.0] RMS/peak envelope bins at `samples_per_second`."""
    if samples.size == 0:
        return []
    bin_size = max(1, sample_rate // samples_per_second)
    n_full = samples.size // bin_size
    bins: List[float] = []
    if n_full > 0:
        chunks = samples[: n_full * bin_size].reshape(n_full, bin_size)
        rms = np.sqrt(np.mean(chunks * chunks, axis=1))
        peak = np.max(np.abs(chunks), axis=1)
        combined = 0.6 * rms + 0.4 * peak
        bins.extend(combined.tolist())
    remainder = samples[n_full * bin_size :]
    if remainder.size > 0:
        rem_rms = float(np.sqrt(np.mean(remainder * remainder)))
        rem_peak = float(np.max(np.abs(remainder)))
        bins.append(0.6 * rem_rms + 0.4 * rem_peak)
    if not bins:
        return []
    arr = np.asarray(bins, dtype=np.float32)
    max_val = float(np.max(arr))
    if max_val <= 1e-6:
        return [0.0] * len(bins)
    divisor = max(max_val, 0.01)
    normalized = np.clip(arr / divisor, 0.0, 1.0)
    return [round(float(v), 4) for v in normalized.tolist()]


def lookup_waveform_cache(sha256: str, samples_per_second: int = 50) -> Optional[Dict[str, Any]]:
    """Return cached waveform payload (`cached=True`) if present and valid, else None."""
    if not _SHA256_RE.match(sha256) or samples_per_second not in ALLOWED_WAVEFORM_LODS:
        return None
    cache_file = get_waveform_cache_path(sha256, samples_per_second)
    if not cache_file.is_file():
        return None
    try:
        data = json.loads(cache_file.read_text(encoding="utf-8"))
        if (
            isinstance(data, dict)
            and data.get("sha256") == sha256
            and isinstance(data.get("peaks"), list)
            and int(data.get("samples_per_second", -1)) == int(samples_per_second)
        ):
            return {
                "sha256": sha256,
                "duration_sec": float(data.get("duration_sec", 0.0)),
                "samples_per_second": int(samples_per_second),
                "peaks": [float(v) for v in data["peaks"]],
                "cached": True,
            }
    except (OSError, ValueError, TypeError) as exc:
        logger.warning("Corrupted waveform cache entry %s ignored: %s", cache_file.name, exc)
    return None


def get_or_create_waveform(media_path: Path, samples_per_second: int = 50) -> Dict[str, Any]:
    """Decode audio to 16kHz mono PCM, compute normalized RMS/peak LOD envelope, and cache by SHA256."""
    if int(samples_per_second) not in ALLOWED_WAVEFORM_LODS:
        raise ValueError(
            f"Invalid samples_per_second={samples_per_second}. "
            f"Allowed LODs: {sorted(ALLOWED_WAVEFORM_LODS)}"
        )
    lod = int(samples_per_second)
    src_path = Path(media_path)
    if not src_path.is_file():
        raise FileNotFoundError(f"Media file not found: {src_path}")

    ensure_cache_dirs()
    sha256 = compute_file_sha256(src_path)

    cached = lookup_waveform_cache(sha256, lod)
    if cached is not None:
        return cached

    duration_sec, has_audio, has_video = _probe_media_streams(src_path)
    if not has_audio and not has_video:
        raise ValueError(f"Media file contains no readable audio or video stream: {src_path.name}")

    peaks: List[float] = []
    if has_audio:
        ffmpeg = resolve_ffmpeg_binary()
        cmd = [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(src_path),
            "-vn",
            "-sn",
            "-dn",
            "-f",
            "s16le",
            "-ac",
            "1",
            "-ar",
            str(WAVEFORM_SAMPLE_RATE),
            "pipe:1",
        ]
        proc = subprocess.run(cmd, capture_output=True, check=False, timeout=120)
        pcm = proc.stdout or b""
        if proc.returncode != 0 and not pcm:
            err_text = (proc.stderr or b"").decode("utf-8", errors="replace").strip()
            if "does not contain any stream" not in err_text.lower():
                raise RuntimeError(f"FFmpeg waveform extraction failed: {err_text or f'exit {proc.returncode}'}")
        elif len(pcm) >= 2:
            usable_len = len(pcm) - (len(pcm) % 2)
            samples = np.frombuffer(pcm[:usable_len], dtype=np.int16).astype(np.float32) / 32768.0
            pcm_duration = len(samples) / float(WAVEFORM_SAMPLE_RATE)
            if duration_sec <= 0.0:
                duration_sec = pcm_duration
            peaks = _compute_waveform_peaks(samples, WAVEFORM_SAMPLE_RATE, lod)

    payload = {
        "sha256": sha256,
        "duration_sec": round(float(duration_sec), 4),
        "samples_per_second": lod,
        "peaks": peaks,
    }
    _atomic_write_json(get_waveform_cache_path(sha256, lod), payload)
    return {**payload, "cached": False}


def _encode_resized_jpeg(frame: np.ndarray, thumb_width: int, quality: int = 82) -> bytes:
    """Resize BGR frame preserving aspect ratio and encode to JPEG bytes."""
    src_h, src_w = frame.shape[:2]
    target_w = int(thumb_width)
    target_h = max(2, int(round(src_h * (target_w / max(1, src_w)))))
    interp = cv2.INTER_AREA if target_w < src_w else cv2.INTER_LINEAR
    resized = cv2.resize(frame, (target_w, target_h), interpolation=interp)
    ok, encoded = cv2.imencode(".jpg", resized, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    if not ok:
        raise RuntimeError("Failed to JPEG-encode extracted thumbnail frame")
    return encoded.tobytes()


def _ffmpeg_extract_single_thumb(
    media_path: Path,
    target_time: float,
    out_path: Path,
    thumb_width: int,
) -> bool:
    """Fallback single-frame extraction via FFmpeg."""
    ffmpeg = resolve_ffmpeg_binary()
    cmd = [
        ffmpeg,
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-ss",
        f"{max(0.0, target_time):.3f}",
        "-i",
        str(media_path),
        "-frames:v",
        "1",
        "-vf",
        f"scale={int(thumb_width)}:-2",
        "-q:v",
        "4",
        str(out_path),
    ]
    res = subprocess.run(cmd, capture_output=True, check=False, timeout=30)
    return res.returncode == 0 and out_path.is_file() and out_path.stat().st_size > 0


def _extract_video_thumbnails(
    media_path: Path,
    dest_dir: Path,
    count: int,
    thumb_width: int,
    probed_duration: float,
) -> Tuple[float, List[str]]:
    """Extract `count` evenly spaced JPEG thumbnails into `dest_dir`."""
    duration_sec = max(0.0, float(probed_duration))
    frame_names: List[str] = []
    cap = cv2.VideoCapture(str(media_path))
    try:
        if cap.isOpened():
            fps = float(cap.get(cv2.CAP_PROP_FPS) or 0.0)
            total_frames = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
            if duration_sec <= 0.0 and fps > 0.0 and total_frames > 0:
                duration_sec = total_frames / fps

            if 0 < total_frames <= 300:
                # Sequential read avoids keyframe-seek failures on short synthetic/VFR clips.
                target_indices = [
                    min(total_frames - 1, int(((i + 0.5) / count) * total_frames))
                    for i in range(count)
                ]
                slots_by_idx: Dict[int, List[int]] = {}
                for slot, f_idx in enumerate(target_indices):
                    slots_by_idx.setdefault(f_idx, []).append(slot)

                encoded_by_slot: Dict[int, bytes] = {}
                last_jpg: Optional[bytes] = None
                last_frame: Optional[np.ndarray] = None
                idx = 0
                while True:
                    ok, frame = cap.read()
                    if not ok or frame is None:
                        break
                    last_frame = frame
                    if idx in slots_by_idx or idx == 0:
                        jpg = _encode_resized_jpeg(frame, thumb_width)
                        last_jpg = jpg
                        for slot in slots_by_idx.get(idx, ()):
                            encoded_by_slot[slot] = jpg
                    if len(encoded_by_slot) == count:
                        break
                    idx += 1

                if len(encoded_by_slot) < count and last_frame is not None:
                    last_jpg = _encode_resized_jpeg(last_frame, thumb_width)

                if last_jpg is not None:
                    for slot in range(count):
                        jpg_bytes = encoded_by_slot.get(slot, last_jpg)
                        fname = f"frame_{slot:03d}.jpg"
                        (dest_dir / fname).write_bytes(jpg_bytes)
                        frame_names.append(fname)
                    return duration_sec, frame_names
            else:
                for slot in range(count):
                    target_t = ((slot + 0.5) / count) * duration_sec if duration_sec > 0.0 else 0.0
                    if duration_sec > 0.02:
                        target_t = min(max(0.0, target_t), duration_sec - 0.01)
                    cap.set(cv2.CAP_PROP_POS_MSEC, target_t * 1000.0)
                    ok, frame = cap.read()
                    fname = f"frame_{slot:03d}.jpg"
                    out_path = dest_dir / fname
                    if ok and frame is not None:
                        out_path.write_bytes(_encode_resized_jpeg(frame, thumb_width))
                        frame_names.append(fname)
                    elif _ffmpeg_extract_single_thumb(media_path, target_t, out_path, thumb_width):
                        frame_names.append(fname)
                if frame_names:
                    return duration_sec, frame_names
    finally:
        cap.release()

    # Full FFmpeg fallback (e.g., if OpenCV couldn't open a Unicode path or codec).
    frame_names.clear()
    for slot in range(count):
        target_t = ((slot + 0.5) / count) * duration_sec if duration_sec > 0.0 else 0.0
        if duration_sec > 0.02:
            target_t = min(max(0.0, target_t), duration_sec - 0.01)
        fname = f"frame_{slot:03d}.jpg"
        out_path = dest_dir / fname
        if _ffmpeg_extract_single_thumb(media_path, target_t, out_path, thumb_width):
            frame_names.append(fname)

    if not frame_names:
        raise RuntimeError(f"Could not extract any video thumbnail frames from {media_path.name}")
    return duration_sec, frame_names


def lookup_thumbnails_cache(
    sha256: str,
    count: int = DEFAULT_THUMB_COUNT,
    thumb_width: int = DEFAULT_THUMB_WIDTH,
) -> Optional[Dict[str, Any]]:
    """Return cached filmstrip thumbnail metadata (`cached=True`) if valid on disk, else None."""
    if not _SHA256_RE.match(sha256):
        return None
    cache_key = f"{sha256}_c{int(count)}_w{int(thumb_width)}"
    thumb_dir = get_thumbnail_cache_dir(sha256, count, thumb_width)
    meta_path = thumb_dir / "meta.json"
    if not meta_path.is_file():
        return None
    try:
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        frames = meta.get("frames")
        if not isinstance(frames, list):
            return None
        for fname in frames:
            if not isinstance(fname, str) or not _FRAME_NAME_RE.match(fname):
                return None
            if not (thumb_dir / fname).is_file():
                return None
        return {
            "sha256": sha256,
            "duration_sec": float(meta.get("duration_sec", 0.0)),
            "count": len(frames),
            "thumb_width": int(meta.get("thumb_width", thumb_width)),
            "frame_urls": [f"{API_PREFIX}/media/thumb/{cache_key}/{fname}" for fname in frames],
            "cached": True,
        }
    except (OSError, ValueError, TypeError) as exc:
        logger.warning("Corrupted thumbnail cache entry %s ignored: %s", thumb_dir.name, exc)
        return None


def get_or_create_thumbnails(
    media_path: Path,
    count: int = DEFAULT_THUMB_COUNT,
    thumb_width: int = DEFAULT_THUMB_WIDTH,
) -> Dict[str, Any]:
    """Generate evenly spaced JPEG thumbnails and cache under `<sha256>_c<count>_w<width>/`."""
    count_i = int(count)
    width_i = int(thumb_width)
    if count_i < 1 or count_i > MAX_THUMB_COUNT:
        raise ValueError(f"Invalid thumbnail count={count_i}. Must be between 1 and {MAX_THUMB_COUNT}.")
    if width_i < MIN_THUMB_WIDTH or width_i > MAX_THUMB_WIDTH:
        raise ValueError(
            f"Invalid thumb_width={width_i}. Must be between {MIN_THUMB_WIDTH} and {MAX_THUMB_WIDTH}."
        )

    src_path = Path(media_path)
    if not src_path.is_file():
        raise FileNotFoundError(f"Media file not found: {src_path}")

    ensure_cache_dirs()
    sha256 = compute_file_sha256(src_path)

    cached = lookup_thumbnails_cache(sha256, count_i, width_i)
    if cached is not None:
        return cached

    duration_sec, has_audio, has_video = _probe_media_streams(src_path)
    if not has_audio and not has_video:
        raise ValueError(f"Media file contains no readable audio or video stream: {src_path.name}")

    cache_key = f"{sha256}_c{count_i}_w{width_i}"
    thumb_dir = get_thumbnail_cache_dir(sha256, count_i, width_i)
    tmp_dir = THUMBNAILS_DIR / f".tmp_{cache_key}_{uuid.uuid4().hex[:8]}"
    tmp_dir.mkdir(parents=True, exist_ok=True)

    try:
        frame_names: List[str] = []
        if has_video:
            duration_sec, frame_names = _extract_video_thumbnails(
                src_path, tmp_dir, count_i, width_i, duration_sec
            )

        meta = {
            "sha256": sha256,
            "duration_sec": round(float(duration_sec), 4),
            "count": len(frame_names),
            "requested_count": count_i,
            "thumb_width": width_i,
            "frames": frame_names,
        }
        (tmp_dir / "meta.json").write_text(json.dumps(meta, separators=(",", ":")), encoding="utf-8")

        if thumb_dir.exists():
            race_hit = lookup_thumbnails_cache(sha256, count_i, width_i)
            if race_hit is not None:
                shutil.rmtree(tmp_dir, ignore_errors=True)
                return race_hit
            shutil.rmtree(thumb_dir, ignore_errors=True)

        tmp_dir.replace(thumb_dir)
    except Exception:
        shutil.rmtree(tmp_dir, ignore_errors=True)
        raise

    return {
        "sha256": sha256,
        "duration_sec": round(float(duration_sec), 4),
        "count": len(frame_names),
        "thumb_width": width_i,
        "frame_urls": [f"{API_PREFIX}/media/thumb/{cache_key}/{fname}" for fname in frame_names],
        "cached": False,
    }


def validate_thumbnail_request(sha_key: str, frame_name: str) -> bool:
    """Strictly validate thumbnail cache key and JPEG frame filename against traversal."""
    if not sha_key or not frame_name:
        return False
    if Path(sha_key).name != sha_key or Path(frame_name).name != frame_name:
        return False
    return bool(_THUMB_KEY_RE.match(sha_key)) and bool(_FRAME_NAME_RE.match(frame_name))


def resolve_cached_thumbnail_path(sha_key: str, frame_name: str) -> Optional[Path]:
    """Resolve and verify a cached JPEG thumbnail path inside `THUMBNAILS_DIR`."""
    if not validate_thumbnail_request(sha_key, frame_name):
        return None
    base_dir = THUMBNAILS_DIR.resolve(strict=False)
    target = (base_dir / sha_key / frame_name).resolve(strict=False)
    if not target.is_relative_to(base_dir):
        return None
    if not target.is_file():
        return None
    return target


def compute_matte_cache_key(source_sha256: str, quality: str = "balanced") -> str:
    """Return canonical content-addressed cache key for an RVM alpha matte."""
    q = (quality or "balanced").strip().lower()
    if q not in ALLOWED_MATTE_QUALITIES:
        raise ValueError(f"Invalid matte quality '{quality}'. Allowed: {sorted(ALLOWED_MATTE_QUALITIES)}")
    if not _SHA256_RE.match(source_sha256):
        raise ValueError("source_sha256 must be a 64-char lowercase hex digest")
    return f"{source_sha256}_rvm_{q}"


def validate_matte_cache_key(cache_key: str) -> bool:
    """Validate an AI matte cache key against path traversal."""
    if not cache_key or Path(cache_key).name != cache_key:
        return False
    return bool(_MATTE_KEY_RE.match(cache_key))


def get_matte_cache_dir(cache_key: str) -> Path:
    """Return canonical directory path for a cached AI matte entry."""
    if not validate_matte_cache_key(cache_key):
        raise ValueError(f"Invalid matte cache_key: {cache_key}")
    return MATTES_DIR / cache_key


def lookup_matte_cache(cache_key: str) -> Optional[Dict[str, Any]]:
    """Return cached AI matte metadata (`cached=True`) if matte MP4 + metadata exist cleanly on disk."""
    if not validate_matte_cache_key(cache_key):
        return None
    matte_dir = get_matte_cache_dir(cache_key)
    meta_path = matte_dir / "meta.json"
    matte_file = matte_dir / "matte.mp4"
    if not meta_path.is_file() or not matte_file.is_file() or matte_file.stat().st_size <= 0:
        return None
    try:
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        if not isinstance(meta, dict):
            return None
        width = int(meta.get("width", 0))
        height = int(meta.get("height", 0))
        frame_count = int(meta.get("frame_count", 0))
        if width <= 0 or height <= 0 or frame_count <= 0:
            return None
        return {
            "cache_key": cache_key,
            "source_sha256": str(meta.get("source_sha256") or cache_key.split("_", 1)[0]),
            "quality": str(meta.get("quality") or cache_key.rsplit("_", 1)[-1]),
            "width": width,
            "height": height,
            "fps": float(meta.get("fps", 30.0)),
            "frame_count": frame_count,
            "duration_sec": float(meta.get("duration_sec", 0.0)),
            "provider": str(meta.get("provider") or "unknown"),
            "downsample_ratio": float(meta.get("downsample_ratio", 1.0)),
            "model_sha256": str(meta.get("model_sha256") or ""),
            "matte_path": str(matte_file),
            "matte_url": f"{API_PREFIX}/media/matte/{cache_key}.mp4",
            "cached": True,
        }
    except (OSError, ValueError, TypeError) as exc:
        logger.warning("Corrupted AI matte cache entry %s ignored: %s", matte_dir.name, exc)
        return None


def resolve_cached_matte_path(cache_key: str) -> Optional[Path]:
    """Resolve and verify a cached matte MP4 path inside `MATTES_DIR`."""
    if not validate_matte_cache_key(cache_key):
        return None
    base_dir = MATTES_DIR.resolve(strict=False)
    target = (base_dir / cache_key / "matte.mp4").resolve(strict=False)
    if not target.is_relative_to(base_dir):
        return None
    if not target.is_file() or target.stat().st_size <= 0:
        return None
    return target


def get_cache_stats() -> Dict[str, Any]:
    """Return disk cache entry counts and byte usage across waveforms, thumbnails, and AI mattes."""
    ensure_cache_dirs()
    waveform_entries = 0
    waveform_bytes = 0
    for item in WAVEFORMS_DIR.iterdir():
        if item.is_file() and item.suffix == ".json" and not item.name.startswith("."):
            waveform_entries += 1
            waveform_bytes += item.stat().st_size

    thumbnail_sets = 0
    thumbnail_files = 0
    thumbnail_bytes = 0
    for entry in THUMBNAILS_DIR.iterdir():
        if entry.is_dir() and _THUMB_KEY_RE.match(entry.name):
            thumbnail_sets += 1
            for child in entry.iterdir():
                if child.is_file():
                    thumbnail_bytes += child.stat().st_size
                    if child.suffix.lower() == ".jpg":
                        thumbnail_files += 1

    matte_entries = 0
    matte_bytes = 0
    for entry in MATTES_DIR.iterdir():
        if entry.is_dir() and _MATTE_KEY_RE.match(entry.name):
            matte_entries += 1
            for child in entry.iterdir():
                if child.is_file():
                    matte_bytes += child.stat().st_size

    return {
        "cache_dir": str(MEDIA_CACHE_DIR),
        "waveforms_dir": str(WAVEFORMS_DIR),
        "thumbnails_dir": str(THUMBNAILS_DIR),
        "mattes_dir": str(MATTES_DIR),
        "waveform_entries": waveform_entries,
        "waveform_bytes": waveform_bytes,
        "thumbnail_sets": thumbnail_sets,
        "thumbnail_files": thumbnail_files,
        "thumbnail_bytes": thumbnail_bytes,
        "matte_entries": matte_entries,
        "matte_bytes": matte_bytes,
        "total_bytes": waveform_bytes + thumbnail_bytes + matte_bytes,
    }
