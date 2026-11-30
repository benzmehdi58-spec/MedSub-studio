import { beforeEach, describe, expect, it } from "vitest";
import {
  MAX_HISTORY_SIZE,
  useHistoryStore,
} from "../src/store/historyStore";
import { useNavigationStore } from "../src/store/navigationStore";
import {
  createDefaultSequence,
  useSequenceStore,
} from "../src/store/sequenceStore";
import { useTimelineStore } from "../src/store/timelineStore";
import {
  MAX_NESTED_SEQUENCE_DEPTH,
  createTimelineClip,
  evaluateKeyframeTracks,
  evaluateSettledKeyframes,
  validateNestedSequenceReference,
  type Sequence,
  type TimelineClip,
  type TimelineTrack,
} from "../src/types/clip";
import {
  addClipKeyframe,
  closeGap,
  commitDragTransaction,
  copySelection,
  cutSelection,
  deleteSelectedOrIds,
  detectTrackGapsForTrack,
  duplicateSelection,
  editingEngine,
  insertClipsAtFrame,
  insertNestedSequenceClip,
  moveClips,
  overwriteClipsAtFrame,
  pasteAtPlayhead,
  removeClipKeyframe,
  rippleDeleteClips,
  rollEdit,
  setClipEffect,
  setClipEnabled,
  slideEdit,
  slipEdit,
  splitClipsAtFrame,
  toggleGroupSelection,
  toggleLinkSelection,
  trimClip,
} from "../src/services/editingEngine";
import {
  cloneTimelineClip,
  computeCloseGap,
  computeInsertRipple,
  computeRippleDelete,
  detectTrackGaps,
} from "../src/utils/rippleEdit";

function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeTracksFixture(): TimelineTrack[] {
  return [
    {
      id: "trk_v_speaker",
      type: "video",
      kind: "speaker",
      name: "Speaker (V1)",
      index: 0,
      height: 54,
      locked: false,
      hidden: false,
      muted: false,
      solo: false,
      syncLock: true,
      targeted: true,
    },
    {
      id: "trk_v_broll",
      type: "video",
      kind: "broll",
      name: "B-Roll (V2)",
      index: 1,
      height: 44,
      locked: false,
      hidden: false,
      muted: false,
      solo: false,
      syncLock: true,
      targeted: false,
    },
    {
      id: "trk_v_locked",
      type: "video",
      kind: "overlay",
      name: "Locked Overlay (V3)",
      index: 2,
      height: 40,
      locked: true,
      hidden: false,
      muted: false,
      solo: false,
      syncLock: true,
      targeted: false,
    },
    {
      id: "trk_v_subtitle",
      type: "subtitle",
      kind: "subtitle",
      name: "Subtitles (S1)",
      index: 3,
      height: 44,
      locked: false,
      hidden: false,
      muted: false,
      solo: false,
      syncLock: true,
      targeted: true,
    },
    {
      id: "trk_a_voice",
      type: "audio",
      kind: "voice",
      name: "Voice (A1)",
      index: 4,
      height: 56,
      locked: false,
      hidden: false,
      muted: false,
      solo: false,
      syncLock: true,
      targeted: true,
    },
    {
      id: "trk_a_music",
      type: "audio",
      kind: "music",
      name: "Music (A2 - Unsynced)",
      index: 5,
      height: 44,
      locked: false,
      hidden: false,
      muted: false,
      solo: false,
      syncLock: false,
      targeted: false,
    },
  ];
}

function makeClipsFixture(): TimelineClip[] {
  return [
    createTimelineClip({
      id: "clip_v1_a",
      trackId: "trk_v_speaker",
      name: "Speaker Intro",
      startFrame: 0,
      endFrame: 60,
      sourceIn: 0.5,
      sourceOut: 2.5,
      totalDurationSeconds: 10,
      mediaType: "video",
      linkGroupId: "lg_av_1",
    }),
    createTimelineClip({
      id: "clip_v1_b",
      trackId: "trk_v_speaker",
      name: "Speaker Mid",
      startFrame: 60,
      endFrame: 120,
      sourceIn: 1.0,
      sourceOut: 3.0,
      totalDurationSeconds: 10,
      mediaType: "video",
    }),
    createTimelineClip({
      id: "clip_v1_c",
      trackId: "trk_v_speaker",
      name: "Speaker Outro",
      startFrame: 120,
      endFrame: 180,
      sourceIn: 1.0,
      sourceOut: 3.0,
      totalDurationSeconds: 10,
      mediaType: "video",
    }),
    createTimelineClip({
      id: "clip_broll_1",
      trackId: "trk_v_broll",
      name: "B-Roll Cut 1",
      startFrame: 30,
      endFrame: 90,
      sourceIn: 0.5,
      sourceOut: 2.5,
      totalDurationSeconds: 8,
      mediaType: "video",
    }),
    createTimelineClip({
      id: "clip_broll_2",
      trackId: "trk_v_broll",
      name: "B-Roll Cut 2",
      startFrame: 110,
      endFrame: 170,
      sourceIn: 0.5,
      sourceOut: 2.5,
      totalDurationSeconds: 8,
      mediaType: "video",
    }),
    createTimelineClip({
      id: "clip_locked_1",
      trackId: "trk_v_locked",
      name: "Locked Watermark",
      startFrame: 0,
      endFrame: 180,
      sourceIn: 0,
      sourceOut: 6,
      totalDurationSeconds: 6,
      mediaType: "image",
    }),
    createTimelineClip({
      id: "clip_sub_1",
      trackId: "trk_v_subtitle",
      name: "Hello dark world",
      startFrame: 0,
      endFrame: 90,
      sourceIn: 0,
      sourceOut: 3,
      totalDurationSeconds: 3,
      mediaType: "subtitle",
      cueData: {
        start: 0,
        end: 3,
        text: "Hello dark world",
        words: [
          { word: "Hello", start: 0.0, end: 0.9 },
          { word: "dark", start: 0.9, end: 1.8 },
          { word: "world", start: 1.8, end: 3.0 },
        ],
      },
    }),
    createTimelineClip({
      id: "clip_a1_a",
      trackId: "trk_a_voice",
      name: "Voice Intro",
      startFrame: 0,
      endFrame: 60,
      sourceIn: 0.5,
      sourceOut: 2.5,
      totalDurationSeconds: 10,
      mediaType: "audio",
      linkGroupId: "lg_av_1",
    }),
    createTimelineClip({
      id: "clip_a1_b",
      trackId: "trk_a_voice",
      name: "Voice Mid",
      startFrame: 60,
      endFrame: 150,
      sourceIn: 1.0,
      sourceOut: 4.0,
      totalDurationSeconds: 10,
      mediaType: "audio",
    }),
    createTimelineClip({
      id: "clip_music_1",
      trackId: "trk_a_music",
      name: "Music Bed",
      startFrame: 40,
      endFrame: 160,
      sourceIn: 0.5,
      sourceOut: 4.5,
      totalDurationSeconds: 12,
      mediaType: "audio",
    }),
  ];
}

function resetStoresWithFixture(): Sequence {
  const seq = createDefaultSequence({
    id: "seq_test",
    name: "Test Sequence",
    config: {
      id: "seq_test",
      name: "Test Sequence",
      aspectRatio: "9:16",
      width: 1080,
      height: 1920,
      fps: 30,
      sampleRate: 48000,
      timecodeDropFrame: false,
      totalDurationFrames: 180,
    },
    tracks: makeTracksFixture(),
    clips: makeClipsFixture(),
    markers: [],
  });

  useHistoryStore.getState().clearHistory();
  useSequenceStore.getState().loadSequences([seq], seq.id);
  useTimelineStore.getState().setClipboard(null);
  useTimelineStore.getState().selectClips([]);
  useNavigationStore.getState().setPlayheadFrame(0);
  return seq;
}

describe("Command Pattern History Reversibility & Editing Engine", () => {
  beforeEach(() => {
    resetStoresWithFixture();
  });

  it("executes N=40 seeded random operations across all edit modes then 40 undos with 100% bit-for-bit restoration", () => {
    const rng = createMulberry32(20261113);
    const initialClips = useTimelineStore.getState().clips.map(cloneTimelineClip);

    const TARGET_COMMITS = 40;
    let committedCount = 0;
    let lockedRejectionCount = 0;
    let attempts = 0;

    const opTypes = [
      "move",
      "trimStart",
      "trimEnd",
      "roll",
      "slip",
      "slide",
      "razor",
      "rippleDelete",
      "closeGap",
      "toggleLink",
      "copyPaste",
      "overwrite",
      "lockedReject",
    ] as const;

    while (committedCount < TARGET_COMMITS && attempts < 800) {
      attempts += 1;
      const tracks = useTimelineStore.getState().tracks;
      const clips = useTimelineStore.getState().clips;
      const unlockedTrackIds = new Set(
        tracks.filter((t) => !t.locked).map((t) => t.id),
      );
      const unlockedClips = clips.filter((c) => unlockedTrackIds.has(c.trackId));
      const lockedClips = clips.filter((c) => !unlockedTrackIds.has(c.trackId));
      if (unlockedClips.length === 0) break;

      const pickUnlocked = () =>
        unlockedClips[Math.floor(rng() * unlockedClips.length)];
      const op = opTypes[Math.floor(rng() * opTypes.length)];

      let resOk = false;

      switch (op) {
        case "move": {
          const c = pickUnlocked();
          const delta = Math.floor(rng() * 31) - 15;
          const altKey = rng() < 0.35;
          const r = moveClips([c.id], delta, undefined, { altKey });
          resOk = r.ok;
          break;
        }
        case "trimStart": {
          const c = pickUnlocked();
          const delta = Math.floor(rng() * 17) - 8;
          const r = trimClip(c.id, "START", c.startFrame + delta, {
            ripple: rng() < 0.25,
          });
          resOk = r.ok;
          break;
        }
        case "trimEnd": {
          const c = pickUnlocked();
          const delta = Math.floor(rng() * 17) - 8;
          const r = trimClip(c.id, "END", c.endFrame + delta, {
            ripple: rng() < 0.25,
          });
          resOk = r.ok;
          break;
        }
        case "roll": {
          const adjPairs: Array<[TimelineClip, TimelineClip]> = [];
          for (const trk of tracks.filter((t) => !t.locked)) {
            const trkClips = clips
              .filter((c) => c.trackId === trk.id)
              .sort((a, b) => a.startFrame - b.startFrame);
            for (let i = 0; i < trkClips.length - 1; i += 1) {
              if (trkClips[i].endFrame === trkClips[i + 1].startFrame) {
                adjPairs.push([trkClips[i], trkClips[i + 1]]);
              }
            }
          }
          if (adjPairs.length > 0) {
            const [l, rClip] = adjPairs[Math.floor(rng() * adjPairs.length)];
            const delta = Math.floor(rng() * 13) - 6;
            const r = rollEdit(l.id, rClip.id, l.endFrame + delta);
            resOk = r.ok;
          }
          break;
        }
        case "slip": {
          const c = pickUnlocked();
          const deltaSec = (Math.floor(rng() * 11) - 5) * 0.1;
          const r = slipEdit(c.id, deltaSec);
          resOk = r.ok;
          break;
        }
        case "slide": {
          const c = pickUnlocked();
          const delta = Math.floor(rng() * 11) - 5;
          const r = slideEdit(c.id, delta);
          resOk = r.ok;
          break;
        }
        case "razor": {
          const c = pickUnlocked();
          const span = c.endFrame - c.startFrame;
          if (span >= 4) {
            const splitF =
              c.startFrame + 1 + Math.floor(rng() * (span - 2));
            const r = splitClipsAtFrame(splitF, [c.trackId]);
            resOk = r.ok;
          }
          break;
        }
        case "rippleDelete": {
          if (unlockedClips.length > 3) {
            const c = pickUnlocked();
            const r = rippleDeleteClips([c.id]);
            resOk = r.ok;
          }
          break;
        }
        case "closeGap": {
          const gapCandidates = tracks
            .filter((t) => !t.locked)
            .flatMap((t) => detectTrackGapsForTrack(t.id));
          if (gapCandidates.length > 0) {
            const g = gapCandidates[Math.floor(rng() * gapCandidates.length)];
            const r = closeGap(g.trackId, g.startFrame, g.endFrame);
            resOk = r.ok;
          }
          break;
        }
        case "toggleLink": {
          if (unlockedClips.length >= 2) {
            const c1 = unlockedClips[Math.floor(rng() * unlockedClips.length)];
            const c2 = unlockedClips[Math.floor(rng() * unlockedClips.length)];
            if (c1.id !== c2.id) {
              const r = toggleLinkSelection([c1.id, c2.id]);
              resOk = r.ok;
            }
          }
          break;
        }
        case "copyPaste": {
          const c = pickUnlocked();
          copySelection([c.id]);
          const targetFrame = Math.floor(rng() * 200);
          useNavigationStore.getState().setPlayheadFrame(targetFrame);
          const r = pasteAtPlayhead(c.trackId);
          resOk = r.ok;
          break;
        }
        case "overwrite": {
          const targetTrack = tracks.find(
            (t) => !t.locked && t.type === "video",
          );
          if (targetTrack) {
            const owStart = Math.floor(rng() * 140);
            const owClip = createTimelineClip({
              id: `ow_src_${attempts}`,
              trackId: targetTrack.id,
              name: "Overwrite Block",
              startFrame: 0,
              endFrame: 20,
              sourceIn: 0,
              sourceOut: 20 / 30,
              totalDurationSeconds: 4,
              mediaType: "video",
            });
            const r = overwriteClipsAtFrame([owClip], owStart, targetTrack.id);
            resOk = r.ok;
          }
          break;
        }
        case "lockedReject": {
          if (lockedClips.length > 0) {
            const lc = lockedClips[0];
            const stackBefore = useHistoryStore.getState().undoStack.length;
            const clipsBefore = useTimelineStore
              .getState()
              .clips.map(cloneTimelineClip);

            const rMove = moveClips([lc.id], 15);
            expect(rMove).toEqual({ ok: false, reason: "track_locked" });

            const rTrim = trimClip(lc.id, "END", lc.endFrame - 10);
            expect(rTrim).toEqual({ ok: false, reason: "track_locked" });

            const rSplit = splitClipsAtFrame(30, [lc.trackId]);
            expect(rSplit).toEqual({ ok: false, reason: "track_locked" });

            const rRipple = rippleDeleteClips([lc.id]);
            expect(rRipple).toEqual({ ok: false, reason: "track_locked" });

            expect(useHistoryStore.getState().undoStack.length).toBe(stackBefore);
            expect(useTimelineStore.getState().clips).toEqual(clipsBefore);
            lockedRejectionCount += 1;
          }
          break;
        }
      }

      if (resOk) {
        committedCount += 1;
      }
    }

    expect(committedCount).toBe(TARGET_COMMITS);
    expect(lockedRejectionCount).toBeGreaterThan(0);
    expect(useHistoryStore.getState().undoStack.length).toBe(TARGET_COMMITS);

    const postOpsClips = useTimelineStore.getState().clips.map(cloneTimelineClip);

    // Undo all 40 operations -> 100% bit-for-bit equality with initialClips
    for (let i = 0; i < TARGET_COMMITS; i += 1) {
      useHistoryStore.getState().undo();
    }

    expect(useHistoryStore.getState().canUndo).toBe(false);
    expect(useTimelineStore.getState().clips).toEqual(initialClips);

    // Redo all 40 operations -> matches postOpsClips bit-for-bit
    for (let i = 0; i < TARGET_COMMITS; i += 1) {
      useHistoryStore.getState().redo();
    }

    expect(useHistoryStore.getState().canRedo).toBe(false);
    expect(useTimelineStore.getState().clips).toEqual(postOpsClips);

    // Undo all 40 again -> back to initialClips
    for (let i = 0; i < TARGET_COMMITS; i += 1) {
      useHistoryStore.getState().undo();
    }
    expect(useTimelineStore.getState().clips).toEqual(initialClips);
  });

  it("caps undo history strictly at MAX_HISTORY_SIZE = 50 when >50 sequential commands are committed", () => {
    const TOTAL_COMMANDS = 65;
    for (let i = 0; i < TOTAL_COMMANDS; i += 1) {
      const res = moveClips(["clip_v1_b"], 1);
      expect(res.ok).toBe(true);
    }

    const hist = useHistoryStore.getState();
    expect(hist.undoStack.length).toBe(MAX_HISTORY_SIZE);
    expect(MAX_HISTORY_SIZE).toBe(50);

    const after65 = useTimelineStore
      .getState()
      .clips.find((c) => c.id === "clip_v1_b");
    expect(after65?.startFrame).toBe(60 + TOTAL_COMMANDS);

    // Undo all 50 retained commands -> stops cleanly at step (65 - 50) = 15
    for (let i = 0; i < MAX_HISTORY_SIZE; i += 1) {
      useHistoryStore.getState().undo();
    }
    expect(useHistoryStore.getState().canUndo).toBe(false);
    const after50Undos = useTimelineStore
      .getState()
      .clips.find((c) => c.id === "clip_v1_b");
    expect(after50Undos?.startFrame).toBe(60 + (TOTAL_COMMANDS - MAX_HISTORY_SIZE));

    // Extra undo is a safe no-op
    useHistoryStore.getState().undo();
    expect(
      useTimelineStore.getState().clips.find((c) => c.id === "clip_v1_b")
        ?.startFrame,
    ).toBe(75);
  });

  it("coalesces 60Hz drag mutations via commit-on-pointer-up into 1 atomic undo step", () => {
    const initialSnapshot = editingEngine.cloneClips(
      useTimelineStore.getState().clips,
    );

    // Simulate 60 intermediate frames during drag with skipHistory: true
    for (let step = 1; step <= 60; step += 1) {
      const res = moveClips(["clip_broll_1"], 1, undefined, {
        skipHistory: true,
      });
      expect(res.ok).toBe(true);
      expect(useHistoryStore.getState().undoStack.length).toBe(0);
    }

    const moved = useTimelineStore
      .getState()
      .clips.find((c) => c.id === "clip_broll_1");
    expect(moved?.startFrame).toBe(90);

    // Commit on pointer up
    const commitRes = commitDragTransaction(initialSnapshot, "Move B-Roll Clip");
    expect(commitRes.ok).toBe(true);
    expect(useHistoryStore.getState().undoStack.length).toBe(1);

    // 1 undo reverts the entire 60-step drag
    useHistoryStore.getState().undo();
    expect(useTimelineStore.getState().clips).toEqual(initialSnapshot);
    expect(useHistoryStore.getState().canUndo).toBe(false);

    // Zero-delta drag commit is a no-op and adds 0 history entries
    const noOpCommit = commitDragTransaction(initialSnapshot, "No-op Drag");
    expect(noOpCommit).toEqual({ ok: false, reason: "no_op" });
    expect(useHistoryStore.getState().undoStack.length).toBe(0);
  });
});

describe("Agent 3 Core Editing Invariants (Ripple, Razor, Trim/Roll/Slip/Slide, Links, Clipboard, Keyframes, Nesting)", () => {
  beforeEach(() => {
    resetStoresWithFixture();
  });

  it("computeRippleDelete shifts synced unlocked tracks, leaves unsynced tracks fixed, skips locked tracks, and avoids overlaps", () => {
    const tracks = makeTracksFixture();
    const clips = makeClipsFixture();

    const next = computeRippleDelete(tracks, clips, ["clip_v1_a", "clip_a1_a"]);

    // Deleted clips removed
    expect(next.some((c) => c.id === "clip_v1_a")).toBe(false);
    expect(next.some((c) => c.id === "clip_a1_a")).toBe(false);

    // Downstream clips on sync-locked tracks shift left by 60 (merged interval [0, 60], NOT 120!)
    expect(next.find((c) => c.id === "clip_v1_b")?.startFrame).toBe(0);
    expect(next.find((c) => c.id === "clip_v1_c")?.startFrame).toBe(60);
    expect(next.find((c) => c.id === "clip_a1_b")?.startFrame).toBe(0);
    // clip_broll_1 [30, 90] stays stationary, so clip_broll_2 clamps at 90 (preventing overlap!)
    expect(next.find((c) => c.id === "clip_broll_2")?.startFrame).toBe(90);
    expect(next.find((c) => c.id === "clip_broll_2")?.endFrame).toBe(150);

    // Unsynced music track stays FIXED!
    expect(next.find((c) => c.id === "clip_music_1")?.startFrame).toBe(40);
    expect(next.find((c) => c.id === "clip_music_1")?.endFrame).toBe(160);

    // Unobstructed synced clip shifts full interval duration
    const noOverlapClips = clips.filter((c) => c.id !== "clip_broll_1");
    const unobstructedNext = computeRippleDelete(tracks, noOverlapClips, [
      "clip_v1_a",
      "clip_a1_a",
    ]);
    expect(
      unobstructedNext.find((c) => c.id === "clip_broll_2")?.startFrame,
    ).toBe(50);

    // Locked track clip skipped even if explicitly passed
    const lockedAttempt = computeRippleDelete(tracks, clips, ["clip_locked_1"]);
    expect(lockedAttempt).toEqual(clips);

    // Gap detection and closeGap
    const brollGaps = detectTrackGaps(clips, "trk_v_broll");
    expect(brollGaps).toEqual([
      { trackId: "trk_v_broll", startFrame: 0, endFrame: 30, durationFrames: 30 },
      { trackId: "trk_v_broll", startFrame: 90, endFrame: 110, durationFrames: 20 },
    ]);

    const closed = computeCloseGap(tracks, clips, "trk_v_broll", 90, 110);
    expect(closed.find((c) => c.id === "clip_broll_2")?.startFrame).toBe(90);
    // clip_v1_b [60, 120] prevents clip_v1_c [120, 180] from overlapping
    expect(closed.find((c) => c.id === "clip_v1_c")?.startFrame).toBe(120);
    expect(closed.find((c) => c.id === "clip_music_1")?.startFrame).toBe(40);

    // When synced track has a gap allowing safe shift, synced downstream clip shifts identically
    const clipsWithSyncedGap = clips.map((c) =>
      c.id === "clip_v1_b" ? { ...c, endFrame: 90 } : c,
    );
    const closedSynced = computeCloseGap(
      tracks,
      clipsWithSyncedGap,
      "trk_v_broll",
      90,
      110,
    );
    expect(closedSynced.find((c) => c.id === "clip_broll_2")?.startFrame).toBe(90);
    expect(closedSynced.find((c) => c.id === "clip_v1_c")?.startFrame).toBe(100);
    expect(closedSynced.find((c) => c.id === "clip_music_1")?.startFrame).toBe(40);

    // Insert ripple
    const inserted = computeInsertRipple(tracks, clips, "trk_v_speaker", 60, 25);
    expect(inserted.find((c) => c.id === "clip_v1_b")?.startFrame).toBe(85);
    expect(inserted.find((c) => c.id === "clip_music_1")?.startFrame).toBe(40);
  });

  it("splitClipsAtFrame splits targeted unlocked tracks continuously and splits subtitle cueData words", () => {
    // Frame 45 is inside clip_v1_a (targeted), clip_sub_1 (targeted), clip_a1_a (targeted),
    // and clip_broll_1 (NOT targeted), clip_locked_1 (locked & NOT targeted), clip_music_1 (NOT targeted)
    const res = splitClipsAtFrame(45);
    expect(res.ok).toBe(true);
    expect(res.affectedClipIds).toEqual(["clip_v1_a", "clip_sub_1", "clip_a1_a"]);
    expect(res.createdClipIds?.length).toBe(3);

    const clips = useTimelineStore.getState().clips;
    const leftV1 = clips.find((c) => c.id === "clip_v1_a")!;
    const rightV1 = clips.find(
      (c) => c.trackId === "trk_v_speaker" && c.startFrame === 45,
    )!;
    const expectedSplitSource = (45 - 0) / 30 + 0.5;
    expect(leftV1.endFrame).toBe(45);
    expect(leftV1.sourceOut).toBeCloseTo(expectedSplitSource, 8);
    expect(rightV1.sourceIn).toBeCloseTo(expectedSplitSource, 8);
    expect(rightV1.endFrame).toBe(60);

    // Subtitle words split cleanly at 45/30 = 1.5s
    const leftSub = clips.find((c) => c.id === "clip_sub_1")!;
    const rightSub = clips.find(
      (c) => c.trackId === "trk_v_subtitle" && c.startFrame === 45,
    )!;
    expect(leftSub.cueData.text).toBe("Hello dark");
    expect(rightSub.cueData.text).toBe("world");

    // Non-targeted broll and locked track were untouched
    expect(clips.filter((c) => c.trackId === "trk_v_broll").length).toBe(2);
    expect(clips.filter((c) => c.trackId === "trk_v_locked").length).toBe(1);

    // Reject split at clip edge
    const edgeReject = splitClipsAtFrame(0, ["trk_v_speaker"]);
    expect(edgeReject.ok).toBe(false);
  });

  it("supports linked/grouped editing with Alt override, Ctrl+L/Ctrl+G, and clipboard Insert/Overwrite", () => {
    // Linked clip_v1_a + clip_a1_a move together
    expect(moveClips(["clip_v1_a"], 10).ok).toBe(true);
    expect(
      useTimelineStore.getState().clips.find((c) => c.id === "clip_a1_a")
        ?.startFrame,
    ).toBe(10);

    // Alt override moves only clip_v1_a
    expect(moveClips(["clip_v1_a"], 5, undefined, { altKey: true }).ok).toBe(
      true,
    );
    expect(
      useTimelineStore.getState().clips.find((c) => c.id === "clip_v1_a")
        ?.startFrame,
    ).toBe(15);
    expect(
      useTimelineStore.getState().clips.find((c) => c.id === "clip_a1_a")
        ?.startFrame,
    ).toBe(10);

    // Group & ungroup (Ctrl+G)
    expect(toggleGroupSelection(["clip_broll_1", "clip_broll_2"]).ok).toBe(true);
    const g1 = useTimelineStore
      .getState()
      .clips.find((c) => c.id === "clip_broll_1")?.groupId;
    const g2 = useTimelineStore
      .getState()
      .clips.find((c) => c.id === "clip_broll_2")?.groupId;
    expect(g1).toBeTruthy();
    expect(g1).toBe(g2);

    expect(toggleGroupSelection(["clip_broll_1", "clip_broll_2"]).ok).toBe(true);
    expect(
      useTimelineStore.getState().clips.find((c) => c.id === "clip_broll_1")
        ?.groupId,
    ).toBeUndefined();

    // Unlink & relink (Ctrl+L)
    expect(toggleLinkSelection(["clip_v1_a", "clip_a1_a"]).ok).toBe(true);
    expect(
      useTimelineStore.getState().clips.find((c) => c.id === "clip_v1_a")
        ?.linkGroupId,
    ).toBeUndefined();

    // Cut, Duplicate, Insert, Overwrite
    const dupRes = duplicateSelection(["clip_broll_2"]);
    expect(dupRes.ok).toBe(true);
    const dupClip = useTimelineStore
      .getState()
      .clips.find((c) => c.id === dupRes.createdClipIds?.[0]);
    expect(dupClip?.startFrame).toBe(170);
    expect(dupClip?.endFrame).toBe(230);

    expect(cutSelection(["clip_broll_1"]).ok).toBe(true);
    expect(
      useTimelineStore.getState().clips.some((c) => c.id === "clip_broll_1"),
    ).toBe(false);

    const extraClip = createTimelineClip({
      id: "clip_insert_new",
      trackId: "trk_v_broll",
      name: "Inserted Shot",
      startFrame: 0,
      endFrame: 20,
      sourceIn: 0,
      sourceOut: 20 / 30,
      totalDurationSeconds: 2,
      mediaType: "video",
    });
    expect(insertClipsAtFrame([extraClip], 110, "trk_v_broll").ok).toBe(true);
    expect(
      useTimelineStore.getState().clips.find((c) => c.id === "clip_broll_2")
        ?.startFrame,
    ).toBe(130);

    // Enable/disable & Effects
    expect(setClipEnabled(["clip_broll_2"], false).ok).toBe(true);
    expect(
      useTimelineStore.getState().clips.find((c) => c.id === "clip_broll_2")
        ?.enabled,
    ).toBe(false);
    expect(
      setClipEffect("clip_broll_2", {
        id: "fx_blur",
        type: "blur",
        enabled: true,
        parameters: { radius: 8 },
      }).ok,
    ).toBe(true);
  });

  it("evaluates keyframe tracks (linear, ease_in, ease_out, hold) and settled export values", () => {
    expect(addClipKeyframe("clip_v1_a", "opacity", { frame: 0, value: 0, interpolation: "linear" }).ok).toBe(true);
    expect(addClipKeyframe("clip_v1_a", "opacity", { frame: 20, value: 1, interpolation: "hold" }).ok).toBe(true);
    expect(addClipKeyframe("clip_v1_a", "scale", { frame: 0, value: 1, interpolation: "ease_in" }).ok).toBe(true);
    expect(addClipKeyframe("clip_v1_a", "scale", { frame: 10, value: 2, interpolation: "linear" }).ok).toBe(true);
    expect(addClipKeyframe("clip_v1_a", "rotation", { frame: 0, value: 0, interpolation: "ease_out" }).ok).toBe(true);
    expect(addClipKeyframe("clip_v1_a", "rotation", { frame: 10, value: 100, interpolation: "linear" }).ok).toBe(true);

    const clip = useTimelineStore.getState().clips.find((c) => c.id === "clip_v1_a")!;
    const mid = evaluateKeyframeTracks(clip.keyframes, 5);
    expect(mid.opacity).toBeCloseTo(0.25, 6);
    expect(mid.scale).toBeCloseTo(1.25, 6); // ease_in at t=0.5 => 0.25
    expect(mid.rotation).toBeCloseTo(75, 6); // ease_out at t=0.5 => 0.75

    // Hold test after frame 20
    expect(addClipKeyframe("clip_v1_a", "opacity", { frame: 30, value: 0.2, interpolation: "linear" }).ok).toBe(true);
    const clipHold = useTimelineStore.getState().clips.find((c) => c.id === "clip_v1_a")!;
    expect(evaluateKeyframeTracks(clipHold.keyframes, 25).opacity).toBeCloseTo(1, 6);
    expect(evaluateKeyframeTracks(clipHold.keyframes, 30).opacity).toBeCloseTo(0.2, 6);

    const settled = evaluateSettledKeyframes(clipHold.keyframes);
    expect(settled.opacity).toBeCloseTo(0.2, 6);
    expect(settled.scale).toBeCloseTo(2, 6);
    expect(settled.rotation).toBeCloseTo(100, 6);

    expect(removeClipKeyframe("clip_v1_a", "opacity", 30).ok).toBe(true);
  });

  it("enforces cycle detection and depth <= 3 for nested sequence references", () => {
    const tracks = makeTracksFixture();
    const s0 = createDefaultSequence({ id: "seq_0", name: "S0", tracks });
    const s1 = createDefaultSequence({ id: "seq_1", name: "S1", tracks });
    const s2 = createDefaultSequence({ id: "seq_2", name: "S2", tracks });
    const s3 = createDefaultSequence({ id: "seq_3", name: "S3", tracks });
    const s4 = createDefaultSequence({ id: "seq_4", name: "S4", tracks });

    // Chain S0 -> S1 -> S2 -> S3 (depth 3)
    s0.clips = [
      createTimelineClip({
        id: "n1",
        trackId: "trk_v_speaker",
        mediaType: "nested_sequence",
        nestedSequenceId: "seq_1",
        startFrame: 0,
        endFrame: 60,
      }),
    ];
    s1.clips = [
      createTimelineClip({
        id: "n2",
        trackId: "trk_v_speaker",
        mediaType: "nested_sequence",
        nestedSequenceId: "seq_2",
        startFrame: 0,
        endFrame: 60,
      }),
    ];
    s2.clips = [
      createTimelineClip({
        id: "n3",
        trackId: "trk_v_speaker",
        mediaType: "nested_sequence",
        nestedSequenceId: "seq_3",
        startFrame: 0,
        endFrame: 60,
      }),
    ];

    const sequences = [s0, s1, s2, s3, s4];
    expect(MAX_NESTED_SEQUENCE_DEPTH).toBe(3);

    // Self-reference blocked
    expect(validateNestedSequenceReference("seq_0", "seq_0", sequences)).toEqual({
      ok: false,
      reason: "nested_sequence_cycle",
    });

    // Indirect cycle S3 -> S0 blocked
    expect(validateNestedSequenceReference("seq_3", "seq_0", sequences)).toEqual({
      ok: false,
      reason: "nested_sequence_cycle",
    });

    // Depth 4 blocked (S0 -> S1 -> S2 -> S3 -> S4)
    expect(validateNestedSequenceReference("seq_3", "seq_4", sequences)).toEqual({
      ok: false,
      reason: "nested_sequence_max_depth",
      depth: 4,
    });

    // Valid depth 1 insertion into active sequence via editingEngine
    useSequenceStore.getState().loadSequences([s0, s1, s2, s3, s4], "seq_3");
    expect(insertNestedSequenceClip("seq_0", "trk_v_speaker", 0)).toEqual({
      ok: false,
      reason: "nested_sequence_cycle",
    });

    useSequenceStore.getState().loadSequences([s1, s4], "seq_1");
    const validInsert = insertNestedSequenceClip("seq_4", "trk_v_broll", 10);
    expect(validInsert.ok).toBe(true);
  });
});

describe("BUG 3 Regression: Unlink Video & Audio, Independent Edits, Relink, and History", () => {
  function setupSpeakerVoicePair() {
    const tracks: TimelineTrack[] = [
      {
        id: "v1",
        type: "video",
        kind: "speaker",
        name: "Speaker (V1)",
        index: 0,
        height: 54,
        locked: false,
        hidden: false,
        muted: false,
        solo: false,
        syncLock: true,
        targeted: true,
      },
      {
        id: "a1",
        type: "audio",
        kind: "voice",
        name: "Voice (A1)",
        index: 1,
        height: 56,
        locked: false,
        hidden: false,
        muted: false,
        solo: false,
        syncLock: true,
        targeted: true,
      },
    ];

    const speaker = createTimelineClip({
      id: "clip_speaker_main",
      trackId: "v1",
      name: "Speaker Video",
      startFrame: 30,
      endFrame: 150,
      sourceIn: 1.0,
      sourceOut: 5.0,
      totalDurationSeconds: 10,
      mediaType: "video",
      linkGroupId: "link_speaker_voice_0",
    });

    const voice = createTimelineClip({
      id: "clip_voice_main",
      trackId: "a1",
      name: "Voice Audio",
      startFrame: 30,
      endFrame: 150,
      sourceIn: 1.0,
      sourceOut: 5.0,
      totalDurationSeconds: 10,
      mediaType: "audio",
      linkGroupId: "link_speaker_voice_0",
    });

    const seq = createDefaultSequence({
      id: "seq_av",
      name: "AV Unlink Sequence",
      config: {
        id: "seq_av",
        name: "AV Unlink Sequence",
        aspectRatio: "9:16",
        width: 1080,
        height: 1920,
        fps: 30,
        sampleRate: 48000,
        timecodeDropFrame: false,
        totalDurationFrames: 300,
      },
      tracks,
      clips: [speaker, voice],
      markers: [],
    });

    useHistoryStore.getState().clearHistory();
    useSequenceStore.getState().loadSequences([seq], seq.id);
    useTimelineStore.getState().setClipboard(null);
    useTimelineStore.getState().selectClips([]);
    useNavigationStore.getState().setPlayheadFrame(0);
  }

  beforeEach(() => {
    setupSpeakerVoicePair();
  });

  const getClip = (id: string) =>
    useTimelineStore.getState().clips.find((c) => c.id === id);

  it("unlinks while preserving sync, supports independent move/trim/delete, relinks with current offset, and reverses via undo/redo", () => {
    const snapshots: TimelineClip[][] = [
      structuredClone(useTimelineStore.getState().clips),
    ];

    // Simulate selecting linked pair and pressing Ctrl+L (clipIds === undefined)
    useTimelineStore
      .getState()
      .selectClips(["clip_speaker_main", "clip_voice_main"]);
    const unlinkRes = toggleLinkSelection();
    expect(unlinkRes.ok).toBe(true);
    expect(useTimelineStore.getState().selectedClipIds).toEqual([
      "clip_speaker_main",
    ]);

    // Original sync remains intact immediately after Unlink
    expect(getClip("clip_speaker_main")?.linkGroupId).toBeUndefined();
    expect(getClip("clip_voice_main")?.linkGroupId).toBeUndefined();
    expect(getClip("clip_speaker_main")?.startFrame).toBe(30);
    expect(getClip("clip_speaker_main")?.endFrame).toBe(150);
    expect(getClip("clip_speaker_main")?.sourceIn).toBe(1.0);
    expect(getClip("clip_speaker_main")?.sourceOut).toBe(5.0);
    expect(getClip("clip_voice_main")?.startFrame).toBe(30);
    expect(getClip("clip_voice_main")?.endFrame).toBe(150);
    expect(getClip("clip_voice_main")?.sourceIn).toBe(1.0);
    expect(getClip("clip_voice_main")?.sourceOut).toBe(5.0);
    snapshots.push(structuredClone(useTimelineStore.getState().clips));

    // Independent move of speaker leaves voice stationary
    expect(moveClips(["clip_speaker_main"], 15).ok).toBe(true);
    expect(getClip("clip_speaker_main")?.startFrame).toBe(45);
    expect(getClip("clip_speaker_main")?.endFrame).toBe(165);
    expect(getClip("clip_voice_main")?.startFrame).toBe(30);
    expect(getClip("clip_voice_main")?.endFrame).toBe(150);
    snapshots.push(structuredClone(useTimelineStore.getState().clips));

    // Independent move of voice leaves speaker stationary
    expect(moveClips(["clip_voice_main"], -10).ok).toBe(true);
    expect(getClip("clip_voice_main")?.startFrame).toBe(20);
    expect(getClip("clip_voice_main")?.endFrame).toBe(140);
    expect(getClip("clip_speaker_main")?.startFrame).toBe(45);
    expect(getClip("clip_speaker_main")?.endFrame).toBe(165);
    snapshots.push(structuredClone(useTimelineStore.getState().clips));

    // Independent trim START on speaker and trim END on voice
    expect(trimClip("clip_speaker_main", "START", 60).ok).toBe(true);
    expect(getClip("clip_speaker_main")?.startFrame).toBe(60);
    expect(getClip("clip_speaker_main")?.endFrame).toBe(165);
    expect(getClip("clip_voice_main")?.startFrame).toBe(20);
    expect(getClip("clip_voice_main")?.endFrame).toBe(140);
    snapshots.push(structuredClone(useTimelineStore.getState().clips));

    expect(trimClip("clip_voice_main", "END", 125).ok).toBe(true);
    expect(getClip("clip_voice_main")?.startFrame).toBe(20);
    expect(getClip("clip_voice_main")?.endFrame).toBe(125);
    expect(getClip("clip_speaker_main")?.startFrame).toBe(60);
    expect(getClip("clip_speaker_main")?.endFrame).toBe(165);
    snapshots.push(structuredClone(useTimelineStore.getState().clips));

    // Independent delete removes ONLY voice; undo restores it
    expect(deleteSelectedOrIds(["clip_voice_main"]).ok).toBe(true);
    expect(getClip("clip_voice_main")).toBeUndefined();
    expect(getClip("clip_speaker_main")?.startFrame).toBe(60);
    expect(getClip("clip_speaker_main")?.endFrame).toBe(165);
    useHistoryStore.getState().undo();
    expect(getClip("clip_voice_main")?.startFrame).toBe(20);
    expect(getClip("clip_voice_main")?.endFrame).toBe(125);

    // Relink at new positions preserves 40-frame offset
    const relinkRes = toggleLinkSelection([
      "clip_speaker_main",
      "clip_voice_main",
    ]);
    expect(relinkRes.ok).toBe(true);
    const newLinkId = getClip("clip_speaker_main")?.linkGroupId;
    expect(newLinkId).toBeTruthy();
    expect(getClip("clip_voice_main")?.linkGroupId).toBe(newLinkId);
    expect(getClip("clip_speaker_main")?.startFrame).toBe(60);
    expect(getClip("clip_voice_main")?.startFrame).toBe(20);
    snapshots.push(structuredClone(useTimelineStore.getState().clips));

    // Moving one relinked clip moves BOTH preserving offset
    expect(moveClips(["clip_speaker_main"], 10).ok).toBe(true);
    expect(getClip("clip_speaker_main")?.startFrame).toBe(70);
    expect(getClip("clip_speaker_main")?.endFrame).toBe(175);
    expect(getClip("clip_voice_main")?.startFrame).toBe(30);
    expect(getClip("clip_voice_main")?.endFrame).toBe(135);
    snapshots.push(structuredClone(useTimelineStore.getState().clips));

    // Step-by-step Undo back to initial state
    for (let i = snapshots.length - 2; i >= 0; i -= 1) {
      expect(useHistoryStore.getState().canUndo).toBe(true);
      useHistoryStore.getState().undo();
      expect(useTimelineStore.getState().clips).toEqual(snapshots[i]);
    }
    expect(useHistoryStore.getState().canUndo).toBe(false);

    // Step-by-step Redo back to final state
    for (let i = 1; i < snapshots.length; i += 1) {
      expect(useHistoryStore.getState().canRedo).toBe(true);
      useHistoryStore.getState().redo();
      expect(useTimelineStore.getState().clips).toEqual(snapshots[i]);
    }
  });

  it("unlinks unlocked clip when paired peer track is locked, rejects when all locked, and supports single-clip unlink", () => {
    // Lock V1 while keeping A1 unlocked
    useTimelineStore.getState().updateTrack("v1", { locked: true });
    useTimelineStore
      .getState()
      .selectClips(["clip_speaker_main", "clip_voice_main"]);

    const partialUnlink = toggleLinkSelection();
    expect(partialUnlink.ok).toBe(true);
    expect(getClip("clip_voice_main")?.linkGroupId).toBeUndefined();
    expect(getClip("clip_speaker_main")?.linkGroupId).toBe(
      "link_speaker_voice_0",
    );
    expect(useTimelineStore.getState().selectedClipIds).toEqual([
      "clip_voice_main",
    ]);

    // Lock A1 too -> all selected clips locked -> track_locked
    useTimelineStore.getState().updateTrack("a1", { locked: true });
    expect(
      toggleLinkSelection(["clip_speaker_main", "clip_voice_main"]),
    ).toEqual({
      ok: false,
      reason: "track_locked",
    });

    // Unlock both, undo partial unlink, and verify single-clip unlink unlinks all unlocked peers
    useTimelineStore.getState().updateTrack("v1", { locked: false });
    useTimelineStore.getState().updateTrack("a1", { locked: false });
    expect(useHistoryStore.getState().canUndo).toBe(true);
    useHistoryStore.getState().undo();
    expect(getClip("clip_voice_main")?.linkGroupId).toBe(
      "link_speaker_voice_0",
    );

    const singleRes = toggleLinkSelection(["clip_speaker_main"]);
    expect(singleRes.ok).toBe(true);
    expect(getClip("clip_speaker_main")?.linkGroupId).toBeUndefined();
    expect(getClip("clip_voice_main")?.linkGroupId).toBeUndefined();
  });
});
