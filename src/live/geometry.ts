/**
 * Coordinate systems of the Live Cube, all right-handed.
 *
 *   Cube frame C   origin at the cube's centre; +X through the R face centre, +Y through U, +Z
 *                  through F (upstream rubik_solver's sticker axes, src/core/cube.ts). Unit: one
 *                  cubie pitch, so the faces lie at ±1.5. The 54 facelets keep upstream's
 *                  URFDLB, row-by-row order; this file only places them in space.
 *   Camera frame K OpenCV convention: +X right in the image, +Y down, +Z along the optical axis,
 *                  away from the camera. A pose (R, t) maps X_K = R·X_C + t (t in cube units).
 *   Image          pixels of the analysed frame, origin top-left: u = fx·X/Z + cx, v = fy·Y/Z + cy.
 *   Display W      Three.js: +X right, +Y up, +Z towards the viewer. W = D·K with D = diag(1, -1, -1),
 *                  so the displayed cube rotation is D·R (a proper rotation, det = +1) and, seen by
 *                  a viewer on the +Z axis, looks the way the webcam sees the physical cube.
 *
 * Whole-cube rotation only changes R. The logical state (which colour is on which facelet) is a
 * separate, unchanged input.
 */
import { type CubeState, FACES, type FaceName, FACE_FRAMES, STICKERS, rotateFace } from '../../upstream/rubik_solver/src/core/cube';
import { type Mat3, type Vec3, add, matMul, scale } from './math';

/** Half the cube's width in cube units. */
export const HALF = 1.5;

/** D = diag(1, -1, -1): camera frame K → display frame W. */
export const K_TO_W: Mat3 = [1, 0, 0, 0, -1, 0, 0, 0, -1];

/** Display rotation (W) for a camera-frame rotation R (cube → K). */
export const displayRotation = (rCam: Mat3): Mat3 => matMul(K_TO_W, rCam);

/** Centre of facelet `i` (0..53) on the cube's surface, in cube units. */
export function faceletPoint(i: number): Vec3 {
  const s = STICKERS[i];
  return add(s.pos as Vec3, scale(s.normal as Vec3, 0.5));
}

/** Outward normal of facelet `i`. */
export const faceletNormal = (i: number): Vec3 => [...STICKERS[i].normal] as Vec3;

export const faceIndex = (f: FaceName): number => FACES.indexOf(f);

/** Outward unit normal of a face. */
export const faceNormal = (f: FaceName): Vec3 => [...FACE_FRAMES[f].n] as Vec3;

/**
 * Observed 3 × 3 grid (row by row as seen in the image, `rotateFace(state[f], k)`) → facelet
 * indices 0..53. Position i of the observed grid shows facelet `map[i]`.
 */
export function observedFacelets(f: FaceName, k: number): number[] {
  const base = faceIndex(f) * 9;
  return rotateFace([0, 1, 2, 3, 4, 5, 6, 7, 8], k).map((j) => base + j);
}

/** The colours a camera would see on face `f` shown in rotation `k`. */
export const observedColors = (state: CubeState, f: FaceName, k: number) => rotateFace(state[f], k);
