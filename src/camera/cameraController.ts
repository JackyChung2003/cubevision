/**
 * Framework-free camera controller: binds CameraSession (serialized getUserMedia, constraint
 * fallback ladder, first-frame check) to persisted settings, the device list and the
 * last-known-working configuration of each camera. The upstream scanner (demo/scan.ts) starts and
 * stops the camera only through this controller.
 */
import { diagLog } from '../diagnostics/diagnosticLog';
import { type CameraErrorDetail, errorDetail } from './cameraErrors';
import { type CameraPhase, CameraSession, type CameraSnapshot, type VideoLike, cameraPhase } from './cameraSession';
import { type CameraSettings, loadCameraSettings, saveCameraSettings } from './cameraSettings';
import { type KnownCameraConfig, cameraKey, forgetKnownConfig, loadKnownConfig, saveKnownConfig } from './knownCameraConfigs';

export interface CameraDevice {
  deviceId: string;
  label: string;
}

export interface CameraState extends CameraSnapshot {
  phase: CameraPhase;
  devices: CameraDevice[];
  /** Failure of the device list (never affects a running camera). */
  devicesError: CameraErrorDetail | null;
  settings: CameraSettings;
  /** Last known working configuration of the selected camera. */
  remembered: KnownCameraConfig | null;
}

export interface StartResult {
  ok: boolean;
  /** Superseded by a later start or a stop: the caller must not touch the page. */
  cancelled: boolean;
  /** Human-readable failure, with the underlying exception. */
  message: string | null;
}

export interface MediaEnvironment {
  mediaDevices: () => (MediaDevices | null);
  isSecureContext: () => boolean;
  storage: () => Pick<Storage, 'getItem' | 'setItem'> | null;
}

const browserEnv: MediaEnvironment = {
  mediaDevices: () => (typeof navigator !== 'undefined' ? (navigator.mediaDevices ?? null) : null),
  isSecureContext: () => typeof window !== 'undefined' && window.isSecureContext,
  storage: () => {
    try {
      return window.localStorage;
    } catch {
      return null;
    }
  },
};

const log = (message: string, data?: unknown, level: 'info' | 'warn' | 'error' = 'info') => diagLog('Camera', message, data, level);

export function failureMessage(s: CameraSnapshot): string {
  const e = s.error;
  if (!e) return 'The camera could not be started.';
  const d = e.detail;
  return d ? `${e.message} [${d.stage}: ${d.name}: ${d.message}${d.constraint ? ` (constraint: ${d.constraint})` : ''}]` : e.message;
}

export class CameraController {
  private readonly env: MediaEnvironment;
  private readonly session: CameraSession;
  private readonly listeners = new Set<() => void>();
  private settings: CameraSettings;
  private devices: CameraDevice[] = [];
  private devicesError: CameraErrorDetail | null = null;
  private state: CameraState;
  private deviceWatch = false;
  /** Advanced by every start() and stop(): a start whose token is stale was superseded. */
  private token = 0;

  constructor(env: MediaEnvironment = browserEnv, sessionOptions: { metadataTimeoutMs?: number; frameTimeoutMs?: number } = {}) {
    this.env = env;
    this.settings = loadCameraSettings(env.storage());
    this.session = new CameraSession({
      mediaDevices: () => env.mediaDevices(),
      isSecureContext: () => env.isSecureContext(),
      video: () => null,
      log,
      ...sessionOptions,
      onLive: ({ settings, attempt, negotiated, videoWidth, videoHeight }) => {
        if (attempt.kind === 'compatibility' || attempt.switchesDevice) return;
        const config: KnownCameraConfig = {
          width: negotiated.width ?? videoWidth,
          height: negotiated.height ?? videoHeight,
          frameRate: negotiated.frameRate,
          source: attempt.label,
          actualDeviceId: negotiated.deviceId,
          savedAt: new Date().toISOString(),
        };
        saveKnownConfig(env.storage(), cameraKey(settings.deviceId), config);
        log('remembered working settings for this camera', { width: config.width, height: config.height, frameRate: config.frameRate, source: config.source });
      },
      onAttemptFailed: (attempt, detail, settings) => {
        if (attempt.kind !== 'remembered') return;
        forgetKnownConfig(env.storage(), cameraKey(settings.deviceId));
        log(`remembered settings failed (${detail.name}); forgotten for this camera`, undefined, 'warn');
      },
    });
    this.state = this.compose();
    this.session.subscribe(() => this.emit());
  }

  private compose(): CameraState {
    const snap = this.session.getSnapshot();
    return {
      ...snap,
      phase: cameraPhase(snap),
      devices: this.devices,
      devicesError: this.devicesError,
      settings: this.settings,
      remembered: loadKnownConfig(this.env.storage(), cameraKey(this.settings.deviceId)),
    };
  }

  private emit(): void {
    this.state = this.compose();
    this.listeners.forEach((l) => {
      try {
        l();
      } catch (e) {
        log('camera listener failed', e, 'warn');
      }
    });
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getState(): CameraState {
    return this.state;
  }

  get stream(): MediaStream | null {
    return this.session.getSnapshot().stream;
  }

  /**
   * Start the camera on `video`. Resolves once frames arrive, the ladder is exhausted, or a later
   * start / stop superseded this one.
   */
  async start(video: VideoLike, opts: { skipRemembered?: boolean } = {}): Promise<StartResult> {
    const token = ++this.token;
    this.session.setVideoSource(() => video);
    const s = this.settings;
    const known = opts.skipRemembered || s.compatibility ? null : loadKnownConfig(this.env.storage(), cameraKey(s.deviceId));
    await this.session.start(s, { remembered: known });
    // Device labels become available after permission is granted.
    this.refreshDevices();
    if (token !== this.token) return { ok: false, cancelled: true, message: null };
    const after = this.session.getSnapshot();
    if (after.status === 'active') return { ok: true, cancelled: false, message: null };
    if (after.status === 'error') return { ok: false, cancelled: false, message: failureMessage(after) };
    return { ok: false, cancelled: true, message: null };
  }

  /** Stop the camera, release the device and cancel any start in progress. */
  stop(): void {
    this.token++;
    this.session.stop();
  }

  updateSettings(patch: Partial<CameraSettings>): void {
    this.settings = { ...this.settings, ...patch };
    saveCameraSettings(this.env.storage(), this.settings);
    this.emit();
  }

  forgetRemembered(): void {
    forgetKnownConfig(this.env.storage(), cameraKey(this.settings.deviceId));
    log('remembered settings reset for this camera');
    this.emit();
  }

  /** Re-read the camera list. Never restarts the camera. */
  refreshDevices(): void {
    const md = this.env.mediaDevices();
    if (!md?.enumerateDevices) return;
    if (!this.deviceWatch && md.addEventListener) {
      this.deviceWatch = true;
      md.addEventListener('devicechange', () => this.refreshDevices());
    }
    md.enumerateDevices()
      .then((list) => {
        const cams = list.filter((d) => d.kind === 'videoinput');
        const labelled = cams.some((d) => d.label);
        if (cams.length !== this.devices.length || labelled !== this.devices.some((d) => !/^Camera \d+$/.test(d.label))) {
          log(`enumerateDevices: ${cams.length} camera(s), labels ${labelled ? 'available' : 'hidden until permission'}`);
        }
        this.devices = cams.map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Camera ${i + 1}` }));
        this.devicesError = null;
        this.emit();
      })
      .catch((e: unknown) => {
        const detail = errorDetail('enumerate', e);
        log(`enumerateDevices failed: ${detail.name}: ${detail.message}`, undefined, 'warn');
        this.devicesError = detail;
        this.emit();
      });
  }
}
