/**
 * Normalized Sequence Layout Specification (v1.0.0) — TypeScript Reference Implementation.
 * Matches backend/app/services/normalized_layout.py and shared/specs/layout_spec_v1.json 1:1.
 */

export const LAYOUT_SPEC_VERSION = "1.0.0" as const;
export const FIT_BLUR_SIGMA = 22 as const;
export const OVERLAY_WIDTH_FACTOR = 0.22222 as const;
export const SUBTITLE_SAFE_MARGIN_PERCENT = 5 as const;

export type CanonicalFitMode = "fill" | "fit" | "fit_blur" | "stretch" | "custom";
export type FitModeInput = CanonicalFitMode | "cover" | "contain";

export interface Point2D {
  x: number;
  y: number;
}

export type AffineMatrix2x3 = [
  [number, number, number],
  [number, number, number],
];

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BackgroundLayoutInput {
  srcW: number;
  srcH: number;
  seqW: number;
  seqH: number;
  fitMode?: FitModeInput;
  userScale?: number;
  panX?: number;
  panY?: number;
  rotationDeg?: number;
  cropTop?: number;
  cropBottom?: number;
  cropLeft?: number;
  cropRight?: number;
}

export interface BackgroundBlurLayerResult {
  fittedW: number;
  fittedH: number;
  posX: number;
  posY: number;
  cx: number;
  cy: number;
  scale: number;
  sigma: number;
  rotationDeg: number;
  affineMatrix: AffineMatrix2x3;
  cssTransformOrigin: "50% 50%";
  cssTransform: string;
}

export interface BackgroundLayoutResult {
  fitMode: CanonicalFitMode;
  effSrcW: number;
  effSrcH: number;
  cropRect: CropRect;
  scale: number;
  scaleX: number;
  scaleY: number;
  fittedW: number;
  fittedH: number;
  posX: number;
  posY: number;
  cx: number;
  cy: number;
  rotationDeg: number;
  anchor: [0.5, 0.5];
  affineMatrix: AffineMatrix2x3;
  cssTransformOrigin: "50% 50%";
  cssTransform: string;
  blurLayer: BackgroundBlurLayerResult | null;
}

export interface SpeakerForegroundInput {
  srcW: number;
  srcH: number;
  seqW: number;
  seqH: number;
  fgScale?: number;
  panX?: number;
  panY?: number;
  rotationDeg?: number;
}

export interface SpeakerForegroundLayoutResult {
  anchor: [0.5, 1.0];
  baseScale: number;
  baseW: number;
  baseH: number;
  fgScale: number;
  fittedW: number;
  fittedH: number;
  dx: number;
  dy: number;
  anchorX: number;
  anchorY: number;
  posX: number;
  posY: number;
  rotationDeg: number;
  preserveAlpha: true;
  affineMatrix: AffineMatrix2x3;
  cssTransformOrigin: "50% 100%";
  cssTransform: string;
}

export interface OverlayLayoutInput {
  seqW: number;
  seqH: number;
  xPercent: number;
  yPercent: number;
  scale?: number;
  rotationDeg?: number;
  opacity?: number;
  srcW?: number;
  srcH?: number;
}

export interface OverlayLayoutResult {
  anchor: [0.5, 0.5];
  width: number;
  height: number;
  centerX: number;
  centerY: number;
  posX: number;
  posY: number;
  rotationDeg: number;
  opacity: number;
  scale: number;
  affineMatrix: AffineMatrix2x3;
  cssTransformOrigin: "50% 50%";
  cssTransform: string;
}

export interface SubtitleYResult {
  y: number;
  centerX: number;
  yPercent: number;
  rawYPercent: number;
  safeMarginX: number;
  safeMarginY: number;
  clamped: boolean;
}

/**
 * Deterministic half-towards-+infinity rounding matching Python's int(math.floor(x + 0.5))
 * and eliminating JS negative zero (-0).
 */
export function roundHalfUp(value: number): number {
  const rounded = Math.round(value);
  return rounded === 0 ? 0 : rounded;
}

function cleanZero(value: number): number {
  return value === 0 ? 0 : value;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function normalizeFitMode(mode?: FitModeInput): CanonicalFitMode {
  const m = (mode ?? "fill").toLowerCase();
  if (m === "cover" || m === "fill") return "fill";
  if (m === "contain" || m === "fit") return "fit";
  if (m === "fit_blur") return "fit_blur";
  if (m === "stretch") return "stretch";
  if (m === "custom") return "custom";
  return "fill";
}

/**
 * Rotate point (x, y) clockwise by rotationDeg around center (cx, cy) in Y-down screen coordinates.
 * Matches CSS rotate(+rotationDeg) and OpenCV getRotationMatrix2D(..., -rotationDeg, ...).
 */
export function transformPoint(
  x: number,
  y: number,
  cx: number,
  cy: number,
  rotationDeg: number,
): Point2D {
  const rad = (rotationDeg * Math.PI) / 180.0;
  const cosR = Math.cos(rad);
  const sinR = Math.sin(rad);
  const dx = x - cx;
  const dy = y - cy;
  return {
    x: cleanZero(cx + dx * cosR - dy * sinR),
    y: cleanZero(cy + dx * sinR + dy * cosR),
  };
}

/**
 * Apply a 2x3 affine transformation matrix to a local point (x, y).
 */
export function applyAffineMatrixToPoint(
  matrix: AffineMatrix2x3,
  x: number,
  y: number,
): Point2D {
  return {
    x: cleanZero(matrix[0][0] * x + matrix[0][1] * y + matrix[0][2]),
    y: cleanZero(matrix[1][0] * x + matrix[1][1] * y + matrix[1][2]),
  };
}

/**
 * Compute OpenCV-equivalent 2x3 affine matrix for a center-anchored background layer.
 * Negates rotationDeg so positive degrees rotate clockwise in Y-down coordinates.
 */
export function computeBackgroundAffineMatrix(
  layout: Pick<BackgroundLayoutResult, "fittedW" | "fittedH" | "posX" | "posY" | "rotationDeg">,
): AffineMatrix2x3;
export function computeBackgroundAffineMatrix(
  fittedW: number,
  fittedH: number,
  posX: number,
  posY: number,
  rotationDeg: number,
): AffineMatrix2x3;
export function computeBackgroundAffineMatrix(
  fittedWOrLayout:
    | number
    | Pick<BackgroundLayoutResult, "fittedW" | "fittedH" | "posX" | "posY" | "rotationDeg">,
  fittedHArg?: number,
  posXArg?: number,
  posYArg?: number,
  rotationDegArg?: number,
): AffineMatrix2x3 {
  const fittedW =
    typeof fittedWOrLayout === "number" ? fittedWOrLayout : fittedWOrLayout.fittedW;
  const fittedH =
    typeof fittedWOrLayout === "number" ? (fittedHArg ?? 0) : fittedWOrLayout.fittedH;
  const posX =
    typeof fittedWOrLayout === "number" ? (posXArg ?? 0) : fittedWOrLayout.posX;
  const posY =
    typeof fittedWOrLayout === "number" ? (posYArg ?? 0) : fittedWOrLayout.posY;
  const rotationDeg =
    typeof fittedWOrLayout === "number" ? (rotationDegArg ?? 0) : fittedWOrLayout.rotationDeg;

  const uc = fittedW / 2.0;
  const vc = fittedH / 2.0;
  const cvAngleRad = (-rotationDeg * Math.PI) / 180.0;
  const alpha = Math.cos(cvAngleRad);
  const beta = Math.sin(cvAngleRad);
  const tx = (1.0 - alpha) * uc - beta * vc + posX;
  const ty = beta * uc + (1.0 - alpha) * vc + posY;

  return [
    [cleanZero(alpha), cleanZero(beta), cleanZero(tx)],
    [cleanZero(-beta), cleanZero(alpha), cleanZero(ty)],
  ];
}

/**
 * Evaluate background layout geometry according to NormalizedSequenceLayout v1.0.0:
 * Crop -> Fit/Fill/Stretch/Custom Scale -> Pan Translation -> Center Rotation (0.5, 0.5).
 */
export function computeBackgroundLayout(input: BackgroundLayoutInput): BackgroundLayoutResult {
  const srcW = Math.max(1, input.srcW);
  const srcH = Math.max(1, input.srcH);
  const seqW = Math.max(1, input.seqW);
  const seqH = Math.max(1, input.seqH);
  const fitMode = normalizeFitMode(input.fitMode);
  const userScale = Math.max(0.05, input.userScale ?? 1.0);
  const panX = input.panX ?? 0.0;
  const panY = input.panY ?? 0.0;
  const rotationDeg = input.rotationDeg ?? 0.0;

  const cropTop = clamp(input.cropTop ?? 0.0, 0.0, 49.0);
  const cropBottom = clamp(input.cropBottom ?? 0.0, 0.0, 49.0);
  const cropLeft = clamp(input.cropLeft ?? 0.0, 0.0, 49.0);
  const cropRight = clamp(input.cropRight ?? 0.0, 0.0, 49.0);

  const effSrcW = Math.max(1e-6, srcW * (1.0 - (cropLeft + cropRight) / 100.0));
  const effSrcH = Math.max(1e-6, srcH * (1.0 - (cropTop + cropBottom) / 100.0));

  const cropX = roundHalfUp((srcW * cropLeft) / 100.0);
  const cropY = roundHalfUp((srcH * cropTop) / 100.0);
  const cropRightPx = roundHalfUp((srcW * cropRight) / 100.0);
  const cropBottomPx = roundHalfUp((srcH * cropBottom) / 100.0);
  const cropRect: CropRect = {
    x: cropX,
    y: cropY,
    width: Math.max(1, roundHalfUp(srcW - cropX - cropRightPx)),
    height: Math.max(1, roundHalfUp(srcH - cropY - cropBottomPx)),
  };

  const srcAspect = effSrcW / effSrcH;
  const seqAspect = seqW / seqH;

  let scale = 1.0;
  let scaleX = 1.0;
  let scaleY = 1.0;
  let fittedW = seqW;
  let fittedH = seqH;
  let posX = 0;
  let posY = 0;

  if (fitMode === "fit" || fitMode === "fit_blur") {
    scale = srcAspect > seqAspect ? seqW / effSrcW : seqH / effSrcH;
    scaleX = scale;
    scaleY = scale;
    fittedW = roundHalfUp(effSrcW * scale);
    fittedH = roundHalfUp(effSrcH * scale);
    posX = roundHalfUp((seqW - fittedW) / 2.0);
    posY = roundHalfUp((seqH - fittedH) / 2.0);
  } else if (fitMode === "fill") {
    scale = srcAspect > seqAspect ? seqH / effSrcH : seqW / effSrcW;
    scaleX = scale;
    scaleY = scale;
    fittedW = roundHalfUp(effSrcW * scale);
    fittedH = roundHalfUp(effSrcH * scale);
    posX = roundHalfUp((seqW - fittedW) / 2.0 + (panX / 100.0) * seqW);
    posY = roundHalfUp((seqH - fittedH) / 2.0 + (panY / 100.0) * seqH);
  } else if (fitMode === "stretch") {
    scaleX = seqW / effSrcW;
    scaleY = seqH / effSrcH;
    scale = scaleX;
    fittedW = roundHalfUp(seqW);
    fittedH = roundHalfUp(seqH);
    posX = 0;
    posY = 0;
  } else {
    // custom
    const baseScale = Math.min(seqW / effSrcW, seqH / effSrcH);
    scale = baseScale * userScale;
    scaleX = scale;
    scaleY = scale;
    fittedW = roundHalfUp(effSrcW * baseScale * userScale);
    fittedH = roundHalfUp(effSrcH * baseScale * userScale);
    posX = roundHalfUp((seqW - fittedW) / 2.0 + (panX / 100.0) * seqW);
    posY = roundHalfUp((seqH - fittedH) / 2.0 + (panY / 100.0) * seqH);
  }

  const cx = cleanZero(posX + fittedW / 2.0);
  const cy = cleanZero(posY + fittedH / 2.0);
  const affineMatrix = computeBackgroundAffineMatrix(
    fittedW,
    fittedH,
    posX,
    posY,
    rotationDeg,
  );
  const cssTransform = `translate3d(${posX}px, ${posY}px, 0) rotate(${rotationDeg}deg)`;

  let blurLayer: BackgroundBlurLayerResult | null = null;
  if (fitMode === "fit_blur") {
    const coverScale = srcAspect > seqAspect ? seqH / effSrcH : seqW / effSrcW;
    const coverW = roundHalfUp(effSrcW * coverScale);
    const coverH = roundHalfUp(effSrcH * coverScale);
    const coverPosX = roundHalfUp((seqW - coverW) / 2.0 + (panX / 100.0) * seqW);
    const coverPosY = roundHalfUp((seqH - coverH) / 2.0 + (panY / 100.0) * seqH);
    const coverCx = cleanZero(coverPosX + coverW / 2.0);
    const coverCy = cleanZero(coverPosY + coverH / 2.0);
    blurLayer = {
      fittedW: coverW,
      fittedH: coverH,
      posX: coverPosX,
      posY: coverPosY,
      cx: coverCx,
      cy: coverCy,
      scale: coverScale,
      sigma: FIT_BLUR_SIGMA,
      rotationDeg,
      affineMatrix: computeBackgroundAffineMatrix(
        coverW,
        coverH,
        coverPosX,
        coverPosY,
        rotationDeg,
      ),
      cssTransformOrigin: "50% 50%",
      cssTransform: `translate3d(${coverPosX}px, ${coverPosY}px, 0) rotate(${rotationDeg}deg)`,
    };
  }

  return {
    fitMode,
    effSrcW,
    effSrcH,
    cropRect,
    scale,
    scaleX,
    scaleY,
    fittedW,
    fittedH,
    posX,
    posY,
    cx,
    cy,
    rotationDeg: cleanZero(rotationDeg),
    anchor: [0.5, 0.5],
    affineMatrix,
    cssTransformOrigin: "50% 50%",
    cssTransform,
    blurLayer,
  };
}

/**
 * Evaluate keyed foreground speaker layout anchored at bottom-center (0.5, 1.0).
 * Keeps talking-head subjects pinned to the bottom edge across scale, aspect, and rotation changes.
 */
export function computeSpeakerForegroundLayout(
  input: SpeakerForegroundInput,
): SpeakerForegroundLayoutResult {
  const srcW = Math.max(1, input.srcW);
  const srcH = Math.max(1, input.srcH);
  const seqW = Math.max(1, input.seqW);
  const seqH = Math.max(1, input.seqH);
  const fgScale = Math.max(0.05, input.fgScale ?? 1.0);
  const panX = input.panX ?? 0.0;
  const panY = input.panY ?? 0.0;
  const rotationDeg = input.rotationDeg ?? 0.0;

  const baseScale = Math.min(seqW / srcW, seqH / srcH);
  const baseW = roundHalfUp(srcW * baseScale);
  const baseH = roundHalfUp(srcH * baseScale);

  const dx = cleanZero((panX / 100.0) * seqW);
  const dy = cleanZero((panY / 100.0) * seqH);

  const anchorX = cleanZero(seqW / 2.0 + dx);
  const anchorY = cleanZero(seqH + dy);

  const rawScaledW = baseW * fgScale;
  const rawScaledH = baseH * fgScale;
  const fittedW = roundHalfUp(rawScaledW);
  const fittedH = roundHalfUp(rawScaledH);
  const posX = roundHalfUp(anchorX - rawScaledW / 2.0);
  const posY = roundHalfUp(anchorY - rawScaledH);

  const uc = baseW / 2.0;
  const vc = baseH;
  const cvAngleRad = (-rotationDeg * Math.PI) / 180.0;
  const alpha = fgScale * Math.cos(cvAngleRad);
  const beta = fgScale * Math.sin(cvAngleRad);
  const tx = (1.0 - alpha) * uc - beta * vc + (anchorX - uc);
  const ty = beta * uc + (1.0 - alpha) * vc + (anchorY - vc);

  const affineMatrix: AffineMatrix2x3 = [
    [cleanZero(alpha), cleanZero(beta), cleanZero(tx)],
    [cleanZero(-beta), cleanZero(alpha), cleanZero(ty)],
  ];

  const cssTransform = `translateX(-50%) translate3d(${dx}px, ${dy}px, 0) rotate(${rotationDeg}deg) scale(${fgScale})`;

  return {
    anchor: [0.5, 1.0],
    baseScale,
    baseW,
    baseH,
    fgScale,
    fittedW,
    fittedH,
    dx,
    dy,
    anchorX,
    anchorY,
    posX,
    posY,
    rotationDeg: cleanZero(rotationDeg),
    preserveAlpha: true,
    affineMatrix,
    cssTransformOrigin: "50% 100%",
    cssTransform,
  };
}

/**
 * Evaluate overlay graphic placement using normalized percent coordinates and widthFactor = 0.22222.
 */
export function computeOverlayLayout(input: OverlayLayoutInput): OverlayLayoutResult {
  const seqW = Math.max(1, input.seqW);
  const seqH = Math.max(1, input.seqH);
  const srcW = Math.max(1, input.srcW ?? 240);
  const srcH = Math.max(1, input.srcH ?? 240);
  const scale = Math.max(0.01, input.scale ?? 1.0);
  const rotationDeg = input.rotationDeg ?? 0.0;
  const rawOpacity = input.opacity ?? 1.0;
  const opacity = clamp(rawOpacity > 1.0 ? rawOpacity / 100.0 : rawOpacity, 0.0, 1.0);

  const width = Math.max(1, roundHalfUp(seqW * OVERLAY_WIDTH_FACTOR * scale));
  const height = Math.max(1, roundHalfUp(width * (srcH / srcW)));

  const centerXFloat = (input.xPercent / 100.0) * seqW;
  const centerYFloat = (input.yPercent / 100.0) * seqH;
  const centerX = roundHalfUp(centerXFloat);
  const centerY = roundHalfUp(centerYFloat);
  const posX = roundHalfUp(centerXFloat - width / 2.0);
  const posY = roundHalfUp(centerYFloat - height / 2.0);

  const affineMatrix = computeBackgroundAffineMatrix(
    width,
    height,
    posX,
    posY,
    rotationDeg,
  );
  const cssTransform = `translate3d(${posX}px, ${posY}px, 0) rotate(${rotationDeg}deg)`;

  return {
    anchor: [0.5, 0.5],
    width,
    height,
    centerX,
    centerY,
    posX,
    posY,
    rotationDeg: cleanZero(rotationDeg),
    opacity,
    scale,
    affineMatrix,
    cssTransformOrigin: "50% 50%",
    cssTransform,
  };
}

/**
 * Compute subtitle Y position clamped to the 5% title safe margin.
 */
export function computeSubtitleY(
  styleYPercent: number,
  seqH: number,
  seqW = 1080,
): SubtitleYResult {
  const safeSeqH = Math.max(1, seqH);
  const safeSeqW = Math.max(1, seqW);
  const clampedPercent = clamp(
    styleYPercent,
    SUBTITLE_SAFE_MARGIN_PERCENT,
    100.0 - SUBTITLE_SAFE_MARGIN_PERCENT,
  );

  return {
    y: roundHalfUp((clampedPercent / 100.0) * safeSeqH),
    centerX: roundHalfUp(safeSeqW / 2.0),
    yPercent: clampedPercent,
    rawYPercent: styleYPercent,
    safeMarginX: roundHalfUp((SUBTITLE_SAFE_MARGIN_PERCENT / 100.0) * safeSeqW),
    safeMarginY: roundHalfUp((SUBTITLE_SAFE_MARGIN_PERCENT / 100.0) * safeSeqH),
    clamped: clampedPercent !== styleYPercent,
  };
}
