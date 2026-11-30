import React, { memo, useCallback, useMemo, useRef, useState } from "react";
import {
  MAX_TRACK_HEIGHT,
  MIN_TRACK_HEIGHT,
  useTimelineStore,
} from "../../store/timelineStore";
import type { GapSpan, TimelineClip, TimelineTrack, ToolMode } from "../../types/clip";
import { detectTrackGaps } from "../../utils/rippleEdit";
import { ClipItem, type ClipDragMode } from "./ClipItem";

export interface TrackRowProps {
  track: TimelineTrack;
  clips: TimelineClip[];
  pixelsPerFrame: number;
  timelineWidthPx: number;
  selectedClipIds: string[];
  activeTool: ToolMode;
  isSelected?: boolean;
  isDropTarget?: boolean;
  showClipNames?: boolean;
  onSelectTrack?: (trackId: string) => void;
  onSelectClip?: (
    clip: TimelineClip,
    e: React.MouseEvent | React.PointerEvent,
  ) => void;
  onDragStartClip?: (
    e: React.PointerEvent,
    clip: TimelineClip,
    mode: ClipDragMode,
  ) => void;
  onRazorSplitClip?: (e: React.MouseEvent, clip: TimelineClip) => void;
  onContextMenuTrack?: (
    e: React.MouseEvent,
    track: TimelineTrack,
    gapRange?: GapSpan | null,
    clickFrame?: number,
  ) => void;
  onContextMenuClip?: (e: React.MouseEvent, clip: TimelineClip) => void;
  onCloseGap?: (trackId: string, startFrame: number, endFrame: number) => void;
  renderClipBody?: (clip: TimelineClip) => React.ReactNode;
  onResizeTrackHeight?: (trackId: string, nextHeight: number) => void;
  onPointerDownEmptyLane?: (
    e: React.PointerEvent<HTMLDivElement>,
    track: TimelineTrack,
    clickFrame: number,
  ) => void;
  visibleFrameWindow?: { minFrame: number; maxFrame: number } | null;
}

const TrackRowComponent: React.FC<TrackRowProps> = ({
  track,
  clips,
  pixelsPerFrame,
  timelineWidthPx,
  selectedClipIds,
  activeTool,
  isSelected = false,
  isDropTarget = false,
  showClipNames = true,
  onSelectTrack,
  onSelectClip,
  onDragStartClip,
  onRazorSplitClip,
  onContextMenuTrack,
  onContextMenuClip,
  onCloseGap: _onCloseGap,
  renderClipBody,
  onResizeTrackHeight,
  onPointerDownEmptyLane,
  visibleFrameWindow = null,
}) => {
  const laneRef = useRef<HTMLDivElement | null>(null);
  const [selectedGapKey, setSelectedGapKey] = useState<string | null>(null);

  const safePpf =
    Number.isFinite(pixelsPerFrame) && pixelsPerFrame > 0 ? pixelsPerFrame : 1;

  const trackClips = useMemo(
    () => clips.filter((c) => c.trackId === track.id),
    [clips, track.id],
  );

  const gaps = useMemo(
    () => detectTrackGaps(trackClips, track.id),
    [trackClips, track.id],
  );

  const selectedClipSet = useMemo(
    () => new Set(selectedClipIds),
    [selectedClipIds],
  );

  const renderedGaps = useMemo(() => {
    if (!visibleFrameWindow) return gaps;
    const { minFrame, maxFrame } = visibleFrameWindow;
    return gaps.filter(
      (g) => g.endFrame >= minFrame && g.startFrame <= maxFrame,
    );
  }, [gaps, visibleFrameWindow]);

  const handleClipSelectInRow = useCallback(
    (selectedClip: TimelineClip, ev: React.MouseEvent | React.PointerEvent) => {
      setSelectedGapKey(null);
      onSelectClip?.(selectedClip, ev);
    },
    [onSelectClip],
  );

  const computeClickFrame = (clientX: number): number => {
    const el = laneRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const localX = Math.max(0, clientX - rect.left);
    return Math.max(0, Math.round(localX / safePpf));
  };

  const findGapAtFrame = (frame: number): GapSpan | null =>
    gaps.find((g) => frame >= g.startFrame && frame < g.endFrame) ?? null;

  const laneClassNames = [
    "nle-track-lane",
    track.locked ? "lane-locked" : "",
    track.hidden ? "lane-hidden" : "",
    track.muted ? "lane-muted" : "",
    isDropTarget ? "lane-drop-target" : "",
    isSelected ? "track-selected" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const startHeightResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const startY = e.clientY;
    const startHeight = track.height;

    const handlePointerMove = (moveEvent: PointerEvent) => {
      const clamped = Math.max(
        MIN_TRACK_HEIGHT,
        Math.min(
          MAX_TRACK_HEIGHT,
          Math.round(startHeight + (moveEvent.clientY - startY)),
        ),
      );
      if (onResizeTrackHeight) {
        onResizeTrackHeight(track.id, clamped);
      } else {
        useTimelineStore.getState().updateTrack(track.id, { height: clamped });
      }
    };

    const handlePointerUp = () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
  };

  return (
    <div
      ref={laneRef}
      data-testid={`track-row-${track.id}`}
      data-row-track-id={track.id}
      data-track-type={track.type}
      className={laneClassNames}
      style={{
        flex: "0 0 auto",
        flexShrink: 0,
        height: `${track.height}px`,
        width: `${Math.max(1, timelineWidthPx)}px`,
        minWidth: "100%",
        boxSizing: "border-box",
        borderBottom: "1px solid #1c2235",
        background: isSelected && !isDropTarget ? "rgba(99, 102, 241, 0.05)" : undefined,
        pointerEvents: "auto",
        cursor:
          activeTool === "hand"
            ? "grab"
            : activeTool === "razor"
              ? "crosshair"
              : "default",
      }}
      onPointerDown={(e) => {
        if (e.target !== e.currentTarget) return;
        setSelectedGapKey(null);
        onSelectTrack?.(track.id);
        const clickFrame = computeClickFrame(e.clientX);
        onPointerDownEmptyLane?.(e, track, clickFrame);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onSelectTrack?.(track.id);
        const clickFrame = computeClickFrame(e.clientX);
        const gapRange = findGapAtFrame(clickFrame);
        onContextMenuTrack?.(e, track, gapRange, clickFrame);
      }}
    >
      {/* Clickable & right-clickable Gap spans (windowed to horizontal viewport) */}
      {renderedGaps.map((gap) => {
        const gapKey = `${gap.startFrame}-${gap.endFrame}`;
        const leftPx = gap.startFrame * safePpf;
        const widthPx = Math.max(4, gap.durationFrames * safePpf);
        const isGapSelected = selectedGapKey === gapKey;

        return (
          <div
            key={gapKey}
            data-testid={`track-gap-${track.id}-${gap.startFrame}-${gap.endFrame}`}
            data-gap-start={gap.startFrame}
            data-gap-end={gap.endFrame}
            className={`nle-track-gap ${isGapSelected ? "selected" : ""}`.trim()}
            title={`Gap (${gap.durationFrames} frames) — right-click to close`}
            style={{
              position: "absolute",
              top: "2px",
              bottom: "2px",
              left: `${leftPx}px`,
              width: `${widthPx}px`,
              background: isGapSelected
                ? "rgba(99, 102, 241, 0.14)"
                : "transparent",
              border: isGapSelected
                ? "1px dashed rgba(129, 140, 248, 0.55)"
                : "1px dashed transparent",
              borderRadius: "4px",
            }}
            onPointerDown={(e) => {
              e.stopPropagation();
              setSelectedGapKey(gapKey);
              onSelectTrack?.(track.id);
              const clickFrame = computeClickFrame(e.clientX);
              onPointerDownEmptyLane?.(e, track, clickFrame);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setSelectedGapKey(gapKey);
              onSelectTrack?.(track.id);
              const clickFrame = computeClickFrame(e.clientX);
              onContextMenuTrack?.(e, track, gap, clickFrame);
            }}
          />
        );
      })}

      {/* Clips on this track (shells always mounted; heavy interior gated to horizontal viewport) */}
      {trackClips.map((clip) => {
        const isInViewport =
          !visibleFrameWindow ||
          (clip.endFrame >= visibleFrameWindow.minFrame &&
            clip.startFrame <= visibleFrameWindow.maxFrame) ||
          selectedClipSet.has(clip.id);
        return (
          <ClipItem
            key={clip.id}
            clip={clip}
            pixelsPerFrame={safePpf}
            trackLocked={track.locked}
            trackMuted={track.muted}
            trackHidden={track.hidden}
            isSelected={selectedClipSet.has(clip.id)}
            showClipNames={showClipNames}
            activeTool={activeTool}
            inViewport={isInViewport}
            onSelect={handleClipSelectInRow}
            onContextMenu={onContextMenuClip}
            onDragStartClip={onDragStartClip}
            onRazorClick={onRazorSplitClip}
            renderBodySlot={isInViewport ? renderClipBody : undefined}
          />
        );
      })}

      {/* Bottom border height drag resizer */}
      <div
        data-testid={`track-row-resizer-${track.id}`}
        className="nle-track-bottom-resizer"
        style={{ bottom: 0, height: "5px" }}
        title="Drag to resize track height (24px–360px)"
        onPointerDown={startHeightResize}
        onClick={(e) => e.stopPropagation()}
      />
    </div>
  );
};

export const TrackRow = memo(TrackRowComponent);
export default TrackRow;
