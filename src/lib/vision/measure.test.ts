import { describe, expect, it } from 'vitest';
import type { Rgb } from './color';
import { centredGuide } from './guide';
import { sampleGuidedFace } from './guided';
import type { Homography } from './homography';
import { insideImage, robustColour, sampleCells } from './measure';
import { FaceStabilizer } from './stability';
import { renderRects, renderScene } from './testing/synthetic';

describe('cell sampling', () => {
  // cells 20 px apart, cell (0,0) centred at (50, 40)
  const t: Homography = [20, 0, 50, 0, 20, 40, 0, 0, 1];
  const img = renderRects(160, 120, [40, 40, 40], [{ x: 40, y: 30, w: 60, h: 60, c: [200, 30, 40] }]);

  it('places sample centres and sampled areas inside their cells', () => {
    const cells = sampleCells(img, t);
    expect(cells).toHaveLength(9);
    expect(cells[4].center).toEqual([70, 60]);
    for (const c of cells) {
      for (const [x, y] of c.sampleQuad) {
        expect(Math.abs(x - c.center[0])).toBeLessThanOrEqual(10);
        expect(Math.abs(y - c.center[1])).toBeLessThanOrEqual(10);
      }
      expect(c.rgb).toEqual([200, 30, 40]);
      expect(c.spread).toBe(0);
    }
  });

  it('skips the middle of the centre cell when avoiding logos', () => {
    const withRing = sampleCells(img, t, undefined, true);
    const full = sampleCells(img, t, undefined, false);
    expect(withRing[4].samples).toBeLessThan(full[4].samples);
    expect(withRing[0].samples).toBe(full[0].samples);
  });

  it('detects whether the face lies inside the image', () => {
    expect(insideImage(img, t)).toBe(true);
    expect(insideImage(img, [20, 0, 5, 0, 20, 40, 0, 0, 1])).toBe(false);
  });
});

describe('robustColour', () => {
  it('ignores clipped glare and outliers', () => {
    const red: Rgb = [190, 30, 40];
    const samples: Rgb[] = [...Array<Rgb>(30).fill(red), ...Array<Rgb>(6).fill([255, 255, 255]), [20, 20, 20], [30, 200, 30]];
    const c = robustColour(samples);
    expect(c.rgb).toEqual(red);
    expect(c.glare).toBeCloseTo(6 / 38, 5);
    expect(c.purity).toBeCloseTo(30 / 32, 5);
  });

  it('keeps near-clipped samples when the whole cell is bright (a white sticker)', () => {
    const c = robustColour(Array<Rgb>(20).fill([250, 250, 248]));
    expect(c.glare).toBe(0);
    expect(c.rgb).toEqual([250, 250, 248]);
  });

  it('handles an empty sample set', () => {
    const c = robustColour([]);
    expect(c.purity).toBe(0);
    expect(c.spread).toBe(Infinity);
  });
});

describe('FaceStabilizer', () => {
  const corners: [[number, number], [number, number], [number, number], [number, number]] = [
    [0, 0],
    [90, 0],
    [90, 90],
    [0, 90],
  ];
  const colors = Array(9).fill('R');

  it('becomes stable after enough agreeing frames over enough time', () => {
    const s = new FaceStabilizer({ minFrames: 3, minDurationMs: 100, maxShiftPitches: 0.5 });
    expect(s.update({ colors, corners, pitch: 30, timestampMs: 0 }).stable).toBe(false);
    expect(s.update({ colors, corners, pitch: 30, timestampMs: 50 }).stable).toBe(false);
    const third = s.update({ colors, corners, pitch: 30, timestampMs: 120 });
    expect(third.stable).toBe(true);
    expect(third.frames).toBe(3);
    expect(third.jitterPx).toBe(0);
  });

  it('restarts when the labels change, the face jumps or no face is seen', () => {
    const s = new FaceStabilizer({ minFrames: 2, minDurationMs: 0, maxShiftPitches: 0.5 });
    s.update({ colors, corners, pitch: 30, timestampMs: 0 });
    expect(s.update({ colors, corners, pitch: 30, timestampMs: 10 }).stable).toBe(true);
    expect(s.update({ colors: [...colors.slice(1), 'O'], corners, pitch: 30, timestampMs: 20 }).frames).toBe(1);
    const moved = corners.map(([x, y]) => [x + 40, y]) as typeof corners;
    expect(s.update({ colors: [...colors.slice(1), 'O'], corners: moved, pitch: 30, timestampMs: 30 }).frames).toBe(1);
    expect(s.update({ colors: null, corners: null, pitch: 0, timestampMs: 40 }).stable).toBe(false);
  });
});

describe('guided scan', () => {
  it('builds a centred square guide', () => {
    const g = centredGuide(400, 300, 0.5);
    expect(g[0]).toEqual([125, 75]);
    expect(g[2]).toEqual([275, 225]);
  });

  it('samples the nine cells inside the guide and labels the result as guided', () => {
    const img = renderScene({ width: 400, height: 300, face: { colors: ['W', 'Y', 'R', 'O', 'B', 'G', 'W', 'Y', 'R'], center: [200, 150], size: 150 }, noise: 3 });
    const { face, error } = sampleGuidedFace(img, centredGuide(400, 300, 0.5));
    expect(error).toBeNull();
    expect(face!.status).toBe('guided');
    expect(face!.source).toBe('guided');
    expect(face!.colors).toEqual(['W', 'Y', 'R', 'O', 'B', 'G', 'W', 'Y', 'R']);
    expect(face!.quality.geometryFit).toBeNull();
  });

  it('reports an error for invalid images', () => {
    expect(sampleGuidedFace({ width: 1, height: 1, data: new Uint8ClampedArray(4) }, centredGuide(1, 1)).error).toMatch(/too small/);
  });
});
