import { describe, expect, it } from 'vitest';
import { type Point, applyHomography, fitAffine, fitHomography, multiplyHomography, upscaleTransform } from './homography';

const square: Point[] = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
];

describe('homography', () => {
  it('maps four correspondences exactly, including perspective', () => {
    const quad: Point[] = [
      [10, 20],
      [110, 30],
      [130, 140],
      [5, 120],
    ];
    const h = fitHomography(square, quad)!;
    expect(h).not.toBeNull();
    square.forEach((p, i) => {
      const [x, y] = applyHomography(h, p[0], p[1]);
      expect(x).toBeCloseTo(quad[i][0], 6);
      expect(y).toBeCloseTo(quad[i][1], 6);
    });
  });

  it('rejects too few or degenerate points', () => {
    expect(fitHomography(square.slice(0, 3), square.slice(0, 3))).toBeNull();
    expect(
      fitHomography(square, [
        [0, 0],
        [1, 1],
        [2, 2],
        [3, 3],
      ]),
    ).toBeNull();
  });

  it('fits an affine transform by least squares', () => {
    const src: Point[] = [
      [0, 0],
      [1, 0],
      [0, 1],
      [2, 2],
    ];
    const dst = src.map(([x, y]) => [3 + 2 * x - y, 5 + x + 2 * y] as Point);
    const a = fitAffine(src, dst)!;
    const [x, y] = applyHomography(a, 4, -1);
    expect(x).toBeCloseTo(3 + 8 + 1, 6);
    expect(y).toBeCloseTo(5 + 4 - 2, 6);
  });

  it('converts downscaled pixel coordinates back to the source respecting pixel centres', () => {
    const up = upscaleTransform(0.5, 0.25);
    expect(applyHomography(up, -0.5, -0.5)).toEqual([-0.5, -0.5]);
    const [x, y] = applyHomography(up, 0, 0);
    expect(x).toBeCloseTo(0.5);
    expect(y).toBeCloseTo(1.5);
    const t = multiplyHomography(up, [1, 0, 2, 0, 1, 3, 0, 0, 1]);
    expect(applyHomography(t, 0, 0)[0]).toBeCloseTo(4.5);
  });
});
