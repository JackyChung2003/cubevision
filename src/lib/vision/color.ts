/**
 * Colour conversion and sticker colour classification.
 *
 * Classification works in CIE L*a*b* (D65) using lightness L, chroma C and hue angle h:
 *   - white is recognised by low chroma relative to lightness, so grey (shadowed) white is still white
 *   - the five chromatic colours are hue sectors
 *   - red vs orange uses a combined hue+lightness axis (orange is lighter than red under the same
 *     light) whose boundary adapts per face when the reddish stickers form two separate groups
 *
 * Every decision reports a margin: how far the measurement is from the nearest decision boundary,
 * in the units of the deciding feature. Small margins mean the label is ambiguous.
 */
import type { StickerColor } from '../cube/colors';

export type Rgb = [number, number, number];
export type Lab = [number, number, number];

const LINEAR = new Float64Array(256);
for (let i = 0; i < 256; i++) {
  const v = i / 255;
  LINEAR[i] = v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function linearOf(c: number): number {
  if (Number.isInteger(c) && c >= 0 && c <= 255) return LINEAR[c];
  const v = Math.min(1, Math.max(0, c / 255));
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

const WHITE_X = 0.95047;
const WHITE_Z = 1.08883;
const EPS = 216 / 24389;
const KAPPA = 24389 / 27;

function labF(t: number): number {
  return t > EPS ? Math.cbrt(t) : (KAPPA * t + 16) / 116;
}

/** sRGB (0..255 per channel) to CIE L*a*b* with a D65 white point. */
export function rgbToLab(r: number, g: number, b: number): Lab {
  const R = linearOf(r);
  const G = linearOf(g);
  const B = linearOf(b);
  const fx = labF((0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / WHITE_X);
  const fy = labF(0.2126729 * R + 0.7151522 * G + 0.072175 * B);
  const fz = labF((0.0193339 * R + 0.119192 * G + 0.9503041 * B) / WHITE_Z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** Euclidean (CIE76) distance in Lab. */
export function deltaE(p: Lab, q: Lab): number {
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

export interface Lch {
  L: number;
  C: number;
  /** Hue angle in degrees, 0..360. */
  h: number;
}

export function labToLch([L, a, b]: Lab): Lch {
  let h = (Math.atan2(b, a) * 180) / Math.PI;
  if (h < 0) h += 360;
  return { L, C: Math.hypot(a, b), h };
}

export interface ClassifierConfig {
  /** Relative chroma C / (L + 10) below which a sticker is white. */
  whiteRelativeChroma: number;
  /** Hue (degrees) where orange ends and yellow begins. */
  orangeYellowHue: number;
  yellowGreenHue: number;
  greenBlueHue: number;
  /** Hue where blue ends and the reds (wrapping through 0) begin. */
  blueRedHue: number;
  /** Default boundary on the red/orange axis (see redOrangeAxis). */
  redOrangeSplit: number;
  /** Smallest gap on the red/orange axis between two groups of stickers to adapt the split. */
  minAdaptiveGap: number;
  /** Margins below these are flagged as ambiguous. */
  ambiguousHueMargin: number;
  ambiguousWhiteMargin: number;
}

/**
 * Boundaries measured on real photos and phone videos of a stickerless cube under neutral, dim
 * and warm light (see docs/VISION.md, "Real-image evaluation"). Warm light moves orange up to
 * hue ≈ 88° and red up to ≈ 48°, which is why the orange/yellow boundary sits high.
 */
export const DEFAULT_CLASSIFIER: ClassifierConfig = {
  whiteRelativeChroma: 0.2,
  orangeYellowHue: 95,
  yellowGreenHue: 120,
  greenBlueHue: 205,
  blueRedHue: 325,
  redOrangeSplit: 48,
  minAdaptiveGap: 9,
  ambiguousHueMargin: 4.5,
  ambiguousWhiteMargin: 4,
};

export interface StickerClassification {
  color: StickerColor;
  /** The colour on the other side of the nearest decision boundary. */
  alternative: StickerColor;
  /** Distance to that boundary in the deciding feature's units (degrees, or relative chroma × 100). */
  margin: number;
  ambiguous: boolean;
}

/** Relative chroma × 100; white stickers sit well below `whiteRelativeChroma × 100`. */
export function relativeChroma(lch: Lch): number {
  return (100 * lch.C) / (Math.max(0, lch.L) + 10);
}

/**
 * Position on the red → orange axis. Hue alone is not enough: under warm or bright light a red
 * drifts towards orange hue, but it stays darker than an orange under the same light.
 */
export function redOrangeAxis(lch: Lch): number {
  const h = lch.h > 180 ? lch.h - 360 : lch.h;
  return h + 0.35 * (lch.L - 55);
}

function isReddish(lch: Lch, cfg: ClassifierConfig): boolean {
  return lch.h >= cfg.blueRedHue || lch.h < cfg.orangeYellowHue;
}

/** Classify one sticker. `redOrangeSplit` overrides the configured red/orange boundary. */
export function classifySticker(
  lab: Lab,
  cfg: ClassifierConfig = DEFAULT_CLASSIFIER,
  redOrangeSplit = cfg.redOrangeSplit,
): StickerClassification {
  const lch = labToLch(lab);
  const rc = relativeChroma(lch);
  const whiteLine = cfg.whiteRelativeChroma * 100;
  const whiteMargin = Math.abs(rc - whiteLine);
  const hueResult = classifyChromatic(lch, cfg, redOrangeSplit);
  if (rc < whiteLine) {
    return { color: 'W', alternative: hueResult.color, margin: whiteMargin, ambiguous: whiteMargin < cfg.ambiguousWhiteMargin };
  }
  const useWhite = whiteMargin < hueResult.margin;
  const margin = Math.min(whiteMargin, hueResult.margin);
  return {
    color: hueResult.color,
    alternative: useWhite ? 'W' : hueResult.alternative,
    margin,
    ambiguous: useWhite ? whiteMargin < cfg.ambiguousWhiteMargin : hueResult.margin < cfg.ambiguousHueMargin,
  };
}

function classifyChromatic(lch: Lch, cfg: ClassifierConfig, split: number): { color: StickerColor; alternative: StickerColor; margin: number } {
  const h = lch.h;
  if (isReddish(lch, cfg)) {
    const axis = redOrangeAxis(lch);
    const hw = h >= cfg.blueRedHue ? h - 360 : h;
    const toBlue = hw - (cfg.blueRedHue - 360);
    const toYellow = cfg.orangeYellowHue - hw;
    const toSplit = Math.abs(axis - split);
    if (axis < split) {
      return toBlue < toSplit ? { color: 'R', alternative: 'B', margin: toBlue } : { color: 'R', alternative: 'O', margin: toSplit };
    }
    return toYellow < toSplit ? { color: 'O', alternative: 'Y', margin: toYellow } : { color: 'O', alternative: 'R', margin: toSplit };
  }
  const sectors: [number, number, StickerColor, StickerColor, StickerColor][] = [
    [cfg.orangeYellowHue, cfg.yellowGreenHue, 'Y', 'O', 'G'],
    [cfg.yellowGreenHue, cfg.greenBlueHue, 'G', 'Y', 'B'],
    [cfg.greenBlueHue, cfg.blueRedHue, 'B', 'G', 'R'],
  ];
  for (const [lo, hi, color, below, above] of sectors) {
    if (h >= lo && h < hi) {
      return h - lo < hi - h ? { color, alternative: below, margin: h - lo } : { color, alternative: above, margin: hi - h };
    }
  }
  return { color: 'R', alternative: 'B', margin: 0 };
}

export interface RedOrangeSplit {
  value: number;
  /** True when the split was placed in a gap between two observed groups of reddish stickers. */
  adaptive: boolean;
}

/**
 * Red/orange boundary for stickers seen together. If the reddish stickers form two groups along
 * the red/orange axis, the boundary goes into the widest gap; otherwise the default is used.
 */
export function fitRedOrangeSplit(labs: Lab[], cfg: ClassifierConfig = DEFAULT_CLASSIFIER): RedOrangeSplit {
  const whiteLine = cfg.whiteRelativeChroma * 100;
  const axes = labs
    .map(labToLch)
    .filter((l) => relativeChroma(l) >= whiteLine && isReddish(l, cfg))
    .map(redOrangeAxis)
    .sort((x, y) => x - y);
  let bestGap = cfg.minAdaptiveGap;
  let value = cfg.redOrangeSplit;
  let adaptive = false;
  for (let i = 1; i < axes.length; i++) {
    const gap = axes[i] - axes[i - 1];
    const mid = (axes[i] + axes[i - 1]) / 2;
    // Only gaps near the expected boundary: a split far away would mislabel a whole group.
    if (gap > bestGap && Math.abs(mid - cfg.redOrangeSplit) < 22) {
      bestGap = gap;
      value = mid;
      adaptive = true;
    }
  }
  return { value, adaptive };
}

/** Classify stickers that are seen together (one face), sharing one red/orange boundary. */
export function classifyTogether(
  labs: Lab[],
  cfg: ClassifierConfig = DEFAULT_CLASSIFIER,
): { stickers: StickerClassification[]; split: RedOrangeSplit } {
  const split = fitRedOrangeSplit(labs, cfg);
  return { stickers: labs.map((lab) => classifySticker(lab, cfg, split.value)), split };
}
