/**
 * Measurements of a face placement taken directly on the (full resolution) sample image:
 * robust sticker colours, boundary contrast around the face and structure between its cells.
 */
import { type Lab, type Rgb, deltaE, rgbToLab } from './color';
import { type Homography, type Point, applyHomography } from './homography';
import type { RgbaImage } from './image';
import { CELL_COORDS } from './lattice';

export interface SamplingOptions {
  /** Half-size of the sampled square in each cell, in lattice steps (0.5 = whole cell). */
  cellHalf: number;
  /** Samples per side of the sampled square. */
  grid: number;
  /** Skip the middle of the centre cell (logos), inside this half-size in lattice steps. */
  centerLogoHalf: number;
  /** Samples further than this (ΔE) from the cell's median colour are outliers. */
  inlierDistance: number;
}

export const DEFAULT_SAMPLING: SamplingOptions = { cellHalf: 0.3, grid: 7, centerLogoHalf: 0.17, inlierDistance: 14 };

export interface CellSample {
  index: number;
  row: number;
  col: number;
  /** Cell centre in sample image pixels. */
  center: Point;
  /** Corners of the sampled area in image pixels (for overlays). */
  sampleQuad: [Point, Point, Point, Point];
  /** Mean sRGB of the inlier samples: the raw measured colour, before any classification. */
  rgb: Rgb;
  lab: Lab;
  /** Median ΔE of the samples from the cell's median colour: 0 for a perfectly flat cell. */
  spread: number;
  /** Share of samples that agree with the cell colour. */
  purity: number;
  /** Share of samples rejected as specular glare (clipped, near-white). */
  glare: number;
  samples: number;
}

function bilinear(img: RgbaImage, x: number, y: number, out: number[]): boolean {
  if (x < 0 || y < 0 || x > img.width - 1 || y > img.height - 1) return false;
  const x0 = Math.min(img.width - 2, Math.floor(x));
  const y0 = Math.min(img.height - 2, Math.floor(y));
  const fx = x - x0;
  const fy = y - y0;
  const d = img.data;
  const p = (y0 * img.width + x0) * 4;
  const q = p + img.width * 4;
  for (let c = 0; c < 3; c++) {
    const top = d[p + c] * (1 - fx) + d[p + 4 + c] * fx;
    const bottom = d[q + c] * (1 - fx) + d[q + 4 + c] * fx;
    out[c] = top * (1 - fy) + bottom * fy;
  }
  return true;
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const v = [...values].sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** Whether every sampled point of the face lies inside the image. */
export function insideImage(img: RgbaImage, t: Homography, margin = 0.5): boolean {
  for (const [u, v] of [
    [-margin, -margin],
    [2 + margin, -margin],
    [2 + margin, 2 + margin],
    [-margin, 2 + margin],
  ] as Point[]) {
    const [x, y] = applyHomography(t, u, v);
    if (!(x >= 0 && y >= 0 && x <= img.width - 1 && y <= img.height - 1)) return false;
  }
  return true;
}

export function sampleCells(img: RgbaImage, t: Homography, opts: SamplingOptions = DEFAULT_SAMPLING, avoidCenterLogo = true): CellSample[] {
  const px = [0, 0, 0];
  return CELL_COORDS.map(([col, row], index) => {
    const rgbs: Rgb[] = [];
    const n = opts.grid;
    const h = opts.cellHalf;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const du = -h + (2 * h * i) / (n - 1);
        const dv = -h + (2 * h * j) / (n - 1);
        if (avoidCenterLogo && index === 4 && Math.max(Math.abs(du), Math.abs(dv)) < opts.centerLogoHalf) continue;
        const [x, y] = applyHomography(t, col + du, row + dv);
        if (bilinear(img, x, y, px)) rgbs.push([px[0], px[1], px[2]]);
      }
    }
    const summary = robustColour(rgbs, opts.inlierDistance);
    return {
      index,
      row,
      col,
      center: applyHomography(t, col, row),
      sampleQuad: [applyHomography(t, col - h, row - h), applyHomography(t, col + h, row - h), applyHomography(t, col + h, row + h), applyHomography(t, col - h, row + h)],
      ...summary,
      samples: rgbs.length,
    };
  });
}

/**
 * Representative colour of a set of samples: drop clipped glare (when enough other samples
 * remain), take the per-channel median in Lab, keep samples close to it and average those.
 */
export function robustColour(rgbs: Rgb[], inlierDistance = DEFAULT_SAMPLING.inlierDistance): Pick<CellSample, 'rgb' | 'lab' | 'spread' | 'purity' | 'glare'> {
  if (!rgbs.length) return { rgb: [0, 0, 0], lab: [0, 0, 0], spread: Infinity, purity: 0, glare: 0 };
  const clipped = rgbs.map((c) => Math.min(c[0], c[1], c[2]) >= 242);
  const glareCount = clipped.filter(Boolean).length;
  // Specular highlights are clipped near-white. Only drop them if most of the cell is not clipped:
  // a white sticker under bright light is legitimately near-clipped everywhere.
  const useAll = rgbs.length - glareCount < 0.4 * rgbs.length;
  const kept = useAll ? rgbs : rgbs.filter((_, i) => !clipped[i]);
  const labs = kept.map((c) => rgbToLab(c[0], c[1], c[2]));
  const med: Lab = [median(labs.map((l) => l[0])), median(labs.map((l) => l[1])), median(labs.map((l) => l[2]))];
  const dist = labs.map((l) => deltaE(l, med));
  const inliers = kept.filter((_, i) => dist[i] <= inlierDistance);
  const use = inliers.length ? inliers : kept;
  const mean: Rgb = [0, 0, 0];
  for (const c of use) for (let k = 0; k < 3; k++) mean[k] += c[k] / use.length;
  return {
    rgb: [Math.round(mean[0]), Math.round(mean[1]), Math.round(mean[2])],
    lab: rgbToLab(mean[0], mean[1], mean[2]),
    spread: median(dist),
    purity: inliers.length / kept.length,
    glare: useAll ? 0 : glareCount / rgbs.length,
  };
}

/** Mean Lab colour of points given in lattice coordinates, or null if any is outside the image. */
function meanLab(img: RgbaImage, t: Homography, pts: Point[]): Lab | null {
  const px = [0, 0, 0];
  const acc = [0, 0, 0];
  for (const [u, v] of pts) {
    const [x, y] = applyHomography(t, u, v);
    if (!bilinear(img, x, y, px)) return null;
    for (let k = 0; k < 3; k++) acc[k] += px[k] / pts.length;
  }
  return rgbToLab(acc[0], acc[1], acc[2]);
}

export interface OutlineMeasure {
  /** Largest colour step (ΔE) found just outside each of the 12 outer cell edges: top, right, bottom, left (3 each). */
  steps: number[];
  /** Edges whose step exceeds the threshold. */
  present: boolean[];
  /** Present edges per side: top, right, bottom, left. */
  bySide: [number, number, number, number];
  total: number;
}

/**
 * For each outer cell edge, march outward from the cell (0.55 to 1.0 steps from its centre) and
 * record the largest colour difference from the cell's own colour. A face is bounded by the cube
 * body, the background or a hand, all of which differ from the sticker.
 */
export function measureOutline(img: RgbaImage, t: Homography, cells: CellSample[], threshold = 22): OutlineMeasure {
  const edges: [number, number, number, number][] = [
    [0, 0, 0, -1], [1, 0, 0, -1], [2, 0, 0, -1],
    [2, 0, 1, 0], [2, 1, 1, 0], [2, 2, 1, 0],
    [2, 2, 0, 1], [1, 2, 0, 1], [0, 2, 0, 1],
    [0, 2, -1, 0], [0, 1, -1, 0], [0, 0, -1, 0],
  ];
  const steps: number[] = [];
  for (const [col, row, dx, dy] of edges) {
    const cell = cells[row * 3 + col].lab;
    const perLine: number[] = [];
    for (const along of [-0.22, 0, 0.22]) {
      let worst = 0;
      for (let reach = 0.55; reach <= 1.001; reach += 0.075) {
        const u = col + dx * reach + dy * along;
        const v = row + dy * reach + dx * along;
        const lab = meanLab(img, t, [[u, v]]);
        if (!lab) {
          // Off the image: the face boundary cannot be confirmed here.
          worst = 0;
          break;
        }
        worst = Math.max(worst, deltaE(lab, cell));
      }
      perLine.push(worst);
    }
    steps.push(median(perLine));
  }
  const present = steps.map((s) => s > threshold);
  const bySide: [number, number, number, number] = [0, 0, 0, 0];
  present.forEach((p, i) => {
    if (p) bySide[Math.floor(i / 3)]++;
  });
  return { steps, present, bySide, total: present.filter(Boolean).length };
}

export interface StructureMeasure {
  /** Per internal border (6 vertical then 6 horizontal): colour difference between the two cells. */
  cellContrast: number[];
  /** Per internal border: deviation of the border line from the average of the two cells (a gap or groove). */
  seam: number[];
  /** Borders showing either a colour change or a seam. */
  evidence: boolean[];
  total: number;
}

/**
 * Evidence that the nine cells are separate pieces: neighbouring cells either differ in colour or
 * are separated by a visible gap / groove along their shared border.
 */
export function measureStructure(img: RgbaImage, t: Homography, cells: CellSample[], contrastThreshold = 20, seamThreshold = 9): StructureMeasure {
  const borders: [number, number, boolean][] = [];
  for (let row = 0; row < 3; row++) for (let col = 0; col < 2; col++) borders.push([row * 3 + col, row * 3 + col + 1, true]);
  for (let row = 0; row < 2; row++) for (let col = 0; col < 3; col++) borders.push([row * 3 + col, (row + 1) * 3 + col, false]);
  const cellContrast: number[] = [];
  const seam: number[] = [];
  for (const [a, b, vertical] of borders) {
    const ca = cells[a];
    const cb = cells[b];
    cellContrast.push(deltaE(ca.lab, cb.lab));
    const pts: Point[] = [];
    for (const along of [-0.3, -0.15, 0, 0.15, 0.3]) {
      if (vertical) pts.push([ca.col + 0.5, ca.row + along]);
      else pts.push([ca.col + along, ca.row + 0.5]);
    }
    // the darkest of a few lines straddling the border, so a thin groove is not missed
    let best = 0;
    for (const off of [-0.06, 0, 0.06]) {
      const shifted = pts.map(([u, v]) => (vertical ? [u + off, v] : [u, v + off]) as Point);
      const lab = meanLab(img, t, shifted);
      if (!lab) continue;
      const mid: Lab = [(ca.lab[0] + cb.lab[0]) / 2, (ca.lab[1] + cb.lab[1]) / 2, (ca.lab[2] + cb.lab[2]) / 2];
      best = Math.max(best, deltaE(lab, mid));
    }
    seam.push(best);
  }
  const evidence = cellContrast.map((c, i) => c > contrastThreshold || seam[i] > seamThreshold);
  return { cellContrast, seam, evidence, total: evidence.filter(Boolean).length };
}
