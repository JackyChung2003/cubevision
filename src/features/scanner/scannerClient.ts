/**
 * Owns one analysis worker at a time, independent of React and of the camera.
 *
 *   start() → factory() → wait for {type:'ready'} (timeout) → ready
 *   submit(frame) only when ready and idle (one frame in flight)
 *
 * Every failure becomes a ScannerFailure delivered through `onFailure`; nothing is thrown to the
 * caller. Fatal failures terminate the worker; the owner may call `restart()` later. Messages from a
 * worker that was replaced or stopped are ignored (each worker gets its own session number).
 */
import type { FaceObservation, ScanMode } from '../../lib/vision/types';
import { SCANNER_PROTOCOL_VERSION, type ScannerRequest, isScannerResponse } from './protocol';

export interface WorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
}

export type ScannerFailureStage = 'factory' | 'load' | 'ready-timeout' | 'runtime' | 'messageerror' | 'invalid-response' | 'transfer' | 'analysis';

export interface ScannerFailure {
  stage: ScannerFailureStage;
  name: string;
  message: string;
  stack?: string;
  /** Fatal failures stop the worker; non-fatal ones (a single frame failed) keep it running. */
  fatal: boolean;
}

export type ScannerPhase = 'idle' | 'starting' | 'ready' | 'failed';

export interface ScannerFrame {
  frameId: number;
  timestampMs: number;
  width: number;
  height: number;
  buffer: ArrayBuffer;
  mode: ScanMode;
  guideShare: number;
}

export interface ScannerClientOptions {
  factory: () => WorkerLike;
  readyTimeoutMs?: number;
  /** Consecutive per-frame analysis failures after which the scanner is stopped. */
  maxFrameFailures?: number;
  onPhase?: (phase: ScannerPhase) => void;
  onObservation?: (observation: FaceObservation, buffer: ArrayBuffer) => void;
  onFailure?: (failure: ScannerFailure) => void;
  log?: (message: string, data?: unknown, level?: 'info' | 'warn' | 'error') => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

function failureFrom(stage: ScannerFailureStage, e: unknown, fatal: boolean): ScannerFailure {
  if (e instanceof Error) return { stage, name: e.name, message: e.message, stack: e.stack, fatal };
  const o = (typeof e === 'object' && e !== null ? e : {}) as { name?: unknown; message?: unknown };
  return { stage, name: typeof o.name === 'string' ? o.name : 'Error', message: typeof o.message === 'string' ? o.message : String(e), fatal };
}

export class ScannerClient {
  private worker: WorkerLike | null = null;
  private session = 0;
  private phaseValue: ScannerPhase = 'idle';
  private inFlight = false;
  private frameFailures = 0;
  private readyTimer: unknown = null;
  private firstFrameSent = false;
  private firstResponse = false;
  private readonly opts: ScannerClientOptions;

  constructor(opts: ScannerClientOptions) {
    this.opts = opts;
  }

  get phase(): ScannerPhase {
    return this.phaseValue;
  }

  /** True while a frame is being analysed. */
  get busy(): boolean {
    return this.inFlight;
  }

  private setPhase(p: ScannerPhase): void {
    if (this.phaseValue === p) return;
    this.phaseValue = p;
    this.opts.onPhase?.(p);
  }

  private log(message: string, data?: unknown, level: 'info' | 'warn' | 'error' = 'info'): void {
    this.opts.log?.(message, data, level);
  }

  start(): void {
    this.terminateWorker();
    const session = ++this.session;
    this.inFlight = false;
    this.frameFailures = 0;
    this.firstFrameSent = false;
    this.firstResponse = false;
    this.setPhase('starting');
    this.log('worker factory invoked');
    let worker: WorkerLike;
    try {
      worker = this.opts.factory();
    } catch (e) {
      this.fail(session, failureFrom('factory', e, true));
      return;
    }
    this.worker = worker;
    this.log('worker constructed');
    worker.onmessage = (event) => this.handleMessage(session, event.data);
    worker.onerror = (event) => {
      event.preventDefault?.();
      const loaded = this.phaseValue === 'ready';
      this.fail(session, { stage: loaded ? 'runtime' : 'load', name: 'WorkerError', message: event.message || (loaded ? 'Uncaught error in the scanner worker' : 'The scanner worker script failed to load'), fatal: true });
    };
    worker.onmessageerror = () => this.fail(session, { stage: 'messageerror', name: 'MessageError', message: 'A worker message could not be deserialised', fatal: true });
    const setTimer = this.opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
    this.readyTimer = setTimer(() => {
      if (session !== this.session || this.phaseValue !== 'starting') return;
      this.fail(session, { stage: 'ready-timeout', name: 'TimeoutError', message: `Scanner worker did not report ready within ${this.opts.readyTimeoutMs ?? 10000} ms`, fatal: true });
    }, this.opts.readyTimeoutMs ?? 10000);
  }

  /** Terminate the worker and start a new one. */
  restart(): void {
    this.log('scanner retry');
    this.start();
  }

  stop(): void {
    this.session++;
    this.terminateWorker();
    this.inFlight = false;
    this.setPhase('idle');
  }

  /** Ask the worker to forget temporal state (scan mode changed). */
  reset(): void {
    if (this.phaseValue === 'ready') this.post({ type: 'reset' });
  }

  /** Send a frame. Returns false (and keeps the buffer) when the scanner cannot take one now. */
  submit(frame: ScannerFrame): boolean {
    if (this.phaseValue !== 'ready' || this.inFlight || !this.worker) return false;
    const msg: ScannerRequest = { type: 'frame', session: this.session, ...frame };
    this.inFlight = true;
    if (!this.post(msg, [frame.buffer])) return false;
    if (!this.firstFrameSent) {
      this.firstFrameSent = true;
      this.log('first frame submitted', { width: frame.width, height: frame.height });
    }
    return true;
  }

  private post(msg: ScannerRequest, transfer?: Transferable[]): boolean {
    try {
      this.worker!.postMessage(msg, transfer);
      return true;
    } catch (e) {
      this.inFlight = false;
      this.fail(this.session, failureFrom('transfer', e, true));
      return false;
    }
  }

  private handleMessage(session: number, data: unknown): void {
    if (session !== this.session) return;
    if (!isScannerResponse(data)) {
      this.inFlight = false;
      this.fail(session, { stage: 'invalid-response', name: 'ProtocolError', message: 'Unexpected message from the scanner worker', fatal: true });
      return;
    }
    if (data.type === 'ready') {
      if (data.version !== SCANNER_PROTOCOL_VERSION) {
        this.fail(session, { stage: 'invalid-response', name: 'ProtocolError', message: `Worker protocol ${data.version}, expected ${SCANNER_PROTOCOL_VERSION}`, fatal: true });
        return;
      }
      this.clearReadyTimer();
      this.log('worker ready');
      this.setPhase('ready');
      return;
    }
    // Responses carry the session they were sent with; drop anything from an older one.
    if (data.session !== session) return;
    this.inFlight = false;
    if (data.type === 'error') {
      this.frameFailures++;
      const fatal = this.frameFailures >= (this.opts.maxFrameFailures ?? 3);
      this.log('frame analysis failed', { name: data.name, message: data.message, stack: data.stack, consecutive: this.frameFailures }, 'warn');
      if (fatal) this.fail(session, { stage: 'analysis', name: data.name, message: `${data.message} (${this.frameFailures} consecutive frames)`, stack: data.stack, fatal: true });
      else this.opts.onFailure?.({ stage: 'analysis', name: data.name, message: data.message, stack: data.stack, fatal: false });
      return;
    }
    this.frameFailures = 0;
    if (!this.firstResponse) {
      this.firstResponse = true;
      this.log('first detection response received', { status: data.observation.status, ms: Math.round(data.observation.processingMs * 10) / 10 });
    }
    this.opts.onObservation?.(data.observation, data.buffer);
  }

  private fail(session: number, failure: ScannerFailure): void {
    if (session !== this.session) return;
    this.log(`scanner error at ${failure.stage}: ${failure.name}: ${failure.message}`, failure.stack, 'error');
    if (failure.fatal) {
      this.terminateWorker();
      this.inFlight = false;
      this.setPhase('failed');
    }
    this.opts.onFailure?.(failure);
  }

  private clearReadyTimer(): void {
    if (this.readyTimer === null) return;
    (this.opts.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>)))(this.readyTimer);
    this.readyTimer = null;
  }

  private terminateWorker(): void {
    this.clearReadyTimer();
    const w = this.worker;
    this.worker = null;
    if (!w) return;
    w.onmessage = null;
    w.onerror = null;
    w.onmessageerror = null;
    try {
      w.terminate();
    } catch {
      // already gone
    }
    this.log('worker terminated');
  }
}
