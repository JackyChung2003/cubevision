import type { Color } from '../src/core/cube';
import { t } from '../src/i18n';
import { type Capture, type ReadCubeResult, captureOf, readCube } from '../src/scan/readCube';
import { type Hint, type Turn, TurnGuide } from '../src/scan/turnHint';
import { type RGB, nameTogether } from '../src/vision/color';
import type { FaceReading } from '../src/vision/detect';
import { findDuplicate } from '../src/vision/duplicate';
import { knownFrom } from '../src/vision/follow';
import { CaptureTracker, type TrackUpdate } from '../src/vision/tracker';
// CubeVision: the camera starts and stops through CubeVision's camera layer (serialized requests,
// 640×480 fallback ladder, remembered working settings, camera picker, diagnostics), and the
// vision worker reports its health there. See docs/UPSTREAM.md.
import { bindCameraPanel, camera } from '../../../src/scanner/cameraPanel';
import { cameraOwner, claimCamera, releaseCamera } from '../../../src/camera/sharedCamera';
import { failureMessage } from '../../../src/camera/cameraController';
import { visionHealth } from '../../../src/scanner/visionHealth';

export interface ScannerHandlers {
  /** All 6 faces are in: the whole-cube reading. */
  onCube(r: ReadCubeResult): void;
  /** A face was removed (rescan or clear): the last reading no longer stands. */
  onIncomplete(): void;
}
let handlers: ScannerHandlers = { onCube() {}, onIncomplete() {} };

const colorName = (c: Color) => t(`color.${c}`);
const CSS: Record<Color, string> = { W: 'var(--W)', Y: 'var(--Y)', G: 'var(--G)', B: 'var(--B)', R: 'var(--R)', O: 'var(--O)' };
const CSS_HEX: Record<Color, string> = { W: '#ffffff', Y: '#ffd500', G: '#009b48', B: '#0046ad', R: '#b71234', O: '#ff5800' };
const PROC_MAX = 480; // longest side of the frame given to the free-hand detector
const PHOTO_TIMEOUT = 2000; // ms to look for a face in one uploaded photo before moving on

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const video = $<HTMLVideoElement>('video');
const photo = $<HTMLImageElement>('photo');
const overlay = $<HTMLCanvasElement>('overlay');
const stage = $('stage');
const placeholder = $('placeholder');
const statusEl = $('scan-status');
const perf = $('perf');
const live = $('live');
const capturedEl = $('captured');
const countEl = $('count');
const btnCamera = $<HTMLButtonElement>('btn-camera');
const btnStop = $<HTMLButtonElement>('btn-stop');

type Mode = 'idle' | 'camera' | 'photo' | 'video';
let mode: Mode = 'idle';
let stream: MediaStream | null = null;

// Captured faces, in the order they were scanned. Which face each one is gets decided at the end
// from all six centers together, so a single odd center reading cannot mislabel a face.
interface Slot {
  capture: Capture;
  /** Colours for the thumbnail: the single-face guess, replaced by the whole-cube reading. */
  colors: Color[];
  /** Sticker size in the frame, and which camera session or video it was scanned from. */
  pitch: number;
  source: number;
}
const slots: (Slot | null)[] = [null, null, null, null, null, null];
const filled = () => slots.filter(Boolean).length;

// Preview colours. Red and orange are close; telling them apart is easier with every sticker seen
// so far in view, so a face in the camera is named together with the captured ones.
const capturedRgbs = (): RGB[] => slots.flatMap((s) => s?.capture.rgbs ?? []);
const nameLive = (rgbs: RGB[]): Color[] => nameTogether([...capturedRgbs(), ...rgbs]).slice(-9);
/** Name the captured faces again, now that there is one more to compare with. */
function renameSlots() {
  const names = nameTogether(capturedRgbs());
  let k = 0;
  for (const s of slots) if (s) s.colors = names.slice(k, (k += 9));
}

// Which way to turn the cube for a face that is still missing (camera only: a recording or a
// photo cannot be turned).
const guide = new TurnGuide();
let hint: Hint | null = null;
/** The face being held is one that was scanned before. */
let dupHold = false;
const TURN_KEY: Record<Turn, string> = { x: 'scan.turnX', "x'": 'scan.turnXp', y: 'scan.turnY', "y'": 'scan.turnYp', y2: 'scan.turnY2' };
const hintText = () => (hint ? t(TURN_KEY[hint.turn]) : '');
function refreshHint() {
  hint = mode === 'camera' ? guide.next(slots.flatMap((s) => (s ? [s.colors[4]] : []))) : null;
}

// face detection
const proc = document.createElement('canvas');
const procCtx = proc.getContext('2d', { willReadFrequently: true })!;
const tracker = new CaptureTracker();
let busy = false;
let reqId = 0;
/** Worker results for requests before this one belong to an earlier picture and are dropped. */
let minReq = 0;
let last: { face: FaceReading | null; colors: Color[]; update: TrackUpdate } | null = null;
let fps = 0;
let lastFrameT = 0;

// CubeVision: the worker is made by a function so a crashed or hung worker is replaced without
// touching the camera (upstream: one `const worker`). Detection can also be switched off
// (Camera-only mode) to check the camera on its own.
const WORKER_TIMEOUT = 8000; // ms without an answer before the worker counts as hung
const MAX_RESTARTS = 3; // per minute; then detection stops and says so
let restarts: number[] = [];
let sentAt = 0;
let detection = true;
let worker: Worker | null = createVisionWorker();

function createVisionWorker(): Worker | null {
  try {
    const w = new Worker(new URL('./vision.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = onVisionMessage;
    w.onerror = (e) => {
      e.preventDefault();
      replaceVisionWorker(e.message || 'the worker script failed to load or threw');
    };
    w.onmessageerror = () => replaceVisionWorker('a worker message could not be read');
    visionHealth.started();
    return w;
  } catch (err) {
    visionHealth.failed(`could not create the worker: ${(err as Error).message}`, false);
    showDetectionFailure();
    return null;
  }
}

function replaceVisionWorker(reason: string) {
  worker?.terminate();
  worker = null;
  busy = false;
  const now = performance.now();
  restarts = restarts.filter((t) => now - t < 60_000);
  if (restarts.length >= MAX_RESTARTS) {
    visionHealth.failed(reason, false);
    showDetectionFailure();
    return;
  }
  restarts.push(now);
  visionHealth.failed(reason, true);
  worker = createVisionWorker();
  // The new worker starts afresh: give it the faces scanned so far again.
  minReq = reqId + 1;
  if (worker) sendKnown();
}

function showDetectionFailure() {
  if (mode !== 'idle') statusEl.textContent = 'Face detection stopped working; the camera keeps running. Use “Retry detection” in Camera settings.';
}

/** CubeVision: start a fresh worker after detection gave up. */
function retryDetection() {
  restarts = [];
  worker?.terminate();
  busy = false;
  worker = createVisionWorker();
  minReq = reqId + 1;
  if (worker) sendKnown();
}

function setDetection(on: boolean) {
  detection = on;
  visionHealth.setDetection(on);
  last = null;
  renderLive(null);
  if (mode !== 'idle') statusEl.textContent = on ? t('scan.looking') : 'Camera only: face detection is off.';
  if (on) tracker.reset();
}

// ---------------------------------------------------------------- sources

/** Counts camera starts and stops, so a camera that answers after it was stopped is turned off. */
let cameraSeq = 0;

async function startCamera(opts: { skipRemembered?: boolean } = {}) {
  stopAll();
  const seq = cameraSeq;
  // CubeVision: the camera is shared with the Live Cube tab; take it (that tab lets go first).
  claimCamera('scan', () => stopCamera());
  // CubeVision: upstream asks getUserMedia once for { facingMode: environment, 1280×720 ideal }.
  // CubeVision's session tries the camera's last working settings, then the preferred ones, then
  // 640×480, then no constraints (announcing any switch to another camera), and counts the camera
  // as started only once a real frame arrived.
  const r = await camera.start(video, opts);
  if (seq !== cameraSeq || r.cancelled) {
    // Stopped, or started again, while the permission prompt was open.
    if (r.ok) camera.stop();
    return;
  }
  if (!r.ok) {
    stopAll();
    setMode('idle');
    statusEl.textContent = t('scan.cameraUnavailable', { error: r.message ?? '' });
    return;
  }
  stream = camera.stream;
  setMode('camera');
}

// CubeVision: a camera that stops delivering video (unplugged, taken by another app) turns the
// scanner off with the reason, instead of freezing on the last frame.
camera.subscribe(() => {
  const s = camera.getState();
  if (mode === 'camera' && s.status === 'error') stopCamera(t('scan.cameraUnavailable', { error: failureMessage(s) }));
});

// Uploaded files: either one video, played like the camera, or photos looked at one after another.
// Each photo gets a short while to show a face; then the next one is shown.
let photos: File[] = [];
let photoIdx = 0;
let photoStart = 0;
/** The current photo is finished with (a face was found, or none turned up in time). */
let photoDone = false;
let fileUrl = '';

function fileSrc(file: File): string {
  if (fileUrl) URL.revokeObjectURL(fileUrl);
  return (fileUrl = URL.createObjectURL(file));
}

function loadFiles(files: File[]) {
  const clip = files.find((f) => f.type.startsWith('video/'));
  if (clip) return loadVideo(clip);
  const imgs = files.filter((f) => f.type.startsWith('image/'));
  if (!imgs.length) {
    statusEl.textContent = t('scan.chooseFiles');
    return;
  }
  stopAll();
  photos = imgs;
  photoIdx = -1;
  nextPhoto();
}

/** Counts pictures: each camera session, video and photo shows the cube at its own size. */
let sourceSeq = 0;

/**
 * Tell the detector which faces are scanned. They narrow down what the next one can be: which
 * colours can still fill a whole side, and how large the cube is in this camera's picture.
 */
function sendKnown() {
  const live = mode === 'camera' || mode === 'video';
  const faces = slots.flatMap((s) => (s ? [{ rgbs: s.capture.rgbs, pitch: live && s.source === sourceSeq ? s.pitch : undefined }] : []));
  worker?.postMessage({ known: knownFrom(faces) });
}

/** The picture changed completely: start detection and the steady clock afresh. */
function newPicture() {
  tracker.reset();
  sourceSeq++;
  worker?.postMessage({ reset: true });
  sendKnown();
  minReq = reqId + 1;
  last = null;
}

const photoPrefix = () => (mode === 'photo' && photos.length > 1 ? t('scan.photoPrefix', { i: photoIdx + 1, n: photos.length }) : '');

function nextPhoto() {
  if (mode !== 'photo' && photoIdx >= 0) return; // left photo mode meanwhile
  photoIdx++;
  if (photoIdx >= photos.length || filled() === 6) {
    photoDone = true;
    const n = filled();
    const seen = photos.length > 1 ? t('scan.lookedAt', { n: photos.length }) : '';
    statusEl.textContent = seen + (n === 6 ? t('scan.allDone') : t('scan.foundSome', { n }));
    return;
  }
  photoDone = false;
  photo.onload = () => {
    setMode('photo');
    newPicture();
    photoStart = performance.now();
    statusEl.textContent = photoPrefix() + t('scan.looking');
  };
  // A picture the browser cannot show (HEIC, a broken file): say so and go on to the next one.
  photo.onerror = () => {
    statusEl.textContent = (photos.length > 1 ? t('scan.photoPrefix', { i: photoIdx + 1, n: photos.length }) : '') + t('scan.noFace');
    setTimeout(nextPhoto, photos.length > 1 ? 800 : 0);
  };
  photo.src = fileSrc(photos[photoIdx]);
}

/** Turn the camera off and go back to the start screen; captured faces are kept. */
function stopCamera(message?: string) {
  if (mode !== 'camera' && !stream) return;
  stopAll();
  setMode('idle');
  statusEl.textContent = message ?? t('scan.stopped', { n: filled() });
}

function loadVideo(file: File) {
  stopAll();
  video.loop = false;
  video.src = fileSrc(file); // 'loadedmetadata' switches to video mode
  void video.play().catch(() => (statusEl.textContent = t('scan.videoUnplayable')));
}

function stopAll() {
  cameraSeq++;
  // CubeVision: release through the camera session too (cancels a start still in progress). A
  // failed start stays on show in the camera diagnostics until the next start.
  const mine = cameraOwner() === null || cameraOwner() === 'scan'; // CubeVision: never stop another tab's camera
  if (mine && camera.getState().status !== 'error') camera.stop();
  releaseCamera('scan');
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  video.pause();
  video.srcObject = null;
  if (video.getAttribute('src')) {
    video.removeAttribute('src');
    video.load();
  }
  photos = [];
  photoDone = false;
  last = null;
  guide.reset();
  hint = null;
}

function setMode(m: Mode) {
  mode = m;
  video.classList.toggle('hidden', m !== 'camera' && m !== 'video');
  photo.classList.toggle('hidden', m !== 'photo');
  placeholder.classList.toggle('hidden', m !== 'idle');
  btnCamera.textContent = t(m === 'camera' ? 'scan.restart' : 'scan.start');
  btnStop.classList.toggle('hidden', m !== 'camera');
  const { w, h } = sourceSize();
  if (w && h) stage.style.aspectRatio = `${w} / ${h}`;
  resetView();
}

function resetView() {
  last = null;
  drawOverlay(); // nothing is drawn while idle, so wipe the last frame's outline and turn hint
  perf.textContent = '';
  renderLive(null);
  if (mode !== 'idle') statusEl.textContent = t('scan.looking');
  // CubeVision: keep a detection failure or Camera-only mode visible when a picture (re)starts.
  if (mode !== 'idle' && !worker) showDetectionFailure();
  else if (mode !== 'idle' && !detection) statusEl.textContent = 'Camera only: face detection is off.';
}

function sourceSize(): { w: number; h: number; el: CanvasImageSource | null } {
  if (mode === 'camera' || mode === 'video') return { w: video.videoWidth, h: video.videoHeight, el: video };
  if (mode === 'photo') return { w: photo.naturalWidth, h: photo.naturalHeight, el: photo };
  return { w: 0, h: 0, el: null };
}

// ---------------------------------------------------------------- loop

function tick(t: number) {
  requestAnimationFrame(tick);
  const { w, h, el } = sourceSize();
  if (!el || !w || !h) return;
  if (mode === 'photo' && photoDone) return drawOverlay();
  // CubeVision: a worker that stopped answering is replaced (upstream waits forever).
  if (busy && worker && performance.now() - sentAt > WORKER_TIMEOUT) replaceVisionWorker(`no answer within ${WORKER_TIMEOUT / 1000} s`);
  if (!busy && detection && worker) {
    const k = PROC_MAX / Math.max(w, h);
    proc.width = Math.round(w * k);
    proc.height = Math.round(h * k);
    procCtx.drawImage(el, 0, 0, proc.width, proc.height);
    const data = procCtx.getImageData(0, 0, proc.width, proc.height);
    busy = true;
    reqId++;
    sentAt = performance.now();
    worker.postMessage({ id: reqId, width: proc.width, height: proc.height, buffer: data.data.buffer }, [data.data.buffer]);
  }
  drawOverlay();
}

const uncertain = (s: { margin: number; purity?: number }) => s.margin < 10 || (s.purity ?? 1) < 0.6;

// CubeVision: a named handler, attached to each worker created by createVisionWorker().
function onVisionMessage(e: MessageEvent) {
  busy = false;
  const { id, face, ms } = e.data as { id: number; face: FaceReading | null; ms: number };
  visionHealth.frame(ms);
  if (mode === 'idle' || id < minReq || (mode === 'photo' && photoDone) || !detection) return;
  const now = performance.now();
  if (lastFrameT) fps = 0.8 * fps + 0.2 * (1000 / (now - lastFrameT));
  lastFrameT = now;
  perf.textContent = `${ms.toFixed(0)} ms/frame · ${fps.toFixed(0)} fps`;
  const update = tracker.update(face, now);
  const colors = face ? nameLive(face.stickers.map((s) => s.rgb)) : [];
  last = { face, colors, update };
  renderLive(face ? colors : null, face?.stickers.map(uncertain));
  renderStatus(face, colors, update);
  if (update.capture) {
    const capture = captureOf(update.capture);
    const dup = findDuplicate(capture, slots.map((s) => s?.capture));
    const idx = slots.indexOf(null);
    if (dup < 0 && idx >= 0) {
      slots[idx] = { capture, colors: update.capture.colors, pitch: update.capture.placement.pitch, source: sourceSeq };
      onCapture();
    }
    if (mode === 'camera') {
      // The face in front of the camera is known now: point to one that is still missing.
      const seen = slots[dup >= 0 ? dup : idx];
      if (seen) guide.see(seen.colors[4]);
      refreshHint();
    }
    dupHold = dup >= 0;
    if (mode === 'camera') renderStatus(face, colors, update); // with the new hint
    else if (dupHold) statusEl.textContent = duplicateText();
  }
  if (mode === 'photo' && (update.capture || now - photoStart > PHOTO_TIMEOUT)) {
    photoDone = true;
    if (!update.capture) statusEl.textContent = photoPrefix() + t('scan.noFace');
    setTimeout(nextPhoto, photos.length > 1 ? 800 : 0);
  }
}

// ---------------------------------------------------------------- UI

/** "Already scanned", with the turn toward a missing face when one is known. */
function duplicateText(): string {
  if (mode === 'photo') return photoPrefix() + t('scan.duplicate');
  return hint ? `${t('scan.duplicate')} ${hintText()}` : t('scan.duplicateTurn');
}

function renderStatus(face: FaceReading | null, colors: Color[], u: TrackUpdate) {
  const pre = photoPrefix();
  if (u.status !== 'captured') dupHold = false;
  if (dupHold) return void (statusEl.textContent = duplicateText());
  if (!face) statusEl.textContent = pre + t('scan.looking');
  else if (u.status === 'steadying') statusEl.textContent = pre + t('scan.reading', { color: colorName(colors[4]) });
  else if (u.status === 'captured') {
    const color = colorName(colors[4]);
    if (hint) statusEl.textContent = `${t('scan.captured', { color })} ${hintText()}`;
    else statusEl.textContent = pre + t(mode === 'photo' ? 'scan.captured' : 'scan.capturedNext', { color });
  }
}

function miniFace(colors: Color[] | null, unsure: boolean[] = []): HTMLElement {
  const g = document.createElement('div');
  g.className = 'mini-grid';
  for (let i = 0; i < 9; i++) {
    const c = document.createElement('span');
    if (colors) {
      c.style.background = CSS[colors[i]];
      if (unsure[i]) c.classList.add('uncertain');
    }
    g.append(c);
  }
  return g;
}

function renderLive(colors: Color[] | null, unsure: boolean[] = []) {
  live.replaceChildren(miniFace(colors, unsure));
}

function renderCaptured() {
  capturedEl.replaceChildren();
  slots.forEach((s, i) => {
    const slot = document.createElement('button');
    slot.className = 'slot';
    slot.append(miniFace(s?.colors ?? null));
    slot.title = t(s ? 'scan.rescan' : 'scan.notYet', { i: i + 1 });
    slot.classList.toggle('filled', !!s);
    slot.disabled = !s;
    slot.onclick = () => {
      slots[i] = null;
      sendKnown();
      tracker.reset();
      refreshHint();
      renderCaptured();
      handlers.onIncomplete();
    };
    if (s?.capture.strip) slot.classList.add('has-strip');
    capturedEl.append(slot);
  });
  countEl.textContent = t('scan.count', { n: filled() });
}

let audio: AudioContext | null = null;
function onCapture() {
  sendKnown();
  renameSlots();
  renderCaptured();
  if (filled() === 6) {
    if (mode === 'video') {
      video.pause();
      statusEl.textContent = t('scan.allDone');
    } else if (mode === 'camera') stopCamera(t('scan.allDoneStopped'));
    runReview();
  }
  navigator.vibrate?.(60);
  try {
    audio ??= new AudioContext();
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.08, audio.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.15);
    o.connect(g).connect(audio.destination);
    o.start();
    o.stop(audio.currentTime + 0.16);
  } catch {
    /* no audio */
  }
}

function drawOverlay() {
  const rect = overlay.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  if (overlay.width !== Math.round(rect.width * dpr) || overlay.height !== Math.round(rect.height * dpr)) {
    overlay.width = Math.round(rect.width * dpr);
    overlay.height = Math.round(rect.height * dpr);
  }
  const ctx = overlay.getContext('2d')!;
  ctx.clearRect(0, 0, overlay.width, overlay.height);
  drawDetected(ctx, dpr);
  drawHint(ctx, dpr);
}

const TURN_DIR: Record<Turn, [number, number]> = { x: [0, -1], "x'": [0, 1], y: [-1, 0], "y'": [1, 0], y2: [-1, 0] };

/** An arrow of length `len` centered on (cx, cy), pointing along (dx, dy); two heads for a half turn. */
function drawArrow(ctx: CanvasRenderingContext2D, cx: number, cy: number, [dx, dy]: [number, number], len: number, double: boolean) {
  const head = len * 0.34;
  const half = len * 0.07; // half the shaft width
  const wing = len * 0.22;
  const at = (along: number, across: number): [number, number] => [cx + dx * along - dy * across, cy + dy * along + dx * across];
  const tip = len / 2;
  const heads = double ? [tip, tip - head * 0.75] : [tip];
  const base = heads[heads.length - 1] - head;
  ctx.beginPath();
  const pts = [at(-tip, -half), at(base, -half), at(base, half), at(-tip, half)];
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  for (const h of heads) {
    const tri = [at(h, 0), at(h - head, -wing), at(h - head, wing)];
    tri.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
  }
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(2, len * 0.05);
  ctx.strokeStyle = 'rgba(0,0,0,0.75)';
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.fill();
}

/**
 * The turn toward a face that is still missing: a tag in the corner for as long as one is known,
 * and a large arrow across the face just read, sliding the way the face should go.
 */
function drawHint(ctx: CanvasRenderingContext2D, dpr: number) {
  if (!hint || mode !== 'camera') return;
  const dir = TURN_DIR[hint.turn];
  const double = hint.turn === 'y2';

  const pad = 8 * dpr;
  const h = 34 * dpr;
  ctx.font = `700 ${18 * dpr}px ui-monospace, 'SF Mono', Menlo, monospace`;
  ctx.textBaseline = 'middle';
  const textW = ctx.measureText(hint.turn).width;
  const dot = hint.color ? 14 * dpr + pad : 0;
  const w = pad + h + textW + pad + dot + pad / 2;
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  ctx.beginPath();
  ctx.roundRect(pad, pad, w, h, 8 * dpr);
  ctx.fill();
  drawArrow(ctx, pad + pad / 2 + h / 2, pad + h / 2, dir, h * 0.62, double);
  ctx.fillStyle = '#ffffff';
  ctx.fillText(hint.turn, pad + h + pad / 2, pad + h / 2 + dpr);
  if (hint.color) {
    ctx.fillStyle = CSS_HEX[hint.color];
    ctx.fillRect(pad + h + pad / 2 + textW + pad, pad + h / 2 - 7 * dpr, 14 * dpr, 14 * dpr);
  }

  const f = last?.face;
  if (!f || last!.update.status !== 'captured' || !proc.width) return;
  const k = overlay.width / proc.width;
  const pitch = (Math.hypot(f.corners[0][0] - f.corners[1][0], f.corners[0][1] - f.corners[1][1]) / 3) * k;
  const slide = ((performance.now() % 1100) / 1100 - 0.5) * pitch * 0.7;
  const [cx, cy] = f.stickers[4].center;
  ctx.globalAlpha = 0.9;
  drawArrow(ctx, cx * k + dir[0] * slide, cy * k + dir[1] * slide, dir, pitch * 2.2, double);
  ctx.globalAlpha = 1;
}

function drawDetected(ctx: CanvasRenderingContext2D, dpr: number) {
  if (!last || !proc.width) return;
  const k = overlay.width / proc.width;
  ctx.save();
  ctx.scale(k, k);
  const lw = 1 / k;
  const f = last.face;
  if (f) {
    const st = last.update.status;
    const color = st === 'captured' ? '#2ecc71' : '#ffffff';
    ctx.lineWidth = 3 * dpr * lw;
    ctx.strokeStyle = color;
    ctx.beginPath();
    f.corners.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.stroke();
    const pitch = Math.hypot(f.corners[0][0] - f.corners[1][0], f.corners[0][1] - f.corners[1][1]) / 3;
    for (const [i, s] of f.stickers.entries()) {
      ctx.beginPath();
      ctx.arc(s.center[0], s.center[1], pitch * 0.18, 0, Math.PI * 2);
      ctx.fillStyle = CSS_HEX[last.colors[i]];
      ctx.fill();
      ctx.lineWidth = 2 * dpr * lw;
      ctx.strokeStyle = s.margin < 10 ? '#ff3b30' : 'rgba(0,0,0,0.6)';
      ctx.stroke();
    }
    if (st === 'steadying') {
      const c = f.stickers[4].center;
      ctx.beginPath();
      ctx.arc(c[0], c[1], pitch * 0.42, -Math.PI / 2, -Math.PI / 2 + last.update.progress * Math.PI * 2);
      ctx.lineWidth = 4 * dpr * lw;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
    }
  }
  ctx.restore();
}

// ---------------------------------------------------------------- hand-off to the page

function runReview() {
  const r = readCube(slots.map((s) => s!.capture));
  // Thumbnails now show the whole-cube reading (centers matched one-to-one, 9 of each colour).
  slots.forEach((s, i) => (s!.colors = r.faces[i]));
  renderCaptured();
  handlers.onCube(r);
}

// ---------------------------------------------------------------- wiring

btnCamera.onclick = () => void startCamera();
btnStop.onclick = () => stopCamera();
$<HTMLInputElement>('file').onchange = (e) => {
  const input = e.target as HTMLInputElement;
  const files = [...(input.files ?? [])];
  input.value = ''; // so choosing the same files again still fires
  if (files.length) loadFiles(files);
};
stage.onclick = () => {
  if (mode === 'video' && video.ended && filled() < 6) {
    newPicture();
    void video.play();
  }
};
$('btn-clear').onclick = () => {
  tracker.reset();
  slots.fill(null);
  sendKnown();
  refreshHint();
  renderCaptured();
  handlers.onIncomplete();
};
video.addEventListener('loadedmetadata', () => {
  setMode(video.srcObject ? 'camera' : 'video');
  newPicture();
});
video.addEventListener('ended', () => {
  if (mode !== 'video' || filled() === 6) return;
  statusEl.textContent = t('scan.videoEnded', { n: filled() });
});
if (!navigator.mediaDevices?.getUserMedia) {
  btnCamera.disabled = true;
  btnCamera.title = t('scan.needsHttps');
}

/** Wire the scanner to the page. Call once; the camera only starts when the user asks. */
export function initScanner(h: ScannerHandlers) {
  handlers = h;
  resetView();
  renderCaptured();
  requestAnimationFrame(tick);
  // For automated tests / debugging.
  Object.assign(window, { scanner: { tracker, slots, get mode() { return mode; } } });
  // CubeVision: camera picker, settings, Camera-only mode, Retry and diagnostics.
  bindCameraPanel({
    start: (opts) => void startCamera(opts),
    cameraInUse: () => mode === 'camera' || camera.getState().status === 'starting',
    setDetection,
    retryDetection,
  });
}

/** Turn the camera / video off (the panel was closed); captured faces are kept. */
export function pauseScanner() {
  cameraSeq++; // a camera still waiting for permission must not start behind the closed panel
  if (mode === 'camera') stopCamera();
  else if (mode === 'video') video.pause();
  // CubeVision: the session may still be trying constraints; cancel it too.
  else if (camera.getState().status === 'starting' && cameraOwner() === 'scan') camera.stop();
}

