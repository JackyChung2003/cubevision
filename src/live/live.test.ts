/**
 * Live Cube: geometry conventions, renderer state, pose estimation against independently generated
 * ground truth (synthetic camera images, testing/synth.ts), filtering, loss and recovery.
 * Synthetic accuracy is not real-camera accuracy; see docs/LIVE_TRACKING.md.
 */
import { describe, expect, it } from 'vitest';
import { type CubeState, FACES, applyMoves, applyMovesToArray, solvedState } from '../../upstream/rubik_solver/src/core/cube';
import { detectFace } from '../../upstream/rubik_solver/src/vision/detect';
import { fitHomography } from '../../upstream/rubik_solver/src/vision/homography';
import { estimatePose, identifyFace } from './estimate';
import { K_TO_W, displayRotation, faceletNormal, faceletPoint, observedColors } from './geometry';
import { type Mat3, type Quat, axisAngle, det, matMul, matToQuat, matVec, quatAngleDeg, quatMul, quatSlerp, quatToMat, rotationAngleDeg } from './math';
import { type Pose, intrinsicsFromFov, planarCandidates, project, refinePose, reprojectionRms } from './pose';
import { CubeModel } from './renderer';
import { poseOf } from './testing/poses';
import { renderCube } from './testing/synth';
import { LiveTracker, PoseFilter } from './tracker';

const K = intrinsicsFromFov(480, 360, 60);
const SCRAMBLE = "R U R' U' F2 D L2 B' U2 R";
const scrambled: CubeState = applyMoves(solvedState(), SCRAMBLE);
const close = (a: number[], b: number[], eps = 1e-9) => a.every((v, i) => Math.abs(v - b[i]) < eps);

describe('facelet geometry (cube frame: +X = R, +Y = U, +Z = F; faces at ±1.5)', () => {
  it('places facelets as in the Kociemba layout, written out independently', () => {
    // U seen from above with B at the top; D from below with F at the top; sides with U on top.
    const spec: Record<string, [number, number, number]> = {
      U0: [-1, 1.5, -1],
      U2: [1, 1.5, -1],
      U8: [1, 1.5, 1],
      R0: [1.5, 1, 1],
      R2: [1.5, 1, -1],
      F0: [-1, 1, 1.5],
      F8: [1, -1, 1.5],
      D0: [-1, -1.5, 1],
      D8: [1, -1.5, -1],
      L0: [-1.5, 1, -1],
      L2: [-1.5, 1, 1],
      B0: [1, 1, -1.5],
      B2: [-1, 1, -1.5],
    };
    for (const [name, p] of Object.entries(spec)) {
      const i = FACES.indexOf(name[0] as never) * 9 + Number(name[1]);
      expect(faceletPoint(i), name).toEqual(p);
    }
  });

  it('agrees with upstream’s move engine: each face turn is a −90° rotation about that face’s normal', () => {
    for (const f of FACES) {
      const n = faceletNormal(FACES.indexOf(f) * 9 + 4);
      const turn = axisAngle(n, -Math.PI / 2);
      for (const suffix of ['', "'", '2']) {
        const R = suffix === '' ? turn : suffix === "'" ? axisAngle(n, Math.PI / 2) : matMul(turn, turn);
        const after = applyMovesToArray(
          Array.from({ length: 54 }, (_, i) => i),
          f + suffix,
        );
        for (let j = 0; j < 54; j++) {
          const i = after[j];
          if (i === j) continue;
          // sticker i moved to facelet j: its point and normal turned with the layer
          expect(close(matVec(R, faceletPoint(i)), faceletPoint(j), 1e-9), `${f}${suffix}: ${i} → ${j}`).toBe(true);
          expect(close(matVec(R, faceletNormal(i)), faceletNormal(j), 1e-9)).toBe(true);
        }
      }
    }
  });

  it('observed rotations: k quarter turns of a face read row by row as upstream rotates it', () => {
    const ids = identifyFace(observedColors(scrambled, 'F', 3), scrambled);
    expect(ids[0]).toMatchObject({ face: 'F', k: 3, matches: 9 });
  });
});

describe('rotations and quaternions', () => {
  it('round-trips matrices and quaternions and composes like matrices', () => {
    for (const [ax, an] of [
      [[1, 2, 3], 0.3],
      [[0, 1, 0], 3.1],
      [[-1, 0.2, 0.5], 1.7],
      [[0, 0, 1], -2.5],
    ] as [[number, number, number], number][]) {
      const R = axisAngle(ax, an);
      expect(close(quatToMat(matToQuat(R)), R, 1e-9)).toBe(true);
      const S = axisAngle([0.3, -1, 0.4], 0.9);
      expect(close(quatToMat(quatMul(matToQuat(R), matToQuat(S))), matMul(R, S), 1e-9)).toBe(true);
    }
  });

  it('slerps along the shorter arc', () => {
    const a = matToQuat(axisAngle([0, 1, 0], 0));
    const b = matToQuat(axisAngle([0, 1, 0], 1));
    expect(quatAngleDeg(a, quatSlerp(a, b, 0.5))).toBeCloseTo((0.5 * 180) / Math.PI, 6);
    const negB: Quat = [-b[0], -b[1], -b[2], -b[3]];
    expect(quatAngleDeg(quatSlerp(a, negB, 0.5), quatSlerp(a, b, 0.5))).toBeLessThan(1e-6);
  });

  it('display frame: D·R is a proper rotation and a cube facing the camera shows F towards the viewer, U up', () => {
    const W = displayRotation(poseOf(0, 0, 0).R);
    expect(det(K_TO_W)).toBe(1);
    expect(close(matVec(W, [0, 0, 1]), [0, 0, 1])).toBe(true); // F → towards the viewer (+Z in Three.js)
    expect(close(matVec(W, [0, 1, 0]), [0, 1, 0])).toBe(true); // U → up
  });
});

describe('renderer scene (Three.js, no WebGL)', () => {
  it('shows exactly the loaded state, and a whole-cube rotation leaves it unchanged', () => {
    const model = new CubeModel();
    model.setState(scrambled);
    const before = model.stickerInfo();
    for (const s of before) {
      expect(s.color).toBe(scrambled[FACES[Math.floor(s.facelet / 9)]][s.facelet % 9]);
      // each sticker sits on its facelet: same direction from the centre, on the right face
      expect(close(s.normal, faceletNormal(s.facelet), 1e-6)).toBe(true);
      const p = faceletPoint(s.facelet);
      const n = faceletNormal(s.facelet);
      // the sticker sits on its cubie's surface (cubie 0.94 wide), just inside the facelet point
      expect(Math.hypot(...p.map((v, k) => s.position[k] - (v - n[k] * 0.028)))).toBeLessThan(1e-6);
    }
    const R = axisAngle([1, 1, 0], 1.1);
    model.setOrientation(matToQuat(R));
    const after = model.stickerInfo();
    after.forEach((s, i) => {
      expect(s.color).toBe(before[i].color);
      expect(close(s.normal, matVec(R, faceletNormal(s.facelet)), 1e-6)).toBe(true);
    });
    model.setState(null);
    expect(model.stickerInfo().every((s) => s.color === 'unknown')).toBe(true);
    model.dispose();
  });
});

describe('planar pose', () => {
  it('a face homography gives the true pose and its flip; both reproject the face almost equally', () => {
    const truth = poseOf(25, -15, 10);
    const pts = [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => [c - 1, r - 1] as [number, number]));
    // F face plane: x = cube +X, y = cube −Y (rows go down), plane z into the cube
    const F: Mat3 = [1, 0, 0, 0, -1, 0, 0, 0, -1];
    const planeTruth: Pose = { R: matMul(truth.R, F), t: matVec(truth.R, [0, 0, 1.5]).map((v, i) => v + truth.t[i]) as [number, number, number] };
    const img = pts.map((p) => project(K, planeTruth, [p[0], p[1], 0])!);
    const Hp = fitHomography(pts, img)!;
    const [a, b] = planarCandidates(K, Hp);
    const X = pts.map((p) => [p[0], p[1], 0] as [number, number, number]);
    const ra = refinePose(K, a, X, img);
    const rb = refinePose(K, b, X, img);
    const best = ra.rms < rb.rms ? ra : rb;
    expect(rotationAngleDeg(best.R, planeTruth.R)).toBeLessThan(0.01);
    expect(reprojectionRms(K, best, X, img)).toBeLessThan(1e-3);
    expect(rotationAngleDeg(ra.R, rb.R)).toBeGreaterThan(20);
  });
});

interface Case {
  yaw: number;
  pitch: number;
  roll: number;
  stickerless: boolean;
}

function accuracy(cases: Case[], state: CubeState) {
  const errors: number[] = [];
  let detected = 0;
  let constrained = 0;
  let wrong = 0;
  const times: number[] = [];
  for (const c of cases) {
    const truth = poseOf(c.yaw, c.pitch, c.roll, 12);
    const img = renderCube({ K, pose: truth, state, stickerless: c.stickerless, seed: Math.abs(c.yaw * 7 + c.pitch * 3 + c.roll) + 1 });
    const t0 = performance.now();
    const { face } = detectFace(img);
    if (!face) continue;
    detected++;
    const est = estimatePose(img, face, state, K);
    times.push(performance.now() - t0);
    if (est.quality !== 'constrained' || !est.pose) continue;
    constrained++;
    const e = rotationAngleDeg(est.pose.R, truth.R);
    errors.push(e);
    if (e > 20) wrong++;
  }
  errors.sort((a, b) => a - b);
  times.sort((a, b) => a - b);
  return {
    cases: cases.length,
    detected,
    constrained,
    wrong,
    median: errors[Math.floor(errors.length / 2)],
    p95: errors[Math.min(errors.length - 1, Math.floor(errors.length * 0.95))],
    max: errors[errors.length - 1],
    msMedian: times[Math.floor(times.length / 2)],
  };
}

describe('pose from one frame vs. synthetic ground truth (single-frame estimation)', () => {
  const grid: Case[] = [];
  for (const yaw of [-30, -15, 0, 15, 30]) for (const pitch of [-25, 0, 25]) for (const roll of [-20, 15]) for (const stickerless of [false, true]) grid.push({ yaw, pitch, roll, stickerless });

  it('front-facing and tilted views, stickered and stickerless: constrained poses are accurate and never wrong', { timeout: 300_000 }, () => {
    const r = accuracy(grid, scrambled);
    console.info(`[live accuracy] single frame, ${r.cases} views: detected ${r.detected}, constrained ${r.constrained}, wrong (>20°) ${r.wrong}, error median ${r.median?.toFixed(2)}°, p95 ${r.p95?.toFixed(2)}°, max ${r.max?.toFixed(2)}°, detect+estimate median ${r.msMedian?.toFixed(1)} ms (Node)`);
    expect(r.detected).toBeGreaterThanOrEqual(r.cases * 0.6);
    expect(r.constrained).toBeGreaterThanOrEqual(r.detected * 0.5);
    expect(r.wrong).toBe(0);
    expect(r.median).toBeLessThan(3);
    expect(r.p95).toBeLessThan(8);
  });

  it('several visible faces are measured together when the cube is tilted', () => {
    const truth = poseOf(28, -22, 8, 12);
    const img = renderCube({ K, pose: truth, state: scrambled, stickerless: true, seed: 5 });
    const { face } = detectFace(img);
    expect(face).not.toBeNull();
    const est = estimatePose(img, face!, scrambled, K);
    expect(est.quality).toBe('constrained');
    expect(est.facesUsed.length).toBeGreaterThanOrEqual(2);
    expect(rotationAngleDeg(est.pose!.R, truth.R)).toBeLessThan(2);
    expect(est.rms).toBeLessThan(1.5);
  });

  it('a solved cube seen square-on is ambiguous (four rotations, two flips) rather than guessed', () => {
    const solved = solvedState();
    const img = renderCube({ K, pose: poseOf(0, 0, 0, 12), state: solved, seed: 9 });
    const { face } = detectFace(img);
    expect(face).not.toBeNull();
    const est = estimatePose(img, face!, solved, K);
    expect(est.candidates).toBeGreaterThan(2);
    expect(est.quality).toBe('ambiguous');
  });

  it('a solved cube (every rotation of a face looks the same): never a confident wrong pose; tilted views are resolved by the neighbouring faces', { timeout: 120_000 }, () => {
    const solved = solvedState();
    let constrained = 0;
    for (const [y, p, r] of [
      [22, -18, 8],
      [20, -20, 5],
      [25, -15, 10],
      [18, -22, 0],
      [-20, 20, 30],
      [10, 5, -10],
    ]) {
      for (const stickerless of [false, true]) {
        const truth = poseOf(y, p, r, 12);
        const img = renderCube({ K, pose: truth, state: solved, stickerless, seed: 4 });
        const { face } = detectFace(img);
        if (!face) continue;
        const est = estimatePose(img, face, solved, K);
        if (est.quality !== 'constrained') continue;
        constrained++;
        expect(rotationAngleDeg(est.pose!.R, truth.R), `${y},${p},${r} ${stickerless}`).toBeLessThan(3);
      }
    }
    expect(constrained).toBeGreaterThanOrEqual(5);
  });

  it('a face that does not match the loaded cube is reported, not fitted', () => {
    const turned = applyMoves(scrambled, 'R'); // the user turned R; F's right column changed
    const img = renderCube({ K, pose: poseOf(0, 0, 0, 12), state: turned, seed: 2 });
    const { face } = detectFace(img);
    expect(face).not.toBeNull();
    const est = estimatePose(img, face!, scrambled, K);
    expect(est.stateMismatch).toBe(true);
    expect(est.quality).toBe('ambiguous');
  });
});

describe('pose filter', () => {
  const est = (R: Mat3, quality: 'constrained' | 'estimated' | 'ambiguous' = 'constrained') => ({
    quality,
    pose: { R, t: [0, 0, 12] as [number, number, number] },
    rms: 0.3,
    identity: null,
    evidence: ['test'],
    facesUsed: ['F' as const],
    correspondences: 9,
    patternMatches: 9,
    stateMismatch: false,
    candidates: 2,
    centroids: [],
    outline: null,
  });

  it('starts only from two agreeing constrained measurements, then follows smoothly', () => {
    const f = new PoseFilter();
    const R0 = poseOf(10, 0, 0).R;
    expect(f.update(est(R0, 'estimated'), 0).status).toBe('searching');
    expect(f.update(est(R0), 33).status).toBe('searching');
    const out = f.update(est(R0), 66);
    expect(out.status).toBe('tracking');
    expect(out.events.map((e) => e.kind)).toContain('acquired');
    const next = f.update(est(poseOf(14, 0, 0).R), 99);
    const a = rotationAngleDeg(next.pose!.R, R0);
    expect(a).toBeGreaterThan(0.5);
    expect(a).toBeLessThan(4);
  });

  it('rejects a sudden flip until it is confirmed, keeps the last pose when lost, and reacquires', () => {
    const f = new PoseFilter();
    const R0 = poseOf(0, 0, 0).R;
    f.update(est(R0), 0);
    f.update(est(R0), 33);
    const flipped = matMul(axisAngle([0, 0, 1], Math.PI / 2), R0);
    const j = f.update(est(flipped), 66);
    expect(j.events.map((e) => e.kind)).toContain('jump-rejected');
    expect(rotationAngleDeg(j.pose!.R, R0)).toBeLessThan(1e-6);
    // lost: nothing for 500 ms → stale, pose kept
    const lost = f.update(null, 600);
    expect(lost.status).toBe('stale');
    expect(lost.events.map((e) => e.kind)).toContain('lost');
    expect(rotationAngleDeg(lost.pose!.R, R0)).toBeLessThan(1e-6);
    // seen again nearby: tracking again
    const back = f.update(est(poseOf(5, 0, 0).R), 650);
    expect(back.status).toBe('tracking');
    expect(back.events.map((e) => e.kind)).toContain('reacquired');
  });
});

describe('tracking a moving cube (synthetic sequence)', () => {
  it('follows yaw, pitch and roll beyond what the detector sees, survives a dropout and leaves the logical state alone', { timeout: 300_000 }, () => {
    const tracker = new LiveTracker();
    const state = applyMoves(solvedState(), SCRAMBLE);
    const copy = JSON.stringify(state);
    tracker.setState(state);
    const errors: number[] = [];
    const statuses: string[] = [];
    const events: string[] = [];
    const ms: number[] = [];
    let maxStep = 0;
    let prev: Mat3 | null = null;
    for (let i = 0; i < 80; i++) {
      const t = i * 33;
      const truth = poseOf(-15 + i * 1.1, 18 * Math.sin(i / 11), 14 * Math.sin(i / 17), 12);
      const blank = i >= 44 && i < 60; // out of view for about half a second
      const img = renderCube({ K, pose: blank ? { R: truth.R, t: [60, 0, 12] } : truth, state, seed: i + 1 });
      const t0 = performance.now();
      const out = tracker.process(img, t);
      ms.push(performance.now() - t0);
      statuses.push(out.status);
      events.push(...out.events.map((e) => e.kind));
      if (out.pose && prev) maxStep = Math.max(maxStep, rotationAngleDeg(prev, out.pose.R));
      if (out.pose) prev = out.pose.R;
      if (!blank && out.status === 'tracking' && out.pose) errors.push(rotationAngleDeg(out.pose.R, truth.R));
    }
    errors.sort((a, b) => a - b);
    ms.sort((a, b) => a - b);
    const median = errors[Math.floor(errors.length / 2)];
    const p95 = errors[Math.floor(errors.length * 0.95)];
    console.info(`[live accuracy] sequence: ${errors.length} tracked frames of 64 visible, error median ${median.toFixed(2)}°, p95 ${p95.toFixed(2)}°, largest frame-to-frame change ${maxStep.toFixed(1)}°, per-frame median ${ms[ms.length >> 1].toFixed(1)} ms, p95 ${ms[Math.floor(ms.length * 0.95)].toFixed(1)} ms (Node), events: ${[...new Set(events)].join(', ')}`);
    expect(errors.length).toBeGreaterThan(50);
    expect(median).toBeLessThan(3);
    expect(p95).toBeLessThan(6);
    expect(events).toContain('acquired');
    expect(events).toContain('lost');
    expect(events).toContain('reacquired');
    expect(statuses.slice(48, 58)).toContain('stale');
    expect(statuses.at(-1)).toBe('tracking');
    // whole-cube motion never changes the cube's stickers
    expect(JSON.stringify(state)).toBe(copy);
  });

  it('reports a cube that no longer matches the loaded state (a layer was turned)', { timeout: 120_000 }, () => {
    const tracker = new LiveTracker();
    tracker.setState(scrambled);
    const turned = applyMoves(scrambled, "R");
    const kinds: string[] = [];
    for (let i = 0; i < 10; i++) {
      const out = tracker.process(renderCube({ K, pose: poseOf(2, -3, 0, 12), state: turned, seed: i + 1 }), i * 33);
      kinds.push(...out.events.map((e) => e.kind));
      if (i === 9) expect(out.measurement.stateMismatch).toBe(true);
    }
    expect(kinds).toContain('state-mismatch');
  });
});
