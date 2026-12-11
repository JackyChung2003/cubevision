/**
 * Browser integration tests of the Live Cube tab (npm run test:e2e): the real page, renderer,
 * tracking worker and camera layer in headless Chrome. The fake camera plays synthetic clips of a
 * cube in known poses (src/live/testing/synth.ts), so the displayed orientation can be compared
 * with ground truth. This is synthetic accuracy, not physical-webcam accuracy.
 */
import fs from 'node:fs';
import path from 'node:path';
import { type Browser, type Page, chromium } from 'playwright-core';
import { type ViteDevServer, createServer } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { type CubeState, FACES, applyMoves, solvedState } from '../../upstream/rubik_solver/src/core/cube';
import { displayRotation } from '../../src/live/geometry';
import { type Quat, matToQuat, quatAngleDeg } from '../../src/live/math';
import { intrinsicsFromFov } from '../../src/live/pose';
import { poseOf } from '../../src/live/testing/poses';
import { renderCube } from '../../src/live/testing/synth';
import { FIXTURES, ROOT, TMP, allEnded, chrome, chromeArgs, hasFixtures, liveTracks, open, openContexts, scanResult, writeY4m } from './helpers';

const SCRAMBLE = "R U R' U' F2 D L2 B' U2 R";
const STATE: CubeState = applyMoves(solvedState(), SCRAMBLE);
const K = intrinsicsFromFov(640, 480, 60);
const STATIC = poseOf(25, -18, 8, 12);

/** A synthetic clip of the scrambled cube: the same pose in every frame, or a slow back-and-forth turn. */
function clip(name: string, poses: ReturnType<typeof poseOf>[]): string {
  fs.mkdirSync(TMP, { recursive: true });
  const file = path.join(TMP, `${name}.y4m`);
  if (!fs.existsSync(file)) writeY4m(file, 640, 480, 10, poses.map((pose, i) => renderCube({ K, pose, state: STATE, seed: i + 1 }).data));
  return file;
}
const MOTION = Array.from({ length: 40 }, (_, i) => {
  const s = i < 20 ? i : 40 - i; // ping-pong so the looped clip has no jump
  return poseOf(-20 + s * 2.4, -15 + s * 0.6, 5 + s * 0.4, 12);
});

type LiveWin = {
  __cv: { gum: string[]; maxInFlight: number };
  cubevision: {
    live: {
      stickers: () => { facelet: number; color: string }[];
      orientation: () => Quat;
      last: () => { status: string; measurement: { quality: string | null; facesUsed: string[] }; displayQuat: Quat | null } | null;
      loaded: () => { facelets: string; origin: string } | null;
      renderFps: () => number;
      health: () => { state: string };
      events: () => { kind: string }[];
    };
    cube: { currentValid: () => { facelets: string } | null };
  };
};
const live = <T>(p: Page, f: (l: LiveWin['cubevision']['live']) => T) => p.evaluate((src) => new Function('l', `return (${src})(l)`)((window as unknown as LiveWin).cubevision.live), f.toString()) as Promise<T>;
const facelets = (s: CubeState) => FACES.map((f) => s[f].join('')).join('');

/** No subsystem reported a failure (worker failures and errors are logged, not thrown). */
function expectHealthy(logs: string[], errors: string[]) {
  expect(errors).toEqual([]);
  expect(logs.filter((l) => /failed|error/i.test(l) && !/no answer/i.test(l))).toEqual([]);
}

describe.skipIf(!chrome)('Live Cube in headless Chrome', () => {
  let dev: ViteDevServer;
  let url: string;
  beforeAll(async () => {
    dev = await createServer({ root: ROOT, configFile: path.join(ROOT, 'vite.config.ts'), logLevel: 'error', server: { port: 0, strictPort: false } });
    await dev.listen();
    url = dev.resolvedUrls!.local[0];
  });
  afterAll(async () => {
    await dev?.close();
  });
  afterEach(async () => {
    await Promise.all(openContexts.splice(0).map((c) => c.close().catch(() => undefined)));
  });

  describe('static synthetic cube (known pose)', () => {
    let browser: Browser;
    beforeAll(async () => {
      browser = await chromium.launch({ executablePath: chrome!, headless: true, args: chromeArgs(clip('live-static', Array.from({ length: 10 }, () => STATIC))) });
    });
    afterAll(async () => {
      await browser?.close();
    });

    it('L1: the tab is in the navigation; without a validated cube every sticker is grey, not a solved cube', async () => {
      const s = await open(browser, `${url}#live`);
      await s.page.waitForFunction(() => !!(window as unknown as LiveWin).cubevision?.live);
      const nav = await s.page.locator('nav.tabs a').allInnerTexts();
      expect(nav.slice(0, 6)).toEqual(['Cube', 'Solve', 'Live Cube', 'Learn', 'Algorithms', 'Timer']);
      expect(await s.page.title()).toBe('Live Cube · CubeVision');
      const stickers = await live(s.page, (l) => l.stickers());
      expect(stickers).toHaveLength(54);
      expect(stickers.every((x) => x.color === 'unknown')).toBe(true);
      expect(await s.page.locator('#lc-pose-badge').innerText()).toBe('No cube');
      expect(await s.page.locator('#lc-viewer-note').innerText()).toMatch(/No validated cube/);
      expect(await s.page.locator('#lc-state-text').innerText()).toMatch(/No validated cube yet/);
      expectHealthy(s.logs, s.errors);
    });

    it('L2–L3: renders exactly the validated cube, then tracks the camera’s cube and shows its orientation', async () => {
      const s = await open(browser, `${url}#solve&scramble=${encodeURIComponent(SCRAMBLE)}`);
      await s.page.waitForFunction(() => (window as unknown as LiveWin).cubevision.cube.currentValid() !== null);
      await s.page.evaluate(() => (location.hash = '#live'));
      await s.page.waitForFunction(() => !!(window as unknown as LiveWin).cubevision?.live);
      await s.page.locator('#lc-btn-load').click();
      const loaded = await live(s.page, (l) => l.loaded());
      expect(loaded?.facelets).toBe(facelets(STATE));
      const stickers = await live(s.page, (l) => l.stickers());
      for (const st of stickers) expect(st.color).toBe(STATE[FACES[Math.floor(st.facelet / 9)]][st.facelet % 9]);
      expect(await s.page.locator('#lc-state-text').innerText()).toMatch(/Valid cube loaded/);

      await s.page.locator('#lc-btn-start').click();
      await s.page.waitForFunction(() => document.getElementById('lc-pose-badge')?.textContent === 'Pose: constrained', undefined, { timeout: 30_000 });
      await s.page.waitForTimeout(1500); // let the display ease in
      const truth = matToQuat(displayRotation(STATIC.R));
      const shown = await live(s.page, (l) => l.orientation());
      const err = quatAngleDeg(shown, truth);
      const last = await live(s.page, (l) => l.last());
      console.info(`[live e2e] static clip: displayed orientation ${err.toFixed(2)}° from ground truth; faces measured ${last?.measurement.facesUsed.join(',')}`);
      expect(await s.page.locator('#lc-retry').isVisible()).toBe(false);
      expect(err).toBeLessThan(5);
      expect(last?.measurement.facesUsed.length).toBeGreaterThanOrEqual(2);
      // the state is untouched by tracking
      expect((await live(s.page, (l) => l.loaded()))?.facelets).toBe(facelets(STATE));
      const metrics = await s.page.locator('#lc-metrics').innerText();
      expect(metrics).toMatch(/Processing rate\s+\d+ frames\/s analysed/);
      expect(metrics).toMatch(/Rendering rate\s+\d+ frames\/s/);
      expect(await live(s.page, (l) => l.renderFps())).toBeGreaterThan(5);
      fs.mkdirSync(TMP, { recursive: true });
      await s.page.locator('#page-live').screenshot({ path: path.join(TMP, 'live-cube-tracking.png') });
      // mouse orbit moves the view only: orientation target and state unchanged
      const box = (await s.page.locator('#lc-canvas').boundingBox())!;
      await s.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await s.page.mouse.down();
      await s.page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2 + 40, { steps: 8 });
      await s.page.mouse.up();
      expect(quatAngleDeg(await live(s.page, (l) => l.orientation()), truth)).toBeLessThan(5);
      expect((await live(s.page, (l) => l.loaded()))?.facelets).toBe(facelets(STATE));
      await s.page.locator('#lc-btn-reset-view').click();
      expectHealthy(s.logs, s.errors);
      expect(await live(s.page, (l) => l.health().state)).toBe('running');
    });

    it('L4: one camera at a time — tabs hand it over and release it; leaving the tab stops it', async () => {
      const s = await open(browser, `${url}#live`);
      await s.page.waitForFunction(() => !!(window as unknown as LiveWin).cubevision?.live);
      await s.page.locator('#lc-btn-start').click();
      await s.page.waitForFunction(() => document.getElementById('lc-camera-state')?.textContent?.startsWith('Camera live') ?? false, undefined, { timeout: 20_000 });
      expect(await liveTracks(s.page)).toBe(1);
      await s.page.evaluate(() => (location.hash = '#scan'));
      await allEnded(s.page);
      await s.page.waitForFunction(() => 'scanner' in window);
      await s.page.locator('#btn-camera').click();
      await s.page.waitForFunction(() => document.getElementById('cv-camera-state')?.textContent?.startsWith('Camera live') ?? false, undefined, { timeout: 20_000 });
      expect(await liveTracks(s.page)).toBe(1);
      await s.page.evaluate(() => (location.hash = '#live'));
      await allEnded(s.page);
      await s.page.locator('#lc-btn-start').click();
      await s.page.waitForFunction(() => document.getElementById('lc-camera-state')?.textContent?.startsWith('Camera live') ?? false, undefined, { timeout: 20_000 });
      expect(await liveTracks(s.page)).toBe(1);
      expect((await s.page.evaluate(() => (window as unknown as LiveWin).__cv)).maxInFlight).toBe(1);
      await s.page.evaluate(() => (location.hash = '#solve'));
      await allEnded(s.page);
      expectHealthy(s.logs, s.errors);
    });

    it('L5: Cube tab — the scramble viewer never shows a solved cube in place of an unfinished or invalid one', async () => {
      const s = await open(browser, `${url}#cube`);
      await s.page.waitForFunction(() => document.getElementById('btn-generate')?.textContent !== 'Loading solver…');
      await s.page.locator('#tab-edit').click();
      await s.page.locator('#btn-solved').click();
      await s.page.locator('#palette .swatch[data-color="R"]').click();
      await s.page.locator('#net .sticker:not(.center)').first().click();
      expect(await s.page.locator('#cv-player-note').innerText()).toMatch(/not valid/);
      expect(await s.page.locator('#player').getAttribute('class')).toMatch(/cv-player-stale/);
      expect(await s.page.locator('#cv-btn-live').isVisible()).toBe(false);
      await s.page.locator('#btn-solved').click();
      // a solved cube is the one cube the scramble-less viewer already shows correctly
      expect(await s.page.locator('#cv-player-note').isHidden()).toBe(true);
      expect(await s.page.locator('#player').getAttribute('class')).not.toMatch(/cv-player-stale/);
      // paint a valid unsolved cube (one U turn): dimmed until its scramble exists
      const turned = applyMoves(solvedState(), 'U');
      const solved = solvedState();
      for (const [f, face] of FACES.entries())
        for (let i = 0; i < 9; i++) {
          if (turned[face][i] === solved[face][i]) continue;
          await s.page.locator(`#palette .swatch[data-color="${turned[face][i]}"]`).click();
          await s.page.locator('#net .sticker').nth(f * 9 + i).click();
        }
      expect(await s.page.locator('#cv-player-note').innerText()).toMatch(/once its scramble is generated/);
      expect(await s.page.locator('#player').getAttribute('class')).toMatch(/cv-player-stale/);
      expect(await s.page.locator('#cv-btn-live').isVisible()).toBe(true);
      await s.page.locator('#btn-generate').click();
      await s.page.waitForFunction(() => document.getElementById('cv-player-note')?.hidden === true);
      expect(await s.page.locator('#scramble').innerText()).toMatch(/^[URFDLB]/);
      expect(await s.page.locator('#player').getAttribute('class')).not.toMatch(/cv-player-stale/);
      expectHealthy(s.logs, s.errors);
    });
  });

  describe('moving synthetic cube', () => {
    let browser: Browser;
    beforeAll(async () => {
      browser = await chromium.launch({ executablePath: chrome!, headless: true, args: chromeArgs(clip('live-motion', MOTION)) });
    });
    afterAll(async () => {
      await browser?.close();
    });

    it('L6: follows a turning cube: every displayed orientation is close to one the clip actually shows', async () => {
      const s = await open(browser, `${url}#solve&scramble=${encodeURIComponent(SCRAMBLE)}`);
      await s.page.waitForFunction(() => (window as unknown as LiveWin).cubevision.cube.currentValid() !== null);
      await s.page.evaluate(() => (location.hash = '#live'));
      await s.page.waitForFunction(() => !!(window as unknown as LiveWin).cubevision?.live);
      await s.page.locator('#lc-btn-load').click();
      await s.page.locator('#lc-btn-start').click();
      await s.page.waitForFunction(() => (window as unknown as LiveWin).cubevision.live.last()?.status === 'tracking', undefined, { timeout: 30_000 });
      const truths = MOTION.map((p) => matToQuat(displayRotation(p.R)));
      const errors: number[] = [];
      let tracking = 0;
      for (let i = 0; i < 40; i++) {
        await s.page.waitForTimeout(100);
        const last = await live(s.page, (l) => l.last());
        if (last?.status !== 'tracking' || !last.displayQuat) continue;
        tracking++;
        errors.push(Math.min(...truths.map((t) => quatAngleDeg(last.displayQuat!, t))));
      }
      errors.sort((a, b) => a - b);
      console.info(`[live e2e] motion clip: tracking in ${tracking}/40 samples; distance to the nearest true orientation median ${errors[errors.length >> 1]?.toFixed(2)}°, max ${errors.at(-1)?.toFixed(2)}°`);
      expect(tracking).toBeGreaterThanOrEqual(30);
      expect(errors.at(-1)!).toBeLessThan(6);
      expect((await live(s.page, (l) => l.events())).some((e) => e.kind === 'state-mismatch')).toBe(false);
      await s.page.locator('#page-live').screenshot({ path: path.join(TMP, 'live-cube-motion.png') });
      expectHealthy(s.logs, s.errors);
    });
  });

  describe.skipIf(!hasFixtures)('scanned cube hand-off (real photos)', () => {
    let browser: Browser;
    beforeAll(async () => {
      browser = await chromium.launch({ executablePath: chrome!, headless: true, args: chromeArgs(clip('live-static', [STATIC])) });
    });
    afterAll(async () => {
      await browser?.close();
    });

    it('L7: six faces scanned before the solver is ready: scramble follows when it is; Live Cube shows the exact cube at once', async () => {
      const s = await open(browser, `${url}#scan`);
      // hold the solver worker's script back so the scan finishes first
      await s.page.context().route(/solver\.worker\.ts/, async (route) => {
        await new Promise((r) => setTimeout(r, 8000));
        await route.continue();
      });
      await s.page.reload();
      await s.page.waitForFunction(() => 'scanner' in window);
      const photos = ['y', 'r', 'b', 'w', 'g', 'o'].map((f) => path.join(FIXTURES, 'moyu-stickerless', `${f}.jpg`));
      await s.page.locator('#file').setInputFiles(photos);
      await s.page.waitForFunction(() => document.getElementById('tab-edit')?.getAttribute('aria-selected') === 'true', undefined, { timeout: 60_000 });
      const early = await s.page.evaluate(() => ({ scramble: document.getElementById('scramble')!.textContent, note: document.getElementById('cv-player-note')!.textContent, live: !document.getElementById('cv-btn-live')!.classList.contains('hidden'), cube: /cube=([A-Z]{54})/.exec(location.hash)?.[1] }));
      expect(early.scramble).toBe('—');
      expect(early.note).toMatch(/solver is still loading/);
      expect(early.live).toBe(true);
      // Live Cube, before any scramble exists: the exact scanned cube
      await s.page.locator('#cv-btn-live').click();
      await s.page.waitForFunction(() => !!(window as unknown as LiveWin).cubevision?.live?.loaded());
      expect((await live(s.page, (l) => l.loaded()))?.facelets).toBe(early.cube);
      // back on the Cube tab, the scramble is generated once the solver is ready
      await s.page.evaluate(() => history.back());
      const r = await scanResult(s.page, 60_000);
      expect(r.cube).toBe(early.cube);
      expect(r.scramble).toMatch(/^[URFDLB]/);
      expect(await s.page.evaluate(() => document.getElementById('cv-player-note')!.hidden)).toBe(true);
      expectHealthy(s.logs, s.errors);
    });
  });
});
