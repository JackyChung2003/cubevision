/**
 * Procedural test scenes: cube faces (stickered or stickerless) and non-cube patterns rendered
 * into RGBA buffers. Original synthetic fixtures for unit tests only; real-camera behaviour is
 * evaluated separately (tests/real).
 */
import type { StickerColor } from '../../cube/colors';
import type { Rgb } from '../color';
import { type Point, applyHomography, fitHomography } from '../homography';
import type { RgbaImage } from '../image';

/** Typical sticker colours under neutral light. */
export const SYNTHETIC_RGB: Record<StickerColor, Rgb> = {
  W: [232, 232, 228],
  Y: [225, 228, 40],
  R: [200, 30, 40],
  O: [250, 120, 25],
  B: [25, 75, 200],
  G: [30, 170, 80],
};

export interface FaceSpec {
  colors: StickerColor[];
  /** Face centre in pixels. */
  center: Point;
  /** Face width in pixels. */
  size: number;
  rotationDeg?: number;
  /** Top edge length relative to the bottom edge (< 1 = tilted away at the top). */
  keystone?: number;
  /** No gaps between stickers, only faint seams. */
  stickerless?: boolean;
  /** Gap between stickers as a share of a cell (stickered cubes). */
  gap?: number;
  body?: Rgb;
  /** Cells with a clipped specular highlight in their middle. */
  glareCells?: number[];
  /** Draw a contrasting logo in the middle of the centre cell. */
  logo?: boolean;
}

export interface SceneSpec {
  width: number;
  height: number;
  background?: Rgb | 'gradient' | 'noise';
  face?: FaceSpec;
  /** Uniform noise amplitude added to every channel. */
  noise?: number;
  seed?: number;
}

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function faceCornersOf(f: FaceSpec): [Point, Point, Point, Point] {
  const h = f.size / 2;
  const k = f.keystone ?? 1;
  const local: Point[] = [
    [-h * k, -h],
    [h * k, -h],
    [h, h],
    [-h, h],
  ];
  const a = ((f.rotationDeg ?? 0) * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return local.map(([x, y]) => [f.center[0] + x * c - y * s, f.center[1] + x * s + y * c]) as [Point, Point, Point, Point];
}

function faceColourAt(f: FaceSpec, u: number, v: number): Rgb | null {
  const margin = f.stickerless ? 0 : 0.03;
  if (u < -margin || v < -margin || u > 1 + margin || v > 1 + margin) return null;
  const body = f.body ?? [18, 18, 20];
  if (u < 0 || v < 0 || u > 1 || v > 1) return body;
  const col = Math.min(2, Math.floor(u * 3));
  const row = Math.min(2, Math.floor(v * 3));
  const fu = u * 3 - col;
  const fv = v * 3 - row;
  const k = row * 3 + col;
  const base = SYNTHETIC_RGB[f.colors[k]];
  const edge = Math.min(fu, fv, 1 - fu, 1 - fv);
  if (f.stickerless) {
    if (edge < 0.025) return [base[0] * 0.75, base[1] * 0.75, base[2] * 0.75];
  } else if (edge < (f.gap ?? 0.1) / 2) {
    return body;
  }
  const dx = fu - 0.5;
  const dy = fv - 0.5;
  if (f.glareCells?.includes(k) && Math.hypot(dx - 0.12, dy - 0.12) < 0.14) return [255, 255, 255];
  if (f.logo && k === 4 && Math.max(Math.abs(dx), Math.abs(dy)) < 0.12) return [90, 90, 95];
  return base;
}

export function renderScene(spec: SceneSpec): RgbaImage {
  const { width: w, height: h } = spec;
  const data = new Uint8ClampedArray(w * h * 4);
  const random = rng(spec.seed ?? 1);
  const bg = spec.background ?? [120, 110, 100];
  let inv: ((x: number, y: number) => Point) | null = null;
  if (spec.face) {
    const t = fitHomography(faceCornersOf(spec.face), [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ]);
    if (!t) throw new Error('Degenerate face');
    inv = (x, y) => applyHomography(t, x, y);
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const acc = [0, 0, 0];
      let bgShare = 0;
      for (const [ox, oy] of [
        [0.25, 0.25],
        [0.75, 0.25],
        [0.25, 0.75],
        [0.75, 0.75],
      ]) {
        let c: Rgb | null = null;
        if (inv && spec.face) {
          const [u, v] = inv(x + ox, y + oy);
          c = faceColourAt(spec.face, u, v);
        }
        if (c) for (let k = 0; k < 3; k++) acc[k] += c[k] / 4;
        else bgShare += 0.25;
      }
      if (bgShare > 0) {
        const c: Rgb = bg === 'gradient' ? [(255 * x) / w, (255 * y) / h, 128] : bg === 'noise' ? [random() * 255, random() * 255, random() * 255] : bg;
        for (let k = 0; k < 3; k++) acc[k] += c[k] * bgShare;
      }
      const p = (y * w + x) * 4;
      for (let k = 0; k < 3; k++) data[p + k] = acc[k] + (spec.noise ? (random() * 2 - 1) * spec.noise : 0);
      data[p + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}

/** Fill an image with a regular grid of coloured tiles separated by dark gaps (keyboard / tiles). */
export function renderTiling(width: number, height: number, tile: number, colors: StickerColor[], seed = 7): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  const random = rng(seed);
  const cols = Math.ceil(width / tile);
  const pick = Array.from({ length: cols * Math.ceil(height / tile) }, () => colors[Math.floor(random() * colors.length)]);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const tx = Math.floor(x / tile);
      const ty = Math.floor(y / tile);
      const fx = (x % tile) / tile;
      const fy = (y % tile) / tile;
      const gap = Math.min(fx, fy, 1 - fx, 1 - fy) < 0.06;
      const c: Rgb = gap ? [15, 15, 15] : SYNTHETIC_RGB[pick[ty * cols + tx]];
      const p = (y * width + x) * 4;
      data[p] = c[0];
      data[p + 1] = c[1];
      data[p + 2] = c[2];
      data[p + 3] = 255;
    }
  }
  return { width, height, data };
}

/** Fill with a plain colour, then paint axis-aligned rectangles. */
export function renderRects(width: number, height: number, background: Rgb, rects: { x: number; y: number; w: number; h: number; c: Rgb }[]): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = background[0];
    data[i * 4 + 1] = background[1];
    data[i * 4 + 2] = background[2];
    data[i * 4 + 3] = 255;
  }
  for (const r of rects) {
    for (let y = Math.max(0, r.y); y < Math.min(height, r.y + r.h); y++) {
      for (let x = Math.max(0, r.x); x < Math.min(width, r.x + r.w); x++) {
        const p = (y * width + x) * 4;
        data[p] = r.c[0];
        data[p + 1] = r.c[1];
        data[p + 2] = r.c[2];
      }
    }
  }
  return { width, height, data };
}
