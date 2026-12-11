import { describe, expect, it } from 'vitest';
import { cameraUnavailableReason, describeCameraError } from './cameraErrors';
import { DEFAULT_CAMERA_SETTINGS, buildConstraints, loadCameraSettings } from './cameraSettings';

describe('camera errors', () => {
  it('explains denied permission, missing and busy cameras', () => {
    expect(describeCameraError(new DOMException('x', 'NotAllowedError')).code).toBe('denied');
    expect(describeCameraError(new DOMException('x', 'NotFoundError')).code).toBe('not-found');
    expect(describeCameraError(new DOMException('x', 'NotReadableError')).code).toBe('busy');
    expect(describeCameraError({ name: 'OverconstrainedError' }).code).toBe('overconstrained');
    expect(describeCameraError('weird').code).toBe('unknown');
  });

  it('requires a secure context and the media devices API', () => {
    expect(cameraUnavailableReason({ isSecureContext: false, hasMediaDevices: true })?.code).toBe('insecure');
    expect(cameraUnavailableReason({ isSecureContext: true, hasMediaDevices: false })?.code).toBe('unsupported');
    expect(cameraUnavailableReason({ isSecureContext: true, hasMediaDevices: true })).toBeNull();
  });
});

describe('camera settings', () => {
  it('falls back to defaults for missing or corrupt stored settings', () => {
    expect(loadCameraSettings(null)).toEqual(DEFAULT_CAMERA_SETTINGS);
    expect(loadCameraSettings({ getItem: () => '{bad json' })).toEqual(DEFAULT_CAMERA_SETTINGS);
    const stored = loadCameraSettings({ getItem: () => JSON.stringify({ deviceId: 'abc', resolution: '640x480', frameRate: 999, mirrored: false }) });
    expect(stored).toEqual({ deviceId: 'abc', resolution: '640x480', frameRate: DEFAULT_CAMERA_SETTINGS.frameRate, mirrored: false, compatibility: false });
  });

  it('requests the exact device only when one is selected', () => {
    const video = buildConstraints({ ...DEFAULT_CAMERA_SETTINGS, deviceId: 'cam-2', frameRate: 60 }).video as MediaTrackConstraints;
    expect(video.deviceId).toEqual({ exact: 'cam-2' });
    expect(video.frameRate).toEqual({ ideal: 60 });
    const any = buildConstraints(DEFAULT_CAMERA_SETTINGS).video as MediaTrackConstraints;
    expect(any.deviceId).toBeUndefined();
  });
});
