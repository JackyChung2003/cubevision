/**
 * One frame → whole-cube pose, given the face upstream's detector found and the known 54-sticker
 * state. Pure TypeScript (worker or Node tests).
 *
 *   1. Geometry: refine the face's perspective from measured sticker centroids (refine.ts).
 *   2. Identity: which face of the known cube this is, in which of 4 rotations. The centre colour
 *      names the face; the 8 others choose the rotation. A face whose pattern fits several
 *      rotations (a solved side) keeps them all as candidates.
 *   3. Pose candidates: for each identity, the face homography gives two poses (planar flip);
 *      each is refined on the 9 correspondences.
 *   4. Evidence: each candidate predicts where the other visible faces' stickers are. Sampling the
 *      image there and comparing with the known colours tells the right candidate from the flip
 *      and from wrong rotations. Agreeing stickers are then measured and added to a joint fit.
 *   5. Quality: constrained (unique, with independent evidence), estimated (chosen by continuity
 *      with the previous pose only) or ambiguous (not decided: the caller keeps its last pose).
 */
import { type Color, type CubeState, FACES, type FaceName, FACE_FRAMES } from '../../upstream/rubik_solver/src/core/cube';
import { type RGB, classifySticker, rgbToLab } from '../../upstream/rubik_solver/src/vision/color';
import type { FaceReading, RGBAImage } from '../../upstream/rubik_solver/src/vision/detect';
import { type Homography, fitHomography } from '../../upstream/rubik_solver/src/vision/homography';
import { HALF, faceIndex, faceletPoint, observedColors, observedFacelets } from './geometry';
import { type Mat3, type Vec3, add, cross, dot, fromColumns, matMul, matVec, normalize, rotationAngleDeg, scale, sub } from './math';
import { type Intrinsics, type Point, type Pose, planarCandidates, planeToCube, project, refinePose } from './pose';
import { cellCentroid, refineFace } from './refine';

export type PoseQuality = 'constrained' | 'estimated' | 'ambiguous';

export interface FaceIdentity {
  face: FaceName;
  /** Quarter turns (clockwise, as seen) between the stored face and the camera's view of it. */
  k: number;
  /** Observed stickers whose colour matches the known cube (of 9). */
  matches: number;
}

export interface CandidateScore {
  identity: FaceIdentity;
  flip: boolean;
  pose: Pose;
  rms: number;
  /** Stickers of other faces predicted visible whose sampled colour matches / does not. */
  adjacentMatch: number;
  adjacentMismatch: number;
  score: number;
}

export interface PoseEstimate {
  quality: PoseQuality;
  pose: Pose | null;
  /** Reprojection error of the final fit, pixels. */
  rms: number;
  identity: FaceIdentity | null;
  /** Why the quality is what it is. */
  evidence: string[];
  /** Faces whose stickers took part in the final fit. */
  facesUsed: FaceName[];
  correspondences: number;
  /** Best pattern match of the observed face against any face of the known cube (of 9). */
  patternMatches: number;
  /** The observed face fits no rotation of the face its centre names: the cube was probably turned. */
  stateMismatch: boolean;
  candidates: number;
  /** Measured sticker centroids of the detected face (for the overlay). */
  centroids: (Point | null)[];
  /** Refined outline of the detected face. */
  outline: Point[] | null;
}

const GRID: Point[] = [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => [c, r] as Point));
const MIN_PATTERN = 7;

/** All (face, rotation) pairs that fit the observed colours, best first. */
export function identifyFace(colors: Color[], state: CubeState): FaceIdentity[] {
  const all: FaceIdentity[] = [];
  for (const f of FACES) {
    if (state[f][4] !== colors[4]) continue;
    for (let k = 0; k < 4; k++) {
      const exp = observedColors(state, f, k);
      all.push({ face: f, k, matches: exp.filter((c, i) => c === colors[i]).length });
    }
  }
  all.sort((a, b) => b.matches - a.matches);
  return all;
}

function sampleRgb(img: RGBAImage, p: Point, r: number): RGB | null {
  const { width: W, height: H, data } = img;
  const x0 = Math.round(p[0] - r);
  const y0 = Math.round(p[1] - r);
  const x1 = Math.round(p[0] + r);
  const y1 = Math.round(p[1] + r);
  if (x0 < 0 || y0 < 0 || x1 >= W || y1 >= H) return null;
  let n = 0;
  const s = [0, 0, 0];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const i = (y * W + x) * 4;
      s[0] += data[i];
      s[1] += data[i + 1];
      s[2] += data[i + 2];
      n++;
    }
  }
  return [s[0] / n, s[1] / n, s[2] / n];
}

interface Visible {
  face: FaceName;
  facelets: number[];
  points: Point[];
  /** Cosine between the face normal and the direction to the camera. */
  facing: number;
  pitchPx: number;
}

/** Faces of the cube that a pose shows to the camera, with their projected sticker centres. */
function visibleFaces(K: Intrinsics, pose: Pose, minFacing: number): Visible[] {
  const out: Visible[] = [];
  for (const f of FACES) {
    const n = FACE_FRAMES[f].n as Vec3;
    const centre = add(matVec(pose.R, scale(n, HALF)), pose.t);
    const facing = -dot(matVec(pose.R, n), normalize(centre));
    if (facing < minFacing) continue;
    const base = faceIndex(f) * 9;
    const facelets = GRID.map((_, i) => base + i);
    const points = facelets.map((i) => project(K, pose, faceletPoint(i)));
    if (points.some((p) => !p)) continue;
    const pts = points as Point[];
    const pitchPx = Math.hypot(pts[4][0] - pts[5][0], pts[4][1] - pts[5][1]);
    out.push({ face: f, facelets, points: pts, facing, pitchPx });
  }
  return out;
}

/** Compare the known colours of other faces with the image where the pose puts them. */
function adjacentEvidence(img: RGBAImage, K: Intrinsics, pose: Pose, state: CubeState, exclude: FaceName) {
  let match = 0;
  let mismatch = 0;
  const confirmed: { face: FaceName; facelet: number; rgb: RGB }[] = [];
  for (const v of visibleFaces(K, pose, 0.2)) {
    if (v.face === exclude) continue;
    v.facelets.forEach((fi, i) => {
      const rgb = sampleRgb(img, v.points[i], Math.max(1, v.pitchPx * 0.12 * v.facing));
      if (!rgb) return;
      const cls = classifySticker(rgbToLab(rgb), undefined, rgb);
      if (cls.margin < 4) return;
      const expected = state[v.face][fi % 9];
      if (cls.color === expected) {
        match++;
        confirmed.push({ face: v.face, facelet: fi, rgb });
      } else mismatch++;
    });
  }
  return { match, mismatch, confirmed };
}

export interface EstimateOptions {
  /** The current pose (camera frame) of the tracker, for continuity. */
  previous?: Mat3 | null;
}

/** Estimate the cube's pose from one detected face. */
export function estimatePose(img: RGBAImage, reading: FaceReading, state: CubeState, K: Intrinsics, opts: EstimateOptions = {}): PoseEstimate {
  const empty = (why: string, extra: Partial<PoseEstimate> = {}): PoseEstimate => ({
    quality: 'ambiguous',
    pose: null,
    rms: Infinity,
    identity: null,
    evidence: [why],
    facesUsed: [],
    correspondences: 0,
    patternMatches: 0,
    stateMismatch: false,
    candidates: 0,
    centroids: [],
    outline: null,
    ...extra,
  });
  const ids = identifyFace(reading.colors, state);
  const patternMatches = ids[0]?.matches ?? 0;
  if (!ids.length) return empty('no face of the loaded cube has this centre colour', { stateMismatch: true });
  const stateMismatch = patternMatches < MIN_PATTERN;
  const refined = refineFace(
    img,
    reading.homography,
    reading.stickers.map((s) => s.rgb),
  );
  if (!refined) return empty('sticker geometry could not be measured', { patternMatches, stateMismatch });
  const outline = ([
    [-0.5, -0.5],
    [2.5, -0.5],
    [2.5, 2.5],
    [-0.5, 2.5],
  ] as Point[]).map((p) => applyHPoint(refined.H, p));
  const base = { patternMatches, stateMismatch, centroids: refined.centroids, outline };
  // identities to try: the best pattern score and anything tied with it (e.g. a solved side)
  const tried = ids.filter((c) => c.matches >= Math.max(ids[0].matches - (stateMismatch ? 0 : 1), stateMismatch ? 0 : MIN_PATTERN - 1));
  // plane coords (x, y) = (col - 1, row - 1): shift the grid homography
  const Hp = mul3(refined.H as Mat3, [1, 0, 1, 0, 1, 1, 0, 0, 1]);
  const scored: CandidateScore[] = [];
  for (const identity of tried) {
    const facelets = observedFacelets(identity.face, identity.k);
    const X = facelets.map(faceletPoint);
    const centre = X[4];
    const a = sub(X[5], X[4]);
    const b = sub(X[7], X[4]);
    const F = fromColumns(a, b, cross(a, b));
    const pts: Vec3[] = [];
    const img2: Point[] = [];
    refined.centroids.forEach((p, i) => {
      if (p) {
        pts.push(X[i]);
        img2.push(p);
      }
    });
    planarCandidates(K, Hp).forEach((plane, flipIdx) => {
      const start = planeToCube(plane, F, centre);
      const fit = refinePose(K, start, pts, img2);
      if (!Number.isFinite(fit.rms) || fit.t[2] <= 0) return;
      // the detected face must face the camera
      const n = FACE_FRAMES[identity.face].n as Vec3;
      const c = add(matVec(fit.R, scale(n, HALF)), fit.t);
      if (dot(matVec(fit.R, n), c) >= 0) return;
      const adj = adjacentEvidence(img, K, fit, state, identity.face);
      scored.push({
        identity,
        flip: flipIdx === 1,
        pose: { R: fit.R, t: fit.t },
        rms: fit.rms,
        adjacentMatch: adj.match,
        adjacentMismatch: adj.mismatch,
        score: 0,
      });
    });
  }
  if (!scored.length) return empty('no pose fits the measured stickers', base);
  const pitch = Math.hypot(outline[1][0] - outline[0][0], outline[1][1] - outline[0][1]) / 3;
  const rmsLimit = Math.max(1.5, 0.08 * pitch);
  for (const s of scored) s.score = 2 * s.identity.matches + s.adjacentMatch - 1.5 * s.adjacentMismatch - 3 * Math.max(0, s.rms / rmsLimit - 1);
  scored.sort((x, y) => y.score - x.score);
  const best = scored[0];
  // the strongest rival that is a genuinely different orientation
  const rival = scored.slice(1).find((s) => rotationAngleDeg(s.pose.R, best.pose.R) > 10) ?? null;

  // joint fit with the other faces' stickers that the best candidate confirmed
  const facelets = observedFacelets(best.identity.face, best.identity.k);
  const X: Vec3[] = [];
  const x: Point[] = [];
  refined.centroids.forEach((p, i) => {
    if (p) {
      X.push(faceletPoint(facelets[i]));
      x.push(p);
    }
  });
  const facesUsed: FaceName[] = [best.identity.face];
  const adj = adjacentEvidence(img, K, best.pose, state, best.identity.face);
  const byFace = new Map<FaceName, { facelet: number; rgb: RGB }[]>();
  for (const c of adj.confirmed) byFace.set(c.face, [...(byFace.get(c.face) ?? []), c]);
  for (const [face, list] of byFace) {
    if (list.length < 4) continue;
    const Hf = faceGridHomography(K, best.pose, face);
    if (!Hf) continue;
    let added = 0;
    for (const { facelet, rgb } of list) {
      const j = facelet % 9;
      const p = cellCentroid(img, Hf, j % 3, Math.floor(j / 3), rgb, 1);
      if (!p) continue;
      X.push(faceletPoint(facelet));
      x.push(p);
      added++;
    }
    if (added >= 3) facesUsed.push(face);
  }
  const joint = refinePose(K, best.pose, X, x);
  const pose: Pose = Number.isFinite(joint.rms) && joint.rms <= best.rms * 3 + 1 ? { R: joint.R, t: joint.t } : best.pose;
  const rms = Number.isFinite(joint.rms) ? joint.rms : best.rms;

  // quality
  const evidence: string[] = [];
  const margin = rival ? best.score - rival.score : Infinity;
  if (facesUsed.length >= 2) evidence.push(`${facesUsed.length} faces measured`);
  if (rival && best.adjacentMatch - best.adjacentMismatch >= rival.adjacentMatch - rival.adjacentMismatch + 3) evidence.push('neighbouring stickers agree');
  if (rival && rival.rms > 2 * best.rms + 0.5) evidence.push('the flip fits worse');
  if (!rival) evidence.push('no other orientation fits');
  let quality: PoseQuality;
  const fits = rms <= rmsLimit * 1.5 && !stateMismatch;
  // evidence that contradicts itself: the colours favour this pose but its geometry fits far worse
  // than a rival's
  const conflict = !!rival && best.rms > 2.5 * rival.rms + 0.5;
  if (conflict) evidence.push(`its fit (${best.rms.toFixed(1)} px) is much worse than another orientation's (${rival!.rms.toFixed(1)} px)`);
  if (fits && !conflict && evidence.length && margin >= 3) quality = 'constrained';
  else if (opts.previous && fits && !conflict && rotationAngleDeg(opts.previous, pose.R) < 25 && (!rival || rotationAngleDeg(opts.previous, rival.pose.R) > rotationAngleDeg(opts.previous, pose.R))) {
    quality = 'estimated';
    evidence.push('chosen by continuity with the previous pose');
  } else {
    quality = 'ambiguous';
    if (!fits) evidence.push(stateMismatch ? 'the face does not match the loaded cube' : `reprojection error ${rms.toFixed(1)} px is too large`);
    else evidence.push('two orientations fit about equally well');
  }
  return {
    quality,
    pose,
    rms,
    identity: best.identity,
    evidence,
    facesUsed,
    correspondences: X.length,
    patternMatches,
    stateMismatch,
    candidates: scored.length,
    centroids: refined.centroids,
    outline,
  };
}

/**
 * Follow the cube from a recent pose without the face detector (which wants a face looking at
 * the camera): project every sticker the prior pose shows, keep those whose colour in the image is
 * the known one, measure them and refit. Lets tracking continue through large tilts where no
 * face is square-on. Null when too few stickers confirm the prior.
 */
export function trackPose(img: RGBAImage, state: CubeState, K: Intrinsics, prior: Pose, rounds = 3): PoseEstimate | null {
  let pose = prior;
  let X: Vec3[] = [];
  let x: Point[] = [];
  let facesUsed: FaceName[] = [];
  let match = 0;
  let mismatch = 0;
  let rms = Infinity;
  for (let round = 0; round < rounds; round++) {
    X = [];
    x = [];
    facesUsed = [];
    match = 0;
    mismatch = 0;
    for (const v of visibleFaces(K, pose, 0.15)) {
      const Hf = faceGridHomography(K, pose, v.face);
      if (!Hf) continue;
      let added = 0;
      const colors = state[v.face];
      v.facelets.forEach((fi, i) => {
        const rgb = sampleRgb(img, v.points[i], Math.max(1, v.pitchPx * 0.12 * v.facing));
        if (!rgb) return;
        const cls = classifySticker(rgbToLab(rgb), undefined, rgb);
        if (cls.margin < 4) return;
        if (cls.color !== colors[i]) {
          mismatch++;
          return;
        }
        match++;
        // a sticker whose neighbours on this face have other colours may be looked for a little
        // beyond its predicted cell, so a slightly wrong prior does not clip it
        const c = i % 3;
        const r = Math.floor(i / 3);
        const sameNeighbour = [
          [c - 1, r],
          [c + 1, r],
          [c, r - 1],
          [c, r + 1],
        ].some(([nc, nr]) => nc >= 0 && nc <= 2 && nr >= 0 && nr <= 2 && colors[nr * 3 + nc] === colors[i]);
        const p = cellCentroid(img, Hf, c, r, rgb, sameNeighbour ? 1 : 1.3);
        if (!p) return;
        X.push(faceletPoint(fi));
        x.push(p);
        added++;
      });
      if (added >= 3) facesUsed.push(v.face);
    }
    if (X.length < 8 || mismatch > 0.25 * (match + mismatch)) return null;
    const fit = refinePose(K, pose, X, x);
    if (!Number.isFinite(fit.rms)) return null;
    pose = { R: fit.R, t: fit.t };
    rms = fit.rms;
  }
  const fit = { ...pose, rms };
  const pitchPx = Math.max(...visibleFaces(K, fit, 0.15).map((v) => v.pitchPx), 1);
  const rmsLimit = Math.max(1.5, 0.08 * pitchPx);
  if (fit.rms > rmsLimit * 1.5) return null;
  const evidence = [`followed from the previous pose: ${X.length} stickers on ${facesUsed.length} face(s)`];
  const quality: PoseQuality = facesUsed.length >= 2 && X.length >= 12 ? 'constrained' : 'estimated';
  return {
    quality,
    pose: { R: fit.R, t: fit.t },
    rms: fit.rms,
    identity: null,
    evidence,
    facesUsed,
    correspondences: X.length,
    patternMatches: 0,
    stateMismatch: false,
    candidates: 1,
    centroids: x,
    outline: null,
  };
}

function applyHPoint(H: Homography, [x, y]: Point): Point {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

function mul3(a: Mat3, b: Mat3): Homography {
  return matMul(a, b) as unknown as Homography;
}

/** Grid (col, row) → pixel homography of a face of the cube in a given pose. */
function faceGridHomography(K: Intrinsics, pose: Pose, face: FaceName): Homography | null {
  const base = faceIndex(face) * 9;
  const src: Point[] = [];
  const dst: Point[] = [];
  for (const [c, r] of GRID) {
    const p = project(K, pose, faceletPoint(base + r * 3 + c));
    if (!p) return null;
    src.push([c, r]);
    dst.push(p);
  }
  return fitHomography(src, dst);
}
