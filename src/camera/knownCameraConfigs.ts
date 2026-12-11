/**
 * Last-known-working camera configurations, remembered per camera in localStorage. A configuration
 * is saved only after the stream delivered real video frames, and is keyed by the camera the user
 * selected (or "default"), so one camera's settings are never applied to another.
 */
export interface KnownCameraConfig {
  width: number;
  height: number;
  frameRate: number | null;
  /** Which attempt produced it (for display). */
  source: string;
  /** Device id reported by the browser for the working stream. */
  actualDeviceId: string | null;
  savedAt: string;
}

const STORAGE_KEY = 'cubevision.camera.known.v1';

export function cameraKey(deviceId: string | null): string {
  return deviceId ?? 'default';
}

function readAll(storage: Pick<Storage, 'getItem'> | null): Record<string, KnownCameraConfig> {
  try {
    const raw = storage?.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null) return {};
    const out: Record<string, KnownCameraConfig> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const c = v as Partial<KnownCameraConfig>;
      if (typeof c?.width === 'number' && typeof c.height === 'number' && c.width > 0 && c.height > 0) {
        out[k] = {
          width: c.width,
          height: c.height,
          frameRate: typeof c.frameRate === 'number' ? c.frameRate : null,
          source: typeof c.source === 'string' ? c.source : 'unknown',
          actualDeviceId: typeof c.actualDeviceId === 'string' ? c.actualDeviceId : null,
          savedAt: typeof c.savedAt === 'string' ? c.savedAt : '',
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeAll(storage: Pick<Storage, 'setItem'> | null, all: Record<string, KnownCameraConfig>): void {
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // storage unavailable: remembered settings last for this page only
  }
}

export function loadKnownConfig(storage: Pick<Storage, 'getItem'> | null, key: string): KnownCameraConfig | null {
  return readAll(storage)[key] ?? null;
}

export function saveKnownConfig(storage: Pick<Storage, 'getItem' | 'setItem'> | null, key: string, config: KnownCameraConfig): void {
  writeAll(storage, { ...readAll(storage), [key]: config });
}

export function forgetKnownConfig(storage: Pick<Storage, 'getItem' | 'setItem'> | null, key: string): void {
  const all = readAll(storage);
  if (!(key in all)) return;
  delete all[key];
  writeAll(storage, all);
}
