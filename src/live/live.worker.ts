/**
 * Live Cube tracking worker: one frame in flight, the buffer is transferred both ways. Errors in a
 * frame are reported and the tracker is reset; the worker keeps answering, so the page never waits.
 */
import type { CubeState } from '../../upstream/rubik_solver/src/core/cube';
import { LiveTracker } from './tracker';

export type LiveRequest =
  | { type: 'state'; state: CubeState | null }
  | { type: 'fov'; deg: number }
  | { type: 'reset' }
  | { type: 'frame'; id: number; width: number; height: number; buffer: ArrayBuffer; t: number };

const tracker = new LiveTracker();

onmessage = (e: MessageEvent<LiveRequest>) => {
  const m = e.data;
  if (m.type === 'state') return tracker.setState(m.state);
  if (m.type === 'fov') return tracker.setFov(m.deg);
  if (m.type === 'reset') return tracker.reset();
  const t0 = performance.now();
  let result = null;
  let error: string | null = null;
  try {
    result = tracker.process({ width: m.width, height: m.height, data: new Uint8ClampedArray(m.buffer) }, m.t);
  } catch (err) {
    error = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    tracker.reset();
  }
  postMessage({ type: 'result', id: m.id, t: m.t, result, error, ms: performance.now() - t0, buffer: m.buffer }, [m.buffer]);
};

postMessage({ type: 'ready' });
