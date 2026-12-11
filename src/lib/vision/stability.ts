/**
 * Temporal stability of face readings across frames. The detector judges each frame alone; this
 * tracks whether consecutive frames agree, which filters out transient misreadings (for example a
 * grid that straddles two faces while the cube is being rotated).
 */
import type { StickerColor } from '../cube/colors';
import type { Point } from './homography';

export interface StabilityOptions {
  /** Consecutive agreeing frames required for a stable reading. */
  minFrames: number;
  /** Minimum time the reading must persist, in ms. */
  minDurationMs: number;
  /** Largest centre movement between frames, in face pitches, that still counts as the same face. */
  maxShiftPitches: number;
}

export const DEFAULT_STABILITY: StabilityOptions = { minFrames: 4, minDurationMs: 250, maxShiftPitches: 0.75 };

export interface StabilityInput {
  colors: StickerColor[] | null;
  corners: [Point, Point, Point, Point] | null;
  pitch: number;
  timestampMs: number;
}

export interface StabilityState {
  /** Consecutive frames with the same nine labels at about the same place. */
  frames: number;
  /** How long the current reading has persisted, in ms. */
  durationMs: number;
  stable: boolean;
  /** Mean corner movement between the last two frames, in pixels (null without two readings). */
  jitterPx: number | null;
}

function centre(c: [Point, Point, Point, Point]): Point {
  return [(c[0][0] + c[1][0] + c[2][0] + c[3][0]) / 4, (c[0][1] + c[1][1] + c[2][1] + c[3][1]) / 4];
}

export class FaceStabilizer {
  private key: string | null = null;
  private since = 0;
  private frames = 0;
  private lastCorners: [Point, Point, Point, Point] | null = null;
  private readonly opts: StabilityOptions;

  constructor(opts: StabilityOptions = DEFAULT_STABILITY) {
    this.opts = opts;
  }

  reset(): void {
    this.key = null;
    this.frames = 0;
    this.lastCorners = null;
  }

  update(input: StabilityInput): StabilityState {
    if (!input.colors || !input.corners) {
      this.reset();
      return { frames: 0, durationMs: 0, stable: false, jitterPx: null };
    }
    const key = input.colors.join('');
    let jitterPx: number | null = null;
    let moved = false;
    if (this.lastCorners) {
      jitterPx = input.corners.reduce((s, c, i) => s + Math.hypot(c[0] - this.lastCorners![i][0], c[1] - this.lastCorners![i][1]), 0) / 4;
      const [ax, ay] = centre(this.lastCorners);
      const [bx, by] = centre(input.corners);
      moved = Math.hypot(bx - ax, by - ay) > this.opts.maxShiftPitches * input.pitch;
    }
    if (key !== this.key || moved) {
      this.key = key;
      this.since = input.timestampMs;
      this.frames = 0;
    }
    this.frames++;
    this.lastCorners = input.corners;
    const durationMs = input.timestampMs - this.since;
    return {
      frames: this.frames,
      durationMs,
      stable: this.frames >= this.opts.minFrames && durationMs >= this.opts.minDurationMs,
      jitterPx,
    };
  }
}
