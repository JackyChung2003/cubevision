/** Camera preferences, persisted locally in the browser only. */
export interface CameraSettings {
  /** Selected device, or null for the browser default. */
  deviceId: string | null;
  resolution: ResolutionPreset;
  frameRate: number;
  mirrored: boolean;
  /** Request only { video: true, audio: false }: no device, resolution or frame-rate constraints. */
  compatibility: boolean;
}

export type ResolutionPreset = '640x480' | '1280x720' | '1920x1080';

export const RESOLUTION_PRESETS: { id: ResolutionPreset; label: string; width: number; height: number }[] = [
  { id: '640x480', label: '640 × 480', width: 640, height: 480 },
  { id: '1280x720', label: '1280 × 720 (HD)', width: 1280, height: 720 },
  { id: '1920x1080', label: '1920 × 1080 (Full HD)', width: 1920, height: 1080 },
];

export const FRAME_RATE_PRESETS = [15, 24, 30, 60];

export const DEFAULT_CAMERA_SETTINGS: CameraSettings = { deviceId: null, resolution: '1280x720', frameRate: 30, mirrored: true, compatibility: false };

const STORAGE_KEY = 'cubevision.camera.v1';

export function loadCameraSettings(storage: Pick<Storage, 'getItem'> | null): CameraSettings {
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_CAMERA_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<CameraSettings>;
    return {
      deviceId: typeof parsed.deviceId === 'string' ? parsed.deviceId : null,
      resolution: RESOLUTION_PRESETS.some((p) => p.id === parsed.resolution) ? (parsed.resolution as ResolutionPreset) : DEFAULT_CAMERA_SETTINGS.resolution,
      frameRate: FRAME_RATE_PRESETS.includes(parsed.frameRate as number) ? (parsed.frameRate as number) : DEFAULT_CAMERA_SETTINGS.frameRate,
      mirrored: typeof parsed.mirrored === 'boolean' ? parsed.mirrored : DEFAULT_CAMERA_SETTINGS.mirrored,
      compatibility: typeof parsed.compatibility === 'boolean' ? parsed.compatibility : DEFAULT_CAMERA_SETTINGS.compatibility,
    };
  } catch {
    return DEFAULT_CAMERA_SETTINGS;
  }
}

export function saveCameraSettings(storage: Pick<Storage, 'setItem'> | null, settings: CameraSettings): void {
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // storage may be unavailable (private mode); preferences then last for the session only
  }
}

export function buildConstraints(settings: CameraSettings): MediaStreamConstraints {
  const preset = RESOLUTION_PRESETS.find((p) => p.id === settings.resolution) ?? RESOLUTION_PRESETS[1];
  return {
    audio: false,
    video: {
      ...deviceConstraint(settings),
      width: { ideal: preset.width },
      height: { ideal: preset.height },
      frameRate: { ideal: settings.frameRate },
    },
  };
}

/**
 * The exact selected camera, or (no selection) a preference for the rear camera as in upstream
 * rubik_solver: phones then open the back camera; desktop webcams ignore the ideal value.
 */
function deviceConstraint(settings: CameraSettings): MediaTrackConstraints {
  return settings.deviceId ? { deviceId: { exact: settings.deviceId } } : { facingMode: { ideal: 'environment' } };
}


export type AttemptKind = 'remembered' | 'preferred' | 'relaxed' | 'device-only' | 'default-camera' | 'compatibility';

export interface ConstraintAttempt {
  kind: AttemptKind;
  label: string;
  constraints: MediaStreamConstraints;
  /** True when this attempt no longer targets the selected camera (the user must be told). */
  switchesDevice: boolean;
}

/** Settings known to have worked for this camera (see knownCameraConfigs.ts). */
export interface RememberedSettings {
  width: number;
  height: number;
  frameRate: number | null;
}

/**
 * Constraint ladder, most specific first. Every step requests video only (never audio) and only
 * `ideal` values, except the exact device id: changing device is a separate, announced step.
 * When this camera has a remembered working configuration it is tried first, so a configuration
 * that is known to time out (e.g. 1280×720 on a camera that only streams 640×480) is not waited
 * for on every start.
 */
export function buildAttempts(settings: CameraSettings, remembered: RememberedSettings | null = null): ConstraintAttempt[] {
  const basic: MediaStreamConstraints = { audio: false, video: true };
  if (settings.compatibility) return [{ kind: 'compatibility', label: 'Compatibility mode (video: true)', constraints: basic, switchesDevice: false }];
  const device = deviceConstraint(settings);
  const attempts: ConstraintAttempt[] = [];
  if (remembered) {
    attempts.push({
      kind: 'remembered',
      label: `Last known working (${remembered.width}×${remembered.height}${remembered.frameRate ? ` @ ${Math.round(remembered.frameRate)} fps` : ''})`,
      constraints: {
        audio: false,
        video: { ...device, width: { ideal: remembered.width }, height: { ideal: remembered.height }, ...(remembered.frameRate ? { frameRate: { ideal: Math.round(remembered.frameRate) } } : {}) },
      },
      switchesDevice: false,
    });
  }
  attempts.push(
    { kind: 'preferred', label: 'Preferred resolution and frame rate', constraints: buildConstraints(settings), switchesDevice: false },
    { kind: 'relaxed', label: 'Relaxed (640×480, any frame rate)', constraints: { audio: false, video: { ...device, width: { ideal: 640 }, height: { ideal: 480 } } }, switchesDevice: false },
    { kind: 'device-only', label: settings.deviceId ? 'Selected camera, no optional constraints' : 'Default camera, no constraints', constraints: settings.deviceId ? { audio: false, video: device } : basic, switchesDevice: false },
  );
  if (settings.deviceId) attempts.push({ kind: 'default-camera', label: 'Default camera (selected camera failed)', constraints: basic, switchesDevice: true });
  return attempts;
}