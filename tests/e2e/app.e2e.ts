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
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jpeg from 'jpeg-js';
import { type Browser, type BrowserContext, type Page, chromium } from 'playwright-core';
import { type PreviewServer, type ViteDevServer, build, createServer, preview } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { type Color, type CubeState, FACES, applyMoves, rotateFace, solvedState, statesEqual, toColorArray } from '../../upstream/rubik_solver/src/core/cube';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TMP = path.join(os.tmpdir(), 'cubevision-e2e');
const FIXTURES = process.env.RUBIK_SOLVER_FIXTURES ?? '';
const UPSTREAM_APP = process.env.RUBIK_SOLVER_APP ?? '';
const hasFixtures = !!FIXTURES && fs.existsSync(path.join(FIXTURES, 'moyu-video', 'video.json'));
const hasUpstream = !!UPSTREAM_APP && fs.existsSync(path.join(UPSTREAM_APP, 'node_modules', 'vite'));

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

// ---------------------------------------------------------------- fake camera clips (Y4M)

function writeY4m(file: string, width: number, height: number, fps: number, frames: Iterable<Uint8Array | Uint8ClampedArray>) {
  const out = fs.openSync(file, 'w');
  fs.writeSync(out, `YUV4MPEG2 W${width} H${height} F${fps}:1 Ip A1:1 C420jpeg\n`);
  const y = Buffer.alloc(width * height);
  const u = Buffer.alloc((width / 2) * (height / 2));
  const v = Buffer.alloc((width / 2) * (height / 2));
  for (const d of frames) {
    for (let i = 0; i < width * height; i++) y[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
    for (let yy = 0; yy < height / 2; yy++) {
      for (let xx = 0; xx < width / 2; xx++) {
        const p = (2 * yy * width + 2 * xx) * 4;
        const [r, g, b] = [d[p], d[p + 1], d[p + 2]];
        u[yy * (width / 2) + xx] = Math.max(0, Math.min(255, 128 - 0.168736 * r - 0.331264 * g + 0.5 * b));
        v[yy * (width / 2) + xx] = Math.max(0, Math.min(255, 128 + 0.5 * r - 0.418688 * g - 0.081312 * b));
      }
    }
    fs.writeSync(out, 'FRAME\n');
    fs.writeSync(out, y);
    fs.writeSync(out, u);
    fs.writeSync(out, v);
  }
  fs.closeSync(out);
}

const RGB: Record<Color, [number, number, number]> = { W: [235, 235, 230], Y: [240, 205, 20], G: [20, 160, 70], B: [20, 70, 190], R: [190, 20, 40], O: [250, 110, 20] };
const SYNTHETIC: Color[] = ['G', 'B', 'R', 'W', 'Y', 'W', 'O', 'G', 'B'];

/** An original synthetic clip: one stickered cube face, slightly tilted and drifting, on a grey desk. */
function syntheticClip(): string {
  fs.mkdirSync(TMP, { recursive: true });
  const file = path.join(TMP, 'synthetic-face-v2.y4m');
  if (fs.existsSync(file)) return file;
  const W = 640;
  const H = 480;
  function* frames() {
    let seed = 7;
    const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let f = 0; f < 30; f++) {
      const d = new Uint8ClampedArray(W * H * 4);
      const cx = 320 + Math.sin(f / 5) * 6;
      const cy = 240;
      const size = 220;
      const a = (6 * Math.PI) / 180;
      const [cos, sin] = [Math.cos(a), Math.sin(a)];
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4;
          const dx = x - cx;
          const dy = y - cy;
          const u = (dx * cos + dy * sin) / size + 0.5;
          const v = (-dx * sin + dy * cos) / size + 0.5;
          let c: [number, number, number] = [118, 112, 104];
          if (u >= 0 && u < 1 && v >= 0 && v < 1) {
            c = [18, 18, 20];
            const col = Math.floor(u * 3);
            const row = Math.floor(v * 3);
            const fu = u * 3 - col;
            const fv = v * 3 - row;
            if (fu > 0.08 && fu < 0.92 && fv > 0.08 && fv < 0.92) c = RGB[SYNTHETIC[row * 3 + col]];
          }
          const n = (rand() - 0.5) * 6;
          d[i] = c[0] + n;
          d[i + 1] = c[1] + n;
          d[i + 2] = c[2] + n;
          d[i + 3] = 255;
        }
      }
      yield d;
    }
  }
  writeY4m(file, W, H, 15, frames());
  return file;
}

/** The upstream fixture video (JPEG frames, read in place) as a temporary Y4M clip. */
function fixtureClip(set: string): { file: string; faces: string[] } {
  const meta = JSON.parse(fs.readFileSync(path.join(FIXTURES, set, 'video.json'), 'utf8')) as { fps: number; frames: number; faces: string[] };
  fs.mkdirSync(TMP, { recursive: true });
  const file = path.join(TMP, `${set}.y4m`);
  const first = jpeg.decode(fs.readFileSync(path.join(FIXTURES, set, 'f_001.jpg')), { useTArray: true, formatAsRGBA: true });
  if (!fs.existsSync(file)) {
    function* frames() {
      for (let i = 1; i <= meta.frames; i++) yield jpeg.decode(fs.readFileSync(path.join(FIXTURES, set, `f_${String(i).padStart(3, '0')}.jpg`)), { useTArray: true, formatAsRGBA: true }).data;
    }
    writeY4m(file, first.width, first.height, meta.fps, frames());
  }
  return { file, faces: meta.faces };
}

// ---------------------------------------------------------------- pages

interface Inject {
  abortFirst?: boolean;
  deny?: boolean;
  gumDelayMs?: number;
  failVisionWorkers?: number;
  crashVisionAfterMs?: number;
}

/** Wraps getUserMedia / Worker to record calls and inject failures. Runs before the app loads. */
function injectScript(opts: Inject) {
  type CV = { gum: string[]; streams: MediaStream[]; inFlight: number; maxInFlight: number; visionWorkers: number; visionFailures: number };
  const w = window as unknown as { __cv: CV };
  w.__cv = { gum: [], streams: [], inFlight: 0, maxInFlight: 0, visionWorkers: 0, visionFailures: 0 };
  const md = navigator.mediaDevices;
  const orig = md.getUserMedia.bind(md);
  md.getUserMedia = async (c?: MediaStreamConstraints) => {
    const cv = w.__cv;
    cv.gum.push(JSON.stringify(c));
    cv.inFlight++;
    cv.maxInFlight = Math.max(cv.maxInFlight, cv.inFlight);
    try {
      if (opts.gumDelayMs) await new Promise((r) => setTimeout(r, opts.gumDelayMs));
      if (opts.deny) throw new DOMException('Permission denied', 'NotAllowedError');
      if (opts.abortFirst && cv.gum.length === 1) {
        await new Promise((r) => setTimeout(r, 300));
        throw new DOMException('Timeout starting video source', 'AbortError');
      }
      const s = await orig(c);
      cv.streams.push(s);
      return s;
    } finally {
      cv.inFlight--;
    }
  };
  const OrigWorker = window.Worker;
  window.Worker = class extends OrigWorker {
    constructor(url: string | URL, o?: WorkerOptions) {
      const vision = String(url).includes('vision');
      if (vision && w.__cv.visionFailures < (opts.failVisionWorkers ?? 0)) {
        w.__cv.visionFailures++;
        throw new DOMException('simulated worker construction failure', 'SecurityError');
      }
      super(url, o);
      if (!vision) return;
      w.__cv.visionWorkers++;
      if (opts.crashVisionAfterMs && w.__cv.visionWorkers === 1) setTimeout(() => this.dispatchEvent(new ErrorEvent('error', { message: 'simulated worker runtime failure' })), opts.crashVisionAfterMs);
    }
  };
}

interface Session {
  page: Page;
  errors: string[];
  logs: string[];
}

/** Contexts opened by the current test; closed after it so no camera or scan loop outlives it. */
const openContexts: BrowserContext[] = [];

async function open(browser: Browser, url: string, inject: Inject = {}): Promise<Session> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
  openContexts.push(context);
  const page = await context.newPage();
  const errors: string[] = [];
  const logs: string[] = [];
  page.on('pageerror', (e) => errors.push(`${e.name}: ${e.message}`));
  page.on('console', (m) => {
    const text = m.text();
    if (text.startsWith('[CubeVision')) logs.push(text);
    else if (m.type() === 'error') errors.push(`console.error: ${text}`);
  });
  await page.addInitScript(injectScript, inject);
  await page.goto(url);
  return { page, errors, logs };
}

type Win = {
  __cv: { gum: string[]; streams: MediaStream[]; maxInFlight: number; visionWorkers: number };
  cubevision: { vision: () => { state: string; frames: number; restarts: number; detection: boolean; lastError: string | null } };
};
const cv = (p: Page) => p.evaluate(() => {
  const c = (window as unknown as Win).__cv;
  return { gum: c.gum, maxInFlight: c.maxInFlight, visionWorkers: c.visionWorkers };
});
const liveTracks = (p: Page) => p.evaluate(() => (window as unknown as Win).__cv.streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === 'live').length);
const allEnded = (p: Page) => p.waitForFunction(() => (window as unknown as Win).__cv.streams.every((st) => st.getTracks().every((t) => t.readyState === 'ended')));
const vision = (p: Page) => p.evaluate(() => (window as unknown as Win).cubevision.vision());
const cameraState = (p: Page) => p.locator('#cv-camera-state').innerText();
const waitCamera = (p: Page, text: string, timeout = 20_000) => p.waitForFunction((t) => document.getElementById('cv-camera-state')?.textContent?.startsWith(t) ?? false, text, { timeout });

async function videoAdvancing(p: Page): Promise<boolean> {
  const a = await p.evaluate(() => (document.getElementById('video') as HTMLVideoElement).currentTime);
  await p.waitForTimeout(700);
  const b = await p.evaluate(() => (document.getElementById('video') as HTMLVideoElement).currentTime);
  return b > a;
}

async function framesAdvancing(p: Page): Promise<boolean> {
  const a = (await vision(p)).frames;
  await p.waitForTimeout(800);
  return (await vision(p)).frames > a + 1;
}

/** The 9 colours of the live reading (null for unread stickers). */
const liveColors = (p: Page) => p.evaluate(() => [...document.querySelectorAll<HTMLElement>('#live .mini-grid span')].map((s) => /var\(--(\w)\)/.exec(s.style.background)?.[1] ?? null));

/** Click Start camera once the lazily loaded scanner module has wired its buttons. */
async function startCamera(p: Page) {
  await p.waitForFunction(() => 'scanner' in window);
  await p.locator('#btn-camera').click();
}

// ---------------------------------------------------------------- whole-workflow helpers

const decode = (s: string): CubeState => Object.fromEntries(FACES.map((f, i) => [f, [...s.slice(i * 9, i * 9 + 9)] as Color[]])) as CubeState;
const solvedAnyOrientation = (s: CubeState) => {
  const a = toColorArray(s);
  return [0, 1, 2, 3, 4, 5].every((f) => a.slice(f * 9, f * 9 + 9).every((c) => c === a[f * 9 + 4]));
};

interface ScanResult {
  cube: string;
  review: string;
  scramble: string;
  valid: boolean;
}

/** After 6 faces: the Edit tab with the review, a valid cube, and a scramble that makes it. */
async function scanResult(p: Page, timeout: number): Promise<ScanResult> {
  await p.waitForFunction(() => document.getElementById('tab-edit')?.getAttribute('aria-selected') === 'true' && !document.getElementById('review')?.classList.contains('hidden'), undefined, { timeout });
  await p.waitForFunction(() => /^[A-Z]/.test(document.getElementById('scramble')?.textContent ?? '') && !document.getElementById('btn-solve')?.classList.contains('hidden'), undefined, { timeout: 60_000 });
  return p.evaluate(() => ({
    cube: /cube=([A-Z]{54})/.exec(location.hash)?.[1] ?? '',
    review: document.getElementById('review-summary')?.textContent ?? '',
    scramble: document.getElementById('scramble')?.textContent ?? '',
    valid: document.getElementById('status')?.classList.contains('ok') ?? false,
  }));
}

interface Plan {
  summary: string;
  scramble: string;
  steps: { title: string; alg: string; stage: string; caseName?: string }[];
}

/** "How to solve it" → the Solve tab's plan. */
async function solvePlan(p: Page): Promise<Plan> {
  await p.locator('#btn-solve').click();
  await p.waitForFunction(() => /\d/.test(document.getElementById('solve-summary')?.textContent ?? '') && document.querySelectorAll('#solve-steps li').length > 0, undefined, { timeout: 60_000 });
  return p.evaluate(() => ({
    summary: document.getElementById('solve-summary')!.textContent!,
    scramble: (document.getElementById('solve-scramble-in') as HTMLInputElement).value,
    steps: [...document.querySelectorAll('#solve-steps li')].map((li) => ({
      title: li.querySelector('.lp-step-title')?.textContent ?? '',
      alg: li.querySelector('.lp-step-alg')?.textContent ?? '',
      stage: /\bstage-(?!tag\b)(\w+)/.exec(li.querySelector('.stage-tag')?.className ?? '')?.[1] ?? '',
    })),
  }));
}

/** The plan solves exactly the scanned cube: the scramble reproduces it, then each step in turn. */
function checkPlan(cube: string, plan: Plan) {
  const state = decode(cube);
  expect(statesEqual(applyMoves(solvedState(), plan.scramble), state)).toBe(true);
  let st = state;
  for (const s of plan.steps) st = applyMoves(st, s.alg);
  expect(solvedAnyOrientation(st)).toBe(true);
  const stages = plan.steps.map((s) => s.stage);
  expect(stages[0]).toBe('inspection');
  expect(stages.filter((s) => s === 'cross')).toHaveLength(1);
  expect(stages.filter((s) => s === 'f2l')).toHaveLength(4);
  expect(stages).toContain('oll');
  expect(stages).toContain('pll');
}

/** Each face seen in the input appears in the reconstructed cube (in some rotation). */
function containsFaces(cube: string, faces: string[]) {
  const st = decode(cube);
  for (const seen of faces) {
    const found = FACES.some((f) => [0, 1, 2, 3].some((k) => rotateFace(st[f], k).join('') === seen));
    expect(found, `face ${seen} in ${cube}`).toBe(true);
  }
}

async function openSettings(p: Page) {
  if (await p.locator('#solve-settings-panel').isHidden()) await p.locator('#solve-btn-settings').click();
}

/** Choose one option of a Solve setting in the settings panel (labels wrap hidden inputs). */
async function pickSetting(p: Page, key: string, value: string, onlyIfUnchecked = false) {
  if (await p.locator('#solve-settings-panel').isHidden()) await p.locator('#solve-btn-settings').click();
  const input = p.locator(`#solve-settings input[name$="-${key}"][value="${value}"]`);
  if (onlyIfUnchecked && (await input.isChecked())) return;
  await p.locator(`#solve-settings label:has(input[name$="-${key}"][value="${value}"])`).click();
}

/** The plan once the solver has answered and the page has stopped changing it. */
async function settledPlan(p: Page): Promise<Plan> {
  const read = () =>
    p.evaluate(() => ({
      summary: document.getElementById('solve-summary')!.textContent!,
      scramble: (document.getElementById('solve-scramble-in') as HTMLInputElement).value,
      steps: [...document.querySelectorAll('#solve-steps li')].map((li) => ({
        title: li.querySelector('.lp-step-title')?.textContent ?? '',
        alg: li.querySelector('.lp-step-alg')?.textContent ?? '',
        stage: /\bstage-(?!tag\b)(\w+)/.exec(li.querySelector('.stage-tag')?.className ?? '')?.[1] ?? '',
        caseName: li.querySelector('.lp-step-case')?.textContent ?? '',
      })),
    }));
  let last = '';
  for (let i = 0; i < 100; i++) {
    const plan = await read();
    const key = JSON.stringify(plan);
    if (/\d/.test(plan.summary) && plan.steps.length && key === last) return plan;
    last = key;
    await p.waitForTimeout(250);
  }
  throw new Error('the Solve plan did not settle');
}

async function settingsSnapshot(p: Page) {
  await p.waitForFunction(() => (document.getElementById('solve-method') as HTMLSelectElement | null)?.options.length, undefined, { timeout: 30_000 });
  return p.evaluate(() => ({
    methods: [...(document.getElementById('solve-method') as HTMLSelectElement).options].map((o) => `${o.value}:${o.text}:${o.disabled}`),
    settings: [...document.querySelectorAll('#solve-settings fieldset')].map((f) => ({
      legend: f.querySelector('legend')?.textContent,
      options: [...f.querySelectorAll('label')].map((l) => `${(l.querySelector('input') as HTMLInputElement).value}:${l.textContent?.trim()}:${(l.querySelector('input') as HTMLInputElement).checked}`),
    })),
    chips: [...document.querySelectorAll('#solve-chips .lp-chip')].map((c) => c.textContent),
  }));
}

// ---------------------------------------------------------------- servers

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

/**
 * The original app as a production build (what its live demo serves). Its dev server is not used:
 * on upstream's locked Vite 8.3.8 the pre-bundled cubejs breaks the solver worker in dev mode.
 */
async function startUpstream(): Promise<{ url: string; proc: ChildProcess }> {
  const vite = path.join(UPSTREAM_APP, 'node_modules', 'vite', 'bin', 'vite.js');
  const built = await new Promise<number | null>((resolve) => spawn(process.execPath, [vite, 'build', '--logLevel', 'error'], { cwd: UPSTREAM_APP, stdio: 'ignore' }).on('exit', resolve));
  if (built !== 0) throw new Error(`upstream build failed (exit ${built})`);
  const port = await freePort();
  const proc = spawn(process.execPath, [vite, 'preview', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { cwd: UPSTREAM_APP, stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}/`;
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(url)).ok) return { url, proc };
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  proc.kill();
  throw new Error('upstream dev server did not start');
}

const chrome = findChrome();
/** The original app has no favicon: the browser's request for one is its only 404. */
const UPSTREAM_404 = /^console\.error: Failed to load resource: the server responded with a status of 404/;
const chromeArgs = (clip: string) => ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${clip}`, '--enable-unsafe-swiftshader'];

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
          // The step card of every step: case, what to look for, recognition tips, move chips.
          const cards = [];
          for (let i = 0; i < plan.steps.length; i++) {
            await s.page.locator('#solve-steps li button').nth(i).click();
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
