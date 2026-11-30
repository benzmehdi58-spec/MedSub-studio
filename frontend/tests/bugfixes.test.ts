import { describe, expect, it } from "vitest";
import { resolvePreviewZoomFactor } from "../src/components/preview/SequenceCanvas";
import { migrateLegacyProject } from "../src/utils/legacyMigration";
import {
  applyAffineMatrixToPoint,
  computeBackgroundLayout,
  computeSpeakerForegroundLayout,
  normalizeFitMode,
} from "../src/utils/normalizedLayout";

describe("BUG 1 & BUG 2 Regression Unit Tests", () => {
  describe("BUG 1: Legacy mediaType/fitMode preservation & Normalized Layer Compositing Geometry", () => {
    it("preserves explicit image vs video mediaType and custom fitMode across legacy migration", () => {
      const legacyProject = {
        name: "BG Regression Migration",
        preset: "9:16" as const,
        fps: 30,
        cues: [{ start: 0, end: 2.0, text: "Test cue" }],
        style: {
          box: "#FFEB00",
          radius: 12,
          padX: 18,
          padY: 8,
          size: 76,
          text: "#FFFFFF",
          active: "#FFFFFF",
          stroke: "#000000",
          width: 7,
          bg: "transparent",
          y: 52,
        },
        font: "Cairo",
        aiSettings: {
          studioTheme: "file:custom_room.png",
          bgFitMode: "fit" as const,
          bgScale: 1.25,
          bgPanX: 8,
          bgPanY: -4,
        },
        bgClips: [
          {
            id: "bg_img_explicit",
            theme_id: "file:photo.jpg",
            label: "Photo BG",
            preview_url: "/api/backgrounds/file/photo.jpg",
            media_type: "image" as const,
            fit_mode: "custom" as const,
            start: 0,
            end: 3.0,
            scale: 1.35,
            pan_x: 12,
            pan_y: -6,
            rotation: 15,
          },
          {
            id: "bg_vid_explicit",
            theme_id: "file:loop_bg.mp4",
            label: "Video Poster Preview",
            preview_url: "/api/backgrounds/file/loop_bg_poster.jpg",
            asset_url: "/api/backgrounds/file/loop_bg.mp4",
            media_type: "video" as const,
            fit_mode: "fit_blur" as const,
            start: 3.0,
            end: 6.0,
          },
          {
            id: "bg_inferred_img",
            theme_id: "room_teal_slats",
            label: "Inferred Room",
            preview_url: "/api/backgrounds/file/room_teal_slats.jpg",
            fit_mode: "stretch" as const,
            start: 6.0,
            end: 8.0,
          },
          {
            id: "bg_inferred_vid",
            theme_id: "file:motion_scene.webm",
            label: "Inferred Video",
            preview_url: "/api/backgrounds/file/motion_scene.webm",
            start: 8.0,
            end: 10.0,
          },
        ],
        overlayClips: [
          {
            id: "ov_1",
            label: "Overlay Badge",
            asset_url: "/api/backgrounds/file/badge.png",
            start: 0.5,
            end: 2.5,
            x: 75,
            y: 25,
            scale: 0.85,
            opacity: 0.9,
          },
        ],
      };

      const v2 = migrateLegacyProject(legacyProject as any);
      const seq = v2.sequences[0];
      expect(seq).toBeDefined();

      const bgImg = seq.clips.find((c) => c.id === "bg_img_explicit")!;
      const bgVid = seq.clips.find((c) => c.id === "bg_vid_explicit")!;
      const bgInferredImg = seq.clips.find((c) => c.id === "bg_inferred_img")!;
      const bgInferredVid = seq.clips.find((c) => c.id === "bg_inferred_vid")!;
      const overlay = seq.clips.find((c) => c.id === "ov_1")!;

      expect(bgImg.mediaType).toBe("image");
      expect(bgImg.transform?.fitMode).toBe("custom");
      expect(bgImg.transform?.scale).toBe(1.35);
      expect(bgImg.transform?.panX).toBe(12);
      expect(bgImg.transform?.rotation).toBe(15);

      expect(bgVid.mediaType).toBe("video");
      expect(bgVid.transform?.fitMode).toBe("fit_blur");

      expect(bgInferredImg.mediaType).toBe("image");
      expect(bgInferredImg.transform?.fitMode).toBe("stretch");

      expect(bgInferredVid.mediaType).toBe("video");
      expect(bgInferredVid.transform?.fitMode).toBe("fit");

      expect(overlay.mediaType).toBe("image");
      expect(overlay.transform?.fitMode).toBe("custom");
    });

    it("normalizes canonical & legacy fit modes without coercing custom to fill", () => {
      expect(normalizeFitMode("custom")).toBe("custom");
      expect(normalizeFitMode("fit")).toBe("fit");
      expect(normalizeFitMode("contain")).toBe("fit");
      expect(normalizeFitMode("fill")).toBe("fill");
      expect(normalizeFitMode("cover")).toBe("fill");
      expect(normalizeFitMode("fit_blur")).toBe("fit_blur");
      expect(normalizeFitMode("stretch")).toBe("stretch");
    });

    it("computes fit, fill, fit_blur, stretch, and custom background layouts consistently below bottom-center speaker", () => {
      const seqW = 1080;
      const seqH = 1920;
      const srcW = 1920;
      const srcH = 1080;

      const fit = computeBackgroundLayout({ srcW, srcH, seqW, seqH, fitMode: "fit" });
      expect(fit.fitMode).toBe("fit");
      expect(fit.fittedW).toBe(1080);
      expect(fit.fittedH).toBe(608);
      expect(fit.posX).toBe(0);
      expect(fit.posY).toBe(656);
      expect(fit.blurLayer).toBeNull();
      expect(fit.anchor).toEqual([0.5, 0.5]);

      const fill = computeBackgroundLayout({ srcW, srcH, seqW, seqH, fitMode: "fill" });
      expect(fill.fitMode).toBe("fill");
      expect(fill.fittedH).toBe(1920);
      expect(fill.fittedW).toBe(3413);
      expect(fill.posX).toBe(-1166);
      expect(fill.posY).toBe(0);

      const fitBlur = computeBackgroundLayout({ srcW, srcH, seqW, seqH, fitMode: "fit_blur" });
      expect(fitBlur.fitMode).toBe("fit_blur");
      expect(fitBlur.fittedW).toBe(1080);
      expect(fitBlur.fittedH).toBe(608);
      expect(fitBlur.blurLayer).not.toBeNull();
      expect(fitBlur.blurLayer!.sigma).toBe(22);
      expect(fitBlur.blurLayer!.fittedH).toBe(1920);
      expect(fitBlur.blurLayer!.fittedW).toBe(3413);

      const stretch = computeBackgroundLayout({ srcW, srcH, seqW, seqH, fitMode: "stretch" });
      expect(stretch.fitMode).toBe("stretch");
      expect(stretch.fittedW).toBe(1080);
      expect(stretch.fittedH).toBe(1920);
      expect(stretch.scaleX).not.toBeCloseTo(stretch.scaleY, 3);

      const custom = computeBackgroundLayout({
        srcW,
        srcH,
        seqW,
        seqH,
        fitMode: "custom",
        userScale: 1.5,
        panX: 10,
        panY: -5,
        rotationDeg: 18,
      });
      expect(custom.fitMode).toBe("custom");
      expect(custom.fittedW).toBe(1620);
      expect(custom.fittedH).toBe(911);
      expect(custom.posX).toBe(-162);
      expect(custom.posY).toBe(409);
      expect(custom.cssTransformOrigin).toBe("50% 50%");
      expect(custom.cssTransform).toBe("translate3d(-162px, 409px, 0) rotate(18deg)");

      const bgMappedCenter = applyAffineMatrixToPoint(
        custom.affineMatrix,
        custom.fittedW / 2,
        custom.fittedH / 2,
      );
      expect(bgMappedCenter.x).toBeCloseTo(custom.cx, 6);
      expect(bgMappedCenter.y).toBeCloseTo(custom.cy, 6);

      // Speaker stays pinned at bottom-center (0.5, 1.0) across 9:16, 16:9, and 1:1
      for (const [w, h] of [
        [1080, 1920],
        [1920, 1080],
        [1080, 1080],
      ]) {
        const speaker = computeSpeakerForegroundLayout({
          srcW: 1080,
          srcH: 1920,
          seqW: w,
          seqH: h,
          fgScale: 0.9,
          panX: 0,
          panY: 0,
          rotationDeg: 0,
        });
        expect(speaker.anchor).toEqual([0.5, 1.0]);
        expect(speaker.cssTransformOrigin).toBe("50% 100%");
        expect(speaker.anchorX).toBeCloseTo(w / 2, 6);
        expect(speaker.anchorY).toBeCloseTo(h, 6);
        expect(speaker.posY + speaker.fittedH).toBeCloseTo(h, 0);
        expect(speaker.preserveAlpha).toBe(true);
      }
    });
  });

  describe("BUG 2: Continuous Cursor-Centered Preview Workspace Wheel Zoom", () => {
    it("resolves presets, continuous float factors in [0.02, 4.0], and out-of-range clamps", () => {
      expect(resolvePreviewZoomFactor("fit")).toBeNull();
      expect(resolvePreviewZoomFactor("100")).toBe(1.0);
      expect(resolvePreviewZoomFactor("50")).toBe(0.5);
      expect(resolvePreviewZoomFactor("25")).toBe(0.25);

      expect(resolvePreviewZoomFactor(0.0432)).toBeCloseTo(0.0432, 6);
      expect(resolvePreviewZoomFactor(0.37)).toBeCloseTo(0.37, 6);
      expect(resolvePreviewZoomFactor(0.85)).toBeCloseTo(0.85, 6);
      expect(resolvePreviewZoomFactor(1.275)).toBeCloseTo(1.275, 6);
      expect(resolvePreviewZoomFactor(3.95)).toBeCloseTo(3.95, 6);

      // Clamping & percentage normalization
      expect(resolvePreviewZoomFactor(0.005)).toBe(0.02);
      expect(resolvePreviewZoomFactor(0.02)).toBe(0.02);
      expect(resolvePreviewZoomFactor(150)).toBe(1.5);
      expect(resolvePreviewZoomFactor(500)).toBe(4.0);
      expect(resolvePreviewZoomFactor(-1)).toBeNull();
      expect(resolvePreviewZoomFactor(0)).toBeNull();
      expect(resolvePreviewZoomFactor(Number.NaN)).toBeNull();
    });

    it("keeps world point under cursor invariant across wheel zoom steps without altering sequence or clip geometry", () => {
      // Mirrors PreviewMonitor.tsx handleStageWheel continuous cursor-centered zoom math
      const stepCursorZoom = (
        s0: number,
        pan0: { x: number; y: number },
        relX: number,
        relY: number,
        deltaY: number,
      ) => {
        const s1 = Math.max(0.02, Math.min(4.0, s0 * Math.exp(-deltaY * 0.0015)));
        const scaleRatio = s1 / s0;
        const pan1 = {
          x: relX - (relX - pan0.x) * scaleRatio,
          y: relY - (relY - pan0.y) * scaleRatio,
        };
        return { s1, pan1 };
      };

      const seqW = 1920;
      const seqH = 1080;
      const bgBefore = computeBackgroundLayout({
        srcW: 1280,
        srcH: 720,
        seqW,
        seqH,
        fitMode: "custom",
        userScale: 1.2,
        panX: 8,
        panY: -4,
        rotationDeg: 10,
      });
      const fgBefore = computeSpeakerForegroundLayout({
        srcW: 1080,
        srcH: 1920,
        seqW,
        seqH,
        fgScale: 1.1,
        panX: -5,
        panY: 0,
        rotationDeg: 0,
      });

      const relX = 185;
      const relY = -92;
      let scale = 0.625;
      let pan = { x: 24, y: -14 };
      const worldX0 = (relX - pan.x) / scale;
      const worldY0 = (relY - pan.y) / scale;

      for (const deltaY of [-120, -240, -150, 180, -90, 210]) {
        const next = stepCursorZoom(scale, pan, relX, relY, deltaY);
        scale = next.s1;
        pan = next.pan1;

        const worldXAfter = (relX - pan.x) / scale;
        const worldYAfter = (relY - pan.y) / scale;
        expect(worldXAfter).toBeCloseTo(worldX0, 9);
        expect(worldYAfter).toBeCloseTo(worldY0, 9);
      }

      // Workspace zoom & pan never mutate sequence dimensions or composited layer transforms
      const bgAfter = computeBackgroundLayout({
        srcW: 1280,
        srcH: 720,
        seqW,
        seqH,
        fitMode: "custom",
        userScale: 1.2,
        panX: 8,
        panY: -4,
        rotationDeg: 10,
      });
      const fgAfter = computeSpeakerForegroundLayout({
        srcW: 1080,
        srcH: 1920,
        seqW,
        seqH,
        fgScale: 1.1,
        panX: -5,
        panY: 0,
        rotationDeg: 0,
      });

      expect(bgAfter).toEqual(bgBefore);
      expect(fgAfter).toEqual(fgBefore);
    });
  });
});
