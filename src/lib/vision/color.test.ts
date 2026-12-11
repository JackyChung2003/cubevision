import { describe, expect, it } from 'vitest';
import type { StickerColor } from '../cube/colors';
import { DEFAULT_CLASSIFIER, classifySticker, classifyTogether, deltaE, fitRedOrangeSplit, labToLch, rgbToLab } from './color';
import { SYNTHETIC_RGB } from './testing/synthetic';

describe('rgbToLab', () => {
  it('matches reference values for white, black and primaries', () => {
    const white = rgbToLab(255, 255, 255);
    expect(white[0]).toBeCloseTo(100, 1);
    expect(Math.abs(white[1])).toBeLessThan(0.05);
    expect(Math.abs(white[2])).toBeLessThan(0.05);
    expect(rgbToLab(0, 0, 0)).toEqual([0, 0, 0]);
    const red = rgbToLab(255, 0, 0);
    expect(red[0]).toBeCloseTo(53.24, 1);
    expect(red[1]).toBeCloseTo(80.09, 1);
    expect(red[2]).toBeCloseTo(67.2, 1);
  });

  it('accepts fractional channel values (averaged samples)', () => {
    const a = rgbToLab(100.5, 50.25, 10);
    const b = rgbToLab(100, 50, 10);
    expect(deltaE(a, b)).toBeLessThan(0.5);
  });

  it('gives hue angles in 0..360', () => {
    const blue = labToLch(rgbToLab(20, 60, 200));
    expect(blue.h).toBeGreaterThan(250);
    expect(blue.h).toBeLessThan(310);
  });
});

describe('classifySticker', () => {
  it('names the typical sticker colours', () => {
    for (const [color, rgb] of Object.entries(SYNTHETIC_RGB) as [StickerColor, [number, number, number]][]) {
      expect(classifySticker(rgbToLab(...rgb)).color, color).toBe(color);
    }
  });

  it('treats a shadowed (grey) white as white and a dim blue as blue', () => {
    expect(classifySticker(rgbToLab(110, 110, 115)).color).toBe('W');
    expect(classifySticker(rgbToLab(15, 35, 95)).color).toBe('B');
  });

  it('separates red from orange using hue and lightness', () => {
    expect(classifySticker(rgbToLab(190, 35, 35)).color).toBe('R');
    expect(classifySticker(rgbToLab(240, 110, 30)).color).toBe('O');
  });

  it('flags readings close to a decision boundary as ambiguous', () => {
    // a warm yellow-orange whose hue sits on the orange / yellow boundary
    const mid = classifySticker(rgbToLab(240, 214, 30));
    expect(mid.ambiguous).toBe(true);
    expect(['O', 'Y']).toContain(mid.color);
    expect(['O', 'Y']).toContain(mid.alternative);
    const clear = classifySticker(rgbToLab(...SYNTHETIC_RGB.B));
    expect(clear.ambiguous).toBe(false);
    expect(clear.margin).toBeGreaterThan(10);
  });

  it('reports the competing colour', () => {
    const r = classifySticker(rgbToLab(...SYNTHETIC_RGB.R));
    expect(['O', 'B']).toContain(r.alternative);
  });
});

describe('red / orange split', () => {
  it('keeps the default boundary when the reddish stickers form one group', () => {
    const labs = [rgbToLab(200, 30, 40), rgbToLab(205, 35, 42), rgbToLab(25, 75, 200)];
    const split = fitRedOrangeSplit(labs);
    expect(split.adaptive).toBe(false);
    expect(split.value).toBe(DEFAULT_CLASSIFIER.redOrangeSplit);
  });

  it('moves the boundary into the gap between two groups seen together', () => {
    // a warm-lit face: red drifts towards orange, orange towards yellow
    const red = rgbToLab(210, 112, 78);
    const orange = rgbToLab(222, 150, 40);
    const split = fitRedOrangeSplit([red, red, orange, orange]);
    expect(split.adaptive).toBe(true);
    const named = classifyTogether([red, orange]).stickers.map((s) => s.color);
    expect(named).toEqual(['R', 'O']);
  });
});
