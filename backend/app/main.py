"""MedSub Studio FastAPI application.

Endpoints:
    POST /api/transcribe-and-direct  audio -> word-timed cues + AI Director plan + SRT
    POST /api/translate-cues         cues -> translated cues (acoustic windows preserved)
    POST /api/fetch-broll            cues -> Pexels vertical B-roll pack (+ .zip)
    POST /api/preview-frame          single 1080x1920 PNG (kinetic text, emoji, motion graphic)
    POST /api/render                 audio (+ optional cues JSON or .srt) -> 60fps render job
"""

from __future__ import annotations

import asyncio
import base64
import io
import json
import logging
import math
import os
import shutil
import threading
import time
import uuid
import wave
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

from fastapi import FastAPI, File, Form, HTTPException, Query, Request, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from PIL import Image
from pydantic import TypeAdapter, ValidationError

from . import __version__
from .config import (
    ALLOWED_AUDIO_EXTENSIONS,
    ALLOWED_FONT_EXTENSIONS,
    ALLOWED_SRT_EXTENSIONS,
    API_PREFIX,
    APP_NAME,
    CORS_ORIGINS,
    DEFAULT_FONT_KEY,
    DEFAULT_PREVIEW_TEXT,
    DOWNLOADABLE_EXTENSIONS,
    FRONTEND_DIR,
    GEMINI_MODEL,
    MAX_AUDIO_UPLOAD_BYTES,
    MAX_CONCURRENT_RENDERS,
    MAX_FONT_UPLOAD_BYTES,
    MAX_SRT_UPLOAD_BYTES,
    OUTPUTS_DIR,
    TEMP_DIR,
    UPLOADS_DIR,
    ensure_directories,
    get_active_broll_providers,
    get_gemini_api_key,
    get_groq_api_key,
    get_pexels_api_key,
    get_pixabay_api_key,
    get_unsplash_access_key,
    resolve_ffmpeg_binary,
)
from .models import (
    EnrichedSubtitleCue,
    FetchBrollRequest,
    FetchBrollResponse,
    FontInfo,
    FontListResponse,
    JobState,
    JobStatus,
    MatteRequest,
    PreviewBase64Response,
    PreviewRequest,
    RenderConfig,
    TargetLanguage,
    TimelineSpec,
    TranscribeAndDirectResponse,
    TranslateCuesRequest,
    TranslateCuesResponse,
    VisualCuePlan,
    WordBoxInfo,
    utcnow,
)
from .routers.media import _resolve_valid_media_path, router as media_router
from .services.ai_director import AIDirector
from .services.ai_matte_service import MatteCancelledError, generate_ai_matte, select_onnx_providers
from .services.cache_service import (
    ALLOWED_MATTE_QUALITIES,
    compute_file_sha256,
    compute_matte_cache_key,
    lookup_matte_cache,
    resolve_cached_matte_path,
)
from .services.audio_transcriber import AudioTranscriber, cues_to_srt
from .services.background_engine import (
    BACKGROUNDS_DIR,
    build_studio_background_at_time,
    generate_ai_room_backgrounds,
    list_available_backgrounds,
    save_studio_background_png,
)
from .services.broll_fetcher import BrollFetcher
from .services.cut_service import (
    calculate_active_speech_segments,
    detect_silence,
    has_video_stream,
    remap_cues_to_edl,
    render_jump_cut_media,
)
from .services.font_manager import FontManager, FontNotFoundError, InvalidFontError
from .services.frame_renderer import FrameRenderer
from .services.matting_engine import (
    extract_greenscreen_transparent_video,
    get_cached_foreground_path,
    render_chromakey_studio_video,
)
from .services.scene_matcher import analyze_and_match_scene, refine_scene_with_ai
from .services.sfx_mixer import SfxMixer
from .services.video_pipeline import (
    PipelineError,
    RenderCancelledError,
    VideoPipeline,
    _resolve_media_asset,
    cues_from_srt,
    probe_audio_duration,
)

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s [%(name)s] %(message)s")
logger = logging.getLogger("medsub.api")

ensure_directories()

font_manager = FontManager()
sfx_mixer = SfxMixer()
pipeline = VideoPipeline(font_manager, sfx_mixer=sfx_mixer)
transcriber = AudioTranscriber()
director = AIDirector()
broll_fetcher = BrollFetcher()

_CUES_ADAPTER = TypeAdapter(List[EnrichedSubtitleCue])
_VALID_LANGUAGES = ("darija_mixed", "ar_fusha", "fr", "en")


# --------------------------------------------------------------------------- #
# Shared AI orchestration
# --------------------------------------------------------------------------- #
def transcribe_and_direct(
    audio_path: Path,
    target_language: TargetLanguage,
    words_per_line: int = 4,
    max_lines: int = 1,
) -> Dict[str, object]:
    """Groq/faster-whisper word timing -> Gemini Darija alignment/translation -> AI Director."""
    raw_words, asr_engine = transcriber.extract_acoustic_words(audio_path)
    if not raw_words:
        raise PipelineError("No speech could be detected in the uploaded audio.")
    cues, align_engine = transcriber.align_and_translate(
        audio_path,
        raw_words,
        target_language,
        words_per_line=words_per_line,
        max_lines=max_lines,
    )
    if not cues:
        raise PipelineError("Transcription produced no subtitle cues.")
    directed, director_engine = director.direct_cues(cues)
    return {
        "cues": directed,
        "engine_used": f"{asr_engine} + {align_engine} + {director_engine}",
    }


def _plans_are_default(cues: List[EnrichedSubtitleCue]) -> bool:
    default = VisualCuePlan()
    return all(c.visual_plan == default for c in cues)


# --------------------------------------------------------------------------- #
# Export Safety: Temp Sweep & Disk Space Preflight (TASK-BE-04)
# --------------------------------------------------------------------------- #
def sweep_stale_temp_files(temp_dir: Path = TEMP_DIR, max_age_seconds: int = 3600) -> int:
    """Delete orphaned temp files/directories in ``temp_dir`` older than ``max_age_seconds``."""
    if not temp_dir.exists() or not temp_dir.is_dir():
        return 0
    cutoff = time.time() - max(0, int(max_age_seconds))
    removed = 0
    for entry in list(temp_dir.iterdir()):
        try:
            mtime = entry.stat().st_mtime
            if mtime < cutoff:
                if entry.is_dir():
                    shutil.rmtree(entry, ignore_errors=True)
                else:
                    entry.unlink(missing_ok=True)
                removed += 1
        except OSError:
            continue
    return removed


def estimate_render_disk_bytes(
    duration_sec: float,
    width: int,
    height: int,
    fps: int,
    *,
    audio_rate_bps: int = 192_000,
    video_rate_bps: int = 8_000_000,
    transparent_bg: bool = False,
) -> int:
    """Compute realistic peak disk space requirement in bytes for preflight checks.

    All export paths stream raw frames through memory pipes into FFmpeg (``qtrle`` MOV for
    ``transparent_bg`` or ``libx264``/intermediate MP4 otherwise) rather than writing
    uncompressed raw frames to disk, so peak storage is proportional to compressed bitrate
    plus a 500 MiB safety margin.
    """
    dur = max(0.5, float(duration_sec))
    w = max(240, int(width))
    h = max(240, int(height))
    f = max(1, int(fps))
    px_scale = max(0.25, (w * h) / float(1920 * 1080))
    fps_scale = max(0.5, float(f) / 30.0)
    res_fps_factor = px_scale * (0.6 + 0.4 * fps_scale)
    if transparent_bg:
        # qtrle streams straight to a single .mov via pipe:0 (no duplicate intermediate file).
        eff_video_bps = max(float(video_rate_bps) * 2.5, 20_000_000.0) * res_fps_factor
        mux_multiplier = 1.0
    else:
        # Compressed intermediate + final muxed MP4 may coexist briefly before cleanup.
        eff_video_bps = float(video_rate_bps) * res_fps_factor
        mux_multiplier = 2.5
    encoded_budget = ((float(audio_rate_bps) + eff_video_bps) / 8.0) * dur * mux_multiplier
    safety_margin = 500 * 1024 * 1024
    return int(math.ceil(encoded_budget + safety_margin))


def check_disk_space_preflight(estimated_bytes: int, target_dir: Path = OUTPUTS_DIR) -> None:
    """Raise HTTP 507 Insufficient Storage when free disk space is below ``estimated_bytes``."""
    override_raw = os.getenv("MEDSUB_DISK_FREE_BYTES_OVERRIDE")
    if override_raw is not None and override_raw.strip() != "":
        free_bytes = int(override_raw)
    else:
        probe_dir = target_dir if target_dir.exists() else target_dir.parent
        free_bytes = shutil.disk_usage(str(probe_dir)).free
    if free_bytes < estimated_bytes:
        raise HTTPException(
            status_code=status.HTTP_507_INSUFFICIENT_STORAGE,
            detail=(
                f"Insufficient disk space for render: {free_bytes / (1024 ** 2):.1f} MB free, "
                f"requires {estimated_bytes / (1024 ** 2):.1f} MB estimated."
            ),
        )


# --------------------------------------------------------------------------- #
# Job manager
# --------------------------------------------------------------------------- #
class JobManager:
    """Thread-safe in-memory registry of render jobs backed by a worker pool with abort cancellation."""

    def __init__(self, max_workers: int) -> None:
        self._jobs: Dict[str, JobStatus] = {}
        self._cancel_events: Dict[str, threading.Event] = {}
        self._active_matte_keys: Dict[str, str] = {}
        self._lock = threading.Lock()
        self._executor = ThreadPoolExecutor(max_workers=max(1, max_workers), thread_name_prefix="render")

    def create(self, config: RenderConfig) -> JobStatus:
        job = JobStatus(job_id=uuid.uuid4().hex, config=config, message="Queued")
        with self._lock:
            self._jobs[job.job_id] = job
            self._cancel_events[job.job_id] = threading.Event()
        return job.model_copy(deep=True)

    def create_matte_job(self, cache_key: str, *, force: bool = False) -> tuple[JobStatus, bool]:
        """Create a new AI matte job or return an active in-flight job for ``cache_key``."""
        with self._lock:
            if not force:
                existing_id = self._active_matte_keys.get(cache_key)
                if existing_id:
                    existing = self._jobs.get(existing_id)
                    ev = self._cancel_events.get(existing_id)
                    if (
                        existing is not None
                        and existing.state not in (JobState.COMPLETED, JobState.FAILED)
                        and (ev is None or not ev.is_set())
                    ):
                        return existing.model_copy(deep=True), True
            job = JobStatus(
                job_id=uuid.uuid4().hex,
                job_type="matte",
                cache_key=cache_key,
                message="Queued AI matte extraction",
            )
            self._jobs[job.job_id] = job
            self._cancel_events[job.job_id] = threading.Event()
            self._active_matte_keys[cache_key] = job.job_id
        return job.model_copy(deep=True), False

    def create_cached_matte_job(self, meta: Dict[str, Any]) -> JobStatus:
        """Record and return an already-completed matte job for a disk cache hit."""
        now = utcnow()
        job = JobStatus(
            job_id=uuid.uuid4().hex,
            job_type="matte",
            state=JobState.COMPLETED,
            progress=1.0,
            message="Loaded cached AI matte",
            finished_at=now,
            cache_key=str(meta["cache_key"]),
            matte_url=str(meta["matte_url"]),
            cached=True,
            meta=meta,
        )
        with self._lock:
            self._jobs[job.job_id] = job
            self._cancel_events[job.job_id] = threading.Event()
        return job.model_copy(deep=True)

    def get(self, job_id: str) -> Optional[JobStatus]:
        with self._lock:
            job = self._jobs.get(job_id)
            return job.model_copy(deep=True) if job else None

    def get_cancel_event(self, job_id: str) -> Optional[threading.Event]:
        with self._lock:
            return self._cancel_events.get(job_id)

    def cancel(self, job_id: str) -> Optional[JobStatus]:
        with self._lock:
            ev = self._cancel_events.get(job_id)
            job = self._jobs.get(job_id)
            if ev is not None:
                ev.set()
            if job is not None and job.state not in (JobState.COMPLETED, JobState.FAILED):
                job.state = JobState.FAILED
                job.error = "Cancelled"
                job.message = (
                    "AI matte cancelled by user or disconnect"
                    if job.job_type == "matte"
                    else "Render cancelled by user or disconnect"
                )
                job.finished_at = utcnow()
                job.updated_at = utcnow()
                if job.cache_key and self._active_matte_keys.get(job.cache_key) == job_id:
                    self._active_matte_keys.pop(job.cache_key, None)
            return job.model_copy(deep=True) if job else None

    def cancel_all(self) -> None:
        with self._lock:
            for ev in self._cancel_events.values():
                ev.set()

    def list(self) -> List[JobStatus]:
        with self._lock:
            return [job.model_copy(deep=True) for job in sorted(self._jobs.values(), key=lambda j: j.created_at, reverse=True)]

    def update(self, job_id: str, **changes) -> None:
        with self._lock:
            job = self._jobs.get(job_id)
            if job is None:
                return
            for key, value in changes.items():
                setattr(job, key, value)
            job.updated_at = utcnow()

    def run(
        self,
        job_id: str,
        audio_path: Path,
        config: RenderConfig,
        cues: Optional[List[EnrichedSubtitleCue]] = None,
        srt_path: Optional[Path] = None,
        owned_temp_files: Optional[Sequence[Path]] = None,
    ) -> JobStatus:
        """Execute the pipeline synchronously in the calling thread, honoring cancellation & cleanup."""
        ext = ".mov" if config.transparent_bg else ".mp4"
        output_name = f"medsub_{job_id}{ext}"
        output_path = OUTPUTS_DIR / output_name
        sfx_name = f"medsub_{job_id}_sfx_track.wav"
        srt_name = f"medsub_{job_id}.srt"
        cancel_event = self.get_cancel_event(job_id)
        cleanup_targets = list(owned_temp_files) if owned_temp_files is not None else [p for p in (audio_path, srt_path) if p is not None]

        def on_progress(state: JobState, progress: float, message: str) -> None:
            if state is JobState.COMPLETED:
                return
            self.update(job_id, state=state, progress=round(min(max(progress, 0.0), 0.999), 4), message=message)

        try:
            if cancel_event is not None and cancel_event.is_set():
                raise RenderCancelledError("Job cancelled before start")

            # 1. Resolve cues: respect user's manual timeline (including 0 cues!) without forcing Auto-Transcribe.
            if cues is not None:
                working = cues
            elif srt_path is not None:
                self.update(job_id, state=JobState.PARSING, progress=0.0, message="Parsing subtitles")
                working = cues_from_srt(srt_path, config.min_word_duration)
            elif getattr(config, "timeline", None) is not None and (
                getattr(config.timeline, "background_clips", [])
                or getattr(config.timeline, "overlay_clips", [])
                or getattr(config.timeline, "audio_clips", [])
            ):
                working = list(getattr(config.timeline, "cues", []) or [])
            elif getattr(config, "enable_speaker_video", True) and has_video_stream(audio_path):
                working = []
            else:
                self.update(job_id, state=JobState.TRANSCRIBING, progress=0.0, message="Transcribing Darija audio")
                result = transcribe_and_direct(
                    audio_path,
                    config.target_language,
                    words_per_line=config.words_per_line,
                    max_lines=config.max_lines,
                )
                working = result["cues"]  # type: ignore[assignment]

            # 2. Optional B-roll download (composited behind captions + .zip pack).
            broll_zip_url: Optional[str] = None
            if working and config.enable_broll and not config.transparent_bg:
                self.update(job_id, state=JobState.DIRECTING, progress=0.015, message="Fetching Pexels B-roll")
                _, _, broll_zip_url, working = broll_fetcher.fetch_for_cues(working, job_id=job_id, create_zip=True)

            srt_download_url: Optional[str] = None
            if working:
                (OUTPUTS_DIR / srt_name).write_text(cues_to_srt(working), encoding="utf-8")
                srt_download_url = f"{API_PREFIX}/download/{srt_name}"
            self.update(job_id, cues=working, srt_download_url=srt_download_url, broll_zip_url=broll_zip_url)

            # 3. Render + mux with cancellation hook.
            stats = pipeline.render_cues(
                audio_path,
                working,
                config,
                output_path,
                progress=on_progress,
                sfx_output_path=(OUTPUTS_DIR / sfx_name) if config.enable_sfx else None,
                cancel_event=cancel_event,
            )
            sfx_url = f"{API_PREFIX}/download/{sfx_name}" if config.enable_sfx and (OUTPUTS_DIR / sfx_name).is_file() else None
            self.update(
                job_id,
                state=JobState.COMPLETED,
                progress=1.0,
                message="Render complete",
                stats=stats,
                output_filename=output_name,
                download_url=f"{API_PREFIX}/download/{output_name}",
                sfx_download_url=sfx_url,
                finished_at=utcnow(),
            )
        except RenderCancelledError as exc:
            logger.info("Render job %s cancelled: %s", job_id, exc)
            output_path.unlink(missing_ok=True)
            (OUTPUTS_DIR / sfx_name).unlink(missing_ok=True)
            (OUTPUTS_DIR / srt_name).unlink(missing_ok=True)
            self.update(job_id, state=JobState.FAILED, message="Render cancelled", error=str(exc), finished_at=utcnow())
        except Exception as exc:
            logger.exception("Render job %s failed", job_id)
            output_path.unlink(missing_ok=True)
            self.update(job_id, state=JobState.FAILED, message="Render failed", error=str(exc), finished_at=utcnow())
        finally:
            for path in cleanup_targets:
                if path is None:
                    continue
                try:
                    path.unlink(missing_ok=True)
                except OSError:
                    pass
        return self.get(job_id)  # type: ignore[return-value]

    def submit(
        self,
        job_id: str,
        audio_path: Path,
        config: RenderConfig,
        cues=None,
        srt_path=None,
        owned_temp_files: Optional[Sequence[Path]] = None,
    ) -> None:
        self._executor.submit(self.run, job_id, audio_path, config, cues, srt_path, owned_temp_files)

    def run_matte(
        self,
        job_id: str,
        media_path: Path,
        cache_key: str,
        quality: str = "balanced",
        force: bool = False,
        owned_temp_files: Optional[Sequence[Path]] = None,
    ) -> JobStatus:
        """Execute RVM AI matte extraction in a worker thread with progress & cancellation."""
        cancel_event = self.get_cancel_event(job_id)
        cleanup_targets = list(owned_temp_files or [])

        def on_progress(progress: float, message: str) -> None:
            if cancel_event is not None and cancel_event.is_set():
                return
            self.update(
                job_id,
                state=JobState.RENDERING,
                progress=round(min(max(progress, 0.0), 0.999), 4),
                message=message,
            )

        try:
            self.update(job_id, state=JobState.RENDERING, progress=0.01, message="Preparing AI matte extraction")
            meta = generate_ai_matte(
                media_path,
                quality=quality,
                force=force,
                progress_cb=on_progress,
                cancel_event=cancel_event,
            )
            self.update(
                job_id,
                state=JobState.COMPLETED,
                progress=1.0,
                message="AI alpha matte ready",
                cache_key=str(meta["cache_key"]),
                matte_url=str(meta["matte_url"]),
                cached=bool(meta.get("cached", False)),
                meta=meta,
                finished_at=utcnow(),
            )
        except MatteCancelledError as exc:
            logger.info("AI matte job %s cancelled: %s", job_id, exc)
            self.update(job_id, state=JobState.FAILED, message="AI matte cancelled", error=str(exc), finished_at=utcnow())
        except Exception as exc:
            logger.exception("AI matte job %s failed", job_id)
            self.update(job_id, state=JobState.FAILED, message="AI matte failed", error=str(exc), finished_at=utcnow())
        finally:
            with self._lock:
                if self._active_matte_keys.get(cache_key) == job_id:
                    self._active_matte_keys.pop(cache_key, None)
            for p in cleanup_targets:
                if p is None:
                    continue
                try:
                    p.unlink(missing_ok=True)
                except OSError:
                    pass
        return self.get(job_id)  # type: ignore[return-value]

    def submit_matte(
        self,
        job_id: str,
        media_path: Path,
        cache_key: str,
        quality: str = "balanced",
        force: bool = False,
        owned_temp_files: Optional[Sequence[Path]] = None,
    ) -> None:
        self._executor.submit(self.run_matte, job_id, media_path, cache_key, quality, force, owned_temp_files)

    def shutdown(self) -> None:
        self.cancel_all()
        self._executor.shutdown(wait=False, cancel_futures=True)


jobs = JobManager(MAX_CONCURRENT_RENDERS)


# --------------------------------------------------------------------------- #
# Lifespan
# --------------------------------------------------------------------------- #
@asynccontextmanager
async def lifespan(_: FastAPI):
    ensure_directories()
    swept = sweep_stale_temp_files(TEMP_DIR, max_age_seconds=3600)
    if swept:
        logger.info("Startup temp sweep removed %d stale entries from %s", swept, TEMP_DIR)
    threading.Thread(target=font_manager.prefetch_presets, name="font-prefetch", daemon=True).start()
    sfx_mixer.ensure_sfx_assets()
    try:
        logger.info("FFmpeg binary: %s", resolve_ffmpeg_binary())
    except RuntimeError as exc:
        logger.error(str(exc))
    logger.info(
        "AI engines: groq=%s gemini=%s unsplash=%s broll_providers=%s",
        bool(get_groq_api_key()),
        bool(get_gemini_api_key()),
        bool(get_unsplash_access_key()),
        get_active_broll_providers(),
    )
    yield
    jobs.shutdown()


app = FastAPI(
    title=f"{APP_NAME} API",
    version=__version__,
    description="Algerian Darija auto-transcription, AI video direction and 1080x1920 60fps kinetic caption rendering.",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials="*" not in CORS_ORIGINS,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Render-Time-Ms", "X-Word-Count", "Content-Disposition"],
)


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
def _extension(upload: UploadFile) -> str:
    return Path(upload.filename or "").suffix.lower()


async def _save_upload(upload: UploadFile, destination: Path, max_bytes: int) -> int:
    written = 0
    try:
        with destination.open("wb") as handle:
            while chunk := await upload.read(1024 * 1024):
                written += len(chunk)
                if written > max_bytes:
                    raise HTTPException(
                        status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                        f"'{upload.filename}' exceeds the {max_bytes // (1024 * 1024)} MB limit",
                    )
                handle.write(chunk)
    except HTTPException:
        destination.unlink(missing_ok=True)
        raise
    except OSError as exc:
        destination.unlink(missing_ok=True)
        logger.error("Failed to save uploaded file %s: %s", upload.filename, exc)
        raise HTTPException(
            status.HTTP_507_INSUFFICIENT_STORAGE,
            f"Disk storage error while saving '{upload.filename}': {exc}",
        ) from exc
    finally:
        await upload.close()
    if written == 0:
        destination.unlink(missing_ok=True)
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"'{upload.filename}' is empty")
    return written


async def _save_audio_or_400(audio_file: UploadFile) -> Path:
    if _extension(audio_file) not in ALLOWED_AUDIO_EXTENSIONS:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Unsupported audio type. Allowed: {sorted(ALLOWED_AUDIO_EXTENSIONS)}")
    path = UPLOADS_DIR / f"{uuid.uuid4().hex}_audio{_extension(audio_file)}"
    await _save_upload(audio_file, path, MAX_AUDIO_UPLOAD_BYTES)
    return path


_ALLOWED_SCENE_FRAME_EXTENSIONS = set(ALLOWED_AUDIO_EXTENSIONS) | {".jpg", ".jpeg", ".png", ".webp", ".bmp"}


async def _save_scene_frame_or_media(upload: UploadFile) -> Path:
    ext = _extension(upload) or ".jpg"
    if ext not in _ALLOWED_SCENE_FRAME_EXTENSIONS:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Unsupported subject frame/video format '{ext}'. Allowed: {sorted(_ALLOWED_SCENE_FRAME_EXTENSIONS)}",
        )
    path = UPLOADS_DIR / f"{uuid.uuid4().hex}_scene{ext}"
    await _save_upload(upload, path, MAX_AUDIO_UPLOAD_BYTES)
    return path


def _parse_config(raw: Optional[str]) -> RenderConfig:
    try:
        return RenderConfig.model_validate_json(raw) if raw and raw.strip() else RenderConfig()
    except ValidationError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, exc.errors(include_url=False)) from exc


def _parse_cues(raw: Optional[str]) -> Optional[List[EnrichedSubtitleCue]]:
    if not raw or not raw.strip():
        return None
    try:
        data = json.loads(raw)
        if isinstance(data, dict) and "cues" in data:
            data = data["cues"]
        cues = _CUES_ADAPTER.validate_python(data)
    except (ValueError, ValidationError) as exc:
        detail = exc.errors(include_url=False) if isinstance(exc, ValidationError) else str(exc)
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, detail) from exc
    return cues


def _validate_language(value: str) -> TargetLanguage:
    value = (value or "darija_mixed").strip()
    if value not in _VALID_LANGUAGES:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"target_language must be one of {list(_VALID_LANGUAGES)}")
    return value  # type: ignore[return-value]


def _load_font_or_400(config: RenderConfig):
    try:
        return font_manager.get_font(config.font_choice, config.font_size)
    except FontNotFoundError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc


# --------------------------------------------------------------------------- #
# System / config / fonts
# --------------------------------------------------------------------------- #
@app.get(f"{API_PREFIX}/health", tags=["system"])
def health() -> dict:
    try:
        ffmpeg = resolve_ffmpeg_binary()
    except RuntimeError:
        ffmpeg = None
    try:
        matte_providers = select_onnx_providers()
    except Exception:
        matte_providers = []
    return {
        "status": "ok",
        "app": APP_NAME,
        "version": __version__,
        "ffmpeg": ffmpeg,
        "ai": {
            "transcription": "groq:whisper-large-v3" if get_groq_api_key() else "faster-whisper (local fallback)",
            "alignment": f"gemini:{GEMINI_MODEL}" if get_gemini_api_key() else "local-darija-aligner",
            "director": f"gemini:{GEMINI_MODEL}" if get_gemini_api_key() else "heuristic-darija-director",
            "broll_providers": get_active_broll_providers(),
            "ai_matte_providers": matte_providers,
            "compositor": "unified-cpu-5layer (chroma-key + 10Hz-face-rig + studio-cards + rtl-boxes + -14LUFS)",
        },
    }


@app.post(f"{API_PREFIX}/matte", response_model=JobStatus, tags=["ai"])
async def create_ai_matte_endpoint(
    request: Request,
    media_file: Optional[UploadFile] = File(None, description="Optional speaker video upload fallback when no disk path is available"),
    media_path: Optional[str] = Form(None, description="Local disk path to speaker video file"),
    quality: str = Form("balanced", description="Matte quality preset: 'fast', 'balanced', or 'high'"),
    force: bool = Form(False, description="Bypass cached matte and regenerate"),
    sync: bool = Query(False, description="Wait for AI matte extraction to finish before responding"),
):
    """Generate (or return cached) grayscale RVM AI alpha-matte video tracked via JobManager."""
    content_type = (request.headers.get("content-type") or "").lower()
    owned_temp_files: List[Path] = []
    resolved_path: Optional[Path] = None
    eff_quality = (quality or "balanced").strip().lower()
    eff_force = bool(force)
    eff_sync = bool(sync)

    try:
        if "application/json" in content_type:
            try:
                body = await request.json()
            except Exception as exc:
                raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Invalid JSON payload: {exc}") from exc
            try:
                req = MatteRequest.model_validate(body)
            except ValidationError as exc:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, exc.errors(include_url=False)) from exc
            eff_quality = req.quality
            eff_force = bool(req.force)
            eff_sync = bool(req.sync or sync)
            try:
                resolved_path = _resolve_valid_media_path(req.media_path)
            except HTTPException:
                fallback = _resolve_media_asset(req.media_path)
                if fallback is None:
                    raise
                resolved_path = fallback
        else:
            if eff_quality not in ALLOWED_MATTE_QUALITIES:
                raise HTTPException(
                    status.HTTP_422_UNPROCESSABLE_ENTITY,
                    f"Invalid matte quality '{quality}'. Allowed: {sorted(ALLOWED_MATTE_QUALITIES)}",
                )
            if media_file is not None and media_file.filename:
                resolved_path = await _save_audio_or_400(media_file)
                owned_temp_files.append(resolved_path)
            elif media_path and media_path.strip():
                try:
                    resolved_path = _resolve_valid_media_path(media_path)
                except HTTPException:
                    fallback = _resolve_media_asset(media_path)
                    if fallback is None:
                        raise
                    resolved_path = fallback
            else:
                raise HTTPException(
                    status.HTTP_400_BAD_REQUEST,
                    "Provide either JSON {media_path} or multipart media_path/media_file.",
                )

        if not await run_in_threadpool(has_video_stream, resolved_path):
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                "AI matte extraction requires a video file with a readable video stream.",
            )

        source_sha256 = await run_in_threadpool(compute_file_sha256, resolved_path)
        cache_key = compute_matte_cache_key(source_sha256, eff_quality)

        if not eff_force:
            cached_hit = await run_in_threadpool(lookup_matte_cache, cache_key)
            if cached_hit is not None:
                for p in owned_temp_files:
                    p.unlink(missing_ok=True)
                return jobs.create_cached_matte_job(cached_hit)

        job, already_running = jobs.create_matte_job(cache_key, force=eff_force)
        if already_running:
            for p in owned_temp_files:
                p.unlink(missing_ok=True)
            if not eff_sync:
                return JSONResponse(status_code=202, content=job.model_dump(mode="json"))

        if eff_sync:
            if already_running:
                while True:
                    cur = jobs.get(job.job_id)
                    if cur is None or cur.state in (JobState.COMPLETED, JobState.FAILED):
                        result = cur or job
                        break
                    if await request.is_disconnected():
                        jobs.cancel(job.job_id)
                        raise HTTPException(status_code=499, detail="AI matte aborted due to client disconnect")
                    await asyncio.sleep(0.1)
            else:
                task = asyncio.create_task(
                    run_in_threadpool(
                        jobs.run_matte,
                        job.job_id,
                        resolved_path,
                        cache_key,
                        eff_quality,
                        eff_force,
                        owned_temp_files,
                    )
                )
                while not task.done():
                    done, _ = await asyncio.wait({task}, timeout=0.15)
                    if not done and await request.is_disconnected():
                        logger.warning("Client disconnected during matte job %s; cancelling.", job.job_id)
                        jobs.cancel(job.job_id)
                        await task
                        raise HTTPException(status_code=499, detail="AI matte aborted due to client disconnect")
                result = await task
            if result.state is JobState.FAILED:
                return JSONResponse(status_code=500, content=result.model_dump(mode="json"))
            return result

        jobs.submit_matte(
            job.job_id,
            resolved_path,
            cache_key,
            eff_quality,
            eff_force,
            owned_temp_files,
        )
        return JSONResponse(status_code=202, content=job.model_dump(mode="json"))
    except Exception:
        for p in owned_temp_files:
            try:
                p.unlink(missing_ok=True)
            except OSError:
                pass
        raise


@app.post(f"{API_PREFIX}/cut-silence", tags=["ai"])
async def cut_silence_endpoint(
    media_file: Optional[UploadFile] = File(None, description="Video or Audio file for silence jump-cutting"),
    audio_file: Optional[UploadFile] = File(None, description="Legacy alias for media_file"),
    cues: Optional[str] = Form(None, description="Optional EnrichedSubtitleCue[] JSON to remap to the new EDL"),
    noise_db: float = Form(-35.0, ge=-65.0, le=-10.0),
    min_silence_duration: float = Form(0.35, ge=0.1, le=5.0),
    min_silence_dur: Optional[float] = Form(None, ge=0.1, le=5.0),
    padding_ms: float = Form(75.0, ge=0.0, le=500.0),
) -> dict:
    """Detect dead-air silence, render the jump-cut video/audio, and remap any existing cues."""
    upload = media_file or audio_file
    if upload is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Provide media_file or audio_file")
    eff_min_silence = float(min_silence_dur if min_silence_dur is not None else min_silence_duration)
    pad_sec = max(0.0, float(padding_ms) / 1000.0)
    parsed_cues = _parse_cues(cues) or []

    media_path = await _save_audio_or_400(upload)
    ext = media_path.suffix.lower() or ".mp4"
    if ext not in (".mp4", ".mov", ".wav", ".mp3", ".m4a"):
        ext = ".mp4"
    cut_name = f"smartcut_{uuid.uuid4().hex[:10]}{ext}"
    cut_output_path = OUTPUTS_DIR / cut_name

    try:
        silences = await run_in_threadpool(detect_silence, media_path, int(round(noise_db)), eff_min_silence)
        active = await run_in_threadpool(
            calculate_active_speech_segments,
            media_path,
            silences,
            pad_sec,
            0.20,
            int(round(noise_db)),
            eff_min_silence,
        )
        raw_dur = await run_in_threadpool(probe_audio_duration, media_path) or 0.0
        rendered_path, cut_dur = await run_in_threadpool(
            render_jump_cut_media, media_path, cut_output_path, active
        )
        remapped_cues = (
            await run_in_threadpool(remap_cues_to_edl, parsed_cues, active)
            if parsed_cues
            else []
        )
        if rendered_path != cut_output_path and rendered_path.is_file():
            import shutil

            shutil.copy2(rendered_path, cut_output_path)
    finally:
        media_path.unlink(missing_ok=True)

    return {
        "segments_count": len(active),
        "original_duration": round(raw_dur, 3),
        "cut_duration": round(cut_dur, 3),
        "saved_seconds": round(max(0.0, raw_dur - cut_dur), 3),
        "download_url": f"{API_PREFIX}/download/{cut_name}" if cut_output_path.is_file() else None,
        "cues": remapped_cues,
        "silences": silences,
        "active_segments": active,
    }


@app.post(f"{API_PREFIX}/extract-greenscreen", tags=["ai"])
async def extract_greenscreen_only_endpoint(
    media_file: Optional[UploadFile] = File(None, description="Speaker video with green/blue screen"),
    audio_file: Optional[UploadFile] = File(None, description="Alias for media_file"),
    key_color: str = Form("auto", description="'auto' or hex color like '#00FF00'"),
    similarity: float = Form(0.16, ge=0.01, le=0.50),
    blend: float = Form(0.05, ge=0.0, le=0.30),
    despill_mix: float = Form(0.85, ge=0.0, le=1.0),
    edge_choke: float = Form(18.0, ge=0.0, le=60.0),
    edge_blur: float = Form(0.6, ge=0.1, le=4.0),
    denoise: float = Form(1.5, ge=0.0, le=5.0),
    quality_mode: str = Form("high", description="Processing quality mode: 'fast', 'balanced', or 'high'"),
    key_mode: str = Form("chroma", description="Keying mode: 'chroma' (default) or 'ai'"),
    matte_cache_key: Optional[str] = Form(None, description="Optional cached AI matte cache key"),
    ai_edge_refine: float = Form(0.0, ge=-50.0, le=50.0),
    ai_feather: float = Form(0.0, ge=0.0, le=10.0),
) -> dict:
    """Phase 2 — Dedicated Background Removal ONLY (Transparent RGBA Foreground Extraction).

    Removes ONLY the background (via chroma key or AI Matte) without compositing a new one, preserves
    original resolution, frame rate, duration, and audio, and caches the extracted transparent
    foreground (`foreground_id`) so subsequent background changes never re-run extraction.
    """
    eff_key_mode = (key_mode or "chroma").strip().lower()
    if eff_key_mode not in ("chroma", "ai"):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "key_mode must be 'chroma' or 'ai'")

    upload = media_file or audio_file
    if upload is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Provide a video file (media_file)")
    media_path = await _save_audio_or_400(upload)
    alpha_name = f"transparent_subject_{uuid.uuid4().hex[:10]}.mov"
    alpha_output_path = OUTPUTS_DIR / alpha_name
    try:
        if not await run_in_threadpool(has_video_stream, media_path):
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                "Green-screen removal requires a video file (.mp4, .mov, .mkv, .webm)",
            )
        resolved_matte_path = (
            await run_in_threadpool(resolve_cached_matte_path, matte_cache_key.strip())
            if eff_key_mode == "ai" and matte_cache_key and matte_cache_key.strip()
            else None
        )
        _, used_hex, fg_id, meta = await run_in_threadpool(
            extract_greenscreen_transparent_video,
            media_path,
            alpha_output_path,
            key_color,
            float(similarity),
            float(blend),
            float(despill_mix),
            float(edge_choke),
            float(edge_blur),
            float(denoise),
            str(quality_mode or "high"),
            key_mode=eff_key_mode,
            matte_path=resolved_matte_path,
            ai_edge_refine=float(ai_edge_refine),
            ai_feather=float(ai_feather),
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Green-screen extraction failed")
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, str(exc)) from exc
    finally:
        media_path.unlink(missing_ok=True)

    return {
        "status": "ok",
        "mode": "transparent_alpha_only",
        "key_mode": eff_key_mode,
        "foreground_id": fg_id,
        "key_color_used": used_hex,
        "download_url": f"{API_PREFIX}/download/{alpha_name}",
        "output_filename": alpha_name,
        "metadata": meta,
    }


@app.post(f"{API_PREFIX}/remove-greenscreen", tags=["ai"])
async def remove_greenscreen_endpoint(
    media_file: Optional[UploadFile] = File(None, description="Speaker video with green/blue screen"),
    audio_file: Optional[UploadFile] = File(None, description="Alias for media_file"),
    foreground_id: Optional[str] = Form(None, description="Optional cached transparent foreground_id from Phase 2"),
    studio_theme: str = Form("room_teal_slats", description="Room or studio background ID"),
    key_color: str = Form("auto", description="'auto' or hex color like '#00FF00'"),
    similarity: float = Form(0.16, ge=0.01, le=0.50),
    blend: float = Form(0.05, ge=0.0, le=0.30),
    despill_mix: float = Form(0.85, ge=0.0, le=1.0),
    edge_choke: float = Form(18.0, ge=0.0, le=60.0),
    edge_blur: float = Form(0.6, ge=0.1, le=4.0),
    denoise: float = Form(0.0, ge=0.0, le=5.0),
    bg_blur: float = Form(8.0, ge=0.0, le=50.0),
    bg_depth_blur: float = Form(0.0, ge=0.0, le=50.0),
    bg_dim: float = Form(-8.0, ge=-80.0, le=40.0),
    bg_brightness: float = Form(0.0, ge=-50.0, le=50.0),
    bg_contrast: float = Form(0.0, ge=-50.0, le=50.0),
    bg_saturation: float = Form(0.0, ge=-50.0, le=50.0),
    bg_warmth: float = Form(0.0, ge=-50.0, le=50.0),
    bg_tint: float = Form(0.0, ge=-50.0, le=50.0),
    bg_highlights: float = Form(0.0, ge=-50.0, le=50.0),
    bg_shadows: float = Form(0.0, ge=-50.0, le=50.0),
    bg_scale: float = Form(1.0, ge=0.4, le=2.5),
    bg_pan_x: float = Form(0.0, ge=-50.0, le=50.0),
    bg_pan_y: float = Form(0.0, ge=-50.0, le=50.0),
    bg_rotation: float = Form(0.0, ge=-45.0, le=45.0),
    bg_fit_mode: str = Form("fill"),
    bg_fit_color: str = Form("#090D16"),
    bg_crop_top: float = Form(0.0, ge=0.0, le=45.0),
    bg_crop_bottom: float = Form(0.0, ge=0.0, le=45.0),
    bg_crop_left: float = Form(0.0, ge=0.0, le=45.0),
    bg_crop_right: float = Form(0.0, ge=0.0, le=45.0),
    bg_vignette: float = Form(15.0, ge=0.0, le=100.0),
    bg_color_grading: str = Form("none"),
    bg_cinematic_lighting: float = Form(0.0, ge=0.0, le=100.0),
    bg_film_grain: float = Form(0.0, ge=0.0, le=40.0),
    enable_speaker_shadow: bool = Form(True),
    fg_brightness: float = Form(0.0, ge=-50.0, le=50.0),
    fg_contrast: float = Form(0.0, ge=-50.0, le=50.0),
    fg_exposure: float = Form(0.0, ge=-50.0, le=50.0),
    fg_saturation: float = Form(0.0, ge=-50.0, le=50.0),
    fg_temperature: float = Form(0.0, ge=-50.0, le=50.0),
    fg_tint: float = Form(0.0, ge=-50.0, le=50.0),
    fg_highlights: float = Form(0.0, ge=-50.0, le=50.0),
    fg_shadows: float = Form(0.0, ge=-50.0, le=50.0),
    fg_depth_contrast: float = Form(0.0, ge=0.0, le=50.0),
    fg_shadow_opacity: float = Form(35.0, ge=0.0, le=100.0),
    fg_shadow_blur: float = Form(18.0, ge=0.0, le=50.0),
    fg_shadow_angle: float = Form(135.0, ge=0.0, le=360.0),
    fg_shadow_distance: float = Form(14.0, ge=0.0, le=60.0),
    fg_scale: float = Form(1.0, ge=0.35, le=2.2),
    fg_pos_x: float = Form(0.0, ge=-50.0, le=50.0),
    fg_pos_y: float = Form(0.0, ge=-50.0, le=50.0),
    fg_rotation: float = Form(0.0, ge=-45.0, le=45.0),
    fg_vibrance: float = Form(0.0, ge=-50.0, le=50.0),
    fg_highlight_color: str = Form("#FFF6E8"),
    fg_shadow_color: str = Form("#16222F"),
    fg_split_tone: float = Form(0.0, ge=0.0, le=100.0),
    fg_ambient_hex: str = Form("#2A6F7F"),
    fg_ambient_intensity: float = Form(0.0, ge=0.0, le=100.0),
    fg_light_spill: float = Form(0.0, ge=0.0, le=100.0),
    fg_atmosphere: float = Form(0.0, ge=0.0, le=100.0),
    width: int = Form(1080, ge=360, le=3840),
    height: int = Form(1920, ge=360, le=3840),
    quality_mode: str = Form("high"),
) -> dict:
    """Composite extracted foreground over selected/customized Studio Background with AI Scene Matching."""
    cached_fg = get_cached_foreground_path(foreground_id)
    upload = media_file or audio_file
    if upload is None and cached_fg is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Provide a video file (media_file) or a valid foreground_id")

    media_path: Optional[Path] = None
    if upload is not None:
        media_path = await _save_audio_or_400(upload)
    else:
        media_path = cached_fg

    assert media_path is not None
    keyed_name = f"chromakey_{uuid.uuid4().hex[:10]}.mp4"
    keyed_output_path = OUTPUTS_DIR / keyed_name
    try:
        if upload is not None and not await run_in_threadpool(has_video_stream, media_path):
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                "Green-screen removal requires a video file (.mp4, .mov, .mkv, .webm)",
            )
        _, used_hex = await run_in_threadpool(
            render_chromakey_studio_video,
            media_path,
            keyed_output_path,
            studio_theme,
            key_color,
            float(similarity),
            float(blend),
            float(despill_mix),
            float(edge_choke),
            float(edge_blur),
            float(denoise),
            int(width),
            int(height),
            float(bg_blur),
            float(bg_depth_blur),
            float(bg_dim),
            float(bg_brightness),
            float(bg_contrast),
            float(bg_saturation),
            float(bg_warmth),
            float(bg_tint),
            float(bg_highlights),
            float(bg_shadows),
            float(bg_scale),
            float(bg_pan_x),
            float(bg_pan_y),
            float(bg_rotation),
            str(bg_fit_mode),
            str(bg_fit_color),
            float(bg_crop_top),
            float(bg_crop_bottom),
            float(bg_crop_left),
            float(bg_crop_right),
            float(bg_vignette),
            str(bg_color_grading),
            float(bg_cinematic_lighting),
            float(bg_film_grain),
            bool(enable_speaker_shadow),
            float(fg_brightness),
            float(fg_contrast),
            float(fg_exposure),
            float(fg_saturation),
            float(fg_temperature),
            float(fg_tint),
            float(fg_highlights),
            float(fg_shadows),
            float(fg_depth_contrast),
            float(fg_shadow_opacity),
            float(fg_shadow_blur),
            float(fg_shadow_angle),
            float(fg_shadow_distance),
            float(fg_scale),
            float(fg_pos_x),
            float(fg_pos_y),
            float(fg_vibrance),
            str(fg_highlight_color),
            str(fg_shadow_color),
            float(fg_split_tone),
            str(fg_ambient_hex),
            float(fg_ambient_intensity),
            float(fg_light_spill),
            float(fg_atmosphere),
            foreground_id,
            str(quality_mode or "high"),
            fg_rotation=float(fg_rotation),
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Chroma-key studio render failed")
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, str(exc)) from exc
    finally:
        if upload is not None and media_path is not None:
            media_path.unlink(missing_ok=True)

    return {
        "status": "ok",
        "studio_theme": studio_theme,
        "reused_cached_foreground": bool(cached_fg is not None),
        "key_color_used": used_hex,
        "download_url": f"{API_PREFIX}/download/{keyed_name}",
        "output_filename": keyed_name,
    }


@app.post(f"{API_PREFIX}/scene-match", tags=["ai"])
async def scene_match_endpoint(
    subject_frame: Optional[UploadFile] = File(None, description="Optional lightweight JPEG/PNG snapshot of the foreground subject"),
    media_file: Optional[UploadFile] = File(None, description="Optional foreground video or frame source"),
    foreground_id: Optional[str] = Form(None, description="Optional cached foreground_id from Phase 2"),
    studio_theme: str = Form("room_teal_slats"),
    bg_blur: float = Form(8.0),
    bg_dim: float = Form(-8.0),
    bg_warmth: float = Form(0.0),
    preset_mood: str = Form("natural_cinematic"),
    intensity_mode: str = Form("balanced"),
) -> dict:
    """Phase 4 — Analyze foreground subject and background environment to compute AI Scene Matching & Relighting."""
    media_path: Optional[Path] = None
    upload = subject_frame or media_file
    try:
        if upload is not None:
            media_path = await _save_scene_frame_or_media(upload)
        return await run_in_threadpool(
            analyze_and_match_scene,
            media_path,
            studio_theme,
            float(bg_blur),
            float(bg_dim),
            float(bg_warmth),
            preset_mood,
            foreground_id,
            intensity_mode,
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("AI Scene Matching endpoint error")
        raise HTTPException(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            f"Scene matching failed: {exc}",
        ) from exc
    finally:
        if media_path is not None:
            media_path.unlink(missing_ok=True)


@app.post(f"{API_PREFIX}/timeline-assets/upload", tags=["backgrounds"])
async def upload_timeline_asset(
    asset_file: UploadFile = File(..., description="Overlay image/logo (.png, .jpg, .webp) or Music track (.mp3, .wav, .m4a, .ogg)"),
) -> dict:
    """Upload a V3 Overlay graphic/logo or A2 Background Music file for the multitrack timeline."""
    ext = _extension(asset_file)
    allowed_img = {".jpg", ".jpeg", ".png", ".webp"}
    allowed_aud = {".mp3", ".wav", ".m4a", ".ogg", ".aac"}
    if ext not in (allowed_img | allowed_aud):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "Supported timeline assets: .png, .jpg, .webp (overlays) or .mp3, .wav, .m4a, .ogg (music)",
        )
    max_bytes = 50 * 1024 * 1024
    data = await asset_file.read(max_bytes + 1)
    await asset_file.close()
    if not data or len(data) > max_bytes:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid or oversized asset file (max 50MB)")

    BACKGROUNDS_DIR.mkdir(parents=True, exist_ok=True)
    stem = "".join(c if c.isalnum() or c in ("-", "_") else "_" for c in Path(asset_file.filename or "asset").stem)[:32]
    prefix = "ov_" if ext in allowed_img else "bgm_"
    fname = f"{prefix}{stem}_{uuid.uuid4().hex[:6]}{ext}"
    out_path = BACKGROUNDS_DIR / fname
    out_path.write_bytes(data)

    return {
        "status": "ok",
        "asset_key": fname,
        "label": stem.replace("_", " ").title(),
        "kind": "overlay" if ext in allowed_img else "music",
        "url": f"{API_PREFIX}/backgrounds/file/{fname}",
    }


@app.post(f"{API_PREFIX}/scene-refine", tags=["ai"])
async def scene_refine_endpoint(
    prompt: str = Form(..., description="Natural-language refinement instructions"),
    current_settings_json: str = Form("{}", description="Current AI & scene settings JSON"),
) -> dict:
    """Phase 5 — Parse natural-language refinement prompt and return incremental non-destructive adjustments."""
    try:
        current_settings = json.loads(current_settings_json) if current_settings_json else {}
        if not isinstance(current_settings, dict):
            current_settings = {}
    except Exception:
        current_settings = {}
    return await run_in_threadpool(refine_scene_with_ai, prompt, current_settings)


# --------------------------------------------------------------------------- #
# Cinematic Studio Room Backgrounds (Presets, Upload, AI Generation)
# --------------------------------------------------------------------------- #
@app.get(f"{API_PREFIX}/backgrounds", tags=["backgrounds"])
def get_backgrounds() -> dict:
    """List all built-in categorized backgrounds, procedural studio backdrops, and custom/AI rooms."""
    return {"backgrounds": list_available_backgrounds()}


@app.get(f"{API_PREFIX}/backgrounds/file/{{filename}}", tags=["backgrounds"])
def get_background_file(filename: str):
    """Serve a room background image, video, overlay graphic, or music asset from BACKGROUNDS_DIR."""
    safe_name = Path(filename).name
    ext = Path(safe_name).suffix.lower()
    allowed_exts = {".jpg", ".jpeg", ".png", ".webp", ".mp4", ".mov", ".webm", ".mp3", ".wav", ".m4a", ".ogg", ".aac"}
    if safe_name != filename or ext not in allowed_exts:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid background filename")
    path = BACKGROUNDS_DIR / safe_name
    if not path.is_file():
        list_available_backgrounds()
    if not path.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Background asset not found")
    mime_map = {
        ".png": "image/png",
        ".webp": "image/webp",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".mp4": "video/mp4",
        ".mov": "video/quicktime",
        ".webm": "video/webm",
        ".mp3": "audio/mpeg",
        ".wav": "audio/wav",
        ".m4a": "audio/mp4",
        ".ogg": "audio/ogg",
        ".aac": "audio/aac",
    }
    return FileResponse(path, media_type=mime_map.get(ext, "application/octet-stream"))


@app.get(f"{API_PREFIX}/backgrounds/procedural/{{theme}}.png", tags=["backgrounds"])
def get_procedural_background_preview(theme: str):
    """Serve a preview PNG of a procedural studio background."""
    safe_theme = Path(theme).stem
    png_path = save_studio_background_png(safe_theme, width=540, height=960, blur=0.0, dim=0.0)
    return FileResponse(png_path, media_type="image/png")


@app.post(f"{API_PREFIX}/backgrounds/upload", tags=["backgrounds"])
async def upload_background_image(
    bg_file: UploadFile = File(..., description="Custom background image (.jpg, .png, .webp) or video (.mp4, .mov, .webm)"),
) -> dict:
    """Upload a custom background image or video (Phase 3.1A)."""
    ext = _extension(bg_file)
    allowed = {".jpg", ".jpeg", ".png", ".webp", ".mp4", ".mov", ".webm"}
    if ext not in allowed:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "Only .jpg, .png, .webp images and .mp4, .mov, .webm videos are supported",
        )
    max_bytes = 80 * 1024 * 1024
    data = await bg_file.read(max_bytes + 1)
    await bg_file.close()
    if not data or len(data) > max_bytes:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid or oversized background file (max 80MB)")

    BACKGROUNDS_DIR.mkdir(parents=True, exist_ok=True)
    stem = "".join(c if c.isalnum() or c in ("-", "_") else "_" for c in Path(bg_file.filename or "scene").stem)[:32]
    fname = f"custom_{stem}_{uuid.uuid4().hex[:6]}{ext}"
    out_path = BACKGROUNDS_DIR / fname
    out_path.write_bytes(data)

    is_video = ext in {".mp4", ".mov", ".webm"}
    preview_url = f"{API_PREFIX}/backgrounds/file/{fname}"
    if is_video:
        import cv2
        poster_name = f"{out_path.stem}_poster.jpg"
        poster_path = BACKGROUNDS_DIR / poster_name
        cap = cv2.VideoCapture(str(out_path))
        if cap.isOpened():
            ok, frame = cap.read()
            if ok and frame is not None:
                cv2.imwrite(str(poster_path), frame, [int(cv2.IMWRITE_JPEG_QUALITY), 90])
                preview_url = f"{API_PREFIX}/backgrounds/file/{poster_name}"
            cap.release()

    item = {
        "id": f"file:{fname}",
        "label": stem.replace("_", " ").title(),
        "name": stem.replace("_", " ").title(),
        "category": "Cinematic Environments" if is_video else "Modern Interiors",
        "badge": "Video BG" if is_video else "Uploaded",
        "media_type": "video" if is_video else "image",
        "video_url": f"{API_PREFIX}/backgrounds/file/{fname}" if is_video else None,
        "preview_url": preview_url,
    }
    return {"status": "ok", "item": item, "backgrounds": list_available_backgrounds()}


@app.post(f"{API_PREFIX}/backgrounds/generate", tags=["backgrounds"])
async def generate_background_rooms_endpoint(
    prompt: str = Form("Dark teal studio room with wooden slats, warm desk lamp and indoor plants"),
    style_preset: str = Form("teal_wood", description="teal_wood | navy_lounge | warm_office | cyber_neon"),
    count: int = Form(4, ge=1, le=4),
) -> dict:
    """Generate 4 vertical 9:16 creator studio room backgrounds via AI / architectural synthesis."""
    items = await run_in_threadpool(generate_ai_room_backgrounds, prompt, style_preset, int(count))
    return {
        "status": "ok",
        "generated": items,
        "backgrounds": list_available_backgrounds(),
    }


@app.get(f"{API_PREFIX}/config/defaults", response_model=RenderConfig, tags=["config"])
def default_config() -> RenderConfig:
    return RenderConfig()


@app.get(f"{API_PREFIX}/fonts", response_model=FontListResponse, tags=["fonts"])
def list_fonts() -> FontListResponse:
    listing = font_manager.list_fonts()
    return FontListResponse(
        default=DEFAULT_FONT_KEY,
        presets=[FontInfo(**item) for item in listing["presets"]],
        custom=[FontInfo(**item) for item in listing["custom"]],
    )


@app.get(f"{API_PREFIX}/fonts/file/{{font_key}}", tags=["fonts"])
def get_font_file(font_key: str):
    """Serve a local preset or custom .ttf/.otf font file for offline-ready browser preview."""
    safe_key = Path(font_key).name
    if not safe_key or safe_key != font_key:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid font key")
    try:
        font_path = font_manager.resolve_font_path(safe_key)
    except FontNotFoundError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, str(exc)) from exc
    media_type = "font/otf" if font_path.suffix.lower() == ".otf" else "font/ttf"
    return FileResponse(font_path, media_type=media_type, filename=font_path.name)


@app.post(f"{API_PREFIX}/upload-font", response_model=FontInfo, status_code=201, tags=["fonts"])
async def upload_font(font_file: UploadFile = File(..., description=".ttf or .otf font file")) -> FontInfo:
    if _extension(font_file) not in ALLOWED_FONT_EXTENSIONS:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Only .ttf and .otf fonts are supported")
    data = await font_file.read(MAX_FONT_UPLOAD_BYTES + 1)
    await font_file.close()
    if len(data) > MAX_FONT_UPLOAD_BYTES:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Font file is too large")
    if not data:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Font file is empty")
    try:
        path = await run_in_threadpool(font_manager.save_custom_font, font_file.filename or "font.ttf", data)
    except InvalidFontError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    return FontInfo(key=path.name, display_name=path.stem.replace("_", " "), kind="custom", available=True, filename=path.name)


# --------------------------------------------------------------------------- #
# Phase 2: transcription & translation
# --------------------------------------------------------------------------- #
@app.post(f"{API_PREFIX}/transcribe-and-direct", response_model=TranscribeAndDirectResponse, tags=["ai"])
async def transcribe_and_direct_endpoint(
    audio_file: UploadFile = File(..., description="Voice-over (.wav / .mp3) in Algerian Darija"),
    target_language: str = Form("darija_mixed", description="darija_mixed | ar_fusha | fr | en"),
    words_per_line: int = Form(4, ge=1, le=8, description="Maximum words per line (1 to 6)"),
    max_lines: int = Form(1, ge=1, le=3, description="Maximum lines per subtitle cue (1 or 2)"),
) -> TranscribeAndDirectResponse:
    language = _validate_language(target_language)
    audio_path = await _save_audio_or_400(audio_file)
    try:
        result = await run_in_threadpool(
            transcribe_and_direct,
            audio_path,
            language,
            words_per_line,
            max_lines,
        )
        duration = await run_in_threadpool(probe_audio_duration, audio_path)
    finally:
        audio_path.unlink(missing_ok=True)
    cues: List[EnrichedSubtitleCue] = result["cues"]  # type: ignore[assignment]
    return TranscribeAndDirectResponse(
        target_language=language,
        audio_duration=round(duration or max((c.end for c in cues), default=0.0), 3),
        cues=cues,
        visual_plan=[c.visual_plan for c in cues],
        srt_content=cues_to_srt(cues),
        engine_used=str(result["engine_used"]),
    )


@app.post(f"{API_PREFIX}/translate-cues", response_model=TranslateCuesResponse, tags=["ai"])
async def translate_cues_endpoint(request: TranslateCuesRequest) -> TranslateCuesResponse:
    if not request.cues:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "cues must not be empty")
    translated = await run_in_threadpool(
        transcriber.translate_cues,
        request.cues,
        request.target_language,
        request.words_per_line,
        request.max_lines,
    )
    if request.direct_visuals and _plans_are_default(translated):
        translated, _ = await run_in_threadpool(director.direct_cues, translated)
    return TranslateCuesResponse(
        target_language=request.target_language,
        cues=translated,
        srt_content=cues_to_srt(translated),
    )


# --------------------------------------------------------------------------- #
# Phase 3: B-roll
# --------------------------------------------------------------------------- #
@app.post(f"{API_PREFIX}/fetch-broll", response_model=FetchBrollResponse, tags=["ai"])
async def fetch_broll_endpoint(request: FetchBrollRequest) -> FetchBrollResponse:
    if not request.cues:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "cues must not be empty")
    cues = request.cues
    if all(not c.visual_plan.broll_query for c in cues):
        cues, _ = await run_in_threadpool(director.direct_cues, cues)
    job_id = request.job_id
    if job_id and (any(sep in job_id for sep in ("/", "\\", "..")) or len(job_id) > 64):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid job_id")
    resolved_id, clips, zip_url, updated = await run_in_threadpool(
        broll_fetcher.fetch_for_cues, cues, job_id, request.create_zip
    )
    return FetchBrollResponse(job_id=resolved_id, clips=clips, zip_download_url=zip_url, cues=updated)


# --------------------------------------------------------------------------- #
# Preview & render
# --------------------------------------------------------------------------- #
def _write_silent_wav(destination: Path, duration_sec: float = 1.0, sample_rate: int = 48000) -> Path:
    """Create a minimal silent mono PCM WAV file for timeline-only JSON renders."""
    n_frames = max(1, int(round(max(0.1, float(duration_sec)) * sample_rate)))
    destination.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(destination), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(b"\x00\x00" * n_frames)
    return destination


def _estimate_request_duration(config: RenderConfig, cues: Optional[List[EnrichedSubtitleCue]], audio_path: Optional[Path]) -> float:
    """Infer sequence duration in seconds for disk space preflight."""
    tl = getattr(config, "timeline", None)
    if tl is not None:
        seq = getattr(tl, "sequence_config", None)
        fps = max(1, int(getattr(seq, "fps", config.fps) if seq is not None else config.fps))
        if seq is not None and int(getattr(seq, "total_duration_frames", 0) or 0) > 0:
            return float(seq.total_duration_frames) / float(fps)
        max_end_frame = 0
        for grp in (tl.speaker_clips, tl.background_clips, tl.overlay_clips, tl.audio_clips):
            for c in grp:
                if bool(getattr(c, "enabled", True)):
                    max_end_frame = max(max_end_frame, int(getattr(c, "endFrame", 0)))
        if max_end_frame > 0:
            return float(max_end_frame) / float(fps)
    if audio_path is not None and audio_path.is_file():
        probed = probe_audio_duration(audio_path)
        if probed and probed > 0:
            return float(probed)
    if cues:
        return max(0.5, max(float(c.end) for c in cues))
    return 5.0


@app.post(f"{API_PREFIX}/preview-frame", tags=["render"], responses={200: {"content": {"image/png": {}}}})
def preview_frame(request: PreviewRequest):
    """Render one styled frame (kinetic word, floating emoji, motion graphic) as PNG or base64 JSON."""
    started = time.perf_counter()
    config = request.config
    tl_spec = request.timeline or config.timeline
    seq_cfg = request.sequence_config or (tl_spec.sequence_config if tl_spec is not None else None)
    if seq_cfg is not None and (seq_cfg.width != config.width or seq_cfg.height != config.height or seq_cfg.fps != config.fps):
        cfg_dict = config.model_dump()
        old_h = max(1, int(config.height))
        cfg_dict["width"] = int(seq_cfg.width)
        cfg_dict["height"] = int(seq_cfg.height)
        cfg_dict["fps"] = int(seq_cfg.fps)
        cfg_dict["y_position"] = max(0, min(int(seq_cfg.height), int(round(config.y_position * seq_cfg.height / old_h))))
        if int(cfg_dict["horizontal_margin"]) * 2 >= int(seq_cfg.width):
            cfg_dict["horizontal_margin"] = max(0, int(seq_cfg.width) // 10)
        if tl_spec is not None:
            cfg_dict["timeline"] = tl_spec
        config = RenderConfig.model_validate(cfg_dict)

    bg_image: Optional[Image.Image] = None
    if not config.transparent_bg:
        t_sec = float(getattr(request, "time_sec", 0.0))
        track_vis = dict(getattr(tl_spec, "track_visibility", {}) or {}) if tl_spec is not None else {}
        if tl_spec is not None and not bool(track_vis.get("v2", True)):
            bg_image = Image.new("RGB", (config.width, config.height), (0, 0, 0))
        else:
            active_bg = None
            if tl_spec is not None and tl_spec.background_clips:
                sfps = max(1, config.fps)
                for bg in tl_spec.background_clips:
                    if not bool(getattr(bg, "enabled", True)):
                        continue
                    b_start = float(bg.startFrame) / sfps
                    b_end = float(bg.endFrame) / sfps
                    if b_start <= t_sec < b_end:
                        active_bg = bg
                        break
            active_media_path = (
                getattr(active_bg, "media_path", None)
                if active_bg is not None
                else getattr(config, "bg_path", None)
            )
            theme_key = getattr(active_bg, "theme_id", None) if active_bg is not None else config.studio_theme
            if active_media_path or (theme_key and str(theme_key).lower() != "none"):
                clip_t = (
                    float(getattr(active_bg, "sourceIn", 0.0))
                    + max(0.0, t_sec - (float(active_bg.startFrame) / max(1, config.fps)))
                    if active_bg is not None
                    else t_sec
                )
                clip_fields = getattr(active_bg, "model_fields_set", set()) if active_bg is not None else set()
                bg_fit_color_val = (
                    str(getattr(active_bg, "fit_color", config.bg_fit_color))
                    if active_bg is not None and "fit_color" in clip_fields
                    else str(config.bg_fit_color)
                )
                bg_brightness_val = (
                    float(getattr(active_bg, "brightness", config.bg_brightness))
                    if active_bg is not None and "brightness" in clip_fields
                    else float(config.bg_brightness)
                )
                bg_contrast_val = (
                    float(getattr(active_bg, "contrast", config.bg_contrast))
                    if active_bg is not None and "contrast" in clip_fields
                    else float(config.bg_contrast)
                )
                bg_image = build_studio_background_at_time(
                    str(theme_key or "room_teal_slats"),
                    width=config.width,
                    height=config.height,
                    time_sec=clip_t,
                    media_path=str(active_media_path) if active_media_path else None,
                    blur=float(getattr(active_bg, "blur", config.bg_blur) if active_bg is not None else config.bg_blur),
                    depth_blur=float(config.bg_depth_blur),
                    dim=float(getattr(active_bg, "dim", config.bg_dim) if active_bg is not None else config.bg_dim),
                    brightness=bg_brightness_val,
                    contrast=bg_contrast_val,
                    saturation=float(config.bg_saturation),
                    warmth=float(config.bg_warmth),
                    tint=float(config.bg_tint),
                    highlights=float(config.bg_highlights),
                    shadows=float(config.bg_shadows),
                    scale=float(getattr(active_bg, "scale", config.bg_scale) if active_bg is not None else config.bg_scale),
                    pan_x=float(getattr(active_bg, "pan_x", config.bg_pan_x) if active_bg is not None else config.bg_pan_x),
                    pan_y=float(getattr(active_bg, "pan_y", config.bg_pan_y) if active_bg is not None else config.bg_pan_y),
                    rotation=float(getattr(active_bg, "rotation", config.bg_rotation) if active_bg is not None else config.bg_rotation),
                    fit_mode=str(getattr(active_bg, "fit_mode", config.bg_fit_mode) if active_bg is not None else config.bg_fit_mode),
                    fit_color=bg_fit_color_val,
                    crop_top=float(getattr(active_bg, "crop_top", config.bg_crop_top) if active_bg is not None else config.bg_crop_top),
                    crop_bottom=float(getattr(active_bg, "crop_bottom", config.bg_crop_bottom) if active_bg is not None else config.bg_crop_bottom),
                    crop_left=float(getattr(active_bg, "crop_left", config.bg_crop_left) if active_bg is not None else config.bg_crop_left),
                    crop_right=float(getattr(active_bg, "crop_right", config.bg_crop_right) if active_bg is not None else config.bg_crop_right),
                    vignette=float(config.bg_vignette),
                    color_grading=str(config.bg_color_grading),
                    cinematic_lighting=float(config.bg_cinematic_lighting),
                    film_grain=float(config.bg_film_grain),
                )
                if active_bg is not None:
                    raw_op = float(getattr(active_bg, "opacity", 1.0))
                    op = max(0.0, min(1.0, raw_op / 100.0 if raw_op > 1.0 else raw_op))
                    if op < 0.995:
                        black_canvas = Image.new("RGB", bg_image.size, (0, 0, 0))
                        bg_image = Image.blend(black_canvas, bg_image, op)

    font = _load_font_or_400(config)
    card_font = font_manager.get_font(config.font_choice, max(28, int(round(config.font_size * 0.62))))
    renderer = FrameRenderer(config, font, font_manager.get_reshaper(config.font_choice), card_font=card_font)
    layout = renderer.layout_text(request.text or DEFAULT_PREVIEW_TEXT)
    active = request.active_word_index if 0 <= request.active_word_index < layout.word_count else None
    image = renderer.render(
        layout,
        active,
        visual_plan=request.visual_plan,
        anim_frame=request.anim_frame,
        cue_frame_offset=max(12, request.anim_frame),
        background_frame=bg_image,
    )

    if request.preview_scale < 1.0:
        scaled = (max(1, round(config.width * request.preview_scale)), max(1, round(config.height * request.preview_scale)))
        image = image.resize(scaled, Image.Resampling.BILINEAR)

    buffer = io.BytesIO()
    image.save(buffer, format="PNG", compress_level=1)
    png_bytes = buffer.getvalue()
    render_ms = round((time.perf_counter() - started) * 1000, 2)

    if request.response_format == "base64":
        return PreviewBase64Response(
            image_base64="data:image/png;base64," + base64.b64encode(png_bytes).decode("ascii"),
            width=image.width,
            height=image.height,
            word_count=layout.word_count,
            active_word_index=active if active is not None else -1,
            render_ms=render_ms,
            words=[
                WordBoxInfo(index=w.index, text=w.text, line=w.line_index, x1=w.x1, y1=w.y1, x2=w.x2, y2=w.y2)
                for w in layout.words
            ],
        )
    return Response(
        content=png_bytes,
        media_type="image/png",
        headers={"X-Render-Time-Ms": str(render_ms), "X-Word-Count": str(layout.word_count), "Cache-Control": "no-store"},
    )


@app.post(f"{API_PREFIX}/render", response_model=JobStatus, tags=["render"])
async def render_video(
    request: Request,
    audio_file: Optional[UploadFile] = File(None, description="Voice-over audio/video (.wav/.mp3/.mp4/...)"),
    srt_file: Optional[UploadFile] = File(None, description="Optional legacy subtitle file (.srt)"),
    cues: Optional[str] = Form(None, description="Optional EnrichedSubtitleCue[] JSON (user-edited)"),
    config: Optional[str] = Form(None, description="RenderConfig as a JSON string"),
    sync: bool = Query(False, description="Block until the render finishes instead of returning a job immediately"),
):
    """Start a render from either multipart upload OR structured ``TimelineSpec`` JSON.

    Enforces §5.2 dynamic disk-space preflight (HTTP 507) and live disconnect cancellation.
    """
    content_type = (request.headers.get("content-type") or "").lower()
    owned_temp_files: List[Path] = []
    audio_path: Optional[Path] = None
    srt_path: Optional[Path] = None
    parsed_cues: Optional[List[EnrichedSubtitleCue]] = None
    eff_sync = bool(sync)

    try:
        if "application/json" in content_type:
            try:
                body = await request.json()
            except Exception as exc:
                raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Invalid JSON payload: {exc}") from exc
            if not isinstance(body, dict):
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "JSON payload must be an object.")

            eff_sync = bool(body.get("sync", sync))
            tl_raw = body.get("timeline")
            if tl_raw is None and any(
                k in body
                for k in (
                    "sequence_config",
                    "background_clips",
                    "overlay_clips",
                    "audio_clips",
                    "speaker_clips",
                    "tracks",
                    "bg_clips",
                )
            ):
                tl_raw = body

            try:
                tl_spec = TimelineSpec.model_validate(tl_raw) if tl_raw is not None else None
                cfg_raw = dict(body.get("config") or {})
                if tl_spec is not None and "timeline" not in cfg_raw:
                    cfg_raw["timeline"] = tl_spec.model_dump()
                render_config = RenderConfig.model_validate(cfg_raw)
                if body.get("cues") is not None:
                    parsed_cues = _CUES_ADAPTER.validate_python(body["cues"])
                elif tl_spec is not None and tl_spec.cues:
                    parsed_cues = list(tl_spec.cues)
            except ValidationError as exc:
                raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, exc.errors(include_url=False)) from exc

            await run_in_threadpool(_load_font_or_400, render_config)

            raw_media_ref = body.get("media_path") or body.get("audio_path")
            if raw_media_ref:
                audio_path = _resolve_media_asset(str(raw_media_ref))
                if audio_path is None:
                    raise HTTPException(status.HTTP_404_NOT_FOUND, f"Media file not found: {raw_media_ref}")

            if audio_path is None and render_config.timeline is not None:
                tl_eff = render_config.timeline
                for grp in (tl_eff.speaker_clips, tl_eff.audio_clips, tl_eff.background_clips):
                    for clip in grp:
                        if not bool(getattr(clip, "enabled", True)):
                            continue
                        cand = _resolve_media_asset(getattr(clip, "media_path", None))
                        if cand is not None:
                            audio_path = cand
                            break
                    if audio_path is not None:
                        break

            if audio_path is None:
                dur_anchor = _estimate_request_duration(render_config, parsed_cues, None)
                silent_path = UPLOADS_DIR / f"{uuid.uuid4().hex}_anchor.wav"
                _write_silent_wav(silent_path, duration_sec=min(60.0, dur_anchor))
                audio_path = silent_path
                owned_temp_files.append(silent_path)
        else:
            if audio_file is None or not audio_file.filename:
                raise HTTPException(status.HTTP_400_BAD_REQUEST, "audio_file upload is required")
            render_config = _parse_config(config)
            parsed_cues = _parse_cues(cues)
            if parsed_cues is None and render_config.timeline is not None and render_config.timeline.cues:
                parsed_cues = list(render_config.timeline.cues)
            has_srt = srt_file is not None and bool(srt_file.filename)
            if has_srt and _extension(srt_file) not in ALLOWED_SRT_EXTENSIONS:  # type: ignore[arg-type]
                raise HTTPException(status.HTTP_400_BAD_REQUEST, "Subtitle file must be a .srt")
            await run_in_threadpool(_load_font_or_400, render_config)

            audio_path = await _save_audio_or_400(audio_file)
            owned_temp_files.append(audio_path)
            if has_srt and parsed_cues is None:
                srt_path = UPLOADS_DIR / f"{uuid.uuid4().hex}_subs.srt"
                await _save_upload(srt_file, srt_path, MAX_SRT_UPLOAD_BYTES)  # type: ignore[arg-type]
                owned_temp_files.append(srt_path)

        dur_est = _estimate_request_duration(render_config, parsed_cues, audio_path)
        est_bytes = estimate_render_disk_bytes(
            dur_est,
            render_config.width,
            render_config.height,
            render_config.fps,
            transparent_bg=bool(render_config.transparent_bg),
        )
        check_disk_space_preflight(est_bytes, OUTPUTS_DIR)

        job = jobs.create(render_config)
        if eff_sync:
            task = asyncio.create_task(
                run_in_threadpool(
                    jobs.run,
                    job.job_id,
                    audio_path,
                    render_config,
                    parsed_cues,
                    srt_path,
                    owned_temp_files,
                )
            )
            while not task.done():
                done, _ = await asyncio.wait({task}, timeout=0.15)
                if not done and await request.is_disconnected():
                    logger.warning("Client disconnected during render job %s; sending cancel/SIGTERM.", job.job_id)
                    jobs.cancel(job.job_id)
                    await task
                    raise HTTPException(status_code=499, detail="Render aborted due to client disconnect")
            result = await task
            if result.state is JobState.FAILED:
                return JSONResponse(status_code=500, content=result.model_dump(mode="json"))
            return result

        jobs.submit(job.job_id, audio_path, render_config, parsed_cues, srt_path, owned_temp_files)
        return JSONResponse(status_code=202, content=job.model_dump(mode="json"))
    except Exception:
        for p in owned_temp_files:
            try:
                p.unlink(missing_ok=True)
            except OSError:
                pass
        raise


@app.get(f"{API_PREFIX}/jobs", response_model=List[JobStatus], tags=["render"])
def list_jobs() -> List[JobStatus]:
    return jobs.list()


@app.get(f"{API_PREFIX}/jobs/{{job_id}}", response_model=JobStatus, tags=["render"])
def get_job(job_id: str) -> JobStatus:
    job = jobs.get(job_id)
    if job is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Job not found")
    return job


@app.post(f"{API_PREFIX}/jobs/{{job_id}}/cancel", response_model=JobStatus, tags=["render"])
def cancel_job(job_id: str) -> JobStatus:
    job = jobs.cancel(job_id)
    if job is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Job not found")
    return job


@app.get(f"{API_PREFIX}/download/{{filename}}", tags=["render"])
def download(filename: str):
    safe_name = Path(filename).name
    suffix = Path(safe_name).suffix.lower()
    if safe_name != filename or suffix not in DOWNLOADABLE_EXTENSIONS:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid filename")
    path = OUTPUTS_DIR / safe_name
    if not path.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "File not found")
    return FileResponse(path, media_type=DOWNLOADABLE_EXTENSIONS[suffix], filename=safe_name)


@app.exception_handler(PipelineError)
async def pipeline_error_handler(_: Request, exc: PipelineError):
    return JSONResponse(status_code=500, content={"detail": str(exc)})


app.include_router(media_router)


# --------------------------------------------------------------------------- #
# Static mounts
# --------------------------------------------------------------------------- #
app.mount("/outputs", StaticFiles(directory=str(OUTPUTS_DIR)), name="outputs")

_FRONTEND_DIST = FRONTEND_DIR / "dist"
if (_FRONTEND_DIST / "index.html").is_file():
    app.mount("/", StaticFiles(directory=str(_FRONTEND_DIST), html=True), name="frontend")
elif (FRONTEND_DIR / "index.html").is_file():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend")
else:

    @app.get("/", include_in_schema=False)
    def root() -> dict:
        return {
            "app": APP_NAME,
            "version": __version__,
            "docs": "/docs",
            "frontend": "Place the built UI (index.html + assets) in /frontend to serve it here.",
        }
