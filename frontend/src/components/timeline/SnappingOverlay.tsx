import React, { useEffect, useRef } from "react";
import {
  useNavigationStore,
  usePlayheadFrame,
  useSnappingGuideFrame,
  useTimelineZoom,
} from "../../store/navigationStore";
import { useSequenceConfig } from "../../store/sequenceStore";
import { getPixelsPerFrame } from "../../utils/timecode";

export interface SnappingOverlayProps {
  playheadFrame?: number;
  snappingGuideFrame?: number | null;
  timelineZoom?: number;
  scrollLeft?: number;
  fps?: number;
  pixelsPerFrame?: number;
  offsetLeft?: number;
  className?: string;
}

/**
 * Non-interactive vertical overlay rendering the magnetic snapping blue guide
 * line (`#3b82f6`) and the full-height playhead indicator (`pointer-events: none`).
 * Updates horizontal scroll offset via GPU `translate3d` without React re-renders.
 */
export const SnappingOverlay: React.FC<SnappingOverlayProps> = ({
  playheadFrame: playheadProp,
  snappingGuideFrame: snapProp,
  timelineZoom: zoomProp,
  scrollLeft: scrollProp,
  fps: fpsProp,
  pixelsPerFrame: ppfProp,
  offsetLeft = 0,
  className = "",
}) => {
  const storePlayhead = usePlayheadFrame();
  const storeSnapGuide = useSnappingGuideFrame();
  const storeZoom = useTimelineZoom();
  const seqConfig = useSequenceConfig();

  const overlayLayerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (scrollProp !== undefined) {
      if (overlayLayerRef.current) {
        overlayLayerRef.current.style.transform = "translate3d(0px, 0, 0)";
      }
      return;
    }

    const syncScroll = (s: number) => {
      if (overlayLayerRef.current) {
        overlayLayerRef.current.style.transform = `translate3d(${-s}px, 0, 0)`;
      }
    };

    let prevScroll = useNavigationStore.getState().scrollLeft;
    syncScroll(prevScroll);

    return useNavigationStore.subscribe((nav) => {
      if (nav.scrollLeft !== prevScroll) {
        prevScroll = nav.scrollLeft;
        syncScroll(prevScroll);
      }
    });
  }, [scrollProp]);

  const playheadFrame = playheadProp ?? storePlayhead;
  const snappingGuideFrame =
    snapProp !== undefined ? snapProp : storeSnapGuide;
  const timelineZoom = zoomProp ?? storeZoom;
  const fps = Math.max(1, Math.round(fpsProp ?? seqConfig?.fps ?? 30));
  const ppf =
    ppfProp !== undefined && Number.isFinite(ppfProp) && ppfProp > 0
      ? ppfProp
      : getPixelsPerFrame(timelineZoom, fps);

  const staticScroll = scrollProp ?? 0;
  const playheadLeftPx = playheadFrame * ppf - staticScroll + offsetLeft;
  const snapLeftPx =
    snappingGuideFrame !== null && snappingGuideFrame !== undefined
      ? snappingGuideFrame * ppf - staticScroll + offsetLeft
      : null;

  const initialTransform =
    scrollProp !== undefined
      ? "none"
      : `translate3d(${-useNavigationStore.getState().scrollLeft}px, 0, 0)`;

  return (
    <div
      data-testid="snapping-overlay"
      className={className}
      style={{
        position: "absolute",
        inset: 0,
        overflow: "hidden",
        pointerEvents: "none",
        zIndex: 25,
      }}
    >
      <div
        ref={overlayLayerRef}
        style={{
          position: "absolute",
          inset: 0,
          pointerEvents: "none",
          willChange: "transform",
          transform: initialTransform,
        }}
      >
        {snapLeftPx !== null && (
          <div
            data-testid="snap-guide-line"
            data-snap-frame={snappingGuideFrame}
            className="nle-snapping-guide"
            style={{
              left: `${snapLeftPx}px`,
              backgroundColor: "#3b82f6",
              boxShadow: "0 0 6px rgba(59, 130, 246, 0.85)",
              pointerEvents: "none",
            }}
          />
        )}

        <div
          data-testid="playhead-line"
          data-playhead-frame={playheadFrame}
          className="nle-playhead-needle"
          style={{
            left: `${playheadLeftPx}px`,
            pointerEvents: "none",
          }}
        >
          <div className="nle-playhead-head" style={{ pointerEvents: "none" }} />
        </div>
      </div>
    </div>
  );
};

export default SnappingOverlay;
