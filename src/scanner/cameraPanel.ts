/**
 * CubeVision camera controls: camera picker, state, Retry, and a collapsible "Camera settings &
 * diagnostics" block (resolution, frame rate, compatibility mode, Camera-only mode, remembered
 * settings, detection health, start attempts, diagnostic report).
 *
 * Mounted once per page that uses the camera: the Cube tab's Scan panel (id prefix `cv`) and the
 * Live Cube tab (prefix `lc`). Every element id is `<prefix>-<name>`. The page passes hooks that
 * (re)start the camera its own way, so its mode and status follow.
 */
import type { CameraState } from '../camera/cameraController';
import { FRAME_RATE_PRESETS, RESOLUTION_PRESETS, type CameraSettings, type ResolutionPreset } from '../camera/cameraSettings';
import { camera } from '../camera/sharedCamera';
import { buildDiagnosticReport } from '../diagnostics/diagnosticLog';
import { type VisionHealthStore, visionHealth as scannerHealth } from './visionHealth';

export { camera };

export interface ScannerHooks {
  /** (Re)start the camera through the page, so its mode and status follow. */
  start(opts?: { skipRemembered?: boolean }): void;
  /** True while this page's camera is running or starting. */
  cameraInUse(): boolean;
  setDetection(on: boolean): void;
  /** Start a fresh vision worker after detection gave up. */
  retryDetection(): void;
  /** Extra diagnostic sections for the copied report. */
  report?(): Record<string, unknown>;
  /** This page's worker health (default: the Cube tab scanner's). */
  health?: VisionHealthStore;
}

const PHASE_TEXT: Record<CameraState['phase'], string> = {
  off: 'Camera off',
  requesting: 'Requesting camera…',
  connecting: 'Connecting to the camera…',
  'waiting-frames': 'Waiting for video frames…',
  live: 'Camera live',
  failed: 'Camera failed',
};

function markup(p: string): string {
  return `
    <div class="row gap wrap cv-camera-bar">
      <label class="cv-field"><span>Camera</span><select id="${p}-camera-select" aria-label="Camera"></select></label>
      <span id="${p}-camera-state" class="muted" aria-live="polite">Camera off</span>
      <button id="${p}-retry" class="ghost small" type="button" hidden>Retry camera</button>
    </div>
    <p id="${p}-camera-notice" class="cv-notice" role="status" hidden></p>
    <details id="${p}-camera-details" class="cv-camera-details">
      <summary>Camera settings &amp; diagnostics</summary>
      <div class="cv-settings">
        <label class="cv-field"><span>Resolution</span><select id="${p}-resolution"></select></label>
        <label class="cv-field"><span>Frame rate</span><select id="${p}-fps"></select></label>
        <label class="check" title="Request only { video: true } with no camera, resolution or frame-rate constraints"><input id="${p}-compat" type="checkbox" /> Compatibility mode</label>
        <label class="check" title="Show the camera without analysing frames"><input id="${p}-camera-only" type="checkbox" /> Camera only (no detection)</label>
      </div>
      <p class="hint">Last working settings for this camera: <span id="${p}-remembered">none yet</span>. Settings that worked are tried first next time.</p>
      <div class="row gap wrap">
        <button id="${p}-try-preferred" class="ghost small" type="button">Try preferred settings</button>
        <button id="${p}-forget" class="ghost small" type="button">Reset remembered settings</button>
        <button id="${p}-retry-detection" class="ghost small" type="button" hidden>Retry detection</button>
        <button id="${p}-copy-report" class="ghost small" type="button">Copy diagnostic report</button>
      </div>
      <dl id="${p}-diag" class="cv-diag"></dl>
      <ol id="${p}-attempts" class="cv-attempts" aria-label="Camera start attempts"></ol>
    </details>`;
}

function fill(select: HTMLSelectElement, options: { value: string; label: string }[], value: string) {
  const key = options.map((o) => `${o.value}\u0000${o.label}`).join('\u0001');
  if (select.dataset.key !== key) {
    select.dataset.key = key;
    select.replaceChildren(...options.map((o) => new Option(o.label, o.value)));
  }
  select.value = value;
}

/**
 * Put the controls into `container` and wire them to `hooks`. Returns a function that stops the
 * panel's own updates (the camera itself is stopped by the page).
 */
export function mountCameraControls(container: HTMLElement, prefix: string, hooks: ScannerHooks): () => void {
  container.innerHTML = markup(prefix);
  const visionHealth = hooks.health ?? scannerHealth;
  const byId = <T extends HTMLElement>(name: string) => document.getElementById(`${prefix}-${name}`) as T | null;

  const restartIfRunning = (skipRemembered: boolean) => {
    if (hooks.cameraInUse()) hooks.start({ skipRemembered });
  };
  const apply = (patch: Partial<CameraSettings>, skipRemembered = false) => {
    camera.updateSettings(patch);
    restartIfRunning(skipRemembered);
  };

  function render() {
    const s = camera.getState();
    const h = visionHealth.get();
    const set = s.settings;
    const cams = byId<HTMLSelectElement>('camera-select');
    if (cams) {
      const known = set.deviceId && !s.devices.some((d) => d.deviceId === set.deviceId) ? [{ value: set.deviceId, label: 'Selected camera (not listed)' }] : [];
      fill(cams, [{ value: '', label: 'Default camera' }, ...s.devices.map((d) => ({ value: d.deviceId, label: d.label })), ...known], set.deviceId ?? '');
      cams.disabled = set.compatibility;
    }
    const res = byId<HTMLSelectElement>('resolution');
    if (res) {
      fill(res, RESOLUTION_PRESETS.map((p) => ({ value: p.id, label: p.label })), set.resolution);
      res.disabled = set.compatibility;
    }
    const fps = byId<HTMLSelectElement>('fps');
    if (fps) {
      fill(fps, FRAME_RATE_PRESETS.map((f) => ({ value: String(f), label: `${f} fps` })), String(set.frameRate));
      fps.disabled = set.compatibility;
    }
    const compat = byId<HTMLInputElement>('compat');
    if (compat) compat.checked = set.compatibility;
    const only = byId<HTMLInputElement>('camera-only');
    if (only) only.checked = !h.detection;

    const state = byId('camera-state');
    if (state) {
      state.textContent = PHASE_TEXT[s.phase] + (h.detection ? '' : ' · Camera only (detection off)');
      state.dataset.phase = s.phase;
    }
    const notice = byId('camera-notice');
    if (notice) {
      const text = s.phase === 'failed' ? (s.error?.message ?? '') : (s.notice ?? '');
      notice.textContent = text;
      notice.hidden = !text;
      notice.classList.toggle('bad', s.phase === 'failed');
    }
    const retry = byId<HTMLButtonElement>('retry');
    if (retry) retry.hidden = s.phase !== 'failed';
    const retryDetection = byId<HTMLButtonElement>('retry-detection');
    if (retryDetection) retryDetection.hidden = h.state !== 'failed';

    const remembered = byId('remembered');
    if (remembered) {
      const r = s.remembered;
      remembered.textContent = r ? `${r.width}×${r.height}${r.frameRate ? ` @ ${Math.round(r.frameRate)} fps` : ''} (saved ${r.savedAt.slice(0, 10)})` : 'none yet';
    }
    const forget = byId<HTMLButtonElement>('forget');
    if (forget) forget.disabled = !s.remembered;

    const diag = byId('diag');
    if (diag) {
      const n = s.negotiated;
      const rows: [string, string][] = [
        ['Camera', `${PHASE_TEXT[s.phase]} (stage: ${s.stage})`],
        ['Device', n ? `${n.label}` : '—'],
        ['Negotiated', n ? `${n.width ?? '?'}×${n.height ?? '?'} @ ${n.frameRate ? Math.round(n.frameRate) : '?'} fps` : '—'],
        ['Started with', s.usedAttempt?.label ?? '—'],
        ['Track', s.trackState ?? '—'],
        ['Video element', s.video ? `readyState ${s.video.readyState}, ${s.video.width}×${s.video.height}` : '—'],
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
    const attempts = byId('attempts');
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
  const scheduleRender = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      render();
    });
  };

  const report = () => {
    const s = camera.getState();
    return buildDiagnosticReport(
      {
        camera: { phase: s.phase, stage: s.stage, settings: s.settings, remembered: s.remembered, negotiated: s.negotiated, usedAttempt: s.usedAttempt, trackState: s.trackState, video: s.video, notice: s.notice, error: s.error, attempts: s.attempts, devices: s.devices.length },
        detection: visionHealth.get(),
        ...(hooks.report?.() ?? {}),
      },
      { userAgent: navigator.userAgent, url: location.origin + location.pathname },
    );
  };

  byId<HTMLSelectElement>('camera-select')?.addEventListener('change', (e) => apply({ deviceId: (e.target as HTMLSelectElement).value || null }));
  byId<HTMLSelectElement>('resolution')?.addEventListener('change', (e) => apply({ resolution: (e.target as HTMLSelectElement).value as ResolutionPreset }, true));
  byId<HTMLSelectElement>('fps')?.addEventListener('change', (e) => apply({ frameRate: Number((e.target as HTMLSelectElement).value) }, true));
  byId<HTMLInputElement>('compat')?.addEventListener('change', (e) => apply({ compatibility: (e.target as HTMLInputElement).checked }));
  byId<HTMLInputElement>('camera-only')?.addEventListener('change', (e) => hooks.setDetection(!(e.target as HTMLInputElement).checked));
  byId('retry')?.addEventListener('click', () => hooks.start());
  byId('retry-detection')?.addEventListener('click', () => hooks.retryDetection());
  byId('try-preferred')?.addEventListener('click', () => hooks.start({ skipRemembered: true }));
  byId('forget')?.addEventListener('click', () => camera.forgetRemembered());
  const copy = byId<HTMLButtonElement>('copy-report');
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
  const offCamera = camera.subscribe(scheduleRender);
  const offVision = visionHealth.subscribe(scheduleRender);
  // Counters change every frame without notifications; refresh the open panel now and then.
  const timer = setInterval(() => {
    if (byId<HTMLDetailsElement>('camera-details')?.open) render();
  }, 1000);
  camera.refreshDevices();
  render();
  return () => {
    offCamera();
    offVision();
    clearInterval(timer);
  };
}

/** The Cube tab's Scan panel (prefix `cv`, container `#cv-scan-camera`). */
export function bindCameraPanel(hooks: ScannerHooks): void {
  const el = document.getElementById('cv-scan-camera');
  if (el) mountCameraControls(el, 'cv', hooks);
}
