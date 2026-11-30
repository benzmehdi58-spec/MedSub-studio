"""State-cached OpenCV frame writer + FFmpeg audio/SFX muxer (Phase 1 + Phase 2 + Phase 3).

Key optimizations:
    * Exact word-level timing: ``start_frame = int(word.start * fps)`` and
      ``end_frame = int(word.end * fps)`` straight from the acoustic Whisper
      timestamps (no proportional character-length estimation). Micro-pauses
      (< 0.25s) inside the same cue are bridged so the caption never flickers.
    * Kinetic entrances: only the first 8 frames of an emphasized word (and the
      first 12 frames of a cue carrying a motion graphic) are rendered one by
      one. The settled state is rendered ONCE and written ``N`` times.
    * B-roll compositing (optional): cues with a downloaded clip are rendered
      per-frame on top of the time-synced stock footage.
    * SFX mixing: the voice-over and ``sfx_track.wav`` (at ``sfx_volume_db``,
      default -12dB) are mixed in the final FFmpeg mux.
"""

from __future__ import annotations

import logging
import math
import re
import subprocess
import threading
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Dict, Iterator, List, Optional, Sequence, Tuple, Union

import cv2
import numpy as np
from PIL import Image

from ..config import (
    AUDIO_BITRATE,
    INTERMEDIATE_CODECS,
    KINETIC_ENTRANCE_FRAMES,
    MICRO_PAUSE_BRIDGE_SECONDS,
    STORAGE_DIR,
    TEMP_DIR,
    UPLOADS_DIR,
    X264_CRF,
    X264_PRESET,
    resolve_ffmpeg_binary,
)
from ..models import (
    EnrichedSubtitleCue,
    JobState,
    RenderConfig,
    RenderStats,
    TimelineAudioClipSpec,
    TimelineSpec,
    WordTiming,
    clip_end_sec,
    clip_start_sec,
)
from .background_engine import (
    BACKGROUNDS_DIR,
    VIDEO_BG_EXTENSIONS,
    render_background_timeline_video,
    resolve_background_media_path,
    resolve_filter_script_flag,
    run_ffmpeg_cancellable,
    save_studio_background_png,
    write_filter_complex_script,
)
from .camera_rig import compute_camera_state, extract_face_track_10hz, prepare_speaker_frame_bgr
from .cut_service import (
    calculate_active_speech_segments,
    has_video_stream,
    remap_cues_to_edl,
    render_jump_cut_media,
)
from .font_manager import FontManager
from .frame_renderer import FrameRenderer
from .cache_service import resolve_cached_matte_path
from .matting_engine import (
    build_ai_matte_filter,
    build_ai_matte_refinement_expr,
    build_chroma_key_filter,
    build_foreground_color_expr,
    detect_chroma_key_color,
    extract_greenscreen_transparent_video,
    get_cached_foreground_path,
    normalize_key_hex,
)
from .normalized_layout import (
    compute_overlay_layout,
    compute_speaker_foreground_layout,
    warp_rgba_with_matrix,
)
from .srt_parser import distribute_word_timings, parse_srt_file
from ..utils.color_utils import hex_to_rgb

logger = logging.getLogger("medsub.pipeline")

ProgressCallback = Callable[[JobState, float, str], None]
FramePayload = Union[np.ndarray, bytes]

_DURATION_RE = re.compile(r"Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)")

# Progress budget: rendering 0.02 -> 0.90, muxing 0.90 -> 1.0
_RENDER_START, _RENDER_END = 0.02, 0.90
# Motion graphic cards slide in over the first frames of a cue, then freeze.
_MOTION_GRAPHIC_ANIM_FRAMES = 12


class PipelineError(RuntimeError):
    """Raised for any unrecoverable render / mux failure."""


class RenderCancelledError(PipelineError):
    """Raised when a render job is aborted due to cancellation or client disconnect."""


@dataclass(frozen=True)
class FrameSegment:
    start_frame: int              # inclusive
    end_frame: int                # exclusive
    cue_index: int
    word_index: Optional[int]     # None = cue visible, no active word (long intra-cue pause)
    cue_start_frame: int


# --------------------------------------------------------------------------- #
# Helpers
# --------------------------------------------------------------------------- #
def probe_audio_duration(audio_path: Path) -> Optional[float]:
    """Read the media duration (seconds) from FFmpeg's stream banner."""
    try:
        proc = subprocess.run(
            [resolve_ffmpeg_binary(), "-hide_banner", "-i", str(audio_path)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=60,
        )
    except Exception as exc:
        logger.warning("Audio probe failed: %s", exc)
        return None
    match = _DURATION_RE.search(proc.stderr or "")
    if not match:
        return None
    hours, minutes, seconds = match.groups()
    return int(hours) * 3600 + int(minutes) * 60 + float(seconds)


def cues_from_srt(srt_path: Path, min_word_duration: float = 0.12) -> List[EnrichedSubtitleCue]:
    """Legacy path: parse an uploaded .srt into enriched cues (proportional word timing)."""
    enriched: List[EnrichedSubtitleCue] = []
    for cue in parse_srt_file(srt_path):
        timed = distribute_word_timings(cue, min_word_duration)
        words = [WordTiming(word=t.text, start=round(t.start, 3), end=round(t.end, 3)) for t in timed]
        if not words:
            continue
        enriched.append(
            EnrichedSubtitleCue(
                index=len(enriched),
                start=round(cue.start, 3),
                end=round(cue.end, 3),
                text=" ".join(w.word for w in words),
                words=words,
            )
        )
    return enriched


def _bridge_words(words: Sequence[WordTiming], max_gap: float = MICRO_PAUSE_BRIDGE_SECONDS) -> List[WordTiming]:
    """Sort, de-overlap and bridge micro-pauses (< max_gap) between words of one cue."""
    ordered = sorted((w.model_copy(deep=True) for w in words), key=lambda w: w.start)
    for prev, nxt in zip(ordered, ordered[1:]):
        gap = nxt.start - prev.end
        if 0.0 < gap <= max_gap:
            prev.end = nxt.start
        elif gap < 0.0:
            prev.end = max(prev.start, nxt.start)
    return ordered


def build_frame_segments(cues: Sequence[EnrichedSubtitleCue], fps: int, total_frames: int) -> List[FrameSegment]:
    """Map exact word timestamps to non-overlapping, monotonically increasing frame ranges."""
    segments: List[FrameSegment] = []
    previous_end = 0
    ordered = sorted(cues, key=lambda c: c.start)
    for ci, cue in enumerate(ordered):
        words = _bridge_words(cue.words)
        if not words:
            continue
        limit = total_frames
        if ci + 1 < len(ordered):
            limit = min(limit, max(previous_end, int(ordered[ci + 1].start * fps)))

        cue_start = min(max(int(words[0].start * fps), previous_end), limit)
        cursor = cue_start
        last = len(words) - 1
        for wi, word in enumerate(words):
            start_frame = max(int(word.start * fps), cursor)
            if wi == last:
                # Hold the last word until the cue ends (never past the next cue).
                end_frame = max(int(word.end * fps), int(round(cue.end * fps)))
            else:
                end_frame = int(word.end * fps)
            end_frame = min(end_frame, limit)
            start_frame = min(start_frame, end_frame)
            if start_frame > cursor:
                # Longer intra-cue pause: keep the line on screen without a highlight.
                segments.append(FrameSegment(cursor, start_frame, cue.index, None, cue_start))
            if end_frame <= start_frame:
                continue
            segments.append(FrameSegment(start_frame, end_frame, cue.index, wi, cue_start))
            cursor = end_frame
        previous_end = max(previous_end, cursor)
    return segments


def _open_writer(base_path: Path, fps: int, size: Tuple[int, int]) -> Tuple[cv2.VideoWriter, Path, str]:
    """Open the best available intermediate codec (lossless preferred)."""
    for fourcc, extension in INTERMEDIATE_CODECS:
        path = base_path.with_suffix(extension)
        writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*fourcc), float(fps), size)
        if writer.isOpened():
            if fourcc == "MJPG":
                writer.set(cv2.VIDEOWRITER_PROP_QUALITY, 100)
            return writer, path, fourcc
        writer.release()
        path.unlink(missing_ok=True)
    raise PipelineError("OpenCV could not open any VideoWriter codec (tried FFV1, HFYU, MJPG, mp4v).")


def _audio_filter_args(
    sfx_path: Optional[Path],
    sfx_db: float,
    voice_input: int,
    sfx_input: int,
    enable_mastering: bool = True,
    voice_volume: float = 100.0,
    voice_muted: bool = False,
    music_input: Optional[int] = None,
    music_volume_pct: float = 35.0,
    music_fade_in: float = 0.5,
    music_fade_out: float = 1.0,
    music_end_sec: float = 0.0,
) -> Tuple[List[str], str]:
    """Return (filter_complex fragments, audio map label) for voice, SFX, and optional A2 Music track."""
    vol_gain = 0.0 if voice_muted else max(0.0, min(2.0, float(voice_volume) / 100.0))
    vol_filter = f",volume={vol_gain:.3f}" if abs(vol_gain - 1.0) > 0.01 else ""
    vocal_chain = (
        f"highpass=f=70,acompressor=threshold=-18dB:ratio=2.5:attack=10:release=120:makeup=2,"
        f"aformat=sample_rates=48000:channel_layouts=stereo{vol_filter}"
        if enable_mastering
        else f"aformat=sample_rates=48000:channel_layouts=stereo{vol_filter}"
    )
    loudnorm_tail = ",loudnorm=I=-14:TP=-1.5:LRA=11" if enable_mastering else ""

    if sfx_path is None and music_input is None:
        if not enable_mastering and abs(vol_gain - 1.0) <= 0.01:
            return [], f"{voice_input}:a:0"
        graph = f"[{voice_input}:a]{vocal_chain}{loudnorm_tail}[aout]"
        return [graph], "[aout]"

    parts = [f"[{voice_input}:a]{vocal_chain}[voice]"]
    mix_labels = ["[voice]"]
    if sfx_path is not None:
        parts.append(f"[{sfx_input}:a]aformat=sample_rates=48000:channel_layouts=stereo,volume={sfx_db:.2f}dB[sfx]")
        mix_labels.append("[sfx]")
    if music_input is not None:
        m_gain = max(0.0, min(1.5, float(music_volume_pct) / 100.0))
        fade_chain = ""
        if music_fade_in > 0.05:
            fade_chain += f",afade=t=in:st=0:d={music_fade_in:.2f}"
        if music_fade_out > 0.05 and music_end_sec > music_fade_out:
            st_out = max(0.0, music_end_sec - music_fade_out)
            fade_chain += f",afade=t=out:st={st_out:.2f}:d={music_fade_out:.2f}"
        parts.append(
            f"[{music_input}:a]aformat=sample_rates=48000:channel_layouts=stereo,volume={m_gain:.3f}{fade_chain}[bgm]"
        )
        mix_labels.append("[bgm]")

    parts.append(
        f"{''.join(mix_labels)}amix=inputs={len(mix_labels)}:duration=first:dropout_transition=0:normalize=0{loudnorm_tail}[aout]"
    )
    return [";".join(parts)], "[aout]"


def _has_audio_stream(media_path: Path) -> bool:
    """Return True if FFmpeg detects at least one audio stream in ``media_path``."""
    if not media_path or not media_path.is_file():
        return False
    try:
        proc = subprocess.run(
            [resolve_ffmpeg_binary(), "-hide_banner", "-i", str(media_path)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=30,
        )
        return "Audio:" in ((proc.stderr or "") + (proc.stdout or ""))
    except Exception:
        return False


def _resolve_media_asset(raw_ref: Optional[str]) -> Optional[Path]:
    """Resolve an uploaded/library asset path or file key across storage directories."""
    if not raw_ref:
        return None
    cleaned = str(raw_ref).strip()
    if not cleaned or cleaned.lower() == "none":
        return None
    if cleaned.startswith("file:"):
        cleaned = cleaned[5:].lstrip("/")
    p = Path(cleaned)
    if p.is_file():
        return p
    rel = STORAGE_DIR / cleaned.lstrip("/\\")
    if rel.is_file():
        return rel
    name = p.name
    if name:
        for cand_dir in (UPLOADS_DIR, BACKGROUNDS_DIR, TEMP_DIR):
            cand = cand_dir / name
            if cand.is_file():
                return cand
    return None


def build_multitrack_audio_filter(
    *,
    primary_media_path: Path,
    primary_media_input_idx: Optional[int],
    extra_input_start_idx: int,
    total_duration: float,
    seq_fps: int,
    tl_spec: Optional[TimelineSpec] = None,
    sfx_path: Optional[Path] = None,
    sfx_input_idx: Optional[int] = None,
    sfx_db: float = -12.0,
    enable_mastering: bool = True,
) -> Tuple[List[str], List[str], str]:
    """Build multitrack FFmpeg inputs and filtergraph fragments with adelay, atrim, afade, and solo/mute rules.

    Returns ``(extra_ffmpeg_inputs, filter_fragments, audio_map_label)``.
    """
    dur_safe = max(0.05, float(total_duration))
    fps = max(1, int(seq_fps))
    # FFmpeg EBU R128 loudnorm requires >= 3s integration window; shorter clips can emit NaN into AAC.
    mastering_tail = (
        ",loudnorm=I=-14:TP=-1.5:LRA=11"
        if (enable_mastering and dur_safe >= 3.0)
        else (",alimiter=limit=0.89125" if enable_mastering else "")
    )

    if tl_spec is None:
        if primary_media_input_idx is None or not _has_audio_stream(primary_media_path):
            synth = [f"anullsrc=r=48000:cl=stereo:d={dur_safe:.6f}[abase]"]
            if sfx_path is not None and sfx_input_idx is not None:
                synth.append(
                    f"[{sfx_input_idx}:a]aformat=sample_rates=48000:channel_layouts=stereo,volume={sfx_db:.2f}dB[sfx]"
                )
                synth.append(f"[abase][sfx]amix=inputs=2:duration=first:dropout_transition=0:normalize=0{mastering_tail}[aout]")
            else:
                synth.append("[abase]acopy[aout]")
            return [], synth, "[aout]"
        frags, amap = _audio_filter_args(
            sfx_path,
            sfx_db,
            primary_media_input_idx,
            sfx_input_idx or 0,
            enable_mastering=enable_mastering,
        )
        return [], frags, amap

    track_vis = dict(getattr(tl_spec, "track_visibility", {}) or {})
    audio_clips: List[TimelineAudioClipSpec] = list(getattr(tl_spec, "audio_clips", []) or [])
    has_solo = any(bool(getattr(c, "solo", False)) for c in audio_clips if bool(getattr(c, "enabled", True)))
    has_explicit_voice = any(
        str(getattr(c, "track_id", "")).lower().startswith(("a1", "voice")) for c in audio_clips
    )
    primary_has_audio = primary_media_input_idx is not None and _has_audio_stream(primary_media_path)

    resolved_items: List[Dict[str, Any]] = []
    extra_inputs: List[str] = []
    next_inp = extra_input_start_idx
    primary_ref_count = 0

    # Fallback virtual A1 clip only if caller did not supply explicit A1 clips on TimelineSpec
    if not has_explicit_voice and primary_has_audio:
        raw_vvol = float(getattr(tl_spec, "voice_volume", 100.0))
        v_gain = raw_vvol if 0.0 <= raw_vvol <= 3.0 else (raw_vvol / 100.0)
        voice_muted = (
            bool(getattr(tl_spec, "voice_muted", False))
            or (not bool(track_vis.get("a1", True)))
            or has_solo
        )
        if not voice_muted and v_gain > 0.0005:
            primary_ref_count += 1
            resolved_items.append(
                {
                    "is_voice": True,
                    "input_idx": primary_media_input_idx,
                    "uses_primary": True,
                    "path": primary_media_path,
                    "start_sec": 0.0,
                    "clip_dur": dur_safe,
                    "source_in": 0.0,
                    "source_out": dur_safe,
                    "gain": max(0.0, min(3.0, v_gain)),
                    "fade_in": 0.0,
                    "fade_out": 0.0,
                }
            )

    for clip in audio_clips:
        tid = str(getattr(clip, "track_id", "a2") or "a2")
        is_voice = tid.lower().startswith(("a1", "voice"))
        enabled = bool(getattr(clip, "enabled", True))
        track_visible = bool(track_vis.get(tid, True))
        muted = bool(getattr(clip, "muted", False))
        solo = bool(getattr(clip, "solo", False))

        # TASK-BE-03: honor enabled, track_visibility, mute, and global solo gate
        effective_muted = muted or (not enabled) or (not track_visible) or (has_solo and not solo)
        if effective_muted:
            continue

        gain = max(0.0, min(3.0, float(getattr(clip, "volume", 1.0))))
        if gain <= 0.0005:
            continue

        c_start = max(0.0, clip_start_sec(clip, fps))
        c_end = clip_end_sec(clip, fps)
        if c_end <= c_start or c_start >= dur_safe:
            continue
        clip_dur = max(0.01, min(c_end, dur_safe) - c_start)

        raw_media = getattr(clip, "media_path", None)
        if raw_media is None and is_voice and primary_has_audio:
            clip_path: Optional[Path] = primary_media_path
        else:
            clip_path = _resolve_media_asset(raw_media)
            if clip_path is None and is_voice and primary_has_audio:
                clip_path = primary_media_path

        if clip_path is None or not _has_audio_stream(clip_path):
            continue

        uses_primary = primary_has_audio and (clip_path == primary_media_path)
        if uses_primary:
            inp_idx = int(primary_media_input_idx)  # type: ignore[arg-type]
            primary_ref_count += 1
        else:
            inp_idx = next_inp
            next_inp += 1
            extra_inputs += ["-i", str(clip_path)]

        resolved_items.append(
            {
                "is_voice": is_voice,
                "input_idx": inp_idx,
                "uses_primary": uses_primary,
                "path": clip_path,
                "start_sec": c_start,
                "clip_dur": clip_dur,
                "source_in": max(0.0, float(getattr(clip, "sourceIn", 0.0))),
                "source_out": max(0.0, float(getattr(clip, "sourceOut", 0.0))),
                "gain": gain,
                "fade_in": max(0.0, float(getattr(clip, "fade_in", 0.0))),
                "fade_out": max(0.0, float(getattr(clip, "fade_out", 0.0))),
            }
        )

    filter_parts: List[str] = [f"anullsrc=r=48000:cl=stereo:d={dur_safe:.6f}[abase]"]
    if primary_ref_count > 1 and primary_media_input_idx is not None:
        split_labels = "".join(f"[aprim_{i}]" for i in range(primary_ref_count))
        filter_parts.append(f"[{primary_media_input_idx}:a]asplit={primary_ref_count}{split_labels}")

    prim_cursor = 0
    mix_labels: List[str] = []

    for idx, item in enumerate(resolved_items):
        if item["uses_primary"] and primary_ref_count > 1:
            src_label = f"[aprim_{prim_cursor}]"
            prim_cursor += 1
        else:
            src_label = f"[{item['input_idx']}:a]"

        clip_dur = float(item["clip_dur"])
        s_in = float(item["source_in"])
        s_out = float(item["source_out"])
        src_dur = probe_audio_duration(item["path"])

        if src_dur is not None and src_dur > 0.05:
            eff_in = (s_in % src_dur) if s_in >= src_dur else s_in
            needs_loop = (eff_in + clip_dur) > (src_dur + 0.02)
        else:
            eff_in = s_in
            needs_loop = False

        if needs_loop and src_dur is not None and src_dur > 0.05:
            seg_span = max(0.05, src_dur - eff_in)
            loop_samples = max(1024, int(round(seg_span * 48000)))
            chain = (
                f"{src_label}atrim=start={eff_in:.6f}:end={src_dur:.6f},asetpts=PTS-STARTPTS,"
                f"aformat=sample_rates=48000:channel_layouts=stereo,"
                f"aloop=loop=-1:size={loop_samples},"
                f"atrim=start=0:duration={clip_dur:.6f},asetpts=PTS-STARTPTS"
            )
        else:
            trim_end = min(s_out, eff_in + clip_dur) if s_out > eff_in else (eff_in + clip_dur)
            actual_dur = max(0.01, trim_end - eff_in)
            clip_dur = actual_dur
            chain = (
                f"{src_label}atrim=start={eff_in:.6f}:end={trim_end:.6f},asetpts=PTS-STARTPTS,"
                f"aformat=sample_rates=48000:channel_layouts=stereo"
            )

        if item["is_voice"] and enable_mastering:
            chain += ",highpass=f=70,acompressor=threshold=-18dB:ratio=2.5:attack=10:release=120:makeup=2"

        chain += f",volume={float(item['gain']):.4f}"

        f_in = min(clip_dur * 0.5, float(item["fade_in"]))
        f_out = min(clip_dur * 0.5, float(item["fade_out"]))
        if f_in > 0.01:
            chain += f",afade=t=in:st=0:d={f_in:.4f}"
        if f_out > 0.01:
            chain += f",afade=t=out:st={max(0.0, clip_dur - f_out):.4f}:d={f_out:.4f}"

        delay_ms = int(round(float(item["start_sec"]) * 1000.0))
        if delay_ms > 0:
            chain += f",adelay={delay_ms}|{delay_ms}"

        out_lbl = f"[aclip_{idx}]"
        filter_parts.append(f"{chain}{out_lbl}")
        mix_labels.append(out_lbl)

    sfx_visible = bool(track_vis.get("sfx", True))
    if sfx_path is not None and sfx_input_idx is not None and sfx_visible and (not has_solo):
        filter_parts.append(
            f"[{sfx_input_idx}:a]aformat=sample_rates=48000:channel_layouts=stereo,volume={sfx_db:.2f}dB[sfx]"
        )
        mix_labels.append("[sfx]")

    if not mix_labels:
        filter_parts.append("[abase]acopy[aout]")
    else:
        mix_refs = "[abase]" + "".join(mix_labels)
        filter_parts.append(
            f"{mix_refs}amix=inputs={1 + len(mix_labels)}:duration=first:dropout_transition=0:normalize=0{mastering_tail}[aout]"
        )

    return extra_inputs, filter_parts, "[aout]"


def mux_audio(
    video_path: Path,
    audio_path: Path,
    output_path: Path,
    fps: int,
    sfx_path: Optional[Path] = None,
    sfx_db: float = -12.0,
    enable_mastering: bool = True,
    tl_spec: Optional[TimelineSpec] = None,
    total_duration: Optional[float] = None,
    cancel_event: Optional[threading.Event] = None,
) -> None:
    """Encode H.264 (BT.709 tv-range) and mix multitrack timeline audio / voice-over / SFX."""
    inputs = ["-i", str(video_path)]
    next_idx = 1
    primary_idx: Optional[int] = None
    if audio_path and audio_path.is_file() and _has_audio_stream(audio_path):
        inputs += ["-i", str(audio_path)]
        primary_idx = next_idx
        next_idx += 1

    sfx_idx: Optional[int] = None
    if sfx_path is not None and sfx_path.is_file():
        inputs += ["-i", str(sfx_path)]
        sfx_idx = next_idx
        next_idx += 1

    dur_est = float(total_duration or 0.0)
    if dur_est <= 0.0:
        dur_est = float(probe_audio_duration(video_path) or probe_audio_duration(audio_path) or 5.0)

    extra_inputs, audio_graph, audio_map = build_multitrack_audio_filter(
        primary_media_path=audio_path,
        primary_media_input_idx=primary_idx,
        extra_input_start_idx=next_idx,
        total_duration=dur_est,
        seq_fps=fps,
        tl_spec=tl_spec,
        sfx_path=sfx_path,
        sfx_input_idx=sfx_idx,
        sfx_db=sfx_db,
        enable_mastering=enable_mastering,
    )
    inputs.extend(extra_inputs)

    video_graph = "[0:v]scale=out_range=tv:out_color_matrix=bt709,format=yuv420p[vout]"
    filter_complex = ";".join([video_graph, *audio_graph])

    filter_script_path: Optional[Path] = None
    try:
        filter_script_path = write_filter_complex_script(filter_complex, TEMP_DIR)
        script_flag = resolve_filter_script_flag()
        command = [
            resolve_ffmpeg_binary(),
            "-hide_banner",
            "-loglevel", "error",
            "-y",
            *inputs,
            script_flag, str(filter_script_path),
            "-map", "[vout]",
            "-map", audio_map,
            "-c:v", "libx264",
            "-preset", X264_PRESET,
            "-crf", str(X264_CRF),
            "-pix_fmt", "yuv420p",
            "-colorspace", "bt709",
            "-color_primaries", "bt709",
            "-color_trc", "bt709",
            "-color_range", "tv",
            "-r", str(fps),
            "-c:a", "aac",
            "-b:a", AUDIO_BITRATE,
            "-shortest",
            "-movflags", "+faststart",
            str(output_path),
        ]
        logger.info("Muxing (%d filter chars via %s)", len(filter_complex), filter_script_path.name)
        try:
            run_ffmpeg_cancellable(command, cancel_event=cancel_event, error_context="FFmpeg mux")
        except RuntimeError as exc:
            if cancel_event is not None and cancel_event.is_set():
                output_path.unlink(missing_ok=True)
                raise RenderCancelledError(str(exc)) from exc
            raise PipelineError(str(exc)) from exc
        if not output_path.exists():
            raise PipelineError("FFmpeg mux completed without producing output file.")
    finally:
        if filter_script_path is not None:
            filter_script_path.unlink(missing_ok=True)


@dataclass(frozen=True)
class _OverlayPatch:
    """Pre-cropped non-zero RGBA bounding-box patch for sub-0.2ms integer ROI blending."""

    bbox: Optional[Tuple[int, int, int, int]]
    patch_bgr16: Optional[np.ndarray]
    alpha16: Optional[np.ndarray]
    inv_alpha16: Optional[np.ndarray]
    patch_rgba: Optional[np.ndarray] = None

    @classmethod
    def from_rgba_image(cls, image: Image.Image) -> "_OverlayPatch":
        if image.mode != "RGBA":
            image = image.convert("RGBA")
        bbox = image.getbbox()
        if bbox is None:
            return cls(bbox=None, patch_bgr16=None, alpha16=None, inv_alpha16=None, patch_rgba=None)
        cropped = np.ascontiguousarray(np.asarray(image.crop(bbox), dtype=np.uint8))
        bgr16 = cropped[:, :, 2::-1].astype(np.uint16)
        a16 = cropped[:, :, 3:4].astype(np.uint16)
        return cls(
            bbox=bbox,
            patch_bgr16=bgr16,
            alpha16=a16,
            inv_alpha16=255 - a16,
            patch_rgba=cropped,
        )

    def composite_onto_bgr(self, frame_bgr: np.ndarray) -> None:
        if self.bbox is None or self.patch_bgr16 is None or self.alpha16 is None or self.inv_alpha16 is None:
            return
        x0, y0, x1, y1 = self.bbox
        roi = frame_bgr[y0:y1, x0:x1].astype(np.uint16)
        frame_bgr[y0:y1, x0:x1] = ((roi * self.inv_alpha16 + self.patch_bgr16 * self.alpha16 + 127) // 255).astype(
            np.uint8
        )

    def composite_onto_rgba(self, frame_rgba: np.ndarray) -> None:
        if self.bbox is None or self.patch_rgba is None:
            return
        x0, y0, x1, y1 = self.bbox
        dst_roi = frame_rgba[y0:y1, x0:x1]
        if not np.any(dst_roi[:, :, 3]):
            dst_roi[:] = self.patch_rgba
            return
        src_a = self.patch_rgba[:, :, 3:4].astype(np.float32) * (1.0 / 255.0)
        dst_a = dst_roi[:, :, 3:4].astype(np.float32) * (1.0 / 255.0)
        inv_src_a = 1.0 - src_a
        out_a = src_a + dst_a * inv_src_a
        safe_a = np.where(out_a > 1e-6, out_a, 1.0)
        src_rgb = self.patch_rgba[:, :, :3].astype(np.float32)
        dst_rgb = dst_roi[:, :, :3].astype(np.float32)
        out_rgb = (src_rgb * src_a + dst_rgb * (dst_a * inv_src_a)) / safe_a
        dst_roi[:, :, :3] = np.clip(np.round(out_rgb), 0, 255).astype(np.uint8)
        dst_roi[:, :, 3:4] = np.clip(np.round(out_a * 255.0), 0, 255).astype(np.uint8)


class _BrollReader:
    """Time-synced sequential reader for a B-roll clip (loops when the clip is shorter than the cue)."""

    def __init__(self, path: Path, size: Tuple[int, int]) -> None:
        self.cap = cv2.VideoCapture(str(path))
        self.size = size
        fps = self.cap.get(cv2.CAP_PROP_FPS) if self.cap.isOpened() else 0.0
        self.src_fps = fps if fps and fps > 1 else 30.0
        self.frame_count = int(self.cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0) if self.cap.isOpened() else 0
        self._pos = -1
        self._last: Optional[Image.Image] = None

    @property
    def ok(self) -> bool:
        return self.cap.isOpened()

    def _cover(self, bgr: np.ndarray) -> Image.Image:
        """Center-crop to the output aspect ratio (object-fit: cover)."""
        tw, th = self.size
        h, w = bgr.shape[:2]
        scale = max(tw / w, th / h)
        nw, nh = max(tw, int(round(w * scale))), max(th, int(round(h * scale)))
        resized = cv2.resize(bgr, (nw, nh), interpolation=cv2.INTER_LINEAR)
        x0, y0 = (nw - tw) // 2, (nh - th) // 2
        crop = resized[y0:y0 + th, x0:x0 + tw]
        return Image.fromarray(cv2.cvtColor(crop, cv2.COLOR_BGR2RGB))

    def frame_at(self, offset_seconds: float) -> Optional[Image.Image]:
        target = int(offset_seconds * self.src_fps)
        if self.frame_count > 0:
            target %= self.frame_count
        if target < self._pos:
            self.cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
            self._pos = -1
        frame = None
        while self._pos < target:
            ok, frame = self.cap.read()
            if not ok:
                self.cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
                self._pos = -1
                ok, frame = self.cap.read()
                if not ok:
                    return self._last
                self._pos = 0
                break
            self._pos += 1
        if frame is not None:
            self._last = self._cover(frame)
        return self._last

    def release(self) -> None:
        self.cap.release()


def _studio_theme_is_video(config: RenderConfig) -> bool:
    """Return True when ``config.studio_theme`` or ``config.bg_path`` resolves to a video asset."""
    theme = str(getattr(config, "studio_theme", "none") or "none")
    bg_path = getattr(config, "bg_path", None)
    if theme.lower() == "none" and not bg_path:
        return False
    p = resolve_background_media_path(theme, media_path=bg_path)
    return p is not None and p.is_file() and p.suffix.lower() in VIDEO_BG_EXTENSIONS


def _build_fallback_bg_optics(cfg: RenderConfig) -> Dict[str, Any]:
    """Build shared optical/transform kwargs dict for background synthesis & gap fallback."""
    return {
        "blur": float(getattr(cfg, "bg_blur", 8.0)),
        "depth_blur": float(getattr(cfg, "bg_depth_blur", 0.0)),
        "dim": float(getattr(cfg, "bg_dim", -8.0)),
        "brightness": float(getattr(cfg, "bg_brightness", 0.0)),
        "contrast": float(getattr(cfg, "bg_contrast", 0.0)),
        "saturation": float(getattr(cfg, "bg_saturation", 0.0)),
        "warmth": float(getattr(cfg, "bg_warmth", 0.0)),
        "tint": float(getattr(cfg, "bg_tint", 0.0)),
        "highlights": float(getattr(cfg, "bg_highlights", 0.0)),
        "shadows": float(getattr(cfg, "bg_shadows", 0.0)),
        "scale": float(getattr(cfg, "bg_scale", 1.0)),
        "pan_x": float(getattr(cfg, "bg_pan_x", 0.0)),
        "pan_y": float(getattr(cfg, "bg_pan_y", 0.0)),
        "rotation": float(getattr(cfg, "bg_rotation", 0.0)),
        "fit_mode": str(getattr(cfg, "bg_fit_mode", "fill")),
        "fit_color": str(getattr(cfg, "bg_fit_color", "#0A0C12")),
        "crop_top": float(getattr(cfg, "bg_crop_top", 0.0)),
        "crop_bottom": float(getattr(cfg, "bg_crop_bottom", 0.0)),
        "crop_left": float(getattr(cfg, "bg_crop_left", 0.0)),
        "crop_right": float(getattr(cfg, "bg_crop_right", 0.0)),
        "vignette": float(getattr(cfg, "bg_vignette", 15.0)),
        "color_grading": str(getattr(cfg, "bg_color_grading", "none")),
        "cinematic_lighting": float(getattr(cfg, "bg_cinematic_lighting", 0.0)),
        "film_grain": float(getattr(cfg, "bg_film_grain", 0.0)),
        "media_path": getattr(cfg, "bg_path", None),
    }


def _probe_matte_crop_prefix(matte_path: Path, src_w: int, src_h: int) -> str:
    """Strip 1-2px even-dimension encoding padding from a cached matte video when present."""
    cap = cv2.VideoCapture(str(matte_path))
    try:
        mw = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
        mh = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
    finally:
        cap.release()
    if mw > 0 and mh > 0 and (mw > src_w or mh > src_h) and (0 <= mw - src_w <= 2) and (0 <= mh - src_h <= 2):
        return f"crop={src_w}:{src_h}:0:0,"
    return ""


def _resolve_speaker_ai_matte(
    tl_speaker_clips: Sequence[Any],
    media_path: Path,
    cancel_event: Optional[threading.Event] = None,
) -> Tuple[str, Optional[Path], float, float]:
    """Resolve active AI Matte settings and on-disk matte video for speaker timeline clips."""
    ai_clip = next(
        (c for c in tl_speaker_clips if str(getattr(c, "key_mode", "chroma") or "chroma").strip().lower() == "ai"),
        None,
    )
    if ai_clip is None:
        return "chroma", None, 0.0, 0.0

    edge_refine = float(getattr(ai_clip, "ai_edge_refine", 0.0) or 0.0)
    feather = float(getattr(ai_clip, "ai_feather", 0.0) or 0.0)

    resolved: Optional[Path] = None
    matte_cache_key = str(getattr(ai_clip, "matte_cache_key", "") or "").strip()
    if matte_cache_key:
        resolved = resolve_cached_matte_path(matte_cache_key)

    if resolved is None:
        raw_matte_path = str(getattr(ai_clip, "matte_path", "") or "").strip()
        if raw_matte_path:
            cand = Path(raw_matte_path)
            if cand.is_file():
                resolved = cand
            elif raw_matte_path.startswith("/api/media/matte/"):
                stem_key = Path(raw_matte_path.split("?", 1)[0]).stem
                resolved = resolve_cached_matte_path(stem_key)

    if resolved is None:
        from .ai_matte_service import MatteCancelledError, generate_ai_matte

        src_candidate = str(getattr(ai_clip, "media_path", "") or "").strip()
        src_path = Path(src_candidate) if src_candidate and Path(src_candidate).is_file() else media_path
        try:
            matte_info = generate_ai_matte(src_path, quality="balanced", cancel_event=cancel_event)
        except MatteCancelledError as exc:
            raise RenderCancelledError(str(exc)) from exc
        except Exception as exc:
            raise PipelineError(f"AI Matte generation failed during render: {exc}") from exc
        resolved = Path(matte_info["matte_path"])

    return "ai", resolved, edge_refine, feather


def _composite_speaker_bgr_over_bg(
    bg_bgr: np.ndarray,
    spk_bgr: np.ndarray,
    fg_layout: Dict[str, Any],
) -> np.ndarray:
    """Position and warp an opaque speaker BGR frame over ``bg_bgr`` using bottom-center layout."""
    seq_h, seq_w = bg_bgr.shape[:2]
    base_w = max(2, int(fg_layout["base_w"]))
    base_h = max(2, int(fg_layout["base_h"]))
    sh, sw = spk_bgr.shape[:2]
    if sw != base_w or sh != base_h:
        interp = cv2.INTER_AREA if (base_w * base_h < sw * sh) else cv2.INTER_CUBIC
        spk_resized = cv2.resize(spk_bgr, (base_w, base_h), interpolation=interp)
    else:
        spk_resized = spk_bgr
    spk_bgra = np.empty((base_h, base_w, 4), dtype=np.uint8)
    spk_bgra[:, :, :3] = spk_resized
    spk_bgra[:, :, 3] = 255
    warped = warp_rgba_with_matrix(spk_bgra, fg_layout["affine_matrix"], seq_w, seq_h)
    alpha = warped[:, :, 3:4].astype(np.float32) / 255.0
    out = bg_bgr.astype(np.float32) * (1.0 - alpha) + warped[:, :, :3].astype(np.float32) * alpha
    return np.clip(out, 0, 255).astype(np.uint8)


def _blend_rgba_onto_bgr(dst_bgr: np.ndarray, overlay_rgba: np.ndarray) -> np.ndarray:
    """Alpha-blend an ``(H, W, 4)`` RGBA overlay image onto an ``(H, W, 3)`` BGR frame in place."""
    alpha = overlay_rgba[:, :, 3:4].astype(np.float32) / 255.0
    if not np.any(alpha > 0.0):
        return dst_bgr
    ov_bgr = overlay_rgba[:, :, 2::-1].astype(np.float32)
    blended = dst_bgr.astype(np.float32) * (1.0 - alpha) + ov_bgr * alpha
    np.clip(blended, 0, 255, out=dst_bgr, casting="unsafe")
    return dst_bgr


def _save_solid_color_png(hex_color: str, width: int, height: int) -> Path:
    """Write a cached solid-color PNG for chroma-key compositing."""
    TEMP_DIR.mkdir(parents=True, exist_ok=True)
    rgb = hex_to_rgb(hex_color)
    safe_tag = f"{rgb[0]:02x}{rgb[1]:02x}{rgb[2]:02x}_{width}x{height}"
    out_path = TEMP_DIR / f"solid_bg_{safe_tag}.png"
    if not out_path.is_file():
        Image.new("RGB", (max(2, width), max(2, height)), rgb).save(out_path)
    return out_path


def _resolve_fg_color_expr(cfg: RenderConfig) -> str:
    return build_foreground_color_expr(
        fg_brightness=float(getattr(cfg, "fg_brightness", 0.0)),
        fg_contrast=float(getattr(cfg, "fg_contrast", 0.0)),
        fg_exposure=float(getattr(cfg, "fg_exposure", 0.0)),
        fg_saturation=float(getattr(cfg, "fg_saturation", 0.0)),
        fg_temperature=float(getattr(cfg, "fg_temperature", 0.0)),
        fg_tint=float(getattr(cfg, "fg_tint", 0.0)),
        fg_highlights=float(getattr(cfg, "fg_highlights", 0.0)),
        fg_shadows=float(getattr(cfg, "fg_shadows", 0.0)),
        fg_depth_contrast=float(getattr(cfg, "fg_depth_contrast", 0.0)),
        fg_vibrance=float(getattr(cfg, "fg_vibrance", 0.0)),
        fg_highlight_color=str(getattr(cfg, "fg_highlight_color", "#FFF6E8")),
        fg_shadow_color=str(getattr(cfg, "fg_shadow_color", "#16222F")),
        fg_split_tone=float(getattr(cfg, "fg_split_tone", 0.0)),
        fg_ambient_hex=str(getattr(cfg, "fg_ambient_hex", "#2A6F7F")),
        fg_ambient_intensity=float(getattr(cfg, "fg_ambient_intensity", 0.0)),
        fg_light_spill=float(getattr(cfg, "fg_light_spill", 0.0)),
        fg_atmosphere=float(getattr(cfg, "fg_atmosphere", 0.0)),
    )


def _open_keyed_speaker_rgba_stream(
    *,
    cfg: RenderConfig,
    media_path: Path,
    src_fg_path: Path,
    using_cached_fg: bool,
    is_ai_matte: bool,
    ai_matte_path: Optional[Path],
    ai_edge_refine: float,
    ai_feather: float,
    fg_trim_prefix: str,
    matte_crop_prefix: str,
    fg_color_expr: str,
    key_hex: str,
    fps: int,
    base_w: int,
    base_h: int,
    temp_rgba_cleanup: List[Path],
) -> subprocess.Popen:
    """Start an FFmpeg child decoding the keyed speaker foreground as ``base_w x base_h`` RGBA frames."""
    if is_ai_matte and ai_matte_path is not None:
        refine_chain = build_ai_matte_refinement_expr(
            ai_edge_refine=ai_edge_refine,
            ai_feather=ai_feather,
        )
        rot_filter = (
            f"[0:v]{fg_trim_prefix}fps=fps={fps},scale={base_w}:{base_h}:flags=lanczos,"
            f"format=rgba{fg_color_expr}[fg_rot_rgb];"
            f"[1:v]{fg_trim_prefix}fps=fps={fps},{matte_crop_prefix}"
            f"scale={base_w}:{base_h}:flags=lanczos,format=gray{refine_chain}[fg_rot_a];"
            f"[fg_rot_rgb][fg_rot_a]alphamerge,format=rgba[fg_rot_out]"
        )
        dec_cmd = [
            resolve_ffmpeg_binary(),
            "-hide_banner",
            "-loglevel", "error",
            "-i", str(src_fg_path),
            "-i", str(ai_matte_path),
            "-filter_complex", rot_filter,
            "-map", "[fg_rot_out]",
            "-shortest",
            "-f", "rawvideo",
            "-pix_fmt", "rgba",
            "pipe:1",
        ]
    else:
        if using_cached_fg:
            rgba_src_path = src_fg_path
        else:
            throwaway_mov = TEMP_DIR / f"fg_rot_link_{uuid.uuid4().hex}.mov"
            cached_rot_path, _, _, _ = extract_greenscreen_transparent_video(
                media_path,
                throwaway_mov,
                key_hex=key_hex,
                similarity=float(getattr(cfg, "chroma_similarity", 0.16)),
                blend=float(getattr(cfg, "chroma_blend", 0.05)),
                despill_mix=float(getattr(cfg, "chroma_spill", 0.85)),
                edge_choke=float(getattr(cfg, "chroma_choke", 18.0)),
                edge_blur=float(getattr(cfg, "chroma_blur", 0.6)),
                denoise=float(getattr(cfg, "chroma_denoise", 0.0)),
            )
            rgba_src_path = cached_rot_path
            temp_rgba_cleanup.extend(
                [throwaway_mov, cached_rot_path, cached_rot_path.with_suffix(".json")]
            )

        dec_cmd = [
            resolve_ffmpeg_binary(),
            "-hide_banner",
            "-loglevel", "error",
            "-i", str(rgba_src_path),
            "-vf", f"{fg_trim_prefix}fps=fps={fps},scale={base_w}:{base_h}:flags=lanczos,format=rgba{fg_color_expr},format=rgba",
            "-f", "rawvideo",
            "-pix_fmt", "rgba",
            "pipe:1",
        ]
    return subprocess.Popen(dec_cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)


def _build_v3_overlay_patches(
    tl_spec: Optional[TimelineSpec],
    width: int,
    height: int,
    seq_fps: int,
) -> List[Tuple[float, float, _OverlayPatch]]:
    """Build rotated, scaled, opacity-weighted V3 overlay patches honoring track visibility and enabled state."""
    if tl_spec is None:
        return []
    track_vis = dict(getattr(tl_spec, "track_visibility", {}) or {})
    if not bool(track_vis.get("v3", True)):
        return []

    patches: List[Tuple[float, float, _OverlayPatch]] = []
    for ov in getattr(tl_spec, "overlay_clips", []) or []:
        if not bool(getattr(ov, "enabled", True)):
            continue
        tid = str(getattr(ov, "track_id", "v3") or "v3")
        if not bool(track_vis.get(tid, True)):
            continue
        start_sec = clip_start_sec(ov, seq_fps)
        end_sec = clip_end_sec(ov, seq_fps)
        if end_sec <= start_sec:
            continue

        raw_ref = getattr(ov, "media_path", None) or getattr(ov, "asset_path", None) or getattr(ov, "asset_key", None)
        ov_file = _resolve_media_asset(raw_ref)
        if ov_file is None:
            continue
        try:
            with Image.open(ov_file) as raw_ov:
                ov_rgba = raw_ov.convert("RGBA")
            layout = compute_overlay_layout(
                seq_w=width,
                seq_h=height,
                x_percent=float(getattr(ov, "x", 50.0)),
                y_percent=float(getattr(ov, "y", 50.0)),
                scale=float(getattr(ov, "scale", 1.0)),
                rotation_deg=float(getattr(ov, "rotation", 0.0)),
                opacity=float(getattr(ov, "opacity", 1.0)),
                src_w=ov_rgba.width,
                src_h=ov_rgba.height,
            )
            resized = ov_rgba.resize((int(layout["width"]), int(layout["height"])), Image.Resampling.LANCZOS)
            arr = np.asarray(resized, dtype=np.uint8).copy()
            op = float(layout["opacity"])
            if op < 0.995:
                arr[:, :, 3] = np.clip(arr[:, :, 3].astype(np.float32) * op, 0, 255).astype(np.uint8)
            warped = warp_rgba_with_matrix(arr, layout["affine_matrix"], width, height)
            patches.append((start_sec, end_sec, _OverlayPatch.from_rgba_image(Image.fromarray(warped, mode="RGBA"))))
        except Exception as exc:
            logger.warning("Skipping V3 overlay %s: %s", raw_ref, exc)
    return patches


def _stream_ffmpeg_pipe(
    *,
    inputs: Sequence[str],
    filter_complex: str,
    output_args: Sequence[str],
    output_path: Path,
    write_fn: Callable[[Any], None],
    cancel_event: Optional[threading.Event] = None,
    error_context: str = "FFmpeg render",
) -> None:
    """Execute FFmpeg with stdin pipe + `.filter` script file + async stderr drain + safe cancellation."""
    filter_script_path: Optional[Path] = None
    proc: Optional[subprocess.Popen] = None
    stderr_chunks: List[bytes] = []
    drain_thread: Optional[threading.Thread] = None

    try:
        filter_args: List[str] = []
        if filter_complex.strip():
            filter_script_path = write_filter_complex_script(filter_complex, TEMP_DIR)
            filter_args = [resolve_filter_script_flag(), str(filter_script_path)]

        command = [
            resolve_ffmpeg_binary(),
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            *inputs,
            *filter_args,
            *output_args,
            str(output_path),
        ]
        proc = subprocess.Popen(command, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
        assert proc.stdin is not None

        def _drain() -> None:
            if proc is None or proc.stderr is None:
                return
            try:
                while True:
                    chunk = proc.stderr.read(4096)
                    if not chunk:
                        break
                    stderr_chunks.append(chunk)
            except Exception:
                pass

        drain_thread = threading.Thread(target=_drain, daemon=True)
        drain_thread.start()

        try:
            write_fn(proc.stdin)
        finally:
            try:
                proc.stdin.close()
            except Exception:
                pass

        if cancel_event is not None and cancel_event.is_set():
            proc.terminate()
            try:
                proc.wait(timeout=2.0)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
            output_path.unlink(missing_ok=True)
            raise RenderCancelledError(f"{error_context} cancelled by abort request.")

        ret = proc.wait()
        if drain_thread is not None:
            drain_thread.join(timeout=3.0)
        if ret != 0 or not output_path.exists():
            tail = b"".join(stderr_chunks).decode("utf-8", errors="replace").strip()[-2000:]
            raise PipelineError(f"{error_context} failed (exit {ret}): {tail}")
    except RenderCancelledError:
        if proc is not None and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=2.0)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
        output_path.unlink(missing_ok=True)
        raise
    finally:
        if drain_thread is not None and drain_thread.is_alive():
            drain_thread.join(timeout=1.0)
        if proc is not None and proc.stderr is not None:
            try:
                proc.stderr.close()
            except Exception:
                pass
        if filter_script_path is not None:
            filter_script_path.unlink(missing_ok=True)


class VideoPipeline:
    def __init__(self, font_manager: FontManager, sfx_mixer=None) -> None:
        self.font_manager = font_manager
        self._sfx_mixer = sfx_mixer

    @property
    def sfx_mixer(self):
        if self._sfx_mixer is None:
            from .sfx_mixer import SfxMixer

            self._sfx_mixer = SfxMixer()
        return self._sfx_mixer

    # ------------------------------------------------------------------ #
    # Public entry points
    # ------------------------------------------------------------------ #
    def render(
        self,
        audio_path: Path,
        srt_path: Path,
        config: RenderConfig,
        output_path: Path,
        progress: Optional[ProgressCallback] = None,
        sfx_output_path: Optional[Path] = None,
        cancel_event: Optional[threading.Event] = None,
    ) -> RenderStats:
        """Legacy Phase 1 entry: render from an uploaded .srt file."""
        cues = cues_from_srt(srt_path, config.min_word_duration)
        if not cues:
            raise PipelineError("The SRT file contains no valid cues.")
        return self.render_cues(
            audio_path,
            cues,
            config,
            output_path,
            progress,
            sfx_output_path,
            cancel_event=cancel_event,
        )

    def render_cues(
        self,
        audio_path: Path,
        cues: Sequence[EnrichedSubtitleCue],
        config: RenderConfig,
        output_path: Path,
        progress: Optional[ProgressCallback] = None,
        sfx_output_path: Optional[Path] = None,
        cancel_event: Optional[threading.Event] = None,
    ) -> RenderStats:
        report = progress or (lambda state, value, message: None)
        stats = RenderStats()
        tl_spec: Optional[TimelineSpec] = getattr(config, "timeline", None)
        track_vis = dict(getattr(tl_spec, "track_visibility", {}) or {}) if tl_spec is not None else {}

        # TASK-BE-03: honor S1 subtitle visibility
        s1_visible = bool(track_vis.get("s1", True))
        cue_list = (
            [c.model_copy(update={"index": i}, deep=True) for i, c in enumerate(sorted(cues, key=lambda c: c.start))]
            if s1_visible
            else []
        )

        # TASK-BE-03: honor V1 speaker track visibility and clip enabled state
        v1_visible = bool(track_vis.get("v1", True))
        tl_speaker_clips = list(getattr(tl_spec, "speaker_clips", []) or []) if tl_spec is not None else []
        v1_has_enabled = any(bool(getattr(c, "enabled", True)) for c in tl_speaker_clips) if tl_speaker_clips else True
        source_has_video = getattr(config, "enable_speaker_video", True) and has_video_stream(audio_path)
        has_speaker_vid = source_has_video and v1_visible and v1_has_enabled

        has_tl_visual_or_audio = False
        if tl_spec is not None:
            has_tl_visual_or_audio = any(
                bool(getattr(c, "enabled", True))
                for c in (
                    *(getattr(tl_spec, "background_clips", []) or []),
                    *(getattr(tl_spec, "overlay_clips", []) or []),
                    *(getattr(tl_spec, "audio_clips", []) or []),
                )
            )
        if not cue_list and not has_speaker_vid and not has_tl_visual_or_audio:
            raise PipelineError("No subtitle cues or speaker video to render.")

        # ---- 0. Optional Smart Silence Cut (Pipeline A) ---------------- #
        working_media = audio_path
        temp_cut_media: Optional[Path] = None
        if getattr(config, "enable_smart_cut", False) and _has_audio_stream(audio_path):
            report(JobState.PARSING, 0.01, "Detecting silence and building jump-cut timeline")
            active_segs = calculate_active_speech_segments(audio_path)
            if len(active_segs) > 1 or (active_segs and active_segs[0]["start"] > 0.1):
                TEMP_DIR.mkdir(parents=True, exist_ok=True)
                ext_cut = audio_path.suffix or ".mp4"
                temp_cut_media = TEMP_DIR / f"smart_cut_{uuid.uuid4().hex}{ext_cut}"
                working_media, _ = render_jump_cut_media(audio_path, temp_cut_media, active_segs)
                if working_media == temp_cut_media and cue_list:
                    cue_list = [
                        c.model_copy(update={"index": i}, deep=True)
                        for i, c in enumerate(remap_cues_to_edl(cue_list, active_segs))
                    ]

        try:
            # ---- 1. Timeline (§4.2: single authoritative SequenceConfig.fps) -- #
            report(JobState.PARSING, 0.015, "Building exact word-level timeline")
            seq_cfg = getattr(tl_spec, "sequence_config", None) if tl_spec is not None else None
            fps = int(seq_cfg.fps) if seq_cfg is not None else int(config.fps)

            probed_duration = probe_audio_duration(working_media)
            tl_duration = 0.0
            if tl_spec is not None:
                tot_frames = int(getattr(seq_cfg, "total_duration_frames", 0) or 0) if seq_cfg is not None else 0
                if tot_frames > 0:
                    tl_duration = float(tot_frames) / float(max(1, fps))
                else:
                    max_end_frame = 0
                    for grp in (
                        tl_spec.speaker_clips,
                        tl_spec.background_clips,
                        tl_spec.overlay_clips,
                        tl_spec.audio_clips,
                    ):
                        for c in grp:
                            if bool(getattr(c, "enabled", True)):
                                max_end_frame = max(max_end_frame, int(getattr(c, "endFrame", 0)))
                    if max_end_frame > 0:
                        tl_duration = float(max_end_frame) / float(max(1, fps))

            if tl_spec is not None and seq_cfg is not None and int(getattr(seq_cfg, "total_duration_frames", 0) or 0) > 0:
                audio_duration = tl_duration
            elif probed_duration is not None and probed_duration > 0:
                audio_duration = max(probed_duration, tl_duration) if tl_duration > 0 else probed_duration
            elif tl_duration > 0:
                audio_duration = tl_duration
            else:
                logger.warning("Could not determine audio duration; falling back to last cue end.")
                audio_duration = max((c.end for c in cue_list), default=5.0)

            total_frames = max(1, int(math.ceil(audio_duration * fps)))
            segments = build_frame_segments(cue_list, fps, total_frames) if cue_list else []

            stats.audio_duration = round(audio_duration, 3)
            stats.total_frames = total_frames
            stats.cue_count = len(cue_list)
            stats.word_count = sum(len(c.words) for c in cue_list)

            # ---- 2. SFX track ---------------------------------------------- #
            sfx_path: Optional[Path] = None
            sfx_visible = bool(track_vis.get("sfx", True))
            if config.enable_sfx and sfx_output_path is not None and sfx_visible and cue_list:
                try:
                    sfx_path, placed = self.sfx_mixer.build_sfx_track(cue_list, audio_duration, sfx_output_path)
                    stats.sfx_triggers_placed = placed
                    if placed == 0:
                        sfx_path = None
                except Exception as exc:
                    logger.warning("SFX track generation failed (%s); rendering without SFX.", exc)
                    sfx_path = None

            # ---- 3. Renderer ----------------------------------------------- #
            font = self.font_manager.get_font(config.font_choice, config.font_size)
            card_font = self.font_manager.get_font(config.font_choice, max(28, int(round(config.font_size * 0.62))))
            renderer = FrameRenderer(
                config,
                font,
                self.font_manager.get_reshaper(config.font_choice),
                card_font=card_font,
            )

            use_broll = config.enable_broll and not config.transparent_bg
            if use_broll:
                stats.broll_clips_used = sum(
                    1 for c in cue_list if c.broll_clip_path and Path(c.broll_clip_path).is_file()
                )

            if config.transparent_bg:
                return self._render_transparent_mov(
                    renderer=renderer,
                    cues=cue_list,
                    segments=segments,
                    total_frames=total_frames,
                    fps=fps,
                    audio_path=working_media,
                    output_path=output_path,
                    stats=stats,
                    report=report,
                    sfx_path=sfx_path,
                    sfx_db=config.sfx_volume_db,
                    tl_spec=tl_spec,
                    has_speaker_vid=has_speaker_vid,
                    cancel_event=cancel_event,
                )

            # ---- 3b. Unified Speaker Video Compositor (MedSub Studio) ---- #
            if has_speaker_vid:
                return self._render_speaker_video_mp4(
                    renderer=renderer,
                    cues=cue_list,
                    segments=segments,
                    total_frames=total_frames,
                    fps=fps,
                    media_path=working_media,
                    output_path=output_path,
                    stats=stats,
                    report=report,
                    sfx_path=sfx_path,
                    sfx_db=config.sfx_volume_db,
                    cancel_event=cancel_event,
                )

            # ---- 3c. Audio-Only / Hidden-Speaker Timeline Background + Overlay Compositor ---- #
            has_bg_theme = (
                bool(getattr(config, "bg_path", None))
                or str(getattr(config, "studio_theme", "none") or "none").lower() != "none"
            )
            if tl_spec is not None or _studio_theme_is_video(config) or (
                has_bg_theme and not (use_broll and stats.broll_clips_used > 0)
            ):
                return self._render_timeline_background_composite_mp4(
                    renderer=renderer,
                    cues=cue_list,
                    segments=segments,
                    total_frames=total_frames,
                    fps=fps,
                    audio_path=working_media,
                    output_path=output_path,
                    stats=stats,
                    report=report,
                    sfx_path=sfx_path,
                    sfx_db=config.sfx_volume_db,
                    tl_spec=tl_spec,
                    cancel_event=cancel_event,
                )

            TEMP_DIR.mkdir(parents=True, exist_ok=True)
            temp_base = TEMP_DIR / f"temp_video_{uuid.uuid4().hex}"
            writer, temp_path, codec = _open_writer(temp_base, fps, (config.width, config.height))
            stats.intermediate_codec = codec
            logger.info("Rendering %d frames (%d segments) with %s intermediate", total_frames, len(segments), codec)

            render_started = time.perf_counter()
            frames_written = 0
            last_report = 0.0
            try:
                report(JobState.RENDERING, _RENDER_START, "Rendering kinetic caption states")
                for payload, count in self._iter_frame_payloads(
                    renderer, cue_list, segments, total_frames, False, stats, use_broll
                ):
                    for _ in range(count):
                        if cancel_event is not None and cancel_event.is_set():
                            raise RenderCancelledError("Render cancelled during frame generation.")
                        writer.write(payload)  # type: ignore[arg-type]
                    frames_written += count
                    now = time.perf_counter()
                    if now - last_report >= 0.25:
                        last_report = now
                        fraction = frames_written / total_frames
                        report(
                            JobState.RENDERING,
                            _RENDER_START + (_RENDER_END - _RENDER_START) * fraction,
                            f"Writing frame {frames_written}/{total_frames}",
                        )
            finally:
                writer.release()
            stats.render_seconds = round(time.perf_counter() - render_started, 3)

            # ---- 4. Mux voice-over (+ SFX) --------------------------------- #
            try:
                report(JobState.MUXING, _RENDER_END, "Encoding H.264 and mixing voice-over + SFX")
                mux_started = time.perf_counter()
                output_path.parent.mkdir(parents=True, exist_ok=True)
                mux_audio(
                    temp_path,
                    working_media,
                    output_path,
                    fps,
                    sfx_path=sfx_path,
                    sfx_db=config.sfx_volume_db,
                    enable_mastering=getattr(config, "enable_audio_mastering", True),
                    tl_spec=tl_spec,
                    total_duration=audio_duration,
                    cancel_event=cancel_event,
                )
                stats.mux_seconds = round(time.perf_counter() - mux_started, 3)
            finally:
                temp_path.unlink(missing_ok=True)

            report(JobState.COMPLETED, 1.0, "Render complete")
            return stats
        finally:
            if temp_cut_media is not None:
                temp_cut_media.unlink(missing_ok=True)

    # ------------------------------------------------------------------ #
    # Frame generation (shared by the green-screen MP4 and alpha MOV paths)
    # ------------------------------------------------------------------ #
    def _iter_frame_payloads(
        self,
        renderer: FrameRenderer,
        cues: Sequence[EnrichedSubtitleCue],
        segments: Sequence[FrameSegment],
        total_frames: int,
        as_rgba: bool,
        stats: RenderStats,
        use_broll: bool,
    ) -> Iterator[Tuple[FramePayload, int]]:
        """Yield ``(frame_payload, repeat_count)``; animated frames have count 1."""
        cfg = renderer.config
        fps = cfg.fps

        def encode(image: Image.Image) -> FramePayload:
            if as_rgba:
                return (image if image.mode == "RGBA" else image.convert("RGBA")).tobytes()
            return FrameRenderer.to_bgr(image)

        blank: FramePayload = renderer.blank_rgba_bytes() if as_rgba else renderer.blank_bgr()
        cue_by_index: Dict[int, EnrichedSubtitleCue] = {c.index: c for c in cues}
        layouts: Dict[int, object] = {}
        broll_reader: Optional[_BrollReader] = None
        broll_cue: Optional[int] = None
        unique_states = 1

        try:
            cursor = 0
            for seg in segments:
                if seg.start_frame > cursor:
                    yield blank, seg.start_frame - cursor
                cue = cue_by_index[seg.cue_index]
                plan = cue.visual_plan
                layout = layouts.get(cue.index)
                if layout is None:
                    ordered_words = [w.word for w in sorted(cue.words, key=lambda w: w.start)]
                    wpl = max(1, int(getattr(cfg, "words_per_line", 4)))
                    ml = max(1, int(getattr(cfg, "max_lines", 1)))
                    lines_arg: List[List[str]]
                    if "\n" in cue.text:
                        raw_rows = [r.split() for r in cue.text.splitlines() if r.strip()]
                        if sum(len(r) for r in raw_rows) == len(ordered_words):
                            lines_arg = []
                            idx_cursor = 0
                            for r in raw_rows:
                                lines_arg.append(ordered_words[idx_cursor : idx_cursor + len(r)])
                                idx_cursor += len(r)
                        elif ml > 1 and len(ordered_words) > wpl:
                            lines_arg = [ordered_words[i : i + wpl] for i in range(0, len(ordered_words), wpl)]
                        else:
                            lines_arg = [ordered_words]
                    elif ml > 1 and len(ordered_words) > wpl:
                        lines_arg = [ordered_words[i : i + wpl] for i in range(0, len(ordered_words), wpl)]
                    else:
                        lines_arg = [ordered_words]
                    if len(lines_arg) > ml:
                        lines_arg = lines_arg[: ml - 1] + [[w for row in lines_arg[ml - 1 :] for w in row]]
                    layout = renderer.layout_lines(lines_arg)
                    layouts[cue.index] = layout

                # Switch B-roll reader when entering a new cue.
                if use_broll and broll_cue != cue.index:
                    if broll_reader is not None:
                        broll_reader.release()
                    broll_reader, broll_cue = None, cue.index
                    if cue.broll_clip_path and Path(cue.broll_clip_path).is_file():
                        reader = _BrollReader(Path(cue.broll_clip_path), renderer.size)
                        broll_reader = reader if reader.ok else None
                has_broll = broll_reader is not None and broll_cue == cue.index

                is_word = seg.word_index is not None
                prev_word_idx = (
                    seg.word_index - 1
                    if is_word and seg.word_index is not None and seg.word_index > 0
                    else None
                )
                emphasized = cfg.enable_kinetic_text and plan.emphasis_type != "normal"
                has_emoji = cfg.enable_emojis and bool(plan.emoji_or_icon)
                has_card = cfg.enable_motion_graphics and plan.motion_graphic != "none"
                length = seg.end_frame - seg.start_frame

                def is_dynamic(i: int) -> bool:
                    if has_broll:
                        return True
                    if is_word and prev_word_idx is not None and i < 5:
                        return True
                    if is_word and i < KINETIC_ENTRANCE_FRAMES and (emphasized or has_emoji):
                        return True
                    return has_card and (seg.start_frame + i - seg.cue_start_frame) < _MOTION_GRAPHIC_ANIM_FRAMES

                i = 0
                while i < length and is_dynamic(i):
                    frame_index = seg.start_frame + i
                    background = None
                    if has_broll and broll_reader is not None:
                        background = broll_reader.frame_at((frame_index - seg.cue_start_frame) / fps)
                    image = renderer.render(
                        layout,  # type: ignore[arg-type]
                        seg.word_index,
                        visual_plan=plan,
                        anim_frame=i if is_word else KINETIC_ENTRANCE_FRAMES,
                        cue_frame_offset=frame_index - seg.cue_start_frame,
                        background_frame=background,
                        prev_active_index=prev_word_idx,
                    )
                    unique_states += 1
                    yield encode(image), 1
                    i += 1

                if i < length:
                    # Settled state: rendered ONCE, repeated for the rest of the word.
                    offset = max(_MOTION_GRAPHIC_ANIM_FRAMES, seg.start_frame + i - seg.cue_start_frame)
                    image = renderer.render(
                        layout,  # type: ignore[arg-type]
                        seg.word_index,
                        visual_plan=plan,
                        anim_frame=KINETIC_ENTRANCE_FRAMES,
                        cue_frame_offset=offset,
                    )
                    unique_states += 1
                    yield encode(image), length - i
                cursor = seg.end_frame
            if cursor < total_frames:
                yield blank, total_frames - cursor
        finally:
            if broll_reader is not None:
                broll_reader.release()
            stats.unique_states = unique_states

    def _render_transparent_mov(
        self,
        *,
        renderer: FrameRenderer,
        cues: Sequence[EnrichedSubtitleCue],
        segments: List[FrameSegment],
        total_frames: int,
        fps: int,
        audio_path: Path,
        output_path: Path,
        stats: RenderStats,
        report: ProgressCallback,
        sfx_path: Optional[Path] = None,
        sfx_db: float = -12.0,
        tl_spec: Optional[TimelineSpec] = None,
        has_speaker_vid: bool = False,
        cancel_event: Optional[threading.Event] = None,
    ) -> RenderStats:
        """Stream RGBA frames directly into FFmpeg qtrle (.mov with alpha) + multitrack audio mix."""
        output_path.parent.mkdir(parents=True, exist_ok=True)
        cfg = renderer.config
        width, height = renderer.size
        total_duration_sec = float(total_frames) / float(max(1, fps))

        v3_overlays = _build_v3_overlay_patches(tl_spec, width, height, fps)

        # Include speaker foreground on transparent alpha ONLY when explicitly keyed/matted;
        # regular opaque speaker videos are omitted so Transparent (.mov) exports clean caption+overlay alpha.
        tl_speaker_clips = sorted(
            [c for c in (getattr(tl_spec, "speaker_clips", []) or []) if bool(getattr(c, "enabled", True))],
            key=lambda c: int(getattr(c, "startFrame", 0)),
        ) if tl_spec is not None else []
        speaker_enabled = bool(getattr(cfg, "enable_speaker_video", True))
        track_vis = dict(getattr(tl_spec, "track_visibility", {}) or {}) if tl_spec is not None else {}
        v1_visible = bool(track_vis.get("v1", True)) if tl_spec is not None else True

        cached_fg = get_cached_foreground_path(getattr(cfg, "foreground_cache_id", None))
        using_cached_fg = cached_fg is not None and cached_fg.is_file()
        spk_key_mode, ai_matte_path, ai_edge_refine, ai_feather = (
            _resolve_speaker_ai_matte(tl_speaker_clips, audio_path, cancel_event=cancel_event)
            if (has_speaker_vid and speaker_enabled and v1_visible)
            else ("chroma", None, 0.0, 0.0)
        )
        is_ai_matte = spk_key_mode == "ai" and ai_matte_path is not None and not using_cached_fg
        include_keyed_speaker = (
            has_speaker_vid
            and speaker_enabled
            and v1_visible
            and (is_ai_matte or using_cached_fg or bool(getattr(cfg, "enable_chroma_key", False)))
        )

        inputs = [
            "-f", "rawvideo",
            "-pix_fmt", "rgba",
            "-s", f"{width}x{height}",
            "-r", str(fps),
            "-i", "pipe:0",
        ]
        next_idx = 1
        primary_idx: Optional[int] = None
        if audio_path and audio_path.is_file() and _has_audio_stream(audio_path):
            inputs += ["-i", str(audio_path)]
            primary_idx = next_idx
            next_idx += 1
        sfx_idx: Optional[int] = None
        if sfx_path is not None and sfx_path.is_file():
            inputs += ["-i", str(sfx_path)]
            sfx_idx = next_idx
            next_idx += 1

        extra_inputs, audio_graph, audio_map = build_multitrack_audio_filter(
            primary_media_path=audio_path,
            primary_media_input_idx=primary_idx,
            extra_input_start_idx=next_idx,
            total_duration=total_duration_sec,
            seq_fps=fps,
            tl_spec=tl_spec,
            sfx_path=sfx_path,
            sfx_input_idx=sfx_idx,
            sfx_db=sfx_db,
            enable_mastering=getattr(cfg, "enable_audio_mastering", True),
        )
        inputs.extend(extra_inputs)
        filter_complex = ";".join(audio_graph)

        output_args = [
            "-map", "0:v:0",
            "-map", audio_map,
            "-c:v", "qtrle",
            "-pix_fmt", "argb",
            "-r", str(fps),
            "-c:a", "aac",
            "-b:a", AUDIO_BITRATE,
            "-shortest",
            "-movflags", "+faststart",
        ]
        stats.intermediate_codec = "qtrle-rgba"
        logger.info("Rendering %d transparent RGBA frames (%d segments) -> %s", total_frames, len(segments), output_path.name)

        render_started = time.perf_counter()
        temp_rgba_cleanup: List[Path] = []
        dec_proc: Optional[subprocess.Popen] = None
        fg_layout: Optional[Dict[str, Any]] = None

        if include_keyed_speaker:
            TEMP_DIR.mkdir(parents=True, exist_ok=True)
            src_fg_path = cached_fg if using_cached_fg else audio_path
            assert src_fg_path is not None
            cap_src = cv2.VideoCapture(str(src_fg_path))
            src_fg_w = int(cap_src.get(cv2.CAP_PROP_FRAME_WIDTH) or width)
            src_fg_h = int(cap_src.get(cv2.CAP_PROP_FRAME_HEIGHT) or height)
            cap_src.release()
            fg_layout = compute_speaker_foreground_layout(
                src_w=src_fg_w,
                src_h=src_fg_h,
                seq_w=width,
                seq_h=height,
                fg_scale=float(getattr(cfg, "fg_scale", 1.0)),
                pan_x=float(getattr(cfg, "fg_pos_x", 0.0)),
                pan_y=float(getattr(cfg, "fg_pos_y", 0.0)),
                rotation_deg=float(getattr(cfg, "fg_rotation", 0.0)),
            )
            base_w = max(2, int(fg_layout["base_w"]))
            base_h = max(2, int(fg_layout["base_h"]))
            fg_trim_prefix = ""
            if tl_speaker_clips:
                s_in = max(0.0, float(getattr(tl_speaker_clips[0], "sourceIn", 0.0)))
                if s_in > 0.01:
                    fg_trim_prefix = f"trim=start={s_in:.6f},setpts=PTS-STARTPTS,"
            matte_crop_prefix = (
                _probe_matte_crop_prefix(ai_matte_path, src_fg_w, src_fg_h)
                if is_ai_matte and ai_matte_path is not None
                else ""
            )
            is_green_corner, detected_hex = (
                (False, "00FF00") if is_ai_matte else detect_chroma_key_color(audio_path)
            )
            cfg_key_color = str(getattr(cfg, "chroma_key_color", "auto"))
            auto_fallback = (
                detected_hex
                if is_green_corner
                else normalize_key_hex(getattr(cfg, "green_screen_hex", "00FF00"))
            )
            key_hex = normalize_key_hex(cfg_key_color, default=auto_fallback)
            dec_proc = _open_keyed_speaker_rgba_stream(
                cfg=cfg,
                media_path=audio_path,
                src_fg_path=src_fg_path,
                using_cached_fg=using_cached_fg,
                is_ai_matte=is_ai_matte,
                ai_matte_path=ai_matte_path,
                ai_edge_refine=ai_edge_refine,
                ai_feather=ai_feather,
                fg_trim_prefix=fg_trim_prefix,
                matte_crop_prefix=matte_crop_prefix,
                fg_color_expr=_resolve_fg_color_expr(cfg),
                key_hex=key_hex,
                fps=fps,
                base_w=base_w,
                base_h=base_h,
                temp_rgba_cleanup=temp_rgba_cleanup,
            )

        def _write_frames(stdin_pipe: Any) -> None:
            frames_written = 0
            last_report = 0.0
            report(JobState.RENDERING, _RENDER_START, "Rendering transparent kinetic caption states")
            if not v3_overlays and not include_keyed_speaker:
                for payload, count in self._iter_frame_payloads(renderer, cues, segments, total_frames, True, stats, False):
                    for _ in range(count):
                        if cancel_event is not None and cancel_event.is_set():
                            raise RenderCancelledError("Transparent MOV render cancelled by request.")
                        stdin_pipe.write(payload)  # type: ignore[arg-type]
                    frames_written += count
                    now = time.perf_counter()
                    if now - last_report >= 0.25:
                        last_report = now
                        report(
                            JobState.RENDERING,
                            _RENDER_START + (0.98 - _RENDER_START) * (frames_written / total_frames),
                            f"Writing alpha frame {frames_written}/{total_frames}",
                        )
                return

            base_w = max(2, int(fg_layout["base_w"])) if fg_layout is not None else width
            base_h = max(2, int(fg_layout["base_h"])) if fg_layout is not None else height
            spk_bytes_len = base_w * base_h * 4
            last_spk_warped: Optional[np.ndarray] = None
            cached_overlay_key: Optional[Tuple[Any, ...]] = None
            cached_overlay_bytes: Optional[bytes] = None

            for patch, count in self._iter_overlay_patches(renderer, cues, segments, total_frames, stats):
                for _ in range(count):
                    if cancel_event is not None and cancel_event.is_set():
                        raise RenderCancelledError("Transparent MOV render cancelled by request.")
                    t_curr = frames_written / float(fps)
                    active_ov_indices = tuple(
                        idx
                        for idx, (ov_start, ov_end, _) in enumerate(v3_overlays)
                        if ov_start <= t_curr <= ov_end
                    )
                    if dec_proc is not None and fg_layout is not None and dec_proc.stdout is not None:
                        buf = dec_proc.stdout.read(spk_bytes_len)
                        if len(buf) == spk_bytes_len:
                            fg_rgba = np.frombuffer(buf, dtype=np.uint8).reshape((base_h, base_w, 4))
                            last_spk_warped = warp_rgba_with_matrix(
                                fg_rgba, fg_layout["affine_matrix"], width, height
                            )
                        frame_rgba = (
                            last_spk_warped.copy()
                            if last_spk_warped is not None
                            else np.zeros((height, width, 4), dtype=np.uint8)
                        )
                        for idx in active_ov_indices:
                            v3_overlays[idx][2].composite_onto_rgba(frame_rgba)
                        patch.composite_onto_rgba(frame_rgba)
                        stdin_pipe.write(frame_rgba.tobytes())
                    else:
                        state_key = (id(patch), active_ov_indices)
                        if state_key != cached_overlay_key or cached_overlay_bytes is None:
                            frame_rgba = np.zeros((height, width, 4), dtype=np.uint8)
                            for idx in active_ov_indices:
                                v3_overlays[idx][2].composite_onto_rgba(frame_rgba)
                            patch.composite_onto_rgba(frame_rgba)
                            cached_overlay_key = state_key
                            cached_overlay_bytes = frame_rgba.tobytes()
                        stdin_pipe.write(cached_overlay_bytes)

                    frames_written += 1
                    now = time.perf_counter()
                    if now - last_report >= 0.25:
                        last_report = now
                        report(
                            JobState.RENDERING,
                            _RENDER_START + (0.98 - _RENDER_START) * (frames_written / total_frames),
                            f"Writing alpha frame {frames_written}/{total_frames}",
                        )

        try:
            _stream_ffmpeg_pipe(
                inputs=inputs,
                filter_complex=filter_complex,
                output_args=output_args,
                output_path=output_path,
                write_fn=_write_frames,
                cancel_event=cancel_event,
                error_context="FFmpeg transparent MOV encode",
            )
        finally:
            if dec_proc is not None:
                if dec_proc.poll() is None:
                    dec_proc.terminate()
                if dec_proc.stdout is not None:
                    dec_proc.stdout.close()
                dec_proc.wait()
            for p in temp_rgba_cleanup:
                p.unlink(missing_ok=True)

        stats.render_seconds = round(time.perf_counter() - render_started, 3)
        stats.mux_seconds = 0.0
        report(JobState.COMPLETED, 1.0, "Transparent MOV render complete")
        return stats

    def _render_timeline_background_composite_mp4(
        self,
        *,
        renderer: FrameRenderer,
        cues: Sequence[EnrichedSubtitleCue],
        segments: List[FrameSegment],
        total_frames: int,
        fps: int,
        audio_path: Path,
        output_path: Path,
        stats: RenderStats,
        report: ProgressCallback,
        sfx_path: Optional[Path] = None,
        sfx_db: float = -12.0,
        tl_spec: Optional[TimelineSpec] = None,
        cancel_event: Optional[threading.Event] = None,
    ) -> RenderStats:
        """Composite V2 motion background track + V3 overlays + S1 RTL captions + multitrack audio (no speaker video)."""
        cfg = renderer.config
        width, height = renderer.size
        output_path.parent.mkdir(parents=True, exist_ok=True)
        TEMP_DIR.mkdir(parents=True, exist_ok=True)
        total_duration_sec = float(total_frames) / float(max(1, fps))

        track_vis = dict(getattr(tl_spec, "track_visibility", {}) or {}) if tl_spec is not None else {}
        tl_bgs = list(getattr(tl_spec, "background_clips", []) or []) if tl_spec is not None else []
        fallback_optics = _build_fallback_bg_optics(cfg)

        studio_theme_val = str(getattr(cfg, "studio_theme", "none") or "none")
        v2_visible = bool(track_vis.get("v2", True)) if tl_spec is not None else True
        active_v2_clips = [c for c in tl_bgs if bool(getattr(c, "enabled", True))]
        has_scene_bg = (
            bool(active_v2_clips)
            or bool(getattr(cfg, "bg_path", None))
            or studio_theme_val.lower() != "none"
        )
        solid_chroma_bgr = FrameRenderer.to_bgr(renderer.blank_frame())

        temp_bg_video = TEMP_DIR / f"bg_timeline_{uuid.uuid4().hex}.mp4"
        bg_cap: Optional[cv2.VideoCapture] = None
        try:
            if has_scene_bg:
                report(JobState.RENDERING, 0.02, "Rendering timeline background track")
                render_background_timeline_video(
                    clips=tl_bgs,
                    track_visibility=track_vis,
                    seq_w=width,
                    seq_h=height,
                    seq_fps=fps,
                    total_duration_sec=total_duration_sec,
                    output_path=temp_bg_video,
                    fallback_theme=studio_theme_val,
                    fallback_optics=fallback_optics,
                    cancel_event=cancel_event,
                )

                bg_cap = cv2.VideoCapture(str(temp_bg_video))
                if not bg_cap.isOpened():
                    raise PipelineError("Could not open rendered background timeline track.")

            v3_overlays = _build_v3_overlay_patches(tl_spec, width, height, fps)

            inputs = [
                "-f", "rawvideo",
                "-pix_fmt", "bgr24",
                "-s", f"{width}x{height}",
                "-r", str(fps),
                "-i", "pipe:0",
            ]
            next_idx = 1
            primary_idx: Optional[int] = None
            if audio_path and audio_path.is_file() and _has_audio_stream(audio_path):
                inputs += ["-i", str(audio_path)]
                primary_idx = next_idx
                next_idx += 1
            sfx_idx: Optional[int] = None
            if sfx_path is not None and sfx_path.is_file():
                inputs += ["-i", str(sfx_path)]
                sfx_idx = next_idx
                next_idx += 1

            extra_inputs, audio_graph, audio_map = build_multitrack_audio_filter(
                primary_media_path=audio_path,
                primary_media_input_idx=primary_idx,
                extra_input_start_idx=next_idx,
                total_duration=total_duration_sec,
                seq_fps=fps,
                tl_spec=tl_spec,
                sfx_path=sfx_path,
                sfx_input_idx=sfx_idx,
                sfx_db=sfx_db,
                enable_mastering=getattr(cfg, "enable_audio_mastering", True),
            )
            inputs.extend(extra_inputs)
            video_graph = "[0:v]scale=out_range=tv:out_color_matrix=bt709,format=yuv420p[vout]"
            filter_complex = ";".join([video_graph, *audio_graph])

            output_args = [
                "-map", "[vout]",
                "-map", audio_map,
                "-c:v", "libx264",
                "-preset", X264_PRESET,
                "-crf", str(X264_CRF),
                "-pix_fmt", "yuv420p",
                "-colorspace", "bt709",
                "-color_primaries", "bt709",
                "-color_trc", "bt709",
                "-color_range", "tv",
                "-r", str(fps),
                "-c:a", "aac",
                "-b:a", AUDIO_BITRATE,
                "-shortest",
                "-movflags", "+faststart",
            ]
            stats.intermediate_codec = "rawvideo-bgr24-pipe"
            render_started = time.perf_counter()

            def _write_frames(stdin_pipe: Any) -> None:
                frames_written = 0
                last_report = 0.0
                last_bg = solid_chroma_bgr.copy() if not has_scene_bg or not v2_visible else np.zeros((height, width, 3), dtype=np.uint8)
                report(
                    JobState.RENDERING,
                    _RENDER_START,
                    "Compositing background, overlays & captions" if has_scene_bg else "Rendering chroma-key overlays & captions",
                )
                for patch, count in self._iter_overlay_patches(renderer, cues, segments, total_frames, stats):
                    for _ in range(count):
                        if cancel_event is not None and cancel_event.is_set():
                            raise RenderCancelledError("Background timeline render cancelled by request.")
                        if bg_cap is not None:
                            ok, bg_frame = bg_cap.read()
                            if ok and bg_frame is not None:
                                if bg_frame.shape[1] != width or bg_frame.shape[0] != height:
                                    bg_frame = cv2.resize(bg_frame, (width, height), interpolation=cv2.INTER_LINEAR)
                                last_bg = bg_frame
                        frame_bgr = last_bg.copy()
                        t_curr = frames_written / float(fps)
                        if v3_overlays:
                            for ov_start, ov_end, ov_patch in v3_overlays:
                                if ov_start <= t_curr <= ov_end:
                                    ov_patch.composite_onto_bgr(frame_bgr)
                        patch.composite_onto_bgr(frame_bgr)
                        stdin_pipe.write(frame_bgr.tobytes())
                        frames_written += 1
                        now = time.perf_counter()
                        if now - last_report >= 0.25:
                            last_report = now
                            report(
                                JobState.RENDERING,
                                _RENDER_START + (0.98 - _RENDER_START) * (frames_written / total_frames),
                                f"Compositing frame {frames_written}/{total_frames}",
                            )

            _stream_ffmpeg_pipe(
                inputs=inputs,
                filter_complex=filter_complex,
                output_args=output_args,
                output_path=output_path,
                write_fn=_write_frames,
                cancel_event=cancel_event,
                error_context="FFmpeg timeline background render",
            )

            stats.render_seconds = round(time.perf_counter() - render_started, 3)
            stats.mux_seconds = 0.0
            report(JobState.COMPLETED, 1.0, "Render complete")
            return stats
        except RuntimeError as exc:
            if cancel_event is not None and cancel_event.is_set():
                output_path.unlink(missing_ok=True)
                raise RenderCancelledError(str(exc)) from exc
            raise PipelineError(str(exc)) from exc
        finally:
            if bg_cap is not None:
                bg_cap.release()
            temp_bg_video.unlink(missing_ok=True)

    def _iter_overlay_patches(
        self,
        renderer: FrameRenderer,
        cues: Sequence[EnrichedSubtitleCue],
        segments: Sequence[FrameSegment],
        total_frames: int,
        stats: RenderStats,
    ) -> Iterator[Tuple[_OverlayPatch, int]]:
        """Yield `(_OverlayPatch, repeat_count)` where settled caption/card states are rendered ONCE."""
        cfg = renderer.config
        empty_patch = _OverlayPatch(bbox=None, patch_bgr16=None, alpha16=None, inv_alpha16=None)
        cue_by_index: Dict[int, EnrichedSubtitleCue] = {c.index: c for c in cues}
        layouts: Dict[int, object] = {}
        unique_states = 1

        cursor = 0
        for seg in segments:
            if seg.start_frame > cursor:
                yield empty_patch, seg.start_frame - cursor
            cue = cue_by_index[seg.cue_index]
            plan = cue.visual_plan
            layout = layouts.get(cue.index)
            if layout is None:
                ordered_words = [w.word for w in sorted(cue.words, key=lambda w: w.start)]
                wpl = max(1, int(getattr(cfg, "words_per_line", 4)))
                ml = max(1, int(getattr(cfg, "max_lines", 1)))
                lines_arg: List[List[str]]
                if "\n" in cue.text:
                    raw_rows = [r.split() for r in cue.text.splitlines() if r.strip()]
                    if sum(len(r) for r in raw_rows) == len(ordered_words):
                        lines_arg = []
                        idx_cursor = 0
                        for r in raw_rows:
                            lines_arg.append(ordered_words[idx_cursor : idx_cursor + len(r)])
                            idx_cursor += len(r)
                    elif ml > 1 and len(ordered_words) > wpl:
                        lines_arg = [ordered_words[i : i + wpl] for i in range(0, len(ordered_words), wpl)]
                    else:
                        lines_arg = [ordered_words]
                elif ml > 1 and len(ordered_words) > wpl:
                    lines_arg = [ordered_words[i : i + wpl] for i in range(0, len(ordered_words), wpl)]
                else:
                    lines_arg = [ordered_words]
                if len(lines_arg) > ml:
                    lines_arg = lines_arg[: ml - 1] + [[w for row in lines_arg[ml - 1 :] for w in row]]
                layout = renderer.layout_lines(lines_arg)
                layouts[cue.index] = layout

            is_word = seg.word_index is not None
            prev_word_idx = (
                seg.word_index - 1
                if is_word and seg.word_index is not None and seg.word_index > 0
                else None
            )
            emphasized = cfg.enable_kinetic_text and plan.emphasis_type != "normal"
            has_card = cfg.enable_motion_graphics and plan.motion_graphic != "none"
            length = seg.end_frame - seg.start_frame

            def is_dynamic(i: int) -> bool:
                if is_word and prev_word_idx is not None and i < 5:
                    return True
                if is_word and i < KINETIC_ENTRANCE_FRAMES and emphasized:
                    return True
                return has_card and (seg.start_frame + i - seg.cue_start_frame) < _MOTION_GRAPHIC_ANIM_FRAMES

            i = 0
            while i < length and is_dynamic(i):
                frame_index = seg.start_frame + i
                image = renderer.render(
                    layout,  # type: ignore[arg-type]
                    seg.word_index,
                    visual_plan=plan,
                    anim_frame=i if is_word else KINETIC_ENTRANCE_FRAMES,
                    cue_frame_offset=frame_index - seg.cue_start_frame,
                    prev_active_index=prev_word_idx,
                    force_rgba=True,
                )
                unique_states += 1
                yield _OverlayPatch.from_rgba_image(image), 1
                i += 1

            if i < length:
                offset = max(_MOTION_GRAPHIC_ANIM_FRAMES, seg.start_frame + i - seg.cue_start_frame)
                image = renderer.render(
                    layout,  # type: ignore[arg-type]
                    seg.word_index,
                    visual_plan=plan,
                    anim_frame=KINETIC_ENTRANCE_FRAMES,
                    cue_frame_offset=offset,
                    force_rgba=True,
                )
                unique_states += 1
                yield _OverlayPatch.from_rgba_image(image), length - i
            cursor = seg.end_frame
        if cursor < total_frames:
            yield empty_patch, total_frames - cursor
        stats.unique_states = unique_states

    def _render_speaker_video_mp4(
        self,
        *,
        renderer: FrameRenderer,
        cues: Sequence[EnrichedSubtitleCue],
        segments: List[FrameSegment],
        total_frames: int,
        fps: int,
        media_path: Path,
        output_path: Path,
        stats: RenderStats,
        report: ProgressCallback,
        sfx_path: Optional[Path] = None,
        sfx_db: float = -12.0,
        cancel_event: Optional[threading.Event] = None,
    ) -> RenderStats:
        """Unified 5-layer compositor: Studio BG Track + Bottom-Center Speaker + Overlays + Captions + Multitrack Audio."""
        cfg = renderer.config
        width, height = renderer.size
        output_path.parent.mkdir(parents=True, exist_ok=True)
        TEMP_DIR.mkdir(parents=True, exist_ok=True)
        total_duration_sec = float(total_frames) / float(max(1, fps))

        tl_spec: Optional[TimelineSpec] = getattr(cfg, "timeline", None)
        track_vis = dict(getattr(tl_spec, "track_visibility", {}) or {}) if tl_spec is not None else {}
        tl_bgs = list(getattr(tl_spec, "background_clips", []) or []) if tl_spec is not None else []
        tl_speaker_clips = sorted(
            [c for c in (getattr(tl_spec, "speaker_clips", []) or []) if bool(getattr(c, "enabled", True))],
            key=lambda c: int(getattr(c, "startFrame", 0)),
        ) if tl_spec is not None else []

        fallback_optics = _build_fallback_bg_optics(cfg)

        speaker_video_path = media_path
        temp_keyed_path: Optional[Path] = None
        temp_bg_video: Optional[Path] = None
        temp_rgba_cleanup: List[Path] = []
        cap: Optional[cv2.VideoCapture] = None
        bg_gap_cap: Optional[cv2.VideoCapture] = None
        last_unkeyed_bg_bgr = np.zeros((height, width, 3), dtype=np.uint8)
        composite_unkeyed_over_bg = False
        unkeyed_fg_layout: Optional[Dict[str, Any]] = None
        spk_src_w, spk_src_h = width, height

        try:
            # Stage 1–3: Optional Green-Screen / AI Matte + V2 Background Track + Bottom-Center Foreground Parity
            cached_fg = get_cached_foreground_path(getattr(cfg, "foreground_cache_id", None))
            using_cached_fg = cached_fg is not None and cached_fg.is_file()
            spk_key_mode, ai_matte_path, ai_edge_refine, ai_feather = _resolve_speaker_ai_matte(
                tl_speaker_clips, media_path, cancel_event=cancel_event
            )
            is_ai_matte = spk_key_mode == "ai" and ai_matte_path is not None and not using_cached_fg
            is_green_corner, detected_hex = (
                (False, "00FF00") if is_ai_matte else detect_chroma_key_color(media_path)
            )
            raw_theme_cfg = str(getattr(cfg, "studio_theme", "none") or "none")
            has_bg_configured = bool(tl_bgs) or bool(getattr(cfg, "bg_path", None)) or raw_theme_cfg.lower() != "none"
            should_key = (
                is_ai_matte
                or using_cached_fg
                or bool(getattr(cfg, "enable_chroma_key", False))
                or (is_green_corner and has_bg_configured)
            )
            if should_key:
                report(JobState.RENDERING, 0.02, "Compositing speaker foreground & V2 background track")
                bg_png: Optional[Path] = None
                if has_bg_configured:
                    fb_theme_name = raw_theme_cfg
                    if not tl_bgs and (not fb_theme_name or fb_theme_name.lower() == "none"):
                        fb_theme_name = "room_teal_slats"

                    use_video_bg_pipeline = (
                        bool(tl_bgs)
                        or (tl_spec is not None and not bool(track_vis.get("v2", True)))
                        or _studio_theme_is_video(cfg)
                    )
                    if use_video_bg_pipeline:
                        temp_bg_video = TEMP_DIR / f"bg_timeline_{uuid.uuid4().hex}.mp4"
                        render_background_timeline_video(
                            clips=tl_bgs,
                            track_visibility=track_vis,
                            seq_w=width,
                            seq_h=height,
                            seq_fps=fps,
                            total_duration_sec=total_duration_sec,
                            output_path=temp_bg_video,
                            fallback_theme=fb_theme_name,
                            fallback_optics=fallback_optics,
                            cancel_event=cancel_event,
                        )
                    else:
                        bg_png = save_studio_background_png(fb_theme_name, width=width, height=height, **fallback_optics)
                else:
                    use_video_bg_pipeline = False
                    solid_hex = str(getattr(cfg, "green_screen_hex", "#00FF00") or "#00FF00")
                    bg_png = _save_solid_color_png(solid_hex, width=width, height=height)

                temp_keyed_path = TEMP_DIR / f"keyed_speaker_{uuid.uuid4().hex}.mp4"
                cfg_key_color = str(getattr(cfg, "chroma_key_color", "auto"))
                auto_fallback = (
                    detected_hex
                    if is_green_corner
                    else normalize_key_hex(getattr(cfg, "green_screen_hex", "00FF00"))
                )
                key_hex = normalize_key_hex(cfg_key_color, default=auto_fallback)
                fg_color_expr = _resolve_fg_color_expr(cfg)
                src_fg_path = cached_fg if using_cached_fg else media_path
                cap_src = cv2.VideoCapture(str(src_fg_path))
                src_fg_w = int(cap_src.get(cv2.CAP_PROP_FRAME_WIDTH) or width)
                src_fg_h = int(cap_src.get(cv2.CAP_PROP_FRAME_HEIGHT) or height)
                src_fps = float(cap_src.get(cv2.CAP_PROP_FPS) or fps or 30.0)
                cap_src.release()
                if using_cached_fg:
                    try:
                        import json as _json
                        meta_file = cached_fg.with_suffix(".json")  # type: ignore[union-attr]
                        if meta_file.is_file():
                            meta_d = _json.loads(meta_file.read_text(encoding="utf-8"))
                            src_fg_w = int(meta_d.get("width") or src_fg_w)
                            src_fg_h = int(meta_d.get("height") or src_fg_h)
                            src_fps = float(meta_d.get("fps") or src_fps)
                    except Exception:
                        pass
                if src_fps < 1.0 or src_fps > 240.0:
                    src_fps = float(fps or 30.0)

                fg_rotation = float(getattr(cfg, "fg_rotation", 0.0))
                fg_layout = compute_speaker_foreground_layout(
                    src_w=src_fg_w,
                    src_h=src_fg_h,
                    seq_w=width,
                    seq_h=height,
                    fg_scale=float(getattr(cfg, "fg_scale", 1.0)),
                    pan_x=float(getattr(cfg, "fg_pos_x", 0.0)),
                    pan_y=float(getattr(cfg, "fg_pos_y", 0.0)),
                    rotation_deg=fg_rotation,
                )

                fg_trim_prefix = ""
                if tl_speaker_clips:
                    first_spk = tl_speaker_clips[0]
                    s_in = max(0.0, float(getattr(first_spk, "sourceIn", 0.0)))
                    if s_in > 0.01:
                        fg_trim_prefix = f"trim=start={s_in:.6f},setpts=PTS-STARTPTS,"

                matte_crop_prefix = (
                    _probe_matte_crop_prefix(ai_matte_path, src_fg_w, src_fg_h)
                    if is_ai_matte and ai_matte_path is not None
                    else ""
                )

                if abs(fg_rotation) > 1e-4:
                    # Rotated keyed speaker: warp RGBA foreground via normalized_layout affine matrix over Stage 2 BG
                    base_w = max(2, int(fg_layout["base_w"]))
                    base_h = max(2, int(fg_layout["base_h"]))
                    dec_proc = _open_keyed_speaker_rgba_stream(
                        cfg=cfg,
                        media_path=media_path,
                        src_fg_path=src_fg_path,
                        using_cached_fg=using_cached_fg,
                        is_ai_matte=is_ai_matte,
                        ai_matte_path=ai_matte_path,
                        ai_edge_refine=ai_edge_refine,
                        ai_feather=ai_feather,
                        fg_trim_prefix=fg_trim_prefix,
                        matte_crop_prefix=matte_crop_prefix,
                        fg_color_expr=fg_color_expr,
                        key_hex=key_hex,
                        fps=fps,
                        base_w=base_w,
                        base_h=base_h,
                        temp_rgba_cleanup=temp_rgba_cleanup,
                    )
                    rot_writer = cv2.VideoWriter(
                        str(temp_keyed_path),
                        cv2.VideoWriter_fourcc(*"mp4v"),
                        float(fps),
                        (width, height),
                    )
                    bg_rot_cap = cv2.VideoCapture(str(temp_bg_video)) if temp_bg_video is not None else None
                    last_bg_bgr = cv2.imread(str(bg_png)) if bg_png is not None else None
                    if last_bg_bgr is None:
                        last_bg_bgr = np.zeros((height, width, 3), dtype=np.uint8)
                    elif last_bg_bgr.shape[1] != width or last_bg_bgr.shape[0] != height:
                        last_bg_bgr = cv2.resize(last_bg_bgr, (width, height), interpolation=cv2.INTER_LINEAR)
                    frame_bytes_len = base_w * base_h * 4
                    try:
                        assert dec_proc.stdout is not None
                        for _ in range(total_frames):
                            if cancel_event is not None and cancel_event.is_set():
                                dec_proc.terminate()
                                raise RenderCancelledError("Rotated foreground keying cancelled by request.")
                            buf = dec_proc.stdout.read(frame_bytes_len)
                            if len(buf) < frame_bytes_len:
                                break
                            fg_rgba = np.frombuffer(buf, dtype=np.uint8).reshape((base_h, base_w, 4))
                            warped_rgba = warp_rgba_with_matrix(fg_rgba, fg_layout["affine_matrix"], width, height)
                            if bg_rot_cap is not None:
                                ok_b, bg_f = bg_rot_cap.read()
                                if ok_b and bg_f is not None:
                                    last_bg_bgr = cv2.resize(bg_f, (width, height), interpolation=cv2.INTER_LINEAR)
                            comp_bgr = last_bg_bgr.copy()
                            _blend_rgba_onto_bgr(comp_bgr, warped_rgba)
                            rot_writer.write(comp_bgr)
                        speaker_video_path = temp_keyed_path
                    finally:
                        rot_writer.release()
                        if bg_rot_cap is not None:
                            bg_rot_cap.release()
                        if dec_proc.stdout is not None:
                            dec_proc.stdout.close()
                        if dec_proc.stderr is not None:
                            dec_proc.stderr.close()
                        dec_proc.wait()
                else:
                    fitted_w = max(2, int(fg_layout["fitted_w"]))
                    fitted_h = max(2, int(fg_layout["fitted_h"]))
                    eff_fg_pos_x = ((float(fg_layout["pos_x"]) - (width - fitted_w) / 2.0) / float(width)) * 100.0
                    eff_fg_pos_y = ((float(fg_layout["pos_y"]) - (height - fitted_h) / 2.0) / float(height)) * 100.0

                    fg_target_fps = float(fps) if use_video_bg_pipeline else src_fps
                    fg_bg_prefix = (
                        f"[0:v]{fg_trim_prefix}fps=fps={fg_target_fps:.3f},"
                        f"scale={fitted_w}:{fitted_h}:flags=lanczos[fg_in];"
                        f"[1:v]scale={width}:{height}:flags=lanczos[bg];"
                    )
                    if is_ai_matte and ai_matte_path is not None:
                        ck_filter = (
                            fg_bg_prefix
                            + f"[2:v]{fg_trim_prefix}fps=fps={fg_target_fps:.3f},{matte_crop_prefix}"
                            + f"scale={fitted_w}:{fitted_h}:flags=lanczos[matte_in];"
                            + build_ai_matte_filter(
                                fg_label="fg_in",
                                matte_label="matte_in",
                                bg_label="bg",
                                output_label="outv",
                                ai_edge_refine=ai_edge_refine,
                                ai_feather=ai_feather,
                                enable_speaker_shadow=bool(getattr(cfg, "enable_speaker_shadow", True)),
                                shadow_opacity=float(getattr(cfg, "fg_shadow_opacity", 35.0)),
                                shadow_blur=float(getattr(cfg, "fg_shadow_blur", 18.0)),
                                shadow_angle=float(getattr(cfg, "fg_shadow_angle", 135.0)),
                                shadow_distance=float(getattr(cfg, "fg_shadow_distance", 14.0)),
                                fg_pos_x=eff_fg_pos_x,
                                fg_pos_y=eff_fg_pos_y,
                                fg_color_expr=fg_color_expr,
                                overlay_x=int(fg_layout["pos_x"]),
                                overlay_y=int(fg_layout["pos_y"]),
                            )
                        )
                        matte_input_args = ["-i", str(ai_matte_path)]
                        key_context = "AI-matte pass"
                    else:
                        ck_filter = fg_bg_prefix + build_chroma_key_filter(
                            "fg_in",
                            "bg",
                            "outv",
                            key_hex=key_hex,
                            similarity=float(getattr(cfg, "chroma_similarity", 0.16)),
                            blend=float(getattr(cfg, "chroma_blend", 0.05)),
                            despill_mix=float(getattr(cfg, "chroma_spill", 0.85)),
                            edge_choke=float(getattr(cfg, "chroma_choke", 18.0)),
                            edge_blur=float(getattr(cfg, "chroma_blur", 0.6)),
                            denoise=float(getattr(cfg, "chroma_denoise", 0.0)),
                            enable_speaker_shadow=bool(getattr(cfg, "enable_speaker_shadow", True)),
                            shadow_opacity=float(getattr(cfg, "fg_shadow_opacity", 35.0)),
                            shadow_blur=float(getattr(cfg, "fg_shadow_blur", 18.0)),
                            shadow_angle=float(getattr(cfg, "fg_shadow_angle", 135.0)),
                            shadow_distance=float(getattr(cfg, "fg_shadow_distance", 14.0)),
                            fg_pos_x=eff_fg_pos_x,
                            fg_pos_y=eff_fg_pos_y,
                            fg_color_expr=fg_color_expr,
                            already_keyed_alpha=using_cached_fg,
                            overlay_x=int(fg_layout["pos_x"]),
                            overlay_y=int(fg_layout["pos_y"]),
                        )
                        matte_input_args = []
                        key_context = "Chroma-key pass"
                    ck_script_path: Optional[Path] = None
                    try:
                        ck_script_path = write_filter_complex_script(ck_filter, TEMP_DIR)
                        bg_input_args = (
                            ["-i", str(temp_bg_video)]
                            if temp_bg_video is not None
                            else ["-framerate", f"{src_fps:.3f}", "-loop", "1", "-i", str(bg_png)]
                        )
                        ck_cmd = [
                            resolve_ffmpeg_binary(),
                            "-y",
                            "-hide_banner",
                            "-loglevel",
                            "error",
                            "-i",
                            str(src_fg_path),
                            *bg_input_args,
                            *matte_input_args,
                            resolve_filter_script_flag(),
                            str(ck_script_path),
                            "-map",
                            "[outv]",
                            "-r",
                            f"{fg_target_fps:.3f}",
                            "-c:v",
                            "libx264",
                            "-preset",
                            "ultrafast",
                            "-crf",
                            "15",
                            "-pix_fmt",
                            "yuv420p",
                            "-shortest",
                            str(temp_keyed_path),
                        ]
                        try:
                            run_ffmpeg_cancellable(ck_cmd, cancel_event=cancel_event, error_context=key_context)
                            if temp_keyed_path.is_file():
                                speaker_video_path = temp_keyed_path
                        except RuntimeError as exc:
                            if cancel_event is not None and cancel_event.is_set():
                                raise RenderCancelledError(str(exc)) from exc
                            logger.warning("%s failed (%s); using raw speaker video.", key_context, str(exc)[:300])
                    finally:
                        if ck_script_path is not None:
                            ck_script_path.unlink(missing_ok=True)
            cap = cv2.VideoCapture(str(speaker_video_path))
            if not cap.isOpened():
                raise PipelineError(f"Could not open speaker video stream in {speaker_video_path.name}")
            spk_src_w = max(2, int(cap.get(cv2.CAP_PROP_FRAME_WIDTH) or width))
            spk_src_h = max(2, int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT) or height))
            src_fps = cap.get(cv2.CAP_PROP_FPS) or float(fps)
            if src_fps <= 1.0:
                src_fps = float(fps)

            if not should_key:
                fg_scale_val = float(getattr(cfg, "fg_scale", 1.0))
                fg_pos_x_val = float(getattr(cfg, "fg_pos_x", 0.0))
                fg_pos_y_val = float(getattr(cfg, "fg_pos_y", 0.0))
                fg_rot_val = float(getattr(cfg, "fg_rotation", 0.0))
                fg_transformed = (
                    abs(fg_scale_val - 1.0) > 1e-4
                    or abs(fg_pos_x_val) > 1e-4
                    or abs(fg_pos_y_val) > 1e-4
                    or abs(fg_rot_val) > 1e-4
                )
                aspect_mismatch = abs((float(spk_src_w) / float(spk_src_h)) - (float(width) / float(height))) > 0.02
                v2_visible = bool(track_vis.get("v2", True)) if tl_spec is not None else True
                has_active_bg = v2_visible and has_bg_configured
                composite_unkeyed_over_bg = (fg_transformed or aspect_mismatch) and (
                    has_active_bg or (tl_spec is not None and not v2_visible) or not has_bg_configured
                )
                if composite_unkeyed_over_bg or (tl_bgs and tl_speaker_clips):
                    if tl_bgs or (tl_spec is not None and not v2_visible) or _studio_theme_is_video(cfg):
                        temp_bg_video = TEMP_DIR / f"bg_gap_{uuid.uuid4().hex}.mp4"
                        render_background_timeline_video(
                            clips=tl_bgs,
                            track_visibility=track_vis,
                            seq_w=width,
                            seq_h=height,
                            seq_fps=fps,
                            total_duration_sec=total_duration_sec,
                            output_path=temp_bg_video,
                            fallback_theme=raw_theme_cfg,
                            fallback_optics=fallback_optics,
                            cancel_event=cancel_event,
                        )
                        bg_gap_cap = cv2.VideoCapture(str(temp_bg_video))
                    elif has_active_bg:
                        fb_static_theme = raw_theme_cfg if raw_theme_cfg.lower() != "none" else "room_teal_slats"
                        static_png = save_studio_background_png(
                            fb_static_theme,
                            width=width,
                            height=height,
                            **fallback_optics,
                        )
                        loaded_bg = cv2.imread(str(static_png))
                        if loaded_bg is not None:
                            last_unkeyed_bg_bgr = cv2.resize(
                                loaded_bg,
                                (width, height),
                                interpolation=cv2.INTER_LINEAR,
                            )
                    else:
                        last_unkeyed_bg_bgr = FrameRenderer.to_bgr(renderer.blank_frame())
                    if composite_unkeyed_over_bg:
                        unkeyed_fg_layout = compute_speaker_foreground_layout(
                            src_w=spk_src_w,
                            src_h=spk_src_h,
                            seq_w=width,
                            seq_h=height,
                            fg_scale=fg_scale_val,
                            pan_x=fg_pos_x_val,
                            pan_y=fg_pos_y_val,
                            rotation_deg=fg_rot_val,
                        )

            # Stage 2/4: Extract 10Hz speaker face trajectory for smooth counter-panned punch-in zooms
            enable_zoom = bool(getattr(cfg, "enable_auto_zoom", True))
            face_track = (
                extract_face_track_10hz(speaker_video_path, target_width=width, target_height=height)
                if enable_zoom
                else []
            )

            v3_overlays = _build_v3_overlay_patches(tl_spec, width, height, fps)

            inputs = [
                "-f", "rawvideo",
                "-pix_fmt", "bgr24",
                "-s", f"{width}x{height}",
                "-r", str(fps),
                "-i", "pipe:0",
            ]
            next_idx = 1
            primary_idx: Optional[int] = None
            if media_path and media_path.is_file() and _has_audio_stream(media_path):
                inputs += ["-i", str(media_path)]
                primary_idx = next_idx
                next_idx += 1
            sfx_idx: Optional[int] = None
            if sfx_path is not None and sfx_path.is_file():
                inputs += ["-i", str(sfx_path)]
                sfx_idx = next_idx
                next_idx += 1

            extra_inputs, audio_graph, audio_map = build_multitrack_audio_filter(
                primary_media_path=media_path,
                primary_media_input_idx=primary_idx,
                extra_input_start_idx=next_idx,
                total_duration=total_duration_sec,
                seq_fps=fps,
                tl_spec=tl_spec,
                sfx_path=sfx_path,
                sfx_input_idx=sfx_idx,
                sfx_db=sfx_db,
                enable_mastering=getattr(cfg, "enable_audio_mastering", True),
            )
            inputs.extend(extra_inputs)

            video_graph = "[0:v]scale=out_range=tv:out_color_matrix=bt709,format=yuv420p[vout]"
            filter_complex = ";".join([video_graph, *audio_graph])

            output_args = [
                "-map", "[vout]",
                "-map", audio_map,
                "-c:v", "libx264",
                "-preset", X264_PRESET,
                "-crf", str(X264_CRF),
                "-pix_fmt", "yuv420p",
                "-colorspace", "bt709",
                "-color_primaries", "bt709",
                "-color_trc", "bt709",
                "-color_range", "tv",
                "-r", str(fps),
                "-c:a", "aac",
                "-b:a", AUDIO_BITRATE,
                "-shortest",
                "-movflags", "+faststart",
            ]
            stats.intermediate_codec = "rawvideo-bgr24-pipe"
            logger.info(
                "Compositing speaker video + %d caption segments (%d frames @ %dfps) -> %s",
                len(segments),
                total_frames,
                fps,
                output_path.name,
            )

            render_started = time.perf_counter()

            def _write_speaker_frames(stdin_pipe: Any) -> None:
                nonlocal last_unkeyed_bg_bgr
                frames_written = 0
                last_report = 0.0
                src_pos = -1
                last_raw_bgr: Optional[np.ndarray] = None
                try:
                    report(JobState.RENDERING, _RENDER_START, "Compositing speaker video, camera rig & RTL captions")
                    for patch, count in self._iter_overlay_patches(renderer, cues, segments, total_frames, stats):
                        for _ in range(count):
                            if cancel_event is not None and cancel_event.is_set():
                                raise RenderCancelledError("Speaker video render cancelled by request.")
                            t_curr = frames_written / float(fps)

                            # Advance background reader in sync if active, preserving last valid frame on EOF
                            if bg_gap_cap is not None:
                                ok_g, gf = bg_gap_cap.read()
                                if ok_g and gf is not None:
                                    last_unkeyed_bg_bgr = cv2.resize(gf, (width, height), interpolation=cv2.INTER_LINEAR)

                            active_spk = None
                            if tl_speaker_clips and not should_key:
                                for spk in tl_speaker_clips:
                                    if clip_start_sec(spk, fps) <= t_curr < clip_end_sec(spk, fps):
                                        active_spk = spk
                                        break
                                if active_spk is None:
                                    frame_bgr = last_unkeyed_bg_bgr.copy()
                                    if v3_overlays:
                                        for ov_start, ov_end, ov_patch in v3_overlays:
                                            if ov_start <= t_curr <= ov_end:
                                                ov_patch.composite_onto_bgr(frame_bgr)
                                    patch.composite_onto_bgr(frame_bgr)
                                    stdin_pipe.write(frame_bgr.tobytes())
                                    frames_written += 1
                                    continue

                            if active_spk is not None:
                                src_time = max(
                                    0.0,
                                    float(getattr(active_spk, "sourceIn", 0.0))
                                    + (t_curr - clip_start_sec(active_spk, fps)),
                                )
                                target_src_idx = int(src_time * src_fps)
                                if target_src_idx < src_pos:
                                    cap.set(cv2.CAP_PROP_POS_FRAMES, max(0, target_src_idx))
                                    src_pos = target_src_idx - 1
                            else:
                                target_src_idx = int(t_curr * src_fps)

                            while src_pos < target_src_idx:
                                ok, raw = cap.read()
                                if not ok or raw is None:
                                    cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
                                    src_pos = -1
                                    ok, raw = cap.read()
                                    if not ok or raw is None:
                                        break
                                    src_pos = 0
                                    last_raw_bgr = raw
                                    break
                                src_pos += 1
                                last_raw_bgr = raw

                            if last_raw_bgr is None:
                                last_raw_bgr = np.zeros((height, width, 3), dtype=np.uint8)

                            zoom, dx, dy = compute_camera_state(
                                t_curr,
                                cues,
                                face_track,
                                enable_auto_zoom=enable_zoom,
                                width=width,
                                height=height,
                            )
                            if composite_unkeyed_over_bg and unkeyed_fg_layout is not None:
                                spk_even_w = max(2, spk_src_w & ~1)
                                spk_even_h = max(2, spk_src_h & ~1)
                                graded_spk = prepare_speaker_frame_bgr(
                                    last_raw_bgr,
                                    target_width=spk_even_w,
                                    target_height=spk_even_h,
                                    zoom_scale=zoom,
                                    pan_dx=dx * (float(spk_even_w) / float(max(1, width))),
                                    pan_dy=dy * (float(spk_even_h) / float(max(1, height))),
                                    apply_grade=True,
                                )
                                frame_bgr = _composite_speaker_bgr_over_bg(
                                    last_unkeyed_bg_bgr,
                                    graded_spk,
                                    unkeyed_fg_layout,
                                )
                            else:
                                frame_bgr = prepare_speaker_frame_bgr(
                                    last_raw_bgr,
                                    target_width=width,
                                    target_height=height,
                                    zoom_scale=zoom,
                                    pan_dx=dx,
                                    pan_dy=dy,
                                    apply_grade=not should_key,
                                )
                            if v3_overlays:
                                for ov_start, ov_end, ov_patch in v3_overlays:
                                    if ov_start <= t_curr <= ov_end:
                                        ov_patch.composite_onto_bgr(frame_bgr)
                            patch.composite_onto_bgr(frame_bgr)
                            stdin_pipe.write(frame_bgr.tobytes())
                            frames_written += 1

                            now = time.perf_counter()
                            if now - last_report >= 0.25:
                                last_report = now
                                report(
                                    JobState.RENDERING,
                                    _RENDER_START + (0.98 - _RENDER_START) * (frames_written / total_frames),
                                    f"Compositing frame {frames_written}/{total_frames}",
                                )
                finally:
                    cap.release()

            _stream_ffmpeg_pipe(
                inputs=inputs,
                filter_complex=filter_complex,
                output_args=output_args,
                output_path=output_path,
                write_fn=_write_speaker_frames,
                cancel_event=cancel_event,
                error_context="FFmpeg speaker video encode",
            )

            stats.render_seconds = round(time.perf_counter() - render_started, 3)
            stats.mux_seconds = 0.0
            report(JobState.COMPLETED, 1.0, "Render complete")
            return stats
        finally:
            if cap is not None:
                cap.release()
            if bg_gap_cap is not None:
                bg_gap_cap.release()
            if temp_keyed_path is not None:
                temp_keyed_path.unlink(missing_ok=True)
            if temp_bg_video is not None:
                temp_bg_video.unlink(missing_ok=True)
            for p in temp_rgba_cleanup:
                p.unlink(missing_ok=True)
