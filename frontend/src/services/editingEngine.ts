import { useHistoryStore } from "../store/historyStore";
import { useNavigationStore } from "../store/navigationStore";
import { useSequenceStore } from "../store/sequenceStore";
import { useTimelineStore } from "../store/timelineStore";
import {
  MAX_NESTED_SEQUENCE_DEPTH,
  MIN_CLIP_DURATION_FRAMES,
  createTimelineClip,
  validateNestedSequenceReference,
  type ClipEffect,
  type ClipMediaType,
  type GapSpan,
  type KeyframePoint,
  type KeyframeProperty,
  type KeyframeTrack,
  type TimelineClip,
  type TimelineCommand,
  type TimelineTrack,
  type TrackType,
} from "../types/clip";
import {
  cloneTimelineClip,
  computeCloseGap,
  computeInsertRippleMulti,
  computeRippleDeleteDetailed,
  detectTrackGaps,
} from "../utils/rippleEdit";

export interface EditOperationResult {
  ok: boolean;
  reason?: string;
  affectedClipIds?: string[];
  createdClipIds?: string[];
}

export interface MoveClipsOptions {
  altKey?: boolean;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  skipHistory?: boolean;
}

export interface TrimClipOptions {
  ripple?: boolean;
  skipHistory?: boolean;
  altKey?: boolean;
}

export interface EditBehaviorOptions {
  skipHistory?: boolean;
  altKey?: boolean;
}

let engineIdCounter = 0;

function generateUniqueId(prefix: string, existingIds?: Set<string>): string {
  let candidate = "";
  do {
    engineIdCounter += 1;
    candidate = `${prefix}_${engineIdCounter}`;
  } while (existingIds?.has(candidate));
  existingIds?.add(candidate);
  return candidate;
}

function cloneClips(clips: TimelineClip[]): TimelineClip[] {
  return clips.map(cloneTimelineClip);
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (typeof a !== "object") return false;

  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }

  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA).filter((k) => objA[k] !== undefined);
  const keysB = Object.keys(objB).filter((k) => objB[k] !== undefined);
  if (keysA.length !== keysB.length) return false;

  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(objB, key)) return false;
    if (!deepEqual(objA[key], objB[key])) return false;
  }
  return true;
}

function computeMaxEndFrame(clips: TimelineClip[]): number {
  let maxEnd = 0;
  for (const clip of clips) {
    if (clip.endFrame > maxEnd) maxEnd = clip.endFrame;
  }
  return maxEnd;
}

function applyClipsToStores(
  sequenceId: string,
  clips: TimelineClip[],
  totalDurationFrames: number,
): void {
  const nextClips = cloneClips(clips);
  const seqStore = useSequenceStore.getState();

  if (seqStore.activeSequenceId === sequenceId) {
    useTimelineStore.getState().setClips(nextClips);
  } else {
    useSequenceStore.setState((curr) => ({
      sequences: curr.sequences.map((seq) =>
        seq.id === sequenceId ? { ...seq, clips: nextClips } : seq,
      ),
    }));
  }

  if (seqStore.sequences.some((s) => s.id === sequenceId)) {
    seqStore.updateSequenceConfig(sequenceId, { totalDurationFrames });
  }
}

/**
 * Base invertible TimelineCommand storing pre/post clip snapshots.
 * Ensures 100% bit-for-bit reversibility without patch drift or reference aliasing.
 */
export class ClipsMutationCommand implements TimelineCommand {
  readonly description: string;
  readonly sequenceId: string;
  protected readonly beforeClips: TimelineClip[];
  protected readonly afterClips: TimelineClip[];
  protected readonly beforeTotalDurationFrames: number;
  protected readonly afterTotalDurationFrames: number;

  constructor(
    sequenceId: string,
    description: string,
    beforeClips: TimelineClip[],
    afterClips: TimelineClip[],
    beforeTotalDurationFrames?: number,
    afterTotalDurationFrames?: number,
  ) {
    this.sequenceId = sequenceId;
    this.description = description;
    this.beforeClips = cloneClips(beforeClips);
    this.afterClips = cloneClips(afterClips);

    const seq = useSequenceStore
      .getState()
      .sequences.find((s) => s.id === sequenceId);
    this.beforeTotalDurationFrames =
      beforeTotalDurationFrames ?? seq?.config.totalDurationFrames ?? 0;
    this.afterTotalDurationFrames =
      afterTotalDurationFrames ?? computeMaxEndFrame(this.afterClips);
  }

  execute(): void {
    applyClipsToStores(
      this.sequenceId,
      this.afterClips,
      this.afterTotalDurationFrames,
    );
  }

  undo(): void {
    applyClipsToStores(
      this.sequenceId,
      this.beforeClips,
      this.beforeTotalDurationFrames,
    );
  }
}

export class SplitClipsCommand extends ClipsMutationCommand {}
export class RippleDeleteCommand extends ClipsMutationCommand {}
export class DeleteClipsCommand extends ClipsMutationCommand {}
export class MoveClipsCommand extends ClipsMutationCommand {}
export class TrimClipCommand extends ClipsMutationCommand {}
export class RollEditCommand extends ClipsMutationCommand {}
export class SlipEditCommand extends ClipsMutationCommand {}
export class SlideEditCommand extends ClipsMutationCommand {}
export class DragTransactionCommand extends ClipsMutationCommand {}
export class LinkClipsCommand extends ClipsMutationCommand {}
export class GroupClipsCommand extends ClipsMutationCommand {}
export class PasteClipsCommand extends ClipsMutationCommand {}
export class InsertClipsCommand extends ClipsMutationCommand {}
export class OverwriteClipsCommand extends ClipsMutationCommand {}
export class CloseGapCommand extends ClipsMutationCommand {}
export class ClipPropertyCommand extends ClipsMutationCommand {}

interface ActiveContext {
  sequenceId: string;
  fps: number;
  tracks: TimelineTrack[];
  clips: TimelineClip[];
  selectedClipIds: string[];
  trackMap: Map<string, TimelineTrack>;
  clipMap: Map<string, TimelineClip>;
}

function getActiveContext(): ActiveContext {
  const seqState = useSequenceStore.getState();
  const tlState = useTimelineStore.getState();
  const sequenceId = seqState.activeSequenceId || "seq_default";
  const activeSeq = seqState.sequences.find((s) => s.id === sequenceId);
  const fps = Math.max(1, Math.round(activeSeq?.config.fps || 30));

  return {
    sequenceId,
    fps,
    tracks: tlState.tracks,
    clips: tlState.clips,
    selectedClipIds: tlState.selectedClipIds,
    trackMap: new Map(tlState.tracks.map((t) => [t.id, t])),
    clipMap: new Map(tlState.clips.map((c) => [c.id, c])),
  };
}

function commitClipsMutation(
  CommandClass: typeof ClipsMutationCommand,
  ctx: ActiveContext,
  description: string,
  nextClips: TimelineClip[],
  options?: {
    skipHistory?: boolean;
    pruneSelection?: boolean;
  },
): void {
  const clonedNext = cloneClips(nextClips);

  if (options?.skipHistory) {
    useTimelineStore.getState().setClips(clonedNext);
  } else {
    const cmd = new CommandClass(
      ctx.sequenceId,
      description,
      ctx.clips,
      clonedNext,
    );
    useHistoryStore.getState().commitCommand(cmd);
  }

  if (options?.pruneSelection) {
    const validIds = new Set(clonedNext.map((c) => c.id));
    const currentSel = useTimelineStore.getState().selectedClipIds;
    const pruned = currentSel.filter((id) => validIds.has(id));
    if (pruned.length !== currentSel.length) {
      useTimelineStore.getState().selectClips(pruned);
    }
  }
}

function validateDirectClipsUnlocked(
  clipIds: string[],
  ctx: ActiveContext,
): { ok: true; directClips: TimelineClip[] } | { ok: false; reason: string } {
  const directClips: TimelineClip[] = [];
  const seen = new Set<string>();

  for (const id of clipIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const clip = ctx.clipMap.get(id);
    if (!clip) {
      return { ok: false, reason: "clip_not_found" };
    }
    if (ctx.trackMap.get(clip.trackId)?.locked) {
      return { ok: false, reason: "track_locked" };
    }
    directClips.push(clip);
  }

  return { ok: true, directClips };
}

/**
 * Expands `seedIds` transitively across `linkGroupId` and `groupId` to unlocked peers
 * unless `altKey === true` (temporary unlink override per §6.1).
 */
function expandUnlockedPeers(
  seedIds: string[],
  ctx: ActiveContext,
  altKey?: boolean,
): TimelineClip[] {
  if (altKey) {
    return seedIds
      .map((id) => ctx.clipMap.get(id))
      .filter(
        (c): c is TimelineClip =>
          Boolean(c) && !ctx.trackMap.get(c!.trackId)?.locked,
      );
  }

  const includedIds = new Set<string>(seedIds);
  const queue = [...seedIds];

  while (queue.length > 0) {
    const currId = queue.shift()!;
    const curr = ctx.clipMap.get(currId);
    if (!curr) continue;

    for (const candidate of ctx.clips) {
      if (includedIds.has(candidate.id)) continue;
      if (ctx.trackMap.get(candidate.trackId)?.locked) continue;

      const sameLink =
        Boolean(curr.linkGroupId) &&
        candidate.linkGroupId === curr.linkGroupId;
      const sameGroup =
        Boolean(curr.groupId) && candidate.groupId === curr.groupId;

      if (sameLink || sameGroup) {
        includedIds.add(candidate.id);
        queue.push(candidate.id);
      }
    }
  }

  return ctx.clips.filter((c) => includedIds.has(c.id));
}

function splitCueDataAtTime(
  cueData: any,
  splitTimeSec: number,
  leftRatio: number,
): { leftCue: any; rightCue: any } {
  if (!cueData || typeof cueData !== "object") {
    return { leftCue: cueData, rightCue: cueData };
  }

  const leftCue = cloneTimelineClip({ cueData } as TimelineClip).cueData;
  const rightCue = cloneTimelineClip({ cueData } as TimelineClip).cueData;

  if (typeof leftCue.start === "number") {
    leftCue.end = splitTimeSec;
  }
  if (typeof rightCue.end === "number") {
    rightCue.start = splitTimeSec;
  }

  if (Array.isArray(cueData.words) && cueData.words.length > 0) {
    const leftWords: any[] = [];
    const rightWords: any[] = [];

    for (const rawWord of cueData.words) {
      const wStart =
        typeof rawWord.start === "number" ? rawWord.start : splitTimeSec;
      const wEnd = typeof rawWord.end === "number" ? rawWord.end : wStart;
      const mid = (wStart + wEnd) / 2;

      if (mid < splitTimeSec || (wEnd <= splitTimeSec && wStart < splitTimeSec)) {
        leftWords.push({
          ...rawWord,
          end: Math.min(wEnd, splitTimeSec),
        });
      } else {
        rightWords.push({
          ...rawWord,
          start: Math.max(wStart, splitTimeSec),
        });
      }
    }

    leftCue.words = leftWords;
    rightCue.words = rightWords;

    const joinWords = (words: any[]) =>
      words
        .map((w) => String(w.word ?? w.text ?? "").trim())
        .filter(Boolean)
        .join(" ");

    if (typeof cueData.text === "string") {
      leftCue.text = joinWords(leftWords);
      rightCue.text = joinWords(rightWords);
    }
  } else if (typeof cueData.text === "string") {
    const tokens = cueData.text.trim().split(/\s+/).filter(Boolean);
    if (tokens.length > 1) {
      const splitIdx = Math.max(
        1,
        Math.min(tokens.length - 1, Math.round(tokens.length * leftRatio)),
      );
      leftCue.text = tokens.slice(0, splitIdx).join(" ");
      rightCue.text = tokens.slice(splitIdx).join(" ");
    } else {
      leftCue.text = cueData.text;
      rightCue.text = "";
    }
  }

  return { leftCue, rightCue };
}

function evaluateLocalKeyframeScalar(
  track: KeyframeTrack,
  localFrame: number,
): number {
  const sorted = [...track.keyframes].sort((a, b) => a.frame - b.frame);
  if (sorted.length === 0) return 0;
  if (localFrame <= sorted[0].frame) return sorted[0].value;
  const last = sorted[sorted.length - 1];
  if (localFrame >= last.frame) return last.value;

  for (let i = 0; i < sorted.length - 1; i += 1) {
    const prev = sorted[i];
    const next = sorted[i + 1];
    if (localFrame >= prev.frame && localFrame <= next.frame) {
      if (next.frame <= prev.frame || prev.interpolation === "hold") {
        return prev.value;
      }
      const t = (localFrame - prev.frame) / (next.frame - prev.frame);
      const delta = next.value - prev.value;
      if (prev.interpolation === "ease_in") {
        return prev.value + delta * t * t;
      }
      if (prev.interpolation === "ease_out") {
        const inv = 1 - t;
        return prev.value + delta * (1 - inv * inv);
      }
      return prev.value + delta * t;
    }
  }
  return last.value;
}

function splitKeyframesAtLocalFrame(
  keyframes: KeyframeTrack[] | undefined,
  frameDelta: number,
): { leftKeyframes?: KeyframeTrack[]; rightKeyframes?: KeyframeTrack[] } {
  if (!keyframes || keyframes.length === 0) {
    return { leftKeyframes: undefined, rightKeyframes: undefined };
  }

  const leftKeyframes: KeyframeTrack[] = [];
  const rightKeyframes: KeyframeTrack[] = [];

  for (const track of keyframes) {
    const sorted = [...track.keyframes].sort((a, b) => a.frame - b.frame);
    const leftPts = sorted
      .filter((pt) => pt.frame <= frameDelta)
      .map((pt) => ({ ...pt }));
    const rightPts = sorted
      .filter((pt) => pt.frame >= frameDelta)
      .map((pt) => ({ ...pt, frame: pt.frame - frameDelta }));

    const hasBefore = sorted.some((pt) => pt.frame < frameDelta);
    const hasAfter = sorted.some((pt) => pt.frame > frameDelta);
    const hasExact = sorted.some((pt) => pt.frame === frameDelta);

    if (hasBefore && hasAfter && !hasExact) {
      const boundaryVal = evaluateLocalKeyframeScalar(track, frameDelta);
      leftPts.push({ frame: frameDelta, value: boundaryVal, interpolation: "linear" });
      rightPts.unshift({ frame: 0, value: boundaryVal, interpolation: "linear" });
    }

    if (leftPts.length > 0) {
      leftKeyframes.push({ property: track.property, keyframes: leftPts });
    }
    if (rightPts.length > 0) {
      rightKeyframes.push({ property: track.property, keyframes: rightPts });
    }
  }

  return {
    leftKeyframes: leftKeyframes.length > 0 ? leftKeyframes : undefined,
    rightKeyframes: rightKeyframes.length > 0 ? rightKeyframes : undefined,
  };
}

function splitSingleClip(
  clip: TimelineClip,
  splitFrame: number,
  fps: number,
  existingIds: Set<string>,
  rightLinkIdMap: Map<string, string>,
  rightGroupIdMap: Map<string, string>,
): { left: TimelineClip; right: TimelineClip } {
  const frameDelta = splitFrame - clip.startFrame;
  const totalFrames = clip.endFrame - clip.startFrame;
  const rawSplitSource = clip.sourceIn + frameDelta / fps;
  const splitSource =
    clip.sourceOut > clip.sourceIn
      ? Math.min(clip.sourceOut, rawSplitSource)
      : rawSplitSource;

  const left = cloneTimelineClip(clip);
  const right = cloneTimelineClip(clip);

  right.id = generateUniqueId(`${clip.id}_split`, existingIds);

  left.endFrame = splitFrame;
  left.sourceOut = splitSource;

  right.startFrame = splitFrame;
  right.sourceIn = splitSource;

  if (left.fadeInFrames !== undefined) {
    left.fadeInFrames = Math.min(left.fadeInFrames, frameDelta);
  }
  left.fadeOutFrames = 0;
  right.fadeInFrames = 0;
  if (right.fadeOutFrames !== undefined) {
    right.fadeOutFrames = Math.min(
      right.fadeOutFrames,
      clip.endFrame - splitFrame,
    );
  }

  if (clip.keyframes && clip.keyframes.length > 0) {
    const { leftKeyframes, rightKeyframes } = splitKeyframesAtLocalFrame(
      clip.keyframes,
      frameDelta,
    );
    left.keyframes = leftKeyframes;
    right.keyframes = rightKeyframes;
  }

  if (clip.linkGroupId) {
    let mappedLink = rightLinkIdMap.get(clip.linkGroupId);
    if (!mappedLink) {
      mappedLink = generateUniqueId("lg");
      rightLinkIdMap.set(clip.linkGroupId, mappedLink);
    }
    right.linkGroupId = mappedLink;
  }

  if (clip.groupId) {
    let mappedGroup = rightGroupIdMap.get(clip.groupId);
    if (!mappedGroup) {
      mappedGroup = generateUniqueId("grp");
      rightGroupIdMap.set(clip.groupId, mappedGroup);
    }
    right.groupId = mappedGroup;
  }

  if (clip.cueData !== undefined) {
    const splitTimeSec = splitFrame / fps;
    const ratio = totalFrames > 0 ? frameDelta / totalFrames : 0.5;
    const { leftCue, rightCue } = splitCueDataAtTime(
      clip.cueData,
      splitTimeSec,
      ratio,
    );
    left.cueData = leftCue;
    right.cueData = rightCue;
    if (typeof leftCue?.text === "string" && leftCue.text.length > 0) {
      left.name = leftCue.text.slice(0, 40);
    }
    if (typeof rightCue?.text === "string" && rightCue.text.length > 0) {
      right.name = rightCue.text.slice(0, 40);
    }
  }

  return { left, right };
}

function getClipTrimBounds(
  clip: TimelineClip,
  fps: number,
): {
  minStart: number;
  maxStart: number;
  minEnd: number;
  maxEnd: number;
} {
  const maxLeftExtend = Math.floor(Math.max(0, clip.sourceIn) * fps + 1e-6);
  const minStart = Math.max(0, clip.startFrame - maxLeftExtend);
  const maxStart = clip.endFrame - MIN_CLIP_DURATION_FRAMES;

  const minEnd = clip.startFrame + MIN_CLIP_DURATION_FRAMES;
  let maxEnd = Number.POSITIVE_INFINITY;
  if (
    typeof clip.totalDurationSeconds === "number" &&
    Number.isFinite(clip.totalDurationSeconds) &&
    clip.totalDurationSeconds > 0
  ) {
    const availSec = Math.max(0, clip.totalDurationSeconds - clip.sourceIn);
    const maxDurFrames = Math.max(
      MIN_CLIP_DURATION_FRAMES,
      Math.floor(availSec * fps + 1e-6),
    );
    maxEnd = clip.startFrame + maxDurFrames;
  }

  return { minStart, maxStart, minEnd, maxEnd };
}

function inferTrackTypeFromMediaType(mediaType: ClipMediaType): TrackType {
  if (mediaType === "audio") return "audio";
  if (mediaType === "subtitle") return "subtitle";
  return "video";
}

function resolveDestinationTrackId(
  srcClip: TimelineClip,
  explicitTargetTrackId: string | undefined,
  anchorSrcTrackId: string | undefined,
  ctx: ActiveContext,
): { ok: true; trackId: string } | { ok: false; reason: string } {
  const srcTrack = ctx.trackMap.get(srcClip.trackId);
  const neededType: TrackType =
    srcTrack?.type ?? inferTrackTypeFromMediaType(srcClip.mediaType);

  if (explicitTargetTrackId !== undefined) {
    const explicitTrack = ctx.trackMap.get(explicitTargetTrackId);
    if (!explicitTrack) {
      return { ok: false, reason: "track_not_found" };
    }
    if (explicitTrack.locked) {
      return { ok: false, reason: "track_locked" };
    }
    if (
      srcClip.trackId === anchorSrcTrackId ||
      explicitTrack.type === neededType
    ) {
      if (explicitTrack.type !== neededType) {
        return { ok: false, reason: "incompatible_track_type" };
      }
      return { ok: true, trackId: explicitTrack.id };
    }
  }

  const targetedSameType = ctx.tracks.filter(
    (t) => t.targeted && !t.locked && t.type === neededType,
  );
  if (targetedSameType.length > 0) {
    if (srcTrack) {
      const sameOrigTargeted = targetedSameType.find(
        (t) => t.id === srcTrack.id,
      );
      if (sameOrigTargeted) return { ok: true, trackId: sameOrigTargeted.id };
      const sameKindTargeted = targetedSameType.find(
        (t) => t.kind === srcTrack.kind,
      );
      if (sameKindTargeted) return { ok: true, trackId: sameKindTargeted.id };
    }
    return { ok: true, trackId: targetedSameType[0].id };
  }

  if (srcTrack) {
    if (srcTrack.locked) {
      const fallbackUnlocked = ctx.tracks.find(
        (t) => !t.locked && t.type === neededType && t.kind === srcTrack.kind,
      );
      if (fallbackUnlocked) return { ok: true, trackId: fallbackUnlocked.id };
    } else {
      return { ok: true, trackId: srcTrack.id };
    }
  }

  const firstUnlockedSameType = ctx.tracks.find(
    (t) => !t.locked && t.type === neededType,
  );
  if (firstUnlockedSameType) {
    return { ok: true, trackId: firstUnlockedSameType.id };
  }

  return { ok: false, reason: "track_locked" };
}

function carveOverwriteSpanOnClips(
  clips: TimelineClip[],
  trackId: string,
  spanStart: number,
  spanEnd: number,
  fps: number,
  existingIds: Set<string>,
): TimelineClip[] {
  const result: TimelineClip[] = [];

  for (const clip of clips) {
    if (
      clip.trackId !== trackId ||
      clip.endFrame <= spanStart ||
      clip.startFrame >= spanEnd
    ) {
      result.push(clip);
      continue;
    }

    if (clip.startFrame >= spanStart && clip.endFrame <= spanEnd) {
      continue;
    }

    if (clip.startFrame < spanStart && clip.endFrame > spanEnd) {
      const left = cloneTimelineClip(clip);
      const right = cloneTimelineClip(clip);
      right.id = generateUniqueId(`${clip.id}_ow`, existingIds);

      const leftFrames = spanStart - clip.startFrame;
      left.endFrame = spanStart;
      left.sourceOut = Math.min(
        clip.sourceOut,
        clip.sourceIn + leftFrames / fps,
      );

      const rightShiftFrames = spanEnd - clip.startFrame;
      right.startFrame = spanEnd;
      right.sourceIn = Math.min(
        clip.sourceOut,
        clip.sourceIn + rightShiftFrames / fps,
      );

      result.push(left, right);
      continue;
    }

    if (clip.startFrame < spanStart) {
      const trimmed = cloneTimelineClip(clip);
      const keptFrames = spanStart - clip.startFrame;
      trimmed.endFrame = spanStart;
      trimmed.sourceOut = Math.min(
        clip.sourceOut,
        clip.sourceIn + keptFrames / fps,
      );
      result.push(trimmed);
      continue;
    }

    const trimmedRight = cloneTimelineClip(clip);
    const trimmedHeadFrames = spanEnd - clip.startFrame;
    trimmedRight.startFrame = spanEnd;
    trimmedRight.sourceIn = Math.min(
      clip.sourceOut,
      clip.sourceIn + trimmedHeadFrames / fps,
    );
    result.push(trimmedRight);
  }

  return result;
}

function cloneBatchWithFreshIds(
  sourceClips: TimelineClip[],
  existingIds: Set<string>,
): TimelineClip[] {
  const linkRemap = new Map<string, string>();
  const groupRemap = new Map<string, string>();

  return sourceClips.map((src) => {
    const cloned = cloneTimelineClip(src);
    cloned.id = generateUniqueId("clip", existingIds);
    if (cloned.linkGroupId) {
      let nextLink = linkRemap.get(cloned.linkGroupId);
      if (!nextLink) {
        nextLink = generateUniqueId("lg");
        linkRemap.set(cloned.linkGroupId, nextLink);
      }
      cloned.linkGroupId = nextLink;
    }
    if (cloned.groupId) {
      let nextGroup = groupRemap.get(cloned.groupId);
      if (!nextGroup) {
        nextGroup = generateUniqueId("grp");
        groupRemap.set(cloned.groupId, nextGroup);
      }
      cloned.groupId = nextGroup;
    }
    return cloned;
  });
}

// --------------------------------------------------------------------------- //
// Exported Editing Engine Operations
// --------------------------------------------------------------------------- //

/**
 * Universal Razor (`C`): splits all clips crossing `frame` on `trackIds` (or all
 * `targeted` unlocked tracks when `trackIds` is omitted).
 */
export function splitClipsAtFrame(
  frame: number,
  trackIds?: string[],
): EditOperationResult {
  if (!Number.isFinite(frame) || frame < 0) {
    return { ok: false, reason: "invalid_frame" };
  }
  const splitFrame = Math.round(frame);
  const ctx = getActiveContext();

  const allowedTrackIds = new Set<string>(
    trackIds !== undefined
      ? trackIds
      : ctx.tracks.filter((t) => t.targeted).map((t) => t.id),
  );

  if (allowedTrackIds.size === 0) {
    return { ok: false, reason: "no_targeted_tracks" };
  }

  const crossing = ctx.clips.filter(
    (c) =>
      allowedTrackIds.has(c.trackId) &&
      c.startFrame < splitFrame &&
      splitFrame < c.endFrame,
  );

  if (crossing.length === 0) {
    const allSpecifiedLocked = Array.from(allowedTrackIds).every(
      (id) => ctx.trackMap.get(id)?.locked,
    );
    if (trackIds !== undefined && trackIds.length > 0 && allSpecifiedLocked) {
      return { ok: false, reason: "track_locked" };
    }
    return { ok: false, reason: "no_clip_at_frame" };
  }

  const unlockedCrossing = crossing.filter(
    (c) => !ctx.trackMap.get(c.trackId)?.locked,
  );
  if (unlockedCrossing.length === 0) {
    return { ok: false, reason: "track_locked" };
  }

  const splitTargetIds = new Set(unlockedCrossing.map((c) => c.id));
  const existingIds = new Set(ctx.clips.map((c) => c.id));
  const rightLinkIdMap = new Map<string, string>();
  const rightGroupIdMap = new Map<string, string>();
  const nextClips: TimelineClip[] = [];
  const createdClipIds: string[] = [];
  const affectedClipIds: string[] = [];

  for (const clip of ctx.clips) {
    if (!splitTargetIds.has(clip.id)) {
      nextClips.push(cloneTimelineClip(clip));
      continue;
    }

    const { left, right } = splitSingleClip(
      clip,
      splitFrame,
      ctx.fps,
      existingIds,
      rightLinkIdMap,
      rightGroupIdMap,
    );
    nextClips.push(left, right);
    affectedClipIds.push(left.id);
    createdClipIds.push(right.id);
  }

  commitClipsMutation(
    SplitClipsCommand,
    ctx,
    `Split Clips at Frame ${splitFrame}`,
    nextClips,
  );

  return { ok: true, affectedClipIds, createdClipIds };
}

/**
 * Splits a specific clip (and its unlocked linked/grouped peers crossing `frame`)
 * for Razor tool clicks directly on a clip.
 */
export function splitClipAtFrame(
  clipId: string,
  frame: number,
  options?: { altKey?: boolean },
): EditOperationResult {
  if (!Number.isFinite(frame) || frame < 0) {
    return { ok: false, reason: "invalid_frame" };
  }
  const splitFrame = Math.round(frame);
  const ctx = getActiveContext();
  const target = ctx.clipMap.get(clipId);
  if (!target) {
    return { ok: false, reason: "clip_not_found" };
  }
  if (ctx.trackMap.get(target.trackId)?.locked) {
    return { ok: false, reason: "track_locked" };
  }
  if (splitFrame <= target.startFrame || splitFrame >= target.endFrame) {
    return { ok: false, reason: "split_at_clip_edge" };
  }

  const peers = expandUnlockedPeers([clipId], ctx, options?.altKey).filter(
    (c) => c.startFrame < splitFrame && splitFrame < c.endFrame,
  );
  const splitSet = new Set(peers.map((c) => c.id));
  const existingIds = new Set(ctx.clips.map((c) => c.id));
  const rightLinkIdMap = new Map<string, string>();
  const rightGroupIdMap = new Map<string, string>();
  const nextClips: TimelineClip[] = [];
  const createdClipIds: string[] = [];
  const affectedClipIds: string[] = [];

  for (const clip of ctx.clips) {
    if (!splitSet.has(clip.id)) {
      nextClips.push(cloneTimelineClip(clip));
      continue;
    }
    const { left, right } = splitSingleClip(
      clip,
      splitFrame,
      ctx.fps,
      existingIds,
      rightLinkIdMap,
      rightGroupIdMap,
    );
    nextClips.push(left, right);
    affectedClipIds.push(left.id);
    createdClipIds.push(right.id);
  }

  commitClipsMutation(
    SplitClipsCommand,
    ctx,
    `Razor Split ${target.name}`,
    nextClips,
  );

  return { ok: true, affectedClipIds, createdClipIds };
}

/**
 * Sync-locked Ripple Delete (`Shift+Del`).
 */
export function rippleDeleteClips(
  clipIds?: string[],
  options?: { altKey?: boolean },
): EditOperationResult {
  const ctx = getActiveContext();
  const seeds = clipIds ?? ctx.selectedClipIds;
  if (seeds.length === 0) {
    return { ok: false, reason: "no_selection" };
  }

  const lockCheck = validateDirectClipsUnlocked(seeds, ctx);
  if (!lockCheck.ok) {
    return lockCheck;
  }

  const targets = expandUnlockedPeers(seeds, ctx, options?.altKey);
  const detail = computeRippleDeleteDetailed(
    ctx.tracks,
    ctx.clips,
    targets.map((c) => c.id),
  );

  if (detail.removedClipIds.length === 0) {
    return {
      ok: false,
      reason: detail.skippedLockedIds.length > 0 ? "track_locked" : "no_op",
    };
  }

  commitClipsMutation(
    RippleDeleteCommand,
    ctx,
    "Ripple Delete Clips",
    detail.clips,
    { pruneSelection: true },
  );

  return { ok: true, affectedClipIds: detail.removedClipIds };
}

/**
 * Standard delete (lift) or ripple delete (`ripple = true`).
 */
export function deleteSelectedOrIds(
  clipIds?: string[],
  ripple = false,
): EditOperationResult {
  if (ripple) {
    return rippleDeleteClips(clipIds);
  }

  const ctx = getActiveContext();
  const seeds = clipIds ?? ctx.selectedClipIds;
  if (seeds.length === 0) {
    return { ok: false, reason: "no_selection" };
  }

  const lockCheck = validateDirectClipsUnlocked(seeds, ctx);
  if (!lockCheck.ok) {
    return lockCheck;
  }

  const targets = expandUnlockedPeers(seeds, ctx);
  const removeSet = new Set(targets.map((c) => c.id));
  const nextClips = ctx.clips
    .filter((c) => !removeSet.has(c.id))
    .map(cloneTimelineClip);

  commitClipsMutation(DeleteClipsCommand, ctx, "Delete Clips", nextClips, {
    pruneSelection: true,
  });

  return { ok: true, affectedClipIds: Array.from(removeSet) };
}

/**
 * Moves clips (and unlocked linked/grouped peers unless `altKey`), handling
 * `ctrlKey` (duplicate drag), `shiftKey` (ripple insert), and `>= 0` frame clamp.
 */
export function moveClips(
  clipIds: string[],
  deltaFrames: number,
  targetTrackId?: string,
  options?: MoveClipsOptions,
): EditOperationResult {
  if (clipIds.length === 0) {
    return { ok: false, reason: "no_selection" };
  }

  const ctx = getActiveContext();
  const lockCheck = validateDirectClipsUnlocked(clipIds, ctx);
  if (!lockCheck.ok) {
    return lockCheck;
  }

  const anchorClip = lockCheck.directClips[0];
  let reassignSourceTrackId: string | undefined;

  if (targetTrackId !== undefined && targetTrackId !== anchorClip.trackId) {
    const targetTrack = ctx.trackMap.get(targetTrackId);
    if (!targetTrack) {
      return { ok: false, reason: "track_not_found" };
    }
    if (targetTrack.locked) {
      return { ok: false, reason: "track_locked" };
    }
    const anchorTrack = ctx.trackMap.get(anchorClip.trackId);
    if (anchorTrack && anchorTrack.type !== targetTrack.type) {
      return { ok: false, reason: "incompatible_track_type" };
    }
    reassignSourceTrackId = anchorClip.trackId;
  }

  const movingClips = expandUnlockedPeers(clipIds, ctx, options?.altKey);
  if (movingClips.length === 0) {
    return { ok: false, reason: "track_locked" };
  }

  const minStart = Math.min(...movingClips.map((c) => c.startFrame));
  const requestedDelta = Number.isFinite(deltaFrames)
    ? Math.round(deltaFrames)
    : 0;
  const effectiveDelta = Math.max(-minStart, requestedDelta);

  const movingSet = new Set(movingClips.map((c) => c.id));
  const trackChanged = Boolean(reassignSourceTrackId && targetTrackId);

  if (effectiveDelta === 0 && !trackChanged && !options?.ctrlKey) {
    return { ok: false, reason: "no_op" };
  }

  const existingIds = new Set(ctx.clips.map((c) => c.id));
  let nextClips: TimelineClip[];
  let createdClipIds: string[] | undefined;

  if (options?.ctrlKey) {
    const duplicates = cloneBatchWithFreshIds(movingClips, existingIds).map(
      (dup) => {
        dup.startFrame += effectiveDelta;
        dup.endFrame += effectiveDelta;
        if (
          reassignSourceTrackId &&
          targetTrackId &&
          dup.trackId === reassignSourceTrackId
        ) {
          dup.trackId = targetTrackId;
        }
        return dup;
      },
    );

    createdClipIds = duplicates.map((d) => d.id);
    if (options.shiftKey) {
      const destMinStart = Math.min(...duplicates.map((d) => d.startFrame));
      const destMaxEnd = Math.max(...duplicates.map((d) => d.endFrame));
      const destTrackIds = Array.from(new Set(duplicates.map((d) => d.trackId)));
      nextClips = computeInsertRippleMulti(
        ctx.tracks,
        ctx.clips,
        destTrackIds,
        destMinStart,
        Math.max(1, destMaxEnd - destMinStart),
      );
      nextClips.push(...duplicates);
    } else {
      nextClips = [...cloneClips(ctx.clips), ...duplicates];
    }
  } else if (options?.shiftKey) {
    const stationary = ctx.clips
      .filter((c) => !movingSet.has(c.id))
      .map(cloneTimelineClip);

    const moved = movingClips.map((c) => {
      const copy = cloneTimelineClip(c);
      copy.startFrame += effectiveDelta;
      copy.endFrame += effectiveDelta;
      if (
        reassignSourceTrackId &&
        targetTrackId &&
        copy.trackId === reassignSourceTrackId
      ) {
        copy.trackId = targetTrackId;
      }
      return copy;
    });

    const destMinStart = Math.min(...moved.map((m) => m.startFrame));
    const destMaxEnd = Math.max(...moved.map((m) => m.endFrame));
    const destTrackIds = Array.from(new Set(moved.map((m) => m.trackId)));

    nextClips = computeInsertRippleMulti(
      ctx.tracks,
      stationary,
      destTrackIds,
      destMinStart,
      Math.max(1, destMaxEnd - destMinStart),
    );
    nextClips.push(...moved);
  } else {
    nextClips = ctx.clips.map((c) => {
      const copy = cloneTimelineClip(c);
      if (!movingSet.has(copy.id)) return copy;
      copy.startFrame += effectiveDelta;
      copy.endFrame += effectiveDelta;
      if (
        reassignSourceTrackId &&
        targetTrackId &&
        copy.trackId === reassignSourceTrackId
      ) {
        copy.trackId = targetTrackId;
      }
      return copy;
    });
  }

  commitClipsMutation(
    MoveClipsCommand,
    ctx,
    options?.ctrlKey ? "Duplicate Move Clips" : "Move Clips",
    nextClips,
    { skipHistory: options?.skipHistory },
  );

  return {
    ok: true,
    affectedClipIds: Array.from(movingSet),
    createdClipIds,
  };
}

/**
 * Standard or Ripple trim on `"START"` or `"END"` edge, clamping against
 * `sourceIn >= 0`, `totalDurationSeconds`, timeline frame `>= 0`, and min 1 frame.
 */
export function trimClip(
  clipId: string,
  edge: "START" | "END",
  newFrame: number,
  options?: TrimClipOptions,
): EditOperationResult {
  if (!Number.isFinite(newFrame)) {
    return { ok: false, reason: "invalid_frame" };
  }

  const ctx = getActiveContext();
  const target = ctx.clipMap.get(clipId);
  if (!target) {
    return { ok: false, reason: "clip_not_found" };
  }
  const track = ctx.trackMap.get(target.trackId);
  if (track?.locked) {
    return { ok: false, reason: "track_locked" };
  }

  const requestedFrame = Math.round(newFrame);
  const peers = options?.altKey
    ? [target]
    : expandUnlockedPeers([clipId], ctx, false).filter((p) =>
        edge === "START"
          ? p.startFrame === target.startFrame
          : p.endFrame === target.endFrame,
      );

  const trimSet = new Set(peers.map((p) => p.id));
  if (!trimSet.has(clipId)) trimSet.add(clipId);

  const trimTargets = ctx.clips.filter((c) => trimSet.has(c.id));
  const rawDelta =
    edge === "START"
      ? requestedFrame - target.startFrame
      : requestedFrame - target.endFrame;

  // Intersect permissible delta range across target and synced edge peers.
  let minDelta = -Infinity;
  let maxDelta = Infinity;
  for (const c of trimTargets) {
    const bounds = getClipTrimBounds(c, ctx.fps);
    if (edge === "START") {
      minDelta = Math.max(minDelta, bounds.minStart - c.startFrame);
      maxDelta = Math.min(maxDelta, bounds.maxStart - c.startFrame);
    } else {
      minDelta = Math.max(minDelta, bounds.minEnd - c.endFrame);
      maxDelta = Math.min(maxDelta, bounds.maxEnd - c.endFrame);
    }
  }

  if (minDelta > maxDelta) {
    return { ok: false, reason: "bounds_clamped" };
  }

  const delta = Math.max(minDelta, Math.min(maxDelta, rawDelta));
  if (delta === 0) {
    return { ok: false, reason: "no_op" };
  }

  let nextClips = ctx.clips.map((c) => {
    const copy = cloneTimelineClip(c);
    if (!trimSet.has(copy.id)) return copy;

    if (edge === "START") {
      copy.startFrame += delta;
      copy.sourceIn = Math.max(0, copy.sourceIn + delta / ctx.fps);
    } else {
      copy.endFrame += delta;
      copy.sourceOut = Math.max(copy.sourceIn, copy.sourceOut + delta / ctx.fps);
      if (copy.totalDurationSeconds > 0) {
        copy.sourceOut = Math.min(copy.totalDurationSeconds, copy.sourceOut);
      }
    }
    return copy;
  });

  if (options?.ripple) {
    const rippleTracks = new Set<string>(trimTargets.map((c) => c.trackId));
    const anySyncLocked = trimTargets.some(
      (c) => ctx.trackMap.get(c.trackId)?.syncLock,
    );
    if (anySyncLocked) {
      for (const t of ctx.tracks) {
        if (!t.locked && t.syncLock) rippleTracks.add(t.id);
      }
    }

    if (edge === "START") {
      // Shift trimmed clips and downstream clips so start edge stays anchored.
      const anchorPivot = target.startFrame;
      nextClips = nextClips.map((c) => {
        if (!rippleTracks.has(c.trackId)) return c;
        if (trimSet.has(c.id) || c.startFrame >= anchorPivot) {
          const dur = c.endFrame - c.startFrame;
          const shiftedStart = Math.max(0, c.startFrame - delta);
          c.startFrame = shiftedStart;
          c.endFrame = shiftedStart + dur;
        }
        return c;
      });
    } else {
      const oldEnd = target.endFrame;
      if (delta > 0) {
        nextClips = nextClips.map((c) => {
          if (
            rippleTracks.has(c.trackId) &&
            !trimSet.has(c.id) &&
            c.startFrame >= oldEnd
          ) {
            c.startFrame += delta;
            c.endFrame += delta;
          }
          return c;
        });
      } else {
        const shiftLeft = -delta;
        nextClips = nextClips.map((c) => {
          if (
            rippleTracks.has(c.trackId) &&
            !trimSet.has(c.id) &&
            c.startFrame >= oldEnd
          ) {
            const dur = c.endFrame - c.startFrame;
            c.startFrame = Math.max(0, c.startFrame - shiftLeft);
            c.endFrame = c.startFrame + dur;
          }
          return c;
        });
      }
    }
  }

  commitClipsMutation(
    TrimClipCommand,
    ctx,
    `Trim Clip ${edge}`,
    nextClips,
    { skipHistory: options?.skipHistory },
  );

  return { ok: true, affectedClipIds: Array.from(trimSet) };
}

/**
 * Roll Edit: adjusts adjacent `leftClip.endFrame` & `rightClip.startFrame`
 * simultaneously while keeping combined timeline span constant.
 */
export function rollEdit(
  leftClipId: string,
  rightClipId: string,
  newCutFrame: number,
  options?: EditBehaviorOptions,
): EditOperationResult {
  if (!Number.isFinite(newCutFrame)) {
    return { ok: false, reason: "invalid_frame" };
  }

  const ctx = getActiveContext();
  const left = ctx.clipMap.get(leftClipId);
  const right = ctx.clipMap.get(rightClipId);
  if (!left || !right) {
    return { ok: false, reason: "clip_not_found" };
  }
  if (left.trackId !== right.trackId) {
    return { ok: false, reason: "clips_different_tracks" };
  }
  if (ctx.trackMap.get(left.trackId)?.locked) {
    return { ok: false, reason: "track_locked" };
  }
  if (left.endFrame !== right.startFrame) {
    return { ok: false, reason: "clips_not_adjacent" };
  }

  const originalCut = left.endFrame;
  const requestedCut = Math.round(newCutFrame);
  const pairs: Array<{ l: TimelineClip; r: TimelineClip }> = [
    { l: left, r: right },
  ];

  if (!options?.altKey && (left.linkGroupId || right.linkGroupId)) {
    for (const track of ctx.tracks) {
      if (track.locked || track.id === left.trackId) continue;
      const peerLeft = left.linkGroupId
        ? ctx.clips.find(
            (c) =>
              c.trackId === track.id &&
              c.linkGroupId === left.linkGroupId &&
              c.endFrame === originalCut,
          )
        : undefined;
      const peerRight = right.linkGroupId
        ? ctx.clips.find(
            (c) =>
              c.trackId === track.id &&
              c.linkGroupId === right.linkGroupId &&
              c.startFrame === originalCut,
          )
        : undefined;
      if (peerLeft && peerRight) {
        pairs.push({ l: peerLeft, r: peerRight });
      }
    }
  }

  let minCut = -Infinity;
  let maxCut = Infinity;
  for (const pair of pairs) {
    const lBounds = getClipTrimBounds(pair.l, ctx.fps);
    const rBounds = getClipTrimBounds(pair.r, ctx.fps);
    minCut = Math.max(minCut, lBounds.minEnd, rBounds.minStart);
    maxCut = Math.min(maxCut, lBounds.maxEnd, rBounds.maxStart);
  }

  if (minCut > maxCut) {
    return { ok: false, reason: "bounds_clamped" };
  }

  const clampedCut = Math.max(minCut, Math.min(maxCut, requestedCut));
  const delta = clampedCut - originalCut;
  if (delta === 0) {
    return { ok: false, reason: "no_op" };
  }

  const leftIds = new Set(pairs.map((p) => p.l.id));
  const rightIds = new Set(pairs.map((p) => p.r.id));

  const nextClips = ctx.clips.map((c) => {
    const copy = cloneTimelineClip(c);
    if (leftIds.has(copy.id)) {
      copy.endFrame = clampedCut;
      copy.sourceOut = Math.max(copy.sourceIn, copy.sourceOut + delta / ctx.fps);
      if (copy.totalDurationSeconds > 0) {
        copy.sourceOut = Math.min(copy.totalDurationSeconds, copy.sourceOut);
      }
    } else if (rightIds.has(copy.id)) {
      copy.startFrame = clampedCut;
      copy.sourceIn = Math.max(0, copy.sourceIn + delta / ctx.fps);
    }
    return copy;
  });

  commitClipsMutation(RollEditCommand, ctx, "Roll Edit", nextClips, {
    skipHistory: options?.skipHistory,
  });

  return {
    ok: true,
    affectedClipIds: [...Array.from(leftIds), ...Array.from(rightIds)],
  };
}

/**
 * Slip Edit: shifts `sourceIn` and `sourceOut` equally inside `[0, totalDurationSeconds]`
 * while keeping `startFrame` and `endFrame` fixed.
 */
export function slipEdit(
  clipId: string,
  deltaSourceSeconds: number,
  options?: EditBehaviorOptions,
): EditOperationResult {
  if (!Number.isFinite(deltaSourceSeconds)) {
    return { ok: false, reason: "invalid_delta" };
  }

  const ctx = getActiveContext();
  const target = ctx.clipMap.get(clipId);
  if (!target) {
    return { ok: false, reason: "clip_not_found" };
  }
  if (ctx.trackMap.get(target.trackId)?.locked) {
    return { ok: false, reason: "track_locked" };
  }

  const peers = expandUnlockedPeers([clipId], ctx, options?.altKey);
  let minDeltaSec = -Infinity;
  let maxDeltaSec = Infinity;

  for (const c of peers) {
    const maxMediaDur =
      c.totalDurationSeconds > 0 ? c.totalDurationSeconds : c.sourceOut;
    minDeltaSec = Math.max(minDeltaSec, -c.sourceIn);
    maxDeltaSec = Math.min(maxDeltaSec, maxMediaDur - c.sourceOut);
  }

  if (minDeltaSec > maxDeltaSec) {
    return { ok: false, reason: "bounds_clamped" };
  }

  const clampedDelta = Math.max(
    minDeltaSec,
    Math.min(maxDeltaSec, deltaSourceSeconds),
  );
  if (Math.abs(clampedDelta) < 1e-9) {
    return { ok: false, reason: "no_op" };
  }

  const slipIds = new Set(peers.map((c) => c.id));
  const nextClips = ctx.clips.map((c) => {
    const copy = cloneTimelineClip(c);
    if (!slipIds.has(copy.id)) return copy;
    copy.sourceIn = Math.max(0, copy.sourceIn + clampedDelta);
    copy.sourceOut = Math.max(copy.sourceIn, copy.sourceOut + clampedDelta);
    if (copy.totalDurationSeconds > 0) {
      copy.sourceOut = Math.min(copy.totalDurationSeconds, copy.sourceOut);
    }
    return copy;
  });

  commitClipsMutation(SlipEditCommand, ctx, "Slip Edit", nextClips, {
    skipHistory: options?.skipHistory,
  });

  return { ok: true, affectedClipIds: Array.from(slipIds) };
}

/**
 * Slide Edit: moves target clip between its left/right neighbors on the same track,
 * adjusting adjacent clips' edges to preserve combined span (plus unlocked linked peers).
 */
export function slideEdit(
  clipId: string,
  deltaFrames: number,
  options?: EditBehaviorOptions,
): EditOperationResult {
  if (!Number.isFinite(deltaFrames)) {
    return { ok: false, reason: "invalid_delta" };
  }

  const ctx = getActiveContext();
  const target = ctx.clipMap.get(clipId);
  if (!target) {
    return { ok: false, reason: "clip_not_found" };
  }
  if (ctx.trackMap.get(target.trackId)?.locked) {
    return { ok: false, reason: "track_locked" };
  }

  const requestedDelta = Math.round(deltaFrames);
  if (requestedDelta === 0) {
    return { ok: false, reason: "no_op" };
  }

  const peers = expandUnlockedPeers([clipId], ctx, options?.altKey);
  const peerIds = new Set(peers.map((p) => p.id));

  interface SlideGroup {
    center: TimelineClip;
    leftNeighbor?: TimelineClip;
    leftAdjacent: boolean;
    rightNeighbor?: TimelineClip;
    rightAdjacent: boolean;
  }

  const slideGroups: SlideGroup[] = [];
  let minDelta = -Infinity;
  let maxDelta = Infinity;

  for (const center of peers) {
    const sameTrackSorted = ctx.clips
      .filter((c) => c.trackId === center.trackId)
      .sort((a, b) => a.startFrame - b.startFrame);

    let leftNeighbor: TimelineClip | undefined;
    for (const cand of sameTrackSorted) {
      if (cand.id === center.id || peerIds.has(cand.id)) continue;
      if (cand.endFrame <= center.startFrame) {
        if (!leftNeighbor || cand.endFrame > leftNeighbor.endFrame) {
          leftNeighbor = cand;
        }
      }
    }

    let rightNeighbor: TimelineClip | undefined;
    for (const cand of sameTrackSorted) {
      if (cand.id === center.id || peerIds.has(cand.id)) continue;
      if (cand.startFrame >= center.endFrame) {
        if (!rightNeighbor || cand.startFrame < rightNeighbor.startFrame) {
          rightNeighbor = cand;
        }
      }
    }

    const leftAdjacent =
      Boolean(leftNeighbor) && leftNeighbor!.endFrame === center.startFrame;
    const rightAdjacent =
      Boolean(rightNeighbor) && rightNeighbor!.startFrame === center.endFrame;

    if (leftNeighbor) {
      if (leftAdjacent) {
        const lBounds = getClipTrimBounds(leftNeighbor, ctx.fps);
        minDelta = Math.max(minDelta, lBounds.minEnd - leftNeighbor.endFrame);
        maxDelta = Math.min(maxDelta, lBounds.maxEnd - leftNeighbor.endFrame);
      } else {
        minDelta = Math.max(minDelta, leftNeighbor.endFrame - center.startFrame);
      }
    } else {
      minDelta = Math.max(minDelta, -center.startFrame);
    }

    if (rightNeighbor) {
      if (rightAdjacent) {
        const rBounds = getClipTrimBounds(rightNeighbor, ctx.fps);
        minDelta = Math.max(minDelta, rBounds.minStart - rightNeighbor.startFrame);
        maxDelta = Math.min(maxDelta, rBounds.maxStart - rightNeighbor.startFrame);
      } else {
        maxDelta = Math.min(maxDelta, rightNeighbor.startFrame - center.endFrame);
      }
    }

    slideGroups.push({
      center,
      leftNeighbor,
      leftAdjacent,
      rightNeighbor,
      rightAdjacent,
    });
  }

  if (minDelta > maxDelta) {
    return { ok: false, reason: "bounds_clamped" };
  }

  const clampedDelta = Math.max(minDelta, Math.min(maxDelta, requestedDelta));
  if (clampedDelta === 0) {
    return { ok: false, reason: "no_op" };
  }

  const centerIds = new Set(slideGroups.map((g) => g.center.id));
  const adjLeftIds = new Set(
    slideGroups
      .filter((g) => g.leftAdjacent && g.leftNeighbor)
      .map((g) => g.leftNeighbor!.id),
  );
  const adjRightIds = new Set(
    slideGroups
      .filter((g) => g.rightAdjacent && g.rightNeighbor)
      .map((g) => g.rightNeighbor!.id),
  );

  const affectedClipIds = Array.from(
    new Set([...centerIds, ...adjLeftIds, ...adjRightIds]),
  );

  const nextClips = ctx.clips.map((c) => {
    const copy = cloneTimelineClip(c);
    if (centerIds.has(copy.id)) {
      copy.startFrame += clampedDelta;
      copy.endFrame += clampedDelta;
    } else if (adjLeftIds.has(copy.id)) {
      copy.endFrame += clampedDelta;
      copy.sourceOut = Math.max(
        copy.sourceIn,
        copy.sourceOut + clampedDelta / ctx.fps,
      );
      if (copy.totalDurationSeconds > 0) {
        copy.sourceOut = Math.min(copy.totalDurationSeconds, copy.sourceOut);
      }
    } else if (adjRightIds.has(copy.id)) {
      copy.startFrame += clampedDelta;
      copy.sourceIn = Math.max(0, copy.sourceIn + clampedDelta / ctx.fps);
    }
    return copy;
  });

  commitClipsMutation(SlideEditCommand, ctx, "Slide Edit", nextClips, {
    skipHistory: options?.skipHistory,
  });

  return { ok: true, affectedClipIds };
}

/**
 * Commit-on-pointer-up drag coalescing: records ONE atomic undo entry for an
 * entire 60Hz drag interaction without re-executing the final clip state.
 */
export function commitDragTransaction(
  beforeClips: TimelineClip[],
  description = "Drag Clip Edit",
): EditOperationResult {
  const ctx = getActiveContext();
  if (deepEqual(beforeClips, ctx.clips)) {
    return { ok: false, reason: "no_op" };
  }

  const cmd = new DragTransactionCommand(
    ctx.sequenceId,
    description,
    beforeClips,
    ctx.clips,
  );
  useHistoryStore.getState().commitCommand(cmd, { skipExecute: true });

  const afterMax = computeMaxEndFrame(ctx.clips);
  const seqStore = useSequenceStore.getState();
  if (seqStore.sequences.some((s) => s.id === ctx.sequenceId)) {
    seqStore.updateSequenceConfig(ctx.sequenceId, {
      totalDurationFrames: afterMax,
    });
  }

  return { ok: true };
}

/**
 * `Ctrl+L`: links selected clips with a shared `linkGroupId` or unlinks if
 * already sharing a `linkGroupId`.
 */
export function toggleLinkSelection(clipIds?: string[]): EditOperationResult {
  const ctx = getActiveContext();
  const seeds = clipIds ?? ctx.selectedClipIds;
  if (seeds.length === 0) {
    return { ok: false, reason: "no_selection" };
  }

  const uniqueSeeds: TimelineClip[] = [];
  const seen = new Set<string>();
  for (const id of seeds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const clip = ctx.clipMap.get(id);
    if (!clip) {
      return { ok: false, reason: "clip_not_found" };
    }
    uniqueSeeds.push(clip);
  }

  const unlockedDirect = uniqueSeeds.filter(
    (c) => !ctx.trackMap.get(c.trackId)?.locked,
  );
  if (unlockedDirect.length === 0) {
    return { ok: false, reason: "track_locked" };
  }

  const firstLinkId = unlockedDirect[0].linkGroupId;
  const allShareLink =
    Boolean(firstLinkId) &&
    unlockedDirect.every((c) => c.linkGroupId === firstLinkId);

  let nextClips: TimelineClip[];
  const affectedClipIds: string[] = [];

  if (allShareLink) {
    nextClips = ctx.clips.map((c) => {
      const copy = cloneTimelineClip(c);
      if (
        copy.linkGroupId === firstLinkId &&
        !ctx.trackMap.get(copy.trackId)?.locked
      ) {
        delete copy.linkGroupId;
        affectedClipIds.push(copy.id);
      }
      return copy;
    });
  } else {
    if (unlockedDirect.length < 2) {
      return { ok: false, reason: "need_multiple_clips" };
    }
    const newLinkId = generateUniqueId("lg");
    const targetSet = new Set(unlockedDirect.map((c) => c.id));
    nextClips = ctx.clips.map((c) => {
      const copy = cloneTimelineClip(c);
      if (targetSet.has(copy.id)) {
        copy.linkGroupId = newLinkId;
        affectedClipIds.push(copy.id);
      }
      return copy;
    });
  }

  commitClipsMutation(
    LinkClipsCommand,
    ctx,
    allShareLink ? "Unlink Clips" : "Link Clips",
    nextClips,
  );

  // When Ctrl+L unlinks a multi-clip selection, collapse stale selection to a single anchor clip
  // so subsequent pointer drags or deletes immediately operate independently.
  if (
    allShareLink &&
    clipIds === undefined &&
    ctx.selectedClipIds.length > 1 &&
    affectedClipIds.length > 0
  ) {
    const affectedSet = new Set(affectedClipIds);
    const nextIdSet = new Set(nextClips.map((c) => c.id));
    const firstSelected = ctx.selectedClipIds[0];
    const narrowedId =
      firstSelected &&
      affectedSet.has(firstSelected) &&
      nextIdSet.has(firstSelected)
        ? firstSelected
        : affectedClipIds.find((id) => nextIdSet.has(id));
    if (narrowedId) {
      useTimelineStore.getState().selectClips([narrowedId]);
    }
  }

  return { ok: true, affectedClipIds };
}

/**
 * `Ctrl+G`: groups selected clips with a shared `groupId` or ungroups if
 * already sharing a `groupId`.
 */
export function toggleGroupSelection(clipIds?: string[]): EditOperationResult {
  const ctx = getActiveContext();
  const seeds = clipIds ?? ctx.selectedClipIds;
  if (seeds.length === 0) {
    return { ok: false, reason: "no_selection" };
  }

  const lockCheck = validateDirectClipsUnlocked(seeds, ctx);
  if (!lockCheck.ok) {
    return lockCheck;
  }

  const direct = lockCheck.directClips;
  const firstGroupId = direct[0].groupId;
  const allShareGroup =
    Boolean(firstGroupId) &&
    direct.every((c) => c.groupId === firstGroupId);

  let nextClips: TimelineClip[];
  const affectedClipIds: string[] = [];

  if (allShareGroup) {
    nextClips = ctx.clips.map((c) => {
      const copy = cloneTimelineClip(c);
      if (
        copy.groupId === firstGroupId &&
        !ctx.trackMap.get(copy.trackId)?.locked
      ) {
        delete copy.groupId;
        affectedClipIds.push(copy.id);
      }
      return copy;
    });
  } else {
    if (direct.length < 2) {
      return { ok: false, reason: "need_multiple_clips" };
    }
    const newGroupId = generateUniqueId("grp");
    const targetSet = new Set(direct.map((c) => c.id));
    nextClips = ctx.clips.map((c) => {
      const copy = cloneTimelineClip(c);
      if (targetSet.has(copy.id)) {
        copy.groupId = newGroupId;
        affectedClipIds.push(copy.id);
      }
      return copy;
    });
  }

  commitClipsMutation(
    GroupClipsCommand,
    ctx,
    allShareGroup ? "Ungroup Clips" : "Group Clips",
    nextClips,
  );

  return { ok: true, affectedClipIds };
}

/**
 * `Ctrl+C`: copies selected clips (and linked/grouped peers) to `timelineStore.clipboard`.
 */
export function copySelection(clipIds?: string[]): EditOperationResult {
  const ctx = getActiveContext();
  const seeds = clipIds ?? ctx.selectedClipIds;
  if (seeds.length === 0) {
    return { ok: false, reason: "no_selection" };
  }

  for (const id of seeds) {
    if (!ctx.clipMap.has(id)) {
      return { ok: false, reason: "clip_not_found" };
    }
  }

  const included = new Set<string>(seeds);
  const queue = [...seeds];
  while (queue.length > 0) {
    const id = queue.shift()!;
    const curr = ctx.clipMap.get(id);
    if (!curr) continue;
    for (const candidate of ctx.clips) {
      if (included.has(candidate.id)) continue;
      if (
        (curr.linkGroupId && candidate.linkGroupId === curr.linkGroupId) ||
        (curr.groupId && candidate.groupId === curr.groupId)
      ) {
        included.add(candidate.id);
        queue.push(candidate.id);
      }
    }
  }

  const copiedClips = ctx.clips
    .filter((c) => included.has(c.id))
    .map(cloneTimelineClip);
  const copiedAtFrame = Math.min(...copiedClips.map((c) => c.startFrame));

  useTimelineStore.getState().setClipboard({
    clips: copiedClips,
    sourceSequenceId: ctx.sequenceId,
    copiedAtFrame,
    cutMode: false,
  });

  return { ok: true, affectedClipIds: copiedClips.map((c) => c.id) };
}

/**
 * `Ctrl+X`: copies selection to clipboard (unless locked) and lifts clips.
 */
export function cutSelection(clipIds?: string[]): EditOperationResult {
  const ctx = getActiveContext();
  const seeds = clipIds ?? ctx.selectedClipIds;
  if (seeds.length === 0) {
    return { ok: false, reason: "no_selection" };
  }

  const lockCheck = validateDirectClipsUnlocked(seeds, ctx);
  if (!lockCheck.ok) {
    return lockCheck;
  }

  const targets = expandUnlockedPeers(seeds, ctx);
  const copiedAtFrame = Math.min(...targets.map((c) => c.startFrame));
  useTimelineStore.getState().setClipboard({
    clips: targets.map(cloneTimelineClip),
    sourceSequenceId: ctx.sequenceId,
    copiedAtFrame,
    cutMode: true,
  });

  const removeSet = new Set(targets.map((c) => c.id));
  const nextClips = ctx.clips
    .filter((c) => !removeSet.has(c.id))
    .map(cloneTimelineClip);

  commitClipsMutation(DeleteClipsCommand, ctx, "Cut Clips", nextClips, {
    pruneSelection: true,
  });

  return { ok: true, affectedClipIds: Array.from(removeSet) };
}

/**
 * Internal shared overwrite placement implementation used by paste, duplicate, and overwrite (`.`).
 */
function performOverwritePlacement(
  incomingClips: TimelineClip[],
  atFrame: number,
  targetTrackId: string | undefined,
  ctx: ActiveContext,
  CommandClass: typeof ClipsMutationCommand,
  description: string,
): EditOperationResult {
  if (incomingClips.length === 0) {
    return { ok: false, reason: "no_clips" };
  }

  const pasteFrame = Math.max(0, Math.round(atFrame));
  const minOrigStart = Math.min(...incomingClips.map((c) => c.startFrame));
  const anchorSrcTrackId = incomingClips[0].trackId;

  const existingIds = new Set(ctx.clips.map((c) => c.id));
  const freshBatch = cloneBatchWithFreshIds(incomingClips, existingIds);

  const placements: TimelineClip[] = [];
  for (let i = 0; i < incomingClips.length; i += 1) {
    const src = incomingClips[i];
    const dest = freshBatch[i];
    const resolved = resolveDestinationTrackId(
      src,
      targetTrackId,
      anchorSrcTrackId,
      ctx,
    );
    if (!resolved.ok) {
      return { ok: false, reason: resolved.reason };
    }
    const dur = Math.max(
      MIN_CLIP_DURATION_FRAMES,
      src.endFrame - src.startFrame,
    );
    dest.trackId = resolved.trackId;
    dest.startFrame = pasteFrame + (src.startFrame - minOrigStart);
    dest.endFrame = dest.startFrame + dur;
    placements.push(dest);
  }

  let workingClips = cloneClips(ctx.clips);
  for (const placed of placements) {
    workingClips = carveOverwriteSpanOnClips(
      workingClips,
      placed.trackId,
      placed.startFrame,
      placed.endFrame,
      ctx.fps,
      existingIds,
    );
  }

  workingClips.push(...placements);

  commitClipsMutation(CommandClass, ctx, description, workingClips);

  return {
    ok: true,
    createdClipIds: placements.map((p) => p.id),
    affectedClipIds: placements.map((p) => p.id),
  };
}

/**
 * `Ctrl+V`: pastes clipboard contents at playhead (or `atFrame`) onto targeted
 * unlocked tracks (or `targetTrackId`).
 */
export function pasteAtPlayhead(
  targetTrackId?: string,
  atFrame?: number,
): EditOperationResult {
  const ctx = getActiveContext();
  const clipboard = useTimelineStore.getState().clipboard;
  if (!clipboard || clipboard.clips.length === 0) {
    return { ok: false, reason: "empty_clipboard" };
  }

  const pasteFrame =
    atFrame !== undefined
      ? Math.max(0, Math.round(atFrame))
      : useNavigationStore.getState().playheadFrame;

  return performOverwritePlacement(
    clipboard.clips,
    pasteFrame,
    targetTrackId,
    ctx,
    PasteClipsCommand,
    "Paste Clips",
  );
}

/**
 * `Ctrl+D`: duplicates selected clips immediately after the selection's end frame.
 */
export function duplicateSelection(clipIds?: string[]): EditOperationResult {
  const ctx = getActiveContext();
  const seeds = clipIds ?? ctx.selectedClipIds;
  if (seeds.length === 0) {
    return { ok: false, reason: "no_selection" };
  }

  const lockCheck = validateDirectClipsUnlocked(seeds, ctx);
  if (!lockCheck.ok) {
    return lockCheck;
  }

  const targets = expandUnlockedPeers(seeds, ctx);
  const maxEnd = Math.max(...targets.map((c) => c.endFrame));
  const existingIds = new Set(ctx.clips.map((c) => c.id));
  const minOrigStart = Math.min(...targets.map((c) => c.startFrame));
  const duplicates = cloneBatchWithFreshIds(targets, existingIds);

  for (let i = 0; i < targets.length; i += 1) {
    const src = targets[i];
    const dup = duplicates[i];
    const dur = Math.max(
      MIN_CLIP_DURATION_FRAMES,
      src.endFrame - src.startFrame,
    );
    dup.startFrame = maxEnd + (src.startFrame - minOrigStart);
    dup.endFrame = dup.startFrame + dur;
  }

  let workingClips = cloneClips(ctx.clips);
  for (const dup of duplicates) {
    workingClips = carveOverwriteSpanOnClips(
      workingClips,
      dup.trackId,
      dup.startFrame,
      dup.endFrame,
      ctx.fps,
      existingIds,
    );
  }
  workingClips.push(...duplicates);

  commitClipsMutation(
    PasteClipsCommand,
    ctx,
    "Duplicate Clips",
    workingClips,
  );

  return {
    ok: true,
    createdClipIds: duplicates.map((d) => d.id),
    affectedClipIds: duplicates.map((d) => d.id),
  };
}

/**
 * Premiere Insert (`,`): splits any straddling clip on target track(s), shifts
 * downstream unlocked & synced clips right, and places `clips` at `frame`.
 */
export function insertClipsAtFrame(
  clips: TimelineClip[],
  frame: number,
  targetTrackId?: string,
): EditOperationResult {
  if (clips.length === 0) {
    return { ok: false, reason: "no_clips" };
  }
  if (!Number.isFinite(frame) || frame < 0) {
    return { ok: false, reason: "invalid_frame" };
  }

  const ctx = getActiveContext();
  const insertAt = Math.round(frame);
  const minOrigStart = Math.min(...clips.map((c) => c.startFrame));
  const maxOrigEnd = Math.max(...clips.map((c) => c.endFrame));
  const insertDuration = Math.max(
    MIN_CLIP_DURATION_FRAMES,
    maxOrigEnd - minOrigStart,
  );
  const anchorSrcTrackId = clips[0].trackId;

  const existingIds = new Set(ctx.clips.map((c) => c.id));
  const resolvedIncoming: TimelineClip[] = [];
  const destTrackIds = new Set<string>();

  for (const src of clips) {
    const resolved = resolveDestinationTrackId(
      src,
      targetTrackId,
      anchorSrcTrackId,
      ctx,
    );
    if (!resolved.ok) {
      return { ok: false, reason: resolved.reason };
    }
    const copy = cloneTimelineClip(src);
    if (existingIds.has(copy.id)) {
      copy.id = generateUniqueId("clip", existingIds);
    } else {
      existingIds.add(copy.id);
    }
    const dur = Math.max(
      MIN_CLIP_DURATION_FRAMES,
      src.endFrame - src.startFrame,
    );
    copy.trackId = resolved.trackId;
    copy.startFrame = insertAt + (src.startFrame - minOrigStart);
    copy.endFrame = copy.startFrame + dur;
    destTrackIds.add(resolved.trackId);
    resolvedIncoming.push(copy);
  }

  // Split any clip straddling `insertAt` on the insertion target track(s).
  const rightLinkMap = new Map<string, string>();
  const rightGroupMap = new Map<string, string>();
  const preSplitClips: TimelineClip[] = [];

  for (const existing of ctx.clips) {
    if (
      destTrackIds.has(existing.trackId) &&
      existing.startFrame < insertAt &&
      insertAt < existing.endFrame
    ) {
      const { left, right } = splitSingleClip(
        existing,
        insertAt,
        ctx.fps,
        existingIds,
        rightLinkMap,
        rightGroupMap,
      );
      preSplitClips.push(left, right);
    } else {
      preSplitClips.push(cloneTimelineClip(existing));
    }
  }

  const shifted = computeInsertRippleMulti(
    ctx.tracks,
    preSplitClips,
    Array.from(destTrackIds),
    insertAt,
    insertDuration,
  );
  shifted.push(...resolvedIncoming);

  commitClipsMutation(InsertClipsCommand, ctx, "Insert Clips", shifted);

  return {
    ok: true,
    createdClipIds: resolvedIncoming.map((c) => c.id),
    affectedClipIds: resolvedIncoming.map((c) => c.id),
  };
}

/**
 * Premiere Overwrite (`.`): places `clips` at `frame` on `targetTrackId` (or
 * targeted unlocked tracks), trimming/carving any overlapping clips on those tracks.
 */
export function overwriteClipsAtFrame(
  clips: TimelineClip[],
  frame: number,
  targetTrackId?: string,
): EditOperationResult {
  if (!Number.isFinite(frame) || frame < 0) {
    return { ok: false, reason: "invalid_frame" };
  }
  const ctx = getActiveContext();
  return performOverwritePlacement(
    clips,
    frame,
    targetTrackId,
    ctx,
    OverwriteClipsCommand,
    "Overwrite Clips",
  );
}

/**
 * Gap detection on a single track.
 */
export function detectTrackGapsForTrack(trackId: string): GapSpan[] {
  const clips = useTimelineStore.getState().clips;
  return detectTrackGaps(clips, trackId);
}

/**
 * Closes a specified gap `[gapStartFrame, gapEndFrame)` cleanly via `computeCloseGap`.
 */
export function closeGap(
  trackId: string,
  gapStartFrame: number,
  gapEndFrame: number,
): EditOperationResult {
  const ctx = getActiveContext();
  const track = ctx.trackMap.get(trackId);
  if (!track) {
    return { ok: false, reason: "track_not_found" };
  }
  if (track.locked) {
    return { ok: false, reason: "track_locked" };
  }

  const nextClips = computeCloseGap(
    ctx.tracks,
    ctx.clips,
    trackId,
    gapStartFrame,
    gapEndFrame,
  );

  if (deepEqual(ctx.clips, nextClips)) {
    return { ok: false, reason: "no_op" };
  }

  commitClipsMutation(CloseGapCommand, ctx, "Close Gap", nextClips);

  return { ok: true };
}

export type SpeakerClipKeyingPatch = Partial<
  Pick<
    TimelineClip,
    | "keyMode"
    | "matteCacheKey"
    | "matteUrl"
    | "matteStatus"
    | "matteProgress"
    | "matteJobId"
    | "matteError"
    | "aiEdgeRefine"
    | "aiFeather"
  >
>;

/**
 * Updates keying mode / AI matte metadata on specific clips (not mirrored to audio peers).
 */
export function setClipKeyingProperties(
  clipIds: string[],
  patch: SpeakerClipKeyingPatch,
  options?: { skipHistory?: boolean; description?: string },
): EditOperationResult {
  if (clipIds.length === 0) {
    return { ok: false, reason: "no_selection" };
  }
  const ctx = getActiveContext();
  if (!options?.skipHistory) {
    const lockCheck = validateDirectClipsUnlocked(clipIds, ctx);
    if (!lockCheck.ok) {
      return lockCheck;
    }
  }

  const targetSet = new Set(clipIds);
  const affectedClipIds: string[] = [];

  const nextClips = ctx.clips.map((c) => {
    const copy = cloneTimelineClip(c);
    if (targetSet.has(copy.id)) {
      Object.assign(copy, patch);
      affectedClipIds.push(copy.id);
    }
    return copy;
  });

  if (affectedClipIds.length === 0) {
    return { ok: false, reason: "no_op" };
  }

  commitClipsMutation(
    ClipPropertyCommand,
    ctx,
    options?.description || (patch.keyMode === "ai" ? "Enable AI Matte" : "Update Clip Keying"),
    nextClips,
    { skipHistory: options?.skipHistory },
  );

  return { ok: true, affectedClipIds };
}

/**
 * Enables/disables clips (and unlocked linked/grouped peers unless `altKey`).
 */
export function setClipEnabled(
  clipIds: string[],
  enabled: boolean,
  options?: { altKey?: boolean },
): EditOperationResult {
  if (clipIds.length === 0) {
    return { ok: false, reason: "no_selection" };
  }
  const ctx = getActiveContext();
  const lockCheck = validateDirectClipsUnlocked(clipIds, ctx);
  if (!lockCheck.ok) {
    return lockCheck;
  }

  const targets = expandUnlockedPeers(clipIds, ctx, options?.altKey);
  const targetSet = new Set(targets.map((c) => c.id));
  const affectedClipIds: string[] = [];

  const nextClips = ctx.clips.map((c) => {
    const copy = cloneTimelineClip(c);
    if (targetSet.has(copy.id) && copy.enabled !== enabled) {
      copy.enabled = enabled;
      affectedClipIds.push(copy.id);
    }
    return copy;
  });

  if (affectedClipIds.length === 0) {
    return { ok: false, reason: "no_op" };
  }

  commitClipsMutation(
    ClipPropertyCommand,
    ctx,
    enabled ? "Enable Clips" : "Disable Clips",
    nextClips,
  );

  return { ok: true, affectedClipIds };
}

/**
 * Adds or updates a keyframe point on a clip's `KeyframeTrack`.
 */
export function addClipKeyframe(
  clipId: string,
  property: KeyframeProperty,
  point: KeyframePoint,
): EditOperationResult {
  const ctx = getActiveContext();
  const clip = ctx.clipMap.get(clipId);
  if (!clip) {
    return { ok: false, reason: "clip_not_found" };
  }
  if (ctx.trackMap.get(clip.trackId)?.locked) {
    return { ok: false, reason: "track_locked" };
  }

  const normalizedPoint: KeyframePoint = {
    frame: Math.max(0, Math.round(point.frame)),
    value: point.value,
    interpolation: point.interpolation,
  };

  const nextClips = ctx.clips.map((c) => {
    if (c.id !== clipId) return cloneTimelineClip(c);
    const copy = cloneTimelineClip(c);
    const tracks = copy.keyframes ? [...copy.keyframes] : [];
    const existingTrackIdx = tracks.findIndex((t) => t.property === property);

    if (existingTrackIdx >= 0) {
      const filtered = tracks[existingTrackIdx].keyframes.filter(
        (kp) => kp.frame !== normalizedPoint.frame,
      );
      filtered.push(normalizedPoint);
      filtered.sort((a, b) => a.frame - b.frame);
      tracks[existingTrackIdx] = { property, keyframes: filtered };
    } else {
      tracks.push({ property, keyframes: [normalizedPoint] });
    }

    copy.keyframes = tracks;
    return copy;
  });

  commitClipsMutation(
    ClipPropertyCommand,
    ctx,
    `Add ${property} Keyframe`,
    nextClips,
  );

  return { ok: true, affectedClipIds: [clipId] };
}

/**
 * Removes a keyframe point at `frame` from a clip's `KeyframeTrack`.
 */
export function removeClipKeyframe(
  clipId: string,
  property: KeyframeProperty,
  frame: number,
): EditOperationResult {
  const ctx = getActiveContext();
  const clip = ctx.clipMap.get(clipId);
  if (!clip) {
    return { ok: false, reason: "clip_not_found" };
  }
  if (ctx.trackMap.get(clip.trackId)?.locked) {
    return { ok: false, reason: "track_locked" };
  }

  const targetFrame = Math.round(frame);
  const track = clip.keyframes?.find((t) => t.property === property);
  if (!track || !track.keyframes.some((kp) => kp.frame === targetFrame)) {
    return { ok: false, reason: "keyframe_not_found" };
  }

  const nextClips = ctx.clips.map((c) => {
    if (c.id !== clipId) return cloneTimelineClip(c);
    const copy = cloneTimelineClip(c);
    const updatedTracks = (copy.keyframes ?? [])
      .map((t) =>
        t.property === property
          ? {
              ...t,
              keyframes: t.keyframes.filter((kp) => kp.frame !== targetFrame),
            }
          : t,
      )
      .filter((t) => t.keyframes.length > 0);
    copy.keyframes = updatedTracks;
    return copy;
  });

  commitClipsMutation(
    ClipPropertyCommand,
    ctx,
    `Remove ${property} Keyframe`,
    nextClips,
  );

  return { ok: true, affectedClipIds: [clipId] };
}

/**
 * Adds or updates a `ClipEffect` on a clip.
 */
export function setClipEffect(
  clipId: string,
  effect: ClipEffect,
): EditOperationResult {
  const ctx = getActiveContext();
  const clip = ctx.clipMap.get(clipId);
  if (!clip) {
    return { ok: false, reason: "clip_not_found" };
  }
  if (ctx.trackMap.get(clip.trackId)?.locked) {
    return { ok: false, reason: "track_locked" };
  }

  const nextEffect: ClipEffect = {
    ...effect,
    parameters: { ...effect.parameters },
  };

  const nextClips = ctx.clips.map((c) => {
    if (c.id !== clipId) return cloneTimelineClip(c);
    const copy = cloneTimelineClip(c);
    const effects = copy.effects ? [...copy.effects] : [];
    const idx = effects.findIndex((ef) => ef.id === nextEffect.id);
    if (idx >= 0) {
      effects[idx] = nextEffect;
    } else {
      effects.push(nextEffect);
    }
    copy.effects = effects;
    return copy;
  });

  commitClipsMutation(
    ClipPropertyCommand,
    ctx,
    `Set Clip Effect (${effect.type})`,
    nextClips,
  );

  return { ok: true, affectedClipIds: [clipId] };
}

/**
 * Removes an effect by `effectId` from a clip.
 */
export function removeClipEffect(
  clipId: string,
  effectId: string,
): EditOperationResult {
  const ctx = getActiveContext();
  const clip = ctx.clipMap.get(clipId);
  if (!clip) {
    return { ok: false, reason: "clip_not_found" };
  }
  if (ctx.trackMap.get(clip.trackId)?.locked) {
    return { ok: false, reason: "track_locked" };
  }
  if (!clip.effects?.some((ef) => ef.id === effectId)) {
    return { ok: false, reason: "effect_not_found" };
  }

  const nextClips = ctx.clips.map((c) => {
    if (c.id !== clipId) return cloneTimelineClip(c);
    const copy = cloneTimelineClip(c);
    copy.effects = (copy.effects ?? []).filter((ef) => ef.id !== effectId);
    return copy;
  });

  commitClipsMutation(
    ClipPropertyCommand,
    ctx,
    "Remove Clip Effect",
    nextClips,
  );

  return { ok: true, affectedClipIds: [clipId] };
}

/**
 * Inserts a nested sequence clip onto `targetTrackId` at `atFrame`, enforcing
 * cycle prevention and `MAX_NESTED_SEQUENCE_DEPTH <= 3`.
 */
export function insertNestedSequenceClip(
  nestedSequenceId: string,
  targetTrackId: string,
  atFrame: number,
): EditOperationResult {
  if (!Number.isFinite(atFrame) || atFrame < 0) {
    return { ok: false, reason: "invalid_frame" };
  }

  const ctx = getActiveContext();
  const targetTrack = ctx.trackMap.get(targetTrackId);
  if (!targetTrack) {
    return { ok: false, reason: "track_not_found" };
  }
  if (targetTrack.locked) {
    return { ok: false, reason: "track_locked" };
  }

  const seqState = useSequenceStore.getState();
  const liveSequences = seqState.sequences.map((seq) =>
    seq.id === ctx.sequenceId ? { ...seq, clips: ctx.clips } : seq,
  );

  const validation = validateNestedSequenceReference(
    ctx.sequenceId,
    nestedSequenceId,
    liveSequences,
  );
  if (!validation.ok) {
    return {
      ok: false,
      reason: validation.reason ?? "nested_sequence_invalid",
    };
  }
  if ((validation.depth ?? 1) > MAX_NESTED_SEQUENCE_DEPTH) {
    return { ok: false, reason: "nested_sequence_max_depth" };
  }

  const nestedSeq = liveSequences.find((s) => s.id === nestedSequenceId)!;
  const nestedMaxEnd = Math.max(
    nestedSeq.config.totalDurationFrames || 0,
    computeMaxEndFrame(nestedSeq.clips),
  );
  const durFrames = Math.max(
    MIN_CLIP_DURATION_FRAMES,
    nestedMaxEnd > 0 ? nestedMaxEnd : ctx.fps * 3,
  );
  const startFrame = Math.round(atFrame);
  const endFrame = startFrame + durFrames;
  const existingIds = new Set(ctx.clips.map((c) => c.id));

  const nestedClip = createTimelineClip(
    {
      id: generateUniqueId("clip_nested", existingIds),
      trackId: targetTrackId,
      name: nestedSeq.name,
      startFrame,
      endFrame,
      sourceIn: 0,
      sourceOut: durFrames / ctx.fps,
      totalDurationSeconds: durFrames / ctx.fps,
      enabled: true,
      mediaType: "nested_sequence",
      nestedSequenceId,
    },
    ctx.fps,
  );

  let nextClips = carveOverwriteSpanOnClips(
    cloneClips(ctx.clips),
    targetTrackId,
    startFrame,
    endFrame,
    ctx.fps,
    existingIds,
  );
  nextClips.push(nestedClip);

  commitClipsMutation(
    ClipPropertyCommand,
    ctx,
    `Insert Nested Sequence (${nestedSeq.name})`,
    nextClips,
  );

  return {
    ok: true,
    createdClipIds: [nestedClip.id],
    affectedClipIds: [nestedClip.id],
  };
}

export const editingEngine = {
  cloneClips,
  splitClipsAtFrame,
  splitClipAtFrame,
  rippleDeleteClips,
  deleteSelectedOrIds,
  moveClips,
  trimClip,
  rollEdit,
  slipEdit,
  slideEdit,
  commitDragTransaction,
  toggleLinkSelection,
  toggleGroupSelection,
  copySelection,
  cutSelection,
  pasteAtPlayhead,
  duplicateSelection,
  insertClipsAtFrame,
  overwriteClipsAtFrame,
  closeGap,
  detectTrackGapsForTrack,
  setClipEnabled,
  setClipKeyingProperties,
  addClipKeyframe,
  removeClipKeyframe,
  setClipEffect,
  removeClipEffect,
  insertNestedSequenceClip,
};

export default editingEngine;
