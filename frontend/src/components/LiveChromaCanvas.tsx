import React, { useEffect, useRef } from "react";
import type { GreenScreenPreviewMode } from "../types/project";
import { computeSpeakerForegroundLayout } from "../utils/normalizedLayout";

export interface LiveChromaCanvasProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  enabled: boolean;
  keyMode?: "chroma" | "ai";
  matteVideoRef?: React.RefObject<HTMLVideoElement | null>;
  matteUrl?: string;
  aiEdgeRefine?: number;
  aiFeather?: number;
  previewMode?: GreenScreenPreviewMode;
  qualityMode?: "fast" | "balanced" | "high";
  splitPos?: number;
  keyColorHex: string;
  similarity: number;
  blend?: number;
  spillSuppression?: number;
  edgeChoke?: number;
  edgeBlur?: number;
  denoise?: number;
  enableShadow: boolean;
  zoomScale: number;
  // Responsive Sequence Dimensions & Bottom-Center Anchor (Normalized Layout Spec v1.0)
  sequenceWidth?: number;
  sequenceHeight?: number;
  displayStyle?: React.CSSProperties;
  useBottomCenterAnchor?: boolean;
  // Phase 4: AI Scene Matching & Foreground Relighting
  fgBrightness?: number;
  fgContrast?: number;
  fgExposure?: number;
  fgSaturation?: number;
  fgVibrance?: number;
  fgTemperature?: number;
  fgTint?: number;
  fgHighlights?: number;
  fgShadows?: number;
  fgSkinPreserve?: number;
  fgHighlightColor?: string;
  fgShadowColor?: string;
  fgSplitTone?: number;
  fgLightWrap?: number;
  fgRimLight?: number;
  fgDepthContrast?: number;
  fgShadowOpacity?: number;
  fgShadowBlur?: number;
  fgShadowAngle?: number;
  fgShadowDistance?: number;
  fgScale?: number;
  fgPosX?: number;
  fgPosY?: number;
  fgRotation?: number;
  fgAmbientHex?: string;
  fgAmbientIntensity?: number;
  fgLightSpill?: number;
  fgAtmosphere?: number;
}

/**
 * Derive dynamic aspect-preserving internal backing canvas dimensions from sequenceWidth x sequenceHeight.
 */
export function computeChromaCanvasResolution(
  sequenceWidth: number,
  sequenceHeight: number,
  qualityMode: "fast" | "balanced" | "high",
  isPaused: boolean,
): { w: number; h: number } {
  const safeW = Math.max(2, Math.round(Number.isFinite(sequenceWidth) ? sequenceWidth : 1080));
  const safeH = Math.max(2, Math.round(Number.isFinite(sequenceHeight) ? sequenceHeight : 1920));
  const maxDim = Math.max(safeW, safeH);
  const area = safeW * safeH;

  let scale = 1.0;
  if (isPaused || qualityMode === "high") {
    // High quality / paused inspection uses full sequence resolution capped sensibly at 1920px
    scale = Math.min(1.0, 1920 / maxDim);
  } else if (qualityMode === "balanced") {
    // Balanced playback scales proportionally to ~720p pixel budget while preserving exact sequence aspect
    scale = Math.min(1.0, 1280 / maxDim, Math.sqrt((1280 * 720) / area));
  } else {
    scale = Math.min(1.0, 960 / maxDim, Math.sqrt((960 * 540) / area));
  }

  return {
    w: Math.max(2, Math.round(safeW * scale)),
    h: Math.max(2, Math.round(safeH * scale)),
  };
}

/**
 * High-Resolution Real-Time Green-Screen Extractor + Shadow-Corner Keyer +
 * Alpha Matte Refiner + Edge Decontamination + Phase 4 AI Scene Matching.
 *
 * Fixes Problem 2 (Video Quality):
 * - Replaces the old 360x640 low-res buffer with dynamic high-resolution rendering:
 *   Full 1080x1920 native sharpness in "high" mode or whenever paused for inspection,
 *   and 720x1280 HD in "balanced" playback.
 *
 * Fixes Problem 3 (Noise, Rough Edges, Dark Corners & Green Spill):
 * - Multi-patch border sampling + shadow-invariant green-excess detection keys out
 *   unevenly lit / shadowed green-screen corners (e.g. bottom-right dark corners)
 *   without affecting dark hair, glasses frames, or black clothing.
 * - Two-pass alpha matte refinement removes isolated noise speckles, fills tiny
 *   interior pinholes, and applies 3x3 boundary anti-aliasing only on silhouette edges.
 * - Edge color decontamination + luminance-compensated despill eliminates green halos.
 * - Motion-adaptive temporal smoothing stabilizes static edges while keeping moving hands crisp.
 */
export const LiveChromaCanvas: React.FC<LiveChromaCanvasProps> = ({
  videoRef,
  enabled,
  keyMode = "chroma",
  matteVideoRef,
  matteUrl,
  aiEdgeRefine = 0,
  aiFeather = 0,
  previewMode = "composite",
  qualityMode = "high",
  splitPos = 50,
  keyColorHex,
  similarity,
  blend = 0.05,
  spillSuppression = 0.85,
  edgeChoke = 18,
  edgeBlur = 0.6,
  denoise = 1.5,
  enableShadow,
  zoomScale,
  sequenceWidth = 1080,
  sequenceHeight = 1920,
  displayStyle,
  useBottomCenterAnchor,
  fgBrightness = 0,
  fgContrast = 0,
  fgExposure = 0,
  fgSaturation = 0,
  fgVibrance = 0,
  fgTemperature = 0,
  fgTint = 0,
  fgHighlights = 0,
  fgShadows = 0,
  fgSkinPreserve = 85,
  fgHighlightColor = "#FFF6E8",
  fgShadowColor = "#16222F",
  fgSplitTone = 0,
  fgLightWrap = 0,
  fgRimLight = 0,
  fgDepthContrast = 0,
  fgShadowOpacity = 35,
  fgShadowBlur = 18,
  fgShadowAngle = 135,
  fgShadowDistance = 14,
  fgScale = 1.0,
  fgPosX = 0,
  fgPosY = 0,
  fgRotation = 0,
  fgAmbientHex = "#247A84",
  fgAmbientIntensity = 0,
  fgLightSpill = 0,
  fgAtmosphere = 0,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const matteCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const autoKeyRef = useRef<{ r: number; g: number; b: number } | null>(null);
  const rawAlphaBufRef = useRef<Uint8Array | null>(null);
  const refinedAlphaBufRef = useRef<Uint8Array | null>(null);
  const prevAlphaRef = useRef<Uint8Array | null>(null);
  const lastPausedSigRef = useRef<string>("");

  useEffect(() => {
    autoKeyRef.current = null;
    lastPausedSigRef.current = "";
  }, [keyColorHex]);

  useEffect(() => {
    lastPausedSigRef.current = "";
  }, [sequenceWidth, sequenceHeight]);

  useEffect(() => {
    if (!enabled) return;
    let rafId = 0;
    let lastDraw = 0;

    const parseHex = (
      hex: string,
      fallback = { r: 0, g: 215, b: 0 }
    ): { r: number; g: number; b: number } => {
      const clean = (hex || "").replace("#", "").replace(/^0x/i, "").trim();
      if (clean.length === 6) {
        return {
          r: parseInt(clean.slice(0, 2), 16) || 0,
          g: parseInt(clean.slice(2, 4), 16) || 0,
          b: parseInt(clean.slice(4, 6), 16) || 0,
        };
      }
      return fallback;
    };

    const ambientRgb = parseHex(fgAmbientHex, { r: 36, g: 122, b: 132 });
    const hiTintRgb = parseHex(fgHighlightColor, { r: 255, g: 246, b: 232 });
    const shTintRgb = parseHex(fgShadowColor, { r: 22, g: 34, b: 47 });

    const isAiMatte = keyMode === "ai";

    const renderFrame = (ts: number) => {
      rafId = requestAnimationFrame(renderFrame);
      const vid = videoRef.current;
      const canvas = canvasRef.current;
      if (!vid || !canvas || vid.readyState < 2 || vid.videoWidth === 0) return;

      const matteVid = isAiMatte ? matteVideoRef?.current ?? null : null;
      const matteReady = Boolean(matteVid && matteVid.readyState >= 2 && matteVid.videoWidth > 0);
      if (isAiMatte && previewMode !== "original" && !matteReady) {
        if (lastDraw === 0) {
          lastDraw = ts;
        } else {
          return;
        }
      }

      const isPaused = vid.paused || vid.ended;
      const minInterval = isPaused ? 80 : qualityMode === "high" ? 38 : 30;
      if (ts - lastDraw < minInterval) return;

      // Dynamic aspect-preserving resolution derived from active sequenceWidth x sequenceHeight
      const { w, h } = computeChromaCanvasResolution(
        sequenceWidth,
        sequenceHeight,
        qualityMode,
        isPaused,
      );

      // Skip redundant re-computation when paused if frame time & settings are unchanged
      const matteSig = isAiMatte
        ? `_ai_${matteUrl ?? ""}_${aiEdgeRefine}_${aiFeather}_${matteVid ? matteVid.currentTime.toFixed(3) : ""}_${matteVid ? matteVid.readyState : 0}`
        : "";
      const stateSig = `${w}x${h}_${vid.currentTime.toFixed(3)}_${previewMode}_${splitPos}_${keyColorHex}_${similarity}_${blend}_${spillSuppression}_${edgeChoke}_${edgeBlur}_${denoise}_${fgBrightness}_${fgContrast}_${fgExposure}_${fgSaturation}_${fgVibrance}_${fgTemperature}_${fgTint}_${fgHighlights}_${fgShadows}_${fgSkinPreserve}_${fgHighlightColor}_${fgShadowColor}_${fgSplitTone}_${fgLightWrap}_${fgRimLight}_${fgDepthContrast}_${fgAmbientHex}_${fgAmbientIntensity}_${fgLightSpill}_${fgAtmosphere}${matteSig}`;
      if (isPaused && (!isAiMatte || matteReady || previewMode === "original") && lastPausedSigRef.current === stateSig) {
        return;
      }
      lastDraw = ts;
      if (isPaused && (!isAiMatte || matteReady || previewMode === "original")) {
        lastPausedSigRef.current = stateSig;
      } else {
        lastPausedSigRef.current = "";
      }

      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";

      // Frame speaker inside (w, h) using NormalizedSequenceLayout bottom-center (0.5, 1.0)
      const vw = vid.videoWidth;
      const vh = vid.videoHeight;
      const drawLayout = computeSpeakerForegroundLayout({
        srcW: vw,
        srcH: vh,
        seqW: w,
        seqH: h,
        fgScale: 1.0,
        panX: 0,
        panY: 0,
        rotationDeg: 0,
      });

      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(
        vid,
        0,
        0,
        vw,
        vh,
        drawLayout.posX,
        drawLayout.posY,
        drawLayout.baseW,
        drawLayout.baseH,
      );

      if (previewMode === "original") {
        return;
      }

      const imgData = ctx.getImageData(0, 0, w, h);
      const data = imgData.data;
      const totalPixels = w * h;

      if (!rawAlphaBufRef.current || rawAlphaBufRef.current.length !== totalPixels) {
        rawAlphaBufRef.current = new Uint8Array(totalPixels);
      }
      if (!refinedAlphaBufRef.current || refinedAlphaBufRef.current.length !== totalPixels) {
        refinedAlphaBufRef.current = new Uint8Array(totalPixels);
      }
      if (!prevAlphaRef.current || prevAlphaRef.current.length !== totalPixels) {
        prevAlphaRef.current = new Uint8Array(totalPixels);
      }
      const rawAlphaBuf = rawAlphaBufRef.current;
      const refinedAlphaBuf = refinedAlphaBufRef.current;
      const prevAlpha = prevAlphaRef.current;

      const splitX =
        previewMode === "split_compare"
          ? Math.round((Math.max(5, Math.min(95, splitPos)) / 100) * w)
          : -1;

      let kr = 0,
        kg = 215,
        kb = 0;
      let isBlueKey = false;
      let spillMix = 0;

      if (isAiMatte) {
        if (!matteReady || !matteVid) {
          return;
        }
        if (!matteCanvasRef.current) {
          matteCanvasRef.current = document.createElement("canvas");
        }
        const mCanvas = matteCanvasRef.current;
        if (mCanvas.width !== w || mCanvas.height !== h) {
          mCanvas.width = w;
          mCanvas.height = h;
        }
        const mCtx = mCanvas.getContext("2d", { willReadFrequently: true });
        if (!mCtx) return;
        mCtx.imageSmoothingEnabled = true;
        mCtx.imageSmoothingQuality = "high";
        mCtx.clearRect(0, 0, w, h);

        const mw = matteVid.videoWidth;
        const mh = matteVid.videoHeight;
        const cropW = mw > vw && mw - vw <= 2 ? vw : mw;
        const cropH = mh > vh && mh - vh <= 2 ? vh : mh;
        mCtx.drawImage(
          matteVid,
          0,
          0,
          cropW,
          cropH,
          drawLayout.posX,
          drawLayout.posY,
          drawLayout.baseW,
          drawLayout.baseH,
        );

        let matteData: Uint8ClampedArray;
        try {
          matteData = mCtx.getImageData(0, 0, w, h).data;
        } catch {
          return;
        }

        const refineClamped = Math.max(-50, Math.min(50, aiEdgeRefine));
        const hasRefine = Math.abs(refineClamped) > 0.1;
        const slope = refineClamped > 0 ? 1.0 + refineClamped / 25.0 : 1.0 / (1.0 - refineClamped / 40.0);
        const bias = refineClamped > 0 ? refineClamped * 1.4 : refineClamped * 0.7;

        for (let pIdx = 0; pIdx < totalPixels; pIdx++) {
          const i = pIdx * 4;
          if (data[i + 3] === 0) {
            rawAlphaBuf[pIdx] = 0;
            continue;
          }
          let val = matteData[i];
          if (hasRefine) {
            val = Math.max(0, Math.min(255, Math.round(val * slope - bias)));
          }
          rawAlphaBuf[pIdx] = val;
        }
      } else {
        // Multi-zone border sampling inside the drawn speaker frame for accurate key color detection
        if (keyColorHex === "auto") {
          if (!autoKeyRef.current) {
            let sr = 0,
              sg = 0,
              sb = 0,
              cnt = 0;
            const rx0 = Math.max(0, drawLayout.posX);
            const ry0 = Math.max(0, drawLayout.posY);
            const rw = Math.max(1, Math.min(w - rx0, drawLayout.baseW));
            const rh = Math.max(1, Math.min(h - ry0, drawLayout.baseH));
            const sampleRows = [
              ry0 + Math.round(rh * 0.03),
              ry0 + Math.round(rh * 0.15),
              ry0 + Math.round(rh * 0.32),
            ];
            const maxPx = Math.min(16, Math.max(5, Math.floor(rw / 2)));
            for (const ry of sampleRows) {
              for (let dy = 0; dy < 8; dy++) {
                const py = Math.min(h - 1, Math.max(0, ry + dy));
                for (let px = 4; px < maxPx; px++) {
                  const lx = Math.min(w - 1, rx0 + px);
                  const rx = Math.max(0, rx0 + rw - 1 - px);
                  const iL = (py * w + lx) * 4;
                  const iR = (py * w + rx) * 4;
                  for (const idx of [iL, iR]) {
                    if (data[idx + 3] > 200) {
                      const pr = data[idx];
                      const pg = data[idx + 1];
                      const pb = data[idx + 2];
                      if ((pg > 75 && pg > pr * 1.15) || (pb > 75 && pb > pr * 1.15)) {
                        sr += pr;
                        sg += pg;
                        sb += pb;
                        cnt++;
                      }
                    }
                  }
                }
              }
            }
            if (cnt > 0) {
              autoKeyRef.current = {
                r: Math.round(sr / cnt),
                g: Math.round(sg / cnt),
                b: Math.round(sb / cnt),
              };
            } else {
              autoKeyRef.current = { r: 0, g: 210, b: 0 };
            }
          }
          kr = autoKeyRef.current.r;
          kg = autoKeyRef.current.g;
          kb = autoKeyRef.current.b;
        } else {
          const parsed = parseHex(keyColorHex);
          kr = parsed.r;
          kg = parsed.g;
          kb = parsed.b;
        }

        isBlueKey = kb > kg;
        const thresh = Math.max(22, similarity * 295);
        const softSpan = Math.max(14, blend * 440 + similarity * 90);
        const chokeNorm = Math.max(0, Math.min(0.45, edgeChoke / 115));
        spillMix = Math.max(0, Math.min(1, spillSuppression));

        // PASS 1: Compute Raw Alpha Matte with Shadow-Invariant Green-Excess Keying
        // This removes both bright studio green AND shadowed/vignetted green-screen corners
        // while protecting dark hair, glasses frames, skin tones, and black clothing.
        for (let pIdx = 0; pIdx < totalPixels; pIdx++) {
          const i = pIdx * 4;
          if (data[i + 3] === 0) {
            rawAlphaBuf[pIdx] = 0;
            continue;
          }
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];

          const dr = r - kr;
          const dg = g - kg;
          const db = b - kb;
          let dist = Math.sqrt(dr * dr + dg * dg + db * db);

          // Shadow-tolerant chromaticity check for unevenly lit green/blue screen corners:
          // In shadowed backdrop corners (like bottom-right in studio footage), brightness drops
          // significantly, inflating Euclidean `dist`, even though green dominance remains clear.
          if (!isBlueKey) {
            const maxRb = r > b ? r : b;
            const greenDom = g - maxRb;
            // Require clear green excess AND non-skin/non-warm hue (g > r * 1.12 and g > b * 1.10)
            if (greenDom > 11 && g > 36 && g > r * 1.13 && g > b * 1.1) {
              const chromaRatio = greenDom / Math.max(42, g);
              if (chromaRatio > 0.16) {
                // Scale down effective distance for shadowed green-screen pixels
                const shadowFactor = Math.max(0.28, 1.0 - (chromaRatio - 0.14) * 1.55);
                dist *= shadowFactor;
              }
            }
          } else {
            const maxRg = r > g ? r : g;
            const blueDom = b - maxRg;
            if (blueDom > 11 && b > 36 && b > r * 1.13 && b > g * 1.1) {
              const chromaRatio = blueDom / Math.max(42, b);
              if (chromaRatio > 0.16) {
                const shadowFactor = Math.max(0.28, 1.0 - (chromaRatio - 0.14) * 1.55);
                dist *= shadowFactor;
              }
            }
          }

          let alphaNorm = 1.0;
          if (dist < thresh) {
            alphaNorm = 0.0;
          } else if (dist < thresh + softSpan) {
            const rawA = (dist - thresh) / softSpan;
            alphaNorm = Math.max(0, Math.min(1, (rawA - chokeNorm) / (1 - chokeNorm)));
            // Smoothstep S-curve for clean, natural silhouette roll-off
            alphaNorm = alphaNorm * alphaNorm * (3 - 2 * alphaNorm);
          }
          rawAlphaBuf[pIdx] = Math.round(alphaNorm * 255);
        }
      }

      // PASS 2: Spatial Alpha Matte Refinement (Small-Hole Fill + Despeckle + 3x3 Boundary Feathering)
      const doEdgeRefine = isAiMatte ? aiFeather > 0.1 : edgeBlur > 0.08 || denoise > 0.1;
      const featherWeight = isAiMatte
        ? Math.max(0.1, Math.min(0.8, aiFeather * 0.14))
        : Math.max(0.15, Math.min(0.65, edgeBlur * 0.35));
      if (doEdgeRefine) {
        for (let y = 1; y < h - 1; y++) {
          const rowOffset = y * w;
          for (let x = 1; x < w - 1; x++) {
            const pIdx = rowOffset + x;
            const c = rawAlphaBuf[pIdx];
            const n = rawAlphaBuf[pIdx - w];
            const s = rawAlphaBuf[pIdx + w];
            const e = rawAlphaBuf[pIdx + 1];
            const wN = rawAlphaBuf[pIdx - 1];

            // Fast check: if all 4 cardinal neighbors match center (fully interior or fully background), keep exact value
            if (c === n && c === s && c === e && c === wN) {
              refinedAlphaBuf[pIdx] = c;
              continue;
            }

            const nw = rawAlphaBuf[pIdx - w - 1];
            const ne = rawAlphaBuf[pIdx - w + 1];
            const sw = rawAlphaBuf[pIdx + w - 1];
            const se = rawAlphaBuf[pIdx + w + 1];
            const ringSum = n + s + e + wN + nw + ne + sw + se;
            const ringAvg = ringSum >> 3;

            // 1. Remove isolated background noise specks
            if (c > 0 && ringAvg < 22) {
              refinedAlphaBuf[pIdx] = 0;
              continue;
            }
            // 2. Fill tiny pinholes inside hair, glasses, or clothing
            if (c < 255 && ringAvg > 232) {
              refinedAlphaBuf[pIdx] = 255;
              continue;
            }
            // 3. Anti-alias boundary silhouette edge without blurring solid interior
            const blended = Math.round(c * (1 - featherWeight) + ringAvg * featherWeight);
            refinedAlphaBuf[pIdx] = blended < 4 ? 0 : blended > 252 ? 255 : blended;
          }
        }
      } else {
        refinedAlphaBuf.set(rawAlphaBuf);
      }

      // Precompute Phase 4 foreground color-matching & relighting parameters
      const hasFgGrade =
        Math.abs(fgBrightness) > 0.2 ||
        Math.abs(fgContrast) > 0.2 ||
        Math.abs(fgExposure) > 0.2 ||
        Math.abs(fgSaturation) > 0.2 ||
        Math.abs(fgVibrance) > 0.2 ||
        Math.abs(fgTemperature) > 0.2 ||
        Math.abs(fgTint) > 0.2 ||
        Math.abs(fgHighlights) > 0.2 ||
        Math.abs(fgShadows) > 0.2 ||
        Math.abs(fgDepthContrast) > 0.2 ||
        fgSplitTone > 0.5 ||
        fgAmbientIntensity > 0.5 ||
        fgLightSpill > 0.5 ||
        fgAtmosphere > 0.5 ||
        fgLightWrap > 0.5 ||
        fgRimLight > 0.5;

      const atmoLift = Math.max(0, fgAtmosphere) * 0.12;
      const expMult = Math.max(0.4, Math.min(1.8, 1.0 + fgExposure / 100.0));
      const cMult = Math.max(
        0.5,
        Math.min(1.8, 1.0 + (fgContrast + fgDepthContrast * 0.35 - atmoLift * 0.4) / 100.0)
      );
      const satMult = Math.max(0.2, Math.min(2.0, 1.0 + (fgSaturation + fgVibrance * 0.55) / 85.0));
      const bOffset = (fgBrightness + atmoLift) * 1.5;
      const tempShift = fgTemperature * 0.78;
      const tintShift = fgTint * 0.65;
      const ambMix = Math.max(0, Math.min(0.35, (fgAmbientIntensity * 0.4 + fgLightSpill * 0.3) / 280.0));
      const splitMix = Math.max(0, Math.min(0.35, fgSplitTone / 260.0));
      const skinKeep = Math.max(0, Math.min(1, fgSkinPreserve / 100.0));
      const wrapStrength = Math.max(
        0,
        Math.min(0.75, (fgLightWrap + fgRimLight * 0.5 + fgLightSpill * 0.35) / 140.0)
      );
      const baseTemporalWeight = denoise > 0.3 ? 0.32 : 0.18;

      // PASS 3: Apply Motion-Adaptive Temporal Smoothing, Edge Decontamination, Spill Suppression & Relighting
      for (let pIdx = 0; pIdx < totalPixels; pIdx++) {
        if (splitX >= 0 && pIdx % w < splitX) {
          // Left side of Before/After split view: preserve original untouched frame
          continue;
        }

        const curA = refinedAlphaBuf[pIdx];
        const prevA = prevAlpha[pIdx];
        // Motion-adaptive temporal smoothing: stabilize subtle camera jitter (< 42 delta)
        // while keeping fast-moving hands/gestures (>= 42 delta) 100% responsive with zero ghost trails!
        let finalA = curA;
        if (!isPaused && prevA > 0 && Math.abs(curA - prevA) < 42) {
          finalA = Math.round(curA * (1 - baseTemporalWeight) + prevA * baseTemporalWeight);
        }
        prevAlpha[pIdx] = finalA;

        const i = pIdx * 4;
        if (finalA <= 3) {
          data[i + 3] = 0;
          continue;
        }

        let r = data[i];
        let g = data[i + 1];
        let b = data[i + 2];

        if (!isAiMatte) {
          // 1. Foreground Edge Color Decontamination on semi-transparent boundary pixels (hair, shoulders, glasses)
          if (finalA < 242) {
            const aNorm = Math.max(0.38, finalA / 255.0);
            const bgWeight = (1.0 - aNorm) * 0.42;
            r = Math.max(0, Math.min(255, Math.round((r - kr * bgWeight) / (1.0 - bgWeight))));
            g = Math.max(0, Math.min(255, Math.round((g - kg * bgWeight) / (1.0 - bgWeight))));
            b = Math.max(0, Math.min(255, Math.round((b - kb * bgWeight) / (1.0 - bgWeight))));
          }

          // 2. Luminance-Preserving Green/Blue Spill Suppression
          if (!isBlueKey) {
            const maxRb = r > b ? r : b;
            const avgRb = (r + b) * 0.5;
            if (g > avgRb) {
              const limit = maxRb * (1 - spillMix * 0.38) + avgRb * (spillMix * 0.38);
              if (g > limit) {
                const excess = (g - limit) * spillMix;
                g = Math.round(g - excess);
                // Compensate luminance in R & B so despilled hair/edges don't turn dark gray
                r = Math.min(255, Math.round(r + excess * 0.24));
                b = Math.min(255, Math.round(b + excess * 0.16));
              }
            }
          } else {
            const avgRg = (r + g) * 0.5;
            if (b > avgRg) {
              const excess = (b - avgRg) * spillMix;
              b = Math.round(b - excess);
              r = Math.min(255, Math.round(r + excess * 0.15));
              g = Math.min(255, Math.round(g + excess * 0.15));
            }
          }
        }

        // 3. Phase 4: AI Scene Matching, Relighting, Split-Toning & Ambient Edge Light-Wrap
        if (hasFgGrade) {
          const origR = r;
          const origG = g;
          const origB = b;
          const isSkinTone = r > 90 && g > 45 && b > 25 && r > g * 1.08 && g > b * 1.05 && r - b < 140;
          const colorProtect = isSkinTone ? 1.0 - skinKeep * 0.42 : 1.0;

          let rf = (r * expMult - 128.0) * cMult + 128.0 + bOffset;
          let gf = (g * expMult - 128.0) * cMult + 128.0 + bOffset;
          let bf = (b * expMult - 128.0) * cMult + 128.0 + bOffset;

          const luma255 = 0.299 * rf + 0.587 * gf + 0.114 * bf;
          const lumaNorm = Math.max(0, Math.min(1, luma255 / 255.0));

          // Saturation & Vibrance
          if (Math.abs(fgSaturation) > 0.3 || Math.abs(fgVibrance) > 0.3) {
            const effSat = 1.0 + (satMult - 1.0) * colorProtect;
            rf = luma255 + (rf - luma255) * effSat;
            gf = luma255 + (gf - luma255) * effSat;
            bf = luma255 + (bf - luma255) * effSat;
          }

          // Highlights & Shadows
          if (Math.abs(fgHighlights) > 0.4 || Math.abs(fgShadows) > 0.4) {
            const hiDelta = lumaNorm * lumaNorm * fgHighlights * 1.15;
            const shDelta = (1 - lumaNorm) * (1 - lumaNorm) * fgShadows * 1.15;
            rf += hiDelta + shDelta;
            gf += hiDelta + shDelta;
            bf += hiDelta + shDelta;
          }

          // Split-Toning (Highlight & Shadow Color Harmonization)
          if (splitMix > 0.005) {
            const hiW = lumaNorm * splitMix * colorProtect;
            const shW = (1.0 - lumaNorm) * splitMix * colorProtect;
            rf = rf * (1 - hiW - shW) + hiTintRgb.r * hiW + shTintRgb.r * shW;
            gf = gf * (1 - hiW - shW) + hiTintRgb.g * hiW + shTintRgb.g * shW;
            bf = bf * (1 - hiW - shW) + hiTintRgb.b * hiW + shTintRgb.b * shW;
          }

          // Ambient Environmental Light Cast
          if (ambMix > 0.005) {
            const aw = ambMix * colorProtect;
            rf = rf * (1 - aw) + ambientRgb.r * aw;
            gf = gf * (1 - aw) + ambientRgb.g * aw;
            bf = bf * (1 - aw) + ambientRgb.b * aw;
          }

          // Color Temperature & Tint (skin-safe)
          rf += (tempShift + tintShift * 0.35) * colorProtect;
          gf += (tempShift * 0.18 - tintShift * 0.65) * colorProtect;
          bf -= (tempShift - tintShift * 0.35) * colorProtect;

          // Ambient Edge Light-Wrap & Rim Light on boundary subject edges
          if (wrapStrength > 0.01 && finalA < 250) {
            const edgeFactor = Math.pow(1.0 - finalA / 255.0, 0.75) * wrapStrength;
            rf = rf * (1 - edgeFactor) + ambientRgb.r * edgeFactor;
            gf = gf * (1 - edgeFactor) + ambientRgb.g * edgeFactor;
            bf = bf * (1 - edgeFactor) + ambientRgb.b * edgeFactor;
          }

          // Preserve skin tone naturalness if skin protection is high
          if (isSkinTone && skinKeep > 0.5) {
            const blendOrig = (skinKeep - 0.5) * 0.28;
            rf = rf * (1 - blendOrig) + origR * blendOrig;
            gf = gf * (1 - blendOrig) + origG * blendOrig;
            bf = bf * (1 - blendOrig) + origB * blendOrig;
          }

          r = Math.max(0, Math.min(255, Math.round(rf)));
          g = Math.max(0, Math.min(255, Math.round(gf)));
          b = Math.max(0, Math.min(255, Math.round(bf)));
        }

        data[i] = r;
        data[i + 1] = g;
        data[i + 2] = b;
        data[i + 3] = finalA;
      }

      ctx.putImageData(imgData, 0, 0);

      // Draw split comparison divider line if in Before/After Split mode
      if (splitX >= 0) {
        ctx.save();
        ctx.strokeStyle = "#5eead4";
        ctx.lineWidth = Math.max(2, Math.round(w / 180));
        ctx.beginPath();
        ctx.moveTo(splitX, 0);
        ctx.lineTo(splitX, h);
        ctx.stroke();

        const scaleUi = w / 360;
        ctx.fillStyle = "rgba(11, 14, 22, 0.84)";
        ctx.fillRect(8 * scaleUi, 12 * scaleUi, 56 * scaleUi, 18 * scaleUi);
        ctx.fillRect(w - 60 * scaleUi, 12 * scaleUi, 52 * scaleUi, 18 * scaleUi);
        ctx.fillStyle = "#e2e8f0";
        ctx.font = `bold ${Math.round(9 * scaleUi)}px sans-serif`;
        ctx.fillText("BEFORE", 14 * scaleUi, 24 * scaleUi);
        ctx.fillStyle = "#5eead4";
        ctx.fillText("AFTER", w - 52 * scaleUi, 24 * scaleUi);
        ctx.restore();
      }
    };

    rafId = requestAnimationFrame(renderFrame);
    return () => cancelAnimationFrame(rafId);
  }, [
    enabled,
    videoRef,
    keyMode,
    matteVideoRef,
    matteUrl,
    aiEdgeRefine,
    aiFeather,
    previewMode,
    qualityMode,
    splitPos,
    keyColorHex,
    similarity,
    blend,
    spillSuppression,
    edgeChoke,
    edgeBlur,
    denoise,
    sequenceWidth,
    sequenceHeight,
    fgBrightness,
    fgContrast,
    fgExposure,
    fgSaturation,
    fgVibrance,
    fgTemperature,
    fgTint,
    fgHighlights,
    fgShadows,
    fgSkinPreserve,
    fgHighlightColor,
    fgShadowColor,
    fgSplitTone,
    fgLightWrap,
    fgRimLight,
    fgDepthContrast,
    fgAmbientHex,
    fgAmbientIntensity,
    fgLightSpill,
    fgAtmosphere,
  ]);

  useEffect(() => {
    if (!enabled) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const target = computeChromaCanvasResolution(
      sequenceWidth,
      sequenceHeight,
      qualityMode,
      true,
    );
    if (canvas.width !== target.w || canvas.height !== target.h) {
      canvas.width = target.w;
      canvas.height = target.h;
    }
  }, [enabled, sequenceWidth, sequenceHeight, qualityMode]);

  if (!enabled) return null;

  const seqW = Math.max(1, Math.round(Number.isFinite(sequenceWidth) ? sequenceWidth : 1080));
  const seqH = Math.max(1, Math.round(Number.isFinite(sequenceHeight) ? sequenceHeight : 1920));
  const shadowAlpha = Math.max(0.05, Math.min(0.85, fgShadowOpacity / 100.0)).toFixed(2);
  const shadowPx = Math.max(4, Math.min(48, Math.round(fgShadowBlur)));
  const rad = (fgShadowAngle * Math.PI) / 180.0;
  const shDx = Math.round(Math.cos(rad) * fgShadowDistance);
  const shDy = Math.round(Math.sin(rad) * fgShadowDistance);
  const effScale = Number((zoomScale * Math.max(0.05, Math.min(4.0, fgScale))).toFixed(3));

  const hasNonDefaultSeqDims = seqW !== 1080 || seqH !== 1920;
  const hasActiveTransform =
    Math.abs(fgScale - 1.0) > 1e-4 ||
    Math.abs(zoomScale - 1.0) > 1e-4 ||
    Math.abs(fgPosX) > 1e-4 ||
    Math.abs(fgPosY) > 1e-4 ||
    Math.abs(fgRotation) > 1e-4;
  const resolvedBottomCenter =
    useBottomCenterAnchor ?? (hasNonDefaultSeqDims || hasActiveTransform);

  const fgLayout = computeSpeakerForegroundLayout({
    srcW: seqW,
    srcH: seqH,
    seqW,
    seqH,
    fgScale: effScale,
    panX: fgPosX,
    panY: fgPosY,
    rotationDeg: fgRotation,
  });

  const shadowFilter =
    enableShadow && previewMode !== "extracted_alpha"
      ? `drop-shadow(${shDx}px ${shDy}px ${shadowPx}px rgba(0, 0, 0, ${shadowAlpha}))`
      : "";
  const combinedFilter =
    [shadowFilter, displayStyle?.filter].filter(Boolean).join(" ") || "none";

  const baseStyle: React.CSSProperties = resolvedBottomCenter
    ? {
        position: "absolute",
        left: "50%",
        bottom: 0,
        width: "100%",
        height: "100%",
        zIndex: 1,
        objectFit: "contain",
        pointerEvents: "none",
        transformOrigin: fgLayout.cssTransformOrigin,
        transform: `translate3d(calc(-50% + ${fgPosX}%), ${fgPosY}%, 0) rotate(${fgRotation}deg) scale(${effScale})`,
        transition: "transform 0.25s cubic-bezier(0.22, 1, 0.36, 1)",
      }
    : {
        zIndex: 1,
        objectFit: "contain",
        pointerEvents: "none",
        transformOrigin: "50% 50%",
        transform: `translate(${fgPosX}%, ${fgPosY}%) scale(${effScale}) rotate(${fgRotation}deg)`,
        transition: "transform 0.25s cubic-bezier(0.22, 1, 0.36, 1)",
      };

  return (
    <canvas
      ref={canvasRef}
      className={
        resolvedBottomCenter
          ? "canvas-broll-video nle-fg-bottom-center"
          : "canvas-broll-video"
      }
      data-testid="live-chroma-canvas"
      data-anchor={resolvedBottomCenter ? "0.5,1.0" : "0.5,0.5"}
      data-seq-width={seqW}
      data-seq-height={seqH}
      data-layout-dx={fgLayout.dx}
      data-layout-dy={fgLayout.dy}
      style={{
        ...baseStyle,
        ...displayStyle,
        filter: combinedFilter,
      }}
    />
  );
};
