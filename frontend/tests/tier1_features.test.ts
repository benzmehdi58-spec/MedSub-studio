import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SEQUENCE_ID,
  createDefaultSequence,
  createDefaultSequenceViewState,
  serializeSequenceToTimelineSpec,
  useSequenceStore,
} from "../src/store/sequenceStore";
import { createDefaultTracks, useTimelineStore } from "../src/store/timelineStore";
import { useNavigationStore } from "../src/store/navigationStore";
import { useHistoryStore } from "../src/store/historyStore";
import {
  createTimelineClip,
  evaluateKeyframeTracks,
  evaluateSettledKeyframes,
  validateNestedSequenceReference,
} from "../src/types/clip";
import {
  MARKER_COLOR_ORDER,
  MARKER_COLOR_PRESETS,
  createTimelineMarker,
  findNextMarkerFrame,
  findPrevMarkerFrame,
  getNextMarkerColor,
} from "../src/types/marker";
import type { Sequence, TimelineClip } from "../src/types/sequence";
import {
  applyAffineMatrixToPoint,
  computeBackgroundLayout,
  computeOverlayLayout,
  computeSpeakerForegroundLayout,
  computeSubtitleY,
  normalizeFitMode,
  roundHalfUp,
  transformPoint,
} from "../src/utils/normalizedLayout";
import { editingEngine } from "../src/services/editingEngine";
import {
  collectSnapCandidateFrames,
  findBestSnapFrame,
} from "../src/services/timelineDragController";
import {
  clampFrame,
  framesToSeconds,
  framesToTimecode,
  getPixelsPerFrame,
  secondsToFrames,
  timecodeToFrames,
} from "../src/utils/timecode";
import {
  handleNleKeyDown,
  isEditableKeyboardTarget,
  resolveNleShortcutAction,
} from "../src/utils/keyboardShortcuts";

interface GoldenVectorsDoc {
  spec_version: string;
  tolerance: number;
  vectors: Array<{
    id: string;
    name: string;
    category: string;
    input: Record<string, any>;
    expected: Record<string, any>;
  }>;
}

const GOLDEN_VECTORS_PATH = path.resolve(
  __dirname,
  "../../shared/test_vectors/layout_golden_vectors.json",
);
const GOLDEN_DOC: GoldenVectorsDoc = JSON.parse(
  fs.readFileSync(GOLDEN_VECTORS_PATH, "utf-8"),
);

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

  const nav = useNavigationStore.getState();
  nav.setPlayheadFrame(0);
  nav.setZoom(1);
  nav.setScrollLeft(0);
  nav.setMarkers([]);
  nav.setSnapEnabled(true);
  nav.setSnappingGuideFrame(null);
  nav.setInOutMarks(null, null);
  nav.setShowWaveforms(true);
  nav.setShowThumbnails(true);
  nav.setShowClipNames(true);
  nav.setAutoScroll(true);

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

function makeKeyEvent(
  opts: Partial<{
    key: string;
    code: string;
    ctrlKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
    target: unknown;
    preventDefault: () => void;
  }>,
): KeyboardEvent {
  return {
    key: opts.key ?? "",
    code: opts.code ?? "",
    ctrlKey: opts.ctrlKey ?? false,
    metaKey: opts.metaKey ?? false,
    shiftKey: opts.shiftKey ?? false,
    altKey: opts.altKey ?? false,
    target: opts.target ?? null,
    preventDefault: opts.preventDefault ?? vi.fn(),
  } as unknown as KeyboardEvent;
}

describe("Tier 1 Feature Tests — sequenceStore & normalizedLayout", () => {
  beforeEach(resetAllStores);

  it("supports multi-sequence CRUD, aspect presets (9:16, 16:9, 1:1, custom), and active switching", () => {
    const store = useSequenceStore.getState();
    const seq169 = createDefaultSequence({
      id: "seq_16_9",
      name: "Widescreen Master",
      config: { aspectRatio: "16:9", width: 1920, height: 1080, fps: 60 },
    });
    const seq11 = createDefaultSequence({
      id: "seq_1_1",
      name: "Square Cut",
      config: { aspectRatio: "1:1", width: 1080, height: 1080, fps: 24 },
    });
    const seqCustom = createDefaultSequence({
      id: "seq_custom",
      name: "Cinema 1440",
      config: { aspectRatio: "custom", width: 1440, height: 1440, fps: 25 },
    });

    store.addSequence(seq169);
    store.addSequence(seq11);
    store.addSequence(seqCustom);
    expect(useSequenceStore.getState().sequences).toHaveLength(4);

    store.setActiveSequenceId("seq_16_9");
    expect(useSequenceStore.getState().activeSequenceId).toBe("seq_16_9");
    expect(
      useSequenceStore.getState().sequences.find((s) => s.id === "seq_16_9")?.config,
    ).toMatchObject({ aspectRatio: "16:9", width: 1920, height: 1080, fps: 60 });

    store.renameSequence("seq_1_1", "Square Social Cut");
    store.updateSequenceConfig("seq_custom", { width: 1280, height: 720, fps: 30 });
    expect(
      useSequenceStore.getState().sequences.find((s) => s.id === "seq_1_1")?.name,
    ).toBe("Square Social Cut");
    expect(
      useSequenceStore.getState().sequences.find((s) => s.id === "seq_custom")?.config,
    ).toMatchObject({ aspectRatio: "custom", width: 1280, height: 720, fps: 30 });

    store.deleteSequence("seq_custom");
    expect(useSequenceStore.getState().sequences.some((s) => s.id === "seq_custom")).toBe(
      false,
    );
  });

  it("serializes active sequence into normalized TimelineSpecPayload", () => {
    const tracks = useTimelineStore.getState().tracks;
    const bgClip = makeClip({
      id: "bg_1",
      trackId: "trk_v_background",
      startFrame: 0,
      endFrame: 90,
      mediaType: "image",
      themeId: "room_teal_slats",
      transform: {
        x: 50,
        y: 50,
        scale: 1.15,
        panX: 3,
        panY: -2,
        rotation: 12,
        fitMode: "fit_blur",
        opacity: 1,
      },
    });
    const ovClip = makeClip({
      id: "ov_1",
      trackId: "trk_v_overlay",
      startFrame: 15,
      endFrame: 75,
      mediaType: "overlay",
      assetPath: "overlay.png",
      transform: {
        x: 70,
        y: 25,
        scale: 1.2,
        panX: 0,
        panY: 0,
        rotation: -5,
        fitMode: "fit",
        opacity: 0.85,
      },
    });
    const audClip = makeClip({
      id: "aud_1",
      trackId: "trk_a_music",
      startFrame: 30,
      endFrame: 120,
      mediaType: "audio",
      assetPath: "music.wav",
      audioGain: 0.6,
    });
    useTimelineStore.getState().setClips([bgClip, ovClip, audClip]);
    useSequenceStore.getState().updateSequenceConfig(DEFAULT_SEQUENCE_ID, {
      aspectRatio: "16:9",
      width: 1920,
      height: 1080,
      fps: 30,
    });

    const activeSeq: Sequence = {
      ...useSequenceStore.getState().sequences[0],
      tracks,
      clips: [bgClip, ovClip, audClip],
    };
    const payload = serializeSequenceToTimelineSpec(activeSeq, []);
    expect(payload.sequence_config).toMatchObject({
      aspect_ratio: "16:9",
      width: 1920,
      height: 1080,
      fps: 30,
    });
    expect(payload.background_clips).toHaveLength(1);
    expect(payload.background_clips[0].fit_mode).toBe("fit_blur");
    expect(payload.background_clips[0].rotation).toBe(12);
    expect(payload.overlay_clips).toHaveLength(1);
    expect(payload.overlay_clips[0].x).toBe(70);
    expect(payload.audio_clips).toHaveLength(1);
    expect(payload.audio_clips[0].volume).toBe(0.6);
  });

  it("matches all 14 golden layout vectors within tolerance 1e-6", () => {
    const tol = GOLDEN_DOC.tolerance;
    expect(GOLDEN_DOC.spec_version).toBe("1.0.0");
    expect(GOLDEN_DOC.vectors).toHaveLength(14);

    const expectClose = (actual: number, expected: number, label: string) => {
      expect(Math.abs(actual - expected), label).toBeLessThanOrEqual(tol);
    };

    const expectMatrixClose = (
      actual: [[number, number, number], [number, number, number]],
      expected: number[][],
      label: string,
    ) => {
      for (let r = 0; r < 2; r += 1) {
        for (let c = 0; c < 3; c += 1) {
          expectClose(actual[r][c], expected[r][c], `${label}[${r}][${c}]`);
        }
      }
    };

    for (const vec of GOLDEN_DOC.vectors) {
      if (vec.category === "background" || vec.category === "background_rotated") {
        const res = computeBackgroundLayout({
          srcW: vec.input.src_w,
          srcH: vec.input.src_h,
          seqW: vec.input.seq_w,
          seqH: vec.input.seq_h,
          fitMode: vec.input.fit_mode,
          userScale: vec.input.user_scale,
          panX: vec.input.pan_x,
          panY: vec.input.pan_y,
          rotationDeg: vec.input.rotation_deg,
          cropTop: vec.input.crop_top,
          cropBottom: vec.input.crop_bottom,
          cropLeft: vec.input.crop_left,
          cropRight: vec.input.crop_right,
        });
        expect(res.fitMode).toBe(vec.expected.fit_mode);
        expectClose(res.effSrcW, vec.expected.eff_src_w, `${vec.id}.effSrcW`);
        expectClose(res.effSrcH, vec.expected.eff_src_h, `${vec.id}.effSrcH`);
        expect(res.fittedW).toBe(vec.expected.fitted_w);
        expect(res.fittedH).toBe(vec.expected.fitted_h);
        expect(res.posX).toBe(vec.expected.pos_x);
        expect(res.posY).toBe(vec.expected.pos_y);
        expectClose(res.cx, vec.expected.cx, `${vec.id}.cx`);
        expectClose(res.cy, vec.expected.cy, `${vec.id}.cy`);
        expectMatrixClose(res.affineMatrix, vec.expected.affine_matrix, `${vec.id}.affine`);
        if (vec.expected.scale !== undefined) {
          expectClose(res.scale, vec.expected.scale, `${vec.id}.scale`);
        }
        if (vec.expected.scale_x !== undefined) {
          expectClose(res.scaleX, vec.expected.scale_x, `${vec.id}.scaleX`);
          expectClose(res.scaleY, vec.expected.scale_y, `${vec.id}.scaleY`);
        }
        if (vec.expected.blur_layer === null) {
          expect(res.blurLayer).toBeNull();
        } else if (vec.expected.blur_layer) {
          expect(res.blurLayer).not.toBeNull();
          expect(res.blurLayer!.fittedW).toBe(vec.expected.blur_layer.fitted_w);
          expect(res.blurLayer!.fittedH).toBe(vec.expected.blur_layer.fitted_h);
          expect(res.blurLayer!.posX).toBe(vec.expected.blur_layer.pos_x);
          expect(res.blurLayer!.posY).toBe(vec.expected.blur_layer.pos_y);
          expectClose(res.blurLayer!.cx, vec.expected.blur_layer.cx, `${vec.id}.blur.cx`);
          expectClose(res.blurLayer!.cy, vec.expected.blur_layer.cy, `${vec.id}.blur.cy`);
          expect(res.blurLayer!.sigma).toBe(vec.expected.blur_layer.sigma);
          expectClose(res.blurLayer!.scale, vec.expected.blur_layer.scale, `${vec.id}.blur.scale`);
        }
        if (vec.expected.transformed_test_point) {
          const [lx, ly] = vec.input.local_test_point as [number, number];
          const warped = applyAffineMatrixToPoint(res.affineMatrix, lx, ly);
          expectClose(warped.x, vec.expected.transformed_test_point.x, `${vec.id}.pt.x`);
          expectClose(warped.y, vec.expected.transformed_test_point.y, `${vec.id}.pt.y`);
          const rotPt = transformPoint(
            res.posX + lx,
            res.posY + ly,
            res.cx,
            res.cy,
            vec.input.rotation_deg,
          );
          expectClose(rotPt.x, vec.expected.transformed_test_point.x, `${vec.id}.rotPt.x`);
          expectClose(rotPt.y, vec.expected.transformed_test_point.y, `${vec.id}.rotPt.y`);
        }
      } else if (
        vec.category === "speaker_foreground" ||
        vec.category === "alpha_preservation"
      ) {
        const res = computeSpeakerForegroundLayout({
          srcW: vec.input.src_w,
          srcH: vec.input.src_h,
          seqW: vec.input.seq_w,
          seqH: vec.input.seq_h,
          fgScale: vec.input.fg_scale,
          panX: vec.input.pan_x,
          panY: vec.input.pan_y,
          rotationDeg: vec.input.rotation_deg,
        });
        expectClose(res.baseScale, vec.expected.base_scale, `${vec.id}.baseScale`);
        expect(res.baseW).toBe(vec.expected.base_w);
        expect(res.baseH).toBe(vec.expected.base_h);
        expect(res.fittedW).toBe(vec.expected.fitted_w);
        expect(res.fittedH).toBe(vec.expected.fitted_h);
        expectClose(res.anchorX, vec.expected.anchor_x, `${vec.id}.anchorX`);
        expectClose(res.anchorY, vec.expected.anchor_y, `${vec.id}.anchorY`);
        expect(res.posX).toBe(vec.expected.pos_x);
        expect(res.posY).toBe(vec.expected.pos_y);
        expect(res.preserveAlpha).toBe(vec.expected.preserve_alpha);
      } else if (vec.category === "overlay") {
        const res = computeOverlayLayout({
          seqW: vec.input.seq_w,
          seqH: vec.input.seq_h,
          xPercent: vec.input.x_percent,
          yPercent: vec.input.y_percent,
          scale: vec.input.scale,
          rotationDeg: vec.input.rotation_deg,
          opacity: vec.input.opacity,
          srcW: vec.input.src_w,
          srcH: vec.input.src_h,
        });
        expect(res.width).toBe(vec.expected.width);
        expect(res.height).toBe(vec.expected.height);
        expectClose(res.centerX, vec.expected.center_x, `${vec.id}.centerX`);
        expectClose(res.centerY, vec.expected.center_y, `${vec.id}.centerY`);
        expect(res.posX).toBe(vec.expected.pos_x);
        expect(res.posY).toBe(vec.expected.pos_y);
        expectClose(res.opacity, vec.expected.opacity, `${vec.id}.opacity`);
      } else if (vec.category === "subtitle") {
        const res = computeSubtitleY(
          vec.input.style_y_percent,
          vec.input.seq_h,
          vec.input.seq_w,
        );
        expect(res.y).toBe(vec.expected.y);
        expect(res.centerX).toBe(vec.expected.center_x);
        expectClose(res.yPercent, vec.expected.y_percent, `${vec.id}.yPercent`);
        expect(res.safeMarginX).toBe(vec.expected.safe_margin_x);
        expect(res.safeMarginY).toBe(vec.expected.safe_margin_y);
        expect(res.clamped).toBe(vec.expected.clamped);
      }
    }
  });

  it("normalizes legacy fitMode aliases and half-up rounding deterministically", () => {
    expect(normalizeFitMode("cover")).toBe("fill");
    expect(normalizeFitMode("contain")).toBe("fit");
    expect(normalizeFitMode("fit_blur")).toBe("fit_blur");
    expect(roundHalfUp(10.5)).toBe(11);
    expect(roundHalfUp(-10.5)).toBe(-10);
  });

  it("handles subtitle safe-margin clamping for non-canonical resolutions", () => {
    const subTop = computeSubtitleY(1, 1080, 1920);
    const subBottom = computeSubtitleY(99, 1080, 1920);
    expect(subTop.clamped).toBe(true);
    expect(subBottom.clamped).toBe(true);
    expect(subTop.y).toBeGreaterThanOrEqual(subTop.safeMarginY);
    expect(subBottom.y).toBeLessThanOrEqual(1080 - subBottom.safeMarginY);
  });
});

describe("Tier 1 Feature Tests — timelineStore & types/clip", () => {
  beforeEach(resetAllStores);

  it("evaluates linear, ease_in, ease_out, and hold keyframes accurately", () => {
    const clip = makeClip({
      id: "kf_clip",
      trackId: "trk_v_speaker",
      startFrame: 0,
      endFrame: 100,
      keyframes: [
        {
          property: "opacity",
          keyframes: [
            { frame: 0, value: 0, interpolation: "linear" },
            { frame: 100, value: 1, interpolation: "linear" },
          ],
        },
        {
          property: "scale",
          keyframes: [
            { frame: 0, value: 1, interpolation: "ease_in" },
            { frame: 100, value: 2, interpolation: "linear" },
          ],
        },
        {
          property: "pan_x",
          keyframes: [
            { frame: 0, value: 0, interpolation: "ease_out" },
            { frame: 100, value: 100, interpolation: "linear" },
          ],
        },
        {
          property: "rotation",
          keyframes: [
            { frame: 0, value: 0, interpolation: "hold" },
            { frame: 50, value: 45, interpolation: "hold" },
          ],
        },
      ],
    });

    const mid = evaluateKeyframeTracks(clip.keyframes, 50);
    expect(mid.opacity).toBeCloseTo(0.5, 6);
    expect(mid.scale).toBeCloseTo(1.25, 6); // ease_in t^2 = 0.25 -> 1 + 0.25
    expect(mid.pan_x).toBeCloseTo(75, 6); // ease_out 1-(1-t)^2 = 0.75
    expect(mid.rotation).toBe(45);

    const earlyHold = evaluateKeyframeTracks(clip.keyframes, 49);
    expect(earlyHold.rotation).toBe(0);
  });

  it("computes settled keyframe values past final keyframe for export parity", () => {
    const clip = makeClip({
      id: "kf_settled",
      trackId: "trk_v_overlay",
      startFrame: 0,
      endFrame: 90,
      transform: {
        x: 50,
        y: 50,
        scale: 1,
        panX: 0,
        panY: 0,
        rotation: 0,
        fitMode: "fit",
        opacity: 1,
      },
      keyframes: [
        {
          property: "opacity",
          keyframes: [
            { frame: 0, value: 0.2, interpolation: "linear" },
            { frame: 30, value: 0.9, interpolation: "linear" },
          ],
        },
      ],
    });
    const settled = evaluateSettledKeyframes(clip.keyframes);
    expect(settled.opacity).toBeCloseTo(0.9, 6);
    expect(evaluateKeyframeTracks(clip.keyframes, 85).opacity).toBeCloseTo(0.9, 6);
  });

  it("manages clip effects and keyframe mutations with undo/redo", () => {
    const clip = makeClip({ id: "fx_clip", trackId: "trk_v_speaker", startFrame: 0, endFrame: 60 });
    useTimelineStore.getState().setClips([clip]);

    const resEff = editingEngine.setClipEffect("fx_clip", {
      id: "eff_blur",
      type: "blur",
      enabled: true,
      parameters: { radius: 8 },
    });
    expect(resEff.ok).toBe(true);
    expect(useTimelineStore.getState().clips[0].effects).toHaveLength(1);

    const resKf = editingEngine.addClipKeyframe("fx_clip", "scale", {
      frame: 15,
      value: 1.4,
      interpolation: "ease_out",
    });
    expect(resKf.ok).toBe(true);
    expect(
      useTimelineStore
        .getState()
        .clips[0].keyframes?.find((k) => k.property === "scale")?.keyframes,
    ).toHaveLength(1);

    useHistoryStore.getState().undo();
    expect(useTimelineStore.getState().clips[0].keyframes ?? []).toHaveLength(0);
    useHistoryStore.getState().undo();
    expect(useTimelineStore.getState().clips[0].effects ?? []).toHaveLength(0);
  });

  it("validates nested sequence depth <= 3 and detects direct/indirect cycles", () => {
    const makeSeqWithNested = (id: string, targetId?: string): Sequence =>
      createDefaultSequence({
        id,
        clips: targetId
          ? [
              makeClip({
                id: `nested_${id}_${targetId}`,
                trackId: "trk_v_speaker",
                mediaType: "nested_sequence",
                nestedSequenceId: targetId,
              }),
            ]
          : [],
      });

    const seqA = makeSeqWithNested("seq_a", "seq_b");
    const seqB = makeSeqWithNested("seq_b", "seq_c");
    const seqC = makeSeqWithNested("seq_c");
    const seqs = [seqA, seqB, seqC];

    expect(validateNestedSequenceReference("seq_c", "seq_c", seqs).ok).toBe(false);
    expect(validateNestedSequenceReference("seq_c", "seq_a", seqs).reason).toBe(
      "nested_sequence_cycle",
    );
    expect(validateNestedSequenceReference("seq_a", "seq_c", seqs).ok).toBe(true);
  });

  it("supports track targeting, mute, solo, hidden, locked flags and track CRUD", () => {
    const tl = useTimelineStore.getState();
    tl.updateTrack("trk_v_broll", { locked: true, hidden: true });
    tl.updateTrack("trk_a_voice", { solo: true, targeted: false });
    tl.updateTrack("trk_a_sfx", { muted: true });

    const tracks = useTimelineStore.getState().tracks;
    expect(tracks.find((t) => t.id === "trk_v_broll")?.locked).toBe(true);
    expect(tracks.find((t) => t.id === "trk_v_broll")?.hidden).toBe(true);
    expect(tracks.find((t) => t.id === "trk_a_voice")?.solo).toBe(true);
    expect(tracks.find((t) => t.id === "trk_a_voice")?.targeted).toBe(false);
    expect(tracks.find((t) => t.id === "trk_a_sfx")?.muted).toBe(true);
  });
});

describe("Tier 1 Feature Tests — editingEngine", () => {
  beforeEach(resetAllStores);

  it("performs Razor split (C), Trim, and Roll edits accurately with undo parity", () => {
    const c1 = makeClip({ id: "c1", trackId: "trk_v_speaker", startFrame: 0, endFrame: 60 });
    const c2 = makeClip({
      id: "c2",
      trackId: "trk_v_speaker",
      startFrame: 60,
      endFrame: 120,
      sourceIn: 0,
      sourceOut: 2,
      totalDurationSeconds: 10,
    });
    useTimelineStore.getState().setClips([c1, c2]);

    const splitRes = editingEngine.splitClipAtFrame("c1", 30);
    expect(splitRes.ok).toBe(true);
    expect(useTimelineStore.getState().clips.filter((c) => c.trackId === "trk_v_speaker")).toHaveLength(3);

    const trimRes = editingEngine.trimClip("c2", "END", 150);
    expect(trimRes.ok).toBe(true);
    expect(useTimelineStore.getState().clips.find((c) => c.id === "c2")?.endFrame).toBe(150);

    const rightHalf = useTimelineStore
      .getState()
      .clips.find((c) => c.trackId === "trk_v_speaker" && c.startFrame === 30 && c.endFrame === 60)!;
    const rollRes = editingEngine.rollEdit(rightHalf.id, "c2", 75);
    expect(rollRes.ok).toBe(true);
    expect(useTimelineStore.getState().clips.find((c) => c.id === rightHalf.id)?.endFrame).toBe(75);
    expect(useTimelineStore.getState().clips.find((c) => c.id === "c2")?.startFrame).toBe(75);
  });

  it("performs Slip and Slide edits while preserving invariants", () => {
    const left = makeClip({
      id: "l",
      trackId: "trk_v_speaker",
      startFrame: 0,
      endFrame: 40,
      totalDurationSeconds: 10,
    });
    const mid = makeClip({
      id: "m",
      trackId: "trk_v_speaker",
      startFrame: 40,
      endFrame: 80,
      sourceIn: 1,
      sourceOut: 5,
      totalDurationSeconds: 12,
    });
    const right = makeClip({
      id: "r",
      trackId: "trk_v_speaker",
      startFrame: 80,
      endFrame: 120,
      sourceIn: 2,
      sourceOut: 6,
      totalDurationSeconds: 12,
    });
    useTimelineStore.getState().setClips([left, mid, right]);

    const slip = editingEngine.slipEdit("m", 2);
    expect(slip.ok).toBe(true);
    const afterSlip = useTimelineStore.getState().clips.find((c) => c.id === "m")!;
    expect(afterSlip.sourceIn).toBeCloseTo(3, 5);
    expect(afterSlip.sourceOut).toBeCloseTo(7, 5);
    expect(afterSlip.startFrame).toBe(40);
    expect(afterSlip.endFrame).toBe(80);

    const slide = editingEngine.slideEdit("m", 10);
    expect(slide.ok).toBe(true);
    const clipsAfterSlide = useTimelineStore.getState().clips;
    expect(clipsAfterSlide.find((c) => c.id === "l")?.endFrame).toBe(50);
    expect(clipsAfterSlide.find((c) => c.id === "m")?.startFrame).toBe(50);
    expect(clipsAfterSlide.find((c) => c.id === "m")?.endFrame).toBe(90);
    expect(clipsAfterSlide.find((c) => c.id === "r")?.startFrame).toBe(90);
  });

  it("performs Copy, Cut, Paste, and Duplicate at playhead", () => {
    const clip = makeClip({ id: "src", trackId: "trk_v_speaker", startFrame: 0, endFrame: 30 });
    useTimelineStore.getState().setClips([clip]);
    useTimelineStore.getState().selectClips(["src"]);

    expect(editingEngine.copySelection(["src"]).ok).toBe(true);
    useNavigationStore.getState().setPlayheadFrame(60);
    expect(editingEngine.pasteAtPlayhead("trk_v_speaker", 60).ok).toBe(true);
    expect(useTimelineStore.getState().clips).toHaveLength(2);
    expect(useTimelineStore.getState().clips.some((c) => c.startFrame === 60 && c.endFrame === 90)).toBe(true);

    expect(editingEngine.duplicateSelection(["src"]).ok).toBe(true);
    expect(useTimelineStore.getState().clips).toHaveLength(3);

    expect(editingEngine.cutSelection(["src"]).ok).toBe(true);
    expect(useTimelineStore.getState().clips.some((c) => c.id === "src")).toBe(false);
    expect(useTimelineStore.getState().clipboard?.clips).toHaveLength(1);
  });

  it("performs Insert (,), Overwrite (.), and Close Gap operations", () => {
    const c1 = makeClip({ id: "c1", trackId: "trk_v_speaker", startFrame: 0, endFrame: 30 });
    const c2 = makeClip({ id: "c2", trackId: "trk_v_speaker", startFrame: 60, endFrame: 120 });
    useTimelineStore.getState().setClips([c1, c2]);

    const gaps = editingEngine.detectTrackGapsForTrack("trk_v_speaker");
    expect(gaps).toEqual([
      { trackId: "trk_v_speaker", startFrame: 30, endFrame: 60, durationFrames: 30 },
    ]);

    expect(editingEngine.closeGap("trk_v_speaker", 30, 60).ok).toBe(true);
    expect(useTimelineStore.getState().clips.find((c) => c.id === "c2")?.startFrame).toBe(30);

    const insClip = makeClip({ id: "ins", trackId: "trk_v_speaker", startFrame: 0, endFrame: 20 });
    expect(editingEngine.insertClipsAtFrame([insClip], 30, "trk_v_speaker").ok).toBe(true);
    expect(useTimelineStore.getState().clips.find((c) => c.id === "c2")?.startFrame).toBe(50);

    const ovClip = makeClip({
      id: "ov",
      name: "Overwrite Segment",
      trackId: "trk_v_speaker",
      startFrame: 0,
      endFrame: 20,
    });
    expect(editingEngine.overwriteClipsAtFrame([ovClip], 10, "trk_v_speaker").ok).toBe(true);
    expect(
      useTimelineStore
        .getState()
        .clips.some((c) => c.name === "Overwrite Segment" && c.startFrame === 10 && c.endFrame === 30),
    ).toBe(true);
  });

  it("performs Link (Ctrl+L), Group (Ctrl+G), and commitDragTransaction 1-step coalescing", () => {
    const vClip = makeClip({ id: "v", trackId: "trk_v_speaker", startFrame: 0, endFrame: 60 });
    const aClip = makeClip({
      id: "a",
      trackId: "trk_a_voice",
      startFrame: 0,
      endFrame: 60,
      mediaType: "audio",
    });
    useTimelineStore.getState().setClips([vClip, aClip]);

    expect(editingEngine.toggleLinkSelection(["v", "a"]).ok).toBe(true);
    const linked = useTimelineStore.getState().clips;
    expect(linked[0].linkGroupId).toBeTruthy();
    expect(linked[0].linkGroupId).toBe(linked[1].linkGroupId);

    expect(editingEngine.toggleGroupSelection(["v", "a"]).ok).toBe(true);
    const grouped = useTimelineStore.getState().clips;
    expect(grouped[0].groupId).toBeTruthy();
    expect(grouped[0].groupId).toBe(grouped[1].groupId);

    // Coalesce multi-frame drag preview into 1 history entry
    const undoBefore = useHistoryStore.getState().undoStack.length;
    const beforeSnapshot = structuredClone(useTimelineStore.getState().clips);
    for (const delta of [2, 5, 9, 15]) {
      useTimelineStore.getState().setClips(
        beforeSnapshot.map((c) => ({
          ...c,
          startFrame: c.startFrame + delta,
          endFrame: c.endFrame + delta,
        })),
      );
    }
    const txRes = editingEngine.commitDragTransaction(beforeSnapshot, "Drag Move");
    expect(txRes.ok).toBe(true);
    expect(useHistoryStore.getState().undoStack.length).toBe(undoBefore + 1);
    useHistoryStore.getState().undo();
    expect(useTimelineStore.getState().clips.find((c) => c.id === "v")?.startFrame).toBe(0);
  });
});

describe("Tier 1 Feature Tests — timecode, marker, navigationStore & snapping", () => {
  beforeEach(resetAllStores);

  it("converts frames <-> SMPTE timecode accurately across 24, 25, 30, and 60fps", () => {
    for (const fps of [24, 25, 30, 60]) {
      const targetFrames = fps * 65 + Math.floor(fps / 2);
      const tc = framesToTimecode(targetFrames, fps);
      expect(timecodeToFrames(tc, fps)).toBe(targetFrames);
    }
    expect(timecodeToFrames("120", 30)).toBe(120);
    expect(timecodeToFrames("1:05", 30)).toBe(35);
    expect(clampFrame(-50, 0, 100)).toBe(0);
    expect(framesToSeconds(90, 30)).toBeCloseTo(3.0, 6);
    expect(secondsToFrames(2.5, 24)).toBe(60);
    expect(getPixelsPerFrame(2, 30)).toBe(6);
  });

  it("creates markers, navigates next/prev markers, and cycles colors", () => {
    const m1 = createTimelineMarker(30, { name: "Hook", colorName: "blue" });
    const m2 = createTimelineMarker(120, { name: "Drop", colorName: "green" });
    const m3 = createTimelineMarker(240, { name: "Outro", colorName: "orange" });
    useNavigationStore.getState().setMarkers([m1, m2, m3]);

    expect(findNextMarkerFrame([m3, m1, m2], 30)).toBe(120);
    expect(findPrevMarkerFrame([m3, m1, m2], 120)).toBe(30);
    expect(findNextMarkerFrame([m1, m2, m3], 240)).toBeNull();
    expect(getNextMarkerColor(MARKER_COLOR_PRESETS[MARKER_COLOR_ORDER[0]])).toBe(
      MARKER_COLOR_PRESETS[MARKER_COLOR_ORDER[1]],
    );
  });

  it("collects snap candidates and finds closest snap frame within 8px threshold", () => {
    const clipA = makeClip({ id: "a", trackId: "trk_v_speaker", startFrame: 100, endFrame: 200 });
    const candidates = collectSnapCandidateFrames([clipA], new Set<string>(), {
      playheadFrame: 45,
      markers: [createTimelineMarker(300)],
      inMarkFrame: 25,
      outMarkFrame: 350,
    });
    expect(candidates).toEqual(expect.arrayContaining([0, 25, 45, 100, 200, 300, 350]));

    // At zoom=1, fps=30 -> ppf=3px/frame, 8px threshold -> 2 frames = 6px snaps!
    const snapHit = findBestSnapFrame(98, candidates, 3);
    expect(snapHit.snappedFrame).toBe(100);
    expect(snapHit.snapDeltaFrames).toBe(2);
    expect(snapHit.matchedCandidate).toBe(100);
  });

  it("manages navigationStore playhead, In/Out marks, zoom, and display toggles", () => {
    const nav = useNavigationStore.getState();
    nav.setPlayheadFrame(75);
    nav.setInOutMarks(30, 150);
    nav.setZoom(4);
    nav.toggleWaveforms();
    nav.toggleThumbnails();
    nav.toggleClipNames();

    const state = useNavigationStore.getState();
    expect(state.playheadFrame).toBe(75);
    expect(state.inMarkFrame).toBe(30);
    expect(state.outMarkFrame).toBe(150);
    expect(state.timelineZoom).toBe(4);
    expect(state.showWaveforms).toBe(false);
    expect(state.showThumbnails).toBe(false);
    expect(state.showClipNames).toBe(false);
  });
});

describe("Tier 1 Feature Tests — keyboardShortcuts", () => {
  beforeEach(resetAllStores);

  it("maps core Premiere-style transport, tool, and edit shortcuts", () => {
    expect(resolveNleShortcutAction(makeKeyEvent({ key: "v" }))).toBe("TOOL_SELECT");
    expect(resolveNleShortcutAction(makeKeyEvent({ key: "c" }))).toBe("TOOL_RAZOR");
    expect(resolveNleShortcutAction(makeKeyEvent({ key: "b" }))).toBe("TOOL_ROLL");
    expect(resolveNleShortcutAction(makeKeyEvent({ key: "n" }))).toBe("TOGGLE_SNAP");
    expect(resolveNleShortcutAction(makeKeyEvent({ key: "h" }))).toBe("TOOL_HAND");
    expect(resolveNleShortcutAction(makeKeyEvent({ key: " ", code: "Space" }))).toBe("TOGGLE_PLAY");
    expect(resolveNleShortcutAction(makeKeyEvent({ key: "j" }))).toBe("SHUTTLE_REVERSE");
    expect(resolveNleShortcutAction(makeKeyEvent({ key: "k" }))).toBe("SHUTTLE_PAUSE");
    expect(resolveNleShortcutAction(makeKeyEvent({ key: "l" }))).toBe("SHUTTLE_FORWARD");
    expect(resolveNleShortcutAction(makeKeyEvent({ key: "m" }))).toBe("ADD_MARKER");
    expect(resolveNleShortcutAction(makeKeyEvent({ key: "i" }))).toBe("SET_IN_MARK");
    expect(resolveNleShortcutAction(makeKeyEvent({ key: "o" }))).toBe("SET_OUT_MARK");
    expect(resolveNleShortcutAction(makeKeyEvent({ key: "Delete", shiftKey: true }))).toBe(
      "RIPPLE_DELETE",
    );
    expect(resolveNleShortcutAction(makeKeyEvent({ key: "\\" }))).toBe("FIT_ZOOM");
    expect(resolveNleShortcutAction(makeKeyEvent({ key: "," }))).toBe("INSERT_AT_PLAYHEAD");
    expect(resolveNleShortcutAction(makeKeyEvent({ key: "." }))).toBe("OVERWRITE_AT_PLAYHEAD");
    expect(resolveNleShortcutAction(makeKeyEvent({ key: "=", shiftKey: true }))).toBe(
      "TRACK_HEIGHT_INCREASE",
    );
    expect(resolveNleShortcutAction(makeKeyEvent({ key: "-", shiftKey: true }))).toBe(
      "TRACK_HEIGHT_DECREASE",
    );
  });

  it("maps Ctrl/Cmd modified Undo, Redo, Clipboard, Link, and Group shortcuts", () => {
    expect(resolveNleShortcutAction(makeKeyEvent({ key: "z", ctrlKey: true }))).toBe("UNDO");
    expect(
      resolveNleShortcutAction(makeKeyEvent({ key: "z", ctrlKey: true, shiftKey: true })),
    ).toBe("REDO");
    expect(resolveNleShortcutAction(makeKeyEvent({ key: "c", ctrlKey: true }))).toBe("COPY");
    expect(resolveNleShortcutAction(makeKeyEvent({ key: "x", ctrlKey: true }))).toBe("CUT");
    expect(resolveNleShortcutAction(makeKeyEvent({ key: "v", ctrlKey: true }))).toBe("PASTE");
    expect(resolveNleShortcutAction(makeKeyEvent({ key: "d", ctrlKey: true }))).toBe("DUPLICATE");
    expect(resolveNleShortcutAction(makeKeyEvent({ key: "l", ctrlKey: true }))).toBe(
      "TOGGLE_LINK",
    );
    expect(resolveNleShortcutAction(makeKeyEvent({ key: "g", ctrlKey: true }))).toBe(
      "TOGGLE_GROUP",
    );
  });

  it("ignores shortcuts when typing inside <input>, <textarea>, <select>, or contentEditable", () => {
    const inputTarget = { tagName: "INPUT" } as unknown as EventTarget;
    const textareaTarget = { tagName: "TEXTAREA" } as unknown as EventTarget;
    const selectTarget = { tagName: "SELECT" } as unknown as EventTarget;
    const contentEditableTarget = {
      tagName: "DIV",
      isContentEditable: true,
    } as unknown as EventTarget;

    expect(isEditableKeyboardTarget(inputTarget)).toBe(true);
    expect(isEditableKeyboardTarget(textareaTarget)).toBe(true);
    expect(isEditableKeyboardTarget(selectTarget)).toBe(true);
    expect(isEditableKeyboardTarget(contentEditableTarget)).toBe(true);

    expect(resolveNleShortcutAction(makeKeyEvent({ key: "c", target: inputTarget }))).toBeNull();
    expect(
      handleNleKeyDown(makeKeyEvent({ key: " ", code: "Space", target: textareaTarget })),
    ).toBe(false);
  });

  it("executes tool change, snap toggle, marker add, and In/Out via handleNleKeyDown", () => {
    const onTogglePlay = vi.fn();
    useNavigationStore.getState().setPlayheadFrame(48);

    expect(handleNleKeyDown(makeKeyEvent({ key: "b" }))).toBe(true);
    expect(useTimelineStore.getState().activeTool).toBe("roll");

    expect(handleNleKeyDown(makeKeyEvent({ key: "n" }))).toBe(true);
    expect(useNavigationStore.getState().snapEnabled).toBe(false);

    expect(handleNleKeyDown(makeKeyEvent({ key: "m" }))).toBe(true);
    expect(useNavigationStore.getState().markers.map((m) => m.frame)).toContain(48);

    expect(handleNleKeyDown(makeKeyEvent({ key: "i" }))).toBe(true);
    expect(useNavigationStore.getState().inMarkFrame).toBe(48);

    expect(handleNleKeyDown(makeKeyEvent({ key: " ", code: "Space" }), { onTogglePlay })).toBe(
      true,
    );
    expect(onTogglePlay).toHaveBeenCalledTimes(1);
  });

  it("triggers Shift+= track height growth and Ctrl+Z undo end-to-end via handleNleKeyDown", () => {
    const beforeHeight = useTimelineStore.getState().tracks[0].height;
    expect(handleNleKeyDown(makeKeyEvent({ key: "=", shiftKey: true }))).toBe(true);
    expect(useTimelineStore.getState().tracks[0].height).toBeGreaterThan(beforeHeight);

    const c = makeClip({ id: "undo_k", trackId: "trk_v_speaker", startFrame: 0, endFrame: 60 });
    useTimelineStore.getState().setClips([c]);
    editingEngine.splitClipAtFrame("undo_k", 30);
    expect(useTimelineStore.getState().clips).toHaveLength(2);

    expect(handleNleKeyDown(makeKeyEvent({ key: "z", ctrlKey: true }))).toBe(true);
    expect(useTimelineStore.getState().clips).toHaveLength(1);
  });
});
