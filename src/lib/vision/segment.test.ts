import { describe, expect, it } from 'vitest';
import { downscale, validateImage } from './image';
import { regionShape, segment } from './segment';
import { renderRects } from './testing/synthetic';

describe('validateImage', () => {
  it('rejects missing, malformed and tiny images', () => {
    expect(validateImage(null)).toMatch(/No image/);
    expect(validateImage({ width: 0, height: 10, data: new Uint8ClampedArray(0) })).toMatch(/Invalid image size/);
    expect(validateImage({ width: 2.5, height: 10, data: new Uint8ClampedArray(100) })).toMatch(/Invalid image size/);
    expect(validateImage({ width: 40, height: 40, data: new Uint8ClampedArray(10) })).toMatch(/expected 6400/);
    expect(validateImage({ width: 10, height: 10, data: new Uint8ClampedArray(400) })).toMatch(/too small/);
    expect(validateImage({ width: 40, height: 30, data: new Uint8ClampedArray(4800) })).toBeNull();
  });
});

describe('downscale', () => {
  it('returns the input unchanged when it is small enough', () => {
    const img = renderRects(40, 30, [10, 20, 30], []);
    const { image, scaleX, scaleY } = downscale(img, 64);
    expect(image).toBe(img);
    expect(scaleX).toBe(1);
    expect(scaleY).toBe(1);
  });

  it('averages blocks and keeps the aspect ratio', () => {
    const img = renderRects(200, 100, [0, 0, 0], [{ x: 0, y: 0, w: 100, h: 100, c: [200, 100, 50] }]);
    const { image, scaleX, scaleY } = downscale(img, 50);
    expect(image.width).toBe(50);
    expect(image.height).toBe(25);
    expect(scaleX).toBeCloseTo(0.25);
    expect(scaleY).toBeCloseTo(0.25);
    expect(Array.from(image.data.slice(0, 3))).toEqual([200, 100, 50]);
    const right = (10 * 50 + 40) * 4;
    expect(Array.from(image.data.slice(right, right + 3))).toEqual([0, 0, 0]);
  });
});

describe('segment', () => {
  it('splits clearly different areas into regions with correct area and centroid', () => {
    const img = renderRects(60, 40, [20, 20, 20], [{ x: 10, y: 10, w: 16, h: 16, c: [220, 40, 40] }]);
    const seg = segment(img);
    const red = seg.regions.find((r) => r.a > 40)!;
    expect(red).toBeDefined();
    // edge pixels on the border of the square are excluded from the region
    expect(red.area).toBe(14 * 14);
    expect(red.cx).toBeCloseTo(17.5, 5);
    expect(red.cy).toBeCloseTo(17.5, 5);
    expect(seg.edgePixels).toBeGreaterThan(0);
  });

  it('describes square regions as compact and long ones as elongated', () => {
    const img = renderRects(80, 40, [20, 20, 20], [
      { x: 5, y: 5, w: 20, h: 20, c: [220, 40, 40] },
      { x: 35, y: 10, w: 40, h: 10, c: [40, 40, 220] },
    ]);
    const seg = segment(img);
    const square = seg.regions.find((r) => r.a > 40)!;
    const bar = seg.regions.find((r) => r.b < -40)!;
    const s = regionShape(square);
    expect(s.elongation).toBeCloseTo(1, 1);
    expect(s.fill).toBeGreaterThan(0.9);
    expect(s.boxFill).toBeCloseTo(1, 5);
    expect(regionShape(bar).elongation).toBeGreaterThan(3);
  });
});
