import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  useInMarkFrame,
  useMarkers,
  useNavigationStore,
  useOutMarkFrame,
  usePlayheadFrame,
  useTimelineZoom,
} from "../../store/navigationStore";
import { useSequenceConfig } from "../../store/sequenceStore";
import { timelineDragController } from "../../services/timelineDragController";
import { getNextMarkerColor, type TimelineMarker } from "../../types/marker";
import { framesToTimecode, getPixelsPerFrame } from "../../utils/timecode";

export interface RulerTick {
  frame: number;
  leftPx: number;
  major: boolean;
  label?: string;
}

export interface TimeRulerProps {
  fps?: number;
  timelineZoom?: number;
  scrollLeft?: number;
  viewportWidth?: number;
  markers?: TimelineMarker[];
  inMarkFrame?: number | null;
  outMarkFrame?: number | null;
  totalDurationFrames?: number;
  onScrubFrame?: (frame: number) => void;
  className?: string;
}

interface RulerTier {
  majorFrames: number;
  minorFrames: number;
}

const MIN_MAJOR_TICK_PX = 72;

function buildRulerTiers(fps: number): RulerTier[] {
  const safeFps = Math.max(1, Math.round(fps));
  return [
    { majorFrames: 1, minorFrames: 1 },
    { majorFrames: 5, minorFrames: 1 },
    { majorFrames: 10, minorFrames: safeFps >= 24 ? 2 : 5 },
    { majorFrames: safeFps, minorFrames: Math.max(1, Math.round(safeFps / 5)) },
    { majorFrames: 2 * safeFps, minorFrames: Math.max(1, Math.round(safeFps / 2)) },
    { majorFrames: 5 * safeFps, minorFrames: safeFps },
    { majorFrames: 10 * safeFps, minorFrames: 2 * safeFps },
    { majorFrames: 30 * safeFps, minorFrames: 5 * safeFps },
    { majorFrames: 60 * safeFps, minorFrames: 10 * safeFps },
    { majorFrames: 120 * safeFps, minorFrames: 30 * safeFps },
    { majorFrames: 300 * safeFps, minorFrames: 60 * safeFps },
  ];
}

function formatRulerLabel(frame: number, fps: number, majorFrames: number): string {
  const tc = framesToTimecode(frame, fps);
  // Show sub-second frame digits only when zoomed in below 1 second major ticks.
  if (majorFrames < fps) {
    return tc;
  }
  return tc.slice(0, 8);
}

/**
 * Generates only the major/minor ticks intersecting `[scrollLeft, scrollLeft + viewportWidth]`.
 */
export function computeRulerTicks(params: {
  fps: number;
  pixelsPerFrame: number;
  scrollLeft: number;
  viewportWidth: number;
}): RulerTick[] {
  const fps = Math.max(1, Math.round(params.fps || 30));
  const ppf = Math.max(0.05, params.pixelsPerFrame);
  const scrollLeft = Math.max(0, params.scrollLeft);
  const viewportWidth = Math.max(120, params.viewportWidth);

  const tiers = buildRulerTiers(fps);
  let chosen = tiers[tiers.length - 1];
  for (const tier of tiers) {
    if (tier.majorFrames * ppf >= MIN_MAJOR_TICK_PX) {
      chosen = tier;
      break;
    }
  }

  const { majorFrames, minorFrames } = chosen;
  const step = Math.max(1, minorFrames);

  const visibleStartFrame = Math.max(
    0,
    Math.floor(Math.max(0, scrollLeft - 64) / ppf),
  );
  const visibleEndFrame = Math.ceil((scrollLeft + viewportWidth + 64) / ppf);
  const firstStepFrame = Math.floor(visibleStartFrame / step) * step;

  const ticks: RulerTick[] = [];
  for (let frame = firstStepFrame; frame <= visibleEndFrame; frame += step) {
    const isMajor = frame % majorFrames === 0;
    const leftPx = frame * ppf - scrollLeft;
    ticks.push({
      frame,
      leftPx,
      major: isMajor,
      label: isMajor ? formatRulerLabel(frame, fps, majorFrames) : undefined,
    });
  }
  return ticks;
}

/**
 * Computes updated `scrollLeft` keeping `playheadFrame` inside the visible
 * timeline viewport during playback auto-scroll (TASK-M4-07).
 */
export function computeAutoScrollLeft(
  playheadFrame: number,
  pixelsPerFrame: number,
  scrollLeft: number,
  viewportWidth: number,
  marginPx = 0,
): number {
  const safeScroll = Math.max(0, Number.isFinite(scrollLeft) ? scrollLeft : 0);
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return safeScroll;
  }

  const safePpf = Math.max(
    0.05,
    Number.isFinite(pixelsPerFrame) ? pixelsPerFrame : 1,
  );
  const safeFrame = Math.max(0, Number.isFinite(playheadFrame) ? playheadFrame : 0);
  const safeMargin = Math.max(0, Math.min(viewportWidth * 0.45, marginPx));
  const playheadX = safeFrame * safePpf;

  if (playheadX < safeScroll + safeMargin) {
    return Math.max(0, playheadX - viewportWidth * 0.2);
  }
  if (playheadX >= safeScroll + viewportWidth - safeMargin) {
    return Math.max(0, playheadX - viewportWidth * 0.2);
  }
  return safeScroll;
}

/**
 * Computes updated `scrollLeft` so zooming keeps the playhead (or anchor frame)
 * anchored at its current screen X if visible, or centers it in the viewport
 * if it was off-screen (TASK-M4-07).
 */
export function computeZoomCenteredScrollLeft(
  anchorFrame: number,
  oldZoom: number,
  newZoom: number,
  oldScrollLeft: number,
  fps: number,
  viewportWidth: number,
): number {
  const safeFrame = Math.max(0, Number.isFinite(anchorFrame) ? anchorFrame : 0);
  const safeOldScroll = Math.max(
    0,
    Number.isFinite(oldScrollLeft) ? oldScrollLeft : 0,
  );
  const oldPpf = getPixelsPerFrame(oldZoom, fps);
  const newPpf = getPixelsPerFrame(newZoom, fps);

  const oldScreenX = safeFrame * oldPpf - safeOldScroll;
  const targetScreenX =
    Number.isFinite(viewportWidth) && viewportWidth > 0
      ? oldScreenX >= 0 && oldScreenX <= viewportWidth
        ? oldScreenX
        : viewportWidth * 0.5
      : oldScreenX;

  return Math.max(0, safeFrame * newPpf - targetScreenX);
}

/**
 * Dynamic multi-tier SMPTE TimeRuler supporting pointer playhead scrubbing,
 * In/Out range indicators, colored marker pins, and playhead-centered zoom.
 */
function drawRulerTicksCanvas(
  canvas: HTMLCanvasElement | null,
  viewportW: number,
  fps: number,
  pixelsPerFrame: number,
  scrollLeft: number,
): void {
  if (!canvas || viewportW <= 0) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const heightPx = 26;
  const dpr =
    typeof window !== "undefined"
      ? Math.min(2, Math.max(1, window.devicePixelRatio || 1))
      : 1;
  const targetW = Math.round(viewportW * dpr);
  const targetH = Math.round(heightPx * dpr);
  if (canvas.width !== targetW) canvas.width = targetW;
  if (canvas.height !== targetH) canvas.height = targetH;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, viewportW, heightPx);

  const ticks = computeRulerTicks({
    fps,
    pixelsPerFrame,
    scrollLeft,
    viewportWidth: viewportW,
  });

  ctx.strokeStyle = "#4b5563";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let i = 0; i < ticks.length; i += 1) {
    const t = ticks[i];
    if (t.major) continue;
    const x = Math.round(t.leftPx) + 0.5;
    if (x < -2 || x > viewportW + 2) continue;
    ctx.moveTo(x, heightPx - 6);
    ctx.lineTo(x, heightPx);
  }
  ctx.stroke();

  ctx.strokeStyle = "#94a3b8";
  ctx.fillStyle = "#cbd5e1";
  ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.textBaseline = "top";
  ctx.beginPath();
  for (let i = 0; i < ticks.length; i += 1) {
    const t = ticks[i];
    if (!t.major) continue;
    const x = Math.round(t.leftPx) + 0.5;
    if (x < -40 || x > viewportW + 40) continue;
    ctx.moveTo(x, heightPx - 12);
    ctx.lineTo(x, heightPx);
    if (t.label) {
      ctx.fillText(t.label, Math.round(t.leftPx) + 4, 3);
    }
  }
  ctx.stroke();
}

export const TimeRuler: React.FC<TimeRulerProps> = ({
  fps: fpsProp,
  timelineZoom: zoomProp,
  scrollLeft: scrollProp,
  viewportWidth: viewportWidthProp,
  markers: markersProp,
  inMarkFrame: inMarkProp,
  outMarkFrame: outMarkProp,
  totalDurationFrames: totalDurationProp,
  onScrubFrame,
  className = "",
}) => {
  const seqConfig = useSequenceConfig();
  const storeZoom = useTimelineZoom();
  const storeMarkers = useMarkers();
  const storeInMark = useInMarkFrame();
  const storeOutMark = useOutMarkFrame();
  const playheadFrame = usePlayheadFrame();

  const fps = Math.max(1, Math.round(fpsProp ?? seqConfig?.fps ?? 30));
  const timelineZoom = zoomProp ?? storeZoom;
  const markers = markersProp ?? storeMarkers;
  const inMarkFrame = inMarkProp !== undefined ? inMarkProp : storeInMark;
  const outMarkFrame = outMarkProp !== undefined ? outMarkProp : storeOutMark;
  const totalDurationFrames =
    totalDurationProp ?? seqConfig?.totalDurationFrames ?? 0;

  const rulerRef = useRef<HTMLDivElement | null>(null);
  const ticksCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const scrollLayerRef = useRef<HTMLDivElement | null>(null);
  const [measuredWidth, setMeasuredWidth] = useState<number>(1200);

  const viewportWidth = viewportWidthProp ?? measuredWidth;
  const pixelsPerFrame = getPixelsPerFrame(timelineZoom, fps);
  const rulerParamsRef = useRef({ viewportWidth, fps, pixelsPerFrame });
  rulerParamsRef.current = { viewportWidth, fps, pixelsPerFrame };

  useEffect(() => {
    if (scrollProp !== undefined) {
      if (scrollLayerRef.current) {
        scrollLayerRef.current.style.transform = "translate3d(0px, 0, 0)";
      }
      drawRulerTicksCanvas(
        ticksCanvasRef.current,
        viewportWidth,
        fps,
        pixelsPerFrame,
        scrollProp,
      );
      return;
    }

    const syncTransform = (s: number) => {
      if (scrollLayerRef.current) {
        scrollLayerRef.current.style.transform = `translate3d(${-s}px, 0, 0)`;
      }
      const p = rulerParamsRef.current;
      drawRulerTicksCanvas(
        ticksCanvasRef.current,
        p.viewportWidth,
        p.fps,
        p.pixelsPerFrame,
        s,
      );
    };

    let prevScroll = useNavigationStore.getState().scrollLeft;
    syncTransform(prevScroll);

    return useNavigationStore.subscribe((nav) => {
      if (nav.scrollLeft !== prevScroll) {
        prevScroll = nav.scrollLeft;
        syncTransform(prevScroll);
      }
    });
  }, [scrollProp, viewportWidth, fps, pixelsPerFrame]);

  useEffect(() => {
    const el = rulerRef.current;
    if (!el) return;

    const updateWidth = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setMeasuredWidth(w);
    };

    updateWidth();
    if (typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) {
          setMeasuredWidth(entry.contentRect.width);
        }
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const renderOriginPx = scrollProp ?? 0;

  const visibleMarkers = useMemo(() => {
    if (scrollProp === undefined) return markers;
    const minFrame = Math.floor(Math.max(0, scrollProp - 128) / pixelsPerFrame);
    const maxFrame = Math.ceil((scrollProp + viewportWidth + 128) / pixelsPerFrame);
    return markers.filter((m) => m.frame >= minFrame && m.frame <= maxFrame);
  }, [markers, scrollProp, viewportWidth, pixelsPerFrame]);

  const inOutRangeStyle = useMemo(() => {
    if (inMarkFrame === null && outMarkFrame === null) return null;
    const rawStart = inMarkFrame ?? 0;
    const rawEnd =
      outMarkFrame ?? Math.max(rawStart + 1, totalDurationFrames || rawStart + fps);
    const start = Math.min(rawStart, rawEnd);
    const end = Math.max(rawStart, rawEnd);
    const leftPx = start * pixelsPerFrame - renderOriginPx;
    const widthPx = Math.max(2, (end - start) * pixelsPerFrame);
    return { leftPx, widthPx, start, end };
  }, [inMarkFrame, outMarkFrame, totalDurationFrames, fps, pixelsPerFrame, renderOriginPx]);

  const frameFromClientX = (clientX: number): number => {
    const rect = rulerRef.current?.getBoundingClientRect();
    const offsetLeft = rect ? rect.left : 0;
    const localX = clientX - offsetLeft;
    const currentScroll = scrollProp ?? useNavigationStore.getState().scrollLeft;
    return Math.max(0, Math.round((localX + currentScroll) / pixelsPerFrame));
  };

  const handleRulerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement | null)?.closest?.("[data-marker-id]")) return;

    const targetFrame = frameFromClientX(e.clientX);
    if (onScrubFrame) {
      onScrubFrame(targetFrame);
      return;
    }

    useNavigationStore.getState().setPlayheadFrame(targetFrame);
    timelineDragController.attachPointerListeners(
      {
        type: "PLAYHEAD_SCRUB",
        draggedClipIds: [],
        initialTrackId: "",
        initialFrame: targetFrame,
      },
      e,
    );
  };

  const handleRulerWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!(e.ctrlKey || e.metaKey || e.altKey)) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.2 : 1 / 1.2;
    const nextZoom = Math.max(0.1, Math.min(64, timelineZoom * factor));
    const nav = useNavigationStore.getState();
    const currentScroll = scrollProp ?? nav.scrollLeft;
    const nextScroll = computeZoomCenteredScrollLeft(
      playheadFrame,
      timelineZoom,
      nextZoom,
      currentScroll,
      fps,
      viewportWidth,
    );
    nav.setZoom(nextZoom);
    nav.setScrollLeft(nextScroll);
  };

  const handleMarkerClick = (
    e: React.MouseEvent<HTMLButtonElement>,
    marker: TimelineMarker,
  ) => {
    e.stopPropagation();
    if (onScrubFrame) {
      onScrubFrame(marker.frame);
    } else {
      useNavigationStore.getState().setPlayheadFrame(marker.frame);
    }
  };

  const handleMarkerDoubleClick = (
    e: React.MouseEvent<HTMLButtonElement>,
    marker: TimelineMarker,
  ) => {
    e.stopPropagation();
    const nextColor = getNextMarkerColor(marker.color);
    useNavigationStore.getState().addMarker({ ...marker, color: nextColor });
  };

  const handleMarkerContextMenu = (
    e: React.MouseEvent<HTMLButtonElement>,
    marker: TimelineMarker,
  ) => {
    e.preventDefault();
    e.stopPropagation();
    useNavigationStore.getState().deleteMarker(marker.id);
  };

  return (
    <div
      ref={rulerRef}
      data-testid="time-ruler"
      className={`nle-time-ruler ${className}`.trim()}
      onPointerDown={handleRulerPointerDown}
      onWheel={handleRulerWheel}
      title="Click or drag to scrub playhead · Ctrl/Alt+Wheel to zoom"
    >
      <canvas
        ref={ticksCanvasRef}
        className="nle-time-ruler-canvas"
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          pointerEvents: "none",
        }}
      />
      <div
        ref={scrollLayerRef}
        style={{
          position: "absolute",
          inset: 0,
          pointerEvents: "none",
          willChange: "transform",
          transform:
            scrollProp !== undefined
              ? "none"
              : `translate3d(${-useNavigationStore.getState().scrollLeft}px, 0, 0)`,
        }}
      >
        {inOutRangeStyle && (
          <div
            data-testid="inout-range-bar"
            className="nle-inout-range"
            style={{
              left: `${inOutRangeStyle.leftPx}px`,
              width: `${inOutRangeStyle.widthPx}px`,
            }}
          />
        )}

        {visibleMarkers.map((marker) => {
          const leftPx = marker.frame * pixelsPerFrame - renderOriginPx;
          return (
            <button
              key={marker.id}
              type="button"
              data-testid={`marker-flag-${marker.id}`}
              data-marker-id={marker.id}
              data-marker-frame={marker.frame}
              className="nle-marker-pin"
              style={{
                left: `${leftPx}px`,
                backgroundColor: marker.color,
                border: "none",
                padding: 0,
                pointerEvents: "auto",
              }}
              title={`${marker.name} (${framesToTimecode(marker.frame, fps)}) · Click: Jump · Double-click: Cycle color · Right-click: Delete`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => handleMarkerClick(e, marker)}
              onDoubleClick={(e) => handleMarkerDoubleClick(e, marker)}
              onContextMenu={(e) => handleMarkerContextMenu(e, marker)}
            />
          );
        })}
      </div>
    </div>
  );
};

export default TimeRuler;
