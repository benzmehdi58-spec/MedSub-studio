import React, { memo, useEffect, useMemo, useState } from "react";
import {
  useNavigationStore,
  useShowThumbnails,
  useTimelineZoom,
} from "../../store/navigationStore";
import { useSequenceConfig } from "../../store/sequenceStore";
import type { TimelineClip } from "../../types/clip";
import { getPixelsPerFrame } from "../../utils/timecode";

export interface ThumbnailSetData {
  frameUrls: string[];
  durationSec: number;
  count: number;
  thumbWidth: number;
  cached?: boolean;
}

export interface ThumbnailTile {
  slotIndex: number;
  leftPx: number;
  widthPx: number;
  url: string | null;
}

export interface ThumbnailStripProps {
  clip: TimelineClip;
  pixelsPerFrame?: number;
  fps?: number;
  scrollLeft?: number;
  viewportWidth?: number;
  apiBase?: string;
  thumbCount?: number;
  thumbWidth?: number;
  tileWidthPx?: number;
  forceShow?: boolean;
  className?: string;
}

const DEFAULT_THUMB_COUNT = 12;
const DEFAULT_THUMB_WIDTH = 160;
const DEFAULT_TILE_WIDTH_PX = 56;
const MAX_THUMBNAIL_CACHE_ENTRIES = 128;

const thumbnailCache = new Map<string, ThumbnailSetData>();

const DEFAULT_API_BASE =
  ((import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ?.VITE_API_BASE_URL ?? "").replace(/\/$/, "");

export function clearThumbnailCache(): void {
  thumbnailCache.clear();
}

function writeThumbnailCache(key: string, data: ThumbnailSetData): void {
  if (thumbnailCache.has(key)) {
    thumbnailCache.delete(key);
  } else if (thumbnailCache.size >= MAX_THUMBNAIL_CACHE_ENTRIES) {
    const oldestKey = thumbnailCache.keys().next().value;
    if (oldestKey !== undefined) {
      thumbnailCache.delete(oldestKey);
    }
  }
  thumbnailCache.set(key, data);
}

/**
 * Computes ONLY the horizontal thumbnail tile indices intersecting
 * `[scrollLeft, scrollLeft + viewportWidth]` so large multitrack timelines
 * mount strictly on-screen filmstrip frames.
 */
export function computeVisibleThumbnailIndices(params: {
  clipStartFrame: number;
  clipEndFrame: number;
  pixelsPerFrame: number;
  scrollLeft: number;
  viewportWidth: number;
  tileWidthPx?: number;
}): {
  firstVisible: number;
  lastVisible: number;
  totalSlots: number;
  tileWidthPx: number;
  clipWidthPx: number;
} {
  const ppf = Math.max(0.05, params.pixelsPerFrame);
  const clipLeftPx = Math.max(0, params.clipStartFrame * ppf);
  const durationFrames = Math.max(1, params.clipEndFrame - params.clipStartFrame);
  const clipWidthPx = Math.max(1, durationFrames * ppf);
  const tileWidthPx = Math.max(20, params.tileWidthPx ?? DEFAULT_TILE_WIDTH_PX);
  const totalSlots = Math.max(1, Math.ceil(clipWidthPx / tileWidthPx));

  const visStartPx = params.scrollLeft - clipLeftPx;
  const visEndPx = params.scrollLeft + params.viewportWidth - clipLeftPx;

  if (visEndPx <= 0 || visStartPx >= clipWidthPx) {
    return {
      firstVisible: 0,
      lastVisible: -1,
      totalSlots,
      tileWidthPx,
      clipWidthPx,
    };
  }

  const firstVisible = Math.max(
    0,
    Math.floor(Math.max(0, visStartPx) / tileWidthPx) - 1,
  );
  const lastVisible = Math.min(
    totalSlots - 1,
    Math.ceil(Math.min(clipWidthPx, visEndPx) / tileWidthPx),
  );

  return {
    firstVisible,
    lastVisible,
    totalSlots,
    tileWidthPx,
    clipWidthPx,
  };
}

interface VirtualThumbWindow {
  inView: boolean;
  scrollLeft: number;
  viewportWidth: number;
}

const THUMB_OVERSCAN_PX = 320;
const THUMB_BUCKET_PX = 320;

function computeVirtualThumbWindow(
  clipStartFrame: number,
  clipEndFrame: number,
  pixelsPerFrame: number,
  rawScrollLeft: number,
  rawViewportWidth: number,
): VirtualThumbWindow {
  const clipLeftPx = clipStartFrame * pixelsPerFrame;
  const clipWidthPx = Math.max(1, (clipEndFrame - clipStartFrame) * pixelsPerFrame);
  const clipRightPx = clipLeftPx + clipWidthPx;

  if (
    clipRightPx < rawScrollLeft - THUMB_OVERSCAN_PX ||
    clipLeftPx > rawScrollLeft + rawViewportWidth + THUMB_OVERSCAN_PX
  ) {
    return { inView: false, scrollLeft: 0, viewportWidth: 0 };
  }

  if (clipWidthPx <= 1120) {
    return {
      inView: true,
      scrollLeft: clipLeftPx,
      viewportWidth: Math.max(rawViewportWidth, Math.ceil(clipWidthPx) + 32),
    };
  }

  const bucketStart = Math.max(
    0,
    Math.floor((rawScrollLeft - THUMB_OVERSCAN_PX) / THUMB_BUCKET_PX) *
      THUMB_BUCKET_PX,
  );
  return {
    inView: true,
    scrollLeft: bucketStart,
    viewportWidth:
      rawViewportWidth + THUMB_OVERSCAN_PX * 2 + THUMB_BUCKET_PX,
  };
}

/**
 * Virtualized filmstrip thumbnail strip mounted into `ClipItem.renderBodySlot`.
 */
const ThumbnailStripComponent: React.FC<ThumbnailStripProps> = ({
  clip,
  pixelsPerFrame: ppfProp,
  fps: fpsProp,
  scrollLeft: scrollProp,
  viewportWidth: viewportProp,
  apiBase = DEFAULT_API_BASE,
  thumbCount = DEFAULT_THUMB_COUNT,
  thumbWidth = DEFAULT_THUMB_WIDTH,
  tileWidthPx = DEFAULT_TILE_WIDTH_PX,
  forceShow,
  className = "",
}) => {
  const showThumbnails = useShowThumbnails();
  const timelineZoom = useTimelineZoom();
  const seqConfig = useSequenceConfig();

  const shouldRender = forceShow ?? showThumbnails;
  const isVisualMedia =
    clip.mediaType === "video" ||
    clip.mediaType === "image" ||
    clip.mediaType === "nested_sequence";

  const fps = Math.max(1, Math.round(fpsProp ?? seqConfig?.fps ?? 30));
  const pixelsPerFrame =
    ppfProp !== undefined && Number.isFinite(ppfProp) && ppfProp > 0
      ? ppfProp
      : getPixelsPerFrame(timelineZoom, fps);
  const viewportWidth =
    viewportProp ??
    (typeof window !== "undefined" ? Math.max(800, window.innerWidth) : 1200);

  const cacheKey = clip.assetPath
    ? `${clip.assetPath}::${thumbCount}::${thumbWidth}`
    : "";

  const [thumbData, setThumbData] = useState<ThumbnailSetData | null>(() =>
    cacheKey ? thumbnailCache.get(cacheKey) ?? null : null,
  );

  const clipWidthPx = Math.max(
    1,
    (clip.endFrame - clip.startFrame) * pixelsPerFrame,
  );
  const clipLeftPx = clip.startFrame * pixelsPerFrame;
  const hasResolvedMedia =
    (clip.mediaType === "image" && Boolean(clip.assetUrl)) ||
    Boolean(thumbData?.frameUrls && thumbData.frameUrls.length > 0);
  const isCompactStaticStrip =
    scrollProp === undefined && (!hasResolvedMedia || clipWidthPx <= 1120);

  const [virtualWindow, setVirtualWindow] = useState<VirtualThumbWindow>(() =>
    scrollProp !== undefined
      ? { inView: true, scrollLeft: scrollProp, viewportWidth }
      : isCompactStaticStrip
        ? {
            inView: true,
            scrollLeft: clipLeftPx,
            viewportWidth: Math.max(viewportWidth, Math.ceil(clipWidthPx) + 32),
          }
        : computeVirtualThumbWindow(
            clip.startFrame,
            clip.endFrame,
            pixelsPerFrame,
            useNavigationStore.getState().scrollLeft,
            viewportWidth,
          ),
  );

  useEffect(() => {
    if (scrollProp !== undefined || isCompactStaticStrip) return;
    const updateFromScroll = (s: number) => {
      const next = computeVirtualThumbWindow(
        clip.startFrame,
        clip.endFrame,
        pixelsPerFrame,
        s,
        viewportWidth,
      );
      setVirtualWindow((prev) =>
        prev.inView === next.inView &&
        prev.scrollLeft === next.scrollLeft &&
        prev.viewportWidth === next.viewportWidth
          ? prev
          : next,
      );
    };
    let prevScroll = useNavigationStore.getState().scrollLeft;
    updateFromScroll(prevScroll);
    return useNavigationStore.subscribe((nav) => {
      if (nav.scrollLeft !== prevScroll) {
        prevScroll = nav.scrollLeft;
        updateFromScroll(prevScroll);
      }
    });
  }, [
    scrollProp,
    isCompactStaticStrip,
    clip.startFrame,
    clip.endFrame,
    pixelsPerFrame,
    viewportWidth,
  ]);

  const effectiveInView =
    scrollProp !== undefined || isCompactStaticStrip
      ? true
      : virtualWindow.inView;
  const scrollLeft =
    scrollProp !== undefined
      ? scrollProp
      : isCompactStaticStrip
        ? clipLeftPx
        : virtualWindow.scrollLeft;
  const effectiveViewportWidth =
    scrollProp !== undefined
      ? viewportWidth
      : isCompactStaticStrip
        ? Math.ceil(clipWidthPx) + 32
        : virtualWindow.viewportWidth;

  useEffect(() => {
    if (!shouldRender || !isVisualMedia || clip.mediaType === "image") return;
    const isClientOnlyBlobPath =
      Boolean(clip.assetPath) &&
      (/^(blob:|data:|https?:)/i.test(clip.assetPath!) ||
        clip.assetPath!.startsWith("/api/") ||
        (Boolean(clip.assetUrl && /^(blob:|data:)/i.test(clip.assetUrl)) &&
          !clip.assetPath!.includes("/") &&
          !clip.assetPath!.includes("\\")));
    if (!clip.assetPath || isClientOnlyBlobPath) {
      setThumbData(null);
      return;
    }

    const cached = thumbnailCache.get(cacheKey);
    if (cached) {
      setThumbData(cached);
      return;
    }

    if (typeof fetch !== "function") {
      return;
    }

    const controller =
      typeof AbortController !== "undefined" ? new AbortController() : null;
    const base = apiBase.replace(/\/$/, "");
    const url = `${base}/api/media/thumbnails?media_path=${encodeURIComponent(clip.assetPath)}&count=${thumbCount}&width=${thumbWidth}`;

    fetch(url, controller ? { signal: controller.signal } : undefined)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((json: { frame_urls?: string[]; duration_sec?: number; count?: number; thumb_width?: number; cached?: boolean }) => {
        if (!Array.isArray(json.frame_urls)) return;
        const resolvedUrls = json.frame_urls.map((u) =>
          u.startsWith("http") || !base ? u : `${base}${u}`,
        );
        const entry: ThumbnailSetData = {
          frameUrls: resolvedUrls,
          durationSec: Number(json.duration_sec ?? clip.totalDurationSeconds ?? 0),
          count: Number(json.count ?? resolvedUrls.length),
          thumbWidth: Number(json.thumb_width ?? thumbWidth),
          cached: json.cached,
        };
        writeThumbnailCache(cacheKey, entry);
        setThumbData(entry);
      })
      .catch(() => {
        // Fallback tile strip renders cleanly when offline or without backend.
      });

    return () => {
      controller?.abort();
    };
  }, [
    shouldRender,
    isVisualMedia,
    clip.mediaType,
    clip.assetUrl,
    clip.assetPath,
    clip.totalDurationSeconds,
    cacheKey,
    apiBase,
    thumbCount,
    thumbWidth,
  ]);

  const visibleTiles = useMemo<ThumbnailTile[]>(() => {
    if (!shouldRender || !isVisualMedia || !effectiveInView) return [];

    const bounds = computeVisibleThumbnailIndices({
      clipStartFrame: clip.startFrame,
      clipEndFrame: clip.endFrame,
      pixelsPerFrame,
      scrollLeft,
      viewportWidth: effectiveViewportWidth,
      tileWidthPx,
    });

    if (bounds.lastVisible < bounds.firstVisible) {
      return [];
    }

    const frameUrls =
      clip.mediaType === "image" && clip.assetUrl
        ? [clip.assetUrl]
        : thumbData?.frameUrls ?? [];

    const clipDurSec = Math.max(
      0.01,
      clip.sourceOut > clip.sourceIn
        ? clip.sourceOut - clip.sourceIn
        : (clip.endFrame - clip.startFrame) / fps,
    );
    const totalDurSec = Math.max(
      clipDurSec,
      thumbData?.durationSec || clip.totalDurationSeconds || clipDurSec,
    );

    const tiles: ThumbnailTile[] = [];
    for (let slot = bounds.firstVisible; slot <= bounds.lastVisible; slot += 1) {
      const leftPx = slot * bounds.tileWidthPx;
      const widthPx = Math.min(
        bounds.tileWidthPx,
        Math.max(1, bounds.clipWidthPx - leftPx),
      );

      let url: string | null = null;
      if (frameUrls.length === 1) {
        url = frameUrls[0];
      } else if (frameUrls.length > 1) {
        const slotFrac = (slot + 0.5) / bounds.totalSlots;
        const sourceTime = clip.sourceIn + slotFrac * clipDurSec;
        const norm = Math.max(0, Math.min(0.9999, sourceTime / totalDurSec));
        const frameIdx = Math.min(
          frameUrls.length - 1,
          Math.floor(norm * frameUrls.length),
        );
        url = frameUrls[frameIdx];
      }

      tiles.push({
        slotIndex: slot,
        leftPx,
        widthPx,
        url,
      });
    }

    return tiles;
  }, [
    shouldRender,
    isVisualMedia,
    effectiveInView,
    clip.startFrame,
    clip.endFrame,
    clip.mediaType,
    clip.assetUrl,
    clip.sourceIn,
    clip.sourceOut,
    clip.totalDurationSeconds,
    pixelsPerFrame,
    scrollLeft,
    effectiveViewportWidth,
    tileWidthPx,
    thumbData,
    fps,
  ]);

  if (!shouldRender || !isVisualMedia) {
    return null;
  }

  return (
    <div
      data-testid={`thumbnails-${clip.id}`}
      className={`nle-clip-thumbnails ${className}`.trim()}
      style={{ position: "absolute", inset: 0, overflow: "hidden", pointerEvents: "none" }}
    >
      {!hasResolvedMedia ? (
        <div
          className="nle-clip-thumbnails-placeholder"
          style={{
            position: "absolute",
            inset: 0,
            backgroundImage:
              "repeating-linear-gradient(90deg, rgba(148, 163, 184, 0.14) 0px, rgba(30, 41, 59, 0.18) 55px, rgba(255, 255, 255, 0.08) 55px, rgba(255, 255, 255, 0.08) 56px)",
            pointerEvents: "none",
          }}
        />
      ) : (
        visibleTiles.map((tile) =>
          tile.url ? (
            <img
              key={tile.slotIndex}
              src={tile.url}
              alt=""
              draggable={false}
              loading="lazy"
              style={{
                position: "absolute",
                left: `${tile.leftPx}px`,
                top: 0,
                width: `${tile.widthPx}px`,
                height: "100%",
                objectFit: "cover",
                pointerEvents: "none",
              }}
            />
          ) : (
            <div
              key={tile.slotIndex}
              data-thumb-slot={tile.slotIndex}
              style={{
                position: "absolute",
                left: `${tile.leftPx}px`,
                top: 0,
                width: `${tile.widthPx}px`,
                height: "100%",
                borderRight: "1px solid rgba(255, 255, 255, 0.08)",
                background:
                  "linear-gradient(135deg, rgba(148, 163, 184, 0.14), rgba(30, 41, 59, 0.18))",
                pointerEvents: "none",
              }}
            />
          ),
        )
      )}
    </div>
  );
};

export const ThumbnailStrip = memo(ThumbnailStripComponent);

export default ThumbnailStrip;
