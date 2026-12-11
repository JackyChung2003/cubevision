/**
 * Health of the upstream vision worker (demo/vision.worker.ts), reported by the adapted scanner
 * (demo/scan.ts) and shown in the camera diagnostics. A worker failure is a scanner problem only:
 * it never stops the camera.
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

let health: VisionHealth = { state: 'idle', detection: true, frames: 0, lastMs: null, restarts: 0, lastError: null };
const listeners = new Set<() => void>();

function set(patch: Partial<VisionHealth>): void {
  health = { ...health, ...patch };
  listeners.forEach((l) => l());
}

export const visionHealth = {
  get: (): VisionHealth => health,
  subscribe(l: () => void): () => void {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  frame(ms: number): void {
    // Notify only on state changes; per-frame counters are read when the panel redraws.
    if (health.state !== 'running') {
      if (health.frames === 0) diagLog('Worker', 'first detection response received', { ms: Math.round(ms) });
      set({ state: 'running', frames: health.frames + 1, lastMs: ms });
    } else health = { ...health, frames: health.frames + 1, lastMs: ms };
  },
  failed(message: string, willRestart: boolean): void {
    diagLog('Worker', `vision worker failed: ${message}${willRestart ? ' (restarting)' : ''}`, undefined, 'error');
    set({ state: willRestart ? 'restarting' : 'failed', lastError: message, restarts: health.restarts + (willRestart ? 1 : 0) });
  },
  started(): void {
    diagLog('Worker', 'vision worker created');
    set({ state: health.frames ? 'running' : 'idle' });
  },
  setDetection(on: boolean): void {
    diagLog('Scanner', on ? 'face detection on' : 'camera-only mode: face detection off');
    set({ detection: on });
  },
};
