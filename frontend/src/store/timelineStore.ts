import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type {
  ClipboardPayload,
  TimelineClip,
  TimelineTrack,
  ToolMode,
} from "../types/sequence";

export const MIN_TRACK_HEIGHT = 24 as const;
export const MAX_TRACK_HEIGHT = 360 as const;

export function createDefaultTracks(): TimelineTrack[] {
  return [
    {
      id: "trk_v_background",
      type: "video",
      kind: "background",
      name: "Background Track (V2)",
      index: 0,
      height: 48,
      locked: false,
      hidden: false,
      muted: false,
      solo: false,
      syncLock: true,
      targeted: false,
    },
    {
      id: "trk_v_speaker",
      type: "video",
      kind: "speaker",
      name: "Video / Subject (V1)",
      index: 1,
      height: 54,
      locked: false,
      hidden: false,
      muted: false,
      solo: false,
      syncLock: true,
      targeted: true,
    },
    {
      id: "trk_v_broll",
      type: "video",
      kind: "broll",
      name: "B-Roll",
      index: 2,
      height: 42,
      locked: false,
      hidden: false,
      muted: false,
      solo: false,
      syncLock: true,
      targeted: false,
    },
    {
      id: "trk_v_overlay",
      type: "video",
      kind: "overlay",
      name: "Overlay Track (V3)",
      index: 3,
      height: 42,
      locked: false,
      hidden: false,
      muted: false,
      solo: false,
      syncLock: true,
      targeted: false,
    },
    {
      id: "trk_v_motion",
      type: "video",
      kind: "motion",
      name: "Studio Cards",
      index: 4,
      height: 38,
      locked: false,
      hidden: false,
      muted: false,
      solo: false,
      syncLock: true,
      targeted: false,
    },
    {
      id: "trk_v_subtitle",
      type: "subtitle",
      kind: "subtitle",
      name: "Subtitle Track (S1)",
      index: 5,
      height: 48,
      locked: false,
      hidden: false,
      muted: false,
      solo: false,
      syncLock: true,
      targeted: true,
    },
    {
      id: "trk_a_voice",
      type: "audio",
      kind: "voice",
      name: "Audio Track (A1)",
      index: 6,
      height: 60,
      locked: false,
      hidden: false,
      muted: false,
      solo: false,
      syncLock: true,
      targeted: true,
    },
    {
      id: "trk_a_music",
      type: "audio",
      kind: "music",
      name: "Music Track (A2)",
      index: 7,
      height: 46,
      locked: false,
      hidden: false,
      muted: false,
      solo: false,
      syncLock: false,
      targeted: false,
    },
    {
      id: "trk_a_sfx",
      type: "audio",
      kind: "sfx",
      name: "Sound FX",
      index: 8,
      height: 38,
      locked: false,
      hidden: false,
      muted: false,
      solo: false,
      syncLock: true,
      targeted: false,
    },
  ];
}

export interface TimelineState {
  tracks: TimelineTrack[];
  clips: TimelineClip[];
  selectedClipIds: string[];
  selectedTrackId: string | null;
  activeTool: ToolMode;
  clipboard: ClipboardPayload | null;

  setTracks: (tracks: TimelineTrack[]) => void;
  setClips: (clips: TimelineClip[]) => void;
  updateClip: (id: string, patch: Partial<TimelineClip>) => void;
  addClip: (clip: TimelineClip) => void;
  deleteClips: (ids: string[]) => void;
  selectClips: (ids: string[]) => void;
  setTool: (mode: ToolMode) => void;
  setClipboard: (payload: ClipboardPayload | null) => void;
  updateTrack: (id: string, patch: Partial<TimelineTrack>) => void;
  addTrack: (track: TimelineTrack) => void;
  deleteTrack: (id: string) => void;
  reorderTracks: (ids: string[]) => void;
  selectTrack: (id: string | null) => void;
}

const clampTrackHeight = (height: number): number =>
  Math.max(MIN_TRACK_HEIGHT, Math.min(MAX_TRACK_HEIGHT, Math.round(height)));

export const useTimelineStore = create<TimelineState>((set) => ({
  tracks: createDefaultTracks(),
  clips: [],
  selectedClipIds: [],
  selectedTrackId: null,
  activeTool: "select",
  clipboard: null,

  setTracks: (tracks) => {
    const normalized = tracks.map((t, idx) => ({
      ...t,
      index: typeof t.index === "number" ? t.index : idx,
      height: clampTrackHeight(t.height),
    }));
    set({ tracks: normalized });
  },

  setClips: (clips) => {
    set({ clips: [...clips] });
  },

  updateClip: (id, patch) => {
    set((state) => {
      let changed = false;
      const nextClips = state.clips.map((clip) => {
        if (clip.id !== id) return clip;
        changed = true;
        return { ...clip, ...patch };
      });
      return changed ? { clips: nextClips } : state;
    });
  },

  addClip: (clip) => {
    set((state) => ({
      clips: [...state.clips.filter((c) => c.id !== clip.id), clip],
    }));
  },

  deleteClips: (ids) => {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    set((state) => ({
      clips: state.clips.filter((c) => !idSet.has(c.id)),
      selectedClipIds: state.selectedClipIds.filter((cid) => !idSet.has(cid)),
    }));
  },

  selectClips: (ids) => {
    const unique = Array.from(new Set(ids));
    set((state) => {
      if (
        unique.length === state.selectedClipIds.length &&
        unique.every((v, i) => v === state.selectedClipIds[i])
      ) {
        return state;
      }
      return { selectedClipIds: unique };
    });
  },

  setTool: (mode) => {
    set((state) => (state.activeTool === mode ? state : { activeTool: mode }));
  },

  setClipboard: (payload) => {
    set({ clipboard: payload });
  },

  updateTrack: (id, patch) => {
    set((state) => {
      let changed = false;
      const nextTracks = state.tracks.map((track) => {
        if (track.id !== id) return track;
        changed = true;
        const nextHeight =
          patch.height !== undefined ? clampTrackHeight(patch.height) : track.height;
        return { ...track, ...patch, height: nextHeight };
      });
      return changed ? { tracks: nextTracks } : state;
    });
  },

  addTrack: (track) => {
    set((state) => {
      if (state.tracks.some((t) => t.id === track.id)) return state;
      const nextTrack: TimelineTrack = {
        ...track,
        height: clampTrackHeight(track.height),
        index: Number.isFinite(track.index) ? track.index : state.tracks.length,
      };
      const nextTracks = [...state.tracks, nextTrack]
        .sort((a, b) => a.index - b.index)
        .map((t, idx) => ({ ...t, index: idx }));
      return { tracks: nextTracks };
    });
  },

  deleteTrack: (id) => {
    set((state) => {
      if (!state.tracks.some((t) => t.id === id)) return state;
      const remainingTracks = state.tracks
        .filter((t) => t.id !== id)
        .map((t, idx) => ({ ...t, index: idx }));
      const removedClipIds = new Set(
        state.clips.filter((c) => c.trackId === id).map((c) => c.id),
      );
      return {
        tracks: remainingTracks,
        clips:
          removedClipIds.size > 0
            ? state.clips.filter((c) => c.trackId !== id)
            : state.clips,
        selectedClipIds:
          removedClipIds.size > 0
            ? state.selectedClipIds.filter((cid) => !removedClipIds.has(cid))
            : state.selectedClipIds,
        selectedTrackId: state.selectedTrackId === id ? null : state.selectedTrackId,
      };
    });
  },

  reorderTracks: (ids) => {
    set((state) => {
      const byId = new Map(state.tracks.map((t) => [t.id, t]));
      const ordered: TimelineTrack[] = [];
      const seen = new Set<string>();
      for (const id of ids) {
        const found = byId.get(id);
        if (found && !seen.has(id)) {
          seen.add(id);
          ordered.push(found);
        }
      }
      for (const t of state.tracks) {
        if (!seen.has(t.id)) {
          ordered.push(t);
        }
      }
      return {
        tracks: ordered.map((t, idx) => ({ ...t, index: idx })),
      };
    });
  },

  selectTrack: (id) => {
    set((state) => (state.selectedTrackId === id ? state : { selectedTrackId: id }));
  },
}));

// Frozen Selectors — safe under Zustand v5 useSyncExternalStore
export const useTracks = (): TimelineTrack[] =>
  useTimelineStore((state) => state.tracks);

export const useTrack = (id: string): TimelineTrack | undefined =>
  useTimelineStore((state) => state.tracks.find((t) => t.id === id));

export const useClips = (trackId?: string): TimelineClip[] =>
  useTimelineStore(
    useShallow((state) =>
      trackId === undefined
        ? state.clips
        : state.clips.filter((c) => c.trackId === trackId),
    ),
  );

export const useSelectedClips = (): TimelineClip[] =>
  useTimelineStore(
    useShallow((state) => {
      if (state.selectedClipIds.length === 0) return [];
      const selectedSet = new Set(state.selectedClipIds);
      return state.clips.filter((c) => selectedSet.has(c.id));
    }),
  );

export const useActiveTool = (): ToolMode =>
  useTimelineStore((state) => state.activeTool);

export const useSelectedClipIds = (): string[] =>
  useTimelineStore((state) => state.selectedClipIds);

export const useSelectedTrackId = (): string | null =>
  useTimelineStore((state) => state.selectedTrackId);

export const useClipboard = (): ClipboardPayload | null =>
  useTimelineStore((state) => state.clipboard);
