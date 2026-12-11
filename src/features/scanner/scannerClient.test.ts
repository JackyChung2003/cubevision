import { describe, expect, it, vi } from 'vitest';
import { FaceScanner } from '../../lib/vision/scanner';
import { renderScene } from '../../lib/vision/testing/synthetic';
import type { FaceObservation } from '../../lib/vision/types';
import { SCANNER_PROTOCOL_VERSION, type ScannerRequest, type ScannerResponse } from './protocol';
import { ScannerClient, type ScannerFailure, type ScannerFrame, type ScannerPhase, type WorkerLike } from './scannerClient';
import { scannerStatus } from './useFaceScanner';

/** A worker whose messages and failures are driven by the test. */
class FakeWorker implements WorkerLike {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  posted: ScannerRequest[] = [];
  terminated = false;
  throwOnPost = false;
  postMessage(message: unknown): void {
    if (this.throwOnPost) throw new DOMException('could not clone', 'DataCloneError');
    this.posted.push(message as ScannerRequest);
  }
  terminate(): void {
    this.terminated = true;
  }
  emit(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent);
  }
  ready(): void {
    this.emit({ type: 'ready', version: SCANNER_PROTOCOL_VERSION });
  }
  crash(message: string): void {
    this.onerror?.({ message, preventDefault: () => undefined } as ErrorEvent);
  }
}

/** Runs the real FaceScanner with the real protocol, synchronously, in this process. */
class InProcessWorker implements WorkerLike {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  private readonly scanner = new FaceScanner();
  constructor() {
    queueMicrotask(() => this.reply({ type: 'ready', version: SCANNER_PROTOCOL_VERSION }));
  }
  private reply(r: ScannerResponse) {
    queueMicrotask(() => this.onmessage?.({ data: r } as MessageEvent));
  }
  postMessage(message: unknown): void {
    const m = message as ScannerRequest;
    if (m.type !== 'frame') return;
    const observation = this.scanner.process({ frameId: m.frameId, timestampMs: m.timestampMs, mode: m.mode, guideShare: m.guideShare, image: { width: m.width, height: m.height, data: new Uint8ClampedArray(m.buffer) } });
    this.reply({ type: 'observation', session: m.session, observation, buffer: m.buffer });
  }
  terminate(): void {}
}

function frame(id = 1, buffer = new ArrayBuffer(16)): ScannerFrame {
  return { frameId: id, timestampMs: id, width: 2, height: 2, buffer, mode: 'automatic', guideShare: 0.5 };
}

function setup(factory: () => WorkerLike, extra: { readyTimeoutMs?: number } = {}) {
  const phases: ScannerPhase[] = [];
  const failures: ScannerFailure[] = [];
  const observations: FaceObservation[] = [];
  const client = new ScannerClient({ factory, onPhase: (p) => phases.push(p), onFailure: (f) => failures.push(f), onObservation: (o) => observations.push(o), ...extra });
  return { client, phases, failures, observations };
}

const fakeObservation = (frameId: number) => ({ frameId, width: 2, height: 2, status: 'none', processingMs: 1 }) as unknown as FaceObservation;

describe('ScannerClient', () => {
  it('waits for the worker to report ready before accepting frames', () => {
    const w = new FakeWorker();
    const { client, phases } = setup(() => w);
    client.start();
    expect(client.submit(frame())).toBe(false);
    w.ready();
    expect(phases).toEqual(['starting', 'ready']);
    expect(client.submit(frame())).toBe(true);
    expect(w.posted[0]).toMatchObject({ type: 'frame', frameId: 1 });
  });

  it('turns a throwing worker factory into a scanner failure instead of an exception', () => {
    const { client, failures, phases } = setup(() => {
      throw new ReferenceError('createScannerWorker is not defined');
    });
    expect(() => client.start()).not.toThrow();
    expect(phases.at(-1)).toBe('failed');
    expect(failures[0]).toMatchObject({ stage: 'factory', name: 'ReferenceError', fatal: true });
  });

  it('distinguishes a script load error from a runtime error, and terminates the worker', () => {
    const a = new FakeWorker();
    const s1 = setup(() => a);
    s1.client.start();
    a.crash('Failed to fetch module');
    expect(s1.failures[0].stage).toBe('load');
    expect(a.terminated).toBe(true);

    const b = new FakeWorker();
    const s2 = setup(() => b);
    s2.client.start();
    b.ready();
    b.crash('boom');
    expect(s2.failures[0]).toMatchObject({ stage: 'runtime', fatal: true });
    expect(s2.client.phase).toBe('failed');
    expect(b.terminated).toBe(true);
  });

  it('fails when the worker never becomes ready', async () => {
    const w = new FakeWorker();
    const { client, failures } = setup(() => w, { readyTimeoutMs: 10 });
    client.start();
    await new Promise((r) => setTimeout(r, 30));
    expect(failures[0].stage).toBe('ready-timeout');
    expect(w.terminated).toBe(true);
  });

  it('rejects invalid responses and messageerror events', () => {
    const w = new FakeWorker();
    const s = setup(() => w);
    s.client.start();
    w.ready();
    w.emit({ type: 'observation', nonsense: true });
    expect(s.failures[0].stage).toBe('invalid-response');

    const v = new FakeWorker();
    const t = setup(() => v);
    t.client.start();
    v.onmessageerror?.({} as MessageEvent);
    expect(t.failures[0].stage).toBe('messageerror');
  });

  it('reports a frame transfer failure', () => {
    const w = new FakeWorker();
    const { client, failures } = setup(() => w);
    client.start();
    w.ready();
    w.throwOnPost = true;
    expect(client.submit(frame())).toBe(false);
    expect(failures[0]).toMatchObject({ stage: 'transfer', name: 'DataCloneError' });
  });

  it('keeps one frame in flight and ignores responses from a replaced worker', () => {
    const first = new FakeWorker();
    const second = new FakeWorker();
    const workers = [first, second];
    const { client, observations } = setup(() => workers.shift()!);
    client.start();
    first.ready();
    expect(client.submit(frame(1))).toBe(true);
    expect(client.submit(frame(2))).toBe(false);
    const staleSession = first.posted[0].type === 'frame' ? first.posted[0].session : -1;
    client.restart();
    expect(first.terminated).toBe(true);
    second.ready();
    // a late response of the old worker must not be delivered
    first.emit({ type: 'observation', session: staleSession, observation: fakeObservation(1), buffer: new ArrayBuffer(16) });
    expect(observations).toHaveLength(0);
    expect(client.submit(frame(3))).toBe(true);
    const session = second.posted[0].type === 'frame' ? second.posted[0].session : -1;
    second.emit({ type: 'observation', session, observation: fakeObservation(3), buffer: new ArrayBuffer(16) });
    expect(observations.map((o) => o.frameId)).toEqual([3]);
  });

  it('treats single analysis failures as warnings and repeated ones as fatal', () => {
    const w = new FakeWorker();
    const { client, failures } = setup(() => w);
    client.start();
    w.ready();
    for (let i = 1; i <= 3; i++) {
      client.submit(frame(i));
      const session = (w.posted.at(-1) as Extract<ScannerRequest, { type: 'frame' }>).session;
      w.emit({ type: 'error', session, frameId: i, name: 'RangeError', message: 'bad', buffer: new ArrayBuffer(16) });
    }
    expect(failures.map((f) => f.fatal)).toEqual([false, false, true]);
    expect(client.phase).toBe('failed');
  });

  it('can be retried after a failure, and stop() terminates cleanly', () => {
    let n = 0;
    const made: FakeWorker[] = [];
    const { client } = setup(() => {
      n++;
      if (n === 1) throw new Error('first start fails');
      const w = new FakeWorker();
      made.push(w);
      return w;
    });
    client.start();
    expect(client.phase).toBe('failed');
    client.restart();
    made[0].ready();
    expect(client.phase).toBe('ready');
    client.stop();
    expect(made[0].terminated).toBe(true);
    expect(client.phase).toBe('idle');
  });

  it('delivers real detector observations through the real protocol', async () => {
    const image = renderScene({ width: 320, height: 240, face: { colors: ['G', 'B', 'R', 'W', 'Y', 'W', 'O', 'G', 'B'], center: [160, 120], size: 120 }, noise: 4 });
    const { client, observations, failures } = setup(() => new InProcessWorker());
    client.start();
    await new Promise((r) => setTimeout(r, 0));
    expect(client.phase).toBe('ready');
    const buffer = image.data.slice().buffer;
    expect(client.submit({ frameId: 7, timestampMs: 0, width: 320, height: 240, buffer, mode: 'automatic', guideShare: 0.55 })).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(failures).toEqual([]);
    expect(observations).toHaveLength(1);
    expect(observations[0].frameId).toBe(7);
    expect(observations[0].status).toBe('detected');
    expect(observations[0].face?.colors.join('')).toBe('GBRWYWOGB');
    expect(client.busy).toBe(false);
  });
});

describe('scanner status', () => {
  const base = { enabled: true, cameraLive: true, paused: false, phase: 'ready' as ScannerPhase, failure: null, observation: null };
  it('separates scanner state from camera state', () => {
    expect(scannerStatus({ ...base, enabled: false })).toBe('disabled');
    expect(scannerStatus({ ...base, cameraLive: false })).toBe('waiting-camera');
    expect(scannerStatus({ ...base, phase: 'starting' })).toBe('starting');
    expect(scannerStatus({ ...base, phase: 'failed' })).toBe('error');
    expect(scannerStatus({ ...base, paused: true })).toBe('paused');
    expect(scannerStatus(base)).toBe('ready');
    expect(scannerStatus({ ...base, observation: { status: 'none' } as FaceObservation })).toBe('no-cube');
    expect(scannerStatus({ ...base, observation: { status: 'uncertain' } as FaceObservation })).toBe('uncertain');
    expect(scannerStatus({ ...base, observation: { status: 'detected' } as FaceObservation })).toBe('processing');
  });

  it('logs nothing per frame by default', () => {
    const log = vi.fn();
    const w = new FakeWorker();
    const client = new ScannerClient({ factory: () => w, log });
    client.start();
    w.ready();
    const before = log.mock.calls.length;
    for (let i = 1; i <= 5; i++) {
      client.submit(frame(i));
      const session = (w.posted.at(-1) as Extract<ScannerRequest, { type: 'frame' }>).session;
      w.emit({ type: 'observation', session, observation: fakeObservation(i), buffer: new ArrayBuffer(16) });
    }
    // first frame submitted + first response only
    expect(log.mock.calls.length - before).toBe(2);
  });
});
