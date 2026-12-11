/**
 * Single-face detector: finds a 3×3 cube face in an RGBA frame and measures its nine stickers.
 *
 *   1. downscale to an analysis image and segment it into flat colour regions (segment.ts)
 *   2. propose and refine 3×3 sticker lattices from sticker-like regions (lattice.ts)
 *   3. verify each lattice on the full-resolution image: in-frame, plausible shape, flat cells,
 *      a boundary all round, sticker structure (measure.ts)
 *   4. classify colours together (color.ts) and report detected / uncertain / none with reasons
 *
 * The detector is stateless and framework-free; temporal behaviour lives in stability.ts.
 */
import { type ClassifierConfig, DEFAULT_CLASSIFIER, classifyTogether } from './color';
import { type Homography, applyHomography, multiplyHomography, upscaleTransform } from './homography';
import { type RgbaImage, downscale, validateImage } from './image';
import { DEFAULT_LATTICE_OPTIONS, type LatticeOptions, faceCorners, findLattices, plausible, selectCandidates } from './lattice';
import { DEFAULT_SAMPLING, type SamplingOptions, insideImage, measureOutline, measureStructure, sampleCells } from './measure';
import { DEFAULT_SEGMENT_OPTIONS, type SegmentOptions, segment } from './segment';
import type { DetectionResult, DetectionStats, FaceDetection, QualityBreakdown } from './types';

export interface DetectorOptions {
  /** Longest side of the analysis image used for segmentation and grid search. */
  analysisMaxSide: number;
  segment: SegmentOptions;
  lattice: LatticeOptions;
  sampling: SamplingOptions;
  classifier: ClassifierConfig;
  /** Largest median colour deviation (ΔE) of a cell that still counts as one flat sticker. */
  flatSpread: number;
  /** Colour step (ΔE) just outside an outer cell edge that counts as a face boundary. */
  outlineStep: number;
  /** Outer cell edges (of 12) that must show a boundary. */
  minOutline: number;
  /** Sample the centre cell on a ring that skips a logo in its middle. */
  avoidCenterLogo: boolean;
}

export const DEFAULT_DETECTOR_OPTIONS: DetectorOptions = {
  analysisMaxSide: 320,
  segment: DEFAULT_SEGMENT_OPTIONS,
  lattice: DEFAULT_LATTICE_OPTIONS,
  sampling: DEFAULT_SAMPLING,
  classifier: DEFAULT_CLASSIFIER,
  flatSpread: 8,
  outlineStep: 22,
  minOutline: 7,
  avoidCenterLogo: true,
};

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

const SIDE_NAMES = ['top', 'right', 'bottom', 'left'];

/** The eight symmetries of the 3×3 lattice about its centre cell, as lattice → lattice transforms. */
const SYMMETRIES: Homography[] = [];
for (const [a, b, c, d] of [
  [1, 0, 0, 1],
  [0, -1, 1, 0],
  [-1, 0, 0, -1],
  [0, 1, -1, 0],
  [0, 1, 1, 0],
  [1, 0, 0, -1],
  [0, -1, -1, 0],
  [-1, 0, 0, 1],
]) {
  SYMMETRIES.push([a, b, 1 - a - b, c, d, 1 - c - d, 0, 0, 1]);
}

/**
 * Re-index the lattice so that columns run left → right and rows top → bottom as seen in the
 * image (reading order), whatever lattice orientation the search produced.
 */
export function canonicalOrientation(t: Homography): Homography {
  let best = t;
  let bestScore = -Infinity;
  for (const s of SYMMETRIES) {
    const m = multiplyHomography(t, s);
    const [cx, cy] = applyHomography(m, 1, 1);
    const [rx, ry] = applyHomography(m, 2, 1);
    const [dx, dy] = applyHomography(m, 1, 2);
    const cross = (rx - cx) * (dy - cy) - (ry - cy) * (dx - cx);
    if (cross <= 0) continue;
    const score = (rx - cx) / Math.hypot(rx - cx, ry - cy);
    if (score > bestScore) {
      bestScore = score;
      best = m;
    }
  }
  return best;
}

function emptyStats(img: RgbaImage | null | undefined): DetectionStats {
  return {
    imageWidth: img?.width ?? 0,
    imageHeight: img?.height ?? 0,
    analysisWidth: 0,
    analysisHeight: 0,
    regions: 0,
    candidates: 0,
    hypotheses: 0,
    verified: 0,
    timings: { segmentMs: 0, latticeMs: 0, verifyMs: 0, totalMs: 0 },
  };
}

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

function geometricMean(values: number[]): number {
  return Math.exp(values.reduce((s, v) => s + Math.log(Math.max(1e-3, v)), 0) / values.length);
}

function meanPitch(t: Homography): number {
  let sum = 0;
  let n = 0;
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 2; c++) {
      const [ax, ay] = applyHomography(t, c, r);
      const [bx, by] = applyHomography(t, c + 1, r);
      sum += Math.hypot(bx - ax, by - ay);
      const [px, py] = applyHomography(t, r, c);
      const [qx, qy] = applyHomography(t, r, c + 1);
      sum += Math.hypot(qx - px, qy - py);
      n += 2;
    }
  }
  return sum / n;
}

interface Measured {
  face: FaceDetection;
}

interface Rejected {
  reason: string;
}

/**
 * Measure a placement on the sample image and decide whether it is a face. Shared by automatic
 * detection and the guided (manual) scan, which skips the acceptance gates.
 */
export function measureFace(
  img: RgbaImage,
  transform: Homography,
  info: { source: 'automatic' | 'guided'; perspective: boolean; separatedStickers: number; residual: number },
  opts: DetectorOptions = DEFAULT_DETECTOR_OPTIONS,
): Measured | Rejected {
  const guided = info.source === 'guided';
  if (!guided && !plausible(transform)) return { reason: 'Grid shape is not a plausible view of a square face' };
  if (!insideImage(img, transform, 0.5)) return { reason: 'Face extends beyond the frame' };
  const cells = sampleCells(img, transform, opts.sampling, opts.avoidCenterLogo);
  const flatCount = cells.filter((c) => c.spread <= opts.flatSpread).length;
  const dark = cells.filter((c) => c.lab[0] < 18).length;
  const outline = measureOutline(img, transform, cells, opts.outlineStep);
  const structure = measureStructure(img, transform, cells);
  const { stickers, split } = classifyTogether(
    cells.map((c) => c.lab),
    opts.classifier,
  );
  const colors = stickers.map((s) => s.color);
  const distinct = new Set(colors).size;

  if (!guided) {
    if (flatCount < 7) return { reason: `Only ${flatCount}/9 cells are uniform sticker colours` };
    if (dark >= 2) return { reason: `${dark} cells are too dark to be stickers` };
    const missingSide = outline.bySide.findIndex((n) => n === 0);
    if (missingSide >= 0) return { reason: `No face boundary on the ${SIDE_NAMES[missingSide]} side` };
    if (outline.total < opts.minOutline) return { reason: `Face boundary too weak (${outline.total}/12 edges)` };
    if (distinct === 1 && structure.total < 6) return { reason: 'One flat area without separate stickers' };
  }

  const reasons: string[] = [];
  if (!guided) {
    stickers.forEach((s, i) => {
      if (s.ambiguous) reasons.push(`Sticker ${i + 1}: ${s.color} vs ${s.alternative} is ambiguous (margin ${s.margin.toFixed(1)})`);
    });
    if (flatCount < 9) reasons.push(`${9 - flatCount} cell(s) not uniform (logo, glare or occlusion)`);
    if (outline.total < 10) reasons.push(`Weak face boundary (${outline.total}/12 edges)`);
    if (info.residual > 0.15) reasons.push(`Grid fit residual high (${info.residual.toFixed(2)} steps)`);
    if (distinct === 1) reasons.push('Single-colour face: confirm manually');
    if (info.separatedStickers < 5) reasons.push(`Few separately visible stickers (${info.separatedStickers}/9)`);
    const glare = cells.filter((c) => c.glare > 0.3);
    if (glare.length) reasons.push(`Glare on sticker(s) ${glare.map((c) => c.index + 1).join(', ')}`);
    const impure = cells.filter((c) => c.purity < 0.6);
    if (impure.length) reasons.push(`Mixed colours in sticker(s) ${impure.map((c) => c.index + 1).join(', ')}`);
  }

  const ambiguity = opts.classifier.ambiguousHueMargin;
  const geometryFit = guided ? null : 1 - clamp01(info.residual / 0.25);
  const quality: QualityBreakdown = {
    boundary: outline.total / 12,
    uniformity: flatCount / 9,
    structure: structure.total / 12,
    colorCertainty: stickers.reduce((s, k) => s + clamp01(k.margin / (2 * ambiguity)), 0) / 9,
    geometryFit,
    overall: 0,
  };
  const components = [quality.boundary, quality.uniformity, quality.structure, quality.colorCertainty];
  if (geometryFit !== null) components.push(geometryFit);
  quality.overall = geometricMean(components);

  return {
    face: {
      status: guided ? 'guided' : reasons.length ? 'uncertain' : 'detected',
      source: info.source,
      geometry: {
        corners: faceCorners(transform),
        transform,
        pitch: meanPitch(transform),
        perspective: info.perspective,
        separatedStickers: info.separatedStickers,
        residual: info.residual,
      },
      cells,
      labels: stickers,
      colors,
      redOrange: split,
      outline,
      structure,
      quality,
      reasons,
    },
  };
}

export function detectFace(img: RgbaImage, options: Partial<DetectorOptions> = {}): DetectionResult {
  const opts: DetectorOptions = { ...DEFAULT_DETECTOR_OPTIONS, ...options };
  const t0 = now();
  const invalid = validateImage(img);
  if (invalid) return { status: 'invalid-input', face: null, reasons: [invalid], stats: emptyStats(img) };

  const { image: small, scaleX, scaleY } = downscale(img, opts.analysisMaxSide);
  const seg = segment(small, opts.segment);
  const t1 = now();
  const candidates = selectCandidates(seg, opts.lattice);
  const { fits, hypotheses } = findLattices(seg, candidates, opts.lattice);
  const t2 = now();

  const toSample = upscaleTransform(scaleX, scaleY);
  let best: FaceDetection | null = null;
  const rejections: string[] = [];
  for (const fit of fits) {
    const transform = canonicalOrientation(multiplyHomography(toSample, fit.transform));
    const m = measureFace(img, transform, { source: 'automatic', perspective: fit.perspective, separatedStickers: fit.strong, residual: fit.rms }, opts);
    if ('reason' in m) {
      rejections.push(m.reason);
      continue;
    }
    if (!best || rank(m.face) > rank(best)) best = m.face;
  }
  const t3 = now();
  const stats: DetectionStats = {
    imageWidth: img.width,
    imageHeight: img.height,
    analysisWidth: small.width,
    analysisHeight: small.height,
    regions: seg.regions.length,
    candidates: candidates.length,
    hypotheses,
    verified: fits.length,
    timings: { segmentMs: t1 - t0, latticeMs: t2 - t1, verifyMs: t3 - t2, totalMs: t3 - t0 },
  };
  if (best) return { status: best.status === 'detected' ? 'detected' : 'uncertain', face: best, reasons: best.reasons, stats };
  const reasons = rejections.length ? [...new Set(rejections)] : [candidates.length < 3 ? 'No sticker-like regions found' : 'No 3×3 sticker grid found'];
  return { status: 'none', face: null, reasons, stats };
}

/** Detected faces outrank uncertain ones; then the higher quality wins. */
function rank(f: FaceDetection): number {
  return (f.status === 'detected' ? 1 : 0) + f.quality.overall;
}
