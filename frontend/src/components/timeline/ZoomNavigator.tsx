import React, { useEffect, useRef, useState } from "react";
import {
  useNavigationStore,
  useTimelineZoom,
} from "../../store/navigationStore";
import { useSequenceConfig } from "../../store/sequenceStore";
import { useClips } from "../../store/timelineStore";
import { getPixelsPerFrame } from "../../utils/timecode";
import { computeZoomCenteredScrollLeft } from "./TimeRuler";

export interface ZoomNavigatorProps {
  timelineZoom?: number;
  scrollLeft?: number;
  viewportWidth?: number;
  totalDurationFrames?: number;
  fps?: number;
  playheadFrame?: number;
  onZoomChange?: (zoom: number) => void;
  onScrollChange?: (scrollLeft: number) => void;
  className?: string;
}

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 64;
const MIN_THUMB_WIDTH_PX = 24;

function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
}

function safePerfMark(name: string): void {
  if (typeof performance !== "undefined" && typeof performance.mark === "function") {
    try {
      performance.mark(name);
    } catch {
      // Ignore unsupported performance mark calls in restricted runtimes
    }
  }
}

function safePerfMeasure(name: string, startMark: string, endMark: string): void {
  if (typeof performance !== "undefined" && typeof performance.measure === "function") {
    try {
      performance.measure(name, startMark, endMark);
    } catch {
      // Ignore missing marks in synthetic test environments
    }
  }
}

/**
 * Bottom horizontal zoom & pan navigator bar with draggable pan thumb and
 * playhead-anchored left/right zoom handles (`< 16ms` O(1) zoom updates).
 */
export const ZoomNavigator: React.FC<ZoomNavigatorProps> = ({
  timelineZoom: zoomProp,
  scrollLeft: scrollProp,
  viewportWidth: viewportWidthProp,
  totalDurationFrames: totalDurationProp,
  fps: fpsProp,
  playheadFrame: playheadProp,
  onZoomChange,
  onScrollChange,
  className = "",
}) => {
  const storeZoom = useTimelineZoom();
  const seqConfig = useSequenceConfig();
  const clips = useClips();

  const timelineZoom = zoomProp ?? storeZoom;
  const fps = Math.max(1, Math.round(fpsProp ?? seqConfig?.fps ?? 30));

  const trackRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);
  const [trackWidthPx, setTrackWidthPx] = useState<number>(400);

  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;

    const measure = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setTrackWidthPx(w);
    };

    measure();
    if (typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0) {
          setTrackWidthPx(entry.contentRect.width);
        }
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  let maxClipEnd = 0;
  for (let i = 0; i < clips.length; i += 1) {
    if (clips[i].endFrame > maxClipEnd) maxClipEnd = clips[i].endFrame;
  }
  const contentFrames = Math.max(
    totalDurationProp ?? seqConfig?.totalDurationFrames ?? 0,
    maxClipEnd,
    fps * 10,
  );

  const initialScroll = scrollProp ?? useNavigationStore.getState().scrollLeft;
  const viewportWidth =
    viewportWidthProp ?? (trackWidthPx > 0 ? trackWidthPx : 900);
  const pixelsPerFrame = getPixelsPerFrame(timelineZoom, fps);
  const contentWidthPx = contentFrames * pixelsPerFrame;
  const worldWidthPx = Math.max(
    contentWidthPx,
    (scrollProp ?? 0) + viewportWidth,
    viewportWidth * 1.25,
  );
  const maxScrollPx = Math.max(1, worldWidthPx - viewportWidth);

  const thumbWidthPx = Math.max(
    MIN_THUMB_WIDTH_PX,
    Math.min(trackWidthPx, (viewportWidth / worldWidthPx) * trackWidthPx),
  );
  const availableTrackPx = Math.max(0, trackWidthPx - thumbWidthPx);
  const thumbLeftPx =
    availableTrackPx > 0
      ? Math.min(
          availableTrackPx,
          Math.max(0, (initialScroll / maxScrollPx) * availableTrackPx),
        )
      : 0;

  const navMetricsRef = useRef({ maxScrollPx, availableTrackPx });
  navMetricsRef.current = { maxScrollPx, availableTrackPx };

  useEffect(() => {
    if (scrollProp !== undefined) return;
    const syncThumb = (s: number) => {
      const el = thumbRef.current;
      if (!el) return;
      const { maxScrollPx: mScroll, availableTrackPx: avail } =
        navMetricsRef.current;
      const nextLeft =
        avail > 0 ? Math.min(avail, Math.max(0, (s / mScroll) * avail)) : 0;
      el.style.transform = `translate3d(${nextLeft}px, 0, 0)`;
    };
    let prevScroll = useNavigationStore.getState().scrollLeft;
    syncThumb(prevScroll);
    return useNavigationStore.subscribe((nav) => {
      if (nav.scrollLeft !== prevScroll) {
        prevScroll = nav.scrollLeft;
        syncThumb(prevScroll);
      }
    });
  }, [scrollProp, maxScrollPx, availableTrackPx]);

  const applyZoomAnchored = (
    nextZoomRaw: number,
    prevZoom: number,
    prevScroll: number,
    anchorFrame: number,
  ) => {
    safePerfMark("zoom-nav-step-start");
    const nextZoom = clampZoom(nextZoomRaw);
    const nextScroll = computeZoomCenteredScrollLeft(
      anchorFrame,
      prevZoom,
      nextZoom,
      prevScroll,
      fps,
      viewportWidth,
    );

    if (onZoomChange) {
      onZoomChange(nextZoom);
    } else {
      useNavigationStore.getState().setZoom(nextZoom);
    }

    if (onScrollChange) {
      onScrollChange(nextScroll);
    } else {
      useNavigationStore.getState().setScrollLeft(nextScroll);
    }

    safePerfMark("zoom-nav-step-end");
    safePerfMeasure("zoom-nav-step", "zoom-nav-step-start", "zoom-nav-step-end");
  };

  const applyScroll = (nextScrollRaw: number) => {
    const nextScroll = Math.max(0, Math.min(maxScrollPx, nextScrollRaw));
    if (onScrollChange) {
      onScrollChange(nextScroll);
    } else {
      useNavigationStore.getState().setScrollLeft(nextScroll);
    }
  };

  const startDrag = (
    e: React.PointerEvent<HTMLDivElement>,
    mode: "PAN" | "ZOOM_LEFT" | "ZOOM_RIGHT",
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();

    const startClientX = e.clientX;
    const startScroll = scrollProp ?? useNavigationStore.getState().scrollLeft;
    const startZoom = timelineZoom;
    const startThumbW = thumbWidthPx;
    const anchorFrame = playheadProp ?? useNavigationStore.getState().playheadFrame;
    const currentTrackW =
      trackRef.current && trackRef.current.getBoundingClientRect().width > 0
        ? trackRef.current.getBoundingClientRect().width
        : trackWidthPx;
    const currentAvail = Math.max(1, currentTrackW - startThumbW);

    let lastZoom = startZoom;
    let lastScroll = startScroll;

    const handleMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startClientX;

      if (mode === "PAN") {
        const nextScroll = startScroll + (dx / currentAvail) * maxScrollPx;
        applyScroll(nextScroll);
        return;
      }

      const deltaWidth = mode === "ZOOM_RIGHT" ? dx : -dx;
      const nextThumbW = Math.max(
        16,
        Math.min(currentTrackW, startThumbW + deltaWidth),
      );
      const nextZoom = clampZoom(startZoom * (startThumbW / nextThumbW));
      const nextScroll = computeZoomCenteredScrollLeft(
        anchorFrame,
        lastZoom,
        nextZoom,
        lastScroll,
        fps,
        viewportWidth,
      );
      lastZoom = nextZoom;
      lastScroll = nextScroll;

      safePerfMark("zoom-nav-step-start");
      if (onZoomChange) {
        onZoomChange(nextZoom);
      } else {
        useNavigationStore.getState().setZoom(nextZoom);
      }
      if (onScrollChange) {
        onScrollChange(nextScroll);
      } else {
        useNavigationStore.getState().setScrollLeft(nextScroll);
      }
      safePerfMark("zoom-nav-step-end");
      safePerfMeasure("zoom-nav-step", "zoom-nav-step-start", "zoom-nav-step-end");
    };

    const handleUp = () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleUp);
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleUp);
  };

  const handleTrackDoubleClick = () => {
    const nav = useNavigationStore.getState();
    applyZoomAnchored(
      1.0,
      timelineZoom,
      scrollProp ?? nav.scrollLeft,
      playheadProp ?? nav.playheadFrame,
    );
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const nav = useNavigationStore.getState();
    const curScroll = scrollProp ?? nav.scrollLeft;
    const curPlayhead = playheadProp ?? nav.playheadFrame;
    if (e.ctrlKey || e.metaKey || e.altKey) {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.2 : 1 / 1.2;
      applyZoomAnchored(
        timelineZoom * factor,
        timelineZoom,
        curScroll,
        curPlayhead,
      );
    } else if (Math.abs(e.deltaX) > 0 || Math.abs(e.deltaY) > 0) {
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      applyScroll(curScroll + delta);
    }
  };

  return (
    <div
      data-testid="zoom-navigator"
      className={`nle-zoom-navigator ${className}`.trim()}
      onDoubleClick={handleTrackDoubleClick}
      onWheel={handleWheel}
      title="Drag thumb to pan · Drag left/right handles to zoom · Double-click to reset zoom"
    >
      <div ref={trackRef} className="nle-zoom-track">
        <div
          ref={thumbRef}
          data-testid="zoom-pan-thumb"
          className="nle-zoom-viewport"
          style={{
            left: "0px",
            transform: `translate3d(${thumbLeftPx}px, 0, 0)`,
            willChange: "transform",
            width: `${thumbWidthPx}px`,
          }}
          onPointerDown={(e) => startDrag(e, "PAN")}
        >
          <div
            data-testid="zoom-handle-left"
            className="nle-zoom-handle nle-zoom-handle-left"
            onPointerDown={(e) => startDrag(e, "ZOOM_LEFT")}
          />
          <div
            data-testid="zoom-handle-right"
            className="nle-zoom-handle nle-zoom-handle-right"
            onPointerDown={(e) => startDrag(e, "ZOOM_RIGHT")}
          />
        </div>
      </div>
    </div>
  );
};

export default ZoomNavigator;
