import type { StickerColor } from '../cube/colors';
import type { Lab, RedOrangeSplit, Rgb, StickerClassification } from './color';
import type { Homography, Point } from './homography';
import type { CellSample, OutlineMeasure, StructureMeasure } from './measure';
import type { StabilityState } from './stability';

/**
 * Outcome of analysing one frame.
 *   detected       a face was found and every measurement is within its expected range
 *   uncertain      a face-like grid was found but something is doubtful (see `reasons`)
 *   none           no acceptable face in the frame
 *   invalid-input  the image could not be analysed at all
 */
export type DetectionStatus = 'detected' | 'uncertain' | 'none' | 'invalid-input';

/** `automatic` = found by the detector; `guided` = sampled inside a user-positioned guide. */
export type FaceSource = 'automatic' | 'guided';

export interface FaceGeometry {
  /** Outer corners in image pixels: top-left, top-right, bottom-right, bottom-left (as seen). */
  corners: [Point, Point, Point, Point];
  /** Lattice (col, row) → image pixel transform; cell centres at integer coordinates 0..2. */
  transform: Homography;
  /** Mean distance between neighbouring cell centres, in image pixels. */
  pitch: number;
  /** True when a full perspective (homography) fit was used, false for an affine fit. */
  perspective: boolean;
  /** Stickers matched as separate regions during the grid search (0..9). */
  separatedStickers: number;
  /** RMS distance of matched sticker centres from the fitted grid, in lattice steps. */
  residual: number;
}

/** Raw colour measurement of one cell; kept separate from the label assigned to it. */
export type CellMeasurement = CellSample;

export type StickerLabel = StickerClassification;

/**
 * Quality components in 0..1, each derived from a measurement:
 *   boundary        outer cell edges with a colour step / 12
 *   uniformity      cells whose spread is within the flat limit / 9
 *   structure       internal borders showing a colour change or seam / 12
 *   colorCertainty  mean of min(1, margin / (2 × ambiguity threshold)) over the nine labels
 *   geometryFit     1 - min(1, residual / 0.25); null for guided scans (geometry is user-imposed)
 * `overall` is the geometric mean of the available components, so any weak one pulls it down.
 */
export interface QualityBreakdown {
  boundary: number;
  uniformity: number;
  structure: number;
  colorCertainty: number;
  geometryFit: number | null;
  overall: number;
}

export interface FaceDetection {
  status: 'detected' | 'uncertain' | 'guided';
  source: FaceSource;
  geometry: FaceGeometry;
  cells: CellMeasurement[];
  labels: StickerLabel[];
  colors: StickerColor[];
  redOrange: RedOrangeSplit;
  outline: OutlineMeasure;
  structure: StructureMeasure;
  quality: QualityBreakdown;
  /** Why the face is uncertain (empty when detected). */
  reasons: string[];
}

export interface DetectionStats {
  imageWidth: number;
  imageHeight: number;
  analysisWidth: number;
  analysisHeight: number;
  regions: number;
  candidates: number;
  hypotheses: number;
  verified: number;
  timings: { segmentMs: number; latticeMs: number; verifyMs: number; totalMs: number };
}

export interface DetectionResult {
  status: DetectionStatus;
  face: FaceDetection | null;
  /** For `none` / `invalid-input`: why nothing was accepted. */
  reasons: string[];
  stats: DetectionStats;
}

export type ScanMode = 'automatic' | 'guided';

/**
 * One timestamped camera observation: what the scanner saw in one frame. This is the unit that
 * later tracking stages (pose, move recognition) consume; it never modifies cube state itself.
 */
export interface FaceObservation {
  frameId: number;
  /** Capture time of the frame (performance.now() clock of the page). */
  timestampMs: number;
  /** Size of the analysed frame in pixels; overlay coordinates use this space. */
  width: number;
  height: number;
  mode: ScanMode;
  status: DetectionStatus | 'guided';
  face: FaceDetection | null;
  reasons: string[];
  /** Detector statistics (automatic mode only). */
  stats: DetectionStats | null;
  stability: StabilityState;
  /** Time spent analysing the frame in the worker, in ms. */
  processingMs: number;
}

export type { Lab, Rgb };
