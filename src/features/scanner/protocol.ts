import type { FaceObservation, ScanMode } from '../../lib/vision/types';

export const SCANNER_PROTOCOL_VERSION = 1;

/** Page → worker. The pixel buffer is transferred (not copied) and returned with the result. */
export type ScannerRequest =
  | { type: 'frame'; session: number; frameId: number; timestampMs: number; width: number; height: number; buffer: ArrayBuffer; mode: ScanMode; guideShare: number }
  | { type: 'reset' };

/** Worker → page. */
export type ScannerResponse =
  | { type: 'ready'; version: number }
  | { type: 'observation'; session: number; observation: FaceObservation; buffer: ArrayBuffer }
  | { type: 'error'; session: number; frameId: number; name: string; message: string; stack?: string; buffer: ArrayBuffer };

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

/** Structural check of a worker message; anything else is reported as an invalid response. */
export function isScannerResponse(v: unknown): v is ScannerResponse {
  if (!isObject(v)) return false;
  switch (v.type) {
    case 'ready':
      return typeof v.version === 'number';
    case 'observation':
      return typeof v.session === 'number' && v.buffer instanceof ArrayBuffer && isObject(v.observation) && typeof v.observation.frameId === 'number' && typeof v.observation.width === 'number' && typeof v.observation.height === 'number';
    case 'error':
      return typeof v.session === 'number' && typeof v.frameId === 'number' && typeof v.message === 'string' && v.buffer instanceof ArrayBuffer;
    default:
      return false;
  }
}
