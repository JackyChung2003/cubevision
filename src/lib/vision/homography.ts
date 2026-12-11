/** Planar projective transforms between face lattice coordinates and image pixels. */

export type Point = [number, number];
/** Row-major 3×3 matrix with h[8] normalised to 1. */
export type Homography = [number, number, number, number, number, number, number, number, number];

export function applyHomography(h: Homography, x: number, y: number): Point {
  const w = h[6] * x + h[7] * y + h[8];
  return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w];
}

/** Solve the n×n system M·x = rhs in place with partial pivoting. Returns null when singular. */
function solve(m: number[][], rhs: number[]): number[] | null {
  const n = rhs.length;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(m[r][col]) > Math.abs(m[pivot][col])) pivot = r;
    if (Math.abs(m[pivot][col]) < 1e-10) return null;
    if (pivot !== col) {
      [m[col], m[pivot]] = [m[pivot], m[col]];
      [rhs[col], rhs[pivot]] = [rhs[pivot], rhs[col]];
    }
    for (let r = col + 1; r < n; r++) {
      const f = m[r][col] / m[col][col];
      if (f === 0) continue;
      for (let c = col; c < n; c++) m[r][c] -= f * m[col][c];
      rhs[r] -= f * rhs[col];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = rhs[r];
    for (let c = r + 1; c < n; c++) s -= m[r][c] * x[c];
    x[r] = s / m[r][r];
  }
  return x;
}

/** Similarity normalisation (Hartley): centroid to origin, mean distance √2. */
function normaliser(pts: Point[]): { t: Homography; inv: Homography } {
  let cx = 0;
  let cy = 0;
  for (const [x, y] of pts) {
    cx += x;
    cy += y;
  }
  cx /= pts.length;
  cy /= pts.length;
  let d = 0;
  for (const [x, y] of pts) d += Math.hypot(x - cx, y - cy);
  d = d / pts.length || 1;
  const s = Math.SQRT2 / d;
  return { t: [s, 0, -s * cx, 0, s, -s * cy, 0, 0, 1], inv: [1 / s, 0, cx, 0, 1 / s, cy, 0, 0, 1] };
}

export function multiplyHomography(a: Homography, b: Homography): Homography {
  const out = new Array<number>(9).fill(0);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    }
  }
  return out as Homography;
}

function normalise(h: Homography): Homography | null {
  if (!Number.isFinite(h[8]) || Math.abs(h[8]) < 1e-12) return null;
  const out = h.map((v) => v / h[8]) as Homography;
  return out.every(Number.isFinite) ? out : null;
}

/** Least-squares homography src → dst from four or more correspondences. */
export function fitHomography(src: Point[], dst: Point[]): Homography | null {
  if (src.length < 4 || src.length !== dst.length) return null;
  const ns = normaliser(src);
  const nd = normaliser(dst);
  const ata = Array.from({ length: 8 }, () => new Array<number>(8).fill(0));
  const atb = new Array<number>(8).fill(0);
  const accumulate = (row: number[], value: number) => {
    for (let i = 0; i < 8; i++) {
      atb[i] += row[i] * value;
      for (let j = 0; j < 8; j++) ata[i][j] += row[i] * row[j];
    }
  };
  for (let i = 0; i < src.length; i++) {
    const [x, y] = applyHomography(ns.t, src[i][0], src[i][1]);
    const [u, v] = applyHomography(nd.t, dst[i][0], dst[i][1]);
    accumulate([x, y, 1, 0, 0, 0, -u * x, -u * y], u);
    accumulate([0, 0, 0, x, y, 1, -v * x, -v * y], v);
  }
  const p = solve(ata, atb);
  if (!p) return null;
  const hn = [...p, 1] as Homography;
  return normalise(multiplyHomography(multiplyHomography(nd.inv, hn), ns.t));
}

/** Least-squares affine transform src → dst (as a homography) from three or more correspondences. */
export function fitAffine(src: Point[], dst: Point[]): Homography | null {
  if (src.length < 3 || src.length !== dst.length) return null;
  const ata = Array.from({ length: 3 }, () => new Array<number>(3).fill(0));
  const bx = [0, 0, 0];
  const by = [0, 0, 0];
  for (let i = 0; i < src.length; i++) {
    const row = [src[i][0], src[i][1], 1];
    for (let r = 0; r < 3; r++) {
      bx[r] += row[r] * dst[i][0];
      by[r] += row[r] * dst[i][1];
      for (let c = 0; c < 3; c++) ata[r][c] += row[r] * row[c];
    }
  }
  const px = solve(ata.map((r) => [...r]), bx);
  const py = solve(ata.map((r) => [...r]), by);
  if (!px || !py) return null;
  return [px[0], px[1], px[2], py[0], py[1], py[2], 0, 0, 1];
}

/**
 * Transform from pixel coordinates of a downscaled image to the original image, respecting pixel
 * centres: x_src = (x + 0.5) / scaleX - 0.5.
 */
export function upscaleTransform(scaleX: number, scaleY: number): Homography {
  return [1 / scaleX, 0, 0.5 / scaleX - 0.5, 0, 1 / scaleY, 0.5 / scaleY - 0.5, 0, 0, 1];
}
