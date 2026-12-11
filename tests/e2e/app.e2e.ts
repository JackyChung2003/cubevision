/**
 * Browser integration tests: CubeVision (rubik_solver's views + CubeVision's camera layer) in
 * headless Chrome with a fake camera.
 *
 *   npm run test:e2e
 *
 * Always: camera lifecycle and failure isolation with an original synthetic cube-face clip, plus a
 * production build. Optional:
 *   RUBIK_SOLVER_FIXTURES=<rubik_solver>/tests/fixtures  scan the upstream photos and a hand-held
 *       video (read in place, converted to a temporary Y4M for the fake camera), hand the cube to
 *       Solve, and check that every step of the plan solves it.
 *   RUBIK_SOLVER_APP=<installed rubik_solver working copy>  also run the original app on its own
 *       port with the same inputs and require the same cube, scramble, solver settings and plan.
 *   RUBIK_SOLVER_VIDEO=<fixture video folder>  which hand-held clip the fake camera plays
 *       (default moyu-video).
 *
 * Failures are injected only by wrapping browser APIs (getUserMedia, Worker) from an init script.
 * Any uncaught page error fails a test. A simulated camera does not prove a physical webcam works.
 */
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { type Browser, type Page, chromium } from 'playwright-core';
import { type PreviewServer, type ViteDevServer, build, createServer, preview } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { FACES, applyMoves, solvedState } from '../../upstream/rubik_solver/src/core/cube';
import {
  ROOT,
  TMP,
  FIXTURES,
  hasFixtures,
  hasUpstream,
  syntheticClip,
  fixtureClip,
  openContexts,
  open,
  type Win,
  cv,
  liveTracks,
  allEnded,
  vision,
  cameraState,
  waitCamera,
  videoAdvancing,
  framesAdvancing,
  liveColors,
  startCamera,
  solvedAnyOrientation,
  type ScanResult,
  scanResult,
  type Plan,
  solvePlan,
  checkPlan,
  containsFaces,
  openSettings,
  pickSetting,
  settledPlan,
  settingsSnapshot,
  startUpstream,
  chrome,
  UPSTREAM_404,
  chromeArgs,
} from './helpers';

describe.skipIf(!chrome)('CubeVision in headless Chrome', () => {
  let dev: ViteDevServer;
  let devUrl: string;

  beforeAll(async () => {
    dev = await createServer({ root: ROOT, configFile: path.join(ROOT, 'vite.config.ts'), logLevel: 'error', server: { port: 0, strictPort: false } });
    await dev.listen();
    devUrl = dev.resolvedUrls!.local[0];
  });

  afterAll(async () => {
    await dev?.close();
  });

  afterEach(async () => {
    await Promise.all(openContexts.splice(0).map((c) => c.close().catch(() => undefined)));
  });

  describe('camera lifecycle and failure isolation (synthetic clip)', () => {
    let browser: Browser;
    beforeAll(async () => {
      browser = await chromium.launch({ executablePath: chrome!, headless: true, args: chromeArgs(syntheticClip()) });
    });
    afterAll(async () => {
      await browser?.close();
    });

    it('A: start → live frames, real vision worker reads the face, capture; stop releases the camera', async () => {
      const s = await open(browser, `${devUrl}#scan`);
      await startCamera(s.page);
      await waitCamera(s.page, 'Camera live');
      expect(await videoAdvancing(s.page)).toBe(true);
      const first = JSON.parse((await cv(s.page)).gum[0]) as MediaStreamConstraints;
      expect(first.audio).toBe(false);
      expect(first.video).toMatchObject({ facingMode: { ideal: 'environment' }, width: { ideal: 1280 } });
      // Real detection in the real worker: a face is captured and the live preview reads all 9
      // stickers. (Colour names come from upstream's whole-cube classifier, which needs real cube
      // colours; the fixture scenarios below check names against ground truth.)
      await s.page.waitForFunction(() => document.querySelectorAll('#captured .slot.filled').length >= 1, undefined, { timeout: 20_000 });
      expect((await liveColors(s.page)).filter(Boolean)).toHaveLength(9);
      expect(await s.page.locator('#scan-status').innerText()).toMatch(/Captured/);
      expect(await s.page.locator('#perf').innerText()).toMatch(/ms\/frame/);
      await s.page.locator('#btn-stop').click();
      await allEnded(s.page);
      expect(await cameraState(s.page)).toBe('Camera off');
      expect(s.logs.some((l) => l.includes('first video frame received'))).toBe(true);
      expect(s.errors).toEqual([]);
    });

    it('B: preferred settings time out → 640×480 fallback, remembered, and tried first next time', async () => {
      const s = await open(browser, `${devUrl}#scan`, { abortFirst: true });
      await startCamera(s.page);
      await waitCamera(s.page, 'Camera live');
      expect(await s.page.locator('#cv-camera-notice').innerText()).toMatch(/fallback/i);
      const gum = (await cv(s.page)).gum.map((g) => JSON.parse(g) as { video: { width?: { ideal: number } } });
      expect(gum.map((g) => g.video.width?.ideal)).toEqual([1280, 640]);
      expect(await s.page.evaluate(() => localStorage.getItem('cubevision.camera.known.v1'))).toContain('"default"');
      await s.page.locator('#btn-stop').click();
      await startCamera(s.page);
      await waitCamera(s.page, 'Camera live');
      expect((await cv(s.page)).gum).toHaveLength(3); // the remembered configuration worked straight away
      expect(await s.page.locator('#cv-camera-notice').innerText()).toMatch(/last known working/i);
      expect(await liveTracks(s.page)).toBe(1);
      expect(s.errors).toEqual([]);
    });

    it('C: denied permission is not retried and is reported with the exception', async () => {
      const s = await open(browser, `${devUrl}#scan`, { deny: true });
      await startCamera(s.page);
      await waitCamera(s.page, 'Camera failed');
      expect((await cv(s.page)).gum).toHaveLength(1);
      expect(await s.page.locator('#scan-status').innerText()).toMatch(/Camera unavailable.*NotAllowedError: Permission denied/);
      expect(await s.page.locator('#cv-retry').isVisible()).toBe(true);
      expect(s.errors).toEqual([]);
    });

    it('D: repeated starts never overlap; leaving during a start releases the late stream', async () => {
      const s = await open(browser, `${devUrl}#scan`, { gumDelayMs: 600 });
      for (let i = 0; i < 3; i++) await startCamera(s.page);
      await waitCamera(s.page, 'Camera live');
      expect((await cv(s.page)).maxInFlight).toBe(1);
      expect(await liveTracks(s.page)).toBe(1);
      await s.page.locator('#btn-stop').click();
      // start, then switch to the Edit tab while getUserMedia is still pending
      await startCamera(s.page);
      await s.page.locator('#tab-edit').click();
      await s.page.waitForTimeout(1500);
      expect(await liveTracks(s.page)).toBe(0);
      expect(await cameraState(s.page)).toBe('Camera off');
      expect(s.errors).toEqual([]);
    });

    it('E: switching camera / resolution restarts cleanly; another tab turns the camera off', async () => {
      const s = await open(browser, `${devUrl}#scan`);
      await startCamera(s.page);
      await waitCamera(s.page, 'Camera live');
      await s.page.waitForFunction(() => (document.getElementById('cv-camera-select') as HTMLSelectElement).options.length > 1);
      const device = await s.page.evaluate(() => (document.getElementById('cv-camera-select') as HTMLSelectElement).options[1].value);
      await s.page.selectOption('#cv-camera-select', device);
      await s.page.waitForFunction(() => (window as unknown as Win).__cv.gum.length > 1);
      await waitCamera(s.page, 'Camera live');
      expect(JSON.parse((await cv(s.page)).gum.at(-1)!).video.deviceId).toEqual({ exact: device });
      expect(await liveTracks(s.page)).toBe(1);
      await s.page.locator('#cv-camera-details > summary').click();
      await s.page.selectOption('#cv-resolution', '640x480');
      await s.page.waitForFunction(() => /"width":\{"ideal":640\}/.test((window as unknown as Win).__cv.gum.at(-1) ?? ''));
      await waitCamera(s.page, 'Camera live');
      expect(await liveTracks(s.page)).toBe(1);
      await s.page.evaluate(() => (location.hash = '#solve'));
      await allEnded(s.page);
      expect(s.errors).toEqual([]);
    });

    it('F: vision worker cannot be created → camera stays live, detection reports it and can be retried', async () => {
      const s = await open(browser, `${devUrl}#scan`, { failVisionWorkers: 1 });
      await startCamera(s.page);
      await waitCamera(s.page, 'Camera live');
      expect(await videoAdvancing(s.page)).toBe(true);
      expect(await s.page.locator('#scan-status').innerText()).toMatch(/Face detection stopped working/);
      expect((await vision(s.page)).state).toBe('failed');
      await s.page.locator('#cv-camera-details > summary').click();
      await s.page.locator('#cv-retry-detection').click();
      await s.page.waitForFunction(() => (window as unknown as Win).cubevision.vision().frames > 3, undefined, { timeout: 20_000 });
      expect(await cameraState(s.page)).toMatch(/^Camera live/);
      expect(s.errors).toEqual([]);
    });

    it('G: vision worker crashes while running → replaced automatically, camera unaffected', async () => {
      const s = await open(browser, `${devUrl}#scan`, { crashVisionAfterMs: 2500 });
      await startCamera(s.page);
      await waitCamera(s.page, 'Camera live');
      await s.page.waitForFunction(() => (window as unknown as Win).cubevision.vision().restarts === 1, undefined, { timeout: 15_000 });
      expect(await framesAdvancing(s.page)).toBe(true);
      expect((await cv(s.page)).visionWorkers).toBe(2);
      expect(await cameraState(s.page)).toMatch(/^Camera live/);
      expect(s.errors).toEqual([]);
    });

    it('H: Camera-only mode shows the camera without analysing frames', async () => {
      const s = await open(browser, `${devUrl}#scan`);
      await startCamera(s.page);
      await waitCamera(s.page, 'Camera live');
      await s.page.waitForFunction(() => (window as unknown as Win).cubevision.vision().frames > 3);
      await s.page.locator('#cv-camera-details > summary').click();
      await s.page.locator('#cv-camera-only').check();
      await s.page.waitForTimeout(300);
      expect(await framesAdvancing(s.page)).toBe(false);
      expect(await videoAdvancing(s.page)).toBe(true);
      expect(await s.page.locator('#scan-status').innerText()).toMatch(/Camera only/);
      await s.page.locator('#cv-camera-only').uncheck();
      expect(await framesAdvancing(s.page)).toBe(true);
      expect(s.errors).toEqual([]);
    });

    it('I: production build — bundled workers: camera + detection, and the solver plans a typed scramble', async () => {
      const outDir = path.join(TMP, 'dist');
      await build({ root: ROOT, configFile: path.join(ROOT, 'vite.config.ts'), logLevel: 'error', build: { outDir, emptyOutDir: true } });
      const server: PreviewServer = await preview({ root: ROOT, configFile: path.join(ROOT, 'vite.config.ts'), logLevel: 'error', build: { outDir }, preview: { port: 0 } });
      try {
        const url = server.resolvedUrls!.local[0];
        const s = await open(browser, `${url}#scan`);
        await startCamera(s.page);
        await waitCamera(s.page, 'Camera live');
        await s.page.waitForFunction(() => document.querySelectorAll('#captured .slot.filled').length >= 1, undefined, { timeout: 20_000 });
        const scramble = "R U R' U' F2 D L2 B";
        await s.page.evaluate((sc) => (location.hash = `#solve&scramble=${encodeURIComponent(sc)}`), scramble);
        await s.page.waitForFunction(() => /\d/.test(document.getElementById('solve-summary')?.textContent ?? '') && document.querySelectorAll('#solve-steps li').length > 0, undefined, { timeout: 60_000 });
        const plan = await s.page.evaluate(() => [...document.querySelectorAll('#solve-steps .lp-step-alg')].map((c) => c.textContent).join(' '));
        expect(solvedAnyOrientation(applyMoves(applyMoves(solvedState(), scramble), plan))).toBe(true);
        expect(s.errors).toEqual([]);
      } finally {
        await server.close();
      }
    });
  });

  describe.skipIf(!hasFixtures)('real scans: upstream photos and hand-held video → Solve', () => {
    const results: Record<string, { photo?: ScanResult; photoPlan?: Plan; video?: ScanResult; videoPlan?: Plan; settings?: unknown }> = { cubevision: {}, upstream: {} };
    let browser: Browser;
    let clip: { file: string; faces: string[] };
    let upstream: { url: string; proc: ChildProcess } | null = null;

    beforeAll(async () => {
      clip = fixtureClip(process.env.RUBIK_SOLVER_VIDEO || 'moyu-video');
      browser = await chromium.launch({ executablePath: chrome!, headless: true, args: chromeArgs(clip.file) });
      if (hasUpstream) upstream = await startUpstream();
    });
    afterAll(async () => {
      await browser?.close();
      upstream?.proc.kill();
      // For the record (run with --silent=false): what each app produced.
      for (const [name, r] of Object.entries(results)) {
        if (!r.photo && !r.video) continue;
        console.info(`[parity] ${name}: photos → ${r.photo?.cube} (${r.photoPlan?.summary}); video → ${r.video?.cube} (${r.videoPlan?.summary}, scramble ${r.video?.scramble}); review: ${r.video?.review}`);
      }
    });

    const apps = () => [['cubevision', devUrl] as const, ...(upstream ? [['upstream', upstream.url] as const] : [])];

    it('P1: photo import (6 photos) → review → scramble → Solve plan that solves the cube', async () => {
      const photos = ['y', 'r', 'b', 'w', 'g', 'o'].map((f) => path.join(FIXTURES, 'moyu-stickerless', `${f}.jpg`));
      const truth = (JSON.parse(fs.readFileSync(path.join(FIXTURES, 'moyu-stickerless', 'faces.json'), 'utf8')) as { faces: { colors: string }[] }).faces.map((f) => f.colors);
      for (const [name, url] of apps()) {
        const s = await open(browser, `${url}#scan`);
        await s.page.waitForFunction(() => 'scanner' in window); // the file input is wired by the lazily loaded scanner
        await s.page.locator('#file').setInputFiles(photos);
        const r = await scanResult(s.page, 60_000);
        expect(r.valid, name).toBe(true);
        containsFaces(r.cube, truth);
        const plan = await solvePlan(s.page);
        checkPlan(r.cube, plan);
        results[name].photo = r;
        results[name].photoPlan = plan;
        expect(s.errors.filter((e) => !(name === 'upstream' && UPSTREAM_404.test(e))), name).toEqual([]);
        await s.page.context().close();
      }
      if (upstream) {
        expect(results.cubevision.photo).toEqual(results.upstream.photo);
        expect(results.cubevision.photoPlan).toEqual(results.upstream.photoPlan);
      }
    });

    it('P2: free-hand camera scan of the hand-held video → same cube → Solve, playback and step mode', async () => {
      for (const [name, url] of apps()) {
        const s = await open(browser, `${url}#scan`);
        await startCamera(s.page);
        const r = await scanResult(s.page, 120_000);
        expect(r.valid, name).toBe(true);
        containsFaces(r.cube, clip.faces);
        expect(await s.page.locator('#captured .slot.filled').count()).toBe(6);
        const plan = await solvePlan(s.page);
        checkPlan(r.cube, plan);
        results[name].video = r;
        results[name].videoPlan = plan;

        // cubing.js playback: Play moves through the solve; step-by-step mode and next step work.
        const before = await s.page.locator('#solve-now-pos').innerText();
        await s.page.locator('#solve-btn-play').click();
        await s.page.waitForFunction((b) => document.getElementById('solve-now-pos')?.textContent !== b, before, { timeout: 15_000 });
        await s.page.locator('#solve-btn-play').click();
        await s.page.locator('#solve-mode-step').click();
        await s.page.locator('#solve-btn-next-step').click();
        // a step shows its move chips, or (e.g. a cross already solved) says there is nothing to do
        await s.page.waitForFunction(() => document.querySelectorAll('#solve-toks .lp-tok').length > 0 || !document.getElementById('solve-no-toks')!.hidden, undefined, { timeout: 10_000 });
        // The cubing.js viewer is a registered custom element, laid out, and reports its position.
        const viewer = await s.page.evaluate(() => {
          const el = document.getElementById('solve-player') as (HTMLElement & { timestamp?: unknown; experimentalModel?: unknown }) | null;
          return { defined: !!customElements.get('twisty-player'), height: el?.getBoundingClientRect().height ?? 0, model: !!el?.experimentalModel };
        });
        expect(viewer.defined && viewer.model).toBe(true);
        expect(viewer.height).toBeGreaterThan(100);
        expect(s.errors.filter((e) => !(name === 'upstream' && UPSTREAM_404.test(e))), name).toEqual([]);
        await s.page.context().close();
      }
      if (upstream) {
        expect(results.cubevision.video!.cube).toEqual(results.upstream.video!.cube);
        expect(results.cubevision.video!.scramble).toEqual(results.upstream.video!.scramble);
        expect(results.cubevision.videoPlan).toEqual(results.upstream.videoPlan);
      }
    });

    it('P4: video file import (the hand-held clip recorded to WebM in the page) → same cube', async () => {
      const cubes: Record<string, string> = {};
      for (const [name, url] of apps()) {
        const s = await open(browser, `${url}#scan`);
        await s.page.waitForFunction(() => 'scanner' in window);
        // Record one full loop of the fake camera (the fixture video) with MediaRecorder, then hand
        // the file to the Photos / video input exactly as a user-chosen file.
        await s.page.evaluate(async (ms) => {
          const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
          const rec = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8', videoBitsPerSecond: 4_000_000 });
          const parts: Blob[] = [];
          rec.ondataavailable = (e) => parts.push(e.data);
          const done = new Promise((r) => (rec.onstop = r));
          rec.start();
          await new Promise((r) => setTimeout(r, ms));
          rec.stop();
          await done;
          stream.getTracks().forEach((t) => t.stop());
          const dt = new DataTransfer();
          dt.items.add(new File(parts, 'cube.webm', { type: 'video/webm' }));
          const input = document.getElementById('file') as HTMLInputElement;
          input.files = dt.files;
          input.dispatchEvent(new Event('change'));
        }, 15_500);
        const r = await scanResult(s.page, 60_000);
        expect(r.valid, name).toBe(true);
        containsFaces(r.cube, clip.faces);
        cubes[name] = r.cube;
        expect(s.errors.filter((e) => !(name === 'upstream' && UPSTREAM_404.test(e))), name).toEqual([]);
        await s.page.context().close();
      }
      if (upstream) expect(cubes.cubevision).toEqual(cubes.upstream);
    });

    it('P5: rescan a face, clear faces, paint a sticker (validation), reset, random cube — same as upstream', async () => {
      const photos = ['y', 'r', 'b', 'w', 'g', 'o'].map((f) => path.join(FIXTURES, 'moyu-stickerless', `${f}.jpg`));
      const seen: Record<string, unknown> = {};
      for (const [name, url] of apps()) {
        const s = await open(browser, `${url}#scan`);
        await s.page.waitForFunction(() => 'scanner' in window);
        await s.page.locator('#file').setInputFiles(photos);
        await scanResult(s.page, 60_000);
        const filled = () => s.page.locator('#captured .slot.filled').count();
        await s.page.locator('#tab-scan').click();
        await s.page.locator('#captured .slot').nth(2).click(); // tap a captured face to scan it again
        const afterRescan = { filled: await filled(), reviewHidden: await s.page.evaluate(() => document.getElementById('review')!.classList.contains('hidden')) };
        await s.page.locator('#btn-clear').click();
        const afterClear = await filled();
        // Edit: paint one sticker of a solved cube; the cube becomes invalid with explained errors.
        await s.page.locator('#tab-edit').click();
        await s.page.locator('#btn-solved').click();
        await s.page.locator('#palette .swatch[data-color="R"]').click();
        await s.page.locator('#net .sticker:not(.center)').first().click();
        const invalid = await s.page.evaluate(() => ({ bad: document.getElementById('status')!.className, errors: [...document.querySelectorAll('#status li')].map((li) => li.textContent), generate: (document.getElementById('btn-generate') as HTMLButtonElement).disabled }));
        await s.page.locator('#btn-solved').click();
        const reset = await s.page.evaluate(() => document.getElementById('status')!.className);
        // Random: a valid random cube, scrambled straight away.
        await s.page.locator('#tab-random').click();
        await s.page.waitForFunction(() => /^[A-Z]/.test(document.getElementById('scramble')?.textContent ?? ''), undefined, { timeout: 60_000 });
        const random = await s.page.evaluate(() => ({ status: document.getElementById('status')!.className, preview: document.querySelectorAll('#preview .sticker').length }));
        seen[name] = { afterRescan, afterClear, invalid, reset, random };
        expect(afterRescan).toEqual({ filled: 5, reviewHidden: true });
        expect(afterClear).toBe(0);
        expect(invalid.bad).toBe('status bad');
        expect(invalid.errors.length).toBeGreaterThan(0);
        expect(invalid.generate).toBe(true);
        expect(reset).toBe('status ok');
        expect(random).toEqual({ status: 'status ok', preview: 54 });
        expect(s.errors.filter((e) => !(name === 'upstream' && UPSTREAM_404.test(e))), name).toEqual([]);
        await s.page.context().close();
      }
      if (upstream) expect(seen.cubevision).toEqual(seen.upstream);
    });

    it('P6: Solve tab — every solver setting and the beginner method give the same plans and step guidance as upstream; typed / random / painted input', async () => {
      const scramble = "D2 F' R2 U L2 B' R D' F2 U' L B2 R' U2 F";
      const start = solvedState();
      const scrambled = applyMoves(start, scramble);
      const variants: [string, (p: Page) => Promise<void>][] = [
        ['default', async () => {}],
        ['cross=advanced', (p) => pickSetting(p, 'cross', 'advanced')],
        ['f2l=advanced', (p) => pickSetting(p, 'f2l', 'advanced')],
        ['oll=full', (p) => pickSetting(p, 'oll', 'full')],
        ['pll=full', (p) => pickSetting(p, 'pll', 'full')],
        ['crossColors=all', async (p) => {
          for (const c of ['W', 'Y', 'G', 'B', 'R', 'O']) await pickSetting(p, 'crossColors', c, true);
        }],
        ['method=beginner', async (p) => {
          await openSettings(p);
          await p.selectOption('#solve-method', 'beginner');
        }],
        ['method=beginner, cross Y, all faster', async (p) => {
          await openSettings(p);
          await p.selectOption('#solve-method', 'beginner');
          await pickSetting(p, 'crossColor', 'Y');
          for (const k of ['corners', 'topCross', 'topEdges', 'topCorners', 'cornerTwist']) await pickSetting(p, k, 'faster');
        }],
      ];
      const seen: Record<string, Record<string, unknown>> = {};
      for (const [name, url] of apps()) {
        seen[name] = {};
        const s = await open(browser, `${url}#solve&scramble=${encodeURIComponent(scramble)}`);
        for (const [variant, apply] of variants) {
          await s.page.evaluate(() => localStorage.clear());
          await s.page.reload();
          await settledPlan(s.page);
          await apply(s.page);
          const plan = await settledPlan(s.page);
          let st = scrambled;
          for (const step of plan.steps) st = applyMoves(st, step.alg);
          expect(solvedAnyOrientation(st), `${name} ${variant}`).toBe(true);
          if (!variant.startsWith('method=beginner')) checkPlan(FACES.map((f) => scrambled[f].join('')).join(''), { ...plan, scramble });
          // The step card of every step: case, what to look for, recognition tips, move chips. Read
          // in step-by-step mode: in whole-solve mode a step without moves hands the card on to the
          // next step as the viewer settles (upstream behaviour, timing-dependent).
          await s.page.locator('#solve-mode-step').click();
          const cards = [];
          for (let i = 0; i < plan.steps.length; i++) {
            await s.page.locator('#solve-steps li button').nth(i).click();
            // the card is filled in asynchronously after the click: read it once it shows this step
            await s.page
              .waitForFunction((title) => document.getElementById('solve-now-title')?.textContent === title, plan.steps[i].title, { timeout: 5000 })
              .catch(async () => {
                throw new Error(`${name} ${variant} step ${i}: card shows "${await s.page.locator('#solve-now-title').innerText()}", list says "${plan.steps[i].title}"`);
              });
            cards.push(await s.page.evaluate(() => ({
              title: document.getElementById('solve-now-title')!.textContent,
              case: document.getElementById('solve-now-case')!.textContent,
              hint: document.getElementById('solve-now-hint')!.textContent,
              tips: [...document.querySelectorAll('#solve-now-tips li')].map((li) => li.textContent),
              toks: [...document.querySelectorAll('#solve-toks .lp-tok')].map((b) => b.textContent),
            })));
          }
          seen[name][variant] = { plan, cards };
        }
        // Input: a typed scramble (Apply) gives the same plan as the link did.
        await s.page.evaluate(() => localStorage.clear());
        await s.page.goto(`${url}#solve`);
        await s.page.reload(); // a hash change alone keeps the last variant's method in the page
        await settledPlan(s.page);
        await s.page.locator('#solve-scramble-in').fill(scramble);
        await s.page.locator('#solve-scramble-form button[type=submit]').click();
        const typed = await settledPlan(s.page);
        expect(typed.steps).toEqual((seen[name].default as { plan: Plan }).plan.steps);
        // Input: Random cube — a 20-move scramble and a plan that solves it.
        await s.page.locator('#solve-btn-random').click();
        await s.page.waitForFunction((sc) => (document.getElementById('solve-scramble-in') as HTMLInputElement).value !== sc, scramble);
        const random = await settledPlan(s.page);
        let rs = applyMoves(start, random.scramble);
        expect(random.scramble.split(' ')).toHaveLength(20);
        for (const step of random.steps) rs = applyMoves(rs, step.alg);
        expect(solvedAnyOrientation(rs)).toBe(true);
        // Input: paint the cube — an impossible cube is explained and not solved; Solved resets it.
        if (await s.page.locator('#solve-cube-panel').isHidden()) await s.page.locator('#solve-btn-cube').click();
        await s.page.locator('#solve-btn-solved').click();
        await s.page.locator('#solve-palette .swatch[data-color="B"]').click();
        await s.page.locator('#solve-net .sticker:not(.center)').first().click();
        const painted = await s.page.evaluate(() => ({ status: document.getElementById('solve-status')!.className, errors: [...document.querySelectorAll('#solve-status li')].map((li) => li.textContent), summary: document.getElementById('solve-summary')!.textContent, steps: document.querySelectorAll('#solve-steps li').length }));
        expect(painted.status).toBe('status bad');
        expect(painted.errors.length).toBeGreaterThan(0);
        expect(painted.steps).toBe(0);
        seen[name].painted = painted;
        expect(s.errors.filter((e) => !(name === 'upstream' && UPSTREAM_404.test(e))), name).toEqual([]);
        await s.page.context().close();
      }
      if (upstream) expect(seen.cubevision).toEqual(seen.upstream);
    });

    it('P3: solver settings are the same as upstream and are remembered', async () => {
      for (const [name, url] of apps()) {
        const s = await open(browser, `${url}#solve&scramble=${encodeURIComponent("R U R' U'")}`);
        await s.page.evaluate(() => localStorage.clear());
        await s.page.reload();
        results[name].settings = await settingsSnapshot(s.page);
        await s.page.context().close();
      }
      if (upstream) expect(results.cubevision.settings).toEqual(results.upstream.settings);
      // a changed setting survives a reload (upstream key learn.settings.v1)
      const s = await open(browser, `${devUrl}#solve&scramble=${encodeURIComponent("R U R' U'")}`);
      await settingsSnapshot(s.page);
      await s.page.locator('#solve-btn-settings').click();
      // The radio inputs are visually hidden inside styled labels: pick an unselected option's label.
      const label = s.page.locator('#solve-settings fieldset label:has(input[type=radio]:not(:checked))').first();
      const value = await label.locator('input').getAttribute('value');
      await label.click();
      await s.page.reload();
      await settingsSnapshot(s.page);
      expect(await s.page.evaluate((v) => [...document.querySelectorAll<HTMLInputElement>('#solve-settings input:checked')].some((i) => i.value === v), value)).toBe(true);
      expect(await s.page.evaluate(() => localStorage.getItem('learn.settings.v1'))).toBeTruthy();
      expect(s.errors).toEqual([]);
    });
  });
});
