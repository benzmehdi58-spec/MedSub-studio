import { create } from "zustand";
import type { TimelineMarker } from "../types/sequence";

export interface NavigationState {
  playheadFrame: number;
  timelineZoom: number;
  scrollLeft: number;
  markers: TimelineMarker[];
  snapEnabled: boolean;
  snappingGuideFrame: number | null;
  inMarkFrame: number | null;
  outMarkFrame: number | null;
  showWaveforms: boolean;
  showThumbnails: boolean;
  showClipNames: boolean;
  autoScroll: boolean;

  setPlayheadFrame: (frame: number) => void;
  setZoom: (zoom: number) => void;
  setScrollLeft: (offset: number) => void;
  addMarker: (marker: TimelineMarker) => void;
  deleteMarker: (id: string) => void;
  setMarkers: (markers: TimelineMarker[]) => void;
  setSnapEnabled: (enabled: boolean) => void;
  setSnappingGuideFrame: (frame: number | null) => void;
  setInOutMarks: (inFrame: number | null, outFrame: number | null) => void;
  setShowWaveforms: (show: boolean) => void;
  setShowThumbnails: (show: boolean) => void;
  setShowClipNames: (show: boolean) => void;
  setAutoScroll: (enabled: boolean) => void;
  toggleWaveforms: () => void;
  toggleThumbnails: () => void;
  toggleClipNames: () => void;
  toggleAutoScroll: () => void;
}

const normalizeFrame = (frame: number): number => {
  if (!Number.isFinite(frame)) return 0;
  const rounded = Math.round(frame);
  return rounded <= 0 ? 0 : rounded;
};

export const useNavigationStore = create<NavigationState>((set) => ({
  playheadFrame: 0,
  timelineZoom: 1.0,
  scrollLeft: 0,
  markers: [],
  snapEnabled: true,
  snappingGuideFrame: null,
  inMarkFrame: null,
  outMarkFrame: null,
  showWaveforms: true,
  showThumbnails: true,
  showClipNames: true,
  autoScroll: true,

  setPlayheadFrame: (frame) => {
    const next = normalizeFrame(frame);
    set((state) => (state.playheadFrame === next ? state : { playheadFrame: next }));
  },

  setZoom: (zoom) => {
    const safe = Number.isFinite(zoom) ? Math.max(0.1, Math.min(64, zoom)) : 1.0;
    set((state) => (state.timelineZoom === safe ? state : { timelineZoom: safe }));
  },

  setScrollLeft: (offset) => {
    const safe = Number.isFinite(offset) ? Math.max(0, offset) : 0;
    set((state) => (state.scrollLeft === safe ? state : { scrollLeft: safe }));
  },

  addMarker: (marker) => {
    const normalized: TimelineMarker = {
      ...marker,
      frame: normalizeFrame(marker.frame),
    };
    set((state) => {
      const filtered = state.markers.filter((m) => m.id !== normalized.id);
      const next = [...filtered, normalized].sort((a, b) => a.frame - b.frame);
      return { markers: next };
    });
  },

  deleteMarker: (id) => {
    set((state) => {
      if (!state.markers.some((m) => m.id === id)) return state;
      return { markers: state.markers.filter((m) => m.id !== id) };
    });
  },

  setMarkers: (markers) => {
    const next = [...markers]
      .map((m) => ({ ...m, frame: normalizeFrame(m.frame) }))
      .sort((a, b) => a.frame - b.frame);
    set({ markers: next });
  },

  setSnapEnabled: (enabled) => {
    set((state) => (state.snapEnabled === enabled ? state : { snapEnabled: enabled }));
  },

  setSnappingGuideFrame: (frame) => {
    const next = frame === null ? null : normalizeFrame(frame);
    set((state) =>
      state.snappingGuideFrame === next ? state : { snappingGuideFrame: next },
    );
  },

  setInOutMarks: (inFrame, outFrame) => {
    const nextIn = inFrame === null ? null : normalizeFrame(inFrame);
    const nextOut = outFrame === null ? null : normalizeFrame(outFrame);
    set((state) =>
      state.inMarkFrame === nextIn && state.outMarkFrame === nextOut
        ? state
        : { inMarkFrame: nextIn, outMarkFrame: nextOut },
    );
  },

  setShowWaveforms: (show) => {
    set((state) => (state.showWaveforms === show ? state : { showWaveforms: show }));
  },

  setShowThumbnails: (show) => {
    set((state) => (state.showThumbnails === show ? state : { showThumbnails: show }));
  },

  setShowClipNames: (show) => {
    set((state) => (state.showClipNames === show ? state : { showClipNames: show }));
  },

  setAutoScroll: (enabled) => {
    set((state) => (state.autoScroll === enabled ? state : { autoScroll: enabled }));
  },

  toggleWaveforms: () => set((state) => ({ showWaveforms: !state.showWaveforms })),
  toggleThumbnails: () => set((state) => ({ showThumbnails: !state.showThumbnails })),
  toggleClipNames: () => set((state) => ({ showClipNames: !state.showClipNames })),
  toggleAutoScroll: () => set((state) => ({ autoScroll: !state.autoScroll })),
}));

// Frozen Selectors (all primitive or direct state references — Zustand v5 safe)
export const usePlayheadFrame = (): number =>
  useNavigationStore((state) => state.playheadFrame);

export const useTimelineZoom = (): number =>
  useNavigationStore((state) => state.timelineZoom);

export const useScrollLeft = (): number =>
  useNavigationStore((state) => state.scrollLeft);

export const useMarkers = (): TimelineMarker[] =>
  useNavigationStore((state) => state.markers);

export const useSnapEnabled = (): boolean =>
  useNavigationStore((state) => state.snapEnabled);

export const useSnappingGuideFrame = (): number | null =>
  useNavigationStore((state) => state.snappingGuideFrame);

export const useInMarkFrame = (): number | null =>
  useNavigationStore((state) => state.inMarkFrame);

export const useOutMarkFrame = (): number | null =>
  useNavigationStore((state) => state.outMarkFrame);

export const useShowWaveforms = (): boolean =>
  useNavigationStore((state) => state.showWaveforms);

export const useShowThumbnails = (): boolean =>
  useNavigationStore((state) => state.showThumbnails);

export const useShowClipNames = (): boolean =>
  useNavigationStore((state) => state.showClipNames);

export const useAutoScroll = (): boolean =>
  useNavigationStore((state) => state.autoScroll);
