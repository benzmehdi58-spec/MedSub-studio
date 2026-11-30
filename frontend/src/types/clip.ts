import type {
  ClipEffect,
  ClipFitMode,
  ClipMediaType,
  ClipTransform,
  ClipboardPayload,
  KeyframeInterpolation,
  KeyframePoint,
  KeyframeProperty,
  KeyframeTrack,
  Sequence,
  TimelineClip,
  TimelineCommand,
  TimelineTrack,
  ToolMode,
  TrackKind,
  TrackType,
} from "./sequence";
import {
  useActiveTool,
  useClipboard,
  useClips,
  useSelectedClipIds,
  useSelectedClips,
  useSelectedTrackId,
  useTrack,
  useTracks,
} from "../store/timelineStore";

export type {
  ClipEffect,
  ClipFitMode,
  ClipMediaType,
  ClipTransform,
  ClipboardPayload,
  KeyframeInterpolation,
  KeyframePoint,
  KeyframeProperty,
  KeyframeTrack,
  Sequence,
  TimelineClip,
  TimelineCommand,
  TimelineTrack,
  ToolMode,
  TrackKind,
  TrackType,
};

export {
  useActiveTool,
  useClipboard,
  useClips,
  useSelectedClipIds,
  useSelectedClips,
  useSelectedTrackId,
  useTrack,
  useTracks,
};

export const MIN_CLIP_DURATION_FRAMES = 1 as const;
export const MAX_NESTED_SEQUENCE_DEPTH = 3 as const;

export type TrimMode = "START" | "END" | "ROLL" | "SLIP" | "SLIDE";

export interface GapSpan {
  trackId: string;
  startFrame: number;
  endFrame: number;
  durationFrames: number;
}

export interface NestedSequenceValidationResult {
  ok: boolean;
  reason?: string;
  depth?: number;
}

export type KeyframeBaseValues = Partial<Record<KeyframeProperty, number>>;
export type EvaluatedKeyframeValues = Record<KeyframeProperty, number>;

const DEFAULT_KEYFRAME_BASE_VALUES: EvaluatedKeyframeValues = {
  opacity: 1,
  volume: 1,
  scale: 1,
  pan_x: 0,
  pan_y: 0,
  rotation: 0,
};

let clipFactoryCounter = 0;

function nextFactoryClipId(): string {
  clipFactoryCounter += 1;
  return `clip_${clipFactoryCounter}`;
}

function cloneCueDataSafe(cueData: any): any {
  if (cueData === null || cueData === undefined) return cueData;
  if (typeof cueData !== "object") return cueData;
  if (Array.isArray(cueData)) {
    return cueData.map((item) => cloneCueDataSafe(item));
  }
  const cloned: Record<string, any> = {};
  for (const [key, val] of Object.entries(cueData)) {
    cloned[key] = cloneCueDataSafe(val);
  }
  return cloned;
}

export interface CreateTimelineClipInput extends Partial<TimelineClip> {
  trackId: string;
}

/**
 * Factory normalizing integer frame bounds (`endFrame >= startFrame + 1`)
 * and floating-point source media bounds in seconds.
 */
export function createTimelineClip(
  input: CreateTimelineClipInput,
  fps = 30,
): TimelineClip {
  const safeFps = Number.isFinite(fps) && fps > 0 ? Math.round(fps) : 30;

  const rawStart =
    typeof input.startFrame === "number" && Number.isFinite(input.startFrame)
      ? input.startFrame
      : 0;
  const startFrame = Math.max(0, Math.round(rawStart));

  const fallbackEnd = startFrame + safeFps;
  const rawEnd =
    typeof input.endFrame === "number" && Number.isFinite(input.endFrame)
      ? input.endFrame
      : fallbackEnd;
  const endFrame = Math.max(startFrame + MIN_CLIP_DURATION_FRAMES, Math.round(rawEnd));

  const timelineDurationSec = (endFrame - startFrame) / safeFps;
  const sourceIn =
    typeof input.sourceIn === "number" && Number.isFinite(input.sourceIn)
      ? Math.max(0, input.sourceIn)
      : 0;

  const rawSourceOut =
    typeof input.sourceOut === "number" && Number.isFinite(input.sourceOut)
      ? input.sourceOut
      : sourceIn + timelineDurationSec;
  const sourceOut = Math.max(sourceIn, rawSourceOut);

  const rawTotalDur =
    typeof input.totalDurationSeconds === "number" &&
    Number.isFinite(input.totalDurationSeconds)
      ? input.totalDurationSeconds
      : Math.max(sourceOut, sourceIn + timelineDurationSec);
  const totalDurationSeconds = Math.max(sourceOut, rawTotalDur);

  const clip: TimelineClip = {
    id: input.id && input.id.trim() ? input.id : nextFactoryClipId(),
    trackId: input.trackId,
    name: input.name ?? "Clip",
    startFrame,
    endFrame,
    sourceIn,
    sourceOut,
    totalDurationSeconds,
    enabled: input.enabled ?? true,
    mediaType: input.mediaType ?? "video",
  };

  if (input.linkGroupId !== undefined) clip.linkGroupId = input.linkGroupId;
  if (input.groupId !== undefined) clip.groupId = input.groupId;
  if (input.layer !== undefined) clip.layer = input.layer;
  if (input.assetUrl !== undefined) clip.assetUrl = input.assetUrl;
  if (input.assetPath !== undefined) clip.assetPath = input.assetPath;
  if (input.assetKey !== undefined) clip.assetKey = input.assetKey;
  if (input.themeId !== undefined) clip.themeId = input.themeId;
  if (input.nestedSequenceId !== undefined) {
    clip.nestedSequenceId = input.nestedSequenceId;
  }
  if (input.keyMode !== undefined) clip.keyMode = input.keyMode;
  if (input.matteCacheKey !== undefined) clip.matteCacheKey = input.matteCacheKey;
  if (input.matteUrl !== undefined) clip.matteUrl = input.matteUrl;
  if (input.matteStatus !== undefined) clip.matteStatus = input.matteStatus;
  if (input.matteProgress !== undefined) clip.matteProgress = input.matteProgress;
  if (input.matteJobId !== undefined) clip.matteJobId = input.matteJobId;
  if (input.matteError !== undefined) clip.matteError = input.matteError;
  if (input.aiEdgeRefine !== undefined) clip.aiEdgeRefine = input.aiEdgeRefine;
  if (input.aiFeather !== undefined) clip.aiFeather = input.aiFeather;
  if (input.transform !== undefined) {
    clip.transform = { ...input.transform };
  }
  if (input.visualAdjustments !== undefined) {
    clip.visualAdjustments = { ...input.visualAdjustments };
  }
  if (input.audioGain !== undefined) clip.audioGain = input.audioGain;
  if (input.fadeInFrames !== undefined) {
    clip.fadeInFrames = Math.max(0, Math.round(input.fadeInFrames));
  }
  if (input.fadeOutFrames !== undefined) {
    clip.fadeOutFrames = Math.max(0, Math.round(input.fadeOutFrames));
  }
  if (Array.isArray(input.keyframes)) {
    clip.keyframes = input.keyframes.map((track) => ({
      property: track.property,
      keyframes: track.keyframes
        .map((pt) => ({
          frame: Math.max(0, Math.round(pt.frame)),
          value: pt.value,
          interpolation: pt.interpolation,
        }))
        .sort((a, b) => a.frame - b.frame),
    }));
  }
  if (Array.isArray(input.effects)) {
    clip.effects = input.effects.map((ef) => ({
      ...ef,
      parameters: { ...ef.parameters },
    }));
  }
  if (input.cueData !== undefined) {
    clip.cueData = cloneCueDataSafe(input.cueData);
  }

  return clip;
}

function interpolatePair(
  prev: KeyframePoint,
  next: KeyframePoint,
  localFrame: number,
): number {
  if (localFrame <= prev.frame || next.frame <= prev.frame) {
    return prev.value;
  }
  if (localFrame >= next.frame) {
    return next.value;
  }

  const t = (localFrame - prev.frame) / (next.frame - prev.frame);
  const delta = next.value - prev.value;

  switch (prev.interpolation) {
    case "hold":
      return prev.value;
    case "ease_in":
      return prev.value + delta * (t * t);
    case "ease_out": {
      const inv = 1 - t;
      return prev.value + delta * (1 - inv * inv);
    }
    case "linear":
    default:
      return prev.value + delta * t;
  }
}

function evaluateSingleTrack(
  points: KeyframePoint[],
  localFrame: number,
): number | undefined {
  if (points.length === 0) return undefined;

  const sorted = [...points].sort((a, b) => a.frame - b.frame);
  if (localFrame <= sorted[0].frame) {
    return sorted[0].value;
  }
  const last = sorted[sorted.length - 1];
  if (localFrame >= last.frame) {
    return last.value;
  }

  for (let i = 0; i < sorted.length - 1; i += 1) {
    const curr = sorted[i];
    const next = sorted[i + 1];
    if (localFrame >= curr.frame && localFrame <= next.frame) {
      return interpolatePair(curr, next, localFrame);
    }
  }

  return last.value;
}

/**
 * Evaluates all keyframe tracks at clip-local `localFrame` (supporting linear,
 * ease_in, ease_out, hold), falling back to `baseValues` and property defaults.
 */
export function evaluateKeyframeTracks(
  keyframes: KeyframeTrack[] | undefined,
  localFrame: number,
  baseValues?: KeyframeBaseValues,
): EvaluatedKeyframeValues {
  const result: EvaluatedKeyframeValues = {
    ...DEFAULT_KEYFRAME_BASE_VALUES,
    ...(baseValues ?? {}),
  };

  if (!Array.isArray(keyframes) || keyframes.length === 0) {
    return result;
  }

  const safeFrame = Number.isFinite(localFrame) ? localFrame : 0;

  for (const track of keyframes) {
    if (!track || !Array.isArray(track.keyframes) || track.keyframes.length === 0) {
      continue;
    }
    const evaluated = evaluateSingleTrack(track.keyframes, safeFrame);
    if (evaluated !== undefined && Number.isFinite(evaluated)) {
      result[track.property] = evaluated;
    }
  }

  return result;
}

/**
 * Evaluates settled final keyframe values for export parity (§5.1, §9.2).
 * When no `atFrame` is provided, resolves each keyframed property to its
 * final settled keyframe value.
 */
export function evaluateSettledKeyframes(
  keyframes: KeyframeTrack[] | undefined,
  baseValues?: KeyframeBaseValues,
  atFrame?: number,
): EvaluatedKeyframeValues {
  if (atFrame !== undefined) {
    return evaluateKeyframeTracks(keyframes, atFrame, baseValues);
  }

  const result: EvaluatedKeyframeValues = {
    ...DEFAULT_KEYFRAME_BASE_VALUES,
    ...(baseValues ?? {}),
  };

  if (!Array.isArray(keyframes) || keyframes.length === 0) {
    return result;
  }

  for (const track of keyframes) {
    if (!track || !Array.isArray(track.keyframes) || track.keyframes.length === 0) {
      continue;
    }
    const sorted = [...track.keyframes].sort((a, b) => a.frame - b.frame);
    const settled = sorted[sorted.length - 1];
    if (settled && Number.isFinite(settled.value)) {
      result[track.property] = settled.value;
    }
  }

  return result;
}

function getNestedSequenceIds(seq: Sequence): string[] {
  const refs: string[] = [];
  for (const clip of seq.clips ?? []) {
    if (clip.mediaType === "nested_sequence" && clip.nestedSequenceId) {
      refs.push(clip.nestedSequenceId);
    }
  }
  return refs;
}

/**
 * Computes maximum ancestor nesting distance above `sequenceId` across all sequences.
 */
function computeMaxAncestorDepth(
  sequenceId: string,
  seqById: Map<string, Sequence>,
): number {
  const parentsByChild = new Map<string, string[]>();
  for (const seq of seqById.values()) {
    for (const childId of getNestedSequenceIds(seq)) {
      const list = parentsByChild.get(childId) ?? [];
      list.push(seq.id);
      parentsByChild.set(childId, list);
    }
  }

  const visiting = new Set<string>();
  const memo = new Map<string, number>();

  function maxUp(id: string): number {
    if (memo.has(id)) return memo.get(id)!;
    if (visiting.has(id)) return MAX_NESTED_SEQUENCE_DEPTH + 1;
    visiting.add(id);

    const parents = parentsByChild.get(id) ?? [];
    let best = 0;
    for (const parentId of parents) {
      best = Math.max(best, 1 + maxUp(parentId));
    }

    visiting.delete(id);
    memo.set(id, best);
    return best;
  }

  return maxUp(sequenceId);
}

/**
 * Inspects subtree starting at `targetNestedSeqId` for cycles back to `parentSeqId`,
 * internal cycles, and total downstream nested depth.
 */
function inspectTargetSubtree(
  targetNestedSeqId: string,
  parentSeqId: string,
  seqById: Map<string, Sequence>,
): { cycle: boolean; subtreeDepth: number } {
  const path = new Set<string>();

  function dfs(seqId: string): { cycle: boolean; depth: number } {
    if (seqId === parentSeqId || path.has(seqId)) {
      return { cycle: true, depth: 0 };
    }
    const seq = seqById.get(seqId);
    if (!seq) {
      return { cycle: false, depth: 0 };
    }

    path.add(seqId);
    let maxChildDepth = 0;
    for (const childId of getNestedSequenceIds(seq)) {
      const res = dfs(childId);
      if (res.cycle) {
        path.delete(seqId);
        return { cycle: true, depth: 0 };
      }
      maxChildDepth = Math.max(maxChildDepth, 1 + res.depth);
    }
    path.delete(seqId);
    return { cycle: false, depth: maxChildDepth };
  }

  const result = dfs(targetNestedSeqId);
  return { cycle: result.cycle, subtreeDepth: result.depth };
}

/**
 * Validates inserting `targetNestedSeqId` inside `parentSeqId`, enforcing
 * cycle prevention and `MAX_NESTED_SEQUENCE_DEPTH <= 3`.
 */
export function validateNestedSequenceReference(
  parentSeqId: string,
  targetNestedSeqId: string,
  sequences: Sequence[],
  currentDepth?: number,
): NestedSequenceValidationResult {
  if (!parentSeqId || !targetNestedSeqId) {
    return { ok: false, reason: "nested_sequence_invalid" };
  }

  if (parentSeqId === targetNestedSeqId) {
    return { ok: false, reason: "nested_sequence_cycle" };
  }

  const seqById = new Map(sequences.map((s) => [s.id, s]));
  if (!seqById.has(targetNestedSeqId)) {
    return { ok: false, reason: "nested_sequence_not_found" };
  }

  const subtree = inspectTargetSubtree(targetNestedSeqId, parentSeqId, seqById);
  if (subtree.cycle) {
    return { ok: false, reason: "nested_sequence_cycle" };
  }

  const inferredParentDepth = seqById.has(parentSeqId)
    ? computeMaxAncestorDepth(parentSeqId, seqById)
    : 0;
  const effectiveParentDepth = Math.max(
    inferredParentDepth,
    typeof currentDepth === "number" && Number.isFinite(currentDepth)
      ? Math.max(0, Math.round(currentDepth))
      : 0,
  );

  const resultingDepth = effectiveParentDepth + 1 + subtree.subtreeDepth;
  if (resultingDepth > MAX_NESTED_SEQUENCE_DEPTH) {
    return {
      ok: false,
      reason: "nested_sequence_max_depth",
      depth: resultingDepth,
    };
  }

  return { ok: true, depth: resultingDepth };
}
