/** Human-readable explanations for getUserMedia failures. */
export interface CameraErrorInfo {
  code: 'unsupported' | 'insecure' | 'denied' | 'not-found' | 'busy' | 'overconstrained' | 'aborted' | 'no-frames' | 'playback' | 'unknown';
  message: string;
  /** The underlying failure, when there was an exception or a failed stage. */
  detail?: CameraErrorDetail;
}

export type CameraStage = 'idle' | 'enumerate' | 'getUserMedia' | 'attach' | 'metadata' | 'play' | 'frames' | 'live' | 'track';

/** The raw exception, kept so it can be shown and logged instead of a generic message. */
export interface CameraErrorDetail {
  stage: CameraStage;
  name: string;
  message: string;
  /** OverconstrainedError.constraint */
  constraint?: string;
}

export function errorDetail(stage: CameraStage, error: unknown): CameraErrorDetail {
  const e = (typeof error === 'object' && error !== null ? error : {}) as { name?: unknown; message?: unknown; constraint?: unknown };
  const constraint = typeof e.constraint === 'string' && e.constraint ? e.constraint : undefined;
  return { stage, name: typeof e.name === 'string' ? e.name : 'Error', message: typeof e.message === 'string' ? e.message : String(error), ...(constraint ? { constraint } : {}) };
}

/** Permission and security failures must not trigger automatic retries with other constraints. */
export function isRetryableCameraError(name: string): boolean {
  return !['NotAllowedError', 'PermissionDeniedError', 'SecurityError'].includes(name);
}

export function describeCameraError(error: unknown): CameraErrorInfo {
  const name = error instanceof Error || (typeof error === 'object' && error !== null && 'name' in error) ? String((error as { name: unknown }).name) : '';
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return { code: 'denied', message: 'Camera permission was denied. Allow camera access for this site in the browser settings, then start the camera again.' };
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return { code: 'not-found', message: 'No camera was found. Connect a camera and refresh the device list.' };
    case 'NotReadableError':
    case 'TrackStartError':
      return { code: 'busy', message: 'The camera could not be started. It may be in use by another application or blocked by the operating system.' };
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return { code: 'overconstrained', message: 'The selected camera cannot satisfy the requested settings, or it is no longer connected. Choose another camera or resolution.' };
    case 'SecurityError':
      return { code: 'insecure', message: 'Camera access is blocked in this context. Open CubeVision via http://localhost or HTTPS.' };
    case 'AbortError':
      return { code: 'aborted', message: 'The browser aborted starting the camera (in Chrome usually "Timeout starting video source": the device opened but delivered no frames in the requested format).' };
    default:
      return { code: 'unknown', message: `The camera could not be started${error instanceof Error && error.message ? `: ${error.message}` : '.'}` };
  }
}

/** Why the camera API is unavailable in this environment, or null when it can be used. */
export function cameraUnavailableReason(env: { isSecureContext: boolean; hasMediaDevices: boolean }): CameraErrorInfo | null {
  if (!env.isSecureContext) return { code: 'insecure', message: 'Camera access requires a secure context. Open CubeVision via http://localhost or HTTPS.' };
  if (!env.hasMediaDevices) return { code: 'unsupported', message: 'This browser does not support camera access (navigator.mediaDevices is unavailable).' };
  return null;
}
