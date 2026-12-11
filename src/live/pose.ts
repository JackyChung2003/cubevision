/**
 * Camera-relative pose of the cube from 2D–3D correspondences, with a pinhole camera.
 *
 *   planarCandidates   a homography of one face (plane → pixels) gives the face's pose. With a
 *                      single plane under near-orthographic viewing there are two poses that
 *                      project almost the same: the true one and its "flip" (the face's normal
 *                      mirrored about the line of sight). Both are returned, refined, with their
 *                      reprojection error, so the caller can choose with more evidence.
 *   refinePose         Gauss-Newton / Levenberg-Marquardt over all correspondences (one face or
 *                      several), Huber-weighted against single bad points.
 *
 * Units: cube units (one cubie pitch) for 3D, pixels of the analysed frame for 2D.
 */
import { type Homography, solveLinear } from '../../upstream/rubik_solver/src/vision/homography';
import { type Mat3, type Vec3, axisAngle, cross, fromColumns, matMul, matVec, norm, normalize, orthonormalize, rodrigues, scale, sub, transpose } from './math';

export type Point = [number, number];

export interface Intrinsics {
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  /** Horizontal field of view the focal length came from (degrees). */
  fovDeg: number;
  width: number;
  height: number;
}

/**
 * Pinhole intrinsics from a horizontal field of view, principal point at the image centre and
 * square pixels, no distortion. An approximation unless the FOV was measured for this camera.
 */
export function intrinsicsFromFov(width: number, height: number, fovDeg: number): Intrinsics {
  const f = width / 2 / Math.tan((fovDeg * Math.PI) / 360);
  return { fx: f, fy: f, cx: width / 2, cy: height / 2, fovDeg, width, height };
}

export interface Pose {
  /** Cube (or plane) → camera rotation. */
  R: Mat3;
  /** Translation in cube units: X_cam = R·X + t. */
  t: Vec3;
}

export function project(K: Intrinsics, pose: Pose, X: Vec3): Point | null {
  const p = matVec(pose.R, X);
  const z = p[2] + pose.t[2];
  if (z <= 1e-6) return null;
  return [(K.fx * (p[0] + pose.t[0])) / z + K.cx, (K.fy * (p[1] + pose.t[1])) / z + K.cy];
}

/** Root-mean-square reprojection error in pixels (Infinity if a point is behind the camera). */
export function reprojectionRms(K: Intrinsics, pose: Pose, X: Vec3[], x: Point[]): number {
  let s = 0;
  for (let i = 0; i < X.length; i++) {
    const p = project(K, pose, X[i]);
    if (!p) return Infinity;
    s += (p[0] - x[i][0]) ** 2 + (p[1] - x[i][1]) ** 2;
  }
  return Math.sqrt(s / Math.max(1, X.length));
}

export interface Refined extends Pose {
  rms: number;
  iterations: number;
}

/** Refine a pose to minimise reprojection error (Levenberg-Marquardt, Huber weights). */
export function refinePose(K: Intrinsics, start: Pose, X: Vec3[], x: Point[], maxIter = 15, huberPx = 3): Refined {
  let R = start.R;
  let t: Vec3 = [...start.t];
  let lambda = 1e-3;
  const residuals = (Rm: Mat3, tv: Vec3): number[] | null => {
    const out: number[] = [];
    for (let i = 0; i < X.length; i++) {
      const p = project(K, { R: Rm, t: tv }, X[i]);
      if (!p) return null;
      out.push(p[0] - x[i][0], p[1] - x[i][1]);
    }
    return out;
  };
  const cost = (r: number[]) => {
    let c = 0;
    for (let i = 0; i < r.length; i += 2) {
      const e = Math.hypot(r[i], r[i + 1]);
      c += e <= huberPx ? e * e : 2 * huberPx * e - huberPx * huberPx;
    }
    return c;
  };
  let r = residuals(R, t);
  if (!r) return { R, t, rms: Infinity, iterations: 0 };
  let c = cost(r);
  let it = 0;
  for (; it < maxIter; it++) {
    // numeric Jacobian: 6 parameters (small rotation applied on the left, translation)
    const J: number[][] = [];
    const eps = 1e-6;
    const tScale = Math.max(1e-3, norm(t)) * 1e-6;
    for (let k = 0; k < 6; k++) {
      const d: Vec3 = [0, 0, 0];
      let Rk = R;
      let tk: Vec3 = t;
      if (k < 3) {
        d[k] = eps;
        Rk = matMul(rodrigues(d), R);
      } else {
        tk = [...t] as Vec3;
        tk[k - 3] += tScale;
      }
      const rk = residuals(Rk, tk);
      if (!rk) return { R, t, rms: Math.sqrt(sumSq(r) / X.length), iterations: it };
      J.push(rk.map((v, i) => (v - r![i]) / (k < 3 ? eps : tScale)));
    }
    // Huber weights per point
    const w: number[] = [];
    for (let i = 0; i < r.length; i += 2) {
      const e = Math.hypot(r[i], r[i + 1]);
      const wi = e <= huberPx ? 1 : huberPx / e;
      w.push(wi, wi);
    }
    const A: number[][] = Array.from({ length: 6 }, () => new Array(6).fill(0));
    const g = new Array(6).fill(0);
    for (let a = 0; a < 6; a++) {
      for (let b = a; b < 6; b++) {
        let s = 0;
        for (let i = 0; i < r.length; i++) s += J[a][i] * w[i] * J[b][i];
        A[a][b] = A[b][a] = s;
      }
      let s = 0;
      for (let i = 0; i < r.length; i++) s += J[a][i] * w[i] * r[i];
      g[a] = -s;
    }
    let improved = false;
    for (let tries = 0; tries < 6 && !improved; tries++) {
      const Ad = A.map((row, i) => row.map((v, j) => (i === j ? v * (1 + lambda) + 1e-12 : v)));
      const step = solveLinear(Ad, g);
      if (!step) break;
      const R2 = orthonormalize(matMul(rodrigues([step[0], step[1], step[2]]), R));
      const t2: Vec3 = [t[0] + step[3], t[1] + step[4], t[2] + step[5]];
      const r2 = residuals(R2, t2);
      const c2 = r2 ? cost(r2) : Infinity;
      if (r2 && c2 < c) {
        R = R2;
        t = t2;
        r = r2;
        const gain = c - c2;
        c = c2;
        lambda = Math.max(1e-7, lambda / 3);
        improved = true;
        if (gain < 1e-9) return { R, t, rms: Math.sqrt(sumSq(r) / X.length), iterations: it + 1 };
      } else lambda *= 10;
    }
    if (!improved) break;
  }
  return { R, t, rms: Math.sqrt(sumSq(r) / X.length), iterations: it };
}

const sumSq = (r: number[]) => r.reduce((s, v) => s + v * v, 0);

/**
 * The two poses of a plane given its homography (plane coords (x, y, 0) → pixels): the direct
 * decomposition and its flip. Not refined.
 */
export function planarCandidates(K: Intrinsics, H: Homography): Pose[] {
  const Kinv: Mat3 = [1 / K.fx, 0, -K.cx / K.fx, 0, 1 / K.fy, -K.cy / K.fy, 0, 0, 1];
  const Hn = matMul(Kinv, H as Mat3);
  const h1: Vec3 = [Hn[0], Hn[3], Hn[6]];
  const h2: Vec3 = [Hn[1], Hn[4], Hn[7]];
  const h3: Vec3 = [Hn[2], Hn[5], Hn[8]];
  let lambda = 2 / (norm(h1) + norm(h2));
  if (h3[2] * lambda < 0) lambda = -lambda;
  const r1 = scale(h1, lambda);
  const r2 = scale(h2, lambda);
  const R = orthonormalize(fromColumns(r1, r2, cross(r1, r2)));
  const t = scale(h3, lambda);
  // The flip: rotate 180° about the line of sight after turning the plane 180° about its normal.
  const v = normalize(t);
  const flip = matMul(matMul(axisAngle(v, Math.PI), R), [-1, 0, 0, 0, -1, 0, 0, 0, 1]);
  return [
    { R, t },
    { R: orthonormalize(flip), t: [...t] as Vec3 },
  ];
}

/**
 * A plane pose → the cube pose, for a face whose plane coordinates are p = Fᵀ(X − c0):
 * `centre` c0 of the face and `F` = [a, b, a×b] (columns = the plane's x, y, z axes in cube
 * coordinates).
 */
export function planeToCube(plane: Pose, F: Mat3, centre: Vec3): Pose {
  const R = matMul(plane.R, transpose(F));
  return { R, t: sub(plane.t, matVec(R, centre)) };
}
