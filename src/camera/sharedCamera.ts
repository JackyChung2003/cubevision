/**
 * The one camera of the app. The Cube tab's scanner and the Live Cube tab share it; only one of
 * them uses it at a time. A page that starts the camera claims it; if another page still holds it,
 * that page is told to let go first, so two streams from the same camera are never open together.
 */
import { CameraController } from './cameraController';
import { diagLog } from '../diagnostics/diagnosticLog';

export const camera = new CameraController();

let owner: { id: string; release: () => void } | null = null;

/** Take the camera for `id`. `release` is called if another page claims it later. */
export function claimCamera(id: string, release: () => void): void {
  if (owner && owner.id !== id) {
    const prev = owner;
    owner = null;
    diagLog('Camera', `camera handed over from ${prev.id} to ${id}`);
    try {
      prev.release();
    } catch (e) {
      diagLog('Camera', 'releasing the previous camera owner failed', e, 'warn');
    }
  }
  owner = { id, release };
}

/** `id` no longer uses the camera. */
export function releaseCamera(id: string): void {
  if (owner?.id === id) owner = null;
}

export function cameraOwner(): string | null {
  return owner?.id ?? null;
}
