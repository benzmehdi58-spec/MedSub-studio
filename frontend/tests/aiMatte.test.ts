import { beforeEach, describe, expect, it } from "vitest";
import editingEngine, {
  setClipKeyingProperties,
  splitClipAtFrame,
} from "../src/services/editingEngine";
import { useHistoryStore } from "../src/store/historyStore";
import { useNavigationStore } from "../src/store/navigationStore";
import {
  createDefaultSequence,
  serializeSequenceToTimelineSpec,
  useSequenceStore,
} from "../src/store/sequenceStore";
import { useTimelineStore } from "../src/store/timelineStore";
import { createTimelineClip } from "../src/types/clip";
import type { Sequence, TimelineClip, TimelineTrack } from "../src/types/sequence";
import { migrateLegacyProject } from "../src/utils/legacyMigration";
import { cloneTimelineClip } from "../src/utils/rippleEdit";

function makeFixtureTracks(): TimelineTrack[] {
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
      id: "trk_a_voice",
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
}

function makeFixtureClips(): TimelineClip[] {
  return [
    createTimelineClip({
      id: "clip_speaker_main",
      trackId: "trk_v_speaker",
      name: "Speaker.mp4",
      startFrame: 0,
      endFrame: 120,
      sourceIn: 0,
      sourceOut: 4,
      totalDurationSeconds: 4,
      mediaType: "video",
      linkGroupId: "link_av_1",
      assetPath: "C:\\Media\\Speaker.mp4",
    }),
    createTimelineClip({
      id: "clip_voice_main",
      trackId: "trk_a_voice",
      name: "Speaker.mp4 (Voice)",
      startFrame: 0,
      endFrame: 120,
      sourceIn: 0,
      sourceOut: 4,
      totalDurationSeconds: 4,
      mediaType: "audio",
      linkGroupId: "link_av_1",
      assetPath: "C:\\Media\\Speaker.mp4",
    }),
  ];
}

function seedStores(): Sequence {
  const seq = createDefaultSequence({
    id: "seq_ai_test",
    name: "AI Matte Sequence",
    config: {
      id: "seq_ai_test",
      name: "AI Matte Sequence",
      aspectRatio: "9:16",
      width: 1080,
      height: 1920,
      fps: 30,
      sampleRate: 48000,
      timecodeDropFrame: false,
      totalDurationFrames: 120,
    },
    tracks: makeFixtureTracks(),
    clips: makeFixtureClips(),
    markers: [],
  });
  useHistoryStore.getState().clearHistory();
  useSequenceStore.getState().loadSequences([seq], seq.id);
  useTimelineStore.getState().selectClips(["clip_speaker_main"]);
  useNavigationStore.getState().setPlayheadFrame(60);
  return seq;
}

describe("AI Matte Phase 4 Frontend Unit Tests", () => {
  beforeEach(() => {
    seedStores();
  });

  it("clones, migrates, and serializes AI matte metadata while keeping sequence-level fps", () => {
    const clip = createTimelineClip({
      id: "clip_spk_ai",
      trackId: "trk_v_speaker",
      name: "AI Speaker",
      startFrame: 0,
      endFrame: 90,
      sourceIn: 0,
      sourceOut: 3,
      totalDurationSeconds: 3,
      mediaType: "video",
      assetPath: "C:\\Video\\spk.mp4",
      keyMode: "ai",
      matteCacheKey: "abc123def456",
      matteUrl: "/api/media/matte/abc123def456.mp4",
      matteStatus: "ready",
      matteProgress: 1,
      aiEdgeRefine: -12,
      aiFeather: 2.5,
    });

    const cloned = cloneTimelineClip(clip);
    expect(cloned.keyMode).toBe("ai");
    expect(cloned.matteCacheKey).toBe("abc123def456");
    expect(cloned.matteUrl).toBe("/api/media/matte/abc123def456.mp4");
    expect(cloned.matteStatus).toBe("ready");
    expect(cloned.matteProgress).toBe(1);
    expect(cloned.aiEdgeRefine).toBe(-12);
    expect(cloned.aiFeather).toBe(2.5);

    const migrated = migrateLegacyProject({
      name: "Migrated AI Matte Project",
      preset: "9:16",
      fps: 30,
      audioFileName: "spk.mp4",
      cues: [{ start: 0, end: 2, text: "Hello" }],
      style: {},
      font: "Cairo",
      speakerClips: [
        {
          id: "clip_spk_ai",
          track_id: "trk_v_speaker",
          startFrame: 0,
          endFrame: 90,
          sourceIn: 0,
          sourceOut: 3,
          key_mode: "ai",
          matte_cache_key: "abc123def456",
          matte_url: "/api/media/matte/abc123def456.mp4",
          ai_edge_refine: -12,
          ai_feather: 2.5,
        },
      ],
    });

    expect(migrated.schemaVersion).toBe(2);
    const seq = migrated.sequences[0];
    const migratedSpeaker = seq.clips.find((c) => c.id === "clip_spk_ai")!;
    expect(migratedSpeaker).toBeDefined();
    expect(migratedSpeaker.keyMode).toBe("ai");
    expect(migratedSpeaker.matteCacheKey).toBe("abc123def456");
    expect(migratedSpeaker.matteUrl).toBe("/api/media/matte/abc123def456.mp4");
    expect(migratedSpeaker.aiEdgeRefine).toBe(-12);
    expect(migratedSpeaker.aiFeather).toBe(2.5);

    const payload = serializeSequenceToTimelineSpec(seq, []);
    expect(payload.sequence_config.fps).toBe(30);
    const specSpeaker = payload.speaker_clips[0] as unknown as Record<string, unknown>;
    expect(specSpeaker.key_mode).toBe("ai");
    expect(specSpeaker.matte_cache_key).toBe("abc123def456");
    expect(specSpeaker.matte_path).toBe("/api/media/matte/abc123def456.mp4");
    expect(specSpeaker.ai_edge_refine).toBe(-12);
    expect(specSpeaker.ai_feather).toBe(2.5);
    expect("fps" in specSpeaker).toBe(false);
  });

  it("editingEngine.setClipKeyingProperties is undoable, isolated from audio peers, and survives razor split", () => {
    // Transient progress update with skipHistory should not push onto undo stack
    const transient = setClipKeyingProperties(
      ["clip_speaker_main"],
      { matteStatus: "processing", matteProgress: 0.5, matteJobId: "job_1" },
      { skipHistory: true },
    );
    expect(transient.ok).toBe(true);
    expect(useHistoryStore.getState().undoStack.length).toBe(0);

    // Undoable commit switching to AI mode
    const res = editingEngine.setClipKeyingProperties(
      ["clip_speaker_main"],
      {
        keyMode: "ai",
        matteCacheKey: "mattekey_7890",
        matteUrl: "/api/media/matte/mattekey_7890.mp4",
        matteStatus: "ready",
        matteProgress: 1,
        matteJobId: undefined,
        aiEdgeRefine: 8,
        aiFeather: 1.5,
      },
      { description: "Remove background (AI)" },
    );
    expect(res.ok).toBe(true);
    expect(useHistoryStore.getState().undoStack.length).toBe(1);

    let clips = useTimelineStore.getState().clips;
    const spkAfter = clips.find((c) => c.id === "clip_speaker_main")!;
    const voiceAfter = clips.find((c) => c.id === "clip_voice_main")!;
    expect(spkAfter.keyMode).toBe("ai");
    expect(spkAfter.matteCacheKey).toBe("mattekey_7890");
    expect(spkAfter.matteUrl).toBe("/api/media/matte/mattekey_7890.mp4");
    expect(spkAfter.aiEdgeRefine).toBe(8);
    expect(spkAfter.aiFeather).toBe(1.5);
    // Audio peer must remain clean
    expect(voiceAfter.keyMode).toBeUndefined();
    expect(voiceAfter.matteCacheKey).toBeUndefined();

    // Razor split propagates AI matte fields cleanly to both halves
    const splitRes = splitClipAtFrame("clip_speaker_main", 60);
    expect(splitRes.ok).toBe(true);
    clips = useTimelineStore.getState().clips;
    const splitSpeakers = clips.filter((c) => c.trackId === "trk_v_speaker");
    expect(splitSpeakers).toHaveLength(2);
    for (const half of splitSpeakers) {
      expect(half.keyMode).toBe("ai");
      expect(half.matteCacheKey).toBe("mattekey_7890");
      expect(half.matteUrl).toBe("/api/media/matte/mattekey_7890.mp4");
      expect(half.aiEdgeRefine).toBe(8);
      expect(half.aiFeather).toBe(1.5);
    }

    // Undo split + undo AI matte restores exact initial state
    useHistoryStore.getState().undo();
    useHistoryStore.getState().undo();
    const revertedSpk = useTimelineStore
      .getState()
      .clips.find((c) => c.id === "clip_speaker_main")!;
    expect(revertedSpk.keyMode).toBeUndefined();
    expect(revertedSpk.matteCacheKey).toBeUndefined();

    // Redo restores AI matte cleanly
    useHistoryStore.getState().redo();
    const redoneSpk = useTimelineStore
      .getState()
      .clips.find((c) => c.id === "clip_speaker_main")!;
    expect(redoneSpk.keyMode).toBe("ai");
    expect(redoneSpk.matteCacheKey).toBe("mattekey_7890");
  });
});
