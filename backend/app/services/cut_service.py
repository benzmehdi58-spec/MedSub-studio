"""Smart silence detection & jump-cut Edit Decision List (EDL) service.

Ported from Pipeline A (`editing engine/app-server/cut_service.py`) and adapted
to use `resolve_ffmpeg_binary()` (without requiring external `ffprobe`).
"""

from __future__ import annotations

import logging
import re
import subprocess
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

from ..config import X264_CRF, X264_PRESET, resolve_ffmpeg_binary
from ..models import EnrichedSubtitleCue, WordTiming

logger = logging.getLogger("medsub.cut")

_SILENCE_START_RE = re.compile(r"silence_start:\s*([0-9.]+)")
_SILENCE_END_RE = re.compile(r"silence_end:\s*([0-9.]+)\s*\|\s*silence_duration:\s*([0-9.]+)")
_DURATION_RE = re.compile(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)")


def probe_media_duration(media_path: Path) -> Optional[float]:
    """Probe media duration in seconds using the bundled FFmpeg binary."""
    try:
        ffmpeg = resolve_ffmpeg_binary()
    except RuntimeError:
        return None
    result = subprocess.run(
        [ffmpeg, "-hide_banner", "-i", str(media_path)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    match = _DURATION_RE.search(result.stderr or "")
    if not match:
        return None
    hours, minutes, seconds = match.groups()
    return int(hours) * 3600 + int(minutes) * 60 + float(seconds)


def has_video_stream(media_path: Path) -> bool:
    """Return True if `media_path` contains a decodable video stream (not just audio/cover art)."""
    try:
        ffmpeg = resolve_ffmpeg_binary()
    except RuntimeError:
        return False
    result = subprocess.run(
        [ffmpeg, "-hide_banner", "-i", str(media_path)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    stderr = result.stderr or ""
    return "Video:" in stderr and "Video: mjpeg" not in stderr.lower() and "attached pic" not in stderr.lower()


def detect_silence(
    media_path: Path,
    noise_db: int = -32,
    min_silence_dur: float = 0.40,
) -> List[Dict[str, float]]:
    """Run FFmpeg `silencedetect` filter to locate dead-air intervals."""
    ffmpeg = resolve_ffmpeg_binary()
    cmd = [
        ffmpeg,
        "-hide_banner",
        "-i",
        str(media_path),
        "-af",
        f"silencedetect=noise={int(noise_db)}dB:d={float(min_silence_dur):.3f}",
        "-f",
        "null",
        "-",
    ]
    result = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )

    silences: List[Dict[str, float]] = []
    current_start: Optional[float] = None
    for line in (result.stderr or "").splitlines():
        if "silence_start:" in line:
            m = _SILENCE_START_RE.search(line)
            if m:
                current_start = float(m.group(1))
        elif "silence_end:" in line and current_start is not None:
            m = _SILENCE_END_RE.search(line)
            if m:
                end = float(m.group(1))
                dur = float(m.group(2))
                silences.append({"start": current_start, "end": end, "duration": dur})
                current_start = None
    return silences


def calculate_active_speech_segments(
    media_path: Path,
    silences: Optional[Sequence[Dict[str, float]]] = None,
    margin: float = 0.12,
    min_segment_dur: float = 0.25,
    noise_db: int = -32,
    min_silence_dur: float = 0.40,
) -> List[Dict[str, float]]:
    """Invert silence intervals into padded active speech segments with timeline mapping.

    Each returned segment dict contains:
        - `start`: source start timestamp (s)
        - `end`: source end timestamp (s)
        - `duration`: segment duration (s)
        - `dst_start`: cumulative start timestamp on the jump-cut output timeline (s)
        - `dst_end`: cumulative end timestamp on the jump-cut output timeline (s)
    """
    total_duration = probe_media_duration(media_path) or 0.0
    if total_duration <= 0.0:
        return []

    if silences is None:
        silences = detect_silence(media_path, noise_db=noise_db, min_silence_dur=min_silence_dur)

    raw_active: List[Dict[str, float]] = []
    curr_pos = 0.0

    for s in silences:
        s_start = max(0.0, float(s["start"]))
        s_end = min(total_duration, float(s["end"]))
        if s_start - curr_pos > min_segment_dur:
            seg_start = max(0.0, curr_pos - margin) if curr_pos > 0 else 0.0
            seg_end = min(total_duration, s_start + margin)
            raw_active.append({"start": round(seg_start, 3), "end": round(seg_end, 3)})
        curr_pos = s_end

    if total_duration - curr_pos > min_segment_dur:
        seg_start = max(0.0, curr_pos - margin) if curr_pos > 0 else 0.0
        raw_active.append({"start": round(seg_start, 3), "end": round(total_duration, 3)})

    if not raw_active:
        return [
            {
                "start": 0.0,
                "end": round(total_duration, 3),
                "duration": round(total_duration, 3),
                "dst_start": 0.0,
                "dst_end": round(total_duration, 3),
            }
        ]

    # Merge overlapping or near-adjacent segments (< 0.08s gap)
    merged: List[Dict[str, float]] = [dict(raw_active[0])]
    for seg in raw_active[1:]:
        prev = merged[-1]
        if seg["start"] <= prev["end"] + 0.08:
            prev["end"] = max(prev["end"], seg["end"])
        else:
            merged.append(dict(seg))

    cursor = 0.0
    for seg in merged:
        dur = round(max(0.05, seg["end"] - seg["start"]), 3)
        seg["duration"] = dur
        seg["dst_start"] = round(cursor, 3)
        seg["dst_end"] = round(cursor + dur, 3)
        cursor += dur

    return merged


def map_source_time_to_edl(t: float, active_segments: Sequence[Dict[str, float]]) -> float:
    """Map a source timestamp `t` (seconds) to the jump-cut EDL timeline."""
    if not active_segments:
        return t
    for seg in active_segments:
        if seg["start"] <= t <= seg["end"]:
            return round(seg["dst_start"] + (t - seg["start"]), 3)
        if t < seg["start"]:
            return round(seg["dst_start"], 3)
    return round(active_segments[-1]["dst_end"], 3)


def remap_cues_to_edl(
    cues: Sequence[EnrichedSubtitleCue],
    active_segments: Sequence[Dict[str, float]],
) -> List[EnrichedSubtitleCue]:
    """Remap subtitle cue & word timestamps onto a jump-cut EDL timeline."""
    if not active_segments or len(active_segments) <= 1 and active_segments[0]["start"] == 0.0:
        return list(cues)

    remapped: List[EnrichedSubtitleCue] = []
    for cue in cues:
        new_start = map_source_time_to_edl(cue.start, active_segments)
        new_end = map_source_time_to_edl(cue.end, active_segments)
        if new_end - new_start < 0.12:
            new_end = round(new_start + max(0.24, (cue.end - cue.start) * 0.8), 3)

        new_words: List[WordTiming] = []
        for w in cue.words:
            ws = map_source_time_to_edl(w.start, active_segments)
            we = map_source_time_to_edl(w.end, active_segments)
            if we <= ws:
                we = round(ws + max(0.08, w.end - w.start), 3)
            new_words.append(w.model_copy(update={"start": ws, "end": we}))

        remapped.append(
            cue.model_copy(
                update={
                    "start": new_start,
                    "end": new_end,
                    "words": new_words,
                }
            )
        )
    return remapped


def render_jump_cut_media(
    input_path: Path,
    output_path: Path,
    active_segments: Sequence[Dict[str, float]],
) -> Tuple[Path, float]:
    """Stitch `active_segments` from `input_path` into `output_path` via FFmpeg filter_complex.

    Works on both audio-only files (`.wav`/`.mp3`) and video+audio files (`.mp4`/`.mov`).
    Returns `(output_path, new_total_duration)`.
    """
    if not active_segments:
        return input_path, probe_media_duration(input_path) or 0.0

    total_src = probe_media_duration(input_path) or 0.0
    total_dst = sum(seg["duration"] for seg in active_segments)
    # If smart cut removes less than 0.25s total, skip re-encoding
    if len(active_segments) == 1 and abs(total_src - total_dst) < 0.25:
        return input_path, total_src

    ffmpeg = resolve_ffmpeg_binary()
    is_video = has_video_stream(input_path)
    n = len(active_segments)
    filter_parts: List[str] = []
    concat_inputs: List[str] = []

    for idx, seg in enumerate(active_segments):
        s = seg["start"]
        e = seg["end"]
        if is_video:
            filter_parts.append(f"[0:v]trim=start={s:.3f}:end={e:.3f},setpts=PTS-STARTPTS[v{idx}]")
            filter_parts.append(f"[0:a]atrim=start={s:.3f}:end={e:.3f},asetpts=PTS-STARTPTS[a{idx}]")
            concat_inputs.append(f"[v{idx}][a{idx}]")
        else:
            filter_parts.append(f"[0:a]atrim=start={s:.3f}:end={e:.3f},asetpts=PTS-STARTPTS[a{idx}]")
            concat_inputs.append(f"[a{idx}]")

    if is_video:
        filter_parts.append(f"{''.join(concat_inputs)}concat=n={n}:v=1:a=1[outv][outa]")
        cmd = [
            ffmpeg,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(input_path),
            "-filter_complex",
            ";".join(filter_parts),
            "-map",
            "[outv]",
            "-map",
            "[outa]",
            "-c:v",
            "libx264",
            "-preset",
            X264_PRESET,
            "-crf",
            str(X264_CRF),
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            str(output_path),
        ]
    else:
        filter_parts.append(f"{''.join(concat_inputs)}concat=n={n}:v=0:a=1[outa]")
        cmd = [
            ffmpeg,
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(input_path),
            "-filter_complex",
            ";".join(filter_parts),
            "-map",
            "[outa]",
            str(output_path),
        ]

    output_path.parent.mkdir(parents=True, exist_ok=True)
    res = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", check=False)
    if res.returncode != 0 or not output_path.is_file():
        logger.warning("Smart cut FFmpeg failed (%s); falling back to uncut media.", (res.stderr or "")[:300])
        return input_path, total_src

    logger.info(
        "Smart cut stitched %d active segments (%.2fs -> %.2fs) into %s",
        n,
        total_src,
        total_dst,
        output_path.name,
    )
    return output_path, round(total_dst, 3)
