import type { Point } from '../../lib/vision/homography';

/**
 * Overlay coordinates are frame pixels of the analysed frame; an SVG with viewBox "0 0 w h" and the
 * same preserveAspectRatio as the video's object-fit keeps them aligned at any display size. When
 * the video is shown mirrored, x is mirrored in the overlay instead of flipping the SVG, so labels
 * stay readable.
 */
export function displayPoint([x, y]: Point, frameWidth: number, mirrored: boolean): Point {
  return [mirrored ? frameWidth - x : x, y];
}

export function polygonPoints(points: Point[], frameWidth: number, mirrored: boolean): string {
  return points
    .map((p) => displayPoint(p, frameWidth, mirrored))
    .map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`)
    .join(' ');
}

/**
 * Cell index as displayed: a mirrored view shows each row reversed. Data stays in camera
 * orientation; only presentation uses this.
 */
export function displayCellIndex(index: number, mirrored: boolean): number {
  if (!mirrored) return index;
  const row = Math.floor(index / 3);
  const col = index % 3;
  return row * 3 + (2 - col);
}

/** Where a w×h source lands inside a box under object-fit: contain (letterboxed, centred). */
export function containRect(boxWidth: number, boxHeight: number, srcWidth: number, srcHeight: number): { x: number; y: number; width: number; height: number; scale: number } {
  if (srcWidth <= 0 || srcHeight <= 0 || boxWidth <= 0 || boxHeight <= 0) return { x: 0, y: 0, width: 0, height: 0, scale: 0 };
  const scale = Math.min(boxWidth / srcWidth, boxHeight / srcHeight);
  const width = srcWidth * scale;
  const height = srcHeight * scale;
  return { x: (boxWidth - width) / 2, y: (boxHeight - height) / 2, width, height, scale };
}
