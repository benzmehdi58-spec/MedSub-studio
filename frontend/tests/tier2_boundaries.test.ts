import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_SEQUENCE_ID,
  createDefaultSequence,
  createDefaultSequenceViewState,
  useSequenceStore,
} from "../src/store/sequenceStore";
import { createDefaultTracks, useTimelineStore } from "../src/store/timelineStore";
import { useNavigationStore } from "../src/store/navigationStore";
import { MAX_HISTORY_SIZE, useHistoryStore } from "../src/store/historyStore";
import {
  MAX_NESTED_SEQUENCE_DEPTH,
  MIN_CLIP_DURATION_FRAMES,
  createTimelineClip,
  validateNestedSequenceReference,
} from "../src/types/clip";
import type { Sequence, TimelineClip } from "../src/types/sequence";
import { editingEngine } from "../src/services/editingEngine";
import { clampFrame, framesToTimecode, timecodeToFrames } from "../src/utils/timecode";

function resetAllStores(): void {
  const defaultSeq = createDefaultSequence({ id: DEFAULT_SEQUENCE_ID });
  useSequenceStore
    .getState()
    .loadSequences([defaultSeq], defaultSeq.id, {
      [defaultSeq.id]: createDefaultSequenceViewState(),
    });
  useTimelineStore.getState().setTracks(createDefaultTracks());
  useTimelineStore.getState().setClips([]);
  useTimelineStore.getState().selectClips([]);
  useTimelineStore.getState().selectTrack(null);
  useTimelineStore.getState().setTool("select");
  useTimelineStore.getState().setClipboard(null);
  useNavigationStore.getState().setPlayheadFrame(0);
  useNavigationStore.getState().setZoom(1);
  useNavigationStore.getState().setScrollLeft(0);
  useNavigationStore.getState().setMarkers([]);
  useNavigationStore.getState().setSnapEnabled(true);
  useNavigationStore.getState().setInOutMarks(null, null);
  useHistoryStore.getState().clearHistory();
}

function makeClip(
  overrides: Partial<TimelineClip> & { id: string; trackId: string },
): TimelineClip {
  return createTimelineClip({
    ...overrides,
    startFrame: overrides.startFrame ?? 0,
    endFrame: overrides.endFrame ?? 60,
    totalDurationSeconds: overrides.totalDurationSeconds ?? 10,
    mediaType: overrides.mediaType ?? "video",
  });
}

describe("Tier 2 Boundary & Constraint Tests", () => {
  beforeEach(resetAllStores);

  it("enforces minimum 1-frame clip bounds during creation and trim", () => {
    const zeroSpan = createTimelineClip({
      id: "tiny",
      trackId: "trk_v_speaker",
      startFrame: 20,
      endFrame: 20,
    });
    expect(zeroSpan.endFrame - zeroSpan.startFrame).toBeGreaterThanOrEqual(
      MIN_CLIP_DURATION_FRAMES,
    );

    const clip = makeClip({ id: "c1", trackId: "trk_v_speaker", startFrame: 10, endFrame: 20 });
    useTimelineStore.getState().setClips([clip]);

    // Attempt to trim START past endFrame - 1 -> clamped to leave >= 1 frame
    editingEngine.trimClip("c1", "START", 50);
    const trimmedStart = useTimelineStore.getState().clips.find((c) => c.id === "c1")!;
    expect(trimmedStart.endFrame - trimmedStart.startFrame).toBeGreaterThanOrEqual(
      MIN_CLIP_DURATION_FRAMES,
    );

    // Attempt to trim END before startFrame + 1 -> clamped to leave >= 1 frame
    editingEngine.trimClip("c1", "END", 0);
    const trimmedEnd = useTimelineStore.getState().clips.find((c) => c.id === "c1")!;
    expect(trimmedEnd.endFrame - trimmedEnd.startFrame).toBeGreaterThanOrEqual(
      MIN_CLIP_DURATION_FRAMES,
    );
  });

  it("clamps negative frames to >= 0 across navigation, clips, and timecode utils", () => {
    useNavigationStore.getState().setPlayheadFrame(-125);
    expect(useNavigationStore.getState().playheadFrame).toBe(0);

    const negClip = createTimelineClip({
      id: "neg",
      trackId: "trk_v_speaker",
      startFrame: -30,
      endFrame: -5,
    });
    expect(negClip.startFrame).toBe(0);
    expect(negClip.endFrame).toBeGreaterThanOrEqual(1);

    expect(clampFrame(-999)).toBe(0);
    expect(timecodeToFrames("-00:00:05:00", 30)).toBeNull();
    expect(framesToTimecode(-10, 30)).toBe("00:00:00:00");

    const movable = makeClip({ id: "m", trackId: "trk_v_speaker", startFrame: 10, endFrame: 40 });
    useTimelineStore.getState().setClips([movable]);
    editingEngine.moveClips(["m"], -50);
    expect(useTimelineStore.getState().clips[0].startFrame).toBe(0);
  });

  it("rejects razor splits at clip startFrame, endFrame, outside clip bounds, or on locked tracks", () => {
    const clip = makeClip({ id: "c_split", trackId: "trk_v_speaker", startFrame: 20, endFrame: 80 });
    useTimelineStore.getState().setClips([clip]);

    expect(editingEngine.splitClipAtFrame("c_split", 20).ok).toBe(false);
    expect(editingEngine.splitClipAtFrame("c_split", 80).ok).toBe(false);
    expect(editingEngine.splitClipAtFrame("c_split", 19).ok).toBe(false);
    expect(editingEngine.splitClipAtFrame("c_split", 81).ok).toBe(false);
    expect(editingEngine.splitClipAtFrame("c_split", -1).ok).toBe(false);

    useTimelineStore.getState().updateTrack("trk_v_speaker", { locked: true });
    expect(editingEngine.splitClipAtFrame("c_split", 50).ok).toBe(false);
    expect(useTimelineStore.getState().clips).toHaveLength(1);
  });

  it("clamps timelineZoom strictly within [0.1, 64] and ignores non-finite values", () => {
    const nav = useNavigationStore.getState();
    nav.setZoom(0.001);
    expect(useNavigationStore.getState().timelineZoom).toBe(0.1);

    nav.setZoom(999);
    expect(useNavigationStore.getState().timelineZoom).toBe(64);

    nav.setZoom(Number.NaN);
    expect(useNavigationStore.getState().timelineZoom).toBe(1);
  });

  it("supports all canonical FPS presets (24, 25, 30, 60) accurately", () => {
    for (const fps of [24, 25, 30, 60] as const) {
      useSequenceStore.getState().updateSequenceConfig(DEFAULT_SEQUENCE_ID, { fps });
      expect(useSequenceStore.getState().sequences[0].config.fps).toBe(fps);
      expect(framesToTimecode(fps, fps)).toBe("00:00:01:00");
      expect(timecodeToFrames("00:00:01:00", fps)).toBe(fps);
      expect(framesToTimecode(fps - 1, fps)).toBe(
        `00:00:00:${String(fps - 1).padStart(2, "0")}`,
      );
    }
  });

  it("rejects circular nested sequences and nesting depth > MAX_NESTED_SEQUENCE_DEPTH (3)", () => {
    expect(MAX_NESTED_SEQUENCE_DEPTH).toBe(3);
    const makeNested = (id: string, childId?: string): Sequence =>
      createDefaultSequence({
        id,
        clips: childId
          ? [
              makeClip({
                id: `nest_${id}`,
                trackId: "trk_v_speaker",
                mediaType: "nested_sequence",
                nestedSequenceId: childId,
                startFrame: 0,
                endFrame: 60,
              }),
            ]
          : [],
      });

    // Chain: s1 -> s2 -> s3 -> s4 (depth 4 if root embeds s1!)
    const s4 = makeNested("s4");
    const s3 = makeNested("s3", "s4");
    const s2 = makeNested("s2", "s3");
    const s1 = makeNested("s1", "s2");
    const sRoot = createDefaultSequence({ id: DEFAULT_SEQUENCE_ID });
    const all = [sRoot, s1, s2, s3, s4];
    useSequenceStore.getState().loadSequences(all, sRoot.id);

    // Self cycle
    expect(validateNestedSequenceReference("s4", "s4", all).reason).toBe("nested_sequence_cycle");
    // Depth > 3 rejected
    const depthCheck = validateNestedSequenceReference(sRoot.id, "s1", all);
    expect(depthCheck.ok).toBe(false);
    expect(depthCheck.reason).toBe("nested_sequence_max_depth");

    const engRes = editingEngine.insertNestedSequenceClip("s1", "trk_v_speaker", 0);
    expect(engRes.ok).toBe(false);
    expect(engRes.reason).toBe("nested_sequence_max_depth");
  });

  it("caps per-sequence undo history strictly at MAX_HISTORY_SIZE = 50", () => {
    expect(MAX_HISTORY_SIZE).toBe(50);
    const clip = makeClip({ id: "hist_c", trackId: "trk_v_speaker", startFrame: 0, endFrame: 30 });
    useTimelineStore.getState().setClips([clip]);

    for (let i = 1; i <= 65; i += 1) {
      editingEngine.moveClips(["hist_c"], 1);
    }
    const undoStack = useHistoryStore.getState().undoStack;
    expect(undoStack.length).toBe(50);

    for (let i = 0; i < 65; i += 1) {
      useHistoryStore.getState().undo();
    }
    // Only 50 steps were retained, so 65 -> stops at frame 15
    expect(useTimelineStore.getState().clips[0].startFrame).toBe(15);
  });

  it("handles empty clipboard, empty selection, and locked-track deletes as safe no-ops", () => {
    const beforeClips = [makeClip({ id: "safe", trackId: "trk_v_speaker", startFrame: 0, endFrame: 30 })];
    useTimelineStore.getState().setClips(beforeClips);

    expect(editingEngine.pasteAtPlayhead("trk_v_speaker", 0)).toEqual({
      ok: false,
      reason: "empty_clipboard",
    });
    expect(editingEngine.copySelection([])).toEqual({ ok: false, reason: "no_selection" });
    expect(editingEngine.cutSelection([])).toEqual({ ok: false, reason: "no_selection" });
    expect(editingEngine.duplicateSelection([])).toEqual({ ok: false, reason: "no_selection" });
    expect(editingEngine.rippleDeleteClips([])).toEqual({ ok: false, reason: "no_selection" });
    expect(editingEngine.deleteSelectedOrIds([])).toEqual({ ok: false, reason: "no_selection" });

    useTimelineStore.getState().updateTrack("trk_v_speaker", { locked: true });
    expect(editingEngine.deleteSelectedOrIds(["safe"])).toEqual({
      ok: false,
      reason: "track_locked",
    });
    expect(useTimelineStore.getState().clips).toHaveLength(1);
  });
});
