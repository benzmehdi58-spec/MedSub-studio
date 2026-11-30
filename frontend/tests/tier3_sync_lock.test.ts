import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_SEQUENCE_ID,
  createDefaultSequence,
  createDefaultSequenceViewState,
  useSequenceStore,
} from "../src/store/sequenceStore";
import { createDefaultTracks, useTimelineStore } from "../src/store/timelineStore";
import { useNavigationStore } from "../src/store/navigationStore";
import { useHistoryStore } from "../src/store/historyStore";
import { createTimelineClip } from "../src/types/clip";
import type { TimelineClip } from "../src/types/sequence";
import { editingEngine } from "../src/services/editingEngine";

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

describe("Tier 3 Sync Lock & Multi-Sequence Isolation Tests", () => {
  beforeEach(resetAllStores);

  it("shifts synced unlocked tracks (S1, A1, V2) on V1 ripple delete while keeping A2 (syncLock=false) and locked tracks fixed", () => {
    const tl = useTimelineStore.getState();
    // Make V2 (trk_v_broll) locked so we explicitly test locked syncLock protection too,
    // keep trk_v_background (V1_BG), trk_v_subtitle (S1), trk_a_voice (A1) syncLock=true & unlocked,
    // keep trk_a_music (A2) syncLock=false.
    tl.updateTrack("trk_v_broll", { locked: true, syncLock: true });
    expect(
      useTimelineStore.getState().tracks.find((t) => t.id === "trk_a_music")?.syncLock,
    ).toBe(false);

    const v1Cut = makeClip({ id: "v1_cut", trackId: "trk_v_speaker", startFrame: 30, endFrame: 70 });
    const v1After = makeClip({ id: "v1_after", trackId: "trk_v_speaker", startFrame: 90, endFrame: 150 });
    const bgSynced = makeClip({
      id: "v2_bg_after",
      trackId: "trk_v_background",
      startFrame: 80,
      endFrame: 140,
      mediaType: "image",
    });
    const s1Synced = makeClip({
      id: "s1_after",
      trackId: "trk_v_subtitle",
      startFrame: 100,
      endFrame: 130,
      mediaType: "subtitle",
    });
    const a1Synced = makeClip({
      id: "a1_after",
      trackId: "trk_a_voice",
      startFrame: 85,
      endFrame: 145,
      mediaType: "audio",
    });
    const a2Unsynced = makeClip({
      id: "a2_music",
      trackId: "trk_a_music",
      startFrame: 80,
      endFrame: 200,
      mediaType: "audio",
    });
    const lockedTrackClip = makeClip({
      id: "broll_locked",
      trackId: "trk_v_broll",
      startFrame: 80,
      endFrame: 140,
    });

    tl.setClips([
      v1Cut,
      v1After,
      bgSynced,
      s1Synced,
      a1Synced,
      a2Unsynced,
      lockedTrackClip,
    ]);

    const res = editingEngine.rippleDeleteClips(["v1_cut"]);
    expect(res.ok).toBe(true);

    const byId = new Map(useTimelineStore.getState().clips.map((c) => [c.id, c]));
    expect(byId.has("v1_cut")).toBe(false);
    // Cut span = 40 frames (30..70)
    expect(byId.get("v1_after")!.startFrame).toBe(50);
    expect(byId.get("v2_bg_after")!.startFrame).toBe(40);
    expect(byId.get("s1_after")!.startFrame).toBe(60);
    expect(byId.get("a1_after")!.startFrame).toBe(45);
    // syncLock=false and locked=true MUST stay fixed
    expect(byId.get("a2_music")!.startFrame).toBe(80);
    expect(byId.get("broll_locked")!.startFrame).toBe(80);

    // Undo restores exact positions
    useHistoryStore.getState().undo();
    const restored = new Map(useTimelineStore.getState().clips.map((c) => [c.id, c]));
    expect(restored.get("v1_cut")).toBeDefined();
    expect(restored.get("v2_bg_after")!.startFrame).toBe(80);
    expect(restored.get("s1_after")!.startFrame).toBe(100);
    expect(restored.get("a1_after")!.startFrame).toBe(85);
  });

  it("supports temporary unlink override (altKey: true) without touching linked peer", () => {
    const vClip = makeClip({
      id: "v_linked",
      trackId: "trk_v_speaker",
      startFrame: 0,
      endFrame: 60,
      linkGroupId: "grp_av_1",
    });
    const aClip = makeClip({
      id: "a_linked",
      trackId: "trk_a_voice",
      startFrame: 0,
      endFrame: 60,
      mediaType: "audio",
      linkGroupId: "grp_av_1",
    });
    const vTail = makeClip({
      id: "v_tail",
      trackId: "trk_v_speaker",
      startFrame: 90,
      endFrame: 120,
    });
    useTimelineStore.getState().setClips([vClip, aClip, vTail]);

    // Alt-move moves ONLY v_linked
    const moveRes = editingEngine.moveClips(["v_linked"], 15, undefined, { altKey: true });
    expect(moveRes.ok).toBe(true);
    expect(useTimelineStore.getState().clips.find((c) => c.id === "v_linked")?.startFrame).toBe(15);
    expect(useTimelineStore.getState().clips.find((c) => c.id === "a_linked")?.startFrame).toBe(0);

    // Undo then Alt-split splits ONLY v_linked
    useHistoryStore.getState().undo();
    const splitRes = editingEngine.splitClipAtFrame("v_linked", 30, { altKey: true });
    expect(splitRes.ok).toBe(true);
    expect(
      useTimelineStore.getState().clips.filter((c) => c.trackId === "trk_a_voice"),
    ).toHaveLength(1);
    expect(
      useTimelineStore.getState().clips.filter((c) => c.trackId === "trk_v_speaker"),
    ).toHaveLength(3);
  });

  it("performs Close Gap across synced tracks without causing overlaps on any track", () => {
    const tl = useTimelineStore.getState();
    const c1 = makeClip({ id: "c1", trackId: "trk_v_speaker", startFrame: 0, endFrame: 30 });
    const c2 = makeClip({ id: "c2", trackId: "trk_v_speaker", startFrame: 60, endFrame: 120 });
    // Synced track clip spanning across the gap would collide with an earlier clip if shifted blindly,
    // OR a clip strictly after gapEnd shifts safely without overlap. Put a clip starting at 20 on S1 and one at 80:
    const sEarly = makeClip({
      id: "s_early",
      trackId: "trk_v_subtitle",
      startFrame: 10,
      endFrame: 40,
      mediaType: "subtitle",
    });
    const sLate = makeClip({
      id: "s_late",
      trackId: "trk_v_subtitle",
      startFrame: 80,
      endFrame: 110,
      mediaType: "subtitle",
    });
    const a2Music = makeClip({
      id: "a2_bg",
      trackId: "trk_a_music",
      startFrame: 70,
      endFrame: 130,
      mediaType: "audio",
    });
    tl.setClips([c1, c2, sEarly, sLate, a2Music]);

    const res = editingEngine.closeGap("trk_v_speaker", 30, 60);
    expect(res.ok).toBe(true);

    const clips = useTimelineStore.getState().clips;
    const byId = new Map(clips.map((c) => [c.id, c]));
    expect(byId.get("c2")!.startFrame).toBe(30);
    expect(byId.get("s_late")!.startFrame).toBe(50);
    // Unsynced A2 remains unshifted
    expect(byId.get("a2_bg")!.startFrame).toBe(70);

    // Assert zero overlaps on every track
    const byTrack = new Map<string, TimelineClip[]>();
    for (const clip of clips) {
      const list = byTrack.get(clip.trackId) ?? [];
      list.push(clip);
      byTrack.set(clip.trackId, list);
    }
    for (const list of byTrack.values()) {
      const sorted = [...list].sort((a, b) => a.startFrame - b.startFrame);
      for (let i = 1; i < sorted.length; i += 1) {
        expect(sorted[i].startFrame).toBeGreaterThanOrEqual(sorted[i - 1].endFrame);
      }
    }
  });

  it("preserves structural data and isolated per-sequence undo/redo stacks across multi-sequence switches", () => {
    const seqB = createDefaultSequence({
      id: "seq_b",
      name: "Sequence B 16:9",
      config: { aspectRatio: "16:9", width: 1920, height: 1080, fps: 30 },
    });
    useSequenceStore.getState().addSequence(seqB);

    // Sequence A edit: create & split a clip
    const clipA = makeClip({ id: "clip_a", trackId: "trk_v_speaker", startFrame: 0, endFrame: 90 });
    useTimelineStore.getState().setClips([clipA]);
    editingEngine.splitClipAtFrame("clip_a", 45);
    expect(useTimelineStore.getState().clips).toHaveLength(2);
    expect(useHistoryStore.getState().undoStack).toHaveLength(1);

    // Switch to Sequence B
    useSequenceStore.getState().setActiveSequenceId("seq_b");
    useHistoryStore.getState().syncActiveSequenceHistory("seq_b");
    expect(useTimelineStore.getState().clips).toHaveLength(0);
    expect(useHistoryStore.getState().undoStack).toHaveLength(0);

    // Sequence B edit: create & move a clip
    const clipB = makeClip({ id: "clip_b", trackId: "trk_v_speaker", startFrame: 10, endFrame: 70 });
    useTimelineStore.getState().setClips([clipB]);
    editingEngine.moveClips(["clip_b"], 20);
    expect(useTimelineStore.getState().clips[0].startFrame).toBe(30);
    expect(useHistoryStore.getState().undoStack).toHaveLength(1);

    // Switch back to Sequence A — Sequence A's split clips + undo stack remain intact!
    useSequenceStore.getState().setActiveSequenceId(DEFAULT_SEQUENCE_ID);
    useHistoryStore.getState().syncActiveSequenceHistory(DEFAULT_SEQUENCE_ID);
    expect(useTimelineStore.getState().clips).toHaveLength(2);
    expect(useHistoryStore.getState().undoStack).toHaveLength(1);
    expect(
      useHistoryStore.getState().stacksBySequenceId["seq_b"]?.undoStack ?? [],
    ).toHaveLength(1);

    // Undo in Sequence A does NOT affect Sequence B
    useHistoryStore.getState().undo();
    expect(useTimelineStore.getState().clips).toHaveLength(1);

    useSequenceStore.getState().setActiveSequenceId("seq_b");
    useHistoryStore.getState().syncActiveSequenceHistory("seq_b");
    expect(useTimelineStore.getState().clips).toHaveLength(1);
    expect(useTimelineStore.getState().clips[0].startFrame).toBe(30);
  });
});
