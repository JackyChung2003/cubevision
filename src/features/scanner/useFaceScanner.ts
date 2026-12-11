import { type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import type { FaceObservation, ScanMode } from '../../lib/vision/types';
import { diagLog } from '../diagnostics/diagnosticLog';
import { createScannerWorker } from './createScannerWorker';
import { ScannerClient, type ScannerFailure, type ScannerPhase, type WorkerLike } from './scannerClient';

export interface ScannerOptions {
  /** False in camera-only mode: no worker is created at all. */
  enabled: boolean;
  /** The live stream; analysis starts only when the camera reports it is live (frames arriving). */
  stream: MediaStream | null;
  cameraLive: boolean;
  /** When paused, frames are not analysed but the last observation is kept. */
  paused: boolean;
  mode: ScanMode;
  /** Longest side of the frames sent to the worker, in pixels. */
  frameMaxSide: number;
  /** Guide size for guided mode, as a share of the shorter frame side. */
  guideShare: number;
  /** Worker factory; the real Vite worker by default. Injected only by tests. */
  factory?: () => WorkerLike;
}

/** A frame together with the observation computed from exactly that frame. */
export interface ObservedFrame {
  observation: FaceObservation;
  pixels: ImageData;
}

export type ScannerStatus = 'disabled' | 'waiting-camera' | 'starting' | 'ready' | 'processing' | 'paused' | 'no-cube' | 'uncertain' | 'error';

export interface ScannerState {
  status: ScannerStatus;
  observation: FaceObservation | null;
  /** Observations completed per second over the last second (measured). */
  processedFps: number | null;
  /** Time from grabbing a frame to receiving its observation, in ms (measured). */
  latencyMs: number | null;
  /** Fatal scanner failure (the scanner stopped; the camera is unaffected). */
  failure: ScannerFailure | null;
  /** Last non-fatal per-frame failure. */
  frameWarning: ScannerFailure | null;
}

interface Internal {
  stream: MediaStream | null;
  run: number;
  phase: ScannerPhase;
  observation: FaceObservation | null;
  processedFps: number | null;
  latencyMs: number | null;
  failure: ScannerFailure | null;
  frameWarning: ScannerFailure | null;
}

type VideoWithFrameCallback = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

const log = (message: string, data?: unknown, level: 'info' | 'warn' | 'error' = 'info') => diagLog('Scanner', message, data, level);

export function scannerStatus(s: { enabled: boolean; cameraLive: boolean; paused: boolean; phase: ScannerPhase; failure: ScannerFailure | null; observation: FaceObservation | null }): ScannerStatus {
  if (!s.enabled) return 'disabled';
  if (!s.cameraLive) return 'waiting-camera';
  if (s.failure?.fatal || s.phase === 'failed') return 'error';
  if (s.phase !== 'ready') return 'starting';
  if (s.paused) return 'paused';
  if (!s.observation) return 'ready';
  if (s.observation.status === 'none' || s.observation.status === 'invalid-input') return 'no-cube';
  if (s.observation.status === 'uncertain') return 'uncertain';
  return 'processing';
}

/**
 * Runs face scanning on the live video in a Web Worker. At most one frame is in flight; slow
 * analysis lowers the processed frame rate instead of queueing work. Pixels are transferred to the
 * worker and back without copying. Nothing in here can throw into the component: every failure
 * becomes `failure` and only the scanner stops.
 */
export function useFaceScanner(videoRef: RefObject<HTMLVideoElement | null>, opts: ScannerOptions): ScannerState & { latestFrame: () => ObservedFrame | null; retry: () => void } {
  const [run, setRun] = useState(0);
  const [state, setState] = useState<Internal>({ stream: null, run: 0, phase: 'idle', observation: null, processedFps: null, latencyMs: null, failure: null, frameWarning: null });
  const latestRef = useRef<ObservedFrame | null>(null);
  const settingsRef = useRef({ paused: opts.paused, mode: opts.mode, frameMaxSide: opts.frameMaxSide, guideShare: opts.guideShare });
  const clientRef = useRef<ScannerClient | null>(null);

  useEffect(() => {
    const previousMode = settingsRef.current.mode;
    settingsRef.current = { paused: opts.paused, mode: opts.mode, frameMaxSide: opts.frameMaxSide, guideShare: opts.guideShare };
    if (previousMode !== opts.mode) clientRef.current?.reset();
  }, [opts.paused, opts.mode, opts.frameMaxSide, opts.guideShare]);

  const active = opts.enabled && opts.cameraLive ? opts.stream : null;
  const factory = opts.factory ?? createScannerWorker;

  useEffect(() => {
    const video = videoRef.current as VideoWithFrameCallback | null;
    if (!active || !video) return;
    let cancelled = false;
    let handle = 0;
    let usesVideoCallback = false;
    const sentAt = new Map<number, number>();
    const completions: number[] = [];
    const update = (patch: Partial<Internal>) => {
      if (!cancelled) setState((prev) => ({ ...(prev.stream === active && prev.run === run ? prev : { phase: 'idle' as ScannerPhase, observation: null, processedFps: null, latencyMs: null, failure: null, frameWarning: null }), ...patch, stream: active, run }));
    };

    const client = new ScannerClient({
      factory,
      log,
      onPhase: (phase) => update({ phase }),
      onFailure: (failure) => (failure.fatal ? update({ failure }) : update({ frameWarning: failure })),
      onObservation: (observation, buffer) => {
        if (cancelled) return;
        const now = performance.now();
        completions.push(now);
        while (completions.length && now - completions[0] > 1000) completions.shift();
        const started = sentAt.get(observation.frameId);
        sentAt.delete(observation.frameId);
        try {
          latestRef.current = { observation, pixels: new ImageData(new Uint8ClampedArray(buffer), observation.width, observation.height) };
        } catch {
          latestRef.current = null;
        }
        update({
          observation,
          processedFps: completions.length >= 2 ? ((completions.length - 1) * 1000) / (completions[completions.length - 1] - completions[0]) : null,
          latencyMs: started !== undefined ? now - started : null,
          frameWarning: null,
        });
      },
    });
    clientRef.current = client;

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    let frameId = 0;

    const schedule = () => {
      if (cancelled) return;
      if (video.requestVideoFrameCallback) {
        usesVideoCallback = true;
        handle = video.requestVideoFrameCallback(tick);
      } else {
        handle = requestAnimationFrame(tick);
      }
    };

    function tick() {
      if (cancelled) return;
      schedule();
      const s = settingsRef.current;
      if (client.phase !== 'ready' || client.busy || s.paused || !ctx || video!.readyState < 2 || !video!.videoWidth) return;
      try {
        const vw = video!.videoWidth;
        const vh = video!.videoHeight;
        const k = Math.min(1, s.frameMaxSide / Math.max(vw, vh));
        const w = Math.max(1, Math.round(vw * k));
        const h = Math.max(1, Math.round(vh * k));
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
        ctx.drawImage(video!, 0, 0, w, h);
        const pixels = ctx.getImageData(0, 0, w, h);
        const now = performance.now();
        frameId++;
        sentAt.set(frameId, now);
        client.submit({ frameId, timestampMs: now, width: w, height: h, buffer: pixels.data.buffer, mode: s.mode, guideShare: s.guideShare });
      } catch (e) {
        const err = e instanceof Error ? e : new Error(String(e));
        log(`frame capture failed: ${err.name}: ${err.message}`, err.stack, 'error');
        client.stop();
        update({ phase: 'failed', failure: { stage: 'transfer', name: err.name, message: `Could not read a video frame: ${err.message}`, stack: err.stack, fatal: true } });
      }
    }

    // Nothing above can throw synchronously except programming errors; guard them anyway so the
    // page (which owns the camera) never unmounts because of the scanner.
    try {
      client.start();
      schedule();
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      log(`scanner start failed: ${err.name}: ${err.message}`, err.stack, 'error');
      client.stop();
      queueMicrotask(() => update({ phase: 'failed', failure: { stage: 'factory', name: err.name, message: err.message, stack: err.stack, fatal: true } }));
    }

    return () => {
      cancelled = true;
      if (usesVideoCallback) video.cancelVideoFrameCallback?.(handle);
      else cancelAnimationFrame(handle);
      client.stop();
      if (clientRef.current === client) clientRef.current = null;
      latestRef.current = null;
    };
  }, [active, run, factory, videoRef]);

  const latestFrame = useCallback(() => latestRef.current, []);
  const retry = useCallback(() => setRun((r) => r + 1), []);

  const current = state.stream === active && active !== null && state.run === run ? state : null;
  const observation = current?.observation ?? null;
  const failure = current?.failure ?? null;
  return {
    status: scannerStatus({ enabled: opts.enabled, cameraLive: opts.cameraLive && !!opts.stream, paused: opts.paused, phase: current?.phase ?? 'idle', failure, observation }),
    observation,
    processedFps: current?.processedFps ?? null,
    latencyMs: current?.latencyMs ?? null,
    failure,
    frameWarning: current?.frameWarning ?? null,
    latestFrame,
    retry,
  };
}
