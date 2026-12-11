/**
 * Camera lifecycle, independent of React so it can be unit-tested with fake media objects.
 *
 *   start() → getUserMedia (constraint ladder) → attach to <video> → metadata → play()
 *           → first video frame → live
 *
 * Guarantees:
 *   - getUserMedia calls never overlap: a new start waits for the previous attempt to settle
 *     (opening the same device twice in parallel can make the driver time out).
 *   - every start has a generation number; a superseded run stops whatever stream it obtains and
 *     never touches state or the video element again
 *   - permission / security failures are not retried; other failures move down the ladder
 *   - the camera is "live" only after a real frame was delivered to the video element
 *   - switching to the default camera is announced via `notice`
 */
import { type CameraErrorDetail, type CameraErrorInfo, type CameraStage, cameraUnavailableReason, describeCameraError, errorDetail, isRetryableCameraError } from './cameraErrors';
import { type AttemptKind, type CameraSettings, type ConstraintAttempt, type RememberedSettings, buildAttempts } from './cameraSettings';

export interface MediaDevicesLike {
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
}

/** The parts of HTMLVideoElement the session uses. */
export interface VideoLike {
  srcObject: MediaProvider | null;
  readyState: number;
  videoWidth: number;
  videoHeight: number;
  play(): Promise<void>;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
  /** Chrome / Safari / Firefox 132+: fires when a frame has been presented. */
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
}

export interface NegotiatedCamera {
  label: string;
  deviceId: string | null;
  width: number | null;
  height: number | null;
  frameRate: number | null;
}

export interface AttemptRecord {
  kind: AttemptKind;
  label: string;
  constraints: string;
  outcome: 'ok' | 'failed' | 'cancelled';
  detail?: CameraErrorDetail;
  durationMs: number;
}

export type CameraStatus = 'idle' | 'starting' | 'active' | 'error';

/** User-facing camera phase derived from status + stage. */
export type CameraPhase = 'off' | 'requesting' | 'connecting' | 'waiting-frames' | 'live' | 'failed';

export interface CameraSnapshot {
  status: CameraStatus;
  stage: CameraStage;
  stream: MediaStream | null;
  error: CameraErrorInfo | null;
  /** Information the user must see, e.g. a fallback to another camera or reduced constraints. */
  notice: string | null;
  attempts: AttemptRecord[];
  /** The attempt that produced the live stream. */
  usedAttempt: { kind: AttemptKind; label: string } | null;
  negotiated: NegotiatedCamera | null;
  trackState: MediaStreamTrackState | null;
  /** Video element readiness at the last stage change. */
  video: { readyState: number; width: number; height: number } | null;
}

export interface LiveInfo {
  settings: CameraSettings;
  attempt: ConstraintAttempt;
  negotiated: NegotiatedCamera;
  videoWidth: number;
  videoHeight: number;
}

export interface StartOptions {
  /** A configuration that worked before for this camera; tried first. */
  remembered?: RememberedSettings | null;
}

export interface CameraSessionDeps {
  mediaDevices: () => MediaDevicesLike | null;
  isSecureContext: () => boolean;
  video: () => VideoLike | null;
  log?: (message: string, data?: unknown, level?: 'info' | 'warn' | 'error') => void;
  /** Called once real frames arrive (the configuration demonstrably works). */
  onLive?: (info: LiveInfo) => void;
  /** Called when an attempt fails (e.g. to invalidate a remembered configuration). */
  onAttemptFailed?: (attempt: ConstraintAttempt, detail: CameraErrorDetail, settings: CameraSettings) => void;
  /** How long to wait for metadata / the first frame before trying the next constraints. */
  metadataTimeoutMs?: number;
  frameTimeoutMs?: number;
  now?: () => number;
}

const IDLE: CameraSnapshot = { status: 'idle', stage: 'idle', stream: null, error: null, notice: null, attempts: [], usedAttempt: null, negotiated: null, trackState: null, video: null };

export function cameraPhase(s: Pick<CameraSnapshot, 'status' | 'stage'>): CameraPhase {
  if (s.status === 'active') return 'live';
  if (s.status === 'error') return 'failed';
  if (s.status === 'idle') return 'off';
  if (s.stage === 'getUserMedia') return 'requesting';
  if (s.stage === 'frames') return 'waiting-frames';
  return 'connecting';
}

class StageError extends Error {
  readonly detail: CameraErrorDetail;
  readonly retryable: boolean;
  constructor(detail: CameraErrorDetail, retryable: boolean) {
    super(detail.message);
    this.detail = detail;
    this.retryable = retryable;
  }
}

function stopStream(stream: MediaStream | null): void {
  stream?.getTracks().forEach((t) => t.stop());
}

export class CameraSession {
  private snapshot: CameraSnapshot = IDLE;
  private readonly listeners = new Set<() => void>();
  private generation = 0;
  private queue: Promise<void> = Promise.resolve();
  private current: MediaStream | null = null;
  private readonly deps: CameraSessionDeps;

  constructor(deps: CameraSessionDeps) {
    this.deps = { ...deps };
  }

  /** Point the session at the video element (set once the element exists). */
  setVideoSource(video: () => VideoLike | null): void {
    this.deps.video = video;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): CameraSnapshot => this.snapshot;

  private set(patch: Partial<CameraSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    this.listeners.forEach((l) => l());
  }

  private log(message: string, data?: unknown, level: 'info' | 'warn' | 'error' = 'info'): void {
    this.deps.log?.(message, data, level);
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private videoState(): CameraSnapshot['video'] {
    const v = this.deps.video();
    return v ? { readyState: v.readyState, width: v.videoWidth, height: v.videoHeight } : null;
  }

  /** Start (or restart) the camera. Resolves when this request has finished or been superseded. */
  start(settings: CameraSettings, options: StartOptions = {}): Promise<void> {
    const gen = ++this.generation;
    this.release();
    this.set({ ...IDLE, status: 'starting', stage: 'getUserMedia' });
    const run = this.queue.then(() => this.run(gen, settings, options));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Stop the camera and release the device. Cancels any start in progress. */
  stop(): void {
    this.generation++;
    const wasRunning = this.snapshot.status !== 'idle' || this.current !== null;
    this.release();
    this.set({ ...IDLE });
    if (wasRunning) this.log('camera stopped');
  }

  private release(): void {
    const stream = this.current;
    this.current = null;
    if (!stream) return;
    stopStream(stream);
    const video = this.deps.video();
    if (video && video.srcObject === stream) video.srcObject = null;
  }

  private stale(gen: number): boolean {
    return gen !== this.generation;
  }

  private async run(gen: number, settings: CameraSettings, options: StartOptions): Promise<void> {
    if (this.stale(gen)) return;
    const unavailable = cameraUnavailableReason({ isSecureContext: this.deps.isSecureContext(), hasMediaDevices: !!this.deps.mediaDevices()?.getUserMedia });
    if (unavailable) {
      this.log('camera API unavailable', unavailable, 'error');
      this.set({ status: 'error', stage: 'getUserMedia', error: unavailable });
      return;
    }
    const attempts = buildAttempts(settings, options.remembered ?? null);
    this.log('camera request started', { attempts: attempts.map((a) => a.label), deviceSelected: settings.deviceId !== null, compatibility: settings.compatibility });
    const records: AttemptRecord[] = [];
    let lastError: StageError | null = null;
    for (let i = 0; i < attempts.length; i++) {
      if (this.stale(gen)) return;
      const attempt = attempts[i];
      const t0 = this.now();
      const record = (outcome: AttemptRecord['outcome'], detail?: CameraErrorDetail) =>
        records.push({ kind: attempt.kind, label: attempt.label, constraints: JSON.stringify(attempt.constraints), outcome, durationMs: this.now() - t0, ...(detail ? { detail } : {}) });
      this.log(`attempt ${i + 1}/${attempts.length}: ${attempt.label}`, attempt.constraints);
      try {
        const opened = await this.open(gen, attempt);
        if (!opened) {
          record('cancelled');
          return;
        }
        record('ok');
        const notice = attempt.switchesDevice
          ? 'The selected camera could not be started; showing the default camera instead.'
          : attempt.kind === 'remembered'
            ? `Using the last known working settings for this camera: ${attempt.label.replace(/^Last known working /, '')}.`
            : i > 0
              ? `Camera started with fallback constraints: ${attempt.label}.`
              : null;
        this.set({ status: 'active', stage: 'live', attempts: records, usedAttempt: { kind: attempt.kind, label: attempt.label }, notice, error: null, video: this.videoState() });
        this.log('camera ready', { attempt: attempt.label, video: this.snapshot.video, negotiated: this.snapshot.negotiated && { width: this.snapshot.negotiated.width, height: this.snapshot.negotiated.height, frameRate: this.snapshot.negotiated.frameRate } });
        const negotiated = this.snapshot.negotiated;
        const video = this.snapshot.video;
        if (negotiated && video) {
          try {
            this.deps.onLive?.({ settings, attempt, negotiated, videoWidth: video.width, videoHeight: video.height });
          } catch (e) {
            this.log('onLive callback failed', e, 'warn');
          }
        }
        return;
      } catch (e) {
        if (this.stale(gen)) return;
        const err = e instanceof StageError ? e : new StageError(errorDetail('getUserMedia', e), true);
        lastError = err;
        record('failed', err.detail);
        this.set({ attempts: [...records] });
        this.log(`attempt ${i + 1} failed at ${err.detail.stage}: ${err.detail.name}: ${err.detail.message}${err.detail.constraint ? ` (constraint: ${err.detail.constraint})` : ''}`, undefined, 'warn');
        try {
          this.deps.onAttemptFailed?.(attempt, err.detail, settings);
        } catch (cbErr) {
          this.log('onAttemptFailed callback failed', cbErr, 'warn');
        }
        if (!err.retryable) break;
        // Without a selected device, "no camera found" will not change with other constraints.
        if (err.detail.name === 'NotFoundError' && !settings.deviceId) break;
      }
    }
    if (this.stale(gen) || !lastError) return;
    const base = lastError.detail.stage === 'getUserMedia' ? describeCameraError({ name: lastError.detail.name, message: lastError.detail.message }) : stageError(lastError.detail);
    this.set({ status: 'error', stage: lastError.detail.stage, error: { ...base, detail: lastError.detail }, attempts: records, video: this.videoState() });
    this.log(`camera failed: ${lastError.detail.stage}: ${lastError.detail.name}: ${lastError.detail.message}`, undefined, 'error');
  }

  /** One rung of the ladder. Returns false when superseded; throws StageError on failure. */
  private async open(gen: number, attempt: ConstraintAttempt): Promise<boolean> {
    const media = this.deps.mediaDevices()!;
    this.set({ stage: 'getUserMedia' });
    let stream: MediaStream;
    try {
      stream = await media.getUserMedia(attempt.constraints);
    } catch (e) {
      const detail = errorDetail('getUserMedia', e);
      throw new StageError(detail, isRetryableCameraError(detail.name));
    }
    if (this.stale(gen)) {
      this.log('discarding stream from a superseded request');
      stopStream(stream);
      return false;
    }
    this.current = stream;
    const track = stream.getVideoTracks()[0];
    const ts = track?.getSettings?.() ?? {};
    this.set({
      negotiated: { label: track?.label || 'Camera', deviceId: ts.deviceId ?? null, width: ts.width ?? null, height: ts.height ?? null, frameRate: ts.frameRate ?? null },
      trackState: track?.readyState ?? null,
      stream,
    });
    this.log('camera acquisition succeeded', { width: ts.width, height: ts.height, frameRate: ts.frameRate, trackState: track?.readyState });
    track?.addEventListener('ended', () => {
      if (this.current !== stream) return;
      this.log('track ended', undefined, 'warn');
      this.current = null;
      this.set({
        status: 'error',
        stage: 'track',
        stream: null,
        trackState: 'ended',
        error: { code: 'not-found', message: 'The camera stopped delivering video (disconnected or taken by another application).', detail: { stage: 'track', name: 'ended', message: 'MediaStreamTrack ended' } },
      });
    });
    try {
      await this.attachAndPlay(gen, stream);
    } catch (e) {
      if (this.current === stream) this.release();
      if (this.stale(gen)) return false;
      throw e;
    }
    return !this.stale(gen);
  }

  private async attachAndPlay(gen: number, stream: MediaStream): Promise<void> {
    this.set({ stage: 'attach' });
    const video = this.deps.video();
    if (!video) throw new StageError({ stage: 'attach', name: 'NoVideoElement', message: 'The video element is not mounted' }, false);
    // Assign only when it changes: re-assigning aborts a pending play().
    if (video.srcObject !== stream) video.srcObject = stream;
    this.log('stream attached');

    this.set({ stage: 'metadata', video: this.videoState() });
    await this.waitForMetadata(gen, video);
    if (this.stale(gen)) return;
    this.log('video metadata available', { width: video.videoWidth, height: video.videoHeight });

    this.set({ stage: 'play', video: this.videoState() });
    for (let tryNo = 0; ; tryNo++) {
      try {
        await video.play();
        break;
      } catch (e) {
        if (this.stale(gen) || video.srcObject !== stream) return;
        const detail = errorDetail('play', e);
        this.log(`video.play() rejected: ${detail.name}: ${detail.message}`, undefined, 'warn');
        // AbortError: play() was interrupted by a load/source change; one retry is enough.
        if (detail.name === 'AbortError' && tryNo === 0) continue;
        throw new StageError(detail, false);
      }
    }
    if (this.stale(gen)) return;
    if (!video.videoWidth || !video.videoHeight) {
      throw new StageError({ stage: 'play', name: 'NoDimensions', message: 'Video is playing but reports no dimensions' }, true);
    }

    this.set({ stage: 'frames', video: this.videoState() });
    await this.waitForFirstFrame(gen, video);
    if (this.stale(gen)) return;
    this.log('first video frame received', { readyState: video.readyState });
  }

  private waitFor(gen: number, video: VideoLike, ready: () => boolean, events: string[], timeoutMs: number, onTimeout: () => StageError, frameCallback = false): Promise<void> {
    if (ready()) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      let vfc: number | null = null;
      const done = () => {
        clearTimeout(timer);
        events.forEach((t) => video.removeEventListener(t, check));
        if (vfc !== null) video.cancelVideoFrameCallback?.(vfc);
      };
      const check = () => {
        if (this.stale(gen) || ready()) {
          done();
          resolve();
        }
      };
      const timer = setTimeout(() => {
        done();
        if (this.stale(gen)) resolve();
        else reject(onTimeout());
      }, timeoutMs);
      events.forEach((t) => video.addEventListener(t, check));
      if (frameCallback && video.requestVideoFrameCallback) {
        vfc = video.requestVideoFrameCallback(() => {
          vfc = null;
          done();
          resolve();
        });
      }
    });
  }

  private waitForMetadata(gen: number, video: VideoLike): Promise<void> {
    const timeoutMs = this.deps.metadataTimeoutMs ?? 6000;
    return this.waitFor(
      gen,
      video,
      () => video.readyState >= 1 && video.videoWidth > 0,
      ['loadedmetadata', 'resize'],
      timeoutMs,
      // A stream that never produces metadata: retryable with other constraints.
      () => new StageError({ stage: 'metadata', name: 'NoFrames', message: `No video metadata within ${timeoutMs} ms` }, true),
    );
  }

  /** A presented frame (requestVideoFrameCallback) or, where unsupported, HAVE_CURRENT_DATA. */
  private waitForFirstFrame(gen: number, video: VideoLike): Promise<void> {
    const timeoutMs = this.deps.frameTimeoutMs ?? 5000;
    const hasCallback = typeof video.requestVideoFrameCallback === 'function';
    return this.waitFor(
      gen,
      video,
      () => !hasCallback && video.readyState >= 2,
      hasCallback ? [] : ['loadeddata', 'timeupdate'],
      timeoutMs,
      () => new StageError({ stage: 'frames', name: 'NoFrames', message: `Video is playing but no frame arrived within ${timeoutMs} ms` }, true),
      hasCallback,
    );
  }
}

function stageError(detail: CameraErrorDetail): CameraErrorInfo {
  if (detail.stage === 'metadata' || detail.stage === 'frames') return { code: 'no-frames', message: 'The camera opened but delivered no video frames. Try another resolution, Compatibility mode, or another camera.' };
  if (detail.stage === 'play') return { code: 'playback', message: 'The camera stream could not be played in the page.' };
  return { code: 'unknown', message: `The camera could not be started (${detail.stage}).` };
}
