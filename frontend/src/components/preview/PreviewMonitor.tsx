import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "../../styles/preview.css";
import type {
  AISettingsConfig,
  BackgroundItem,
  StyleConfig,
} from "../../types/project";
import type { AspectRatioPreset, Sequence } from "../../types/sequence";
import { useActiveSequence, useSequenceList } from "../../store/sequenceStore";
import { useActiveTool, useTimelineStore } from "../../store/timelineStore";
import {
  useNavigationStore,
  usePlayheadFrame,
} from "../../store/navigationStore";
import {
  SequenceCanvas,
  resolvePreviewZoomFactor,
  type PreviewZoomMode,
} from "./SequenceCanvas";
import {
  LayerCompositor,
  type LiveChromaSettings,
} from "./LayerCompositor";

export const DEFAULT_CLIENT_EXPORT_FALLBACK = false;

export interface PreviewMonitorProps {
  /** Explicit sequence override; defaults to active sequence in sequenceStore. */
  sequence?: Sequence;
  /** Explicit sequence registry for nested sequence lookup. */
  allSequences?: Sequence[];
  /** Controlled playhead frame override; defaults to navigationStore playheadFrame. */
  playheadFrame?: number;
  /** Controlled playback state override. */
  isPlaying?: boolean;
  /** Controlled play/pause callback. */
  onTogglePlay?: () => void;
  /** Controlled single-frame step callback. */
  onStepFrame?: (delta: number) => void;
  /** Optional external speaker video ref passed through to LayerCompositor. */
  videoRef?: React.RefObject<HTMLVideoElement | null>;
  /** Chroma key settings forwarded to LiveChromaCanvas inside LayerCompositor. */
  chromaSettings?: LiveChromaSettings;
  /** Subtitle styling config forwarded to LayerCompositor. */
  styleSettings?: Partial<StyleConfig>;
  /** Subtitle font family forwarded to LayerCompositor. */
  subtitleFont?: string;
  /** AI studio settings (used for studio gradient presets & speaker keying). */
  aiSettings?: Partial<AISettingsConfig>;
  /** Project background items lookup. */
  backgrounds?: BackgroundItem[];
  /** Backend API base URL for relative media paths. */
  apiBase?: string;
  /** Bypass composite overlays / chroma keying for A/B inspection. */
  bypassComposite?: boolean;
  /**
   * Client-side MediaRecorder export fallback flag.
   * Strictly defaults to `false` so standard exports route through the backend FFmpeg pipeline.
   */
  enableClientExportFallback?: boolean;
  /** Callback when user toggles the client-side fallback flag. */
  onToggleClientExportFallback?: (enabled: boolean) => void;
  /** Primary export trigger routed to backend FFmpeg render pipeline. */
  onRequestBackendRender?: (options: {
    enableClientExportFallback: boolean;
    sequenceId?: string;
  }) => void | Promise<void>;
  /** Optional custom client-side MediaRecorder fallback handler when fallback toggle is enabled. */
  onRunClientFallbackExport?: (
    canvas: HTMLCanvasElement | null,
  ) => void | Promise<void>;
  /** Initial zoom preset (`"fit" | "100" | "50" | "25"` or numeric scale). */
  initialZoomMode?: PreviewZoomMode | number;
  /** Initial safe zone overlay visibility. */
  initialShowSafeZones?: boolean;
  /** Optional cached intrinsic media dimensions keyed by asset URL. */
  mediaDimensionsCache?: Record<string, { width: number; height: number }>;
  /** Optional outer CSS class name. */
  className?: string;
}

const ASPECT_LABELS: Record<AspectRatioPreset, string> = {
  "9:16": "9:16",
  "16:9": "16:9",
  "1:1": "1:1",
  custom: "Custom",
};

const MIN_WORKSPACE_ZOOM = 0.02;
const MAX_WORKSPACE_ZOOM = 4.0;
const CUSTOM_ZOOM_OPTION_VALUE = "__custom__";

function clampWorkspaceZoom(scale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) return 1.0;
  return Math.max(MIN_WORKSPACE_ZOOM, Math.min(MAX_WORKSPACE_ZOOM, scale));
}

const ZOOM_PRESET_OPTIONS: ReadonlyArray<{ value: PreviewZoomMode; label: string }> = [
  { value: "fit", label: "Fit" },
  { value: "100", label: "100%" },
  { value: "50", label: "50%" },
  { value: "25", label: "25%" },
];

function formatTimecode(frame: number, fps: number): string {
  const safeFps = Math.max(1, Math.round(fps || 30));
  const safeFrame = Math.max(0, Math.floor(frame));
  const totalSeconds = Math.floor(safeFrame / safeFps);
  const ff = safeFrame % safeFps;
  const ss = totalSeconds % 60;
  const mm = Math.floor(totalSeconds / 60) % 60;
  const hh = Math.floor(totalSeconds / 3600);
  const pad2 = (n: number) => String(n).padStart(2, "0");
  return `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}:${pad2(ff)}`;
}

function getSequenceDurationFrames(sequence: Sequence | undefined): number {
  if (!sequence) return 1;
  let maxEnd = Math.max(0, Math.round(sequence.config?.totalDurationFrames ?? 0));
  for (const clip of sequence.clips ?? []) {
    if (clip.endFrame > maxEnd) maxEnd = clip.endFrame;
  }
  return Math.max(1, maxEnd);
}

function pickSupportedRecorderMime(): string {
  if (typeof window === "undefined" || typeof MediaRecorder === "undefined") {
    return "";
  }
  const candidates = [
    "video/mp4;codecs=avc1.42E01E",
    "video/mp4",
    "video/webm;codecs=vp9",
    "video/webm",
  ];
  for (const mime of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) {
        return mime;
      }
    } catch {
      // Ignore probe error in restricted environments
    }
  }
  return "";
}

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable;
}

export const PreviewMonitor: React.FC<PreviewMonitorProps> = ({
  sequence: sequenceProp,
  allSequences: allSequencesProp,
  playheadFrame: playheadFrameProp,
  isPlaying: isPlayingProp,
  onTogglePlay,
  onStepFrame,
  videoRef,
  chromaSettings,
  styleSettings,
  subtitleFont,
  aiSettings,
  backgrounds,
  apiBase = "",
  bypassComposite = false,
  enableClientExportFallback: enableClientExportFallbackProp,
  onToggleClientExportFallback,
  onRequestBackendRender,
  onRunClientFallbackExport,
  initialZoomMode = "fit",
  initialShowSafeZones = false,
  mediaDimensionsCache,
  className = "",
}) => {
  const storeActiveSequence = useActiveSequence();
  const storeSequences = useSequenceList();
  const storePlayheadFrame = usePlayheadFrame();
  const activeTool = useActiveTool();

  const activeSequence = sequenceProp ?? storeActiveSequence;
  const allSequences = allSequencesProp ?? storeSequences;
  const playheadFrame = playheadFrameProp ?? storePlayheadFrame;

  const seqWidth = Math.max(1, Math.round(activeSequence?.config.width ?? 1080));
  const seqHeight = Math.max(1, Math.round(activeSequence?.config.height ?? 1920));
  const seqFps = Math.max(1, Number(activeSequence?.config.fps ?? 30));
  const seqAspect: AspectRatioPreset = activeSequence?.config.aspectRatio ?? "9:16";
  const totalFrames = useMemo(
    () => getSequenceDurationFrames(activeSequence),
    [activeSequence],
  );

  // Playback state (supports controlled or uncontrolled usage)
  const [internalIsPlaying, setInternalIsPlaying] = useState(false);
  const [loopPlayback, setLoopPlayback] = useState(true);
  const isPlaying = isPlayingProp ?? internalIsPlaying;

  // Viewport zoom, pan, safe-zone, and checkerboard controls
  const [zoomMode, setZoomMode] = useState<PreviewZoomMode | number>(initialZoomMode);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const [spacePanActive, setSpacePanActive] = useState(false);
  const [showSafeZones, setShowSafeZones] = useState(initialShowSafeZones);
  const [showCheckerboard, setShowCheckerboard] = useState(false);

  // Client-side MediaRecorder export fallback strictly defaults to false
  const [internalFallbackEnabled, setInternalFallbackEnabled] = useState<boolean>(
    DEFAULT_CLIENT_EXPORT_FALLBACK,
  );
  const clientExportFallbackEnabled =
    enableClientExportFallbackProp ?? internalFallbackEnabled;

  const [exportStatus, setExportStatus] = useState<string>("");
  const [isRecordingFallback, setIsRecordingFallback] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const stageCanvasRef = useRef<HTMLDivElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const dragOriginRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    panX: number;
    panY: number;
  } | null>(null);
  const zoomModeRef = useRef<PreviewZoomMode | number>(zoomMode);
  zoomModeRef.current = zoomMode;
  const panRef = useRef<{ x: number; y: number }>(pan);
  panRef.current = pan;
  const playheadRef = useRef<number>(playheadFrame);
  playheadRef.current = playheadFrame;

  const isHandMode = activeTool === "hand" || spacePanActive;
  const hasPanOffset = Math.abs(pan.x) > 0.5 || Math.abs(pan.y) > 0.5;

  const toggleHandTool = useCallback(() => {
    const nextTool = activeTool === "hand" ? "select" : "hand";
    useTimelineStore.getState().setTool(nextTool);
  }, [activeTool]);

  const resetPan = useCallback(() => {
    const zero = { x: 0, y: 0 };
    panRef.current = zero;
    setPan(zero);
  }, []);

  const resetView = useCallback(() => {
    const zero = { x: 0, y: 0 };
    zoomModeRef.current = "fit";
    panRef.current = zero;
    setZoomMode("fit");
    setPan(zero);
  }, []);

  const handleTogglePlay = useCallback(() => {
    if (onTogglePlay) {
      onTogglePlay();
      return;
    }
    setInternalIsPlaying((prev) => !prev);
  }, [onTogglePlay]);

  const handleStepFrame = useCallback(
    (delta: number) => {
      if (onStepFrame) {
        onStepFrame(delta);
        return;
      }
      const next = Math.max(
        0,
        Math.min(totalFrames, Math.round(playheadRef.current + delta)),
      );
      useNavigationStore.getState().setPlayheadFrame(next);
    },
    [onStepFrame, totalFrames],
  );

  // Uncontrolled playback ticker driving navigationStore.setPlayheadFrame at sequence FPS
  useEffect(() => {
    if (isPlayingProp !== undefined || !internalIsPlaying) return;
    let rafId = 0;
    let lastTs = performance.now();
    let frameAccumulator = 0;
    const frameDurationMs = 1000 / seqFps;

    const tick = (now: number) => {
      const elapsed = Math.min(250, Math.max(0, now - lastTs));
      lastTs = now;
      frameAccumulator += elapsed;

      if (frameAccumulator >= frameDurationMs) {
        const steps = Math.floor(frameAccumulator / frameDurationMs);
        frameAccumulator -= steps * frameDurationMs;
        let nextFrame = playheadRef.current + steps;
        if (nextFrame >= totalFrames) {
          if (loopPlayback) {
            nextFrame = 0;
          } else {
            nextFrame = totalFrames;
            useNavigationStore.getState().setPlayheadFrame(nextFrame);
            setInternalIsPlaying(false);
            return;
          }
        }
        useNavigationStore.getState().setPlayheadFrame(nextFrame);
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
    };
  }, [isPlayingProp, internalIsPlaying, seqFps, totalFrames, loopPlayback]);

  // Cleanup any in-flight fallback MediaRecorder on unmount
  useEffect(() => {
    return () => {
      const rec = mediaRecorderRef.current;
      if (rec && rec.state !== "inactive") {
        try {
          rec.stop();
        } catch {
          // Ignore stop errors during teardown
        }
      }
    };
  }, []);

  // Continuous cursor-centered mouse-wheel zoom for workspace preview only
  useEffect(() => {
    const stageEl = stageRef.current;
    if (!stageEl) return;

    const handleStageWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (Math.abs(e.deltaY) < 1e-4) return;

      const stageRect = stageEl.getBoundingClientRect();
      const curZoom = zoomModeRef.current;
      const presetOrNum = resolvePreviewZoomFactor(curZoom);
      let s0 = presetOrNum;

      if (s0 === null) {
        const canvasRect = stageCanvasRef.current?.getBoundingClientRect();
        if (canvasRect && canvasRect.width > 0) {
          // Use exact rendered DOM scale without clamping so scaleRatio matches DOM resize 1:1
          s0 = canvasRect.width / Math.max(1, seqWidth);
        } else if (stageRect.width > 0 && stageRect.height > 0) {
          const fitW = Math.max(1, stageRect.width - 32) / Math.max(1, seqWidth);
          const fitH =
            Math.max(1, Math.min(stageRect.height - 24, 540)) /
            Math.max(1, seqHeight);
          s0 = Math.max(1e-4, Math.min(fitW, fitH));
        } else {
          s0 = 0.5;
        }
      }

      const s1 = clampWorkspaceZoom(s0 * Math.exp(-e.deltaY * 0.0015));
      if (Math.abs(s1 - s0) < 1e-5) return;

      const relX = e.clientX - (stageRect.left + stageRect.width / 2);
      const relY = e.clientY - (stageRect.top + stageRect.height / 2);
      const scaleRatio = s1 / s0;
      const curPan = panRef.current;
      const nextPan = {
        x: relX - (relX - curPan.x) * scaleRatio,
        y: relY - (relY - curPan.y) * scaleRatio,
      };

      zoomModeRef.current = s1;
      panRef.current = nextPan;
      setZoomMode(s1);
      setPan(nextPan);
    };

    stageEl.addEventListener("wheel", handleStageWheel, { passive: false });
    return () => {
      stageEl.removeEventListener("wheel", handleStageWheel);
    };
  }, [seqWidth, seqHeight]);

  // Pointer panning when hand tool or middle mouse button is active
  const handleStagePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const isMiddleClick = e.button === 1;
      const shouldPan = (isHandMode && e.button === 0) || isMiddleClick;
      if (!shouldPan) return;

      e.preventDefault();
      e.currentTarget.setPointerCapture?.(e.pointerId);
      const curPan = panRef.current;
      dragOriginRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        panX: curPan.x,
        panY: curPan.y,
      };
      setIsPanning(true);
    },
    [isHandMode],
  );

  const handleStagePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const origin = dragOriginRef.current;
      if (!origin || origin.pointerId !== e.pointerId) return;
      const dx = e.clientX - origin.startX;
      const dy = e.clientY - origin.startY;
      const nextPan = {
        x: origin.panX + dx,
        y: origin.panY + dy,
      };
      panRef.current = nextPan;
      setPan(nextPan);
    },
    [],
  );

  const handleStagePointerEnd = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const origin = dragOriginRef.current;
      if (!origin || origin.pointerId !== e.pointerId) return;
      dragOriginRef.current = null;
      setIsPanning(false);
      try {
        e.currentTarget.releasePointerCapture?.(e.pointerId);
      } catch {
        // Ignore if pointer capture was already released
      }
    },
    [],
  );

  const handleZoomSelectChange = useCallback(
    (e: React.ChangeEvent<HTMLSelectElement>) => {
      const raw = e.target.value;
      if (raw === CUSTOM_ZOOM_OPTION_VALUE) return;
      const value = raw as PreviewZoomMode;
      zoomModeRef.current = value;
      setZoomMode(value);
      if (value === "fit") {
        const zero = { x: 0, y: 0 };
        panRef.current = zero;
        setPan(zero);
      }
    },
    [],
  );

  const handleMonitorKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (isEditableEventTarget(e.target)) return;
      if (e.key === "h" || e.key === "H") {
        e.preventDefault();
        toggleHandTool();
      } else if (e.key === " ") {
        e.preventDefault();
        handleTogglePlay();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        handleStepFrame(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        handleStepFrame(1);
      } else if (e.key === "0") {
        e.preventDefault();
        resetPan();
      } else if (e.key === "Alt") {
        setSpacePanActive(true);
      }
    },
    [toggleHandTool, handleTogglePlay, handleStepFrame, resetPan],
  );

  const handleMonitorKeyUp = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (e.key === "Alt") {
        setSpacePanActive(false);
      }
    },
    [],
  );

  const handleToggleFallbackCheckbox = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const next = e.target.checked;
      if (onToggleClientExportFallback) {
        onToggleClientExportFallback(next);
      } else {
        setInternalFallbackEnabled(next);
      }
      setExportStatus(
        next
          ? "Debug client MediaRecorder fallback enabled"
          : "Backend FFmpeg render pipeline active",
      );
    },
    [onToggleClientExportFallback],
  );

  const findCompositeCanvas = useCallback((): HTMLCanvasElement | null => {
    const root = stageCanvasRef.current;
    if (!root) return null;
    return root.querySelector("canvas");
  }, []);

  const stopBuiltInMediaRecorderFallback = useCallback(() => {
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== "inactive") {
      try {
        rec.stop();
      } catch {
        setIsRecordingFallback(false);
      }
    }
  }, []);

  const runBuiltInMediaRecorderFallback = useCallback(() => {
    const canvas = findCompositeCanvas();
    if (!canvas) {
      setExportStatus(
        "No active HTMLCanvasElement found in sequence stage for MediaRecorder fallback.",
      );
      return;
    }
    if (
      typeof window === "undefined" ||
      typeof MediaRecorder === "undefined" ||
      typeof canvas.captureStream !== "function"
    ) {
      setExportStatus(
        "Browser MediaRecorder canvas capture is unavailable in this environment.",
      );
      return;
    }

    try {
      const mimeType = pickSupportedRecorderMime();
      const stream = canvas.captureStream(seqFps);
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 8_000_000 })
        : new MediaRecorder(stream, { videoBitsPerSecond: 8_000_000 });

      recordedChunksRef.current = [];
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev: BlobEvent) => {
        if (ev.data && ev.data.size > 0) {
          recordedChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = () => {
        setIsRecordingFallback(false);
        mediaRecorderRef.current = null;
        const resolvedMime = mimeType || "video/webm";
        const blob = new Blob(recordedChunksRef.current, { type: resolvedMime });
        recordedChunksRef.current = [];
        if (blob.size > 0 && typeof URL.createObjectURL === "function") {
          const url = URL.createObjectURL(blob);
          const ext = resolvedMime.includes("mp4") ? "mp4" : "webm";
          const link = document.createElement("a");
          link.href = url;
          link.download = `${activeSequence?.name || "sequence"}-fallback.${ext}`;
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 5000);
          setExportStatus(`Client MediaRecorder fallback saved (.${ext})`);
        } else {
          setExportStatus("Client MediaRecorder fallback stopped (no frames captured).");
        }
      };

      recorder.onerror = () => {
        setIsRecordingFallback(false);
        mediaRecorderRef.current = null;
        setExportStatus("Client MediaRecorder fallback failed.");
      };

      recorder.start(250);
      setIsRecordingFallback(true);
      setExportStatus("Recording client MediaRecorder fallback stream...");
    } catch (err) {
      setIsRecordingFallback(false);
      setExportStatus(
        `Client MediaRecorder fallback failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }, [findCompositeCanvas, seqFps, activeSequence?.name]);

  const handleExportClick = useCallback(() => {
    if (!clientExportFallbackEnabled) {
      setExportStatus("Queued backend FFmpeg render");
      onRequestBackendRender?.({
        enableClientExportFallback: false,
        sequenceId: activeSequence?.id,
      });
      return;
    }

    if (onRunClientFallbackExport) {
      setExportStatus("Running custom client MediaRecorder fallback...");
      void onRunClientFallbackExport(findCompositeCanvas());
      return;
    }

    if (isRecordingFallback) {
      stopBuiltInMediaRecorderFallback();
    } else {
      runBuiltInMediaRecorderFallback();
    }
  }, [
    clientExportFallbackEnabled,
    onRequestBackendRender,
    activeSequence?.id,
    onRunClientFallbackExport,
    findCompositeCanvas,
    isRecordingFallback,
    stopBuiltInMediaRecorderFallback,
    runBuiltInMediaRecorderFallback,
  ]);

  const aspectBadgeText = `${ASPECT_LABELS[seqAspect] ?? seqAspect} ${seqWidth}×${seqHeight}`;
  const isCustomNumericZoom = typeof zoomMode === "number";
  const resolvedNumericZoom = isCustomNumericZoom
    ? resolvePreviewZoomFactor(zoomMode)
    : null;
  const currentZoomSelectValue =
    typeof zoomMode === "string" ? zoomMode : CUSTOM_ZOOM_OPTION_VALUE;

  return (
    <div
      className={`nle-preview-monitor ${className}`.trim()}
      data-testid="preview-monitor"
      tabIndex={0}
      onKeyDown={handleMonitorKeyDown}
      onKeyUp={handleMonitorKeyUp}
    >
      {/* Header: aspect badge, timecode, hand tool, safe zones, zoom selector */}
      <div
        className="nle-preview-header"
        style={{
          height: "36px",
          minHeight: "36px",
          maxHeight: "36px",
          padding: "0 10px",
          gap: "6px",
          flexWrap: "nowrap",
          whiteSpace: "nowrap",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "6px",
            minWidth: 0,
            flex: "1 1 auto",
            overflow: "hidden",
          }}
        >
          <span
            data-testid="preview-aspect-badge"
            style={{
              padding: "2px 6px",
              borderRadius: "4px",
              background: "rgba(37, 99, 235, 0.2)",
              border: "1px solid rgba(59, 130, 246, 0.4)",
              color: "#93c5fd",
              fontSize: "10.5px",
              fontWeight: 700,
              letterSpacing: "0.02em",
              whiteSpace: "nowrap",
              flexShrink: 0,
            }}
          >
            {aspectBadgeText}
          </span>
          <span
            data-testid="preview-timecode"
            style={{
              fontFamily: "monospace",
              fontSize: "10.5px",
              color: "#e2e8f0",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {formatTimecode(playheadFrame, seqFps)} ({playheadFrame}f / {totalFrames}f)
          </span>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "4px",
            flexShrink: 0,
            flexWrap: "nowrap",
            whiteSpace: "nowrap",
          }}
        >
          <button
            type="button"
            data-testid="preview-hand-tool-btn"
            className={`nle-zoom-preset-btn ${activeTool === "hand" ? "active" : ""}`}
            style={{ padding: "0 6px" }}
            onClick={toggleHandTool}
            title="Hand Tool (H) — Drag preview to pan"
          >
            Hand
          </button>

          {hasPanOffset && (
            <button
              type="button"
              data-testid="preview-reset-pan-btn"
              className="nle-zoom-preset-btn"
              style={{ padding: "0 6px" }}
              onClick={resetPan}
              aria-label="Reset Pan"
              title="Reset Pan (0 or double-click canvas)"
            >
              Center
            </button>
          )}

          {isCustomNumericZoom && (
            <button
              type="button"
              data-testid="preview-reset-zoom-btn"
              className="nle-zoom-preset-btn"
              style={{ padding: "0 6px" }}
              onClick={resetView}
              aria-label="Reset Preview Zoom to Fit"
              title="Reset Preview Zoom & Pan to Fit"
            >
              Fit
            </button>
          )}

          <button
            type="button"
            data-testid="preview-safe-zone-toggle"
            className={`nle-zoom-preset-btn ${showSafeZones ? "active" : ""}`}
            style={{ padding: "0 6px" }}
            onClick={() => setShowSafeZones((prev) => !prev)}
            aria-label="Toggle Safe Zones"
            title="Toggle 5% Action / 10% Title Safe Zones"
          >
            Safe
          </button>

          <button
            type="button"
            data-testid="preview-checkerboard-toggle"
            className={`nle-zoom-preset-btn ${showCheckerboard ? "active" : ""}`}
            style={{ padding: "0 6px" }}
            onClick={() => setShowCheckerboard((prev) => !prev)}
            title="Toggle Alpha Checkerboard"
          >
            Alpha
          </button>

          <select
            aria-label="Preview Zoom"
            data-testid="preview-zoom-select"
            className="nle-zoom-preset-select"
            style={{ padding: "0 6px" }}
            value={currentZoomSelectValue}
            onChange={handleZoomSelectChange}
          >
            {ZOOM_PRESET_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
            {isCustomNumericZoom && resolvedNumericZoom !== null && (
              <option value={CUSTOM_ZOOM_OPTION_VALUE}>
                {Math.round(resolvedNumericZoom * 100)}%
              </option>
            )}
          </select>
        </div>
      </div>

      {/* Stage */}
      <div
        ref={stageRef}
        className={[
          "nle-preview-stage",
          isHandMode ? "hand-pan" : "",
          isPanning ? "panning" : "",
        ]
          .filter(Boolean)
          .join(" ")}
        style={{
          cursor: isPanning ? "grabbing" : isHandMode ? "grab" : undefined,
        }}
        data-testid="preview-stage"
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerEnd}
        onPointerCancel={handleStagePointerEnd}
        onDoubleClick={resetPan}
      >
        <SequenceCanvas
          canvasRef={stageCanvasRef}
          width={seqWidth}
          height={seqHeight}
          aspectRatio={seqAspect}
          zoomMode={zoomMode}
          panX={pan.x}
          panY={pan.y}
          isPanning={isPanning}
          showSafeZones={showSafeZones}
          showCheckerboard={
            showCheckerboard ||
            (chromaSettings?.previewMode ?? aiSettings?.gsPreviewMode) === "extracted_alpha"
          }
        >
          <LayerCompositor
            sequence={activeSequence}
            allSequences={allSequences}
            playheadFrame={playheadFrame}
            isPlaying={isPlaying}
            speakerVideoRef={videoRef}
            chromaConfig={chromaSettings}
            subtitleStyle={styleSettings}
            subtitleFont={subtitleFont}
            apiBase={apiBase}
            backgrounds={backgrounds}
            aiSettings={aiSettings}
            bypassComposite={bypassComposite}
            mediaDimensionsCache={mediaDimensionsCache}
          />
        </SequenceCanvas>
      </div>

      {/* Transport + Export Controls */}
      <div className="nle-preview-controls">
        <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
          <button
            type="button"
            data-testid="preview-step-back-btn"
            className="nle-zoom-preset-btn"
            onClick={() => handleStepFrame(-1)}
            title="Step Back 1 Frame (ArrowLeft)"
          >
            -1f
          </button>

          <button
            type="button"
            data-testid="preview-play-btn"
            className={`nle-zoom-preset-btn ${isPlaying ? "active" : ""}`}
            onClick={handleTogglePlay}
            title="Play / Pause (Space)"
          >
            {isPlaying ? "Pause" : "Play"}
          </button>

          <button
            type="button"
            data-testid="preview-step-forward-btn"
            className="nle-zoom-preset-btn"
            onClick={() => handleStepFrame(1)}
            title="Step Forward 1 Frame (ArrowRight)"
          >
            +1f
          </button>

          <button
            type="button"
            data-testid="preview-loop-btn"
            className={`nle-zoom-preset-btn ${loopPlayback ? "active" : ""}`}
            onClick={() => setLoopPlayback((prev) => !prev)}
            title="Toggle Loop Playback"
          >
            Loop
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "5px",
              fontSize: "11px",
              color: "#94a3b8",
              cursor: "pointer",
            }}
            title="Opt-in debug fallback: uses browser MediaRecorder instead of backend FFmpeg export"
          >
            <input
              type="checkbox"
              data-testid="client-export-fallback-toggle"
              checked={clientExportFallbackEnabled}
              onChange={handleToggleFallbackCheckbox}
            />
            Client MediaRecorder Fallback (Debug)
          </label>

          {isRecordingFallback && (
            <button
              type="button"
              data-testid="preview-stop-fallback-export-btn"
              className="nle-zoom-preset-btn active"
              onClick={stopBuiltInMediaRecorderFallback}
            >
              Stop Recording
            </button>
          )}

          <button
            type="button"
            data-testid="preview-export-btn"
            className={`nle-zoom-preset-btn ${clientExportFallbackEnabled ? "" : "active"}`}
            onClick={handleExportClick}
          >
            {clientExportFallbackEnabled
              ? isRecordingFallback
                ? "Finish Fallback Capture"
                : "Export (Client Fallback)"
              : "Export MP4 (Backend)"}
          </button>

          {exportStatus && (
            <span
              data-testid="preview-export-status"
              style={{
                fontSize: "11px",
                color: "#cbd5e1",
                maxWidth: "240px",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
              title={exportStatus}
            >
              {exportStatus}
            </span>
          )}
        </div>
      </div>
    </div>
  );
};

export default PreviewMonitor;
