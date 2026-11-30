import React, { useEffect, useRef, useState } from "react";
import "../../styles/preview.css";
import { useSequenceConfig } from "../../store/sequenceStore";
import type { AspectRatioPreset } from "../../types/sequence";

export type PreviewZoomMode = "fit" | "100" | "50" | "25";

export interface SequenceCanvasProps {
  /** Sequence width in pixels (defaults to active sequence config width or 1080). */
  width?: number;
  /** Sequence height in pixels (defaults to active sequence config height or 1920). */
  height?: number;
  /** Aspect preset label for metadata attributes (9:16, 16:9, 1:1, custom). */
  aspectRatio?: AspectRatioPreset;
  /** Preview zoom preset or numeric scale factor (e.g. "fit", "100", "50", "25", or 0.5). */
  zoomMode?: PreviewZoomMode | number;
  /** Horizontal pan offset in CSS pixels (hand tool drag). */
  panX?: number;
  /** Vertical pan offset in CSS pixels (hand tool drag). */
  panY?: number;
  /** Disable transition while user is actively panning. */
  isPanning?: boolean;
  /** Show 5% action safe and 10% title safe zone overlay. */
  showSafeZones?: boolean;
  /** Render transparency checkerboard behind canvas layers. */
  showCheckerboard?: boolean;
  /** Canvas base background color when not transparent. */
  backgroundColor?: string;
  /** Maximum height constraint in CSS pixels for Fit mode. */
  maxViewportHeightPx?: number;
  /** Optional ref attached to the sequence canvas element. */
  canvasRef?: React.RefObject<HTMLDivElement | null>;
  className?: string;
  style?: React.CSSProperties;
  children?: React.ReactNode;
}

export function resolvePreviewZoomFactor(zoomMode: PreviewZoomMode | number): number | null {
  if (zoomMode === "fit") return null;
  if (zoomMode === "100") return 1.0;
  if (zoomMode === "50") return 0.5;
  if (zoomMode === "25") return 0.25;
  if (typeof zoomMode === "number" && Number.isFinite(zoomMode) && zoomMode > 0) {
    const normalized = zoomMode <= 4.0 ? zoomMode : zoomMode / 100;
    return Math.max(0.02, Math.min(4.0, normalized));
  }
  return null;
}

export function formatAspectLabel(
  width: number,
  height: number,
  aspectRatio?: AspectRatioPreset,
): string {
  if (aspectRatio && aspectRatio !== "custom") return aspectRatio;
  const ratio = width / Math.max(1, height);
  if (Math.abs(ratio - 9 / 16) < 0.02) return "9:16";
  if (Math.abs(ratio - 16 / 9) < 0.02) return "16:9";
  if (Math.abs(ratio - 1) < 0.02) return "1:1";
  return "custom";
}

/**
 * Dynamic aspect-ratio sequence viewport hosting composited layers in exact sequence pixels.
 */
export const SequenceCanvas: React.FC<SequenceCanvasProps> = ({
  width,
  height,
  aspectRatio,
  zoomMode = "fit",
  panX = 0,
  panY = 0,
  isPanning = false,
  showSafeZones = false,
  showCheckerboard = false,
  backgroundColor = "#090b10",
  maxViewportHeightPx = 540,
  canvasRef,
  className,
  style,
  children,
}) => {
  const storeConfig = useSequenceConfig();
  const seqW = Math.max(
    1,
    Math.round(width ?? storeConfig?.width ?? 1080),
  );
  const seqH = Math.max(
    1,
    Math.round(height ?? storeConfig?.height ?? 1920),
  );
  const resolvedAspectPreset = aspectRatio ?? storeConfig?.aspectRatio;
  const aspectLabel = formatAspectLabel(seqW, seqH, resolvedAspectPreset);
  const aspectNumeric = seqW / seqH;
  const cssAspect = `${seqW} / ${seqH}`;

  const internalCanvasRef = useRef<HTMLDivElement | null>(null);
  const [measuredWidth, setMeasuredWidth] = useState<number>(0);

  const setCanvasNode = (node: HTMLDivElement | null) => {
    internalCanvasRef.current = node;
    if (canvasRef && "current" in canvasRef) {
      (canvasRef as React.MutableRefObject<HTMLDivElement | null>).current = node;
    }
  };

  useEffect(() => {
    const el = internalCanvasRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0) {
        setMeasuredWidth((prev) => (Math.abs(prev - rect.width) > 0.25 ? rect.width : prev));
      }
    };

    updateSize();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const nextW = entry.contentRect.width;
        if (nextW > 0) {
          setMeasuredWidth((prev) => (Math.abs(prev - nextW) > 0.25 ? nextW : prev));
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [seqW, seqH, zoomMode]);

  const zoomFactor = resolvePreviewZoomFactor(zoomMode);
  const stageScale =
    zoomFactor !== null
      ? zoomFactor
      : measuredWidth > 0
        ? measuredWidth / seqW
        : 1;

  const isPortrait916 = Math.abs(aspectNumeric - 9 / 16) < 0.05;
  const resolvedZoomModeAttr =
    typeof zoomMode === "string"
      ? zoomMode
      : `${Math.round((zoomFactor ?? stageScale) * 100)}%`;

  const viewportStyle: React.CSSProperties = {
    aspectRatio: cssAspect,
    ["--seq-aspect" as string]: cssAspect,
    ["--seq-aspect-num" as string]: String(aspectNumeric),
    ["--canvas-max-h" as string]: `${maxViewportHeightPx}px`,
    ...(zoomFactor !== null
      ? {
          width: `${seqW * zoomFactor}px`,
          height: `${seqH * zoomFactor}px`,
          maxWidth: "none",
          maxHeight: "none",
          flexShrink: 0,
        }
      : {}),
    transform: `translate3d(${panX}px, ${panY}px, 0)`,
    transition: isPanning || zoomFactor !== null ? "none" : undefined,
    ...style,
  };

  return (
    <div
      className={`nle-preview-viewport ${className ?? ""}`.trim()}
      data-testid="sequence-viewport"
      data-zoom-mode={resolvedZoomModeAttr}
      data-zoom-scale={(zoomFactor ?? stageScale).toFixed(4)}
      data-seq-width={seqW}
      data-seq-height={seqH}
      style={viewportStyle}
    >
      <div
        ref={setCanvasNode}
        data-testid="sequence-canvas"
        data-seq-width={seqW}
        data-seq-height={seqH}
        data-aspect-ratio={aspectLabel}
        data-zoom={resolvedZoomModeAttr}
        className={`nle-preview-canvas ${showCheckerboard ? "checkerboard" : ""}`.trim()}
        style={{
          aspectRatio: cssAspect,
          backgroundColor: showCheckerboard ? "transparent" : backgroundColor,
        }}
      >
        {/* Sequence Coordinate Plane (0..seqW, 0..seqH) scaled uniformly without distortion */}
        <div
          data-testid="sequence-coordinate-stage"
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            width: `${seqW}px`,
            height: `${seqH}px`,
            transformOrigin: "0 0",
            transform: `scale(${stageScale})`,
            overflow: "hidden",
          }}
        >
          {children}
        </div>

        {/* Optional 5% Action Safe & 10% Title Safe Overlay */}
        {showSafeZones && (
          <div className="nle-safe-zones" data-testid="sequence-safe-zones" aria-hidden="true">
            <div className="nle-safe-action" title="Action Safe Zone (5%)" />
            <div className="nle-safe-title" title="Title Safe Zone (10%)" />
            {isPortrait916 && (
              <div className="nle-safe-social-9-16" title="9:16 Social UI Safe Frame" />
            )}
          </div>
        )}
        <div className="nle-aspect-mask" aria-hidden="true" />
      </div>
    </div>
  );
};

export default SequenceCanvas;
