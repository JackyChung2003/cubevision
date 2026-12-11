/**
 * Health of a frame-analysis worker, shown in the camera diagnostics: the Cube tab's vision worker
 * (upstream demo/vision.worker.ts, reported by the adapted demo/scan.ts) and the Live Cube tab's
 * tracking worker each have one. A worker failure is a detection problem only: it never stops the
 * camera.
 */
import { diagLog } from '../diagnostics/diagnosticLog';

export type VisionState = 'idle' | 'running' | 'restarting' | 'failed';

export interface VisionHealth {
  state: VisionState;
  /** False in Camera-only mode: frames are shown but not analysed. */
  detection: boolean;
  /** Frames answered by the worker since the page loaded. */
  frames: number;
  /** Worker time for the last frame, in ms (measured in the worker). */
  lastMs: number | null;
  restarts: number;
  lastError: string | null;
}

export type VisionHealthStore = ReturnType<typeof createVisionHealth>;

export function createVisionHealth(name = 'vision worker') {
  let health: VisionHealth = { state: 'idle', detection: true, frames: 0, lastMs: null, restarts: 0, lastError: null };
  const listeners = new Set<() => void>();
  const set = (patch: Partial<VisionHealth>) => {
    health = { ...health, ...patch };
    listeners.forEach((l) => l());
  };
  return {
    get: (): VisionHealth => health,
    subscribe(l: () => void): () => void {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    frame(ms: number): void {
      // Notify only on state changes; per-frame counters are read when the panel redraws.
      if (health.state !== 'running') {
        if (health.frames === 0) diagLog('Worker', `${name}: first detection response received`, { ms: Math.round(ms) });
        set({ state: 'running', frames: health.frames + 1, lastMs: ms });
      } else health = { ...health, frames: health.frames + 1, lastMs: ms };
    },
    failed(message: string, willRestart: boolean): void {
      diagLog('Worker', `${name} failed: ${message}${willRestart ? ' (restarting)' : ''}`, undefined, 'error');
      set({ state: willRestart ? 'restarting' : 'failed', lastError: message, restarts: health.restarts + (willRestart ? 1 : 0) });
    },
    started(): void {
      diagLog('Worker', `${name} created`);
      set({ state: health.frames ? 'running' : 'idle' });
    },
    setDetection(on: boolean): void {
      diagLog('Scanner', on ? `${name}: detection on` : `${name}: camera-only mode, detection off`);
      set({ detection: on });
    },
  };
}

/** The Cube tab scanner's vision worker. */
export const visionHealth = createVisionHealth('vision worker');
