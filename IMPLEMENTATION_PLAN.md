# MASTER IMPLEMENTATION PLAN (FINAL CORRECTIVE REVISION)
## Professional Multitrack Video Editing Environment (Adobe Premiere Pro Inspired)
**Application Target**: MedSub Studio (`MedSub-studio`)  
**Lead Architect & Orchestrator**: Agent 0  
**Contributing Engineering Agents**:
- Agent 1: Architecture & Sequence Rendering Engineer (Phase 1 Gatekeeper, Store APIs)
- Agent 2: Timeline UI/UX Engineer (Track Headers, Sequence Tabs, Timeline Panel Layout, Context Menus)
- Agent 3: Timeline Editing Engine Engineer (ClipItem, Universal Razor, Ripple Delete, Command Undo)
- Agent 4: Timeline Navigation & Interaction Engineer (Timecode, Ruler, Zoom, Drag Controller, Snap)
- Agent 5: Preview & Compositing Engineer (FRONTEND ONLY: Viewport, Canvas Compositor, LiveChromaCanvas)
- Agent 6: QA, Testing & Independent Verification Engineer (Vitest, Playwright, Golden Vectors, AI Smoke)
- Agent 7: Backend Export & Media Engineer (BACKEND ONLY: Staged Export Pipeline, Slicing, Audio Mixing, Cache Endpoints)
**Date**: November 13, 2026  
**Status**: Final Corrective Revision Complete — Awaiting Explicit Approval Before Any Code Modification (Zero Application Source Code Modified)

---

## 1. Executive Summary & Architectural Commitments

This final corrective revision of the Master Implementation Plan establishes a **production-ready, implementation-grade engineering blueprint** to transform MedSub Studio into a professional multitrack non-linear video editing (NLE) environment inspired by Adobe Premiere Pro.

### Core Architectural Commitments:
1. **Serial Architecture Phase (Phase 1 Gate)**: Decomposes the monolithic 8,689-line `App.tsx`, extracts state into dedicated typed stores (`sequenceStore`, `timelineStore`, `navigationStore`, `historyStore`), creates empty component shells with slot interfaces, and migrates legacy projects to `schemaVersion: 2`. Owned **exclusively by Agent 1** and strictly gates all parallel frontend work.
2. **Versioned Normalized Sequence Layout Spec (v1.0)**: A formal, versioned JSON specification (`layout_spec_v1.json`) defining exact mathematical formulas for Fill, Fit, Fit+Blur, Stretch, and Custom optics, center transform origins `(0.5, 0.5)` for graphics, **bottom-center anchor `(0.5, 1.0)` for talking-head speaker framing**, crop edges, and normalized overlay units. Backed by dual reference implementations in TypeScript and Python, and shared Golden Test Vectors.
3. **Clean Separation of Structural vs. View State**: Persisted `Sequence` contracts contain only structural project data (`tracks`, `clips`, `markers`). Ephemeral view state (`playheadFrame`, `timelineZoom`, `scrollLeft`, `selectedClipIds`) lives exclusively in navigation/timeline stores and is completely excluded from undo/redo history.
4. **Complete Legacy Project Migration**: Automatically converts legacy single-sequence projects into `schemaVersion: 2` with `sequences[0]`, accurately migrating all 6 clip arrays: Speaker Video (V1), Voice Audio (A1), Background Clips (V2), Overlay Clips (V3), Subtitle Captions (S1), and Music Clips (A2). Standardizes on **30 FPS default** (with 24, 25, 60 presets), integer frames for timeline positions, floating-point seconds for source in-points, and preserves microsecond word timings in seconds for karaoke rendering.
5. **Robust Staged Export Pipeline**: Replaces slow per-frame Python OpenCV background reading with native FFmpeg filtergraphs using `trim`, `setpts=PTS-STARTPTS`, and `scale/pad` over chronological background intervals. Employs `-filter_complex_script` to eliminate Windows command-line character limits (`8191` chars), enforces dynamic disk-space preflight checks, server startup sweeps of orphaned temp files in `TEMP_DIR` (`OUTPUTS_DIR / ".tmp"`), process cancellation on client disconnect, and guaranteed temp-file cleanup in `try...finally` blocks.
6. **Rebalanced Ownership & Parallel Execution**: Agent 7 (Backend Export & Media Engineer) handles backend export slicing (`TASK-BE-01`), multitrack audio mixing (`TASK-BE-02`), export track state enforcement (`TASK-BE-03`), startup sweep & preflight (`TASK-BE-04`), Windows script generation (`TASK-BE-05`), and caching endpoints (`TASK-BE-06`), running in parallel with Phase 1. Agent 5 (Preview & Compositing Engineer) focuses purely on frontend sequence canvas compositing as soon as `sequenceStore` and the layout spec are ready.
7. **Unified Interaction Controller & Command History**: A single `TimelineDragController` interface governs clip moving, trimming, snapping, modifier keys (Alt/Shift/Ctrl), and track drop targets. Undo/redo uses a **commit-on-pointer-up** coalescing model with the **Command Pattern (invertible operations)** and a 50-step size cap, eliminating external patch dependencies.
8. **Measurable Performance Targets & Dual Testing**: Smooth 60 FPS playhead scrubbing with 10 tracks and 300 clips; timeline zoom < 16ms; audio/video synchronization strictly within **1 frame (1 / sequence.fps seconds)**; Vitest for TypeScript unit tests; Playwright for browser UI interactions; and mathematical Golden Layout vector validation.

---

## 2. Existing Architecture Audit & Defect Root Causes

### 2.1 Monolithic Frontend Architecture (`frontend/src/App.tsx`)
- **8,689-Line Monolith**: Houses **60+ uncentralized `useState` hooks**, monolithic DOM trees, inline styling, and duplicate event listeners.
- **Render Cascade Vulnerability**: High-frequency playhead updates (60Hz `requestAnimationFrame`) trigger complete re-render cycles across the entire component tree, including track rows and inspector controls.
- **Single-Sequence Limitation**: `MedSubProject` in `types/project.ts` contains no sequence entity. Sequence width/height are buried as optional fields inside `AISettingsConfig`. Clips are fragmented across 4 arrays (`cues`, `bgClips`, `overlayClips`, `musicClips`).
- **Hardcoded 9:16 Portrait Canvas**: Hardcoded `aspect-ratio: 9 / 16` in `index.css:748-752` and `App.tsx:2098-2107` distorts or clips 16:9 landscape and 1:1 square sequences.
- **Syntax Corruption Bug**: Lines 6530 and 7153 in `App.tsx` contain verbatim string corruption (`?</span>\`n <span...`), producing the garbled track header UI documented in screenshot `media_1794366340383_9bfc71e2.png`.

### 2.2 Backend & Compositing Architecture (`backend/app/`)
- **Video Background Freeze-Frame Bug**: In `video_pipeline.py:940-1044`, the export engine calls `save_studio_background_png(...)`. For video backgrounds (`.mp4`, `.mov`, `.webm`), `background_engine.py:344-350` reads only frame 0. FFmpeg loops this single static image (`-loop 1 -i bg_png`), freezing video backgrounds during final export.
- **Timeline Background Slicing Ignored**: In `video_pipeline.py:928-931`, `primary_bg_clip = tl_bgs[0] if tl_bgs else None`. Only the first background clip is ever rendered; cuts, switches, and transitions between multiple background clips on track V2 are ignored in export.
- **Music Track Loop & Timing Drift**: In `video_pipeline.py:1127`, FFmpeg loops music with `"-stream_loop", "-1", "-i", str(music_path)` without `adelay` or `atrim` for `music_clip.start` or `in_point`. Music loops from `0:00` regardless of timeline placement.
- **Overlay Coordinate Divergence**: Backend overlay scaling (`width * norm_sc`) diverges from preview CSS scaling on a 240px container, causing visual drift.

### 2.3 AI Pipelines (Preservation Mandate — Zero Regression)
- **Chroma Keying (`matting_engine.py`)**: Algorithmic multi-pass chroma keying with border hue sampling, 58% shadow keying, dual-stream processing (`[fg_sharp]` and `[matte_src]`), and lossless RGBA MOV output.
- **Scene Matching (`scene_matcher.py`)**: 10 cinematic grading presets + Gemini 2.5 Flash natural language scene refinement.
- **Acoustic Transcription (`audio_transcriber.py`)**: Groq Whisper Large v3 + Gemini 2.5 Flash Darija code-switch alignment + syllable pacing.
- **Silence Jump-Cut Engine (`cut_service.py`)**: FFmpeg `silencedetect` jump-cut EDL generation.
- **Audio Mastering (`sfx_mixer.py` & `video_pipeline.py`)**: 48kHz SFX transient peak alignment, 70Hz high-pass, vocal compressor, EBU R128 `-14 LUFS` mastering.
- **Mandate**: Smoke-test existing `verify_merged_pipeline.py` (which passes 6/6 tests in 57.4s on CPU); do NOT add deep learning background removal models (e.g. rembg, BiRefNet) or alter algorithmic keying.

---

## 3. Normalized Sequence Layout Specification (v1.0)

To resolve coordinate and visual scaling divergence between the frontend preview canvas and the backend export pipeline, a formal specification is established:

### 3.1 Mathematical Definitions
- **Coordinate System**: The sequence canvas is a 2D Cartesian coordinate space where `(0, 0)` is the top-left corner, and `(seqW, seqH)` is the bottom-right corner in sequence pixels.
- **Transform Origin Hierarchy**:
  - **Background, Graphics, Overlays, Motion Cards**: Evaluated around normalized center origin `(0.5, 0.5)`.
  - **Keyed Foreground Speaker Subject**: Evaluated around **bottom-center anchor `(0.5, 1.0)`** so talking-head subjects remain anchored to the bottom edge during scaling, aspect-ratio switches, and rotation.
- **Background Fitting Calculations**:
  Given source dimensions `(srcW, srcH)` after cropping `(crop_top, crop_bottom, crop_left, crop_right)` and sequence canvas dimensions `(seqW, seqH)`:
  - `effSrcW = srcW * (1 - (crop_left + crop_right) / 100)`
  - `effSrcH = srcH * (1 - (crop_top + crop_bottom) / 100)`
  - `srcAspect = effSrcW / effSrcH`, `seqAspect = seqW / seqH`
  - **Fit (contain)**:
    ```
    scale = (srcAspect > seqAspect) ? (seqW / effSrcW) : (seqH / effSrcH)
    fittedW = round(effSrcW * scale)
    fittedH = round(effSrcH * scale)
    posX = round((seqW - fittedW) / 2)
    posY = round((seqH - fittedH) / 2)
    ```
  - **Fill (cover)**:
    ```
    scale = (srcAspect > seqAspect) ? (seqH / effSrcH) : (seqW / effSrcW)
    fittedW = round(effSrcW * scale)
    fittedH = round(effSrcH * scale)
    posX = round((seqW - fittedW) / 2 + (panX / 100) * seqW)
    posY = round((seqH - fittedH) / 2 + (panY / 100) * seqH)
    ```
  - **Fit+Blur**: Main layer rendered via **Fit (contain)** over a duplicate background scaled via **Fill (cover)** with Gaussian blur (`sigma = 22`).
  - **Stretch**: Non-proportional scaling: `fittedW = seqW`, `fittedH = seqH`, `posX = 0`, `posY = 0`.
  - **Custom**:
    ```
    baseScale = min(seqW / effSrcW, seqH / effSrcH) # Initial contain scale
    fittedW = round(effSrcW * baseScale * userScale)
    fittedH = round(effSrcH * baseScale * userScale)
    posX = round((seqW - fittedW) / 2 + (panX / 100) * seqW)
    posY = round((seqH - fittedH) / 2 + (panY / 100) * seqH)
    ```

- **Background Rotation Math (Center Anchor `(0.5, 0.5)`)**:
  - Rotation is applied around the bounding center of the fitted/panned element `(cx, cy)`:
    ```
    cx = posX + fittedW / 2.0
    cy = posY + fittedH / 2.0
    ```
  - **Frontend CSS (Clockwise Rotation)**:
    ```css
    transform-origin: 50% 50%;
    transform: translate3d(${posX}px, ${posY}px, 0) rotate(${rotationDeg}deg);
    ```
  - **Backend OpenCV (Counter-Clockwise Matched Matrix)**:
    In OpenCV, positive rotation angles are counter-clockwise, whereas CSS positive rotation is clockwise. To achieve exact mathematical parity, OpenCV negates the angle (`-rotationDeg`):
    ```python
    # Crop to crop_* ratios, resize to (fittedW, fittedH) -> fittedBg
    # 2x3 affine rotation matrix around local center (fittedW / 2.0, fittedH / 2.0)
    M = cv2.getRotationMatrix2D((fittedW / 2.0, fittedH / 2.0), -rotationDeg, 1.0)
    # Translate to sequence canvas destination coordinates
    M[0, 2] += posX
    M[1, 2] += posY
    # Destination affine warp: cv2.warpAffine(fittedBg, M, (seqW, seqH), flags=cv2.INTER_LINEAR)
    ```
  - **Point Transformation Formula (Top-Left Origin, Y-Down Screen Coordinates)**:
    For any point `(x, y)` relative to canvas in Y-down screen coordinates (`+X` right, `+Y` down), clockwise rotation by `rotationDeg` uses positive `+rotationDeg`:
    ```
    rad = rotationDeg * (pi / 180.0) # Clockwise in Y-down screen space (matches CSS +rotationDeg and OpenCV -rotationDeg)
    rotX = cx + (x - cx) * cos(rad) - (y - cy) * sin(rad)
    rotY = cy + (x - cx) * sin(rad) + (y - cy) * cos(rad)
    ```

- **Explicit Anchor Contrast (Background vs. Keyed Foreground Speaker)**:
  - **Background Layers**: Anchor `(0.5, 0.5)` (Center). Center coordinate `(cx, cy) = (posX + fittedW/2, posY + fittedH/2)`.
  - **Keyed Foreground Speaker Subject**: Anchor `(0.5, 1.0)` (Bottom-Center).
    - Anchor coordinate: `(w / 2.0, h)` where `w, h` are subject dimensions.
    - Frontend CSS: `transform-origin: 50% 100%; position: absolute; bottom: 0; left: 50%; transform: translateX(-50%) translate3d(panX, panY, 0) rotate(${rotationDeg}deg) scale(fgScale);`.
    - Backend OpenCV: `M_fg = cv2.getRotationMatrix2D((w / 2.0, h), -rotationDeg, fgScale)` with offset `(dx, dy + (1.0 - fgScale) * h)`.
  - **Consistent Execution Pipeline**: In both TypeScript (`normalizedLayout.ts`) and Python (`normalized_layout.py`), the geometry pipeline strictly evaluates:
    `Crop -> Fit/Fill/Custom Scaling -> Pan Translation -> Anchor-Specific 2D Rotation`.

- **Overlay Units & Subtitle Positioning**:
  - `xPercent`: `0.0` to `100.0` -> `X = (xPercent / 100) * seqW`.
  - `yPercent`: `0.0` to `100.0` -> `Y = (yPercent / 100) * seqH`.
  - `scale = 1.0` -> standard width of `240px` at `1080w` (`widthFactor = 0.22222`). Absolute width = `round(seqW * 0.22222 * scale)`.
  - Subtitle Y position: `round((style.y / 100) * seqH)`, centered horizontally at `seqW / 2`, clamped to 5% title safe margin (`54px` at 1080w).

### 3.2 Dual Reference Implementations & Golden Test Vectors
- **TypeScript Reference**: `frontend/src/utils/normalizedLayout.ts`
- **Python Reference**: `backend/app/services/normalized_layout.py`
- **Shared Golden Test Vectors**: `shared/test_vectors/layout_golden_vectors.json` defines 10 canonical test scenes with exact expected bounding boxes, matrices, and alpha values.

---

## 4. Shared Data Contracts & Bidirectional Serialization

### 4.1 Structural Sequence Data Model (`frontend/src/types/sequence.ts`)

```typescript
export type AspectRatioPreset = "9:16" | "16:9" | "1:1" | "custom";

export interface SequenceConfig {
  id: string;
  name: string;
  aspectRatio: AspectRatioPreset;
  width: number;            // 1080 for 9:16, 1920 for 16:9, 1080 for 1:1
  height: number;           // 1920 for 9:16, 1080 for 16:9, 1080 for 1:1
  fps: number;              // 30 default (24, 25, 60 presets)
  sampleRate: number;       // 48000
  timecodeDropFrame: false; // Integer FPS only in v1
  totalDurationFrames: number;
}

export type TrackType = "video" | "audio" | "subtitle";
export type TrackKind = "speaker" | "background" | "overlay" | "motion" | "subtitle" | "broll" | "voice" | "music" | "sfx";

export interface TimelineTrack {
  id: string;
  type: TrackType;
  kind: TrackKind;
  name: string;
  index: number;
  height: number;           // 24px to 360px
  locked: boolean;          // Prevents edits
  hidden: boolean;          // Video/Subtitle visibility (respected in export)
  muted: boolean;           // Audio mute toggle (respected in export)
  solo: boolean;            // Audio solo toggle (respected in export)
  syncLock: boolean;        // Sync lock toggle for ripple edits
  targeted: boolean;        // Target track for razor/paste/insert operations
}

export interface KeyframePoint {
  frame: number;
  value: number;
  interpolation: "linear" | "ease_in" | "ease_out" | "hold";
}

export interface KeyframeTrack {
  property: "opacity" | "volume" | "scale" | "pan_x" | "pan_y" | "rotation";
  keyframes: KeyframePoint[];
}

export interface ClipEffect {
  id: string;
  type: string;             // 'blur' | 'color_balance' | 'glow' | 'eq'
  enabled: boolean;
  parameters: Record<string, number | string | boolean>;
}

export interface TimelineClip {
  id: string;
  trackId: string;
  name: string;
  startFrame: number;       // Integer timeline start frame (in sequence.config.fps)
  endFrame: number;         // Integer timeline end frame (in sequence.config.fps)
  sourceIn: number;         // Source media in-point in seconds
  sourceOut: number;        // Source media out-point in seconds
  totalDurationSeconds: number; // Source media total duration
  enabled: boolean;         // Clip mute/disable toggle (respected in export)
  linkGroupId?: string;     // Grouping audio and video for synchronous editing
  layer?: number;           // Stacking order within track
  mediaType: "video" | "image" | "audio" | "subtitle" | "graphic" | "nested_sequence";
  assetUrl?: string;
  assetPath?: string;
  nestedSequenceId?: string;// If mediaType === "nested_sequence"
  transform?: {
    x: number;              // Percent of sequence canvas width
    y: number;              // Percent of sequence canvas height
    scale: number;
    rotation: number;
    opacity: number;
    fitMode: "fill" | "fit" | "fit_blur" | "stretch" | "custom";
    panX?: number;
    panY?: number;
    cropTop?: number;
    cropBottom?: number;
    cropLeft?: number;
    cropRight?: number;
  };
  audioGain?: number;       // Volume multiplier (1.0 = 0dB)
  fadeInFrames?: number;
  fadeOutFrames?: number;
  keyframes?: KeyframeTrack[];
  effects?: ClipEffect[];
  cueData?: any;            // Subtitle word timings preserved in seconds
}

export interface TimelineMarker {
  id: string;
  frame: number;            // Integer frame location
  name: string;
  color: string;            // Hex color
  durationFrames?: number;
  comment?: string;
}

// Persisted Sequence: STRUCTURAL DATA ONLY
export interface Sequence {
  id: string;
  name: string;
  config: SequenceConfig;
  tracks: TimelineTrack[];
  clips: TimelineClip[];
  markers: TimelineMarker[];
}

export interface SequenceViewState {
  playheadFrame: number;
  inMarkFrame: number | null;
  outMarkFrame: number | null;
  selectedClipIds: string[];
  selectedTrackId: string | null;
  timelineZoom: number;
  scrollLeft: number;
  showWaveforms: boolean;
  showThumbnails: boolean;
  showClipNames: boolean;
}

export interface MedSubProject {
  schemaVersion: 2;         // Exactly 2
  id: string;
  name: string;
  activeSequenceId: string;
  sequences: Sequence[];
  lastViewState?: Record<string, SequenceViewState>; // Optional session restoration
  preset?: string;
  aiSettings?: any;
}
```

### 4.2 Backend Python Pydantic Models (`backend/app/models.py`)

```python
class AspectRatioPreset(str, Enum):
    PORTRAIT_9_16 = "9:16"
    LANDSCAPE_16_9 = "16:9"
    SQUARE_1_1 = "1:1"
    CUSTOM = "custom"

class SequenceConfig(BaseModel):
    id: str = "seq_default"
    name: str = "Main Sequence"
    aspect_ratio: AspectRatioPreset = AspectRatioPreset.PORTRAIT_9_16
    width: int = Field(1080, ge=240, le=4096)
    height: int = Field(1920, ge=240, le=4096)
    fps: int = Field(30, ge=24, le=120) # Single authoritative sequence FPS
    sample_rate: int = 48000
    timecode_drop_frame: bool = False
    total_duration_frames: int = 0

class TimelineClipSpec(BaseModel):
    id: str
    track_id: str
    startFrame: int        # Sequence timeline start frame (evaluated at sequence_config.fps)
    endFrame: int          # Sequence timeline end frame (evaluated at sequence_config.fps)
    sourceIn: float = 0.0  # Source asset in-point in seconds
    sourceOut: float = 0.0 # Source asset out-point in seconds
    enabled: bool = True
    media_path: Optional[str] = None

class TimelineAudioClipSpec(TimelineClipSpec):
    volume: float = 1.0
    fade_in: float = 0.0
    fade_out: float = 0.0
    muted: bool = False
    solo: bool = False

class TimelineBackgroundClipSpec(TimelineClipSpec):
    theme_id: str = "room_teal_slats"
    fit_mode: str = "fill" # fill, fit, fit_blur, stretch, custom
    scale: float = 1.0
    pan_x: float = 0.0
    pan_y: float = 0.0
    rotation: float = 0.0
    opacity: float = 1.0
    blur: float = 0.0
    dim: float = 0.0
    crop_top: float = 0.0
    crop_bottom: float = 0.0
    crop_left: float = 0.0
    crop_right: float = 0.0

class TimelineOverlayClipSpec(TimelineClipSpec):
    x: float = 50.0
    y: float = 50.0
    scale: float = 1.0
    rotation: float = 0.0
    opacity: float = 1.0

class TimelineSpec(BaseModel):
    sequence_config: SequenceConfig = Field(default_factory=SequenceConfig)
    speaker_clips: List[TimelineClipSpec] = Field(default_factory=list)
    background_clips: List[TimelineBackgroundClipSpec] = Field(default_factory=list)
    overlay_clips: List[TimelineOverlayClipSpec] = Field(default_factory=list)
    audio_clips: List[TimelineAudioClipSpec] = Field(default_factory=list)
    cues: List[EnrichedSubtitleCue] = Field(default_factory=list) # Existing model in models.py preserving WordTiming seconds
    track_visibility: Dict[str, bool] = Field(default_factory=dict)
```

### 4.3 Bidirectional Frontend-to-Backend Serialization
1. Frontend active sequence translates into `TimelineSpec`:
   - Frame rate is defined once at the sequence level: `sequence_config.fps = sequence.config.fps` (clips never duplicate an `fps` field).
   - All clip timeline bounds use that sequence FPS and are transmitted strictly as integer frames: `startFrame = clip.startFrame`, `endFrame = clip.endFrame`.
   - Source media boundaries are transmitted in floating-point seconds: `sourceIn = clip.sourceIn`, `sourceOut = clip.sourceOut`.
   - Audio fade durations derive seconds using `seq_fps = sequence_config.fps`: `fade_in = (clip.fadeInFrames ?? 0) / seq_fps`, `fade_out = (clip.fadeOutFrames ?? 0) / seq_fps`.
   - Backend FFmpeg filtergraphs derive timeline seconds internally from `seq_fps = spec.sequence_config.fps` as `start_sec = clip.startFrame / seq_fps` and `end_sec = clip.endFrame / seq_fps`, eliminating floating-point serialization drift and rounding discrepancies.
   - Audio tracks evaluate effective mute: `effective_muted = track.muted || !clip.enabled || (has_solo_tracks && !track.solo)`.
   - Subtitle word-level karaoke timings (`words[].start`, `words[].end`) pass directly in floating-point seconds with microsecond precision.
   - Mismatched source FPS is normalized via FFmpeg `fps=fps={sequence.config.fps}` filter.
2. Backend receives `TimelineSpec` via `POST /api/render` or `POST /api/preview-frame`.

### 4.4 Legacy Project Migration
- Authoritative FPS Probe: `legacy.aiSettings?.fps` -> `legacy.fps` -> default `30`.
- All 6 clip arrays migrated:
  - Speaker Video -> `track: "v1"`, `startFrame: 0`, `endFrame: round(duration * fps)`.
  - Voice Audio -> `track: "a1"`, matching voice range.
  - Background Clips -> `track: "v2"`, integer frames, preserving `theme_id` and optics.
  - Overlay Clips -> `track: "v3"`, integer frames.
  - Subtitle Cues -> `track: "s1"`, integer frames, preserving `cueData` and word seconds.
  - Music Clips -> `track: "a2"`, integer frames, preserving `volume` and fade parameters.
- Validated via `frontend/tests/legacyMigration.test.ts`.

---

## 5. Backend & Export Architecture Specifications

### 5.1 Export Capability Matrix
| Feature | Preview Canvas (v1) | Backend Export (v1) | Notes |
|---|:---:|:---:|---|
| Multi-track Aspect Ratios (9:16, 16:9, 1:1, custom) | Supported | Supported | 1:1 resolution & geometry parity |
| Background Slicing (Track V2 cuts) | Supported | Supported | Chronological interval slicing |
| Video Background Playback | Supported | Supported | Native FFmpeg `trim`/`setpts`/`scale` |
| Multitrack Audio Mixing (Voice A1 + Music A2 + SFX) | Supported | Supported | FFmpeg `adelay` + EBU R128 `-14 LUFS` |
| Track Visibility / Mute / Solo / Enabled States | Supported | Supported | Respected 1:1 in export filtergraph |
| Proportional Fill / Fit / Fit+Blur / Custom Optics | Supported | Supported | Governed by Normalized Layout Spec |
| Keyed Speaker Bottom-Center Anchor | Supported | Supported | Identical framing in CSS & OpenCV |
| Algorithmic Chroma Keying & Shadow Retention | Supported | Supported | Native FFmpeg `matting_engine.py` |
| Keyframe Interpolation Curves | Supported | Preview-only | Settled keyframe value evaluated at export |
| Dynamic Clip Effects (Live Shaders) | Supported | Preview-only | Base transform exported in v1 |
| Nested Sequences | Supported | Track-bounce export | Flattened to intermediate composite (depth ≤ 3) |

### 5.2 Staged Export Pipeline (`backend/app/services/video_pipeline.py`)
```
[Server Boot Startup Sweep in main.py lifespan] ──► Deletes orphaned temp files in TEMP_DIR (OUTPUTS_DIR / ".tmp") older than 1 hr
       │
       ▼
[Start Render Job]
       │
       ▼
[Dynamic Disk Space Preflight]
       ├── estimated_bytes = duration * (w * h * 4 * fps * 1.5) + (audio_rate + video_rate) * dur + 500MB
       └── If free_disk < estimated_bytes ──► Return HTTP 507 Insufficient Storage
       │
       ▼ (Free space verified)
[Process Cancellation Monitor] ──► Listens to request.is_disconnected(); sends SIGTERM to FFmpeg on abort
       │
       ▼
[Stage 1: Chroma Pre-Pass] ──► Generate lossless RGBA intermediate subject stream
       │
       ▼
[Stage 2: Background Track Render] ──► Native FFmpeg filtergraph slices background video/image intervals
       │
       ▼
[Stage 3: Subject Composite] ──► Keys/composites subject over background using bottom-center anchor
       │
       ▼
[Stage 4: Overlays, Subtitles & Audio Mastering]
       ├── OpenCV overlays + Pillow GSUB text rasterization
       ├── FFmpeg audio mixing with adelay, highpass, acompressor, loudnorm (-14 LUFS)
       └── Filtergraph written to -filter_complex_script to avoid Windows 8191-char limit
       │
       ▼
[Final MP4 Output Deliverable]
       │
       ▼
[Guaranteed Cleanup in try...finally] ──► Delete all temporary intermediate files (.mov, .mp4, .filter)
```

---

## 6. Interaction, Component Slot & History Contracts

### 6.1 Unified Interaction Controller Interface (`frontend/src/services/timelineDragController.ts`)
Owned exclusively by **Agent 4**:
```typescript
export interface DragPayload {
  type: "CLIP_MOVE" | "TRIM_START" | "TRIM_END" | "ROLL" | "SLIP" | "SLIDE" | "PLAYHEAD_SCRUB";
  draggedClipIds: string[];
  initialTrackId: string;
  initialFrame: number;
}

export interface DragResult {
  dropTargetTrackId: string | null;
  targetFrame: number;
  snapDeltaFrames: number;
  modifierKeys: {
    altKey: boolean;   // Unlink audio/video temporarily
    shiftKey: boolean; // Ripple edit mode
    ctrlKey: boolean;  // Duplicate/copy drag
  };
}

export interface TimelineDragController {
  onDragStart(event: PointerEvent, payload: DragPayload): void;
  onDragMove(event: PointerEvent): DragResult; // Computes snapping & drop validity
  onDragCommit(event: PointerEvent): void;     // Hands verified payload to Agent 3 editingEngine
  onDragCancel(): void;
}
```
**Call Chain**: Agent 4's controller tracks pointer movement and evaluates snapping candidates -> passes validated `DragResult` to Agent 3's `editingEngine` -> `editingEngine` validates mutations, checks track lock, mutates `timelineStore`, and records command in `historyStore` upon pointer up.

### 6.2 Component Slot & Row Contracts
- **`TimelinePanel.tsx` (Agent 2)**: Mounts Agent 4's components via explicit slot interfaces:
  ```tsx
  <TimelinePanel
    rulerSlot={<TimeRuler />}
    zoomNavigatorSlot={<ZoomNavigator />}
    snappingOverlaySlot={<SnappingOverlay />}
  />
  ```
- **`TrackRow.tsx` (Agent 2) & `ClipItem.tsx` (Agent 3)**:
  - Agent 2 owns `TrackRow.tsx` (lane container, track height drag handle, drop zones).
  - Agent 3 owns `ClipItem.tsx` (clip visual boundary, trim handles, selection highlight, badges).
  - Agent 3 exposes `renderBodySlot?: (clip: TimelineClip) => React.ReactNode` on `ClipItem`.
  - Agent 4 supplies the waveform canvas and filmstrip thumbnail strip mounted into `renderBodySlot`.

### 6.3 Invertible Command Pattern History Architecture (`frontend/src/store/historyStore.ts`)
- **No External Patch Dependency**: Replaces `fast-json-patch` with clean invertible commands:
  ```typescript
  export interface TimelineCommand {
    execute(): void;
    undo(): void;
    description: string;
    sequenceId: string;
  }
  ```
- **Commit-on-Pointer-Up Coalescing**: Mutations during active drag (trim, move, scrub) update store state at 60Hz, but the history command is committed **ONLY upon `pointerup` / `onDragCommit`**.
- **Size Cap**: Capped at **50 commands per sequence**.
- **Property-Based Reversibility Test**: `frontend/tests/historyReversibility.test.ts` executes N random operations followed by N undos, asserting 100% bit-for-bit restoration.

---

## 7. Frozen Store APIs & Boundaries (Phase 1 Gate)

At the completion of Phase 1 (`TASK-P1-05`), the following store APIs are frozen:

### 7.1 `sequenceStore` (Agent 1)
- **State**: `activeSequenceId: string`, `sequences: Sequence[]`.
- **Selectors**: `useActiveSequence()`, `useSequenceList()`, `useSequenceConfig()`.
- **Actions**: `setActiveSequenceId(id)`, `updateSequenceConfig(id, config)`, `addSequence(seq)`, `deleteSequence(id)`, `renameSequence(id, name)`.

### 7.2 `timelineStore` (Owned & Frozen by Agent 1 in Phase 1; Consumed Primarily by Agent 3)
- **State**: `tracks: TimelineTrack[]`, `clips: TimelineClip[]`, `selectedClipIds: string[]`, `selectedTrackId: string | null`, `activeTool: ToolMode`, `clipboard: ClipboardPayload | null`.
- **Selectors**: `useTracks()`, `useTrack(id)`, `useClips(trackId)`, `useSelectedClips()`, `useActiveTool()`.
- **Actions**: `setTracks(tracks)`, `setClips(clips)`, `updateClip(id, patch)`, `selectClips(ids)`, `setTool(mode)`, `setClipboard(payload)`.

### 7.3 `navigationStore` (Owned & Frozen by Agent 1 in Phase 1; Consumed Primarily by Agent 4)
- **State**: `playheadFrame: number`, `timelineZoom: number`, `scrollLeft: number`, `markers: TimelineMarker[]`, `snapEnabled: boolean`, `snappingGuideFrame: number | null`.
- **Selectors**: `usePlayheadFrame()`, `useTimelineZoom()`, `useScrollLeft()`, `useMarkers()`, `useSnapEnabled()`.
- **Actions**: `setPlayheadFrame(frame)`, `setZoom(zoom)`, `setScrollLeft(offset)`, `addMarker(marker)`, `deleteMarker(id)`, `setSnapEnabled(enabled)`, `setSnappingGuideFrame(frame)`.

### 7.4 `historyStore` (Owned & Frozen by Agent 1 in Phase 1; Consumed Primarily by Agent 3)
- **State**: `undoStack: TimelineCommand[]`, `redoStack: TimelineCommand[]`, `canUndo: boolean`, `canRedo: boolean`.
- **Actions**: `commitCommand(cmd)`, `undo()`, `redo()`, `clearHistory()`.

---

## 7.5 Agent Mandates & Exclusive File-Ownership Matrix

### Agent Mandates
- **Agent 0 (Lead Architect & Orchestrator)**: Pattern governance, Phase 1 serial gate enforcement, cross-agent coordination, subagent lifecycle management, and final verification aggregation.
- **Agent 1 (Architecture & Sequence Rendering Engineer)**: Sole owner of Phase 1 architecture gate. Extracts typed stores from `App.tsx`, establishes component shell slots, publishes `NormalizedSequenceLayout` (v1.0) with dual TS/Python reference code and golden vectors, and executes legacy project migration.
- **Agent 2 (Timeline UI/UX Engineer)**: Owns timeline frame layout, Premiere track headers (Targeting, Sync Lock, Mute, Solo, Eye, Lock), sequence tab bar, subtitle track controls, timeline height/split resizing, and right-click context menus.
- **Agent 3 (Timeline Editing Engine Engineer)**: Owns clip data model, universal razor (`C`), sync-locked ripple delete (`Shift+Del`), trim/roll/slip/slide handles, command-based undo/redo, audio/video linking (`Ctrl+L`), clipboard operations, keyframes, and gap management.
- **Agent 4 (Timeline Navigation & Interaction Engineer)**: Owns `HH:MM:SS:FF` timecode display & jump input, dynamic time ruler, zoom navigator, `TimelineDragController`, magnetic snapping with visual guides, timeline markers, virtualized waveforms/thumbnails, and NLE keyboard shortcuts.
- **Agent 5 (Preview & Compositing Engineer — FRONTEND ONLY)**: Owns dynamic `SequenceCanvas.tsx`, `PreviewMonitor.tsx`, `LayerCompositor.tsx`, and `LiveChromaCanvas.tsx`. Responsible for responsive sequence canvas viewports (9:16, 16:9, 1:1, custom), preview zoom modes (Fit, 100%, 50%, 25%) with hand tool panning, layout spec-driven layer compositing, bottom-center anchored green screen keying preview, and flagged client export fallback toggle inside `PreviewMonitor.tsx`.
- **Agent 6 (QA, Testing & Independent Verification Engineer)**: Owns Vitest and Python test suites, Tier 1 feature tests, Tier 2 boundary tests, Tier 3 sync lock tests, Tier 4 production reels, Golden Layout vector validation, OpenCV PSNR parity (>32 dB), Playwright E2E UI suite, AI smoke tests, and publication of `TEST_READY.md`.
- **Agent 7 (Backend Export & Media Engineer — BACKEND ONLY)**: Sole owner of backend export and media infrastructure. Owns `backend/app/models.py`, `backend/app/services/video_pipeline.py`, `backend/app/services/background_engine.py`, `backend/app/services/cache_service.py`, `backend/app/routers/media.py`, `backend/app/main.py`, and `backend/server.py`. Responsible for native FFmpeg background slicing, multitrack audio mixing with `adelay`, export track state enforcement, startup temp sweep of `TEMP_DIR` (`OUTPUTS_DIR / ".tmp"`), FFmpeg process abort cancellation, dynamic disk preflight (≥2GB), Windows `-filter_complex_script` generation, and SHA256 content-hash media caching endpoints.

### Exclusive File-Ownership Matrix (Strict 1:1 Mapping)

| Target File | Status | Exclusive Owner | Integration Boundary / Slot Interface |
|---|:---:|:---:|---|
| `shared/specs/layout_spec_v1.json` | `(new)` | **Agent 1** | Read by Agent 5 (`LayerCompositor`), Agent 6 (`test_golden_layout`) |
| `frontend/src/utils/normalizedLayout.ts` | `(new)` | **Agent 1** | Exported math library imported by frontend renderers |
| `backend/app/services/normalized_layout.py` | `(new)` | **Agent 1** | Exported math service imported by `video_pipeline.py` |
| `shared/test_vectors/layout_golden_vectors.json` | `(new)` | **Agent 1** | Shared golden vectors validated by Agent 6 |
| `frontend/src/types/sequence.ts` | `(new)` | **Agent 1** | Sequence v2 schema, `SequenceViewState`, and `TimelineSpec` contracts |
| `frontend/src/types/project.ts` | `(existing)` | **Agent 1** | Legacy `MedSubProject` types upgraded to `schemaVersion: 2` |
| `frontend/src/store/sequenceStore.ts` | `(new)` | **Agent 1** | Zustand sequence store API (frozen at Phase 1 gate) |
| `frontend/src/store/timelineStore.ts` | `(new)` | **Agent 1** | Frozen track/clip store API (created in Phase 1; consumed by Agents 2, 3, 4) |
| `frontend/src/store/navigationStore.ts` | `(new)` | **Agent 1** | Frozen ephemeral playhead/zoom/scroll store (created in Phase 1; consumed by Agents 2, 4, 5) |
| `frontend/src/store/historyStore.ts` | `(new)` | **Agent 1** | Frozen Command Pattern undo/redo stack (50-step cap; consumed by Agent 3) |
| `frontend/src/components/layout/AppShell.tsx` | `(new)` | **Agent 1** | Exposes header, preview, inspector, timeline panel slots |
| `frontend/src/App.tsx` | `(existing)` | **Agent 1** | Exclusive ownership during Phase 1 gate |
| `frontend/src/utils/legacyMigration.ts` | `(new)` | **Agent 1** | Pure migration function returning `MedSubProject` v2 |
| `frontend/tests/legacyMigration.test.ts` | `(new)` | **Agent 1** | Unit tests for legacy project schema migration |
| `frontend/src/styles/timeline.css` | `(new)` | **Agent 1** | Modular timeline CSS classes consumed by Agent 2, 3, 4 |
| `frontend/src/styles/preview.css` | `(new)` | **Agent 1** | Modular preview CSS classes consumed by Agent 5 |
| `frontend/src/index.css` | `(existing)` | **Agent 1** | Global styling; removes hardcoded 9:16 aspect ratio |
| `frontend/src/components/timeline/SequenceTabBar.tsx` | `(new)` | **Agent 2** | Mounts in `AppShell` above timeline; uses `sequenceStore` |
| `frontend/src/components/timeline/TrackHeaderColumn.tsx` | `(new)` | **Agent 2** | Renders track headers; uses `timelineStore` |
| `frontend/src/components/timeline/TimelinePanel.tsx` | `(new)` | **Agent 2** | Container exposing ruler, zoom, snapping slots to Agent 4 |
| `frontend/src/components/timeline/TrackRow.tsx` | `(new)` | **Agent 2** | Track lane container; mounts Agent 3's `ClipItem` |
| `frontend/src/components/timeline/ContextMenu.tsx` | `(new)` | **Agent 2** | Context menu system for tracks and clips |
| `frontend/src/types/clip.ts` | `(new)` | **Agent 3** | Clip data contracts and keyframe/effect schemas |
| `frontend/tests/historyReversibility.test.ts` | `(new)` | **Agent 3** | Property-based reversibility unit test |
| `frontend/src/services/editingEngine.ts` | `(new)` | **Agent 3** | Core editing mutations and concrete `TimelineCommand` implementations |
| `frontend/src/utils/rippleEdit.ts` | `(new)` | **Agent 3** | Sync-locked ripple delete algorithms |
| `frontend/src/components/timeline/ClipItem.tsx` | `(new)` | **Agent 3** | Clip boundary/handles; exposes `renderBodySlot` to Agent 4 |
| `frontend/src/utils/timecode.ts` | `(new)` | **Agent 4** | Math library converting frames <-> `HH:MM:SS:FF` |
| `frontend/src/components/timeline/TimecodeDisplay.tsx` | `(new)` | **Agent 4** | Mounts in header / timeline toolbar |
| `frontend/src/components/timeline/TimeRuler.tsx` | `(new)` | **Agent 4** | Mounts in `TimelinePanel` ruler slot |
| `frontend/src/components/timeline/ZoomNavigator.tsx` | `(new)` | **Agent 4** | Mounts in `TimelinePanel` zoomNavigator slot |
| `frontend/src/services/timelineDragController.ts` | `(new)` | **Agent 4** | Governs pointer events; commits to Agent 3 editingEngine |
| `frontend/src/components/timeline/SnappingOverlay.tsx` | `(new)` | **Agent 4** | Mounts in `TimelinePanel` snappingOverlay slot |
| `frontend/src/types/marker.ts` | `(new)` | **Agent 4** | Timeline marker schema and color presets |
| `frontend/src/components/timeline/WaveformRenderer.tsx` | `(new)` | **Agent 4** | Mounts into `ClipItem` via `renderBodySlot` |
| `frontend/src/components/timeline/ThumbnailStrip.tsx` | `(new)` | **Agent 4** | Mounts into `ClipItem` via `renderBodySlot` |
| `frontend/src/utils/keyboardShortcuts.ts` | `(new)` | **Agent 4** | Global event listener for NLE shortcut dispatch |
| `frontend/src/components/preview/SequenceCanvas.tsx` | `(new)` | **Agent 5** | Sequence coordinate viewport mounting layers |
| `frontend/src/components/preview/PreviewMonitor.tsx` | `(new)` | **Agent 5** | Preview player container with zoom/hand tool and fallback toggle |
| `frontend/src/components/preview/LayerCompositor.tsx` | `(new)` | **Agent 5** | Renders video/bg/overlay/subtitle layers per layout spec |
| `frontend/src/components/LiveChromaCanvas.tsx` | `(existing)` | **Agent 5** | Green screen keying canvas using bottom-center anchor |
| `frontend/vitest.config.ts` | `(new)` | **Agent 6** | Vitest configuration file |
| `backend/tests/conftest.py` | `(new)` | **Agent 6** | Pytest/unittest fixtures and test runners |
| `frontend/tests/tier1_features.test.ts` | `(new)` | **Agent 6** | Tier 1 core feature unit tests |
| `backend/tests/test_tier1.py` | `(new)` | **Agent 6** | Tier 1 backend API unit tests |
| `frontend/tests/tier2_boundaries.test.ts` | `(new)` | **Agent 6** | Tier 2 boundary and corner case tests |
| `frontend/tests/tier3_sync_lock.test.ts` | `(new)` | **Agent 6** | Tier 3 sync lock and cross-feature tests |
| `backend/tests/test_tier4_production.py` | `(new)` | **Agent 6** | Tier 4 real-world production reel render tests |
| `shared/tests/test_golden_layout.py` | `(new)` | **Agent 6** | Golden Layout vector parity verification |
| `backend/tests/test_psnr_parity.py` | `(new)` | **Agent 6** | Masked OpenCV PSNR > 32 dB export parity check |
| `frontend/e2e/timeline.spec.ts` | `(new)` | **Agent 6** | Playwright E2E UI interaction test suite |
| `TEST_READY.md` | `(new)` | **Agent 6** | Verification report published upon 100% test pass |
| `backend/verify_merged_pipeline.py` | `(existing)` | **Agent 6** | Existing AI pipeline benchmark verification script |
| `backend/app/models.py` | `(existing)` | **Agent 7** | Pydantic schemas: `SequenceConfig`, `TimelineSpec` |
| `backend/app/services/video_pipeline.py` | `(existing)` | **Agent 7** | Staged export pipeline, native slicing, audio mixing |
| `backend/app/services/background_engine.py` | `(existing)` | **Agent 7** | Background interval generator (replaces static PNG) |
| `backend/app/main.py` | `(existing)` | **Agent 7** | Lifespan temp sweep, process cancellation, route mounting |
| `backend/server.py` | `(existing)` | **Agent 7** | Uvicorn entrypoint, CLI options, graceful shutdown |
| `backend/app/services/cache_service.py` | `(new)` | **Agent 7** | Backend disk cache service for waveforms/thumbnails |
| `backend/app/routers/media.py` | `(new)` | **Agent 7** | FastAPI endpoints for cached media waveform/thumb assets |

---

## 8. Complete Multi-Agent Task Breakdown Table

| Task ID | Owner | Target Files | Dependencies | Expected Result | Verification Method | Status |
|---|---|---|---|---|---|---|
| **TASK-P1-SPEC** | Agent 1 | `shared/specs/layout_spec_v1.json (new)`<br>`frontend/src/utils/normalizedLayout.ts (new)`<br>`backend/app/services/normalized_layout.py (new)`<br>`shared/test_vectors/layout_golden_vectors.json (new)` | None | Formal versioned layout spec (v1.0) with dual TS/Python reference code and golden vectors | Golden vector unit test passes in both TS and Python | PLANNED |
| **TASK-P1-01** | Agent 1 | `frontend/src/types/sequence.ts (new)`<br>`frontend/src/store/sequenceStore.ts (new)`<br>`frontend/src/store/timelineStore.ts (new)`<br>`frontend/src/store/navigationStore.ts (new)`<br>`frontend/src/store/historyStore.ts (new)` | None | Sequence types and all 4 typed Zustand stores extracted from `App.tsx`; high-frequency playhead state decoupled | Store unit tests pass; APIs frozen at Phase 1 | PLANNED |
| **TASK-P1-02** | Agent 1 | `frontend/src/components/layout/AppShell.tsx (new)`<br>`frontend/src/App.tsx (existing)` | TASK-P1-01 | Monolithic `App.tsx` decomposed into clean shells with slot interfaces | `npm run build` succeeds | PLANNED |
| **TASK-P1-03** | Agent 1 | `frontend/src/types/project.ts (existing)`<br>`frontend/src/utils/legacyMigration.ts (new)`<br>`frontend/tests/legacyMigration.test.ts (new)` | TASK-P1-01 | Complete legacy project migration upgrading all 6 clip arrays to `schemaVersion: 2` | `vitest run legacyMigration.test.ts` passes | PLANNED |
| **TASK-P1-04** | Agent 1 | `frontend/src/styles/timeline.css (new)`<br>`frontend/src/styles/preview.css (new)`<br>`frontend/src/index.css (existing)` | TASK-P1-02 | Stylesheet modularized; JSX syntax corruption on lines 6530 and 7153 fixed | Visual inspection; build clean | PLANNED |
| **TASK-P1-05** | Agent 1 | `frontend/src/App.tsx (existing)` | TASK-P1-01 to 04 | Phase 1 Verification Gate passed; zero regression in playback; store APIs frozen | `npm run build` exits 0; basic playback works | PLANNED |
| **TASK-M2-01** | Agent 2 | `frontend/src/components/timeline/SequenceTabBar.tsx (new)` | TASK-P1-05 | Sequence tabs supporting multi-sequence creation, switching, closing, renaming | Vitest component test; Playwright tab switch | PLANNED |
| **TASK-M2-02** | Agent 2 | `frontend/src/components/timeline/TrackHeaderColumn.tsx (new)` | TASK-P1-05 | Premiere NLE track headers with Lock, Eye, Mute, Solo, Targeting, Sync Lock | Vitest click interactions; visual layout check | PLANNED |
| **TASK-M2-03** | Agent 2 | `frontend/src/components/timeline/TrackHeaderColumn.tsx (new)` | TASK-M2-02 | Dedicated subtitle track headers supporting lock, hide, target, caption styles | Header renders S1 with subtitle controls | PLANNED |
| **TASK-M2-04** | Agent 2 | `frontend/src/components/timeline/TimelinePanel.tsx (new)` | TASK-P1-05 | Resizable timeline panel height, header width, persistent A/V split bar (+V/+A) | Drag resize tests; +V/+A adds tracks | PLANNED |
| **TASK-M2-05** | Agent 2 | `frontend/src/components/timeline/TrackRow.tsx (new)` | TASK-M2-04 | Independent track height resizing (24-360px) and global Shift+= / Shift+- shortcuts | Height drag test; shortcut test | PLANNED |
| **TASK-M2-06** | Agent 2 | `frontend/src/components/timeline/ContextMenu.tsx (new)` | TASK-M2-04 | Track and clip right-click context menus with display settings (waveforms/thumbs) | Right-click triggers menu; toggles display | PLANNED |
| **TASK-M3-01** | Agent 3 | `frontend/src/types/clip.ts (new)` | TASK-P1-05 | Unified integer-frame clip data contracts, tool modes, and selectors binding to frozen `timelineStore` | Vitest clip/store contract tests pass | PLANNED |
| **TASK-M3-02** | Agent 3 | `frontend/src/services/editingEngine.ts (new)` | TASK-M3-01 | Universal Razor tool (`C`) splitting targeted unlocked clips at playhead frame | Unit test: splits all targeted tracks | PLANNED |
| **TASK-M3-03** | Agent 3 | `frontend/src/utils/rippleEdit.ts (new)` | TASK-M3-01 | Sync-Locked Ripple Delete (`Shift+Del`) shifting downstream clips across synced tracks | Unit test: synced tracks shift, unsynced fixed | PLANNED |
| **TASK-M3-04** | Agent 3 | `frontend/src/components/timeline/ClipItem.tsx (new)` | TASK-M3-01 | Interactive trim handles supporting standard trim and roll edit between adjacent clips | Drag trim tests; roll edit tests | PLANNED |
| **TASK-M3-05** | Agent 3 | `frontend/src/services/editingEngine.ts (new)` | TASK-M3-01 | Slip and slide edit modes adjusting source in/out while keeping bounds constant | Unit test: in/out shift correctly | PLANNED |
| **TASK-M3-06** | Agent 3 | `frontend/src/services/editingEngine.ts (new)`<br>`frontend/tests/historyReversibility.test.ts (new)` | TASK-M3-01 | Concrete invertible `TimelineCommand` implementations with commit-on-pointer-up coalescing committed to frozen `historyStore` (50-step cap) | Property test: N random ops + N undos = 0 diff | PLANNED |
| **TASK-M3-07** | Agent 3 | `frontend/src/services/editingEngine.ts (new)` | TASK-M3-01 | Audio/video linking (`Ctrl+L`) and selection grouping (`Ctrl+G`) | Moving linked video moves audio synchronously | PLANNED |
| **TASK-M3-08** | Agent 3 | `frontend/src/services/editingEngine.ts (new)` | TASK-M3-01 | Clipboard operations: Cut (`Ctrl+X`), Copy (`Ctrl+C`), Paste (`Ctrl+V`), Duplicate (`Ctrl+D`), Insert (`,`), Overwrite (`.`) | Clipboard unit test suite | PLANNED |
| **TASK-M3-09** | Agent 3 | `frontend/src/types/clip.ts (new)` | TASK-M3-01 | Keyframe tracks, clip effects, and nested sequence media type support | Keyframes evaluate settled value | PLANNED |
| **TASK-M3-10** | Agent 3 | `frontend/src/services/editingEngine.ts (new)` | TASK-M3-01 | Gap management: right-click Close Gap and automatic gap detection | Gaps detected and closed cleanly | PLANNED |
| **TASK-M4-01** | Agent 4 | `frontend/src/utils/timecode.ts (new)`<br>`frontend/src/components/timeline/TimecodeDisplay.tsx (new)` | TASK-P1-05 | Frame-accurate `HH:MM:SS:FF` timecode display with interactive jump input | Unit test: `framesToTimecode` & jump test | PLANNED |
| **TASK-M4-02** | Agent 4 | `frontend/src/components/timeline/TimeRuler.tsx (new)` | TASK-P1-05 | Dynamic multi-tier time ruler with zoom-responsive frame subdivisions | Ruler renders major/minor ticks smoothly | PLANNED |
| **TASK-M4-03** | Agent 4 | `frontend/src/components/timeline/ZoomNavigator.tsx (new)` | TASK-P1-05 | Bottom horizontal zoom navigator with scroll track, thumb, and drag handles | Dragging handles zooms; dragging thumb pans | PLANNED |
| **TASK-M4-04** | Agent 4 | `frontend/src/services/timelineDragController.ts (new)` | TASK-P1-05 | Unified `TimelineDragController` managing move, trim, snapping, and modifier keys | Controller passes validated drag to Agent 3 | PLANNED |
| **TASK-M4-05** | Agent 4 | `frontend/src/components/timeline/SnappingOverlay.tsx (new)` | TASK-M4-04 | Magnetic snapping with vertical blue snap guide lines | Blue line renders on snap frame alignment | PLANNED |
| **TASK-M4-06** | Agent 4 | `frontend/src/types/marker.ts (new)`<br>`frontend/src/components/timeline/TimeRuler.tsx (new)` | TASK-P1-05 | Sequence and clip markers (`M`) with colored flags and jump navigation | Markers drop and jump accurately | PLANNED |
| **TASK-M4-07** | Agent 4 | `frontend/src/components/timeline/TimeRuler.tsx (new)` | TASK-M4-02 | Zoom centered on playhead position, and auto-scroll timeline during playback | Playhead remains in view during playback | PLANNED |
| **TASK-M4-08** | Agent 4 | `frontend/src/components/timeline/WaveformRenderer.tsx (new)`<br>`frontend/src/components/timeline/ThumbnailStrip.tsx (new)` | TASK-P1-05 | Virtualized waveform canvas and filmstrip thumbnail rendering using backend cache | Viewport-only rendering; smooth 60 FPS | PLANNED |
| **TASK-M4-09** | Agent 4 | `frontend/src/utils/keyboardShortcuts.ts (new)` | TASK-P1-05 | Comprehensive NLE keyboard shortcut engine (`V`, `C`, `B`, `N`, `H`, `Space`, `J`/`K`/`L`, `M`, `I`, `O`, `Shift+Del`, `\`) | All shortcut bindings tested and functional | PLANNED |
| **TASK-M5-01** | Agent 5 | `frontend/src/components/preview/SequenceCanvas.tsx (new)` | TASK-P1-05, TASK-P1-SPEC | Dynamic sequence canvas adapting to 9:16 portrait, 16:9 landscape, 1:1, custom (importing styles from `preview.css`) | Canvas resizes without distortion | PLANNED |
| **TASK-M5-02** | Agent 5 | `frontend/src/components/preview/PreviewMonitor.tsx (new)` | TASK-M5-01 | Viewport zoom presets: Fit, 100%, 50%, 25% with hand tool (`H`) panning | Canvas zooms and pans fluidly | PLANNED |
| **TASK-M5-03** | Agent 5 | `frontend/src/components/preview/LayerCompositor.tsx (new)` | TASK-P1-SPEC, TASK-M5-01 | `LayerCompositor` rendering layers inside sequence coordinate space | Layout matches Golden Vectors | PLANNED |
| **TASK-M5-04** | Agent 5 | `frontend/src/components/preview/LayerCompositor.tsx (new)` | TASK-P1-SPEC | Proportional background optics: Fill, Fit, Fit+Blur, Stretch, Custom | Backgrounds fit without black bar artifacts | PLANNED |
| **TASK-M5-05** | Agent 5 | `frontend/src/components/LiveChromaCanvas.tsx (existing)` | TASK-M5-01 | Responsive `LiveChromaCanvas` using bottom-center anchor and sequence dimensions | Keyed speaker anchored cleanly at bottom | PLANNED |
| **TASK-M5-06** | Agent 5 | `frontend/src/components/preview/PreviewMonitor.tsx (new)` | TASK-M5-01 | Client-side `MediaRecorder` export retained behind `enableClientExportFallback: false` toggle UI/config read in `PreviewMonitor.tsx` (preserving Agent 1's exclusive ownership of `App.tsx`) | Normal renders use backend; debug uses flag | PLANNED |
| **TASK-BE-01** | Agent 7 | `backend/app/services/video_pipeline.py (existing)`<br>`backend/app/services/background_engine.py (existing)` | TASK-P1-SPEC | Native FFmpeg video background slicing using `trim`/`setpts`/`scale` filtergraphs | Video backgrounds play motion in export | PLANNED |
| **TASK-BE-02** | Agent 7 | `backend/app/services/video_pipeline.py (existing)` | TASK-P1-SPEC | Synchronized multitrack audio mixing with `adelay` for voice A1 and music A2 | Audio synchronized strictly within 1 frame (1 / sequence.fps seconds) | PLANNED |
| **TASK-BE-03** | Agent 7 | `backend/app/services/video_pipeline.py (existing)`<br>`backend/app/models.py (existing)` | TASK-P1-SPEC | Export strictly respects track visibility, mute, solo, and clip enabled states | Hidden tracks excluded; soloed tracks isolated | PLANNED |
| **TASK-BE-04** | Agent 7 | `backend/app/main.py (existing)`<br>`backend/server.py (existing)`<br>`backend/app/services/video_pipeline.py (existing)` | TASK-P1-SPEC | Export safety: startup temp sweep of `TEMP_DIR` (`OUTPUTS_DIR / ".tmp"`) in `main.py` lifespan, process abort cancellation via SIGTERM, dynamic disk preflight (`estimated_bytes`), graceful shutdown in `server.py` | Startup cleans .tmp; abort kills FFmpeg | PLANNED |
| **TASK-BE-05** | Agent 7 | `backend/app/services/video_pipeline.py (existing)` | TASK-BE-01, TASK-BE-02 | Windows `-filter_complex_script` file generation avoiding 8191-char command line limits (renamed from `TASK-M5-07`) | Large render jobs execute without overflow | PLANNED |
| **TASK-BE-06** | Agent 7 | `backend/app/services/cache_service.py (new)`<br>`backend/app/routers/media.py (new)`<br>`backend/app/main.py (existing)` | None | Waveform and thumbnail backend caching endpoints with SHA256 content-hash, mounted in `main.py` (runs independently in parallel with Phase 1; reassigned from Agent 1) | API tests return 200 with cached peaks/thumbs | PLANNED |
| **TASK-M6-01** | Agent 6 | `frontend/vitest.config.ts (new)`<br>`backend/tests/conftest.py (new)` | None | Test infrastructure initialized: Vitest for frontend, Python unittest for backend | `npm run test` and `python -m unittest` run | PLANNED |
| **TASK-M6-02** | Agent 6 | `frontend/tests/tier1_features.test.ts (new)`<br>`backend/tests/test_tier1.py (new)` | TASK-M6-01 | Tier 1 Feature Coverage: ≥5 tests per core feature module | All Tier 1 tests pass exit 0 | PLANNED |
| **TASK-M6-03** | Agent 6 | `frontend/tests/tier2_boundaries.test.ts (new)` | TASK-M6-01 | Tier 2 Boundary & Corner Cases: 0s duration, clip edge razor cuts, zoom limits | All Tier 2 boundary tests pass | PLANNED |
| **TASK-M6-04** | Agent 6 | `frontend/tests/tier3_sync_lock.test.ts (new)` | TASK-M6-01 | Tier 3 Cross-Feature & Sync Lock verification (synced tracks shift, unsynced fixed) | All Tier 3 sync lock tests pass | PLANNED |
| **TASK-M6-05** | Agent 6 | `backend/tests/test_tier4_production.py (new)` | TASK-BE-01 to 05 | Tier 4 Real-World Production Reels: 9:16 Darija Reel, 16:9 Master, 1:1 Social Cut | 3 production reels render successfully | PLANNED |
| **TASK-M6-06** | Agent 6 | `shared/tests/test_golden_layout.py (new)`<br>`backend/tests/test_psnr_parity.py (new)` | TASK-P1-SPEC, TASK-M5-03, TASK-M5-04, TASK-BE-01 | Deterministic Golden Layout vector parity and masked reference OpenCV PSNR check | Golden vectors match 100%; PSNR > 32 dB | PLANNED |
| **TASK-M6-07** | Agent 6 | `frontend/e2e/timeline.spec.ts (new)` | TASK-M6-01 | Playwright E2E UI Interaction Suite running in Chromium against localhost:5173 | Tabs, headers, drag, and zoom pass E2E | PLANNED |
| **TASK-M6-08** | Agent 6 | `TEST_READY.md (new)` | All M6 tasks | Comprehensive verification report and publication of `TEST_READY.md` | Published upon 100% test pass | PLANNED |
| **TASK-M6-AI** | Agent 6 | `backend/verify_merged_pipeline.py (existing)` | None | Smoke-testing existing AI pipelines (Whisper, Gemini 2.5 Flash, silence cut, SFX) | Passes 6/6 benchmark stages exit 0 | PLANNED |

---

## 9. Measurable Performance Targets & Acceptance Criteria

### 9.1 Performance Benchmarks
- **Hardware Reference Baseline**:
  - **CPU**: `AMD Ryzen 5 PRO 7540U w/ Radeon 740M Graphics (6C/12T)`
  - **RAM**: `14.67 GB` available (~16 GB physical)
  - **GPU**: `AMD Radeon(TM) 740M` (integrated iGPU; software libx264 encoding)
  - **OS & Environment**: `Microsoft Windows 11 Pro (10.0.26200, 64-bit)`, `Node v24.15.0`, `Python 3.12.10`
- **Repeatable Measurement Procedures**:
  - **Timeline Responsiveness (60 FPS)**: Sustained 60 FPS playback and playhead scrubbing with **10 tracks and 300 clips**; p95 frame interval `<= 16.67ms`, measured via Playwright CDP `Tracing.start` + `requestAnimationFrame` tick collector during a 5-second scrub/playback scenario.
  - **Zoom Fluidity (< 16ms)**: Horizontal zoom navigator adjustments execute under **16ms** per zoom step on the 10-track/300-clip fixture, measured via `performance.mark` / `measure` + Playwright evaluation during ZoomNavigator handle drag.
  - **Audio/Video Synchronization (Strictly <= 1 Frame)**: Video presentation and Web Audio playback synchronized strictly within **1 frame (1 / sequence.fps seconds)** across all frame rates (e.g., `<= 33.33ms` at 30 FPS, `<= 41.67ms` at 24 FPS, `<= 16.67ms` at 60 FPS).
  - **Memory Ceiling (< 250 MB)**: Renderer process JS heap memory strictly under **250 MB** after loading 300 clips followed by 20 zoom/scrub/undo cycles, measured via `performance.measureUserAgentSpecificMemory()` where cross-origin isolated or CDP `Performance.getMetrics` `JSHeapUsedSize` fallback.
  - **Backend Export Parity**: OpenCV PSNR check comparing exported video against reference frame with text masked achieves **PSNR > 32 dB** and **MSE < 35**.

### 9.2 Comprehensive Acceptance Checklist
- [ ] **Phase 1 Architecture Gate**:
  - [x] Comprehensive multi-agent architecture audit completed without code modifications.
  - [ ] `App.tsx` decomposed into modular component shells; store APIs frozen; `npm run build` passes.
  - [ ] `NormalizedSequenceLayout` v1.0 spec and golden test vectors published.
  - [ ] Legacy project migration verifies 100% preservation of all 6 clip arrays.
  - [ ] AI services verified via smoke tests (`verify_merged_pipeline.py`).
- [ ] **Sequence Canvas & Compositing (R2 & R5)**:
  - [ ] 1080×1920 portrait, 1920×1080 landscape, and 1080×1080 square sequences render without layer distortion.
  - [ ] Fill, Fit, Fit+Blur, Stretch, and Custom background fitting modes function correctly; video backgrounds stream motion in export (zero freeze frame).
  - [ ] Keyed speaker frames identically in preview and export using bottom-center anchor `(0.5, 1.0)`.
  - [ ] Preview zoom modes (Fit, 100%, 50%, 25%) operate smoothly with hand tool panning.
  - [ ] Transparent foreground alpha channel is preserved with independent foreground/background transforms.
- [ ] **Timeline & Track Management (R3)**:
  - [ ] Multiple video, audio, and subtitle tracks can be created, deleted, reordered, and resized.
  - [ ] Track visibility, mute, and solo operate independently and are strictly respected in export.
  - [ ] Track lock prevents editing; Sync Lock maintains sync across unlocked tracks during ripple edits.
  - [ ] Track targeting directs razor cuts, paste, and insert operations.
  - [ ] Multiple sequence tabs switch between open sequences while preserving each sequence's state.
  - [ ] Syntax corruption at lines 6530 and 7153 is resolved.
- [ ] **Editing Operations & Navigation (R4)**:
  - [ ] Universal Razor tool splits all targeted clips at playhead frame.
  - [ ] Ripple delete closes gaps across synced tracks.
  - [ ] Trim handles, roll, slip, and slide edit modes operate reliably.
  - [ ] Magnetic snapping snaps clips to boundaries, markers, and playhead with vertical blue guide lines.
  - [ ] Timecode display reflects current frame in `HH:MM:SS:FF` and navigates to entered timecode.
  - [ ] Horizontal zoom navigator and smooth scrolling navigate timeline fluidly.
  - [ ] Full undo/redo reverts and reapplies timeline editing operations with drag commit-on-pointer-up coalescing.
  - [ ] Thumbnails: Filmstrip thumbnail generation, SHA256 caching, and virtualized timeline rendering.
  - [ ] Waveforms: Multi-LOD audio waveform peak generation, SHA256 caching, and virtualized canvas rendering.
  - [ ] Context menus: Track and clip right-click context menus with display settings and action triggers.
  - [ ] Timeline display settings: Toggles for waveforms, thumbnails, and clip names persisted in sequence view state.
  - [ ] Clipboard operations: Cut, Copy, Paste, Duplicate, Insert, and Overwrite with track targeting.
  - [ ] Keyboard shortcuts: Standard NLE shortcuts (`V`, `C`, `B`, `N`, `H`, `Space`, `J`/`K`/`L`, `M`, `I`, `O`, `Shift+Del`, `\`) fully mapped and functional.
  - [ ] Keyframes, effects, grouping/linking, insert/overwrite, gap management, and markers operate reliably.
  - [ ] Nested sequences operate with cycle detection and depth limit ≤ 3.
- [ ] **Preview & Final Export Parity (R5)**:
  - [ ] Exported video matches preview composition, scaling, layer order, settled keyframe transforms, base color balance, and timing within ≤ 1 frame for all export-supported features per §5.1 (excluding preview-only live shaders and mid-segment keyframe curves).
  - [ ] Final export uses original media resolution and maintains audio synchronization with delay offsets.
  - [ ] Deterministic Golden Layout test vectors pass with zero coordinate deviation.
  - [ ] OpenCV perceptual comparison confirms PSNR > 32 dB and MSE < 35 on text-masked reference frames.

---

## 10. Dependency Approval Request & Remaining Limitations

### 10.1 Explicit Dependency Approval List
The following dependencies are explicitly requested for addition:

| Package | Type | Justification |
|---|---|---|
| **`zustand`** (`^5.0.0`) | Production | Essential (~1.5kB) state store. Allows high-frequency playhead updates (60Hz) via selector subscriptions without triggering re-render cascades across React components. |
| **`vitest`** (`^5.0.0`) | Dev-dependency | Unified, zero-config TypeScript unit/integration test runner compatible with Vite 8.3.7 (peer vite '^6.4.0 \|\| ^7.0.0 \|\| ^8.0.0'). Shares `vite.config.ts` path aliases and TS settings; replaces fragmented test runners. |
| **`@playwright/test`** (`^1.50.0`) | Dev-dependency | Automated browser UI interaction testing against Chromium (`http://localhost:5173`). Requires ~150MB Chromium browser binary download. |

*(Note: `fast-json-patch` has been eliminated by implementing the invertible Command Pattern in `historyStore.ts`).*

### 10.2 Scope Boundaries & Known Limitations (v1.0)
1. **Keyframe Export Scope**: In v1, real-time keyframe interpolation is fully supported in the frontend preview canvas; backend export evaluates settled keyframe transform values (bezier curve export evaluation is targeted for v2).
2. **Dynamic Live Shaders**: Complex CSS filter shaders (e.g. animated chromatic aberration) render in preview; export renders base transform and color balance.
3. **Nested Sequence Depth**: Recursion supported up to depth 3; deeper recursion blocked by cycle detection. Flattened via track-bounce in export.
4. **Algorithmic Chroma Keying Only**: Deep learning background removal models (rembg/BiRefNet) are explicitly excluded; existing multi-pass chroma keying (`matting_engine.py`) is preserved without regression.
5. **Playwright Plain-Browser Limitation**: Automated E2E tests run in headless Chromium at `http://localhost:5173` with backend running. Electron-only `window.electronAPI` calls (`showOpenProjectDialog`, `showSaveProjectDialog`, native OS file dialogs, frameless titlebar `minimize`/`maximize`/`close`, direct local `.medsub` disk IPC in `frontend/electron/main.cjs` & `preload.cjs`) cannot be automated in plain-browser Playwright and require manual Electron verification documented in `TEST_READY.md`.

---

## 11. Conclusion & Request for Implementation Approval

This plan resolves all 8 review findings, enforces strict Phase 1 serial gating, establishes mathematical layout parity with bottom-center anchor framing, formalizes integer-frame contracts, and delivers an Adobe Premiere Pro-grade multitrack NLE.

**Integrity Declaration**: Zero application source code files have been modified. All findings, schemas, agent responsibilities, task breakdowns, and test specifications are documented and ready.

**Action Required**: We present this `IMPLEMENTATION_PLAN.md` for explicit user approval before any application source code files are modified. Upon approval, Agent 0 will dispatch Agent 1 to begin Phase 1.
