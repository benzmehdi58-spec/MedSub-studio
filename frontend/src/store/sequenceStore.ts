import { create } from "zustand";
import type {
  Sequence,
  SequenceConfig,
  SequenceViewState,
  TimelineAudioClipSpecPayload,
  TimelineBackgroundClipSpecPayload,
  TimelineClipSpecPayload,
  TimelineOverlayClipSpecPayload,
  TimelineSpecPayload,
} from "../types/sequence";
import { useHistoryStore } from "./historyStore";
import { useNavigationStore } from "./navigationStore";
import { createDefaultTracks, useTimelineStore } from "./timelineStore";

export const DEFAULT_SEQUENCE_ID = "seq_default" as const;

export function createDefaultSequenceViewState(): SequenceViewState {
  return {
    playheadFrame: 0,
    inMarkFrame: null,
    outMarkFrame: null,
    selectedClipIds: [],
    selectedTrackId: null,
    timelineZoom: 1.0,
    scrollLeft: 0,
    showWaveforms: true,
    showThumbnails: true,
    showClipNames: true,
  };
}

export function createDefaultSequence(overrides?: Partial<Sequence>): Sequence {
  const id = overrides?.id ?? DEFAULT_SEQUENCE_ID;
  const name = overrides?.name ?? "Main Sequence";
  const defaultConfig: SequenceConfig = {
    id,
    name,
    aspectRatio: "9:16",
    width: 1080,
    height: 1920,
    fps: 30,
    sampleRate: 48000,
    timecodeDropFrame: false,
    totalDurationFrames: 0,
  };

  return {
    id,
    name,
    config: {
      ...defaultConfig,
      ...(overrides?.config ?? {}),
      id: overrides?.config?.id ?? id,
      name: overrides?.config?.name ?? name,
      timecodeDropFrame: false,
    },
    tracks: overrides?.tracks ? [...overrides.tracks] : createDefaultTracks(),
    clips: overrides?.clips ? [...overrides.clips] : [],
    markers: overrides?.markers ? [...overrides.markers] : [],
  };
}

/**
 * Pure serializer converting a Sequence v2 into the backend TimelineSpecPayload contract (§4.2-4.3).
 */
export function serializeSequenceToTimelineSpec(
  sequence: Sequence,
  cuesOverride?: any[],
): TimelineSpecPayload {
  const fps = Math.max(1, Math.round(sequence.config.fps || 30));
  const tracks = sequence.tracks ?? [];
  const clips = sequence.clips ?? [];

  const trackById = new Map(tracks.map((t) => [t.id, t]));
  const hasSoloAudioTrack = tracks.some((t) => t.type === "audio" && t.solo);

  const track_visibility: Record<string, boolean> = {};
  for (const track of tracks) {
    track_visibility[track.id] = !track.hidden;
  }

  const speaker_clips: TimelineClipSpecPayload[] = [];
  const background_clips: TimelineBackgroundClipSpecPayload[] = [];
  const overlay_clips: TimelineOverlayClipSpecPayload[] = [];
  const audio_clips: TimelineAudioClipSpecPayload[] = [];
  const derivedCues: any[] = [];

  let maxEndFrame = 0;

  for (const clip of clips) {
    const startFrame = Math.max(0, Math.round(clip.startFrame));
    const endFrame = Math.max(startFrame, Math.round(clip.endFrame));
    if (endFrame > maxEndFrame) maxEndFrame = endFrame;

    const track = trackById.get(clip.trackId);
    const kind = track?.kind;
    const baseClip: TimelineClipSpecPayload = {
      id: clip.id,
      track_id: clip.trackId,
      startFrame,
      endFrame,
      sourceIn: Number.isFinite(clip.sourceIn) ? clip.sourceIn : 0,
      sourceOut: Number.isFinite(clip.sourceOut) ? clip.sourceOut : 0,
      enabled: Boolean(clip.enabled),
      media_path: clip.assetPath ?? clip.assetUrl ?? null,
    };

    if (kind === "speaker") {
      speaker_clips.push({
        ...baseClip,
        key_mode: clip.keyMode ?? "chroma",
        ...(clip.matteCacheKey ? { matte_cache_key: clip.matteCacheKey } : {}),
        ...(clip.matteUrl && clip.matteUrl.startsWith("/api/media/matte/")
          ? { matte_path: clip.matteUrl }
          : {}),
        ...(typeof clip.aiEdgeRefine === "number" ? { ai_edge_refine: clip.aiEdgeRefine } : {}),
        ...(typeof clip.aiFeather === "number" ? { ai_feather: clip.aiFeather } : {}),
      });
    } else if (kind === "background") {
      background_clips.push({
        ...baseClip,
        theme_id: clip.themeId ?? clip.assetKey ?? "room_teal_slats",
        fit_mode: clip.transform?.fitMode ?? "fill",
        scale: clip.transform?.scale ?? 1.0,
        pan_x: clip.transform?.panX ?? 0.0,
        pan_y: clip.transform?.panY ?? 0.0,
        rotation: clip.transform?.rotation ?? 0.0,
        opacity: clip.transform?.opacity ?? 1.0,
        blur: Number(clip.visualAdjustments?.blur ?? 0.0),
        dim: Number(clip.visualAdjustments?.dim ?? 0.0),
        crop_top: clip.transform?.cropTop ?? 0.0,
        crop_bottom: clip.transform?.cropBottom ?? 0.0,
        crop_left: clip.transform?.cropLeft ?? 0.0,
        crop_right: clip.transform?.cropRight ?? 0.0,
      });
    } else if (
      kind === "overlay" ||
      kind === "motion" ||
      clip.mediaType === "graphic"
    ) {
      overlay_clips.push({
        ...baseClip,
        x: clip.transform?.x ?? 50.0,
        y: clip.transform?.y ?? 50.0,
        scale: clip.transform?.scale ?? 1.0,
        rotation: clip.transform?.rotation ?? 0.0,
        opacity: clip.transform?.opacity ?? 1.0,
      });
    } else if (
      track?.type === "audio" ||
      kind === "voice" ||
      kind === "music" ||
      kind === "sfx" ||
      clip.mediaType === "audio"
    ) {
      const effectiveMuted =
        Boolean(track?.muted) ||
        !clip.enabled ||
        (hasSoloAudioTrack && !Boolean(track?.solo));
      audio_clips.push({
        ...baseClip,
        volume: clip.audioGain ?? 1.0,
        fade_in: (clip.fadeInFrames ?? 0) / fps,
        fade_out: (clip.fadeOutFrames ?? 0) / fps,
        muted: effectiveMuted,
        solo: Boolean(track?.solo),
      });
    } else if (
      track?.type === "subtitle" ||
      kind === "subtitle" ||
      clip.mediaType === "subtitle"
    ) {
      if (!cuesOverride && clip.enabled && !(track?.hidden ?? false)) {
        derivedCues.push({
          start: startFrame / fps,
          end: endFrame / fps,
          text: clip.cueData?.text ?? clip.name ?? "",
          words: clip.cueData?.words ?? [],
          visual_plan: clip.cueData?.visual_plan,
          broll_clip_path: clip.cueData?.broll_clip_path,
          broll_preview_url: clip.cueData?.broll_preview_url,
        });
      }
    }
  }

  const cues = cuesOverride
    ? cuesOverride
    : derivedCues
        .sort((a, b) => a.start - b.start)
        .map((c, index) => ({ ...c, index }));

  return {
    sequence_config: {
      id: sequence.config.id,
      name: sequence.config.name,
      aspect_ratio: sequence.config.aspectRatio,
      width: sequence.config.width,
      height: sequence.config.height,
      fps,
      sample_rate: sequence.config.sampleRate || 48000,
      timecode_drop_frame: false,
      total_duration_frames:
        sequence.config.totalDurationFrames > 0
          ? Math.round(sequence.config.totalDurationFrames)
          : maxEndFrame,
    },
    speaker_clips,
    background_clips,
    overlay_clips,
    audio_clips,
    cues,
    track_visibility,
  };
}

let isHydratingStores = false;

function captureLiveViewState(): SequenceViewState {
  const tl = useTimelineStore.getState();
  const nav = useNavigationStore.getState();
  return {
    playheadFrame: nav.playheadFrame,
    inMarkFrame: nav.inMarkFrame,
    outMarkFrame: nav.outMarkFrame,
    selectedClipIds: [...tl.selectedClipIds],
    selectedTrackId: tl.selectedTrackId,
    timelineZoom: nav.timelineZoom,
    scrollLeft: nav.scrollLeft,
    showWaveforms: nav.showWaveforms,
    showThumbnails: nav.showThumbnails,
    showClipNames: nav.showClipNames,
  };
}

function hydrateStoresForSequence(
  seq: Sequence,
  viewState: SequenceViewState,
): void {
  isHydratingStores = true;
  try {
    const tl = useTimelineStore.getState();
    tl.setTracks(seq.tracks);
    tl.setClips(seq.clips);
    tl.selectClips(viewState.selectedClipIds);
    tl.selectTrack(viewState.selectedTrackId);

    const nav = useNavigationStore.getState();
    nav.setMarkers(seq.markers);
    nav.setPlayheadFrame(viewState.playheadFrame);
    nav.setInOutMarks(viewState.inMarkFrame, viewState.outMarkFrame);
    nav.setZoom(viewState.timelineZoom);
    nav.setScrollLeft(viewState.scrollLeft);
    nav.setShowWaveforms(viewState.showWaveforms);
    nav.setShowThumbnails(viewState.showThumbnails);
    nav.setShowClipNames(viewState.showClipNames);

    useHistoryStore.getState().syncActiveSequenceHistory(seq.id);
  } finally {
    isHydratingStores = false;
  }
}

export interface SequenceState {
  activeSequenceId: string;
  sequences: Sequence[];
  viewStatesBySequenceId: Record<string, SequenceViewState>;
  hydratedSequenceId: string | null;

  setActiveSequenceId: (id: string) => void;
  updateSequenceConfig: (id: string, config: Partial<SequenceConfig>) => void;
  addSequence: (seq: Sequence) => void;
  deleteSequence: (id: string) => void;
  renameSequence: (id: string, name: string) => void;
  loadSequences: (
    sequences: Sequence[],
    activeSequenceId?: string,
    viewStates?: Record<string, SequenceViewState>,
  ) => void;
  getProjectViewStates: () => Record<string, SequenceViewState>;
  serializeActiveSequenceToTimelineSpec: (cuesOverride?: any[]) => TimelineSpecPayload;
}

const initialSequence = createDefaultSequence();

export const useSequenceStore = create<SequenceState>((set, get) => ({
  activeSequenceId: initialSequence.id,
  sequences: [initialSequence],
  viewStatesBySequenceId: {
    [initialSequence.id]: createDefaultSequenceViewState(),
  },
  hydratedSequenceId: initialSequence.id,

  setActiveSequenceId: (id) => {
    const state = get();
    const targetSeq = state.sequences.find((s) => s.id === id);
    if (!targetSeq) return;
    if (state.activeSequenceId === id && state.hydratedSequenceId === id) return;

    const prevId = state.activeSequenceId;
    const shouldPersistPrev = state.hydratedSequenceId === prevId;
    const tl = useTimelineStore.getState();
    const nav = useNavigationStore.getState();

    const updatedSequences = shouldPersistPrev
      ? state.sequences.map((seq) =>
          seq.id === prevId
            ? {
                ...seq,
                tracks: tl.tracks,
                clips: tl.clips,
                markers: nav.markers,
              }
            : seq,
        )
      : state.sequences;

    const nextViewStates: Record<string, SequenceViewState> = {
      ...state.viewStatesBySequenceId,
    };
    if (shouldPersistPrev) {
      nextViewStates[prevId] = captureLiveViewState();
    }
    const targetViewState =
      nextViewStates[id] ?? createDefaultSequenceViewState();
    if (!nextViewStates[id]) {
      nextViewStates[id] = targetViewState;
    }

    const latestTargetSeq =
      updatedSequences.find((s) => s.id === id) ?? targetSeq;

    hydrateStoresForSequence(latestTargetSeq, targetViewState);

    set({
      activeSequenceId: id,
      sequences: updatedSequences,
      viewStatesBySequenceId: nextViewStates,
      hydratedSequenceId: id,
    });
  },

  updateSequenceConfig: (id, config) => {
    set((state) => {
      let found = false;
      const nextSequences = state.sequences.map((seq) => {
        if (seq.id !== id) return seq;
        found = true;
        const nextConfig: SequenceConfig = {
          ...seq.config,
          ...config,
          id: seq.config.id,
          timecodeDropFrame: false,
        };
        return {
          ...seq,
          name: config.name !== undefined ? config.name : seq.name,
          config: nextConfig,
        };
      });
      return found ? { sequences: nextSequences } : state;
    });
  },

  addSequence: (seq) => {
    const state = get();
    const normalizedSeq: Sequence = {
      ...seq,
      config: {
        ...seq.config,
        id: seq.config.id || seq.id,
        name: seq.config.name || seq.name,
        timecodeDropFrame: false,
      },
      tracks: seq.tracks.length > 0 ? [...seq.tracks] : createDefaultTracks(),
      clips: [...seq.clips],
      markers: [...seq.markers],
    };

    const exists = state.sequences.some((s) => s.id === normalizedSeq.id);
    const nextSequences = exists
      ? state.sequences.map((s) => (s.id === normalizedSeq.id ? normalizedSeq : s))
      : [...state.sequences, normalizedSeq];
    const nextViewStates: Record<string, SequenceViewState> = {
      ...state.viewStatesBySequenceId,
      [normalizedSeq.id]:
        state.viewStatesBySequenceId[normalizedSeq.id] ??
        createDefaultSequenceViewState(),
    };

    if (state.activeSequenceId === normalizedSeq.id) {
      hydrateStoresForSequence(normalizedSeq, nextViewStates[normalizedSeq.id]);
    }

    set({
      sequences: nextSequences,
      viewStatesBySequenceId: nextViewStates,
      hydratedSequenceId:
        state.activeSequenceId === normalizedSeq.id
          ? normalizedSeq.id
          : state.hydratedSequenceId,
    });
  },

  deleteSequence: (id) => {
    const state = get();
    if (state.sequences.length <= 1) return;
    const deletedIndex = state.sequences.findIndex((s) => s.id === id);
    if (deletedIndex === -1) return;

    const remaining = state.sequences.filter((s) => s.id !== id);
    const nextViewStates = { ...state.viewStatesBySequenceId };
    delete nextViewStates[id];
    useHistoryStore.getState().clearHistory(id);

    if (state.activeSequenceId === id) {
      const nextActive =
        remaining[Math.min(deletedIndex, remaining.length - 1)] ?? remaining[0];
      const nextView =
        nextViewStates[nextActive.id] ?? createDefaultSequenceViewState();
      nextViewStates[nextActive.id] = nextView;
      hydrateStoresForSequence(nextActive, nextView);
      set({
        activeSequenceId: nextActive.id,
        sequences: remaining,
        viewStatesBySequenceId: nextViewStates,
        hydratedSequenceId: nextActive.id,
      });
      return;
    }

    set({
      sequences: remaining,
      viewStatesBySequenceId: nextViewStates,
    });
  },

  renameSequence: (id, name) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    set((state) => {
      let found = false;
      const nextSequences = state.sequences.map((seq) => {
        if (seq.id !== id) return seq;
        found = true;
        return {
          ...seq,
          name: trimmed,
          config: {
            ...seq.config,
            name: trimmed,
          },
        };
      });
      return found ? { sequences: nextSequences } : state;
    });
  },

  loadSequences: (sequences, activeSequenceId, viewStates) => {
    const validSequences =
      sequences.length > 0 ? sequences : [createDefaultSequence()];
    const nextActiveId =
      activeSequenceId && validSequences.some((s) => s.id === activeSequenceId)
        ? activeSequenceId
        : validSequences[0].id;

    const nextViewStates: Record<string, SequenceViewState> = {};
    for (const seq of validSequences) {
      nextViewStates[seq.id] =
        viewStates?.[seq.id] ?? createDefaultSequenceViewState();
    }

    const activeSeq =
      validSequences.find((s) => s.id === nextActiveId) ?? validSequences[0];
    useHistoryStore.getState().clearHistory();
    hydrateStoresForSequence(activeSeq, nextViewStates[activeSeq.id]);

    set({
      activeSequenceId: activeSeq.id,
      sequences: validSequences,
      viewStatesBySequenceId: nextViewStates,
      hydratedSequenceId: activeSeq.id,
    });
  },

  getProjectViewStates: () => {
    const state = get();
    const next = { ...state.viewStatesBySequenceId };
    if (state.hydratedSequenceId === state.activeSequenceId) {
      next[state.activeSequenceId] = captureLiveViewState();
    }
    return next;
  },

  serializeActiveSequenceToTimelineSpec: (cuesOverride) => {
    const state = get();
    const active =
      state.sequences.find((s) => s.id === state.activeSequenceId) ??
      state.sequences[0];
    const tl = useTimelineStore.getState();
    const nav = useNavigationStore.getState();

    const liveSequence: Sequence =
      state.hydratedSequenceId === active.id
        ? {
            ...active,
            tracks: tl.tracks,
            clips: tl.clips,
            markers: nav.markers,
          }
        : active;

    return serializeSequenceToTimelineSpec(liveSequence, cuesOverride);
  },
}));

// Keep active sequence structural data (tracks, clips, markers) synced when
// timelineStore or navigationStore updates occur outside hydration.
useTimelineStore.subscribe((tlState, prevTlState) => {
  if (isHydratingStores) return;
  if (tlState.tracks === prevTlState.tracks && tlState.clips === prevTlState.clips) {
    return;
  }
  const seqState = useSequenceStore.getState();
  const activeId = seqState.activeSequenceId;
  if (seqState.hydratedSequenceId !== activeId) return;

  useSequenceStore.setState((curr) => ({
    sequences: curr.sequences.map((seq) =>
      seq.id === activeId
        ? { ...seq, tracks: tlState.tracks, clips: tlState.clips }
        : seq,
    ),
  }));
});

useNavigationStore.subscribe((navState, prevNavState) => {
  if (isHydratingStores) return;
  if (navState.markers === prevNavState.markers) return;
  const seqState = useSequenceStore.getState();
  const activeId = seqState.activeSequenceId;
  if (seqState.hydratedSequenceId !== activeId) return;

  useSequenceStore.setState((curr) => ({
    sequences: curr.sequences.map((seq) =>
      seq.id === activeId ? { ...seq, markers: navState.markers } : seq,
    ),
  }));
});

// Frozen Selectors — Zustand v5 reference-safe
export const useActiveSequence = (): Sequence | undefined =>
  useSequenceStore((state) =>
    state.sequences.find((seq) => seq.id === state.activeSequenceId),
  );

export const useSequenceList = (): Sequence[] =>
  useSequenceStore((state) => state.sequences);

export const useSequenceConfig = (): SequenceConfig | undefined =>
  useSequenceStore(
    (state) =>
      state.sequences.find((seq) => seq.id === state.activeSequenceId)?.config,
  );

export const useActiveSequenceId = (): string =>
  useSequenceStore((state) => state.activeSequenceId);
