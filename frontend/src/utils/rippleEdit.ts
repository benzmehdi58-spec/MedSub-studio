import type { GapSpan, TimelineClip, TimelineTrack } from "../types/clip";

export interface FrameInterval {
  start: number;
  end: number;
}

export interface RippleDeleteDetails {
  clips: TimelineClip[];
  removedClipIds: string[];
  skippedLockedIds: string[];
  mergedIntervals: FrameInterval[];
}

function cloneNestedValue<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneNestedValue(item)) as unknown as T;
  }
  const result: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    result[key] = cloneNestedValue(val);
  }
  return result as T;
}

/**
 * Deep-clones a TimelineClip so pure edit calculations and command snapshots
 * never mutate caller state or share nested object references.
 */
export function cloneTimelineClip(clip: TimelineClip): TimelineClip {
  const copy: TimelineClip = { ...clip };
  if (clip.transform) copy.transform = { ...clip.transform };
  if (clip.visualAdjustments) {
    copy.visualAdjustments = { ...clip.visualAdjustments };
  }
  if (clip.keyframes) {
    copy.keyframes = clip.keyframes.map((track) => ({
      property: track.property,
      keyframes: track.keyframes.map((pt) => ({ ...pt })),
    }));
  }
  if (clip.effects) {
    copy.effects = clip.effects.map((ef) => ({
      ...ef,
      parameters: { ...ef.parameters },
    }));
  }
  if (clip.cueData !== undefined) {
    copy.cueData = cloneNestedValue(clip.cueData);
  }
  return copy;
}

/**
 * Merges overlapping or contiguous half-open intervals `[start, end)`.
 */
export function mergeFrameIntervals(intervals: FrameInterval[]): FrameInterval[] {
  const valid = intervals
    .map((iv) => ({
      start: Math.max(0, Math.round(iv.start)),
      end: Math.max(0, Math.round(iv.end)),
    }))
    .filter((iv) => iv.end > iv.start)
    .sort((a, b) => (a.start !== b.start ? a.start - b.start : a.end - b.end));

  if (valid.length === 0) return [];

  const merged: FrameInterval[] = [{ ...valid[0] }];
  for (let i = 1; i < valid.length; i += 1) {
    const curr = valid[i];
    const last = merged[merged.length - 1];
    if (curr.start <= last.end) {
      last.end = Math.max(last.end, curr.end);
    } else {
      merged.push({ ...curr });
    }
  }
  return merged;
}

/**
 * Applies left-shift intervals cleanly per eligible unlocked track, preventing
 * shifts below frame 0 and preventing newly introduced overlaps on any track.
 */
function applyLeftIntervalShifts(
  tracks: TimelineTrack[],
  remainingClips: TimelineClip[],
  mergedIntervals: FrameInterval[],
  eligibleTrackIds: Set<string>,
): TimelineClip[] {
  if (mergedIntervals.length === 0 || eligibleTrackIds.size === 0) {
    return remainingClips.map(cloneTimelineClip);
  }

  const trackMap = new Map(tracks.map((t) => [t.id, t]));
  const clipsByTrack = new Map<string, TimelineClip[]>();

  for (const clip of remainingClips) {
    if (!eligibleTrackIds.has(clip.trackId)) continue;
    const track = trackMap.get(clip.trackId);
    if (track?.locked) continue;
    const list = clipsByTrack.get(clip.trackId) ?? [];
    list.push(clip);
    clipsByTrack.set(clip.trackId, list);
  }

  const updatedPositions = new Map<string, { startFrame: number; endFrame: number }>();

  for (const [, trackClips] of clipsByTrack.entries()) {
    const sorted = [...trackClips].sort((a, b) => {
      if (a.startFrame !== b.startFrame) return a.startFrame - b.startFrame;
      if (a.endFrame !== b.endFrame) return a.endFrame - b.endFrame;
      return a.id.localeCompare(b.id);
    });

    let nonOverlapBarrier = 0;
    const activeEntries: Array<{ origEnd: number; placedEnd: number }> = [];

    for (const clip of sorted) {
      let writeIdx = 0;
      for (let i = 0; i < activeEntries.length; i += 1) {
        const entry = activeEntries[i];
        if (entry.origEnd <= clip.startFrame) {
          if (entry.placedEnd > nonOverlapBarrier) {
            nonOverlapBarrier = entry.placedEnd;
          }
        } else {
          activeEntries[writeIdx] = entry;
          writeIdx += 1;
        }
      }
      activeEntries.length = writeIdx;

      let totalShift = 0;
      for (const iv of mergedIntervals) {
        if (clip.startFrame >= iv.end) {
          totalShift += iv.end - iv.start;
        }
      }

      const duration = Math.max(1, clip.endFrame - clip.startFrame);
      const desiredStart = Math.max(0, clip.startFrame - totalShift);
      const nextStart =
        totalShift > 0 ? Math.max(desiredStart, nonOverlapBarrier) : clip.startFrame;
      const nextEnd = nextStart + duration;

      activeEntries.push({ origEnd: clip.endFrame, placedEnd: nextEnd });
      updatedPositions.set(clip.id, { startFrame: nextStart, endFrame: nextEnd });
    }
  }

  return remainingClips.map((clip) => {
    const cloned = cloneTimelineClip(clip);
    const nextPos = updatedPositions.get(clip.id);
    if (nextPos) {
      cloned.startFrame = nextPos.startFrame;
      cloned.endFrame = nextPos.endFrame;
    }
    return cloned;
  });
}

/**
 * Pure sync-locked ripple delete returning both the resulting clip array
 * and metadata about removed / skipped-locked clips.
 */
export function computeRippleDeleteDetailed(
  tracks: TimelineTrack[],
  clips: TimelineClip[],
  deleteClipIds: string[],
): RippleDeleteDetails {
  if (deleteClipIds.length === 0) {
    return {
      clips: clips.map(cloneTimelineClip),
      removedClipIds: [],
      skippedLockedIds: [],
      mergedIntervals: [],
    };
  }

  const targetIds = new Set(deleteClipIds);
  const trackMap = new Map(tracks.map((t) => [t.id, t]));

  const removedClipIds: string[] = [];
  const skippedLockedIds: string[] = [];
  const removedIntervals: FrameInterval[] = [];
  const deletedTrackIds = new Set<string>();
  const removedSet = new Set<string>();

  for (const clip of clips) {
    if (!targetIds.has(clip.id)) continue;
    const track = trackMap.get(clip.trackId);
    if (track?.locked) {
      skippedLockedIds.push(clip.id);
      continue;
    }
    removedSet.add(clip.id);
    removedClipIds.push(clip.id);
    deletedTrackIds.add(clip.trackId);
    removedIntervals.push({ start: clip.startFrame, end: clip.endFrame });
  }

  if (removedClipIds.length === 0) {
    return {
      clips: clips.map(cloneTimelineClip),
      removedClipIds,
      skippedLockedIds,
      mergedIntervals: [],
    };
  }

  const mergedIntervals = mergeFrameIntervals(removedIntervals);
  const eligibleTrackIds = new Set<string>();

  for (const track of tracks) {
    if (track.locked) continue;
    if (track.syncLock || deletedTrackIds.has(track.id)) {
      eligibleTrackIds.add(track.id);
    }
  }
  for (const trackId of deletedTrackIds) {
    const track = trackMap.get(trackId);
    if (!track?.locked) {
      eligibleTrackIds.add(trackId);
    }
  }

  const remainingClips = clips.filter((c) => !removedSet.has(c.id));
  const nextClips = applyLeftIntervalShifts(
    tracks,
    remainingClips,
    mergedIntervals,
    eligibleTrackIds,
  );

  return {
    clips: nextClips,
    removedClipIds,
    skippedLockedIds,
    mergedIntervals,
  };
}

/**
 * Pure sync-locked ripple delete (does NOT mutate input arrays).
 * Skips clips on `track.locked === true`. Shifts downstream clips on unlocked
 * tracks where `track.syncLock === true` OR the track directly had a clip deleted.
 */
export function computeRippleDelete(
  tracks: TimelineTrack[],
  clips: TimelineClip[],
  deleteClipIds: string[],
): TimelineClip[] {
  return computeRippleDeleteDetailed(tracks, clips, deleteClipIds).clips;
}

/**
 * Detects gaps on a single track, including any leading gap if the earliest clip
 * begins after frame 0.
 */
export function detectTrackGaps(
  clips: TimelineClip[],
  trackId: string,
): GapSpan[] {
  const trackClips = clips
    .filter((c) => c.trackId === trackId)
    .sort((a, b) => {
      if (a.startFrame !== b.startFrame) return a.startFrame - b.startFrame;
      return a.endFrame - b.endFrame;
    });

  if (trackClips.length === 0) return [];

  const gaps: GapSpan[] = [];
  if (trackClips[0].startFrame > 0) {
    gaps.push({
      trackId,
      startFrame: 0,
      endFrame: trackClips[0].startFrame,
      durationFrames: trackClips[0].startFrame,
    });
  }

  let maxEnd = trackClips[0].endFrame;
  for (let i = 1; i < trackClips.length; i += 1) {
    const clip = trackClips[i];
    if (clip.startFrame > maxEnd) {
      gaps.push({
        trackId,
        startFrame: maxEnd,
        endFrame: clip.startFrame,
        durationFrames: clip.startFrame - maxEnd,
      });
    }
    if (clip.endFrame > maxEnd) {
      maxEnd = clip.endFrame;
    }
  }

  return gaps;
}

/**
 * Closes a specific gap `[gapStartFrame, gapEndFrame)` on `trackId`.
 * If `syncLock` is enabled on `trackId`, shifts synced unlocked tracks identically
 * where safe (preventing overlaps and shifts below frame 0).
 */
export function computeCloseGap(
  tracks: TimelineTrack[],
  clips: TimelineClip[],
  trackId: string,
  gapStartFrame: number,
  gapEndFrame: number,
): TimelineClip[] {
  const targetTrack = tracks.find((t) => t.id === trackId);
  if (!targetTrack || targetTrack.locked) {
    return clips.map(cloneTimelineClip);
  }

  const gapStart = Math.max(0, Math.round(gapStartFrame));
  const gapEnd = Math.max(gapStart, Math.round(gapEndFrame));
  if (gapEnd <= gapStart) {
    return clips.map(cloneTimelineClip);
  }

  // Verify the requested span is genuinely empty on the target track.
  const hasIntersectingClipOnTarget = clips.some(
    (c) =>
      c.trackId === trackId && c.startFrame < gapEnd && c.endFrame > gapStart,
  );
  if (hasIntersectingClipOnTarget) {
    return clips.map(cloneTimelineClip);
  }

  const hasDownstreamOnTarget = clips.some(
    (c) => c.trackId === trackId && c.startFrame >= gapEnd,
  );
  if (!hasDownstreamOnTarget) {
    return clips.map(cloneTimelineClip);
  }

  const eligibleTrackIds = new Set<string>([trackId]);
  if (targetTrack.syncLock) {
    for (const track of tracks) {
      if (!track.locked && track.syncLock) {
        eligibleTrackIds.add(track.id);
      }
    }
  }

  return applyLeftIntervalShifts(
    tracks,
    clips,
    [{ start: gapStart, end: gapEnd }],
    eligibleTrackIds,
  );
}

/**
 * Opens space at `insertAtFrame` across multiple target tracks (and synced unlocked
 * tracks if any target track has `syncLock === true`) for Premiere Insert (`,`).
 */
export function computeInsertRippleMulti(
  tracks: TimelineTrack[],
  clips: TimelineClip[],
  targetTrackIds: string[],
  insertAtFrame: number,
  insertDurationFrames: number,
): TimelineClip[] {
  const at = Math.max(0, Math.round(insertAtFrame));
  const dur = Math.max(0, Math.round(insertDurationFrames));
  if (dur <= 0 || targetTrackIds.length === 0) {
    return clips.map(cloneTimelineClip);
  }

  const trackMap = new Map(tracks.map((t) => [t.id, t]));
  const eligibleTrackIds = new Set<string>();
  let anyTargetSyncLocked = false;

  for (const tid of targetTrackIds) {
    const track = trackMap.get(tid);
    if (track && !track.locked) {
      eligibleTrackIds.add(tid);
      if (track.syncLock) {
        anyTargetSyncLocked = true;
      }
    }
  }

  if (eligibleTrackIds.size === 0) {
    return clips.map(cloneTimelineClip);
  }

  if (anyTargetSyncLocked) {
    for (const track of tracks) {
      if (!track.locked && track.syncLock) {
        eligibleTrackIds.add(track.id);
      }
    }
  }

  return clips.map((clip) => {
    const cloned = cloneTimelineClip(clip);
    if (eligibleTrackIds.has(clip.trackId) && clip.startFrame >= at) {
      cloned.startFrame += dur;
      cloned.endFrame += dur;
    }
    return cloned;
  });
}

/**
 * Opens space at `insertAtFrame` on `targetTrackId` (and synced unlocked tracks
 * if `targetTrack.syncLock === true`) for Premiere Insert (`,`).
 */
export function computeInsertRipple(
  tracks: TimelineTrack[],
  clips: TimelineClip[],
  targetTrackId: string,
  insertAtFrame: number,
  insertDurationFrames: number,
): TimelineClip[] {
  return computeInsertRippleMulti(
    tracks,
    clips,
    [targetTrackId],
    insertAtFrame,
    insertDurationFrames,
  );
}
