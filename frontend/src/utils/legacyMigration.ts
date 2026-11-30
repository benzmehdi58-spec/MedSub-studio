import {
  DEFAULT_SEQUENCE_ID,
  createDefaultSequenceViewState,
} from "../store/sequenceStore";
import type {
  AISettingsConfig,
  AspectRatio,
  BackgroundClipItem,
  CueItem,
  MedSubProject,
  MedSubProjectV2,
  MusicClipItem,
  OverlayClipItem,
  SequenceTrack,
} from "../types/project";
import type {
  AspectRatioPreset,
  ClipFitMode,
  Sequence,
  SequenceConfig,
  SequenceViewState,
  TimelineClip,
  TimelineTrack,
  TrackKind,
  TrackType,
} from "../types/sequence";

const DEFAULT_FPS = 30;
const MIN_TRACK_HEIGHT = 24;
const MAX_TRACK_HEIGHT = 360;
const AUDIO_ONLY_EXT_RE = /\.(mp3|wav|m4a|aac|ogg|flac|opus)$/i;
const VIDEO_EXT_RE = /\.(mp4|mov|mkv|webm|avi|m4v)$/i;

interface CanonicalTrackDef {
  id: string;
  type: TrackType;
  kind: TrackKind;
  name: string;
  height: number;
  targeted: boolean;
}

const CANONICAL_CORE_TRACKS: CanonicalTrackDef[] = [
  { id: "v2", type: "video", kind: "background", name: "Background", height: 48, targeted: false },
  { id: "v1", type: "video", kind: "speaker", name: "Speaker Video", height: 56, targeted: true },
  { id: "v3", type: "video", kind: "overlay", name: "Overlays", height: 42, targeted: false },
  { id: "s1", type: "subtitle", kind: "subtitle", name: "Subtitles", height: 46, targeted: true },
  { id: "a1", type: "audio", kind: "voice", name: "Voice Audio", height: 44, targeted: true },
  { id: "a2", type: "audio", kind: "music", name: "Music", height: 40, targeted: false },
];

const EXTRA_KIND_DEFAULTS: Record<string, { type: TrackType; name: string; height: number; targeted: boolean }> = {
  broll: { type: "video", name: "B-Roll", height: 42, targeted: false },
  motion: { type: "video", name: "Motion Graphics", height: 38, targeted: false },
  sfx: { type: "audio", name: "Sound Effects", height: 36, targeted: false },
};

const VIEW_STATE_KEYS = [
  "playheadFrame",
  "inMarkFrame",
  "outMarkFrame",
  "selectedClipIds",
  "selectedTrackId",
  "timelineZoom",
  "scrollLeft",
  "showWaveforms",
  "showThumbnails",
  "showClipNames",
] as const;

/**
 * Probe authoritative integer FPS using required precedence:
 * `aiSettings.fps` -> `project.fps` -> `30`.
 */
export function probeAuthoritativeFps(input: unknown): number {
  if (!input || typeof input !== "object") {
    return DEFAULT_FPS;
  }
  const obj = input as Record<string, any>;
  const aiFps = obj.aiSettings?.fps;
  if (typeof aiFps === "number" && Number.isFinite(aiFps) && aiFps > 0) {
    return Math.max(1, Math.round(aiFps));
  }
  const topFps = obj.fps;
  if (typeof topFps === "number" && Number.isFinite(topFps) && topFps > 0) {
    return Math.max(1, Math.round(topFps));
  }
  const seqFps = obj.sequences?.[0]?.config?.fps;
  if (typeof seqFps === "number" && Number.isFinite(seqFps) && seqFps > 0) {
    return Math.max(1, Math.round(seqFps));
  }
  return DEFAULT_FPS;
}

/**
 * Type guard verifying whether an unknown project object conforms to v2 shape.
 */
export function isProjectV2(p: unknown): p is MedSubProjectV2 {
  if (!p || typeof p !== "object") return false;
  const candidate = p as Record<string, any>;
  return (
    candidate.schemaVersion === 2 &&
    Array.isArray(candidate.sequences) &&
    candidate.sequences.length > 0
  );
}

function toFrame(seconds: number | undefined | null, fps: number): number {
  const safeSec = typeof seconds === "number" && Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  return Math.round(safeSec * fps);
}

function clampTrackHeight(height: number | undefined, fallback: number): number {
  const value = typeof height === "number" && Number.isFinite(height) ? height : fallback;
  return Math.max(MIN_TRACK_HEIGHT, Math.min(MAX_TRACK_HEIGHT, Math.round(value)));
}

function normalizeFitMode(mode: string | undefined, fallback: ClipFitMode = "fill"): ClipFitMode {
  if (mode === "cover" || mode === "fill") return "fill";
  if (mode === "contain" || mode === "fit") return "fit";
  if (mode === "fit_blur") return "fit_blur";
  if (mode === "stretch") return "stretch";
  if (mode === "custom") return "custom";
  return fallback;
}

function inferTrackType(kind: TrackKind): TrackType {
  if (kind === "subtitle") return "subtitle";
  if (kind === "voice" || kind === "music" || kind === "sfx") return "audio";
  return "video";
}

function defaultTargetedForKind(kind: TrackKind): boolean {
  return kind === "speaker" || kind === "subtitle" || kind === "voice";
}

function inferAspectAndDimensions(
  preset: AspectRatio | string | undefined,
  aiSettings: AISettingsConfig | undefined
): { aspectRatio: AspectRatioPreset; width: number; height: number } {
  const rawWidth = aiSettings?.seqWidth;
  const rawHeight = aiSettings?.seqHeight;
  const hasExplicitDims =
    typeof rawWidth === "number" &&
    Number.isFinite(rawWidth) &&
    rawWidth > 0 &&
    typeof rawHeight === "number" &&
    Number.isFinite(rawHeight) &&
    rawHeight > 0;

  const presetMap: Record<string, { aspectRatio: AspectRatioPreset; width: number; height: number }> = {
    "9:16": { aspectRatio: "9:16", width: 1080, height: 1920 },
    "16:9": { aspectRatio: "16:9", width: 1920, height: 1080 },
    "1:1": { aspectRatio: "1:1", width: 1080, height: 1080 },
  };

  if (hasExplicitDims) {
    const w = Math.round(rawWidth);
    const h = Math.round(rawHeight);
    const ratio = w / h;
    let inferred: AspectRatioPreset = "custom";
    if (aiSettings?.seqAspect === "9:16" || Math.abs(ratio - 9 / 16) < 0.03) {
      inferred = "9:16";
    } else if (aiSettings?.seqAspect === "16:9" || Math.abs(ratio - 16 / 9) < 0.03) {
      inferred = "16:9";
    } else if (aiSettings?.seqAspect === "1:1" || Math.abs(ratio - 1) < 0.03) {
      inferred = "1:1";
    } else if (preset && preset in presetMap) {
      inferred = presetMap[preset].aspectRatio;
    }
    return { aspectRatio: inferred, width: w, height: h };
  }

  const aspectCandidate = aiSettings?.seqAspect || preset || "9:16";
  if (aspectCandidate in presetMap) {
    return presetMap[aspectCandidate];
  }
  return presetMap["9:16"];
}

function cloneCueData(cue: CueItem): CueItem {
  return {
    ...cue,
    words: Array.isArray(cue.words) ? cue.words.map((w) => ({ ...w })) : undefined,
    visual_plan: cue.visual_plan ? { ...cue.visual_plan } : undefined,
  };
}

function buildMigratedTracks(legacyTracks: SequenceTrack[] | undefined): {
  tracks: TimelineTrack[];
  idRemap: Map<string, string>;
} {
  const idRemap = new Map<string, string>();
  const remainingLegacy = Array.isArray(legacyTracks) ? [...legacyTracks] : [];
  const legacyByCanonicalKind = new Map<TrackKind, SequenceTrack>();

  // First pass: bind one legacy track per canonical kind to canonical v1/v2/v3/s1/a1/a2 IDs
  const extraLegacy: SequenceTrack[] = [];
  for (const lt of remainingLegacy) {
    const isCoreKind = CANONICAL_CORE_TRACKS.some((c) => c.kind === lt.kind);
    if (isCoreKind && !legacyByCanonicalKind.has(lt.kind)) {
      legacyByCanonicalKind.set(lt.kind, lt);
    } else {
      extraLegacy.push(lt);
    }
  }

  const tracks: TimelineTrack[] = [];

  for (const core of CANONICAL_CORE_TRACKS) {
    const legacyMatch = legacyByCanonicalKind.get(core.kind);
    if (legacyMatch && legacyMatch.id) {
      idRemap.set(legacyMatch.id, core.id);
    }
    idRemap.set(core.id, core.id);

    tracks.push({
      id: core.id,
      type: core.type,
      kind: core.kind,
      name: legacyMatch?.name || core.name,
      index: tracks.length,
      height: clampTrackHeight(legacyMatch?.height, core.height),
      locked: Boolean(legacyMatch?.locked),
      hidden: Boolean(legacyMatch?.hidden),
      muted: Boolean(legacyMatch?.muted),
      solo: Boolean(legacyMatch?.solo),
      syncLock:
        typeof (legacyMatch as any)?.syncLock === "boolean"
          ? (legacyMatch as any).syncLock
          : true,
      targeted:
        typeof (legacyMatch as any)?.targeted === "boolean"
          ? (legacyMatch as any).targeted
          : core.targeted,
    });
  }

  // Append any additional tracks (e.g., broll, motion, sfx, or multi-layer custom tracks)
  const seenIds = new Set(tracks.map((t) => t.id));
  for (const extra of extraLegacy) {
    if (!extra?.id || seenIds.has(extra.id)) continue;
    seenIds.add(extra.id);
    const defaults = EXTRA_KIND_DEFAULTS[extra.kind];
    tracks.push({
      id: extra.id,
      type: inferTrackType(extra.kind),
      kind: extra.kind,
      name: extra.name || defaults?.name || extra.id,
      index: tracks.length,
      height: clampTrackHeight(extra.height, defaults?.height ?? 42),
      locked: Boolean(extra.locked),
      hidden: Boolean(extra.hidden),
      muted: Boolean(extra.muted),
      solo: Boolean(extra.solo),
      syncLock:
        typeof (extra as any).syncLock === "boolean"
          ? (extra as any).syncLock
          : true,
      targeted:
        typeof (extra as any).targeted === "boolean"
          ? (extra as any).targeted
          : defaults?.targeted ?? false,
    });
  }

  return { tracks, idRemap };
}

function resolveMigratedTrackId(
  requestedId: string | undefined,
  canonicalId: string,
  tracks: TimelineTrack[],
  idRemap: Map<string, string>
): string {
  if (!requestedId) return canonicalId;
  const remapped = idRemap.get(requestedId);
  if (remapped) return remapped;
  if (tracks.some((t) => t.id === requestedId)) return requestedId;
  return canonicalId;
}

function computeTotalDurationSeconds(input: MedSubProject & Record<string, any>): number {
  let maxEnd = 0;
  const consider = (val: unknown) => {
    if (typeof val === "number" && Number.isFinite(val) && val > maxEnd) {
      maxEnd = val;
    }
  };

  consider(input.totalDurationSeconds);
  consider(input.totalDuration);
  consider(input.duration);
  consider(input.audioDuration);
  consider(input.speakerVideo?.end);
  consider(input.speakerClip?.end);
  consider(input.voiceClip?.end);
  consider(input.voiceRange?.end);

  if (Array.isArray(input.speakerClips)) {
    for (const c of input.speakerClips) consider(c?.end);
  }
  if (Array.isArray(input.voiceClips)) {
    for (const c of input.voiceClips) consider(c?.end);
  }
  if (Array.isArray(input.cues)) {
    for (const cue of input.cues) consider(cue?.end);
  }
  if (Array.isArray(input.bgClips)) {
    for (const bg of input.bgClips) consider(bg?.end);
  }
  if (Array.isArray(input.overlayClips)) {
    for (const ov of input.overlayClips) consider(ov?.end);
  }
  if (Array.isArray(input.musicClips)) {
    for (const mc of input.musicClips) consider(mc?.end);
  }
  return maxEnd;
}

function normalizeV2Sequence(seq: Sequence, fallbackFps: number): {
  sequence: Sequence;
  extractedViewState: Partial<SequenceViewState>;
} {
  const extractedViewState: Partial<SequenceViewState> = {};
  const rawAny = seq as unknown as Record<string, any>;
  for (const key of VIEW_STATE_KEYS) {
    if (key in rawAny && rawAny[key] !== undefined) {
      (extractedViewState as Record<string, any>)[key] = rawAny[key];
    }
  }

  const fps =
    typeof seq.config?.fps === "number" && Number.isFinite(seq.config.fps) && seq.config.fps > 0
      ? Math.round(seq.config.fps)
      : fallbackFps;

  const tracks: TimelineTrack[] = Array.isArray(seq.tracks)
    ? seq.tracks.map((t, index) => ({
        id: t.id,
        type: t.type || inferTrackType(t.kind),
        kind: t.kind,
        name: t.name,
        index: typeof t.index === "number" ? t.index : index,
        height: clampTrackHeight(t.height, 44),
        locked: Boolean(t.locked),
        hidden: Boolean(t.hidden),
        muted: Boolean(t.muted),
        solo: Boolean(t.solo),
        syncLock: typeof t.syncLock === "boolean" ? t.syncLock : true,
        targeted:
          typeof t.targeted === "boolean" ? t.targeted : defaultTargetedForKind(t.kind),
      }))
    : [];

  const clips: TimelineClip[] = Array.isArray(seq.clips)
    ? seq.clips.map((c) => {
        const startFrame = Math.round(Number.isFinite(c.startFrame) ? c.startFrame : 0);
        const endFrame = Math.max(startFrame, Math.round(Number.isFinite(c.endFrame) ? c.endFrame : startFrame));
        return {
          ...c,
          startFrame,
          endFrame,
          transform: c.transform ? { ...c.transform } : undefined,
          visualAdjustments: c.visualAdjustments ? { ...c.visualAdjustments } : undefined,
          keyframes: Array.isArray(c.keyframes)
            ? c.keyframes.map((kt) => ({
                ...kt,
                keyframes: kt.keyframes.map((kp) => ({ ...kp })),
              }))
            : undefined,
          effects: Array.isArray(c.effects)
            ? c.effects.map((ef) => ({ ...ef, parameters: { ...ef.parameters } }))
            : undefined,
          cueData: c.cueData ? cloneCueData(c.cueData) : undefined,
        };
      })
    : [];

  const config: SequenceConfig = {
    id: seq.config?.id || seq.id,
    name: seq.config?.name || seq.name,
    aspectRatio: seq.config?.aspectRatio || "9:16",
    width: seq.config?.width || 1080,
    height: seq.config?.height || 1920,
    fps,
    sampleRate: seq.config?.sampleRate || 48000,
    timecodeDropFrame: false,
    totalDurationFrames:
      typeof seq.config?.totalDurationFrames === "number" && Number.isFinite(seq.config.totalDurationFrames)
        ? Math.max(0, Math.round(seq.config.totalDurationFrames))
        : clips.reduce((max, c) => Math.max(max, c.endFrame), 0),
  };

  return {
    sequence: {
      id: seq.id,
      name: seq.name,
      config,
      tracks,
      clips,
      markers: Array.isArray(seq.markers) ? seq.markers.map((m) => ({ ...m })) : [],
    },
    extractedViewState,
  };
}

/**
 * Pure migration from legacy MedSub v1 project JSON (or already-v2 project) into normalized MedSubProjectV2.
 * Idempotent on v2 inputs and never mutates the caller's object.
 */
export function migrateLegacyProject(
  input: MedSubProject | MedSubProjectV2
): MedSubProjectV2 {
  const authoritativeFps = probeAuthoritativeFps(input);

  if (isProjectV2(input)) {
    const normalizedSequences: Sequence[] = [];
    const lastViewState: Record<string, SequenceViewState> = {};

    for (const seq of input.sequences) {
      const { sequence, extractedViewState } = normalizeV2Sequence(seq, authoritativeFps);
      normalizedSequences.push(sequence);
      const savedView = input.lastViewState?.[sequence.id];
      lastViewState[sequence.id] = {
        ...createDefaultSequenceViewState(),
        ...extractedViewState,
        ...(savedView || {}),
      };
    }

    const validActiveId = normalizedSequences.some((s) => s.id === input.activeSequenceId)
      ? input.activeSequenceId
      : normalizedSequences[0].id;

    return {
      ...input,
      schemaVersion: 2,
      id: input.id || `proj_${Date.now()}`,
      name: input.name || "Untitled Project",
      activeSequenceId: validActiveId,
      sequences: normalizedSequences,
      lastViewState,
    };
  }

  const legacy = input as MedSubProject & Record<string, any>;
  const seqId = legacy.activeSequenceId || DEFAULT_SEQUENCE_ID;
  const seqName = legacy.name || "Sequence 01";
  const { aspectRatio, width, height } = inferAspectAndDimensions(legacy.preset, legacy.aiSettings);
  const totalDurationSeconds = computeTotalDurationSeconds(legacy);
  const totalDurationFrames = toFrame(totalDurationSeconds, authoritativeFps);

  const { tracks, idRemap } = buildMigratedTracks(legacy.tracks);
  const clips: TimelineClip[] = [];

  // 1. Speaker Video -> track v1
  const explicitSpeakerClips: any[] = Array.isArray(legacy.speakerClips)
    ? legacy.speakerClips
    : legacy.speakerClip
      ? [legacy.speakerClip]
      : legacy.speakerVideo
        ? [legacy.speakerVideo]
        : [];

  let hasPrimarySpeaker = false;
  if (explicitSpeakerClips.length > 0) {
    hasPrimarySpeaker = true;
    explicitSpeakerClips.forEach((sc, idx) => {
      const startSec = typeof sc.start === "number" ? sc.start : 0;
      const endSec = typeof sc.end === "number" ? sc.end : totalDurationSeconds;
      const dur = Math.max(0, endSec - startSec);
      clips.push({
        id: sc.id || `clip_speaker_${idx}`,
        trackId: resolveMigratedTrackId(sc.track_id, "v1", tracks, idRemap),
        name: sc.label || sc.name || legacy.audioFileName || "Speaker Video",
        startFrame: toFrame(startSec, authoritativeFps),
        endFrame: toFrame(endSec, authoritativeFps),
        sourceIn: sc.sourceIn ?? sc.in_point ?? 0,
        sourceOut: sc.sourceOut ?? (sc.sourceIn ?? sc.in_point ?? 0) + dur,
        totalDurationSeconds: sc.totalDurationSeconds ?? totalDurationSeconds,
        enabled: sc.enabled ?? (legacy.aiSettings?.enableSpeakerVideo !== false),
        linkGroupId: idx === 0 ? sc.linkGroupId || "link_speaker_voice_0" : sc.linkGroupId,
        mediaType: "video",
        assetUrl: sc.asset_url ?? sc.url,
        assetPath: sc.asset_path ?? sc.file_path ?? legacy.audioFileName,
        assetKey: sc.asset_key,
        ...(sc.keyMode === "ai" || sc.key_mode === "ai" ? { keyMode: "ai" as const } : {}),
        ...(sc.matteCacheKey ?? sc.matte_cache_key
          ? { matteCacheKey: sc.matteCacheKey ?? sc.matte_cache_key }
          : {}),
        ...(sc.matteUrl ?? sc.matte_url ? { matteUrl: sc.matteUrl ?? sc.matte_url } : {}),
        ...(typeof (sc.aiEdgeRefine ?? sc.ai_edge_refine) === "number"
          ? { aiEdgeRefine: Number(sc.aiEdgeRefine ?? sc.ai_edge_refine) }
          : {}),
        ...(typeof (sc.aiFeather ?? sc.ai_feather) === "number"
          ? { aiFeather: Number(sc.aiFeather ?? sc.ai_feather) }
          : {}),
      });
    });
  } else if (
    totalDurationSeconds > 0 &&
    (legacy.aiSettings?.enableSpeakerVideo === true ||
      Boolean(legacy.aiSettings?.foregroundCacheId) ||
      (Boolean(legacy.audioFileName) && !AUDIO_ONLY_EXT_RE.test(legacy.audioFileName || "")))
  ) {
    hasPrimarySpeaker = true;
    const enabled = legacy.aiSettings?.enableSpeakerVideo !== false;
    clips.push({
      id: "clip_speaker_main",
      trackId: "v1",
      name: legacy.audioFileName || "Speaker Video",
      startFrame: 0,
      endFrame: totalDurationFrames,
      sourceIn: 0,
      sourceOut: totalDurationSeconds,
      totalDurationSeconds,
      enabled,
      linkGroupId: "link_speaker_voice_0",
      mediaType: "video",
      assetPath: legacy.audioFileName,
    });
  }

  // 2. Voice Audio -> track a1
  const explicitVoiceClips: any[] = Array.isArray(legacy.voiceClips)
    ? legacy.voiceClips
    : legacy.voiceClip
      ? [legacy.voiceClip]
      : legacy.voiceRange
        ? [legacy.voiceRange]
        : [];

  if (explicitVoiceClips.length > 0) {
    explicitVoiceClips.forEach((vc, idx) => {
      const startSec = typeof vc.start === "number" ? vc.start : 0;
      const endSec = typeof vc.end === "number" ? vc.end : totalDurationSeconds;
      const dur = Math.max(0, endSec - startSec);
      clips.push({
        id: vc.id || `clip_voice_${idx}`,
        trackId: resolveMigratedTrackId(vc.track_id, "a1", tracks, idRemap),
        name: vc.label || vc.name || (legacy.audioFileName ? `${legacy.audioFileName} (Voice)` : "Voice Audio"),
        startFrame: toFrame(startSec, authoritativeFps),
        endFrame: toFrame(endSec, authoritativeFps),
        sourceIn: vc.sourceIn ?? vc.in_point ?? 0,
        sourceOut: vc.sourceOut ?? (vc.sourceIn ?? vc.in_point ?? 0) + dur,
        totalDurationSeconds: vc.totalDurationSeconds ?? totalDurationSeconds,
        enabled: vc.enabled ?? !(vc.muted ?? false),
        linkGroupId: idx === 0 && hasPrimarySpeaker ? vc.linkGroupId || "link_speaker_voice_0" : vc.linkGroupId,
        mediaType: "audio",
        audioGain: vc.volume ?? 1,
        fadeInFrames: toFrame(vc.fade_in ?? 0, authoritativeFps),
        fadeOutFrames: toFrame(vc.fade_out ?? 0, authoritativeFps),
        assetUrl: vc.audio_url ?? vc.url,
        assetPath: vc.asset_path ?? legacy.audioFileName,
        assetKey: vc.asset_key,
      });
    });
  } else if (
    totalDurationSeconds > 0 &&
    (Boolean(legacy.audioFileName) ||
      typeof legacy.audioDuration === "number" ||
      hasPrimarySpeaker ||
      (Array.isArray(legacy.cues) && legacy.cues.length > 0))
  ) {
    const voiceDur =
      typeof legacy.audioDuration === "number" && Number.isFinite(legacy.audioDuration) && legacy.audioDuration > 0
        ? legacy.audioDuration
        : totalDurationSeconds;
    clips.push({
      id: "clip_voice_main",
      trackId: "a1",
      name: legacy.audioFileName ? `${legacy.audioFileName} (Voice)` : "Voice Audio",
      startFrame: 0,
      endFrame: toFrame(voiceDur, authoritativeFps),
      sourceIn: 0,
      sourceOut: voiceDur,
      totalDurationSeconds: voiceDur,
      enabled: true,
      linkGroupId: hasPrimarySpeaker ? "link_speaker_voice_0" : undefined,
      mediaType: "audio",
      audioGain: 1,
      fadeInFrames: 0,
      fadeOutFrames: 0,
      assetPath: legacy.audioFileName,
    });
  }

  // 3. Background Clips -> track v2
  const ai = legacy.aiSettings;
  const bgFitDefault = normalizeFitMode(ai?.bgFitMode, "fill");
  const bgClips: BackgroundClipItem[] = Array.isArray(legacy.bgClips) ? legacy.bgClips : [];
  bgClips.forEach((bg, idx) => {
    const startSec = bg.start ?? 0;
    const endSec = Math.max(startSec, bg.end ?? startSec);
    const dur = Math.max(0, endSec - startSec);
    const urlCandidate = bg.asset_url || bg.preview_url || bg.asset_path || "";
    const mediaType =
      bg.media_type === "image"
        ? "image"
        : bg.media_type === "video"
          ? "video"
          : VIDEO_EXT_RE.test(urlCandidate)
            ? "video"
            : "image";

    clips.push({
      id: bg.id || `clip_bg_${idx}`,
      trackId: resolveMigratedTrackId(bg.track_id, "v2", tracks, idRemap),
      name: bg.label || bg.theme_id || `Background ${idx + 1}`,
      startFrame: toFrame(startSec, authoritativeFps),
      endFrame: toFrame(endSec, authoritativeFps),
      sourceIn: 0,
      sourceOut: dur,
      totalDurationSeconds: dur,
      enabled: true,
      mediaType,
      themeId: bg.theme_id ?? bg.theme ?? "",
      assetUrl: bg.asset_url ?? bg.preview_url,
      assetPath: bg.asset_path,
      assetKey: bg.asset_key,
      transform: {
        x: 50,
        y: 50,
        scale: bg.scale ?? ai?.bgScale ?? 1,
        rotation: bg.rotation ?? ai?.bgRotation ?? 0,
        opacity: bg.opacity ?? 1,
        fitMode: normalizeFitMode(bg.fit_mode, bgFitDefault),
        panX: bg.pan_x ?? ai?.bgPanX ?? 0,
        panY: bg.pan_y ?? ai?.bgPanY ?? 0,
        cropTop: bg.cropTop ?? bg.crop_top ?? ai?.bgCropTop ?? 0,
        cropBottom: bg.cropBottom ?? bg.crop_bottom ?? ai?.bgCropBottom ?? 0,
        cropLeft: bg.cropLeft ?? bg.crop_left ?? ai?.bgCropLeft ?? 0,
        cropRight: bg.cropRight ?? bg.crop_right ?? ai?.bgCropRight ?? 0,
      },
      visualAdjustments: {
        blur: bg.blur ?? ai?.bgBlur ?? 0,
        brightness: bg.brightness ?? ai?.bgBrightness ?? 1,
        contrast: bg.contrast ?? ai?.bgContrast ?? 1,
        dim: bg.dim ?? ai?.bgDim ?? 0,
      },
    });
  });

  // 4. Overlay Clips -> track v3
  const overlayClips: OverlayClipItem[] = Array.isArray(legacy.overlayClips) ? legacy.overlayClips : [];
  overlayClips.forEach((ov, idx) => {
    const startSec = ov.start ?? 0;
    const endSec = Math.max(startSec, ov.end ?? startSec);
    const dur = Math.max(0, endSec - startSec);
    const urlCandidate = ov.asset_url || ov.preview_url || ov.asset_path || "";
    const mediaType = VIDEO_EXT_RE.test(urlCandidate) ? "video" : "image";

    clips.push({
      id: ov.id || `clip_overlay_${idx}`,
      trackId: resolveMigratedTrackId(ov.track_id, "v3", tracks, idRemap),
      name: ov.label || `Overlay ${idx + 1}`,
      startFrame: toFrame(startSec, authoritativeFps),
      endFrame: toFrame(endSec, authoritativeFps),
      sourceIn: 0,
      sourceOut: dur,
      totalDurationSeconds: dur,
      enabled: true,
      mediaType,
      assetUrl: ov.asset_url ?? ov.preview_url,
      assetPath: ov.asset_path,
      assetKey: ov.asset_key,
      transform: {
        x: ov.x ?? 50,
        y: ov.y ?? 50,
        scale: ov.scale ?? 1,
        rotation: 0,
        opacity: ov.opacity ?? 1,
        fitMode: "custom",
      },
    });
  });

  // 5. Subtitle Cues -> track s1 (preserve complete cueData with floating-point second word timings)
  const cues: CueItem[] = Array.isArray(legacy.cues) ? legacy.cues : [];
  cues.forEach((cue, idx) => {
    const startSec = cue.start ?? 0;
    const endSec = Math.max(startSec, cue.end ?? startSec);
    const dur = Math.max(0, endSec - startSec);
    const cueId = (cue as any).id || `clip_cue_${idx}`;

    clips.push({
      id: cueId,
      trackId: resolveMigratedTrackId(cue.track_id, "s1", tracks, idRemap),
      name: cue.text ? cue.text.slice(0, 40) : `Cue ${idx + 1}`,
      startFrame: toFrame(startSec, authoritativeFps),
      endFrame: toFrame(endSec, authoritativeFps),
      sourceIn: 0,
      sourceOut: dur,
      totalDurationSeconds: dur,
      enabled: true,
      mediaType: "subtitle",
      cueData: cloneCueData(cue),
    });
  });

  // 6. Music Clips -> track a2
  const musicClips: MusicClipItem[] = Array.isArray(legacy.musicClips) ? legacy.musicClips : [];
  musicClips.forEach((mc, idx) => {
    const startSec = mc.start ?? 0;
    const endSec = Math.max(startSec, mc.end ?? startSec);
    const dur = Math.max(0, endSec - startSec);
    const sourceIn = mc.in_point ?? 0;

    clips.push({
      id: mc.id || `clip_music_${idx}`,
      trackId: resolveMigratedTrackId(mc.track_id, "a2", tracks, idRemap),
      name: mc.label || `Music ${idx + 1}`,
      startFrame: toFrame(startSec, authoritativeFps),
      endFrame: toFrame(endSec, authoritativeFps),
      sourceIn,
      sourceOut: sourceIn + dur,
      totalDurationSeconds: dur,
      enabled: !(mc.muted ?? false),
      mediaType: "audio",
      audioGain: mc.volume ?? 1,
      fadeInFrames: toFrame(mc.fade_in ?? 0, authoritativeFps),
      fadeOutFrames: toFrame(mc.fade_out ?? 0, authoritativeFps),
      assetUrl: mc.audio_url ?? mc.url,
      assetPath: mc.asset_path,
      assetKey: mc.asset_key,
    });
  });

  const computedMaxFrames = clips.reduce((max, c) => Math.max(max, c.endFrame), totalDurationFrames);

  const sequence: Sequence = {
    id: seqId,
    name: seqName,
    config: {
      id: seqId,
      name: seqName,
      aspectRatio,
      width,
      height,
      fps: authoritativeFps,
      sampleRate: 48000,
      timecodeDropFrame: false,
      totalDurationFrames: computedMaxFrames,
    },
    tracks,
    clips,
    markers: [],
  };

  const lastViewState: Record<string, SequenceViewState> = {
    [seqId]: {
      ...createDefaultSequenceViewState(),
      ...(legacy.lastViewState?.[seqId] || {}),
    },
  };

  return {
    schemaVersion: 2,
    id: legacy.id || `proj_${Date.now()}`,
    name: legacy.name || "Untitled Project",
    activeSequenceId: seqId,
    sequences: [sequence],
    lastViewState,
    preset: legacy.preset,
    aiSettings: legacy.aiSettings ? { ...legacy.aiSettings } : undefined,
    style: legacy.style ? { ...legacy.style } : undefined,
    font: legacy.font,
    customFont: legacy.customFont,
    customFontKey: legacy.customFontKey,
    audioFileName: legacy.audioFileName,
    srtFileName: legacy.srtFileName,
    filePath: legacy.filePath,
    createdAt: legacy.createdAt,
    updatedAt: legacy.updatedAt,
  };
}
