/**
 * Colour-region segmentation of a small analysis image.
 *
 *   1. every pixel is converted to L*a*b*
 *   2. a pixel is an edge pixel when the colour step to any 4-neighbour exceeds `edgeStep`
 *   3. non-edge pixels are grown into regions: a neighbour joins while it stays within `joinDistance`
 *      of the region's running mean colour
 *
 * Edge pixels separate stickers from each other (gaps, seams, colour changes) and from the cube
 * body. Each region keeps its area, mean colour and second-order moments, which describe its shape.
 */
import type { RgbaImage } from './image';

export interface SegmentOptions {
  /** Colour step (ΔE) to a neighbour that marks a pixel as an edge. */
  edgeStep: number;
  /** Largest distance (ΔE) from a region's mean colour for a pixel to join it. */
  joinDistance: number;
}

export const DEFAULT_SEGMENT_OPTIONS: SegmentOptions = { edgeStep: 7, joinDistance: 13 };

export interface Region {
  id: number;
  area: number;
  /** Centroid in pixels. */
  cx: number;
  cy: number;
  /** Central second moments (variance of x, y and covariance). */
  vxx: number;
  vyy: number;
  vxy: number;
  L: number;
  a: number;
  b: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface Segmentation {
  width: number;
  height: number;
  L: Float32Array;
  A: Float32Array;
  B: Float32Array;
  /** Region id per pixel; 0 for edge pixels. Region `k` is `regions[k - 1]`. */
  labels: Int32Array;
  regions: Region[];
  edgePixels: number;
}

const LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const v = i / 255;
  LINEAR[i] = v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}
const EPS = 216 / 24389;
const KAPPA = 24389 / 27;
const f = (t: number) => (t > EPS ? Math.cbrt(t) : (KAPPA * t + 16) / 116);

export function labPlanes(img: RgbaImage): { L: Float32Array; A: Float32Array; B: Float32Array } {
  const n = img.width * img.height;
  const L = new Float32Array(n);
  const A = new Float32Array(n);
  const B = new Float32Array(n);
  const d = img.data;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = LINEAR[d[p]];
    const g = LINEAR[d[p + 1]];
    const b = LINEAR[d[p + 2]];
    const fx = f((0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047);
    const fy = f(0.2126729 * r + 0.7151522 * g + 0.072175 * b);
    const fz = f((0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883);
    L[i] = 116 * fy - 16;
    A[i] = 500 * (fx - fy);
    B[i] = 200 * (fy - fz);
  }
  return { L, A, B };
}

export function segment(img: RgbaImage, opts: SegmentOptions = DEFAULT_SEGMENT_OPTIONS): Segmentation {
  const { width: w, height: h } = img;
  const n = w * h;
  const { L, A, B } = labPlanes(img);
  const step2 = opts.edgeStep * opts.edgeStep;
  const edge = new Uint8Array(n);
  let edgePixels = 0;
  const dist2 = (i: number, j: number) => {
    const dl = L[i] - L[j];
    const da = A[i] - A[j];
    const db = B[i] - B[j];
    return dl * dl + da * da + db * db;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (x + 1 < w && dist2(i, i + 1) > step2) {
        edge[i] = 1;
        edge[i + 1] = 1;
      }
      if (y + 1 < h && dist2(i, i + w) > step2) {
        edge[i] = 1;
        edge[i + w] = 1;
      }
    }
  }
  for (let i = 0; i < n; i++) edgePixels += edge[i];

  const labels = new Int32Array(n);
  const queue = new Int32Array(n);
  const regions: Region[] = [];
  const join2 = opts.joinDistance * opts.joinDistance;
  for (let seed = 0; seed < n; seed++) {
    if (edge[seed] || labels[seed]) continue;
    const id = regions.length + 1;
    let head = 0;
    let tail = 0;
    queue[tail++] = seed;
    labels[seed] = id;
    let area = 0;
    let sl = 0;
    let sa = 0;
    let sb = 0;
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let syy = 0;
    let sxy = 0;
    let ml = L[seed];
    let ma = A[seed];
    let mb = B[seed];
    let minX = w;
    let minY = h;
    let maxX = 0;
    let maxY = 0;
    while (head < tail) {
      const i = queue[head++];
      const x = i % w;
      const y = (i - x) / w;
      area++;
      sl += L[i];
      sa += A[i];
      sb += B[i];
      ml = sl / area;
      ma = sa / area;
      mb = sb / area;
      sx += x;
      sy += y;
      sxx += x * x;
      syy += y * y;
      sxy += x * y;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      for (let k = 0; k < 4; k++) {
        let j: number;
        if (k === 0) {
          if (x === 0) continue;
          j = i - 1;
        } else if (k === 1) {
          if (x === w - 1) continue;
          j = i + 1;
        } else if (k === 2) {
          if (y === 0) continue;
          j = i - w;
        } else {
          if (y === h - 1) continue;
          j = i + w;
        }
        if (edge[j] || labels[j]) continue;
        const dl = L[j] - ml;
        const da = A[j] - ma;
        const db = B[j] - mb;
        if (dl * dl + da * da + db * db > join2) continue;
        labels[j] = id;
        queue[tail++] = j;
      }
    }
    const cx = sx / area;
    const cy = sy / area;
    regions.push({
      id,
      area,
      cx,
      cy,
      vxx: sxx / area - cx * cx + 1 / 12,
      vyy: syy / area - cy * cy + 1 / 12,
      vxy: sxy / area - cx * cy,
      L: ml,
      a: ma,
      b: mb,
      minX,
      minY,
      maxX,
      maxY,
    });
  }
  return { width: w, height: h, L, A, B, labels, regions, edgePixels };
}

/** Shape descriptors of a region derived from its second moments. */
export function regionShape(r: Region): { elongation: number; fill: number; boxFill: number } {
  const tr = r.vxx + r.vyy;
  const det = r.vxx * r.vyy - r.vxy * r.vxy;
  const disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
  const l1 = tr / 2 + disc;
  const l2 = Math.max(1e-6, tr / 2 - disc);
  // A filled ellipse has area 4π√(λ1 λ2); a filled square scores 0.955 on this ratio.
  const fill = r.area / (4 * Math.PI * Math.sqrt(l1 * l2));
  const boxFill = r.area / ((r.maxX - r.minX + 1) * (r.maxY - r.minY + 1));
  return { elongation: Math.sqrt(l1 / l2), fill, boxFill };
}
