/**
 * Synthetic camera images of a cube in a known pose, for ground-truth tests of pose estimation.
 * Independent of the estimator: a per-pixel inverse projection of each visible face (pinhole, no
 * distortion), 2 × 2 supersampling, Lambert shading, sensor noise and a textured background.
 */
import { type CubeState, FACES, FACE_FRAMES } from '../../../upstream/rubik_solver/src/core/cube';
import type { RGBAImage } from '../../../upstream/rubik_solver/src/vision/detect';
import { type Homography, applyH } from '../../../upstream/rubik_solver/src/vision/homography';
import { type Vec3, add, dot, matVec, normalize, scale } from '../math';
import type { Intrinsics, Pose } from '../pose';

export const PALETTE: Record<string, [number, number, number]> = {
  W: [235, 235, 230],
  Y: [240, 205, 20],
  G: [20, 160, 70],
  B: [20, 70, 190],
  R: [190, 20, 40],
  O: [250, 110, 20],
};

export interface SynthOptions {
  K: Intrinsics;
  pose: Pose;
  state: CubeState;
  /** No black gaps between stickers, only faint seams (default: stickered). */
  stickerless?: boolean;
  seed?: number;
  /** Sensor noise amplitude (default 6). */
  noise?: number;
}

function invert3(m: number[]): number[] | null {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return null;
  return [A / det, -(b * i - c * h) / det, (b * f - c * e) / det, B / det, (a * i - c * g) / det, -(a * f - c * d) / det, C / det, -(a * h - b * g) / det, (a * e - b * d) / det];
}

export function renderCube(o: SynthOptions): RGBAImage {
  const { K, pose, state } = o;
  const W = K.width;
  const H = K.height;
  const data = new Uint8ClampedArray(W * H * 4);
  let seed = o.seed ?? 1;
  const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const noise = o.noise ?? 6;
  const light = normalize([-0.3, -0.5, -1]);
  // visible faces with plane → pixel homographies and their inverses
  const faces: { inv: number[]; f: number; shade: number }[] = [];
  FACES.forEach((name, fi) => {
    const { n, a, b } = FACE_FRAMES[name];
    const nc = matVec(pose.R, n as Vec3);
    const centre = add(matVec(pose.R, scale(n as Vec3, 1.5)), pose.t);
    if (dot(nc, centre) >= 0) return; // facing away
    const col = (v: Vec3): Vec3 => v;
    const ra = matVec(pose.R, col(a as Vec3));
    const rb = matVec(pose.R, col(b as Vec3));
    const M = [ra[0], rb[0], centre[0], ra[1], rb[1], centre[1], ra[2], rb[2], centre[2]];
    const Kp = [K.fx, 0, K.cx, 0, K.fy, K.cy, 0, 0, 1];
    const Hm: number[] = [];
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) Hm.push(Kp[r * 3] * M[c] + Kp[r * 3 + 1] * M[3 + c] + Kp[r * 3 + 2] * M[6 + c]);
    const inv = invert3(Hm);
    if (inv) faces.push({ inv, f: fi, shade: 0.55 + 0.45 * Math.max(0, dot(nc, light)) });
  });
  const sample = (x: number, y: number): [number, number, number] => {
    for (const face of faces) {
      const [u, v] = applyH(face.inv as Homography, [x, y]);
      if (u < -1.5 || u > 1.5 || v < -1.5 || v > 1.5) continue;
      const C = Math.min(2, Math.floor(u + 1.5));
      const R = Math.min(2, Math.floor(v + 1.5));
      const fu = u + 1.5 - C;
      const fv = v + 1.5 - R;
      const color = PALETTE[state[FACES[face.f]][R * 3 + C]];
      let k = face.shade;
      if (o.stickerless) {
        if (fu < 0.02 || fu > 0.98 || fv < 0.02 || fv > 0.98) k *= 0.55;
      } else if (fu < 0.06 || fu > 0.94 || fv < 0.06 || fv > 0.94) return [18 * face.shade, 18 * face.shade, 20 * face.shade];
      return [color[0] * k, color[1] * k, color[2] * k];
    }
    // background: a warm grey desk with a soft gradient and a coarse texture
    const tex = 10 * Math.sin(x * 0.05) * Math.cos(y * 0.07);
    return [118 + tex + (y / H) * 20, 112 + tex + (y / H) * 16, 104 + tex];
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (const [dx, dy] of [
        [0.25, 0.25],
        [0.75, 0.25],
        [0.25, 0.75],
        [0.75, 0.75],
      ]) {
        const c = sample(x + dx, y + dy);
        r += c[0];
        g += c[1];
        b += c[2];
      }
      const n = (rand() - 0.5) * noise;
      const i = (y * W + x) * 4;
      data[i] = r / 4 + n;
      data[i + 1] = g / 4 + n;
      data[i + 2] = b / 4 + n;
      data[i + 3] = 255;
    }
  }
  return { width: W, height: H, data };
}
