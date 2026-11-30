import type React from "react";
import { editingEngine } from "./editingEngine";
import { useNavigationStore } from "../store/navigationStore";
import { useSequenceStore } from "../store/sequenceStore";
import { useTimelineStore } from "../store/timelineStore";
import {
  MIN_CLIP_DURATION_FRAMES,
  type TimelineClip,
  type TimelineTrack,
} from "../types/clip";
import {
  cloneTimelineClip,
  computeInsertRippleMulti,
} from "../utils/rippleEdit";
import { getPixelsPerFrame } from "../utils/timecode";

export const SNAP_THRESHOLD_PX = 8;

export interface DragPayload {
  type:
    | "CLIP_MOVE"
    | "TRIM_START"
    | "TRIM_END"
    | "ROLL"
    | "SLIP"
    | "SLIDE"
    | "PLAYHEAD_SCRUB";
  draggedClipIds: string[];
  initialTrackId: string;
  initialFrame: number;
}

export interface DragResult {
  dropTargetTrackId: string | null;
  targetFrame: number;
  snapDeltaFrames: number;
  modifierKeys: {
    altKey: boolean;
    shiftKey: boolean;
    ctrlKey: boolean;
  };
}

export interface TimelineDragController {
  onDragStart(event: PointerEvent, payload: DragPayload): void;
  onDragMove(event: PointerEvent): DragResult;
  onDragCommit(event: PointerEvent): void;
  onDragCancel(): void;
}

export interface SnapMatch {
  snappedFrame: number;
  snapDeltaFrames: number;
  matchedCandidate: number | null;
}

interface ActiveDragSession {
  payload: DragPayload;
  initialClipsSnapshot: TimelineClip[];
  initialTracksSnapshot: TimelineTrack[];
  initialPlayheadFrame: number;
  initialClientX: number;
  initialClientY: number;
  initialScrollLeft: number;
  fps: number;
  previewDupSeed: string;
}

let dragSessionCounter = 0;

function extractModifierKeys(event: PointerEvent): DragResult["modifierKeys"] {
  return {
    altKey: Boolean(event.altKey),
    shiftKey: Boolean(event.shiftKey),
    ctrlKey: Boolean(event.ctrlKey),
  };
}

function getClipTrimBounds(
  clip: TimelineClip,
  fps: number,
): { minStart: number; maxStart: number; minEnd: number; maxEnd: number } {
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

function expandUnlockedPeersFromSnapshot(
  seedIds: string[],
  clips: TimelineClip[],
  trackMap: Map<string, TimelineTrack>,
  altKey: boolean,
): TimelineClip[] {
  const clipMap = new Map(clips.map((c) => [c.id, c]));
  if (altKey) {
    return seedIds
      .map((id) => clipMap.get(id))
      .filter(
        (c): c is TimelineClip =>
          Boolean(c) && !trackMap.get(c!.trackId)?.locked,
      );
  }

  const includedIds = new Set<string>(seedIds);
  const queue = [...seedIds];

  while (queue.length > 0) {
    const currId = queue.shift()!;
    const curr = clipMap.get(currId);
    if (!curr) continue;

    for (const candidate of clips) {
      if (includedIds.has(candidate.id)) continue;
      if (trackMap.get(candidate.trackId)?.locked) continue;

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

  return clips.filter((c) => includedIds.has(c.id));
}

function resolveDropTargetTrack(
  clientX: number,
  clientY: number,
  anchorTrackId: string,
  trackMap: Map<string, TimelineTrack>,
): { dropTargetTrackId: string | null; effectiveTrackId: string } {
  if (
    typeof document === "undefined" ||
    typeof document.elementFromPoint !== "function"
  ) {
    return {
      dropTargetTrackId: anchorTrackId,
      effectiveTrackId: anchorTrackId,
    };
  }

  const hit = document.elementFromPoint(clientX, clientY);
  const rowEl = hit?.closest?.("[data-row-track-id]") as HTMLElement | null;
  if (!rowEl) {
    return {
      dropTargetTrackId: anchorTrackId,
      effectiveTrackId: anchorTrackId,
    };
  }

  const candidateId = rowEl.dataset?.rowTrackId;
  if (!candidateId) {
    return {
      dropTargetTrackId: anchorTrackId,
      effectiveTrackId: anchorTrackId,
    };
  }

  const candidateTrack = trackMap.get(candidateId);
  const anchorTrack = trackMap.get(anchorTrackId);
  if (
    !candidateTrack ||
    candidateTrack.locked ||
    (anchorTrack && candidateTrack.type !== anchorTrack.type)
  ) {
    return {
      dropTargetTrackId: null,
      effectiveTrackId: anchorTrackId,
    };
  }

  return {
    dropTargetTrackId: candidateTrack.id,
    effectiveTrackId: candidateTrack.id,
  };
}

/**
 * Collects all magnetic snap candidate frames: clip boundaries (excluding dragged
 * clips), playhead frame, timeline markers, In/Out marks, and frame `0`.
 */
export function collectSnapCandidateFrames(
  clips: readonly TimelineClip[],
  excludeClipIds: ReadonlySet<string>,
  options?: {
    playheadFrame?: number;
    markers?: ReadonlyArray<{ frame: number }>;
    inMarkFrame?: number | null;
    outMarkFrame?: number | null;
    includePlayhead?: boolean;
  },
): number[] {
  const candidates = new Set<number>([0]);

  if (
    options?.includePlayhead !== false &&
    typeof options?.playheadFrame === "number" &&
    Number.isFinite(options.playheadFrame)
  ) {
    candidates.add(Math.max(0, Math.round(options.playheadFrame)));
  }

  if (
    typeof options?.inMarkFrame === "number" &&
    Number.isFinite(options.inMarkFrame)
  ) {
    candidates.add(Math.max(0, Math.round(options.inMarkFrame)));
  }

  if (
    typeof options?.outMarkFrame === "number" &&
    Number.isFinite(options.outMarkFrame)
  ) {
    candidates.add(Math.max(0, Math.round(options.outMarkFrame)));
  }

  if (options?.markers) {
    for (const marker of options.markers) {
      if (Number.isFinite(marker.frame)) {
        candidates.add(Math.max(0, Math.round(marker.frame)));
      }
    }
  }

  for (const clip of clips) {
    if (excludeClipIds.has(clip.id)) continue;
    if (Number.isFinite(clip.startFrame)) {
      candidates.add(Math.max(0, Math.round(clip.startFrame)));
    }
    if (Number.isFinite(clip.endFrame)) {
      candidates.add(Math.max(0, Math.round(clip.endFrame)));
    }
  }

  return Array.from(candidates);
}

/**
 * Pure magnetic snap resolver snapping `rawFrame` to the nearest candidate
 * within `thresholdPx` (`thresholdPx / pixelsPerFrame` frames).
 */
export function findBestSnapFrame(
  rawFrame: number,
  candidateFrames: Iterable<number>,
  pixelsPerFrame: number,
  thresholdPx = SNAP_THRESHOLD_PX,
): SnapMatch {
  const safeRaw = Number.isFinite(rawFrame) ? Math.max(0, rawFrame) : 0;
  const roundedRaw = Math.round(safeRaw);
  const safePpf = Math.max(
    0.05,
    Number.isFinite(pixelsPerFrame) ? pixelsPerFrame : 1,
  );
  const maxFrameDelta = Math.max(0, thresholdPx) / safePpf;

  let bestCandidate: number | null = null;
  let bestAbsDelta = Number.POSITIVE_INFINITY;

  for (const rawCand of candidateFrames) {
    if (!Number.isFinite(rawCand) || rawCand < 0) continue;
    const cand = Math.round(rawCand);
    const absDelta = Math.abs(cand - safeRaw);
    if (absDelta <= maxFrameDelta && absDelta < bestAbsDelta) {
      bestAbsDelta = absDelta;
      bestCandidate = cand;
    }
  }

  if (bestCandidate === null) {
    return {
      snappedFrame: roundedRaw,
      snapDeltaFrames: 0,
      matchedCandidate: null,
    };
  }

  return {
    snappedFrame: bestCandidate,
    snapDeltaFrames: bestCandidate - roundedRaw,
    matchedCandidate: bestCandidate,
  };
}

/**
 * Unified NLE drag controller governing 60Hz ephemeral timeline previews,
 * magnetic snapping, cross-track drop targets, modifier keys, and atomic
 * commit-on-pointer-up history transactions (§6.1).
 */
export class StudioTimelineDragController implements TimelineDragController {
  private session: ActiveDragSession | null = null;
  private detachListenersFn: (() => void) | null = null;

  isDragging(): boolean {
    return this.session !== null;
  }

  onDragStart(event: PointerEvent, payload: DragPayload): void {
    if (this.session) {
      this.cleanupPointerListeners();
    }

    const tlState = useTimelineStore.getState();
    const navState = useNavigationStore.getState();
    const seqState = useSequenceStore.getState();
    const activeSeq = seqState.sequences.find(
      (s) => s.id === seqState.activeSequenceId,
    );
    const fps = Math.max(1, Math.round(activeSeq?.config.fps || 30));

    dragSessionCounter += 1;

    this.session = {
      payload: {
        ...payload,
        draggedClipIds: [...payload.draggedClipIds],
      },
      initialClipsSnapshot: editingEngine.cloneClips(tlState.clips),
      initialTracksSnapshot: tlState.tracks.map((t) => ({ ...t })),
      initialPlayheadFrame: navState.playheadFrame,
      initialClientX: event.clientX,
      initialClientY: event.clientY,
      initialScrollLeft: navState.scrollLeft,
      fps,
      previewDupSeed: `dup_${Date.now().toString(36)}_${dragSessionCounter}`,
    };

    navState.setSnappingGuideFrame(null);
  }

  onDragMove(event: PointerEvent): DragResult {
    const modifierKeys = extractModifierKeys(event);
    const session = this.session;
    if (!session) {
      return {
        dropTargetTrackId: null,
        targetFrame: 0,
        snapDeltaFrames: 0,
        modifierKeys,
      };
    }

    const navState = useNavigationStore.getState();
    const ppf = getPixelsPerFrame(navState.timelineZoom, session.fps);
    const scrollDeltaPx = navState.scrollLeft - session.initialScrollLeft;
    const deltaPx = event.clientX - session.initialClientX + scrollDeltaPx;
    const rawDeltaFrames = Math.round(deltaPx / ppf);
    const { payload, initialClipsSnapshot, initialTracksSnapshot, fps } = session;
    const trackMap = new Map(initialTracksSnapshot.map((t) => [t.id, t]));
    const clipMap = new Map(initialClipsSnapshot.map((c) => [c.id, c]));

    if (payload.type === "PLAYHEAD_SCRUB") {
      const rawTarget = Math.max(
        0,
        Math.round(payload.initialFrame + deltaPx / ppf),
      );
      let targetFrame = rawTarget;
      let snapDeltaFrames = 0;

      if (navState.snapEnabled) {
        const candidates = collectSnapCandidateFrames(
          initialClipsSnapshot,
          new Set<string>(),
          {
            markers: navState.markers,
            inMarkFrame: navState.inMarkFrame,
            outMarkFrame: navState.outMarkFrame,
            includePlayhead: false,
          },
        );
        const snap = findBestSnapFrame(rawTarget, candidates, ppf);
        targetFrame = Math.max(0, snap.snappedFrame);
        snapDeltaFrames = snap.snapDeltaFrames;
        navState.setSnappingGuideFrame(snap.matchedCandidate);
      } else {
        navState.setSnappingGuideFrame(null);
      }

      navState.setPlayheadFrame(targetFrame);
      return {
        dropTargetTrackId: null,
        targetFrame,
        snapDeltaFrames,
        modifierKeys,
      };
    }

    const anchorClip = clipMap.get(payload.draggedClipIds[0]);
    if (!anchorClip || trackMap.get(anchorClip.trackId)?.locked) {
      navState.setSnappingGuideFrame(null);
      return {
        dropTargetTrackId: null,
        targetFrame: payload.initialFrame,
        snapDeltaFrames: 0,
        modifierKeys,
      };
    }

    if (payload.type === "CLIP_MOVE") {
      return this.previewClipMove(
        event,
        session,
        anchorClip,
        rawDeltaFrames,
        ppf,
        trackMap,
        modifierKeys,
      );
    }

    if (payload.type === "TRIM_START" || payload.type === "TRIM_END") {
      return this.previewTrim(
        session,
        anchorClip,
        payload.type === "TRIM_START" ? "START" : "END",
        rawDeltaFrames,
        ppf,
        trackMap,
        modifierKeys,
      );
    }

    if (payload.type === "ROLL") {
      return this.previewRoll(
        session,
        anchorClip,
        rawDeltaFrames,
        ppf,
        trackMap,
        clipMap,
        modifierKeys,
      );
    }

    if (payload.type === "SLIP") {
      return this.previewSlip(
        session,
        anchorClip,
        deltaPx,
        ppf,
        fps,
        trackMap,
        modifierKeys,
      );
    }

    return this.previewSlide(
      session,
      anchorClip,
      rawDeltaFrames,
      ppf,
      trackMap,
      modifierKeys,
    );
  }

  onDragCommit(event: PointerEvent): void {
    const session = this.session;
    if (!session) return;

    this.cleanupPointerListeners();
    this.onDragMove(event);

    const navState = useNavigationStore.getState();
    navState.setSnappingGuideFrame(null);

    if (session.payload.type !== "PLAYHEAD_SCRUB") {
      const description = this.describeDrag(session.payload.type, event.ctrlKey);
      editingEngine.commitDragTransaction(
        session.initialClipsSnapshot,
        description,
      );
    }

    this.session = null;
  }

  onDragCancel(): void {
    const session = this.session;
    if (!session) return;

    this.cleanupPointerListeners();

    const navState = useNavigationStore.getState();
    if (session.payload.type === "PLAYHEAD_SCRUB") {
      navState.setPlayheadFrame(session.initialPlayheadFrame);
    } else {
      useTimelineStore
        .getState()
        .setClips(editingEngine.cloneClips(session.initialClipsSnapshot));
    }
    navState.setSnappingGuideFrame(null);
    this.session = null;
  }

  /**
   * Convenience helper binding window `pointermove`, `pointerup`,
   * `pointercancel`, and `Escape` key cancellation around a drag lifecycle.
   */
  attachPointerListeners(
    payload: DragPayload,
    pointerDownEvent: PointerEvent | React.PointerEvent,
  ): () => void {
    const nativeEvent =
      "nativeEvent" in pointerDownEvent
        ? pointerDownEvent.nativeEvent
        : pointerDownEvent;

    this.onDragStart(nativeEvent, payload);

    if (typeof window === "undefined") {
      return () => {};
    }

    const onMove = (ev: PointerEvent) => {
      this.onDragMove(ev);
    };
    const onUp = (ev: PointerEvent) => {
      this.onDragCommit(ev);
    };
    const onCancel = () => {
      this.onDragCancel();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        this.onDragCancel();
      }
    };

    const detach = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKeyDown);
    };

    this.detachListenersFn = detach;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKeyDown);

    return detach;
  }

  private cleanupPointerListeners(): void {
    if (this.detachListenersFn) {
      this.detachListenersFn();
      this.detachListenersFn = null;
    }
  }

  private describeDrag(type: DragPayload["type"], ctrlKey: boolean): string {
    switch (type) {
      case "CLIP_MOVE":
        return ctrlKey ? "Duplicate Move Clips" : "Move Clips";
      case "TRIM_START":
        return "Trim Clip START";
      case "TRIM_END":
        return "Trim Clip END";
      case "ROLL":
        return "Roll Edit";
      case "SLIP":
        return "Slip Edit";
      case "SLIDE":
        return "Slide Edit";
      default:
        return "Drag Edit";
    }
  }

  private previewClipMove(
    event: PointerEvent,
    session: ActiveDragSession,
    anchorClip: TimelineClip,
    rawDeltaFrames: number,
    ppf: number,
    trackMap: Map<string, TimelineTrack>,
    modifierKeys: DragResult["modifierKeys"],
  ): DragResult {
    const navState = useNavigationStore.getState();
    const { payload, initialClipsSnapshot, initialTracksSnapshot } = session;

    const movingClips = expandUnlockedPeersFromSnapshot(
      payload.draggedClipIds,
      initialClipsSnapshot,
      trackMap,
      modifierKeys.altKey,
    );

    if (movingClips.length === 0) {
      navState.setSnappingGuideFrame(null);
      return {
        dropTargetTrackId: null,
        targetFrame: anchorClip.startFrame,
        snapDeltaFrames: 0,
        modifierKeys,
      };
    }

    const { dropTargetTrackId, effectiveTrackId } = resolveDropTargetTrack(
      event.clientX,
      event.clientY,
      anchorClip.trackId,
      trackMap,
    );

    const minStart = Math.min(...movingClips.map((c) => c.startFrame));
    const clampedDelta = Math.max(-minStart, rawDeltaFrames);
    const rawAnchorStart = anchorClip.startFrame + clampedDelta;
    const anchorDuration = Math.max(
      MIN_CLIP_DURATION_FRAMES,
      anchorClip.endFrame - anchorClip.startFrame,
    );
    const movingIdSet = new Set(movingClips.map((c) => c.id));

    let finalDelta = clampedDelta;
    let snapDeltaFrames = 0;

    if (navState.snapEnabled) {
      const candidates = collectSnapCandidateFrames(
        initialClipsSnapshot,
        movingIdSet,
        {
          playheadFrame: navState.playheadFrame,
          markers: navState.markers,
          inMarkFrame: navState.inMarkFrame,
          outMarkFrame: navState.outMarkFrame,
        },
      );
      const startSnap = findBestSnapFrame(rawAnchorStart, candidates, ppf);
      const endSnap = findBestSnapFrame(
        rawAnchorStart + anchorDuration,
        candidates,
        ppf,
      );

      let chosenSnapDelta = 0;
      let chosenGuide: number | null = null;

      if (
        startSnap.matchedCandidate !== null &&
        (endSnap.matchedCandidate === null ||
          Math.abs(startSnap.snapDeltaFrames) <=
            Math.abs(endSnap.snapDeltaFrames))
      ) {
        chosenSnapDelta = startSnap.snapDeltaFrames;
        chosenGuide = startSnap.matchedCandidate;
      } else if (endSnap.matchedCandidate !== null) {
        chosenSnapDelta = endSnap.snapDeltaFrames;
        chosenGuide = endSnap.matchedCandidate;
      }

      const candidateDelta = clampedDelta + chosenSnapDelta;
      if (candidateDelta >= -minStart) {
        finalDelta = candidateDelta;
        snapDeltaFrames = chosenSnapDelta;
        navState.setSnappingGuideFrame(chosenGuide);
      } else {
        navState.setSnappingGuideFrame(null);
      }
    } else {
      navState.setSnappingGuideFrame(null);
    }

    const reassignSourceTrackId =
      effectiveTrackId !== anchorClip.trackId ? anchorClip.trackId : undefined;

    let nextClips: TimelineClip[];
    if (modifierKeys.ctrlKey) {
      const existingIds = new Set(initialClipsSnapshot.map((c) => c.id));
      const linkRemap = new Map<string, string>();
      const groupRemap = new Map<string, string>();

      const duplicates = movingClips.map((src, idx) => {
        const dup = cloneTimelineClip(src);
        let candidateId = `${src.id}_${session.previewDupSeed}_${idx}`;
        let suffix = 0;
        while (existingIds.has(candidateId)) {
          suffix += 1;
          candidateId = `${src.id}_${session.previewDupSeed}_${idx}_${suffix}`;
        }
        existingIds.add(candidateId);
        dup.id = candidateId;
        dup.startFrame += finalDelta;
        dup.endFrame += finalDelta;
        if (reassignSourceTrackId && dup.trackId === reassignSourceTrackId) {
          dup.trackId = effectiveTrackId;
        }
        if (dup.linkGroupId) {
          let remapped = linkRemap.get(dup.linkGroupId);
          if (!remapped) {
            remapped = `${dup.linkGroupId}_${session.previewDupSeed}`;
            linkRemap.set(dup.linkGroupId, remapped);
          }
          dup.linkGroupId = remapped;
        }
        if (dup.groupId) {
          let remapped = groupRemap.get(dup.groupId);
          if (!remapped) {
            remapped = `${dup.groupId}_${session.previewDupSeed}`;
            groupRemap.set(dup.groupId, remapped);
          }
          dup.groupId = remapped;
        }
        return dup;
      });

      if (modifierKeys.shiftKey) {
        const destMinStart = Math.min(...duplicates.map((d) => d.startFrame));
        const destMaxEnd = Math.max(...duplicates.map((d) => d.endFrame));
        const destTrackIds = Array.from(
          new Set(duplicates.map((d) => d.trackId)),
        );
        nextClips = computeInsertRippleMulti(
          initialTracksSnapshot,
          initialClipsSnapshot,
          destTrackIds,
          destMinStart,
          Math.max(1, destMaxEnd - destMinStart),
        );
        nextClips.push(...duplicates);
      } else {
        nextClips = [
          ...editingEngine.cloneClips(initialClipsSnapshot),
          ...duplicates,
        ];
      }
    } else if (modifierKeys.shiftKey) {
      const stationary = initialClipsSnapshot
        .filter((c) => !movingIdSet.has(c.id))
        .map(cloneTimelineClip);

      const moved = movingClips.map((c) => {
        const copy = cloneTimelineClip(c);
        copy.startFrame += finalDelta;
        copy.endFrame += finalDelta;
        if (reassignSourceTrackId && copy.trackId === reassignSourceTrackId) {
          copy.trackId = effectiveTrackId;
        }
        return copy;
      });

      const destMinStart = Math.min(...moved.map((m) => m.startFrame));
      const destMaxEnd = Math.max(...moved.map((m) => m.endFrame));
      const destTrackIds = Array.from(new Set(moved.map((m) => m.trackId)));
      nextClips = computeInsertRippleMulti(
        initialTracksSnapshot,
        stationary,
        destTrackIds,
        destMinStart,
        Math.max(1, destMaxEnd - destMinStart),
      );
      nextClips.push(...moved);
    } else {
      nextClips = initialClipsSnapshot.map((c) => {
        const copy = cloneTimelineClip(c);
        if (!movingIdSet.has(copy.id)) return copy;
        copy.startFrame += finalDelta;
        copy.endFrame += finalDelta;
        if (reassignSourceTrackId && copy.trackId === reassignSourceTrackId) {
          copy.trackId = effectiveTrackId;
        }
        return copy;
      });
    }

    useTimelineStore.getState().setClips(nextClips);

    return {
      dropTargetTrackId,
      targetFrame: anchorClip.startFrame + finalDelta,
      snapDeltaFrames,
      modifierKeys,
    };
  }

  private previewTrim(
    session: ActiveDragSession,
    target: TimelineClip,
    edge: "START" | "END",
    rawDeltaFrames: number,
    ppf: number,
    trackMap: Map<string, TimelineTrack>,
    modifierKeys: DragResult["modifierKeys"],
  ): DragResult {
    const navState = useNavigationStore.getState();
    const { initialClipsSnapshot, initialTracksSnapshot, fps } = session;

    const peers = modifierKeys.altKey
      ? [target]
      : expandUnlockedPeersFromSnapshot(
          [target.id],
          initialClipsSnapshot,
          trackMap,
          false,
        ).filter((p) =>
          edge === "START"
            ? p.startFrame === target.startFrame
            : p.endFrame === target.endFrame,
        );

    const trimSet = new Set(peers.map((p) => p.id));
    trimSet.add(target.id);
    const trimTargets = initialClipsSnapshot.filter((c) => trimSet.has(c.id));

    const origEdge = edge === "START" ? target.startFrame : target.endFrame;
    const rawTargetFrame = Math.max(0, origEdge + rawDeltaFrames);

    let snappedTargetFrame = rawTargetFrame;
    let snapDeltaFrames = 0;

    if (navState.snapEnabled) {
      const candidates = collectSnapCandidateFrames(
        initialClipsSnapshot,
        trimSet,
        {
          playheadFrame: navState.playheadFrame,
          markers: navState.markers,
          inMarkFrame: navState.inMarkFrame,
          outMarkFrame: navState.outMarkFrame,
        },
      );
      const snap = findBestSnapFrame(rawTargetFrame, candidates, ppf);
      snappedTargetFrame = snap.snappedFrame;
      snapDeltaFrames = snap.snapDeltaFrames;
      navState.setSnappingGuideFrame(snap.matchedCandidate);
    } else {
      navState.setSnappingGuideFrame(null);
    }

    const requestedDelta = snappedTargetFrame - origEdge;
    let minDelta = -Infinity;
    let maxDelta = Infinity;
    for (const c of trimTargets) {
      const bounds = getClipTrimBounds(c, fps);
      if (edge === "START") {
        minDelta = Math.max(minDelta, bounds.minStart - c.startFrame);
        maxDelta = Math.min(maxDelta, bounds.maxStart - c.startFrame);
      } else {
        minDelta = Math.max(minDelta, bounds.minEnd - c.endFrame);
        maxDelta = Math.min(maxDelta, bounds.maxEnd - c.endFrame);
      }
    }

    const delta =
      minDelta <= maxDelta
        ? Math.max(minDelta, Math.min(maxDelta, requestedDelta))
        : 0;

    let nextClips = initialClipsSnapshot.map((c) => {
      const copy = cloneTimelineClip(c);
      if (!trimSet.has(copy.id)) return copy;

      if (edge === "START") {
        copy.startFrame += delta;
        copy.sourceIn = Math.max(0, copy.sourceIn + delta / fps);
      } else {
        copy.endFrame += delta;
        copy.sourceOut = Math.max(copy.sourceIn, copy.sourceOut + delta / fps);
        if (copy.totalDurationSeconds > 0) {
          copy.sourceOut = Math.min(copy.totalDurationSeconds, copy.sourceOut);
        }
      }
      return copy;
    });

    if (modifierKeys.shiftKey && delta !== 0) {
      const rippleTracks = new Set<string>(trimTargets.map((c) => c.trackId));
      const anySyncLocked = trimTargets.some(
        (c) => trackMap.get(c.trackId)?.syncLock,
      );
      if (anySyncLocked) {
        for (const t of initialTracksSnapshot) {
          if (!t.locked && t.syncLock) rippleTracks.add(t.id);
        }
      }

      if (edge === "START") {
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
        nextClips = nextClips.map((c) => {
          if (
            rippleTracks.has(c.trackId) &&
            !trimSet.has(c.id) &&
            c.startFrame >= oldEnd
          ) {
            const dur = c.endFrame - c.startFrame;
            c.startFrame = Math.max(0, c.startFrame + delta);
            c.endFrame = c.startFrame + dur;
          }
          return c;
        });
      }
    }

    useTimelineStore.getState().setClips(nextClips);

    return {
      dropTargetTrackId: target.trackId,
      targetFrame: origEdge + delta,
      snapDeltaFrames,
      modifierKeys,
    };
  }

  private previewRoll(
    session: ActiveDragSession,
    anchorClip: TimelineClip,
    rawDeltaFrames: number,
    ppf: number,
    trackMap: Map<string, TimelineTrack>,
    clipMap: Map<string, TimelineClip>,
    modifierKeys: DragResult["modifierKeys"],
  ): DragResult {
    const navState = useNavigationStore.getState();
    const { payload, initialClipsSnapshot, initialTracksSnapshot, fps } = session;

    let left: TimelineClip | undefined;
    let right: TimelineClip | undefined;

    if (payload.draggedClipIds.length >= 2) {
      const a = clipMap.get(payload.draggedClipIds[0]);
      const b = clipMap.get(payload.draggedClipIds[1]);
      if (a && b && a.trackId === b.trackId) {
        if (a.endFrame === b.startFrame) {
          left = a;
          right = b;
        } else if (b.endFrame === a.startFrame) {
          left = b;
          right = a;
        }
      }
    }

    if (!left || !right) {
      const leftAdj = initialClipsSnapshot.find(
        (c) =>
          c.trackId === anchorClip.trackId &&
          c.id !== anchorClip.id &&
          c.endFrame === anchorClip.startFrame,
      );
      const rightAdj = initialClipsSnapshot.find(
        (c) =>
          c.trackId === anchorClip.trackId &&
          c.id !== anchorClip.id &&
          c.startFrame === anchorClip.endFrame,
      );

      if (leftAdj && rightAdj) {
        const distLeft = Math.abs(payload.initialFrame - anchorClip.startFrame);
        const distRight = Math.abs(payload.initialFrame - anchorClip.endFrame);
        if (distLeft <= distRight) {
          left = leftAdj;
          right = anchorClip;
        } else {
          left = anchorClip;
          right = rightAdj;
        }
      } else if (rightAdj) {
        left = anchorClip;
        right = rightAdj;
      } else if (leftAdj) {
        left = leftAdj;
        right = anchorClip;
      }
    }

    if (!left || !right) {
      navState.setSnappingGuideFrame(null);
      return {
        dropTargetTrackId: anchorClip.trackId,
        targetFrame: payload.initialFrame,
        snapDeltaFrames: 0,
        modifierKeys,
      };
    }

    const originalCut = left.endFrame;
    const rawCut = Math.max(0, originalCut + rawDeltaFrames);

    const pairs: Array<{ l: TimelineClip; r: TimelineClip }> = [{ l: left, r: right }];
    if (!modifierKeys.altKey && (left.linkGroupId || right.linkGroupId)) {
      for (const track of initialTracksSnapshot) {
        if (track.locked || track.id === left.trackId) continue;
        const peerLeft = left.linkGroupId
          ? initialClipsSnapshot.find(
              (c) =>
                c.trackId === track.id &&
                c.linkGroupId === left!.linkGroupId &&
                c.endFrame === originalCut,
            )
          : undefined;
        const peerRight = right.linkGroupId
          ? initialClipsSnapshot.find(
              (c) =>
                c.trackId === track.id &&
                c.linkGroupId === right!.linkGroupId &&
                c.startFrame === originalCut,
            )
          : undefined;
        if (peerLeft && peerRight) {
          pairs.push({ l: peerLeft, r: peerRight });
        }
      }
    }

    const leftIds = new Set(pairs.map((p) => p.l.id));
    const rightIds = new Set(pairs.map((p) => p.r.id));
    const involvedIds = new Set([...leftIds, ...rightIds]);

    let snappedCut = rawCut;
    let snapDeltaFrames = 0;

    if (navState.snapEnabled) {
      const candidates = collectSnapCandidateFrames(
        initialClipsSnapshot,
        involvedIds,
        {
          playheadFrame: navState.playheadFrame,
          markers: navState.markers,
          inMarkFrame: navState.inMarkFrame,
          outMarkFrame: navState.outMarkFrame,
        },
      );
      const snap = findBestSnapFrame(rawCut, candidates, ppf);
      snappedCut = snap.snappedFrame;
      snapDeltaFrames = snap.snapDeltaFrames;
      navState.setSnappingGuideFrame(snap.matchedCandidate);
    } else {
      navState.setSnappingGuideFrame(null);
    }

    let minCut = -Infinity;
    let maxCut = Infinity;
    for (const pair of pairs) {
      const lBounds = getClipTrimBounds(pair.l, fps);
      const rBounds = getClipTrimBounds(pair.r, fps);
      minCut = Math.max(minCut, lBounds.minEnd, rBounds.minStart);
      maxCut = Math.min(maxCut, lBounds.maxEnd, rBounds.maxStart);
    }

    const clampedCut =
      minCut <= maxCut
        ? Math.max(minCut, Math.min(maxCut, snappedCut))
        : originalCut;
    const delta = clampedCut - originalCut;

    const nextClips = initialClipsSnapshot.map((c) => {
      const copy = cloneTimelineClip(c);
      if (leftIds.has(copy.id)) {
        copy.endFrame = clampedCut;
        copy.sourceOut = Math.max(copy.sourceIn, copy.sourceOut + delta / fps);
        if (copy.totalDurationSeconds > 0) {
          copy.sourceOut = Math.min(copy.totalDurationSeconds, copy.sourceOut);
        }
      } else if (rightIds.has(copy.id)) {
        copy.startFrame = clampedCut;
        copy.sourceIn = Math.max(0, copy.sourceIn + delta / fps);
      }
      return copy;
    });

    useTimelineStore.getState().setClips(nextClips);

    return {
      dropTargetTrackId: left.trackId,
      targetFrame: clampedCut,
      snapDeltaFrames,
      modifierKeys,
    };
  }

  private previewSlip(
    session: ActiveDragSession,
    target: TimelineClip,
    deltaPx: number,
    ppf: number,
    fps: number,
    trackMap: Map<string, TimelineTrack>,
    modifierKeys: DragResult["modifierKeys"],
  ): DragResult {
    const navState = useNavigationStore.getState();
    navState.setSnappingGuideFrame(null);

    const deltaSourceSeconds = deltaPx / (ppf * fps);
    const peers = expandUnlockedPeersFromSnapshot(
      [target.id],
      session.initialClipsSnapshot,
      trackMap,
      modifierKeys.altKey,
    );

    let minDeltaSec = -Infinity;
    let maxDeltaSec = Infinity;
    for (const c of peers) {
      const maxMediaDur =
        c.totalDurationSeconds > 0 ? c.totalDurationSeconds : c.sourceOut;
      minDeltaSec = Math.max(minDeltaSec, -c.sourceIn);
      maxDeltaSec = Math.min(maxDeltaSec, maxMediaDur - c.sourceOut);
    }

    const clampedDelta =
      minDeltaSec <= maxDeltaSec
        ? Math.max(minDeltaSec, Math.min(maxDeltaSec, deltaSourceSeconds))
        : 0;
    const slipIds = new Set(peers.map((c) => c.id));

    const nextClips = session.initialClipsSnapshot.map((c) => {
      const copy = cloneTimelineClip(c);
      if (!slipIds.has(copy.id)) return copy;
      copy.sourceIn = Math.max(0, copy.sourceIn + clampedDelta);
      copy.sourceOut = Math.max(copy.sourceIn, copy.sourceOut + clampedDelta);
      if (copy.totalDurationSeconds > 0) {
        copy.sourceOut = Math.min(copy.totalDurationSeconds, copy.sourceOut);
      }
      return copy;
    });

    useTimelineStore.getState().setClips(nextClips);

    return {
      dropTargetTrackId: target.trackId,
      targetFrame: target.startFrame,
      snapDeltaFrames: 0,
      modifierKeys,
    };
  }

  private previewSlide(
    session: ActiveDragSession,
    target: TimelineClip,
    rawDeltaFrames: number,
    ppf: number,
    trackMap: Map<string, TimelineTrack>,
    modifierKeys: DragResult["modifierKeys"],
  ): DragResult {
    const navState = useNavigationStore.getState();
    const { initialClipsSnapshot, fps } = session;

    const peers = expandUnlockedPeersFromSnapshot(
      [target.id],
      initialClipsSnapshot,
      trackMap,
      modifierKeys.altKey,
    );
    const peerIds = new Set(peers.map((p) => p.id));

    const slideGroups: Array<{
      center: TimelineClip;
      leftNeighbor?: TimelineClip;
      leftAdjacent: boolean;
      rightNeighbor?: TimelineClip;
      rightAdjacent: boolean;
    }> = [];

    let minDelta = -Infinity;
    let maxDelta = Infinity;

    for (const center of peers) {
      const sameTrackSorted = initialClipsSnapshot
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
          const lBounds = getClipTrimBounds(leftNeighbor, fps);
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
          const rBounds = getClipTrimBounds(rightNeighbor, fps);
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
    const excludeSnap = new Set([...peerIds, ...adjLeftIds, ...adjRightIds]);

    let requestedDelta = rawDeltaFrames;
    let snapDeltaFrames = 0;

    if (navState.snapEnabled) {
      const candidates = collectSnapCandidateFrames(
        initialClipsSnapshot,
        excludeSnap,
        {
          playheadFrame: navState.playheadFrame,
          markers: navState.markers,
          inMarkFrame: navState.inMarkFrame,
          outMarkFrame: navState.outMarkFrame,
        },
      );
      const rawStart = target.startFrame + rawDeltaFrames;
      const snap = findBestSnapFrame(rawStart, candidates, ppf);
      requestedDelta += snap.snapDeltaFrames;
      snapDeltaFrames = snap.snapDeltaFrames;
      navState.setSnappingGuideFrame(snap.matchedCandidate);
    } else {
      navState.setSnappingGuideFrame(null);
    }

    const clampedDelta =
      minDelta <= maxDelta
        ? Math.max(minDelta, Math.min(maxDelta, requestedDelta))
        : 0;

    const centerIds = new Set(slideGroups.map((g) => g.center.id));
    const nextClips = initialClipsSnapshot.map((c) => {
      const copy = cloneTimelineClip(c);
      if (centerIds.has(copy.id)) {
        copy.startFrame += clampedDelta;
        copy.endFrame += clampedDelta;
      } else if (adjLeftIds.has(copy.id)) {
        copy.endFrame += clampedDelta;
        copy.sourceOut = Math.max(
          copy.sourceIn,
          copy.sourceOut + clampedDelta / fps,
        );
        if (copy.totalDurationSeconds > 0) {
          copy.sourceOut = Math.min(copy.totalDurationSeconds, copy.sourceOut);
        }
      } else if (adjRightIds.has(copy.id)) {
        copy.startFrame += clampedDelta;
        copy.sourceIn = Math.max(0, copy.sourceIn + clampedDelta / fps);
      }
      return copy;
    });

    useTimelineStore.getState().setClips(nextClips);

    return {
      dropTargetTrackId: target.trackId,
      targetFrame: target.startFrame + clampedDelta,
      snapDeltaFrames,
      modifierKeys,
    };
  }
}

export const timelineDragController = new StudioTimelineDragController();
export default timelineDragController;
