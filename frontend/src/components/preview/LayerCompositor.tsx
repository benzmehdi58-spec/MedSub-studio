import React, { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { LiveChromaCanvas } from "../LiveChromaCanvas";
import {
  computeBackgroundLayout,
  computeOverlayLayout,
  computeSpeakerForegroundLayout,
  computeSubtitleY,
} from "../../utils/normalizedLayout";
import {
  useActiveSequence,
  useSequenceList,
  useSequenceStore,
} from "../../store/sequenceStore";
import { useClips, useTracks } from "../../store/timelineStore";
import { usePlayheadFrame } from "../../store/navigationStore";
import type {
  AISettingsConfig,
  BackgroundItem,
  CueItem,
  GreenScreenPreviewMode,
  StyleConfig,
  WordTiming,
} from "../../types/project";
import type {
  ClipEffect,
  KeyframeProperty,
  KeyframeTrack,
  Sequence,
  TimelineClip,
  TimelineTrack,
} from "../../types/sequence";

export const MAX_NESTED_SEQUENCE_DEPTH = 3 as const;

export interface LiveChromaSettings {
  enabled?: boolean;
  previewMode?: GreenScreenPreviewMode;
  qualityMode?: "fast" | "balanced" | "high";
  splitPos?: number;
  keyColorHex?: string;
  similarity?: number;
  blend?: number;
  spillSuppression?: number;
  edgeChoke?: number;
  edgeBlur?: number;
  denoise?: number;
  enableShadow?: boolean;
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
}

export interface LayerCompositorProps {
  /** Override active sequence (defaults to live active sequence from store). */
  sequence?: Sequence;
  /** Override sequence registry for nested sequence lookup (defaults to sequenceStore). */
  allSequences?: Sequence[];
  /** Override playhead frame (defaults to usePlayheadFrame()). */
  playheadFrame?: number;
  /** Whether playback is currently active (syncs <video> elements). */
  isPlaying?: boolean;
  /** External video element ref for primary speaker clip integration. */
  speakerVideoRef?: React.RefObject<HTMLVideoElement | null>;
  /** Chroma key & foreground relighting config. */
  chromaConfig?: LiveChromaSettings;
  /** Subtitle styling config. */
  subtitleStyle?: Partial<StyleConfig>;
  /** Subtitle font family name. */
  subtitleFont?: string;
  /** Backend API base URL for resolving relative /api/ media paths. */
  apiBase?: string;
  /** Optional catalog of studio backgrounds. */
  backgrounds?: BackgroundItem[];
  /** Optional AI/project settings fallback. */
  aiSettings?: Partial<AISettingsConfig>;
  /** Bypass chroma composite & show raw speaker video. */
  bypassComposite?: boolean;
  /** Pre-known intrinsic dimensions keyed by clip.id or resolved media URL. */
  mediaDimensionsCache?: Record<string, { width: number; height: number }>;
  /** Recursion depth for nested sequences (root = 0, max = 3). */
  depth?: number;
  /** Visited sequence IDs for cycle detection across nested sequences. */
  visitedSequenceIds?: Set<string>;
}

const DEFAULT_SUBTITLE_STYLE: StyleConfig = {
  box: "#FFEB00",
  text: "#FFFFFF",
  active: "#FFFFFF",
  stroke: "#000000",
  width: 7,
  radius: 12,
  padX: 18,
  padY: 8,
  size: 76,
  y: 52,
  bg: "#00FF00",
  wordsPerLine: 4,
  maxLines: 1,
};

/** Bottom-to-top Z-order specification: background -> broll -> speaker -> overlay -> motion -> subtitle */
const TRACK_KIND_Z_PRIORITY: Record<string, number> = {
  background: 0,
  broll: 1,
  speaker: 2,
  overlay: 3,
  motion: 4,
  subtitle: 5,
};

const VIDEO_EXT_RE = /\.(mp4|mov|webm|mkv|avi|m4v)(\?.*)?$/i;
const IMAGE_EXT_RE = /\.(jpg|jpeg|png|webp|gif|bmp)(\?|$)|^data:image\//i;

const STUDIO_THEME_GRADIENTS: Record<string, string> = {
  room_teal_slats:
    "radial-gradient(circle at 30% 25%, #164e63 0%, #0f172a 58%, #070b12 100%)",
  room_scandi_sage:
    "radial-gradient(circle at 50% 30%, #36534b 0%, #1c2824 62%, #0d1311 100%)",
  room_navy_lounge:
    "radial-gradient(circle at 65% 25%, #1e3a5f 0%, #0f172a 60%, #070b14 100%)",
  room_amber_living:
    "radial-gradient(circle at 40% 30%, #6b3e1d 0%, #241710 62%, #0e0906 100%)",
  room_warm_office:
    "radial-gradient(circle at 35% 25%, #5c3a21 0%, #1f1713 60%, #0c0908 100%)",
  room_architect_desk:
    "radial-gradient(circle at 50% 25%, #334155 0%, #111827 65%, #070a0f 100%)",
  room_cyber_neon:
    "radial-gradient(circle at 30% 20%, #3b0764 0%, #0f172a 55%, #050811 100%)",
  obsidian_grid:
    "linear-gradient(135deg, #090d16 0%, #151c2c 50%, #080a10 100%)",
  emerald_glow:
    "radial-gradient(circle at 50% 35%, #065f46 0%, #06281e 55%, #03120e 100%)",
  warm_paper:
    "linear-gradient(160deg, #f8fafc 0%, #e2e8f0 55%, #cbd5e1 100%)",
  crimson_dark:
    "radial-gradient(circle at 45% 30%, #7f1d1d 0%, #2a0a0d 58%, #0e0406 100%)",
};

function isAudioClipOrTrack(clip: TimelineClip, track?: TimelineTrack): boolean {
  if (track) {
    if (
      track.type === "audio" ||
      track.kind === "voice" ||
      track.kind === "music" ||
      track.kind === "sfx"
    ) {
      return true;
    }
  }
  return clip.mediaType === "audio";
}

/**
 * Evaluate a single keyframe track at localClipFrame (playheadFrame - clip.startFrame).
 */
export function interpolateKeyframeValue(
  keyframes: KeyframeTrack[] | undefined,
  property: KeyframeProperty,
  localClipFrame: number,
  fallbackValue: number,
): number {
  if (!keyframes || keyframes.length === 0) return fallbackValue;
  const track = keyframes.find((kt) => kt.property === property);
  if (!track || !track.keyframes || track.keyframes.length === 0) {
    return fallbackValue;
  }

  const sorted = [...track.keyframes].sort((a, b) => a.frame - b.frame);
  if (localClipFrame <= sorted[0].frame) return sorted[0].value;
  if (localClipFrame >= sorted[sorted.length - 1].frame) {
    return sorted[sorted.length - 1].value;
  }

  for (let i = 0; i < sorted.length - 1; i++) {
    const p0 = sorted[i];
    const p1 = sorted[i + 1];
    if (localClipFrame >= p0.frame && localClipFrame <= p1.frame) {
      if (p0.frame === p1.frame || p0.interpolation === "hold") {
        return p0.value;
      }
      const t = (localClipFrame - p0.frame) / (p1.frame - p0.frame);
      let u = t;
      if (p0.interpolation === "ease_in") {
        u = t * t;
      } else if (p0.interpolation === "ease_out") {
        u = 1 - (1 - t) * (1 - t);
      }
      return p0.value + (p1.value - p0.value) * u;
    }
  }

  return fallbackValue;
}

function normalizePercentOrMultiplier(val: number, fallbackPct = 100): number {
  if (!Number.isFinite(val)) return fallbackPct;
  if (val === 0) return 100;
  if (val > 0 && val <= 3) return Math.round(val * 1000) / 10;
  return 100 + val;
}

/**
 * Convert clip effects and visualAdjustments into a preview CSS filter string.
 */
export function buildClipCssFilter(
  effects: ClipEffect[] | undefined,
  visualAdjustments?: Record<string, number | string | boolean>,
  options?: { isBackground?: boolean },
): string {
  const filters: string[] = [];

  if (visualAdjustments) {
    const blurRaw = Number(visualAdjustments.blur ?? 0);
    const depthBlurRaw = Number(visualAdjustments.depthBlur ?? 0);
    const totalBlur = options?.isBackground
      ? (blurRaw + depthBlurRaw * 0.5) * 0.42
      : blurRaw;
    if (Number.isFinite(totalBlur) && totalBlur > 0.05) {
      filters.push(`blur(${totalBlur.toFixed(1)}px)`);
    }

    const dimRaw = Number(visualAdjustments.dim ?? 0);
    const brightRaw = visualAdjustments.brightness;
    const hasBright = brightRaw !== undefined && Number.isFinite(Number(brightRaw));
    const brightBase = hasBright ? normalizePercentOrMultiplier(Number(brightRaw)) : 100;
    const brightPct = Math.max(15, brightBase + (Number.isFinite(dimRaw) ? dimRaw : 0));
    if (Math.abs(brightPct - 100) > 0.5) {
      filters.push(`brightness(${brightPct.toFixed(1)}%)`);
    }

    const contrastRaw = visualAdjustments.contrast;
    if (contrastRaw !== undefined && Number.isFinite(Number(contrastRaw))) {
      const contrastPct = Math.max(25, normalizePercentOrMultiplier(Number(contrastRaw)));
      if (Math.abs(contrastPct - 100) > 0.5) {
        filters.push(`contrast(${contrastPct.toFixed(1)}%)`);
      }
    }

    const satRaw = visualAdjustments.saturation;
    if (satRaw !== undefined && Number.isFinite(Number(satRaw))) {
      const satPct = Math.max(0, normalizePercentOrMultiplier(Number(satRaw)));
      if (Math.abs(satPct - 100) > 0.5) {
        filters.push(`saturate(${satPct.toFixed(1)}%)`);
      }
    }

    const warmthRaw = Number(visualAdjustments.warmth ?? 0);
    const tintRaw = Number(visualAdjustments.tint ?? 0);
    if (warmthRaw > 0.5) {
      filters.push(`sepia(${(warmthRaw * 0.55).toFixed(1)}%)`);
    }
    const hueDeg = (warmthRaw < 0 ? warmthRaw * 0.45 : 0) + tintRaw * 0.4;
    if (Math.abs(hueDeg) > 0.5) {
      filters.push(`hue-rotate(${hueDeg.toFixed(1)}deg)`);
    }
  }

  if (effects && effects.length > 0) {
    for (const ef of effects) {
      if (!ef.enabled) continue;
      const p = ef.parameters ?? {};
      if (ef.type === "blur") {
        const px = Number(p.radius ?? p.blur ?? p.amount ?? 4);
        if (Number.isFinite(px) && px > 0) {
          filters.push(`blur(${px}px)`);
        }
      } else if (ef.type === "glow") {
        const radius = Number(p.radius ?? p.blur ?? 12);
        const color = String(p.color ?? "rgba(255, 235, 0, 0.7)");
        filters.push(`drop-shadow(0 0 ${Math.max(1, radius)}px ${color})`);
      } else if (ef.type === "color_balance" || ef.type === "color") {
        if (p.brightness !== undefined) {
          filters.push(
            `brightness(${Math.max(10, normalizePercentOrMultiplier(Number(p.brightness)))}%)`,
          );
        }
        if (p.contrast !== undefined) {
          filters.push(
            `contrast(${Math.max(10, normalizePercentOrMultiplier(Number(p.contrast)))}%)`,
          );
        }
        if (p.saturation !== undefined || p.saturate !== undefined) {
          const sv = Number(p.saturation ?? p.saturate);
          filters.push(`saturate(${Math.max(0, normalizePercentOrMultiplier(sv))}%)`);
        }
        if (p.hue !== undefined || p.hueRotate !== undefined) {
          filters.push(`hue-rotate(${Number(p.hue ?? p.hueRotate ?? 0)}deg)`);
        }
      } else if (ef.type === "grayscale") {
        filters.push(`grayscale(${Number(p.amount ?? 100)}%)`);
      } else if (ef.type === "sepia") {
        filters.push(`sepia(${Number(p.amount ?? 100)}%)`);
      } else if (ef.type === "invert") {
        filters.push(`invert(${Number(p.amount ?? 100)}%)`);
      } else if (ef.type !== "eq") {
        // Generic shader/effect fallback
        if (p.contrast !== undefined) {
          filters.push(
            `contrast(${Math.max(10, normalizePercentOrMultiplier(Number(p.contrast)))}%)`,
          );
        }
      }
    }
  }

  return filters.join(" ");
}

function resolveRelativeUrl(url: string, cleanBase: string): string {
  if (url.startsWith("/") && !url.startsWith("//")) {
    return `${cleanBase}${url}`;
  }
  if (/^(?:[a-zA-Z]:[\\/]|\\\\)/.test(url)) {
    return `${cleanBase}/api/media/file?path=${encodeURIComponent(url)}`;
  }
  return url;
}

function resolveBackgroundUrl(
  clip: TimelineClip,
  apiBase: string,
  backgrounds?: BackgroundItem[],
): string | null {
  const cleanBase = apiBase.replace(/\/$/, "");
  const raw = clip.assetUrl || clip.assetPath;
  const themeId = clip.themeId || clip.assetKey;
  const matched =
    themeId && themeId !== "none"
      ? backgrounds?.find((b) => b.id === themeId)
      : undefined;

  if (matched?.video_url) {
    const isRawPosterOrMissing =
      !raw ||
      /_poster\.jpg(\?|$)/i.test(raw) ||
      Boolean(
        matched.preview_url &&
          (raw === matched.preview_url || raw.endsWith(matched.preview_url)),
      );
    if (isRawPosterOrMissing) {
      return resolveRelativeUrl(matched.video_url, cleanBase);
    }
  }

  if (raw) {
    return resolveRelativeUrl(raw, cleanBase);
  }

  if (!themeId || themeId === "none") return null;

  if (matched) {
    const candidate = matched.video_url || matched.preview_url;
    if (candidate) {
      return resolveRelativeUrl(candidate, cleanBase);
    }
  }

  if (themeId.startsWith("file:")) {
    return `${cleanBase}/api/backgrounds/file/${themeId.slice(5)}`;
  }
  if (themeId.startsWith("room_")) {
    return `${cleanBase}/api/backgrounds/file/${themeId}.jpg`;
  }
  if (STUDIO_THEME_GRADIENTS[themeId]) {
    // Prefer CSS gradient directly unless assetUrl is explicitly provided
    return null;
  }
  return `${cleanBase}/api/backgrounds/procedural/${themeId}.png`;
}

function resolveGenericMediaUrl(clip: TimelineClip, apiBase: string): string | null {
  const cleanBase = apiBase.replace(/\/$/, "");
  const raw = clip.assetUrl || clip.assetPath;
  if (!raw) return null;
  return resolveRelativeUrl(raw, cleanBase);
}

interface SyncedMediaVideoProps {
  src: string;
  clipSourceTime: number;
  isPlaying: boolean;
  fps: number;
  volume?: number;
  muted?: boolean;
  loop?: boolean;
  className?: string;
  style?: React.CSSProperties;
  externalRef?: React.RefObject<HTMLVideoElement | null>;
  onDimensions?: (w: number, h: number) => void;
  onError?: () => void;
  testId?: string;
  dataAttributes?: Record<string, string | number | undefined>;
}

function computeVideoTargetTime(
  vid: HTMLVideoElement,
  clipSourceTime: number,
  loop: boolean,
): number {
  const raw = Math.max(0, clipSourceTime);
  if (loop && Number.isFinite(vid.duration) && vid.duration > 0) {
    return raw % vid.duration;
  }
  return raw;
}

const SyncedMediaVideo: React.FC<SyncedMediaVideoProps> = ({
  src,
  clipSourceTime,
  isPlaying,
  fps,
  volume = 1,
  muted = true,
  loop = false,
  className,
  style,
  externalRef,
  onDimensions,
  onError,
  testId,
  dataAttributes,
}) => {
  const internalRef = useRef<HTMLVideoElement | null>(null);

  const attachRef = (el: HTMLVideoElement | null) => {
    internalRef.current = el;
    if (externalRef && "current" in externalRef) {
      (externalRef as React.MutableRefObject<HTMLVideoElement | null>).current = el;
    }
  };

  useEffect(() => {
    const vid = internalRef.current;
    if (!vid) return;

    const targetTime = computeVideoTargetTime(vid, clipSourceTime, loop);
    const frameTolerance = 0.5 / Math.max(1, fps);

    if (!isPlaying) {
      if (!vid.paused) {
        vid.pause();
      }
      if (Math.abs(vid.currentTime - targetTime) > frameTolerance) {
        try {
          vid.currentTime = targetTime;
        } catch {
          // Ignore seek errors before metadata loads
        }
      }
    } else {
      if (Math.abs(vid.currentTime - targetTime) > 0.14) {
        try {
          vid.currentTime = targetTime;
        } catch {
          // Ignore seek errors before metadata loads
        }
      }
      if (vid.paused) {
        const playPromise = vid.play();
        if (playPromise && typeof playPromise.catch === "function") {
          playPromise.catch(() => {});
        }
      }
    }
  }, [clipSourceTime, isPlaying, fps, src, loop]);

  useEffect(() => {
    const vid = internalRef.current;
    if (!vid) return;
    vid.volume = Math.max(0, Math.min(1, volume));
  }, [volume]);

  return (
    <video
      ref={attachRef}
      src={src}
      crossOrigin={src && /^https?:\/\//i.test(src) ? "anonymous" : undefined}
      muted={muted}
      loop={loop}
      playsInline
      preload="auto"
      className={className}
      data-testid={testId}
      {...dataAttributes}
      style={style}
      onLoadedMetadata={(e) => {
        const v = e.currentTarget;
        if (v.videoWidth > 0 && v.videoHeight > 0) {
          onDimensions?.(v.videoWidth, v.videoHeight);
        }
        if (!isPlaying) {
          const targetTime = computeVideoTargetTime(v, clipSourceTime, loop);
          const frameTolerance = 0.5 / Math.max(1, fps);
          if (Math.abs(v.currentTime - targetTime) > frameTolerance) {
            try {
              v.currentTime = targetTime;
            } catch {
              // Ignore seek errors
            }
          }
        }
      }}
      onError={onError}
    />
  );
};

function computeCueWordTimings(
  cueText: string,
  cueStartSec: number,
  cueEndSec: number,
  explicitWords?: WordTiming[],
): { word: string; start: number; end: number }[] {
  const tokens = cueText.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  const safeStart = Number.isFinite(cueStartSec) ? cueStartSec : 0;
  const safeEnd = Math.max(safeStart + 0.05, Number.isFinite(cueEndSec) ? cueEndSec : safeStart + 1);

  if (
    explicitWords &&
    explicitWords.length === tokens.length &&
    explicitWords.every(
      (w) => typeof w.start === "number" && typeof w.end === "number",
    )
  ) {
    return tokens.map((tok, i) => ({
      word: tok,
      start: explicitWords[i].start,
      end: Math.max(explicitWords[i].start + 0.01, explicitWords[i].end),
    }));
  }

  const totalDur = Math.max(0.05, safeEnd - safeStart);
  const weights = tokens.map((w) => {
    const stripped = w.replace(/[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g, "");
    const alnum = Array.from(stripped).filter((ch) => /[\p{L}\p{N}]/u.test(ch)).length;
    return Math.max(2.0, Math.pow(Math.max(1, alnum), 0.85));
  });
  const totalWeight = weights.reduce((a, b) => a + b, 0) || tokens.length;

  let cursor = safeStart;
  return tokens.map((tok, i) => {
    const span = totalDur * (weights[i] / totalWeight);
    const end = i === tokens.length - 1 ? safeEnd : cursor + span;
    const item = { word: tok, start: cursor, end };
    cursor = end;
    return item;
  });
}

function getActiveWordIndex(
  timings: { word: string; start: number; end: number }[],
  currentTimeSec: number,
): number {
  if (timings.length <= 1) return 0;
  if (currentTimeSec <= timings[0].start) return 0;
  for (let i = 0; i < timings.length; i++) {
    if (currentTimeSec < timings[i].end || i === timings.length - 1) {
      return i;
    }
  }
  return timings.length - 1;
}

function wrapSubtitleTokens(
  timings: { word: string; start: number; end: number }[],
  wordsPerLine: number,
  maxLines: number,
): { word: string; globalIndex: number }[][] {
  if (timings.length === 0) return [];
  const wpl = Math.max(1, Math.round(wordsPerLine || 4));
  const ml = Math.max(1, Math.round(maxLines || 1));

  if (ml === 1) {
    return [timings.map((t, idx) => ({ word: t.word, globalIndex: idx }))];
  }

  const lines: { word: string; globalIndex: number }[][] = [];
  for (let i = 0; i < timings.length; i += wpl) {
    if (lines.length >= ml - 1) {
      lines.push(
        timings.slice(i).map((t, offset) => ({
          word: t.word,
          globalIndex: i + offset,
        })),
      );
      break;
    }
    lines.push(
      timings.slice(i, i + wpl).map((t, offset) => ({
        word: t.word,
        globalIndex: i + offset,
      })),
    );
  }
  return lines;
}

function renderCroppedMediaElement(
  mediaEl: React.ReactNode,
  cropTop: number,
  cropBottom: number,
  cropLeft: number,
  cropRight: number,
): React.ReactNode {
  const hasCrop = cropTop > 0 || cropBottom > 0 || cropLeft > 0 || cropRight > 0;
  if (!hasCrop) return mediaEl;

  const effWFrac = Math.max(0.02, 1 - (cropLeft + cropRight) / 100);
  const effHFrac = Math.max(0.02, 1 - (cropTop + cropBottom) / 100);

  return (
    <div
      style={{
        position: "relative",
        width: `${(100 / effWFrac).toFixed(4)}%`,
        height: `${(100 / effHFrac).toFixed(4)}%`,
        left: `-${((cropLeft / 100) / effWFrac * 100).toFixed(4)}%`,
        top: `-${((cropTop / 100) / effHFrac * 100).toFixed(4)}%`,
      }}
    >
      {mediaEl}
    </div>
  );
}

interface SpeakerLayerItemProps {
  clip: TimelineClip;
  mediaUrl: string;
  clipSourceTime: number;
  isPlaying: boolean;
  fps: number;
  seqW: number;
  seqH: number;
  effectiveScale: number;
  effectivePanX: number;
  effectivePanY: number;
  effectiveRotation: number;
  effectiveOpacity: number;
  effectiveVolume: number;
  cssFilter: string;
  zIndex: number;
  apiBase: string;
  bypassComposite?: boolean;
  chromaEnabled: boolean;
  gsMode: GreenScreenPreviewMode;
  chromaConfig?: LiveChromaSettings;
  aiSettings?: Partial<AISettingsConfig>;
  speakerLayout: ReturnType<typeof computeSpeakerForegroundLayout>;
  externalRef?: React.RefObject<HTMLVideoElement | null>;
  onDimensions: (w: number, h: number) => void;
}

const SpeakerLayerItem: React.FC<SpeakerLayerItemProps> = ({
  clip,
  mediaUrl,
  clipSourceTime,
  isPlaying,
  fps,
  seqW,
  seqH,
  effectiveScale,
  effectivePanX,
  effectivePanY,
  effectiveRotation,
  effectiveOpacity,
  effectiveVolume,
  cssFilter,
  zIndex,
  apiBase,
  bypassComposite,
  chromaEnabled,
  gsMode,
  chromaConfig,
  aiSettings,
  speakerLayout,
  externalRef,
  onDimensions,
}) => {
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const matteVideoRef = useRef<HTMLVideoElement | null>(null);

  const forwardRef = (node: HTMLVideoElement | null) => {
    localVideoRef.current = node;
    if (externalRef && "current" in externalRef) {
      (externalRef as React.MutableRefObject<HTMLVideoElement | null>).current = node;
    }
  };

  const cleanBase = apiBase.replace(/\/$/, "");
  const clipKeyMode = clip.keyMode === "ai" ? "ai" : "chroma";
  const rawMatteUrl =
    clip.matteUrl ||
    (clip.matteCacheKey ? `/api/media/matte/${clip.matteCacheKey}.mp4` : null);
  const resolvedMatteUrl = rawMatteUrl
    ? resolveRelativeUrl(rawMatteUrl, cleanBase)
    : null;
  const canvasKeyEnabled =
    !bypassComposite &&
    gsMode !== "original" &&
    (clipKeyMode === "ai" ? Boolean(resolvedMatteUrl) : chromaEnabled);

  return (
    <Fragment>
      <SyncedMediaVideo
        src={mediaUrl}
        clipSourceTime={clipSourceTime}
        isPlaying={isPlaying}
        fps={fps}
        volume={effectiveVolume}
        muted={true}
        externalRef={{
          get current() {
            return localVideoRef.current;
          },
          set current(node: HTMLVideoElement | null) {
            forwardRef(node);
          },
        }}
        testId={
          canvasKeyEnabled
            ? `speaker-source-video-${clip.id}`
            : `layer-speaker-${clip.id}`
        }
        dataAttributes={{
          "data-clip-id": clip.id,
          "data-track-kind": "speaker",
          "data-anchor": "0.5,1.0",
          "data-key-mode": clipKeyMode,
        }}
        onDimensions={onDimensions}
        style={
          canvasKeyEnabled
            ? {
                position: "absolute",
                inset: 0,
                width: "100%",
                height: "100%",
                objectFit: "contain",
                opacity: 0,
                zIndex,
                pointerEvents: "none",
              }
            : {
                position: "absolute",
                left: "50%",
                bottom: 0,
                width: `${speakerLayout.baseW}px`,
                height: `${speakerLayout.baseH}px`,
                transformOrigin: speakerLayout.cssTransformOrigin,
                transform: speakerLayout.cssTransform,
                objectFit: "contain",
                opacity: effectiveOpacity,
                filter: cssFilter || undefined,
                zIndex,
                pointerEvents: "none",
              }
        }
      />
      {clipKeyMode === "ai" && resolvedMatteUrl && canvasKeyEnabled && (
        <SyncedMediaVideo
          src={resolvedMatteUrl}
          clipSourceTime={clipSourceTime}
          isPlaying={isPlaying}
          fps={fps}
          volume={0}
          muted={true}
          externalRef={matteVideoRef}
          testId={`speaker-matte-video-${clip.id}`}
          dataAttributes={{
            "data-clip-id": clip.id,
            "data-track-kind": "speaker-matte",
          }}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            objectFit: "contain",
            opacity: 0,
            zIndex,
            pointerEvents: "none",
          }}
        />
      )}
      {canvasKeyEnabled && (
        <LiveChromaCanvas
          videoRef={localVideoRef}
          enabled={canvasKeyEnabled}
          keyMode={clipKeyMode}
          matteVideoRef={matteVideoRef}
          matteUrl={resolvedMatteUrl ?? undefined}
          aiEdgeRefine={clip.aiEdgeRefine ?? 0}
          aiFeather={clip.aiFeather ?? 0}
          sequenceWidth={seqW}
          sequenceHeight={seqH}
          useBottomCenterAnchor={true}
          previewMode={gsMode}
          qualityMode={
            chromaConfig?.qualityMode ?? aiSettings?.gsQualityMode ?? "high"
          }
          splitPos={chromaConfig?.splitPos ?? aiSettings?.gsSplitPos ?? 50}
          keyColorHex={chromaConfig?.keyColorHex ?? "auto"}
          similarity={chromaConfig?.similarity ?? 0.18}
          blend={chromaConfig?.blend ?? aiSettings?.chromaBlend ?? 0.05}
          spillSuppression={
            chromaConfig?.spillSuppression ?? aiSettings?.chromaSpill ?? 0.85
          }
          edgeChoke={chromaConfig?.edgeChoke ?? aiSettings?.chromaChoke ?? 18}
          edgeBlur={chromaConfig?.edgeBlur ?? aiSettings?.chromaBlur ?? 0.6}
          denoise={chromaConfig?.denoise ?? aiSettings?.chromaDenoise ?? 1.5}
          enableShadow={
            chromaConfig?.enableShadow ?? aiSettings?.enableSpeakerShadow ?? true
          }
          zoomScale={1.0}
          fgScale={effectiveScale}
          fgPosX={effectivePanX}
          fgPosY={effectivePanY}
          fgRotation={effectiveRotation}
          fgBrightness={chromaConfig?.fgBrightness ?? aiSettings?.fgBrightness ?? 0}
          fgContrast={chromaConfig?.fgContrast ?? aiSettings?.fgContrast ?? 0}
          fgExposure={chromaConfig?.fgExposure ?? aiSettings?.fgExposure ?? 0}
          fgSaturation={chromaConfig?.fgSaturation ?? aiSettings?.fgSaturation ?? 0}
          fgVibrance={chromaConfig?.fgVibrance ?? aiSettings?.fgVibrance ?? 0}
          fgTemperature={
            chromaConfig?.fgTemperature ?? aiSettings?.fgTemperature ?? 0
          }
          fgTint={chromaConfig?.fgTint ?? aiSettings?.fgTint ?? 0}
          fgHighlights={chromaConfig?.fgHighlights ?? aiSettings?.fgHighlights ?? 0}
          fgShadows={chromaConfig?.fgShadows ?? aiSettings?.fgShadows ?? 0}
          fgSkinPreserve={
            chromaConfig?.fgSkinPreserve ?? aiSettings?.fgSkinPreserve ?? 80
          }
          fgHighlightColor={
            chromaConfig?.fgHighlightColor ??
            aiSettings?.fgHighlightColor ??
            "#FFFFFF"
          }
          fgShadowColor={
            chromaConfig?.fgShadowColor ?? aiSettings?.fgShadowColor ?? "#000000"
          }
          fgSplitTone={chromaConfig?.fgSplitTone ?? aiSettings?.fgSplitTone ?? 0}
          fgLightWrap={chromaConfig?.fgLightWrap ?? aiSettings?.fgLightWrap ?? 0}
          fgRimLight={chromaConfig?.fgRimLight ?? aiSettings?.fgRimLight ?? 0}
          fgDepthContrast={
            chromaConfig?.fgDepthContrast ?? aiSettings?.fgDepthContrast ?? 0
          }
          fgShadowOpacity={
            chromaConfig?.fgShadowOpacity ?? aiSettings?.fgShadowOpacity ?? 35
          }
          fgShadowBlur={
            chromaConfig?.fgShadowBlur ?? aiSettings?.fgShadowBlur ?? 18
          }
          fgShadowAngle={
            chromaConfig?.fgShadowAngle ?? aiSettings?.fgShadowAngle ?? 115
          }
          fgShadowDistance={
            chromaConfig?.fgShadowDistance ?? aiSettings?.fgShadowDistance ?? 12
          }
          fgAmbientHex={
            chromaConfig?.fgAmbientHex ?? aiSettings?.fgAmbientHex ?? "#247A84"
          }
          fgAmbientIntensity={
            chromaConfig?.fgAmbientIntensity ??
            aiSettings?.fgAmbientIntensity ??
            18
          }
          fgLightSpill={chromaConfig?.fgLightSpill ?? aiSettings?.fgLightSpill ?? 0}
          fgAtmosphere={chromaConfig?.fgAtmosphere ?? aiSettings?.fgAtmosphere ?? 0}
          displayStyle={{
            zIndex,
            opacity: effectiveOpacity,
            filter: cssFilter || undefined,
            transition: isPlaying ? undefined : "none",
          }}
        />
      )}
    </Fragment>
  );
};

/**
 * Evaluates active sequence tracks/clips at playheadFrame and composites all layers
 * strictly per NormalizedSequenceLayout v1.0.0.
 */
export const LayerCompositor: React.FC<LayerCompositorProps> = ({
  sequence: sequenceProp,
  allSequences: allSequencesProp,
  playheadFrame: playheadFrameProp,
  isPlaying = false,
  speakerVideoRef,
  chromaConfig,
  subtitleStyle,
  subtitleFont = "Cairo",
  apiBase = "",
  backgrounds,
  aiSettings,
  bypassComposite = false,
  mediaDimensionsCache,
  depth = 0,
  visitedSequenceIds,
}) => {
  const storeActiveSeq = useActiveSequence();
  const storeSequences = useSequenceList();
  const hydratedSequenceId = useSequenceStore((s) => s.hydratedSequenceId);
  const storeTracks = useTracks();
  const storeClips = useClips();
  const storePlayhead = usePlayheadFrame();

  const sequence = useMemo(() => {
    if (sequenceProp) return sequenceProp;
    if (!storeActiveSeq) return undefined;
    if (hydratedSequenceId === storeActiveSeq.id) {
      return {
        ...storeActiveSeq,
        tracks: storeTracks,
        clips: storeClips,
      };
    }
    return storeActiveSeq;
  }, [sequenceProp, storeActiveSeq, hydratedSequenceId, storeTracks, storeClips]);

  const allSequences = allSequencesProp ?? storeSequences;
  const playheadFrame = playheadFrameProp ?? storePlayhead;

  const [measuredDims, setMeasuredDims] = useState<
    Record<string, { width: number; height: number }>
  >({});
  const [failedMediaKeys, setFailedMediaKeys] = useState<Record<string, boolean>>({});

  const registerDims = (key: string, width: number, height: number) => {
    if (width <= 0 || height <= 0) return;
    setMeasuredDims((prev) => {
      const curr = prev[key];
      if (curr && curr.width === width && curr.height === height) return prev;
      return { ...prev, [key]: { width, height } };
    });
  };

  const mergedStyle: StyleConfig = {
    ...DEFAULT_SUBTITLE_STYLE,
    ...(subtitleStyle ?? {}),
  };

  const seqW = Math.max(1, Math.round(sequence?.config.width ?? 1080));
  const seqH = Math.max(1, Math.round(sequence?.config.height ?? 1920));
  const fps = Math.max(1, Math.round(sequence?.config.fps ?? 30));
  const currentTimeSec = playheadFrame / fps;

  const currentVisited = useMemo(() => {
    const next = new Set<string>(visitedSequenceIds ? Array.from(visitedSequenceIds) : []);
    if (sequence?.id) next.add(sequence.id);
    return next;
  }, [visitedSequenceIds, sequence?.id]);

  const activeLayers = useMemo(() => {
    if (!sequence) return [];
    const trackById = new Map<string, TimelineTrack>(
      sequence.tracks.map((t) => [t.id, t]),
    );

    const visibleItems: {
      clip: TimelineClip;
      track: TimelineTrack | undefined;
      kind: string;
      zPriority: number;
      trackIndex: number;
      clipLayer: number;
      order: number;
    }[] = [];

    sequence.clips.forEach((clip, order) => {
      if (!clip.enabled) return;
      if (clip.endFrame <= clip.startFrame) return;
      if (playheadFrame < clip.startFrame || playheadFrame >= clip.endFrame) return;

      const track = trackById.get(clip.trackId);
      if (track?.hidden) return;
      if (isAudioClipOrTrack(clip, track)) return;

      const inferredKind =
        track?.kind ??
        (clip.mediaType === "subtitle"
          ? "subtitle"
          : clip.mediaType === "graphic"
            ? "overlay"
            : "overlay");

      const zPriority = TRACK_KIND_Z_PRIORITY[inferredKind] ?? 3;
      visibleItems.push({
        clip,
        track,
        kind: inferredKind,
        zPriority,
        trackIndex: track?.index ?? 0,
        clipLayer: clip.layer ?? 0,
        order,
      });
    });

    visibleItems.sort((a, b) => {
      if (a.zPriority !== b.zPriority) return a.zPriority - b.zPriority;
      if (a.trackIndex !== b.trackIndex) return a.trackIndex - b.trackIndex;
      if (a.clipLayer !== b.clipLayer) return a.clipLayer - b.clipLayer;
      if (a.clip.startFrame !== b.clip.startFrame) {
        return a.clip.startFrame - b.clip.startFrame;
      }
      return a.order - b.order;
    });

    return visibleItems;
  }, [sequence, playheadFrame]);

  if (!sequence) return null;

  const gsMode = chromaConfig?.previewMode ?? aiSettings?.gsPreviewMode ?? "composite";
  const chromaEnabled =
    !bypassComposite &&
    Boolean(chromaConfig?.enabled ?? aiSettings?.enableChromaKey) &&
    gsMode !== "original";

  const hasActiveBgClip = activeLayers.some((item) => item.kind === "background");
  const bgTrackHidden = sequence.tracks.some(
    (t) => t.kind === "background" && t.hidden,
  );
  const fallbackStudioTheme = aiSettings?.studioTheme;
  const shouldRenderFallbackTheme =
    !hasActiveBgClip &&
    !bgTrackHidden &&
    !bypassComposite &&
    gsMode !== "extracted_alpha" &&
    gsMode !== "original" &&
    Boolean(fallbackStudioTheme && fallbackStudioTheme !== "none");

  return (
    <div
      data-testid="layer-compositor"
      data-sequence-id={sequence.id}
      data-playhead-frame={playheadFrame}
      data-depth={depth}
      style={{
        position: "relative",
        width: `${seqW}px`,
        height: `${seqH}px`,
        overflow: "hidden",
      }}
    >
      {/* Fallback Studio Theme when sequence has no explicit background clip */}
      {shouldRenderFallbackTheme && fallbackStudioTheme && (
        <div
          data-testid="compositor-studio-fallback"
          data-theme-id={fallbackStudioTheme}
          style={{
            position: "absolute",
            inset: 0,
            zIndex: 0,
            background:
              STUDIO_THEME_GRADIENTS[fallbackStudioTheme] ??
              STUDIO_THEME_GRADIENTS.room_teal_slats,
            pointerEvents: "none",
          }}
        />
      )}

      {activeLayers.map(({ clip, track, kind }, renderIdx) => {
        const localFrame = Math.max(0, playheadFrame - clip.startFrame);
        const clipSourceTime =
          (clip.sourceIn || 0) + localFrame / fps;
        const zIndex = (TRACK_KIND_Z_PRIORITY[kind] ?? 3) * 100 + renderIdx + 1;

        const effectiveOpacity = Math.max(
          0,
          Math.min(
            1,
            (() => {
              const rawOp = interpolateKeyframeValue(
                clip.keyframes,
                "opacity",
                localFrame,
                clip.transform?.opacity ?? 1.0,
              );
              return rawOp > 1.0 ? rawOp / 100.0 : rawOp;
            })(),
          ),
        );
        const effectiveScale = Math.max(
          0.05,
          interpolateKeyframeValue(
            clip.keyframes,
            "scale",
            localFrame,
            clip.transform?.scale ?? (kind === "speaker" ? aiSettings?.fgScale ?? 1.0 : 1.0),
          ),
        );
        const effectivePanX = interpolateKeyframeValue(
          clip.keyframes,
          "pan_x",
          localFrame,
          clip.transform?.panX ?? (kind === "speaker" ? aiSettings?.fgPosX ?? 0 : 0),
        );
        const effectivePanY = interpolateKeyframeValue(
          clip.keyframes,
          "pan_y",
          localFrame,
          clip.transform?.panY ?? (kind === "speaker" ? aiSettings?.fgPosY ?? 0 : 0),
        );
        const effectiveRotation = interpolateKeyframeValue(
          clip.keyframes,
          "rotation",
          localFrame,
          clip.transform?.rotation ?? (kind === "speaker" ? aiSettings?.fgRotation ?? 0 : 0),
        );
        const effectiveVolume = Math.max(
          0,
          Math.min(
            1,
            interpolateKeyframeValue(
              clip.keyframes,
              "volume",
              localFrame,
              clip.audioGain ?? 1.0,
            ),
          ),
        );

        const isBackgroundLike = kind === "background" || kind === "broll";
        const cssFilter = buildClipCssFilter(clip.effects, clip.visualAdjustments, {
          isBackground: isBackgroundLike,
        });

        const dimLookup =
          measuredDims[clip.id] ??
          (clip.assetUrl ? mediaDimensionsCache?.[clip.assetUrl] : undefined) ??
          mediaDimensionsCache?.[clip.id];

        // -----------------------------------------------------------------
        // 1. Nested Sequence Clip
        // -----------------------------------------------------------------
        if (clip.mediaType === "nested_sequence") {
          const targetId = clip.nestedSequenceId;
          const nextDepth = depth + 1;
          let errorReason: string | null = null;

          if (!targetId) {
            errorReason = "Missing nested sequence ID";
          } else if (currentVisited.has(targetId)) {
            errorReason = `Cycle detected (${targetId})`;
          } else if (nextDepth > MAX_NESTED_SEQUENCE_DEPTH) {
            errorReason = `Max recursion depth (${MAX_NESTED_SEQUENCE_DEPTH}) exceeded`;
          }

          const targetSeq = targetId
            ? allSequences.find((s) => s.id === targetId)
            : undefined;
          if (!errorReason && !targetSeq) {
            errorReason = `Sequence not found (${targetId})`;
          }

          if (errorReason || !targetSeq) {
            return (
              <div
                key={clip.id}
                data-testid="nested-sequence-error"
                data-clip-id={clip.id}
                data-nested-error={errorReason}
                style={{
                  position: "absolute",
                  inset: "12%",
                  zIndex,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  border: "2px dashed #ef4444",
                  borderRadius: 10,
                  background: "rgba(127, 29, 29, 0.72)",
                  color: "#fecaca",
                  fontSize: Math.max(14, Math.round(seqW * 0.022)),
                  fontWeight: 700,
                  padding: 16,
                  textAlign: "center",
                  pointerEvents: "none",
                }}
              >
                {errorReason}
              </div>
            );
          }

          const nestedW = Math.max(1, targetSeq.config.width || seqW);
          const nestedH = Math.max(1, targetSeq.config.height || seqH);
          const nestedFps = Math.max(1, targetSeq.config.fps || fps);
          const nestedFrame = Math.max(0, Math.round(clipSourceTime * nestedFps));
          const nestedLayout = computeBackgroundLayout({
            srcW: nestedW,
            srcH: nestedH,
            seqW,
            seqH,
            fitMode: clip.transform?.fitMode ?? "fit",
            userScale: effectiveScale,
            panX: effectivePanX,
            panY: effectivePanY,
            rotationDeg: effectiveRotation,
            cropTop: clip.transform?.cropTop ?? 0,
            cropBottom: clip.transform?.cropBottom ?? 0,
            cropLeft: clip.transform?.cropLeft ?? 0,
            cropRight: clip.transform?.cropRight ?? 0,
          });

          const nestedScaleX = nestedLayout.fittedW / nestedW;
          const nestedScaleY = nestedLayout.fittedH / nestedH;
          const nextVisited = new Set(currentVisited);
          nextVisited.add(targetSeq.id);

          return (
            <div
              key={clip.id}
              data-testid={`layer-nested-${clip.id}`}
              data-clip-id={clip.id}
              data-nested-sequence-id={targetSeq.id}
              data-nested-depth={nextDepth}
              style={{
                position: "absolute",
                left: 0,
                top: 0,
                width: `${nestedLayout.fittedW}px`,
                height: `${nestedLayout.fittedH}px`,
                transformOrigin: nestedLayout.cssTransformOrigin,
                transform: nestedLayout.cssTransform,
                opacity: effectiveOpacity,
                filter: cssFilter || undefined,
                overflow: "hidden",
                zIndex,
                pointerEvents: "none",
              }}
            >
              <div
                style={{
                  width: `${nestedW}px`,
                  height: `${nestedH}px`,
                  transformOrigin: "0 0",
                  transform: `scale(${nestedScaleX}, ${nestedScaleY})`,
                }}
              >
                <LayerCompositor
                  sequence={targetSeq}
                  allSequences={allSequences}
                  playheadFrame={nestedFrame}
                  isPlaying={isPlaying}
                  chromaConfig={chromaConfig}
                  subtitleStyle={subtitleStyle}
                  subtitleFont={subtitleFont}
                  apiBase={apiBase}
                  backgrounds={backgrounds}
                  aiSettings={aiSettings}
                  bypassComposite={bypassComposite}
                  mediaDimensionsCache={mediaDimensionsCache}
                  depth={nextDepth}
                  visitedSequenceIds={nextVisited}
                />
              </div>
            </div>
          );
        }

        // -----------------------------------------------------------------
        // 2. Background & B-Roll Clips (Normalized Background Optics)
        // -----------------------------------------------------------------
        if (kind === "background" || kind === "broll") {
          if (
            kind === "background" &&
            (gsMode === "extracted_alpha" || gsMode === "original")
          ) {
            return null;
          }

          const mediaUrl =
            kind === "background"
              ? resolveBackgroundUrl(clip, apiBase, backgrounds)
              : resolveGenericMediaUrl(clip, apiBase);
          const mediaFailureKey = `${clip.id}:${mediaUrl ?? ""}`;
          const mediaFailed = Boolean(failedMediaKeys[mediaFailureKey]);
          const isExplicitImage = Boolean(
            mediaUrl &&
              (IMAGE_EXT_RE.test(mediaUrl) ||
                mediaUrl.includes("/api/backgrounds/procedural/")),
          );
          const isExplicitVideo = Boolean(mediaUrl && VIDEO_EXT_RE.test(mediaUrl));
          const isVideoMedia =
            isExplicitVideo || (!isExplicitImage && clip.mediaType === "video");

          const srcW = dimLookup?.width ?? seqW;
          const srcH = dimLookup?.height ?? seqH;
          const cropTop = clip.transform?.cropTop ?? 0;
          const cropBottom = clip.transform?.cropBottom ?? 0;
          const cropLeft = clip.transform?.cropLeft ?? 0;
          const cropRight = clip.transform?.cropRight ?? 0;

          const bgLayout = computeBackgroundLayout({
            srcW,
            srcH,
            seqW,
            seqH,
            fitMode: clip.transform?.fitMode ?? (kind === "background" ? aiSettings?.bgFitMode ?? "fill" : "fill"),
            userScale: effectiveScale,
            panX: effectivePanX,
            panY: effectivePanY,
            rotationDeg: effectiveRotation,
            cropTop,
            cropBottom,
            cropLeft,
            cropRight,
          });

          const themeGradient =
            (clip.themeId && STUDIO_THEME_GRADIENTS[clip.themeId]) ||
            (clip.assetKey && STUDIO_THEME_GRADIENTS[clip.assetKey]) ||
            STUDIO_THEME_GRADIENTS.room_teal_slats;

          const renderMediaContent = (isBlurBackdrop: boolean) => {
            if (!mediaUrl || mediaFailed) {
              return (
                <div
                  data-theme-gradient={clip.themeId || clip.assetKey || "default"}
                  style={{
                    width: "100%",
                    height: "100%",
                    background: themeGradient,
                  }}
                />
              );
            }

            if (isVideoMedia) {
              return (
                <SyncedMediaVideo
                  src={mediaUrl}
                  clipSourceTime={clipSourceTime}
                  isPlaying={isPlaying}
                  fps={fps}
                  volume={effectiveVolume}
                  muted={true}
                  loop={kind === "background"}
                  style={{
                    width: "100%",
                    height: "100%",
                    objectFit: "fill",
                    display: "block",
                  }}
                  onDimensions={
                    isBlurBackdrop
                      ? undefined
                      : (w, h) => registerDims(clip.id, w, h)
                  }
                  onError={() => {
                    setFailedMediaKeys((prev) =>
                      prev[mediaFailureKey] ? prev : { ...prev, [mediaFailureKey]: true },
                    );
                  }}
                />
              );
            }

            return (
              <img
                src={mediaUrl}
                alt={clip.name}
                style={{
                  width: "100%",
                  height: "100%",
                  objectFit: "fill",
                  display: "block",
                }}
                onLoad={(e) => {
                  if (!isBlurBackdrop) {
                    registerDims(
                      clip.id,
                      e.currentTarget.naturalWidth,
                      e.currentTarget.naturalHeight,
                    );
                  }
                }}
                onError={() => {
                  setFailedMediaKeys((prev) =>
                    prev[mediaFailureKey] ? prev : { ...prev, [mediaFailureKey]: true },
                  );
                }}
              />
            );
          };

          const vigPct = Number(clip.visualAdjustments?.vignette ?? 0);

          return (
            <Fragment key={clip.id}>
              {bgLayout.fitMode === "fit" && kind === "background" && (
                <div
                  data-testid={`bg-fit-matte-${clip.id}`}
                  style={{
                    position: "absolute",
                    inset: 0,
                    zIndex,
                    backgroundColor: aiSettings?.bgFitColor || "#0A0C12",
                    pointerEvents: "none",
                  }}
                />
              )}

              {bgLayout.blurLayer && (
                <div
                  data-testid={`layer-bg-blur-${clip.id}`}
                  data-fit-mode={bgLayout.fitMode}
                  data-blur-sigma={bgLayout.blurLayer.sigma}
                  style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    width: `${bgLayout.blurLayer.fittedW}px`,
                    height: `${bgLayout.blurLayer.fittedH}px`,
                    transformOrigin: bgLayout.blurLayer.cssTransformOrigin,
                    transform: bgLayout.blurLayer.cssTransform,
                    overflow: "hidden",
                    opacity: effectiveOpacity,
                    filter: `blur(${bgLayout.blurLayer.sigma}px) ${cssFilter}`.trim(),
                    zIndex,
                    pointerEvents: "none",
                  }}
                >
                  {renderCroppedMediaElement(
                    renderMediaContent(true),
                    cropTop,
                    cropBottom,
                    cropLeft,
                    cropRight,
                  )}
                </div>
              )}

              <div
                data-testid={`layer-${kind}-${clip.id}`}
                data-clip-id={clip.id}
                data-track-kind={kind}
                data-fit-mode={bgLayout.fitMode}
                data-anchor="0.5,0.5"
                style={{
                  position: "absolute",
                  left: 0,
                  top: 0,
                  width: `${bgLayout.fittedW}px`,
                  height: `${bgLayout.fittedH}px`,
                  transformOrigin: bgLayout.cssTransformOrigin,
                  transform: bgLayout.cssTransform,
                  overflow: "hidden",
                  opacity: effectiveOpacity,
                  filter: cssFilter || undefined,
                  zIndex,
                  pointerEvents: "none",
                }}
              >
                {renderCroppedMediaElement(
                  renderMediaContent(false),
                  cropTop,
                  cropBottom,
                  cropLeft,
                  cropRight,
                )}
              </div>

              {vigPct > 0 && (
                <div
                  style={{
                    position: "absolute",
                    inset: 0,
                    zIndex,
                    pointerEvents: "none",
                    background: `radial-gradient(circle at 50% 45%, transparent 45%, rgba(0,0,0,${Math.min(0.88, vigPct / 115).toFixed(2)}) 100%)`,
                  }}
                />
              )}
            </Fragment>
          );
        }

        // -----------------------------------------------------------------
        // 3. Keyed Speaker Layer (Bottom-Center Anchor 0.5, 1.0)
        // -----------------------------------------------------------------
        if (kind === "speaker") {
          const mediaUrl = resolveGenericMediaUrl(clip, apiBase);
          if (!mediaUrl) return null;

          const srcW = dimLookup?.width ?? seqW;
          const srcH = dimLookup?.height ?? seqH;
          const speakerLayout = computeSpeakerForegroundLayout({
            srcW,
            srcH,
            seqW,
            seqH,
            fgScale: effectiveScale,
            panX: effectivePanX,
            panY: effectivePanY,
            rotationDeg: effectiveRotation,
          });

          const useExternalRef =
            speakerVideoRef &&
            activeLayers.find((l) => l.kind === "speaker")?.clip.id === clip.id;

          return (
            <SpeakerLayerItem
              key={clip.id}
              clip={clip}
              mediaUrl={mediaUrl}
              clipSourceTime={clipSourceTime}
              isPlaying={isPlaying}
              fps={fps}
              seqW={seqW}
              seqH={seqH}
              effectiveScale={effectiveScale}
              effectivePanX={effectivePanX}
              effectivePanY={effectivePanY}
              effectiveRotation={effectiveRotation}
              effectiveOpacity={effectiveOpacity}
              effectiveVolume={effectiveVolume}
              cssFilter={cssFilter}
              zIndex={zIndex}
              apiBase={apiBase}
              bypassComposite={bypassComposite}
              chromaEnabled={chromaEnabled}
              gsMode={gsMode}
              chromaConfig={chromaConfig}
              aiSettings={aiSettings}
              speakerLayout={speakerLayout}
              externalRef={useExternalRef ? speakerVideoRef : undefined}
              onDimensions={(w, h) => registerDims(clip.id, w, h)}
            />
          );
        }

        // -----------------------------------------------------------------
        // 4. Subtitle Track (S1) — Safe-Margin Clamped + Word Karaoke
        // -----------------------------------------------------------------
        if (kind === "subtitle" || clip.mediaType === "subtitle") {
          const cue: CueItem | undefined = clip.cueData;
          const cueText = String(cue?.text ?? clip.name ?? "").trim();
          if (!cueText) return null;

          const cueStartSec =
            typeof cue?.start === "number" ? cue.start : clip.startFrame / fps;
          const cueEndSec =
            typeof cue?.end === "number" ? cue.end : clip.endFrame / fps;

          const subY = computeSubtitleY(mergedStyle.y ?? 52, seqH, seqW);
          const wordTimings = computeCueWordTimings(
            cueText,
            cueStartSec,
            cueEndSec,
            cue?.words,
          );
          const activeWordIdx = getActiveWordIndex(wordTimings, currentTimeSec);
          const wordsPerLine =
            mergedStyle.wordsPerLine ?? aiSettings?.wordsPerLine ?? 4;
          const maxLines = mergedStyle.maxLines ?? aiSettings?.maxLines ?? 1;
          const lines = wrapSubtitleTokens(wordTimings, wordsPerLine, maxLines);

          const scaleBase = Math.min(seqW, seqH) / 1080;
          const fontSizePx = Math.max(18, Math.round((mergedStyle.size ?? 76) * scaleBase));
          const strokePx = Math.max(0, (mergedStyle.width ?? 7) * scaleBase);
          const padX = Math.round((mergedStyle.padX ?? 18) * scaleBase);
          const padY = Math.round((mergedStyle.padY ?? 8) * scaleBase);
          const radiusPx = Math.round((mergedStyle.radius ?? 12) * scaleBase);
          const highlightColor =
            cue?.visual_plan?.highlight_color_override ||
            (aiSettings?.enableKineticText &&
            cue?.visual_plan?.emphasis_type === "shake_red"
              ? "#FF2A2A"
              : mergedStyle.box);
          const empType = aiSettings?.enableKineticText
            ? cue?.visual_plan?.emphasis_type || "normal"
            : "normal";

          return (
            <div
              key={clip.id}
              data-testid={`layer-subtitle-${clip.id}`}
              data-clip-id={clip.id}
              data-track-kind="subtitle"
              data-subtitle-y={subY.y}
              data-subtitle-y-percent={subY.yPercent}
              data-subtitle-clamped={String(subY.clamped)}
              dir="auto"
              style={{
                position: "absolute",
                left: `${subY.safeMarginX}px`,
                right: `${subY.safeMarginX}px`,
                top: `${subY.y}px`,
                transform: "translateY(-50%)",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                textAlign: "center",
                zIndex,
                opacity: effectiveOpacity,
                filter: cssFilter || undefined,
                pointerEvents: "none",
              }}
            >
              <div
                className={`caption-line ${lines.length > 1 ? "multiline-caption" : ""}`.trim()}
                style={{
                  fontFamily: `"${subtitleFont}", sans-serif`,
                  fontSize: `${fontSizePx}px`,
                  fontWeight: subtitleFont === "Almarai" ? 800 : 700,
                  lineHeight: 1.4,
                  whiteSpace: lines.length > 1 ? "normal" : "nowrap",
                  maxWidth: "100%",
                }}
              >
                {lines.map((lineWords, lineIdx) => (
                  <div key={`line-${lineIdx}`}>
                    {lineWords.map(({ word, globalIndex }, wordIdx) => {
                      const isActive = globalIndex === activeWordIdx;
                      return (
                        <Fragment key={globalIndex}>
                          {wordIdx > 0 && " "}
                          <span
                            data-testid={
                              isActive
                                ? `subtitle-active-word-${clip.id}`
                                : `subtitle-word-${clip.id}-${globalIndex}`
                            }
                            data-active-word={isActive ? "true" : "false"}
                            className={`caption-word-token ${
                              isActive ? `highlight-word kinetic-${empType}` : ""
                            }`.trim()}
                            style={{
                              display: "inline-block",
                              color: isActive ? mergedStyle.active : mergedStyle.text,
                              backgroundColor: isActive ? highlightColor : "transparent",
                              borderRadius: isActive ? `${radiusPx}px` : undefined,
                              padding: isActive ? `${padY}px ${padX}px` : "0 2px",
                              WebkitTextStroke:
                                strokePx > 0
                                  ? `${strokePx.toFixed(1)}px ${mergedStyle.stroke}`
                                  : undefined,
                              paintOrder: "stroke fill",
                            }}
                          >
                            {word}
                          </span>
                        </Fragment>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          );
        }

        // -----------------------------------------------------------------
        // 5. Overlays & Motion Graphic Cards (Center Anchor 0.5, 0.5)
        // -----------------------------------------------------------------
        const overlayUrl = resolveGenericMediaUrl(clip, apiBase);
        const defaultY = kind === "motion" ? 14 : 50;
        const xPercent =
          clip.transform?.x ?? clip.cueData?.visual_plan?.motion_x ?? 50;
        const yPercent =
          clip.transform?.y ?? clip.cueData?.visual_plan?.motion_y ?? defaultY;

        const srcW = dimLookup?.width ?? 240;
        const srcH = dimLookup?.height ?? 240;

        const overlayLayout = computeOverlayLayout({
          seqW,
          seqH,
          xPercent,
          yPercent,
          scale: effectiveScale,
          rotationDeg: effectiveRotation,
          opacity: effectiveOpacity,
          srcW,
          srcH,
        });

        if (overlayUrl) {
          const isVideoOverlay =
            clip.mediaType === "video" || VIDEO_EXT_RE.test(overlayUrl);

          return (
            <div
              key={clip.id}
              data-testid={`layer-${kind}-${clip.id}`}
              data-clip-id={clip.id}
              data-track-kind={kind}
              data-anchor="0.5,0.5"
              data-overlay-width={overlayLayout.width}
              data-overlay-height={overlayLayout.height}
              style={{
                position: "absolute",
                left: 0,
                top: 0,
                width: `${overlayLayout.width}px`,
                height: `${overlayLayout.height}px`,
                transformOrigin: overlayLayout.cssTransformOrigin,
                transform: overlayLayout.cssTransform,
                opacity: overlayLayout.opacity,
                filter: cssFilter || undefined,
                zIndex,
                pointerEvents: "none",
              }}
            >
              {isVideoOverlay ? (
                <SyncedMediaVideo
                  src={overlayUrl}
                  clipSourceTime={clipSourceTime}
                  isPlaying={isPlaying}
                  fps={fps}
                  volume={effectiveVolume}
                  muted={true}
                  style={{
                    width: "100%",
                    height: "100%",
                    objectFit: "contain",
                    display: "block",
                  }}
                  onDimensions={(w, h) => registerDims(clip.id, w, h)}
                />
              ) : (
                <img
                  src={overlayUrl}
                  alt={clip.name}
                  style={{
                    width: "100%",
                    height: "100%",
                    objectFit: "contain",
                    display: "block",
                  }}
                  onLoad={(e) => {
                    registerDims(
                      clip.id,
                      e.currentTarget.naturalWidth,
                      e.currentTarget.naturalHeight,
                    );
                  }}
                />
              )}
            </div>
          );
        }

        // Motion Graphic Card / Graphic Badge without external media URL
        const vp = clip.cueData?.visual_plan;
        const mgType = vp?.motion_graphic ?? "spotlight";
        const headline = vp?.graphic_text || clip.name || "Studio Graphic";
        const subline = vp?.graphic_subtext || "";

        return (
          <div
            key={clip.id}
            data-testid={`layer-${kind}-${clip.id}`}
            data-clip-id={clip.id}
            data-track-kind={kind}
            data-anchor="0.5,0.5"
            className={`canvas-motion-card card-${mgType}`}
            dir="auto"
            style={{
              position: "absolute",
              left: `${overlayLayout.centerX}px`,
              top: `${overlayLayout.centerY}px`,
              transformOrigin: "50% 50%",
              transform: `translate(-50%, -50%) scale(${effectiveScale}) rotate(${effectiveRotation}deg)`,
              opacity: overlayLayout.opacity,
              filter: cssFilter || undefined,
              zIndex,
              pointerEvents: "none",
              fontSize: `${Math.max(14, Math.round(seqW * 0.025))}px`,
            }}
          >
            <span className="motion-card-dot" />
            <div className="motion-card-body">
              {subline && <span className="motion-card-sub">{subline}</span>}
              <span className="motion-card-text">{headline}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
};

export default LayerCompositor;
