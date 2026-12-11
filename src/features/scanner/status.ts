import type { Tone } from '../../components/Badge';
import type { FaceObservation } from '../../lib/vision/types';
import type { ScannerStatus } from './useFaceScanner';

export function observationTone(o: FaceObservation | null): Tone {
  if (!o) return 'neutral';
  switch (o.status) {
    case 'detected':
      return 'success';
    case 'uncertain':
    case 'guided':
      return 'warning';
    case 'invalid-input':
      return 'error';
    default:
      return 'neutral';
  }
}

export function observationLabel(o: FaceObservation | null): string {
  if (!o) return 'Not scanning';
  switch (o.status) {
    case 'detected':
      return o.stability.stable ? 'Face detected · stable' : 'Face detected';
    case 'uncertain':
      return 'Uncertain face';
    case 'guided':
      return 'Manual guide reading';
    case 'invalid-input':
      return 'Frame could not be analysed';
    default:
      return 'No face found';
  }
}

export const formatMs = (ms: number | null | undefined) => (ms === null || ms === undefined ? '—' : `${ms.toFixed(1)} ms`);
export const formatFps = (fps: number | null | undefined) => (fps === null || fps === undefined ? '—' : `${fps.toFixed(1)} fps`);
export const formatShare = (v: number | null | undefined) => (v === null || v === undefined ? 'n/a' : v.toFixed(2));

const SCANNER_LABEL: Record<ScannerStatus, string> = {
  disabled: 'Scanner disabled',
  'waiting-camera': 'Waiting for camera',
  starting: 'Starting worker…',
  ready: 'Scanner ready',
  processing: 'Processing · face found',
  paused: 'Scanner paused',
  'no-cube': 'No cube detected',
  uncertain: 'Uncertain observation',
  error: 'Scanner error',
};

const SCANNER_TONE: Record<ScannerStatus, Tone> = {
  disabled: 'neutral',
  'waiting-camera': 'neutral',
  starting: 'warning',
  ready: 'success',
  processing: 'success',
  paused: 'neutral',
  'no-cube': 'neutral',
  uncertain: 'warning',
  error: 'error',
};

export const scannerStatusLabel = (s: ScannerStatus) => SCANNER_LABEL[s];
export const scannerStatusTone = (s: ScannerStatus): Tone => SCANNER_TONE[s];
