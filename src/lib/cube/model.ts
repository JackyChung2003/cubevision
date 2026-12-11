/**
 * Domain concepts that later tasks build on. They are deliberately separate types so that a camera
 * observation can never be mistaken for logical cube state. Only `StickerColor` and the face
 * observation types in `lib/vision` are produced by code today; the rest describe planned data.
 */
import type { StickerColor } from './colors';

export type FaceName = 'U' | 'R' | 'F' | 'D' | 'L' | 'B';

/** Planned: logical cube state, 54 facelets in U R F D L B order, 9 per face row by row. */
export interface LogicalCubeState {
  facelets: StickerColor[];
}

/** Planned: which physical face currently points at the camera / up (24 discrete orientations). */
export interface DiscreteOrientation {
  front: FaceName;
  up: FaceName;
}

/** Planned: continuous physical pose estimated from camera observations. */
export interface PhysicalPose {
  timestampMs: number;
  /** Unit quaternion [w, x, y, z] from cube frame to camera frame. */
  rotation: [number, number, number, number];
  /** Fit residual of the estimate; lower is better. */
  residual: number;
}

/** Planned: a recognised face turn with the evidence window that produced it. */
export interface MoveEvent {
  move: string;
  startMs: number;
  endMs: number;
  /** Uncertain moves must never be applied to logical cube state. */
  certain: boolean;
}
