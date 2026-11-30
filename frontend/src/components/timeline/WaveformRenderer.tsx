import React, { memo, useEffect, useMemo, useState } from "react";
import {
  useNavigationStore,
  useShowWaveforms,
  useTimelineZoom,
} from "../../store/navigationStore";
import { useSequenceConfig } from "../../store/sequenceStore";
import type { TimelineClip } from "../../types/clip";
import { getPixelsPerFrame } from "../../utils/timecode";

export type WaveformLod = 20 | 50 | 100 | 200;

export interface WaveformData {
  peaks: number[];
  durationSec: number;
  samplesPerSecond: WaveformLod;
  cached?: boolean;
}

export interface WaveformRendererProps {
  clip: TimelineClip;
  pixelsPerFrame?: number;
  fps?: number;
  scrollLeft?: number;
  viewportWidth?: number;
  apiBase?: string;
  height?: number;
  color?: string;
  forceShow?: boolean;
  className?: string;
}

const MAX_WAVEFORM_CACHE_ENTRIES = 128;
const waveformCache = new Map<string, WaveformData>();

const DEFAULT_API_BASE =
  ((import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ?.VITE_API_BASE_URL ?? "").replace(/\/$/, "");

export function clearWaveformCache(): void {
  waveformCache.clear();
}

function writeWaveformCache(key: string, data: WaveformData): void {
  if (waveformCache.has(key)) {
    waveformCache.delete(key);
  } else if (waveformCache.size >= MAX_WAVEFORM_CACHE_ENTRIES) {
    const oldestKey = waveformCache.keys().next().value;
    if (oldestKey !== undefined) {
      waveformCache.delete(oldestKey);
    }
  }
  waveformCache.set(key, data);
}

/**
 * Selects backend waveform LOD (`20`, `50`, `100`, or `200` samples/sec)
 * matching current horizontal pixel density.
 */
export function selectWaveformLod(
  pixelsPerFrame: number,
  fps = 30,
): WaveformLod {
  const safePpf = Math.max(0.05, Number.isFinite(pixelsPerFrame) ? pixelsPerFrame : 1);
  const safeFps = Math.max(1, Number.isFinite(fps) ? fps : 30);
  const pxPerSecond = safePpf * safeFps;

  if (pxPerSecond <= 30) return 20;
  if (pxPerSecond <= 80) return 50;
  if (pxPerSecond <= 180) return 100;
  return 200;
}

/**
 * Generates deterministic normalized `[0..1]` fallback peaks when media
 * waveform data is unavailable or offline.
 */
export function generateFallbackWaveformPeaks(
  seedText: string,
  sampleCount: number,
): number[] {
  const count = Math.max(1, Math.min(4096, Math.round(sampleCount)));
  let hash = 2166136261;
  for (let i = 0; i < seedText.length; i += 1) {
    hash ^= seedText.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  const peaks: number[] = new Array(count);
  let state = hash >>> 0;
  for (let i = 0; i < count; i += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const rand = (state >>> 0) / 4294967296;
    const wave = 0.45 + 0.35 * Math.sin(i * 0.37) * Math.cos(i * 0.13);
    peaks[i] = Math.max(0.08, Math.min(0.95, wave * 0.65 + rand * 0.35));
  }
  return peaks;
}

/**
 * Computes the visible horizontal canvas slice `[visStartPx, visEndPx]` inside
 * the clip and maps it to `[startSampleIdx, endSampleIdx]` in the peak array.
 */
export function computeVisibleSampleRange(params: {
  clipStartFrame: number;
  clipEndFrame: number;
  pixelsPerFrame: number;
  scrollLeft: number;
  viewportWidth: number;
  sourceIn: number;
  sourceOut: number;
  samplesPerSecond: number;
  totalPeaks: number;
  fps: number;
}): {
  visStartPx: number;
  visEndPx: number;
  startSampleIdx: number;
  endSampleIdx: number;
} {
  const ppf = Math.max(0.05, params.pixelsPerFrame);
  const clipLeftPx = Math.max(0, params.clipStartFrame * ppf);
  const durationFrames = Math.max(1, params.clipEndFrame - params.clipStartFrame);
  const clipWidthPx = Math.max(1, durationFrames * ppf);

  const visStartPx = Math.max(0, Math.floor(params.scrollLeft - clipLeftPx - 24));
  const visEndPx = Math.min(
    clipWidthPx,
    Math.ceil(params.scrollLeft + params.viewportWidth - clipLeftPx + 24),
  );

  if (visEndPx <= visStartPx || params.totalPeaks <= 0) {
    return {
      visStartPx: 0,
      visEndPx: 0,
      startSampleIdx: 0,
      endSampleIdx: 0,
    };
  }

  const fps = Math.max(1, params.fps);
  const sourceSpanSec =
    params.sourceOut > params.sourceIn
      ? params.sourceOut - params.sourceIn
      : durationFrames / fps;

  const startFrac = visStartPx / clipWidthPx;
  const endFrac = visEndPx / clipWidthPx;
  const startSec = Math.max(0, params.sourceIn + startFrac * sourceSpanSec);
  const endSec = Math.max(startSec, params.sourceIn + endFrac * sourceSpanSec);

  const startSampleIdx = Math.max(
    0,
    Math.min(
      params.totalPeaks - 1,
      Math.floor(startSec * params.samplesPerSecond),
    ),
  );
  const endSampleIdx = Math.max(
    startSampleIdx + 1,
    Math.min(params.totalPeaks, Math.ceil(endSec * params.samplesPerSecond)),
  );

  return {
    visStartPx,
    visEndPx,
    startSampleIdx,
    endSampleIdx,
  };
}

interface VirtualScrollWindow {
  inView: boolean;
  scrollLeft: number;
  viewportWidth: number;
}

const WAVEFORM_OVERSCAN_PX = 320;
const WAVEFORM_BUCKET_PX = 512;

function computeVirtualWaveformWindow(
  clipStartFrame: number,
  clipEndFrame: number,
  pixelsPerFrame: number,
  rawScrollLeft: number,
  rawViewportWidth: number,
): VirtualScrollWindow {
  const clipLeftPx = clipStartFrame * pixelsPerFrame;
  const clipWidthPx = Math.max(1, (clipEndFrame - clipStartFrame) * pixelsPerFrame);
  const clipRightPx = clipLeftPx + clipWidthPx;

  if (
    clipRightPx < rawScrollLeft - WAVEFORM_OVERSCAN_PX ||
    clipLeftPx > rawScrollLeft + rawViewportWidth + WAVEFORM_OVERSCAN_PX
  ) {
    return { inView: false, scrollLeft: 0, viewportWidth: 0 };
  }

  if (clipWidthPx <= 1600) {
    return {
      inView: true,
      scrollLeft: clipLeftPx,
      viewportWidth: Math.max(rawViewportWidth, Math.ceil(clipWidthPx) + 64),
    };
  }

  const bucketStart = Math.max(
    0,
    Math.floor((rawScrollLeft - WAVEFORM_OVERSCAN_PX) / WAVEFORM_BUCKET_PX) *
      WAVEFORM_BUCKET_PX,
  );
  return {
    inView: true,
    scrollLeft: bucketStart,
    viewportWidth:
      rawViewportWidth + WAVEFORM_OVERSCAN_PX * 2 + WAVEFORM_BUCKET_PX,
  };
}

/**
 * Virtualized multi-LOD audio waveform renderer mounted into `ClipItem.renderBodySlot`.
 */
const WaveformRendererComponent: React.FC<WaveformRendererProps> = ({
  clip,
  pixelsPerFrame: ppfProp,
  fps: fpsProp,
  scrollLeft: scrollProp,
  viewportWidth: viewportProp,
  apiBase = DEFAULT_API_BASE,
  height: heightProp,
  color,
  forceShow,
  className = "",
}) => {
  const showWaveforms = useShowWaveforms();
  const timelineZoom = useTimelineZoom();
  const seqConfig = useSequenceConfig();

  const shouldRender = forceShow ?? showWaveforms;
  const isAudioCapable =
    clip.mediaType === "audio" || clip.mediaType === "video";

  const fps = Math.max(1, Math.round(fpsProp ?? seqConfig?.fps ?? 30));
  const pixelsPerFrame =
    ppfProp !== undefined && Number.isFinite(ppfProp) && ppfProp > 0
      ? ppfProp
      : getPixelsPerFrame(timelineZoom, fps);
  const viewportWidth =
    viewportProp ??
    (typeof window !== "undefined" ? Math.max(800, window.innerWidth) : 1200);

  const [virtualWindow, setVirtualWindow] = useState<VirtualScrollWindow>(() =>
    scrollProp !== undefined
      ? { inView: true, scrollLeft: scrollProp, viewportWidth }
      : computeVirtualWaveformWindow(
          clip.startFrame,
          clip.endFrame,
          pixelsPerFrame,
          useNavigationStore.getState().scrollLeft,
          viewportWidth,
        ),
  );

  const clipWidthPx = Math.max(
    1,
    (clip.endFrame - clip.startFrame) * pixelsPerFrame,
  );
  const clipLeftPx = clip.startFrame * pixelsPerFrame;
  const isCompactClip = scrollProp === undefined && clipWidthPx <= 1600;

  useEffect(() => {
    if (scrollProp !== undefined || isCompactClip) return;
    const updateFromScroll = (s: number) => {
      const next = computeVirtualWaveformWindow(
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
    isCompactClip,
    clip.startFrame,
    clip.endFrame,
    pixelsPerFrame,
    viewportWidth,
  ]);

  const effectiveInView =
    scrollProp !== undefined || isCompactClip ? true : virtualWindow.inView;
  const scrollLeft =
    scrollProp !== undefined
      ? scrollProp
      : isCompactClip
        ? clipLeftPx
        : virtualWindow.scrollLeft;
  const effectiveViewportWidth =
    scrollProp !== undefined
      ? viewportWidth
      : isCompactClip
        ? Math.ceil(clipWidthPx) + 2
        : virtualWindow.viewportWidth;

  const lod = selectWaveformLod(pixelsPerFrame, fps);
  const cacheKey = clip.assetPath ? `${clip.assetPath}::${lod}` : "";

  const measuredHeight = heightProp ?? 36;
  const [waveformData, setWaveformData] = useState<WaveformData | null>(() =>
    cacheKey ? waveformCache.get(cacheKey) ?? null : null,
  );

  useEffect(() => {
    if (!shouldRender || !isAudioCapable) return;

    const isClientOnlyBlobPath =
      Boolean(clip.assetPath) &&
      (/^(blob:|data:|https?:)/i.test(clip.assetPath!) ||
        clip.assetPath!.startsWith("/api/") ||
        (Boolean(clip.assetUrl && /^(blob:|data:)/i.test(clip.assetUrl)) &&
          !clip.assetPath!.includes("/") &&
          !clip.assetPath!.includes("\\")));
    if (!clip.assetPath || isClientOnlyBlobPath) {
      setWaveformData(null);
      return;
    }

    const cached = waveformCache.get(cacheKey);
    if (cached) {
      setWaveformData(cached);
      return;
    }

    if (typeof fetch !== "function") {
      return;
    }

    const controller =
      typeof AbortController !== "undefined" ? new AbortController() : null;
    const base = apiBase.replace(/\/$/, "");
    const url = `${base}/api/media/waveform?media_path=${encodeURIComponent(clip.assetPath)}&lod=${lod}`;

    fetch(url, controller ? { signal: controller.signal } : undefined)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((json: { peaks?: number[]; duration_sec?: number; samples_per_second?: number; cached?: boolean }) => {
        if (!Array.isArray(json.peaks)) return;
        const entry: WaveformData = {
          peaks: json.peaks,
          durationSec: Number(json.duration_sec ?? clip.totalDurationSeconds ?? 0),
          samplesPerSecond: lod,
          cached: json.cached,
        };
        writeWaveformCache(cacheKey, entry);
        setWaveformData(entry);
      })
      .catch(() => {
        // Fallback deterministic envelope handles offline or headless test renders cleanly.
      });

    return () => {
      controller?.abort();
    };
  }, [shouldRender, isAudioCapable, clip.assetUrl, clip.assetPath, clip.totalDurationSeconds, cacheKey, lod, apiBase]);

  const fallbackPeaks = useMemo(() => {
    const durSec = Math.max(
      1,
      clip.totalDurationSeconds || (clip.endFrame - clip.startFrame) / fps,
    );
    const targetCount = clip.assetPath
      ? Math.min(2048, Math.max(16, Math.ceil(durSec * lod)))
      : Math.min(128, Math.max(16, Math.ceil(clipWidthPx / 3)));
    return generateFallbackWaveformPeaks(`${clip.id}:${clip.name}`, targetCount);
  }, [
    clip.id,
    clip.name,
    clip.assetPath,
    clip.totalDurationSeconds,
    clip.endFrame,
    clip.startFrame,
    fps,
    lod,
    clipWidthPx,
  ]);

  const activePeaks =
    waveformData && waveformData.peaks.length > 0
      ? waveformData.peaks
      : fallbackPeaks;
  const activeSampleRate =
    waveformData && waveformData.peaks.length > 0
      ? waveformData.samplesPerSecond
      : Math.max(
          1,
          activePeaks.length /
            Math.max(
              0.1,
              clip.totalDurationSeconds ||
                (clip.endFrame - clip.startFrame) / fps,
            ),
        );

  const visibleSlice = useMemo(() => {
    if (!effectiveInView) {
      return {
        visStartPx: 0,
        visEndPx: 0,
        startSampleIdx: 0,
        endSampleIdx: 0,
      };
    }
    return computeVisibleSampleRange({
      clipStartFrame: clip.startFrame,
      clipEndFrame: clip.endFrame,
      pixelsPerFrame,
      scrollLeft,
      viewportWidth: effectiveViewportWidth,
      sourceIn: clip.sourceIn,
      sourceOut: clip.sourceOut,
      samplesPerSecond: activeSampleRate,
      totalPeaks: activePeaks.length,
      fps,
    });
  }, [
    effectiveInView,
    clip.startFrame,
    clip.endFrame,
    clip.sourceIn,
    clip.sourceOut,
    pixelsPerFrame,
    scrollLeft,
    effectiveViewportWidth,
    activeSampleRate,
    activePeaks.length,
    fps,
  ]);

  const sliceWidthPx = Math.max(
    0,
    Math.ceil(visibleSlice.visEndPx - visibleSlice.visStartPx),
  );

  const svgSpec = useMemo(() => {
    if (!shouldRender || !isAudioCapable || sliceWidthPx <= 0 || measuredHeight <= 0) {
      return null;
    }
    const vbHeight = Math.max(8, Math.round(measuredHeight));
    const barCount = Math.max(1, Math.min(72, Math.floor(sliceWidthPx / 3)));
    const vbWidth = Math.max(barCount * 3, Math.min(216, sliceWidthPx));
    const barStep = vbWidth / barCount;
    const barW = Math.max(1.2, barStep * 0.65).toFixed(2);
    const midY = vbHeight / 2;
    const maxAmp = Math.max(2, vbHeight * 0.44);
    const { startSampleIdx, endSampleIdx } = visibleSlice;
    const sampleSpan = Math.max(1, endSampleIdx - startSampleIdx);

    let d = "";
    for (let i = 0; i < barCount; i += 1) {
      const idx =
        startSampleIdx +
        Math.min(sampleSpan - 1, Math.floor((i / barCount) * sampleSpan));
      const amp = Math.max(0.05, Math.min(1, activePeaks[idx] ?? 0.1));
      const barH = Math.max(2, amp * maxAmp * 2);
      const x = (i * barStep).toFixed(1);
      const y = (midY - barH / 2).toFixed(1);
      d += `M${x},${y}h${barW}v${barH.toFixed(1)}h-${barW}Z`;
    }
    return {
      vbWidth,
      vbHeight,
      d,
      fill: color ?? (clip.mediaType === "audio" ? "#34d399" : "#60a5fa"),
    };
  }, [
    shouldRender,
    isAudioCapable,
    sliceWidthPx,
    measuredHeight,
    visibleSlice,
    activePeaks,
    color,
    clip.mediaType,
  ]);

  if (!shouldRender || !isAudioCapable) {
    return null;
  }

  return (
    <div
      className={`nle-clip-waveform ${className}`.trim()}
      style={{ pointerEvents: "none" }}
    >
      {svgSpec ? (
        <svg
          data-testid={`waveform-${clip.id}`}
          data-lod={lod}
          viewBox={`0 0 ${svgSpec.vbWidth} ${svgSpec.vbHeight}`}
          preserveAspectRatio="none"
          style={{
            position: "absolute",
            left: `${visibleSlice.visStartPx}px`,
            top: 0,
            width: `${sliceWidthPx}px`,
            height:
              heightProp !== undefined
                ? `${svgSpec.vbHeight}px`
                : "100%",
            display: "block",
            pointerEvents: "none",
          }}
        >
          <path d={svgSpec.d} fill={svgSpec.fill} />
        </svg>
      ) : null}
    </div>
  );
};

export const WaveformRenderer = memo(WaveformRendererComponent);

export default WaveformRenderer;
