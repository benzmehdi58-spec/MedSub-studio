"""Media asset caching endpoints for multi-LOD waveforms and filmstrip thumbnails."""

from __future__ import annotations

import mimetypes
from pathlib import Path
from typing import Any, Dict, FrozenSet, List, Optional

from fastapi import APIRouter, HTTPException, Query, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from pydantic import BaseModel

from ..config import (
    ALLOWED_AUDIO_EXTENSIONS,
    ALLOWED_VIDEO_EXTENSIONS,
    API_PREFIX,
    ASSETS_DIR,
    STORAGE_DIR,
)
from ..services.ai_matte_service import lookup_ai_matte_for_media
from ..services.cache_service import (
    ALLOWED_MATTE_QUALITIES,
    ALLOWED_WAVEFORM_LODS,
    DEFAULT_THUMB_COUNT,
    DEFAULT_THUMB_WIDTH,
    MAX_THUMB_COUNT,
    MAX_THUMB_WIDTH,
    MIN_THUMB_WIDTH,
    compute_file_sha256,
    compute_matte_cache_key,
    get_or_create_thumbnails,
    get_or_create_waveform,
    resolve_cached_matte_path,
    resolve_cached_thumbnail_path,
    validate_matte_cache_key,
    validate_thumbnail_request,
)

router = APIRouter(prefix=f"{API_PREFIX}/media", tags=["media"])

ALLOWED_MEDIA_EXTENSIONS: FrozenSet[str] = (
    frozenset(ALLOWED_AUDIO_EXTENSIONS)
    | frozenset(ALLOWED_VIDEO_EXTENSIONS)
    | frozenset({".avi", ".wmv", ".m4v", ".ts", ".mts", ".3gp", ".aiff", ".wma"})
)


class WaveformResponse(BaseModel):
    sha256: str
    duration_sec: float
    samples_per_second: int
    peaks: List[float]
    cached: bool


class ThumbnailsResponse(BaseModel):
    sha256: str
    duration_sec: float
    count: int
    thumb_width: int
    frame_urls: List[str]
    cached: bool


class MatteLookupResponse(BaseModel):
    cached: bool
    cache_key: str
    matte_url: Optional[str] = None
    meta: Optional[Dict[str, Any]] = None


def _resolve_valid_media_path(raw_media_path: str) -> Path:
    """Resolve and validate a local media file path, raising 400 or 404 on invalid/missing inputs."""
    cleaned = (raw_media_path or "").strip()
    if not cleaned or "\x00" in cleaned or cleaned.startswith("\\\\.\\"):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid media_path")

    candidate = Path(cleaned).expanduser()
    if candidate.is_absolute():
        resolved = candidate.resolve(strict=False)
    else:
        search_roots = (Path.cwd(), STORAGE_DIR, ASSETS_DIR)
        resolved = (Path.cwd() / candidate).resolve(strict=False)
        for root in search_roots:
            probe = (root / candidate).resolve(strict=False)
            if probe.is_file():
                resolved = probe
                break

    if not resolved.exists() or not resolved.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Media file not found: {raw_media_path}")

    if resolved.suffix.lower() not in ALLOWED_MEDIA_EXTENSIONS:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Unsupported media file extension '{resolved.suffix or '(none)'}'",
        )

    return resolved


@router.get("/waveform", response_model=WaveformResponse)
async def get_media_waveform(
    media_path: str = Query(..., description="Path to audio or video media file"),
    lod: int = Query(50, description="Waveform peaks per second (20, 50, 100, or 200)"),
) -> WaveformResponse:
    """Return normalized [0.0..1.0] waveform peaks at the requested LOD, backed by SHA256 disk cache."""
    if lod not in ALLOWED_WAVEFORM_LODS:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Invalid waveform LOD {lod}. Allowed values: {sorted(ALLOWED_WAVEFORM_LODS)}",
        )

    resolved_path = _resolve_valid_media_path(media_path)
    try:
        payload = await run_in_threadpool(get_or_create_waveform, resolved_path, lod)
    except FileNotFoundError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, str(exc)) from exc

    return WaveformResponse(**payload)


@router.get("/thumbnails", response_model=ThumbnailsResponse)
async def get_media_thumbnails(
    media_path: str = Query(..., description="Path to video or media file"),
    count: int = Query(DEFAULT_THUMB_COUNT, description="Number of evenly spaced thumbnails (1..120)"),
    width: int = Query(DEFAULT_THUMB_WIDTH, description="Thumbnail width in pixels (32..640)"),
) -> ThumbnailsResponse:
    """Return evenly spaced JPEG filmstrip thumbnail URLs, backed by SHA256 disk cache."""
    if count < 1 or count > MAX_THUMB_COUNT:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Invalid count={count}. Must be between 1 and {MAX_THUMB_COUNT}.",
        )
    if width < MIN_THUMB_WIDTH or width > MAX_THUMB_WIDTH:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Invalid width={width}. Must be between {MIN_THUMB_WIDTH} and {MAX_THUMB_WIDTH}.",
        )

    resolved_path = _resolve_valid_media_path(media_path)
    try:
        payload = await run_in_threadpool(get_or_create_thumbnails, resolved_path, count, width)
    except FileNotFoundError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, str(exc)) from exc

    return ThumbnailsResponse(**payload)


@router.get(
    "/thumb/{sha_key}/{frame_name}",
    responses={200: {"content": {"image/jpeg": {}}}},
)
def get_cached_thumbnail_frame(sha_key: str, frame_name: str):
    """Serve a cached JPEG filmstrip thumbnail frame with strict path-traversal guards."""
    if not validate_thumbnail_request(sha_key, frame_name):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid thumbnail cache key or filename")

    thumb_path = resolve_cached_thumbnail_path(sha_key, frame_name)
    if thumb_path is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Thumbnail frame not found")

    return FileResponse(
        thumb_path,
        media_type="image/jpeg",
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


@router.get("/matte/lookup", response_model=MatteLookupResponse)
async def lookup_cached_matte(
    media_path: str = Query(..., description="Local disk path to speaker video file"),
    quality: str = Query("balanced", description="Matte quality preset: fast, balanced, or high"),
) -> MatteLookupResponse:
    """Check whether an AI alpha matte is already cached for ``media_path`` without starting inference."""
    q = (quality or "balanced").strip().lower()
    if q not in ALLOWED_MATTE_QUALITIES:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Invalid matte quality '{quality}'. Allowed: {sorted(ALLOWED_MATTE_QUALITIES)}",
        )
    resolved_path = _resolve_valid_media_path(media_path)
    hit = await run_in_threadpool(lookup_ai_matte_for_media, resolved_path, q)
    if hit is not None:
        return MatteLookupResponse(
            cached=True,
            cache_key=hit["cache_key"],
            matte_url=hit["matte_url"],
            meta=hit,
        )
    source_sha256 = await run_in_threadpool(compute_file_sha256, resolved_path)
    return MatteLookupResponse(
        cached=False,
        cache_key=compute_matte_cache_key(source_sha256, q),
        matte_url=None,
        meta=None,
    )


@router.get(
    "/matte/{matte_key}",
    responses={200: {"content": {"video/mp4": {}}}},
)
def get_cached_matte_video(matte_key: str):
    """Serve a cached grayscale RVM alpha-matte MP4 with strict traversal guards and range support."""
    cache_key = matte_key[:-4] if matte_key.endswith(".mp4") else matte_key
    if not validate_matte_cache_key(cache_key):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid matte cache key")

    matte_path = resolve_cached_matte_path(cache_key)
    if matte_path is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Cached AI matte not found")

    return FileResponse(
        matte_path,
        media_type="video/mp4",
        headers={"Cache-Control": "public, max-age=31536000, immutable"},
    )


@router.get("/file")
def stream_local_media_file(
    path: str = Query(..., description="Local disk path to an existing audio or video media file"),
):
    """Stream a validated local audio/video asset with HTTP Range support for desktop playback."""
    resolved = _resolve_valid_media_path(path)
    guessed_mime, _ = mimetypes.guess_type(str(resolved))
    return FileResponse(resolved, media_type=guessed_mime or "application/octet-stream")
