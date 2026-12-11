import { describe, expect, it } from 'vitest';
import { CameraController, type MediaEnvironment } from './cameraController';
import type { VideoLike } from './cameraSession';
import { DEFAULT_CAMERA_SETTINGS, buildAttempts } from './cameraSettings';

class Track {
  readyState: MediaStreamTrackState = 'live';
  label = 'Fake camera';
  stop() {
    this.readyState = 'ended';
  }
  getSettings() {
    return { width: 640, height: 480, frameRate: 30, deviceId: 'cam-1' };
  }
  addEventListener() {}
}

function stream() {
  const track = new Track();
  return Object.assign({ getTracks: () => [track], getVideoTracks: () => [track] }, { track }) as unknown as MediaStream & { track: Track };
}

/** Video element that reports metadata and a frame shortly after a stream is attached. */
class Video implements VideoLike {
  readyState = 0;
  videoWidth = 0;
  videoHeight = 0;
  private source: MediaProvider | null = null;
  private listeners = new Map<string, Set<() => void>>();
  get srcObject() {
    return this.source;
  }
  set srcObject(v: MediaProvider | null) {
    this.source = v;
    this.readyState = 0;
    this.videoWidth = this.videoHeight = 0;
    if (!v) return;
    setTimeout(() => {
      if (this.source !== v) return;
      this.readyState = 4;
      this.videoWidth = 640;
      this.videoHeight = 480;
      this.listeners.get('loadedmetadata')?.forEach((l) => l());
    }, 1);
  }
  play() {
    return Promise.resolve();
  }
  addEventListener(type: string, l: () => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(l);
  }
  removeEventListener(type: string, l: () => void) {
    this.listeners.get(type)?.delete(l);
  }
}

function env(getUserMedia: (c: MediaStreamConstraints) => Promise<MediaStream>) {
  const store = new Map<string, string>();
  const calls: MediaStreamConstraints[] = [];
  const e: MediaEnvironment = {
    mediaDevices: () =>
      ({
        getUserMedia: (c: MediaStreamConstraints) => {
          calls.push(c);
          return getUserMedia(c);
        },
        enumerateDevices: () => Promise.resolve([{ kind: 'videoinput', deviceId: 'cam-1', label: 'Fake camera', groupId: '' }]),
      }) as unknown as MediaDevices,
    isSecureContext: () => true,
    storage: () => ({ getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) }),
  };
  return { e, calls, store };
}

const timeouts = { metadataTimeoutMs: 200, frameTimeoutMs: 200 };

describe('CameraController', () => {
  it('starts, remembers the working configuration and tries it first next time', async () => {
    const { e, calls } = env(() => Promise.resolve(stream()));
    const c = new CameraController(e, timeouts);
    const video = new Video();
    expect(await c.start(video)).toEqual({ ok: true, cancelled: false, message: null });
    expect(c.getState().phase).toBe('live');
    expect(c.getState().remembered).toMatchObject({ width: 640, height: 480, frameRate: 30 });
    c.stop();
    await c.start(video);
    expect(calls).toHaveLength(2);
    expect(calls[1].video).toMatchObject({ width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } });
  });

  it('falls back to 640×480 when the preferred settings time out', async () => {
    const { e, calls } = env(() => (calls.length === 1 ? Promise.reject(new DOMException('Timeout starting video source', 'AbortError')) : Promise.resolve(stream())));
    const c = new CameraController(e, timeouts);
    const r = await c.start(new Video());
    expect(r.ok).toBe(true);
    expect(calls[0].video).toMatchObject({ width: { ideal: 1280 } });
    expect(calls[1].video).toMatchObject({ width: { ideal: 640 }, height: { ideal: 480 } });
    expect(c.getState().notice).toMatch(/fallback/);
  });

  it('does not retry when permission is denied and reports the exception', async () => {
    const { e, calls } = env(() => Promise.reject(new DOMException('Permission denied', 'NotAllowedError')));
    const c = new CameraController(e, timeouts);
    const r = await c.start(new Video());
    expect(r).toMatchObject({ ok: false, cancelled: false });
    expect(r.message).toMatch(/NotAllowedError: Permission denied/);
    expect(calls).toHaveLength(1);
  });

  it('a stop during the permission prompt cancels the start and releases the late stream', async () => {
    let release!: (s: MediaStream) => void;
    const late = stream();
    const { e } = env(() => new Promise((res) => (release = res)));
    const c = new CameraController(e, timeouts);
    const pending = c.start(new Video());
    await Promise.resolve();
    c.stop();
    release(late);
    expect(await pending).toEqual({ ok: false, cancelled: true, message: null });
    expect(late.track.readyState).toBe('ended');
    expect(c.getState().phase).toBe('off');
  });

  it('a second start supersedes the first: only the newest stream stays live', async () => {
    const streams: (MediaStream & { track: Track })[] = [];
    const { e } = env(() => {
      const s = stream();
      streams.push(s);
      return new Promise((res) => setTimeout(() => res(s), 5));
    });
    const c = new CameraController(e, timeouts);
    const video = new Video();
    const first = c.start(video);
    const second = c.start(video);
    expect((await first).cancelled).toBe(true);
    expect((await second).ok).toBe(true);
    expect(streams.filter((s) => s.track.readyState === 'live')).toHaveLength(1);
    expect(video.srcObject).toBe(streams[streams.length - 1]);
  });

  it('asks for the rear camera only when no camera is selected', () => {
    const any = buildAttempts(DEFAULT_CAMERA_SETTINGS);
    expect(any[0].constraints.video).toMatchObject({ facingMode: { ideal: 'environment' } });
    const picked = buildAttempts({ ...DEFAULT_CAMERA_SETTINGS, deviceId: 'cam-2' });
    expect(picked[0].constraints.video).toMatchObject({ deviceId: { exact: 'cam-2' } });
    expect(picked[0].constraints.video).not.toHaveProperty('facingMode');
    expect(picked.every((a) => a.constraints.audio === false)).toBe(true);
  });
});
