import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { splitClipAtFrame, closeGap } from "../../services/editingEngine";
import { useCanRedo, useCanUndo, useHistoryStore } from "../../store/historyStore";
import {
  useMarkers,
  useNavigationStore,
  useShowClipNames,
  useShowThumbnails,
  useShowWaveforms,
  useSnapEnabled,
  useTimelineZoom,
} from "../../store/navigationStore";
import { useSequenceConfig } from "../../store/sequenceStore";
import {
  MAX_TRACK_HEIGHT,
  MIN_TRACK_HEIGHT,
  useActiveTool,
  useClips,
  useSelectedClipIds,
  useSelectedTrackId,
  useTimelineStore,
  useTracks,
} from "../../store/timelineStore";
import type {
  GapSpan,
  TimelineClip,
  TimelineTrack,
  ToolMode,
  TrackType,
} from "../../types/clip";
import type { ClipDragMode } from "./ClipItem";
import { ContextMenu, type ContextMenuTarget } from "./ContextMenu";
import { addTrackByType, TrackHeaderColumn } from "./TrackHeaderColumn";
import { TrackRow } from "./TrackRow";

export const BASE_PIXELS_PER_SECOND = 90;

export const MIN_TIMELINE_HEIGHT = 180;
export const MAX_TIMELINE_HEIGHT = 680;
export const MIN_HEADER_WIDTH = 180;
export const MAX_HEADER_WIDTH = 420;
const SPLIT_BAR_HEIGHT = 22;
const EMPTY_CLIPS: TimelineClip[] = [];

export function computePixelsPerFrame(
  timelineZoom: number,
  fps: number,
): number {
  const safeZoom =
    Number.isFinite(timelineZoom) && timelineZoom > 0 ? timelineZoom : 1;
  const safeFps = Number.isFinite(fps) && fps >= 1 ? fps : 30;
  return Math.max(0.05, (BASE_PIXELS_PER_SECOND * safeZoom) / safeFps);
}

/**
 * Adjusts all timeline track heights by `deltaPx`, clamped to `[24px, 360px]`.
 * Exported for both global NLE keyboard shortcuts (`Shift+=` / `Shift+-`) and
 * TimelinePanel local key handling.
 */
export function resizeAllTracksDelta(deltaPx: number): void {
  const tl = useTimelineStore.getState();
  const safeDelta = Number.isFinite(deltaPx) ? Math.round(deltaPx) : 0;
  if (safeDelta === 0 || tl.tracks.length === 0) return;

  const nextTracks = tl.tracks.map((track) => ({
    ...track,
    height: Math.max(
      MIN_TRACK_HEIGHT,
      Math.min(MAX_TRACK_HEIGHT, Math.round(track.height + safeDelta)),
    ),
  }));
  tl.setTracks(nextTracks);
}

export interface TimelinePanelProps {
  rulerSlot?: React.ReactNode;
  zoomNavigatorSlot?: React.ReactNode;
  snappingOverlaySlot?: React.ReactNode;
  timecodeSlot?: React.ReactNode;
  renderClipBody?: (clip: TimelineClip) => React.ReactNode;
  onDragStartClip?: (
    e: React.PointerEvent,
    clip: TimelineClip,
    mode: ClipDragMode,
  ) => void;
  onSeekFrame?: (frame: number) => void;
  onOpenSubtitleStyle?: (trackId: string) => void;
  onRequestAiMatte?: (
    clipId: string,
    options?: { force?: boolean },
  ) => void;
  onCancelAiMatte?: (clipId: string) => void;
  defaultHeaderWidth?: number;
  defaultHeight?: number;
  className?: string;
}

interface ToolButtonConfig {
  id: ToolMode;
  label: string;
  shortcut?: string;
  title: string;
}

const TOOL_BUTTONS: ToolButtonConfig[] = [
  { id: "select", label: "Select", shortcut: "V", title: "Selection Tool (V)" },
  { id: "razor", label: "Razor", shortcut: "C", title: "Razor Tool (C)" },
  { id: "roll", label: "Roll", shortcut: "B", title: "Rolling Edit Tool (B)" },
  { id: "slip", label: "Slip", title: "Slip Tool" },
  { id: "slide", label: "Slide", title: "Slide Tool" },
  { id: "hand", label: "Hand", shortcut: "H", title: "Hand Pan Tool (H)" },
];

const clamp = (val: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, val));

export const TimelinePanel: React.FC<TimelinePanelProps> = ({
  rulerSlot,
  zoomNavigatorSlot,
  snappingOverlaySlot,
  timecodeSlot,
  renderClipBody,
  onDragStartClip,
  onSeekFrame,
  onOpenSubtitleStyle,
  onRequestAiMatte,
  onCancelAiMatte,
  defaultHeaderWidth = 260,
  defaultHeight = 320,
  className,
}) => {
  const tracks = useTracks();
  const clips = useClips();
  const selectedClipIds = useSelectedClipIds();
  const selectedTrackId = useSelectedTrackId();
  const activeTool = useActiveTool();

  const setTool = useTimelineStore((s) => s.setTool);
  const selectClips = useTimelineStore((s) => s.selectClips);
  const selectTrack = useTimelineStore((s) => s.selectTrack);

  const sequenceConfig = useSequenceConfig();
  const timelineZoom = useTimelineZoom();
  const markers = useMarkers();
  const snapEnabled = useSnapEnabled();
  const showWaveforms = useShowWaveforms();
  const showThumbnails = useShowThumbnails();
  const showClipNames = useShowClipNames();

  const setSnapEnabled = useNavigationStore((s) => s.setSnapEnabled);
  const setScrollLeft = useNavigationStore((s) => s.setScrollLeft);
  const setZoom = useNavigationStore((s) => s.setZoom);
  const setPlayheadFrame = useNavigationStore((s) => s.setPlayheadFrame);
  const toggleWaveforms = useNavigationStore((s) => s.toggleWaveforms);
  const toggleThumbnails = useNavigationStore((s) => s.toggleThumbnails);
  const toggleClipNames = useNavigationStore((s) => s.toggleClipNames);

  const canUndo = useCanUndo();
  const canRedo = useCanRedo();
  const undo = useHistoryStore((s) => s.undo);
  const redo = useHistoryStore((s) => s.redo);

  const [panelHeight, setPanelHeight] = useState<number>(() =>
    clamp(defaultHeight, MIN_TIMELINE_HEIGHT, MAX_TIMELINE_HEIGHT),
  );
  const [headerWidth, setHeaderWidth] = useState<number>(() =>
    clamp(defaultHeaderWidth, MIN_HEADER_WIDTH, MAX_HEADER_WIDTH),
  );
  const [avSplitRatio, setAvSplitRatio] = useState<number>(0.62);
  const [laneViewportWidth, setLaneViewportWidth] = useState<number>(900);
  const [renamingTrackId, setRenamingTrackId] = useState<string | null>(null);
  const [isDraggingPanelHeight, setIsDraggingPanelHeight] = useState(false);
  const [isDraggingHeaderWidth, setIsDraggingHeaderWidth] = useState(false);
  const [isDraggingAvSplit, setIsDraggingAvSplit] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    isOpen: boolean;
    x: number;
    y: number;
    target: ContextMenuTarget | null;
  }>({
    isOpen: false,
    x: 0,
    y: 0,
    target: null,
  });

  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const upperLaneScrollRef = useRef<HTMLDivElement | null>(null);
  const lowerLaneScrollRef = useRef<HTMLDivElement | null>(null);

  const fps = Math.max(1, Math.round(sequenceConfig?.fps ?? 30));
  const pixelsPerFrame = computePixelsPerFrame(timelineZoom, fps);

  const videoAndSubtitleTracks = useMemo(
    () => tracks.filter((t) => t.type !== "audio"),
    [tracks],
  );
  const audioTracks = useMemo(
    () => tracks.filter((t) => t.type === "audio"),
    [tracks],
  );

  const clipsByTrack = useMemo(() => {
    const map = new Map<string, TimelineClip[]>();
    for (const clip of clips) {
      const list = map.get(clip.trackId);
      if (list) {
        list.push(clip);
      } else {
        map.set(clip.trackId, [clip]);
      }
    }
    return map;
  }, [clips]);

  const timelineWidthPx = useMemo(() => {
    let maxFrame = sequenceConfig?.totalDurationFrames ?? 0;
    for (const c of clips) {
      if (c.endFrame > maxFrame) maxFrame = c.endFrame;
    }
    for (const m of markers) {
      const mEnd = m.frame + (m.durationFrames ?? 0);
      if (mEnd > maxFrame) maxFrame = mEnd;
    }
    const totalFrames = Math.max(fps * 60, maxFrame + fps * 15);
    return Math.max(
      laneViewportWidth,
      Math.ceil(totalFrames * pixelsPerFrame),
    );
  }, [
    clips,
    fps,
    laneViewportWidth,
    markers,
    pixelsPerFrame,
    sequenceConfig?.totalDurationFrames,
  ]);

  // Measure right lane viewport width for minimum timeline width
  useEffect(() => {
    const el = upperLaneScrollRef.current ?? lowerLaneScrollRef.current;
    if (!el) return;

    const updateWidth = () => {
      if (el.clientWidth > 0) {
        setLaneViewportWidth(el.clientWidth);
      }
    };
    updateWidth();

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, [headerWidth]);

  // Synchronize external navigationStore.scrollLeft -> DOM lane containers without React re-renders.
  const ignoreMirrorScrollRef = useRef<"upper" | "lower" | null>(null);

  useEffect(() => {
    const syncDomScroll = (scrollVal: number) => {
      if (
        upperLaneScrollRef.current &&
        Math.abs(upperLaneScrollRef.current.scrollLeft - scrollVal) > 1
      ) {
        ignoreMirrorScrollRef.current = "upper";
        upperLaneScrollRef.current.scrollLeft = scrollVal;
      }
      if (
        lowerLaneScrollRef.current &&
        Math.abs(lowerLaneScrollRef.current.scrollLeft - scrollVal) > 1
      ) {
        ignoreMirrorScrollRef.current = "lower";
        lowerLaneScrollRef.current.scrollLeft = scrollVal;
      }
    };

    let prevScroll = useNavigationStore.getState().scrollLeft;
    syncDomScroll(prevScroll);

    return useNavigationStore.subscribe((nav) => {
      if (nav.scrollLeft !== prevScroll) {
        prevScroll = nav.scrollLeft;
        syncDomScroll(prevScroll);
      }
    });
  }, [timelineWidthPx]);

  const handleLaneScroll = useCallback(
    (source: "upper" | "lower", nextScrollLeft: number) => {
      if (ignoreMirrorScrollRef.current === source) {
        ignoreMirrorScrollRef.current = null;
        return;
      }
      const safeScroll = Math.max(0, nextScrollLeft);
      if (
        source !== "upper" &&
        upperLaneScrollRef.current &&
        Math.abs(upperLaneScrollRef.current.scrollLeft - safeScroll) > 1
      ) {
        ignoreMirrorScrollRef.current = "upper";
        upperLaneScrollRef.current.scrollLeft = safeScroll;
      }
      if (
        source !== "lower" &&
        lowerLaneScrollRef.current &&
        Math.abs(lowerLaneScrollRef.current.scrollLeft - safeScroll) > 1
      ) {
        ignoreMirrorScrollRef.current = "lower";
        lowerLaneScrollRef.current.scrollLeft = safeScroll;
      }
      if (Math.abs(useNavigationStore.getState().scrollLeft - safeScroll) > 0.5) {
        setScrollLeft(safeScroll);
      }
    },
    [setScrollLeft],
  );

  const handleLaneWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      if (e.ctrlKey || e.metaKey || e.altKey) {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        const currZoom = useNavigationStore.getState().timelineZoom;
        setZoom(currZoom * factor);
        return;
      }

      if (e.shiftKey && Math.abs(e.deltaY) > 0 && Math.abs(e.deltaX) === 0) {
        const currScroll = useNavigationStore.getState().scrollLeft;
        const nextScroll = Math.max(0, currScroll + e.deltaY);
        setScrollLeft(nextScroll);
      }
    },
    [setScrollLeft, setZoom],
  );

  const startPanelHeightDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = panelHeight;
    setIsDraggingPanelHeight(true);

    const handleMove = (moveEvent: PointerEvent) => {
      const deltaY = startY - moveEvent.clientY;
      setPanelHeight(
        clamp(Math.round(startHeight + deltaY), MIN_TIMELINE_HEIGHT, MAX_TIMELINE_HEIGHT),
      );
    };

    const handleUp = () => {
      setIsDraggingPanelHeight(false);
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleUp);
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleUp);
  };

  const startHeaderWidthDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startWidth = headerWidth;
    setIsDraggingHeaderWidth(true);

    const handleMove = (moveEvent: PointerEvent) => {
      const nextWidth = startWidth + (moveEvent.clientX - startX);
      setHeaderWidth(
        clamp(Math.round(nextWidth), MIN_HEADER_WIDTH, MAX_HEADER_WIDTH),
      );
    };

    const handleUp = () => {
      setIsDraggingHeaderWidth(false);
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleUp);
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleUp);
  };

  const startAvSplitDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingAvSplit(true);

    const handleMove = (moveEvent: PointerEvent) => {
      const container = splitContainerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const usableHeight = Math.max(1, rect.height - SPLIT_BAR_HEIGHT);
      const rawRatio =
        (moveEvent.clientY - rect.top - SPLIT_BAR_HEIGHT / 2) / usableHeight;
      setAvSplitRatio(clamp(rawRatio, 0.2, 0.8));
    };

    const handleUp = () => {
      setIsDraggingAvSplit(false);
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleUp);
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleUp);
  };

  const handleSelectClip = useCallback(
    (clip: TimelineClip, e: React.MouseEvent | React.PointerEvent) => {
      const tl = useTimelineStore.getState();
      const currentSelected = tl.selectedClipIds;
      tl.selectTrack(clip.trackId);

      if (e.shiftKey || e.ctrlKey || e.metaKey) {
        if (e.type === "click") return;
        if (currentSelected.includes(clip.id)) {
          tl.selectClips(currentSelected.filter((id) => id !== clip.id));
        } else {
          tl.selectClips([...currentSelected, clip.id]);
        }
        return;
      }

      if (e.type === "click") {
        // Plain non-drag click collapses multi-selection to the clicked clip
        // (and any remaining unlocked link/group peers).
        if (currentSelected.length <= 1 && currentSelected[0] === clip.id) {
          return;
        }
      } else {
        if (e.button === 0 && currentSelected.includes(clip.id)) {
          return;
        }
        if (e.button === 2 && currentSelected.includes(clip.id)) {
          return;
        }
      }

      if (e.altKey) {
        tl.selectClips([clip.id]);
        return;
      }

      const trackById = new Map(tl.tracks.map((t) => [t.id, t]));
      const ids = new Set<string>([clip.id]);
      if (clip.linkGroupId || clip.groupId) {
        for (const candidate of tl.clips) {
          if (trackById.get(candidate.trackId)?.locked) continue;
          if (
            (clip.linkGroupId && candidate.linkGroupId === clip.linkGroupId) ||
            (clip.groupId && candidate.groupId === clip.groupId)
          ) {
            ids.add(candidate.id);
          }
        }
      }
      tl.selectClips(Array.from(ids));
    },
    [],
  );

  const handleRazorSplitClip = useCallback(
    (e: React.MouseEvent, clip: TimelineClip) => {
      const rect = e.currentTarget.getBoundingClientRect();
      let splitFrame: number;
      if (rect.width > 0) {
        const localPx = e.clientX - rect.left;
        splitFrame = Math.round(clip.startFrame + localPx / pixelsPerFrame);
      } else {
        splitFrame = useNavigationStore.getState().playheadFrame;
      }
      splitClipAtFrame(clip.id, splitFrame, { altKey: e.altKey });
    },
    [pixelsPerFrame],
  );

  const handlePointerDownEmptyLane = useCallback(
    (
      e: React.PointerEvent<HTMLDivElement>,
      track: TimelineTrack,
      _clickFrame: number,
    ) => {
      if (e.button !== 0) return;
      selectTrack(track.id);

      if (activeTool === "hand") {
        e.preventDefault();
        const startX = e.clientX;
        const startScroll = useNavigationStore.getState().scrollLeft;

        const handleMove = (moveEvent: PointerEvent) => {
          const dx = moveEvent.clientX - startX;
          setScrollLeft(Math.max(0, startScroll - dx));
        };
        const handleUp = () => {
          window.removeEventListener("pointermove", handleMove);
          window.removeEventListener("pointerup", handleUp);
          window.removeEventListener("pointercancel", handleUp);
        };
        window.addEventListener("pointermove", handleMove);
        window.addEventListener("pointerup", handleUp);
        window.addEventListener("pointercancel", handleUp);
        return;
      }

      if (!e.shiftKey && !e.ctrlKey && !e.metaKey) {
        selectClips([]);
      }
    },
    [activeTool, selectClips, selectTrack, setScrollLeft],
  );

  const handleContextMenuTrack = useCallback(
    (
      e: React.MouseEvent,
      track: TimelineTrack,
      gapRange?: GapSpan | null,
      clickFrame?: number,
    ) => {
      setContextMenu({
        isOpen: true,
        x: e.clientX,
        y: e.clientY,
        target: {
          mode: "track",
          track,
          gapRange: gapRange ?? null,
          clickFrame,
        },
      });
    },
    [],
  );

  const handleContextMenuClip = useCallback(
    (e: React.MouseEvent, clip: TimelineClip) => {
      const track = useTimelineStore
        .getState()
        .tracks.find((t) => t.id === clip.trackId);
      setContextMenu({
        isOpen: true,
        x: e.clientX,
        y: e.clientY,
        target: {
          mode: "clip",
          clip,
          track,
        },
      });
    },
    [],
  );

  const handleCloseGap = useCallback(
    (trackId: string, startFrame: number, endFrame: number) => {
      closeGap(trackId, startFrame, endFrame);
    },
    [],
  );

  const handleAddTrack = useCallback((type: TrackType) => {
    const created = addTrackByType(type);
    useTimelineStore.getState().selectTrack(created.id);
  }, []);

  const handleCloseContextMenu = useCallback(() => {
    setContextMenu((prev) =>
      prev.isOpen ? { ...prev, isOpen: false } : prev,
    );
  }, []);

  const handlePanelKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable)
    ) {
      return;
    }

    if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (e.key === "+" || e.key === "=" || e.code === "Equal") {
        e.preventDefault();
        resizeAllTracksDelta(8);
      } else if (e.key === "_" || e.key === "-" || e.code === "Minus") {
        e.preventDefault();
        resizeAllTracksDelta(-8);
      }
    }
  };

  const handleFallbackRulerClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const localX = Math.max(
      0,
      e.clientX - rect.left + useNavigationStore.getState().scrollLeft,
    );
    const frame = Math.max(0, Math.round(localX / pixelsPerFrame));
    setPlayheadFrame(frame);
    onSeekFrame?.(frame);
  };

  return (
    <section
      data-testid="timeline-panel"
      aria-label="Timeline Panel"
      tabIndex={-1}
      className={`nle-timeline-shell ${className ?? ""}`.trim()}
      style={{
        height: `${panelHeight}px`,
        flex: "0 0 auto",
        outline: "none",
      }}
      onKeyDown={handlePanelKeyDown}
    >
      {/* Top Horizontal Resize Splitter */}
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize timeline panel height"
        data-testid="timeline-panel-resizer"
        className={`timeline-resizer-h ${isDraggingPanelHeight ? "active" : ""}`.trim()}
        onPointerDown={startPanelHeightDrag}
      />

      {/* Toolbar Header */}
      <div
        data-testid="timeline-toolbar"
        className="nle-timeline-toolbar"
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "6px",
            flexWrap: "wrap",
          }}
        >
          <div
            role="toolbar"
            aria-label="Editing Tools"
            className="nle-tool-palette"
          >
            {TOOL_BUTTONS.map((tool) => {
              const active = activeTool === tool.id;
              return (
                <button
                  key={tool.id}
                  type="button"
                  data-testid={`tool-btn-${tool.id}`}
                  aria-pressed={active}
                  title={tool.title}
                  className={`nle-tool-btn ${active ? "active" : ""}`.trim()}
                  onClick={() => setTool(tool.id)}
                >
                  <span>{tool.label}</span>
                  {tool.shortcut ? (
                    <span
                      style={{
                        fontSize: "9px",
                        opacity: 0.72,
                        fontFamily:
                          "ui-monospace, SFMono-Regular, Menlo, monospace",
                      }}
                    >
                      ({tool.shortcut})
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          <div className="nle-tool-divider" />

          <button
            type="button"
            data-testid="toggle-snap-btn"
            aria-pressed={snapEnabled}
            title="Magnetic Snapping (N)"
            className={`nle-tool-btn ${snapEnabled ? "active" : ""}`.trim()}
            onClick={() => setSnapEnabled(!snapEnabled)}
          >
            Snap (N)
          </button>

          <div className="nle-tool-divider" />

          <button
            type="button"
            data-testid="timeline-undo-btn"
            title="Undo (Ctrl+Z)"
            disabled={!canUndo}
            className="nle-tool-btn"
            style={!canUndo ? { opacity: 0.4, cursor: "not-allowed" } : undefined}
            onClick={() => undo()}
          >
            Undo
          </button>
          <button
            type="button"
            data-testid="timeline-redo-btn"
            title="Redo (Ctrl+Shift+Z)"
            disabled={!canRedo}
            className="nle-tool-btn"
            style={!canRedo ? { opacity: 0.4, cursor: "not-allowed" } : undefined}
            onClick={() => redo()}
          >
            Redo
          </button>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "6px",
            flexWrap: "wrap",
          }}
        >
          <div className="nle-tool-palette">
            <button
              type="button"
              data-testid="toggle-waveforms-btn"
              aria-pressed={showWaveforms}
              title="Toggle Audio Waveforms"
              className={`nle-tool-btn ${showWaveforms ? "active" : ""}`.trim()}
              onClick={() => toggleWaveforms()}
            >
              Waveforms
            </button>
            <button
              type="button"
              data-testid="toggle-thumbnails-btn"
              aria-pressed={showThumbnails}
              title="Toggle Video Thumbnails"
              className={`nle-tool-btn ${showThumbnails ? "active" : ""}`.trim()}
              onClick={() => toggleThumbnails()}
            >
              Thumbnails
            </button>
            <button
              type="button"
              data-testid="toggle-clip-names-btn"
              aria-pressed={showClipNames}
              title="Toggle Clip Names"
              className={`nle-tool-btn ${showClipNames ? "active" : ""}`.trim()}
              onClick={() => toggleClipNames()}
            >
              Clip Names
            </button>
          </div>

          {timecodeSlot}
        </div>
      </div>

      {/* Main Split Workspace (Header Column + Lanes & Ruler) */}
      <div
        style={{
          position: "relative",
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        {/* Resizable Track Header Width Handle */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize track header column width"
          data-testid="track-header-width-resizer"
          className="header-w-resizer"
          style={{
            left: `${headerWidth - 3}px`,
            right: "auto",
            background: isDraggingHeaderWidth ? "#6366f1" : undefined,
          }}
          onPointerDown={startHeaderWidthDrag}
        />

        {/* Ruler Row */}
        <div
          style={{
            display: "flex",
            alignItems: "stretch",
            flexShrink: 0,
            borderBottom: "1px solid #202531",
            background: "#11141d",
          }}
        >
          <div
            data-testid="track-header-corner"
            style={{
              width: `${headerWidth}px`,
              flexShrink: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "0 8px",
              borderRight: "1px solid #273046",
              background: "#131724",
              fontSize: "10px",
              fontWeight: 700,
              color: "#94a3b8",
              boxSizing: "border-box",
              minHeight: "26px",
            }}
          >
            <span>Tracks ({tracks.length})</span>
            <span
              style={{
                fontSize: "9px",
                color: "#64748b",
                fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
              }}
            >
              {fps} fps
            </span>
          </div>

          <div
            data-testid="timeline-ruler-slot-wrap"
            style={{
              flex: 1,
              minWidth: 0,
              position: "relative",
              overflow: "hidden",
            }}
          >
            {rulerSlot ?? (
              <div
                data-testid="timeline-ruler-fallback"
                className="nle-time-ruler"
                onClick={handleFallbackRulerClick}
              />
            )}
          </div>
        </div>

        {/* Video/Subtitle + Persistent Split Bar + Audio Container */}
        <div
          ref={splitContainerRef}
          className="nle-av-split-container"
        >
          {/* Upper Section: Video & Subtitle Tracks */}
          <div
            data-testid="timeline-video-section"
            className="nle-tracks-scroll-region"
            style={{
              flex: `${avSplitRatio} 1 0%`,
              minHeight: "48px",
              display: "flex",
              alignItems: "flex-start",
              overflowY: "auto",
              overflowX: "hidden",
            }}
          >
            <TrackHeaderColumn
              tracks={videoAndSubtitleTracks}
              width={headerWidth}
              selectedTrackId={selectedTrackId}
              renamingTrackId={renamingTrackId}
              onRenameComplete={() => setRenamingTrackId(null)}
              onSelectTrack={selectTrack}
              onOpenSubtitleStyle={onOpenSubtitleStyle}
              onContextMenuTrack={(e, track) =>
                handleContextMenuTrack(e, track)
              }
            />

            <div
              ref={upperLaneScrollRef}
              data-testid="timeline-upper-lanes"
              className="timeline-scroll"
              style={{
                flex: 1,
                minWidth: 0,
                maxHeight: "none",
                overflowX: "auto",
                overflowY: "hidden",
              }}
              onScroll={(e) =>
                handleLaneScroll("upper", e.currentTarget.scrollLeft)
              }
              onWheel={handleLaneWheel}
            >
              <div
                style={{
                  width: `${timelineWidthPx}px`,
                  minWidth: "100%",
                  display: "flex",
                  flexDirection: "column",
                  transform: "translateZ(0)",
                  willChange: "transform",
                  contain: "layout style paint",
                }}
              >
                {videoAndSubtitleTracks.map((track) => (
                  <TrackRow
                    key={track.id}
                    track={track}
                    clips={clipsByTrack.get(track.id) ?? EMPTY_CLIPS}
                    pixelsPerFrame={pixelsPerFrame}
                    timelineWidthPx={timelineWidthPx}
                    selectedClipIds={selectedClipIds}
                    activeTool={activeTool}
                    isSelected={selectedTrackId === track.id}
                    showClipNames={showClipNames}
                    onSelectTrack={selectTrack}
                    onSelectClip={handleSelectClip}
                    onDragStartClip={onDragStartClip}
                    onRazorSplitClip={handleRazorSplitClip}
                    onContextMenuTrack={handleContextMenuTrack}
                    onContextMenuClip={handleContextMenuClip}
                    onCloseGap={handleCloseGap}
                    onPointerDownEmptyLane={handlePointerDownEmptyLane}
                    renderClipBody={renderClipBody}
                  />
                ))}
              </div>
            </div>
          </div>

          {/* Persistent Video / Audio Split Bar */}
          <div
            data-testid="av-split-bar"
            className="nle-tracks-split-divider"
            style={{
              height: `${SPLIT_BAR_HEIGHT}px`,
              flexShrink: 0,
              margin: 0,
            }}
          >
            <div
              className="nle-split-spacer"
              style={{
                width: `${headerWidth}px`,
                boxSizing: "border-box",
              }}
            >
              <span>V / A SPLIT</span>
              <div className="nle-split-actions">
                <button
                  type="button"
                  data-testid="add-video-track-btn"
                  title="Add Video Track"
                  className="nle-split-add-btn"
                  onClick={() => handleAddTrack("video")}
                >
                  +V
                </button>
                <button
                  type="button"
                  data-testid="add-subtitle-track-btn"
                  title="Add Subtitle Track"
                  className="nle-split-add-btn"
                  onClick={() => handleAddTrack("subtitle")}
                >
                  +S
                </button>
                <button
                  type="button"
                  data-testid="add-audio-track-btn"
                  title="Add Audio Track"
                  className="nle-split-add-btn"
                  onClick={() => handleAddTrack("audio")}
                >
                  +A
                </button>
              </div>
            </div>

            <div
              role="separator"
              aria-orientation="horizontal"
              aria-label="Adjust video and audio track split ratio"
              data-testid="av-split-drag-handle"
              className={`nle-av-split-handle ${isDraggingAvSplit ? "active" : ""}`.trim()}
              style={{
                flex: 1,
                height: "100%",
                borderTop: "none",
                borderBottom: "none",
              }}
              onPointerDown={startAvSplitDrag}
            >
              <span
                style={{
                  width: "32px",
                  height: "2px",
                  borderRadius: "2px",
                  background: "#36415c",
                }}
              />
            </div>
          </div>

          {/* Lower Section: Audio Tracks */}
          <div
            data-testid="timeline-audio-section"
            className="nle-tracks-scroll-region"
            style={{
              flex: `${1 - avSplitRatio} 1 0%`,
              minHeight: "48px",
              display: "flex",
              alignItems: "flex-start",
              overflowY: "auto",
              overflowX: "hidden",
            }}
          >
            <TrackHeaderColumn
              tracks={audioTracks}
              width={headerWidth}
              selectedTrackId={selectedTrackId}
              renamingTrackId={renamingTrackId}
              onRenameComplete={() => setRenamingTrackId(null)}
              onSelectTrack={selectTrack}
              onOpenSubtitleStyle={onOpenSubtitleStyle}
              onContextMenuTrack={(e, track) =>
                handleContextMenuTrack(e, track)
              }
            />

            <div
              ref={lowerLaneScrollRef}
              data-testid="timeline-lower-lanes"
              className="timeline-scroll"
              style={{
                flex: 1,
                minWidth: 0,
                maxHeight: "none",
                overflowX: "auto",
                overflowY: "hidden",
              }}
              onScroll={(e) =>
                handleLaneScroll("lower", e.currentTarget.scrollLeft)
              }
              onWheel={handleLaneWheel}
            >
              <div
                style={{
                  width: `${timelineWidthPx}px`,
                  minWidth: "100%",
                  display: "flex",
                  flexDirection: "column",
                  transform: "translateZ(0)",
                  willChange: "transform",
                  contain: "layout style paint",
                }}
              >
                {audioTracks.map((track) => (
                  <TrackRow
                    key={track.id}
                    track={track}
                    clips={clipsByTrack.get(track.id) ?? EMPTY_CLIPS}
                    pixelsPerFrame={pixelsPerFrame}
                    timelineWidthPx={timelineWidthPx}
                    selectedClipIds={selectedClipIds}
                    activeTool={activeTool}
                    isSelected={selectedTrackId === track.id}
                    showClipNames={showClipNames}
                    onSelectTrack={selectTrack}
                    onSelectClip={handleSelectClip}
                    onDragStartClip={onDragStartClip}
                    onRazorSplitClip={handleRazorSplitClip}
                    onContextMenuTrack={handleContextMenuTrack}
                    onContextMenuClip={handleContextMenuClip}
                    onCloseGap={handleCloseGap}
                    onPointerDownEmptyLane={handlePointerDownEmptyLane}
                    renderClipBody={renderClipBody}
                  />
                ))}
              </div>
            </div>
          </div>

          {/* Snapping / Playhead Overlay across right lanes pane */}
          {snappingOverlaySlot ? (
            <div
              data-testid="timeline-snapping-overlay-slot"
              style={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: `${headerWidth}px`,
                right: 0,
                pointerEvents: "none",
                zIndex: 25,
                overflow: "hidden",
              }}
            >
              {snappingOverlaySlot}
            </div>
          ) : null}
        </div>
      </div>

      {/* Footer Row: Zoom Navigator */}
      {zoomNavigatorSlot ? (
        <div
          data-testid="timeline-zoom-navigator-footer"
          style={{ flexShrink: 0 }}
        >
          {zoomNavigatorSlot}
        </div>
      ) : null}

      {/* Track & Clip Context Menu */}
      <ContextMenu
        isOpen={contextMenu.isOpen}
        x={contextMenu.x}
        y={contextMenu.y}
        target={contextMenu.target}
        onClose={handleCloseContextMenu}
        onAddTrack={handleAddTrack}
        onRenameTrack={(track) => setRenamingTrackId(track.id)}
        onCloseGap={handleCloseGap}
        onRequestAiMatte={onRequestAiMatte}
        onCancelAiMatte={onCancelAiMatte}
      />
    </section>
  );
};

export default TimelinePanel;
