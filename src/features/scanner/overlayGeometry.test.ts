import { describe, expect, it } from 'vitest';
import { containRect, displayCellIndex, displayPoint, polygonPoints } from './overlayGeometry';

describe('overlay geometry', () => {
  it('mirrors x only when the view is mirrored', () => {
    expect(displayPoint([10, 20], 100, false)).toEqual([10, 20]);
    expect(displayPoint([10, 20], 100, true)).toEqual([90, 20]);
    expect(polygonPoints([[0, 0], [100, 50]], 100, true)).toBe('100.0,0.0 0.0,50.0');
  });

  it('reverses each row of the face for a mirrored display', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => displayCellIndex(i, true))).toEqual([2, 1, 0, 5, 4, 3, 8, 7, 6]);
    expect(displayCellIndex(5, false)).toBe(5);
  });

  it('letterboxes a 16:9 frame in a 4:3 box like object-fit: contain', () => {
    const r = containRect(400, 300, 1280, 720);
    expect(r.width).toBeCloseTo(400);
    expect(r.height).toBeCloseTo(225);
    expect(r.y).toBeCloseTo(37.5);
    expect(r.x).toBe(0);
    expect(containRect(0, 300, 1280, 720).scale).toBe(0);
  });
});
