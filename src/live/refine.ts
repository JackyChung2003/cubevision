/**
 * Perspective refinement of a detected face, separate from the scanner.
 *
 * Upstream's detector fits a square (centre, size, turn), which is right for reading colours but
 * carries no tilt. Here each sticker's own region is measured: from the predicted cell, grow the
 * connected area of pixels close to the sticker's colour, and take its centroid. A homography fitted
 * to the nine centroids (grid → pixels) then follows the face's perspective. Two rounds: the second
 * uses the cells predicted by the first fit.
 *
 * Same-coloured neighbours (stickerless cubes, solved faces) would merge into one region, so the
 * growth is confined to the predicted cell; cells with a different-coloured neighbour may grow a
 * little beyond it to absorb a slightly wrong prediction.
 */
import type { RGB } from '../../upstream/rubik_solver/src/vision/color';
import type { RGBAImage } from '../../upstream/rubik_solver/src/vision/detect';
import { type Homography, applyH, fitHomography } from '../../upstream/rubik_solver/src/vision/homography';
import type { Point } from './pose';

export interface RefinedFace {
  /** Grid (col, row) → pixel homography through the measured centroids. */
  H: Homography;
  /** Measured centroid per cell, row by row (null where the cell could not be measured). */
  centroids: (Point | null)[];
  /** Cells measured. */
  measured: number;
  /** Measured from the whole face's outline (a one-colour face without gaps). */
  plain?: boolean;
}

const colorDistance = (d: Uint8ClampedArray | Uint8Array, i: number, c: RGB) => Math.hypot(d[i] - c[0], d[i + 1] - c[1], d[i + 2] - c[2]);

/** Is p inside the convex polygon `q` (any winding)? */
function inside(q: Point[], p: Point): boolean {
  let sign = 0;
  for (let i = 0; i < q.length; i++) {
    const a = q[i];
    const b = q[(i + 1) % q.length];
    const s = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    if (s !== 0) {
      if (sign === 0) sign = Math.sign(s);
      else if (Math.sign(s) !== sign) return false;
    }
  }
  return true;
}

const polyArea = (q: Point[]) => Math.abs(q.reduce((s, a, i) => s + a[0] * q[(i + 1) % q.length][1] - q[(i + 1) % q.length][0] * a[1], 0)) / 2;

/**
 * Centroid of the region of `color` connected to the cell's middle, within the cell expanded by
 * `grow` (1 = the cell itself). Null if too little of the cell has that colour, or (with
 * `maxArea`) if the region is larger than `maxArea` cells: it ran into a neighbour.
 */
export function cellCentroid(img: RGBAImage, H: Homography, col: number, row: number, color: RGB, grow: number, tol = 55, maxArea?: number): Point | null {
  const { width: W, height: Hh, data } = img;
  const half = 0.5 * grow;
  const quad: Point[] = [
    applyH(H, [col - half, row - half]),
    applyH(H, [col + half, row - half]),
    applyH(H, [col + half, row + half]),
    applyH(H, [col - half, row + half]),
  ];
  const area = polyArea(quad) / (grow * grow);
  if (!(area > 4)) return null;
  const x0 = Math.max(0, Math.floor(Math.min(...quad.map((p) => p[0]))));
  const x1 = Math.min(W - 1, Math.ceil(Math.max(...quad.map((p) => p[0]))));
  const y0 = Math.max(0, Math.floor(Math.min(...quad.map((p) => p[1]))));
  const y1 = Math.min(Hh - 1, Math.ceil(Math.max(...quad.map((p) => p[1]))));
  if (x1 <= x0 || y1 <= y0) return null;
  const bw = x1 - x0 + 1;
  const seen = new Uint8Array(bw * (y1 - y0 + 1));
  // seed: the middle, or the nearest matching pixel within a quarter of a sticker
  const [mx, my] = applyH(H, [col, row]);
  const reach = Math.max(1, Math.round(Math.sqrt(area) * 0.25));
  let seed: Point | null = null;
  for (let r = 0; r <= reach && !seed; r++) {
    for (let dy = -r; dy <= r && !seed; dy++) {
      for (let dx = -r; dx <= r && !seed; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const x = Math.round(mx) + dx;
        const y = Math.round(my) + dy;
        if (x < x0 || x > x1 || y < y0 || y > y1) continue;
        if (colorDistance(data, (y * W + x) * 4, color) < tol) seed = [x, y];
      }
    }
  }
  if (!seed) return null;
  const stack: number[] = [seed[0], seed[1]];
  seen[(seed[1] - y0) * bw + (seed[0] - x0)] = 1;
  let n = 0;
  let sx = 0;
  let sy = 0;
  while (stack.length) {
    const y = stack.pop()!;
    const x = stack.pop()!;
    n++;
    sx += x + 0.5;
    sy += y + 0.5;
    for (const [nx, ny] of [
      [x + 1, y],
      [x - 1, y],
      [x, y + 1],
      [x, y - 1],
    ]) {
      if (nx < x0 || nx > x1 || ny < y0 || ny > y1) continue;
      const k = (ny - y0) * bw + (nx - x0);
      if (seen[k]) continue;
      seen[k] = 1;
      if (!inside(quad, [nx + 0.5, ny + 0.5])) continue;
      if (colorDistance(data, (ny * W + nx) * 4, color) >= tol) continue;
      stack.push(nx, ny);
    }
  }
  if (n < area * 0.2) return null;
  if (maxArea !== undefined && n > maxArea * area) return null;
  return [sx / n, sy / n];
}

const GRID: Point[] = [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => [c, r] as Point));

/**
 * A face of one colour with no gaps (a solved stickerless side): its nine cells are one region, so
 * cell centroids cannot move. Grow the whole face's region instead and take, for each corner, the
 * region pixel furthest out in that corner's direction. Null when the region is not one piece
 * about the size of the face (e.g. stickered: gaps split it).
 */
export function refinePlainFace(img: RGBAImage, H0: Homography, color: RGB, tol = 55): Homography | null {
  const { width: W, height: Hh, data } = img;
  const g = 0.75 * 0.5;
  const corners: Point[] = [
    [-0.5, -0.5],
    [2.5, -0.5],
    [2.5, 2.5],
    [-0.5, 2.5],
  ];
  const outer: Point[] = corners.map(([c, r]) => applyH(H0, [1 + (c - 1) * (1 + g), 1 + (r - 1) * (1 + g)]));
  const predicted = corners.map((p) => applyH(H0, p));
  const area = polyArea(predicted);
  const [mx, my] = applyH(H0, [1, 1]);
  const x0 = Math.max(0, Math.floor(Math.min(...outer.map((p) => p[0]))));
  const x1 = Math.min(W - 1, Math.ceil(Math.max(...outer.map((p) => p[0]))));
  const y0 = Math.max(0, Math.floor(Math.min(...outer.map((p) => p[1]))));
  const y1 = Math.min(Hh - 1, Math.ceil(Math.max(...outer.map((p) => p[1]))));
  const sx = Math.round(mx);
  const sy = Math.round(my);
  if (sx < x0 || sx > x1 || sy < y0 || sy > y1 || colorDistance(data, (sy * W + sx) * 4, color) >= tol) return null;
  const bw = x1 - x0 + 1;
  const seen = new Uint8Array(bw * (y1 - y0 + 1));
  const dirs = predicted.map(([x, y]) => {
    const d = Math.hypot(x - mx, y - my) || 1;
    return [(x - mx) / d, (y - my) / d];
  });
  const best = dirs.map(() => ({ s: -Infinity, p: [0, 0] as Point }));
  const stack = [sx, sy];
  seen[(sy - y0) * bw + (sx - x0)] = 1;
  let n = 0;
  while (stack.length) {
    const y = stack.pop()!;
    const x = stack.pop()!;
    n++;
    for (let k = 0; k < 4; k++) {
      const s = (x + 0.5 - mx) * dirs[k][0] + (y + 0.5 - my) * dirs[k][1];
      if (s > best[k].s) best[k] = { s, p: [x + 0.5, y + 0.5] };
    }
    for (const [nx, ny] of [
      [x + 1, y],
      [x - 1, y],
      [x, y + 1],
      [x, y - 1],
    ]) {
      if (nx < x0 || nx > x1 || ny < y0 || ny > y1) continue;
      const k = (ny - y0) * bw + (nx - x0);
      if (seen[k]) continue;
      seen[k] = 1;
      if (!inside(outer, [nx + 0.5, ny + 0.5]) || colorDistance(data, (ny * W + nx) * 4, color) >= tol) continue;
      stack.push(nx, ny);
    }
  }
  // one piece about as large as the face, not spilling far beyond it
  if (n < area * 0.6 || n > area * 1.5) return null;
  return fitHomography(
    corners,
    best.map((b) => b.p),
  );
}

/**
 * Refine a face: `H0` is the detector's grid → pixel homography, `colors` the 9 sticker colours
 * it read (RGB, row by row).
 */
export function refineFace(img: RGBAImage, H0: Homography, colors: RGB[], rounds = 2): RefinedFace | null {
  let H = H0;
  let centroids: (Point | null)[] = [];
  const same = (a: RGB, b: RGB) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 55;
  if (colors.every((c) => same(c, colors[4]))) {
    const plain = refinePlainFace(img, H0, colors[4]);
    if (plain) return { H: plain, centroids: GRID.map((p) => applyH(plain, p)), measured: 9, plain: true };
  }
  const grow = GRID.map(([c, r]) => {
    const i = r * 3 + c;
    const nb = [
      [c - 1, r],
      [c + 1, r],
      [c, r - 1],
      [c, r + 1],
    ].filter(([x, y]) => x >= 0 && x <= 2 && y >= 0 && y <= 2);
    return nb.some(([x, y]) => same(colors[y * 3 + x], colors[i])) ? 1 : 1.2;
  });
  for (let round = 0; round < rounds; round++) {
    // A sticker separated by gaps may be measured beyond its predicted cell (so the prediction
    // does not clip it); if that region is larger than a sticker it merged with a same-coloured
    // neighbour, and the cell itself is used instead.
    centroids = GRID.map(([c, r], i) => cellCentroid(img, H, c, r, colors[i], 1.3, 55, 1.15) ?? cellCentroid(img, H, c, r, colors[i], grow[i]));
    const src: Point[] = [];
    const dst: Point[] = [];
    centroids.forEach((p, i) => {
      if (p) {
        src.push(GRID[i]);
        dst.push(p);
      }
    });
    if (src.length < 6) return null;
    const next = fitHomography(src, dst);
    if (!next) return null;
    H = next;
  }
  return { H, centroids, measured: centroids.filter(Boolean).length };
}
