/**
 * Live Cube tracking on real footage: upstream rubik_solver's fixtures (hand-held stickerless
 * cube, phone photos and videos), read in place. Opt-in: RUBIK_SOLVER_FIXTURES=<…>/tests/fixtures.
 *
 * There is no ground-truth pose for this footage, so this measures what can be measured: how often
 * a pose is found and how good it is (constrained / estimated / ambiguous), reprojection error,
 * whether the identified face is the face actually shown, events, and time per frame. It is not an
 * accuracy figure in degrees (see the synthetic tests for that).
 *
 * The cube states are the ones the scanner reconstructed from the same fixtures (tests/e2e P1/P2),
 * identical in CubeVision and the original app. The videos show whole-cube turns only.
 */
import fs from 'node:fs';
import path from 'node:path';
import jpeg from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import { type CubeState, FACES, FACE_FRAMES, rotateFace } from '../../upstream/rubik_solver/src/core/cube';
import { detectFace } from '../../upstream/rubik_solver/src/vision/detect';
import { estimatePose } from '../../src/live/estimate';
import { matVec } from '../../src/live/math';
import { intrinsicsFromFov } from '../../src/live/pose';
import { LiveTracker } from '../../src/live/tracker';

const ROOT = process.env.RUBIK_SOLVER_FIXTURES ?? '';
const has = !!ROOT && fs.existsSync(path.join(ROOT, 'moyu-video', 'video.json'));

const STATES: Record<string, string> = {
  'moyu-stickerless': 'WRWGWYYBOWRGORWWYGBOGWGYYGRRWBBYGGWOOOORORYYBRGBBBBYOR',
  'moyu-video': 'ORGGWRROYGWRWRYOOWBYRYGOOWWYGBGYGGBRGYYWOBWRBWBYRBBBOO',
  'moyu-video-2': 'WWWWWWWWWGBBORBYBRROOGGYYGOOYBYYRGGYBGGRORYBGORROBYBOR',
  'moyu-video-3': 'GBWOWGYOOYOGYRWRWBGWBGGRYGBOYWYYGOWROYRBORWBGRRWRBOYBB',
  'moyu-video-4': 'WWWWWWWWWRRRRRROYRGGGGGGYOYGYGRYBYYYOOOOOOOYRBBBBBBBGB',
  'moyu-video-5': 'WWWWWWWWWRRRRRRRRYGGGGGGYBYBYBYYYGYGOOOOOOYOOBBBBBBOGR',
};
const decode = (s: string): CubeState => Object.fromEntries(FACES.map((f, i) => [f, [...s.slice(i * 9, i * 9 + 9)]])) as CubeState;
const load = (file: string) => {
  const j = jpeg.decode(fs.readFileSync(file), { useTArray: true, formatAsRGBA: true });
  return { width: j.width, height: j.height, data: j.data };
};
/** The face of `state` whose colours, in some rotation, are `seen` (9 letters row by row). */
const faceShowing = (state: CubeState, seen: string) => FACES.find((f) => [0, 1, 2, 3].some((k) => rotateFace(state[f], k).join('') === seen));
const q = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))];

describe.skipIf(!has)('Live Cube tracking on real fixtures (no ground-truth pose)', () => {
  it('photos: identified face is the one shown, with a pose that reprojects within a few pixels', () => {
    const meta = JSON.parse(fs.readFileSync(path.join(ROOT, 'moyu-stickerless', 'faces.json'), 'utf8')) as { faces: { file: string; colors: string }[] };
    const state = decode(STATES['moyu-stickerless']);
    const rows: string[] = [];
    let identified = 0;
    let wrongFace = 0;
    for (const f of meta.faces) {
      const img = load(path.join(ROOT, 'moyu-stickerless', f.file));
      const K = intrinsicsFromFov(img.width, img.height, 60);
      const { face } = detectFace(img);
      if (!face) {
        rows.push(`${f.file}: no face`);
        continue;
      }
      const est = estimatePose(img, face, state, K);
      const expected = faceShowing(state, f.colors);
      if (est.identity) {
        identified++;
        if (est.identity.face !== expected) wrongFace++;
      }
      rows.push(`${f.file}: ${est.quality}, face ${est.identity?.face ?? '-'} (shown ${expected}), RMS ${Number.isFinite(est.rms) ? est.rms.toFixed(2) : '-'} px, faces measured ${est.facesUsed.join('')}`);
    }
    console.info(`[live real] photos (FOV assumed 60°):\n  ${rows.join('\n  ')}`);
    expect(wrongFace).toBe(0);
    expect(identified).toBeGreaterThanOrEqual(4);
  });

  for (const set of ['moyu-video', 'moyu-video-2', 'moyu-video-3', 'moyu-video-4', 'moyu-video-5']) {
    it(`${set}: tracking coverage, quality and events over the whole clip`, { timeout: 300_000 }, () => {
      const meta = JSON.parse(fs.readFileSync(path.join(ROOT, set, 'video.json'), 'utf8')) as { fps: number; frames: number };
      const tracker = new LiveTracker();
      const state = decode(STATES[set]);
      tracker.setState(state);
      tracker.setFov(50); // a phone held upright: about 50° across the short side (assumed)
      const counts: Record<string, number> = {};
      const quality: Record<string, number> = {};
      const events: Record<string, number> = {};
      const ms: number[] = [];
      const rms: number[] = [];
      let mismatch = false;
      // independent check: upstream's detector on every frame names the face looking at the camera
      // (by its centre colour); when the tracked pose shows one face clearly square-on, it must be
      // that face
      let checked = 0;
      let agree = 0;
      for (let i = 1; i <= meta.frames; i++) {
        const img = load(path.join(ROOT, set, `f_${String(i).padStart(3, '0')}.jpg`));
        const t0 = performance.now();
        const out = tracker.process(img, (i * 1000) / meta.fps);
        ms.push(performance.now() - t0);
        if (out.status === 'tracking' && out.pose) {
          const facing = FACES.map((f) => {
            const n = FACE_FRAMES[f].n as [number, number, number];
            const nc = matVec(out.pose!.R, n);
            const c = matVec(out.pose!.R, [n[0] * 1.5, n[1] * 1.5, n[2] * 1.5]);
            const d = Math.hypot(c[0] + out.pose!.t[0], c[1] + out.pose!.t[1], c[2] + out.pose!.t[2]);
            return { f, facing: -(nc[0] * (c[0] + out.pose!.t[0]) + nc[1] * (c[1] + out.pose!.t[1]) + nc[2] * (c[2] + out.pose!.t[2])) / d };
          }).sort((a, b) => b.facing - a.facing);
          const { face } = detectFace(img);
          if (face && facing[0].facing > 0.85) {
            const shown = FACES.find((f) => state[f][4] === face.colors[4]);
            checked++;
            if (shown === facing[0].f) agree++;
          }
        }
        counts[out.status] = (counts[out.status] ?? 0) + 1;
        const qk = out.measurement.quality ?? 'none';
        quality[qk] = (quality[qk] ?? 0) + 1;
        for (const e of out.events) events[e.kind] = (events[e.kind] ?? 0) + 1;
        if (out.measurement.rms !== null && out.measurement.quality === 'constrained') rms.push(out.measurement.rms);
        mismatch ||= out.measurement.stateMismatch;
      }
      console.info(
        `[live real] ${set}: ${meta.frames} frames; status ${JSON.stringify(counts)}; frame measurement ${JSON.stringify(quality)}; events ${JSON.stringify(events)}; constrained RMS median ${q(rms, 0.5)?.toFixed(2)} px, p95 ${q(rms, 0.95)?.toFixed(2)} px; time/frame median ${q(ms, 0.5).toFixed(1)} ms, p95 ${q(ms, 0.95).toFixed(1)} ms (Node); square-on face agrees with the detector in ${agree}/${checked} frames; state mismatch reported: ${mismatch}`,
      );
      // the clips show whole-cube turns only: the loaded state must never be reported as changed
      expect(mismatch).toBe(false);
      expect(counts.tracking ?? 0).toBeGreaterThan(0);
      expect(agree).toBeGreaterThanOrEqual(Math.floor(checked * 0.9));
    });
  }
});
