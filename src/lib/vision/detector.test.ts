import { describe, expect, it } from 'vitest';
import type { StickerColor } from '../cube/colors';
import { canonicalOrientation, detectFace } from './detector';
import { type Homography, applyHomography } from './homography';
import { looksLikeTiling, plausible } from './lattice';
import { type FaceSpec, faceCornersOf, renderRects, renderScene, renderTiling } from './testing/synthetic';

const SCRAMBLED: StickerColor[] = ['G', 'B', 'R', 'W', 'Y', 'W', 'O', 'G', 'B'];

function face(overrides: Partial<FaceSpec> = {}): FaceSpec {
  return { colors: SCRAMBLED, center: [200, 150], size: 150, ...overrides };
}

/** Largest corner distance between detection and truth, as a share of the face width. */
function cornerError(detected: [number, number][], spec: FaceSpec): number {
  const truth = faceCornersOf(spec);
  let best = Infinity;
  for (let k = 0; k < 4; k++) {
    best = Math.min(best, Math.max(...detected.map((c, i) => Math.hypot(c[0] - truth[(i + k) % 4][0], c[1] - truth[(i + k) % 4][1]))));
  }
  return best / spec.size;
}

describe('detectFace on synthetic cube faces', () => {
  const cases: [string, Partial<FaceSpec>, number?][] = [
    ['frontal stickered face', {}],
    ['rotated 25°', { rotationDeg: 25 }],
    ['rotated -40°', { rotationDeg: -40 }],
    ['moderate perspective (keystone 0.8)', { keystone: 0.8, rotationDeg: 10 }],
    ['stickerless face', { stickerless: true }],
    ['stickerless, rotated and tilted', { stickerless: true, rotationDeg: 15, keystone: 0.85 }],
    ['small face (60 px)', { size: 60 }],
    ['logo on the centre sticker', { logo: true }],
  ];
  for (const [name, overrides, noise] of cases) {
    it(`finds the face and reads its colours: ${name}`, () => {
      const spec = face(overrides);
      const r = detectFace(renderScene({ width: 400, height: 300, face: spec, noise: noise ?? 6, seed: 3 }));
      expect(r.status).toBe('detected');
      expect(r.face!.colors).toEqual(spec.colors);
      expect(cornerError(r.face!.geometry.corners, spec)).toBeLessThan(0.08);
      expect(r.face!.quality.overall).toBeGreaterThan(0.5);
    });
  }

  it('uses a perspective fit when the face is strongly keystoned', () => {
    const spec = face({ keystone: 0.75 });
    const r = detectFace(renderScene({ width: 400, height: 300, face: spec, noise: 4 }));
    expect(r.face).not.toBeNull();
    expect(r.face!.geometry.perspective).toBe(true);
    expect(cornerError(r.face!.geometry.corners, spec)).toBeLessThan(0.05);
  });

  it('reports colours in reading order as seen, whatever the face rotation', () => {
    // rotated by 90°: the sticker at the image's top-left is the face's bottom-left sticker
    const spec = face({ rotationDeg: 90 });
    const r = detectFace(renderScene({ width: 400, height: 300, face: spec, noise: 4 }));
    const asSeen = [6, 3, 0, 7, 4, 1, 8, 5, 2].map((i) => SCRAMBLED[i]);
    expect(r.face!.colors).toEqual(asSeen);
  });

  it('keeps raw measurements separate from labels', () => {
    const r = detectFace(renderScene({ width: 400, height: 300, face: face(), noise: 4 }));
    const cell = r.face!.cells[2];
    expect(cell.rgb[0]).toBeGreaterThan(150);
    expect(cell.rgb[1]).toBeLessThan(80);
    expect(r.face!.labels[2].color).toBe('R');
    expect(cell.spread).toBeLessThan(5);
    expect(cell.samples).toBeGreaterThan(20);
  });

  it('marks a single-colour face as uncertain rather than detected', () => {
    const spec = face({ colors: Array<StickerColor>(9).fill('B') });
    const r = detectFace(renderScene({ width: 400, height: 300, face: spec, noise: 4 }));
    expect(r.status).toBe('uncertain');
    expect(r.reasons.join(' ')).toMatch(/Single-colour/);
  });

  it('flags glare on a sticker but still reads its colour', () => {
    const spec = face({ glareCells: [1] });
    const r = detectFace(renderScene({ width: 400, height: 300, face: spec, noise: 4 }));
    expect(r.face).not.toBeNull();
    expect(r.face!.colors[1]).toBe('B');
  });
});

describe('detectFace rejects non-cube input', () => {
  const W = 320;
  const H = 240;
  const negatives: [string, () => ReturnType<typeof renderScene>][] = [
    ['uniform grey', () => renderScene({ width: W, height: H, background: [128, 128, 128], noise: 4 })],
    ['random noise', () => renderScene({ width: W, height: H, background: 'noise' })],
    ['smooth gradient', () => renderScene({ width: W, height: H, background: 'gradient' })],
    ['regular tiling of coloured squares', () => renderTiling(W, H, 36, ['R', 'G', 'B', 'Y', 'W', 'O'])],
    ['black / white checkerboard', () => renderTiling(W, H, 30, ['W'])],
    [
      'a single coloured square',
      () => renderRects(W, H, [90, 90, 90], [{ x: 120, y: 80, w: 60, h: 60, c: [200, 30, 40] }]),
    ],
    [
      'three colour bars',
      () =>
        renderRects(W, H, [30, 30, 30], [
          { x: 40, y: 40, w: 240, h: 40, c: [200, 30, 40] },
          { x: 40, y: 100, w: 240, h: 40, c: [30, 170, 80] },
          { x: 40, y: 160, w: 240, h: 40, c: [25, 75, 200] },
        ]),
    ],
  ];
  for (const [name, make] of negatives) {
    it(`finds no face in: ${name}`, () => {
      const r = detectFace(make());
      expect(r.status).toBe('none');
      expect(r.face).toBeNull();
      expect(r.reasons.length).toBeGreaterThan(0);
    });
  }

  it('does not report a face that is cut off by the frame edge', () => {
    const r = detectFace(renderScene({ width: 300, height: 240, face: face({ center: [20, 120], size: 150 }), noise: 4 }));
    expect(r.status).toBe('none');
  });

  it('returns invalid-input for malformed images instead of throwing', () => {
    expect(detectFace({ width: 10, height: 10, data: new Uint8ClampedArray(5) }).status).toBe('invalid-input');
    expect(detectFace({ width: 0, height: 0, data: new Uint8ClampedArray(0) }).status).toBe('invalid-input');
  });

  it('reports timings and search statistics', () => {
    const r = detectFace(renderScene({ width: 400, height: 300, face: face(), noise: 4 }));
    expect(r.stats.timings.totalMs).toBeGreaterThanOrEqual(0);
    expect(r.stats.analysisWidth).toBeLessThanOrEqual(320);
    expect(r.stats.candidates).toBeGreaterThanOrEqual(9);
  });
});

describe('grid validation helpers', () => {
  const affine = (ux: number, uy: number, vx: number, vy: number): Homography => [ux, vx, 100, uy, vy, 100, 0, 0, 1];

  it('accepts square and moderately skewed grids, rejects degenerate ones', () => {
    expect(plausible(affine(30, 0, 0, 30))).toBe(true);
    expect(plausible(affine(30, 5, -4, 28))).toBe(true);
    expect(plausible(affine(30, 0, 29, 2))).toBe(false); // collapsed
    expect(plausible(affine(30, 0, 0, 8))).toBe(false); // far too flat
  });

  it('recognises a lattice that continues on opposite sides', () => {
    expect(looksLikeTiling([2, 0, 3, 0])).toBe(true);
    expect(looksLikeTiling([0, 3, 0, 2])).toBe(true);
    expect(looksLikeTiling([3, 1, 0, 0])).toBe(false); // a neighbouring face seen nearly edge-on
    expect(looksLikeTiling([3, 2, 0, 0])).toBe(true);
  });

  it('canonical orientation makes columns run right and rows run down', () => {
    // lattice turned 180° and mirrored
    const t = canonicalOrientation([0, -30, 200, -30, 0, 200, 0, 0, 1]);
    const [ax, ay] = applyHomography(t, 0, 0);
    const [bx, by] = applyHomography(t, 1, 0);
    const [cx, cy] = applyHomography(t, 0, 1);
    expect(bx - ax).toBeGreaterThan(0);
    expect(Math.abs(by - ay)).toBeLessThan(1e-9);
    expect(cy - ay).toBeGreaterThan(0);
    expect(Math.abs(cx - ax)).toBeLessThan(1e-9);
  });
});
