/**
 * The Live Cube tab: webcam on the left, the exact digital cube on the right, measurements below.
 *
 * Camera: the app's one CameraController, claimed while this tab uses it (the Cube tab's scanner
 * lets go first) and released when the tab is left. Frames go to the tracking worker one at a time
 * (≤ 480 px, buffer transferred); a worker failure is replaced and never stops the camera.
 *
 * Cube state: only a validated cube from cubeStateStore is shown (scanned, painted, typed or
 * random). Without one every sticker is grey: a solved cube is never shown in its place. Tracking
 * changes only the displayed orientation, never the state.
 */
import { type CubeState } from '../../upstream/rubik_solver/src/core/cube';
import { renderNetView } from '../../upstream/rubik_solver/demo/net';
import { type CubeSnapshot, currentCube, currentValidCube, subscribeCube } from '../cube/cubeStateStore';
import { camera, cameraOwner, claimCamera, releaseCamera } from '../camera/sharedCamera';
import { failureMessage } from '../camera/cameraController';
import { diagLog } from '../diagnostics/diagnosticLog';
import { mountCameraControls } from '../scanner/cameraPanel';
import { createVisionHealth } from '../scanner/visionHealth';
import { type Quat, axisAngle, matMul, matToQuat, quatToMat } from './math';
import { PRESENTATION, CubeRenderer } from './renderer';
import type { FrameResult, TrackingEvent } from './tracker';
import type { LiveRequest } from './live.worker';

const PROC_MAX = 480;
const WORKER_TIMEOUT = 8000;
const FOV_KEY = 'cubevision.live.fov.v1';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(`lc-${id}`) as T;
const video = $<HTMLVideoElement>('video');
const overlay = $<HTMLCanvasElement>('overlay');
const stage = $('stage');
const placeholder = $('placeholder');
const statusEl = $('track-status');
const perf = $('perf');
const badge = $('pose-badge');
const viewerNote = $('viewer-note');
const btnStart = $<HTMLButtonElement>('btn-start');
const btnStop = $<HTMLButtonElement>('btn-stop');
const btnTrack = $<HTMLButtonElement>('btn-track');
const health = createVisionHealth('live tracking worker');

const renderer = new CubeRenderer($<HTMLCanvasElement>('canvas'));
const proc = document.createElement('canvas');
const procCtx = proc.getContext('2d', { willReadFrequently: true })!;

let cameraOn = false;
let tracking = true;
let loaded: CubeSnapshot | null = null;
let last: FrameResult | null = null;
let manual: Quat = PRESENTATION;
let frozen = false;
let busy = false;
let sentAt = 0;
let reqId = 0;
let events: (TrackingEvent & { at: string })[] = [];
const times = { answered: [] as number[], workerMs: [] as number[], detectMs: [] as number[], poseMs: [] as number[], latency: [] as number[] };
let restarts: number[] = [];

// ---------------------------------------------------------------- worker (isolated)

let worker: Worker | null = null; // created at the end of this module, once everything it uses exists

function createWorker(): Worker | null {
  try {
    const w = new Worker(new URL('./live.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = onResult;
    w.onerror = (e) => {
      e.preventDefault();
      replaceWorker(e.message || 'the tracking worker failed to load or threw');
    };
    w.onmessageerror = () => replaceWorker('a tracking worker message could not be read');
    health.started();
    if (loaded) w.postMessage({ type: 'state', state: loaded.state } satisfies LiveRequest);
    w.postMessage({ type: 'fov', deg: fov() } satisfies LiveRequest);
    return w;
  } catch (err) {
    health.failed(`could not create the worker: ${(err as Error).message}`, false);
    return null;
  }
}

function replaceWorker(reason: string) {
  worker?.terminate();
  worker = null;
  busy = false;
  const now = performance.now();
  restarts = restarts.filter((t) => now - t < 60_000);
  if (restarts.length >= 3) {
    health.failed(reason, false);
    render();
    return;
  }
  restarts.push(now);
  health.failed(reason, true);
  worker = createWorker();
}

function post(m: LiveRequest, transfer: Transferable[] = []) {
  worker?.postMessage(m, transfer);
}

// ---------------------------------------------------------------- cube state

function loadCube(snap: CubeSnapshot | null) {
  loaded = snap;
  renderer.model.setState(snap ? snap.state : null);
  post({ type: 'state', state: snap ? snap.state : null });
  last = null;
  if (snap) addEvent({ kind: 'state-loaded', t: performance.now(), detail: `cube loaded (${snap.origin === 'scan' ? 'scanned' : snap.origin === 'scramble' ? 'from a scramble' : 'set up by hand'} on the ${snap.view === 'cube' ? 'Cube' : 'Solve'} tab)` }, 'state');
  renderState();
  render();
}

function renderState() {
  const text = $('state-text');
  const net = $('net');
  const latest = currentCube();
  if (!loaded) {
    net.replaceChildren();
    text.textContent =
      latest && !latest.valid
        ? 'The cube on the Cube tab is not valid yet, so nothing is shown: fix it there, then press Load scanned cube.'
        : 'No validated cube yet: scan your cube on the Cube tab (or set one up in Edit or Solve), then press Load scanned cube. Grey stickers mean unknown.';
    return;
  }
  renderNetView(net, loaded.state as CubeState);
  const when = new Date(loaded.at).toLocaleTimeString();
  const newer = latest && latest.at > loaded.at && latest.facelets !== loaded.facelets;
  text.textContent = `Valid cube loaded (${loaded.origin === 'scan' ? 'scanned' : loaded.origin === 'scramble' ? 'from a scramble' : 'set up by hand'}, ${when}).${newer ? (latest.valid ? ' A newer cube is available: press Load scanned cube.' : ' The cube on the Cube tab changed and is not valid; this one is kept.') : ''}`;
}

subscribeCube(() => renderState());

// ---------------------------------------------------------------- camera

async function startCamera(opts: { skipRemembered?: boolean } = {}) {
  claimCamera('live', () => stopCamera());
  cameraOn = true;
  render();
  const r = await camera.start(video, opts);
  if (r.cancelled) return;
  if (!r.ok) {
    cameraOn = false;
    releaseCamera('live');
    statusEl.textContent = `Camera unavailable: ${r.message ?? ''}`;
    render();
    return;
  }
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (w && h) stage.style.aspectRatio = `${w} / ${h}`;
  post({ type: 'reset' });
  render();
}

function stopCamera() {
  cameraOn = false;
  if (camera.getState().status !== 'idle') camera.stop();
  releaseCamera('live');
  busy = false;
  last = null;
  drawOverlay();
  render();
}

camera.subscribe(() => {
  const s = camera.getState();
  if (cameraOn && s.status === 'error') {
    cameraOn = false;
    releaseCamera('live');
    statusEl.textContent = `Camera unavailable: ${failureMessage(s)}`;
  }
  render();
});

// ---------------------------------------------------------------- frame loop

function tick() {
  requestAnimationFrame(tick);
  if (!visible) return;
  const live = cameraOn && camera.getState().status === 'active' && video.videoWidth > 0;
  if (busy && worker && performance.now() - sentAt > WORKER_TIMEOUT) replaceWorker(`no answer within ${WORKER_TIMEOUT / 1000} s`);
  if (live && tracking && health.get().detection && worker && !busy) {
    const k = PROC_MAX / Math.max(video.videoWidth, video.videoHeight);
    proc.width = Math.round(video.videoWidth * Math.min(1, k));
    proc.height = Math.round(video.videoHeight * Math.min(1, k));
    procCtx.drawImage(video, 0, 0, proc.width, proc.height);
    const data = procCtx.getImageData(0, 0, proc.width, proc.height);
    busy = true;
    sentAt = performance.now();
    post({ type: 'frame', id: ++reqId, width: proc.width, height: proc.height, buffer: data.data.buffer, t: sentAt }, [data.data.buffer]);
  }
  drawOverlay();
  if (performance.now() - lastPanel > 250) {
    lastPanel = performance.now();
    renderMetrics();
  }
}
let lastPanel = 0;

function onResult(e: MessageEvent) {
  const d = e.data as { type: string; id: number; t: number; result: FrameResult | null; error: string | null; ms: number };
  if (d.type === 'ready') return;
  busy = false;
  const now = performance.now();
  health.frame(d.ms);
  push(times.answered, now, 400);
  push(times.workerMs, d.ms);
  push(times.latency, now - d.t);
  if (d.error) {
    addEvent({ kind: 'lost', t: d.t, detail: `tracking error in the worker: ${d.error} (tracker reset)` }, 'error');
    return;
  }
  const r = d.result;
  if (!r || !cameraOn || !tracking) return;
  if (r.timing.detectMs > 0) push(times.detectMs, r.timing.detectMs);
  push(times.poseMs, r.timing.poseMs);
  last = r;
  for (const ev of r.events) addEvent(ev);
  if (!frozen && r.displayQuat && loaded) renderer.setTarget(r.displayQuat);
  render();
}

function push(list: number[], v: number, max = 240) {
  list.push(v);
  if (list.length > max) list.shift();
}

function addEvent(ev: TrackingEvent, kind: 'pose' | 'state' | 'error' = 'pose') {
  events = [{ ...ev, at: new Date().toLocaleTimeString() }, ...events].slice(0, 40);
  diagLog(kind === 'error' ? 'Worker' : 'Scanner', `live tracking: ${ev.kind}: ${ev.detail}`, undefined, ev.kind === 'lost' || ev.kind === 'state-mismatch' ? 'warn' : 'info');
}

// ---------------------------------------------------------------- drawing

function drawOverlay() {
  const rect = overlay.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  if (overlay.width !== Math.round(rect.width * dpr) || overlay.height !== Math.round(rect.height * dpr)) {
    overlay.width = Math.round(rect.width * dpr);
    overlay.height = Math.round(rect.height * dpr);
  }
  const ctx = overlay.getContext('2d')!;
  ctx.clearRect(0, 0, overlay.width, overlay.height);
  if (!last || !cameraOn || !($<HTMLInputElement>('show-overlay').checked) || !proc.width) return;
  const k = overlay.width / proc.width;
  const poly = (pts: [number, number][], color: string, dash: number[] = []) => {
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x * k, y * k) : ctx.moveTo(x * k, y * k)));
    ctx.closePath();
    ctx.setLineDash(dash);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2 * dpr;
    ctx.stroke();
    ctx.setLineDash([]);
  };
  const o = last.overlay;
  if (o.detected) poly(o.detected, 'rgba(255,255,255,0.8)', [6 * dpr, 4 * dpr]);
  if (o.outline) poly(o.outline, '#2ecc71');
  ctx.strokeStyle = 'rgba(0,200,255,0.9)';
  ctx.lineWidth = 1.5 * dpr;
  for (const [a, b] of o.edges) {
    ctx.beginPath();
    ctx.moveTo(a[0] * k, a[1] * k);
    ctx.lineTo(b[0] * k, b[1] * k);
    ctx.stroke();
  }
  ctx.fillStyle = '#ffcc00';
  for (const [x, y] of o.points) {
    ctx.beginPath();
    ctx.arc(x * k, y * k, 2.5 * dpr, 0, Math.PI * 2);
    ctx.fill();
  }
}

const STATUS_TEXT: Record<FrameResult['status'], string> = {
  'no-cube': 'No cube loaded: load a validated cube to track it',
  searching: 'Looking for the cube…',
  tracking: 'Tracking',
  stale: 'Cube lost: showing the last reliable pose',
  ambiguous: 'Pose ambiguous: showing the last reliable pose',
};

function render() {
  placeholder.classList.toggle('hidden', cameraOn);
  btnStart.textContent = cameraOn ? 'Restart camera' : 'Start camera';
  btnStop.classList.toggle('hidden', !cameraOn);
  btnTrack.textContent = tracking ? 'Stop tracking' : 'Start tracking';
  btnTrack.setAttribute('aria-pressed', String(tracking));
  const s = last?.status ?? (loaded ? 'searching' : 'no-cube');
  const trackingActive = cameraOn && tracking && health.get().detection;
  if (!statusEl.textContent?.startsWith('Camera unavailable') || cameraOn) {
    statusEl.textContent = !cameraOn ? 'Camera off' : !trackingActive ? 'Tracking off (camera only)' : health.get().state === 'failed' ? 'Tracking stopped: the tracking worker failed' : STATUS_TEXT[s];
  }
  const shown = trackingActive && loaded && last?.displayQuat ? s : 'none';
  badge.dataset.quality = shown === 'tracking' ? (last?.measurement.quality ?? 'estimated') : shown === 'none' ? 'none' : 'stale';
  badge.textContent =
    shown === 'none'
      ? loaded
        ? 'Manual orientation'
        : 'No cube'
      : shown === 'tracking'
        ? last?.measurement.quality === 'constrained'
          ? 'Pose: constrained'
          : 'Pose: estimated'
        : shown === 'stale'
          ? 'Pose: stale'
          : 'Pose: ambiguous';
  const stale = shown === 'stale' || shown === 'ambiguous';
  $('viewer').classList.toggle('lc-stale', stale);
  viewerNote.textContent = !loaded
    ? 'No validated cube loaded: stickers are grey (unknown).'
    : stale && last?.lastValidAt
      ? `Not updated for ${((performance.now() - last.lastValidAt) / 1000).toFixed(1)} s: this is the last reliable pose.`
      : shown === 'none'
        ? 'Orientation is not tracked: use Manual orientation alignment, or start the camera and tracking.'
        : '';
  viewerNote.hidden = !viewerNote.textContent;
  if (shown === 'none') renderer.setTarget(manual);
}

const median = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)] : NaN);
const p95 = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * 0.95))] : NaN);
const ms = (v: number) => (Number.isFinite(v) ? `${v.toFixed(1)} ms` : '—');

function metrics(): [string, string][] {
  const now = performance.now();
  const answered = times.answered.filter((t) => now - t < 1000).length;
  const m = last?.measurement;
  return [
    ['Processing rate', cameraOn && tracking ? `${answered} frames/s analysed` : '—'],
    ['Worker time per frame', `median ${ms(median(times.workerMs))}, p95 ${ms(p95(times.workerMs))}`],
    ['Detection / pose', `detector median ${ms(median(times.detectMs))} (runs every 6th frame while following), pose median ${ms(median(times.poseMs))}`],
    ['Frame → pose latency', `median ${ms(median(times.latency))}, p95 ${ms(p95(times.latency))} (capture to result; the display then eases over ~${renderer.smoothingMs} ms)`],
    ['Rendering rate', `${renderer.fps().toFixed(0)} frames/s`],
    ['Pose quality', m?.quality ? `${m.quality}${m.rms !== null ? `, reprojection RMS ${m.rms.toFixed(2)} px` : ''}, ${m.correspondences} sticker correspondences (${m.method === 'follow' ? 'followed from the previous pose' : 'from the detected face'})` : '—'],
    ['Visible faces', m?.facesUsed.length ? `${m.facesUsed.join(', ')}${m.faceId ? ` (detected face ${m.faceId})` : ''}` : '—'],
    ['Evidence', m?.evidence.length ? m.evidence.join('; ') : '—'],
    ['Last valid observation', last?.lastValidAt ? `${((now - last.lastValidAt) / 1000).toFixed(1)} s ago` : '—'],
    ['Cube state', m?.stateMismatch ? 'Does not match the camera: a layer was probably turned. Scan again or correct the cube.' : loaded ? 'Loaded, unchanged by tracking' : 'None loaded'],
    ['Camera intrinsics', `approximate: ${fov()}° horizontal field of view, centred principal point, no lens distortion`],
  ];
}

function renderMetrics() {
  if (!visible) return;
  $('metrics').replaceChildren(
    ...metrics().flatMap(([k, v]) => {
      const dt = document.createElement('dt');
      dt.textContent = k;
      const dd = document.createElement('dd');
      dd.textContent = v;
      return [dt, dd];
    }),
  );
  $('events').replaceChildren(
    ...events.map((e) => {
      const li = document.createElement('li');
      li.textContent = `${e.at} ${e.kind}: ${e.detail}`;
      li.dataset.kind = e.kind;
      return li;
    }),
  );
  perf.textContent = cameraOn && tracking && times.workerMs.length ? `${ms(median(times.workerMs))}/frame · ${times.answered.filter((t) => performance.now() - t < 1000).length} fps` : '';
  if (last && (last.status === 'stale' || last.status === 'ambiguous')) render();
}

// ---------------------------------------------------------------- settings

function fovStore(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(FOV_KEY) ?? '{}') as Record<string, number>;
  } catch {
    return {};
  }
}
const fovKey = () => camera.getState().settings.deviceId ?? 'default';
function fov(): number {
  const v = fovStore()[fovKey()];
  return typeof v === 'number' && v >= 30 && v <= 120 ? v : 60;
}

// ---------------------------------------------------------------- wiring

btnStart.onclick = () => void startCamera();
btnStop.onclick = () => stopCamera();
btnTrack.onclick = () => {
  tracking = !tracking;
  if (tracking) {
    post({ type: 'reset' });
    if (!cameraOn) void startCamera();
  } else {
    last = null;
    busy = false;
  }
  render();
};
$('btn-reinit').onclick = () => {
  post({ type: 'reset' });
  last = null;
  addEvent({ kind: 'reset', t: performance.now(), detail: 'tracking reinitialised by the user' });
  render();
};
$('btn-load').onclick = () => {
  const snap = currentValidCube();
  if (!snap) {
    renderState();
    return;
  }
  loadCube(snap);
};
$('btn-reset-view').onclick = () => renderer.resetView();
for (const b of document.querySelectorAll<HTMLButtonElement>('.lc-align [data-align]')) {
  b.onclick = () => {
    const a = b.dataset.align!;
    if (a === 'reset') manual = PRESENTATION;
    else {
      const axis = a[0] === 'x' ? [1, 0, 0] : a[0] === 'y' ? [0, 1, 0] : [0, 0, 1];
      const turn = axisAngle(axis as [number, number, number], (a.endsWith("'") ? 1 : -1) * (Math.PI / 2));
      manual = matToQuat(matMul(turn, quatToMat(manual)));
    }
    render();
  };
}
const fovInput = $<HTMLInputElement>('fov');
fovInput.value = String(fov());
fovInput.onchange = () => {
  const v = Number(fovInput.value);
  if (!(v >= 30 && v <= 120)) {
    fovInput.value = String(fov());
    return;
  }
  const all = fovStore();
  all[fovKey()] = v;
  try {
    localStorage.setItem(FOV_KEY, JSON.stringify(all));
  } catch {
    /* not remembered */
  }
  post({ type: 'fov', deg: v });
};
$<HTMLInputElement>('freeze').onchange = (e) => (frozen = (e.target as HTMLInputElement).checked);
$('copy-report').onclick = async () => {
  const text = JSON.stringify({ metrics: Object.fromEntries(metrics()), events, measurement: last?.measurement ?? null, status: last?.status ?? null, cube: loaded ? { facelets: loaded.facelets, origin: loaded.origin } : null, camera: camera.getState().settings }, null, 2);
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    console.info(text);
  }
};

const stopPanel = mountCameraControls($('camera-controls'), 'lc', {
  start: (opts) => void startCamera(opts),
  cameraInUse: () => cameraOn,
  setDetection: (on) => {
    health.setDetection(on);
    last = null;
    render();
  },
  retryDetection: () => {
    restarts = [];
    worker?.terminate();
    busy = false;
    worker = createWorker();
  },
  report: () => ({ liveTracking: Object.fromEntries(metrics()) }),
  health,
});
void stopPanel;

let visible = true;
worker = createWorker();
requestAnimationFrame(tick);
loadCube(currentValidCube());

// For automated tests and debugging.
Object.assign(window, {
  cubevision: {
    ...((window as unknown as { cubevision?: object }).cubevision ?? {}),
    live: {
      stickers: () => renderer.model.stickerInfo(),
      orientation: () => {
        const q = renderer.model.group.quaternion;
        return [q.x, q.y, q.z, q.w];
      },
      last: () => last,
      loaded: () => loaded && { facelets: loaded.facelets, origin: loaded.origin },
      renderFps: () => renderer.fps(),
      health: health.get,
      events: () => events,
    },
  },
});

/** The Live Cube tab was opened again. */
export function show() {
  visible = true;
  renderer.resume();
  if (!loaded) loadCube(currentValidCube());
  renderState();
  render();
}

/** Another tab was opened: release the camera and stop analysing. */
export function hide() {
  visible = false;
  if (cameraOwner() === 'live' || cameraOn) stopCamera();
  renderer.pause();
}
