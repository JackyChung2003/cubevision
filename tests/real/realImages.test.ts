/**
 * Opt-in evaluation on real camera images stored OUTSIDE this repository.
 *
 *   CUBEVISION_REAL_FIXTURES=<dir> npm run test:real
 *
 * <dir> contains one folder per set:
 *   photo sets  faces.json  { faces: [{ file, corners: [[x,y] × 4], colors: "9 letters" }] }
 *   video sets  video.json  { fps, faces: ["9 letters" × 6], shown: [seconds × 6] } + f_###.jpg
 *   negatives   files.json  { files: [...] }  (views without a cube face)
 *
 * No images are copied into the repository; results are printed only. This is a measurement
 * tool, not a pass/fail gate: thresholds are deliberately absent.
 */
import fs from 'node:fs';
import path from 'node:path';
import jpeg from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import { detectFace } from '../../src/lib/vision/detector';
import { type RgbaImage, downscale } from '../../src/lib/vision/image';
import { FaceStabilizer } from '../../src/lib/vision/stability';

const ROOT = process.env.CUBEVISION_REAL_FIXTURES ?? '';
const enabled = ROOT !== '' && fs.existsSync(ROOT);

function load(file: string): RgbaImage {
  const raw = jpeg.decode(fs.readFileSync(file), { useTArray: true, formatAsRGBA: true });
  return { width: raw.width, height: raw.height, data: raw.data };
}

type Pt = [number, number];

function rotations(s: string): string[] {
  const idx = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8],
    [6, 3, 0, 7, 4, 1, 8, 5, 2],
    [8, 7, 6, 5, 4, 3, 2, 1, 0],
    [2, 5, 8, 1, 4, 7, 0, 3, 6],
  ];
  return idx.map((r) => r.map((i) => s[i]).join(''));
}

function sets(kind: string): string[] {
  return fs.readdirSync(ROOT).filter((d) => fs.existsSync(path.join(ROOT, d, kind)));
}

describe.skipIf(!enabled)('real images (external, opt-in)', () => {
  it('photo sets: detection, corner error and colour accuracy at video-like sizes', () => {
    const rows: Record<string, string | number>[] = [];
    for (const set of sets('faces.json')) {
      const meta = JSON.parse(fs.readFileSync(path.join(ROOT, set, 'faces.json'), 'utf8')) as { faces: { file: string; corners: Pt[]; colors: string }[] };
      for (const facePx of [60, 90, 140, 200]) {
        let detected = 0;
        let uncertain = 0;
        let none = 0;
        let exact = 0;
        let stickersRight = 0;
        let cornerErr = 0;
        let ms = 0;
        for (const f of meta.faces) {
          const full = load(path.join(ROOT, set, f.file));
          const width = Math.hypot(f.corners[1][0] - f.corners[0][0], f.corners[1][1] - f.corners[0][1]);
          const maxSide = Math.round((Math.max(full.width, full.height) * facePx) / width);
          const { image, scaleX } = downscale(full, maxSide);
          const r = detectFace(image);
          ms += r.stats.timings.totalMs;
          if (r.status === 'detected') detected++;
          else if (r.status === 'uncertain') uncertain++;
          else none++;
          if (!r.face) continue;
          const got = r.face.colors.join('');
          if (rotations(f.colors).includes(got)) exact++;
          stickersRight += Math.max(...rotations(f.colors).map((t) => [...t].filter((c, i) => c === got[i]).length));
          // corner error relative to face width, matching corners in any rotation
          const truth = f.corners.map(([x, y]) => [x * scaleX, y * scaleX] as Pt);
          let bestErr = Infinity;
          for (let k = 0; k < 4; k++) {
            const err = Math.max(...r.face.geometry.corners.map((c, i) => Math.hypot(c[0] - truth[(i + k) % 4][0], c[1] - truth[(i + k) % 4][1])));
            bestErr = Math.min(bestErr, err);
          }
          cornerErr = Math.max(cornerErr, bestErr / facePx);
        }
        rows.push({ set, facePx, faces: meta.faces.length, detected, uncertain, none, exactColours: exact, stickersRight, worstCornerErr: +cornerErr.toFixed(3), msPerFrame: +(ms / meta.faces.length).toFixed(1) });
      }
    }
    console.table(rows);
    expect(rows.length).toBeGreaterThan(0);
  }, 600_000);

  it('negative views: faces reported where there is no cube', () => {
    const rows: Record<string, string | number>[] = [];
    for (const set of sets('files.json')) {
      const meta = JSON.parse(fs.readFileSync(path.join(ROOT, set, 'files.json'), 'utf8')) as { files: string[] };
      for (const max of [360, 240, 160]) {
        let detected = 0;
        let uncertain = 0;
        for (const file of meta.files) {
          const r = detectFace(downscale(load(path.join(ROOT, set, file)), max).image);
          if (r.status === 'detected') detected++;
          if (r.status === 'uncertain') uncertain++;
        }
        rows.push({ set, maxSide: max, views: meta.files.length, falseDetected: detected, falseUncertain: uncertain });
      }
    }
    console.table(rows);
    expect(rows.length).toBeGreaterThanOrEqual(0);
  }, 600_000);

  it('video sets: per-frame detection and reading correctness', () => {
    const rows: Record<string, string | number>[] = [];
    const tally = new Map<string, number>();
    for (const set of sets('video.json')) {
      const meta = JSON.parse(fs.readFileSync(path.join(ROOT, set, 'video.json'), 'utf8')) as { fps: number; faces: string[]; shown: number[] };
      const frames = fs.readdirSync(path.join(ROOT, set)).filter((f) => f.endsWith('.jpg')).sort();
      let detected = 0;
      let uncertain = 0;
      let correct = 0;
      let wrong = 0;
      let ms = 0;
      let worstMs = 0;
      let stableCorrect = 0;
      let stableWrong = 0;
      let uncertainFar = 0;
      const stabilizer = new FaceStabilizer();
      const truths = meta.faces.map(rotations);
      frames.forEach((file, i) => {
        const r = detectFace(load(path.join(ROOT, set, file)));
        ms += r.stats.timings.totalMs;
        worstMs = Math.max(worstMs, r.stats.timings.totalMs);
        if (r.status === 'detected') detected++;
        if (r.status === 'uncertain') uncertain++;
        for (const reason of r.reasons) {
          const key = `${r.status}: ${reason.replace(/[\d.]+/g, '#')}`;
          tally.set(key, (tally.get(key) ?? 0) + 1);
        }
        const ok = r.status === 'detected' && r.face;
        const s = stabilizer.update({
          colors: ok ? r.face!.colors : null,
          corners: ok ? r.face!.geometry.corners : null,
          pitch: ok ? r.face!.geometry.pitch : 0,
          timestampMs: (i * 1000) / meta.fps,
        });
        if (r.face && r.status === 'uncertain') {
          const got = r.face.colors.join('');
          const agree = Math.max(...truths.flat().map((t) => [...t].filter((c, k) => c === got[k]).length));
          if (agree <= 6) uncertainFar++;
        }
        if (!r.face || r.status !== 'detected') return;
        const got = r.face.colors.join('');
        const right = truths.some((t) => t.includes(got));
        if (right) correct++;
        else wrong++;
        if (s.stable && right) stableCorrect++;
        if (s.stable && !right) stableWrong++;
      });
      rows.push({ set, frames: frames.length, detected, uncertain, detectedCorrect: correct, detectedWrong: wrong, stableCorrect, stableWrong, uncertainFar, msPerFrame: +(ms / frames.length).toFixed(1), worstMs: +worstMs.toFixed(1) });
    }
    console.table(rows);
    console.table([...tally.entries()].sort((a, b) => b[1] - a[1]).map(([reason, frames]) => ({ reason, frames })));
    expect(rows.length).toBeGreaterThanOrEqual(0);
  }, 600_000);
});
