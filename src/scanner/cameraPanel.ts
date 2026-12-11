/**
 * CubeVision camera controls for the upstream Scan tab: camera picker, resolution / frame rate,
 * compatibility mode, Camera-only mode (no face detection), Retry, remembered settings and a
 * diagnostics read-out. The markup lives in index.html (ids prefixed `cv-`); the scanner
 * (demo/scan.ts) registers how to (re)start the camera and toggle detection.
 */
import { CameraController, type CameraState } from '../camera/cameraController';
import { FRAME_RATE_PRESETS, RESOLUTION_PRESETS, type CameraSettings, type ResolutionPreset } from '../camera/cameraSettings';
import { buildDiagnosticReport } from '../diagnostics/diagnosticLog';
import { visionHealth } from './visionHealth';

export const camera = new CameraController();

export interface ScannerHooks {
  /** (Re)start the camera through the scanner, so its mode and status follow. */
  start(opts?: { skipRemembered?: boolean }): void;
  /** True while the camera is running or starting in the scanner. */
  cameraInUse(): boolean;
  setDetection(on: boolean): void;
  /** Start a fresh vision worker after detection gave up. */
  retryDetection(): void;
}

let hooks: ScannerHooks | null = null;

const PHASE_TEXT: Record<CameraState['phase'], string> = {
  off: 'Camera off',
  requesting: 'Requesting camera…',
  connecting: 'Connecting to the camera…',
  'waiting-frames': 'Waiting for video frames…',
  live: 'Camera live',
  failed: 'Camera failed',
};

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T | null;

function restartIfRunning(skipRemembered: boolean) {
  if (hooks?.cameraInUse()) hooks.start({ skipRemembered });
}

function apply(patch: Partial<CameraSettings>, skipRemembered = false) {
  camera.updateSettings(patch);
  restartIfRunning(skipRemembered);
}

function fill(select: HTMLSelectElement, options: { value: string; label: string }[], value: string) {
  const key = options.map((o) => `${o.value}\u0000${o.label}`).join('\u0001');
  if (select.dataset.key !== key) {
    select.dataset.key = key;
    select.replaceChildren(...options.map((o) => new Option(o.label, o.value)));
  }
  select.value = value;
}

function describeVideo(s: CameraState): string {
  const v = s.video;
  return v ? `readyState ${v.readyState}, ${v.width}×${v.height}` : '—';
}

function render() {
  const s = camera.getState();
  const h = visionHealth.get();
  const set = s.settings;

  const cams = byId<HTMLSelectElement>('cv-camera-select');
  if (cams) {
    const known = set.deviceId && !s.devices.some((d) => d.deviceId === set.deviceId) ? [{ value: set.deviceId, label: 'Selected camera (not listed)' }] : [];
    fill(cams, [{ value: '', label: 'Default camera' }, ...s.devices.map((d) => ({ value: d.deviceId, label: d.label })), ...known], set.deviceId ?? '');
    cams.disabled = set.compatibility;
  }
  const res = byId<HTMLSelectElement>('cv-resolution');
  if (res) {
    fill(res, RESOLUTION_PRESETS.map((p) => ({ value: p.id, label: p.label })), set.resolution);
    res.disabled = set.compatibility;
  }
  const fps = byId<HTMLSelectElement>('cv-fps');
  if (fps) {
    fill(fps, FRAME_RATE_PRESETS.map((f) => ({ value: String(f), label: `${f} fps` })), String(set.frameRate));
    fps.disabled = set.compatibility;
  }
  const compat = byId<HTMLInputElement>('cv-compat');
  if (compat) compat.checked = set.compatibility;
  const only = byId<HTMLInputElement>('cv-camera-only');
  if (only) only.checked = !h.detection;

  const state = byId('cv-camera-state');
  if (state) {
    state.textContent = PHASE_TEXT[s.phase] + (h.detection ? '' : ' · Camera only (detection off)');
    state.dataset.phase = s.phase;
  }
  const notice = byId('cv-camera-notice');
  if (notice) {
    const text = s.phase === 'failed' ? (s.error?.message ?? '') : (s.notice ?? '');
    notice.textContent = text;
    notice.hidden = !text;
    notice.classList.toggle('bad', s.phase === 'failed');
  }
  const retry = byId<HTMLButtonElement>('cv-retry');
  if (retry) retry.hidden = s.phase !== 'failed';
  const retryDetection = byId<HTMLButtonElement>('cv-retry-detection');
  if (retryDetection) retryDetection.hidden = h.state !== 'failed';

  const remembered = byId('cv-remembered');
  if (remembered) {
    const r = s.remembered;
    remembered.textContent = r ? `${r.width}×${r.height}${r.frameRate ? ` @ ${Math.round(r.frameRate)} fps` : ''} (saved ${r.savedAt.slice(0, 10)})` : 'none yet';
  }
  const forget = byId<HTMLButtonElement>('cv-forget');
  if (forget) forget.disabled = !s.remembered;

  const diag = byId('cv-diag');
  if (diag) {
    const n = s.negotiated;
    const rows: [string, string][] = [
      ['Camera', `${PHASE_TEXT[s.phase]} (stage: ${s.stage})`],
      ['Device', n ? `${n.label}` : '—'],
      ['Negotiated', n ? `${n.width ?? '?'}×${n.height ?? '?'} @ ${n.frameRate ? Math.round(n.frameRate) : '?'} fps` : '—'],
      ['Started with', s.usedAttempt?.label ?? '—'],
      ['Track', s.trackState ?? '—'],
      ['Video element', describeVideo(s)],
      ['Detection', h.detection ? `worker ${h.state}, ${h.frames} frames analysed${h.lastMs !== null ? `, last ${h.lastMs.toFixed(0)} ms` : ''}${h.restarts ? `, ${h.restarts} restart(s)` : ''}` : 'off (Camera only)'],
    ];
    if (h.lastError) rows.push(['Worker error', h.lastError]);
    if (s.error?.detail) rows.push(['Camera error', `${s.error.detail.stage}: ${s.error.detail.name}: ${s.error.detail.message}${s.error.detail.constraint ? ` (constraint: ${s.error.detail.constraint})` : ''}`]);
    if (s.devicesError) rows.push(['Device list', `${s.devicesError.name}: ${s.devicesError.message}`]);
    diag.replaceChildren(
      ...rows.flatMap(([k, v]) => {
        const dt = document.createElement('dt');
        dt.textContent = k;
        const dd = document.createElement('dd');
        dd.textContent = v;
        return [dt, dd];
      }),
    );
  }
  const attempts = byId('cv-attempts');
  if (attempts) {
    attempts.replaceChildren(
      ...s.attempts.map((a) => {
        const li = document.createElement('li');
        li.textContent = `${a.outcome === 'ok' ? '✓' : a.outcome === 'failed' ? '✗' : '–'} ${a.label} (${a.durationMs} ms)${a.detail ? ` — ${a.detail.stage}: ${a.detail.name}: ${a.detail.message}` : ''}`;
        li.title = a.constraints;
        return li;
      }),
    );
  }
}

let scheduled = false;
function scheduleRender() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => {
    scheduled = false;
    render();
  });
}

function report(): string {
  const s = camera.getState();
  return buildDiagnosticReport(
    {
      camera: { phase: s.phase, stage: s.stage, settings: s.settings, remembered: s.remembered, negotiated: s.negotiated, usedAttempt: s.usedAttempt, trackState: s.trackState, video: s.video, notice: s.notice, error: s.error, attempts: s.attempts, devices: s.devices.length },
      detection: visionHealth.get(),
    },
    { userAgent: navigator.userAgent, url: location.origin + location.pathname },
  );
}

/** Wire the controls once the Scan tab's code has loaded. */
export function bindCameraPanel(h: ScannerHooks) {
  hooks = h;
  byId<HTMLSelectElement>('cv-camera-select')?.addEventListener('change', (e) => apply({ deviceId: (e.target as HTMLSelectElement).value || null }));
  byId<HTMLSelectElement>('cv-resolution')?.addEventListener('change', (e) => apply({ resolution: (e.target as HTMLSelectElement).value as ResolutionPreset }, true));
  byId<HTMLSelectElement>('cv-fps')?.addEventListener('change', (e) => apply({ frameRate: Number((e.target as HTMLSelectElement).value) }, true));
  byId<HTMLInputElement>('cv-compat')?.addEventListener('change', (e) => apply({ compatibility: (e.target as HTMLInputElement).checked }));
  byId<HTMLInputElement>('cv-camera-only')?.addEventListener('change', (e) => h.setDetection(!(e.target as HTMLInputElement).checked));
  byId('cv-retry')?.addEventListener('click', () => h.start());
  byId('cv-retry-detection')?.addEventListener('click', () => h.retryDetection());
  byId('cv-try-preferred')?.addEventListener('click', () => h.start({ skipRemembered: true }));
  byId('cv-forget')?.addEventListener('click', () => camera.forgetRemembered());
  const copy = byId<HTMLButtonElement>('cv-copy-report');
  copy?.addEventListener('click', async () => {
    const text = report();
    try {
      await navigator.clipboard.writeText(text);
      copy.textContent = 'Copied';
    } catch {
      console.info(text);
      copy.textContent = 'Clipboard blocked: report printed to the console';
    }
    setTimeout(() => (copy.textContent = 'Copy diagnostic report'), 2000);
  });
  camera.subscribe(scheduleRender);
  visionHealth.subscribe(scheduleRender);
  // Counters change every frame without notifications; refresh the open panel now and then.
  setInterval(() => {
    if (byId<HTMLDetailsElement>('cv-camera-details')?.open) render();
  }, 1000);
  camera.refreshDevices();
  render();
}
