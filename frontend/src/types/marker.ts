import type { TimelineMarker } from "./sequence";

export type { TimelineMarker } from "./sequence";

export const MARKER_COLOR_PRESETS = {
  green: "#22c55e",
  blue: "#3b82f6",
  orange: "#f97316",
  red: "#ef4444",
  purple: "#a855f7",
  yellow: "#eab308",
} as const;

export type MarkerColorName = keyof typeof MARKER_COLOR_PRESETS;

export const MARKER_COLOR_ORDER: readonly MarkerColorName[] = [
  "green",
  "blue",
  "orange",
  "red",
  "purple",
  "yellow",
] as const;

export interface CreateTimelineMarkerOptions {
  id?: string;
  name?: string;
  color?: string;
  colorName?: MarkerColorName;
  durationFrames?: number;
  comment?: string;
}

let markerSequenceCounter = 0;

function nextMarkerId(): string {
  markerSequenceCounter += 1;
  return `mrk_${Date.now().toString(36)}_${markerSequenceCounter}`;
}

/**
 * Creates a normalized `TimelineMarker` at integer `frame` with preset color support.
 */
export function createTimelineMarker(
  frame: number,
  options?: CreateTimelineMarkerOptions,
): TimelineMarker {
  const safeFrame = Number.isFinite(frame) ? Math.max(0, Math.round(frame)) : 0;
  const resolvedColor =
    options?.color ??
    (options?.colorName
      ? MARKER_COLOR_PRESETS[options.colorName]
      : MARKER_COLOR_PRESETS.green);

  const marker: TimelineMarker = {
    id: options?.id && options.id.trim() ? options.id : nextMarkerId(),
    frame: safeFrame,
    name: options?.name ?? `Marker @ ${safeFrame}`,
    color: resolvedColor,
  };

  if (
    typeof options?.durationFrames === "number" &&
    Number.isFinite(options.durationFrames) &&
    options.durationFrames > 0
  ) {
    marker.durationFrames = Math.max(1, Math.round(options.durationFrames));
  }
  if (options?.comment !== undefined) {
    marker.comment = options.comment;
  }

  return marker;
}

/**
 * Returns the nearest marker frame strictly after `frame`, or `null` if none exists.
 */
export function findNextMarkerFrame(
  markers: readonly TimelineMarker[],
  frame: number,
): number | null {
  if (!markers || markers.length === 0) return null;
  const current = Number.isFinite(frame) ? Math.round(frame) : 0;

  let best: number | null = null;
  for (const marker of markers) {
    const mFrame = Math.max(0, Math.round(marker.frame));
    if (mFrame > current && (best === null || mFrame < best)) {
      best = mFrame;
    }
  }
  return best;
}

/**
 * Returns the nearest marker frame strictly before `frame`, or `null` if none exists.
 */
export function findPrevMarkerFrame(
  markers: readonly TimelineMarker[],
  frame: number,
): number | null {
  if (!markers || markers.length === 0) return null;
  const current = Number.isFinite(frame) ? Math.round(frame) : 0;

  let best: number | null = null;
  for (const marker of markers) {
    const mFrame = Math.max(0, Math.round(marker.frame));
    if (mFrame < current && (best === null || mFrame > best)) {
      best = mFrame;
    }
  }
  return best;
}

/**
 * Cycles through `MARKER_COLOR_PRESETS` hex colors in canonical order.
 */
export function getNextMarkerColor(currentColor: string): string {
  const normalized = currentColor.trim().toLowerCase();
  const hexes = MARKER_COLOR_ORDER.map((name) => MARKER_COLOR_PRESETS[name]);
  const idx = hexes.findIndex((hex) => hex.toLowerCase() === normalized);
  if (idx < 0) return hexes[0];
  return hexes[(idx + 1) % hexes.length];
}
