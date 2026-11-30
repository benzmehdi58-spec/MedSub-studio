/**
 * Frame-accurate SMPTE non-drop-frame timecode math (`HH:MM:SS:FF`)
 * and shared timeline pixel-to-frame coordinate helpers.
 */

export const BASE_PIXELS_PER_SECOND = 90;

/**
 * Shared Pixel-Frame Coordinate Standard matching TimelinePanel / TrackRow.
 */
export function getPixelsPerFrame(timelineZoom: number, fps: number): number {
  const safeZoom = Number.isFinite(timelineZoom) ? timelineZoom : 1;
  const safeFps = Number.isFinite(fps) ? Math.max(1, fps) : 30;
  return Math.max(0.05, (BASE_PIXELS_PER_SECOND * safeZoom) / safeFps);
}

/**
 * Clamps a frame index cleanly within `[min, max]` and rounds to an integer frame.
 */
export function clampFrame(
  frame: number,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
): number {
  const safeMin = Number.isFinite(min) ? Math.round(min) : 0;
  const safeMax = Number.isFinite(max)
    ? Math.max(safeMin, Math.round(max))
    : Number.MAX_SAFE_INTEGER;
  if (!Number.isFinite(frame)) return safeMin;
  return Math.max(safeMin, Math.min(safeMax, Math.round(frame)));
}

/**
 * Converts an integer frame count to `"HH:MM:SS:FF"` (`"00:00:00:00"` minimum).
 */
export function framesToTimecode(frame: number, fps = 30): string {
  const safeFps =
    Number.isFinite(fps) && fps >= 1 ? Math.max(1, Math.round(fps)) : 30;
  const safeFrame = Number.isFinite(frame)
    ? Math.max(0, Math.floor(frame))
    : 0;

  const totalSeconds = Math.floor(safeFrame / safeFps);
  const ff = safeFrame % safeFps;
  const ss = totalSeconds % 60;
  const mm = Math.floor(totalSeconds / 60) % 60;
  const hh = Math.floor(totalSeconds / 3600);

  const pad2 = (value: number): string => String(value).padStart(2, "0");
  return `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}:${pad2(ff)}`;
}

/**
 * Parses `"HH:MM:SS:FF"`, `"MM:SS:FF"`, `"SS:FF"`, or a raw integer frame string
 * into an integer frame index, returning `null` for malformed or out-of-range input.
 */
export function timecodeToFrames(tc: string, fps = 30): number | null {
  if (typeof tc !== "string") return null;
  const raw = tc.trim();
  if (!raw) return null;

  const safeFps =
    Number.isFinite(fps) && fps >= 1 ? Math.max(1, Math.round(fps)) : 30;

  if (/^\d+$/.test(raw)) {
    const parsedFrames = Number.parseInt(raw, 10);
    return Number.isSafeInteger(parsedFrames) ? parsedFrames : null;
  }

  const parts = raw.split(":");
  if (parts.length < 2 || parts.length > 4) {
    return null;
  }

  const numbers: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const val = Number.parseInt(part, 10);
    if (!Number.isSafeInteger(val) || val < 0) return null;
    numbers.push(val);
  }

  let hh = 0;
  let mm = 0;
  let ss = 0;
  let ff = 0;

  if (numbers.length === 4) {
    [hh, mm, ss, ff] = numbers;
    if (mm >= 60 || ss >= 60 || ff >= safeFps) return null;
  } else if (numbers.length === 3) {
    [mm, ss, ff] = numbers;
    if (ss >= 60 || ff >= safeFps) return null;
  } else {
    [ss, ff] = numbers;
    if (ff >= safeFps) return null;
  }

  const totalSeconds = hh * 3600 + mm * 60 + ss;
  const frames = totalSeconds * safeFps + ff;
  return Number.isSafeInteger(frames) ? frames : null;
}

/**
 * Converts a frame index into floating-point seconds at `fps`.
 */
export function framesToSeconds(frame: number, fps = 30): number {
  const safeFps =
    Number.isFinite(fps) && fps >= 1 ? Math.max(1, Math.round(fps)) : 30;
  const safeFrame = Number.isFinite(frame) ? Math.max(0, frame) : 0;
  return safeFrame / safeFps;
}

/**
 * Converts seconds into a non-negative integer frame index at `fps`.
 */
export function secondsToFrames(seconds: number, fps = 30): number {
  const safeFps =
    Number.isFinite(fps) && fps >= 1 ? Math.max(1, Math.round(fps)) : 30;
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return Math.max(0, Math.round(seconds * safeFps));
}
