/**
 * Browser integration tests: the real application in headless Chrome with a fake camera.
 *
 *   npm run test:e2e
 *
 * - Uses an installed Chrome/Chromium/Edge (CHROME_PATH overrides auto-detection); skipped if none.
 * - The fake camera plays an original synthetic cube-face video generated here (Y4M), or the file in
 *   CUBEVISION_FAKE_VIDEO. No third-party footage is used or stored.
 * - Runs the real hooks, the real Vite worker factory and the real detector, against the dev server
 *   and against a production build served by `vite preview`.
 * - Any uncaught page error fails the test. Failure scenarios are injected only by wrapping browser
 *   APIs (getUserMedia, Worker) from an init script; the application code is not modified.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Browser, type BrowserContext, type Page, chromium } from 'playwright-core';
import { type PreviewServer, type ViteDevServer, build, createServer, preview } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { renderScene } from '../../src/lib/vision/testing/synthetic';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function findChrome(): string | null {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  return candidates.find((c): c is string => !!c && fs.existsSync(c)) ?? null;
}

/** Original synthetic cube-face clip (slight motion) encoded as Y4M for Chrome's fake camera. */
function syntheticVideo(): string {
  if (process.env.CUBEVISION_FAKE_VIDEO) return process.env.CUBEVISION_FAKE_VIDEO;
  const dir = path.join(os.tmpdir(), 'cubevision-e2e');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'synthetic-face.y4m');
  if (fs.existsSync(file)) return file;
  const W = 640;
  const H = 480;
  const out = fs.openSync(file, 'w');
  fs.writeSync(out, `YUV4MPEG2 W${W} H${H} F15:1 Ip A1:1 C420jpeg\n`);
  for (let f = 0; f < 12; f++) {
    const img = renderScene({
      width: W,
      height: H,
      background: [110, 104, 96],
      face: { colors: ['G', 'B', 'R', 'W', 'Y', 'W', 'O', 'G', 'B'], center: [320 + f * 2, 240], size: 210, rotationDeg: 6 },
      noise: 3,
      seed: f + 1,
    });
    const y = Buffer.alloc(W * H);
    const u = Buffer.alloc((W / 2) * (H / 2));
    const v = Buffer.alloc((W / 2) * (H / 2));
    const d = img.data;
    for (let i = 0; i < W * H; i++) y[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
    for (let yy = 0; yy < H / 2; yy++) {
      for (let xx = 0; xx < W / 2; xx++) {
        const p = (2 * yy * W + 2 * xx) * 4;
        const [r, g, b] = [d[p], d[p + 1], d[p + 2]];
        u[yy * (W / 2) + xx] = Math.max(0, Math.min(255, 128 - 0.168736 * r - 0.331264 * g + 0.5 * b));
        v[yy * (W / 2) + xx] = Math.max(0, Math.min(255, 128 + 0.5 * r - 0.418688 * g - 0.081312 * b));
      }
    }
    fs.writeSync(out, 'FRAME\n');
    fs.writeSync(out, y);
    fs.writeSync(out, u);
    fs.writeSync(out, v);
  }
  fs.closeSync(out);
  return file;
}

interface Inject {
  abortFirst?: boolean;
  workerThrows?: boolean;
  crashAfterMs?: number;
}

/** Wraps getUserMedia / Worker to record calls and inject failures. Runs before the app loads. */
function injectScript(opts: Inject) {
  const w = window as unknown as { __cv: { gum: string[]; streams: MediaStream[]; workers: number; allowWorker: boolean } };
  w.__cv = { gum: [], streams: [], workers: 0, allowWorker: !opts.workerThrows };
  const md = navigator.mediaDevices;
  const orig = md.getUserMedia.bind(md);
  md.getUserMedia = async (c?: MediaStreamConstraints) => {
    w.__cv.gum.push(JSON.stringify(c));
    if (opts.abortFirst && w.__cv.gum.length === 1) {
      await new Promise((r) => setTimeout(r, 400));
      throw new DOMException('Timeout starting video source', 'AbortError');
    }
    const s = await orig(c);
    w.__cv.streams.push(s);
    return s;
  };
  const OrigWorker = window.Worker;
  window.Worker = class extends OrigWorker {
    constructor(url: string | URL, o?: WorkerOptions) {
      if (!w.__cv.allowWorker) throw new DOMException('simulated worker construction failure', 'SecurityError');
      super(url, o);
      w.__cv.workers++;
      if (opts.crashAfterMs && w.__cv.workers === 1) setTimeout(() => this.dispatchEvent(new ErrorEvent('error', { message: 'simulated worker runtime failure' })), opts.crashAfterMs);
    }
  };
}

interface Session {
  page: Page;
  pageErrors: string[];
  logs: string[];
}

async function open(browser: Browser | BrowserContext, url: string, inject: Inject = {}): Promise<Session> {
  const context = 'newContext' in browser ? await browser.newContext({ viewport: { width: 1600, height: 1000 } }) : browser;
  const page = await context.newPage();
  const pageErrors: string[] = [];
  const logs: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(`${e.name}: ${e.message}`));
  page.on('console', (m) => {
    const t = m.text();
    if (t.startsWith('[CubeVision')) logs.push(t);
    // React reports render crashes as console errors; anything that is not our own log is unexpected.
    else if (m.type() === 'error') pageErrors.push(`console.error: ${t}`);
  });
  await page.addInitScript(injectScript, inject);
  await page.goto(url);
  return { page, pageErrors, logs };
}

const meta = (p: Page) => p.locator('.camera-panel .panel-meta').innerText();
const waitMeta = (p: Page, text: string, timeout = 20_000) =>
  p.waitForFunction((t) => document.querySelector('.camera-panel .panel-meta')?.textContent?.includes(t) ?? false, text, { timeout });
const cv = (p: Page) => p.evaluate(() => (window as unknown as { __cv: { gum: string[]; workers: number } }).__cv);

async function videoAdvancing(p: Page): Promise<boolean> {
  const a = await p.evaluate(() => (document.querySelector('video') as HTMLVideoElement).currentTime);
  await p.waitForTimeout(600);
  const b = await p.evaluate(() => (document.querySelector('video') as HTMLVideoElement).currentTime);
  return b > a;
}

async function expectRealDetection(s: Session): Promise<void> {
  await waitMeta(s.page, 'Processing · face found');
  // the observation came from the real detector in the real worker
  expect(s.logs.some((l) => l.includes('worker ready'))).toBe(true);
  expect(s.logs.some((l) => l.includes('first detection response received'))).toBe(true);
  const diag = await s.page.locator('.diagnostics-panel').innerText();
  expect(diag).toMatch(/Sticker candidates\s+\d+/);
  expect(await s.page.locator('.diagnostics-panel .face-preview').first().getAttribute('aria-label')).toBe('Face colours: G B R W Y W O G B');
}

const chrome = findChrome();

describe.skipIf(!chrome)('browser integration (headless Chrome, fake camera)', () => {
  let browser: Browser;
  let dev: ViteDevServer;
  let devUrl: string;

  beforeAll(async () => {
    const video = syntheticVideo();
    dev = await createServer({ root: ROOT, configFile: path.join(ROOT, 'vite.config.ts'), logLevel: 'error', server: { port: 0, strictPort: false } });
    await dev.listen();
    devUrl = dev.resolvedUrls!.local[0];
    browser = await chromium.launch({
      executablePath: chrome!,
      headless: true,
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`],
    });
  });

  afterAll(async () => {
    await browser?.close();
    await dev?.close();
  });

  it('A: normal start — live frames, real worker, real detector responses', async () => {
    const s = await open(browser, devUrl);
    await s.page.getByRole('button', { name: 'Start camera' }).click();
    await waitMeta(s.page, 'Camera live');
    expect(await videoAdvancing(s.page)).toBe(true);
    await expectRealDetection(s);
    expect((await cv(s.page)).gum).toHaveLength(1);
    expect(s.logs.some((l) => l.includes('first video frame received'))).toBe(true);
    expect(s.pageErrors).toEqual([]);
    await s.page.close();
  });

  it('B: preferred settings time out → fallback, remembered, and used first next time', async () => {
    const s = await open(browser, devUrl, { abortFirst: true });
    await s.page.evaluate(() => localStorage.clear());
    await s.page.getByRole('button', { name: 'Start camera' }).click();
    await waitMeta(s.page, 'Camera live');
    expect(await videoAdvancing(s.page)).toBe(true);
    await expectRealDetection(s);
    const gum = (await cv(s.page)).gum.map((g) => JSON.parse(g) as { video: { width?: { ideal: number } } });
    expect(gum).toHaveLength(2);
    expect(gum[1].video.width?.ideal).toBe(640);
    expect(await s.page.locator('.camera-panel').innerText()).toMatch(/fallback constraints: Relaxed/);
    const known = await s.page.evaluate(() => localStorage.getItem('cubevision.camera.known.v1'));
    expect(JSON.parse(known!).default).toMatchObject({ width: 640, height: 480 });
    await s.page.getByRole('button', { name: 'Stop' }).click();

    // Next start on a new tab of the same browser profile: the remembered configuration is tried first.
    const t = await open(s.page.context(), devUrl);
    await t.page.getByRole('button', { name: 'Start camera' }).click();
    await waitMeta(t.page, 'Camera live');
    const next = (await cv(t.page)).gum.map((g) => JSON.parse(g) as { video: { width?: { ideal: number } } });
    expect(next).toHaveLength(1);
    expect(next[0].video.width?.ideal).toBe(640);
    expect(await t.page.locator('.camera-panel').innerText()).toMatch(/Remembered for this camera: 640×480/);
    expect(s.pageErrors).toEqual([]);
    expect(t.pageErrors).toEqual([]);
    await s.page.close();
    await t.page.close();
  });

  it('C: worker construction fails → camera stays live, scanner error, camera-only works, scanner retry works', async () => {
    const s = await open(browser, devUrl, { workerThrows: true });
    await s.page.getByRole('button', { name: 'Start camera' }).click();
    await waitMeta(s.page, 'Camera live');
    await waitMeta(s.page, 'Scanner error');
    expect(await s.page.locator('.scanner-error').innerText()).toMatch(/factory.*SecurityError: simulated worker construction failure/);
    expect(await videoAdvancing(s.page)).toBe(true);
    await s.page.getByRole('button', { name: 'Camera only' }).click();
    await waitMeta(s.page, 'Scanner disabled');
    expect(await videoAdvancing(s.page)).toBe(true);
    await s.page.getByRole('button', { name: 'Camera only' }).click();
    await s.page.evaluate(() => {
      (window as unknown as { __cv: { allowWorker: boolean } }).__cv.allowWorker = true;
    });
    await s.page.getByRole('button', { name: 'Retry scanner' }).first().click();
    await expectRealDetection(s);
    expect((await cv(s.page)).gum).toHaveLength(1); // the camera was never restarted
    expect(s.pageErrors).toEqual([]);
    await s.page.close();
  });

  it('D: worker runtime failure → only the scanner stops; retry recovers', async () => {
    const s = await open(browser, devUrl, { crashAfterMs: 2500 });
    await s.page.getByRole('button', { name: 'Start camera' }).click();
    await waitMeta(s.page, 'Camera live');
    await waitMeta(s.page, 'Scanner error');
    expect(await s.page.locator('.scanner-error').innerText()).toMatch(/runtime.*simulated worker runtime failure/);
    expect(await meta(s.page)).toContain('Camera live');
    expect(await videoAdvancing(s.page)).toBe(true);
    await s.page.getByRole('button', { name: 'Retry scanner' }).first().click();
    await waitMeta(s.page, 'Processing · face found');
    const state = await cv(s.page);
    expect(state.gum).toHaveLength(1);
    expect(state.workers).toBe(2);
    expect(s.pageErrors).toEqual([]);
    await s.page.close();
  });

  it('E: start, stop, restart, switch camera, pause/resume, navigate away and back', async () => {
    const s = await open(browser, devUrl);
    const p = s.page;
    await p.getByRole('button', { name: 'Start camera' }).click();
    await waitMeta(p, 'Camera live');
    await p.getByRole('button', { name: 'Stop' }).click();
    await waitMeta(p, 'Camera off');
    const stopped = await p.evaluate(() => {
      const v = document.querySelector('video') as HTMLVideoElement;
      const streams = (window as unknown as { __cv: { streams: MediaStream[] } }).__cv.streams;
      return { src: v.srcObject, ended: streams.every((st) => st.getTracks().every((t) => t.readyState === 'ended')) };
    });
    expect(stopped.src).toBeNull();
    expect(stopped.ended).toBe(true);
    await p.getByRole('button', { name: 'Start', exact: true }).click();
    await waitMeta(p, 'Camera live');
    await waitMeta(p, 'Processing · face found');
    const deviceId = await p.locator('.settings-grid select').first().locator('option').nth(1).getAttribute('value');
    await p.locator('.settings-grid select').first().selectOption(deviceId!);
    await waitMeta(p, 'Camera live');
    await waitMeta(p, 'Processing · face found');
    expect(JSON.parse((await cv(p)).gum.at(-1)!).video.deviceId).toEqual({ exact: deviceId });
    await p.getByRole('button', { name: 'Pause' }).click();
    await waitMeta(p, 'Scanner paused');
    expect(await videoAdvancing(p)).toBe(true);
    await p.getByRole('button', { name: 'Resume' }).click();
    await waitMeta(p, 'Processing · face found');
    await p.getByRole('button', { name: /Solve Analysis/ }).click();
    await p.waitForSelector('.planned-page');
    const released = await p.evaluate(() => (window as unknown as { __cv: { streams: MediaStream[] } }).__cv.streams.every((st) => st.getTracks().every((t) => t.readyState === 'ended')));
    expect(released).toBe(true);
    await p.getByRole('button', { name: 'Live Timer', exact: true }).click();
    await waitMeta(p, 'Camera off');
    await p.getByRole('button', { name: 'Start camera' }).click();
    await waitMeta(p, 'Camera live');
    await waitMeta(p, 'Processing · face found');
    expect((await cv(p)).gum).toHaveLength(4);
    expect(s.pageErrors).toEqual([]);
    await p.close();
  });

  describe('F: production build', () => {
    let server: PreviewServer;
    let url: string;
    beforeAll(async () => {
      const outDir = path.join(os.tmpdir(), 'cubevision-e2e', 'dist');
      await build({ root: ROOT, configFile: path.join(ROOT, 'vite.config.ts'), logLevel: 'error', build: { outDir, emptyOutDir: true } });
      server = await preview({ root: ROOT, configFile: path.join(ROOT, 'vite.config.ts'), logLevel: 'error', build: { outDir }, preview: { port: 0, strictPort: false } });
      url = server.resolvedUrls!.local[0];
    });
    afterAll(async () => {
      await server?.close();
    });

    it('plays the camera and loads the bundled worker', async () => {
      const s = await open(browser, url);
      const workerRequests: string[] = [];
      s.page.on('request', (r) => {
        if (r.url().includes('scanner.worker')) workerRequests.push(r.url());
      });
      await s.page.getByRole('button', { name: 'Start camera' }).click();
      await waitMeta(s.page, 'Camera live');
      expect(await videoAdvancing(s.page)).toBe(true);
      await expectRealDetection(s);
      expect(workerRequests.some((u) => /\/assets\/scanner\.worker-[\w-]+\.js$/.test(u))).toBe(true);
      expect(s.pageErrors).toEqual([]);
      await s.page.close();
    });
  });
});
