/**
 * Find 3×3 sticker lattices among segmented colour regions.
 *
 * Sticker candidates are compact, sticker-sized, non-dark regions. Every pair of nearby candidates
 * of similar size proposes a lattice step `u` (and `v`, `u` turned 90°); each of the six placements
 * of that pair inside a 3×3 grid is scored by what lies at the nine predicted sticker centres:
 *
 *   strong   a sticker candidate centroid close to the predicted point
 *   weak     a flat, sticker-coloured region that may cover several cells (same-coloured
 *            neighbours merge on stickerless cubes)
 *   miss     nothing sticker-like (background, an edge, a hand)
 *
 * Positions just outside the grid are also checked: a regular tiling (keyboard, tiles, a printed
 * pattern) continues on opposite sides, a cube face does not.
 *
 * The best lattices are then refined by fitting a homography (perspective) or an affine transform
 * from lattice coordinates to the matched centroids.
 */
import { type Homography, type Point, applyHomography, fitAffine, fitHomography } from './homography';
import { type Region, type Segmentation, regionShape } from './segment';

export interface LatticeOptions {
  /** Smallest sticker candidate side in analysis pixels. */
  minStickerSide: number;
  /** Largest sticker candidate side as a share of the shorter image side. */
  maxStickerShare: number;
  maxElongation: number;
  minFill: number;
  minBoxFill: number;
  /** Regions darker than this L* are cube body / shadow, never stickers. */
  minStickerL: number;
  /** Matching radius for strong support, in lattice steps. */
  matchRadius: number;
  /** Cells that must be matched to separate sticker regions for a grid to be kept. */
  minSeparated: number;
  /** Hypotheses kept for refinement. */
  keep: number;
}

export const DEFAULT_LATTICE_OPTIONS: LatticeOptions = {
  minStickerSide: 4,
  maxStickerShare: 0.3,
  maxElongation: 2.1,
  minFill: 0.72,
  minBoxFill: 0.42,
  minStickerL: 20,
  matchRadius: 0.3,
  minSeparated: 4,
  keep: 6,
};

export interface StickerCandidate {
  region: Region;
  x: number;
  y: number;
  /** √area: approximate sticker side in pixels. */
  side: number;
  elongation: number;
}

/** Lattice coordinates of the nine cells, row by row (col, row). */
export const CELL_COORDS: Point[] = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((k) => [k % 3, Math.floor(k / 3)]);

/** The 12 positions adjacent to the grid from outside, by side: top, right, bottom, left. */
const OUTSIDE: Point[][] = [
  [[0, -1], [1, -1], [2, -1]],
  [[3, 0], [3, 1], [3, 2]],
  [[0, 3], [1, 3], [2, 3]],
  [[-1, 0], [-1, 1], [-1, 2]],
];

export interface LatticeFit {
  /** Lattice (col, row) → analysis pixel transform; cell centres at integer coordinates 0..2. */
  transform: Homography;
  perspective: boolean;
  /** Candidate index matched at each of the nine cells, or -1. */
  matches: number[];
  strong: number;
  weak: number;
  miss: number;
  /** Strong matches just outside the grid on each side (top, right, bottom, left). */
  outside: [number, number, number, number];
  /** RMS distance of matched centroids from their predicted cells, in lattice steps. */
  rms: number;
  score: number;
}

export function selectCandidates(seg: Segmentation, opts: LatticeOptions = DEFAULT_LATTICE_OPTIONS): StickerCandidate[] {
  const minArea = opts.minStickerSide * opts.minStickerSide;
  const maxSide = opts.maxStickerShare * Math.min(seg.width, seg.height);
  const out: StickerCandidate[] = [];
  for (const r of seg.regions) {
    if (r.area < minArea || r.area > maxSide * maxSide) continue;
    if (r.L < opts.minStickerL) continue;
    if (r.minX === 0 || r.minY === 0 || r.maxX === seg.width - 1 || r.maxY === seg.height - 1) continue;
    const shape = regionShape(r);
    if (shape.elongation > opts.maxElongation || shape.fill < opts.minFill || shape.boxFill < opts.minBoxFill) continue;
    out.push({ region: r, x: r.cx, y: r.cy, side: Math.sqrt(r.area), elongation: shape.elongation });
  }
  return out;
}

/** Uniform-grid spatial index over candidate centroids. */
class CandidateIndex {
  private readonly cell: number;
  private readonly cols: number;
  private readonly buckets = new Map<number, number[]>();
  private readonly cands: StickerCandidate[];
  constructor(cands: StickerCandidate[], width: number, cell: number) {
    this.cands = cands;
    this.cell = Math.max(4, cell);
    this.cols = Math.ceil(width / this.cell) + 1;
    cands.forEach((c, i) => {
      const key = Math.floor(c.y / this.cell) * this.cols + Math.floor(c.x / this.cell);
      const list = this.buckets.get(key);
      if (list) list.push(i);
      else this.buckets.set(key, [i]);
    });
  }

  /** Index of the nearest candidate within `radius` of (x, y), or -1. */
  nearest(x: number, y: number, radius: number, accept?: (i: number) => boolean): number {
    const r2 = radius * radius;
    let best = -1;
    let bestD = r2;
    const x0 = Math.floor((x - radius) / this.cell);
    const x1 = Math.floor((x + radius) / this.cell);
    const y0 = Math.floor((y - radius) / this.cell);
    const y1 = Math.floor((y + radius) / this.cell);
    for (let by = y0; by <= y1; by++) {
      for (let bx = x0; bx <= x1; bx++) {
        if (bx < 0 || by < 0 || bx >= this.cols) continue;
        const list = this.buckets.get(by * this.cols + bx);
        if (!list) continue;
        for (const i of list) {
          const c = this.cands[i];
          const d = (c.x - x) ** 2 + (c.y - y) ** 2;
          if (d <= bestD && (!accept || accept(i))) {
            bestD = d;
            best = i;
          }
        }
      }
    }
    return best;
  }

  within(x: number, y: number, radius: number): number[] {
    const out: number[] = [];
    const r2 = radius * radius;
    const x0 = Math.floor((x - radius) / this.cell);
    const x1 = Math.floor((x + radius) / this.cell);
    const y0 = Math.floor((y - radius) / this.cell);
    const y1 = Math.floor((y + radius) / this.cell);
    for (let by = y0; by <= y1; by++) {
      for (let bx = x0; bx <= x1; bx++) {
        if (bx < 0 || by < 0 || bx >= this.cols) continue;
        const list = this.buckets.get(by * this.cols + bx);
        if (!list) continue;
        for (const i of list) {
          const c = this.cands[i];
          if ((c.x - x) ** 2 + (c.y - y) ** 2 <= r2) out.push(i);
        }
      }
    }
    return out;
  }
}

interface Support {
  matches: number[];
  strong: number;
  weak: number;
  miss: number;
  outside: [number, number, number, number];
}

/**
 * Evaluate what lies at the nine cell centres (and the twelve outside positions) predicted by
 * `predict`. `step` is the local lattice step length in pixels used for match radii.
 */
function support(
  seg: Segmentation,
  cands: StickerCandidate[],
  index: CandidateIndex,
  predict: (col: number, row: number) => Point,
  refSide: number,
  opts: LatticeOptions,
): Support {
  const matches = new Array<number>(9).fill(-1);
  let strong = 0;
  let weak = 0;
  let miss = 0;
  const used = new Set<number>();
  const sizeOk = (i: number) => {
    const ratio = cands[i].side / refSide;
    return ratio > 0.55 && ratio < 1.8 && !used.has(i);
  };
  const localStep = (col: number, row: number) => {
    const p = predict(col, row);
    const q = predict(col + 1, row);
    const s = predict(col, row + 1);
    return { p, step: (Math.hypot(q[0] - p[0], q[1] - p[1]) + Math.hypot(s[0] - p[0], s[1] - p[1])) / 2 };
  };
  for (let k = 0; k < 9; k++) {
    const [col, row] = CELL_COORDS[k];
    const { p, step } = localStep(col, row);
    const [x, y] = p;
    if (!(x >= 0 && y >= 0 && x < seg.width && y < seg.height)) {
      miss++;
      continue;
    }
    const m = index.nearest(x, y, opts.matchRadius * step, sizeOk);
    if (m >= 0) {
      matches[k] = m;
      used.add(m);
      strong++;
      continue;
    }
    if (weakSupport(seg, x, y, step, opts)) weak++;
    else miss++;
  }
  const outside: [number, number, number, number] = [0, 0, 0, 0];
  // Only near-identical squares count as a continuation: the stickers of a neighbouring cube face
  // seen at an angle are foreshortened (elongated, smaller) and must not trigger this.
  const sameSticker = (i: number) => {
    const ratio = cands[i].side / refSide;
    return ratio > 0.75 && ratio < 1.33 && cands[i].elongation < 1.4 && !used.has(i);
  };
  OUTSIDE.forEach((side, s) => {
    for (const [col, row] of side) {
      const { p, step } = localStep(col, row);
      if (index.nearest(p[0], p[1], opts.matchRadius * step, sameSticker) >= 0) outside[s]++;
    }
  });
  return { matches, strong, weak, miss, outside };
}

/** A flat, sticker-coloured region at (x, y) that is not larger than a whole face. */
function weakSupport(seg: Segmentation, x: number, y: number, step: number, opts: LatticeOptions): boolean {
  const xi = Math.round(x);
  const yi = Math.round(y);
  let id = 0;
  for (let dy = -1; dy <= 1 && !id; dy++) {
    for (let dx = -1; dx <= 1 && !id; dx++) {
      const xx = xi + dx;
      const yy = yi + dy;
      if (xx < 0 || yy < 0 || xx >= seg.width || yy >= seg.height) continue;
      id = seg.labels[yy * seg.width + xx];
    }
  }
  if (!id) return false;
  const r = seg.regions[id - 1];
  return r.L >= opts.minStickerL && r.area >= 0.2 * step * step && r.area <= 9.5 * step * step;
}

function scoreOf(s: Support): number {
  const outsideTotal = s.outside[0] + s.outside[1] + s.outside[2] + s.outside[3];
  return 3 * s.strong + s.weak - 4 * s.miss - 2 * outsideTotal;
}

/**
 * Whether same-sized squares continue past the grid like a regular tiling: on two opposite sides,
 * or on five or more of the twelve outside positions.
 */
export function looksLikeTiling(outside: [number, number, number, number]): boolean {
  const total = outside[0] + outside[1] + outside[2] + outside[3];
  return (outside[0] >= 2 && outside[2] >= 2) || (outside[1] >= 2 && outside[3] >= 2) || total >= 5;
}

function affineFrom(origin: Point, u: Point, v: Point): Homography {
  return [u[0], v[0], origin[0], u[1], v[1], origin[1], 0, 0, 1];
}

/** Generate and score lattice hypotheses; returns the best few, refined, best first. */
export function findLattices(
  seg: Segmentation,
  cands: StickerCandidate[],
  opts: LatticeOptions = DEFAULT_LATTICE_OPTIONS,
): { fits: LatticeFit[]; hypotheses: number } {
  if (cands.length < 3) return { fits: [], hypotheses: 0 };
  const sides = cands.map((c) => c.side).sort((a, b) => a - b);
  const index = new CandidateIndex(cands, seg.width, sides[sides.length >> 1] * 2);
  interface Hyp {
    transform: Homography;
    ref: number;
    score: number;
    s: Support;
  }
  const best: Hyp[] = [];
  let hypotheses = 0;
  const consider = (h: Hyp) => {
    // keep one hypothesis per location and scale
    const [cx, cy] = applyHomography(h.transform, 1, 1);
    const step = Math.hypot(h.transform[0], h.transform[3]);
    for (let i = 0; i < best.length; i++) {
      const [bx, by] = applyHomography(best[i].transform, 1, 1);
      const bs = Math.hypot(best[i].transform[0], best[i].transform[3]);
      if (Math.hypot(bx - cx, by - cy) < 0.5 * step && bs / step < 1.3 && step / bs < 1.3) {
        if (best[i].score >= h.score) return;
        best.splice(i, 1);
        break;
      }
    }
    best.push(h);
    best.sort((a, b) => b.score - a.score);
    if (best.length > opts.keep * 3) best.length = opts.keep * 3;
  };

  for (let a = 0; a < cands.length; a++) {
    const A = cands[a];
    const neighbours = index
      .within(A.x, A.y, 2.1 * A.side)
      .filter((b) => {
        if (b === a) return false;
        const B = cands[b];
        const d = Math.hypot(B.x - A.x, B.y - A.y);
        const ratio = B.side / A.side;
        const mean = (A.side + B.side) / 2;
        return ratio > 0.5 && ratio < 2 && d > 0.85 * mean && d < 2 * mean;
      });
    for (const b of neighbours) {
      const B = cands[b];
      const u: Point = [B.x - A.x, B.y - A.y];
      const v: Point = [-u[1], u[0]];
      for (let ia = 0; ia < 2; ia++) {
        for (let ja = 0; ja < 3; ja++) {
          hypotheses++;
          const origin: Point = [A.x - ia * u[0] - ja * v[0], A.y - ia * u[1] - ja * v[1]];
          const transform = affineFrom(origin, u, v);
          const s = support(seg, cands, index, (c, r) => applyHomography(transform, c, r), (A.side + B.side) / 2, opts);
          if (s.strong < 3 || s.miss > 1 || looksLikeTiling(s.outside)) continue;
          consider({ transform, ref: (A.side + B.side) / 2, score: scoreOf(s), s });
        }
      }
    }
  }

  const fits: LatticeFit[] = [];
  for (const h of best.slice(0, opts.keep * 2)) {
    const fit = refine(seg, cands, index, h.transform, h.ref, opts);
    if (fit) fits.push(fit);
  }
  fits.sort((a, b) => b.score - a.score);
  return { fits: dedupe(fits).slice(0, opts.keep), hypotheses };
}

function dedupe(fits: LatticeFit[]): LatticeFit[] {
  const out: LatticeFit[] = [];
  for (const f of fits) {
    const [cx, cy] = applyHomography(f.transform, 1, 1);
    const [qx, qy] = applyHomography(f.transform, 2, 1);
    const step = Math.hypot(qx - cx, qy - cy);
    const dup = out.some((o) => {
      const [ox, oy] = applyHomography(o.transform, 1, 1);
      return Math.hypot(ox - cx, oy - cy) < 0.5 * step;
    });
    if (!dup) out.push(f);
  }
  return out;
}

/** Whether the matched cells span at least two rows and two columns (a non-degenerate fit). */
function spans(matches: number[]): boolean {
  const rows = new Set<number>();
  const cols = new Set<number>();
  matches.forEach((m, k) => {
    if (m < 0) return;
    rows.add(Math.floor(k / 3));
    cols.add(k % 3);
  });
  return rows.size >= 2 && cols.size >= 2;
}

function refine(
  seg: Segmentation,
  cands: StickerCandidate[],
  index: CandidateIndex,
  start: Homography,
  refSide: number,
  opts: LatticeOptions,
): LatticeFit | null {
  let transform = start;
  let perspective = false;
  let s = support(seg, cands, index, (c, r) => applyHomography(transform, c, r), refSide, opts);
  for (let iter = 0; iter < 3; iter++) {
    if (!spans(s.matches)) break;
    const src: Point[] = [];
    const dst: Point[] = [];
    s.matches.forEach((m, k) => {
      if (m < 0) return;
      src.push(CELL_COORDS[k]);
      dst.push([cands[m].x, cands[m].y]);
    });
    let next: Homography | null = null;
    let nextPerspective = false;
    // A homography needs enough well-spread points; with fewer, an affine fit is more stable.
    if (src.length >= 6) {
      next = fitHomography(src, dst);
      nextPerspective = next !== null;
      if (next && !plausible(next)) {
        next = null;
        nextPerspective = false;
      }
    }
    if (!next) next = fitAffine(src, dst);
    if (!next || !plausible(next)) break;
    const candidate = next;
    const ns = support(seg, cands, index, (c, r) => applyHomography(candidate, c, r), refSide, opts);
    if (scoreOf(ns) < scoreOf(s)) break;
    const same = ns.matches.every((m, k) => m === s.matches[k]);
    transform = candidate;
    perspective = nextPerspective;
    s = ns;
    if (same) break;
  }
  if (s.strong < opts.minSeparated || s.miss > 1 || looksLikeTiling(s.outside)) return null;
  let sum = 0;
  let n = 0;
  s.matches.forEach((m, k) => {
    if (m < 0) return;
    const [px, py] = applyHomography(transform, CELL_COORDS[k][0], CELL_COORDS[k][1]);
    const [qx, qy] = applyHomography(transform, CELL_COORDS[k][0] + 1, CELL_COORDS[k][1]);
    const step = Math.hypot(qx - px, qy - py) || 1;
    sum += ((cands[m].x - px) ** 2 + (cands[m].y - py) ** 2) / (step * step);
    n++;
  });
  return { transform, perspective, matches: s.matches, strong: s.strong, weak: s.weak, miss: s.miss, outside: s.outside, rms: Math.sqrt(sum / Math.max(1, n)), score: scoreOf(s) };
}

/** Outer corners of the face in a transform's output space: top-left, top-right, bottom-right, bottom-left. */
export function faceCorners(t: Homography): [Point, Point, Point, Point] {
  return [applyHomography(t, -0.5, -0.5), applyHomography(t, 2.5, -0.5), applyHomography(t, 2.5, 2.5), applyHomography(t, -0.5, 2.5)];
}

/**
 * Whether the face quadrilateral of a transform is a plausible view of a square: convex, corners
 * between 40° and 140°, opposite sides within a factor 2 of each other.
 */
export function plausible(t: Homography): boolean {
  const c = faceCorners(t);
  if (!c.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))) return false;
  let sign = 0;
  const lengths: number[] = [];
  for (let i = 0; i < 4; i++) {
    const p = c[i];
    const q = c[(i + 1) % 4];
    const r = c[(i + 2) % 4];
    const e1: Point = [q[0] - p[0], q[1] - p[1]];
    const e2: Point = [r[0] - q[0], r[1] - q[1]];
    const cross = e1[0] * e2[1] - e1[1] * e2[0];
    if (cross === 0) return false;
    if (sign === 0) sign = Math.sign(cross);
    else if (Math.sign(cross) !== sign) return false;
    const l1 = Math.hypot(e1[0], e1[1]);
    const l2 = Math.hypot(e2[0], e2[1]);
    lengths.push(l1);
    const cosA = -(e1[0] * e2[0] + e1[1] * e2[1]) / (l1 * l2);
    const angle = (Math.acos(Math.max(-1, Math.min(1, cosA))) * 180) / Math.PI;
    if (angle < 40 || angle > 140) return false;
  }
  const ratio = (x: number, y: number) => Math.max(x, y) / Math.max(1e-9, Math.min(x, y));
  return ratio(lengths[0], lengths[2]) <= 2 && ratio(lengths[1], lengths[3]) <= 2 && ratio(lengths[0], lengths[1]) <= 2.5;
}
