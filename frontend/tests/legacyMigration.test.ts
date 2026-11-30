import { describe, expect, it } from "vitest";
import type { MedSubProject } from "../src/types/project";
import {
  isProjectV2,
  migrateLegacyProject,
  probeAuthoritativeFps,
} from "../src/utils/legacyMigration";

function makeLegacyFixture(overrides: Partial<MedSubProject> = {}): MedSubProject {
  return {
    id: "proj_legacy_01",
    name: "Legacy Test Episode",
    preset: "9:16",
    createdAt: "2026-01-10T10:00:00.000Z",
    updatedAt: "2026-01-10T12:00:00.000Z",
    audioFileName: "speaker_recording.mp4",
    srtFileName: "captions.srt",
    font: "Montserrat",
    style: {
      box: "#FFDD00",
      text: "#FFFFFF",
      active: "#00FF99",
      stroke: "#000000",
      width: 6,
      radius: 12,
      padX: 16,
      padY: 8,
      size: 64,
      y: 72,
      bg: "#090b10",
      wordsPerLine: 4,
      maxLines: 2,
    },
    aiSettings: {
      targetLanguage: "darija_mixed",
      enableKineticText: true,
      enableEmojis: true,
      enableMotionGraphics: true,
      enableSfx: true,
      enableBroll: true,
      sfxVolumeDb: -6,
      enableSpeakerVideo: true,
      fps: 30,
      bgCropTop: 4,
      bgCropBottom: 6,
      bgCropLeft: 2,
      bgCropRight: 3,
      seqWidth: 1080,
      seqHeight: 1920,
      seqAspect: "9:16",
    },
    tracks: [
      {
        id: "trk_v_background",
        kind: "background",
        name: "Studio BG",
        height: 68,
        locked: true,
        hidden: true,
        muted: false,
        solo: false,
      },
      {
        id: "trk_v_speaker",
        kind: "speaker",
        name: "Presenter",
        height: 74,
        locked: false,
        hidden: false,
        muted: false,
        solo: false,
      },
      {
        id: "trk_v_overlay",
        kind: "overlay",
        name: "PNG Stickers",
        height: 44,
        locked: false,
        hidden: false,
        muted: false,
        solo: false,
      },
      {
        id: "trk_v_subtitle",
        kind: "subtitle",
        name: "MedSub Subs",
        height: 52,
        locked: false,
        hidden: false,
        muted: false,
        solo: false,
      },
      {
        id: "trk_a_voice",
        kind: "voice",
        name: "Mic Voice",
        height: 50,
        locked: false,
        hidden: false,
        muted: false,
        solo: true,
      },
      {
        id: "trk_a_music",
        kind: "music",
        name: "LoFi Bed",
        height: 40,
        locked: true,
        hidden: false,
        muted: true,
        solo: false,
      },
    ],
    cues: [
      {
        start: 1.234,
        end: 3.567,
        text: "Salam khouti",
        track_id: "trk_v_subtitle",
        broll_clip_path: "/tmp/broll_1.mp4",
        broll_preview_url: "/media/broll_1.mp4",
        visual_plan: {
          emphasis: "pop",
          motion_graphic: "stat_badge",
          sfx: "whoosh",
        },
        words: [
          { text: "Salam", start: 1.234, end: 2.015 },
          { text: "khouti", start: 2.016, end: 3.567 },
        ],
      },
    ],
    bgClips: [
      {
        id: "bg_clip_1",
        track_id: "trk_v_background",
        theme_id: "room_teal_slats",
        label: "Teal Studio",
        preview_url: "/assets/teal.png",
        media_type: "image",
        start: 0,
        end: 10,
        fit_mode: "fit_blur",
        scale: 1.15,
        pan_x: 12,
        pan_y: -8,
        rotation: 2.5,
        opacity: 0.9,
        blur: 4,
        dim: 0.25,
      },
    ],
    overlayClips: [
      {
        id: "ov_clip_1",
        track_id: "trk_v_overlay",
        label: "Arrow Callout",
        asset_path: "/uploads/arrow.png",
        asset_url: "https://cdn.local/arrow.png",
        preview_url: "/media/arrow_thumb.png",
        start: 2,
        end: 5.5,
        x: 68,
        y: 24,
        scale: 0.85,
        opacity: 0.92,
      },
    ],
    musicClips: [
      {
        id: "mus_clip_1",
        track_id: "trk_a_music",
        label: "Hype Beat",
        audio_url: "/media/beat.mp3",
        start: 0.5,
        end: 10,
        in_point: 4.25,
        volume: 0.35,
        fade_in: 1.0,
        fade_out: 2.0,
        muted: true,
      },
    ],
    ...overrides,
  };
}

describe("legacyMigration", () => {
  it("probes authoritative FPS in exact priority order: aiSettings.fps -> legacy.fps -> 30", () => {
    expect(
      probeAuthoritativeFps({
        fps: 24,
        aiSettings: { fps: 60 },
      })
    ).toBe(60);

    expect(
      probeAuthoritativeFps({
        fps: 25,
        aiSettings: {},
      })
    ).toBe(25);

    expect(probeAuthoritativeFps({})).toBe(30);
    expect(probeAuthoritativeFps(null)).toBe(30);
  });

  it("migrates all 6 clip arrays into sequences[0] at authoritative integer frames", () => {
    const legacy = makeLegacyFixture({
      aiSettings: {
        ...makeLegacyFixture().aiSettings!,
        fps: 60,
      },
    });

    const v2 = migrateLegacyProject(legacy);
    expect(isProjectV2(v2)).toBe(true);
    expect(v2.schemaVersion).toBe(2);
    expect(v2.sequences).toHaveLength(1);

    const seq = v2.sequences[0];
    expect(v2.activeSequenceId).toBe(seq.id);
    expect(seq.config.fps).toBe(60);
    expect(seq.config.totalDurationFrames).toBe(600); // 10s * 60fps
    expect(seq.markers).toEqual([]);

    // 1. Speaker Video -> v1
    const speakerClip = seq.clips.find((c) => c.trackId === "v1");
    expect(speakerClip).toBeDefined();
    expect(speakerClip?.startFrame).toBe(0);
    expect(speakerClip?.endFrame).toBe(600);
    expect(speakerClip?.mediaType).toBe("video");

    // 2. Voice Audio -> a1
    const voiceClip = seq.clips.find((c) => c.trackId === "a1");
    expect(voiceClip).toBeDefined();
    expect(voiceClip?.startFrame).toBe(0);
    expect(voiceClip?.endFrame).toBe(600);
    expect(voiceClip?.mediaType).toBe("audio");

    // 3. Background Clip -> v2 with optics & transform
    const bgClip = seq.clips.find((c) => c.trackId === "v2");
    expect(bgClip).toBeDefined();
    expect(bgClip?.startFrame).toBe(0);
    expect(bgClip?.endFrame).toBe(600);
    expect(bgClip?.themeId).toBe("room_teal_slats");
    expect(bgClip?.assetUrl).toBe("/assets/teal.png");
    expect(bgClip?.transform).toMatchObject({
      fitMode: "fit_blur",
      scale: 1.15,
      panX: 12,
      panY: -8,
      rotation: 2.5,
      opacity: 0.9,
      cropTop: 4,
      cropBottom: 6,
      cropLeft: 2,
      cropRight: 3,
    });

    // 4. Overlay Clip -> v3
    const overlayClip = seq.clips.find((c) => c.trackId === "v3");
    expect(overlayClip).toBeDefined();
    expect(overlayClip?.startFrame).toBe(120); // 2s * 60fps
    expect(overlayClip?.endFrame).toBe(330); // 5.5s * 60fps
    expect(overlayClip?.assetPath).toBe("/uploads/arrow.png");
    expect(overlayClip?.assetUrl).toBe("https://cdn.local/arrow.png");
    expect(overlayClip?.transform).toMatchObject({
      x: 68,
      y: 24,
      scale: 0.85,
      opacity: 0.92,
    });

    // 5. Subtitle Cue -> s1 preserving floating-point karaoke word timings
    const subClip = seq.clips.find((c) => c.trackId === "s1");
    expect(subClip).toBeDefined();
    expect(subClip?.startFrame).toBe(Math.round(1.234 * 60));
    expect(subClip?.endFrame).toBe(Math.round(3.567 * 60));
    expect(subClip?.cueData.start).toBe(1.234);
    expect(subClip?.cueData.end).toBe(3.567);
    expect(subClip?.cueData.broll_clip_path).toBe("/tmp/broll_1.mp4");
    expect(subClip?.cueData.visual_plan.emphasis).toBe("pop");
    expect(subClip?.cueData.words).toEqual([
      { text: "Salam", start: 1.234, end: 2.015 },
      { text: "khouti", start: 2.016, end: 3.567 },
    ]);

    // 6. Music Clip -> a2 preserving sourceIn, gain, fade frames, muted->enabled
    const musicClip = seq.clips.find((c) => c.trackId === "a2");
    expect(musicClip).toBeDefined();
    expect(musicClip?.startFrame).toBe(30); // 0.5s * 60fps
    expect(musicClip?.endFrame).toBe(600);
    expect(musicClip?.sourceIn).toBe(4.25);
    expect(musicClip?.audioGain).toBe(0.35);
    expect(musicClip?.fadeInFrames).toBe(60);
    expect(musicClip?.fadeOutFrames).toBe(120);
    expect(musicClip?.enabled).toBe(false); // muted: true -> enabled: false
  });

  it("maps legacy track states onto canonical tracks with syncLock: true and targeted defaults", () => {
    const legacy = makeLegacyFixture();
    const v2 = migrateLegacyProject(legacy);
    const tracks = v2.sequences[0].tracks;

    const v2Track = tracks.find((t) => t.id === "v2");
    expect(v2Track).toMatchObject({
      type: "video",
      kind: "background",
      height: 68,
      locked: true,
      hidden: true,
      muted: false,
      solo: false,
      syncLock: true,
      targeted: false,
    });

    const v1Track = tracks.find((t) => t.id === "v1");
    expect(v1Track).toMatchObject({
      type: "video",
      kind: "speaker",
      height: 74,
      syncLock: true,
      targeted: true,
    });

    const s1Track = tracks.find((t) => t.id === "s1");
    expect(s1Track).toMatchObject({
      type: "subtitle",
      kind: "subtitle",
      height: 52,
      syncLock: true,
      targeted: true,
    });

    const a1Track = tracks.find((t) => t.id === "a1");
    expect(a1Track).toMatchObject({
      type: "audio",
      kind: "voice",
      height: 50,
      solo: true,
      syncLock: true,
      targeted: true,
    });

    const a2Track = tracks.find((t) => t.id === "a2");
    expect(a2Track).toMatchObject({
      type: "audio",
      kind: "music",
      locked: true,
      muted: true,
      syncLock: true,
      targeted: false,
    });
  });

  it("keeps view state strictly separated into lastViewState[seqId] and outside Sequence", () => {
    const legacy = makeLegacyFixture();
    const v2 = migrateLegacyProject(legacy);
    const seq = v2.sequences[0];
    const seqAny = seq as unknown as Record<string, unknown>;

    expect(seqAny.playheadFrame).toBeUndefined();
    expect(seqAny.timelineZoom).toBeUndefined();
    expect(seqAny.scrollLeft).toBeUndefined();
    expect(seqAny.inMarkFrame).toBeUndefined();
    expect(seqAny.outMarkFrame).toBeUndefined();
    expect(seqAny.selectedClipIds).toBeUndefined();
    expect(seqAny.selectedTrackId).toBeUndefined();

    expect(v2.lastViewState?.[seq.id]).toBeDefined();
    expect(v2.lastViewState?.[seq.id]).toMatchObject({
      playheadFrame: 0,
      timelineZoom: 1,
      scrollLeft: 0,
      showWaveforms: true,
      showThumbnails: true,
      showClipNames: true,
    });
  });

  it("is idempotent on already-migrated v2 projects and strips leaked view state from Sequence", () => {
    const legacy = makeLegacyFixture();
    const firstPass = migrateLegacyProject(legacy);
    const secondPass = migrateLegacyProject(firstPass);

    expect(secondPass).toEqual(firstPass);

    // Also test cleaning a v2 payload that accidentally leaked playheadFrame onto Sequence
    const pollutedV2 = {
      ...firstPass,
      lastViewState: undefined,
      sequences: [
        {
          ...firstPass.sequences[0],
          playheadFrame: 120,
          timelineZoom: 2.5,
        } as any,
      ],
    };
    const cleaned = migrateLegacyProject(pollutedV2);
    expect((cleaned.sequences[0] as any).playheadFrame).toBeUndefined();
    expect((cleaned.sequences[0] as any).timelineZoom).toBeUndefined();
    expect(cleaned.lastViewState?.[cleaned.activeSequenceId]?.playheadFrame).toBe(120);
    expect(cleaned.lastViewState?.[cleaned.activeSequenceId]?.timelineZoom).toBe(2.5);
  });

  it("infers sequence width and height from preset when aiSettings dimensions are absent", () => {
    const legacyLandscape = makeLegacyFixture({
      preset: "16:9",
      aiSettings: {
        ...makeLegacyFixture().aiSettings!,
        seqWidth: undefined,
        seqHeight: undefined,
        seqAspect: undefined,
      },
    });
    const v2 = migrateLegacyProject(legacyLandscape);
    expect(v2.sequences[0].config).toMatchObject({
      aspectRatio: "16:9",
      width: 1920,
      height: 1080,
    });
  });
});
