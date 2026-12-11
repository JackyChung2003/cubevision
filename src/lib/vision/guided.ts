/**
 * Guided (manual) scan: the user positions the cube face inside a fixed on-screen guide and the
 * nine cells of that guide are sampled. This is a fallback for when automatic detection fails;
 * it never claims that a face was found — its result always has status `guided`.
 */
import { type DetectorOptions, DEFAULT_DETECTOR_OPTIONS, measureFace } from './detector';
import { type Point, fitHomography } from './homography';
import { type RgbaImage, validateImage } from './image';
import type { FaceDetection } from './types';

export function sampleGuidedFace(
  img: RgbaImage,
  guide: [Point, Point, Point, Point],
  options: Partial<DetectorOptions> = {},
): { face: FaceDetection | null; error: string | null } {
  const invalid = validateImage(img);
  if (invalid) return { face: null, error: invalid };
  const transform = fitHomography(
    [
      [-0.5, -0.5],
      [2.5, -0.5],
      [2.5, 2.5],
      [-0.5, 2.5],
    ],
    guide,
  );
  if (!transform) return { face: null, error: 'Guide shape is degenerate' };
  const m = measureFace(img, transform, { source: 'guided', perspective: false, separatedStickers: 0, residual: 0 }, { ...DEFAULT_DETECTOR_OPTIONS, ...options });
  if ('reason' in m) return { face: null, error: m.reason };
  return { face: m.face, error: null };
}
