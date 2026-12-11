/** Shared helpers for the browser integration tests (tests/e2e/*.e2e.ts). */
import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jpeg from 'jpeg-js';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { expect } from 'vitest';
import { type Color, type CubeState, FACES, applyMoves, rotateFace, solvedState, statesEqual, toColorArray } from '../../upstream/rubik_solver/src/core/cube';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const TMP = path.join(os.tmpdir(), 'cubevision-e2e');
export const FIXTURES = process.env.RUBIK_SOLVER_FIXTURES ?? '';
export const UPSTREAM_APP = process.env.RUBIK_SOLVER_APP ?? '';
export const hasFixtures = !!FIXTURES && fs.existsSync(path.join(FIXTURES, 'moyu-video', 'video.json'));
export const hasUpstream = !!UPSTREAM_APP && fs.existsSync(path.join(UPSTREAM_APP, 'node_modules', 'vite'));

export function findChrome(): string | null {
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

export function writeY4m(file: string, width: number, height: number, fps: number, frames: Iterable<Uint8Array | Uint8ClampedArray>) {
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

export const RGB: Record<Color, [number, number, number]> = { W: [235, 235, 230], Y: [240, 205, 20], G: [20, 160, 70], B: [20, 70, 190], R: [190, 20, 40], O: [250, 110, 20] };
export const SYNTHETIC: Color[] = ['G', 'B', 'R', 'W', 'Y', 'W', 'O', 'G', 'B'];

/** An original synthetic clip: one stickered cube face, slightly tilted and drifting, on a grey desk. */
export function syntheticClip(): string {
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
export function fixtureClip(set: string): { file: string; faces: string[] } {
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

export interface Inject {
  abortFirst?: boolean;
  deny?: boolean;
  gumDelayMs?: number;
  failVisionWorkers?: number;
  crashVisionAfterMs?: number;
}

/** Wraps getUserMedia / Worker to record calls and inject failures. Runs before the app loads. */
export function injectScript(opts: Inject) {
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

export interface Session {
  page: Page;
  errors: string[];
  logs: string[];
}

/** Contexts opened by the current test; closed after it so no camera or scan loop outlives it. */
export const openContexts: BrowserContext[] = [];

export async function open(browser: Browser, url: string, inject: Inject = {}): Promise<Session> {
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

export type Win = {
  __cv: { gum: string[]; streams: MediaStream[]; maxInFlight: number; visionWorkers: number };
  cubevision: { vision: () => { state: string; frames: number; restarts: number; detection: boolean; lastError: string | null } };
};
export const cv = (p: Page) => p.evaluate(() => {
  const c = (window as unknown as Win).__cv;
  return { gum: c.gum, maxInFlight: c.maxInFlight, visionWorkers: c.visionWorkers };
});
export const liveTracks = (p: Page) => p.evaluate(() => (window as unknown as Win).__cv.streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === 'live').length);
export const allEnded = (p: Page) => p.waitForFunction(() => (window as unknown as Win).__cv.streams.every((st) => st.getTracks().every((t) => t.readyState === 'ended')));
export const vision = (p: Page) => p.evaluate(() => (window as unknown as Win).cubevision.vision());
export const cameraState = (p: Page) => p.locator('#cv-camera-state').innerText();
export const waitCamera = (p: Page, text: string, timeout = 20_000) => p.waitForFunction((t) => document.getElementById('cv-camera-state')?.textContent?.startsWith(t) ?? false, text, { timeout });

export async function videoAdvancing(p: Page): Promise<boolean> {
  const a = await p.evaluate(() => (document.getElementById('video') as HTMLVideoElement).currentTime);
  await p.waitForTimeout(700);
  const b = await p.evaluate(() => (document.getElementById('video') as HTMLVideoElement).currentTime);
  return b > a;
}

export async function framesAdvancing(p: Page): Promise<boolean> {
  const a = (await vision(p)).frames;
  await p.waitForTimeout(800);
  return (await vision(p)).frames > a + 1;
}

/** The 9 colours of the live reading (null for unread stickers). */
export const liveColors = (p: Page) => p.evaluate(() => [...document.querySelectorAll<HTMLElement>('#live .mini-grid span')].map((s) => /var\(--(\w)\)/.exec(s.style.background)?.[1] ?? null));

/** Click Start camera once the lazily loaded scanner module has wired its buttons. */
export async function startCamera(p: Page) {
  await p.waitForFunction(() => 'scanner' in window);
  await p.locator('#btn-camera').click();
}

// ---------------------------------------------------------------- whole-workflow helpers

export const decode = (s: string): CubeState => Object.fromEntries(FACES.map((f, i) => [f, [...s.slice(i * 9, i * 9 + 9)] as Color[]])) as CubeState;
export const solvedAnyOrientation = (s: CubeState) => {
  const a = toColorArray(s);
  return [0, 1, 2, 3, 4, 5].every((f) => a.slice(f * 9, f * 9 + 9).every((c) => c === a[f * 9 + 4]));
};

export interface ScanResult {
  cube: string;
  review: string;
  scramble: string;
  valid: boolean;
}

/** After 6 faces: the Edit tab with the review, a valid cube, and a scramble that makes it. */
export async function scanResult(p: Page, timeout: number): Promise<ScanResult> {
  await p.waitForFunction(() => document.getElementById('tab-edit')?.getAttribute('aria-selected') === 'true' && !document.getElementById('review')?.classList.contains('hidden'), undefined, { timeout });
  await p.waitForFunction(() => /^[A-Z]/.test(document.getElementById('scramble')?.textContent ?? '') && !document.getElementById('btn-solve')?.classList.contains('hidden'), undefined, { timeout: 60_000 });
  return p.evaluate(() => ({
    cube: /cube=([A-Z]{54})/.exec(location.hash)?.[1] ?? '',
    review: document.getElementById('review-summary')?.textContent ?? '',
    scramble: document.getElementById('scramble')?.textContent ?? '',
    valid: document.getElementById('status')?.classList.contains('ok') ?? false,
  }));
}

export interface Plan {
  summary: string;
  scramble: string;
  steps: { title: string; alg: string; stage: string; caseName?: string }[];
}

/** "How to solve it" → the Solve tab's plan. */
export async function solvePlan(p: Page): Promise<Plan> {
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
export function checkPlan(cube: string, plan: Plan) {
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
export function containsFaces(cube: string, faces: string[]) {
  const st = decode(cube);
  for (const seen of faces) {
    const found = FACES.some((f) => [0, 1, 2, 3].some((k) => rotateFace(st[f], k).join('') === seen));
    expect(found, `face ${seen} in ${cube}`).toBe(true);
  }
}

export async function openSettings(p: Page) {
  if (await p.locator('#solve-settings-panel').isHidden()) await p.locator('#solve-btn-settings').click();
}

/** Choose one option of a Solve setting in the settings panel (labels wrap hidden inputs). */
export async function pickSetting(p: Page, key: string, value: string, onlyIfUnchecked = false) {
  if (await p.locator('#solve-settings-panel').isHidden()) await p.locator('#solve-btn-settings').click();
  const input = p.locator(`#solve-settings input[name$="-${key}"][value="${value}"]`);
  if (onlyIfUnchecked && (await input.isChecked())) return;
  await p.locator(`#solve-settings label:has(input[name$="-${key}"][value="${value}"])`).click();
}

/** The plan once the solver has answered and the page has stopped changing it. */
export async function settledPlan(p: Page): Promise<Plan> {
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

export async function settingsSnapshot(p: Page) {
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

export function freePort(): Promise<number> {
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
export async function startUpstream(): Promise<{ url: string; proc: ChildProcess }> {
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

export const chrome = findChrome();
/** The original app has no favicon: the browser's request for one is its only 404. */
export const UPSTREAM_404 = /^console\.error: Failed to load resource: the server responded with a status of 404/;
export const chromeArgs = (clip: string) => ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${clip}`, '--enable-unsafe-swiftshader'];
