/**
 * MedSub Studio Sequence v2 Data Contracts & Backend Serialization Payloads.
 * Matches IMPLEMENTATION_PLAN.md §4.1-4.3 and §6.3.
 */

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
export type TrackKind =
  | "speaker"
  | "background"
  | "overlay"
  | "motion"
  | "subtitle"
  | "broll"
  | "voice"
  | "music"
  | "sfx";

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

export type KeyframeInterpolation = "linear" | "ease_in" | "ease_out" | "hold";
export type KeyframeProperty = "opacity" | "volume" | "scale" | "pan_x" | "pan_y" | "rotation";

export interface KeyframePoint {
  frame: number;
  value: number;
  interpolation: KeyframeInterpolation;
}

export interface KeyframeTrack {
  property: KeyframeProperty;
  keyframes: KeyframePoint[];
}

export interface ClipEffect {
  id: string;
  type: string;             // 'blur' | 'color_balance' | 'glow' | 'eq'
  enabled: boolean;
  parameters: Record<string, number | string | boolean>;
}

export type ClipMediaType =
  | "video"
  | "image"
  | "audio"
  | "subtitle"
  | "graphic"
  | "nested_sequence";

export type ClipFitMode = "fill" | "fit" | "fit_blur" | "stretch" | "custom";

export interface ClipTransform {
  x: number;                // Percent of sequence canvas width
  y: number;                // Percent of sequence canvas height
  scale: number;
  rotation: number;
  opacity: number;
  fitMode: ClipFitMode;
  panX?: number;
  panY?: number;
  cropTop?: number;
  cropBottom?: number;
  cropLeft?: number;
  cropRight?: number;
}

export type ClipKeyMode = "chroma" | "ai";
export type MatteStatus = "idle" | "queued" | "processing" | "ready" | "error";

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
  groupId?: string;         // Selection grouping id (Ctrl+G)
  layer?: number;           // Stacking order within track
  mediaType: ClipMediaType;
  assetUrl?: string;
  assetPath?: string;
  assetKey?: string;
  themeId?: string;
  nestedSequenceId?: string;// If mediaType === "nested_sequence"
  keyMode?: ClipKeyMode;    // Keying mode for speaker video: 'chroma' (default) or 'ai'
  matteCacheKey?: string;   // SHA-256 matte cache key returned by /api/matte
  matteUrl?: string;        // Streamable /api/media/matte/{key}.mp4 URL for live preview
  matteStatus?: MatteStatus;
  matteProgress?: number;   // 0..1 progress during AI matte generation
  matteJobId?: string;
  matteError?: string;
  aiEdgeRefine?: number;    // -50..50 matte choke/expand
  aiFeather?: number;       // 0..10 matte feather blur
  transform?: ClipTransform;
  visualAdjustments?: Record<string, number | string | boolean>;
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
  style?: any;
  font?: string;
  customFont?: string;
  customFontKey?: string;
  audioFileName?: string;
  srtFileName?: string;
  filePath?: string;
  createdAt?: string;
  updatedAt?: string;
}

export type ToolMode = "select" | "razor" | "roll" | "slip" | "slide" | "hand";

export interface ClipboardPayload {
  clips: TimelineClip[];
  sourceSequenceId: string;
  copiedAtFrame: number;
  cutMode?: boolean;
}

export interface TimelineCommand {
  execute(): void;
  undo(): void;
  description: string;
  sequenceId: string;
}

// --------------------------------------------------------------------------- //
// Backend Serialization Types (matches backend/app/models.py TimelineSpec)
// --------------------------------------------------------------------------- //

export interface SequenceConfigPayload {
  id: string;
  name: string;
  aspect_ratio: AspectRatioPreset;
  width: number;
  height: number;
  fps: number;
  sample_rate: number;
  timecode_drop_frame: boolean;
  total_duration_frames: number;
}

export interface TimelineClipSpecPayload {
  id: string;
  track_id: string;
  startFrame: number;
  endFrame: number;
  sourceIn: number;
  sourceOut: number;
  enabled: boolean;
  media_path?: string | null;
  key_mode?: ClipKeyMode;
  matte_cache_key?: string | null;
  matte_path?: string | null;
  ai_edge_refine?: number;
  ai_feather?: number;
}

export interface TimelineAudioClipSpecPayload extends TimelineClipSpecPayload {
  volume: number;
  fade_in: number;
  fade_out: number;
  muted: boolean;
  solo: boolean;
}

export interface TimelineBackgroundClipSpecPayload extends TimelineClipSpecPayload {
  theme_id: string;
  fit_mode: ClipFitMode;
  scale: number;
  pan_x: number;
  pan_y: number;
  rotation: number;
  opacity: number;
  blur: number;
  dim: number;
  crop_top: number;
  crop_bottom: number;
  crop_left: number;
  crop_right: number;
}

export interface TimelineOverlayClipSpecPayload extends TimelineClipSpecPayload {
  x: number;
  y: number;
  scale: number;
  rotation: number;
  opacity: number;
}

export interface TimelineSpecPayload {
  sequence_config: SequenceConfigPayload;
  speaker_clips: TimelineClipSpecPayload[];
  background_clips: TimelineBackgroundClipSpecPayload[];
  overlay_clips: TimelineOverlayClipSpecPayload[];
  audio_clips: TimelineAudioClipSpecPayload[];
  cues: any[];
  track_visibility: Record<string, boolean>;
}
