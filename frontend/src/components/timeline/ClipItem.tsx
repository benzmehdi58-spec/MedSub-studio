import React, { memo, useRef } from "react";
import type { TimelineClip, ToolMode } from "../../types/clip";

export type ClipDragMode =
  | "CLIP_MOVE"
  | "TRIM_START"
  | "TRIM_END"
  | "ROLL"
  | "SLIP"
  | "SLIDE";

export interface ClipItemProps {
  clip: TimelineClip;
  pixelsPerFrame: number;
  trackLocked?: boolean;
  trackMuted?: boolean;
  trackHidden?: boolean;
  isSelected: boolean;
  showClipNames?: boolean;
  activeTool?: ToolMode;
  onSelect?: (
    clip: TimelineClip,
    e: React.MouseEvent | React.PointerEvent,
  ) => void;
  onContextMenu?: (e: React.MouseEvent, clip: TimelineClip) => void;
  onDragStartClip?: (
    e: React.PointerEvent,
    clip: TimelineClip,
    mode: ClipDragMode,
  ) => void;
  onRazorClick?: (e: React.MouseEvent, clip: TimelineClip) => void;
  renderBodySlot?: (clip: TimelineClip) => React.ReactNode;
  inViewport?: boolean;
}

const MEDIA_ACCENT_COLORS: Record<TimelineClip["mediaType"], string> = {
  video: "#3b82f6",
  image: "#8b5cf6",
  audio: "#10b981",
  subtitle: "#f59e0b",
  graphic: "#ec4899",
  nested_sequence: "#06b6d4",
};

function resolveBodyDragMode(tool: ToolMode | undefined): ClipDragMode | null {
  switch (tool) {
    case "slip":
      return "SLIP";
    case "slide":
      return "SLIDE";
    case "roll":
      return "ROLL";
    case "razor":
    case "hand":
      return null;
    case "select":
    default:
      return "CLIP_MOVE";
  }
}

function resolveCursor(
  tool: ToolMode | undefined,
  trackLocked: boolean,
): string {
  if (trackLocked) return "not-allowed";
  switch (tool) {
    case "razor":
      return "crosshair";
    case "hand":
      return "grab";
    case "roll":
    case "slip":
    case "slide":
      return "ew-resize";
    default:
      return "pointer";
  }
}

const ClipItemComponent: React.FC<ClipItemProps> = ({
  clip,
  pixelsPerFrame,
  trackLocked = false,
  trackMuted = false,
  trackHidden = false,
  isSelected,
  showClipNames = true,
  activeTool = "select",
  onSelect,
  onContextMenu,
  onDragStartClip,
  onRazorClick,
  renderBodySlot,
  inViewport = true,
}) => {
  const safePpf =
    Number.isFinite(pixelsPerFrame) && pixelsPerFrame > 0 ? pixelsPerFrame : 1;
  const durationFrames = Math.max(1, clip.endFrame - clip.startFrame);
  const leftPx = Math.max(0, clip.startFrame * safePpf);
  const widthPx = Math.max(2, durationFrames * safePpf);

  const fadeInWidth =
    clip.fadeInFrames && clip.fadeInFrames > 0
      ? Math.min(widthPx * 0.5, clip.fadeInFrames * safePpf)
      : 0;
  const fadeOutWidth =
    clip.fadeOutFrames && clip.fadeOutFrames > 0
      ? Math.min(widthPx * 0.5, clip.fadeOutFrames * safePpf)
      : 0;

  const keyframeCount =
    clip.keyframes?.reduce((acc, track) => acc + track.keyframes.length, 0) ??
    0;
  const effectCount = clip.effects?.length ?? 0;
  const isDisabled = !clip.enabled || trackMuted || trackHidden;
  const isLinked = Boolean(clip.linkGroupId);
  const isGrouped = Boolean(clip.groupId);
  const isNested = clip.mediaType === "nested_sequence";

  const accentColor = MEDIA_ACCENT_COLORS[clip.mediaType] ?? "#6366f1";

  const classNames = [
    "nle-clip",
    "nle-clip-item",
    `nle-clip-${clip.mediaType}`,
    isSelected ? "selected" : "",
    isDisabled ? "disabled" : "",
    isLinked ? "linked" : "",
    isGrouped ? "grouped" : "",
    trackLocked ? "locked" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const pointerDownRef = useRef<{
    x: number;
    y: number;
    button: number;
  } | null>(null);

  const handleBodyPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    pointerDownRef.current = {
      x: e.clientX,
      y: e.clientY,
      button: e.button,
    };
    onSelect?.(clip, e);
    if (trackLocked || e.button !== 0) return;

    const dragMode = resolveBodyDragMode(activeTool);
    if (dragMode) {
      onDragStartClip?.(e, clip, dragMode);
    }
  };

  const handleBodyClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (activeTool === "razor") {
      pointerDownRef.current = null;
      e.stopPropagation();
      if (!trackLocked) {
        onRazorClick?.(e, clip);
      }
      return;
    }

    const start = pointerDownRef.current;
    pointerDownRef.current = null;
    if (
      start &&
      start.button === 0 &&
      Math.hypot(e.clientX - start.x, e.clientY - start.y) <= 4 &&
      !e.shiftKey &&
      !e.ctrlKey &&
      !e.metaKey
    ) {
      onSelect?.(clip, e);
    }
  };

  const handleTrimPointerDown = (
    e: React.PointerEvent<HTMLDivElement>,
    edgeMode: "TRIM_START" | "TRIM_END",
  ) => {
    if (activeTool === "razor") {
      return;
    }
    e.stopPropagation();
    onSelect?.(clip, e);
    if (trackLocked || e.button !== 0) return;

    const mode: ClipDragMode = activeTool === "roll" ? "ROLL" : edgeMode;
    onDragStartClip?.(e, clip, mode);
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    onSelect?.(clip, e);
    onContextMenu?.(e, clip);
  };

  const isAiMatteProcessing =
    clip.matteStatus === "processing" || clip.matteStatus === "queued";
  const hasAiBadge =
    clip.keyMode === "ai" ||
    isAiMatteProcessing ||
    clip.matteStatus === "error";
  const aiProgressPct = Math.round(
    Math.max(0, Math.min(1, clip.matteProgress ?? 0)) * 100,
  );

  const showBadges = widthPx >= 44 && (
    isLinked ||
    isGrouped ||
    keyframeCount > 0 ||
    effectCount > 0 ||
    !clip.enabled ||
    isNested ||
    hasAiBadge
  );

  return (
    <div
      data-testid={`clip-${clip.id}`}
      data-clip-id={clip.id}
      data-track-id={clip.trackId}
      data-media-type={clip.mediaType}
      data-start-frame={clip.startFrame}
      data-end-frame={clip.endFrame}
      className={classNames}
      style={{
        left: `${leftPx}px`,
        width: `${widthPx}px`,
        borderTopColor: accentColor,
        borderTopWidth: "2px",
        overflow: inViewport ? "hidden" : "visible",
        background: inViewport ? undefined : "#1e293b",
        cursor: resolveCursor(activeTool, trackLocked),
      }}
      title={clip.name}
      onPointerDown={handleBodyPointerDown}
      onClick={handleBodyClick}
      onContextMenu={handleContextMenu}
    >
      {inViewport ? (
        <>
          {/* Agent 4 Media Body Slot (WaveformRenderer / ThumbnailStrip) */}
          {renderBodySlot ? (
            <div
              className="nle-clip-body-slot"
              style={{
                position: "absolute",
                inset: 0,
                pointerEvents: "none",
              }}
            >
              {renderBodySlot(clip)}
            </div>
          ) : null}

          {/* Fade-In / Fade-Out Indicators */}
          {fadeInWidth > 0 ? (
            <div
              data-testid={`clip-fade-in-${clip.id}`}
              className="nle-clip-fade-overlay"
              style={{ left: 0, width: `${fadeInWidth}px` }}
            />
          ) : null}
          {fadeOutWidth > 0 ? (
            <div
              data-testid={`clip-fade-out-${clip.id}`}
              className="nle-clip-fade-overlay"
              style={{
                right: 0,
                width: `${fadeOutWidth}px`,
                background: "linear-gradient(to left, rgba(0, 0, 0, 0.55), transparent)",
              }}
            />
          ) : null}

          {/* Left Trim Handle */}
          <div
            data-testid={`clip-trim-start-${clip.id}`}
            className="nle-clip-trim-handle nle-clip-trim-left"
            style={{
              pointerEvents: activeTool === "razor" ? "none" : "auto",
              cursor: trackLocked ? "not-allowed" : "ew-resize",
            }}
            onPointerDown={(e) => handleTrimPointerDown(e, "TRIM_START")}
          />

          {/* Top Row: Clip Name & Status Badges */}
          <div
            style={{
              position: "relative",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "4px",
              minWidth: 0,
              pointerEvents: "none",
            }}
          >
            {showClipNames ? (
              <span className="nle-clip-label" style={{ flex: 1, minWidth: 0 }}>
                {clip.name}
              </span>
            ) : (
              <span />
            )}

            {showBadges ? (
              <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "2px",
                  paddingRight: "6px",
                  flexShrink: 0,
                }}
              >
                {isNested ? (
                  <span
                    data-testid={`clip-badge-nested-${clip.id}`}
                    style={{
                      fontSize: "8px",
                      fontWeight: 700,
                      padding: "1px 3px",
                      borderRadius: "2px",
                      background: "rgba(6, 182, 212, 0.25)",
                      color: "#67e8f9",
                    }}
                  >
                    SEQ
                  </span>
                ) : null}
                {isLinked ? (
                  <span
                    data-testid={`clip-badge-linked-${clip.id}`}
                    style={{
                      fontSize: "8px",
                      fontWeight: 700,
                      padding: "1px 3px",
                      borderRadius: "2px",
                      background: "rgba(56, 189, 248, 0.25)",
                      color: "#7dd3fc",
                    }}
                  >
                    LNK
                  </span>
                ) : null}
                {isGrouped ? (
                  <span
                    data-testid={`clip-badge-grouped-${clip.id}`}
                    style={{
                      fontSize: "8px",
                      fontWeight: 700,
                      padding: "1px 3px",
                      borderRadius: "2px",
                      background: "rgba(168, 85, 247, 0.25)",
                      color: "#d8b4fe",
                    }}
                  >
                    GRP
                  </span>
                ) : null}
                {keyframeCount > 0 ? (
                  <span
                    data-testid={`clip-badge-keyframes-${clip.id}`}
                    style={{
                      fontSize: "8px",
                      fontWeight: 700,
                      padding: "1px 3px",
                      borderRadius: "2px",
                      background: "rgba(250, 204, 21, 0.24)",
                      color: "#fde047",
                    }}
                  >
                    KF
                  </span>
                ) : null}
                {effectCount > 0 ? (
                  <span
                    data-testid={`clip-badge-effects-${clip.id}`}
                    style={{
                      fontSize: "8px",
                      fontWeight: 700,
                      padding: "1px 3px",
                      borderRadius: "2px",
                      background: "rgba(244, 114, 182, 0.24)",
                      color: "#f9a8d4",
                    }}
                  >
                    FX
                  </span>
                ) : null}
                {hasAiBadge ? (
                  <span
                    data-testid={`clip-badge-ai-${clip.id}`}
                    style={{
                      fontSize: "8px",
                      fontWeight: 700,
                      padding: "1px 3px",
                      borderRadius: "2px",
                      background:
                        clip.matteStatus === "error"
                          ? "rgba(239, 68, 68, 0.25)"
                          : "rgba(34, 211, 238, 0.24)",
                      color:
                        clip.matteStatus === "error" ? "#fca5a5" : "#67e8f9",
                    }}
                  >
                    {isAiMatteProcessing
                      ? `AI ${aiProgressPct}%`
                      : clip.matteStatus === "error"
                        ? "AI ERR"
                        : "AI"}
                  </span>
                ) : null}
                {!clip.enabled ? (
                  <span
                    data-testid={`clip-badge-disabled-${clip.id}`}
                    style={{
                      fontSize: "8px",
                      fontWeight: 700,
                      padding: "1px 3px",
                      borderRadius: "2px",
                      background: "rgba(239, 68, 68, 0.25)",
                      color: "#fca5a5",
                    }}
                  >
                    OFF
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>

          {isAiMatteProcessing ? (
            <div
              data-testid={`clip-matte-progress-${clip.id}`}
              style={{
                position: "absolute",
                left: 0,
                right: 0,
                bottom: 0,
                height: "3px",
                background: "rgba(15, 23, 42, 0.65)",
                pointerEvents: "none",
              }}
            >
              <div
                style={{
                  width: `${Math.max(4, aiProgressPct)}%`,
                  height: "100%",
                  background: "linear-gradient(90deg, #06b6d4, #22c55e)",
                  transition: "width 120ms linear",
                }}
              />
            </div>
          ) : null}

          {/* Right Trim Handle */}
          <div
            data-testid={`clip-trim-end-${clip.id}`}
            className="nle-clip-trim-handle nle-clip-trim-right"
            style={{
              pointerEvents: activeTool === "razor" ? "none" : "auto",
              cursor: trackLocked ? "not-allowed" : "ew-resize",
            }}
            onPointerDown={(e) => handleTrimPointerDown(e, "TRIM_END")}
          />
        </>
      ) : null}
    </div>
  );
};

export const ClipItem = memo(ClipItemComponent);
export default ClipItem;
