import type {
  Sequence,
  SequenceViewState,
  MedSubProject as MedSubProjectV2,
} from "./sequence";

export type { MedSubProjectV2 };

export type AspectRatio = "9:16" | "16:9" | "1:1";
export type TargetLanguage = "darija_mixed" | "ar_fusha" | "fr" | "en";
export type EmphasisType = "normal" | "pop" | "shake_red" | "bounce";
export type MotionGraphicType =
  | "none"
  | "spotlight"
  | "stat_badge"
  | "mistake_stamp"
  | "solution_stamp"
  | "step_badge"
  | "notification_toast"
  | "cta_bio"
  | "cta_follow"
  | "neon_tape";
export type SfxTriggerType = "none" | "whoosh" | "pop" | "cash" | "error" | "click";
export type StudioThemeType =
  | "none"
  | "room_teal_slats"
  | "room_navy_lounge"
  | "room_warm_office"
  | "room_cyber_neon"
  | "obsidian_grid"
  | "emerald_glow"
  | "warm_paper"
  | "crimson_dark"
  | string;

export type GreenScreenPreviewMode = "original" | "extracted_alpha" | "composite" | "split_compare";

export interface BackgroundItem {
  id: string;
  label?: string;
  name?: string;
  category: string;
  badge?: string;
  media_type?: "image" | "video";
  video_url?: string | null;
  preview_url: string;
}

export interface RefinementHistoryItem {
  id: string;
  prompt: string;
  timestamp: string;
  targetScope: "foreground" | "background" | "composition";
  changesApplied: string[];
  previousSettings: Partial<AISettingsConfig>;
  appliedSettings: Partial<AISettingsConfig>;
}

export interface WordTiming {
  word: string;
  start: number;
  end: number;
  confidence?: number;
}

export interface VisualCuePlan {
  cue_index?: number;
  emphasis_type: EmphasisType;
  emoji_or_icon: string;
  broll_query: string;
  motion_graphic: MotionGraphicType;
  graphic_text: string;
  graphic_subtext?: string;
  motion_start?: number;
  motion_end?: number;
  motion_x?: number;
  motion_y?: number;
  motion_scale?: number;
  sfx_trigger: SfxTriggerType;
  sfx_start?: number;
  sfx_end?: number;
  motion_track_id?: string;
  sfx_track_id?: string;
  broll_track_id?: string;
  highlight_color_override?: string;
}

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

export interface BackgroundClipItem {
  id: string;
  track_id?: string;
  asset_key?: string;
  asset_path?: string;
  asset_url?: string;
  theme?: string;
  theme_id: string;
  label: string;
  preview_url?: string;
  media_type?: "image" | "video";
  start: number;
  end: number;
  fit_mode?: "fill" | "fit" | "fit_blur" | "stretch" | "custom" | "cover" | "contain";
  scale?: number;
  pan_x?: number;
  pan_y?: number;
  rotation?: number;
  blur?: number;
  brightness?: number;
  contrast?: number;
  dim?: number;
  opacity?: number;
  cropTop?: number;
  cropBottom?: number;
  cropLeft?: number;
  cropRight?: number;
  crop_top?: number;
  crop_bottom?: number;
  crop_left?: number;
  crop_right?: number;
}

export interface OverlayClipItem {
  id: string;
  track_id?: string;
  asset_key?: string;
  asset_path?: string;
  asset_url?: string;
  label: string;
  preview_url?: string;
  start: number;
  end: number;
  x: number;
  y: number;
  scale: number;
  opacity: number;
}

export interface MusicClipItem {
  id: string;
  track_id?: string;
  asset_key?: string;
  asset_path?: string;
  audio_url?: string;
  label: string;
  url?: string;
  start: number;
  end: number;
  in_point?: number;
  volume: number;
  fade_in: number;
  fade_out: number;
  muted?: boolean;
}

export interface SequenceTrack {
  id: string;
  kind: TrackKind;
  name: string;
  height: number;
  locked: boolean;
  hidden: boolean;
  muted: boolean;
  solo: boolean;
}

export interface BrollClipInfo {
  cue_index: number;
  query: string;
  provider?: string;
  clip_path: string;
  preview_url: string;
  width: number;
  height: number;
  duration: number;
}

export interface CueItem {
  start: number;
  end: number;
  text: string;
  words?: WordTiming[];
  visual_plan?: VisualCuePlan;
  broll_clip_path?: string;
  broll_preview_url?: string;
  track_id?: string;
}

export interface StyleConfig {
  box: string;
  text: string;
  active: string;
  stroke: string;
  width: number;
  radius: number;
  padX: number;
  padY: number;
  size: number;
  y: number;
  bg: string;
  wordsPerLine?: number;
  maxLines?: number;
}

export interface AISettingsConfig {
  targetLanguage: TargetLanguage;
  wordsPerLine?: number;
  maxLines?: number;
  enableKineticText: boolean;
  enableEmojis: boolean;
  enableMotionGraphics: boolean;
  enableSfx: boolean;
  enableBroll: boolean;
  sfxVolumeDb: number;
  enableSmartCut?: boolean;
  enableSpeakerVideo?: boolean;
  enableChromaKey?: boolean;
  enableAutoZoom?: boolean;
  studioTheme?: StudioThemeType;
  // Phase 2: Dedicated Green Screen Extraction Settings
  gsPreviewMode?: GreenScreenPreviewMode;
  gsQualityMode?: "fast" | "balanced" | "high";
  gsSplitPos?: number;
  chromaBlend?: number;
  chromaSpill?: number;
  chromaChoke?: number;
  chromaBlur?: number;
  chromaDenoise?: number;
  foregroundCacheId?: string | null;
  // Phase 3.2: Independent Background Visual, Optical & Transform Controls
  bgBlur?: number;
  bgDepthBlur?: number;
  bgDim?: number;
  bgBrightness?: number;
  bgContrast?: number;
  bgSaturation?: number;
  bgWarmth?: number;
  bgTint?: number;
  bgHighlights?: number;
  bgShadows?: number;
  bgVignette?: number;
  bgColorGrading?: string;
  bgCinematicLighting?: number;
  bgFilmGrain?: number;
  bgScale?: number;
  bgPanX?: number;
  bgPanY?: number;
  bgRotation?: number;
  bgFitMode?: "cover" | "contain" | "fill" | "fit" | "fit_blur" | "stretch";
  bgFitColor?: string;
  bgCropTop?: number;
  bgCropBottom?: number;
  bgCropLeft?: number;
  bgCropRight?: number;
  enableSpeakerShadow?: boolean;
  // Phase 4: AI Scene Matching & Foreground Relighting
  sceneMatchEnabled?: boolean;
  sceneMatchPreset?: string;
  sceneMatchIntensity?: "subtle" | "balanced" | "strong";
  fgBrightness?: number;
  fgContrast?: number;
  fgExposure?: number;
  fgSaturation?: number;
  fgVibrance?: number;
  fgTemperature?: number;
  fgTint?: number;
  fgHighlights?: number;
  fgShadows?: number;
  fgSkinPreserve?: number;
  fgSkinHex?: string;
  fgHighlightColor?: string;
  fgShadowColor?: string;
  fgSplitTone?: number;
  fgLightWrap?: number;
  fgRimLight?: number;
  fgDepthContrast?: number;
  fgShadowOpacity?: number;
  fgShadowBlur?: number;
  fgShadowAngle?: number;
  fgShadowDistance?: number;
  fgScale?: number;
  fgPosX?: number;
  fgPosY?: number;
  fgRotation?: number;
  fgAmbientHex?: string;
  fgAmbientIntensity?: number;
  fgLightSpill?: number;
  fgAtmosphere?: number;
  // Sequence / Canvas Dimensions & FPS
  seqWidth?: number;
  seqHeight?: number;
  seqAspect?: string;
  fps?: number;
  enableAudioMastering?: boolean;
}

export interface MedSubProject {
  schemaVersion?: 1 | 2;
  id: string;
  name: string;
  preset: AspectRatio;
  createdAt: string;
  updatedAt: string;
  fps?: number;
  activeSequenceId?: string;
  sequences?: Sequence[];
  lastViewState?: Record<string, SequenceViewState>;
  cues: CueItem[];
  style: StyleConfig;
  font: string;
  customFont?: string;
  customFontKey?: string;
  audioFileName?: string;
  srtFileName?: string;
  filePath?: string;
  aiSettings?: AISettingsConfig;
  tracks?: SequenceTrack[];
  bgClips?: BackgroundClipItem[];
  overlayClips?: OverlayClipItem[];
  musicClips?: MusicClipItem[];
}

export interface RecentProjectItem {
  id: string;
  name: string;
  preset: AspectRatio;
  updatedAt: string;
  cueCount: number;
  previewText: string;
  filePath?: string;
  data: MedSubProject;
}

export interface ElectronAPI {
  isElectron: boolean;
  minimize: () => Promise<void>;
  maximize: () => Promise<void>;
  close: () => Promise<void>;
  isMaximized?: () => Promise<boolean>;
  showOpenProjectDialog: () => Promise<{ filePath: string; content: MedSubProject } | null>;
  showSaveProjectDialog: (defaultName: string) => Promise<string | null>;
  showOpenMediaDialog?: () => Promise<string | null>;
  showOpenSrtDialog?: () => Promise<{ filePath: string; content: string } | null>;
  getPathForFile?: (file: File) => string | null;
  getAppVersion?: () => Promise<string>;
  getBackendPort?: () => Promise<number>;
  saveFile: (
    filePath: string,
    data: MedSubProject | MedSubProjectV2
  ) => Promise<{ success: boolean; error?: string }>;
  readFile: (filePath: string) => Promise<{ success: boolean; content?: MedSubProject; error?: string }>;
}
