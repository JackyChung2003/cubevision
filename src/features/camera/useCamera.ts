import { type RefObject, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { diagLog } from '../diagnostics/diagnosticLog';
import { type CameraErrorDetail, errorDetail } from './cameraErrors';
import { type CameraPhase, CameraSession, type CameraSnapshot, cameraPhase } from './cameraSession';
import { type CameraSettings, loadCameraSettings, saveCameraSettings } from './cameraSettings';
import { type KnownCameraConfig, cameraKey, forgetKnownConfig, loadKnownConfig, saveKnownConfig } from './knownCameraConfigs';

export type { CameraStatus, NegotiatedCamera } from './cameraSession';

export interface CameraDevice {
  deviceId: string;
  label: string;
}

export interface CameraController extends CameraSnapshot {
  phase: CameraPhase;
  devices: CameraDevice[];
  /** Failure of the device list (does not affect a running camera). */
  devicesError: CameraErrorDetail | null;
  settings: CameraSettings;
  /** Last known working configuration of the selected camera, if any. */
  remembered: KnownCameraConfig | null;
  start: () => void;
  /** Start with the preferred settings, bypassing the remembered configuration once. */
  startPreferred: () => void;
  stop: () => void;
  forgetRemembered: () => void;
  /** Update settings; restarts the camera when it is running or starting and a capture setting changed. */
  updateSettings: (patch: Partial<CameraSettings>) => void;
  refreshDevices: () => void;
}

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

const log = (message: string, data?: unknown, level: 'info' | 'warn' | 'error' = 'info') => diagLog('Camera', message, data, level);

/**
 * React binding for CameraSession. The session lives for the component's lifetime; the unmount
 * cleanup only stops the camera (the session stays usable), so React StrictMode's simulated
 * unmount/remount cannot leave a disposed session behind.
 */
export function useCamera(videoRef: RefObject<HTMLVideoElement | null>): CameraController {
  const [knownVersion, setKnownVersion] = useState(0);
  const [session] = useState(
    () =>
      new CameraSession({
        mediaDevices: () => (typeof navigator !== 'undefined' ? (navigator.mediaDevices ?? null) : null),
        isSecureContext: () => typeof window !== 'undefined' && window.isSecureContext,
        video: () => null,
        log,
        onLive: ({ settings, attempt, negotiated, videoWidth, videoHeight }) => {
          if (attempt.kind === 'compatibility' || attempt.switchesDevice) return;
          const config: KnownCameraConfig = {
            width: negotiated.width ?? videoWidth,
            height: negotiated.height ?? videoHeight,
            frameRate: negotiated.frameRate,
            source: attempt.label,
            actualDeviceId: negotiated.deviceId,
            savedAt: new Date().toISOString(),
          };
          saveKnownConfig(storage(), cameraKey(settings.deviceId), config);
          log('remembered working settings for this camera', { width: config.width, height: config.height, frameRate: config.frameRate, source: config.source });
          setKnownVersion((v) => v + 1);
        },
        onAttemptFailed: (attempt, detail, settings) => {
          if (attempt.kind !== 'remembered') return;
          forgetKnownConfig(storage(), cameraKey(settings.deviceId));
          log(`remembered settings failed (${detail.name}); forgotten for this camera`, undefined, 'warn');
          setKnownVersion((v) => v + 1);
        },
      }),
  );
  useEffect(() => {
    session.setVideoSource(() => videoRef.current);
  }, [session, videoRef]);
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [settings, setSettings] = useState<CameraSettings>(() => loadCameraSettings(storage()));
  const settingsRef = useRef(settings);
  const [devices, setDevices] = useState<CameraDevice[]>([]);
  const [devicesError, setDevicesError] = useState<CameraErrorDetail | null>(null);
  // knownVersion forces a re-read after the store changed.
  const remembered = useMemo(() => (knownVersion >= 0 ? loadKnownConfig(storage(), cameraKey(settings.deviceId)) : null), [settings.deviceId, knownVersion]);

  const refreshDevices = useCallback(() => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    navigator.mediaDevices
      .enumerateDevices()
      .then((list) => {
        const cams = list.filter((d) => d.kind === 'videoinput');
        log(`enumerateDevices: ${cams.length} camera(s), labels ${cams.some((d) => d.label) ? 'available' : 'hidden until permission'}`);
        setDevices(cams.map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Camera ${i + 1}` })));
        setDevicesError(null);
      })
      .catch((e: unknown) => {
        const detail = errorDetail('enumerate', e);
        log(`enumerateDevices failed: ${detail.name}: ${detail.message}`, undefined, 'warn');
        setDevicesError(detail);
      });
  }, []);

  const startWith = useCallback(
    (s: CameraSettings, skipRemembered: boolean) => {
      const known = skipRemembered || s.compatibility ? null : loadKnownConfig(storage(), cameraKey(s.deviceId));
      // Device labels become available after permission is granted.
      void session.start(s, { remembered: known }).then(refreshDevices);
    },
    [session, refreshDevices],
  );

  const start = useCallback(() => startWith(settingsRef.current, false), [startWith]);
  const startPreferred = useCallback(() => startWith(settingsRef.current, true), [startWith]);
  const stop = useCallback(() => session.stop(), [session]);
  const forgetRemembered = useCallback(() => {
    forgetKnownConfig(storage(), cameraKey(settingsRef.current.deviceId));
    log('remembered settings reset for this camera');
    setKnownVersion((v) => v + 1);
  }, []);

  const updateSettings = useCallback(
    (patch: Partial<CameraSettings>) => {
      const next = { ...settingsRef.current, ...patch };
      settingsRef.current = next;
      setSettings(next);
      saveCameraSettings(storage(), next);
      const status = session.getSnapshot().status;
      if (status !== 'active' && status !== 'starting') return;
      // An explicit resolution / frame-rate choice is a manual override: try it before the remembered one.
      if (patch.resolution !== undefined || patch.frameRate !== undefined) startWith(next, true);
      else if (patch.deviceId !== undefined || patch.compatibility !== undefined) startWith(next, false);
    },
    [session, startWith],
  );

  useEffect(() => {
    const md = navigator.mediaDevices;
    if (!md?.addEventListener) return;
    // Enumeration only updates the device list; it never restarts the camera.
    refreshDevices();
    md.addEventListener('devicechange', refreshDevices);
    return () => md.removeEventListener('devicechange', refreshDevices);
  }, [refreshDevices]);

  useEffect(() => () => session.stop(), [session]);

  return { ...snapshot, phase: cameraPhase(snapshot), devices, devicesError, settings, remembered, start, startPreferred, stop, forgetRemembered, updateSettings, refreshDevices };
}
