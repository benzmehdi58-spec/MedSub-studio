"""Pydantic schemas: RenderConfig, WordTiming, VisualCuePlan, EnrichedSubtitleCue, JobStatus and API models."""

from __future__ import annotations

from datetime import datetime, timezone
from enum import Enum
from typing import Any, Dict, List, Literal, Optional, Tuple

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from .config import DEFAULT_PREVIEW_TEXT, DEFAULT_RENDER_SETTINGS as D
from .utils.color_utils import normalize_hex

TargetLanguage = Literal["darija_mixed", "ar_fusha", "fr", "en"]
EmphasisType = Literal["normal", "pop", "shake_red", "bounce"]
MotionGraphicType = Literal[
    "none",
    "spotlight",
    "stat_badge",
    "mistake_stamp",
    "solution_stamp",
    "step_badge",
    "notification_toast",
    "cta_bio",
    "cta_follow",
    "neon_tape",
]
SfxTriggerType = Literal["none", "whoosh", "pop", "cash", "error", "click"]

_HEX_FIELDS = (
    "box_color_hex",
    "text_color_hex",
    "active_text_color_hex",
    "stroke_color_hex",
    "green_screen_hex",
    "shadow_color_hex",
    "bg_fit_color",
)


def _strip_0x_hex(value: str) -> str:
    s = value.strip()
    if s[:2].lower() == "0x":
        return f"#{s[2:]}"
    return s


def _normalize_optional_key_color(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    s = value.strip()
    if not s or s.lower() == "auto":
        return "auto"
    return normalize_hex(_strip_0x_hex(s))


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


# --------------------------------------------------------------------------- #
# Phase 2 & 3 Subtitle, Word Timing & AI Director Schemas
# --------------------------------------------------------------------------- #
class WordTiming(BaseModel):
    """Exact acoustic word-level timing window (seconds)."""

    model_config = ConfigDict(extra="ignore")

    word: str = Field(..., min_length=1, description="Display word token")
    start: float = Field(..., ge=0.0, description="Word start timestamp in seconds")
    end: float = Field(..., ge=0.0, description="Word end timestamp in seconds")
    confidence: float = Field(1.0, ge=0.0, le=1.0)

    @model_validator(mode="after")
    def _ensure_order(self) -> "WordTiming":
        if self.end < self.start:
            self.end = round(self.start + 0.12, 3)
        return self


class VisualCuePlan(BaseModel):
    """AI Video Director plan attached to a single subtitle cue."""

    model_config = ConfigDict(extra="ignore")

    emphasis_type: EmphasisType = Field(
        "normal",
        description="Kinetic word transition style ('normal' | 'pop' | 'shake_red' | 'bounce')",
    )
    emoji_or_icon: str = Field(
        "",
        description="Contextual Unicode emoji (e.g. '💸', '📱', '🚀', '📉', '🔗') floating above the active word",
    )
    broll_query: str = Field(
        "",
        description="English search query for Pexels vertical stock footage matching the Darija meaning",
    )
    motion_graphic: MotionGraphicType = Field(
        "none",
        description="Upper-canvas overlay card style",
    )
    graphic_text: str = Field(
        "",
        description="Display text inside the motion graphic card (e.g. '0 Orders ❌', 'اللينك في البايو 🔗')",
    )
    graphic_subtext: str = Field(
        "",
        description="Optional secondary label/subtitle inside the motion graphic card",
    )
    motion_start: Optional[float] = Field(None, ge=0.0)
    motion_end: Optional[float] = Field(None, ge=0.0)
    motion_x: Optional[float] = Field(None, ge=5.0, le=95.0)
    motion_y: Optional[float] = Field(None, ge=5.0, le=90.0)
    motion_scale: Optional[float] = Field(None, ge=0.5, le=2.0)
    sfx_trigger: SfxTriggerType = Field(
        "none",
        description="Synchronized sound effect trigger ('none' | 'whoosh' | 'pop' | 'cash' | 'error' | 'click')",
    )
    sfx_start: Optional[float] = Field(None, ge=0.0)
    sfx_end: Optional[float] = Field(None, ge=0.0)
    highlight_color_override: Optional[str] = Field(
        None,
        description="Optional hex override for active word box (e.g. '#FF2A2A' on 'shake_red')",
    )


class EnrichedSubtitleCue(BaseModel):
    """A subtitle cue (strict max 4 words) with word-level timings and AI Director plan."""

    model_config = ConfigDict(extra="ignore")

    index: int = Field(0, ge=0)
    start: float = Field(..., ge=0.0)
    end: float = Field(..., ge=0.0)
    text: str = Field(..., description="Single-line caption text (up to 4 words)")
    words: List[WordTiming] = Field(default_factory=list)
    visual_plan: VisualCuePlan = Field(default_factory=VisualCuePlan)
    broll_clip_path: Optional[str] = Field(None, description="Local path to downloaded Pexels B-Roll clip")
    broll_preview_url: Optional[str] = Field(None, description="Public/relative URL to preview B-Roll clip")

    @model_validator(mode="after")
    def _ensure_cue_consistency(self) -> "EnrichedSubtitleCue":
        raw_lines = [" ".join(line.split()) for line in self.text.replace("\r\n", "\n").replace("\r", "\n").split("\n")]
        self.text = "\n".join(line for line in raw_lines if line)
        if self.end <= self.start:
            self.end = round(self.start + 0.5, 3)

        text_tokens = [w for w in self.text.replace("\n", " ").split(" ") if w]
        if self.words and not text_tokens:
            self.text = " ".join(w.word for w in self.words)
            return self

        if text_tokens:
            if self.words:
                sorted_words = sorted(self.words, key=lambda w: w.start)
                existing_tokens = [w.word for w in sorted_words if w.word]
                if " ".join(" ".join(tok.split()) for tok in existing_tokens) == " ".join(text_tokens):
                    return self
                if len(sorted_words) == len(text_tokens):
                    self.words = [
                        w.model_copy(update={"word": tok})
                        for w, tok in zip(sorted_words, text_tokens)
                    ]
                    return self

            n = max(1, len(text_tokens))
            span = max(0.05, (self.end - self.start) / n)
            cursor = self.start
            built: List[WordTiming] = []
            for i, tok in enumerate(text_tokens):
                w_end = self.end if i == n - 1 else round(cursor + span, 3)
                built.append(WordTiming(word=tok, start=round(cursor, 3), end=w_end))
                cursor = w_end
            self.words = built
        return self


# --------------------------------------------------------------------------- #
# Unified Multitrack Timeline Specification (§4.2-4.3 Contract Parity)
# --------------------------------------------------------------------------- #
class AspectRatioPreset(str, Enum):
    PORTRAIT_9_16 = "9:16"
    LANDSCAPE_16_9 = "16:9"
    SQUARE_1_1 = "1:1"
    CUSTOM = "custom"


class SequenceConfig(BaseModel):
    """Sequence-level geometry and single authoritative FPS (§4.2)."""

    model_config = ConfigDict(extra="ignore")

    id: str = "seq_default"
    name: str = "Main Sequence"
    aspect_ratio: AspectRatioPreset = AspectRatioPreset.PORTRAIT_9_16
    width: int = Field(1080, ge=240, le=4096)
    height: int = Field(1920, ge=240, le=4096)
    fps: int = Field(30, ge=24, le=120)  # Single authoritative sequence FPS
    sample_rate: int = Field(48000, ge=8000, le=192000)
    timecode_drop_frame: bool = False
    total_duration_frames: int = Field(0, ge=0)

    @model_validator(mode="before")
    @classmethod
    def _normalize_camel_case(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            return data
        out = dict(data)
        if "aspectRatio" in out and "aspect_ratio" not in out:
            out["aspect_ratio"] = out["aspectRatio"]
        if "sampleRate" in out and "sample_rate" not in out:
            out["sample_rate"] = out["sampleRate"]
        if "timecodeDropFrame" in out and "timecode_drop_frame" not in out:
            out["timecode_drop_frame"] = out["timecodeDropFrame"]
        if "totalDurationFrames" in out and "total_duration_frames" not in out:
            out["total_duration_frames"] = out["totalDurationFrames"]
        return out


KeyMode = Literal["chroma", "ai"]
MatteQuality = Literal["fast", "balanced", "high"]


class TimelineClipSpec(BaseModel):
    """Base clip contract using sequence-level FPS integer frames (NO per-clip fps)."""

    model_config = ConfigDict(extra="ignore")

    id: str
    track_id: str
    startFrame: int = Field(..., ge=0)
    endFrame: int = Field(..., ge=0)
    sourceIn: float = Field(0.0, ge=0.0)
    sourceOut: float = Field(0.0, ge=0.0)
    enabled: bool = True
    media_path: Optional[str] = None
    key_mode: KeyMode = "chroma"
    matte_cache_key: Optional[str] = None
    matte_path: Optional[str] = None
    ai_edge_refine: float = Field(0.0, ge=-50.0, le=50.0)
    ai_feather: float = Field(0.0, ge=0.0, le=10.0)

    @model_validator(mode="before")
    @classmethod
    def _normalize_clip_aliases(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            return data
        out = dict(data)
        if "keyMode" in out and "key_mode" not in out:
            out["key_mode"] = out["keyMode"]
        if "matteCacheKey" in out and "matte_cache_key" not in out:
            out["matte_cache_key"] = out["matteCacheKey"]
        if "mattePath" in out and "matte_path" not in out:
            out["matte_path"] = out["mattePath"]
        if "aiEdgeRefine" in out and "ai_edge_refine" not in out:
            out["ai_edge_refine"] = out["aiEdgeRefine"]
        if "aiFeather" in out and "ai_feather" not in out:
            out["ai_feather"] = out["aiFeather"]
        return out

    @model_validator(mode="after")
    def _clamp_frame_order(self) -> "TimelineClipSpec":
        if self.endFrame < self.startFrame:
            self.endFrame = self.startFrame
        return self

    def start_seconds(self, seq_fps: int) -> float:
        return clip_start_sec(self, seq_fps)

    def end_seconds(self, seq_fps: int) -> float:
        return clip_end_sec(self, seq_fps)


class TimelineAudioClipSpec(TimelineClipSpec):
    """Audio clip on voice (A1), music (A2), or SFX tracks."""

    volume: float = Field(1.0, ge=0.0, le=300.0)
    fade_in: float = Field(0.0, ge=0.0)
    fade_out: float = Field(0.0, ge=0.0)
    muted: bool = False
    solo: bool = False


class TimelineBackgroundClipSpec(TimelineClipSpec):
    """Background image, video, or studio theme clip on track V2."""

    media_type: Optional[str] = None
    theme_id: str = "room_teal_slats"
    fit_mode: str = "fill"
    fit_color: Optional[str] = None
    scale: float = Field(1.0, ge=0.05, le=10.0)
    pan_x: float = Field(0.0, ge=-200.0, le=200.0)
    pan_y: float = Field(0.0, ge=-200.0, le=200.0)
    offset_x: Optional[float] = Field(None, ge=-200.0, le=200.0)
    offset_y: Optional[float] = Field(None, ge=-200.0, le=200.0)
    rotation: float = Field(0.0, ge=-360.0, le=360.0)
    opacity: float = Field(1.0, ge=0.0, le=100.0)
    blur: float = Field(0.0, ge=0.0, le=100.0)
    dim: float = Field(0.0, ge=-100.0, le=100.0)
    brightness: float = Field(0.0, ge=-100.0, le=100.0)
    contrast: float = Field(0.0, ge=-100.0, le=100.0)
    crop_top: float = Field(0.0, ge=0.0, le=49.0)
    crop_bottom: float = Field(0.0, ge=0.0, le=49.0)
    crop_left: float = Field(0.0, ge=0.0, le=49.0)
    crop_right: float = Field(0.0, ge=0.0, le=49.0)

    @model_validator(mode="after")
    def _sync_offsets_and_color(self) -> "TimelineBackgroundClipSpec":
        if self.offset_x is not None and "pan_x" not in self.model_fields_set:
            self.pan_x = self.offset_x
        else:
            self.offset_x = self.pan_x
        if self.offset_y is not None and "pan_y" not in self.model_fields_set:
            self.pan_y = self.offset_y
        else:
            self.offset_y = self.pan_y
        if isinstance(self.fit_color, str) and self.fit_color.strip():
            try:
                self.fit_color = normalize_hex(_strip_0x_hex(self.fit_color))
            except ValueError:
                pass
        return self


class TimelineOverlayClipSpec(TimelineClipSpec):
    """Graphic / logo / motion overlay clip on track V3."""

    x: float = Field(50.0, ge=-200.0, le=300.0)
    y: float = Field(50.0, ge=-200.0, le=300.0)
    scale: float = Field(1.0, ge=0.01, le=20.0)
    rotation: float = Field(0.0, ge=-360.0, le=360.0)
    opacity: float = Field(1.0, ge=0.0, le=100.0)


def clip_start_sec(clip: TimelineClipSpec, seq_fps: int) -> float:
    """Derive clip start timestamp in seconds from integer startFrame and authoritative sequence fps."""
    return float(clip.startFrame) / float(max(1, int(seq_fps)))


def clip_end_sec(clip: TimelineClipSpec, seq_fps: int) -> float:
    """Derive clip end timestamp in seconds from integer endFrame and authoritative sequence fps."""
    return float(clip.endFrame) / float(max(1, int(seq_fps)))


# ---- Legacy models retained for backward-compatible imports -------------- #
class TimelineSpeakerClip(BaseModel):
    """Legacy speaker clip model (seconds-based)."""

    model_config = ConfigDict(extra="ignore")

    id: str = "spk_1"
    start: float = Field(0.0, ge=0.0)
    end: float = Field(0.0, ge=0.0)
    in_point: float = Field(0.0, ge=0.0)
    volume: float = Field(1.0, ge=0.0, le=300.0)
    muted: bool = False


class TimelineBackgroundClip(BaseModel):
    """Legacy V2 background clip model (seconds-based)."""

    model_config = ConfigDict(extra="ignore")

    id: str = ""
    theme: str = ""
    theme_id: str = ""
    asset_key: Optional[str] = None
    start: float = Field(0.0, ge=0.0)
    end: float = Field(0.0, ge=0.0)
    fit_mode: str = Field("fill")
    scale: float = Field(1.0, ge=0.1, le=400.0)
    pan_x: float = Field(0.0, ge=-100.0, le=100.0)
    pan_y: float = Field(0.0, ge=-100.0, le=100.0)
    rotation: float = Field(0.0, ge=-180.0, le=180.0)
    blur: float = Field(8.0, ge=0.0, le=100.0)
    brightness: float = Field(0.0, ge=-100.0, le=100.0)
    contrast: float = Field(0.0, ge=-100.0, le=100.0)
    dim: float = Field(-8.0, ge=-100.0, le=100.0)


class TimelineOverlayClip(BaseModel):
    """Legacy V3 overlay clip model (seconds-based)."""

    model_config = ConfigDict(extra="ignore")

    id: str = ""
    label: str = ""
    asset_key: str = ""
    asset_path: str = ""
    start: float = Field(0.0, ge=0.0)
    end: float = Field(0.0, ge=0.0)
    x: float = Field(50.0, ge=-100.0, le=200.0)
    y: float = Field(50.0, ge=-100.0, le=200.0)
    scale: float = Field(1.0, ge=0.02, le=400.0)
    opacity: float = Field(1.0, ge=0.0, le=100.0)


class TimelineMusicClip(BaseModel):
    """Legacy A2 music clip model (seconds-based)."""

    model_config = ConfigDict(extra="ignore")

    id: str = ""
    label: str = ""
    asset_key: str = ""
    asset_path: str = ""
    start: float = Field(0.0, ge=0.0)
    end: float = Field(0.0, ge=0.0)
    in_point: float = Field(0.0, ge=0.0)
    volume: float = Field(0.5, ge=0.0, le=300.0)
    fade_in: float = Field(0.0, ge=0.0, le=30.0)
    fade_out: float = Field(0.0, ge=0.0, le=30.0)
    muted: bool = False


def _infer_aspect_ratio(width: int, height: int) -> AspectRatioPreset:
    if width == 1080 and height == 1920:
        return AspectRatioPreset.PORTRAIT_9_16
    if width == 1920 and height == 1080:
        return AspectRatioPreset.LANDSCAPE_16_9
    if width == height:
        return AspectRatioPreset.SQUARE_1_1
    return AspectRatioPreset.CUSTOM


def _as_dict(item: Any) -> Dict[str, Any]:
    if isinstance(item, BaseModel):
        return item.model_dump()
    if isinstance(item, dict):
        return dict(item)
    return {}


class TimelineSpec(BaseModel):
    """Unified multitrack timeline payload (§4.2) with legacy conversion support."""

    model_config = ConfigDict(extra="ignore")

    sequence_config: SequenceConfig = Field(default_factory=SequenceConfig)
    speaker_clips: List[TimelineClipSpec] = Field(default_factory=list)
    background_clips: List[TimelineBackgroundClipSpec] = Field(default_factory=list)
    overlay_clips: List[TimelineOverlayClipSpec] = Field(default_factory=list)
    audio_clips: List[TimelineAudioClipSpec] = Field(default_factory=list)
    cues: List[EnrichedSubtitleCue] = Field(default_factory=list)
    track_visibility: Dict[str, bool] = Field(default_factory=dict)

    # Legacy scalar defaults kept for backward compatibility
    voice_volume: float = Field(100.0, ge=0.0, le=300.0)
    voice_muted: bool = False

    @model_validator(mode="before")
    @classmethod
    def _convert_legacy_timeline_fields(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            return data
        out = dict(data)

        # 1. Build/resolve SequenceConfig
        seq_cfg_raw = out.get("sequence_config")
        if seq_cfg_raw is None:
            w = int(out.get("sequence_width") or 1080)
            h = int(out.get("sequence_height") or 1920)
            raw_fps = int(out.get("fps") or 30)
            fps = max(24, min(120, raw_fps))
            dur_sec = float(out.get("sequence_duration") or 0.0)
            seq_cfg = {
                "width": max(240, min(4096, w)),
                "height": max(240, min(4096, h)),
                "fps": fps,
                "aspect_ratio": _infer_aspect_ratio(w, h).value,
                "total_duration_frames": max(0, int(round(dur_sec * fps))) if dur_sec > 0 else 0,
            }
            if any(k in out for k in ("sequence_width", "sequence_height", "sequence_duration", "fps")):
                out["sequence_config"] = seq_cfg
        elif isinstance(seq_cfg_raw, BaseModel):
            seq_cfg = seq_cfg_raw.model_dump()
        else:
            seq_cfg = dict(seq_cfg_raw)

        seq_fps = max(24, min(120, int(seq_cfg.get("fps") or 30)))

        # 2. Extract track_visibility / track mute / solo from legacy `tracks` array if supplied
        track_vis = dict(out.get("track_visibility") or {})
        legacy_track_state: Dict[str, Dict[str, bool]] = {}
        raw_tracks = out.get("tracks")
        if isinstance(raw_tracks, list):
            for tr in raw_tracks:
                td = _as_dict(tr)
                tid = str(td.get("id") or "").strip()
                if not tid:
                    continue
                if tid not in track_vis and "hidden" in td:
                    track_vis[tid] = not bool(td["hidden"])
                legacy_track_state[tid] = {
                    "muted": bool(td.get("muted", False)),
                    "solo": bool(td.get("solo", False)),
                }
        if track_vis:
            out["track_visibility"] = track_vis

        def _frames_from_item(d: Dict[str, Any]) -> Tuple[int, int]:
            if "startFrame" in d and "endFrame" in d:
                sf = max(0, int(round(float(d["startFrame"]))))
                ef = max(sf, int(round(float(d["endFrame"]))))
                return sf, ef
            st = max(0.0, float(d.get("start", 0.0)))
            en = max(st, float(d.get("end", 0.0)))
            return int(round(st * seq_fps)), int(round(en * seq_fps))

        # 3. Speaker clips (supports legacy `speaker` + `speaker_clips` seconds)
        raw_speakers = list(out.get("speaker_clips") or [])
        if not raw_speakers and out.get("speaker") is not None:
            raw_speakers = [out["speaker"]]
        if raw_speakers:
            converted_spk = []
            for idx, item in enumerate(raw_speakers):
                d = _as_dict(item)
                sf, ef = _frames_from_item(d)
                src_in = max(0.0, float(d.get("sourceIn", d.get("in_point", 0.0))))
                src_out = float(d.get("sourceOut", 0.0))
                if src_out <= 0.0 and ef > sf:
                    src_out = round(src_in + (ef - sf) / float(seq_fps), 6)
                converted_spk.append(
                    {
                        "id": str(d.get("id") or f"spk_{idx + 1}"),
                        "track_id": str(d.get("track_id") or "v1"),
                        "startFrame": sf,
                        "endFrame": ef,
                        "sourceIn": src_in,
                        "sourceOut": max(0.0, src_out),
                        "enabled": bool(d.get("enabled", True)),
                        "media_path": d.get("media_path") or d.get("asset_path") or d.get("asset_key"),
                        "key_mode": str(d.get("key_mode") or d.get("keyMode") or "chroma"),
                        "matte_cache_key": d.get("matte_cache_key") or d.get("matteCacheKey"),
                        "matte_path": d.get("matte_path") or d.get("mattePath"),
                        "ai_edge_refine": float(d.get("ai_edge_refine", d.get("aiEdgeRefine", 0.0))),
                        "ai_feather": float(d.get("ai_feather", d.get("aiFeather", 0.0))),
                    }
                )
            out["speaker_clips"] = converted_spk

        # 4. Background clips (supports legacy `bg_clips` / `bgClips` + `background_clips` seconds)
        raw_bgs = list(out.get("background_clips") or out.get("bg_clips") or out.get("bgClips") or [])
        if raw_bgs:
            converted_bgs = []
            for idx, item in enumerate(raw_bgs):
                d = _as_dict(item)
                sf, ef = _frames_from_item(d)
                src_in = max(0.0, float(d.get("sourceIn", d.get("in_point", 0.0))))
                src_out = float(d.get("sourceOut", 0.0))
                if src_out <= 0.0 and ef > sf:
                    src_out = round(src_in + (ef - sf) / float(seq_fps), 6)
                raw_scale = float(d.get("scale", 1.0))
                if raw_scale > 10.0:
                    raw_scale = raw_scale / 100.0
                pan_x_val = d.get("pan_x", d.get("offset_x", d.get("bg_offset_x", d.get("offsetX", 0.0))))
                pan_y_val = d.get("pan_y", d.get("offset_y", d.get("bg_offset_y", d.get("offsetY", 0.0))))
                converted_bgs.append(
                    {
                        "id": str(d.get("id") or f"bg_{idx + 1}"),
                        "track_id": str(d.get("track_id") or "v2"),
                        "startFrame": sf,
                        "endFrame": ef,
                        "sourceIn": src_in,
                        "sourceOut": max(0.0, src_out),
                        "enabled": bool(d.get("enabled", True)),
                        "media_path": (
                            d.get("media_path")
                            or d.get("asset_path")
                            or d.get("asset_key")
                            or d.get("assetUrl")
                            or d.get("url")
                        ),
                        "media_type": d.get("media_type") or d.get("mediaType"),
                        "theme_id": str(d.get("theme_id") or d.get("themeId") or d.get("theme") or "room_teal_slats"),
                        "fit_mode": str(d.get("fit_mode") or d.get("fitMode") or "fill"),
                        "fit_color": d.get("fit_color") or d.get("fitColor"),
                        "scale": max(0.05, min(10.0, raw_scale)),
                        "pan_x": float(pan_x_val if pan_x_val is not None else 0.0),
                        "pan_y": float(pan_y_val if pan_y_val is not None else 0.0),
                        "rotation": float(d.get("rotation", 0.0)),
                        "opacity": float(d.get("opacity", 1.0)),
                        "blur": float(d.get("blur", 0.0)),
                        "dim": float(d.get("dim", 0.0)),
                        "brightness": float(d.get("brightness", 0.0)),
                        "contrast": float(d.get("contrast", 0.0)),
                        "crop_top": float(d.get("crop_top", 0.0)),
                        "crop_bottom": float(d.get("crop_bottom", 0.0)),
                        "crop_left": float(d.get("crop_left", 0.0)),
                        "crop_right": float(d.get("crop_right", 0.0)),
                    }
                )
            out["background_clips"] = converted_bgs

        # 5. Overlay clips (supports legacy `overlays` + `overlay_clips` seconds)
        raw_ovs = list(out.get("overlay_clips") or out.get("overlays") or [])
        if raw_ovs:
            converted_ovs = []
            for idx, item in enumerate(raw_ovs):
                d = _as_dict(item)
                sf, ef = _frames_from_item(d)
                src_in = max(0.0, float(d.get("sourceIn", d.get("in_point", 0.0))))
                src_out = float(d.get("sourceOut", 0.0))
                if src_out <= 0.0 and ef > sf:
                    src_out = round(src_in + (ef - sf) / float(seq_fps), 6)
                raw_scale = float(d.get("scale", 1.0))
                if raw_scale > 20.0:
                    raw_scale = raw_scale / 100.0
                converted_ovs.append(
                    {
                        "id": str(d.get("id") or f"ov_{idx + 1}"),
                        "track_id": str(d.get("track_id") or "v3"),
                        "startFrame": sf,
                        "endFrame": ef,
                        "sourceIn": src_in,
                        "sourceOut": max(0.0, src_out),
                        "enabled": bool(d.get("enabled", True)),
                        "media_path": d.get("media_path") or d.get("asset_path") or d.get("asset_key"),
                        "x": float(d.get("x", 50.0)),
                        "y": float(d.get("y", 50.0)),
                        "scale": max(0.01, min(20.0, raw_scale)),
                        "rotation": float(d.get("rotation", 0.0)),
                        "opacity": float(d.get("opacity", 1.0)),
                    }
                )
            out["overlay_clips"] = converted_ovs

        # 6. Audio clips (supports `audio_clips` + legacy `music_clips` / `music`)
        raw_audio = list(out.get("audio_clips") or [])
        raw_music = list(out.get("music_clips") or out.get("music") or [])
        if not raw_audio and raw_music:
            converted_audio = []
            for idx, item in enumerate(raw_music):
                d = _as_dict(item)
                sf, ef = _frames_from_item(d)
                src_in = max(0.0, float(d.get("sourceIn", d.get("in_point", 0.0))))
                src_out = float(d.get("sourceOut", 0.0))
                if src_out <= 0.0 and ef > sf:
                    src_out = round(src_in + (ef - sf) / float(seq_fps), 6)
                raw_vol = float(d.get("volume", 0.5))
                vol = (raw_vol / 100.0) if raw_vol > 3.0 else raw_vol
                tid = str(d.get("track_id") or "a2")
                tr_state = legacy_track_state.get(tid, {})
                converted_audio.append(
                    {
                        "id": str(d.get("id") or f"aud_{idx + 1}"),
                        "track_id": tid,
                        "startFrame": sf,
                        "endFrame": ef,
                        "sourceIn": src_in,
                        "sourceOut": max(0.0, src_out),
                        "enabled": bool(d.get("enabled", True)),
                        "media_path": d.get("media_path") or d.get("asset_path") or d.get("asset_key"),
                        "volume": max(0.0, vol),
                        "fade_in": max(0.0, float(d.get("fade_in", 0.0))),
                        "fade_out": max(0.0, float(d.get("fade_out", 0.0))),
                        "muted": bool(d.get("muted", tr_state.get("muted", False))),
                        "solo": bool(d.get("solo", tr_state.get("solo", False))),
                    }
                )
            out["audio_clips"] = converted_audio
        elif raw_audio:
            converted_audio = []
            for idx, item in enumerate(raw_audio):
                d = _as_dict(item)
                sf, ef = _frames_from_item(d)
                tid = str(d.get("track_id") or "a1")
                tr_state = legacy_track_state.get(tid, {})
                converted_audio.append(
                    {
                        "id": str(d.get("id") or f"aud_{idx + 1}"),
                        "track_id": tid,
                        "startFrame": sf,
                        "endFrame": ef,
                        "sourceIn": max(0.0, float(d.get("sourceIn", 0.0))),
                        "sourceOut": max(0.0, float(d.get("sourceOut", 0.0))),
                        "enabled": bool(d.get("enabled", True)),
                        "media_path": d.get("media_path") or d.get("asset_path") or d.get("asset_key"),
                        "volume": max(0.0, float(d.get("volume", 1.0))),
                        "fade_in": max(0.0, float(d.get("fade_in", 0.0))),
                        "fade_out": max(0.0, float(d.get("fade_out", 0.0))),
                        "muted": bool(d.get("muted", tr_state.get("muted", False))),
                        "solo": bool(d.get("solo", tr_state.get("solo", False))),
                    }
                )
            out["audio_clips"] = converted_audio

        return out

    @property
    def seq_fps(self) -> int:
        return max(1, int(self.sequence_config.fps))

    @property
    def bg_clips(self) -> List[TimelineBackgroundClipSpec]:
        return self.background_clips

    @property
    def overlays(self) -> List[TimelineOverlayClipSpec]:
        return self.overlay_clips

    @property
    def music_clips(self) -> List[TimelineAudioClipSpec]:
        return [c for c in self.audio_clips if not c.track_id.lower().startswith(("a1", "voice"))]

    @property
    def music(self) -> List[TimelineAudioClipSpec]:
        return self.music_clips


# --------------------------------------------------------------------------- #
# Render Configuration
# --------------------------------------------------------------------------- #
class RenderConfig(BaseModel):
    """Full styling + AI Director + output configuration for a render or preview."""

    model_config = ConfigDict(extra="ignore")

    # ---- Colors ---------------------------------------------------------- #
    box_color_hex: str = Field(D["box_color_hex"], description="Active-word highlight box color")
    text_color_hex: str = Field(D["text_color_hex"], description="Inactive word fill color")
    active_text_color_hex: str = Field(D["active_text_color_hex"], description="Active word fill color")
    stroke_color_hex: str = Field(D["stroke_color_hex"], description="Text outline color")
    green_screen_hex: str = Field(D["green_screen_hex"], description="Chroma-key background color (or 'transparent')")
    transparent_bg: bool = Field(
        D["transparent_bg"],
        description="When True, renders a transparent RGBA video (.mov) with no background",
    )

    # ---- Typography ------------------------------------------------------ #
    font_choice: str = Field(
        D["font_choice"],
        description="Preset key (Cairo-Bold, Tajawal-Bold, Almarai-ExtraBold, Changa-Bold) "
        "or the filename / stem of an uploaded custom font.",
    )
    font_size: int = Field(D["font_size"], ge=8, le=500)
    stroke_width: int = Field(D["stroke_width"], ge=0, le=60)

    # ---- Highlight box --------------------------------------------------- #
    box_radius: int = Field(D["box_radius"], ge=0, le=500)
    box_padding_x: int = Field(D["box_padding_x"], ge=0, le=300)
    box_padding_y: int = Field(D["box_padding_y"], ge=0, le=300)

    # ---- Placement / output --------------------------------------------- #
    y_position: int = Field(D["y_position"], ge=0, le=8000, description="Vertical center of the caption block")
    fps: int = Field(D["fps"], ge=1, le=240)
    width: int = Field(D["width"], ge=64, le=7680)
    height: int = Field(D["height"], ge=64, le=7680)

    # ---- Extended styling ----------------------------------------------- #
    shadow_enabled: bool = Field(D["shadow_enabled"])
    shadow_color_hex: str = Field(D["shadow_color_hex"])
    shadow_offset_x: int = Field(D["shadow_offset_x"], ge=-100, le=100)
    shadow_offset_y: int = Field(D["shadow_offset_y"], ge=-100, le=100)
    shadow_blur: int = Field(D["shadow_blur"], ge=0, le=60)
    shadow_opacity: float = Field(D["shadow_opacity"], ge=0.0, le=1.0)
    word_spacing: int = Field(D["word_spacing"], ge=-100, le=400, description="Extra px between words")
    line_spacing: int = Field(D["line_spacing"], ge=0, le=500, description="Extra px between wrapped lines")
    horizontal_margin: int = Field(D["horizontal_margin"], ge=0, le=2000, description="Safe margin left/right; lines wrap beyond it")

    # ---- Timing & Caption Layout ----------------------------------------- #
    min_word_duration: float = Field(D["min_word_duration"], ge=0.0, le=5.0, description="Seconds; floor per word")
    words_per_line: int = Field(
        int(D.get("words_per_line", 4)),  # type: ignore[arg-type]
        ge=1,
        le=8,
        description="Maximum words per line (1 to 6)",
    )
    max_lines: int = Field(
        int(D.get("max_lines", 1)),  # type: ignore[arg-type]
        ge=1,
        le=3,
        description="Maximum lines per subtitle cue (1 or 2)",
    )

    # ---- Phase 2 + Phase 3 AI Toggles ------------------------------------ #
    target_language: TargetLanguage = Field(
        D["target_language"],  # type: ignore[arg-type]
        description="Target language for auto-transcription / translation",
    )
    enable_kinetic_text: bool = Field(
        D["enable_kinetic_text"],  # type: ignore[arg-type]
        description="Enable 8-frame overshoot spring / bounce / shake_red kinetic word animations",
    )
    enable_emojis: bool = Field(
        D["enable_emojis"],  # type: ignore[arg-type]
        description="Render contextual floating 3D emoji above active word",
    )
    enable_motion_graphics: bool = Field(
        D["enable_motion_graphics"],  # type: ignore[arg-type]
        description="Render upper-canvas motion graphic cards (stat_badge, cta_bio, cta_follow)",
    )
    enable_sfx: bool = Field(
        D["enable_sfx"],  # type: ignore[arg-type]
        description="Generate and mix synchronized SFX track into final video",
    )
    enable_broll: bool = Field(
        D["enable_broll"],  # type: ignore[arg-type]
        description="Fetch Pexels B-Roll clips and composite or bundle as a .zip",
    )
    sfx_volume_db: float = Field(
        D["sfx_volume_db"],  # type: ignore[arg-type]
        ge=-40.0,
        le=6.0,
        description="SFX mix level in dB relative to voiceover (default -12dB)",
    )
    # ---- Phase 4 Unified Speaker Compositor, Chroma Key & Camera Rig ----- #
    enable_smart_cut: bool = Field(
        bool(D.get("enable_smart_cut", False)),
        description="Automatically detect and cut dead-air silence intervals using FFmpeg silencedetect",
    )
    enable_speaker_video: bool = Field(
        bool(D.get("enable_speaker_video", True)),
        description="When input media has a video stream, composite over speaker footage instead of solid green",
    )
    enable_chroma_key: bool = Field(
        bool(D.get("enable_chroma_key", False)),
        description="Key out green/blue screen on speaker video with despill and edge cleanup over studio_theme",
    )
    enable_auto_zoom: bool = Field(
        bool(D.get("enable_auto_zoom", True)),
        description="Apply 10Hz face-tracked counter-panning and dynamic punch-in zooms on speaker video",
    )
    studio_theme: str = Field(
        str(D.get("studio_theme", "room_teal_slats")),
        description="Studio background theme or room preset (room_teal_slats, room_navy_lounge, room_warm_office, room_cyber_neon, file:<filename>, obsidian_grid, etc.)",
    )
    bg_path: Optional[str] = Field(
        None,
        description="Optional direct background file path or /api/backgrounds/file/<name> asset URL",
    )
    bg_blur: float = Field(
        float(D.get("bg_blur", 8.0)),  # type: ignore[arg-type]
        ge=0.0,
        le=50.0,
        description="Optical Gaussian blur radius on background room (0 = sharp, 8-14 = f/1.4 bokeh, 50 = heavy blur)",
    )
    bg_dim: float = Field(
        float(D.get("bg_dim", -8.0)),  # type: ignore[arg-type]
        ge=-80.0,
        le=40.0,
        description="Background dimming / exposure percentage (-80% darker to +40% brighter)",
    )
    bg_warmth: float = Field(
        float(D.get("bg_warmth", 0.0)),  # type: ignore[arg-type]
        ge=-50.0,
        le=50.0,
        description="Color temperature shift (-50 cool blue/teal to +50 warm tungsten)",
    )
    bg_scale: float = Field(
        float(D.get("bg_scale", 1.0)),  # type: ignore[arg-type]
        ge=0.4,
        le=2.5,
        description="Background room scale factor (0.4x to 2.5x)",
    )
    bg_pan_x: float = Field(
        float(D.get("bg_pan_x", 0.0)),  # type: ignore[arg-type]
        ge=-200.0,
        le=200.0,
        description="Background horizontal pan offset (-200% to +200%)",
    )
    bg_pan_y: float = Field(
        float(D.get("bg_pan_y", 0.0)),  # type: ignore[arg-type]
        ge=-200.0,
        le=200.0,
        description="Background vertical pan offset (-200% to +200%)",
    )
    bg_offset_x: Optional[float] = Field(
        None,
        ge=-200.0,
        le=200.0,
        description="Alias for bg_pan_x (% of canvas width)",
    )
    bg_offset_y: Optional[float] = Field(
        None,
        ge=-200.0,
        le=200.0,
        description="Alias for bg_pan_y (% of canvas height)",
    )
    bg_rotation: float = Field(0.0, ge=-45.0, le=45.0, description="Background rotation in degrees (-45 to +45)")
    bg_fit_mode: str = Field("fill", description="Background fit mode: 'fill' (cover+crop), 'fit' (contain), 'fit_blur' (contain over blurred copy) or 'stretch'")
    bg_fit_color: str = Field("#000000", description="Letterbox color used by 'fit' mode")
    bg_crop_top: float = Field(0.0, ge=0.0, le=45.0, description="Crop % removed from the top of the source image")
    bg_crop_bottom: float = Field(0.0, ge=0.0, le=45.0)
    bg_crop_left: float = Field(0.0, ge=0.0, le=45.0)
    bg_crop_right: float = Field(0.0, ge=0.0, le=45.0)
    bg_depth_blur: float = Field(0.0, ge=0.0, le=50.0, description="Progressive background depth blur (0 to 50)")
    bg_brightness: float = Field(0.0, ge=-50.0, le=50.0, description="Background brightness (-50 to +50)")
    bg_contrast: float = Field(0.0, ge=-50.0, le=50.0, description="Background contrast (-50 to +50)")
    bg_saturation: float = Field(0.0, ge=-50.0, le=50.0, description="Background saturation (-50 to +50)")
    bg_tint: float = Field(0.0, ge=-50.0, le=50.0, description="Background green-magenta tint (-50 to +50)")
    bg_highlights: float = Field(0.0, ge=-50.0, le=50.0, description="Background highlights (-50 to +50)")
    bg_shadows: float = Field(0.0, ge=-50.0, le=50.0, description="Background shadows (-50 to +50)")
    bg_vignette: float = Field(15.0, ge=0.0, le=100.0, description="Background vignette intensity (0 to 100)")
    bg_color_grading: str = Field("none", description="Background color grading preset")
    bg_cinematic_lighting: float = Field(0.0, ge=0.0, le=100.0, description="Background volumetric lighting (0 to 100)")
    bg_film_grain: float = Field(0.0, ge=0.0, le=40.0, description="Subtle 35mm film grain (0 to 40)")
    # ---- Phase 2 Green Screen Extraction Refinement ---------------------- #
    chroma_key_color: str = Field("auto", description="'auto' or hex color like '#00FF00' or '0x00FF00'")
    key_color: Optional[str] = Field(None, description="Alias for chroma_key_color")
    chroma_similarity: float = Field(0.16, ge=0.01, le=0.50, description="Chroma key tolerance/similarity")
    chroma_blend: float = Field(0.05, ge=0.0, le=0.30, description="Chroma key edge softness/blend")
    chroma_spill: float = Field(0.85, ge=0.0, le=1.0, description="Green/blue spill suppression strength")
    chroma_choke: float = Field(18.0, ge=0.0, le=60.0, description="Matte fringe choke")
    chroma_blur: float = Field(0.6, ge=0.1, le=4.0, description="Sub-pixel edge feather blur")
    chroma_denoise: float = Field(0.0, ge=0.0, le=5.0, description="Foreground subject noise reduction")
    foreground_cache_id: Optional[str] = Field(None, description="Cached extracted transparent foreground ID")
    # ---- Phase 4 AI Scene Matching & Foreground Relighting --------------- #
    fg_brightness: float = Field(0.0, ge=-50.0, le=50.0, description="Foreground subject brightness")
    fg_contrast: float = Field(0.0, ge=-50.0, le=50.0, description="Foreground subject contrast")
    fg_exposure: float = Field(0.0, ge=-50.0, le=50.0, description="Foreground subject exposure")
    fg_saturation: float = Field(0.0, ge=-50.0, le=50.0, description="Foreground subject saturation")
    fg_temperature: float = Field(0.0, ge=-50.0, le=50.0, description="Foreground subject color temperature")
    fg_tint: float = Field(0.0, ge=-50.0, le=50.0, description="Foreground subject tint")
    fg_highlights: float = Field(0.0, ge=-50.0, le=50.0, description="Foreground subject highlights")
    fg_shadows: float = Field(0.0, ge=-50.0, le=50.0, description="Foreground subject shadows")
    fg_light_wrap: float = Field(0.0, ge=0.0, le=100.0, description="Ambient background light wrap on subject edges")
    fg_rim_light: float = Field(0.0, ge=0.0, le=100.0, description="Subject rim lighting intensity")
    fg_depth_contrast: float = Field(0.0, ge=0.0, le=50.0, description="Subject 3D depth contrast")
    fg_shadow_opacity: float = Field(35.0, ge=0.0, le=100.0, description="Ambient drop shadow opacity")
    fg_shadow_blur: float = Field(18.0, ge=0.0, le=50.0, description="Ambient drop shadow softness")
    # ---- Advanced Scene Match: color, subject integration & environment ----- #
    fg_vibrance: float = Field(0.0, ge=-50.0, le=50.0, description="Subject vibrance (protects already-saturated tones)")
    fg_skin_preserve: float = Field(0.0, ge=0.0, le=100.0, description="Protect skin tones from color grading (0-100)")
    fg_skin_hex: str = Field("", description="Measured skin tone (hex) used by skin preservation")
    fg_highlight_color: str = Field("", description="Highlight split-tone color (hex) or empty")
    fg_shadow_color: str = Field("", description="Shadow split-tone color (hex) or empty")
    fg_split_tone: float = Field(0.0, ge=0.0, le=100.0, description="Split-tone strength")
    fg_scale: float = Field(1.0, ge=0.2, le=3.0, description="Subject scale about bottom-center")
    fg_pos_x: float = Field(0.0, ge=-100.0, le=100.0, description="Subject horizontal offset (% of canvas width)")
    fg_pos_y: float = Field(0.0, ge=-100.0, le=100.0, description="Subject vertical offset (% of canvas height)")
    fg_rotation: float = Field(0.0, ge=-45.0, le=45.0, description="Subject rotation in degrees")
    fg_shadow_angle: float = Field(90.0, ge=0.0, le=360.0, description="Shadow direction in degrees (90 = straight down)")
    fg_shadow_distance: float = Field(14.0, ge=0.0, le=200.0, description="Shadow offset distance in px at 1080 width")
    fg_ambient_hex: str = Field("", description="Ambient light color (hex) used by wrap / spill / atmosphere")
    fg_ambient_intensity: float = Field(0.0, ge=0.0, le=100.0, description="Overall ambient color tint on subject")
    fg_light_spill: float = Field(0.0, ge=0.0, le=100.0, description="Wide background light spill on subject edges")
    fg_atmosphere: float = Field(0.0, ge=0.0, le=100.0, description="Atmospheric haze integration (lifts blacks toward ambient)")
    # ---- Multitrack timeline (actual clip data) ---------------------------- #
    timeline: Optional[TimelineSpec] = Field(None, description="Unified multitrack timeline driving the composition")
    timeline_spec: Optional[TimelineSpec] = Field(None, description="Alias for unified multitrack timeline")
    enable_speaker_shadow: bool = Field(
        bool(D.get("enable_speaker_shadow", True)),
        description="Render soft ambient speaker drop shadow behind keyed speaker over room background",
    )
    enable_audio_mastering: bool = Field(
        bool(D.get("enable_audio_mastering", True)),
        description="Apply 70Hz highpass, vocal compressor, and EBU R128 -14 LUFS loudness normalization",
    )

    @model_validator(mode="before")
    @classmethod
    def _coerce_render_aliases(cls, data: Any) -> Any:
        if not isinstance(data, dict):
            return data
        out = dict(data)
        if "bg_pan_x" not in out:
            ox = out.get("bg_offset_x", out.get("bgOffsetX"))
            if ox is not None:
                out["bg_pan_x"] = ox
        if "bg_pan_y" not in out:
            oy = out.get("bg_offset_y", out.get("bgOffsetY"))
            if oy is not None:
                out["bg_pan_y"] = oy
        if "chroma_key_color" not in out and out.get("key_color") is not None:
            out["chroma_key_color"] = out["key_color"]
        if out.get("timeline") is None and out.get("timeline_spec") is not None:
            out["timeline"] = out["timeline_spec"]
        if out.get("timeline") is None:
            top_bgs = out.get("background_clips") or out.get("bgClips") or out.get("bg_clips")
            if top_bgs:
                out["timeline"] = {"background_clips": top_bgs}
        return out

    @field_validator(*_HEX_FIELDS)
    @classmethod
    def _validate_hex(cls, value: str, info) -> str:
        if info.field_name == "green_screen_hex" and isinstance(value, str) and value.strip().lower() == "transparent":
            return "transparent"
        return normalize_hex(_strip_0x_hex(value))

    @field_validator("chroma_key_color", "key_color")
    @classmethod
    def _validate_key_color(cls, value: Optional[str]) -> Optional[str]:
        return _normalize_optional_key_color(value)

    @field_validator("font_choice")
    @classmethod
    def _validate_font_choice(cls, value: str) -> str:
        value = (value or "").strip()
        if not value:
            raise ValueError("font_choice must not be empty")
        if any(sep in value for sep in ("/", "\\", "..")):
            raise ValueError("font_choice must be a preset key or a bare font filename")
        return value

    @model_validator(mode="after")
    def _validate_geometry(self) -> "RenderConfig":
        if self.bg_offset_x is not None and "bg_pan_x" not in self.model_fields_set:
            self.bg_pan_x = self.bg_offset_x
        else:
            self.bg_offset_x = self.bg_pan_x
        if self.bg_offset_y is not None and "bg_pan_y" not in self.model_fields_set:
            self.bg_pan_y = self.bg_offset_y
        else:
            self.bg_offset_y = self.bg_pan_y
        if self.key_color is not None and "chroma_key_color" not in self.model_fields_set:
            self.chroma_key_color = self.key_color
        else:
            self.key_color = self.chroma_key_color
        if self.timeline is None and self.timeline_spec is not None:
            self.timeline = self.timeline_spec
        if self.green_screen_hex == "transparent":
            self.transparent_bg = True
            self.green_screen_hex = "#00FF00"
        if self.timeline is not None:
            seq = self.timeline.sequence_config
            if "sequence_config" in self.timeline.model_fields_set:
                if "width" not in self.model_fields_set:
                    self.width = max(64, int(seq.width) & ~1)
                if "height" not in self.model_fields_set:
                    self.height = max(64, int(seq.height) & ~1)
                if "fps" not in self.model_fields_set:
                    self.fps = int(seq.fps)
                if "y_position" not in self.model_fields_set:
                    self.y_position = min(self.height, max(0, int(round(self.height * 0.5))))
                elif self.y_position > self.height:
                    self.y_position = self.height
                if self.horizontal_margin * 2 >= self.width:
                    self.horizontal_margin = max(0, self.width // 2 - 16)
            else:
                # Propagate explicit RenderConfig dimensions to defaulted sequence_config
                if "width" in self.model_fields_set:
                    seq.width = max(240, min(4096, self.width))
                if "height" in self.model_fields_set:
                    seq.height = max(240, min(4096, self.height))
                if "fps" not in self.model_fields_set and (
                    self.timeline.speaker_clips
                    or self.timeline.background_clips
                    or self.timeline.overlay_clips
                    or self.timeline.audio_clips
                ):
                    self.fps = int(seq.fps)
        if self.width % 2 or self.height % 2:
            raise ValueError("width and height must be even numbers (required by yuv420p H.264)")
        if "y_position" not in self.model_fields_set and self.height != 1920:
            self.y_position = min(self.height, max(0, int(round(self.y_position * self.height / 1920.0))))
        if "horizontal_margin" not in self.model_fields_set and self.horizontal_margin * 2 >= self.width:
            self.horizontal_margin = max(0, self.width // 12)
        if self.y_position > self.height:
            raise ValueError("y_position must lie inside the canvas height")
        if self.horizontal_margin * 2 >= self.width:
            raise ValueError("horizontal_margin is too large for the canvas width")
        return self

    @property
    def max_line_width(self) -> int:
        return self.width - 2 * self.horizontal_margin


# --------------------------------------------------------------------------- #
# Preview Request / Response
# --------------------------------------------------------------------------- #
class PreviewRequest(BaseModel):
    """Body for POST /api/preview-frame."""

    config: RenderConfig = Field(default_factory=RenderConfig)
    sequence_config: Optional[SequenceConfig] = Field(
        None,
        description="Optional sequence dimensions/FPS override for multi-aspect preview parity",
    )
    timeline: Optional[TimelineSpec] = Field(
        None,
        description="Optional multitrack timeline spec for background/layout preview at time_sec",
    )
    time_sec: float = Field(0.0, ge=0.0, description="Timeline timestamp in seconds for preview frame evaluation")
    text: str = Field(DEFAULT_PREVIEW_TEXT, max_length=2000, description="Caption text; '\\n' forces a line break")
    active_word_index: int = Field(0, ge=-1, description="Logical (reading-order) word index; -1 = no highlight")
    visual_plan: Optional[VisualCuePlan] = Field(
        None,
        description="Optional AI Director visual plan (emoji, emphasis, motion graphic) to preview",
    )
    anim_frame: int = Field(
        8,
        ge=0,
        le=60,
        description="Animation frame index within active word (0..7 = kinetic entrance, >=8 = settled)",
    )
    response_format: Literal["png", "base64"] = "png"
    preview_scale: float = Field(1.0, gt=0.05, le=1.0, description="Downscale factor for faster UI previews")


class PreviewBase64Response(BaseModel):
    image_base64: str
    mime_type: str = "image/png"
    width: int
    height: int
    word_count: int
    active_word_index: int
    render_ms: float
    words: List["WordBoxInfo"]


class WordBoxInfo(BaseModel):
    index: int
    text: str
    line: int
    x1: int
    y1: int
    x2: int
    y2: int


# --------------------------------------------------------------------------- #
# Phase 2 & 3 API Request / Response Models
# --------------------------------------------------------------------------- #
class TranscribeAndDirectResponse(BaseModel):
    """Response for POST /api/transcribe-and-direct."""

    target_language: TargetLanguage
    audio_duration: float
    cues: List[EnrichedSubtitleCue]
    visual_plan: List[VisualCuePlan]
    srt_content: str
    engine_used: str


class TranslateCuesRequest(BaseModel):
    """Request body for POST /api/translate-cues."""

    cues: List[EnrichedSubtitleCue]
    target_language: TargetLanguage
    words_per_line: int = Field(4, ge=1, le=8, description="Maximum words per line (1 to 6)")
    max_lines: int = Field(1, ge=1, le=3, description="Maximum lines per subtitle cue (1 or 2)")
    direct_visuals: bool = Field(
        True,
        description="When True, re-runs or preserves AI Director visual plan for translated cues",
    )


class TranslateCuesResponse(BaseModel):
    """Response for POST /api/translate-cues."""

    target_language: TargetLanguage
    cues: List[EnrichedSubtitleCue]
    srt_content: str


class FetchBrollRequest(BaseModel):
    """Request body for POST /api/fetch-broll."""

    job_id: Optional[str] = None
    cues: List[EnrichedSubtitleCue]
    create_zip: bool = True


class BrollClipInfo(BaseModel):
    cue_index: int
    query: str
    start: float
    end: float
    filename: str
    local_path: str
    preview_url: str
    pexels_video_id: Optional[int] = None
    provider_video_id: Optional[str] = None
    duration: float = 0.0
    source: Literal[
        "unsplash",
        "pixabay",
        "pexels",
        "coverr",
        "wikimedia",
        "openverse",
        "internet_archive",
        "procedural_fallback",
    ] = "unsplash"


class FetchBrollResponse(BaseModel):
    """Response for POST /api/fetch-broll."""

    job_id: str
    clips: List[BrollClipInfo]
    zip_download_url: Optional[str] = None
    cues: List[EnrichedSubtitleCue]


# --------------------------------------------------------------------------- #
# Job & Font Models
# --------------------------------------------------------------------------- #
class JobState(str, Enum):
    QUEUED = "queued"
    TRANSCRIBING = "transcribing"
    DIRECTING = "directing"
    PARSING = "parsing"
    RENDERING = "rendering"
    MUXING = "muxing"
    COMPLETED = "completed"
    FAILED = "failed"


class RenderStats(BaseModel):
    audio_duration: float = 0.0
    total_frames: int = 0
    unique_states: int = 0
    cue_count: int = 0
    word_count: int = 0
    intermediate_codec: str = ""
    render_seconds: float = 0.0
    mux_seconds: float = 0.0
    sfx_triggers_placed: int = 0
    broll_clips_used: int = 0


class MatteRequest(BaseModel):
    """Request payload for starting/looking up an RVM AI alpha-matte extraction job."""

    model_config = ConfigDict(extra="ignore")

    media_path: str
    quality: MatteQuality = "balanced"
    force: bool = False
    sync: bool = False


class JobStatus(BaseModel):
    job_id: str
    job_type: Literal["render", "matte"] = "render"
    state: JobState = JobState.QUEUED
    progress: float = Field(0.0, ge=0.0, le=1.0)
    message: str = ""
    created_at: datetime = Field(default_factory=utcnow)
    updated_at: datetime = Field(default_factory=utcnow)
    finished_at: Optional[datetime] = None
    output_filename: Optional[str] = None
    download_url: Optional[str] = None
    sfx_download_url: Optional[str] = None
    srt_download_url: Optional[str] = None
    broll_zip_url: Optional[str] = None
    cues: Optional[List[EnrichedSubtitleCue]] = None
    cache_key: Optional[str] = None
    matte_url: Optional[str] = None
    cached: Optional[bool] = None
    meta: Optional[Dict[str, Any]] = None
    error: Optional[str] = None
    stats: Optional[RenderStats] = None
    config: RenderConfig = Field(default_factory=RenderConfig)


class FontInfo(BaseModel):
    key: str
    display_name: str
    kind: Literal["preset", "custom"]
    available: bool
    filename: Optional[str] = None


class FontListResponse(BaseModel):
    default: str
    presets: List[FontInfo]
    custom: List[FontInfo]


PreviewBase64Response.model_rebuild()
